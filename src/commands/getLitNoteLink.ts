import { setTimeoutIn } from "commons/windows";
import { ItemSuggestModal } from "commons/modal";
import { App, Editor, FuzzySuggestModal, MarkdownView, Notice, TFile } from "obsidian";
import { getLitNoteFiles } from "commons/litnote";
import type { ZoteroClient } from "../zotero/zoteroClient";
import { sortByEngagement } from "../litNote/engagementSort";
import type { ViewTracker } from "../litNote/viewTracker";
import { extractLitNoteMetadata, readLitNote } from "../litNote/litNoteReader";
import { truncateTitle } from "../litNote/buildLitNote";
import { parseName, stripBraces } from "../litNote/bibtexName";

export interface LitNoteInfo {
	file: TFile;
	title: string;
	aliases: string[];
	citekey: string;
	publication_date?: string;
	authors?: string[];
	displayText?: string;
}

export interface LinkOption {
	displayText: string;
	linkText: string;
}

const MIN_HIGHLIGHT_RUN = 2;

/**
 * Level 1 Modal: Select a Literature Note from the vault folder.
 */
export class LitNoteSelectModal extends ItemSuggestModal<LitNoteInfo> {
	constructor(
		app: App,
		items: LitNoteInfo[],
		onSelectNote: (note: LitNoteInfo) => void
	) {
		const rank = new Map(items.map((item, index) => [item, index]));
		super(app, items, onSelectNote, {
			placeholder: "Select a literature note...",
			minHighlightRun: MIN_HIGHLIGHT_RUN,
			getTitle: (item) => item.title || item.displayText || item.file.basename,
			getSubtitle: (item) => item.title ? item.citekey || item.file.basename : undefined,
			getAliases: () => [],
			sort: (a, b) => (rank.get(a.item) ?? 0) - (rank.get(b.item) ?? 0),
		});
	}

	renderSuggestion(
		match: Parameters<ItemSuggestModal<LitNoteInfo>["renderSuggestion"]>[0],
		el: HTMLElement
	): void {
		el.addClass("litnote-suggestion");
		super.renderSuggestion(match, el);
	}
}

/**
 * Level 2 Modal: Select link display text.
 */
export class LinkOptionSelectModal extends FuzzySuggestModal<LinkOption> {
	constructor(
		app: App,
		private options: LinkOption[],
		private onSelectOption: (option: LinkOption) => void
	) {
		super(app);
		this.setPlaceholder("Select literature note link text...");
	}

	getItems(): LinkOption[] {
		return this.options;
	}

	getItemText(item: LinkOption): string {
		return item.displayText;
	}

	onChooseItem(item: LinkOption, _evt: MouseEvent | KeyboardEvent): void {
		this.onSelectOption(item);
	}
}

function fileFrontmatter(app: App, file: TFile): Record<string, unknown> | undefined {
	const cached: unknown = app.metadataCache?.getFileCache(file)?.frontmatter;
	const fallback: unknown = (file as unknown as { frontmatter?: unknown }).frontmatter;
	const value = cached ?? fallback;
	return value && typeof value === "object" && !Array.isArray(value)
		? value as Record<string, unknown>
		: undefined;
}

/**
 * Synchronously extract LitNoteInfo from Obsidian's in-memory metadataCache.
 * Avoids slow disk I/O when opening the picker.
 */
export function getLitNoteInfo(app: App, file: TFile): LitNoteInfo {
	const fm = fileFrontmatter(app, file);
	const meta = extractLitNoteMetadata(fm, file.basename);
	const title = meta.title;
	const citekey = meta.citekey || file.basename;
	const key = citekey || file.basename;
	const displayText = title ? `${title} (${key})` : file.basename;

	return {
		file,
		title,
		aliases: meta.aliases,
		citekey,
		publication_date: meta.publication_date,
		authors: meta.authors,
		displayText,
	};
}

export async function parseLitNoteInfo(app: App, file: TFile): Promise<LitNoteInfo> {
	const fm = fileFrontmatter(app, file);
	if (fm) {
		return getLitNoteInfo(app, file);
	}
	if (app.vault?.read) {
		const content = await app.vault.read(file);
		const meta = readLitNote(content, file.basename);
		const title = meta.title;
		const citekey = meta.citekey || file.basename;
		const key = citekey || file.basename;
		return {
			file,
			title,
			aliases: meta.aliases,
			citekey,
			publication_date: meta.publication_date,
			authors: meta.authors,
			displayText: title ? `${title} (${key})` : file.basename,
		};
	}
	return getLitNoteInfo(app, file);
}

function safeLinkDescription(text: string): string {
	return text.replace(/\s*\|\s*/g, " - ");
}

export function buildLinkOptionsForNote(note: LitNoteInfo): LinkOption[] {
	const options: LinkOption[] = [];
	const stem = note.file.basename;
	const addedTexts = new Set<string>();

	const keyMatch = note.citekey.match(/^([a-zA-Z0-9-]+?)(\d{4}|\d{2})(?!\d)/);
	let prefix = keyMatch ? `${keyMatch[1]}${keyMatch[2].slice(-2)}` : "";
	if (!prefix) {
		const author = note.authors?.find((value) => value.trim());
		const year = note.publication_date?.match(/^(\d{4})/)?.[1];
		if (author && year) {
			const name = parseName(author);
			const surname = stripBraces([name.von, name.last].filter(Boolean).join(" "));
			if (surname) prefix = `${surname}${year.slice(-2)}`;
		}
	}

	const addDescription = (description: string): void => {
		const value = description.trim();
		if (!value) return;
		const text = safeLinkDescription(prefix && value !== stem ? `${prefix}: ${value}` : value);
		if (text && !addedTexts.has(text.toLowerCase())) {
			addedTexts.add(text.toLowerCase());
			options.push({
				displayText: text,
				linkText: text === stem ? `[[${stem}]]` : `[[${stem}|${text}]]`,
			});
		}
	};

	if (note.title) {
		if (prefix && note.title !== stem) addDescription(truncateTitle(note.title.trim(), 5));
		addDescription(note.title);
	}

	for (const alias of note.aliases) {
		addDescription(alias);
	}

	const citekeyText = (note.citekey || note.file.basename).trim();
	if (citekeyText && !addedTexts.has(citekeyText.toLowerCase())) {
		addedTexts.add(citekeyText.toLowerCase());
		options.push({
			displayText: citekeyText,
			linkText: citekeyText === stem ? `[[${stem}]]` : `[[${stem}|${citekeyText}]]`,
		});
	}

	// Default fallback if no options added
	if (options.length === 0) {
		options.push({
			displayText: stem,
			linkText: `[[${stem}]]`,
		});
	}

	return options;
}

export function registerGetLitNoteLinkCommand(plugin: {
	app: App;
	addCommand: (cmd: unknown) => unknown;
	settings: {
		litNotesFolder: string;
	};
	zoteroClient?: ZoteroClient;
	viewTracker?: ViewTracker;
}): void {
	plugin.addCommand({
		id: "get-literature-note-link",
		name: "Get literature note link",
		editorCallback: (editor: Editor, view: MarkdownView) => {
			const selectedText = editor.getSelection();
			const files = getLitNoteFiles(plugin.app, plugin.settings.litNotesFolder);
			if (files.length === 0) {
				new Notice(`No literature notes found in '${plugin.settings.litNotesFolder}'.`);
				return;
			}

			// Sort BEFORE building items (so engagement order is preserved).
			const sortedFiles = sortByEngagement(files, plugin.viewTracker?.map ?? new Map());
			// Extract note info synchronously from in-memory metadataCache (no disk I/O).
			const notesInfo = sortedFiles.map((f) => getLitNoteInfo(plugin.app, f));

			// Level 1: Select a Literature Note
			const level1Modal = new LitNoteSelectModal(
				plugin.app,
				notesInfo,
				(selectedNote) => {
					if (selectedText) {
						editor.replaceSelection(`[[${selectedNote.file.basename}|${safeLinkDescription(selectedText)}]]`);
						return;
					}

					const linkOptions = buildLinkOptionsForNote(selectedNote);

					// Level 2: Select link text.
					const level2Modal = new LinkOptionSelectModal(
						plugin.app,
						linkOptions,
						(selectedOption) => {
							editor.replaceSelection(selectedOption.linkText);
						}
					);

					const win = view.containerEl.ownerDocument?.defaultView ?? window;
					setTimeoutIn(win, () => level2Modal.open(), 50);
				}
			);

			level1Modal.open();
		},
	});
}
