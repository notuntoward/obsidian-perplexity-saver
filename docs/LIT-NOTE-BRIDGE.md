# Zotero ↔ Obsidian lit-note bridge (do not break this contract)

The `Zotero Obsidian Companion` Zotero plugin talks to this plugin's local HTTP
server in `src/litNote/litNoteServer.ts` (`127.0.0.1:27124`).

## Protocol (`POST /lit-note`)

- `{ action: "create", data: ZoteroItemPayload[] }` — create notes. If any
  already exist, prompt once in an Obsidian modal (Overwrite / Open existing /
  Skip / Cancel) before writing.
- `{ action: "open", data: ZoteroItemPayload[] }` — open notes. If any are
  missing, prompt once (Create / Skip / Cancel). Payloads are included so a
  missing note can be created from the Zotero data.
- Legacy `{ action: "open", citekey }` still opens a single existing note and
  never creates.
- `{ action: "open-note-path", notePath, itemkey }` opens an existing reported
  literature note without changing it, after rechecking its path and item key.
- `{ action: "sync", data: ZoteroItemPayload[] }` reconciles keys and managed
  attachments; `{ action: "update", data: ZoteroItemPayload[] }` previews and
  refreshes Zotero-owned metadata as well.
- `{ action: "apply-sync" | "validate-zotero-key", token, data: [ZoteroItemPayload] }`
  revalidates an approved, single-use plan against the current item and note.
- The companion journals each requested review before executing it. On an
  unknown outcome it posts `{ action: "review-uncertain", itemkey, libraryURI }`;
  optional `operation` and `title` identify the attempted update and item.
  Attachment-move reports can include the current `attachments`, an
  `attachmentCheckError`, and journaled `attachmentPaths` (source and planned
  destination). Older journal entries may lack those paths; do not infer them.
  At startup the companion can instead send `{ action: "review-recover", data:
  [ZoteroItemPayload] }` to check the current item and note without writing.
  Matching state resolves the interruption; real differences become ordinary
  reviews. The companion removes the journal only after a successful recovery
  response and rechecks the item during the initial scan.
  Saver blocks further automatic work for unresolved interruptions until the
  user acknowledges the review. The review-requests endpoint then exposes
  `acknowledgedUncertain`; the companion clears its journal and posts
  `review-uncertain-acknowledged` before that identity can be requested again.
- The companion brackets its initial review scan with
  `{ action: "initial-review-scan-start", scanId }` and
  `{ action: "initial-review-scan-end", scanId, status: "complete" | "error", error? }`.
  Start is idempotent by `scanId`; retry an error with the same ID. Saver hides
  the initial review count until a complete end is acknowledged. An error keeps
  the count hidden and exposes retry/error state. The companion must not end a
  scan as complete until all uncertain-journal reports and candidate submissions
  have succeeded; a failed or unavailable Obsidian request must not be treated as
  acknowledged. Once complete, do not start another scan or add new reviews in
  the same session; surface new interrupted operations as errors, not hidden work.
  A paused automatic scan starts with `preserveExisting: true` and ends with
  `status: "paused"` after interrupted-operation recovery; manual scans still
  run while paused. Its `recoveryOnly` state persists across retries, does not
  show an empty status entry, and does not block a requested manual scan.
  A recovered automatic attachment plan returns
  `automaticRecoveryPending: true` so the companion retains its journal until
  the plan is durably handed off.
- `{ action: "fill-missing-library-uris", notes: [{ notePath, itemkey, libraryURI }] }` fills missing identities only after the companion checks unique Zotero matches and the server rechecks the note and uniqueness. New and existing URIs go after `zotero_tags`, or `zotero_item_key` when tags are absent.
- `GET /lit-note-indicator-identities` returns a complete cached/fallback-read identity snapshot and a count of notes without item keys for Zotero's indicator.
- `{ action: "cleanup-obs-lit-note-tag" }` removes only the normalized old `obslitnote` value from note `zotero_tags`, returning counts and per-file errors.
- `GET /lit-note-identities` returns indexed item keys, Obsidian note paths,
  library identities, and citation keys for reconciliation.
- Automatic sync (`automaticAttachments: true`) follows Zotero's current citekey
  for a uniquely associated library/item: update the note citekey, filename,
  and managed attachment links without key-choice, rename, or marker-adoption
  reviews. Personal content and metadata remain unchanged. Preparation is
  read-only; the one-use plan and interrupted recovery revalidate before writing.
  Occupied note destinations and changed or ambiguous identities still block updates.
  In-session rescans preserve unrelated reviews and skip resending unchanged inputs.
  A successfully applied automatic plan removes only its now-resolved review;
  interrupted operations and unrelated pending reviews remain protected.
- Manual citation-key choices require `citationKeyCheck` for the Obsidian key,
  including matching Zotero items in accessible libraries. The check is included
  in the plan snapshot and rechecked immediately before changing Zotero.
- Payloads include the library name and attachment item keys. The companion's
  key-choice workflow and its retained Zotero baseline can supply the previous
  citekey and attachment path changes verified by the same attachment item key
  in `zoteroChanges`. A baseline cannot recover an old path it never observed.
  Saver repairs indexed note links and properties and Canvas file/text nodes for
  verified moves, retaining fragments, display text, and embeds. A completed
  no-change replay returns `attachmentRenameLinksChecked: true` so the companion
  can acknowledge the history; ordinary skipped or failed operations cannot.
  A missing old header attachment without verified path history blocks automatic
  key reconciliation instead of guessing. Existing unrelated files are preserved.
  Automatic key changes never delete files. Opening or creating a note matches
  its Zotero item identity before its citation-key filename; duplicate identities
  and conflicting filename identities are reported rather than silently chosen.
  If a literature note is not indexed, identity-based opening and creation
  report the problem instead of guessing. A create decision rechecks that
  association before writing.
- Zotero item add, modify, delete, trash, and restore notifications trigger a
  debounced companion rescan, including direct citation-key and attachment
  changes. Note links do not store attachment history; unmatched links require
  review and are not paired automatically by filename or extension.
- When a note and Zotero already link to the same verified, non-empty file,
  extra Obsidian attachment links to missing or zero-byte targets are removed
  automatically. Files and links to non-empty targets are preserved; targets
  are checked again before applying the cleanup. Short filenames and page links
  are resolved through Obsidian to their actual vault paths before checking
  existence and size; a missing vault-root namesake is not a missing attachment.
- When Zotero explicitly reports an empty attachment list, preserve existing
  note links to verified non-empty vault files without flagging them as Zotero
  differences. An omitted list, missing target, or empty file is not proof of
  that condition and remains subject to review.
- Duplicate-file sharing checks ignore missing indexed link targets, but still
  require the duplicate, survivor, and Zotero attachment paths to exist and
  stop on permission errors or actual shared references.
- Ordinary item reconciliation locates notes once through the shared literature-note
  finder and Obsidian's metadata cache; cross-library fallback runs only when needed.
  Repeated attachment references reuse size/existence checks within that operation.
  Sharing checks traverse cached references and link indexes once for all duplicate
  candidates, including filesystem aliases. Attachment rename planning reads
  Markdown content only for notes with matching indexed references; Canvas files
  still require a scan. File comparisons reuse initial stats,
  but still compare bytes and verify files after reading. Caches do not survive the
  operation; cleanup targets are checked afresh before writes.
- A prepared plan with `needsAttachmentCheck` requires the companion to enumerate
  paths for all file attachments in accessible Zotero libraries, including
  trashed items, and send them as `zoteroAttachmentPaths` on `apply-sync`.
  Unavailable paths or library enumeration errors stop duplicate-file cleanup.

Response: `{ success, results: [{ citekey, status, error? }] }` where `status`
is `created | overwritten | opened | updated | skipped | missing | error`, or
`prepared | set-zotero-key` for a pending reconciliation. Pending results are
not success: the companion rechecks the item and validates the one-use token,
then verifies a saved Zotero key and refreshes attachment paths before applying.
The Zotero side refreshes a non-tag indicator and reports errors from `results`; it no longer shows its own
overwrite dialog.

## Invariants

- The decision prompt MUST stay in Obsidian (`src/litNote/decisionModal.ts`),
  raised via `raiseWindow(...)` / `raiseAndFocus(...)` first, so it is never hidden behind
  Obsidian or another window and looks the same in every case.
- Never return a non-200 for an application-level outcome (`exists`, `missing`,
  `skipped`). Only malformed requests (400) and bad routes (404) use other
  codes. This avoids the Zotero client mistaking a normal outcome for a crash.
- Process a batch with one modal per request, not one modal per note.
- `askNoteDecision` serializes prompts; keep that so overlapping requests can't
  stack modals.
- Opening the note from an attachment-review prompt opens it in a separate
  Obsidian window and leaves the pending review open in the original window.
- The Zotero client allows up to 120s for these requests because the user may be
  answering the modal. Do not make the server reject slow decisions.
- Do existence checks and writes only after `ensureWorkspaceReady(app)`. During
  a cold start the vault index is unreliable, so an existing note can look new,
  and `vault.create()`/`modify()` can resolve before the index updates.
  `writeNote()` re-resolves the file by path and `openFile()` rejects a null
  file, so a timing race surfaces as a clear error instead of a null `.path`
  TypeError.

## Window Focus and Tab State Invariants (CRITICAL: Do Not Regress)

### 1. Window Focusing Across OS Boundaries (moved to `commons/os` `raiseWindow`)
When requests arrive from Zotero via HTTP, Obsidian is in the background and might be minimized or obscured behind maximized windows (such as IDEs or browsers). Native DOM `window.focus()` is blocked by Chromium's anti-focus-stealing policy.

The OS-level window raising and Windows Foreground Lock bypass logic is now owned and tested by `commons/os` (`raiseWindow`) and `commons/workspace` (`focusLeafAndWindow({ raiseWindow })`). It uses Electron's `@electron/remote` main-process `BrowserWindow.focus()` to restore minimized windows, raise the window hosting the target leaf, and bypass the Windows foreground lock across all operating systems without python shell-outs or external script dependencies.

### 2. Note Overwrite and Missing Note Tab Lifecycle
- **Create collisions (`handleCreateBatch`)**: If a note already exists in the vault, before showing the overwrite decision modal, focus the existing note's tab (or open a tab for it if not open) via `openFile(..., { modifyText: false })`. The modal must open directly over the existing note so the user can see what already exists before deciding.
- **Open non-existent notes (`handleOpenBatch`)**: If an open request targets a missing note that can be created from Zotero, create a new blank tab (`app.workspace.getLeaf("tab")`), activate it, and raise the prompt over it.
  - If the user chooses "Create": write the note and populate it inside that blank tab.
  - If the user chooses "Skip", "Cancel", or dismisses the dialog: detach the blank tab (`blankLeaf.detach()`) AND call `restorePreviousLeaf()` to restore the user's previously active tab and editor focus so the user never loses their place.

## Tests

- `tests/litNote/litNoteServer.test.ts` mocks `decisionModal` and drives each
  branch. Add a case for any new status or path.
- `tests/litNote/decisionModal.test.ts` drives the mock `Modal` exported by
  `tests/__mocks__/obsidian.ts` (which exposes `createdModals`). Extend that
  mock rather than re-implementing DOM stubs.
- Run `npm run test:run` before declaring a plugin change done; for userscript-only
  changes, follow the focused validation exception under Task scope and validation.

## Literature Note Format History (Read Before Touching Note I/O)

**Current format**: All vault literature notes use YAML frontmatter for all
metadata (`citekey`, `title`, `authors`, `publication_date`, etc.). There are
no Dataview callout-body fields (`> **Author**:: ...`) in any live note.

**Old format (dead)**: Notes previously stored metadata as Dataview inline
fields inside an `> [!info]` callout block. This format is obsolete. Do not
write code that produces it, and do not assume vault notes contain it.

The one-time migration tool (`dataviewConverter.ts`, `calloutFieldParser.ts`),
its migration-only property helpers, tests and old-format fixtures have been
deleted. Recover them from Git history only if another migration is needed.
