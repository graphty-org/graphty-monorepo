# Option A: panel-first

Every multi-source task happens in the left Data panel, beside a live canvas that never goes
away. The panel holds one collapsible section per source, a Steps section (the recipe), and an
inline editor card that opens in place for each split, join, refresh or removal. A preview shows
its counts in the card and paints the proposal on the canvas with an ordinary style layer (dashed
for new, a blue ring for merged, dashed red for removed). Nothing changes until Commit.

Tabs in each page's gray caption strip switch between states; `build/build.mjs` generates the
pages.

## The pieces

- **Source section.** Collapsed, a source is one row: a letter badge (T, A, M, B; R for the
  reader's own edits), its name, and the nodes and edges it supplied. Open, it shows the file and
  Embed / Reference, "Rows are" (Nodes / Edges / Nodes + edges), the key or edge id, the end
  columns with their types, its roles (weight, time, location, added with "+"), its columns, its
  own attribute histograms, and its own filters. Every column has a "goes to" chip (edge, from,
  to, a node type, not used) and a profile (valid / empty / distinct).
- **Staged section.** A source that is not in the graph yet has a dashed orange border and the
  label "staged". It is never drawn, matched or preselected.
- **Editor card.** An inline card with fields, live counts, Cancel (Esc), Preview (P) and
  Commit (Enter). It turns orange while a preview is shown. Only one card is open at a time.
- **Steps section.** One row per reader action (add, move columns, extract, merge, make edges),
  numbered, with a source badge and a count. You can drag a row to reorder it, click to edit it,
  press Del to delete it, or show the graph as of that step. Reader edits sit at the end, always
  applied last.
- **Canvas.** Draws the graph, or the draft during a preview, with a Before / After toggle (B).
  Clicking a count bucket highlights its elements.
- **Join +** appears in the Sources header once two or more sources exist (the owner said "more
  than two"; that reading was never confirmed, and showing it at two is the cheaper mistake).

## Phase by phase

1. **First source.** Every column starts as "not used". With no key and no type, Done stays
   disabled. Once the rows, edge id, ends with their types, weight and time are chosen, the first
   source draws live, because there is nothing else on the canvas to protect. Done is one undo step.
2. **Split.** Each column's "goes to" chip moves it onto the node at either end. A column's menu
   offers Extract nodes (X): a card for device_id with its type, id space, start end, how repeated
   pairs collapse (4,862 rows to 1,512 edges), the columns that come along, empty keys left
   out. Other states: each transaction as a node with three edges; a type chosen per row.
3. **Second source.** accounts.csv arrives staged. The reader declares its rows and key; the
   repeated keys show as a code. "Becomes" lists Merge into existing nodes (M), Copy values onto
   nodes (V), Make edges (E), Add beside (D) and New graph (N). Nothing is selected, and Next stays
   disabled until one is chosen.
4. **Join.** The owner's model: Field 1 is in the graph, Field 2 in the incoming source, and the
   act is Edge or Merge 2 into 1 (Tab switches). Each field shows sample values. Six live counts
   (matched, only 1, only 2, keys repeated on each side, text versus number) are hashed counts,
   with no build. The field menu ranks fields by how many values match, without picking one.
5. **Preview.** The buckets are merged, new, untouched, values that differ, repeated keys and
   fan-out, each counted over every row. Clicking "holder differs" lists the differing rows and
   rings those nodes. Choices sit next to the counts they change: which value to keep (Both by
   default), the rule for repeated keys, Keep or Drop for rows only in source 2, and a membership
   column. The bank B state shows the question of whether overlapping keys are the same accounts
   (214 of 640 account keys are already in the graph). Until it is answered, Commit stays disabled.
6. **After commit.** Four collapsed sources, reader edits, seven steps; counts by type and source.
7. **Table.** A dock under the canvas (T). It has a tab per node and edge type, plus an All tab
   that shows only Type, Key, From and the columns every type shares. From chips narrow the rows
   by source, and "Only" keeps elements that no other source supplied. A cell shows "--" when no
   source of that node carries the column, a hatch when the column is carried but the cell is
   empty, and a dot when sources disagree. The table is view-only.
8. **Inspector.** Shows the node's types, its key with its id space, the sources that supplied it
   and the sources that only named it. For each attribute it lists every source's value with the
   step and row it came from. Picking a value is a reader edit. In the panel's Steps list, steps
   that did not touch this node fade.
9. **Filter, select, style.** A filter lives in the section of the source that owns its column,
   and it judges only that source's elements. A Types block toggles and selects whole types. Style
   by source is an ordinary layer whose selector names a source ("B only"). The legend states each
   block's scope and any filter in force.
10. **Analyze and layout.** Analyze (A) takes a type scope and source chips. Weight resolves per
    source, so mixed weight meanings block Run with a code. Layout groups by type or by source. The
    timeline merges T's ISO times and B's epoch milliseconds into one axis, and the map places
    merchants by city and accounts by country, with counts of the nodes it cannot place.
11. **Refresh, replace, remove.** A refresh or a replace is a draft with:
    - the rows added, changed and removed;
    - the elements and values that change;
    - a step whose column vanished (an error until the reader maps the column or removes the step);
    - reader edits that lost their target (kept unbound, or dropped).

    Remove previews the data without that source: the nodes it alone supplied, the values it
    alone gave, its steps, and the roles, layers and sets that read it. A toast with Undo
    (Ctrl Z) follows.
12. **Steps.** Dragging a step shows a drop line and a card with what changes. Editing a step
    reopens its card with before and after counts and the effect on later steps. "As of step N"
    shows a read-only graph.
13. **Several graphs.** The graph picker sits in the Data panel header. Its menu holds New, Copy,
    Combine, Compare, Rename and Delete. A Project block says what is shared between graphs (style
    layers, settings, recipe) and what each graph keeps (sources, steps, view, notes, results).
    Compare shows two elements side by side, camera and positions linked.
14. **Save and reopen.** The save popover lists every graph, and every source with its size and
    Embed / Reference (embedded by default; rows two graphs share are stored once). On reopen, a
    referenced source that cannot be found turns its section red, with Locate, Use URL and Remove.
    The steps that need it wait, and the graph is built without it.

## Every product area

| Area | How this option handles it |
| --- | --- |
| Data panel | The spine: source sections, a staged section, the editor card, Steps, Reader edits |
| Loading, URL, network | "+" (O) adds every source kind; a second source is always staged |
| Join and combine | The owner's two-field gesture in the inline card; "Becomes" picks the starting act |
| Split | "Goes to" chips per column, Extract nodes, rows as nodes and edges, type by value |
| Preview | Card buckets plus a canvas draft layer that reads the element's per-element draft value |
| Data table | Dock with a tab per type, a From column, source chips, three cell marks; view-only |
| Inspector | Supplying and naming sources, each source's value, the steps and rows that touched it |
| Find | The panel search field; a key that exists in two id spaces returns both, labeled by type |
| Selection | Select on a type row or a source ("Nodes from B", "Only B") runs a rule |
| Filters | Inside the owning source; histograms over that source's elements; after every step |
| Styling, legend, labels | Ordinary layers selected by type or source; color by source in a stated order; a label per type is a layer |
| Algorithms | Type scope plus source chips; weight per source; mixed meanings blocked; runs record what they read |
| Layouts | Group by type, source or value; positions from a file where present |
| Timeline, map | A Roles block lists each source's time and location columns; merged axis; counts of unplaced nodes |
| Statistics | Counts per type and per source in the right panel |
| Data issues | Codes shown inline (repeated keys, empty keys, values that differ, missing columns) |
| Notes, sets | Keyed by id space and key; members left unbound are listed on remove and refresh |
| Undo | Every commit, removal and refresh is one step; a toast offers Undo |
| Several graphs | Picker in the panel header; a Project block shows what is shared |
| Save and export | Save popover per graph and per source; references fail visibly on reopen |

## Honest weaknesses

- **The panel is crowded.** At 320 px, an open source, an editor card and the Steps list do not
  fit together, so the reader scrolls. The panel has to be wider than today's 240 px.
- **Two sources side by side is cramped.** Field 1 and Field 2 are stacked slots, not two tables
  next to each other, so the reader sees a few sample values rather than whole rows. Judging a
  match from rows needs the table dock, opened by clicking a bucket.
- **Several surfaces at once.** A preview splits attention across card, canvas, inspector and table.
- **Step rows are actions, not saved steps.** Extract and merge each save two steps but show as one
  row. Reordering moves the pair, and the mapping to the saved file is not visible.
- **Value-only changes are hard to see.** A merge or refresh changes values more than shapes, so
  the counts carry most of the meaning.
- **One open card.** Two joins cannot be compared side by side; the reader commits one and
  previews the next.
