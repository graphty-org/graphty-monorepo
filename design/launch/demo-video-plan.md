# graphty demo video plan

## 1. Purpose, audience and format

### Purpose

This is the plan for the video that shows graphty to people who have never used it. graphty
(graphty.app) is a free, MIT-licensed tool for finding answers in connected data: it opens network
files in the browser, runs the analyses that find what matters in them, and draws the result in 2D,
3D, on a map or through time, with nothing to install and nothing uploaded. The video lives at the
top of the root README and on YouTube, and its clips are reused as GIFs in posts and on Product
Hunt.

### Audience

Two groups watch it. First-time users who just landed on graphty.app want to see what graphty is
for and what they would get out of it. People deciding whether to use graphty, mostly analysts
who look for patterns in connected records (fraud, security, supply chains), network biologists
who use Cytoscape, network analysts who use Gephi, and front-end developers who want a graph on
their own page, want to know whether it finds real answers, runs the analyses they trust, opens
their files and draws something they could show.

The video uses the correct terms (node, edge, community, layout, path, layer) and never talks down
to the viewer: no "dots" for nodes. Captions are short enough to read in a glance, and they name
the analyst's goal or the finding ("Catch a fraud ring", "The money lands in Riga"), not a menu.

### The story

The video follows one investigation instead of listing features.

- **Logline.** An analyst opens a bank's transfers in the browser, finds a fraud ring hidden among
  499 accounts, follows its money to Riga, and makes the same moves on a real Alzheimer's disease
  network to find how close an approved drug's target sits to APOE. No code, nothing to install.
- **The viewer's question.** "Could I find what is hidden in my own connected data, this fast,
  without writing code?"
- **Shape.** It opens on the result (the ring lighting up), then the title and a one-line promise.
  Chapter 1 finds the ring and ends on a question, "Where did the money go?". Chapter 2 makes the
  same moves, in the same order, on real Alzheimer's data. Chapter 3 answers chapter 1's question.
  The guided story ends at about 3:00. After it, the chapters widen into breadth a viewer can jump
  between: presenting a finding, scale, a montage of other features, files from other programs,
  and sharing.
- **graphty first, other programs last.** Opening, analysis and style layers fill the first four
  chapters. Opening files made in Gephi, Cytoscape or a spreadsheet comes near the end, after the
  viewer has seen graphty stand on its own.

### Format

- **A library of short clips, recorded by scripts.** Each clip is driven by a script that clicks
  the real app, so when the interface changes the clip is re-recorded, not re-edited by hand. The
  long video is one edit of the library; the same clips make a 45-60 second highlight video and
  standalone GIF or MP4 clips.
- **Full tour: under 6 minutes**, in chapters of 20-65 seconds. Each chapter opens on a title card,
  and the chapters become YouTube chapter markers with the card's words.
- **Each clip is 4-10 seconds**: one action, one result, then a hold of at least 2 seconds on the
  result (5 seconds on the few key moments). Montage beats are 3.5 seconds.
- **Two cases carry the story**: a synthetic bank (labeled as synthetic on screen) and a real
  Alzheimer's disease network. Two more datasets each serve one chapter (section 2).
- **3D comes after the findings.** Chapters 1 to 3 are filmed in 2D; 3D first appears in chapter 4,
  as a way to present something already found.
- **Everything shown is live at graphty.app**, so a viewer can repeat every clip. Check each one in
  the live app on recording day.
- **On-screen captions and light music; no voice.** One caption per clip, 3-7 words (never more
  than 10), one line of at most 42 characters, in a band above the picture so a video player's
  controls never cover it. Rendered text uses a real em dash, never "--".
- **AR, VR and voice footage is filmed by hand** on a phone, a headset or with a microphone.
  Everything else is scripted.

### Recording rules

- **Every action is a visible click** on a named button, menu item or field. There is no voice, so a
  change the viewer cannot see the cause of looks like a trick and cannot be repeated. A keyboard
  shortcut appears only as a key badge next to the button it stands for (for example the 3D button
  with a "5" badge).
- **Files open where the viewer can see them come from.** The hand clicks the app's real "Open a
  file" button and an Open dialog drawn over the recording lists a folder of named files; the hand
  picks one. A drag starts from a drawn file window, never from the edge of the screen.
- **One force layout settles on screen in the whole video** (chapter 1). Every later drawing is
  settled before recording starts, opens at positions saved in its file, or moves once through
  Map or a layout Transition. Never cut away from motion a caption promises; speed it up with a
  visible badge instead.
- **Typing runs at a human pace** (about 66 words a minute, with a short pause before the first
  key), and only what a person would type: a name, a short rule, a few letters. Never an id.
  Anything long is pasted, with its key badge.
- **Push-ins are rare and slow.** At most 1.5x, eased over a second each way, held at least 2.5
  seconds, at least 6 seconds of full frame between them, only on panels too small to read, never
  on the graph itself, never during typing, a running layout, a card or the outro.
- **Cards stay up long enough to read**: 1 second plus a third of a second per word plus a
  second, never under 3.5 seconds.
- **Each chapter's script builds its own starting state** (opens the dataset or a saved project,
  runs the analyses the chapter relies on). The title card covers any change of dataset.
- **Time every clip after its first scripted take.** A clip over 10 seconds is split or cut. The
  measured length goes in the running-time table (section 7).
- **Check names and results on recording day.** Captions that name a result (the path through
  BACE1, the communities matching known pathways) are checked against the real run before the
  caption is set.

Every clip below is **scripted** unless it is marked **filmed by hand** (AR, VR or voice, shot on a
device or with a microphone).

- **The assistant needs an AI provider key.** The assistant clip runs with a key entered under AI
  provider... before recording starts, on a frame that is not in the cut. Its answers vary from run
  to run, so its caption is checked against the take that is kept.

In the captions below, "[em dash]" marks a real em dash in the rendered text.

## 2. Datasets

| Dataset                                | Where it is                                                                                        | Size                                                                                                                                                                                         | Used in                    | Why                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| -------------------------------------- | -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A bank's transfers** (synthetic)     | `tools/demo-video/data/round2/fraud-network.json`, generated from a fixed seed by `make-fraud.mjs` | 623 nodes (499 accounts, 74 shared addresses, 50 shared devices), 1,752 edges; transfers June to August 2026 with an amount and a time; each account's city, country, latitude and longitude | Intro, chapters 1, 3 and 7 | Everyone knows what a fraud ring is, so each step reads without domain knowledge. It is the only dataset with both places and dates, so the map and the timeline continue the same case. A planted ring (12 accounts at one address passing $9,000-9,900) and a mule network cashing out in Riga give clean answers. No real fraud data can be shown publicly (real datasets either name private people or carry no licence), so it is labeled synthetic on screen. |
| **Alzheimer's disease network** (real) | `tools/demo-video/data/round2/alzheimer-network.json`, built by `make-alzheimer.mjs`               | 308 proteins (Open Targets' top Alzheimer's targets plus the targets of approved and phase 3 drugs), 1,160 STRING v12.5 interactions at score 0.7 or more                                    | Intro, chapters 2, 4 and 6 | Real data with findings a biologist recognizes (amyloid processing and NMDA receptor communities; donepezil's target ACHE two steps from APOE). Open Targets is CC0 and STRING is CC BY 4.0; the credit is on the chapter card, the end card and in the description.                                                                                                                                                                                                |
| **OpenFlights airline routes** (2014)  | graph-samples dataset `openflights`, from the Sample library                                       | 3,214 airports, 36,906 routes; real coordinates                                                                                                                                              | Chapter 4                  | The globe everyone recognizes, and the Sydney to Iceland route.                                                                                                                                                                                                                                                                                                                                                                                                     |
| **BioPlex 3.0**                        | The Sample library, Biology                                                                        | 10,251 human proteins, 75,346 interactions, with saved positions                                                                                                                             | Chapter 5                  | A real large network that has its shape the moment it opens, so the scale beat never shows a tangle that is still moving.                                                                                                                                                                                                                                                                                                                                           |

Prepared files the scripts need:

- `transfers.csv` (from, to, amount, time; about 40 of the bank's transfers) and `watchlist.csv`
  (account, risk, reason), written by `make-fraud.mjs` from the same seed, for the spreadsheet and
  join clips.
- `alzheimer-network.gexf`, written by graphty's own Export from the settled Alzheimer's project
  (positions included), for the Gephi file clip.
- `alzheimer-network.cys`, the Alzheimer's network colored and sized in Cytoscape, made once by hand
  there, for "Cytoscape sessions keep their styles".
- A web address of a graph file for the paste clip (check it loads on recording day).
- Two saved projects, `bank-case` (chapter 1's end state) and `alzheimer-case` (chapter 2's), which
  later chapters reopen at their saved positions.

## 3. Intro (about 18 seconds)

The video opens on the answer, not on the start page.

| Time        | Shot                                                                                                                  | On-screen text                                                                                          |
| ----------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| 0-3.5 s     | The bank network in 2D, every node pale gray. The cursor drifts toward the Style layers.                              | 499 accounts. One hides a fraud ring.                                                                   |
| 3.5-7.5 s   | The cursor clicks the eye of the "Fraud ring" layer; 13 nodes in one corner snap red.                                 | 12 accounts, one shared address                                                                         |
| 7.5-10.5 s  | The Alzheimer's network: communities colored, the approved-drug targets marked, the path from ACHE to APOE in orange. | Same moves on Alzheimer's disease                                                                       |
| 10.5-17.7 s | Title card over a still of the lit ring.                                                                              | **graphty** / Find what's hidden in connected data. / Ahead: a fraud case, Alzheimer's, your own files. |

Both pictures are the end states of chapters 1 and 2, built by the same steps the viewer then sees.
If graphty launches as a beta, the title reads "**graphty** (beta)".

## 4. Chapters

Each chapter starts with a title card held for its reading time. Planned lengths are in brackets;
the measured lengths replace them after the first take. "Push-in" names the one panel a clip may
zoom on.

### Chapter 1: Catch a fraud ring (about 64 s)

Title card: **Catch a fraud ring** / Sample bank data [em dash] synthetic. Dataset: the bank,
opened on camera.

1. **Open a file** (8 s): Caption: "Open three months of bank transfers". The hand clicks "Open a
   file"; the drawn dialog shows the folder "Bank case"; fraud-network.json is picked; the network
   draws.
2. **The one settle** (8 s): Caption: "Accounts cluster by who pays whom". Mode > 2D (key badge 5);
   the force layout pulls the accounts into tight circles and comes to rest on screen.
3. **Communities** (8 s): Caption: "Color accounts by community". Analyze > Find groups > Louvain >
   Run; each circle takes its own color and the legend lists them. Push-in: the Analyze pop-over.
4. **Search by rule** (8 s): Caption: "Find payments just under $10,000". `=amount >= 9000` is
   typed in the find box; 53 transfers highlight, nearly all in one small community. Push-in: the
   find box. (Fallback if a rule on an edge column does not select: Table > Edges, sorted by
   amount.)
5. **Walk the neighbors** (8 s): Caption: "One address, twelve accounts". One highlighted account is
   clicked; the inspector's neighbor list leads to "Chicago address R", with 12 connections, all
   accounts.
6. **Mark the ring** (9 s): Caption: "Mark the ring as one layer". Right-click the address >
   Neighborhood (13 nodes), New layer from selection, renamed "Fraud ring", Node color red: all 13
   change in one edit. Push-in: the inspector.
7. **Fade the rest** (9 s): Caption: "The ring. Where did the money go?". The Louvain folder's eye
   is switched off and the Everything layer's opacity dragged down; the red ring and its edges out
   are the only color left. Held 5 s.

### Chapter 2: Inside Alzheimer's disease (about 55 s)

Title card: **Inside Alzheimer's disease** / Real data: Open Targets, STRING. Dataset: the
Alzheimer's network, opened and settled in 2D before recording, labeled by gene symbol. The moves
repeat chapter 1's order.

1. **Communities** (8 s): Caption: "Color proteins by community" (or "Communities match known
   pathways" if the app's Louvain separates the amyloid and NMDA receptor groups). Quick actions
   (key badge Ctrl+K), "louv", Enter. Push-in: Quick actions.
2. **Outline each community** (7 s): Caption: "Outline each community". Style > Shaders > Hull,
   Group by Louvain.
3. **Select by a value** (8 s): Caption: "Select all 16 approved-drug targets". "Approved" is typed
   in the find box; "Select where drugStage is Approved (16)" is clicked.
4. **Style them all at once** (9 s): Caption: "One edit restyles all 16". New layer from selection,
   one bright color, Node size up once; all 16 change together.
5. **Ask the assistant** (8 s): Caption: "Or ask [em dash] with your own AI key". The Assistant
   (key badge Ctrl+I), "size by connections"; the hubs TP53, EGFR and APP grow.
6. **Shortest path** (9 s): Caption: "Donepezil's target to APOE: two steps". Path between (key
   badge P), "ACHE", "APOE", Find path: ACHE, BACE1, APOE light up, labeled. Held 5 s.

### Chapter 3: Follow the money (about 53 s)

Title card: **Follow the money**. Dataset: the `bank-case` project.

1. **Set the location** (9 s): Caption: "Set each account's location". Data panel > Add to node
   attributes > Latitude, then Longitude; Layout > Map becomes available. Push-in: the Data panel.
2. **Map layout** (9 s): Caption: "The money lands in Riga". Layout > Map, flat, Transition Arc
   move: the accounts fly to nine cities and the mule edges converge on Riga.
3. **Ask in plain words** (8 s): Caption: "Who passes the money on?". "brokers" typed in Analyze's
   filter; Betweenness rises to the top; Run: five mules and the collector grow.
4. **Who comes first** (7 s): Caption: "Five mules and a collector in Riga". Table (key badge
   Shift+T), sorted by Betweenness.
5. **A timeline** (7 s): Caption: "Open the transfers on a timeline". The Graph overview's "Time:
   time" > Set in Data; Timeline (key badge T) shows June to August with a spike in mid-August.
6. **Press play** (9 s): Caption: "Mid-August: victims to mules to Riga". With node size by
   Betweenness rerunning automatically, play shows payments fanning into the mules and on to Riga.
   Held 5 s.

### Chapter 4: Show what you found (about 38 s)

Title card: **Show what you found**.

1. **Fly to a community in 3D** (9 s): Caption: "In 3D, fly to one community". The
   `alzheimer-case` project, settled in 3D before recording; the amyloid community's layer >
   Select what it paints; Frame selection (key badge F); Auto-rotate (key badge 9).
2. **Fewest stops** (9 s): Caption: "Fewest flights: Sydney to Iceland". OpenFlights on the globe,
   routes faded; Path between: "Sydney" and "Keflavik" typed and picked; Find path. Push-in: the
   path form.
3. **Make the route bold** (8 s): Caption: "Make the route bold". The Shortest path layer's Edge
   width raised from 24 to about 90 and its stops labeled. Held 5 s.
4. **On your desk, or around you** (8 s): Caption: "Put it on your desk, or step inside". AR on
   a phone, then VR in a headset. _Filmed by hand._

### Chapter 5: Go big (about 24 s)

Title card: **Go big**. Dataset: BioPlex 3.0.

1. **Open a large sample** (7 s): Caption: "10,251 human proteins, drawn at once". Samples >
   Biology > BioPlex 3.0; it draws at the positions saved in the file.
2. **Fade the long edges** (7 s): Caption: "Fade long edges: complexes appear". Style > Edge >
   Line: Fade end.
3. **Blend into a glow** (6 s): Caption: "Blend edges: dense cores glow". Line > Blending: On.

A 50,000-account version of the bank can replace BioPlex once its layout has been seen to come to
rest as readable clusters; until then the chapter makes no claim about layout speed.

### And more (about 42 s)

Title card: **And more**. Eleven beats of 3.5 seconds, no push-ins:

| Beat                                       | Caption                             |
| ------------------------------------------ | ----------------------------------- |
| Layout > Rings by group, with a Transition | 26 layouts, one click each          |
| ForceAtlas2's finished drawing             | ForceAtlas2, as in Gephi            |
| A node dragged to a corner stays there     | Drag a node to pin it               |
| Card labels; edge width from `amount`      | Labels and edge widths from columns |
| Why this look in the inspector             | Every style, explained              |
| Two layers Shift+clicked and edited as one | Edit many layers at once            |
| Right-click > Simulate removing            | Simulate removing a node            |
| Comets on the ACHE to APOE path            | Animate a path for a talk           |
| Shape > Model > Person                     | 3D models as nodes                  |
| Map styles under the flights globe         | Satellite and terrain maps          |
| Hold Talk and point (_filmed by hand_)     | Or say it, and point                |

### Chapter 6: Bring your own files (about 40 s)

Title card: **Bring your own files** / Gephi, Cytoscape, GraphML, CSV.

1. **Drag in a Gephi file** (7 s): Caption: "Drag in a Gephi file". alzheimer-network.gexf dragged
   from a drawn file window.
2. **Opens looking the way it did** (7 s): Caption: "Cytoscape sessions keep their styles".
   alzheimer-network.cys opens with Cytoscape's colors and sizes, shown as ordinary layers.
3. **A spreadsheet** (8 s): Caption: "A spreadsheet: pick who pays whom". transfers.csv; From and
   To picked; Load; it draws.
4. **Combine your data** (8 s): Caption: "Join a watch list by account". watchlist.csv joined on
   `account`; a node's `risk` shows in the inspector.
5. **Paste a link** (4 s): Caption: "Or paste a link".

### Chapter 7: Share what you found (about 31 s)

Title card: **Share what you found**. Dataset: the `bank-case` project.

1. **A picture** (6 s): Caption: "Copy a picture for your slides". Export > Image, Copy.
2. **Back to Gephi or Cytoscape** (7 s): Caption: "Export to Gephi, Cytoscape or CSV". Export >
   Data, GEXF, the analysis results among the columns.
3. **Send the whole project** (8 s): Caption: "Send the whole case to a colleague". Save local
   copy; it opens in a second window exactly as styled.
4. **It keeps your work** (6 s): Caption: "Close the tab. Your work stays." No push-in.

## 5. Outro (16 seconds)

| Time    | Shot                                                                                                                                                       | On-screen text                                                                                                                                                                    |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0-10 s  | Four result stills, 2.5 s each, joined by crossfades, with no zoom: the lit ring, the ACHE to APOE path, the money landing in Riga, the bold Sydney route. | Your data. Your questions. Your browser.                                                                                                                                          |
| 10-16 s | End card, held still; the music resolves.                                                                                                                  | **graphty.app** (large) / Free and open source [em dash] nothing to install / Developers: @graphty/graphty-element on npm / Alzheimer's data: Open Targets Platform; STRING v12.5 |

The YouTube description starts with the call to action, "Open your own network at graphty.app",
and carries the other links: the docs (graphty.app/docs/graphty-element), the code
(github.com/graphty-org/graphty-monorepo, MIT), `npm install @graphty/graphty-element`,
`@graphty/cytoscape-extensions` for Cytoscape.js, the Storybook examples
(graphty.app/storybook/graphty-element/), the standalone npm libraries (algorithms, layout,
graph-io, graph-samples) and the data credits.

## 6. Highlight edit (about 50 seconds)

For the top of the README and Product Hunt: the tour's opening and the fraud case compressed, then
one beat each for biology, presenting and scale. No push-ins.

| Order | Clip                                                                     | Seconds |
| ----- | ------------------------------------------------------------------------ | ------- |
| 1     | Intro, the gray bank                                                     | 3       |
| 2     | Intro, the ring lights up                                                | 4       |
| 3     | Title card, short form                                                   | 4       |
| 4     | Chapter 1, Communities                                                   | 4.5     |
| 5     | Chapter 1, Search by rule                                                | 4.5     |
| 6     | Chapter 1, Fade the rest                                                 | 4       |
| 7     | Chapter 3, Map layout (the money lands in Riga)                          | 5       |
| 8     | Chapter 3, Press play                                                    | 4.5     |
| 9     | Chapter 2, Style them all at once                                        | 4       |
| 10    | Chapter 2, Shortest path                                                 | 4       |
| 11    | Chapter 4, Make the route bold                                           | 4       |
| 12    | Chapter 5, Blend into a glow                                             | 3.5     |
| 13    | End card: "graphty.app / Free and open source [em dash] in your browser" | 5       |

The alternative to try is a before-and-after cut: the gray bank then the lit ring, the BioPlex
tangle then its glowing cores, the pale routes then the bold Sydney route.

## 7. Running time

Planned lengths include each chapter's card. The measured column is filled in after the first
scripted take; any clip over 10 seconds is split or cut.

| Part                          | Clips               | Planned seconds                       | Measured seconds |
| ----------------------------- | ------------------- | ------------------------------------- | ---------------- |
| Intro                         | 3 shots and a card  | 18                                    |                  |
| 1. Catch a fraud ring         | 7                   | 64                                    |                  |
| 2. Inside Alzheimer's disease | 6                   | 55                                    |                  |
| 3. Follow the money           | 6                   | 53                                    |                  |
| 4. Show what you found        | 4                   | 38                                    |                  |
| 5. Go big                     | 3                   | 24                                    |                  |
| And more                      | 11 beats            | 42                                    |                  |
| 6. Bring your own files       | 5                   | 40                                    |                  |
| 7. Share what you found       | 4                   | 31                                    |                  |
| Outro                         | stills and end card | 16                                    |                  |
| **Total**                     |                     | **381 (about 5:55 after crossfades)** |                  |

If the measured tour runs past 6:00, cut these first, in order: two montage beats (ForceAtlas2,
labels and edge widths), "Paste a link", "Outline each community" (into the montage), "A picture".
Each chapter stays at 20 seconds or more.

Not every feature fits in the tour. These exist as **standalone clips only** (GIFs for docs, help
pages and posts about that task), because each one serves a narrower job than "first look", or
repeats a point a tour clip already makes. Each follows the same recording rules as the tour.

Data in:

- **Public biology networks** -- "Open a public biology network from NDEx." Open network data > Public biology networks opens the WikiPathways sample. Made for the Cytoscape audience; record fallback takes, it depends on an outside server.
- **Any JSON API** -- "Turn any JSON API into a graph." Open network data > JSON results as nodes and edges loads webpack's dependencies from deps.dev. Fallback takes.
- **Live from a server** -- "Read a network straight from a public server." The SPARQL card streams in the TP53 protein network from UniProt. Fallback takes.
- **Grow a graph from a server** -- "Double-click to fetch a node's neighbors." In the Neo4j Movies sample, double-clicking an actor fans out their films.
- **Two files at once** -- "Drop a node file and an edge file together." people.csv and links.csv dragged in together become one graph.
- **Paste rows** -- "Paste rows from a spreadsheet." Rows copied from a sheet arrive on the Data page with Ctrl+V.
- **Messy files** -- "Semicolons? Pick the separator." A semicolon file's jumbled column snaps into columns when Separator is set (also shows Format, Error limit and the time Unit).
- **Missing nodes** -- "3 links name people who are not in your list: add them or leave them out." The Unmatched ends choice on the Data page.
- **Weight and direction** -- "Say what a weight means, and which way links run." On the Data page, Each row is an edge, `shared_chapters` becomes the Weight, and Direction set to one way puts arrows on the edges.
- **Fix data problems** -- "Spot bad values and fix them in one click." A column header's warning, "Read as decimals", and the count of values fixed; Undo puts them back.
- **Join by code** -- "Match on a code, not a name." A table keyed by airport code dropped on OpenFlights opens the Join screen; Match on this is picked on the code column, the "matched" and "not in graph" chips count the rows; Join; the new column is ready to color by.
- **More ways to combine** -- "Add rows, replace, or open it on its own." The Join button's choices: Add as rows, Replace data, Open as a separate graph.
- **Positions kept** -- "Opens where you left it in Gephi, Cytoscape or Graphviz." A file with saved positions (and Graphviz pins or Cytoscape locked nodes) opens in the same arrangement, the fixed nodes staying put when Force runs.
- **Pie charts and pictures from your file** -- "Pie charts, pictures and label icons come across too." A Cytoscape session with pie-chart nodes and a yEd file with icons in its labels open as drawn there.
- **Groups from your file** -- "Groups saved in your file become boxes in 3D." A GraphML or Cytoscape file with groups opens with each group drawn as a box behind its members.
- **Replace with a newer file** -- "Swap in a newer file and see exactly what changed." The receipt reads "+2 nodes, +14 edges", with Undo.
- **Undo and Redo** -- folded into the two clips above.
- **Sources list** -- "Every source, what it added, and Load more." The Sources and Calculated tabs.
- **Place names, no coordinates** -- "A Country column is enough to place nodes on the map." A small CSV with only country names lands on the right countries.

Finding things:

- **At a glance** -- "77 characters, 254 links, all connected; most have only a few links." Clicking empty canvas shows the Graph inspector's counts and its histogram of links per node.
- **Top 10 and spread** -- "Every result shows its top 10 and how scores spread." In the Graph tree, the Betweenness folder's menu > Run settings opens the run on its Values tab: a histogram and a Top 10 with Valjean first.
- **Suggest missing links** -- "Who should know each other? Suggest the missing links." Analyze > Link prediction on Les Miserables; the suggested pairs are listed and drawn (check how the result shows on recording day).
- **The backbone** -- "The backbone of the network." Analyze > Minimum spanning tree on OpenFlights, then only the tree's edges kept shown.
- **How much can flow** -- "How much can flow from A to B, and where it breaks." Most flow and Weakest cut between two airports.
- **More measures** -- Core number, Clustering coefficient, Steps away, Guided route, Bipartite matching, Edge betweenness and the distance measures (eccentricity, diameter, radius, average path length): one 4-second clip each, for the analysis docs.
- **Weak points** -- "The characters and links the network falls apart without." Articulation points and bridges on Les Miserables; the cut points and bridge edges light up (check the names in Analyze on recording day).
- **Run a whole set** -- "Run every ranking at once, with a time estimate for each." Run all under Rank nodes and edges, the runs queuing and finishing; one analysis's Settings shown.
- **Weights as distance** -- "Tell analyses whether a bigger weight means closer or farther." Rerunning Shortest path with weight as distance changes the route; its other options (routes that follow time order, and showing tied routes) as one-second beats.
- **What a group is about** -- "What does this group have in common?" A group's Over-represented list in the inspector.
- **Search and neighborhood** -- "Find anyone by name and light up their circle." The search box, "Javert", Enter: the camera frames him; selecting his neighborhood shows "Javert and N connections".
- **Summarize a selection** -- "Select a cluster and see it summed up." The selection summary card.
- **Pick by rules** -- "Top 10 by importance, and everyone one step from them." The selection rules editor with two steps.
- **Combine scores** -- "Blend two results into your own score." The Custom score dialog.
- **Filter** -- "Filter to what you care about: just Japan's airports." A filter "country is Japan" on OpenFlights keeps only Japanese airports and their routes.
- **Right-click menu** -- folded into "What holds it together" (Simulate removing is chosen from it); Select endpoints shown as a one-second detail.
- **Keyboard flying** -- "Fly the camera from the keyboard." W/S, arrows, the Front, Side and Top views (1, 3, 7) and Camera > Isometric as a one-second beat. Then "Lock the camera on a node while the layout settles": Valjean selected, Camera > Follow selection on, and the camera tracks him as Force settles.

Arranging:

- **More layouts** -- Spectral, Tree, Two columns, No crossings, Grid, Spiral, Columns by group, Random, Keep positions, and the other force engines (D3 Force, Spring, Kamada-Kawai, ARF, Spring Electrical): one 4-second clip each, for the layout docs.
- **Recommended for this graph** -- "graphty suggests a layout and says why others cannot run." The Recommended badge and a greyed row with its reason.
- **Same drawing every time** -- "The same file draws the same way; Reshuffle tries another." Reshuffle twice.
- **Lay out just what is shown** -- "Filter, then spread out what is left." Shown nodes only.
- **Smooth changes** -- folded into "One list of layouts" (the 2-second glide is the Transition setting).

Styling:

- **Color by a result** -- "Color by any result: here, who bridges the groups." Color switched from the Louvain groups to Betweenness on a gradient; one palette change to "Eight distinct colors" shown on the groups.
- **Tooltips and edge labels** -- "Show details on hover, and label the links." + Tooltip set to a column, the cursor hovers a node and the tooltip shows; an edge Label shows `shared_chapters`.
- **Node shapes** -- "Shapes by category: spheres, boxes, stars." Shape varied by a category.
- **Glow, halo, outline** -- "Make the selected node glow." Glow and halo on the Selected layer.
- **Skewed numbers** -- "One giant hub? Clamp it so the rest still reads." Clamp outliers.
- **Arrowheads** -- folded into "Fewest stops".
- **Hide what you do not need** -- "Hide weak links and the backbone appears." A layer's Visibility.
- **Fewer overlapping labels** -- "Keep labels readable." Graph settings: Hide overlapping labels, then Move labels off nodes and edges.
- **Group outlines, another look** -- the Soap bubble shader with Group by Louvain, as an alternative to Hull.
- **The shader gallery** -- "About 30 animated looks, from glass to neon." Liquid metal on the top three brokers, Comets on all edges, glass and neon tiles; a presenting clip, never in the highlight.
- **Make changes stand out** -- "New and changed links flash as time moves." The Edge change and Uncertainty aura shaders on Marvel films.
- **Moving edges** -- "Make the links flow." In 3D with straight, solid edges, Dash motion runs dashes along them (edges animate only when straight and solid in 3D).
- **Write your own shader** -- "Edit a shader and see it change live." For the developer audience.
- **Background and lighting** -- "Set the stage." Graph settings: Background color, Upload image (a slide template behind the graph), Lighting: Studio, and a background shader.
- **Same size at any depth** -- "Nodes stay readable however deep you zoom."
- **Readable without color, usable without a mouse** -- the Patterns shader on the Louvain groups (groups told apart by pattern as well as color), then Shift+Arrow walks from Valjean to his neighbors, then ? opens the Keyboard shortcuts sheet, and Settings shows the Single-key shortcuts switch.

Saving and the app:

- **Recent projects** -- "Your recent projects, with pictures." The start page's tiles and Open recent.
- **Save and name it** -- "Name your project and save it." Save opens Save as... the first time; a name is typed and "Saved" shows.
- **Fly-through setup** -- "Save views, then record a tour of them." Two views saved with Camera > Save view, then Export > Video with Camera set to Tour.
- **A written report** -- "Write up what you found as a report." A one-line finding typed under Export > Report; the report opens as a text file beside the graph.
- **Save a PNG** -- Export > Image > Save (key badge: Shift+I).
- **Reuse a recipe** -- "Style this month's data exactly like last month's." Export a recipe, open new data, apply it. Also covers exporting styles alone.
- **Save only what you share** -- "Save everything, or just the style." Save as's Preset field goes Everything, Share without notes, Style only; the Style only file dropped on another graph opens the Add question and restyles it.
- **Embed what came from the web** -- "Keep models and pictures inside the project, so it opens offline." On save, Save files from the web lists each model and picture loaded from an address, with Embed model or Embed picture.
- **Your own models** -- "Use your own 3D model file." A GLB file dropped into the Models pop-over's In this project section becomes a node shape.
- **Ask about a selection** -- "Ask about just these nodes." A group is selected and the Assistant's Ask about switch moves to Selection; its starters ("What stands out in this graph?") answered on the whole graph.
- **Notes** -- "Leave a note on a node." N on a selected node; the note appears in Notes.
- **Settings and dark mode** -- "Light or dark." Theme switched in Settings.
- **Motion off** -- "One switch stops all animation." The Comets streaks freeze.
- **Timeline by keyboard** -- folded into "Jump to someone's dates".
- **Start page chips and fact bar** -- "Who matters? Which groups form?" The start page's Key players and Communities chips on its sample graph; the fact bar is too small to read at video size.

Moved out of the tour, kept as standalone clips:

- **Generate a graph** -- "No data? Build one from a model." Barabasi-Albert raised from 150 to 2,000 nodes, Generate, and a hub-and-spoke network blooms.
- **Any common file type** -- "Same network, any common file type." GraphML, Cytoscape and Graphviz files opened in turn through the Open dialog, each with a format badge.
- **Flat map** -- "Prefer it flat? One click unrolls the globe." Mode > 2D on the flights globe.
- **A ring per group** and **Steps from one node** -- Layout > Rings by group and Rings around a node.
- **Fifty thousand nodes** -- the LFR generator at 50,000 nodes, once its layout can be shown coming to rest as readable clusters.
- **Jump to someone's dates** -- a node found by name, then Jump time to the selection.
- **A fly-through video** -- the finished Export > Video tour.
- **Sample library** -- "No data of your own? Open a sample." (chapter 5 opens BioPlex from it).

## 8. Ordering rationale

- **The first frame is an answer.** Showing the most important result first, then the title (a
  cold open), is the standard advice for software demos. The ring lights at second 4; the title
  card then says what graphty is for and what the viewer will see. Long videos lose about a sixth
  of their viewers in the opening seconds, so the hook has to land within ten.
- **The analyst is the hero and graphty is the guide.** Captions name the analyst's goal or
  finding, not menu names, and the title line is an insight ("what's hidden in connected data"),
  not a product claim.
- **One case, joined by "because".** Each clip in chapters 1 and 3 exists because the one before
  it raised its question: payments just under $10,000, then whose account, then the shared
  address, then the ring, then where the money went, who passed it on, and when.
- **An open question across the second case.** Chapter 1 ends on "Where did the money go?" and
  chapter 3 answers it, so the viewer stays through the biology chapter.
- **The same moves on a second field.** Chapter 2 repeats chapter 1's order (communities, select
  by a value, one layer for the selection, a path) on real Alzheimer's data. Repeating the same
  structure is what makes a viewer remember it, it shows graphty is a general tool rather than a
  fraud product, and the real data balances the synthetic bank.
- **Guided first, then open.** The first three chapters are one story; after about 3:00 the
  chapters are breadth a viewer can jump between with the YouTube chapter markers.
- **Slow down at the insight.** The key moments (the lit ring, the path to APOE, the August burst,
  the bold route) hold for 5 seconds, and their captions say what to watch for before it appears.
- **Animation only where it carries information.** Motion reads for a few hundred nodes, not tens
  of thousands, so the one on-screen force layout is on 623 nodes, and the large graph opens with
  its shape already there.
- **3D after the findings.** Many network scientists dismiss 3D as decoration unless it shows
  something, so it first appears in chapter 4, as a way to present a result.
- **Breadth at the back.** Features that serve no story beat go to the "And more" montage; files
  from other programs come in chapter 6, once graphty has shown it stands on its own; sharing
  closes the case and leads into the call to action.
- **Under 6 minutes.** Viewers' attention holds far better in videos under 6 minutes.

## 9. Left out, and why

- **Graphviz layouts** (Layered, Stress and others) -- they need an optional package the graphty app
  does not include, so at graphty.app the rows are expected to show as unavailable. Check the live
  app; if they run, add a standalone clip ("A dependency graph in neat Graphviz ranks").
- **Privacy settings and Report a problem** -- covered by the intro caption "Nothing uploaded"; not
  a clip.
- **Recent exports** -- a one-second convenience in the Export dialog; too small to film.
- **Vector figures (SVG and PDF), the minimap, linked cameras, the element's own VR and AR buttons,
  and switching experiments on for embedded graphs** -- these exist only in graphty-element's
  developer API, not in the app; they belong in the developer docs.
- **The reserved "data-management" and "location-map" experiment names** -- they switch nothing
  on; the map itself is in chapter 3.
- **Remembered panel sizes** -- a convenience across visits with nothing to see in a clip.
- **The npm libraries, cytoscape-extensions, Storybook and the docs site** -- named in the YouTube
  description and the README, not filmed. A separate short video for Cytoscape.js users (one
  `cy.use()` line, then PageRank and ForceAtlas2) is worth making later.
- **babylonjs-map and babylonjs-models** -- add-ons for Babylon.js developers with no graph in them;
  one is a placeholder on npm. Not for a newcomer video.
