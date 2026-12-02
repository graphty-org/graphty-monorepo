# Data for nodes, design option "template-first"

Pie, chart, card and record nodes all draw the same thing: an ordered list of values taken from the node or the
graph around it, each with a name, a format and a color. This design gives all four one shared **Data**
pop-over that picks where the values come from, and draws the values themselves as a field list under the row in
the Style panel, one line per field, each line showing the sample node's value in its chosen format. The field
list and the label template are two views of one value, so the card's template (graphty-element already has
one) is just the field list written out as text.

Think of a spreadsheet's "Select data source" dialog (series list plus a number format per series) married to
a mail-merge template.

## 1. The model in one paragraph

A node's data is a **data spec** that graphty-element owns: a **source** (Fixed, Fields, Edges, Neighbors,
Members), an ordered list of **entries** (a field, a name pattern such as `expr_*`, "all fields except", or a
piece of typed text), and shared settings (order, top N and Other, scale, missing values, colors, legend).
Each entry has a label, a format, a color and a missing-value fallback. graphty-element resolves the spec per
node into what it already draws (pie sizes, chart values, label text, label table), computes every share,
scale, aggregate and format, and reports neutral facts back (sample values, problems as `{ code, params }`,
legend items). The app only writes the spec and draws the controls.

## 2. Where it starts

Nothing new is added to the "+" menus. The four things already exist; each gains data through its own row.

| Thing  | Section | Row today                            | Row with data                           |
| ------ | ------- | ------------------------------------ | --------------------------------------- |
| Pie    | Fill    | `[<> Pie] [3 slices] [...] [-]`      | `[<> Pie] [expr_ctrl_1 +5] [...] [-]`   |
| Chart  | Fill    | `[<> Bar] [1 2 3] [...] [-]`         | `[<> Bar] [expr_* ] [...] [-]`          |
| Card   | Text    | `[<> Card] [name] [...] [-]`         | `[<> Card] [display_name +1] [...] [-]` |
| Record | Text    | `[<> Record] [Field 1 +2] [...] [-]` | `[<> Record] [Degree +5] [...] [-]`     |

The row's **main control is the Data value** (a `ValueButton`, like a swatch opens the color picker): it shows
the first entry's label and "+N" for the rest, or the pattern itself. Clicking it opens the **Data pop-over**
beside the panel (level 1). The row's "..." still opens the thing's own settings (chart kind, size, offset,
card look), unchanged.

Under the row, the **field list** shows one line per entry (design.md 2.5 "Lines under a row"; the Input rules
say a list of copies stays a list with "+", so it lives in the panel, not in a six-row pop-over):

```
Fill                                                    [+]
  [<> Bar ]  [ expr_ctrl_1 +5     ]                [...] [-]
     Fields                                              [+]
  ::  [#] expr_ctrl_1    [ 4.12        ]           [...] [-]
  ::  [#] expr_ctrl_2    [ 3.98        ]           [...] [-]
  ::  [#] expr_trt_*     [ 7.40 +2     ]           [...] [-]
```

- Gutter: a drag handle (`::`) to reorder; Alt+Up / Alt+Down moves the focused line (keyboard path).
- Name column: the color swatch (pie and chart only; `CompactColorInput` swatch, opens the color picker) and the
  entry's label, which is the field's plain name until renamed. A pattern entry shows its pattern.
- Control column: the **format line**. A `ComboInput` whose value is the sample node's value in the entry's
  format ("-2.31", "87%", "48.2K", "7 weeks ago", "-" when missing). Its options are format presets, each shown
  as the sample rendered that way (below). Emma may type a format code instead.
- Trailing slots: "..." opens the Field pop-over (6), then "-". Both hidden until hover on a mouse; always shown
  on touch (`pointer: coarse`), so the iPad has no hover-only path.
- The list's "+" opens `DataFieldPicker` to add entries (5).

The Fixed source keeps today's slice and value lines exactly (fixed share or value instead of a format line).

## 3. The Data pop-over

`SettingsPopout`, 264 px, title "Data", at the row's height. Row 1 is the tab strip for the defining one-of,
the source (Input rules: one-of choices are tabs, at most five, all words since no source has a
common-knowledge icon). The header holds the "..." menu of the any-of groups (4).

Tabs per thing:

| Thing  | Tabs                                        |
| ------ | ------------------------------------------- |
| Pie    | Fixed, Fields, Edges, Neighbors, Members    |
| Chart  | Fixed, Fields, Edges, Neighbors, Members    |
| Card   | Fields, Template, Edges, Neighbors, Members |
| Record | Fields, Edges, Neighbors, Members           |

Card has no Fixed tab because typed text is a Text entry in its Fields list; Template is a second way of
setting the same value (the rule's "Custom or Palettes" case), so it is a tab. A list column is not a tab: it
is a field like any other, and picking it as the only entry spreads its items (shape 3).

Every tab ends with the same **Sample** line: the node whose values the format lines show.

### 3.1 Fields tab

```
+--------------------------------------------------------+
| Data                                          [...] [x] |
| [Fixed] [*Fields*] [Edges] [Neighbors] [Members]        |
| Fields                                                  |
| [ expr_ctrl_1, expr_ctrl_2 +4                       v ] |
| Series                                                  |
| [ One ] [ By name end ] [ By name start ]               |
| Order                                                   |
| [ Listed ] [ Value ] [ Name ]                           |
| Scale                                                   |
| [ Shared ] [ Per node ] [ Set ]                         |
| Sample                                                  |
| [ TP53                                          < > ] |
+--------------------------------------------------------+
```

| Line   | Component                                  | Values and default                                                                                                                                                                                                                            |
| ------ | ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fields | `DataFieldPicker` (multi, see 5)           | the entries; shows the first two labels and "+N"                                                                                                                                                                                              |
| Line 3 | `SegmentedControl` (grouped buttons)       | Chart, Record: **Series** One / By name end / By name start (groups `expr_ctrl_1` with `expr_trt_1`). Pie: **Shares** Of total / As given (default Of total). Card: **Join** New line / Same line (default New line)                          |
| Order  | `SegmentedControl`                         | Listed (default) / Value / Name                                                                                                                                                                                                               |
| Line 5 | `SegmentedControl` or numeric `ComboInput` | Chart: **Scale** Shared (default) / Per node / Set. Pie: **Top** All (default) or N, the rest merged into Other. Card: **Width** in characters (default the card look's). Record: **Rows** All or N, the rest shown as "+N more" (default 12) |
| Sample | `ComboInput` of node ids, `<` `>` buttons  | the first node the layer covers that has every entry; `[` and `]` step                                                                                                                                                                        |

Choosing **Set** on Scale writes the current shared extent as min and max, so the fields show values, and the
reader changes them in the Scale group (4). Nothing opens in place.

The Sample picker's top rows are actions: "Next node", "A node that draws nothing", "A node with a missing
value". This is how a reader finds a blank chart without a warning sentence in the panel (11).

### 3.2 Edges tab (shapes 4 and 7)

```
| [Fixed] [Fields] [*Edges*] [Neighbors] [Members]        |
| Direction                                               |
| [ In ] [ Out ] [ Both ]                                 |
| Measure                                                 |
| [ Sum         v ] [ amount                          v ] |
| Group by                                                |
| [ channel                     v ] [ Each value      v ] |
| Top                                                     |
| [ 5                                                   ] |
| Sample                                                  |
| [ acct_88213                                    < > ] |
```

- **Direction**: `SegmentedControl`, default Both (Out when the graph is directed and the thing is a pie).
- **Measure**: a pair. Left a `ComboInput` Count / Sum / Mean / Min / Max (default Count); right a
  `DataFieldPicker` of numeric edge fields, showing "Edges" while Count is chosen.
- **Group by**: a pair. Left a `DataFieldPicker` with two groups, "Edge" and "Other end" (the far node's fields,
  for supply-chain `region`), plus a None row. Right: for a date field a `ComboInput` **Per** Day / Week /
  Month / Year (a time series, shape 7); for any other field it reads "Each value".
- Line 5 as in 3.1 (Top for a pie, Scale for a chart).

Each group becomes one entry. Because groups are found per node, the field list under the row shows one line,
"Each channel", with one format and the palette; per-value colors are set in the Colors group (4).

### 3.3 Neighbors tab (shape 5)

Same as Edges, with the Direction line replaced by a pair **Reach**: `[ 1 hop v ] [ Both v ]` (hops 1 to 3,
direction). Measure adds nothing new; Group by lists neighbor fields, including algorithm results such as
`community`.

### 3.4 Members tab (shape 6)

Same as Edges, with Direction replaced by **Members of**: a `ComboInput` with "This collapsed node" and every
category field ("same `community`"). Measure adds **Most common** and **Top 3 by** (its right half then picks
the score), so a cluster record can list hubs as text.

### 3.5 Template tab (card only)

```
| [Fields] [*Template*] [Edges] [Neighbors] [Members]     |
| Template                                       [{ }]   |
| [ {display_name} ({degree})                           ] |
| [ {logFC:+0.00}  padj {padj:0.0e0}                    ] |
| [                                                     ] |
| Sample                                                  |
| [ TP53                                          < > ] |
```

A multi-line text input (three rows tall, counted as three) showing the field list compiled to text, one card
line per text line, `{field}` or `{field:format}` per value. `[{ }]` after the control opens `DataFieldPicker`
and inserts the picked field at the caret. Editing writes the same data spec: graphty-element parses the
template into entries, so switching back to Fields shows them as lines. Text the parser cannot turn into
entries stays in the template, and the Fields tab then shows a single Text entry holding it.

## 4. The Data "..." menu

Any-of groups, each its own pop-over beside the Data pop-over (level 2), at most six rows. Entries that do not
apply to the thing or source are left out. A set group is marked, as every "..." menu marks set groups.

| Heading | Group        | Lines (component)                                                                                                                                                                                                            |
| ------- | ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Values  | Other        | Top (numeric `ComboInput`, All), Under (percent, off), Other label (text, "Other"), Other color (swatch, gray)                                                                                                               |
| Values  | Scale        | Min, Max (pair), Center (numeric, unset; set to 0 for signed data), Clip (percent), Normalize (Raw / Share of row / Percentile / Rank), Baseline (Zero / Minimum)                                                            |
| Values  | Missing      | Missing (Gap / Gray / Zero; default Gray for pie and chart, a dash for card and record), Zero (Value / As missing), Fallback text ("-")                                                                                      |
| Values  | Time         | Window (Last N periods / All), Empty periods (Zero / Gap; Zero for Count, Gap otherwise), Mark at (date field), Threshold (numeric). Edges with a date Group by only                                                         |
| Look    | Colors       | tab strip Palette / Gradient; Palette (palette picker, 12+ colors), Value colors (opens the existing per-value color list, with its "Fold into Other" overflow choice); Gradient (`RampEditor`, centered when Center is set) |
| Look    | Value labels | Show (None / Value / Share / Name), Format (format `ComboInput`), Place (Inside / Outside). Pie and chart only                                                                                                               |
| Look    | Record       | Header (checkbox), Dividers (None / Lines / Zebra), Label align, Value align (Left / Right). Record only                                                                                                                     |
| Look    | Legend       | Show (checkbox, on), Title (text, the row's name)                                                                                                                                                                            |
| Reuse   | Copy data    | an action entry: copies the data spec                                                                                                                                                                                        |
| Reuse   | Paste data   | an action entry: writes a copied spec onto this thing, any layer                                                                                                                                                             |

That is at most 10 entries under three headings, inside the 16 / 6 caps. Copy and Paste are actions, not
groups; they are listed because the menu is the only place in the pop-over with room, and they open nothing.

## 5. Adding entries: the field picker

The list's "+" and the Fields line both open `DataFieldPicker` (a dedicated component, so it may be the third
level). Fields are grouped "Node", "Algorithm results" (plugins included, under their `plainName`, with the
algorithm's description in the row tooltip), "Calculated", each row with its type glyph and a dimmed sample
("0.12 to 0.97", "8 values"). Fields whose type cannot fill the target show their reason instead of the sample
and cannot be picked ("text", "no numbers"), so a string column never silently draws nothing.

Rows above the fields (the picker's `actions`):

- **Add all shown**: adds every field the search box currently matches as one pattern entry (typing `expr_`
  then this action gives `expr_*`).
- **All fields**: one "all except" entry; its Field pop-over lists exclusions.
- **Text**: a typed-text entry (card lines, record header or divider rows).
- **Calculate...**: opens graphty-element's calculated-value dialog (the same lines as the Edges tab, or
  arithmetic), whose result then appears under "Calculated" in every picker. This is how a card or record gets
  one computed value (a total outflow) next to plain fields.

The picker stays open with check marks (multi-select) when opened from the Fields line, and closes on pick
from the list's "+". Both need two additive props on compact-mantine's `DataFieldPicker`: `multiple` and the
current search text passed to `onAction`. compact-mantine is locked to Figma, so these need the owner's
`Figma-Approved` trailer; without them, Add all shown and multi-select fall back to one pick per open.

## 6. The Field pop-over

Opened from a field line's "..." (level 1, beside the panel; from there pickers are level 2). Six rows.

```
+--------------------------------------------------------+
| logFC_tumor                                   [...] [x] |
| Field                                                   |
| [ logFC_tumor                                       v ] |
| Label                                                   |
| [ logFC tumor                                         ] |
| Format                                                  |
| [ -2.31                                             v ] |
| Line                                                    |
| [ New line ] [ Same line ]                              |
| Color                                                   |
| [ # 3B82F6                                    ] [link]  |
| If missing                                              |
| [ -                                                 v ] |
+--------------------------------------------------------+
```

| Line       | Component                  | Notes                                                                                        |
| ---------- | -------------------------- | -------------------------------------------------------------------------------------------- |
| Field      | `DataFieldPicker`          | change the entry's field; for a pattern, a text input of the pattern                         |
| Label      | `ComboInput` text          | shows the plain name; options None, Plain name; typed text renames. Card default None        |
| Format     | `ComboInput` with presets  | as the line under the row                                                                    |
| Line 4     | per thing                  | Card **Line** New line / Same line; Record **Align** Left / Right; Pie and chart **Opacity** |
| Color      | `CompactColorInput` + link | the link opens the existing link dialog: color by this value (threshold or gradient)         |
| If missing | `ComboInput`               | Default (the Missing group's), Dash, Drop line, Gray, Gap, Zero, typed text                  |

Its "..." menu: **Text** (Bold and Italic with their own links for weight by value, Size, Wrap / Truncate,
Max characters) and **Show when** (Always / When present / When `[field] [op] [value]`, a three-part line).

### 6.1 Format presets

The format is a short code in the spreadsheet style that graphty-element parses; presets are listed as the
sample formatted, never as codes, so Elena never sees syntax. The list adapts to the field's type:

| Type   | Presets (rendered for the sample)                                                                                                                                                              |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| number | Auto `4.12`, Fixed 2 `4.12`, Whole `4`, Percent `82%`, Compact `48.2K`, Scientific `3.2e-8`, Signed `+4.12`, Currency `$4.12`, Rank `#4`, Ordinal `4th`, In parentheses `(4)`, With unit `4 d` |
| date   | Date `Mar 4, 2026`, Short `3/4`, Month `Mar 2026`, Relative `7 weeks ago`                                                                                                                      |
| yes/no | Yes / No, Check mark                                                                                                                                                                           |
| text   | As is, Upper case, Shortened URI (`schema:Person`)                                                                                                                                             |

Typing is the advanced path: `0.00`, `+0.00`, `0%`, `0.0e0`, `#,##0`, `$#,##0.00`, `0 "d"`, `"("0")"`, `rel`.
Currency and unit pick their symbol from the app's locale unless typed. Missing values never pass through the
format: they get the If missing fallback.

## 7. Scale, colors, missing data, legend

- **Shared scale across nodes (default for charts and gradients).** graphty-element computes the extent over
  every node the layer covers and keeps it current as data changes. Per node and Set are the other choices. When
  any value is negative, Center defaults to 0 and the baseline to zero, so fold changes draw from zero and a
  gradient is diverging.
- **Pie shares** are each value over the node's own total; raw counts work. As given keeps fractions of a turn.
- **Colors** come from one palette (12 or more colors, then reused with Other merging past Top), assigned by
  entry order for fields and by global frequency for category groups, so a value has the same color on every
  node. Per-entry swatch on the line; per-category override in Colors > Value colors.
- **Missing** is never zero unless chosen: gray stub (pie, chart), gap (line), a dash (card, record). Zero and
  missing are separate choices (Missing group: Zero as Value or As missing).
- **Legend**: graphty-element returns legend facts (each entry or category with its color, the scale's
  endpoints); the app draws them in the graph's existing key card, so the legend exports with the figure.

## 8. Undo

Every control writes the data spec once, through `session.styles`, so the app's undo (Ctrl+Z, and the undo
button on touch) reverts one step per edit: picking six fields at once is one step; switching the source tab is
one step and undo brings the old source back with its entries. Nothing is written on hover or while scrubbing a
number until it settles (design.md 2.2).

## 9. Defaults: the simplest path

| Thing  | Clicks | What the reader does                        | What draws                                                  |
| ------ | ------ | ------------------------------------------- | ----------------------------------------------------------- |
| Card   | 2      | click the Card's main control, pick a field | that field on one line, Auto format, dash if missing        |
| Pie    | 3      | "+" Pie, main control, pick fields (multi)  | shares of each node's total, palette colors, legend on      |
| Chart  | 3      | "+" Bar, main control, pick fields          | bars on a shared scale, zero baseline if signed, gray stubs |
| Record | 3      | "+" Record, main control, Add all shown     | label left, value right, 12 rows then "+N more", header off |

## 10. Persona walks

### 10.1 Explorer Elena: "TP53 (34)" card (explorer-elena.yaml)

1. Text section: the existing Card row shows `[<> Card] [name]`. She clicks the main control: the Data
   pop-over opens on Fields, with the Fields picker open.
2. She types "deg", clicks `degree`. The field list now shows `display_name` "TP53" and `degree` "34" on two
   lines, and every card on the graph shows two lines.
3. She clicks the `degree` line's format field and picks **In parentheses (34)**.
4. In the same Data pop-over, Join is New line; she clicks **Same line**. Cards read "TP53 (34)".

Four clicks and one typed search, no template syntax. If she wanted `{display_name} ({degree})` she could see it
on the Template tab.

### 10.2 Genomics postdoc: expression bars by condition (genomics-cytoscape-user.yaml, W20)

1. Fill "+" > Bar. Click the Bar's main control: Data pop-over, Fields tab, picker open.
2. Type `expr_`; choose **Add all shown**: one pattern entry `expr_*` (six columns), drawn as six bars on a
   shared scale across all genes in the layer.
3. Series: **By name start** groups `expr_ctrl_*` and `expr_trt_*`; the row's "..." Kind is switched to Box if
   she wants the distribution (graphty-element computes the five statistics per group).
4. Sample: she picks **A node with a missing value**; the gene shows a gray stub for the missing sample, not a
   zero bar.
5. "..." > Scale: Clip 2% so one outlier does not flatten the rest. "..." > Legend: on by default; the key card
   shows "ctrl", "trt" and 0 to 14.2.
6. For the down-regulated list (W20 "Rebuilding the same style"): "..." > **Copy data**, open the other layer's
   Bar, its main control, "..." > **Paste data**.

### 10.3 Fraud analyst: transaction mix per account (fraud-analyst.yaml, W06)

1. Fill "+" > Pie. Main control: Data pop-over. Tab **Edges**.
2. Direction **Out**; Measure **Sum** of `amount`; Group by `channel`. Each account shows its outgoing money
   by channel (card, ACH, wire), slices as shares of its own total, palette colors the same on every account.
3. Top 3; the rest becomes "Other" in gray.
4. On the Card: main control, picker "+" `risk_score` (format line: **Fixed 2**; its Color line's link: color by
   value, threshold 0.8 red), then "+" **Calculate...** to define "Out last 30 days" (Sum of `amount`, Out, edge
   `timestamp` window 30 days), formatted **Currency**.
5. Wrong turn: she picks `alert_status` for the pie by mistake: the picker shows it as "text" and does not let
   her, so no pie silently disappears.

## 11. Requirement map

| #   | Requirement                              | Where                                                                                                     |
| --- | ---------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| 1   | bind all four without JSON               | one Data pop-over from each row's main control; the record's raw JSON stays on its "..."                  |
| 2   | several columns, pattern, reorder        | multi-select picker; Add all shown (pattern); drag handle, Alt+Up/Down, Order                             |
| 3   | list column                              | a list field as the only entry spreads its items                                                          |
| 4   | computed sources                         | Edges, Neighbors, Members tabs; Per for time; Calculate... for single values                              |
| 5   | algorithm results in the picker          | "Algorithm results" group, plain names, description tooltip                                               |
| 6   | only suitable fields; why blank          | unpickable rows with reasons; Sample's "A node that draws nothing"; element problems                      |
| 7   | pie shares from raw values               | Shares: Of total (default)                                                                                |
| 8   | chart scale                              | Scale line; Scale group (min, max, center, clip, normalize, baseline)                                     |
| 9   | colors                                   | swatch per line; Colors group: palette, value colors, gradient                                            |
| 10  | sort, top N, Other                       | Order line; Top line; Other group (under %)                                                               |
| 11  | missing vs zero                          | Missing group; If missing per field                                                                       |
| 12  | labels default to plain name             | Label line, rename                                                                                        |
| 13  | legend                                   | Legend group; key card from element facts                                                                 |
| 14  | card from several fields, template later | field list plus Join and Line; Template tab                                                               |
| 15  | per-value format                         | format line with presets and codes                                                                        |
| 16  | fallback per field                       | If missing                                                                                                |
| 17  | conditional emphasis and visibility      | Color and Bold links (by value); Show when; whole visual by the layer's selection                         |
| 18  | record builder                           | Add all shown / All fields / Text rows; Rows cap; Record group; Series for the grid                       |
| 19  | Elena 1-2 steps, Emma full control       | section 9; typed format codes, template, keyboard (below)                                                 |
| 20  | reuse                                    | Copy data / Paste data; duplicating a layer keeps the spec                                                |
| 21  | input rules                              | every pop-over at most 6 rows; one tab strip; any-of in "..."; depth at most 3; touch shows hover buttons |
| 22  | no data logic in the app                 | every value is the data spec; element computes and formats                                                |

**Keyboard (Emma).** Tab moves through lines; Enter on a field line opens its Field pop-over; Alt+Up/Down
reorders; "=" in any field opens its picker; `[` and `]` step the sample node; Ctrl+1 to Ctrl+5 pick a source
tab; typed format codes and the template.

**Whole-visual visibility** (show the card only on the top 10 by a score) uses the layer's existing node
selection, not a new control: a layer that covers the top 10 holds the card.

## 12. graphty-element API needed (all additive)

```ts
// @graphty/graphty-element/schema
type DataSource = "fixed" | "fields" | "edges" | "neighbors" | "members";
type Aggregate = "count" | "sum" | "mean" | "min" | "max" | "mode" | "top3";

interface DataEntry {
    kind: "field" | "pattern" | "all" | "text";
    path?: string; // field
    pattern?: string; // "expr_*"
    except?: string[]; // kind "all"
    text?: string; // kind "text"
    label?: string | null; // undefined = plain name, null = none
    format?: string; // spreadsheet-style code
    color?: string;
    missing?: "default" | "dash" | "drop" | "gray" | "gap" | "zero" | { text: string };
    line?: "new" | "same"; // card
    align?: "left" | "right"; // record
    show?: { path: string; op: "present" | "<" | "<=" | "=" | ">=" | ">" | "!="; value?: unknown };
    bold?: boolean;
    italic?: boolean;
}

interface DataSpec {
    source: DataSource;
    entries?: DataEntry[];
    walk?: {
        // edges, neighbors, members
        direction?: "in" | "out" | "both";
        hops?: 1 | 2 | 3;
        membersOf?: "collapsed" | { path: string };
        measure: { aggregate: Aggregate; path?: string };
        groupBy?: { path: string; on: "edge" | "far" | "node"; per?: "day" | "week" | "month" | "year" };
        window?: { periods: number };
        emptyPeriods?: "zero" | "gap";
    };
    series?: "one" | "name-end" | "name-start";
    shares?: "total" | "given";
    order?: "listed" | "value" | "name";
    top?: number;
    under?: number;
    otherLabel?: string;
    otherColor?: string;
    scale?: {
        mode: "shared" | "node" | "set";
        min?: number;
        max?: number;
        center?: number;
        clip?: number;
        normalize?: "raw" | "row-share" | "percentile" | "rank";
        baseline?: "zero" | "min";
    };
    missing?: "gap" | "gray" | "zero";
    zero?: "value" | "missing";
    fallback?: string;
    colors?: { palette?: string; values?: Record<string, string>; ramp?: string };
    valueLabels?: { show: "none" | "value" | "share" | "name"; format?: string; place?: "inside" | "outside" };
    record?: { header?: boolean; dividers?: "none" | "lines" | "zebra"; rows?: number };
    legend?: { show: boolean; title?: string };
}
```

- **Channels** `node.pieData`, `node.chartData`, `node.labelData` (card) and `node.recordData`, each a
  `DataSpec`. When set, it supplies what `node.pieSizes` / `pieColors`, `node.chartValues` / `chartColors` /
  `chartMin` / `chartMax`, the label template and `node.labelTable` would; an explicit item channel still wins,
  as item overrides do today. This covers the gap list items 1 to 6, 8 to 10, 12 to 14.
- **`session.data.format(value, code, locale?)`** and **`session.data.formatPresets(type)`** returning
  `{ id, code }[]` (gap 11): one formatter for canvas text and the app's format lines, so they never disagree.
  The app's fixed `{ maximumSignificantDigits: 3 }` goes.
- **`session.styles.dataSample(layerId, channel, nodeId)`** returning `{ entries: { key, label, value, text,
missing }[], problems: { code, params }[] }`, and **`session.styles.dataSampleNodes(layerId, channel, kind)`**
  for "draws nothing" and "missing value". Problem codes: `E_FIELD_NOT_NUMERIC`, `E_NO_FIELD_MATCHES`,
  `E_ALL_MISSING`, `E_LIST_NOT_NUMERIC`, `E_SCALE_EMPTY`.
- **`session.styles.dataLegend(layerId, channel)`** returning `{ items: { key, label, color }[], scale?: { min,
max, center } }` (gap 14).
- **`session.data.parseTemplate(text)` / `compileTemplate(entries)`** between the Template tab and entries.
- **Field listing** (`readableValues()` or its successor) gains a numeric-list kind and per-field facts the
  picker shows (type, extent or count, algorithm description); calculated values (`session.data.derive`) gain
  the walk measures and arithmetic (gap 7).

graphty-element computes and resolves everything above; the app writes the spec and renders the facts.

## 13. Known weak points (for the adversarial review)

1. **"Say why it draws nothing" against "the panel holds controls only".** The design answers with unpickable
   picker rows and the Sample picker's "A node that draws nothing", and leaves the element's problem codes to
   wherever the app already shows style problems. If the owner wants the reason in the panel, it breaks his
   no-sentences rule; this needs his call.
2. **compact-mantine change.** Multi-select and Add all shown need two props on the Figma-locked
   `DataFieldPicker`. Without them the simple pie and chart paths cost one picker open per field.
3. **Edges tab is at six rows exactly.** Time settings and Top had to move to "..." groups; any further edge
   option must go there too.
4. **Format codes are syntax.** Presets cover the simple path; Emma types codes. A reader who sees a typed code
   in someone else's layer sees the rendered sample, not the code, which hides what was typed until the field
   is focused.
5. **Dynamic groups have one shared line.** "Each channel" cannot rename a single category's label from the
   field list; renaming goes through Colors > Value colors, which only holds colors today and would need a
   label column.
6. **Record grid** (one column per condition) rides on Series; a grid whose columns do not share a name
   pattern needs the record's raw table JSON, which stays on the Record's "...".
