# Style panel v2: design

The Style panel is the right-hand panel of the graphty app that edits one style layer (Everything, Hovered,
Selected, Hubs, or any layer a reader adds). This is its next version, built in the graphty app behind a feature
flag (section 10). It replaces the panel body only; the layer tree, selection workspace, layer menu and every
value picker stay.

Rules that hold throughout, from the owner:

- The panel holds controls only: no pills, chips, badges, captions, sentences, warnings, counts or "from X"
  markers, in the panel, its popovers or its lists (issue #8739). Tooltips carry names only.
- It marks only what the layer sets (its minus). An unset control shows the value graphty-element would draw
  there (Input rules, 2026-11-23), never an empty field. It never says where a value comes from or how layers stack.
- No special layers. Everything, Hovered, Selected and Pinned open this same panel with the same controls.
- Graph-wide settings are **Graph** ("Graph settings"), never "Scene" or "World", in every name and option.
- Every input is a compact-mantine component (Input rules: "The style panel may only use components from
  compact-mantine"). compact-mantine is locked to Figma and changes only with the owner's approval; the app
  supplies the words, the glyphs (shape, arrow and pattern) and the values, never an input of its own. Where
  compact-mantine has no component for an input, the gap goes to the owner; the app does not build one. An icon
  is reused only for the same meaning.
- Every style offered was asked for by the owner, was already a graphty-element style, or is written by
  graph-io's style imports; nothing else is added. A custom shader is treated exactly like a built-in one.
- Section names, membership and order follow the style grouping study
  (`tmp/style-panel-design/v6/ia-design.md`, section 2): the parts of the mark first, then how it shows,
  each ordered by use.

## 1. The owner's points, answered

1. **Massive lists**: a popover opens on its main settings; other groups are added with its "+" (2.6). Value
   lists show one section at a time (8).
2. **Switch to** keeps the row and shared settings; it is a menu on the row, and every member or kind lists
   every other (5).
3. **Calmer**: no tabs or eyes; a separator between the two groups of sections, as Figma draws one between its
   groups; a section with rows collapses from its caret; by-data on every popover line (2.6); counted in 3.
   Swipe to delete is rejected: no mouse affordance, it collides with number scrubbing, and Figma uses "-".
4. **"+" on each section header**, above what it adds; only the "+" is a button. **Every section or only used
   ones**: every section is always shown (11). **A control rubric**, icons required wherever an option can be
   pictured (6).
5. **Hovering a row does nothing on the graph**: the owner never asked for a highlight on hover.
6. **Numbers are Figma's number input**: a letter to scrub, arrow keys to step, typed values (2.2).

## 2. Panel anatomy

### 2.1 Header (unchanged)

The layer name and menu, "Select nodes..." / "Select edges..." (no Style nodes / Style edges checkbox; a layer with no selection holds all of them and the line says All), the node / edge tabs, the Find a setting box
(key "/") and saving and loading styles stay as today. Find gains aliases in
`parts/aliases.ts` (arrow -> Arrow, name -> Label, hide -> Visibility, highlight -> Border (Ring)).

### 2.2 Grids and widths

| Line    | Grid                                                          | Control width, panel 240 (`PANEL_MIN`) / popover 264 (`SettingsPopout`) |
| ------- | ------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Named   | `.ws-field`: 16 gutter, 80 name, control, 24, 24              | panel 96, popover 120                                                   |
| Unnamed | `.ws-field:not([data-named])`: control spans name and control | panel 176, popover 200                                                  |

The two trailing slots are the same on every line, panel and popover alike: slot one is the
line's settings ("...") on a thing row whose pop-over holds more settings, else its by-data link (a thing row with
no "..." and every popover line), and the by-data link on a line under a row (2.5); slot two is "-", the right-most icon (Input rules, 2026-11-23, which replace E550's "..." at the far
right).

**Number fields.** Every number field on the Node, Edge and Graph tabs is Figma's scrubbable number input
(`ComboInput numeric`, design/ui/figma "Scrubbable number input"): its slot at the left holds a letter -- a
pair's letter (X, Y, W, H) or the line's initial -- never an icon (E674), and dragging the letter scrubs the
value. Arrow keys step 1 and Shift steps 10; a typed value applies on Enter, Tab or blur. There are no stepper
buttons, because Figma's number input has none. Clearing a field (empty, Enter) unsets its channel.

A **pair** (X | Y, near | far) is two number fields in the two 72 px columns of the 152 px control area, 8 px
apart, on every surface (layout rule 3); W and H are two lines (layout rule 8). "-" unsets both. A name over 80 px truncates with
an ellipsis; its tooltip is the full name.

### 2.3 Section

Every section is a `PlusList` at section level: a `ControlSection` whose only button is the "+" in its header's
last slot. The title never adds and never toggles. A section with rows collapses from its caret alone (a reader
preference, not saved in the layer). Every section is always shown, an empty one as its header and "+"; no
section is hidden in either view. The "+" opens `AddButton`, whose `groups` prop draws `Menu.Divider` between
tiers (everyday, sometimes, rare). A one-only thing leaves the menu once set; a disabled item shows its name
only. No menu holds more than 12 items.

The sections sit in two groups with a separator between them: the parts of the mark first, then how it shows.

Node tab order: **Fill, Text, Shape, Border** -- separator -- **Visibility, Effects.**

Edge tab order: **Line, Arrows, Route, Text** -- separator -- **Visibility, Effects.**

A shader is never a section of its own on either tab: shaders are Effects' Shader item (E668), and a shader that
draws instead of the node is a Shape kind (E378).

**Kind groups.** Several kinds of one style are one "+" item whose row carries its kind in the name column:
node Label (Text, Card, Dark, Pill, Callout, Tooltip or Glyph), edge Label (Text, Card, Dark, Pill, Callout or
Tooltip), node Plate (Behind or Over), edge Arrow (Target, Source, Middle to target, Middle to source), edge End
caption (Target or Source) and edge Outline (Under line or Over line). External label is a kind group too, whose
kinds are the label looks. A kind group that holds one row per kind (Plate, Arrow, End caption, Outline)
is one "+" item that adds the first free kind in that order, so a second "+" Arrow gives a Source arrow beside
the Target one. Label is "many": its one "+" item adds a further Label row each time, and its
preset is picked in its pop-over (below). Glyph is never a "+" item: it is reached only from a Label row's Switch
to (E275, E276). A row's kind is changed from its Switch to (5).

**A label's look is a preset** (owner, 2026-11-24: "card, dark, pill, and callout are just presets. add a presets
dropdown to the first level popout for labels"; this replaces E196's looks as "+" items). The Text section's "+"
offers no preset. The label's first pop-over has a Preset drop-down under its Text / Glyph tabs: Default, Card,
Dark, Pill, Callout (graphty-element's `look`: `default`, `card`, `dark`, `pill`, `callout`) and Tooltip. Picking a
look writes `look` and nothing else, one undo step; the reader's own edits stay. **Tooltip is a preset too**
(owner, 2026-11-28: "tooltip is a preset, not a separate option to add"): picking it moves the label's words, style,
color and size to graphty-element's hover-only tooltip (`node.tooltip`, `node.tooltipStyle`; the edge's), drawn in
the tooltip's own look, in one undo step; picking any other preset moves them back. A project's tooltip shows as a
Label row whose Preset reads Tooltip, beside its label's row when it has both. A further label, an External label
and an End caption have the Preset line without Tooltip (graphty-element draws one tooltip per node or edge). Glyph draws a character instead of text and has no preset line. The row is still named by its preset
("Card"). Not built yet from tmp/formatted-string/final-design.md section 1: the Clear edits button and moving
loose fields into an "Other settings" group.

### 2.4 Thing row

```
| Border    [o 1F2937   100%]  -  ... |   paint row: name, color main control
| Width     [W 0.6 ]           -      |   common line (2.5)
| <> Solid  [o 6366F1   100%]  -  ... |   row with kinds (Fill): Switch to, the kind
```

Row: `[<> name] [main] [...] [-]` (Input rules, "Slot order").

- **Name**: every row has a name column (ia-design section 2, rule 4). It holds the thing's name
  (Border, Route, Visible, Size), or, for a thing with kinds (Fill, Line, Shape and the other kind groups), its
  current kind (Solid, Gradient, Basic shape ...). One exception: a Label row (node or edge Label) shows its
  text, since one node can hold several labels; an empty one reads "Label" and a Glyph one "Glyph" (7.4).
  A row with members or kinds starts its name column with the Switch to glyph (`MemberMenu`), which opens the
  menu of members (5).
- **Main control** (section 7): a paint-like thing (border, plate, outline, effects) leads with its color;
  a geometric thing with its defining value (size, shape, arrow, route). A family row shows the current
  member's value.
- **Remove** ("-"): removes the thing and every setting it has on this layer.
- **Settings** (`GLYPHS.more`, "...", drawn `...` in wireframes, never the sliders glyph): opens the settings
  popover; it is the last control in the row. It takes today's set state (accent) when the popover holds a set
  line. Clicking the row's name opens nothing; settings open from "..." (E176: "I would have thought that would
  have been "..."").
- **Off**: a thing switched off on this layer (2.6) draws its main control as a read-only field reading "Off",
  which opens the popover. Nothing is dimmed for it.
- **Bound**: a main value bound to data draws on the row as the field with the column name as its value, with no
  glyph of its own; no pill, no summary line. Its link, drawn in the brand ink and shown at rest (layout rule 9),
  lives on Main's first line in the popover (2.6); it opens the link dialog, whose unlink icon returns the value to
  fixed, because the row's trailing slot already holds
  "..."; a line under a row has its second trailing slot free, so it carries them on the line (2.5). Pressing "="
  in a field opens the value picker (a key, not a button).
- **Hover**: hovering a row does nothing on the graph (E181), and there is no setting for it.

### 2.5 Lines under a row

Under a row show only the lines the layer sets for that thing, in popover order, each named, each with its
"-". An advanced setting is never drawn under its row, set or not: a model's Fallback shape stays in the model's
pop-over (owner, 2026-11-27). A line appears when its value is set (in the popover, or by "+" writing a required partner, 5.1) and goes
when it is unset; there are no empty lines waiting to be written. Every line is the one common pattern: name,
value control, "-" (E674). A line under a row carries its by-data link in its second trailing slot, as every line in
the popover does (2.6, E679), and binds from it or by "=" in its field (2.4). A line that holds no value of its own
(a Unit line, which only picks the unit a number is in) draws no link. Nothing above a line moves when one is
written.

### 2.6 Settings popover

`SettingsPopout` (264 px) beside the panel at the row's height; closes on outside click and Escape. Views opened
from it open beside it, never in its place (Input rules, "Nesting"); pickers are plain `Popout`s (SettingsPopout
refuses nesting).

- **Header**: the thing's name, and the "..." (compact-mantine `Popout.Panel` `more`) before the close button when
  the thing has groups of settings (Input rules, '"..." menu and group pop-overs'). There is no "+" in the
  popover except on a list.
- **Tabs**: a family's members or a kind group's kinds whose settings differ are the popover's first row, a tab
  strip (Input rules, "Tabs"). The Shape has none: its row's drop-down chooses a basic shape, a model or a shader
  (Input rules, "One path to any control").
- **First lines**: there is no separate By data line. Every line, the main value's included, carries its own
  by-data link in its trailing slot; a line that holds no value of its own (a Unit line) draws none. A line of two
  values (a pair) has one link whose list opens with a "Which value" choice (E680). For a switchable thing, a **Show** line (R7 checkbox, the one control for
  every Show line, label Show included, 7.3) writes its dedicated off field (10.2). Kind groups have no Off
  member, so a switchable kind group (Label, Tooltip, External label, End caption, Plate) has its Show line. Only
  a family whose element member list holds an off value (Shape: none, 5) shows it as an **Off** member and has no
  Show line, so every thing has exactly one control for being off. Then
  **Combine** (R8 icon segments Set / Add / Subtract / Multiply / Divide, `COMBINE_WORDS` in `words.ts`) on
  number lines only.
- **Main lines**: always shown, under no legend. Its first line is the row's main value
  (Color, Visible, Shading ...), then the row's common lines (Width, Strength, Size, Color ...), then the
  thing's own Main lines. The main value binds from its line's by-data link (`GLYPHS.link`) like any other line;
  bound, the line shows the column name and keeps the link in that slot, drawn in the brand ink and shown at rest
  (layout rule 9); the link dialog's unlink icon returns it to its fixed value.
- **Groups**: each its own pop-over beside the popover, opened from the "..." menu (at most 6 rows, a "-" in its
  header that unsets every line in it). A look's line (a Text shadow color) switches its look on when set
  (graphty-element's `needs`).
- **Lines**: unset, the control shows the value graphty-element would draw (Input rules, "Every input has a
  value"), with no "-"; writing a value sets it and shows "-". A set boolean unchecked writes
  `false`; "-" unsets it. A location line draws only its segments until written (R2).
- **Only when there is more**: a row has a "..." only when its pop-over holds a setting the panel does not already
  show: a line not drawn on the row or under it, a group, a tab strip, a Switch to, a list or a Combine line (owner,
  2026-11-27: "a style setting should only have an advanced button if it has more settings to show"). A row whose
  pop-over would only repeat its panel lines (Visibility, Wireframe, a row whose every line is set) has none: its
  by-data link sits in that slot on the row itself, drawn `[<> name] [main] [link] [-]`, and a row whose main value
  cannot be bound (a Finish's Shading) leaves the slot empty (as Figma does), drawn `[<> name] [main] [-]`. An open
  pop-over stays until it is closed, so writing its last unset line never takes it away.
- **Depth**: panel, the settings popover, a group pop-over beside it, and a dedicated component (a picker,
  the link dialog) beside either; never in place, never a fourth (Input rules, "Nesting"). The popover opens scrolled to its first set line; height follows content, capped at the viewport.

## 3. Marks, counted

Every hit target counts. Budgets: an empty layer at most 8; the default Everything node tab at most 26.
"-" stays visible on every set line, never on hover only, since every set value needs a visible way to unset it.

| Layer                                | Shown                      | Marks                                                                                    |
| ------------------------------------ | -------------------------- | ---------------------------------------------------------------------------------------- |
| Empty layer                          | 6 empty section headers    | 6 "+"                                                                                    |
| Everything, node tab                 | Fill; Size, Shape          | 6 "+", 2 section carets, 3 rows x 3 (main, "-", "..."), 2 Switch to glyphs, 1 swatch: 20 |
| "color by community, size by degree" | Fill (bound); Size (bound) | 6 "+", 2 section carets, 2 rows x 3, 1 Switch to glyph, 2 links: 17                      |

## 4. Sections and things

**Fit to label** (`node.labelFit*`) is a sub-group of Size's settings, since it sizes the shape and overrules
Size (`x-size-labelfit`). Its two picture lines (`labelFitImage`, `labelFitImagePadding`) are Size's group "Fit
image", so Fit to label stays within six lines with its padding's sides apart. In the "+" lists below, `|` is a divider between tiers. Every item of a "+" menu draws an icon of the thing it adds before its name, as Figma's menus do (owner,
2026-10-12); the icons are `THING_GLYPHS` in `graphty/src/workspace/glyphs.ts`.

### 4.1 Node tab

| Section    | "+" menu (dividers between tiers)               | Cardinality             |
| ---------- | ----------------------------------------------- | ----------------------- |
| Fill       | Fill \| Image \| Stripes, Pie, Chart, Finish    | one each                |
| Text       | Label \| Record, External label                 | labels many; others one |
| Shape      | Size, Shape                                     | one each                |
| Border     | Border (kinds Border and Ring)                  | one row per kind        |
| Visibility | Visible                                         | one                     |
| Effects    | Shader, Glow \| Drop shadow, Raised edge, Plate | Shader many; others one |

- **Fill** (kinds Solid and Gradient). The color box's "%" writes `node.opacity`.
- **Image** absorbs the old Fill kind Picture as its **Wrap around shape** setting: off (the default) places the
  picture on the node (`node.image`), on wraps it over the 3D surface (`node.texture`). A Solid color it hides
  dims (`x-picture-hides-fill`).
- **Stripes, Pie, Chart** as today. **Finish** (3D only, hidden in 2D): a Shading row, Smooth (the default), Flat
  or Unlit.
- **Label** (many; presets Default, Card, Dark, Pill, Callout and Tooltip, and the Glyph kind, 2.3). "+" adds a
  **Label** of typed words, opening on its words' field, focused (layout rule 9, owner 2026-12-03: making a value
  calculated is its link, never a menu item). The words' link lists the data and calculated values and Formatted
  string, which writes an empty formatted string and opens its pop-out; linked, the line names its source and its
  link, drawn in the brand ink, holds Unlink, which returns it to typed words. The first adds the main label, each
  later one a further label. Glyph is a kind of Label, never a separate style and never
  a "+" item: a Label row's Switch to reaches it (E275, E276). **Record** (a table of fields inside the node) and
  **External label** as today.
- **Size**: the shape's size, its own row, so "size by degree" needs no Shape row (E189).
- **Shape** (kinds Basic shape, Model, and every shader that declares place "replace", built-in or custom, with
  "New shader..." in the same list). The row's drop-down picks the shape, a model or a shader in every state, the one
  path to them (owner, 2026-11-24). A Basic shape row has no settings pop-over (owner, 2026-11-23); Rotation, Corners
  and Custom shape values a layer
  already sets (an imported file's) are drawn under the row with their minus, and are not offered to add. A
  Model or a replace shader keeps its pop-over. Mesh detail is not offered: the Graph
  settings hold the drawing's detail (owner, 2026-11-23). Wireframe is an Effects option and writes the low
  detail it needs. The
  Shape section holds no draw-order or group lines (E420, E422).
- **Border** (kinds Border and Ring; owner, 2026-12-05: "ring is a kind of border"): one item, a row per kind in
  use. Border is the stroke on the node's own edge (`node.border*`: color, width, unit, opacity, style, position,
  wave); Ring stands off the node by its **Gap** (`node.outerBorder*`: width, opacity, style, Gap, count). The kind
  is picked from the Kind tabs in the row's settings or its Switch to, which carries the color, width, opacity and
  style; a second "+" Border adds the kind no row draws. Choice: kinds of one Border item rather than one stroke
  with a Gap line, because a layer can set both at once (a file's border under the Selected ring) and kinds keep
  both reachable with graphty-element's channels as they are. This supersedes E676, which kept Ring as its own
  Effects item; the Hovered, Selected, Pinned and Peeked starting rows show their ring as a Border row of kind Ring.
- **Visibility**: Visible, Shown or Hidden.
- The old wide translucent ring is a Border of kind Ring with a width and an opacity.
- **A shader the layers beneath draw**, picked from a higher layer's Shader gallery, is not drawn a second time: the
  row it gets there adjusts it, each parameter changed written alone (`node.shaders.<shader>.<param>: { value }`, as a
  slice of a list beneath is), and its "-" takes those parameters off (owner's defect list, 2026-11-18, item 5).
- **Shader** is ONE gallery for the node from `catalog.shaders`, the shaders that declare place "paint" or
  "around", built-in and custom alike, "New shader..." first; the list is not split by place. A replace shader
  is a Shape kind instead, so no shader shows in two lists. A place is chosen only in the code dialog, when a
  shader is created (E368); choosing or using a shader never asks for a place.
- **Glow**: a soft light fading out from the node (color, strength).
- **Drop shadow** as today. **Raised edge** (2D only, hidden in 3D, E441): a bevel. **Plate** (2D only, hidden in
  3D, E669; kinds Behind and Over): a filled plate behind the node (`node.underlay*`) or a translucent one over it
  (`node.overlay*`).
- No table lists a built-in shader by name. Membership in any list is decided by a shader's declared place,
  never by its id.

#### Which things are shapes, which are 2D or 3D only, and where the Fill color goes

The owner asked (2026-11-14): are Pie and Chart shapes, are some styles 2D only, and do all shapes take a color
(textured models, pie, chart)? The answers, in one place:

- **Shapes** are only the Shape row's kinds: a Basic shape, a Model, or a shader that declares place "replace".
  Image, Stripes, Pie and Chart are **Fill** things drawn on the node's face, never shapes. A chart the panel adds
  writes `node.chartPlace` "replace", so the node is drawn as the chart's box instead of its shape (graphty-element's
  own default stays "over").
- **2D only** (hidden in 3D): Raised edge, Plate (both kinds), and the edge Outline kind Over line. **3D only**
  (hidden in 2D): Finish, an edge route's lift and the Graph settings' Light. Options a view cannot draw are hidden in that view,
  never dimmed (owner, 2026-11-27).
- **Where the Fill color (`node.color`) goes, by what the node draws:**

| What the node draws                  | The Fill color                                                                                                                                                                                                                                                                 |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Basic shape                          | Paints the shape.                                                                                                                                                                                                                                                              |
| Replace shader                       | Whatever the shader does with its color input; the shader's own parameters are its pop-over's.                                                                                                                                                                                 |
| Model without pictures               | Ignored unless the model's Tint (`node.modelTint`) says otherwise: true multiplies the model's base color by it, "untextured" paints the parts with no picture, "replace" paints every part. A part the file leaves at the default white material takes it whatever Tint says. |
| Model with pictures (textures)       | The same Tint setting: with Tint off the pictures are the color and graphty-element reports `W_MODEL_COLOR_IGNORED` when a color is set and not drawn; "untextured" leaves the pictured parts alone; "replace" paints over them.                                               |
| Wrap-around picture (`node.texture`) | Multiplies the picture only with Tint on.                                                                                                                                                                                                                                      |
| Image (`node.image`)                 | Paints the shape under the picture; a picture that covers the face hides it (`x-picture-hides-fill` dims the Solid row).                                                                                                                                                       |
| Stripes, Pie                         | Paints the shape; the bands or slices are drawn over it in their own color list (`node.stripeColors`, `node.pieColors`), so the Fill shows only where they leave the face bare (a pie's hole, a stripe frame).                                                                 |
| Chart                                | Not drawn: the chart replaces the shape and draws in its own colors (`node.chartColors`, one per item, and `node.chartBackgroundColor` for its box).                                                                                                                           |

- **Multiples are named by what tells them apart**: Label rows by their text (7.4), shader uses by preset,
  kind rows by their kind.

### 4.2 Edge tab

| Section    | "+" menu                                     | Cardinality                           |
| ---------- | -------------------------------------------- | ------------------------------------- |
| Line       | Line, Pattern \| Outline                     | one each                              |
| Arrows     | Arrow                                        | one per kind (four)                   |
| Route      | Route \| Force curves                        | one each                              |
| Text       | Label \| End caption, Record, External label | labels many; End caption one per kind |
| Visibility | Visible                                      | one                                   |
| Effects    | Shader, Animation                            | Shader many; Animation one            |

- **Line** (kinds Solid and Gradient). Width is its line; the color box's "%" writes `edge.opacity`.
  **Pattern** (dashed, dotted, wavy and the rest) is its own item, so "dashed" is in "+".
- **Outline** (kinds Under line and Over line): every band drawn along the line is this one item. Under line is
  an opaque casing beside the line (`edge.outline*`); graphty-element folds its two other casing families,
  `edge.band*` and `edge.underlay*`, into it (10.2, fix 1). Over line (`edge.overlay*`, 2D only, hidden in 3D) is
  a translucent wash over the line.
- **Arrows** holds one item, **Arrow**, one row per arrow; kinds Target, Source, Middle to target and Middle
  to source. The section is called Arrows.
- **Route**: one value list of every route graphty-element draws -- Straight, Curve, Bundling (edges gathered
  into shared paths, force-directed edge bundling) and the rest -- with Curve as its line; ports and node gaps
  are its Attach sub-group, and lift its 3D sub-group. **Force curves** (the force-bowed curve, edges bent by a
  physics simulation) is a separate item.
- **Label** (many; added as typed words, its link making it calculated, its presets with Tooltip, as on the node
  tab); **End caption** (kinds Target and Source); **Record** (the label table, `edge.labelTable`); **External
  label**.
- **Visibility**: Visible, Shown or Hidden.
- **Shader** is ONE gallery for the edge, the shaders that declare place "paint" or "along", built-in and custom
  alike, "New shader..." first; the list is not split by place. **Animation**: a texture running along a solid
  line.

### 4.3 Graph settings

Opened from the tree footer button "Graph settings"; v2 switches in both `case "graph"` branches of
`inspector/Inspector.tsx` (`headerOf` and `bodyOf`). Every change below is in v2's branch only.

| Thing (the style model's Graph things) | Home and change                                                                                                                                                                                                                                                                                                                                          | Writes                                                                   |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Background                             | One row, family Color / Sky (5); Sky opens compact-mantine's `ImagePicker`. No `drawnIn` caption or sentence. Keep on import (R7)                                                                                                                                                                                                                        | today's keys                                                             |
| View, Framing, Marks                   | Three sections of their own, one level of names (layout rule 6): **View** lighting (a drop-down, layout rule 4), rotation (R5, degrees; 2D, hidden in 3D), highlight color (R1). **Framing** extent \| padding on one line. **Marks** smallest node \| smallest edge as a pair, then the checkboxes last (same size at any depth, keep pictures upright) | `styles.setHighlightColor`, `viewRotation`, `framing.*`, `minMarkSize.*` |
| Labels                                 | Hide overlaps (R7, off by default), Avoid nodes and edges (R7, off by default): the reader's label preferences, so labels draw statically at their set place unless the reader turns these on (E270); sample cell (R5); label text (R9 Canvas / Atlas, never "Glyphs", which reads as the Glyph kind, E275)                                              | app preferences; `behavior.labels.*`                                     |
| Shader gallery                         | as today                                                                                                                                                                                                                                                                                                                                                 | -                                                                        |
| Annotations (new)                      | "+" adds one (many). Row: kind (R9); popover lines by kind: text R14, font R13, fill and border R1, arrow ends R10, picture R16, position X \| Y                                                                                                                                                                                                         | `session.annotations`                                                    |
| Map                                    | the Layout panel's map fields, unchanged                                                                                                                                                                                                                                                                                                                 | -                                                                        |
| Layout motion                          | the Layout panel's `TransitionRow`, unchanged                                                                                                                                                                                                                                                                                                            | -                                                                        |

View mode stays in the toolbar.

**Not built yet** (the flag stays on until they are): Annotations wait for graphty-element's annotation units
(10.2); Map and Layout motion stay in the Layout panel; the label sample cell and label text are `behavior.*`
settings the app writes as reader preferences through `ElementHost`, so each needs its preference and element
attribute wiring before Graph settings can show it.

Also waiting on graphty-element, and left out of v2 until it lands (each a 10.2 change): the **Show** line of
Drop shadow and Plate (their off fields); the Glyph kind's **italic** line (graphty-element lacks a glyph italic
channel); an arrow's **Image** picker (an arrow's image takes a URL, not an asset id, so it stays a typed
address); a Record field's **text source** (R12: `shapeTexts` holds literal words, no template); and a chart's
values from data fields (R12: the element binds the whole `chartValues` list, not one value).

### 4.4 Layer-wide

- **Applies to**: the existing selection workspace.
- **Vary by data**: 2.4, 7.5. **Combine**: 2.6. The number field shows today's combine prefix glyph only when the
  value is not Replace.

## 5. Switch families, kinds and exclusions

A family is a thing whose members the element draws one at a time in one slot. Members and the channels each
owns come from the element's exclusion data (10.2), never from a list of ids.

| Family             | Member-owned                                                                                                                                           | Thing-wide (kept through every switch, shown in every member)      |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| Shape              | Basic shape: `node.shape` and its shape-only settings (corners, points, custom shape, mesh detail); Model: `node.model*`; each replace shader: its use | shapeRotation                                                      |
| Fill               | Solid: `node.color`; Gradient: `node.gradient*`                                                                                                        | `node.opacity` (the color box's "%"; an Opacity line for Gradient) |
| Line               | Solid: `edge.color`; Gradient: `edge.gradient*`                                                                                                        | width, opacity, taper, blending, fade                              |
| Background (graph) | Color: `backgroundType`; Sky: `data`                                                                                                                   | `color`, `shader`                                                  |

A **kind group** is the app's (`v2/kindGroups.ts`): several kinds of one style, which may coexist on one node or
edge, each kind its own row, all from one "+" item (2.3). Switching a row's kind moves the shared slot values
(color, size) to the new kind in one undo step; switching between label looks writes only `look`, so every
other label field stays. The kind groups are node Label (Text, Card, Dark, Pill, Callout, Glyph), edge Label
(Text, Card, Dark, Pill, Callout), node Plate (Behind, Over), edge Arrow (Target, Source, Middle to target,
Middle to source), edge End caption (Target, Source) and edge Outline (Under line, Over line); Tooltip,
External label and End caption carry the label looks as kinds (2.3).

Collapses considered (owner, E495: "review all other controls that can be collapsed down"):

| Candidate                                    | Outcome                                                                                                   |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| End captions                                 | collapsed: End caption, kinds Target and Source                                                           |
| Node underlay and overlay                    | collapsed: Plate, kinds Behind and Over                                                                   |
| The four arrows                              | collapsed: Arrow; their settings are identical                                                            |
| Glyph, Label and the label looks             | collapsed: Label, kinds Text, Card, Dark, Pill, Callout and Glyph; no look select (E196, E275)            |
| Edge band, underlay, outline, overlay        | collapsed: Outline, kinds Under line and Over line (band and underlay fold in with graphty-element fix 1) |
| Fill picture and Image                       | collapsed: Image with its Wrap around shape setting                                                       |
| The wide ring and Ring                       | collapsed: Ring; the wide ring is a Ring with a width and an opacity                                      |
| Border and Ring                              | collapsed: Border, kinds Border and Ring; the ring's gap is its Gap line (owner, 2026-12-05)              |
| Route and force curves                       | kept apart: Force curves is a simulation with its own settings; Bundling is a route value                 |
| Drop shadow and Glow                         | rejected: an offset dark shadow and a centered soft light look plainly different                          |
| Pie, Stripes, Chart                          | rejected: slices, bands and a chart are different looks with different settings                           |
| Record and Label                             | rejected: the element draws them by other rules (`shapeTexts`, label lists)                               |
| Model and Basic shape; Fill and Line members | already families                                                                                          |

**Switch to** has one look and one place for every family and kind group: the glyph before the row's name
(`MemberMenu`), opening a menu of every member or kind, the current one checked. There is no Switch to strip in
the popover. A member gated by a flag is disabled, never hidden; a kind drawn only in the other view is hidden
(Input rules, "Settings of one view"); the current member is always enabled and shown. Only a family whose
element member list holds an off value adds an **Off** member (today Shape: none), its one control for being
off, and it has no Show line. Kind groups never have an Off member; a switchable kind group or thing is switched
off by its Show line (2.6). A Label row's Switch to lists Text, Card, Dark, Pill, Callout and Glyph; it is the only
way to Glyph, which no "+" menu offers (E275, E276).

1. **Same row, same settings.** The row keeps its place and height, and its name column shows the new kind
   (2.4); thing-wide lines stay in every member.
   Clicking a member that needs a pick (Model, a replace shader, Sky) opens its picker beside the row; the row
   keeps the old member until the pick; Escape changes nothing; the pick removes the leaving member's own
   channels and writes the new member in one `session.transaction`. Others switch at once.
2. **Symmetrical.** While the selected row id stays the same, the panel holds each left member's values as UI
   state, like an unsent draft, and switching back writes them: Basic shape (star, rounded) -> a replace shader
   -> Basic shape gives the star with its corners. Once the selected row id changes, switching back writes the
   member's start (5.1). Undo reverses each switch in one step, so the star is always one undo away.
3. **Shared**: switching to Model keeps `node.shape` (`x-shape-model`), drawn while the model loads or if it
   fails. A model's pop-over has a Fallback shape line, which sets that shape and leaves the model in place, fixed
   or varying by data (owner, 2026-11-25). It is not a second path: a shape picked in the row's drop-down replaces
   the model, while the Fallback shape line sets the shape drawn under it. The Fallback shape is an advanced
   setting: it is drawn only in the model's pop-over, never as a line under the row, though the layer sets it
   (owner, 2026-11-27).

### 5.1 Starting writes

"+" writes the element's declared `start` value and every `needs` partner, so no row shows an empty required
value (E305). A list starts with two visible items. An inherited list is edited per item, never copied.

| Thing or member                                 | On add or switch                                                                                                                      |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Basic shape, Solid                              | today's `AddButton` values                                                                                                            |
| Border                                          | a color and a width                                                                                                                   |
| Border: Ring                                    | a color, a width and a Gap above 0, so it stands apart from the rim                                                                   |
| Arrow                                           | the first free kind, an arrowhead and a size                                                                                          |
| Gradient (node, edge)                           | two stops: the current color (or today's default) to white                                                                            |
| Model, Image, replace shaders, Sky, shader uses | opens its picker; writes on pick                                                                                                      |
| Label, External label, Tooltip, End caption     | nothing: an empty row (empty source = every label, 7.4) that stays until set or removed; the element's default label size is 1 (E671) |
| Glow                                            | the element's default color, yellow (E670)                                                                                            |
| Wireframe                                       | On, with `meshDetail: "low"` (graphty-element's start and need)                                                                       |
| Drop shadow                                     | color and `opacity: 0.5`                                                                                                              |
| Plate                                           | Behind, with a rounded-rectangle shape and a padding; switching to Over starts at opacity 30%                                         |
| Outline (edge)                                  | Under line; switching to Over line starts at opacity 30% and the same width                                                           |
| Pie, Stripes, Chart                             | their fixed placeholder (a chart `kind: "bar"`), then the link's add list opens; picks draw at once (data entries, 2026-12-05)        |
| Record, the inner lines                         | the popover on its list; writes the first item                                                                                        |
| Annotation                                      | `kind: "text"` at the view center                                                                                                     |

### 5.2 Exclusions that are not families

Within one layer only, the overruled or dependent line dims, its tooltip naming the winner; other layers never
dim anything. Dimming means only this.

| Exclusion                                                                                                                                                                                                                                                                                                              | Treatment                                                                                                                                                                        |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `x-picture-hides-fill`, `x-model-gradient`, `x-size-labelfit`, `x-table-cell-picture`, `x-edge-fade-gradient`, Record vs labels, a paint shader vs a replace shader, drawn patterns vs outline / gradient / fade / taper, edge blending vs opacity and fade, arrow `position` / `gap`, caption `distance` / `location` | dim the overruled line                                                                                                                                                           |
| `x-size-extents`: width, height or depth replace size on their axis unless Relative to size is on                                                                                                                                                                                                                      | dim Size when all three axes are overruled; dim nothing per axis (one field)                                                                                                     |
| `x-edge-path-kind`: lift > bends > route > force curves > fanned > bow > curved                                                                                                                                                                                                                                        | dim every line it overrules, across Route and Force curves                                                                                                                       |
| `r-forcecurve-curved`, Fit to label needs a Label, border needs a shape other than none, pattern needs width > 0, flow needs the solid pattern and the straight route                                                                                                                                                  | dim the dependent line                                                                                                                                                           |
| `x-view-2d-3d`: a style or field drawn in one view only, from graphty-element's `drawnWhen` / `valueViews` facts, a shader's `views` and `config.inEffect` -- among them Raised edge, Plate and the Over line outline (2D only), Finish, lift and Light (3D only), graph rotation (2D)                                 | hidden in the other view, with its "+" item, its Find a setting result and its option or kind; never reordered; what the layer holds stays (Input rules, "Settings of one view") |
| `x-chart-kind`                                                                                                                                                                                                                                                                                                         | the lines follow the kind (`appliesWhen`)                                                                                                                                        |
| `x-bend-arc`                                                                                                                                                                                                                                                                                                           | bendCurve's "arc" option disabled with 2 or more bends                                                                                                                           |
| `x-edge-paint-shader`                                                                                                                                                                                                                                                                                                  | a second paint shader is disabled in the edge's Shader gallery once one paint use exists                                                                                         |
| `x-value-binding-combine`                                                                                                                                                                                                                                                                                              | a value, a binding, a combine or off: writing one replaces the others in one transaction                                                                                         |
| Competing settings of one quantity (below)                                                                                                                                                                                                                                                                             | the number field plus a **Unit** line (R8 / R8f) in the popover; changing the unit moves the value: writes the new channel, removes the others, one transaction                  |
| `x-binding-stops`                                                                                                                                                                                                                                                                                                      | stops editor replaces palette and range (7.5)                                                                                                                                    |

Unit writes: border Graph `width` / Screen `screenWidth`; label size Graph `size` / Screen `sizePx` with
`sizeMode: "screen"` / Letter `letterSize` (each removes the other two and `sizeMode`); label padding Text
`padding` / Box `boxPadding`. A node's size unit (`sizeSpace`) has no Style line: Graph settings' Same size at
any depth is its one home (#10950).

## Input rules (owner, 2026-11-23)

The owner adds to and updates these rules over time. Section 6's rubric must agree with them: where a rubric
row and a rule differ, the rule wins and the row is changed. Every Style panel input follows them, in the panel,
its pop-overs, the link-a-value dialog and Graph settings. `graphty/src/workspace/style/__tests__/
StylePanelV2InputRules.real-element.test.tsx` checks the ones a test can see; its known-violations lists only
shrink.

### The owner's rules (verbatim)

Rules for all inputs

- If a pop-over is more than 6 components tall (not total of 6 components, since there may be multiple on the
  same line, but 6 components from top to bottom), it is probably too complex and should move the less commonly
  used features or optional features to an advanced dialog
- Pop-outs must never be nested more than two layers deep
- You must use the right component for each type of input
    - Picking a single color must use the color picker component
    - Picking a gradient must use the gradient picker component
    - Picking from a list of options must use a drop-down
    - Picking files must use the file picker component
    - Picking from a range of inputs must use a slider component
    - Selecting between fewer than six options should use grouped buttons
    - Picking angles must use the angle picker component
    - Picking fonts must use the font picker component
    - Picking images must use the image picker component
- Every input must be self describing, either through an attached icon that will have common knowledge for users,
  a tooltip that appears on-hover for a button, through an obvious affordance like a color picker, or through the
  component's small text label above the input
- Inputs may be two per line where they make sense together: e.g. x and y values for a point
- If an input has a default value, it must show the default value in the input when nothing has been set

Rules for style inputs:

- The minus sign to remove an item should always be the right-most icon
- Every input must have a value, no input can show as empty
- Linking buttons and settings buttons must be positioned on the same line after to the control they are linking
  the value to. They should be hidden until on-hover
- The style panel may only use components from compact-mantine (added 2026-11-24)

Added 2026-11-24:

- The 'advanced' button is always a '...' icon
- The 'advanced' button opens a new pop-over, it doesn't replace the current pop-over
- do not use in-place pop-overs
- "when I said no more than two levels of pop-overs, I wasn't thinking of dedicated components. the things you just
  named are fine as third-level pop-overs." (The things named: color pickers, drop-down lists, the picture picker,
  the shape, pattern and arrow lists with their section drop-down, the data field picker, the link dialog with its
  color table's swatch picker and "Set properties", and a link dialog opened from a line inside the Advanced
  pop-over.)
- "Labels for an input must never go to the left of the input. Always use the built-in label that adds a small label
  above the component" (approved 2026-11-24)

Added 2026-11-24 (from "remove "Kind" from the "Shape" style section. it is duplicative to the dropdown. I think we
have noted before that there should only be one path to any control. / the "Kind" buttons open menus. no button
group should open menus"):

- There should only be one path to any control
- No button group should open menus

Added 2026-11-24 (one-of choices are tabs; any-of groups are a menu):

- When a pop-over's settings depend on choosing one of several alternatives (only one can be in effect at a
  time, such as a fill that is Solid or Gradient, or two ways of setting the same value, such as Custom or
  Palettes in a color picker), show the alternatives as a strip of tabs at the top of the pop-over. Picking a
  tab is picking the value. The strip is all icons when every choice has a common-knowledge icon (each with a
  tooltip), otherwise all words. At most five tabs; six or more alternatives use a drop-down. The strip counts
  as one of the pop-over's six rows. Tabs are not in-place pop-overs: every tab stays visible and nothing opens
  on top of another view.
- Use tabs only when each choice shows different settings; a one-of whose settings are the same for every
  choice is a grouped-buttons line.
- A pop-over has at most one tab strip, for its defining choice. A nested one-of that changes settings is
  merged into that strip when every combination fits five tabs; otherwise it is a line, and its settings
  appear under it when they apply.
- When a thing has independent groups of settings that can all be in effect at once (a label's Position,
  Wrap and Badge), its "..." opens a menu listing the groups, marking each one that is set, and choosing a
  group opens that group's own pop-over beside the current one. A thing with only one group opens it directly
  from "...". Only one group pop-over is open at a time. Every group pop-over is at most six rows; a group that
  would be taller is split into two menu entries, never given a "..." of its own.
- A "..." menu has at most 16 entries, grouped under headings of at most 6 entries each.
- A row has a "..." only when its pop-over has more settings to show than the panel (2.6, "Only when there is
  more"); a row whose pop-over would only repeat its lines carries its link on the panel line instead.
- A group of one line is not a menu entry: it joins the main pop-over.
- A list of copies of the same thing (pie slices, gradient stops, strands) is neither tabs nor a menu: it stays
  a list with "+". "+" adds copies to a list; it is never used to reveal a group of settings.

Added 2026-11-27:

- "options that are only available in 3D should be hidden while in 2D; options that are only available in 2D should
  be hidden while in 3D."
- "a style setting should only have an advanced button if it has more settings to show. ... the link button could
  just be in the main panel."

This replaces the earlier wording that the Advanced "..." opens a new pop-over: "..." opens a menu of the
thing's groups when it has more than one, and each opens a new pop-over.

Added 2026-11-28:

- "in the advanced icons for strips are two buttons that I can't read because they are text and the button size is
  very small. add a rule that buttons must use icons."
- "we MUST show items on different lines where the inheritance configured separately for each option -- e.g. color
  and opacity must be on separate lines with separate `-` so that they can be modified or removed separately"
- "when figma does on-hover for drop-downs or text-entry fields, it shows the buttons over the drop-down. research
  when figma adds a button over an input when a row is selected or hovered." (The finding is "Buttons beside
  inputs" below.)

### How they are applied (decisions)

- **Buttons are icons.** Every grouped button, toggle button and action button in the panel, its pop-overs, the link
  dialog and Graph settings is an icon, named by its tooltip on hover and to a screen reader. A grouped button's icon
  is its option's own glyph (`OPTION_NAMES`, `LABEL_OPTION_NAMES`), else its word's (`WORD_GLYPHS` in
  `graphty/src/workspace/style/segmentGlyphs.ts`: one icon per word, the same on every line); an action button is
  `IconButton` (`IconButtons.tsx`). So the Stripes' Direction (Rows / Columns) and its Band frame (Whole / Rim) are
  icons, and so is every other grouped-buttons line (a size's Mode, a model's Tint, a line's Style and
  the rest). Still words: a pop-over's tab strip, which keeps the tab rule (all icons when each tab has its own
  glyph, else all words), a dialog's commit buttons (Done, OK, Cancel), and the entries of a drop-down or a menu,
  which are not buttons. A line whose options are not all icons (a shader's own choices, which only the shader names)
  is a drop-down, never word buttons: `segmentLabels` in `segmentTips.tsx` returns no labels for it, and the line
  draws a select.
  The input rules test reports any button on a line that shows words ("Buttons showing words, not icons").
- **One inheritance a line.** A line holds one setting: what it sets, links and removes, a layer inherits as one.
  Two numbers on one line (an Offset's X | Y, a Fade's start | end) are one setting: typing either writes both,
  the other as it is drawn, emptying either unsets both, and the line's one "-" removes both. Two values a layer
  holds apart are two lines, each with its own link and its own "-": one varies by data, the layer sets one and not
  the other (as a file may), or one has no value while unset (a node's W and H, each of which keeps the shape's
  proportions until set). A color and its opacity are two lines everywhere: no color field draws an opacity box, and
  Opacity is a line of its own (a node's Fill, an edge's solid Line, a data category, a data entry). The pairs inside one
  data entry, Format or Calculate pop-over are one value of the spec and share its line. A list item (a stripe, a
  slice, a chart's value) is a color line (grip, chip, link, "-" removing the item), then a Share or Value line and an
  Opacity line, each with its own link and a "-" unsetting that value alone; the chip's picker carries no opacity.
  The input rules test types the first number of every unset two-number line and reports a line that wrote only one
  value ("Two settings inherited apart on one line"), and reports a color beside an opacity box or a number of its own.
- **Buttons beside inputs (Figma research, 2026-11-28; layout rule 12, owner 2026-12-03).** Figma (UI3) shows a
  field's buttons on hover only, over the field's right edge. The panel keeps the owner's rule of 2026-11-23 instead:
  every line's link or settings button sits in its own 24px slot right after the control, on the same line, never
  over the input, so no value is covered and the input never changes width (layout rule 12). They show on hover, while
  focus is within the line, while their pop-out is open, on (hover: none) screens, and at rest when the line is
  calculated. A long value or field name ends in an ellipsis before the link; the link is never pushed out of view.
  Sources: help.figma.com/hc/en-us/articles/15343107263511, 360040316193 and 360041003694; forum.figma.com threads
  55868, 58022, 36658 and 86564; figma.com/blog/our-approach-to-designing-ui3.

- **Settings of one view.** A setting graphty-element draws only in the other view (its `drawnWhen` names a view, a
  value's `valueViews`, a label field's `drawnWhen`, a shader's `views`, a graph setting `config.inEffect` answers
  `setting.notIn2d` or `setting.notIn3d` for) is not drawn at all in this one: a thing row, a line under a row, a
  line in a pop-over, a group in the "..." menu whose lines are all such, an option of a grouped-buttons line or a
  drop-down, a kind in a kind menu (Plate's Behind and Over, an Outline's Over line), an item of a "+" menu, a shader
  in the Shader gallery, the Shape list or a section's shader rows, a label field, and a Graph settings line (the
  graph's Rotation in 3D). Find a setting does not find it. Only the view hides: a setting that draws nothing for any
  other reason (a layer above draws over it, a setting it needs is unset, the wrong shape, a curved edge, a layout
  arranged in 2D) stays drawn and dimmed, its tooltip naming the reason. A setting that needs its view and something
  else (a raised edge needs 2D and a flat shape) is hidden in the other view and dimmed in its own when the other
  condition fails. What the layer holds for a hidden setting stays saved and untouched, and it shows again when the
  graph switches back to the view that draws it; switching the view redraws the panel at once. A section left empty
  only because its settings are hidden keeps its header and "+", as any empty section does. An option of a
  grouped-buttons line that is the value the row holds now stays shown in the other view, so the line still shows
  that value, rather than the panel changing the data.
- **Nesting: pop-overs beside, never in place.** The panel is level 0. The two-level limit counts the panel's own
  pop-overs: a row's settings pop-over is level 1, and a group pop-over its header's "..." opens is level 2.
  A dedicated component (a color picker, a drop-down's list, the Picture picker, a shape, pattern or arrow list
  with its section drop-down, the data field picker, the link dialog and what it opens) is not a pop-over level:
  it may open from level 1 or level 2 as the third, and nothing opens a fourth. Nothing replaces a pop-over's
  content: every pop-out opens beside the one it came from, which stays open with its own title, and there are no
  back buttons. The link dialog opens as a pop-out of its own: from a sidebar line, beside the panel; from a line
  in a pop-over (a group pop-over included), beside that pop-over.
- **Height.** "Components tall" counts lines from top to bottom with every sub-group shown: two inputs on one
  line count once, a Kind line and a Combine or operation line count, each list item counts, and a 3 x 3 grid (a
  label's Location cells) counts as its own row unless it sits beside the line's other control. A caption line above an
  input does not count as a row toward the six-row pop-over limit. Over 6, the rarer
  or optional lines move to a group in the "..." menu. A tab strip counts as a line; the "..." sits in the header
  and is no line.
- **Components.** A single color: `CompactColorInput`. A gradient: compact-mantine `GradientEditor`. A list of
  6 or more options: a drop-down (`PanelField kind="select"`, or the existing `ValueListbox` for pictured
  lists). Fewer than six exclusive options: grouped buttons (`SegmentedControl`). A number with a fixed minimum
  and maximum (opacity, any 0-1 or 0-100% value, a fixed range): compact-mantine `Slider`, with its number
  field beside it so the value is read and typed; the line draws its name above them. An open-ended number
  stays the scrubbable number input. An angle (a number graphty-element marks `angle`: a shape's, a pie's, a
  label's or a caption's rotation, a gradient's direction, a model's turn): compact-mantine `AnglePicker`. A font:
  compact-mantine `FontPicker`, listing the fonts the project holds (graphty-element `session.fonts`), the common
  and generic families and the fonts on this computer, with an upload that adds the file to `session.fonts`, so
  it is saved in the project and drawn. An image: compact-mantine `ImagePicker`, listing the project's pictures
  (`session.assets`), with a file and an address. A color's picker shows its Palettes tab. Files: compact-mantine
  `FileSource`.
- **Only compact-mantine components.** Every input in `graphty/src/workspace/style/v2/` is imported from
  `@graphty/compact-mantine`; the `graphty/style-panel-inputs` lint rule fails an input control imported from
  anywhere else (`@mantine/core`, an app file). Layout that takes no input (`Box`, `Group`, `Stack`, `Text`,
  `VisuallyHidden`, `Tooltip`, `Divider`) is not an input and may come from `@mantine/core`. An app component
  that wires a compact-mantine input to the session (`ImageField`, `FontSelect`, `ValueField`) is linted in its own
  file. A Mantine component that compact-mantine's theme styles counts as compact-mantine's (owner decision,
  2026-11-24: "count a Mantine component as compact-mantine when compact-mantine's theme styles it"): the rule reads
  the styled components from `compact-mantine/src/theme/components/` (`ActionIcon`, `Button`, `Checkbox`, `Menu`,
  `Textarea`, `TextInput` and the rest) and allows them from `@mantine/core`. Only an unthemed Mantine input is
  refused. One the panel uses has no compact-mantine component yet, named as a gap waiting on the owner, never
  rebuilt by the app: a tile button (`UnstyledButton`: model and shader tiles).
- **Font style.** Italic, Underline and Strikethrough are toggle icon buttons on one line (compact-mantine
  `ToggleIconButton`, lucide glyphs, each with a hover tooltip). The weight is one **Weight** line (R5b) beside the
  font: Regular, Bold or any weight graphty-element draws (Thin to Black, or a number), as a glyph's is. There is no
  Bold toggle as well, since one path to any control wins (owner, 2026-11-27, #10380), and every style
  graphty-element has stays editable in the panel (owner, 2026-11-24). graphty-element's label style carries
  underline and strikethrough (an additive API change where missing).
- **Names above, never beside (approved 2026-11-24).** Names go above inputs, never beside them: every input's
  visible name is a compact-mantine caption (FieldRow label above) or group legend (ControlGroup); app code never
  draws its own name text next to an input. A full-width line (a control with its link and minus) takes a
  `ControlGroup` legend over it (the same 9/14 caption), since `FieldRow`'s columns keep the 240 px grid and hold
  one trailing control, not a link and a minus; each half of a pair takes its own caption (layout rule 7). An input whose
  icon or affordance describes it gets no name: a color swatch whose name would only be "Color", the B / I / U / S
  toggles, a checkbox (its own words). A color with a name of its own ("Highlight", "Letter outline") keeps it: a
  swatch says it is a color, not which. An icon-only control has a hover tooltip naming it.
- **Self describing.** A full-width segment line of words (a size's Unit) and the Kind drop-down are named too,
  and the link dialog's grouped buttons (Operation, More values than colors, No value) carry their name above them.
- **Every input has a value.** An unset input shows its default: the value graphty-element would draw there
  (what the layers beneath draw, else graphty-element's default), in the normal text color. Never an empty
  field, a placeholder-only field, or a segment line with nothing selected. The minus still shows only when the
  layer sets the value. A search box (a picker's "Find field", the panel's "Find a setting") holds no value of
  the layer: it filters a list, so it starts empty with its placeholder (team decision, 2026-11-25).
- **Slot order.** Every line reads `[control] [link or ...] [-]`, its name above it: the link or settings button right after
  its control on the same line, the minus the right-most icon. A list's "+" sits before the minus.
- **Hover (layout rule 1).** A line's link, settings button ("...") and minus are hidden until the line is hovered,
  and also shown while focus is within the line, while their own pop-out is open, and always on devices without
  hover (`(hover: none)`: the owner uses an iPad). A calculated line's link stays shown at rest. Hidden keeps their
  24 px slot, so the control never changes width.
- **Link operation.** Linking a value to a number input includes what to do with the number: a grouped-button
  line Set / Add / Subtract / Multiply / Divide (icons with tooltips allowed), default Set. Add to Divide combine
  the mapped data value with the value the input would have without the link. This is graphty-element's binding
  option (`combine`: graphty-element's `"replace"` is Set, plus `"add"`, `"subtract"`, `"multiply"` and
  `"divide"`); the app only writes it. The link dialog draws it as its "Operation" line, right after the source;
  a plain number's pop-over has no Combine line: it shows only where a layer already writes a combine (a file,
  an earlier version), named "Combine", so that value stays changeable.

- **"..." menu and group pop-overs (2026-11-24).** A pop-over's main lines are always shown; there is no Main
  legend and no "+" that reveals a group of settings ("+" only adds copies to a list). A thing with groups of
  settings has a "..." icon button in its pop-over's header (compact-mantine `Popout.Panel` `more`), drawn in the
  brand ink while a group is set. With one group, "..." opens it directly; with more, it opens a menu of the
  groups (compact-mantine `MenuGroupItem`, a dot marking each set group), under headings of at most 6 entries
  where there are more than 6, at most 16 entries in all. Choosing a group opens that group's own pop-over
  beside the pop-over (compact-mantine `placement="beside"`: the start side when it fits, else the end side, else
  below or above where there is more room, as on an iPad held upright), which stays open and uncovered. One group
  pop-over is open at a time. A group pop-over is at most 6 rows, titled with the group's name, with a "-" in its
  header that unsets the whole group once set; its lines carry their link, so the link dialog opens from there as
  the third level. A line under a switch is called by its whole name there. A group of one line joins the main
  pop-over. The rubric's `SubGroup.heading` (a label group's too) names the menu heading.
- **Tabs.** A one-of whose choices show different settings is the pop-over's first row: compact-mantine
  `SegmentedControl` (all words, or all icons with tooltips), at most 5 choices; picking one is picking the value
  (a family member, a kind, a route). A one-of whose choices show the same settings is a grouped-buttons line
  (or a drop-down at 6 or more). A line that depends on a one-of in the same pop-over is drawn only when it
  applies or when the layer sets it; a line drawn only in the other view (2D or 3D) is hidden even when set
  ("Settings of one view").
- **Link dialog.** At most 6 components tall, with no Advanced of its own, so one opened from the Advanced
  pop-over never needs a fourth level. Two choices that go together share a line, in every state. A number:
  source, Operation | Scale (and Steps for a stepped scale), the histogram with its value range, the from / to
  output, Clamp outliers (with its two percentiles once on, or Fit to the data once the extent is set by hand),
  No value (with its one value beside it once One value is picked). A color ramp: source, the ramp, Scale,
  Clamp outliers as above. A color by groups: source, palette, the group table, More values than colors | No
  value, and its one value under them. It is 312 wide in v2, so a pair's halves read
  whole. A bound value's dialog is the same dialog.
- **Location counts as one row (team decision, 2026-11-25; not an owner statement).** A label's Location draws
  Outside / Inside / Auto stacked beside its cell grid, and the pop-over counts the pair as one row, since the grid
  is that tall on its own. Laid side by side the words are cut ("Outsid") beside the grid. Read strictly, the
  owner's "6 components from top to bottom" counts the three stacked buttons as three, which makes a label's
  pop-over 7 rows tall (8 with its Text / Glyph tabs) once a place is written; that reading waits for the owner.
- **Free text and pictures.** An unset text field holds the words drawn there ("+" for a badge's suffix) as its
  value, or "None" where none are drawn; left so, nothing is written. A picture (a label's image, a node image's
  Fallback, an arrow's Image) is compact-mantine's `ImagePicker` (R16), reading "None" with no picture. A
  label's Icon is a character drawn beside its words (graphty-element's `icon`), not a file, so it stays text.
- **Formatted string (owner, 2026-11-24).** A node label's, edge label's or tooltip's link lists "Formatted string"
  after its values (layout rule 9: no "Fixed text" row), and so does a further label's of one row. It writes graphty-element's
  `{ template }` binding, starting from what the label draws now (its value, or its typed words), and opens the
  "<label> text" pop-out beside the panel: **Preview** (the words graphty-element draws for one node or edge: the
  selected one, else the first that draws any; "<" and ">" step through them, wrapping, and selecting a node on
  the Graph moves it there), **Text** (the template with each value by its name, never `{path}`, opening its parts
  list beside: each line with its Bold line, its words and its values, each with its minus, and Add words and New
  line at the foot) and **Insert value** (the value list: data columns and algorithm results, put at the end of the
  last line). A value opens its **Format** pop-over (the data entries' own) with its number, percent, money or date
  format and **If missing**: Hide line (the default), Skip (only this value) or Text. Each change is one undo step.
- **A list in a record (team decision, 2026-11-27, issue 10177).** A list of words reads counted, most common
  first: "dog 2, cat 1, horse 1", not the raw "dog, dog, cat, horse". Reason: a record is a summary read at a
  glance inside a small node, and the counts say what the raw list says in fewer words, the same reading a pie of
  that field draws. The entry's Each value line picks it (Count, the default; Once, each word once; All, every
  item), writing graphty-element's `each`, which does the counting; a list of numbers keeps every item, or one
  statistic (Sum, Mean, Min, Max). In the Points layout an entry's pop-over has an X / Y line (its `at`); unset,
  the value sits a line below the one before. The record row's "..." holds a Text group (Color, Size, Font): the
  node's label letters, which graphty-element draws a record's words in; Size is the letters' own height, so a
  table shrunk to fit its node scales with it.
- **Data entries, one path each (owner, 2026-11-25).** A Pie's, Chart's or Record's entries picker only adds: it
  lists the columns not yet in the list. Which field an entry reads is its own line's Field picker; its minus removes it.
  Changed after a first-time reader walked it (2026-12-05, tmp/style-data-walk; one line each, with its reason):
    - The row's link icon is the add list (columns, "Graph value...", "Columns starting with..." at its foot, Unlink once
      linked); the row's own drop-down is gone. Reason: two controls added entries, and the link added silently.
    - Picks draw on the Graph as they are checked (one undo step; Escape takes them back) and the check is drawn in the
      list's ink. Reason: a white check on a white list and an unchanged canvas made the first pick look broken.
    - While it draws from data the row's control shows its parts as swatches and opens its pop-over. Reason: "3 entries"
      and "None" said nothing about what draws.
    - The pop-over's first line is the parts list (Slices, Stripes, Values): every column, Graph value or word with its
      color, name and opacity, the one place a part is edited. A pie's Colors group keeps Palette, Track and No values;
      stripes and a chart have no Colors group (it would hold one line), so their palette (and stripes' Track) heads the
      list.
      Reason: a word's color was four pop-overs deep and a field's was an unnamed swatch in another pop-over.
    - An entry's line holds one control: its Field picker, whose "Graph value..." row makes it a Graph value; it has no
      link, and no caption unless the reader named it. Reason: its drop-down and its link both picked its field, and its
      caption repeated the field.
    - Pie, Stripes and Chart all start the same way: "+" draws the fixed placeholder and opens the add list. Reason:
      Stripes took two more clicks to reach its data.
    - A pattern entry reads "sales... (3 columns)"; its Columns line (Starting with, All but these) is in its pop-over.
      Reason: "sales*" is glob notation and the except row was cut.
    - Set max starts at graphty-element's `largestTotal` (the largest node's total); an unset Track shows the node's fill
      it draws. Reason: Max 100 drew slivers, and the gray chip was not what drew.
    - If missing is a line of the entry's pop-over with every value graphty-element takes (Zero for a pie and stripes);
      the full-disc No values option is "Full slice". Reason: it is not number formatting, and "Unknown" named nothing.
    - Sample, Each value and Series carry an info icon; Shared scale uses a group glyph; Order says "Largest" in both
      pie and chart; a chart's Keep sits beside its Order. Reason: each was read wrongly or not found.
    - A Graph value's part is named by the panel's Calculate words ("Count of edges") in the Slices list; graphty-element
      keeps its neutral default part name (`over`, "edges"), since words are the application's. Reason: presentation
      neutrality.
    - A chart row's "-" also unsets the place its data wrote (`node.chartPlace`). Reason: removal left a stale write.
    - graphty-element colors parts in entry order (a list's words in name order within it) and leaves black out of its
      default palette, and draws a pie one depth step over stripes and a chart over both. Reason: adding an entry
      recolored every slice, and a pie over stripes shimmered; both are the element's, so every consumer gets them.
- **Drop-downs of fewer than six (2026-11-24).** Fewer than six exclusive options are grouped buttons wherever
  their words fit the line (a Finish's Shading: Smooth, Flat, Unlit, across the sidebar row under its name);
  where the words do not fit, icons, when every option has a common-knowledge icon. Three stay drop-downs, each
  for its reason: a label's **Preset** (the owner asked for a drop-down; Default, Card, Dark, Pill, Callout: about
  260 px of words on a 200 px line, and no common-knowledge icon for a card, a pill or a callout); an arrow's **End** (Target, Source, Middle to
  target, Middle to source: "Middle to target" alone fills the line, and no common-knowledge icon for a middle
  end); an edge's **Force curves** (Barnes-Hut, ForceAtlas2: the names of two methods, about 180 px on a 176 px
  row, with no icon). A font is the font picker, not a drop-down. Graph settings' Lighting, Quality and Motion are
  drop-downs too (layout rule 4, owner 2026-12-03: options with no common-knowledge icon, Lighting named).
- **Lists in pop-overs (2026-11-24).** A list of copies (a pie's slices, stripes, strands, a chart's values, a
  record's fields, a polygon's points) never sits in a pop-over's own rows, where each item would be a row and a
  pie of 7 slices 9 rows. The pop-over holds one line for the list, named with the list ("Slices"), whose control
  shows it (its swatches, or its first item) and opens the list in a pop-over of its own beside: its "+" on the
  legend, an item per line with its minus. That pop-over is a dedicated list, as a drop-down's is: it may open
  from a group pop-over as the third level, and past six items it scrolls. The rules test walks a pie, stripes
  and strands of seven.
- **Sidebar rows with a pictured list or a drop-down** (Pattern, Arrow, Route, Force curves) draw their name above
  and the value across the row, so a value is never cut ("Triangle", "Barnes hut").
- **One path to any control (2026-11-24).** Every value is chosen from one control. The Shape row's drop-down (the
  Shape list: its shapes, then a Models section and a Shaders section) is the one control choosing a basic shape,
  a model or a shader, in every state: while a model or a shader draws, the drop-down names it and picks any other.
  There are no Kind buttons under the row and no Basic / Model / Shader tabs in its pop-over, and a model's
  pop-over has no Model line, fixed or varying by data; each pop-over holds only its own settings (a model's
  Fallback shape, Tint, Fit and Center; a shader's parameters). The Fallback shape line sets the shape drawn under
  the model, a different value from the drop-down's shape, which replaces the model (team reading, not an owner
  statement). Team decision, not stated by the owner: a line under a row may repeat the same control as the
  pop-over's line for that value (2.5), in the same component and words, and that counts as one control drawn in
  two places, not a second path. The
  rules test fails a value edited by two different controls. Model... opens the Models gallery beside the list,
  which stays open, and the gallery's Add custom model... is the one way to the Load custom model dialog from the
  Shape. The model varies by data from the Shape's by-data link, whose list opens with a "Which value" choice
  (Shape or Model): the basic Shape row's link, and while a model draws the link on its pop-over's Fallback shape
  line, so a fixed model
  becomes one varying by data without being removed first. A model varying by data is drawn as every bound row is;
  each value of the field draws the model it is mapped to in the binding's group list (a value to a model, picked
  from the Models gallery), and a value mapped to none keeps the fallback shape. A value of the data is never
  fetched as a web address unless it is mapped to one. A pie's, chart's or record's
  entry is chosen on its line under the row (its field, Graph value, value or text) and nowhere else: its Entry
  pop-over holds its kind and its other settings. "Calculate..." in the entries picker opens a new Graph value's
  Calculate as a draft: it writes nothing until its Done (one undo step), and Escape or a click outside drops it.
- **No button group opens menus (2026-11-24).** Picking a grouped button or a tab writes its value at once: it
  never opens a menu, a list, a picker or a pop-over. A choice that needs a pick (a model, a picture, a shader) is
  an entry in a drop-down, whose list may open the picker. The rules test clicks every grouped button in the
  panel and its pop-overs and fails one that opens anything.
- **A basic Shape row** has no settings pop-over: its drop-down is its one control, and the lines a layer sets
  (Rotation, Corners, Custom shape) are drawn under it.
- **Unset values.** A number graphty-element names no one value for (it picks one per element: a node's width
  follows its shape) reads "Auto". A segment line whose unset state is none of the element's values has an option
  for it ("Off" for Fit to label, "Both" for an arrow's side), shown while unset; picking it unsets. A drop-down
  of a field with no default starts with "None". A new list item starts with words ("Field 1", "Cell"). Unit
  lines show their first unit (Graph) while unset.

### Layout rules (owner, 2026-12-03)

The owner adopted these twelve layout rules on 2026-12-03. Every Style panel v2 surface follows them: the panel, its
pop-overs, the link dialog and Graph settings. Where one differs from a decision above, the rule wins and the decision
is changed. `graphty/src/workspace/style/__tests__/StylePanelV2LayoutRules.real-element.test.tsx` checks each one with
a measured, real-input test that sweeps every surface.

1. **Quiet at rest.** A line's "...", unlinked link and "-" appear only on hover, while focus is within the line, while its pop-over is open, or on a touch screen; hidden, they keep their 24 px slot. A calculated line's link stays shown at rest (rule 9).
2. **The row being edited looks selected** while its pop-over is open.
3. **Two-column grid.** The 152 px control area is two 72 px columns with an 8 px gap; pairs that rule 8 allows, slider-and-number and icon groups use the columns.
4. **Button groups are one row.** Each option is an icon (rule 10). A choice whose options do not all have a common-knowledge icon, or do not fit their share, is a drop-down (Lighting).
5. **One spacing beat.** 8 px between stacked controls; lines are 32 px, 48 with a caption; 12 px under a section's last line.
6. **Property sections in Graph settings.** One level of names (no heading over captions), checkboxes last, N and E as a pair.
7. **Captions name things.** Applied only where a pair is named; the letters inside number fields are left as they are, since changing them is still an open question for the owner.
8. **One inheritance per line.** A setting a layer sets, links and removes on its own has its own line, with its own link and its own "-". Two controls share a line only when they are parts of one setting that is set, linked and removed as a whole. This differs from Figma on purpose: Figma keeps a fill's color and opacity on one row with one "-". So a color and its opacity are two lines: the color with its opacity box off (CompactColorInput showOpacity={false}), then Opacity as a slider with its number; a label's Background gets its Opacity line back. Kept on one line: X | Y of a point; a number and its Unit (Size, Padding), since the unit picks which value the number writes; a pie's Whole | Max; the pairs inside one data entry, Calculate, Format or link dialog (Hops | Direction, Only where and its value, Measure | Of, Order | Keep, Decimals | Notation, Currency | Decimals, Before | After, Operation | Scale, More values than colors | No value), each set and removed as one whole; a list item's color, share and opacity, parts of its list; and the Graph settings pairs (Extent | Padding, Smallest node | Smallest edge, Text | Sample, Quality | Motion), which no layer sets and which carry no link or "-". Split: Shape | Size, W | H, Width | Pattern, a label's Size | Weight, Unit | Run align, Opacity | Line height, Box | Align, Shift of | Gap of, Min size | Min node, a letter outline's Width | Opacity, a box stroke's Width | Style, a model's Up | Turn and Light | Wireframe.
9. **Calculated is the link icon.** A value is fixed by default, and its line shows the fixed value. Making it calculated (from a data field or a Graph value) is always the link icon right after its control, never an option, tab, grouped button or menu item. So the Stripes, Pie, Chart and Record rows lose "Fixed" and "Calculate..." from their picker and get a link; an entry loses its Field / Graph / Value tabs, its line holding the value with a link that picks a field or Graph value; a label's source list loses "Fixed text" and "Formatted string", which moves into its link; and no link list has a "Fixed ..." row ("Fixed size", "Fixed text"). A calculated line draws its link in the brand ink, shown at rest; the link dialog's unlink icon returns it to its fixed value, and "-" removes the setting.
10. **Buttons are icons.** Every button in the panel, its pop-overs and the link dialog is an icon button (compact-mantine ActionIcon, or an icon segment at least 28 px wide) with a hover tooltip and an aria-label naming it; no button shows words, and no glyph has a word beside it. Options without a common-knowledge icon are a drop-down instead (rule 4). So the stripes' Direction "Rows" / "Columns" become two icon segments, and the word-only grouped buttons (Image clip, Image auto size, Size space, Size mode, Model fit, Model tint, Mode) become icons or drop-downs. Exceptions, still words: a dialog's commit buttons (Done, OK, Cancel), entries in a drop-down or a menu (not buttons), and tab strips, which keep the owner's tab rule (all icons, else all words) until he says otherwise.
11. **Colors are shown as colors.** Wherever a color is listed or summarized (a list's legend and items, a row's summary of its entries, a chip, a menu entry), it is drawn as a swatch of that color, never as its hex code. A hex code appears only in a color picker's own entry field. The stripes legend and its row show swatches.
12. **Buttons beside inputs, shown on hover.** Figma (UI3) shows per-field buttons on hover only, never for a selected row or a focused field: an apply-variable icon inside a number field's right edge (corner radius, padding, gap, stroke weight; W, H and gap reach it through the field's chevron menu), a bound field's or style's detach icon at its right edge. It puts none over a color's hex field (a fill's variable comes from the section's apply-styles button or the swatch), and its eye and "-" sit beside the field. A focused field is a text editor ("=" or Shift-click applies a variable, Backspace detaches a number's). Graphty keeps its link in its own slot after the control, never over the input (owner: after the control, on the same line), so no value is covered and the input never changes width. It shows on hover, and also while focus is within the line, while its pop-out is open, on (hover: none) screens, and at rest when calculated, since Figma has no route for touch and reverted hover-only disclosure of information people need. A long value or field name truncates with an ellipsis before the link; the link is never pushed out of view (a reported Figma bug). Sources: help.figma.com/hc/en-us/articles/15343107263511, /360040316193, /360041003694; forum.figma.com threads 55868, 58022, 36658, 86564; figma.com/blog/our-approach-to-designing-ui3.

## 6. Control rubric

Widths from 2.2. Every control area, in the panel and in a popover, is 152 px: two 72 px columns 8 px apart, then
the link and minus slots (layout rule 3). An icon segment needs 28 px; a word segment 7 px a letter plus 16, at least 40. Pick the first rule that
matches. The input rules above win over this table where they differ.

**Pictured.** Grouped buttons are icons (Input rules, "Buttons are icons", owner 2026-11-28): each option draws its own
glyph, else its word's in `WORD_GLYPHS`, with its word as its tooltip; "Auto" is an icon too. Only a pop-over's tab
strip may be words, when any tab has no glyph of its own.

**Common lines** (E674). No row or line carries a toggle, an icon or a widget the other lines lack: a boolean
that modifies another line (italic, keep ratio, separate sides) is its own R7 line. Three glyphs are allowed,
each on every line of its kind: the Switch to glyph on every family and kind row (E100, E105), `GLYPHS.link`
on every line that can bind, drawn in the brand ink and shown at rest once bound (layout rule 9; the link dialog's
unlink icon returns the value to fixed), and the scrub letter on every number field (2.2). Nothing else.
The link glyph and a row's settings "..." sit on the same line as their control, right after it, and the minus
is the right-most icon: `[name] [control] [link or ...] [-]`. The link and "..." are hidden until the line is
hovered, and shown while focus is within the line, while their pop-out is open, and always under
`(hover: none)` (Input rules, "Slot order" and "Hover").

| #    | When                                                                                              | Control                                                                                                                                                                           |
| ---- | ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1   | A color (with opacity)                                                                            | `CompactColorInput` with its Palettes tab, always a full line                                                                                                                     |
| R2   | A label, tooltip or caption location                                                              | R8f Outside / Inside / Auto, then `AlignmentMatrix` once written (Auto disables it); values from the location descriptor (10.2)                                                   |
| R3   | A family member or a kind                                                                         | Switch to on the row (section 5)                                                                                                                                                  |
| R5   | An open-ended number (no fixed minimum and maximum)                                               | Figma's scrubbable number input (2.2): a letter slot, arrow keys step 1 and Shift 10, no stepper buttons; two related numbers as a pair; shows its default when unset             |
| R5s  | A number with a fixed minimum and maximum (opacity, 0-1 or 0-100% values, a fixed range)          | compact-mantine `Slider`, opacity in percent; a pair's ranged half takes its own line                                                                                             |
| R5b  | A number with named presets                                                                       | `ComboInput` with the presets as options: mesh detail (Full, Low, or a number); font weight (Regular, Bold, Thin to Black, or 1-1000), a label's and a glyph's one weight control |
| R7   | A boolean                                                                                         | `Checkbox` with its name, checked as graphty-element draws it when unset                                                                                                          |
| R7t  | Font style: bold, italic, underline, strikethrough                                                | `ToggleIconButton`s on one line, lucide glyphs, each with a hover tooltip; Bold is the weight's one control (#10950)                                                              |
| R8   | 2 to 5 exclusive options (fewer than six) fitting the line where they sit                         | `SegmentedControl`, icons (each named by its tooltip)                                                                                                                             |
| R8f  | The same, fitting only the whole 152 px control area (not one 72 px column)                       | `SegmentedControl` on an unnamed popover line under its sub-group legend; popovers only                                                                                           |
| R9   | 6 to 12 options, without pictures                                                                 | `PanelField kind="select"`                                                                                                                                                        |
| R10  | 6 or more options with pictures (catalog glyphs, or lucide glyphs named in the option-name table) | Existing `ValueListbox`: today's rows and glyphs, one section at a time (section 8), search placeholder "Search"; fewer than 6 pictured options are R8 icon segments              |
| R11  | 13 or more options without pictures                                                               | `PanelField` with `{ group, items }` data                                                                                                                                         |
| R12  | A data field or text source                                                                       | The existing attribute picker / `ValuePicker`                                                                                                                                     |
| R13  | A font                                                                                            | compact-mantine `FontPicker`: the project's fonts (`session.fonts`), common and generic families, this computer's fonts, and an upload saved in the project                       |
| R14  | Free text                                                                                         | `TextInput size="xs"`, commits on Enter or blur                                                                                                                                   |
| R15  | An ordered list                                                                                   | One line showing the list, opening it beside (Input rules, "Lists in pop-overs"): `ItemListEditor`, "+" on its legend, "-" per line; `GradientEditor` for stops                   |
| R15r | A list thing's row control                                                                        | A read-only strip of its swatches (Pie, Stripes) or its first item; opens the popover on the list                                                                                 |
| R16  | An image; a model or shader parameters                                                            | An image: compact-mantine `ImagePicker`. A model: `ModelsPopover`; shader parameters: `ShaderParamRows`                                                                           |
| R18  | An angle (graphty-element's `angle` on the channel or label field)                                | compact-mantine `AnglePicker`, 0 at the top, clockwise                                                                                                                            |
| R17  | A set of sides                                                                                    | Four `ToggleIconButton`s with `GLYPHS` `arrowUpToLine`, `arrowRightToLine`, `arrowDownToLine`, `arrowLeftToLine` on one line                                                      |

**Glyphs.** New `GLYPHS` entries come from lucide-react (as `glyphs.ts` imports it), only those the option-name
table names for the icon settings below. Catalog shape, arrow and pattern glyphs are never redrawn. Display
names and glyph names come from the app's option-name table beside `optionGlyphs`; a test fails on any option
label "Scene" or "World".

**Fit results** (formula above; checked against where each control sits):

| Rubric              | Settings (width)                                                                                                                                                                                                                                                                                            |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R8 icons            | textAlign (84), iconPosition, stripes direction, gradient kind Linear / Radial (56), border position and labelBorderAlign Inside / Center / Outside (84), arrow side (84), repeat None / Both / X / Y (112)                                                                                                 |
| R8 words, 120       | shiftOf and gapOf Box / Words (91), labelFit Inside / Bounds (116), modelCenter Bounds / Origin (116), supportScale Unit / Drawing (109), clip (88), Unit Graph / Screen (109), px / % (80), Text / Box (84), overflow (95), Show On / Off (80)                                                             |
| R8 words, panel 176 | Visibility Shown / Hidden (109), framing extent Drawn / Centers (116)                                                                                                                                                                                                                                       |
| R8f, 200            | sizeMode (188), location (167), mapping (142), box (167), lineBox (146), runAlign (195), supportModel (179), autoSize (165), modelFit Contain / Stretch (130), modelDoubleSided (124), Combine (177), label Unit Graph / Screen / Letter (167), unmapped (123), pointerDirection four arrows and Auto (152) |
| R9                  | imageFit (204), modelTint, badge, animation, label text Canvas / Atlas (116, on a 96 named panel line), paddingOf, modelSourceUp, modelAnimation, the Force curves row's supportModel (179 over 176)                                                                                                        |
| R10 lucide          | chart kind, bendCurve, route (its icons inside the list)                                                                                                                                                                                                                                                    |

`ControlGroup` is used in popovers and in Graph settings' View section. v2 popover-page files join the `ignores`
list of `graphty/style-sidebar-controls` in `graphty/eslint.config.js`, as `BindingPopover.tsx` does; the rule's
`files` gain `inspector/GraphSettings*`. `__tests__/v2-widths.test.ts` computes every R8 width from the
option-name table and fails when one passes the width where it sits.

## 7. The rubric applied

Ids are graphty-element channel names (`node.` / `edge.` omitted) and `labelStyle` fields. "Row" is the main
control; "Lines" the lines under the row once set (2.5); "Main" the popover's always-shown sub-group; "Name: a, b"
a sub-group added with "+"; "|" a pair. Every popover's Main starts with the row's main value line and the
Lines column's common lines (2.6); the Popover column lists only what follows them, and "-" there means nothing
follows.

### 7.1 Node

| Thing                                  | Row                               | Lines       | Popover                                                                                                                                                                                                                                         |
| -------------------------------------- | --------------------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fill: Solid                            | color R1                          | -           | -                                                                                                                                                                                                                                               |
| Fill: Gradient                         | stops (`GradientRow`)             | -           | Main: kind R8 icons, direction R5 or center X \| Y and radius R5 (by kind), endColor R1, opacity R5                                                                                                                                             |
| Image                                  | image R16                         | Opacity     | Main: Wrap around shape R7, imageFit R9, fallback R16. Size: width \| height or pixelSize R5 (by fit), autoSize R8f, keep aspect R7. Place: position X \| Y, offset X \| Y. Tiling: repeat R8 icons, clip R8, smoothing R7                      |
| Stripes                                | entries R12: Fixed or data (Pie)  | -           | Fixed: direction R8 (Rows, Columns), Stripes R15 (grip, color, share, link). Data: as Pie. Stripe area: Scale R5, Band frame (Whole, Rim, sides)                                                                                                |
| Pie                                    | slices R15r                       | -           | Main: Slices R15 (color, size, opacity). Disc: hole, radius, rotation R5, pieFitBox R7, offset X \| Y                                                                                                                                           |
| Chart                                  | kind R10                          | -           | Main: values R12, colors R15, min \| max, horizontal R7 (by kind). Box: size or width \| height, offset X \| Y, margin, gap R5. Strokes: lineWidth R5, borderColor R1, borderWidth R5, backgroundColor R1                                       |
| Finish (3D only)                       | shading R10 (Smooth, Flat, Unlit) | -           | -                                                                                                                                                                                                                                               |
| Label: Text, Card, Dark, Pill, Callout | text source R12                   | Size, Color | 7.3                                                                                                                                                                                                                                             |
| Label: Glyph                           | char R14                          | Size, Color | Main: font R13, weight R5b                                                                                                                                                                                                                      |
| Tooltip, External label                | text source R12                   | Size, Color | 7.3                                                                                                                                                                                                                                             |
| Record                                 | fields R15r                       | -           | Main: Fields R15 (`shapeTexts`: point, text R12). Table: the label table editor R15, cell picture R7, padding R5, font R13                                                                                                                      |
| Size                                   | size R5                           | -           | Main: sizeMode R8f, width \| height, keep ratio R7, depth R5, relativeExtents, planar R7. Fit to label: labelFit R8, padding X \| Y, labelFitSquare R7, labelFitQuantum R5. Fit image: labelFitImage R7, labelFitImagePadding R5                |
| Shape: Basic shape                     | shape R10                         | -           | No pop-over. Set lines only: shapeRotation R5, cornerRadius R5, exactCornerRadius R7, cornerFraction R5, shapePoints R15, shapeStretchPoints R7, shapeParts R15, inner lines R15, inner line width R5, inner line backing color R1 and width R5 |
| Shape: Model                           | shape R10, naming the model       | -           | Main: Fallback shape R10, modelTint R9, modelFit R8f, modelCenter R8. Orient: modelSourceUp R9, modelTurn R5, modelDoubleSided R8f. Animation: modelAnimation R9, speed \| offset                                                               |
| Shape: replace shader                  | shape R10, naming the shader      | -           | Main: ShaderParamRows R16; reach, minSize R5                                                                                                                                                                                                    |
| Border: Border                         | color R1                          | Width       | Main: Kind tabs, Unit R8, opacity R5, style R10, position R8 icons. Wave (wavy styles): amplitude \| period                                                                                                                                     |
| Visibility                             | shown R8 Shown / Hidden           | -           | -                                                                                                                                                                                                                                               |
| Border: Ring                           | color R1                          | Width       | Main: Kind tabs, opacity R5, style R10, Gap R5, count R5                                                                                                                                                                                        |
| Shader use                             | preset R10 (`ShaderGallery`)      | -           | Main: params R16, reach, minSize R5                                                                                                                                                                                                             |
| Glow                                   | color R1                          | Strength    | -                                                                                                                                                                                                                                               |
| Wireframe                              | wireframe R8 On / Off             | -           | -                                                                                                                                                                                                                                               |
| Drop shadow                            | color R1                          | -           | Main: opacity, blur R5, offset X \| Y; Show once its off field lands (4.3, 10.2)                                                                                                                                                                |
| Raised edge (2D only)                  | width R5                          | -           | Main: lightColor R1, darkColor R1                                                                                                                                                                                                               |
| Plate: Behind, Over (2D only)          | color R1                          | -           | Main: opacity, padding R5, shape R10 (the element's backdrop shape list), cornerRadius R5; Show once its off field lands (4.3, 10.2)                                                                                                            |

### 7.2 Edge

| Thing                                                     | Row                | Lines       | Popover                                                                                                                                                                                                          |
| --------------------------------------------------------- | ------------------ | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Line: Solid, Gradient                                     | color R1, or stops | Width       | Main: minScreenWidth, taper R5, blending R7; Gradient adds kind R8 icons first and an opacity line. Long-line fade: fadeStart \| fadeEnd, fadeOpacity R5. 3D: flow speed R5                                      |
| Pattern                                                   | style R10 (15)     | -           | Main: patternCount R5. Dashes: length \| gap. Wave: amplitude \| period                                                                                                                                          |
| Outline: Under line, Over line (Over line 2D only)        | color R1           | Width       | Main: opacity R5; Under line adds style R10 (line-pattern glyphs)                                                                                                                                                |
| Arrow: Target, Source, Middle to target, Middle to source | arrow R10          | Size, Color | Main: fill color R1, opacity R5, width R5, side R8 icons, outline width R5, position R5, image R16; Target and Source add gap R5 and stack R15                                                                   |
| Route                                                     | route R10          | Curve       | Main: arcRadius, arcHeight R5 (by route). Bends: bends R15, bendCurve R10. Attach: nodeGap R5, source \| target gap, sourcePort X \| Y, targetPort X \| Y. Parallel edges: fanned R7, fanSpacing R5. 3D: lift R5 |
| Force curves                                              | supportModel R9    | -           | Springs: length \| constant, repulsion \| gravity. Curve: supportUnit R5, supportScale R8                                                                                                                        |
| Label: Text, Card, Dark, Pill, Callout; External label    | text source R12    | Size, Color | 7.3                                                                                                                                                                                                              |
| End caption: Target, Source                               | text source R12    | Size, Color | 7.3, Position adds distance R5                                                                                                                                                                                   |
| Record                                                    | fields R15r        | -           | as node Record (`edge.labelTable`)                                                                                                                                                                               |
| Visibility                                                | shown R8           | -           | -                                                                                                                                                                                                                |
| Shader use                                                | preset R10         | -           | Main: params R16, reach R5                                                                                                                                                                                       |
| Animation                                                 | animationSpeed R5  | -           | -                                                                                                                                                                                                                |

### 7.3 Label, external label, tooltip, caption

Each line is a `LabelFieldLine` (10.1) writing one `labelStyle` field (`node.labelStyle`, `node.xlabelStyle`,
`node.tooltipStyle`, caption styles); `LabelSettings.tsx` is not used by v2. Each kind shows only the fields
the element says it draws (`drawnBy`, 10.2).

Every label, tooltip, external label and end caption uses the same groups, as the style grouping study sets
them (ia-design.md section 2, "Label settings groups"; E268, E675). The row carries the common lines size
(`size`, `sizePx`, `letterSize`) and color. The popover's Main lines come first, then nine "+" groups of at
most 10 lines each, with a divider after Position and another after Box stroke (everyday | sometimes | rare).
No group reuses a node or edge section's name: the box's stroke is **Box stroke**, not Border, and the shadows
are **Label shadow**, not Shadow, so Find a setting never shows one word for two places. Every shadow is in
Label shadow, every stroke of the box in Box stroke and the letters' own stroke in Letters, so no look has two
homes.

| Sub-group           | Lines                                                                                                                                                                                                                                                               |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Main (always shown) | Show R7 (`enabled`); font R13; Style R7t (Bold, Italic, Underline, Strikethrough toggles; owner, 2026-11-23; Bold is the weight's one control, #10950); textAlign R8 icons; location R2; Unit R8f (`sizeMode`); the look is the row's kind (2.3), never a line here |
| Position            | attachOffset R5, offset X \| Y, box R8f, onTop R7, shift X \| Y, shiftOf R8, gapOf R8, keepInView R7                                                                                                                                                                |
| Letters             | opacity, lineHeight, rotation R5; runAlign R8f; Letter outline R1 (`outline`), Letter outline width R5, Letter outline opacity R5                                                                                                                                   |
| Wrap                | width \| maxLines, Break anywhere R7 (`wrapAnywhere`), Cut long lines R7 (`wrapEllipsis`), Ellipsis at max lines R7, keepBlankLines R7, wrapTrailingSpace R7, wrapSkipEndSpace R7, wrapSpaceCount R5                                                                |
| Background          | background R1, opacity R5; backgroundShape R8; cornerRadius R5; padding R5; boxPadding R5; gradient R7, gradientType R8, gradientColors R15, gradientDirection R5                                                                                                   |
| Box stroke          | borderWidth R5, borderColor R1, borderOpacity R5, borderAlign R8 icons, lineBox R8f; margin top \| right, bottom \| left                                                                                                                                            |
| Label shadow        | Text shadow R7 (`shadow`), Text shadow color R1, Text shadow blur R5, Text shadow offset X \| Y; Box shadow R7 (`panelShadow`), Box shadow color R1, Box shadow blur R5, Box shadow offset X \| Y                                                                   |
| Callout             | pointerDirection R8f, width \| height, pointerOffset R5, pointerCurve R7                                                                                                                                                                                            |
| Badge               | badge R9, then its kind's lines: Icon beside text R14 (`icon`), Icon side R8 icons (`iconPosition`); or progress R5; or maxNumber R5, overflowSuffix R14, smartOverflow R7                                                                                          |
| Behavior            | minScreenSize R5, minNodeScreenSize R5 (declutter is Graph settings' Hide overlaps, #10950), depthFade R7, near \| far, animation R9, animationSpeed R5, pickable R7, closeButton R7                                                                                |

The **Callout** kind and the **Callout** group are one home: the kind is a look that writes the box fields
and the Callout group's fields (`pointer`, `pointerDirection`), and those fields show in the Callout group like
any other set line. Choosing the kind adds no setting the Callout group does not hold.

The "+" menu holds the sub-groups after Main. Every one of the label fields is reachable from the label row's
popover by clicks (E673).

**By data on a label field** binds the field's flat channel (`node.labelColor`, ...) where the element has one,
while `set` writes `labelStyle`; fields without one get By data from per-field encoding (10.2).

### 7.4 Several labels

Zero, one or many labels per node or edge, built on graphty-element's list-valued labels (`node.labels` /
`edge.labels`): each label has a stable `id` (a new one from `session.styles.newLabelId`); a layer addresses one
label by `id` and merges per field (`mergeLabelStyle`); the save format is the list of
`{ id, text, location, ...style }`; a single label loads as id `label`.

- The text-source picker (R12) lists "In this graph" labels above the data fields; picking one addresses its
  `id` (Hubs picks "name (top)" and restyles that label only); picking a field adds a label.
- A Label row with no text source applies to every label of the matched nodes, so restyling needs no key.
- Rows are named by their text, with the location added ("name, top") only when two rows share a text; an empty
  row is "Label"; a row of kind Glyph is "Glyph".
- External label and Record stay separate: the element draws them by other rules (`xlabel`, `shapeTexts`).

### 7.5 Vary by data (`BindingPopover`)

One page, opened as a pop-out of its own beside what it opened from (Input rules, "Nesting" and "Link dialog"). The field's type picks the starting mapping, as
today. Its pickers (field, palette, colors) are the one picker beside it.

| Sub-group                      | Settings                                                                                                                       |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| Main                           | by R12; mapping R8f (Range / Stops / Map); palette R10 or colors R15 (Range, Map); range min \| max (Range); stops R15 (Stops) |
| Map ("+")                      | map R15, otherwise (the bound setting's control), unmapped R8f                                                                 |
| Scale ("+", numeric fields)    | scale R9, domain min \| max, clamp R7, reverse R7, midpoint, exponent, bins R5                                                 |
| Overflow ("+", numeric fields) | other, overflow R8, missing, choices R15, format R9, hidden R15                                                                |

## 8. Sections for long value lists

An app table beside `optionGlyphs`, keyed by value id, read from the element's descriptor options. `ValueListbox`
(behind a `sections` prop only v2 passes) shows "In this graph" first, then a section filter (R9 of section
names, defaulting to the current value's section), then that section's rows only: at most 12 rows at a time.
Search covers every section. The section order is the same in 2D and 3D. A test fails when a value is in no
section, a section passes 12, or a count differs from the element's descriptor. Lists of 12 or fewer get none.

| List              | Sections                                                                                                                     |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Node shape        | Basic (with none), Polygons, Rounded, Symbols, Round solids, Polyhedra, Prisms and pyramids; Models; replace shaders         |
| Plate shape       | the element's backdrop list, flat sections only                                                                              |
| Arrow             | Filled, Open, Bars and barbs, Strokes, Special                                                                               |
| Edge line pattern | Lines, Shapes, Waves, Slashes, Arrows                                                                                        |
| Palette           | Sequential, Categorical, Diverging                                                                                           |
| Shader gallery    | one list per target, built-in and custom alike, "New shader..." first, in `ShaderGallery`'s categories; never split by place |

## 9. Wireframe: the Everything node tab

`v` caret, `-` remove, `...` settings (`GLYPHS.more`), `+` add, `<>` Switch to, `S` the Size field's letter.

```
+------------------------------------------+
| (header unchanged)                       |
| v Fill                                 + |
| <> Solid  [o 6366F1     100%]    -  ...  |
| Text                                   + |
| v Shape                                + |
| Size      [S 1.0        ]        -  ...  |
| <> Basic shape [Rectangle v]     -  ...  |
| Border                                 + |
|==========================================|
| Visibility                             + |
| Effects                                + |
+------------------------------------------+
```

Empty headers are `ControlSection`'s empty state; the double rule is the separator between the two groups.

## 10. Build

### 10.1 Components

Reused: every component named here, `style/row.ts` writes and `session.transaction`. The v2 components, each the
one place its pattern is drawn: `PlusList` (every "+" list: sections, popover sub-groups, item lists),
`ThingLine` (every row and line), `MemberMenu` (Switch to, families and kind groups), `ValueButton` (every value
list's main control), `ItemListEditor` (the one list editor), `LabelFieldLine` (add, unset by removing the key
from the layer's `labelStyle` object, merge with `mergeLabelStyle` semantics, vary slot per 7.3),
`SettingsPopout` `actions`, `AddButton` `groups`, `ValueListbox` `sections`, the home table. Deleted: SwitchTo,
AddItemButton, ListGroup's ActionIcon, WordsStrip, ReplacePreset, SwatchStrip. Long sections separate by kind
with always-open legends; nothing collapses below section level. Shared-component changes are props only v2
passes, so the flag-off panel is unchanged. `COMBINE_WORDS` is `words.ts`'s; `BindingPopover.tsx`'s copy goes.

### 10.2 graphty-element changes

Proposed at the start, each its own pull request:

| Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Size                   |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| **Exclusion data**, three pull requests. (1) Families: `family` defined in the catalog, members as channel sets or shader places (`place: "replace"`), with thing-wide channels. (2) Precedence: `excludes: { code, winner, loser, scope }`, reconciled with `modifies`, `follows` and `off`; `scope: "layer"` means both set on one layer and one wins (`x-size-labelfit`), `scope: "value"` means a value disables an option (`x-bend-arc`). (3) `appliesWhen: { channel, values } \| { view }`. The codes here are proposed names. Until (1) lands, v2 shows today's KindSwitch; until (2) and (3), nothing dims | LARGE                  |
| **Off fields**: a dedicated boolean per switchable thing (as `LabelStyle.enabled`), so Off never overwrites width or opacity and a typed 0 stays 0                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | SMALL-MEDIUM, additive |
| **Caps as facts**: the arrow stack cap exported (`session.styles.canAdd(layer, use)` or a descriptor `max`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | SMALL, additive        |
| **Location descriptor** (`{ row, column, inside }` per `LabelLocation`), for R2                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | SMALL, additive        |
| **`drawnBy`** on `LabelStyleFieldDescriptor`: which label kinds draw each field                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | SMALL, additive        |
| **Per-field label encoding** (`encode` on a `labelStyle` field), so every label line can vary by data                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | MEDIUM                 |
| **Annotation units** in graph units                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | SMALL, additive        |
| **List-valued labels** (`node.labels` / `edge.labels`, 7.4) with rendering, batching, save format and API report; required before v2 leaves its flag                                                                                                                                                                                                                                                                                                                                                                                                                                                                | LARGE                  |

Made since, on the style panel branch:

- `drawnWhen` with `channelDrawn` / `labelFieldDrawn`, and a shader's `views`: the facts behind every setting
  hidden in one view and every dimmed line. `config.inEffect("viewRotation")` answers `setting.notIn3d`. The
  raised edge (`node.raisedBorder*`), the node underlay and overlay (Plate) and the edge overlay (Outline, Over
  line) are drawn in the 2D view only; the Under line (`edge.outline*`) draws in both views.
- `needs` and `start` (the values "+" writes), `modifies`, declared defaults and `suggestedMax`, the
  `catalog.shaders` filter by place, `labelFieldOf` for every text kind, shader parameter and list item
  addresses, a base look without off values, record field placement (a field with no point sits one line below
  the one before), list-valued labels with `styles.newLabelId`, and render fixes.
- Removed: the node outline (`node.outline`, `node.outlineWidth` and `behavior.node.outlineWidth`; a graphty-
  written file's border color reads back as a border, E309); the `node.halo*` channels, folded into the ring
  (`node.outerBorder*`), with a saved halo read as a ring; the group outline family (no group shader place, no
  outline pass, no presets; E422).
- Kept, with the recorded reason: `node.zIndex`, `node.drawOrder` and the `node.group*` channels still draw,
  because graph-io writes them (yEd and Cytoscape imports) and the node renderers read `node.zIndex` for draw
  order; they have no line in the panel (E420, E422).
- New: the glow's default color is yellow (E670); the default label size is 1 (E671); `edge.route` gains
  "bundled", force-directed edge bundling (edges subdivided and drawn toward compatible neighbors), which the
  Route value list offers as Bundling.

Still to land, from the style grouping study (`ia-design.md`, section 5): (fix 1) one channel family for the
edge casing, `edge.band*` and `edge.underlay*` folded into `edge.outline*`; (fix 2) edge tooltips; (fix 4)
`node.marker`, which nothing draws, removed.

### 10.3 Home table and its test

Built at test time from `CHANNEL_DESCRIPTORS`, the label style descriptors and the graph config keys; each entry
has one home: panel (section, thing, sub-group), graph settings, Layout panel, alias, or not offered (the
element's code, or an owner removal with its ledger entry). `__tests__/v2-homes.test.ts` fails on any entry with
two homes, and checks that every family member's popover reaches every thing-wide channel;
`__tests__/v2-inventory.real-element.test.tsx` fails on any entry with no home, counts only a normal visible
control as a home, covers every label field and every enum option, and fails on any panel entry not traceable
to the owner, graphty-element or graph-io. `PARTS` and coverage strings are not homes.
`__tests__/owner-forbidden.real-element.test.tsx` fails when anything the owner removed comes back.

### 10.4 Folders and several layers

As `FolderPanel.tsx` / `MultiRowPanel.tsx` (`ctx.many`, `writeIn`): differing values show the "Layer" palette.

### 10.5 Feature flag

- One flag, `style-panel-v2` ("Style panel v2"), a row in graphty-element's `src/features/registry.ts` with its
  tracking issue and `since` date, commented as the graphty app's UI only like `node-models`. `FeatureId` is a
  public union: rebuild and commit the API report.
- Gate `stylePanelV2On(session)` in `graphty/src/workspace/features.ts`: `style-panel-v2` AND `file-styles`.
- Switch points: `RowStyle` in `style/StylePanel.tsx` draws v2, else `PartsPanel`, else today's sections; and
  `headerOf` / `bodyOf` in `inspector/Inspector.tsx`.
- Off by default; locally `?features=file-styles,style-panel-v2`.
- The `-features-on` projects run with `all`, so every existing test or story that renders the Style panel body or
  Graph settings with file-styles on (found by grep for `StylePanel`, `RowStyle`, `GraphSettings` and `Inspector`
  renders; the pull request lists them) declares `withoutFeatures(["style-panel-v2"])`. `SidebarControls.real-
element` runs flag off and on, so #8739 is enforced on v2.
- New tests under `style/__tests__/` use `withFeatures(["file-styles", "style-panel-v2"])`, real input, and
  assert on `session.styles.list()` and the page.

## 11. Shown sections

Every section is always shown, on every layer and in both views: an empty one as its header and "+", in
`ControlSection`'s empty state. There is no reader preference that hides empty sections and no "Add section"
bar.

## 12. Acceptance checks

1. Basic shape (star, size) -> a replace shader -> Basic shape keeps the row's name, place, height and Size row
   and brings back the star; after another row was selected, one undo does. Every family and kind row has the
   same Switch to on the row, and no popover has a Switch to strip.
2. Depth is panel, one popover, one picker; no tabs; no sub-group passes 10 lines; no menu passes 12 items.
3. Every value list over 12 shows at most 12 rows at a time; every catalog value is in one section.
4. Every "+" is on a section header, a list legend or a popover header, and is the only button there; a section
   collapses only from its caret; "..." or the link then "-", with "-" the right-most icon of every line; no control overlays
   another.
5. "Scene" and "World" never appear in the panel, Graph settings or any option name.
6. No pill, chip, badge, caption, count, sentence or default anywhere in the panel, popovers or lists, including
   a bound value and the list search placeholder (`SidebarControls` with the flag on).
7. Glyphs, list rows and pickers are today's; new glyphs only from section 6; no line carries a glyph or toggle
   the other lines lack, except the three section 6 allows (Switch to on family and kind rows, the link on a
   bound value, the scrub letter on a number field).
8. Every set value is visible in the panel or its thing's popover with a visible "-"; Off never changes another
   value.
9. Setting label color and size on a Hubs layer draws one label per node.
10. The Everything node tab stays within 26 marks; `v2-widths.test.ts` passes.
11. The home-table and inventory tests pass; owner-forbidden passes.
12. A folder and a multi-row selection open v2.
13. Flag off: the old panel draws and every test passes. Undo reverses each add, set, unset, switch, remove.
14. Every number field scrubs from its letter, steps 1 with the arrow keys and 10 with Shift, and has no
    stepper buttons.
15. Hovering a row changes nothing on the canvas; a fresh workspace draws labels at their set place.
16. Each tab has one Shader gallery, holding built-in and custom shaders alike, with no place choice; replace
    shaders are only in the Shape list.
17. A style drawn in one view only is hidden in the other (its row, line, option, kind, "+" item, shader and Find a
    setting result), and what the layer holds for it shows again after a switch back to its view.
18. The sidebar never scrolls sideways under a wheel with a horizontal delta; every style and label field
    changes the picture in each view its `drawnWhen` allows.
