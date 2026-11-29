import { beforeEach, describe, expect, it, vi } from "vitest";
import path from "path";
import { FileSystemAdapter, TFile } from "obsidian";
import type { App } from "obsidian";
import { assertAttachmentsUnshared } from "../../src/litNote/attachmentSharing";
import type { IdenticalAttachment } from "../../src/litNote/attachmentIdentity";

const mocks = vi.hoisted(() => ({ stat: vi.fn() }));
vi.mock("fs/promises", () => ({ stat: mocks.stat }));

function fixture() {
	const root = path.resolve("test-vault");
	const old = Object.assign(new TFile(), { path: "attachments/old.pdf" });
	const current = Object.assign(new TFile(), { path: "lit/current.md" });
	const other = Object.assign(new TFile(), { path: "lit/other.md" });
	const files = new Map([[old.path, old], [current.path, current], [other.path, other]]);
	const adapter = Object.assign(new FileSystemAdapter(), { getFullPath: (p: string) => path.join(root, p) });
	const metadataCache = {
		resolvedLinks: {} as Record<string, Record<string, number>>,
		unresolvedLinks: {} as Record<string, Record<string, number>>,
		getFileCache: vi.fn<(file: TFile) => object | null>(() => ({})),
	};
	const app = {
		vault: {
			adapter, getMarkdownFiles: () => [current, other],
			getAbstractFileByPath: (p: string) => files.get(p) ?? null,
		},
		metadataCache,
	} as unknown as App;
	const snap = (p: string) => ({ path: p, size: 4, mtime: 1, ctime: 1, sha256: "hash" });
	const pairs: IdenticalAttachment[] = [{ note: snap(old.path), zotero: snap("attachments/new.pdf") }];
	return { app, pairs, metadataCache, current, other, old, oldPath: path.join(root, old.path), survivorPath: path.join(root, "attachments/new.pdf") };
}

describe("duplicate attachment sharing checks", () => {
	beforeEach(() => {
		mocks.stat.mockReset();
	});

	it("allows an unshared file and verifies that the Zotero survivor exists", async () => {
		const f = fixture();
		mocks.stat.mockImplementation(async (p: string) => ({
			dev: 1, ino: p === f.oldPath ? 1 : 2, isFile: () => true,
		}));
		await expect(assertAttachmentsUnshared(f.app, f.current.path, f.pairs, [f.survivorPath])).resolves.toBeUndefined();
	});

	it.each(["resolved index", "note links", "note property"])("ignores missing indexed targets in %s without treating them as shared files", async (surface) => {
		const f = fixture();
		const missing = Object.assign(new TFile(), { path: "attachments/missing.pdf" });
		const lookup = f.app.vault.getAbstractFileByPath;
		f.app.vault.getAbstractFileByPath = (p: string) => p === missing.path ? missing : lookup(p);
		f.app.metadataCache.getFirstLinkpathDest = () => missing;
		if (surface === "resolved index") f.metadataCache.resolvedLinks[f.other.path] = { [missing.path]: 1 };
		if (surface === "note links") f.metadataCache.getFileCache.mockImplementation((file) => file === f.other ? { embeds: [{ link: missing.path }] } : {});
		if (surface === "note property") f.metadataCache.getFileCache.mockImplementation((file) => file === f.current ? { frontmatterLinks: [{ link: missing.path }] } : {});
		mocks.stat.mockImplementation(async (p: string) => {
			if (p.endsWith("missing.pdf")) throw Object.assign(new Error("Missing target"), { code: "ENOENT" });
			return { dev: 1, ino: p === f.oldPath ? 1 : 2, isFile: () => true };
		});
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		try {
			await expect(assertAttachmentsUnshared(f.app, f.current.path, f.pairs, [f.survivorPath])).resolves.toBeUndefined();
			expect(warn).toHaveBeenCalledWith("Ignoring a missing indexed link target during duplicate attachment checks:", expect.stringContaining("missing.pdf"));
		} finally { warn.mockRestore(); }
	});

	it.each(["duplicate", "survivor", "Zotero attachment", "permission error"])("still blocks consolidation for a missing required file or %s", async (kind) => {
		const f = fixture();
		const missing = Object.assign(new TFile(), { path: "attachments/missing.pdf" });
		const lookup = f.app.vault.getAbstractFileByPath;
		f.app.vault.getAbstractFileByPath = (p: string) => p === missing.path ? missing : lookup(p);
		f.metadataCache.resolvedLinks[f.other.path] = { [missing.path]: 1 };
		const failedPath = kind === "duplicate" ? f.oldPath : kind === "survivor" ? f.survivorPath : path.join(path.dirname(f.oldPath), "missing.pdf");
		const error = Object.assign(new Error("File check failed"), { code: kind === "permission error" ? "EACCES" : "ENOENT" });
		mocks.stat.mockImplementation(async (p: string) => {
			if (p === failedPath) throw error;
			return { dev: 1, ino: p === f.oldPath ? 1 : 2, isFile: () => true };
		});
		await expect(assertAttachmentsUnshared(f.app, f.current.path, f.pairs, kind === "Zotero attachment" ? [f.survivorPath, failedPath] : [f.survivorPath])).rejects.toBe(error);
	});

	it("scans cached references once for multiple duplicates and checks each missing target once", async () => {
		const f = fixture();
		const missing = Object.assign(new TFile(), { path: "attachments/missing.pdf" });
		const lookup = f.app.vault.getAbstractFileByPath;
		f.app.vault.getAbstractFileByPath = (p) => p === missing.path ? missing : lookup(p);
		f.app.metadataCache.getFirstLinkpathDest = vi.fn(() => missing);
		f.metadataCache.getFileCache.mockImplementation((file) => file === f.other ? { links: [{ link: missing.path }, { link: missing.path }] } : {});
		f.metadataCache.resolvedLinks[f.other.path] = { [missing.path]: 2 };
		const second = { note: { ...f.pairs[0].note, path: "attachments/second.pdf" }, zotero: { ...f.pairs[0].zotero, path: "attachments/second-new.pdf" } };
		f.pairs.push(second);
		const root = path.dirname(f.oldPath);
		const secondPath = path.join(root, "second.pdf");
		const secondSurvivor = path.join(root, "second-new.pdf");
		mocks.stat.mockImplementation(async (p: string) => {
			if (p.endsWith("missing.pdf")) throw Object.assign(new Error("Missing target"), { code: "ENOENT" });
			return { dev: 1, ino: p === f.oldPath ? 1 : p === f.survivorPath ? 2 : p === secondPath ? 3 : 4, isFile: () => true };
		});
		const files = vi.spyOn(f.app.vault, "getMarkdownFiles");
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		try {
			await expect(assertAttachmentsUnshared(f.app, f.current.path, f.pairs, [f.survivorPath, secondSurvivor])).resolves.toBeUndefined();
			expect(files).toHaveBeenCalledTimes(1);
			expect(f.metadataCache.getFileCache.mock.calls.filter(([file]) => file === f.other)).toHaveLength(1);
			expect(f.app.metadataCache.getFirstLinkpathDest).toHaveBeenCalledTimes(1);
			expect(mocks.stat.mock.calls.filter(([p]) => p.endsWith("missing.pdf"))).toHaveLength(1);
			expect(warn).toHaveBeenCalledTimes(1);
			mocks.stat.mockImplementation(async (p: string) => ({
				dev: 1, ino: p.endsWith("missing.pdf") || p === secondPath ? 3 : p === f.oldPath ? 1 : p === f.survivorPath ? 2 : 4, isFile: () => true,
			}));
			await expect(assertAttachmentsUnshared(f.app, f.current.path, f.pairs, [f.survivorPath, secondSurvivor]))
				.rejects.toThrow(f.other.path + " also links to " + second.note.path);

		} finally { warn.mockRestore(); }
	});

	it("blocks a duplicate linked by another note, including a filesystem alias", async () => {
		const f = fixture();
		const alias = Object.assign(new TFile(), { path: "attachments/alias.pdf" });
		const originalLookup = f.app.vault.getAbstractFileByPath;
		f.app.vault.getAbstractFileByPath = (p: string) => p === alias.path ? alias : originalLookup(p);
		f.metadataCache.resolvedLinks[f.other.path] = { [alias.path]: 1 };
		mocks.stat.mockImplementation(async (p: string) => ({
			dev: 1, ino: p === f.survivorPath ? 2 : 1, isFile: () => true,
		}));
		await expect(assertAttachmentsUnshared(f.app, f.current.path, f.pairs, [f.survivorPath]))
			.rejects.toThrow("also links to attachments/old.pdf");
	});

	it("blocks links found in note metadata even when the resolved-links index is stale", async () => {
		const f = fixture();
		mocks.stat.mockImplementation(async (p: string) => ({
			dev: 1, ino: p === f.survivorPath ? 2 : 1, isFile: () => true,
		}));
		f.metadataCache.getFileCache.mockImplementation((file) =>
			file === f.other ? { embeds: [{ link: "attachments/old.pdf" }] } : {});
		f.app.metadataCache.getFirstLinkpathDest = () => f.old;
		await expect(assertAttachmentsUnshared(f.app, f.current.path, f.pairs, [f.survivorPath]))
			.rejects.toThrow("also links to attachments/old.pdf");
	});

	it("blocks a duplicate referenced by any Zotero attachment", async () => {
		const f = fixture();
		mocks.stat.mockImplementation(async (p: string) => ({
			dev: 1, ino: p === f.survivorPath ? 2 : 1, isFile: () => true,
		}));
		await expect(assertAttachmentsUnshared(f.app, f.current.path, f.pairs, [f.survivorPath, f.oldPath]))
			.rejects.toThrow("Another Zotero attachment uses");
	});

	it("blocks a duplicate referenced by a literature-note property", async () => {
		const f = fixture();
		mocks.stat.mockImplementation(async (p: string) => ({
			dev: 1, ino: p === f.survivorPath ? 2 : 1, isFile: () => true,
		}));
		f.metadataCache.getFileCache.mockReturnValue({ frontmatterLinks: [{ link: "attachments/old.pdf", key: "file" }] });
		f.app.metadataCache.getFirstLinkpathDest = () => f.old;
		await expect(assertAttachmentsUnshared(f.app, f.current.path, f.pairs, [f.survivorPath]))
			.rejects.toThrow("has a property linking to attachments/old.pdf");
	});

	it("blocks removal when a note is unindexed or has an unresolved possible attachment", async () => {
		const f = fixture();
		mocks.stat.mockImplementation(async (p: string) => ({
			dev: 1, ino: p === f.survivorPath ? 2 : 1, isFile: () => true,
		}));
		f.metadataCache.getFileCache.mockReturnValueOnce(null);
		await expect(assertAttachmentsUnshared(f.app, f.current.path, f.pairs, [f.survivorPath]))
			.rejects.toThrow("has not indexed");
		f.metadataCache.unresolvedLinks[f.other.path] = { "missing.pdf#page=1": 1 };
		await expect(assertAttachmentsUnshared(f.app, f.current.path, f.pairs, [f.survivorPath]))
			.rejects.toThrow("unresolved attachment link");
		f.metadataCache.unresolvedLinks[f.other.path] = { "old#page=1": 1 };
		await expect(assertAttachmentsUnshared(f.app, f.current.path, f.pairs, [f.survivorPath]))
			.rejects.toThrow("unresolved attachment link");
	});
});
