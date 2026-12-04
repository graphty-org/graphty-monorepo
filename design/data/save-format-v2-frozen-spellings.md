# Spellings the version 2 save format would freeze

File framing and values

- The section key decides a section's kind. An unknown key is held, with `W_UNKNOWN_KIND`. Third-party sections go under `sections`, keyed by a reverse-domain kind. `extensions` holds extension data only.
- Every file is I-JSON (RFC 7493): UTF-8, and an object with a duplicate member name is refused.
- A finite number is written as ECMAScript `Number::toString` writes it. Non-finite values are the strings `"Infinity"`, `"-Infinity"` and `"NaN"`, read as numbers only where the declared type is number.
- A key is always a string: a number as `Number::toString` writes it, a boolean as `true` or `false`. An integer too big to hold exactly is written as its decimal string and read as a number only where the column's schema declares number or integer.
- Spaces and keys are compared as exact strings after NFC normalization.
- The prefixes `graphty.` and `_source.` are reserved.
- Readable paths, read by their bare names in saved styles, filters, time windows and runs: `graphty.type`, `graphty.load`, `_source.loads`, `graphty.space`, `graphty.key`, `graphty.time`, `graphty.weight`, and `graphty.draft` with the values `new`, `changed`, `merged`, `removed`, `unchanged` (never saved as data). `graphty.types` is never a path. A saved run parameter naming a node is `{ space, key }`. A style or view layer reading one, or the one view `visibility` member reading one (filter, window, or a condition), is kept and written back, `W_UNKNOWN_MEMBER { section, pointer, reason: "E_UNKNOWN_ATTRIBUTE" }`, its pointer naming the layer or member.
- Reserved and refused, with no shape yet: space names beginning `graph:`; `graphty.types` as a style, filter or scope path; the members `match` and `named` on a `{ types }` scope and a `source` leaf (a selector's own `match` is unaffected); the join step members `action`, `membership` and `compare`; the `read` members `latitude`, `longitude`, `coordinates`, `country`, `region`, `city`, `renamed`, and `time` / `timeUnit` on a step that makes no edges; a step mapping's `many`; the reader operation `merge` (graphty-element writes none).

Element references and binding

- A node reference is `{ "space", "key" }`. An edge reference is `{ "load", "key" }`.
- A keyless row's key is `"<copy id>#<row from 0>"`, for nodes and edges alike: every node row of a source whose mapping names no key column, and an edge whose edge-id cell is null or empty.
- A row whose node-key or edge-end cell is null or empty names no node: it is left out and counted, `W_KEY_EMPTY { source, column, rows }`, as a load from any file format leaves it out.
- A `join.edges` step's edge key is `<part>/<key>` from its edge-id cell; `<part>/<from key>|<to key>` when the step reduces its rows to one edge per end pair, with `\` written `\\` and `|` written `\|` in each key; else `<part>/<copy id>#<row>`. Every row a reduced edge was built from keeps its own `{ load, key }` as an alias of that edge.
- A reader-added element's key is a minted ULID. A reader-added edge has `load: "reader"`.
- A keyless node row is always in the space `source:<source id>`.
- A clashing column kept twice (clash rule `both`) is named `<column> (<source id>)`, and exists whenever the held cell is filled, even when the values are equal. A source's own key column never clashes. A clash column is made again on every open and is in no copy; every source's own value of a cell stays in its copy whatever a rule shows.
- An edge reduced from several rows takes the key and `load` of the first row read, in join step order and then row order (under `last` too: it takes the last row's values but keeps the first row's edge-id cell), and lists every contributing source in `_source.loads`. Every source's copy keeps each row as read, the folded rows included, so a reopen reduces them again. Under `duplicateIds: "merge"` the first row read wins for every column too.
- `repeated` and `repeatedEdges` never reduce edges of two types into one, and reduce repeats whose weight meanings differ only by `first` or `last`, never by `sum`, `min`, `max` or an `aggregate`.
- Notes and view carry `bindsTo: { data }`. The results section carries `bindsTo: { data }`.
- Each results run, and the results layout, carries `bindsTo: { build, sources: { <source id>: <copy id> } }`. A source that was unavailable is left out of `sources`.
- An unbound reference is kept verbatim and stays in its container. The selection is the exception.

Data section, top level

- Members: `id`, `build` (a ULID), `directed` (always written), `repeatedEdges` (`keep` default, whatever the opening session held; `first`, `last`, `sum`, `min`, `max`, `error`), `sources`, `types`, `conversions`, `issues`, `joins` (the join history), and `graph`.
- `issues.ignored` entries are `{ code, kind, name }`: `kind` is `"node"` or `"edge"`, `name`, the working column name, is left out when the issue has no column.
- `issues.kept` entries are `{ from, to }`, both node references.
- `conversions` entries are `{ kind, name, type }`, with `type` one of `text`, `number`, `boolean`, `date`, `category`. They are applied after the joins and before the reader operations.
- All or nothing: an unknown `op`, source `kind`, copy form, or closed-object member holds the whole data section.

Source record

- The fields are exactly `id`, `label`, `kind`, `format`, `options`, `origin`, `mapping`, `settings`, `annotations`, `metadata`, `license`, `citation`, `copy`, `columns`, `loaded`.
- `id` is `src_` plus a ULID. The reader source's id is `reader`.
- `kind` is one of `file`, `url`, `network`, `sample`, `derived`, `reader`.
- `origin.copy` is `"sha256:"` plus lowercase hex of the source's bytes as read (never of parsed tables) for file, url and downloaded sample sources (a generated sample, which has no bytes, gets a ULID), and a ULID for network, derived and reader sources.
- `origin` details: for a file, name, size, media type and a POSIX `path` relative to the saved file (`%`, `#`, `?` and backslash are part of a name, never URL syntax); for a URL, `url`, `name`, `size`, `mediaType`, `etag` and `lastModified`; for a network source, a closed object `{ url, credentials: { slot }, etag, lastModified, ledger }`, `ledger` being graphty-element's `SourceLoadRecord` list; for a sample, dataset and version. A member the session did not record is left out. A file is referenced by its `path` or by a browser file handle, which graphty-element keeps in the browser's storage keyed by source id and copy id and writes as a source with no `path`; a referenced `file` source with no `path` is read through the handle the opening browser keeps, else it needs a file. A file source with neither is saved embedded, `W_SOURCE_NO_PATH { source }`. Every path, one written back as read included (a held source, a later graph's source, a data section held whole), is resolved against the opened file and written relative to the file being saved; one outside its folder is dropped, `W_SOURCE_NO_PATH`.
- `mapping.nodes` is `{ key, space, weight, weightMeaning, time, timeUnit, timeEnd, timeSpells, timeParseZone, latitude, longitude, coordinates, country, region, city, renamed }`.
- `mapping.edges` is `{ edgeId, source, sourceSpace, target, targetSpace, weight, weightMeaning, time, timeUnit, timeEnd, timeSpells, timeParseZone, renamed }`. `timeEnd` and `timeSpells` are columns; `timeParseZone` is an IANA zone name (absent: UTC).
- Weight, time and location roles are each source's own. graphty-element's graph-wide weight, time and location settings are their view and are saved nowhere else: written as the role of every source whose rows carry the column, except that a source the file named keeps its own roles while their setting is unchanged, and keeps its own when it does not carry a column chosen since; read back as the value every built source agrees on, else null, `W_ROLES_DIFFER { table, role, sources }` when they differ. A location setting no mapping member holds (`nodeLocationWithinPath`, `nodeLocationWithin`, `nodeLocationRole` with no column) is reported `W_MEMBER_LEFT_OUT` on save.
- In the mapping, an absent role means none. `space` is written exactly when `key` is; `sourceSpace` and `targetSpace` are always written. `renamed` maps source name to working name.
- `settings` is closed: `duplicateIds` (`first`, `merge`, `refuse`) and `unmatched` (`add`, `leave-out`).
- Parse options spelled as parser conformance cases: `options.pointer` (a JSON Pointer to the collection a JSON source reads), `options.sheet` (a workbook sheet by name), `options.missing` (cell texts read as unset, exact strings after NFC). A reader whose parser does not read one holds the data section rather than parse the source another way.
- An embedded copy is tables: an object with only `nodes` and/or `edges`, each an object of equal-length value arrays keyed by working column name, with `null` for an unset cell.
- `columns` is `{ nodes, edges }`, each holding graph-format `ColumnDecl`s keyed by working name. A `json` column lists its unset rows in `unset`. A column's source name appears only in `ColumnDecl.origin.title` and in `renamed`.
- A look a file gave is an ordinary column of its source, named like any column (a clash follows the `<column> (<source id>)` rule) and read as `data.<column>`. There is no `graphty.style.` column family and no reserved-prefix exemption for it.
- A version 1 migration keeps the old lineage in the copy column `version-1-loads`, and `metadata: { "version-1": { source, sources, loads, facts } }`.

Reader source

- Its record has only `id`, `label`, `kind`, `origin` (`copy` alone), `copy` and `loaded`.
- Its copy is `{ "operations": [...] }`, in the order made.
- `{ op: "remove", node | edge }`; a removed node takes its edges with it.
- `{ op: "add", node: { space, key } | edge: { load: "reader", key }, from, to, columns }`.
- `{ op: "edit", node | edge, column, value, was, picked }`; `picked`, the source id whose value a pick or Use took, is absent for a typed value. An edit read is written back as read while its cell holds its value (without `picked` once that source is gone).

Join steps

- A step is `{ op, source, ...choices }`. One source may be named by several steps; a source has at most one `join.add`.
- `op` is one of `join.add`, `join.merge`, `join.node-values`, `join.edge-values`, `join.edges`. `join.edge-values` requires an `edges` member.
- The choices are `clash`, `repeated`, `via`, `lookup`, `mapping`, `aggregate`, `unmatchedFrom`, `unmatchedRows`, `names`, `read`, `part`, `columns`, `rows`, `except`, `viaEnd`, `ignoreCase`, `ignoreSpaces`, `duplicateIds`, `off`.
- `join.add` carries only `clash`, `columns`, `duplicateIds` (and `off`); it reads every table through the source's mapping.
- `clash` is one rule, or rules keyed by working column name with `"*"` for the rest. Rules: `keep` (the default, also when absent), `overwrite`, `both`, `min`, `max` (numbers and ISO dates), `mean` (numbers), `vote` (a tie keeps the held value). The computing rules read every supplying source's own value of the cell up to the step; a cell a number rule cannot read keeps the held value, `W_CLASH_RULE_TYPE { step, column, rule, cells }`. An unknown rule holds the data section.
- `read` is closed: `{ table, key, space, edgeId, source, sourceSpace, target, targetSpace, weight, weightMeaning, time, timeUnit }`, the last four only on `join.edges`, never on `join.add`. `table` is `nodes` or `edges` (default `nodes` for node steps, `edges` for edge steps). A space is written exactly when its column is. An absent `weight` or `time` means the source's role, `null` none.
- `part`: a positive integer on every `join.edges` step and no other, minted by graphty-element, unique among its source's steps, never reused, never derived from a column name.
- `columns`: the working columns a step brings besides its role columns; absent means every column (on `join.add`, every column no other step of the source moves onto nodes); `[]` none.
- `rows` and `except`: closed `{ column, values }`, values compared as exact strings after NFC.
- `viaEnd` on `join.edges` only: `source` or `target` (default).
- `repeated`: `first`, `last`, and `both` on `join.edges` only. Absent: `first` on node steps; on `join.edges` the graph's `repeatedEdges` decides.
- `unmatchedRows` on `join.node-values` (`leave-out` default, `add`) and `join.edges` (absent: the source's `settings.unmatched`). `duplicateIds` on `join.add` only (absent: the source's setting).
- `ignoreCase` and `ignoreSpaces`: booleans, default `false`, on every step but `join.add`; case compared lower-cased, spaces compared with every white space character removed.
- `off: true`, written only by graphty-element: the step is kept and listed, not built. `off` is never `false`.
- `join.merge` folds the nodes an earlier step of the same source built into the nodes its field names: node 1 keeps its type, node 2's key becomes an alias, a kept unmatched node 2 moves into node 1's space. Rows as new nodes are `join.node-values` with `unmatchedRows: "add"`.
- Refused, no spelling: `join.link`, connect's "a node per row" form, the choice `keys`.
- Precedence when no choice decides: join step order, then row order.
- A source no step names, or whose only steps are `off`, is not built, is no build input and is not in `bindsTo.sources`; it is kept and written back with its copy and its off steps as read, never refused on open. Its mapping's spaces reopen as a proposal.

Types

- An entry is closed: `{ name, kind, plainName, rules, schema }`, with `kind` `"node"` or `"edge"`.
- A rule is closed: `{ source, part, end, column, values }`, with `end` `"source"` or `"target"`; `part` names one `join.edges` step of the rule's source.
- `schema` is JSON Schema 2020-12 plus `unit` and `measurement` (`categorical`, `ordinal`, `quantitative`, `time`). An ordinal column lists its values in order in `enum`.
- The default type has no name: a node or edge of that type writes `"graphty.types": []`.
- Each node and each edge holds exactly one type; `graphty.types` keeps its plural spelling and holds at most one item. Between one source's rules matching one row, a rule with `column` and `values` beats a whole-source or whole-end rule, then the first in registry order wins; between steps, the first step in build order sets a node's type.
- The type selector is `{ "match": "type", "types": [...] }` and the type scope is `{ "types": [...] }`.

Node-link `graph`

- Nodes carry `graphty.space`, `graphty.key`, `graphty.types` and `_source.loads` (the supplying sources in step order). A node no source's rows supply (only edges name it, in a file of any format) lists the sources whose edges reach it, and is no row of their copies; once no edge reaches it, or once it holds a value, it is a row of the sources that named it. A node the reader added writes `["reader"]`, and `reader` appears in no other element's `_source.loads`: an edit never adds it. A merge keeps the union of both nodes' loads. Every working column is written as a graph attribute, including key and role columns. A working column named `id`, `source`, `target` or `key` is written as `<name> (column)`.
- Edges carry `graphty.load`, `graphty.key`, `graphty.types` and `_source.loads`.
- graphty writes no node-link `key`. `id`, `source` and `target` are per-file handles. The graph's `directed` is written from the data section and never read.

View

- `runs` is one ordered list of run records `{ id, namespace?, as?, name?, algorithm, params?, seed?, scope, replayable? }`, with no `style`; `params` and `seed` left out when empty or unset; `derived: true` on every run whose id graphty-element minted (every hand-started run). A run id matches `[A-Za-z0-9_.:-]+`, at most 128 characters.
- `layout` is `{ id, algorithm, options, dimension, engine }`, `engine` being `EngineVersions`. The layout scope is not saved. The recipe's `layout.set` names `algorithm` only.
- `sets` entries are `{ id, name, definition }`, `id` being `set_` plus a ULID. When a recipe is applied under a namespace, a set id becomes `set_<ns>.<ULID>`.
- `visibility.filter` is either `{ on, where }` or the rule tree a set definition uses; a rule tree has `kind`, `{ on, where }` does not; `visibility.conditions` (keep, exclude and select, in one list); `visibility.window`, which is `TimeWindow`.
- Window bounds are `toISOString` strings, or numbers for raw values. `attribute`, `end` and `spells` are `data.<column>` paths.
- `camera` is `CameraState` without its type member; `controller` is the authority. `timeline: { at }` holds the playhead, as in version 1.
- `pinned` is a list of `{ node, position: { x, y, z } }`.
- `layers` and `order` (bottom first). `hiddenColumns` entries are `{ kind, name }`.
- Scope forms: `"graph"`, `"largest-component"`, `{ set }`, `{ where }`, `{ nodes }`, `{ define }`, `{ types }`. Bare `"selection"` and `"visible"` are never written.

Results

- `runs` are keyed by run id. A run's `namespace` and `as` are written only for recipe-made runs.
- Outputs are `nodes: { refs, columns }`, `edges: { refs, columns }` and `graph`.
- A run carries `seed` (an integer or null); it is the only seed, and caveats are written without one.
- A run's `engine` is `EngineVersions`: `{ element, algorithms, layout, plugins }`.
- `caveats` is graphty-element's `Caveats` without `notes`, `partialReason` and `seed`.
- `layout` is `{ id, algorithm, engine (EngineVersions), dimension, options, seed, durationMs (left out when not timed, never 0), bindsTo, nodes: { refs, columns: { x, y, z } } }`.

Reusable sections and headers

- `dependencies.sources` is a list of role names. `dependencies.columns` entries are `{ kind, name, schema }`.
- Header fields: `name`, `description`, `modified`, `license`, `$schema`, `created`, `authors`, `keywords`, `language`. There is no `revision`.
- A binding with a `map` may carry `unmapped: "skip"` (an element whose value the map lacks keeps what the layers beneath paint); `unmapped` needs a `map`.
- Style layers have no `kind`. Style gains `valueLabels`, entries `{ path, value, label }`. In a style section, `source.runId` holds the `as`.
- The settings section has two members: `settings`, keyed by dotted `CONFIG_KEYS` paths, and `playback`. No `data.*` key is written there.
- Notes ids are `note_` plus a ULID.

Rules frozen with the spellings

- Each section's defaults are frozen per major version in its schema. Changing a default bumps the major of every section that can hold the member.
- Every closed object is closed in its schema (the keyword is the schema's choice). `camera.type` is forbidden on `camera` and on `views[].camera`.
- A writer that changes any build input MUST mint a new `build`.
- A save that refuses any part of the data section writes a newly minted `build`, including the first save after an open.
- A view run record carries its id as `id`. A run that cannot be replayed exactly carries `"replayable": false`.
- The camera is graphty-element's `CameraState` (without its type member), beside `dimension` (2 or 3) and `controller`.

Also frozen (shapes the code writes, mostly carried from version 1 or graphty-element types)

- Header: `kind`, `version`, `id`, `generator { name, version }`, `origin { from }`, `extensions`, `dependencies`, `bindsTo`. View and settings sections are version 1; the rest version 2.
- Wrapper: `sections` keyed `data`, `style`, `recipe`, `settings`, `results`, `notes`, `view`. `graphty-sources/v2` and `graphty-assets/v1` are read only, as version 1 migration input.
- Data: node-link `graph.multigraph` and `graph.graph`; `ColumnDecl.nullable`. Reader-added nodes are in space `source:reader`. A reader `add` always writes `columns` (`{}` when empty) and `dtypes`. A generated sample's `origin` is `{ copy, generator, params }`, with `format` `"json"`. The reader source's `label` is whatever the caller gave; graphty-element writes no default text.
- View: `views [{ name, camera }]`, `selection { nodes, edges }`, `viewRotation`, `framing { extent, padding }`, `visibility.showContext`, `visibility.hidden`; window `step`, `nodes`, `missing`, `mode`, `timeZone`; layer selectors `ids` and `member` (with `of`); set definition kinds `fixed`, `rule` and `path`, with `reading` and `directed`.
- Results: a run's `algorithm`, `params`, `durationMs` and `fields [{ name, kind, type }]` (required).
- Style: top-level `palettes`, `shaders [{ id, text }]`, `tree { layer }`, `assets`; layer `row`, `userData`, `enabled`, `target`; `source.by` (`run`, `template` or `plugin`; a layer the reader made has no `source`, in style and view alike, and so does a layer a file's own styles made: it is an ordinary layer); `dependencies.types`, `dependencies.results`.
- Recipe: `graph.filter { where, on, dropIsolated, description }`; `algo.run` adds `sample`, `exact`, `recordedCapSeconds`, `recordedPrecision` and `style`; top-level `namespace`; `dependencies.results`.
- Settings: `playback { mode, step, missing, outside, timeZone, ageFade, results }`.
- Style tree rows: `folder`, `children`, `pin` (`top`, `bottom` or `none`), `locked`, `hidden`. Palette entries: `id`, `plainName`, `kind`, `colors`, `capacity`, `colorblindSafe`. Style layers have no `unmatched` member.
- Notes entries: `{ id, time, targets: [{ node | edge | graph }], text }`.
- Recipe `layout.set`: `{ id, algorithm, dimension, options?, description? }`.
- Copy column dtypes: `string`, `f64`, `json`.
- Style selectors: `match` forms `everything`, `has { path }`, `state { state }`, `expression { where }`, and the type selector. Layer `set` and `encode { by, scale, overflow }`.
- Rule-tree leaf kinds: `all { of }`, `source { sources, side }`, `expression`, `degree { min }`.
- Results caveats members: `exact`, `direction`, `weight`, `precision`, `method` (a neutral id, never English text), `facts`.
- Several graphs: the top-level member `graphs` is an ordered list of `{ id, name, sections? }`, written only with two or more graphs. The first graph stays in the top-level `sections` and its entry has no `sections`; each later entry's `sections` holds only `data`, `view`, `notes` and `results`. A graph id is `graph_` plus a ULID. A reader that opens only the first graph writes the later ones back as read (paths rebased) and reports each of their sections `W_SECTION_KEPT { section, version, reason: "graphs", graph }`; a `graphs` it cannot read holds every graph section.
