# Option B: data workspace

## The concept

Working with data is a separate place. A segmented control in the header switches the main area
between **Canvas** and **Data workspace** (key `W`; the data panel and the inspector also carry a
`W` button). The rail, the header and undo stay put; everything right of the rail changes.

The workspace has four regions:

- **Left: the data panel**, the same component the canvas shows: one collapsible section per source
  (its rows-become choice, key, id space, types, parts, the weight, time and location roles, the
  missing-value list, embed or reference, and its filters), then the **Steps** list. Your edits is
  always the last row and cannot be moved. Configuration lives here, as the owner asked.
- **Center top: the model board.** Each source is a box listing its columns as read, with role
  badges (KEY, TIME, WEIGHT, PLACE). Each declared node type is a colored box with its count; edge
  types are labeled arrows between type boxes. Thin lines run from each source column to the type it
  feeds, so "which file feeds which type" is visible at a glance. Boxes sit in fixed columns
  (sources left, model right); the reader never positions them.
- **Center bottom: the dock**: Rows (the selected source's rows as read, each with its fate),
  Fields (two field profiles side by side), Preview (buckets and per-column tables), Report (for a
  refresh), Issues.
- **Right: the inspector** for whatever is selected on the board: a field's profile, a part's
  choices, a join's two fields and live counts, a draft's before/after thumbnail and graph totals.

Every change is a **draft**. A green bar replaces the board's toolbar while a draft exists: what it
does, its node and edge deltas, its warning and error counts, Before / after (`B`), Cancel (`Esc`)
and Commit (`Ctrl Enter`), which is disabled while an error stands. Commit is one undo step.

## How each phase works

1. **First source.** A graph file draws at once on the canvas. A table file opens the workspace
   with the source staged (amber dashed box). The reader sets rows become (nodes, edges, both), key,
   id space, type and the roles with the "+" pattern; the proposed type box is dashed green.
2. **Split one file.** Each column has a menu: Make nodes (`N`), Move to node, Type column, Edge to
   node, Not used. Make nodes creates a **part**: a type, an id space, an edge type with its
   direction, and the columns that move onto it. Type rules (all rows; a column equals a value) add
   types such as ATM. The preview counts nodes per type and edges per edge type over every row,
   with empty keys and rows that differ listed.
3. **Second source.** It is staged beside the committed model, never drawn into the graph. The
   section offers New graph, Add, Merge into nodes (`M`), Copy values onto nodes (`V`) or edges,
   Make edges (`E`). Nothing is preselected; live counts appear once both fields are picked.
4. **Join.** The owner's gesture, drawn: drag a field of source 2 onto a field of source 1 (or click
   a field and press `1`, click the other and press `2`). A join bar shows live counts and asks for
   one act: Make edges (`E`) or Merge 2 into 1 (`M`), with a swap button.
5. **Preview.** Buckets over all rows: matched, kept (names nothing), untouched, conflicts, repeated
   keys, largest merged group. Each bucket opens its rows in the dock and highlights them on the
   thumbnail. Columns that differ get a rule each (Both by default). The key-overlap question
   (merge or keep separate) is answered here. Show in table and Show on canvas drill down.
6. **After commit.** `W` returns to the canvas: types colored by ordinary style layers, a legend
   overlay with counts, per-source sections with collapsed summaries, the Steps list.
7. **Table.** View only. One tab per node type and per edge type, plus All nodes (shared columns
   only). A From column with a chip per supplying source; filter, sort and group by From. A dash is
   "not carried", an `empty` tag is "missing", an amber edge marks cells where sources disagree.
8. **Inspector.** Types, key and merge aliases, the supplying sources with rows and steps, each
   source's value where they disagree with the rule that chose the shown one, reader edits with
   Revert. A `W` button opens the node's sources on the board.
9. **Filter, select, style.** Per-source filters in each source's section with histograms over that
   source's rows; "All data filters" for the whole graph; Select by type or by source; a style layer
   whose selector is a source; legend blocks that say what each layer covers.
10. **Analyze and layout.** Scope by graph, types, sources or selection; weight per source, refused
    with "Mixed weight" when meanings mix; Group by type or source; a timeline row per source time
    column in its own unit; a map placing each type by its own source's location role.
11. **Refresh, replace, remove.** A refresh is a draft with a version report: added, changed,
    removed, reader edits that now conflict (Mine or Source), and step errors that block commit
    (a missing column: map it or drop it). Remove source lists the steps and values it takes.
12. **Steps.** The Steps list is the recipe and the history: drag or `Alt Up` / `Alt Down`, turn a
    step off, delete it, edit it in the inspector, scrub "as of step". The preview lists what changes
    against the committed graph, including notes that would detach.
13. **Several graphs.** A graph picker in the header: new empty graph, copy, combine, compare (`C`).
    Compare draws two graphs side by side with the same positions and a per-type count table.
    Data, view, notes and results are per graph; style, recipe and settings are shared.
14. **Save and reopen.** Embed or reference per source (embedded by default), rows shared between
    graphs stored once, results saved or re-run. A missing referenced file opens its graph built
    without it, its steps held, with Locate and Remove.

## How it touches every product area

| Area | In this option |
| --- | --- |
| Data panel | Same component on both views; source sections, Steps, Your edits last |
| Loading, URL, network | `+` (`A`) in the panel or the board toolbar; every kind stages into the workspace |
| Join and split | On the board: drag field to field, column menus, parts, type rules |
| Table | View-only dock on the canvas; type tabs, From column, three empty states |
| Inspector | Sources, aliases, per-source values, reader edits; `W` jumps to the board |
| Find | Results show type and id space when a key exists in two spaces (not mocked) |
| Selection and kept sets | Select by type or source; members named by space and key |
| Filters | Per-source filters in each section; All data filters after the steps |
| Styling, labels, legend | Type and source selectors on ordinary layers; legend says the scope |
| Algorithms, layouts | Type and source scopes; per-source weight; group by type or source |
| Timeline, map | One row or role per source, own units |
| Statistics | Values tab counts per type and per source |
| Data issues | Issues tab per draft; codes shown as short labels |
| Assistant, notes, XR | Read the same element facts; notes detach and reattach by key |
| Undo | Every commit, refresh and removal is one step |
| Save, export | Per-source embed or reference; several graphs; steps as the recipe |
| Refresh, replace, remove | Drafts with a report; edits kept and reported |

## Honest weaknesses

- **A second place to learn.** The reader must know that data work happens in another view.
  Canvas-only readers (Elena) may never find the board. The `W` buttons and the auto-open for table
  files mitigate this but do not remove it.
- **The board echoes the failed model canvas.** The earlier join canvas branch failed on drag
  stickiness and Safari. This board avoids free positioning, and every drag has a click-and-key
  equivalent, but drag field-to-field remains the headline gesture and must be built carefully.
- **The canvas disappears while joining.** The preview is a thumbnail, not the real graph with its
  layout. Show on canvas helps, but a reader judging a merge by its neighborhood must switch views.
- **Screen space.** Board, dock and two panels at 1440 pixels leave the board about 800 by 500
  pixels. A source with 40 columns (the genomics persona) scrolls inside its box, and lines to type
  boxes become dense.
- **One-source projects pay a little.** A single CSV still opens the workspace once. A graph file
  does not.
- **Two copies of the data panel.** The panel appears in both views; they must be the same
  component, or settings will drift.
