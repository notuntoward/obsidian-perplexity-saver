import { describe, expect, it, vi } from "vitest";
import { forwardWithoutRedirects, installClipboardSink, requestDecision, validateThreadUrl } from "../scripts/perplexity-debug.mjs";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runInNewContext } from "node:vm";

describe("installed userscript comparison", () => {
  const reference = resolve(__dirname, "../browser-userscript/perplexity-obsidian-exporter-direct.user.js");
  const command = resolve(__dirname, "../scripts/compare-userscript.mjs");

  function compare(source: string | Buffer) {
    const directory = mkdtempSync(join(tmpdir(), "pplx-script-"));
    const file = join(directory, "supplied.txt");
    try {
      writeFileSync(file, source);
      return spawnSync(process.execPath, [command, file], { encoding: "utf8" });
    } finally {
      rmSync(file);
      rmdirSync(directory);
    }
  }

  it("accepts identical scripts and differences limited to BOM or line endings", () => {
    const source = readFileSync(reference, "utf8");
    const identical = compare(source);
    expect(identical.status).toBe(0);
    expect(JSON.parse(identical.stdout)).toMatchObject({ byteIdentical: true, contentMatches: true, supplied: { syntax: "valid" } });
    const normalized = compare("\uFEFF" + source.replace(/\r?\n/g, "\r\n"));
    expect(normalized.status).toBe(0);
    expect(JSON.parse(normalized.stdout)).toMatchObject({ byteIdentical: false, contentMatches: true, supplied: { syntax: "valid" } });
  });

  it("reports truncated and different scripts without printing their contents", () => {
    const source = readFileSync(reference, "utf8");
    const truncated = compare(source.slice(0, -100));
    expect(truncated.status).toBe(1);
    expect(JSON.parse(truncated.stdout)).toMatchObject({ contentMatches: false, supplied: { syntax: "unexpected end of input" } });
    const different = compare(source + "\n// private marker");
    expect(different.status).toBe(1);
    expect(JSON.parse(different.stdout)).toMatchObject({ contentMatches: false, supplied: { syntax: "valid" } });
    expect(different.stdout).not.toContain("private marker");
  });

  it("reports missing input explicitly", () => {
    const result = spawnSync(process.execPath, [command], { encoding: "utf8" });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("Usage:");
    const invalid = compare(Buffer.from([0xff]));
    expect(invalid.status).toBe(2);
    expect(invalid.stderr).toContain("decode supplied userscript as UTF-8");
  });
});

describe("anonymous Perplexity debugging boundaries", () => {
  const thread = validateThreadUrl("https://www.perplexity.ai/search/example-thread");

  it("rejects authentication URLs, credentials, tracking parameters and lookalike hosts", () => {
    for (const url of [
      "https://accounts.google.com/",
      "https://www.perplexity.ai.evil.example/search/thread",
      "http://www.perplexity.ai/search/thread",
      "https://user:password@www.perplexity.ai/search/thread",
      "https://www.perplexity.ai:9222/search/thread",
      "https://www.perplexity.ai/search/thread?token=secret",
      "https://www.perplexity.ai/search/thread#secret",
      "https://www.perplexity.ai/settings",
    ]) {
      expect(() => validateThreadUrl(url)).toThrow();
    }
  });

  it("permits thread canonicalization and assets but blocks other navigation and mutations", () => {
    expect(requestDecision("https://perplexity.ai/search/example-thread/", "GET", true, thread)).toBeNull();
    expect(requestDecision("https://www.perplexity.ai/_next/static/script.js", "GET", false, thread)).toBeNull();
    expect(requestDecision("https://challenges.cloudflare.com/widget.js", "GET", false, thread)).toBeNull();
    expect(requestDecision("https://accounts.google.com/", "GET", true, thread)).toBe("navigation");
    expect(requestDecision("https://www.perplexity.ai/search/another-thread", "GET", true, thread)).toBe("navigation");
    expect(requestDecision(thread.href + "?token=secret", "GET", true, thread)).toBe("navigation");
    expect(requestDecision("https://www.perplexity.ai/api/query", "POST", false, thread)).toBe("method");
    expect(requestDecision("http://127.0.0.1:27124/lit-note", "GET", false, thread)).toBe("scheme-or-authority");
    expect(requestDecision("https://perplexity.ai.evil.example/script.js", "GET", false, thread)).toBe("host");
  });

  it("allows only the approved public session and its thread-view selector", () => {
    const session = validateThreadUrl("https://www.perplexity.ai/session/example?view=thread");
    expect(requestDecision("https://www.perplexity.ai/session/example", "GET", true, session)).toBeNull();
    expect(requestDecision("https://www.perplexity.ai/session/example?view=thread", "GET", true, session)).toBeNull();
    expect(requestDecision("https://www.perplexity.ai/session/other?view=thread", "GET", true, session)).toBe("navigation");
    for (const url of [
      "https://www.perplexity.ai/session/example?view=thread&token=secret",
      "https://www.perplexity.ai/session/example?view=other",
      "https://www.perplexity.ai/search/example?view=thread",
    ]) expect(() => validateThreadUrl(url)).toThrow();
    expect(requestDecision("https://www.perplexity.ai/session/example?token=secret", "GET", true, session)).toBe("navigation");
    expect(requestDecision("https://www.perplexity.ai/session/example?view=thread", "POST", true, session)).toBe("method");
  });

  it("intercepts both userscript and native clipboard writes without touching the host clipboard", async () => {
    const isolated = runInNewContext(`(${installClipboardSink.toString()})(); ({
      writeGrant: GM_setClipboard,
      writeNative: navigator.clipboard.writeText,
      sink: __perplexityDebugClipboard,
    })`, { navigator: {} });

    isolated.writeGrant("grant output");
    expect(isolated.sink.writes).toBe(1);
    expect(isolated.sink.text).toBe("grant output");
    await isolated.writeNative("native output");
    expect(isolated.sink.writes).toBe(2);
    expect(isolated.sink.text).toBe("native output");
  });

  it.each([
    { status: 302, headers: { location: "https://accounts.google.com/" }, blocked: "redirect" },
    { status: 200, headers: { "cf-mitigated": "challenge" }, blocked: "challenge" },
    { status: 200, headers: {}, blocked: null },
  ])("enforces the upstream navigation response policy ($status, $blocked)", async ({ status, headers, blocked }) => {
    const response = { status: () => status, headers: () => headers, dispose: vi.fn() };
    const route = {
      fetch: vi.fn().mockResolvedValue(response),
      fulfill: vi.fn(),
      request: vi.fn().mockReturnValue({ isNavigationRequest: () => true }),
    };
    const block = vi.fn();

    await forwardWithoutRedirects(route, block);

    expect(route.fetch).toHaveBeenCalledWith(expect.objectContaining({ maxRedirects: 0 }));
    if (blocked) {
      expect(block).toHaveBeenCalledWith(blocked);
      expect(route.fulfill).not.toHaveBeenCalled();
    } else {
      expect(block).not.toHaveBeenCalled();
      expect(route.fulfill).toHaveBeenCalledWith({ response });
    }
    expect(response.dispose).toHaveBeenCalledOnce();
  });
});
