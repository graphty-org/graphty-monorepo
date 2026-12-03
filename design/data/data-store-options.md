# Managing graph data: options and recommendation

Status: recommendation, 2026-11-14; input for a design. Line numbers are from master at
`879b777f17`. Every part belongs to graphty-element unless a line says "app".

Background: `design/data/multiple-data-sources-analysis.md`. The version 2 save format
(`design/documents/version-2.md`) wins where it and the owner's 2026-10-19 decisions
(`design/data/data-management-requirements.md:530-577`) differ. Section 5 covers how saved
sections name nodes and edges.

## 1. Summary and recommendation

graphty-element keeps a copy of every source as read, named by a copy id: the cache, the refresh
baseline, and what the data section embeds or references. From the copies and the join steps it
computes **one node table and one edge table** of typed columns. A saved file names a node by its
**space and key** and an edge by its **source and key**; spaces are written, never inferred. The
reader's changes are one more source, the **reader source**, an ordered list of operations applied
after the joins, so a refresh never overwrites them. Refresh, removal and replacement are one
operation: a new copy, then rebuild. Whether saved results still fit the data is told by a
**build stamp** minted on every change to a build input, never by hashing the inputs.

## 2. Today

graphty-element holds one merged graph in four hand-synced copies and no copy of a source; one
edit re-freezes (`graphty-element/src/data/GraphStore.ts:919-932`); a type is a user attribute
`kind`; `"34"` and `34` must both match (`session/data.ts:6608-6620`); refresh merges parallel
edges and overwrites edits (`session/replace.ts:61-106`); saved edge references are positions in
`links` (`projectFile.ts:747-799`). Scale: up to 100,000 nodes and 1,000,000 edges
(`session/limits.ts:98-126`).

## 3. The options, question by question

| Question                   | Options weighed                                                                 | Chosen, and why                                                                                                                                       |
| -------------------------- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Authoritative copy         | The merged graph only (today); each source's rows plus a computed graph         | **Rows as read, previous copy kept while undo needs it**, in graph-format columns: the copy is the cache and the file payload                         |
| One table or many          | One per domain with type as a column; a table per type or per source            | **One node and one edge table in the working graph**; per-type and per-source tables are masks                                                        |
| Algorithms, layout         | Project the scope to a dense snapshot; positions by row index or by internal id | **Project and map back; positions row-aligned by internal id** (4.7); packages unchanged                                                              |
| Viewing the data           | One table filtered by type; scoped by type; rows as read; a refresh report      | **Scoped by type, plus rows as read and the report**, as neutral element APIs                                                                         |
| Internal id space          | The sources' ids; a hash of (space, key); a never-reused counter                | **A counter in memory** (4.3); files save keys only                                                                                                   |
| Node and edge types        | A user attribute `kind` (today); declared; guessed                              | **Declared, several per node, one per edge, never guessed** (owner, `design/data/multiple-data-sources-analysis.md:635`); types never decide identity |
| Lineage                    | Three partial stores (today); a tag per value; per element                      | **Per element**: the approved `_source.loads`                                                                                                         |
| Refresh and replace        | Patch by id and endpoint pair (today); re-read, key diff, rebuild               | **Re-read and key diff after an HTTP or hash check**; section 6                                                                                       |
| Are saved results current? | A hash of canonical build inputs; a stamp minted on change                      | **A stamp** (section 5): only graphty-element compares it, so it need not be reproducible by anyone else                                              |

## 4. The recommended model in detail

### 4.1 The parts and where they are saved

Section headers and `dependencies` are version-2.md's; `dependencies.sources` is a list of role
names. Dataset-bound sections add `bindsTo` (section 5).

| Part                                                                                                 | Section                   | What it is                                                                                                                                                                                                                                                              |
| ---------------------------------------------------------------------------------------------------- | ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Source copies                                                                                        | data (`graphty-data`)     | Each source's tables, current copy only, with its copy id and HTTP validators. **Embedded (the default) or referenced, the reader's choice per source whatever its size** (owner, 2026-11-14); a derived source, with nothing to fetch again, is always embedded        |
| Build stamp and direction                                                                            | data                      | `build`, a ULID minted whenever any build input changes; `directed`, the one direction input, and `repeatedEdges` (4.2)                                                                                                                                                 |
| Types                                                                                                | data                      | The type registry: per type, its declaring rules and a JSON Schema of the record it carries (4.4)                                                                                                                                                                       |
| Identity, lineage                                                                                    | data                      | Each saved node carries its space and key, each edge its source (`graphty.load`) and key, both `_source.loads`; the join history. No key map is saved                                                                                                                   |
| Reader source                                                                                        | data                      | The reader's operations, as a source of kind `reader`: always embedded, applied after the joins (4.6)                                                                                                                                                                   |
| Working graph                                                                                        | data                      | The merged graph as NetworkX node-link JSON (embedded rows only), recomputed on open, output only                                                                                                                                                                       |
| Column settings and issue decisions                                                                  | data                      | Renames in each source's `mapping` (4.5); type conversions in `conversions`, ignored issues and kept repeated edges (4.6). Hidden columns are a table-view choice, saved in view                                                                                        |
| File styles, annotations                                                                             | data                      | A GEXF `viz:` or Cytoscape.js file's per-element looks are columns of that source (`graphty.style.<source id>.<node                                                                                                                                                     | edge>.<key>`, read through the element's root path of that name, never `data.`, and never written into the node-link graph; the layers that paint them are dataset-bound and saved in view); a Cytoscape session, XGMML, CX or CX2 file's drawn annotations are the source's `annotations` (y up, file units, plus scale) |
| Join steps for new data                                                                              | recipe (`graphty-recipe`) | Joins by column, never by element, with filters, runs and layout, as `design/documents/recipe.md` commands; a step names a source by role                                                                                                                               |
| Pins, selection, every set, the filter in force, camera, run records, the layout record, layer order | view                      | The record a file is opened to (version-2.md, "Loading"); element references (section 5); sets are `set_` plus a ULID, each saved as `{ id, name, definition }` as version 1 writes it, the definition graphty-element's with its members written as element references |
| Notes                                                                                                | notes                     | Element references (section 5); notes are `note_` plus a ULID                                                                                                                                                                                                           |
| Computed positions, algorithm results                                                                | results, optional         | Not saved by default and rerun on open; saving them, and restoring without rerun, are the reader's options                                                                                                                                                              |

**The reader's changes go in data**: "share the data" must carry an edit.

**Join history and recipe** share one spelling. The history built this data, so a data section
file rebuilds alone; the recipe's steps apply to new data, and only when the caller asks (4.8).

**Step spellings.** A step is `{ "op": "join.<shape>", "source": <source id, or role in a
reusable section>, ...choices }`. `join.add` is version 2's own name for a plain load and for graphty-element's
`rows` shape; the other shapes reuse its `JoinShape` names
(`graphty-element/src/session/types.ts:2828`), and the steps take the choices `JoinChoices`' member names
(`clash`, `repeated`, `via`, `lookup`, `mapping`, `aggregate`, `unmatchedFrom`, `unmatchedRows`,
`compare`, `membership`, `names`), with `via` naming a source as the step's `source` does: by id in
the join history, by a role listed in `dependencies.sources` in a recipe. The element's
`unknownEnds` is saved in the step's source's `unmatched` (4.5); a step whose `unknownEnds` differs
from its source's `unmatched` is refused and reported. The element's
other choices have a home: `endKinds` is saved as `end` type rules on the step's source,
`kindIds: "scoped"` as that source's written `sourceSpace` and `targetSpace`, and `ignore`, which
only silences report warnings, is not saved, and the save reports that. A choice's
default is its schema default (4.8). A clashing column kept twice is named `<column> (<source
id>)`, never the label or file name (**one-way**). The closed set for version 2:

| `op`               | What the source's rows become                                                                                                                  |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `join.add`         | Its own nodes and edges, by its `mapping`; keys meeting in one space are one node                                                              |
| `join.merge`       | Nodes merged into the nodes their key names; with `compare`, a membership column for union, intersection and difference                        |
| `join.node-values` | Columns on the nodes their key names                                                                                                           |
| `join.edge-values` | Columns on the edges their key names; a required `edges` member names the source (a role in a reusable section) whose edge keys the rows match |
| `join.edges`       | Edges between the nodes each row's two ends name                                                                                               |

**Refused** (4.8): `join.link`, whose edges and value nodes come from no row and would need an
invented key, space, type and direction; connect's "a node per row" form; and any choice outside
the list (`keys` onto a graph column, `columns`, `ignoreCase`, `ignoreSpaces`). Saving one refuses
that part and reports it. A later data major can add them.

A source no step names is not built, and reported; a one-source file writes one `join.add`.
`replace` is not a step. A reader merge is a reader-source operation (4.6). Any other `op` is
unknown and holds the data section (4.8).

### 4.2 The working tables and their columns

Both tables are graph-format column sets on the existing `GraphStore` builder. Rows are dense
indices, renumbered by a compacting freeze as today, and never saved.

Reserved node columns (`graphty.`-prefixed ones are left out by the exporter,
`graphty-element/src/data/export.ts:1-25`):

| Column                      | Type                                                                | Meaning                                                                                                 |
| --------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| node id in the id map       | u32                                                                 | The internal id                                                                                         |
| `graphty.key`               | string, role `originalId` (`graph-format/src/types/columns.ts:179`) | The key, for lookup, display and export                                                                 |
| `graphty.space`             | dict                                                                | The space the key belongs to (4.3)                                                                      |
| `graphty.types`             | dict of type sets, role `kind`                                      | The node's declared types                                                                               |
| `_source.loads`             | dict of source sets                                                 | Which loads supplied the row; 1-2 bytes a row. A node only named by an edge saves `"_source.loads": []` |
| `graphty.pinned`, positions | u8; f32 x3 lent by reference                                        | Unchanged (`graphty-element/src/data/GraphStore.ts:101-109`)                                            |

Edges reserve the edge id (u32, the existing counter), `graphty.load` and `graphty.key` (the
edge's record key, 4.3), `graphty.types` (at most one type), `_source.loads`, and weight and
capacity as today.

**Direction.** The data section's `directed` member, always written, is the only direction input
(one setting per graph, `design/graph-format/graph-format-design.md:529-556`). Reader-drawn edges
follow it. The node-link graph's own `directed` is written from it and never read. A source
file's own direction (a GraphML `edgedefault`, say) goes in that source's `metadata`; a source
that disagrees with `directed` is read under it and reported. When the first edge-supplying source
is loaded, the element proposes that source's direction; the caller may change it. On an
undirected graph, `multigraph` is true when two edges join the same unordered pair.

**Repeated edges.** `repeatedEdges` is one data-section value, like `directed`, since the element
holds one for the whole graph (`DataConfig.knownFields`); it governs a repeat within a source and
between sources alike. No `data.*` config key is saved in the settings section: each has its home
here (`directed`, a mapping role, `repeatedEdges`, the key rule of 4.3), and a key with no home
(`idCoercion` other than canonical, `positionScale`, the time end, spells and parse-zone paths) is
refused on save and reported, by the refusal rule (4.8).

User columns: one typed column per attribute name across all types. When two types declare one
name with different dtypes, it widens in graph-format's inference order (`bool -> i32 -> f64 ->
string -> json`, `design/graph-format/graph-format-design.md:953-958`), reporting
`W_COLUMN_WIDENED`.

### 4.3 Ids: spaces, record keys and the in-memory key map

**Three identities.**

| Level                                                     | Saved?                                               | Used for                                  |
| --------------------------------------------------------- | ---------------------------------------------------- | ----------------------------------------- |
| Row index (u32)                                           | Never                                                | CSR, kernels, GPU and render buffers      |
| Internal id (u32 per domain, branded in TypeScript)       | No; minted again in step order on open               | Reader state, undo, the in-memory key map |
| Record key: (space, key) for nodes, (load, key) for edges | Yes: on saved nodes and edges and in every reference | Matching, binding, display, export        |

**Spaces.** A space is an opaque string. Every key a source's `mapping` declares carries one,
always written: `space` for the node key, `sourceSpace` and `targetSpace` for the edge ends. A
space is compared exactly, after Unicode NFC normalization; it is never inferred, from a type or
from another source's rows, and never parsed, so no prefix in it means anything. Two sources whose
keys share a space merge on equal keys; keys in different spaces never meet. Types do not decide
identity (4.4).

**The names a writer proposes.** When a source is loaded, the element proposes a space for each
key, and the caller may change it:

- a key column whose whole table declares one type (`kindName: "account"`): the type's name,
  `account`;
- a shared id system the caller names: `shared:<name>`;
- otherwise: `source:<id>`, the source's own id.

**Space overlap** (owner question, settled 2026-11-14). Only the node-key column of a `join.add`
step asks; edge ends (`sourceSpace`, `targetSpace`) and the merge and values steps name existing
keys on purpose and always keep the proposed space. When such a node key would add keys to a space
that already holds keys from another source, the load plan reports how many keys overlap, and the
caller chooses: merge (keep the proposed space, `account`) or keep separate (`source:<id>`). With
no overlap there is no question. An API caller that does not choose gets keep-separate and the
warning `{ code: "W_SPACE_OVERLAP", params: { source, space, count } }`; the graphty app always
previews and asks. Either way the mapping records the resolved space, and a refresh reuses it and
asks nothing again.

**Record keys, in order of preference.**

1. The declared key column (one; a composite key would be a later mapping member).
2. Else the row is keyless (`W_SOURCE_UNKEYED`): its key is `"<copy id>#<row from 0>"`, node or
   edge alike. It binds only to the same copy; a refresh is honestly remove-all plus add-all for
   it. A bare row number is never a key.

With `key` absent, every node row is keyless; nothing is read from a column the mapping does not
name. A keyless node row is always in the space `source:<source id>`, and `nodes.space` is written
exactly when `nodes.key` is. A file's own ids (GraphML `n0`, a node-link `id`) are only what the element proposes as the
key column at load time, and the chosen column is written to `mapping.nodes.key` like any other
role. Proposed ids that are exactly a 0..n-1 or n0.. sequence are reported
(`W_SOURCE_IDS_SEQUENTIAL`) so the reader can declare a real key.

A key is always a string: a number as ECMAScript `Number::toString` writes it, so `34`, `34.0` and
`"34"` are one key; a boolean as `true` or `false`; an integer id the parser cannot hold exactly
refuses its row, reported. A row whose node-key or edge-end cell is null or the empty string
has no key: the row is left out of the build and counted (the element's `counts.rejected`); it is
never keyless and never keyed by its text. An edge row whose edge-id cell is null or empty is
keyless instead and takes `"<copy id>#<row>"`: the keyless form applies per row, so a source where
only some edges carry an id (payments with an event id, logins without) keeps them all. A null
cell matches no type rule `values`.

**Edge record key**: `{ load, key }`, `load` the id of the source whose row made the edge, and
`key` its `edgeId` value, else (no edge-id column, or an empty cell) the keyless form. Repeated ids within one source follow
`duplicateIds`: a repeated `edgeId` keeps the first row's edge and its ends; under `merge` the later
rows' values are written onto it (later rows winning) and their ends are never read; under
`refuse` the source is refused. An edge built from several rows (`repeatedEdges` other than `keep`, `aggregate`,
`repeated`, or two sources supplying one edge) takes the record key and its edge type from the
first row read, in join step order, then row order. The ends are not part of the key: the source names the edge.

**Duplicate keys** follow the existing `duplicateIds` option (`"first"` default, `"merge"`,
`"refuse"`) in every build; rows it drops show in the source-rows view with a reason.
`duplicateIds` governs a key repeated within one source's copy only, as graphty-element's option
does. A key that another source already supplied is a meeting, decided by that step's join choices
and then by precedence (4.6 step 2); it is never a duplicate.

**The key map** is an in-memory index, rebuilt on every open and build, from every record key to
its element's internal id, with a state per id: `live`, or `dormant` (no source supplies it now;
the id comes back if the key does, so a pin or edit made this session survives a refresh that
briefly drops the row). It is not saved. The owner decided matches are recomputed from the stored
rule on open and the project "never stores matched pairs"
(`design/data/data-management-requirements.md:571-573`), so a second record joining a node is
found through the join steps or the reader source on each build.

**Refreshing keyless rows.** During a live refresh the element may match old keyless rows to new
ones in memory (by their values; an internal, two-way door) and rewrite the open sections'
references to the new keys, the reader source's operations included. This matching is never saved: a section file not open at the time
keeps its old references unbound, reported.

**Re-keying.** When a source's keys change (12 becomes 120, or a new key column), the caller passes
a map of old key to new key, applied before the diff. The element rewrites the references in every
open section at once, the reader source's operations included. A standalone section file that was
not open during the re-key keeps those references unbound and reports them. Without a map the
change is remove plus add, reported as such. Nothing is logged in the file.

**What the file holds.** Each saved node carries `"graphty.space"` and `"graphty.key"`; each edge
carries `"graphty.load"` and `"graphty.key"`. graphty never writes a node-link `key`. The
node-link `id`, `source` and `target` are per-file handles (the internal id), since a key repeats
across spaces. A user column named after a node-link member (`id` on nodes; `source`, `target`,
`key` on edges) is never written into the graph; its source keeps it in its copy.

### 4.4 Types

The type registry is part of the data section: types are facts about this data, and recipe steps
and style layers name types by name only. Each entry is a closed object: `name` (its id in the
file); `kind` (`node` or `edge`, as the element's `ColumnRef`); `plainName`, which an app may replace; `rules`; and `schema`,
the JSON Schema (draft 2020-12, owner, 2026-10-19,
`design/data/data-management-requirements.md:568-571`) of the working record it carries, which
decides dtypes. Beside standard keywords it uses graphty's `unit` and `measurement`
(`categorical`, `ordinal`, `quantitative`, `time`; an open set); an ordinal column lists its
values in order in `enum`. What a column is for (key, ends, weight, time, location) has one home,
the source's `mapping`. A `dependencies.columns` entry is `{ "kind", "name", "schema" }`: `kind`
(`"node"` or `"edge"`, required) and `name` spelled as the element's `ColumnRef`, as view's
`hiddenColumns` are, and `schema` in this dialect; mapping a section to new data matches the
column within that table only. Saved nodes and edges carry `"graphty.types"`, a list (at most one item on an edge),
so a NetworkX reader gets types without evaluating rules.

**Declaring rules.** `rules` is a list, since one type can come from several sources (accounts
from a customer file and from a transactions file). Each rule is a closed object:

| Member   | Holds                                                                                                                                                                                          |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `source` | The source id                                                                                                                                                                                  |
| `end`    | Node types only, and only for an edge source: `"source"` or `"target"`. The rule types the nodes that source's edge rows name at that end. Absent: the rule reads the source's node rows       |
| `column` | The working column whose value decides (on the edge row when `end` is given); absent means every row it reads has the type (the element's `kindName`)                                          |
| `values` | With `column`: the cell values meaning this type, compared as exact strings after NFC, cells turned to text as keys are (4.3), so "Person" and "people" both list here; required with `column` |

```jsonc
"rules": [{ "source": "src_01JC..." }]
"rules": [{ "source": "src_01JD...", "column": "kind", "values": ["merchant", "Merchant"] }]
"rules": [{ "source": "src_01JD...", "end": "target", "column": "counterparty_kind", "values": ["device"] }]
```

A node row matching several types' rules has them all; an edge row takes the first matching type in
registry order. A row matching no rule gets the default type of its kind, which has no name and no
registry entry: it saves `"graphty.types": []`, and no type selector or scope can name it. Each
type's own `values` list is the value map: there is no separate map member. A node's types are the
union of the types of every row that supplies or names it, over all sources and `end` rules,
including rows `duplicateIds: merge` folds in; rows `duplicateIds: first` drops and edge rows left
out under `unmatched: leave-out` add none. The precedence of 4.6 step 2 does not apply to
`graphty.types`.

**Selecting by type.** The expression language cannot test list membership
(`design/documents/style.md`, "Expressions" rule 3), so selectors and scopes get one type form, `{ "match": "type", "types": ["merchant"] }` and
`{ "types": ["merchant"] }` (4.9), matching an element holding any listed type.

No label role: the label is styling (`design/data/multiple-data-sources-analysis.md:633-634`).
Untyped data gets the default types, so the simple case looks like today.

**What a space cannot do.** One id column holding two id systems whose values collide (a
`counterparty_id` holding merchant 12 and device 12) cannot be split by a type column, since a
space is per mapping role, not per row. The reader keeps them in one space or splits the column; a
composite key member could add this later without a breaking change.

### 4.5 Source records and copies

Each source record has exactly these fields:

| Field                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Holds                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | `src_` plus a ULID, minted by the element, never chosen by hand and never reused; the reader source's is always `reader`                                                                                                                                                                                                                                                                                                                                                                                                            |
| `label`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Display name, including any name the caller gives                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `kind`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `file`, `url`, `network`, `sample`, `derived` or `reader` (4.6)                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `format`, `options`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | The parser (`csv`, `graphml`, ...) and its parse options only, an open map its parser checks; identity or join keys found there are refused                                                                                                                                                                                                                                                                                                                                                                                         |
| `origin`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `copy`, the copy id: for file, url and sample sources `"sha256:"` plus lowercase hex of the bytes as read; for network, derived and reader sources a ULID minted whenever that copy changes. Plus: file (name, size, media type, and a POSIX `path` relative to the saved file, never absolute or above its folder, when the writer knows both), URL (address, size, media type, ETag, Last-Modified), network (the ledger, `graphty-element/src/session/sources/ledger.ts:1-30`, refresh input only), sample (dataset and version) |
| `mapping`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Per table, graphty-element's `TableMapping` names (`graphty-element/src/session/types.ts:2502`): `nodes: { key, space, weight, weightMeaning, time, timeUnit, latitude, longitude, coordinates,                                                                                                                                                                                                                                                                                                                                     |
| country, region, city, renamed }`(the location roles are graphty-element's`LocationKind` names, one                                                                                                                                                                                                                                                                                                                                                                                                                            |
| column each), `edges: { edgeId, source, sourceSpace, target, targetSpace, weight, weightMeaning,                                                                                                                                                                                                                                                                                                                                                                                                                               |
| time, timeUnit, renamed }`, so a source with a node table and an edge table keeps a time and a                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| weight for each. Each role is a working column name; an absent role means none, never the element's guess. `space` is written exactly when `key` is, `sourceSpace` and `targetSpace` always (4.3). A `label` role is saved as the version 1 migration saves it, a style layer reading that column; a save that cannot write that layer refuses the role and reports it. `renamed` maps source column name to working name, per table (a node and an edge column may share a name). A refresh applies the renames again. Closed |
| `settings`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Closed, the per-load choices only, graphty-element's names: `duplicateIds`, `unmatched`                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `annotations`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Drawn annotations and their scale (4.1), when the file had any                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `metadata`, `license`, `citation`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | The file's own header as graph-io read it (GEXF `meta`, GraphML graph keys and `edgedefault`, CX2 `networkAttributes`); optional license (SPDX, or text) and citation, which graph-samples fills from its dataset meta                                                                                                                                                                                                                                                                                                              |
| `copy`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | The rows (embedded), or absent (referenced); the only field saying where the rows are                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `columns`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Each copied table's parsed declarations (below); present exactly when `copy` is, except on the reader source, which never has `columns`                                                                                                                                                                                                                                                                                                                                                                                             |
| `loaded`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | When the current copy was read                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

**Working names everywhere.** A column's source name appears only in `renamed` and in its
`ColumnDecl.origin.title`. Copies, mapping roles, settings, type rules, issues, reader operations
and every other section use working names. A refresh renames the new bytes on read. A rename made in the session rewrites, in one step, the
embedded copy's and `columns`' keys, `renamed`, and every working-name reference in the data
section: mapping roles, type rules, `conversions`, `issues` and the reader operations' `column`. A rename onto
a name the same table already holds, or onto a reserved `graphty.` or `_source.` name, is refused
when the reader sets it, and holds the data section when read from a file (4.8). A source column
that arrives with such a name (a node-link graph graphty saved, read back) is kept in the copy, left
out of the build and reported, unless a mapping role names it; the reader may rename it away.
`graphty.style.` columns are the exception: they are file styles (4.1), built as such.

**An embedded copy is always tables**: an object whose only members are `nodes` and/or `edges`,
each an object of equal-length value arrays keyed by working column name, rows in the order read.
A node-link file is copied this way too, its `id`, `source`, `target` and `key` ordinary columns
and its graph attributes in `metadata`. Any other object in a non-reader source's `copy` is an
unknown `copy` form (4.8). Single-file projects therefore save their rows twice (copy and merged
graph); a reader for whom size matters references the source.

The copy comes with the source's `columns`: per table, graph-format `ColumnDecl`s keyed by working
column name (`name`, `dtype`, `components`, `itemDtype`, `nullable`, `role`, `refersTo`,
`default`, `options`, `origin`, `graph-format/src/types/columns.ts:218-250`). They are rebuild and
re-export input only (their `role` is never read for meaning; the type schema decides), and they
keep GEXF spells, yEd positions, declared defaults and GraphML key ids, which embedded copies,
never parsed again, would otherwise lose. An unset cell is `null` in a value array; a `json` column also
lists its unset rows (from 0) as `unset` in its `columns` entry, so its `null` is literal.
Conformance: a GEXF dynamic file and a yEd GraphML file, saved embedded and reopened, give the
same columns and re-export.

A copy holds the tables as graph-io parsed them; its values are never edited, its column keys
follow renames (4.5), and the previous one stays in
memory only while undo needs it. A referenced or refreshed source is parsed again with exactly its
`format` and `options`, never a guessed format: the copy id covers the bytes, not the parse, so a
semicolon CSV read as one column would pass it. An embedded copy and a referenced one carry the
same copy id, and a refetch is checked against it. A network source refetched while embedded is
compared with the held copy in memory and gets a new ULID only if its rows differ; a referenced
network source has nothing to compare on open, so its refetch always mints a new copy id and the
report names it as changed. Its keyless rows therefore get new keys on every open, and nothing can
rematch them. This is a reported limitation: when a saved reference or reader operation names a
keyless row of a referenced network source, the save report says it will not bind after reopening
and suggests embedding the source or mapping an edge id.

Copies also live in memory, the Cache API (raw bodies) and IndexedDB (parsed), which are
evictable caches only (https://web.dev/articles/storage-for-the-web).

### 4.6 The reader source and the build

The reader's own changes are an ordinary source of kind `reader` (owner decision), with id
`reader`, at most one per data section, always embedded. Its record has `id`, `label`, `kind`,
`origin` (`copy` alone, a ULID minted on every edit), `copy` and `loaded`; any other field, or any
other member in its copy, holds the data section (4.8).

Its `copy` is `{ "operations": [...] }`, an ordered list in the order the reader made them, applied
in order after the join steps. Each operation is a closed object:

| `op`     | Members                                                                                                                       | What it does                                                                                                                                                                                                                                                                                                                          |
| -------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `merge`  | `into`, `from`: node references                                                                                               | Merges `from` into `into`; `into` is kept, keeping its key; `into`'s values win where both have one. The merged node holds the union of both nodes' types and `_source.loads`. Every edge of `from` moves to `into` unchanged; no build rule runs again after an operation, so parallel edges and self-loops a merge creates are kept |
| `remove` | `node` or `edge`: a reference                                                                                                 | Drops the element; a node takes its edges with it, whatever `unmatched` says, and they are not reported as `W_EDGE_END_MISSING`                                                                                                                                                                                                       |
| `add`    | `node: { space, key }`, or `edge: { load: "reader", key }` with `from` and `to` node references; plus `columns`, plain values | Adds an element. Its `key` is a ULID minted when it is made, never `"<copy id>#<row>"`, since the reader copy id changes on every edit and would unbind every reference to it. A node's space is the caller's choice (proposed: `source:reader`)                                                                                      |
| `edit`   | `node` or `edge`: a reference; `column` (a working name); `value`; `was`, the value it replaced                               | Sets one cell; `was` lets a refresh tell when the source changed underneath it                                                                                                                                                                                                                                                        |

An operation that names an element no longer present applies to nothing, is kept, and is reported
like an unbound reference. Operations are written as recorded; a re-key, a rename (4.5) and a live refresh's
keyless rematch (4.3) are the only things that rewrite them. Type rules and the mapping's key, end and edge-id roles read only the
source's own values: an edit to a column one of them reads is refused, reported, and never saved.

**Applied fixes** are saved as what they did: reader-source `edit` operations, or a
`conversions` entry. Nothing records the fix itself.

**Type conversions** sit beside the sources in the data section, as `conversions`: a list of
`{ "kind", "name", "type" }`, the element's `ColumnRef` plus its `ValueType` (`text`, `number`,
`boolean`, `date`, `category`), as `setType` takes them
(`graphty-element/src/session/types.ts:1685-1693`). Each converts the whole working column across
every source, and a value that does not convert becomes `null`. This is the conversion's only
home; a type's `schema` only describes values. An untyped column keeps its conversion here, but has
no schema to hold a `measurement` or `unit`: that is a reported limitation (see version 1 files,
4.8).

**Data issues** sit beside the sources in the data section, as `issues`, with the member names of
graphty-element's `IssueState` (`graphty-element/src/session/issues.ts:194`):

- `ignored`: `{ "code", "kind", "name" }` per ignored issue, exactly the parts of the element's
  packed `IssueId`, as an object so a column name holding `:` stays unambiguous. `code` is the
  element's `IssueCode` (`padded-space`, `repeated-edge`, ...); `kind` (`"node"` or `"edge"`) is
  always written; `name`, the working column name, is written when the issue has a column
  (`decimal-comma:edge:amount` against `blank-id:edge`). This round-trips every `IssueId` the
  element mints; it names no source, since the element's id has none.
- `kept`: `{ "from": <node ref>, "to": <node ref> }` per node pair whose repeated edges the reader
  kept when `repeatedEdges` is `error`; an unordered pair on an undirected graph.

`build(source copies, join history, reader source)` is the single write path for source data:

1. Fold the join steps in order. Each step resolves its rows to record keys in their written
   spaces and asks the in-memory key map for ids, minting new ones in step order.
2. Gather each needed column across sources. A step's own `clash` and `repeated` choices decide,
   at their schema defaults when absent; a `join.add` step whose keys meet nodes already built
   follows its `clash` like any other step. Where no choice speaks, precedence decides: join step
   order, then row order within the copy (the row read first wins, as in minting; not
   `duplicateIds` `merge`), never the order of the `sources` list.
3. **Edge ends.** An edge naming a node no source supplies follows the existing `unmatched` option
   (`graphty-element/src/session/types.ts:2578-2582`): under `"add"` (default) the node survives as
   a named-only row with no attributes, counted as `W_NODE_NAMED_ONLY`; under `"leave-out"` its
   edges are removed, counted as `W_EDGE_END_MISSING`, and their ids go dormant until the end
   returns. Supplied means a node row of some source holds the key: a named-only node made under one
   source's `add` does not keep another source's `leave-out` edges, and an edge row left out is not
   read by `end` type rules.
4. Apply `conversions` in list order, then the reader source's operations in order, so an edited
   value is written as given and never converted.
5. Write into GraphStore's one long-lived builder and freeze once; a removal compacts and remaps
   every index-aligned buffer (`design/graph-format/graph-format-design.md:859-873`), costs in 4.7.

Every change replays every step. "A cell shows the reader's edit" follows from the edits being
applied last; dropping every edit is removing one source.

### 4.7 Keeping the working graph up to date

A cell edit is a reader operation plus an in-place write through `mutableData()`
(`graph-format/src/types/columns.ts:421-497`): no freeze. A column change (a text edit, a
values-only refresh) is published with `withColumns()`
(`graph-format/src/snapshot/graph-snapshot.ts:971-977`): O(n). A topology change is builder writes
and one freeze: O(n+m) and a GPU upload. Each mints a new `build` stamp (section 5).

**Node order.** Ids are minted in step order (join step order, then row order). A refresh appends
new nodes at the end, so before a seeded layout runs from scratch the element sorts nodes into
step order (one freeze) and a seed gives the same drawing however the data arrived. A running
layout keeps survivors in place and places only new nodes.

### 4.8 Persistence

Every version ever written is read forever. The merged graph stays NetworkX node-link JSON with
`_source.loads`; credentials are saved by slot name only.

**Defaults and schemas.** Every default lives in its section's JSON Schema and is frozen for that
section's major version: an absent member has one meaning forever, so nothing needs to be written
resolved. A changed default bumps the major of every section that can hold the member (view run
records included), and the migration writes the old default into older files. The data, view,
results and settings schemas are written before the next review of this design, with
`additionalProperties: false` on every closed object, and checked against graphty-element's types
(`TableMapping`, `IssueState`, `CameraState`, `EngineVersions`, `RunRecord`, `ElementSet`). The schemas, not
this prose, are the home of member names.

**The refusal rule.** A save that cannot express something refuses that part and reports it.
Nothing is ever silently simplified. A save that refuses any part of the data section writes a
newly minted `build` in that file, so every saved run reads as stale (Partial) on reopen.

Opening a data section:

- Embedded copies: rebuild from copies, the join history and the reader source.
- Referenced copies: fetched again with network consent, as version-2.md "Loading" says: another
  copy id is a refresh, and a source never found supplies nothing and reports
  `W_SOURCE_UNAVAILABLE`. The save report names a referenced file source with no `path`.
- **Opening restores, it does not apply.** The data rebuilds from its own join history; the
  recipe's join steps are not replayed on it. Every set, the filter in force and the layout record
  are restored from view; the recipe's `set.define` and `graph.filter` are steps for new data only,
  and the recipe applies only when the caller asks (version-2.md, "Loading").
- **A loaded data section replaces the open data.** Adding one to open data (two reader sources,
  two `directed` values, two type registries) is refused and reported; the reader adds that file's
  sources instead.
- **All or nothing.** A value the reader does not know in a vocabulary that shapes the build (a
  join step `op`, a source `kind`, a `copy` form, an operation `op`) skips the whole data section
  and holds it unchanged under version 2's held-section rule. So does an unknown member of a closed
  object: a source's `mapping` or `settings`, a type entry or its rule, a join step, a reader
  operation, or a parse option its parser does not know, since ignoring it would build another
  graph under the same build stamp. It is never built in part. A value that only changes drawing
  (a `measurement`) falls back as container.md does for style channels.

**Version 1 files** become one embedded source (`kind: "derived"`) whose copy is the version 1
merged graph as tables, one `join.add`, the node ids as its key column in one space
(`source:<id>`), its types carried as a column under a type rule, and an empty reader source. Its
`metadata` holds the version 1 `sources` member verbatim (each original source's address or file
name, credential slot, license and citation), and each node's original `_source.loads` is the copy
column `version-1-loads`, so lineage and the address to fetch again survive. Ignored issues carry over unchanged,
since an entry names no source (4.6). Version 1 `columns.types` become `conversions` entries; a
measurement or unit declared on a column no type carries has nowhere to go and is reported as
dropped. The graph reopens exactly as it was saved, with every edit already in it. Edges with ids keep them;
others take the keyless key. A version 1 positional edge reference into `links` becomes
`{ load, key }` with the key of the edge at that position: its id when it has one, else
`"<copy id>#<position>"`. A migrated project cannot refresh one of its original
sources separately, which version 1 could not do either. Importing an original source again adds
its nodes in their own space beside the migrated ones; the migrated source is not refreshed by it.
A version 1 section document migrated without its project file keeps its edge targets unbound
(`W_REFERENCE_UNBOUND`), since the copy id is minted at migration; its node targets bind only when
it is migrated together with its project file.

### 4.9 API sketch

**Simple path** -- today's calls, with the new optional fields marked:

```js
const el = document.querySelector("graphty-element");
const data = el.session.data;
const csv = (url) => ({ type: "csv", config: { url } });
await data.import(csv("people.csv"), { mapping: { key: "person_id", kindName: "person" } });
await data.import(csv("rooms.csv"), { mapping: { key: "room_id", kindName: "room" } });
await data.import(csv("visits.csv"), {
    mapping: { rowsAre: "edges", source: "person_id", sourceKind: "person", target: "room_id", targetKind: "room" },
});
el.session.run({ op: "algo.run", algorithm: "pageRank", scope: { types: ["person"] } }); // new: a type scope
data.node("12", { space: "person" }); // new: space; a bare id in several spaces throws E_AMBIGUOUS_ID
const people = data.sources()[0].key;
const r = await data.refresh(people);
// r: { added, removed, changed, issues: [{ code, params }] }
await data.replaceSource(people, csv("people-2027.csv")); // identities kept by default
```

`kindName` declares a registry type and proposes its name as the key's space; `sourceKind` and
`targetKind` declare `end` rules (4.4) and propose the end spaces. The `data-source`, `nodeData`
and `edgeData` properties keep working as one source.

**Advanced path**: `data.ref(key, { space })`; `data.types()`, `declareType()`,
`attributes({ type })`; `data.snapshot()`, `data.mask({ type, source, filter })`;
`data.source(id).rows(...)` with a `RowReason` per row (`graphty-element/src/session/types.ts:2451-2470`);
`data.lineage(ref)`; `data.draft()` with `.refresh()`, `.replace()`, `.preview()` (which reports
space overlaps) and `.commit()` as one undo step; `replaceSource(id, input, { identity, rename,
rekey, force })`; events `data:changed` and `data:rebuilt`.

All outcomes are `{ code, params }`; the additions are non-breaking.

## 5. How saved sections name nodes and edges

Doors marked **one-way** are spellings that saved files keep for years.

**By record key, in every form.** A version 2 section is byte-identical in a full file or alone, so
an element reference in notes, view and results must mean something without the data section
beside it:

```jsonc
{ "space": "person", "key": "12" }                    // a node
{ "load": "src_01JCBP...", "key": "e3" }              // an edge with its own key
{ "load": "src_01JCBP...", "key": "sha256:9f2c...#41" }    // a keyless edge row
```

**One-way**: these field names and nothing else. `load` names the source that made the edge; no edge
object uses that name for an end, as graphty-element's edge member and node-link links use `source`.
`key` is the record key, never NetworkX's multigraph key; `key` is always a JSON string (4.3); `space` is
always written. Spaces and keys are compared as exact strings after NFC, applied when read
(source copies keep the bytes as read). A source id survives refresh and same-shape replace, so
renaming `accounts.csv` or moving a URL from `?week=46` to `?week=47` unbinds nothing.

**Binding.** A dataset-bound section binds in this order:

1. When `bindsTo.data` equals the open data section's `id`, or the caller agrees to bind it to
   other data: through the build's record-key index -- a node by (space, key), an edge by
   (load, key). Anything that does not match exactly one element is unbound.
2. A reference that binds nowhere is **kept, never dropped**: the section keeps it verbatim,
   re-saves it unchanged, binds it if a refresh brings the element back, and reports
   `{ code: "W_REFERENCE_UNBOUND", params: { section, pointer, ref } }`.
3. An unbound reference is part of its container's state. A set, a note's targets, a layer's id
   selector and the pins keep their unbound members through edits; an unbound member leaves only
   when the reader removes it, and the app can list them. The selection is the exception: selecting
   again replaces it whole.

Binding to other data maps each source id and space the section names to the open data's, with
the caller's agreement; the element proposes the source whose `origin` matches.

**Reusable sections never name elements.** Style, recipe and settings refer to columns,
calculated values (selected, hovered, pinned), types by name, sets by `set_...` id, results by run
name (`results.<as>`), and sources by role. Every source reference in them (a join step, the rule
tree's `source` leaf in a rule set or selector, the calculated source paths) names a role listed in
`dependencies.sources`. Binding maps a role by default only when exactly one open source has that
`label`; when none or several do, the role is unmapped and reported like a missing column. A writer
that would give two sources of one reusable section the same role refuses that part and reports it. Dataset-bound sections
name the source id. A writer leaves out and reports anything in a reusable section naming an
element; the view holds those.

**`bindsTo`.** Notes and view need only `bindsTo.data`: binding is by key either way, and a refresh
never makes a note or a pin wrong. Results also need to know whether the data changed since they
were computed. One project holds runs made at different builds (a run, a cell edit, another run),
so the results section carries only `bindsTo.data`, and each run record, and the layout record,
carries its own `bindsTo: { build, sources }`:

- `build`: the data section's build stamp when the run happened. A writer that changes any build
  input -- a source copy, a mapping or setting, a type, a join step, a kept pair, `directed`, a
  conversion, a reader operation -- MUST mint a new `build`. Equal stamps mean the results are current.
- `sources`: each source's copy id, by source id, the reader source included, so the report can
  say which source changed in words a reader understands ("accounts changed"). A run computed
  while a source was unavailable (`W_SOURCE_UNAVAILABLE`, or a referenced file the reader did not
  pick) leaves that source out, since its copy id does not change and no new `build` is minted.
  The open data's copy ids leave out every source that is unavailable now, by the same rule, and
  the test compares the two maps, keys included: a run made with a source present is stale while
  that source is missing.

Nothing is canonicalized or sorted for hashing anywhere. A hand-edited data section that keeps its
old stamp makes its results look current; the specification states the MUST, and that is the
accepted cost.

**Match, partial match, no match.**

| Case    | Test                                                                                            | What happens                                                                                                                 |
| ------- | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Match   | Same data `id`, and the run's `build` and `sources` equal to the open data's build and copy ids | Binds; the run restores as saved when rerun is off                                                                           |
| Partial | Same data `id`, anything else                                                                   | Binds; the report names the sources whose copy id differs, or says settings, types or joins changed; the run is marked stale |

The test is per run: one results section can restore one run as saved and mark another stale.
| No match | Different data `id`, or no data open | Reported, loaded only if the caller says so, then bound by key; the report names sources sharing a copy id |

**Rejected**: an internal id beside the key (needs a saved key map); positional edge references (an
edge-order change misattributes them); an edge named by its ends (the source and key already name
it, and ends change under merges and re-keys).

## 6. Refresh and replacement walkthroughs

### 6.1 Refresh with added, changed and removed rows

Setup: `people.csv` (keyed by `person_id`) and `visits.csv` (person to room edges, no edge id) are
loaded; the reader pinned Alice, noted Bob and one visit, edited Carol's team and ran PageRank. The
new `people.csv` adds two people, changes Bob's department and Carol's team, and drops Dave, whom
`visits.csv` still names.

Revalidate (HTTP validators for a URL, the copy id for a file; unchanged ends there), read a
new copy, check columns, and diff by record key: 2 added, Bob changed, Dave no longer supplied,
Carol changed under an edit. Matched keys keep their internal ids. Dave is still named by
`visits.csv`, so under `unmatched: "add"` he stays as a named-only node; under `"leave-out"` his
visits go and he and they go dormant. Build, mint a new `build` stamp, and commit as one undo
step.

| State             | Result                                                                                                                                                                                 |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Positions, pins   | Survivors stay put and Alice stays pinned; the layout places the two new people                                                                                                        |
| Notes             | Bob's note stays; a note on Dave stays while he is named-only, and is kept unbound if he goes                                                                                          |
| Keyless edges     | Only if `visits.csv` itself changed: its rows get the new copy id, the element matches them in memory and rewrites open notes; a notes file not open keeps its visit reference unbound |
| Reader edit       | Carol keeps the reader's team; the report carries `{ code: "W_EDIT_SOURCE_CHANGED", params: { id, column, was, now } }`                                                                |
| Algorithm results | Kept for survivors, marked stale; rerun on demand                                                                                                                                      |

### 6.2 Replacing with a same-shaped dataset

Setup: the reader replaces `people.csv` with next quarter's `people-2027.csv`.

1. **Shape check**: the key column exists; columns match by role, then name (6.3).
2. The source keeps its id, mapping, settings, types, steps, styles and filters.
3. **Identity choice**, an explicit option with a fixed default; the preview reports the overlap
   count but never decides:
    - `keep` (default): a refresh from a different origin. Matching people keep positions, pins,
      notes, edits, selection and results.
    - `fresh`: "the same keys now name other things". It mints a new data section `id`, drops the
      replaced elements' reader state in the same undoable step, and starts the layout over. A
      notes or view file saved before it no longer matches `bindsTo.data`, so it binds only if the
      caller agrees.

### 6.3 A dataset whose shape differs

Setup: the replacement dropped `team`, renamed `dept` (which has no role) to `department`, and
changed `age` from numbers to text.

Before commit the check reports `E_SHAPE_COLUMN_MISSING` (`{ column, usedBy }`, every layer,
filter, step and run naming it) for `team` and `dept`, and `W_SHAPE_COLUMN_RETYPED` for `age`. The
caller supplies a rename map (`dept -> department`, written into `renamed`), cancels, or commits
with `force: true`. Then a layer, filter or step naming a missing column is disabled and listed,
never deleted, and comes back if the column returns; a retyped column takes the new dtype and
disables numeric styles on it (`W_STYLE_TYPE_MISMATCH`); a missing key column cannot commit with
`keep`, only with `identity: "fresh"` or a re-key map.

## 7. What it means for each part

Algorithms and layout do not change. Styling's `data.*` paths become column reads. The app
consumes `nodePage({ type, source })`, `attributes({ type })` and `data.lineage(ref)`, and words
the space-overlap question. Export writes `graphty.key` as each id.

## 8. Migration and doors

| Step | What                                                                                                                                                                                                                                | Door                     |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| 1    | Defects with no format change: source ids minted as `src_` plus ULID; set ids as `set_` plus ULID; hand-run ids that skip every id a loaded section names; edges matched by key, not endpoint pair; edits reported, not overwritten | Two-way                  |
| 2    | Attributes become typed columns in GraphStore's builder; styles, algorithm inputs and `groupBy` read columns; records go                                                                                                            | Two-way (internal)       |
| 3    | Split the revision counter into cell, column and topology kinds                                                                                                                                                                     | Two-way                  |
| 4    | Keep source copies in memory; fill URL validators; add the Cache API and IndexedDB cache; route remove, replace, reload and refresh through the build                                                                               | Two-way                  |
| 5    | **Measure** in Chrome and Safari at 100k and 1M with churned ids against the prior analysis's target (redraw within 2 s of a refresh, memory under twice one graph)                                                                 | --                       |
| 6    | Internal ids, the in-memory key map, the type registry; delete `nodeIdSpelling`, `idPrefix` and `kindIds` once nothing reads them. `_source.loads` stays                                                                            | Two-way in memory        |
| 7    | The data, view, results and settings JSON Schemas, with every default and closed object, checked against graphty-element's types                                                                                                    | **One-way** once shipped |
| 8    | The data section's new members (4.1), element references and `bindsTo` (section 5), with conformance cases first; version 1 files migrate as one source                                                                             | **One-way**              |
| 9    | App: type tabs, source view, lineage in the inspector, the space-overlap question, refresh and replace reports                                                                                                                      | Two-way (app)            |

**One-way doors**, settled together before step 8: the element references and the keyless key
form; `bindsTo`, `build` and copy ids; source ids and the source record (4.5); `directed`; the
node-link `graph` member and its `graphty.` columns; the type registry and its rules; the reader
operations; the data `id`'s lifetime; the schema defaults; `dependencies`; the all-or-nothing rule
(4.8); the join step vocabulary.

**Needs the owner** (each changes his decision): storing merge links, renaming `_source.loads`,
saving earlier source copies, a merged-rows snapshot of referenced sources.

**Two-way doors** (decided here): the replace default, missing-column handling, the proposed space
names, one working table per domain, sparse columns, in-memory refresh matching of keyless rows,
report codes, the app's wording.

## 9. Alternatives rejected

A database engine in the browser (DuckDB-wasm, SQLite-wasm: megabytes, and render and algorithms
still need a typed-array snapshot); Apache Arrow JS (duplicates graph-format); SharedArrayBuffer
(needs a cross-origin isolated page).

**Removed and why.** Each needed a rule per edge case, and six review rounds kept finding more.

- **Keyless edges named by a hash `h` and a count `n`**: every hash input was a frozen rule. Now
  `{ load, key }` with the `"<copy id>#<row>"` key.
- **The canonical fingerprint and RFC 8785 hashing**: every member, order and absence had to be
  fixed. Now the minted `build` stamp and copy ids.
- **Spaces inferred from types or from other sources' rows**, and the `table` member of a type
  rule. Replaced by spaces always written and the `end` rule member.
- **`join.link`**, with its value-node spaces and link-edge direction. Refused until a later major.
- **`"copy": "graph"` and the node-link copy form.** Rebuilding a source from built output needed
  a list of conditions. An embedded copy is always tables.
- **Source column names in copies, mappings, settings and rules.** Every name had to say which
  kind it was. Working names everywhere.
- **The re-key log (`rekeys`).** A re-key rewrites open sections at once.
- **The source's `replaced` time.** A `fresh` replace mints a new data `id`.
- **`issues.fixed`.** A fix is saved as what it did.
- **The reader source as four keyed sets** (`edits`, `added`, `removed`, `merges`). Their
  interactions with the build each needed a rule. Replaced by an ordered operation list.
- **Per-source `settings.directed` and reading the graph's `directed`.** Replaced by one
  data-section `directed`.
- **Writing every member resolved, and holding a section for a missing one.** Replaced by schema
  defaults frozen per major.
- **Hand-chosen source ids** and the `:` ban. Ids are minted; names go in `label`.
