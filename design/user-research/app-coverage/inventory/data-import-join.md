# Inventory: data import, join, sources, filters and table (graphty app)

Scope: what a user of the graphty app can do to bring data in (files, web addresses, pasted text),
read it (format detection, column roles, preview), combine it (join screen, join workspace,
staged sources), swap it (replace), manage it (Data place Sources list, Fields), narrow it
(Filters) and read it as rows (Table dock). Everything is assumed switched on: the four
experiments (`?features=all`: cosmograph, file-styles, source-steps, source-references) and the
open pull requests named in tmp/app-coverage/in-development.md.

Paths are relative to the repository root. `graphty/src/workspace/` is shortened to `ws/`.
"PR 10427" means origin/fix/join-workspace-feedback and "PR 10393" means
origin/fix/join-workspace-matches-data-workspace; line numbers for them are in the branch's copy
(`git show origin/<branch>:<path>`). Tests named are vitest browser tests (`*.real-element.test.tsx`,
real Chromium through Playwright, real graphty-element); "none" means no such test was found.

Availability key: `master` = on origin/master with no flag; `flag:source-steps` (and so on) = needs
that experiment; `pr:N` = arrives with that pull request.

Important interaction of flags: with `source-steps` on, a second source added to a graph that already
holds data no longer opens the classic join screen (JN-_) or the "same file replaces at once" path
(RP-03). It is staged and (with PR 10393/10427) drawn at once as its own nodes, and joining happens
in the join workspace (JW-_). The classic join screen stays reachable only through "Edit join" on a
join source that a project saved without the flag brought in (ws/start/open.ts:437-479,
ws/data-place/commands.ts:206-219).

---

## 1. Ways data comes in (doors)

### IN-01 Open a data file from the start screen through the Data page

- What: pick or drop a graph or table file on the start screen; it opens as a new graph on the
  Data page ("Open as a new graph") so the user checks it before anything is drawn. A saved
  project file chosen the same way opens as a project instead.
- How: start screen "Open a file" button, or drop a file anywhere on the start screen ("Or drop a
  file anywhere. It never leaves your computer."), or Quick actions (Mod+K) "Open project or
  file..." (Mod+O).
- Availability: master
- Evidence: ws/project/actions.ts:700-720 (`openedData`, fresh data file -> `openDataPage({intent:"new"})`);
  ws/start/StartScreen.tsx:548-573; ws/start/commands.ts:40-46 (`file.open`, Mod+O);
  ws/data-page/DataPage.tsx:203-210, 269-277 (a project file dropped on the page opens as a project).
- Limits/options: one file, or two (a node table and an edge table); more than two are named in a
  notice "Not added: ..." (ws/start/open.ts:707-711). Cancel or Esc (before a file is chosen)
  returns to the start screen.
- Tests: ws/start/**tests**/open-doors.real-element.test.tsx, ws/start/**tests**/StartScreen.real-element.test.tsx,
  ws/data-page/**tests**/DataPage.real-element.test.tsx

### IN-02 New from data... (empty Data page as a new graph)

- What: open the Data page with nothing chosen yet, then choose a file, a web address or paste.
- How: start screen / File menu / Quick actions "New from data..."; asks first over unsaved work.
- Availability: master
- Evidence: ws/start/commands.ts:82-94 (`data.new`); ws/data-page/request.ts:108-129.
- Tests: ws/data-page/**tests**/DataPage.real-element.test.tsx, ws/data-page/**tests**/DataPage.choices.real-element.test.tsx

### IN-03 Add a file to the open project

- What: add another file to the project that is open. Into an empty project it is drawn at once
  (no Data page). Into a graph that already holds data it becomes a second source (staged and drawn
  with source-steps on; classic join screen with it off).
- How: Data place > Sources tab > "Data sources" "+" (Add source) > "File..." (shows Mod+O); or
  Quick actions "Add data..." / "File..."; or Mod+O inside a project; or drop a file anywhere on
  the project window.
- Availability: master (second-source behavior: flag:source-steps, pr:10393, pr:10427)
- Evidence: ws/data-place/AddSourceMenu.tsx:16-75; ws/start/commands.ts:48-53 (`data.add-file`);
  ws/data-page/commands.ts:11-20 (`data.add`); ws/start/open.ts:580-597 (`addSource`),
  382-425 (`drawFirst`), 437-479 (`takeIn`), 687-712 (`openFiles`), 798-806 (`useDropToOpen`);
  PR 10427 ws/start/open.ts takeIn (stage then `data.add`, "all loaded data should show up in the graph").
- Limits: a refused file gives one notice line (the refusal's first sentence, IN-08). A file whose
  roles are incomplete opens with the Table dock maximized on the Data place so the user can finish
  the roles (ws/start/open.ts:416-424).
- Tests: ws/start/**tests**/open-doors.real-element.test.tsx, ws/data-place/**tests**/DataPlaceSources.real-element.test.tsx,
  ws/data-place/**tests**/DataPlace.real-element.test.tsx, ws/start/**tests**/OpenAgainAndAddAgain.real-element.test.tsx,
  ws/source-steps/**tests**/StagedSources.real-element.test.tsx

### IN-04 Load from a web address (URL)

- What: type or paste a web address of a data file; it is fetched and read like a file.
- How: Data page > Tables "+" (Add a table) > "From a URL..." opens a "From a URL" pop-out with an
  "Address" field; or type an address into the Data page's drop area field; inside a project,
  Paste (IN-05) of a clipboard that holds only an http(s) address adds it as a source.
- Availability: master
- Evidence: ws/data-page/DataPage.tsx:578-639 (menu and pop-out with progress bar), 791-808
  (drop area with `url`); ws/data-page/useLoadDraft.ts:66-87 (`config.url`);
  ws/start/open.ts:564-567 (`urlSource`, name from the last path part).
- Limits: a fetch failure says "<address> could not be fetched. Check the address and your
  connection, then try again." (ws/data-page/words.ts:268-273). No headers, credentials or
  pagination here (those are the separate Network data... form). A URL source can later be
  refreshed (DP-07).
- Tests: ws/data-page/**tests**/DataPage.real-element.test.tsx, ws/project/**tests**/WebAddresses.real-element.test.tsx

### IN-05 Paste data or an address from the clipboard

- What: paste CSV-like text (or an address) as a source.
- How: Data page > Tables "+" > "Paste"; in a project, Data place "+" > "Paste" or Mod+V / Quick
  actions "Paste". Empty clipboard says "Clipboard empty".
- Availability: master
- Evidence: ws/start/open.ts:759-791 (`readPasted`: a lone http(s) line is an address, anything else
  text; `pasteSource` names it "Pasted data"); ws/start/commands.ts:72-80 (`data.add-paste`,
  Mod+V); ws/data-page/DataPage.tsx:564-571, 596-602.
- Tests: ws/data-page/**tests**/DataPage.real-element.test.tsx, ws/data-place/**tests**/DataPlace.real-element.test.tsx,
  ws/start/**tests**/open-doors.real-element.test.tsx

### IN-06 Two files as a node table and an edge table

- What: choose or drop two files at once (people.csv + messages.csv); graphty-element tells the
  node file from the edge file by their columns. On the Data page, adding a second file beside one
  editable table joins it as the second table.
- How: multi-select in the file picker, drop two files, or Data page > Tables "+" > "File..." while
  one CSV is on the page; dropping onto the Data page does the same.
- Availability: master
- Evidence: ws/data-page/DataPage.tsx:359-403 (`addFiles`, at most two: "The Data page reads one
  file, or a node table and an edge table. Choose at most two files."); ws/start/open.ts:356-364
  (`incomingFiles` -> nodeFile/edgeFile); ws/data-page/useLoadDraft.ts:72-80.
- Tests: ws/data-page/**tests**/DataPage.real-element.test.tsx, ws/data-page/**tests**/DataPage.choices.real-element.test.tsx

### IN-07 Formats the app reads

- What: every format graphty-element's catalog marks importable is accepted by the file doors and
  listed in File settings > Format: JSON, CSV (also .tsv .tab .edges .edgelist), GraphML, GEXF,
  GML, DOT, Pajek NET, XGMML, CX2, CX, Cytoscape Session (.cys), OBO, Simple Interaction Format
  (.sif), Excel Workbook (.xlsx/.xlsm). Graphty JSON (.graphty) opens as a project, not as data.
- Availability: master
- Evidence: graphty-element/src/catalog/formats.ts:605-780 (`canImport`); ws/data-page/words.ts:370-374
  (`READABLE_FORMATS` = every `canImport` format).
- Limits: per-format reader options exist in the element but are not offered (see near-misses).
- Tests: ws/data-page/**tests**/DataPage.real-element.test.tsx (CSV and graph files); format-by-format
  browser coverage in the app: none found (graph-io has its own unit tests).

### IN-08 Plain-words refusals with a next step

- What: a file that cannot be read shows a red problem block naming what happened and what to do,
  with "Choose another file..." when no setting on the page can fix it. Load is disabled with its
  reason beside it ("Choose a file first", "Still reading the file", "Fix the problem above first",
  "Too large to draw", ...).
- Codes worded: empty file, unknown format, parse failed, fetch failed, no From/To columns, rows
  without id, duplicate id (names it), unknown column ("Did you mean ...?"), bad role combination,
  too large to draw ("graphty draws at most N").
- Availability: master
- Evidence: ws/data-page/words.ts:247-341 (`refusalFor`), 359-366 (`tooLargeRefusal`);
  ws/data-page/DataPage.tsx:748-764 (ProblemBlock), 1538-1561 (`loadBlocked`).
- Tests: ws/data-page/**tests**/DataPage.real-element.test.tsx, ws/data-place/**tests**/ElementErrorCodes.real-element.test.tsx

---

## 2. The Data page (preview, format, roles)

### DP-01 Tables list with read status

- What: left column "Tables" lists each table (Nodes: name / Edges: name, row count, a Ready /
  Not ready / "N rows left out" mark). A graph file's tables are grouped under the file name and
  its format. Clicking a table shows it.
- How: Data page left column.
- Availability: master
- Evidence: ws/data-page/DataPage.tsx:544-644 (TablesList), 654-669 (TableRows), 700-708 (ReadyMark), 718-738 (TableRow).
- Tests: ws/data-page/**tests**/DataPage.real-element.test.tsx

### DP-02 Format detection and File settings

- What: the page shows the detected format with an "auto" mark ("CSV auto"); the user can override
  Format (Auto or any readable format), and for CSV the Separator (Auto, Comma, Tab, Semicolon,
  Pipe), and set an Error limit ("Bad rows read past before the file is refused", default 100).
  Changing a setting re-reads the file ("Reading <name>").
- How: Data page header > "File settings" button > "File settings" pop-out.
- Availability: master
- Evidence: ws/data-page/DataPage.tsx:976-1042 (FileSettings), 1052-1079 (ErrorLimit);
  ws/data-page/words.ts:376-383 (SEPARATORS).
- Limits: the detected separator is not shown, only a chosen one (comment #911 at 979).
- Tests: ws/data-page/**tests**/DataPage.real-element.test.tsx, ws/data-page/**tests**/DataPage.choices.real-element.test.tsx

### DP-03 Each row is a node or an edge

- What: for an editable table (CSV, sheet, pasted text) choose whether each row is "a node" or "an
  edge"; a graph file's tables say "Set by the file" and are locked.
- How: Data page main area > "Each row is" segmented control.
- Availability: master
- Evidence: ws/data-page/DataPage.tsx:893-919 (TableView); ws/data-page/choices.ts:230 (`setRowsAre`).
- Tests: ws/data-page/**tests**/DataPage.choices.real-element.test.tsx

### DP-04 Column roles

- What: every column has a role menu, prefilled by graphty-element's guess: Key, Name, From, To,
  Weight, Date or time, Edge id, Kind, Latitude, Longitude, Coordinates, Country, Region, City, X,
  Y, Z, or Attribute (plus Auto after a kind change). The column's type is shown under it (text,
  number, whole number, yes / no, time, category, mixed). A changed role has a reset button. A
  graph file's roles are plain read-only text, except a column that looks like time, which stays
  choosable.
- How: Data page main area > "Column roles" list ("Role of <column>" selects).
- Availability: master
- Evidence: ws/data-page/DataPage.tsx:1117-1210 (RoleList); ws/data-page/words.ts:17-37 (ROLE_WORDS);
  ws/data-page/choices.ts:154 (`setRole`).
- Tests: ws/data-page/**tests**/DataPage.choices.real-element.test.tsx, ws/data-page/**tests**/DataPage.real-element.test.tsx

### DP-05 Time column suggestion and unit

- What: a column that looks like time is marked "timeline candidate" and its Time option reads "Date
  or time (suggested)"; a numeric time column gets a Unit select (epoch ms/s, years, ...). After
  Load, notices say what the time values held.
- How: Data page role list > the column's role > "Date or time"; "Unit of <column>".
- Availability: master
- Evidence: ws/data-page/DataPage.tsx:1088-1106, 1178-1196; ws/data-page/DataPage.tsx:327-331 (notices).
- Tests: ws/data-page/**tests**/TimeSuggestion.real-element.test.tsx

### DP-06 Edge weight and what higher means

- What: on an edge table, a line names the weight column ("Weight: none (each edge counts 1)" or
  the column, "auto" when guessed) and "Higher means": Not set / Closer / Farther / Capacity, with
  a gloss. A replacing load carries the old meaning onto the new file.
- How: Data page main area, below the roles.
- Availability: master
- Evidence: ws/data-page/DataPage.tsx:930-967 (WeightLine), 133-138, 514-527 (carried meaning).
- Limits: the app does not suggest which number column to use (comment #926 at 933).
- Tests: ws/data-page/**tests**/DataPage.real-element.test.tsx, ws/data-page/**tests**/DataPage.choices.real-element.test.tsx

### DP-07 Sample grid preview

- What: a grid of the table's rows with a Line column, "All N rows" or "The first 50 rows of
  3,000"; values shown as they will read after load (Yes/No for booleans). Edge rows whose end names
  no node are marked "<value> has no node row".
- How: Data page main area, under the roles.
- Availability: master
- Evidence: ws/data-page/DataPage.tsx:1280-1392 (SampleGrid); ws/data-page/words.ts:76-81 (`previewCaption`).
- Tests: ws/data-page/**tests**/DataPage.real-element.test.tsx

### DP-08 Match report and unmatched / unreadable rows

- What: a line under the page: "N node rows and M edge rows read; the load makes X nodes and Y
  edges" (row counts are links to the table). When edge rows name missing nodes: "N edge rows name
  a, b" with "Unmatched ends" Add | Leave out (Make a node for each missing name / Skip the rows)
  and "Show the N unmatched rows"; when rows could not be read as edges: "N rows could not be read as
  an edge. Show them"; "Show all rows" returns.
- How: Data page, between main area and footer.
- Availability: master
- Evidence: ws/data-page/DataPage.tsx:1401-1472 (MatchReport), 1482-1531 (UnmatchedLine).
- Tests: ws/data-page/**tests**/DataPage.choices.real-element.test.tsx, ws/data-page/**tests**/DataPage.real-element.test.tsx

### DP-09 Summary line, Direction, and Load

- What: the footer summary says what Load makes ("people and messages: 12 nodes, 22 edges; each
  edge goes one way"; for an add: "friends: 20 nodes, 41 edges; friends-v2 adds 0 nodes, 41
  edges"). Direction: As the file says / Directed / Undirected. Load (or Replace) loads; Cancel
  leaves. A clean file puts focus on Load so one Enter loads. A loaded new graph is named after its
  files, the inspector shows it, and a status line says its size and rows left out.
- How: Data page footer.
- Availability: master
- Evidence: ws/data-page/DataPage.tsx:851-883 (ModelStrip), 1576-1712 (Footer), 304-345 (`load`);
  ws/data-page/words.ts:113-161.
- Tests: ws/data-page/**tests**/DataPage.real-element.test.tsx

### DP-10 Import styles from the file

- What: for a file that carries its own styles (Cytoscape, GEXF/GraphML viz attributes), a checkbox
  "Import styles from the file" decides whether its colors, sizes and drawing come in; the choice is
  remembered. After load, style notes are listed under Data sources.
- How: Data page footer checkbox; notes under Data place > Data sources.
- Availability: flag:file-styles
- Evidence: ws/data-page/DataPage.tsx:1653-1664; ws/start/open.ts:396-411 (direct opens use the
  remembered choice and the file's recommended layout); ws/data-place/Sources.tsx:118 (StyleNotes).
- Tests: graphty/src/components/**tests**/import-styles.real-element.test.tsx, graphty/src/**tests**/file-styles-flag.real-element.test.tsx,
  ws/data-page/**tests**/DataPage.choices.real-element.test.tsx

### DP-11 Repeated-edges warning on an add, with Replace offered

- What: adding a file whose edges repeat edges already in the graph warns "41 edges in this file
  are already in friends. Load adds them a second time." and offers "Replace <source>" beside Load
  (the primary button when every edge repeats).
- How: Data page in its "Add to <project>" form.
- Availability: master (reached only on the add form of the Data page)
- Evidence: ws/data-page/DataPage.tsx:416-449, 485-492; ws/data-page/words.ts:163-175.
- Tests: ws/data-page/**tests**/Repeats.real-element.test.tsx

---

## 3. Data place: Sources list

### DS-01 Data sources list

- What: Data place (left sidebar) > tab "Sources" shows the graph's name and "Data sources", one
  collapsible entry per load: closed it shows name and counts; opened it shows that load's Fields
  and its own Filters. Opening an entry selects it and shows it in the inspector. A new load gets
  focus. The other tab, "Calculated", lists algorithm results (analysis area).
- How: Data place icon in the rail > Sources tab.
- Availability: master
- Evidence: ws/data-place/DataPlace.tsx:34-92; ws/data-place/Sources.tsx:24-121;
  ws/data-place/SourceEntry.tsx:244-353 (SourceEntry).
- Tests: ws/data-place/**tests**/DataPlace.real-element.test.tsx, ws/data-place/**tests**/DataPlaceSources.real-element.test.tsx,
  ws/data-place/**tests**/DataPlaceTabs.real-element.test.tsx

### DS-02 Source row menu and right-click menu

- What: each entry's "..." menu (also right-click on the entry) holds, as they apply: Edit join,
  Replace with file..., Edit network, Load more, Refresh, Select nodes, Rename (F2), Export...
  (Mod+E), Remove. Load more and Refresh also appear as hover buttons.
- How: Data place > Sources > entry "<name> menu" button or right-click.
- Availability: master
- Evidence: ws/data-place/SourceEntry.tsx:32-46, 111-122, 164-216, 265-326;
  ws/data-place/commands.ts:133-221 (Load more, Refresh, Select nodes, Remove);
  ws/replace/commands.ts:131-140; ws/join/commands.ts:290-299; ws/export/commands.ts:42.
- Tests: ws/data-place/**tests**/SourceRowMenu.real-element.test.tsx

### DS-03 Rename a source

- What: rename a load; F2 or double-click on its header, or Rename in its menu.
- Availability: master
- Evidence: ws/data-place/SourceEntry.tsx:129-151 (`renameSource`), 186-197.
- Tests: ws/data-place/**tests**/DataPlace.real-element.test.tsx

### DS-04 Remove a source

- What: Remove takes the load and what was joined to it out ("Also removed what was joined to it:
  ..."). With source-steps on and steps that read it, Remove opens the join workspace with it taken
  out so the user sees what goes before Done.
- Availability: master; workspace path flag:source-steps
- Evidence: ws/data-place/commands.ts:115-130, 202-220.
- Tests: ws/data-place/**tests**/SourceRowMenu.real-element.test.tsx, ws/source-steps/**tests**/StagedSources.real-element.test.tsx

### DS-05 Select a source's nodes

- What: "Select nodes" selects every node that load brought in.
- Availability: master
- Evidence: ws/data-place/commands.ts:191-201.
- Tests: ws/data-place/**tests**/SourceRowMenu.real-element.test.tsx, ws/data-place/**tests**/DataPlace.real-element.test.tsx

### DS-06 Refresh a web-address source

- What: read a URL source (or a network load) again; a notice says "+N -M nodes, K changed".
- How: hover Refresh button or menu "Refresh".
- Availability: master
- Evidence: ws/data-place/commands.ts:152-190.
- Tests: ws/server/**tests**/ServerForm.real-element.test.tsx (network load); URL file refresh: none found.

### DS-07 Load more (paged network sources)

- What: fetch the next page of a paged network source ("+N nodes").
- Availability: master (network sources only; see the network-data area)
- Evidence: ws/data-place/commands.ts:63-76, 134-151.
- Tests: ws/server/**tests**/ServerForm.real-element.test.tsx

### DS-08 Issues chip per source

- What: a yellow warning chip with the count of data issues in that load opens "Issues in <name>"
  (the issues list, TB-09); a check replaces it once all are fixed.
- Availability: master
- Evidence: ws/data-place/SourceEntry.tsx:56-102.
- Tests: ws/data-place/**tests**/SourceIssues.real-element.test.tsx

### DS-09 Source details in the inspector

- What: the inspector for a picked source lists Source facts (what it was, when retrieved, issues),
  Statistics, how a joined table was joined (Join), and a "Left out" section listing each edge row
  the load left out; a network source has an Edit source button. Its "..." offers Edit source... and
  Replace with file....
- How: open an entry in Data sources (it shows in the inspector).
- Availability: master
- Evidence: ws/data-place/SourceValues.tsx:70-136; ws/data-place/sourceActions.ts:15-47; ws/inspector/Inspector.tsx:581.
- Tests: ws/data-place/**tests**/SourceDetails.real-element.test.tsx

### DS-10 "Ref" badge for a source kept as a reference

- What: with source references on, a load that Save as keeps as a reference (not a copy) shows a
  "Ref" badge on its entry. (The copy/reference choice itself is in Save as: project area.)
- Availability: flag:source-references
- Evidence: ws/data-place/SourceEntry.tsx:294-299.
- Tests: none found in this area.

---

## 4. Data place: Fields (roles after loading)

### FD-01 Per-source Nodes / Edges field groups with counts

- What: inside each source entry, a "Nodes" row (count chip) and an "Edges" row, each with the
  role entries that load holds; with no source, an "Attributes" section shows the graph's fields.
  "Repeated ids N" when rows repeated a key.
- Availability: master
- Evidence: ws/data-place/Fields.tsx:451-653 (SideGroup), 662-675, 875-987 (SourceFields), 994-1005.
- Tests: ws/data-place/**tests**/Fields.real-element.test.tsx

### FD-02 Set or change a role after load ("+" and per-entry pickers)

- What: each side's "+" (Attributes) adds an entry: nodes Label, Kind, Kind of node, Weight, Time,
  Latitude, Longitude, Coordinates, Country, Region, City, X, Y, Z; edges Id, Kind, Weight, Time,
  Kind of source, Kind of target. Each entry is a picker of columns (with type glyph and "N will not
  convert" detail) and a remove button. Location entries the element detected are preselected and
  say when it reads another kind instead. Some entries re-read the load (reloadable sources only).
- Availability: master
- Evidence: ws/data-place/Fields.tsx:175-330 (PickRow, EntryRow), 519-637;
  ws/data-place/words.ts:567-597 (FIELD_ENTRIES).
- Tests: ws/data-place/**tests**/Fields.real-element.test.tsx, ws/data-place/**tests**/DataPlace.real-element.test.tsx

### FD-03 Id / Source / Target and "Rows are" after load

- What: a reloadable source shows "Rows are" (nodes / edges) and the Id, Source and Target column
  pickers; switching to edges asks for Source and Target, then re-reads the load as edges. A
  one-table file that opened as nodes uses this to become an edge list.
- Availability: master
- Evidence: ws/data-place/Fields.tsx:895-956; ws/data-place/commands.ts:40-61 (`pickEnd`);
  ws/start/open.ts:412-415.
- Tests: ws/data-place/**tests**/DataPlace.real-element.test.tsx, ws/data-place/**tests**/Fields.real-element.test.tsx

### FD-04 Weight meaning and graph Direction in Fields

- What: under an edge Weight entry, "Higher means"; under Edges, "Direction" (Directed /
  Undirected / Auto) for the whole graph; when an id appears under two node kinds, "N in both":
  Same node / Different nodes (re-reads).
- Availability: master
- Evidence: ws/data-place/Fields.tsx:616-634, 819-857.
- Tests: ws/data-place/**tests**/Fields.real-element.test.tsx, ws/data-place/**tests**/DataPlace.real-element.test.tsx

### FD-05 Time field with unit and end

- What: the Time entry picks the time column; numeric time gets "Unit"; any time gets "End" (an
  end column for spans). Designating time opens the timeline (time area).
- Availability: master
- Evidence: ws/data-place/Fields.tsx:402-449, 690-753.
- Tests: ws/data-place/**tests**/Fields.real-element.test.tsx, ws/time/**tests**/Timeline.real-element.test.tsx

### FD-06 Attribute verbs (attribute inspector and Fields)

- What: on an attribute: "Add label line" (node attributes), "Filter to..." (numbers and
  categories), "Set in Data" (make it the time field), "Show in table".
- How: attribute inspector "..." (and the Table header's Filter to... / Details, TB-05).
- Availability: master
- Evidence: ws/data-place/attributeActions.ts:38-116.
- Tests: ws/data-place/**tests**/AttributeActions.real-element.test.tsx

---

## 5. Replace data

### RP-01 Replace with file... (instant, with receipt and Undo)

- What: swap one load for a new file read the same way (next month's export). Runs, styles, notes
  and every other load stay. A receipt notice says "Replaced A with B" with node/edge chips (+N
  -M, K changed) and "N styles / filters / joins unbound" with "Show" (opens what came unbound) and
  "Undo".
- How: Data place source "..." > "Replace with file..." (not on network sources).
- Availability: master
- Evidence: ws/replace/commands.ts:26-141; ws/replace/ReplaceReceipt.tsx; ws/replace/words.ts.
- Tests: ws/replace/**tests**/Replace.real-element.test.tsx, ws/data-place/**tests**/SourceRowMenu.real-element.test.tsx

### RP-02 Edit source... (re-open the Data page on a load)

- What: reopen the Data page as "Replace: <file>" on the load's own files and roles, change
  settings or roles, and press Replace; the header shows "Was 20 nodes, 60 edges; now 22, 74". A load
  from a reopened project (files not held) opens empty to choose the file again, with its roles laid
  on. The status line says how many runs went out of date.
- How: source inspector "..." > "Edit source..." (or "Replace with file..." there, which goes
  through the Data page).
- Availability: master
- Evidence: ws/data-page/request.ts:37-78; ws/data-place/sourceActions.ts:15-47;
  ws/data-page/DataPage.tsx:180-194, 458-462, 497; ws/data-page/useLoadDraft.ts:300.
- Tests: ws/data-page/**tests**/Replace.real-element.test.tsx, ws/data-page/**tests**/DataPage.real-element.test.tsx

### RP-03 Same file again replaces at once

- What: adding a file with the same name and columns as a loaded one replaces it with the receipt
  (RP-01) instead of adding a copy.
- Availability: master with source-steps OFF only; with flag:source-steps the file is staged
  instead (ws/start/open.ts:443-466).
- Tests: ws/start/**tests**/OpenAgainAndAddAgain.real-element.test.tsx

---

## 6. Classic join screen (one table onto the graph)

Reached when source-steps is off, or with it on only through "Edit join" on an existing join source.

### JN-01 Join screen and how to take the table in

- What: a full screen "Join <file> -> <graph>" with two panes (the graph's node or edge table and
  the incoming table) and a split button: Join / Add as rows / Replace <source> / Open as a
  separate graph; Cancel (Esc) with a "Join canceled" notice that has Undo.
- Availability: master (superseded under flag:source-steps)
- Evidence: ws/join/JoinScreen.tsx:176-235 (JoinButton), 526-784 (JoinBody), 787-808;
  ws/join/commands.ts:19-24 (HOW_WORDS), 166-228 (closeJoin, finishJoin).
- Tests: ws/join/**tests**/JoinScreen.real-element.test.tsx

### JN-02 Match row: shape, keys, mapping table

- What: "Rows are" Node values / Edge values / Edges; key pairs "<file column> = <graph value>"
  (Id, Source, Target, or a graph attribute), several pairs for node values ("Add key pair"),
  Source and Target pairs for edges; "Ignore case" / "Ignore spaces" with how many more would match;
  "Mapping table" to match through a previously joined lookup table. Suggested by the element.
- Availability: master (superseded under flag:source-steps)
- Evidence: ws/join/MatchRow.tsx:9-202; ws/join/commands.ts:44-77 (keysFor, suggested).
- Tests: ws/join/**tests**/JoinScreen.real-element.test.tsx

### JN-03 Match chips and what to do with misses

- What: chips "N matched", "N not in graph", "N no value", "N lines not read", "N edges added",
  "N new nodes"; toggling a count chip narrows the rows shown. Menus: unmatched rows "Add as new
  nodes / Leave those rows out"; "N repeated keys": Keep first / Keep both / Ignore; edge join "N
  unknown ends": Add as new nodes / Leave those rows out.
- Availability: master (superseded under flag:source-steps)
- Evidence: ws/join/MatchChips.tsx:100-320.
- Tests: ws/join/**tests**/JoinScreen.real-element.test.tsx

### JN-04 Per-column include and clash rule

- What: incoming table header checkbox "Include <column>"; header menu "Match on this" / "Match as
  source" / "Match as target" / Include; a column also in the graph gets a clash mark with Keep /
  Overwrite / Keep both. The Graph column tags what each row joins to.
- Availability: master (superseded under flag:source-steps)
- Evidence: ws/join/JoinScreen.tsx:262-440 (IncomingTable), 463-525 (GraphTable "Match on this").
- Tests: ws/join/**tests**/JoinScreen.real-element.test.tsx

### JN-05 Edit join

- What: reopen a join source on the join screen with its choices and change them.
- How: Data place join source "..." > "Edit join".
- Availability: master
- Evidence: ws/join/commands.ts:110-126 (editSubject), 290-299.
- Tests: ws/join/**tests**/JoinScreen.real-element.test.tsx, ws/state/**tests**/DataDrafts.reload.real-element.test.tsx

---

## 7. Source steps and the join workspace (experiment)

### ST-01 Second source arrives staged, then drawn as its own nodes

- What: a second file (or URL, paste, sample) added to a graph that holds data appears as its own
  entry in Data sources with its key guessed; with PR 10393/10427 it is also added at once so its
  rows show in the graph as their own nodes, and undoing that leaves it waiting. A waiting source's
  menu: Rename, Add to graph, Remove.
- Availability: flag:source-steps; auto-add and "Add to graph" pr:10393 / pr:10427
- Evidence: ws/start/open.ts:443-458; PR 10427 ws/start/open.ts takeIn; ws/data-place/SourceEntry.tsx:368-447
  (StagedEntry); PR 10393 ws/data-place/SourceEntry.tsx (Add to graph); PR 10393 ws/source-steps/actions.ts (`addStaged`).
- Tests: ws/source-steps/**tests**/StagedSources.real-element.test.tsx, ws/source-steps/**tests**/StagedSourcesOff.real-element.test.tsx

### ST-02 Read settings of a staged source

- What: in its entry: Rows (count), "Rows are" Nodes / Edges / Nodes + edges, "Node id" column,
  "Same nodes as" (which other source's nodes these are), Distinct keys and Repeats facts, Type, and
  for edges From / To columns with their types, "nodes of" and how many ends "meets".
- Availability: flag:source-steps
- Evidence: ws/source-steps/StagedFields.tsx:184-392; ws/source-steps/words.ts STAGED_WORDS, ROWS_ARE.
- Tests: ws/source-steps/**tests**/StagedSources.real-element.test.tsx, ws/source-steps/**tests**/RepeatedIds.real-element.test.tsx

### ST-03 "Join +" row and the list of joins in the Data place

- What: below Data sources, a "Join" row with "+" (key Shift+J, said on hover: "Join loaded
  sources: match a field of one to a field of another to connect or merge their rows") opens the join
  workspace; every join is listed, one line each, "Off" when turned off; clicking opens the workspace
  on it; its "..." has Open, Rename, Turn off / Turn on, Delete (opens the workspace with it removed).
- How: Data place > Sources tab, under Data sources; Quick actions "Join" (Shift+J).
- Availability: flag:source-steps; Rename / Turn off / Off state pr:10427
- Evidence: ws/source-steps/JoinRow.tsx:23-80; ws/source-steps/JoinList.tsx:31; ws/source-steps/commands.ts;
  ws/source-steps/keys.ts (JOIN_WORKSPACE_KEY); PR 10427 ws/source-steps/JoinRow.tsx (rename, setJoinOff).
- Tests: ws/source-steps/**tests**/JoinEntry.real-element.test.tsx, PR 10427 ws/source-steps/**tests**/JoinRow.real-element.test.tsx

### ST-04 Join workspace: cards that match fields between sources

- What: a modal workspace titled Join with a card list ("Joins"); each card holds match lines: a
  side (a source, the graph's nodes, a node type, or "As new nodes") and a Field on each side
  ("suggested" marks), "+ Match" to add a line, Ignore case / Ignore spaces (with how many more match),
  and "Every match ignores". A source can instead be added "Add as is". Shift+J adds a card inside.
- Availability: flag:source-steps; card look shared with the selection workspace pr:10393; card
  rename / off / move / count pr:10427
- Evidence: ws/source-steps/JoinWorkspace.tsx:262-340 (CardEditor), 458-703, 704-811;
  ws/source-steps/JoinCard.tsx; PR 10427 ws/source-steps/JoinCard.tsx:388-560 (JoinCardBody).
- Tests: ws/source-steps/**tests**/JoinWorkspace.real-element.test.tsx, ws/source-steps/**tests**/JoinCardChoices.real-element.test.tsx,
  ws/source-steps/**tests**/FoundingExample.real-element.test.tsx

### ST-05 Join type (what the match makes)

- What: once a match is complete, a "Join type" radio lists what graphty-element can make of it, in
  words: "Fields of A on B, matching x" (copy fields), "Merge A nodes into B", "Edge from A to B",
  "Node per A row, linked to B", "Edge per A row, B to C", "Edge between B sharing x", "Node per x,
  linked to B" and so on; a card with none picked says "Not joined".
- Availability: flag:source-steps (wording pr:10427)
- Evidence: PR 10427 ws/source-steps/cardWords.ts:284-334 (madeWords), JoinCard.tsx:450-488.
- Tests: ws/source-steps/**tests**/JoinOutcomes.real-element.test.tsx

### ST-06 Join options per type

- What: per join type: Rows per node (First / Last / List all / Count, or by field), Max nodes per
  value, Minimum shared, Split on, Move fields, Existing edge (Add / Merge), Direction, Missing end
  (Add node / Skip edge), Edges Per row / Per pair, Edge type and New type, Several match (Each /
  Skip), Unmatched rows (Keep row / Skip row ...), in an "Advanced" fold where rarely needed.
- Availability: flag:source-steps (clearer option words pr:10427)
- Evidence: ws/source-steps/JoinOptions.tsx:36-655; PR 10427 ws/source-steps/JoinOptions.tsx:221-651.
- Tests: ws/source-steps/**tests**/JoinCardChoices.real-element.test.tsx, ws/source-steps/**tests**/JoinOutcomes.real-element.test.tsx

### ST-07 Counts and drill-down rows

- What: each card counts what it makes (nodes matched, new nodes, unmatched nodes, empty rows,
  values in several rows, types differ, edges merged, parallel edges, self-loops, ...); a count opens
  the rows it counts. A rows pane shows "Rows shown" All / Matched / Only <source>, and tables of
  both sides with the key columns marked.
- Availability: flag:source-steps
- Evidence: ws/source-steps/JoinOptions.tsx:656 (StepCounts); ws/source-steps/JoinPane.tsx:47-330;
  ws/source-steps/JoinTables.tsx; ws/source-steps/words.ts BUCKET_WORDS.
- Tests: ws/source-steps/**tests**/JoinTables.real-element.test.tsx, ws/source-steps/**tests**/PreviewTab.real-element.test.tsx

### ST-08 Decide clashes, exclusions and merges cell by cell

- What: where both sides have a value ("Both have"), choose Use existing / Use incoming / Clear per
  cell, rules Keep existing / Use incoming / Both / Vote / Min / Max / Mean; Exclude / Include rows,
  Include all; Merge / Keep separate for nodes that match; filter cells All / Open / Decided.
- Availability: flag:source-steps
- Evidence: ws/source-steps/WorkspaceParts.tsx:58-145 (DifferRow, ReduceRow), 290-465 (TableActions, CellsPane);
  ws/source-steps/words.ts RULE_WORDS, CELL_FILTERS.
- Tests: ws/source-steps/**tests**/JoinWorkspace.real-element.test.tsx

### ST-09 Live preview on the canvas, Before / After, card colors

- What: the canvas draws the draft: "Card colors" (each join's nodes and edges in its card's color)
  or "Styled"; "Before / After" (key B) flips between the graph now and with the joins; a key lists
  merged / new / removed / changed nodes and edges; Cancel (Esc) and Done commit or drop the draft.
- Availability: flag:source-steps
- Evidence: ws/source-steps/JoinHead.tsx:72-187, 188-...; ws/source-steps/keys.ts (SIDE_KEY "B").
- Tests: ws/source-steps/**tests**/PreviewTab.real-element.test.tsx, ws/source-steps/**tests**/JoinWorkspaceKeys.real-element.test.tsx

### ST-10 Workspace menu: Undo, Redo, Frame, table, Reader edits, Clear

- What: the workspace's "..." menu: Undo (Mod+Z), Redo (Mod+Shift+Z), "Frame the matches", Hide /
  Show table, "Reader edits" (R) list (each reader edit with Delete, marked lost or source changed),
  Clear (all cards; "Cleared, cannot be undone" when nothing was written).
- Availability: flag:source-steps; Frame the matches / Hide table / Clear pr:10427
- Evidence: PR 10427 ws/source-steps/JoinWorkspace.tsx:540-608 (headItems); ws/source-steps/ReaderEdits.tsx:22.
- Tests: ws/source-steps/**tests**/JoinWorkspaceKeys.real-element.test.tsx, ws/source-steps/**tests**/StepsList.real-element.test.tsx

### ST-11 Card menu: Rename, Turn off, Move up / down, Delete

- What: each join card's "..." as Filters cards have it: Rename (F2), Turn off / Turn on, Move up,
  Move down, Delete; a turned-off card reads "Off" and its join stops applying.
- Availability: pr:10427 (Delete only on flag:source-steps master)
- Evidence: PR 10427 ws/source-steps/JoinWorkspace.tsx:450-538 (joinCardItems, moveTo);
  PR 10427 ws/workspace/selection/cardMenu.ts:40-100.
- Tests: PR 10427 ws/source-steps/**tests**/JoinWorkspaceKeys.real-element.test.tsx, PR 10427 ws/source-steps/**tests**/JoinWorkspace.real-element.test.tsx

### ST-12 Draft-open guard

- What: adding a source while a source card's draft is open asks "Draft open": Cancel / Discard /
  Commit, then carries on.
- Availability: flag:source-steps
- Evidence: ws/source-steps/DraftOpenDialog.tsx:15; ws/Workspace.tsx:478; ws/start/open.ts:451-456.
- Tests: ws/source-steps/**tests**/StagedSources.real-element.test.tsx

---

## 8. Filters

### FL-01 Filters section per source and for the graph

- What: a "Filters" section inside each source entry judges only that load's elements; with no
  load, or several, a graph-level Filters section sits under Data sources for filters of no load.
  Header "+" (Add filter); with two or more active filters, "N of M" or "Passes none".
- How: Data place > Sources > entry > Filters "+" (or graph Filters "+"); toolbar / Quick actions
  "Filters".
- Availability: master (per-source filters already merged, commit ef684eee2f; PR 10284 branch not
  present)
- Evidence: ws/data-place/Filters.tsx:154-421; ws/data-place/DataPlace.tsx:79-81;
  ws/data-place/SourceEntry.tsx:349 (per-source FiltersSection); ws/toolbar/commands.ts:373-381 (`filters.open`).
- Tests: ws/data-place/**tests**/Filters.real-element.test.tsx, ws/data-place/**tests**/SourceCondition.real-element.test.tsx

### FL-02 Filter card editor (keep / except steps)

- What: a new card opens the selection editor: "Filter on" Nodes / Edges, starting from all and
  narrowed by Keep and Except steps on fields (ranges, categories, text), plus shapes the element
  offers (largest component, neighbors of seeds); the card names itself from its first step and
  counts what stays ("140 of 900"). Done closes it, an empty new card is dropped.
- Availability: master
- Evidence: ws/data-place/Filters.tsx:503-912 (FilterCard, FilterSelection use);
  ws/data-place/filterCards.ts:133-185 (card shapes), 82 (`openFilterDraft`).
- Tests: ws/data-place/**tests**/FilterCardKinds.real-element.test.tsx, ws/data-place/**tests**/FilterCardStates.real-element.test.tsx,
  ws/data-place/**tests**/FilterLaysOutShown.real-element.test.tsx

### FL-03 Card on/off, rename, duplicate, select, delete

- What: each card's "Use <name>" checkbox turns it on or off; "More" menu: Edit (Enter), Rename
  (F2), "Select N" (select what it matches), Duplicate (Mod+D), Delete (Delete).
- Availability: master
- Evidence: ws/data-place/Filters.tsx:636-695, 855-890.
- Tests: ws/data-place/**tests**/Filters.real-element.test.tsx, ws/data-place/**tests**/FilterCardStates.real-element.test.tsx

### FL-04 Header filter chip and Clear filters

- What: while any filter hides something, the header shows a chip ("120 of 900 nodes") that
  opens the Data place and an x "Clear filters" (turns every hiding filter off, one undo step);
  every filter change is announced.
- Availability: master
- Evidence: ws/data-place/Filters.tsx:970-1063; ws/frame/Header.tsx:148.
- Tests: ws/data-place/**tests**/Filters.real-element.test.tsx, ws/data-place/**tests**/FilterCardStates.real-element.test.tsx

### FL-05 Filter to... from a column or attribute

- What: start a filter card on a number or category column from the Table header menu or the
  attribute inspector.
- Availability: master
- Evidence: ws/data-place/commands.ts:238-255; ws/data-place/attributeActions.ts:64-75.
- Tests: ws/data-place/**tests**/AttributeActions.real-element.test.tsx, ws/table/**tests**/TableEditorSelection.real-element.test.tsx

### FL-06 Filters survive save and reopen (open drafts too)

- What: filters and an unfinished filter card come back with the project.
- Availability: master
- Evidence: ws/data-place/Filters.tsx:207-233 (`openDrafts`).
- Tests: ws/data-place/**tests**/FilterReopen.real-element.test.tsx

---

## 9. Table dock

### TB-01 Open and close the table

- What: a dock under the canvas listing nodes and edges as rows.
- How: toolbar / Quick actions "Table" (Shift+T); "Close table" x; Esc from the grid returns to
  the Table button. Disabled with "No project is open" / "No data yet".
- Availability: master
- Evidence: ws/table/commands.ts:4-41; ws/table/TableDock.tsx:685-700, 785-1095.
- Tests: ws/table/**tests**/TableDock.real-element.test.tsx

### TB-02 Nodes, Edges and group-result tabs

- What: tabs Nodes, Edges (only when there are edges), and one tab per grouping result (community
  runs) listing groups "Largest group first"; a group's menu shows its members in the Nodes tab
  with a removable chip "<run>: <group>".
- Availability: master
- Evidence: ws/table/TableDock.tsx:143-185, 316-330, 547-620, 955-970; ws/table/GroupTable.tsx:32-105.
- Tests: ws/table/**tests**/TableDock.real-element.test.tsx

### TB-03 Counts, Shown / All, With issues

- What: the strip says "120 of 900 nodes"; when filters hide records, "Records" Shown / All;
  "With issues N" chip narrows to rows an issue is on.
- Availability: master
- Evidence: ws/table/TableDock.tsx:289-314, 629-683.
- Tests: ws/table/**tests**/IssueRows.real-element.test.tsx, ws/table/**tests**/TableDock.real-element.test.tsx

### TB-04 Sort

- What: click a header to sort (words A to Z first, numbers highest first), or header menu Sort
  ascending / Sort descending; a slow sort shows "Sorting N%" with Cancel (keeps the old order); the
  caption says the sort.
- Availability: master
- Evidence: ws/table/RecordTable.tsx:182-290; ws/table/HeaderMenu.tsx:257-270.
- Tests: ws/table/**tests**/TableSortCancel.real-element.test.tsx, ws/table/**tests**/TableReading.real-element.test.tsx

### TB-05 Column header menu: type, role, rename, hide, move

- What: Type (text / number / yes/no / date / category, with "N will not convert" warnings), Role
  (None, Label, Kind, Weight, Time, location kinds, X/Y/Z, ... and load-time roles on reloadable
  sources), Rename..., Hide, Hide others, Unhide (one or all), Move left / Move right, Filter to...,
  Details (opens the attribute inspector).
- Availability: master
- Evidence: ws/table/HeaderMenu.tsx:106-273; ws/table/HeaderCell.tsx:108-170 (RenamePopover);
  ws/table/RecordTable.tsx:296-322 (move); ws/table/columns.ts:261-328; ws/data-place/commands.ts:238-271.
- Tests: ws/table/**tests**/TableDockConfig.real-element.test.tsx, ws/table/**tests**/TableColumnsTogether.real-element.test.tsx,
  ws/table/**tests**/TableDates.real-element.test.tsx

### TB-06 Columns menu

- What: "Columns: N of M" lists Ids, Attributes and Results with check marks to show or hide.
- Availability: master
- Evidence: ws/table/TableDock.tsx:186-283.
- Tests: ws/table/**tests**/TableDockConfig.real-element.test.tsx

### TB-07 Row selection synced with the canvas

- What: clicking rows selects those nodes or edges in the graph (and the canvas selection shows in
  the rows); with "pick on canvas" armed a row click picks the reference node. Rows take their group
  color while group colors are drawn.
- Availability: master
- Evidence: ws/table/RecordTable.tsx:363-426.
- Tests: ws/table/**tests**/TableEditorSelection.real-element.test.tsx, ws/table/**tests**/TableSelectCondition.real-element.test.tsx

### TB-08 Maximize and table export

- What: "Maximize table" fills the window with the table beside the Data place configuration (Esc
  restores); "Table options" > "Export..." opens the export dialog on this table.
- Availability: master
- Evidence: ws/table/TableDock.tsx:335-358, 499-534; ws/table/MaximizedPanel.tsx.
- Tests: ws/table/**tests**/TableDockConfig.real-element.test.tsx, ws/table/**tests**/TableDock.real-element.test.tsx

### TB-09 Data issues: fix, ignore, show rows

- What: columns with issues carry a header warning; the header menu and the issues list offer each
  issue's fixes (Make blank, Read as decimals, Add nodes, Remove nodes and edges, Merge, Keep, Keep
  first, Merge rows, Trim, Merge case, Read as yes/no), Ignore / Restore, Ignore all / "Ignore in all
  columns", Show rows; Ignored and Resolved groups can be shown.
- Availability: master
- Evidence: ws/table/IssuesList.tsx:29-297; ws/table/HeaderCell.tsx:52-106; ws/table/HeaderMenu.tsx:121-166;
  ws/table/columns.ts:450-472.
- Tests: ws/table/**tests**/IssueRows.real-element.test.tsx, ws/data-place/**tests**/SourceIssues.real-element.test.tsx,
  ws/data-place/**tests**/YesNo.real-element.test.tsx

---

## 10. Near-misses

### 10a. Things a user might expect here that the app does not offer

- Editing cell values in the table or adding / deleting rows by hand (the table is read-only; only
  column type, role and name change). Research capability: in-place-data-editing.
- Searching or text-filtering the table: RecordTable takes a `matching` text but TableDock never
  passes one (ws/table/RecordTable.tsx:182-206 vs ws/table/TableDock.tsx:1038-1060).
- Choosing an Excel sheet, a CSV file shape (edge list / node list / adjacency list), missing-value
  markers, header row, JSON collection, OBO relations and other reader options: File settings offers
  only Format, Separator and Error limit (ws/data-page/DataPage.tsx:976-1042).
- More than two files in one load (a third file is refused with a notice), a folder, or a zip.
- Adjacency or weighted matrix import, RDF / SPARQL results, Parquet / Arrow, GFA and other research
  formats (capabilities matrix-import, rdf-import, query-result-import, columnar-table-import,
  gfa-sequence-graph-import): no reader in the catalog.
- Saved, reusable import mappings ("read next month's file the way I read this one" beyond
  Replace): capability saved-import-mappings. Replace and Edit source reuse a load's own roles only.
- Saved, named filter sets to reapply on another graph (capability saved-filters); filters are per
  project only.
- Fuzzy or variant name matching in joins beyond Ignore case / Ignore spaces (capability
  batch-name-matching, cross-script-name-matching).
- An exportable import report (rows read, skipped with reasons): the Data page and the source
  inspector show it but nothing exports it (capability import-report).
- Progress or streaming display for a large file beyond the read progress bar (capability
  progressive-loading).
- Live database connections are in the separate Network data... form (server area), not here.
- The Data page "Add to <project>" form (with its repeated-edges warning, DP-11) is not reached by
  the normal add doors, which add directly; it appears only on a request with intent "add".
- Separator the element detected is not shown (#911); the element does not name a suggested
  weight column (#926) or list the nodes and edges a load makes (#927) or the parse error row (#803).

### 10b. graphty-element can, the app does not expose (element-only)

- Record editing: `data.addNodes`, `addEdges`, `updateNodes`, `updateEdges`, `removeNodes`,
  `removeEdges`, `mergeNodes` (graphty-element/api/session.api.md, SessionDataApi at 6841-7027);
  no app caller.
- `data.importColumns` (add columns from a file onto existing nodes without a join).
- `data.lineage` (which source and row an element came from) and `data.derivedColumns`.
- `data.checkSource` / `data.testSource` / `data.listSource` (probe or list a source before
  loading, check whether it changed).
- `data.declareType`, `data.moveColumns`, `data.conflicts`, `data.fingerprint`, `data.snapshot`.
- Per-format reader options in the format catalog (graphty-element/src/catalog/formats.ts:53-310:
  File Shape, Node Id Column, Edge Start / End Field, Missing Values, Sheet, Table, Ontology Ids,
  Relations, Non-Integer Ids, Repair Bare Ampersands, ...).
- Table text matching (`matching: { text }` page option) used only by the selection workspace's
  matches strip, not the Table dock.

---

Feature count: 70 ids (IN 8, DP 11, DS 10, FD 6, RP 3, JN 5, ST 12, FL 6, TB 9). Five of them
(RP-03 and JN-01 to JN-04) are superseded once source-steps is on; JN-05 (Edit join) stays reachable.
