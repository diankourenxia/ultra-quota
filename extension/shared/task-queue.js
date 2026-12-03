/**
 * UltraQuota — Pure dual-lane task queue state machine (Colab ComfyUI FastH3 + Google Flow).
 * Tracks execution lifecycle, outputs, and automatic quota consumption attribution.
 */
import { localDateParts, roundNum } from "./quota-ledger.js";

export const ACTIVE_JOB_STATUSES = new Set(["queued", "uploading", "running"]);

export function defaultTaskState() {
  return {
    schemaVersion: 1,
    colab: {
      isConnected: false,
      comfyUrl: "",
      statusText: "未连接（已停表）",
      sessionStartedAt: null,
      sessionStartBalance: null,
      updatedAt: null,
    },
    jobs: [],
  };
}

export function normalizeTaskState(raw) {
  const base = defaultTaskState();
  if (!raw || typeof raw !== "object") return base;
  const colab = raw.colab && typeof raw.colab === "object" ? raw.colab : {};
  const jobs = Array.isArray(raw.jobs)
    ? raw.jobs
        .filter((j) => j && typeof j === "object" && j.id)
        .slice(0, 120)
        .map((j) => ({
          id: String(j.id),
          runner: j.runner === "google_flow" ? "google_flow" : "comfy_h3",
          mode: String(j.mode || (j.runner === "google_flow" ? "flow_video" : "omniref")),
          label: String(j.label || "").slice(0, 64),
          prompt: String(j.prompt || ""),
          aspectRatio: String(j.aspectRatio || "9:16 (Vertical)"),
          megapixels: Number(j.megapixels) || 0.4,
          durationSeconds: Number(j.durationSeconds) || 5,
          batchCount: Math.max(1, Math.min(4, Number(j.batchCount) || 1)),
          seed: j.seed !== undefined && j.seed !== null && j.seed !== "" ? Number(j.seed) : null,
          refIds: Array.isArray(j.refIds) ? j.refIds.map(String) : [],
          refNames: Array.isArray(j.refNames) ? j.refNames.map(String) : [],
          uploadedNames: Array.isArray(j.uploadedNames) ? j.uploadedNames.map(String) : [],
          comfyUrl: String(j.comfyUrl || ""),
          projectUrl: String(j.projectUrl || ""),
          flowTabId: Number.isFinite(Number(j.flowTabId)) ? Number(j.flowTabId) : null,
          flowBaselineSrcs: Array.isArray(j.flowBaselineSrcs) ? j.flowBaselineSrcs.map(String) : [],
          flowSettingsText: String(j.flowSettingsText || ""),
          beforeBalance: j.beforeBalance === null || j.beforeBalance === undefined ? null : Number(j.beforeBalance),
          status: ["queued", "uploading", "running", "completed", "error", "canceled"].includes(j.status)
            ? j.status
            : "queued",
          statusText: String(j.statusText || ""),
          promptId: String(j.promptId || ""),
          pollFailures: Number(j.pollFailures) || 0,
          createdAt: Number(j.createdAt) || Date.now(),
          updatedAt: Number(j.updatedAt) || Date.now(),
          startedAt: j.startedAt ? Number(j.startedAt) : null,
          completedAt: j.completedAt ? Number(j.completedAt) : null,
          elapsedSec: Number(j.elapsedSec) || 0,
          error: String(j.error || ""),
          outputs: Array.isArray(j.outputs) ? j.outputs : [],
          usageRecorded: j.usageRecorded && typeof j.usageRecorded === "object" ? { ...j.usageRecorded } : null,
        }))
    : [];

  return {
    schemaVersion: 1,
    colab: {
      isConnected: Boolean(colab.isConnected),
      comfyUrl: String(colab.comfyUrl || ""),
      statusText: String(colab.statusText || "未连接（已停表）"),
      sessionStartedAt: colab.sessionStartedAt ? Number(colab.sessionStartedAt) : null,
      sessionStartBalance:
        colab.sessionStartBalance === null || colab.sessionStartBalance === undefined
          ? null
          : Number(colab.sessionStartBalance),
      updatedAt: colab.updatedAt ? Number(colab.updatedAt) : null,
    },
    jobs,
  };
}

export function enqueueJob(rawState, payload, nowMs = Date.now()) {
  const state = normalizeTaskState(rawState);
  const runner = payload?.runner === "google_flow" ? "google_flow" : "comfy_h3";
  const prompt = String(payload?.prompt || "").trim();
  if (!prompt) throw new Error("请填写生成提示词");

  const mode =
    runner === "google_flow"
      ? payload?.mode === "flow_image"
        ? "flow_image"
        : "flow_video"
      : payload?.mode === "fl2va"
        ? "fl2va"
        : "omniref";
  const refIds = Array.isArray(payload?.refIds) ? payload.refIds.map(String) : [];
  const refNames = Array.isArray(payload?.refNames) ? payload.refNames.map(String) : [];
  if (runner === "comfy_h3" && mode === "omniref" && refIds.length === 0) {
    throw new Error("FastH3 OmniRef 至少需要上传 1 张参考图");
  }

  const label =
    String(payload?.label || "").trim().slice(0, 64) ||
    prompt.replace(/\s+/g, " ").slice(0, 36);
  const comfyUrl = String(payload?.comfyUrl || state.colab.comfyUrl || "").trim();
  const projectUrl = String(payload?.projectUrl || "").trim();

  const job = {
    id: `uqjob_${nowMs}_${Math.random().toString(36).slice(2, 6)}`,
    runner,
    mode,
    label,
    prompt,
    aspectRatio: String(payload?.aspectRatio || "9:16 (Vertical)"),
    megapixels: Number(payload?.megapixels) || 0.4,
    durationSeconds: Number(payload?.durationSeconds) || 5,
    batchCount: Math.max(1, Math.min(4, Number(payload?.batchCount) || 1)),
    seed: payload?.seed !== undefined && payload?.seed !== "" && payload?.seed !== null ? Number(payload.seed) : null,
    refIds,
    refNames,
    uploadedNames: [],
    comfyUrl,
    projectUrl,
    flowTabId: null,
    flowBaselineSrcs: [],
    flowSettingsText: "",
    beforeBalance: null,
    status: "queued",
    statusText:
      runner === "google_flow"
        ? "已加入 Flow 队列，等待执行"
        : comfyUrl
          ? "已加入 ComfyUI 队列，等待执行"
          : "已排队，等待启动 Colab 或填入隧道地址",
    promptId: "",
    pollFailures: 0,
    createdAt: nowMs,
    updatedAt: nowMs,
    startedAt: null,
    completedAt: null,
    elapsedSec: 0,
    error: "",
    outputs: [],
    usageRecorded: null,
  };

  state.jobs.unshift(job);
  if (state.jobs.length > 120) state.jobs = state.jobs.slice(0, 120);
  return { state, job };
}

export function cancelJob(rawState, jobId, nowMs = Date.now()) {
  const state = normalizeTaskState(rawState);
  const job = state.jobs.find((j) => j.id === jobId);
  if (!job) throw new Error("未找到该任务");
  job.status = "canceled";
  job.statusText = "已取消";
  job.error = "";
  job.completedAt = nowMs;
  job.updatedAt = nowMs;
  return { state, job };
}

export function retryJob(rawState, jobId, nowMs = Date.now()) {
  const state = normalizeTaskState(rawState);
  const target = state.jobs.find((j) => j.id === jobId);
  if (!target) throw new Error("未找到该任务");
  target.status = "queued";
  target.statusText = target.runner === "google_flow" ? "已重新加入 Flow 队列" : "已重新加入 ComfyUI 队列";
  target.promptId = "";
  target.flowTabId = null;
  target.flowBaselineSrcs = [];
  target.pollFailures = 0;
  target.error = "";
  target.outputs = [];
  target.usageRecorded = null;
  target.startedAt = null;
  target.completedAt = null;
  target.elapsedSec = 0;
  target.updatedAt = nowMs;
  if (target.runner === "comfy_h3" && state.colab.comfyUrl) {
    target.comfyUrl = state.colab.comfyUrl;
  }
  return { state, job: target };
}

export function deleteJob(rawState, jobId) {
  const state = normalizeTaskState(rawState);
  const removed = state.jobs.find((j) => j.id === jobId) || null;
  state.jobs = state.jobs.filter((j) => j.id !== jobId);
  return { state, removed };
}

export function clearFinishedJobs(rawState) {
  const state = normalizeTaskState(rawState);
  const removed = state.jobs.filter((j) => !ACTIVE_JOB_STATUSES.has(j.status));
  state.jobs = state.jobs.filter((j) => ACTIVE_JOB_STATUSES.has(j.status));
  return { state, removed };
}

export function summarizeJobs(rawState, nowMs = Date.now()) {
  const state = normalizeTaskState(rawState);
  const todayKey = localDateParts(nowMs).dateKey;
  let queued = 0;
  let running = 0;
  let completed = 0;
  let error = 0;
  let canceled = 0;
  let todayCompleted = 0;
  let totalCu = 0;
  let totalFlowCredits = 0;
  let totalFreeImages = 0;

  for (const job of state.jobs) {
    if (job.status === "queued") queued += 1;
    else if (job.status === "uploading" || job.status === "running") running += 1;
    else if (job.status === "completed") {
      completed += 1;
      if (job.completedAt && localDateParts(job.completedAt).dateKey === todayKey) {
        todayCompleted += 1;
      }
    } else if (job.status === "error") error += 1;
    else if (job.status === "canceled") canceled += 1;

    if (job.usageRecorded?.amount > 0) {
      if (job.usageRecorded.unit === "CU") totalCu += Number(job.usageRecorded.amount) || 0;
      else if (job.usageRecorded.unit === "积分") totalFlowCredits += Number(job.usageRecorded.amount) || 0;
      else if (job.usageRecorded.unit === "张") totalFreeImages += Number(job.usageRecorded.amount) || 0;
    }
  }

  return {
    total: state.jobs.length,
    queued,
    running,
    completed,
    error,
    canceled,
    todayCompleted,
    totalCuRecorded: roundNum(totalCu, 2),
    totalFlowCreditsRecorded: roundNum(totalFlowCredits, 2),
    totalFreeImagesRecorded: Math.round(totalFreeImages),
  };
}

export function buildDemoTaskState(nowMs = Date.now()) {
  const state = defaultTaskState();
  state.colab = {
    isConnected: false,
    comfyUrl: "",
    statusText: "已断开运行时（0 会话 · 已停表）",
    sessionStartedAt: null,
    sessionStartBalance: null,
    updatedAt: nowMs - 180_000,
  };
  state.jobs = [
    {
      id: "demo_flow_img_1",
      runner: "google_flow",
      mode: "flow_image",
      label: "主角三视图概念底图 · Nano Banana 2.1",
      prompt: "Character turnaround sheet (front, side, back) in soft studio lighting, clean neutral backdrop, consistent outfit and proportions.",
      aspectRatio: "16:9",
      megapixels: 0.4,
      durationSeconds: 0,
      batchCount: 4,
      seed: null,
      refIds: [],
      refNames: [],
      uploadedNames: [],
      comfyUrl: "",
      projectUrl: "https://flow.google.com/",
      flowTabId: null,
      flowBaselineSrcs: [],
      flowSettingsText: "Image · Nano Banana 2.1 · x4",
      beforeBalance: 24109,
      status: "completed",
      statusText: "免费生图完成 · 0 积分（计入今日免费图 4 张，耗时 9 秒）",
      promptId: "",
      pollFailures: 0,
      createdAt: nowMs - 900_000,
      updatedAt: nowMs - 891_000,
      startedAt: nowMs - 900_000,
      completedAt: nowMs - 891_000,
      elapsedSec: 9,
      error: "",
      outputs: [],
      usageRecorded: { poolId: "flow_free_images", amount: 4, unit: "张", method: "free_count" },
    },
    {
      id: "demo_flow_1",
      runner: "google_flow",
      mode: "flow_video",
      label: "雨夜玻璃茶室特写 · Veo 8s",
      prompt: "Warm amber tea pouring slowly into a celadon teacup by a rain-streaked glass window, macro cinema lens, shallow depth of field.",
      aspectRatio: "16:9",
      megapixels: 0.4,
      durationSeconds: 8,
      seed: null,
      refIds: [],
      refNames: [],
      uploadedNames: [],
      comfyUrl: "",
      projectUrl: "https://flow.google.com/",
      flowTabId: null,
      flowBaselineSrcs: [],
      flowSettingsText: "Video · 720p · 8s",
      beforeBalance: 24129,
      status: "completed",
      statusText: "生成完成 · 已自动核减 20 积分（耗时 46 秒）",
      promptId: "",
      pollFailures: 0,
      createdAt: nowMs - 1_800_000,
      updatedAt: nowMs - 1_754_000,
      startedAt: nowMs - 1_800_000,
      completedAt: nowMs - 1_754_000,
      elapsedSec: 46,
      error: "",
      outputs: [],
      usageRecorded: { poolId: "google_flow", amount: 20, unit: "积分", method: "delta" },
    },
    {
      id: "demo_h3_1",
      runner: "comfy_h3",
      mode: "omniref",
      label: "角色 + 场景双参考 · FastH3 5s",
      prompt: "Medium cinematic tracking shot: <Subject 1> turns toward the camera inside <Subject 2>, warm rim light, 24fps.",
      aspectRatio: "9:16 (Vertical)",
      megapixels: 0.4,
      durationSeconds: 5,
      seed: 1084927112,
      refIds: [],
      refNames: ["hero_front.png", "workshop_scene.png"],
      uploadedNames: ["hero_front.png", "workshop_scene.png"],
      comfyUrl: "",
      projectUrl: "",
      flowTabId: null,
      flowBaselineSrcs: [],
      flowSettingsText: "",
      beforeBalance: 3470.05,
      status: "completed",
      statusText: "ComfyUI 出片完成 · 自动估算 0.14 CU（耗时 126 秒）",
      promptId: "demo-prompt-01",
      pollFailures: 0,
      createdAt: nowMs - 5_400_000,
      updatedAt: nowMs - 5_274_000,
      startedAt: nowMs - 5_400_000,
      completedAt: nowMs - 5_274_000,
      elapsedSec: 126,
      error: "",
      outputs: [],
      usageRecorded: { poolId: "colab_cu", amount: 0.14, unit: "CU", method: "estimate" },
    },
  ];
  return state;
}
