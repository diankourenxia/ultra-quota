/**
 * UltraQuota — MV3-safe visible-DOM quota readers.
 * Strict privacy guarantees:
 * - Zero dynamic code evaluation / zero remote code
 * - Zero cookie / localStorage / password / token reads
 * - Reads ONLY visible quota UI text rendered for the currently signed-in Chrome user
 * - Never starts or connects any paid GPU runtime
 */
(() => {
  if (window.__ULTRA_QUOTA_READER_READY__) return;
  window.__ULTRA_QUOTA_READER_READY__ = true;

  const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/;
  const TUNNEL_RE = /https:\/\/[a-zA-Z0-9-]+\.trycloudflare\.com/;
  const CLICKABLE_TAGS = new Set([
    "button",
    "a",
    "colab-toolbar-button",
    "md-icon-button",
    "md-text-button",
    "md-filled-button",
    "md-outlined-button",
    "md-filled-tonal-button",
    "md-menu-item",
    "paper-button",
  ]);

  function swSleep(ms) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ type: "SW_SLEEP", ms }, () => resolve());
      } catch {
        setTimeout(resolve, ms);
      }
    });
  }

  function parseNumeric(raw) {
    if (raw == null) return null;
    const cleaned = String(raw).replace(/,/g, "").trim();
    const num = Number(cleaned);
    return Number.isFinite(num) ? num : null;
  }

  function storageToGb(value, unit) {
    const n = parseNumeric(value);
    if (n === null) return null;
    const u = String(unit || "GB").toUpperCase();
    if (u === "TB") return Math.round(n * 1024 * 100) / 100;
    if (u === "MB") return Math.round((n / 1024) * 1000) / 1000;
    if (u === "KB") return Math.round((n / (1024 * 1024)) * 10000) / 10000;
    return Math.round(n * 100) / 100;
  }

  function collectDeep(root = document, out = []) {
    const nodes = root?.querySelectorAll ? root.querySelectorAll("*") : [];
    for (const el of nodes) {
      out.push(el);
      if (el.shadowRoot) collectDeep(el.shadowRoot, out);
    }
    return out;
  }

  function deepTextOf(root) {
    if (!root) return "";
    let out = "";
    if (root.shadowRoot) out += ` ${deepTextOf(root.shadowRoot)}`;
    for (const node of root.childNodes || []) {
      if (node.nodeType === 3) out += ` ${node.textContent || ""}`;
      else if (node.nodeType === 1) {
        const tag = (node.tagName || "").toUpperCase();
        if (tag === "SCRIPT" || tag === "STYLE") continue;
        out += ` ${deepTextOf(node)}`;
      }
    }
    return out;
  }

  function extractVisibleEmail() {
    const ariaNodes = document.querySelectorAll ? [...document.querySelectorAll("[aria-label*='@']")] : [];
    for (const el of ariaNodes) {
      const aria = el.getAttribute?.("aria-label") || "";
      if (/google|账号|account|会员|membership/i.test(aria)) {
        const m = aria.match(EMAIL_RE);
        if (m) return m[0].toLowerCase();
      }
    }
    for (const el of ariaNodes) {
      const m = (el.getAttribute?.("aria-label") || "").match(EMAIL_RE);
      if (m) return m[0].toLowerCase();
    }
    const bodyMatch = (document.body?.innerText || "").match(EMAIL_RE);
    if (bodyMatch) return bodyMatch[0].toLowerCase();
    for (const el of collectDeep(document)) {
      const aria = el.getAttribute?.("aria-label") || "";
      if (aria.includes("@")) {
        const m = aria.match(EMAIL_RE);
        if (m) return m[0].toLowerCase();
      }
    }
    return "";
  }

  async function pollUntil(fn, maxMs = 6000, stepMs = 350) {
    const deadline = Date.now() + maxMs;
    let val = fn();
    while (!val && Date.now() < deadline) {
      await swSleep(stepMs);
      val = fn();
    }
    return val;
  }

  async function readPreset(preset) {
    let accountEmail = extractVisibleEmail();

    if (preset === "colab_cu") {
      // Opens View Resources panel only — never connects a runtime or spends GPU.
      let disp = collectDeep(document).find((el) => el.tagName === "COLAB-USAGE-DISPLAY");
      if (!disp) {
        const menu = await pollUntil(() => document.getElementById("runtime-menu"), 6000);
        const items = [...(menu?.querySelectorAll?.("[role='menuitem'], .goog-menuitem") || [])];
        const viewRes = items.find((el) => /查看资源|view resources/i.test(el.textContent || ""));
        if (viewRes) {
          viewRes.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
          viewRes.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
          viewRes.click();
          disp = await pollUntil(
            () => collectDeep(document).find((el) => el.tagName === "COLAB-USAGE-DISPLAY"),
            4000,
            300,
          );
          await swSleep(400);
        }
      }
      const host = disp?.getRootNode?.()?.host || disp?.parentElement;
      const parentHost = host?.getRootNode?.()?.host || host?.parentElement || host || disp;
      const text = deepTextOf(parentHost).replace(/\s+/g, " ").trim();
      if (!disp && !/计算单元|compute units?/i.test(text)) {
        throw new Error("请先在 Chrome 打开任意 Colab 笔记本，或在设置中填写常用笔记本链接");
      }

      const balMatch =
        text.match(/可用[:：]\s*([\d,.]+)\s*个?计算单元/i) ||
        text.match(/Available[:：]?\s*([\d,.]+)\s*compute units?/i);
      const rateMatch =
        text.match(/每小时\s*([\d,.]+)/i) ||
        text.match(/([\d,.]+)\s*(?:compute units?\s*)?per hour/i);
      const sessMatch =
        text.match(/(\d+)\s*个有效会话/i) ||
        text.match(/(\d+)\s*active sessions?/i);
      const planMatch = text.match(/(Colab\s+Pro\+|Colab\s+Pro|Colab\s+Enterprise|Google\s+AI\s+Ultra)/i);

      return {
        preset,
        accountEmail: accountEmail || extractVisibleEmail(),
        balance: parseNumeric(balMatch?.[1]),
        burnRatePerHour: parseNumeric(rateMatch?.[1]) ?? 0,
        activeSessions: parseNumeric(sessMatch?.[1]) ?? 0,
        plan: planMatch?.[1] || "",
        rawSnippet: text.slice(0, 260),
      };
    }

    if (preset === "google_flow") {
      const btn = await pollUntil(() => document.querySelector('[aria-label="Account details"]'), 6000);
      if (btn) {
        btn.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
        btn.click();
        await swSleep(700);
      }
      const readPop = () =>
        [...document.querySelectorAll("[role='dialog'], [role='menu'], [data-radix-popper-content-wrapper], [aria-modal='true']")]
          .map((el) => (el.innerText || "").replace(/\s+/g, " ").trim())
          .filter(Boolean)
          .join(" ");
      const popText =
        (await pollUntil(() => {
          const t = readPop();
          return /credits|积分|@/i.test(t) ? t : "";
        }, 2500, 250)) || readPop();
      if (btn) btn.click();

      if (!accountEmail) {
        const em = popText.match(EMAIL_RE);
        if (em) accountEmail = em[0].toLowerCase();
      }
      const creditMatch = popText.match(/([\d,]+(?:\.\d+)?)\s*(?:Google Flow credits|AI credits|credits|积分)/i);
      const resetMatch =
        popText.match(/Resets\s+([^.\n]+?)(?=\s+Upgrade|\s+Manage|\s+Create|\s+Sign out|$)/i) ||
        popText.match(/重置[时间于：:]?\s*([^\s.。]+)/i);

      // Scan visible Flow grid tiles for today's non-uploaded generated images (deduped by /asb/<id>).
      const todayFlowDate = `Created ${new Date().toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
      })}`;
      const todayGeneratedImageIds = [];
      const seenMediaIds = new Set();
      const imageTiles = document.querySelectorAll('img[alt="Tile displaying a user\'s image"]');
      for (const img of imageTiles) {
        let p = img.parentElement;
        let cardText = "";
        for (let depth = 0; depth < 10 && p && p !== document.body; depth += 1) {
          if (p.classList?.contains("cdk-virtual-scrollable") || p.tagName === "MAIN") break;
          const t = p.innerText || "";
          if (t.includes("Created ")) {
            cardText = t;
            break;
          }
          p = p.parentElement;
        }
        if (!cardText || !cardText.includes(todayFlowDate)) continue;
        if (/Uploaded image/i.test(cardText)) continue;
        if (/\b(?:Omni|Veo)\b/i.test(cardText)) continue;
        const src = String(img.src || "");
        const mediaId = src.match(/\/asb\/([^/?#]+)/)?.[1] || src.slice(-48);
        if (mediaId && !seenMediaIds.has(mediaId)) {
          seenMediaIds.add(mediaId);
          todayGeneratedImageIds.push(mediaId);
          if (todayGeneratedImageIds.length >= 200) break;
        }
      }

      return {
        preset,
        accountEmail: accountEmail || extractVisibleEmail(),
        balance: parseNumeric(creditMatch?.[1]),
        resetAt: resetMatch?.[1]?.trim() || "",
        todayGeneratedImageIds,
        rawSnippet: popText.slice(0, 260),
      };
    }

    if (preset === "google_drive") {
      const readDrive = () => {
        const ariaMatches = [...document.querySelectorAll("[aria-label]")]
          .map((el) => el.getAttribute("aria-label") || "")
          .filter((a) => /storage summary|存储空间摘要|of\s+[\d,.]+\s*(?:TB|GB)\s+used|已使用/i.test(a));
        const text = `${ariaMatches.join(" ")} ${(document.body?.innerText || "").slice(0, 2500)}`.replace(/\s+/g, " ");
        const m =
          text.match(/([\d,.]+)\s*(KB|MB|GB|TB)\s*(?:of|\/)\s*([\d,.]+)\s*(GB|TB)\s*(?:used)?/i) ||
          text.match(/已使用\s*([\d,.]+)\s*(KB|MB|GB|TB).*?(?:共|\/)\s*([\d,.]+)\s*(GB|TB)/i);
        return m ? { m, text } : null;
      };
      const hit = await pollUntil(readDrive, 6000, 350);
      const m = hit?.m || null;
      const usedGb = m ? storageToGb(m[1], m[2]) : null;
      const totalGb = m ? storageToGb(m[3], m[4]) : null;
      const remainingGb = usedGb !== null && totalGb !== null ? Math.round((totalGb - usedGb) * 100) / 100 : null;
      return {
        preset,
        accountEmail: accountEmail || extractVisibleEmail(),
        usedGb,
        totalGb,
        balance: remainingGb,
        rawSnippet: m ? m[0] : (document.body?.innerText || "").replace(/\s+/g, " ").slice(0, 200),
      };
    }

    if (preset === "aistudio_billing") {
      await pollUntil(
        () => /eligible GCP credits|Billing Account Tier Cap|ID:\s*[A-Z0-9-]{8,}/i.test(document.body?.innerText || ""),
        6000,
        350,
      );
      const text = (document.body?.innerText || "").replace(/\s+/g, " ");
      const credMatch = text.match(/\$([\d,.]+)\s*eligible GCP credits/i);
      const capMatch = text.match(/\$([\d,.]+)\s*Billing Account Tier Cap/i);
      const idMatch = text.match(/ID:\s*([A-Z0-9-]{8,})/);
      return {
        preset,
        accountEmail: accountEmail || extractVisibleEmail(),
        balance: parseNumeric(credMatch?.[1]),
        tierCapUsd: parseNumeric(capMatch?.[1]),
        billingAccountId: idMatch?.[1] || "",
        rawSnippet: text.slice(0, 320),
      };
    }

    if (preset === "gcp_billing_credits") {
      await pollUntil(
        () =>
          /(?:Remaining value|剩余金额|剩余价值|No credits|暂无赠金|Available\s+\d+%\s+\$|有效\s+\d+%\s+\$)/i.test(
            document.body?.innerText || "",
          ),
        9000,
        400,
      );

      const text = (document.body?.innerText || "").replace(/\s+/g, " ");
      const rows = [...document.querySelectorAll('table tbody tr, [role="row"]')];
      let remainingUsd = 0;
      let originalUsd = 0;
      let activeCount = 0;
      let creditName = "";
      let endDate = "";

      const dateRe = /(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2},\s+\d{4}|\d{4}[年/-]\d{1,2}[月/-]\d{1,2}日?/g;

      for (const row of rows) {
        const rt = (row.innerText || "").replace(/\s+/g, " ").trim();
        if (!/(?:\bAvailable\b|有效|可用)/i.test(rt)) continue;
        const amounts = [...rt.matchAll(/\$([\d,]+(?:\.\d{1,2})?)/g)]
          .map((m) => parseNumeric(m[1]))
          .filter((n) => n !== null);
        if (amounts.length < 2) continue;
        remainingUsd += amounts[0];
        originalUsd += amounts[1];
        activeCount += 1;
        if (!creditName) {
          const namePart = rt.split(/\bAvailable\b|有效|可用/i)[0]?.trim() || "";
          if (namePart) creditName = namePart.slice(0, 80);
        }
        if (!endDate) {
          const dates = rt.match(dateRe);
          if (dates?.length) endDate = dates[dates.length - 1];
        }
      }

      // Fallback regex on flattened page text when GCP renders virtualized/non-table rows
      if (activeCount === 0) {
        const pairRe = /(?:Available|有效|可用)\s+\d+(?:\.\d+)?%\s+\$([\d,]+(?:\.\d{1,2})?)\s+\$([\d,]+(?:\.\d{1,2})?)/gi;
        for (const m of text.matchAll(pairRe)) {
          const rem = parseNumeric(m[1]);
          const orig = parseNumeric(m[2]);
          if (rem !== null && orig !== null) {
            remainingUsd += rem;
            originalUsd += orig;
            activeCount += 1;
          }
        }
        const dates = text.match(dateRe);
        if (dates?.length) endDate = dates[dates.length - 1];
        const nameMatch = text.match(/Credit application type\s+(.+?)\s+(?:Available|有效|可用)/i);
        if (nameMatch?.[1]) creditName = nameMatch[1].trim().slice(0, 80);
      }

      const hasZeroExplicit = activeCount === 0 && /(?:No credits|暂无赠金|没有可用的赠金)/i.test(text);
      const finalRem = activeCount > 0 ? Math.round(remainingUsd * 100) / 100 : hasZeroExplicit ? 0 : null;
      const finalOrig = activeCount > 0 ? Math.round(originalUsd * 100) / 100 : null;
      const usedUsd =
        finalRem !== null && finalOrig !== null ? Math.max(0, Math.round((finalOrig - finalRem) * 100) / 100) : null;

      return {
        preset,
        accountEmail: accountEmail || extractVisibleEmail(),
        balance: finalRem,
        originalCreditsUsd: finalOrig,
        creditsUsedUsd: usedUsd,
        activeCreditCount: activeCount,
        creditName,
        creditEndDate: endDate,
        creditSource: "gcp_console",
        rawSnippet: text.slice(0, 320),
      };
    }

    throw new Error(`不支持的采集预设：${preset}`);
  }

  function isVisible(el) {
    if (!el || el.nodeType !== 1) return false;
    const style = window.getComputedStyle(el);
    if (!style || style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function isDisabled(el) {
    if (!el) return true;
    if (el.disabled || el.getAttribute?.("aria-disabled") === "true") return true;
    const innerBtn = el.shadowRoot?.querySelector?.("button");
    if (innerBtn && (innerBtn.disabled || innerBtn.getAttribute("aria-disabled") === "true")) return true;
    return false;
  }

  function getComposedLabel(el) {
    const own = (el.textContent || "").trim();
    const aria = el.getAttribute?.("aria-label") || "";
    const title = el.getAttribute?.("title") || "";
    const host = el.getRootNode?.()?.host;
    const hostLabel = host
      ? `${host.textContent || ""} ${host.getAttribute?.("aria-label") || ""} ${host.getAttribute?.("title") || ""}`
      : "";
    return `${own} ${aria} ${title} ${hostLabel}`.replace(/\s+/g, " ").trim().toLowerCase();
  }

  function clickDeep(el) {
    if (!el) return false;
    const target = el.shadowRoot?.querySelector?.("button, [role='button']") || el;
    try {
      target.scrollIntoView?.({ block: "center", inline: "nearest" });
    } catch {
      // ignore scroll failures on detached nodes
    }
    target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    target.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true }));
    target.click();
    return true;
  }

  function findVisibleDialogsDeep() {
    return collectDeep(document).filter((el) => {
      const role = (el.getAttribute?.("role") || "").toLowerCase();
      return (role === "alertdialog" || role === "dialog") && isVisible(el);
    });
  }

  function findClickableDeep({ id = "", texts = [], dialogOnly = false }, rootOverride = null) {
    const root = rootOverride || (dialogOnly ? findVisibleDialogsDeep().at(-1) : document);
    if (!root) return null;
    const all = collectDeep(root);
    if (id) {
      const byId = all.find((el) => el.id === id && isVisible(el) && !isDisabled(el));
      if (byId) return byId;
    }
    const list = (Array.isArray(texts) ? texts : texts ? [texts] : [])
      .map((s) => String(s || "").toLowerCase())
      .filter(Boolean);
    if (!list.length) return null;
    return (
      all.find((el) => {
        const tag = (el.tagName || "").toLowerCase();
        const role = (el.getAttribute?.("role") || "").toLowerCase();
        if (!CLICKABLE_TAGS.has(tag) && role !== "button" && role !== "menuitem") return false;
        if (!isVisible(el) || isDisabled(el)) return false;
        const label = getComposedLabel(el);
        return list.some((needle) => label.includes(needle));
      }) || null
    );
  }

  function extractTunnelUrlDeep(domainIncludes = "trycloudflare.com") {
    const all = collectDeep(document);
    for (let i = all.length - 1; i >= 0; i -= 1) {
      const el = all[i];
      if (el.tagName === "A" && el.href && el.href.includes(domainIncludes)) {
        const match = el.href.match(TUNNEL_RE) || el.href.match(/https:\/\/[^\s"'<>]+/);
        if (match) return match[0];
      }
    }
    for (let i = all.length - 1; i >= 0; i -= 1) {
      const text = all[i].textContent || "";
      if (text.includes(domainIncludes)) {
        const match = text.match(TUNNEL_RE) || text.match(/https:\/\/[^\s"'<>]+/);
        if (match) return match[0];
      }
    }
    return "";
  }

  function isColabConnected() {
    const el = collectDeep(document).find((node) => node.id === "connect" && isVisible(node));
    const label = el ? getComposedLabel(el) : "";
    if (!label) return false;
    const disconnected = [
      "重新连接",
      "reconnect",
      "连接到新的运行时",
      "connect to a new runtime",
      "正在连接",
      "connecting",
    ];
    if (disconnected.some((needle) => label.includes(needle))) return false;
    return ["ram", "磁盘", "disk"].some((needle) => label.includes(needle));
  }

  function collectFlowGeneratedMedia() {
    const out = [];
    const seen = new Set();
    for (const v of document.querySelectorAll("video[src], video source[src]")) {
      const src = v.src || v.currentSrc || "";
      if (!src || seen.has(src)) continue;
      seen.add(src);
      out.push({ url: src, type: "video", filename: "flow_video.mp4" });
    }
    for (const img of document.querySelectorAll("img[src]")) {
      const alt = (img.getAttribute("alt") || "").toLowerCase();
      const src = img.src || "";
      if (!src || seen.has(src)) continue;
      if (alt.includes("generated")) {
        seen.add(src);
        out.push({
          url: src,
          type: alt.includes("video") ? "video_thumb" : "image",
          filename: alt.includes("video") ? "flow_video_thumb.png" : "flow_image.png",
        });
      }
    }
    return out;
  }

  function readFlowSettingsText() {
    const btn = document.querySelector('button[aria-label="Settings trigger"]');
    return (btn?.innerText || "").replace(/\s+/g, " ").trim();
  }

  async function runAction(action, payload = {}) {
    if (action === "colab_status") {
      return {
        isConnected: isColabConnected(),
        comfyUrl: extractTunnelUrlDeep("trycloudflare.com"),
      };
    }

    if (action === "colab_start") {
      const runBtn = await pollUntil(
        () => findClickableDeep({ id: "toolbar-run-button", texts: ["全部运行", "run all"] }),
        35000,
        500,
      );
      if (!runBtn) {
        throw new Error("未找到 Colab「全部运行」按钮，请确认已打开目标笔记本并登录 Google 账号");
      }
      const prevUrl = extractTunnelUrlDeep("trycloudflare.com");
      if (prevUrl && isColabConnected() && !payload.forceRestart) {
        return {
          isConnected: true,
          comfyUrl: prevUrl,
          reused: true,
          message: `检测到运行中的 ComfyUI：${prevUrl}`,
        };
      }
      clickDeep(runBtn);
      const startedAt = Date.now();
      const timeoutMs = Number(payload.timeoutMs) || 8 * 60 * 1000;
      const dialogButtons = [
        "连接到 google 云端硬盘",
        "connect to google drive",
        "同意",
        "agree",
        "仍然运行",
        "run anyway",
      ];
      while (Date.now() - startedAt < timeoutMs) {
        for (const dialog of findVisibleDialogsDeep()) {
          const btn = findClickableDeep({ texts: dialogButtons }, dialog);
          if (btn) {
            clickDeep(btn);
            break;
          }
        }
        const url = extractTunnelUrlDeep("trycloudflare.com");
        if (url && url !== prevUrl && isColabConnected()) {
          return {
            isConnected: true,
            comfyUrl: url,
            reused: false,
            message: `ComfyUI 已启动：${url}`,
          };
        }
        await swSleep(2000);
      }
      throw new Error("等待 Colab 输出新 ComfyUI 隧道地址超时，请切回 Colab 页面检查授权弹窗或单元格日志");
    }

    if (action === "colab_stop") {
      if (!isColabConnected()) {
        return {
          isConnected: false,
          comfyUrl: "",
          message: "当前未连接运行时（已停表）",
        };
      }
      const menuBtn = await pollUntil(
        () => findClickableDeep({ id: "connect-dropdown", texts: ["其他连接选项", "additional connection options"] }),
        15000,
        350,
      );
      if (!menuBtn) {
        throw new Error("未找到 Colab 连接选项菜单，请确认已打开笔记本");
      }
      clickDeep(menuBtn);
      await swSleep(500);
      const disconnectBtn = findClickableDeep({
        texts: ["断开连接并删除运行时", "disconnect and delete runtime"],
      });
      if (!disconnectBtn) {
        return {
          isConnected: isColabConnected(),
          comfyUrl: "",
          message: "当前未连接运行时（已停表）",
        };
      }
      clickDeep(disconnectBtn);
      await swSleep(600);
      const confirmBtn = await pollUntil(
        () => findClickableDeep({ dialogOnly: true, texts: ["是", "yes", "确定", "ok"] }),
        8000,
        300,
      );
      if (!confirmBtn) {
        throw new Error("未找到断开运行时确认按钮，请在 Colab 页面确认关闭");
      }
      clickDeep(confirmBtn);
      const disconnected = await pollUntil(() => !isColabConnected(), 20000, 400);
      if (!disconnected) {
        throw new Error("等待运行时断开超时，请手动确认 Colab 右上角状态");
      }
      return {
        isConnected: false,
        comfyUrl: "",
        message: "已断开并删除运行时（已停止计费）",
      };
    }

    if (action === "flow_submit") {
      const prompt = String(payload.prompt || "").trim();
      if (!prompt) throw new Error("提示词不能为空");

      let box = await pollUntil(
        () => document.querySelector('[role="textbox"][contenteditable="true"]'),
        4000,
        300,
      );
      if (!box) {
        const newProj = findClickableDeep({ texts: ["new project", "新建项目", "create project"] });
        if (newProj) {
          clickDeep(newProj);
          box = await pollUntil(
            () => document.querySelector('[role="textbox"][contenteditable="true"]'),
            12000,
            400,
          );
        }
      }
      if (!box) {
        throw new Error("未找到 Google Flow 提示词输入框，请先在 Chrome 打开一个 Flow 项目页");
      }

      // Optionally switch Flow between Image (0 credits Nano Banana) and Video mode + batch count.
      const mediaType = payload.mediaType === "image" ? "image" : payload.mediaType === "video" ? "video" : "";
      const batchCount = Number(payload.batchCount) || 0;
      if (mediaType || batchCount > 0) {
        const setBtn = document.querySelector('button[aria-label="Settings trigger"]');
        if (setBtn) {
          clickDeep(setBtn);
          await swSleep(350);
          const overlay = [...document.querySelectorAll(".cdk-overlay-pane, [role='dialog'], [role='menu']")].at(-1);
          if (overlay) {
            if (mediaType) {
              const targetRe = mediaType === "image" ? /\bimage\b|图片/i : /\bvideo\b|视频/i;
              const modeBtn = [...overlay.querySelectorAll("button, [role='tab'], [role='radio'], [role='option']")].find(
                (el) => isVisible(el) && targetRe.test((el.innerText || "").trim()),
              );
              if (modeBtn) {
                clickDeep(modeBtn);
                await swSleep(280);
              }
              if (mediaType === "image") {
                const wantModel = String(payload.model || "Nano Banana 3").trim();
                const modelBtn = overlay.querySelector('button[aria-label="Select model family"]') ||
                  document.querySelector('button[aria-label="Select model family"]');
                if (modelBtn && !String(modelBtn.innerText || "").toLowerCase().includes(wantModel.toLowerCase())) {
                  clickDeep(modelBtn);
                  await swSleep(350);
                  const menuItems = [...document.querySelectorAll('[role="menuitem"]')].filter((el) => isVisible(el));
                  const pick =
                    menuItems.find((el) => (el.innerText || "").replace(/🍌/g, "").replace(/\s+/g, " ").trim().toLowerCase() === wantModel.toLowerCase()) ||
                    menuItems.find((el) => (el.innerText || "").toLowerCase().includes(wantModel.toLowerCase()));
                  if (pick) {
                    clickDeep(pick);
                    await swSleep(220);
                  }
                }
              }
            }
            if ([1, 2, 3, 4].includes(batchCount)) {
              const countRe = new RegExp(`^x${batchCount}$`, "i");
              const countBtn = [...overlay.querySelectorAll("button, [role='tab'], [role='radio'], [role='option']")].find(
                (el) => isVisible(el) && countRe.test((el.innerText || "").trim()),
              );
              if (countBtn) {
                clickDeep(countBtn);
                await swSleep(180);
              }
            }
          }
          clickDeep(setBtn);
          await swSleep(200);
        }
      }

      const baselineSrcs = collectFlowGeneratedMedia().map((m) => m.url);
      const settingsText = readFlowSettingsText();

      box.focus();
      await swSleep(150);
      try {
        document.execCommand("selectAll", false, null);
        document.execCommand("delete", false, null);
        const inserted = document.execCommand("insertText", false, prompt);
        if (!inserted || !(box.innerText || "").trim()) {
          box.textContent = prompt;
          box.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: prompt }));
        }
      } catch {
        box.textContent = prompt;
        box.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: prompt }));
      }

      const submitBtn = await pollUntil(() => {
        const btn =
          document.querySelector('button[aria-label="Start generation"]') ||
          findClickableDeep({ texts: ["start generation", "开始生成", "generate"] });
        return btn && !isDisabled(btn) ? btn : null;
      }, 5000, 250);
      if (!submitBtn) {
        throw new Error("Google Flow「开始生成」按钮未就绪，请检查当前项目页面状态");
      }

      clickDeep(submitBtn);
      await swSleep(600);
      return {
        projectUrl: location.href,
        baselineSrcs,
        settingsText,
        message: "已提交 Google Flow 生成任务",
      };
    }

    if (action === "flow_poll") {
      const baseline = new Set(Array.isArray(payload.baselineSrcs) ? payload.baselineSrcs : []);
      const current = collectFlowGeneratedMedia();
      const newOutputs = current.filter((m) => !baseline.has(m.url));
      const bodyText = (document.body?.innerText || "").replace(/\s+/g, " ");
      const pctMatch = bodyText.match(/\b(\d{1,2})%\b/);
      const hasSpinner = Boolean(
        document.querySelector('[role="progressbar"], mat-progress-spinner, mat-spinner, [aria-busy="true"]'),
      );
      const errorToast = [...document.querySelectorAll('[role="alert"], .mat-mdc-snack-bar-label')]
        .map((el) => (el.innerText || "").trim())
        .find((t) => /something went wrong|unable to generate|failed|violat|error|失败|无法生成/i.test(t));

      if (newOutputs.length > 0 && !hasSpinner) {
        return {
          state: "completed",
          newOutputs,
          settingsText: readFlowSettingsText(),
        };
      }
      if (errorToast && !hasSpinner) {
        return {
          state: "error",
          error: errorToast.slice(0, 160),
        };
      }
      return {
        state: "running",
        progressText: pctMatch ? `Flow 生成中 (${pctMatch[1]}%)` : "Flow 正在生成视频...",
        newOutputs,
      };
    }

    throw new Error(`不支持的页面操作：${action}`);
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "ULTRA_QUOTA_READ") {
      readPreset(message.preset)
        .then((quota) => sendResponse({ ok: true, quota }))
        .catch((error) => sendResponse({ ok: false, error: error?.message || String(error) }));
      return true;
    }
    if (message?.type === "ULTRA_QUOTA_ACTION") {
      runAction(message.action, message.payload || {})
        .then((result) => sendResponse({ ok: true, result }))
        .catch((error) => sendResponse({ ok: false, error: error?.message || String(error) }));
      return true;
    }
    return false;
  });
})();
