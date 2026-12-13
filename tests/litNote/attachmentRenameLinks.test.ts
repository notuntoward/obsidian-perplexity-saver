import { describe, expect, it, vi } from "vitest";
import { FileSystemAdapter, TFile } from "obsidian";
import type { App, ReferenceCache } from "obsidian";
import path from "path";
import { repairAttachmentRenameLinks } from "../../src/litNote/attachmentRenameLinks";
import type { ZoteroItemPayload } from "../../src/litNote/types";

function fixture(extension = "pdf") {
	const root = path.resolve("test-vault");
	const oldPath = `attachments/old.${extension}`;
	const newPath = `attachments/new.${extension}`;
	const note = Object.assign(new TFile(), { path: "notes/reading.md", extension: "md" });
	const target = Object.assign(new TFile(), { path: newPath, extension });
	const canvas = Object.assign(new TFile(), { path: "board.canvas", extension: "canvas" });
	const values = new Map<TFile, string>();
	const references: ReferenceCache[] = [];
	const frontmatter: Record<string, unknown> = {};
	const propertyLinks: Array<{ key: string; original: string; link: string }> = [];
	let oldExists = false;
	let other: TFile | undefined;
	const adapter = Object.assign(new FileSystemAdapter(), {
		getBasePath: () => root,
		stat: async (name: string) => name === newPath || (name === oldPath && oldExists)
			? { type: "file", size: 12, mtime: 1, ctime: 1 } : null,
	});
	const app = {
		vault: {
			adapter,
			getFiles: () => [note, target, canvas, ...(other ? [other] : [])],
			getMarkdownFiles: () => [note],
			getAbstractFileByPath: (name: string) => name === newPath ? target : null,
			read: async (file: TFile) => values.get(file) ?? "",
			process: async (file: TFile, callback: (content: string) => string) => {
				const value = callback(values.get(file) ?? "");
				values.set(file, value);
				return value;
			},
		},
		metadataCache: {
			getFileCache: () => ({ links: references, embeds: [], frontmatterLinks: propertyLinks }),
			getFirstLinkpathDest: () => other ?? null,
		},
		fileManager: {
			processFrontMatter: async (_file: TFile, callback: (fm: Record<string, unknown>) => void) => callback(frontmatter),
		},
	} as unknown as App;
	const item: ZoteroItemPayload = {
		title: "Paper", citekey: "new", itemkey: "PAPER", libraryURI: "library",
		attachments: [{ itemkey: "ATT", path: path.join(root, newPath), isFile: true, mode: "linked" }],
		zoteroChanges: { previousCitekey: "old", attachmentMoves: [{ itemkey: "ATT", from: path.join(root, oldPath), to: path.join(root, newPath) }] },
	};
	values.set(canvas, '{"nodes":[]}');
	function setLinks(originals: string[], links: string[]) {
		const text = originals.join("\n");
		values.set(note, text);
		references.length = 0;
		let offset = 0;
		for (let index = 0; index < originals.length; index++) {
			const original = originals[index];
			references.push({
				original, link: links[index],
				position: {
					start: { offset, line: index, col: 0 },
					end: { offset: offset + original.length, line: index, col: original.length },
				},
			});
			offset += original.length + 1;
		}
	}
	return {
		app, item, note, canvas, values, frontmatter, propertyLinks, references, setLinks,
		setOldExists: () => { oldExists = true; },
		setAmbiguous: () => { other = Object.assign(new TFile(), { path: "elsewhere/old.pdf", extension: "pdf" }); },
	};
}

describe("attachment rename links", () => {
	it("does not read unrelated indexed notes while planning attachment repairs", async () => {
		const f = fixture();
		const unrelated = Object.assign(new TFile(), { path: "notes/unrelated.md", extension: "md" });
		const getCache = f.app.metadataCache.getFileCache;
		f.app.vault.getMarkdownFiles = () => [f.note, unrelated];
		f.app.metadataCache.getFileCache = (file) => file === unrelated ? {} : getCache(file);
		const read = vi.fn(f.app.vault.read);
		f.app.vault.read = read;
		f.setLinks(["[[attachments/old.pdf#page=2]]"], ["attachments/old.pdf#page=2"]);
		await repairAttachmentRenameLinks(f.app, f.item);
		expect(f.values.get(f.note)).toBe("[[attachments/new.pdf#page=2]]");
		expect(read).not.toHaveBeenCalledWith(unrelated);
	});

	it("updates links, embeds and properties while preserving fragments and display text", async () => {
		const f = fixture();
		f.setLinks(
			["![[attachments/old.pdf#page=3&selection=8,0,10,45&color=yellow|Read]]", "[PDF](../attachments/old.pdf#page=4&annotation=123 \"Title\")"],
			["attachments/old.pdf#page=3&selection=8,0,10,45&color=yellow", "../attachments/old.pdf#page=4&annotation=123"],
		);
		f.frontmatter.source = "[[attachments/old.pdf#page=5|Source]]";
		f.propertyLinks.push({ key: "source", original: f.frontmatter.source as string, link: "attachments/old.pdf#page=5" });
		await repairAttachmentRenameLinks(f.app, f.item);
		expect(f.values.get(f.note)).toBe("![[attachments/new.pdf#page=3&selection=8,0,10,45&color=yellow|Read]]\n[PDF](../attachments/new.pdf#page=4&annotation=123 \"Title\")");
		expect(f.frontmatter.source).toBe("[[attachments/new.pdf#page=5|Source]]");
	});

	it("updates canvas file nodes and preserves their subpaths", async () => {
		const f = fixture();
		f.values.set(f.note, "");
		f.values.set(f.canvas, JSON.stringify({ nodes: [{ id: "1", type: "file", file: "attachments/old.pdf", subpath: "#page=2" }], edges: [] }));
		await repairAttachmentRenameLinks(f.app, f.item);
		expect(JSON.parse(f.values.get(f.canvas)!)).toEqual({ nodes: [{ id: "1", type: "file", file: "attachments/new.pdf", subpath: "#page=2" }], edges: [] });
	});

	it("updates canvas text links without changing code examples or canvas formatting", async () => {
		const f = fixture();
		f.values.set(f.note, "");
		const text = "[[attachments/old.pdf#page=2|Read]]\n`[[attachments/old.pdf]]`";
		const original = `{\r\n  "nodes" : [ { "type":"text", "text":${JSON.stringify(text)} } ],\r\n  "edges": []\r\n}\r\n`;
		f.values.set(f.canvas, original);
		await repairAttachmentRenameLinks(f.app, f.item);
		const expectedText = "[[attachments/new.pdf#page=2|Read]]\n`[[attachments/old.pdf]]`";
		expect(f.values.get(f.canvas)).toBe(original.replace(JSON.stringify(text), JSON.stringify(expectedText)));
	});

	it("preserves HTML++ highlight, note and quote selectors verbatim", async () => {
		const f = fixture("html");
		f.setLinks(
			["[[attachments/old.html#hl=00abc123&color=red|Highlight]]", "[[attachments/old.html#note=12|Note]]", "[[attachments/old.html#q=hello+world&p=before&s=after|Quote]]"],
			["attachments/old.html#hl=00abc123&color=red", "attachments/old.html#note=12", "attachments/old.html#q=hello+world&p=before&s=after"],
		);
		await repairAttachmentRenameLinks(f.app, f.item);
		expect(f.values.get(f.note)).toBe("[[attachments/new.html#hl=00abc123&color=red|Highlight]]\n[[attachments/new.html#note=12|Note]]\n[[attachments/new.html#q=hello+world&p=before&s=after|Quote]]");
	});

	it("updates repeated links inside nested property values only once per indexed link", async () => {
		const f = fixture();
		f.values.set(f.note, "");
		const original = "[[attachments/old.pdf#page=2|Read]]";
		const reference = { key: "refs.nested", original, link: "attachments/old.pdf#page=2" };
		f.frontmatter.refs = { nested: [`See ${original} and ${original}`, "untouched"] };
		f.propertyLinks.push(reference, reference);
		await repairAttachmentRenameLinks(f.app, f.item);
		expect(f.frontmatter.refs).toEqual({ nested: ["See [[attachments/new.pdf#page=2|Read]] and [[attachments/new.pdf#page=2|Read]]", "untouched"] });
	});

	it("does not guess when a short filename resolves to another attachment", async () => {
		const f = fixture();
		f.setLinks(["[[old.pdf#page=2]]"], ["old.pdf#page=2"]);
		f.setAmbiguous();
		await expect(repairAttachmentRenameLinks(f.app, f.item)).rejects.toThrow("ambiguous");
		expect(f.values.get(f.note)).toBe("[[old.pdf#page=2]]");
	});

	it("does not overwrite links when the old path still exists", async () => {
		const f = fixture();
		f.setLinks(["[[attachments/old.pdf]]"], ["attachments/old.pdf"]);
		f.setOldExists();
		await expect(repairAttachmentRenameLinks(f.app, f.item)).rejects.toThrow("old attachment path still exists");
		expect(f.values.get(f.note)).toBe("[[attachments/old.pdf]]");
	});

	it("stops if an attachment changes while its links are being planned", async () => {
		const f = fixture();
		f.setLinks(["[[attachments/old.pdf]]"], ["attachments/old.pdf"]);
		const adapter = f.app.vault.adapter as FileSystemAdapter;
		const initialStat = adapter.stat;
		let checks = 0;
		adapter.stat = async (target) => {
			const info = await initialStat(target);
			if (target === "attachments/new.pdf" && info && ++checks > 1) return { ...info, mtime: info.mtime + 1 };
			return info;
		};
		await expect(repairAttachmentRenameLinks(f.app, f.item)).rejects.toThrow("attachment changed");
		expect(f.values.get(f.note)).toBe("[[attachments/old.pdf]]");
	});

	it("rejects mappings that no longer belong to the same Zotero attachment", async () => {
		const f = fixture();
		f.item.attachments![0].itemkey = "OTHER";
		await expect(repairAttachmentRenameLinks(f.app, f.item)).rejects.toThrow("Zotero item key");
	});

	it("can replay a completed move without changing an unrelated note", async () => {
		const f = fixture();
		f.setLinks(["[[attachments/old.pdf#page=2]]"], ["attachments/old.pdf#page=2"]);
		expect(await repairAttachmentRenameLinks(f.app, f.item)).toBe(1);
		f.references.length = 0;
		expect(await repairAttachmentRenameLinks(f.app, f.item)).toBe(0);
		expect(f.values.get(f.note)).toBe("[[attachments/new.pdf#page=2]]");
	});

	it("stops rather than editing a link at an outdated index position", async () => {
		const f = fixture();
		f.setLinks(["[[attachments/old.pdf]]"], ["attachments/old.pdf"]);
		f.values.set(f.note, "Added text\n[[attachments/old.pdf]]");
		await expect(repairAttachmentRenameLinks(f.app, f.item)).rejects.toThrow("index is out of date");
		expect(f.values.get(f.note)).toBe("Added text\n[[attachments/old.pdf]]");
	});

	it("does not rewrite unrelated canvas fields with the same string", async () => {
		const f = fixture();
		f.values.set(f.note, "");
		const canvas = '{"nodes":[{"type":"file","file":"attachments/old.pdf","label":"attachments/old.pdf"}]}';
		f.values.set(f.canvas, canvas);
		await expect(repairAttachmentRenameLinks(f.app, f.item)).rejects.toThrow("without changing unrelated data");
		expect(f.values.get(f.canvas)).toBe(canvas);
	});
});
