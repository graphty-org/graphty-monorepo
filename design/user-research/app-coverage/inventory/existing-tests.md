# Existing real-browser tests of the graphty app: feature -> test map

Area: existing-tests. Base: origin/master (2026-11-28), with the four experiments on
(cosmograph, file-styles, source-steps, source-references) and the open feature pull requests
listed in tmp/app-coverage/in-development.md treated as merged.

All paths are relative to the repository root unless they start with `/`. "RE" below means a
real-element vitest test (`graphty/src/**/*.real-element.test.tsx`): it mounts the app's React tree
with the real, unmocked graphty-element in headless Chromium (vitest browser mode, Playwright
provider) and drives it with real clicks, keys, drags and file choices. "Story" means a Storybook
play function run as a test by the `storybook` vitest project (also real input). "Dry run" means a
route in `graphty/acceptance/routes.mjs` walked on the BUILT app from the start page.

Counts: 33 dry-run routes (32 feature routes + the reload sweep), 3 canvas scenarios, the selection
workspace UAT (a pairwise matrix of node rows and edge rows plus 44 named scenarios), 1 smoke check,
303 real-element test files (about 2,000 tests), 30 story files with 149 play functions, 1 load-time
benchmark. There is NO `playwright.config.*` anywhere in `graphty/`; every Playwright use goes
through hand-written node scripts (graphty/acceptance) or vitest's Playwright provider.

The full list of real-element test titles, one file per heading, is in
tmp/app-coverage/inventory/work/real-element-its.txt (2,278 lines); the per-file list with test
counts is tmp/app-coverage/inventory/work/real-element-list.txt.

---

## Part 1. The test harnesses a new Playwright UAT should reuse

### H1. The dry run (graphty/acceptance/run.mjs, routes.mjs, readers.mjs)

- What it is: each route starts on the start page of a BUILT app (`graphty/dist`), makes only real
  clicks, keystrokes and file-chooser picks, then reads the outcome through graphty-element's public
  API in the page (`session.styles.explain()`, `session.data.nodes()`) or the accessibility tree.
- How the app is served: `serve()` in graphty/acceptance/run.mjs:266-280 -- a node `http` server on
  127.0.0.1 port 0 serving the dist folder, every non-file path answered with `index.html`.
- How experiments are switched on: `--features a,b` (run.mjs:93,107-108). `serve()` answers a plain
  `/` with `302 /?features=<list>` (run.mjs:269-270), exactly as a reader who types the address
  would. `?features=all` switches every declared experiment on. Output goes to
  `tmp/dry-run-<features>/` so two runs can be diffed with `compare-reports.mjs`.
- The browser: `launch()` run.mjs:292-333 -- `chromium.launchPersistentContext` on a fresh profile,
  headless, GPU flags (`--enable-unsafe-webgpu --enable-features=Vulkan --use-angle=vulkan
--disable-vulkan-surface`), `LD_LIBRARY_PATH` pointing at the extracted libEGL in the main
  checkout's `tmp/egl/`, viewport 1440 x 900, `acceptDownloads: true`. It refuses to run unless
  WebGL reports an NVIDIA renderer (run.mjs:312-330). GPU slot via `tools/test-slots.mjs --gpu`,
  browser slots via `design/ui/studio/tool/with-browser.sh` (4 shared).
- The user's hands `u` (run.mjs:383-400): `u.page`, `u.click(name|locator)`, `u.button(name)`
  (exact accessible name), `u.upload(control, file)` (waits for the `filechooser` event, then
  `setFiles`), `u.file(name)` (fixtures in `design/ui/studio/tool/files/`: volunteers.graphml,
  sources.graphml, yeast-galactose.graphml, neighbors.csv, lesmis-poster.graphty.json,
  volunteers-thanks.graphty.json and 18 more), `u.type(text)`, `u.key(chord)`.
- Shared walk steps (routes.mjs:34-232): `opened` (waits for the "Everything, N nodes" tree item),
  `openSample`, `openFile`, `graphValues`, `newLayer`, `openWhich`, `addCondition`, `yesOrNo`,
  `fill`, `match`, `everything`, `byAttribute`, `analyze`, `edgeCondition`, `line`,
  `everythingColor`. Each locates controls by role and accessible name.
- Readers `g` (graphty/acceptance/readers.mjs): `counts()`, `nodeLook(channel)`,
  `edgeLook(channel)`, `nodes()`, `edges()`, `layers()`, `selection()`, `recorded()`, `page`.
  Checks are retried after every animation frame (`eventually`, run.mjs:339-350), never on a clock.
- Shared check helpers (routes.mjs:234-345): `onlyTheseColored`, `onlyTheseEdges`,
  `oneClusterRed`, `followsNumber`, `colorPerValue`, `sizeIs`; constants
  `STARTING_NODE_COLOR = "#6366F1"`, `STARTING_EDGE_COLOR = "#A9A9A9"` (PR 1677 adds
  `STARTING_EDGE_WIDTH = 4.5` and changes the edge-width default the checks expect).
- After every route: `reloadKeepsScreen` (graphty/acceptance/reload-check.mjs) waits for autosave,
  empties session storage and `window.name`, reloads and compares the screen fingerprint
  (graphty/acceptance/screen-fingerprint.mjs). `reloadLoses: [{what, issue}]` excuses a known loss
  only while its issue is open.
- Guard: `tools/dry-run-check-guard.mjs` (CI Checks job, `pnpm run check:dry-run-checks`) refuses a
  branch that changes an existing check, or a walk that calls `evaluate`, `goto`, `route` etc.
- Runner wrapper: `tools/acceptance.mjs run [--all|--base <ref>]` builds, selects routes by the
  build's source maps, writes `tmp/acceptance/runs/<time>-<commit>/`.
- Limits: NVIDIA GPU only (fails loudly otherwise), Chromium only, desktop viewport only, outcome is
  the resolved style (not pixels).

### H2. Pointing at the canvas (graphty/acceptance/canvas-uat.mjs)

- Same served build and GPU browser as H1 (its own copy of `serve` and the GPU args,
  canvas-uat.mjs:34-56), `--features`, `--only`, `--report`.
- Reads graphty-element's `nodeScreenPosition`, `elementAt`, `session.selection` in the page while
  it moves the real mouse. Steps: `openSample` (canvas-uat.mjs:66-68), `applyLayout` (opens the
  toolbar's Layout, picks from the "Layouts" listbox, optional "Transition" select, Apply;
  canvas-uat.mjs:223-237), `stableFrame`, `nodeOnPage`, `selectionAfter`, `pointableEdge`.
- Scenarios: c01 point at nodes and an edge; c02 edges follow an animating layout (Circle, Glide);
  c03 edges follow a running ForceAtlas2 (canvas-uat.mjs:277-336).

### H3. Selection workspace UAT (graphty/acceptance/selection-workspace-uat.mjs)

- Runs against `--url <served app>` or `--dist <dir>` (serves it itself), in Chromium AND
  Playwright WebKit (`--browser chromium|webkit|all`), `--workers 3`, `--features`, `--report`,
  `--list`. No GPU requirement (software rendering is fine). CI runs it per pull request that
  affects the app, one job per browser (.github/workflows/ci.yml:2713-2786, report-only).
- Opens the app by URL: `Visit.open()` (selection-workspace-uat.mjs:89-101) merges `--features`
  into `?features=` and adds `timeline` (a graduated id, accepted and inert) for the Paper
  citations sample, then clicks "Open the <sample> sample".
- Computes the expected selection itself from the graph and run results (union for Add,
  intersection for Keep, difference for Except) and compares with the title bar count, cards,
  table, drawing and saved layer or filter.
- Matrix factors (selection-workspace-uat.mjs:964-987): card kinds (data text, Betweenness,
  PageRank, Degree, Louvain, Leiden, Shortest path, within 2 hops, connected to, is in; edge kinds
  shared_chapters, Edge betweenness, edges touching, edges within), entry (style layer nodes/edges,
  Data filter nodes/edges), dataset (Les Miserables, karate), start (No nodes / All nodes), shape
  (1-3 cards, 2-3 steps, narrowed), verbs (Add, Keep, Except), edits (rename, long title, collapse,
  drag, delete+add, flip start, Styled preview), leaving (Done, Cancel, Escape).

### H4. Smoke check (graphty/acceptance/smoke.mjs)

- Serves the build with Vite's `preview()` on port 0, plain `chromium.launch()` (software renderer
  is fine), routes `site.json` and `/data/graph-samples/v1/*` to graph-samples' own build so no
  network is used, fails on any page error, console error, crash, off-origin request or HTTP >= 400.
- Steps: load landing page, landing graph drawn (`isGraphDrawn`), open Les Miserables, sample drawn.
- CI: the Lint job on every app build (.github/workflows/ci.yml:1244-1265).
- This is the closest thing to a portable Playwright UAT harness: no GPU, Vite preview, offline data.

### H5. Reload sweep (graphty/acceptance/reload-sweep.mjs)

- A dry-run route that clicks every enabled control by role (button, tab, treeitem, menuitem,
  option, switch), two clicks deep, reloading after each, skipping names that open, close, delete,
  save, export, undo, reset or clear (reload-sweep.mjs:16-21).

### H6. Real-element vitest projects (graphty/vitest.config.ts)

- Projects: `browser` (mocked element), `real-element`, `large-graph`, `storybook`, plus
  `<name>-features-on` twins when `GRAPHTY_FEATURES_ON=1` (tools/features-on.mjs:59-71).
- Browser: headless Chromium via `@vitest/browser-playwright`, clipboard permissions granted.
- Custom browser commands a UAT can copy (vitest.config.ts): `chooseNextFile`, `chooseNextFiles`
  (files or a whole folder), `lastFileChooser` (its `accept` and `multiple`), `grantClipboard`,
  `failRequests(fragment)` (404 a code chunk), `watchOffOriginRequests` /
  `takeOffOriginRequests`, map-tile commands (vitest.map-tiles.mjs, local tile fixture).
- Stand-ins: `testStandIns()` replaces `src/elementLoader.ts` (real-element tests import the element
  themselves) and preloads the project frame; `noSiteFile()` answers `site.json` 404.
- Feature flags in tests: `src/test/setup-features-on.ts` calls `markFeaturesOn()`,
  `setDefaultFeatures(["all"])` and `loadSiteConfig("data:...{features:["all"]}")` before each
  test; per-test helpers `withFeatures(ids)`, `withoutFeatures(ids)`, `markFeaturesOn()`,
  `withPostHogSite()` (src/test/features.ts:19-63), `siteFeatures()` (src/test/siteFeatures.ts:8).
- Input helpers (src/test/real-pointer.ts): `dragTo`, `hoverOver`, `wheelOver`, `swipeOver`,
  `dragAcross`, `swipeAcross`, `touchHold`, `tap`, `pinchOver`, `pinchFrom`, `onTouchScreen`,
  `inBrowserZone`, `touchDragCanceled`, `dragFileOver`, `dropFileOn`.
- Other helpers: `openSampleFromStart`, `openBy` (src/test/open.tsx:25,56), `reload`,
  `openAutosaved`, `screenNow`, `forgetAutosave` (src/test/reload.tsx), `pickSample`
  (src/test/samples-dialog.ts), `sampleTile`, `watchDownloads` (src/test/downloads.ts),
  `modeTo2d`, `selectWithTwin`, `emptyPoint`, `openColumnMenu`, `columnVerb`, `tooltipOf`.
- Limits: not the built app (Vite dev transform of source), no route walks from a cold start page
  unless the test does it, one file at a time.

### H7. Storybook play functions (graphty/.storybook/vitest.setup.ts)

- `storybook/test`'s `userEvent` is replaced with real Playwright input
  (`vitest.real-user-event.mjs`), viewport 1200 x 900. Plays drive fixture sessions; they are the
  screenshot sources for visual review, and much weaker as feature proof than RE tests.

### H8. Load-time benchmark (graphty/bench/load-time.bench.test.ts)

- vitest `bench` project in Node driving Chromium through Playwright against the built app
  (issue #8018). A measurement, not a check.

### Recommendation for the new Playwright UAT

Reuse H4's serving (Vite `preview` of `graphty/dist`, offline `site.json` and sample routes) and
H1's `?features=all` redirect, H1's hands/readers split (walk by role and name, read outcomes through
`session.styles.explain()` and `session.data`), H1's fixtures folder, H6's file-chooser and clipboard
commands ported to `page.on("filechooser")` and `context.grantPermissions`, and H6's pointer
helpers. Add a real `playwright.config.ts` (none exists) with Chromium and WebKit projects, since only
H3 covers WebKit today.

---

## Part 2. Feature -> existing real-browser tests

Format per feature: id -- what a user can do. UI: how to reach it. Avail: master / flag:<id> /
pr:<n>. Code: evidence. Limits. Tests: dry-run route ids, canvas scenarios, selection UAT,
RE files (directory-relative to graphty/src/workspace unless noted), stories.

### A. Start page and opening graphs

START-01 -- See a live demo graph on the start page and play with it (hover fades the rest, click
shows a node card with connections and community, Key players and Shortest path toggles,
Communities on/off, pause turning).
UI: start page hero. Avail: master. Code: start/HeroGraph.tsx, start/heroLook.ts, start/heroTurns.ts.
Tests: RE start/**tests**/StartPage.real-element.test.tsx (10), HeroArrival.real-element.test.tsx (2);
smoke.mjs ("draw the landing page's graph").

START-02 -- Open a built-in sample dataset.
UI: Samples -> card "Open the <name> sample: <title>"; or the sample tiles on the start page.
Avail: master. Code: start/commands.ts:55 (`data.samples`), start/SamplesDialog.tsx, start/samples.ts.
Limits: datasets download from graphty.app; large ones say their size first.
Tests: dry run t37a, t37b, t39a/b, t40a, t44a, t45b, t46a/b, t47a/b, t49a/b; canvas c01-c03;
selection UAT (every row); smoke.mjs; RE start/StartScreen (2), StartPageFrame (10, every dataset,
timed campus sample, large-dataset notice), CatalogSamples (1), ProgramSamples (1),
OpenAgainAndAddAgain (5), Opened (2); **tests**/LiveAnnouncements (library search count).

START-03 -- Generate a graph from a generator with parameters.
UI: start page "Generate a graph", or Data place Sources + > Generator... Avail: master.
Code: start/commands.ts:64 (`data.generate`). Tests: RE start/StartPageFrame ("lists every generator,
and generates a small graph"), CatalogSamples, OpenAgainAndAddAgain, data-place/DataPlace
("adds a generated graph as a source").

START-04 -- Open a file from the computer (graph file, table, or saved project).
UI: "Open a file" (Mod+O). Avail: master. Code: start/commands.ts:40 (`file.open`, keys Mod+O).
Tests: dry run t38a/b, t40b, t41a/b, t42a/b, t43a/b, t44b, t45a, t48a/b, t50a/b, t51a/b;
RE project/OpenFiles (6), start/StartPage ("opens the file chosen from Open a file"),
start/FocusAfterClose, start/SavedPositions (2).

START-05 -- Drop a file (or two files) on the start page.
UI: drag files onto the page; drop outline appears. Avail: master.
Tests: RE start/DropOutline (1), start/open-doors (7), components/**tests**/import-styles
(drop honors the style preference); story StartScreen.DropTarget.

START-06 -- Resume / reopen a recent project from the start page.
UI: Resume, Recent projects list. Avail: master. Code: project/RecentProjects.tsx, project/recent.ts.
Tests: RE start/StartPage ("reopens the newest recent project from Resume"), project/Project,
project/RecentAndSaveProblems (5), project/OpenFiles (Locate...); story Project.RecentMissing.

START-07 -- Open network data from a server (four network kinds, or Load from URL) from the start page.
UI: start page Open network data / network sample tiles. Avail: master.
Code: start/NetworkDataDialog.tsx. Tests: RE start/NetworkStart (20); stories
StartScreen.NetworkData, NetworkSamples.

START-08 -- Answer the first-visit usage data card (Share / No thanks).
UI: start page card. Avail: master. Code: privacy/UsageDataCard.tsx.
Tests: RE start/StartScreen, privacy/UsageNetwork (11); stories StartScreen.Disclosure, Answered,
Declined.

START-09 -- Switch light/dark theme; scroll the start page by wheel, touch and keys.
Avail: master. Tests: RE start/StartPageFrame.

### B. Data page (importing tables and files)

DATA-01 -- Load a graph file with checks shown, then Load (Enter).
UI: Data page after Open a file / Add data. Avail: master. Code: data-page/DataPage.tsx,
data-page/commands.ts:13 (`data.add`). Tests: RE data-page/DataPage (43, task T3).

DATA-02 -- Load a node CSV and an edge CSV as one network with a match report.
Tests: RE data-page/DataPage (T4), start/open-doors.

DATA-03 -- Set column roles (From, To, Weight, Each row is nodes/edges, Higher means for weight,
time column and unit, X/Y), file settings (Format, Separator, Error limit), Leave out/Add rows.
Tests: RE data-page/DataPage, DataPage.choices (10); story DataPage (1 play).

DATA-04 -- Add more tables: Tables + File..., + Paste (clipboard), + From a URL...
Code: start/commands.ts:48,74 (`data.add-file`, `data.add-paste` Mod+V).
Tests: RE data-page/DataPage, start/open-doors, start/OpenAgainAndAddAgain.

DATA-05 -- Clear refusals: empty file, unparseable file, three files at once, unreachable address;
"Choose another file...".
Tests: RE data-page/DataPage (T5), project/LoadError (2), start/Opened.

DATA-06 -- Replace a source with a new file ("Replace with file..."), keeping roles; receipt of what
went out of date; Rerun out-of-date runs.
Code: replace/commands.ts:133 (`source.replace`), replace/ReplaceReceipt.tsx.
Tests: RE data-page/Replace (2), data-page/Repeats (3), replace/Replace (3, flow 8),
data-place/SourceRowMenu, data-place/SourceDetails.

DATA-07 -- Import styles from a styled file (GEXF, Cytoscape session, yEd) on load, with a checkbox
and a Settings preference.
Avail: flag:file-styles. Code: styles/noticeFileStyles.ts, workspace/features.ts (fileStylesOn).
Tests: RE components/**tests**/import-styles (6), **tests**/file-styles-flag (7),
canvas/key-cys-file-styles (1), canvas/key-yed-file-styles (1), style/file-defaults (1),
style/FileLayers (2), data-page/DataPage.choices ("Import styles from the file").

DATA-08 -- Time suggestion on the Data page (a column that reads as time offered as the time role).
Tests: data-page/TimeSuggestion.real-element.test.tsx has a describe but no `it` block (no test);
time/TimelineShown ("offers the time role on the Data page") covers it.

### C. Data place (sources, fields, calculated results)

SRC-01 -- See each source with counts, special fields, retrieved time, issues; rename (F2 /
double-click), remove, select its nodes, export it.
UI: rail Data -> Sources tab, row menu. Avail: master. Code: data-place/DataPlace.tsx,
data-place/commands.ts:192,203 (`source.select-nodes`, `source.remove`), export/commands.ts:44.
Tests: RE data-place/DataPlace (19), DataPlaceTabs (9), DataPlaceSources (3), SourceDetails (7),
SourceIssues (4), SourceRowMenu (3); stories DataPlace.GraphFile, SourceDetails, SourceMenu,
TwoSources, ClosedEntries.

SRC-02 -- Fields: designate label, location (lat/long, city, country), weight, time (with Unit and
End), direction; one list per source; Role menu in column headers.
UI: Data place > Fields "+". Code: data-place/Fields.tsx.
Tests: RE data-place/Fields (16), AttributeActions (4), time/Timeline, layout/LocationMap;
stories DataPlace.AddFieldMenu, FieldEntries.

SRC-03 -- Calculated tab: each run's result row; Apply style; open in inspector; Copy as TSV, JSON,
command, methods text, member ids; Run again; Custom score (weighted metric to a new column); pin to
Report with a note.
Code: data-place/Runs.tsx, data-place/resultItems.ts, data-place/ScoreDialog.tsx.
Tests: RE data-place/DataPlaceTabs, ResultActions (6), FailedRun (1), ReopenedRun (1).

SRC-04 -- Filters per data source (each load its own Filters section).
Avail: master partly; pr:10284 lists filters per data source.
Tests: RE data-place/DataPlaceSources, SourceCondition (both changed by PR 10284); story
DataPlace.FilterCards.

SRC-05 -- A referenced source marked "Ref"; Copy takes it away; reopen reads the rows again.
Avail: flag:source-references. Code: workspace/features.ts (sourceReferencesOn).
Tests: RE project/SourceCopy (8), project/SaveFilesV2Dialogs.

SRC-06 -- Staged second source: arrives in its own section instead of the join screen; Rows are
Nodes/Edges; its own Filters; Remove/Undo; survives save and reopen.
Avail: flag:source-steps. Code: workspace/features.ts (sourceStepsOn), source-steps/.
Tests: RE source-steps/StagedSources (14), StagedSourcesOff (1), RepeatedIds (1); story
SourceSteps.StagedSource, PickFields.

### D. Joining data

JOIN-01 -- Join screen (experiment off): join a table onto nodes by a key, edges between nodes,
replace September with October, merge supplier list; Undo.
UI: drop or add a second file; Quick actions > Add data...; source row Edit join.
Avail: master (used when source-steps is off). Code: join/JoinScreen.tsx, join/commands.ts:292.
Tests: RE join/JoinScreen (16, flows 5 and 7), state/DataDrafts.reload.

JOIN-02 -- Join workspace (source-steps): cards of sources, fields, way to join (merge, edge between
ends, an edge becomes a node, new nodes from a field, link by shared value with hub cap), Many rows,
No match Skip/Add, Before/After (B), two tables view, preview in Card colors / Styled, reader edits
(R), Done as one undo step, keys (Shift+J, B, Esc).
UI: Data place "Join +" (Shift+J), inspector Join on a node. Avail: flag:source-steps; pr:10427 and
pr:10393 rename cards and switch to the selection workspace's cards.
Code: source-steps/commands.ts:17 (`source.join-workspace`), source-steps/JoinPane.tsx, JoinCard.tsx,
JoinTables.tsx.
Tests: RE source-steps/JoinWorkspace (27), JoinWorkspaceKeys (23), JoinCardChoices (16), JoinTables
(11), JoinEntry (10), JoinOutcomes (4), PreviewTab (5), StepsList (7), FieldOrder (1),
FoundingExample (1); pr:10427 adds JoinRow.real-element.test.tsx (Open, Rename, Turn off, Delete a
join); stories SourceSteps.* (16 plays).

### E. Network (server) sources

NET-01 -- Edit a network source: endpoint, key (remembered locally, saved only as a slot), test,
load with a limit, Load more, expand/collapse a node, refresh, approve fetches.
UI: Data place source row Edit; node menu Expand. Code: server/ServerForm.tsx,
server/commands.ts:499-552. Tests: RE server/ServerForm (19), ServerFormPaths (6),
ServerReopen (2), start/NetworkStart.

### F. Filters

FLT-01 -- Make a filter: Data > Add filter, cards with conditions, Done lays out what is shown.
UI: rail Data > Filters "Add filter"; header filter chip; Quick actions Filters.
Avail: master. Code: data-place/Filters.tsx:330-334, toolbar/commands.ts:374 (`filters.open`).
Tests: selection UAT entry filter-nodes / filter-edges rows and named filter scenarios; RE
data-place/Filters (9), FilterCardKinds (3), FilterCardStates (3), FilterLaysOutShown (6),
FilterReopen (4), YesNo (2), ElementErrorCodes (1), toolbar/tasks ("Filter to neighbors"),
selection/SelectionWorkspace.reload, layout/ShownOnly.

FLT-02 -- Filter from a column: column menu "Filter to...".
Code: data-place/commands.ts:240 (`column.filter`). Tests: RE data-place/Filters,
data-place/AttributeActions, **tests**/FocusAfterAction.

FLT-03 -- Switch every hiding card off from the header chip's x; Undo.
Tests: RE data-place/Filters.

### G. Style layers (the Graph place tree)

STY-01 -- See the style tree (Everything, Selected, Hovered, Pinned, runs' folders); counts per row;
painted-over marks.
UI: rail Graph -> Style layers. Code: graph-place/StyleTree.tsx, graph-place/rows.ts.
Tests: RE graph-place/StyleTree (10), StyleTreeRows (13), TruthfulCounts (2), HoveredCount (1),
HiddenLayer (1), RefusalWords (2); style/NoSpecialLayers (4), StylePanelPolish (7); stories
GraphPlace.*.

STY-02 -- Add a layer or a folder ("+"), rename, duplicate, delete, hide (eye), lock, move
(drag, Alt+Up), group into a folder, multi-select (Ctrl/Shift click, Shift+Arrow, touch hold).
Code: graph-place/actions.ts:55, graph-place/commands.ts:143-379.
Tests: dry run t39b and every route using `newLayer`; RE graph-place/StyleTree, StyleTreeRows,
MultiSelect (6); style/BulkPilot.

STY-03 -- New layer from selection (canvas menu or Style).
Code: style/commands.ts:164 (`style.layer-from-selection`).
Tests: RE style/FindToRule (3), style/LayerFromSelectionEdges (2).

### H. Choosing which nodes/edges a layer or filter takes (selection workspace)

SEL-01 -- Open "Style Nodes..." / "Style Edges..." on a layer: modal workspace with the canvas as
preview, cards (A, B, ...) of steps, Add/Keep/Except verbs, start All or No nodes, card colors or
Styled preview, rename, collapse, drag/reorder (Ctrl+[ ]), duplicate (Ctrl+D), turn off
(Shift+Ctrl+H), delete, Clear, Frame the matches, Select N, Cancel/Done/Escape.
UI: inspector Which nodes line "Style Nodes...". Avail: master. Code: selection/StyleOpenLine.tsx:8,
selection/SelectionEditor.tsx, selection/openWorkspace.ts.
Tests: selection UAT (full matrix, Chromium and WebKit); dry run t38a/b, t40a/b, t41a/b, t42a/b,
t45a/b, t48a/b; RE selection/SelectionModalCards (27), SelectionCardBody (10), SelectionCardEdits
(6), SelectionCardsAndReorderKeys (4), SelectionEditor (2), SelectionEditor.coverage (9),
SelectionWorkspace (2), SelectionWorkspaceCounts (3), SelectionWorkspacePreviewAndSidebar (4),
SelectionWorkspace.reload (4), RenamedLayer.reload (1), StyleTreeUndoCount (1).

SEL-02 -- Step kinds: data text (contains, starts with, match case), category checklist (search,
Check N), number range and Highest/By position (count or percent, from top or bottom), yes-or-no,
date (Before/After/Between), has/has no value, Degree, algorithm measures (Betweenness, PageRank,
Louvain/Leiden/Label propagation groups with settings), shortest path From/To, within N hops,
connected to, is in, Data source, edge ends (both/either/one), Computed on So far, Include not
measured.
Code: selection/StepPane.tsx, selection/references.ts, selection/ReferencePicker.tsx.
Tests: selection UAT kinds and named slider/settings/ticks/typed/histogram scenarios; RE
selection/StepPane (24), StepCardBodies (5), StepWords (3), values (22), SelectionEdgesWhere (2),
SelectionSearchAndChecklist (4), ReferenceList (1), SelectionCardRuns (4), SelectionFillColor (1);
style/ConditionCards (15), ConditionCardKeys (9), ConditionLists (11), NumberCard (13), DateCard
(4), WhichPicker.coverage (9), CardFocus (3), Lists (3); data-place/SourceCondition (3).

SEL-03 -- Large graphs (50,000 nodes): checklist caps, Drawing state, pickers never list values.
Tests: RE selection/LargeGraph.* (6 files, own CI shards).

### I. Styling a layer (Style tab)

STY-10 -- Fill color typed or picked; color box; opacity.
UI: inspector Style tab, Fill "+" ("Add to node fill") > Color; Everything's "Node color" box.
Code: style/ (StylePanel, PropertyRows), routes.mjs `fill` and `everythingColor`.
Tests: dry run t38a/b, t39a/b, t40a/b, t41a/b, t42a/b, t46a/b; RE style/ColorBox (3), UnsetLine
(4), StylePanel (17), PropertyRows (9), PropertyRow.coverage (6), Sections (15), SpokenCommits (2),
SelectedLayer (3).

STY-11 -- Vary by data (color by category, color ramp, size by number): palettes, reverse, steps,
clamp, log, No value, rename a group, per-group color, New layer for a group.
UI: "Node color by attribute" / "Node size by attribute" links, vary glyph, "=" in Size.
Code: style/BindingPopover.tsx, style/words.ts:374.
Tests: dry run t43a/b, t51a/b; RE style/BindingPopover (6), BindingPopoverPaths (3), BindingRamp
(3), Groups (18), ValuePicker (3), ValuePopovers (4), PopoversAndPickers (3), NamesAndRules (5),
OneLineRows (4); story StylePanel.FootballConference.

STY-12 -- Vary across layers ("by Layer") and bulk edit a folder or several selected layers.
Tests: RE style/VaryByLayer (19), BulkEdit (2), BulkPilot (6), BulkVary (3), LayerAndHeldGroups
(2), MultiRowKinds (2), RowKinds (5), InspectorAfterUndo (2).

STY-13 -- Shape (53 shapes, search), size, Wireframe, flat shading/Halo/Unlit (pr:7325 adds Halo,
Unlit, Flat shading, Shown, Mode, Route, Arc height, Strand colors/spacing rows).
UI: Shape "+" ("Add to node shape") > Shape, combobox "Node shape".
Avail: master; pr:7325 for every style row. Tests: dry run t47a/b; RE style/PartsPanel (20),
PartsPanelPorted (4), Wireframe (2), PlusWaits (2), FocusAfterAdding (3); pr:7325 adds
style/ShapeAndPathRows.real-element.test.tsx (3).

STY-14 -- Panel by part (file-styles on): Shape, Fill (gradients), Border, Text, Effects (drop
shadow, glow), Order and groups, Visibility; edge tab Line, Ends (arrowheads), Text, Route (bends,
ports), Effects, Visibility, Shaders; "Find a setting" (/).
Avail: flag:file-styles. Tests: RE style/PartsPanel, PartsPanelEdgesAndFind (14), PanelParity (1),
SidebarControls (3); story PartsPanel.PlainGraph.

STY-15 -- Labels, label cards and tooltips: Text "+" > Label / Card / Tooltip, source column or
fixed text, Label settings (size, type, box, place, wrap), label size by degree.
UI: "Add to node text". Code: style/commands.ts:143 (`style.add-label-line`).
Tests: dry run t44a/b; RE style/Labels (18), LabelCard (2), Tooltip (1), StyleTab (2),
data-place/AttributeActions ("Add label line").

STY-16 -- Edge style: width, color, opacity, pattern, arrowheads (not on undirected graphs), edge
band, edges between a layer's nodes ("Style edges").
UI: layer's Edge tab, "Add to edge line". Tests: dry run t45a/b; RE inspector/LineOpacity (1),
style/StyleTab, Sections, ConditionCards, LayerPanel (6), LayerPanelBehavior (5), LayerPanelWords
(3), Shaders ("Target end").

STY-17 -- Pictures on nodes (choose, drop, address) and custom 3D models (glb, gltf+bin, babylon,
zip, folder, sets of models, missing textures, Model settings, animation clips and pose, Up/Turn).
UI: Fill > Picture; Shape > Model... / Add custom model...; Main menu custom model.
Code: style/commands.ts:112 (`model.custom`), style/CustomModelDialog.tsx.
Tests: RE style/Picture (9), CustomModelDialog (68), CustomModelSetAndTextures (2),
CustomModelTakeBack (3), ModelFormats (4), ModelParts (10), ModelsPopover (6), PartsWhichFile (6),
**tests**/NodeModelsOffered (1), project/WebAddresses (13).

STY-18 -- Shaders: gallery (Glass, Sticker, Reticle, Frost, Foil, Halftone, outlines Around the
group such as Hull, Shockwave on Selected, Satellites on Hovered), per-row settings and reorder, and
the shader code editor (New shader..., Duplicate and edit, live check, preview, parameters, Copy
code, paste).
UI: Shaders "+"; Main menu Add Shader... Code: style/commands.ts:128 (`shader.add`).
Tests: RE style/Shaders (5), ShaderRows (8), ShaderSettings (4), GroupOutlines (5),
GalleryPictures (1), ShaderEditorDialog (45), ShaderEditorNoChunk (3), ShaderEditorProblems (5),
shader-save-carries-text (2); stories ShaderEditorDialog.* (6).

STY-19 -- Cosmograph rendering: batched draw path, long-edge fade and blending in Line "+", higher
node and edge limits.
Avail: flag:cosmograph. Code: workspace/features.ts (cosmographOn).
Tests: RE **tests**/CosmographFlag (3), frame/CanaryDrawing (2), frame/AntialiasAtRest (2),
style/PartsPanelEdgesAndFind ("with the cosmograph experiment off"); dry run, canvas UAT and
selection UAT each runnable with `--features cosmograph` (not run automatically except by
`check:quick --with-dry-run`).

STY-20 -- A node chart replacing the node's shape.
Avail: pr:10588 (graphty-element, plus graphty inspector/words.ts, style/coverage.ts,
style/words.ts). Tests: none in the app.

### J. Graph settings

SET-01 -- Graph settings: background color, image or shader (Nebula etc.), lighting (Matte),
declutter labels, same size at any depth, direction; shader Quality and Motion.
UI: Graph place title > Graph settings / Style tab. Code: inspector/GraphSettings.tsx,
settings/ShaderSettings.tsx. Tests: RE inspector/GraphSettings (15), settings/ShaderSettings (10),
frame/Workspace ("keeps Lighting inside the inspector's padding").

SET-02 -- Settings dialog: number format, performance (GPU acceleration off), privacy, AI provider,
default timeline style, import styles preference.
UI: Main menu Settings (Mod+,). Code: settings/commands.ts:37, settings/SettingsDialog.tsx.
Tests: RE settings/NumberFormat (1), settings/Performance (1), settings/TimelineStyle (4),
assistant/KeyPage, assistant-door/AssistantOn, keys/EscapeKeeps, import-styles.

SET-03 -- Status bar WebGPU chip. Tests: RE frame/WebGpuChip (1).

### K. Layout

LAY-01 -- Choose a layout from the toolbar's Layout list (sections, Recommended tag), form with
Apply / Enter, force engines (ForceAtlas2), Shape 2D, transition Glide, Shown nodes only, seed kept,
Rings by group after a community run; layout rerun and reshuffle.
UI: toolbar Layout. Code: layout/commands.ts:12-30, layout/LayoutPopover.tsx, layout/LayoutForm.tsx.
Tests: canvas c02, c03; RE layout/LayoutPopover (6), LayoutSeed (1), Transition (1), ShownOnly (1),
toolbar/tasks (T11), toolbar/MenuSections (3); story Toolbar.LayoutOpen.

LAY-02 -- Location map / globe: Map layout from detected or designated Location, 2D map, 3D map,
globe (Blue Marble), street map for a city, own image as map, unplaced nodes Hide/Select, on-screen
node sizing.
UI: Layout > Map; Data > Fields Location. Avail: master; pr:7799 moves place names to
@graphty/gazetteer. Tests: RE layout/LocationMap (23), LocationMapLoadFailure (1).

### L. Analyze (algorithms)

ANA-01 -- Analyze popover: filter by words, run an algorithm (Degree, PageRank, Betweenness,
Closeness, Louvain, ...), settings, results painted as suggested layers, Update the layer, Run all
ranking methods as a batch with Cancel.
UI: toolbar Analyze (Shift+A); Quick actions. Code: analyze/commands.ts:76, analyze/AnalyzePopover.tsx,
toolbar/WorkspaceToolbar.tsx:497. Tests: dry run t46a/b, t47a/b, t48a/b; selection UAT
"analyze: ..." scenarios; RE toolbar/tasks (T7, T8), toolbar/PaletteAlgorithms (5),
analyze/RunAll (2), analyze/GroupsAsLayers (2), canvas/CanvasOverlays (T7, T8), inspector/RunValues
(10), inspector/RunAlignment (3), privacy/useUsageEvents.analyze (2); stories Toolbar.AnalyzeOpen,
AnalyzeFiltered, AnalyzeEssentials, AnalyzeRevise, AfterLouvain.

ANA-02 -- Shortest path popover (P): From/To by typing, from selection or by picking on the canvas,
Follow direction, Weight.
Code: analyze/commands.ts:111 (`analyze.path`, key P), analyze/PathForm.tsx.
Tests: RE analyze/PathForm (16), inspector/PathRun (4), frame/Workspace, state/FormDrafts.reload.

ANA-03 -- Simulate removing a node or edge (removal impact). Code: analyze/commands.ts:86.
Tests: RE inspector/SimulateRemoving (3).

ANA-04 -- Distance statistics (eccentricity, diameter, radius, average path length).
Avail: pr:10531 (algorithms + graphty-element catalog + graphty analyze/words.ts).
Tests: none in the app.

### M. Find and select

FIND-01 -- Find box: search node by name, value rows (Shift+click adds), typed rules ("degree > 2",
"or more"), run results as columns, No match with an example rule, make a layer from a rule.
UI: Graph place find box (/ or Mod+F). Code: graph-place/FindBox.tsx, graph-place/commands.ts:356.
Tests: RE graph-place/FindBox (7), FindBoxPlain (15), FindBoxWords (7), tasks (9, T12);
stories GraphPlace.Find, FindNoMatch.

FIND-02 -- Select on the canvas: click, Ctrl+A select all, Esc clears, box select, select a
neighborhood (G), endpoints, Quick actions.
Code: frame/commands.ts:146-159, toolbar/commands.ts:392,425.
Tests: canvas c01; RE frame/Workspace, frame/EscapeSelectCondition, inspector/InspectorTargets,
inspector/tasks, privacy/useUsageEvents.canvas ("a click and a box").

FIND-03 -- Pin a node (drag pins), Unpin, Copy id. Tests: RE inspector/NodePinCopy (2),
style/PinnedLook (1).

### N. Inspector

INSP-01 -- Graph overview (counts, highest degree, direction) and graph Values tab.
Tests: dry run t37a/b; RE inspector/tasks (T6), WholeTruth (3), TrueSummaries (6).

INSP-02 -- Node/edge inspector: every column, degree with neighbors list, Hops, Follow, Why this
look, links to the layer that paints it.
Tests: RE inspector/tasks (T12), InspectorTargets (8), WhyThisLook (2), InspectorHeaderLinks (4),
InspectorTitleFocus (2); stories Inspector.NodeData, NodeWhyThisLook, EdgeData.

INSP-03 -- Layer and run Values tabs (histogram, group sizes, top N, members, Out of date, Rerun),
group profile (over-represented values).
Tests: RE inspector/LayerValues (24), LayerValuesHover (1), RunValues (10), GroupProfile (1),
InspectorAndTable (3); stories Inspector.MeasureRowData, RunRowData, GroupSetPathRowCommunity.

### O. Table dock

TBL-01 -- Data table: node and edge tabs, sort (cancelable), narrow to a group, result columns,
dates, column rename and type change from the header menu, issues list with fixes and Ignore,
maximize, export.
UI: toolbar Table (Shift+T). Code: table/commands.ts:8, table/TableDock.tsx.
Tests: RE table/TableDock (3), TableDockConfig (3), TableDates (2), TableReading (1),
TableSortCancel (1), IssueRows (2), TableColumnsTogether (1), TableEditorSelection (1),
TableSelectCondition (1), assistant/ShowInTable (4); stories TableDock.* (8).

### P. Timeline

TIME-01 -- Timeline dock: designate time field, brush a window, play/pause (Space), step (, .),
jump to selection, zoom (wheel, pinch), Untimed, Mode, Step, Zone, Timeline Hidden row (ghost or
hide), phone sheet.
UI: toolbar Timeline (T) once a time column exists. Code: time/commands.ts:22-101, time/TimeDock.tsx,
time/TimePhoneDock.tsx. Tests: RE time/Timeline (30), TimelineDock (32), TimelinePhone (19),
TimelineShown (6), settings/TimelineStyle (4), privacy/useUsageEvents.layout; stories TimeDock.* (12).

### Q. Camera, views, tours, view mode

VIEW-01 -- Camera menu: Fit (0), Fit selection (F), zoom, 2D/3D (5), auto-rotate (9), follow
selection, saved cameras on keys 1-4 and 6-8; Mode menu 2D, 3D, VR, AR.
UI: toolbar Camera, Mode. Code: toolbar/commands.ts:213-364.
Limits: VR/AR are offered but no test enters an immersive session.
Tests: RE toolbar/CameraViews (7), toolbar/tasks, **tests**/camera-views (2), canvas/OpensCentered
(2), canvas/RightDragPan (1), toolbar/ToolbarZoom (1); stories Toolbar.CameraMenu2D/3D/OwnCameras,
ModeMenu.

VIEW-02 -- Views place: save camera (V), rename, reorder, keys, duplicate, delete; video tours of
stops with stays, play.
UI: rail Views. Code: views-place/ViewsPlace.tsx, views-place/commands.ts:96-109.
Tests: RE views-place/ViewsPlace (17), OwnersTour (1), state/Camera.reload (1); stories
ViewsPlace.* (5).

VIEW-03 -- Canvas key (legend) card: what encodes data, scrolls, toggled with L.
Code: canvas/LegendCard.tsx, toolbar/commands.ts:268. Tests: RE canvas/LegendCard (10),
LayerRowAndKey (7), CanvasOverlays (5), FramingIgnoresOverlays (1); stories Canvas.*, Toolbar.LegendOff.

### R. Export

EXP-01 -- Export Data: tables (CSV nodes/edges, adjacency) and network files (GraphML, GEXF, GML,
Graphty JSON, Cytoscape session zip), scope (whole graph, a source, edges table), loss warnings,
preview of six lines, Include styles (file-styles).
UI: Main menu Export... (Mod+E); source row Export... Code: export/commands.ts:22-44,
export/DataOutput.tsx. Tests: RE export/ExportDialog (15), DataOutput (6), export-doors (7),
style-loss-warning (3), **tests**/file-styles-flag.

EXP-02 -- Export image (PNG/WebP/JPEG, transparent, presets) and report (chosen sections, canvas,
pinned items, data issues as JSON/CSV, report shape for another graph).
Code: export/CameraImageOutput.tsx, export/ReportOutput.tsx. Tests: RE export/ExportDialog;
story ExportDialog.ImageSavedView.

EXP-03 -- Export video of a tour or a still camera. Code: export/TourVideoOutput.tsx.
Tests: RE export/TourVideoOutput (6), export/ExportDialog; story ExportDialog.VideoTour.

### S. Projects and saving

PROJ-01 -- Save in this browser (Mod+S), Save as (Shift+Mod+S) with presets (whole project, each
source, style only), Save local copy, rename project (F2), New project, Close/Back to start with
unsaved-change prompt.
UI: Main menu. Code: project/commands.ts:23-52, frame/commands.ts:54-70.
Tests: RE project/Project (10, T14), SaveFilesV2 (7), SaveFilesV2Dialogs (8), RecentAndSaveProblems
(5); stories SaveFilesV2.* (9).

PROJ-02 -- Open a saved project file (version 1 or 2), add a saved style file, map style columns.
Tests: dry run t50a/b; RE project/OpenFiles, SaveFilesV2, SaveFilesV2Dialogs.

PROJ-03 -- Web addresses a project names (models, pictures): ask before fetching, Don't ask again.
Tests: RE project/WebAddresses (13).

PROJ-04 -- Autosave and reopen after reload or tab loss, offer another tab's work (Restore/Discard).
Code: autosave/autosave.ts, autosave/RecoveredWork.tsx.
Tests: every dry-run route's reload step and the reload sweep; selection UAT "reload:" scenarios;
RE autosave/Workspace.autosave (13), ReopenOwn (1), state/* reload files (FormDrafts 15,
DataDrafts 5, ReaderEdits 6, Camera 1, ScreenState 1, LayoutAcrossVisits 1),
start/OpenAgainAndAddAgain, **tests**/Workspace.bootSignal (1).

### T. Notes

NOTE-01 -- Notes about the graph, a node or an edge (N), tags, author name, status filter, sort.
UI: rail Notes. Code: notes/NotesPlace.tsx, notes/commands.ts:14-22.
Tests: RE notes/Notes (4), NotesFilter (4), NoteDraftFocus (3), state/ReaderEdits.reload.

### U. Assistant (AI chat)

AST-01 -- Assistant panel: set an AI provider and key (Google, OpenAI, Anthropic), effort, chat
that streams replies with steps, chips that select nodes, Show in table, Undo a change, held
removals to approve, questions with choices, scope Whole graph / Selection, chat list (rename,
delete), Talk (speech, Shift+Mod+Space), Stop.
UI: rail Assistant (Mod+I). Code: assistant-door/commands.ts:65-91, assistant/AssistantPanel.tsx.
Limits: tests use a mock provider; no real model.
Tests: RE assistant/AssistantConversation (45), AssistantTrust (54), AssistantSteps (3),
ComposerScope (2), EffortChoice (3), ElementErrorCodes (6), KeyPage (8), ProviderPages (4),
ShowInTable (4); assistant-door/AssistantOn (13), AssistantLoad (1); keys/EscapeKeeps.

### V. Undo, keys, focus, accessibility, frame

UNDO-01 -- Undo/Redo with named steps (header buttons, Ctrl+Z / Ctrl+Y).
Code: frame/commands.ts:80-95, frame/historyWords.ts. Tests: dry run t49a/b; RE frame/UndoHistory
(5), UndoNamesEachStep (5), UndoRedoWordsKeys (4), undoWords (6), Workspace (9).

KEY-01 -- Quick actions palette (Mod+K), Keyboard shortcuts sheet (?), F6 panel cycling, Tab order,
Escape layering.
Code: toolbar/commands.ts:383, frame/commands.ts:126-184, toolbar/QuickActionsPalette.tsx.
Tests: RE frame/FocusAndTabOrder (14), TabAndF6Order (9), KeyboardStopsEscape (5),
KeysLeaveNothingOpen (9), keys/EscapeKeeps (4), toolbar/PaletteAlgorithms, start/FocusAfterClose (6),
**tests**/FocusAfterAction (8), FocusRings (1); stories Frame.KeyboardShortcuts, Toolbar.QuickActions.

A11Y-01 -- Accessible names, live announcements, screen-reader names.
Tests: RE **tests**/AccessibleNames (13), LiveAnnouncements (5), ScreenReaderNames (3).

FRAME-01 -- Workspace frame: rail places (Graph, Data, Views, Notes, Assistant), panel resizing and
widths remembered, notices that auto-close, element load failure with Retry, canvas menu
(right-click), Report a problem, help/about/documentation.
Code: frame/Frame.tsx, frame/Rail.tsx, frame/commands.ts:108-198, privacy/commands.ts:21.
Tests: RE frame/Workspace, ElementLoadFails (1), ElementLoadsLast (1), NoticeAutoClose (2),
SessionDisposed (1), state/LayoutAcrossVisits, state/FormDrafts ("Report a problem"); stories
Frame.* (6).

### W. Site configuration and privacy

SITE-01 -- Experiments from site.json and `?features=`; graduated ids accepted and inert.
Code: graphty/src/siteConfig.ts, graphty-element/src/features/registry.ts:31-45,
graphty/src/features.ts. Tests: RE src/**tests**/siteConfig.real-element.test.tsx (6),
**tests**/CosmographFlag, **tests**/file-styles-flag, source-steps/StagedSourcesOff.

PRIV-01 -- Usage counts (PostHog) and error reports (Sentry) only as the reader chose; survey card.
Tests: RE privacy/UsageNetwork (11), useUsageEvents (24), useUsageEvents.analyze/canvas/layout/open
(16 together); stories SurveyCard.* (5).

---

## Part 3. What the BUILT-app suites (dry run, canvas, selection UAT, smoke) cover vs not

Covered on the built app from the start page (the closest thing to today's Playwright UAT):
START-02, START-04, DATA-01 (implicitly, via Open a file of graph files and CSV), STY-02 (new
layer), SEL-01/02 (conditions; full matrix in the selection UAT), STY-10, STY-11, STY-13 (Box),
STY-15 (labels), STY-16 (edge width/color), ANA-01 (Louvain, Analyze in the selection UAT),
FIND-02 and LAY-01 (canvas UAT), INSP-01 (Values tab Highest), UNDO-01, PROJ-02 (open
.graphty.json), PROJ-04 (reload after every route), FLT-01 (selection UAT filter entries).

Not walked on the built app at all (only RE tests or stories): START-01 interactions, START-03,
START-05, START-06, START-07, DATA-02..08, every SRC, JOIN, NET feature, FLT-02/03, STY-12,
STY-14, STY-17, STY-18, STY-19 (only when someone runs `--features cosmograph`), SET-_, LAY-02,
ANA-02, ANA-03, FIND-01, FIND-03, INSP-02, INSP-03, TBL-01, TIME-01, VIEW-_, EXP-*, PROJ-01,
PROJ-03, NOTE-01, AST-01, KEY-01, PRIV-01. Of these, source-steps, file-styles and
source-references are proven only in vitest (`withFeatures` or the features-on twins), never on a
served build with `?features=all`.

---

## Part 4. Near-misses

Things a user (or a test author) might expect here that the app or its tests do not offer:

- No Playwright test runner config in graphty/ (`playwright.config.*` absent); no `npx playwright
test` entry point, no trace/video on failure, no HTML report. Each acceptance script hand-rolls
  its own server and browser launch (run.mjs, canvas-uat.mjs, selection-workspace-uat.mjs and
  smoke.mjs each have their own `serve`).
- The dry run and canvas UAT run only on an NVIDIA GPU machine; they cannot run in CI. Only smoke.mjs
  and the selection UAT run in CI.
- No Firefox anywhere; WebKit only in the selection UAT; no mobile/tablet viewport in any built-app
  suite (phone layouts are only in RE time/TimelinePhone and assistant-door/AssistantOn).
- The dry run never runs with `?features=all` by default; `--features` exists but no CI job or
  route exercises the four experiments on the built app.
- VR and AR are offered in the Mode menu (toolbar/commands.ts:59-93, `view.immersive`), but no test
  enters or exits an immersive session.
- The Assistant is tested only against a mock provider; no test calls a real model.
- Network sources are tested against stubbed servers only (no live NDEx).
- data-page/**tests**/TimeSuggestion.real-element.test.tsx contains no test.
- Dry-run checks read resolved styles, not pixels: a style that resolves right but draws wrong is not
  caught (README "Reading the outcome").
- No built-app test exports a file and re-imports it (round trip); RE export tests check the written
  bytes only.

Things graphty-element (or its packages) can do that the app does not expose, or exposes without a
test:

- PR 10588 (chart replaces the node's shape): element feature, app words only; no app test.
- PR 10531 (distance statistics): algorithms and element catalog; app only gains words; no app test
  that runs eccentricity, diameter, radius or average path length from Analyze.
- PR 7799 (gazetteer): place names move to a package; the app's LocationMap tests are unchanged and
  do not name gazetteer.
- PR 1677 (bound labels, Web Crypto AI keys, one weight rule, world-unit edges): changes the dry
  run's default edge width check only; no new app test for Web Crypto key storage or bound labels.
- Element read APIs the tests use but no app UI shows directly: `elementAt`, `nodeScreenPosition`,
  `styles.explain()` (the inspector's Why this look is the app's view of it).
