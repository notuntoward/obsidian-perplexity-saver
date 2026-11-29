import { App, Notice, Plugin } from "obsidian";
import path from "path";
import { pathToFileURL } from "url";
import { PRESERVED_ATTACHMENT_COPIES_PROPERTY } from "./syncLitNote";
import { getPreservedAttachmentInventory } from "./preservedAttachmentInventory";
import { getNoteZoteroSelectUri } from "./zoteroUri";

function code(value: string): string {
	const fence = "`".repeat(Math.max(1, ...Array.from(value.matchAll(/`+/g), (match) => match[0].length + 1)));
	return `${fence} ${value} ${fence}`;
}

function fileUri(value: string): string {
	return pathToFileURL(value).href.replace(/[()]/g, (character) => encodeURIComponent(character));
}

export async function createPreservedAttachmentsReport(app: App): Promise<void> {
	let reportPath = "Preserved Zotero attachment files.md";
	let suffix = 2;
	while (app.vault.getAbstractFileByPath(reportPath)) reportPath = `Preserved Zotero attachment files ${suffix++}.md`;
	const rows: string[] = [];
	let invalid = 0;
	const files = app.vault.getMarkdownFiles();
	const inventory = getPreservedAttachmentInventory();
	const records: Array<{ notePath: string; itemkey?: string; libraryURI?: string; entries: unknown[] }> = [];
	for (const snapshot of inventory ?? []) {
		if (Array.isArray(snapshot.preservedCopies)) records.push({
			notePath: snapshot.notePath, itemkey: snapshot.itemkey, libraryURI: snapshot.libraryURI,
			entries: snapshot.preservedCopies,
		});
	}
	for (const file of files) {
		const fm = app.metadataCache.getFileCache(file)?.frontmatter;
		if (Array.isArray(fm?.[PRESERVED_ATTACHMENT_COPIES_PROPERTY])) records.push({
			notePath: file.path, itemkey: typeof fm.zotero_item_key === "string" ? fm.zotero_item_key : undefined,
			libraryURI: typeof fm.zotero_library_uri === "string" ? fm.zotero_library_uri : undefined,
			entries: fm[PRESERVED_ATTACHMENT_COPIES_PROPERTY],
		});
	}
	const seen = new Set<string>();
	for (const record of records) {
		const matches = files.filter((file) => {
			const fm = app.metadataCache.getFileCache(file)?.frontmatter;
			return record.itemkey && record.libraryURI && fm?.zotero_item_key === record.itemkey && fm?.zotero_library_uri === record.libraryURI;
		});
		const file = matches.length === 1 ? matches[0] : (!record.itemkey || !record.libraryURI
			? files.find((candidate) => candidate.path === record.notePath) : undefined);
		for (const entry of record.entries) {
			const entryIdentity = JSON.stringify([record.itemkey && record.libraryURI ? record.itemkey : record.notePath, record.libraryURI, entry]);
			if (seen.has(entryIdentity)) continue;
			seen.add(entryIdentity);
			const note = file ? app.fileManager.generateMarkdownLink(file, reportPath) : code(record.notePath);
			if (!entry || typeof entry !== "object") {
				invalid++;
				rows.push(`- ${note}: a preserved-file record is invalid. Inspect the local inventory or legacy note properties.`);
				continue;
			}
			const { sourceKey, linkedKey, sourcePath, originalPath, destinationPath, resourcesOnly } = entry as Record<string, unknown>;
			if ((entry as Record<string, unknown>).unverified === true && typeof sourcePath === "string" && typeof destinationPath === "string") {
				rows.push([
					`- ${note}: unverified paths from an interrupted attachment operation; check the files and Zotero before acting.`,
					`  - ${resourcesOnly === true ? "Possible resource archive" : "Possible original or archive"}: ${code(sourcePath)}`,
					...(typeof originalPath === "string" ? [`  - Former Zotero storage path: ${code(originalPath)}`] : []),
					`  - Planned vault attachment: ${code(destinationPath)}`,
				].join("\n"));
				continue;
			}
			if (typeof sourceKey !== "string" || typeof linkedKey !== "string" ||
				typeof sourcePath !== "string" || typeof destinationPath !== "string" ||
				!path.isAbsolute(sourcePath) || !path.isAbsolute(destinationPath)) {
				invalid++;
				rows.push(`- ${note}: a preserved-file record is incomplete. Inspect the local inventory or legacy note properties.`);
				continue;
			}
			const itemURI = record.itemkey
				? getNoteZoteroSelectUri({ itemkey: record.itemkey, libraryURI: record.libraryURI })
				: "";
			rows.push([
				`- [ ] ${note}${itemURI ? ` | [Open Zotero item](${itemURI})` : ""}`,
				`  - ${resourcesOnly === true ? "Resource archive (main file was missing)" : typeof originalPath === "string" ? "Archive" : "Original"}: ${code(sourcePath)} ([open folder](${fileUri(resourcesOnly === true ? sourcePath : path.dirname(sourcePath))}))`,
				...(typeof originalPath === "string" ? [`  - Former Zotero storage path: ${code(originalPath)}`] : []),
				`  - Vault attachment: ${code(destinationPath)} ([open file](${fileUri(destinationPath)}))`,
				...(sourceKey !== linkedKey && typeof originalPath !== "string" ? ["  - An earlier repair used two Zotero attachments. Check the original attachment in Zotero before deleting this file."] : []),
			].join("\n"));
		}
	}
	const content = [
		"# Preserved Zotero attachment files",
		"This is a snapshot of locally recorded copies and legacy note properties. Other backups may exist, and listed files may have moved or been deleted.",
		...(!inventory ? ["The Zotero inventory is unavailable. Start Zotero and wait for synchronization; this report may be incomplete."] : []),
		"Before deleting an original manually, check that the vault attachment opens in Zotero and Obsidian and that no other item or application needs the original. The files may differ. Nothing is deleted by this report.",
		...(invalid ? [`${invalid} recorded ${invalid === 1 ? "entry could" : "entries could"} not be displayed; inspect the local inventory or legacy note properties for details.`] : []),
		rows.length ? rows.join("\n\n") : "No recorded preserved attachment files were found.",
	].join("\n\n") + "\n";
	await app.vault.create(reportPath, content);
	await app.workspace.openLinkText(reportPath, "", false);
}

export function registerPreservedAttachmentsReport(plugin: Plugin): void {
	plugin.addCommand({
		id: "list-preserved-zotero-attachments",
		name: "List preserved Zotero attachment files",
		callback: () => {
			void createPreservedAttachmentsReport(plugin.app).catch((error: unknown) => {
				console.error("Could not create preserved attachment report", error);
				new Notice(`Could not create the preserved attachment report: ${error instanceof Error ? error.message : String(error)}`, 10000);
			});
		},
	});
}
