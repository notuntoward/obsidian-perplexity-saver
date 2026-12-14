import { describe, expect, it, vi } from "vitest";
import path from "path";
import { EventEmitter } from "node:events";
import { App, FileSystemAdapter, TFile } from "obsidian";
import { createdNotices } from "../__mocks__/obsidian";
import {
	ensureFolder,
	ensureFolderPath,
	ensureWorkspaceReady,
	existingFile,
	notePathFor,
	litNotesFolderError,
	writeLitNote,
	writeNote,
} from "../../src/litNote/writeLitNote";
import type { ZoteroItemPayload } from "../../src/litNote/types";
import { onTranscriptUpdateApproval, parseStoredTranscript, prepareTranscript, readInlineTimings, alignedSentenceRows } from "commons/youtube";

function makeMockFile(path: string): TFile {
	return Object.assign(Object.create(TFile.prototype), { path });
}

describe("writeLitNote", () => {
	it("rejects an unreviewed title containing a pipe before creating a note", async () => {
		const file = makeMockFile("lit/Paper25.md");
		let created = false;
		const create = vi.fn(async () => { created = true; return file; });
		const app = {
			workspace: { layoutReady: true, trigger: vi.fn() },
			vault: {
				getAbstractFileByPath: (p: string) => p === "lit" || (p === file.path && created) ? file : null,
				create,
			},
			fileManager: { processFrontMatter: vi.fn() },
		} as unknown as App;

		await expect(writeNote(app, { litNotesFolder: "lit" }, {
			title: "Article | Publication", citekey: "Paper25",
		}, null)).rejects.toThrow("Correct the title in Zotero");
		expect(create).not.toHaveBeenCalled();
	});

	it.each([false, true])("offers an exact overwrite to an optional separate transcript protector (write fails: %s)", async (fails) => {
		const file = makeMockFile("lit/notes/video.md");
		const events = new EventEmitter();
		const revoke = vi.fn();
		const approve = vi.fn(() => revoke);
		const body = "# Transcript\nNew captions\n";
		const app = {
			workspace: { layoutReady: true, trigger: events.emit.bind(events), on: events.on.bind(events) },
			vault: {
				getAbstractFileByPath: () => file,
				modify: async () => {
					expect(approve).toHaveBeenCalledExactlyOnceWith(file, body, false);
					if (fails) throw new Error("Write failed");
				},
			},
		} as unknown as App;
		onTranscriptUpdateApproval(app, approve);
		if (fails) {
			await expect(writeLitNote(app, file.path, body, undefined, file)).rejects.toThrow("Write failed");
			expect(revoke).toHaveBeenCalledOnce();
		} else {
			await expect(writeLitNote(app, file.path, body, undefined, file)).resolves.toBe(file);
			expect(revoke).not.toHaveBeenCalled();
		}
	});

	it("computes note path correctly", () => {
		const settings = { litNotesFolder: "lit/notes" };
		expect(notePathFor(settings, "Smith2020")).toBe("lit/notes/Smith2020.md");
	});

	it("accepts vault-relative and blank folders while rejecting paths outside the vault", () => {
		for (const folder of ["", "lit/notes", "lit/../notes"]) {
			expect(litNotesFolderError(folder)).toBeNull();
		}
		for (const folder of ["../outside", "lit/../../outside", "/absolute", "C:\\outside", "C:outside", "\\\\server\\share"]) {
			expect(litNotesFolderError(folder)).toContain("relative to the open Obsidian vault");
			expect(() => notePathFor({ litNotesFolder: folder }, "key")).toThrow("Perplexity Saver");
		}
	});

	it("identifies existing file if present", () => {
		const mockFile = makeMockFile("lit/notes/Smith2020.md");
		const app = {
			vault: {
				getAbstractFileByPath: vi.fn((path) => {
					if (path === "lit/notes/Smith2020.md") return mockFile;
					return null;
				}),
			},
		} as unknown as App;

		const settings = { litNotesFolder: "lit/notes" };
		expect(existingFile(app, settings, "Smith2020")).toBe(mockFile);
		expect(existingFile(app, settings, "NotFound")).toBeNull();
	});

	it("creates folder if it does not exist", async () => {
		const createdFolders: string[] = [];
		const app = {
			vault: {
				getAbstractFileByPath: vi.fn(() => null),
				createFolder: vi.fn(async (folder: string) => {
					createdFolders.push(folder);
				}),
			},
		} as unknown as App;

		await ensureFolder(app, { litNotesFolder: "my/folder" });
		expect(createdFolders).toContain("my/folder");
	});

	it("ensures parent folder path for target file", async () => {
		const createdFolders: string[] = [];
		const app = {
			vault: {
				getAbstractFileByPath: vi.fn(() => null),
				createFolder: vi.fn(async (folder: string) => {
					createdFolders.push(folder);
				}),
			},
		} as unknown as App;

		await ensureFolderPath(app, "Scratch Space/lit/notes/MyNote.md");
		expect(createdFolders).toContain("Scratch Space/lit/notes");
	});

	it("waits for workspace to be ready", async () => {
		let registeredCb: (() => void) | null = null;
		const app = {
			workspace: {
				trigger: vi.fn(),
				layoutReady: false,
				onLayoutReady: vi.fn((cb: () => void) => {
					registeredCb = cb;
				}),
			},
		} as unknown as App;

		const promise = ensureWorkspaceReady(app);
		expect(app.workspace.onLayoutReady).toHaveBeenCalled();
		if (registeredCb) (registeredCb as () => void)();
		await promise;
	});

	it("creates new file and processes frontmatter in writeLitNote", async () => {
		let createdContent = "";
		let createdPath = "";
		const mockFile = makeMockFile("lit/notes/NewNote.md");
		let fmApplied: Record<string, unknown> = {};

		const app = {
			workspace: { layoutReady: true, trigger: vi.fn() },
			vault: {
				getAbstractFileByPath: vi.fn((p) => {
					if (p === "lit/notes/NewNote.md" && createdPath) return mockFile;
					return null;
				}),
				createFolder: vi.fn(),
				create: vi.fn(async (targetPath: string, content: string) => {
					createdPath = targetPath;
					createdContent = content;
					return mockFile;
				}),
			},
			fileManager: {
				processFrontMatter: vi.fn(async (file: TFile, fn: (fm: any) => void) => {
					fn(fmApplied);
				}),
			},
		} as unknown as App;

		const res = await writeLitNote(
			app,
			"lit/notes/NewNote.md",
			"\n> [!info] Callout body",
			{ citekey: "NewNote", title: "New Title" }
		);

		expect(res).toBe(mockFile);
		expect(createdPath).toBe("lit/notes/NewNote.md");
		expect(createdContent).toBe("\n> [!info] Callout body");
		expect(app.fileManager.processFrontMatter).toHaveBeenCalledWith(mockFile, expect.any(Function));
		expect(fmApplied.citekey).toBe("NewNote");
		expect(fmApplied.title).toBe("New Title");
	});

	it("uses the create event when the vault index has not resolved a newly written file", async () => {
		const mockFile = makeMockFile("lit/notes/DelayedIndex.md");
		let onCreate: ((file: unknown) => void) | undefined;
		let fmApplied: Record<string, unknown> = {};

		const app = {
			workspace: { layoutReady: true, trigger: vi.fn() },
			vault: {
				getAbstractFileByPath: vi.fn(() => null),
				createFolder: vi.fn(),
				on: vi.fn((_event: string, callback: (file: unknown) => void) => {
					onCreate = callback;
					return {};
				}),
				offref: vi.fn(),
				create: vi.fn(async () => {
					onCreate?.(mockFile);
					return null;
				}),
			},
			fileManager: {
				processFrontMatter: vi.fn(async (_file: TFile, fn: (fm: any) => void) => {
					fn(fmApplied);
				}),
			},
		} as unknown as App;

		const file = await writeLitNote(
			app,
			"lit/notes/DelayedIndex.md",
			"Note body",
			{ citekey: "DelayedIndex" }
		);

		expect(file).toBe(mockFile);
		expect(app.fileManager.processFrontMatter).toHaveBeenCalledWith(mockFile, expect.any(Function));
		expect(fmApplied.citekey).toBe("DelayedIndex");
		expect(app.vault.offref).toHaveBeenCalledOnce();
	});

	it("modifies existing file in writeLitNote", async () => {
		const mockFile = makeMockFile("lit/notes/ExistingNote.md");
		let modifiedContent = "";

		const app = {
			workspace: { layoutReady: true, trigger: vi.fn() },
			vault: {
				getAbstractFileByPath: vi.fn((p) => {
					if (p === "lit/notes/ExistingNote.md") return mockFile;
					return null;
				}),
				createFolder: vi.fn(),
				modify: vi.fn(async (file: TFile, content: string) => {
					modifiedContent = content;
				}),
			},
			fileManager: {
				processFrontMatter: vi.fn(),
			},
		} as unknown as App;

		const res = await writeLitNote(
			app,
			"lit/notes/ExistingNote.md",
			"---\nkey: val\n---\n\n> [!info] Callout",
			undefined,
			mockFile
		);

		expect(res).toBe(mockFile);
		expect(modifiedContent).toContain("> [!info] Callout");
	});

	it("creates note from Zotero payload using writeNote", async () => {
		const item: ZoteroItemPayload = {
			title: "Sample Article",
			citekey: "Sample2024",
			itemkey: "ABC12345",
			date: "2024-01-01",
		};

		let createdPath = "";
		let createdContent = "";
		const mockFile = makeMockFile("lit/notes/Sample2024.md");
		let fmApplied: Record<string, unknown> = {};

		const app = {
			workspace: { layoutReady: true, trigger: vi.fn() },
			vault: {
				getAbstractFileByPath: vi.fn((p) => {
					if (p === "lit/notes/Sample2024.md" && createdPath) return mockFile;
					return null;
				}),
				createFolder: vi.fn(),
				create: vi.fn(async (targetPath: string, content: string) => {
					createdPath = targetPath;
					createdContent = content;
					return mockFile;
				}),
			},
			fileManager: {
				processFrontMatter: vi.fn(async (file: TFile, fn: (fm: any) => void) => {
					fn(fmApplied);
				}),
			},
		} as unknown as App;

		const file = await writeNote(app, { litNotesFolder: "lit/notes" }, item, null);
		expect(file).toBe(mockFile);
		expect(createdPath).toBe("lit/notes/Sample2024.md");
		// Blank line above callout in body
		expect(createdContent.startsWith("\n> [!info]-")).toBe(true);
		expect(fmApplied.citekey).toBe("Sample2024");
		expect(fmApplied.title).toBe("Sample Article");
		expect(fmApplied.tags).toEqual([]);
	});

	it("waits for the vault index before resolving attachment links when overwriting a note", async () => {
		const base = path.resolve("test-vault");
		const attachment = makeMockFile("attachments/paper.pdf");
		const note = makeMockFile("elsewhere/existing.md");
		let ready: (() => void) | undefined;
		let content = "";
		const workspace = {
			layoutReady: false,
			trigger: vi.fn(),
			onLayoutReady: vi.fn((callback: () => void) => { ready = callback; }),
		};
		const generateMarkdownLink = vi.fn(() => "[[attachments/paper.pdf|PDF]]");
		const app = {
			workspace,
			vault: {
				adapter: Object.assign(new FileSystemAdapter(), {
					getBasePath: () => base,
					stat: async () => ({ type: "file" }),
				}),
				getAbstractFileByPath: vi.fn((p: string) => workspace.layoutReady && p === attachment.path ? attachment : null),
				createFolder: vi.fn(),
				modify: vi.fn(async (_file: TFile, body: string) => { content = body; }),
			},
			fileManager: { generateMarkdownLink, processFrontMatter: vi.fn() },
		} as unknown as App;
		const writing = writeNote(app, { litNotesFolder: "lit" }, {
			title: "Paper",
			citekey: "paper",
			creators: [{ firstName: "Jane", lastName: "Doe", creatorType: "author" }],
			attachments: [{ path: path.join(base, "attachments", "paper.pdf") }],
		}, note);
		expect(app.vault.modify).not.toHaveBeenCalled();
		workspace.layoutReady = true;
		ready?.();
		await writing;
		expect(content).toContain("**[[attachments/paper.pdf|PDF]]**");
		expect(generateMarkdownLink).toHaveBeenCalledWith(attachment, note.path, "", "PDF");
	});

	it("pops up a warning Notice when unable to create authors file property", async () => {
		createdNotices.length = 0;
		const itemWithoutAuthors: ZoteroItemPayload = {
			title: "No Author Document",
			citekey: "NoAuthor2024",
			creators: [{ firstName: "Donald", lastName: "Knuth", creatorType: "editor" }],
		};

		const mockFile = makeMockFile("lit/notes/NoAuthor2024.md");
		const app = {
			workspace: { layoutReady: true, trigger: vi.fn() },
			vault: {
				getAbstractFileByPath: vi.fn(() => mockFile),
				createFolder: vi.fn(),
				modify: vi.fn(),
			},
			fileManager: {
				processFrontMatter: vi.fn(),
			},
		} as unknown as App;

		await writeNote(app, { litNotesFolder: "lit/notes" }, itemWithoutAuthors, mockFile);

		expect(createdNotices.length).toBeGreaterThan(0);
		expect(
			createdNotices.some((n) =>
				n.message.includes("Unable to create authors file property for note 'NoAuthor2024'")
			)
		).toBe(true);
	});

	it("does not pop up a warning Notice when authors file property is successfully created", async () => {
		createdNotices.length = 0;
		const itemWithAuthor: ZoteroItemPayload = {
			title: "Author Document",
			citekey: "WithAuthor2024",
			creators: [{ firstName: "Jane", lastName: "Doe", creatorType: "author" }],
		};

		const mockFile = makeMockFile("lit/notes/WithAuthor2024.md");
		const app = {
			workspace: { layoutReady: true, trigger: vi.fn() },
			vault: {
				getAbstractFileByPath: vi.fn(() => mockFile),
				createFolder: vi.fn(),
				modify: vi.fn(),
			},
			fileManager: {
				processFrontMatter: vi.fn(),
			},
		} as unknown as App;

		await writeNote(app, { litNotesFolder: "lit/notes" }, itemWithAuthor, mockFile);

		expect(
			createdNotices.some((n) => n.message.includes("Unable to create authors file property"))
		).toBe(false);
	});

	it.each([undefined, "blocks"] as const)("saves native sentence timings when creating a YouTube note, ignoring obsolete format %s", async (transcriptFormat) => {
		const ytItem: ZoteroItemPayload = {
			title: "YouTube Lecture",
			citekey: "ytLecture2024",
			url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
			creators: [{ firstName: "Richard", lastName: "Feynman", creatorType: "author" }],
		};

		let createdContent = "";
		let createdPath = "";
		const mockFile = makeMockFile("lit/notes/ytLecture2024.md");

		const { requestUrlMock } = await import("../__mocks__/obsidian");
		requestUrlMock.mockImplementation((opts: any) => {
			if (opts.url.includes("youtubei/v1/player")) {
				return Promise.resolve({
					status: 200,
					json: {
						playabilityStatus: { status: "OK" },
						captions: {
							playerCaptionsTracklistRenderer: {
								captionTracks: [
									{ languageCode: "en", baseUrl: "https://www.youtube.com/api/timedtext?v=test" },
								],
							},
						},
					},
					text: "",
				});
			}
			if (opts.url.includes("api/timedtext")) {
				return Promise.resolve({
					status: 200,
					text: JSON.stringify({ events: [
						{ tStartMs: 12050, dDurationMs: 10000, segs: [
							{ utf8: "Intro to Physics. " },
							{ utf8: "Now we begin.", tOffsetMs: 4500 },
						] },
					] }),
				});
			}
			return Promise.reject(new Error("Unknown URL"));
		});

		const app = {
			workspace: { layoutReady: true, trigger: vi.fn() },
			vault: {
				getAbstractFileByPath: vi.fn((p) => (p === "lit/notes/ytLecture2024.md" && createdPath ? mockFile : null)),
				createFolder: vi.fn(),
				create: vi.fn(async (targetPath: string, content: string) => {
					createdPath = targetPath;
					createdContent = content;
					return mockFile;
				}),
			},
			fileManager: {
				processFrontMatter: vi.fn(),
			},
		} as unknown as App;

		const settings = { litNotesFolder: "lit/notes", downloadYoutubeTranscripts: true, transcriptFormat };
		await writeNote(app, settings, ytItem, null);

		expect(createdContent).toContain("# Transcript");
		const transcript = prepareTranscript(parseStoredTranscript(createdContent));
		expect(transcript.lines.map(({ text, startSec, endSec }) => ({ text, startSec, endSec }))).toEqual([
			{ text: "Intro to Physics. Now we begin.", startSec: 12.05, endSec: 22.05 },
		]);
		expect(transcript.language).toBe("en");
		const timings = readInlineTimings(transcript)!;
		expect(timings?.words).toEqual([[12.05, null, null], null, null, [16.55, null, null], null, null]);
		expect(alignedSentenceRows(transcript, timings).map(({ startSec, timingUncertain }) => ({ startSec, timingUncertain })))
			.toEqual([{ startSec: 12.05, timingUncertain: false }, { startSec: 16.55, timingUncertain: false }]);
	});

	it("does not download YouTube transcript when downloadYoutubeTranscripts is false", async () => {
		const ytItem: ZoteroItemPayload = {
			title: "YouTube Lecture Disabled",
			citekey: "ytDisabled2024",
			url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
			creators: [{ firstName: "Richard", lastName: "Feynman", creatorType: "author" }],
		};

		let createdContent = "";
		let createdPath = "";
		const mockFile = makeMockFile("lit/notes/ytDisabled2024.md");

		const { requestUrlMock } = await import("../__mocks__/obsidian");
		requestUrlMock.mockClear();

		const app = {
			workspace: { layoutReady: true, trigger: vi.fn() },
			vault: {
				getAbstractFileByPath: vi.fn((p) => (p === "lit/notes/ytDisabled2024.md" && createdPath ? mockFile : null)),
				createFolder: vi.fn(),
				create: vi.fn(async (targetPath: string, content: string) => {
					createdPath = targetPath;
					createdContent = content;
					return mockFile;
				}),
			},
			fileManager: {
				processFrontMatter: vi.fn(),
			},
		} as unknown as App;

		await writeNote(app, { litNotesFolder: "lit/notes", downloadYoutubeTranscripts: false }, ytItem, null);

		expect(requestUrlMock).not.toHaveBeenCalled();
		expect(createdContent).not.toContain("# Transcript");
	});

	it("shows warning Notice and still creates note if YouTube transcript download fails", async () => {
		createdNotices.length = 0;
		const ytItem: ZoteroItemPayload = {
			title: "YouTube Lecture Error",
			citekey: "ytError2024",
			url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
			creators: [{ firstName: "Richard", lastName: "Feynman", creatorType: "author" }],
		};

		let createdContent = "";
		let createdPath = "";
		const mockFile = makeMockFile("lit/notes/ytError2024.md");

		const { requestUrlMock } = await import("../__mocks__/obsidian");
		requestUrlMock.mockRejectedValueOnce(new Error("Network timeout"));

		const app = {
			workspace: { layoutReady: true, trigger: vi.fn() },
			vault: {
				getAbstractFileByPath: vi.fn((p) => (p === "lit/notes/ytError2024.md" && createdPath ? mockFile : null)),
				createFolder: vi.fn(),
				create: vi.fn(async (targetPath: string, content: string) => {
					createdPath = targetPath;
					createdContent = content;
					return mockFile;
				}),
			},
			fileManager: {
				processFrontMatter: vi.fn(),
			},
		} as unknown as App;

		await writeNote(app, { litNotesFolder: "lit/notes", downloadYoutubeTranscripts: true }, ytItem, null);

		expect(createdContent).not.toContain("# Transcript");
		expect(
			createdNotices.some((n) => n.message.includes("Could not download YouTube transcript"))
		).toBe(true);
	});
});
