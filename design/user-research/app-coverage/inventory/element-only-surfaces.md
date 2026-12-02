# Inventory: element-only surfaces (XR, maps, 3D models, WebGPU, accessibility, cameras, transitions, input)

Base: origin/master as of 2026-11-28, with the four experiments on and the open feature pull requests
treated as merged. Paths are relative to the repository root. "App" means the graphty app (`graphty/`);
"element" means graphty-element (`graphty-element/`).

The one place the app configures the element for everything in this area is
`graphty/src/workspace/frame/ElementHost.tsx:220-246` (the `<graphty-element>` tag): `xr={{ enabled: true,
ui: { enabled: false } }}` (line 31), `acceleration` from Settings (line 242), `zoomToPointer` (238),
`reducedMotion = "auto"` and `globeLook` (141-142), `aria-label="Graph drawing"` (224), and
`layoutBehavior.camera` (`pivotOnSelection`, `refitOnResize`, `hoverWhileDragging: false`, lines 123-128).
Every element option not written there is at the element's default, and is reachable from the app only if
some other component writes it (listed per feature below).

Availability key: `master` = on master today; `flag:<id>` = behind an experiment; `pr:<n>` = in an open PR;
`implicit` = works because the element does it by default, with no app control.

---

## A. XR (VR and AR)

### xr-enter-vr -- Enter VR

- User can: put the graph into an immersive VR session on a WebXR headset (Quest browser etc.).
- UI: canvas toolbar > **Mode** tool (shows "2D"/"3D" as words, or the VR/AR icon while immersive) > row
  **VR**. From 2D it switches to 3D in the same step. Also in Quick actions (Mod+K) as "Enter VR". No key.
- Availability: master.
- Code: `graphty/src/workspace/toolbar/commands.ts:71-107` (`enterImmersive`, runs
  `session.execute({ op: "view.immersive", mode })`), `:361`; menu rows
  `graphty/src/workspace/toolbar/WorkspaceToolbar.tsx:147-197` (ModeMenuRows), Mode tool `:585-590`;
  XR switched on with element buttons hidden `graphty/src/workspace/frame/ElementHost.tsx:27-31,239`;
  element `graphty-element/src/xr/XRSessionManager.ts`, `graphty-element/src/Graph.ts:7897,12680`.
- Limits: row disabled "Not available" when the element reports a reason
  (`session.capabilities.xr.reasons.vr`), "Already in VR/AR" while immersive, and while nothing is drawn.
  All XR config is the element default: reference space `local-floor`, no optional features, hand tracking
  on, near interaction on, z-axis drag amplification 10 (`graphty-element/src/config/xr-config-schema.ts`).
  Renderer is WebGL (element default); WebXR has no WebGPU binding.
- Tests (real browser): `graphty/src/workspace/toolbar/__tests__/tasks.real-element.test.tsx:321-355`
  (only that VR/AR rows exist and are disabled without a headset; no session is ever entered).

### xr-enter-ar -- Enter AR

- User can: show the graph in passthrough AR on a supporting headset or phone.
- UI: **Mode** tool > row **AR**; Quick actions "Enter AR".
- Availability: master.
- Code: same as xr-enter-vr (`toolbar/commands.ts:362`).
- Limits: same defaults as VR (`ar.referenceSpaceType local-floor`, no `hit-test`/`anchors` requested), so
  there is no surface placement; the graph appears at the session origin.
- Tests: same file as above (disabled-row check only).

### xr-exit -- Leave VR or AR

- User can: end the immersive session and return to 3D.
- UI: **Mode** tool > **Exit VR** / **Exit AR** (top row, only while immersive); picking **3D** also exits.
  Quick actions "Exit VR or AR". In the headset, the browser's own exit gesture.
- Availability: master.
- Code: `graphty/src/workspace/toolbar/commands.ts:349-371`; `WorkspaceToolbar.tsx:155-168`.
- Tests: none.

### xr-entry-refusal -- Why VR/AR could not start

- User can: see a notice when the browser refuses the session (`xrEntryFailureWords`), and an undo-history
  line "entering VR/AR".
- UI: error notice under the toolbar after picking VR/AR.
- Availability: master.
- Code: `graphty/src/workspace/inspector/words.ts:960-990`; `toolbar/commands.ts:94-104`;
  `graphty/src/workspace/frame/historyWords.ts:294`; usage count `privacy/useUsageEvents.ts:208-210`.
- Tests: unit only (`graphty/src/workspace/inspector/__tests__/xrWords.test.ts`); no browser test.

### xr-in-headset-interaction -- Touch, grab and move the graph in the headset

- User can (in VR/AR): point with controller rays or hands, select nodes, grab and drag nodes (depth
  amplified 10x), pinch/two-hand gestures to move/scale/turn the graph, near-touch with touch orbs.
- UI: none in the app; all element defaults once the session starts.
- Availability: implicit (master).
- Code: `graphty-element/src/cameras/XRInputHandler.ts`, `XRPivotCameraController.ts`,
  `twoHandGesture.ts`, `graphty-element/src/xr/laserOnRows.ts`, `xr/guardXRFrame.ts`.
- Limits: no app control over any input option; the app's panels (Style, Data, Analyze ...) are not
  available inside the headset; camera keys and Save camera are disabled while immersive
  (`views-place/commands.ts:72-78,114-118`).
- Tests: none in the app (element has its own `xr` test project).

### xr-voice-assistant -- Talk to the assistant in the headset

- User can: if an AI assistant is connected (Settings > AI provider), hold B or Y (or pinch the wrist orb)
  to talk, point at nodes while talking, approve/deny a pending change with A/X, see transcript cards in the
  scene.
- UI: no app control; happens when entering VR/AR with the assistant linked.
- Availability: implicit (master), only with an assistant configured.
- Code: app enables the element's assistant with voice `graphty/src/workspace/assistant/connection.ts:167-178`
  (`voice: { review: true, output: "off" }`); element binds it to XR with all defaults
  `graphty-element/src/Graph.ts:11940-11947`, `graphty-element/src/ai/voice/xr.ts:62-65`.
- Limits: speech output is off (app sets `output: "off"`), so answers are cards only; button mapping not
  configurable from the app.
- Tests: none.

---

## B. Maps and globes

### map-layout -- Place nodes on a map or globe

- User can: lay the graph out by each node's location over a world map (flat) or a globe (3D).
- UI: canvas toolbar > **Layout** tool > list row **Map** (tagged Recommended for nodes with locations) >
  form > **Apply**. Disabled with its reason when no location column exists.
- Availability: master.
- Code: name `graphty/src/workspace/layout/methods.ts:42,54`; form special-casing
  `graphty/src/workspace/layout/LayoutForm.tsx:32-38,324-344,427-433,526-560`; default map scale 6
  `layout/methods.ts:228-234`; element `graphty-element/src/layout/LocationMapLayoutEngine.ts`,
  catalog `graphty-element/src/catalog/layouts.ts:521-531,858-870`.
- Tests: `graphty/src/workspace/layout/__tests__/LocationMap.real-element.test.tsx:212,371,391,401`;
  `LocationMapLoadFailure.real-element.test.tsx:49`.

### map-location-columns -- Tell the map which column holds the location

- User can: designate Latitude, Longitude, Coordinates, Country, Region or City columns; the form shows
  which column the map read and a note on what the locations held.
- UI: Map form > **Location** button (opens Data place) > Data > **Fields** > "+" > Latitude / Longitude /
  Coordinates / Country / Region / City. A detected column is preselected.
- Availability: master.
- Code: `graphty/src/workspace/data-place/words.ts:567-584`; `data-place/Fields.tsx:474-605`;
  `layout/LayoutForm.tsx:40-70` (locationLine, drawnLine); element `session.layout.locationColumns()`.
- Tests: `LocationMap.real-element.test.tsx:421,471,516,525`.

### map-place-names -- Place nodes by country, region or city name

- User can: map nodes whose data names a place instead of coordinates.
- UI: same as above (Country / Region / City field kinds).
- Availability: master (names looked up online from graphty.app/data/gazetteer/v1 on first use);
  pr:7799 makes it offline via the `@graphty/gazetteer` package (app gains the dependency).
- Code: master `graphty-element/src/layout/locationMap/gazetteer.ts:14`; PR
  `git show origin/feat/7786-gazetteer-package:graphty-element/src/layout/locationMap/gazetteer.ts`,
  `graphty/package.json` (+1 line in that PR).
- Limits: the layout's `gazetteer` option (own source, or `false`) has no dedicated control.
- Tests: none in the app that use place names specifically (element `test/layout/locationMap/place-names.test.ts`).

### map-globe-vs-flat -- Globe or flat map

- User can: choose a globe (3D) or flat map (2D); in 3D a flat map gets arcs over it.
- UI: Map form > **Shape** 3D | 2D (writes `mapDimension`); also toolbar Mode 2D/3D.
- Availability: master.
- Code: `layout/LayoutForm.tsx:132-185` (mapShapeOf, shapePicked).
- Tests: `LocationMap.real-element.test.tsx:234,258,628`.

### map-basemap-choice -- Choose the picture under the map

- User can: pick Natural Earth, Natural Earth gray, OpenStreetMap, OpenTopoMap, NASA Blue Marble, Blue
  Marble with sea floor, Sentinel-2 cloudless, USGS Topo (US), USGS Imagery (US), or None. Swaps under nodes
  that stay put.
- UI: Map form > **Map** select, grouped Plain / Light / Satellite / Streets / Topographic / Custom / Off.
- Availability: master.
- Code: `graphty/src/workspace/layout/MapSourceFields.tsx:35-61,142-187`; catalog
  `graphty-element/src/catalog/basemaps.ts:34-52`.
- Tests: `LocationMap.real-element.test.tsx:276,331`.

### map-custom-tiles-image -- Use my own tiles or picture

- User can: point at a tile template URL with its credit, or one image (URL or a file from the computer,
  kept in the project).
- UI: Map select > **Tiles** or **Image** > **Address** (file row: type URL, choose or drop file) and credit
  field. "Not reachable" error on a bad address.
- Availability: master.
- Code: `MapSourceFields.tsx:84-96,188-260`.
- Limits: credits are data only (`basemapStatus.attribution`), never drawn on the canvas (element rule).
- Tests: `LocationMap.real-element.test.tsx:356`.

### map-auto-detail -- Sensible map picture chosen automatically

- User can: get a street map under city-scale data and Blue Marble under a world globe, without choosing.
- UI: none; happens on first map draw when no map is chosen; then shown in the Map select.
- Availability: master.
- Code: `graphty/src/workspace/canvas/CanvasOverlays.tsx:200-240` (useDetailedMapForSmallData);
  `graphty/src/constants/globe.ts:15`.
- Tests: `LocationMap.real-element.test.tsx:587,600,609`.

### map-unplaced -- Nodes with no place

- User can: see "N of M nodes unplaced" with **Select**; choose tray / leave / hide.
- UI: notice under toolbar; Map form option **Unplaced**.
- Availability: master.
- Code: `CanvasOverlays.tsx:256-312`; option `LocationMapLayoutEngine.ts` (`unplaced`).
- Tests: `LocationMap.real-element.test.tsx:538,559`.

### map-advanced-options -- Map extent, size and overlap

- User can: fit to data or whole world (Extent), size, map scale, spread or stack same-place nodes (Overlap /
  "Same place"), location format, flat node scale.
- UI: Map form generic option rows (projection, location, latitude, longitude, mapDimension hidden).
- Availability: master.
- Code: `layout/LayoutForm.tsx:32-38,536-555`; options `LocationMapLayoutEngine.ts:55-175`.
- Tests: `LocationMap.real-element.test.tsx:620`.

### map-screen-size -- Nodes keep one size on screen on a map

- User can: keep nodes the same pixel size at any zoom while the map is drawn (on by default).
- UI: Main menu > **Settings...** (Mod+,) > General > switch "Map layout automatically enables
  depth-independent size".
- Availability: master.
- Code: `graphty/src/workspace/settings/SettingsDialog.tsx:170-180`; `frame/ElementHost.tsx:102-108`.
- Tests: `LocationMap.real-element.test.tsx:670,691,700`.

### map-status -- Map loaded / unavailable

- User can: hear "Map shown" or "Map unavailable, showing Natural Earth" (polite status region).
- UI: status line announcement.
- Availability: master.
- Code: `CanvasOverlays.tsx:242-245,296-303`.
- Tests: `LocationMapLoadFailure.real-element.test.tsx` (partly).

### coordinates-layout -- Projected coordinates, no map

- User can: place nodes by latitude/longitude on a flat projection (equirectangular, Web Mercator, Equal
  Earth) with no map drawn.
- UI: **Layout** tool > **Coordinates** > form (Projection, Central meridian, Latitude, Longitude).
- Availability: master.
- Code: `layout/methods.ts:43`; `graphty-element/src/layout/GeographicLayoutEngine.ts:30-61`.
- Tests: none specific.

### globe-look -- Earth-from-space look

- User can: see the globe with an atmosphere glow on a near-black sky.
- UI: none (fixed by the app).
- Availability: master.
- Code: `graphty/src/constants/globe.ts:7`; `frame/ElementHost.tsx:142`.
- Limits: `globeLook.sun` (day/night terminator) not exposed.
- Tests: `LocationMap.real-element.test.tsx:600`.

---

## C. 3D models (babylonjs-models)

### model-load-custom -- Load a 3D model into the project

- User can: add a model from a file, a folder (model plus textures), a .zip, a web address or a drop;
  several models at once (step through, check which to add, name them); progress with Cancel load.
  Formats per babylonjs-models detection (glb, gltf+bin, obj, stl, fbx, babylon, usd/usdz, zip ...).
- UI: Main menu > **Add custom model...** (dialog "Load custom model": Model address field, Choose file,
  Choose folder, drop zone), or Style > Shape > Model... > **Add custom model...**; Quick actions.
- Availability: master.
- Code: `graphty/src/workspace/style/commands.ts:112-125`; `frame/menus.tsx:157`;
  `style/CustomModelDialog.tsx` (accept list `:42-47,1641`, assets API `:1148-1509`); words
  `style/words.ts:2139-2260`.
- Tests: `graphty/src/workspace/style/__tests__/CustomModelDialog.real-element.test.tsx:350-588`;
  `ModelFormats.real-element.test.tsx:292-393`; `CustomModelSetAndTextures.real-element.test.tsx`;
  `CustomModelTakeBack.real-element.test.tsx`.

### model-as-node-shape -- Draw nodes as a 3D model

- User can: replace a layer's node shape with a sample model (Box, Server, Person, Tree) or a project model;
  remove it with the line's minus; undo.
- UI: Style tab > layer > **Shape** line > list end **Model...** > Models pop-over (Samples grid, "In this
  project" grid; arrow-key walk).
- Availability: master.
- Code: `style/ModelField.tsx:1-200`; `style/ModelsPopover.tsx:150-233`; catalog
  `graphty-element/src/catalog/models.ts:33-55`.
- Tests: `style/__tests__/ModelsPopover.real-element.test.tsx:61,223,242,258`;
  `graphty/src/workspace/__tests__/NodeModelsOffered.real-element.test.tsx:19`.

### model-missing-parts -- Supply a model's missing textures

- User can: see missing pictures, give them by Choose, drop, or Use file (map a differently named file), or
  load without them.
- UI: Load custom model dialog Files list; Style > Shape > **Parts** pop-over.
- Availability: master.
- Code: `style/PartsPopover.tsx:24,420-448`; `CustomModelDialog.tsx:1383-1458`.
- Tests: `style/__tests__/ModelParts.real-element.test.tsx:192-269`; `CustomModelDialog.real-element.test.tsx:399,428`.

### model-settings -- Orient, color and animate a model

- User can: turn/tip the model (rotate buttons, Up), set its color, textures, light/wireframe (per layer),
  play an animation clip or hold a pose at a chosen time.
- UI: model's **Model settings** button (dialog Name row, or Shape line) > pop-over (Animation: Playing /
  Still, clip, Pose slider; Textures; For this layer).
- Availability: master.
- Code: `style/ModelSettings.tsx`; `style/ModelField.tsx:406`; words `style/words.ts:2175-2212`.
- Tests: `ModelsPopover.real-element.test.tsx:131,182`.

### model-picture-fill -- Picture fill on a node

- User can: fill a node with a picture (Fill > Picture).
- UI: Style > Fill line > **Picture** pop-over.
- Availability: master.
- Code: `style/ModelField.tsx:1-5`; `style/PicturePopover.tsx`.
- Tests: `NodeModelsOffered.real-element.test.tsx:19`.

---

## D. WebGPU acceleration

### gpu-policy -- Use the GPU or not

- User can: choose Automatic / Off / Required for GPU acceleration of layouts and algorithms; see "Now: on
  (vendor arch)" / "Now: off. reason".
- UI: Main menu (or rail gear) > **Settings...** (Mod+,) > **Performance** > "GPU acceleration" segmented
  control.
- Availability: master.
- Code: `graphty/src/workspace/settings/SettingsDialog.tsx:268-317`; `settings/preferences.ts:24-31`
  (`graphty.acceleration.v1`); `frame/ElementHost.tsx:242`; element `graphty-element/src/acceleration/`.
- Tests: `graphty/src/workspace/settings/__tests__/Performance.real-element.test.tsx:50`.

### gpu-status-chip -- Is WebGPU on?

- User can: read "WebGPU: enabled/disabled" in the status bar.
- UI: status bar chip (left of the site chip). Start page also says "GPU accelerated".
- Availability: master.
- Code: `graphty/src/workspace/frame/WebGpuChip.tsx:11-22`; `frame/useAccelerationStatus.ts:33-51`;
  `frame/Frame.tsx:265`; `start/StartScreen.tsx:196-198`.
- Tests: `graphty/src/workspace/frame/__tests__/WebGpuChip.real-element.test.tsx:28`.

### gpu-only-engines -- GPU-only layout engines and algorithms

- User can: pick the "spring-electrical" force engine (computed on an accelerator) and GPU-needing
  algorithms; without a GPU they are disabled with "Needs hardware acceleration..." / "Needs a graphics card
  this browser does not offer".
- UI: Layout tool list (engine rows under Force); Analyze popover rows.
- Availability: master.
- Code: `layout/words.ts:26`; `layout/refusalWords.ts:57-58`; `analyze/words.ts:823-824`.
- Tests: none specific.

---

## E. Accessibility

### canvas-accessible-name -- Screen reader hears the drawing and the selection

- User can: hear the canvas as an image named "Graph drawing", and (element default) the selected nodes'
  names announced when the selection changes; the app adds its own polite announcements (framed, neighborhood,
  tour stops).
- UI: none (automatic).
- Availability: implicit (master).
- Code: `frame/ElementHost.tsx:224`; `graphty-element/src/a11y/ScreenReader.ts:148-260`.
- Limits: no `accessibleDescription` (no counts/legend description), default announcement wording (English
  names joined by commas, the element's default, possibly doubled with the app's own status line).
- Tests: `graphty/src/workspace/__tests__/AccessibleNames.real-element.test.tsx` (app control names, not
  the canvas description).

### single-key-shortcuts -- Turn off one-key shortcuts

- User can: disable single-key shortcuts so speech input cannot trigger them.
- UI: Settings > **Accessibility and input** > "Single-key shortcuts".
- Availability: master.
- Code: `settings/SettingsDialog.tsx:246-261`.
- Tests: `graphty/src/workspace/time/__tests__/TimelineDock.real-element.test.tsx` (uses it).

### reduced-motion -- Less motion

- User can: get no glides, no auto-rotate, settled layouts shown once, by the OS reduced-motion setting;
  turn shader motion off/on.
- UI: OS setting (no app toggle for camera/layout motion); Quick actions "Motion off" / "Motion on" (shader
  motion); Auto-rotate disabled "Reduced motion is on".
- Availability: master.
- Code: `frame/ElementHost.tsx:141`; `settings/commands.ts:46-62`; `toolbar/commands.ts:238-241`.
- Tests: none specific.

### keyboard-shortcuts-dialog -- See every key, including the canvas's own

- User can: list app shortcuts and the drawing's camera keys (group "Drawing").
- UI: **?** key, or Main menu > **Keyboard shortcuts**.
- Availability: master.
- Code: `graphty/src/workspace/frame/HelpDialogs.tsx:48-90`; `frame/commands.ts:181-185`.
- Tests: `graphty/src/workspace/frame/__tests__/Workspace.real-element.test.tsx`.

---

## F. Cameras

### canvas-keyboard-camera -- Move the camera with keys

- User can: with the canvas focused, in 3D: W/= zoom in, S/- zoom out, arrows turn, A/D roll; in 2D: WASD
  or arrows pan, =/- zoom, Q/E roll.
- UI: click/Tab to the canvas, press keys.
- Availability: implicit (master).
- Code: `graphty-element/src/catalog/canvasKeys.ts:40-60`; app reserves them
  `graphty/src/workspace/keys/keys.ts:28,129-137`.
- Tests: none in the app that press them.

### camera-fit -- Fit, Fit selection, zoom

- User can: frame the whole graph (0), the selection (F, announced), zoom in/out in 2D.
- UI: toolbar **Camera** tool menu: camera rows, **Fit to graph**, **Fit selection**, (2D) **Zoom in**,
  **Zoom out**.
- Availability: master.
- Code: `toolbar/commands.ts:284-328`; `WorkspaceToolbar.tsx:272-285`.
- Tests: `toolbar/__tests__/CameraViews.real-element.test.tsx:150,213`.

### camera-auto-rotate -- Turn the 3D view slowly

- UI: Camera menu > **Auto-rotate** (key 9). Disabled in 2D and under reduced motion. Speed fixed 0.15 rad/s.
- Availability: master.
- Code: `toolbar/commands.ts:230-245`; `frame/ElementHost.tsx:52,231`.
- Tests: `CameraViews.real-element.test.tsx:150,213`.

### camera-focus-selected -- Camera glides to what I pick

- UI: Camera menu > **Focus selected** switch (writes `pivotOnSelection`).
- Availability: master.
- Code: `toolbar/commands.ts:246-254`; `frame/ElementHost.tsx:123-128`.
- Tests: `CameraViews.real-element.test.tsx:150`.

### camera-starting-views -- Top, Bottom, Front, Side, Isometric

- User can: jump to standard views; they recompute from the graph ("Recomputed from ...").
- UI: Camera menu rows; keys 7 (Top), 1 (Front), 3 (Side); Views place > Cameras cards.
- Availability: master.
- Code: `graphty/src/workspace/Workspace.tsx:153-163`; `views-place/CamerasSection.tsx:76-90`; element
  catalog `graphty-element/src/catalog/cameras.ts:32-80`.
- Tests: `CameraViews.real-element.test.tsx:232,264`; `graphty/src/workspace/__tests__/camera-views.real-element.test.tsx`.

### camera-save-manage -- Save and manage cameras

- User can: save the current camera (V), go to it, rename, bind a digit key, duplicate, delete, reorder
  (drag grip or Alt+Up/Down), read its details (kind, position, target, distance, field of view, zoom, pan,
  turn); undoable; saved in the project.
- UI: **V**; left rail **Views** > Cameras section (Save camera, "Go to <name>", Key list).
- Availability: master.
- Code: `views-place/commands.ts:64-130`; `views-place/CamerasSection.tsx:76-376`; `frame/Rail.tsx:35-42`.
- Tests: `views-place/__tests__/ViewsPlace.real-element.test.tsx:240-458`;
  `graphty/src/workspace/state/__tests__/Camera.reload.real-element.test.tsx`.

### camera-tours -- Camera tours

- User can: build a tour of camera stops and pauses (fly-in, stay, wait seconds; easing Linear / Ease in /
  Ease out / Ease in and out), play it, see "Stop N of M", stop it (Esc or the Stop tool), export as video.
- UI: Views place > **Video tours** (New tour, Add camera to, Add pause to, Easing, Play, Stop tour);
  Camera tool becomes Stop while playing; Export dialog Tour video.
- Availability: master.
- Code: `views-place/ToursSection.tsx:32-360`; `views-place/TourStops.tsx:78-404`;
  `WorkspaceToolbar.tsx:288-365`; `export/TourVideoOutput.tsx`.
- Tests: `views-place/__tests__/OwnersTour.real-element.test.tsx`; `ViewsPlace.real-element.test.tsx`;
  `CameraViews.real-element.test.tsx:307`; `export/__tests__/TourVideoOutput.real-element.test.tsx`.

### view-2d-3d -- Switch 2D and 3D

- UI: Mode tool > **2D** / **3D**; key **5**.
- Availability: master.
- Code: `toolbar/commands.ts:329-358`; `WorkspaceToolbar.tsx:169-180`.
- Tests: `toolbar/__tests__/tasks.real-element.test.tsx:321`.

---

## G. Layout transitions

### layout-transition -- How nodes travel to the next layout

- User can: pick None, Glide, Staggered glide, Arc move, Swirl, Fade through, Collapse and bloom, Particle
  morph; set Seconds (0-30) and each transition's parameters (Easing, Stagger, From, Height, Turns, Hold,
  Particles, Curl). One undo step; saved in the project.
- UI: Layout tool > any layout form > **Transition** select, Seconds, settings rows.
- Availability: master.
- Code: `graphty/src/workspace/layout/TransitionRow.tsx:22-99`; `layout/LayoutForm.tsx:557`; element
  `graphty-element/src/transitions/registry.ts`, `transitions/presets/*.ts`.
- Tests: `graphty/src/workspace/layout/__tests__/Transition.real-element.test.tsx:83`;
  `graphty/acceptance/canvas-uat.mjs:221-252` (Playwright, picks a transition).

---

## H. Pointer and touch input (implicit)

### canvas-pointer-input -- Click, drag, zoom, pinch, pen

- User can: click to select, drag a node (pins it, element default `pinOnDrag`), drag the background to
  orbit/pan, wheel zooms toward the pointer, pinch on touch, hover with a pen; camera drags hover nothing.
- UI: the canvas.
- Availability: implicit (master); `zoomToPointer` and `hoverWhileDragging: false` set by the app.
- Code: `frame/ElementHost.tsx:123-128,238`; `graphty-element/src/cameras/OrbitInputController.ts`,
  `TwoDInputController.ts`, `graphty-element/src/input/penHover.ts`.
- Tests: covered by selection/canvas inventories (e.g. `graphty/acceptance/canvas-uat.mjs`).

---

## Near-misses

### Element can do it, the app does not expose it (element-only)

- **Minimap / overview** (`minimap`, `getOverview`, `overview-changed`): `graphty-element/src/graphty-element.ts:3555-3612,6530-6552`. No app control.
- **Rectangle and lasso selection** (`layoutBehavior.selection.region: "rectangle" | "lasso"`, Shift-drag):
  `graphty-element/src/input/RegionSelectGesture.ts:1-7`, `config/GraphBehavior.ts:365`. App leaves it "off".
- **Screen-reader node list** (`accessible-node-list`: off-screen list, Tab stop, Up/Down/Home/End, Enter
  selects): `graphty-element.ts:1240-1262`. Not set.
- **Accessible description of the drawing** (`accessibleDescription(facts)`: counts, legend, selection) and
  custom `accessibleAnnouncement`: `graphty-element.ts:1180-1235`. Not set.
- **In-headset menu** (`xr.menu` cards, `xr-menu-select` event): `config/xr-config-schema.ts:205-222`,
  `xr/menu.ts`. Not used, so nothing app-side is reachable inside VR.
- **XR tuning**: reference space, optional features (hit-test, anchors), hand tracking/near interaction
  switches, z-amplification, XR assistant button mapping and labels: `config/xr-config-schema.ts`.
- **Element XR buttons** on the canvas: deliberately off (`ui.enabled: false`).
- **WebGPU renderer** (`renderer="webgpu"|"auto"`, `rendererStatus`, `restartRenderer`):
  `graphty-element.ts:7420-7440,7700-7735`. App always draws with WebGL.
- **Acceleration threshold** (`acceleration-min-nodes`): `graphty-element.ts:7735-7760`.
- **Linked cameras** across views (`linkCameras`): `graphty-element/src/cameras/linkCameras.ts`.
- **Camera transition duration** (`cameraTransitionDuration`), **starting camera distance**
  (`startingCameraDistance`), `autoRotateResume`, `fitBounds: "turning"`: `graphty-element.ts:4149-4260`,
  `config/GraphBehavior.ts:153-198`.
- **Camera preset export** (`exportCameraPresets`): `graphty-element.ts:5229`.
- **Globe sun / day-night** (`globeLook.sun`): `config/Basemap.ts:187-210`.
- **Map projection choice and custom gazetteer source** for the Map layout: options exist
  (`LocationMapLayoutEngine.ts` `projection`, `gazetteer`) but the form hides projection by design.
- **Expand on click** (`layoutBehavior` node expansion trigger click/double-click with `fetchNodes`):
  `config/GraphBehavior.ts:235-245,386-396`.
- **z-amplified drag on desktop** (`enableZAmplificationInDesktop`).

### A user might expect it, nobody offers it

- Any app panel (Style, Data, Analyze, Filters) inside VR/AR; teleport or fly locomotion; AR placement on a
  table (hit-test/anchors); shared multi-user XR session.
- A browser test that actually enters an XR session (only the disabled rows are tested).
- Choropleth (shading countries/regions by a value) and region outlines on the map; time animation synced
  to the map; per-map export with tiles; map search / go-to-place.
- An in-app reduced-motion switch for camera and layout motion (only the OS setting, plus shader Motion off).
- A keyboard walk from node to neighbor on the canvas, a text alternative listing nodes for screen readers,
  high-contrast canvas theme.
- Choosing the renderer or seeing a GPU-time readout per layout/algorithm run.
- Importing a model to use as scene context (a backdrop mesh not tied to nodes), or models on edges.
