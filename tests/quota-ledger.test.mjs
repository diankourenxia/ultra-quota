import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  QUOTA_SOURCES,
  defaultQuotaState,
  normalizeQuotaState,
  applyQuotaProbe,
  recordManualEvent,
  recordTaskUsage,
  upsertPool,
  deletePool,
  deleteEvent,
  updateSettings,
  computeQuotaReport,
  buildQuotaCsv,
  buildDemoQuotaState,
} from "../extension/shared/quota-ledger.js";
import {
  snapFrameLength,
  normalizeComfyUrl,
  optionalOriginPatternForComfyUrl,
  buildOmniRefWorkflow,
  buildFl2vaWorkflow,
} from "../extension/shared/comfy-workflow.js";
import {
  defaultTaskState,
  enqueueJob,
  cancelJob,
  retryJob,
  deleteJob,
  clearFinishedJobs,
  summarizeJobs,
  buildDemoTaskState,
} from "../extension/shared/task-queue.js";
import { putRefBlob, getRefBlob, deleteRefBlobs } from "../extension/shared/ref-store.js";
import { parseResetDaysLeft, computeQuotaAdvice } from "../extension/shared/quota-advisor.js";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const extDir = path.join(rootDir, "extension");

async function walkJs(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walkJs(full)));
    else if (entry.name.endsWith(".js")) out.push(full);
  }
  return out;
}

test("manifest enforces minimal privacy permissions and extension scripts are MV3-safe", async () => {
  const manifest = JSON.parse(await readFile(path.join(extDir, "manifest.json"), "utf8"));
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.permissions.includes("cookies"), false, "must never request cookies permission");
  assert.equal(manifest.permissions.includes("debugger"), false, "must never request debugger permission");
  assert.equal(manifest.host_permissions.includes("<all_urls>"), false, "must never request <all_urls>");
  assert.deepEqual(manifest.host_permissions, [
    "https://colab.research.google.com/*",
    "https://flow.google.com/*",
    "https://drive.google.com/*",
    "https://aistudio.google.com/*",
    "https://console.cloud.google.com/*",
  ]);
  assert.deepEqual(manifest.optional_host_permissions, [
    "https://*.trycloudflare.com/*",
    "https://*.ngrok-free.app/*",
    "http://127.0.0.1/*",
    "http://localhost/*",
  ]);
  assert.equal(manifest.optional_host_permissions.includes("<all_urls>"), false);
  assert.equal(manifest.optional_host_permissions.includes("https://*/*"), false);
  assert.deepEqual(
    (manifest.content_scripts || []).map((c) => ({ matches: c.matches, js: c.js })),
    [{ matches: ["https://flow.google.com/*"], js: ["content/flow-tracker.js"] }],
  );

  const jsFiles = await walkJs(extDir);
  assert.ok(jsFiles.length >= 5);
  for (const file of jsFiles) {
    const check = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
    assert.equal(check.status, 0, `${file}\n${check.stderr}`);
    const src = await readFile(file, "utf8");
    assert.equal(/\beval\s*\(/.test(src), false, `${file} must never call eval()`);
    assert.equal(/\bnew\s+Function\b/.test(src), false, `${file} must never call new Function()`);
    assert.equal(/chrome\.debugger/.test(src), false, `${file} must never touch chrome.debugger`);
    assert.equal(/chrome\.cookies/.test(src), false, `${file} must never touch chrome.cookies`);
    // Ensure any fetch() calls stay strictly on local loopback (never external telemetry/backend)
    const fetchUrls = [...src.matchAll(/fetch\(\s*["'`](https?:\/\/[^"'`]+)/g)].map((m) => m[1]);
    for (const u of fetchUrls) {
      assert.match(u, /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//, `${file} must not fetch external URL: ${u}`);
    }
  }
});

test("active account probe sync reconciles deltas, isolates multiple Google accounts, and flags Colab billing", () => {
  const t0 = new Date("2026-12-03T09:00:00+08:00").getTime();
  let state = defaultQuotaState(t0);

  // First sync establishes true baseline with 0 usage invented
  ({ state } = applyQuotaProbe(state, "quota_colab", {
    accountEmail: "demo.ultra@gmail.com",
    balance: 3469.91,
    burnRatePerHour: 0,
    activeSessions: 0,
    plan: "Colab Pro+",
  }, t0));
  ({ state } = applyQuotaProbe(state, "quota_flow", {
    accountEmail: "demo.ultra@gmail.com",
    balance: 24109,
    resetAt: "Dec 30 at 7:17 PM",
  }, t0));
  ({ state } = applyQuotaProbe(state, "quota_drive", {
    accountEmail: "demo.ultra@gmail.com",
    usedGb: 65.57,
    totalGb: 30720,
    balance: 30654.43,
  }, t0));
  ({ state } = applyQuotaProbe(state, "quota_aistudio", {
    accountEmail: "demo.ultra@gmail.com",
    balance: 100,
    tierCapUsd: 250,
    billingAccountId: "01DEMO-A1B2C3-987654",
  }, t0));

  let report = computeQuotaReport(state, t0);
  assert.deepEqual(report.accounts, ["demo.ultra@gmail.com"]);
  assert.equal(report.activeSessionWarning, "");
  assert.equal(report.pools.find((p) => p.pool.id === "colab_cu").today.used, 0);
  assert.equal(report.pools.find((p) => p.pool.id === "colab_cu").account.balance, 3469.91);

  // Second sync: Colab drops 5.5 CU with 1 active GPU session; Flow resets up by 891 credits
  const t1 = t0 + 3_600_000;
  ({ state } = applyQuotaProbe(state, "quota_colab", {
    accountEmail: "demo.ultra@gmail.com",
    balance: 3464.41,
    burnRatePerHour: 2.0,
    activeSessions: 1,
    plan: "Colab Pro+",
  }, t1));
  ({ state } = applyQuotaProbe(state, "quota_flow", {
    accountEmail: "demo.ultra@gmail.com",
    balance: 25000,
    resetAt: "Jan 30 at 7:17 PM",
  }, t1));

  report = computeQuotaReport(state, t1);
  const cu = report.pools.find((p) => p.pool.id === "colab_cu");
  assert.equal(cu.account.balance, 3464.41);
  assert.equal(cu.today.used, 5.5);
  assert.equal(cu.month.used, 5.5);
  assert.match(report.activeSessionWarning, /1 个有效会话/);

  const flow = report.pools.find((p) => p.pool.id === "google_flow");
  assert.equal(flow.account.balance, 25000);
  assert.equal(flow.today.topup, 891);

  // Third sync with another Google account creates segregated pool and clears warning
  const t2 = t1 + 60_000;
  ({ state } = applyQuotaProbe(state, "quota_colab", {
    accountEmail: "work@gmail.com",
    balance: 800,
    burnRatePerHour: 0,
    activeSessions: 0,
    plan: "Colab Pro",
  }, t2));

  report = computeQuotaReport(state, t2);
  assert.deepEqual(report.accounts, ["demo.ultra@gmail.com", "work@gmail.com"]);
  assert.equal(report.activeSessionWarning, "");
  assert.equal(report.pools.find((p) => p.pool.id === "colab_cu").account.balance, 3464.41);
  assert.equal(report.pools.find((p) => p.pool.id === "colab_cu::work@gmail.com").account.balance, 800);
});

test("custom pools, manual ledger events, deletion revert, settings, CSV export, and demo arithmetic reconcile", () => {
  const now = new Date("2026-12-03T10:00:00+08:00").getTime();
  let state = defaultQuotaState(now);
  const created = upsertPool(state, {
    id: "openrouter_usd",
    name: "OpenRouter API",
    unit: "USD",
    balance: 50,
    dailyLimit: 5,
    monthlyLimit: 50,
  }, now);
  state = created.state;

  state = recordManualEvent(state, { poolId: "openrouter_usd", kind: "usage", amount: 6.5, note: "测试调用" }, now);
  let report = computeQuotaReport(state, now);
  const orPool = report.pools.find((p) => p.pool.id === "openrouter_usd");
  assert.equal(orPool.account.balance, 43.5);
  assert.equal(orPool.today.overBudget, true);
  assert.equal(orPool.today.signedRemaining, -1.5);
  assert.equal(report.overBudgetPools.length, 1);

  // Deleting usage event reverts balance cleanly
  const evId = orPool.recentEvents[0].id;
  state = deleteEvent(state, evId, true);
  report = computeQuotaReport(state, now);
  assert.equal(report.pools.find((p) => p.pool.id === "openrouter_usd").account.balance, 50);

  // Settings & custom pool deletion
  state = updateSettings(state, { autoSyncIntervalMinutes: 120, notifyOnColabBilling: false });
  assert.equal(state.settings.autoSyncIntervalMinutes, 120);
  assert.equal(state.settings.notifyOnColabBilling, false);
  state = deletePool(state, "openrouter_usd");
  assert.equal(state.pools.some((p) => p.id === "openrouter_usd"), false);

  // Demo snapshot arithmetic check: daily bars sum to last7, CSV formats cleanly
  const demo = computeQuotaReport(buildDemoQuotaState(now), now);
  const demoCu = demo.pools.find((p) => p.pool.id === "colab_cu");
  const sum7 = Math.round(demoCu.dailyChart7.reduce((s, r) => s + r.used, 0) * 100) / 100;
  assert.equal(Math.round((sum7 / 7) * 100) / 100, demoCu.account.avg7Daily);
  const csv = buildQuotaCsv(demoCu, "daily");
  assert.match(csv, /^\uFEFF日期,已消耗\(CU\),日配额\(CU\),日剩余\(CU\),使用率\(%\)/);
  assert.equal(Object.keys(QUOTA_SOURCES).length, 4);
});

test("ComfyUI workflow builder, optional origin whitelist, dual-lane task queue, ref store, and auto usage ledger", async () => {
  assert.equal(snapFrameLength(5, 24), 124);
  assert.equal(normalizeComfyUrl("abc-123.trycloudflare.com/view?x=1"), "https://abc-123.trycloudflare.com");
  assert.equal(optionalOriginPatternForComfyUrl("https://foo.trycloudflare.com"), "https://*.trycloudflare.com/*");
  assert.equal(optionalOriginPatternForComfyUrl("http://127.0.0.1:8188"), "http://127.0.0.1/*");
  assert.equal(optionalOriginPatternForComfyUrl("http://localhost:8188"), "http://localhost/*");
  assert.throws(() => optionalOriginPatternForComfyUrl("https://evil.example.com"), /隐私边界/);

  const omni = buildOmniRefWorkflow({
    prompt: "test prompt",
    refImageNames: ["a.png", "b.png"],
    durationSeconds: 5,
    seed: 42,
  });
  assert.equal(omni.meta.seed, 42);
  assert.equal(omni.prompt["200"].inputs.image, "a.png");
  assert.equal(omni.prompt["201"].inputs.image, "b.png");
  assert.deepEqual(omni.prompt["136"].inputs["ref_images.ref_image_1"], ["201", 0]);

  const fl2va = buildFl2vaWorkflow({
    prompt: "transition",
    firstFrameName: "start.png",
    lastFrameName: "end.png",
    seed: 99,
  });
  assert.equal(fl2va.prompt["200"].inputs.image, "start.png");
  assert.equal(fl2va.prompt["201"].inputs.image, "end.png");

  // Ref blob store memory fallback roundtrip
  const savedRef = await putRefBlob(new Blob(["hello"], { type: "image/png" }), "hero.png");
  const loadedRef = await getRefBlob(savedRef.id);
  assert.equal(loadedRef.name, "hero.png");
  await deleteRefBlobs([savedRef.id]);
  assert.equal(await getRefBlob(savedRef.id), null);

  // Task queue lifecycle & automatic ledger reconciliation
  const now = new Date("2026-12-03T11:15:00+08:00").getTime();
  let tState = defaultTaskState();
  assert.throws(() => enqueueJob(tState, { runner: "comfy_h3", mode: "omniref", prompt: "no ref" }, now), /至少需要上传/);

  const e1 = enqueueJob(tState, {
    runner: "comfy_h3",
    mode: "omniref",
    label: "镜头01",
    prompt: "character walking",
    refIds: ["ref_1"],
    refNames: ["char.png"],
  }, now);
  tState = e1.state;
  const e2 = enqueueJob(tState, {
    runner: "google_flow",
    label: "茶室特写",
    prompt: "pouring tea",
  }, now + 1000);
  tState = e2.state;

  assert.equal(summarizeJobs(tState, now + 2000).queued, 2);
  tState = cancelJob(tState, e1.job.id, now + 3000).state;
  assert.equal(summarizeJobs(tState, now + 3000).canceled, 1);
  tState = retryJob(tState, e1.job.id, now + 4000).state;
  assert.equal(summarizeJobs(tState, now + 4000).queued, 2);
  tState = deleteJob(tState, e2.job.id).state;
  assert.equal(tState.jobs.length, 1);

  const demoTasks = buildDemoTaskState(now);
  const demoSummary = summarizeJobs(demoTasks, now);
  assert.equal(demoSummary.completed, 3);
  assert.equal(demoSummary.totalFreeImagesRecorded, 4);
  assert.equal(demoSummary.totalFlowCreditsRecorded, 20);
  assert.equal(demoSummary.totalCuRecorded, 0.14);
  assert.equal(clearFinishedJobs(demoTasks).state.jobs.length, 0);

  // recordTaskUsage rolls directly into daily & monthly quota ledger
  let qState = defaultQuotaState(now);
  qState = updateSettings(qState, { gpuProfile: "A100", autoStopColabWhenIdle: true });
  assert.equal(qState.settings.gpuRatePerHour, 11.8);
  assert.equal(qState.settings.autoStopColabWhenIdle, true);
  qState = recordTaskUsage(qState, {
    poolId: "colab_cu",
    amount: 0.45,
    note: "FastH3 自动计账",
    adjustBalance: false,
  }, now).state;
  const rep = computeQuotaReport(qState, now);
  const cu = rep.pools.find((p) => p.pool.id === "colab_cu");
  assert.equal(cu.today.used, 0.45);
  assert.equal(cu.month.used, 0.45);

  // Advisor recommendations: Flow reset math, Free daily images, Colab L4/A100 strategy, and urgent billing override
  assert.equal(parseResetDaysLeft("Dec 30 at 7:17 PM", now), 28);
  const demoRep = computeQuotaReport(buildDemoQuotaState(now), now);
  const freeImg = demoRep.pools.find((p) => p.pool.id === "flow_free_images");
  assert.equal(freeImg.today.used, 12);
  assert.equal(freeImg.today.signedRemaining, 888);
  const advice = computeQuotaAdvice(demoRep, buildDemoTaskState(now), now);
  assert.equal(advice.items.length, 3);
  assert.match(advice.items[0].title, /Flow 剩 24,109 积分/);
  assert.equal(advice.items[0].actionType, "open_studio_flow");
  assert.match(advice.items[1].title, /今日免费生图余 888 \/ 900 张（Nano Banana 3）/);
  assert.equal(advice.items[1].actionType, "open_studio_flow_image");
  assert.match(advice.items[2].title, /L4 约可跑 1,734h/);

  // Active Colab billing pushes stop-guard to #1 urgent recommendation
  let hotState = buildDemoQuotaState(now);
  hotState.pools.find((p) => p.id === "colab_cu").meta.activeSessions = 1;
  hotState.pools.find((p) => p.id === "colab_cu").meta.burnRatePerHour = 2.0;
  const hotAdvice = computeQuotaAdvice(computeQuotaReport(hotState, now), null, now);
  assert.equal(hotAdvice.items[0].severity, "danger");
  assert.equal(hotAdvice.items[0].actionType, "colab_stop");
});

test("passive Flow free image auto-tracking and grid media-ID reconciliation prevent double-counting and roll over daily", () => {
  const day1 = new Date("2026-12-03T11:00:00+08:00").getTime();
  let state = defaultQuotaState(day1);

  // 1. User manually clicks Start generation in Flow Image mode (x2)
  state = recordTaskUsage(
    state,
    {
      poolId: "flow_free_images",
      amount: 2,
      source: "flow_auto_track",
      adjustBalance: false,
      note: "Flow 网页自动监听：Nano Banana 2.1 x2",
    },
    day1,
  ).state;

  // 2. Subsequent Flow sync sees those exact 2 generated media IDs -> must NOT double-count!
  ({ state } = applyQuotaProbe(
    state,
    "quota_flow",
    {
      accountEmail: "demo.ultra@gmail.com",
      balance: 23981,
      resetAt: "Dec 30 at 7:17 PM",
      todayGeneratedImageIds: ["asb_img_01", "asb_img_02"],
    },
    day1 + 30_000,
  ));
  let rep = computeQuotaReport(state, day1 + 30_000);
  assert.equal(rep.pools.find((p) => p.pool.id === "flow_free_images").today.used, 2);

  // 3. Another Flow sync discovers 2 MORE unseen generated media IDs (total 4) -> backfills +2 only
  ({ state } = applyQuotaProbe(
    state,
    "quota_flow",
    {
      accountEmail: "demo.ultra@gmail.com",
      balance: 23981,
      todayGeneratedImageIds: ["asb_img_01", "asb_img_02", "asb_img_03", "asb_img_04"],
    },
    day1 + 90_000,
  ));
  rep = computeQuotaReport(state, day1 + 90_000);
  assert.equal(rep.pools.find((p) => p.pool.id === "flow_free_images").today.used, 4);
  assert.equal(rep.pools.find((p) => p.pool.id === "flow_free_images").today.signedRemaining, 896);

  // 4. Repeating the same probe with identical IDs adds 0
  ({ state } = applyQuotaProbe(
    state,
    "quota_flow",
    {
      accountEmail: "demo.ultra@gmail.com",
      balance: 23981,
      todayGeneratedImageIds: ["asb_img_03", "asb_img_04"],
    },
    day1 + 120_000,
  ));
  rep = computeQuotaReport(state, day1 + 120_000);
  assert.equal(rep.pools.find((p) => p.pool.id === "flow_free_images").today.used, 4);

  // 5. Next day rolls over cleanly: today.used resets and new media IDs count from 0
  const day2 = new Date("2026-12-04T09:00:00+08:00").getTime();
  ({ state } = applyQuotaProbe(
    state,
    "quota_flow",
    {
      accountEmail: "demo.ultra@gmail.com",
      balance: 23981,
      todayGeneratedImageIds: ["asb_day2_01"],
    },
    day2,
  ));
  rep = computeQuotaReport(state, day2);
  assert.equal(rep.pools.find((p) => p.pool.id === "flow_free_images").today.used, 1);
  assert.equal(rep.pools.find((p) => p.pool.id === "flow_free_images").month.used, 5);
});

test("live GCP Billing Credits sync tracks Vertex AI / AI Studio real USD spend and migrates legacy pool name", () => {
  const t0 = new Date("2026-12-03T10:00:00+08:00").getTime();
  let state = defaultQuotaState(t0);
  // Simulate legacy saved name
  state.pools.find((p) => p.id === "aistudio_billing").name = "AI Studio 赠金";

  ({ state } = applyQuotaProbe(
    state,
    "quota_aistudio",
    {
      accountEmail: "demo.ultra@gmail.com",
      billingAccountId: "01DEMO-A1B2C3-987654",
      tierCapUsd: 250,
      balance: 100.0,
      originalCreditsUsd: 100.0,
      creditsUsedUsd: 0,
      creditEndDate: "November 30, 2027",
      creditName: "Google Developer Program premium benefit",
      creditSource: "gcp_console",
    },
    t0,
  ));

  const t1 = t0 + 3_600_000;
  ({ state } = applyQuotaProbe(
    state,
    "quota_aistudio",
    {
      accountEmail: "demo.ultra@gmail.com",
      billingAccountId: "01DEMO-A1B2C3-987654",
      tierCapUsd: 250,
      balance: 99.59,
      originalCreditsUsd: 100.0,
      creditsUsedUsd: 0.41,
      creditEndDate: "November 30, 2027",
      creditName: "Google Developer Program premium benefit",
      creditSource: "gcp_console",
    },
    t1,
  ));

  const rep = computeQuotaReport(state, t1);
  const gcp = rep.pools.find((p) => p.pool.id === "aistudio_billing");
  assert.equal(gcp.pool.name, "Vertex / AI Studio 赠金");
  assert.equal(gcp.account.balance, 99.59);
  assert.equal(gcp.today.used, 0.41);
  assert.equal(gcp.month.used, 0.41);
  assert.equal(gcp.pool.meta.originalCreditsUsd, 100);
  assert.equal(gcp.pool.meta.creditEndDate, "November 30, 2027");
});

test("normalizeQuotaState auto-migrates legacy Flow Nano Banana 2.1 pool to Nano Banana 3", () => {
  const now = new Date("2026-12-09T14:00:00+08:00").getTime();
  const legacy = defaultQuotaState(now);
  const flowImg = legacy.pools.find((p) => p.id === "flow_free_images");
  flowImg.name = "Flow 每日免费生图";
  flowImg.dailyLimit = 1000;
  flowImg.monthlyLimit = 30000;
  flowImg.meta = { zeroCredit: true, model: "Nano Banana 2.1", resetCycle: "daily" };

  const migrated = normalizeQuotaState(legacy);
  const pool = migrated.pools.find((p) => p.id === "flow_free_images");
  assert.equal(pool.name, "Flow 免费生图 · NB3");
  assert.equal(pool.dailyLimit, 900);
  assert.equal(pool.monthlyLimit, 27000);
  assert.equal(pool.meta.model, "Nano Banana 3");
  assert.equal(pool.meta.breakdown, "1K 600 + 2K 300");
});
