# Option C: table-first

## The concept

The data table is where a reader works with more than one source. It has a tab for each source
(its rows as read), a tab for each node and edge type (the working graph), and an All nodes tab.
A column header's menu holds the actions on that column:

- Make nodes from column
- Move columns onto a type
- Split by values (a type rule)
- Match to field in another source
- Make edges to field in another source

Choosing an action starts a draft. The draft's settings live in a dashed "draft" section of the
data panel. The table shows the draft's effect as a diff (added rows tinted, changed cells showing
the held and incoming values, removed rows struck through), and bucket chips filter the diff. The
canvas sits beside the table, draws the proposal with an ordinary dashed style layer, and redraws
for real on Commit. A view switch in the top bar sets Table [1], Both [2] or Canvas [3].

This is the spreadsheet reader's mental model (Power Query's column menus and applied steps,
Tableau Prep's join buckets, Airtable's field conversion). It is aimed at personas who start from
files: the genomics user with a gene table, the fraud analyst with exports, the knowledge engineer.

The element supplies the facts. `data.matchCounts` gives live counts while fields are picked,
`data.source(id).profile` gives column chips, `draft.preview()` and its buckets give the diff,
`data.cell` gives the not-carried, missing and named states, and `data.values` and `data.lineage`
feed the inspector. The app turns `{ code, params }` into short chip labels. Every page uses one
scenario: a card-fraud investigation over accounts.csv, merchants.json, a flat transactions.csv
and a second bank's transactions file.

## How each phase works

1. **First source.** The file opens as a source tab of its rows. Its section in the data panel sets
   what rows become (Nodes, Edges or Both), the key and id space, type rules, the time and location
   roles, placeholders that never become keys, and Embed or Reference. Weight appears only after
   "+ Weight". Header chips repeat each column's role. The first source is drawn at once as a
   draft until Add.
2. **Split one file.** Colored bands above the headers show which type each column of the flat
   transactions.csv lands on. The device_id header menu makes device nodes, adds account-to-device
   edges and moves device_os onto the device. A type rule on merchant_category marks high-risk
   merchants. Preview tabs show each resulting type as a table. The panel lists the steps the
   draft compiles to, and counts differing holder names, empty device ids and new account ids.
3. **Second source.** It opens as a staged tab and a staged section, and is not drawn. Five choices
   (New graph, Add, Merge into nodes, Copy values onto, Make edges), each with a small picture.
   "Copy from" reuses another source's roles. Values that are also keys elsewhere are tinted, and
   the key overlap is a count.
4. **Join.** "Match to field in" on acct_no splits the table into the two sources side by side,
   with field 1 and field 2 highlighted. Live buckets show matched, only in 1, only in 2, repeated
   keys, fan-out and type. The act (Make edges [E] or Merge 2 into 1 [G]), the column mapping and
   the clash rule sit in the panel's Join section. Suggest fields [S] fills the two fields only
   when pressed.
5. **Preview.** The buckets (matched, new per type, values differ, untouched, duplicate keys,
   parallel edges, weight units) filter a diff table grouped by bucket. "Same accounts?" answers
   the key-overlap question: merge or keep separate. Under clash Both the incoming value appears
   in its own new column. Merges whose names share no word are flagged and can be excluded.
   Commit is one undo step.
6. **After commit.** The table opens on the account type with a From column of source letters. The
   panel shows four source sections (collapsed: name and counts) and nine steps.
7. **Table.** Tabs per type and per source. All nodes groups by type and shows shared columns, with
   each other column marked with the type that carries it. The From menu filters by supplied,
   named or either, and by any, all or only. It also groups and selects. A dash means not carried,
   a blank means carried but empty, and a dashed chip means only an edge end names the node.
8. **Inspector.** Selecting a row selects the node. The inspector lists the sources that supplied
   it with their rows and steps, its aliases, and every source's value of a cell in precedence
   order. The reader edit (source R) wins. "Use" turns another source's value into a reader edit.
   Below the node, the table lists its edges, each with its source and weight unit.
9. **Filter, select, style.** Style layers are ordinary layers scoped by type or by source. Each
   source keeps its own filter on its own columns. The table's Select menu selects by type or by
   source. The legend states each block's scope. A sum that mixes USD and EUR is flagged.
10. **Analyze and lay out.** Analyze opens from the table toolbar with a scope (All, Type, Source,
    Selected). A run over mixed weight meanings is refused until the reader picks one source's
    edges or unweighted. Results are a table tab, and nodes outside the scope show a dash. Layout
    groups by type or by source. The timeline merges each source's own time column and unit. The
    map reads each source's location role and counts places it cannot find.
11. **Refresh, replace, remove.** A refresh is a diff of rows and of each type, with per-step counts
    in the source section. A renamed column blocks Commit until it is mapped. A reader edit whose
    underlying value changed is kept and listed. Remove previews the steps, nodes, edges, style
    layers and sets it touches before it runs.
12. **Steps.** The Steps list is the recipe: select a step to see the table and canvas as of that
    step, and edit, move or delete it. Moving merchants.json's add earlier changes 118 held names
    and no node or edge, and the diff shows before and after.
13. **Several graphs.** A graph switcher sits in the top bar and a Graphs list in the panel; "+ Graph"
    offers Empty, Copy, From sources and Combine. Compare puts two graphs in one table with a
    membership column and two canvases side by side. Style, recipe and settings are shared; data,
    view, notes and results are per graph.
14. **Save and reopen.** The save dialog has one row per source: the graphs that use it, Embed or
    Reference, and its size. Each file is stored once. Reopening without a referenced file marks
    that source not found and holds its steps (rows marked "held"). The reader can Locate it, open
    without it, or remove it.

## Product areas

| Area | In this option |
| --- | --- |
| Data panel | Per-source sections (kept), a draft section, Join "+" [J] when two or more sources exist, the Steps list, and the reader source as a section |
| Loading | Every source opens as a staged tab, and nothing applies before Add or Commit. Roles are set per source |
| Join | Header menu "Match to field in", then the owner's two acts in the panel. Live counts |
| Data table | The hub: source tabs, type tabs, an All tab, a From column, three cell states, diffs. Cells are never edited |
| Inspector | Supplied by, aliases, values per source, reader edits |
| Find | Key column shows the space when a key exists in two spaces; Find [F] stays on the canvas toolbar |
| Selection, sets | Select by type or source from the table; sets keep members by space and key; unbound members are counted on remove |
| Filters | Per source, after every step; table filters are view only |
| Styling, legend, labels | Ordinary layers scoped by type or source; legend shows scope; label is a layer setting |
| Algorithms | Scope picker; weight per source; mixed meanings refused; results as a table tab |
| Layouts | Group by type or source |
| Timeline, map | Per-source time and location roles, merged with units converted |
| Statistics, issues | Counts per source and type on tabs and chips; issues as chips with codes turned into labels |
| Undo | Every commit, refresh and remove is one step |
| Save, export | Embed or Reference per source; per-graph and per-project sections; export from the table toolbar |
| Several graphs | Switcher, compare table, shared style and recipe |
| Assistant, notes, XR | Unchanged surfaces; they read the same scopes, types and lineage facts |

## Weaknesses

- **It strains the owner's rule that the table is view-only.** Cells are never edited, but the
  header menus are the main way to start a join or a split. The configuration still lands in the
  data panel. A reader may still read the table as an editor, and the owner has once asked for
  configuration in the table header and then ruled it out.
- **It is not object-first.** Columns, not nodes, are the handles. Merging two nodes the reader is
  looking at on the canvas means going to the table. A canvas-first option will feel more natural
  for "merge this node into that one".
- **Width.** A flat file with ten columns, beside a canvas, already scrolls at 1440 px. The side by
  side join needs the canvas narrowed, and the inspector takes another 280 px. On a laptop the
  reader will switch to Table [1] often, and then loses the canvas preview.
- **Two places to look.** The actions start in the table, the settings sit in the panel and the
  proposal is drawn on the canvas. The dashed draft markers tie the three together, but the reader's
  eye travels.
- **Scale.** A table diff reads well for hundreds of changes. For thousands, the reader depends on
  the bucket chips and grouping; a single list of 2,930 changed rows is not reviewable.
- **Filters on the Graph place.** Page 9 shows the per-source filters under the Graph place next to
  the style layers. The shipped app keeps them in the data panel's source sections, so one of the
  two placements has to give way.
- **New readers.** Explorer Elena loads one file and never needs a header menu. Its join and split
  entries add weight to every column menu unless they are hidden until a second source or a flat
  file exists.
