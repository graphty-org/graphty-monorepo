# Data for pie, chart, card and record nodes: what readers select

This catalog lists the kinds of data a reader of the graphty app would pick to fill a pie, a chart, a card or a
record drawn on a node, how often each kind comes up, and the formatting each kind needs. It ends with the
requirements every design for selecting and formatting that data must meet, and the capabilities graphty-element
lacks today.

Sources: the personas in `design/designloom/personas/` and the use cases in `design/designloom/workflows/`
(cited by file name, for example W20 is `workflows/W20.yaml`), plus a survey of Cytoscape (desktop charts,
enhancedGraphics, Omics Visualizer, groups), Cytoscape.js, Gephi, yEd, Graphviz, Neo4j Browser and Bloom, Kumu,
Linkurious, Graphistry, KeyLines/ReGraph and the Google Sheets and Excel chart dialogs. Examples marked
"inferred" are built from a persona's domain; the files do not state them. Column names in examples are
illustrative unless the cited file quotes them.

## What other tools teach

- Every graph tool assumes the numbers already sit on the node, as several numeric columns or one list column.
  None counts or sums over a node's edges, neighbors or members while the reader picks the data (Cytoscape
  aggregates only onto collapsed groups, and users report it does not work).
- Cytoscape's chart editor is the only real GUI: an "Available Columns" to "Selected Columns" mover with
  Up/Down, a shared or automatic range, and a palette. Its users fail on column type (a string column silently
  draws nothing) and on scale (columns on different ranges), not on the picker.
- Card text is either an ordered list of fields joined by a separator (Linkurious, Bloom) or a `{{field}}`
  template (Kumu, Neo4j Browser). No graph tool formats numbers; missing values are dropped silently.
- Records exist only as markup (Graphviz HTML labels) or hand-typed UML sections (yEd). No tool binds a table of
  fields to data with a GUI.
- Nobody offers sort, top N with "Other", number formats and units, or an explicit missing-value choice. These
  are open ground.

## The data shapes

Frequency is how often the shape appears across the personas and use cases: common (several personas, named in
use cases), occasional (one or two personas, or a variant of a common need), rare (one inferred example).

### Shape 1. One numeric column (a single value)

- **Used by:** pie as a gauge or donut (value plus remainder), card and record values, a single bar.
- **Examples:**
    - `completeness: 0.82` as a donut gauge (Analyst Alex, Explorer Elena; inferred).
    - `risk_score: 0.91` on an account card (fraud-analyst.yaml, W06).
- **Frequency:** common. It is the only shape today's panel already binds.
- **Formatting:** number format (decimals, percent, compact), range of the gauge (0 to 1, or 0 to a set max),
  color by threshold or gradient, missing value shown as gray and never as zero.

### Shape 2. Several numeric columns of one node, one per slice, bar or series

- **Used by:** pie, bar, stacked bar, line, cells, box, record rows.
- **Examples:**
    - Per-sample expression `expr_ctrl_1..3`, `expr_trt_1..3` as bars or a heat strip; 10 to 40 joined columns
      (genomics-cytoscape-user.yaml, W20, W22).
    - Signed fold change `logFC_tumor`, `logFC_normal`, `logFC_treated` as bars from a zero baseline (W24, W20).
    - Several centralities `degree`, `betweenness`, `closeness`, `eigenvector`, `MCC` on one node (W23); influence
      scores `pagerank`, `betweenness`, `degree`, `eigenvector`, `engagement_rate` (W10, marketing-analyst.yaml).
    - Evidence channels `string_experimental`, `string_database`, `string_textmining` as a proportional pie
      (bioinformatics-researcher.yaml; inferred).
    - Transaction counts already on the node `txn_count_card`, `txn_count_ach`, `txn_count_wire`
      (fraud-analyst.yaml; inferred).
    - Paired conditions `degree_A`, `degree_B`, `betweenness_A`, `betweenness_B` as grouped bars (W24).
- **Frequency:** common. The most common shape for every node type except the card.
- **Formatting:**
    - Choose many columns at once: multi-select, and by name pattern (`expr_*`). Order them (as picked, by value,
      by name).
    - Group columns into series (control versus treated; condition A versus B) for box, stacked and grouped bars.
    - Pie: each slice is its value divided by the node's own total (raw counts must work, not only fractions).
    - Chart: scale shared across all nodes the style covers, per node, or set by hand (min, max, center); a zero
      baseline for signed data; per-series normalization (raw, share of row, percentile, rank) when columns have
      different ranges.
    - Color per series from a palette or by hand, the same on every node; or a gradient keyed to the value (cells,
      diverging red-blue centered on zero).
    - Labels default to the column's plain name, with an optional rename. A legend states series names and scale
      endpoints.
    - Missing value per item: gap or gray stub, never zero.

### Shape 3. One list column

- **Used by:** pie (categories), line and bar (numbers), cells, box (a distribution).
- **Examples:**
    - Categories: `enriched_terms: ["ribosome biogenesis","rRNA processing","translation"]`, one equal slice per
      term, each term the same color on every node; 8 to 12 terms (W21, genomics-cytoscape-user.yaml). W21 is the
      only use case that names pies on nodes.
    - Numbers: `activity: [3,0,0,1,22,40]` as a sparkline (W19, W17, intelligence-analyst.yaml).
- **Frequency:** occasional, but it is how many imported datasets (Cytoscape list columns, JSON arrays) arrive.
- **Formatting:**
    - Categories: one slice per distinct value, a palette that is stable across nodes and does not run out past 8
      to 12 values, top N plus "Other".
    - Numbers: same as shape 2 for scale and missing values; statistics from the list (sum, mean, count, the five
      box statistics) when the kind needs them.
    - Item labels from a parallel list column, or index, or none.

### Shape 4. Counts or sums over a node's edges, grouped by an edge column

- **Used by:** pie, stacked bar, bar, card and record values.
- **Examples:**
    - Count of an account's transactions by edge `channel`, or sum of `amount` by `channel` (fraud-analyst.yaml,
      W06; inferred).
    - Inflow versus outflow: sum of `amount` on incoming against outgoing edges, a 2-slice pie (inferred).
    - Link types per person: count of edges by `edge_type` (call, travel, payment) (intelligence-analyst.yaml,
      W09; inferred).
    - Sourcing by region: sum of `spend` on incoming supply edges grouped by the upstream node's `region`
      (supply-chain-analyst.yaml, W11; inferred). This groups by a column on the other end of the edge.
- **Frequency:** occasional. No other graph tool offers it; today the reader must precompute columns.
- **Formatting:** direction (in, out, both), optional weight column (count when none), group-by column on the
  edge or on the node at the other end, top N plus "Other", sort by value, units or currency on totals.

### Shape 5. Counts or aggregates over neighbor nodes, grouped by a neighbor column

- **Used by:** pie, bar, card and record values.
- **Examples:**
    - An influencer's followers per `community` (W10 "Community membership (which audiences do they reach?)",
      marketing-analyst.yaml). The community id may be an algorithm result.
    - Mean of a neighbor score, or count of neighbors with `alert_status: "open"` (fraud-analyst.yaml; inferred).
- **Frequency:** occasional.
- **Formatting:** same as shape 4, plus hop distance (1 by default) and the aggregate (count, sum, mean, min,
  max).

### Shape 6. Aggregates over the members of a cluster or collapsed node

- **Used by:** pie, cells, card, record.
- **Examples:**
    - Member composition by `regulation` (up/down) or pathway `source` (GO, KEGG, Reactome) on a collapsed theme
      node (W22, W04 "Community attribute profiles"; capability community-profiling "60% type A, 30% type B").
    - Cluster summary record: `size`, `density`, most common term, `FDR`, top 3 hubs by a score, mean `logFC`
      (W21, W04 "Top nodes per community"; capability community-profiling).
    - Heat strip of member genes' mean expression per sample on a pathway node (W22).
- **Frequency:** occasional; grows as collapsing and community features ship.
- **Formatting:** aggregate per value (count by category, mean, sum, most common, top N by a score listed as
  text), number formats, top N plus "Other".

### Shape 7. A time series

- **Used by:** line, bar, stacked bar, cells.
- **Examples:**
    - Wide columns `deg_2026_01` through `deg_2026_12` (W19).
    - A list column `activity: [...]` (shape 3).
    - Derived from edges: count of edges, or sum of `amount`, per period from edge `timestamp`; for example daily
      outgoing amount over the last 30 days (W06 "Transaction timeline (velocity, sequence patterns)",
      fraud-analyst.yaml); monthly transactions split by `channel` as stacked bars (W06, W10; inferred).
- **Frequency:** occasional.
- **Formatting:** period granularity (day, week, month; W19 "What time granularity is appropriate?"), time
  window, empty periods as zero (a count) versus gap (a measurement), shared scale across nodes, a reference mark
  (the node's `created_at`) and a threshold line.

### Shape 8. A few fields of mixed types for a card

- **Used by:** card.
- **Examples:**
    - Supplier: `name`, `tier`, `region`, `lead_time_days: 42` as "42 d", `capacity_util: 0.87` as "87%",
      `risk_score` colored red when high, "single source" shown only when `alt_suppliers == 0`
      (supply-chain-analyst.yaml, W11).
    - Account: `account_id`, `risk_score`, `opened` as "7 weeks ago", `alert_status` as a colored tag; 3 to 4 fields
      readable at a glance under time pressure (fraud-analyst.yaml, W06).
    - Gene: `display_name` in italic, `logFC: -2.31` signed with 2 decimals, `padj: 3.2e-8` in scientific notation,
      value colored by sign (W20, W23).
    - Influencer: `followers: 48200` as "48.2K", `engagement_rate` as "3.4%", `influencer_type` as a tag (W10).
    - Drug target "#4" rank, thousands separators (W08); pathway with long names wrapped and FDR (W22); briefing
      person card (W09, intelligence-analyst.yaml); host card (cybersecurity-analyst.yaml, W07).
    - Elena: `name` then optionally one more field, `TP53 (34)`, with no template syntax (explorer-elena.yaml).
- **Frequency:** common. Every persona wants a richer label than one field.
- **Formatting:** several fields with literal text and line breaks between them; per-field number format
  (decimals, percent, compact, scientific, signed, currency, unit prefix or suffix, ordinal rank); date format
  (absolute or relative); per-field color fixed or by value (threshold or gradient) and bold/italic; a field
  shown only when a condition holds; truncate or wrap long text; fallback for a missing value (a dash, or drop
  the line); show the card only on some nodes (top 10 by a score, a threshold; W22, W23).

### Shape 9. A table of key/value fields for a record

- **Used by:** record (labelTable, shapeTexts).
- **Examples:**
    - Hub gene record: rows Degree, Betweenness, Closeness, Eigenvector, logFC, Mutations, each value formatted
      on its own (W23).
    - All, or all-but-some, of 10 to 40 joined columns for a clicked node, with "+N more" (W20 "Full attribute row
      for a clicked node, all columns, not a five-row preview").
    - Supplier deep-dive rows (W11); fraud evidence record with currency, dates and booleans as yes/no
      (W06, fraud-analyst.yaml "Documents evidence trail meticulously"); entity record with shortened URIs
      (knowledge-engineer.yaml, W13); recommender user record (ml-engineer-recsys.yaml, W16).
    - A plugin algorithm's `influence_score` next to `pagerank` and `degree`
      (plugin-author-data-scientist.yaml).
    - Multi-column grid: one row per metric, one column per condition (`degree_tumor`, `degree_normal`) (W24).
    - Cluster summary built from members (shape 6).
- **Frequency:** common for the 2-column form; occasional for the grid.
- **Formatting:** row label is the column's plain name or typed text; per-value format as for the card; labels
  left, numbers right; header row; typed text rows and cells between data rows; zebra rows or dividers;
  conditional value color; row cap with "+N more"; add many rows at once (all, by pattern, all except).

### Shape 10. Algorithm results next to data columns

- **Used by:** all four node types, inside every shape above.
- **Examples:** centralities and ranks (W23), community ids (W10), plugin scores
  (plugin-author-data-scientist.yaml).
- **Frequency:** common.
- **Formatting:** no extra formatting; the need is that results appear in the same field picker as data columns,
  under their plain names, with an explanation of what each measures (the genomics postdoc: "betweenness" means
  little until explained).

## Summary table

| Shape                      | Pie   | Chart      | Card  | Record | Frequency  |
| -------------------------- | ----- | ---------- | ----- | ------ | ---------- |
| 1. One numeric column      | gauge | single bar | yes   | yes    | common     |
| 2. Several numeric columns | yes   | yes        | -     | yes    | common     |
| 3. One list column         | yes   | yes        | -     | -      | occasional |
| 4. Over edges, grouped     | yes   | yes        | value | value  | occasional |
| 5. Over neighbors, grouped | yes   | yes        | value | value  | occasional |
| 6. Over cluster members    | yes   | cells      | yes   | yes    | occasional |
| 7. Time series             | -     | yes        | -     | -      | occasional |
| 8. Mixed fields            | -     | -          | yes   | -      | common     |
| 9. Key/value table         | -     | -          | -     | yes    | common     |
| 10. Algorithm results      | yes   | yes        | yes   | yes    | common     |

## Formatting needs across all node types

- **Missing values stand out**, as gray or a gap, never as zero (W20 "Nodes without data disappear into the
  gradient"). Zero and missing are distinct, and the reader chooses for each.
- **Scale shared across nodes** by default for charts and gradients, so nodes can be compared; per node and
  hand-set min/max/center as choices; clipping for skewed data (W20).
- **Category colors stay the same on every node**, from a palette that does not run out past 8 to 12 categories
  (W21), with per-category override.
- **A legend** with series or category names and scale endpoints, exportable with the figure (W20, W22, W25).
- **Sort and top N with "Other"** for slices and categories (vendor guidance: at most about 5 slices, largest
  first).
- **Number formats** per value: decimals, percent, compact, scientific, signed, currency, units, ordinal; dates
  absolute or relative.
- **Conditional emphasis**: color or weight by threshold or gradient; show a field, or the whole visual, only
  where a condition holds (W22, W23).
- **Reuse**: apply the same data-driven style to another subset without rebuilding it (W20 "Rebuilding the same
  style for the down-regulated list").
- **Two paths**: Elena picks one field and gets a sensible result with no jargon; Emma (expert-emma.yaml) gets
  full control and keyboard speed.

## Requirements every design must meet

1. Bind every pie, chart, card and record node to data from the Style panel, without typing JSON, markup or
   space-separated lists.
2. Pick several columns in one step (multi-select and name pattern such as `expr_*`), and reorder them.
3. Accept a list column as the source of slices, bars, points or cells.
4. Offer computed sources over the graph: counts or sums over a node's edges (direction, weight, group-by on the
   edge or the far node), over neighbors, and over cluster members, plus time bucketing of edge timestamps. The
   computation is graphty-element's; the panel only chooses it.
5. Show algorithm results, including plugin results, in the same picker as data columns, under plain names.
6. Show only fields whose type suits the target, and say why a field is missing or why a bound visual draws
   nothing (no silent blank charts).
7. Pie slices from raw values: each slice is its share of the node's own total; counts work without the reader
   converting them.
8. Chart scale: shared across the nodes a style covers (default), per node, or hand-set min/max/center; zero
   baseline for signed data; per-series normalization when columns differ in range.
9. Colors per series or category from a palette or by hand, stable across nodes, not running out past 12; or a
   gradient keyed to the value (cells, diverging).
10. Sort (as listed, by value, by name) and top N or "under x%" merged into "Other".
11. Missing values and zero handled as explicit, separate choices, gray or gap by default.
12. Labels for slices, bars and record rows default to the column's plain name, with rename.
13. A legend that names series or categories and states scale endpoints.
14. Card text from several fields with literal text and line breaks between them, without template syntax on
    the simple path; a template stays available on the advanced path.
15. Per-value format: decimals, percent, compact, scientific, signed, currency, unit prefix or suffix, ordinal,
    date absolute or relative.
16. Fallback text for a missing value per field (a dash, or drop the line).
17. Conditional emphasis per value (color or weight by threshold or gradient) and conditional visibility of a
    field, a row or the whole visual (top N by a score, a threshold).
18. Record builder: rows of label plus value, add many rows at once (all, by pattern, all except), typed text
    rows, a row cap with "+N more", alignment, header, dividers; a multi-column grid for condition comparison.
19. Simple path in one or two steps for Elena (pick one field, sensible defaults for everything else); full
    control reachable for Emma, with keyboard access.
20. A data-driven setup can be reused on another layer or subset without rebuilding it.
21. Obeys the panel's input rules: compact-mantine components only, names above inputs, every input shows a
    value, pop-overs at most 6 rows and nested at most two deep (dedicated pickers and the link dialog may be a
    third), one-of choices as tabs and any-of as a "..." menu, no in-place pop-overs, "-" right-most, link and
    settings buttons after their control and hidden until hover; works on desktop and iPad (touch, no hover-only
    paths without an alternative); says "Graph", never "Scene".
22. The app holds no data logic: every computation, normalization, scale and format is a graphty-element option
    the panel writes; the element returns neutral facts and the app writes the words.

## graphty-element gaps

What graphty-element lacks today for these designs. All are additive.

Blocking pies and charts:

1. **Several columns into one list channel.** A binding that reads N paths into `node.pieSizes`,
   `node.chartValues` (and colors and opacities) in one step and sets the list length itself. Today the reader
   needs a placeholder list plus one item binding per column (`node.pieSizes.<i>`), and an item past the end of
   the list does nothing.
2. **Pie shares from raw values.** Normalize by the node's own total. Today sizes must be fractions of a full
   turn, so `30 50 20` draws one full slice; only graph-io's Cytoscape import computes shares, and only once.
3. **List columns.** A numeric-list value kind in `readableValues()` and a `by` binding from a list column to a
   list channel. Today a list becomes `"1,2,3"` or JSON, which the renderer cannot split.
4. **A shared chart scale.** "Same for every node the layer covers" for `node.chartMin`/`node.chartMax`. Today
   the scale is per node unless set by hand.
5. **Statistics as values.** Box statistics, sum, mean and count computed from a list or a set of columns.
   Today the box chart needs five precomputed values.

Needed for computed sources:

6. **Aggregates over edges, neighbors and members**, grouped by a column on the edge, the far node or the
   member, with direction, weight, hop distance, time bucketing and top N plus "Other".
7. **Calculated values.** Arithmetic or a ratio/share helper in `session.data.derive` (JMESPath has no
   arithmetic).

Needed for formatting, cards and records:

8. **Cells colored by value** through one palette or ramp binding.
9. **Chart and pie item labels from data** (column name or value, values on slices and bars).
10. **Templates in more places**: cell text in `labelTable`, `shapeTexts` entries, `edge.tooltip`; or a
    structured record binding of rows `{ caption, path, format }` laid out by the element.
11. **Number format finished**: type and check the full `Intl.NumberFormat` set (style, currency, unit,
    notation, minimum digits, sign display); a format per placeholder or row; date and time formats including
    relative; fallback text for a missing value instead of dropping the line. The app's fixed
    `{maximumSignificantDigits: 3}` for text bindings also goes.
12. **Record fields addressable by item**, such as `node.shapeTexts.<i>.text`, so one field binds to a column.
13. **Missing versus zero** as an explicit option on list and chart bindings (gap, zero, gray).
14. **A legend fact** for list bindings: which column or category is which color, and the scale endpoints, as
    neutral data the app renders.
