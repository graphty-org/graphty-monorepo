# Shared steps of the workflow acceptance tests

The graphty app's workflow acceptance tests walk what a person does in the app to reach a workflow's goal (the workflows are
the Designloom files in `design/designloom/workflows/`). Most workflows share their first steps: open some data, run an
algorithm, apply a layout, add a style layer, add a filter. Walking those same clicks in every workflow test would prove the
same thing hundreds of times and make every test slow and fragile.

So the tests are split in two:

- A **shared step** is generic work that two or more workflows do and whose result a later step only consumes (data loaded, a
  layout applied, a layer added, a result present). Each shared step has its own test that walks it once through the real UI
  with Playwright, once per variant the workflows need (one test per file format, one per algorithm), and checks the outcome
  through graphty-element's public API.
- A **workflow test** starts from **prepared state**: the state its shared steps would have produced, set up directly, without
  clicking. It then walks through the real UI only the steps that are specific to that workflow, and checks the outcome the
  workflow's user needs.

A step stays in the workflow, walked through the UI, when the workflow's deliverable depends on the user doing it in a
particular way that only that workflow exercises (for example, a first-look workflow whose deliverable is what the reader
learned from the graph overview).

This file lists the shared steps, how each is proven once, and exactly how a workflow test prepares the same state. `common.json`
beside it holds the same table for scripts, and maps every candidate step name the per-workflow extraction used to a shared
step (`aliases`, refined per step by `stepOverrides` and, for steps that named no candidate, by `capabilityTargets`).

## How prepared state is made

The app is a thin layer around graphty-element: its panels read the element's session and redraw on the element's events
(`graphty/src/workspace/sessionEvents.ts`: project, run, style, visibility, selection, note, time events). So state created
through the element's public API is state the app shows, as long as one thing is true first: a project is open. Before that the
workspace has no `<graphty-element>`; the start page's only element is its demo graph (`graphty-element[data-start-page]`), which
prepared code must never touch. Prepared code addresses `graphty-element[aria-label="Graph drawing"]`.

| Mechanism       | What it is                                                                                                                                                                                                                                                        | When to use it                                                                                                          |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| base open       | The one UI action that opens the workflow's data: open-a-sample, open-a-graph-file, open-a-csv-file, or open-a-saved-project. About one second.                                                                                                                   | Every workflow test starts with exactly one. It is itself a shared step, already proven, so using it re-proves nothing. |
| element API     | `page.evaluate` on the workspace element's `session` after the base open: `styles.add`, `styles.encode`, `runs.start`, `layout.set`, `visibility.addCondition`, `selection.apply`, `time.setField`, `notes.add`, `views.save`, `config.set`, `data.*`.            | Light setups: one to five calls.                                                                                        |
| project fixture | A `.graphty.json` built once by a builder script (base open, element-API calls, then `session.project.save({ format: 1 })`), committed beside the data files, and opened in the workflow test with one 'Open a file' upload (as routes t50a and t50b already do). | Heavy setups, or state the API cannot easily rebuild the app's way (a grouping run's 'Group N' layers).                 |
| API read        | For a step that only reads (the overview, a result's Top 10), the workflow's checks read the same fact from the API.                                                                                                                                              | Read steps whose reading is not the workflow's deliverable.                                                             |
| app storage     | `page.addInitScript` seeds the app's own `localStorage` (saved report setups).                                                                                                                                                                                    | Rare; only for app-owned settings.                                                                                      |

Rules every prepare follows:

1. **Prepare is not a walk.** The dry run's guard (`tools/dry-run-check-guard.mjs`) refuses `evaluate` inside a route's `walk`. A
   workflow test therefore has a separate `prepare(page)` phase that may call the element's API, then a `walk(u)` held to the
   user's hands as today.
2. **Match what the app would have done.** The app passes its own options: layouts use the app's starting values (seed 1,
   `LAYOUT_SEED`, and on a map `mapScale: 6`, `flatNodeScale: 2`; `startingValues` in `graphty/src/workspace/layout/methods.ts`); Analyze's Run passes a style that names layers after the algorithm and makes a
   folder of 'Group N' layers for a grouping, colored from its group palettes (`graphty/src/workspace/analyze/run.ts`); the Style
   panel writes a column binding into the row's own layer with `styles.update`, never a new layer from `styles.encode`. A prepare that skips these makes a
   different-looking state. When the app's options are hard to reproduce, use a project fixture saved after the UI did it.
3. **Order matters.** The workspace element reads the working graph (what filters and the time window show), so a run
   prepared after a filter runs on the filtered graph.
4. **Wait on conditions.** `await` each call, then `session.layout.settle()` for layouts and the run's promise for runs; never
   a timeout.
5. **Clear the setup from Undo** when the walk uses Undo: `session.history.clear({ pending: 'keep' })` at the end of the prepare,
   as the app does after its own setup (`graphty/src/workspace/start/open.ts`).
6. **App-only state is walked, not prepared.** Whether the legend card, the Table dock or the Timeline dock is open, and an
   unwritten draft card, live in the app's store, not the element. Each is one key (L, Shift+T, T), so the walk presses it.
7. **Check fixtures first.** A fixture goes stale when the project format or a default changes. A workflow test that opens one
   first checks its counts and layer names, so a stale fixture fails loudly; the builder script regenerates it.

## Status words

- **have**: the app does it today; the shared-step test can be written now.
- **partial**: the app does part of it; the variants it cannot do are listed.
- **experiment <name>**: the app does it with an experiment switched on (`?features=<name>`); the test runs with that flag.
- **pending**: the app cannot do it yet (missing everywhere, element-only, reached only through the AI Assistant, or waiting on
  an open pull request). It stays in the plan, named, so it can be turned on when the feature lands.

UI paths name controls by the accessible names found in `graphty/src` (the button, menu item and command labels). Where a path
came from the coverage map and was not found verbatim in source it is worded as a description; confirm the exact name when
writing the test.

## The shared steps

| Shared step                                                                 | Group                      | Status  | Prepared by                       | Workflows | Already proven by a dry-run route |
| --------------------------------------------------------------------------- | -------------------------- | ------- | --------------------------------- | --------- | --------------------------------- |
| [open-a-sample](#open-a-sample)                                             | Getting data in            | have    | base-open                         | 59        | yes                               |
| [open-a-graph-file](#open-a-graph-file)                                     | Getting data in            | have    | base-open                         | 76        | yes                               |
| [open-a-csv-file](#open-a-csv-file)                                         | Getting data in            | have    | base-open                         | 74        | no                                |
| [load-tables-with-column-roles](#load-tables-with-column-roles)             | Getting data in            | have    | base-open + element-api           | 315       | no                                |
| [read-the-data-page-preview](#read-the-data-page-preview)                   | Getting data in            | have    | api-read                          | 55        | no                                |
| [read-the-import-report](#read-the-import-report)                           | Getting data in            | have    | api-read                          | 24        | no                                |
| [fix-a-data-issue](#fix-a-data-issue)                                       | Getting data in            | have    | element-api                       | 109       | no                                |
| [paste-data](#paste-data)                                                   | Getting data in            | have    | base-open + element-api           | 7         | no                                |
| [open-a-generated-graph](#open-a-generated-graph)                           | Getting data in            | have    | base-open + element-api           | 9         | no                                |
| [open-a-saved-project](#open-a-saved-project)                               | Getting data in            | have    | project-fixture                   | 18        | yes                               |
| [load-from-a-network-source](#load-from-a-network-source)                   | Getting data in            | partial | base-open + element-api           | 25        | no                                |
| [expand-a-node-from-a-network-source](#expand-a-node-from-a-network-source) | Getting data in            | partial | element-api                       | 24        | no                                |
| [refresh-a-network-source](#refresh-a-network-source)                       | Getting data in            | partial | element-api                       | 11        | no                                |
| [add-a-second-source](#add-a-second-source)                                 | Getting data in            | have    | element-api                       | 64        | no                                |
| [join-columns-onto-nodes](#join-columns-onto-nodes)                         | Getting data in            | partial | element-api                       | 118       | no                                |
| [merge-matching-nodes](#merge-matching-nodes)                               | Getting data in            | partial | element-api                       | 55        | no                                |
| [join-an-edge-table](#join-an-edge-table)                                   | Getting data in            | partial | element-api                       | 23        | no                                |
| [project-shared-value-edges](#project-shared-value-edges)                   | Getting data in            | partial | element-api                       | 37        | no                                |
| [split-a-multi-value-column](#split-a-multi-value-column)                   | Getting data in            | partial | element-api                       | 7         | no                                |
| [compare-before-and-after](#compare-before-and-after)                       | Getting data in            | partial | element-api                       | 28        | no                                |
| [replace-a-source-with-a-file](#replace-a-source-with-a-file)               | Getting data in            | have    | element-api                       | 27        | no                                |
| [select-by-source](#select-by-source)                                       | Getting data in            | have    | element-api                       | 16        | no                                |
| [declare-a-field-role](#declare-a-field-role)                               | Fields and graph settings  | have    | element-api                       | 117       | no                                |
| [set-graph-direction](#set-graph-direction)                                 | Fields and graph settings  | have    | element-api                       | 32        | no                                |
| [set-edge-weight-meaning](#set-edge-weight-meaning)                         | Fields and graph settings  | have    | element-api                       | 14        | no                                |
| [run-an-algorithm](#run-an-algorithm)                                       | Analysis                   | have    | element-api                       | 268       | yes                               |
| [read-a-result-in-the-inspector](#read-a-result-in-the-inspector)           | Analysis                   | have    | api-read                          | 82        | no                                |
| [copy-a-methods-record](#copy-a-methods-record)                             | Analysis                   | have    | api-read                          | 61        | no                                |
| [combine-results-into-a-score](#combine-results-into-a-score)               | Analysis                   | have    | element-api                       | 38        | no                                |
| [find-a-path](#find-a-path)                                                 | Analysis                   | have    | element-api                       | 70        | no                                |
| [find-every-route](#find-every-route)                                       | Analysis                   | have    | element-api                       | 27        | no                                |
| [simulate-removing-nodes](#simulate-removing-nodes)                         | Analysis                   | have    | element-api                       | 30        | no                                |
| [read-the-graph-overview](#read-the-graph-overview)                         | Analysis                   | have    | api-read                          | 115       | yes                               |
| [read-the-selection-summary](#read-the-selection-summary)                   | Analysis                   | have    | api-read                          | 33        | no                                |
| [cancel-a-running-analysis](#cancel-a-running-analysis)                     | Analysis                   | have    | element-api                       | 11        | no                                |
| [rerun-a-stale-result](#rerun-a-stale-result)                               | Analysis                   | have    | element-api                       | 7         | no                                |
| [apply-a-layout](#apply-a-layout)                                           | Layout and camera          | have    | element-api                       | 263       | yes                               |
| [pin-a-node](#pin-a-node)                                                   | Layout and camera          | have    | element-api                       | 22        | no                                |
| [switch-2d-and-3d](#switch-2d-and-3d)                                       | Layout and camera          | have    | element-api                       | 12        | no                                |
| [zoom-pan-and-fit](#zoom-pan-and-fit)                                       | Layout and camera          | have    | none                              | 17        | no                                |
| [save-and-open-a-camera-view](#save-and-open-a-camera-view)                 | Layout and camera          | have    | element-api                       | 52        | no                                |
| [build-and-play-a-tour](#build-and-play-a-tour)                             | Layout and camera          | have    | element-api                       | 9         | no                                |
| [add-a-style-layer-with-a-condition](#add-a-style-layer-with-a-condition)   | Style                      | have    | element-api                       | 77        | yes                               |
| [bind-a-node-style-to-a-column](#bind-a-node-style-to-a-column)             | Style                      | have    | element-api                       | 269       | yes                               |
| [bind-an-edge-style-to-a-column](#bind-an-edge-style-to-a-column)           | Style                      | have    | element-api                       | 170       | no                                |
| [add-a-tooltip](#add-a-tooltip)                                             | Style                      | have    | element-api                       | 28        | no                                |
| [set-graph-display-options](#set-graph-display-options)                     | Style                      | have    | app-storage + element-api         | 26        | no                                |
| [rename-a-style-layer](#rename-a-style-layer)                               | Style                      | have    | element-api                       | 13        | no                                |
| [add-a-shader](#add-a-shader)                                               | Style                      | have    | element-api                       | 4         | no                                |
| [show-the-legend](#show-the-legend)                                         | Style                      | have    | none                              | 212       | no                                |
| [add-a-filter-card](#add-a-filter-card)                                     | Filter, select and inspect | have    | element-api                       | 286       | no                                |
| [filter-to-a-neighborhood](#filter-to-a-neighborhood)                       | Filter, select and inspect | have    | element-api                       | 67        | no                                |
| [select-nodes-on-the-canvas](#select-nodes-on-the-canvas)                   | Filter, select and inspect | have    | element-api                       | 72        | yes                               |
| [select-a-neighborhood](#select-a-neighborhood)                             | Filter, select and inspect | have    | element-api                       | 24        | no                                |
| [find-a-node](#find-a-node)                                                 | Filter, select and inspect | have    | element-api                       | 115       | yes                               |
| [use-the-table-dock](#use-the-table-dock)                                   | Filter, select and inspect | have    | none                              | 25        | no                                |
| [inspect-a-node-or-edge](#inspect-a-node-or-edge)                           | Filter, select and inspect | have    | api-read                          | 148       | yes                               |
| [hover-a-node](#hover-a-node)                                               | Filter, select and inspect | have    | element-api                       | 22        | yes                               |
| [save-a-selection-as-a-set](#save-a-selection-as-a-set)                     | Filter, select and inspect | partial | element-api                       | 4         | no                                |
| [move-the-timeline-window](#move-the-timeline-window)                       | Time                       | have    | element-api                       | 79        | no                                |
| [add-a-note](#add-a-note)                                                   | Notes, saving and export   | have    | element-api                       | 83        | no                                |
| [save-and-reopen-a-project](#save-and-reopen-a-project)                     | Notes, saving and export   | have    | project-fixture                   | 40        | no                                |
| [export-an-image](#export-an-image)                                         | Notes, saving and export   | have    | none                              | 285       | no                                |
| [export-data](#export-data)                                                 | Notes, saving and export   | have    | none                              | 242       | no                                |
| [export-a-report](#export-a-report)                                         | Notes, saving and export   | have    | none (report setups: app-storage) | 81        | no                                |
| [export-and-reuse-styles](#export-and-reuse-styles)                         | Notes, saving and export   | have    | element-api                       | 18        | no                                |
| [export-a-recipe](#export-a-recipe)                                         | Notes, saving and export   | have    | none                              | 2         | no                                |
| [undo-and-redo](#undo-and-redo)                                             | Notes, saving and export   | have    | none                              | 14        | yes                               |
| [read-the-privacy-chip](#read-the-privacy-chip)                             | Notes, saving and export   | have    | api-read                          | 12        | no                                |
| [open-the-shortcut-sheet](#open-the-shortcut-sheet)                         | Notes, saving and export   | have    | none                              | 3         | no                                |

Pending shared steps (the app cannot do them yet) are listed after the sections below.

## Getting data in

### open-a-sample

**Open a sample.** A sample chosen on the start page opens as a new project with the counts its card states, including a Large sample that first asks with its size and shows load progress.

- **UI path:** Start page > 'Samples' > the card button named 'Open the <name> sample: <title>' (a Large card first shows a dialog with counts and expected time, then progress).
- **Outcome checks:** session.data.nodes().length and edges().length equal the card's counts; the Everything layer row reads '<n> nodes'; for a Large sample: the size dialog appeared before loading and the graph finished drawing; for a Large sample: a load progress indicator was shown while it loaded, before the graph finished drawing.
- **Variants:** Les Miserables; Zachary's karate club; College football; Florentine families; one sample marked Large (the one the workflows name, e.g. BioPlex 3).
- **Status:** have.
- **Already proven by:** routes.mjs t37a-sample-size-and-hub, t37b-sample-size-and-hub, t46a, t46b, t49a, t49b (every one opens a sample); graphty/src/workspace/start/**tests**/CatalogSamples.real-element.test.tsx; graphty/src/workspace/start/**tests**/Opened.real-element.test.tsx.
- **Prepared state (base-open):** This IS the base open: the one UI action a workflow test starts with when its data is a sample (routes.mjs openSample: click 'Samples', click the card, wait for the Everything row to count nodes). It costs about one second and creates the workspace's <graphty-element>. Alternative when the workflow needs more than the sample: open a project fixture that already holds it (see open-a-saved-project).
- **Caveats:** Before a project opens there is no workspace element: the start page's only <graphty-element> is the hero demo (data-start-page attribute). Prepared code must address graphty-element[aria-label="Graph drawing"], never the first graphty-element. Calling session.data.loadDataset() on an open project adds a second source; it does not replace the sample-open flow (project name, first undo step), so do not use it as a substitute for the base open.
- **Used by 59 workflows:** W02, W03, W04, W14, W15, W17, W18, W25, W29, W30, W37, W38, W40, W41, W42, W43, W45, W47, W52, W56, W94, W113, W119, W131, W134, W144, W145, W147, W149, W151, W156, W172, W179, W181, W231, W234, W235, W237, W238, W239, W243, W252, W254, W256, W257, W266, W270, W271, W280, W283, W284, W285, W286, W287, W312, W317, W417, W418, W1013.

### open-a-graph-file

**Open a graph file.** A file in a self-describing graph format opens from the start page as a new project with the file's node and edge counts and its attributes readable.

- **UI path:** Start page > 'Open a file' > choose the file in the browser's chooser. A graph file loads at once (graphty/src/workspace/start/open.ts openFiles -> openFirst -> drawFirst); there is no Data page and no Load button on this path.
- **Outcome checks:** session.data.nodes()/edges() counts equal the file's; a named node attribute from the file is present on the records; graphty-element's data issues list is what the file holds (no spurious issues).
- **Variants:** GraphML; GML; GEXF (with positions: opens on Keep positions); Pajek; XGMML; CX2; SIF; DOT; JSON graph (node-link, e.g. a capped query subgraph); OBO (one workflow).
- **Status:** have (GraphML and GML fixtures exist in design/ui/studio/tool/files/; GEXF, Pajek, XGMML, CX2, SIF and DOT fixtures must be added for their variant tests).
- **Already proven by:** routes.mjs t38a, t38b, t48b, t51a, t51b (GraphML); graphty/src/workspace/project/**tests**/OpenFiles.real-element.test.tsx; graphty/src/workspace/start/**tests**/SavedPositions.real-element.test.tsx (GEXF positions).
- **Prepared state (base-open):** This IS the base open for a workflow whose data is a graph file: u.upload(page.getByRole('button', { name: /^Open a file/ }), file), then wait for the Everything row to count nodes (routes.mjs openFile). To add the same file to an already open project without the UI: in the page, const file = new File([text], 'name.graphml'); await document.querySelector('graphty-element[aria-label="Graph drawing"]').session.data.import({ config: { file }, name: file.name }, { mode: 'merge' }).
- **Caveats:** A file imported through session.data.import after the base open is a second source, not the project's first load: the app's Sources list shows two entries. Use the base open for the first file.
- **Used by 76 workflows:** W01, W06, W08, W09, W13, W20, W21, W23, W31, W32, W44, W57, W58, W84, W85, W105, W129, W134, W135, W141, W152, W160, W181, W210, W231, W236, W237, W239, W242, W243, W244, W249, W250, W253, W254, W255, W258, W259, W262, W263, W270, W278, W280, W283, W284, W286, W290, W299, W301, W304, W313, W318, W322, W335, W345, W372, W402, W404, W406, W408, W412, W413, W414, W415, W416, W420, W421, W423, W424, W426, W437, W1084, W1162, W2000, W3096, W3114.

### open-a-csv-file

**Open a CSV file from the start page.** A CSV or TSV edge list opened with 'Open a file' loads at once with its roles guessed from the values; when the guess cannot find both ends, the table loads as nodes and the Data dock opens with a From/To picker.

- **UI path:** Start page > 'Open a file' > a .csv. Roles guessed (graphty/src/workspace/start/open.ts drawFirst, guess: 'values'); if not ready: Data place opens maximized with the ends picker.
- **Outcome checks:** counts equal the rows (edges) and distinct ends (nodes); for a file whose ends were not guessed: the dock is open on the From/To picker.
- **Variants:** edge list whose From/To are guessed (friends.csv); single table whose ends are not guessed (falls back to nodes, picker shown).
- **Status:** have.
- **Already proven by:** graphty/src/workspace/start/**tests**/open-doors.real-element.test.tsx; graphty/src/workspace/start/**tests**/open.coverage.real-element.test.tsx.
- **Prepared state (base-open):** This IS the base open for a workflow whose data is a plain edge-list CSV: upload it with 'Open a file' and wait for the Everything row.
- **Caveats:** The extractors wrote 'Open a file > Data page > set roles > Load' for most CSV steps. That is not what 'Open a file' does in source: it loads at once. A workflow that needs explicit roles uses load-tables-with-column-roles.
- **Used by 74 workflows:** W61, W73, W75, W154, W168, W180, W186, W187, W188, W189, W190, W191, W192, W195, W199, W201, W204, W245, W249, W251, W252, W256, W257, W259, W260, W265, W267, W269, W271, W294, W297, W302, W303, W306, W309, W341, W342, W343, W346, W347, W348, W359, W373, W374, W375, W376, W377, W378, W379, W380, W381, W382, W383, W384, W385, W386, W387, W388, W389, W390, W391, W392, W393, W394, W395, W396, W397, W398, W399, W400, W401, W1012, W2030, W3055.

### load-tables-with-column-roles

**Load tables with column roles on the Data page.** The Data page reads one or two tables, lets the user set each column's role (Key, From, To, Weight, Kind, Date or Time, Latitude, Longitude, X, Y, Z), the direction and what a higher weight means, and Load makes the graph those roles describe.

- **UI path:** Quick actions (Mod+K) > 'New from data...' (command data.new, graphty/src/workspace/start/commands.ts; neither the start page nor the main menu shows it, so confirm in the browser that Quick actions offers it from an open workspace) > Data page (graphty/src/workspace/data-page/DataPage.tsx) > drop or choose the file(s) > set roles per column > Directed / Undirected > Higher means > 'Load'.
- **Outcome checks:** counts equal what the roles imply (one edge per row, nodes = distinct ends or node rows); session.config.data.directed matches the choice; session.config.data.knownFields.edgeWeightMeaning matches 'Higher means'; a column given the Time, Kind, Latitude/Longitude or X/Y role is declared as such (session.time.field, session.data.kinds(), session.layout.locationColumns()).
- **Variants:** edge table (From, To, Weight); node table (Key); node table + edge table as two files (Unmatched ends: Leave out / Add); two-mode membership table; edge table with a Date/Time column; table with Latitude/Longitude; table with X/Y(/Z) positions (opens on Keep positions).
- **Status:** have.
- **Already proven by:** graphty/src/workspace/data-page/**tests**/DataPage.real-element.test.tsx (opens the page programmatically with openDataPage(store, { intent: 'new' }); the shared-step test must prove the way in itself); graphty/src/workspace/data-page/**tests**/DataPage.choices.real-element.test.tsx; graphty/src/workspace/data-page/**tests**/TimeSuggestion.real-element.test.tsx; no dry-run route yet: the shared-step test is new.
- **Prepared state (base-open + element-api):** Base open with the CSV through 'Open a file' (open-a-csv-file), then correct the roles through the element: const s = document.querySelector('graphty-element[aria-label="Graph drawing"]').session; const draft = await s.data.prepare({ config: { file }, name }, { guess: 'values' }); await draft.load({ mapping: <TableMapping with the roles>, directed, mode: 'replace' }). Or, simpler and closer to the app, build a project fixture (open-a-saved-project) from the loaded graph once. Direction and weight meaning after load: await s.config.set({ data: { directed: true } }); await s.config.set({ data: { knownFields: { edgeWeightMeaning: 'closer' } } }) (the calls graphty/src/workspace/data-place/Fields.tsx makes).
- **Caveats:** A replace-mode load through the API after the base open replaces the data but leaves the app's project name from the base open; the Data place reads the new load from project:changed. Preferred: a project fixture per dataset, generated once with the roles set, so every workflow on that dataset opens it with one upload.
- **Used by 315 workflows:** W05, W07, W09, W10, W11, W16, W18, W19, W22, W24, W26, W27, W28, W33, W34, W35, W36, W39, W46, W47, W49, W50, W51, W53, W54, W58, W59, W60, W62, W63, W64, W65, W66, W67, W68, W70, W71, W72, W73, W76, W77, W78, W79, W80, W81, W82, W83, W86, W87, W88, W89, W90, W91, W93, W94, W95, W96, W97, W98, W99, W100, W101, W102, W104, W106, W107, W108, W109, W110, W111, W112, W113, W114, W116, W117, W118, W119, W120, W121, W122, W123, W125, W126, W127, W130, W131, W133, W135, W136, W139, W140, W152, W153, W155, W157, W158, W159, W161, W162, W163, W164, W165, W166, W167, W169, W170, W171, W172, W174, W175, W176, W177, W178, W179, W182, W183, W184, W185, W186, W187, W188, W189, W193, W194, W195, W197, W199, W200, W201, W204, W205, W206, W207, W208, W209, W211, W212, W213, W214, W215, W216, W217, W219, W220, W221, W224, W226, W227, W228, W229, W230, W233, W234, W235, W240, W241, W244, W246, W247, W248, W249, W254, W255, W259, W266, W267, W268, W269, W270, W271, W272, W274, W275, W279, W288, W289, W291, W292, W293, W295, W298, W300, W302, W305, W307, W308, W310, W311, W314, W315, W316, W319, W320, W321, W323, W324, W325, W326, W327, W328, W329, W330, W331, W332, W333, W334, W335, W336, W337, W339, W340, W344, W346, W360, W361, W362, W363, W364, W365, W366, W367, W368, W369, W370, W371, W372, W373, W374, W375, W376, W377, W378, W379, W380, W381, W382, W383, W384, W385, W386, W387, W388, W389, W390, W391, W392, W393, W394, W395, W396, W397, W398, W399, W400, W401, W403, W405, W407, W409, W410, W411, W419, W422, W425, W427, W428, W429, W430, W431, W432, W433, W434, W435, W436, W438, W1006, W1042, W1054, W1060, W1090, W1096, W1120, W1126, W1132, W1138, W1139, W1156, W1157, W1158, W1159, W1162, W2006, W2036, W2037, W2038, W2066, W2072, W2096, W2097, W2098, W2099, W3006, W3048, W3049, W3050, W3054, W3056, W3057, W3058, W3066, W3078, W3079, W3080, W3102, W3103.

### read-the-data-page-preview

**Read the Data page preview.** Before Load, the Data page shows the detected format, the separator (and lets the user override it), each column's type and the first rows, and its footer says what Load will make.

- **UI path:** Quick actions (Mod+K) > 'New from data...' (from an open workspace) > choose the file > Data page: format mark, separator choice, column type glyphs, sample grid, footer counts.
- **Outcome checks:** the format mark names the file's format; the footer's node and edge counts equal what Load then makes (session counts after Load); changing the separator re-reads the columns.
- **Variants:** CSV; TSV; a CSV with a non-comma separator.
- **Status:** have.
- **Already proven by:** graphty/src/workspace/data-page/**tests**/DataPage.real-element.test.tsx (opens the page programmatically with openDataPage(store, ...); the shared-step test must prove the way in itself); graphty/src/workspace/source-steps/**tests**/PreviewTab.real-element.test.tsx.
- **Prepared state (api-read):** A read step: a workflow test that only needs the data loaded uses the base open; where a later check needs the preview's facts it reads them from the element: (await s.data.prepare(source)).report(choices) gives the LoadReport the footer shows.
- **Caveats:** Kept in the workflow when the workflow's deliverable is judging the data before loading it (first-look data assessment).
- **Used by 55 workflows:** W07, W14, W18, W32, W47, W59, W91, W97, W112, W113, W118, W120, W126, W131, W139, W163, W174, W175, W182, W184, W186, W188, W199, W201, W205, W206, W207, W208, W211, W215, W217, W224, W231, W233, W234, W236, W240, W291, W292, W293, W295, W335, W339, W367, W373, W380, W381, W388, W403, W411, W419, W425, W428, W431, W432.

### read-the-import-report

**Read the import report.** After a load, the Data page or Data place states rows read, nodes and edges made, and the unmatched ends left out or added.

- **UI path:** Data place > Sources > the source's line (rows read, 'Load makes' line, unmatched ends); the Data page footer before Load.
- **Outcome checks:** the numbers equal session.data.lastImport() (LoadReport) and session.data.loads().
- **Variants:** edge table with unmatched ends; two-file load (nodes + edges).
- **Status:** have.
- **Already proven by:** graphty/src/workspace/data-place/**tests**/DataPlaceSources.real-element.test.tsx; graphty/src/workspace/data-place/**tests**/SourceDetails.real-element.test.tsx.
- **Prepared state (api-read):** Read step: session.data.lastImport() and session.data.loads() give the same numbers to a workflow check.
- **Used by 24 workflows:** W08, W13, W14, W18, W19, W26, W90, W289, W291, W299, W302, W323, W435, W1054, W1084, W1120, W1158, W1162, W2000, W2036, W2072, W2097, W3048, W3066.

### fix-a-data-issue

**Fix a data issue.** A data issue graphty-element found on load (unknown edge end, repeated id, repeated edge, blank id, spelling variants, whitespace) is listed on the source's issues chip and in the Table dock, and applying a fix or Ignore clears it.

- **UI path:** Data place > Sources > the source's issues chip, or Table dock (Shift+T) > a column header warning / 'With issues' > a fix the issue offers ('Add nodes', 'Merge rows', 'Merge case', 'Trim') or 'Ignore'.
- **Outcome checks:** session.data.issues() no longer lists the issue (or lists it as ignored); the graph changed as the fix says (e.g. Add nodes: the missing ends are nodes now).
- **Variants:** Add nodes (unknown edge ends); Merge rows (repeated ids); merge (repeated edges); Merge case (case variants); Trim (whitespace); Ignore (the only choice for a blank id); keep-first is the default state of a repeated-id issue (issue.current), not a fix: check it, apply nothing; the issues chip lists unknown ends or missing times (read only, then a fix).
- **Status:** have.
- **Already proven by:** graphty/src/workspace/table/**tests**/IssueRows.real-element.test.tsx; graphty/src/workspace/data-place/**tests**/SourceIssues.real-element.test.tsx; graphty/src/workspace/data-page/**tests**/Repeats.real-element.test.tsx.
- **Prepared state (element-api):** After the base open: const s = document.querySelector('graphty-element[aria-label="Graph drawing"]').session; for (const issue of s.data.issues()) await s.data.fix(issue, '<fix code>') (graphty/src/workspace/table/IssuesList.tsx), or s.data.ignoreIssue(issue). Or ship a fixture file with the issue already fixed when the workflow only consumes clean data.
- **Caveats:** Fix codes are graphty-element's (FixCode); use the code the issue offers (issue.fixes, by issue.code), not the button word. 'ignore' is not a fix code: set an issue aside with s.data.ignoreIssue(issue). graphty-element raises no issue for a self-loop; hide self-loops with an 'Except self-loops' filter card instead. The case-variant check skips the id column. Two different spellings of one name are not an issue with a fix: merge them with merge-matching-nodes (s.data.mergeNodes).
- **Used by 109 workflows:** W18, W33, W49, W50, W51, W54, W59, W60, W61, W86, W91, W94, W96, W97, W100, W107, W108, W112, W116, W119, W123, W126, W130, W136, W140, W148, W157, W160, W167, W174, W176, W180, W182, W183, W185, W187, W188, W193, W194, W198, W199, W201, W204, W205, W206, W207, W208, W210, W212, W214, W215, W217, W219, W221, W224, W227, W228, W229, W230, W231, W233, W234, W235, W236, W237, W240, W241, W242, W244, W251, W253, W256, W257, W259, W260, W265, W266, W279, W291, W292, W293, W299, W300, W335, W337, W339, W361, W367, W380, W381, W384, W385, W386, W387, W388, W389, W398, W405, W407, W410, W413, W424, W429, W430, W433, W1084, W1139, W2006, W2072.

### paste-data

**Paste data.** Text on the clipboard (an edge list or a graph file) becomes a graph through the Sources '+' > 'Paste' (Mod+V).

- **UI path:** Data place > Sources '+' > 'Paste' (Mod+V) (graphty/src/workspace/data-place/AddSourceMenu.tsx; command data.add-paste).
- **Outcome checks:** counts equal the pasted rows.
- **Variants:** comma-separated edge list; a pasted web address of a graph file.
- **Status:** have.
- **Already proven by:** graphty/src/workspace/start/**tests**/open-doors.real-element.test.tsx.
- **Prepared state (base-open + element-api):** Prefer the base open with the same text saved as a fixture file; pasting is a way in, not state.
- **Caveats:** Playwright needs clipboard permission (context.grantPermissions(['clipboard-read','clipboard-write'])) for the shared-step test.
- **Used by 7 workflows:** W35, W196, W197, W198, W200, W203, W232.

### open-a-generated-graph

**Open a generated graph.** Generator... makes a seeded random graph (Erdos-Renyi, LFR benchmark, planted partition) whose size matches its parameters and is the same for the same seed.

- **UI path:** Two ways in. Start page: the 'Generate a graph' section > the card button named 'Generate a graph: <name>'. In a project: Data place > Sources '+' > 'Generator...' (opens the Samples dialog on its generators) > the generator's card > parameters and Seed > Open.
- **Outcome checks:** node count equals n; with the same seed two opens give the same edge list (session.data.edges()).
- **Variants:** Erdos-Renyi; LFR benchmark; planted partition.
- **Status:** have.
- **Already proven by:** graphty/src/workspace/start/**tests**/ProgramSamples.real-element.test.tsx.
- **Prepared state (base-open + element-api):** Into an open project: await s.data.generate('<generator name>', params, { mode: 'replace' }) (graphty/src/workspace/start/open.ts uses session.data.generate). For a fresh project, open any sample first, then generate with mode 'replace', or use a fixture.
- **Caveats:** Generator names are graphty-element's GENERATOR_DESCRIPTORS names (@graphty/graphty-element/catalog).
- **Used by 9 workflows:** W03, W37, W48, W69, W164, W234, W235, W1042, W3050.

### open-a-saved-project

**Open a saved project.** A .graphty.json project opened with 'Open a file' (or from Recent projects) restores its data, style layers, layout and pinned positions, results, filters, selection sets, cameras, tours and notes.

- **UI path:** Start page > 'Open a file' > a .graphty.json; or Start page / main menu > 'Recent projects' > an entry.
- **Outcome checks:** counts, layer names (session.styles.list()), runs (session.runs.list()), filter conditions (session.visibility.conditions), views (session.views), notes (session.notes.list()) equal what was saved.
- **Variants:** project file (version 1); project file version 2 (asks before it opens: graphty/src/workspace/project/saveV2.ts askOpenV2); Recent projects entry (browser-kept).
- **Status:** have.
- **Already proven by:** routes.mjs t50a-open-project-read-layer, t50b-open-project-read-layer; graphty/src/workspace/project/**tests**/Project.real-element.test.tsx; graphty/src/workspace/autosave/**tests**/ReopenOwn.real-element.test.tsx.
- **Prepared state (project-fixture):** This is the main prepared-state mechanism. A fixture is built ONCE by a builder script: base open, then the element-api calls of the other shared steps, then const saved = await document.querySelector('graphty-element[aria-label="Graph drawing"]').session.project.save({ format: 1 }); write saved.text to design/ui/studio/tool/files/<name>.graphty.json. A workflow test opens it with one upload (as t50a does) and starts walking. Version 1 opens without a question; version 2 asks first (askOpenV2), so fixtures are saved with format: 1 unless they need a version-2-only part.
- **Caveats:** A fixture goes stale when the project format or a default changes: the builder script must be rerun, and a test that opens a fixture should first check its counts and layer names so a stale fixture fails loudly. A fixture saved with format: 1 has no stored results, so opening it reruns its runs. A fixture that needs finished results is saved with { format: 2, results: true } and opened through the version-2 question (askOpenV2), which the walk then answers.
- **Used by 18 workflows:** W15, W31, W35, W92, W103, W128, W152, W155, W158, W159, W163, W164, W165, W166, W167, W171, W202, W1018.

### load-from-a-network-source

**Load from a network source.** Network data... connects to a graph server or web API (SPARQL, Neo4j or Memgraph Cypher, Gremlin, NDEx, OpenAlex or another REST source), Test reports what the query returns, and Load brings at most Limit items, marking the source 'capped' when the server had more.

- **UI path:** Start page 'Open network data' or Sources '+' > 'Network data...' (graphty/src/workspace/server) > source type > address and query > Limit > 'Test' > 'Load'.
- **Outcome checks:** counts equal the mock server's answer (up to Limit); session.data.sources() lists the network source; a capped load is marked capped.
- **Variants:** SPARQL; Cypher (Neo4j / Memgraph); Gremlin; NDEx; REST (OpenAlex).
- **Status:** partial (needs a local mock server per protocol in tests; no real servers in CI).
- **Already proven by:** graphty/src/workspace/server/**tests**/ServerForm.real-element.test.tsx; graphty/src/workspace/server/**tests**/ServerFormPaths.real-element.test.tsx; graphty/src/workspace/start/**tests**/NetworkStart.real-element.test.tsx.
- **Prepared state (base-open + element-api):** Playwright page.route() answers the server's address with a canned response (allowed in a prepare phase, not in a walk), then, as graphty/src/workspace/server/ServerForm.tsx does: const s = document.querySelector('graphty-element[aria-label="Graph drawing"]').session; when the source needs sign-in, first await document.querySelector('graphty-element[aria-label="Graph drawing"]').credentials.remember({ source, endpoint }, credential); then await s.data.import({ source: '<network source id from listSources()>', config: { <endpoint param>: <mocked URL>, ... }, name }, { mode: <'merge' when a source already exists> }). For a workflow that only consumes the loaded graph, a fixture file with the same nodes and edges is enough.
- **Caveats:** A graph loaded from a file is not a network source: Expand... and Refresh are offered only on a source loaded from a network source, so workflows that expand or refresh must prepare through s.data.import of a network source against the mocked address. s.data.connect is not a network load: it turns each row of a loaded source into an edge to the node a field names (a join step).
- **Used by 25 workflows:** W13, W55, W105, W110, W132, W137, W138, W142, W143, W144, W146, W147, W148, W150, W151, W171, W182, W281, W282, W296, W301, W312, W437, W1013, W3024.

### expand-a-node-from-a-network-source

**Expand a node from a network source.** On a node from a network source, Expand... (or double-click) fetches its neighbors with Depth, Direction and Limit, shows '+N on the server' first, and Collapse takes them back.

- **UI path:** Right-click a node > 'Expand...' (graphty/src/workspace/server/commands.ts) > Depth, Direction, Limit > Expand; double-click a node; node menu > Collapse.
- **Outcome checks:** new nodes and edges equal the mock server's neighbors; Collapse returns the counts to before.
- **Variants:** Expand... with depth 1; double-click; Collapse; read '+N on the server'.
- **Status:** partial (mock server needed).
- **Already proven by:** graphty/src/workspace/server/**tests**/ServerReopen.real-element.test.tsx.
- **Prepared state (element-api):** await s.data.expand([nodeId], { depth, direction, limit }) on a connected source with page.route() answering.
- **Caveats:** Only after load-from-a-network-source prepared through s.data.import of a network source.
- **Used by 24 workflows:** W55, W105, W110, W132, W138, W142, W143, W144, W146, W147, W150, W151, W258, W262, W263, W267, W268, W281, W284, W296, W301, W437, W1013, W3024.

### refresh-a-network-source

**Refresh or load more from a network source.** Refresh re-reads a network or web-address source and applies the difference as one change ('+N -M, K changed'); Load more fetches the next page of a capped source.

- **UI path:** Data place > Sources > the source's menu > 'Refresh' / 'Load more'.
- **Outcome checks:** counts change by the receipt's numbers; node ids kept across the refresh.
- **Variants:** Refresh; Load more; read the capped mark.
- **Status:** partial (mock server needed).
- **Already proven by:** graphty/src/workspace/project/**tests**/WebAddresses.real-element.test.tsx.
- **Prepared state (element-api):** Refresh: await s.data.refresh(load) with the mock answering a changed result; Load more: await s.data.more({ load: source.loadKey }) (graphty/src/workspace/data-place/commands.ts).
- **Caveats:** Needs the network source prepared through s.data.import of a network source (load-from-a-network-source).
- **Used by 11 workflows:** W105, W122, W132, W142, W147, W151, W282, W301, W312, W325, W333.

### add-a-second-source

**Add a second source.** With a graph open, Sources '+' > File... adds another file; with the source-steps experiment it arrives staged in the Sources list and is drawn as its own nodes until joined.

- **UI path:** Data place > Sources '+' ('data.add-file' File...) > choose the file; staged entry in the Sources list (experiment source-steps).
- **Outcome checks:** session.data.sources() (or staged()) lists both sources; with source-steps: the new source's nodes are drawn and counted separately.
- **Variants:** second CSV table; second graph file.
- **Status:** have (staged behavior behind ?features=source-steps).
- **Already proven by:** graphty/src/workspace/source-steps/**tests**/StagedSources.real-element.test.tsx; graphty/src/workspace/data-place/**tests**/DataPlaceSources.real-element.test.tsx.
- **Prepared state (element-api):** With source-steps on, as graphty/src/workspace/start/open.ts takeIn does: const key = await s.data.stage({ config: { file }, name }, { guess: 'values' }); await s.data.add(key); (a staged-only source is left waiting and is not in the graph). Without the experiment the UI opens the join screen; await s.data.import({ config: { file }, name }, { mode: 'merge' }) stands for that screen's choice to add the file as a separate source, not for a join.
- **Caveats:** Which path the app takes depends on the experiment; the prepared call must match the experiment the workflow test runs with.
- **Used by 64 workflows:** W13, W24, W61, W69, W75, W89, W90, W123, W125, W126, W127, W130, W131, W135, W137, W140, W142, W143, W152, W154, W155, W158, W159, W161, W167, W168, W170, W172, W174, W176, W179, W187, W189, W198, W199, W200, W201, W204, W206, W209, W241, W242, W243, W244, W250, W251, W252, W253, W256, W257, W259, W260, W265, W267, W292, W296, W309, W314, W434, W1012, W1042, W1060, W2006, W2072.

### join-columns-onto-nodes

**Join a table's columns onto nodes.** In the join workspace a second table's columns attach to existing nodes by a key column, with matched and unmatched counts.

- **UI path:** Data place > Join '+' (Shift+J) or the staged source's Join > key column on each side > 'Fields of <table> on nodes' > Done.
- **Outcome checks:** each matched node record carries the joined columns; the matched / unmatched counts equal session.data.matchCounts(...).
- **Variants:** one key, all matched; some unmatched (left out); one-to-many (repeated keys reduced to a list or a count).
- **Status:** partial (join workspace changes in open PRs 10393 and 10427 are not on master).
- **Already proven by:** graphty/src/workspace/join/**tests**/JoinScreen.real-element.test.tsx; graphty/src/workspace/source-steps/**tests**/JoinWorkspace.real-element.test.tsx; graphty/src/workspace/source-steps/**tests**/JoinOutcomes.real-element.test.tsx.
- **Prepared state (element-api):** After the base open: await s.data.import(second, { mode: 'merge', join: { keys: [{ file: '<column in the table>', graph: '<node path>' }], columns: [...] } }). Take the key pairs from the draft's suggestJoin() when unsure. JoinChoices has no 'on' field.
- **Caveats:** s.data.editJoin only edits a join that already exists: on a table that was not loaded as a join it throws E_SOURCE_UNKNOWN, so it cannot be the first prepared call. A one-to-many join (a key repeated in the table) reduces the repeated rows with aggregate (for example a list or a count per column); unmatched rows are read from the join report (notInGraph), not from s.data.issues(). JoinChoices names graphty-element's join type and keys; read the shape from session.data.editJoinReport before relying on it.
- **Used by 118 workflows:** W06, W08, W09, W10, W11, W13, W16, W18, W20, W22, W26, W27, W47, W49, W50, W51, W53, W54, W57, W59, W61, W69, W89, W90, W123, W125, W127, W131, W135, W137, W157, W158, W175, W186, W187, W188, W189, W190, W191, W192, W194, W195, W197, W198, W200, W201, W203, W205, W206, W207, W210, W211, W212, W214, W215, W216, W217, W221, W224, W227, W228, W230, W233, W236, W237, W240, W241, W242, W243, W244, W250, W251, W252, W253, W256, W257, W259, W260, W263, W265, W267, W268, W269, W272, W292, W296, W300, W301, W323, W339, W346, W361, W363, W364, W365, W369, W375, W376, W377, W393, W394, W396, W401, W405, W412, W419, W432, W438, W1006, W1054, W1090, W1126, W1157, W1158, W2000, W2037, W3006, W3066.

### merge-matching-nodes

**Merge matching nodes from two sources.** A join of type 'Merge <B> nodes into <A>' makes nodes that share a key one node, resolves 'Both have' cells by a chosen rule, and keeps each edge's source.

- **UI path:** Join workspace > join type 'Merge ... into ...' > key > 'Both have' rule > Before / After > Done.
- **Outcome checks:** node count = A + B - matched; a merged node's value follows the Both-have rule; edges keep their source (session.data.lineage).
- **Variants:** alias / synonym table; two versions of a network; spelling variants via the Table's duplicate fix.
- **Status:** partial (source-steps experiment; join workspace PRs 10393 and 10427 open).
- **Already proven by:** graphty/src/workspace/source-steps/**tests**/JoinCardChoices.real-element.test.tsx; graphty/src/workspace/source-steps/**tests**/JoinOutcomes.real-element.test.tsx.
- **Prepared state (element-api):** await s.data.merge(<SourceMergeOptions>) or s.data.editJoin(source, { type: merge ... }); for duplicates within one source: s.data.mergeNodes(ids).
- **Caveats:** Merge changes node ids; a workflow that later finds a node by name must use the merged node's name. s.data.mergeNodes throws E_UNSUPPORTED under the source-steps experiment (?features=source-steps); merge with the experiment off, save, and reopen with it on when a workflow needs both.
- **Used by 55 workflows:** W13, W61, W90, W95, W97, W98, W102, W105, W106, W107, W110, W118, W163, W171, W174, W180, W182, W187, W189, W198, W199, W200, W201, W204, W205, W206, W214, W217, W227, W228, W230, W233, W234, W241, W250, W260, W263, W265, W281, W294, W297, W309, W314, W332, W346, W348, W361, W367, W435, W438, W1012, W1090, W2097, W3078, W3080.

### join-an-edge-table

**Join an edge table between existing nodes.** A second table whose rows name two existing nodes becomes edges between them; parallel rows for the same pair can fold into one edge with Count, Sum, Min or Max.

- **UI path:** Join workspace > edge table > From and To keys > Edges: 'Per row' or 'Per pair' (Count / Sum / Min / Max) > Done.
- **Outcome checks:** edge count = rows (per row) or distinct pairs (per pair); a folded edge's value equals the sum / count of its rows.
- **Variants:** per row; per pair with Sum; per pair with Count; union of two networks.
- **Status:** partial (per-pair folding needs the source-steps experiment).
- **Already proven by:** graphty/src/workspace/source-steps/**tests**/JoinTables.real-element.test.tsx.
- **Prepared state (element-api):** await s.data.import(edgeTable, { mode: 'merge', join: <JoinChoices with edges per pair and aggregate> }). To fold repeated rows of a table that is already the loaded edge table, load it with graphty-element's load setting data.knownFields.repeatedEdges ('keep' | 'first' | 'last' | 'sum' | 'min' | 'max' | 'error'). The app never sets it, but it gives the same folded edge without the UI.
- **Used by 23 workflows:** W18, W24, W28, W86, W95, W97, W98, W105, W113, W118, W120, W126, W142, W143, W217, W230, W236, W369, W433, W1060, W1090, W1096, W3056.

### project-shared-value-edges

**Project a membership table into edges.** A two-mode membership table becomes one-mode edges: 'Edge between <items> sharing <field>' (or 'Node per <field>'), with Minimum shared and a cap on nodes per value; the edge weight counts shared values.

- **UI path:** Join workspace > join type 'Edge between X sharing <field>' > Minimum shared > Max nodes per value > Done.
- **Outcome checks:** an edge exists exactly between items sharing at least Minimum values; its weight equals the number shared.
- **Variants:** Minimum shared 1; Minimum shared 2 with a per-value cap.
- **Status:** partial (source-steps experiment).
- **Already proven by:** graphty/src/workspace/source-steps/**tests**/FoundingExample.real-element.test.tsx; graphty/src/workspace/source-steps/**tests**/JoinOutcomes.real-element.test.tsx.
- **Prepared state (element-api):** await s.data.editJoin(source, <JoinChoices for edge-between sharing>) after staging the membership table; or a fixture holding the projected graph when the workflow only consumes it.
- **Caveats:** Only workflows that study the projection itself keep this step in the UI.
- **Used by 37 workflows:** W28, W75, W93, W94, W100, W101, W102, W106, W107, W119, W127, W128, W172, W175, W179, W181, W188, W191, W205, W206, W209, W212, W214, W228, W234, W236, W294, W297, W311, W434, W435, W1138, W2006, W2072, W3054, W3079, W3080.

### split-a-multi-value-column

**Split a multi-value column.** A cell holding several values ('a;b;c') becomes one node or edge per value through the join card 'Node per <field>' with a Split delimiter.

- **UI path:** Join workspace > 'Node per <field>' > Split on ';' > Done.
- **Outcome checks:** one node per distinct value; one edge per (row, value) pair.
- **Variants:** Split on ';'; Split on '|'.
- **Status:** partial (source-steps experiment).
- **Already proven by:** graphty/src/workspace/source-steps/**tests**/JoinCardChoices.real-element.test.tsx.
- **Prepared state (element-api):** await s.data.editJoin(source, <JoinChoices node per value with split>).
- **Used by 7 workflows:** W130, W140, W294, W297, W361, W367, W368.

### compare-before-and-after

**Compare before and after a join.** Before a join or a replace is committed, the Before / After switch (B) in the join workspace header previews the graph before and after the draft, and the key lists merged, new, removed and changed items.

- **UI path:** Join workspace header (Shift+J, or 'Replace with file...' on a source): 'Before / After' switch (key B) > Done commits (graphty/src/workspace/source-steps).
- **Outcome checks:** the Before view's counts equal the counts before the join; After's equal the joined graph; the merged/new/removed/changed counts equal graphty-element's join report.
- **Variants:** after a merge; after a replace.
- **Status:** partial (source-steps experiment).
- **Already proven by:** graphty/src/workspace/source-steps/**tests**/JoinWorkspace.real-element.test.tsx.
- **Prepared state (element-api):** Nothing to prepare for the switch itself: it exists only while a join or replace draft is open and uncommitted, so a join committed through the element API leaves nothing to flip. A workflow whose deliverable is the comparison prepares the tables (base open, add-a-second-source) and walks the join or replace up to Done.
- **Caveats:** A merge join never removes rows and keeps the first source's values, so a comparison that needs removed items uses the replace variant ('Replace with file...').
- **Used by 28 workflows:** W24, W53, W57, W187, W189, W198, W199, W200, W201, W204, W214, W220, W224, W226, W227, W229, W233, W236, W245, W248, W250, W253, W259, W260, W268, W294, W309, W432.

### replace-a-source-with-a-file

**Replace a source with a newer file.** A source's menu > Replace with file... re-reads a same-layout file with the saved column roles, keeps node ids, and reports '+N added, -M removed, K changed'.

- **UI path:** Data place > Sources > the source's '...' menu > 'Replace with file...' > choose the file > receipt (graphty/src/workspace/replace/commands.ts).
- **Outcome checks:** counts equal the new file's; ids of unchanged rows kept; the receipt's numbers equal the difference.
- **Variants:** same layout, rows added and removed; replace then rerun stale results.
- **Status:** have.
- **Already proven by:** graphty/src/workspace/replace/**tests**/Replace.real-element.test.tsx; graphty/src/workspace/data-page/**tests**/Replace.real-element.test.tsx.
- **Prepared state (element-api):** The app's replaceWith (graphty/src/workspace/replace/commands.ts) drives the element's source replacement; prepare by opening the newer file as the base open when the workflow does not study the change itself.
- **Caveats:** Results computed before a replace become stale; see rerun-a-stale-result.
- **Used by 27 workflows:** W18, W65, W81, W98, W100, W107, W174, W182, W201, W205, W206, W240, W248, W250, W278, W283, W298, W320, W323, W430, W432, W1018, W1138, W2006, W2097, W2099, W3057.

### select-by-source

**Select or filter the nodes of one source.** A source's menu > Select nodes selects exactly the nodes that came from that source.

- **UI path:** Data place > Sources > an entry's menu > 'Select nodes' (graphty/src/workspace/data-place/commands.ts).
- **Outcome checks:** session.selection.nodes equals the nodes whose lineage names that source.
- **Variants:** Select nodes; a filter step on source.
- **Status:** have.
- **Already proven by:** graphty/src/workspace/data-place/**tests**/SourceRowMenu.real-element.test.tsx; graphty/src/workspace/data-place/**tests**/SourceCondition.real-element.test.tsx.
- **Prepared state (element-api):** The app's exact call (graphty/src/workspace/data-place/filterCards.ts selectRule): const key = s.data.sources()[i].key; await s.selection.apply({ scope: { define: { kind: 'rule', where: { kind: 'source', sources: [key], side: 'nodes' }, reading: 'clipped' } } }, 'replace', { cause: 'user' }).
- **Used by 16 workflows:** W90, W96, W97, W102, W103, W105, W107, W118, W211, W213, W217, W230, W293, W314, W1012, W1042.

## Fields and graph settings

### declare-a-field-role

**Declare a field role in Fields.** Data place > Fields '+' declares a column as Time (with an optional End), Kind, Latitude/Longitude, or X/Y/Z, and the app turns on what that role enables (the Timeline, kinds in filters, the Map layout, Keep positions).

- **UI path:** Data place > Fields > Nodes or Edges '+' > Time (End) / Kind / Latitude / Longitude / X / Y / Z.
- **Outcome checks:** Time: session.time.field names the column and the Timeline dock opens; Kind: session.data.kinds() lists its values; Latitude/Longitude: session.layout.locationColumns() names them; X/Y: Keep positions places nodes at the column values.
- **Variants:** Time; Time with End; Kind (edges); Kind (nodes); Latitude and Longitude; X / Y / Z.
- **Status:** have.
- **Already proven by:** graphty/src/workspace/data-place/**tests**/Fields.real-element.test.tsx; graphty/src/workspace/time/**tests**/Timeline.real-element.test.tsx; graphty/src/workspace/layout/**tests**/LocationMap.real-element.test.tsx.
- **Prepared state (element-api):** Time: await s.time.setField({ edges: <TimeSource> }, { asDates: true }) (graphty/src/workspace/time/timeActions.ts). Kind, location and position roles: s.data.declare(column, <MeasurementDeclaration>) / s.data.declareType(...) as the Fields '+' menu does; or load the file with these roles already set (load-tables-with-column-roles) and save a fixture.
- **Caveats:** Opening the Timeline dock is app state (store), not element state: a prepared time field does not open the dock. A workflow that then uses the Timeline opens it with 'Timeline' (T) in its walk.
- **Used by 117 workflows:** W06, W07, W09, W16, W19, W32, W33, W36, W46, W52, W60, W61, W63, W64, W65, W67, W68, W70, W72, W76, W77, W83, W85, W87, W89, W93, W94, W95, W96, W98, W99, W100, W101, W102, W105, W106, W109, W111, W112, W113, W114, W118, W120, W121, W122, W127, W133, W142, W143, W152, W154, W155, W158, W159, W161, W162, W165, W172, W175, W178, W179, W184, W188, W191, W195, W209, W210, W226, W227, W267, W269, W272, W281, W302, W303, W304, W305, W306, W307, W308, W310, W311, W312, W319, W321, W322, W324, W328, W330, W331, W332, W367, W380, W381, W382, W383, W384, W385, W386, W387, W388, W389, W390, W394, W397, W398, W410, W419, W2038, W2066, W2072, W3006, W3048, W3049, W3057, W3079, W3080.

### set-graph-direction

**Set the graph's direction.** Fields > Direction (or the Data page footer) switches the graph between directed and undirected, and later paths, degrees and the overview follow.

- **UI path:** Data place > Fields > Direction: Directed / Undirected (graphty/src/workspace/data-place/Fields.tsx); Data page footer before Load.
- **Outcome checks:** session.config.data.directed equals the choice; session.data.statistics().directedness follows.
- **Variants:** Directed; Undirected.
- **Status:** have.
- **Already proven by:** graphty/src/workspace/data-place/**tests**/Fields.real-element.test.tsx.
- **Prepared state (element-api):** await s.config.set({ data: { directed: true | false } }).
- **Used by 32 workflows:** W03, W11, W18, W26, W61, W62, W63, W65, W66, W70, W71, W73, W186, W187, W190, W197, W198, W201, W203, W204, W291, W374, W378, W381, W383, W387, W389, W398, W399, W400, W423, W1096.

### set-edge-weight-meaning

**Set what a higher edge weight means.** Fields > the weight field > Higher means: Closer, Farther or Capacity; paths and community runs read it, and a run's Made with names it.

- **UI path:** Data place > Fields > the weight row > 'Higher means' (graphty/src/workspace/data-place/Fields.tsx); Data page 'Higher means'.
- **Outcome checks:** session.config.data.knownFields.edgeWeightMeaning equals the choice; a later run's record (run.record / Made with) names it.
- **Variants:** Closer; Farther; Capacity.
- **Status:** have.
- **Already proven by:** graphty/src/workspace/data-place/**tests**/Fields.real-element.test.tsx.
- **Prepared state (element-api):** await s.config.set({ data: { knownFields: { edgeWeightMeaning: 'distance' | 'strength' | 'capacity' } } }) (UI Farther = 'distance', Closer = 'strength', Capacity = 'capacity').
- **Caveats:** Set it before preparing runs that read weights, or the runs read the unset default.
- **Used by 14 workflows:** W03, W05, W39, W40, W41, W62, W64, W70, W71, W220, W235, W236, W1006, W1138.

## Analysis

### run-an-algorithm

**Run an algorithm from Analyze.** Analyze (Shift+A) lists the algorithm under its heading; its settings and Run produce a finished result with a value on every node (or a group per node), listed in Data place > Calculated, with its layer (a grouping run's groups each a layer in a folder named after it).

- **UI path:** Toolbar 'Analyze' (Shift+A) > type the name > Enter > settings > 'Run <name>' (routes.mjs analyze). Headings: Rank nodes and edges, Find groups, Find paths and edge sets, Measure the graph (graphty/src/workspace/analyze/words.ts).
- **Outcome checks:** session.runs.list() has a finished run of that algorithm; session.results.has(run) and every node carries the result value (or group); Calculated lists it; a grouping run made one layer per group in a folder named after the algorithm.
- **Variants:** Degree; Betweenness; Closeness; PageRank; Eigenvector; HITS; Katz; Louvain; Leiden; Label propagation; Girvan-Newman; Markov clustering; Connected components; Core number; Clustering coefficient; Link prediction; Articulation points; Bridges; Minimum spanning tree; Run all under a heading; PENDING: Walktrap and Infomap (no such algorithm in graphty-element).
- **Status:** have (the named variants); Walktrap and Infomap missing.
- **Already proven by:** routes.mjs t46a, t46b, t47a, t47b, t48a, t48b (Louvain); graphty/src/workspace/analyze/**tests**/RunAll.real-element.test.tsx; graphty/src/workspace/analyze/**tests**/GroupsAsLayers.real-element.test.tsx; graphty/src/workspace/toolbar/**tests**/PaletteAlgorithms.real-element.test.tsx.
- **Prepared state (element-api):** const run = s.runs.start('<key>', params, { style: { name: '<the app name>', groups: 'layers', groupName: ({ rank, taken }) => <'Group N' as graphty/src/workspace/analyze/run.ts groupLayerName>, groupPalettes: s.catalog.palettes().filter((p) => p.kind === 'categorical' && p.colors.length > 2).map((p) => p.id) } }); await run; Keys: degree, betweenness, closeness, pagerank, eigenvector, hits, katz, louvain, leiden, label-propagation, girvan-newman, markov-clustering, components, k-core (Core number), clustering-coefficient, link-prediction, articulation-points, bridges, kruskal (Minimum spanning tree). Settings go in params, the second argument, and only settings the algorithm declares: s.runs.start refuses any other with E_UNKNOWN_OPTION. A seed goes in the third argument, the start options (s.runs.start(key, params, { seed: 1, style })), or in params.randomSeed for an algorithm that declares it (Leiden, label propagation). Louvain has no seed setting. Weighting comes from the declared Weight column: leave weight out to use it, pass weight: null for an unweighted run.
- **Caveats:** The app's Run passes a style (layer name, a folder of 'Group N' layers, group palettes) and params from paramsFor(); a bare s.runs.start(key) makes differently named layers. A workflow whose walk clicks 'Louvain Group ...' rows must prepare with the same style option, or open a fixture saved after a UI run. The workspace element reads the working graph (workingGraph): a run prepared after a filter runs on what the filter shows. Prepare runs and filters in the order the workflow means. Starting the same algorithm with the same settings returns the run that already exists. To compare two runs of one setup, copy the first run's values and call run.rerun(), rather than starting it again.
- **Used by 268 workflows:** W01, W02, W03, W04, W05, W06, W07, W09, W10, W11, W14, W15, W16, W17, W19, W21, W22, W23, W24, W25, W26, W28, W30, W31, W32, W34, W35, W36, W37, W38, W39, W40, W41, W42, W43, W44, W45, W46, W47, W48, W49, W50, W51, W52, W53, W54, W55, W56, W58, W59, W60, W61, W62, W63, W65, W66, W70, W71, W75, W77, W82, W84, W85, W86, W88, W90, W91, W92, W93, W94, W97, W98, W102, W104, W105, W106, W107, W109, W112, W113, W118, W119, W125, W127, W128, W129, W130, W136, W140, W141, W142, W143, W146, W148, W153, W154, W155, W156, W157, W159, W160, W162, W163, W164, W166, W167, W170, W171, W172, W175, W176, W177, W178, W181, W182, W183, W184, W186, W187, W188, W189, W190, W191, W192, W193, W194, W195, W197, W198, W199, W200, W201, W204, W205, W206, W207, W208, W209, W210, W211, W212, W213, W214, W215, W217, W219, W220, W224, W226, W227, W228, W229, W231, W232, W233, W234, W235, W236, W237, W238, W239, W240, W241, W242, W244, W245, W246, W247, W249, W251, W252, W253, W254, W255, W256, W257, W260, W263, W265, W266, W270, W271, W274, W275, W282, W283, W285, W290, W293, W295, W297, W298, W299, W303, W304, W306, W307, W309, W310, W311, W313, W315, W316, W317, W319, W326, W331, W333, W334, W335, W336, W337, W361, W363, W364, W373, W377, W379, W384, W387, W389, W392, W396, W397, W402, W403, W404, W405, W408, W410, W411, W412, W413, W414, W417, W419, W430, W431, W432, W433, W434, W435, W436, W438, W1006, W1054, W1060, W1126, W1132, W1138, W1139, W1156, W2000, W2006, W2036, W2037, W2072, W2096, W2097, W2098, W3006, W3048, W3049, W3058, W3080, W3102, W3103, W3114.

### read-a-result-in-the-inspector

**Read a result in the inspector.** Opening a finished result from Data place > Calculated shows its summary, distribution histogram and Top 10 (for a ranking) or group sizes, members and over-represented values (for a grouping), and what it ran over and when.

- **UI path:** Data place > Calculated > the result (or its layer in the style tree) > inspector; a group: the group's layer or row.
- **Outcome checks:** Top 10 names equal the 10 highest values session.results.get(run) holds; group sizes equal the result's group sizes; over-represented values are listed for a group; the distribution histogram's bar counts sum to the number of nodes carrying the result, and its range equals the result's minimum and maximum.
- **Variants:** ranking result (Top 10, histogram); grouping result (sizes, members, over-represented values); result scope (showing / whole graph); histogram of a data column on a condition or filter card (Which nodes / Which edges > Add a condition > the column).
- **Status:** have.
- **Already proven by:** graphty/src/workspace/inspector/**tests**/RunValues.real-element.test.tsx; graphty/src/workspace/inspector/**tests**/GroupProfile.real-element.test.tsx; graphty/src/workspace/data-place/**tests**/ResultActions.real-element.test.tsx.
- **Prepared state (api-read):** Read step: workflow checks read session.results.get(run) and session.runs.get(id).scope directly. The UI read stays in a workflow whose deliverable is what the reader learns there (profiling communities).
- **Used by 82 workflows:** W01, W03, W04, W16, W21, W23, W30, W32, W36, W37, W38, W41, W42, W49, W51, W52, W56, W58, W61, W66, W71, W75, W86, W94, W118, W119, W120, W126, W128, W130, W141, W142, W148, W153, W155, W162, W164, W170, W172, W176, W181, W186, W187, W189, W190, W191, W199, W207, W208, W210, W211, W212, W215, W229, W241, W245, W247, W249, W253, W254, W257, W260, W290, W295, W306, W309, W319, W373, W377, W384, W387, W389, W405, W425, W1054, W1060, W1126, W2036, W3006, W3048, W3049, W3080.

### copy-a-methods-record

**Copy a result's methods record.** A result's menu copies its methods text (algorithm, settings, seed, counts), or the same as JSON, a command, TSV rows or member ids.

- **UI path:** Data place > Calculated > 'More for <name>' > 'Copy methods text' / 'Copy as JSON' / 'Copy as command' / 'Copy as TSV' / 'Copy member ids' (graphty/src/workspace/data-place/resultItems.ts).
- **Outcome checks:** the clipboard text names the algorithm, its params and seed as run.record holds them.
- **Variants:** Copy methods text; Copy as JSON; Copy as command; Copy as TSV; Copy member ids.
- **Status:** have.
- **Already proven by:** graphty/src/workspace/data-place/**tests**/ResultActions.real-element.test.tsx.
- **Prepared state (api-read):** Read step: the run's record (s.runs.get(id).record) is what the copy writes; a workflow that hands the text on reads it there.
- **Caveats:** The shared-step test needs clipboard permission in the browser context.
- **Used by 61 workflows:** W03, W04, W08, W15, W25, W26, W37, W38, W39, W42, W43, W50, W51, W52, W53, W54, W56, W58, W62, W92, W105, W118, W119, W130, W140, W141, W157, W164, W188, W209, W232, W234, W238, W239, W244, W245, W246, W252, W256, W257, W307, W313, W321, W337, W377, W403, W404, W410, W411, W432, W433, W438, W1054, W1126, W2036, W2037, W2097, W2098, W3058, W3066, W3114.

### combine-results-into-a-score

**Combine results into a score.** Combine into a score... makes a weighted-sum column from finished results, usable by styles and filters.

- **UI path:** Data place > Calculated > 'More for <name>' > 'Combine into a score...' > weights > name > Create (graphty/src/workspace/data-place/ScoreDialog.tsx).
- **Outcome checks:** the new column exists and each node's value equals the weighted sum of the chosen results (as graphty-element normalizes them).
- **Variants:** two results, equal weights; three results, unequal weights.
- **Status:** have (result columns only, not data columns).
- **Already proven by:** graphty/src/workspace/data-place/**tests**/ResultActions.real-element.test.tsx.
- **Prepared state (element-api):** await s.data.deriveScore('<name>', [{ path: s.results.path(runA), weight: 1 }, ...], { kind: 'node' }).
- **Used by 38 workflows:** W10, W11, W23, W24, W37, W39, W41, W66, W104, W119, W128, W177, W188, W212, W214, W215, W220, W226, W228, W229, W245, W247, W257, W266, W268, W271, W274, W285, W290, W315, W336, W411, W419, W430, W432, W434, W436, W1132.

### find-a-path

**Find a shortest path.** The Path form (P) finds a shortest path From one node To another, optionally following direction and weight, paints it as a route layer and lists its nodes in order.

- **UI path:** 'Path between...' (key P) > From > To > Follow > Weight > 'Find path' (graphty/src/workspace/analyze/PathForm.tsx).
- **Outcome checks:** the route's nodes equal graphty-element's shortest-path result for the same ends; a route layer exists and the inspector lists the nodes in order.
- **Variants:** unweighted; weighted (reads weight meaning); directed (Follow).
- **Status:** have.
- **Already proven by:** graphty/src/workspace/analyze/**tests**/PathForm.real-element.test.tsx; graphty/src/workspace/inspector/**tests**/PathRun.real-element.test.tsx.
- **Prepared state (element-api):** s.runs.start('shortest-path', { source, target, ... }, { style: { name: 'Shortest path' } }).
- **Caveats:** Pass the params the Path form passes; read them from PathForm.tsx when writing the prepare.
- **Used by 70 workflows:** W05, W07, W08, W16, W34, W39, W40, W56, W72, W80, W83, W89, W95, W96, W105, W108, W109, W111, W112, W114, W120, W133, W140, W141, W142, W151, W156, W177, W183, W185, W192, W196, W198, W202, W205, W206, W216, W219, W220, W221, W230, W232, W239, W244, W255, W256, W258, W259, W262, W263, W267, W269, W308, W315, W320, W327, W332, W341, W362, W378, W413, W415, W423, W429, W431, W433, W1090, W1157, W1158, W3102.

### find-every-route

**Find every route between two nodes.** Analyze > Every route between two selected nodes lists every simple route up to a maximum length and counts the routes through each node and edge.

- **UI path:** Select two nodes > Analyze > 'Every route' > longest route, cap > Run.
- **Outcome checks:** the routes equal graphty-element's all-paths result for the same ends and cap.
- **Variants:** max length 3; with a cap that truncates.
- **Status:** have.
- **Already proven by:** none: no existing test covers Every route; the shared-step test is new.
- **Prepared state (element-api):** await s.selection.apply({ nodes: [a, b] }, 'replace'); s.runs.start('all-paths', { ... }, { style: { name: 'Every route' } }).
- **Used by 27 workflows:** W05, W34, W40, W56, W78, W81, W84, W85, W105, W108, W109, W114, W120, W140, W143, W183, W197, W198, W230, W244, W255, W258, W262, W263, W308, W320, W423.

### simulate-removing-nodes

**Simulate removing nodes.** Select nodes > Simulate removing reports, without changing the graph, how the graph's connected pieces change (Removal impact, edge direction ignored), and adds a highlight layer.

- **UI path:** Select nodes > 'Simulate removing' (graphty/src/workspace/analyze/commands.ts) > inspector result.
- **Outcome checks:** the graph's counts are unchanged; the reported cut-off nodes equal graphty-element's removal-impact result: the largest surviving piece is kept and every other survivor counts as cut off.
- **Variants:** one node; several nodes; edges.
- **Status:** have.
- **Already proven by:** graphty/src/workspace/inspector/**tests**/SimulateRemoving.real-element.test.tsx.
- **Prepared state (element-api):** s.runs.start('removal-impact', { nodes: [...] }) after selecting them.
- **Caveats:** Removal impact ignores edge direction (RemovalImpactAlgorithm.ts), so on a directed graph such as a process map it does not report what loses every path from a start node.
- **Used by 30 workflows:** W09, W11, W23, W45, W77, W83, W104, W106, W109, W114, W166, W169, W178, W181, W192, W206, W215, W219, W220, W221, W227, W275, W316, W320, W360, W389, W426, W429, W434, W3049.

### read-the-graph-overview

**Read the graph overview.** Clicking empty canvas (or the Graph button) shows the Overview and Degree sections, whose numbers equal graphty-element's graph statistics.

- **UI path:** Click empty canvas, or Graph place > the 'Graph <name>' button > inspector 'Values' tab > Overview, Degree (routes.mjs graphValues).
- **Outcome checks:** nodes, edges, density, directedness, components, largest component, self-loops, repeated edges and the degree histogram equal session.data.statistics({ scope: 'all' }).
- **Variants:** whole graph; what a filter shows.
- **Status:** have.
- **Already proven by:** routes.mjs t37a-sample-size-and-hub, t37b-sample-size-and-hub (graphValues); graphty/src/workspace/inspector/**tests**/TrueSummaries.real-element.test.tsx; graphty/src/workspace/inspector/**tests**/WholeTruth.real-element.test.tsx.
- **Prepared state (api-read):** Read step: session.data.statistics({ scope: 'all' | 'visible' }) gives every number the Overview shows (graphty/src/workspace/inspector/GraphValues.tsx reads it).
- **Caveats:** The UI read stays in a workflow whose deliverable is the reader's assessment from the Overview (first-look exploration).
- **Used by 115 workflows:** W01, W03, W13, W14, W18, W24, W27, W28, W29, W30, W33, W34, W36, W37, W42, W45, W47, W49, W54, W56, W61, W62, W63, W70, W75, W91, W97, W98, W104, W106, W109, W113, W114, W119, W128, W129, W130, W131, W132, W134, W144, W153, W163, W165, W166, W167, W170, W177, W181, W184, W187, W188, W189, W190, W191, W192, W193, W194, W195, W199, W201, W207, W211, W212, W215, W224, W227, W231, W234, W235, W236, W238, W245, W247, W253, W265, W266, W269, W280, W287, W290, W291, W293, W294, W295, W296, W298, W300, W301, W303, W310, W326, W367, W370, W387, W390, W392, W397, W402, W407, W410, W411, W430, W433, W435, W1018, W1042, W1120, W1156, W1159, W1162, W2030, W2036, W2037, W3050.

### read-the-selection-summary

**Read the selection summary.** With several nodes selected, the inspector Summary shows counts, ranges and value counts per attribute for the selection.

- **UI path:** Select several nodes > inspector Summary (graphty/src/workspace/inspector/NodeValues.tsx).
- **Outcome checks:** the Summary's numbers equal await session.selection.statistics().
- **Variants:** two nodes; a neighborhood.
- **Status:** have.
- **Already proven by:** graphty/src/workspace/graph-place/**tests**/MultiSelect.real-element.test.tsx; graphty/src/workspace/inspector/**tests**/TrueSummaries.real-element.test.tsx.
- **Prepared state (api-read):** await s.selection.statistics() after the prepared selection.
- **Used by 33 workflows:** W17, W57, W60, W61, W65, W70, W71, W82, W93, W98, W110, W119, W131, W137, W140, W158, W186, W190, W195, W198, W203, W209, W216, W272, W275, W315, W335, W359, W416, W434, W436, W1060, W2098.

### cancel-a-running-analysis

**Watch and cancel a running analysis.** A heavy run shows Running with progress and Cancel; Cancel stops it and leaves no result.

- **UI path:** Analyze > method > Run a slow method > the 'Running' row with its progress and Cancel (Data place > Calculated or the inspector).
- **Outcome checks:** the Running row is visible and its progress value increases at least once before Cancel (wait on two distinct run progress events, session.on('run:changed') with phase 'progress', never a clock); after Cancel the run's status becomes canceled; no new result column.
- **Variants:** one run; Run all > Cancel all; watch to completion without cancel (progress rises, then the result is listed).
- **Status:** have.
- **Already proven by:** graphty/src/workspace/data-place/**tests**/FailedRun.real-element.test.tsx.
- **Prepared state (element-api):** const run = s.runs.start(key, params); run.cancel();
- **Caveats:** The shared-step test needs a run slow enough to be seen running: use a large sample, and wait on the run's status, never a clock.
- **Used by 11 workflows:** W38, W42, W45, W48, W58, W62, W119, W128, W164, W285, W299.

### rerun-a-stale-result

**Rerun an out-of-date result.** After the data or filter changes, Calculated marks a result out of date and Run again computes it on the current graph.

- **UI path:** Data place > Calculated > the stale result > 'Run again' / 'Run again with changes...'.
- **Outcome checks:** the result's stale note clears and its values match a fresh run.
- **Variants:** after a filter change; after Replace with file.
- **Status:** have.
- **Already proven by:** graphty/src/workspace/data-place/**tests**/ReopenedRun.real-element.test.tsx.
- **Prepared state (element-api):** await s.runs.get(id).rerun().
- **Used by 7 workflows:** W65, W86, W377, W430, W432, W438, W1054.

## Layout and camera

### apply-a-layout

**Apply a layout.** The Layout popover applies a named layout with its settings (a seed for the ones that take one); the element reports it as current and every node has a position; with the same seed two runs give the same positions.

- **UI path:** Canvas toolbar 'Layout' > a method > settings (Seed, rank direction, column) > Apply (graphty/src/workspace/layout/LayoutPopover.tsx, LayoutForm.tsx). App names: Force (engines ForceAtlas2, Spring, Kamada-Kawai, ...), Circle, Rings around a node, Tree (Layered/Graphviz engine), Two columns, Columns by group, Keep positions, Map, Grid, Spiral (graphty/src/workspace/layout/methods.ts LAYOUT_NAMES).
- **Outcome checks:** session.layout.id (and engine) equal the choice; positions changed: a snapshot of session.positions taken before Apply differs from the one after (the base open already placed every node, so 'every node has a position' alone proves nothing); the shape fits the layout, which a no-op cannot satisfy: Circle, every node equidistant from the centroid within a tolerance; Tree / Layered, each parent's rank coordinate strictly before its child's along the rank direction; Two columns, exactly two distinct x values; Keep positions, positions equal the file's x/y; Map, nodes sit at their coordinates; the same seed gives the same positions and a different seed gives different positions.
- **Variants:** Force with ForceAtlas2 and a seed; Force with Spring; Force with Kamada-Kawai; Circle; Rings around a node (from the selected node); Tree from a start node; Layered (graphviz-dot with a rank direction) only where the optional Graphviz package loads; Two columns; Columns by group; Keep positions; Map (2D, and Shape 3D globe); with a Transition (glide).
- **Status:** have.
- **Already proven by:** canvas-uat.mjs c02-edges-follow-an-animating-layout (Circle with a glide), c03-edges-follow-a-running-force-layout (ForceAtlas2); graphty/src/workspace/layout/**tests**/LayoutPopover.real-element.test.tsx; graphty/src/workspace/layout/**tests**/LayoutSeed.real-element.test.tsx; graphty/src/workspace/layout/**tests**/LocationMap.real-element.test.tsx; graphty/src/workspace/layout/**tests**/Transition.real-element.test.tsx.
- **Prepared state (element-api):** await s.layout.set('<id>', { engine: '<engine>', options: { ... } }); await s.layout.settle(). ids: force, circular, radial, hierarchical, bipartite, layers, fixed, location-map (graphty-element/src/catalog/layouts.ts); engine only where a layout has several (force: forceatlas2, spring, kamada-kawai ...). 2D or 3D first when it matters: await s.layout.setDimension('2d').
- **Caveats:** Pass the app's starting values (graphty/src/workspace/layout/methods.ts startingValues), not only the seed: seed 1 (LAYOUT_SEED) for a layout that takes a seed; for location-map also mapScale: 6 and flatNodeScale: 2, i.e. { options: { seed: 1, mapScale: 6, flatNodeScale: 2 } }; for a layout with a node-id option (Rings around a node) the selected node the walk assumes; for a partition option the first grouping the element offers. Or apply map layouts in a project fixture saved after the UI applied them. A force layout keeps moving until it settles; wait on s.layout.settle(), never on a clock. Option names are each engine's own, and unknown options are refused: Rings around a node (radial) takes root: '<node id>' (a plain id; center is an [x, y] pair) and no seed; Tree (hierarchical, the bfs engine) requires start: '<node id>' and takes no seed or rank direction; Two columns (bipartite) needs groupBy: '<column>'; Layered is graphviz-dot (rankdir), which loads only when the optional Graphviz package @hpcc-js/wasm-graphviz is present, and the graphty app does not depend on it.
- **Used by 263 workflows:** W01, W02, W03, W08, W11, W14, W15, W17, W19, W20, W22, W28, W29, W31, W32, W33, W34, W36, W43, W46, W47, W49, W50, W51, W52, W53, W54, W56, W58, W59, W60, W63, W64, W67, W68, W69, W72, W73, W76, W77, W78, W79, W80, W81, W82, W83, W84, W85, W86, W87, W88, W91, W94, W95, W96, W100, W101, W105, W108, W109, W110, W111, W113, W114, W116, W117, W120, W121, W122, W123, W125, W126, W127, W129, W131, W134, W135, W136, W137, W139, W142, W148, W150, W151, W160, W161, W163, W164, W165, W167, W168, W170, W171, W175, W176, W182, W183, W184, W185, W186, W187, W188, W190, W193, W194, W196, W203, W207, W208, W210, W212, W213, W214, W215, W216, W217, W219, W220, W221, W224, W226, W228, W229, W230, W231, W233, W235, W237, W240, W241, W242, W243, W244, W247, W248, W251, W252, W253, W256, W257, W259, W260, W262, W265, W266, W272, W278, W279, W280, W282, W283, W284, W285, W288, W291, W294, W297, W298, W303, W304, W305, W307, W311, W312, W313, W314, W321, W322, W327, W329, W331, W333, W335, W337, W340, W344, W360, W362, W364, W370, W372, W373, W374, W375, W376, W378, W379, W380, W381, W382, W383, W384, W385, W386, W387, W389, W390, W391, W392, W393, W394, W395, W396, W397, W398, W399, W400, W401, W402, W403, W404, W405, W406, W407, W408, W409, W410, W412, W413, W417, W419, W420, W421, W422, W423, W424, W425, W426, W427, W428, W429, W431, W432, W433, W434, W435, W436, W437, W1013, W1054, W1090, W1096, W1132, W1138, W1139, W1156, W1158, W2000, W2006, W2030, W2036, W2038, W2066, W2099, W3006, W3048, W3050, W3054, W3057, W3066, W3079, W3080, W3096.

### pin-a-node

**Pin a node.** Dragging a node moves and pins it (or the inspector's Pin), and its position survives a relayout and a save and reopen.

- **UI path:** Drag a node on the canvas; or click it > inspector 'Pin' (graphty/src/workspace/inspector/NodeValues.tsx).
- **Outcome checks:** session.positions.pinned has the node; its position after a relayout equals where it was dropped.
- **Variants:** drag; inspector Pin.
- **Status:** have.
- **Already proven by:** graphty/src/workspace/inspector/**tests**/NodePinCopy.real-element.test.tsx (inspector Pin; no test drags a node in the built app yet).
- **Prepared state (element-api):** await s.positions.pin([id]) after setting its position; or a project fixture with pins (slice 'pins').
- **Used by 22 workflows:** W15, W29, W31, W35, W83, W98, W99, W103, W197, W279, W288, W318, W324, W325, W330, W390, W391, W399, W406, W420, W427, W2030.

### switch-2d-and-3d

**Switch between 2D and 3D.** Mode switches the drawing between 2D and 3D.

- **UI path:** Toolbar 'Mode' > in the 'Mode' dialog, the 'Mode' segmented control > '2D' or '3D' (getByRole('radio', { name: '2D' })) (graphty/src/workspace/toolbar/WorkspaceToolbar.tsx ModePicker); or press 5 to toggle (command 'Switch between 2D and 3D'). 'Switch to 2D' / 'Switch to 3D' are only Quick actions rows.
- **Outcome checks:** session.layout.dimension equals the choice.
- **Variants:** to 2D; to 3D.
- **Status:** have.
- **Already proven by:** graphty/src/workspace/**tests**/InputRules.analyze-layout-timeline.real-element.test.tsx.
- **Prepared state (element-api):** await s.layout.setDimension('2d' | '3d').
- **Used by 12 workflows:** W02, W152, W154, W155, W280, W283, W322, W411, W413, W417, W419, W422.

### zoom-pan-and-fit

**Zoom, pan and fit.** Scroll, pinch and drag move the camera; Fit to graph (0) and Fit selection (F) frame what they name.

- **UI path:** Canvas: wheel / pinch / right-drag; toolbar 'Zoom in', 'Zoom out', 'Fit selection'.
- **Outcome checks:** zoom: after wheel-zooming in on the canvas, at least one node's screen position (nodeScreenPosition) is outside the canvas; pan: after a right-drag, a node's screen position moved by the drag's direction; Fit to graph: afterwards every node's screen position is inside the canvas; Fit selection: the selected nodes' screen positions span most of the canvas.
- **Variants:** Fit to graph; Fit selection; zoom in and out.
- **Status:** have.
- **Already proven by:** graphty/src/workspace/toolbar/**tests**/ToolbarZoom.real-element.test.tsx; graphty/src/workspace/canvas/**tests**/RightDragPan.real-element.test.tsx.
- **Prepared state (none):** Not prepared state: the camera after a base open is already fitted. A workflow that needs a saved framing opens a camera view (save-and-open-a-camera-view).
- **Used by 17 workflows:** W02, W14, W43, W47, W69, W149, W202, W209, W278, W283, W330, W382, W418, W421, W437, W1018, W2066.

### save-and-open-a-camera-view

**Save a camera view and go back to it.** Views > Cameras '+' (V) saves the camera under a name, and Go restores it.

- **UI path:** Toolbar 'Save camera' (V) or Views place > Cameras > 'Save camera' > name; the card's 'Go to <name>' (graphty/src/workspace/views-place/CamerasSection.tsx).
- **Outcome checks:** session.views has the name; after Go the camera equals the saved one.
- **Variants:** save; go; export one image per view.
- **Status:** have.
- **Already proven by:** graphty/src/workspace/**tests**/camera-views.real-element.test.tsx; graphty/src/workspace/toolbar/**tests**/CameraViews.real-element.test.tsx; graphty/src/workspace/views-place/**tests**/ViewsPlace.real-element.test.tsx.
- **Prepared state (element-api):** await s.views.save([{ name }]) for the current camera (graphty/src/workspace/views-place/commands.ts); await s.views.open(name).
- **Used by 52 workflows:** W02, W07, W15, W25, W31, W43, W55, W57, W65, W67, W68, W83, W89, W91, W92, W99, W105, W118, W139, W143, W145, W146, W152, W159, W187, W197, W202, W210, W224, W239, W259, W305, W314, W315, W316, W317, W322, W323, W325, W327, W329, W364, W382, W391, W406, W414, W416, W417, W426, W431, W1018, W3024.

### build-and-play-a-tour

**Build and play a camera tour.** Views > Tours builds a tour of saved camera stops that plays with animated moves, and can be exported as a video.

- **UI path:** Views place > Tours > 'New tour' > 'Add camera to <tour>' / 'Add pause to <tour>' > 'Play <tour>'; the tour card's 'Export video...' (graphty/src/workspace/views-place/ToursSection.tsx, export/TourVideoOutput.tsx).
- **Outcome checks:** session.tours has the tour with its stops; Export video downloads a video file.
- **Variants:** build and play; export video.
- **Status:** have.
- **Already proven by:** graphty/src/workspace/views-place/**tests**/OwnersTour.real-element.test.tsx; graphty/src/workspace/export/**tests**/TourVideoOutput.real-element.test.tsx.
- **Prepared state (element-api):** await s.tours.save([{ name, tour: { stops: [...] } }]) after saving the views it names.
- **Caveats:** Video export uses the browser's media encoder; the shared-step test waits on the download, not on a clock.
- **Used by 9 workflows:** W15, W91, W94, W202, W316, W317, W322, W416, W417.

## Style

### add-a-style-layer-with-a-condition

**Add a style layer with a condition.** A new style layer whose Which nodes (or Which edges) condition picks items by a value, a range, text, a result, a source, or a relation to a set (upstream, downstream, within hops), gets a look (fill, shape, size, width, pattern, arrowheads), and exactly the matching items take it.

- **UI path:** Graph place > Style layers > 'Add a layer or a folder' > 'Layer' > 'Style Nodes...' / Which nodes > selection workspace cards ('Value', 'Condition', match choices) > Done > Style tab: 'Add to node fill' > Color, or Edge tab > 'Add to edge line' (routes.mjs newLayer, openWhich, addCondition, match, fill, line).
- **Outcome checks:** exactly the matching nodes (or edges) are drawn with the look; every other item keeps its look (session.styles.explain); the layer's count equals the number matched (session.styles.counts).
- **Variants:** category value; number at or over; text contains / starts with; two conditions; edge category / number; result value; relative to a set: upstream of, downstream of, within hops of; from one source.
- **Status:** have.
- **Already proven by:** routes.mjs t38a, t38b, t40a, t40b, t41a, t41b, t42a, t42b, t45a, t45b (a new layer with a condition); t39b is a new layer with no condition; t48a and t48b narrow an existing Louvain layer rather than add one; selection-workspace-uat.mjs (the whole selection workspace); graphty/src/workspace/style/**tests**/ConditionCards.real-element.test.tsx.
- **Prepared state (element-api):** await s.styles.add({ name: 'Layer 1', target: 'node', selector: <Selector for the condition>, set: { 'node.color': '#FFA500' } }) (graphty/src/workspace/style/row.ts adds layers this way); or s.styles.highlight(<HighlightSpec>) for a relative-to set.
- **Caveats:** The app's tree rows are graphty-element's style rows; a layer added with s.styles.add shows in the tree from style:changed, so the panel follows. Selector syntax is graphty-element's; build it with session.styles.preview or copy the selector of a UI-made layer (s.styles.list()) when writing the fixture.
- **Used by 77 workflows:** W06, W08, W11, W15, W24, W27, W32, W43, W69, W76, W80, W108, W109, W111, W114, W117, W123, W125, W133, W140, W169, W170, W174, W178, W179, W180, W190, W196, W198, W216, W217, W219, W221, W230, W241, W243, W244, W249, W253, W256, W257, W258, W259, W332, W336, W362, W364, W365, W370, W371, W372, W374, W375, W383, W390, W398, W400, W423, W424, W425, W427, W428, W430, W431, W432, W434, W435, W437, W1006, W1090, W1157, W1158, W2006, W2030, W2072, W3066, W3096.

### bind-a-node-style-to-a-column

**Bind a node style to a column.** A node style property (fill color, size, shape, label, opacity) is bound to a data or result column with a palette or range, so each node's drawn value follows its column value.

- **UI path:** Style layers > a layer (or Everything) > Style tab > Node > 'Node color by attribute' / 'Node size by attribute' / link glyph > the column > binding popover (palette, scale, range) (routes.mjs everything, byAttribute).
- **Outcome checks:** color: each value has its own color and nodes of one value share it; with two or more distinct values in the column, at least two distinct colors are drawn; size/opacity: never smaller for a larger value, and the node with the column's maximum is strictly larger (or more opaque) than the one with its minimum; shape: one shape per category; label: each node's label equals its column value.
- **Variants:** color by category; color by number (sequential / diverging with midpoint); size by number or result; shape by category; label from a column; opacity by number.
- **Status:** have.
- **Already proven by:** routes.mjs t43a, t43b (size), t44a, t44b (labels), t51a, t51b (color by category); graphty/src/workspace/style/**tests**/BindingPopover.real-element.test.tsx; graphty/src/workspace/style/**tests**/BindingRamp.real-element.test.tsx.
- **Prepared state (element-api):** Prepare as the Style panel does (graphty/src/workspace/style/row.ts applyLine): write the binding into the Everything layer (or the selected layer), never a new layer. const s = document.querySelector('graphty-element[aria-label="Graph drawing"]').session; const own = s.styles.list().find((l) => l.selector.match === 'everything' && l.target === 'node'); const p = s.styles.proposeEncoding({ column: <column ref>, channel: 'node.color' }); await s.styles.update(own.id, { encode: { ...own.encode, 'node.color': p.binding } }) (p.ok must be true; the proposal gives the default scale and palette the panel shows). Channels: 'node.color' | 'node.size' | 'node.shape' | 'node.label' | 'node.opacity'. Or build the state once through the UI into a project fixture (open-a-saved-project).
- **Caveats:** Do not prepare with s.styles.encode({ column, channel }): a column encoding always ADDS a new layer (graphty-element/src/session/styles/StylesApi.ts), while the panel writes into the row's own layer, so a walk that opens the Everything layer's controls or counts layers would see a different tree.
- **Used by 269 workflows:** W01, W02, W03, W04, W09, W10, W11, W14, W15, W16, W20, W21, W22, W23, W28, W29, W30, W31, W32, W33, W34, W35, W36, W38, W41, W43, W44, W49, W50, W51, W52, W53, W54, W55, W56, W57, W58, W59, W60, W61, W63, W66, W67, W68, W70, W71, W72, W75, W76, W77, W78, W79, W83, W86, W87, W88, W91, W94, W95, W103, W104, W105, W106, W108, W110, W111, W112, W113, W114, W116, W117, W118, W119, W120, W122, W127, W128, W129, W132, W137, W138, W139, W140, W141, W142, W143, W145, W150, W152, W155, W156, W157, W159, W160, W162, W163, W164, W167, W168, W170, W172, W175, W176, W177, W182, W186, W187, W188, W189, W190, W192, W193, W194, W195, W196, W197, W198, W199, W200, W201, W203, W205, W206, W207, W208, W209, W210, W211, W212, W213, W214, W215, W216, W219, W221, W224, W226, W227, W228, W229, W231, W233, W234, W235, W236, W237, W240, W243, W244, W247, W248, W250, W251, W252, W253, W254, W255, W258, W259, W260, W263, W265, W266, W267, W268, W269, W270, W271, W272, W274, W278, W280, W281, W283, W285, W289, W290, W294, W300, W306, W311, W313, W314, W316, W317, W322, W323, W327, W330, W331, W333, W334, W335, W336, W337, W362, W363, W368, W370, W373, W376, W377, W379, W381, W387, W389, W390, W391, W393, W396, W397, W401, W402, W403, W404, W405, W406, W407, W408, W409, W410, W411, W413, W414, W415, W416, W418, W419, W421, W423, W425, W426, W427, W428, W429, W430, W431, W432, W433, W434, W435, W436, W437, W1006, W1042, W1054, W1060, W1084, W1120, W1126, W1132, W1138, W1156, W1158, W2000, W2006, W2030, W2036, W2037, W2038, W2066, W2099, W3006, W3054, W3057, W3078, W3080, W3102, W3114.

### bind-an-edge-style-to-a-column

**Bind an edge style to a column.** An edge style property (width, color, pattern, opacity, label, arrowheads) follows an edge column, including a diverging palette centered on 0 for signed weights.

- **UI path:** Style layers > a layer (or Everything) > Style tab > Edge > 'Edge width by attribute' / 'Edge color by attribute' > the column > binding popover (palette, scale, range).
- **Outcome checks:** edge.width never smaller for a larger value, and the edge with the column's maximum is strictly wider than the one with its minimum; edge.color: at least two distinct colors when the column has two or more distinct values; diverging (signed values): a negative and a positive weight get different hues and a weight of 0 gets the palette's midpoint color.
- **Variants:** width by number; color by category; color by signed number (diverging, midpoint 0); pattern by category; opacity by number; label from a column; target-end arrowheads.
- **Status:** have.
- **Already proven by:** none: no test binds an edge channel to a column through the UI (routes.mjs t45a and t45b set fixed edge looks on a condition; PropertyRows.real-element.test.tsx only checks that 'Edge width by attribute' and 'Edge color by attribute' are drawn); the shared-step test is new.
- **Prepared state (element-api):** As bind-a-node-style-to-a-column, on the edge Everything layer: const s = document.querySelector('graphty-element[aria-label="Graph drawing"]').session; const own = s.styles.list().find((l) => l.selector.match === 'everything' && l.target === 'edge'); const p = s.styles.proposeEncoding({ column: <edge column ref>, channel: 'edge.width' }); await s.styles.update(own.id, { encode: { ...own.encode, 'edge.width': p.binding } }). Channels: 'edge.width' | 'edge.color' | ...
- **Caveats:** Do not prepare with s.styles.encode: a column encoding adds a new layer instead of writing the row's own layer as the panel does. A diverging palette is chosen only when the binding has a midpoint: for signed values write { ...p.binding, midpoint: 0 } and check that s.styles.legend()'s block has kind 'diverging'. graphty-element has no absolute-value scale; bind an |value| column for width by magnitude. Patterns are the channel 'edge.style' (value 'dash'); there is no 'edge.pattern'.
- **Used by 170 workflows:** W09, W22, W34, W35, W43, W46, W50, W54, W59, W60, W63, W64, W72, W73, W82, W85, W87, W91, W92, W94, W96, W97, W98, W99, W101, W103, W104, W105, W106, W108, W112, W113, W117, W118, W120, W121, W122, W123, W126, W134, W135, W136, W138, W139, W145, W150, W152, W154, W158, W161, W163, W168, W176, W182, W183, W184, W185, W187, W188, W189, W190, W196, W197, W198, W199, W200, W201, W204, W205, W207, W208, W209, W210, W213, W217, W219, W220, W221, W224, W226, W227, W228, W229, W232, W236, W241, W247, W248, W250, W251, W253, W255, W256, W258, W260, W262, W263, W265, W267, W269, W272, W275, W278, W279, W282, W293, W298, W303, W305, W313, W321, W322, W330, W331, W332, W337, W342, W344, W347, W363, W370, W371, W372, W373, W374, W375, W376, W378, W380, W381, W382, W383, W385, W386, W390, W391, W392, W393, W394, W395, W398, W399, W400, W403, W405, W406, W407, W413, W414, W415, W421, W423, W425, W427, W428, W433, W435, W437, W1042, W1090, W1139, W2000, W2006, W2038, W3054, W3055, W3056, W3057, W3079, W3103.

### add-a-tooltip

**Add a tooltip.** Style tab > Text '+' > Tooltip bound to a column shows that value when the pointer rests on a node.

- **UI path:** Style layers > a layer > Style tab > Node > Text '+' > Tooltip > the column; hover a node.
- **Outcome checks:** the layer's text rows include a tooltip bound to the column; a real pointer move over a node shows a tooltip with its value.
- **Variants:** node tooltip; edge tooltip (file-styles experiment).
- **Status:** have (node); edge tooltips behind file-styles.
- **Already proven by:** graphty/src/workspace/style/**tests**/Tooltip.real-element.test.tsx.
- **Prepared state (element-api):** s.styles.add / s.styles.encode with the tooltip channel on the layer.
- **Caveats:** A prepared hover (s.selection.hover) does not draw a tooltip: the tooltip is drawn only on the pointer path (graphty-element/src/NodeBehavior.ts). A workflow that reads a tooltip moves the real pointer over the node in its walk.
- **Used by 28 workflows:** W02, W55, W57, W63, W80, W83, W91, W105, W111, W127, W138, W139, W141, W263, W282, W318, W362, W363, W369, W371, W374, W378, W382, W399, W409, W418, W433, W437.

### set-graph-display-options

**Set graph display options.** Graph settings turn on Hide overlapping labels and Move labels off nodes and edges; a layer's label can be removed; Settings > Performance turns on GPU acceleration for large graphs.

- **UI path:** Click empty canvas > inspector Style > Labels: 'Hide overlapping labels', 'Move labels off nodes and edges' (graphty/src/workspace/inspector/GraphSettings.tsx); a layer's Text section > remove the label; Settings > Performance.
- **Outcome checks:** the graph setting labels.declutter / labels.avoidNodesAndEdges is on; a removed label leaves node.label empty.
- **Variants:** Hide overlapping labels; Move labels off nodes and edges; remove a layer's label; GPU acceleration on.
- **Status:** have.
- **Already proven by:** graphty/src/workspace/inspector/**tests**/GraphSettings.real-element.test.tsx; graphty/src/workspace/settings/**tests**/Performance.real-element.test.tsx.
- **Prepared state (app-storage + element-api):** The two label settings ('Hide overlapping labels', 'Move labels off nodes and edges') are app state: graphty/src/workspace/inspector/GraphSettings.tsx writes only the app store (allLabelsShown, labelsAvoid, both kept preferences in graphty/src/workspace/state/store.ts), and graphty/src/workspace/frame/ElementHost.tsx pushes them into the element's labels config on every render. Walk the switch, or seed the app's kept store with page.addInitScript from a value the shared-step test saved. Element-owned parts go through the element: a layer's label removed with s.styles.update(layerId, { set: <the set without node.label> }); GPU acceleration through s.acceleration.
- **Caveats:** A label setting written straight to the element is overwritten by the app on its next render, and the Graph settings switches keep showing the store's value.
- **Used by 26 workflows:** W15, W94, W163, W186, W207, W208, W212, W213, W214, W220, W226, W229, W235, W284, W313, W316, W318, W320, W333, W369, W370, W403, W404, W1159, W2096, W2097.

### rename-a-style-layer

**Rename a style layer.** A style layer (for example a community's 'Group 3') is renamed in the tree, and the legend uses the new name.

- **UI path:** Style layers > the row's menu ('...') > 'Rename', or F2 on the focused row (graphty/src/workspace/graph-place/commands.ts row.rename); a new layer's 'Layer name' box. Nothing renames on double-click.
- **Outcome checks:** session.styles.list() has the new name; the legend block uses it.
- **Variants:** a group layer; a hand-made layer.
- **Status:** have.
- **Already proven by:** graphty/src/workspace/selection/**tests**/RenamedLayer.reload.real-element.test.tsx (types into the new layer's 'Layer name' box and proves the layer stays picked across a reload; it checks neither session.styles.list() nor the legend, so the shared-step test checks both).
- **Prepared state (element-api):** await s.styles.renameRow(rowId, 'name').
- **Used by 13 workflows:** W51, W52, W65, W186, W207, W208, W210, W211, W212, W2037, W2096, W2097, W2099.

### add-a-shader

**Add a shader to a layer.** A layer gets a shader: a hull around groups, or an animated edge shader (light packets, comets).

- **UI path:** Style layers > a layer > Style tab > Shaders '+' > a shader (Hull grouped by a column; edge shaders).
- **Outcome checks:** the layer's shader list includes it (session.shaders).
- **Variants:** hull grouped by a column; animated edge shader.
- **Status:** have.
- **Already proven by:** graphty/src/workspace/style/**tests**/Shaders.real-element.test.tsx; graphty/src/workspace/style/**tests**/GroupOutlines.real-element.test.tsx.
- **Prepared state (element-api):** As graphty/src/workspace/style/shaderSlots.ts does: await s.styles.update(layerId, { set: { ...layer.set, 'node.shaders': [<shader id with params>] } }, { keepEmpty: true }) ('edge.shaders' for an edge shader); ids from s.shaders.list() or await s.shaders.fromCatalog(id). For pasted shader text: await s.shaders.add(text, { apply: { layer } }). Use a project fixture when more than one is needed.
- **Used by 4 workflows:** W31, W49, W282, W283.

### show-the-legend

**Show the legend.** The toolbar Legend (L) shows a key card built from the live style layers.

- **UI path:** Canvas toolbar 'Legend' (key L) (graphty/src/workspace/toolbar/commands.ts, canvas/LegendCard.tsx).
- **Outcome checks:** the legend card is visible and its entries equal session.styles.legend(); after a color binding on a column with k distinct values: k entries whose labels are those values; after a grouping run: one entry per group.
- **Variants:** after a color binding; after a grouping run.
- **Status:** have.
- **Already proven by:** graphty/src/workspace/canvas/**tests**/LegendCard.real-element.test.tsx; graphty/src/workspace/canvas/**tests**/LayerRowAndKey.real-element.test.tsx.
- **Prepared state (none):** App state, not element state: the legend card starts shown (legendShown is true in the app store), and the first style binding shows it, so a workflow that needs it usually only checks it is visible. Layers loaded from a project or style file do not open it: then the walk presses L once. There is no cheaper prepared form.
- **Caveats:** The shared-step test starts from the default-on state: it presses L to hide the card and L again to show it, rather than assuming one press shows it. The legend shows at most 12 swatches per block and folds the rest into one 'N more' line (SWATCH_CAP in graphty-element's legend.ts).
- **Used by 212 workflows:** W04, W08, W10, W11, W14, W15, W20, W21, W22, W24, W25, W27, W28, W30, W31, W32, W33, W34, W35, W36, W38, W40, W41, W43, W46, W49, W50, W51, W52, W53, W54, W57, W58, W59, W60, W61, W63, W64, W66, W68, W69, W70, W71, W72, W73, W75, W76, W77, W78, W79, W80, W87, W91, W92, W94, W95, W96, W99, W100, W103, W105, W106, W110, W112, W114, W116, W117, W118, W119, W120, W129, W138, W145, W152, W154, W159, W161, W169, W172, W176, W186, W187, W188, W189, W190, W193, W194, W195, W196, W197, W198, W199, W200, W201, W202, W203, W205, W206, W207, W208, W209, W210, W211, W212, W213, W214, W215, W216, W219, W220, W221, W224, W226, W227, W229, W231, W233, W234, W236, W237, W240, W241, W242, W258, W267, W268, W269, W270, W271, W272, W278, W282, W289, W290, W303, W305, W306, W309, W311, W313, W314, W316, W317, W318, W321, W322, W327, W331, W335, W342, W347, W362, W365, W373, W374, W375, W376, W377, W378, W379, W380, W381, W383, W385, W386, W387, W390, W391, W392, W393, W394, W395, W396, W397, W400, W401, W403, W404, W406, W407, W409, W410, W413, W423, W424, W425, W426, W427, W428, W429, W430, W431, W432, W433, W434, W435, W437, W1018, W1042, W1096, W1126, W1139, W1156, W2000, W2037, W2038, W2066, W3006, W3054, W3055, W3056, W3066.

## Filter, select and inspect

### add-a-filter-card

**Add a filter card.** Data place > Filters '+' builds a Keep or Except card on a field (range, values), a result, structure (largest component, isolated, degree range, self-loops), Top N by a result, or a relation to the selection; the header chip reads 'K of N nodes'; the card can be switched off, renamed and duplicated.

- **UI path:** Data place > Filters 'Add filter' > Nodes or Edges > Keep / Except step > the condition > Done; the card's 'Use <name>' checkbox, rename, duplicate (graphty/src/workspace/data-place/Filters.tsx). Also an attribute's 'Filter to...'.
- **Outcome checks:** session.visibility.nodes / edges hold exactly the kept items; the chip's K equals session.visibility.summary; switching the card off shows all again.
- **Variants:** Keep a number range; Keep or Except category values; Keep the largest component; Except isolated; degree range; Except self-loops; Top N by a result (By position); relative to the selection (Within hops, Upstream, Downstream, Is in); edges by weight; edges by kind; switch a named card on and off.
- **Status:** have (filters per source in open PR 10284).
- **Already proven by:** graphty/src/workspace/data-place/**tests**/Filters.real-element.test.tsx; graphty/src/workspace/data-place/**tests**/FilterCardKinds.real-element.test.tsx; graphty/src/workspace/data-place/**tests**/FilterCardStates.real-element.test.tsx; no dry-run route yet.
- **Prepared state (element-api):** await s.visibility.addCondition({ effect: 'keep' | 'except', rule: <RuleTree>, name }) (the call Filters.tsx makes); switch: s.visibility.updateCondition(id, { on: false }).
- **Caveats:** The app's cards are graphty-element's conditions (graphty/src/workspace/data-place/filterCards.ts), so a prepared condition is drawn as a card; an unwritten draft card is app state and cannot be prepared. Algorithms and layouts read the filtered (working) graph after the filter is on. Degree, neighborhood, component and isolated conditions read the whole graph, not what other filters show: a degree range counts edges that another card hides, and a neighborhood reaches through hidden edges. A degree range is under Data (the Degree result), not Structure (graphty/src/workspace/data-place/values.ts). The 'Downstream of' and 'Upstream of' steps relative to the selection have no hop limit. A categories rule drops nodes with no value unless missing: 'include'.
- **Used by 286 workflows:** W01, W02, W04, W06, W07, W08, W09, W10, W11, W15, W16, W17, W20, W21, W22, W23, W24, W25, W26, W27, W29, W31, W32, W35, W36, W38, W40, W42, W43, W46, W47, W50, W51, W52, W54, W55, W56, W58, W59, W60, W61, W62, W63, W64, W66, W67, W70, W72, W73, W75, W76, W77, W78, W79, W80, W81, W82, W83, W84, W85, W86, W87, W88, W91, W92, W93, W94, W95, W96, W98, W99, W100, W101, W102, W103, W104, W105, W107, W108, W109, W110, W111, W112, W113, W114, W117, W118, W119, W120, W125, W126, W127, W128, W130, W131, W132, W134, W136, W139, W142, W143, W145, W146, W147, W152, W153, W154, W156, W157, W161, W163, W165, W167, W170, W179, W180, W183, W184, W185, W186, W187, W188, W189, W190, W191, W192, W193, W194, W195, W196, W197, W198, W200, W201, W202, W203, W204, W206, W207, W208, W209, W211, W212, W213, W214, W215, W217, W220, W221, W224, W226, W227, W228, W230, W231, W235, W242, W244, W245, W247, W248, W249, W250, W251, W252, W253, W254, W255, W256, W257, W258, W259, W260, W262, W263, W265, W266, W268, W269, W272, W275, W281, W284, W292, W295, W297, W298, W299, W303, W304, W307, W310, W312, W313, W314, W315, W318, W319, W323, W324, W326, W327, W328, W331, W332, W335, W336, W337, W343, W344, W348, W361, W363, W364, W366, W368, W370, W374, W377, W378, W380, W381, W383, W385, W386, W387, W388, W389, W396, W397, W402, W403, W404, W405, W406, W407, W408, W409, W410, W411, W412, W414, W418, W420, W422, W425, W428, W430, W431, W432, W433, W434, W435, W436, W437, W438, W1006, W1013, W1054, W1060, W1084, W1090, W1096, W1120, W1126, W1132, W1138, W1139, W1156, W1159, W2000, W2006, W2037, W2038, W2096, W2097, W2098, W3024, W3058, W3066, W3078, W3079, W3096, W3102, W3103, W3114.

### filter-to-a-neighborhood

**Filter to a node's neighborhood.** Select a node > Neighborhood (G) opens the inspector's neighborhood view; with Follow All, its Hops then 'Filter to neighbors' show only the ego network, and the chip reads 'N of M'.

- **UI path:** Select a node > 'Neighborhood' (G; graphty/src/workspace/toolbar/commands.ts selection.neighborhood selects and opens the inspector's neighborhood view) > in that view: Hops, Follow > 'Filter to neighbors' (graphty/src/workspace/inspector/NodeValues.tsx).
- **Outcome checks:** the shown nodes equal the node's neighbors within the hops (s.selection.members({ neighborsOf, depth })).
- **Variants:** 1 hop; 2 hops; Follow Out or In selects the directed neighbors only (no 'Filter to neighbors' button then).
- **Status:** have.
- **Already proven by:** graphty/src/workspace/toolbar/**tests**/tasks.real-element.test.tsx (enters the neighborhood through the node's Degree row, not through G).
- **Prepared state (element-api):** await s.visibility.addCondition({ effect: 'keep', rule: <within hops of the node> }) as the command does; or apply the selection then the filter.
- **Caveats:** 'Filter to neighbors' is drawn only while Follow is All (graphty/src/workspace/inspector/NodeValues.tsx), and graphty-element's neighborhood rule has no direction: it walks every edge both ways. A directed neighborhood filter is a missing capability. The rule walks the whole graph, ignoring other active filters: a node reached only through an edge another card hides is still kept.
- **Used by 67 workflows:** W41, W55, W59, W66, W76, W87, W89, W122, W123, W127, W128, W133, W134, W138, W141, W149, W156, W185, W190, W191, W194, W195, W198, W205, W206, W210, W211, W228, W249, W252, W253, W257, W259, W267, W268, W269, W274, W300, W318, W324, W325, W327, W328, W329, W331, W332, W333, W336, W347, W366, W369, W380, W386, W399, W409, W412, W414, W415, W418, W419, W420, W437, W1157, W1159, W2006, W3096, W3102.

### select-nodes-on-the-canvas

**Select nodes on the canvas.** Click selects a node, Shift-click and Ctrl-click add, Mod+A selects all, Escape clears; the element's selection reports them.

- **UI path:** Canvas: click, Shift-click, Ctrl/Cmd-click, Mod+A, Escape.
- **Outcome checks:** session.selection.nodes equals what was clicked.
- **Variants:** click; Shift-click; Ctrl-click; Mod+A; Escape.
- **Status:** have.
- **Already proven by:** canvas-uat.mjs c01-point-at-nodes-and-an-edge; graphty/src/workspace/graph-place/**tests**/MultiSelect.real-element.test.tsx.
- **Prepared state (element-api):** await s.selection.apply({ nodes: [...] }, 'replace', { cause: 'user' }) (graphty/src/workspace/canvas/CanvasOverlays.tsx does the same).
- **Caveats:** cause: 'user' marks the change as the reader's for the element and for usage counting; the inspector follows any non-empty selection change whatever its cause (graphty/src/workspace/inspector/Inspector.tsx).
- **Used by 72 workflows:** W02, W09, W14, W16, W17, W29, W40, W44, W45, W55, W56, W57, W60, W63, W67, W68, W70, W82, W99, W100, W105, W106, W108, W110, W111, W113, W130, W136, W148, W158, W166, W169, W178, W181, W192, W206, W216, W219, W232, W253, W254, W255, W257, W265, W268, W270, W279, W305, W308, W315, W325, W326, W359, W378, W390, W391, W399, W434, W435, W436, W437, W1156, W1157, W1158, W1159, W2000, W2006, W2038, W2096, W2098, W3049, W3102.

### select-a-neighborhood

**Select a neighborhood.** Neighborhood (G) grows the selection to the selected node's neighbors within N hops, following a direction.

- **UI path:** Select a node > 'Neighborhood' (G) > in the inspector's neighborhood view: Hops, Follow (graphty/src/workspace/inspector/NodeValues.tsx).
- **Outcome checks:** session.selection.nodes equals the neighbors within N hops.
- **Variants:** 1 hop; 2 hops; directed.
- **Status:** have.
- **Already proven by:** graphty/src/workspace/toolbar/**tests**/tasks.real-element.test.tsx (enters the neighborhood through the node's Degree row, not through G).
- **Prepared state (element-api):** await s.selection.apply({ neighborsOf: [id], depth: n }, 'replace', { cause: 'user' }).
- **Used by 24 workflows:** W02, W06, W13, W16, W17, W23, W66, W76, W79, W89, W93, W95, W101, W108, W110, W111, W118, W130, W149, W156, W161, W272, W421, W429.

### find-a-node

**Find a node.** The find box (/ or Mod+F) finds a node by name, exact:, regex:, attribute: or a '= column >= value' rule; Enter selects and frames the match.

- **UI path:** Graph place 'Find' combobox (/) > text > Enter (routes.mjs t46a).
- **Outcome checks:** session.selection.nodes holds the match (or every rule match).
- **Variants:** by name; exact:; regex:; attribute:; a '= column op value' rule.
- **Status:** have.
- **Already proven by:** routes.mjs t46a, t46b (find Javert / Nebraska); graphty/src/workspace/graph-place/**tests**/FindBox.real-element.test.tsx; graphty/src/workspace/style/**tests**/FindToRule.real-element.test.tsx.
- **Prepared state (element-api):** const hit = s.find('Javert'); await s.selection.apply({ nodes: <hit ids> }, 'replace', { cause: 'user' }); a rule: s.selection.apply({ where: <Query> }, 'replace').
- **Used by 115 workflows:** W02, W05, W06, W13, W20, W22, W40, W50, W51, W55, W68, W69, W76, W77, W78, W79, W80, W81, W84, W87, W89, W98, W102, W105, W107, W108, W110, W118, W121, W122, W123, W125, W127, W129, W131, W132, W133, W134, W135, W136, W137, W138, W140, W141, W142, W143, W146, W149, W156, W182, W190, W193, W205, W206, W208, W210, W212, W214, W216, W217, W219, W230, W240, W243, W250, W252, W253, W258, W263, W278, W283, W287, W296, W318, W324, W327, W328, W329, W363, W365, W366, W368, W393, W401, W402, W403, W404, W406, W410, W411, W412, W414, W415, W416, W418, W419, W420, W421, W422, W424, W428, W437, W1006, W1013, W1018, W1060, W1084, W1090, W1096, W1132, W2000, W2037, W3024, W3096, W3102.

### use-the-table-dock

**Use the Table dock.** Table (Shift+T) lists nodes and edges with result columns; sorting a column and clicking a row selects its node, and the canvas selection selects rows; a column can be renamed or hidden.

- **UI path:** 'Table' (Shift+T) > header sort > click rows; header menu > rename / hide (graphty/src/workspace/table).
- **Outcome checks:** row order follows the sort; session.selection.nodes equals the clicked rows' ids.
- **Variants:** sort; select from table; select on canvas shows in table; rename or hide a column.
- **Status:** have.
- **Already proven by:** graphty/src/workspace/table/**tests**/TableDock.real-element.test.tsx; graphty/src/workspace/table/**tests**/TableEditorSelection.real-element.test.tsx; graphty/src/workspace/inspector/**tests**/InspectorAndTable.real-element.test.tsx.
- **Prepared state (none):** The dock being open is app state; a workflow opens it with Shift+T. Its selection effect is prepared with select-nodes-on-the-canvas.
- **Used by 25 workflows:** W01, W02, W63, W66, W67, W68, W70, W79, W88, W133, W144, W147, W210, W211, W213, W215, W228, W287, W396, W397, W401, W436, W1158, W2036, W2099.

### inspect-a-node-or-edge

**Inspect a node or edge.** Clicking a node or edge opens the inspector with its columns, degree, results and memberships.

- **UI path:** Click a node or edge (or find it) > inspector 'Values' tab.
- **Outcome checks:** the values listed equal the record (s.data.nodes() / edges()) and its result values.
- **Variants:** node; edge; a node from a network source.
- **Status:** have.
- **Already proven by:** canvas-uat.mjs c01; graphty/src/workspace/inspector/**tests**/InspectorTargets.real-element.test.tsx.
- **Prepared state (api-read):** Read step: the record and results come from s.data.nodes()/edges() and s.results; opening the inspector on a node can be prepared with select-nodes-on-the-canvas (cause 'user').
- **Caveats:** Kept in a workflow whose deliverable is what the reader reads about that one node.
- **Used by 148 workflows:** W02, W05, W06, W07, W17, W20, W40, W41, W50, W52, W55, W56, W64, W69, W73, W91, W92, W93, W95, W96, W97, W100, W101, W102, W103, W105, W106, W107, W108, W109, W110, W111, W112, W113, W114, W116, W117, W118, W119, W120, W121, W123, W128, W133, W138, W141, W142, W144, W146, W150, W151, W156, W174, W175, W177, W179, W180, W181, W182, W183, W187, W189, W190, W192, W193, W196, W197, W198, W200, W204, W205, W206, W208, W209, W210, W211, W212, W213, W214, W215, W216, W217, W219, W221, W224, W228, W230, W233, W237, W240, W242, W243, W251, W253, W254, W256, W258, W259, W262, W263, W265, W266, W267, W268, W269, W270, W274, W278, W279, W282, W287, W288, W292, W301, W308, W324, W325, W326, W328, W331, W332, W361, W362, W366, W368, W375, W380, W385, W390, W395, W398, W402, W433, W436, W437, W1013, W1018, W1042, W1084, W1120, W1132, W1157, W2096, W2099, W3024, W3066, W3078, W3080.

### hover-a-node

**Hover a node.** Resting the pointer on a node makes it the hovered node; the Hovered layer counts 1 and paints it.

- **UI path:** Move the pointer over a node on the canvas.
- **Outcome checks:** session.selection.hovered equals the node; the Hovered layer's count is 1.
- **Variants:** node; PENDING: edge hover (the app has no edge Hovered control; graphty-element hovers edges and draws edge tooltips).
- **Status:** have.
- **Already proven by:** canvas-uat.mjs c01-point-at-nodes-and-an-edge; graphty/src/workspace/graph-place/**tests**/HoveredCount.real-element.test.tsx.
- **Prepared state (element-api):** s.selection.hover(id).
- **Caveats:** s.selection.hover(id) covers only selection.hovered and the Hovered layer's paint; it emits no node-hover and draws no tooltip (the tooltip is drawn only on the pointer path, graphty-element/src/NodeBehavior.ts). A workflow that reads a tooltip keeps a real pointer move over the node in its walk. A real pointer move after a prepared hover replaces it; prepare hover last.
- **Used by 22 workflows:** W02, W63, W76, W82, W99, W108, W142, W211, W213, W270, W283, W324, W328, W374, W382, W399, W408, W409, W415, W418, W422, W431.

### save-a-selection-as-a-set

**Save a selection as a named set.** A selection is kept as a named set that layers, filters and analysis scopes can use.

- **UI path:** Selection workspace > save the selection as a set (graphty/src/workspace/selection/SelectionEditor.tsx sets.createFrom).
- **Outcome checks:** session.sets lists the set with the selected members.
- **Variants:** from a selection; from a rule.
- **Status:** partial (only inside the selection workspace).
- **Already proven by:** graphty/src/workspace/selection/**tests**/SelectionEditor.real-element.test.tsx.
- **Prepared state (element-api):** await s.sets.createFrom(<members or scope>, { name }).
- **Used by 4 workflows:** W108, W109, W110, W1096.

## Time

### move-the-timeline-window

**Move the timeline window.** With a time field declared, the Timeline (T) window can be dragged, typed (From / To), stepped and played in Slide or Grow mode; items outside are hidden or ghosted; results can rerun as the window moves.

- **UI path:** 'Timeline' (T) dock > window handles or From / To > 'Step back' / 'Step forward' / 'Play' (Space; 'Pause' while playing) (graphty/src/workspace/time/TimeDock.tsx); Timeline settings > Step, Mode (Slide / Grow), Hidden / Ghost, When the window moves (graphty/src/workspace/time). 'Step time forward' and 'Play or pause time' are only Quick actions names.
- **Outcome checks:** session.time.current equals the window; session.visibility shows only items inside it (or ghosts the rest); stepping moves the window by the step.
- **Variants:** drag the window; type From / To; step forward; play; Grow mode; Ghost outside; rerun a result per window.
- **Status:** have (rerun per window partial).
- **Already proven by:** graphty/src/workspace/time/**tests**/TimelineDock.real-element.test.tsx; graphty/src/workspace/time/**tests**/Timeline.real-element.test.tsx; graphty/src/workspace/time/**tests**/TimelineShown.real-element.test.tsx.
- **Prepared state (element-api):** await s.time.setField(...); await s.time.setSettings({ step: 'month', mode: 'sliding' | 'cumulative' }); await s.time.window({ from, to }); await s.time.stepBy(1). The UI's 'Grow' mode is 'cumulative'; there is no 'grow' value. A workflow that only consumes per-window results also sets the results policy: await s.time.setSettings({ results: 'rerun' }) (TimeResultsPolicy 'keep' | 'stale' | 'rerun'); this variant has the step's partial status.
- **Caveats:** The dock's open state is app state: the walk opens it with T. For the per-window-metrics workflows (W228, W304, W307, W310, W311) rerunning per window is the deliverable: they walk the setting and the step-and-check themselves. Set the step explicitly: the default step is 'auto', which the element picks from the data. 'Step forward' moves the window by its step, not by its width, so check s.time.current after each step. The per-window rerun setting is in the dock's 'Timeline settings' popover; its visible label is 'Rerun' ('Rerun automatically' is only its tooltip). The time window never hides anything (graphty-element/src/session/visibility/VisibilityApi.ts): check it with s.visibility.outsideWindow(...) or s.visibility.windowCounts(), never by counting visible nodes or edges.
- **Used by 79 workflows:** W06, W07, W19, W32, W33, W46, W52, W60, W61, W63, W65, W67, W68, W70, W72, W93, W94, W95, W96, W98, W99, W100, W101, W102, W105, W106, W111, W112, W113, W118, W120, W122, W127, W133, W142, W143, W162, W165, W172, W175, W178, W179, W184, W188, W189, W191, W210, W213, W214, W221, W226, W227, W228, W242, W260, W272, W281, W304, W305, W307, W310, W321, W334, W366, W367, W368, W382, W388, W410, W419, W1013, W1139, W2036, W2072, W3006, W3048, W3049, W3079, W3080.

## Notes, saving and export

### add-a-note

**Add a note.** With a node, edge or the graph selected, N opens a note; its text and tags are saved, listed in the Notes place and the inspector, and kept with the project.

- **UI path:** Select a node > 'Add note' (N) > text, Tags > save; Notes place lists it (graphty/src/workspace/notes).
- **Outcome checks:** session.notes.list() has the note with its text, tags and target.
- **Variants:** on a node; on an edge; on the graph; with tags.
- **Status:** have.
- **Already proven by:** graphty/src/workspace/notes/**tests**/Notes.real-element.test.tsx; graphty/src/workspace/notes/**tests**/NotesFilter.real-element.test.tsx.
- **Prepared state (element-api):** s.notes.add({ text, tags, targets: [{ node: id }] }).
- **Used by 83 workflows:** W06, W09, W15, W16, W21, W22, W25, W35, W54, W59, W72, W88, W89, W90, W92, W93, W94, W95, W96, W98, W99, W100, W103, W105, W106, W110, W116, W117, W118, W120, W121, W122, W125, W127, W141, W143, W169, W180, W182, W196, W197, W198, W202, W203, W204, W208, W210, W212, W216, W230, W234, W240, W252, W258, W259, W262, W267, W268, W272, W275, W281, W313, W314, W316, W317, W321, W330, W336, W365, W366, W376, W406, W412, W415, W417, W423, W427, W1090, W2006, W2098, W2099, W3056, W3058.

### save-and-reopen-a-project

**Save and reopen a project.** Save keeps the project in the browser and Save as... writes a file (with presets such as Share without notes); reopening it from Recent projects or the file restores data, layers, filters, views, notes, pins and results.

- **UI path:** Main menu > 'Save' / 'Save as...' (preset) (graphty/src/workspace/project/commands.ts); Start page > 'Recent projects' > entry; or 'Open a file' with the saved file.
- **Outcome checks:** after reopening: counts, session.styles.list(), session.visibility.conditions, session.views, session.notes.list(), session.positions.pinned and session.runs.list() equal what was saved; a Share without notes copy has no notes.
- **Variants:** Save (browser); Save as... file; Save as... 'Share without notes'; reopen from Recent projects.
- **Status:** have.
- **Already proven by:** graphty/src/workspace/project/**tests**/Project.real-element.test.tsx; graphty/src/workspace/project/**tests**/RecentAndSaveProblems.real-element.test.tsx; graphty/src/workspace/autosave/**tests**/ReopenOwn.real-element.test.tsx; every dry-run route ends with a reload through autosave (run.mjs).
- **Prepared state (project-fixture):** Reopening is open-a-saved-project; saving's prepared form is session.project.save({ format: 1 }) whose text a later step opens.
- **Caveats:** Recent projects are kept in the app's IndexedDB (graphty/src/workspace/project/recent.ts); seeding it directly is not recommended (its record shape is the app's, not a public contract). Use a file instead.
- **Used by 40 workflows:** W03, W25, W31, W35, W61, W63, W65, W67, W68, W75, W92, W103, W106, W139, W142, W143, W145, W146, W175, W197, W226, W227, W239, W241, W246, W281, W312, W313, W315, W318, W322, W325, W330, W366, W406, W413, W417, W435, W2006, W3024.

### export-an-image

**Export an image.** Export... > Image writes a PNG, JPEG or WebP at a chosen preset and size, with a background and the legend in a chosen corner; a camera card exports one image per view.

- **UI path:** 'Export...' (Mod+E) > Image > Preset, Size, Format (PNG / JPEG / WebP), Background, Legend corner > Export (graphty/src/workspace/export). Camera card > 'Export image...'.
- **Outcome checks:** a file downloads with the chosen format's extension (graphty/src/workspace/export/choices.ts IMAGE_EXTENSIONS) and pixel size; the decoded image is not one uniform color (the count of distinct pixel values is above a floor); with Legend on, the chosen corner region differs from the same export with Legend off; transparent background (PNG): an empty corner pixel has alpha 0.
- **Variants:** PNG 2x with legend; For print preset; JPEG; WebP; transparent background (PNG only); per camera view; PENDING: SVG / PDF (graphty-element can, the app offers PNG, JPEG, WebP only).
- **Status:** have (raster); vector export element-only.
- **Already proven by:** graphty/src/workspace/export/**tests**/ExportDialog.real-element.test.tsx; graphty/src/workspace/export/**tests**/export-doors.real-element.test.tsx.
- **Prepared state (none):** Export is the last step of a workflow and produces a file, not state a later step consumes. Workflows end on their outcome check instead of exporting; the shared-step test proves export once per variant.
- **Caveats:** Downloads: page.waitForEvent('download').
- **Used by 285 workflows:** W04, W06, W08, W09, W10, W14, W15, W20, W21, W22, W23, W24, W25, W31, W32, W34, W35, W36, W38, W43, W49, W50, W51, W52, W53, W54, W56, W57, W58, W59, W60, W62, W63, W64, W66, W67, W68, W69, W70, W72, W73, W76, W81, W83, W84, W86, W87, W88, W90, W91, W92, W94, W95, W96, W98, W99, W100, W103, W104, W105, W106, W107, W108, W110, W116, W117, W118, W120, W123, W125, W127, W129, W131, W134, W135, W138, W139, W140, W142, W143, W152, W154, W155, W158, W159, W161, W162, W163, W165, W166, W167, W169, W170, W172, W175, W176, W178, W181, W183, W184, W185, W186, W187, W188, W189, W190, W193, W194, W196, W197, W198, W199, W200, W201, W202, W203, W204, W205, W206, W207, W208, W209, W210, W211, W212, W213, W214, W215, W216, W219, W220, W221, W224, W226, W227, W228, W229, W230, W231, W232, W233, W234, W235, W236, W237, W239, W240, W241, W242, W243, W244, W246, W247, W248, W249, W250, W251, W252, W253, W254, W255, W256, W257, W259, W260, W263, W265, W266, W269, W274, W283, W288, W289, W297, W304, W305, W306, W309, W310, W311, W313, W314, W315, W316, W318, W320, W321, W322, W323, W327, W330, W335, W337, W340, W344, W345, W348, W360, W364, W370, W371, W372, W373, W374, W375, W377, W378, W379, W380, W381, W382, W383, W384, W385, W386, W387, W389, W390, W391, W392, W393, W394, W395, W396, W398, W399, W400, W401, W402, W403, W404, W405, W406, W407, W409, W411, W412, W413, W414, W416, W417, W419, W423, W424, W425, W426, W427, W428, W429, W430, W431, W432, W433, W434, W435, W436, W437, W1006, W1013, W1042, W1054, W1132, W1138, W1139, W1156, W1158, W1159, W2000, W2006, W2030, W2037, W2038, W2066, W2072, W2096, W2097, W3006, W3054, W3055, W3056, W3057, W3066, W3096, W3102, W3103.

### export-data

**Export data.** Export... > Data writes CSV node and edge tables or a network file (GraphML, GEXF, GML, Pajek, JSON, XGMML, CX2) for All, Shown or Selection with chosen columns, and the file opens again with the same counts.

- **UI path:** 'Export...' (Mod+E) > Data > Tables or Network files > format > Scope (All / Shown / Selection) > Columns > Export (graphty/src/workspace/export/DataOutput.tsx).
- **Outcome checks:** the downloaded file's rows equal the scope's items; reopening a network file gives the same counts.
- **Variants:** CSV tables, All; CSV, Shown (after a filter); CSV, Selection; GraphML; GEXF; GML; Pajek; JSON; XGMML; CX2.
- **Status:** have.
- **Already proven by:** graphty/src/workspace/export/**tests**/DataOutput.real-element.test.tsx.
- **Prepared state (none):** A last step that produces a file: workflows check the state that would be exported instead (s.data.nodes({ scope: 'visible' })).
- **Used by 242 workflows:** W06, W07, W08, W10, W11, W13, W16, W19, W20, W21, W23, W24, W25, W26, W27, W28, W29, W30, W31, W32, W33, W35, W37, W38, W44, W45, W47, W48, W50, W51, W52, W53, W54, W55, W56, W58, W59, W61, W62, W63, W64, W66, W70, W72, W75, W77, W78, W79, W82, W84, W86, W88, W89, W90, W91, W92, W93, W94, W95, W96, W101, W102, W103, W105, W108, W109, W110, W112, W113, W116, W118, W119, W120, W121, W122, W126, W127, W128, W130, W136, W142, W143, W144, W146, W148, W151, W153, W154, W156, W157, W160, W162, W163, W164, W165, W166, W167, W168, W169, W170, W171, W172, W174, W176, W177, W179, W180, W182, W187, W188, W190, W191, W192, W193, W196, W197, W199, W200, W201, W203, W204, W205, W206, W207, W208, W209, W210, W211, W212, W213, W214, W215, W216, W217, W219, W220, W224, W226, W228, W229, W230, W231, W234, W235, W236, W237, W238, W241, W243, W244, W245, W247, W248, W251, W253, W256, W258, W262, W266, W267, W271, W274, W275, W288, W305, W306, W308, W309, W310, W311, W313, W314, W315, W318, W319, W320, W322, W326, W332, W333, W334, W335, W339, W361, W365, W367, W368, W373, W374, W378, W379, W380, W384, W385, W386, W387, W388, W389, W396, W399, W402, W403, W404, W408, W410, W433, W434, W435, W436, W437, W438, W1006, W1042, W1060, W1084, W1090, W1096, W1120, W1126, W1132, W1138, W1139, W1157, W1159, W2030, W2036, W2037, W2066, W2072, W2096, W2097, W2099, W3006, W3048, W3049, W3050, W3066, W3078, W3079, W3080, W3102, W3114.

### export-a-report

**Export a report.** Export... > Report generates a Markdown report with chosen sections (Image, Notes, Methods, Data changes, Data tables); a report setup can be saved and regenerated.

- **UI path:** 'Export...' > Report > Title, Sections > Export; Report > 'Save report' (+) > Saved (graphty/src/workspace/export/ReportOutput.tsx, reportConfigs.ts).
- **Outcome checks:** the report holds each chosen section: the methods of each run, the notes' text, the table rows.
- **Variants:** all sections; methods only; saved report setup.
- **Status:** have.
- **Already proven by:** graphty/src/workspace/export/**tests**/ExportDialog.real-element.test.tsx.
- **Prepared state (none (report setups: app-storage)):** A last step. Saved report setups live in localStorage (graphty/src/workspace/export/reportConfigs.ts REPORT_CONFIGS_KEY): page.addInitScript can seed one when a workflow regenerates a saved report.
- **Caveats:** The localStorage record shape is the app's own; seed it from a setup the shared-step test saved, not by hand.
- **Used by 81 workflows:** W15, W22, W25, W37, W42, W48, W54, W57, W59, W60, W64, W65, W71, W72, W75, W77, W87, W92, W93, W103, W105, W106, W108, W109, W110, W114, W117, W118, W121, W123, W125, W126, W128, W135, W136, W137, W164, W168, W187, W188, W189, W191, W193, W194, W195, W196, W201, W202, W207, W221, W224, W230, W234, W238, W246, W281, W306, W308, W315, W316, W317, W319, W320, W323, W336, W341, W342, W343, W359, W366, W376, W407, W416, W417, W426, W430, W436, W438, W1054, W3049, W3103.

### export-and-reuse-styles

**Export styles and reuse them.** Export... > Styles writes a .style.json, and opening it in another project adds its layers.

- **UI path:** 'Export...' > Styles > Export; in another project 'Open a file' (or Open project or file...) > the .style.json.
- **Outcome checks:** the second project's session.styles.list() includes the file's layers and they apply to its data.
- **Variants:** export; import into another project.
- **Status:** have.
- **Already proven by:** graphty/src/workspace/export/**tests**/ExportDialog.real-element.test.tsx (export half only: kind 'graphty-style', layers, no nodes); graphty/src/workspace/export/**tests**/style-loss-warning.real-element.test.tsx; no existing test opens an exported .style.json into another project and checks session.styles.list() (graphty/src/components/**tests**/import-styles.real-element.test.tsx covers styles carried inside graph files, not a .style.json); the shared-step test must cover the reuse half.
- **Prepared state (element-api):** Import: s.styles.applyTemplate(<StyleDocument>) with a fixture .style.json.
- **Used by 18 workflows:** W15, W43, W103, W145, W152, W159, W165, W211, W246, W253, W287, W323, W327, W370, W383, W393, W417, W427.

### export-a-recipe

**Export a recipe.** Export... > Recipe saves the column roles and joins so the same load can be repeated.

- **UI path:** 'Export...' > Recipe > Export.
- **Outcome checks:** the recipe names each source's roles and joins (session.recipe()).
- **Variants:** recipe.
- **Status:** have.
- **Already proven by:** graphty/src/workspace/export/**tests**/ExportDialog.real-element.test.tsx.
- **Prepared state (none):** A last step; s.recipe() is what it writes.
- **Used by 2 workflows:** W97, W298.

### undo-and-redo

**Undo and redo.** Undo in the header (or Mod+Z) takes back the last named step and Redo puts it back.

- **UI path:** Header 'Undo' (its name says what: 'Undo changing node color'), Mod+Z / Mod+Shift+Z (graphty/src/workspace/frame).
- **Outcome checks:** the state equals what it was before the step; Redo restores it.
- **Variants:** after a style change; after a data change; after expanding a node from a network source (the data.expand history step).
- **Status:** have.
- **Already proven by:** routes.mjs t49a-color-then-undo, t49b-color-then-undo; graphty/src/workspace/frame/**tests**/UndoHistory.real-element.test.tsx.
- **Prepared state (none):** Not state. Note for every prepared state: the element's API calls are undo steps; call s.history.clear({ pending: 'keep' }) at the end of a prepare whose workflow uses Undo, so Undo cannot take back the setup (graphty/src/workspace/start/open.ts clears history the same way).
- **Used by 14 workflows:** W14, W105, W110, W111, W149, W198, W204, W231, W232, W240, W361, W423, W1012, W1013.

### read-the-privacy-chip

**Read the privacy chip.** The status bar's privacy chip says whether anything leaves the machine ('Local only' when usage data is off and no AI provider is set), and clicking it opens Settings > Privacy.

- **UI path:** Status bar > the privacy chip ('Local only'; graphty/src/workspace/privacy/PrivacyChip.tsx) > click > Settings > Privacy.
- **Outcome checks:** the chip's text is 'Local only' with usage data off and no AI provider; its tooltip names what is sent ('Nothing is sent' or the analytics line) and 'Opens Settings > Privacy'; clicking it opens Settings on the Privacy section.
- **Variants:** usage data off, no AI provider (Local only); usage data on (content masked).
- **Status:** have.
- **Already proven by:** none found: the shared-step test is new.
- **Prepared state (api-read):** Read step: nothing to prepare. A workflow whose deliverable is the privacy judgment keeps the chip read in its walk; others drop it.
- **Caveats:** The chip reads app settings (usage answer, AI provider), not the element; a test that changed them seeds the app's kept settings with page.addInitScript before load.
- **Used by 12 workflows:** W61, W68, W69, W71, W89, W90, W108, W110, W112, W346, W1084, W1096.

### open-the-shortcut-sheet

**Open the keyboard shortcut sheet.** Pressing ? (or Main menu > Keyboard shortcuts) opens the sheet listing every command with its key.

- **UI path:** Press ? on the workspace, or Main menu > 'Keyboard shortcuts' (command help.shortcuts, graphty/src/workspace/frame/commands.ts).
- **Outcome checks:** the sheet is visible and lists the header Undo command with its key (Mod+Z); Escape closes it.
- **Variants:** press ?; Main menu > Keyboard shortcuts.
- **Status:** have.
- **Already proven by:** none found: the shared-step test is new.
- **Prepared state (none):** App state: the sheet is one key press (?), so a workflow that needs it presses ? in its walk.
- **Used by 3 workflows:** W111, W232, W287.

## Pending shared steps

These are shared by two or more workflows but cannot be done in the app yet. Each workflow keeps them as PENDING steps that
name the reason, and the shared-step test is written when the capability lands.

| Pending step                   | What it would prove                                                                                                       | Why it is pending                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Workflows                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ask-the-assistant              | A plain-language request to the Assistant changes the graph or answers, with its steps listed.                            | pending: assistant only: The Assistant needs a cloud provider key and sends data to that provider; acceptance tests run with no key. Testable only with a recorded or local provider.                                                                                                                                                                                                                                                                                                                     | W149, W227, W238, W262, W263, W1012, W1013, W1132                                                                                                                                                                                                                                                                                                                           |
| collapse-a-group               | Members of a group collapse into one node with summed edges and expand again.                                             | pending: assistant only: Only the AI Assistant reaches group collapse (graphty-element's collapse); no form or menu does. The node menu's Collapse undoes a server Expand, not a grouping. Element-api equivalent exists for setup only: await s.groups.collapse({ run: <grouping run>, group: <value> }) or s.groups.collapse({ groupBy: <column>, group }) (GroupsApi), so a workflow that needs a collapsed graph can prepare it. Not s.data.collapse, which removes what a network expansion brought. | W11, W47, W72, W76, W77, W80, W81, W82, W85, W88, W105, W113, W117, W129, W134, W187, W188, W189, W214, W254, W260, W348, W381, W389, W426, W1132, W3096                                                                                                                                                                                                                    |
| find-a-time-respecting-path    | A shortest path in event-time order.                                                                                      | pending: assistant only: graphty-element's path takes a time order, but the Path form hides it; only the Assistant reaches it.                                                                                                                                                                                                                                                                                                                                                                            | W05, W09, W40, W105, W120, W122, W307, W308, W3048, W3049                                                                                                                                                                                                                                                                                                                   |
| enter-vr-or-ar                 | The Mode tool enters and exits an immersive session.                                                                      | pending: no WebXR in the test browser: WebXR has no device in headless Chromium; the command is disabled there ('Not available').                                                                                                                                                                                                                                                                                                                                                                         | W412, W414, W415, W416, W418, W420                                                                                                                                                                                                                                                                                                                                          |
| export-a-vector-image          | The drawing exports as SVG or PDF for figures.                                                                            | pending: element-only: graphty-element can write SVG and PDF; the app's Export offers PNG, JPEG and WebP only (graphty/src/workspace/export/choices.ts).                                                                                                                                                                                                                                                                                                                                                  | W31, W241, W383, W390, W391, W392, W393                                                                                                                                                                                                                                                                                                                                     |
| draw-node-pie-charts           | Nodes are drawn as pies from a column of value lists.                                                                     | pending: experiment and open PR: Needs the file-styles experiment and open PR 10588 (a node chart replaces the node's shape), not on master.                                                                                                                                                                                                                                                                                                                                                              | W21, W241, W242, W253, W282, W390, W391, W392, W394, W395, W3056                                                                                                                                                                                                                                                                                                            |
| show-an-adjacency-matrix       | A matrix view of the graph ordered by a node column.                                                                      | pending: missing: No matrix view in the app or graphty-element.                                                                                                                                                                                                                                                                                                                                                                                                                                           | W85, W87, W155, W158, W162, W163, W232, W234, W2096, W2097, W2098, W2099, W3079, W3114                                                                                                                                                                                                                                                                                      |
| compare-networks-side-by-side  | Several networks drawn side by side with shared layout and styles, linked cameras.                                        | pending: missing: Missing in the app and graphty-element.                                                                                                                                                                                                                                                                                                                                                                                                                                                 | W32, W34, W37, W38, W42, W46, W48, W60, W70, W86, W104, W106, W108, W109, W118, W121, W130, W154, W165, W170, W178, W181, W184, W191, W192, W193, W194, W207, W209, W249, W254, W258, W270, W295, W311, W321, W337, W360, W372, W373, W374, W375, W377, W379, W384, W396, W398, W400, W403, W414, W434, W438, W1042, W1138, W1139, W1159, W2030, W3006, W3049, W3057, W3058 |
| import-an-adjacency-matrix     | A square matrix file loads as weighted edges.                                                                             | pending: missing: No matrix reader (a Pajek *Matrix section works; a bare CSV matrix is not read).                                                                                                                                                                                                                                                                                                                                                                                                        | W158, W161, W199, W200, W201, W226, W295, W373, W374, W375, W376, W377, W1042, W2099                                                                                                                                                                                                                                                                                        |
| import-a-tree-file             | A phylogenetic tree file opens as a graph.                                                                                | pending: missing: No Newick or NEXUS reader.                                                                                                                                                                                                                                                                                                                                                                                                                                                              | W67, W393, W394, W395, W400, W401                                                                                                                                                                                                                                                                                                                                           |
| import-an-event-log            | An event log opens with case, activity, timestamp and resource roles.                                                     | pending: missing: No event-log import.                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | W339, W340, W342, W344, W346, W347, W348                                                                                                                                                                                                                                                                                                                                    |
| derive-a-process-map           | A directly-follows map with frequencies and durations is built from an event log and re-derived when filters change.      | pending: missing: No process-map derivation.                                                                                                                                                                                                                                                                                                                                                                                                                                                              | W340, W341, W342, W343, W344, W345, W346, W347, W348, W359, W360                                                                                                                                                                                                                                                                                                            |
| list-process-variants          | The variants of an event log with case counts and top-k filters.                                                          | pending: missing: Missing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | W340, W342, W343, W344                                                                                                                                                                                                                                                                                                                                                      |
| drill-into-a-case              | A case's event history or a named set of cases opens.                                                                     | pending: missing: Missing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | W339, W340, W341, W345                                                                                                                                                                                                                                                                                                                                                      |
| filter-cases-by-rule           | Follower rules, endpoints and four-eyes conditions select cases.                                                          | pending: missing: Missing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | W341, W343                                                                                                                                                                                                                                                                                                                                                                  |
| set-process-detail             | Activity and path detail sliders thin the process map.                                                                    | pending: missing: Missing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | W340, W343                                                                                                                                                                                                                                                                                                                                                                  |
| replay-cases-on-the-map        | Cases animate as tokens along the process map.                                                                            | pending: missing: Missing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | W340, W344, W345, W346                                                                                                                                                                                                                                                                                                                                                      |
| overlay-conformance            | Deviations and fitness numbers are drawn on a process model.                                                              | pending: missing: Missing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | W345, W346, W348                                                                                                                                                                                                                                                                                                                                                            |
| generate-a-null-ensemble       | Randomized graphs that keep degrees or totals are generated for comparison.                                               | pending: missing: Missing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | W03, W37, W38, W41, W42, W44, W153, W164, W172, W3050                                                                                                                                                                                                                                                                                                                       |
| load-a-graph-set               | A set of per-subject graphs loads with a covariate table.                                                                 | pending: missing: Missing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | W153, W154, W155                                                                                                                                                                                                                                                                                                                                                            |
| run-a-removal-sweep            | Each node or link is removed in turn (or in order, with replicates) and the impact written as a column or survival curve. | pending: missing: Only single Simulate removing exists; no sweep or sequence.                                                                                                                                                                                                                                                                                                                                                                                                                             | W45, W77, W166, W178, W215, W219, W220, W3049                                                                                                                                                                                                                                                                                                                               |
| check-result-stability         | Centrality or community results are rerun by subsampling or bootstrap to show their stability.                            | pending: element-only: graphty-element has runs.stability and runs.sweep; no app control reaches them.                                                                                                                                                                                                                                                                                                                                                                                                    | W03, W04, W23, W38, W41, W42, W46, W104, W177, W180, W184, W245, W254, W373, W377, W2097, W2098                                                                                                                                                                                                                                                                             |
| record-a-dataset-version       | A source records its release or materialization version.                                                                  | pending: missing: Missing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | W156, W157, W3066                                                                                                                                                                                                                                                                                                                                                           |
| draw-parcel-nodes              | Nodes are drawn as atlas parcel meshes.                                                                                   | pending: missing: Missing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | W158, W159                                                                                                                                                                                                                                                                                                                                                                  |
| share-a-link                   | A private read-only link, an interactive page or an embed opens the project or view with no account.                      | pending: missing: Missing in the app.                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | W68, W234, W239, W240, W1018                                                                                                                                                                                                                                                                                                                                                |
| draw-a-graph-by-hand           | Clicking adds nodes and dragging connects them.                                                                           | pending: missing: Only the Assistant or Paste add nodes and edges; no canvas authoring. 'New project' itself exists.                                                                                                                                                                                                                                                                                                                                                                                      | W232, W239, W406, W423, W426                                                                                                                                                                                                                                                                                                                                                |
| step-through-an-algorithm      | An algorithm's steps play with previous, next and play.                                                                   | pending: missing: Missing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | W232, W239                                                                                                                                                                                                                                                                                                                                                                  |
| show-the-graph-in-a-notebook   | The graph shows in Jupyter, Colab or R.                                                                                   | pending: missing: Missing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | W235, W236                                                                                                                                                                                                                                                                                                                                                                  |
| propagate-a-dependency-failure | A failure propagates through required inputs, honoring alternates.                                                        | pending: missing: Missing everywhere.                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | W215, W216, W221                                                                                                                                                                                                                                                                                                                                                            |
| simulate-a-cascade             | A threshold cascade or DebtRank runs in rounds.                                                                           | pending: missing: Missing everywhere.                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | W221, W227                                                                                                                                                                                                                                                                                                                                                                  |
| run-radius-limited-centrality  | Betweenness and closeness limited to a distance radius, one column per radius.                                            | pending: missing: Missing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | W220, W229                                                                                                                                                                                                                                                                                                                                                                  |
| search-for-a-pattern           | A typed pattern or motif search lists matches.                                                                            | pending: missing: Only Every route exists.                                                                                                                                                                                                                                                                                                                                                                                                                                                                | W06, W07, W09, W34, W69, W78, W118, W120, W128, W183, W197, W204, W217, W230, W236, W258, W262, W263, W336, W420, W3055                                                                                                                                                                                                                                                     |
| select-a-map-area              | Box, lasso, radius or polygon selection on the map.                                                                       | pending: element-only: graphty-element has box and lasso selection; the app never turns it on.                                                                                                                                                                                                                                                                                                                                                                                                            | W216, W220, W221, W2066                                                                                                                                                                                                                                                                                                                                                     |
| export-a-timeline-video        | Timeline playback records as a video or image sequence.                                                                   | pending: missing: Missing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | W304, W307, W321                                                                                                                                                                                                                                                                                                                                                            |
| build-a-network-per-window     | One network per time slice, shown as small multiples.                                                                     | pending: missing: Missing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | W181, W184, W306, W307, W309, W1042, W1138, W1139                                                                                                                                                                                                                                                                                                                           |
| track-community-evolution      | Communities are matched across periods (alluvial).                                                                        | pending: missing: Missing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | W306, W309                                                                                                                                                                                                                                                                                                                                                                  |
| export-per-window-metrics      | Metrics for every timeline window export as one table.                                                                    | pending: partial: Partial: one window at a time only.                                                                                                                                                                                                                                                                                                                                                                                                                                                     | W3006, W3048                                                                                                                                                                                                                                                                                                                                                                |
| diff-two-graph-versions        | A diff of two versions of a graph is shown.                                                                               | pending: element-only: graphty-element has a compare join the app never reaches.                                                                                                                                                                                                                                                                                                                                                                                                                          | W13, W76, W79, W83, W86, W108, W109, W134, W135, W136, W309, W320, W323, W1013, W1132, W3079                                                                                                                                                                                                                                                                                |
| aggregate-to-groups            | Nodes aggregate to groups with small-cell suppression.                                                                    | pending: missing: Missing (collapse only through the Assistant).                                                                                                                                                                                                                                                                                                                                                                                                                                          | W187, W188, W189, W190, W191, W194, W316, W319                                                                                                                                                                                                                                                                                                                              |
| mark-deliverable-handling      | A confidentiality marking every export carries.                                                                           | pending: missing: Missing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | W315, W316, W319, W1018, W2006                                                                                                                                                                                                                                                                                                                                              |
| follow-a-host-active-item      | A host app sets the active node and gets clicked ids back.                                                                | pending: element-only: graphty-element has selection API and events; the app has no host input.                                                                                                                                                                                                                                                                                                                                                                                                           | W2038                                                                                                                                                                                                                                                                                                                                                                       |
| import-a-note-vault            | Logseq, TheBrain, Zotero or Markdown vault notes import.                                                                  | pending: missing: Missing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | W328, W329                                                                                                                                                                                                                                                                                                                                                                  |
| build-a-network-from-a-matrix  | A kNN or threshold network is built from a distance, correlation or similarity matrix.                                    | pending: missing: Missing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | W379, W396, W397, W433, W1006, W1042, W1060, W3006, W3103                                                                                                                                                                                                                                                                                                                   |
| compute-signed-centrality      | Strength and expected influence on signed weights.                                                                        | pending: missing: Missing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | W373, W374, W376                                                                                                                                                                                                                                                                                                                                                            |
| infer-a-haplotype-network      | MSN, TCS or median-joining networks from an alignment.                                                                    | pending: missing: Missing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | W390, W391, W392                                                                                                                                                                                                                                                                                                                                                            |
| compute-flow-balances          | In, out, net and gross flows per place and two-way pair merge.                                                            | pending: missing: Missing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | W380, W383, W386                                                                                                                                                                                                                                                                                                                                                            |
| draw-regions-as-areas          | Filled region polygons on the map.                                                                                        | pending: missing: Missing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | W380, W384                                                                                                                                                                                                                                                                                                                                                                  |
| reroot-a-tree                  | A tree reroots on an outgroup or edge.                                                                                    | pending: missing: Missing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | W393, W400                                                                                                                                                                                                                                                                                                                                                                  |
| overlay-a-tree-set             | Many trees overlay on shared tips.                                                                                        | pending: missing: Missing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | W394, W395                                                                                                                                                                                                                                                                                                                                                                  |
| show-tip-annotation-tracks     | Strips or bars aligned beside tree tips.                                                                                  | pending: missing: Missing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | W393, W401                                                                                                                                                                                                                                                                                                                                                                  |
| export-node-positions          | Layout coordinates export as node columns.                                                                                | pending: missing: Missing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | W379, W391                                                                                                                                                                                                                                                                                                                                                                  |
| map-identifiers                | Ids map between namespaces or releases with unmatched ids listed.                                                         | pending: missing: Missing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | W20, W241, W243, W251, W291, W430, W438, W1054, W1126, W3102, W3103                                                                                                                                                                                                                                                                                                         |
| open-an-unsupported-format     | GFA/FASTG, Parquet/Arrow/Feather, GeoJSON/shapefile/KMZ/OSM, FollowTheMoney/Maltego files open.                           | pending: missing: No reader for these formats (graphty-element/src/catalog/formats.ts lists csv, cx, cx2, cys, dot, gephi, gexf, gml, graphml, graphty, json, neo4j, obo, pajek, sif, xgmml, xlsx).                                                                                                                                                                                                                                                                                                       | W219, W220, W229, W1084, W1096, W1120, W1156, W1157, W1158, W1159, W1162, W2030, W2072, W3103                                                                                                                                                                                                                                                                               |

## Candidate names that are not shared steps

The per-workflow extraction named candidate shared steps freely, so the same work appears under many names. Every name maps to
a shared step in `common.json` `aliases`; these map to none, for the reason given:

| Candidate name                | Why it is not a shared step                                                                                                                                                                                                                                                                 |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| add-figure-text               | One workflow (W383); missing, kept as a PENDING step in it.                                                                                                                                                                                                                                 |
| aggregate-large-source        | One workflow (W382); missing, kept as a PENDING step in it.                                                                                                                                                                                                                                 |
| collapse-clades               | One workflow (W393); missing, kept as a PENDING step in it.                                                                                                                                                                                                                                 |
| compare-partitions            | One workflow (W384); missing, kept as a PENDING step in it.                                                                                                                                                                                                                                 |
| compute-bipartite-indices     | One workflow (W163); missing, kept as a PENDING step in it.                                                                                                                                                                                                                                 |
| estimate-network-from-items   | One workflow (W373); missing, kept as a PENDING step in it.                                                                                                                                                                                                                                 |
| export-report-pdf             | One workflow (W376); missing, kept as a PENDING step in it.                                                                                                                                                                                                                                 |
| fit-spatial-interaction-model | One workflow; a missing capability kept as a PENDING step in it.                                                                                                                                                                                                                            |
| layer-from-selection          | One workflow (W117): New layer from selection is that workflow's own step; a workflow needing such a layer prepares it with add-a-style-layer-with-a-condition's element-api call on the selected ids.                                                                                      |
| node-ring-gauge               | One workflow (W375); missing, kept as a PENDING step in it.                                                                                                                                                                                                                                 |
| open-start-page               | Arriving on the start page is where every test begins; it makes no state and needs no step of its own.                                                                                                                                                                                      |
| orient-signed-edges           | One workflow (W387); missing, kept as a PENDING step in it.                                                                                                                                                                                                                                 |
| read-column-distribution      | As read-column-histogram: part of building a condition, judged by the workflow.                                                                                                                                                                                                             |
| read-column-histogram         | Reading a column's histogram on a filter or condition card is part of building that card (add-a-filter-card) and of the workflow's own judgment; no separate state.                                                                                                                         |
| read-field-coverage           | Reading each attribute's type and fill in Fields is the data-quality workflows' own judgment; it produces nothing later steps consume.                                                                                                                                                      |
| read-metric-explanation       | Reading what a measure means (hover text, Made with) is the deliverable of the learning workflows that do it; it produces nothing later steps consume.                                                                                                                                      |
| rename-column                 | W145's own deliverable (curated perspectives: rename columns to business terms), walked in that workflow through the Table dock header; a workflow that only consumes the new name prepares it with await s.data.renameColumn(ref, name) (graphty/src/workspace/table/TableDock.tsx).       |
| rerun-analysis-per-window     | The per-window-metrics workflows' own deliverable (W304, W307, W310, W311): they walk Timeline settings > When the window moves: Rerun and check the result after a step. A workflow that only consumes per-window results prepares it with move-the-timeline-window's results policy call. |
| rerun-on-window-change        | As rerun-analysis-per-window (W228): the workflow's own deliverable, walked.                                                                                                                                                                                                                |
| show-audience-overlap-matrix  | One workflow (W211); missing, kept as a PENDING step in it.                                                                                                                                                                                                                                 |
| show-context-mesh             | One workflow (W152); missing, kept as a PENDING step in it.                                                                                                                                                                                                                                 |
| show-schema-meta-graph        | One workflow (W151); missing, kept as a PENDING step in it.                                                                                                                                                                                                                                 |
| start-from-guided-chip        | The start page's hero chips (Communities, Key players, Shortest path) act on its demo graph, not on the reader's data (graphty/src/workspace/start/HeroGraph.tsx); nothing a later step consumes. Kept in its workflows as their own onboarding step.                                       |
| step-network-stack            | One workflow (W161); missing, kept as a PENDING step in it.                                                                                                                                                                                                                                 |

A step's shared step is resolved in one order, and every shared step's workflow list is generated from the workflow plans
(`workflow-plans/batch-*.json`), never edited by hand (`common.json` `routing`):

1. `stepOverrides['<workflow id>/<step n>']`, when present (null means the step is not a shared step);
2. else, when the step named no candidate, `capabilityTargets[<its capability>]` (for example every unnamed `comparison-view`
   step is compare-networks-side-by-side, every unnamed `algorithm-progress` step is cancel-a-running-analysis);
3. else `aliases[<its candidate name>]`.

The overrides record the refinements a step's words call for:

- a CSV step whose words set no role beyond the two ends is open-a-csv-file; one that sets Weight, Kind, Time, coordinates,
  positions, a key, a direction or two tables is load-tables-with-column-roles (in source, 'Open a file' loads a CSV at once
  with guessed roles; setting roles before loading is the Data page, reached through 'New from data...'). The candidate names
  do not follow this line, so most CSV steps carry an override;
- a 'load-file' step on a graph format (GraphML, GML, DOT, XGMML or CX2, dynamic GEXF, a JSON graph) is open-a-graph-file;
- a 'run an algorithm' step naming Every route is find-every-route;
- a step whose capability routes it but whose words do another thing is overridden (a network form's Test preview is not the
  Data page preview; an UpSet view is not side-by-side networks).

## What the coverage map got wrong here

Checked against source on 2026-12-01:

- 'Open a file > Data page > set roles > Load' does not exist as one path. 'Open a file' on the start page loads a data file at
  once with guessed roles (`graphty/src/workspace/start/open.ts` `openFiles` -> `openFirst` -> `drawFirst`); the Data page and
  its Load button are reached through 'New from data...' (`graphty/src/workspace/start/commands.ts`).
- Walktrap and Infomap are not algorithms graphty-element offers (`graphty/src/workspace/analyze/words.ts` lists none).
- The node menu's 'Collapse' undoes a server Expand (`graphty/src/workspace/server/commands.ts`); it is not group collapse.
- The start page's hero chips (Communities, Key players, Shortest path) act on the demo graph only.
- 'New from data...' is not on the start page or in the main menu; the command (`data.new`) is reached through Quick actions.
  'Paste' is on the Sources '+' (and Mod+V), not in the main menu. The start page generates graphs from its 'Generate a graph'
  cards; 'Generator...' is a Sources '+' command.
- The Mode popover holds a 'Mode' segmented control (2D, 3D, VR, AR); key 5 toggles 2D and 3D. 'Switch to 2D' and 'Switch to
  3D' are Quick actions rows only.
- A network source loads through `session.data.import` with a `source` id; `session.data.connect` is a join step that makes
  edges from a field, not a network load.
- Group collapse is `session.groups.collapse`; `session.data.collapse` removes what a network expansion brought.
