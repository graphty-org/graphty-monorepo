# Inventory: Analyze and algorithms (graphty app)

Scope: the Analyze popover, the toolbar and Quick actions doors into it, the Path form, algorithm
settings, how a result is shown (style layers, key entries, announcements, inspector values, table
columns, Data place results), and which algorithms a user of the app can actually reach.

Paths are relative to the worktree root
(/home/apowers/Projects/graphty-monorepo/.worktrees/research-app-feature-coverage-map).
`A/` = graphty/src/workspace/analyze/, `W/` = graphty/src/workspace/.
"Browser tests" are vitest browser tests in the `real-element` project (real graphty-element,
Playwright-driven clicks and keys) unless noted; `acceptance/` is the app's dry-run UAT script.

None of the four experiments (cosmograph, file-styles, source-steps, source-references) touches
this area. Of the open pull requests, only PR 10531 (distance statistics) adds an algorithm here;
PR 1677 changes how algorithms read weights inside graphty-element (one weight rule) but changes
no Analyze UI.

---

## 1. Algorithm catalog reachable from the app

Every algorithm comes from graphty-element's catalog (`session.catalog.algorithms()`,
graphty-element/src/catalog/algorithms.ts lines 413-1280, keys in graphty-element/src/catalog/types.ts
184-218). The app supplies only the name, a one-line "what it answers" tooltip, search aliases and
option labels (A/words.ts 53-230, 444-501). All 33 built-in keys are listed in Analyze and in Quick
actions; one more arrives with PR 10531. A third-party registered algorithm would also be listed,
under its technical name.

Headings (A/words.ts 29-34) group by the element's result shape:

- "Rank nodes and edges" = node-metric, edge-metric
- "Find groups" = community, layered-grouping, category-table
- "Find paths and edge sets" = path, node-set, edge-set, pair-list
- "Measure the graph" = fact, temporal -- no built-in algorithm has these shapes, so this heading
  is never drawn today.

"Needs" = what must be true before the entry is enabled (A/run.ts 255-274): nodes selected for its
node options, something selected for set options, else the element's refusal (needs a directed /
undirected / weighted / connected graph, needs a graphics card).

| Key                          | Name on screen            | Heading            | Needs                                   | Key settings (label)                                     | Advanced settings                                                             |
| ---------------------------- | ------------------------- | ------------------ | --------------------------------------- | -------------------------------------------------------- | ----------------------------------------------------------------------------- |
| degree                       | Degree                    | Rank               | -                                       | direction                                                | -                                                                             |
| betweenness                  | Betweenness               | Rank               | -                                       | Weight line                                              | Sample size (k; empty = Every node)                                           |
| edge-betweenness             | Edge betweenness          | Rank               | -                                       | Weight line                                              | Sample size                                                                   |
| closeness                    | Closeness                 | Rank               | -                                       | (weight hidden: notYetDrawn.ts)                          | Sample size                                                                   |
| pagerank                     | PageRank                  | Rank               | -                                       | Damping factor, Weight line ("directed" hidden)          | Max iterations, Tolerance, useDelta                                           |
| eigenvector                  | Eigenvector               | Rank               | -                                       | Weight line                                              | Max iterations, Tolerance, Normalized, mode, endpoints                        |
| katz                         | Katz                      | Rank               | -                                       | Attenuation (alpha)                                      | beta, Max iterations, Tolerance, Normalized, mode, endpoints                  |
| hits                         | HITS                      | Rank               | -                                       | (weight hidden)                                          | Max iterations, Tolerance, Normalized, mode, endpoints                        |
| all-pairs-distance           | All-pairs distance        | Rank               | -                                       | -                                                        | -                                                                             |
| dfs                          | Depth-first order         | Rank               | exactly 1 node selected (Start)         | -                                                        | Target, recursive, preOrder                                                   |
| max-flow                     | Most flow                 | Rank (edge-metric) | exactly 2 nodes selected (Source, Sink) | -                                                        | -                                                                             |
| k-core                       | Core number               | Rank               | -                                       | -                                                        | -                                                                             |
| clustering-coefficient       | Clustering coefficient    | Rank               | -                                       | -                                                        | -                                                                             |
| distance-measures (pr:10531) | Graph distances           | Rank               | -                                       | -                                                        | -                                                                             |
| louvain                      | Louvain                   | Groups             | -                                       | Resolution                                               | Max iterations, Tolerance, useOptimized                                       |
| leiden                       | Leiden                    | Groups             | -                                       | Resolution                                               | Random seed, Max iterations, threshold                                        |
| label-propagation            | Label propagation         | Groups             | -                                       | Most rounds                                              | Random seed                                                                   |
| girvan-newman                | Girvan-Newman             | Groups             | -                                       | Most groups                                              | minCommunitySize, Max iterations                                              |
| markov-clustering            | Markov clustering         | Groups             | -                                       | Sharpness (inflation)                                    | expansion, Max iterations, selfLoops                                          |
| spectral-clustering          | Spectral clustering       | Groups             | -                                       | Groups (count)                                           | laplacian, Max iterations, Random seed                                        |
| hierarchical-clustering      | Hierarchical clustering   | Groups             | -                                       | Groups (count)                                           | linkage                                                                       |
| components                   | Connected components      | Groups             | -                                       | Connected: Either direction / Both directions            | -                                                                             |
| bfs                          | Steps away                | Groups (layered)   | exactly 1 node selected (Start)         | -                                                        | Target, maxDepth                                                              |
| shortest-path                | Shortest path             | Paths              | none (Path form picks ends)             | From, To, Follow (directed only), Weight line            | Method (Dijkstra / Bellman-Ford, empty = Chosen automatically), bidirectional |
| astar                        | Guided route              | Paths              | exactly 2 nodes selected                | Steer by: Nothing (always shortest) / Distance on screen | -                                                                             |
| all-paths                    | Every route               | Paths              | exactly 2 nodes selected                | maxLength                                                | maxPaths, direction                                                           |
| kruskal                      | Minimum spanning tree     | Paths              | undirected graph                        | -                                                        | -                                                                             |
| prim                         | Spanning tree from a node | Paths              | 1 node selected, undirected             | -                                                        | -                                                                             |
| bipartite-matching           | Bipartite matching        | Paths              | undirected graph                        | -                                                        | -                                                                             |
| min-cut                      | Weakest cut               | Paths              | exactly 2 nodes selected                | Weakest cut anywhere in the graph                        | useKarger, kargerIterations                                                   |
| link-prediction              | Link prediction           | Paths (pair-list)  | -                                       | Score: Adamic-Adar / Common neighbors; Pairs (topK)      | -                                                                             |
| removal-impact               | Removal impact            | Paths (node-set)   | a node or edge selected                 | (selection read as the set)                              | -                                                                             |
| articulation-points          | Articulation points       | Paths              | -                                       | -                                                        | -                                                                             |
| bridges                      | Bridges                   | Paths              | -                                       | -                                                        | -                                                                             |

Option names without an app label show the element's plainName (A/words.ts 551-562). Options
graphty-element also accepts but the app never draws: closeness.weight, hits.weight,
pagerank.directed (W/options/notYetDrawn.ts), shortest-path invertStrength and timeOrder
(A/PathForm.tsx 287-288), and any option whose type is not one the form draws (W/options/splitOptions.ts 4-15).

---

## 2. Features

### an-open -- Open Analyze

- What: open the Analyze popover, a searchable list of every analysis.
- How: toolbar "Analyze" button (canvas toolbar, bottom center, first button); key Shift+A;
  Quick actions (Mod+K) > "Analyze"; Graph place style tree "+" menu > "Analyze..."; Data place >
  Calculated tab when empty > "Analyze" button; the inspector header of a run row. Pressing the
  toolbar button again, Esc, or a click outside closes it.
- Availability: master.
- Evidence: A/commands.ts 75-84 (id analyze.open, keys Shift+A, disabled "Nothing is drawn");
  W/toolbar/WorkspaceToolbar.tsx 468-541 (Popover opened for dialog analyze or path);
  W/graph-place/StyleTree.tsx 621-640; W/data-place/Runs.tsx 312-334; W/inspector/Inspector.tsx 629-640, 809-823;
  W/toolbar/disabledReasons.ts (nothingDrawn).
- Limits: disabled with "Nothing is drawn" until a graph has nodes. One toolbar popover open at a time.
- Tests: W/toolbar/**tests**/tasks.real-element.test.tsx ("T7: Analyze > PageRank runs..."),
  W/data-place/**tests**/DataPlaceTabs.real-element.test.tsx ("an empty Calculated tab offers Analyze with its key"),
  W/frame/**tests**/KeysLeaveNothingOpen.real-element.test.tsx, W/frame/**tests**/TabAndF6Order.real-element.test.tsx,
  W/toolbar/**tests**/MenuSections.real-element.test.tsx; acceptance/routes.mjs 185-195 (analyze helper).

### an-list -- Browse the catalog by question

- What: see every analysis under four headings by what it adds (rank, groups, paths/edge sets,
  measure); each row has a type icon and a tooltip saying the question it answers.
- How: open Analyze; hover a row (500 ms) for its tooltip.
- Availability: master (Graph distances row: pr:10531).
- Evidence: A/AnalyzePopover.tsx 221-226, 299-340, 403-431; A/words.ts 29-34, 53-230, 305-307.
- Limits: the "Measure the graph" heading never shows with the built-in catalog. A heading with no
  entries is not drawn.
- Tests: W/toolbar/**tests**/tasks.real-element.test.tsx; W/**tests**/ScreenReaderNames.real-element.test.tsx.

### an-filter -- Filter analyses by plain words

- What: type to narrow the list; matches the name, the answer line, the heading, everyday aliases
  ("brokers" finds Betweenness, "communities" finds Louvain), the key and the technical name.
  Name matches rank first. Shows `No analysis matches "<text>"`.
- How: Analyze > "Filter analyses" box (focused on open).
- Availability: master.
- Evidence: A/AnalyzePopover.tsx 379-395, 427-431; A/words.ts 338-392.
- Limits: substring matching only; no fuzzy match. Run all is hidden while filtering.
- Tests: W/toolbar/**tests**/tasks.real-element.test.tsx ("Analyze picks and runs from the keyboard alone");
  W/analyze/**tests**/GroupsAsLayers.real-element.test.tsx; W/data-place/**tests**/FailedRun.real-element.test.tsx;
  A/**tests**/words.test.ts (unit, not browser).

### an-keyboard -- Keyboard-only picking

- What: run an analysis without a mouse: type, Arrow Up/Down to move, Enter (or Tab with text
  typed) to choose, focus lands on Run so Enter runs it; Esc steps back from a chosen row, a second
  Esc closes and returns focus to the opener.
- How: inside the Analyze popover.
- Availability: master.
- Evidence: A/AnalyzePopover.tsx 158-170, 247-295; RunBar focus 555-568.
- Tests: W/toolbar/**tests**/tasks.real-element.test.tsx ("Analyze picks and runs from the keyboard alone");
  A/**tests**/PathForm.real-element.test.tsx ("Enter on Shortest path in the Analyze list puts focus in From...").

### an-recent -- Recent analyses

- What: the three most recently run algorithms lead the list under "Recent".
- How: open Analyze with an empty filter after running something.
- Availability: master.
- Evidence: A/AnalyzePopover.tsx 52-53, 227-241, 403-413.
- Limits: fixed at 3; settings are not remembered by Recent (picking opens defaults).
- Tests: none found that asserts the Recent group.

### an-unavailable -- Why an analysis cannot run now

- What: an entry that cannot run is dimmed, cannot be chosen, and says why in its tooltip:
  "Select a node first", "Select 2 nodes first", "Select only 1 node; 3 are selected",
  "Select a node or edge first", "Needs a graph whose edges point one way", "...point both ways",
  "Needs edge weights", "Needs a connected graph; this one is in N pieces", "Needs a graphics card
  this browser does not offer", "Cannot run on this graph".
- How: hover or arrow onto a dimmed row in Analyze or Quick actions.
- Availability: master.
- Evidence: A/run.ts 255-274; A/words.ts 810-830; A/AnalyzePopover.tsx 301, 310-331.
- Limits: the reason is what the element's cost estimate refuses; nothing offers to fix it (for example
  no "select a node now" pick inside Analyze, except in the Path form).
- Tests: A/**tests**/RunAll.real-element.test.tsx (methods that cannot run are left out);
  W/toolbar/**tests**/PaletteAlgorithms.real-element.test.tsx.

### an-settings -- Set an algorithm's options before running

- What: choose a row, then its 24 px "Settings for <name>" button opens a settings panel to the
  right with the key options first and the rest under "Advanced". Controls: number/integer inputs
  with the element's min, max and step; choice selects with app labels; switches; text; column
  pickers; color.
- How: Analyze > click a row > settings icon at the row's end (only when it has settings).
- Availability: master.
- Evidence: A/AnalyzePopover.tsx 458-501; A/run.ts 120-125 (settingsOf: selection-read options never drawn);
  W/options/OptionsForm.tsx 380-470 (number field), 592-690 (by type), 711-771 (key then "Advanced");
  W/options/SettingsPopout.tsx; W/options/splitOptions.ts; W/options/notYetDrawn.ts.
- Limits: options are blank until changed (the element's default applies); no per-option reset beyond
  re-picking; no saved presets.
- Tests: A/**tests**/GroupsAsLayers.real-element.test.tsx ("runs with a setting changed, says what it made...");
  W/privacy/**tests**/useUsageEvents.analyze.real-element.test.tsx; W/options/**tests**/OptionsForm.test.tsx (component test).

### an-weight -- Choose which edge weight an analysis reads

- What: for a weighted algorithm, a Weight line lists the loaded weight first (with its meaning:
  closer / farther / capacity), None, then the other number edge columns, each saying how this run
  would read it; a weight whose meaning the algorithm cannot use shows as not read, with why.
- How: Analyze > row > Settings > Weight; Path form > Weight; inspector Made with > Weight row.
- Availability: master (PR 1677 changes the element's weight defaults underneath; no UI change).
- Evidence: W/options/OptionsForm.tsx 253-378 (WeightField); A/words.ts 564-680 (meaning words, weightRead).
- Limits: the meaning of a column is set elsewhere (Data); here the reader only picks the column.
- Tests: A/**tests**/PathForm.real-element.test.tsx ("the Weight box shows None before the run when a loaded weight with no meaning is not read...",
  "the Weight box reads a loaded distance as used", "a run that read a weight nobody gave a meaning says so in Made with").

### an-cost -- Time estimate and up-to-date check before running

- What: beside Run, a line says how long it will take ("Under a second", "About 4 seconds",
  "About 3 minutes", "Time cannot be estimated"), or why it cannot run, or "<name> is up to date with
  these settings." (Run then disabled).
- How: Analyze > choose a row; the line updates as settings change.
- Availability: master.
- Evidence: A/AnalyzePopover.tsx 510-530, 570-573; A/words.ts 399-426.
- Tests: W/toolbar/**tests**/tasks.real-element.test.tsx (T7 offers update after a run).

### an-run -- Run an analysis and paint its result

- What: the Run button runs the chosen analysis; the popover closes; a style layer named for the
  algorithm ("Closeness") is added and the screen reader hears "<name> added, running". The button's
  words follow what exists: "Run" (none yet), "Update <name> layer(s)" (layer showing),
  "Add <name> layer(s)" (its layer was deleted: put back from the stored result without
  recomputing, or a selection card's unpainted run gets painted).
- How: Analyze > row > Run <name> (or Enter).
- Availability: master.
- Evidence: A/AnalyzePopover.tsx 200-204, 433-442, 542-594; A/run.ts 52-100 (runPlan, planOptions), 157-186 (startAlgorithm, runStyle).
- Limits: runs over what is showing (current filters); no choice of scope (selection only, whole
  graph including hidden); no progress percentage (state bar says Running); no seed control except
  the algorithms that expose Random seed.
- Tests: W/toolbar/**tests**/tasks.real-element.test.tsx (T7, T8, "a run that made no layer (canceled) leaves Analyze offering Run",
  "a run whose folder of groups was deleted ... Add Louvain layers puts it back without a rerun",
  "a run's layer, its key entry and its values go by the algorithm's name");
  W/data-place/**tests**/ResultActions.real-element.test.tsx ("Update" wording).

### an-selection-inputs -- Analyses that read the selection

- What: start nodes, targets, sources and sinks come from the current selection: select 1 node for
  Steps away, Depth-first order, Spanning tree from a node; select 2 for Guided route, Every route,
  Most flow, Weakest cut (first selected = source); select nodes or edges for Removal impact.
- How: select on the canvas, then Analyze (or Quick actions) > the analysis.
- Availability: master.
- Evidence: A/run.ts 102-145 (nodeOptions, setOptions), 285-303 (paramsFor).
- Limits: the order of the two ends is the selection order, with no swap control in Analyze (Made
  with's node rows can change them after the run); a larger selection than needed is refused rather
  than trimmed.
- Tests: W/inspector/**tests**/SimulateRemoving.real-element.test.tsx; W/inspector/**tests**/RunValues.real-element.test.tsx
  (route values); none specifically for max-flow, min-cut, BFS, DFS or Prim.

### an-run-all -- Run every method under a heading

- What: the last row of each heading with two or more runnable methods is "Run all": every method as
  one batch, each its own result and layer; while running it becomes "Cancel all".
- How: Analyze (empty filter) > "Run all" at the end of a heading.
- Availability: master.
- Evidence: A/AnalyzePopover.tsx 206-226, 342-373; A/run.ts 188-247 (runs.batch).
- Limits: runs each with default settings; skips Shortest path and anything unavailable; hidden while filtering.
- Tests: A/**tests**/RunAll.real-element.test.tsx ("runs every ranking method as one batch", "cancel stops the whole batch").

### an-path -- Find a path between two nodes

- What: a "Shortest path" form with From and To boxes that search node names as you type (up to 8
  hits, arrows and Enter), a "Pick From/To on the canvas" toggle that takes the next node clicked
  (without changing the selection), Follow (Out / All) on a directed graph, Weight, and Method under
  advanced; "Find path" adds a route layer, selects the new row in the inspector, and says
  "Shortest path added: Ava to Lee, 2 hops" or "No path from Ava to Lee.". Errors: "Choose a node",
  "No node named X". Opens pre-filled from 1 or 2 selected nodes. What was typed survives a reload.
- How: key P; Quick actions "Path between..."; a node's menu (inspector header "..." or canvas
  right-click) "Path between..."; Analyze > Shortest path (with a Back button).
- Availability: master.
- Evidence: A/PathForm.tsx 16-485; A/commands.ts 110-134; A/AnalyzePopover.tsx 172-198; W/inspector/kindMenus.ts (node, several);
  A/words.ts 697-747 (pathWords, pathAnnouncement); W/state/store.ts (pathDraft).
- Limits: only Shortest path has this form; Guided route and Every route take their ends from the
  selection only. Follow "In" only via Made with advanced. Time-ordered and strength-inverted paths
  are not offered (#806). Hidden nodes are not offered as ends.
- Tests: A/**tests**/PathForm.real-element.test.tsx (16 cases: typing ends, Enter flow, hidden nodes,
  no path, directed Follow, prefill from selection, Tab/Esc, canvas pick, weight lines, P in a text field);
  W/state/**tests**/FormDrafts.reload.real-element.test.tsx ("reopens the Path popover on the From and To...");
  W/inspector/**tests**/InspectorTitleFocus.real-element.test.tsx.

### an-simulate-removing -- What breaks if this is removed

- What: run Removal impact on the selected nodes and/or edges without changing the graph; the result
  opens in the inspector; a leaf says "Removing this affects no other node" and adds no empty layer.
- How: node or edge menu (inspector header "..." or canvas right-click) > "Simulate removing";
  Quick actions "Simulate removing" (keywords: removal impact, what breaks, what if); Analyze > Removal impact.
- Availability: master.
- Evidence: A/commands.ts 85-109; W/inspector/kindMenus.ts; A/words.ts 765-783; W/canvas/runNotice.ts.
- Tests: W/inspector/**tests**/SimulateRemoving.real-element.test.tsx (3 cases); W/canvas/**tests**/CanvasMenu.test.tsx (component).

### an-quick-actions -- Run an algorithm from the command palette

- What: Quick actions lists one row per algorithm under its Analyze heading, found by name, alias,
  catalog keywords, or a question naming a keyword ("who is most connected"); unavailable rows show
  their reason. A row with nothing to set runs at once; one with settings opens Analyze on it.
- How: Mod+K (Ctrl+K / Cmd+K) or the toolbar "Quick actions" button > type > Enter.
- Availability: master.
- Evidence: A/commands.ts 21-64; W/toolbar/QuickActionsPalette.tsx (group order, matchesQuery, runRow); W/toolbar/commands.ts 383-386.
- Limits: listed only after a graph is drawn.
- Tests: W/toolbar/**tests**/PaletteAlgorithms.real-element.test.tsx (5 cases).

### an-groups-as-layers -- Groups become a folder of layers

- What: a grouping run (communities, components, clustering, Steps away) adds a folder named for the
  algorithm holding one layer per group, "Group 1" for the largest; re-runs number new groups past
  existing names; more than eight groups use a palette with a color each. The status says "Louvain
  finished: 6 groups, each a layer in the Louvain folder of Style layers". A recolored group keeps its
  members through a re-run.
- How: run any Find groups analysis; then Graph place style tree.
- Availability: master.
- Evidence: A/run.ts 24-38, 146-186; A/words.ts 794-803; W/style/row.ts (groupPalettes).
- Tests: A/**tests**/GroupsAsLayers.real-element.test.tsx; W/toolbar/**tests**/tasks.real-element.test.tsx (T8, deleted folder).

### an-result-paint -- How a result looks on the canvas and in the key

- What: a ranking paints an encoding layer named for the algorithm (size/color by score); a path,
  node set or edge set paints a highlight; link prediction marks pairs. The Legend key names the
  highlight "On the path", "In a pair" or "In the result". If a layer above hides it, a notice says
  "Hidden by your layer <name>" with "Show anyway".
- How: run an analysis; toolbar Legend (L) for the key.
- Availability: master.
- Evidence: A/words.ts 309-323; W/canvas/legendWords.ts 809-825; W/canvas/runNotice.ts (Show anyway).
- Limits: what is painted is graphty-element's suggested style; restyling is done in the Style panel.
- Tests: W/canvas/**tests**/CanvasOverlays.real-element.test.tsx (Hidden by your layer / Show anyway);
  W/canvas/**tests**/LegendCard.real-element.test.tsx; W/toolbar/**tests**/tasks.real-element.test.tsx (key entry name).

### an-announce -- Results said out loud and failures reported

- What: on finish the status line says the top result ("Degree finished: Valjean ranks first, 36"),
  the path, or the group count; a failure shows an error notice in the reader's words and a failed
  mark on the result's row.
- How: automatic after a run started from the UI.
- Availability: master.
- Evidence: W/canvas/CanvasOverlays.tsx 139-176; A/words.ts 737-763; W/inspector/words.ts 875 (runFailureWords).
- Tests: W/**tests**/LiveAnnouncements.real-element.test.tsx ("a finished Degree run names the node that ranks first");
  W/data-place/**tests**/FailedRun.real-element.test.tsx.

### an-results-list -- All results in one list

- What: Data place > Calculated tab lists every result (from Analyze or a selection card), each with
  its type icon, name, how many styles and filters use it, and a quiet mark when it failed, is out of
  date, or ran over something other than what is showing. A press (or Enter) opens it in the inspector.
- How: left panel Data place > Calculated tab.
- Availability: master.
- Evidence: W/data-place/Runs.tsx 1-345 (StateMark 60-100, ResultsList 305-345).
- Tests: W/data-place/**tests**/DataPlaceTabs.real-element.test.tsx ("marks a result run over the whole graph...",
  "a result's row opens it in the inspector on a press and on Enter").

### an-result-actions -- Act on a result

- What: a result's "..." holds Apply style (paint an unstyled result), Run again with changes...
  (opens Analyze on it with its settings, adding a second result), Pin to report / Unpin from report,
  Combine into a score..., Copy as JSON, Copy as command, Copy methods text, Copy as TSV, Copy member
  ids, and Remove result (asks first, naming the layers and filters that use it).
- How: Data place > Calculated > hover a row > "More for <name>" (or right-click); the inspector header "..." for a result.
- Availability: master.
- Evidence: W/data-place/resultItems.ts 57-156; W/data-place/Runs.tsx 180-225.
- Limits: no rename of a result itself (W/data-place/Runs.tsx has no rename; layers rename in the tree); no reorder; no file export of one result (only clipboard).
- Tests: W/data-place/**tests**/ResultActions.real-element.test.tsx (6 cases);
  W/data-place/**tests**/DataPlaceTabs.real-element.test.tsx (Apply style, Remove);
  W/selection/**tests**/SelectionCardRuns.real-element.test.tsx (Remove result).

### an-score -- Combine results into a custom score

- What: the Custom score dialog makes a new computed column from weighted results (a row per metric:
  which result, its weight), named "Score", "Score 2"...; styles and filters read it like any column.
- How: a result's "..." > "Combine into a score...".
- Availability: master.
- Evidence: W/data-place/ScoreDialog.tsx 1-166 (session.data.deriveScore).
- Limits: only results with one number per node or edge; linear weighted sum only.
- Tests: W/data-place/**tests**/ResultActions.real-element.test.tsx ("opens Custom score on the result's metric...");
  W/state/**tests**/FormDrafts.reload.real-element.test.tsx.

### an-run-state -- Running, cancel, rerun and out-of-date results

- What: in the inspector a result shows a state bar: "Running" or queue position with Cancel;
  the failure words; "Settings changed since the run" with Rerun and Revert; an out-of-date result
  (data or scope changed) with Rerun. Nothing reruns by itself.
- How: open a result in the inspector (from the Calculated tab, or the new path row).
- Availability: master.
- Evidence: W/inspector/RunValues.tsx 64-162 (RunStateBar), 168-183 (startAgain).
- Limits: no progress percentage (onProgress unused); no automatic rerun option.
- Tests: W/inspector/**tests**/RunValues.real-element.test.tsx ("an out-of-date route's Rerun that fails says why");
  A/**tests**/RunAll.real-element.test.tsx (cancel); W/toolbar/**tests**/tasks.real-element.test.tsx (canceled run).

### an-made-with -- See and change how a result was made

- What: inspector "Made with" section: Analysis name, Ran (time), the run's nodes (From/To...) with
  "Use selected node as <label>", Follow on a directed graph, a Weight row saying what was read
  ("emails (closer)", "None", with a note such as "Each edge counts as 1."), key settings editable,
  and "Advanced run settings" behind one button; editing raises Rerun/Revert.
- How: open a result in the inspector.
- Availability: master.
- Evidence: W/inspector/RunValues.tsx 193-290 (MadeWith, WeightRow); A/words.ts 648-680, 839-849; W/options/OptionsForm.tsx 478-530.
- Tests: W/inspector/**tests**/RunValues.real-element.test.tsx ("Made with keeps Louvain's advanced settings behind a button",
  "an unweighted route says each edge counts as 1..."); W/inspector/**tests**/RunAlignment.real-element.test.tsx;
  A/**tests**/PathForm.real-element.test.tsx; W/inspector/**tests**/tasks.real-element.test.tsx.

### an-result-values -- Read a result's values in the inspector

- What, by result kind:
    - ranking: Distribution histogram and Top 10 (a row selects its node);
    - groups: Summary (Groups, Modularity with a band), Sizes histogram, Largest 10 rows (open a
      group); a group: Size (selects members), Made by, Members (first 10), Over-represented values
      with adjusted p and the correction named;
    - path: Path length in hops or total weight, Nodes in order (each selects);
    - set: "Holds N nodes/edges".
- How: open a result in the inspector; click a group row.
- Availability: master.
- Evidence: W/inspector/RunValues.tsx 295-358 (MeasureValues), 360-420 (GroupsValues), 421-476 (PathValues),
  478-490 (SetValues), 521-575 (RunValues), 575-649 (GroupValues); W/inspector/Distribution.tsx.
- Limits: lists capped at 10; no full sortable list here (the Table does that); graph-level facts of a
  result (for example Graph distances' diameter/radius, pr:10531) depend on the inspector's summary.
- Tests: W/inspector/**tests**/RunValues.real-element.test.tsx (10 cases); W/inspector/**tests**/GroupProfile.real-element.test.tsx;
  W/inspector/**tests**/TrueSummaries.real-element.test.tsx.

### an-table-results -- Results as table columns and group tabs

- What: every per-node or per-edge result is a column in the Table dock (named for the run,
  sortable, chosen in Columns); each grouping result adds its own tab of groups with "Show members in
  table" narrowing the Nodes tab to one group.
- How: toolbar Table (Shift+T) > Columns / the result's tab.
- Availability: master.
- Evidence: W/table/columns.ts 160-176; W/table/TableDock.tsx 134-175; W/table/GroupTable.tsx.
- Limits: canceled or failed runs draw no column.
- Tests: W/table/**tests**/TableDock.real-element.test.tsx ("shows the element's records, sorts a result column, narrows to a group and exports").

### an-result-in-selection -- Use an algorithm inside a selection, filter or style rule

- What: a selection/filter/style "which" picker lists the algorithms (Analyze headings, minus graph
  facts and Degree, which is under Data) so a rule can say "Betweenness in the top 10%"; picking one
  runs it for the card. Cross-reference: the selection and style inventories own the details.
- How: Style layer or Filter card > value picker > an Analyze heading.
- Availability: master.
- Evidence: W/selection/values.ts 312-400 (pickSections); W/selection/words.ts 258-259, 517-545.
- Tests: W/selection/**tests**/SelectionCardRuns.real-element.test.tsx.

### an-graph-distances -- Graph distances (diameter, radius, average distance)

- What: a new Rank entry "Graph distances": each node's distance to its furthest node, plus the
  graph's diameter, radius, average distance and piece count.
- How: Analyze > Rank nodes and edges > Graph distances (aliases: diameter, radius, eccentricity, small world).
- Availability: pr:10531.
- Evidence: origin/feat/310-distance-statistics: graphty-element/src/catalog/algorithms.ts (key distance-measures, fields),
  graphty/src/workspace/analyze/words.ts (+7 lines), algorithms/src/indexed/distance-measures.ts.
- Limits: listed under Rank, not "Measure the graph"; graph-level numbers show only where the
  inspector summarizes graph fields.
- Tests: none in the app.

### an-graph-statistics -- Whole-graph statistics without running anything

- What: the inspector's graph view shows Nodes, Edges, Direction, Loaded weight, Density, Components,
  Largest component, Transitivity, nodes/edges showing of total. Cross-reference: inspector inventory.
- How: click empty canvas or the graph row; inspector.
- Availability: master.
- Evidence: W/inspector/GraphValues.tsx 98, 175-191, 225-240.
- Tests: W/inspector/**tests**/RunValues.real-element.test.tsx ("the Largest component row selects that component").

Feature count: 27 features (an-open through an-graph-statistics), plus 33 reachable algorithms on
master (34 with PR 10531).

---

## 3. Near-misses

### Things a user might expect here that the app does not offer

- A "Measure the graph" section with graph-level numbers (diameter, average path length,
  assortativity, density as a run): the heading exists in code but no built-in fills it.
- Choosing what to run over: the selection only, a group, or the whole graph including hidden nodes.
  Runs always cover what is showing; only stale Rerun passes another scope.
- A progress bar or percentage for long runs (only "Running" / queue position).
- Path form for Guided route and Every route (ends only from the selection) and a swap-ends button.
- Time-respecting paths and strength-inverted paths (options hidden, #806); Follow "In" in the Path form.
- Comparing two results (for example Louvain vs Leiden agreement) or a result over time.
- Renaming or reordering results; exporting one result to a file (clipboard TSV only).
- Saved algorithm presets; remembering last-used settings per algorithm.
- Automatic rerun when data changes.
- A seed for Louvain (no seed option exists for it); seeds only where Random seed is advanced.
- Undirected-only algorithms (Kruskal, Prim, bipartite matching) give no "treat as undirected" choice.

### graphty-element can do, the app does not expose (element-only)

- `session.runs.sweep(algorithm, option, values)` -- run one option across several values.
- `session.runs.stability(algorithm, seeds)` -- how stable a result is across seeds.
- `session.runs.rename` and `session.runs.move` -- naming and ordering results.
- `StartOptions` `scope`, `sample`, `exact`, `seed`, `timeBoxMs`; `RunOptions` `onProgress`, `dryRun`, `queue`
  (graphty-element/api/session.api.md 6085-6091, 9118-9128).
- Option values the app hides: closeness and HITS weight, PageRank `directed`, shortest-path
  `invertStrength` and `timeOrder` (W/options/notYetDrawn.ts; A/PathForm.tsx 287-288).
- Option types the form does not draw (anything outside W/options/splitOptions.ts 4-15).

### In @graphty/algorithms but not in graphty-element's catalog (library-only, so not reachable)

From algorithms/src/catalog.ts: personalized PageRank, direction-optimized BFS, time-ordered paths
(as its own entry), condensation, triangle count (as a run), cycle detection, topological sort,
bipartite test, graph isomorphism, semi-supervised and synchronous label propagation, sync
clustering, GRSBM, TeraHAC, modularity of an existing partition (score the data's own grouping),
Stoer-Wagner min cut, greedy bipartite matching, per-node link-prediction candidates,
link-prediction evaluation, partition agreement.
