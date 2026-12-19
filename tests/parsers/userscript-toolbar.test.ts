// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const script = readFileSync(resolve(__dirname, "../../browser-userscript/perplexity-obsidian-exporter-direct.user.js"), "utf8");

function helper(name: string) {
  const match = script.match(new RegExp(`  (?:async )?function ${name}\\([^]*?\\n  \\}`));
  if (!match) throw new Error(`Missing production helper: ${name}`);
  return match[0];
}

interface ExportRun {
  url: string;
  cancelled: boolean;
  menuSelected: boolean;
  processing: boolean;
  blobs: Map<string, { text: () => Promise<string> }>;
  originalAnchorClick: typeof HTMLAnchorElement.prototype.click;
}

function load() {
  const location = { href: "https://www.perplexity.ai/session/test", pathname: "/session/test" };
  const names = [
    "applyNativeThemeStyles", "showToast", "updateButtonPosition", "injectButton",
    "setExportMenuVisible", "beginExport", "finishExport", "findNativeMarkdownItem",
    "findNativeMenuTrigger", "waitForNativeMarkdownItem", "exportFullThread", "start",
    "isExportDownload", "installExportInterception", "restoreExportInterception",
  ];
  const api: {
    injectButton: () => void;
    updateButtonPosition: () => void;
    start: () => void;
    exportFullThread: () => Promise<void>;
    beginExport: () => ExportRun;
    finishExport: (run: ExportRun) => void;
    showToast: (message: string, kind: string) => void;
    location: typeof location;
  } = new Function(
    "document", "window", "location", "MutationObserver", "ResizeObserver",
    "setTimeout", "clearTimeout", "requestAnimationFrame", "console",
    "let pendingExport = null; let toolbarStarted = false;\n" + names.map(helper).join("\n") +
    "\nreturn { injectButton, updateButtonPosition, start, exportFullThread, beginExport, finishExport, showToast, location };",
  )(
    document, window, location, MutationObserver,
    class { observe() {} },
    setTimeout, clearTimeout, (callback: FrameRequestCallback) => setTimeout(() => callback(0), 16), console,
  );
  return api;
}

function button() {
  const el = document.getElementById("pplx-obsidian-export-btn");
  if (!(el instanceof HTMLButtonElement)) throw new Error("Missing export button");
  return el;
}

function nativeMenu(delay = 0) {
  const trigger = document.querySelector('button[aria-label="Session options"]');
  if (!(trigger instanceof HTMLButtonElement)) throw new Error("Missing menu trigger");
  const selected = vi.fn();
  trigger.setAttribute("aria-expanded", "false");
  trigger.onclick = () => {
    trigger.setAttribute("aria-expanded", "true");
    const render = () => {
      const menu = document.createElement("div");
      menu.setAttribute("role", "menu");
      const item = document.createElement("div");
      item.setAttribute("role", "menuitem");
      item.textContent = "Export as Markdown";
      item.onclick = () => { selected(); menu.remove(); trigger.setAttribute("aria-expanded", "false"); };
      menu.append(item);
      document.body.append(menu);
    };
    if (delay) setTimeout(render, delay);
    else render();
  };
  return selected;
}

describe("Direct exporter controls ported from the Complexity workflow", () => {
  let originalClick: typeof HTMLAnchorElement.prototype.click;
  let originalCreateObjectURL: typeof URL.createObjectURL;
  beforeEach(() => {
    originalClick = HTMLAnchorElement.prototype.click;
    originalCreateObjectURL = URL.createObjectURL;
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("matchMedia", vi.fn(() => ({
      matches: false, media: "(prefers-color-scheme: dark)", onchange: null,
      addEventListener: vi.fn(), removeEventListener: vi.fn(),
      addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(() => true),
    })));
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const rect = this.tagName === "FORM"
        ? { left: 100, right: 700, top: 600, bottom: 700, width: 600, height: 100 }
        : { left: 0, right: 100, top: 0, bottom: 30, width: 100, height: 30 };
      return { ...rect, x: rect.left, y: rect.top, toJSON: () => rect };
    });
    document.documentElement.classList.remove("dark");
    document.body.innerHTML = '<main><button aria-label="Session options">Options</button><form><div contenteditable="true" role="textbox"></div></form></main>';
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    HTMLAnchorElement.prototype.click = originalClick;
    URL.createObjectURL = originalCreateObjectURL;
  });

  it("leaves artifact downloads untouched and unlocks after requested exports and read failures", async () => {
    document.body.innerHTML = '<main><div data-message-bubble="right">Full prompt</div></main>';
    const clipboard = vi.fn();
    const download = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const read = vi.fn(async () => "An answer with no web search.");
    vi.stubGlobal("GM_setClipboard", clipboard);
    vi.stubGlobal("ResizeObserver", class { observe() {} });
    vi.stubGlobal("MutationObserver", class { observe() {} disconnect() {} });
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:export");
    const fetcher = vi.fn().mockResolvedValue({
      ok: true, json: async () => ({
        entries: [{
          uuid: "turn", query_str: "Full prompt", status: "completed",
          text: JSON.stringify([{ content: { answer: JSON.stringify({
            answer: "An answer with no web search.", web_results: [],
          }) } }]),
        }],
        has_next_page: false,
      }),
    });
    vi.stubGlobal("fetch", fetcher);
    const windowListeners = vi.spyOn(window, "addEventListener");
    const documentListeners = vi.spyOn(document, "addEventListener");
    const originalAnchorClick = HTMLAnchorElement.prototype.click;
    const originalCreateObjectURL = URL.createObjectURL;
    try {
      new Function("location", script)({
        href: "https://www.perplexity.ai/session/test", pathname: "/session/test",
        origin: "https://www.perplexity.ai",
      });
      expect(HTMLAnchorElement.prototype.click).toBe(originalAnchorClick);
      expect(URL.createObjectURL).toBe(originalCreateObjectURL);
      const control = button();
      const selectMarkdown = () => {
        const menu = document.createElement("div");
        menu.setAttribute("role", "menu");
        const item = document.createElement("button");
        item.setAttribute("role", "menuitem");
        item.textContent = "Export as Markdown";
        menu.append(item);
        document.body.append(menu);
        item.click();
        menu.remove();
      };
      const artifact = (filename: string, href?: string) => {
        const blob = new Blob(["artifact"]);
        Object.defineProperty(blob, "text", { value: read });
        const anchor = document.createElement("a");
        anchor.href = href || URL.createObjectURL(blob);
        anchor.download = filename;
        anchor.click();
        expect(download).toHaveBeenLastCalledWith();
        expect(download.mock.instances.at(-1)).toBe(anchor);
      };
      const escape = vi.fn();
      document.addEventListener("keydown", escape);
      try {
        for (const filename of ["preview.png", "artifacts.zip", "brief.md", "notes.txt", ""]) {
          artifact(filename);
        }
        artifact("preview.png", "data:image/png;base64,YXJ0aWZhY3Q=");
        await vi.advanceTimersByTimeAsync(0);
        expect(read).not.toHaveBeenCalled();
        expect(fetcher).not.toHaveBeenCalled();
        expect(clipboard).not.toHaveBeenCalled();
        expect(escape).not.toHaveBeenCalled();
        expect(document.querySelector("#pplx-clip-toast")).toBeNull();
        expect(control.disabled).toBe(false);
        download.mockClear();

        selectMarkdown();
        artifact("preview.png");
        artifact("artifacts.zip");
        await vi.advanceTimersByTimeAsync(0);
        expect(read).not.toHaveBeenCalled();
        expect(fetcher).not.toHaveBeenCalled();
        expect(clipboard).not.toHaveBeenCalled();
        expect(escape).not.toHaveBeenCalled();
        expect(control.disabled).toBe(true);
        download.mockClear();
      } finally {
        document.removeEventListener("keydown", escape);
      }
      const exportBlob = () => {
        if (!control.disabled) selectMarkdown();
        const blob = new Blob(["native"]);
        Object.defineProperty(blob, "text", { value: read });
        const anchor = document.createElement("a");
        anchor.href = URL.createObjectURL(blob);
        anchor.download = "Assessment.md";
        anchor.click();
      };
      exportBlob();
      await vi.advanceTimersByTimeAsync(0);
      expect(console.error).not.toHaveBeenCalled();
      expect(clipboard).toHaveBeenCalledOnce();
      expect(clipboard.mock.calls[0][0]).toContain("<!-- PPLX-ROLE: prompt -->\nFull prompt");
      expect(control.disabled).toBe(false);
      expect(control.getAttribute("aria-busy")).toBe("false");
      expect(download).not.toHaveBeenCalled();
      expect(HTMLAnchorElement.prototype.click).toBe(originalAnchorClick);
      expect(URL.createObjectURL).toBe(originalCreateObjectURL);

      read.mockRejectedValueOnce(new Error("Cannot read blob"));
      exportBlob();
      await vi.advanceTimersByTimeAsync(0);
      expect(download).toHaveBeenCalledOnce();
      expect(control.disabled).toBe(false);
      expect(clipboard).toHaveBeenCalledOnce();
      expect(document.querySelector("#pplx-clip-toast")?.textContent).toContain("saving native file");
      expect(HTMLAnchorElement.prototype.click).toBe(originalAnchorClick);
      expect(URL.createObjectURL).toBe(originalCreateObjectURL);

      exportBlob();
      await vi.advanceTimersByTimeAsync(0);
      expect(clipboard).toHaveBeenCalledTimes(2);
      expect(control.disabled).toBe(false);

      fetcher.mockRejectedValueOnce(new Error("Session request failed"));
      exportBlob();
      await vi.advanceTimersByTimeAsync(0);
      expect(download).toHaveBeenCalledTimes(2);
      expect(clipboard).toHaveBeenCalledTimes(2);
      expect(control.disabled).toBe(false);
    } finally {
      for (const [name, listener, options] of windowListeners.mock.calls) {
        window.removeEventListener(name, listener, options);
      }
      for (const [name, listener, options] of documentListeners.mock.calls) {
        document.removeEventListener(name, listener, options);
      }
    }
  });
  it("injects one accessible Obsidian icon button without submitting the composer", () => {
    const api = load();
    api.injectButton();
    api.injectButton();
    expect(document.querySelectorAll("#pplx-obsidian-export-btn")).toHaveLength(1);
    expect(button().type).toBe("button");
    expect(button().getAttribute("aria-label")).toBe("Copy for Obsidian");
    expect(button().querySelector("svg")).not.toBeNull();
    expect(button().title).toContain("Obsidian");
  });

  it("automatically opens the native menu, waits for it, and selects Markdown once", async () => {
    const selected = nativeMenu(150);
    const api = load();
    api.injectButton();
    const first = api.exportFullThread();
    expect(button().disabled).toBe(true);
    await api.exportFullThread();
    await vi.advanceTimersByTimeAsync(250);
    await first;
    expect(selected).toHaveBeenCalledOnce();
    expect(button().disabled).toBe(true);
    expect(document.getElementById("pplx-clip-toast")?.textContent).toContain("Preparing");
    api.finishExport(api.beginExport());
    expect(button().disabled).toBe(false);
  });

  it("hides the native menu while the automated export drives it, then restores it", async () => {
    const selected = nativeMenu(150);
    const api = load();
    api.injectButton();
    const run = api.exportFullThread();
    // Drives the menu invisibly: the popup must not flash on screen.
    expect(document.body.classList.contains("pplx-export-menu-hidden")).toBe(true);
    expect(document.getElementById("pplx-export-menu-style")?.textContent).toContain("visibility:hidden");
    await vi.advanceTimersByTimeAsync(250);
    await run;
    expect(selected).toHaveBeenCalledOnce();
    expect(document.body.classList.contains("pplx-export-menu-hidden")).toBe(true);
    api.finishExport(api.beginExport());
    expect(document.body.classList.contains("pplx-export-menu-hidden")).toBe(false);
  });

  it("uses an already open export menu rather than toggling it closed", async () => {
    const selected = nativeMenu();
    const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="Session options"]')!;
    trigger.click();
    const click = vi.spyOn(trigger, "click");
    const api = load();
    api.injectButton();
    await api.exportFullThread();
    expect(selected).toHaveBeenCalledOnce();
    expect(click).not.toHaveBeenCalled();
  });

  it.each(["completion", "timeout"])("closes a lingering native menu on %s before revealing it", async (outcome) => {
    nativeMenu();
    const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="Session options"]')!;
    trigger.click();
    const menu = document.querySelector<HTMLElement>('[role="menu"]')!;
    const item = menu.querySelector<HTMLElement>('[role="menuitem"]')!;
    item.onclick = vi.fn();
    const escape = vi.fn((event: KeyboardEvent) => {
      if (event.key === "Escape") {
        expect(document.body.classList.contains("pplx-export-menu-hidden")).toBe(true);
        menu.remove();
        trigger.setAttribute("aria-expanded", "false");
      }
    });
    menu.addEventListener("keydown", escape);
    const api = load();
    await api.exportFullThread();
    expect(menu.isConnected).toBe(true);
    if (outcome === "timeout") await vi.advanceTimersByTimeAsync(60000);
    else api.finishExport(api.beginExport());
    expect(escape).toHaveBeenCalledOnce();
    expect(menu.isConnected).toBe(false);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.body.classList.contains("pplx-export-menu-hidden")).toBe(false);
    expect(button().disabled).toBe(false);
  });

  it("supports a thread options trigger on legacy search routes", async () => {
    const selected = nativeMenu();
    document.querySelector('button[aria-label="Session options"]')!.setAttribute("aria-label", "Thread options");
    const api = load();
    api.location.pathname = "/search/test";
    api.location.href = "https://www.perplexity.ai/search/test";
    await api.exportFullThread();
    expect(selected).toHaveBeenCalledOnce();
  });

  it("opens Session actions without clicking unrelated menus", async () => {
    const selected = nativeMenu(150);
    document.querySelector('button[aria-label="Session options"]')!.setAttribute("aria-label", "Session actions");
    const unrelated = document.createElement("button");
    unrelated.setAttribute("aria-label", "More actions");
    unrelated.setAttribute("aria-haspopup", "menu");
    const click = vi.fn();
    unrelated.onclick = click;
    document.querySelector("main")!.prepend(unrelated);
    const sidebarMenu = document.createElement("button");
    sidebarMenu.setAttribute("aria-haspopup", "menu");
    sidebarMenu.onclick = click;
    document.body.prepend(sidebarMenu);
    const api = load();
    const run = api.exportFullThread();
    await vi.advanceTimersByTimeAsync(250);
    await run;
    expect(selected).toHaveBeenCalledOnce();
    expect(click).not.toHaveBeenCalled();
    api.finishExport(api.beginExport());
    expect(button().disabled).toBe(false);
  });

  it("reports a missing trigger, restores the control and allows retry", async () => {
    const api = load();
    api.injectButton();
    document.querySelector('button[aria-label="Session options"]')!.remove();
    await api.exportFullThread();
    expect(button().disabled).toBe(false);
    expect(document.getElementById("pplx-clip-toast")?.textContent).toContain("native export menu");
    document.querySelector("main")!.insertAdjacentHTML("afterbegin", '<button aria-label="Session options">Options</button>');
    const selected = nativeMenu();
    await api.exportFullThread();
    expect(selected).toHaveBeenCalledOnce();
  });

  it("times out a missing menu, dismisses it with Escape, and restores the control", async () => {
    const api = load();
    api.injectButton();
    const trigger = document.querySelector('button[aria-label="Session options"]')!;
    trigger.addEventListener("click", () => trigger.setAttribute("aria-expanded", "true"));
    const escape = vi.fn();
    document.addEventListener("keydown", escape, { once: true });
    const run = api.exportFullThread();
    await vi.advanceTimersByTimeAsync(2100);
    await run;
    expect(escape.mock.calls[0][0].key).toBe("Escape");
    expect(button().disabled).toBe(false);
    expect(document.getElementById("pplx-clip-toast")?.textContent).toContain("Markdown");
  });

  it("ends a stalled download with an error instead of leaving a permanent busy button", async () => {
    nativeMenu();
    const api = load();
    api.injectButton();
    await api.exportFullThread();
    await vi.advanceTimersByTimeAsync(60000);
    expect(button().disabled).toBe(false);
    expect(document.getElementById("pplx-clip-toast")?.textContent).toContain("timed out");
  });

  it("releases interception and retained blobs when an export times out", async () => {
    const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:pending");
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const api = load();
    const run = api.beginExport();
    expect(URL.createObjectURL).not.toBe(create);
    expect(HTMLAnchorElement.prototype.click).not.toBe(click);
    URL.createObjectURL(new Blob(["temporary"]));
    expect(run.blobs.has("blob:pending")).toBe(true);

    await vi.advanceTimersByTimeAsync(60000);
    expect(run.blobs.size).toBe(0);
    expect(URL.createObjectURL).toBe(create);
    expect(HTMLAnchorElement.prototype.click).toBe(click);
    expect(button().disabled).toBe(false);
  });

  it("preserves later page wrappers and makes our retained wrappers inert after export", () => {
    const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:other");
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const api = load();
    const run = api.beginExport();
    const wrappedCreate = URL.createObjectURL;
    const wrappedClick = HTMLAnchorElement.prototype.click;
    const laterCreate = (value: Blob | MediaSource) => wrappedCreate.call(URL, value);
    const laterClick = function (this: HTMLAnchorElement) { return wrappedClick.call(this); };
    URL.createObjectURL = laterCreate;
    HTMLAnchorElement.prototype.click = laterClick;
    api.finishExport(run);

    expect(URL.createObjectURL).toBe(laterCreate);
    expect(HTMLAnchorElement.prototype.click).toBe(laterClick);
    const anchor = document.createElement("a");
    anchor.href = "blob:other";
    anchor.download = "other.md";
    anchor.click();
    expect(click).toHaveBeenCalledOnce();
    expect(URL.createObjectURL(new Blob(["unrelated"]))).toBe("blob:other");
    expect(create).toHaveBeenCalledOnce();
    expect(run.blobs.size).toBe(0);
  });

  it("positions beside the composer and above it when there is no horizontal room", () => {
    const api = load();
    api.injectButton();
    expect(button().style.left).toBe("712px");
    vi.stubGlobal("innerWidth", 720);
    api.updateButtonPosition();
    expect(parseFloat(button().style.left)).toBeLessThanOrEqual(664);
    expect(parseFloat(button().style.bottom)).toBeGreaterThanOrEqual(window.innerHeight - 600 + 12);
  });

  it("hides outside conversation routes and cancels capture on navigation", () => {
    const api = load();
    api.injectButton();
    const run = api.beginExport();
    api.location.pathname = "/";
    api.location.href = "https://www.perplexity.ai/";
    api.updateButtonPosition();
    expect(button().hidden).toBe(true);
    expect(run.cancelled).toBe(true);
    expect(button().disabled).toBe(false);
    expect(document.getElementById("pplx-clip-toast")?.textContent).toContain("changed");
  });

  it("ports light/dark styling and purple hover feedback without rendering message HTML", () => {
    const api = load();
    api.injectButton();
    const light = button().style.background;
    button().dispatchEvent(new MouseEvent("mouseenter"));
    expect(button().style.background).toBe("rgb(127, 109, 242)");
    button().dispatchEvent(new MouseEvent("mouseleave"));
    expect(button().style.background).toBe(light);
    document.documentElement.classList.add("dark");
    api.injectButton();
    expect(button().style.background).not.toBe(light);
    api.showToast("<img src=x onerror=alert(1)>", "error");
    const toast = document.getElementById("pplx-clip-toast")!;
    expect(toast.querySelector("img")).toBeNull();
    expect(toast.getAttribute("role")).toBe("status");
    expect(toast.style.background).toBe(button().style.background);
  });

  it("restores the button after native blob processing, including read and processing failures", async () => {
    const api = load();
    api.injectButton();
    const originalClick = vi.fn();
    const clipboardCopy = vi.fn(async () => true);
    const blobs = new Map<string, { text: () => Promise<string> }>();
    const handle: (href: string, anchor: HTMLAnchorElement, run: ExportRun) => Promise<void> = new Function(
      "finishExport", "fetch", "copyText", "showToast", "dismissPerplexityToasts", "location",
      helper("handleCandidateHref") + "\nreturn handleCandidateHref;",
    )(
      api.finishExport, vi.fn(), clipboardCopy, api.showToast, vi.fn(), api.location,
    );
    const capture = (href: string, anchor: HTMLAnchorElement) => {
      const run = api.beginExport();
      run.blobs = blobs;
      run.originalAnchorClick = originalClick;
      return handle(href, anchor, run);
    };
    const anchor = document.createElement("a");
    blobs.set("blob:success", { text: async () => "Native Markdown" });
    await capture("blob:success", anchor);
    expect(clipboardCopy).toHaveBeenCalledOnce();
    expect(button().disabled).toBe(false);
    expect(blobs.size).toBe(0);
    expect(originalClick).not.toHaveBeenCalled();

    blobs.set("blob:unreadable", { text: async () => { throw new Error("Cannot read blob"); } });
    await capture("blob:unreadable", anchor);
    expect(originalClick).toHaveBeenCalledOnce();
    expect(button().disabled).toBe(false);
    expect(blobs.size).toBe(0);
    expect(document.getElementById("pplx-clip-toast")?.textContent).toContain("saving native file");

    clipboardCopy.mockResolvedValueOnce(false);
    blobs.set("blob:verification-failed", { text: async () => "Native Markdown" });
    await capture("blob:verification-failed", anchor);
    expect(originalClick).toHaveBeenCalledTimes(2);
    expect(button().disabled).toBe(false);
  });

  it("does not copy if navigation occurs while the native blob is being read", async () => {
    const api = load();
    const clipboardCopy = vi.fn();
    const originalClick = vi.fn();
    const blobs = new Map([["blob:late", { text: async () => {
      api.location.href = "https://www.perplexity.ai/session/other";
      return "Old conversation";
    } }]]);
    const capture: (href: string, anchor: HTMLAnchorElement, run: ExportRun) => Promise<void> = new Function(
      "finishExport", "fetch", "copyText", "showToast", "dismissPerplexityToasts", "location",
      helper("handleCandidateHref") + "\nreturn handleCandidateHref;",
    )(
      api.finishExport, vi.fn(), clipboardCopy, api.showToast, vi.fn(), api.location,
    );
    const run = api.beginExport();
    run.blobs = blobs;
    run.originalAnchorClick = originalClick;
    await capture("blob:late", document.createElement("a"), run);
    expect(clipboardCopy).not.toHaveBeenCalled();
    expect(originalClick).toHaveBeenCalledOnce();
    expect(button().disabled).toBe(false);
  });

  it("coalesces layout updates, follows theme changes and reinjects a removed button once", async () => {
    const callbacks: (() => void)[] = [];
    vi.stubGlobal("MutationObserver", class {
      constructor(callback: () => void) { callbacks.push(callback); }
      observe() {}
    });
    const addListener = vi.spyOn(window, "addEventListener");
    const api = load();
    api.start();
    api.start();
    expect(callbacks).toHaveLength(2);
    expect(addListener.mock.calls.filter(([name]) => name === "resize")).toHaveLength(1);
    const light = button().style.background;
    document.documentElement.classList.add("dark");
    callbacks[1]();
    callbacks[1]();
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(16);
    expect(button().style.background).not.toBe(light);
    button().remove();
    callbacks[0]();
    callbacks[0]();
    await vi.advanceTimersByTimeAsync(16);
    expect(document.querySelectorAll("#pplx-obsidian-export-btn")).toHaveLength(1);
    for (const [name, listener, options] of addListener.mock.calls) {
      window.removeEventListener(name, listener, options);
    }
  });
});
