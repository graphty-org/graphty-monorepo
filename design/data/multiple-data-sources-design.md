# Multiple data sources: design

Status: design, 2026-11-16. Owner of the data model and every computation: graphty-element. Owner
of words, grouping and arrangement: the graphty app. Nothing here is built yet.

How graphty loads several files or feeds, splits one file into several kinds of node and edge,
joins sources, and shows, filters, styles, analyzes and lays out the result. It builds on the
requirements analysis (`design/data/multiple-data-sources-analysis.md`) and the recommended data
store (`design/data/data-store-options.md`).

Mock pages, one per phase (section 7): `design/data/multiple-data-sources-mocks/index.html` (open the file in a browser; the recommended option is `R-recommended/`, the other options are `A-panel/`, `B-workspace/` and `C-table/`).

---

## 1. Summary and recommendation

**The data model.** A source is the rows of one file, URL, feed, sample or derived table, kept as
read, plus a mapping saying what its columns are for. The graph is rebuilt from the sources by an
ordered list of join steps (add, merge nodes, values onto nodes, values onto edges, make edges); one
source may be read by several steps, which is how one flat file splits. The reader's edits are a
last source. So removing a source gives back the data without it, every value names its source, and
a refresh replays the steps.

**The two acts.** Pick a field in each of two sources, then "Make an edge" or "Merge 2 into 1";
every other case is an option of an act. A join is a draft drawn on the live canvas with counts over
every row; nothing changes until Commit, one undo step.

**The interface.** Panel-first, in today's shell: the shipped per-source sections, an inline draft
card per split, join, refresh or removal, and table dock tabs (Fields, Preview, one per source, one
per type). The table stays view-only.

**Conflicts.** When sources disagree on a value, the first source's value shows and the others are
kept; a rule per column and a pick per value, a reader edit, settle the rest (3.10).

**Copy or reference.** Each source is saved as a copy of its rows or a reference to its origin, an
option of graphty-element per source, copy by default (3.11); the app's Save dialog has one Copy /
Reference switch for all files and a gear popover for a per-file choice (7.16).

**Several graphs.** Joining every source gives one graph, the normal case. A project may also keep
separate graphs side by side, the first where version 2 puts it and later ones in the reserved
`graphs` member (section 6).

---

## 2. What the research says

Four surveys (academic work, fifteen graph applications, business intelligence and data-preparation
tools, and tools that split one file into types) are in section 4 of the requirements analysis.

---

## 3. The data model

Everything in this section belongs to graphty-element.

### 3.1 Terms

- **Source.** One loaded input: its rows as read (the copy), how it was obtained, and its mapping.
  A source's id is `src_` plus a ULID; the reader's edits are the source `reader`.
- **Mapping.** What the source's columns are for: whether rows are nodes, edges or both, the key
  column and its id space, the end columns and their spaces, and the weight, time and location
  roles. It is chosen per source at load. The label is not a role; it is a style layer.
- **Id space.** The namespace a key lives in. `12` in space `merchant` and `12` in space `device` are
  two nodes. Keys in one space meet: two sources naming `acct-7` in space `account` name one node.
- **Step.** One entry of the ordered join history, `{ op, source, ...choices }`.
- **Working graph.** The node and edge tables the steps build. Filters, styles, algorithms and
  layouts read it; nothing writes it except the build and the reader source.
- **Supplied** and **named.** A source supplied an element when one of its rows built it or gave it
  values. An edge end supplies the node it reaches unless some source's rows supply it (node rows, or values a step moved onto it), and
  then only names it; this is decided after the build, so load order never changes it. Every "by source" match
  matches supplied elements only. The reader source supplies only the nodes the reader added
  (`_source.loads: ["reader"]`, in space `source:reader`); its edits to other elements never change which source matches.
- **Staged source.** A source that no step reads. It is held and saved but not built.
- **Draft.** A proposed change to sources or steps, built beside the open graph, never applied until
  committed.

### 3.2 The build

The build folds the steps in list order over an empty working graph. A step sees every element the
earlier steps built and nothing after it. Then conversions run, then the reader source's operations
(remove, add, edit) in the order made. Filters come after the whole build, so no step reads a
filtered graph and no filter changes what a step matches.

**Dependence.** A step depends on every source it names: its `source`, `via`, `lookup` or `edges`. A `join.merge`
with `unmatchedFrom: "drop"` also depends on the sources that supplied its node 1s.
Removing a source removes every step that depends on it; holding a source (7.15) holds the same
steps. Every other step stays and is rebuilt, so the result is the data without that source. A
source no step names is not built, which is exactly what a staged source is; version 2 refuses such
a source on open, so keeping it changes a listed meaning (section 10, item 16).

**References.** A note, pin, set member, reader edit or saved run parameter names a node by
`{ space, key }` and an edge by `{ load, key }`, and binds through live keys and merge aliases on
every build. A change that removes a key or moves a node to another space or key leaves the
reference unbound: kept, listed as unbound (`W_REFERENCE_UNBOUND`), and bound again when a later
build brings the key back (Undo). No change rewrites references through a
re-key map.

### 3.3 What every step shares

**The rows a step reads.** `join.add` reads every table of its source through the source's mapping.
Every other step reads one table: `read.table`, else `nodes` for node steps and `edges` for edge
steps.

**Its own roles (`read`).** A step other than `join.add` may carry `read`: key and end roles for this
step only, spelled as a mapping spells them (section 10, item 2). A space is written whenever its
column is. A `read` that leaves out `weight` or `time` takes the source's role (3.9); `null` opts
out, and only Extract and Make an edge write it (`weight: null`, 4.3, 3.6). `read` lets one table be
read several ways: a flat file's edges once, and each entity named in it again.

**Column names.** A step reads columns by their working names. A column is renamed only in the
source mapping's existing member `renamed` (Rename, 4.4), which every step of the source reads.

**A step's name (`part`).** Each `join.edges` step carries `part`, a positive integer the element
mints when it writes the step: unique among the steps of its source, never reused after a step is
deleted, and never derived from a column name. The file keeps no counter, so the element mints one
above every `part` that a step of the source, a type rule, or a saved reference to its edges (notes, reader
edits, sets, pins, view layers, run scopes, run outputs, data issues) names. Node steps carry no `part`. `join.add` writes
plain edge keys and a `join.edges` step writes `<part>/<key>`, so adding, editing or deleting
another step never re-keys an existing edge. A type rule may name a `part`. Conformance cases: two
Make an edge steps (parts 1 and 2); delete the first, add another: part 3; save, reopen, and part
2's edge keys are unchanged. Delete part 2 with a note, or only an edge-level run's outputs, on its
edges, save, reopen, add a step: part 3, and the note or outputs stay unbound.

**Which value columns come along (`columns`).** The working columns a step brings besides its role
columns. Absent means every column; on `join.add`, every column that no other step of the same
source moves onto nodes, so moving a column never rewrites the add and deleting the move puts the
column back on the edges. `[]` means none (an edge that only connects). A refresh that
brings a column no step lists reports `W_COLUMN_UNUSED`; nothing adds it silently.

**Which rows (`rows`, `except`).** `rows: { column, values }` reads only rows whose cell is listed;
`except: { column, values }` reads every row except those. Values compare as exact strings after
Unicode normalization. `rows` is how one column holding two id systems splits (section 4);
`except` is how a reader excludes chosen keys from a merge after reviewing it (section 5.4).

**Repeated keys.** Within the step's table:

- For `join.add`, the source's `duplicateIds` decides, unless the step carries its own
  `duplicateIds`.
- For every other step, the step's `repeated` (`first`, `last`, or `both` on `join.edges` only) or
  `aggregate` (count, sum, min, max, mean, first, last, list) decides. `first` is the default on node
  steps (`join.node-values`, `join.merge`); on edge-making steps an absent `repeated` leaves repeated
  pairs to the graph's `repeatedEdges`, and a repeated edge key raises `E_EDGE_KEY_COLLISION`
  (section 10 item 9; 3.4; 3.6).
- `join.merge` is the exception: every node 2 whose field 2 names a node 1 folds in, and group sizes
  are reported; `repeated` and `aggregate` decide only which values the merged node takes. When
  field 2 is node 2's key, the compiled add carries `duplicateIds: merge`, so repeated rows reach the
  merge.

An act never writes `source.settings`, so deleting its steps gives back the data before it. A key
another source supplied is a meeting, never a repeat. Two steps of the same source writing one
working column on one element are a repeat too: the later step's `repeated` or `aggregate` decides,
and rows that differ are counted. The clash rule below applies only between different sources, so a
source has one own value per cell.

**Clashes.** Cells match by working column name, so `holder_name` meets `holder` only after a
Rename. When a step writes a value into a cell an earlier step of another source filled, and the
two differ, the step's `clash` rule for that column decides (3.10): `keep`, the default, keeps the
held value, and `both` keeps it and writes the incoming value to a new column
`<column> (<source id>)` (today's element names it `<column> (<table name>)`). Under `both` the
clash column exists for every column the step writes that another source also fills, even when
nothing differs, so a refresh never deletes a column a saved layer reads. Every clash is counted
and kept in the provenance. The element reports each clash column as `{ column, base, source }`;
the app labels it with the source's name and badge.

### 3.4 The five steps

| Step               | Reads                                                                                              | Does                                                                                                                                                                                                                                           | Unmatched and repeated cases                                                                                                                                                                                                                                                      | Choices                                                                                                                              |
| ------------------ | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `join.add`         | Every table of the source, through its mapping                                                     | A node per distinct key; an edge per edge row, keyed `{ load: <source id>, key }`                                                                                                                                                              | Edge ends naming no node: `settings.unmatched` (`add` a node, or `leave-out`); repeated keys: `duplicateIds` (the step's, else the source's); parallel edges: the graph's `repeatedEdges`                                                                                         | `clash`, `columns`, `duplicateIds`                                                                                                   |
| `join.merge`       | Source 2's node rows, which an earlier step of the same source built                               | Each node 2 folds into the node 1 its field names: node 1 keeps its space, key, type and position and takes node 2's edges, supplying sources and values (by `clash`); node 2's key becomes an alias of node 1; node 2's type stays in lineage | Names nothing: `unmatchedFrom` (`keep` node 2 as it is, default; or `drop` it and its edges). Names several nodes: never merged, counted as fan-out. Several node 2s into one node 1: all merge, group sizes reported; `repeated` / `aggregate` pick only the merged values (3.3) | `read`, `via`, `lookup`, `mapping`, `clash`, `repeated`, `unmatchedFrom`, `rows`, `except`                                           |
| `join.node-values` | One table's rows; builds no node from a row                                                        | Writes a row's `columns` onto the node its key names                                                                                                                                                                                           | Rows matching nothing: `unmatchedRows` (`leave-out`, default, or `add`). Several rows, one node: `repeated` or `aggregate`, rows that differ counted                                                                                                                              | `read`, `via`, `lookup`, `mapping`, `clash`, `repeated`, `aggregate`, `names`, `unmatchedRows`, `columns`, `rows`, `except`          |
| `join.edge-values` | As above; `read.edgeId` matched against the full keys of the edges one named source made (`edges`) | Writes values onto existing edges; never makes an edge                                                                                                                                                                                         | Rows matching nothing are left out and counted                                                                                                                                                                                                                                    | As above, plus `edges`                                                                                                               |
| `join.edges`       | One table's rows; each row one edge                                                                | An edge from the row's `source` cell (in `sourceSpace`) to its `target` cell (in `targetSpace`), keyed `<part>/<key>`                                                                                                                          | An end naming no node: the step's `unmatchedRows` (`add` or `leave-out`; absent means `settings.unmatched`). A translated end naming several nodes: no edge, counted as fan-out. Two rows, one pair: `repeated` or `aggregate`, else `repeatedEdges`                              | `read`, `part`, `via`, `lookup`, `mapping`, `viaEnd`, `repeated`, `aggregate`, `names`, `unmatchedRows`, `columns`, `rows`, `except` |

Merge is a fold after an add, not a second add, because the owner's gesture names two existing
nodes: deleting the step brings both back with their own edges. The alias keeps references to node
2 bound (3.2) and is computed each build, never saved.

### 3.5 Matching on a field that is not a key

A key is always matched by value within a space. To match "field 1 of source 1" when field 1 is not
source 1's key, the step uses source 1's own rows as a mapping table: `via: <source 1>` with
`mapping.columns: [field 1, source 1's key column]`. The incoming value is translated to source 1's
key, then looked up in source 1's space; that lookup resolves merge aliases made by earlier steps,
as references do (3.2), and a key and an alias that reach the same node count as one match. The match reads rows as read, never built values, so no
clash choice or earlier step can change what a step matches.

A value whose source 1 rows give more than one key is never resolved by row order (rows that
repeat one key are one match): neither act uses it, and both
count it as fan-out. Today's `JoinChoices.mapping.many` (`"first"` by default, or `"list"`)
resolves such a value by row order; it is removed, and its name reserved (section 11). When `via`
is source 1's own rows (the field-to-field gesture), a value missing from field 1 is unmatched and
counted in "only in 2"; it is never looked up as a raw key, so employee `4321` never meets person id
`4321`. A separate id-mapping file (gene symbol to Ensembl id) works the same way through `via` or
`lookup`; only there does a key the mapping lacks pass through as it is, counted as unmapped.

### 3.6 The owner's two acts, compiled to steps

The app never writes steps by hand. It hands the element two fields and an act; the element
compiles the steps and returns them in the draft, where the reader can see them. The key-overlap
question (5.5) never arises for a join.

**Merge 2 into 1.**

1. If source 2 is staged, the element first writes `join.add` of source 2 in a space of its own
   (`source:<id>`), whatever the staged section's Space says, so that the merge step alone joins
   node 1 and node 2, and `except`, Only 2 and aliases apply to every match. Its nodes take the
   staged section's Type, else node 1's. Its edge ends follow its nodes as under Keep separate (5.5).
2. Then `join.merge`, with `read` naming field 2 and node 1's space, plus `via` source 1 when field 1
   is not source 1's key (then the lookup is 3.5's, in source 1's space). "Only 2: Drop" sets `unmatchedFrom: "drop"`;
   removing source 1 then removes the merge step and source 2 comes back as its own Add. Conformance
   case: Key merge, Only 2 Drop, remove source 1, and source 2's nodes stay.
3. Under Only 2 Keep, when field 1 is node 1's key, each kept node 2 moves into node 1's space,
   keyed by its field 2 value, and its former
   space and key become its alias, so references stay bound. A later source naming that key meets
   it, and removing source 1 leaves it in place.
4. These stay in `source:<id>`: excluded rows, node 2s with an empty field 2, two kept node 2s
   sharing a field 2 value (counted as repeated keys), and every node 2 of a `via` match.

**Make an edge.**

1. If source 2 is staged, the element first writes `join.add` of source 2 in `source:<id>`, or in
   the staged section's Space when the reader picked one. A picked Space equal to node 1's is
   refused with `E_JOIN_SPACE_SAME`, since the add would merge matches before the edge step and turn
   them into self-loops. Its nodes take the staged section's Type, else the default type, and its
   edge ends follow them (5.5).
2. Then `join.edges` reading source 2's node rows, with one end the row's own key and the other
   field 2 in node 1's space (through `via`, with `viaEnd` naming node 1's end, when field 1 is not
   source 1's key), and `read.weight: null`. Each edge is keyed `<part>/<node 2 key>`, so a refresh never re-keys an
   unchanged row; a row with an empty node 2 key is keyless, and repeated node 2 keys follow the
   step's `repeated`, else `E_EDGE_KEY_COLLISION`. Conformance case: Make an edge, note one of its
   edges, refresh source 2 with one other row changed, and the note stays bound.

A field 2 value that names no node 1 makes no edge and no node: the compiled step carries
`unmatchedRows: "leave-out"`, and the row is counted in "only in 2". The edge runs from node 1 to
node 2; the card's direction toggle (5.2) reverses it. The card's Edge type field writes `edgeType`,
which the element compiles into a type rule naming the step's `part`; left empty, the edges take
the default type.

The space either act writes for a staged source belongs to the act: deleting the last step that
reads the source sets its node space, and the end spaces that followed it, back to the proposal it
had when staged (5.1), so a later Add meets keys as it would have.

"Field 1 is node 1's key" also covers the Key entry (5.2): `graphty.key` in node 1's space, offered
whoever supplied or only named the nodes, matched by a plain lookup in the space with no `via`.

A source 2 with no node rows (a second bank's transaction file) cannot take either act: the card
disables both with `E_STEP_NEEDS_NODES`, and the file joins through Add, with each end's Space
picker and its "meets N" count (5.1), so only on node keys (section 11).

### 3.7 Types

A type is declared, never guessed: a registry entry `{ name, kind, plainName, rules, schema }`
whose rules say which rows or ends of which source carry it. A rule may name a `column` and
`values` (type by value), an `end`, and, new here, a `part` (3.3).

For now, every node and every edge holds exactly one type, read as `graphty.type`; an element no
rule types takes the default type. Several types per element is a later expansion (section 11): the
saved node-link graph writes version 2's plural `graphty.types` with at most one item (section 10,
item 24), so it can be added without breaking files. When two rules of one source match one row, a rule with a column and
values wins over the source's whole-source or whole-end rule, which acts as Others; among those,
the first in registry order wins. When two steps would give one node different types (keys of two sources
meeting in a space, or a merge across types), the first step in build order sets it. The other type
stays in the node's lineage (3.8), and the preview counts such nodes.

**Style by type.** Declaring a type writes no style. The new `session.styles.byType({ name,
palette? })` is a shortcut for one ordinary row, written through the existing `styles.addRow` with
target `"both"` (a row pairs a node layer, color and shape, with an edge layer, color, since a
layer paints one kind), and returns the existing `Run<RowParts>` as one undo step. Its bindings
on `graphty.type` use the existing `map` scale with one explicit entry per type the registry
holds at that moment, in registry order from `palette` (default: the element's categorical
palette), and `unmapped: "skip"`, so a type declared later is left to the layers beneath. The app
passes `name`, the words the reader sees, for both layers. Each kind is settled on its own: where
a shown layer of that kind colors by a map on `graphty.type`, the topmost such layer gets the active graph's
missing types appended to its map with the palette's unused colors; only with no such layer does that kind get
a new layer (target `"nodes"` or `"edges"`). One undo step; no listed type changes color. A type
left when the palette runs out stays unmapped and is reported, `W_PALETTE_SHORT { kind, types }`;
a longer `palette` covers it. The row names only types, so it is saved in the project style (section 10).

**The Types block** lists node types and edge types. Each type row has a checkbox and Select.
Unchecking a type writes an ordinary graph-wide filter, a value condition on `graphty.type`, saved
with the view's filter; no layer is involved.

**Type swatches.** Outside the canvas (Types and Parts blocks, chips, header bands, dock tabs,
inspector), a type's swatch is the color reported for that value among the swatches of the topmost
categorical color block whose `field.path` is `graphty.type` in `styles.legend()`. With no such swatch, the app shows a plain badge. No rule tests a layer's name, and the app keeps no type palette.

### 3.8 Provenance and per-source values

Nothing is stored per value. The build keeps, per step, which row built or reached which element;
everything below is computed on demand from that and the copies.

- `data.lineage(ref)`: supplying sources in step order, sources that only named it, each step that
  touched it with its rows, merge aliases (with a merged node 2's type), and the reader operations
  that changed it.
- `data.values(ref, column)`: every source's value for the cell in precedence order, each with its
  source, step and row; the shown value and where it came from (`reader`, a conversion, a step, or a rule's computed
  value, 3.10);
  and whether sources disagree.
- `data.cell(ref, column)`: `value` whenever a shown value exists, whatever its origin, with
  `edited: true` when it comes from the reader source; else `empty` (a supplying source has the
  column, the cell is empty) or `not-carried` (no supplying source has the column).

**The shown value.** A reader edit wins; else the step's `clash`; else step order, then row order.
A reader edit or Use to a column that a type rule, a role (key, end, edge id, weight, time,
location) or a step's `read` or `mapping` of the element's supplying source reads is refused with
`E_EDIT_ROLE_COLUMN { column }`; such a value changes only through a draft. Use and a pick may
write a time or location column (a typed edit may not); the role follows (3.9).

**An edge reduced from several rows** (`repeated` or `repeatedEdges`, within one step or across
sources) is supplied by each of their sources: `_source.loads` lists them in step order, its key
and `graphty.load` are the first row's (but a `join.edges` step that reduces to one edge per end
pair keys it `<part>/<from key>|<to key>`, each key with `\` and `|` escaped as `\\` and `\|`, so removing or re-sorting rows never re-keys it), the `source` leaf matches it for any of them, and every
contributing row's `{ load, key }` is an alias of it. Its `graphty.weight` is the reduced value;
its `graphty.time` spans its rows, from the earliest start to the latest end.
Edges of different types are never reduced into one. Repeats whose weight meanings differ are
reduced only by `first` or `last`, keeping that row's weight and meaning, never by a combining rule.
Conformance cases: pairs `gi|7` to `sp|F` and `gi|7|sp` to `F` stay two edges; T and B each have an edge acct-7 to m-3, `repeatedEdges: "sum"`; the `source`
leaf for B holds it, with the summed weight.

**A source's own value.** A condition scoped to one source (a source section's filter, its
histograms, `attributes({ source })`) reads the reader's edit to the cell when one exists, else
that source's own value (its entry in `data.values`, after the column's conversions, which also
apply to its clash columns), or "not carried"; never another source's shown value. A clash column
is listed in its source's section.

A source section's filter (today's condition with its `source` member, no spelling change) judges
only that source's elements that carry the column; the rest pass. What it hides is hidden for the
whole graph.

### 3.9 Scopes and readable paths

| Form                                                     | Kind                                                                                          | Meaning                                                                                                                                                                                                                                                |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `{ types: [...] }`                                       | Scope (frozen in the save format; new to the element)                                         | Nodes of the listed types and the edges between them (induced, as scopes work today)                                                                                                                                                                   |
| `{ define }` holding the leaf `source { sources, side }` | Scope and leaf (frozen; the leaf exists today, `RuleTree` kind `source`)                      | The elements the listed sources supplied (3.1); `side` `nodes` keeps their nodes and the edges between them, `edges` only their edges; as a scope, `edges` holds those edges and their end nodes and no other edge, the one exception to induced edges |
| `_source.loads`                                          | Readable path (frozen member, newly readable)                                                 | Supplying sources in step order (the edge sources, for a node no rows supply)                                                                                                                                                                          |
| `graphty.type`, `graphty.load`                           | Readable path (new; the save format already writes `graphty.load` on edges)                   | The element's one type (3.7); the first entry of `_source.loads`                                                                                                                                                                                       |
| `graphty.space`, `graphty.key`                           | Readable path (new)                                                                           | The element's record key                                                                                                                                                                                                                               |
| `graphty.time`, `graphty.weight`                         | Readable path (new; the import already names its exact-weight shadow column `graphty.weight`) | The resolved time and an edge's own weight, never rescaled, with a meaning per edge (roles, below)                                                                                                                                                     |
| `graphty.draft`                                          | Calculated value                                                                              | `new`, `changed`, `merged`, `removed` or `unchanged` while a draft is displayed; never saved, but the draft row reads it (5.3), so its spellings are (section 10, item 12)                                                                             |

**Roles.** Weight, time and location are members of each source's mapping, chosen when it loads
(today's per-load `TableMapping` members `weight`, `weightMeaning`, `time` and `timeUnit`, the new
`timeEnd`, `timeSpells` and `timeParseZone`, plus a location in today's forms). One rule covers all three:

- A role is read from its source's own rows, in that source's unit.
- An edge's weight comes only from the step that made it (its `read.weight`, else its source's
  role); `join.edge-values` never supplies one (a run's `weight` option reads such a column, 8.6).
- An element's time and location come whole from the source whose value the role column shows (by
  its rule or a pick); for a computed value (`mean`), or sources reading the role from different
  columns, the first supplying source in step order with a complete value (a start time; a location
  by today's order: pair, then coordinates, then place). That source also gives the end and spells.
- The results are the readable paths `graphty.time` and `graphty.weight` and each node's resolved
  location. The timeline, the map, Analyze and layouts read those, never a role setting.
- Today's graph-wide `data.knownFields` settings (`edgeWeightPath`, `edgeWeightMeaning`, the time
  path, unit, end, spells and parse zone settings, the location paths and `nodeLocationRole`) and their element
  attributes become views of the roles. A one-source graph reads and writes them as that source's
  roles. A setting written while no source is built is kept, and becomes the role of each source
  loaded afterward that carries the column. Only built sources that carry the named column count,
  and of those only the ones that can carry the role: those that make edges for weight, those
  whose mapping has it for time and location (all of them, if none has it). With several, a setter that names no source (`data.setRole` without its new
  optional `source`, `time.setField`, the settings) is refused with `E_ROLE_TARGET_AMBIGUOUS
{ sources }`, and a getter (the settings, `data.loadedWeight()`) returns a value only when every
  one agrees, else null. `time.field` reports `graphty.time` while any built source has a
  time role, so the Timeline command (T) stays shown. Staged sources never count.
- `nodeLabelPath` is removed (version 2 gives it no saved home): `data.name`, result labels and
  the inspector title show the key, and a label is a label layer (8.5).

### 3.10 Conflicts between sources

A conflict is a cell, one column of one element, where two or more supplying sources hold different
values. An empty held cell is filled by the incoming value and is no conflict. Whatever shows, every
source's value stays readable through `data.values` (3.8). As in data fusion (Bleiholder and
Naumann, 2008) and the master-data tools (Talend, Informatica, OpenRefine, Wikidata): a rule per
column, a decision per value for the exceptions, every losing value kept.

**Rules per column.** A step's `clash` is one rule for every column it writes, or rules keyed by
working column name with `"*"` for the rest: `{ "*": "keep", "amount": "max" }`.

| Rule             | Shown value                                                       | Fits                                            |
| ---------------- | ----------------------------------------------------------------- | ----------------------------------------------- |
| `keep` (default) | The held value: the first source in step order                    | Every column                                    |
| `overwrite`      | The incoming value                                                | Every column                                    |
| `both`           | The held value; the incoming value goes to its clash column (3.3) | Every column                                    |
| `min`, `max`     | The smallest or largest of the sources' values                    | Numbers and dates                               |
| `mean`           | The mean of the sources' values, marked computed in `data.values` | Numbers                                         |
| `vote`           | The value most sources hold; a tie keeps the held value           | Every column, useful with three or more sources |

`min`, `max`, `mean` and `vote` read every supplying source's value for the cell up to and including
the step, so the result never depends on which pair met first. Choosing a numeric rule for a column
holding a value that is not a number or date is refused with `E_CLASH_RULE_TYPE { step, column,
rule }`; when a later refresh brings such a value, that cell keeps the held value and is counted.

**The conflict report.** Each build reports, per step and column, `W_VALUES_DIFFER { step, column,
count, rule, decided }`, `decided` counting the cells a reader decision settles. `data.conflicts({
step?, column?, source?, only?, offset, limit })` lists the cells: `{ ref, column, values: [{ source,
value }], shown, by }`, where `by` is the rule or `reader` and `only` is `open` or `decided`; a
draft's `preview.rows` gives them for its bucket `values-differ`.

**Reader decisions.** Picking one source's value for a cell writes an ordinary reader edit (3.8) with
one new member, `picked`: the source whose value it took. Use in the inspector writes the same edit;
a typed value has no `picked`. A rule is never a reader edit: it belongs to its step.

- **Preview and commit.** `draft.pick(ref, column, source)` and `draft.pickAll({ step, column,
source, only })` hold picks in the draft; they commit with it as one undo step, and `draft.undo()`
  takes one back before then. After commit, each pick or batch pick is one undo step, and Reader
  edits (R) lists and removes them (7.7).
- **Refresh** recomputes rules, and checks decisions as Git's three-way merge does. A typed edit
  is checked against its `was` (7.12); a pick against its picked source's value: unchanged, it
  applies silently whatever the others did; changed, `W_EDIT_SOURCE_CHANGED` carries `picked`, and
  the card offers **Follow** (take the new value), Keep edit (the value stays, now the reader's own,
  `picked` removed) and Drop edit.
- **Remove a source.** Rules recompute over the sources left, and a cell left with one source is no
  conflict. A pick of the removed source's value stays as the reader's value, as Use does (7.9),
  and the removal preview lists it.
- **Save.** Rules are saved in their steps and decisions in the reader source; the report is
  computed on every build and never saved.

### 3.11 Copy or reference

Each source is saved either as a copy, its rows embedded in the save file, or as a reference: where
to read it again, plus its copy id so a changed origin is detected. This is a per-source option of
graphty-element: `ImportOptions.copy` and `data.setCopy(source, "copy" | "reference")`, read back by
`session.copies()`, whose entry carries `refused: { code: "W_SOURCE_NO_PATH", params: { source } }`
when Reference would be refused (below). The default is `"copy"`, as in version 2, since only a copy opens anywhere on its
own. What a reference names:

- a URL or network source: its URL;
- a sample: its dataset and version;
- a file: a locator the host passes with the input, either `{ path }` (absolute, in the host's terms)
  or `{ handle }` (a File System Access file handle). A handle cannot be written into a file: the
  element keeps it in the browser's storage, keyed by source and copy id; the saved source has no `path`;
- derived rows (`nodeData` / `edgeData`), pasted rows and the reader source: nothing.

Reference for a source with nothing to name, or with more than one table (7.2), is refused with
`W_SOURCE_NO_PATH { source }`, and the copy is kept, also at save time.

- **Save** writes each source by its choice; a held source (7.15) is written back as read. Every
  `path`, also one written back as read (6.2), is resolved against the folder the file was opened
  from and written relative to `ProjectSaveOptions.location`, the project file's folder; with no
  location, or a file outside it, the copy is kept (`W_SOURCE_NO_PATH`): an inactive graph is built
  to embed it, and a held source, which has no rows, is written with no `path`, so reopen asks for
  the file. Conformance case: a second graph references a file; save, reopen, save to another
  folder without activating it, reopen there, and it builds.
- **Reopen** resolves every file source's path, copy or reference, against the opened file's
  location; a copy whose file is not there keeps its rows and shows Replace only (7.12). It reads a
  reference again: a URL is fetched, a path is read, a sample is fetched again by dataset and version, a handle is read from the browser's
  storage; opening only checks its permission and never prompts, so one that needs permission opens
  held (`needs-permission`), the graph is built without it, and Refresh asks during that click.
  When none is available (a handle saved in another browser), the load plan lists the source as
  needing a file, as version 2 does, and the app asks the reader to pick it. A reference whose
  origin is missing opens held (`not-found`); one whose rows changed opens held (`copy-changed`)
  until Refresh (7.15). A picked file is checked the same way.
- **Export** always writes rows, whatever the choice (8.10).

---

## 4. Splitting one file

### 4.1 The cases

The rule: what a column is for lives in a mapping (the source's, or a step's `read`); a second kind
of element from the same rows is a second step over the same source.

| Case                                                                                                                  | How                                                                                                                                                      |
| --------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A node file with a type column (`kind` is `person` or `company`)                                                      | Type rules with `column` and `values`                                                                                                                    |
| An edge file whose target end is a merchant                                                                           | A type rule with `end`                                                                                                                                   |
| An end type decided per row (`counterparty_kind`)                                                                     | `end` rules with `column` and `values`                                                                                                                   |
| A flat file, each row an edge between two entities with attributes (`account_id`, `account_name`, `merchant_id`, ...) | `join.add` reads the edge with its own `columns`; one `join.node-values` per entity moves its attributes; repeats merge by key, differing values counted |
| A node per row with an edge to each entity it names                                                                   | `join.add` makes the row nodes; one `join.edges` per named entity                                                                                        |
| A row naming three or more entities                                                                                   | One `join.edges` per pair the reader declares; nothing else is linked                                                                                    |
| One column holding two colliding id systems (merchant 12, device 12)                                                  | One step per id system, each with `rows` and its own space                                                                                               |
| JSON with several collections, a workbook with several sheets                                                         | One source per collection from the same bytes (`pointer` or `sheet`), refreshed together                                                                 |

A flat file stays one source, since one source per entity would store its rows several times.

### 4.2 Worked example

`transactions.csv` has `txn_id, account_id, account_name, merchant_id, merchant_name, category,
amount, time`. The mapping reads each row as an edge from `account_id` (space `account`) to
`merchant_id` (space `merchant`), weight `amount`, time `time`. Moving the names onto the right
nodes compiles to:

```jsonc
"joins": [
  { "op": "join.add", "source": "src_T" },
  { "op": "join.node-values", "source": "src_T",
    "read": { "table": "edges", "key": "account_id", "space": "account" },
    "columns": ["account_name"] },
  { "op": "join.node-values", "source": "src_T",
    "read": { "table": "edges", "key": "merchant_id", "space": "merchant" },
    "columns": ["merchant_name", "category"] }
]
```

A payments file whose `counterparty_id` holds merchants and devices splits with two `join.edges`
steps (parts 1 and 2): `rows: { column: "counterparty_kind", values: ["merchant"] }` in space
`merchant`, and the same with `"device"` in space `device`. A row whose kind is neither is read by
no step and is listed in the source's rows with the reason `no-step`.

### 4.3 What the element offers

Two operations on a draft, each compiling to the steps and type rules above as one preview, and
each writing its own steps:

- `draft.extract(source, { column, space, type, edgeType, columns, from })`: nodes from a column's values, a
  `join.edges` step (a new `part`, `columns: []`, `repeated: "first"`, `read.weight: null`) making one edge per pair
  from the row's own node (or the end `from` names; on an edge source, absent means the `source`
  end, the only one the interface uses) to each, a type rule `{ source, part, end: "target" }`,
  with `edgeType` a type rule `{ source, part }` for its edges, and, with `columns`, a `join.node-values` step moving those columns onto the new nodes.
- `draft.moveColumns(source, { columns, to })`: one `join.node-values` step; `to` is `"source"`,
  `"target"` or `{ column, space }`.

An empty key or end never becomes a node; it is left out and counted. Only a mapping with no key
column makes keyless rows (section 10, item 26). Placeholders (`null`, `N/A`)
are the per-source parse option `missing`. A key or end value held by more than 5% of rows reports
`W_VALUE_HUB`, since an unlisted placeholder becomes one hub node.

### 4.4 What the reader sees

The source's section shows a "goes to" chip on every column: Edge value, Value on <type>, a node
type's key, Edge id, or Not used. A column's menu offers Edge value, Value on <type>, Edge id (on a
source whose rows are edges), Rename, Value type (today's `data.setType`), issue fixes, Extract nodes (X), Type by value, and Not used. Rename
is for value columns: a column 3.8 guards is refused with `E_EDIT_ROLE_COLUMN`. It writes the
source mapping's `renamed` for that table, and the chip shows the new name. The source's own
references (its section's filters, its steps' `columns` and `clash` rule keys, reader edits on elements it supplied
unless another source of the element carries the old name) always move; the graph-wide references that today's `data.renameColumn` moves (layer
selectors and bindings, the filter, the time window, the declaration, value names, the hidden flag)
move only when no other source still carries the old name (every graph's sources count for a
project style layer or value label), and otherwise stay, reading the other
sources' column. A name another source already carries is allowed, since that is how parallel
columns meet; a name the same table of the same source already carries is refused with today's
`E_BAD_COMMAND` (`name-taken`). It is one
undo step, and the commit lists every reference that moved or was left matching nothing. While the
split is a draft:

- a **Parts** block in the section lists one row per resulting type: type, key column, count, and a
  "new" tag for a type this draft adds, with an issue mark when the part is incomplete;
- a **Type rules** block lists the rules, with "+ Rule";
- the table dock opens on its **Preview** tab: nodes per type and edges per edge type with columns
  Nodes, Edges and Change, then an **Issues** list (empty key, rows of one key that differ, a key or
  end value held by an outsized share of rows, with its count);
- the dock's tab for this source draws bands over the column headers, one per type a column lands on,
  colored by that type's swatch (3.7) or plain. The bands only reflect the chips; they are not handles.

Commit is one undo step (5.6). A split that moves a
committed source's nodes to other spaces (end types declared on a first file drawn in
`source:<source id>`, where one space becomes two) follows the reference rule (3.2): references to
the old nodes unbind and are listed in the split's preview, and Undo binds them again.

---

## 5. Joining, preview and the key-overlap question

### 5.1 A second source arrives staged

A second source is staged: held, shown in its own dashed section, never drawn, never matched, never
preselected. Its section declares what its rows are and its key, as for a first source, and shows
counts (rows, distinct keys, repeated keys). It offers two buttons, neither preselected:

- **Join (J)**: opens the join card with this source as source 2.
- **Add (Shift+D)**: adds the source with no join (`join.add` alone). If its node keys meet keys already
  in the graph in the same space, the key-overlap question (5.5) appears first.

A third button, **Replace <name>**, appears when the staged file's name matches a committed
source's, and opens the replace card (`draft.replace`) over it, since Add would make every
unchanged edge a parallel copy. A committed source's menu also offers Replace, which takes a file,
URL or staged source of any name.

The staged section's Space picker starts unset (the element's proposed space for Add). Make an edge
uses it only when the reader picks one; Merge ignores it (3.6). Each edge end shows its space picker with a "meets N" count.

A staged source is discarded only with Remove in its section menu (one undo step; Esc never
discards it), and survives save and reopen (section 10, item 16). Picking a Type for its key or
either edge end writes its whole-source or end rule `{ source, end }` at once (nothing builds while staged), so every Type picked is saved; its saved space
is only a proposal, so after reopen Add asks the key-overlap question again.

### 5.2 Pick fields, then the act

The join card opens from the staged section, from "Join +" in the Sources header (shown once two or
more sources exist), or from the inspector of a selected node or type ("Join (J)", which fills Field
1's source and type). It holds:

1. **Field 1**, existing nodes: source, type, field, and a few sample values.
2. A swap button, disabled while Field 2's source is staged, since the acts add only a staged
   source 2 (3.6).
3. **Field 2**, incoming: source, field, sample values.
4. **The act**: Make an edge, or Merge 2 into 1. Neither is selected until the reader picks one.
   It is an ordinary radio group: arrow keys move between the two acts and Tab leaves the group.
   Make an edge shows Edge type and, beside it, a direction toggle (1->2, the default, or 2->1),
   which is separate from the swap button.

Six live counts appear once both fields are picked: matched, only in 1, only in 2, keys repeated in
1, keys repeated in 2, and a text-versus-number mismatch, from hashing the two columns with no
build. Beside them, **Ignore case** and **Ignore spaces** (both off) set the step's `ignoreCase` and
`ignoreSpaces`; while off, the counts show how many more rows would match with each on.

Field 1 may name a column of any source with node rows that supplied node 1 (matched through that source's rows,
3.5), or **Key**, node 1's own key in its space, which also reaches nodes an edge list only named.

Opening the card also opens the dock's **Fields** tab: the two field profiles side by side (kind,
valid, empty, distinct, samples) and a value-overlap list (value, count in 1, count in 2),
filterable to Matched, Only 1 or Only 2.

### 5.3 The preview

Preview (Shift+P) builds the draft. The card shows buckets, each counted over every row:

| Bucket                     | Meaning                                                                                       |
| -------------------------- | --------------------------------------------------------------------------------------------- |
| Merged                     | Node 2s that fold into a node 1 (Merge)                                                       |
| Type differs               | Merged node 2s whose type differs from node 1's; node 1's type is kept (3.7)                  |
| New                        | Nodes and edges the draft adds, per type                                                      |
| Untouched                  | Node 1s no row reached (as only 1, below)                                                     |
| Named only in 2            | Nodes source 2's edges name but its node rows lack; a Merge leaves them unmerged (section 11) |
| Values differ              | Cells where the incoming value differs from the held one, per column                          |
| Repeated keys              | Keys on either side held by more than one row                                                 |
| Fan-out                    | Rows naming more than one node; they merge nothing and make no edge                           |
| Largest group              | Merged group sizes, largest first (catches transitive blow-up)                                |
| Parallel edges, self-loops | Made by the draft                                                                             |
| Ends meet, ends missing    | Edge ends naming an existing node, per space; ends naming none                                |

Choices sit beside the counts they change:

- **Values differ**: one row per column with its count, decided count and a rule menu (Keep 1,
  Use 2, Both; Min, Max and Mean on number and date columns; Vote). Keep 1 is the default (3.10).
- **Repeats**: First / Last, or an aggregate. On a Merge it picks only the merged node's
  values, since every repeat folds in (3.3).
- **Only 2**: Keep / Drop.

On the canvas, the draft is drawn with one ordinary style row reading `graphty.draft`, a node part
and an edge part as Selected and Hovered are: a ring for merged nodes and dashed for new elements.
A **Before / After (B)** chip over the canvas switches
between the committed graph and the draft; After omits elements the commit would remove (the card
counts them), so the row only highlights. It is a default row like Hovered and Selected, written
with the other starting rows when the consumer turns `startingRows` on, matching nothing outside a
displayed draft.

### 5.4 Drill-down and exclusion

Clicking a bucket opens the dock's **Preview** tab as a diff grouped by bucket: Changed only / All,
held and incoming values side by side, rows tinted added, changed or removed, and a From chip column. The diff is view-only. The reader can select
rows in it, and the card shows **Exclude selected (n)**; pressing it adds those keys to the card's
excluded list (shown in the card, removable), which compiles to the step's `except`. An excluded
row stays as its own node 2 (or is dropped with Only 2 Drop); it is not merged.

Clicking a Values differ row opens the same tab on that column: one row per cell with the element,
each source's value, the shown value and R for a decided cell, filtered All / Open / Decided. With
rows selected, the card shows **Pick 1 (n)** and **Pick 2 (n)**, one per source in the cells, and
**Clear picks (n)**; selecting every filtered row and pressing one is the batch pick. Picks are reader
edits held in the draft (3.10). Configuration stays in the panel; the table only shows and selects.

### 5.5 The key-overlap question

The settled data-store rule: only the node-key column of a `join.add` asks. Edge ends, and the
merge and values steps, name existing keys on purpose and keep the space the reader declared;
meeting keys there is normal and never asks. So the question arises only for Add (Shift+D) of a source
whose node keys meet nodes in the same space that another source's node rows built or the reader added
(nodes only edge ends built, even with values a split moved, never ask), and only when the reader has not
explicitly chosen that space in the picker (choosing it counts as Merge).

The element reports it per space (`W_SPACE_OVERLAP`, with the count and the other sources). The
card asks "Same <type>?" with the count (1,175 of 1,240): **Merge** (one space) or **Keep separate**
(the new source gets its own space), and blocks Commit until it is answered. An API caller that does
not choose gets keep-separate and the warning. In a source with node rows, an edge end
whose space is the node key's proposed space follows the answer, so Keep separate moves its nodes
and edges together. Conformance case: accounts plus transactions in one source meeting bank A's
keys, Keep separate: no edge of the source ends on a bank A node.

### 5.6 Commit

**One preview for every data change.** A join, split, refresh, replace, source removal, step edit or
delete, and removing a reader edit are all drafts, and `draft.preview()` describes each the same
way: the difference between the committed build and the draft's build. It lists the nodes, edges
and values added, removed and changed, per step and per supplying source (including other sources'
nodes that drop to named-only, values that lose their only source, and the rows no step reads, reason `no-step`, with the change from the committed count), each step's join buckets
with the change from its committed counts, the steps removed or held (`W_STEP_REMOVED`), the saved
references that would unbind (`W_REFERENCE_UNBOUND`, 3.2) and the filters that would be held
(`W_FILTER_HELD`, 8.4), each reader edit's state (applies, unbound, or `W_EDIT_SOURCE_CHANGED`) and sources left staged. Layers are not listed: a layer that matches nothing shows a 0 count in the
legend. A data change made without a card (Expand, Load more, Collapse, the reader's direct edits)
returns the same description as its report, and Steps shows the new counts.

Commit (Enter) writes the draft as one undo step: the sources, steps, types and, for a refresh's
Keep unbound, Keep edit and Drop choices, the reader source. Cancel (Esc) drops it. Each saved step the commit
wrote appears as a row in Steps.

A draft is never saved: Save writes the committed state and leaves the card open. Switching graphs,
reopening or closing with a card open asks Commit, Discard or Cancel. While a draft is open, a data
write (sources, steps, types, reader edits, the network ledger), `session.undo()` or `redo()`
outside it is refused with `E_DRAFT_OPEN`, except changes to the mapping, Space or Type of the
staged source the draft adds, and to the mapping (including `renamed`) and type rules of the source
it splits or refreshes, which belong to the draft and rebuild its preview; view, style, filter, selection, set and note writes go
ahead. The app maps Mod+Z to `draft.undo()` while its card is open, and asks Commit, Discard or
Cancel when a reader edit meets `E_DRAFT_OPEN`. Every run reads the committed
graph, never the After view.

---

## 6. Several graphs

Joining every source into one graph is the normal case, and a project with one graph is what
version 2 already writes. Several graphs are for separate graphs the reader keeps side by side.

### 6.1 What belongs to a graph and what to the project

| Per graph                                                                                        | Per project                                                                                 |
| ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| Data: sources, steps, types, conversions, issues, the reader source, `directed`, `repeatedEdges` | Style: layers, palettes, value labels, shaders, for layers that name only types and columns |
| View: camera, selection, pins, sets, the filter in force, runs, layout, layer order              | Settings; a layer's visibility goes with the layer                                          |
| Notes                                                                                            | Name, id and header fields                                                                  |
| Results                                                                                          |                                                                                             |

A source belongs to one graph's data. A copied graph keeps its source ids, so its copied notes and
views still bind; changing a source's mapping in one graph changes only that graph.

A source id means something only inside one graph, so a layer that names a source (a `source` leaf,
a `graphty.load` test, a clash column) is saved in that graph's view `layers` by version 2's
placement rule.

### 6.2 One graph is active

The element draws, filters, selects and runs algorithms on one graph at a time. `session.data` and
every other session API mean the active graph's, so a one-graph consumer sees no change. An
inactive graph is built when activated; one never activated since the file opened is written back
exactly as read, except its file paths (3.11).

### 6.3 Operations

- **New**: an empty graph, or a copy of a graph (its data, view and notes, with the same source ids).
- **Rename** and **Delete**; Delete on the only graph is refused with today's `E_UNSUPPORTED` (reason `last-graph`).
- **Switch**: make another graph active.

### 6.4 In the save file

The first graph stays where version 2 puts it, in the top-level `sections`. Later graphs sit in `graphs`, written only when
there is more than one graph. The first entry has no `sections`; it names the top-level graph. A
project with one graph has no separate graph name: the picker shows the project name, and Rename on
the only graph renames the project. A later entry's `sections` holds only data, view, notes and
results. Every graph saves its own sources by their copy or reference choice (3.11), so no graph
depends on another's sources. Autosave and crash recovery write the file Save writes, every graph included.

---

## 7. The interface, phase by phase

### 7.1 Layout rules

- Today's shell is unchanged: rail, Data panel (headed by the project name), canvas with its
  overlays, the inspector (Style and Values tabs), and the table dock (Shift+T).
- The Data panel is 240 px by default (the reader resizes it up to 480). It widens to at least
  320 px while a draft card is open, and returns to the reader's width after.
- While a card is open, every source section except the one or two it concerns collapses, and Steps
  collapses to one line. Only one draft card is open at a time.
- The card holds fields, act, counts and choices. Row detail goes in the dock.
- The interface uses labels, values and counts, never explanatory sentences. The element returns
  `{ code, params }`; the app turns codes into short labels.
- Every keyboard shortcut is shown on its button.
- Wherever a key is shown (table, inspector, Find, previews), its space is shown beside it once the
  graph has more than one space.
- Nothing multi-source appears until a second source exists.

Shortcuts are scoped to the focused panel or card:

| Key     | Action                      | Key     | Action                |
| ------- | --------------------------- | ------- | --------------------- |
| O       | Add source ("+")            | Shift+P | Preview               |
| J       | Join                        | Enter   | Commit                |
| Shift+D | Add with no join            | Esc     | Cancel draft          |
| B       | Before / After              | Shift+T | Table dock (existing) |
| X       | Extract nodes (column menu) |         |                       |
| Mod+Z   | Undo (existing)             | Shift+A | Analyze (existing)    |
| Del     | Delete step                 | R       | Reader edits          |

Unmodified A, D, W, S, Q and E stay the camera's, T Timeline, P Path between... and Mod+O File...;
every other key here is new.

### 7.2 Phase 1: first source (mock `01-first-source.html`)

The source section shows: file name, with a read-only Ref chip when the source is saved as a
reference (7.16; the choice itself is made only in the Save dialog); **Rows are** (Nodes / Edges / Nodes +
edges); the key and its id space (or edge id); the end columns with their types; the roles, added
with "+" (Weight, Time, Location), each empty until chosen; and every column with its "goes to" chip
and a profile (valid / empty / distinct), with a **Missing** values field beside the key (the
`missing` parse option, 4.3).

A graph file (GraphML, GEXF, JSON graph) draws at once, and so does a table whose header the CSV
importer's existing defaults recognize (the end columns shown as editable chips, the ends in the
default type's space `source:<source id>`). A table whose header matches no end or id name opens
with From and To unset and graph-io's `E_CSV_NO_ENDPOINT_COLUMNS`, and draws nothing until the
reader picks From and To, or Rows are Nodes with a key.

A source whose rows are edges shows an Edge id picker, unset by default; unset, each edge gets the
keyless key `<copy id>#<row>`, so a refresh re-adds every edge and edits on edges unbind. Space
controls stay hidden until a second source exists. A node table and an edge table picked together
are one source with two tables, read by one `join.add` (today's `nodeFile` / `edgeFile` pair).
Changes redraw live; Done is one undo step.

### 7.3 Phase 2: split one file (mock `02-split-one-file.html`)

As section 4.4: `transactions.csv` becomes account, merchant and device nodes.

### 7.4 Phase 3: a second source arrives staged (mock `03-add-second-source.html`)

The Sources "+" (O) offers what it offers today: File... (Mod+O), Samples..., Network data... and
Paste (a pasted web address opens as a URL source). The new source appears as the dashed
staged section of 5.1 at the bottom of the Sources list, and "Join +" appears in the Sources header.
The canvas is unchanged; the dock gains a tab for the staged source.

### 7.5 Phase 4: join, pick fields (mock `04-join-pick-fields.html`)

The card (section 5.2), the dock on its Fields tab. Other states: the card opened from a node's
inspector with Field 1 filled; Field 1 set to Key on nodes another source only named; a text-versus-number mismatch shown
as a code beside the counts.

### 7.6 Phase 5: preview (mock `05-join-preview.html`)

The card's preview state (5.3, 5.4), the draft row and the Before / After (B) chip, with every column
on Keep 1. States: Merge with a "values differ" drill-down; Make an edge with fan-out and its only-in-2
rows left out; an Add of a node file whose keys meet only edge ends, which asks nothing; rows
excluded. No state draws the key-overlap question (5.5).

### 7.7 Phase 6: after commit (mock `06-after-commit.html`)

Sources collapse to name, node count and edge count, in the order their first step runs. Below them:
**Reader edits (R)**, then **Steps**. Reader edits lists the reader source's operations in order
(kind, target, value), each with Del, which removes it as one undo step, so an edit stays removable after reopen (`data.edits()`, `draft.removeEdit`).
Opening a committed source shows its Columns, their "goes to" chips and the column menu, as in
7.2; a menu entry opens the split draft card (4.4).
The Types block (3.7) sits in the Data panel.

### 7.8 Phase 7: the table (mock `07-table.html`)

The dock (Shift+T) has two groups of tabs:

- **Graph**: today's Nodes and Edges tabs become the two All tabs (all nodes, all edges), followed
  by one tab per node type and one per edge type; today's tab per grouping run stays after them.
  All shows Type, Key, From and the columns every shown type shares. A type tab shows that type's
  columns. Both read `data.attributes({ type })` (8.4).
- **Sources**: one per source, its rows as read, each with its fate (built, merged, left out and
  why; built if any step built from it, a later step's skip counted only in its own buckets) and the elements the row built or reached (none for a left-out or staged row). Selecting a
  row selects those elements; selecting an element highlights its lineage rows (3.8).

The From column holds one chip per supplying source; a node only named by a source shows a dashed
chip. A clash column appears in its type's tab beside the column it splits, its header showing the
source's badge; export writes its stored name. Sorting works on every column (From sorts by
`graphty.load`); grouping by Type is a header choice.

Four cell marks: "--" for not carried, a hatch for carried but empty, a dot for sources that
disagree, R for a reader edit. The marks are view-only: nothing filters or selects on them yet.
Selection syncs with the canvas both ways. No cell is ever edited.

### 7.9 Phase 8: the inspector (mock `08-inspector.html`)

For a node: its type; its key with its id space; merge aliases, each with the merged node's type;
sources that supplied it and sources that only named it; for each attribute, the shown value first,
labeled with what chose it (the rule from 3.10, `computed` for `mean`, or R for a reader decision,
from `data.values`), then each source's value in precedence order with its step and row, the row
whose value shows marked. "Use" on another source's
value writes it as an ordinary reader edit, which stays if that source is removed. Columns that
refuse edits (3.8) offer no edit and no Use. In Steps, steps
that did not touch this node fade.

For an edge: its type; its key, marked keyless when it has no edge id; the source and step that
made it (every source, for a reduced edge); and per attribute the shown value and each source's
value as for nodes, weight with its meaning, with Use.

For a source: what it is, where it came from, when it was read, rows, nodes and edges supplied, rows
left out by reason, and the types it feeds.

### 7.10 Phase 9: filter, select, style (mock `09-filter-select-style.html`)

Source filters and histograms stay in their section (3.8); graph-wide filters stay above the
sections. The **Types** block shows, hides and selects whole types (3.7). Select on a source row
selects the elements that source supplied ("Nodes from B").
Styling by source writes one ordinary source layer per source with the
`source` leaf ("From B"), which matches every source that supplied an element. Each legend block
states its scope.

### 7.11 Phase 10: analyze, layout, timeline, map (mock `10-analyze-layout.html`)

Analyze (Shift+A), whose popover has no scope control today (a run reads the visible graph), gains
one: All, Type, Source or Selected, each in the visible graph, under the weight rule (8.6). Layout groups by type; the
timeline and map read each source's own roles (3.9, 8.8).

### 7.12 Phase 11: refresh, replace, remove (mock `11-refresh-replace-remove.html`)

Refresh and Replace open a draft card showing:

- rows added, changed and removed; nodes, edges and values that change ("Changed" opens the dock's
  diff);
- each column gone from the new rows that a step depending on the source (3.2), or a type rule of
  the source, reads, the source's
  own `join.add` reading its mapping's roles included, as a red code (`E_COLUMN_MISSING`) with a
  column picker, **Off** or **Remove step** (for a type rule, **Remove rule**) (for a weight, time or location role, **None**, which
  clears the role), blocking Commit until one is chosen. The picker writes the source mapping's `renamed`, so the
  picked column takes the vanished working name and every step, filter, layer and edit keeps
  reading it. Off sets the step's `off`: the step is kept and listed, not
  built, and offered back on when a later refresh brings the column back;
- a new column under a working name a rename already took, as a red code (`E_BAD_COMMAND`,
  `name-taken`) blocking Commit until the reader renames one of the two;
- reader edits in three states: still apply; lost their target (Keep unbound / Drop); and source
  changed, an edit whose source value moved under it, shown with was and now
  (`W_EDIT_SOURCE_CHANGED`) and Keep edit / Drop edit. An edit's `was` is the source's value under
  the cell (a second edit to the cell copies the first's); Keep edit rewrites it to `now`; only an
  edit whose `was` differs from the source's current value is reported. An edit on an element a
  held source (7.15) supplies keeps its `was` and still applies until that source is built again;
- the rest of the preview every data change shows (5.6); counts over a source held on reopen
  (7.15), whose old rows are not in the file, are absolute.

Refresh is offered for a URL or network source, or a file with a path or handle (3.11). A file with neither shows Replace only (the same card over the newly
picked file), and `draft.refresh` on it is refused with `E_UNSUPPORTED` (reason `not-reloadable`).
Replace (File... or Paste) makes a URL source a file source and keeps its Copy or Reference choice,
falling back to a copy with `W_SOURCE_NO_PATH` when the new file has nothing to name (3.11); Use URL
keeps a URL reference. Replace by a URL makes a URL source: its path and handle are dropped and its
Copy or Reference choice now names the URL.

Remove, never refused, opens the same preview of the data without the source (5.6). A source section's filters go
with the source and come back on Undo. Commit shows a toast with Undo (Mod+Z).

### 7.13 Phase 12: steps (mock `12-steps-history.html`)

The Steps list shows one row per saved step, in build order, numbered, with its source badge, its
act and its counts, and two controls:

- **Edit** reopens the step's card with before and after counts and the effect on later steps; a
  step whose values differ shows the open and decided counts, and Edit opens Values differ (5.3).
- **Delete (Del)** opens a draft card with the preview of 5.6.

Both commit as one undo step, or cancel. A step the element turned off (a refresh or replace left it
without a column it reads, 7.12) shows Off with the missing column and the refresh card's column picker (7.12), which turns the
step back on. A source whose steps are all off is not staged: it keeps its committed section
with the off steps listed, and shows no Join or Add until it has no steps at all.

### 7.14 Phase 13: several graphs (mock `13-several-graphs.html`)

The Data panel header, which shows the project name today, becomes a graph picker: the list of
graphs (picking one switches to it), New (Empty, or Copy of a graph), Rename and, with two or more graphs, Delete (6.3).

### 7.15 Phase 14: save and reopen (mock `14-save-reopen.html`)

The Save dialog has one **Copy / Reference** switch for all files and a gear beside it (3.11,
7.16). The gear opens a popover with one row per source per graph: its name, size and its own Copy
/ Reference choice, remembered per source for the next save; a graph not activated since the file
opened shows its saved choice, disabled until switched to. Reference is disabled, with the label for
`W_SOURCE_NO_PATH`, on a source whose `copies()` entry carries `refused`. When the rows differ, the
switch shows **Mixed** with neither side selected. A held copy (below, and 8.11) is
written back exactly as read, except its path (3.11), with its copy id and held steps, and the save report lists it
(`W_SOURCE_UNAVAILABLE` with its reason).

On reopen, a referenced source that cannot be fetched, or whose copy has changed since it was saved,
is held (`W_SOURCE_UNAVAILABLE`, reason `not-found`, `needs-permission` or `copy-changed`): its section turns red with
**Use URL** (a file source: **Locate file...**) and **Remove**, plus **Refresh** when its copy changed or it needs permission; the steps that
depend on it (3.2) are held, not built and written back unchanged, and the graph is built without
it. Reader edits on what it supplies keep their `was` (7.12). Refresh opens the ordinary refresh card (7.12) over the rows now at its URL. Use URL picks a new
URL and opens the same card; on Commit the reference names it. A referenced network source gets a new copy on every
open, so it always opens held (`copy-changed`) until refreshed.

### 7.16 Copy or reference in the app

The owner decided (2026-11-17) that the app offers graphty-element's per-source choice (3.11) in the
Save dialog as one switch for all files plus a per-file override:

- **The switch.** Save / Save As has one **Copy / Reference** segmented switch. Picking a side sets
  that choice on every source of every graph through `data.setCopy(source, choice)`, skipping a
  source whose Reference is refused (it stays Copy). The switch reads its state back from
  `session.copies()`, so the app keeps no copy of the choice.
- **The gear.** A gear icon button beside the switch opens a popover with one row per source per
  graph: name, size and its own Copy / Reference switch (7.15). A change there is one
  `data.setCopy` call for that source and is remembered per source for the next save.
- **Mixed.** When the sources that allow Reference do not all have the same choice, the switch shows
  **Mixed** with neither side selected; picking a side makes them all the same again. Refused
  sources are left out of this count, so a project whose only refused source is a pasted table still
  reads Reference when every other source is a reference.
- **Refused.** Where a source's `copies()` entry carries `refused`, that row's Reference is disabled
  and shows the short label for its code (`W_SOURCE_NO_PATH`). When every source is refused, the
  switch's Reference side is disabled.
- **Export** to other formats always writes the rows (8.10), so it has no choice.
- **Ref chip.** Each source section shows a small read-only Ref chip beside the file name while the
  source is saved as a reference, so a reader is not surprised on reopen. The section has no control
  for it.

Not chosen: a Copy / Reference toggle in every source section (one more control per section, mostly
left on Copy), a list of every source with its own choice as the whole control (one decision per
file when most projects want one answer), and a stored project default (it leaves loaded sources
alone; here the switch writes every source's own choice, so nothing is hidden).

### 7.17 What happens to today's controls

| Control today                                                                                                                  | With several sources                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| Data page (File... and Edit source... before a load)                                                                           | The source section: a first file draws at once (7.2), a later one arrives staged (5.1)                                      |
| Join screen (Join, Add as rows, Replace data, Open as a separate graph)                                                        | The join card (5.2), Add (Shift+D), Replace (5.1); Open as a separate graph still opens a new project                       |
| Edit join; Replace with file... and its receipt                                                                                | Edit in Steps (7.13); the replace card (7.12)                                                                               |
| Source row menu: Refresh, Load more, Select nodes, Remove                                                                      | Refresh and Remove open their cards (7.12); Load more is the next page (8.2); Select nodes selects what the source supplied |
| Fields: Rows are, Id, Source, Target; direction                                                                                | Stay in the source section (7.2), except direction, which moves to the graph's Overview (`directed` is graph-wide, 6.1)     |
| Fields: Weight, Higher means, Time, Latitude through City; the Time card's Field, Unit and zone; Graph values' time suggestion | The source's Roles block (3.9); the Time card keeps step, mode, untimed and results                                         |
| Fields: Label (`nodeLabelPath`)                                                                                                | Removed (3.9); a label is a label layer (8.5)                                                                               |
| Fields: Kind, end kinds, shared ids (`kindIds`)                                                                                | Type rules and the end Space pickers (3.7, 5.1)                                                                             |
| Loaded weight in Graph values, Analyze, Path and options forms                                                                 | Shown only while every source agrees (3.9); otherwise runs carry the caveat (8.6)                                           |
| Table header menu: Role, Rename, Type                                                                                          | The source section's column menu (4.4); the table keeps sort and hide                                                       |

---

## 8. How multiple sources touch every product area

### 8.1 Areas covered elsewhere

| Area                        | Element (the reader's side is in the section named)                                                                                                                                                         |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Data table (7.8)            | `nodePage({ type, source, sort, group })` (`type`, `source`, `group` new), `edgePage`, `data.attributes({ type })`, per-cell state, `sourceTable(id).rows()` with fates, `preview.rows`, `preview.elements` |
| Selection, kept sets, notes | Selection by rule on `graphty.type` or the `source` leaf, synced across canvas, table and inspector; members and targets by reference (3.2); rule sets re-run each build                                    |
| Data issues                 | `{ code, params }` with source and step, listed inline and filterable by source and step                                                                                                                    |
| Assistant                   | Sources, types and steps in its facts; drafts are its only data write path, and it never commits                                                                                                            |
| Events                      | Carry `{ graph, sources, steps }` and source ids instead of numeric load ids                                                                                                                                |

### 8.2 URL and network sources

URL and network data come from "+" inside the app, staged like files, and join, filter and refresh
like other sources. The element keeps source kinds `url` and `network` with their origin, and the
network ledger inside undo.

Expand (`data.expand`), the next page (Load more, `data.more`) and Collapse (`data.collapse`) are
offered only while the network source is the graph's only source (section 11), where they work as
today: one undo step, refused with `E_DRAFT_OPEN` while a draft is open.

### 8.3 Find

A result shows the node's key, its type, its space when the graph has more than one, and the
column and value that matched. `data.node` matches keys and merge aliases (computed each build,
nothing saved); Find also matches text cells and lists every match. In one space a live key beats
an alias. Each result carries its space, type, key, column and value as a `{ code, params }`
fact. `data.node` throws `E_AMBIGUOUS_ID` when a key or alias names nodes in two spaces;
`data.node(key, { space })` resolves it. Matches are counted per node: a key and an alias that
resolve to the same node are
one match and one Find result; only matches on different nodes are ambiguous.

### 8.4 Filters

Filters run after the build. A source section's filter and histogram follow 3.8; graph-wide ones test the shown value. `data.attributes({ source })` and `data.attributes({ type })`, count over that source's or that type's elements.

A filter whose column no element carries any more (a refresh or replace dropped it, a split moved it
off every element it judged, its source was removed), graph-wide or in a source's section, is held
off, not judged, and reported with `W_FILTER_HELD`, so it never hides every node; it judges again
when the column comes back.

### 8.5 Styling, legend and labels

Layers by type or source are ordinary layers (3.7, 5.3, 6.1). The element offers a type selector (the save format's `{ match: "type", types }`, new to
the element), the source selector it has today (`{ match: "rule" }` over the `source` leaf), the
readable paths `graphty.type` and `graphty.load`, `session.styles.byType()` (3.7), and the existing
`styles.legendOf(id)`. A categorical layer colors its categories in order of group size, so a new,
refreshed or replaced source can move its colors; only explicit map entries, as Style by type
writes them, keep them. Legend swatches carry each type's color and count (3.7); only
the block total is what the layer paints.

A label per type is a label layer scoped to that type, so accounts can be labeled by `holder` and
merchants by `merchant_name`.

A styled file (GEXF `viz:`, Cytoscape.js, a session file) loaded as the first source keeps today's
behavior; a later source's looks are not imported (section 11).

### 8.6 Algorithms

Analyze takes the scope All / Type / Source / Selected. Type and Source, like All, stay inside the
visible graph: a `{ define }` scope joins under `all` the `visible` member leaf and the types or
`source` rule, so filters and the time window hold and the popover counts only visible elements. A Source scope writes `side: "edges"` (3.9); a source that supplied
no edges falls back to `side: "nodes"` and reports `W_SCOPE_NO_EDGES`.
A run's existing `weight` option (null, a column, or `{ attribute, meaning }`) overrides the roles
for that run, reading that column on every edge in scope under the rule below; an edge without the
column has no weight. The popover's Weight menu (Weight role / Unweighted / a column) writes it.

**One weight rule** covers every algorithm and layout: it reads weight only when every edge it reads
has a weight with one meaning; otherwise it runs unweighted. An edge whose step wrote `weight: null`
(Extract, Make an edge), or whose own source reads a weight but has none for it (a blank cell),
reads 1, as today, and is not a meaning of its own; edges of a whole source that reads no weight are, and an unstated meaning is mixed against any stated one. A run records this in its
result's existing `caveats.weightSkipped`, with the new code `weight.meaning-mixed { sources }`
beside today's `weight.meaning-mismatch`, shown as a caveat chip; a layout raises its existing
`layout-warning` with the new `W_WEIGHT_MEANING_MIXED { sources }`. Repeats whose
types differ, or whose meanings differ under a combining rule (sum, min, max, mean), are never
reduced: they stay parallel and the preview counts them (`W_PARALLEL_EDGES`; 3.8).

An option that names a node (a source and sink, a start or target) accepts a reference
`{ space, key }` (`data.ref`), saved as such (3.2); a bare key resolves only when it names one node
(8.3), else the run returns `E_AMBIGUOUS_ID`. Runs record the build and copies they read
(`bindsTo`) and are stale (`data-changed`) by version 2's test: when the build or the copy ids differ, a held source counting as absent. Every
committed data change mints a new build, except a refresh that brings identical rows to a source that was not held, and anything
done to a staged source (section 10, item 16). Results show the build time and the stale reason,
never step numbers.

### 8.7 Layouts and grouping

Grouping by type is `groupBy: "graphty.type"` on `layers` (Columns by Group, the multipartite
engine); grouping `shell` and `bipartite` by type is later (section 11). File positions are kept where a source supplied them and the rest
are placed. The `force` layout's `forceatlas2` and `kamada-kawai` engines, the only ones that honor
weights, follow the weight rule (8.6); when they read weights, today's handling of one meaning
stands (`W_WEIGHT_MEANING_ASSUMED` and `W_WEIGHT_MEANING_MISMATCH` gain a `sources` param).

### 8.8 Timeline and map

The timeline reads `graphty.time` and the map each node's resolved location, both by the roles
rule (3.9). Mixed units are converted onto one axis, never compared raw. Each source's stamps are read in its own parse zone. The `location-map` layout reads each node's
resolved location unless its own options name a column.

### 8.9 Undo

Every commit, removal, refresh, step edit and step deletion is one undo step, with a toast offering
Undo. Staging a source is not an undo step; removing a staged source is; undoing a join of a staged
source returns it to staged. The undo stack is one per project. New, Rename and Delete graph are
each one step, and undoing a step of an inactive graph activates that graph
first. Drafts commit as one step, the network ledger included.

### 8.10 Export

The reader exports one source's rows as read, or the working graph, with a report of sources,
steps and counts. A working-graph export writes a node id as `<space>:<key>` wherever its key
exists in two spaces, and an edge id as `<load>/<key>` wherever its key repeats across loads, plus
the space and type as columns; its loss check counts the qualified ids. Export always writes rows,
whether a source is saved as a copy or a reference. A held source has no rows: its own export is
refused with `W_SOURCE_UNAVAILABLE`, and a working-graph export is built without it and lists it in
its report.

### 8.11 Performance

A draft rebuilds from the first changed step.
Live match counts hash two columns and never build. A draft whose build would pass the
size ceiling reports `E_TOO_LARGE` and blocks Commit; on
reopen, such a source is held (7.15) with `E_TOO_LARGE`, and a held embedded copy offers only
Remove.

---

## 9. The public API

All outcomes are `{ code, params }`; no English. Every option has a neutral default.

**What exists today** is what graphty-element's committed API reports list
(`graphty-element/api/*.api.md`). Everything else named here is new, including what the version 2
and data store designs define but the element does not implement yet.

### 9.1 Simple path

No spaces, steps, copies or drafts appear. Each call commits and returns a report.

`data.import` always adds a source and never empties the graph: `ImportOptions.mode` (default
`"replace"`) is removed, with the `mode` of `data.generate`, `loadDataset` and `loadExample` and the
`LoadChoices` members `existing` and `join` (a breaking change); removing is `removeSource`. It now
returns a report (`source`, counts, issues); its URL-string input and the options `key`, `type`,
`edges` and `overlap` are new. Conformance case: two imports with no options leave two sources.

`type` declares a type and proposes its name as the id space. On an edge end it names that space
and writes the end rule `{ source, end }` for the type, as on a node file it writes a whole-source
rule; meeting keys there never asks (5.5), so `visits.csv` below connects to people and rooms. A node
file whose keys meet nodes another source's node rows built takes `overlap: "merge" | "separate"` (default
`"separate"` with `W_SPACE_OVERLAP`; naming `space` counts as `"merge"`); its edge ends in that
space follow the answer (5.5). Conformance cases: an edge file, then its node file, gives one node
per key; an edge-only import with typed ends, scoped by `{ types }`, reaches its edges.

Ids meet only when both calls name the same `type` or `space`: an import with neither keeps its
nodes and ends in its own space `source:<source id>`. When its node keys or edge ends equal keys in
another such source's space, its report carries `W_SPACE_OVERLAP` with the count and the other
source, and the ids stay apart. A NodeId the element returns or accepts is the key when one space
holds it, else `<space>:<key>` (8.10); `{ space, key }` also works.

```js
const el = document.querySelector("graphty-element");
const data = el.session.data;
const people = await data.import("people.csv", { key: "person_id", type: "person" });
const rooms = await data.import("rooms.csv", { key: "room_id", type: "room" });
await data.import("visits.csv", {
    edges: {
        from: { column: "person_id", type: "person" },
        to: { column: "room_id", type: "room" },
    },
});
const staff = await data.import("staff.csv", { key: "email", type: "staff" });
const merged = await data.merge({
    from: { source: staff.source, field: "email" },
    into: { source: people.source, field: "email" },
});
// merged: { matched: 41, unmatched: 3, conflicts: 2, issues: [{ code, params }] }
el.session.run({ op: "algo.run", algorithm: "pagerank", scope: { types: ["person", "room"] } });
await data.removeSource(staff.source); // the data without staff, one undo step
```

`data.connect({ from, into, direction?, edgeType? })` makes edges between fields the same way, with merge's
roles: `from` is the incoming source and `into` the existing nodes (the card's node 1).
`direction`, `"into-from"` (the default, node 1 to node 2) or `"from-into"`, only sets which way
each edge runs; the card's direction toggle writes it. `edgeType` types the edges it makes (3.6). `into`, here and in merge, is a source with node rows and a field (an edge source's field is
refused with `E_AMBIGUOUS_ID`), or
`{ source }` with no field: the key of the nodes that source supplied or named, which reaches nodes
an edge list only named, refused with `E_AMBIGUOUS_ID` when they lie in more than one space; or
`{ space }`: `graphty.key` in that space (the card's Key entry), the plain lookup of 3.6.

A flat file splits the same way: `data.moveColumns(source, { columns, to })` and
`data.extract(source, { column, type, edgeType, columns, from })` are the draft calls (4.3) committed as one
step, the space defaulting to the type, for example
`data.moveColumns(tx.source, { columns: ["merchant_name"], to: "target" })`. Each call writes its
own steps.

A URL string is shorthand for a file chosen by its extension, never by sniffing. The `nodeData` /
`edgeData` pair owns one source of kind `derived`, and `data-source` one of the kind it reads, each
with a minted id, created on first set; a later set
replaces that source only, as one undo step, and the getters return its rows. Conformance case:
`el.nodeData = [...el.nodeData, n]` beside two imported sources leaves those unchanged; set
`nodeData` and `edgeData`, import a CSV, merge it into the pair's source (its id from
`data.sources()`): one node per key.

### 9.2 Advanced path

```js
const draft = data.draft();
const tx = await draft.import(txInput, {
    mapping: {
        rowsAre: "edges",
        source: "account_id",
        sourceSpace: "account",
        target: "merchant_id",
        targetSpace: "merchant",
    },
});
draft.moveColumns(tx.source, { columns: ["merchant_name", "category"], to: "target" });
draft.merge({
    from: { source: staffId, field: "email" },
    into: { source: peopleId, field: "email" },
    unmatchedFrom: "drop",
});
const p = draft.preview();
if (p.issues.some((i) => i.code.startsWith("E_"))) draft.dispose();
else draft.commit();
```

| Call                                                                                                                                                                    | Returns                                                                                                                                                                                                                                                    |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `data.draft()`                                                                                                                                                          | A draft with `import`, `stage`, `step`, `merge`, `connect`, `extract`, `moveColumns`, `renameColumn`, `declareType`, `editStep`, `removeStep`, `removeEdit`, `removeSource`, `refresh`, `replace`, `preview`, `display`, `undo`, `commit`, `dispose` (5.6) |
| `data.stage(input, options)`                                                                                                                                            | A source held but not built                                                                                                                                                                                                                                |
| `data.edits()`, `draft.removeEdit(id)`                                                                                                                                  | The reader source's operations in order, each `{ id, op, target, column?, value? }`; removing one is one undo step that rebuilds (7.7)                                                                                                                     |
| `data.steps()`                                                                                                                                                          | The steps in build order, each with its source, op, the columns it reads, the type or space it writes, whether it is off or held (with the missing column) and its buckets in the committed build                                                          |
| `data.matchCounts({ from, into }, { ignoreCase?, ignoreSpaces? })`; `into` may also be `{ space }`, which the staged section's "meets N" and the card's Key counts read | Matched, only in each side, repeated keys on each side, fan-out, type mismatch; for each toggle off (both default false), how many more rows would match with it on                                                                                        |
| `data.matchValues({ from, into }, { only, offset, limit })`                                                                                                             | The value-overlap list: value, count in 1, count in 2                                                                                                                                                                                                      |
| `data.sourceTable(id)` (new; today's `data.source()`, with no argument, keeps describing the newest load)                                                               | `profile(column)`: kind, valid, empty, distinct, repeated keys and rows, samples; `summary()`: rows per table, columns, size, read time, origin, encoding; `rows({ only, offset, limit })` with fates and elements; `types()`                              |
| `draft.preview()`                                                                                                                                                       | The description of 5.6: per step and source, buckets (5.3), key overlap per space, issues; totals and per-type counts before and after; rows added, changed, removed; value changes per column                                                             |
| `preview.rows({ step, bucket, offset, limit })`, `preview.elements({ step, bucket })`                                                                                   | The rows and draft elements in a bucket: held, incoming and shown values, keys matched, effects, codes                                                                                                                                                     |
| `draft.display(on)`                                                                                                                                                     | Builds the draft for display and answers `graphty.draft` per element; writes no layer; while After shows, `legendOf` and `statistics` count the draft                                                                                                      |
| `data.lineage(ref)`, `data.values(ref, column)`, `data.cell(ref, column)`                                                                                               | Section 3.8                                                                                                                                                                                                                                                |
| `data.ref(key, { space })`, `data.node(key, { space })` (today `data.node(id)`)                                                                                         | A reference, an element                                                                                                                                                                                                                                    |
| `data.types()`, `data.declareType(entry)`                                                                                                                               | The type registry; each entry with its count, visible count and, per source that supplied or named it, `{ source, steps, added, named }`                                                                                                                   |
| `data.spaces()`                                                                                                                                                         | Each space: key count, types, sources (7.1)                                                                                                                                                                                                                |
| `data.sources()`                                                                                                                                                        | Gains `named` (nodes only named), `state` (`staged`, `built`, `off`, `held`), left-out rows by reason, and `sameName`, the committed source a staged one is named like (5.1)                                                                               |
| `data.histogram`, `valueCounts`, `statistics`                                                                                                                           | Gain `source` and `type` scopes (3.8, 8.1)                                                                                                                                                                                                                 |
| `session.copies()`, `data.setCopy(source, choice)`, `ImportOptions.copy` and `locator`, `ProjectSaveOptions.location`                                                   | Per graph and source: size, Copy or Reference, and `refused` when Reference would be refused; the save folder (3.11)                                                                                                                                       |
| `data.conflicts(...)`, `draft.pick`, `draft.pickAll`, `draft.editStep(i, { clash })`                                                                                    | Section 3.10                                                                                                                                                                                                                                               |
| `session.styles.byType({ name, palette? })`                                                                                                                             | Per kind, appends missing types to the topmost shown type layer, or writes one when there is none (3.7); returns `Run<RowParts>`                                                                                                                           |
| `session.graphs`                                                                                                                                                        | `list()` (each with its source and step counts), `active()`, `add({ name, from? })` (`from`: the graph to copy), `activate(id)`, `rename(id, name)`, `remove(id)` (refused on the only graph, 6.3)                                                         |

What gives way, as ordinary changes while nobody outside consumes the packages (each commit
message says what changed for callers):

- join shapes `rows`, `replace`, `link` become `join.add` and `draft.replace` (`link` stays
  refused); choices `keys`, `endKinds`, `kindIds` become `read`, `end` rules and written spaces;
  `unknownEnds` becomes `unmatchedRows`; `mapping.many` is removed (3.5);
- the setting `nodeLabelPath` (3.9) and `TableMapping` members `label` (a label layer, 8.5), `kind`, `kindName`, `sourceKind` and
  `targetKind` (type rules, 3.7) go; `sourceSpace` and `targetSpace` are new;
- `data.joins()`, `editJoin` and `editJoinReport` become `data.steps()` and `draft.editStep`;
  `LoadDraft.joinReport` and `suggestJoin` become `data.matchCounts`; the read `data.prepare()`
  returns may be passed to `data.stage` or `draft.import`;
- `replaceSource`, `refresh` and `reloadSource` commit `draft.replace`, `draft.refresh` and a
  mapping change in one step; the direct edits (`addNodes`, `addEdges`, `updateNodes`,
  `updateEdges`, `removeNodes`, `removeEdges`) write reader-source operations, and `mergeNodes`,
  `compare` and `membership` are refused with today's `E_UNSUPPORTED` (reason `later`; section 11);
  `data.clear()` removes every source.

### 9.3 New outcome codes

| Code                                                               | Params                                               | When                                                                                |
| ------------------------------------------------------------------ | ---------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `E_STEP_NEEDS_NODES`                                               | `step, source`                                       | A merge, or either join act, on a source 2 with no node rows                        |
| `E_STEP_SOURCE_MISSING`, `E_COLUMN_MISSING`, `E_READ_ROLE_MISSING` | `step` and `source`, `column` or `role`              | A step names a source, column or role that is not there                             |
| `E_DRAFT_OPEN`                                                     | `draft`                                              | A data write, undo or redo outside an open draft (5.6)                              |
| `E_EDGE_KEY_COLLISION`                                             | `load, key, steps`                                   | Two edges of one source would share a key                                           |
| `E_JOIN_SPACE_SAME`                                                | `source, space`                                      | Make an edge with source 2's picked Space equal to node 1's                         |
| `E_SPACE_RESERVED`                                                 | `space`                                              | A declared space name begins `graph:`                                               |
| `E_ROLE_TARGET_AMBIGUOUS`                                          | `sources`                                            | A role setter naming no source on a graph with several (3.9)                        |
| `E_EDIT_ROLE_COLUMN`                                               | `column`                                             | A reader edit, Use or Rename on a column a type rule, role or step reads (3.8, 4.4) |
| `W_WEIGHT_MEANING_MIXED`                                           | `sources`                                            | A layout went unweighted (8.6); runs record `weight.meaning-mixed`                  |
| `W_FILTER_HELD`                                                    | `filter, column`                                     | A filter whose column is gone, held off (8.4)                                       |
| `W_VALUE_HUB`                                                      | `source, column, value, rows`                        | A key or end value held by an outsized share of rows                                |
| `W_ROWS_DIFFER`, `W_VALUES_DIFFER`                                 | `step, column` and `keys`, or `count, rule, decided` | Rows of one key differ; sources' values differ (3.10)                               |
| `E_CLASH_RULE_TYPE`                                                | `step, column, rule`                                 | A numeric rule chosen for a column that is not all numbers or dates (3.10)          |
| `W_FAN_OUT`, `W_UNMATCHED`, `W_UNTOUCHED`                          | `step` and `rows` or `nodes`                         | Rows naming several elements; rows that met nothing; targets nothing reached        |
| `W_PARALLEL_EDGES`, `W_SELF_LOOPS`                                 | `step, pairs` / `step, count`                        | Made by the step                                                                    |
| `W_COLUMN_UNUSED`, `W_STEP_REMOVED`                                | `source, column` / `step, reason, source`            | A column no step brings; a step removed or held with a source                       |
| `W_KEY_EMPTY`                                                      | `source, column, rows`                               | Rows with an empty key or end, left out (4.3)                                       |
| `W_SCOPE_NO_EDGES`                                                 | `nodes`                                              | A scope with no edges                                                               |
| `W_PALETTE_SHORT`                                                  | `kind, types`                                        | Style by type ran out of palette colors (3.7)                                       |

These codes are defined by the
version 2 design and the data store design but are new to the element, which raises none of them
yet: `W_SPACE_OVERLAP`, `W_NODE_NAMED_ONLY`, `W_EDGE_END_MISSING`, `W_REFERENCE_UNBOUND`,
`W_EDIT_SOURCE_CHANGED`, `W_SOURCE_NO_PATH`, `E_AMBIGUOUS_ID` and `W_SOURCE_UNAVAILABLE`, which
gains `reason`: `not-found`, `needs-permission` or `copy-changed` (with the new `size`); `W_EDIT_SOURCE_CHANGED` carries `edit, was, now` and, for a pick, `picked` (3.10).

---

## 10. Save-format changes

The decided list for the session that owns version 2: each row changes a name in
`design/data/save-format-v2-frozen-spellings.md`, the names version 2 would freeze. None is an owner
question. He settled four on 2026-11-16: one type per element, plural reserved (row 24); the first
graph at the top level, later ones in `graphs` (row 13); copy or reference per source (row 20); and
conflict rules with reader input (rows 23, 30, 31). The rest are the design team's call. Nothing has shipped, so "additive" means
a new name that changes nothing already listed, and "changes a listed meaning" means a listed
spelling whose behavior changes.

| #       | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Kind                                                                        |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| 1       | One source may be named by several steps                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Additive                                                                    |
| 2       | Step member `read` (3.3): closed `{ table, key, space, edgeId, source, sourceSpace, target, targetSpace, weight, weightMeaning, time, timeUnit }`, the last four only on edge-making steps, never on `join.add`; an absent `weight` or `time` means the source's role, `null` none                                                                                                                                                                                                                                    | Additive                                                                    |
| 3       | Step member `part` on `join.edges`, minted, never reused or derived from a column name (3.3)                                                                                                                                                                                                                                                                                                                                                                                                                          | Additive                                                                    |
| 4       | Edge key form `<part>/<key>`, or `<part>/<from key>\|<to key>`, `\` and `\|` escaped in each key, for an edge the step reduces to one per end pair (3.8), else `<part>/<copy id>#<row>`; row keys stay aliases                                                                                                                                                                                                                                                                                                        | Changes a listed meaning, one-way                                           |
| 5       | `columns` becomes a choice (absent means every column)                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Additive                                                                    |
| 6, 7, 8 | Choices `rows`, `except`, and `viaEnd` on `join.edges` (default `"target"`)                                                                                                                                                                                                                                                                                                                                                                                                                                           | Additive                                                                    |
| 9       | `repeated` on edge-making steps: absent means `repeatedEdges` decides                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Changes a default's reach                                                   |
| 10      | `join.merge` folds nodes an earlier step built: node 1 keeps its type, node 2's key becomes an alias, a kept unmatched node 2 moves into node 1's space (3.6); rows as new nodes are `join.node-values` with `unmatchedRows: "add"`                                                                                                                                                                                                                                                                                   | Changes a listed meaning                                                    |
| 11      | Type rule gains `part`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Additive                                                                    |
| 12      | Readable paths in saved styles, filters, timeline windows and runs (3.9): `graphty.type`, `graphty.load`, `_source.loads`, `graphty.space`, `graphty.key`, `graphty.time`, `graphty.weight`, `graphty.draft` and its five values; saved run parameters naming a node are `{ space, key }`                                                                                                                                                                                                                             | Additive, one-way                                                           |
| 13      | `graphs`: an ordered list of `{ id, name, sections? }`, written only with two or more graphs; the first graph stays in the top-level `sections` and its entry has no `sections` (6.4)                                                                                                                                                                                                                                                                                                                                 | Fills the reserved member, one-way                                          |
| 14      | Step member `off: true`, written only by the element (7.12)                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Additive, one-way                                                           |
| 15      | Graph ids are `graph_` plus a ULID                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Additive, one-way                                                           |
| 16      | A source no step names, or whose only steps are `off`, is kept and written back with its copy, and is no build input (no new build, not in `bindsTo.sources`); version 2 refuses it on open. A staged source's space reopens as a proposal (5.1). Conformance case: stage, save, reopen, save, and the source is still there                                                                                                                                                                                          | Changes a listed meaning                                                    |
| 17      | `join.link`, connect's "a node per row" form and `keys` stay refused; `ignoreCase` and `ignoreSpaces` (default `false`) become choices on every step but `join.add`; `join.edges` gains `unmatchedRows` and `join.add` `duplicateIds`, absent meaning the source's setting                                                                                                                                                                                                                                            | Additive                                                                    |
| 18      | Parse options `pointer`, `sheet`, `missing`                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Parser conformance cases only                                               |
| 19      | The graph-wide weight, time and location settings become views of per-source roles (3.9); mapping gains `timeEnd`, `timeSpells`, `timeParseZone`                                                                                                                                                                                                                                                                                                                                                                      | Changes element settings                                                    |
| 20      | Copy or reference is a per-source choice, copy by default (3.11). A file is referenced by its `path`, relative to the save location, or by a browser file handle written with no `path`; a source with nothing to name stays a copy (`W_SOURCE_NO_PATH`); a held copy is written back as read, its `path` rebased (3.11)                                                                                                                                                                                              | Extends a listed writer rule (version 2 refuses a reference with no `path`) |
| 21      | A node the reader added keeps `_source.loads: ["reader"]`; edits to other elements never appear there                                                                                                                                                                                                                                                                                                                                                                                                                 | Confirms the listed meaning                                                 |
| 22      | Reserved and refused (section 11): space names beginning `graph:`; `graphty.types` as a style, filter or scope path (the saved graph still writes it); scope and leaf members `match` and `named` (a selector's own `match` is unaffected); step member `action`; `read` members `latitude`, `longitude`, `coordinates`, `country`, `region`, `city`, `renamed`, and `time` / `timeUnit` on a step that makes no edges; `mapping.many`; step members `membership` and `compare`; the element writes no reader `merge` | Additive                                                                    |
| 23      | `clash` absent means `keep` (version 2 and today's element: `both`)                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Changes a default                                                           |
| 24      | Each element holds one type; the saved graph's `graphty.types` holds at most one item; between one source's rules a column-and-values rule beats a whole-source or whole-end rule, then the first in registry order wins                                                                                                                                                                                                                                                                                              | Changes a listed meaning                                                    |
| 25      | A referenced source whose copy changed opens held until Refresh (7.15); version 2 refreshes it on open                                                                                                                                                                                                                                                                                                                                                                                                                | Changes open behavior                                                       |
| 26      | A row with an empty key cell is left out and counted (4.3); version 2 keys it `<copy id>#<row>`                                                                                                                                                                                                                                                                                                                                                                                                                       | Changes a listed meaning                                                    |
| 27      | A node that no source's rows supply (3.1) is supplied by the sources whose edge ends reach it, and `_source.loads` lists them (3.1); version 2 writes `[]`                                                                                                                                                                                                                                                                                                                                                            | Changes a listed meaning, one-way                                           |
| 28      | Style binding member `unmapped: "skip"` on a `map` (3.7)                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Additive, one-way                                                           |
| 29      | `repeated` and `repeatedEdges` never reduce edges of two types, and reduce repeats whose weight meanings differ only by `first` or `last` (3.8); version 2 reduces all repeats, taking the first row's type                                                                                                                                                                                                                                                                                                           | Changes a listed meaning                                                    |
| 30      | `clash` may be rules keyed by working column name, `"*"` for the rest; new rule ids `min`, `max`, `mean`, `vote` (3.10)                                                                                                                                                                                                                                                                                                                                                                                               | Additive                                                                    |
| 31      | Reader `edit` operation member `picked`: the source whose value a pick or Use took (3.10)                                                                                                                                                                                                                                                                                                                                                                                                                             | Additive                                                                    |
| 32      | Warning `W_SOURCE_STEPS_IGNORED` `{ kind, pointer, graph }` on open: the file names sources and steps but embeds the graph, or its sources and steps build a graph other than the embedded one; the embedded graph applies and the sources and steps are left out (`graph` is null for the file's one graph)                                                                                                                                                                                                          | Additive                                                                    |

---

## 11. Later, and the limits this leaves

Deferred, not rejected. A name reserved here is refused today with no shape (section 10, item 22), so a later design can give
it one without breaking a saved file.

| Deferred                                                                                                                                                                           | Why later                                                                                                   | Reserved name                      |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| Combine two graphs into a new one                                                                                                                                                  | Re-minting source ids and moving keys between spaces reaches every saved reference                          | Space names beginning `graph:`     |
| Compare two graphs side by side; Membership (both / only 1 / only 2)                                                                                                               | Which nodes count as "only 1" depends on which sources supplied or only named them                          | `membership`, `compare`            |
| Merge two selected nodes (the inspector's pair Merge, `data.mergeNodes`)                                                                                                           | Reader edits on either node, aliases and refresh interact; the join's Merge covers the need                 | Reader `merge`                     |
| Referencing a folder (a File System Access directory) or a node file plus edge file pair; relocating moved files; checking a referenced file for changes while the project is open | Each file's own path or handle covers the need (3.11)                                                       | None                               |
| Conflict rules `newest`, `sum`, `longest`, `shortest`, list values, source trust weights, truth discovery (TruthFinder, ACCU), clustering variant spellings before comparing       | Need a time per value, list-typed columns, or many overlapping sources; clustering belongs with fuzzy joins | None                               |
| Several types on one node or edge                                                                                                                                                  | One type keeps colors, filters and grouping to one value                                                    | `graphty.types` (the saved plural) |
| Matching "only <source>", or nodes a source only named                                                                                                                             | Source sections filter their own elements                                                                   | `match`, `named`                   |
| Turning steps off by hand, reordering steps, grouped step rows, the graph "as of step N"                                                                                           | Edit and Delete cover the need; reordering changes precedence graph-wide                                    | Step member `action`               |
| Fan-out edges, one per node a translated end names                                                                                                                                 | Needs a second edge key form                                                                                | `mapping.many`                     |
| Location, time and renames on one step's `read`                                                                                                                                    | Needs per-step node roles                                                                                   | The `read` members in item 22      |
| Importing a later source's looks; a node name computed from label layers; Suggest fields; flagging held and incoming values that share no word                                     | Not needed by any phase                                                                                     | None                               |
| New graph from a staged source; steps exported as a recipe                                                                                                                         | Copy of a graph and per-source export cover the need                                                        | None                               |
| Expand, Load more and Collapse in a graph with several sources                                                                                                                     | Each expansion would rebuild every step, and the saved ledger does not say which rows an expansion added    | None                               |
| Grouping the `shell` and `bipartite` layouts by type                                                                                                                               | `layers` covers the need                                                                                    | None                               |
| Per-type and per-source counts in Graph values                                                                                                                                     | Not needed by any phase                                                                                     | None                               |
| A coverage report per role (`data.coverage`): elements with and without a weight, time or location, per type and source                                                            | No phase shows it; runs and layouts already report a skipped weight (8.6)                                   | None                               |
| An ordinal time source beside dated ones on one timeline                                                                                                                           | Needs a second axis                                                                                         | None                               |
| Reporting a source whose file states the other direction from the graph's                                                                                                          | Not needed by any phase                                                                                     | None                               |
| Grouping the table or a layout by source (From)                                                                                                                                    | A node can have several sources, so one group per node is not defined                                       | None                               |

Known limits, decided and reported:

- Style by type colors the types the registry holds when it is pressed; a later type is plain until
  the reader presses it again or edits the row.
- Merge folds only source 2's node rows. Nodes that source 2's edges name but its node rows lack
  stay in `source:<id>`, so a gene a partial annotation table misses appears twice; the preview
  counts them as Named only in 2.
- A project whose starting rows predate the draft row (5.3) has none: its preview shows on the card
  and in Before / After, unless the reader adds the row as a layer.
- Two name columns when both ends share a type (`sender_name`, `receiver_name`) stay two columns;
  only the API's `moveColumns` `to` says which end a column describes.
- An edge-only source joins in the interface only through Add, where its end columns hold node keys;
  matching an end on another column, an id-mapping table and a node per edge row are API only
  (`draft.step`).
- One direction per graph: a source whose file states the other direction is read under the
  graph's.

---

## 12. One-way doors and open questions for the owner

### 12.1 One-way doors (saved files keep them for years)

The owner settled the four save-format questions on 2026-11-16 (section 10); every other row is
the design team's call. He chose the app's copy-or-reference control on 2026-11-17: one Copy /
Reference switch for all files in the Save dialog, a gear popover for a per-file choice, Mixed when
they differ, refused rows disabled with their label (7.16).

### 12.2 Decided here (two-way doors)

- Defaults: Only 2 Keep, unmatched rows left out, edges run from node 1 to node 2.

---

## 13. What ships first

Each stage is useful on its own; a one-source project pays nothing at any stage.

1. **Element: sources and steps.** The build, removal, provenance, scopes, readable paths, roles,
   source-scoped filters and copy or reference; the current app keeps working through the simple path.
2. **Element: draft and preview.** `data.draft()`, the preview (5.6), `graphty.draft`, match counts.
3. **App: staged source and join.** The staged section, the join card, the key-overlap question,
   Before / After, the Fields and Preview tabs, conflict rules and picks, Steps and Remove: the
   owner's founding example
   (door entries joined to people and buildings).
4. **Table and inspector.** Type and source tabs, From, cell marks, provenance in the inspector.
5. **Splitting.** Chips and menu, Extract nodes, Parts and Type rules, the split preview.
6. **Refresh and replace.** The refresh draft, blocking step errors, reader edits reported.
7. **Analyze, layout, timeline, map by source.**
8. **Several graphs.**

Save-format names enter the version 2 writer once the session that owns version 2 takes section 10
into the format; until then the multi-source controls stay behind the version 2 saving experiment, so no reader commits a step the
writer cannot save.
