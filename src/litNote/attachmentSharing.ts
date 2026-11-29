import { stat } from "fs/promises";
import path from "path";
import { FileSystemAdapter, parseLinktext, TFile } from "obsidian";
import type { App, CachedMetadata } from "obsidian";
import type { IdenticalAttachment } from "./attachmentIdentity";

interface FileIdentity {
	dev: number;
	ino: number;
}

function sameFile(first: FileIdentity, second: FileIdentity): boolean {
	return first.dev === second.dev && first.ino === second.ino;
}

export async function assertAttachmentsUnshared(
	app: App,
	notePath: string,
	pairs: IdenticalAttachment[],
	zoteroPaths: string[],
	previousNotePath = notePath
): Promise<void> {
	const adapter = app.vault.adapter;
	if (!(adapter instanceof FileSystemAdapter)) throw new Error("Cannot verify shared files without a desktop vault.");
	if (!app.metadataCache.resolvedLinks || !app.metadataCache.unresolvedLinks) {
		throw new Error("Obsidian's link index is unavailable; duplicate attachments were not removed.");
	}
	const metadata = new Map<string, CachedMetadata>();
	for (const file of app.vault.getMarkdownFiles()) {
		const cache = app.metadataCache.getFileCache(file);
		if (!cache) throw new Error(`Obsidian has not indexed ${file.path}; duplicate attachments were not removed.`);
		metadata.set(file.path, cache);
	}
	const identities = new Map<string, FileIdentity>();
	async function identity(absolutePath: string): Promise<FileIdentity> {
		const cached = identities.get(absolutePath);
		if (cached) return cached;
		if (!path.isAbsolute(absolutePath)) throw new Error("A Zotero attachment path is not absolute.");
		const info = await stat(absolutePath);
		if (!info.isFile() || !info.ino) throw new Error(`Cannot verify attachment identity: ${absolutePath}`);
		const value = { dev: info.dev, ino: info.ino };
		identities.set(absolutePath, value);
		return value;
	}
	const linkedIdentities = new Map<string, FileIdentity | undefined>();
	async function linkedIdentity(absolutePath: string): Promise<FileIdentity | undefined> {
		if (linkedIdentities.has(absolutePath)) return linkedIdentities.get(absolutePath);
		try {
			const target = await identity(absolutePath);
			linkedIdentities.set(absolutePath, target);
			return target;
		} catch (error) {
			if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
			console.warn("Ignoring a missing indexed link target during duplicate attachment checks:", absolutePath);
			linkedIdentities.set(absolutePath, undefined);
			return undefined;
		}
	}
	const zoteroIdentities = [];
	for (const attachmentPath of zoteroPaths) zoteroIdentities.push(await identity(attachmentPath));
	const duplicatePairs = pairs.filter((pair) => pair.note.path !== pair.zotero.path);
	const duplicatePaths = new Map<string, string>();
	for (const pair of duplicatePairs) {
		const duplicate = await identity(adapter.getFullPath(pair.note.path));
		const survivor = await identity(adapter.getFullPath(pair.zotero.path));
		if (sameFile(duplicate, survivor)) {
			throw new Error(`The duplicate and surviving attachment refer to the same file: ${pair.note.path}`);
		}
		if (!zoteroIdentities.some((candidate) => sameFile(candidate, survivor))) {
			throw new Error(`The surviving Zotero attachment could not be verified: ${pair.zotero.path}`);
		}
		if (zoteroIdentities.some((candidate) => sameFile(candidate, duplicate))) {
			throw new Error(`Another Zotero attachment uses ${pair.note.path}; it was not removed.`);
		}
		duplicatePaths.set(`${duplicate.dev}:${duplicate.ino}`, pair.note.path);
	}
	if (!duplicatePairs.length) return;
	const duplicateForTarget = async (file: TFile): Promise<string | undefined> => {
		const target = await linkedIdentity(adapter.getFullPath(file.path));
		return target && duplicatePaths.get(`${target.dev}:${target.ino}`);
	};
	const possibleDuplicate = (linkPath: string): IdenticalAttachment | undefined => {
		const extension = path.extname(linkPath).toLowerCase();
		return duplicatePairs.find((pair) => {
			const duplicateExtension = path.extname(pair.note.path);
			return extension === duplicateExtension.toLowerCase() ||
				(!extension && path.basename(linkPath).toLowerCase() === path.basename(pair.note.path, duplicateExtension).toLowerCase());
		});
	};
	const note = app.vault.getAbstractFileByPath(notePath);
	if (!(note instanceof TFile)) throw new Error("The literature note is unavailable for checking attachment links.");
	const cache = metadata.get(note.path) ?? app.metadataCache.getFileCache(note);
	if (!cache) throw new Error("The literature note is not indexed; duplicate attachments were not removed.");
	for (const linkPath of new Set((cache.frontmatterLinks ?? []).map((reference) => parseLinktext(reference.link).path))) {
		const target = app.metadataCache.getFirstLinkpathDest(linkPath, notePath);
		const duplicatePath = target instanceof TFile ? await duplicateForTarget(target) : undefined;
		if (duplicatePath) throw new Error(`The literature note has a property linking to ${duplicatePath}; it was not removed.`);
		const possible = !target && possibleDuplicate(linkPath);
		if (possible) throw new Error(`An unresolved literature-note property could refer to ${possible.note.path}; it was not removed.`);
	}
	for (const [source, cached] of metadata) {
		if (source === notePath || source === previousNotePath) continue;
		const links = new Set([...(cached.links ?? []), ...(cached.embeds ?? []), ...(cached.frontmatterLinks ?? [])].map((reference) => parseLinktext(reference.link).path));
		for (const linkPath of links) {
			const target = app.metadataCache.getFirstLinkpathDest(linkPath, source);
			const duplicatePath = target instanceof TFile ? await duplicateForTarget(target) : undefined;
			if (duplicatePath) throw new Error(`${source} also links to ${duplicatePath}; it was not removed.`);
			const possible = !target && possibleDuplicate(linkPath);
			if (possible) throw new Error(`An unresolved attachment link in ${source} could refer to ${possible.note.path}; it was not removed.`);
		}
	}
	for (const [source, destinations] of Object.entries(app.metadataCache.unresolvedLinks)) {
		if (source === notePath || source === previousNotePath) continue;
		for (const linkPath of Object.keys(destinations)) {
			const possible = possibleDuplicate(parseLinktext(linkPath).path);
			if (possible) throw new Error(`An unresolved attachment link in ${source} could refer to ${possible.note.path}; it was not removed.`);
		}
	}
	for (const [source, destinations] of Object.entries(app.metadataCache.resolvedLinks)) {
		if (source === notePath || source === previousNotePath) continue;
		for (const destination of Object.keys(destinations)) {
			const file = app.vault.getAbstractFileByPath(destination);
			if (!(file instanceof TFile)) throw new Error(`Obsidian's link index is stale: ${destination}`);
			const duplicatePath = await duplicateForTarget(file);
			if (duplicatePath) throw new Error(`${source} also links to ${duplicatePath}; it was not removed.`);
		}
	}
}
