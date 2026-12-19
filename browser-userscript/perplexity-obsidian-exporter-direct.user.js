// ==UserScript==
// @name         Perplexity → Obsidian Markdown Exporter (Direct & Robust)
// @namespace    scott-otterson-obsidian-export-direct
// @version      8.39
// @description  One-click Perplexity Markdown capture for Obsidian, with full session prompts and verified responses/sources. No Complexity extension required.
// @match        https://www.perplexity.ai/*
// @match        https://perplexity.ai/*
// @grant        GM_setClipboard
// @sandbox      raw
// @run-at       document-idle
// ==/UserScript==

(function () {
  "use strict";
  // Include the running version so a stale Tampermonkey copy is obvious in
  // the console; verification failures are otherwise reported with line
  // numbers that look plausible for any recent version.
  const gmInfo = Reflect.get(globalThis, "GM_info");
  const SCRIPT_VERSION = gmInfo?.script?.version
    ? gmInfo.script.version
    : "unknown";
  console.log(`[PPLX Obsidian Exporter Direct] Userscript v${SCRIPT_VERSION} active. Click 'Copy for Obsidian' or use 'Export as Markdown'.`);

  let pendingExport = null;
  let toolbarStarted = false;

  function getSearchRoot() {
    return document.querySelector("main") || document.body;
  }

  // Toast state:
  //   "progress" — a status shown mid-export (e.g. "Preparing export...").
  //                Never auto-hides on its own; stays up until replaced by
  //                either another progress update or a final result.
  //   "success" / "error" — a final result. Auto-hides after a delay, but
  //                that delay is much longer than the original 3.8s so a
  //                user glancing away for a moment doesn't miss it.
  function showToast(msg, kind) {
    const t = document.getElementById("pplx-clip-toast") || (() => {
      const el = document.createElement("div");
      el.id = "pplx-clip-toast";
      el.style.cssText = `
        position: fixed; bottom: 80px; left: 50%; transform: translateX(-50%);
        z-index: 999999; padding: 12px 24px; border-radius: 24px;
        font: 14px/1.4 sans-serif; font-weight: 500; transition: opacity 0.3s;
        pointer-events: none; max-width: 80vw; text-align: center;
        backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px);
        border: 1px solid transparent;
      `;
      el.setAttribute("role", "status");
      el.setAttribute("aria-live", "polite");
      document.body.appendChild(el);
      return el;
    })();

    const colors = { progress: "#1565c0", success: "#2e7d32", error: "#c0392b" };
    const icons = { progress: "⏳", success: "✅", error: "⚠️" };
    applyNativeThemeStyles(t);
    t.style.borderLeft = `4px solid ${colors[kind] || colors.error}`;
    t.textContent = `${icons[kind] || icons.error} ${msg}`;
    t.style.opacity = "1";
    clearTimeout(t._hideTimer);
    if (kind !== "progress") {
      // Final result: auto-hide, but only after a delay generous enough
      // that a user who glanced away for a second or two still sees it.
      t._hideTimer = setTimeout(() => (t.style.opacity = "0"), 6000);
    }
    // A "progress" toast is intentionally left up with no timer — it is
    // always expected to be replaced by a later showToast() call once the
    // export actually finishes (success or error), never left dangling.
  }

  function formatTimestamp(d) {
    const pad = (n) => String(n).padStart(2, "0");
    const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;

    const getTz = () => {
      try {
        const parts = new Intl.DateTimeFormat("en-US", {
          timeZoneName: "short",
        }).formatToParts(d);
        const tzPart = parts.find((p) => p.type === "timeZoneName");
        return tzPart ? ` ${tzPart.value}` : "";
      } catch (_) {
        const offsetMin = -d.getTimezoneOffset();
        const sign = offsetMin >= 0 ? "+" : "-";
        const oh = Math.floor(Math.abs(offsetMin) / 60);
        const om = Math.abs(offsetMin) % 60;
        return ` UTC${sign}${pad(oh)}:${pad(om)}`;
      }
    };

    return `${date} ${time}${getTz()}`;
  }

  function buildHeader() {
    const ts = formatTimestamp(new Date());
    return `[Perplexity](${location.href}) · *${ts}*\n\n---\n\n`;
  }

  function stripLogo(text) {
    const patterns = [
      /^\s*<img\b[^>]*\bsrc=["']https:\/\/frontend-cdn\.perplexity\.ai\/_agi_assets\/marketing\/hub\/brand\/logos\/[^"']+["'][^>]*\/?>\s*/i,
      /<img\b[^>]*\bsrc=["'][^"']*(?:pplx[-_]?full[-_]?logo|perplexity[-_]?logo)[^"']*["'][^>]*\/?>\s*/gi,
      /!\[[^\]]*\]\([^)]*(?:pplx[-_]?full[-_]?logo|perplexity[-_]?logo)[^)]*\)\s*/gi,
      /<img\b[^>]*\bsrc=["'][^"']*r2cdn\.perplexity\.ai[^"']*["'][^>]*\/?>\s*/gi,
    ];
    const result = patterns.reduce((acc, p) => acc.replace(p, ""), text).trimStart();
    return { result, removed: result !== text.trimStart() };
  }

  function findToggleButtons(pattern) {
    const root = getSearchRoot();
    const candidates = [...root.querySelectorAll('button, [role="button"], span, a, div')];
    const matches = candidates.filter((el) => {
      const text = (el.textContent || "").trim();
      const aria = (el.getAttribute("aria-label") || "");
      
      // Exclude non-thread controls (tables, sidebars, query actions, etc.)
      const excludePattern = /table|pane|sidebar|menu|option|action|notification|download|share|copy|rewrite|helpful|feedback/i;
      if (excludePattern.test(text) || excludePattern.test(aria)) {
        return false;
      }
      
      let isMatch = false;
      if (pattern instanceof RegExp) {
        isMatch = pattern.test(text) || pattern.test(aria);
      } else {
        const lower = pattern.toLowerCase();
        isMatch = text.toLowerCase().includes(lower) || aria.toLowerCase().includes(lower);
        if (isMatch && text.length > lower.length + 15) {
          isMatch = false;
        }
      }
      return isMatch && el.getBoundingClientRect().width > 0;
    });
    const strict = matches.filter((el) => el.tagName === "BUTTON" || el.getAttribute("role") === "button");
    const pool = strict.length > 0 ? strict : matches;
    const innermost = pool.filter((el) => !pool.some((other) => other !== el && other.contains(el)));

    return innermost.map((el) => {
      const interactive = el.closest('button, [role="button"], [tabindex], a');
      return interactive || el;
    });
  }

  function docOrder(a, b) {
    const pos = a.compareDocumentPosition(b);
    if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
    if (pos & Node.DOCUMENT_POSITION_PRECEDING) return 1;
    return 0;
  }

  function clickToggle(btn) {
    try {
      const rect = btn.getBoundingClientRect();
      const opts = {
        bubbles: true,
        cancelable: true,
        button: 0,
        buttons: 1,
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2,
      };
      ["pointerdown", "mousedown", "pointerup", "mouseup"].forEach((type) => {
        try {
          const Ctor = type.startsWith("pointer") && typeof PointerEvent !== "undefined" ? PointerEvent : MouseEvent;
          btn.dispatchEvent(new Ctor(type, opts));
        } catch {
          // Synthetic pointer events are best-effort; click() still runs.
        }
      });
      if (typeof btn.click === "function") {
        btn.click();
      } else {
        btn.dispatchEvent(new MouseEvent("click", opts));
      }
    } catch (err) {
      console.warn("[PPLX Obsidian Exporter] Toggle click failed:", err, btn);
    }
  }

  async function expandAllPrompts() {
    const MAX_ROUNDS = 6;
    const allClicked = new Set();
    const expandRegex = /show\s*(?:\d+\s*)?more|more\s*queries|show\s*queries|show\s*previous|view\s*more|read\s*more|expand/i;
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const toggles = findToggleButtons(expandRegex).sort(docOrder);
      const fresh = toggles.filter((btn) => !allClicked.has(btn));
      console.log(
        `[PPLX Obsidian Exporter] Expand round ${round + 1}: found ${toggles.length} toggle(s), ${fresh.length} new.`,
        fresh
      );
      if (fresh.length === 0) {
        break;
      }
      fresh.forEach((btn) => {
        allClicked.add(btn);
        clickToggle(btn);
      });
      await new Promise((r) => setTimeout(r, 250));
    }
    return [...allClicked];
  }

  function collapseAllPrompts() {
    findToggleButtons("show less").forEach((btn) => clickToggle(btn));
  }

  const TURN_DIVIDER_RE = /\n[ \t]*---[ \t]*\n+(?=(?:```.*\n)?#\s)/g;

  function stripAllWS(s) {
    return (s || "").replace(/\s+/g, "");
  }

  function stripHtmlTags(text) {
    return (text || "").replace(/<\/?q>/gi, "");
  }

  function stripForMatch(text) {
    return stripHtmlTags(text || "")
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "");
  }

  function checkPromptMatch(domText, targetText, originalTitle) {
    if (!domText || !targetText) return false;
    const domStripped = stripForMatch(domText);
    const targetStripped = stripForMatch(targetText);

    // 1. Exact match
    if (domStripped === targetStripped) return true;

    // 2. DOM text is a prefix of target (e.g. DOM is truncated at the end)
    if (targetStripped.startsWith(domStripped) && domStripped.length >= 15) return true;

    // 3. Target is a prefix of DOM text (e.g. DOM text has extra suffix)
    if (domStripped.startsWith(targetStripped)) return true;

    // 4. Quote-based matching: if originalTitle contains a quote,
    // we check if the DOM text contains/ends with the user-typed non-quoted part.
    if (originalTitle && originalTitle.includes("<q>")) {
      const nonQuoted = originalTitle.replace(/<q>[\s\S]*?<\/q>/g, "").trim();
      const nonQuotedTarget = stripForMatch(nonQuoted);
      if (nonQuotedTarget && nonQuotedTarget.length >= 10) {
        if (domStripped.endsWith(nonQuotedTarget) || domStripped.includes(nonQuotedTarget)) {
          return true;
        }
      }
    }

    return false;
  }

  function unwrapFencedHeading(text) {
    let trimmed = (text || "").trim();
    if (trimmed.startsWith("```")) {
      // 1. Try greedy match when full string is wrapped in backticks (safely preserving nested code blocks)
      let match = trimmed.match(/^```(\S*)\r?\n([\s\S]*)\r?\n```$/);
      if (match) {
        const inside = match[2].trim();
        if (inside.startsWith("#")) {
          return inside;
        }
      }

      // 2. Try matching leading fenced heading block followed by trailing text (skipping inner code blocks inside unclosed <q> tags)
      const lines = trimmed.split("\n");
      let fenceEndIdx = -1;
      for (let i = 1; i < lines.length; i++) {
        if (lines[i].trim().startsWith("```")) {
          const candidateInside = lines.slice(1, i).join("\n").trim();
          if (candidateInside.startsWith("#")) {
            if (candidateInside.includes("<q>") && !candidateInside.includes("</q>")) {
              continue; // skip inner code blocks inside <q>...</q>
            }
            fenceEndIdx = i;
            break;
          }
        }
      }

      if (fenceEndIdx !== -1) {
        const inside = lines.slice(1, fenceEndIdx).join("\n").trim();
        const rest = lines.slice(fenceEndIdx + 1).join("\n").trim();
        return rest ? `${inside}\n\n${rest}` : inside;
      }

      // 3. Fallback: match without closing backticks (e.g. unclosed fence at EOF)
      match = trimmed.match(/^```(\S*)\r?\n([\s\S]*)$/);
      if (match) {
        const inside = match[2].trim();
        if (inside.startsWith("#")) {
          return inside;
        }
      }
    }
    return trimmed;
  }


  function buildComparableWithMap(text, literal = false) {
    let stripped = "";
    const map = [];
    const characterPattern = literal ? /[\p{L}\p{N}\p{M}]/u : /[a-zA-Z0-9]/;
    let i = 0;
    while (i < text.length) {
      if (!literal && text[i] === '<') {
        const closeIdx = text.indexOf('>', i);
        if (closeIdx !== -1) {
          i = closeIdx + 1;
          continue;
        }
      }
      const c = String.fromCodePoint(text.codePointAt(i));
      if (characterPattern.test(c)) {
        const lower = c.toLowerCase();
        stripped += lower;
        for (let j = 0; j < lower.length; j++) map.push(i);
      }
      i += c.length;
    }
    return { stripped, map };
  }

  function containsAiResponse(el) {
    if (!el) return false;
    const isQuery = el.closest(".group\\/query");
    if (isQuery) {
      return false;
    }
    if (el.querySelector(".prose, .markdown")) {
      return true;
    }
    const buttons = el.querySelectorAll("button, [role='button']");
    for (const btn of buttons) {
      const aria = (btn.getAttribute("aria-label") || "").toLowerCase();
      const text = (btn.textContent || "").toLowerCase();
      if (
        aria.includes("rewrite") || text.includes("rewrite") ||
        aria.includes("copy answer") || text.includes("copy answer") ||
        aria.includes("view sources") || text.includes("view sources")
      ) {
        return true;
      }
    }
    return false;
  }

  function getThreadMessagesFromReact() {
    // --- Helper: check if an array looks like a thread messages list ---
    function isMessagesArray(arr) {
      if (!Array.isArray(arr) || arr.length === 0) return false;
      const sample = arr[0];
      if (!sample || typeof sample !== "object") return false;
      const keys = Object.keys(sample);
      return keys.includes("query") || keys.includes("query_str") ||
             keys.includes("answer") || keys.includes("role") ||
             keys.includes("message") || keys.includes("messageBlocks") ||
             keys.includes("is_user");
    }

    // --- Helper: recursively search a plain JS object tree for a messages array ---
    function deepSearch(obj, depth, visited) {
      if (depth > 12 || !obj || typeof obj !== "object" || visited.has(obj)) return null;
      if (obj === window || obj instanceof Node) return null;
      visited.add(obj);
      if (isMessagesArray(obj)) return obj;
      if (!Array.isArray(obj)) {
        if (Array.isArray(obj.messageBlocks) && isMessagesArray(obj.messageBlocks)) return obj.messageBlocks;
        if (Array.isArray(obj.messages) && isMessagesArray(obj.messages)) return obj.messages;
      }
      const keys = Array.isArray(obj) ? obj.map((_, i) => i) : Object.keys(obj);
      for (const k of keys) {
        try {
          const val = obj[k];
          if (val && typeof val === "object") {
            const r = deepSearch(val, depth + 1, visited);
            if (r) return r;
          }
        } catch {
          // React state may expose throwing accessors.
        }
      }
      return null;
    }

    // ===============================================================
    // Strategy 1: Walk the React Fiber tree via child/sibling and
    //             inspect every hook's memoizedState for each fiber.
    // ===============================================================
    let rootFiber = null;
    const nextEl = document.getElementById("__next") || document.body;
    for (const key in nextEl) {
      if (key.startsWith("__reactContainer$") || key.startsWith("__reactFiber$")) {
        rootFiber = nextEl[key];
        break;
      }
    }

    if (rootFiber) {
      // Walk up to the true root fiber (the HostRoot)
      let hostRoot = rootFiber;
      while (hostRoot.return) hostRoot = hostRoot.return;

      const fiberVisited = new Set();
      let fiberResult = null;
      let fibersScanned = 0;

      function scanHooks(fiber) {
        // Walk the hooks linked list on this fiber
        let hook = fiber.memoizedState;
        let hookIdx = 0;
        while (hook && typeof hook === "object" && hookIdx < 50) {
          hookIdx++;
          // For useSyncExternalStore / useState / useReducer, the value lives in
          // hook.memoizedState.  It could be the messages array directly, or an
          // object/array wrapping it.
          const val = hook.memoizedState;
          if (val && typeof val === "object") {
            const visited = new Set();
            const r = deepSearch(val, 0, visited);
            if (r) return r;
          }
          // Also check queue.lastRenderedState (useState/useReducer)
          if (hook.queue && hook.queue.lastRenderedState) {
            const visited = new Set();
            const r = deepSearch(hook.queue.lastRenderedState, 0, visited);
            if (r) return r;
          }
          hook = hook.next;
        }
        // For class components, check stateNode.state
        if (fiber.stateNode && typeof fiber.stateNode === "object" && fiber.stateNode.state) {
          const visited = new Set();
          const r = deepSearch(fiber.stateNode.state, 0, visited);
          if (r) return r;
        }
        return null;
      }

      function walkFiber(fiber) {
        if (!fiber || fiberVisited.has(fiber) || fiberResult) return;
        fiberVisited.add(fiber);
        fibersScanned++;
        if (fibersScanned > 5000) return; // safety cap

        fiberResult = scanHooks(fiber);
        if (fiberResult) return;

        walkFiber(fiber.child);
        if (fiberResult) return;
        walkFiber(fiber.sibling);
      }

      walkFiber(hostRoot);

      if (fiberResult) {
        return simplifyMessages(fiberResult);
      }
    }

    // ===============================================================
    // Strategy 2: Check window.__NEXT_DATA__ for SSR-delivered thread data.
    // ===============================================================
    try {
      if (window.__NEXT_DATA__) {
        const visited = new Set();
        const r = deepSearch(window.__NEXT_DATA__, 0, visited);
        if (r) return simplifyMessages(r);
      }
    } catch {
      // SSR data is optional and may be inaccessible.
    }

    // ===============================================================
    // Strategy 3: Scan window-level properties for Zustand stores.
    //             A Zustand store has .getState() returning an object.
    // ===============================================================
    try {
      const windowKeys = Object.getOwnPropertyNames(window);
      for (const wk of windowKeys) {
        try {
          const wv = window[wk];
          if (wv && typeof wv === "object" && typeof wv.getState === "function") {
            const state = wv.getState();
            if (state && typeof state === "object") {
              const visited = new Set();
              const r = deepSearch(state, 0, visited);
              if (r) {
                return simplifyMessages(r);
              }
            }
          }
        } catch {
          // Ignore inaccessible window-level stores.
        }
      }
    } catch {
      // Window property enumeration is best-effort.
    }

    return null;
  }

  function simplifyMessages(foundMessages) {
    try {
      const simplified = foundMessages.map(msg => {
        if (!msg) return null;
        const textVal = msg.query_str || msg.query || msg.text || msg.content || "";
        const nestedQuery = msg.query && (typeof msg.query === "object" ? (msg.query.text || msg.query.query_str || "") : "");
        const nestedContent = msg.content && (typeof msg.content === "object" ? (msg.content.text || "") : "");
        return {
          query_str: (typeof textVal === "string" ? textVal : "") || 
                     (typeof nestedQuery === "string" ? nestedQuery : "") || 
                     (typeof nestedContent === "string" ? nestedContent : "") || 
                     null
        };
      });
      console.log("[PPLX Obsidian Exporter] Extracted simplified messages:", simplified);
      return simplified;
    } catch (e) {
      console.error("Error simplifying messages:", e);
      return null;
    }
  }

  function getPromptTextFromMsg(msg) {
    if (!msg || typeof msg !== "object") return null;
    if (typeof msg.query_str === "string") return msg.query_str;
    if (typeof msg.query === "string") return msg.query;
    if (msg.query && typeof msg.query === "object") {
      if (typeof msg.query.text === "string") return msg.query.text;
      if (typeof msg.query.query === "string") return msg.query.query;
    }
    if (typeof msg.text === "string") return msg.text;
    if (typeof msg.content === "string") return msg.content;
    if (msg.content && typeof msg.content === "object" && typeof msg.content.text === "string") return msg.content.text;
    return null;
  }

  function findReactMessageForChunk(reactMsgs, title, turnNum) {
    if (!reactMsgs || !title) return null;
    const target = stripForMatch(title);
    console.log(
      `[PPLX Diag] Turn ${turnNum}: findReactMessageForChunk — reactMsgs.length=${reactMsgs.length}, target(len=${target.length})="${target.slice(0, 60)}"`
    );

    const directMsg = reactMsgs[turnNum - 1];
    if (directMsg) {
      const pText = getPromptTextFromMsg(directMsg);
      console.log(
        `[PPLX Diag] Turn ${turnNum}: direct index [${turnNum - 1}] pText(len=${pText ? pText.length : 0})="${(pText || "").slice(0, 80)}"`
      );
      if (pText && checkPromptMatch(pText, title, title)) {
        console.log(`[PPLX Diag] Turn ${turnNum}: MATCHED via direct index [${turnNum - 1}].`);
        return directMsg;
      }
    } else {
      console.log(`[PPLX Diag] Turn ${turnNum}: no reactMsgs entry at direct index [${turnNum - 1}].`);
    }

    for (let mi = 0; mi < reactMsgs.length; mi++) {
      const msg = reactMsgs[mi];
      const pText = getPromptTextFromMsg(msg);
      if (pText && checkPromptMatch(pText, title, title)) {
        console.log(
          `[PPLX Diag] Turn ${turnNum}: MATCHED via full-array scan at index [${mi}] (expected [${turnNum - 1}]). pText(len=${pText.length})="${pText.slice(0, 80)}"`
        );
        return msg;
      }
    }
    console.log(`[PPLX Diag] Turn ${turnNum}: NO react message matched title at all. Falling back to DOM strategy.`);
    return null;
  }

  function findPromptElement(titleText, afterNode, turnNum) {
    const target = stripForMatch(titleText);
    if (!target) return null;

    const root = getSearchRoot();

    // Log all query elements found by CSS selector
    const queryEls = [...root.querySelectorAll(".group\\/query")];

    if (turnNum !== undefined && queryEls[turnNum - 1]) {
      const el = queryEls[turnNum - 1];
      const text = el.textContent || "";
      if (checkPromptMatch(text, titleText, titleText)) {
        console.log(`[PPLX Obsidian Exporter] Turn ${turnNum}: matched query container via index.`);
        return el;
      }
    }

    // Fallback to text candidate scanning
    const candidates = [...root.querySelectorAll("div, p, span, section, article")];

    let bestEl = null;
    for (const el of candidates) {
      if (afterNode) {
        const pos = afterNode.compareDocumentPosition(el);
        if (!(pos & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
      }

      // Skip candidates that live inside the AI response body (e.g. an echoed
      // heading that repeats the query verbatim). The query bubble is never
      // rendered inside the response's prose/markdown container, so matching
      // text found there is always a false positive that would swallow part
      // of the AI response into the "prompt" text.
      if (el.closest(".prose, .markdown")) continue;

      const text = el.textContent || "";
      if (checkPromptMatch(text, titleText, titleText)) {
        if (!bestEl || bestEl.contains(el)) {
          bestEl = el;
        }
      }
    }

    if (bestEl) {
      let current = bestEl;
      while (current && current.parentElement && current.parentElement !== root) {
        const hasAi = containsAiResponse(current.parentElement);
        if (hasAi) {
          break; // Stop climbing if parent wraps both prompt and response
        }
        current = current.parentElement;
      }
      bestEl = current;
    }

    return bestEl;
  }

  // Perplexity renders per-turn UI chrome (a timestamp badge, a "Completed N
  // steps"/"Searching ..."/"Checking ..." research-trace summary, and/or a
  // trailing "N sources" badge) inside the SAME DOM container as the user's
  // query text. None of that is text the user typed, but a plain
  // `.textContent` read slurps it in right after the real prompt, which
  // corrupts every downstream comparison against the markdown title/body
  // (confirmed via [PPLX Diag] logging: every turn's domPromptText ended in
  // one of these patterns, e.g. "...saftety2:55 PM\n\nSearching public
  // safety data" or "...road networks\n\n23 sources"). Truncate at the
  // earliest such marker so only the genuine typed prompt remains.
  function stripTrailingStatusChrome(text) {
    if (!text) return text;
    // All three patterns are anchored to the END of the string (`$`).
    // These previously matched anywhere in the text and took the
    // EARLIEST match, which truncated real prompt prose containing an
    // ordinary clock time ("what happened at 9:30 AM") or the phrase
    // "completed N steps" used in conversation, not as UI chrome. Only a
    // TRAILING occurrence is ever actual chrome.
    const patterns = [
      // Timestamp badge, e.g. "2:39 PM". No leading \b: Perplexity
      // concatenates this directly against the query text with no
      // separator (e.g. "...saftety2:55 PM"), so there is no word
      // boundary between the trailing letter and the leading digit.
      /\d{1,2}:\d{2}\s*(?:AM|PM)\s*$/i,
      /\bCompleted\s+\d+\s+steps?\s*$/i, // research-trace summary
      /\n\s*\d+\s+sources?\s*$/i, // trailing source-count badge
    ];
    let cutIdx = -1;
    for (const p of patterns) {
      const m = p.exec(text);
      if (m && (cutIdx === -1 || m.index < cutIdx)) {
        cutIdx = m.index;
      }
    }
    if (cutIdx === -1) return text;
    console.log(
      `[PPLX Diag] stripTrailingStatusChrome: truncating at idx=${cutIdx}, removed="${text.slice(cutIdx, cutIdx + 60)}..."`
    );
    return text.slice(0, cutIdx).trim();
  }

  function getCleanText(el) {
    if (!el) return "";
    let text = el.textContent || "";
    text = text.replace(/Show\s*(more|less)/gi, "");
    // Anchored to the end: this is a toggle LABEL that gets glued onto the
    // real prompt text (e.g. "...education.Read less" / "...Read more").
    // An unanchored/global replace would also delete a legitimate
    // occurrence of the phrase "read more" inside the user's own prompt
    // (e.g. "Read more about X and summarize").
    text = text.replace(/\s*Read\s*more\s*$/i, "");
    text = stripTrailingStatusChrome(text);
    return text.trim();
  }

  // Matches Perplexity's research-trace/status UI text — the kind of
  // thing that ends up glued onto domPromptText from a separate DOM
  // sibling that stripTrailingStatusChrome() (which only sees one node at
  // a time) can't reach. Deliberately narrow: only recognizable status
  // shapes (gerund research-action phrases, "N sources" badges, step-trace
  // summaries, bare timestamps) count, so ordinary multi-line prompt text
  // that happens to start with the title is never misclassified as chrome.
  const STATUS_CHROME_RE = new RegExp(
    "^(?:" +
      "\\d+\\s+sources?" + // "23 sources"
      "|completed\\s+\\d+\\s+steps?" + // "Completed 2 steps"
      "|\\d{1,2}:\\d{2}\\s*(?:AM|PM)" + // "2:55 PM"
      // Research-status phrase, e.g. "Searching public safety data",
      // "Checking traffic-car statistics". Deliberately narrow: capped
      // length and NO sentence-terminating punctuation (`.`, `?`, `!`,
      // `,`, `;`, `:`), so a real prompt continuation that happens to
      // start with one of these common verbs (e.g. "Looking at 2024 data
      // only, which state is cheaper?" or "Reading level should stay
      // simple and keep it under 400 words.") is never misclassified as
      // chrome — genuine Perplexity status lines are short noun-phrase
      // fragments with no punctuation, never full sentences.
      "|(?:searching|checking|reading|analyzing|researching|browsing|looking|gathering|verifying|reviewing|comparing|calculating|summarizing|investigating|examining|scanning|querying|fetching|retrieving|compiling|collecting|cross[- ]?checking|double[- ]?checking|pulling)\\b[^\\n.?!,;:]{0,60}" +
      ")\\s*$",
    "i"
  );

  /**
   * True when domPromptText is exactly `title` followed by a trailing
   * remainder that matches a known UI-chrome shape (whitespace-flexibly
   * matched, so differences in blank lines between title and the DOM text
   * don't matter). Used to decide whether it's safe to trust the title as
   * the full prompt even though domPromptText != title verbatim.
   */
  function isKnownStatusChromeSuffix(title, domPromptText) {
    if (!title || !domPromptText) return false;
    const escapedTitle = title.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s*");
    const prefixRe = new RegExp("^\\s*" + escapedTitle, "i");
    const m = prefixRe.exec(domPromptText);
    if (!m) return false;
    const rawSuffix = domPromptText.slice(m[0].length).trim();
    if (!rawSuffix) return false;
    // The suffix is frequently MULTIPLE chrome fragments from separate DOM
    // siblings joined with a blank line — e.g. a "Checking ..." research
    // step summary followed by a "N sources" badge (confirmed via [PPLX
    // Diag] sibling-level logging: sibling[1]="Checking the claim about
    // Roman and modern road networks", sibling[2]="23 sources"). Testing
    // the whole suffix as one string against STATUS_CHROME_RE fails
    // because its gerund alternative stops at the first newline. Instead,
    // split on blank lines and require every resulting segment to
    // independently match a known chrome shape.
    const segments = rawSuffix
      .split(/\n\s*\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (segments.length === 0) return false;
    return segments.every((seg) => STATUS_CHROME_RE.test(seg));
  }

  function getFullPromptTextAndResponseStart(el) {
    if (!el) return { promptText: "", responseStartText: "" };

    const isQueryContainer = el.classList.contains("group/query") || el.matches(".group\\/query");

    let responseStartText = "";
    
    function extractResponseStart(responseEl) {
      if (!responseEl) return "";
      // Grab the first significant chunk of text from the AI response to use as an anchor
      const proseNode = responseEl.classList.contains("prose") ? responseEl : responseEl.querySelector(".prose") || responseEl;
      return getCleanText({ textContent: proseNode.textContent || "" });
    }

    if (isQueryContainer) {
      const clean = getCleanText(el);
      if (el.nextElementSibling) {
        responseStartText = extractResponseStart(el.nextElementSibling);
      }
      return { promptText: clean, responseStartText };
    }

    const textParts = [];
    let sib = el;
    while (sib) {
      const hasAi = containsAiResponse(sib);
      if (hasAi) {
        responseStartText = extractResponseStart(sib);
        break; // Stop if we hit the AI response element or container
      }
      const text = getCleanText(sib);
      if (text) {
        textParts.push(text);
      }
      sib = sib.nextElementSibling;
    }
    const promptText = textParts.join("\n\n").trim();
    return { promptText, responseStartText };
  }

  function findBibliographyStart(text, fromIdx) {
    const spanRe = /<span style="display:none">/;
    const footnoteRe = /\n\s*\[\^[^\]]+\]:\s/;
    const rest = text.slice(fromIdx);
    const spanMatch = spanRe.exec(rest);
    const footnoteMatch = footnoteRe.exec(rest);
    const candidates = [];
    if (spanMatch) candidates.push(fromIdx + spanMatch.index);
    if (footnoteMatch) candidates.push(fromIdx + footnoteMatch.index);
    return candidates.length > 0 ? Math.min(...candidates) : -1;
  }

  function splitSources(responsePart) {
    const bibStart = findBibliographyStart(responsePart, 0);
    if (bibStart === -1) {
      return { body: responsePart.trim(), sources: "" };
    }
    const body = responsePart.slice(0, bibStart).trim();
    const sources = responsePart.slice(bibStart)
      .replace(/<span style="display:none">[\s\S]*?<\/span>/g, "")
      .replace(/<div align="center">\s*⁂\s*<\/div>/g, "")
      .trim();
    return { body, sources };
  }

  function findPromptEnd(strippedBody, strippedDomPrompt) {
    // 1. Try matching the entire stripped prompt
    const idx = strippedBody.indexOf(strippedDomPrompt);
    if (idx !== -1) {
      return idx + strippedDomPrompt.length;
    }

    // 2. Try matching trailing suffixes of the prompt to be robust against markdown formatting differences
    const suffixLens = [40, 30, 20, 15, 12, 10, 8];
    for (const len of suffixLens) {
      if (strippedDomPrompt.length >= len) {
        const suffix = strippedDomPrompt.slice(-len);
        const sIdx = strippedBody.indexOf(suffix);
        if (sIdx !== -1) {
          console.log(`[PPLX Obsidian Exporter] Matched prompt end using trailing suffix of length ${len}: "${suffix}"`);
          return sIdx + len;
        }
      }
    }

    return -1;
  }

  function findResponseStart(strippedBody, strippedDomResponseStart) {
    if (!strippedDomResponseStart || strippedDomResponseStart.length < 15) return -1;
    
    // 1. Try matching the entire start snippet
    const idx = strippedBody.indexOf(strippedDomResponseStart);
    if (idx !== -1) return idx;

    // 2. Try matching leading prefixes of the AI response
    const prefixLens = [60, 40, 30, 20, 15];
    for (const len of prefixLens) {
      if (strippedDomResponseStart.length >= len) {
        const prefix = strippedDomResponseStart.slice(0, len);
        const sIdx = strippedBody.indexOf(prefix);
        if (sIdx !== -1) {
          console.log(`[PPLX Obsidian Exporter] Matched response start using leading prefix of length ${len}: "${prefix}"`);
          return sIdx;
        }
      }
    }
    return -1;
  }

  function splitPromptFromResponse(chunkText, domPromptText, domResponseStartText, turnNum, title) {
    const { body: chunkBody, sources } = splitSources(chunkText);

    const headingMatch = chunkBody.match(/^#{1,6}[^\n]*\n+/);
    const startIdx = headingMatch ? headingMatch[0].length : 0;
    const bodyContent = chunkBody.slice(startIdx);

    const domPromptStripped = stripAllWS(stripHtmlTags(domPromptText));
    const titleStripped = stripAllWS(stripHtmlTags(title || ""));
    console.log(
      `[PPLX Diag] Turn ${turnNum}: splitPromptFromResponse — domPromptText(len=${domPromptText.length})="${domPromptText.slice(0, 60)}"...${domPromptText.slice(-40)}", title(len=${(title || "").length})="${(title || "").slice(0, 60)}"`
    );
    console.log(
      `[PPLX Diag] Turn ${turnNum}: domPromptStripped.length=${domPromptStripped.length}, titleStripped.length=${titleStripped.length}, equal=${domPromptStripped === titleStripped}`
    );
    // Perplexity's own H1 heading is generated verbatim from the user's
    // typed query, so domPromptText should always start with it. In
    // practice domPromptText frequently has a research-trace status line
    // ("Searching ...", "Checking ...") or a "N sources" badge glued on
    // after the real prompt text, living in a separate DOM node that
    // stripTrailingStatusChrome() (applied per sibling) can't see. Rather
    // than accepting ANY short trailing remainder as chrome — which would
    // also wrongly discard real multi-line prompt content that merely
    // starts with the title (e.g. "Explain links\n\nGo to Google to
    // search.") — require the remainder to actually match a known chrome
    // shape: a gerund research-status phrase, a source-count badge, a
    // step-trace summary, or a timestamp.
    const isTitlePlusChrome = titleStripped && isKnownStatusChromeSuffix(title, domPromptText);
    if (isTitlePlusChrome) {
      console.log(
        `[PPLX Diag] Turn ${turnNum}: domPromptText is title + a recognized UI-chrome suffix — treating as title-plus-chrome fast path.`
      );
    }

    const checkPromptMatch = (domPrompt, titleText, fullPromptText) => {
      if (!domPrompt || !titleText) return false;
      const cleanDom = domPrompt.toLowerCase().replace(/[^a-z0-9]/g, "");
      const cleanTitle = titleText.toLowerCase().replace(/[^a-z0-9]/g, "");
      const cleanFull = fullPromptText.toLowerCase().replace(/[^a-z0-9]/g, "");

      if (cleanDom.length === 0) return false;

      // Handle typical UI artifacts by checking if the DOM text starts with the title,
      // and any extra text is short and likely UI chrome (e.g., "completed 12 steps")
      if (cleanDom.startsWith(cleanTitle)) {
        const extraText = cleanDom.slice(cleanTitle.length);
        if (extraText.length < 50) {
          // Generous allowance for UI chrome
          return true;
        }
      }

      // Check if the DOM matches the start of the full prompt exactly
      if (cleanFull && cleanFull.startsWith(cleanDom)) {
        return true;
      }

      return false;
    };

    const isFuzzyMatch = titleStripped && checkPromptMatch(domPromptText, title, title) && !domPromptText.includes("\n");

    if (!chunkBody.startsWith("```") && titleStripped && (domPromptStripped === titleStripped || isTitlePlusChrome || isFuzzyMatch)) {
      console.log(`[PPLX Obsidian Exporter] Turn ${turnNum}: fast path — title equals/fuzzy-matches DOM prompt (or title + trailing UI chrome).`);
      let promptPart = chunkBody.slice(0, startIdx).trim();
      promptPart = unwrapFencedHeading(promptPart);
      return {
        prompt: promptPart,
        response: bodyContent.trim(),
        sources
      };
    }

    const { stripped: strippedBody, map: bodyMap } = buildComparableWithMap(chunkBody);
    let originalEndIdx = -1;

    // --- NEW STRATEGY: Try anchoring to the AI Response Start ---
    const strippedDomResponseStart = stripForMatch(domResponseStartText);
    const responseStartStrippedIdx = findResponseStart(strippedBody, strippedDomResponseStart);

    if (responseStartStrippedIdx !== -1) {
      console.log(`[PPLX Diag] Turn ${turnNum}: Successfully anchored to AI response start.`);
      originalEndIdx = bodyMap[responseStartStrippedIdx];
    } else {
      console.log(`[PPLX Diag] Turn ${turnNum}: Failed to anchor to AI response start. Falling back to prompt end search.`);
      
      // --- FALLBACK STRATEGY: Anchor to Prompt End ---
      let strippedDomPrompt = stripForMatch(domPromptText);
      let promptEndStrippedIdx = findPromptEnd(strippedBody, strippedDomPrompt);

      if (promptEndStrippedIdx === -1 && isFuzzyMatch) {
        console.log(`[PPLX Diag] Turn ${turnNum}: domPromptText failed in findPromptEnd, trying title instead due to fuzzy match.`);
        const strippedTitle = stripForMatch(title);
        promptEndStrippedIdx = findPromptEnd(strippedBody, strippedTitle);
      }

      if (promptEndStrippedIdx === -1) {
        console.warn(`[PPLX Obsidian Exporter] Turn ${turnNum}: strippedDomPrompt not found in strippedBody.`);
        return null;
      }

      originalEndIdx = bodyMap[promptEndStrippedIdx - 1] + 1;

      // Mid-word split detection (indicates DOM scraper swallowed AI response)
      const charBefore = originalEndIdx > 0 ? chunkBody[originalEndIdx - 1] : "";
      const charAfter = originalEndIdx < chunkBody.length ? chunkBody[originalEndIdx] : "";
      if (/[a-zA-Z0-9]/.test(charBefore) && /[a-zA-Z0-9]/.test(charAfter)) {
        console.warn(`[PPLX Obsidian Exporter] Turn ${turnNum}: Split landed mid-word ("${charBefore}|${charAfter}"). DOM scraper likely swallowed AI response. Falling back to title-based split.`);
        const strippedTitle = stripForMatch(title);
        const titleEndIdx = findPromptEnd(strippedBody, strippedTitle);
        if (titleEndIdx !== -1) {
          originalEndIdx = bodyMap[titleEndIdx - 1] + 1;
          console.log(`[PPLX Diag] Turn ${turnNum}: title-based split placed originalEndIdx at ${originalEndIdx}.`);
        }
      }
    }

    // Scan forward or backward to ensure we land on a clean boundary
    const remainingText = chunkBody.slice(originalEndIdx);
    const firstAlphanumRelIdx = remainingText.search(/[a-zA-Z0-9]/);
    const splitIdx = firstAlphanumRelIdx === -1 ? originalEndIdx : originalEndIdx + firstAlphanumRelIdx;

    let promptPart = chunkBody.slice(0, splitIdx).trim();
    const responsePart = chunkBody.slice(splitIdx).trim();

    if (!promptPart || !responsePart) {
      console.warn(`[PPLX Obsidian Exporter] Turn ${turnNum}: split yielded empty prompt or response.`);
      return null;
    }

    promptPart = unwrapFencedHeading(promptPart);

    return {
      prompt: promptPart,
      response: responsePart,
      sources
    };
  }

  function splitPromptFromResponseFallback(chunkText, turnNum) {
    const { body: chunkBody, sources } = splitSources(chunkText);
    const paragraphs = chunkBody.split(/\n\s*\n/);
    if (paragraphs.length <= 1) {
      let promptPart = chunkBody;
      promptPart = unwrapFencedHeading(promptPart);
      return { prompt: promptPart, response: "", sources };
    }

    const citationRegex = new RegExp(`\\[\\^(?:${turnNum}_)?\\d+\\]`);
    let firstResponseParaIdx = -1;

    for (let i = 0; i < paragraphs.length; i++) {
      const para = paragraphs[i].trim();
      if (!para) continue;
      if (i === 0) continue; // Paragraph 0 is the title heading

      if (citationRegex.test(para) || /^##+\s+\S/.test(para)) {
        firstResponseParaIdx = i;
        break;
      }
    }

    if (firstResponseParaIdx > 1) {
      // Walk backwards to consume plain text paragraphs as part of the response,
      // but only if the title heading (paragraphs[0]) is not a short instruction
      // (length < 45) which typically indicates a multi-paragraph prompt layout.
      const titleClean = paragraphs[0].replace(/^#+\s+/, "").trim();
      if (titleClean.length >= 45) {
        while (firstResponseParaIdx > 1) {
          const prevPara = paragraphs[firstResponseParaIdx - 1].trim();
          // If the previous paragraph is a code block, we stop, as it's likely part of the prompt.
          if (prevPara.startsWith("```")) {
            break;
          }
          firstResponseParaIdx--;
        }
      }
    }

    let promptPart;
    let responsePart;

    if (firstResponseParaIdx !== -1) {
      promptPart = paragraphs.slice(0, firstResponseParaIdx).join("\n\n").trim();
      responsePart = paragraphs.slice(firstResponseParaIdx).join("\n\n").trim();
      console.log(`[PPLX Obsidian Exporter] Turn ${turnNum}: fallback split via citation/heading match at paragraph ${firstResponseParaIdx}`);
    } else {
      // Default fallback if no citations or subheadings found: split after first paragraph
      promptPart = paragraphs[0].trim();
      responsePart = paragraphs.slice(1).join("\n\n").trim();
    }

    promptPart = unwrapFencedHeading(promptPart);

    return { prompt: promptPart, response: responsePart, sources };
  }

  function annotateConversation(fullText, toggles) {
    const chunks = fullText.split(TURN_DIVIDER_RE).filter((c) => c.trim().length > 0);
    console.log(`[PPLX Obsidian Exporter] Split into ${chunks.length} chunk(s) via TURN_DIVIDER_RE.`);

    const warnings = [];
    const out = [];
    let lastMatchedNode = null;

    let reactMsgs = null;
    try {
      reactMsgs = getThreadMessagesFromReact();
    } catch (err) {
      console.warn("[PPLX Obsidian Exporter] Error getting react messages:", err);
    }

    for (let idx = 0; idx < chunks.length; idx++) {
      const chunk = chunks[idx];
      const turnNum = idx + 1;
      const titleMatch = chunk.match(/^(?:```.*\n)?#\s+(.+?)\s*(?:\n|$)/);
      const title = titleMatch ? titleMatch[1].trim() : null;

      let split = null;
      let domEl = null;

      // 1. Try React messages state first (works for virtualized/collapsed/deleted turns)
      if (title && reactMsgs) {
        const msg = findReactMessageForChunk(reactMsgs, title, turnNum);
        if (msg) {
          const promptText = getPromptTextFromMsg(msg);
          if (promptText) {
            console.log(`[PPLX Obsidian Exporter] Turn ${turnNum}: found matching prompt text in React state (length=${promptText.length}).`);
            split = splitPromptFromResponse(chunk, promptText, "", turnNum, title);
            if (!split) {
              console.log(`[PPLX Diag] Turn ${turnNum}: React-derived promptText did NOT yield a split — falling through to DOM strategy.`);
            }
          } else {
            console.log(`[PPLX Diag] Turn ${turnNum}: React message matched but getPromptTextFromMsg returned null — falling through to DOM strategy.`);
          }
        }
      }

      let domPromptText = "";
      let domResponseStartText = "";

      if (!split && reactMsgs && reactMsgs.length > 0) {
        // Try React messages first
        const promptMsg = reactMsgs.find((m) => m.role === "user");
        const responseMsg = reactMsgs.find((m) => m.role === "ai" || m.role === "assistant" || m.role === "model");
        if (promptMsg && promptMsg.text) {
          domPromptText = promptMsg.text;
          console.log(`[PPLX Obsidian Exporter] Turn ${turnNum}: Used React message for prompt.`);
        }
        if (responseMsg && responseMsg.text) {
          domResponseStartText = responseMsg.text;
          console.log(`[PPLX Obsidian Exporter] Turn ${turnNum}: Used React message for responseStart.`);
        }
        if (domPromptText) {
          split = splitPromptFromResponse(chunk, domPromptText, domResponseStartText, turnNum, title);
        }
      }

      // 2. Fallback to DOM element scanning
      if (!split && title) {
        domEl = findPromptElement(title, lastMatchedNode, turnNum);

        console.log(
          `[PPLX Diag] Turn ${turnNum}: title="${title.slice(0, 80)}" domEl=${domEl ? "FOUND" : "NOT FOUND"}`
        );

        if (domEl) {
          const extracted = getFullPromptTextAndResponseStart(domEl);
          domPromptText = extracted.promptText;
          domResponseStartText = extracted.responseStartText;
          console.log(
            `[PPLX Diag] Turn ${turnNum}: extracted domPromptText(len=${domPromptText.length}), domResponseStartText(len=${domResponseStartText.length})`
          );

          // getFullPromptText can legitimately come back empty: this happens
          // when the matched "prompt" element is itself already the AI
          // response wrapper (e.g. a search-style first turn with no
          // separate query bubble in the DOM, where the query text only
          // exists as the echoed heading inside the answer). In that case
          // there is no genuine query text to extract from the DOM at all,
          // so fall back to the heading text we already parsed from the
          // markdown itself — it is always correct and lets
          // splitPromptFromResponse take its exact-match fast path instead
          // of falling through to the much less reliable paragraph/citation
          // heuristic, which can misclassify the AI's own intro paragraph
          // as part of the prompt.
          if (!domPromptText) {
            console.log(`[PPLX Obsidian Exporter] Turn ${turnNum}: DOM prompt text was empty (matched element is itself the AI response) — using title text as the prompt instead.`);
            domPromptText = title;
          }

          split = splitPromptFromResponse(chunk, domPromptText, domResponseStartText, turnNum, title);
        }
      } else if (!title) {
        console.warn(`[PPLX Obsidian Exporter] Turn ${turnNum}: could not extract a title heading from chunk.`);
      }

      if (split) {
        console.log(
          `[PPLX Diag] Turn ${turnNum}: FINAL split — prompt tail(40)="...${split.prompt.slice(-40)}", response head(60)="${split.response.slice(0, 60)}..."`
        );
        if (domEl) {
          lastMatchedNode = domEl;
        }
        out.push(
          `<!-- PPLX-TURN ${turnNum} -->\n` +
          `<!-- PPLX-ROLE: prompt -->\n${split.prompt}\n\n` +
          `<!-- PPLX-ROLE: ai -->\n${split.response}\n\n` +
          `<!-- PPLX-ROLE: sources -->\n${split.sources || "(none)"}`
        );
      } else {
        console.log(`[PPLX Diag] Turn ${turnNum}: both react and DOM strategies failed to produce a split — using paragraph/citation fallback heuristic.`);
        const fallbackSplit = splitPromptFromResponseFallback(chunk, turnNum);
        if (fallbackSplit) {
          console.log(
            `[PPLX Diag] Turn ${turnNum}: FALLBACK split — prompt tail(40)="...${fallbackSplit.prompt.slice(-40)}", response head(60)="${fallbackSplit.response.slice(0, 60)}..."`
          );
          out.push(
            `<!-- PPLX-TURN ${turnNum} -->\n` +
            `<!-- PPLX-ROLE: prompt -->\n${fallbackSplit.prompt}\n\n` +
            `<!-- PPLX-ROLE: ai -->\n${fallbackSplit.response}\n\n` +
            `<!-- PPLX-ROLE: sources -->\n${fallbackSplit.sources || "(none)"}`
          );
        } else {
          warnings.push(turnNum);
          out.push(
            `<!-- PPLX-TURN ${turnNum} -->\n` +
            `<!-- PPLX-ROLE: unknown (prompt/response boundary not detected) -->\n${chunk.trim()}`
          );
        }
      }
    }

    return { text: out.join("\n\n"), warnings };
  }

  function parseSessionApiAnswer(entry, allowMissing = false) {
    const steps = JSON.parse(entry.text);
    const serialized = Array.isArray(steps) && steps.at(-1)?.content?.answer;
    if (typeof serialized !== "string") {
      if (allowMissing) return undefined;
      throw new Error("Session answer data is unavailable or unsupported.");
    }
    return JSON.parse(serialized);
  }

  function sessionTurnsFromResults(results) {
    if (!Array.isArray(results) || results.length === 0 || results.length > 1000) {
      throw new Error("Session conversation data is unavailable or unsupported.");
    }
    const ids = new Set();
    return results.map((entry, index) => {
      let response, sources, imageUrl, imageDescriptions;
      let canceled = false;
      const apiRecord = entry.status === "completed" && typeof entry.text === "string";
      if (apiRecord) {
        const answer = parseSessionApiAnswer(entry);
        response = answer?.answer;
        sources = answer?.web_results;
      } else {
        const workflow = entry.blocks?.find((b) => b.workflow_block)?.workflow_block;
        const sourceBlock = entry.blocks?.find((b) => "web_result_block" in b);
        sources = sourceBlock ? sourceBlock.web_result_block?.web_results : [];
        const items = workflow?.steps?.flatMap((step) => step.items || []) || [];
        const answers = items.filter(
          (item) => item.type === "WORKFLOW_ITEM_TEXT" && item.variant === "answer"
        );
        if (entry.status === "COMPLETED" && workflow?.status === "WORKFLOW_CANCELED" && answers?.length === 0) {
          const assetBlock = entry.blocks?.find((b) => "unified_assets_block" in b);
          const assets = assetBlock?.unified_assets_block?.assets;
          const filename = Array.isArray(assets) && assets.length === 1 && assets[0]?.doc_file?.filename;
          if (typeof filename === "string" && filename.trim() && !/[\r\n]/.test(filename) &&
              Array.isArray(sources) && !sources.length) {
            response = `Writing to ${filename}`;
          } else {
            const title = workflow.steps?.at(-1)?.title;
            const goals = entry.blocks?.find((b) => b.plan_block)?.plan_block?.goals;
            if ((assetBlock && (!Array.isArray(assets) || assets.length)) ||
                typeof title !== "string" || !title.trim() || /[\r\n]/.test(title) ||
                !Array.isArray(goals) || !goals.some((goal) => goal?.description === title)) {
              throw new Error("Canceled session turn data is incomplete or unsupported.");
            }
            response = title;
          }
          canceled = true;
        } else if (entry.status === "COMPLETED" && workflow?.status === "WORKFLOW_COMPLETED" &&
            answers.length === 0 && items.length === 1) {
          const assets = entry.blocks?.find((b) => b.unified_assets_block)?.unified_assets_block?.assets;
          const references = items[0].payload?.sources_payload?.asset_uuids;
          const goals = entry.blocks?.find((b) => b.plan_block)?.plan_block?.goals;
          const asset = Array.isArray(assets) && assets.length === 1 ? assets[0] : null;
          const url = typeof asset?.generated_image?.url === "string" ?
            URL.parse(asset.generated_image.url) : null;
          const descriptions = Array.isArray(goals) ? new Set(goals.map((goal) => goal.description)) : new Set();
          imageDescriptions = [...new Set((workflow.steps || [])
            .map((step) => step.title)
            .filter((title) => typeof title === "string" && title.trim() &&
              !/[\r\n]/.test(title) && descriptions.has(title)))];
          if (!asset || typeof asset.uuid !== "string" || !Array.isArray(references) ||
              references.length !== 1 || references[0] !== asset.uuid ||
              !url || url.protocol !== "https:" || url.username || url.password ||
              !Array.isArray(sources) || sources.length || !imageDescriptions.length) {
            throw new Error("Generated image session data is incomplete or unsupported.");
          }
          response = imageDescriptions[0];
          imageUrl = url.href;
        } else if (entry.status !== "COMPLETED" || workflow?.status !== "WORKFLOW_COMPLETED" ||
            !answers?.length || answers.some((item) =>
              typeof item.payload?.text_payload?.text !== "string" ||
              item.payload.text_payload.is_streaming)) {
          // Structural evidence only: never log conversation text or asset names.
          const category = (value, allowed) => allowed.includes(value) ? value :
            value === undefined ? "missing" : "other";
          console.error("[PPLX Session Shape] " + JSON.stringify({
            version: SCRIPT_VERSION,
            turn: index + 1,
            entryStatus: category(entry.status, ["COMPLETED", "IN_PROGRESS", "FAILED"]),
            workflowStatus: category(workflow?.status,
              ["WORKFLOW_COMPLETED", "WORKFLOW_CANCELED", "WORKFLOW_IN_PROGRESS", "WORKFLOW_FAILED"]),
            workflowPresent: !!workflow,
            stepCount: workflow?.steps?.length || 0,
            itemCount: items.length,
            answerCount: answers.length,
            items: items.slice(-8).map((item) => ({
              type: category(item.type, ["WORKFLOW_ITEM_TEXT", "WORKFLOW_ITEM_TOOL"]),
              variant: category(item.variant, ["answer", "markdown", "final_answer", "text"]),
              payloadType: typeof item.payload,
              textPayloadType: typeof item.payload?.text_payload,
              textType: typeof item.payload?.text_payload?.text,
              streaming: typeof item.payload?.text_payload?.is_streaming === "boolean" ?
                item.payload.text_payload.is_streaming : null,
            })),
          }));
          throw new Error("Session conversation data is incomplete or unsupported.");
        } else {
          response = answers.map((item) => item.payload.text_payload.text).join("\n\n");
        }
      }
      if (typeof entry.uuid !== "string" || ids.has(entry.uuid) ||
          typeof entry.query_str !== "string" || !entry.query_str.trim() ||
          typeof response !== "string" ||
          !Array.isArray(sources) || sources.some((s) => typeof s?.url !== "string")) {
        throw new Error("Session conversation data is incomplete or unsupported.");
      }
      ids.add(entry.uuid);
      if (!response.trim()) throw new Error("Session answer is empty.");
      return { id: entry.uuid, prompt: entry.query_str, response, ...(canceled ? { canceled: true } : {}),
        ...(imageUrl ? { imageUrl, imageDescriptions } : {}), sources: sources.map((s) => {
        if (!apiRecord) return { url: s.url };
        // API source URLs can carry an HTML-entity layer absent from native Markdown.
        const decoded = new DOMParser().parseFromString(s.url, "text/html").body.textContent || "";
        return { url: decoded };
      }) };
    });
  }

  async function readSessionTurns() {
    // React's placeholderResults can contain only the initial turn, even when
    // the live conversation and native export contain many more.
    const session = location.pathname.match(/^\/session\/([^/]+)\/?$/);
    if (!session) throw new Error("Cannot identify the session to export.");
    const signal = AbortSignal.timeout(15000);
    async function readPages(schematized) {
      const entries = [];
      const cursors = new Set();
      let cursor = null;
      for (let page = 0; page < 10; page++) {
        const url = new URL(`/rest/thread/${encodeURIComponent(session[1])}`, location.origin);
        url.search = new URLSearchParams({
          version: "2.18", source: "default", from_first: "true", limit: "100",
        }).toString();
        if (schematized) {
          url.searchParams.set("with_schematized_response", "true");
          url.searchParams.set("with_parent_info", "true");
          for (const useCase of [
            "workflow_steps", "unified_assets", "asset_diff_assets", "write_delta",
            "bash_delta", "run_subagent_delta", "background_agents", "markdown",
          ]) url.searchParams.append("supported_block_use_cases", useCase);
        }
        if (cursor !== null) url.searchParams.set("cursor", cursor);
        const response = await fetch(url, { credentials: "same-origin", signal });
        if (!response.ok) throw new Error(`Session request failed (HTTP ${response.status}).`);
        const data = await response.json();
        if (!Array.isArray(data?.entries) || !data.entries.length ||
            typeof data.has_next_page !== "boolean") {
          throw new Error("Session response is incomplete or unsupported.");
        }
        entries.push(...data.entries);
        if (entries.length > 1000) throw new Error("Session conversation is too large to verify.");
        if (!data.has_next_page) return entries;
        if (typeof data.next_cursor !== "string" || !data.next_cursor || cursors.has(data.next_cursor)) {
          throw new Error("Session pagination cursor is missing or repeated.");
        }
        cursor = data.next_cursor;
        cursors.add(cursor);
      }
      throw new Error("Session pagination limit reached before the full conversation was read.");
    }
    const entries = await readPages(false);
    const imageCandidates = new Set();
    const hasWorkflowSnapshots = entries.map((entry, index) => {
      if (entry.status !== "completed" || typeof entry.text !== "string") return false;
      const answer = parseSessionApiAnswer(entry, true);
      if (answer && answer.answer === "" && !Object.hasOwn(answer, "web_results")) {
        imageCandidates.add(index);
      }
      return answer && typeof answer === "object" && Object.hasOwn(answer, "workflow_snapshots");
    }).some(Boolean);
    if (!hasWorkflowSnapshots && !imageCandidates.size) return sessionTurnsFromResults(entries);
    const structured = await readPages(true);
    if (structured.length !== entries.length || structured.some((entry, i) =>
      entry.uuid !== entries[i].uuid || entry.query_str !== entries[i].query_str)) {
      throw new Error("Session changed while reading structured conversation data.");
    }
    if (hasWorkflowSnapshots) {
      return sessionTurnsFromResults(structured).map((turn) => ({ ...turn, computer: true }));
    }
    return sessionTurnsFromResults(entries.map((entry, i) => imageCandidates.has(i) ? structured[i] : entry));
  }

  function sessionComparable(text, normalizeLists = false, ignoreFences = false) {
    // Perplexity can restart ordered-list numbers in its native Markdown.
    let fence = null;
    const comparable = text.split("\n").map((line) => {
      const marker = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
      if (marker) {
        if (!fence) fence = marker[1];
        else if (marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = null;
        return line;
      }
      return !normalizeLists || (fence && !ignoreFences) ? line :
        line.replace(/^ {0,3}\d{1,9}[.)](?=[ \t])/, (match) => " ".repeat(match.length));
    }).join("\n");
    // Keep offsets into the original Markdown while ignoring citation syntax.
    return buildComparableWithMap(comparable.replace(
      /\[\^\d+_\d+\]|\[\d+\]/g, (match) => " ".repeat(match.length)
    ), true);
  }

  function sessionMarkdownMarkers(text, ignoreFences = false) {
    const separators = [];
    const definitions = [];
    const references = [];
    let fence = null;
    let inlineCode = null;
    for (const match of text.matchAll(/[^\n]+(?:\n|$)|\n/g)) {
      const line = match[0].trimEnd();
      const marker = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
      if (marker) {
        if (!fence) fence = marker[1];
        else if (marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = null;
        continue;
      }
      if (fence && !ignoreFences) continue;
      if (/^ {0,3}---[ \t]*$/.test(line)) {
        separators.push({ start: match.index, end: match.index + match[0].length });
      }
      // URLs and attachment filenames can both contain literal spaces.
      const definition = line.match(/^\[\^(\d+)_(\d+)\]:[ \t]+(\S.*)$/);
      if (definition) definitions.push({
        start: match.index, end: match.index + match[0].length,
        turn: Number(definition[1]), number: Number(definition[2]), value: definition[3],
      });
      if (definition) continue;
      for (const ref of line.matchAll(/`+|(?<![!\\])\[\^(\d+)_(\d+)\]|(?<![!\\])\[(\d+)\]/g)) {
        if (ref[0][0] === "`") {
          if (!inlineCode) inlineCode = ref[0];
          else if (inlineCode === ref[0]) inlineCode = null;
        } else if (!inlineCode) {
          references.push({
            text: ref[0], turn: ref[1] ? Number(ref[1]) : null,
            number: Number(ref[2] || ref[3]),
          });
        }
      }
    }
    return { separators, definitions, references };
  }

  // Perplexity's native Markdown and its structured data can spell the same
  // source URL differently: the native export may contain a raw space while
  // the structured value uses %20 (e.g. ".../84 0013_April25.pdf" vs
  // ".../84%200013_April25.pdf"). Compare decoded values so the same source is
  // recognized, and emit the structured spelling so note links stay clickable.
  function normalizeSourceUrl(url) {
    const value = String(url || "").trim();
    try {
      return decodeURI(value);
    } catch (_) {
      return value;
    }
  }

  function displaySourceUrl(url) {
    return String(url || "").trim().replace(/ /g, "%20");
  }

  function sessionSourceMatches(value, url) {
    // Unescape native Markdown, not API URLs or percent-encoded reserved characters.
    const native = value.replace(/\\([!-/:-@[-`{-~])/g, "$1");
    if (/^https?:\/\//i.test(native)) return normalizeSourceUrl(native) === normalizeSourceUrl(url);

    // Native export uses only the basename for prompt attachments. The caller
    // verifies footnote order so identical filenames keep their distinct URLs.
    const attachment = URL.parse(url);
    if (!attachment || attachment.origin !== "https://ppl-ai-file-upload.s3.amazonaws.com" ||
        !attachment.pathname.startsWith("/web/direct-files/attachments/")) return false;
    try {
      return native === decodeURIComponent(attachment.pathname.split("/").at(-1));
    } catch (error) {
      if (!(error instanceof URIError)) throw error;
      return false;
    }
  }

  function matchSessionChunk(chunk, turn, number, reasons = null) {
    const fail = (reason, details = {}) => {
      if (reasons) reasons.push({ reason, ...details });
      return null;
    };
    // Native export can fence prose and restart lists even in cited answers.
    // Only repair those artifacts when the structured answer has no code blocks.
    const ignoreFences =
      !/^ {0,3}(?:`{3,}|~{3,})/m.test(turn.response) && !/^(?: {4}|\t)\S/m.test(turn.response);
    const normalizeLists = ignoreFences || (turn.computer && !turn.sources.length);
    const expected = sessionComparable(turn.response, normalizeLists, ignoreFences).stripped;
    const whole = sessionComparable(chunk, normalizeLists, ignoreFences);
    const answerIndex = expected ? whole.stripped.indexOf(expected) : -1;
    const answerOffset = answerIndex < 0 ? 0 : whole.map[answerIndex];
    // Pasted prompt footnotes are content, not this answer's source list.
    const definitions = sessionMarkdownMarkers(chunk).definitions.filter((d) => d.start >= answerOffset);
    if (definitions.length < turn.sources.length) {
      return fail("source-count", {
        nativeSources: definitions.length,
        reactSources: turn.sources.length,
        nativeUrls: definitions.slice(0, 6).map((d) => d.value.slice(0, 100)),
        reactUrls: turn.sources.slice(0, 6).map((s) => String(s.url).slice(0, 100)),
      });
    }
    const verifiedDefinitions = definitions.slice(0, turn.sources.length);
    const extraDefinitions = definitions.slice(turn.sources.length);
    const firstBad = verifiedDefinitions.findIndex((d, i) =>
      d.turn !== number || d.number !== i + 1 ||
      !sessionSourceMatches(d.value, turn.sources[i].url)
    );
    if (firstBad !== -1) {
      const native = definitions[firstBad];
      return fail("source-order", {
        at: firstBad,
        nativeTurn: native.turn,
        nativeNumber: native.number,
        nativeUrl: native.value.slice(0, 120),
        reactUrl: String(turn.sources[firstBad].url).slice(0, 120),
      });
    }

    if (extraDefinitions.length) {
      const hidden = [...chunk.matchAll(/<span style="display:none">([\s\S]*?)<\/span>/g)];
      const visible = chunk.replace(/<span style="display:none">[\s\S]*?<\/span>/g, "");
      const visibleRefs = sessionMarkdownMarkers(visible, ignoreFences).references;
      const hiddenRefs = hidden.flatMap((span) => sessionMarkdownMarkers(span[1], true).references);
      if (extraDefinitions.some((d, i) => {
        const url = URL.parse(d.value);
        const supported = url ? (url.protocol === "https:" || url.protocol === "http:") &&
          !url.username && !url.password : /^[a-zA-Z0-9._-]+$/.test(d.value);
        return d.turn !== number || d.number !== turn.sources.length + i + 1 || !supported ||
          !hiddenRefs.some((ref) => ref.turn === number && ref.number === d.number) ||
          visibleRefs.some((ref) => ref.turn === number && ref.number === d.number);
      })) return fail("unsupported-native-only-sources");
    }

    const sourceStart = definitions[0]?.start ?? chunk.length;
    // Use verified structured URLs where available, and retain the extra
    // native-only entries verbatim.
    const sources = definitions.map((d, i) =>
      `[^${d.turn}_${d.number}]: ${i < turn.sources.length ? displaySourceUrl(turn.sources[i].url) : d.value}`
    ).join("\n\n");
    let remainder = chunk.slice(sourceStart);
    for (const d of definitions.slice().reverse()) {
      const start = d.start - sourceStart;
      remainder = remainder.slice(0, start) + remainder.slice(d.end - sourceStart);
    }
    if (remainder.trim()) return fail("source-residue", { residue: remainder.trim().slice(0, 160) });

    let body = chunk.slice(0, sourceStart)
      .replace(/<span style="display:none">[\s\S]*?<\/span>/g, "")
      .replace(/<div align="center">\s*⁂\s*<\/div>/g, "")
      // Native export sometimes turns a named citation into display math,
      // breaking its containing table. Restore only labels confirmed in the answer.
      .replace(/\$\$[ \t]*\n([^\n]+)\n\$\$(?=\[\^\d+_\d+\])/g, (block, label) =>
        turn.response.includes(`[${label}]`) && !turn.response.includes(block) ? `[${label}]` : block
      )
      .trim();
    if (expected && !sessionComparable(body, normalizeLists, ignoreFences).stripped.includes(expected)) {
      // Preserve numeric math present in the structured answer, even when
      // another citation needs repair; ambiguous cases remain unverified.
      const genuineNumbers = new Set([...turn.response.matchAll(/\$\$[ \t]*\n(\d+)[ \t]*\n\$\$/g)]
        .map((match) => match[1]));
      body = body.replace(/(\[\^\d+_\d+\])[ \t]*\$\$[ \t]*\n(\d+)[ \t]*\n\$\$/g,
        (block, citation, number) => genuineNumbers.has(number) ? block : citation);
    }
    const actual = sessionComparable(body, normalizeLists, ignoreFences);
    const start = actual.stripped.indexOf(expected);
    if (!expected) return fail("empty-answer");
    if (start < 0) {
      const answerStart = actual.stripped.indexOf(expected.slice(0, 80));
      const actualAnswer = answerStart < 0 ? actual.stripped : actual.stripped.slice(answerStart);
      let common = 0;
      while (common < expected.length && common < actualAnswer.length &&
        expected[common] === actualAnswer[common]) common++;
      return fail("answer-mismatch", {
        expectedLength: expected.length,
        actualLength: actual.stripped.length,
        answerStart,
        commonPrefix: common,
        expectedAround: expected.slice(Math.max(0, common - 60), common + 120),
        actualAround: actualAnswer.slice(Math.max(0, common - 60), common + 120),
      });
    }
    if (start + expected.length !== actual.stripped.length) {
      return fail("answer-extra-content", {
        expectedLength: expected.length,
        actualLength: actual.stripped.length,
        extra: actual.stripped.slice(start + expected.length, start + expected.length + 160),
      });
    }
    if (actual.stripped.indexOf(expected, start + 1) !== -1) return fail("answer-repeated");
    const responseStart = body.lastIndexOf("\n", actual.map[start] - 1) + 1;
    let response = body.slice(responseStart).trim();
    if (sessionComparable(response, normalizeLists, ignoreFences).stripped !== expected) return fail("answer-line-start");
    if ((turn.canceled || turn.imageUrl) && (response !== turn.response ||
        sessionComparable(body.slice(0, responseStart)).stripped !== sessionComparable(turn.prompt).stripped)) {
      return fail("canceled-prompt-mismatch");
    }

    const references = sessionMarkdownMarkers(response, ignoreFences).references.filter((ref) => ref.turn !== null);
    const badRef = references.find((ref) => ref.turn !== number ||
      !definitions.some((d) => d.number === ref.number));
    if (badRef) return fail("citation-id", { ref: badRef.text, definitions: definitions.length });
    const expectedCitations = new Set(sessionMarkdownMarkers(turn.response).references
      .filter((ref) => ref.turn === null).map((ref) => ref.number));
    const actualCitations = new Set(references.map((ref) => ref.number));
    // Native export also resolves named references such as [Publisher] into
    // footnotes. Those additional references are valid if their URLs were checked.
    const missing = [...expectedCitations].filter((citation) => !actualCitations.has(citation));
    if (missing.length) {
      return fail("citation-missing", {
        missing: missing.slice(0, 12),
        present: [...actualCitations].slice(0, 12),
      });
    }
    if (ignoreFences) {
      response = response.replace(/^ {0,3}(?:`{3,}|~{3,})[ \t]*(?:\n|$)/gm, "").trim();
      const ordered = /^ {0,3}\d{1,9}[.)](?=[ \t])/gm;
      const originalMarkers = [...turn.response.matchAll(ordered)];
      if ([...response.matchAll(ordered)].length !== originalMarkers.length) return fail("list-structure");
      let index = 0;
      response = response.replace(ordered, () => originalMarkers[index++][0]);
    }
    const verifiedResponse = turn.computer && !turn.sources.length ? turn.response : cleanSessionCitationLabels(response, turn.response);
    return { prompt: turn.prompt, response: verifiedResponse, sources, unverifiedSources: extraDefinitions.length };
  }

  function cleanSessionCitationLabels(response, original) {
    let fence = null;
    let inlineCode = null;
    return response.split("\n").map((line) => {
      const marker = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
      if (marker) {
        if (!fence) fence = marker[1];
        else if (marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = null;
        return line;
      }
      if (fence || /^(?: {4}|\t)/.test(line)) return line;
      return line.replace(
        /`+|(?<![!\\])\[([^[\]\n]+)\]([.,;:]?[ \t]*)(?=\[\^\d+_\d+\])/g,
        (match, label, punctuation) => {
          if (match[0] === "`") {
            if (!inlineCode) inlineCode = match;
            else if (inlineCode === match) inlineCode = null;
            return match;
          }
          return inlineCode || /^\d+$/.test(label) || !original.includes(`[${label}]`) ? match : label + punctuation;
        }
      );
    }).join("\n");
  }

  function annotateSessionConversation(fullText, turns) {
    const text = fullText.replace(/\r\n/g, "\n").trim();
    const { separators } = sessionMarkdownMarkers(text);
    if (!turns.length || separators.length > 2000) throw new Error("Cannot verify session export structure.");
    const boundaries = [...separators, { start: text.length, end: text.length }];
    const output = [];
    const unverifiedSourceTurns = [];
    let offset = 0;
    for (const [index, turn] of turns.entries()) {
      let verified = null;
      const attempts = [];
      let attemptCount = 0;
      for (const boundary of boundaries) {
        if (boundary.start < offset) continue;
        const chunk = text.slice(offset, boundary.start);
        const reasons = [];
        const candidates = turn.imageDescriptions ?
          turn.imageDescriptions.map((response) => ({ ...turn, response })) : [turn];
        const matches = candidates.map((candidate) =>
          matchSessionChunk(chunk, candidate, index + 1, reasons)).filter(Boolean);
        const split = matches.length === 1 ? matches[0] : null;
        if (split) {
          verified = split;
          offset = boundary.end;
          break;
        }
        attemptCount++;
        // Answers may contain their own "---" lines, so early attempts are
        // often chunks truncated inside the answer. Keep a spread of the
        // first attempts plus the most recent one; every boundary is still
        // tried before a turn is declared bad.
        const record = {
          chunkLength: chunk.length,
          head: chunk.slice(0, 140),
          tail: chunk.slice(-140),
          reasons: reasons.slice(0, 4),
        };
        if (attempts.length < 5) attempts.push(record);
        else attempts[4] = record;
      }
      if (!verified) {
        // Verification intentionally refuses to guess, so when Perplexity's
        // native shape drifts this report is the only way to tell WHICH check
        // failed (source count/order, answer text, citations) without the
        // full conversation. One line, bounded strings.
        console.error("[PPLX Session Diag] " + JSON.stringify({
          version: Reflect.get(globalThis, "GM_info")?.script?.version || "unknown",
          exportLength: text.length,
          separators: separators.length,
          turnCount: turns.length,
          failedTurn: index + 1,
          offset,
          boundaryAttempts: attemptCount,
          prompt: String(turn.prompt).slice(0, 140),
          reactSources: turn.sources.length,
          reactAnswerLength: String(turn.response).length,
          attempts,
        }));
        throw new Error(`Could not verify session export turn ${index + 1}.`);
      }
      if (verified.unverifiedSources) unverifiedSourceTurns.push(index + 1);
      output.push(
        `<!-- PPLX-TURN ${index + 1} -->\n` +
        `<!-- PPLX-ROLE: prompt -->\n${verified.prompt}\n\n` +
        `<!-- PPLX-ROLE: ai -->\n${verified.response}` +
        `${turn.imageUrl ? `\n\n![Generated image](<${turn.imageUrl}>)` : ""}\n\n` +
        `<!-- PPLX-ROLE: sources -->\n${verified.sources || "(none)"}`
      );
    }
    const remaining = text.slice(offset).trim();
    if (remaining) {
      console.error("[PPLX Session Diag] " + JSON.stringify({
        version: Reflect.get(globalThis, "GM_info")?.script?.version || "unknown",
        reason: "unmatched-trailing-content",
        exportLength: text.length,
        separators: separators.length,
        turnCount: turns.length,
        offset,
        remainingLength: remaining.length,
        head: remaining.slice(0, 240),
        tail: remaining.slice(-240),
      }));
      throw new Error("Could not verify all session export turns.");
    }
    return { text: output.join("\n\n"), warnings: [], unverifiedSourceTurns };
  }

  // Attempt the clipboard write with a layered fallback, since no single
  // method is reliable in every environment:
  //   1. GM_setClipboard (Tampermonkey's own bridge, granted via
  //      "@grant GM_setClipboard") is not subject to the page's own
  //      focus/user-activation restrictions, so it is preferred whenever
  //      available.
  //   2. navigator.clipboard.writeText() is the fallback for setups where
  //      GM_setClipboard isn't available (e.g. a different userscript
  //      manager, or a Tampermonkey install where the grant hasn't taken
  //      effect yet). It IS subject to focus/user-activation limits: if the
  //      document loses focus, or too much time elapses since the original
  //      click, the browser can silently no-op or reject the write — which
  //      previously surfaced as Obsidian's importer reporting an "empty
  //      clipboard" error despite this script showing a success toast.
  // Both attempts are wrapped individually so a thrown error from the
  // preferred method doesn't prevent trying the fallback.
  async function writeToClipboard(full) {
    const gmSetClipboard = Reflect.get(globalThis, "GM_setClipboard");
    if (typeof gmSetClipboard === "function") {
      try {
        gmSetClipboard(full, "text");
        return { success: true, method: "GM_setClipboard" };
      } catch (err) {
        console.warn("[PPLX Obsidian Exporter] GM_setClipboard failed, falling back:", err);
      }
    }
    try {
      await navigator.clipboard.writeText(full);
      return { success: true, method: "navigator.clipboard" };
    } catch (err) {
      console.error("[PPLX Obsidian Exporter] navigator.clipboard.writeText failed:", err);
      return { success: false, error: err };
    }
  }

  async function copyText(text, run = null) {
    // Fallback progress feedback: if the earlier click-detection on the
    // "Export as Markdown" menu item missed (e.g. the menu is rendered in
    // a shadow DOM or uses an unexpected structure), at least show the
    // progress toast once our anchor-click interceptor actually fires and
    // we begin the real work.
    showToast("Preparing export — please wait, don't leave this page yet...", "progress");

    const { result: logoStripped } = stripLogo(text);
    let assembled;
    if (/^\/session\//.test(location.pathname)) {
      try {
        assembled = annotateSessionConversation(logoStripped, await readSessionTurns());
      } catch (err) {
        console.error("[PPLX Obsidian Exporter] Session verification failed:", err);
        showToast("Session export could not be verified - clipboard unchanged; saving native file instead. See Console.", "error");
        return false;
      }
    } else {
      const toggles = await expandAllPrompts();
      assembled = annotateConversation(logoStripped, toggles);
      collapseAllPrompts();
    }
    const { text: annotated, warnings, unverifiedSourceTurns = [] } = assembled;

    const full = buildHeader() + annotated;

    // Sanity check: if the assembled export is suspiciously small (e.g. the
    // annotation pipeline produced next to nothing), do not report success
    // — an empty or near-empty clipboard is exactly the failure mode this
    // is meant to catch before the user ever leaves the page.
    const MIN_PLAUSIBLE_LENGTH = 40;
    if (full.trim().length < MIN_PLAUSIBLE_LENGTH) {
      console.error("[PPLX Obsidian Exporter] Assembled export text is suspiciously short:", full);
      showToast("Export produced little/no content — saving file instead", "error");
      return false;
    }

    if (run && (run.cancelled || location.href !== run.url)) {
      showToast("Conversation changed or export timed out - clipboard unchanged; saving native file instead.", "error");
      return false;
    }
    const result = await writeToClipboard(full);
    if (!result.success) {
      showToast("Clipboard write failed — saving file instead", "error");
      return false;
    }

    const warningSuffix = warnings.length > 0
      ? ` (turn(s) ${warnings.join(", ")} boundaries unresolved — used fallback split)`
      : "";
    const sourceSuffix = unverifiedSourceTurns.length > 0
      ? ` (turn(s) ${unverifiedSourceTurns.join(", ")} include native-only sources not independently verified)`
      : "";
    showToast(`Copied to clipboard — safe to leave this page now${warningSuffix}${sourceSuffix}`, "success");
    return true;
  }

  function isExportDownload(href, download) {
    return !!href && (href.startsWith("blob:") || href.startsWith("data:")) &&
      (!download || /\.(md|markdown|txt)$/i.test(download));
  }

  function applyNativeThemeStyles(el) {
    const isDark = document.documentElement.classList.contains("dark") ||
      document.body.classList.contains("dark") ||
      window.matchMedia("(prefers-color-scheme: dark)").matches;
    el.style.background = isDark ? "rgba(30, 30, 30, 0.75)" : "rgba(255, 255, 255, 0.85)";
    el.style.borderColor = isDark ? "rgba(255, 255, 255, 0.12)" : "rgba(0, 0, 0, 0.08)";
    el.style.color = isDark ? "rgba(255, 255, 255, 0.9)" : "rgba(0, 0, 0, 0.8)";
    el.style.boxShadow = isDark ? "0 4px 14px rgba(0, 0, 0, 0.4)" : "0 4px 14px rgba(0, 0, 0, 0.08)";
  }

  function updateButtonPosition() {
    const btn = document.getElementById("pplx-obsidian-export-btn");
    if (!btn) return;
    btn.hidden = !/^\/(?:session|search)\//.test(location.pathname);
    btn.style.display = btn.hidden ? "none" : "flex";
    if (pendingExport && pendingExport.url !== location.href) {
      pendingExport.cancelled = true;
      finishExport(pendingExport);
      showToast("Conversation changed - export cancelled; clipboard unchanged.", "error");
    }
    const input = document.getElementById("ask-input") ||
      document.querySelector('main [contenteditable="true"][role="textbox"], main textarea');
    const reference = input?.closest('form, [data-appearance="framed"]') || input?.parentElement?.parentElement;
    const rect = reference?.getBoundingClientRect();
    const maxLeft = Math.max(12, window.innerWidth - 44 - 12);
    if (!rect?.width || !rect.height) {
      btn.style.left = `${Math.max(12, window.innerWidth - 44 - 24)}px`;
      btn.style.bottom = "120px";
    } else {
      const fitsBeside = rect.right + 12 <= maxLeft;
      btn.style.left = `${Math.max(12, Math.min(fitsBeside ? rect.right + 12 : rect.right - 44, maxLeft))}px`;
      btn.style.bottom = `${Math.max(12, Math.min(window.innerHeight - 56,
        fitsBeside ? window.innerHeight - rect.bottom + (rect.height - 44) / 2 : window.innerHeight - rect.top + 12))}px`;
    }
  }

  function injectButton() {
    let btn = document.getElementById("pplx-obsidian-export-btn");
    if (!btn) {
      btn = document.createElement("button");
      btn.id = "pplx-obsidian-export-btn";
      btn.type = "button";
      btn.title = "Export Thread to Obsidian (Markdown)";
      btn.setAttribute("aria-label", "Copy for Obsidian");
      const svgDocument = new DOMParser().parseFromString(`
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="5 6 90 90" width="30" height="30" fill="none" stroke="currentColor" stroke-width="5.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M34 38 L22 63 L41 84 L60 88 L72 61 L64 39 L53 25 C51 22, 47 22, 45 25 Z" />
          <path d="M49 23 C42 41, 44 51, 64 64" />
          <path d="M34 38 C34 47, 40 54, 38 68" />
          <path d="M38 68 C44 63, 54 62, 64 64" />
        </svg>`, "image/svg+xml");
      btn.appendChild(document.importNode(svgDocument.documentElement, true));
      btn.style.cssText = `
        position: fixed; bottom: 120px; z-index: 99999; width: 44px; height: 44px;
        display: flex; align-items: center; justify-content: center; padding: 0;
        border: 1px solid transparent; border-radius: 50%; cursor: pointer;
        backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px);
        transition: background 0.2s, color 0.2s, border-color 0.2s, box-shadow 0.2s, transform 0.2s;
      `;
      btn.onmouseenter = () => {
        btn.dataset.hovered = "true";
        btn.style.background = "#7F6DF2";
        btn.style.color = "#FFFFFF";
        btn.style.borderColor = "#6D5BD0";
        btn.style.transform = "translateY(-2px)";
        btn.style.boxShadow = "0 6px 16px rgba(127, 109, 242, 0.4)";
      };
      btn.onmouseleave = () => {
        delete btn.dataset.hovered;
        btn.style.transform = "translateY(0)";
        applyNativeThemeStyles(btn);
      };
      btn.onclick = exportFullThread;
      document.body.appendChild(btn);
    }
    if (!btn.dataset.hovered) applyNativeThemeStyles(btn);
    btn.disabled = !!pendingExport;
    btn.setAttribute("aria-busy", String(!!pendingExport));
    btn.style.cursor = pendingExport ? "wait" : "pointer";
    updateButtonPosition();
  }

  // The one-click flow must open Perplexity's options menu to click "Export as
  // Markdown", which would otherwise flash the popup on screen. Hide any open
  // menu for the duration of the automated export (visibility, not display, so
  // the item keeps a measurable box for findNativeMarkdownItem).
  function setExportMenuVisible(visible) {
    let style = document.getElementById("pplx-export-menu-style");
    if (!style) {
      style = document.createElement("style");
      style.id = "pplx-export-menu-style";
      style.textContent =
        'body.pplx-export-menu-hidden [role="menu"],' +
        "body.pplx-export-menu-hidden [data-radix-popper-content-wrapper]" +
        "{visibility:hidden!important;opacity:0!important}";
      (document.head || document.documentElement).appendChild(style);
    }
    document.body.classList.toggle("pplx-export-menu-hidden", !visible);
  }

  function beginExport() {
    if (pendingExport) return pendingExport;
    const run = { url: location.href, cancelled: false, menuSelected: false, processing: false, timer: null,
      blobs: new Map() };
    pendingExport = run;
    installExportInterception(run);
    run.timer = setTimeout(() => {
      run.cancelled = true;
      finishExport(run);
      showToast("Export timed out - clipboard unchanged. Try again or use the native Export as Markdown menu.", "error");
    }, 60000);
    injectButton();
    showToast("Preparing export — please wait, don't leave this page yet...", "progress");
    return run;
  }

  function finishExport(run) {
    clearTimeout(run.timer);
    if (pendingExport !== run) return;
    if (location.href === run.url) {
      const item = findNativeMarkdownItem();
      const trigger = findNativeMenuTrigger();
      if (item || trigger?.getAttribute("aria-expanded") === "true") {
        const menu = item?.closest('[role="menu"]');
        const targets = [...new Set([menu, trigger, document].filter(Boolean))];
        for (const target of targets) {
          for (const type of ["keydown", "keyup"]) {
            target.dispatchEvent(new KeyboardEvent(type, {
              key: "Escape", code: "Escape", bubbles: true, cancelable: true,
            }));
          }
        }
      }
    }
    pendingExport = null;
    restoreExportInterception(run);
    setExportMenuVisible(true);
    injectButton();
  }

  function findNativeMarkdownItem() {
    return [...document.querySelectorAll('[role="menu"] [role="menuitem"], [role="menu"] button')].find(
      (el) => /^(?:export as markdown|export markdown|download markdown)$/i.test(el.textContent.trim()) &&
        el.getBoundingClientRect().width > 0 && el.getAttribute("aria-disabled") !== "true" && !el.disabled
    );
  }

  function findNativeMenuTrigger() {
    return document.querySelector('main button[aria-label="Session options"], main button[aria-label="Thread options"], main button[aria-label="Session actions"]');
  }

  async function waitForNativeMarkdownItem(run) {
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline && !run.cancelled && location.href === run.url) {
      const item = findNativeMarkdownItem();
      if (item) return item;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error("Native Export as Markdown menu item was not found. Use Perplexity's menu or reload and retry.");
  }

  async function exportFullThread() {
    if (pendingExport) return;
    const run = beginExport();
    setExportMenuVisible(false);
    let trigger = null;
    try {
      let item = findNativeMarkdownItem();
      if (!item) {
        trigger = findNativeMenuTrigger();
        if (!trigger || trigger.disabled) throw new Error("Could not open Perplexity's native export menu. Reload and retry or use its menu manually.");
        if (trigger.getAttribute("aria-expanded") !== "true") {
          // Radix menus open on pointerdown rather than HTMLElement.click().
          const options = { bubbles: true, cancelable: true, button: 0, pointerType: "mouse" };
          const EventType = typeof PointerEvent === "undefined" ? MouseEvent : PointerEvent;
          trigger.dispatchEvent(new EventType("pointerdown", options));
          if (trigger.getAttribute("aria-expanded") !== "true") trigger.click();
        }
        item = await waitForNativeMarkdownItem(run);
      }
      if (!run.cancelled && location.href === run.url) item.click();
    } catch (err) {
      console.error("[PPLX Obsidian Exporter] One-click export failed:", err);
      finishExport(run);
      showToast(err instanceof Error ? err.message : "Could not start native export. See Console.", "error");
    }
  }

  function start() {
    if (toolbarStarted) return;
    toolbarStarted = true;
    let frame = null;
    const schedule = () => {
      if (frame !== null) return;
      frame = window.requestAnimationFrame(() => {
        frame = null;
        injectButton();
        const toast = document.getElementById("pplx-clip-toast");
        if (toast) {
          const edge = toast.style.borderLeft;
          applyNativeThemeStyles(toast);
          toast.style.borderLeft = edge;
        }
      });
    };
    new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true });
    const theme = new MutationObserver(schedule);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    theme.observe(document.body, { attributes: true, attributeFilter: ["class"] });
    new ResizeObserver(schedule).observe(document.body);
    window.addEventListener("resize", schedule);
    window.addEventListener("popstate", schedule);
    window.addEventListener("scroll", schedule, true);
    window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", schedule);
    injectButton();
  }

  function dismissPerplexityToasts() {
    // 1. Dispatch Escape keydown and keyup events on document and active element with full backwards-compatibility options
    const createEvent = (type) => {
      const e = new KeyboardEvent(type, {
        key: "Escape",
        code: "Escape",
        bubbles: true,
        cancelable: true
      });
      try {
        Object.defineProperty(e, "keyCode", { get: () => 27, configurable: true });
        Object.defineProperty(e, "which", { get: () => 27, configurable: true });
      } catch {
        // Some runtimes disallow redefining legacy key fields.
      }
      return e;
    };

    try {
      const activeEl = document.activeElement || document.body || document;
      activeEl.dispatchEvent(createEvent("keydown"));
      activeEl.dispatchEvent(createEvent("keyup"));
      if (activeEl !== document) {
        document.dispatchEvent(createEvent("keydown"));
        document.dispatchEvent(createEvent("keyup"));
      }
    } catch (e) {
      console.warn("[PPLX Obsidian Exporter] KeyboardEvent dispatch failed:", e);
    }

    // 2. Scan the DOM for progress texts inside toast containers and hide them via CSS (without removing DOM nodes to prevent React crashes)
    const textsToSuppress = [
      "exporting thread",
      "export succeeded",
      "exporting...",
      "exporting",
      "export failed",
      "export completed",
      "export ready",
      "exporting conversation",
      "exporting chat"
    ];

    const hideElement = (el) => {
      if (!el) return;
      try {
        if (el.style) {
          if (typeof el.style.setProperty === "function") {
            el.style.setProperty("display", "none", "important");
            el.style.setProperty("opacity", "0", "important");
            el.style.setProperty("visibility", "hidden", "important");
            el.style.setProperty("pointer-events", "none", "important");
          }
          el.style.display = "none";
        }
      } catch {
        // Toast suppression must tolerate foreign DOM nodes.
      }
    };

    const performSuppression = () => {
      try {
        const toastContainers = document.querySelectorAll(
          "[data-sonner-toast], [data-radix-toast], [role='status'], [role='alert'], [role='region'], [role='log'], [aria-live], .toast, .notification, [class*='toast'], [class*='Toast'], [class*='notification'], [class*='Notification'], [class*='snackbar'], [class*='Snackbar'], [class*='banner'], ol[aria-label] li, ul[aria-label] li, div[class*='fixed'], div[class*='absolute'], div[class*='sticky']"
        );

        for (const container of toastContainers) {
          if (!container) continue;

          // Never touch root elements or whole document
          if (container === document.body || container === document.documentElement || container.id === "__next" || container.id === "app") {
            continue;
          }

          // Do not touch actual chat turn messages or markdown prose paragraphs
          if (typeof container.closest === "function" && container.closest("[data-message-author-role], .prose, [data-testid='user-message'], [data-testid='assistant-message']")) {
            continue;
          }

          const text = (container.textContent || "").toLowerCase();
          // Toasts are small notification items; skip large content blocks
          if (text.length > 400) continue;

          if (textsToSuppress.some(t => text.includes(t.toLowerCase()))) {
            const card = (typeof container.closest === "function" && container.closest(
              "[data-sonner-toast], [data-radix-toast], [role='status'], [role='alert'], [role='region'], [role='log'], .toast, .notification, [class*='toast'], [class*='Toast'], [class*='notification'], [class*='Notification'], li, div[class*='fixed'], div[class*='absolute'], div[class*='sticky'], div[class*='shadow'], div[class*='rounded']"
            )) || container;

            if (card !== document.body && card !== document.documentElement && card.id !== "__next" && card.id !== "app") {
              hideElement(card);
            }
            if (card !== container) {
              hideElement(container);
            }
          }
        }
      } catch (e) {
        console.warn("[PPLX Obsidian Exporter] DOM suppression failed:", e);
      }
    };

    // Run immediately
    performSuppression();

    // Setup MutationObserver for real-time suppression of dynamically injected toasts
    try {
      if (typeof MutationObserver !== "undefined" && document.body) {
        const observer = new MutationObserver(() => {
          performSuppression();
        });
        observer.observe(document.body, { childList: true, subtree: true });
        setTimeout(() => {
          try {
            observer.disconnect();
          } catch {
            // Disconnect is best-effort during teardown.
          }
        }, 10000);
      }
    } catch {
      // MutationObserver is optional in constrained contexts.
    }

    // Poll for the next 10 seconds to suppress asynchronously spawned toasts
    const start = Date.now();
    const interval = setInterval(() => {
      performSuppression();
      if (Date.now() - start > 10000) {
        clearInterval(interval);
      }
    }, 50);
  }

  async function handleCandidateHref(href, anchorEl, run) {
    run.processing = true;
    let text = null;
    try {
      if (href.startsWith("blob:") && run.blobs.has(href)) {
        text = await run.blobs.get(href).text();
      } else if (href.startsWith("blob:")) {
        const resp = await fetch(href);
        text = await resp.text();
      } else if (href.startsWith("data:")) {
        const commaIdx = href.indexOf(",");
        const meta = href.slice(5, commaIdx);
        const raw = href.slice(commaIdx + 1);
        text = meta.includes("base64") ? atob(raw) : decodeURIComponent(raw);
      }
      if (run.cancelled || run.url !== location.href) throw new Error("Conversation changed or export timed out.");
      const success = text !== null && await copyText(text, run);
      if (!success) {
        run.originalAnchorClick.call(anchorEl);
      } else {
        dismissPerplexityToasts();
      }
    } catch (err) {
      console.error("[PPLX Obsidian Exporter] Could not process export:", err);
      showToast("Could not process export - clipboard unchanged; saving native file instead. See Console.", "error");
      run.originalAnchorClick.call(anchorEl);
    } finally {
      run.blobs.delete(href);
      finishExport(run);
    }
  }

  function installExportInterception(run) {
    run.originalCreateObjectURL = URL.createObjectURL;
    run.originalAnchorClick = HTMLAnchorElement.prototype.click;
    run.createObjectURL = function (obj) {
      const url = run.originalCreateObjectURL.call(this, obj);
      if (pendingExport === run && obj instanceof Blob) run.blobs.set(url, obj);
      return url;
    };
    run.anchorClick = function () {
      try {
        const href = this.href || "";
        const looksLikeExport = isExportDownload(href, this.download);
        if (looksLikeExport && pendingExport === run && run.menuSelected && !run.processing &&
            !run.cancelled && run.url === location.href) {
          handleCandidateHref(href, this, run);
          dismissPerplexityToasts();
          return;
        }
      } catch (err) {
        console.error("[PPLX Obsidian Exporter] Intercept error:", err);
      }
      return run.originalAnchorClick.call(this);
    };
    URL.createObjectURL = run.createObjectURL;
    HTMLAnchorElement.prototype.click = run.anchorClick;
  }

  function restoreExportInterception(run) {
    if (URL.createObjectURL === run.createObjectURL) URL.createObjectURL = run.originalCreateObjectURL;
    if (HTMLAnchorElement.prototype.click === run.anchorClick) HTMLAnchorElement.prototype.click = run.originalAnchorClick;
    run.blobs.clear();
  }

  // Listen for clicks on the "Export as Markdown" menu item so we can show
  // a progress toast the instant the user initiates an export — well before
  // Perplexity finishes generating the markdown blob and clicks the
  // download anchor our code intercepts. We walk up from the clicked element
  // because the menu item text and the clickable element may be different
  // nodes (text in a child span, etc.).
  try {
    document.addEventListener("click", (e) => {
      let node = e.target;
      while (node && node !== document.body && node !== document.documentElement) {
        const text = (node.textContent || "").trim();
        if (/^(?:export as markdown|export markdown|download markdown)$/i.test(text)) {
          const run = pendingExport || beginExport();
          if (run.menuSelected || run.processing) {
            e.preventDefault();
            e.stopImmediatePropagation();
          } else {
            run.menuSelected = true;
          }
          break;
        }
        node = node.parentElement;
      }
    }, true);
  } catch {
    // The capture listener is best-effort.
  }

  if (document.body) start();
  else window.addEventListener("DOMContentLoaded", start, { once: true });

})();
