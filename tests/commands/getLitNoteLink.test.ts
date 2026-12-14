import { describe, expect, it, vi } from "vitest";
import {
	LitNoteSelectModal,
	LinkOptionSelectModal,
	buildLinkOptionsForNote,
	getLitNoteInfo,
	parseLitNoteInfo,
	registerGetLitNoteLinkCommand,
} from "../../src/commands/getLitNoteLink";
import { getLitNoteFiles } from "commons/litnote";
import { findWikiLinks } from "commons/links";
import { TFile } from "obsidian";

describe("Get Literature Note Link Command", () => {
	it("registers get-literature-note-link command", () => {
		const commands: any[] = [];
		const mockPlugin: any = {
			app: {},
			addCommand: (cmd: any) => commands.push(cmd),
			settings: { litNotesFolder: "lit/lit_notes" },
		};

		registerGetLitNoteLinkCommand(mockPlugin);
		expect(commands).toHaveLength(1);
		expect(commands[0].id).toBe("get-literature-note-link");
		expect(commands[0].name).toBe("Get literature note link");
	});

	it("sorts literature note files by recency (most recent mtime first)", () => {
		const fileOlder = Object.assign(Object.create(TFile.prototype), {
			path: "lit/lit_notes/Older.md",
			parent: { path: "lit/lit_notes" },
			stat: { mtime: 1000 },
		});
		const fileNewer = Object.assign(Object.create(TFile.prototype), {
			path: "lit/lit_notes/Newer.md",
			parent: { path: "lit/lit_notes" },
			stat: { mtime: 5000 },
		});

		const mockApp: any = {
			vault: {
				getMarkdownFiles: () => [fileOlder, fileNewer],
			},
		};

		const files = getLitNoteFiles(mockApp, "lit/lit_notes");
		expect(files).toHaveLength(2);
		expect(files[0].path).toBe("lit/lit_notes/Newer.md");
		expect(files[1].path).toBe("lit/lit_notes/Older.md");
	});

	it("strictly excludes pdf files, non-markdown files, and source directory files", () => {
		const validMd = Object.assign(Object.create(TFile.prototype), {
			path: "lit/lit_notes/Chen24.md",
			extension: "md",
			parent: { path: "lit/lit_notes" },
			stat: { mtime: 2000 },
		});
		const pdfFile = Object.assign(Object.create(TFile.prototype), {
			path: "lit/lit_sources/Tyszler15InformationStrategicVoting.pdf",
			extension: "pdf",
			parent: { path: "lit/lit_sources" },
			stat: { mtime: 3000 },
		});
		const misplacedPdf = Object.assign(Object.create(TFile.prototype), {
			path: "lit/lit_notes/Paper.pdf",
			extension: "pdf",
			parent: { path: "lit/lit_notes" },
			stat: { mtime: 4000 },
		});
		const sourceMd = Object.assign(Object.create(TFile.prototype), {
			path: "lit/lit_sources/Notes.md",
			extension: "md",
			parent: { path: "lit/lit_sources" },
			stat: { mtime: 1000 },
		});

		const mockApp: any = {
			vault: {
				getMarkdownFiles: () => [validMd, pdfFile, misplacedPdf, sourceMd],
			},
		};

		const files = getLitNoteFiles(mockApp, "lit/lit_notes");
		expect(files).toHaveLength(1);
		expect(files[0].path).toBe("lit/lit_notes/Chen24.md");
	});

	it("parses literature note info from note frontmatter and body", async () => {
		const mockFile = Object.assign(Object.create(TFile.prototype), {
			path: "lit/lit_notes/Chen24.md",
			basename: "Chen24",
		});

		const noteContent = `---
title: "Multi-type concept drift detection"
citekey: Chen24
publication_date: 2024-02-12
aliases:
  - "Multi-type concept drift"
---
`;

		const mockApp: any = {
			vault: {
				read: vi.fn().mockResolvedValue(noteContent),
			},
		};

		const info = await parseLitNoteInfo(mockApp, mockFile);
		expect(info.title).toBe("Multi-type concept drift detection");
		expect(info.citekey).toBe("Chen24");
		expect(info.publication_date).toBe("2024-02-12");
		expect(info.aliases).toEqual([
			"Multi-type concept drift detection",
			"Multi-type concept drift",
		]);
	});

	it("builds prefixed title and alias options followed by the citekey", () => {
		const mockFile = Object.assign(Object.create(TFile.prototype), {
			path: "lit/lit_notes/Chen24.md",
			basename: "Chen24",
		});

		const noteInfo = {
			file: mockFile,
			title: "Multi-type concept drift detection",
			aliases: ["Multi-type concept drift", "Drift detection"],
			citekey: "Chen24",
		};

		const options = buildLinkOptionsForNote(noteInfo);
		expect(options).toHaveLength(4);

		// Option 1: Title
		expect(options[0].displayText).toBe("Chen24: Multi-type concept drift detection");
		expect(options[0].linkText).toBe("[[Chen24|Chen24: Multi-type concept drift detection]]");

		// Option 2: Alias 1
		expect(options[1].displayText).toBe("Chen24: Multi-type concept drift");
		expect(options[1].linkText).toBe("[[Chen24|Chen24: Multi-type concept drift]]");

		// Option 3: Alias 2
		expect(options[2].displayText).toBe("Chen24: Drift detection");
		expect(options[2].linkText).toBe("[[Chen24|Chen24: Drift detection]]");

		// Option 4: Citekey
		expect(options[3].displayText).toBe("Chen24");
		expect(options[3].linkText).toBe("[[Chen24]]");
	});

	it("Level 1 modal searches titles and citekeys while preserving engagement order", () => {
		const mockFile = Object.assign(Object.create(TFile.prototype), {
			path: "lit/lit_notes/Chen24.md",
			basename: "Chen24",
		});

		const noteInfo = {
			file: mockFile,
			title: "Multi-type concept drift detection",
			aliases: ["Searchable alias"],
			citekey: "Chen24",
		};
		const secondNote = {
			...noteInfo,
			file: Object.assign(Object.create(TFile.prototype), {
				path: "lit/lit_notes/Other24.md",
				basename: "Other24",
			}),
			title: "Other title",
			citekey: "Other24",
		};

		const modal = new LitNoteSelectModal({} as any, [noteInfo, secondNote], () => {});
		expect(modal.getSuggestions("drift")[0].item).toBe(noteInfo);
		expect(modal.getSuggestions("Chen")[0].item).toBe(noteInfo);
		expect(modal.getSuggestions("Searchable")).toHaveLength(0);
		expect(modal.getSuggestions("").map((result) => result.item)).toEqual([noteInfo, secondNote]);
	});

	it("ranks an exact citekey match above a weaker title-prefix match", () => {
		const titlePrefixMatch = {
			file: Object.assign(Object.create(TFile.prototype), {
				path: "lit/lit_notes/Prefix.md",
				basename: "Prefix",
			}),
			title: "Storoschukian fitness review",
			aliases: [],
			citekey: "Other25",
		};
		const exactCitekeyMatch = {
			file: Object.assign(Object.create(TFile.prototype), {
				path: "lit/lit_notes/Storoschuk25.md",
				basename: "Storoschuk25",
			}),
			title: "Unrelated article",
			aliases: [],
			citekey: "Storoschuk25zone2efficacyGeneralPop",
		};

		const modal = new LitNoteSelectModal(
			{} as any,
			[titlePrefixMatch, exactCitekeyMatch],
			() => {}
		);
		expect(modal.getSuggestions("storoschuk")[0].item).toBe(exactCitekeyMatch);
	});

	it("Level 2 modal displays option displayText", () => {
		const option = {
			displayText: "Multi-type concept drift",
			linkText: "[[Chen24|Multi-type concept drift]]",
		};

		const modal = new LinkOptionSelectModal({} as any, [option], () => {});
		expect(modal.getItemText(option)).toBe("Multi-type concept drift");
	});

	it("getLitNoteInfo extracts note metadata synchronously from metadataCache", () => {
		const mockFile = Object.assign(Object.create(TFile.prototype), {
			path: "lit/lit_notes/Chen24.md",
			basename: "Chen24",
		});

		const mockApp: any = {
			metadataCache: {
				getFileCache: (file: any) => {
					if (file.path === "lit/lit_notes/Chen24.md") {
						return {
							frontmatter: {
								title: "Multi-type concept drift detection",
								citekey: "Chen24",
								publication_date: "2024-02-12",
								aliases: ["Multi-type concept drift"],
							},
						};
					}
					return null;
				},
			},
		};

		const info = getLitNoteInfo(mockApp, mockFile);
		expect(info.title).toBe("Multi-type concept drift detection");
		expect(info.citekey).toBe("Chen24");
		expect(info.publication_date).toBe("2024-02-12");
		expect(info.aliases).toContain("Multi-type concept drift detection");
		expect(info.aliases).toContain("Multi-type concept drift");
		expect(info.displayText).toBe("Multi-type concept drift detection (Chen24)");
	});

	it("parseLitNoteInfo uses metadataCache without reading file from vault", async () => {
		const mockFile = Object.assign(Object.create(TFile.prototype), {
			path: "lit/lit_notes/Chen24.md",
			basename: "Chen24",
		});

		const readSpy = vi.fn();
		const mockApp: any = {
			vault: {
				read: readSpy,
			},
			metadataCache: {
				getFileCache: () => ({
					frontmatter: {
						title: "Cached Title",
						citekey: "Chen24",
					},
				}),
			},
		};

		const info = await parseLitNoteInfo(mockApp, mockFile);
		expect(info.title).toBe("Cached Title");
		expect(readSpy).not.toHaveBeenCalled();
	});

	it("inserts a creator-year and five-word title link through both pickers", () => {
		const file = Object.assign(Object.create(TFile.prototype), {
			path: "lit/lit_notes/Chen24drift.md",
			basename: "Chen24drift",
			extension: "md",
			parent: { path: "lit/lit_notes" },
			stat: { mtime: 1000 },
		});
		const notes: LitNoteSelectModal[] = [];
		const choices: LinkOptionSelectModal[] = [];
		const noteOpen = vi.spyOn(LitNoteSelectModal.prototype, "open").mockImplementation(function (this: LitNoteSelectModal) {
			notes.push(this);
		});
		const choiceOpen = vi.spyOn(LinkOptionSelectModal.prototype, "open").mockImplementation(function (this: LinkOptionSelectModal) {
			choices.push(this);
		});
		const replaceSelection = vi.fn();
		const commands: any[] = [];
		vi.useFakeTimers();
		try {
			registerGetLitNoteLinkCommand({
				app: {
					vault: { getMarkdownFiles: () => [file] },
					metadataCache: { getFileCache: () => ({ frontmatter: {
						category: ["literaturenote"],
						title: "Multi-type concept drift detection in complex systems",
						authors: ["Chen, Jane", "Smith, John"],
						publication_date: "2024-02-12",
						citekey: "Chen24drift",
					} }) },
				} as any,
				addCommand: (cmd) => commands.push(cmd),
				settings: { litNotesFolder: "lit/lit_notes" },
			});
			commands[0].editorCallback(
				{ getSelection: () => "", replaceSelection },
				{ containerEl: { ownerDocument: { defaultView: { setTimeout, clearTimeout } } } }
			);
			notes[0].onChooseItem(notes[0].getItems()[0]);
			vi.runAllTimers();
			choices[0].onChooseItem(choices[0].getItems()[0], {} as MouseEvent);
			expect(replaceSelection).toHaveBeenCalledWith(
				"[[Chen24drift|Chen24: Multi-type concept drift detection in]]"
			);
		} finally {
			noteOpen.mockRestore();
			choiceOpen.mockRestore();
			vi.useRealTimers();
		}
	});

	it("uses parsed creator and date metadata for first-last names, and preserves other options", async () => {
		const file = Object.assign(Object.create(TFile.prototype), { basename: "FilmKey" });
		const info = await parseLitNoteInfo({
			vault: { read: vi.fn().mockResolvedValue(`---
title: A Brief Film
authors:
  - Jane Doe
publication_date: 1999-01-01
aliases:
  - Film alias
---
`) },
		} as any, file);
		expect(buildLinkOptionsForNote(info).map((option) => option.linkText)).toEqual([
			"[[FilmKey|Doe99: A Brief Film]]",
			"[[FilmKey|Doe99: Film alias]]",
			"[[FilmKey]]",
		]);
	});

	it("uses the citekey's creator and two-digit year without author or date metadata", () => {
		const file = Object.assign(Object.create(TFile.prototype), { basename: "Smith2024aTopic" });
		const options = buildLinkOptionsForNote({
			file,
			title: "A title with more than five words",
			aliases: ["Another alias"],
			citekey: "Smith2024aTopic",
		});
		expect(options.map((option) => option.linkText)).toEqual([
			"[[Smith2024aTopic|Smith24: A title with more than]]",
			"[[Smith2024aTopic|Smith24: A title with more than five words]]",
			"[[Smith2024aTopic|Smith24: Another alias]]",
			"[[Smith2024aTopic]]",
		]);
	});

	it("keeps title and citekey choices when no creator-year prefix is available", () => {
		const file = Object.assign(Object.create(TFile.prototype), { basename: "Unknown" });
		const options = buildLinkOptionsForNote({
			file,
			title: "Article title",
			aliases: [],
			citekey: "Unknown",
		});
		expect(options.map((option) => option.linkText)).toEqual([
			"[[Unknown|Article title]]",
			"[[Unknown]]",
		]);
	});

	it("keeps the correct destination when title and alias descriptions contain pipes", () => {
		const file = Object.assign(Object.create(TFile.prototype), { basename: "Example25topic" });
		const options = buildLinkOptionsForNote({
			file,
			title: "A story | A creator | A publication",
			aliases: ["A story | An alias"],
			citekey: "Example25topic",
		});
		const descriptions = options.slice(0, -1).map((option) => findWikiLinks(option.linkText)[0].link);
		expect(descriptions).toEqual([
			{ destination: "Example25topic", text: "Example25: A story - A creator", isWiki: true, isEmbed: false },
			{ destination: "Example25topic", text: "Example25: A story - A creator - A publication", isWiki: true, isEmbed: false },
			{ destination: "Example25topic", text: "Example25: A story - An alias", isWiki: true, isEmbed: false },
		]);
	});

	it("editorCallback runs synchronously and opens modal immediately without disk reads", () => {
		const mockFile = Object.assign(Object.create(TFile.prototype), {
			path: "lit/lit_notes/Chen24.md",
			basename: "Chen24",
			extension: "md",
			parent: { path: "lit/lit_notes" },
			stat: { mtime: 1000 },
		});

		const readSpy = vi.fn();
		let openedModal: any = null;
		const openSpy = vi.spyOn(LitNoteSelectModal.prototype, "open").mockImplementation(function (this: any) {
			openedModal = this;
		});

		const commands: any[] = [];
		const mockApp: any = {
			vault: {
				read: readSpy,
				getMarkdownFiles: () => [mockFile],
			},
			metadataCache: {
				getFileCache: () => ({
					frontmatter: {
						category: ["literaturenote"],
						title: "Fast Title",
						citekey: "Chen24",
					},
				}),
			},
		};

		const mockPlugin: any = {
			app: mockApp,
			addCommand: (cmd: any) => commands.push(cmd),
			settings: { litNotesFolder: "lit/lit_notes" },
		};

		registerGetLitNoteLinkCommand(mockPlugin);
		const command = commands[0];

		// Execute editorCallback synchronously
		command.editorCallback({ getSelection: () => "", replaceSelection: vi.fn() }, {});

		expect(openSpy).toHaveBeenCalled();
		expect(openedModal).toBeInstanceOf(LitNoteSelectModal);
		expect(openedModal.getItems()).toHaveLength(1);
		expect(openedModal.getItems()[0].title).toBe("Fast Title");
		expect(readSpy).not.toHaveBeenCalled();

		openSpy.mockRestore();
	});

	it.each([
		["selected text", "[[Chen24|selected text]]"],
		["selected | text", "[[Chen24|selected - text]]"],
	])("uses selected editor text for the link and skips the link text modal", (selectedText, expectedLink) => {
		const mockFile = Object.assign(Object.create(TFile.prototype), {
			path: "lit/lit_notes/Chen24.md",
			basename: "Chen24",
			extension: "md",
			parent: { path: "lit/lit_notes" },
			stat: { mtime: 1000 },
		});
		const noteInfo = {
			file: mockFile,
			title: "Article title",
			aliases: [],
			citekey: "Chen24",
		};

		const openedModals: LitNoteSelectModal[] = [];
		const openNoteModal = vi
			.spyOn(LitNoteSelectModal.prototype, "open")
			.mockImplementation(function (this: LitNoteSelectModal) {
				openedModals.push(this);
			});
		const openLinkTextModal = vi.spyOn(LinkOptionSelectModal.prototype, "open");
		const replaceSelection = vi.fn();
		const commands: any[] = [];
		vi.useFakeTimers();
		const mockPlugin: any = {
			app: {
				vault: {
					getMarkdownFiles: () => [mockFile],
				},
				metadataCache: {
					getFileCache: () => ({
						frontmatter: {
							category: ["literaturenote"],
							title: "Article title",
							citekey: "Chen24",
						},
					}),
				},
			},
			addCommand: (cmd: any) => commands.push(cmd),
			settings: { litNotesFolder: "lit/lit_notes" },
		};

		registerGetLitNoteLinkCommand(mockPlugin);
		commands[0].editorCallback({
			getSelection: () => selectedText,
			replaceSelection,
		}, {});

		expect(openedModals).toHaveLength(1);
		const openedModal = openedModals[0];
		expect(openedModal).toBeInstanceOf(LitNoteSelectModal);
		openedModal.onChooseItem(noteInfo);
		vi.runAllTimers();
		expect(replaceSelection).toHaveBeenCalledWith(expectedLink);
		expect(openLinkTextModal).not.toHaveBeenCalled();

		openNoteModal.mockRestore();
		openLinkTextModal.mockRestore();
		vi.useRealTimers();
	});
});
