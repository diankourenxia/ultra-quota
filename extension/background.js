/**
 * UltraQuota — 100% local MV3 background Service Worker.
 * Coordinates:
 *  1. Silent multi-account Google AI quota probes (Colab / Flow / Drive / AI Studio)
 *  2. Colab one-click start/stop + tunnel capture + automatic CU billing reconciliation
 *  3. Dual-lane sequential task queues (ComfyUI FastH3 + Google Flow) with automatic usage logging
 *  4. Periodic chrome.alarms sync, toolbar badge alerts, and optional 127.0.0.1:17890 macOS HUD push
 */
import {
  QUOTA_SOURCES,
  roundNum,
  normalizeQuotaState,
  applyQuotaProbe,
  recordManualEvent,
  recordTaskUsage,
  upsertPool,
  deletePool,
  deleteEvent,
  updateSettings,
  computeQuotaReport,
} from "./shared/quota-ledger.js";
import {
  normalizeComfyUrl,
  optionalOriginPatternForComfyUrl,
  buildOmniRefWorkflow,
  buildFl2vaWorkflow,
  checkComfyHealth,
  uploadBlobToComfy,
  pollComfyPrompt,
} from "./shared/comfy-workflow.js";
import {
  ACTIVE_JOB_STATUSES,
  normalizeTaskState,
  enqueueJob,
  cancelJob,
  retryJob,
  deleteJob,
  clearFinishedJobs,
  summarizeJobs,
} from "./shared/task-queue.js";
import { getRefBlob, deleteRefBlobs } from "./shared/ref-store.js";
import { computeQuotaAdvice } from "./shared/quota-advisor.js";

const STORAGE_KEY = "ultraQuota.state.v1";
const TASKS_STORAGE_KEY = "ultraQuota.tasks.v1";
const AUTO_SYNC_ALARM = "ultra-quota-autosync";
const TASK_PUMP_ALARM = "ultra-quota-task-pump";
const FLOW_POST_VIDEO_SYNC_ALARM = "ultra-quota-flow-post-video";
const BILLING_NOTIFICATION_ID = "ultra-quota-colab-billing";
const BILLING_ALERT_COOLDOWN_MS = 15 * 60 * 1000;
const FLOW_JOB_COOLDOWN_MS = 30 * 1000;
const LOCAL_HUD_PUSH_URL = "http://127.0.0.1:17890/push";

let syncInFlight = false;
let pumpInFlight = false;
let pumpRerun = false;
let pumpTimer = null;
let batchHadComfyActive = false;
let lastExtensionFlowSubmitAt = 0;

async function loadState() {
  const stored = await chrome.storage.local.get(STORAGE_KEY);
  return normalizeQuotaState(stored?.[STORAGE_KEY]);
}

async function loadTaskState() {
  const stored = await chrome.storage.local.get(TASKS_STORAGE_KEY);
  return normalizeTaskState(stored?.[TASKS_STORAGE_KEY]);
}

function buildTasksSnapshot(taskState) {
  const normalized = normalizeTaskState(taskState);
  return {
    colab: normalized.colab,
    summary: summarizeJobs(normalized),
    jobs: normalized.jobs,
  };
}

async function pushToLocalHud(quotaState, taskState) {
  try {
    const report = computeQuotaReport(quotaState);
    const tasks = buildTasksSnapshot(taskState);
    const advice = computeQuotaAdvice(report, tasks);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1200);
    await fetch(LOCAL_HUD_PUSH_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ok: true,
        quota: report,
        advice,
        tasks: {
          colab: tasks.colab,
          summary: tasks.summary,
          jobs: tasks.jobs.slice(0, 12),
        },
      }),
      signal: controller.signal,
    }).finally(() => clearTimeout(timer));
  } catch {
    // Desktop HUD is optional; ignore silently when not running.
  }
}

async function refreshBadge(quotaState, taskStateOverride = null) {
  try {
    const taskState = taskStateOverride || (await loadTaskState());
    const colabPools = quotaState.pools.filter((p) => p.syncSource === "quota_colab");
    const activeSessions = colabPools.reduce((sum, p) => sum + (Number(p.meta?.activeSessions) || 0), 0);
    if (activeSessions > 0) {
      await chrome.action.setBadgeText({ text: String(activeSessions) });
      await chrome.action.setBadgeBackgroundColor({ color: "#c4242a" });
      await chrome.action.setTitle({
        title: `UltraQuota — 警告：Colab 有 ${activeSessions} 个活跃会话正在计费`,
      });
      return;
    }

    const summary = summarizeJobs(taskState);
    if (summary.running > 0 || summary.queued > 0) {
      const totalActive = summary.running + summary.queued;
      await chrome.action.setBadgeText({ text: String(totalActive) });
      await chrome.action.setBadgeBackgroundColor({ color: "#1d5fbf" });
      await chrome.action.setTitle({
        title: `UltraQuota — 队列执行中：运行 ${summary.running} / 排队 ${summary.queued}`,
      });
      return;
    }

    const report = computeQuotaReport(quotaState);
    if (report.overBudgetPools.length > 0 && quotaState.settings.notifyOnBudgetOverrun) {
      await chrome.action.setBadgeText({ text: "!" });
      await chrome.action.setBadgeBackgroundColor({ color: "#92400e" });
      await chrome.action.setTitle({
        title: `UltraQuota — ${report.overBudgetPools.length} 项配额已超日/月预算`,
      });
      return;
    }
    await chrome.action.setBadgeText({ text: "" });
    await chrome.action.setTitle({ title: "UltraQuota — 查看 Google AI 实时余量与调用队列" });
  } catch {
    // Ignore badge errors during service worker shutdown.
  }
}

async function saveState(state, taskStateOverride = null) {
  const normalized = normalizeQuotaState(state);
  await chrome.storage.local.set({ [STORAGE_KEY]: normalized });
  const tasks = taskStateOverride || (await loadTaskState());
  await refreshBadge(normalized, tasks);
  void pushToLocalHud(normalized, tasks);
  return normalized;
}

async function saveTaskState(taskState, quotaStateOverride = null) {
  const normalized = normalizeTaskState(taskState);
  await chrome.storage.local.set({ [TASKS_STORAGE_KEY]: normalized });
  const quotaState = quotaStateOverride || (await loadState());
  await refreshBadge(quotaState, normalized);
  void pushToLocalHud(quotaState, normalized);
  return normalized;
}

async function configureAlarm(intervalMinutes) {
  await chrome.alarms.clear(AUTO_SYNC_ALARM);
  const mins = Math.max(0, Number(intervalMinutes) || 0);
  if (mins >= 5) {
    chrome.alarms.create(AUTO_SYNC_ALARM, { periodInMinutes: mins });
  }
}

async function updatePumpAlarm(hasActiveJobs) {
  if (hasActiveJobs) {
    chrome.alarms.create(TASK_PUMP_ALARM, { periodInMinutes: 0.5 });
  } else {
    await chrome.alarms.clear(TASK_PUMP_ALARM);
  }
}

function scheduleFastPump(ms = 4000) {
  if (pumpTimer) clearTimeout(pumpTimer);
  pumpTimer = setTimeout(() => {
    pumpTimer = null;
    void triggerPump();
  }, ms);
}

function withTimeout(promise, ms, message) {
  let timer = null;
  return Promise.race([
    promise.finally(() => {
      if (timer) clearTimeout(timer);
    }),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    }),
  ]);
}

function waitTabComplete(tabId) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      reject(new Error("页面加载超时"));
    }, 20000);
    function listener(id, info) {
      if (id === tabId && info.status === "complete") {
        clearTimeout(timeout);
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    }
    chrome.tabs.onUpdated.addListener(listener);
    chrome.tabs
      .get(tabId)
      .then((tab) => {
        if (tab?.status === "complete") {
          clearTimeout(timeout);
          chrome.tabs.onUpdated.removeListener(listener);
          resolve();
        }
      })
      .catch((err) => {
        clearTimeout(timeout);
        chrome.tabs.onUpdated.removeListener(listener);
        reject(err);
      });
  });
}

async function hasComfyOriginPermission(rawUrl) {
  const pattern = optionalOriginPatternForComfyUrl(rawUrl);
  if (!pattern) return { ok: false, pattern: "" };
  const granted = await chrome.permissions.contains({ origins: [pattern] });
  return { ok: granted, pattern };
}

async function assertComfyOriginPermission(rawUrl) {
  const check = await hasComfyOriginPermission(rawUrl);
  if (!check.ok) {
    throw new Error(`尚未授权访问 ${check.pattern}，请在「调用与队列」顶栏点击「授权隧道域名」后再试`);
  }
  return check.pattern;
}

async function openOrReuseSilentTab(spec, customUrl = "", preferPathPrefix = "") {
  const targetUrl = customUrl || spec.defaultUrl;
  const existing = await chrome.tabs.query({ url: `${spec.origin}/*` });
  const liveTabs = existing.filter((t) => !t.discarded && !t.frozen);
  const prefix = preferPathPrefix || spec.pathPrefix || "";
  const matched = prefix
    ? liveTabs.find((t) => {
        try {
          return new URL(t.url || "").pathname.startsWith(prefix);
        } catch {
          return false;
        }
      }) || liveTabs[0]
    : liveTabs[0];

  if (matched?.id) {
    return { tab: matched, createdTemp: false, targetUrl };
  }
  const created = await chrome.tabs.create({ url: targetUrl, active: false });
  return { tab: created, createdTemp: true, targetUrl };
}

async function runPageActionInTab(tabId, action, payload = {}, timeoutMs = 45000) {
  await waitTabComplete(tabId);
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ["shared/dom-readers.js"],
  });
  const resp = await withTimeout(
    chrome.tabs.sendMessage(tabId, {
      type: "ULTRA_QUOTA_ACTION",
      action,
      payload,
    }),
    timeoutMs,
    `页面操作超时：${action}`,
  );
  if (!resp?.ok) {
    throw new Error(resp?.error || `页面操作失败：${action}`);
  }
  return resp.result;
}

async function probeSourceInTab(spec, tabId, createdTemp) {
  await waitTabComplete(tabId);
  if (createdTemp) {
    await new Promise((r) => setTimeout(r, 1200));
  }
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ["shared/dom-readers.js"],
  });
  const resp = await withTimeout(
    chrome.tabs.sendMessage(tabId, {
      type: "ULTRA_QUOTA_READ",
      preset: spec.basePoolId,
    }),
    createdTemp ? 18000 : 10000,
    "后台标签页响应超时",
  );
  if (!resp?.ok || !resp.quota) {
    throw new Error(resp?.error || "未读取到页面可见余量");
  }
  return resp.quota;
}

async function probeGcpBillingCredits(billingAccountId) {
  const cleanId = String(billingAccountId || "").trim();
  if (!cleanId) return null;
  const targetUrl = `https://console.cloud.google.com/billing/${encodeURIComponent(cleanId)}/credits/all`;
  const spec = {
    basePoolId: "gcp_billing_credits",
    origin: "https://console.cloud.google.com",
    pathPrefix: `/billing/${cleanId}/credits`,
    defaultUrl: targetUrl,
  };
  let { tab, createdTemp } = await openOrReuseSilentTab(spec, targetUrl, spec.pathPrefix);
  try {
    return await probeSourceInTab(spec, tab.id, createdTemp);
  } catch {
    return null;
  } finally {
    if (createdTemp && tab?.id) {
      await chrome.tabs.remove(tab.id).catch(() => {});
    }
  }
}

async function probeOneSource(sourceId, state) {
  const spec = QUOTA_SOURCES[sourceId];
  if (!spec) throw new Error(`未知采集源：${sourceId}`);
  const customUrl = sourceId === "quota_colab" ? state.settings.colabNotebookUrl : "";
  let { tab, createdTemp, targetUrl } = await openOrReuseSilentTab(spec, customUrl);
  let probe;
  try {
    try {
      probe = await probeSourceInTab(spec, tab.id, createdTemp);
    } catch (err) {
      if (!createdTemp && /超时|Receiving end does not exist|Frame with ID/i.test(String(err?.message || err))) {
        tab = await chrome.tabs.create({ url: targetUrl, active: false });
        createdTemp = true;
        probe = await probeSourceInTab(spec, tab.id, createdTemp);
      } else {
        throw err;
      }
    }
  } finally {
    if (createdTemp && tab?.id) {
      await chrome.tabs.remove(tab.id).catch(() => {});
    }
  }

  // Enrich AI Studio billing with real-time GCP / Vertex AI remaining promotional credits
  if (sourceId === "quota_aistudio" && probe) {
    const existingPool = state.pools.find((p) => p.id === "aistudio_billing");
    const billingId = String(probe.billingAccountId || existingPool?.meta?.billingAccountId || "").trim();
    if (billingId) {
      const liveCredits = await probeGcpBillingCredits(billingId);
      if (liveCredits && liveCredits.balance !== null && liveCredits.balance !== undefined) {
        probe = {
          ...probe,
          accountEmail: probe.accountEmail || liveCredits.accountEmail || "",
          billingAccountId: billingId,
          balance: liveCredits.balance,
          originalCreditsUsd: liveCredits.originalCreditsUsd,
          creditsUsedUsd: liveCredits.creditsUsedUsd,
          activeCreditCount: liveCredits.activeCreditCount,
          creditName: liveCredits.creditName || "",
          creditEndDate: liveCredits.creditEndDate || "",
          creditSource: "gcp_console",
        };
      }
    }
  }

  return probe;
}

async function maybeNotifyColabBilling(state) {
  if (!state.settings.notifyOnColabBilling || !state.activeSessionWarning) return state;
  const now = Date.now();
  if (now - (state.lastBillingAlertAt || 0) < BILLING_ALERT_COOLDOWN_MS) return state;
  state.lastBillingAlertAt = now;
  try {
    await chrome.notifications.create(BILLING_NOTIFICATION_ID, {
      type: "basic",
      iconUrl: chrome.runtime.getURL("assets/icons/icon128.png"),
      title: "UltraQuota · Colab 正在计费提醒",
      message: state.activeSessionWarning,
      priority: 2,
    });
  } catch {
    // Notification permission may be muted by OS.
  }
  return state;
}

async function syncSources(requestedSources = null) {
  if (syncInFlight) {
    const state = await loadState();
    return {
      ok: true,
      skipped: true,
      reason: "已有同步任务在进行中",
      results: [],
      report: computeQuotaReport(state),
    };
  }
  syncInFlight = true;
  try {
    let state = await loadState();
    const allSources = Object.keys(QUOTA_SOURCES);
    const sources =
      Array.isArray(requestedSources) && requestedSources.length
        ? requestedSources.filter((id) => QUOTA_SOURCES[id])
        : allSources;

    const results = [];
    for (const sourceId of sources) {
      try {
        const probe = await probeOneSource(sourceId, state);
        if (probe.balance === null && !probe.accountEmail) {
          results.push({ sourceId, ok: false, error: "未检测到已登录账号，请先在 Chrome 登录该 Google 服务" });
          continue;
        }
        const applied = applyQuotaProbe(state, sourceId, probe);
        state = applied.state;
        results.push(applied.summary);
      } catch (err) {
        results.push({ sourceId, ok: false, error: err?.message || String(err) });
      }
    }

    state.lastSyncResults = results;
    state = await maybeNotifyColabBilling(state);
    state = await saveState(state);
    return {
      ok: true,
      skipped: false,
      results,
      report: computeQuotaReport(state),
    };
  } finally {
    syncInFlight = false;
  }
}

// MARK: - Colab Start / Stop / Status Lifecycle

async function findOrOpenColabTab(notebookUrl = "", createIfMissing = true) {
  const existing = await chrome.tabs.query({ url: "https://colab.research.google.com/*" });
  const live = existing.filter((t) => !t.discarded && !t.frozen);
  const driveTab = live.find((t) => /\/drive\/|\/github\//i.test(t.url || "")) || live[0];
  if (driveTab?.id) return driveTab;
  if (!createIfMissing) return null;
  const target = notebookUrl || "https://colab.research.google.com/";
  return chrome.tabs.create({ url: target, active: false });
}

async function handleColabAction(action, payload = {}) {
  let quotaState = await loadState();
  let taskState = await loadTaskState();
  const notebookUrl = String(payload.notebookUrl || quotaState.settings.colabNotebookUrl || "").trim();

  if (notebookUrl && notebookUrl !== quotaState.settings.colabNotebookUrl) {
    quotaState = updateSettings(quotaState, { colabNotebookUrl: notebookUrl });
  }

  if (action === "status") {
    const tab = await findOrOpenColabTab(notebookUrl, false);
    if (!tab?.id) {
      taskState.colab = {
        ...taskState.colab,
        isConnected: false,
        statusText: "未检测到已打开的 Colab 笔记本",
        updatedAt: Date.now(),
      };
      taskState = await saveTaskState(taskState, quotaState);
      return { ok: true, colab: taskState.colab, tasks: buildTasksSnapshot(taskState) };
    }
    const res = await runPageActionInTab(tab.id, "colab_status", {}, 12000);
    taskState.colab.isConnected = Boolean(res.isConnected);
    if (res.comfyUrl) {
      taskState.colab.comfyUrl = res.comfyUrl;
      quotaState = updateSettings(quotaState, { comfyUrl: res.comfyUrl });
    }
    taskState.colab.statusText = res.isConnected
      ? res.comfyUrl
        ? `运行中 · 已识别隧道 ${res.comfyUrl}`
        : "运行中（暂未检测到 ComfyUI 隧道）"
      : "未连接（已停表）";
    taskState.colab.updatedAt = Date.now();
    quotaState = await saveState(quotaState, taskState);
    taskState = await saveTaskState(taskState, quotaState);
    return {
      ok: true,
      colab: taskState.colab,
      report: computeQuotaReport(quotaState),
      tasks: buildTasksSnapshot(taskState),
    };
  }

  const tab = await findOrOpenColabTab(notebookUrl, true);
  if (!tab?.id) throw new Error("无法打开 Colab 笔记本页面");

  if (action === "start") {
    const colabPool = quotaState.pools.find((p) => p.syncSource === "quota_colab");
    taskState.colab.statusText = "正在启动 Colab 并等待 ComfyUI 隧道...";
    taskState.colab.updatedAt = Date.now();
    taskState = await saveTaskState(taskState, quotaState);

    const res = await runPageActionInTab(
      tab.id,
      "colab_start",
      { forceRestart: Boolean(payload.forceRestart), timeoutMs: 8 * 60 * 1000 },
      8.5 * 60 * 1000,
    );
    taskState = await loadTaskState();
    quotaState = await loadState();
    const now = Date.now();
    taskState.colab = {
      isConnected: true,
      comfyUrl: res.comfyUrl || taskState.colab.comfyUrl || "",
      statusText: res.message || "ComfyUI 已启动",
      sessionStartedAt: taskState.colab.sessionStartedAt || now,
      sessionStartBalance: colabPool?.balance ?? null,
      updatedAt: now,
    };
    if (res.comfyUrl) {
      quotaState = updateSettings(quotaState, { comfyUrl: res.comfyUrl });
    }
    quotaState = await saveState(quotaState, taskState);
    taskState = await saveTaskState(taskState, quotaState);
    void triggerPump();
    return {
      ok: true,
      result: res,
      colab: taskState.colab,
      report: computeQuotaReport(quotaState),
      tasks: buildTasksSnapshot(taskState),
    };
  }

  if (action === "stop") {
    const startedAt = taskState.colab.sessionStartedAt;
    taskState.colab.statusText = "正在断开 Colab 运行时停表...";
    taskState.colab.updatedAt = Date.now();
    taskState = await saveTaskState(taskState, quotaState);

    const res = await runPageActionInTab(tab.id, "colab_stop", {}, 35000);
    taskState = await loadTaskState();
    quotaState = await loadState();
    const now = Date.now();
    taskState.colab = {
      isConnected: false,
      comfyUrl: "",
      statusText: res.message || "已断开并删除运行时（已停止计费）",
      sessionStartedAt: null,
      sessionStartBalance: null,
      updatedAt: now,
    };
    quotaState.activeSessionWarning = "";
    quotaState = await saveState(quotaState, taskState);
    taskState = await saveTaskState(taskState, quotaState);

    // Re-probe Colab balance right after stopping to capture real CU delta automatically.
    let deltaRecorded = 0;
    try {
      const synced = await syncSources(["quota_colab"]);
      const first = synced?.results?.[0];
      if (first?.ok && Number(first.deltaRecorded) > 0) {
        deltaRecorded = Number(first.deltaRecorded);
      }
      quotaState = await loadState();
    } catch {
      // Fall back to duration estimate below if probe didn't run.
    }

    if (deltaRecorded <= 0 && startedAt && now - startedAt >= 30_000) {
      const mins = Math.max(1, Math.round((now - startedAt) / 60_000));
      const rate = Number(quotaState.settings.gpuRatePerHour) || 2.0;
      const estCu = roundNum(((now - startedAt) / 3_600_000) * rate, 2);
      if (estCu > 0) {
        const booked = recordTaskUsage(
          quotaState,
          {
            poolId: "colab_cu",
            amount: estCu,
            source: "colab_session",
            note: `Colab 停表结算（运行约 ${mins} 分钟 · ${quotaState.settings.gpuProfile}）`,
            adjustBalance: false,
          },
          now,
        );
        quotaState = await saveState(booked.state, taskState);
      }
    }

    return {
      ok: true,
      result: res,
      colab: taskState.colab,
      report: computeQuotaReport(quotaState),
      tasks: buildTasksSnapshot(taskState),
    };
  }

  throw new Error(`不支持的 Colab 操作：${action}`);
}

// MARK: - Dual-Lane Queue Pump (ComfyUI FastH3 + Google Flow)

async function triggerPump() {
  if (pumpInFlight) {
    pumpRerun = true;
    return;
  }
  pumpInFlight = true;
  try {
    do {
      pumpRerun = false;
      await pumpOnce();
    } while (pumpRerun);
  } finally {
    pumpInFlight = false;
  }
}

async function pumpComfyLane(taskState, quotaState) {
  let state = taskState;
  let qState = quotaState;
  const active = state.jobs.find((j) => j.runner === "comfy_h3" && (j.status === "uploading" || j.status === "running"));

  if (active) {
    batchHadComfyActive = true;
    if (active.status === "uploading") {
      return { state, qState, needsFastPoll: true };
    }
    const base = normalizeComfyUrl(active.comfyUrl || state.colab.comfyUrl || qState.settings.comfyUrl || "");
    if (!base || !active.promptId) {
      active.status = "error";
      active.error = "缺少 ComfyUI 地址或 promptId";
      active.statusText = active.error;
      active.completedAt = Date.now();
      active.updatedAt = active.completedAt;
      return { state, qState, rerun: true };
    }

    try {
      await assertComfyOriginPermission(base);
      const poll = await pollComfyPrompt(base, active.promptId);
      const now = Date.now();
      const elapsed = Math.max(1, Math.round((now - (active.startedAt || active.createdAt)) / 1000));
      active.elapsedSec = elapsed;

      if (poll.state === "completed") {
        active.status = "completed";
        active.outputs = poll.files || [];
        active.error = "";
        active.completedAt = now;
        active.updatedAt = now;

        // Auto-record CU usage (prefer real delta if Colab sync sees a drop, else duration estimate).
        let recordedAmount = 0;
        let method = "estimate";
        try {
          const probe = await probeOneSource("quota_colab", qState);
          if (probe?.balance !== null && probe?.balance !== undefined) {
            const applied = applyQuotaProbe(qState, "quota_colab", probe, now);
            qState = applied.state;
            if (Number(applied.summary?.deltaRecorded) > 0) {
              recordedAmount = Number(applied.summary.deltaRecorded);
              method = "delta";
            }
          }
        } catch {
          // Ignore probe errors; fallback to estimate below.
        }
        if (recordedAmount <= 0) {
          const rate = Number(qState.settings.gpuRatePerHour) || 2.0;
          const est = roundNum((elapsed / 3600) * rate, 2);
          if (est > 0) {
            recordedAmount = est;
            const booked = recordTaskUsage(
              qState,
              {
                poolId: "colab_cu",
                amount: est,
                source: "task_auto",
                note: `FastH3 出片估算：${active.label}（${elapsed}s · ${qState.settings.gpuProfile}）`,
                adjustBalance: false,
              },
              now,
            );
            qState = booked.state;
          }
        }
        if (recordedAmount > 0) {
          active.usageRecorded = { poolId: "colab_cu", amount: recordedAmount, unit: "CU", method };
          active.statusText = `出片完成 · ${method === "delta" ? "实扣" : "估算"} ${recordedAmount} CU（耗时 ${elapsed}s）`;
        } else {
          active.statusText = `出片完成（耗时 ${elapsed}s）`;
        }
        return { state, qState, rerun: true };
      }

      if (poll.state === "error") {
        active.status = "error";
        active.error = "ComfyUI 执行出错，请查看 Colab 单元格日志";
        active.statusText = active.error;
        active.completedAt = now;
        active.updatedAt = now;
        return { state, qState, rerun: true };
      }

      const pos = poll.pendingPosition > 0 ? `ComfyUI 队列第 ${poll.pendingPosition} 位` : "ComfyUI 生成中";
      active.statusText = `${pos} · 已耗时 ${elapsed}s`;
      active.pollFailures = 0;
      active.updatedAt = now;
      return { state, qState, needsFastPoll: true };
    } catch (err) {
      active.pollFailures = (Number(active.pollFailures) || 0) + 1;
      active.updatedAt = Date.now();
      if (active.pollFailures >= 6) {
        active.status = "error";
        active.error = `轮询 ComfyUI 失败：${err?.message || err}`;
        active.statusText = active.error;
        active.completedAt = Date.now();
        return { state, qState, rerun: true };
      }
      active.statusText = `ComfyUI 状态重连中 (${active.pollFailures}/6)`;
      return { state, qState, needsFastPoll: true };
    }
  }

  // Pick next queued ComfyUI job (FIFO)
  const nextJob = state.jobs
    .filter((j) => j.runner === "comfy_h3" && j.status === "queued")
    .sort((a, b) => a.createdAt - b.createdAt)[0];

  if (nextJob) {
    const base = normalizeComfyUrl(state.colab.comfyUrl || qState.settings.comfyUrl || nextJob.comfyUrl || "");
    if (!base) {
      nextJob.statusText = "排队等待中：请先点击「开机并抓隧道」或填入 ComfyUI 地址";
      nextJob.updatedAt = Date.now();
      return { state, qState, needsSlowPoll: true };
    }

    const perm = await hasComfyOriginPermission(base).catch((err) => ({ ok: false, error: err?.message || String(err) }));
    if (!perm.ok) {
      nextJob.statusText = perm.error || `等待授权隧道域名 ${perm.pattern}（请在顶栏点授权）`;
      nextJob.updatedAt = Date.now();
      return { state, qState, needsSlowPoll: true };
    }

    batchHadComfyActive = true;
    nextJob.comfyUrl = base;
    nextJob.status = "uploading";
    nextJob.statusText = "正在校验 ComfyUI 并上传本地参考图...";
    nextJob.startedAt = Date.now();
    nextJob.updatedAt = nextJob.startedAt;
    nextJob.error = "";
    state = await saveTaskState(state, qState);

    try {
      const health = await checkComfyHealth(base);
      const uploadedNames = [];
      for (let i = 0; i < nextJob.refIds.length; i += 1) {
        const refId = nextJob.refIds[i];
        const rec = await getRefBlob(refId);
        if (!rec?.blob) throw new Error(`参考图 ${nextJob.refNames[i] || refId} 缓存已失效，请重新添加任务`);
        uploadedNames.push(await uploadBlobToComfy(base, rec.blob, rec.name || nextJob.refNames[i]));
      }
      if (nextJob.mode === "omniref" && uploadedNames.length === 0) {
        throw new Error("FastH3 OmniRef 至少需要 1 张参考图");
      }

      const built =
        nextJob.mode === "omniref"
          ? buildOmniRefWorkflow({
              prompt: nextJob.prompt,
              refImageNames: uploadedNames,
              durationSeconds: nextJob.durationSeconds,
              aspectRatio: nextJob.aspectRatio,
              megapixels: nextJob.megapixels,
              seed: nextJob.seed,
              videoVae: health.preferredVideoVae,
            })
          : buildFl2vaWorkflow({
              prompt: nextJob.prompt,
              firstFrameName: uploadedNames[0] || "",
              lastFrameName: uploadedNames[1] || "",
              durationSeconds: nextJob.durationSeconds,
              aspectRatio: nextJob.aspectRatio,
              megapixels: nextJob.megapixels,
              seed: nextJob.seed,
              videoVae: health.preferredVideoVae,
            });

      const resp = await fetch(`${base}/prompt`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: built.prompt }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.prompt_id) {
        throw new Error(data?.error?.message || `提交 ComfyUI 失败（HTTP ${resp.status}）`);
      }

      // Reload fresh state in case user canceled during upload
      state = await loadTaskState();
      const fresh = state.jobs.find((j) => j.id === nextJob.id);
      if (!fresh || fresh.status === "canceled") {
        return { state, qState, rerun: true };
      }
      fresh.uploadedNames = uploadedNames;
      fresh.promptId = data.prompt_id;
      fresh.seed = built.meta.seed;
      fresh.status = "running";
      fresh.statusText = `已提交 ComfyUI (${data.prompt_id.slice(0, 8)})，生成中...`;
      fresh.updatedAt = Date.now();
      return { state, qState, needsFastPoll: true };
    } catch (err) {
      state = await loadTaskState();
      const fresh = state.jobs.find((j) => j.id === nextJob.id);
      if (fresh) {
        fresh.status = "error";
        fresh.error = err?.message || String(err);
        fresh.statusText = `提交失败：${fresh.error}`;
        fresh.completedAt = Date.now();
        fresh.updatedAt = fresh.completedAt;
      }
      return { state, qState, rerun: true };
    }
  }

  // Queue drained: optionally auto-stop Colab to prevent idle CU billing!
  if (batchHadComfyActive) {
    batchHadComfyActive = false;
    if (qState.settings.autoStopColabWhenIdle && state.colab.isConnected) {
      try {
        await handleColabAction("stop", { notebookUrl: qState.settings.colabNotebookUrl });
        state = await loadTaskState();
        qState = await loadState();
      } catch (err) {
        state.colab.statusText = `队列已完成，但自动关机失败：${err?.message || err}`;
        state.colab.updatedAt = Date.now();
      }
    }
  }
  return { state, qState };
}

async function pumpFlowLane(taskState, quotaState) {
  let state = taskState;
  let qState = quotaState;
  const active = state.jobs.find((j) => j.runner === "google_flow" && (j.status === "uploading" || j.status === "running"));

  if (active) {
    const now = Date.now();
    const elapsed = Math.max(1, Math.round((now - (active.startedAt || active.createdAt)) / 1000));
    active.elapsedSec = elapsed;

    if (elapsed > 360) {
      active.status = "error";
      active.error = "等待 Google Flow 出片超过 6 分钟，请切到 Flow 标签页确认";
      active.statusText = active.error;
      active.completedAt = now;
      active.updatedAt = now;
      return { state, qState, rerun: true };
    }

    try {
      let tabId = active.flowTabId;
      if (tabId) {
        const exists = await chrome.tabs.get(tabId).catch(() => null);
        if (!exists?.id) tabId = null;
      }
      if (!tabId) {
        const tabs = await chrome.tabs.query({ url: "https://flow.google.com/project/*" });
        tabId = tabs.find((t) => !t.discarded && !t.frozen)?.id || null;
      }
      if (!tabId) throw new Error("未找到运行中的 Google Flow 项目标签页");
      active.flowTabId = tabId;

      const poll = await runPageActionInTab(
        tabId,
        "flow_poll",
        { baselineSrcs: active.flowBaselineSrcs },
        12000,
      );

      if (poll.state === "completed") {
        active.status = "completed";
        active.outputs = (poll.newOutputs || []).map((o) => ({
          filename: o.filename || "flow_output.png",
          url: o.url,
          type: o.type || "video_thumb",
        }));
        active.error = "";
        active.completedAt = now;
        active.updatedAt = now;

        if (active.mode === "flow_image") {
          const count = Math.max(1, Number(active.batchCount) || active.outputs.length || 1);
          const booked = recordTaskUsage(
            qState,
            {
              poolId: "flow_free_images",
              amount: count,
              source: "task_auto",
              note: `Flow 免费生图：${active.label}（0 积分 · ${count} 张）`,
              adjustBalance: false,
            },
            now,
          );
          qState = booked.state;
          active.usageRecorded = { poolId: "flow_free_images", amount: count, unit: "张", method: "free_count" };
          active.statusText = `免费生图完成 · 0 积分（计入今日免费图 ${count} 张，耗时 ${elapsed}s）`;
          return { state, qState, rerun: true };
        }

        // Re-read real Flow credits right after video generation to book exact credit delta!
        let creditSpent = 0;
        try {
          const probe = await probeOneSource("quota_flow", qState);
          if (probe?.balance !== null && probe?.balance !== undefined) {
            const applied = applyQuotaProbe(qState, "quota_flow", probe, now);
            qState = applied.state;
            if (Number(applied.summary?.deltaRecorded) > 0) {
              creditSpent = Number(applied.summary.deltaRecorded);
            } else if (active.beforeBalance !== null && active.beforeBalance > probe.balance) {
              creditSpent = roundNum(active.beforeBalance - probe.balance, 2);
            }
          }
        } catch {
          // Ignore probe errors if Flow popup failed transiently.
        }

        if (creditSpent > 0) {
          active.usageRecorded = { poolId: "google_flow", amount: creditSpent, unit: "积分", method: "delta" };
          active.statusText = `Flow 出片完成 · 实扣 ${creditSpent} 积分（耗时 ${elapsed}s）`;
        } else {
          active.statusText = `Flow 出片完成（耗时 ${elapsed}s，可在 Flow 页查看成片）`;
        }
        return { state, qState, rerun: true };
      }

      if (poll.state === "error") {
        active.status = "error";
        active.error = poll.error || "Google Flow 生成失败";
        active.statusText = active.error;
        active.completedAt = now;
        active.updatedAt = now;
        return { state, qState, rerun: true };
      }

      active.statusText = `${poll.progressText || "Flow 生成中"} · 已耗时 ${elapsed}s`;
      active.pollFailures = 0;
      active.updatedAt = now;
      return { state, qState, needsFastPoll: true };
    } catch (err) {
      active.pollFailures = (Number(active.pollFailures) || 0) + 1;
      active.updatedAt = now;
      if (active.pollFailures >= 5) {
        active.status = "error";
        active.error = `轮询 Google Flow 失败：${err?.message || err}`;
        active.statusText = active.error;
        active.completedAt = now;
        return { state, qState, rerun: true };
      }
      active.statusText = `Flow 进度重连中 (${active.pollFailures}/5)`;
      return { state, qState, needsFastPoll: true };
    }
  }

  // Pick next queued Flow job (FIFO)
  const nextJob = state.jobs
    .filter((j) => j.runner === "google_flow" && j.status === "queued")
    .sort((a, b) => a.createdAt - b.createdAt)[0];

  if (!nextJob) return { state, qState };

  // Enforce 30s cooldown after previous Google Flow generation finishes to avoid rate-limit / unusual activity checks.
  const lastFlowDoneAt = state.jobs
    .filter((j) => j.runner === "google_flow" && j.completedAt)
    .reduce((maxTs, j) => Math.max(maxTs, Number(j.completedAt) || 0), 0);
  const cooldownElapsed = lastFlowDoneAt > 0 ? Date.now() - lastFlowDoneAt : FLOW_JOB_COOLDOWN_MS;
  if (lastFlowDoneAt > 0 && cooldownElapsed < FLOW_JOB_COOLDOWN_MS) {
    const remainSec = Math.max(1, Math.ceil((FLOW_JOB_COOLDOWN_MS - cooldownElapsed) / 1000));
    nextJob.statusText = `频控冷却中 · 约 ${remainSec}s 后自动提交（间隔 30s）`;
    nextJob.updatedAt = Date.now();
    return { state, qState, needsFastPoll: true };
  }

  nextJob.status = "uploading";
  nextJob.statusText = "正在连接 Google Flow 页面并记录提交前积分...";
  nextJob.startedAt = Date.now();
  nextJob.updatedAt = nextJob.startedAt;
  nextJob.error = "";
  state = await saveTaskState(state, qState);

  try {
    // Snapshot Flow credit balance before submit so post-run delta is exact.
    try {
      const beforeProbe = await probeOneSource("quota_flow", qState);
      if (beforeProbe?.balance !== null && beforeProbe?.balance !== undefined) {
        const applied = applyQuotaProbe(qState, "quota_flow", beforeProbe);
        qState = applied.state;
        nextJob.beforeBalance = beforeProbe.balance;
      }
    } catch {
      const flowPool = qState.pools.find((p) => p.syncSource === "quota_flow");
      nextJob.beforeBalance = flowPool?.balance ?? null;
    }

    const customUrl = String(nextJob.projectUrl || qState.settings.flowProjectUrl || "").trim();
    const { tab } = await openOrReuseSilentTab(QUOTA_SOURCES.quota_flow, customUrl, "/project/");
    if (!tab?.id) throw new Error("无法打开 Google Flow 页面");

    lastExtensionFlowSubmitAt = Date.now();
    const submitted = await runPageActionInTab(
      tab.id,
      "flow_submit",
      {
        prompt: nextJob.prompt,
        mediaType: nextJob.mode === "flow_image" ? "image" : "video",
        batchCount: nextJob.batchCount || 1,
      },
      25000,
    );

    state = await loadTaskState();
    const fresh = state.jobs.find((j) => j.id === nextJob.id);
    if (!fresh || fresh.status === "canceled") return { state, qState, rerun: true };

    fresh.flowTabId = tab.id;
    fresh.projectUrl = submitted.projectUrl || customUrl || tab.url || "";
    fresh.flowBaselineSrcs = Array.isArray(submitted.baselineSrcs) ? submitted.baselineSrcs : [];
    fresh.flowSettingsText = submitted.settingsText || "";
    fresh.beforeBalance = nextJob.beforeBalance;
    fresh.status = "running";
    fresh.statusText = `已提交 Flow（${fresh.flowSettingsText || "默认配置"}），生成中...`;
    fresh.updatedAt = Date.now();
    return { state, qState, needsFastPoll: true };
  } catch (err) {
    state = await loadTaskState();
    const fresh = state.jobs.find((j) => j.id === nextJob.id);
    if (fresh) {
      fresh.status = "error";
      fresh.error = err?.message || String(err);
      fresh.statusText = `提交 Flow 失败：${fresh.error}`;
      fresh.completedAt = Date.now();
      fresh.updatedAt = fresh.completedAt;
    }
    return { state, qState, rerun: true };
  }
}

async function pumpOnce() {
  let taskState = await loadTaskState();
  let quotaState = await loadState();

  const comfyRes = await pumpComfyLane(taskState, quotaState);
  taskState = comfyRes.state;
  quotaState = comfyRes.qState;

  const flowRes = await pumpFlowLane(taskState, quotaState);
  taskState = flowRes.state;
  quotaState = flowRes.qState;

  quotaState = await saveState(quotaState, taskState);
  taskState = await saveTaskState(taskState, quotaState);

  const hasActive = taskState.jobs.some((j) => ACTIVE_JOB_STATUSES.has(j.status));
  await updatePumpAlarm(hasActive);

  if (comfyRes.rerun || flowRes.rerun) {
    pumpRerun = true;
    return;
  }
  if (comfyRes.needsFastPoll || flowRes.needsFastPoll) {
    scheduleFastPump(4500);
  } else if (comfyRes.needsSlowPoll || flowRes.needsSlowPoll) {
    scheduleFastPump(9000);
  } else if (pumpTimer) {
    clearTimeout(pumpTimer);
    pumpTimer = null;
  }
}

// MARK: - Navigation Helpers

async function openDashboardTab(poolId = "", view = "", runner = "", mode = "") {
  const baseUrl = chrome.runtime.getURL("dashboard.html");
  const hashParts = [];
  if (view) hashParts.push(`view=${encodeURIComponent(view)}`);
  if (runner) hashParts.push(`runner=${encodeURIComponent(runner)}`);
  if (mode) hashParts.push(`mode=${encodeURIComponent(mode)}`);
  if (poolId) hashParts.push(`pool=${encodeURIComponent(poolId)}`);
  const targetUrl = hashParts.length ? `${baseUrl}#${hashParts.join("&")}` : baseUrl;

  const existing = await chrome.tabs.query({ url: `${baseUrl}*` });
  if (existing[0]?.id) {
    await chrome.tabs.update(existing[0].id, { active: true, url: targetUrl });
    if (existing[0].windowId) {
      await chrome.windows.update(existing[0].windowId, { focused: true }).catch(() => {});
    }
    return { ok: true, tabId: existing[0].id };
  }
  const tab = await chrome.tabs.create({ url: targetUrl, active: true });
  return { ok: true, tabId: tab.id };
}

async function openSourceTab(sourceId) {
  const spec = QUOTA_SOURCES[sourceId];
  if (!spec) throw new Error(`未知来源：${sourceId}`);
  const state = await loadState();
  const billingId =
    sourceId === "quota_aistudio"
      ? String(state.pools.find((p) => p.id === "aistudio_billing")?.meta?.billingAccountId || "").trim()
      : "";
  const targetUrl =
    (sourceId === "quota_colab" && state.settings.colabNotebookUrl) ||
    (sourceId === "quota_flow" && state.settings.flowProjectUrl) ||
    (billingId && `https://console.cloud.google.com/billing/${encodeURIComponent(billingId)}/credits/all`) ||
    spec.defaultUrl;
  const queryOrigin = billingId ? "https://console.cloud.google.com" : spec.origin;
  const existing = await chrome.tabs.query({ url: `${queryOrigin}/*` });
  const matched = billingId ? existing.find((t) => (t.url || "").includes(`/billing/${billingId}`)) : existing[0];
  if (matched?.id) {
    await chrome.tabs.update(matched.id, { active: true });
    if (matched.windowId) {
      await chrome.windows.update(matched.windowId, { focused: true }).catch(() => {});
    }
    return { ok: true, tabId: matched.id };
  }
  const tab = await chrome.tabs.create({ url: targetUrl, active: true });
  return { ok: true, tabId: tab.id };
}

// MARK: - Chrome Lifecycle & Messaging

chrome.runtime.onInstalled.addListener(async () => {
  const state = await loadState();
  const tasks = await loadTaskState();
  await saveState(state, tasks);
  await configureAlarm(state.settings.autoSyncIntervalMinutes);
  await updatePumpAlarm(tasks.jobs.some((j) => ACTIVE_JOB_STATUSES.has(j.status)));
});

chrome.runtime.onStartup.addListener(async () => {
  const state = await loadState();
  const tasks = await loadTaskState();
  await refreshBadge(state, tasks);
  await configureAlarm(state.settings.autoSyncIntervalMinutes);
  if (tasks.jobs.some((j) => ACTIVE_JOB_STATUSES.has(j.status))) {
    await updatePumpAlarm(true);
    void triggerPump();
  }
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === AUTO_SYNC_ALARM) {
    void syncSources(null);
  } else if (alarm.name === TASK_PUMP_ALARM) {
    void triggerPump();
  } else if (alarm.name === FLOW_POST_VIDEO_SYNC_ALARM) {
    void syncSources(["quota_flow"]);
  }
});

chrome.notifications.onClicked.addListener((id) => {
  if (id === BILLING_NOTIFICATION_ID) {
    void openSourceTab("quota_colab");
    void chrome.notifications.clear(id);
  }
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const type = message?.type;
  if (!type) return false;

  (async () => {
    switch (type) {
      case "SW_SLEEP": {
        const ms = Math.min(15000, Math.max(0, Number(message.ms) || 0));
        await new Promise((r) => setTimeout(r, ms));
        return { ok: true };
      }
      case "GET_REPORT": {
        const [state, tasks] = await Promise.all([loadState(), loadTaskState()]);
        return { ok: true, report: computeQuotaReport(state), state, tasks: buildTasksSnapshot(tasks) };
      }
      case "GET_TASKS": {
        const tasks = await loadTaskState();
        return { ok: true, tasks: buildTasksSnapshot(tasks) };
      }
      case "SYNC_QUOTAS": {
        const res = await syncSources(Array.isArray(message.sources) ? message.sources : null);
        const tasks = await loadTaskState();
        return { ...res, tasks: buildTasksSnapshot(tasks) };
      }
      case "COLAB_ACTION": {
        return handleColabAction(message.action || "status", message.payload || {});
      }
      case "CHECK_COMFY": {
        const rawUrl = String(message.comfyUrl || "").trim();
        await assertComfyOriginPermission(rawUrl);
        const health = await checkComfyHealth(rawUrl);
        let qState = await loadState();
        let tState = await loadTaskState();
        qState = updateSettings(qState, { comfyUrl: health.comfyUrl });
        tState.colab.comfyUrl = health.comfyUrl;
        tState.colab.isConnected = true;
        tState.colab.statusText = `ComfyUI 在线（${health.hasOmniRef ? "OmniRef 就绪" : "已连接"}）`;
        tState.colab.updatedAt = Date.now();
        qState = await saveState(qState, tState);
        tState = await saveTaskState(tState, qState);
        void triggerPump();
        return { ok: true, health, report: computeQuotaReport(qState), tasks: buildTasksSnapshot(tState) };
      }
      case "ENQUEUE_JOB": {
        let qState = await loadState();
        let tState = await loadTaskState();
        const payload = { ...(message.payload || {}) };
        if (payload.comfyUrl) {
          const clean = normalizeComfyUrl(payload.comfyUrl);
          payload.comfyUrl = clean;
          tState.colab.comfyUrl = clean;
          qState = updateSettings(qState, { comfyUrl: clean });
        }
        if (payload.projectUrl) {
          qState = updateSettings(qState, { flowProjectUrl: payload.projectUrl });
        }
        const enq = enqueueJob(tState, payload);
        qState = await saveState(qState, enq.state);
        tState = await saveTaskState(enq.state, qState);
        void triggerPump();
        return { ok: true, job: enq.job, report: computeQuotaReport(qState), tasks: buildTasksSnapshot(tState) };
      }
      case "CANCEL_JOB": {
        let tState = await loadTaskState();
        const target = tState.jobs.find((j) => j.id === message.jobId);
        if (target?.runner === "comfy_h3" && target.status === "running" && target.comfyUrl) {
          const perm = await hasComfyOriginPermission(target.comfyUrl).catch(() => ({ ok: false }));
          if (perm.ok) {
            await fetch(`${normalizeComfyUrl(target.comfyUrl)}/interrupt`, { method: "POST" }).catch(() => {});
          }
        }
        const res = cancelJob(tState, message.jobId);
        tState = await saveTaskState(res.state);
        void triggerPump();
        return { ok: true, tasks: buildTasksSnapshot(tState) };
      }
      case "RETRY_JOB": {
        const tState = await loadTaskState();
        const res = retryJob(tState, message.jobId);
        const saved = await saveTaskState(res.state);
        void triggerPump();
        return { ok: true, job: res.job, tasks: buildTasksSnapshot(saved) };
      }
      case "DELETE_JOB": {
        const tState = await loadTaskState();
        const res = deleteJob(tState, message.jobId);
        if (res.removed?.refIds?.length) {
          await deleteRefBlobs(res.removed.refIds).catch(() => {});
        }
        const saved = await saveTaskState(res.state);
        return { ok: true, tasks: buildTasksSnapshot(saved) };
      }
      case "CLEAR_FINISHED_JOBS": {
        const tState = await loadTaskState();
        const res = clearFinishedJobs(tState);
        const refIds = res.removed.flatMap((j) => j.refIds || []);
        if (refIds.length) await deleteRefBlobs(refIds).catch(() => {});
        const saved = await saveTaskState(res.state);
        return { ok: true, tasks: buildTasksSnapshot(saved) };
      }
      case "RECORD_EVENT": {
        const current = await loadState();
        const next = await saveState(recordManualEvent(current, message.payload || {}));
        return { ok: true, report: computeQuotaReport(next) };
      }
      case "FLOW_PAGE_GENERATION": {
        const payload = message.payload || {};
        const now = Date.now();
        // Skip triggers originated by our own extension queue runner to prevent double-counting.
        if (now - lastExtensionFlowSubmitAt < 8000) {
          return { ok: true, skipped: "extension_runner" };
        }
        const mediaType = payload.mediaType === "video" ? "video" : payload.mediaType === "image" ? "image" : "";
        if (!mediaType) return { ok: true, skipped: "unknown_mode" };

        if (mediaType === "image") {
          const count = Math.min(8, Math.max(1, Number(payload.count) || 1));
          const modelLabel = String(payload.model || "Nano Banana 3").trim();
          const resLabel = String(payload.resolution || "").trim();
          const modelDisplay = resLabel ? `${modelLabel} ${resLabel}` : modelLabel;
          const promptPart = String(payload.promptSnippet || "").trim();
          let qState = await loadState();
          const freePool = qState.pools.find((p) => p.id === "flow_free_images");
          const email = String(payload.accountEmail || "").trim().toLowerCase();
          if (freePool && email && !freePool.account) {
            freePool.account = email;
          }
          const rec = recordTaskUsage(
            qState,
            {
              poolId: "flow_free_images",
              amount: count,
              source: "flow_auto_track",
              adjustBalance: false,
              note: `Flow 网页自动监听：${modelDisplay} x${count}（0 积分）${promptPart ? ` · ${promptPart.slice(0, 42)}` : ""}`,
            },
            now,
          );
          const saved = await saveState(rec.state);
          return { ok: true, tracked: "flow_free_images", count, report: computeQuotaReport(saved) };
        }

        // Video generation on Flow page: schedule a delayed silent credit re-sync so real credit delta is captured.
        chrome.alarms.create(FLOW_POST_VIDEO_SYNC_ALARM, { delayInMinutes: 1.5 });
        return { ok: true, tracked: "flow_video_sync_scheduled" };
      }
      case "UPSERT_POOL": {
        const current = await loadState();
        const { state: nextState, poolId } = upsertPool(current, message.payload || {});
        const saved = await saveState(nextState);
        return { ok: true, poolId, report: computeQuotaReport(saved) };
      }
      case "DELETE_POOL": {
        const current = await loadState();
        const saved = await saveState(deletePool(current, message.poolId));
        return { ok: true, report: computeQuotaReport(saved) };
      }
      case "DELETE_EVENT": {
        const current = await loadState();
        const saved = await saveState(deleteEvent(current, message.eventId, message.revertBalance !== false));
        return { ok: true, report: computeQuotaReport(saved) };
      }
      case "UPDATE_SETTINGS": {
        const current = await loadState();
        const saved = await saveState(updateSettings(current, message.patch || {}));
        await configureAlarm(saved.settings.autoSyncIntervalMinutes);
        return { ok: true, report: computeQuotaReport(saved) };
      }
      case "EXPORT_BACKUP": {
        const [state, tasks] = await Promise.all([loadState(), loadTaskState()]);
        return { ok: true, backup: { ...state, tasks } };
      }
      case "IMPORT_BACKUP": {
        const raw = message.backup || {};
        const saved = await saveState(raw);
        if (raw.tasks) await saveTaskState(raw.tasks, saved);
        await configureAlarm(saved.settings.autoSyncIntervalMinutes);
        return { ok: true, report: computeQuotaReport(saved), tasks: buildTasksSnapshot(await loadTaskState()) };
      }
      case "OPEN_DASHBOARD": {
        return openDashboardTab(message.poolId || "", message.view || "", message.runner || "", message.mode || "");
      }
      case "OPEN_SOURCE_TAB": {
        return openSourceTab(message.sourceId);
      }
      default:
        return { ok: false, error: `Unsupported message type: ${type}` };
    }
  })()
    .then(sendResponse)
    .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
  return true;
});
