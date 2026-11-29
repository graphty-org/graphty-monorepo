# Inventory: Style (graphty app)

Scope: the Style tab of the inspector (Node and Edge tabs, sections, property rows), by-data
mappings (vary by a value, palettes, ramps, groups), node shapes and models, fills and pictures,
edge lines and arrowheads, text (labels, tooltips, cards, badges), effects and shaders, which
elements a layer paints (its "Which nodes" rule, as far as the Style tab shows it), several layers
edited at once, the starting layers on calculated values (Everything, Selected, Hovered, Pinned),
the selection highlight, graph-wide look in Graph settings, the canvas legend (key card), and
what the file-styles experiment adds.

Paths are relative to the worktree root
(/home/apowers/Projects/graphty-monorepo/.worktrees/research-app-feature-coverage-map).
`S/` = graphty/src/workspace/style/, `W/` = graphty/src/workspace/, `E/` = graphty-element/src/.
"Browser tests" are vitest browser tests in the `real-element` project (Chromium through
Playwright, the real graphty-element, real clicks and keys), file names under `S/__tests__/`
unless a directory is given. `acceptance/routes.mjs` is the app's dry-run UAT (Playwright on the
built app); its feature names are quoted where they drive a feature. Storybook stories with play
functions also exist (S/StylePanel.stories.tsx, S/StyleTab.stories.tsx, S/PartsPanel.stories.tsx,
S/ShaderEditorDialog.stories.tsx) and run as story tests; they are not listed per feature.

## How the experiments and pull requests change this area

- **file-styles (flag)** is the biggest change. With it on, each kind's sections are drawn "by
  part of the drawing" (S/parts/parts.ts 53-401, S/parts/PartsPanel.tsx 100-160, switched in
  S/StylePanel.tsx 569-591): every one of graphty-element's 425 node and edge style channels
  except `node.marker` gets a home (a scripted comparison of S/words.ts CHANNEL_WORDS with
  parts.ts found none missing). With it off (master's default), about 315 channels that
  graphty-element itself gates behind the same flag (E/features/fileStyles.ts) are not offered,
  and S/coverage.ts marks some 250 of them "no row for it yet". The same flag adds Find a setting,
  per-part settings pages, the searchable value list, the rule line in words, and reading a
  file's styles on load.
- **cosmograph (flag)** adds Fade start, Fade end, Fade opacity and Blending to the edge Line
  section (S/words.ts 234-279).
- **source-steps, source-references (flags)**: no effect on this area.
- **PR 7325** (fix/6812-every-style-has-a-control) gives the classic panel (file-styles off) rows
  for halo shown, unlit, flat shading, size mode, size space, inner-line halo, mesh detail, edge
  color from node and strands, a new edge "Path" section (route, arc height), "Wrap" and
  "Visibility" pages in Label settings, and "Highlight color" in Graph settings. With file-styles
  on, the panel by part already places all of these, so the visible effect is mostly in Label
  settings and Graph settings.
- **PR 10588** (chart replaces shape) adds the channel `node.chartPlace` ("over" or "replace")
  in graphty-element but gives it no home in S/parts/parts.ts: element-only (see near-misses).
- **PR 1677** (graphty-element group) makes edge width a world length and adds a label `markup`
  switch; no Style tab control changes (the markup switch is element-only).
- Other open PRs (10531, 10427, 10393, 10284, 7799) do not touch this area.

---

## A. Opening the Style tab and which layer it edits

### style-tab-entry -- open a layer's look

- **What a user can do:** pick a row in the Style layers tree (Graph place) or click a node, and
  edit that layer's look on the inspector's Style tab. A new project opens with the Everything row
  selected on its Style tab.
- **How to reach it:** Graph place > Style layers tree > click a row > inspector > Style tab (tabs
  "Style", "Values", "Notes").
- **Availability:** master.
- **Code:** W/inspector/Inspector.tsx 412-414 (tabs), 944-1030 (`bodyOf`: which panel per row
  kind); S/StylePanel.tsx 52-74 (`defaultRow`), 115-144 (`StylePanel`), 197-220 (`TreeRowPanel`).
- **Limits/options:** a run that has painted nothing has no Style tab (Inspector.tsx 990); a
  filter step or a data source has none.
- **Browser tests:** SelectedLayer, StyleTab, StyleTreeStyle, FileLayers; acceptance/routes.mjs
  "Color every node from the Everything layer".

### style-node-edge-tabs -- Node and Edge tabs

- **What a user can do:** switch between styling the layer's nodes and its edges; the last tab
  stays open for the next layer that styles that kind.
- **How to reach it:** Style tab > "Node" / "Edge" tabs (tab list named "Style for"); arrows,
  Home and End move between them.
- **Availability:** master.
- **Code:** S/StylePanel.tsx 355-358, 379-558 (`RowStyle`), state `styleSide` 399-420.
- **Browser tests:** ConditionCards ("Node and Edge tabs: arrows, Home and End..."), StylePanel.

### style-kind-switch -- choose whether a layer styles nodes, edges or both

- **What a user can do:** turn "Style nodes" / "Style edges" on or off for a layer. A new edge
  part paints the edges between the layer's picked nodes. A layer keeps at least one kind (the
  last one is disabled, with the reason as a tooltip); across several layers the box reads mixed
  ("Style edges, on in 3 of 10 layers").
- **How to reach it:** Style tab > Node or Edge tab > "Style nodes" / "Style edges" checkbox.
- **Availability:** master.
- **Code:** S/StylePanel.tsx 155-187 (`rowKinds`), 603-647 (`KindSwitch`); S/cards.ts `writeKind`.
- **Browser tests:** MultiRowKinds, LayerFromSelectionEdges.

### style-locked-layer -- a locked layer is read-only

- **What a user can do:** see a locked layer's look without being able to change it; controls
  stay in the Tab order and say "This layer is locked".
- **How to reach it:** lock a row (Style layers tree > row menu > Lock/Unlock), then open it.
- **Availability:** master.
- **Code:** S/StylePanel.tsx 222-328 (`LockedGroup`); W/graph-place/commands.ts 260.
- **Browser tests:** RowKinds (locked rows skipped), BulkEdit; W/graph-place/**tests**/StyleTree.

### style-selection-edits-chosen-layer -- styling with something selected

- **What a user can do:** with a node, an edge or several selected, the Style tab edits the layer
  last opened (else Everything); it never makes a hidden layer for the selection.
- **How to reach it:** click a node on the canvas > inspector > Style tab.
- **Availability:** master.
- **Code:** S/StylePanel.tsx 649-665 (`SelectionRowStyle`); S/row.ts 934-950 (`selectedLayerRow`).
- **Browser tests:** SelectedLayer ("a node's Fill '+' styles the layer last opened..."),
  FocusAfterAdding.

### style-why-this-look -- why a node or edge looks as it does

- **What a user can do:** on a node's or edge's Style tab, read one line per layer that wins at
  least one property on it, highest first, and click a line to open that layer on the property.
- **How to reach it:** click a node or edge > Style tab > "Why this look" section > "Open layer
  <name>".
- **Availability:** master.
- **Code:** W/inspector/WhyThisLook.tsx 126-160; reads graphty-element `styles.explain()`.
- **Browser tests:** W/inspector/**tests**/WhyThisLook.real-element.test.tsx.

---

## B. Sections, property rows and how a value is set

### style-sections-classic -- the fixed sections (file-styles off)

- **What a user can do:** set properties grouped as: Nodes -- Shape, Visibility, Text, Fill,
  Shaders; Edges -- Visibility, Text, Line, Arrowheads, Shaders. A section the layer writes
  nothing in is a dimmed title with "+"; one it writes lists only what it sets.
- **How to reach it:** Style tab > Node or Edge tab.
- **Availability:** master (this is what users see without the file-styles flag); PR 7325 adds an
  edge "Path" section and more Shape and Line rows.
- **Code:** S/words.ts 166-232 (`SECTIONS`), 281-288 (`sectionsFor`); S/Section.tsx 131-420.
- **Browser tests:** Sections, PartsPanel ("with file styles off the node tab draws Shape,
  Visibility, Text, Fill and Shaders as today").

### style-sections-by-part -- sections by part of the drawing

- **What a user can do:** set properties grouped by the part a reader can point at. Nodes:
  Shape, Fill, Border, Text, Effects, Order and groups, Visibility, Shaders. Edges: Line, Ends,
  Text, Route, Effects, Visibility, Shaders. A section a layer writes in carries a dot. Fill and
  Effects are lists: one heading per paint or effect the layer sets, with a minus that removes
  the whole item. A section's common properties are offered by its "+"; the rest are drawn once
  set.
- **How to reach it:** Style tab > Node or Edge tab (flag on).
- **Availability:** flag:file-styles.
- **Code:** S/parts/parts.ts 53-401 (homes), 720-805 (`homeOf`, `partChannels`);
  S/parts/PartsPanel.tsx 51-160.
- **Browser tests:** PartsPanel, PartsPanelEdgesAndFind, PartsPanelPorted.

### style-part-settings-page -- every setting of a part

- **What a user can do:** open a part's (or a list item's) settings page listing every setting,
  set or not; an unset one is its name and "+" ("Add node shadow blur"). A text item's settings
  sit on named pages: Type, Box, Place, Wrap, View.
- **How to reach it:** sliders button on a section header or item heading > "<Node part>
  settings" pop-out.
- **Availability:** flag:file-styles.
- **Code:** S/parts/PartPage.tsx 197-259 (`ChannelLine`), 269-304 (`ItemSettings`), 314-329.
- **Browser tests:** PartsPanelEdgesAndFind ("Border's sliders page...", "the label's sliders
  page has Type, Box, Place, Wrap and View pages").

### style-find-setting -- search for a setting

- **What a user can do:** type in "Find a setting" to list every matching setting grouped by
  part, set ones with a minus and unset ones with "+"; it also finds drawing-program words
  ("stroke" for a border, "z-index", "typeface", "transparency"); each result says which other
  layers set it and opens one.
- **How to reach it:** search box at the top of the Style tab; "/" with focus in the panel (not in
  a text field, single-key shortcuts on).
- **Availability:** flag:file-styles.
- **Code:** S/parts/FindSetting.tsx 22-144; S/parts/find.ts; S/parts/aliases.ts 10-37;
  S/parts/PartsPanel.tsx 108-117.
- **Limits:** "/" is ignored when single-key shortcuts are off (Settings).
- **Browser tests:** PartsPanelEdgesAndFind (six tests on Find a setting).

### style-add-property -- add a property with "+"

- **What a user can do:** press a section's "+" ("Add to node shape"), pick a property; its line
  appears holding what the elements draw now and waits for a value. Nothing is written, and the
  key does not change, until a value is picked. Escape takes the waiting line back.
- **How to reach it:** Style tab > section header "+" > menu item.
- **Availability:** master.
- **Code:** S/Section.tsx 189-330, 767-860 (`AddButton`); S/row.ts ~600-632 (`startingValue`,
  `APP_STARTS`); S/PropertyRow.tsx 1189-1300 (`Field`, pending lines).
- **Limits:** with one property left the "+" adds it directly; Visibility offers "Hide" and "Show
  elements a layer beneath hides" (S/Section.tsx 79-96).
- **Browser tests:** PlusWaits, FocusAfterAdding, UnsetLine, PropertyRow.coverage.

### style-value-controls -- the value field of a property

- **What a user can do:** set a value with the control for its kind: a color box with hex,
  picker, opacity and swatches of the colors the document already uses; a number box (opacity as
  a percent, drag a name to scrub); a picture list for choices (shapes, patterns, arrows); a
  select for yes/no ("Shown/Hidden", "On/Off", "Straight/Curved"); a text box. With file-styles
  on, a choice opens a searchable list ("Search 53 shapes") that puts "In this graph" values first
  with their counts.
- **How to reach it:** any property line on the Style tab.
- **Availability:** master; searchable list flag:file-styles.
- **Code:** S/ValueField.tsx 131-457; S/PropertyRow.tsx 693-1020 (`fieldControl`, `ColorValue`,
  `NumberValue`, `TextValue`); S/StylePanel.tsx 81-95 (document colors);
  S/parts/ValueListbox.tsx; S/words.ts 333-345 (`TWO_WORDS`).
- **Browser tests:** ColorBox, StylePanel, PartsPanel ("the shape list is named Search 53 shapes
  ..."), OneLineRows.

### style-remove-property -- take a property off a layer

- **What a user can do:** remove a property with its minus, Delete or Backspace on a closed
  select or color chit, or by emptying a typed field and pressing Enter; focus lands on the next
  line.
- **How to reach it:** property line > minus button or keys.
- **Availability:** master.
- **Code:** S/PropertyRow.tsx 566-574 (`removeField`), 620-680 (`fieldKeyDown`, `removesField`);
  S/useFocusLine.ts.
- **Browser tests:** PropertyRows, PropertyRow.coverage, FocusAfterWriting, Sections ("keeps a
  layer whose last property is removed").

### style-undo-and-announce -- every change is one undo step, and is said

- **What a user can do:** undo any style change with Control+Z (named in the undo step, "Undid
  changing color"); each committed change is announced with how many elements it reaches ("Node
  color now orange, on 77 nodes").
- **How to reach it:** Control+Z / top bar Undo.
- **Availability:** master.
- **Code:** S/PropertyRow.tsx 295-312 (`reachWords`), 461-500 (`fieldWrite`).
- **Browser tests:** SpokenCommits, ColorBox, InspectorAfterUndo, FocusAfterWriting;
  acceptance/routes.mjs "Undo a color change".

### style-beneath-and-hidden-notes -- what lies beneath a layer

- **What a user can do:** see, on a property's tooltip and accessible description, what the
  layers beneath paint and when a shader or a layer above hides this one's value.
- **How to reach it:** hover a property line.
- **Availability:** master.
- **Code:** S/row.ts `beneathOf`, `hiddenByOf`; S/PropertyRow.tsx 1117-1188 (`fieldBreakdown`,
  `fieldNotes`); S/words.ts 1592 (`hiddenByWords`).
- **Limits:** the Style sidebar draws no sentences or pills (owner rule #8739); facts are in
  tooltips only (S/approved-controls.json).
- **Browser tests:** UnsetLine, CoveredClaim, SidebarControls.

---

## C. Node look

### node-shape -- shape and size

- **What a user can do:** pick one of 53 built-in shapes (box, sphere, cylinder, cone, capsule,
  torus, torus knot, polyhedra, 2D shapes ...), set Size, Width, Height, Depth, Scale with size,
  Wireframe (writes a low-detail mesh with it, one undo step). With file-styles: Corner, Planar,
  exact corner radius, corner fraction, polygon points and stretch, shape rotation, shape parts,
  mesh detail, Unlit, Flat shading, Size mode, Size space.
- **How to reach it:** Node tab > Shape > "+" > Shape / Size / ...; Shape value opens the shape
  list.
- **Availability:** master; extra settings flag:file-styles (and PR 7325 for the classic panel).
- **Code:** S/words.ts 166-188; S/parts/parts.ts 55-80; S/Section.tsx 530-590 (`WireframeRow`);
  S/shaderSlots.ts `writeWireframe`; E/catalog/shapes.ts 56-194.
- **Browser tests:** StylePanel ("Shape: the grid picks Octahedron, Delete removes it"),
  Wireframe, PartsPanel, PartsPanelPorted, PartsPanelEdgesAndFind ("size mode a layer sets...").

### node-models -- 3D models in place of a shape

- **What a user can do:** choose a 3D model for nodes from graphty-element's samples or the
  project's models; load a custom model from a file, a folder, a .zip, an address or a drop,
  with download progress and Cancel load; supply missing parts and textures, pick which file when
  ambiguous, check textures one by one ("All textures"); set Model settings: Up, Turn, Color (use
  node color), Fit, Center, Animation (clip, Playing/Still, Speed, Start, Pose slider), Sides,
  Light.
- **How to reach it:** Node tab > Shape > Shape value > "Model..." > Models pop-over > tile, or
  "Add custom model..." > "Load custom model" dialog; Model settings button on the Shape line.
  Also Main menu > "Add custom model..." (command `model.custom`).
- **Availability:** master.
- **Code:** S/ModelsPopover.tsx 122-270; S/CustomModelDialog.tsx 947-2118; S/ModelSettings.tsx
  166-473; S/PartsPopover.tsx 133-490; S/ModelProblems.tsx; S/ModelField.tsx; S/words.ts
  2139-2200 (`CUSTOM_MODEL`), 2441-2520; S/commands.ts 112.
- **Browser tests:** ModelsPopover, CustomModelDialog, CustomModelSetAndTextures,
  CustomModelTakeBack, ModelFormats, ModelParts, PartsWhichFile.

### node-fill-color -- fill color and opacity

- **What a user can do:** set a node's color and its opacity (in the color box's opacity field;
  its own line when it varies by a value).
- **How to reach it:** Node tab > Fill > "+" > Color (file-styles: Fill > Solid).
- **Availability:** master.
- **Code:** S/words.ts 191, 292-295 (`OPACITY_OF`); S/parts/parts.ts 104.
- **Browser tests:** ColorBox, UnsetLine, SpokenCommits; acceptance/routes.mjs "Color every node
  from a new layer with no condition".

### node-fill-picture -- a picture on nodes

- **What a user can do:** put a picture on nodes from the project's pictures, an address,
  "Choose picture" or a drop; a 3D model dropped there offers "Use as model".
- **How to reach it:** Node tab > Fill > "+" > Picture > Picture pop-over.
- **Availability:** master.
- **Code:** S/PicturePopover.tsx 83-370; S/Section.tsx 92-95.
- **Browser tests:** Picture, CustomModelTakeBack.

### node-fill-paints -- gradients, images, pies, stripes and charts

- **What a user can do:** add more fill paints, one heading each: Gradient (kind, stops in a
  gradient editor, direction, center, radius), Image (address, fit, and 14 more settings:
  fallback, size, position, offset, repeat, clip, smoothing, auto size, opacity, aspect), Pie
  (colors, sizes, opacities, radius, hole, rotation, fit box, offset), Stripes (colors, sizes,
  direction ...), Chart (kind bar / stacked bar / line / box / cells, values, colors, min, max,
  horizontal, size, offsets, margin, gap, line width, border, background).
- **How to reach it:** Node tab > Fill > "+" > Gradient / Image / Pie / Stripes / Chart.
- **Availability:** flag:file-styles.
- **Code:** S/parts/parts.ts 99-176; S/parts/GradientRow.tsx 1-140.
- **Limits:** pie and chart values are typed as space-separated lists; the chart is drawn over
  the shape (PR 10588's "replace the shape" has no control).
- **Browser tests:** PartsPanel ("Fill lists one row per paint and the gradient row shows its
  stops", "editing a gradient stop keeps every color's transparency..."); none for image, pie,
  stripes or chart.

### node-border -- borders, rings, raised edge, outline, inner lines

- **What a user can do:** set a border (color, opacity, width, style, position, width on screen,
  wave amplitude and period), extra rings (count, color, width, opacity, style, offset), a raised
  edge (width, light and dark colors), an outline (color, width) and inner shape lines (width,
  halo). Without file-styles only Outline and Outline width are offered, under Shape.
- **How to reach it:** Node tab > Border > "+" (classic: Shape > "+" > Outline).
- **Availability:** flag:file-styles (Outline alone on master).
- **Code:** S/parts/parts.ts 177-221; S/words.ts 166-188.
- **Browser tests:** PartsPanel ("typing a border color paints the node's border", "a folder's
  panel writes a border color..."), PartsPanelEdgesAndFind (ring count).

### node-effects -- glow, halo, drop shadow, underlay, overlay

- **What a user can do:** add Glow (color, strength), Halo (color, size, opacity, shown), and with
  file-styles Drop shadow (color, opacity, blur, offset), Underlay and Overlay (color, opacity,
  padding, shape, corner radius). The Shaders gallery search also finds these as option tiles.
- **How to reach it:** classic: Node tab > Shape > "+" > Glow / Halo; by part: Effects > "+".
- **Availability:** master (Glow, Halo); flag:file-styles (shadow, underlay, overlay).
- **Code:** S/words.ts 166-188; S/parts/parts.ts 331-377; S/Section.tsx 30-41 (`OPTION_CHANNELS`).
- **Browser tests:** Shaders ("Shape '+' then Glow adds a Glow row..."), PartsPanel ("removing the
  drop shadow row removes all five shadow channels", "Effects' + offers whole effects...").

### node-order-groups -- draw order and group boxes

- **What a user can do:** set Stacking (z-index), Draw order and On top; size a group drawn round
  its members (padding, padding ratio, min width and height with bias, include labels).
- **How to reach it:** Node tab > Order and groups > "+".
- **Availability:** flag:file-styles.
- **Code:** S/parts/parts.ts 378-398.
- **Browser tests:** PartsPanel ("a layer that sets only draw order shows the dot...").

### style-visibility -- hide or show nodes and edges

- **What a user can do:** hide what a layer picks, or show elements a layer beneath hides.
- **How to reach it:** Node or Edge tab > Visibility > "+" > Hide / Show elements a layer beneath
  hides.
- **Availability:** master.
- **Code:** S/Section.tsx 79-96; S/words.ts 189, 195.
- **Limits:** a node left out of every shown layer is hidden (no special layers rule).
- **Browser tests:** StylePanel, PartsPanel ("Hide in Visibility hides the layer's nodes"),
  NoSpecialLayers.

---

## D. Edge look

### edge-line -- color, width, pattern, curve

- **What a user can do:** set edge Color, Opacity, Width, Pattern (solid, dot, star, box, dash,
  diamond, dash-dot, sine wave, zigzag, double, slashes, arrow patterns), Pattern count, Dash
  motion, Curved, Taper, Source taper, Lift, Band (color, width, opacity). With file-styles also
  Color from node, Min screen width, Draw order, wave amplitude and period, dash length, gap and
  array, Gradient, Strands and Outline.
- **How to reach it:** Edge tab > Line > "+".
- **Availability:** master; extras flag:file-styles (and PR 7325: color from node, strands).
- **Code:** S/words.ts 196-217; S/parts/parts.ts 403-442; E/catalog/shapes.ts 269-330.
- **Browser tests:** StylePanel, PartsPanelEdgesAndFind, LayerFromSelectionEdges;
  acceptance/routes.mjs "Style the ties of one kind apart from the people".

### edge-long-fade-blending -- fade long edges and blend them

- **What a user can do:** fade an edge toward its middle by length (Fade start, Fade end, Fade
  opacity) and turn additive Blending on.
- **How to reach it:** Edge tab > Line > "+" > Fade end / Blending.
- **Availability:** flag:cosmograph.
- **Code:** S/words.ts 234-279; S/parts/parts.ts 424-428; W/features.ts.
- **Browser tests:** W/**tests**/CosmographFlag.real-element.test.tsx; PartsPanelEdgesAndFind
  checks only that Find a setting hides them with the flag off.

### edge-arrowheads -- arrowheads at either end

- **What a user can do:** pick a Target end and a Source end from about 40 arrow kinds (normal,
  inverted, dot, tee, diamond, crow, vee, box, half and open forms, image ...), with size, color
  and opacity. With file-styles also width, side, outline width, position, fill color, image,
  gap, stack, and Middle target / Middle source ends; both ends show together.
- **How to reach it:** Edge tab > Arrowheads (by part: Ends) > "+".
- **Availability:** master; extras flag:file-styles.
- **Code:** S/words.ts 217-230; S/Section.tsx 98-113 (undirected refusal); S/parts/parts.ts
  444-517; E/catalog/shapes.ts 195-268.
- **Limits:** on an undirected graph the "+" is disabled: "Not available: undirected graph".
- **Browser tests:** PartsPanelEdgesAndFind ("both arrow ends show together, each with its size",
  "an arrowhead's picture sits inside its value button").

### edge-route -- how an edge runs

- **What a user can do:** set route, arc height, bends and bend curve, source and target ports,
  fanned and fan spacing, arc radius, node gaps; and edge bundling (support model, spring length
  and constant, repulsion, central gravity, unit, scale).
- **How to reach it:** Edge tab > Route > "+" (classic panel with PR 7325: Path > "+").
- **Availability:** flag:file-styles; pr:7325 (route and arc height only, classic panel).
- **Code:** S/parts/parts.ts 639-676.
- **Browser tests:** PartsPanelEdgesAndFind ("a file's bends and ports show in Route...").

### edge-effects -- underlay and overlay

- **What a user can do:** add an Underlay or Overlay band to edges (color, opacity, padding).
- **How to reach it:** Edge tab > Effects > "+".
- **Availability:** flag:file-styles.
- **Code:** S/parts/parts.ts 677-692.
- **Browser tests:** none.

---

## E. Text

### style-text-entries -- labels, tooltips and end captions

- **What a user can do:** add a Label, a Card or a Tooltip to nodes; a Label, "Label at target
  end" or "Label at source end" to edges. Each takes its words from a value of the data or from
  "Fixed text" (with inline tags `<bold>`, `<italic>`, `<color='red'>`, `<size='24'>`,
  `<font='serif'>`, `<bg='yellow'>`), plus a Look (Default, Card, Dark, Pill, Callout; "edited"
  when a field differs), a Size that can vary by a value, and a Position (top, top-right, right,
  bottom-right, bottom, bottom-left, left, top-left, center, automatic).
- **How to reach it:** Node or Edge tab > Text > "+" > Label / Card / Tooltip; the entry's own "+"
  adds Look, Size, Position.
- **Availability:** master.
- **Code:** S/LabelSection.tsx 36-73, 136-430, 509-560 (`SourcePicker`), 629-690, 692-918
  (`TextEntry`); S/words.ts 110-157 (`TEXT_KINDS`); E/catalog/label-looks.ts 34-70.
- **Browser tests:** Labels, StyleTab ("a Label entry picked from Text's + binds the label..."),
  Tooltip, NamesAndRules; acceptance/routes.mjs "Put every node's name on the drawing".

### style-label-settings -- a label's full look

- **What a user can do:** open a text entry's settings: Type (text color, background, font, weight,
  alignment, size, size in, line height), Box (padding, corners, border width and color, panel
  shadow, close button, margins, gradient with shape, direction and colors), Letters (outline,
  shadow), Placement (offset, pointer with side, width, length, offset, curve; draw over the
  graph; keep in view; clicking picks the node), Motion and distance (animation none, pulse,
  bounce, shake, glow, fill; speed; fade with distance). PR 7325 adds Wrap and Visibility pages.
  Text color, background and size vary by a value.
- **How to reach it:** Text entry > settings button > "<Label> settings" pop-out.
- **Availability:** master; Wrap and Visibility pr:7325.
- **Code:** S/LabelSettings.tsx 60-195 (field groups), 196-722; S/LabelSection.tsx 790-830.
- **Limits:** fonts are only the generic families Sans serif, Serif, Monospace (LabelSettings.tsx
  60-65).
- **Browser tests:** Labels ("a font edit reads edited and its reset clears it").

### style-label-badges -- badges on labels

- **What a user can do:** turn a label into a badge: Notification, Label, Success, Warning,
  Danger, Count, Icon, Progress or Dot, with an icon and its side, a progress value, "Shorten
  large numbers", "Largest number shown" and the suffix after a shortened number.
- **How to reach it:** Text entry > settings > Badge group.
- **Availability:** master.
- **Code:** S/LabelSettings.tsx 75-85, 180-194; S/coverage.ts LABEL_FIELD_HOMES (badge fields).
- **Browser tests:** none drives a badge.

### style-label-card -- a card of several lines

- **What a user can do:** add a Card label: a white rounded panel whose rows each hold words and
  one value from the data (bold or not), with "Add card row"; a line written by hand is kept and
  shown as written; rows move and go.
- **How to reach it:** Text > "+" > Card; Card contents in its settings.
- **Availability:** master.
- **Code:** S/LabelCard.tsx 49-315; S/cardLook.ts 8-31; S/LabelSection.tsx 186, 218.
- **Browser tests:** LabelCard.

### style-text-extended -- external labels, glyphs, records, per-field label channels

- **What a user can do:** add an External label (with its own style, location, offsets, align,
  color, font), a Glyph (font, size, weight, color), a Record (shape texts, label table), fit the
  node to its label (padding, square, rounding, image), set each label field per node from the
  label's settings pages (Type, Box, Place, Wrap, View: letter size, outline, border, image,
  offsets, shifts, rotation, wrap rules, max lines, smallest size on screen), edge tooltips, and
  edge end-caption fields (letter size, font, weight, opacity, distance, rotation, offsets).
- **How to reach it:** Node or Edge tab > Text > "+" or the Text part's settings page.
- **Availability:** flag:file-styles.
- **Code:** S/parts/parts.ts 222-330, 518-638.
- **Browser tests:** PartsPanelEdgesAndFind ("the label's sliders page has Type, Box, Place, Wrap
  and View pages"), PartsPanel ("a label size set with no label words still has its line").

### graph-label-behavior -- graph-wide label rules

- **What a user can do:** hide overlapping labels and move labels off nodes and edges for the
  whole graph.
- **How to reach it:** Graph place > Graph row (nothing selected) > Graph settings > Labels.
- **Availability:** master.
- **Code:** W/inspector/GraphSettings.tsx 187-202.
- **Browser tests:** W/inspector/**tests**/GraphSettings ("turns the declutter rule on and back
  off...").

---

## F. By-data mappings (vary by a value)

### style-vary-by -- make a property follow a value

- **What a user can do:** make any color, number, choice or text property follow a value: a data
  column, an algorithm result (rank, percentile, community), or a structure value (degree). The
  list shows In use, Used elsewhere, Data and one group per run; values the property cannot take
  fold into one row that lists each with its reason. "Fixed" keeps a plain value.
- **How to reach it:** link glyph beside a property ("Node color by attribute"), or "=" typed in a
  number field.
- **Availability:** master.
- **Code:** S/PropertyRow.tsx 1415-1610 (`VarySlot`, `VaryButton`); S/ValuePicker.tsx 300-412;
  S/words.ts 361-380 (`takesBinding`, `bindLabel`), 918-1006 (value names).
- **Limits:** yes/no properties (show, wireframe, curved, blending), label looks and shaders do not
  vary (S/coverage.ts 552-590 `NO_VARY`); opacity varies from its color's settings pop-out.
- **Browser tests:** ValuePicker, Lists, BindingPopover, SpokenCommits; acceptance/routes.mjs "Size
  every node by a number column".

### style-binding-categories -- one value per category

- **What a user can do:** for a property following a category: pick a categorical palette (Eight
  distinct colors, Seven bright colors, Nine soft colors, Eight pale colors, Five strong colors,
  Nineteen contrasting colors ...); decide what happens past the palette ("More values than
  colors": Fold into Other, Repeat colors and change shape (nodes) or pattern (edges), Extend the
  palette); use the values as colors; and in the group list search, sort, fold small groups into
  Other under a count, rename a group (F2), hide a group, set one group's value, "Select these N",
  "New layer for <value>", "Set properties for <value>", Clear.
- **How to reach it:** bound field's pill > binding pop-over > group list and row "... actions".
- **Availability:** master.
- **Code:** S/BindingPopover.tsx 38-55 (`OVERFLOW_WORDS`), 175-330, 383-510, 581-640; S/Groups.tsx
  335-410, 556-630, 817-900 (`GroupActionsCell`), 1003-1086 (`GroupListTools`); S/words.ts 876-905
  (palette names).
- **Browser tests:** BindingPopoverPaths, Groups, PopoversAndPickers, LayerAndHeldGroups;
  acceptance/routes.mjs "Give each value of a category its own color", "Open a GraphML file and
  color two values of a category".

### style-binding-ramp -- a range of values

- **What a user can do:** for a property following a number: drag the ramp's ends (Values from /
  to), choose a scale (Linear, Logarithmic, Negative logarithmic, Square root, Power, Equal bins,
  Equal counts, One color per value, As written), a sequential or diverging palette (Purple to
  yellow, Shades of blue, Red to blue ...) with a midpoint, Reverse, "Fit to the data", "Clamp
  outliers" at two percentiles, Steps (2 to 12) with each step's "Select these" and "New layer
  for", "One color per value" for up to 24 distinct numbers, and a color for No value. Sizes and
  other numbers get a Range (from, to). No value: Leave as is / Use one value. A number can
  Replace, Multiply or Add to what the layers beneath paint.
- **How to reach it:** bound field's pill > binding pop-over.
- **Availability:** master.
- **Code:** S/BindingPopover.tsx 323-380 (`CombineField`), 742-956 (`Ramp`), 957-1022 (`Clamp`),
  1023-1090 (`ValueRow`), 1115-1172 (`Range`), 1173-1225 (`NoValue`); S/words.ts 1311-1322.
- **Limits:** a plain (unbound) number keeps a Multiply/Add mode it already has (shown as an "x"
  or "+" prefix) but has no control to choose one.
- **Browser tests:** BindingRamp, BindingPopover, BindingPopoverPaths, ValuePopovers,
  PopoversAndPickers.

### style-binding-other-kinds -- shapes, patterns, arrows and words by a value

- **What a user can do:** make a shape, edge pattern, arrow kind or label words follow a value,
  stepping through the property's own list of choices.
- **How to reach it:** link glyph on the Shape, Pattern, Target end ... line.
- **Availability:** master.
- **Code:** S/row.ts (`propose`, Vary by Layer starts); S/coverage.ts COLOR_BRANCHES (row.ts
  entry).
- **Browser tests:** BulkPilot ("copies a varied fill and shape into every group layer"), BulkVary.

### style-stop-varying -- back to one value

- **What a user can do:** stop a property following a value; it keeps the value it drew.
- **How to reach it:** binding pop-over > "Fixed" choice, or the vary list's fixed row.
- **Availability:** master.
- **Code:** S/PropertyRow.tsx 1022-1070 (`varySlotOf`), 1548-1555.
- **Browser tests:** FocusAfterWriting ("Control+Z after Stop varying...").

### style-group-row -- style one group of an algorithm result

- **What a user can do:** open one community or group of a run and set any property the run
  varies for that group alone, plus "+ Set another property".
- **How to reach it:** Style layers tree > a run's group row > Style tab; or a group's
  "Set properties for <value>".
- **Availability:** master.
- **Code:** S/StylePanel.tsx 756-824 (`GroupStyle`); S/Groups.tsx 1361-1616 (`GroupDetail`).
- **Browser tests:** Groups ("a group's detail sets a shape for that group alone..."), BulkPilot;
  acceptance/routes.mjs "Find communities, then color the one holding a named node".

---

## G. Layers: what a layer paints, many layers at once, starting layers

### style-which-elements -- which nodes or edges a layer paints

- **What a user can do:** read a layer's rule as one line ("class is Tool or Input", "Which nodes,
  11 of 77"), and change it: one layer opens the selection editor from its "Style Nodes..." /
  "Style Edges..." line; several layers share condition cards. Cards: number (range slider over a
  histogram, or the top/bottom N or percent), date (before, after, between), category (counted
  checklist with the colors drawn now), yes/no, text (contains, starts with, ends with, is
  exactly), data source, has a value / no value, and for edges "Ends: both/either in this layer's
  nodes". "+ Add a condition" lists Data, Results, Structure, Added, Relative to (Is in, Within
  hops of, Neighbors of selection, Connected to, Downstream of, Upstream of, While ... has nodes)
  and On the canvas (Selected, Hovered, Pinned, Outside the time window).
- **How to reach it:** Style tab > Node or Edge tab > Which nodes / Style Nodes... line.
- **Availability:** master; the one-line rule summary flag:file-styles.
- **Code:** S/WhichPicker.tsx 375-520 (`WhichPicker`, `WhichRow`), 732-1100 (`Cards`), 1286-1680
  (`AddCondition`), 2462-3600 (card bodies); S/cards.ts 470-625; S/parts/ruleLine.ts 1-40;
  W/selection/values.ts 400-475 (picker sections, `STATE_WORDS` 59-65); W/selection/StyleOpenLine.tsx.
- **Limits:** no edge is hovered or pinned (values.ts 466-474). The selection editor itself is
  inventoried with the selection area.
- **Browser tests:** ConditionCards, ConditionCardKeys, ConditionLists, NumberCard, DateCard,
  CardFocus, LayerPanel, LayerPanelBehavior, LayerPanelWords, WhichPicker.coverage, CoveredClaim,
  NamesAndRules, UnknownAlgorithmStep; acceptance/routes.mjs "Color the nodes whose name contains
  some letters", "... starts with ...", "... that meet two conditions at once", "... at or over a
  number", "Style the ties at or over a number apart from the people".

### style-layer-from-selection -- make a layer of what is selected

- **What a user can do:** select nodes or edges (Shift-click, a find) and make a layer of exactly
  them; its Style tab opens; a neighborhood's layer also styles the edges among its nodes.
- **How to reach it:** canvas right-click menu or command "New layer from selection".
- **Availability:** master.
- **Code:** S/commands.ts 164-186; W/canvas/CanvasMenu.tsx.
- **Browser tests:** FindToRule, LayerFromSelectionEdges.

### style-layer-tree -- manage style layers

- **What a user can do:** add a layer, rename, duplicate, move to a folder, show/hide, lock/unlock,
  ungroup, delete, "Select what it paints", reorder (drag), and open a run's settings.
- **How to reach it:** Graph place > Style layers tree > "+" and a row's "..." menu (also the
  inspector header's "...").
- **Availability:** master. (Owned by the graph-place area; listed for completeness.)
- **Code:** W/graph-place/commands.ts 140-300, 380; W/graph-place/RowMenu.tsx; W/graph-place/StyleTree.tsx.
- **Browser tests:** W/graph-place/**tests**/StyleTree, StyleTreeRows, HiddenLayer, MultiSelect;
  acceptance/routes.mjs ("+ beside Style layers, then Layer").

### style-bulk-edit -- edit several layers or a folder at once

- **What a user can do:** select several rows (or a folder, through nested folders) and edit them
  together: a field holds the shared value or "Mixed"; a write reaches the rows that already set
  the property (all when none does) as one undo step, with a receipt ("Fill: 5 changed, 1 left
  unset, 1 locked skipped"), "Also set those N" and Undo; turn nodes or edges on or off for all;
  "Vary by Layer" gives each layer its own value in list order (or a palette's colors).
- **How to reach it:** Style layers tree > Shift/Control-click several rows, or click a folder >
  inspector.
- **Availability:** master.
- **Code:** S/MultiRowPanel.tsx 1-479; S/FolderPanel.tsx 15-27; S/BulkBinding.tsx 1-219;
  S/PropertyRow.tsx 180-290 (`breakdownWords`, `Receipt`), 500-560 (`useBulkWrites`).
- **Browser tests:** BulkEdit, BulkVary, BulkPilot, MultiRowKinds, RowKinds, VaryByLayer,
  LayerAndHeldGroups, InspectorAfterUndo, PartsPanel ("a folder's panel writes a border color to
  every layer in it"); acceptance/routes.mjs "Change the shape of every cluster at once, keeping
  their colors".

### style-starting-layers -- Everything, Selected, Hovered, Pinned as ordinary layers

- **What a user can do:** a new project starts with ordinary, editable layers on calculated
  values: Everything, Pinned (a halo ring on dragged/pinned nodes), Selected (a halo), Hovered, and
  Timeline Hidden (outside the time window). Each can be restyled, given conditions, moved or
  deleted like any layer; shaders can be put on Selected and Hovered.
- **How to reach it:** Style layers tree > the row > Style tab.
- **Availability:** master.
- **Code:** E/session/styles/rows.ts 330-420; W/Workspace.tsx 168-172.
- **Limits:** CLAUDE.md "no special layers"; exceptions in graphty/special-layers-baseline.json.
- **Browser tests:** NoSpecialLayers, PinnedLook, StylePanelPolish ("edits Everything's selection
  like any layer's"), GroupOutlines ("the Shockwave on Selected...", "Satellites on Hovered...").

### style-selection-highlight -- the highlight a selection is drawn with

- **What a user can do:** set the color, opacity and size of the halo on selected nodes and the
  band on selected edges.
- **How to reach it:** Style layers tree > Selection row > Style tab > Highlight: Nodes, Edges.
- **Availability:** master (PR 7325 adds a graph-wide "Highlight color" in Graph settings).
- **Code:** S/StylePanel.tsx 667-754 (`SelectionStyle`).
- **Browser tests:** StyleTab ("the Selection row's highlight on the real element").

### style-run-layers -- style an algorithm result's layers

- **What a user can do:** open a run's row and edit the layers that paint its result with the same
  Style tab.
- **How to reach it:** Style layers tree > a run row (measure or run) > Style tab.
- **Availability:** master.
- **Code:** S/StylePanel.tsx 63-68; W/inspector/Inspector.tsx 984-992.
- **Browser tests:** StyleTreeStyle; acceptance/routes.mjs "Narrow a community run's colors to the
  nodes meeting a condition".

---

## H. Shaders

### style-shaders -- add visual effects from the gallery

- **What a user can do:** add shaders to nodes, edges or group outlines from one gallery (search,
  origin filter, tiles showing picture, name, where it draws, whether it animates, its cost and
  light): Glass, Foil, Halftone, Hologram, Fire, Shockwave, Satellites, Sticker, Hull and many
  more. Rows reorder by drag, Alt+Up/Down or the context menu (Copy code, Duplicate and edit, Move
  up, Move down, Remove); a row's settings set its parameters, and a parameter marked "varies" can
  follow a data value or a clock; a group outline has a Group by line (one outline per value).
  A row says when its shader draws nothing now (held, failed, turned off by the frame guard).
- **How to reach it:** Node or Edge tab > Shaders > "+" > gallery; row settings button; right-click
  a row. Command "Add Shader...".
- **Availability:** master.
- **Code:** S/Section.tsx 592-728 (`ShadersSection`); S/ShaderGallery.tsx 214-531; S/ShaderRow.tsx
  104-513; S/ShaderParams.tsx; S/ShaderParamRows.tsx; S/commands.ts 128.
- **Browser tests:** Shaders, ShaderRows, ShaderSettings, GalleryPictures, GroupOutlines.

### style-shader-editor -- write or paste a shader

- **What a user can do:** write a new shader or edit a copy: choose where it draws, Name, Reach,
  Minimum size, parameters, the code body (or Full text); problems are listed and point at the
  line or field; Add puts it on the layer as one undo step; drafts survive closing; Control+V on
  the Shaders section opens the dialog with the clipboard's text; delete a project shader from the
  gallery.
- **How to reach it:** Shaders gallery > "New shader..."; row menu > Duplicate and edit;
  Control+V with focus in the Shaders section.
- **Availability:** master.
- **Code:** S/ShaderEditorDialog.tsx 478-1207; S/ShaderCodeEditor.tsx; S/Section.tsx 730-765
  (`pasteKey`).
- **Browser tests:** ShaderEditorDialog, ShaderEditorNoChunk, ShaderEditorProblems,
  shader-save-carries-text.

### graph-look-settings -- background, lighting, render quality

- **What a user can do:** with nothing selected, set the graph's Background (a color, an image and
  a shader, stacked, each once), Lighting, "Same size at any depth", shader Quality (Auto, Low,
  Medium, High) and Motion (System, On, Off), and run or copy held shaders.
- **How to reach it:** Graph place > graph row > Graph settings (Style tab of the graph).
- **Availability:** master.
- **Code:** W/inspector/GraphSettings.tsx 105-215, 218-420; W/settings/ShaderSettings.tsx 60-330.
- **Limits:** Lighting and Same size at any depth are hidden in 2D.
- **Browser tests:** W/inspector/**tests**/GraphSettings (7 tests).

---

## I. Legend (key card)

### style-legend -- the canvas key

- **What a user can do:** show or hide a read-only key over the canvas, one section per property
  a layer varies by data ("<Property>: <layer>", the winning layer first): a ramp for numbers, a
  list of swatches, shapes, models and pictures (named as the Style tab names them) for
  categories, a run's highlight as one line, which elements it covers, and "N more below" when it
  scrolls. Values follow the reader's number format. The key is also carried into exported images
  and reports.
- **How to reach it:** toolbar "Legend" button, or key L.
- **Availability:** master.
- **Code:** W/canvas/LegendCard.tsx 280-365; W/canvas/legendSections.ts; W/canvas/legendWords.ts;
  W/canvas/CanvasOverlays.tsx 354-433; W/toolbar/commands.ts 268-281; W/export/ReportOutput.tsx 99-139.
- **Limits:** read-only (no click to select or filter, no editing titles, no moving it); hidden
  while a workspace page is open; no sentence on what a higher value means and no bound size range
  (graphty-element does not publish them, #912).
- **Browser tests:** W/canvas/**tests**/LegendCard, LayerRowAndKey, CanvasOverlays,
  key-cys-file-styles, key-yed-file-styles; W/toolbar/**tests**/tasks; S/**tests**/BulkPilot
  ("lists a run's varied groups once per property in the key"), NamesAndRules.

---

## J. Files' own styles

### style-file-styles-load -- a file's styles arrive as layers

- **What a user can do:** open a file that carries styles (a Cytoscape session, yEd GraphML ...)
  and see its look drawn as ordinary layers that keep their names and can be edited; a notice
  "File styles drawn with N differences" with Show opens Data sources, which lists each kind of
  difference in words (gradient drawn as one color, formatted label as plain text, ...).
- **How to reach it:** open such a file; the notice's Show; Data place > Sources.
- **Availability:** flag:file-styles. (Writing styles into exported files is in the export area.)
- **Code:** W/styles/noticeFileStyles.ts 14-30; W/styles/StyleNotes.tsx 15-34;
  W/styles/fileStyleWords.ts 14-83; W/start/open.ts 410; W/data-place/Sources.tsx 118.
- **Browser tests:** file-defaults, FileLayers, W/canvas/**tests**/key-cys-file-styles,
  key-yed-file-styles (fileStyleWords.test.ts is a unit test only).

---

## K. Keyboard and accessibility across the tab

### style-keyboard-a11y -- the Style tab by keyboard and screen reader

- **What a user can do:** work the whole tab from the keyboard ("=" opens the vary list, Delete
  removes, Escape takes back an unpicked line, "/" finds a setting, Tab order through cards, focus
  kept after adds and removes) and hear every committed change; every line starts at one left
  edge, and the sidebar draws only approved controls (no pills or sentences).
- **How to reach it:** keyboard in the Style tab.
- **Availability:** master ("/" flag:file-styles).
- **Code:** S/PropertyRow.tsx 620-680; S/useFocusLine.ts; S/useLabelColumn.ts; S/approved-controls.json.
- **Browser tests:** CardFocus, ConditionCardKeys, FocusAfterAdding, FocusAfterWriting,
  SpokenCommits, OneLineRows, SidebarControls, PanelParity.

---

## Near-misses

### Things a user might expect that the app does not offer

- **Custom palettes.** Only graphty-element's catalog palettes are offered (S/BindingPopover.tsx
  581-640, 758); there is no palette editor, no "pick my own colors" palette, and no import of a
  ColorBrewer or brand palette. Per-group colors can be set one by one instead.
- **Copy and paste a look, style presets or themes.** No "copy style / paste style" between
  layers, no saved style presets across projects, no theme switcher for the graph look; Duplicate
  (a layer) is the only reuse.
- **An interactive legend.** The key cannot be clicked to select or filter, retitled, moved,
  resized or restyled; it has no size legend sentence or bound size range (#912).
- **Choosing Multiply or Add for a plain value.** Combine modes are chosen only inside a binding
  (S/BindingPopover.tsx 323-380); a fixed number cannot be set to multiply what lies beneath.
- **Varying yes/no properties by data** (show, wireframe, curved): refused by design; the user must
  make a layer with a rule instead (S/coverage.ts 552-560).
- **Arrowheads on an undirected graph:** the Arrowheads "+" is disabled with "Not available:
  undirected graph" (S/Section.tsx 101-113).
- **Fonts:** only Sans serif, Serif and Monospace; no web or installed font by name
  (S/LabelSettings.tsx 60-65).
- **Hovered or pinned edges:** no edge state but Selected and Outside the time window
  (W/selection/values.ts 466-474).
- **Without the file-styles flag** (master today) a user cannot reach borders, gradients, images,
  pies, stripes, charts, drop shadows, underlays, overlays, draw order, group boxes, edge routes,
  bends and bundling, middle arrowheads, edge outlines and strands, edge tooltips, external labels,
  glyphs, records, or most per-node label fields; S/coverage.ts marks them "no row for it yet".

### Things graphty-element can do that the app does not expose

- `node.marker`: graphty-element refuses it; no home (S/parts/parts.ts 720-722).
- `node.chartPlace` (PR 10588): draw a node's chart in place of its shape. The channel exists, the
  app has a word for it, but no home in S/parts/parts.ts, so the panel by part never draws it.
- Label style `markup` switch (PR 1677, E/catalog label style): turn inline tag parsing on or off;
  no control.
- Label style fields with no channel and no Label settings row: `panelShadowColor`,
  `panelShadowBlur`, `panelShadowOffsetX/Y`, `keepBlankLines` (S/coverage.ts LABEL_FIELD_HOMES).
  With file-styles off also `italic`, `underline`, wrap, rotation, declutter, opacity, offsets and
  shifts (reachable as channels only with file-styles on).
- `registerPalette` (E/catalog/paletteRegistry.ts 89): a consumer can add palettes; the app has no
  way for a user to add one, though a document that brings one is named from its id.
- Edge width as world units (PR 1677) changes what Width means, with no control or note in the
  panel to choose screen or world units.
- Graph setting `highlightColor` is placed only by PR 7325; on master it is "the app keeps one
  highlight color" (S/coverage.ts 646).
