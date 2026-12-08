# Graphty app inventory: canvas, camera, layout, selection, search, inspector, keys, views

Base: origin/master as fetched 2026-11-28, with the four experiments on (`?features=all`) and the open feature
pull requests listed in tmp/app-coverage/in-development.md treated as merged. Paths below are relative to the
repository root. "Real-element test" means a vitest browser-mode test (Chromium through Playwright) that mounts
the real graphty-element and drives it with real clicks and keys; "mock test" means a browser test against a
stand-in session. The acceptance scripts under graphty/acceptance/ walk the built app in headless Chromium.

How the area is built, in one paragraph: the canvas is one `<graphty-element>` mounted by
graphty/src/workspace/frame/ElementHost.tsx. graphty-element owns every pointer gesture and the camera keys on a
focused canvas (orbit, pan, zoom, pick, drag, hover). The app adds the canvas toolbar at the bottom of the canvas
(Analyze | Layout, Camera, Mode | Legend, Table, Timeline | Quick actions, graphty/src/workspace/toolbar/
WorkspaceToolbar.tsx:409-614), a right-click menu, state cards and notices over the canvas, the Graph place
(find box and style tree) in the left panel, the Views place (saved cameras and video tours) on the rail, the
inspector in the right panel, and one command list that every menu, button, key and Quick actions row runs
(graphty/src/workspace/commands/registry.ts).

Capability tags in square brackets after each feature id name the matching ids in
tmp/app-coverage/capability-ids.txt where one clearly applies.

---

## A. Canvas and camera

### canvas-orbit-3d [zoom-pan, graph-rendering]

- What: in 3D, turn the graph by dragging with the left button, pan with a right- or middle-button drag, zoom with
  the wheel or trackpad toward the point under the pointer; on touch, one finger turns, a pinch zooms, a twist
  rolls. A right-drag that pans opens no context menu.
- How: drag on the drawing (the region named "Graph drawing").
- Availability: master.
- Evidence: graphty-element/src/cameras/OrbitInputController.ts:34-44 (pan buttons, click slop), :108-120,
  :246 (rotate), :360-374 (pinch and twist); app switches on zoom-to-pointer and turns off hover while dragging:
  graphty/src/workspace/frame/ElementHost.tsx:123-128, :238.
- Limits/options: no app control for speeds or inversion; the camera never records an undo step.
- Tests: graphty/src/workspace/canvas/**tests**/RightDragPan.real-element.test.tsx (right-drag pan off the
  canvas); graphty/acceptance/canvas-uat.mjs scenario c01 (real mouse over nodes and edges).

### canvas-pan-zoom-2d [zoom-pan]

- What: in 2D, drag to pan, wheel or trackpad to zoom toward the pointer, two-finger pan and pinch on touch.
- How: switch to 2D (Mode > 2D or key 5), then drag or scroll on the drawing.
- Availability: master.
- Evidence: graphty-element/src/cameras/TwoDInputController.ts:116-181 (mouse pan and wheel), :220-307 (touch
  pinch, pan, rotate).
- Limits: no rotate gesture with a mouse in 2D; roll is Q/E keys only.
- Tests: none in the app that drag the 2D canvas (2D framing is checked by
  graphty/src/workspace/toolbar/**tests**/tasks.real-element.test.tsx "switches to 2D with 5").

### canvas-camera-keys [keyboard-shortcuts, zoom-pan]

- What: with the drawing focused, keys move the camera. 3D: W or = or + zoom in, S or - zoom out, arrows turn,
  A and D roll. 2D: W/S/A/D and the arrows pan, = and - zoom, Q and E roll. A tap moves a fixed step; holding
  keeps moving.
- How: Tab or F6 to the drawing, then press the key. Listed under the canvas group in Help > Keyboard shortcuts.
- Availability: master.
- Evidence: graphty-element/src/catalog/canvasKeys.ts (CANVAS_KEY_DESCRIPTORS, canvasKeyAction);
  graphty/src/workspace/keys/keys.ts:6-7, :133-139 (app never binds these keys);
  graphty/src/workspace/frame/HelpDialogs.tsx:55-60 (rows in the shortcuts sheet).
- Limits: only while the canvas has focus; not rebindable.
- Tests: graphty/src/workspace/frame/**tests**/TabAndF6Order.real-element.test.tsx (focus reaches the drawing);
  no app test presses W/A/S/D on the canvas.

### camera-fit [zoom-pan]

- What: fit the whole graph in view, keeping the current viewing angle, animated.
- How: Camera tool (toolbar) > "Fit to graph", key 0, right-click on empty canvas > Fit to graph, Quick actions.
- Availability: master.
- Evidence: graphty/src/workspace/toolbar/commands.ts:282-291 (view.fit), :130-133 (disabled reason from the
  element's viewProblem); graphty/src/workspace/canvas/CanvasMenu.tsx:16-22.
- Limits: no padding or "fit including labels" choice in the app.
- Tests: graphty/src/workspace/toolbar/**tests**/CameraViews.real-element.test.tsx;
  graphty/src/workspace/canvas/**tests**/CanvasMenu.test.tsx (mock).

### camera-fit-selection [zoom-pan, node-selection]

- What: frame the selected nodes (or a selected edge's two ends) keeping the angle; the status line says what it
  framed.
- How: Camera > Fit selection, key F, right-click menu, a node's or edge's "..." menu in the inspector.
- Availability: master.
- Evidence: graphty/src/workspace/toolbar/commands.ts:292-310; graphty/src/workspace/inspector/kindMenus.ts:8-36.
- Limits: disabled with "Select something first".
- Tests: graphty/src/workspace/toolbar/**tests**/tasks.real-element.test.tsx ("frames a selected edge", "says what
  f framed"); graphty/src/workspace/canvas/**tests**/OpensCentered.real-element.test.tsx ("Fit selection in 3D
  keeps the camera").

### camera-zoom-buttons [zoom-pan]

- What: step the zoom in or out by one notch.
- How: Camera menu > Zoom in / Zoom out (shown only in 2D); Quick actions in either mode.
- Availability: master.
- Evidence: graphty/src/workspace/toolbar/commands.ts:311-328; WorkspaceToolbar.tsx:272-284 (2D only in the menu).
- Limits: no on-canvas +/- buttons; 3D uses keys and wheel.
- Tests: graphty/src/workspace/toolbar/**tests**/CameraViews.real-element.test.tsx ("in 2D zoom too").

### camera-auto-rotate [animated-transitions]

- What: the 3D view turns slowly on its own until switched off.
- How: Camera menu > Auto-rotate (check), key 9.
- Availability: master.
- Evidence: graphty/src/workspace/toolbar/commands.ts:230-245; ElementHost.tsx:52, :229-231 (speed 0.15).
- Limits: "Only in 3D"; off and disabled while the system's reduced motion is on; speed fixed by the app.
- Tests: graphty/src/workspace/toolbar/**tests**/tasks.real-element.test.tsx ("turns Auto-rotate on and off").

### camera-focus-selected [node-selection]

- What: when on, picking a node (click or find) glides the camera to center it at the same zoom; off leaves the
  camera still on a pick.
- How: Camera menu > Focus selected (check).
- Availability: master.
- Evidence: graphty/src/workspace/toolbar/commands.ts:246-254; ElementHost.tsx:119-128 (pivotOnSelection for
  user and API causes only, not filters or undo).
- Tests: graphty/src/workspace/toolbar/**tests**/tasks.real-element.test.tsx ("turns Focus selected off");
  graphty/src/workspace/graph-place/**tests**/tasks.real-element.test.tsx ("glides the camera to center a pick").

### camera-auto-framing

- What: a newly opened graph is framed centered; resizing the window or opening a side panel reframes; overlays
  (legend card, toolbar) never count as part of the frame.
- How: automatic.
- Availability: master.
- Evidence: ElementHost.tsx:123-127 (refitOnResize).
- Tests: graphty/src/workspace/canvas/**tests**/OpensCentered.real-element.test.tsx;
  graphty/src/workspace/canvas/**tests**/FramingIgnoresOverlays.real-element.test.tsx.

### view-mode-2d-3d [render-mode-switching]

- What: switch the drawing between 3D and flat 2D. The switch is a project change (undoable, saved).
- How: toolbar Mode tool (its face reads "2D" or "3D") > 2D / 3D; key 5 toggles; Quick actions "Switch to 2D",
  "Switch to 3D", "Switch between 2D and 3D".
- Availability: master.
- Evidence: graphty/src/workspace/toolbar/commands.ts:211-220, :329-359; WorkspaceToolbar.tsx:134-193 (Mode menu
  rows), :371-388 (face).
- Limits: 3D-only cameras are disabled in 2D with a reason.
- Tests: graphty/src/workspace/toolbar/**tests**/tasks.real-element.test.tsx ("names the view mode on the Mode
  tool", "switches to 2D with 5").

### view-xr [immersive-xr-session]

- What: enter an immersive VR or AR session from the browser; from 2D it switches to 3D first; exit it again.
- How: Mode menu > VR / AR; "Exit VR" / "Exit AR" at the top of the menu while immersive.
- Availability: master (only where the device and browser offer WebXR; otherwise the row is disabled "Not
  available").
- Evidence: graphty/src/workspace/toolbar/commands.ts:59-106, :363-371; ElementHost.tsx:31 (XR on, the
  element's own XR UI off).
- Limits: no in-headset app chrome; camera saving and camera keys refuse while immersive.
- Tests: none that enter XR (graphty/src/workspace/inspector/**tests**/xrWords.test.ts checks only the refusal
  words).

### canvas-context-menu [node-selection]

- What: right-click (or touch-and-hold, Shift+F10, the menu key) on the drawing. Over a node or an edge it first
  selects it and lists that item's commands; over empty canvas it lists Fit to graph, Fit selection, New layer
  from selection, Select all, Clear selection; every variant ends with Motion off/on.
- How: right-click on the canvas.
- Availability: master.
- Evidence: graphty/src/workspace/canvas/CanvasMenu.tsx:15-108; menu lists per kind
  graphty/src/workspace/inspector/kindMenus.ts:8-36 (node: Neighborhood, Path between..., Simulate removing,
  Fit selection, New layer from selection, Add note, Expand/Collapse for server-loaded nodes; edge: Select
  endpoints, Simulate removing, Fit selection, New layer from selection, Add note).
- Tests: graphty/src/workspace/canvas/**tests**/CanvasMenu.test.tsx (mock, real right-clicks);
  graphty/src/workspace/frame/**tests**/Workspace.real-element.test.tsx ("selects every node ... from the canvas
  menu").

### canvas-motion-toggle

- What: pause or resume shader motion drawn on nodes and edges.
- How: last row of the canvas context menu (Motion off / Motion on); Settings > Motion.
- Availability: master.
- Evidence: graphty/src/workspace/settings/commands.ts:45-62; CanvasMenu.tsx:105.
- Tests: graphty/src/workspace/canvas/**tests**/CanvasMenu.test.tsx (mock).

### canvas-state-cards

- What: a card over the canvas while a file loads ("Reading <project>", counts, progress bar); "No nodes to draw"
  with Add file and Samples buttons; "Every node is hidden" with a Filters button when filters hide everything.
- How: automatic.
- Availability: master.
- Evidence: graphty/src/workspace/canvas/CanvasOverlays.tsx:337-421; StateCard.tsx.
- Tests: graphty/src/workspace/canvas/**tests**/CanvasOverlays.real-element.test.tsx;
  CanvasOverlays.test.tsx (mock).

### canvas-notices [topology-warnings]

- What: notices and spoken status about the drawing: a layout warning (for example nodes with no place on a map)
  with a Select button that selects the nodes concerned; "Map shown" / "Map unavailable, showing Natural Earth";
  a run finished, failed or stopped; the node and edge counts after a load; what a selection holds.
- How: automatic, in the status line and the notice slot.
- Availability: master.
- Evidence: CanvasOverlays.tsx:36-169 (announcements), :254-335 (layout warning with Select, basemap state).
- Tests: graphty/src/workspace/**tests**/LiveAnnouncements.real-element.test.tsx;
  graphty/src/workspace/layout/**tests**/LocationMap.real-element.test.tsx ("says how many nodes have no place").

### canvas-display-settings [label-overlap-removal]

- What: view preferences for the drawing, recorded in no undo step: Lighting (choice list), Same size at any
  depth (nodes keep one on-screen size in 3D; on by default while size follows data), Hide overlapping labels,
  Move labels off nodes and edges. Settings dialog: "Map layout automatically enables depth-independent size".
- How: inspector with the graph selected (click the "Graph" title in the Graph place, or click empty canvas
  with nothing selected) > Style tab > Canvas and Labels sections.
- Availability: master; PR 7325 restructures this panel (Canvas section always drawn, adds Highlight color).
- Evidence: graphty/src/workspace/inspector/GraphSettings.tsx:120-215; ElementHost.tsx:86-131;
  graphty/src/workspace/settings/SettingsDialog.tsx:171.
- Limits: a setting is shown only while the element says it changes the drawing in this mode.
- Tests: graphty/src/workspace/inspector/**tests**/GraphSettings.real-element.test.tsx.

### canvas-legend-toggle [legend-display]

- What: show or hide the key card over the canvas (its contents are the style area's).
- How: toolbar Legend button (pressed while shown), key L.
- Availability: master.
- Evidence: graphty/src/workspace/toolbar/commands.ts:267-281; CanvasOverlays.tsx:428-433.
- Tests: graphty/src/workspace/toolbar/**tests**/tasks.real-element.test.tsx ("shows and hides the legend");
  graphty/src/workspace/canvas/**tests**/LegendCard.real-element.test.tsx.

### canvas-hover-highlight [hover-highlight]

- What: pointing at a node or edge highlights it through the default "Hovered" style layer; hover stops while the
  camera is being dragged.
- How: move the pointer over the drawing.
- Availability: master.
- Evidence: graphty/src/workspace/Workspace.tsx:138-176 (starting rows Everything, Selected, Pinned, Hovered);
  ElementHost.tsx:127.
- Limits: no hover card or tooltip with the node's name or values.
- Tests: graphty/src/workspace/graph-place/**tests**/HoveredCount.real-element.test.tsx;
  graphty/acceptance/canvas-uat.mjs c01.

---

## B. Saved cameras and video tours (Views place)

### views-place [view-bookmarks]

- What: a rail place with two collapsible sections, Cameras and Video tours.
- How: rail > Views; Quick actions "Views".
- Availability: master.
- Evidence: graphty/src/workspace/views-place/ViewsPlace.tsx; commands.ts:538-549.
- Tests: graphty/src/workspace/views-place/**tests**/ViewsPlace.real-element.test.tsx.

### camera-save [view-bookmarks]

- What: save the camera on screen as "Camera N" (undoable); in the Views place its card opens ready to rename,
  elsewhere a notice offers Undo.
- How: key V; the + in the Cameras section header; Quick actions "Save camera".
- Availability: master.
- Evidence: graphty/src/workspace/views-place/commands.ts:550-585; CamerasSection.tsx:356-376.
- Limits: refused while in VR/AR.
- Tests: ViewsPlace.real-element.test.tsx ("saves Camera 1 on V with its name open").

### camera-cards [view-bookmarks]

- What: each saved camera is a card: Go (animated fly), rename by its title, drag the grip or Alt+Up/Down to
  reorder, Key list (None, 1-4, 6-8; taking a key from another camera says so), "Update to current camera",
  "..." > Export image..., Duplicate, Delete. Unfolded, it shows Kind (Fixed, or "Recomputed from" a camera
  view), Mode, Position, Target, Distance, Field of view or Zoom, Pan, Turn. A camera that cannot apply now is
  dimmed with the reason ("3D only", "Saved in 3D", "Camera view gone").
- How: Views place > Cameras.
- Availability: master. Every project starts with Top (key 7), Bottom, Front (key 1), Side (key 3), Isometric,
  each following one of the element's camera views.
- Evidence: graphty/src/workspace/views-place/CamerasSection.tsx:66-131 (inspect rows), :140-158 (key choices),
  :200-300 (actions); useNamedList.ts:60-110 (rename, delete); graphty/src/workspace/Workspace.tsx:153-163.
- Limits: camera values are read-only (no typed position or target); no thumbnail.
- Tests: ViewsPlace.real-element.test.tsx (go, rename, reorder, key, duplicate, delete, update, 2D disabling);
  graphty/src/workspace/**tests**/camera-views.real-element.test.tsx.

### camera-keys-and-menu [view-bookmarks, keyboard-shortcuts]

- What: digits 1-4 and 6-8 fly to the camera holding that key; the Camera menu lists every saved camera with its
  key; Quick actions lists every camera under "Cameras".
- How: press the digit (not while typing); toolbar Camera > a camera row.
- Availability: master.
- Evidence: graphty/src/workspace/views-place/commands.ts:455-529; toolbar/commands.ts:160-177;
  WorkspaceToolbar.tsx:226-240.
- Tests: graphty/src/workspace/toolbar/**tests**/CameraViews.real-element.test.tsx.

### video-tours [guided-presentation, viewpoint-and-video-export]

- What: build a tour from saved cameras and pauses: New tour, Add camera / Add pause, per stop Fly in and Stay
  seconds (or Wait for a pause), Easing (Linear, Ease in, Ease out, Ease in and out), drag stops to reorder,
  remove a stop; Play (the camera returns after), Stop (Esc, or the Stop button that replaces the Camera tool
  while a tour plays; the status line names each stop); "..." > Export video..., Duplicate, Delete; Quick
  actions "Play tour: <name>".
- How: Views place > Video tours.
- Availability: master.
- Evidence: graphty/src/workspace/views-place/ToursSection.tsx:30-36, :60-368; TourStops.tsx:78-80, :300-433;
  toolbar/commands.ts:179-197, :255-266; WorkspaceToolbar.tsx:296-369.
- Limits: stops are saved cameras only (no path through a node list, no captions).
- Tests: ViewsPlace.real-element.test.tsx ("makes a tour of cameras and a pause ... plays it");
  graphty/src/workspace/views-place/**tests**/OwnersTour.real-element.test.tsx;
  CameraViews.real-element.test.tsx ("the toolbar while a tour plays").

---

## C. Layout

### layout-popover [layout-force-directed]

- What: a list of every layout the element offers, under headings Force-directed, Shapes, Hierarchy, Other; the
  current one checked; "Recommended" on the element's pick for this graph; "slow" when the element's estimate is
  over the app's threshold; Graphviz engines marked "Graphviz"; a layout that cannot run now dimmed with its
  reason (for example "Select a node first"). Choosing one opens its form; nothing changes until Apply. Esc
  steps back, a second Esc closes.
- How: toolbar Layout (no default key); Quick actions "Layout".
- Availability: master.
- Evidence: graphty/src/workspace/layout/LayoutPopover.tsx:100-268; methods.ts:276-370; commands.ts:11-20.
- Tests: graphty/src/workspace/layout/**tests**/LayoutPopover.real-element.test.tsx;
  graphty/src/workspace/toolbar/**tests**/MenuSections.real-element.test.tsx;
  graphty/src/workspace/toolbar/**tests**/tasks.real-element.test.tsx (T11).

### layout-catalog (the rows the list offers; one feature row each)

Names as shown on screen (graphty/src/workspace/layout/methods.ts:28-44, words.ts:20-54; element catalog
graphty-element/src/catalog/layouts.ts:265-545, :887). All master.

| Row id                         | On screen                         | Element layout / engine                                                         | Notes                                     |
| ------------------------------ | --------------------------------- | ------------------------------------------------------------------------------- | ----------------------------------------- |
| layout-force                   | Force                             | force / ngraph (default; runs on the GPU from about 2,000 nodes when available) | live, 2D or 3D                            |
| layout-force-d3                | D3 Force                          | force / d3                                                                      | alpha, alpha decay, velocity decay        |
| layout-force-forceatlas2       | ForceAtlas2                       | force / forceatlas2                                                             | live, steppable                           |
| layout-force-spring            | Spring                            | force / spring                                                                  |                                           |
| layout-force-spring-electrical | Spring Electrical                 | force / spring-electrical                                                       | accelerator (WebGPU)                      |
| layout-force-kamada-kawai      | Kamada-Kawai                      | force / kamada-kawai                                                            |                                           |
| layout-force-arf               | ARF                               | force / arf                                                                     | 2D only ("Draws flat")                    |
| layout-circle                  | Circle                            | circular                                                                        | load order                                |
| layout-radial                  | Rings around a node               | radial                                                                          | needs a center node (selected node used)  |
| layout-grid                    | Grid                              | grid                                                                            |                                           |
| layout-shell                   | Rings by group                    | shell                                                                           | grouping column or a community run        |
| layout-spiral                  | Spiral                            | spiral                                                                          |                                           |
| layout-spectral                | Spectral                          | spectral                                                                        |                                           |
| layout-planar                  | No crossings                      | planar                                                                          | refused on non-planar graphs              |
| layout-random                  | Random                            | random                                                                          |                                           |
| layout-tree                    | Tree                              | hierarchical (bfs)                                                              | needs a start node                        |
| layout-bipartite               | Two columns                       | bipartite                                                                       | needs a node set                          |
| layout-columns                 | Columns by group                  | layers (multipartite)                                                           | grouping column                           |
| layout-fixed                   | Keep positions                    | fixed                                                                           | positions from the file                   |
| layout-map                     | Map                               | location-map                                                                    | see layout-map below                      |
| layout-coordinates             | Coordinates                       | geographic                                                                      | lat/long, projection choice, no map drawn |
| layout-graphviz-dot            | Layered (Graphviz dot)            | graphviz-dot                                                                    | Graphviz in WebAssembly worker            |
| layout-graphviz-neato          | Stress (Graphviz neato)           | graphviz-neato                                                                  |                                           |
| layout-graphviz-fdp            | Spring embedder (Graphviz fdp)    | graphviz-fdp                                                                    |                                           |
| layout-graphviz-sfdp           | Multilevel spring (Graphviz sfdp) | graphviz-sfdp                                                                   | large graphs                              |
| layout-graphviz-circo          | Circles (Graphviz circo)          | graphviz-circo                                                                  |                                           |
| layout-graphviz-twopi          | Rings (Graphviz twopi)            | graphviz-twopi                                                                  |                                           |
| layout-graphviz-osage          | Clusters (Graphviz osage)         | graphviz-osage                                                                  |                                           |
| layout-graphviz-patchwork      | Treemap (Graphviz patchwork)      | graphviz-patchwork                                                              |                                           |

(Exact engine row names come from the element's plainName; the app's own names cover the default rows.)
Tests: LayoutPopover.real-element.test.tsx (list, Force flat, Rings by group after a community run);
graphty/src/workspace/layout/**tests**/descriptions.test.ts and sections.test.ts (words and headings only).

### layout-options-form [seeded-runs]

- What: each layout's form draws every option the element publishes for that engine (key options first, advanced
  ones under a quiet heading), a "Use selected node" button beside node options, column pickers for grouping
  options with a note when a column does not fit, a cost line ("about N s"), Apply / Applied. Enter in a field
  applies and keeps the form open for another try. Each apply is one undo step; a failure says "could not lay
  out this graph, so the drawing is unchanged".
- How: Layout > a layout row.
- Availability: master.
- Evidence: graphty/src/workspace/layout/LayoutForm.tsx:384-570; graphty/src/workspace/options/OptionsForm.tsx:
  478-530, :693-745; methods.ts:213-274 (starting values, refusal).
- Tests: LayoutPopover.real-element.test.tsx ("applies on Enter in a field and keeps the form open").

### layout-shape

- What: in 3D, lay out a 3D-capable layout flat (Shape 2D) or in depth (Shape 3D), without leaving 3D view;
  layouts limited to 2D say "Draws flat".
- How: Layout > a layout > Shape (3D | 2D).
- Availability: master.
- Evidence: LayoutForm.tsx:195-225, :508-514.
- Tests: LayoutPopover.real-element.test.tsx ("draws Force flat with Shape 2D").

### layout-seed-reshuffle [seeded-runs]

- What: every project opens on the force layout with seed 1, so a file draws the same way each time; Seed field
  in the form; Reshuffle applies a new random seed.
- How: Layout > a seeded layout > Seed / Reshuffle; Quick actions "Reshuffle layout seed"; the graph's "..." menu
  in the inspector.
- Availability: master.
- Evidence: methods.ts:46-62; LayoutForm.tsx:227-260; layout/commands.ts:29-48; ElementHost.tsx:24-25.
- Tests: graphty/src/workspace/layout/**tests**/LayoutSeed.real-element.test.tsx.

### layout-rerun

- What: run the current layout again.
- How: Quick actions "Re-run layout"; inspector with the graph selected > "..." > Re-run layout.
- Availability: master.
- Evidence: layout/commands.ts:20-28; inspector/kindMenus.ts:9.
- Tests: none that drive Re-run layout directly.

### layout-shown-only

- What: lay out only the nodes the filters show (hidden nodes keep their places); untick to lay out the whole
  graph.
- How: Layout > any layout > "Shown nodes only" checkbox (on by default).
- Availability: master.
- Evidence: LayoutForm.tsx:351-370; ElementHost.tsx:111-118; state/store.ts:815.
- Tests: graphty/src/workspace/layout/**tests**/ShownOnly.real-element.test.tsx.

### layout-transition [animated-transitions]

- What: how nodes move to a new layout: None, Glide (with Easing), Swirl (Turns), Collapse and bloom (Hold), plus
  Seconds (0-30, default the element's). Kept as a project setting.
- How: Layout > any layout > Transition list, then its settings.
- Availability: master.
- Evidence: graphty/src/workspace/layout/TransitionRow.tsx:22-100; graphty-element/src/transitions/presets/
  glide.ts:67, swirl.ts:47, collapse-bloom.ts:35.
- Tests: graphty/src/workspace/layout/**tests**/Transition.real-element.test.tsx; graphty/acceptance/
  canvas-uat.mjs c02.

### layout-map [geographic-layout, globe-view, fixed-base-map-layout, raster-image-underlay]

- What: place nodes by a location column (place names or latitude/longitude, designated in Data > Fields) on a
  flat map or a 3D globe drawn under the graph. Location row names the columns read and opens Data; a note says
  what the locations held (for example how many have no place). Map list: Plain, Light, Satellite, Streets,
  Topographic sources from the element's catalog, Custom > Tiles (Address, Credit) or Image (Upload image, kept
  in the project), Off > None; picking a map on the applied layout swaps it at once. Shape 2D/3D picks flat map
  or globe. The app draws the map six times larger and flat-map nodes twice the size; for data spanning 20
  degrees or less it picks a detailed OpenStreetMap map automatically, and a 3D globe gets the app's earth look.
- How: Layout > Map. Recommended when nodes carry locations; disabled with a reason when none do.
- Availability: master; place-name lookup data moves to @graphty/gazetteer in PR 7799 (same app behavior).
- Evidence: LayoutForm.tsx:28-56, :324-349, :415-450, :557-559; methods.ts:226-236; MapSourceFields.tsx:28-62,
  :142-220; CanvasOverlays.tsx:201-252 (automatic detailed map).
- Tests: graphty/src/workspace/layout/**tests**/LocationMap.real-element.test.tsx (13 cases);
  LocationMapLoadFailure.real-element.test.tsx.

### layout-coordinates [geographic-layout]

- What: place nodes by latitude and longitude projected flat (equirectangular, Web Mercator, Equal Earth) with no
  map drawn.
- How: Layout > Coordinates.
- Availability: master.
- Evidence: layout/words.ts:44-45; element catalog layouts.ts (geographic).
- Tests: none specific.

---

## D. Moving and pinning nodes

### node-drag [manual-layout-preservation, fixed-node-positions]

- What: drag a node to move it; the drop pins it so the layout leaves it there; the move is one undo step
  ("moving N nodes").
- How: press on a node and drag (2D and 3D).
- Availability: master (element default pinOnDrag true; the app does not change it).
- Evidence: graphty-element/src/NodeBehavior.ts:805-807 (pin on drop), :1285-1291 (a click never pins);
  graphty-element/src/config/GraphBehavior.ts:22; graphty/src/workspace/frame/historyWords.ts:296-297.
- Limits: dragging several selected nodes together is not offered by the app; no snap or grid.
- Tests: none in the app that drag a node.

### node-pin-unpin [fixed-node-positions]

- What: pin or unpin the inspected node; a pinned node wears a thin gray ring (the default Pinned layer).
- How: select one node > inspector header > Pin / Unpin icon.
- Availability: master.
- Evidence: graphty/src/workspace/inspector/NodeValues.tsx:260-300; graphty/src/workspace/Workspace.tsx:58,
  :138-176.
- Limits: one node at a time; no "Unpin all" or pin the selection.
- Tests: graphty/src/workspace/inspector/**tests**/NodePinCopy.real-element.test.tsx.

### node-copy-id

- What: copy a node's id to the clipboard.
- How: inspector header > Copy id.
- Availability: master.
- Evidence: NodeValues.tsx:288-300.
- Tests: NodePinCopy.real-element.test.tsx.

---

## E. Selection

### select-click [node-selection]

- What: click a node or edge to select it (replaces the selection); Shift, Ctrl or Cmd click on a node adds or
  removes it; on an edge Shift adds and Ctrl/Cmd toggles. Clicking a drawn label selects its node. A click on
  empty canvas clears the selection. A click on a group outline opens the layer that draws it.
- How: click the drawing.
- Availability: master.
- Evidence: graphty-element/src/NodeBehavior.ts:1265-1283; graphty-element/src/Graph.ts:6760-6795;
  graphty/src/workspace/inspector/Inspector.tsx:149-207.
- Tests: graphty/acceptance/canvas-uat.mjs c01; graphty/src/workspace/graph-place/**tests**/
  tasks.real-element.test.tsx ("a click on a drawn name selects that node"); graphty/src/workspace/inspector/
  **tests**/InspectorTargets.real-element.test.tsx.

### select-all-clear [node-selection]

- What: Select all selects every node the drawing shows (not filtered-out ones); Clear selection empties it and a
  notice says what went (the find box rule stays so Enter brings it back). Escape closes the innermost open thing
  first, then clears.
- How: Mod+A (on the canvas, never in a text box), right-click empty canvas > Select all / Clear selection,
  Escape, Quick actions.
- Availability: master.
- Evidence: graphty/src/workspace/frame/commands.ts:143-178; keys/useCommandKeys.ts:79-105, :143-148.
- Tests: graphty/src/workspace/frame/**tests**/Workspace.real-element.test.tsx ("clears the element's selection
  with Esc", "selects every node with Control+A"); graphty/src/workspace/keys/**tests**/
  EscapeKeeps.real-element.test.tsx; frame/**tests**/EscapeSelectCondition.real-element.test.tsx.

### select-neighborhood [neighborhood-expansion, ego-network]

- What: select the selected nodes' neighbors. For one node the inspector opens its neighbor list: "Back to
  <node>", Hops (any number, 1 up), Follow Out / In / All on a directed graph, the neighbors by name (with edge
  weight when the graph has one), each clickable to select it, and "Filter to neighbors", which adds a filter
  card keeping only that neighborhood.
- How: key G, node "..." or right-click > Neighborhood, the Degree row of a node's Values.
- Availability: master.
- Evidence: graphty/src/workspace/toolbar/commands.ts:391-423, :21-40; graphty/src/workspace/inspector/
  NodeValues.tsx:330-575.
- Tests: graphty/src/workspace/inspector/**tests**/tasks.real-element.test.tsx (T12 cases);
  graphty/src/workspace/toolbar/**tests**/tasks.real-element.test.tsx ("Filter to neighbors pressed twice").

### select-endpoints

- What: replace a selected edge by its two end nodes.
- How: edge "..." in the inspector or right-click on an edge > Select endpoints.
- Availability: master.
- Evidence: graphty/src/workspace/toolbar/commands.ts:424-440.
- Tests: none specific.

### select-what-it-paints [node-selection]

- What: turn a style layer's or folder's set into the canvas selection.
- How: Graph place > a layer row > "..." > Select what it paints; the icon of the same name in the inspector
  header of a layer.
- Availability: master.
- Evidence: graphty/src/workspace/graph-place/commands.ts:207-240; inspector/Inspector.tsx:716-725.
- Tests: graphty/src/workspace/graph-place/**tests**/StyleTreeRows.real-element.test.tsx.

### select-by-rule (find box rules) [search, query-editor]

- What: select by a condition typed in the find box, starting with "=", for example `= minutes >= 25` or
  `= name == 'Ava'`. Column names complete as you type; the line under the box gives an example from the open
  data, flags an unknown column, offers a correction as a suggestion, and after Enter says how many were
  selected. Plain text that reads as a value offers "Select by a value:" rows (exact value, "or more"). A
  pattern the search cannot index offers "Press Enter to select". With several picks and Focus selected on, the
  camera frames all of them.
- How: / or Mod+F, type, Enter.
- Availability: master.
- Evidence: graphty/src/workspace/graph-place/FindBox.tsx:56-110 (example), :245-335 (offers, columns),
  :649-707 (run rule, frame picks), :887-975 (line under the box).
- Tests: graphty/src/workspace/graph-place/**tests**/FindBoxPlain.real-element.test.tsx,
  FindBox.real-element.test.tsx, FindBoxWords.real-element.test.tsx, RefusalWords.real-element.test.tsx.

### selection-steps-editor [set-operations, saved-filters]

- What: build a set of nodes or edges from groups of steps with Add (union), Keep (intersect), Except
  (subtract): a step tests a data column, an algorithm result (run or not yet run), Structure (Largest component,
  Isolated; Self-loops, Repeated edges), Relative to (Is in, Within hops of, Neighbors of selection, Connected to,
  Downstream of / Upstream of on directed graphs, While ... has nodes; Edges touching / within / leaving), and On
  the canvas (Selected, Hovered, Pinned, Outside the time window). Counts and colors per group come from the
  element while you edit. It defines a style layer's "Which nodes / Which edges" or a filter card, not the canvas
  selection itself (use Select what it paints for that).
- How: Style for a layer > Which nodes; Data place > Filters > a card.
- Availability: master; PR 10427 adds card keys in the workspace (F2 rename, Shift+Mod+H off, Mod+D duplicate,
  Mod+] / Mod+[ move, Delete).
- Evidence: graphty/src/workspace/selection/SelectionEditor.tsx:1-80, :480; values.ts:324-485; words.ts:28-33;
  StyleSelection.tsx; FilterSelection.tsx; PR branch origin/fix/join-workspace-feedback
  graphty/src/workspace/selection/cardKeys.ts.
- Tests: 33 files under graphty/src/workspace/selection/**tests**/ (for example SelectionWorkspace.real-element
  .test.tsx, StepPane.real-element.test.tsx, LargeGraph.*.real-element.test.tsx); graphty/acceptance/
  selection-workspace-uat.mjs.

### selection-announcements [element-accessibility]

- What: the status line says what was selected ("Ava and 14 connections", "12 nodes selected") and what Clear
  selection removed.
- How: automatic.
- Availability: master.
- Evidence: CanvasOverlays.tsx:96-104; toolbar/commands.ts:404-421.
- Tests: graphty/src/workspace/**tests**/LiveAnnouncements.real-element.test.tsx.

---

## F. Search

### find-box [search]

- What: "Find nodes, edges, values" box at the top of the Graph place. Typing lists up to 20 matching nodes and
  edges by name (names differ from ids are found), value rows, columns and rule offers; arrows walk the list,
  Enter picks, Shift+click or Shift+Enter adds to the selection and keeps the list open (added rows marked). A
  pick selects, opens the item in the inspector, moves keyboard focus there, and zooms to it if off screen.
  Escape in an empty box returns focus to the drawing. Yes/no values are found by Yes/No.
- How: / or Mod+F from anywhere (text already there is selected), or click the box.
- Availability: master.
- Evidence: graphty/src/workspace/graph-place/FindBox.tsx:17-20, :442-447, :715-829, :852-886, :1697-1876;
  graph-place/commands.ts:355-375.
- Limits: no fuzzy matching, no search history, no search over hidden (filtered) items reported separately.
- Tests: graph-place/**tests**/FindBox*.real-element.test.tsx (three files),
  graph-place/**tests**/tasks.real-element.test.tsx (T12), inspector/**tests**/tasks.real-element.test.tsx ("T12
  from the find box").

---

## G. Inspector (details of what is selected)

### inspector-graph-overview [basic-statistics, statistics-panel]

- What: with nothing selected, the inspector shows the graph: Values tab Overview (Nodes, Edges, Direction with an
  info note, Loaded weight, Density, Components, Largest component, Degree distribution with Which degree for
  directed graphs: Has a value, Lowest, Median, Mean, Highest, Transitivity). With a filter on: Nodes showing /
  Edges showing "N of M", then a Full graph section. Style tab: graph settings (canvas-display-settings).
- How: click empty canvas or the "Graph <name>" title in the Graph place.
- Availability: master.
- Evidence: graphty/src/workspace/inspector/GraphValues.tsx:60-100, :122-245; Distribution.tsx:28-35;
  Inspector.tsx:952-957.
- Tests: graphty/src/workspace/inspector/**tests**/tasks.real-element.test.tsx (T6); TrueSummaries
  .real-element.test.tsx; GraphValues.test.tsx (mock).

### inspector-node [details-on-demand]

- What: a single node opens on Values: Summary with its imported and joined attributes (six, then "N more
  attributes"), empty ones as "No value", dates written as the timeline writes them, Degree (connections; opens
  the neighbor list); Results (each finished algorithm's value and "#rank of N", click opens the run);
  Memberships (each grouping run's group, click opens the group). Style tab: the selection's style row and Why
  this look. Header: name, Pin/Unpin, Copy id, "..." menu.
- How: click a node, or pick it in the find box.
- Availability: master; PR 10427 adds a Type row (the type a join or import gave it).
- Evidence: graphty/src/workspace/inspector/NodeValues.tsx:48-258; Inspector.tsx:958-968, :559-760.
- Tests: inspector/**tests**/tasks.real-element.test.tsx (T12), WholeTruth.real-element.test.tsx,
  InspectorTargets.real-element.test.tsx, InspectorTitleFocus.real-element.test.tsx.

### inspector-edge [details-on-demand]

- What: an edge's Summary: its source and target (each click selects that node), its attributes; Results with each
  run's edge value (edge betweenness and the like).
- How: click an edge.
- Availability: master; PR 10427 adds a Type row.
- Evidence: NodeValues.tsx:576-632.
- Tests: inspector/**tests**/tasks.real-element.test.tsx ("an edge, an attribute ..."), canvas-uat.mjs c01.

### inspector-several [selection-statistics]

- What: several selected: Nodes, Edges, Edges joining these nodes, Degree range, a summary of each attribute
  across the selection, and up to 20 Selected edges with the tested columns.
- How: select more than one node or edge.
- Availability: master.
- Evidence: NodeValues.tsx:634-760.
- Tests: graphty/src/workspace/inspector/**tests**/SelectedEdges.test.tsx (mock); TrueSummaries
  .real-element.test.tsx.

### inspector-why-this-look [representation-transparency]

- What: for one node or edge, the Style tab lists which style layers set its look, each with an "Open layer"
  link; the Everything line jumps to the Color line it explains.
- How: select a node > inspector > Style tab > Why this look.
- Availability: master.
- Evidence: graphty/src/workspace/inspector/WhyThisLook.tsx:89-164.
- Tests: graphty/src/workspace/inspector/**tests**/WhyThisLook.real-element.test.tsx;
  InspectorTargets.real-element.test.tsx.

### inspector-menus-and-tabs

- What: each inspected kind has Style and Values tabs (a single node always opens on Values; the choice is
  remembered per kind) and a "..." menu listing the same commands as its right-click menu; a new selection or a
  click on empty canvas closes an open row; an undo that removes the open row returns to the selection.
- How: inspector header.
- Availability: master.
- Evidence: graphty/src/workspace/inspector/commands.ts:18-37; kindMenus.ts; Inspector.tsx:149-207, :559-700.
- Tests: InspectorTargets.real-element.test.tsx; InspectorHeaderLinks.real-element.test.tsx.

---

## H. Keys and commands

### keyboard-shortcuts-sheet [keyboard-shortcuts]

- What: a dialog listing every command key by group plus the canvas camera keys for 2D and 3D, with Ctrl/Cmd
  shown for the platform; experiments that are off are left out.
- How: key ?, Help menu > Keyboard shortcuts.
- Availability: master.
- Evidence: graphty/src/workspace/frame/HelpDialogs.tsx:39-139; frame/commands.ts:180-188.
- Tests: graphty/src/workspace/frame/**tests**/Workspace.real-element.test.tsx ("opens the shortcuts sheet
  with ?").

### app-keys [keyboard-shortcuts]

- What: the app's keys in this area: 0 Fit to graph, F Fit selection, 5 2D/3D, 9 Auto-rotate, 1-4 6-8 camera
  keys, V Save camera, L Legend, G Neighborhood, / and Mod+F Find, Mod+A Select all, Escape Clear selection (and
  Stop tour while one plays), Mod+K Quick actions, F6 / Shift+F6 next and previous panel, Mod+Z / Shift+Mod+Z /
  Mod+Y undo and redo, Shift+F10 or the menu key for the context menu; on style tree rows F2 rename, Mod+D
  duplicate, Mod+] / Mod+[ move, Shift+Mod+H show/hide, Shift+Mod+L lock, Delete. Single-character keys can be
  switched off (Settings > Single-key shortcuts). Keys never fire inside a dialog, and only Mod keys fire while
  typing.
- How: as listed.
- Availability: master.
- Evidence: graphty/src/workspace/keys/keys.ts; keys/useCommandKeys.ts:107-170; toolbar/commands.ts;
  views-place/commands.ts; frame/commands.ts:122-141; graph-place/commands.ts:111-293;
  settings/SettingsDialog.tsx:242-256.
- Tests: CameraViews.real-element.test.tsx, camera-views.real-element.test.tsx,
  frame/**tests**/TabAndF6Order.real-element.test.tsx, KeysLeaveNothingOpen.real-element.test.tsx,
  KeyboardStopsEscape.real-element.test.tsx, UndoRedoWordsKeys.real-element.test.tsx,
  graphty/src/workspace/keys/**tests**/keys.test.ts (unit).

### quick-actions [keyboard-shortcuts]

- What: a searchable command palette ("Search commands") listing every command by its home group, plus every
  saved camera, every tour ("Play tour: ...") and every algorithm.
- How: toolbar Quick actions button, Mod+K.
- Availability: master.
- Evidence: graphty/src/workspace/toolbar/QuickActionsPalette.tsx:1-126; toolbar/commands.ts:382-390, :442.
- Tests: graphty/src/workspace/toolbar/**tests**/PaletteAlgorithms.real-element.test.tsx;
  views-place/**tests**/ViewsPlace.real-element.test.tsx ("takes focus to Cameras from Quick actions").

### toolbar-keyboard-access [element-accessibility]

- What: the canvas toolbar is one Tab stop with roving arrow keys; every tool shows its key in its tooltip; a
  disabled tool stays focusable and says why; it stays usable at 200% browser zoom.
- How: Tab or F6 to the toolbar.
- Availability: master.
- Evidence: WorkspaceToolbar.tsx:26-69, :466-611.
- Tests: graphty/src/workspace/toolbar/**tests**/ToolbarZoom.real-element.test.tsx;
  WorkspaceToolbar.test.tsx (mock).

### style-tree-row-commands (Graph place tree; detailed in the style inventory)

- What: on a style tree row: Rename (F2), Duplicate (Mod+D), Move up / down (Mod+] / Mod+[), Pin to top / bottom /
  none, Run settings, Select what it paints, Show/Hide, Lock/Unlock, Ungroup, Delete; Add layer; select several
  rows by Ctrl/Cmd/Shift click, Shift+ArrowDown or touch hold.
- How: Graph place > a row > "..." or its keys.
- Availability: master.
- Evidence: graphty/src/workspace/graph-place/commands.ts:46-397; StyleTree.tsx; RowMenu.tsx.
- Tests: graph-place/**tests**/StyleTree.real-element.test.tsx, StyleTreeRows.real-element.test.tsx,
  MultiSelect.real-element.test.tsx.

---

## Experiments and pull requests that touch this area

- cosmograph (flag:cosmograph): the canvas draws on graphty-element's batched render path with limits raised to a
  million nodes and edges (ElementHost.tsx:33-42, :173-177); picking an edge then reads the GPU id target
  (graphty-element/src/Graph.ts:6735-6748). Tests: graphty/src/workspace/**tests**/BatchedDrawing.real-element
  .test.tsx; graphty/acceptance/canvas-uat.mjs --features cosmograph.
- file-styles, source-steps, source-references: no change to the canvas, camera, layout, selection or inspector
  behavior listed here beyond what the data and style inventories cover.
- PR 10427 (fix/join-workspace-feedback): Type row in the node and edge inspector; card keys in the selection
  workspace; menus that show keys in tooltips inside the join and Filters workspaces.
- PR 7325 (fix/6812-every-style-has-a-control): graph Style tab Canvas section always present, adds Highlight
  color.
- PR 7799 (feat/7786-gazetteer-package): place-name lookup for Map moves to a package; same controls.
- PR 10393, 10284, 10588, 10531, 1677: nothing user-visible in this area.

---

## Near-misses: what a user might expect here that the app does not offer

1. Box (rectangle) or lasso selection on the canvas. graphty-element has it (`layoutBehavior.selection.region:
"rectangle" | "lasso"`, Shift-drag on empty canvas; graphty-element/src/input/RegionSelectGesture.ts,
   graphty-element/src/config/GraphBehavior.ts:355-366), default off; the app never sets it
   (ElementHost.tsx:113-131). Element-only.
2. Minimap / overview inset. Element `minimap` property (graphty-element/src/graphty-element.ts:3556-3580) and
   `getOverview`; the app never sets it. Element-only.
3. Keyboard walk from node to node on the canvas. graphty/src/workspace/keys/keys.ts:7 says "Shift+Arrow walks
   nodes", but no code implements it in the app or the element. The element's off-screen `accessibleNodeList`
   (graphty-element.ts:1239-1260: Up/Down through visible nodes, Enter selects) is element-only.
4. Hover card or tooltip with a node's name and values. Only a hover highlight exists; details need a click.
5. Pinning in bulk: no "Unpin all", no pin/unpin of a multi-selection, no switch for "pin on drag" (element
   option `layoutBehavior.node.pinOnDrag`, GraphBehavior.ts:22). Pin/unpin is one node at a time.
6. Dragging several selected nodes together; snap to grid; align or distribute nodes.
7. Typing camera values. Camera cards show Position, Target, Distance and so on read-only; the element offers
   setCameraState, setCameraPosition, setCameraTarget, setCameraZoom, setCameraPan
   (graphty-element.ts:5024-5110). Element-only.
8. Camera animation speed. Element `cameraTransitionDuration` (graphty-element.ts:4150); no app control.
9. Fit that keeps the whole graph in view at every turn of a rotating 3D view (element `camera.fitBounds:
"turning"`, GraphBehavior.ts:191-198); app uses the default box fit.
10. Zoom to an arbitrary list of nodes without selecting them (element `zoomToNodes`, graphty-element.ts:5168);
    reset camera (`resetCamera`). The app offers Fit and Fit selection only.
11. Linked or side-by-side views (element `linkCameras`, graphty-element/src/cameras/linkCameras.ts). The app has
    one canvas.
12. Laying out only a chosen set while holding the rest still (element `layoutScope`,
    graphty-element.ts:3300-3370). The app offers only "Shown nodes only".
13. Expand a node by clicking or double-clicking it (element `layoutBehavior.expand.trigger`,
    GraphBehavior.ts:225-246). The app offers Expand/Collapse only as a menu command for nodes loaded from a
    server source.
14. Invert selection, select by type from the canvas, grow or shrink the selection by one hop as separate
    commands (Neighborhood with Hops covers growing).
15. Typed node placement (enter x, y, z for a node). The element accepts positions (`session.positions.set`);
    the app only moves nodes by dragging.
16. On-canvas zoom buttons and a 3D zoom in/out menu row (the Camera menu shows Zoom in/out only in 2D).
17. Layout presets saved by name, or per-layout default options the reader can store.
18. Search history, fuzzy search, or a "find next" that steps through matches on the canvas.
19. In-headset (VR/AR) controls from the app: the app turns the element's XR UI off (ElementHost.tsx:31) and
    offers no tours, cameras or selection tools while immersive.
20. Help for the mouse gestures (the shortcuts sheet lists keys only; no list of drag, wheel and touch gestures).

---

## Summary

The graphty app gives a reader a full 3D/2D canvas driven by graphty-element (orbit, pan, wheel and pinch zoom,
camera keys, click and Shift/Ctrl-click selection, node drag that pins, hover highlight) plus app chrome around
it: a bottom toolbar with Layout, Camera (Fit, Fit selection, saved cameras, Auto-rotate, Focus selected, 2D zoom
steps) and Mode (2D, 3D, VR, AR) tools, a right-click menu, state cards and notices; a Layout popover offering 29
rows (Force with 7 engines, 13 geometric, hierarchical and special layouts, Map and Coordinates, 8 Graphviz
engines) each with an options form, Shape, Seed and Reshuffle, Shown nodes only, transitions and, for Map, a full
basemap picker; a Views place with saved cameras (five starting ones, digit keys, rename, reorder, update,
export image) and video tours (stops, timing, easing, play, stop, export video); selection by click, Select all,
Clear, Neighborhood with Hops and Follow, Select endpoints, Select what it paints, find-box rules, and a step-based
set editor for layers and filters; a find box over names, values, columns and rules; an inspector with graph,
node, edge and several-selected values, Why this look, pin and copy id; and a single command list behind keys,
menus, a shortcuts sheet and Quick actions. Nearly every feature has a real-element browser test. The main gaps
are canvas-level: no box or lasso selection, no minimap, no keyboard walk between nodes, no hover details, no bulk
pinning or multi-node drag, read-only camera values, and several graphty-element camera and layout options
(region select, minimap, accessible node list, layout scope, camera transition speed, linked views,
click-to-expand) with no app control.

Feature count: 52 features (A 17, B 5, C 10 with the layout catalog counted once, D 3, E 8, F 1, G 6, H 5),
plus 29 layout rows in the layout catalog table (81 entries if each layout row is counted), and 20 near-misses
(10 of them element-only capabilities).
