import {
  QUOTA_SOURCES,
  buildDemoQuotaState,
  buildQuotaCsv,
  computeQuotaReport,
  recordManualEvent,
  upsertPool,
  deletePool,
  deleteEvent,
  updateSettings,
} from "./shared/quota-ledger.js";
import { FAST_PRESETS, optionalOriginPatternForComfyUrl } from "./shared/comfy-workflow.js";
import {
  ACTIVE_JOB_STATUSES,
  buildDemoTaskState,
  enqueueJob,
  cancelJob,
  retryJob,
  deleteJob,
  clearFinishedJobs,
  summarizeJobs,
} from "./shared/task-queue.js";
import { putRefBlob } from "./shared/ref-store.js";
import { computeQuotaAdvice } from "./shared/quota-advisor.js";

const hasChromeRuntime = typeof chrome !== "undefined" && Boolean(chrome.runtime?.sendMessage);

// In-memory store used only when opened outside chrome-extension:// (standalone preview / visual audit)
let previewState = hasChromeRuntime ? null : buildDemoQuotaState();
let previewTasks = hasChromeRuntime ? null : buildDemoTaskState();
let latestReport = null;
let latestTasks = null;
let activeView = "overview";
let selectedPoolId = "colab_cu";
let selectedAccountFilter = "";
let analyticsPeriod = "daily";
let studioRunner = "comfy_h3";
let jobFilter = "all";
let pendingRefFiles = [];
let syncInFlight = false;
let livePollTimer = null;

const els = {
  topbar: document.getElementById("topbar"),
  topFreshness: document.getElementById("top-freshness"),
  topSyncBtn: document.getElementById("top-sync-btn"),
  demoNotice: document.getElementById("demo-notice"),
  billingAlert: document.getElementById("billing-alert"),
  billingAlertText: document.getElementById("billing-alert-text"),
  billingStopColab: document.getElementById("billing-stop-colab"),
  billingOpenColab: document.getElementById("billing-open-colab"),
  syncFeedback: document.getElementById("sync-feedback"),
  navStudioBadge: document.getElementById("nav-studio-badge"),

  viewOverview: document.getElementById("view-overview"),
  viewStudio: document.getElementById("view-studio"),
  viewAnalytics: document.getElementById("view-analytics"),
  viewSettings: document.getElementById("view-settings"),

  // Studio
  studioFinding: document.getElementById("studio-finding"),
  stRefreshStatus: document.getElementById("st-refresh-status"),
  stGotoAnalytics: document.getElementById("st-goto-analytics"),
  stColabPill: document.getElementById("st-colab-pill"),
  stColabStatus: document.getElementById("st-colab-status"),
  stGrantPerm: document.getElementById("st-grant-perm"),
  stCheckComfy: document.getElementById("st-check-comfy"),
  stColabStart: document.getElementById("st-colab-start"),
  stColabStop: document.getElementById("st-colab-stop"),
  stComfyUrl: document.getElementById("st-comfy-url"),
  stGpuProfile: document.getElementById("st-gpu-profile"),
  stAutostop: document.getElementById("st-autostop"),
  stColabMsg: document.getElementById("st-colab-msg"),
  composerH3: document.getElementById("composer-h3"),
  composerFlow: document.getElementById("composer-flow"),
  stH3Preset: document.getElementById("st-h3-preset"),
  stH3Mode: document.getElementById("st-h3-mode"),
  stH3Ratio: document.getElementById("st-h3-ratio"),
  stH3Duration: document.getElementById("st-h3-duration"),
  stRefDrop: document.getElementById("st-ref-drop"),
  stRefInput: document.getElementById("st-ref-input"),
  stRefList: document.getElementById("st-ref-list"),
  stFlowMode: document.getElementById("st-flow-mode"),
  stFlowCount: document.getElementById("st-flow-count"),
  stFlowUrl: document.getElementById("st-flow-url"),
  stJobLabel: document.getElementById("st-job-label"),
  stJobPrompt: document.getElementById("st-job-prompt"),
  stEnqueueBtn: document.getElementById("st-enqueue-btn"),
  stEnqueueMsg: document.getElementById("st-enqueue-msg"),
  qKpiRunning: document.getElementById("q-kpi-running"),
  qKpiQueued: document.getElementById("q-kpi-queued"),
  qKpiToday: document.getElementById("q-kpi-today"),
  qKpiUsage: document.getElementById("q-kpi-usage"),
  stClearFinished: document.getElementById("st-clear-finished"),
  stJobList: document.getElementById("st-job-list"),

  overviewFinding: document.getElementById("overview-finding"),
  ovOpenStudio: document.getElementById("ov-open-studio"),
  ovAdvisorGrid: document.getElementById("ov-advisor-grid"),
  ovOpenAddPool: document.getElementById("ov-open-add-pool"),
  ovExportCsv: document.getElementById("ov-export-csv"),
  newPoolDrawer: document.getElementById("new-pool-drawer"),
  newPoolClose: document.getElementById("new-pool-close"),
  npName: document.getElementById("np-name"),
  npUnit: document.getElementById("np-unit"),
  npBalance: document.getElementById("np-balance"),
  npDaily: document.getElementById("np-daily"),
  npMonthly: document.getElementById("np-monthly"),
  npAccount: document.getElementById("np-account"),
  npSubmit: document.getElementById("np-submit"),
  npMsg: document.getElementById("np-msg"),

  accCount: document.getElementById("acc-count"),
  accountFilterRow: document.getElementById("account-filter-row"),
  accountTree: document.getElementById("account-tree"),

  hlTitle: document.getElementById("hl-title"),
  hlMeta: document.getElementById("hl-meta"),
  hlRefreshOne: document.getElementById("hl-refresh-one"),
  hlOpenOrigin: document.getElementById("hl-open-origin"),
  hlBalance: document.getElementById("hl-balance"),
  hlBalanceSub: document.getElementById("hl-balance-sub"),
  hlTodayDate: document.getElementById("hl-today-date"),
  hlTodayRem: document.getElementById("hl-today-rem"),
  hlTodaySub: document.getElementById("hl-today-sub"),
  hlMonthDate: document.getElementById("hl-month-date"),
  hlMonthRem: document.getElementById("hl-month-rem"),
  hlMonthSub: document.getElementById("hl-month-sub"),
  hlRunway: document.getElementById("hl-runway"),
  hlAvg7: document.getElementById("hl-avg7"),
  planChartHost: document.getElementById("plan-chart-host"),

  quickRecordDrawer: document.getElementById("quick-record-drawer"),
  qrPoolName: document.getElementById("qr-pool-name"),
  qrClose: document.getElementById("qr-close"),
  qrKind: document.getElementById("qr-kind"),
  qrValLabel: document.getElementById("qr-val-label"),
  qrVal: document.getElementById("qr-val"),
  qrNote: document.getElementById("qr-note"),
  qrDiffRow: document.getElementById("qr-diff-row"),
  qrRecordDiff: document.getElementById("qr-record-diff"),
  qrSubmit: document.getElementById("qr-submit"),
  qrMsg: document.getElementById("qr-msg"),

  chartCaption: document.getElementById("chart-caption"),
  barChartHost: document.getElementById("bar-chart-host"),
  chartSum7: document.getElementById("chart-sum7"),
  chartPeak7: document.getElementById("chart-peak7"),
  guardAutosync: document.getElementById("guard-autosync"),
  guardColabNotify: document.getElementById("guard-colab-notify"),
  ovGotoSettings: document.getElementById("ov-goto-settings"),
  ovOpenRecord: document.getElementById("ov-open-record"),
  recentFeed: document.getElementById("recent-feed"),
  feedTotalLabel: document.getElementById("feed-total-label"),
  ovGotoAnalytics: document.getElementById("ov-goto-analytics"),

  // Analytics
  anExportCsv: document.getElementById("an-export-csv"),
  anPoolPills: document.getElementById("an-pool-pills"),
  anTableSummary: document.getElementById("an-table-summary"),
  tableDaily: document.getElementById("table-daily"),
  tableMonthly: document.getElementById("table-monthly"),
  tableEvents: document.getElementById("table-events"),
  tbodyDaily: document.getElementById("tbody-daily"),
  tbodyMonthly: document.getElementById("tbody-monthly"),
  tbodyEvents: document.getElementById("tbody-events"),
  anEditPoolName: document.getElementById("an-edit-pool-name"),
  epDaily: document.getElementById("ep-daily"),
  epMonthly: document.getElementById("ep-monthly"),
  epBalance: document.getElementById("ep-balance"),
  epSave: document.getElementById("ep-save"),
  epDelete: document.getElementById("ep-delete"),
  epMsg: document.getElementById("ep-msg"),
  anQrKind: document.getElementById("an-qr-kind"),
  anQrVal: document.getElementById("an-qr-val"),
  anQrNote: document.getElementById("an-qr-note"),
  anQrSubmit: document.getElementById("an-qr-submit"),
  anQrMsg: document.getElementById("an-qr-msg"),

  // Settings
  setInterval: document.getElementById("set-interval"),
  setColabUrl: document.getElementById("set-colab-url"),
  setSaveSync: document.getElementById("set-save-sync"),
  setSyncMsg: document.getElementById("set-sync-msg"),
  setNotifyColab: document.getElementById("set-notify-colab"),
  setNotifyBudget: document.getElementById("set-notify-budget"),
  badgeNotifyColab: document.getElementById("badge-notify-colab"),
  badgeNotifyBudget: document.getElementById("badge-notify-budget"),
  setExportJson: document.getElementById("set-export-json"),
  setImportJsonBtn: document.getElementById("set-import-json-btn"),
  setImportFile: document.getElementById("set-import-file"),
  setBackupMsg: document.getElementById("set-backup-msg"),
};

function sendBg(message) {
  if (!hasChromeRuntime) {
    return handlePreviewMessage(message);
  }
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, (resp) => {
      const err = chrome.runtime.lastError;
      if (err) reject(new Error(err.message));
      else if (resp?.ok === false) reject(new Error(resp.error || "操作失败"));
      else resolve(resp);
    });
  });
}

function previewTasksSnapshot() {
  return {
    colab: previewTasks.colab,
    summary: summarizeJobs(previewTasks),
    jobs: previewTasks.jobs,
  };
}

async function handlePreviewMessage(message) {
  switch (message?.type) {
    case "GET_REPORT":
      return { ok: true, report: computeQuotaReport(previewState), state: previewState, tasks: previewTasksSnapshot() };
    case "GET_TASKS":
      return { ok: true, tasks: previewTasksSnapshot() };
    case "SYNC_QUOTAS":
      previewState.lastSyncAt = Date.now();
      return { ok: true, results: previewState.lastSyncResults, report: computeQuotaReport(previewState), tasks: previewTasksSnapshot() };
    case "COLAB_ACTION": {
      if (message.action === "stop") {
        previewTasks.colab = { ...previewTasks.colab, isConnected: false, comfyUrl: "", statusText: "已断开并删除运行时（已停止计费）" };
      } else if (message.action === "start") {
        previewTasks.colab = { ...previewTasks.colab, isConnected: true, statusText: "预览模式 · 需加载为 Chrome 扩展后控制真实 Colab" };
      }
      return { ok: true, colab: previewTasks.colab, report: computeQuotaReport(previewState), tasks: previewTasksSnapshot() };
    }
    case "ENQUEUE_JOB": {
      const enq = enqueueJob(previewTasks, message.payload || {});
      previewTasks = enq.state;
      return { ok: true, job: enq.job, report: computeQuotaReport(previewState), tasks: previewTasksSnapshot() };
    }
    case "CANCEL_JOB": {
      previewTasks = cancelJob(previewTasks, message.jobId).state;
      return { ok: true, tasks: previewTasksSnapshot() };
    }
    case "RETRY_JOB": {
      previewTasks = retryJob(previewTasks, message.jobId).state;
      return { ok: true, tasks: previewTasksSnapshot() };
    }
    case "DELETE_JOB": {
      previewTasks = deleteJob(previewTasks, message.jobId).state;
      return { ok: true, tasks: previewTasksSnapshot() };
    }
    case "CLEAR_FINISHED_JOBS": {
      previewTasks = clearFinishedJobs(previewTasks).state;
      return { ok: true, tasks: previewTasksSnapshot() };
    }
    case "RECORD_EVENT":
      previewState = recordManualEvent(previewState, message.payload);
      return { ok: true, report: computeQuotaReport(previewState) };
    case "UPSERT_POOL": {
      const res = upsertPool(previewState, message.payload);
      previewState = res.state;
      return { ok: true, poolId: res.poolId, report: computeQuotaReport(previewState) };
    }
    case "DELETE_POOL":
      previewState = deletePool(previewState, message.poolId);
      return { ok: true, report: computeQuotaReport(previewState) };
    case "DELETE_EVENT":
      previewState = deleteEvent(previewState, message.eventId, message.revertBalance !== false);
      return { ok: true, report: computeQuotaReport(previewState) };
    case "UPDATE_SETTINGS":
      previewState = updateSettings(previewState, message.patch);
      return { ok: true, report: computeQuotaReport(previewState) };
    case "EXPORT_BACKUP":
      return { ok: true, backup: { ...previewState, tasks: previewTasks } };
    case "IMPORT_BACKUP":
      previewState = message.backup;
      return { ok: true, report: computeQuotaReport(previewState), tasks: previewTasksSnapshot() };
    case "OPEN_SOURCE_TAB": {
      const spec = QUOTA_SOURCES[message.sourceId];
      if (spec) window.open(spec.defaultUrl, "_blank");
      return { ok: true };
    }
    default:
      return { ok: true };
  }
}

function fmtNum(val) {
  if (val === null || val === undefined || Number.isNaN(Number(val))) return "—";
  const n = Number(val);
  const rounded = Number.isInteger(n) ? n : Math.round(n * 100) / 100;
  return rounded.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

function fmtTimestamp(ts) {
  if (!ts) return "尚未同步";
  const d = new Date(ts);
  const pad = (v) => String(v).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fmtCapacity(gb) {
  const n = Number(gb);
  if (!Number.isFinite(n)) return "—";
  return n >= 1024 ? `${fmtNum(n / 1024)} TB` : `${fmtNum(n)} GB`;
}

function downloadBlob(filename, content, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function switchView(viewName) {
  activeView = ["overview", "studio", "analytics", "settings"].includes(viewName) ? viewName : "overview";
  els.viewOverview.hidden = activeView !== "overview";
  els.viewStudio.hidden = activeView !== "studio";
  els.viewAnalytics.hidden = activeView !== "analytics";
  els.viewSettings.hidden = activeView !== "settings";
  for (const btn of document.querySelectorAll(".nav-link")) {
    btn.classList.toggle("is-active", btn.dataset.view === activeView);
  }
  if (latestReport) render(latestReport, latestTasks);
  syncLivePolling();
}

function parseHashState() {
  const raw = String(location.hash || "").replace(/^#/, "");
  if (!raw) return;
  const params = new URLSearchParams(raw);
  const pool = params.get("pool");
  const view = params.get("view");
  const runner = params.get("runner");
  const mode = params.get("mode");
  if (pool) selectedPoolId = pool;
  if (view) activeView = view;
  if (runner === "google_flow" || runner === "comfy_h3") studioRunner = runner;
  if (mode === "flow_image" || mode === "flow_video") {
    els.stFlowMode.value = mode;
    els.stFlowCount.value = mode === "flow_image" ? "4" : "1";
  }
}

function poolSubline(item) {
  const { pool } = item;
  const meta = pool.meta || {};
  if (pool.syncSource === "quota_colab") {
    const sess = Number(meta.activeSessions) || 0;
    const plan = meta.plan || "Colab";
    return sess > 0 ? `${plan} · ${sess} 个会话计费中` : `${plan} · 0 会话`;
  }
  if (pool.syncSource === "quota_flow") {
    return meta.resetAt ? `重置 ${meta.resetAt}` : "Google Flow 积分";
  }
  if (pool.id === "flow_free_images") {
    return `0 积分 · ${meta.model || "Nano Banana 3"} (1K 600+2K 300) · 今日已用 ${fmtNum(item.today.used)}`;
  }
  if (pool.syncSource === "quota_drive") {
    if (meta.usedGb !== undefined && meta.totalGb !== undefined) {
      return `已用 ${fmtNum(meta.usedGb)} GB / ${fmtCapacity(meta.totalGb)}`;
    }
    return "云端存储余量";
  }
  if (pool.syncSource === "quota_aistudio") {
    if (meta.originalCreditsUsd !== undefined && meta.originalCreditsUsd !== null) {
      return `Vertex + AI Studio · 原额 $${fmtNum(meta.originalCreditsUsd)}${meta.creditEndDate ? ` · 至 ${meta.creditEndDate}` : ""}`;
    }
    return meta.tierCapUsd ? `Vertex + AI Studio · 上限 $${fmtNum(meta.tierCapUsd)}` : "Vertex / GCP 赠金";
  }
  return item.today.limit > 0 ? `今日余 ${fmtNum(item.today.signedRemaining)} ${pool.unit}` : "自定义配额池";
}

function buildOverviewFinding(report) {
  if (report.activeSessionWarning) {
    return { text: report.activeSessionWarning, alert: true };
  }
  const synced = report.pools.filter((p) => p.pool.lastSyncedAt);
  if (!synced.length) {
    return {
      text: "尚未同步账号余量；点击右上角「一键同步」，静默读取已登录 Chrome 标签页中的 4 项实时余额。",
      alert: false,
    };
  }
  const acc = report.accounts[0] || "当前账号";
  const flow = report.pools.find((p) => p.pool.id === "google_flow");
  const resetHint = flow?.pool?.meta?.resetAt ? ` · Flow 下次重置 ${flow.pool.meta.resetAt}` : "";
  const extraAcc = report.accounts.length > 1 ? ` 等 ${report.accounts.length} 个账号` : "";
  return {
    text: `${acc}${extraAcc} 已同步 ${synced.length} 项余量 · Colab 0 会话计费${resetHint}`,
    alert: false,
  };
}

function render(report, tasksOverride = null) {
  latestReport = report;
  if (tasksOverride) latestTasks = tasksOverride;
  const pools = report?.pools || [];
  if (!pools.length) return;

  els.demoNotice.hidden = hasChromeRuntime;
  els.topFreshness.textContent = report.lastSyncAt ? `上次同步 ${fmtTimestamp(report.lastSyncAt)}` : "尚未同步";

  const warn = String(report.activeSessionWarning || "").trim();
  els.billingAlert.hidden = !warn;
  if (warn) els.billingAlertText.textContent = warn;

  const finding = buildOverviewFinding(report);
  els.overviewFinding.textContent = finding.text;
  els.overviewFinding.className = `page-finding${finding.alert ? " is-alert" : ""}`;

  // Filter pools by account if multiple accounts exist
  const accounts = report.accounts || [];
  if (selectedAccountFilter && !accounts.includes(selectedAccountFilter)) {
    selectedAccountFilter = "";
  }
  els.accountFilterRow.hidden = accounts.length <= 1;
  if (accounts.length > 1) {
    els.accountFilterRow.innerHTML = "";
    const addChip = (label, val) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `filter-chip${selectedAccountFilter === val ? " is-active" : ""}`;
      btn.textContent = label;
      btn.addEventListener("click", () => {
        selectedAccountFilter = val;
        render(latestReport);
      });
      els.accountFilterRow.appendChild(btn);
    };
    addChip(`全部 (${accounts.length})`, "");
    for (const acc of accounts) addChip(acc.split("@")[0], acc);
  }

  const visiblePools = selectedAccountFilter
    ? pools.filter((item) => !item.pool.account || item.pool.account === selectedAccountFilter)
    : pools;

  if (!visiblePools.some((p) => p.pool.id === selectedPoolId)) {
    selectedPoolId = visiblePools[0]?.pool?.id || pools[0].pool.id;
  }
  const active = visiblePools.find((p) => p.pool.id === selectedPoolId) || visiblePools[0] || pools[0];

  renderAccountTree(visiblePools, active);
  renderHeadlineAndCharts(active, report);
  renderOverviewAdvisor(report, latestTasks);
  renderStudio(latestTasks, report);
  renderAnalytics(visiblePools, active, report);
  renderSettings(report);
  syncLivePolling();
}

function handleAdvisorAction(actionType) {
  if (actionType === "open_studio_flow") {
    studioRunner = "google_flow";
    els.stFlowMode.value = "flow_video";
    els.stFlowCount.value = "1";
    switchView("studio");
    els.stJobPrompt.focus();
  } else if (actionType === "open_studio_flow_image") {
    studioRunner = "google_flow";
    els.stFlowMode.value = "flow_image";
    els.stFlowCount.value = "4";
    switchView("studio");
    els.stJobPrompt.focus();
  } else if (actionType === "open_studio_h3") {
    studioRunner = "comfy_h3";
    switchView("studio");
    els.stJobPrompt.focus();
  } else if (actionType === "colab_stop") {
    els.billingStopColab.click();
  } else if (actionType === "open_analytics") {
    switchView("analytics");
  } else if (actionType === "open_aistudio") {
    void sendBg({ type: "OPEN_SOURCE_TAB", sourceId: "quota_aistudio" });
  } else if (actionType === "open_drive") {
    void sendBg({ type: "OPEN_SOURCE_TAB", sourceId: "quota_drive" });
  } else if (actionType === "sync_all") {
    void runSync(null);
  }
}

function renderOverviewAdvisor(report, tasks) {
  const advice = computeQuotaAdvice(report, tasks);
  els.ovAdvisorGrid.innerHTML = "";
  for (const item of advice.items) {
    const card = document.createElement("article");
    card.className = `advisor-item${item.severity === "danger" ? " is-danger" : item.severity === "warn" ? " is-warn" : ""}`;

    const top = document.createElement("div");
    top.className = "advisor-item-top";
    const pill = document.createElement("span");
    pill.className = `pill${item.severity === "danger" ? " is-negative" : item.severity === "warn" ? " is-warning" : " is-positive"}`;
    pill.textContent = item.tag;
    top.appendChild(pill);

    const title = document.createElement("h3");
    title.className = "advisor-item-title num";
    title.textContent = item.title;

    const detail = document.createElement("p");
    detail.className = "advisor-item-detail";
    detail.textContent = item.detail;

    const foot = document.createElement("div");
    foot.className = "advisor-item-foot";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = item.severity === "danger" ? "btn-danger-outline" : "btn-secondary";
    btn.textContent = item.actionLabel;
    btn.addEventListener("click", () => handleAdvisorAction(item.actionType));
    foot.appendChild(btn);

    card.append(top, title, detail, foot);
    els.ovAdvisorGrid.appendChild(card);
  }
}

function renderAccountTree(visiblePools, active) {
  els.accCount.textContent = `${visiblePools.length} 项`;
  els.accountTree.innerHTML = "";

  // Group by account email, plus one group for unassigned Google pools and one for custom pools
  const accountMap = new Map();
  const pendingGoogle = [];
  const customPools = [];

  for (const item of visiblePools) {
    const p = item.pool;
    if (p.account) {
      if (!accountMap.has(p.account)) accountMap.set(p.account, []);
      accountMap.get(p.account).push(item);
    } else if (p.syncSource) {
      pendingGoogle.push(item);
    } else {
      customPools.push(item);
    }
  }

  const renderGroup = (title, items, allowEmptyAdd = false) => {
    const group = document.createElement("div");
    group.className = "tree-group";
    const head = document.createElement("div");
    head.className = "tree-group-title";
    head.textContent = title;
    group.appendChild(head);

    if (!items.length && allowEmptyAdd) {
      const addBtn = document.createElement("button");
      addBtn.type = "button";
      addBtn.className = "tree-empty-slot";
      addBtn.textContent = "+ 添加自定义 AI 配额池";
      addBtn.addEventListener("click", () => {
        els.newPoolDrawer.hidden = false;
        els.npName.focus();
      });
      group.appendChild(addBtn);
      els.accountTree.appendChild(group);
      return;
    }

    for (const item of items) {
      const p = item.pool;
      const row = document.createElement("div");
      row.className = `tree-item${p.id === active.pool.id ? " is-selected" : ""}`;
      row.setAttribute("role", "button");
      row.setAttribute("tabindex", "0");
      const pick = () => {
        selectedPoolId = p.id;
        render(latestReport);
      };
      row.addEventListener("click", pick);
      row.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          pick();
        }
      });

      const left = document.createElement("div");
      left.className = "tree-item-left";
      const name = document.createElement("div");
      name.className = "tree-item-name";
      name.textContent = p.name;
      if (p.syncSource === "quota_colab" && Number(p.meta?.activeSessions) > 0) {
        const pill = document.createElement("span");
        pill.className = "pill is-negative";
        pill.textContent = "计费中";
        name.appendChild(pill);
      }
      const sub = document.createElement("div");
      sub.className = "tree-item-sub";
      sub.textContent = poolSubline(item);
      left.append(name, sub);

      const right = document.createElement("div");
      right.className = "tree-item-right";
      const isDailyReset = item.account.balance === null && item.today.limit > 0 && !p.syncSource;
      const val = document.createElement("div");
      val.className = `tree-item-val num${p.unit === "USD" ? " is-money" : ""}${item.account.balance === null && !isDailyReset ? " is-empty" : ""}`;
      if (item.account.balance !== null) {
        if (p.unit === "USD") {
          val.textContent = `$${fmtNum(item.account.balance)}`;
        } else {
          val.textContent = fmtNum(item.account.balance);
          const u = document.createElement("span");
          u.className = "tree-item-unit";
          u.textContent = p.unit;
          val.appendChild(u);
        }
      } else if (isDailyReset) {
        val.textContent = `${fmtNum(item.today.signedRemaining)}/${fmtNum(item.today.limit)}`;
        const u = document.createElement("span");
        u.className = "tree-item-unit";
        u.textContent = p.unit;
        val.appendChild(u);
      } else {
        val.textContent = "待同步";
      }
      right.appendChild(val);

      row.append(left, right);
      group.appendChild(row);
    }
    els.accountTree.appendChild(group);
  };

  for (const [acc, items] of accountMap.entries()) {
    renderGroup(acc, items);
  }
  if (pendingGoogle.length) {
    renderGroup("Google 账号（待首次同步）", pendingGoogle);
  }
  renderGroup("自定义配额池", customPools, true);
}

function renderHeadlineAndCharts(active, report) {
  const p = active.pool;
  const u = p.unit || "";
  const meta = p.meta || {};

  els.hlTitle.textContent = p.name;
  els.qrPoolName.textContent = p.name;

  // Build crisp metadata line (billing IDs in Geist Mono per dealt sheet)
  els.hlMeta.innerHTML = "";
  const addMeta = (text, mono = false) => {
    const span = document.createElement("span");
    if (mono) span.className = "mono";
    span.textContent = text;
    els.hlMeta.appendChild(span);
  };
  if (p.account) addMeta(p.account);
  if (p.syncSource === "quota_colab") {
    if (meta.plan) addMeta(`· ${meta.plan}`);
    if (meta.activeSessions !== undefined) addMeta(`· 有效会话 ${meta.activeSessions} 个`);
    if (meta.burnRatePerHour !== undefined) addMeta(`· 约 ${fmtNum(meta.burnRatePerHour)} CU/小时`);
    if (active.account.balance !== null && active.account.balance > 0) {
      const l4Hours = Math.floor(active.account.balance / 2.0);
      const a100Hours = Math.floor(active.account.balance / 11.8);
      addMeta(`· 约可跑 L4 ${fmtNum(l4Hours)}h / A100 ${fmtNum(a100Hours)}h`);
    }
  } else if (p.syncSource === "quota_flow" && meta.resetAt) {
    addMeta(`· 下次重置 ${meta.resetAt}`);
  } else if (p.syncSource === "quota_drive" && meta.usedGb !== undefined) {
    addMeta(`· 已用 ${fmtNum(meta.usedGb)} GB / 总容量 ${fmtCapacity(meta.totalGb)}`);
  } else if (p.id === "flow_free_images") {
    addMeta(`· 0 积分免费生图`);
    addMeta(`· ${meta.model || "Nano Banana 3"}（1K 600 + 2K 300/日）`);
    addMeta("· 另享 2.1 池 1,000 张/日 · 8K 超分 50 次/日");
  } else if (p.syncSource === "quota_aistudio") {
    addMeta("· 覆盖 Vertex AI & AI Studio");
    if (meta.originalCreditsUsd !== undefined && meta.originalCreditsUsd !== null) {
      addMeta(`· 原额 $${fmtNum(meta.originalCreditsUsd)}`);
    }
    if (meta.creditEndDate) addMeta(`· 有效期至 ${meta.creditEndDate}`);
    if (meta.tierCapUsd) addMeta(`· 层级上限 $${fmtNum(meta.tierCapUsd)}`);
    if (meta.billingAccountId) {
      addMeta("· 账单 ID");
      addMeta(meta.billingAccountId, true);
    }
  }

  els.hlRefreshOne.hidden = !p.syncSource;
  els.hlOpenOrigin.hidden = !p.syncSource;

  // Answer figure (largest number on screen, 30px)
  const isDailyResetPool = active.account.balance === null && active.today.limit > 0 && !p.syncSource;
  els.hlBalance.className = `metric-lead num${active.account.balance === null && !isDailyResetPool ? " is-empty" : ""}`;
  if (active.account.balance !== null) {
    if (u === "USD") {
      els.hlBalance.textContent = `$${fmtNum(active.account.balance)}`;
      const span = document.createElement("span");
      span.className = "metric-unit";
      span.textContent = "USD";
      els.hlBalance.appendChild(span);
    } else {
      els.hlBalance.textContent = fmtNum(active.account.balance);
      const span = document.createElement("span");
      span.className = "metric-unit";
      span.textContent = u;
      els.hlBalance.appendChild(span);
    }
  } else if (isDailyResetPool) {
    els.hlBalance.textContent = `${fmtNum(active.today.signedRemaining)} / ${fmtNum(active.today.limit)}`;
    const span = document.createElement("span");
    span.className = "metric-unit";
    span.textContent = `${u}/日`;
    els.hlBalance.appendChild(span);
  } else {
    els.hlBalance.textContent = "尚未同步";
  }
  els.hlBalanceSub.textContent = isDailyResetPool
    ? `今日已用 ${fmtNum(active.today.used)} ${u} · 0 积分每日刷新`
    : p.lastSyncedAt
      ? `同步于 ${fmtTimestamp(p.lastSyncedAt)}`
      : "点击「刷新此项」获取真实余量";

  // Sibling KPI cells
  els.hlTodayDate.textContent = active.today.dateKey;
  els.hlTodayRem.className = `metric-val num${active.today.overBudget ? " is-over" : ""}`;
  els.hlTodayRem.textContent =
    active.today.limit > 0 ? `${fmtNum(active.today.signedRemaining)}` : `${fmtNum(active.today.used)}`;
  if (u) {
    const s = document.createElement("span");
    s.className = "metric-unit";
    s.textContent = u;
    els.hlTodayRem.appendChild(s);
  }
  els.hlTodaySub.textContent =
    active.today.limit > 0
      ? `已用 ${fmtNum(active.today.used)} / ${fmtNum(active.today.limit)}`
      : "未设每日上限";

  els.hlMonthDate.textContent = active.month.monthKey;
  els.hlMonthRem.className = `metric-val num${active.month.overBudget ? " is-over" : ""}`;
  els.hlMonthRem.textContent =
    active.month.limit > 0 ? `${fmtNum(active.month.signedRemaining)}` : `${fmtNum(active.month.used)}`;
  if (u) {
    const s = document.createElement("span");
    s.className = "metric-unit";
    s.textContent = u;
    els.hlMonthRem.appendChild(s);
  }
  els.hlMonthSub.textContent =
    active.month.limit > 0
      ? `已用 ${fmtNum(active.month.used)} / ${fmtNum(active.month.limit)} · 余 ${active.month.daysRemaining} 天`
      : `本月余 ${active.month.daysRemaining} 天`;

  els.hlRunway.textContent =
    active.account.estimatedDaysLeft !== null ? `${fmtNum(active.account.estimatedDaysLeft)}` : "—";
  if (active.account.estimatedDaysLeft !== null) {
    const s = document.createElement("span");
    s.className = "metric-unit";
    s.textContent = "天";
    els.hlRunway.appendChild(s);
  }
  els.hlAvg7.textContent = `近 7 日日均 ${fmtNum(active.account.avg7Daily)} ${u}/天`;

  // Render Budget Plan tracks via Charts.plan
  if (window.Charts && activeView === "overview") {
    const planRows = [];
    if (active.today.limit > 0) {
      planRows.push({
        label: `今日预算（${active.today.percentUsed}%）`,
        planned: active.today.limit,
        spent: active.today.used,
      });
    }
    if (active.month.limit > 0) {
      planRows.push({
        label: `本月预算（${active.month.percentUsed}%）`,
        planned: active.month.limit,
        spent: active.month.used,
      });
    }
    if (planRows.length) {
      window.Charts.plan(els.planChartHost, planRows, {
        scale: "row",
        format: (v) => `${fmtNum(v)} ${u}`.trim(),
      });
    } else {
      els.planChartHost.innerHTML = "";
    }

    // 7-day daily burn chart via Charts.bars (today highlighted in cobalt #1d5fbf)
    const rows7 = active.dailyChart7 || [];
    const labels = rows7.map((r) => r.shortLabel);
    const values = rows7.map((r) => Number(r.used) || 0);
    const sum7 = Math.round(values.reduce((s, v) => s + v, 0) * 100) / 100;
    const maxVal = Math.max(...values, 0);
    const peakRow = rows7.find((r) => Number(r.used) === maxVal && maxVal > 0);
    els.chartSum7.textContent = `近 7 日累计 ${fmtNum(sum7)} ${u}`.trim();
    els.chartPeak7.textContent = peakRow ? `峰值 ${fmtNum(maxVal)} ${u}（${peakRow.shortLabel}）` : "峰值 0";
    els.chartCaption.textContent = `单位 ${u}${active.today.limit > 0 ? ` · 日限额 ${fmtNum(active.today.limit)}` : ""}`;
    const refOpts =
      active.today.limit > 0 && maxVal > 0 && active.today.limit <= maxVal * 3.5
        ? { value: active.today.limit, label: `日限额 ${fmtNum(active.today.limit)}` }
        : undefined;
    window.Charts.bars(els.barChartHost, {
      labels,
      values,
      height: 204,
      highlight: labels.length - 1,
      reference: refOpts,
      format: (v) => `${fmtNum(v)} ${u}`.trim(),
      tickFormat: (v) => fmtNum(v),
    });
  }

  // Left card guard status summary
  const mins = Number(report?.settings?.autoSyncIntervalMinutes) || 0;
  els.guardAutosync.textContent = mins >= 60 ? `每 ${mins / 60} 小时` : mins > 0 ? `每 ${mins} 分钟` : "手动";
  els.guardColabNotify.textContent = report?.settings?.notifyOnColabBilling !== false ? "已开启" : "已关闭";

  // Recent ledger feed (capped at 4 rows to match the exact height of the 7-day bar chart card)
  const events = active.recentEvents || [];
  els.feedTotalLabel.textContent = `共 ${events.length} 条记录`;
  els.recentFeed.innerHTML = "";
  if (!events.length) {
    els.recentFeed.innerHTML = '<li class="feed-empty">暂无消耗或对账记录，点击「一键同步」自动采集。</li>';
  } else {
    const srcMap = { account_sync: "账号同步", manual: "手动记账", calibrate: "余量校准" };
    for (const ev of events.slice(0, 4)) {
      const li = document.createElement("li");
      li.className = "feed-row";
      const left = document.createElement("div");
      left.className = "feed-left";
      const note = document.createElement("div");
      note.className = "feed-note";
      note.textContent = ev.note || (ev.kind === "topup" ? "配额到账" : ev.kind === "calibrate" ? "余量校准" : "消耗记录");
      note.title = note.textContent;
      const metaEl = document.createElement("div");
      metaEl.className = "feed-meta num";
      metaEl.textContent = `${fmtTimestamp(ev.ts)} · ${srcMap[ev.source] || ev.source || "记录"}`;
      left.append(note, metaEl);

      const amt = document.createElement("div");
      const isTopup = ev.kind === "topup";
      const sign = ev.kind === "usage" ? "−" : isTopup ? "+" : "";
      amt.className = `feed-amount num${isTopup ? " is-positive" : ""}`;
      amt.textContent = `${sign}${fmtNum(ev.amount)} ${u}`.trim();
      li.append(left, amt);
      els.recentFeed.appendChild(li);
    }
  }
}

function renderAnalytics(visiblePools, active, report) {
  const p = active.pool;
  const u = p.unit || "";

  els.anPoolPills.innerHTML = "";
  for (const item of visiblePools) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `filter-chip${item.pool.id === p.id ? " is-active" : ""}`;
    btn.textContent = `${item.pool.name} (${item.pool.unit})`;
    btn.addEventListener("click", () => {
      selectedPoolId = item.pool.id;
      render(latestReport);
    });
    els.anPoolPills.appendChild(btn);
  }

  els.tableDaily.hidden = analyticsPeriod !== "daily";
  els.tableMonthly.hidden = analyticsPeriod !== "monthly";
  els.tableEvents.hidden = analyticsPeriod !== "events";
  for (const btn of document.querySelectorAll("[data-period]")) {
    btn.classList.toggle("is-active", btn.dataset.period === analyticsPeriod);
  }

  if (analyticsPeriod === "daily") {
    els.anTableSummary.textContent = `${p.name} · 近 ${active.dailyRows.length} 天`;
    els.tbodyDaily.innerHTML = "";
    for (const row of active.dailyRows) {
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td class="cell-date">${row.dateKey}${row.dateKey === report.todayKey ? "（今日）" : ""}</td>
        <td class="num">${fmtNum(row.used)} ${u}</td>
        <td class="num is-muted">${row.limit > 0 ? `${fmtNum(row.limit)} ${u}` : "—"}</td>
        <td class="num${row.overBudget ? " is-over" : ""}">${row.signedRemaining !== null ? `${fmtNum(row.signedRemaining)} ${u}` : "—"}</td>
        <td class="num${row.overBudget ? " is-over" : " is-muted"}">${row.limit > 0 ? `${row.percentUsed}%` : "—"}</td>
      `;
      els.tbodyDaily.appendChild(tr);
    }
  } else if (analyticsPeriod === "monthly") {
    els.anTableSummary.textContent = `${p.name} · 近 ${active.monthlyRows.length} 个月`;
    els.tbodyMonthly.innerHTML = "";
    for (const row of active.monthlyRows) {
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td class="cell-date">${row.monthKey}${row.monthKey === report.monthKey ? "（本月）" : ""}</td>
        <td class="num">${fmtNum(row.used)} ${u}</td>
        <td class="num is-muted">${row.limit > 0 ? `${fmtNum(row.limit)} ${u}` : "—"}</td>
        <td class="num${row.overBudget ? " is-over" : ""}">${row.signedRemaining !== null ? `${fmtNum(row.signedRemaining)} ${u}` : "—"}</td>
        <td class="num${row.overBudget ? " is-over" : " is-muted"}">${row.limit > 0 ? `${row.percentUsed}%` : "—"}</td>
        <td class="num is-muted">${row.activeDays} 天</td>
        <td class="num">${fmtNum(row.avgPerActiveDay)} ${u}</td>
      `;
      els.tbodyMonthly.appendChild(tr);
    }
  } else {
    els.anTableSummary.textContent = `${p.name} · 最近 ${active.recentEvents.length} 条流水`;
    els.tbodyEvents.innerHTML = "";
    if (!active.recentEvents.length) {
      els.tbodyEvents.innerHTML = '<tr><td colspan="6" class="is-muted">暂无流水记录</td></tr>';
    } else {
      const kindMap = { usage: "消耗", topup: "充值/刷新", calibrate: "校准" };
      const srcMap = {
        account_sync: "账号同步",
        manual: "手动记账",
        calibrate: "余量校准",
        task_auto: "队列自动计账",
        colab_session: "Colab 停表结算",
      };
      for (const ev of active.recentEvents) {
        const tr = document.createElement("tr");
        const sign = ev.kind === "usage" ? "−" : ev.kind === "topup" ? "+" : "";
        tr.innerHTML = `
          <td class="cell-date is-muted">${fmtTimestamp(ev.ts)}</td>
          <td>${kindMap[ev.kind] || ev.kind}</td>
          <td class="num${ev.kind === "topup" ? " is-positive" : ""}">${sign}${fmtNum(ev.amount)} ${u}</td>
          <td class="is-muted">${srcMap[ev.source] || ev.source || ""}</td>
          <td class="cell-note"></td>
          <td class="num"></td>
        `;
        tr.children[4].textContent = ev.note || "";
        const del = document.createElement("button");
        del.type = "button";
        del.className = "inline-link-btn";
        del.textContent = "删除";
        del.addEventListener("click", async () => {
          const res = await sendBg({ type: "DELETE_EVENT", eventId: ev.id, revertBalance: true });
          if (res?.report) render(res.report);
        });
        tr.children[5].appendChild(del);
        els.tbodyEvents.appendChild(tr);
      }
    }
  }

  // Edit budget form
  els.anEditPoolName.textContent = p.name;
  if (document.activeElement !== els.epDaily) els.epDaily.value = p.dailyLimit ?? 0;
  if (document.activeElement !== els.epMonthly) els.epMonthly.value = p.monthlyLimit ?? 0;
  if (document.activeElement !== els.epBalance) els.epBalance.value = p.balance ?? "";
  els.epDelete.hidden = Boolean(p.builtin);
}

function syncLivePolling() {
  const activeCount = (latestTasks?.summary?.running || 0) + (latestTasks?.summary?.queued || 0);
  const shouldPoll = hasChromeRuntime && (activeCount > 0 || activeView === "studio");
  if (shouldPoll && !livePollTimer) {
    livePollTimer = setInterval(async () => {
      if (document.hidden) return;
      try {
        const res = await sendBg({ type: "GET_REPORT" });
        if (res?.report) render(res.report, res.tasks);
      } catch {
        // Ignore transient poll errors while SW restarts
      }
    }, 3500);
  } else if (!shouldPoll && livePollTimer) {
    clearInterval(livePollTimer);
    livePollTimer = null;
  }
}

async function refreshOptionalPermButton() {
  if (!hasChromeRuntime || !chrome.permissions?.contains) {
    els.stGrantPerm.hidden = true;
    return;
  }
  try {
    const urlVal = els.stComfyUrl.value.trim();
    const pattern = urlVal ? optionalOriginPatternForComfyUrl(urlVal) : "https://*.trycloudflare.com/*";
    const granted = await chrome.permissions.contains({ origins: [pattern] });
    els.stGrantPerm.hidden = granted;
    els.stGrantPerm.dataset.pattern = pattern;
    els.stGrantPerm.textContent = `授权 ${pattern.replace(/^https?:\/\/|\/*$/g, "")}`;
  } catch {
    els.stGrantPerm.hidden = true;
  }
}

async function ensureOptionalPermInUserGesture(rawUrl) {
  if (!hasChromeRuntime || !chrome.permissions?.request) return true;
  const pattern = rawUrl ? optionalOriginPatternForComfyUrl(rawUrl) : "https://*.trycloudflare.com/*";
  const already = await chrome.permissions.contains({ origins: [pattern] });
  if (already) return true;
  const granted = await chrome.permissions.request({ origins: [pattern] });
  await refreshOptionalPermButton();
  if (!granted) {
    throw new Error(`未授予 ${pattern} 访问权限，已取消连接 ComfyUI`);
  }
  return true;
}

function renderRefChips() {
  els.stRefList.innerHTML = "";
  pendingRefFiles.forEach((file, idx) => {
    const chip = document.createElement("span");
    chip.className = "ref-chip";
    const label = document.createElement("span");
    label.textContent = `${idx + 1}. ${file.name}`;
    const rm = document.createElement("button");
    rm.type = "button";
    rm.textContent = "×";
    rm.setAttribute("aria-label", `移除 ${file.name}`);
    rm.addEventListener("click", () => {
      pendingRefFiles = pendingRefFiles.filter((_, i) => i !== idx);
      renderRefChips();
    });
    chip.append(label, rm);
    els.stRefList.appendChild(chip);
  });
}

function renderStudio(tasks, report) {
  const colab = tasks?.colab || { isConnected: false, comfyUrl: "", statusText: "未连接（已停表）" };
  const summary = tasks?.summary || { total: 0, queued: 0, running: 0, completed: 0, error: 0, todayCompleted: 0, totalCuRecorded: 0, totalFlowCreditsRecorded: 0 };
  const jobs = tasks?.jobs || [];
  const settings = report?.settings || {};

  // Top nav live badge
  const activeCount = summary.running + summary.queued;
  els.navStudioBadge.hidden = activeCount === 0;
  els.navStudioBadge.textContent = summary.running > 0 ? `跑${summary.running}` : `待${summary.queued}`;

  // Colab strip
  els.stColabPill.textContent = colab.isConnected ? "运行中" : "已停表";
  els.stColabPill.className = `pill ${colab.isConnected ? "is-negative" : "is-positive"}`;
  els.stColabStatus.textContent = colab.statusText || (colab.isConnected ? "Colab 运行时已连接" : "已断开运行时（0 会话 · 已停表）");

  const effectiveComfyUrl = colab.comfyUrl || settings.comfyUrl || "";
  if (document.activeElement !== els.stComfyUrl && effectiveComfyUrl) {
    els.stComfyUrl.value = effectiveComfyUrl;
  }
  if (document.activeElement !== els.stFlowUrl && settings.flowProjectUrl) {
    els.stFlowUrl.value = settings.flowProjectUrl;
  }
  els.stAutostop.checked = Boolean(settings.autoStopColabWhenIdle);
  if (settings.gpuProfile && [...els.stGpuProfile.options].some((o) => o.value === settings.gpuProfile)) {
    els.stGpuProfile.value = settings.gpuProfile;
  }
  void refreshOptionalPermButton();

  // Runner mode toggle
  els.composerH3.hidden = studioRunner !== "comfy_h3";
  els.composerFlow.hidden = studioRunner !== "google_flow";
  for (const btn of document.querySelectorAll("[data-runner]")) {
    btn.classList.toggle("is-active", btn.dataset.runner === studioRunner);
  }
  els.stEnqueueBtn.textContent = studioRunner === "google_flow" ? "加入 Google Flow 队列" : "加入 FastH3 执行队列";

  // Finding & KPIs
  const studioAdvice = computeQuotaAdvice(report, tasks);
  if (summary.running > 0) {
    els.studioFinding.textContent = `当前有 ${summary.running} 个任务正在执行、${summary.queued} 个排队中；完成后将自动核减对应账号余量。`;
  } else if (colab.isConnected) {
    els.studioFinding.textContent = "Colab 运行时在线且已就绪；如暂不生成，请记得点击「一键关机停表」避免空转扣费。";
  } else {
    els.studioFinding.textContent = `今日建议：${studioAdvice.bestChannel.summary}`;
  }

  els.qKpiRunning.textContent = String(summary.running);
  els.qKpiQueued.textContent = String(summary.queued);
  els.qKpiToday.textContent = String(summary.todayCompleted);
  const usageParts = [];
  if (summary.totalFreeImagesRecorded > 0) usageParts.push(`免费图 ${fmtNum(summary.totalFreeImagesRecorded)} 张`);
  if (summary.totalFlowCreditsRecorded > 0) usageParts.push(`${fmtNum(summary.totalFlowCreditsRecorded)} 积分`);
  if (summary.totalCuRecorded > 0) usageParts.push(`${fmtNum(summary.totalCuRecorded)} CU`);
  els.qKpiUsage.textContent = usageParts.length ? usageParts.join(" · ") : "0";

  for (const btn of document.querySelectorAll("[data-job-filter]")) {
    btn.classList.toggle("is-active", btn.dataset.jobFilter === jobFilter);
  }

  const filtered = jobs.filter((j) => {
    if (jobFilter === "active") return ACTIVE_JOB_STATUSES.has(j.status);
    if (jobFilter === "completed") return j.status === "completed";
    if (jobFilter === "error") return j.status === "error" || j.status === "canceled";
    return true;
  });

  els.stJobList.innerHTML = "";
  if (!filtered.length) {
    const empty = document.createElement("div");
    empty.className = "feed-empty";
    empty.textContent =
      jobs.length === 0
        ? "暂无调用任务 · 在左侧选择 Colab FastH3 或 Google Flow 即可排队生成并自动记账"
        : "当前筛选条件下没有任务记录";
    els.stJobList.appendChild(empty);
    return;
  }

  const statusMeta = {
    queued: { label: "排队中", cls: "pill" },
    uploading: { label: "准备中", cls: "pill is-warning" },
    running: { label: "生成中", cls: "pill is-warning" },
    completed: { label: "已完成", cls: "pill is-positive" },
    error: { label: "失败", cls: "pill is-negative" },
    canceled: { label: "已取消", cls: "pill" },
  };

  for (const job of filtered) {
    const card = document.createElement("article");
    card.className = `job-card${job.status === "running" || job.status === "uploading" ? " is-running" : ""}`;

    const top = document.createElement("div");
    top.className = "job-card-top";
    const titleGroup = document.createElement("div");
    titleGroup.className = "job-title-group";

    const runnerTag = document.createElement("span");
    runnerTag.className = `job-runner-tag${job.runner === "google_flow" ? " is-flow" : ""}`;
    runnerTag.textContent =
      job.runner === "google_flow"
        ? job.mode === "flow_image"
          ? "Flow 免费图"
          : "Flow 视频"
        : job.mode === "fl2va"
          ? "FastH3 首尾帧"
          : "FastH3";

    const title = document.createElement("span");
    title.className = "job-title";
    title.textContent = job.label || job.id;

    const sm = statusMeta[job.status] || statusMeta.queued;
    const statusPill = document.createElement("span");
    statusPill.className = sm.cls;
    statusPill.textContent = sm.label;

    titleGroup.append(runnerTag, title, statusPill);

    const rightGroup = document.createElement("div");
    rightGroup.className = "job-title-group";
    if (job.usageRecorded?.amount > 0) {
      const usagePill = document.createElement("span");
      usagePill.className = "job-usage-pill num";
      usagePill.textContent =
        job.usageRecorded.method === "free_count"
          ? `0 积分 · ${fmtNum(job.usageRecorded.amount)} ${job.usageRecorded.unit}`
          : `${job.usageRecorded.method === "delta" ? "实扣" : "估算"} −${fmtNum(job.usageRecorded.amount)} ${job.usageRecorded.unit}`;
      rightGroup.appendChild(usagePill);
    }
    top.append(titleGroup, rightGroup);

    const statusLine = document.createElement("div");
    statusLine.className = `job-status-line${job.status === "error" ? " is-error" : ""}`;
    statusLine.textContent = job.error || job.statusText || "等待调度";

    const promptPreview = document.createElement("div");
    promptPreview.className = "job-prompt-preview";
    promptPreview.textContent = job.prompt;

    const foot = document.createElement("div");
    foot.className = "job-foot";

    const metaTags = document.createElement("div");
    metaTags.className = "job-meta-tags num";
    const bits = [fmtTimestamp(job.createdAt)];
    if (job.elapsedSec > 0) bits.push(`耗时 ${job.elapsedSec}s`);
    if (job.runner === "comfy_h3") {
      bits.push(`${job.aspectRatio.split(" ")[0]} · ${job.durationSeconds}s`);
      if (job.refNames?.length) bits.push(`参考图 ${job.refNames.length} 张`);
    } else if (job.flowSettingsText) {
      bits.push(job.flowSettingsText);
    }
    metaTags.textContent = bits.join(" · ");

    const actions = document.createElement("div");
    actions.className = "job-actions";

    if (job.outputs?.length && job.outputs[0]?.url) {
      const openOut = document.createElement("a");
      openOut.className = "btn-secondary";
      openOut.href = job.outputs[0].url;
      openOut.target = "_blank";
      openOut.rel = "noopener noreferrer";
      openOut.textContent = job.runner === "comfy_h3" ? "查看/下载成片" : "查看缩略图";
      actions.appendChild(openOut);
    } else if (job.runner === "google_flow" && job.status === "completed") {
      const openFlow = document.createElement("button");
      openFlow.type = "button";
      openFlow.className = "btn-secondary";
      openFlow.textContent = "打开 Flow 成片";
      openFlow.addEventListener("click", () => void sendBg({ type: "OPEN_SOURCE_TAB", sourceId: "quota_flow" }));
      actions.appendChild(openFlow);
    }

    if (ACTIVE_JOB_STATUSES.has(job.status)) {
      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "btn-danger-outline";
      cancelBtn.textContent = "取消";
      cancelBtn.addEventListener("click", async () => {
        const res = await sendBg({ type: "CANCEL_JOB", jobId: job.id });
        if (res?.tasks) render(latestReport, res.tasks);
      });
      actions.appendChild(cancelBtn);
    } else {
      const retryBtn = document.createElement("button");
      retryBtn.type = "button";
      retryBtn.className = "btn-secondary";
      retryBtn.textContent = "重跑";
      retryBtn.addEventListener("click", async () => {
        const res = await sendBg({ type: "RETRY_JOB", jobId: job.id });
        if (res?.tasks) render(latestReport, res.tasks);
      });
      actions.appendChild(retryBtn);
    }

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "btn-ghost";
    delBtn.textContent = "删除";
    delBtn.addEventListener("click", async () => {
      const res = await sendBg({ type: "DELETE_JOB", jobId: job.id });
      if (res?.tasks) render(latestReport, res.tasks);
    });
    actions.appendChild(delBtn);

    foot.append(metaTags, actions);
    card.append(top, statusLine, promptPreview, foot);
    els.stJobList.appendChild(card);
  }
}

function renderSettings(report) {
  const s = report?.settings || {};
  const intervalStr = String(s.autoSyncIntervalMinutes || 0);
  if ([...els.setInterval.options].some((o) => o.value === intervalStr)) {
    els.setInterval.value = intervalStr;
  }
  if (document.activeElement !== els.setColabUrl) {
    els.setColabUrl.value = s.colabNotebookUrl || "";
  }
  els.setNotifyColab.checked = s.notifyOnColabBilling !== false;
  els.setNotifyBudget.checked = s.notifyOnBudgetOverrun !== false;
  els.badgeNotifyColab.textContent = els.setNotifyColab.checked ? "已开启" : "已关闭";
  els.badgeNotifyColab.className = `pill${els.setNotifyColab.checked ? " is-positive" : ""}`;
  els.badgeNotifyBudget.textContent = els.setNotifyBudget.checked ? "已开启" : "已关闭";
  els.badgeNotifyBudget.className = `pill${els.setNotifyBudget.checked ? " is-positive" : ""}`;
}

async function runSync(sources = null) {
  if (syncInFlight) return;
  syncInFlight = true;
  els.topSyncBtn.disabled = true;
  els.topSyncBtn.textContent = "同步中...";
  els.hlRefreshOne.disabled = true;
  for (const b of document.querySelectorAll("[data-sync-source]")) b.disabled = true;

  els.syncFeedback.hidden = false;
  els.syncFeedback.className = "sync-feedback";
  els.syncFeedback.textContent = "正在静默读取已登录 Chrome 标签页的实时余量...";

  try {
    const res = await sendBg({ type: "SYNC_QUOTAS", sources });
    if (res?.report) render(res.report);
    const items = res?.results || [];
    const okItems = items.filter((r) => r.ok);
    const failItems = items.filter((r) => !r.ok);
    const parts = okItems.map((r) => {
      const spec = QUOTA_SOURCES[r.sourceId];
      const val = r.balance !== null && r.balance !== undefined ? `${fmtNum(r.balance)} ${r.unit || ""}`.trim() : "已连上";
      return `${spec?.shortName || r.sourceId} ${val}`;
    });
    for (const f of failItems) {
      const spec = QUOTA_SOURCES[f.sourceId];
      parts.push(`${spec?.shortName || f.sourceId} 未读到（${f.error || "请先登录"}）`);
    }
    els.syncFeedback.className = `sync-feedback${failItems.length ? " is-warn" : ""}`;
    els.syncFeedback.textContent = `同步完成（${okItems.length}/${items.length}）：${parts.join(" · ")}`;
  } catch (err) {
    els.syncFeedback.className = "sync-feedback is-warn";
    els.syncFeedback.textContent = `同步失败：${err?.message || String(err)}`;
  } finally {
    syncInFlight = false;
    els.topSyncBtn.disabled = false;
    els.topSyncBtn.textContent = "一键同步";
    els.hlRefreshOne.disabled = false;
    for (const b of document.querySelectorAll("[data-sync-source]")) b.disabled = false;
  }
}

// --- Event Listeners ---

window.addEventListener("scroll", () => {
  els.topbar.classList.toggle("is-scrolled", window.scrollY > 4);
});

for (const btn of document.querySelectorAll(".nav-link")) {
  btn.addEventListener("click", () => switchView(btn.dataset.view));
}

document.getElementById("brand-home").addEventListener("click", (e) => {
  e.preventDefault();
  switchView("overview");
});

els.topSyncBtn.addEventListener("click", () => void runSync(null));
els.billingOpenColab.addEventListener("click", () => void sendBg({ type: "OPEN_SOURCE_TAB", sourceId: "quota_colab" }));
els.billingStopColab.addEventListener("click", async () => {
  els.billingStopColab.disabled = true;
  els.billingStopColab.textContent = "关机中...";
  try {
    const res = await sendBg({ type: "COLAB_ACTION", action: "stop" });
    if (res?.report) render(res.report, res.tasks);
    els.syncFeedback.hidden = false;
    els.syncFeedback.className = "sync-feedback";
    els.syncFeedback.textContent = res?.colab?.statusText || "已断开 Colab 运行时并结算余量";
  } catch (err) {
    els.syncFeedback.hidden = false;
    els.syncFeedback.className = "sync-feedback is-warn";
    els.syncFeedback.textContent = `自动关机未完成：${err?.message || err}`;
  } finally {
    els.billingStopColab.disabled = false;
    els.billingStopColab.textContent = "一键关机停表";
  }
});

// --- Studio & Task Queue Listeners ---
for (const preset of FAST_PRESETS) {
  const opt = document.createElement("option");
  opt.value = preset.id;
  opt.textContent = preset.name;
  els.stH3Preset.appendChild(opt);
}

els.stH3Preset.addEventListener("change", () => {
  const hit = FAST_PRESETS.find((p) => p.id === els.stH3Preset.value);
  if (!hit) return;
  els.stH3Mode.value = hit.mode;
  els.stH3Ratio.value = hit.aspectRatio;
  els.stH3Duration.value = String(hit.durationSeconds);
  els.stJobPrompt.value = hit.prompt;
  if (!els.stJobLabel.value.trim()) els.stJobLabel.value = hit.name;
});

for (const btn of document.querySelectorAll("[data-runner]")) {
  btn.addEventListener("click", () => {
    studioRunner = btn.dataset.runner === "google_flow" ? "google_flow" : "comfy_h3";
    if (latestReport) render(latestReport, latestTasks);
  });
}

for (const btn of document.querySelectorAll("[data-job-filter]")) {
  btn.addEventListener("click", () => {
    jobFilter = btn.dataset.jobFilter || "all";
    if (latestReport) render(latestReport, latestTasks);
  });
}

els.stGotoAnalytics.addEventListener("click", () => switchView("analytics"));

els.stComfyUrl.addEventListener("input", () => void refreshOptionalPermButton());

els.stGrantPerm.addEventListener("click", async () => {
  els.stColabMsg.className = "form-msg";
  try {
    await ensureOptionalPermInUserGesture(els.stComfyUrl.value.trim());
    els.stColabMsg.textContent = "已授予隧道域名访问权限";
  } catch (err) {
    els.stColabMsg.className = "form-msg is-error";
    els.stColabMsg.textContent = err?.message || String(err);
  }
});

els.stRefreshStatus.addEventListener("click", async () => {
  els.stRefreshStatus.disabled = true;
  els.stColabMsg.className = "form-msg";
  try {
    const res = await sendBg({ type: "COLAB_ACTION", action: "status" });
    if (res?.report) render(res.report, res.tasks);
    else if (res?.tasks) render(latestReport, res.tasks);
    els.stColabMsg.textContent = res?.colab?.statusText || "已刷新 Colab 状态";
  } catch (err) {
    els.stColabMsg.className = "form-msg is-error";
    els.stColabMsg.textContent = err?.message || String(err);
  } finally {
    els.stRefreshStatus.disabled = false;
  }
});

els.stCheckComfy.addEventListener("click", async () => {
  const url = els.stComfyUrl.value.trim();
  els.stColabMsg.className = "form-msg";
  if (!url) {
    els.stColabMsg.className = "form-msg is-error";
    els.stColabMsg.textContent = "请先填入 ComfyUI 隧道地址，或点击「开机并抓隧道」";
    return;
  }
  els.stCheckComfy.disabled = true;
  try {
    await ensureOptionalPermInUserGesture(url);
    const res = await sendBg({ type: "CHECK_COMFY", comfyUrl: url });
    if (res?.report) render(res.report, res.tasks);
    els.stColabMsg.textContent = `ComfyUI 连接正常（${res?.health?.hasOmniRef ? "OmniRef 已就绪" : "模型在线"}）`;
  } catch (err) {
    els.stColabMsg.className = "form-msg is-error";
    els.stColabMsg.textContent = err?.message || String(err);
  } finally {
    els.stCheckComfy.disabled = false;
  }
});

els.stColabStart.addEventListener("click", async () => {
  els.stColabStart.disabled = true;
  els.stColabStart.textContent = "开机中...";
  els.stColabMsg.className = "form-msg";
  els.stColabMsg.textContent = "正在点击 Colab 全部运行并等待 ComfyUI 隧道，可切换到其他页面继续工作...";
  try {
    const res = await sendBg({ type: "COLAB_ACTION", action: "start" });
    if (res?.report) render(res.report, res.tasks);
    els.stColabMsg.textContent = res?.colab?.statusText || "Colab 已启动";
  } catch (err) {
    els.stColabMsg.className = "form-msg is-error";
    els.stColabMsg.textContent = err?.message || String(err);
  } finally {
    els.stColabStart.disabled = false;
    els.stColabStart.textContent = "开机并抓隧道";
  }
});

els.stColabStop.addEventListener("click", async () => {
  els.stColabStop.disabled = true;
  els.stColabStop.textContent = "关机中...";
  els.stColabMsg.className = "form-msg";
  els.stColabMsg.textContent = "正在断开 Colab 运行时并自动核减本轮 CU 消耗...";
  try {
    const res = await sendBg({ type: "COLAB_ACTION", action: "stop" });
    if (res?.report) render(res.report, res.tasks);
    els.stColabMsg.textContent = res?.colab?.statusText || "已停止计费并结算账本";
  } catch (err) {
    els.stColabMsg.className = "form-msg is-error";
    els.stColabMsg.textContent = err?.message || String(err);
  } finally {
    els.stColabStop.disabled = false;
    els.stColabStop.textContent = "一键关机停表";
  }
});

els.stAutostop.addEventListener("change", async () => {
  const res = await sendBg({
    type: "UPDATE_SETTINGS",
    patch: { autoStopColabWhenIdle: els.stAutostop.checked },
  });
  if (res?.report) render(res.report, latestTasks);
});

els.stGpuProfile.addEventListener("change", async () => {
  const res = await sendBg({
    type: "UPDATE_SETTINGS",
    patch: { gpuProfile: els.stGpuProfile.value },
  });
  if (res?.report) render(res.report, latestTasks);
});

function addPendingFiles(fileList) {
  const incoming = [...(fileList || [])].filter((f) => f && f.type.startsWith("image/"));
  if (!incoming.length) return;
  pendingRefFiles = [...pendingRefFiles, ...incoming].slice(0, 6);
  renderRefChips();
}

els.stRefDrop.addEventListener("click", () => els.stRefInput.click());
els.stRefDrop.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    els.stRefInput.click();
  }
});
els.stRefInput.addEventListener("change", () => {
  addPendingFiles(els.stRefInput.files);
  els.stRefInput.value = "";
});
els.stRefDrop.addEventListener("dragover", (e) => {
  e.preventDefault();
  els.stRefDrop.classList.add("is-dragover");
});
els.stRefDrop.addEventListener("dragleave", () => els.stRefDrop.classList.remove("is-dragover"));
els.stRefDrop.addEventListener("drop", (e) => {
  e.preventDefault();
  els.stRefDrop.classList.remove("is-dragover");
  addPendingFiles(e.dataTransfer?.files);
});

els.stEnqueueBtn.addEventListener("click", async () => {
  els.stEnqueueMsg.className = "form-msg";
  els.stEnqueueMsg.textContent = "";
  const prompt = els.stJobPrompt.value.trim();
  if (!prompt) {
    els.stEnqueueMsg.className = "form-msg is-error";
    els.stEnqueueMsg.textContent = "请先填写生成提示词";
    return;
  }

  els.stEnqueueBtn.disabled = true;
  try {
    if (studioRunner === "comfy_h3") {
      const mode = els.stH3Mode.value;
      if (mode === "omniref" && pendingRefFiles.length === 0) {
        throw new Error("FastH3 OmniRef 至少需要添加 1 张参考图");
      }
      const comfyUrl = els.stComfyUrl.value.trim();
      if (comfyUrl) {
        await ensureOptionalPermInUserGesture(comfyUrl);
      }
      const refIds = [];
      const refNames = [];
      for (const file of pendingRefFiles) {
        const stored = await putRefBlob(file, file.name);
        refIds.push(stored.id);
        refNames.push(stored.name);
      }
      const res = await sendBg({
        type: "ENQUEUE_JOB",
        payload: {
          runner: "comfy_h3",
          mode,
          label: els.stJobLabel.value.trim(),
          prompt,
          aspectRatio: els.stH3Ratio.value,
          durationSeconds: Number(els.stH3Duration.value) || 5,
          megapixels: 0.4,
          refIds,
          refNames,
          comfyUrl,
        },
      });
      if (res?.report) render(res.report, res.tasks);
      els.stJobLabel.value = "";
      els.stJobPrompt.value = "";
      pendingRefFiles = [];
      renderRefChips();
      els.stEnqueueMsg.textContent = "已加入 FastH3 执行队列";
    } else {
      const flowMode = els.stFlowMode.value === "flow_image" ? "flow_image" : "flow_video";
      const batchCount = Math.max(1, Math.min(4, Number(els.stFlowCount.value) || 1));
      const res = await sendBg({
        type: "ENQUEUE_JOB",
        payload: {
          runner: "google_flow",
          mode: flowMode,
          batchCount,
          label: els.stJobLabel.value.trim(),
          prompt,
          projectUrl: els.stFlowUrl.value.trim(),
        },
      });
      if (res?.report) render(res.report, res.tasks);
      els.stJobLabel.value = "";
      els.stJobPrompt.value = "";
      els.stEnqueueMsg.textContent = flowMode === "flow_image" ? "已加入 Flow 免费生图队列（0 积分）" : "已加入 Google Flow 视频队列";
    }
  } catch (err) {
    els.stEnqueueMsg.className = "form-msg is-error";
    els.stEnqueueMsg.textContent = err?.message || String(err);
  } finally {
    els.stEnqueueBtn.disabled = false;
  }
});

els.stClearFinished.addEventListener("click", async () => {
  const res = await sendBg({ type: "CLEAR_FINISHED_JOBS" });
  if (res?.tasks) render(latestReport, res.tasks);
});

for (const btn of document.querySelectorAll("[data-sync-source]")) {
  btn.addEventListener("click", () => void runSync([btn.dataset.syncSource]));
}

els.hlRefreshOne.addEventListener("click", () => {
  const active = latestReport?.pools?.find((p) => p.pool.id === selectedPoolId);
  if (active?.pool?.syncSource) void runSync([active.pool.syncSource]);
});

els.hlOpenOrigin.addEventListener("click", () => {
  const active = latestReport?.pools?.find((p) => p.pool.id === selectedPoolId);
  if (active?.pool?.syncSource) void sendBg({ type: "OPEN_SOURCE_TAB", sourceId: active.pool.syncSource });
});

els.ovOpenStudio.addEventListener("click", () => switchView("studio"));
els.ovOpenAddPool.addEventListener("click", () => {
  els.newPoolDrawer.hidden = !els.newPoolDrawer.hidden;
  if (!els.newPoolDrawer.hidden) els.npName.focus();
});
els.newPoolClose.addEventListener("click", () => {
  els.newPoolDrawer.hidden = true;
});

els.npSubmit.addEventListener("click", async () => {
  els.npMsg.className = "form-msg";
  els.npMsg.textContent = "";
  try {
    const res = await sendBg({
      type: "UPSERT_POOL",
      payload: {
        name: els.npName.value.trim(),
        unit: els.npUnit.value.trim() || "次",
        balance: els.npBalance.value.trim() === "" ? null : Number(els.npBalance.value),
        dailyLimit: Number(els.npDaily.value) || 0,
        monthlyLimit: Number(els.npMonthly.value) || 0,
        account: els.npAccount.value.trim(),
      },
    });
    if (res.poolId) selectedPoolId = res.poolId;
    els.npName.value = "";
    els.npBalance.value = "";
    els.newPoolDrawer.hidden = true;
    if (res.report) render(res.report);
  } catch (err) {
    els.npMsg.className = "form-msg is-error";
    els.npMsg.textContent = err?.message || String(err);
  }
});

els.ovOpenRecord.addEventListener("click", () => {
  els.quickRecordDrawer.hidden = !els.quickRecordDrawer.hidden;
  if (!els.quickRecordDrawer.hidden) els.qrVal.focus();
});
els.qrClose.addEventListener("click", () => {
  els.quickRecordDrawer.hidden = true;
});

els.qrKind.addEventListener("change", () => {
  const k = els.qrKind.value;
  els.qrDiffRow.hidden = k !== "calibrate";
  els.qrValLabel.textContent = k === "calibrate" ? "当前实际总余量" : k === "topup" ? "新增 / 充值数量" : "本次消耗数量";
});

els.qrSubmit.addEventListener("click", async () => {
  els.qrMsg.className = "form-msg";
  const val = Number(els.qrVal.value);
  if (!Number.isFinite(val)) {
    els.qrMsg.className = "form-msg is-error";
    els.qrMsg.textContent = "请输入有效数值";
    return;
  }
  const kind = els.qrKind.value;
  try {
    const payload = {
      poolId: selectedPoolId,
      kind,
      note: els.qrNote.value.trim(),
      ...(kind === "calibrate"
        ? { actualBalance: val, recordDiffAsUsage: els.qrRecordDiff.checked }
        : { amount: val }),
    };
    const res = await sendBg({ type: "RECORD_EVENT", payload });
    els.qrVal.value = "";
    els.qrNote.value = "";
    els.quickRecordDrawer.hidden = true;
    if (res.report) render(res.report);
  } catch (err) {
    els.qrMsg.className = "form-msg is-error";
    els.qrMsg.textContent = err?.message || String(err);
  }
});

els.ovGotoAnalytics.addEventListener("click", () => switchView("analytics"));
els.ovGotoSettings.addEventListener("click", () => switchView("settings"));

for (const btn of document.querySelectorAll("[data-period]")) {
  btn.addEventListener("click", () => {
    analyticsPeriod = btn.dataset.period;
    if (latestReport) render(latestReport);
  });
}

function exportActiveCsv(period = "daily") {
  const active = latestReport?.pools?.find((p) => p.pool.id === selectedPoolId) || latestReport?.pools?.[0];
  if (!active) return;
  const csv = buildQuotaCsv(active, period);
  const safeId = active.pool.id.replace(/[^a-zA-Z0-9_-]/g, "_");
  downloadBlob(`ultraquota-${safeId}-${period}-${latestReport.todayKey}.csv`, csv, "text/csv;charset=utf-8");
}

els.ovExportCsv.addEventListener("click", () => exportActiveCsv("daily"));
els.anExportCsv.addEventListener("click", () => exportActiveCsv(analyticsPeriod));

els.epSave.addEventListener("click", async () => {
  els.epMsg.className = "form-msg";
  try {
    const res = await sendBg({
      type: "UPSERT_POOL",
      payload: {
        id: selectedPoolId,
        dailyLimit: Number(els.epDaily.value) || 0,
        monthlyLimit: Number(els.epMonthly.value) || 0,
        balance: els.epBalance.value.trim() === "" ? null : Number(els.epBalance.value),
      },
    });
    if (res.report) render(res.report);
    els.epMsg.textContent = "已保存预算参数";
  } catch (err) {
    els.epMsg.className = "form-msg is-error";
    els.epMsg.textContent = err?.message || String(err);
  }
});

els.epDelete.addEventListener("click", async () => {
  try {
    const res = await sendBg({ type: "DELETE_POOL", poolId: selectedPoolId });
    selectedPoolId = "colab_cu";
    if (res.report) render(res.report);
  } catch (err) {
    els.epMsg.className = "form-msg is-error";
    els.epMsg.textContent = err?.message || String(err);
  }
});

els.anQrSubmit.addEventListener("click", async () => {
  els.anQrMsg.className = "form-msg";
  const val = Number(els.anQrVal.value);
  if (!Number.isFinite(val)) {
    els.anQrMsg.className = "form-msg is-error";
    els.anQrMsg.textContent = "请输入有效数值";
    return;
  }
  const kind = els.anQrKind.value;
  try {
    const res = await sendBg({
      type: "RECORD_EVENT",
      payload: {
        poolId: selectedPoolId,
        kind,
        note: els.anQrNote.value.trim(),
        ...(kind === "calibrate" ? { actualBalance: val, recordDiffAsUsage: true } : { amount: val }),
      },
    });
    els.anQrVal.value = "";
    els.anQrNote.value = "";
    if (res.report) render(res.report);
    els.anQrMsg.textContent = "已写入账本";
  } catch (err) {
    els.anQrMsg.className = "form-msg is-error";
    els.anQrMsg.textContent = err?.message || String(err);
  }
});

// Settings
els.setSaveSync.addEventListener("click", async () => {
  els.setSyncMsg.className = "form-msg";
  try {
    const res = await sendBg({
      type: "UPDATE_SETTINGS",
      patch: {
        autoSyncIntervalMinutes: Number(els.setInterval.value) || 0,
        colabNotebookUrl: els.setColabUrl.value.trim(),
      },
    });
    if (res.report) render(res.report);
    els.setSyncMsg.textContent = "已保存定时同步设置";
  } catch (err) {
    els.setSyncMsg.className = "form-msg is-error";
    els.setSyncMsg.textContent = err?.message || String(err);
  }
});

async function saveNotifyToggles() {
  const res = await sendBg({
    type: "UPDATE_SETTINGS",
    patch: {
      notifyOnColabBilling: els.setNotifyColab.checked,
      notifyOnBudgetOverrun: els.setNotifyBudget.checked,
    },
  });
  if (res.report) render(res.report);
}

els.setNotifyColab.addEventListener("change", () => void saveNotifyToggles());
els.setNotifyBudget.addEventListener("change", () => void saveNotifyToggles());

els.setExportJson.addEventListener("click", async () => {
  const res = await sendBg({ type: "EXPORT_BACKUP" });
  const json = JSON.stringify(res.backup, null, 2);
  downloadBlob(`ultraquota-backup-${latestReport?.todayKey || "latest"}.json`, json, "application/json;charset=utf-8");
  els.setBackupMsg.textContent = "已导出完整 JSON 备份";
});

els.setImportJsonBtn.addEventListener("click", () => els.setImportFile.click());
els.setImportFile.addEventListener("change", async () => {
  const file = els.setImportFile.files?.[0];
  if (!file) return;
  els.setBackupMsg.className = "form-msg";
  try {
    const parsed = JSON.parse(await file.text());
    const res = await sendBg({ type: "IMPORT_BACKUP", backup: parsed });
    if (res.report) render(res.report);
    els.setBackupMsg.textContent = "已成功恢复备份数据";
  } catch (err) {
    els.setBackupMsg.className = "form-msg is-error";
    els.setBackupMsg.textContent = `导入失败：${err?.message || String(err)}`;
  } finally {
    els.setImportFile.value = "";
  }
});

window.addEventListener("resize", () => {
  if (latestReport && activeView === "overview") render(latestReport);
});

window.addEventListener("hashchange", () => {
  parseHashState();
  switchView(activeView);
});

async function init() {
  parseHashState();
  switchView(activeView);
  if (document.fonts?.ready) {
    await document.fonts.ready.catch(() => {});
  }
  const res = await sendBg({ type: "GET_REPORT" });
  if (res?.report) render(res.report, res.tasks);
}

void init();
