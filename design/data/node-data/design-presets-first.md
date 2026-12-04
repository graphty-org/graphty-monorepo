# Data for pie, chart, card and record nodes: the presets-first design

In this design the reader starts by picking the shape of the data, then fills in its slots. Each pie, chart, card
and record settings pop-over opens with one strip of tabs at the top. Each tab is a ready-made preset for one data
shape: fixed values, several columns, one list column, counts over the graph, a time series, card fields, or a
record table. Picking a tab picks the preset. The tab shows only the slots that preset needs, filled with
defaults, and its first slot's field picker opens beside it at once. Everything past the defaults (order, top N,
scale, missing values, series colors, value labels, legend, number formats) lives in the pop-over's "..." menu,
one small pop-over per group.

A preset is not a new saved object. Each tab is one variant of a single graphty-element source type (section 9),
so a saved style holds the source and never the preset. The app turns tab clicks into that source and holds no
data logic. The UI says "preset", never "recipe", because graphty-element already uses "recipe"
(`session/recipe.ts`) for the reproducible document of a session.

Sources: the use-case catalog `design/data/node-data/use-cases.md` (shapes 1 to 10, requirements 1 to 22,
graphty-element gaps 1 to 14), the Style panel v2 design `design/ui/style-panel-v2/design.md` ("Input rules",
sections 2.4 to 2.6, 5.1, 7, 8) and `design/ui/input-rules.md`.

---

## 1. Where it starts

The rows are the ones the panel already has. Nothing new is added to any section's "+" menu.

| Node type | Section | "+" item            | Row as the panel draws it                                          |
| --------- | ------- | ------------------- | ------------------------------------------------------------------ |
| Pie       | Fill    | Pie                 | `[<> Pie] [swatch strip  source] [...] [-]`                        |
| Chart     | Fill    | Chart               | `[<> Chart] [kind icon  source] [...] [-]`                         |
| Card      | Text    | Card (a Label kind) | `[<> name, tier +2] [main] [...] [-]` (a Label row shows its text) |
| Record    | Text    | Record              | `[<> Record] [source] [...] [-]`                                   |

- **The row's main control** keeps its rubric (section 7 of the panel design: R15r swatch strip, chart kind R10).
  When the source is data, the field after the swatches or kind icon reads the source in the column's plain name:
  `expr_ctrl_1 +5`, `enriched_terms`, `channel (edges)`, `timestamp by day`. The app builds these words from the
  element's source description (a column reference plus counts). It is the bound-value convention of panel
  design 2.4: the column name is the value, with no pill or caption.
- **Starting writes** (panel design 5.1) change for these four things only. "+" opens the settings pop-over on the
  tab the element ranks first for this data (section 9.3, `suggestSources`), with that tab's first slot's field
  picker open beside it. Nothing is written until the reader picks a field, so Escape leaves no half-made row.
  When the layer's nodes carry no fields that fit, the pop-over opens on the "Set" tab (today's fixed values) and
  writes today's first item.
- **An existing Pie or Chart with fixed values** opens on "Set", which is today's list unchanged. Existing layers
  keep drawing exactly as they do.
- **On an iPad**, the "..." buttons and link buttons show at all times (`(hover: none)`, Input rules "Hover").
  Every path in this design is a tap on a visible control. No path needs hover, a right-click or a drag:
  reordering has Move up and Move down buttons as well as a drag handle (section 4).

## 2. The tab strips (the presets)

There is one tab strip per pop-over, and it holds the pop-over's defining choice (rule.md). Tabs are words, since
no preset has a common-knowledge icon. Each tab has a tooltip naming its data shape.

| Node   | Tabs (words)                    | Data shapes (catalog)  | Tooltip                                                                                                                        |
| ------ | ------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Pie    | Set, Columns, List, Count       | -, 1/2/10, 3, 4/5/6    | Fixed slices / One slice per column / One slice per item of a list column / Counted or summed over edges, neighbors or members |
| Chart  | Set, Columns, List, Count, Time | -, 1/2/10, 3, 4/5/6, 7 | as Pie, plus Time: counted or summed per day, week, month or year from an edge's date                                          |
| Card   | Text, Fields, Template          | 8, 1, 10               | Typed words / Fields in order / A template with {field} placeholders                                                           |
| Record | Points, Rows, Grid              | 9, 6, 10               | Words placed on the node / One row per field / Rows by columns (metric by condition)                                           |

**Width check.** A word segment takes 7 px per letter plus 16 px, and at least 40 px. The popover line is 248 px
(an unnamed control of 200 px plus two trailing slots of 24). The chart's strip is
Set 40 + Columns 65 + List 44 + Count 51 + Time 44 = 244 px, so it fits. "Fixed" (51 px) would not fit, so the
tab reads "Set", with the tooltip "Fixed values". The other strips are narrower.

**Switching tabs.** While the pop-over stays open, each tab keeps its own slot values in memory. Switching from
Columns to List and back restores the picked columns. Only the visible tab is written to the layer. Closing the
pop-over drops what the hidden tabs held. Section 7 covers undo.

**Card and the label pop-over.** A Card is a Label row of look Card. The label pop-over today holds Kind, Main,
Font, Style and Location. The source strip replaces the Kind line, which already duplicated the row's Switch to.
The pop-over then reads: tabs, Main (source lines), Font, Style, Location. Every Label look (Label, Dark, Pill,
Callout) gets the same strip, so a plain label can take several fields too.

## 3. The pop-overs, row by row

Wireframe conventions: `[ ]` is a control, `v` a drop-down, `|` divides segments, `...` the settings button,
`-` the remove button, `x` the close button, `#` and `~` field-type glyphs from DataFieldPicker. A caption line
above an input is not a row, so it is drawn on the same line as the input to save space here, as `Name:`. In the
app it is the compact-mantine caption above the input (Input rules, "Names above, never beside"). Rows are
counted on the right, with every sub-group shown.

### 3.1 Pie

Settings pop-over (level 1), 264 px:

```
Pie                                         ... x
[ Set | Columns | List | Count ]                    1
-- Columns tab -------------------------------------
Columns:  [# completeness            ] [...] [-]    2   opens DataFieldPicker (multi) beside; "..." opens the Rows menu (3.5)
Share of: [ Node total | Set max ]   Max: [M 1  ]   3   SegmentedControl; Max shows only for "Set max"
Colors:   [palette strip  Okabe-Ito v]       [-]    4   CompactColorInput, palettes tab
Hole:     [====o-----] [H 0.5]               [-]    5   Slider + number (existing Disc line, moved up)
```

- **Share of.** "Node total" draws each slice as its value divided by the sum of the node's picked values, so raw
  counts work (requirement 7). "Set max" draws a gauge: the value over the max, with the remainder as an unfilled
  gray slice (shape 1). Picking exactly one column switches this line to Set max. Max then starts at 1 when every
  value of the column lies in 0..1, otherwise at the column's maximum over the layer's nodes. Both are facts the
  element returns (`columnStats`).
- **The rest of today's Disc group** (radius, rotation, fit box, offset) stays in Advanced as today.

```
-- List tab ----------------------------------------
List:     [~ enriched_terms          ] [...] [-]    2   picker shows list columns only
Items:    [ Values | Categories ]                   3   default from the element's item kind
Labels:   [~ term_names v / None    ]        [-]    4   a parallel list column, or None
Colors:   [palette strip  Tableau 20 v]      [-]    5
```

- **Values** draws one slice per number. **Categories** draws one equal slice per distinct item, and each item
  keeps one color across every node (W21). The palette's categorical sections offer palettes of 12 and 20 colors,
  and the element cycles hue and lightness past the palette's end, so colors never run out (section 6).

```
-- Count tab ---------------------------------------
Over:      [ Edges | Neighbors | Members ]          2
Direction: [ In | Out | Both ]                      3   hidden for Members
Group by:  [# channel        (edge) v]       [-]    4   picker sections "On the edge", "On the other node" (Members: "On the member")
Measure:   [ Count v ]  Of: [# amount v]            5   Count, Sum, Mean, Min, Max; "Of" shows for all but Count
Colors:    [palette strip  Okabe-Ito v]      [-]    6
```

- Hops (neighbors), the weight column for Count, and a time window are in the Counting group (3.4). The defaults
  are 1 hop, each edge counting 1, and every edge.

### 3.2 Chart

The chart kind (Bar, Stacked bar, Line, Box, Cells) stays the row's main control and the first choice made. The
tab content follows the kind (`appliesWhen`, as today).

```
Chart                                       ... x
[ Set | Columns | List | Count | Time ]             1
-- Columns tab -------------------------------------
Columns:  [# expr_ctrl_1 +5          ] [...] [-]    2
Series:   [ One per column v ]               [-]    3   drop-down from the element's column families (3.2 note)
Scale:    [ Shared | Per node | Set ]               4
Min / Max: [m 0 ] [M 10 ]                    [-]    5   shows only for "Set" (node.chartMin / node.chartMax)
Colors:   [palette strip  Okabe-Ito v]       [-]    6   Cells: a ramp (GradientEditor / RampEditor) instead
```

Horizontal (bar kinds) moves to the Advanced Box group, so the Set scale's Min / Max pair fits in six rows.

- **Series** lists None ("One per column") and the groupings the element finds in the picked column names. For
  `expr_ctrl_1..3, expr_trt_1..3` it offers "ctrl, trt (2 series of 3)". For W24's `degree_A, degree_B,
betweenness_A, betweenness_B` it offers "A, B (2 series of 2)" and "degree, betweenness (2 series of 2)". The
  element supplies these as facts (`columnFamilies`) and the app writes the words. Box draws one box per series
  from that series' columns. Grouped and stacked bars use the series as groups.
- **Scale: Shared** (the default) gives every node the layer covers one min and max, so bars compare across nodes
  (requirement 8). **Per node** fits each node's own values. **Set** writes the existing `node.chartMin` and
  `node.chartMax`. The baseline, center, normalization and clipping are in the Scale group (3.4).
- **Box** needs no five precomputed numbers: the element computes the five statistics from each series' values
  (gap 5).

```
-- List tab ----------------------------------------
List:     [~ activity                ] [...] [-]    2   number lists only, except Cells (categories too)
Labels:   [~ None v]                         [-]    3
Scale:    [ Shared | Per node | Set ]               4
Min / Max: [m 0 ] [M 10 ]                    [-]    5   only for "Set"
Colors:   [palette strip v]                  [-]    6
```

```
-- Count tab ---------------------------------------
(as Pie's Count tab; its Colors line colors the groups, which become bars or stack layers)
```

```
-- Time tab ----------------------------------------
Date:      [@ timestamp (edge) v]            [-]    2   date fields on edges, or on members
Every:     [ Day | Week | Month | Year ]            3
Measure:   [ Count v ]  Of: [# amount v]            4
Split by:  [# None v]                        [-]    5   a category column: stacked bars or several lines
Direction: [ In | Out | Both ]                      6
```

- Wide time columns (`deg_2026_01..12`, W19) are not on this tab. They are the Columns tab with the pattern
  `deg_*`, ordered by name. A list of numbers (`activity`) is the List tab. The Time tab is only for bucketing
  edge or member dates, which is the one time-series case the reader cannot already hold as columns.
- The window ("last 30 days"), empty periods (zero for a count, a gap for a measurement), a reference mark and a
  threshold line are in the Time group (3.4).

### 3.3 Card (and every Label look)

```
Card                                        ... x
[ Text | Fields | Template ]                        1
-- Fields tab --------------------------------------
Fields:   [ name, tier, lead_time_days +1] [...] [-]  2   DataFieldPicker (multi, ordered); "..." opens the Fields menu (3.5)
Between:  [ Line | Space | Comma | Dot ]            3   what joins the fields
Font:     [Inter v]  [S 1   ]                       4   (existing)
Style:    [B][I][U][S]  [o 1F2937]                  5   (existing)
Location: [ ... existing ... ]                      6   (existing)
```

- With one field, the card is exactly today's one-field label. The simplest case stays as simple as today.
- Literal text between fields ("Lead time: ", " d") is each field's Before and After (3.5). The reader never
  types template syntax on this path (requirement 14).
- **Template** tab: one `Textarea`, with `{` or "=" opening the field picker, which inserts `{field}`. It is
  graphty-element's label template, now with a format per placeholder (`{logFC:signed 2}`, gap 11). This is
  Emma's path. It shows the same Fields menu, so a formatted field is still set from controls.
- **Text** tab: today's typed words.

### 3.4 The "..." Advanced menu for Pie and Chart

The header "..." opens a menu of the thing's groups (rule.md). It has at most 16 entries under headings of at most
6, and a set group is marked. Choosing an entry opens that group's pop-over beside the settings pop-over
(level 2). An entry shows only on the tabs it applies to.

```
Data                     Look                    Disc / Box (existing)
  Order and Other          Series colors           Disc (pie) or Box (chart)
  Scale (chart)            Value labels            Strokes (chart)
  Missing values           Legend
  Counting (Count, Time)
  Time (Time)
```

Each group pop-over (at most 6 rows):

**Order and Other**

```
Order:   [ As picked | Largest first | Name ]       1
Keep:    [ All | Top | Above % ]                    2
Top:     [N 5   ]   (or Above: [==o--] [% 3])       3   shows for Top / Above %
Other:   [Other          ]  [o 9CA3AF]       [-]    4   the merged slice's name and color
```

Defaults: As picked for Columns, Largest first for List categories and Count. Keep All, except Count and List
categories, which keep the top 5 plus Other (the vendor guidance in the catalog). Picking Largest first or Name
for a chart orders the bars on every node by the same rule, so a bar's position may differ between nodes. The
legend keeps the colors stable.

**Scale (chart)**

```
Baseline: [ Auto | Zero | Center ]  Center: [C 0]   1   Center shows for "Center"
Each series as: [ Raw v ]                    [-]    2   Raw, Share of node, Percentile, Rank
Clip:     [x]   [P 2 ] / [P 98 ]                    3   percentiles shown once on
Shared over: [ This layer | Every layer ]           4
```

Auto means zero for all-positive data and center 0 for signed data, so signed fold changes are drawn from zero
(shape 2). "Every layer" shares one scale over every layer that binds the same columns.

**Missing values**

```
Missing:  [ Gap | Gray | Zero ]                     1   chart default Gap; pie default Gray
Gray:     [o D1D5DB 100%]                    [-]    2   shows for Gray
Zero:     [ Draw | Leave out ]                      3
No data:  [ Gray disc | Nothing ]                   4   a node with no value at all
```

Missing and zero are separate choices (requirement 11). A pie's missing slice shows as a gray slice of its
neighbors' mean share. That rule belongs to the element; the app only picks "Gray".

**Series colors**

```
Palette:  [palette strip  Okabe-Ito v]       [-]    1   the same value as the Colors line
Series:   [ expr_ctrl_1 v ]                         2   drop-down of the series or categories
Name:     [Control 1          ]              [-]    3   rename; unset reads the column's plain name
Color:    [o E69F00 100%]                    [-]    4   per-series override
```

One series is edited at a time, which keeps the pop-over at 4 rows for 40 series. The drop-down uses ValueListbox
sections (panel design 8) past 12 entries.

**Value labels**

```
Show:     [ None | Values | Names | Both ]          1
Format:   [ Auto v ]  Digits: [D 2]                 2   the value format drop-down (3.5)
Place:    [ Inside | Outside ]                      3
Size:     [S 0.6 ]                           [-]    4
```

**Legend**

```
Legend    [x] Show in the legend                    1   checkbox, default on for 2+ series or categories
Title:    [expression        ]               [-]    2   unset reads the source's plain name
Ends      [x] Show scale ends                       3   charts and ramps
```

The element returns the legend as neutral facts (series, colors, scale ends). The app's legend panel draws them
and exports them with the figure (requirement 13).

**Counting (Count and Time tabs)**

```
Hops:     [H 1 ]                                    1   Neighbors only
Weight:   [# None (each 1) v]                [-]    2   Count only
Only:     [Select edges...   ]               [-]    3   the panel's existing selector editor; default "All"
Distinct: [x] Count each neighbor once              4   Neighbors only
```

**Time (Time tab)**

```
Window:   [ All | Last | Between ]                  1
Last:     [N 30] [ days v ]                         2   or a date pair for Between
Empty:    [ Zero | Gap ]                            3   default Zero for Count, Gap for Mean/Min/Max
Mark:     [@ created_at v]                   [-]    4   a node date drawn as a vertical line
Line at:  [N 100 ]                           [-]    5   a threshold line
```

### 3.5 Field, row and value formats (Card and Record)

The "..." after the Fields line (Card) or the Rows line (Record) opens a menu, not a pop-over, because each field
is its own group of settings (rule.md: "..." opens a menu of independent groups).

```
Every value of a type          Fields
  Numbers                        name
  Dates                          tier
  Text                           lead_time_days
  Yes / no                       capacity_util
                                 risk_score
                                 alt_suppliers
```

The type entries show only for types present among the picked fields. Each field gets an entry while the menu
stays at 16 or fewer. Past that (a record of 40 rows), the field entries become one entry, "A field...", which
opens the same pop-over with a Field drop-down on its first line. A field's own format overrides its type's.
Choosing an entry opens the **field pop-over** beside the settings pop-over (level 2):

```
lead_time_days                                 x
Format:  [ Number v ]   Digits: [D 0]               1   drop-down (below); the second half follows the format
Before / After: [Lead time: ] [ d ]                 2   literal text; unset reads "None"
If missing: [ Dash | Hide | Text ]  [n/a]           3   Text shows its field
Style:   [B][I]  [o 1F2937] (link)                  4   link opens the link dialog: color by threshold or ramp
Label:   [Lead time       ]                  [-]    5   Record rows only: the row label, unset reads the plain name
Show:    [ Always v ]                        [-]    6   Always, When... (opens the selector editor), Top N by...
```

The **Format** drop-down lists, with an example in each item, drawn by the element's own formatter from the
field's first value: Auto (42.3), Number (42.30), Percent (87%), Compact (48.2K), Scientific (3.2e-8),
Signed (-2.31), Currency (USD 1,240), Unit (42 d), Ordinal (#4), Date (Mar 4, 2026), Time ago (7 weeks ago),
Yes / no, Text. The second half of line 1 follows the format: Digits for the number formats, a currency drop-down
for Currency, a unit drop-down for Unit, a date style drop-down for Date. The words "yes", "no" and the
relative-time words come from the browser's `Intl` formatters in the app's locale, or from words the app passes.
The element never ships English.

### 3.6 Record

```
Record                                      ... x
[ Points | Rows | Grid ]                            1
-- Rows tab ----------------------------------------
Rows:     [ Degree, Betweenness +4       ] [...] [-]  2   DataFieldPicker (multi): All, by pattern, All except, Text row
Header:   [ None | Node name | Field ]  [# v]       3   Field shows a picker beside
At most:  [N 8 ]                             [-]    4   then a "+N more" row; unset reads "All"
Look:     [ Plain | Zebra | Lines ]                 5
Align:    [ Label left, value right v ]      [-]    6
```

- **Adding many rows at once** happens in the picker (4.1): "All fields", "Matching..." (a pattern such as
  `expr_*`), and "All except..." (check all, then uncheck). **Text row** is a picker action
  (`DataFieldAction`) that adds a typed-text row, which then edits its words in its field pop-over.
- Cell picture, padding and font (today's Table group) are in the Advanced menu as "Table".
- **Grid** tab: a Columns line (multi picker), a "Rows by" drop-down from the element's column families
  ("metric by condition: degree, betweenness by tumor, normal"), Header, Look, Align. Each cell takes its row's
  format.
- **Points** tab: today's free-placed fields (`node.shapeTexts`). Each field's source is now Text or Field (gap
  12), set in its field pop-over, with a Point pair line in place of Label.
- **A cluster summary** (shape 6) is the Rows tab on a collapsed node or a community node. In its picker, the
  "Members" section lists aggregates over members: count by a category, mean, sum, most common, and the top 3 by a
  score as text. The element computes these (gap 6), and they arrive as ordinary fields.

## 4. The slot pickers

### 4.1 DataFieldPicker in multi mode (compact-mantine, additive)

One component serves every slot. It opens beside its line as a dedicated component (third level allowed).

- **Sections** (`group`): "Data" (the node's columns), "Results" (algorithm results, plugin results included,
  under their plain names, each with a tooltip saying what it measures from the element's catalog;
  requirements 5 and 10), and on Count and Time slots, "On the edge", "On the other node" and "On the member".
- **Type fit.** Fields whose type does not suit the slot are shown, not hidden, with `disabledReason` in place of
  their sample. For example: "text: a chart needs numbers", "3 of 40 nodes have a value". The words come from the
  element's refusal codes (`columnFits`, already in `EncodingSpec.ts`) and are written by the app
  (requirement 6).
- **Single click vs many.** Clicking a row's name picks that one field and closes the picker, so Elena's case is
  one click. Clicking a row's checkbox (a 24 px target, fine for touch) adds or removes it and keeps the picker
  open. Shift-click picks a range.
- **Pattern.** Typing in the search box filters the list. When the text matches two or more fields, an action row
  appears first: "Pick all matching expr_ (6)". The pattern is saved as a pattern, so a column added later with
  the same prefix joins the chart (`{ pattern: "expr_*" }`).
- **All / All except.** Action rows "All fields" and "All except..."; the second checks all and leaves the reader
  to uncheck. It is saved as `{ all: true, except: [...] }`, so it holds when columns change.
- **Order.** Picked fields list first, in order, each with a drag handle and Move up / Move down buttons (the
  keyboard: Alt+Up, Alt+Down). The rest follow, unpicked.
- **Keyboard.** The whole picker works from the keyboard: arrows, Space to check, Enter to pick one, Escape to
  close (Emma; requirement 19).

compact-mantine is locked to Figma. The multi mode (`multiple`, `values`, `onValuesChange`, `pattern` and
order actions) needs the owner's `Figma-Approved` trailer. Until it lands, the app cannot ship the many-column
path.

### 4.2 Palettes and ramps

Colors lines use CompactColorInput's palettes tab (being added). Its Categorical section includes palettes of 12
and 20 colors. Cells and diverging data use the existing RampEditor or GradientEditor, and a diverging ramp is
centered on the Scale group's center.

## 5. Requirements mapped

| #   | Requirement                                    | Where in this design                                                                                                                                                             |
| --- | ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Bind all four from the panel, no JSON          | tabs 3.1 to 3.6; Record's raw JSON line goes away                                                                                                                                |
| 2   | Many columns in one step, reorder              | picker multi mode, pattern, All except, order buttons (4.1)                                                                                                                      |
| 3   | A list column as a source                      | List tab (pie, chart)                                                                                                                                                            |
| 4   | Computed over edges, neighbors, members, time  | Count and Time tabs, Counting and Time groups; computed by the element (9.1)                                                                                                     |
| 5   | Results in the same picker                     | picker "Results" section (4.1)                                                                                                                                                   |
| 6   | Only fitting fields; say why nothing draws     | disabledReason in the picker; an error state on the source control with a tooltip (8)                                                                                            |
| 7   | Pie shares from raw values                     | Share of: Node total (3.1)                                                                                                                                                       |
| 8   | Shared, per node or set scale; zero; normalize | Scale line; Scale group (3.4)                                                                                                                                                    |
| 9   | Stable colors, 12+; ramps                      | Colors line, Series colors group, 20-color palettes, ramps (4.2)                                                                                                                 |
| 10  | Sort, top N or under x% into Other             | Order and Other group                                                                                                                                                            |
| 11  | Missing and zero as separate choices           | Missing values group                                                                                                                                                             |
| 12  | Labels default to plain names, rename          | Series colors Name; field pop-over Label                                                                                                                                         |
| 13  | Legend with names and scale ends               | Legend group; element legend facts                                                                                                                                               |
| 14  | Card from several fields without template      | Card Fields tab, Between, Before / After; Template tab for experts                                                                                                               |
| 15  | Per-value format                               | field pop-over Format (3.5)                                                                                                                                                      |
| 16  | Missing fallback per field                     | field pop-over If missing                                                                                                                                                        |
| 17  | Conditional emphasis and visibility            | field Style link (threshold or ramp); field Show; whole visual: the layer's own "Select nodes..." with its existing Top N by selector                                            |
| 18  | Record builder                                 | Record Rows and Grid tabs, picker actions, At most, Header, Look, Align                                                                                                          |
| 19  | Two-step simple path; full control, keyboard   | sections 7 and 10; keyboard picker                                                                                                                                               |
| 20  | Reuse on another subset                        | the source is ordinary layer data: Duplicate layer, then change its selection; saved styles carry it; the session recipe names columns by name, so it carries to another dataset |
| 21  | Input rules                                    | section 8 audit                                                                                                                                                                  |
| 22  | No data logic in the app                       | section 9: every computation is an element option                                                                                                                                |

## 6. How it scales across nodes, missing data, colors and the legend

- **Scale.** Shared is the default. The element computes one domain over every node the layer covers and
  recomputes it when data or the selection changes, so the reader never sets min and max to compare nodes. Per
  node and Set are one click away on the Scale line. "Every layer" in the Scale group shares the domain across
  layers that bind the same columns, for the up-regulated and down-regulated subsets of W20.
- **Pies** have no scale: Node total makes each pie a composition. A gauge (Set max) shares its max across nodes.
- **Missing data.** Charts leave a gap and pies draw a gray slice. A node with no value draws a gray disc or empty
  plot frame, never a zero, so "no data" is visible (W20). Zero is drawn as zero unless the reader picks
  "Leave out". Cards and records show a dash.
- **Colors.** Series and category colors are assigned once per layer, by the order of first appearance across all
  of the layer's nodes. "ribosome biogenesis" therefore gets the same color on every node. Past the palette's
  length, the element derives further colors (lightness steps of the palette), so 12 or more categories never
  repeat a color. Top N plus Other keeps the count low by default.
- **Legend.** On by default when there are 2 or more series or categories. The app's existing legend panel draws
  the element's legend facts: series names and colors, a ramp with its ends, and the Other entry.

## 7. Defaults, clicks and undo

| Task                                | Clicks | Path                                                                          |
| ----------------------------------- | ------ | ----------------------------------------------------------------------------- |
| Card from one field                 | 2      | Text "+" > Card; click `name` in the open picker                              |
| Pie from 3 count columns            | 5      | Fill "+" > Pie; Columns is suggested and its picker open; check 3; Escape     |
| Bar chart from `expr_*` (6 columns) | 4      | Fill "+" > Chart (Bar); type `expr_`; "Pick all matching"; Escape             |
| Sparkline from a list column        | 3      | Fill "+" > Chart; row kind Line; the List tab is suggested, click `activity`  |
| Pie of edge counts by `channel`     | 4      | Fill "+" > Pie; Count tab; Group by `channel`; done (Over Edges, Both, Count) |

Defaults that make these short: the suggested tab (section 9.3), the picker opening beside on add, Shared scale,
Node total, the Okabe-Ito palette (Tableau 20 for categories past 8), top 5 plus Other on categorical sources,
gaps and gray for missing values, the legend on, and plain names as labels.

**Undo.** Each change is one style write through `session.styles`, journaled like every other write, so Undo
(Ctrl+Z / Cmd+Z, and the app's undo button on iPad) reverts it. Picking a tab writes the new source in one step
and removes the old one, so one Undo restores the previous tab with its values. Checking several columns in the
picker is one write per check. Closing the picker does not batch them, so each check can be undone alone. "-" on
the row removes the thing and every setting it has on this layer, as today, and is one Undo.

## 8. Input rules audit

| Rule                                                                 | How this design meets it                                                                                                                                                |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| compact-mantine only                                                 | SegmentedControl, PanelField select, ComboInput numeric, Slider, CompactColorInput, RampEditor, DataFieldPicker, Checkbox, ToggleIconButton, Textarea (Mantine, themed) |
| Names above inputs                                                   | every line has a caption above; the tab strip has none, being self-describing words with tooltips                                                                       |
| Every input shows a value                                            | unset lines read their default: "None", "All", "Auto", "Always", the plain name                                                                                         |
| Pop-overs at most 6 rows                                             | counted in every wireframe; the largest is 6                                                                                                                            |
| One-of as tabs, any-of as a "..." menu                               | presets are the one tab strip; formatting groups are the "..." menu; fields are a "..." menu                                                                            |
| Nesting                                                              | panel > settings (1) > group or field pop-over (2) > picker, color picker, link dialog or selector editor (3)                                                           |
| No in-place pop-overs                                                | every pop-over opens beside; tabs switch content in place, which rule.md says tabs may do                                                                               |
| "-" right-most; link and "..." after the control, hidden until hover | slot order `[control] [link or ...] [-]`; shown always on `(hover: none)`                                                                                               |
| No captions, pills or warnings in the sidebar                        | a draws-nothing state is the source control's error outline with a tooltip; no text line is added                                                                       |
| Graph, never Scene                                                   | no such word appears                                                                                                                                                    |

## 9. graphty-element API (all additive)

### 9.1 One source type for list channels

A new binding form on the list channels (`node.pieSizes`, `node.chartValues`), the record channels and the
label fields. Each tab writes one variant. The element sets the list length, reads the values, and computes
everything.

```ts
type ListSource =
    | { from: "values" } // Set: today's fixed list
    | { from: "columns"; columns: ColumnPick; series?: SeriesSplit }
    | { from: "list"; column: ColumnRef; items?: "values" | "categories"; labels?: ColumnRef }
    | {
          from: "edges" | "neighbors" | "members";
          direction?: "in" | "out" | "both";
          hops?: number;
          only?: Selector;
          distinct?: boolean;
          groupBy: { column: ColumnRef; on: "edge" | "far" | "member" };
          measure?: { op: "count" | "sum" | "mean" | "min" | "max"; column?: ColumnRef };
      }
    | {
          from: "time";
          date: ColumnRef;
          every: "day" | "week" | "month" | "year";
          window?: { last: number; unit: "day" | "week" | "month" | "year" } | { from: string; to: string };
          direction?: "in" | "out" | "both";
          splitBy?: ColumnRef;
          empty?: "zero" | "gap";
          measure?: { op: "count" | "sum" | "mean" | "min" | "max"; column?: ColumnRef };
      };

type ColumnPick = readonly ColumnRef[] | { pattern: string } | { all: true; except?: readonly ColumnRef[] };

interface ListShaping {
    share?: "total" | { max: number }; // pie
    scale?: "shared" | "node" | { min?: number; max?: number; center?: number };
    sharedOver?: "layer" | "layers";
    baseline?: "auto" | "zero" | { center: number };
    normalize?: "raw" | "share" | "percentile" | "rank";
    clip?: { low: number; high: number }; // percentiles
    order?: "picked" | "value" | "name";
    keep?: { top: number } | { abovePercent: number };
    other?: { name?: string; color?: ColorValue };
    missing?: "gap" | "gray" | "zero";
    zero?: "draw" | "omit";
    noData?: "gray" | "none";
    palette?: PaletteId;
    colors?: Readonly<Record<string, ColorValue>>;
    names?: Readonly<Record<string, string>>;
    valueLabels?: { show: "values" | "names" | "both"; format?: ValueFormat; place?: "inside" | "outside" };
}
```

This covers catalog gaps 1 to 9 and 13 in one shape.

### 9.2 Fields for cards and records

```ts
interface FieldItem {
    value: ColumnRef | { text: string };
    label?: string; // record rows; default the column's plain name
    format?: ValueFormat;
    before?: string;
    after?: string;
    missing?: { show: "dash" | "hide" | "text"; text?: string };
    color?: ColorValue | RuleBinding; // by threshold or ramp through the link dialog's binding
    weight?: "bold";
    italic?: boolean;
    when?: Selector | { top: number; path: Path };
}
interface ValueFormat {
    style:
        | "auto"
        | "number"
        | "percent"
        | "compact"
        | "scientific"
        | "signed"
        | "currency"
        | "unit"
        | "ordinal"
        | "date"
        | "relative"
        | "boolean"
        | "text";
    digits?: number;
    currency?: string;
    unit?: string;
    dateStyle?: "short" | "medium" | "long";
}
// node.labelFields: { fields: FieldItem[] | { pick: ColumnPick }; between: "line" | "space" | "comma" | "dot";
//                     typeFormats?: Partial<Record<AttributeType, ValueFormat>> }
// node.recordRows:  { rows: FieldItem[] | { pick: ColumnPick }; header?: "name" | ColumnRef; maxRows?: number;
//                     look?: "plain" | "zebra" | "lines"; align?: ...; grid?: SeriesSplit }
```

The element lays a record out into its existing `labelTable` drawing. This covers gaps 10 to 12. Boolean and
relative-time words come from `Intl` in the locale the app sets, or from a words option the app passes, so the
element ships no English. The app's fixed `{ maximumSignificantDigits: 3 }` for text bindings is removed: Auto is
the element's.

### 9.3 Facts the panel reads (neutral, coded)

- `styles.suggestSources(layer, target)`: the tabs that fit this layer's data, ranked, with the column picks they
  would start from. These are facts, for example `{ from: "list", column: "enriched_terms", fit: 0.97 }`. The app
  chooses the tab to open.
- `data.columnFamilies(columns)`: stems and parts found in column names, used for Series and Grid.
- `data.columnStats(column, scope)`: min, max, count present, distinct count, item kind, used for gauge max and
  fit reasons.
- `styles.sourceFits(source, channel)`: `{ ok: true }` or `{ ok: false, refusal: { code, params } }`, for
  example `E_NOT_NUMERIC`, `E_NO_VALUES` with `{ present: 3, total: 40 }`.
- `styles.drawsNothing(layer)`: per bound thing, a coded reason and a node count when every covered node draws
  nothing (requirement 6).
- `styles.legend` (existing `legend.ts`): gains entries for list sources (series, colors, Other, scale ends)
  (gap 14).
- `formatValue(value, ValueFormat, locale)`: the same formatter the canvas uses, so the Format drop-down shows
  real examples.

## 10. Three persona tasks, click by click

### 10.1 Explorer Elena (explorer-elena.yaml): her gene's name and degree on each node

1. Node tab, Text section "+", **Card**. The card pop-over opens on the Fields tab, since the element suggests it
   when a text column like `name` exists, with the field picker open beside it.
2. Click **name**. The picker closes. Every node shows its name on a card. _Two clicks: done._
3. She wants the degree too. Click the Fields line. The picker opens with `name` checked first. Click the
   checkbox of **degree** (under "Results", with the tooltip "how many edges touch the node"). Escape. The card
   reads "TP53" over "34". _Two more clicks._
4. Optional, for "TP53 (34)": Between > **Space**; the Fields "..." > **degree** > Before `(` and After `)`.
   _Six clicks and two typed characters._ There is no template syntax and no jargon on screen.

### 10.2 The genomics postdoc (genomics-cytoscape-user.yaml, W20): expression bars, comparable across genes

1. Fill "+", **Chart**. The row's kind is Bar. The Columns tab is suggested because six numeric columns share the
   stem `expr_`, and the picker is open.
2. Type `expr_` in the picker's search. Click **Pick all matching expr\_ (6)**. Escape. Six bars per gene, one
   shared scale over every gene, Okabe-Ito colors, the legend on.
3. **Series** drop-down: "ctrl, trt (2 series of 3)". The bars group as control and treated.
4. Change the row's kind to **Box**: one box per condition, its statistics computed by the element.
5. Header "...", **Missing values**: the default is already Gap. Genes without data draw an empty frame, never a
   zero bar.
6. To reuse for the down-regulated list: layer menu **Duplicate layer**, then **Select nodes...** for the other
   subset. The Scale group's **Every layer** keeps both on one scale.
   _About 9 clicks plus typing `expr_`, against hand-placed values in every tool the persona knows._

### 10.3 The fraud analyst (fraud-analyst.yaml, W06): where an account's money goes, and its risk at a glance

1. Fill "+", **Pie**. The Count tab is suggested, because edges carry a category column `channel`. Its Group by
   picker is open.
2. Click **channel** under "On the edge". The pie shows edge counts by channel, top 5 plus Other.
3. **Direction: Out**. **Measure: Sum**, **Of: amount**. The slices are outgoing money by channel, as shares of
   the node's own total.
4. Header "...", **Order and Other**: **Keep Top**, **Top 3**. A 4-slice pie, largest first.
5. Text "+", **Card**, then click **account_id**. Open the Fields line, check **risk_score** and
   **opened**. Escape.
6. Fields "...", **risk_score**: Format **Number**, Digits **2**; Style link: the link dialog, Map by threshold,
   at 0.8 and above red. Fields "...", **opened**: Format **Time ago** ("7 weeks ago").
   _About 20 clicks for both visuals, with no precomputed columns._

## 11. Known weak points of this design (for the reviewers)

- **Presets hide the combinations.** A chart of three columns plus one edge count (columns and a computed value
  together) has no tab. The workaround is a derived column (`session.data.derive`), which is not in the panel.
  This is the price of one source per tab.
- **The tab must be right before the slots make sense.** A reader who does not know their data is a "list" may
  pick Columns and find nothing fits. `suggestSources` and the picker's disabled reasons are the guard. Their
  quality decides this design.
- **Series colors one at a time.** Overriding 12 colors is 12 drop-down visits. The palette covers the normal
  case.
- **Card fields bring two menus** (the header "..." and the Fields line "..."). Both are "...", one per thing and
  one per field. A reader may open the wrong one first.
- **The card pop-over loses its Kind line** to the tab strip. Changing the look moves fully to the row's Switch
  to, which is where E196 already put it.
- **The width is tight.** The chart strip uses 244 of 248 px. Translated tab words will not fit, so that locale
  needs a drop-down instead.
- **The compact-mantine dependency.** The many-column path waits on the owner's Figma approval of the picker's
  multi mode.
