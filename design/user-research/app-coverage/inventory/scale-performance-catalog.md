# Scale, performance and catalogs -- graphty app inventory

Area: how big a graph the graphty app loads and draws, what it does as graphs get large (detail
levels, aggregation, warnings, refusals, cost estimates), the performance limits stated in code,
docs and benchmarks, and the full lists the app offers (import formats, export formats, layouts,
algorithms, sample datasets, generators).

Basis: origin/master as fetched 2026-11-28, with the four experiments on (`?features=all`:
cosmograph, file-styles, source-steps, source-references) and the open feature pull requests in
tmp/app-coverage/in-development.md treated as merged. Paths are repo-relative. "Real-element test"
means a vitest browser-mode test (headless Chromium) that mounts the real graphty-element and drives
it with real input; other graphty `*.test.tsx` files also run in Chromium but may use stand-ins.

Availability values: `master`, `flag:<id>`, `pr:<number>`, `assistant-only` (reachable only by
asking the in-app AI assistant), `element-only` (in graphty-element, no way to reach it from the app).

---

## Part A -- Scale and performance

### SP-01 load-ceiling-refusal

- What a user can do: open graphs up to 100,000 nodes and 1,000,000 edges (default render path). A
  file, sample or server load past either is refused with a notice in plain words, e.g.
  "<name> could not be opened: it would make 2,000,000 nodes; graphty draws at most 1,000,000".
- How to reach it: any load -- Open project or file... (Ctrl/Cmd+O), the Sources "+" menu (File...,
  Samples..., Generator..., Network data..., Paste), drop a file, a start-page tile.
- Availability: master.
- Code: graphty-element/src/session/limits.ts:156-195 (`DEFAULT_LIMITS`: renderCeiling 100,000,
  edgesDrawn 1,000,000; measured table at lines 25-41), limits.ts:207-228 (`tooLargeError`,
  E_TOO_LARGE); graphty/src/workspace/project/words.ts:103-123 (`tooLarge` wording);
  graphty/src/workspace/data-page/words.ts:323-324; graphty/src/workspace/server/words.ts:44
  ("too large to draw").
- Limits/options: limit is per load and cumulative (held + adding). The element's own comment says
  the ceiling is "the size at which the renderer dies, not the size at which it is pleasant": about
  1 frame/s at 1M edges; 60 fps to ~40,000 edges, 30 fps to ~80,000 (limits.ts:46-52). No in-app way
  to change the ceiling except SP-02.
- Tests: graphty/src/workspace/project/**tests**/loadWords.test.ts, errorWords.test.ts,
  project.test.tsx (wording only, no real load past the ceiling). No real-element test loads a graph
  past the ceiling.

### SP-02 cosmograph-batched-rendering (million-node ceiling)

- What a user can do: with the Cosmograph-inspired experiment on, the app draws on graphty-element's
  batched render path and raises the ceilings to 1,000,000 nodes and 1,000,000 edges, each drawable
  as its own object. Nothing on screen names the switch; larger graphs simply open and draw faster.
- How to reach it: `?features=cosmograph` (or `all`) in the address; no in-app toggle.
- Availability: flag:cosmograph.
- Code: graphty/src/workspace/frame/ElementHost.tsx:33-43 (`COSMOGRAPH_LIMITS`), :171-177 (sets
  `element.renderPath = "batched"` and `element.limits`); graphty/src/workspace/features.ts:9-18;
  graphty-element/src/features/registry.ts:29-31; graphty-element/src/session/limits.ts:197-212
  (ceilings honored only on "batched").
- Limits/options: benchmarks/compare/perf-baseline.json (element bench, not the app): 1M nodes + 1M
  edges batched first frame ~9.3 s, still frame ~86 ms, heap ~679 MB; 100k + 1M batched ~3.6 s; the
  objects path refuses 1M nodes. Patterned (dashed/dotted) and animated lines are not batched and
  run out of heap earlier (limits.ts:84-87).
- Tests: graphty/src/workspace/**tests**/CosmographFlag.real-element.test.tsx (render path switches,
  Blending row); graphty/src/workspace/frame/**tests**/CanaryDrawing.real-element.test.tsx.

### SP-03 long-edge-fade-and-blending

- What a user can do: in the Style tab, on an edge layer, the Line section gains Fade start, Fade
  end, Fade opacity and Blending rows, so long edges fade out and dense edges blend instead of
  piling into a solid mass.
- How to reach it: Style panel > a layer > Edges > Line > "+" > Blending / Fade end.
- Availability: flag:cosmograph.
- Code: graphty/src/workspace/style/words.ts:235-267, :322, :682-685;
  graphty/src/workspace/style/parts/parts.ts:425-428; graphty/src/workspace/style/coverage.ts:300-303.
- Limits/options: rows absent with the flag off.
- Tests: graphty/src/workspace/**tests**/CosmographFlag.real-element.test.tsx;
  graphty/src/workspace/style/**tests**/parts.test.ts.

### SP-04 automatic-node-level-of-detail

- What a user can do: on graphs past ~3,125 default nodes the element automatically draws nodes as
  low-detail meshes (20 triangles instead of 320) so frames stay fast; the user does nothing.
  On master the only user control is Shape's Wireframe row, which also writes low detail; PR 7325
  adds an explicit "Mesh detail" row under Nodes > Shape > Wireframe settings.
- How to reach it: automatic. Explicit control: Style panel > Nodes > Shape > Wireframe (master);
  Wireframe settings > Mesh detail (pr:7325).
- Availability: master (automatic); pr:7325 (Mesh detail row).
- Code: graphty-element/src/session/limits.ts:54-79 (measured table), :124-140
  (`fullDetailOverBudget`), :164 (`fullDetailTriangleBudget: 1_000_000`);
  graphty/src/workspace/style/shaderSlots.ts:473-484 (Wireframe writes `node.meshDetail` "low");
  graphty/src/workspace/style/coverage.ts:37 (master: "no row of its own"); PR 7325 changes
  coverage.ts to `at("Nodes, Shape, Wireframe settings, Mesh detail ...")`.
- Limits/options: budget counts every node as the default icosphere (a sphere shape is
  underestimated, limits.ts:137). The triangle budget itself is not settable in the app.
- Tests: none in graphty for the automatic switch (element bench:
  graphty-element/test/browser/node-detail-frame.bench.test.ts).

### SP-05 smooth-only-at-rest-on-large-graphs

- What a user can do: on a graph with more than 100,000 edges, camera moves draw without
  antialiasing and the picture smooths once the view stops, keeping orbit/pan responsive.
- How to reach it: automatic once edge count passes 100,000.
- Availability: master.
- Code: graphty/src/workspace/frame/ElementHost.tsx:44-49 (`AT_REST_ABOVE_EDGES = 100_000`),
  :153-165 (re-applied on `data:changed`).
- Limits/options: threshold is the app's constant; not user-settable.
- Tests: graphty/src/workspace/frame/**tests**/AntialiasAtRest.real-element.test.tsx.

### SP-06 render-on-demand

- What a user can do: nothing visible; a still graph is not redrawn every animation frame, which
  frees the main thread (important on software GPUs).
- How to reach it: automatic.
- Availability: master.
- Code: graphty/src/workspace/frame/ElementHost.tsx:87-92, :117 (`rendering: { onDemand: true }`).
- Limits/options: none exposed.
- Tests: none specific.

### SP-07 large-dataset-warning

- What a user can do: in the sample library a large dataset's card says "Large: 1.4 MB, slower to
  open"; picking it opens a dialog with its node/edge counts, download size, "Expect anything from
  several seconds to a minute or two", source and license, with Cancel / Open.
- How to reach it: start page > Sample library (scroll down), or Sources "+" > Samples...; click a
  card marked Large.
- Availability: master.
- Code: graphty/src/workspace/start/library.ts:36-49 (`fitsInBrowser`, `isLarge`: past
  largeGraphThreshold 10,000 nodes or past the ceilings); graphty/src/workspace/start/sampleLibrary.ts:134-141
  (`noteOf`); graphty/src/workspace/start/LibraryDialogs.tsx:21-80 (`DatasetDialog`).
- Limits/options: "large" = more than 10,000 nodes (element's shipped, unmeasured
  `largeGraphThreshold`).
- Tests: graphty/src/workspace/start/**tests**/StartPageFrame.real-element.test.tsx:310 ("says what a
  large dataset takes before it downloads, and leaves out one the element does not open").

### SP-08 over-ceiling-datasets-hidden

- What a user can do: datasets the element cannot open are not offered at all, so a user never
  picks a tile that opens empty.
- How to reach it: implicit in the sample library and Samples dialog.
- Availability: master.
- Code: graphty/src/workspace/start/sampleLibrary.ts:181-184 (`fitsInBrowser(dataset)` with default
  limits); graph-samples/src/datasets/hosted.ts:9-175.
- Limits/options: hidden today: road-ny (264,346 nodes / 733,846 edges), ogbn-arxiv (169,343 /
  1,166,243), com-dblp (317,080 / 1,049,866). The check always uses DEFAULT_LIMITS, so with the
  cosmograph flag on (1M/1M) road-ny would load but is still hidden (see near-misses).
- Tests: StartPageFrame.real-element.test.tsx:262, :310; graphty/src/data/**tests**/startSamples.test.ts.

### SP-09 loading-progress-card

- What a user can do: while a load runs, the canvas shows "Reading <project>" with live node and
  edge counts and a progress bar (indeterminate when the element cannot say how far). Network data
  tiles show as busy and stop when the user opens something else.
- How to reach it: automatic during any load.
- Availability: master.
- Code: graphty/src/workspace/canvas/CanvasOverlays.tsx:316-350 (`LoadingCard`), :385-396;
  graphty/src/workspace/canvas/StateCard.tsx:13-55.
- Limits/options: no Cancel on the card (element cannot report it, issue #296,
  CanvasOverlays.tsx:357-360); network loads stop when the form closes.
- Tests: graphty/src/workspace/canvas/**tests**/CanvasOverlays.real-element.test.tsx;
  graphty/src/workspace/start/**tests**/NetworkStart.real-element.test.tsx:241, :451.

### SP-10 gpu-acceleration-setting

- What a user can do: choose GPU acceleration Automatic / Off / Required, kept in this browser, and
  read where it stands ("Now: on (nvidia ...)", "Now: off. <reason>").
- How to reach it: Settings... (Ctrl/Cmd+,) > Performance > GPU acceleration.
- Availability: master.
- Code: graphty/src/workspace/settings/SettingsDialog.tsx:263-316 (`accelerationLine`,
  `Performance`), :44-47 (sections); graphty/src/workspace/settings/preferences.ts:24-31;
  graphty/src/workspace/frame/ElementHost.tsx:242 (`acceleration=` on the tag).
- Limits/options: what WebGPU accelerates is graphty-element's choice (force layout and some
  algorithms); "Required" makes GPU-only work refuse without a GPU ("Needs a graphics card this
  browser does not offer", analyze/words.ts:823-824; layout/refusalWords.ts:58).
- Tests: graphty/src/workspace/settings/**tests**/Performance.real-element.test.tsx.

### SP-11 webgpu-status-chip

- What a user can do: see "WebGPU: enabled" / "WebGPU: disabled" in the status bar.
- How to reach it: status bar, bottom of the workspace.
- Availability: master.
- Code: graphty/src/workspace/frame/WebGpuChip.tsx:1-25; graphty/src/workspace/frame/useAccelerationStatus.ts.
- Tests: graphty/src/workspace/frame/**tests**/WebGpuChip.real-element.test.tsx.

### SP-12 run-and-layout-cost-estimates

- What a user can do: before running an analysis or a layout, see how long it will take ("Under a
  second", "About 4 seconds", "About 3 minutes", "Time cannot be estimated"); methods estimated at 10
  seconds or more are tagged "slow"; the Layout list marks the "Recommended" layout for this graph;
  methods that cannot run are dimmed with the reason ("Needs edge weights", "Needs a connected
  graph; this one is in 3 pieces", "Select a node first").
- How to reach it: toolbar Analyze (Shift+A) > a method (cost line beside Run); toolbar Layout >
  list (Recommended / slow tags) > a layout form (cost line beside Apply).
- Availability: master.
- Code: graphty/src/workspace/analyze/words.ts:395-425 (`costLine`, `SLOW_SECONDS = 10`, `isSlow`),
  :810-829 (`runRefusalWords`); graphty/src/workspace/analyze/AnalyzePopover.tsx:519-529;
  graphty/src/workspace/layout/methods.ts:251-270 (`unavailable`), :313-345 (`choiceOf`,
  `layoutChoices`); graphty/src/workspace/layout/LayoutForm.tsx:145, :436, :566;
  graphty/src/workspace/layout/LayoutPopover.tsx:232-257.
- Limits/options: the element's cost gate runs a method exactly up to 30 s estimated
  (`DEFAULT_EXACT_COMPUTATION_CAP_SECONDS`) and 512 MB of result columns, then approximates or
  refuses (graphty-element/src/session/cost/estimate.ts:1318-1327). A refusal reads "it passed its
  size limit" (inspector/words.ts:854).
- Tests: graphty/src/workspace/layout/**tests**/LayoutPopover.real-element.test.tsx:119;
  graphty/src/workspace/toolbar/**tests**/tasks.real-element.test.tsx (Recommended);
  graphty/src/workspace/analyze/**tests**/RunAll.real-element.test.tsx (batch + Cancel);
  graphty/src/workspace/analyze/**tests**/words.test.ts.

### SP-13 sampled-centrality (Sample size)

- What a user can do: run Bridges (betweenness), Bridge edges (edge betweenness) or Reach
  (closeness) on a sample of nodes instead of every node, trading exactness for speed.
- How to reach it: Analyze > Bridges / Bridge edges / Reach > Sample size (empty = "Every node").
- Availability: master.
- Code: graphty/src/workspace/analyze/words.ts:436-437, :498-500 ("closeness.k", "betweenness.k",
  "edge-betweenness.k"), :510.
- Limits/options: the result's "sampled instead of exact" caveat is not worded by the app (see
  near-misses).
- Tests: graphty/src/workspace/options/**tests**/OptionsForm.test.tsx; acceptance route
  graphty/acceptance/routes.mjs:349-376 (t37a/t37b "sample-size-and-hub").

### SP-14 layout-shown-nodes-only

- What a user can do: lay out only the nodes the filters show (re-laid out when the filter
  changes), so a filtered view of a big graph is cheaper and tighter.
- How to reach it: toolbar Layout > a layout > "Shown nodes only" checkbox.
- Availability: master (default on, store.ts:815).
- Code: graphty/src/workspace/layout/LayoutForm.tsx:346-365; graphty/src/workspace/frame/ElementHost.tsx:118
  (`layout.visibleOnly`); graphty/src/workspace/state/store.ts:409, :815.
- Tests: graphty/src/workspace/layout/**tests**/ShownOnly.real-element.test.tsx.

### SP-15 label-declutter

- What a user can do: hide labels that would overlap, and move labels off nodes and edges, which
  keeps dense graphs readable.
- How to reach it: click empty canvas (Graph settings in the right panel) > Labels > "Hide
  overlapping labels" / "Move labels off nodes and edges".
- Availability: master (off by default: every label drawn, owner 2026-11-11).
- Code: graphty/src/workspace/inspector/GraphSettings.tsx:187-210; graphty/src/workspace/frame/ElementHost.tsx:114.
- Tests: graphty/src/workspace/inspector/**tests**/GraphSettings.real-element.test.tsx;
  graphty/src/workspace/style/StylePanel.stories.tsx.

### SP-16 windowed-table

- What a user can do: scroll a nodes or edges table of any size; rows are read from the element a
  window at a time (200 rows plus 50 either side), and a long sort shows progress and a Cancel after
  300 ms.
- How to reach it: table dock (Nodes / Edges tabs below the canvas).
- Availability: master.
- Code: graphty/src/workspace/table/RecordTable.tsx:30-34 (`WINDOW_PAD`, `SORT_NOTICE_MS`), :161,
  :199, :290, :372-374.
- Tests: graphty/src/workspace/table/**tests**/TableDock.real-element.test.tsx,
  TableDockConfig.real-element.test.tsx.

### SP-17 network-load-limit

- What a user can do: cap how many nodes a server load brings (Limit) and how many each
  double-click expansion fetches (Expand limit); a load that hits the cap says "2,794 nodes: over
  Limit" / "capped".
- How to reach it: Sources "+" > Network data... > form rows Limit, Expand on double-click > Expand
  limit; source row > Edit...
- Availability: master.
- Code: graphty/src/workspace/server/commands.ts:71-72, :136, :215-216, :381;
  graphty/src/workspace/server/ServerForm.tsx:120-126, :590-597; graphty/src/workspace/server/words.ts:47, :57-71.
- Limits/options: 0 = no cap; `onLimit: "stop"`.
- Tests: graphty/src/workspace/server/**tests**/ServerForm.real-element.test.tsx,
  ServerFormPaths.real-element.test.tsx, ServerReopen.real-element.test.tsx;
  graphty/src/workspace/start/**tests**/NetworkStart.real-element.test.tsx:329, :364.

### SP-18 selection-run-budgets

- What a user can do: in the selection workspace, steps that compute under 50 ms follow hover and
  edits live; steps over 1 s wait for Run; slow repaints say "Drawing" at once.
- How to reach it: Style panel > a layer > Which nodes... (selection workspace).
- Availability: master.
- Code: graphty/src/workspace/Workspace.tsx:145-151 (`liveMs: 50`, `askAboveMs: 1000`).
- Tests: graphty/src/workspace/selection/**tests**/LargeGraph.drawing.real-element.test.tsx (50,000
  generated nodes), LargeGraph.checklist.real-element.test.tsx, LargeGraph.checklist-order...,
  LargeGraph.closing..., LargeGraph.pickers..., LargeGraph.value-pickers... (the `large-graph` vitest
  project, graphty/vitest.config.ts:29, :351).

### SP-19 storage-too-large-messages

- What a user can do: told when a graph is too large to keep in the browser ("This graph is too
  large to keep in the browser. Save a copy to a file to keep it.") or when browser storage is full
  on Save.
- How to reach it: automatic (autosave), or Save (Ctrl/Cmd+S).
- Availability: master.
- Code: graphty/src/workspace/autosave/words.ts:41-42; graphty/src/workspace/project/actions.ts:327-333.
- Tests: graphty/src/workspace/autosave/**tests**/words.test.ts;
  graphty/src/workspace/project/**tests**/RecentAndSaveProblems.real-element.test.tsx.

### SP-20 export-size-refusals

- What a user can do: an image size the browser cannot make is refused before capture ("this
  browser cannot make an image this size"); a data export too large for a format says "The graph is
  too large for this format."
- How to reach it: File > Export... (Ctrl/Cmd+E) > Image > Size; > Data > Format.
- Availability: master.
- Code: graphty/src/workspace/export/choices.ts:258-283, :325-336; graphty/src/workspace/export/outputHooks.ts:63, :148.
- Tests: graphty/src/workspace/export/**tests**/choices.test.ts; DataOutput.real-element.test.tsx:251.

### SP-21 data-page-error-limit

- What a user can do: set how many bad rows a file may have before it is refused (default 100).
- How to reach it: Add data... / New from data... (Data page) > File settings > Error limit.
- Availability: master.
- Code: graphty/src/workspace/data-page/DataPage.tsx:1055-1075.
- Tests: graphty/src/workspace/data-page/**tests**/DataPage.real-element.test.tsx (page).

### SP-22 collapse-groups (aggregation)

- What a user can do: collapse a community, component or a column value's nodes into one node whose
  edges sum the members' edges, and expand it again (undoable, saved with the project).
- How to reach it: only by asking the AI assistant ("collapse group 3 of the communities"); no
  button, menu or command.
- Availability: assistant-only (graphty-element `session.groups` is experimental/beta).
- Code: graphty-element/src/session/groups.ts:1-100; graphty-element/src/catalog/assistant.ts:242-262
  (`collapse_group`, `expand_group`, `collapsed_groups`); graphty-element/src/ai/tools/families/columns.ts;
  graphty/src/workspace/frame/historyWords.ts:204-205 (undo history names it).
- Tests: none in graphty.

### SP-23 basemap-detail-by-extent

- What a user can do: on the Map layout, data spanning 20 degrees or less is drawn over an
  OpenStreetMap street map; wider data on a globe over a satellite picture; the user can change it in
  the Map form.
- How to reach it: automatic on Layout > Map.
- Availability: master.
- Code: graphty/src/workspace/canvas/CanvasOverlays.tsx:190-237 (`DETAILED_MAP_SPAN = 20`).
- Tests: graphty/src/workspace/layout/**tests**/LocationMap.real-element.test.tsx.

### SP-24 category-style-cap

- What a user can do: a column with too many distinct values is refused as a color/shape category
  with "More than N different values".
- How to reach it: Style panel > a property > By data > a column.
- Availability: master.
- Code: graphty/src/workspace/style/words.ts:1019-1027 (E_CAP_EXCEEDED).
- Tests: graphty/src/workspace/style/**tests**/ValuePicker.real-element.test.tsx.

### SP-25 app-download-size-budget

- What a user experiences: the landing page is held to a gzip size budget (1,352,676 bytes, 18
  files), all JavaScript to 9,510,088 bytes gzip, other files to 26,160,375 bytes, each plus 10%
  headroom; landing-page load time is measured over 15 cold runs.
- How to reach it: n/a (first visit speed).
- Availability: master.
- Code: graphty/size-budgets.json; graphty/scripts/check-size.mjs; graphty/bench/load-time.bench.test.ts;
  benchmarks/load-time-accepted.json and benchmarks/interaction-latency-accepted.json (both empty
  arrays); benchmarks/compare/INTERACTION-LATENCY.md (goal: every input visible within 300 ms,
  preferably 150 ms).
- Tests: graphty/bench/load-time.bench.test.ts (Playwright, records only).

---

## Part B -- Catalogs (full lists with ids)

### CAT-01 import-formats

- What a user can do: open any of these files; the type is detected from extension and content.
- How to reach it: Open project or file... (Ctrl/Cmd+O), Sources "+" > File..., drop on the start
  page or Data page, Paste (Ctrl/Cmd+V), Data page > Address (URL); a Graphty project file opens in
  place of the project.
- Availability: master (styles read from files: flag:file-styles).
- Code: graphty-element/src/catalog/formats.ts:605-791 (`SHIPPED_FORMATS`); graph-io/src/common/input.ts
  (gzip input, e.g. `cytoscape.xgmml.gz`).
- List (id -- name -- extensions -- file styles read):
    - json -- JSON -- .json -- yes; dialects read and written: node-link (NetworkX), cytoscape
      (Cytoscape.js), jgf (JSON Graph Format), graphology, vis (vis.js), d3, obographs (OBO Graphs)
    - csv -- CSV -- .csv .tsv .tab .edges .edgelist -- no (Gephi and Neo4j admin-import CSV recognised)
    - graphml -- GraphML -- .graphml .xml -- yes (yEd, yEd Live)
    - gexf -- GEXF -- .gexf .xml -- yes
    - gml -- GML -- .gml -- yes
    - dot -- DOT -- .dot .gv -- yes
    - pajek -- Pajek NET -- .net .paj -- yes
    - xgmml -- XGMML -- .xgmml .xml -- yes
    - cx2 -- CX2 -- .cx2 -- yes
    - cx -- CX -- .cx -- yes
    - cys -- Cytoscape Session -- .cys -- yes
    - obo -- OBO -- .obo -- no
    - sif -- Simple Interaction Format -- .sif -- no
    - xlsx -- Excel Workbook -- .xlsx .xlsm -- no
    - graphty -- Graphty JSON project (opened with Open, not as data)
- Limits/options: per-format reader options on the Data page (File settings > Format override,
  Separator, Error limit; data-page/words.ts:374-386). Ceilings per SP-01.
- Tests: graphty/src/workspace/start/**tests**/ProgramSamples.real-element.test.tsx (opens one
  file per program: GraphML, CYS, XGMML.gz, CX, CX2, Cytoscape.js JSON, GEXF, DOT, GML, Pajek, Neo4j
  CSV, OBO, SIF, CSV, d3 JSON); graphty/src/components/**tests**/import-styles.real-element.test.tsx;
  graphty/src/workspace/project/**tests**/OpenFiles.real-element.test.tsx;
  graphty/src/workspace/start/**tests**/open-doors.real-element.test.tsx (TSV). No real-element
  test opens an .xlsx file.

### CAT-02 export-data-formats

- What a user can do: write the graph (all, shown, selection, a kept set, or one source) in any
  writable format, choose columns, preview the first six lines, see what the format loses.
- How to reach it: File > Export... (Ctrl/Cmd+E) > What to export: Data > Format; a Sources row >
  Export...
- Availability: master (styles written into files: flag:file-styles).
- Code: graphty/src/workspace/export/choices.ts:128-160 (`formatRows`), :171-232; graphty/src/workspace/export/DataOutput.tsx:480;
  graphty/src/workspace/export/commands.ts:18-56.
- List of Format rows (row id -- name -- extension): graphty -- Graphty JSON -- .graphty.json (listed
  first); json/node-link, json/cytoscape, json/jgf, json/graphology, json/vis, json/d3,
  json/obographs -- the seven JSON shapes -- .json; csv/csv -- CSV; csv/gephi -- Gephi CSV;
  csv/neo4j -- Neo4j CSV -- .csv; graphml; gexf; gml; dot; pajek; xgmml; cx2; cx; cys. Not writable:
  obo, sif, xlsx.
- Limits/options: app defaults styles on, ids a format cannot hold rewritten (`sanitizeIds:
"mangle"`), groups written as size rank (choices.ts:212).
- Tests: graphty/src/workspace/export/**tests**/DataOutput.real-element.test.tsx,
  ExportDialog.real-element.test.tsx, export-doors.real-element.test.tsx,
  style-loss-warning.real-element.test.tsx, choices.test.ts.

### CAT-03 export-other-outputs

- What a user can do: Export... lists Data, Image, Report, Styles, Recipe, Project. Image: preset To
  share / For print / Thumbnail / For documentation / Custom; Size 1x, 2x, 4x, 400x300; Format PNG,
  JPEG, WebP; Background Canvas color / Transparent; Legend and Corner; a camera view. Video (a
  tour's or a camera's own Export): .webm, Motion Tour / Still, Length 3/5/10 s, Frame rate 30/60 fps.
  Report issues as JSON or CSV.
- How to reach it: File > Export... > What to export; camera menu > Export image...; a tour > Export.
- Availability: master.
- Code: graphty/src/workspace/export/ExportDialog.tsx:26-34; outputParts.tsx:36-120; outputHooks.ts:63;
  TourVideoOutput.tsx:231-335; ReportOutput.tsx:193; DocumentOutput.tsx:51-64.
- Tests: graphty/src/workspace/export/**tests**/ExportDialog.real-element.test.tsx,
  TourVideoOutput.real-element.test.tsx.

### CAT-04 layouts

- What a user can do: pick any layout below, set its options, Apply (undoable), Re-run layout,
  Reshuffle layout seed; the app seeds every layout with 1 so a file draws the same each time.
- How to reach it: toolbar Layout (sections Force-directed, Shapes, Hierarchy, Other) > a row > form > Apply;
  commands Re-run layout, Reshuffle layout seed (command palette).
- Availability: master (Graphviz engines need the optional Graphviz package, loaded by the element).
- Code: graphty-element/src/catalog/layouts.ts:663-887 (`LAYOUT_CATALOG`), :563-621 (Graphviz);
  graphty/src/workspace/layout/methods.ts:27-43 (app names), :287-292 (sections), :359-369 (engine rows);
  graphty/src/workspace/layout/commands.ts:12-35.
- List (catalog id -- app name -- default engine -- extra engine rows):
    - force -- Force -- ngraph (GPU-accelerated when on) -- d3, forceatlas2, spring, kamada-kawai,
      spring-electrical, arf
    - circular -- Circle; radial -- Rings around a node; grid -- Grid; shell -- Rings by group;
      spiral -- Spiral; spectral -- Spectral (size rating 2,000); planar -- No crossings (2,000);
      random -- Random; hierarchical -- Tree (bfs); bipartite -- Two columns; layers -- Columns by
      group (multipartite); fixed -- Keep positions; location-map -- Map; geographic -- Coordinates
    - Graphviz (2D only, WebAssembly in a worker): graphviz-dot -- Layered (500); graphviz-neato --
      Stress (2,000); graphviz-fdp -- Spring embedder (500); graphviz-sfdp -- Multilevel spring
      (10,000); graphviz-circo -- Circles (500); graphviz-twopi -- Rings (10,000); graphviz-osage --
      Clusters (10,000); graphviz-patchwork -- Treemap (10,000)
    - 23 catalog layouts; 29 list rows with force's six extra engines.
- Limits/options: `sizeRating` = largest graph the default engine is recommended for ("any" for the
  rest); "slow" and "Recommended" per SP-12; Shown nodes only per SP-14.
- Tests: graphty/src/workspace/layout/**tests**/LayoutPopover.real-element.test.tsx,
  LayoutSeed.real-element.test.tsx, Transition.real-element.test.tsx, LocationMap.real-element.test.tsx,
  ShownOnly.real-element.test.tsx, sections.test.ts, descriptions.test.ts. No real-element test
  applies a Graphviz layout.

### CAT-05 algorithms

- What a user can do: run any algorithm below; results become columns, style layers and inspector
  values.
- How to reach it: toolbar Analyze (Shift+A) > headings Rank nodes and edges / Find groups / Find
  paths and edge sets / Measure the graph; Path between... (P); Simulate removing.
- Availability: master; distance-measures pr:10531.
- Code: graphty-element/src/catalog/algorithms.ts (descriptors); graphty/src/workspace/analyze/words.ts:30-33
  (headings by result shape), :367-375; graphty/src/workspace/analyze/AnalyzePopover.tsx:121;
  graphty/src/workspace/analyze/commands.ts:75-115.
- List (key -- default name -- cost class -- shape):
    - Centrality: degree -- Connections -- instant; betweenness -- Bridges -- heavy; edge-betweenness
      -- Bridge edges -- heavy (edge); closeness -- Reach -- heavy; pagerank -- Influence -- iterative;
      eigenvector -- Influence by association -- iterative; katz -- Influence at a distance --
      iterative; hits -- Hubs and authorities -- iterative
    - Community: louvain -- Communities -- iterative; leiden -- Communities, refined -- iterative;
      label-propagation -- Communities, fast -- iterative; girvan-newman -- Communities by cutting
      bridges -- heavy; markov-clustering -- Clusters by flow -- heavy; spectral-clustering --
      Clusters by shape -- iterative; hierarchical-clustering -- Clusters by merging -- cubic;
      components -- Separate pieces -- instant
    - Path: shortest-path -- Shortest route; astar -- Route by estimate; all-paths -- Every route;
      all-pairs-distance -- How far from everything else (cubic); bfs -- Steps away; dfs --
      Exploration order
    - Structure / flow / prediction: kruskal -- Cheapest connecting network; prim -- Cheapest network
      from one node; bipartite-matching -- Best pairing (heavy); max-flow -- Most that can flow
      (heavy); min-cut -- Weakest link (heavy); k-core -- Core depth; clustering-coefficient -- How
      tightly knit (heavy); link-prediction -- Likely new links (heavy); removal-impact -- What breaks
      if removed; articulation-points -- Cut points; bridges -- Cut edges
    - pr:10531: distance-measures -- Graph distances (eccentricity, diameter, radius, average path
      length) -- heavy
    - 33 on master, 34 with pr:10531.
- Limits/options: cost gate per SP-12; sample size per SP-13; "Measure the graph" heading draws only
  when a fact/temporal-shaped algorithm exists.
- Tests: covered in detail by tmp/app-coverage/inventory/analyze-algorithms.md; here:
  graphty/src/workspace/analyze/**tests**/RunAll.real-element.test.tsx, PathForm.real-element.test.tsx,
  GroupsAsLayers.real-element.test.tsx.

### CAT-06 sample-datasets

- What a user can do: open a sample as a new project, or add it to the open one ("into this project
  or as a separate graph"); search and filter the library by field.
- How to reach it: start page > Sample library (search "Search N samples...", field chips); Sources
  "+" > Samples... (dialog "Samples", Search, Group chips).
- Availability: master.
- Code: graphty/src/data/sampleManifest.ts:57-136 (START_SAMPLES), :139-296 (PROGRAM_SAMPLES);
  graphty/src/workspace/start/sampleLibrary.ts:23-53 (fields), :160-215 (`buildTiles`), :255-309
  (program and network tiles); graphty/src/workspace/start/network-samples.json;
  graphty/src/workspace/start/open.ts:222-227 (OWN_COPIES); graphty/src/workspace/start/SamplesDialog.tsx:251-266;
  graphty/src/workspace/start/StartScreen.tsx:279-398; graph-samples/src/datasets/catalog.ts, hosted.ts.
- List:
    - App samples (8, served with the app): les-miserables (77 nodes), karate (34), college-football
      (115), florentine (15), campus-contacts (615 / 8,142, timed), graph-research (549 / 2,084,
      timed), marvel-films (210 / 582, timed), paper-citations (159 / 453, timed).
    - graph-samples datasets shown (downloaded from graphty.app on demand): davis-southern-women
      (32 / 89), political-books (105 / 441), dolphins (62 / 159), contiguous-usa (49 / 107),
      knuth-miles (128 / 8,128), celegans-neural (297 / 2,345), political-blogs (1,490 / 19,022),
      openflights (3,214 / 36,906), venice-transit (1,874 / 2,702), yeast-perturbation (331 / 361),
      stelzl-interactome (1,691 / 3,128), wikipathways-senescence-autophagy (161 / 118),
      go-slim-generic (140 / 62), go-basic (48,340 / 71,496, Large), disease-ontology (14,854 /
      17,479, Large), bioplex3-hct116 (10,251 / 75,346, Large). karate, les-miserables, football,
      florentine-families are replaced by the app's own copies. Hidden (past the ceiling): road-ny,
      ogbn-arxiv, com-dblp.
    - Files from other programs (16): program-yed, program-yed-live, program-cytoscape (.cys),
      program-cytoscape-xgmml (.xgmml.gz), program-ndex-cx, program-ndex-cx2, program-cytoscape-js,
      program-gephi (.gexf), program-graphviz (.gv), program-ogdf (.gml), program-pajek (.net),
      program-neo4j (.csv), program-obo-foundry (.obo), program-cytoscape-sif, program-cytoscape-table
      (.csv, 453 / 499), program-d3 (.json).
    - Network samples (4, read live from public servers): network-ndex (ndex-wp5483), network-neo4j
      (neo4j-movies), network-sparql (uniprot-tp53), network-rest (deps-dev-webpack).
    - Library fields: Social, Sports, Science, Culture, Politics, Animals, Places, Biology, Ontology,
      Other, Generated, Other programs, Network.
- Tests: graphty/src/workspace/start/**tests**/StartPageFrame.real-element.test.tsx:262, :292, :310;
  CatalogSamples.real-element.test.tsx; ProgramSamples.real-element.test.tsx;
  NetworkStart.real-element.test.tsx:383-541; SamplesDialog.test.tsx; StartScreen.real-element.test.tsx;
  graphty/src/workspace/data-place/**tests**/DataPlace.real-element.test.tsx.

### CAT-07 graph-generators

- What a user can do: build a synthetic graph from any of 59 generators, with its parameters
  (numbers, yes/no, choices; random ones take a Seed), as a new project or into this one.
- How to reach it: start page > Generate a graph section; Sources "+" > Generator...; a generator
  tile > dialog > Generate.
- Availability: master.
- Code: graph-samples/src/generators/catalog.ts:128-end (`GENERATOR_CATALOG`);
  graphty/src/workspace/start/LibraryDialogs.tsx:82-230 (`GeneratorDialog`, NumberInput min/max);
  graphty/src/workspace/start/sampleLibrary.ts:200-214; graphty/src/workspace/start/commands.ts:62-70.
- List (name): ak, balanced-tree, barabasi-albert, barbell, bianconi-barabasi,
  bipartite-configuration-model, caveman, chung-lu, circular-ladder, complete, complete-bipartite,
  complete-multipartite, configuration-model, connected-caveman, cycle, degree-corrected-sbm,
  directed-configuration-model, duplication-divergence, empty, erdos-renyi, erdos-renyi-gnm,
  forest-fire, genrmf, grid, grid-3d, grid-flow-network, hexagonal-lattice, hyperbolic, hypercube,
  knn, kronecker, ladder, layered-flow-network, lfr, lollipop, mobius-ladder, named, newman-watts,
  path, petersen, planted-partition, price, random-apollonian, random-bipartite, random-dag,
  random-geometric, random-order-dag, random-recursive-tree, random-regular, random-tree,
  ring-of-cliques, rmat, star, stochastic-block-model, triangular-lattice, watts-strogatz, waxman,
  wheel, wilson-maze.
- Limits/options: defaults make "a readable graph of at most a few hundred nodes"; node counts have
  a minimum but no maximum, so a huge request is only stopped by the load ceiling (SP-01).
- Tests: StartPageFrame.real-element.test.tsx:347 ("lists every generator, and generates a small
  graph"); CatalogSamples.real-element.test.tsx:64; LargeGraph.*.real-element.test.tsx (50,000
  generated nodes); SelectionSearchAndChecklist.real-element.test.tsx.

---

## Near-misses

Things a user might expect here that the app does not offer:

- Cancel a load in progress: the loading card has no Cancel (element cannot report it, #296).
- A "too large" card on the canvas naming the file: the refusal arrives only as a notice; the canvas
  can show "No nodes to draw" while a file is fetched (#902, CanvasOverlays.tsx:357-360).
- Loading part of a too-large file (sample N nodes, first N rows, a neighborhood): the refusal
  says "Load a subset of the graph" but only network loads have a Limit.
- Opening road-ny / ogbn-arxiv / com-dblp: hidden even with the cosmograph flag on, although road-ny
  (264k nodes / 734k edges) fits the flag's 1M/1M ceilings; sampleLibrary.ts calls
  `fitsInBrowser(dataset)` with DEFAULT_LIMITS rather than the element's effective limits.
- An in-app switch for the faster batched rendering or for the ceilings (only `?features=`).
- Aggregation in the UI: no button or menu to collapse a community/component into one node
  (assistant only, SP-22); no semantic zoom; no edge bundling (design/rendering/edge-bundling.md:
  "not implemented"); no automatic clustering of a huge graph into an overview.
- Being told a result is approximate: sampled or capped runs carry caveats
  (`sampled.instead-of-exact`, `sampled.exact-past-cap`, `all-paths.capped`, ...;
  graphty-element/src/session/runs/caveatFacts.ts:153-232) that the app never words.
- When a run is refused for size, offers of a scope that would fit (largest component, a kept set):
  the element computes them (estimate.ts:1329-1346); the app says only "it passed its size limit".
- A notice when a selection is cut at 5,000 elements (`truncated`, SelectionApi.ts:29, :57).
- Frame-rate or memory readout; a performance or "draft quality" mode.
- SVG or PDF image export; MP4 or GIF video (WebM only).
- Export to OBO, SIF or Excel (import only).
- Graphviz layouts in 3D (2D only).
- Documentation of size limits for users: graphty/docs holds only decisions; no help page states the
  100k-node / 1M-edge ceiling.

Things graphty-element can do that the app does not expose (element-only):

- `limits` on the default objects path (`renderCeiling`, `edgesDrawn`, `objectRows`, `objectEdges`)
  and `fullDetailTriangleBudget` (limits.ts:197-212).
- `node.meshDetail` as its own control on master (pr:7325 adds it).
- One-atlas glyph labels for large graphs: `layoutBehavior.labels.labelText: "glyphs"`
  (graphty-element/src/meshes/GlyphLabels.ts; benchmarks/compare/PERF-MATRIX.md).
- `session.groups.collapse/expand/list` as UI (assistant only).
- `session.calibrate()` (measures this machine's throughput for estimates) and
  `capabilities.limits` / `graphMemoryBudgetBytes` (limits.ts:9-11, :102-122): never read or shown.
- Cost gate decisions with fitting scopes and approximate-method details (estimate.ts:1348-1385).
- Selection cap setting (`selectionCap`, default 5,000).

## Feature count

Part A scale/performance: 25 (SP-01 .. SP-25). Part B catalogs: 7 (CAT-01 .. CAT-07) holding 14
import formats (+7 JSON dialects), 21 data export rows, 23 layouts (29 list rows), 33 algorithms
(34 with pr:10531), 28 file/network samples + 16 shown catalog datasets, 59 generators.
Total features: 32 (master 28, flag:cosmograph 2, assistant-only 1, pr:7325 adds 1 control within
SP-04, pr:10531 adds 1 algorithm within CAT-05).
