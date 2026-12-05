# The working graph: one view of what is shown, read by every reader

Issue #6201: the design the owner agreed on 2026-11-07; choices he has not seen are in section 11.

## 1. The model (agreed points 1 to 4)

- **The original graph is the only graph.** Edits, undo, history, loading a sample and the
  project file act on it; nothing copies it (decision 24).
- **The working graph is a view**: what the filters keep, never the time window (owner rule
  2026-11-12: "the layout shouldn't change because of the nodes that are / aren't visible due to
  the timeline"; `visibility.keptMasks`), built
  with graph-format's `inducedSubgraph({ mask })`, then `filterEdges(mask)` when an edge filter
  hides more than the hidden nodes' edges: a compact graph plus a map from its rows back to the
  original's. graph-format needs nothing new.
- **Built once per state, cached, shared.** The state (the cache key) is the store's snapshot
  plus the masks' versions: a filter change, a data edit, or an undo or redo of one (a window
  step never); drawing options and style previews never rebuild it. The session
  pins the current state's view outside the byte-bounded derived-input cache, so every reader of
  one state gets the same object, dropped once no run holds it (decision 57); with nothing hidden
  it is the store's snapshot.
- **Hidden nodes keep everything** (positions, styles, run results, notes) keyed by original ids;
  nothing syncs when a filter clears. The selection is the exception (decision B).
- **Ghosts** (outside the time window) are in the view: they keep their places in the one layout
  and are drawn faint, option on or off.

## 2. The public API

All of it is additive. With the option off, every reader keeps today's behavior.

**The option.** A boolean, `workingGraph`, default `true` (flipped by #6124): the element's `workingGraph` property
and `working-graph` attribute, `createGraphSession({ workingGraph: true })`, read back as
`session.workingGraph`. On, every reader that names no scope reads the view. The graphty app turns
it on; since #6124 it is on by default, and `false` keeps every reader on the whole graph.

**Reading the whole graph by name.** Every reader of nodes or edges takes a scope and keeps its
existing whole-graph word: `"graph"` (`data.nodePage`, `find`, `neighbors`, union leaves) or
`"all"` (`data.statistics`). These readers with no scope before gain
`scope?: "graph" | "visible"`: `data.nodes`, `data.edges`, `data.structureValue`,
`data.valueCounts`, `data.histogram` and `styles.counts`. The other view readers
(`selection.statistics`, `data.attributes`, `styles.groups`, `styles.categories`,
`styles.agreement`, `styles.preview`, the `neighborsOf`, `layer` and `invert` targets,
`catalog.optionsFor`) read only the view while the option is on and take no scope yet (decision
78); `data.issues` reads the whole graph (decision 74).

**`within?: "graph" | "visible"` (decisions C, 50)** on the threshold leaf (Top-N, percentile).
Unset, a style layer's rule ranks what is shown while the option is on (the owner's 2026-11-15
"make the view the default", #10965) and the whole graph while it is off; a filter's rule and a
saved set's rule rank the whole graph, since a filter cannot rank within what it shows. A
binding's automatic scale (its domain, categories and order) and the legend's painted count read
what the filters show, so a hidden element moves no color; with the option off they read the
whole graph (decision 18).

**The time dock.** Its track and extent span all time (the window's own control). With the
option on, `time.bins` with no scope reads the visibility filter over all time, without the
window (its `"visible"` reading); `"graph"` reads everything (decisions 39, 59).

**The filter draft.** `visibility.draft(condition)`, or `draft(id)` on an existing condition
(decision 40), returns a `FilterDraft` (decision 51) with `update(rule)`, `counts()`, `commit()` and `cancel()`;
`commit()` is one history step, `cancel()` writes nothing.

**`waitForSettled()`** resolves after the re-layout that a filter change starts.

**The canonical example:**

```html
<graphty-element working-graph></graphty-element>
<script type="module">
    import "@graphty/graphty-element";
    const graph = document.querySelector("graphty-element");
    const { session } = graph;
    await session.data.loadDataset("karate");
    await session.visibility.addCondition({
        effect: "keep",
        rule: { kind: "categories", attribute: "data.club", values: ["Officer"] },
    });
    await graph.waitForSettled(); // the shown faction is laid out again on its own
    console.log(session.data.statistics().nodeCount); // the shown faction
    console.log(session.data.statistics({ scope: "all" }).nodeCount); // all 34
    await session.runs.start("pagerank"); // ranks what is shown
    await graph.applyCameraView("fitToGraph"); // frames what is shown
</script>
```

Advanced: `defineAlgorithm`'s `input()` hands it the view.

## 3. The filter editor in the selection workspace, and Done

**The rule: never draw two layouts on one canvas.** The filter changes once, at Done.

- **While editing, no layout starts.** `FilterSelection.tsx` opens a `FilterDraft` and calls
  `update` per edit. A draft never starts a layout; a layout still settling when it opens keeps
  settling the graph as it was (decision 61). The element draws the
  preview in the current layout: draft members in card colors, shown nodes it would remove faint,
  returning nodes not drawn (decision 6).
- **The counts** come from `draft.counts()` over the full graph, time window ignored ("49 of
  115"), as a filter's own conditions (decision 42).
- **Done is `commit()`**, one history step: the masks move, the view is rebuilt, the layout runs
  once over it with the animated transition, and the existing auto-framing frames what is shown.
  **Cancel is `cancel()`** and writes nothing.

Turning a filter off is a filter change (decision 35). **Nothing outside the view is drawn** while
the option is on (owner, 2026-11-08, decisions 7 and 12): `visibility.showContext` (faint hidden
nodes), a `styles.showBranches` view's `hold` (what an edited condition would remove) and its
`base: "full"` (the view drawn as if no condition were on), and time ghosts (the time setting
`outside: "ghost"`) are kept but draw no hidden node. Hidden
nodes have no meaningful position in a layout of only the shown nodes, so faint nodes at their old
places under a fresh layout would be two layouts on one canvas: the owner's first bug. Each request
is reported, not silent: `visibility.notDrawn`, and the `notDrawn` of the view `showBranches`
returns, hold `{ code: "W_HIDDEN_NOT_DRAWN", params: { asked } }`, `asked` being `"showContext"`,
`"hold"`, `"full"` (only with a `hold`: without one, `"full"` lifts nothing) or `"ghost"` (type
`HiddenNotDrawn`), and `visibility:not-drawn-changed` fires each time that list changes, the
option toggled included. The flag and the view are kept, so turning the option
off draws them again and turning it on stops them at once; a project saved with `showContext` on
opens with the flag on, draws nothing outside the view, and reports it. With the option off they
draw as before. Only the draft preview fades nodes, in place, and it never re-lays out before
commit.

## 4. Every reader from the audit

**View** means it reads the view when it names no scope (option on). **Whole** means it reads the
original and is one of the agreement's named cases: a filter's own conditions, "Full graph" or
"All", export All, the project file, a search allowed to find hidden items.

- **Algorithms, View:** built-in, GPU, defineAlgorithm and legacy runs; AI runAlgorithm;
  decisions 25, 49 and 52 to 54; `catalog.optionsFor`.
- **Algorithms, Whole:** a filter card's own measure; Results fields offered to a filter.
- **Layout and camera, View:** every layout and engine (Graphviz, third-party, custom); edge
  filters, time-window re-layout, scoped layouts (section 7); estimate and refusals, force driver
  choice, clusterBy; decision 37's items; Fit, standard views, `applyCameraView` with no scope,
  zoomToFit, auto-framing (A); Frame selection (17); decision 48; pins replay.
- **Styling, View:** the Which head "N of M"; `styles.categories`, `styles.groups` counts and
  "Select these N"; legend category rows; the property row "on N" and "Matched nodes";
  `styles.agreement`; `styles.preview` bins; label declutter and its counts.
- **Styling, View by default, `within: "graph"` sets the whole graph:** Top-N and percentile ranking.
- **Styling, View:** a binding's automatic scale and the legend's painted count (decision 18).
- **Data views, View:** matches strip Degree; find box rows and counts; node inspector Degree and
  neighbors; decision 55's items; layer Values histogram; a selection card's Top-N bound and
  dates; table rows on Shown; source rows; load notices; expand and collapse; the time dock's
  bins (the filter over all time).
- **Data views, Whole:** the Overview's "Full graph" section; table rows on All and Export All; data
  filter cards, their Top-N bounds and dates; a selection card on the full graph; find hits when
  hidden items are allowed; the time dock's track and extent (decision 59).
- **Selection and sets, View:** Select all; Neighborhood (G); "Select what it paints"; Covered by;
  "Select N" on filter cards, source rows, style groups and bindings; invert; the reference picker
  and "Selected (N)"; hops or touching from a hidden reference (29); number card ranges and bars;
  category checklists on a visible base; "Largest component"; Save as set; the selection (B).
- **Selection and sets, Whole:** filters built on filters; the base labeled "Full graph".
- **AI, export and API, View:** decision 37's AI tools; the defaults of `data.statistics`, `data.nodes`, `valueCounts`, `histogram`, `nodePage`, `find`,
  `neighbors`, `recommendLayout`, `selection.apply` (where or text) (decision 43); export with
  no scope (decision 26).
- **Project file and export, Whole:** the project file, autosave write and recovery, the recipe;
  export All.
- **On open**, each run is restored over the elements it ran on, in every mode: a run that ran
  before the filter before it (it comes back out of date, as saved), the rest after it (they come
  back current); with the option on, runs journal `"visible"`, not a resolved mask (decisions 27,
  76).
- **Not readers**: run names, Runs "Show", legend out-of-date names, "Add X layer", decision 32.

## 5. Owner decisions A to E

Each applies only with the option on; with it off, today's behavior holds.

- **A, Fit.** `boundsToFrame` with no ids measures the view, so Fit, the standard views, AI
  framing and the screenshot presets agree with `zoomToFit`.
- **B, Selection.** A node hidden by a filter is dropped from the selection, in the filter
  change's history step; an API select of one drops it too (decision 60). A node hidden only by
  the time window stays selected, and an API select of one keeps it. Clearing or turning off the
  filter does not bring dropped ids back; undoing that step does (decision 17).
- **C, Top-N:** `within` (section 2). **D, Ghosts:** not in the view. **E:** the view is not a
  layer; all API here is additive.

## 6. Algorithms (agreed points 5 and 6)

- **Today** `ScopedInput` derives a subgraph per run; other classes compute over the whole
  graph and `maskBack` masks their values.
- **With the option on, a `"visible"` run takes the pinned view** without deriving again, and
  keeps it until it ends. Every class computes over it, `defineAlgorithm` and legacy plugins (a
  legacy graph built from the view) included. Results map back to original ids; hidden nodes get
  no value. A run is out of date once its view is not current (today's scope-digest staleness).
  With the option off, runs derive per run as today (decision 56).
- **GPU** runs and the GPU force driver get the view's compact snapshot (section 9).

## 7. Layouts (agreed point 7)

`LayoutManager` decides what every engine is given:

- **Simulations** (ngraph, d3, ForceAtlas2, custom live engines) and **third-party engines** get
  only the shown nodes and edges; hidden nodes exert no force and never move.
- **Snapshot layouts** (circle, grid, Graphviz and the rest) get the view's compact
  snapshot as `graph` and `stored`, `fixed` and `scope` in view rows; answers map back through the
  row map: one slot per shown node, no invalid rows for Graphviz.
- **Following the view.** A filter change, or an undo or redo of one, re-runs the
  layout: nodes that left are removed, nodes that came back enter at their last positions, a
  simulation restarts, a one-pass layout runs again. A data edit does not re-lay out the graph: an
  added node is placed as today.
- **Named layout scopes.** Every layout runs over the view (agreed point 7): `"graph"` means no
  narrowing beyond it, as naming no scope does, and every other named scope is intersected with
  the view.

## 8. Time window (agreed point 8, changed by the owner's rule of 2026-11-12)

The time window is not part of the view. A slider step, a play and its pause hide what the window
leaves out by drawing (the visible masks), and never rebuild the view, so the layout, the counts
and the styles that read the view do not move. Only a filter change does.

## 9. The honesty check (agreed point 10)

- **`graphty-element/test/contracts/working-graph-readers.test.ts`** finds every reader itself:
  the session's public API from the API reports, every catalog layout and algorithm. With the
  option on and a filter hiding a known node, a reader naming no scope answers as on the graph
  without it, and with its whole-graph word over the whole graph; a layout leaves the node
  unmoved and gives one slot per shown node; an algorithm gives it no value. An unclassified
  reader fails, as does any reader that fails the view. It also turns on every drawing that asks
  for hidden nodes (`showContext`, a view's `hold` and `base: "full"`) and checks that the hidden
  node is not drawn and that each request is reported as `W_HIDDEN_NOT_DRAWN`.
- **`graphty-element/test/browser/working-graph-gpu.test.ts`** (browser project) runs a GPU algorithm and the GPU force driver with a filter on: the
  hidden node gets no value and does not move.
- **`graphty-element/working-graph-whole-readers.json`** lists the readers that read the whole graph
  with no scope named, each naming its agreed case (section 4's Whole rows), or the case
  `"not agreed"` for one the owner has not seen (`data.issues()`, decision 74); every whole reader
  the test probes is listed, so none escapes the ratchet. `within` defaults are
  named, not listed. The test fails on a stale row.
  **`tools/check-working-graph.mjs`** (in `check:quick` and CI's Checks job) fails when the list
  gains a row against the merge base or a row is malformed. The list only shrinks.

**Fences** (owner, 2026-11-15: mechanisms beyond tests, so code cannot read a hidden node by
accident). The tests above stay as the backstop.

- **The input is the filtered graph itself.** A layout definition (`defineLayout`) is handed a
  view over the working graph's own snapshot, read from its engine's `workingGraph` (the view of
  what the filters show, or the whole graph's view when the option is off: a choice named
  `view("graph")`); a `defineAlgorithm` definition and a legacy `algorithmGraph()` read the run's
  `subgraph()`, its scope's induced snapshot. A snapshot layout's `graph` and `stored` are the
  engine's working graph. None of them is handed a session or a store.
- **Two types the compiler tells apart** (`src/session/working/graphs.ts`): a `WorkingSnapshot`
  (what a reader reads; made only by `view.ts`, a run's `ScopedInput` and the layout engine's
  loader, the files `workingMints` names) and a `WholeSnapshot` (the original). `viewSourceOf`,
  `legacyGraphOf`, `WorkingView.snapshot`, `ElementScopedInput.subgraph()` and the layout engine's
  `graph` and `sourceGraph` take or give a `WorkingSnapshot`, so handing a reader the store's
  snapshot or the whole graph is a compile error. The public types are unchanged.
- **The whole graph only by name, enforced by lint.** `wholeGraph(source)` is the one accessor.
  The rule `local/whole-graph-by-name` (`graphty-element/eslint-rules/whole-graph-by-name.mjs`,
  with its own tests) fails, anywhere in `src` but the files that hold the store
  (`accessorOwners`): `wholeGraph()` in a function the list's `accessors` does not name (each row
  a file, a class member or top-level function, an agreed case and a reason), any
  `getSnapshot()` on the store, and `data.snapshot()`. `tools/check-working-graph.mjs` lets
  `accessors`, `accessorOwners` and `workingMints` only shrink and fails a row whose read is gone.
- **Layouts with no renderer too.** A session that draws nothing lays out its working graph
  (`src/session/layoutRunner.ts`): the shown rows in a buffer of their own, written back to the
  element's rows, so a hidden node keeps its position.
- **Left to move to the view** (rows with the case `"not agreed"`): the assistant's id line, the
  parallel-edge caveat count, and the layout engines' row-number lookups.

## 10. Implementation plan

1. **The view**: node-safe `session/working/view.ts`, built with `ScopedInput`'s
   `intermediateOf`, pinned per state, counting its builds; plumb the option. Tests (each failing
   first): one build per state, shared, none on drawing options.
2. **Measure** a rebuild at 50,000 nodes in a `bench*` project; decide the pause rule (section 8).
3. **Runs** as section 6; restore visibility before runs on open; journal `"visible"`.
4. **Layouts**: `LayoutManager` as section 7; test every catalog layout; `waitForSettled()`; the
   GPU test (section 9).
5. **Framing and selection** (A, B): real-input tests, and the option off changes nothing.
6. **Session readers**: view defaults, the `scope` options, `within`, `visibility.draft`, export's
   view default; `npm run api:report`; cost-coverage classes; counted-work tests for draft.
7. **The honesty check**: the test, the whole-readers list, the script, the `check:quick` entry.
   It lands with no failing reader.
8. **App**: set `working-graph`; the filter editor on `FilterDraft` (section 3); `within:
"visible"`; the whole-graph word on readers labeled "Full graph" or "All"; the dock's code unchanged (decision 67).
9. **The owner's path** (decision 36): no layout starts while editing; Circle and Grid place 49.
10. **Docs**: a guide page with the canonical example; that the drawings that show hidden nodes draw nothing outside the view with the option on, and `W_HIDDEN_NOT_DRAWN` (decision 7); the flip on #6124.

## 11. Decisions the owner has not seen

1. **Boolean `workingGraph`** (attribute `working-graph`, `session.workingGraph`), default `true` since #6124,
   not saved in the project file, not undoable.
2. **No `data.working()`, no new event**: `visibility:changed` and `project:derived` suffice.
3. **No new whole-graph word, no deprecation**: readers keep `"graph"` or `"all"`; scope-less
   readers gain `"graph" | "visible"`.
4. **The preview is an element API, `visibility.draft`** (`update`, `counts`, `commit`,
   `cancel`); the app holds no draft state. `update` takes a condition change
   (`Partial<Omit<FilterCondition, "id">>`, as `updateCondition` does), not only a rule, so an
   edit that turns a Filter out card into one that keeps (the app's existing rule) is one draft.
5. **The element draws the preview** through `styles.showBranches`, which the selection editor
   already calls for every host (its Card colors switch decides whether it draws); for a filter
   draft the app passes neither `hold` nor `base: "full"`, so only what is shown is drawn. The
   outline-and-pane editor (the selection workspace experiment off) has no Done: it keeps writing
   each edit, the layout follows each one, and it too draws no hidden node.
6. **Nodes the draft would bring back are counted, not drawn**, until commit.
7. **Decided by the owner (2026-11-08): with the option on, `hold`, `base: "full"` and
   `showContext` draw nothing outside the view**, each reported as `W_HIDDEN_NOT_DRAWN` in
   `visibility.notDrawn` (and the view's `notDrawn`); with it off they draw as before (section 3).
8. **The layout re-runs on a filter change** or its undo, never on a data edit; filter
   changes animate.
9. **Framing after a filter re-layout** is today's auto-framing.
10. **Simulations drop hidden nodes**, not hold them inert.
11. **Layout scope `"graph"` lays out the view** with the option on, as naming no scope does: a
    layout never moves a hidden node (agreed point 7).
12. **Context nodes (`showContext`) are not in the view**: no reader or layout counts them, and
    with the option on they are not drawn (decision 7, decided by the owner 2026-11-08).
13. **The pause rule** (section 8); playback steps rebuild as they land.
14. **During a drag, counts read the view**, on the pause under the pause rule.
15. **Every algorithm class computes over the view**, mask-back classes included; legacy plugins
    get a legacy graph built from it.
16. **A run keeps the view it started on** until it ends.
17. **Undo of a filter step restores the dropped selection ids**; clearing or turning off the
    filter does not. Frame selection frames the shown selected nodes; `zoomToNodes(ids)` and a
    named scope frame the ids as given (a caller that names a node gets it framed).
18. **A binding's automatic scale reads the view** (owner, 2026-11-14: filters apply to
    everything by default): its domain, categories and order, `styles.preview` and the legend's
    painted count read what the filters show, the time window aside, so a hidden element moves no
    color; a filter change repaints the layers that bind a value. With the option off they read
    the whole graph. A `within` on a binding is additive when a consumer needs the whole graph's.
19. **A search allowed to find hidden items** is `find({ scope: "graph" })`; `excludedBy` marks
    hidden hits.
20. **The honesty check's shape** (section 9).
21. **The view is pinned outside the cache**, and is the store's snapshot when nothing is hidden.
22. **`filterEdges` runs only when needed.**
23. **The cache key is the store snapshot plus the mask versions.**
24. **Undo, redo and loading a sample are writers**; load notices and expand and collapse read
    the view.
25. **A re-run reads the current view**, not the first run's.
26. **Export with no scope reads the view**; export All reads the whole graph.
27. **On open, each run is restored over what it ran on** (a bug fix, decision 76); runs journal
    `"visible"` only with the option on.
28. **Pins replay, source rows, "Largest component" and Save as set read the view.**
29. **Hops or touching from a hidden reference return 0 with a reason code.**
30. **A filter card's measure uses `within: "graph"`; Results fields offered to a filter read the
    whole graph.**
31. **The draft counts over the full graph but draws over what is shown.**
32. **Not readers**: XR picking, captureScreenshot, cytoscape-extensions, suggested styles, a
    run's result layers, Why this look, state looks.
33. **No time-window step lays anything out** (owner rule 2026-11-12; supersedes "every step re-lays out").
34. **The default run scope's docs line gains "includes the time window".**
35. **Turning a filter off** shows hidden nodes where they were, then lays out with the transition.
36. **The owner's path is an acceptance script** (College football, Louvain 1, 4, 5, 7):
    Circle and Grid place 49 nodes.
37. **Group boxes, the map extent, curve supports, label declutter and the AI tools (queryGraph, schema facts, findNodes) read the
    view**; an all-hidden group draws no box.
38. **`waitForSettled()` resolves after the re-layout a filter change starts.**
39. **With the option on, `time.bins` with no scope reads the filter over all time.**
40. **`visibility.draft(id)` opens a draft on an existing condition.**
41. **The preview's look is fixed** (card colors, today's faint look), no option yet.
42. **The draft's "of M" is the full graph, ignoring the time window.**
43. **`recommendLayout`, `selection.apply` (where or text) and `data.nodes` read the view.**
44. **Returning nodes enter at their last positions**; a simulation restarts from them.
45. **Layout estimates, refusals and the force driver choice use the view.**
46. **Autosave write and recovery and the recipe read the whole graph.**
47. **The selection drop is inside the filter change's history step.**
48. **The screenshot `fitToGraph` preset and AI framing frame the view.**
49. **Timeline 'keep' and 'rerun', run staleness and `clusterBy` read the view.**
50. **`within` takes `"graph" | "visible"`**; only the name was approved.
51. **The draft's type is named `FilterDraft`.**
52. **Algorithm estimates, refusals and plan read the view**: a run refused on the whole graph
    may run filtered.
53. **The path form's From and To search reads the view**: a hidden node cannot be an endpoint.
54. **The "largest connected piece" suggestion reads the view.**
55. **Section 4's app readouts** (filter chip, time readout, "Nothing is drawn", multi-select
    summary, attribute inspector, header hover, issue warnings, members chip) **read the view.**
56. **With the option off, runs keep deriving their own subgraph per run.**
57. **A replaced view is dropped once no run holds it.**
58. **Where the check lives and runs** (section 9).
59. **The time dock's track and extent span all time** as the window's own control; its bins
    follow the filter.
60. **An API select of a node hidden by a filter drops it**; one hidden only by the window stays.
61. **A draft never starts or pauses a layout**: a layout still settling when the draft opens
    keeps settling the graph as it was (one layout, not two); commit re-lays out over the view.
62. **The whole-readers list names `within` defaults without listing them**, so its only-shrinks
    rule does not cover them.
63. **Snapshot layouts get `stored`, `fixed` and `scope` in view rows**: a pinned or fixed hidden
    node drops out of the layout input.
64. **`catalog.optionsFor` is computed over the view.**
65. **Drawing options and style previews never rebuild the view.**
66. **While a draft is open, every other reader reads the committed view**; the draft never moves
    the masks.
67. **The app's time dock code is unchanged**; its bins follow the filter through `time.bins`.
68. **A selection editor's Done keeps the runs an open filter draft reads**: Done ends the edit
    visit before it commits the draft, so without this the filter's own run was removed and the
    committed filter showed nothing. `runs.readers` still lists only written conditions.
69. **No selection target selects a node a filter hides** (ids, mixed lists, every arm); the time
    window alone hides nothing from it (B, 60). Neighborhood walks only through shown nodes, and
    invert selects only shown nodes.
70. **`styles.counts(id, { scope })`**, `"graph" | "visible"`, reads the view by default with the
    option on; the legend's painted count stays the whole graph's (C).
71. **When filters hide every node, the canvas says "Every node is hidden"** with a Filters door,
    not the empty-graph card; Filters stays open to it.
72. **A degree read over the view is labeled "Degree showing"** (the Overview's degree section,
    a node's and a selection's Degree row) while anything is hidden.
73. **A filter's matches list each node's whole-graph degree**, the degree its card tests.
74. **`data.issues()` reads the whole graph**: an issue is a fact about the original, which every
    fix edits, so a filter neither hides an issue nor leaves a stale answer when it changes. A
    source replace's plan reads the whole graph's edge pairs for the same reason. It is listed in
    the whole-readers list under the case `"not agreed"` until the owner agrees it or it moves to
    the view. The legend is not a whole reader: its rows are the categories a shown element carries,
    and its painted count is among what is shown (decision 18).
75. **A filter's count says how many of its matches are shown** (`FilterConditionMatches.shown`,
    `StepsReading.total.shown`, both additive): the count and its range still read the whole
    graph (agreed point 5), and a card beside other filters adds ", 19 shown" when fewer of its
    matches are shown than it counts, and the filter editor's header says which graph it counts
    ("115 of 115 in full graph, 49 shown"). A filter that hides nothing extra reads as before. A
    condition's count is kept until its rule or what is shown changes.
76. **A saved run records how many nodes and edges its scope held** (`ranOn` in the
    `graphty-results` member, additive). On open, a run whose scope holds as many with no filter
    is restored before the filter, so a run made on the whole graph comes back out of date as it
    was saved; the rest are restored after it and come back current. A file without `ranOn`
    restores its runs before the filter, as before. Counts, not the membership digest: edge ids
    are minted again on open, so a digest never matches; a filter only removes elements, so equal
    counts mean the same set. Runs restored after the filter move after the others in the list.
77. **The pause rule is not built** although a 50,000-node rebuild (21.8 ms) passes 16 ms: the
    view does not slow a drag end to end (section 8). The 3 s filter-to-drawn limit and the 250 ms
    frame rule at 50,000 nodes with the force layout fail with the option on and off alike, before
    any filter too; the cost is the force simulation and the renderer per frame, not the view, and
    is not fixed here.
78. **Some view readers take no scope yet**: `selection.statistics`, `data.attributes`,
    `styles.groups`, `styles.categories`, `styles.agreement`, `styles.preview`, the `neighborsOf`,
    `layer` and `invert` targets and `catalog.optionsFor` read only the view while the option is
    on. None is a reader the agreement says must see everything; a whole-graph spelling is
    additive when a consumer needs one.
