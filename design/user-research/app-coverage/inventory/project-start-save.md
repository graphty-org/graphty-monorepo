# Inventory: start screen, projects, save and open, autosave, network data, privacy, frame, settings

Area id: project-start-save. Base: origin/master (fetched 2026-11-28), with the four experiments on
(cosmograph, file-styles, source-steps, source-references) and the open feature pull requests treated as
merged. Paths are relative to the repository root; `ws/` stands for `graphty/src/workspace/`.

How to read the tests column: every graphty test runs in a real Chromium through Vitest browser mode
(graphty/vitest.config.ts, Playwright provider). `*.real-element.test.tsx` files mount the real
graphty-element and drive it with real clicks and keys; plain `*.test.tsx` files run in the same browser
with a stand-in element. `graphty/acceptance/routes.mjs` is the dry run against the built app (Playwright,
headless Chromium); every route starts on the start page and ends with a reload check
(`graphty/acceptance/reload-check.mjs`).

Availability: `master` = on master with no flag; `flag:<id>` = behind an experiment (treated as on);
`pr:<n>` = only on an open pull request branch.

Counts used below (read from the catalogs): the app's own samples are 8 (`graphty/src/data/sampleManifest.ts`
START_SAMPLES), files from other programs 15 (PROGRAM_SAMPLES), network samples 4
(`ws/start/network-samples.json`), graph-samples datasets 23 (17 small + 6 hosted,
`graph-samples/src/datasets/catalog.ts`, `hosted.ts`), generators 58 (`graph-samples/src/generators/catalog.ts`).
Datasets past graphty-element's ceilings (100,000 nodes or 1,000,000 edges, `graphty-element/src/session/limits.ts`
lines 171 and 185) are left out of the library: road-ny, ogbn-arxiv and com-dblp. Datasets over 10,000 nodes
(go-basic, disease-ontology, bioplex3-hct116) ask before downloading. The four datasets the app has its own
copy of (les-miserables, karate, football, florentine-families) are shown once, as the app's sample.

---

## 1. Start screen (landing page)

### PSS-01 start-page

- What a user can do: see a landing page whenever no project is open: the graphty lockup, the headline
  "Analyze any network. Free and open source." (first visit) or "Welcome back." (returning), a launcher card,
  a live 3D graph behind it, a bar of facts, a "Your projects" band (returning only), the Sample library
  and a footer. The page scrolls; the workspace never does.
- How to reach it: open graphty.app with no project; Main menu > Back to start from a project.
- Availability: master
- Code: ws/start/StartScreen.tsx:528-772 (StartScreen), 659-742 (hero section), 744-749 (Your projects band)
- Limits/options: the returning variant appears as soon as Recent projects holds one entry
  (StartScreen.tsx:563). Opens with a scroll-linked sticky header (StartScreen.tsx:501-519).
- Tests: ws/start/**tests**/StartScreen.test.tsx, ws/start/**tests**/StartPageFrame.real-element.test.tsx,
  ws/start/**tests**/StartScreen.real-element.test.tsx, ws/frame/**tests**/Workspace.test.tsx ("opens on the
  start screen"); every route in graphty/acceptance/routes.mjs starts here.

### PSS-02 first-visit-launcher

- What a user can do: on a first visit, start from four buttons: Open a file (large, subtitle "CSV, GraphML,
  GEXF, Cytoscape, or a saved project"), Open network data, Samples (scrolls to the library) and New project.
  A line under it says "Or drop a file anywhere. It never leaves your computer."
- How to reach it: start page, launcher card.
- Availability: master
- Code: ws/start/StartScreen.tsx:576-616 (buttons), 712-736 (first-visit card), 567-570 (Samples scroll)
- Limits/options: Open a file accepts one file, or two (a node file and an edge file); more than two names the
  rest in a "Not added: ..." notice (ws/start/open.ts:695-700).
- Tests: ws/start/**tests**/StartScreen.test.tsx ("offers the first visit's ways in", "opens an empty project
  for New project", "scrolls to the samples for Samples", "pops up the kinds of network");
  ws/start/**tests**/StartPage.real-element.test.tsx ("opens the file chosen from Open a file as a project").

### PSS-03 returning-launcher

- What a user can do: when they have saved work, see "Welcome back.", a big "Resume <project>" button with
  "Saved <when> -- <file>", up to three more recent project tiles (name, file, how long ago), an "All
  projects" link that scrolls to Your projects, and Open a file, New project, Open network data.
- How to reach it: start page after at least one project was saved in this browser or located from a file.
- Availability: master
- Code: ws/start/StartScreen.tsx:140-166 (RecentTile), 663-711 (returning card), 99-110 (saved-when words)
- Limits/options: tiles show a picture slot, but no code writes a thumbnail today, so every tile shows the
  "no picture" glyph (see near-misses).
- Tests: ws/start/**tests**/StartPage.real-element.test.tsx ("reopens the newest recent project from Resume");
  ws/start/**tests**/FocusAfterClose.real-element.test.tsx ("Enter on a recent project hands focus to the
  graph's heading"); ws/start/**tests**/NetworkStart.real-element.test.tsx ("offers Open network data to a
  returning reader").

### PSS-04 drop-file-anywhere

- What a user can do: drag a file onto any part of the start page (or onto an open project) to open it; a
  "Drop to open -- The file is read here and never uploaded." outline shows while dragging.
- How to reach it: drag and drop from the desktop.
- Availability: master
- Code: ws/start/StartScreen.tsx:548-561, 755-767; ws/start/open.ts:794-806 (useDropToOpen inside a project)
- Limits/options: same rules as Open a file (one file, or node file + edge file).
- Tests: ws/start/**tests**/DropOutline.real-element.test.tsx; ws/start/**tests**/open-doors.real-element.test.tsx
  ("reads a node file and an edge file dropped together as one load").

### PSS-05 hero-graph-explore

- What a user can do: turn the live Les Miserables graph behind the launcher by dragging or with the arrow
  keys; point at a node to fade what it is not linked to; click a node to see a "Node details" card with its
  connections and community; pause or resume the slow turning.
- How to reach it: start page hero; pause/play icon button "Pause the turning" / "Turn the graph".
- Availability: master
- Code: ws/start/HeroGraph.tsx:337-750 (body), 668-683 (element), 716-727 (pause), 878-915 (NodeCard),
  ws/start/heroTurns.ts
- Limits/options: honors reduced motion (HeroGraph.tsx:253 prefersStill); fixed sample (Les Miserables) and
  fixed seed 9 (HeroGraph.tsx:52). Retry button when the graph fails to load (HeroGraph.tsx:353-370).
- Tests: ws/start/**tests**/StartPage.real-element.test.tsx ("fades what a pointed-at node is not linked to",
  "shows a clicked node's card", "pauses and resumes the turning"); ws/start/**tests**/HeroArrival.real-element.test.tsx.

### PSS-06 hero-graph-analyses

- What a user can do: press toggle chips over the hero graph to run real graphty-element algorithms on it:
  Communities (color by community), Key players (name the most central), Shortest path (Napoleon to Brujon),
  2D (flatten the view). A caption under the chips says what each found.
- How to reach it: start page, "Analyze the graph" toolbar over the hero.
- Availability: master
- Code: ws/start/HeroGraph.tsx:687-728 (chips), 200-230 (state and caption), 752-840 (runs)
- Limits/options: demo only; nothing carries into a project.
- Tests: ws/start/**tests**/StartPage.real-element.test.tsx ("shows Key players and Shortest path at the same
  time", "draws the shortest route in the page's path color", "draws every node in the page's neutral gray with
  Communities off", "names the shortest path's ends over the graph").

### PSS-07 start-header-and-links

- What a user can do: use the start page's header: graphty logo (back to top once scrolled), Samples (scroll to
  the library), Docs, For developers (graphty-element docs), GitHub, the light/dark toggle, and the Settings
  gear.
- How to reach it: top of the start page.
- Availability: master
- Code: ws/start/StartScreen.tsx:620-657
- Limits/options: Docs and For developers open graphty.app/docs pages; GitHub opens a new tab.
- Tests: ws/start/**tests**/StartPageFrame.real-element.test.tsx ("shows the header's own lockup only once the
  page is scrolled past the big one", "switches the theme in place from the button at the top right").

### PSS-08 fact-bar-and-footer

- What a user can do: read the counts of algorithms and layouts graphty-element offers (live from its catalog),
  "MIT licensed on GitHub", "2D, 3D, VR and AR", "GPU accelerated", and "Put it on your own site"; the footer
  lists the formats it opens, license, GitHub, Docs, a Privacy link (only on a site that sends analytics) and
  `npm i @graphty/graphty-element`.
- How to reach it: bottom of the hero and bottom of the page.
- Availability: master
- Code: ws/start/StartScreen.tsx:174-207 (FactBar), 452-488 (PageFoot)
- Limits/options: counts appear once the hero graph's session is up.
- Tests: ws/start/**tests**/StartPage.real-element.test.tsx ("counts as many layouts as the Layout list offers");
  ws/start/**tests**/StartPageFrame.real-element.test.tsx ("ends the first view with the bar of facts on an iPad").

### PSS-09 your-projects-list

- What a user can do: see every project kept in this browser and every remembered project file, newest
  first, with "In this browser - <size> - <when>" or "<when> - Locate..."; click a row to open it; use the
  row's "More for <name>" menu for Open and Remove from this browser (asks "Remove <name> from this browser?")
  or Remove from list. A file the browser can no longer read says "This file can no longer be read.
  Locate...". When the browser has not promised to keep its storage, a note says "This browser can clear
  projects kept here. Save a local copy of any project you need to keep."
- How to reach it: start page, "Your projects" band (returning readers); "All projects" link.
- Availability: master
- Code: ws/project/RecentProjects.tsx:22-235; ws/project/recent.ts (IndexedDB store "graphty-workspace" /
  "recent-projects", KEEP = 12 file entries); ws/project/actions.ts:1057-1116 (openRecent, locateRecent,
  removeRecent)
- Limits/options: remembered files are kept at most 12 (recent.ts KEEP); browser-kept projects are listed
  without a cap; a file entry exists only where the browser gives a file handle (Chromium, via Locate...).
- Tests: ws/project/**tests**/project.test.tsx ("lists recent projects with their size, asks for a downloaded
  file with Locate..., and removes one", "lists a project kept in this browser, and Remove from this browser
  asks first", "notes that the browser can clear kept projects"); ws/project/**tests**/OpenFiles.real-element.test.tsx
  ("Locate... from Recent projects").

---

## 2. Sample library

### PSS-10 sample-library-browse

- What a user can do: browse every sample in one library: a search box ("Search N samples: karate, airline,
  protein, small world..."), Grid/List view toggle, field filter chips (Any, Social, Sports, Science, Culture,
  Politics, Animals, Places, Biology, Ontology, Other programs, Network, Generated), and four sections:
  the samples, "Files from other programs", "Load network data", "Generate a graph". Each card has a picture,
  a hook line, the name, a field tag and its size. No match says "No sample matches ...".
- How to reach it: start page, scroll down or press Samples.
- Availability: master
- Code: ws/start/StartScreen.tsx:228-445 (SampleLibrary); ws/start/sampleLibrary.ts:25-92 (fields and hooks),
  167-216 (tiles); ws/start/SampleCard.tsx
- Limits/options: search matches name, hook, field and description; one field at a time.
- Tests: ws/start/**tests**/StartScreen.test.tsx ("narrows the sample library to what the search box names",
  "narrows the sample library to one field"); ws/start/**tests**/SampleCard.test.tsx.

### PSS-11 open-app-sample

- What a user can do: open one of the app's 8 own samples (Les Miserables, Zachary's karate club, College
  football, Florentine families, Campus contacts (timed), Graph researchers, Marvel films, Paper citations) as
  a new project named after it, drawn where its data placed it, with nothing run; one Undo takes the whole
  opening back.
- How to reach it: click its card on the start page; or the command palette entry "Open sample: <name>".
- Availability: master
- Code: ws/start/open.ts:540-554 (openSample), 486-497 (openSeparate), 70-115 (openProject);
  ws/start/commands.ts:17-28 (sample commands); graphty/src/data/sampleManifest.ts:59-125
- Limits/options: opening over unsaved changes asks first (via unlessUnsaved).
- Tests: ws/start/**tests**/StartScreen.real-element.test.tsx ("opens <sample> with the source's counts");
  ws/start/**tests**/Opened.real-element.test.tsx; ws/start/**tests**/StartPageFrame.real-element.test.tsx ("opens the
  timed campus contacts sample"); acceptance routes t37a/t37b (Samples, then a sample's card).

### PSS-12 open-catalog-dataset

- What a user can do: open any other graph-samples dataset that fits in the browser (16 more beyond the app's
  copies, e.g. dolphins, political books, C. elegans, OpenFlights, Venice transit, Gene Ontology slim, yeast,
  Stelzl interactome, Gene Ontology, Disease Ontology, BioPlex); it downloads from graphty.app and opens as a
  new project. A large one first shows a dialog with its node and edge counts, download size, a timing
  warning, its source site and license, with Cancel and Open.
- How to reach it: start page library card (or Samples dialog).
- Availability: master
- Code: ws/start/open.ts:257-266 (openDataset), 206-208 (datasetBase); ws/start/LibraryDialogs.tsx:38-80
  (DatasetDialog); ws/start/library.ts:345-358 (fitsInBrowser, isLarge)
- Limits/options: hidden when past 100,000 nodes or 1,000,000 edges; asks first past 10,000 nodes.
- Tests: ws/start/**tests**/StartPageFrame.real-element.test.tsx ("offers every dataset graph-samples lists that
  graphty-element opens, and opens one", "says what a large dataset takes before it downloads, and leaves out one
  the element does not open"); ws/start/**tests**/CatalogSamples.real-element.test.tsx;
  ws/start/**tests**/OpenAgainAndAddAgain.real-element.test.tsx ("opens the dataset again").

### PSS-13 open-program-file-sample

- What a user can do: open one sample file from each of 15 programs graphty reads (yEd, yEd Live, Cytoscape,
  Cytoscape XGMML, NDEx CX, NDEx CX2, Cytoscape.js, Gephi, Graphviz, OGDF, Pajek, Neo4j, OBO Foundry,
  Cytoscape SIF, Cytoscape CSV table, D3), drawn with the shapes, colors and labels its program gave it.
- How to reach it: start page library, "Files from other programs" section.
- Availability: master; drawing the program's own styles needs flag:file-styles
- Code: ws/start/sampleLibrary.ts:249-266 (PROGRAM_TILES); graphty/src/data/sampleManifest.ts:141-295;
  ws/start/open.ts:397-411 (file styles on load)
- Limits/options: the file-styles look follows Settings > General > Import styles from files (PSS-66).
- Tests: ws/start/**tests**/ProgramSamples.real-element.test.tsx; ws/start/**tests**/SavedPositions.real-element.test.tsx.

### PSS-14 open-network-sample

- What a user can do: read a small live graph from a public server, one of each kind: NDEx (WikiPathways
  WP5483), Neo4j (movies demo), SPARQL (UniProt TP53), REST API (deps.dev webpack). The card shows busy while
  it reads; the project opens with the Style panel on the Everything row; a failure keeps the reader on the
  start page with a notice.
- How to reach it: start page library, "Load network data" section.
- Availability: master
- Code: ws/start/open.ts:147-178 (openNetworkSample); ws/start/sampleLibrary.ts:285-309; ws/start/network-samples.json;
  ws/start/StartScreen.tsx:238-251 (busy and abort)
- Limits/options: one read at a time; clicking another card aborts the first.
- Tests: ws/start/**tests**/NetworkStart.real-element.test.tsx ("shows one sample of each kind of source, before
  Generate a graph").

### PSS-15 generate-graph

- What a user can do: build a graph from one of 58 generators (Barabasi-Albert, Erdos-Renyi, Watts-Strogatz,
  stochastic block model, LFR, lattices, trees, classic named graphs, flow networks, ...). A dialog titled with
  the generator's name shows its description and every parameter at its default (number fields with min/max,
  switches, choice lists; a random one has a seed), with Cancel and Generate. The same settings always build
  the same graph.
- How to reach it: start page library, "Generate a graph"; in a project, Data > Sources + > Generator...
- Availability: master
- Code: ws/start/LibraryDialogs.tsx:82-230 (GeneratorDialog, ParamControl); ws/start/open.ts:275-288
  (openGenerated); ws/start/commands.ts:63-72 (data.generate)
- Limits/options: parameter ranges from the generator's descriptor.
- Tests: ws/start/**tests**/StartPageFrame.real-element.test.tsx ("lists every generator, and generates a small
  graph with the parameters set"); ws/start/**tests**/OpenAgainAndAddAgain.real-element.test.tsx ("opens the
  generated graph again with the same parameters").

### PSS-16 samples-dialog-in-project

- What a user can do: inside a project, open the same library as a dialog ("Samples") with a search box and
  group chips (All, Samples, Other programs, Network, Generated); a card click adds that sample to the open
  project as another source (or as the first source of an empty project); while the project holds data, each
  card has a corner button "Open <name> as a separate graph" that opens it as a new project instead.
- How to reach it: Data place > Sources + > Samples... (or Generator..., which opens it on Generated); the empty
  canvas card's Samples door.
- Availability: master; with flag:source-steps a second source is staged then added (pr:10427 and pr:10393 draw
  it at once as its own nodes)
- Code: ws/start/SamplesDialog.tsx:210-345; ws/start/commands.ts:55-72; ws/data-place/AddSourceMenu.tsx:16;
  ws/canvas/CanvasOverlays.tsx:373; ws/start/open.ts:438-480 (takeIn)
- Limits/options: the list is read from the same tiles as the start page, so they cannot differ.
- Tests: ws/start/**tests**/SamplesDialog.test.tsx; ws/start/**tests**/SampleCard.test.tsx ("shows the same
  samples ... on the start page and in Samples").

---

## 3. Opening files and projects

### PSS-17 open-project-or-file

- What a user can do: choose a file (or a node file and an edge file) from the computer. graphty-element
  decides what it is: a saved graphty project opens in place of the open one; a data file (CSV, TSV, JSON,
  GraphML, GEXF, GML, DOT, Pajek, Cytoscape, ...) opens as a new project from the start page, or is added to the
  open project; a saved style or recipe file is added to the project ("Added <file> to this project").
- How to reach it: start page Open a file; Main menu > Open project or file...; Mod+O; Data > Sources + > File...
- Availability: master
- Code: ws/start/commands.ts:40-53; ws/start/open.ts:681-701 (openFiles), 763-765 (chooseAndOpenFile);
  ws/project/actions.ts:898-987 (openInSession, openProjectFile)
- Limits/options: a project file replaces the open project only after the discard question (PSS-29).
- Tests: ws/project/**tests**/OpenFiles.real-element.test.tsx ("Open project or file... inside an open project
  adds a saved style"); ws/start/**tests**/open-doors.real-element.test.tsx ("adds the file chosen with File...");
  ws/project/**tests**/Project.real-element.test.tsx ("a saved sample opened again with Open a file");
  acceptance routes t50a/t50b (upload a .graphty.json via Open a file).

### PSS-18 open-v2-project-dialog

- What a user can do: before a version 2 project file opens (one not kept in this browser), see an "Open
  <file>" dialog: tick which sections to load, choose per analysis run "Rerun" or "Restore" its saved results,
  see "Referenced sources" with Locate... for local files and a "Fetch referenced sources" checkbox (nothing
  fetches without it), "Bind to this data by key" for sections written on other data, and warnings for held
  sections. A section file (one section only) opens an "Add <file>" or "Map <file>" dialog that pairs its
  columns with the open data's.
- How to reach it: open a version 2 .graphty file by any door.
- Availability: master
- Code: ws/project/saveV2.ts:140-167 (askOpenV2); ws/project/SaveFilesV2Dialogs.tsx:606-700 (RunRow,
  ReferencedRow), 763-930 (ColumnMapping, AddSectionDialog), 940-1160 (OpenV2Dialog)
- Limits/options: a project opened from this browser's own storage skips the dialog (actions.ts:860-896).
- Tests: ws/project/**tests**/SaveFilesV2Dialogs.real-element.test.tsx ("asks before fetching a source on the web",
  "lets each run rerun or restore its saved results", "offers to bind sections written on other data by key",
  "shows a held section file without letting it be added", "unpairs a mapped column");
  ws/project/**tests**/SaveFilesV2.real-element.test.tsx ("warns of a held section before opening",
  "maps the style file's column to the open data's").

### PSS-19 open-report-and-notices

- What a user can do: after an open, read a notice "Opened <name>" (with "N parts did not come back" and named
  references that could not be read), and for a version 2 file a report dialog listing what did not come back,
  with Refresh buttons for sources that changed. A file that pasted shaders gets a notice naming the held
  shaders with Run.
- How to reach it: automatic after open.
- Availability: master
- Code: ws/project/actions.ts:744-803 (openedProject), 840-851 (heldNotice); ws/project/saveV2.ts:177-193
  (showReport); ws/project/SaveFilesV2Dialogs.tsx:123-190 (ReportTable), 1164-1195 (ReportV2Dialog)
- Limits/options: none.
- Tests: ws/project/**tests**/SaveFilesV2.real-element.test.tsx ("holds a located file that changed since the save,
  and builds it when the reader clicks Refresh"); ws/settings/**tests**/ShaderSettings.real-element.test.tsx
  ("names a file's pasted shader in the load report; Run draws it").

### PSS-20 refused-file-back-to-start

- What a user can do: when a file cannot be read, stay on (or return to) the start page with a notice that says
  why, in plain words (unknown format, a parse failure at a line, a file the browser refused), and focus on
  Open a file.
- How to reach it: open an unreadable file.
- Availability: master
- Code: ws/start/open.ts:599-635 (openFirst back to start); ws/project/actions.ts:814-829 (openFailed),
  998-1023 (openPending)
- Limits/options: none.
- Tests: ws/project/**tests**/LoadError.real-element.test.tsx; ws/project/**tests**/OpenFiles.real-element.test.tsx
  ("goes back to the start screen, saying why, when the file cannot be read"); ws/start/**tests**/FocusAfterClose.real-element.test.tsx
  ("a refused file hands focus to Open a file, beside the reason").

### PSS-21 paste-as-source

- What a user can do: paste the clipboard as data: a web address opens the graph file there; any other text is
  read as a file (CSV, TSV, JSON, a graph format) named "Pasted data". An empty clipboard says "Clipboard empty".
- How to reach it: Data > Sources + > Paste; Mod+V.
- Availability: master
- Code: ws/start/commands.ts:73-80; ws/start/open.ts:768-792 (readPasted, pasteSource)
- Limits/options: needs the browser's clipboard permission.
- Tests: ws/start/**tests**/open-doors.real-element.test.tsx ("adds the clipboard's text as a source with Paste");
  ws/start/**tests**/OpenAgainAndAddAgain.real-element.test.tsx ("says the clipboard is empty").

### PSS-22 new-project

- What a user can do: start an empty "Untitled" project whose canvas offers File... and Samples doors.
- How to reach it: start page New project; Main menu > New project; "New from data..." (command palette, Data
  group) opens the Data page to build a new graph from a file.
- Availability: master
- Code: ws/frame/commands.ts:34-47 (project.new); ws/start/commands.ts:81-93 (data.new);
  ws/commands/registry.ts:235
- Limits/options: asks before discarding unsaved changes.
- Tests: ws/start/**tests**/StartScreen.test.tsx ("opens an empty project for New project");
  ws/project/**tests**/Project.real-element.test.tsx ("New project, then Discard, opens an empty project").

---

## 4. Project: name, save, save as, copies, recent

### PSS-23 rename-project

- What a user can do: rename the project in the header; the rename is an undoable step and marks the project
  unsaved; a refused rename keeps the old name with a notice.
- How to reach it: click the project name in the header (tooltip "Rename F2"); F2; Main menu > Rename.
- Availability: master
- Code: ws/frame/Header.tsx:82-153; ws/frame/commands.ts:48-56; ws/project/ProjectDialogs.tsx:244-266
- Limits/options: an empty name is ignored.
- Tests: ws/frame/**tests**/Workspace.test.tsx ("renames the project with F2 and with a tap on its name");
  ws/project/**tests**/Project.real-element.test.tsx ("renames through the element", "shows the name the element
  holds after a refused rename and after an Undo of a rename"); ws/project/**tests**/project.test.tsx ("puts Rename
  directly under New project").

### PSS-24 save-in-browser

- What a user can do: save the project in this browser (graphty-element's browser project store). The first
  Save opens Save as; later Saves write again without asking. A notice says "Saved <name> in this browser."
  and names anything the save could not keep; a report dialog lists work a version 2 file no longer holds.
- How to reach it: Main menu > Save; Mod+S.
- Availability: master
- Code: ws/project/commands.ts:22-30; ws/project/actions.ts:349-396 (writeProject), 526-537 (saveProject)
- Limits/options: disabled with "No project is open" or "The graph is still loading"; a refused save says why
  and the project stays unsaved. Saved projects live only in this browser.
- Tests: ws/project/**tests**/Project.real-element.test.tsx ("keeps the project in this browser, saves again
  without asking, and reopens it from Recent projects"); ws/project/**tests**/RecentAndSaveProblems.real-element.test.tsx
  ("says why a second Save did not keep the project"); ws/project/**tests**/project.test.tsx ("keeps Save closed
  while the graph is still loading").

### PSS-25 save-as-dialog

- What a user can do: in "Save <name> as": type a Name; pick a Preset (Everything, Share without notes, Style
  only, Recipe only, Starting kit, Journal, Record); tick Sections (Data, Style, Recipe, Settings, Results,
  Notes, View) with a summary of each; for data, choose Sources Copy or Reference (one switch, or "Each source"
  for a per-source choice, with the reason a source cannot be referenced); choose File: Full file or Section
  file (one section only). The whole project is kept in this browser as the project; any other choice becomes
  "Save copy" and downloads a file whose name is shown.
- How to reach it: Main menu > Save as...; Shift+Mod+S; the first Save.
- Availability: master; keeping a reference inside a version 1 file and the "Ref" mark on the Data sources list
  need flag:source-references
- Code: ws/project/SaveFilesV2Dialogs.tsx:221-243 (FileForm), 257-330 (SourcesChoice), 374-600 (SaveAsV2Dialog);
  ws/project/saveV2Words.ts:24-31 (section labels), 46-54 (presets); ws/project/actions.ts:405-430
  (version1Keeps), 483-520 (saveProjectAsV2)
- Limits/options: Save waits for graphty-element's verdict (an early Enter is kept); the dialog's choices
  survive a reload (saveAsDraft).
- Tests: ws/project/**tests**/SaveFilesV2.real-element.test.tsx ("saves with each preset", "keeps an Enter pressed
  before graphty-element answers"); ws/project/**tests**/SaveFilesV2Dialogs.real-element.test.tsx ("Save as: a
  custom choice, a full file again, nothing chosen, no name, and Cancel"); ws/project/**tests**/SourceCopy.real-element.test.tsx;
  ws/project/**tests**/project.test.tsx ("opens Save as titled with the project's name");
  ws/state/**tests**/FormDrafts.reload.real-element.test.tsx ("reopens Save as on the name the reader typed").

### PSS-26 save-local-copy

- What a user can do: download the project file (.graphty) to the computer as Save would write it; where Save
  goes and the unsaved mark do not change.
- How to reach it: Main menu > Save local copy...
- Availability: master
- Code: ws/project/commands.ts:42-50; ws/project/actions.ts:567-599
- Limits/options: a version 2 file only when Save as chose a reference; otherwise version 1.
- Tests: ws/project/**tests**/Project.real-element.test.tsx ("leaves an unsaved project unsaved after Save local
  copy..."); ws/project/**tests**/RecentAndSaveProblems.real-element.test.tsx ("says a local copy could not be
  saved"); ws/project/**tests**/SaveFilesV2.real-element.test.tsx ("downloads a whole-project local copy as version 1").

### PSS-27 keep-files-from-the-web

- What a user can do: when a project names 3D models or pictures by web address, the first save asks "Save
  files from the web": for each address (shown with its size) choose Embed model / Embed picture or Use URL.
  Asked once per project per visit.
- How to reach it: Save, Save as or Save local copy on a project with web models or pictures.
- Availability: master
- Code: ws/project/actions.ts:99-129 (askAssetChoices); ws/project/ProjectDialogs.tsx:108-226 (KeepAssetsDialog)
- Limits/options: Use URL is disabled for a model graphty-element cannot keep by address, with its reason.
- Tests: ws/project/**tests**/WebAddresses.real-element.test.tsx ("asks how to keep a model from the web on Save",
  "Cancel in the question saves nothing", "Save local copy... asks too").

### PSS-28 web-address-permission

- What a user can do: when an opened project wants to fetch something from the web (a model, a picture, a
  data source), answer "Open a web address?" with Cancel, Don't ask again for this project, Don't ask again,
  or Continue.
- How to reach it: automatic while a project opens or draws.
- Availability: master
- Code: ws/project/NetworkPrompt.tsx:42-150; ws/settings/preferences.ts:48-52 (OPEN_PROJECT_URLS),
  173 (PROJECT_HOSTS_KEY)
- Limits/options: per-project hosts and the global "allow" are kept on this machine, never in the file.
- Tests: ws/project/**tests**/WebAddresses.real-element.test.tsx ("asks before opening a model a project names",
  "Don't ask again for this project is kept on this machine", "Don't ask again is the reader's own preference").

### PSS-29 unsaved-changes-guard

- What a user can do: be asked "Discard unsaved changes?" ("<name> has changes that are not saved. They are
  lost if you continue.") with Cancel or Discard before anything replaces the project: New project, Back to
  start, opening a sample or another project, Open as a separate graph.
- How to reach it: automatic.
- Availability: master
- Code: ws/project/actions.ts:606-680 (askToDiscard, unlessUnsaved, closeProject); ws/project/ProjectDialogs.tsx:30-64
- Limits/options: Discard also drops this tab's kept autosave work.
- Tests: ws/project/**tests**/Project.real-element.test.tsx ("asks before Back to start or New project throws
  away unsaved changes"); ws/**tests**/FocusAfterAction.real-element.test.tsx.

### PSS-30 back-to-start

- What a user can do: close the project and return to the start page.
- How to reach it: Main menu > Back to start (first row).
- Availability: master
- Code: ws/project/commands.ts:51-57; ws/project/actions.ts:670-676
- Limits/options: asks over unsaved changes.
- Tests: ws/project/**tests**/project.test.tsx ("closes a project with nothing unsaved straight to the start
  screen"); ws/frame/**tests**/Workspace.test.tsx ("has one menu: Back to start first").

### PSS-31 open-recent-menu

- What a user can do: reopen a recent project from the Main menu's "Open recent" submenu (name and size); a
  project no longer kept says so; a file that can no longer be read offers Locate... on the notice.
- How to reach it: Main menu > Open recent > <project>.
- Availability: master
- Code: ws/project/RecentMenu.tsx:250-302; ws/frame/menus.tsx:151
- Limits/options: hidden while the list is empty.
- Tests: ws/project/**tests**/RecentAndSaveProblems.real-element.test.tsx ("Open recent in the main menu");
  ws/project/**tests**/project.test.tsx ("offers Open recent in the main menu once a project is remembered").

### PSS-32 locate-moved-file

- What a user can do: point graphty at a remembered project file again when the browser lost it or keeps no
  handle; the picked file opens and its handle is kept for next time (read-only permission).
- How to reach it: Your projects row "Locate..."; the Open recent notice's Locate...
- Availability: master (handles need a Chromium browser)
- Code: ws/project/files.ts:251-285 (readHandle, locateFile); ws/project/actions.ts:1090-1104
- Limits/options: never asks to edit the file.
- Tests: ws/project/**tests**/OpenFiles.real-element.test.tsx ("opens the picked project file and keeps its handle",
  "stays on the start screen when the reader cancels the picker"); ws/project/**tests**/project.test.tsx ("reopens a
  remembered file asking only to read it").

---

## 5. Autosave and recovery

### PSS-33 autosave-continuous

- What a user can do: have every change kept in this browser automatically (graphty-element's autosave); the
  status bar chip reads "Autosave: saved", "Autosave: saving...", "Autosave: not saved" or "Autosave: off",
  with a tooltip saying why (private window, out of space, storage stopped, graph too large, newer version).
- How to reach it: always on in the app; chip at the left of the status bar.
- Availability: master
- Code: graphty/src/App.tsx:31 (autosave: true); ws/autosave/autosave.ts (WORKSPACE_AUTOSAVE_KEY, options
  persist/manual/keepCamera); ws/autosave/AutosaveChip.tsx; ws/autosave/words.ts:29-90
- Limits/options: no switch to turn it off in the UI.
- Tests: ws/autosave/**tests**/Workspace.autosave.real-element.test.tsx; acceptance reload check
  (graphty/acceptance/reload-check.mjs keptByAutosave).

### PSS-34 reload-restores-tab

- What a user can do: reload (or have Safari end the tab) and get the same project back where they left it:
  the place, panel and style row, an open join workspace, an open Assistant, the dialog drafts (Save as name,
  Report a problem text). A project reloaded before its first write opens again the way it was opened (the
  same sample, dataset, generator with the same parameters, or network sample).
- How to reach it: automatic on reload.
- Availability: master
- Code: graphty/src/workspace/Workspace.tsx:251-290; ws/autosave/autosave.ts reopenOwn; ws/start/open.ts:306-334
  (openAgain); ws/autosave/restoreCheck.ts
- Limits/options: per tab (session storage); another tab's work is offered, not reopened.
- Tests: ws/autosave/**tests**/Workspace.autosave.real-element.test.tsx ("reopens this tab's work after a reload,
  at the place and layer the reader left", "keeps a rail click made while this tab's work reopens", "brings back an
  Assistant left open"); ws/autosave/**tests**/ReopenOwn.real-element.test.tsx; ws/start/**tests**/OpenAgainAndAddAgain.real-element.test.tsx;
  ws/state/**tests**/FormDrafts.reload.real-element.test.tsx; acceptance reload sweep.

### PSS-35 recover-unsaved-work

- What a user can do: on the start page, see "Unsaved work from your last visit -- <name> (<size>), changed
  <when>, was never saved to a file." and choose Restore (reopens it with its style layers and the tab they had
  open) or Discard (deletes it).
- How to reach it: start page, above the launcher, after a visit that left changed work.
- Availability: master
- Code: ws/autosave/RecoveredWork.tsx; ws/autosave/autosave.ts findKept, restoreRecovered, discardRecovered
- Limits/options: only the newest work with changes is offered.
- Tests: ws/autosave/**tests**/Workspace.autosave.real-element.test.tsx ("offers another tab's work with the project's
  name, and Restore opens it again", "offers the newest work with changes", "offers another tab's renamed work, and
  Discard deletes it").

### PSS-36 autosave-available-notice

- What a user can do: while working, be told when other kept work exists ("Open in another tab", "Data changed:
  earlier work kept aside", "Earlier work kept", or work from a newer graphty).
- How to reach it: notice on the canvas.
- Availability: master
- Code: ws/autosave/AutosaveChip.tsx (onAvailable); ws/autosave/words.ts:120-136
- Limits/options: none.
- Tests: ws/autosave/**tests**/words.test.ts (words only); none drives it in the real element.

### PSS-37 layout-across-visits

- What a user can do: find the panel widths, the table dock (open and height) and the legend switch as they
  left them on the next visit.
- How to reach it: automatic.
- Availability: master
- Code: ws/settings/preferences.ts:220-232 (WORKSPACE_LAYOUT); ws/state/store.ts:946-948
- Limits/options: per browser.
- Tests: ws/state/**tests**/LayoutAcrossVisits.real-element.test.tsx.

---

## 6. Network data (servers)

### PSS-38 open-network-data-chooser

- What a user can do: from the start page, pick a kind of network source from "Open network data": NDEx (Public
  biology networks), Neo4j (Run a Cypher query), SPARQL (Run a SPARQL query), REST API (JSON results as nodes
  and edges), URL (A graph file at a web address). A card opens an empty project with the Network data form
  open on that kind.
- How to reach it: start page Open network data.
- Availability: master
- Code: ws/start/NetworkDataDialog.tsx:447-508; ws/server/commands.ts openServerForm
- Limits/options: closing it opens nothing.
- Tests: ws/start/**tests**/NetworkStart.real-element.test.tsx ("pops up the four kinds of network and Load from URL",
  "opens the app with the form on <kind>", "opens nothing when the chooser is closed").

### PSS-39 network-data-form

- What a user can do: in the "Network data" pop-out: pick Kind (Cypher database, Neo4j, Memgraph on this
  computer, Gremlin server, SPARQL endpoint, NDEx, REST API, OpenAlex, URL, GitHub, Zenodo, Figshare, Amazon S3);
  fill Endpoint; sign in (User and Password, Token, or API key); Database; Start (Query, Seed nodes, Everything)
  with a starter Cypher or SPARQL query; the kind's own fields and advanced fields; Limit; "Expand on
  double-click" with Depth, Direction, Edge types and Expand limit. Test previews up to 25 nodes with their
  columns; Load reads the graph (merged in when the project already holds data). Failures show as a chip naming
  the server.
- How to reach it: Data > Sources + > Network data...; the start page chooser.
- Availability: master
- Code: ws/server/ServerForm.tsx:60-130 (expand fields), 273-350 (sign-in), 375-660 (form, Test, Load);
  ws/server/PreviewRows.tsx; ws/server/commands.ts:36-40 (serverKinds), 270-310 (serverLoad);
  graph-io/src/sources/*/descriptor.ts (kinds)
- Limits/options: Amazon Neptune is left out in browsers (no CORS, graph-io/src/sources/cypher/descriptor.ts:160);
  default limit 500 nodes; Test and Load enable only when the form is ready.
- Tests: ws/server/**tests**/ServerForm.real-element.test.tsx; ws/server/**tests**/ServerFormPaths.real-element.test.tsx;
  ws/start/**tests**/NetworkStart.real-element.test.tsx ("keeps the form open with the server's refusal", "previews a
  network larger than the preview").

### PSS-40 network-credentials-in-memory

- What a user can do: sign in once per visit; the login and API key are remembered in memory for Load more,
  Refresh and Expand, and never written to the project file (only the key's slot is saved).
- How to reach it: Network data form sign-in fields.
- Availability: master
- Code: ws/server/ServerForm.tsx:273, 437-442; ws/server/commands.ts formCredential
- Limits/options: lost on reload (asked again).
- Tests: ws/server/**tests**/ServerForm.real-element.test.tsx ("reuses the remembered login", "sends a typed API key,
  remembers it on this machine and saves only its slot", "shows no secret from a mapping");
  ws/start/**tests**/NetworkStart.real-element.test.tsx ("keeps the sign-in typed into the form for the project").

### PSS-41 edit-network-source

- What a user can do: reopen a loaded network source's form filled in, change it and Load to replace it in
  place; Undo restores the old read.
- How to reach it: Data place, the source row's menu > Edit...
- Availability: master
- Code: ws/server/commands.ts:395-405 (source.edit-network), editableSettings; ws/server/ServerForm.tsx:455-475
- Limits/options: not offered for a plain file.
- Tests: ws/server/**tests**/ServerForm.real-element.test.tsx ("shows what it fetches, opens the form filled in, and
  Load replaces it in place; Undo restores", "offers no edit for a file"); ws/server/**tests**/ServerFormPaths.real-element.test.tsx.

### PSS-42 expand-collapse-node

- What a user can do: on a node read from a server that can expand, choose Expand... (tooltip shows "+N on the
  server") to fetch its neighbors with Depth, Direction, Edge types and limit, or double-click when expand on
  double-click is on; Collapse removes what was expanded.
- How to reach it: select one node > Expand... / Collapse (Selection commands, canvas menu).
- Availability: master
- Code: ws/server/commands.ts:355-390; ws/server/NodeMenu.tsx:57-115
- Limits/options: only for sources whose kind declares expand.
- Tests: ws/server/**tests**/ServerForm.real-element.test.tsx ("tests, loads with a limit, loads more, expands, collapses
  and refreshes").

### PSS-43 approve-waiting-loads

- What a user can do: when a reopened project names network loads, see them in "Waiting loads" (kind and host)
  and press Approve before anything is fetched; a failed approval shows why.
- How to reach it: Data place, above Sources, after opening such a project.
- Availability: master
- Code: ws/server/ServerForm.tsx:670-712 (WaitingLoads), 718-760 (ServerPlace)
- Limits/options: a project kept in this browser reloads its own loads without asking.
- Tests: ws/server/**tests**/ServerFormPaths.real-element.test.tsx ("wait for Approve, named by kind and host");
  ws/server/**tests**/ServerReopen.real-element.test.tsx.

---

## 7. Privacy and feedback

### PSS-44 usage-data-question

- What a user can do: answer a card that explains what usage data is (with "What is collected" behind a
  disclosure) with Share usage data or No thanks; an answer line confirms and links "Change this in Settings >
  Privacy". On a site with analytics, until they answer only anonymous counts are sent.
- How to reach it: card pinned over the start page or a project on a first visit.
- Availability: master
- Code: ws/privacy/UsageDataCard.tsx; ws/privacy/UsageDataText.tsx; ws/privacy/usageData.ts;
  graphty/src/workspace/Workspace.tsx:474
- Limits/options: asked again if a Share was given before the site's analytics switched on.
- Tests: ws/start/**tests**/StartScreen.test.tsx ("asks about usage data in the owner's words", "turns usage data on
  with Share usage data", "keeps usage data off with No thanks", "does not show the card again");
  ws/privacy/**tests**/UsageNetwork.real-element.test.tsx; ws/start/**tests**/StartScreen.real-element.test.tsx.

### PSS-45 privacy-chip

- What a user can do: read at a glance what leaves the computer: "Local only", "Usage data on, content masked",
  or "Sends to <AI provider>"; the tooltip explains; a click opens Settings > Privacy (or the AI provider page).
- How to reach it: status bar, right end.
- Availability: master
- Code: ws/privacy/PrivacyChip.tsx; ws/frame/Frame.tsx:259-270
- Limits/options: none.
- Tests: ws/start/**tests**/StartScreen.test.tsx ("says nothing is sent in the privacy chip's tooltip");
  ws/frame/**tests**/Workspace.test.tsx ("says ... where the privacy chip leads").

### PSS-46 privacy-settings

- What a user can do: switch Share usage data on or off later and read "Where your data goes" (files read on this
  computer, never uploaded; the project saved where you save it; usage data state; the assistant's provider),
  with a Privacy details link to /privacy.html where analytics run.
- How to reach it: Settings > Privacy; command "Privacy settings".
- Availability: master
- Code: ws/settings/SettingsDialog.tsx:189-239; ws/privacy/commands.ts:8-15; graphty/public/privacy.html
- Limits/options: turning sharing off deletes what PostHog stored.
- Tests: ws/privacy/**tests**/UsageNetwork.real-element.test.tsx ("returns to anonymous counts for good when Share is
  turned off in Settings").

### PSS-47 use-case-survey

- What a user can do: answer a one-question survey card (a choice with an optional "Your answer" text, or a
  rating) at a moment it is asked (first measure result, a failed load, three minutes after a load), or dismiss it.
- How to reach it: card over the workspace, only for readers who share usage data on a site with analytics.
- Availability: master
- Code: ws/privacy/SurveyCard.tsx; graphty/src/workspace/Workspace.tsx:475
- Limits/options: at most once per page view; never again once answered or dismissed.
- Tests: ws/privacy/**tests**/SurveyCard.test.tsx.

### PSS-48 report-a-problem

- What a user can do: send a problem report (name, email, message) from the app; the draft survives a reload.
- How to reach it: Main menu > Help > Report a problem.
- Availability: master
- Code: ws/privacy/commands.ts:16-24; ws/privacy/ReportDialog.tsx; graphty/src/components/FeedbackModal.tsx
- Limits/options: disabled with "Turn on usage data in Settings > Privacy to send a report" unless sharing is on.
- Tests: graphty/src/components/FeedbackModal.test.tsx; ws/state/**tests**/FormDrafts.reload.real-element.test.tsx
  ("reopens Report a problem on the message the reader typed").

---

## 8. Frame (the application shell)

### PSS-49 header

- What a user can do: see the graphty mark, the Main menu button, the project's name (click to rename), Undo and
  Redo buttons whose tooltips name the step, a filter chip and a time chip.
- How to reach it: top of the workspace.
- Availability: master
- Code: ws/frame/Header.tsx:82-153
- Limits/options: none.
- Tests: ws/frame/**tests**/Workspace.test.tsx; ws/frame/**tests**/UndoRedoWordsKeys.real-element.test.tsx.

### PSS-50 main-menu

- What a user can do: reach project and app commands from one menu: Back to start; New project, Rename, Open
  project or file..., Open recent; Save, Save as..., Save local copy..., Export...; Load custom model..., Add
  shader...; Settings..., Keyboard shortcuts; Help > Documentation, Report a problem, About. Disabled rows stay
  focusable and say why. (pr:10427 lets some menus show the key in a tooltip instead of on the row.)
- How to reach it: header Main menu button.
- Availability: master
- Code: ws/frame/menus.tsx:131-173; ws/commands/registry.ts:216 (FILE_LIST)
- Limits/options: none.
- Tests: ws/frame/**tests**/Workspace.test.tsx ("lists built commands in the main menu", "has one menu", "shows a
  disabled command with its reason and keeps it focusable").

### PSS-51 rail-places

- What a user can do: switch the left panel between Graph, Data, Views, Assistant (marks "Waiting for you") and
  Notes, and open Settings from the rail's foot.
- How to reach it: the left rail.
- Availability: master
- Code: ws/frame/Rail.tsx:30-141; ws/frame/commands.ts:83-98
- Limits/options: Assistant appears only when that place is built for the site.
- Tests: ws/frame/**tests**/Workspace.test.tsx ("switches the left panel between the Graph and Data places from the
  rail", "opens Settings from the button at the rail's foot").

### PSS-52 resize-panels

- What a user can do: drag the edges to resize the left panel, the inspector and the table dock (keyboard
  operable handles with defaults).
- How to reach it: panel edges ("Resize left panel", "Resize inspector", "Resize table").
- Availability: master
- Code: ws/frame/Frame.tsx:153-165, 196-208, 232-242
- Limits/options: min and max widths (ws/state/store.ts PANEL_MIN, PANEL_MAX, DOCK_MIN, DOCK_MAX).
- Tests: ws/frame/**tests**/Workspace.test.tsx ("lets each panel's resize handle be hit on both sides").

### PSS-53 status-bar

- What a user can do: read the autosave state, "WebGPU: enabled/disabled", the site name on canary or nightly,
  and the privacy chip.
- How to reach it: bottom of the workspace.
- Availability: master
- Code: ws/frame/Frame.tsx:259-270; ws/frame/WebGpuChip.tsx; ws/frame/SiteChip.tsx
- Limits/options: the site chip is hidden on production.
- Tests: ws/frame/**tests**/WebGpuChip.real-element.test.tsx; graphty/src/**tests**/siteConfig.real-element.test.tsx.

### PSS-54 notices

- What a user can do: read short notices over the canvas, some with an action (Undo, Locate..., Run); a notice
  closes itself after a few seconds unless the pointer rests on it.
- How to reach it: automatic.
- Availability: master
- Code: ws/frame/NoticeSlot.tsx; ws/frame/undoNotice.ts
- Limits/options: one notice at a time.
- Tests: ws/frame/**tests**/NoticeAutoClose.real-element.test.tsx.

### PSS-55 undo-redo

- What a user can do: undo and redo any step, each named ("Undo changing node color"); keys from
  graphty-element's keymap.
- How to reach it: header Undo/Redo buttons; Mod+Z / Shift+Mod+Z (as the keymap lists them).
- Availability: master
- Code: ws/frame/commands.ts:57-82; ws/frame/historyWords.ts
- Limits/options: an open source card's draft must be committed or discarded first.
- Tests: ws/frame/**tests**/UndoHistory.real-element.test.tsx; ws/frame/**tests**/UndoNamesEachStep.real-element.test.tsx;
  ws/frame/**tests**/UndoRedoWordsKeys.real-element.test.tsx; acceptance routes t49a/t49b.

### PSS-56 keyboard-and-focus

- What a user can do: open "Keyboard shortcuts" (every built command's key, grouped, plus the drawing's own
  keys); move between panels with F6 / Shift+F6; Select all (Mod+A); Clear selection (Esc).
- How to reach it: ? key; Main menu > Keyboard shortcuts.
- Availability: master
- Code: ws/frame/HelpDialogs.tsx:67-126; ws/frame/commands.ts:99-155; ws/frame/focus.ts
- Limits/options: single-key shortcuts can be switched off (PSS-67).
- Tests: ws/frame/**tests**/Workspace.test.tsx ("opens the keyboard shortcuts with ?"); ws/frame/**tests**/TabAndF6Order.real-element.test.tsx;
  ws/frame/**tests**/FocusAndTabOrder.real-element.test.tsx; ws/frame/**tests**/KeysLeaveNothingOpen.real-element.test.tsx.

### PSS-57 help-docs-about

- What a user can do: open the documentation in a new tab; see "About graphty" with the build commit and release.
- How to reach it: Main menu > Help > Documentation / About.
- Availability: master
- Code: ws/frame/commands.ts:164-180; ws/frame/HelpDialogs.tsx:16-37; ws/frame/buildStamp.ts
- Limits/options: none.
- Tests: ws/frame/**tests**/Workspace.test.tsx (build stamp); Documentation: none.

### PSS-58 failure-recovery

- What a user can do: when a panel crashes, see "This panel could not be shown" in that panel while the rest
  keeps working; when the graph's code cannot load, see "The graph could not load." with Retry.
- How to reach it: automatic.
- Availability: master
- Code: ws/frame/PanelBoundary.tsx:15-16; ws/frame/ElementHost.tsx:204-212
- Limits/options: none.
- Tests: ws/frame/**tests**/PanelBoundary.test.tsx; ws/frame/**tests**/ElementLoadFails.real-element.test.tsx.

---

## 9. Settings

### PSS-59 settings-dialog

- What a user can do: open Settings with pages General, Privacy, Accessibility and input, Performance and AI
  provider; Done closes (and commits the AI provider page).
- How to reach it: Mod+,; rail Settings; start page gear; Main menu > Settings...
- Availability: master
- Code: ws/settings/SettingsDialog.tsx:43-49, 324-415; ws/settings/commands.ts:20-27
- Limits/options: also opens from the start page with the start page's look.
- Tests: ws/frame/**tests**/Workspace.test.tsx ("opens Settings from the button at the rail's foot").

### PSS-60 setting-your-name

- What a user can do: set "Your name", signed on the notes they write.
- How to reach it: Settings > General > Your name.
- Availability: master
- Code: ws/settings/SettingsDialog.tsx:58-85
- Limits/options: up to 256 characters; kept in this browser and written to the open project's author.
- Tests: ws/notes/**tests**/NotesFilter.real-element.test.tsx (uses it).

### PSS-61 setting-theme

- What a user can do: choose the app's Theme: System, Light, Dark (also the start page header toggle).
- How to reach it: Settings > General > Theme.
- Availability: master
- Code: ws/settings/SettingsDialog.tsx:105-117; graphty/src/components/ColorSchemeToggle.tsx
- Limits/options: themes the panels and menus; the graph canvas keeps its own background.
- Tests: ws/start/**tests**/StartPageFrame.real-element.test.tsx ("switches the theme in place").

### PSS-62 setting-number-format

- What a user can do: choose how numbers are written in the table, the inspector and legends: System, 1,234.5,
  1.234,5, 1 234,5.
- How to reach it: Settings > General > Number format.
- Availability: master
- Code: ws/settings/SettingsDialog.tsx:118-135; ws/settings/numberFormat.ts
- Limits/options: exports keep plain numbers.
- Tests: ws/settings/**tests**/NumberFormat.real-element.test.tsx.

### PSS-63 setting-timeline-style

- What a user can do: choose the Default timeline style a new project uses for what lies outside the time window:
  Hidden or Ghost.
- How to reach it: Settings > General > Default timeline style.
- Availability: master
- Code: ws/settings/SettingsDialog.tsx:136-157
- Limits/options: never rewrites a row a project already has.
- Tests: ws/settings/**tests**/TimelineStyle.real-element.test.tsx.

### PSS-64 setting-import-file-styles

- What a user can do: switch "Import styles from files" on or off: when a file gives its nodes and edges colors,
  sizes or shapes, draw them as style layers.
- How to reach it: Settings > General.
- Availability: flag:file-styles
- Code: ws/settings/SettingsDialog.tsx:158-169; ws/settings/preferences.ts:37 (IMPORT_FILE_STYLES)
- Limits/options: hidden without the experiment.
- Tests: graphty/src/components/**tests**/import-styles.real-element.test.tsx; ws/**tests**/file-styles-flag.real-element.test.tsx.

### PSS-65 setting-map-depth-size

- What a user can do: choose whether the map layout automatically keeps nodes the same size on screen at any
  depth and zoom.
- How to reach it: Settings > General.
- Availability: master
- Code: ws/settings/SettingsDialog.tsx:170-179
- Limits/options: none.
- Tests: ws/layout/**tests**/LocationMap.real-element.test.tsx.

### PSS-66 setting-single-key-shortcuts

- What a user can do: turn off shortcuts that are a single key with no Ctrl or Cmd, so speech input cannot set
  one off.
- How to reach it: Settings > Accessibility and input.
- Availability: master
- Code: ws/settings/SettingsDialog.tsx:246-261
- Limits/options: none.
- Tests: ws/start/**tests**/StartScreen.test.tsx (switch found and pressed).

### PSS-67 setting-gpu-acceleration

- What a user can do: choose GPU acceleration Automatic, Off or Required, and read "Now: on (vendor
  architecture)" or why it is off.
- How to reach it: Settings > Performance.
- Availability: master
- Code: ws/settings/SettingsDialog.tsx:268-317
- Limits/options: Required refuses to run without a GPU.
- Tests: ws/settings/**tests**/Performance.real-element.test.tsx.

### PSS-68 setting-ai-provider

- What a user can do: choose and save the assistant's AI provider and key (the page belongs to the assistant
  area).
- How to reach it: Settings > AI provider; the privacy chip when an AI provider is set.
- Availability: master (pr:1677 keeps AI keys with Web Crypto)
- Code: ws/settings/SettingsDialog.tsx:392-400; ws/assistant-door/AssistantPlace.tsx (AiProviderPage)
- Limits/options: see the assistant area inventory.
- Tests: ws/assistant-door/**tests**/ (assistant area).

### PSS-69 motion-commands

- What a user can do: stop or restart shader motion from a command; shader Quality and Motion live in Graph
  settings (style area).
- How to reach it: command palette / canvas menu "Motion off" / "Motion on".
- Availability: master
- Code: ws/settings/commands.ts:28-45; ws/settings/shaderPreferences.ts; ws/settings/ShaderSettings.tsx:302-330
- Limits/options: follows the system's reduced-motion request until overridden.
- Tests: ws/settings/**tests**/ShaderSettings.real-element.test.tsx ("Motion off in the canvas menu stops shader motion",
  "offers Motion on when the system asks for reduced motion").

---

## 10. Web addresses

### PSS-70 address-parameters

- What a user (mostly a tester) can do: add `?features=<ids>` (or `all`) to switch experiments on, on any site
  including production; `?demo` opens the compact component gallery; `?internal=1` / `?internal=0` marks the
  browser as internal for usage counts; `?graphty-element-logging=...` turns on logging; `ref` and `utm_*` are read
  and removed from the address bar.
- How to reach it: type them into the address.
- Availability: master
- Code: graphty/src/siteConfig.ts (loadSiteConfig, featuresFromUrl); graphty/src/App.tsx:21; graphty/src/lib/analytics.ts:43-45,
  435-447, 540-580; graphty/src/main.tsx (parseLoggingURLParams)
- Limits/options: the address never names a project, a sample or a view (see near-misses).
- Tests: graphty/src/**tests**/siteConfig.real-element.test.tsx; ws/privacy/**tests**/UsageNetwork.real-element.test.tsx
  ("leaves the address bar as it was").

Feature count: 70.

---

## Near-misses: what a user might expect here that the app does not offer

1. Shareable links. Nothing in the app builds or reads a link to a project, a sample, a dataset, a view or a
   selection. There is no hash or path routing at all (only `?features`, `?demo`, `?internal` and logging are
   read: graphty/src/lib/analytics.ts, App.tsx). A colleague cannot open what the user sees from a URL.
2. Open a graph from a link (`?url=`, `?sample=`, `?dataset=`). Not offered; the URL kind exists only inside the
   Network data form.
3. Cloud save, accounts, sync across devices, collaboration. "Save" means this browser's storage
   (browserProjects, ws/project/actions.ts:367); the only portable form is a downloaded file. No server-side
   project store, no real-time sharing, no comments.
4. Save back to the file on disk. Save never writes through the file handle it opened; files are opened
   read-only (ws/project/files.ts:244-262) and every download is a new file.
5. Project thumbnails. The start page tiles draw a picture slot (StartScreen.tsx:142-157), but no code writes
   `thumbnail` (recent.ts fromStored sets none; actions.ts:284-302 only copies an existing one), so the tiles
   always show the placeholder.
6. Project management in the list: no search, sort, duplicate, rename from the list, folders or tags; remembered
   files cap at 12.
7. Version history of saves. Only the latest browser-kept copy exists; autosave offers only the newest changed
   work even though graphty-element lists every kept entry (`listAutosaves`).
8. Turning autosave off or choosing where it keeps work: always on (App.tsx:31), no setting.
9. Undo a "Don't ask again" for web addresses: the global "allow" (OPEN_PROJECT_URLS) and per-project hosts are
   written by the prompt only; no Settings control lists or resets them (ws/project/NetworkPrompt.tsx:120-133).
   There is also no "never open web addresses" choice.
10. Export all projects / clear all data kept by graphty in this browser from Settings.
11. Language or locale setting (only number format), and keyboard shortcut remapping.
12. Offline use and install: the web manifest declares a standalone app, but there is no service worker, so it
    does not work offline.
13. A warning when closing the tab with unsaved changes (no beforeunload); the app relies on autosave instead.
14. Embed code from the app: "Put it on your own site" only links to graphty-element's docs; the app does not
    generate an embed snippet for the current project.
15. Choosing the hero graph or a default start sample; the start page always shows Les Miserables.
16. Network kinds on the start chooser: only NDEx, Neo4j, SPARQL, REST API and URL have cards; GitHub, Zenodo,
    Figshare, S3, Gremlin, Memgraph and OpenAlex are reached only through the form's Kind list after opening it.

## Near-misses: what graphty-element (or graph-io, graph-samples) can do that the app does not expose

1. Project save options beyond the dialog: `ProjectSaveOptions.paths`, `location` and `handles` (relative paths
   for referenced local files), `results` (keep results without the section), `leaveOut`, `rewriteRecipe` and
   `extensions` (graphty-element/api/session.api.md:5174-5188). Save as exposes sections, form and copy/reference
   only.
2. Autosave browsing: `listAutosaves` / `removeAutosave` return and delete every kept entry
   (session.api.md:4021, 5509); the app shows at most one.
3. Amazon Neptune (Database and Analytics) source: defined in graph-io but marked unsupported in browsers
   (graph-io/src/sources/cypher/descriptor.ts:144-161), so the Kind list omits it.
4. graph-samples datasets past the element's ceilings (road-ny, ogbn-arxiv, com-dblp) are in the catalog but
   hidden, even though the element's limits are options (DefaultableLimits) the app never lets a user raise.
5. The hosted dataset base address (`site.json` `datasets`) and the element's `DEFAULT_LIMITS` are site or code
   choices; no user-facing control.
6. Credentials store: graphty-element's `element.credentials` can remember credentials; the app keeps them in
   memory only for the visit and offers no "remember on this machine" choice for passwords (API keys keep only
   their slot).
