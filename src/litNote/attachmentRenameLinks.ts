import path from "path";
import { FileSystemAdapter, normalizePath, parseLinktext, TFile } from "obsidian";
import type { App, Reference } from "obsidian";
import { parser as markdownParser } from "@lezer/markdown";
import { findLinks, parseLinkDestination, replaceLinkPath } from "commons/links";
import { attachmentLinkDestination } from "./attachmentLinks";
import type { ZoteroItemPayload } from "./types";

type Move = { from: string; to: string; target: TFile; size: number; mtime: number; ctime: number };
type TextEdit = { start: number; end: number; original: string; replacement: string };
type PropertyEdit = { key: string; original: string; replacement: string };
type NotePlan = { file: TFile; content: string; edits: TextEdit[]; properties: PropertyEdit[] };
type CanvasPlan = { file: TFile; content: string; replacement: string };

function samePath(first: string, second: string): boolean {
	const a = path.resolve(first);
	const b = path.resolve(second);
	return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function vaultPath(root: string, absolute: string): string {
	if (!path.isAbsolute(absolute)) throw new Error("An attachment rename has a non-absolute path.");
	const relative = path.relative(root, absolute);
	if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative))
		throw new Error("An attachment rename is outside the vault.");
	return normalizePath(relative.split(path.sep).join("/"));
}

async function verifiedMoves(app: App, item: ZoteroItemPayload): Promise<Move[]> {
	const changes = item.zoteroChanges?.attachmentMoves ?? [];
	if (!changes.length) return [];
	const adapter = app.vault.adapter;
	if (!(adapter instanceof FileSystemAdapter)) throw new Error("Attachment renames require a desktop vault.");
	const root = adapter.getBasePath();
	const moves: Move[] = [];
	for (const change of changes) {
		const attachment = item.attachments?.filter((entry) => entry.itemkey === change.itemkey) ?? [];
		if (!change.itemkey || attachment.length !== 1 || !attachment[0].path ||
			!samePath(attachment[0].path, change.to)) {
			throw new Error("An attachment rename no longer matches its Zotero item key and current path.");
		}
		const from = vaultPath(root, change.from);
		const to = vaultPath(root, change.to);
		if (from === to) continue;
		if (moves.some((move) => move.from === from || move.to === to))
			throw new Error("Attachment rename paths are ambiguous.");
		const target = app.vault.getAbstractFileByPath(to);
		if (!(target instanceof TFile)) throw new Error(`The renamed attachment is not indexed: ${to}`);
		const previous = await adapter.stat(from);
		const current = await adapter.stat(to);
		if (previous) throw new Error(`The old attachment path still exists: ${from}`);
		if (!current || current.type !== "file" || current.size === 0)
			throw new Error(`The renamed attachment is missing or empty: ${to}`);
		moves.push({ from, to, target, size: current.size, mtime: current.mtime, ctime: current.ctime });
	}
	return moves;
}

function matchingMove(app: App, source: TFile, reference: Reference, moves: Move[], files: TFile[]): Move | undefined {
	const linkPath = parseLinktext(reference.link).path;
	if (!linkPath || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(linkPath)) return undefined;
	let decoded: string;
	try {
		decoded = reference.original.startsWith("[[") || reference.original.startsWith("![[")
			? linkPath : decodeURIComponent(linkPath);
	} catch (error) {
		if (error instanceof URIError) throw new Error(`An attachment link has invalid URL encoding in ${source.path}.`);
		throw error;
	}
	const normalized = path.posix.normalize(decoded);
	const relative = path.posix.normalize(path.posix.join(path.posix.dirname(source.path), normalized));
	const candidates = moves.filter((move) => normalized === move.from || relative === move.from ||
		(!normalized.includes("/") && path.posix.basename(move.from) === normalized));
	if (!candidates.length) return undefined;
	if (candidates.length !== 1) throw new Error(`An attachment link is ambiguous in ${source.path}: ${linkPath}`);
	const move = candidates[0];
	const resolved = attachmentLinkDestination(app, linkPath, source.path);
	if (resolved && resolved.path !== move.from) {
		if (!normalized.includes("/")) throw new Error(`An attachment filename is ambiguous in ${source.path}: ${linkPath}`);
		return undefined;
	}
	if (!resolved && !normalized.includes("/") && files.some((file) =>
		file.path !== move.from && path.posix.basename(file.path).toLowerCase() === normalized.toLowerCase()))
		throw new Error(`An attachment filename is ambiguous in ${source.path}: ${linkPath}`);
	return move;
}

function replacementFor(original: string, move: Move, source: TFile): string {
	const markdown = !original.startsWith("[[") && !original.startsWith("![[");
	const replacementPath = markdown
		? path.posix.relative(path.posix.dirname(source.path), move.to)
		: move.to;
	const replacement = replaceLinkPath(original, replacementPath);
	if (replacement === undefined)
		throw new Error(`An attachment link in ${source.path} could not be rewritten safely.`);
	return replacement;
}

function rewriteProperty(value: unknown, original: string, replacement: string): { value: unknown; count: number } {
	if (typeof value === "string") {
		const parts = value.split(original);
		return { value: parts.join(replacement), count: parts.length - 1 };
	}
	if (Array.isArray(value)) {
		let count = 0;
		const next = value.map((entry) => {
			const updated = rewriteProperty(entry, original, replacement);
			count += updated.count;
			return updated.value;
		});
		return { value: count ? next : value, count };
	}
	if (isRecord(value)) {
		let count = 0;
		const next = { ...value };
		for (const [key, entry] of Object.entries(value)) {
			const updated = rewriteProperty(entry, original, replacement);
			next[key] = updated.value;
			count += updated.count;
		}
		return { value: count ? next : value, count };
	}
	return { value, count: 0 };
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function replaceCanvasText(app: App, file: TFile, text: string, moves: Move[], files: TFile[]): string {
	const excluded: Array<{ from: number; to: number }> = [];
	markdownParser.parse(text).iterate({
		enter: (node) => {
			if (["FencedCode", "CodeBlock", "InlineCode", "HTMLBlock", "HTMLTag"].includes(node.name))
				excluded.push({ from: node.from, to: node.to });
		},
	});
	const edits: TextEdit[] = [];
	let lineStart = 0;
	for (const line of text.split("\n")) {
		for (const span of findLinks(line)) {
			const start = lineStart + span.start;
			const end = lineStart + span.end;
			if (excluded.some((range) => start < range.to && end > range.from)) continue;
			let slashCount = 0;
			while (start - slashCount - 1 >= 0 && text[start - slashCount - 1] === "\\") slashCount++;
			if (slashCount % 2) continue;
			const original = text.slice(start, end);
			const reference: Reference = { original, link: parseLinkDestination(span.link).linktext };
			const move = matchingMove(app, file, reference, moves, files);
			if (move) edits.push({ start, end, original, replacement: replacementFor(original, move, file) });
		}
		lineStart += line.length + 1;
	}
	let updated = text;
	for (const edit of edits.sort((a, b) => b.start - a.start))
		updated = updated.slice(0, edit.start) + edit.replacement + updated.slice(edit.end);
	return updated;
}

function patchCanvasStrings(content: string, data: Record<string, unknown>, changes: Map<string, string>): string {
	const patched = content.replace(/"(?:\\.|[^"\\])*"/g, (token) => {
		const value: unknown = JSON.parse(token);
		const replacement = typeof value === "string" ? changes.get(value) : undefined;
		return replacement === undefined ? token : JSON.stringify(replacement);
	});
	if (JSON.stringify(JSON.parse(patched)) !== JSON.stringify(data))
		throw new Error("Canvas fields could not be updated without changing unrelated data.");
	return patched;
}

/** Follow only Zotero-verified attachment moves; preserve existing link fragments verbatim. */
export async function repairAttachmentRenameLinks(
	app: App, item: ZoteroItemPayload, prepareOnly = false, updatedNotePath?: string
): Promise<number> {
	const moves = await verifiedMoves(app, item);
	if (!moves.length) return 0;
	const files = app.vault.getFiles();
	const notes: NotePlan[] = [];
	const canvases: CanvasPlan[] = [];
	for (const file of app.vault.getMarkdownFiles()) {
		const cache = app.metadataCache.getFileCache(file);
		if (!cache) throw new Error(`Obsidian has not indexed ${file.path}; retry the attachment link update.`);
		const edits: TextEdit[] = [];
		const properties: PropertyEdit[] = [];
		for (const reference of [...(cache.links ?? []), ...(cache.embeds ?? [])]) {
			const move = matchingMove(app, file, reference, moves, files);
			if (!move) continue;
			const { offset: start } = reference.position.start;
			const { offset: end } = reference.position.end;
			edits.push({ start, end, original: reference.original, replacement: replacementFor(reference.original, move, file) });
		}
		for (const reference of cache.frontmatterLinks ?? []) {
			const move = matchingMove(app, file, reference, moves, files);
			if (move && !properties.some((entry) => entry.key === reference.key && entry.original === reference.original))
				properties.push({ key: reference.key, original: reference.original, replacement: replacementFor(reference.original, move, file) });
		}
		if (!edits.length && !properties.length) continue;
		const content = edits.length ? await app.vault.read(file) : "";
		for (let index = edits.length - 1; index >= 0; index--) {
			const edit = edits[index];
			if (content.slice(edit.start, edit.end) !== edit.original) {
				if (file.path === updatedNotePath && !content.includes(edit.original)) edits.splice(index, 1);
				else throw new Error(`Obsidian's link index is out of date for ${file.path}; retry.`);
			}
		}
		if (edits.length || properties.length) notes.push({ file, content, edits, properties });
	}
	for (const file of files.filter((entry) => entry.extension.toLowerCase() === "canvas")) {
		const content = await app.vault.read(file);
		const data: unknown = JSON.parse(content);
		if (!isRecord(data) || !Array.isArray(data.nodes)) throw new Error(`Invalid canvas: ${file.path}`);
		const changes = new Map<string, string>();
		const changeString = (before: string, after: string) => {
			const previous = changes.get(before);
			if (previous !== undefined && previous !== after)
				throw new Error(`A canvas string is ambiguous in ${file.path}.`);
			changes.set(before, after);
		};
		for (const node of data.nodes) {
			if (!isRecord(node)) continue;
			if (node.type === "file" && typeof node.file === "string") {
				const move = moves.find((entry) => entry.from === node.file);
				if (move) {
					changeString(node.file, move.to);
					node.file = move.to;
				}
			} else if (node.type === "text" && typeof node.text === "string") {
				const updated = replaceCanvasText(app, file, node.text, moves, files);
				if (updated !== node.text) {
					changeString(node.text, updated);
					node.text = updated;
				}
			}
		}
		if (changes.size) canvases.push({ file, content, replacement: patchCanvasStrings(content, data, changes) });
	}
	const currentMoves = await verifiedMoves(app, item);
	if (moves.length !== currentMoves.length || moves.some((move, index) => {
		const current = currentMoves[index];
		return !current || move.from !== current.from || move.to !== current.to ||
			move.size !== current.size || move.mtime !== current.mtime || move.ctime !== current.ctime;
	})) throw new Error("An attachment changed while its links were being checked; retry.");
	if (prepareOnly) return notes.reduce((count, note) => count + note.edits.length + note.properties.length, 0) + canvases.length;
	let count = 0;
	for (const note of notes) {
		if (note.edits.length) {
			await app.vault.process(note.file, (current) => {
				if (current !== note.content) throw new Error(`${note.file.path} changed while attachment links were being repaired.`);
				let next = current;
				for (const edit of note.edits.sort((a, b) => b.start - a.start)) {
					if (next.slice(edit.start, edit.end) !== edit.original) throw new Error(`An attachment link changed in ${note.file.path}.`);
					next = next.slice(0, edit.start) + edit.replacement + next.slice(edit.end);
				}
				return next;
			});
			count += note.edits.length;
		}
		if (note.properties.length) {
			await app.fileManager.processFrontMatter(note.file, (frontmatter: Record<string, unknown>) => {
				for (const edit of note.properties) {
					const key = edit.key.split(".")[0];
					const updated = rewriteProperty(frontmatter[key], edit.original, edit.replacement);
					if (!updated.count) throw new Error(`A property link changed in ${note.file.path}.`);
					frontmatter[key] = updated.value;
					count += updated.count;
				}
			});
		}
	}
	for (const canvas of canvases) {
		await app.vault.process(canvas.file, (current) => {
			if (current !== canvas.content) throw new Error(`${canvas.file.path} changed while attachment links were being repaired.`);
			return canvas.replacement;
		});
		count++;
	}
	return count;
}
