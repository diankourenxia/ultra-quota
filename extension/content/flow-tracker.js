/**
 * UltraQuota — Lightweight passive Flow generation tracker (zero extra permissions).
 * Runs only on https://flow.google.com/* and detects manual or automated clicks on
 * "Start generation" (or Enter submit inside the Flow prompt editor).
 *  - Image mode (Nano Banana / Imagen, 0 credits): logs exact x1/x2/x4 count into flow_free_images.
 *  - Video mode (Omni / Veo): schedules a delayed silent Flow credit sync to capture real credit delta.
 */
(() => {
  if (globalThis.__ultraQuotaFlowTrackerInstalled) return;
  globalThis.__ultraQuotaFlowTrackerInstalled = true;

  const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/;
  const DEBOUNCE_MS = 1800;
  let lastReportedAt = 0;

  function readVisibleEmail() {
    const candidates = document.querySelectorAll(
      'a[aria-label*="@"], button[aria-label*="@"], [aria-label*="Google Account"], [aria-label*="Google 账号"]',
    );
    for (const el of candidates) {
      const m = (el.getAttribute("aria-label") || el.textContent || "").match(EMAIL_RE);
      if (m) return m[0].toLowerCase();
    }
    return "";
  }

  function readSettingsInfo() {
    const trigger = document.querySelector('button[aria-label="Settings trigger"]');
    const raw = ((trigger?.innerText || trigger?.textContent || "") + " " + (trigger?.getAttribute("aria-label") || ""))
      .replace(/\s+/g, " ")
      .trim();

    const isVideo = /\bVideo\b|\bOmni\b|\bVeo\b|\b360p\b|\b720p\b|\b1080p\b|\b\d+s\b/i.test(raw);
    const isImage = !isVideo && (/\bImage\b|Nano Banana|Imagen|🍌/i.test(raw) || raw.length > 0);
    const countMatch = raw.match(/\bx(\d+)\b/i);
    const count = Math.min(8, Math.max(1, Number(countMatch?.[1]) || 1));

    let model = "";
    const modelMatch = raw.match(/(Nano Banana(?:\s+[0-9A-Za-z.]+){0,2}|Imagen\s*[0-9A-Za-z.]*|Omni\s*[0-9.]+(?:\s+\w+)?|Veo\s*[0-9.]+(?:\s+\w+)?)/i);
    if (modelMatch) model = modelMatch[1].trim();
    const resMatch = raw.match(/\b(1K|2K|4K|8K)\b/i);
    const resolution = resMatch ? resMatch[1].toUpperCase() : "";

    return {
      mediaType: isVideo ? "video" : isImage ? "image" : "unknown",
      count,
      model,
      resolution,
      settingsText: raw.slice(0, 120),
    };
  }

  function readPromptSnippet() {
    const editor =
      document.querySelector(".ProseMirror") ||
      document.querySelector('[role="textbox"][contenteditable="true"]') ||
      document.querySelector("textarea");
    const text = (editor?.innerText || editor?.value || "").replace(/\s+/g, " ").trim();
    return text.slice(0, 80);
  }

  function isStartButtonEnabled(btn) {
    if (!btn) return false;
    if (btn.disabled || btn.getAttribute("aria-disabled") === "true") return false;
    const rect = btn.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function reportGeneration(triggerKind) {
    const now = Date.now();
    if (now - lastReportedAt < DEBOUNCE_MS) return;

    const info = readSettingsInfo();
    if (info.mediaType === "unknown") return;
    lastReportedAt = now;

    try {
      chrome.runtime.sendMessage(
        {
          type: "FLOW_PAGE_GENERATION",
          payload: {
            mediaType: info.mediaType,
            count: info.count,
            model: info.model,
            resolution: info.resolution,
            settingsText: info.settingsText,
            promptSnippet: readPromptSnippet(),
            accountEmail: readVisibleEmail(),
            triggerKind,
            url: location.href,
            ts: now,
          },
        },
        () => {
          // Swallow runtime.lastError if service worker was reloading.
          void chrome.runtime?.lastError;
        },
      );
    } catch {
      // Ignore if extension context was invalidated on reload.
    }
  }

  document.addEventListener(
    "click",
    (event) => {
      const target = event.target;
      if (!target || typeof target.closest !== "function") return;
      const startBtn = target.closest('button[aria-label="Start generation"]');
      if (!startBtn || !isStartButtonEnabled(startBtn)) return;
      reportGeneration("click");
    },
    true,
  );

  document.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "Enter" || event.isComposing || event.shiftKey) return;
      const target = event.target;
      if (!target || typeof target.closest !== "function") return;
      const inPrompt = target.closest('.ProseMirror, [role="textbox"][contenteditable="true"]');
      if (!inPrompt) return;
      const startBtn = document.querySelector('button[aria-label="Start generation"]');
      if (!isStartButtonEnabled(startBtn)) return;
      if (!readPromptSnippet()) return;
      reportGeneration("enter");
    },
    true,
  );
})();
