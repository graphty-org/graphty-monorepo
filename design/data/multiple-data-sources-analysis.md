# Multiple data sources: features and requirements analysis

Status: analysis, 2026-11-14. Input for a design; not the design itself. Paths are relative to the
repository root; line numbers are from master at `cafe4be680`.

---

## 1. Summary

**The problem.** graphty-element and the graphty app were built around one graph: one id space,
graph-wide column roles, one data table, one "last load". Sources were added later as a record of
changes to that merged graph, so every join screen hit a missing primitive: which source wrote a
value, per-source settings, ids that stay apart, a table split by node type. Yet 9 of 12 analyst
personas and 13 of 25 designloom workflows need more than one source.

**How we would build it from a blank sheet.** Five ideas:

1. **A source owns its rows**: its table or graph, its mapping (how rows become nodes and edges),
   its settings (id column, node or edge type, weight, time, location, direction) and a stable id
   that is never reused.
2. **The drawn graph is computed from the sources by a recipe**: ordered declarative steps (add,
   merge by key, annotate, connect, link by shared value, combine graphs), then the filters.
   Removing or refreshing a source recomputes; nothing is "reverted". Master already exports a
   recipe document (`session.recipe()`, Export > Recipe); the design extends it.
3. **Values are kept per source; the shown value is a rule.** Disagreement is a reported fact;
   one rule (reader edit, then source order) picks what is shown.
4. **Identity is explicit and previewed.** Two records become one node only by a stated rule (a
   key column per node type, optionally through a mapping table). The app previews every second
   source (matched, new, untouched, conflicts, duplicate keys) over an element draft API; an API
   caller may commit directly.
5. **Downstream code sees one resolved graph plus two calculated values.** Algorithms, layouts,
   the GPU package and plugins get one snapshot with per-source settings resolved per element;
   anything that reads a path can read "which sources supplied this" and "what type is this".

A project can hold several named graphs, each a recipe over its sources (owner-decided).

**The biggest decisions** (section 9 has the full list):

| Decision                                                                        | Recommendation                                                                                                  | Door                                           |
| ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| In memory: one merged graph, or source rows plus a computed graph               | Source rows plus a computed graph                                                                               | Two-way                                        |
| In the file                                                                     | Keep the owner-approved shape (embedded merged graph, `_source.loads`); add source rows as a new member         | One-way; anything non-additive needs the owner |
| How saved references (node id, edge ends) name an id space and an edge's source | Optional new fields; a bare id keeps meaning the shared space                                                   | One-way: every saved set, note, pin, selection |
| Where filters sit                                                               | After every combine step                                                                                        | One-way: recipe order is saved                 |
| Default identity                                                                | Exact match on a declared key; row numbers, generated and graph-file ids stay per source unless declared shared | Two-way behavior, one-way id spelling          |
| Same edge in two files                                                          | Two edges, kept apart by source; folding is a step option                                                       | Two-way behavior, one-way edge spelling        |
| The recipe                                                                      | Extend the shipped `graphty-recipe` version 1                                                                   | One-way: readers have downloaded it            |

**Where it touches the design.** Nearly everywhere (section 6): loading, sources list, join screen,
table, filters, selection, Find, inspector, notes, kept sets, scopes, styles, labels, algorithms,
grouping, temporal and geographic layouts, the assistant, undo, save, refresh, export, reports,
events and the public API. webgpu-graph-algorithms and the existing algorithms are unchanged (they
take snapshots and node sets); the algorithms package gains one addition, a bipartite projection.

---

## 2. Vocabulary

| Term                            | Meaning                                                                                                                                                                                                               |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Source**                      | One unit of loaded data the reader can name, inspect, refresh, replace and remove: a file, URL, network query, sample or table. Its stable id is never reused.                                                        |
| **Load**                        | One reading of a source; a refresh, next page or expand is another load. Today's code uses one object for both.                                                                                                       |
| **Table**                       | A source whose rows are not yet nodes or edges (attributes, an id-mapping table, a gene-set file).                                                                                                                    |
| **Mapping**                     | How a source's rows become nodes and edges: id column, edge-end columns, type, and weight, time and location columns. Saved with the source; re-applied on refresh. Labels are not in it: they are picked in styling. |
| **Kind (node type, edge type)** | What sort of thing an element is: person, building, gene, transfer. A node may carry several. "kind" already means "node or edge" in the element's API, so the saved name is open (section 9).                        |
| **Identity, key, id space**     | Identity is the rule that decides when two records are one node; a key is the column whose equal values mean "same node"; an id space is a scope in which an id is unique (one raw id in two spaces is two nodes).    |
| **Combine operations**          | What each incoming row becomes:                                                                                                                                                                                       |
| -- Append rows                  | More nodes or edges: a second supplier list, next week's transactions, a node file plus an edge file.                                                                                                                 |
| -- Merge by key                 | Rows about things already present merge into them by key; unmatched rows are added or skipped.                                                                                                                        |
| -- Annotate (enrich)            | A table's columns are added to existing elements by key; unmatched rows are reported, never added; several rows per element become a list, count, first value or aggregate.                                           |
| -- Connect                      | Each row becomes an edge between the two nodes it names, or a node with an edge to each thing it names (a door entry linked to person and building).                                                                  |
| -- Link by shared value         | Nodes connect because they share a value: two accounts with one phone. Drawn as edges or through a value node.                                                                                                        |
| -- Keep separate                | Sources stay in separate named graphs, matched by key only to compare: union, intersection, difference.                                                                                                               |
| **Provenance**                  | Element level: which sources **supplied** an element (it was one of their rows) or only **referenced** it (an edge file naming a person; an annotation). Value level: which source wrote a given value.               |
| **Conflict**                    | Two sources give one attribute of one element different values: reported, never resolved silently.                                                                                                                    |
| **Refresh, replace**            | Reading a source again and recomputing what is built on it, keeping the reader's work; in a replace the reader supplies the new copy.                                                                                 |
| **Recipe**                      | The ordered steps that build a graph from sources: loads, identity rules, combine steps, filters, derived graphs. What refresh replays.                                                                               |
| **Reader overlay**              | The reader's own edits, added and deleted elements, kept apart from source values and applied on top.                                                                                                                 |
| **Working graph**               | The computed graph after filters: what layouts, algorithms and export act on.                                                                                                                                         |
| **Named graph**                 | A graph in a project with its own id, name and recipe.                                                                                                                                                                |
| **Member**                      | A named, typed section of a saved project file (data, sources, recipe).                                                                                                                                               |

---

## 3. Use cases

The personas and workflows under `design/designloom/` are unvalidated hypotheses. Frequency also
uses the persona-by-job grid in `design/data/data-management-evidence.md` (section C) and how often
the owner raised each case.

| Scenario (persona; workflow)                                            | Sources                                                                | Combine                                                                  | Needs to see and do                                                                                                                 | Frequency                  |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| Expression on an interaction network (genomics; Gene List + Expression) | STRING network; table of 10-40 gene columns; often an id-mapping table | Annotate by gene symbol, through a mapping table                         | Matched, unmatched, duplicate counts and unmatched ids before commit; "no value" distinct from low; re-join without doubled columns | Everyday; strongest        |
| People, buildings, door entries (owner's founding example)              | Three CSVs                                                             | Append two kinds; entries connect people to buildings, as edges or nodes | Pick a field in each source, choose merge or connect, see proposals first                                                           | Everyday                   |
| Node file plus edge file (Data Import and Validation)                   | Two CSVs                                                               | Append; ends match node ids                                              | Ends matching no node counted, not invented                                                                                         | Everyday                   |
| Developer embedding graphty-element (plugin-author personas)            | Node and edge files, or a graph plus records from their own API        | Append; annotate                                                         | Working code from the published docs; counts returned                                                                               | Everyday for third parties |
| Fraud ring (fraud; Fraud Ring)                                          | Transactions, accounts, devices, addresses, case list                  | Connect; link by shared device; annotate                                 | Shared-value links distinct from transfers; evidence per link                                                                       | Frequent in domain         |
| Path investigation (Path Investigation)                                 | Accounts, devices, transfers from different systems                    | Connect; link                                                            | Each path step shows the source stating it                                                                                          | Frequent in domain         |
| Criminal network (intelligence)                                         | Communications, financial, travel, surveillance                        | Append; resolve one person across sources                                | Record behind each edge; undo a merge per source; a sensitive source kept from the assistant                                        | Frequent in domain         |
| Threat hunting (cybersecurity)                                          | SIEM logs; threat-intel feeds                                          | Append; annotate or link indicators                                      | Which feed matched and when; frequent refresh                                                                                       | Frequent in domain         |
| Drug target discovery (genomics)                                        | Disease genes, interactions, pathways, drug targets: up to six         | Append; annotate; link                                                   | Database behind each edge; drop one and see what remains                                                                            | Occasional                 |
| Enrichment map; cluster and annotate (genomics)                         | Enrichment table plus gene-set (GMT) file or service                   | Nodes from one file, edges from overlaps; annotate clusters              | A graph from two non-graph files                                                                                                    | Occasional                 |
| Influencer identification (marketing)                                   | Follower graph; CRM or engagement table                                | Annotate by customer id                                                  | Unmatched customers counted; per-period comparison                                                                                  | Occasional                 |
| Supply chain (Supply Chain Risk)                                        | Supplier lists per ERP, geography, capacity                            | Merge by key; annotate                                                   | One node per supplier; quarterly replace keeping the analysis                                                                       | Occasional                 |
| Hub investigation (Hub Investigation)                                   | Two sources sharing a key                                              | Merge by key                                                             | Tell a real hub from one made by a duplicate key                                                                                    | Occasional                 |
| Knowledge graph (Knowledge Graph Construction)                          | Dozens of systems                                                      | Append per mapping; entity resolution                                    | Freshness per source; remove a bad source; trace an error to its input                                                              | Occasional, defining       |
| Recommender (Recommendation)                                            | Interaction logs, catalog, users                                       | Logs as edges between two kinds; annotate                                | Include or exclude one log; partition by kind                                                                                       | Occasional                 |
| Disease vs control (Condition Comparison)                               | Two networks, one id space                                             | Keep separate; union, intersection, difference                           | Values side by side; "A only / B only / both" with a legend; active graph clear                                                     | Occasional, defining       |
| Next period's data (Network Evolution)                                  | This and last period's file                                            | Replace keeping work, or keep both                                       | No doubled edges; earlier data kept as a graph                                                                                      | Frequent                   |
| Findings and reports (Findings Communication, Reproducible Session)     | Every network, table and result                                        | All                                                                      | Each finding cites its source; one file reopens every graph; report lists sources, versions, join rules, match counts               | Occasional, high stakes    |

Onboarding loads one file: multi-source controls appear only once a second source exists. Without
sources kept apart, readers get dropped attributes, doubled edges, split hubs, inflated degree and
no evidence chain, partial removal or refresh.

---

## 4. How other products do it

### 4.1 Comparison

| Product                     | Merge or separate                                                         | Identity                              | Conflicting values                                          | Provenance                         | Refresh              | Preview of effect                                          |
| --------------------------- | ------------------------------------------------------------------------- | ------------------------------------- | ----------------------------------------------------------- | ---------------------------------- | -------------------- | ---------------------------------------------------------- |
| Tableau relationships       | Separate; related per view                                                | Field pair                            | None: each table keeps its grain                            | Tables named                       | Extract              | Not needed                                                 |
| Tableau Prep                | Merge                                                                     | Suggested clauses                     | Both columns kept                                           | Union marks each field's input     | Flow re-run          | Best found: included/excluded bars, mismatched keys in red |
| Power BI / Power Query      | Model relates; Merge and Append                                           | Autodetect only when confident; fuzzy | Nested, expanded with a prefix                              | Applied Steps                      | Steps replay         | Estimated match count                                      |
| Qlik                        | Associate on shared names                                                 | Automatic                             | n/a                                                         | Tables named                       | Reload               | Unrelated values gray                                      |
| Alteryx, KNIME              | Merge                                                                     | Chosen key                            | Both kept                                                   | Workflow                           | Re-run               | Left-unmatched, joined, right-unmatched outputs            |
| OpenRefine                  | Reconcile                                                                 | Scored candidates                     | Human decision                                              | Per cell                           | Re-run               | Review queue                                               |
| Cytoscape                   | Separate networks; shared table per collection; merge makes a new network | Chosen column, exact                  | Strings joined with ";"; first number kept                  | None after merge                   | Re-import            | None                                                       |
| Gephi                       | Append, or new workspace                                                  | Node id                               | Last wins                                                   | One name per workspace             | Re-import            | Count afterward                                            |
| Kumu                        | Upsert into a master list; maps are subsets                               | Label, then label plus type, then id  | Overwrite                                                   | None                               | Live sheet           | None                                                       |
| Graphia                     | Attributes onto the open graph                                            | Auto-detected key, "% match"          | Replace checkbox                                            | None                               | Re-import            | Match percentage                                           |
| Neo4j, Memgraph, TigerGraph | Merge into one database                                                   | One key per node type                 | Last wins; Memgraph: "Import everything", "Merge" or "Skip" | None                               | Saved mapping re-run | Little                                                     |
| Palantir Foundry            | One object from several sources                                           | Key shared by every source of a type  | One owning source per property; edits layered on top        | Per property                       | Rebuild, edits kept  | n/a                                                        |
| Senzing, Gotham, Linkurious | Records kept; entity built over them                                      | Rules re-run on every change          | Per record                                                  | (source, record id); why / why-not | Replace by record id | Candidates                                                 |
| Maltego, i2                 | Merge on a chart                                                          | Type plus value; identity property    | i2: newest or preferred wins                                | i2: source references              | Re-run               | Confirm per match                                          |

Sources:

- https://help.tableau.com/current/pro/desktop/en-us/datasource_relationships_learnmorepage.htm
- https://help.tableau.com/current/prep/en-us/prep_combine.htm
- https://help.tableau.com/current/pro/desktop/en-us/multiple_connections.htm (blending)
- https://learn.microsoft.com/en-us/power-query/merge-queries-overview
- https://learn.microsoft.com/en-us/power-query/applied-steps
- https://docs.cloud.google.com/looker/docs/merge-queries-new-explore
- https://help.qlik.com/en-US/sense/November2024/Subsystems/Hub/Content/Sense_Hub/LoadData/associating-data.htm
- https://help.alteryx.com/current/en/designer/tools/join/join-tool.html
- https://hub.knime.com/knime/extensions/org.knime.features.base/latest/org.knime.base.node.preproc.joiner3.Joiner3NodeFactory
- https://openrefine.org/docs/manual/reconciling
- https://support.airtable.com/docs/linking-records-in-airtable
- https://manual.cytoscape.org/en/3.10.3/_sources/Merge.md.txt
- https://cytoscape-web.readthedocs.io/en/latest/Merge.html
- https://yed.yworks.com/support/qa/293/merging-two-or-more-graphs-from-separate-graphml-files
- https://github.com/gephi/gephi (ImportPlugin `AbstractProcessor.java`)
- https://docs.kumu.io/frequently-asked-questions/how-do-i-avoid-duplicating-data
- https://github.com/graphia-app/graphia (`ImportAttributesDialog.qml`)
- https://neo4j.com/docs/data-importer/current/mapping/
- https://neo4j.com/docs/bloom-user-guide/current/bloom-perspectives/
- https://memgraph.com/docs/memgraph-lab/features/csv-file-import
- https://www.tigergraph.com/docs/ui/graphstudio/map-data-to-graph
- https://www.palantir.com/docs/foundry/object-edits/how-edits-applied/
- https://www.palantir.com/docs/gotham/api/v1/revdb-resources/resolution/resolution-basics
- https://senzing.com/docs/entity_specification
- https://doc.linkurious.com/admin-manual/latest/entity-resolution-results/
- https://docs.maltego.com/support/solutions/articles/15000019246-advanced-entity-creation
- https://docs.i2group.com/anb/9.4.0/resolve_duplicate_data.html
- https://www.wikidata.org/wiki/Help:Ranking

### 4.2 Three structural patterns

1. **Separate graphs, explicit merge into a copy** (Cytoscape, Cytoscape Web, yEd, Gephi).
2. **One shared entity store, many views** (Kumu, Cytoscape's root network, Neo4j Bloom).
3. **Upsert into the one graph** (Gephi append, Kumu import, Graphia): nobody records who wrote
   what, so no one source can be removed or refreshed. This is graphty today.

The tools that refresh and unmerge well (Senzing, Foundry, Gotham, Linkurious) keep source records
untouched and compute the merged result from them.

### 4.3 Lessons for graphty

**Copy:** every source a named, listed object (BI tools, Cytoscape); keys suggested with a match
percentage and confirmed (Power BI, Qlik, Graphia), never matched on column names alone (Qlik's
synthetic keys, Airtable's exact-text duplicates); a three-bucket preview of matching rows, new
rows and untouched elements (Alteryx, KNIME, Tableau Prep), which no network tool offers;
the mapping saved and re-run on refresh (Neo4j,
TigerGraph, i2); identity declared per node type (Neo4j, Maltego, Foundry); conflicting values kept
and flagged (Wikidata ranks); reader edits layered over source values (Foundry); few named policies
(Memgraph's three duplicate options; Gephi's parallel edges keep / fold / count); an asymmetric
combine names its primary source (Tableau blending, Looker merged results); the recipe replayed on
refresh (Power Query, KNIME).

**Avoid:** silent first- or last-value wins (Cytoscape, Gephi, Kumu); merges that cannot be
explained or undone (i2 manual merge); one source name per workspace (Gephi); discarding records
at import.

---

## 5. Blank-sheet architecture

### 5.1 The model in one picture

```
Project
  sources   Source[]       each owns its rows, mapping, settings, origin facts
  graphs    NamedGraph[]   each = recipe over sources; one active per view

Source
  id        stable, never reused
  origin    file (name, digest) | url (address, digest, fetch time)
            | network (id, query, validators) | sample | derived (another graph)
  rows      as read, in the source's id space
  mapping   id column, edge ends, kind, weight / time / location columns
  settings  weight meaning, time unit + zone, location reading, direction, id space,
            repeated-edge policy, measurement declarations, value labels

NamedGraph
  recipe    1. combine steps (add, identity, annotate, connect, link, reader merge, combine graphs)
            2. reader overlay
            3. filters -> the working graph
  computed  one snapshot + per element supplied-by / referenced-by
            + per disputed value, each source's value
```

### 5.2 Sources as first-class objects

- **Stable identity**: an opaque id plus a short display key. Ordinary loads use a counter that
  only grows within a session (`graphty-element/src/session/project/ingest.ts:749-750`), but join
  sources take one past the highest key in use (`nextSourceKey`,
  `graphty-element/src/session/data.ts:6299-6305`) and a reopened file restarts from its saved
  keys, so after a removal a saved filter or style can select a newcomer.
- **Settings belong to the source** (owner: "weight should be a field that is defined when the
  data source is loaded"), with a graph-wide default, and are **resolved, not propagated**:
  computing the graph yields one weight column with one meaning, one time index, one location
  reading per node. Consumers below never learn about sources.
- **One provenance mechanism**, where today there are three: the provenance graph value, the
  `_source.*` attributes network loads write into user columns, and style layers a loaded file
  brings, scoped by format name (`graphty-element/src/session/sources/ids.ts:30-48`,
  `graphty-element/src/session/styles/fileStyles/fromLayers.ts:990-1031`).
- **Network expand and next page add rows to the same source**, one load and one undo step each;
  collapse removes what expand added; dependent steps replay incrementally.

### 5.3 Ids and namespacing

| Option                                                                    | Pros                                                         | Cons                                                                                                                                                  |
| ------------------------------------------------------------------------- | ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| One shared space; equal raw ids merge (today)                             | Zero steps when ids agree; saved references unambiguous      | Silent false merges: key-less CSVs both number rows 0..n (`graphty-element/src/session/draft.ts:1397`); a sample's 0..33 fuses with a generated graph |
| Every source its own space; merge only by rule                            | No accidents                                                 | Extra step always; every saved reference needs a space                                                                                                |
| Shared space only for declared keys; the app previews every second source | One step in the common case; accidents visible before commit | References to nodes outside the shared space need a space field                                                                                       |

**Recommendation:** the third. Row numbers and generated ids are always per source. A graph file's
own ids (GraphML, GEXF, JSON samples, often `n0..n33`) are per source unless the reader declares
them a shared key; the preview shows the overlap, so opting in is one click when it is real. Every
node keeps its raw id; an explicit id space ("this column holds Entrez ids") is how a mapping table
joins two id systems, absorbing today's `idPrefix` (network loads), `kindIds: "scoped"` and the
join branch's `JoinKey.onto`. Identity is declared per node kind where kinds exist.

**The cost in saved references.** The API and the save file name elements by a bare `NodeId` and
by `EdgeMember` (two ends plus an id or ordinal, no source or space) in fixed and path sets, note
targets (`graphty-element/src/session/notes/types.ts:20-47`), selection, pins, positions, filter
seeds, events, `find` and `neighbors`. Under the recommendation a bare `NodeId` keeps meaning the
shared space (all files saved today have only that one, so they stay valid), and references gain
optional fields: an id space on a node, a source on an edge. Additive, but every reference-taking
method and saved slice must carry them: the most expensive one-way door here.

### 5.4 Structure: how sources become one graph

| Option                                                                       | Pros                                                                           | Cons                                                                         |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| A. One merged graph, provenance per element and value (today; prior attempt) | Downstream unchanged                                                           | Provenance kept through every edit; removal must "revert", which fails today |
| B. Sources own rows; each named graph computed by a recipe                   | Removal, refresh, conflicts become a testable recompute; named graphs for free | Memory for rows plus snapshot; recompute cost                                |
| C. Tables related, not joined (Tableau relationships)                        | No duplication                                                                 | Every consumer resolves lookups; a renderer needs one snapshot               |
| D. Multilayer network, one layer per source                                  | Per-source edges distinct; stacked 3D view                                     | Most algorithms need a "which layer" choice                                  |

**Recommendation:** B in memory; annotate borrows C's lookup with a rule for several rows; a
stacked view is an app display over "supplied by". The file keeps the approved embedded graph
(section 9.2).

**Parallel edges.** Edge identity includes the source, so a pair stated by STRING and by a second
interaction database stays two edges unless the step folds them (keep / fold / count). Algorithms
then see parallel edges, which inflates degree and weighted results, so the preview counts edges
that duplicate an existing pair and runs record whether they were folded. Refreshing one source
never doubles edges: it replaces that source's rows.

**Memory and speed.** One source: the computed graph shares its columns. Several: only columns more
than one source writes need a per-source store. Recompute is incremental per changed source.
graph-format already has `GraphBuilder.addGraph` (merge-or-error by id, column widening,
`graph-format/src/builder/graph-builder.ts:1074-1100`), unused by the element. Provisional target,
measured before the save format is fixed: 100,000 edges in three sources; adding or refreshing one
redraws within 2 seconds, memory under twice one graph. Missing it widely argues for A.

### 5.5 Provenance and kinds

- **Element level** follows from the recipe; a reference never keeps an element alive.
- **Value level, by storage**: a value lives with its source; where sources disagree both are kept
  and "reader edit, then source order" picks the shown one (other policies can follow).
- **Reader edits** live in the overlay; a refresh that changes an edited value is reported (today
  it overwrites silently, `graphty-element/src/session/replace.ts:90-105`).
- **Kind** is declared per source (a constant, a column, or per edge end), list-valued, a
  calculated value and never a written column. Today the loader writes a `kind` attribute
  (`graphty-element/src/session/draft.ts:163`) that collides with a user's own. Kind is what the
  table splits by, partitions and grouping layouts read, link prediction pairs on, and identity
  rules are declared on.

### 5.6 Combine operations as declarative, replayable steps

Each step names sources by stable id and columns by name or role, never node ids, so it replays on
new data.

| Step                 | Reads                          | Produces                                        | Options                                                                                         |
| -------------------- | ------------------------------ | ----------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Add                  | A source with a mapping        | Its nodes and edges                             | Id space; repeated-edge policy                                                                  |
| Merge by key         | Two sources of one kind        | One node per key                                | Key per side; case and space folding; mapping table; duplicates: import everything, merge, skip |
| Annotate             | A table and a target           | Columns on matched elements; unmatched reported | Several rows: list, count, first, aggregate; clash: keep, overwrite, both with suffix           |
| Connect              | Rows naming two or more things | An edge per row, or a node per row with edges   | Per end: kind, key; unknown ends add or skip; existing edge: keep both, fold, count             |
| Link by shared value | Columns                        | Edges or value nodes                            | Hub cap; minimum shared; weight = shared count                                                  |
| Reader merge         | Records picked as one entity   | One node                                        | Per attribute: keep first, keep last, concatenate                                               |
| Combine graphs       | Two named graphs               | A derived graph                                 | Union, intersection, difference; a match rule, never stored pairs                               |

This is the owner's 2026-11-12 model (match a field in one source to one in another, then merge or
connect; extra cases are options). The interface asks "what does each row become?". Fuzzy
resolution is a later step of the same shape.

**The recipe document already exists.** `session.recipe()` returns a `RecipeDocument`
(`kind: "graphty-recipe"`, `version: 1`: sources, columns, joins, filter, ignored issues, styles,
naming no element; `graphty-element/src/session/recipe.ts:1-10`), downloadable from Export >
Recipe; the approved file decision names it the step history. The design extends it (ordered
steps, per-source settings, named graphs) under the same name and kind.

**Where filters sit.** Per-source filters shipped (PR #6262); the owner wants downstream work to
"only operate on the remaining nodes".

| Option                                                                                       | Pros                                    | Cons                                                                     |
| -------------------------------------------------------------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------ |
| Per-source filter before combine                                                             | A filtered row never joins              | Join results change with filters: the circle that sank the prior attempt |
| All filters after combine; a per-source filter is a rule scoped to what that source supplied | Combine reads unfiltered rows; no cycle | A filtered-out row still matches                                         |

**Recommendation:** after. The filtered result is the working graph for layouts, algorithms, paths
and export; a step needing pre-filtered rows gets a "keep rows where" option.

### 5.7 Refresh, removal and the reader's own changes

- **Removal always succeeds**: it drops the source, removes or disables steps reading it,
  recomputes, reports what went, and is one undo step. The reader can always get back to the data
  before a join.
- **Refresh** re-reads, shows a diff, recomputes dependent steps; stable row identity keeps pins,
  positions, edits and selections. Network loads refresh today; URL loads record a body digest and
  fetch time but no HTTP validators (only network sources have those); a file refreshes by a newer
  copy compared by digest.
- **Undo** moves all source state, including network cursors and validators that today sit outside
  it (`graphty-element/src/session/sources/load.ts:392-396`).

| Reader action (`session.data`)       | Lives in                                              | On refresh                                 | On removal                        |
| ------------------------------------ | ----------------------------------------------------- | ------------------------------------------ | --------------------------------- |
| Edit a value                         | Overlay                                               | Kept; reported if the source value changed | Dormant; returns with the element |
| `addNodes`, `addEdges`               | Overlay, as reader rows                               | Kept                                       | Kept; dangling ends reported      |
| `removeNodes`, `removeEdges`         | Overlay, by stable identity                           | Stays deleted                              | Moot                              |
| `renameColumn`; `fix`, `ignoreIssue` | Recipe steps (source and column)                      | Re-applied; reported when moot             | Removed with the source           |
| `setRole`, `declare`, value labels   | Per-source settings                                   | Re-applied                                 | Removed with the source           |
| `setHidden`                          | Graph display setting                                 | Kept                                       | Kept                              |
| `importColumns`                      | An annotate step                                      | Replayed                                   | Removed with the source           |
| `expand`, `more`, `collapse`         | Loads of the network source                           | Replayed                                   | Removed with the source           |
| Merge nodes by hand                  | Reader merge step naming each record's source and row | Re-applied                                 | That record leaves the merge      |

### 5.8 Several named graphs

A named graph is only a recipe, so comparison, earlier data after a replace, derived subnetworks
and set operations share one mechanism. A view shows one graph; linked side-by-side views are an
app display; algorithms receive one snapshot. Proposed split of the project file's slices
(`ProjectSlice`):

| Per named graph                                                                                                   | Per project                                                                                                                                 |
| ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| graph, config (data roles), layout, pins, arrangement, runs, visibility (filters), sets, views, notes, attributes | styles (encodings carry across graphs; a layer may scope to one graph), shaders, valueLabels (per source, shared by every graph reading it) |

### 5.9 What graphty-element exposes, and what the app does

graphty-element owns every capability above: source operations and facts, key suggestions,
preview buckets, recipe steps and replay, provenance and per-source values, kinds and settings,
and source and kind scopes as new forms of the existing `Scope` and `ScopeInput` (so every run,
layout, path, export and assistant tool gets them). It returns codes with parameters. The app
owns the Sources section, the join workspace, the From column, sub-tabs, pickers and every word.

**Simple path** (illustrative; names undecided, `nodeType` stands in for the kind concept). Each
call commits directly; preview is opt-in on the advanced path.

```js
const data = document.querySelector("graphty-element").session.data;
await data.add("people.csv", { nodeType: "person", id: "person_id" });
await data.add("buildings.csv", { nodeType: "building", id: "building_id" });
await data.add("entries.csv", {
    connect: {
        from: { column: "person_id", nodeType: "person" },
        to: { column: "building_id", nodeType: "building" },
    },
});
const r = await data.add("badges.csv", { annotate: { key: "person_id", onto: "person" } });
// r: { matched: 412, unmatched: 3, conflicts: 0, issues: [{ code, params }] }
```

Declarative sources for HTML authors (today `data-source`, `nodeData` and `edgeData` each replace
the whole graph, `graphty-element/src/graphty-element.ts:1811-1860`):

```html
<graphty-element>
    <graphty-source src="people.csv" node-type="person" id="person_id"></graphty-source>
    <graphty-source src="entries.csv" connect="person_id:person building_id:building"></graphty-source>
</graphty-element>
```

**Advanced path:** a draft that previews and commits as one undo step; recipe steps; per-source
facts and values; provenance queries; source and kind scopes; events carrying the source id.

---

## 6. Touchpoints

Every feature area the code survey found. `el/` is `graphty-element/src/`, `app/` is
`graphty/src/workspace/`.

| Area                       | What changes                                                          | Today                                                                                                                                                                                     | Requirement                                                                                                   |
| -------------------------- | --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Loading                    | Each later load is a choice: new graph, add, merge, annotate, connect | Silent merge by raw id; across sources the first record wins (`el/session/project/ingest.ts:1097-1104`); samples and network loads unpreviewed                                            | App previews every second source                                                                              |
| Load from URL              | Second sources are often URLs                                         | Only Paste (a clipboard address) and the landing page (`app/data-place/AddSourceMenu.tsx:13-16`); PR #7335 open                                                                           | Every source kind loadable in the app                                                                         |
| Network expand             | Expanded nodes belong to a source                                     | `expand`, `more`, `collapse`                                                                                                                                                              | Expand is a load of its source                                                                                |
| Sources list               | Per-source facts and actions                                          | One row per load (`app/data-place/Sources.tsx:30-67`); notes and graph name from the newest load (`Sources.tsx:65`, `app/autosave/autosave.ts:146-153`)                                   | Read the source in question                                                                                   |
| Join workspace             | Keys, row outcome, preview, commit                                    | Shapes and reports on master (PR #6527); draft and cards on branches                                                                                                                      | Recipe steps; nothing applies before the reader chooses                                                       |
| Column schema              | One name, two types or codings                                        | One column per name, "mixed" type, "filled %" over every node (`el/session/attributes.ts:234-271`); one declaration and value-label set per column                                        | Per-source facts, declarations, value labels; clash rule                                                      |
| Column roles               | Weight, time, location, kind per source                               | One per graph (`el/config/DataConfig.ts:36-125`); "shared ids" counts the newest load (`app/data-place/Fields.tsx:768`)                                                                   | Per-source settings; label is not a role                                                                      |
| Direction, weight meaning  | Directed plus undirected files                                        | One each (`Fields.tsx:552, 783-793`)                                                                                                                                                      | Per source, resolved per edge                                                                                 |
| Data issues                | Completeness per source; orphans another source supplies              | Issues over the merged graph (`el/session/issues.ts`)                                                                                                                                     | Per-source completeness; cross-source orphan check; fixes scoped to a source                                  |
| Statistics                 | Per-source counts; components as join quality                         | Whole graph (`el/session/statistics.ts`)                                                                                                                                                  | Per-source counts                                                                                             |
| Data table                 | Several kinds and sources                                             | One Nodes and one Edges tab, no From column (`app/table/columns.ts:61-69`); a role change reloads only the first reloadable load carrying the column (`app/table/HeaderMenu.tsx:112-115`) | Narrow by kind and source; From column; "not carried" vs "missing"                                            |
| Filters                    | Judged over one source                                                | Per-source sections (PR #6262); fields and histograms over everything (`app/style/cards.ts:95-120`)                                                                                       | The card's source only; after combine                                                                         |
| Selection                  | By source or kind                                                     | "Data source" condition (`app/data-place/commands.ts:151-160`); bare node ids                                                                                                             | Kind selectable; references carry space and source                                                            |
| Kept sets                  | Fixed sets lose members; rule sets change meaning                     | `session.sets` stores `NodeId[]`, `EdgeMember[]`                                                                                                                                          | Removal reports lost members; references carry space and source                                               |
| Notes                      | Anchored element removed or refreshed                                 | Targets: node id, edge, set, result (`el/session/notes/types.ts:20-47`)                                                                                                                   | Detached on removal, reattached if the element returns                                                        |
| Scope, run staleness       | Runs within sources or kinds                                          | `Scope`: visible, graph, selection, set, query, nodes (`el/session/scope/ScopeApi.ts`); runs carry `stale`                                                                                | Source and kind as `Scope` forms; refresh and removal mark runs stale                                         |
| Views                      | Cameras per graph                                                     | `session.views`                                                                                                                                                                           | Belong to one named graph                                                                                     |
| Find                       | Papers by title, people by name                                       | Matches id, name and every attribute value; ranks by one label column (`el/session/types.ts:4572-4575`)                                                                                   | Rank by label-layer text or searchable columns; ids qualified by space                                        |
| Inspector                  | Where from; disagreements                                             | `sourcesOf` unused by the app                                                                                                                                                             | Provenance, per-source values                                                                                 |
| Style selectors            | Scope or color by source or kind                                      | Selector rule by source (`el/catalog/types.ts:2290-2305`); source not a readable path (`el/session/styles/sources.ts:278-293`)                                                            | Source and kind readable as paths                                                                             |
| Ramps, categories          | Ramps over a layer's scope; stable colors                             | Whole-column domains (`el/session/styles/repaint.ts:1410-1436`); a new source recolors groups (`encoding.ts:784-817`)                                                                     | Options, defaults unchanged                                                                                   |
| Legend                     | Which source a block covers                                           | No scope on blocks                                                                                                                                                                        | Blocks report scope                                                                                           |
| Default layers             | Base layer per source                                                 | All graph-wide (`el/session/styles/rows.ts:283-330`)                                                                                                                                      | Option, default off; no special layers                                                                        |
| Labels                     | Label per kind                                                        | One label path                                                                                                                                                                            | Style layer scoped by kind                                                                                    |
| Algorithms, result columns | Weights per source; scope; partitions; parallel edges                 | One weight from the last load (`el/algorithms/input/weight.ts:170-200`); Analyze has no scope; bipartite sides inferred (`BipartiteMatchingAlgorithm.ts:67-91`)                           | Resolved weights; source scope; kind partitions; bipartite projection; runs record graph, sources and folding |
| Paths                      | Step source as evidence                                               | Edge attributes only                                                                                                                                                                      | Each step reports its sources                                                                                 |
| Layouts                    | Group by source or kind; file positions                               | Provenance not a path (`el/layout/groupBy.ts:20-60`); merge replaces groups (`ingest.ts:2224-2243`); positions only if all nodes have one (`el/session/layout.ts:301-305`)                | Grouping paths; per-source groups and partial positions                                                       |
| Timeline                   | Different time columns, units                                         | One column, unit, zone (`el/session/time/TimeApi.ts:413-429`)                                                                                                                             | Merged into one index                                                                                         |
| Geographic layout          | Coordinates here, city names there                                    | One reading (`DataConfig.ts:59-79`)                                                                                                                                                       | Per-source reading                                                                                            |
| Assistant                  | Sources, scopes, privacy                                              | No sources in facts (`el/ai/tools/prompt.ts:107-150`); column exclusions (`el/ai/tools/exclusions.ts`); destination chip (`app/privacy/useAssistantSendsTo.ts`)                           | Sources and kinds in facts and scopes; per-source "keep from the assistant"                                   |
| XR                         | Same facts                                                            | Same layers                                                                                                                                                                               | None beyond element facts                                                                                     |
| Undo                       | One step per source action                                            | Network ledger outside undo (`el/session/sources/load.ts:392-396`)                                                                                                                        | All source state undoable                                                                                     |
| Save and reopen            | Sources, recipe, named graphs                                         | Sources member v2; joins stored with whole table and old values; provenance stored twice (`el/session/projectFile.ts:726-778`); one graph                                                 | Additive members; one provenance store                                                                        |
| Refresh                    | Every refreshable source                                              | Network only; digests never compared; refreshing a base source does not replay its joins (replacing a joined table recounts that join, `el/session/data.ts:3262-3275`)                    | Every kind; dependent steps replay                                                                            |
| Export                     | One source; the recipe                                                | Union of columns (`app/export/DataOutput.tsx:168-181`); Recipe export lists sources, columns, joins (`app/export/DocumentOutput.tsx:52-60`)                                               | Source's own columns; provenance on request; full step list                                                   |
| Reports                    | Data source becomes a list                                            | Single source                                                                                                                                                                             | Sources, versions, join rules, counts                                                                         |
| URL state                  | Link to a project                                                     | `?demo`, `?features`; a file never triggers a fetch itself                                                                                                                                | Keep; no new URL contract                                                                                     |
| Public API                 | Third parties combine sources                                         | Attributes and `nodeData` replace the graph; `data.source()` means newest load                                                                                                            | Paths of 5.9; declarative sources                                                                             |
| Events                     | Which source finished                                                 | Numeric load id (`graphty-element/api/index.api.md:3200-3214`)                                                                                                                            | Source id on load events                                                                                      |
| Performance                | Several large sources                                                 | Row-by-row merge in ingest                                                                                                                                                                | Shared columns; incremental; target in 5.4                                                                    |
| Tests, stories             | Real multi-source data                                                | Fixtures on join branches (door entries, suppliers, STRING)                                                                                                                               | Acceptance tests                                                                                              |

---

## 7. Requirements

**must**: the model is wrong without it; **should**: core use cases expect it; **could**: can
follow. "el" is graphty-element.

**First release**, the smallest set that makes removal and refresh correct for the everyday cases
(annotate a network, node plus edge file, the three-CSV door example): stable source ids; sources
own rows and mapping; append, annotate, merge by key, connect; per-source ids unless declared
shared; supplied-by and referenced-by; values per source with one precedence rule; the overlay;
filters after combine; removal that always succeeds; file replace; the app's preview; additive save
members. The rest waits for an everyday or frequent use case.

| Area            | Requirement                                                                                                                                                    | Priority | Owner          |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | -------------- |
| Sources         | Stable ids, never reused                                                                                                                                       | must     | el             |
| Sources         | Source keeps rows, mapping, settings, origin                                                                                                                   | must     | el             |
| Sources         | Rename, remove, replace; per-source facts                                                                                                                      | must     | el             |
| Sources         | Draft preview facts (matched, new, untouched, dangling, duplicate keys, parallel edges, clashes); plain calls commit directly and return counts                | must     | el             |
| Sources         | App previews every second source; nothing applies before the reader chooses                                                                                    | must     | app            |
| Sources         | Multi-source controls only once a second source exists                                                                                                         | must     | app            |
| Sources         | Every source kind loadable in the app                                                                                                                          | should   | app, graph-io  |
| Sources         | Expand and next page add rows to their source                                                                                                                  | should   | el             |
| Sources         | A table loads first and attaches later                                                                                                                         | could    | el             |
| Identity        | Row, generated and graph-file ids per source unless declared shared                                                                                            | must     | el             |
| Identity        | Exact key match, optional case and space folding; raw id kept                                                                                                  | must     | el             |
| Identity        | Saved references carry optional id space and edge source                                                                                                       | must     | el             |
| Identity        | Id spaces, mapping tables, identity per kind                                                                                                                   | should   | el             |
| Identity        | Key suggestions with counts; "why merged"                                                                                                                      | should   | el             |
| Identity        | Duplicate-key hubs detectable                                                                                                                                  | should   | el             |
| Identity        | Manual merge with per-attribute rules, undone per source                                                                                                       | should   | el             |
| Identity        | Fuzzy matching, review queue, "same as" links                                                                                                                  | could    | el, app        |
| Combining       | Append, merge by key, annotate, connect as steps naming sources and columns                                                                                    | must     | el             |
| Combining       | Rules for several rows, clashes, unknown ends                                                                                                                  | must     | el             |
| Combining       | "What does each row become", not a join-type list                                                                                                              | must     | app            |
| Combining       | Extend the shipped recipe document, same name and kind                                                                                                         | must     | el             |
| Combining       | Link by shared value; fold or count existing edges                                                                                                             | should   | el             |
| Combining       | Many-to-many keys warned before commit                                                                                                                         | should   | el             |
| Combining       | Union, intersection, difference of graphs                                                                                                                      | could    | el             |
| Filtering       | Filters after combine; per-source filter scoped to what it supplied                                                                                            | must     | el             |
| Filtering       | Layouts, algorithms, paths, export act on the working graph                                                                                                    | must     | el             |
| Provenance      | Supplied-by, referenced-by; one mechanism; never user columns                                                                                                  | must     | el             |
| Provenance      | Values per source; "reader edit, then source order"                                                                                                            | must     | el             |
| Provenance      | Conflicts reported and selectable                                                                                                                              | should   | el             |
| Provenance      | Edge identity includes source; folding recorded on runs                                                                                                        | should   | el             |
| Provenance      | Other precedence policies                                                                                                                                      | could    | el             |
| Kinds, settings | Kind per source, list-valued, calculated                                                                                                                       | must     | el             |
| Kinds, settings | Weight, time, location, direction per source, resolved before snapshots                                                                                        | must     | el             |
| Kinds, settings | Declarations and value labels per source                                                                                                                       | should   | el             |
| Kinds, settings | A file's groups, ranks, partial positions kept                                                                                                                 | should   | el             |
| Display         | Source and kind readable as paths and as `Scope` forms                                                                                                         | must     | el             |
| Display         | Labels only from style layers                                                                                                                                  | must     | el, app        |
| Display         | Table by kind and source, From column; card-scoped filter fields; inspector provenance                                                                         | should   | app            |
| Display         | Per-source completeness, orphan checks, counts                                                                                                                 | should   | el             |
| Display         | Path steps report sources                                                                                                                                      | should   | el             |
| Display         | Domain over selection; stable colors; scoped legend                                                                                                            | should   | el             |
| Display         | Kind partitions; bipartite projection; overlap counts                                                                                                          | should   | el, algorithms |
| Display         | Assistant knows sources; source id on events; HTML sources                                                                                                     | should   | el             |
| Display         | Per-source "keep from the assistant", reported as a fact                                                                                                       | could    | el             |
| Display         | Base layer per source (default off); link prediction by kind                                                                                                   | could    | el             |
| Lifecycle       | Removal always succeeds, reports, one undo step                                                                                                                | must     | el             |
| Lifecycle       | Network refresh and file replace with diff; dependent steps replay                                                                                             | must     | el             |
| Lifecycle       | Overlay and recipe steps behave as in 5.7                                                                                                                      | must     | el             |
| Lifecycle       | Notes, sets, runs, views survive refresh; removal detaches, reports, marks stale                                                                               | must     | el             |
| Lifecycle       | Every source action one undo step                                                                                                                              | must     | el             |
| Lifecycle       | URL refresh; change detection by validators and digests                                                                                                        | should   | el             |
| Persistence     | Additive: embedded graph and `_source.loads` stay; new source-rows member; provenance once                                                                     | must     | el             |
| Persistence     | Credentials and network trust never in a file                                                                                                                  | must     | el             |
| Persistence     | Named graphs with slices assigned as in 5.8                                                                                                                    | should   | el             |
| Persistence     | Export one source; reports list sources and join rules                                                                                                         | should   | el, app        |
| Persistence     | Steps-only save                                                                                                                                                | could    | el             |
| Non-functional  | Single-source projects pay nothing                                                                                                                             | must     | el             |
| Non-functional  | Deterministic ids, order, values; a passed seed gives one drawing however sources arrive                                                                       | must     | el             |
| Non-functional  | Codes with parameters, never sentences; simple path in about 15 lines; real fixtures as acceptance tests                                                       | must     | el, app        |
| Non-functional  | "Carry small, name large": the reader's data embedded (owner, 2026-10-19), large public datasets named, steps re-run on open, joined tables counted as sources | must     | el             |
| Non-functional  | 100,000 edges, three sources: one-source change redraws in 2 s, memory under 2x (provisional)                                                                  | should   | el             |

---

## 8. Current state and gap

### 8.1 What exists

**On master:**

- Loads with stable keys, counts, mapping and choices (`LoadedSource`,
  `graphty-element/src/session/types.ts:2430-2520`), from `session.data.sources()`.
- Element provenance as a graph value: `sourcesOf`, a selector rule by source, per-source filter
  conditions, `AttributeDescriptor.sources`.
- `removeSource`, `replaceSource`, `reloadSource`, `renameSource`; network `refresh`, `more`,
  `checkSource`, `expand`, `collapse`; per-source issues.
- Joins in seven shapes with key matching on any column, folding, mapping tables, clash rules,
  aggregation, shared-value links, comparison, a join report and `editJoin`
  (`graphty-element/src/session/join.ts`, PR #6527). Removing a join no longer deletes nodes it
  did not create (PR #7707).
- A public recipe: `session.recipe()` returns `RecipeDocument` (`kind: "graphty-recipe"`,
  `version: 1`, sources with `joinedOnto`, joins, columns, filter, styles;
  `graphty-element/api/session.api.md:4551-4610`), offered at Export > Recipe
  (`graphty/src/workspace/export/DocumentOutput.tsx:52-60`).
- The `graphty-sources` save member version 2 (`design/documents/sources.md`): one entry per load,
  credential slot names only, `_source.loads` per element.
- App: one collapsible section per source with its own filters (PR #6262); "Data source"
  conditions; Data output scoped by source.

**On unmerged branches:** `feat/join-workspace-base` (a multi-step draft, `prepareJoins`, committed
as one undo step); `feat/join-recipe` and `feat/join-canvas` (card and
canvas workspaces); `feat/join-cards-v2` (one card per join asking "each row becomes", a row-nodes
shape, per-key `onto`, `kind`, `unknown`); `feat/6809-network-load-from-url` and PR #7335 (a
graph-io url source; a CSV id default that never merges duplicate names).

### 8.2 Defects on master, independent of any redesign

Each is cited in the "Today" column of section 6 or in section 5: reissued source keys; removing a
file leaves its values on shared nodes, and removing a join restores old values over later edits
(`graphty-element/src/session/data.ts:3035-3082`); a second file's weight, time or label setting
overwrites the first's; key-less CSVs collide by row number; the first record wins silently across
sources; the `kind` collision; a merge replaces earlier groups and ranks; network loads stamp one
key on a shared row (`graphty-element/src/session/sources/load.ts:245-248`) and show `_source.*`
as user columns; refresh overwrites reader edits; the app reads the newest load where the selected
one is meant.

### 8.3 Keep, rework, drop

| Item                                                                               | Verdict               | Why                                                                            |
| ---------------------------------------------------------------------------------- | --------------------- | ------------------------------------------------------------------------------ |
| Sources API, selector rule by source, per-source filters                           | Keep                  | Right concepts; fix key reuse                                                  |
| `session.recipe()`, Export > Recipe                                                | Keep, extend          | Public and downloaded; becomes the step list                                   |
| Join report counts as chips                                                        | Keep                  | The three-bucket preview                                                       |
| "What each row becomes"; "match two fields, then merge or connect"                 | Keep                  | The owner's model                                                              |
| Supplied versus referenced provenance                                              | Keep as core          | Fixes removal, filters, the From column                                        |
| Per-source settings; kind as list-valued calculated value; kind sub-tabs           | Keep                  | Owner rule; ends the `kind` collision                                          |
| Multi-step draft with one-step commit; fixture datasets                            | Keep                  | Advanced API; acceptance tests                                                 |
| Joins stored with the whole table and overwritten values                           | Rework                | A step over a source that owns its table                                       |
| Sources member version 2                                                           | Extend additively     | New optional fields or a new member                                            |
| Two provenance stores in the file, three in memory                                 | Rework into one       |                                                                                |
| `idPrefix`, `kindIds: "scoped"`, `JoinKey.onto`                                    | Rework into id spaces | Three partial answers                                                          |
| Join removal cascade                                                               | Rework                | Always remove, report, recompute                                               |
| A record per value naming the source that wrote it (prior design)                  | Drop                  | Values stored per source                                                       |
| Each source's filter voting on whether a shared node shows (prior design)          | Drop                  | Circular with joins                                                            |
| Keeping or re-pointing a join after its base source goes (prior design)            | Drop                  | Remove-with-report                                                             |
| Several modes for ramp domains, list coloring and saved color slots (prior design) | Drop to two options   | Domain over selection, stable colors                                           |
| Folding edges by endpoint pair across files                                        | Drop as default       | Edge identity includes source                                                  |
| A membership column written by joins                                               | Drop                  | Derivable from supplied-by                                                     |
| A diagram screen drawing joins between source boxes                                | Drop                  | Never worked in Safari; cards suffice                                          |
| App-side style override of the compact-mantine card summary (`feat/join-cards-v2`) | Drop                  | A forbidden workaround; fix in compact-mantine with the owner's Figma approval |

### 8.4 Lessons from the prior design attempt

A whole-system design of 2026-11-14 did not converge; the owner stopped it as "more work than I
expected".

- **It retrofitted** per-value provenance onto a merged graph built for one source; a small core
  (sources own rows, the graph is computed) removes most of that, and can be tested, not argued.
- **Migration mechanics dominated**: settle the saved format first.
- **Rules interacted in circles** (filter voting, joins reading the filtered graph); filters after
  combine (5.6) avoid it.
- **Vocabulary was never settled**, and claims about the code were wrong: pick names first, check
  the code itself.
- **Real fixtures found the real problems.** Keep them, with a size budget, the first-release cut
  and a stopping rule other than "zero major findings".

---

## 9. Open questions and one-way doors

### 9.1 What the owner has said

| Statement                                                                                                                                                                                                                                                                                                                                  | Date       | Settles                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------- | ------------------------------- |
| "don't worry about blending for now, but I do want to load and join multiple data sources" (blending: Tableau's per-view lookup into a second source)                                                                                                                                                                                      | 2026-10-01 | Multi-source is core            |
| "weight should be a field that is defined when the data source is loaded"                                                                                                                                                                                                                                                                  | 2026-10-01 | Settings per source             |
| "label field should be a variable that is picked in styling, not a pre-defined field"                                                                                                                                                                                                                                                      | 2026-10-01 | Labels from style layers        |
| "automatic determination is going to be error prone"                                                                                                                                                                                                                                                                                       | 2026-10-03 | Types declared, not guessed     |
| "the app shouldn't force opinions on graphty-element"                                                                                                                                                                                                                                                                                      | 2026-10-06 | Neutral defaults                |
| "'Whether a project can hold several named graphs' -- yes, it can"; "use JSON Schema with a graphty vocabulary"                                                                                                                                                                                                                            | 2026-10-19 | Named graphs; column schema     |
| "that looks right", approving the project-file decision: closed data member embedding the graph; `_source.loads`; the recipe member as step history; data embedded by default; no credentials; joins as recipe commands; never stored matched pairs; "nothing that exists changes" (`design/data/data-management-requirements.md:530-577`) | 2026-10-19 | Save-file contents              |
| "each data source should have its own collapsable section with its own attributes" and "its own filters"                                                                                                                                                                                                                                   | 2026-11-07 | Per-source Data panel (shipped) |
| "our UX was going to be object-first"                                                                                                                                                                                                                                                                                                      | 2026-11-11 | Join acts on objects            |

API changes need no approval while nobody outside consumes the packages (2026-10-08, 2026-11-10);
live sources are deferred to issue #643.

Strong signals, asked as questions, not decided:

| Question                                                                                                                                     | Date       | Suggests             |
| -------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | -------------------- |
| "can't we join graphs on something other than node id?"                                                                                      | 2026-10-01 | Keys on any column   |
| "can I delete a data source after I join it to get back to an original data set?" (with "don't make changes, just answer my questions")      | 2026-11-09 | Removal restores     |
| "wouldn't I have to add the edges my self in the real application?"                                                                          | 2026-11-12 | Nothing auto-applied |
| "could our interface be something like" a field in each of two sources, then "make an edge between the fields" or "merge node 2 into node 1" | 2026-11-12 | The combine model    |

### 9.2 One-way doors (expensive to undo)

The approved requirements document states that the vocabulary's keyword names and the sources
record's shape "cannot change once files are saved" (`design/data/data-management-requirements.md:575`).
Autosaves hold version 2 sources members; readers have downloaded version 1 recipes.

| Decision                                     | Options                                                                                                                                                            | Recommendation                                                                                                                                                              |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What the file holds                          | (a) Approved shape plus a new source-rows member; (b) source rows and recipe only, recomputed on open                                                              | (a): old readers keep working, new readers recompute. (b) reverses an approved decision and needs the owner; standing rule 6 ("behaviors are re-run on open") argues for it |
| Provenance name in the file                  | Keep `_source.loads`; rename to avoid "source" (`graphty.source` in `design/sets/sets-design.md`; `graphty.loads` plus `graphty.annotatedBy` in the prior attempt) | Keep it for "supplied", add a sibling for "referenced"; a rename needs the owner                                                                                            |
| Saved references to elements                 | Optional space and source fields; prefixed ids such as `space:value`                                                                                               | Optional fields; bare ids mean the shared space. Covers sets, notes, pins, positions, selection, filter seeds, events, every node-id method                                 |
| Qualified id in the graph                    | Prefixed string; raw id plus space column                                                                                                                          | Raw id plus space column                                                                                                                                                    |
| Edge identity                                | Per pair; per pair per source                                                                                                                                      | Per source in the saved spelling; folding a step option                                                                                                                     |
| The recipe                                   | Extend `graphty-recipe` v1; a new member                                                                                                                           | Extend: version 2 adds ordered steps and settings, reads version 1                                                                                                          |
| Filters in the recipe                        | Before or after combine                                                                                                                                            | After                                                                                                                                                                       |
| Slices per graph or project                  | 5.8                                                                                                                                                                | As proposed; settle before a file holds two graphs                                                                                                                          |
| Kind concept: name and cardinality           | kind, type, entityType, label; list or single                                                                                                                      | Not "kind" or "source"; one name for API and file; a list                                                                                                                   |
| Several data members; recipe step vocabulary | Container spec still says one data member applies (`design/documents/container.md:46-48`)                                                                          | Update it with named graphs; write step specs and conformance cases (`design/documents/conformance.md`) before files carry them                                             |

Public API shape is cheap to change for now; calculated-value names saved in style layers and
filters are a save-file question already.

### 9.3 Two-way doors

- Default identity behavior; default folding of parallel edges; extra precedence policies; the
  removal report's wording.
- Whether the "Join +" button above the source sections appears at two sources or "more than two"
  (the owner's words); cards versus a canvas.
- Comparison membership values (`both`, `only-from`, `only-onto`, shipped in PR #6527 unanswered).
- Table sub-tabs or a filter for kinds; a base layer per source; configuration in table headers or
  only in the data panel (the owner has said both).

### 9.4 Open questions with no evidence yet

- Who the first visible layer of the data interface is for
  (`design/data/data-management-requirements.md:507-528`).
- How large real multi-source projects get, which tests the 5.4 target.
- Whether XR needs source management beyond reading the same facts.
- Whether a stacked per-source 3D view earns its place over color by source.
