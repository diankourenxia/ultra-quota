import { buildDemoQuotaState, computeQuotaReport } from "./shared/quota-ledger.js";
import { buildDemoTaskState, summarizeJobs } from "./shared/task-queue.js";
import { computeQuotaAdvice } from "./shared/quota-advisor.js";

const hasChromeRuntime = typeof chrome !== "undefined" && Boolean(chrome.runtime?.sendMessage);

const els = {
  account: document.getElementById("pop-account"),
  openDashboard: document.getElementById("pop-open-dashboard"),
  alert: document.getElementById("pop-alert"),
  alertText: document.getElementById("pop-alert-text"),
  openColab: document.getElementById("pop-open-colab"),
  ledger: document.getElementById("pop-ledger"),
  adviceTag: document.getElementById("pop-advice-tag"),
  adviceText: document.getElementById("pop-advice-text"),
  studioSummary: document.getElementById("pop-studio-summary"),
  callFlowImg: document.getElementById("pop-call-flow-img"),
  callFlow: document.getElementById("pop-call-flow"),
  callH3: document.getElementById("pop-call-h3"),
  status: document.getElementById("pop-status"),
  syncBtn: document.getElementById("pop-sync-btn"),
  freshness: document.getElementById("pop-freshness"),
};

function sendBg(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, (resp) => {
      const err = chrome.runtime.lastError;
      if (err) reject(new Error(err.message));
      else if (resp?.ok === false) reject(new Error(resp.error || "操作失败"));
      else resolve(resp);
    });
  });
}

function fmtNum(val) {
  if (val === null || val === undefined || Number.isNaN(Number(val))) return "—";
  const n = Number(val);
  const rounded = Number.isInteger(n) ? n : Math.round(n * 100) / 100;
  return rounded.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

function fmtClock(ts) {
  if (!ts) return "尚未同步";
  const d = new Date(ts);
  const pad = (v) => String(v).padStart(2, "0");
  return `同步 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function describeMeta(item) {
  const { pool, today } = item;
  const meta = pool.meta || {};
  if (pool.syncSource === "quota_colab") {
    const sess = Number(meta.activeSessions) || 0;
    const plan = meta.plan || "Colab";
    return sess > 0 ? `${plan} · ${sess} 个会话计费中` : `${plan} · 今日已用 ${fmtNum(today.used)} CU`;
  }
  if (pool.syncSource === "quota_flow") {
    return meta.resetAt ? `重置 ${meta.resetAt}` : `今日已用 ${fmtNum(today.used)} 积分`;
  }
  if (pool.syncSource === "quota_drive") {
    if (meta.usedGb !== undefined && meta.totalGb !== undefined) {
      const tb = meta.totalGb >= 1024 ? `${fmtNum(meta.totalGb / 1024)} TB` : `${fmtNum(meta.totalGb)} GB`;
      return `已用 ${fmtNum(meta.usedGb)} GB / ${tb}`;
    }
    return "Google Drive 存储余量";
  }
  if (pool.id === "flow_free_images") {
    const model = meta.model || "Nano Banana 3";
    return `0 积分 · ${model} (1K 600+2K 300) · 今日已用 ${fmtNum(today.used)} 张`;
  }
  if (pool.syncSource === "quota_aistudio") {
    if (meta.originalCreditsUsd !== undefined && meta.originalCreditsUsd !== null) {
      const used = meta.creditsUsedUsd ?? Math.max(0, Math.round((meta.originalCreditsUsd - (item.account.balance ?? 0)) * 100) / 100);
      return `Vertex + AI Studio · 原额 $${fmtNum(meta.originalCreditsUsd)} · 已抵扣 $${fmtNum(used)}`;
    }
    return meta.tierCapUsd ? `Vertex + AI Studio · 层级上限 $${fmtNum(meta.tierCapUsd)}` : "Vertex / AI Studio GCP 赠金";
  }
  return `今日余 ${today.limit > 0 ? fmtNum(today.signedRemaining) : "—"} ${pool.unit}`;
}

function render(report, tasks = null) {
  const accounts = report?.accounts || [];
  els.account.textContent = accounts.length
    ? accounts.length > 1
      ? `${accounts[0]} 等 ${accounts.length} 个账号`
      : accounts[0]
    : "点击下方按钮同步当前 Google 账号";

  const warn = String(report?.activeSessionWarning || "").trim();
  els.alert.hidden = !warn;
  if (warn) els.alertText.textContent = warn;

  const advice = computeQuotaAdvice(report, tasks);
  const topAdvice = advice.items[0];
  els.adviceTag.textContent = topAdvice?.tag || "今日建议";
  els.adviceTag.className = `pill${topAdvice?.severity === "danger" ? " is-negative" : topAdvice?.severity === "warn" ? " is-warning" : " is-positive"}`;
  els.adviceText.textContent = advice.headlineTip;

  const summary = tasks?.summary;
  if (summary && (summary.running > 0 || summary.queued > 0)) {
    els.studioSummary.className = "pop-studio-val num is-active";
    els.studioSummary.textContent = `队列：跑 ${summary.running} · 待 ${summary.queued}`;
  } else if (summary?.todayCompleted > 0) {
    els.studioSummary.className = "pop-studio-val num";
    els.studioSummary.textContent = `今日出片 ${summary.todayCompleted} 条`;
  } else {
    els.studioSummary.className = "pop-studio-val num";
    els.studioSummary.textContent = tasks?.colab?.isConnected ? "Colab 在线" : "队列空闲";
  }

  els.freshness.textContent = fmtClock(report?.lastSyncAt);

  const pools = (report?.pools || []).slice(0, 6);
  els.ledger.innerHTML = "";
  for (const item of pools) {
    const p = item.pool;
    const row = document.createElement("div");
    row.className = "pop-row";
    row.setAttribute("role", "button");
    row.setAttribute("tabindex", "0");

    const openDetail = () => {
      if (hasChromeRuntime) {
        void sendBg({ type: "OPEN_DASHBOARD", poolId: p.id });
      } else {
        window.open(`dashboard.html#pool=${encodeURIComponent(p.id)}`, "_blank");
      }
    };
    row.addEventListener("click", openDetail);
    row.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        openDetail();
      }
    });

    const left = document.createElement("div");
    left.className = "pop-row-left";
    const nameRow = document.createElement("div");
    nameRow.className = "pop-row-name";
    nameRow.textContent = p.name;
    if (p.syncSource === "quota_colab" && Number(p.meta?.activeSessions) > 0) {
      const pill = document.createElement("span");
      pill.className = "pill is-negative";
      pill.textContent = "计费中";
      nameRow.appendChild(pill);
    } else if (item.today.overBudget || item.month.overBudget) {
      const pill = document.createElement("span");
      pill.className = "pill is-warning";
      pill.textContent = "超预算";
      nameRow.appendChild(pill);
    }
    const metaEl = document.createElement("div");
    metaEl.className = "pop-row-meta";
    metaEl.textContent = describeMeta(item);
    left.append(nameRow, metaEl);

    const right = document.createElement("div");
    right.className = "pop-row-right";
    const isDailyResetPool = item.account.balance === null && item.today.limit > 0 && !p.syncSource;
    const valEl = document.createElement("div");
    valEl.className = `pop-row-val num${p.unit === "USD" ? " is-money" : ""}${item.account.balance === null && !isDailyResetPool ? " is-empty" : ""}`;
    if (item.account.balance !== null) {
      if (p.unit === "USD") {
        valEl.textContent = `$${fmtNum(item.account.balance)}`;
      } else {
        valEl.textContent = fmtNum(item.account.balance);
        const unitSpan = document.createElement("span");
        unitSpan.className = "pop-row-unit";
        unitSpan.textContent = p.unit;
        valEl.appendChild(unitSpan);
      }
    } else if (isDailyResetPool) {
      valEl.textContent = `${fmtNum(item.today.signedRemaining)}/${fmtNum(item.today.limit)}`;
      const unitSpan = document.createElement("span");
      unitSpan.className = "pop-row-unit";
      unitSpan.textContent = p.unit;
      valEl.appendChild(unitSpan);
    } else {
      valEl.textContent = "待同步";
    }

    const track = document.createElement("div");
    track.className = "pop-mini-track";
    const fill = document.createElement("div");
    const pct = isDailyResetPool
      ? Math.min(100, Math.max(0, item.today.percentUsed))
      : item.month.limit > 0
        ? Math.min(100, Math.max(0, item.month.percentUsed))
        : 0;
    const isOver = isDailyResetPool ? item.today.overBudget : item.month.overBudget;
    fill.className = `pop-mini-fill${isOver ? " is-over" : ""}`;
    fill.style.width = `${pct}%`;
    track.appendChild(fill);

    right.append(valEl, track);
    row.append(left, right);
    els.ledger.appendChild(row);
  }
}

els.openDashboard.addEventListener("click", () => {
  if (hasChromeRuntime) {
    void sendBg({ type: "OPEN_DASHBOARD" });
  } else {
    window.open("dashboard.html", "_blank");
  }
});

els.callFlowImg.addEventListener("click", () => {
  if (hasChromeRuntime) {
    void sendBg({ type: "OPEN_DASHBOARD", view: "studio", runner: "google_flow", mode: "flow_image" });
  } else {
    window.open("dashboard.html#view=studio&runner=google_flow&mode=flow_image", "_blank");
  }
});

els.callFlow.addEventListener("click", () => {
  if (hasChromeRuntime) {
    void sendBg({ type: "OPEN_DASHBOARD", view: "studio", runner: "google_flow", mode: "flow_video" });
  } else {
    window.open("dashboard.html#view=studio&runner=google_flow&mode=flow_video", "_blank");
  }
});

els.callH3.addEventListener("click", () => {
  if (hasChromeRuntime) {
    void sendBg({ type: "OPEN_DASHBOARD", view: "studio", runner: "comfy_h3" });
  } else {
    window.open("dashboard.html#view=studio&runner=comfy_h3", "_blank");
  }
});

els.openColab.addEventListener("click", async () => {
  if (!hasChromeRuntime) {
    window.open("https://colab.research.google.com/", "_blank");
    return;
  }
  els.openColab.disabled = true;
  els.openColab.textContent = "停表中...";
  try {
    const res = await sendBg({ type: "COLAB_ACTION", action: "stop" });
    if (res?.report) render(res.report, res.tasks);
    els.status.className = "pop-status";
    els.status.textContent = res?.colab?.statusText || "已断开 Colab 运行时停表";
  } catch (err) {
    els.status.className = "pop-status is-error";
    els.status.textContent = err?.message || String(err);
    void sendBg({ type: "OPEN_SOURCE_TAB", sourceId: "quota_colab" });
  } finally {
    els.openColab.disabled = false;
    els.openColab.textContent = "一键停表";
  }
});

els.syncBtn.addEventListener("click", async () => {
  els.syncBtn.disabled = true;
  els.syncBtn.textContent = "静默查询中...";
  els.status.className = "pop-status";
  els.status.textContent = "正在复用已登录 Google 标签页读取实时余量...";
  try {
    if (!hasChromeRuntime) {
      const demoTasks = buildDemoTaskState();
      render(computeQuotaReport(buildDemoQuotaState()), { colab: demoTasks.colab, summary: summarizeJobs(demoTasks), jobs: demoTasks.jobs });
      els.status.textContent = "预览模式演示数据已刷新";
      return;
    }
    const res = await sendBg({ type: "SYNC_QUOTAS" });
    if (res.report) render(res.report, res.tasks);
    const items = res.results || [];
    const okCount = items.filter((r) => r.ok).length;
    els.status.textContent = `已同步 ${okCount}/${items.length} 项实时余量`;
    if (okCount < items.length) {
      els.status.className = "pop-status is-error";
    }
  } catch (err) {
    els.status.className = "pop-status is-error";
    els.status.textContent = err?.message || String(err);
  } finally {
    els.syncBtn.disabled = false;
    els.syncBtn.textContent = "一键同步 4 项余量";
  }
});

async function init() {
  if (!hasChromeRuntime) {
    const demoTasks = buildDemoTaskState();
    render(computeQuotaReport(buildDemoQuotaState()), { colab: demoTasks.colab, summary: summarizeJobs(demoTasks), jobs: demoTasks.jobs });
    els.status.textContent = "预览模式 · 安装为 Chrome 扩展后可一键同步真实账号";
    return;
  }
  try {
    const res = await sendBg({ type: "GET_REPORT" });
    if (res?.report) render(res.report, res.tasks);
  } catch (err) {
    els.status.className = "pop-status is-error";
    els.status.textContent = err?.message || String(err);
  }
}

void init();
