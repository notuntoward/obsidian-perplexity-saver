# Agent Instructions for this Obsidian plugin template

For staged Zotero–Obsidian consistency work, use the canonical
`doc/CONSISTENCY-PLAN.md` in the `zotero-obsidian-companion` checkout; update
its state and decisions as the work progresses.

## Task scope and validation

Cache exact instructions per checkout/task; read guides only for changed areas.
Restore only missing/changed sections after compaction.
- Docs/instructions-only: text/link/format checks, not application tests/builds,
  browsers, installs or consumer sweeps. This qualifies completion gates below.
- Publication-only: reuse green checks/artifacts for unchanged code, dependencies,
  build inputs AND linked commons; validate unchecked pending source once.
- Source changes: targeted iteration tests, required final checks once; reuse
  composite steps and verify their bundle rather than rebundling.
- Userscript-only changes (including related tests): Tampermonkey loads
  `browser-userscript/*.user.js` directly, independently of the Obsidian bundle.
  Run focused userscript tests and syntax checks; do not build or verify `main.js`.
  The full unit suite is required only when plugin source, shared parser behavior,
  or build inputs also change. Update README only when installation instructions
  or user-visible behavior need clarification, not merely for diagnostic logging.
Keep fresh Git branch/identity/message/hook checks and final remote-tip verification.

### Safe Perplexity userscript debugging

Reduce user round trips by grouping independent setup checks into one compact
initial checklist: Tampermonkey's global enable switch, the individual exporter's
switch and version, Chrome's userscript and site-access permissions, and a page
reload. Inspect all supplied screenshots before asking for more evidence.
In follow-ups, mark checked items with `[x]` and state their observed result;
leave unknown items as `[ ]`. Do not equate a completed check with a passing
result or repeat confirmed checks unless relevant state changes.
If setup checks pass, request only the next smallest discriminating diagnostic,
such as the button-existence result and the exporter's own startup/error output
with Console's **Info** level enabled, not another full console dump.

For a missing floating export button, check Tampermonkey's toolbar popup before
changing code or escalating to browser automation. Its top-level **Enabled**
row is a separate global switch: a **red X with greyed-out text means disabled**
even when the dashboard's individual script switch and Chrome's **Allow User
Scripts** permission are on. Click that top-level row to obtain a green
checkmark, reload the dialog, and verify that the button appears.

Do not infer failed initialization from a missing startup log unless Console's
**Info** level is enabled. Report-only CSP warnings and blocked analytics
requests do not establish an exporter failure; inspect the exporter's own
startup/error output and whether `pplx-obsidian-export-btn` exists.

Do not launch a personal Chrome profile or import cookies, storage state,
captures, or browser sessions. Start with the userscript, existing tests, and
source inspection. For a live DOM/React question, use
`scripts/perplexity-debug.mjs` with a fresh anonymous Playwright Chromium
context. It must keep private output in browser memory and block POST requests,
authentication navigation, popups, downloads, WebSockets, and service workers.
Do not switch the harness into persistent-profile or authenticated mode.

Read the shared `perplexity-debugging` skill at
`~/.agents/skills/perplexity-debugging/SKILL.md` when it is installed. If it is
missing, treat live browser escalation as blocked rather than copying an old
profile or requesting repeated console paste.

## Plugin boundaries

Video playback, transcript UI/protection/folding and video workspaces belong to
`obsidian-watchword`, not this plugin. Saver keeps Zotero note creation and optional
caption downloads. Shared note formats and optional workspace-event handoffs live
in `commons/youtube`; never import Watchword source into Saver.

## Shared library: commons

Use commons for workspace/window/tab/focus, per-window timers/clipboard, modal,
search, geometry, page-color and line-flash helpers; never duplicate its
undocumented Obsidian adapters in plugin code. For an owned-area change, consult
the installed module exports and relevant commons guide sections. Change commons
with a regression test if needed, never a local copy. Docs/publication-only work
does not require opening the library or rebuilding its consumers.
Local adoption uses file:../obsidian-commons; obey the library's existing
commons-adoption branch and explicit-ref/tag-disabled publication rules.

## Build verification rule

For changed Obsidian plugin source/build inputs, use the package's fast bundler only during an
actual runtime iteration. At completion, run its production build and required
unit tests once; skip steps already included in the composite build. Record the
build start and verify root main.js is newer and contains a unique changed
literal via the repository verifier or a line-length-safe Node check, not grep
for minified names. Reuse unchanged evidence for docs/publication-only follow-ups.
Never search for a vault, change its link or build/copy from another checkout.

## Native Obsidian APIs

Prefer fileManager.processFrontMatter, metadataCache.getFileCache (remove
frontmatter.position before copying), vault.cachedRead/process, native createEl
and SuggestModal/FuzzySuggestModal over custom YAML/I/O/DOM/pickers. Use the
installed obsidian.d.ts for new/uncertain API signatures, not a full rescan for
already verified calls. Keep esbuild/sample-plugin structure, theme variables and
unload cleanup. Bootstrap official scaffolding/types only in a confirmed blank repo.

## 4. Userscript Maintenance & Anti-Pattern Warnings

When modifying the Tampermonkey script (`browser-userscript/perplexity-obsidian-exporter-direct.user.js`), be extremely careful when performing deep object traversal across React Hook states or global properties.

> **CRITICAL BROWSER HANG WARNING:**
> React component state (particularly `useRef` hooks) frequently contains raw DOM Elements (e.g. `HTMLDivElement`) or references to the global `window` object. 
> 
> Because DOM nodes are massively interconnected via properties like `parentNode`, `nextSibling`, `children`, and `ownerDocument` (which leads back to `window`), any recursive object traversal logic (like `deepSearch`) MUST explicitly exclude DOM nodes and `window`. 
> 
> If you fail to exclude `Node`, `Element`, and `window` during a recursive search, the script will attempt to search the *entire browser environment*, completely locking up the main thread and hanging the browser tab. 
> 
> **Never remove the DOM/window guards from the `deepSearch` function.**

---

## Zotero–Obsidian bridge

The server is `src/litNote/litNoteServer.ts` at `127.0.0.1:27124`. Before
changing its protocol, reconciliation, note I/O, or focus/tab behavior, read
[the bridge guide](docs/LIT-NOTE-BRIDGE.md). Wire-contract changes also require
reading the Companion's `doc/PROTOCOL.md`, updating both plugins and both test
suites, and preserving the 120-second request timeout and Obsidian-owned
overwrite/missing-note decisions.

<!-- BEGIN SUITE IMPACT -->

## Suite impact

### Evidence-first testing and debugging

A passing fixture does not prove the user's app is fixed. Verify the loaded
artifact and actual output separately from the on-disk build. On the first
real/test disagreement, stop speculative fixes: choose one bounded read-only
probe of the failing operation, compare relevant environment/timing/geometry,
then make the observed condition a focused regression. Verify its expected
pre-fix failure and assert the required persisted/visual/integration result,
not just a marker, status message or the existence of output. Preparation
errors and skipped visual checks are not successful capture or acceptance.

Iterate with targeted checks and fast bundling; run required final gates once
for the last affected inputs. When tests cannot prove the real outcome, request
one bounded user re-check and inspect its new result read-only before declaring
success. Correlate/redact bounded diagnostics and export them before reload
clears an in-memory buffer; remove them or obtain permission to retain them.

Use an existing isolated app harness with temporary user data and synthetic
fixtures when needed. Verify its runtime/artifact, record test-only flags and
skips, and clean up only owned processes/temp paths. Never automate regressions
in a real vault/profile or import private sessions. This does not require new
harnesses, installs or app tests for documentation-only work. The worked
Obsidian procedure is in the commons guide noted below; global personal rules
apply the same evidence-first workflow to non-Obsidian projects.

See `docs/testing.md` in the obsidian-commons checkout
when investigating a real/test mismatch; do not preload unrelated guides.

### Link format stewardship

For new or changed link/embed formats, add representative executable examples
to `src/links/formats.json` in commons and use `commons/links` for shared syntax
and path rewriting. Follow `docs/LINK-FORMATS.md` there; review remains necessary
for formats and parsers outside the documented automated guard.

Before and after source or contract changes, run
`node ../obsidian-commons/scripts/inventory.mjs impact`. Read only the listed required contract peers and
same-surface symmetry candidates; do not scan every sibling repository. Run
their configured checks only when the report or changed contract requires them.

Run `node ../obsidian-commons/scripts/inventory.mjs release-check` before source release. The report
distinguishes a valid bundled runtime artifact from reproducible source
dependencies. If the project declares a shared-package link, pin an immutable
tag/commit before release and pass the check again.

Run `node ../obsidian-commons/scripts/inventory.mjs community-review <project|all>` for the Obsidian
community-rule lint gate. This command runs only each selected repository's
local `npm run lint:community-review`; a consumer check/build must never start a
suite traversal. Standalone browser userscripts are outside the Obsidian
runtime profile and remain under the repository's normal lint rules.

For manual repository maintenance, run `node ../obsidian-commons/scripts/inventory.mjs bot-prs
<project...>` and `node ../obsidian-commons/scripts/inventory.mjs maintain <project...>`. They default to
dry-run; add `--apply` only to approve/update eligible bot PRs and synchronized
rule dependencies. `maintain` implicitly adds commons for any Obsidian review
target; positional `all` selects the entire inventory.
<!-- END SUITE IMPACT -->
