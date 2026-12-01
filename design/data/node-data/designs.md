# Data for pie, chart, card and record nodes: three design options

Today the Style panel can draw a pie, a chart, a card or a record on a node, but only from values typed by hand
(or, for a card, one data field). Every node a layer covers draws the same pie. These three options let a reader
fill those four things from data and format what they show. Each was reviewed adversarially (blocking defects,
missing coverage, hard-to-use paths, breaks of the panel's input rules) and then revised to fix what the review
found. All three keep the same division of labor: graphty-element computes every value, share, scale, statistic
and format; the panel only writes options and draws controls.

Clickable mocks of all three: `design/data/node-data/mocks/index.html` (open the file in a browser; tabs at the top
pick the option, the step list on the left walks the pie, chart, card and record flows).

The use cases the options answer are in `design/data/node-data/use-cases.md`. In short, readers pick: one number
(a gauge), several numeric columns (expression per sample, several centralities), a list column (enriched
terms, an activity series), counts or sums over a node's edges, neighbors or cluster members grouped by a
category or by time, a few mixed fields for a card, and a key/value table for a record.

## What all three now share

These fixes came out of the reviews and apply to every option, so the options differ only in how the reader
starts and where the data choices live.

- **Items of a list live under the row in the sidebar, not in a pop-over.** A pie's slices, a chart's series, a
  card's lines and a record's rows are lines under the thing's row (the panel's existing "lines under a row"
  pattern). Each line has its name above it (the item's label), its control, its "..." (hidden until hover,
  always shown on touch) and "-" right-most. A list of 40 items is 40 lines in the scrolling sidebar; no
  pop-over grows with the list, so every pop-over stays at six rows or fewer and no item loses its settings past
  the third. No line shows a count.
- **One Item pop-over** opened from an item's "...", at most six rows: Source, Name, Format, Color (with its
  link to color by value), If missing, and a "..." for Text style (B / I / U / S toggles, size, wrap or
  truncate, tag look) and Show when.
- **Computed values are fields.** A count, sum, mean, min, max, most common or "top 3 by" over a node's edges,
  neighbors (1 to 3 hops) or cluster members is a computed field that graphty-element keeps up to date. It
  takes: what to walk over; direction; an optional "Only where" condition (`alert_status` is `open`,
  `channel` is `wire`); a measure and its column; and an optional Group by that can be a column on the edge, on
  the far node, on the member, **the edge's direction** (inflow versus outflow), or **a time bucket** of a named
  date column (Hour, Day, Week, Month, Quarter, Year; window anchored to the newest date in the data, or to
  now; empty periods as zero for a count, as a gap for a measurement). A second Group by gives time split by
  category (monthly transactions by channel). Because a computed field is a field, a card or record mixes it
  freely with columns, and a cluster summary is one computed field per row.
- **The Calculate pop-over** builds a computed field. It is a dedicated component, the same family as the link
  dialog: it opens from the field picker's "Calculate..." action, beside the picker, and only when the picker
  itself was opened from a level-1 pop-over or the sidebar, so nothing opens a fourth level. It is six rows:
  tabs Edges / Neighbors / Members, then Direction (or Hops, or Members of), Only where, Measure / Of, Group by,
  Then by. The result joins the picker's Calculated group in every picker on the Graph, under the name the
  reader gives it (default: the plain sentence's code rendered by the app, such as "Sum of amount, out, by
  channel").
- **The field picker** (compact-mantine `DataFieldPicker`, additive multi mode): groups Data, Algorithm
  results, Calculated. Algorithm results include the ones not yet run, marked "runs when picked"; picking one
  runs it. Each row shows its type glyph. A field whose type cannot fill the target is shown disabled with the
  element's reason code rendered in words. In multi mode every row has a checkbox and clicking the row toggles
  it (one meaning only); "Done" closes. Search by name; "All matching" adds the search as one pattern entry
  (prefix, case-insensitive, natural order so `expr_2` precedes `expr_10`; columns that appear later join it,
  and the entry's Source line says "pattern"). "All except matching" adds the rest. Space toggles only when
  focus is on a row, never in the search box.
- **Format pop-over** (shared): tabs Number / Percent / Money / Date / Text; lines for decimals, notation
  (plain, compact 48.2K, scientific), sign, thousands separators, currency code and negatives style, unit
  prefix or suffix, ordinal (4th) or rank (#4), date absolute or relative, URI shortening; and a Sample value
  that graphty-element formats with the same formatter the canvas uses. Locale follows the app.
- **Scale**: shared across the nodes the layer covers by default; Shared over Layer / Graph / Named group (so
  the up- and down-regulated layers compare), Per node, or Set (min, max, center). Signed data gets a zero
  baseline and center 0. Normalize and Clip (two percentile number fields) are per series when series differ in
  range.
- **Pie**: shares are each value over the node's own total; Whole: Node total or Set max (a gauge, with a track
  color for the remainder). A missing slice is left out of the total and drawn as a thin gray tick, never a
  share.
- **Colors**: a palette of 12 or more; categories are assigned colors in name order and remembered once
  assigned, so a color never moves when data loads or a filter changes. Per-category override in the Colors
  pop-over through a Category drop-down plus its swatch (two rows, any number of categories). Other is gray.
- **Missing versus zero** are separate: gray for pie, gap for chart, a dash for card and record by default;
  each item can say Dash, Drop line, Gray, Gap, Zero or typed text.
- **Legend**: graphty-element returns neutral facts (item, color, scale endpoints per scale); the app draws them
  in the existing key card. Its pop-over is Show, Title, Endpoints; it holds no list.
- **Drawn on**: the Missing pop-over's first line is a value, "Drawn on 412 of 500 nodes", whose drop-down
  lists the coded reasons (no matching field, not numeric, all missing, scale empty) with how many nodes each
  hits, and picking one selects those nodes. (Open question 3: the counts rule.)
- **Records keep points.** Record has a Layout line: Table (labelTable) or Points (shapeTexts at X/Y); in Points
  each row's Item pop-over gains an X / Y pair. A Grid is a Table whose rows are split into columns: Columns is
  a line, By name part (with the separator) or By hand, and By hand puts a Column drop-down in each Item
  pop-over. An imported labelTable the rows cannot express stays as a "Table JSON" item line, never hidden.
- **Reuse**: Copy data setup and Paste data setup are on the thing row's Switch to menu (actions belong in a
  menu, not in a "..." settings list), and the section "+" menu gains "Paste data setup" so no throwaway row is
  needed.
- **Undo**: one write per control; a multi-pick session is one step; Escape in the picker rolls it back.

## Option A. Columns first

**Idea.** The reader picks fields first and the visual follows. The Fill and Text "+" menus start with "From
data...", and an existing Pie, Chart, Label or Card row's main control opens the same picker. The picked fields
become items under the row, and graphty-element proposes which kind to draw (a pie for 2 to 6 parts of one
whole, bars for many numbers, a card for mixed types). The proposal is visible: the row's name column shows the
kind with its Switch to glyph ("<> Bar"), and the first-time picker footer shows "Draw as" grouped buttons with
the proposal selected, so a wrong guess is fixed before the picker closes.

**Main pop-over** (the row's "..."): tabs Fixed / Fields / List / Graph for pie and chart (Graph holds the
computed source when the whole visual is one grouped computation), Fixed / Fields for card and record. Other
settings are groups in its "..." menu: Data (Order and Other, Scale, Missing, Time), Look (Colors, Value
labels, Legend, Layout for records).

**Main use cases.**

- Elena, "TP53 (34)": on her existing Label row, click the field ("name"), check `degree`, Done: the label now
  has two items. On the degree item, Format > Number > Wrap "( )" and Join "Same line" (in the Item pop-over).
  6 clicks, no syntax.
- Genomics postdoc, expression bars: "+" From data..., search `expr_`, All matching, Done (bars proposed). Scale
  is shared; Series groups by name part splits ctrl from trt. 6 clicks plus typing.
- Fraud analyst, money by channel: "+" From data..., Calculate..., Edges, Out, Sum of amount, by channel; Done.
  Pie proposed; Order and Other: top 3. About 11 clicks.
- Hub gene record (W23): "+" From data..., check six fields, Draw as Record, Done; each row formatted from its
  own Item pop-over.

**Score.** Before 5, after 8 (estimated against the review's findings; not re-reviewed).

**Better than the others.** Fastest from "I know which columns" to a drawn visual; one entry point for all four
things; the proposal saves a decision for readers who do not know what kind suits their data.

**Worse.** The proposal can still surprise; two ways to start (From data... and a row's main control); a pie and
a card are in different sections, so moving fields between them is Copy and Paste data setup.

## Option B. Presets first

**Idea.** The reader picks the shape of the data first. Each pie, chart, card or record pop-over opens on a strip
of word tabs, one per data shape, each showing only the slots it needs, already filled with graphty-element's
best guess for this data (so no slot is ever empty):

- Pie: Fixed / Columns / List / Graph.
- Chart: Fixed / Columns / List / Graph / Time.
- Card (every label look): Text / Fields / Template.
- Record: Points / Rows / Grid.

Switching tabs writes at once (picking a tab is picking the value) and is one undo step, but graphty-element
keeps each tab's last settings in the source (`kept`), so clicking back restores them: looking around the tabs
destroys nothing. "Count" is renamed "Graph" (it also sums and averages) and "Set" is renamed "Fixed".

Items (fields, series, rows) are lines under the row as above. Per-item settings are also reachable inside the
pop-over flow: the "..." menu's "One item" entry opens the Item pop-over with an Item drop-down as its first row,
so a keyboard reader walks every item without leaving the pop-over chain. A card or record field's Source line
in the Item pop-over has tabs Field / Graph / Text, so a card mixes a column with a total over edges.

**Interim path** while the picker's multi mode awaits Figma approval: the Columns slot is also a ComboInput that
takes a pattern (`expr_*`), and items reorder by drag or Alt+Up / Alt+Down on their lines.

**Main use cases.**

- Elena: "+" Card, the Fields tab opens on `name`; check `degree` in the picker; on degree, Format "( )" and Join
  Same line. 6 clicks.
- Genomics postdoc: "+" Bar, Columns tab, type `expr_`, All matching, Done. 5 clicks plus typing. Box: the kind
  drop-down on the row; graphty-element computes the five statistics per series group.
- Fraud analyst: "+" Pie, Graph tab: Over Edges, Direction Out, Measure Sum of amount, Group by channel; Order
  and Other top 3. About 9 clicks. Inflow versus outflow: Group by Direction.
- Cluster summary record: Rows tab; each row's Source tab Graph, Over Members, its own measure.

**Score.** Before 5, after 7 (estimated).

**Better.** Most guided: the tab names teach what kinds of data exist, and each tab shows only relevant slots;
every combination is reachable without knowing the field picker's tricks.

**Worse.** The tab words ask the reader to know the data's shape (List versus Columns); the most tabs (five on
Chart, its strip near the 248 px limit); the most element state (kept settings per tab).

## Option C. Entries first (was template-first)

**Idea.** All four things draw an ordered list of entries, and the entry list is the one thing the reader edits.
Each entry is a Field, a Pattern, a Graph value (computed) or Text, with its own label, format, color and
missing-value choice. The list sits under the row; each line shows its label above and, as its control, the
format input showing the sample node's value rendered in that format (so "34" becomes "(34)" as you choose it).
The card's template is the same entries written out as text: the "..." menu's "Write as text" opens a pop-over
with the template, and editing either view rewrites the other.

The row's main control is the first entry's field; it opens the picker in multi mode. The Data pop-over (the
row's "...") holds shared settings only: Order, Top / Other, Scale or Shares, Join (card) or Layout (record),
and the Sample line, a node drop-down (labeled by the layer's label field, not raw ids) with "Next node", "A node
that draws nothing" and "A node with a missing value"; the second shows the coded reason as the drop-down's
value text.

The source is per entry, not per thing: the Item pop-over's first row is tabs Field / Graph / Text. So there is
no destructive whole-thing source switch, and a card or record mixes columns with computed values. A pie whose
one entry is a grouped Graph value spreads into one slice per group; a single list column spreads into its
items.

**Main use cases.**

- Elena: click the Card's main control, check `degree`, Done; degree's format input: choose "(34)"; Join Same
  line is the default for a second short entry. 5 clicks.
- Genomics postdoc: "+" Bar, main control, `expr_`, All matching, Done; Data pop-over Series: By name part.
  6 clicks plus typing. Step the Sample to "A node with a missing value" to check the gap.
- Fraud analyst: "+" Pie, main control, Calculate... Edges, Out, Sum of amount by channel, Done; Top 3. About
  10 clicks. The same calculated field drops into her card as one entry ("total out", Money format).
- Hub gene record: main control, check six fields; each line already shows its value, so formatting is done by
  looking at the line.

**Score.** Before 5, after 8 (estimated).

**Better.** One model for all four things; formatting is seen as it is chosen; mixing sources is natural;
smallest new element surface (one data spec on four channels); the Sample line is the best debugging aid.

**Worse.** Shows data values in the panel (open question 4); "Write as text" needs a template parser in the
element; the least guidance about what kind of visual suits the data (no proposal, no shape tabs).

## Comparison

|                                | A. Columns first        | B. Presets first              | C. Entries first         |
| ------------------------------ | ----------------------- | ----------------------------- | ------------------------ |
| Start                          | picker, visual proposed | shape tabs, slots prefilled   | entry list, picker       |
| Elena's "TP53 (34)"            | 6 clicks                | 6 clicks                      | 5 clicks                 |
| Expression bars                | 6 + typing              | 5 + typing                    | 6 + typing               |
| Money by channel pie           | ~11                     | ~9                            | ~10                      |
| Mixed card (column + computed) | yes (computed field)    | yes (Source tab per field)    | yes (entry source)       |
| Format visible while choosing  | Format sample only      | Format sample only            | every line               |
| New element surface            | channels + proposal     | source with kept tabs + facts | one data spec            |
| Main risk                      | wrong proposal          | tab words need data knowledge | data values in the panel |

## graphty-element additions (all additive; shared by all three unless noted)

1. List channels from data: `node.pieData`, `node.chartData`, `node.labelData`, `node.recordData`, each taking a
   data spec of ordered entries (field, pattern, all-except, list column, computed, text) plus shared options
   (shares, whole, order, top N and Other, scale and its sharing scope, normalize, clip, baseline, missing and
   zero, palette and remembered category colors, value labels, legend, record layout, join). The element fills
   today's pieSizes, chartValues, label template, labelTable and shapeTexts from it; explicit item channels still
   win.
2. Computed fields: `session.data.derive` gains walks over edges, neighbors (hops) and members with direction,
   an Only-where condition, measures (count, sum, mean, min, max, most common, top N by), group by a column,
   by direction or by a time bucket of a named date column (hour to year, window and anchor), and a second
   group by. Also arithmetic and ratio for calculated columns.
3. Field catalog facts: value kinds including numeric list and date, per-field sample and range, results not yet
   run, and a fit check per target with reason codes.
4. Number and date formatting: the full `Intl.NumberFormat` and date set plus relative dates, ordinal, rank,
   wrap text and URI shortening, per entry, with a `session.data.format()` the panel uses for samples; the app's
   fixed three-significant-digit text format goes.
5. Statistics from lists and series groups (box five-number summary, sum, mean, count); a grouped-bar chart
   kind; cells colored through one palette or ramp binding.
6. Facts for the panel: legend items, "drawn on" counts with reason codes and the nodes each hits, sample nodes
   by kind, column families (name parts) for series and grid splitting.
7. Label style underline and strikethrough, a tag look per entry, and `node.shapeTexts.<i>` addressable items.
8. Option A only: a kind proposal for a set of fields. Option B only: kept settings per source variant and a
   ranked list of presets. Option C only: template parse and compile against the entry list.

compact-mantine: a multi mode for `DataFieldPicker` (checkbox rows, Done, All matching, action rows, Calculated
group) in every option; it is locked to Figma, so it needs the owner's approval.

## Recommendation

**Option C, entries first**, with A's "Draw as" proposal added to the picker footer for first-time use.

C is the only option with one mental model for all four things: a pie, a chart, a card and a record are each an
ordered list of entries, and every entry picks its own source, so the hardest use cases (a card mixing a column
with a computed total, a cluster summary with a different aggregate per row) need no special path. It shows the
formatted value on every line, which answers "what will this look like" without opening a pop-over, and the
Sample line answers "why does this node draw nothing" where the reader is already looking. It also needs the
smallest new graphty-element surface: one data spec on four channels. Its main risk, showing data values in the
panel, is a rule question for the owner, not a design defect; if he rules against it, the format input shows the
format's name and the Sample moves to the Format pop-over, and C still stands. B is the best fallback if
readers in testing do not know which fields they want, because its tabs teach the shapes of data.

## Open questions for the owner

1. Approve a multi-select mode for compact-mantine's DataFieldPicker (checkbox rows, Done, All matching,
   Calculate... and a Calculated group). Every option depends on it for picking 10 to 40 columns.
2. May the Calculate pop-over (building a count, sum or mean over edges, neighbors or members) count as a
   dedicated component like the link dialog, so it may open beside the field picker as a third level?
3. May the panel show "Drawn on 412 of 500 nodes" (a count, with the reasons in its drop-down) to explain a blank
   chart, given the no-counts rule (#8739)? If not, where should the reason for a blank visual show?
4. Option C only: may an input in the panel show a sample node's data value rendered in its format?
5. Which option to build.
