# Inventory: export, notes and time (graphty app)

Scope: everything a graphty app user can do to get things OUT of the app (images, video, data files,
reports, style/recipe/project files), to write notes about the graph, and to move through time
(timeline dock, playback, time filtering). Read from origin/master plus the in-development list
(tmp/app-coverage/in-development.md); none of the open feature pull requests change this area
(PR 1677 touches graphty-element/src/screenshot/figure.ts and the notes style tests only, with no
app change), so every row is `master` unless it names the `file-styles` experiment.

Paths are relative to the repository root. "Browser tests" are vitest browser-mode files
(`*.real-element.test.tsx`, run in Chromium through @vitest/browser-playwright, see
graphty/vitest.config.ts line 27) and Storybook stories with play functions. No Playwright
acceptance route in graphty/acceptance/routes.mjs drives this area.

Feature count: 52 (Export 22, Notes 11, Time 19).

---

## A. Export

### EX-OPEN -- open the Export dialog

- What: open one dialog that exports data, an image, a report, the styles, the recipe or the whole project.
- How: Main menu > Export... (the File list); key Mod+E; the command search (keywords csv, spreadsheet, data, download).
  Opens on Data with the node table as CSV, or the edge table when the table dock is showing edges.
  Left list "What to export": Data, Image, Report, Styles, Recipe, Project.
- Availability: master.
- Evidence: graphty/src/workspace/export/commands.ts:10-40 (file.export, Mod+E, disabled "No project is open" / "The graph is still loading");
  graphty/src/workspace/commands/registry.ts:216 (FILE_LIST); graphty/src/workspace/export/ExportDialog.tsx:79-86 (OUTPUTS), 159-196 (opening rules), 308-358 (modal, PageList).
- Limits: Video is not in the list (only a tour opens it). Clicking the backdrop closes; Escape closes unless a settings popout is open.
- Browser tests: graphty/src/workspace/export/**tests**/ExportDialog.real-element.test.tsx ("opens Mod+E on the nodes"), export-doors.real-element.test.tsx ("opens Ctrl+E on Data with the edges table..."); jsdom-only: ExportDialog.test.tsx; story: graphty/src/workspace/export/ExportDialog.stories.tsx.

### EX-OPEN-TABLE -- export from the table dock

- What: export the table you are looking at.
- How: table dock > "Table options" (... button) > Export... -- opens Data on the nodes or edges table showing.
- Availability: master.
- Evidence: graphty/src/workspace/table/TableDock.tsx:335-358.
- Browser tests: graphty/src/workspace/table/**tests**/TableDock.real-element.test.tsx (Export menu), export-doors.real-element.test.tsx ("counts the edge table").

### EX-OPEN-SOURCE -- export one data source

- What: export only the records one loaded source brought.
- How: Data place > Sources list > a source row's menu > Export... -- opens Data with Scope set to that source (only when more than one source is loaded; this opening only).
- Availability: master.
- Evidence: graphty/src/workspace/export/commands.ts:42-51; ExportDialog.tsx:170-173.
- Browser tests: export-doors.real-element.test.tsx ("opens a source row").

### EX-IMG -- export a picture of the graph

- What: save a PNG, JPEG or WebP of the canvas with a live preview.
- How: Export > Image. Fields: Preset (To share, For print, Thumbnail, For documentation, Custom); Camera (Current camera, then each saved camera, an unusable one disabled with its reason); Size (1x, 2x, 4x with the pixel size, e.g. "2x 2560 x 1440", or 400 x 300; sizes the browser cannot make are disabled with the reason under Size); Format (PNG, JPEG, WebP); Background (Canvas color, Transparent -- Transparent disabled for JPEG); Legend checkbox and Corner (Top left/Top right/Bottom left/Bottom right). Export downloads `<project>_<camera>.<ext>`; a notice "Exported <file>".
- Availability: master.
- Evidence: graphty/src/workspace/export/CameraImageOutput.tsx:85-201; outputParts.tsx:27-128 (Preset, Size, Format, Background), 146-240 (preview, footer); outputHooks.ts (useImagePreview 480 px preview, useRefusedSizes via canCaptureScreenshot, useImageCapture); choices.ts:342-436 (preset labels, capture options; selection never drawn, `showSelection: false`), 443-463 (file names); element presets graphty-element/src/catalog/screenshotPresets.ts:44-57.
- Limits: sizes only 1x/2x/4x/400x300; selection highlight is always left out; no custom width/height, background color, title or anti-aliasing choice.
- Browser tests: ExportDialog.real-element.test.tsx ("offers Image under Main menu > Export...", "offers Transparent for PNG and WebP but not JPEG", "keeps Transparent when For documentation follows a JPEG preset").

### EX-IMG-COPY -- copy the picture to the clipboard

- What: put the image on the clipboard instead of downloading.
- How: Export > Image > Copy. Notice "Copied the image"; a refusal shows "Copy refused by the browser".
- Availability: master.
- Evidence: outputParts.tsx:229-231; outputHooks.ts (capture with destination "clipboard", clipboardStatus check).
- Browser tests: none found that presses Copy.

### EX-IMG-SETTLE -- capture while the layout is still moving

- What: when the layout has not settled, choose to capture now or wait again.
- How: after Export/Copy, a yellow "Layout still moving" alert with Capture now and Try again buttons.
- Availability: master.
- Evidence: outputParts.tsx:172-173, 220-226; outputHooks.ts (E_NOT_SETTLED handling).
- Browser tests: none.

### EX-IMG-CAMERA -- export an image from a saved camera

- What: export a picture taken from a saved camera without changing your own view.
- How: Views place > Cameras > a camera card's menu > Export image... -- opens the dialog titled "Export image" with that camera chosen (no output list).
- Availability: master.
- Evidence: graphty/src/workspace/views-place/CamerasSection.tsx:230-238; ExportDialog.tsx:180-183, 256-263; viewChoice.ts (Camera list, missing camera kept with reason).
- Browser tests: ExportDialog.real-element.test.tsx ("opens a camera").

### EX-VID -- export a video of a tour or a still camera

- What: record the canvas as a video file, either flying a saved tour or holding a camera still.
- How: Views place > Tours > a tour card's menu > Export video... -- dialog "Export video". Motion: Tour / Still. Tour: Tour select and its Length (read only). Still: Camera select and Length 3 s / 5 s / 10 s. Frame rate 30 fps / 60 fps. Frames: the estimated frame count, in warning color with "This browser may drop frames at this rate. N fps is recommended." Record starts it; a progress bar and "Stop n of m" show; Stop (or Escape, or the close button) cancels with nothing saved, a second Escape closes. When motion is reduced an opaque layer covers the canvas while it records. Saved as `<project>_<tour>.webm` or .mp4 (browser's choice); the notice says how many frames were dropped.
- Availability: master.
- Evidence: graphty/src/workspace/views-place/ToursSection.tsx:88-96; graphty/src/workspace/export/TourVideoOutput.tsx:206-250 (fields), 265-367 (record, cancel, estimate); outputParts.tsx:250-346 (Length, Frame rate, Record footer); choices.ts:466-517 (captureAnimation options, format "auto", frames words); outputHooks.ts `recorded`; ExportDialog.tsx:201-212 (Escape stops, reduced-motion cover).
- Limits: no video from the generic Export list; still length only 3/5/10 s; no resolution, bitrate or explicit WebM/MP4 choice; failure words for tab hidden, canvas resized, camera moved, mode changed (choices.ts:273-278).
- Browser tests: graphty/src/workspace/export/**tests**/TourVideoOutput.real-element.test.tsx (all six cases); ExportDialog.real-element.test.tsx ("opens a tour", "records a short tour...", "stops a recording on the first Escape...", "covers the canvas with an opaque layer...").

### EX-DATA -- export the graph as a data file

- What: write the graph to a file another tool reads.
- How: Export > Data > Format. Grouped "Tables": CSV, Gephi CSV, Neo4j CSV; "Network files": Graphty JSON (first), Node-link JSON (NetworkX), Cytoscape.js JSON, JSON Graph Format, graphology JSON, vis.js JSON, d3 JSON, OBO Graphs JSON, GraphML, GEXF, GML, DOT, Pajek NET, XGMML, CX2, CX, Cytoscape Session (zip). The format's key options appear as fields (e.g. CSV's Table: nodes or edges); rarer ones sit behind a "Format settings" gear at the end of the Format row (Unwritable Ids, Mixed Directions, Include Notes, Groups by Rank, List Separator, Quote Character, Neo4j Tables, and so on). Export downloads `<project>_<table or graph>.<ext>`.
- Availability: master.
- Evidence: graphty/src/workspace/export/DataOutput.tsx:454-733 (Format 606-639, options 585-597); choices.ts:132-231 (format rows, app defaults `styles: true, sanitizeIds: "mangle", groupRanks: true`); graphty-element/src/catalog/formats.ts:289-297 (JSON dialects), 577-602 (CSV variants), 607-800 (formats; OBO, SIF and Excel are import-only); graphty-element/src/catalog/writerRegistry.ts:40-140 (common writer options).
- Limits: OBO, SIF and Excel cannot be written; text node ids are rewritten for formats that need integers (original kept in the file).
- Browser tests: ExportDialog.real-element.test.tsx ("saves the node table with the run", "saves a graph with text ids as GML, and a Cytoscape session as its zip file", "closes only the format"); DataOutput.real-element.test.tsx ("keeps the advanced options behind the Format row", "draws no settings button for a row with no options"); export-doors.real-element.test.tsx ("groups formats into Tables and Network files...").

### EX-DATA-SCOPE -- choose which records to export

- What: export everything, only what is shown, the selection, a kept set, or one source.
- How: Export > Data > Scope: All, Shown, Selection (only when something is selected), each kept set holding records, each source (with more than one). Each entry shows its counts ("Shown 40 of 115 nodes, 80 of 613 edges"); chips beside Columns repeat the counts.
- Availability: master.
- Evidence: DataOutput.tsx:208-264 (scopeOptions, scopeLabel), 641-653, 363-380; choices.ts:67-98.
- Limits: Graphty JSON ignores scope and columns (it is the whole project).
- Browser tests: ExportDialog.real-element.test.tsx ("writes what is shown, the layers alone and a recipe without node ids").

### EX-DATA-COLUMNS -- choose which columns to export

- What: leave columns out of the file.
- How: Export > Data > Columns button "n of m" opens a checklist of every loaded column and every algorithm result column; hidden columns start unchecked.
- Availability: master.
- Evidence: DataOutput.tsx:174-187, 321-340, 654-685.
- Browser tests: ExportDialog.real-element.test.tsx ("saves the node table with the run").

### EX-DATA-PREVIEW -- preview the file and what it loses

- What: see the first lines of the file and what the chosen format drops before saving.
- How: Export > Data shows a preview box (first 6 lines; binary formats say "<format>: no preview"), a yellow "Lost in <format>: ..." line and a gray "Not in <format>: ..." line, each with a Details button listing the columns and counts.
- Availability: master.
- Evidence: DataOutput.tsx:509-541 (preview), 391-410, 57-130 (loss rows); choices.ts:233-252; graphty/src/workspace/export/lossWords.ts.
- Browser tests: DataOutput.real-element.test.tsx ("previews the file", "words the warnings...", "notes what CSV never holds quietly..."); export-doors.real-element.test.tsx ("says what a file loses in one counted line...").

### EX-DATA-REFUSE -- told when a file cannot be written

- What: a red "Not written" alert says why (too large, format cannot hold this graph, out of memory...).
- Availability: master.
- Evidence: DataOutput.tsx:39-48, 418-424, 548-583; choices.ts:258-312.
- Browser tests: DataOutput.real-element.test.tsx ("says a file the format refuses is not written, in the app...").

### EX-DATA-STYLES -- write the graph's styles into the file

- What: formats that can hold colors and sizes get the graph's style layers; formats that cannot say so.
- How: Export > Data: an "Include styles" option on formats that keep styles; "No styles" under Format for CSV-like formats; before saving a format that keeps only some styles, an orange "Styles lost in <format>" box with Details, a line on whether the layers come back, and Save anyway / Choose another format.
- Availability: flag:file-styles.
- Evidence: DataOutput.tsx:488-491, 563-569, 688-710; choices.ts:114-160 (writesNoStyles, option left out); graphty/src/workspace/features.ts (fileStylesOn).
- Browser tests: graphty/src/workspace/export/**tests**/style-loss-warning.real-element.test.tsx (three cases).

### EX-REPORT -- write a Markdown report

- What: one Markdown document with a picture, notes, pinned results, data issues, data changes, methods and data tables, plus your own summary and findings.
- How: Export > Report. Title (defaults to the project name), Row cap (rows per table, default 20), Sections checklist with counts: Image, Notes, Pinned items, Validation report, Data changes, Methods, Data tables; Summary and Findings text areas; Generate report downloads `<project>_report.md` (the image embedded as a data URL, taken as the canvas stands).
- Availability: master.
- Evidence: graphty/src/workspace/export/ReportOutput.tsx:96-368 (generate 129-151); report.ts:23-389 (reportMarkdown 256+); choices.ts:543-575.
- Browser tests: ExportDialog.real-element.test.tsx ("writes a report of the chosen sections with the reader...", "puts the canvas in the report, and saves the report").

### EX-REPORT-PIN -- pin results to the report

- What: choose which algorithm results go into the report, each with a note.
- How: Data place > a run row menu > Pin to report / Unpin from report (also in the inspector's result header menu); in Export > Report a "Pinned items" group lists each pinned result with a Note field and an Unpin button.
- Availability: master.
- Evidence: graphty/src/workspace/data-place/resultItems.ts:78-91; graphty/src/workspace/inspector/Inspector.tsx:348-353, 569; ReportOutput.tsx:102-117, 280-314; report.ts:54-63, 179-200.
- Limits: pins live in the workspace (kept across reload) and are cleared when another project opens; they are not saved in the project file.
- Browser tests: ExportDialog.real-element.test.tsx ("writes a report of the chosen sections...").

### EX-REPORT-CONFIG -- save and share report layouts

- What: keep a report's title, row cap and sections under a name and reuse it on any graph or another browser.
- How: Export > Report > Saved select; "Save report" (+); "Saved reports" (...) menu: Import report..., Export report (JSON), Delete report.
- Availability: master.
- Evidence: ReportOutput.tsx:153-187, 204-241; graphty/src/workspace/export/reportConfigs.ts (browser storage key graphty.reportConfigs.v1, file kind graphty-report).
- Browser tests: none (jsdom unit: export/**tests**/reportConfigs.test.ts).

### EX-REPORT-ISSUES -- save the validation report or data changes alone

- What: download the data issues list or the cleaning steps as JSON or CSV.
- How: Export > Report > Save issues menu: Validation report (JSON), Validation report (CSV), Data changes (JSON), Data changes (CSV).
- Availability: master.
- Evidence: ReportOutput.tsx:55-62, 191-196, 339-361; report.ts:23-35, 351+.
- Browser tests: none.

### EX-STYLES -- export the style layers

- What: save the graph's style layers alone as a file.
- How: Export > Styles: "Layers n" badge, a preview, Export downloads `<project>_styles.style.json`.
- Availability: master.
- Evidence: graphty/src/workspace/export/DocumentOutput.tsx:369-461 (styles 376-379).
- Browser tests: ExportDialog.real-element.test.tsx ("writes what is shown, the layers alone and a recipe...").

### EX-RECIPE -- export the recipe

- What: save the data steps and styles (naming columns, never nodes) to reapply to other data.
- How: Export > Recipe: badges Data sources, Columns, Joins, Layers, and an orange Left out count; preview; Export downloads `<project>_recipe.json`.
- Availability: master.
- Evidence: DocumentOutput.tsx:380-393.
- Browser tests: ExportDialog.real-element.test.tsx (same case as EX-STYLES).

### EX-PROJECT -- export the whole project file

- What: download the full project as one file.
- How: Export > Project: badges Nodes, Edges, Layers; Export first asks how to keep each 3D model named by web address, then downloads `<project>.graphty.json`.
- Availability: master.
- Evidence: DocumentOutput.tsx:394-419; graphty/src/workspace/project/actions.ts (askAssetChoices).
- Browser tests: none in the export tests (project save tests belong to the project area).

### EX-RECENT -- reopen a recent export

- What: redo an export with the same choices.
- How: Export dialog left column "Recent" lists the last 5 files (images, data and documents, not videos); clicking one reopens its output with its choices. Every output's choices survive a page reload.
- Availability: master.
- Evidence: ExportDialog.tsx:88-89, 232-252, 341-354; graphty/src/workspace/state/store.ts:666 (exportDraft kept).
- Browser tests: ExportDialog.real-element.test.tsx ("records a short tour, and the generic Export lists it under no Recent").

---

## B. Notes

### NT-PLACE -- the Notes place

- What: one list of every note in the project.
- How: left rail "Notes" button, or the command "Notes" (Go to group). Heading "Notes" with a "+" (Add note); "No notes." when empty.
- Availability: master.
- Evidence: graphty/src/workspace/frame/Rail.tsx:129-137; graphty/src/workspace/notes/commands.ts:13-20; graphty/src/workspace/notes/NotesPlace.tsx:534-600.
- Browser tests: graphty/src/workspace/notes/**tests**/Notes.real-element.test.tsx.

### NT-ADD -- write a note about the graph, a node, an edge, a selection or a result

- What: write a note attached to what you are looking at.
- How: key N, the "+" in the Notes place, or "Add note" in the inspector's ... menu for the graph, a node, an edge or several. It opens an editor at the top of the Notes place: "About" chips naming the targets, the note text, Tags (pick existing or type new), Save note (or Mod+Enter), Cancel (or Escape on an empty note). A run or measure in the inspector makes the note about that result; nothing inspected makes it about the graph.
- Availability: master.
- Evidence: notes/commands.ts:21-55 (key N, at most 64 targets); NotesPlace.tsx:142-269 (Editor); graphty/src/workspace/notes/words.ts:20, 32-57; graphty/src/workspace/inspector/kindMenus.ts:9-34.
- Limits: at most 64 targets ("A note can name at most 64 things"); plain text only; an unsaved draft survives reload (store.ts:680).
- Browser tests: Notes.real-element.test.tsx ("writes a note about the selected node with N and brings it back after save and reopen", "calls a node by its label..."); NoteDraftFocus.real-element.test.tsx (three cases); NotesFilter.real-element.test.tsx ("offers the tags in use on a new note...").

### NT-AUTHOR -- sign notes with your name

- What: notes carry the author name set in Settings.
- How: the editor shows "No author name" with Set name (opens Settings > General, "Your name") and Dismiss.
- Availability: master.
- Evidence: NotesPlace.tsx:195-223; graphty/src/workspace/settings/SettingsDialog.tsx:54-66.
- Browser tests: NotesFilter.real-element.test.tsx ("warns while no name is set until dismissed...", "tells each opened project the name kept in this browser").

### NT-LIST -- read notes with their targets and state

- What: each note shows its text, tag pills, target chips, author and time; a target that is filtered out, gone from the data or from an earlier run says so ("Not in the current graph", "Not in the data", "From an earlier run").
- Availability: master.
- Evidence: NotesPlace.tsx:282-433; notes/words.ts:105-145.
- Browser tests: Notes.real-element.test.tsx.

### NT-OPEN-TARGET -- go to what a note is about

- What: click a target chip to select that node or edge, open that result in the inspector, or clear the selection for a graph note.
- Availability: master.
- Evidence: NotesPlace.tsx:49-58, 385-394.
- Browser tests: Notes.real-element.test.tsx ("a click on empty canvas lets go of a selected run...").

### NT-DONE -- mark a note done or open again

- What: a check button toggles a note between open and done (done notes are struck through).
- How: the check icon on a note, "Mark done" / "Mark open".
- Availability: master.
- Evidence: NotesPlace.tsx:400-413.
- Browser tests: NotesFilter.real-element.test.tsx ("filters by status...").

### NT-DELETE -- delete a note

- What: delete a note (undoable with the app's Undo); focus moves to the next note, or to Add note when none is left.
- How: trash icon "Delete note", or the Delete key on a focused note; Arrow Up/Down move between notes.
- Availability: master.
- Evidence: NotesPlace.tsx:315-328, 352-366, 414-426; graphty-element/src/session/notes/types.ts:351 (remove is one undo step).
- Browser tests: Notes.real-element.test.tsx ("moves focus to the next note after a delete...").

### NT-FILTER -- filter and sort notes

- What: narrow the list and change its order.
- How: Notes place filter row: Status (All, Open, Done), Tag (when tags exist), Author (when authors exist), Sort (Newest, Oldest, Element). Kept across reload. "No matching notes." when the filter hides all.
- Availability: master.
- Evidence: NotesPlace.tsx:436-526, 539-561; notes/words.ts:145-166.
- Browser tests: NotesFilter.real-element.test.tsx ("filters by status, tag and author, and sorts by time and element").

### NT-INSPECTOR -- notes beside the thing they are about

- What: the inspector shows how many notes are about the inspected thing (a link to the Notes place) and a Notes tab listing them.
- Availability: master.
- Evidence: graphty/src/workspace/inspector/Inspector.tsx:404-418, 700-711, 749.
- Browser tests: none found that opens the inspector Notes tab.

### NT-SHARE -- notes in reports and exported files

- What: notes go into the Report's Notes section, and optionally into data files.
- How: Export > Report > Sections > Notes; Export > Data > Format settings > Include Notes (writes note count and text columns; off by default).
- Availability: master.
- Evidence: graphty/src/workspace/export/report.ts:279; graphty-element/src/catalog/writerRegistry.ts:75-86.
- Browser tests: ExportDialog.real-element.test.tsx ("writes a report of the chosen sections...") for the report; none for Include Notes.

### NT-SAVE -- notes saved with the project

- What: notes are part of the project and come back on reopen; Save as offers presets that leave notes out ("Share without notes") or keep only notes and the view ("Journal").
- Availability: master (Save as belongs to the project area).
- Evidence: graphty/src/workspace/project/saveV2Words.ts:46-54; graphty/src/workspace/project/SaveFilesV2Dialogs.tsx:447, 535.
- Browser tests: Notes.real-element.test.tsx ("...brings it back after save and reopen").

---

## C. Time

### TM-DESIGNATE -- choose which column is time

- What: tell the app which node or edge column holds times (dates, years, epoch numbers or plain numbers), optionally with an end column for intervals.
- How: (1) Data place > Fields > "+" > Time, pick the column; sub-rows Unit (Year, Epoch ms, Epoch s, Number; numeric columns only) and End (another column, or none). (2) A column's menu > "Set in Data" (opens Fields on the Time entry). (3) Overview (graph inspector) offers "Time: <column>" with "Set in Data" when a column reads as time. (4) Timeline settings > Time field (columns that read as time listed first under "Times"; None removes the timeline). A text column of dates becomes a date column in the same undo step. A refusal or a unit suggestion appears as a notice, the suggestion with a one-click action.
- Availability: master.
- Evidence: graphty/src/workspace/data-place/Fields.tsx:402-431, 690-752; data-place/attributeActions.ts:76-90; inspector/GraphValues.tsx:131-156; data-place/TimeCard.tsx:115-147; time/timeActions.ts:194-251.
- Limits: one start column per side (nodes or edges); no UI for GEXF-style spells or a parse zone (they are kept if a file brought them).
- Browser tests: Timeline.real-element.test.tsx ("designates the time field from the Data place", "refuses a column with no times...", "offers the column that reads as time as a door to Fields...", "reads a year column as years...", "makes the field one of intervals from the End row...", "keeps the Unit picked...", "picks the time field in the time card, and None takes the timeline away", "sets a number column"); TimelineShown.real-element.test.tsx; data-page/**tests**/TimeSuggestion.real-element.test.tsx; data-place/**tests**/Fields.real-element.test.tsx.

### TM-TOGGLE -- show or hide the timeline dock

- How: canvas toolbar "Timeline" button, key T. Only offered when a time field is set.
- Availability: master.
- Evidence: time/commands.ts:22-33; graphty/src/workspace/toolbar/WorkspaceToolbar.tsx:597; frame/Frame.tsx:188.
- Browser tests: Timeline.real-element.test.tsx ("shows and hides the timeline from its toolbar button and the T key", "leaves every toolbar button uncovered, and Timeline opens the dock").

### TM-HIST -- see how many nodes or edges fall in each time bin

- What: a histogram of nodes (or edges) over time; bars show what the filters keep over ghost bars of everything; bars outside the window dim; hovering a bar names its range and count; a selection draws a line over the bars ("Selection" legend) with per-bar selected counts; the dock names the total and the busiest bar for screen readers.
- Availability: master.
- Evidence: time/TimeDock.tsx:274-303, 619-700, 740-766, 801-842.
- Browser tests: TimelineDock.real-element.test.tsx ("names the selection...", "tells a hovered bar...", "names the total and the busiest bar...", "names the whole timeline...").

### TM-BRUSH -- set the time window by dragging

- What: narrow the drawing to a time window; only elements inside are drawn.
- How: drag the brush's "Window start" / "Window end" thumbs, drag the whole window from between the thumbs (the graph follows while dragging), tap a bar outside the window to jump there, or use arrow keys on a thumb. Each gesture is one undo step.
- Availability: master.
- Evidence: TimeDock.tsx:331-421 (windowAfter, brushGesture), 823-838.
- Browser tests: Timeline.real-element.test.tsx ("dragging the brush...", "drags the whole window from between its two handles..."); TimelineDock.real-element.test.tsx ("keeps a window...", "jumps the window to a tapped bar outside the brush, as one step", "moves the window by an arrow key on a thumb...").

### TM-ZOOM -- zoom the timeline axis

- What: zoom into a stretch of the histogram for finer bars without moving the window.
- How: mouse wheel or trackpad pinch over the bars, or two fingers in the dock; "Show whole timeline" button resets.
- Availability: master.
- Evidence: time/useTimeZoom.ts:1-229; TimeDock.tsx:433-468, 718.
- Limits: zoom is not saved; stops at bars one step wide.
- Browser tests: TimelineDock.real-element.test.tsx (zoom cases, "shows the whole timeline when an undo takes the window out of the zoomed axis").

### TM-STEP -- step the window back and forward

- How: dock buttons Step back / Step forward; keys comma and period; commands "Step time back" / "Step time forward". Disabled at the ends.
- Availability: master.
- Evidence: TimeDock.tsx:477-519; time/commands.ts:34-59; timeActions.ts:127-132.
- Browser tests: Timeline.real-element.test.tsx ("steps by button and key, opening the first window, and stops at the end of the data"); TimelineDock.real-element.test.tsx ("steps by comma and period until single keys are switched off").

### TM-ENDS -- jump to the start or end of time

- How: keys < and > (Shift+comma, Shift+period); commands "Jump time to the start" / "Jump time to the end". No dock button.
- Availability: master.
- Evidence: time/commands.ts:60-87; timeActions.ts:259-264.
- Browser tests: none found that presses < or >.

### TM-PLAY -- play time as an animation

- What: the window moves step by step on its own, waiting for each frame to draw.
- How: dock Play/Pause button; Space anywhere in the dock except buttons and fields; command "Play or pause time". Stops at the end of the data.
- Availability: master.
- Evidence: TimeDock.tsx:494-504, 852-865; time/commands.ts:100-111; timeActions.ts:141-185.
- Limits: no loop.
- Browser tests: Timeline.real-element.test.tsx ("plays and pauses at the dock", "waits for each frame through a stepped play...", "plays smoothly...", "plays the Marvel films with no layout running..."); TimelineDock.real-element.test.tsx ("plays and pauses by Space in the dock...").

### TM-SPEED -- playback speed

- How: dock speed button cycles 1x, 2x, 4x; a play in progress continues at the new speed. Kept across reload.
- Availability: master.
- Evidence: TimeDock.tsx:529-554; time/timeWords.ts:331; timeActions.ts:156-164.
- Browser tests: Timeline.real-element.test.tsx ("...through a change of speed").

### TM-TYPE-RANGE -- type a time window

- What: set the window by typing From and To dates (or numbers).
- How: click the readout (the window's words) > popout "Time window" with From, To and Set; "Not a range of dates" when it cannot read them.
- Availability: master.
- Evidence: TimeDock.tsx:129-266.
- Browser tests: Timeline.real-element.test.tsx ("reads a typed range from the readout..."); TimelinePhone.real-element.test.tsx ("sets the window from the sheet", "says in the sheet why it refused a date...").

### TM-ALLTIME -- clear the time window

- How: dock "Show all time" button; header chip "Time: <window>" has "Clear the time window" (x). Clicking the chip's words focuses the brush (on a phone, opens the sheet).
- Availability: master.
- Evidence: TimeDock.tsx:563-584; time/TimeChip.tsx:17-57; frame/Header.tsx:149; timeActions.ts:311-338.
- Browser tests: Timeline.real-element.test.tsx ("names the window in the header chip, the Filters list and Undo; the chip focuses the brush and clears", "keeps the results rule, Mode and Step through Show all time").

### TM-JUMPSEL -- jump the window to the selection's time span

- How: dock "Jump to selection" button (only when the selection has times); command "Jump time to the selection" (also in Quick actions).
- Availability: master.
- Evidence: TimeDock.tsx:446-458; time/commands.ts:88-99; timeActions.ts:271-291.
- Browser tests: TimelineDock.real-element.test.tsx ("jumps to the selection...", "jumps from Quick actions too...", "has no jump for a selection with no time...").

### TM-SETTINGS -- timeline settings

- What: tune how time is read and how the window moves.
- How: dock gear "Timeline settings": Time section -- Time field, Unit (numeric columns), Step (Auto (current), hour, day, week, month, quarter, year; or 1, 5, 10, 50, 100 for numbers), Zone (UTC / Local; hidden for numbers and years), Untimed (Show / Hide; only when some rows have no time). Animation section -- Mode: Slide (whole window moves) / Grow (start stays). Algorithm results section -- "When window moves": Flag to rerun, Keep, Rerun automatically.
- Availability: master.
- Evidence: TimeDock.tsx:593-601; data-place/TimeCard.tsx:76-235; time/timeWords.ts:23-26, 66-68, 128-178.
- Limits: zone choices are only UTC and the browser's local zone (plus one a project already holds); no minute or second steps; custom numeric step only from the fixed list.
- Browser tests: Timeline.real-element.test.tsx ("lines up the time card", "shows an Untimed control for a file with blank times, and Hide leaves them out"); TimelineDock.real-element.test.tsx ("keeps Timeline settings at the bar...", "reads in the reader...", "reads a year field in UTC...", "switching Zone back and forth...", "keeps UTC on an hour...").

### TM-RESULTS -- results that follow the window

- What: an algorithm run over what was showing is flagged out of date when the window moves (or kept, or rerun, per the setting); a failed automatic rerun says so.
- Availability: master.
- Evidence: TimeCard.tsx:218-231; TimeDock.tsx:720-728.
- Browser tests: Timeline.real-element.test.tsx ("marks a run out of date with its window, and Rerun under its id brings it current").

### TM-OUTSIDE -- hide or ghost what lies outside the window

- What: elements outside the window are either left out or drawn nearly transparent.
- How: Settings > "Default timeline style": Hidden / Ghost (applies to the open project and new ones); the project gets an ordinary "Timeline Hidden" style layer on the outside-window state, editable in the Style panel like any layer.
- Availability: master.
- Evidence: graphty/src/workspace/settings/SettingsDialog.tsx:136-156; graphty/src/workspace/inspector/LayerValues.tsx:425.
- Browser tests: graphty/src/workspace/settings/**tests**/TimelineStyle.real-element.test.tsx (four cases); Timeline.real-element.test.tsx ("hides the elements outside the window through the Timeline Hidden row...").

### TM-ANNOUNCE -- hear what a move changed

- What: after a step, jump or play, the status line says the window and how many nodes and edges are inside, and how many entered and left.
- Availability: master.
- Evidence: timeActions.ts:54-119; TimeDock.tsx:785-789 (counts in the bar).
- Browser tests: TimelineDock.real-element.test.tsx ("says what entered and left on the status line after a step", "says what a play moved in all...", "...when it runs to the end of the data on its own").

### TM-PHONE -- the timeline on a phone

- What: on a narrow screen the dock is one row (transport and readout) over a sparkline; tapping the readout or the header chip opens a bottom sheet with the histogram, brush, From/To fields and the other buttons; side panels move aside while it is open.
- Availability: master.
- Evidence: time/TimePhoneDock.tsx:1-106; TimeDock.tsx:867-886; timeActions.ts:21, 297-324.
- Browser tests: graphty/src/workspace/time/**tests**/TimelinePhone.real-element.test.tsx (twenty cases).

### TM-KEEP -- time state survives reload, and shows as dates

- What: the window, the settings, speed and dock open state come back after a reload (paused); time columns show as dates in the table and the inspector.
- Availability: master.
- Evidence: state/store.ts:617, 637-638; timeActions.ts:369-380; table/RecordTable.tsx:70; inspector/NodeValues.tsx:116.
- Browser tests: TimelineDock.real-element.test.tsx ("restores the window and the settings, paused"); Timeline.real-element.test.tsx ("calls nodes by their label in the Edges table and the inspector, and a time column by its dates").

---

## D. Near-misses: what a user might expect here and does not get

Export

- No vector export (SVG or PDF). graphty-element has `exportFigure({ format: "svg" | "pdf", legend, transparentBackground })` (graphty-element/src/graphty-element.ts:4625, src/screenshot/figure.ts, figurePdf.ts); the app never calls it. Element-only.
- No custom image size, background color, title on the key, strict aspect ratio or anti-aliasing (supersample, MSAA, FXAA) choices; the app offers only 1x/2x/4x/400x300 and canvas or transparent background. All are `captureScreenshot` options (graphty-element/src/screenshot/types.ts). Element-only.
- No image with the selection highlighted (the app forces `showSelection: false`).
- No video from the generic Export list, no video of the current camera orbiting, no custom camera path, no resolution, bitrate or WebM/MP4 choice, no still longer than 10 s, no GIF. `captureAnimation` takes `cameraPath`, `width`, `height`, `videoBitrate`, `format`, `duration` (graphty-element/src/video/VideoCapture.ts:100-200). Element-only.
- No video of time playing: neither the app nor the element records a timeline play.
- No print, no share link or embed code, no "copy table to clipboard" from the Export dialog (copying results as TSV/JSON lives on a run row's menu, outside this area), no export straight to a cloud drive.
- No Excel, OBO or SIF export (the element reads these but cannot write them).
- Saved report layouts live only in this browser (and in files you carry by hand), not in the project.

Notes

- Cannot edit a note's text or targets after saving; only Mark done/open and Delete. The element has `notes.update(id, { text, targets, tags, ... })` (graphty-element/src/session/notes/types.ts:346). Element-only.
- Cannot add or remove tags on a saved note (same `update`). Element-only.
- No import or export of notes on their own: `notes.toDocument()` and `notes.mergeDocument()` exist (types.ts:362-376). Element-only.
- No citing a result inside a note (`cites`), no Markdown or rich text (`mediaType`), no replies or threads, no mentions.
- Notes are not drawn on the canvas (no pins or callouts), and the Style panel offers no "has a note" choice from app code, though the element exposes `store.graphty.notes.count`, `.latest` and `.latestTime` as style paths (graphty-element/src/session/notes/paths.ts:15-31). Element-only (unless the Style panel's generic column list happens to show them; no app code names them).
- No drawn annotations (shapes, text boxes, arrows, pictures beside the graph). graphty-element draws them from the `annotations` graph value and takes `annotations.set` / `annotations.patch` commands (graphty-element/src/session/annotations.ts); the app only shows them when a file brings them (e.g. CX2) and names the commands in Undo (frame/historyWords.ts:206-207). Element-only.

Time

- No chart of a measure over time (nodes, edges, density per window). The element has `time.series({ measures })` (graphty-element/src/session/time/TimeApi.ts:588-597, series.ts:28). Element-only.
- No loop playback and no choice between smooth and stepped motion; `play({ loop, motion })` exists (TimeApi.ts:357-380). Element-only.
- No fade-by-age of older edges; `setSettings({ ageFade })` exists (TimeApi.ts:405-411, session/time/ageFade.ts). Element-only.
- No list of which ids entered or left on the last move (`time.changes()`); the app only announces counts. Element-only.
- No GEXF-style spells or parse-zone setting in the UI (kept if a file brought them).
- No arbitrary time zone picker (only UTC and Local), no minute or second steps (the element also stops at hour), no speeds beyond 4x, no separate time fields for nodes and edges at once from the settings card (Fields can hold one per side).
- No "filter to a time range" saved as a named filter or a kept set; the window is a single global view state (it shows in the Filters list and Undo but is not one of the filter cards).
