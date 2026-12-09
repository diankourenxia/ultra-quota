/**
 * UltraQuota — Local deterministic quota & compute routing advisor.
 * Generates specific, numeric, actionable recommendations from live balances,
 * Flow reset cycles, Colab GPU burn rates, and budget status. Zero external APIs.
 */

const MONTH_INDEX = Object.freeze({
  jan: 0,
  feb: 1,
  mar: 2,
  apr: 3,
  may: 4,
  jun: 5,
  jul: 6,
  aug: 7,
  sep: 8,
  oct: 9,
  nov: 10,
  dec: 11,
});

function fmtNum(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return "0";
  const rounded = Number.isInteger(n) ? n : Math.round(n * 100) / 100;
  return rounded.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

export function parseResetDaysLeft(resetAt, nowMs = Date.now()) {
  const text = String(resetAt || "").trim();
  if (!text) return null;
  const now = new Date(nowMs);

  let month = null;
  let day = null;
  const en = text.match(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+(\d{1,2})\b/i);
  if (en) {
    month = MONTH_INDEX[en[1].slice(0, 3).toLowerCase()];
    day = Number(en[2]);
  } else {
    const cn = text.match(/(\d{1,2})\s*[月/-]\s*(\d{1,2})/);
    if (cn) {
      month = Number(cn[1]) - 1;
      day = Number(cn[2]);
    }
  }
  if (month === null || !Number.isFinite(day) || day < 1 || day > 31) return null;

  let target = new Date(now.getFullYear(), month, day, 23, 59, 59);
  if (target.getTime() < nowMs - 86_400_000) {
    target = new Date(now.getFullYear() + 1, month, day, 23, 59, 59);
  }
  const diffDays = Math.ceil((target.getTime() - nowMs) / 86_400_000);
  return Math.max(1, Math.min(365, diffDays));
}

export function computeQuotaAdvice(report, tasks = null, nowMs = Date.now()) {
  const pools = Array.isArray(report?.pools) ? report.pools : [];
  const colabPool = pools.find((p) => p.pool.syncSource === "quota_colab");
  const flowPool = pools.find((p) => p.pool.syncSource === "quota_flow");
  const freeImgPool = pools.find((p) => p.pool.id === "flow_free_images");
  const drivePool = pools.find((p) => p.pool.syncSource === "quota_drive");
  const aiStudioPool = pools.find((p) => p.pool.syncSource === "quota_aistudio");

  const items = [];

  // 1. Urgent Colab runaway billing guard
  const activeSessions = pools
    .filter((p) => p.pool.syncSource === "quota_colab")
    .reduce((sum, p) => sum + (Number(p.pool.meta?.activeSessions) || 0), 0);
  const burnRate = Number(colabPool?.pool?.meta?.burnRatePerHour) || Number(report?.settings?.gpuRatePerHour) || 2.0;
  const activeJobs = (tasks?.summary?.running || 0) + (tasks?.summary?.queued || 0);

  if (activeSessions > 0 || (tasks?.colab?.isConnected && activeJobs === 0)) {
    items.push({
      id: "colab_stop_guard",
      severity: "danger",
      tag: "立即止损",
      title:
        activeSessions > 0
          ? `Colab 有 ${activeSessions} 个会话计费中（约 ${fmtNum(burnRate)} CU/h）`
          : "Colab 隧道在线但任务队列已空",
      detail:
        activeJobs > 0
          ? "当前有队列任务运行中，建议勾选「队列清空后自动关机停表」，跑完自动止损。"
          : `空转 1 小时约消耗 ${fmtNum(burnRate)} CU，若不再出片请立即点击一键停表。`,
      actionLabel: "一键关机停表",
      actionType: "colab_stop",
    });
  }

  // 2. Google Flow expiring monthly credits recommendation
  const flowBal = flowPool?.account?.balance;
  if (flowBal !== null && flowBal !== undefined && flowBal > 0) {
    const resetAt = flowPool?.pool?.meta?.resetAt || "";
    const daysLeft = parseResetDaysLeft(resetAt, nowMs);
    const estShots = Math.floor(flowBal / 20);
    if (daysLeft) {
      const dailyBudget = Math.max(1, Math.round(flowBal / daysLeft));
      const todayUsed = Number(flowPool?.today?.used) || 0;
      const urgent = daysLeft <= 10 && flowBal >= 3000;
      items.push({
        id: "flow_expiring_priority",
        severity: urgent ? "warn" : "tip",
        tag: urgent ? "即将清零" : "优先消耗",
        title: `Flow 剩 ${fmtNum(flowBal)} 积分 · 距重置 ${daysLeft} 天，日均可花 ${fmtNum(dailyBudget)} 积分`,
        detail: `约可生成 ${fmtNum(estShots)} 条 Veo 视频（今日已用 ${fmtNum(todayUsed)} 积分），到期清零不结转；氛围/空镜建议优先走 Flow 队列。`,
        actionLabel: "去 Flow 排队",
        actionType: "open_studio_flow",
      });
    } else {
      items.push({
        id: "flow_available",
        severity: "tip",
        tag: "优先消耗",
        title: `Flow 仍有 ${fmtNum(flowBal)} 积分可用（约 ${fmtNum(estShots)} 条镜头）`,
        detail: "月度积分刷新前优先用来批量跑定场和转场视频，自动对账实扣积分。",
        actionLabel: "去 Flow 排队",
        actionType: "open_studio_flow",
      });
    }
  }

  // 2.5 Daily free image generation allowance (Flow 0-credit Nano Banana 3)
  if (freeImgPool && freeImgPool.today.limit > 0) {
    const imgRem = Math.max(0, Number(freeImgPool.today.signedRemaining ?? freeImgPool.today.limit));
    const imgLim = Number(freeImgPool.today.limit);
    const model = freeImgPool.pool.meta?.model || "Nano Banana 3";
    const over = freeImgPool.today.overBudget;
    items.push({
      id: "flow_free_images_daily",
      severity: over ? "warn" : "tip",
      tag: "0 积分免费图",
      title: `今日免费生图余 ${fmtNum(imgRem)} / ${fmtNum(imgLim)} 张（${model}）`,
      detail: "Nano Banana 3 原生 1K 600 张 + 2K 300 张/日均 0 积分（另享 8K 超分 50 次/日、Image Extract 拆层 120 次/日及 2.1 池 1,000 张/日）。",
      actionLabel: "去免费生图",
      actionType: "open_studio_flow_image",
    });
  }

  // 3. Colab CU GPU selection & runtime estimation
  const colabBal = colabPool?.account?.balance;
  if (colabBal !== null && colabBal !== undefined && colabBal > 0) {
    const l4Hours = Math.floor(colabBal / 2.0);
    const a100Hours = Math.floor(colabBal / 11.8);
    items.push({
      id: "colab_gpu_strategy",
      severity: "tip",
      tag: "GPU 选卡建议",
      title: `Colab 剩 ${fmtNum(colabBal)} CU · L4 约可跑 ${fmtNum(l4Hours)}h / A100 约 ${fmtNum(a100Hours)}h`,
      detail: "需要多图角色一致的 FastH3 8 步出片优先选 L4（2 CU/h，性价比约为 A100 的 5.9 倍）；开启自动停表即可无人值守批跑。",
      actionLabel: "调用 FastH3",
      actionType: "open_studio_h3",
    });
  }

  // 4. Budget overrun or AI Studio / Drive optimization
  const overPools = Array.isArray(report?.overBudgetPools) ? report.overBudgetPools : [];
  if (overPools.length > 0) {
    items.push({
      id: "budget_overrun",
      severity: "warn",
      tag: "预算预警",
      title: `${overPools.map((p) => p.name).join("、")} 已超日/月预算`,
      detail: "建议核对今日消耗明细或适当放缓自动批跑频率，避免月末额度吃紧。",
      actionLabel: "查看日/月账单",
      actionType: "open_analytics",
    });
  } else {
    const aiBal = aiStudioPool?.account?.balance;
    if (aiBal !== null && aiBal !== undefined && aiBal >= 10) {
      const orig = aiStudioPool?.pool?.meta?.originalCreditsUsd;
      const endDate = aiStudioPool?.pool?.meta?.creditEndDate;
      const cap = aiStudioPool?.pool?.meta?.tierCapUsd;
      const estVertexImgs = Math.floor(aiBal / 0.039);
      const suffix = orig
        ? ` / $${fmtNum(orig)}（约 ${fmtNum(estVertexImgs)} 张生图）`
        : cap
          ? `（层级上限 $${fmtNum(cap)}）`
          : "";
      items.push({
        id: "aistudio_credits",
        severity: "tip",
        tag: "GCP 赠金",
        title: `Vertex / AI Studio 剩 $${fmtNum(aiBal)}${suffix}`,
        detail: `覆盖 Vertex AI（gemini-2.5-flash-image / Imagen / Lyria）与 AI Studio 全系调用${endDate ? `，有效期至 ${endDate}` : ""}，把 Colab CU 留给视频渲染。`,
        actionLabel: "查看 GCP 赠金",
        actionType: "open_aistudio",
      });
    } else if (drivePool?.pool?.meta?.totalGb >= 10240) {
      const usedGb = Number(drivePool.pool.meta.usedGb) || 0;
      const totalGb = Number(drivePool.pool.meta.totalGb) || 30720;
      const pct = Math.round((usedGb / totalGb) * 1000) / 10;
      if (pct < 15) {
        items.push({
          id: "drive_archive",
          severity: "tip",
          tag: "云盘提效",
          title: `Drive ${fmtNum(totalGb / 1024)} TB 仅用 ${pct}%（剩 ${fmtNum(drivePool.account.balance)} GB）`,
          detail: "可将 ComfyUI 模型权重与角色参考图常驻挂载 Google Drive，Colab 开机免重复下载，单次启动省 5–8 分钟 CU。",
          actionLabel: "打开 Drive",
          actionType: "open_drive",
        });
      }
    }
  }

  if (items.length === 0) {
    items.push({
      id: "sync_first",
      severity: "tip",
      tag: "快速开始",
      title: "先一键同步 4 项 Google AI 账号余量",
      detail: "同步后将自动计算 Flow 月底日均可花积分、Colab L4/A100 预计可跑时长并给出最优调用通道建议。",
      actionLabel: "立即同步",
      actionType: "sync_all",
    });
  }

  const primary = items[0];
  const bestChannel =
    flowBal > 0 && (parseResetDaysLeft(flowPool?.pool?.meta?.resetAt, nowMs) || 30) <= 30
      ? {
          runner: "google_flow",
          summary: `出底图优先用 Flow Nano Banana 3 免费生图（今日余 ${fmtNum(Math.max(0, freeImgPool?.today?.signedRemaining ?? 900))} 张）；短镜消耗月底重置的 Flow 积分，多图角色一致切 Colab FastH3。`,
        }
      : {
          runner: "comfy_h3",
          summary: "出底图先用 Flow Nano Banana 3 0 积分免费生图，多图角色一致视频选 Colab FastH3（勾选跑完自动停表），单镜创意视频切 Google Flow。",
        };

  return {
    headlineTip: primary.title,
    headlineActionLabel: primary.actionLabel,
    headlineActionType: primary.actionType,
    headlineSeverity: primary.severity,
    bestChannel,
    items: items.slice(0, 3),
  };
}
