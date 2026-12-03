# Columns first: selecting and formatting data for pie, chart, card and record nodes

Design option "columns-first" for the v2 Style panel. The reader starts from the data: they pick one or more
fields in the DataFieldPicker, the panel proposes which visual suits what they picked (a pie, a chart, a card or a
record), and every picked field becomes one row of a list, a **series**, that carries its own name, color,
format, missing-value choice and emphasis. Switching the visual later keeps the series.

Use-case catalog: `design/data/node-data/use-cases.md` (shapes 1 to 10, requirements 1 to 22, element gaps 1 to 14).

## 1. The idea in one picture

```
 pick fields  -->  the element proposes a visual  -->  a row in Fill or Text  -->  series rows, each formatted
 (multi-pick)      (Pie, Bar, Line, Cells, Card,       (Pie, Chart, Card,          (name, color, format,
                    Record) from what was picked)       Record) -- as today         missing, emphasis)
```

- One picker for every source: data columns, list columns, algorithm results and computed values over the graph
  (edges, neighbors, members) sit in the same list, under plain names.
- The visual is a consequence, not the first question. A reader who does not know whether "betweenness, degree,
  closeness" wants a pie or a bar chart never has to decide before seeing it.
- Series are a list of copies (the input rule's "list with +"), so the same pattern serves pie slices, bars,
  chart lines, cells, card lines and record rows.

## 2. Where it starts

### 2.1 Two entry points, one result

| Entry            | Where                                                                                                      | What it does                                                                                                                                                                                           |
| ---------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **From data...** | First item of the everyday tier in the **Fill** section's "+" menu, and in the **Text** section's "+" menu | Opens the DataFieldPicker in multi-pick mode, filtered to what the section can draw (Fill: numbers, number lists, category lists, computed counts; Text: every field). On close, adds the proposed row |
| **Fields** tab   | The source tab strip at the top of an existing Pie, Chart, Card or Record row's pop-over                   | Same series list; the reader who added "Pie" from the "+" menu first and wants data clicks the tab                                                                                                     |

The existing "+" items (Pie, Chart, Card look, Record) stay. They add the row with fixed values, as today, on the
**Fixed** tab; the data tabs are one click away. Nothing that exists today moves.

### 2.2 What the proposal picks

graphty-element proposes; the app shows the proposal (gap C in section 10). The first proposal is applied; the
row's Switch to (`<>`) offers the others, and keeps the series.

| Picked                                                           | Fill proposes                                                 | Text proposes                        |
| ---------------------------------------------------------------- | ------------------------------------------------------------- | ------------------------------------ |
| 1 number, values in 0..1 or with a declared max                  | Pie, whole = fixed max (a gauge)                              | Card                                 |
| 1 number, other                                                  | Chart, Bar (one bar)                                          | Card                                 |
| 2 to 6 numbers, none negative, same measurement                  | Pie, whole = node total                                       | Card (2 to 4) / Record (5 to 6)      |
| 7 or more numbers, or any negative                               | Chart, Bar from zero                                          | Record                               |
| numbers whose names differ only by a date part (`deg_2026_01`..) | Chart, Line                                                   | Record                               |
| a number list                                                    | Chart, Line                                                   | Record (one row, "3 values" summary) |
| a category list                                                  | Pie, one slice per value                                      | Card (values joined by ", ")         |
| a computed count or sum grouped by a column                      | Pie (6 or fewer groups seen) / Chart, Stacked bar             | Record                               |
| mixed types (text with numbers)                                  | refused for Fill: the text fields show disabled with a reason | Card (1 to 4) / Record (5 or more)   |

### 2.3 The row in the panel

The row is today's list-thing row (R15r): a read-only strip of the series swatches, or for Card and Record the
first series' name, plus a count.

```
| v Fill                                         + |
| <> Pie      [o o o  3 fields         ]   -  ... |
| v Text                                         + |
| <> Card     [name, degree            ]   -  ... |
| <> Record   [Degree +5               ]   -  ... |
```

Clicking the control opens the main pop-over. `...` opens the thing's group menu (section 4).

## 3. The picker (DataFieldPicker, multi-pick mode)

A dedicated component, so it may be the third level. compact-mantine's DataFieldPicker today picks one field; this
design adds a `multiple` mode (a compact-mantine prop, additive). It is the only place series are added in bulk.

```
+-------------------------------------------+
| [Find field   expr_*                    ] |   search; a "*" pattern matches by name
| [x] All 6 matching                        |   action row, only while a pattern is typed
| PICKED                                    |
| = [x] # expr_ctrl_1          0.1 to 9.8   |   "=" is the drag handle; Alt+Up/Down moves
| = [x] # expr_ctrl_2          0.0 to 11.2  |
| FIELDS                                    |
|   [ ] # degree               1 to 36      |
|   [ ] T name                 412 values   |   (disabled in Fill: "text: a pie needs numbers")
| RESULTS                                   |
|   [ ] # Betweenness  (i)     0 to 0.41    |   algorithm and plugin results, plain names;
|                                           |   (i) tells what it measures
| OVER THE GRAPH                            |
|   [ ] Edges...                            |   computed sources (section 5.4)
|   [ ] Neighbors...                        |
|   [ ] Members...                          |
+-------------------------------------------+
```

- **Groups** come from the element's field catalog in this order: Picked, Fields (data columns, lists marked with a
  list glyph and "6 values" as the sample), Results (every run, built-in or plugin, with its `plainName` and an
  InfoCircle carrying its description), Over the graph.
- **Type fit**: every field is listed; a field that cannot feed the target is disabled with the element's reason
  code rendered as the app's words ("text: a chart needs numbers", "one value per node: color the node by it
  instead", "no node in this layer has it"). Requirement 6.
- **Pattern**: a search holding `*` or `?` is a name pattern; the action row "All N matching" checks them all,
  and "All except matching" appears in Record. Requirement 2, 18.
- **Order**: picked fields sit in Picked, in pick order. Drag handle (mouse, touch) or Alt+Up / Alt+Down
  (keyboard). Sort by value or name is a setting on the row (4.3), not a hand order.
- **Keys**: type to search, Up/Down to move, Space to check, Ctrl+A checks all matching, Enter closes and applies,
  Escape closes and discards the picker session.
- **Undo**: the picker is one transaction. Checks preview live on the graph; Enter commits one undo step; Escape
  rolls back. Requirement 21 (no surprise writes) and undo.

## 4. Pop-overs

Every pop-over below is at most six rows. Names sit above inputs (the `.ws-field` named line puts the name left on
the panel; in a pop-over the named line's caption sits above the control, as today's popover lines). Every input
shows a value.

### 4.1 Main pop-over, Pie and Chart (level 1)

The source is a one-of with different settings per choice, so it is the tab strip (words: Fixed, Fields, List,
Graph). Four tabs.

**Fields tab** (columns, shape 1, 2, 7, 10):

```
+-----------------------------------------------+
| [Fixed] [Fields] [List] [Graph]               |  tabs
| Fields                                      + |  "+" opens the picker (3)
| o expr_ctrl_1        [#####    ]            - |  swatch, name, value bar of
| o expr_ctrl_2        [######   ]            - |  the hovered/selected node
| o expr_trt_1         [##       ]            - |
| +3 more                                       |  opens the picker on Picked
+-----------------------------------------------+
```

- A series line: color swatch (CompactColorInput, opens the color picker with its Palettes tab, a dedicated
  third level), the field's plain name (a button; opens the single-pick DataFieldPicker to swap the field), and
  "-" right-most. Its settings button `...` appears after the name on hover, and is always shown on touch
  (`pointer: coarse`).
- A series line shows a value: the share bar of the selected node, or of the first node in the layer when none is
  selected. The name and color are values too.
- Three series lines are visible. Past three, the last line is "+N more", which opens the picker scrolled to
  Picked, where all of them are reordered or removed. A 40-column heat strip is therefore edited in the picker,
  and the panel stays six rows.

**List tab** (shape 3):

| Line       | Component                                                                            | Value shown / default |
| ---------- | ------------------------------------------------------------------------------------ | --------------------- |
| tabs       | SegmentedControl tabs                                                                | List                  |
| List       | DataFieldPicker (single, list fields only)                                           | `enriched_terms`      |
| Item names | DataFieldPicker, clearable: a parallel list, or "Value" (category lists), or "Index" | Value                 |
| Each value | grouped buttons: Slice / Bar / Point (only kinds that differ for this list)          | the kind's            |
| Statistic  | Select: Each item, Sum, Mean, Count, Box (5 numbers)                                 | Each item             |

**Graph tab** (shapes 4, 5, 6, 7; computed by the element):

| Line      | Component                                                                                                                                    | Value shown / default                            |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| tabs      |                                                                                                                                              | Graph                                            |
| Over      | grouped buttons: Edges / Neighbors / Members                                                                                                 | Edges                                            |
| Direction | grouped icon buttons: In / Out / Both (Edges, Neighbors); Hops number field (Neighbors only, scrub letter H)                                 | Both                                             |
| Measure   | pair: Select (Count, Sum, Mean, Min, Max, Most common) + DataFieldPicker (number fields on the edge / neighbor / member; disabled for Count) | Count                                            |
| Group by  | DataFieldPicker: sections "On the edge", "On the far node" (or "On the neighbor", "On the member"), and an action "Time"                     | `channel` (the first category field on the edge) |
| Period    | grouped buttons: Day / Week / Month; shown only when Group by is Time, otherwise this line is absent                                         | Month                                            |

The series list is not on this tab: the groups are the series, found by the element. Their colors, order, top N
and Other are the "..." groups below. The time window and stacking a second group (monthly by channel) are the
"Time" group in 4.3.

### 4.2 Main pop-over, Card and Record (level 1)

Card is a label look (Card, Dark, Pill, Callout). Its source tabs: **Text | Fields | Template**. Record's tabs:
**Fixed | Fields | Grid**.

**Card, Fields tab** (shape 8):

```
+-----------------------------------------------+
| [Text] [Fields] [Template]                    |
| Lines                                       + |
| B  name                     TP53            - |   B = the title line (bold by default)
|    degree                   34              - |
|    padj        <- same line 3.2e-8          - |   a line joined to the one above
+-----------------------------------------------+
```

- Each line is one series: the field name (button, opens the single picker) and its formatted value for the
  selected node, read back from the element (gap 11). "-" right-most, `...` on hover.
- A line can be **typed text** instead of a field: the "+" menu offers "Field..." and "Text"; Text adds a line
  holding a ComboInput with "Text" in it.
- No template syntax on this tab. Literal text around a value (parentheses, units, a caption) is the line's
  Caption group (4.4). Requirement 14.

**Card, Template tab** (advanced path, requirement 14): one multi-line ComboInput holding graphty-element's label
template; `{` opens an autocomplete of the same field catalog as the picker (data, results, computed). Switching
from Fields to Template writes the equivalent template; switching back is offered only when the template is
expressible as lines, otherwise Fields shows "Template in use" as its one line's value and a button to open it.

**Record, Fields tab** (shape 9):

```
+-----------------------------------------------+
| [Fixed] [Fields] [Grid]                       |
| Rows                                        + |   "+" menu: Fields..., All fields,
| Degree              [degree       ]  34     - |   Text row, Divider
| Betweenness         [betweenness  ]  0.21   - |   caption | field | value
| logFC               [logFC        ]  -2.31  - |
| +3 more                                       |
+-----------------------------------------------+
```

- The caption defaults to the field's plain name and is a ComboInput (rename in place: it is a text input, not a
  pop-over). Requirement 12.
- "All fields" adds one row per field the layer's nodes carry, in the element's order; the picker's
  "All except matching" adds all but a pattern (`*_id`). Requirement 18.

**Record, Grid tab** (W24's condition grid):

| Line      | Component                                                      | Default    |
| --------- | -------------------------------------------------------------- | ---------- |
| tabs      |                                                                | Grid       |
| Fields    | button showing the count ("8 fields"); opens the multi picker  |            |
| Rows from | grouped buttons: Name start / Name end                         | Name start |
| Split at  | ComboInput, the separator                                      | `_`        |
| Columns   | read-only value from the element's grouping: `tumor, normal`   |            |
| Rows      | read-only value: `degree, betweenness, closeness, eigenvector` |            |

The element splits `degree_tumor` into row `degree`, column `tumor` (gap D). Each cell is formatted by its row's
format; row settings are reached from the Fields tab, which lists the rows (one per metric) after a Grid is set.

### 4.3 The thing's "..." group menu

"..." opens a menu of independent groups (any-of), marking each that is set (a dot). At most 16 entries, headings
of at most 6. Choosing one opens its pop-over beside the main one (level 2).

| Heading | Pie                                            | Chart                                            | Card                                         | Record                            |
| ------- | ---------------------------------------------- | ------------------------------------------------ | -------------------------------------------- | --------------------------------- |
| Data    | Whole, Order, Missing, Time                    | Scale, Series groups, Order, Missing, Time       | Missing, Show when                           | Layout, Missing, Show when        |
| Look    | Colors, Labels, Format, Disc (today's), Legend | Colors, Labels, Format, Legend, Offset (today's) | today's label groups (Position, Wrap, Badge) | Text (today's font groups), Lines |

**Whole** (Pie; requirement 7):

| Line      | Component                                                     | Default                                              |
| --------- | ------------------------------------------------------------- | ---------------------------------------------------- |
| Whole     | tabs-free grouped buttons: Node total / Fixed max / Full turn | Node total (Fixed max when the proposal was a gauge) |
| Max       | number field (Fixed max only)                                 | the field's declared max, else the shared maximum    |
| Rest      | color swatch for the remainder (Fixed max only)               | gray 20%                                             |
| Empty pie | grouped buttons: Hide / Ring                                  | Ring                                                 |

"Full turn" is today's behavior (sizes are fractions of a turn) kept for files that use it.

**Scale** (Chart; requirement 8). The mode changes the settings, so it is a tab strip.

| Line   | Shared                                                                               | Per node                 | Set                                               |
| ------ | ------------------------------------------------------------------------------------ | ------------------------ | ------------------------------------------------- |
| tabs   | **Shared** / Per node / Set                                                          |                          |                                                   |
| line 2 | Range: read-only "0 to 41.3" (the element's extent over every node the layer covers) | Range: "each node's own" | Min / Max pair (scrub letters N, X)               |
| line 3 | Clip: grouped buttons None / 1-99% / 5-95%                                           | -                        | Center: number field (blank = none, shows "None") |
| line 4 | Baseline: grouped buttons Zero / Lowest (Zero whenever a value is negative)          | same                     | same                                              |
| line 5 | Normalize: Select Raw / Share of node / Percentile / Rank                            | same                     | same                                              |
| line 6 | Per series: grouped buttons One scale / Each series                                  | same                     | same                                              |

**Series groups** (Chart, Box and grouped bars):

| Line     | Component                                   | Default |
| -------- | ------------------------------------------- | ------- |
| Group    | grouped buttons: None / Name part / By hand | None    |
| Part     | grouped buttons: Start / End (Name part)    | Start   |
| Split at | ComboInput                                  | `_`     |
| Groups   | read-only value: "ctrl (3), trt (3)"        |         |

By hand: each series line's settings gain a "Group" line (4.4). A box chart over a group draws one box per group
from its series (element statistics, gap 5).

**Order** (Pie, Chart; requirement 10):

| Line      | Component                                                                | Default                                      |
| --------- | ------------------------------------------------------------------------ | -------------------------------------------- |
| Sort      | grouped buttons: As listed / Value / Name                                | Pie: Value; Chart: As listed                 |
| Direction | grouped icon buttons: Descending / Ascending                             | Descending                                   |
| Keep      | Select: All / Top N / Over a share                                       | Pie: Top N when more than 6 series, else All |
| N         | number field, or Share % for "Over a share" (shown when Keep is not All) | 5 / 3%                                       |
| Other     | pair: ComboInput name "Other" + color swatch                             | "Other", gray                                |

**Colors** (requirement 9). One-of with different settings, so tabs: **By series** / **By value**.

| Line     | By series                                                                                 | By value                                          |
| -------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------- |
| line 2   | Palette: ValueButton (palette list, sections Categorical, Sequential, Diverging)          | Ramp: RampEditor                                  |
| line 3   | Past the palette: grouped buttons Other / Extend                                          | Center: number field (diverging; "None" when off) |
| line 4   | Same on every node: grouped buttons Yes / No (Yes: a category keeps its color everywhere) | Domain: read-only, follows Scale                  |
| line 5-6 | (none; per-series overrides are on each series' own swatch)                               | Missing: color swatch                             |

For computed and list sources, whose series are categories rather than picked fields, per-category overrides use
the legend: clicking a category's swatch in the Legend group's list (below) opens the color picker for it.

**Labels** (requirement 12, gap 9):

| Line   | Component                                                                                            | Default                                  |
| ------ | ---------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| Show   | grouped buttons: None / Name / Value / Both                                                          | None (Pie: Value when 4 or fewer slices) |
| Format | read-only sample "48.2K"; the format itself is the menu's **Format** entry (4.5, all series at once) | the field's declared format              |
| Place  | grouped buttons: Inside / Outside                                                                    | Outside                                  |
| Size   | number field                                                                                         | 0.6                                      |

**Missing** (requirement 11, 16; never zero by default):

| Line           | Component                                                                                                                                  | Default                                                                    |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| No value       | grouped buttons: Gap / Gray / Zero                                                                                                         | Chart: Gap; Pie: Gray (a gray slice of the mean share); Card, Record: Dash |
| Gray           | color swatch (Gray only)                                                                                                                   | #9CA3AF                                                                    |
| Zero           | grouped buttons: Draw / Hide                                                                                                               | Chart: Draw; Pie: Hide                                                     |
| No data at all | grouped buttons: Hide / Empty frame                                                                                                        | Empty frame                                                                |
| Drawn on       | read-only value from the element: "412 of 500 nodes"; a button lists why the rest draw nothing (as the element's codes in the app's words) |                                                                            |

The "Drawn on" line is how a blank chart explains itself (requirement 6). It is a value, not a warning, so the
Style sidebar stays free of captions and pills.

**Time** (shape 7; Chart, and Pie over a window):

| Line         | Component                                                                                    | Default                                 |
| ------------ | -------------------------------------------------------------------------------------------- | --------------------------------------- |
| Window       | grouped buttons: All / Last N / Between                                                      | All                                     |
| N            | pair: number field + Select Days / Weeks / Months                                            | 30 Days                                 |
| Empty period | grouped buttons: Zero / Gap                                                                  | Zero for a count, Gap for a measurement |
| Split by     | DataFieldPicker, clearable (stacked bars: monthly by `channel`)                              | None                                    |
| Mark         | DataFieldPicker, clearable: a date field on the node drawn as a vertical mark (`created_at`) | None                                    |
| Threshold    | number field, blank shows "None"                                                             | None                                    |

**Show when** (Card, Record; whole visual; requirement 17):

| Line      | Component                                             | Default |
| --------- | ----------------------------------------------------- | ------- |
| Show      | grouped buttons: Always / Top N / Condition           | Always  |
| By        | DataFieldPicker (Top N: the score)                    |         |
| N         | number field                                          | 10      |
| Condition | the link dialog's condition line (today's conditions) |         |

**Layout** (Record; requirement 18):

| Line      | Component                                                                 | Default                      |
| --------- | ------------------------------------------------------------------------- | ---------------------------- |
| Header    | pair: ToggleRow + ComboInput (defaults to the node's label field's value) | On                           |
| Align     | grouped icon buttons for captions: Left / Right; values: Left / Right     | captions left, numbers right |
| Rows      | grouped buttons: Plain / Zebra / Dividers                                 | Dividers                     |
| Most rows | number field; past it the last row reads "+N more"                        | 8                            |

**Legend** (requirement 13, gap 14):

| Line      | Component                                                                                                                                 | Default                                       |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| Legend    | ToggleRow                                                                                                                                 | On for Pie and Chart from data, Off for Fixed |
| Title     | ComboInput                                                                                                                                | the layer's name                              |
| Endpoints | ToggleRow (scale min and max, and center)                                                                                                 | On                                            |
| Entries   | ScrollArea of the element's legend facts: swatch + plain name, three visible; a swatch opens the color picker for that series or category |                                               |

The legend itself is drawn by the app in the graph's key card overlay, from `session.styles.legend(layer)`, and is
exported with the figure as the overlay is today.

### 4.4 A series line's "..." menu (level 2 pop-overs)

Each series is a thing with independent groups, so its `...` is a menu. One heading, at most six entries:

| Entry                      | Lines (at most 6)                                                                                                                                                              |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Source**                 | Source tabs Field / Computed; Field: DataFieldPicker; Computed: the Graph tab's Over, Direction, Measure, Group by lines (a card or record value such as "Count of edges, In") |
| **Name and color**         | Name ComboInput (defaults to the plain name, shows it); Color swatch; Group (By hand series groups only); Opacity                                                              |
| **Format**                 | the shared Format pop-over (4.5) for this series                                                                                                                               |
| **Emphasis**               | Weight: grouped Regular / Bold; Style: Regular / Italic; Color: tabs Fixed / By value; By value: pair Threshold number + color, or a ramp; (requirement 17)                    |
| **Caption** (Card, Record) | Before: ComboInput; After: ComboInput; On: grouped buttons New line / Same line (Card)                                                                                         |
| **Show when**              | Show: grouped buttons Always / When; When: the condition line (`alt_suppliers == 0`); Missing: grouped Dash / Drop line / Text, plus the text (requirement 16)                 |

### 4.5 Format (shared pop-over; requirement 15)

Used by a series, by Labels for all series, and by the Template tab's placeholders. One-of with different settings:
tabs **Number / Percent / Money / Date / Text** (five, words).

| Line | Number                                                                            | Percent                  | Money                                    | Date                                               | Text                          |
| ---- | --------------------------------------------------------------------------------- | ------------------------ | ---------------------------------------- | -------------------------------------------------- | ----------------------------- |
| 2    | Notation: Plain / Compact / Scientific / Rank                                     | From: Fraction / Percent | Currency: Select (ISO codes, searchable) | Style: Absolute / Relative                         | Case: As is / Upper / Lower   |
| 3    | Decimals: number field (scrub D)                                                  | Decimals                 | Decimals                                 | Pattern: Select Short / Medium / Long / ISO / Time | Most characters: number field |
| 4    | Sign: Auto / Always                                                               | Sign: Auto / Always      | Compact: Yes / No                        | Unit for relative: Auto / Days / Weeks             | Long text: Cut / Wrap         |
| 5    | Unit: pair Before / After ComboInputs ("d")                                       |                          |                                          |                                                    |                               |
| 6    | Sample: read-only, the element's formatting of the selected node's value: "48.2K" | Sample                   | Sample                                   | Sample "7 weeks ago"                               | Sample                        |

Rank is the ordinal ("#4", "4th" by a Before "#"). Thousands separators follow the locale. Booleans format as the
Text tab with "Yes / No" words (a Text tab line "True as" appears only for booleans). Every format is a
graphty-element `ValueFormat` (gap E); the sample is the element's output, so what the reader sees is what draws.

## 5. Defaults: the simplest case

| Task                        | Clicks                                                                 | What the reader gets with no further setting                                                                                                                     |
| --------------------------- | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pie of 3 count columns      | "+", From data..., check 3, Enter (4)                                  | Slices as shares of the node's total, sorted largest first, palette colors the same on every node, missing gray, legend with names                               |
| Gauge of `completeness`     | "+", From data..., check 1, Enter (4)                                  | Donut of value over max 1, remainder gray, missing shows an empty ring                                                                                           |
| Bar chart of 5 centralities | "+", From data..., check 5 (or type `*` pattern + All matching), Enter | Bars from zero, scale shared across the layer's nodes, per-series normalization proposed (Percentile) when ranges differ by more than 10x, legend with endpoints |
| Card of name and one number | "+" (Text), From data..., check 2, Enter                               | Card, title bold, the number formatted by its declared format, missing as a dash                                                                                 |
| Record of all fields        | "+" (Text), From data..., Ctrl+A, Enter                                | Record, captions are plain names, numbers right, 8 rows then "+N more"                                                                                           |

Defaults are the element's neutral defaults where the element has one, and are proposal results written into the
layer (as `encode()` writes its choices), so a saved layer draws what it says.

## 6. Across nodes: shared scale versus per node

- **Default shared.** A chart, a gauge's max and a By value color read one extent computed by the element over every
  node the layer covers (gap 4). The Scale pop-over shows it as a value ("0 to 41.3"), so the reader sees the
  bounds without opening anything else.
- **Per node** draws each node against its own extent (shape comparison within a node).
- **Set** fixes min, max and center, for comparing across saved figures.
- **Pie shares** are always within a node (requirement 7); comparison across nodes is the pie's radius, which the
  existing Size can bind to the same total (the "Size by total" choice in the row's Switch to menu is not
  added here: a by-data binding on Size already does it).
- Category colors are the same on every node by default: the element assigns colors over the categories found in
  the whole layer, largest first, not per node.

## 7. Missing data and blank visuals

- Missing and zero are separate choices (Missing group), never zero by default.
- A field a target cannot use is disabled in the picker with its reason; a visual that draws on some nodes only
  shows "Drawn on 412 of 500 nodes" with the reasons one click away.
- Card and record values fall back to a dash; "Drop line" and a custom text are per series.

## 8. Reuse and undo

- **Undo.** Every pop-over edit is one `session.transaction`, one undo step. The picker is one transaction from open
  to Enter; Escape rolls back.
- **Reuse (requirement 20).** The row's `...` menu gains two items under a "Setup" heading: **Copy setup** and
  **Paste setup**. A data-driven row is one layer entry (the series spec is plain JSON in the layer), so copying it
  to another layer or subset is reading the entry and writing it; no data logic in the app. Saved styles (today's
  save and load) carry it to other graphs, where series whose fields are missing show in the Missing group's
  "Drawn on" line.

## 9. Requirement map

| #   | Requirement                                                   | Where                                                                                                                                             |
| --- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Bind all four from the panel, no JSON                         | 2, 4.1, 4.2; Record's raw JSON becomes the Fixed tab's row list                                                                                   |
| 2   | Multi-select, pattern, reorder                                | 3                                                                                                                                                 |
| 3   | List column                                                   | 4.1 List tab                                                                                                                                      |
| 4   | Computed over edges, neighbors, members, time                 | 4.1 Graph tab, 4.3 Time, 4.4 Source; element gap A/6                                                                                              |
| 5   | Algorithm results in the picker                               | 3, Results group with InfoCircle                                                                                                                  |
| 6   | Only suitable fields, say why blank                           | 3 disabled reasons; 4.3 Missing "Drawn on"                                                                                                        |
| 7   | Pie shares from raw                                           | 4.3 Whole, default Node total                                                                                                                     |
| 8   | Shared, per node, set scale; zero baseline; normalization     | 4.3 Scale, 6                                                                                                                                      |
| 9   | Colors by palette, stable, beyond 12, gradient                | 4.3 Colors, Legend entries                                                                                                                        |
| 10  | Sort, top N, Other                                            | 4.3 Order                                                                                                                                         |
| 11  | Missing versus zero                                           | 4.3 Missing                                                                                                                                       |
| 12  | Labels default to plain names, rename                         | 4.1 series lines, 4.2 captions, 4.4 Name                                                                                                          |
| 13  | Legend                                                        | 4.3 Legend                                                                                                                                        |
| 14  | Card from several fields without templates; template advanced | 4.2 Fields and Template tabs, 4.4 Caption                                                                                                         |
| 15  | Per-value format                                              | 4.5                                                                                                                                               |
| 16  | Missing fallback per field                                    | 4.4 Show when                                                                                                                                     |
| 17  | Conditional emphasis and visibility                           | 4.4 Emphasis, Show when; 4.3 Show when                                                                                                            |
| 18  | Record builder                                                | 4.2 Record tabs, 4.3 Layout                                                                                                                       |
| 19  | Elena simple path, Emma keyboard                              | 5, 3 keys, 11                                                                                                                                     |
| 20  | Reuse                                                         | 8                                                                                                                                                 |
| 21  | Input rules                                                   | tabs for one-of, "..." menus for groups, at most 6 rows, picker as third level, "-" right-most, `...` after the control and always shown on touch |
| 22  | No data logic in the app                                      | 10: every computation, proposal, scale, statistic and format is the element's                                                                     |

## 10. graphty-element API needed (all additive)

| Gap | Addition                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Catalog gap        |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| A   | **Series channels**: `node.pieData`, `node.chartData`, `node.recordData` and `node.labelFields` (card lines), each a `SeriesSpec`: `{ source: { columns: Path[] } \| { list: Path, names?: Path } \| { over: "edges" \| "neighbors" \| "members", direction?, hops?, measure: { op, path? }, groupBy?: { side: "edge" \| "far" \| "member", path } \| { time: "day" \| "week" \| "month" }, window?, splitBy? }, items?: SeriesItem[], whole?, order?, keep?, other?, missing?, zero?, scale?, normalize?, groups?, colors?, labels?, legend? }`. `SeriesItem = { path \| over, name?, color?, opacity?, format?, emphasis?, caption?, when?, missing? }`. Set, they fill `pieSizes`, `pieColors`, `chartValues`, `chartColors`, `labelTable` and the label template themselves; unset, today's channels work unchanged | 1, 2, 3, 6, 10, 12 |
| B   | **Field catalog for a target**: `session.data.sources({ channel })` returns data columns (with `number-list` and `text-list` kinds), run results with `plainName` and description, and the computed entries, each `{ id, plainName, kind, sample, fits, reason?: { code, params } }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | 3, 5               |
| C   | **Proposal**: `session.styles.proposeSeries({ section: "fill" \| "text", fields })` returns ranked `{ thing, kind, spec, code }`, in the manner of `proposeColumnBinding`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | -                  |
| D   | **Name grouping**: `session.data.groupColumns(paths, { at: "start" \| "end", separator })` returns `{ groups: [{ key, paths }] }`, used by Series groups and Grid                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | -                  |
| E   | **ValueFormat**: the full `Intl.NumberFormat` option set plus `{ date: { style: "absolute" \| "relative", pattern } , ordinal, prefix, suffix, missing: { text } \| "drop" }`, usable per series and per template placeholder; `session.format.sample(format, value)` returns the string. The app's fixed `maximumSignificantDigits: 3` goes                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | 11                 |
| F   | **Legend facts**: `session.styles.legend(layer)` returns `{ entries: [{ id, plainName, color, role? }], scale?: { min, max, center? } }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | 14                 |
| G   | **Shared extent**: scale mode `shared` computed over the layer's nodes, read back with `session.styles.extent(layer, channel)`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | 4                  |
| H   | **Draw report**: `session.styles.preview` gains `{ drawn, of, reasons: [{ code, params, count }] }` for series channels                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | -                  |
| I   | **Statistics**: `statistic: "sum" \| "mean" \| "count" \| "box"` over a list or a series group                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | 5                  |
| J   | **Rank condition**: `{ rank: { path, top } }` in conditions, for Show when Top N                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | -                  |
| K   | **Missing versus zero** on series channels: `missing: "gap" \| "gray" \| "zero"`, `zero: "draw" \| "hide"`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | 13                 |
| L   | **Cells by value**: `colors: { ramp, center?, domain }` on `node.chartData`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | 8                  |

The app writes only these specs and renders the facts; it computes nothing. Calculated arithmetic columns
(catalog gap 7) are not needed by this design; a ratio is "Share of node" normalization.

compact-mantine additions: DataFieldPicker `multiple`, `pattern` and ordered "Picked" group (props only, so its
single-pick use is unchanged).

## 11. Persona walkthroughs

### 11.1 Explorer Elena: "TP53 (34)" on each gene (explorer-elena.yaml)

1. Text section "+" -> **From data...** (2 clicks). The picker lists her fields; `name` and `degree` are near the top.
2. Check `name`, check `degree`, Enter (3). A Card row appears; every node shows "TP53" bold over "34".
3. She wants one line. Click the Card row (1), hover `degree`'s line and click its `...` (1), **Caption** (1),
   On: **Same line** (1), Before: type "(" , After: type ")" .
   Total: 5 clicks for a working card, 9 clicks and two keystrokes for "TP53 (34)". No template, no jargon.

### 11.2 Genomics postdoc: heat strip of expression, diverging around zero (genomics-cytoscape-user.yaml, W20, W22)

1. Fill "+" -> **From data...** (2). In the search, type `logFC_*`; **All 3 matching** (1); Enter (1). The proposal
   is Chart, Bar from zero (values are signed).
2. Row `<>` Switch to -> **Cells** (2).
3. `...` -> **Colors** (2): tab **By value** (1); Ramp: pick the diverging red-blue (2); Center: type 0.
4. `...` -> **Scale** (2): it reads "Shared, -4.1 to 3.8". Clip: **1-99%** (1) to tame outliers.
5. `...` -> **Missing** (2): default Gap; she sets **Gray** (1). "Drawn on 1,804 of 2,113 nodes" tells her 309 genes
   had no expression values.
6. Legend is on by default with the ramp's endpoints. To reuse on the down-regulated layer: `...` -> **Copy setup**,
   then on that layer's Fill "+" ... the row's `...` -> **Paste setup** (4).
   About 18 clicks and one typed pattern for a figure-ready heat strip that Cytoscape needs a JSON-like enhancedGraphics
   string for.

### 11.3 Fraud analyst: money moved by channel, top 4 plus Other (fraud-analyst.yaml, W06)

1. Fill "+" -> **From data...** (2) -> **Edges...** under Over the graph (1), Enter (1). A Pie row appears on the
   Graph tab: Over Edges, Both, Count, grouped by `channel` (the first category on the edges).
2. Measure: switch Count to **Sum** (2), pick `amount` (2). Direction: **Out** (1).
3. `...` -> **Order** (2): Keep reads Top N, N 5; set N to 4 (type). Other is gray, named "Other".
4. `...` -> **Labels** (2): Show **Value** (1); `...` -> **Format** (2): tab **Money** (1), Currency USD is the
   locale default, Compact **Yes** (1). Slices read "$12.4K".
5. Keyboard alternative (Expert Emma): `/` then "pie order" lands on the Order group; the picker is fully
   keyboard-driven (type, Space, Enter).
   About 19 clicks. The sum by channel is the element's computation; nothing in the app counts edges.

## 12. Known weak points (for the adversarial review)

- **Six-row ceiling against many series.** Three visible series lines plus "+N more" moves long lists into the
  picker. A reader editing the color of series 7 of 12 goes through the legend's entries, not the series list: two
  paths to the same setting.
- **Proposal surprise.** A columns-first flow chooses the visual for the reader. A wrong proposal costs a Switch
  to; a reader who never opens Switch to may not know a Bar was possible instead of a Pie. Mitigation: Switch to
  lists the other proposals first.
- **Card and Record are in Text, Pie and Chart in Fill.** The same fields cannot move from a chart to a record by
  Switch to; Copy setup and Paste setup carry them.
- **Group menus are deep.** Pie has nine group entries; finding Whole versus Order versus Labels relies on names.
- **Grid** depends on column names following a pattern; data with free names needs By hand, which only Series
  groups offers, not Grid.
- **Legend entries list** is a scrolling region inside a six-row pop-over; whether a scroll region counts as one
  row is the input rules' call.
- **Element surface.** Series channels are a large additive API (gap A); until it lands, nothing here works beyond
  today's single-field binding.
