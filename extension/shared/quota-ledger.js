/**
 * UltraQuota — Pure local daily/monthly quota ledger & multi-account reconciliation engine.
 * Zero external dependencies; runs identically in Chrome MV3 Service Worker, UI pages, and Node tests.
 */

export const QUOTA_SOURCES = Object.freeze({
  quota_colab: {
    id: "quota_colab",
    basePoolId: "colab_cu",
    name: "Colab 算力点",
    shortName: "Colab",
    unit: "CU",
    dailyLimit: 30,
    monthlyLimit: 500,
    defaultUrl: "https://colab.research.google.com/",
    origin: "https://colab.research.google.com",
    pathPrefix: "",
  },
  quota_flow: {
    id: "quota_flow",
    basePoolId: "google_flow",
    name: "Google Flow 积分",
    shortName: "Flow",
    unit: "积分",
    dailyLimit: 1000,
    monthlyLimit: 25000,
    defaultUrl: "https://flow.google.com/",
    origin: "https://flow.google.com",
    pathPrefix: "",
  },
  quota_drive: {
    id: "quota_drive",
    basePoolId: "google_drive",
    name: "Google Drive 存储",
    shortName: "Drive",
    unit: "GB",
    dailyLimit: 100,
    monthlyLimit: 1000,
    defaultUrl: "https://drive.google.com/drive/my-drive",
    origin: "https://drive.google.com",
    pathPrefix: "",
  },
  quota_aistudio: {
    id: "quota_aistudio",
    basePoolId: "aistudio_billing",
    name: "Vertex / AI Studio 赠金",
    shortName: "Vertex 赠金",
    unit: "USD",
    dailyLimit: 20,
    monthlyLimit: 100,
    defaultUrl: "https://aistudio.google.com/billing",
    origin: "https://aistudio.google.com",
    pathPrefix: "/billing",
  },
});

export function roundNum(value, digits = 2) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

export function localDateParts(ts = Date.now()) {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = d.getMonth() + 1;
  const day = d.getDate();
  const pad = (v) => String(v).padStart(2, "0");
  const daysInMonth = new Date(y, m, 0).getDate();
  return {
    year: y,
    month: m,
    day,
    daysInMonth,
    dateKey: `${y}-${pad(m)}-${pad(day)}`,
    monthKey: `${y}-${pad(m)}`,
  };
}

export function defaultQuotaState(nowMs = Date.now()) {
  return {
    schemaVersion: 1,
    settings: {
      autoSyncIntervalMinutes: 0,
      notifyOnColabBilling: true,
      notifyOnBudgetOverrun: true,
      colabNotebookUrl: "",
      comfyUrl: "",
      flowProjectUrl: "",
      autoStopColabWhenIdle: false,
      gpuProfile: "L4",
      gpuRatePerHour: 2.0,
    },
    lastSyncAt: null,
    lastSyncResults: [],
    activeSessionWarning: "",
    lastBillingAlertAt: 0,
    pools: [
      ...Object.values(QUOTA_SOURCES).map((spec) => ({
        id: spec.basePoolId,
        name: spec.name,
        unit: spec.unit,
        builtin: true,
        syncSource: spec.id,
        account: "",
        balance: null,
        dailyLimit: spec.dailyLimit,
        monthlyLimit: spec.monthlyLimit,
        lastSyncedAt: null,
        meta: {},
        updatedAt: nowMs,
      })),
      {
        id: "flow_free_images",
        name: "Flow 免费生图 · NB3",
        unit: "张",
        builtin: true,
        syncSource: "",
        account: "",
        balance: null,
        dailyLimit: 900,
        monthlyLimit: 27000,
        lastSyncedAt: null,
        meta: {
          zeroCredit: true,
          model: "Nano Banana 3",
          resetCycle: "daily",
          breakdown: "1K 600 + 2K 300",
        },
        updatedAt: nowMs,
      },
    ],
    events: [],
  };
}

export function normalizeQuotaState(raw) {
  const base = defaultQuotaState();
  if (!raw || typeof raw !== "object") return base;

  const rawPools = Array.isArray(raw.pools) ? raw.pools : [];
  const byId = new Map(rawPools.filter((p) => p?.id).map((p) => [p.id, p]));
  const pools = [];

  for (const defPool of base.pools) {
    const existing = byId.get(defPool.id);
    const isLegacyNb21 =
      defPool.id === "flow_free_images" &&
      existing &&
      (!existing.meta?.model || existing.meta.model === "Nano Banana 2.1") &&
      (Number(existing.dailyLimit) === 1000 || existing.name === "Flow 每日免费生图");
    pools.push(
      existing
        ? {
            ...defPool,
            ...existing,
            name:
              (defPool.id === "aistudio_billing" && existing.name === "AI Studio 赠金") ||
              (defPool.id === "flow_free_images" && existing.name === "Flow 每日免费生图")
                ? defPool.name
                : existing.name || defPool.name,
            builtin: true,
            syncSource: defPool.syncSource || existing.syncSource || "",
            balance:
              existing.balance === null || existing.balance === "" || existing.balance === undefined
                ? null
                : roundNum(existing.balance, 2),
            dailyLimit: isLegacyNb21 ? defPool.dailyLimit : Math.max(0, Number(existing.dailyLimit) || 0),
            monthlyLimit: isLegacyNb21 ? defPool.monthlyLimit : Math.max(0, Number(existing.monthlyLimit) || 0),
            meta:
              existing.meta && typeof existing.meta === "object"
                ? {
                    ...existing.meta,
                    ...(isLegacyNb21 ? { model: "Nano Banana 3", breakdown: "1K 600 + 2K 300" } : {}),
                  }
                : { ...(defPool.meta || {}) },
          }
        : defPool,
    );
    byId.delete(defPool.id);
  }

  for (const extra of byId.values()) {
    pools.push({
      id: String(extra.id),
      name: String(extra.name || extra.id).slice(0, 48),
      unit: String(extra.unit || "次").slice(0, 16),
      builtin: false,
      syncSource: String(extra.syncSource || ""),
      account: String(extra.account || "").trim().toLowerCase(),
      balance:
        extra.balance === null || extra.balance === "" || extra.balance === undefined
          ? null
          : roundNum(extra.balance, 2),
      dailyLimit: Math.max(0, Number(extra.dailyLimit) || 0),
      monthlyLimit: Math.max(0, Number(extra.monthlyLimit) || 0),
      lastSyncedAt: extra.lastSyncedAt || null,
      meta: extra.meta && typeof extra.meta === "object" ? { ...extra.meta } : {},
      updatedAt: Number(extra.updatedAt) || Date.now(),
    });
  }

  const rawSettings = raw.settings && typeof raw.settings === "object" ? raw.settings : {};
  return {
    schemaVersion: 1,
    settings: {
      autoSyncIntervalMinutes: Math.max(0, Number(rawSettings.autoSyncIntervalMinutes) || 0),
      notifyOnColabBilling: rawSettings.notifyOnColabBilling !== false,
      notifyOnBudgetOverrun: rawSettings.notifyOnBudgetOverrun !== false,
      colabNotebookUrl: String(rawSettings.colabNotebookUrl || "").trim(),
      comfyUrl: String(rawSettings.comfyUrl || "").trim(),
      flowProjectUrl: String(rawSettings.flowProjectUrl || "").trim(),
      autoStopColabWhenIdle: Boolean(rawSettings.autoStopColabWhenIdle),
      gpuProfile: String(rawSettings.gpuProfile || "L4").trim() || "L4",
      gpuRatePerHour: Math.max(0.1, Number(rawSettings.gpuRatePerHour) || 2.0),
    },
    lastSyncAt: raw.lastSyncAt || null,
    lastSyncResults: Array.isArray(raw.lastSyncResults) ? raw.lastSyncResults.slice(0, 16) : [],
    activeSessionWarning: String(raw.activeSessionWarning || ""),
    lastBillingAlertAt: Number(raw.lastBillingAlertAt) || 0,
    pools,
    events: Array.isArray(raw.events) ? raw.events.slice(0, 3000) : [],
  };
}

function appendEvent(state, { poolId, kind = "usage", amount = 0, source = "manual", note = "", ts = Date.now(), adjustBalance = true }) {
  const pool = state.pools.find((p) => p.id === poolId);
  if (!pool) throw new Error(`未找到配额池：${poolId}`);
  const numericAmount = roundNum(Math.abs(Number(amount) || 0), 3);
  const parts = localDateParts(ts);
  const event = {
    id: `uq_${ts}_${Math.random().toString(36).slice(2, 6)}`,
    poolId,
    kind,
    amount: kind === "calibrate" ? roundNum(Number(amount) || 0, 3) : numericAmount,
    source,
    note: String(note || "").slice(0, 180),
    ts,
    dateKey: parts.dateKey,
    monthKey: parts.monthKey,
  };
  state.events.unshift(event);
  if (state.events.length > 3000) state.events = state.events.slice(0, 3000);
  if (adjustBalance && pool.balance !== null && pool.balance !== undefined) {
    if (kind === "usage") pool.balance = roundNum(Number(pool.balance) - numericAmount, 2);
    else if (kind === "topup") pool.balance = roundNum(Number(pool.balance) + numericAmount, 2);
  }
  pool.updatedAt = ts;
  return event;
}

export function applyQuotaProbe(rawState, sourceId, probe, nowMs = Date.now()) {
  const spec = QUOTA_SOURCES[sourceId];
  if (!spec) throw new Error(`未知采集源：${sourceId}`);
  if (!probe || typeof probe !== "object") throw new Error("未读取到页面余量信息");

  const state = normalizeQuotaState(rawState);
  const account = String(probe.accountEmail || "").trim().toLowerCase();
  let pool = state.pools.find((p) => p.id === spec.basePoolId);

  // Multi-account segregation: route another Google account into its own dedicated pool.
  if (account && pool && pool.account && pool.account !== account) {
    const scopedId = `${spec.basePoolId}::${account}`;
    let scoped = state.pools.find((p) => p.id === scopedId);
    if (!scoped) {
      scoped = {
        id: scopedId,
        name: `${spec.name} (${account.split("@")[0]})`,
        unit: spec.unit,
        builtin: false,
        syncSource: sourceId,
        account,
        balance: null,
        dailyLimit: spec.dailyLimit,
        monthlyLimit: spec.monthlyLimit,
        lastSyncedAt: null,
        meta: {},
        updatedAt: nowMs,
      };
      state.pools.push(scoped);
    }
    pool = scoped;
  } else if (pool && account && !pool.account) {
    pool.account = account;
  }

  if (!pool) throw new Error(`未找到目标配额池：${spec.basePoolId}`);

  const prevBalance = pool.balance === null || pool.balance === undefined ? null : Number(pool.balance);
  const hasSyncedBaseline = Boolean(pool.lastSyncedAt);
  const nextBalance = probe.balance === null || probe.balance === undefined ? null : roundNum(Number(probe.balance), 2);
  let deltaRecorded = 0;

  if (nextBalance !== null) {
    pool.balance = nextBalance;
  }
  pool.lastSyncedAt = nowMs;
  pool.updatedAt = nowMs;
  pool.meta = {
    ...(pool.meta || {}),
    ...(probe.plan ? { plan: probe.plan } : {}),
    ...(probe.burnRatePerHour !== undefined ? { burnRatePerHour: probe.burnRatePerHour } : {}),
    ...(probe.activeSessions !== undefined ? { activeSessions: probe.activeSessions } : {}),
    ...(probe.resetAt ? { resetAt: probe.resetAt } : {}),
    ...(probe.usedGb !== undefined && probe.usedGb !== null ? { usedGb: probe.usedGb } : {}),
    ...(probe.totalGb !== undefined && probe.totalGb !== null ? { totalGb: probe.totalGb } : {}),
    ...(probe.tierCapUsd !== undefined && probe.tierCapUsd !== null ? { tierCapUsd: probe.tierCapUsd } : {}),
    ...(probe.billingAccountId ? { billingAccountId: probe.billingAccountId } : {}),
    ...(probe.originalCreditsUsd !== undefined && probe.originalCreditsUsd !== null
      ? { originalCreditsUsd: probe.originalCreditsUsd }
      : {}),
    ...(probe.creditsUsedUsd !== undefined && probe.creditsUsedUsd !== null
      ? { creditsUsedUsd: probe.creditsUsedUsd }
      : {}),
    ...(probe.activeCreditCount !== undefined ? { activeCreditCount: probe.activeCreditCount } : {}),
    ...(probe.creditName ? { creditName: String(probe.creditName).slice(0, 80) } : {}),
    ...(probe.creditEndDate ? { creditEndDate: String(probe.creditEndDate).slice(0, 40) } : {}),
    ...(probe.creditSource ? { creditSource: String(probe.creditSource).slice(0, 32) } : {}),
    rawSnippet: String(probe.rawSnippet || "").slice(0, 220),
  };

  if (nextBalance !== null) {
    if (hasSyncedBaseline && prevBalance !== null) {
      const diff = roundNum(prevBalance - nextBalance, 2);
      if (diff > 0.005) {
        deltaRecorded = diff;
        appendEvent(state, {
          poolId: pool.id,
          kind: "usage",
          amount: diff,
          source: "account_sync",
          note: `自动对账（${account || "当前账号"}）：${prevBalance} → ${nextBalance} ${pool.unit}`,
          ts: nowMs,
          adjustBalance: false,
        });
      } else if (diff < -0.005) {
        const added = roundNum(Math.abs(diff), 2);
        deltaRecorded = -added;
        appendEvent(state, {
          poolId: pool.id,
          kind: "topup",
          amount: added,
          source: "account_sync",
          note: `额度增加或月度重置（${account || "当前账号"}）：${prevBalance} → ${nextBalance} ${pool.unit}`,
          ts: nowMs,
          adjustBalance: false,
        });
      }
    } else {
      appendEvent(state, {
        poolId: pool.id,
        kind: "calibrate",
        amount: nextBalance,
        source: "account_sync",
        note: `首次同步账号余量（${account || "当前账号"}）：${nextBalance} ${pool.unit}`,
        ts: nowMs,
        adjustBalance: false,
      });
    }
  }

  if (sourceId === "quota_colab") {
    const sessions = Number(probe.activeSessions) || 0;
    const rate = Number(probe.burnRatePerHour) || 0;
    if (sessions > 0) {
      state.activeSessionWarning = `Colab 正在计费：账号 ${account || "当前账号"} 有 ${sessions} 个有效会话运行中（约 ${rate} CU/小时），不用请及时断开运行时`;
    } else {
      state.activeSessionWarning = "";
    }
  }

  if (sourceId === "quota_flow") {
    const freeImgPool = state.pools.find((p) => p.id === "flow_free_images");
    if (freeImgPool) {
      if (account && !freeImgPool.account) freeImgPool.account = account;
      freeImgPool.lastSyncedAt = nowMs;
      const todayKey = localDateParts(nowMs).dateKey;
      const prevTracked =
        freeImgPool.meta?.trackedMediaDate === todayKey && Array.isArray(freeImgPool.meta?.trackedMediaIds)
          ? freeImgPool.meta.trackedMediaIds.map((x) => String(x || "")).filter(Boolean)
          : [];
      const mergedSet = new Set(prevTracked);
      const incomingIds = Array.isArray(probe.todayGeneratedImageIds) ? probe.todayGeneratedImageIds : [];
      for (const rawId of incomingIds) {
        const cleanId = String(rawId || "").trim();
        if (cleanId) mergedSet.add(cleanId);
      }
      const mergedIds = [...mergedSet].slice(0, 500);

      // Reconcile any newly discovered Flow-generated images without double-counting click-tracked usage.
      if (mergedIds.length > 0) {
        const alreadyLoggedToday = roundNum(
          state.events
            .filter((ev) => ev?.poolId === freeImgPool.id && ev?.kind === "usage" && ev?.dateKey === todayKey)
            .reduce((sum, ev) => sum + (Number(ev.amount) || 0), 0),
          2,
        );
        const missing = Math.round(mergedIds.length - alreadyLoggedToday);
        if (missing > 0) {
          appendEvent(state, {
            poolId: freeImgPool.id,
            kind: "usage",
            amount: missing,
            source: "account_sync",
            note: `Flow 页面今日生成图自动补账：新发现 ${missing} 张（累计 ${mergedIds.length} 张）`,
            ts: nowMs,
            adjustBalance: false,
          });
        }
      }

      freeImgPool.meta = {
        ...(freeImgPool.meta || {}),
        resetCycle: "daily",
        zeroCredit: probe.freeImageZeroCredit !== false,
        trackedMediaDate: todayKey,
        trackedMediaIds: mergedIds,
        ...(probe.imageModel ? { model: probe.imageModel } : {}),
      };
    }
  }

  state.lastSyncAt = nowMs;
  return {
    state,
    summary: {
      ok: true,
      sourceId,
      poolId: pool.id,
      account: pool.account,
      balance: pool.balance,
      unit: pool.unit,
      deltaRecorded,
      meta: pool.meta,
    },
  };
}

export function recordManualEvent(rawState, payload, nowMs = Date.now()) {
  const state = normalizeQuotaState(rawState);
  const poolId = String(payload?.poolId || "colab_cu").trim();
  const pool = state.pools.find((p) => p.id === poolId);
  if (!pool) throw new Error(`未找到配额池：${poolId}`);

  const kind = payload?.kind === "topup" ? "topup" : payload?.kind === "calibrate" ? "calibrate" : "usage";
  const ts = Number(payload?.ts) || nowMs;
  const note = String(payload?.note || "").trim();

  if (kind === "calibrate") {
    const actual = Number(payload?.actualBalance);
    if (!Number.isFinite(actual)) throw new Error("请输入有效的当前实际余量");
    const prev = pool.balance === null || pool.balance === undefined ? null : Number(pool.balance);
    const diff = prev !== null ? roundNum(prev - actual, 2) : 0;
    pool.balance = roundNum(actual, 2);
    pool.updatedAt = ts;
    if (payload?.recordDiffAsUsage !== false && prev !== null && diff > 0.005) {
      appendEvent(state, {
        poolId,
        kind: "usage",
        amount: diff,
        source: "calibrate",
        note: note || `手动校准至 ${actual} ${pool.unit}（补计差额 ${diff}）`,
        ts,
        adjustBalance: false,
      });
    } else {
      appendEvent(state, {
        poolId,
        kind: "calibrate",
        amount: actual,
        source: "calibrate",
        note: note || `手动校准总余量为 ${actual} ${pool.unit}`,
        ts,
        adjustBalance: false,
      });
    }
  } else {
    const amount = Number(payload?.amount);
    if (!Number.isFinite(amount) || amount <= 0) throw new Error("请输入大于 0 的数值");
    appendEvent(state, {
      poolId,
      kind,
      amount,
      source: "manual",
      note: note || (kind === "topup" ? "手动充值 / 额度到账" : "手动记录消耗"),
      ts,
      adjustBalance: true,
    });
  }

  return state;
}

export function upsertPool(rawState, payload, nowMs = Date.now()) {
  const state = normalizeQuotaState(rawState);
  const rawId = String(payload?.id || "").trim();
  const existing = rawId ? state.pools.find((p) => p.id === rawId) : null;

  if (existing) {
    if (payload.name !== undefined && String(payload.name).trim()) {
      existing.name = String(payload.name).trim().slice(0, 48);
    }
    if (payload.unit !== undefined && String(payload.unit).trim()) {
      existing.unit = String(payload.unit).trim().slice(0, 16);
    }
    if (payload.dailyLimit !== undefined) {
      existing.dailyLimit = Math.max(0, Number(payload.dailyLimit) || 0);
    }
    if (payload.monthlyLimit !== undefined) {
      existing.monthlyLimit = Math.max(0, Number(payload.monthlyLimit) || 0);
    }
    if (payload.balance !== undefined) {
      existing.balance =
        payload.balance === null || payload.balance === "" ? null : roundNum(Number(payload.balance) || 0, 2);
    }
    if (payload.account !== undefined) {
      existing.account = String(payload.account || "").trim().toLowerCase();
    }
    existing.updatedAt = nowMs;
    return { state, poolId: existing.id };
  }

  const name = String(payload?.name || "").trim().slice(0, 48);
  if (!name) throw new Error("请填写配额池名称");
  const id = rawId || `custom_${nowMs}_${Math.random().toString(36).slice(2, 5)}`;
  if (state.pools.some((p) => p.id === id)) throw new Error("配额池 ID 已存在");
  state.pools.push({
    id,
    name,
    unit: String(payload?.unit || "次").trim().slice(0, 16) || "次",
    builtin: false,
    syncSource: "",
    account: String(payload?.account || "").trim().toLowerCase(),
    balance:
      payload?.balance === null || payload?.balance === "" || payload?.balance === undefined
        ? null
        : roundNum(Number(payload.balance) || 0, 2),
    dailyLimit: Math.max(0, Number(payload?.dailyLimit) || 0),
    monthlyLimit: Math.max(0, Number(payload?.monthlyLimit) || 0),
    lastSyncedAt: null,
    meta: {},
    updatedAt: nowMs,
  });
  return { state, poolId: id };
}

export function deletePool(rawState, poolId) {
  const state = normalizeQuotaState(rawState);
  const target = state.pools.find((p) => p.id === poolId);
  if (!target) throw new Error("未找到该配额池");
  if (target.builtin) throw new Error("内置 Google 同步池不可删除");
  state.pools = state.pools.filter((p) => p.id !== target.id);
  state.events = state.events.filter((ev) => ev.poolId !== target.id);
  return state;
}

export function deleteEvent(rawState, eventId, revertBalance = true) {
  const state = normalizeQuotaState(rawState);
  const ev = state.events.find((item) => item.id === eventId);
  if (!ev) throw new Error("未找到该流水记录");
  const pool = state.pools.find((p) => p.id === ev.poolId);
  if (pool && pool.balance !== null && pool.balance !== undefined && revertBalance) {
    if (ev.kind === "usage") pool.balance = roundNum(Number(pool.balance) + Number(ev.amount || 0), 2);
    else if (ev.kind === "topup") pool.balance = roundNum(Number(pool.balance) - Number(ev.amount || 0), 2);
  }
  state.events = state.events.filter((item) => item.id !== ev.id);
  return state;
}

export function updateSettings(rawState, patch) {
  const state = normalizeQuotaState(rawState);
  if (patch?.autoSyncIntervalMinutes !== undefined) {
    state.settings.autoSyncIntervalMinutes = Math.max(0, Number(patch.autoSyncIntervalMinutes) || 0);
  }
  if (patch?.notifyOnColabBilling !== undefined) {
    state.settings.notifyOnColabBilling = Boolean(patch.notifyOnColabBilling);
  }
  if (patch?.notifyOnBudgetOverrun !== undefined) {
    state.settings.notifyOnBudgetOverrun = Boolean(patch.notifyOnBudgetOverrun);
  }
  if (patch?.colabNotebookUrl !== undefined) {
    state.settings.colabNotebookUrl = String(patch.colabNotebookUrl || "").trim();
  }
  if (patch?.comfyUrl !== undefined) {
    state.settings.comfyUrl = String(patch.comfyUrl || "").trim();
  }
  if (patch?.flowProjectUrl !== undefined) {
    state.settings.flowProjectUrl = String(patch.flowProjectUrl || "").trim();
  }
  if (patch?.autoStopColabWhenIdle !== undefined) {
    state.settings.autoStopColabWhenIdle = Boolean(patch.autoStopColabWhenIdle);
  }
  if (patch?.gpuProfile !== undefined) {
    const profile = String(patch.gpuProfile || "L4").trim() || "L4";
    state.settings.gpuProfile = profile;
    if (patch?.gpuRatePerHour === undefined) {
      state.settings.gpuRatePerHour = profile === "A100" ? 11.8 : profile === "T4" ? 1.96 : 2.0;
    }
  }
  if (patch?.gpuRatePerHour !== undefined) {
    state.settings.gpuRatePerHour = Math.max(0.1, Number(patch.gpuRatePerHour) || 2.0);
  }
  return state;
}

export function recordTaskUsage(rawState, { poolId, amount, note, source = "task_auto", adjustBalance = true }, nowMs = Date.now()) {
  const state = normalizeQuotaState(rawState);
  const numericAmount = roundNum(Math.abs(Number(amount) || 0), 3);
  if (!numericAmount || numericAmount <= 0) return { state, event: null };
  const targetPoolId = String(poolId || "colab_cu").trim();
  if (!state.pools.some((p) => p.id === targetPoolId)) return { state, event: null };
  const event = appendEvent(state, {
    poolId: targetPoolId,
    kind: "usage",
    amount: numericAmount,
    source,
    note: String(note || "任务自动计费").trim(),
    ts: nowMs,
    adjustBalance,
  });
  return { state, event };
}

export function computeQuotaReport(rawState, nowMs = Date.now()) {
  const state = normalizeQuotaState(rawState);
  const nowParts = localDateParts(nowMs);
  const todayKey = nowParts.dateKey;
  const monthKey = nowParts.monthKey;

  const last7Keys = [];
  for (let offset = 6; offset >= 0; offset -= 1) {
    last7Keys.push(localDateParts(nowMs - offset * 86_400_000).dateKey);
  }
  const last7Set = new Set(last7Keys);

  const poolReports = state.pools.map((pool) => {
    const poolEvents = state.events.filter((ev) => ev?.poolId === pool.id);
    const dailyMap = new Map();
    const monthlyMap = new Map();

    const ensureDay = (dk) => {
      if (!dailyMap.has(dk)) dailyMap.set(dk, { dateKey: dk, used: 0, topup: 0, count: 0 });
      return dailyMap.get(dk);
    };
    const ensureMonth = (mk) => {
      if (!monthlyMap.has(mk)) monthlyMap.set(mk, { monthKey: mk, used: 0, topup: 0, count: 0, activeDays: new Set() });
      return monthlyMap.get(mk);
    };

    ensureDay(todayKey);
    ensureMonth(monthKey);

    let last7Used = 0;
    for (const ev of poolEvents) {
      const ts = Number(ev.ts) || nowMs;
      const parts = localDateParts(ts);
      const dk = ev.dateKey || parts.dateKey;
      const mk = ev.monthKey || parts.monthKey;
      const dayRow = ensureDay(dk);
      const monRow = ensureMonth(mk);
      const amt = Number(ev.amount) || 0;
      if (ev.kind === "usage") {
        dayRow.used += amt;
        monRow.used += amt;
        if (last7Set.has(dk)) last7Used += amt;
        if (amt > 0) monRow.activeDays.add(dk);
      } else if (ev.kind === "topup") {
        dayRow.topup += amt;
        monRow.topup += amt;
      }
      dayRow.count += 1;
      monRow.count += 1;
    }

    const dailyLimit = Math.max(0, Number(pool.dailyLimit) || 0);
    const monthlyLimit = Math.max(0, Number(pool.monthlyLimit) || 0);

    const todayUsed = roundNum(dailyMap.get(todayKey).used, 2);
    const todaySignedRemaining = dailyLimit > 0 ? roundNum(dailyLimit - todayUsed, 2) : null;
    const todayRemaining = todaySignedRemaining !== null ? Math.max(0, todaySignedRemaining) : null;
    const todayPct = dailyLimit > 0 ? Math.round((todayUsed / dailyLimit) * 100) : 0;

    const monthUsed = roundNum(monthlyMap.get(monthKey).used, 2);
    const monthSignedRemaining = monthlyLimit > 0 ? roundNum(monthlyLimit - monthUsed, 2) : null;
    const monthRemaining = monthSignedRemaining !== null ? Math.max(0, monthSignedRemaining) : null;
    const monthPct = monthlyLimit > 0 ? Math.round((monthUsed / monthlyLimit) * 100) : 0;

    const balance = pool.balance === null || pool.balance === undefined ? null : roundNum(pool.balance, 2);
    const avg7Daily = roundNum(last7Used / 7, 2);
    const avgMonthDaily = roundNum(monthUsed / Math.max(1, nowParts.day), 2);
    const burnRateDaily = avg7Daily > 0 ? avg7Daily : avgMonthDaily;
    const estimatedDaysLeft =
      balance !== null && burnRateDaily > 0 ? roundNum(Math.max(0, balance) / burnRateDaily, 1) : null;

    const dailyChart7 = last7Keys.map((dk) => {
      const row = dailyMap.get(dk);
      const used = roundNum(row?.used || 0, 2);
      return {
        dateKey: dk,
        shortLabel: dk.slice(5),
        used,
        limit: dailyLimit,
        remaining: dailyLimit > 0 ? roundNum(Math.max(0, dailyLimit - used), 2) : null,
      };
    });

    const dailyRows = [...dailyMap.values()]
      .sort((a, b) => b.dateKey.localeCompare(a.dateKey))
      .slice(0, 30)
      .map((row) => {
        const used = roundNum(row.used, 2);
        const signedRem = dailyLimit > 0 ? roundNum(dailyLimit - used, 2) : null;
        return {
          dateKey: row.dateKey,
          used,
          topup: roundNum(row.topup, 2),
          limit: dailyLimit,
          remaining: signedRem !== null ? Math.max(0, signedRem) : null,
          signedRemaining: signedRem,
          percentUsed: dailyLimit > 0 ? Math.round((used / dailyLimit) * 100) : 0,
          overBudget: signedRem !== null && signedRem < 0,
        };
      });

    const monthlyRows = [...monthlyMap.values()]
      .sort((a, b) => b.monthKey.localeCompare(a.monthKey))
      .slice(0, 12)
      .map((row) => {
        const used = roundNum(row.used, 2);
        const signedRem = monthlyLimit > 0 ? roundNum(monthlyLimit - used, 2) : null;
        const activeDays = row.activeDays.size;
        return {
          monthKey: row.monthKey,
          used,
          topup: roundNum(row.topup, 2),
          limit: monthlyLimit,
          remaining: signedRem !== null ? Math.max(0, signedRem) : null,
          signedRemaining: signedRem,
          percentUsed: monthlyLimit > 0 ? Math.round((used / monthlyLimit) * 100) : 0,
          overBudget: signedRem !== null && signedRem < 0,
          activeDays,
          avgPerActiveDay: activeDays > 0 ? roundNum(used / activeDays, 2) : 0,
        };
      });

    const recentEvents = poolEvents
      .slice()
      .sort((a, b) => (Number(b.ts) || 0) - (Number(a.ts) || 0))
      .slice(0, 50);

    return {
      pool,
      today: {
        dateKey: todayKey,
        used: todayUsed,
        topup: roundNum(dailyMap.get(todayKey).topup, 2),
        limit: dailyLimit,
        remaining: todayRemaining,
        signedRemaining: todaySignedRemaining,
        percentUsed: todayPct,
        overBudget: todaySignedRemaining !== null && todaySignedRemaining < 0,
      },
      month: {
        monthKey,
        used: monthUsed,
        topup: roundNum(monthlyMap.get(monthKey).topup, 2),
        limit: monthlyLimit,
        remaining: monthRemaining,
        signedRemaining: monthSignedRemaining,
        percentUsed: monthPct,
        overBudget: monthSignedRemaining !== null && monthSignedRemaining < 0,
        daysElapsed: nowParts.day,
        daysRemaining: Math.max(0, nowParts.daysInMonth - nowParts.day),
        avgDailyUsed: avgMonthDaily,
      },
      account: {
        balance,
        avg7Daily,
        estimatedDaysLeft,
      },
      dailyChart7,
      dailyRows,
      monthlyRows,
      recentEvents,
    };
  });

  const accounts = [...new Set(state.pools.map((p) => String(p.account || "").trim()).filter(Boolean))];
  const overBudgetPools = poolReports
    .filter((p) => p.today.overBudget || p.month.overBudget)
    .map((p) => ({
      poolId: p.pool.id,
      name: p.pool.name,
      unit: p.pool.unit,
      todayOver: p.today.overBudget,
      monthOver: p.month.overBudget,
    }));

  return {
    todayKey,
    monthKey,
    accounts,
    settings: state.settings,
    lastSyncAt: state.lastSyncAt,
    lastSyncResults: state.lastSyncResults,
    activeSessionWarning: state.activeSessionWarning,
    overBudgetPools,
    pools: poolReports,
  };
}

function escapeCsv(val) {
  const s = String(val ?? "");
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function buildQuotaCsv(poolReport, period = "daily") {
  const unit = poolReport.pool.unit || "";
  const lines = [];
  if (period === "monthly") {
    lines.push(["月份", `已消耗(${unit})`, `月配额(${unit})`, `月剩余(${unit})`, "使用率(%)", "活跃天数", `日均消耗(${unit})`].join(","));
    for (const r of poolReport.monthlyRows) {
      lines.push([r.monthKey, r.used, r.limit || "", r.signedRemaining ?? "", r.percentUsed, r.activeDays, r.avgPerActiveDay].map(escapeCsv).join(","));
    }
  } else if (period === "events") {
    lines.push(["时间", "日期", "类型", `数量(${unit})`, "来源", "备注"].join(","));
    for (const ev of poolReport.recentEvents) {
      lines.push([new Date(ev.ts).toISOString(), ev.dateKey, ev.kind, ev.amount, ev.source || "", ev.note || ""].map(escapeCsv).join(","));
    }
  } else {
    lines.push(["日期", `已消耗(${unit})`, `日配额(${unit})`, `日剩余(${unit})`, "使用率(%)"].join(","));
    for (const r of poolReport.dailyRows) {
      lines.push([r.dateKey, r.used, r.limit || "", r.signedRemaining ?? "", r.percentUsed].map(escapeCsv).join(","));
    }
  }
  return `\uFEFF${lines.join("\n")}\n`;
}

/**
 * Arithmetically consistent snapshot for standalone browser preview outside chrome-extension://.
 * Reflects realistic Google AI Ultra magnitudes so every KPI, chart bar, and ledger row reconciles exactly.
 */
export function buildDemoQuotaState(nowMs = Date.now()) {
  let state = defaultQuotaState(nowMs);
  state.settings.autoSyncIntervalMinutes = 120;
  const email = "demo.ultra@gmail.com";

  // Seed historical days chronologically so every total reconciles from its events.
  const day = 86_400_000;
  const colabDaily = [
    [6, 4.2, "EP01 第一幕 FastH3 镜头渲染（L4 · 2.1h）"],
    [5, 6.8, "角色三视图与场景资产批跑（L4 · 3.4h）"],
    [4, 2.4, "FastH3 OmniRef 灯光复测（L4 · 1.2h）"],
    [3, 9.6, "EP01 第二幕大场面连跑 14 镜（L4 · 4.8h）"],
    [2, 5.1, "口型与运动幅度精调（L4 · 2.5h）"],
    [1, 3.09, "账号自动对账：3473 → 3469.91 CU"],
    [0, 1.8, "今日 FastH3 验收补镜（L4 · 54 分钟）"],
  ];
  const flowDaily = [
    [5, 220, "Google Flow Veo 镜头预览 × 4"],
    [3, 380, "Google Flow 高清定场镜头 × 6"],
    [1, 275, "账号自动对账：24,400 → 24,125 积分"],
    [0, 16, "账号自动对账：24,125 → 24,109 积分"],
  ];

  // Populate pools with live-accurate values
  const byId = Object.fromEntries(state.pools.map((p) => [p.id, p]));
  byId.colab_cu.account = email;
  byId.colab_cu.balance = 3469.91;
  byId.colab_cu.lastSyncedAt = nowMs - 120_000;
  byId.colab_cu.meta = { plan: "Colab Pro+", burnRatePerHour: 0, activeSessions: 0 };

  byId.google_flow.account = email;
  byId.google_flow.balance = 24109;
  byId.google_flow.lastSyncedAt = nowMs - 120_000;
  byId.google_flow.meta = { resetAt: "Dec 30 at 7:17 PM" };

  byId.google_drive.account = email;
  byId.google_drive.balance = 30654.43;
  byId.google_drive.lastSyncedAt = nowMs - 120_000;
  byId.google_drive.meta = { usedGb: 65.57, totalGb: 30720 };

  byId.aistudio_billing.account = email;
  byId.aistudio_billing.balance = 100;
  byId.aistudio_billing.lastSyncedAt = nowMs - 120_000;
  byId.aistudio_billing.meta = { tierCapUsd: 250, billingAccountId: "01DEMO-A1B2C3-987654" };

  if (byId.flow_free_images) {
    byId.flow_free_images.account = email;
    byId.flow_free_images.lastSyncedAt = nowMs - 120_000;
    byId.flow_free_images.meta = { zeroCredit: true, model: "Nano Banana 3", resetCycle: "daily", breakdown: "1K 600 + 2K 300" };
    const freeImgDaily = [
      [4, 24, "Flow 免费生图：角色三视图底图 × 24（0 积分）"],
      [2, 18, "Flow 免费生图：云锚城场景氛围图 × 18（0 积分）"],
      [1, 16, "Flow 免费生图：服装与道具概念图 × 16（0 积分）"],
      [0, 12, "今日 Flow 免费生图：分镜关键帧 × 12（0 积分）"],
    ];
    for (const [daysAgo, amt, note] of freeImgDaily) {
      appendEvent(state, {
        poolId: "flow_free_images",
        kind: "usage",
        amount: amt,
        source: "task_auto",
        note,
        ts: nowMs - daysAgo * day - 1_200_000,
        adjustBalance: false,
      });
    }
  }

  for (const [daysAgo, amt, note] of colabDaily) {
    appendEvent(state, {
      poolId: "colab_cu",
      kind: "usage",
      amount: amt,
      source: daysAgo <= 1 ? "account_sync" : "manual",
      note,
      ts: nowMs - daysAgo * day - 1_800_000,
      adjustBalance: false,
    });
  }
  for (const [daysAgo, amt, note] of flowDaily) {
    appendEvent(state, {
      poolId: "google_flow",
      kind: "usage",
      amount: amt,
      source: "account_sync",
      note,
      ts: nowMs - daysAgo * day - 900_000,
      adjustBalance: false,
    });
  }
  // Previous month record so monthly table shows multi-month comparison
  appendEvent(state, {
    poolId: "colab_cu",
    kind: "usage",
    amount: 18.5,
    source: "account_sync",
    note: "上月短剧试片渲染对账（L4 · 9.2h）",
    ts: nowMs - 14 * day,
    adjustBalance: false,
  });

  state.lastSyncAt = nowMs - 120_000;
  state.lastSyncResults = [
    { ok: true, sourceId: "quota_colab", poolId: "colab_cu", account: email, balance: 3469.91, unit: "CU" },
    { ok: true, sourceId: "quota_flow", poolId: "google_flow", account: email, balance: 24109, unit: "积分" },
    { ok: true, sourceId: "quota_drive", poolId: "google_drive", account: email, balance: 30654.43, unit: "GB" },
    { ok: true, sourceId: "quota_aistudio", poolId: "aistudio_billing", account: email, balance: 100, unit: "USD" },
  ];
  return state;
}
