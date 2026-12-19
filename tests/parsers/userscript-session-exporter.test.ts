// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { parsePerplexityDialog } from "../../src/parsers/perplexity";
import { buildNoteBody } from "../../src/normalize/buildNote";
import { deduplicateDialogCitations } from "../../src/normalize/turns";

interface SessionTurn {
  id: string;
  prompt: string;
  response: string;
  sources: { url: string }[];
}

interface AnnotatedExport {
  text: string;
  warnings: number[];
  unverifiedSourceTurns?: number[];
}

const script = readFileSync(resolve(__dirname, "../../browser-userscript/perplexity-obsidian-exporter-direct.user.js"), "utf8");

function helper(name: string) {
  const match = script.match(new RegExp(`  (?:async )?function ${name}\\([^]*?\\n  \\}`));
  if (!match) throw new Error(`Missing production helper: ${name}`);
  return match[0];
}

function load(fetcher = vi.fn()) {
  const names = [
    "buildComparableWithMap", "stripLogo", "sessionComparable", "sessionMarkdownMarkers",
    "parseSessionApiAnswer", "sessionTurnsFromResults", "readSessionTurns", "normalizeSourceUrl",
    "displaySourceUrl", "sessionSourceMatches", "matchSessionChunk", "cleanSessionCitationLabels",
    "annotateSessionConversation",
  ];
  const api: {
    sessionTurnsFromResults: (results: unknown) => SessionTurn[];
    readSessionTurns: () => Promise<SessionTurn[]>;
    annotateSessionConversation: (text: string, turns: SessionTurn[]) => AnnotatedExport;
    stripLogo: (text: string) => { result: string; removed: boolean };
  } = new Function("document", "fetch", "location", "const SCRIPT_VERSION = 'test';\n" + names.map(helper).join("\n") +
    "\nreturn { sessionTurnsFromResults, readSessionTurns, annotateSessionConversation, stripLogo };")(
      document, fetcher, new URL("https://www.perplexity.ai/session/test"),
    );
  return api;
}

function turns(): SessionTurn[] {
  return [
    {
      id: "first", prompt: "Assess this:\n\nA long first paragraph.\n\nThe hidden final paragraph.",
      response: "## Assessment\n\nFirst answer with B&O and $1 million.[1]\n\n---\n\nIts final paragraph.",
      sources: [{ url: "https://example.com/first" }, { url: "https://example.com/unused" }],
    },
    {
      id: "second", prompt: "<q>\n\n> A quoted passage from the answer.\n\n</q> What is the total?",
      response: "Combined, B&O and sales make up the total.[1]\n\n| Measure | Share |\n| :-- | :-- |\n| Combined | 70% |",
      sources: [{ url: "https://example.com/second" }],
    },
    {
      id: "third", prompt: "Check this:\n\nThe complete revised prompt.\n\nIts hidden last paragraph.",
      response: "## Verdict\n\nThird answer with a code example:\n\n```md\n---\n# Not another turn\n```\n\nEnd of answer.[1]",
      sources: [{ url: "https://example.com/third" }],
    },
  ];
}

function results(data = turns()) {
  return data.map(t => ({
    uuid: t.id, query_str: t.prompt, status: "COMPLETED",
    blocks: [
      { workflow_block: {
        status: "WORKFLOW_COMPLETED",
        steps: [{ items: [{
          type: "WORKFLOW_ITEM_TEXT", variant: "answer",
          payload: { text_payload: { text: t.response, is_streaming: false } },
        }] }],
      } },
      { web_result_block: { web_results: t.sources } },
    ],
  }));
}

function apiEntries(data = turns()) {
  return data.map(t => ({
    uuid: t.id, query_str: t.prompt, status: "completed",
    text: JSON.stringify([{ content: { answer: JSON.stringify({
      answer: t.response, web_results: t.sources,
    }) } }]),
  }));
}

function nativeExport(data = turns()) {
  return data.map((t, i) => {
    const prompt = i === 1 ? "# \\<q>\n\n> A quoted passage from the answer.\n\n\\</q> What is the total?\n\n" : "";
    const answer = t.response.replace(/\[(\d+)\]/g, `[^${i + 1}_$1]`).replace(/B&O/g, "B\\&O");
    const sources = t.sources.map((s, j) => `[^${i + 1}_${j + 1}]: ${s.url}`).join("\n\n");
    return prompt + answer + '\n\n<span style="display:none"></span>\n\n<div align="center">⁂</div>\n\n' + sources;
  }).join("\n\n---\n\n");
}

function attachmentExport() {
  const upload = "https://ppl-ai-file-upload.s3.amazonaws.com/web/direct-files/attachments";
  const data = [{
    ...turns()[0],
    response: "## Suggested edits\n\nUse the first image.[1] Follow the guide.[2]\n\nCompare the final image.[3]",
    sources: [
      { url: `${upload}/images/123/first/preview.jpg` },
      { url: `${upload}/123/second/style%20guide.md?download=1` },
      { url: `${upload}/images/123/third/preview.jpg` },
      { url: "https://example.com/web-source" },
    ],
  }];
  const native = nativeExport(data)
    .replace('<span style="display:none"></span>', '<span style="display:none">[^1_1][^1_2][^1_3][^1_4]</span>')
    .replace(data[0].sources[0].url, "preview.jpg")
    .replace(data[0].sources[1].url, "style guide.md")
    .replace(data[0].sources[2].url, "preview.jpg");
  return { data, native };
}

function canceledStatusEntry(assets?: unknown) {
  const description = "Checking related repositories";
  return {
    uuid: "canceled", query_str: "Review these repositories.\n\nPreserve this final paragraph.", status: "COMPLETED",
    blocks: [
      { plan_block: { goals: [{ description }, { description }] } },
      { workflow_block: { status: "WORKFLOW_CANCELED", steps: [
        { title: "Planning the review", items: [] },
        { title: description, items: [{ type: "WORKFLOW_ITEM_CONTENT" }] },
        { title: description, items: [] },
      ] } },
      { web_result_block: { web_results: [{
        url: "https://ppl-ai-file-upload.s3.amazonaws.com/web/direct-files/attachments/images/123/first/image.jpg",
      }] } },
      ...(assets === undefined ? [] : [{ unified_assets_block: { assets } }]),
    ],
  };
}

describe("native session exports", () => {
  it("restores omitted prompts, preserves quoted context, answers and every source", () => {
    const data = turns();
    const output = load().annotateSessionConversation(nativeExport(), data);
    expect(output.warnings).toEqual([]);
    expect(output.text.match(/<!-- PPLX-TURN /g)).toHaveLength(3);
    for (const [i, t] of data.entries()) {
      expect(output.text).toContain(`<!-- PPLX-ROLE: prompt -->\n${t.prompt}\n`);
      expect(output.text).toContain(t.response.replace(/\[(\d+)\]/g, `[^${i + 1}_$1]`).replace(/B&O/g, "B\\&O"));
      for (const s of t.sources) expect(output.text).toContain(s.url);
    }
    expect(output.text).not.toContain('display:none');
    expect(output.text).not.toContain("Read more");
    expect(output.text).not.toContain("# \\<q>");
  });

  it("verifies the supplied export's 18/16/6 source-list shape", () => {
    const data = turns().map((t, i) => ({
      ...t, sources: Array.from({ length: [18, 16, 6][i] }, (_, j) => ({ url: `https://example.com/${i}/${j}` })),
    }));
    const output = load().annotateSessionConversation(nativeExport(data), data);
    expect([...output.text.matchAll(/^\[\^1_\d+\]:/gm)]).toHaveLength(18);
    expect([...output.text.matchAll(/^\[\^2_\d+\]:/gm)]).toHaveLength(16);
    expect([...output.text.matchAll(/^\[\^3_\d+\]:/gm)]).toHaveLength(6);
  });

  it("supports uncited answers without inventing sources", () => {
    const data = [{ ...turns()[0], response: "An answer with no web search.", sources: [] }];
    const output = load().annotateSessionConversation(nativeExport(data), data);
    expect(output.text).toContain("<!-- PPLX-ROLE: sources -->\n(none)");
  });

  it("preserves uncited listed native-only entries while verifying structured sources", () => {
    const data = [{ ...turns()[0], response: "A verified claim.[1]" }];
    const native = nativeExport(data)
      .replace('<span style="display:none"></span>',
        '<span style="display:none">[^1_1][^1_2][^1_3][^1_4]</span>') +
      "\n\n[^1_3]: projects.example_memory\n\n[^1_4]: https://example.com/related-thread";
    const api = load();
    const output = api.annotateSessionConversation(native, data);
    expect(output.unverifiedSourceTurns).toEqual([1]);
    expect(output.text).toContain("[^1_3]: projects.example_memory");
    expect(output.text).toContain("[^1_4]: https://example.com/related-thread");
    const dialog = parsePerplexityDialog(output.text);
    deduplicateDialogCitations(dialog);
    const note = buildNoteBody(dialog);
    expect(note.sourceLines).toHaveLength(4);
    expect(note.body).toContain("[^1_3]: `projects.example_memory`");
    expect(note.body).toContain("[^1_4]: <https://example.com/related-thread>");
    expect(() => api.annotateSessionConversation(native.replace("https://example.com/first", "https://example.com/wrong"), data)).toThrow(/verify/i);
    expect(() => api.annotateSessionConversation(native.replace("A verified claim", "A different claim"), data)).toThrow(/verify/i);
    expect(() => api.annotateSessionConversation(native.replace("A verified claim.[^1_1]", "A verified claim.[^1_3]"), data)).toThrow(/verify/i);
    expect(() => api.annotateSessionConversation(native.replace("[^1_3][^1_4]</span>", "[^1_4]</span>"), data)).toThrow(/verify/i);
    expect(() => api.annotateSessionConversation(native.replace("[^1_3]: projects.example_memory", "[^1_5]: projects.example_memory"), data)).toThrow(/verify/i);
    expect(() => api.annotateSessionConversation(native.replace("projects.example_memory", "javascript:alert(1)"), data)).toThrow(/verify/i);
  });

  it("verifies and imports mixed sessions whose uncited turns omit the web-result block", () => {
    const data = turns();
    data[1] = { ...data[1], response: "An answer without a web search.", sources: [] };
    const structured = results(data);
    structured[1].blocks = structured[1].blocks.filter(b => !b.web_result_block);
    const api = load();
    expect(api.sessionTurnsFromResults(structured)).toEqual(data);
    const output = api.annotateSessionConversation(nativeExport(data), api.sessionTurnsFromResults(structured));
    const dialog = parsePerplexityDialog(output.text);
    expect(output.warnings).toEqual([]);
    expect(dialog.turns.map(t => t.role)).toEqual(["prompt", "ai", "prompt", "ai", "prompt", "ai"]);
    expect(dialog.turns[3].rawText).toBe(data[1].response);
    expect(dialog.turns[3].citations).toEqual([]);
    expect(dialog.turns[5].citations[0].url).toBe(data[2].sources[0].url);
  });

  it.each([undefined, null, {}, [{ url: null }]])(
    "rejects a present web-result block with malformed sources: %j",
    (web_results) => {
      const structured = results();
      const block = structured[0].blocks.find(b => b.web_result_block)!;
      Object.assign(block, { web_result_block: { web_results } });
      expect(() => load().sessionTurnsFromResults(structured)).toThrow(/incomplete|unsupported/i);
    },
  );

  it("rejects unresolved citations even when the web-result block is absent", () => {
    const data = [{ ...turns()[0], response: "A claim.[1]", sources: [] }];
    const structured = results(data);
    structured[0].blocks = structured[0].blocks.filter(b => !b.web_result_block);
    const api = load();
    const extracted = api.sessionTurnsFromResults(structured);
    expect(() => api.annotateSessionConversation(nativeExport(data), extracted)).toThrow(/verify/i);
  });

  it("accepts native footnotes added for named references while retaining numbered citations", () => {
    const data = [{ ...turns()[0], response: "An answer.[1] Another fact [Publisher]." }];
    const native = nativeExport(data).replace("[Publisher]", "[Publisher][^1_2]");
    expect(load().annotateSessionConversation(native, data).text).toContain("Another fact Publisher[^1_2].");
  });

  it("restores a named citation that native export turns into multiline math inside a table", () => {
    const label = "ITEP *Washington: Who Pays? 7th Edition*";
    const data = [{
      ...turns()[0],
      response: `| Claim | Note |\n| :-- | :-- |\n| Tax | See [${label}]. More text. |\n\n## Suggested edits\n\nKeep these edits.`,
    }];
    const native = nativeExport(data).replace(`[${label}]`, () => `$$   \n${label}\n$$[^1_1]`);
    const output = load().annotateSessionConversation(native, data).text;
    expect(output).toContain(`| Tax | See ${label}[^1_1]. More text. |`);
    expect(output).not.toContain("$$");
    expect(output).toContain("## Suggested edits\n\nKeep these edits.");
    expect(parsePerplexityDialog(output).turns[1].citations[0].url).toBe(data[0].sources[0].url);
  });

  it("removes numeric display-math artifacts immediately after native footnotes in tables", () => {
    const data = [{
      ...turns()[0],
      response: "| Fact | Source |\n| :-- | :-- |\n| PDF.js [2] | A ready-made tree.[1] |",
      sources: [{ url: "https://example.com/pdf-outline" }, { url: "https://example.com/first" }],
    }];
    const native = nativeExport(data)
      .replace("PDF.js [^1_2]", () => "PDF.js [^1_2]$$\n5\n$$")
      .replace("A ready-made tree.[^1_1]", () => "A ready-made tree.[^1_1]$$\n6\n$$");
    expect(native).toContain("[^1_2]$$\n5\n$$");
    expect(native).toContain("[^1_1]$$\n6\n$$");
    const api = load();
    const output = api.annotateSessionConversation(native, data).text;
    const dialog = parsePerplexityDialog(output);
    expect(dialog.turns[1].rawText).toBe(
      "| Fact | Source |\n| :-- | :-- |\n| PDF.js [^1_2] | A ready-made tree.[^1_1] |",
    );
    expect(dialog.turns[1].citations.map(c => c.url)).toEqual(data[0].sources.map(s => s.url));
    for (const changed of [
      native.replace("ready-made", "different"),
      native.replace("https://example.com/first", "https://example.com/wrong"),
      native.replace("[^1_2]$$\n5\n$$", "[^1_3]$$\n5\n$$"),
    ]) {
      expect(() => api.annotateSessionConversation(changed, data)).toThrow(/verify/i);
    }
  });

  it("preserves numeric math after a citation when it belongs to the structured answer", () => {
    const data = [{
      ...turns()[0],
      response: "A cited value.[1]$$\n5\n$$\n\nContinue.",
    }];
    const output = load().annotateSessionConversation(nativeExport(data), data).text;
    expect(output).toContain("A cited value.[^1_1]$$\n5\n$$\n\nContinue.");
  });

  it("preserves numeric math and citation examples inside fenced code", () => {
    const data = [{
      ...turns()[0],
      response: "A cited fact.[1]\n\n```md\nExample [2]$$\n6\n$$\n```\n\nContinue.",
    }];
    const output = load().annotateSessionConversation(nativeExport(data), data).text;
    expect(output).toContain("```md\nExample [^1_2]$$\n6\n$$\n```");
  });

  it("repairs an artifact without removing different numeric math from the same answer", () => {
    const data = [{
      ...turns()[0],
      response: "| Fact | Value |\n| :-- | :-- |\n| Source [1] | PDF |\n\nA value.[2]$$\n6\n$$",
    }];
    const native = nativeExport(data).replace("Source [^1_1]", () => "Source [^1_1]$$\n5\n$$");
    const output = load().annotateSessionConversation(native, data).text;
    expect(output).toContain("| Source [^1_1] | PDF |");
    expect(output).toContain("A value.[^1_2]$$\n6\n$$");
  });

  it("preserves actual math and code instead of treating every dollar block as a citation", () => {
    const data = [{
      ...turns()[0],
      response: "A [Publisher] label.\n\n$$\nx^2\n$$[1]\n\n```md\n$$\nPublisher\n$$\n```\n\nEnd.",
    }];
    const native = nativeExport(data);
    const output = load().annotateSessionConversation(native, data).text;
    expect(output).toContain("$$\nx^2\n$$[^1_1]");
    expect(output).toContain("```md\n$$\nPublisher\n$$\n```");
    expect(output).toContain("A [Publisher] label.");
  });

  it("unwraps only confirmed labels beside native footnotes, preserving links, code and other brackets", () => {
    const data = [{
      ...turns()[0],
      response: "A fact [Publisher]. Another [unrelated] label.\n\n[Real link](https://example.com/link)\n\n`[Publisher][^1_1]`\n\n``multi-line code\n[Publisher][^1_1]\nend``\n\n```md\n[Publisher][^1_1]\n```",
    }];
    const native = nativeExport(data).replace("A fact [Publisher].", "A fact [Publisher].[^1_1]");
    const output = load().annotateSessionConversation(native, data).text;
    expect(output).toContain("A fact Publisher.[^1_1]");
    expect(output).toContain("Another [unrelated] label.");
    expect(output).toContain("[Real link](https://example.com/link)");
    expect(output).toContain("`[Publisher][^1_1]`");
    expect(output).toContain("``multi-line code\n[Publisher][^1_1]\nend``");
    expect(output).toContain("```md\n[Publisher][^1_1]\n```");
    expect(output).toContain("[^1_1]: https://example.com/first");
  });

  it("does not validate example citations inside fenced Markdown as live sources", () => {
    const data = turns().slice(0, 2);
    data[1] = {
      ...data[1],
      response: "A verified claim.[1]\n\n```markdown\n## Risks\nPrivate APIs can break [2][18].\n\n[^7_99]: Example definition, not a source.\n```\n\nEnd of answer.",
      sources: Array.from({ length: 17 }, (_, i) => ({ url: `https://example.com/source-${i + 1}` })),
    };
    const native = nativeExport(data);
    const api = load();
    const output = api.annotateSessionConversation(native, data);
    expect(output.warnings).toEqual([]);
    expect(output.text).toContain("Private APIs can break [^2_2][^2_18].");
    expect(output.text).toContain("[^7_99]: Example definition, not a source.");
    expect([...output.text.matchAll(/^\[\^2_\d+\]:/gm)]).toHaveLength(17);
    expect(() => api.annotateSessionConversation(native.replace("can break", "cannot break"), data)).toThrow(/verify/i);
    expect(() => api.annotateSessionConversation(native.replace("A verified claim.[^2_1]", "A verified claim.[^2_18]"), data)).toThrow(/verify/i);
  });

  it("ignores inline code references without hiding real citations on the same line", () => {
    const data = [{
      ...turns()[0],
      response: "Use `[18]` and ``[^7_99]`` as examples. A real claim.[1]\n\n``multi-line example\n[19]\nend``",
    }];
    const native = nativeExport(data);
    const api = load();
    const output = api.annotateSessionConversation(native, data);
    expect(output.text).toContain("Use `[^1_18]` and ``[^7_99]`` as examples. A real claim.[^1_1]");
    expect(output.text).toContain("``multi-line example\n[^1_19]\nend``");
    expect(() => api.annotateSessionConversation(native.replace("A real claim.[^1_1]", "A real claim.[^1_18]"), data)).toThrow(/verify/i);
  });

  it.each([false, true])("keeps pasted prompt footnotes separate from answer sources (cited answer: %s)", (cited) => {
    const prompt = "Evaluate this pasted writeup:\n\nA pasted claim.[^7_99]\n\n[^7_99]: https://example.com/pasted-source";
    const data = [{
      ...turns()[0], prompt,
      response: cited ? "My assessment.[1]" : "My assessment without web search.",
      sources: cited ? turns()[0].sources : [],
    }];
    const native = `# ${prompt}\n\n${nativeExport(data)}`;
    const api = load();
    const output = api.annotateSessionConversation(native, data);
    expect(output.warnings).toEqual([]);
    expect(output.text).toContain(`<!-- PPLX-ROLE: prompt -->\n${prompt}`);
    expect(output.text.split("<!-- PPLX-ROLE: sources -->")[1]).toBe(
      cited ? "\n[^1_1]: https://example.com/first\n\n[^1_2]: https://example.com/unused" : "\n(none)",
    );
    if (cited) {
      expect(() => api.annotateSessionConversation(native.replace("[^1_1]: https://example.com/first", ""), data)).toThrow(/verify/i);
    }
  });

  it("accepts a source URL that differs only by %-escaping and writes the encoded form", () => {
    // Real Perplexity data: the structured value is percent-encoded while the
    // native Markdown can contain a raw space for the same source
    // (".../84%200013_April25.pdf" vs ".../84 0013_April25.pdf"). Requiring
    // identical spelling failed verification for the whole turn.
    const data = [{
      ...turns()[0],
      response: "An answer.[1]",
      sources: [{ url: "https://example.com/reports/84%200013_April25.pdf" }],
    }];
    const native = nativeExport(data).replace("84%200013_April25.pdf", "84 0013_April25.pdf");
    const output = load().annotateSessionConversation(native, data);
    expect(output.warnings).toEqual([]);
    expect(output.text).toContain("[^1_1]: https://example.com/reports/84%200013_April25.pdf");
    expect(output.text).not.toContain("84 0013_April25.pdf");
  });

  it.each([false, true])("restores distinct URLs for repeated attachment filenames (includes web source: %s)", (withWebSource) => {
    const { data, native } = attachmentExport();
    const text = withWebSource ? native : native
      .replace("[^1_4]</span>", "</span>")
      .replace("\n\n[^1_4]: https://example.com/web-source", "");
    if (!withWebSource) data[0].sources.pop();
    const api = load();
    const output = api.annotateSessionConversation(text, api.sessionTurnsFromResults(apiEntries(data)));
    const dialog = parsePerplexityDialog(output.text);
    expect(output.warnings).toEqual([]);
    expect(dialog.turns.map(t => t.role)).toEqual(["prompt", "ai"]);
    expect(dialog.turns[0].rawText).toBe(data[0].prompt);
    expect(output.text).toContain("Use the first image.[^1_1] Follow the guide.[^1_2]\n\nCompare the final image.[^1_3]");
    expect(dialog.turns[1].citations.map(c => c.url)).toEqual(data[0].sources.map(s => s.url));
    expect(output.text).not.toContain('display:none');
  });

  it.each([
    ["wrong filename", "[^1_2]: style guide.md", "[^1_2]: other guide.md"],
    ["wrong footnote number", "[^1_2]: style guide.md", "[^1_3]: style guide.md"],
    ["missing definition", "[^1_2]: style guide.md", ""],
    ["web URL replaced by its basename", "[^1_4]: https://example.com/web-source", "[^1_4]: web-source"],
  ])("rejects a mixed attachment export with %s", (_label, original, changed) => {
    const { data, native } = attachmentExport();
    expect(() => load().annotateSessionConversation(native.replace(original, changed), data)).toThrow(/verify/i);
  });

  it("verifies Markdown-escaped source query separators and emits the structured URL", () => {
    const url = "https://www.tampermonkey.net/changelog.php?locale=en&more=true&show=neuu";
    const data = [{ ...turns()[0], response: "An answer.[1]", sources: [{ url }] }];
    const native = nativeExport(data).replace(url, url.replace(/&/g, "\\&"));
    const output = load().annotateSessionConversation(native, data);
    expect(output.warnings).toEqual([]);
    expect(output.text).toContain(`[^1_1]: ${url}`);
    expect(output.text).not.toContain("\\&");
    expect(parsePerplexityDialog(output.text).turns[1].citations[0].url).toBe(url);
    expect(() => load().annotateSessionConversation(native.replace("more=true", "more=false"), data)).toThrow(/verify/i);
    expect(() => load().annotateSessionConversation(native.replace(/\\&/g, "%26"), data)).toThrow(/verify/i);
  });

  it("verifies Markdown escapes for dollar signs, underscores and parentheses in source URLs", () => {
    const url = "https://example.com/Income_Over_$1_Million_(2026)";
    const data = [{ ...turns()[0], response: "An answer.[1]", sources: [{ url }] }];
    const native = nativeExport(data).replace(url, url.replace(/[$_()]/g, "\\$&"));
    const output = load().annotateSessionConversation(native, data);
    expect(output.warnings).toEqual([]);
    expect(output.text).toContain(`[^1_1]: ${url}`);
    expect(() => load().annotateSessionConversation(native.replace("Million", "Billion"), data)).toThrow(/verify/i);
  });

  it.each(["&amp;", "&#38;", "&#x26;"])("decodes API source URL entities (%s) before verification and output", (entity) => {
    const url = "https://app.leg.wa.gov/RCW/default.aspx?cite=26.04.010&pdf=true";
    const data = [{ ...turns()[0], response: "An answer.[1]", sources: [{ url }] }];
    const encoded = [{ ...data[0], sources: [{ url: url.replace("&", entity) }] }];
    const api = load();
    const extracted = api.sessionTurnsFromResults(apiEntries(encoded));
    expect(extracted).toEqual(data);
    const native = nativeExport(data).replace(url, url.replace("&", "\\&"));
    const output = api.annotateSessionConversation(native, extracted);
    expect(output.warnings).toEqual([]);
    expect(output.text).toContain(`[^1_1]: ${url}`);
    expect(parsePerplexityDialog(output.text).turns[1].citations[0].url).toBe(url);
  });

  it("imports the assembled output as three complete prompt/answer pairs with sources", () => {
    const output = load().annotateSessionConversation(nativeExport(), turns());
    const dialog = parsePerplexityDialog(output.text);
    expect(dialog.turns.map(t => t.role)).toEqual(["prompt", "ai", "prompt", "ai", "prompt", "ai"]);
    expect(dialog.turns[0].rawText).toBe(turns()[0].prompt);
    expect(dialog.turns[2].rawText).toContain("> A quoted passage from the answer.");
    expect(dialog.turns[4].rawText).toBe(turns()[2].prompt);
    expect(dialog.turns[1].citations.map(c => c.url)).toEqual(turns()[0].sources.map(s => s.url));
    expect(dialog.turns[3].citations[0].url).toBe(turns()[1].sources[0].url);
    expect(dialog.turns[5].citations[0].url).toBe(turns()[2].sources[0].url);
  });

  it("does not ignore missing non-ASCII answer text during verification", () => {
    const data = [{ ...turns()[0], response: "An answer: \u4f60\u597d\u4e16\u754c.[1]" }];
    expect(load().annotateSessionConversation(nativeExport(data), data).warnings).toEqual([]);
    expect(() => load().annotateSessionConversation(nativeExport(data).replace("\u4e16\u754c", ""), data)).toThrow(/verify/i);
  });

  it("verifies code between comparison operators rather than treating it as HTML", () => {
    const data = [{ ...turns()[0], response: "Compare: `a < 20 && b > 10`.[1]" }];
    expect(() => load().annotateSessionConversation(nativeExport(data).replace("< 20 && b >", ""), data)).toThrow(/verify/i);
    expect(load().annotateSessionConversation(nativeExport(data), data).warnings).toEqual([]);
  });

  it.each([
    ["missing response text", (s: string) => s.replace("Its final paragraph.", "")],
    ["extra response text", (s: string) => s.replace("Its final paragraph.", "Its final paragraph. Unexpected extra text.")],
    ["wrong source URL", (s: string) => s.replace("https://example.com/first", "https://example.com/wrong")],
    ["missing source", (s: string) => s.replace("[^1_2]: https://example.com/unused", "")],
    ["unresolved citation", (s: string) => s.replace("[^1_1]", "[^1_99]")],
    ["changed citation", (s: string) => s.replace("[^1_1]", "[^1_2]")],
    ["extra turn", (s: string) => s + "\n\n---\n\nAn extra answer."],
    ["missing turn", (s: string) => s.slice(0, s.indexOf("\n\n---\n\n# \\<q>"))],
  ])("rejects %s instead of guessing or silently dropping content", (_label, change) => {
    expect(() => load().annotateSessionConversation(change(nativeExport()), turns())).toThrow(/verify|verified/i);
  });

  it("names the failed verification check so session drift is diagnosable", () => {
    const data = turns();
    // Drop one source definition: the native export no longer matches the
    // structured source list, which is the most common Perplexity drift.
    const native = nativeExport(data).replace("[^1_2]: https://example.com/unused", "");
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(() => load().annotateSessionConversation(native, data)).toThrow(/verify/i);
      const report = spy.mock.calls
        .map((call) => String(call[0]))
        .find((message) => message.includes("[PPLX Session Diag]"));
      expect(report).toBeTruthy();
      const payload = JSON.parse(String(report).slice(String(report).indexOf("{")));
      expect(payload.failedTurn).toBe(1);
      expect(payload.reactSources).toBe(2);
      // The fixture answer contains an internal "---", so the first sampled
      // chunk is truncated there (no definitions) and a later attempt covers
      // the real turn chunk (one of the two expected definitions).
      const sourceCounts = payload.attempts
        .flatMap((attempt: { reasons: { reason: string; nativeSources?: number }[] }) => attempt.reasons)
        .filter((reason: { reason: string }) => reason.reason === "source-count")
        .map((reason: { nativeSources?: number }) => reason.nativeSources);
      expect(sourceCounts).toContain(0);
      expect(sourceCounts).toContain(1);
      expect(payload.attempts[0].reasons[0].reactSources).toBe(2);
    } finally {
      spy.mockRestore();
    }
  });

  it("reports the answer mismatch after an exported prompt instead of comparing against the prompt", () => {
    const data = [{ ...turns()[0], prompt: "A distinct prompt", response: "A".repeat(100) + "expected ending" }];
    const native = "# A distinct prompt\n\n" + nativeExport(data).replace("expected ending", "different ending");
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(() => load().annotateSessionConversation(native, data)).toThrow(/verify/i);
      const report = spy.mock.calls.map(call => String(call[0]))
        .find(message => message.includes("[PPLX Session Diag]"));
      expect(report).toBeTruthy();
      const payload = JSON.parse(String(report).slice(String(report).indexOf("{")));
      const reason = payload.attempts.flatMap((attempt: { reasons: { reason: string }[] }) => attempt.reasons)
        .find((entry: { reason: string }) => entry.reason === "answer-mismatch");
      expect(reason.commonPrefix).toBe(100);
      expect(reason.actualAround).toContain("differentending");
      expect(reason.expectedAround).toContain("expectedending");
    } finally {
      spy.mockRestore();
    }
  });

  it("reports bounded unmatched trailing content instead of silently discarding it", () => {
    const data = turns();
    const extra = "Unexpected additional answer. ".repeat(100);
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(() => load().annotateSessionConversation(nativeExport(data) + "\n\n---\n\n" + extra, data))
        .toThrow("Could not verify all session export turns.");
      const report = spy.mock.calls.map(call => String(call[0]))
        .find(message => message.includes("[PPLX Session Diag]"));
      expect(report).toBeTruthy();
      const payload = JSON.parse(String(report).slice(String(report).indexOf("{")));
      expect(payload.reason).toBe("unmatched-trailing-content");
      expect(payload.turnCount).toBe(3);
      expect(payload.remainingLength).toBe(extra.trim().length);
      expect(payload.head).toBe(extra.slice(0, 240));
      expect(payload.tail).toBe(extra.trim().slice(-240));
    } finally {
      spy.mockRestore();
    }
  });

  it("reads all paginated API turns instead of partial React placeholders", async () => {
    document.body.innerHTML = '<main><div data-message-bubble="right"></div></main>';
    const trap = vi.fn(() => { throw new Error("React state was read"); });
    Object.defineProperty(document.querySelector("[data-message-bubble]"), "__reactFiber$test", { enumerable: true, get: trap });
    const expected = [...turns(), {
      ...turns()[0], id: "fourth", prompt: "One more question.", response: "Fourth answer.[1]",
    }].map((turn, i) => ({
      ...turn, sources: Array.from({ length: [10, 15, 16, 4][i] }, (_, j) => ({ url: `https://example.com/${i}/${j}` })),
    }));
    const entries = apiEntries(expected);
    const fetcher = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ entries: entries.slice(0, 1), has_next_page: true, next_cursor: "page&2" }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ entries: entries.slice(1), has_next_page: false, next_cursor: null }) });
    const api = load(fetcher);
    const data = await api.readSessionTurns();
    expect(data).toEqual(expected);
    expect(api.annotateSessionConversation(nativeExport(expected), data).warnings).toEqual([]);
    const urls = fetcher.mock.calls.map(call => new URL(String(call[0])));
    expect(urls[0].pathname).toBe("/rest/thread/test");
    expect(urls[0].searchParams.get("from_first")).toBe("true");
    expect(urls[1].searchParams.get("cursor")).toBe("page&2");
    expect(fetcher.mock.calls[0][1].signal).toBe(fetcher.mock.calls[1][1].signal);
    expect(trap).not.toHaveBeenCalled();
  });

  it("imports a paginated session with code, tables, and an attachment without dropping content", async () => {
    const data = [
      {
        id: "one", prompt: "Full opening prompt.\n\nA second paragraph.",
        response: "## Overview\n\nA claim.[1]\n\n```md\n---\n[^9_9]: example\n```",
        sources: [{ url: "https://example.com/source" }],
      },
      {
        id: "two", prompt: "A follow-up",
        response: "## Table\n\n| Item | Source |\n| :-- | :-- |\n| Guide | Cited.[1] |",
        sources: [{ url: "https://ppl-ai-file-upload.s3.amazonaws.com/web/direct-files/attachments/123/style%20guide.md?download=1" }],
      },
    ];
    const entries = apiEntries(data);
    const fetcher = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ entries: entries.slice(0, 1), has_next_page: true, next_cursor: "next" }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ entries: entries.slice(1), has_next_page: false }) });
    const native = [
      "## Overview\n\nA claim.[^1_1]\n\n```md\n---\n[^9_9]: example\n```\n\n[^1_1]: https://example.com/source",
      "# A follow-up\n\n## Table\n\n| Item | Source |\n| :-- | :-- |\n| Guide | Cited.[^2_1] |\n\n[^2_1]: style guide.md",
    ].join("\n\n---\n\n");
    const api = load(fetcher);
    const session = await api.readSessionTurns();
    const dialog = parsePerplexityDialog(api.annotateSessionConversation(native, session).text);
    expect(dialog.turns.map(turn => turn.role)).toEqual(["prompt", "ai", "prompt", "ai"]);
    expect(dialog.turns[0].rawText).toBe(data[0].prompt);
    expect(dialog.turns[1].rawText).toBe("## Overview\n\nA claim.[^1_1]\n\n```md\n---\n[^9_9]: example\n```");
    expect(dialog.turns[2].rawText).toBe(data[1].prompt);
    expect(dialog.turns[3].rawText).toBe("## Table\n\n| Item | Source |\n| :-- | :-- |\n| Guide | Cited.[^2_1] |");
    expect(dialog.turns[1].citations.map(c => c.url)).toEqual([data[0].sources[0].url]);
    expect(dialog.turns[3].citations.map(c => c.url)).toEqual([data[1].sources[0].url]);
    for (const changed of [
      native.replace("A claim", "A different claim"),
      native.replace("style guide.md", "different.md"),
      native.replace("Cited.[^2_1]", "Cited.[^2_2]"),
    ]) {
      expect(() => api.annotateSessionConversation(changed, session)).toThrow(/verify/i);
    }
  });

  it("preserves generated images in otherwise text-based sessions", async () => {
    const data = [...turns(), {
      id: "fourth", prompt: "One more question", response: "A final answer.", sources: [],
    }];
    data[1] = { id: "image", prompt: "Make a render", response: "Generating a render", sources: [] };
    const plain = apiEntries(data);
    plain[1].text = JSON.stringify([{ content: { answer: JSON.stringify({ answer: "" }) } }]);
    const structured = results(data);
    const imageEntry = {
      uuid: "image", query_str: "Make a render", status: "COMPLETED",
      blocks: [
        { plan_block: { goals: [{ description: "Planning the render" }, { description: "Generating a render" }] } },
        { workflow_block: { status: "WORKFLOW_COMPLETED", steps: [
          { title: "Planning the render", items: [] },
          { title: "Generating a render", items: [{
            type: "WORKFLOW_ITEM_TOOL", payload: { sources_payload: { asset_uuids: ["image-id"] } },
          }] },
        ] } },
        { unified_assets_block: { assets: [{
          uuid: "image-id", generated_image: { url: "https://example.com/render.png" },
        }] } },
      ],
    };
    Object.assign(structured[1], imageEntry);
    const fetcher = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ entries: plain, has_next_page: false }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ entries: structured, has_next_page: false }) });
    const api = load(fetcher);
    const native = nativeExport(data).replace(
      "# \\<q>\n\n> A quoted passage from the answer.\n\n\\</q> What is the total?",
      "# Make a render",
    );
    const extracted = await api.readSessionTurns();
    const output = api.annotateSessionConversation(native, extracted);
    const dialog = parsePerplexityDialog(output.text);
    expect(dialog.turns.map(turn => turn.role)).toEqual(["prompt", "ai", "prompt", "ai", "prompt", "ai", "prompt", "ai"]);
    expect(dialog.turns[3].rawText).toBe("Generating a render\n\n![Generated image](<https://example.com/render.png>)");
    expect(dialog.turns[5].citations[0].url).toBe(data[2].sources[0].url);
    expect(buildNoteBody(dialog).body).toContain("![Generated image](<https://example.com/render.png>)");
    expect(output.warnings).toEqual([]);
    expect(() => api.annotateSessionConversation(native.replace("Generating a render", "A different render"), extracted)).toThrow(/verify/i);
    expect(() => api.annotateSessionConversation(native.replace("# Make a render", "# Different prompt"), extracted)).toThrow(/verify/i);
    for (const asset of [
      { uuid: "other-id", generated_image: { url: "https://example.com/render.png" } },
      { uuid: "image-id", generated_image: { url: "javascript:alert(1)" } },
    ]) {
      expect(() => api.sessionTurnsFromResults([{
        ...imageEntry,
        blocks: [...imageEntry.blocks.slice(0, 2), { unified_assets_block: { assets: [asset] } }],
      }])).toThrow(/generated image/i);
    }
  });

  it("verifies Computer sessions including canceled file-writing turns and renumbered lists", async () => {
    const data = [
      { id: "canceled", prompt: "Write the file", response: "Writing to brief.md", sources: [] },
      { id: "done", prompt: "Review it", response: "2. First item\n\n3. Second item.", sources: [] },
      { id: "cited", prompt: "Give a source", response: "A cited fact.[1]", sources: [{ url: "https://example.com/source" }] },
    ];
    const plain = apiEntries(data).map(entry => ({
      ...entry, text: JSON.stringify([{ content: { answer: JSON.stringify({ workflow_snapshots: {} }) } }]),
    }));
    const structured = results(data).map((entry, index) => index ? entry : {
      ...entry,
      blocks: [
        { workflow_block: { status: "WORKFLOW_CANCELED", steps: [] } },
        { unified_assets_block: { assets: [{ doc_file: { filename: "brief.md" } }] } },
      ],
    });
    const fetcher = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ entries: plain, has_next_page: false }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ entries: structured, has_next_page: false }) });
    const api = load(fetcher);
    const extracted = await api.readSessionTurns();
    const native = '<img src="https://frontend-cdn.perplexity.ai/_agi_assets/marketing/hub/brand/logos/2026-10-21/perplexity-horizontal-lockup-offblack.png"/>\n\n' +
      '# Write the file\n\nWriting to brief.md\n\n---\n\n# Review it\n\n1. First item\n\n```\n1. Second item.\n```\n\n---\n\n# Give a source\n\nA cited fact.[^3_1]\n\n[^3_1]: https://example.com/source';
    const output = api.annotateSessionConversation(api.stripLogo(native).result, extracted);
    const dialog = parsePerplexityDialog(output.text);
    expect(dialog.turns.map(t => t.role)).toEqual(["prompt", "ai", "prompt", "ai", "prompt", "ai"]);
    expect(dialog.turns[1].rawText).toBe("Writing to brief.md");
    expect(dialog.turns[3].rawText).toBe(data[1].response);
    expect(dialog.turns[5].citations[0].url).toBe(data[2].sources[0].url);
    const urls = fetcher.mock.calls.map(call => new URL(String(call[0])));
    expect(urls[1].searchParams.get("with_schematized_response")).toBe("true");
    expect(urls[1].searchParams.getAll("supported_block_use_cases")).toContain("workflow_steps");
    expect(urls[1].searchParams.getAll("supported_block_use_cases")).toContain("unified_assets");
    expect(() => api.annotateSessionConversation(api.stripLogo(native.replace("brief.md", "other.md")).result, extracted)).toThrow(/verify/i);
    expect(() => api.annotateSessionConversation(api.stripLogo(native.replace("brief.md", "brief-md")).result, extracted)).toThrow(/verify/i);
    expect(() => api.annotateSessionConversation(api.stripLogo(native.replace("Writing to brief.md", "Unexpected content\n\nWriting to brief.md")).result, extracted)).toThrow(/verify/i);
  });

  it("does not ignore changed ordered numbers in fenced code", () => {
    const data = [{ ...turns()[0], response: "Example:\n\n```text\n3. Important code\n```\n\nDone.", sources: [], computer: true }];
    expect(() => load().annotateSessionConversation(nativeExport(data).replace("3. Important code", "1. Important code"), data)).toThrow(/verify/i);
  });

  it("verifies canceled status-only turns with repeated plan titles and uploaded images", async () => {
    const entry = canceledStatusEntry();
    const data = turns();
    data[0] = {
      id: entry.uuid, prompt: entry.query_str, response: "Checking related repositories",
      sources: entry.blocks[2].web_result_block!.web_results,
    };
    const plain = apiEntries(data).map(item => ({
      ...item, text: JSON.stringify([{ content: { answer: '{"workflow_snapshots":{}}' } }]),
    }));
    const structured = [entry, ...results(data).slice(1)];
    const fetcher = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ entries: plain, has_next_page: false }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ entries: structured, has_next_page: false }) });
    const api = load(fetcher);
    const extracted = await api.readSessionTurns();
    const native = `# ${entry.query_str}\n\n` + nativeExport(data)
      .replace(data[0].sources[0].url, "image.jpg");
    const output = api.annotateSessionConversation(native, extracted);
    const dialog = parsePerplexityDialog(output.text);
    expect(output.warnings).toEqual([]);
    expect(dialog.turns.map(t => t.role)).toEqual(["prompt", "ai", "prompt", "ai", "prompt", "ai"]);
    expect(dialog.turns[0].rawText).toBe(entry.query_str);
    expect(dialog.turns[1].rawText).toBe(data[0].response);
    expect(output.text).toContain(`[^1_1]: ${data[0].sources[0].url}`);
    expect(dialog.turns[3].rawText).toContain("Combined, B\\&O and sales make up the total.");
    expect(dialog.turns[5].rawText).toContain("```md\n---\n# Not another turn\n```");
    expect(dialog.turns[5].citations[0].url).toBe(data[2].sources[0].url);
    for (const changed of [
      native.replace("Review these repositories.", "Review different repositories."),
      native.replace("Checking related repositories", "A different status"),
      native.replace("image.jpg", "different.jpg"),
      native.replace("Checking related repositories", "Unexpected content\n\nChecking related repositories"),
    ]) {
      expect(() => api.annotateSessionConversation(changed, extracted)).toThrow(/verify/i);
    }
  });

  it("verifies source-free canceled status-only turns with an empty asset list", () => {
    const entry = canceledStatusEntry([]);
    entry.blocks[2].web_result_block!.web_results = [];
    const api = load();
    const output = api.annotateSessionConversation(
      `# ${entry.query_str}\n\nChecking related repositories`,
      api.sessionTurnsFromResults([entry]),
    );
    const dialog = parsePerplexityDialog(output.text);
    expect(dialog.turns.map(t => [t.role, t.rawText])).toEqual([
      ["prompt", entry.query_str], ["ai", "Checking related repositories"],
    ]);
    expect(output.text).toContain("<!-- PPLX-ROLE: sources -->\n(none)");
  });

  it("rejects canceled status-only turns without a confirmed final title or with unsupported assets", () => {
    const api = load();
    for (const change of ["unconfirmed", "empty", "multiline", "missing-plan", "assets", "malformed-assets"]) {
      const entry = canceledStatusEntry(change === "assets" ?
        [{ generated_image: { url: "https://example.com/image.png" } }] :
        change === "malformed-assets" ? null : undefined);
      const workflow = entry.blocks[1].workflow_block!;
      if (change === "unconfirmed") workflow.steps.at(-1)!.title = "Unplanned work";
      if (change === "empty") workflow.steps.at(-1)!.title = "";
      if (change === "multiline") {
        workflow.steps.at(-1)!.title = "Checking\nrepositories";
        entry.blocks[0].plan_block!.goals[0].description = "Checking\nrepositories";
      }
      if (change === "missing-plan") entry.blocks.shift();
      expect(() => api.sessionTurnsFromResults([entry])).toThrow(/canceled/i);
    }
  });

  it("rejects canceled turns without a supported file or confirmed status title", () => {
    const entry = {
      uuid: "canceled", query_str: "Write a file", status: "COMPLETED",
      blocks: [{ workflow_block: { status: "WORKFLOW_CANCELED", steps: [] } }],
    };
    const api = load();
    expect(() => api.sessionTurnsFromResults([entry])).toThrow(/canceled/i);
    expect(() => api.sessionTurnsFromResults([{ ...entry, blocks: [
      ...entry.blocks, { unified_assets_block: { assets: [{ doc_file: { filename: "a.md" } }, { doc_file: { filename: "b.md" } }] } },
    ] }])).toThrow(/canceled/i);
  });

  it("rejects a Computer session that changes between the plain and structured requests", async () => {
    const plain = { ...apiEntries()[0], text: JSON.stringify([{ content: { answer: '{"workflow_snapshots":{}}' } }]) };
    const structured = { ...results()[0], query_str: "A different prompt" };
    const fetcher = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ entries: [plain], has_next_page: false }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ entries: [structured], has_next_page: false }) });
    await expect(load(fetcher).readSessionTurns()).rejects.toThrow(/changed/i);
  });

  it("uses complete structured Computer data when a plain entry lacks a serialized answer", async () => {
    const data = turns().slice(0, 2);
    const plain = apiEntries(data);
    plain[0].text = "[]";
    plain[1].text = JSON.stringify([{ content: { answer: '{"workflow_snapshots":{}}' } }]);
    const fetcher = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ entries: plain, has_next_page: false }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ entries: results(data), has_next_page: false }) });
    expect(await load(fetcher).readSessionTurns()).toEqual(data.map(turn => ({ ...turn, computer: true })));
  });

  it("restores native list numbering in cited sessions", () => {
    const data = [{ ...turns()[0], response: "3. Third item.[1]" }];
    const output = load().annotateSessionConversation(nativeExport(data).replace("3. Third item", "1. Third item"), data);
    expect(output.text).toContain("3. Third item.[^1_1]");
  });

  it("repairs spurious fences and restarted lists in cited prose without losing sources", () => {
    const data = [{
      ...turns()[0],
      response: "## Format\n\n- **Metadata**: Inject head elements.[1]\n\n## Extracting\n\n1. **Pin a version**: Use the release tag.[1]\n2. **Inventory writers**: Inspect the modules.[2]\n3. **Parameterize options**: Map each flag.[1]\n4. **Read serialization**: Preserve every field.[2]\n\nFinal paragraph.",
    }];
    const native = nativeExport(data)
      .replace("- **Metadata**: Inject head elements.[^1_1]", "```\n- **Metadata**: Inject head elements.[^1_1]\n```")
      .replace("2. **Inventory writers**: Inspect the modules.[^1_2]", "```\n1. **Inventory writers**: Inspect the modules.[^1_2]\n```")
      .replace("3. **Parameterize", "1. **Parameterize")
      .replace("4. **Read serialization", "2. **Read serialization");
    const api = load();
    const output = api.annotateSessionConversation(native, data);
    expect(output.text).toContain(data[0].response.replace(/\[(\d+)\]/g, "[^1_$1]"));
    expect(output.text).not.toContain("```");
    const dialog = parsePerplexityDialog(output.text);
    expect(dialog.turns.map(t => t.role)).toEqual(["prompt", "ai"]);
    expect(dialog.turns[1].citations.map(c => c.url)).toEqual(data[0].sources.map(s => s.url));
    expect(() => api.annotateSessionConversation(native.replace("every field", "some fields"), data)).toThrow(/verify/i);
    expect(() => api.annotateSessionConversation(native.replace("https://example.com/unused", "https://example.com/wrong"), data)).toThrow(/verify/i);
    expect(() => api.annotateSessionConversation(native.replace("1. **Parameterize", "**Parameterize"), data)).toThrow(/verify/i);
  });

  it.each([
    ["HTTP error", { ok: false, status: 403 }, /403/],
    ["missing entries", { ok: true, json: async () => ({ has_next_page: false }) }, /session/i],
    ["missing pagination state", { ok: true, json: async () => ({ entries: apiEntries() }) }, /session/i],
    ["missing cursor", { ok: true, json: async () => ({ entries: apiEntries(), has_next_page: true }) }, /cursor/i],
  ])("rejects %s instead of returning partial turns", async (_label, response, error) => {
    await expect(load(vi.fn().mockResolvedValue(response)).readSessionTurns()).rejects.toThrow(error);
  });

  it("rejects repeating pagination cursors instead of looping", async () => {
    const fetcher = vi.fn().mockResolvedValue({
      ok: true, json: async () => ({ entries: apiEntries(), has_next_page: true, next_cursor: "same" }),
    });
    await expect(load(fetcher).readSessionTurns()).rejects.toThrow(/cursor/i);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("bounds pagination even when every cursor is new", async () => {
    let cursor = 0;
    const fetcher = vi.fn().mockImplementation(async () => ({
      ok: true, json: async () => ({
        entries: apiEntries(), has_next_page: true, next_cursor: String(++cursor),
      }),
    }));
    await expect(load(fetcher).readSessionTurns()).rejects.toThrow(/pagination limit/i);
    expect(fetcher).toHaveBeenCalledTimes(10);
  });

  it.each([
    ["unfinished entry", { ...apiEntries()[0], status: "in_progress" }],
    ["malformed serialized data", { ...apiEntries()[0], text: "not JSON" }],
    ["missing serialized answer", { ...apiEntries()[0], text: "[]" }],
    ["malformed source list", { ...apiEntries()[0], text: JSON.stringify([{ content: { answer: JSON.stringify({ answer: "A claim.", web_results: null }) } }]) }],
  ])("rejects API %s", async (_label, entry) => {
    const fetcher = vi.fn().mockResolvedValue({
      ok: true, json: async () => ({ entries: [entry], has_next_page: false }),
    });
    await expect(load(fetcher).readSessionTurns()).rejects.toThrow();
  });

  it("refuses incomplete, duplicate, streaming, or unsupported structured data", () => {
    const api = load();
    const incomplete = results();
    incomplete[0].status = "IN_PROGRESS";
    expect(() => api.sessionTurnsFromResults(incomplete)).toThrow();
    const duplicate = results();
    duplicate[1].uuid = duplicate[0].uuid;
    expect(() => api.sessionTurnsFromResults(duplicate)).toThrow();
    const streaming = results();
    streaming[0].blocks[0].workflow_block!.steps[0].items[0].payload.text_payload.is_streaming = true;
    expect(() => api.sessionTurnsFromResults(streaming)).toThrow();
    expect(() => api.sessionTurnsFromResults([{ query_str: "Only a prompt" }])).toThrow();
  });

  it("reports bounded structural diagnostics for unsupported workflow answers without private content", () => {
    const structured = results();
    structured[1].query_str = "PRIVATE PROMPT";
    const workflow = structured[1].blocks[0].workflow_block!;
    workflow.status = "PRIVATE STATUS";
    workflow.steps[0].items = Array.from({ length: 20 }, () => ({
      type: "PRIVATE TYPE", variant: "PRIVATE VARIANT",
      payload: { text_payload: { text: "PRIVATE ANSWER", is_streaming: false } },
    }));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(() => load().sessionTurnsFromResults(structured)).toThrow(/incomplete|unsupported/i);
      expect(spy).toHaveBeenCalledOnce();
      const message = String(spy.mock.calls[0][0]);
      expect(message).toMatch(/^\[PPLX Session Shape\] /);
      expect(message).not.toContain("PRIVATE");
      const diagnostic = JSON.parse(message.slice("[PPLX Session Shape] ".length));
      expect(diagnostic.turn).toBe(2);
      expect(diagnostic.workflowStatus).toBe("other");
      expect(diagnostic.itemCount).toBe(20);
      expect(diagnostic.answerCount).toBe(0);
      expect(diagnostic.items).toHaveLength(8);
      expect(diagnostic.items[0]).toMatchObject({
        type: "other", variant: "other", textType: "string", streaming: false,
      });
    } finally {
      spy.mockRestore();
    }
  });

  it("routes session exports through verified assembly without legacy expansion or React search", async () => {
    const clipboard = vi.fn(async (_text: string) => ({ success: true }));
    const toast = vi.fn();
    const expand = vi.fn();
    const legacy = vi.fn();
    const api = load();
    let session = turns();
    const copy: (text: string) => Promise<boolean> = new Function(
      "location", "showToast", "readSessionTurns", "annotateSessionConversation",
      "expandAllPrompts", "annotateConversation", "stripLogo", "collapseAllPrompts",
      "buildHeader", "writeToClipboard",
      helper("copyText") + "\nreturn copyText;",
    )(
      { pathname: "/session/test" }, toast, async () => session, api.annotateSessionConversation,
      expand, legacy, (text: string) => ({ result: text }), vi.fn(),
      () => "[Perplexity](https://www.perplexity.ai/session/test)\n\n", clipboard,
    );
    expect(await copy(nativeExport())).toBe(true);
    expect(clipboard).toHaveBeenCalledOnce();
    expect(clipboard.mock.calls[0][0]).toContain("The hidden final paragraph.");
    expect(expand).not.toHaveBeenCalled();
    expect(legacy).not.toHaveBeenCalled();
    clipboard.mockClear();
    expect(await copy(nativeExport().replace("Its final paragraph.", ""))).toBe(false);
    expect(clipboard).not.toHaveBeenCalled();
    session = [{ ...turns()[0], response: "A verified claim.[1]" }];
    const native = nativeExport(session)
      .replace('<span style="display:none"></span>',
        '<span style="display:none">[^1_3]</span>') +
      "\n\n[^1_3]: projects.example_memory";
    toast.mockClear();
    expect(await copy(native)).toBe(true);
    expect(toast).toHaveBeenLastCalledWith(
      expect.stringContaining("native-only sources not independently verified"), "success",
    );
  });
});
