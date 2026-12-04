# graphty launch plan

This is an exploration of how graphty could go from zero outside users to a public launch and steady
growth, written for one person doing the work part time. It is a set of stages and options, not a
schedule. Building work is sized so it can be filed as issues and handed off.

Every step names the place, the action and the reason. The directory of communities it refers to,
with sizes, links and self-promotion rules, is in `design/launch/communities.md`.

The single most important idea: **the first users come from you, by hand, one at a time.** Launch
sites (Hacker News, Product Hunt, Reddit) give a spike that is mostly gone in 48 hours. They work
only after the product has been tested by real people and the first screen is ready for a stranger.

On timing: a public launch makes sense only once the early channels produce returning users (see
"Metrics, and what number means move on" below), not on a fixed date.

---

## 1. What graphty is, and who it is for first

### What a stranger should understand in one sentence

graphty opens the network files people already have (13 formats, including Gephi's GEXF, GraphML and
Cytoscape sessions), lays them out in 2D or 3D, runs about 60 real network algorithms on them, and
does all of it in the browser with no install, no account, and no data leaving the machine. It is
free and MIT licensed, and the same engine is an npm web component (`<graphty-element>`) that
developers can put on their own pages.

What makes it different from the tools people use today:

- **Gephi, Cytoscape and yEd** are desktop installs (Gephi also needs Java). graphty is a URL.
- **Gephi Lite**, the closest browser competitor, is 2D only and capped at about 10,000 nodes and
  20,000 edges "at the moment". It already has share links. graphty has 3D, about 60 algorithms and
  WebGPU layout where the browser supports it.
  (https://gephi.wordpress.com/2025/10/08/gephi-lite-v1/)
- **Kumu, Graph Commons, Graphistry and Neo4j Bloom** need accounts or servers, and most charge money.
  **Cosmograph** is free only for non-commercial use (CC BY-NC 4.0).
  (https://cosmograph.app/licensing/)
- **None** of the desktop tools let you put the viewer on your own website.

### The beachhead: three personas, in this order

Pick these three and ignore the rest until after the public launch. They are the people the product
already serves well, and each has a community with a sanctioned way in.

1. **Network analysts and teachers who use Gephi today** (social network analysis researchers,
   digital humanities scholars, network-science students and instructors). Why first:
    - The core loop is ready: classic sample datasets, centrality and community styling, 2D and 3D
      views, image export.
    - Their pain is documented: Gephi's Java install, crashes that lose work, slow layouts past a few
      hundred nodes, and a long gap between releases (https://news.ycombinator.com/item?id=30915870).
    - 2025 university syllabi still assign Gephi, and one notes its steep learning curve
      (https://kateto.net/teach/SCI%20373%20Network%20Analysis%20Syllabus%20-%20Ognyanova%20-%202025.pdf).
      One instructor who adopts graphty brings a class every semester.
    - The audience is not being listened to. Gephi Lite's own team gave a FOSDEM 2026 talk titled
      "Gephi Lite: We Built a Data Visualization Tool, But We Couldn't Design It"
      (https://fosdem.org/schedule/event/UKTJ3V-gephi-lite-redesign), and its v1.0 post says, in
      effect, that nobody knew who used Gephi Lite or why
      (https://gephi.wordpress.com/2025/10/08/gephi-lite-v1/).
2. **Network biologists who use Cytoscape** (genomics and bioinformatics researchers). Why second:
    - graphty opens Cytoscape sessions, CX/CX2, XGMML and OBO files and loads NDEx networks. No other
      web tool on the market does all of that.
    - "Your data never leaves your machine" matters to people with unpublished or patient data.
    - This audience is large and citation-driven: about 300,000 Cytoscape downloads a year
      (https://www.frontiersin.org/journals/bioinformatics/articles/10.3389/fbinf.2023.1125949/full).
    - The catch: their main subreddit removes self-promoted software, so the way in is Biostars,
      tutorial authors and, later, a paper. That makes them slower to reach than the Gephi users.
3. **Front-end developers who embed graphs** (graphty-element users, Cytoscape.js users through
   cytoscape-extensions). Why third:
    - The npm package, docs and Storybook are mature.
    - Developer forums (Babylon.js, Lit, WebGPU) welcome demos and give fast, technical bug reports.
      They are the quickest source of first feedback.
    - The market is large and graphty-element is tiny: 978 npm downloads a week against 822,000 for
      3d-force-graph and 716,000 for sigma (npm API, week of 2026-11-09).

**Not yet:** fraud, cybersecurity, supply-chain and OSINT analysts need time filtering, large-graph
investigation workflows and more import formats (BloodHound, STIX). Knowledge-graph engineers need the
newer SPARQL and Neo4j source dialogs to settle. Data journalists overlap with OSINT and come later
too. Talk to them, and add them after launch. Feature VR/AR, node models, timeline, join and large
graphs: every project now on canary or in development will be live before the launch and the demo video.
Mention WebGPU only as "GPU-accelerated layout where your browser supports it", never as the headline.

### How to pitch

- Lead with **analysis and file formats**, not 3D. Many network scientists see 3D network drawings as
  eye candy. Offer 3D as a way to explore and present, not as the reason to switch.
- Lead with **"no install, no account, nothing uploaded"**. The Excalidraw thread that reached 738
  points on Hacker News credited exactly this: "No onboarding. No signup... You're just in the
  product." (https://news.ycombinator.com/item?id=29109995)
- Lead with **a graph worth looking at**, not a feature list. On Hacker News, bare graph-tool posts
  got 1 to 16 points (Cosmograph 1, Gephi Lite v1.0 16), while posts built around a dataset got 180 to
  1,539 (see "Stage 2 content" below).
- **Call it a beta.** Put "beta" on the start screen, in the README, on every listing and in the Show
  HN title. It tells strangers to expect bugs and invites them to report them. Decide this before the first
  outside call and use the same word everywhere.

### Decisions only you can make

Make these before the first outside call. Each one changes what goes into the README and every post.

1. **How to say graphty was built with AI help.** Anyone who opens the repository sees heavy AI
   involvement: the CLAUDE.md files, agent-authored pull requests and hundreds of automated issues.
   Show HN's page now says "Don't post quickly-generated one-offs; anybody can do that now"
   (https://news.ycombinator.com/showhn.html), and the subreddits most likely to care ban AI-assisted
   projects outright (see "Risks"). The safest course is to say it first: write one honest sentence,
   by hand, about how graphty was built (what you designed and decided, what the AI wrote, how it is
   tested), and put it in the README and in the Show HN first comment. A commenter who finds it before
   you say it takes over the thread.
2. **Whether to call it "beta"** (recommended: yes, see above).
3. **Whether to pay for conference travel.** Sunbelt 2027 is in Montreal, ISMB/ECCB 2027 in
   Copenhagen and GIJC27 in Rotterdam. Each costs registration (listed on each conference's page) plus
   flights and a hotel. A poster or talk is only worth submitting if you will go. GIJC27 is aimed at
   journalists and OSINT analysts, who are not a first persona: skip it unless you commit to Rotterdam
   in October 2027.

---

## 2. Fix these before any outsider sees graphty

These are small, ordered by how badly their absence would hurt the first users. All are additive and
none needs a design debate. The first two ("let anyone report a problem" and "shareable links") are
the blockers: do not send a single invitation without them.

1. **Let anyone report a problem.** Today Help > "Report a problem" is disabled unless the user has
   turned on usage data (`graphty/src/workspace/privacy/commands.ts`), and the Sentry call fails when
   Sentry is not running. So most first users cannot report anything, and many of them (biologists,
   teachers, journalists) have no GitHub account. Fix:
    - Always allow the report. The in-app form sends only the typed message, plus browser, WebGPU
      status and graph size, to a small serverless endpoint that holds a GitHub token and files a
      GitHub issue labeled `from-app`. No GitHub account is needed. Rate-limit the endpoint.
    - After sending, show the reporter a link to the issue it created.
    - Add an optional email field, "tell me when it's fixed". Without it you cannot thank or update an
      anonymous reporter. Never publish the email in the issue.
    - Also add a "Report on GitHub" link that opens a pre-filled new issue, and issue templates for
      "bug" and "UI quirk".
2. **Shareable links.** Add `graphty.app/?url=<public file>` and `?sample=<name>`. Every invitation,
   post and demo in this plan depends on a link that opens a specific graph. Gephi Lite already has
   `?file=` but only for .gexf, .graphml and .json, by file extension
   (https://docs.gephi.org/lite/user-manual/share-graph-as-url/). graphty can accept all 13 formats and
   detect the format itself. Document that the file host must allow cross-origin requests (GitHub raw
   files and public gists do). Because `?url=` makes graphty fetch whatever file someone links to:
    - show the host before loading ("This link opens a file from raw.githubusercontent.com");
    - cap the download size;
    - treat every label and attribute in the file as untrusted text, never as HTML.
3. **Cookieless page analytics, and a way to count returning visitors.** Without them you cannot
   tell which channel worked, or whether anyone came back. Use Umami Cloud's free plan: cookieless, no
   consent banner, 100,000 events a month, custom events (https://umami.is/pricing). Track only:
   `first_visit`, `sample_loaded`, `own_file_opened` (format name only, never contents),
   `layout_changed`, `algorithm_run`, `export_done`. Keep it to a few events per visit so a launch
   spike stays under 100,000.
   Umami's cookieless visitor count cannot tell you that a person came back on another day (third-party
   descriptions say its visitor hash uses a salt that rotates), and graphty has no accounts. So count
   returning visits without tracking anyone: graphty stores a first-seen date in the browser's local
   storage and sends a `return_visit` event carrying only a days-since-first-visit bucket (1, 2-7,
   8-30, 30+). No ID leaves the machine. Say so on the privacy page.
4. **Make the page describe itself without JavaScript.** Crawlers, link previews and AI search see
   only "graphty / Could not load graphty". Set the `<title>` to "graphty -- free network analysis in
   your browser, 2D and 3D", write a full meta and Open Graph description, and add a `<noscript>` (or
   prerendered) section listing what it does, the formats and a screenshot.
5. **Fix the GitHub repository page.** It is the landing page for every developer who arrives
   (https://github.com/graphty-org/graphty-monorepo):
    - set the homepage to https://graphty.app (not /docs/), write a real description, add topics
      (`graph-visualization`, `network-analysis`, `gephi`, `cytoscape`, `webgpu`, `web-components`,
      `3d`);
    - turn on GitHub Discussions;
    - put a GIF or screenshot of the app at the top of the root README, then three bullets of value,
      then a 10-line embed example, then "try it at graphty.app", then your one hand-written sentence
      on how graphty was built;
    - use one algorithm count everywhere (the README says about thirty, the app says about 60);
    - add CONTRIBUTING.md and a handful of real "good first issue" labels;
    - the 595 open issues are mostly internal. A visitor will read that as "unmaintained" or "on fire".
      Add a pinned issue or README line explaining that most issues are automated internal work, and
      use the `from-app` label and a label for outside reports so they are easy to find.
6. **Keep saved projects safe.** "Projects saved locally" is a selling point, and Gephi's crashes that
   lose work are the pain you pitch against. But browser storage is fragile: Safari deletes storage
   that scripts write for sites not visited in 7 days
   (https://webkit.org/blog/10218/full-third-party-cookie-blocking-and-more/), and clearing site data
   deletes it everywhere. Fix:
    - make "Save project to file" and "Open project file" obvious, not buried;
    - ask the browser for persistent storage (`navigator.storage.persist()`);
    - never ship an update that cannot read older saved projects, and keep a test that opens one.
7. **A "Get release notes" link** in the app and the README, so a launch spike leaves something
   behind. Offer three ways: an optional email list on a free newsletter tool, GitHub "Watch >
   Releases", and a graphty Bluesky account. Count the sign-ups as a launch metric.
8. **A short user guide at /docs/graphty/** (today a 404): open a file, the formats and where each
   comes from (Gephi, Cytoscape, Neo4j, R igraph, NetworkX), run an algorithm and color by it, export,
   save a project to a file, share a link. Four or five short pages.
9. **A 30-60 second video and a GIF**: drop a GEXF file in, run community detection, color by it,
   rotate into 3D, export. Used in the README, every post and Product Hunt.
10. **Say which browsers work.** A one-line note on the start screen when WebGPU is off ("GPU layout
    is off in this browser; everything else works"), and a "best on desktop" note on phones that still
    shows a working read-only view. Check graphty's WebGPU detection against current Firefox (141+ on
    Windows, Apple Silicon Macs) and Safari 26, because a ChartGPU Show HN thread was full of readers
    complaining its browser chart was wrong (https://news.ycombinator.com/item?id=46706528). Test on
    Linux Firefox and Linux Chrome without Wayland, where WebGPU is usually off
    (https://github.com/gpuweb/gpuweb/wiki/Implementation-Status).
11. **A privacy page**, linked from the start screen and settings: what is sent (nothing by default;
    page counts; the days-since-first-visit bucket; opt-in error reports and session replays; what a
    problem report contains) and what never is (file contents, any visitor ID). "Your data never leaves
    your machine" is the pitch, so it must be provably true.
12. **Check the hosting can take a spike.** graphty.app is on GitHub Pages behind its CDN, which has
    a soft 100 GB a month bandwidth limit and answers HTTP 429 when it rate-limits
    (https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits). Measure
    the bytes of a first visit (JavaScript, WebAssembly, the hero sample). A front-page Show HN can
    bring about 50,000 visitors in a day (https://herman.bearblog.dev/the-hacker-news-hug/); most Show
    HN posts never reach the front page. If 50,000 times the first-visit size nears 100 GB, move the
    large files (sample datasets, WebAssembly) to a host meant for heavy bandwidth such as Cloudflare R2
    or Pages.

---

## 3. Stage 1: the first 10-30 feedback users

### The goal

Find the bugs, UI quirks and confusing moments that a stranger hits in the first ten minutes, and fix
them before the public sees graphty. You are not trying to grow; you are trying to learn.

### How it works (the evidence)

- **Recruit by hand.** Paul Graham's "Do Things That Don't Scale" says the most common unscalable
  thing founders must do is recruit users by hand, and describes the "Collison installation": instead
  of sending a link, Stripe's founders said "give me your laptop" and set it up on the spot
  (https://paulgraham.com/ds.html). graphty's version: on a 20-30 minute video call, load the person's
  own GraphML, GEXF or CSV file into graphty while they share their screen, then stay silent and watch
  where they get stuck.
- **Small rounds, repeated.** Nielsen Norman Group: five users find about 85% of usability problems,
  and three rounds of five beat one round of fifteen. With three or more distinct user groups, test
  about three people per group per round
  (https://nngroup.com/articles/why-you-only-need-to-test-with-5-users/). So: three rounds, about
  three people per persona per round, fixing between rounds.
- **Invite about 3x the people you need.** A beta-testing vendor reports only about a third of beta
  participants do even the minimum (https://www.centercode.com/blog/increase-tester-participation-by-setting-the-right-expectations).
  To get 10-15 active testers, invite 30-45.
- **Keep the group small and give it a rhythm.** Linear's private beta invited about 10 hand-picked
  people a week, shipped a new build to each group almost weekly and emailed active users weekly
  (https://review.firstround.com/linears-path-to-product-market-fit/).

### Who is in each round

- **Round 1: developers and Gephi users only**, about six calls. They are the people you can
  reach first: people you know, the Babylon.js forum and the Lit Discord.
- **Round 2: all three personas**, about nine calls. The first biologists come from people
  you know who use Cytoscape, and from authors of Cytoscape and NDEx tutorials you email one at a time
  (the tutorial pages and Biostars answers name them). Biostars itself waits until round 3.
- **Round 3: all three personas**, about nine calls.

### Exactly where to find them

Go in this order. The first three give technical feedback within days; the rest reach the personas.

1. **People you already know.** Anyone who has opened Gephi, Cytoscape, NetworkX or igraph. Ask for a
   20-minute call. Do these first: they forgive rough edges and they test the script.
2. **Babylon.js forum, "Demos and projects" category** (https://forum.babylonjs.com/c/demos/9; about
   339 active users a month). The category exists for showing things built with Babylon.js. Post a
   link that opens a striking graph and ask for performance and rendering feedback. Babylon team
   members are active there.
3. **Lit Discord** (https://lit.dev/discord/; about 4,100 members) and the **WebGPU Matrix room**
   (#WebGPU:matrix.org). Share graphty-element as a real Lit component with a 15-line embed example and
   ask for API feedback. These are your developer persona.
4. **GraphGeeks Discord** (https://www.graphgeeks.org/; 600+ members, vendor-neutral). Ask directly
   for people to try it on their own graph and tell you where it broke.
5. **Bluesky network scientists.** Follow the network-science starter packs
   (https://blueskystarterpack.com/network-science). Spend two weeks replying usefully, then post a
   short video of a graph and ask for testers. Nicholas Landry curates the "Network Science Software"
   pack; ask him later about joining once graphty is useful.
6. **Small subreddits where the maker can talk to users**: r/KnowledgeGraph (about 6,000),
   r/neo4j (about 6,000), r/GraphTheory (about 3,000), r/visualization (about 143,000), and
   r/SideProject (about 905,000, built for feedback requests). Sizes are approximate. Read each sidebar
   first, and use a Reddit account that is more than a year old with real comment history: many
   subreddits remove posts from new or low-karma accounts.
7. **Data Visualization Society Slack, #share-critique** (free membership). Post a graphty-made
   network picture for critique; the comments are UI feedback.
8. **People who complain in public.** Search for recent posts complaining about Gephi crashing, Java,
   Gephi Lite's size limit, or "how do I share a Cytoscape network on the web" (Biostars, the Neo4j
   forum, Hacker News "Ask HN" threads such as https://news.ycombinator.com/item?id=41132095). Write to
   each person individually, say you are the maker, and offer a call. One at a time, never a mass DM.

### The invitation message

Short, personal, no hype. Edit it for each person; never send the same text to a list.

> Hi [name] -- I saw your [post / question] about [opening a 200k-edge GEXF / sharing a Cytoscape
> network / Gephi crashing]. I'm building graphty, a free, open-source tool that opens GEXF, GraphML,
> Cytoscape and other network files in the browser. Nothing is uploaded; it all runs on your machine.
>
> It's in beta, and I'm looking for a few people to try it on a real graph and tell me what breaks.
> Would you do a 20-minute screen-share where you open one of your own files and I watch? Or, if you'd
> rather try it alone: [graphty.app/?sample=...]. Either way I'll fix what you find and tell you when
> it ships.
>
> -- [your name], maker of graphty

### What to ask on the call

Use "Mom Test" questions: ask about real past episodes, never about the future or about your idea
(https://www.shortform.com/blog/what-is-the-mom-test/).

Before showing graphty (5 minutes):

- "Tell me about the last time you had to look at a network. What was it, and what did you use?"
- "What was the hardest or most annoying part?"
- "What did you do with the result? Who saw it?"
- "Is there data you can't put into an online tool? Why?"

Then the task (15 minutes): "Open one of your own files and do whatever you would normally do first."
Say nothing. Write down every pause, wrong click and question. If they stall for a minute, ask "what
are you looking for?"

After (5 minutes):

- "What was the most confusing moment?"
- "What did you expect to find that wasn't there?"
- "If this disappeared tomorrow, what would you use instead?"

Never ask "would you use this?" or "do you like it?". The answers are polite and worthless.

### How to collect bugs and UI quirks

- **One place: GitHub issues**, with five labels: `bug`, `ux-quirk`, `feature`, `question`, and
  `from-app` for reports sent from inside graphty. During a session, file issues yourself from your
  notes the same day.
- **In-app problem reports** arrive in the same place through the endpoint described in "Let anyone
  report a problem" above, so testers without a GitHub account can report too.
- **A private group chat** for the active testers: one Discord channel or one Signal group. A small
  group of 10-20 power users is worth more right now than a big public server.
- **Triage daily** while a round is running. Once a week, group duplicates and count them: the number
  of people who hit the same thing is its severity.
- **Close the loop.** When a reported bug ships, tell that person by name (or by the email they left in
  the in-app form), and credit them in the release notes. Wufoo sent handwritten thank-you notes to
  every user (https://paulgraham.com/ds.html).
- **A weekly task** for testers who are not on calls, such as "open a file from your own work and run
  community detection on it; tell me one thing that surprised you."

### How long

Six weeks, as three two-week rounds. Each round: book the calls, fix the worst problems in the second
week, ship, tell testers what changed, start the next round.

### Paid testers: mostly skip

Paid panels find generic first-run problems, not graph-expert problems. If the "first five seconds"
still confuses people after round 2, buy one round from Userbrain (Starter plan $49 a month for three
testers; there is no free plan, only a 30-day trial) to watch total strangers. Skip UserTesting
(contracts from about $25,000 a year). Use Respondent (about $80 per B2B session plus an incentive you
set) only later, for fraud or security analysts you cannot reach any other way.

---

## 4. Stage 2: the first few hundred users

### The goal

Get graphty in front of people who already want it, through the places they already look, so that the
public launch starts with an audience and with real users who can answer questions in the threads.

### Channels, in order

Start these once round 1 is done, while stage 1 is still running. They are permanent placements, not spikes,
and they need weeks to produce returning users, which is why they come this early.

1. **AlternativeTo listings** (free; anyone can add an app). Add graphty as free, open source and
   online, and mark it as an alternative to Cytoscape, Kumu, Gephi, yEd, Graph Commons and NodeXL.
   Do the **Cytoscape page first**: its top alternative has 61 likes and the rest 11 or fewer, so a
   few real likes from testers can put graphty near the top
   (https://alternativeto.net/software/cytoscape/). The Gephi page is crowded at the top (yEd 446
   likes, OmniGraffle 188, PlantUML 121), so expect a lower spot there; write the listing to say
   "network analysis: GEXF and GraphML import, layouts, algorithms" to stand apart from diagram tools.
   Ask testers to like it only if they used it.
2. **SaaSHub and OpenAlternative** (https://www.saashub.com/submit, https://openalternative.co/submit).
   Both free. On OpenAlternative, position graphty as the open-source alternative to Kumu, Neo4j Bloom
   and Linkurious. Do not buy their paid fast lanes.
3. **awesome lists** (one pull request each, following each list's style guide), in the same week:
    - graphty-element into awesome-dataviz's "Charting libraries for graphs" section, next to
      3d-force-graph, cosmos.gl and Sigma.js (https://github.com/hal9ai/awesome-dataviz; merged 13 of
      its last 15 pull requests);
    - graphty-element into awesome-web-components and awesome-lit, and into awesome-babylonjs.
      The app's entry in awesome-network-analysis waits until after launch (see "Stage 4").
4. **Console.dev main review**, for graphty-element (hello@console.dev). Console.dev features tools
   whose primary user is a developer, and its separate beta listing takes only pre-1.0 or beta-labeled
   releases built for developers (https://console.dev/selection-criteria). graphty-element (version
   2.6.2, stable) is a developer tool, so pitch it to the main review with the 15-line embed example
   and the "nothing uploaded" angle. The graphty app is for analysts, not developers, so do not pitch
   the app.
5. **One Biostars "Tool" post** (https://www.biostars.org/), written as a how-to: "Open a Cytoscape
   session or a STRING / NDEx network in your browser, without installing anything." After that, only
   answer real questions where graphty helps, and say you are the maker. This is the sanctioned door
   to the biologists; r/bioinformatics is not (it removes self-promoted software).
6. **Answer existing questions** on the Neo4j community forum ("visualize without a database",
   https://community.neo4j.com/t/how-to-visualize-graph-without-saving-nodes-in-db/46028), Biostars,
   Bioconductor support and Stack Exchange. Write the answers yourself, honestly, disclose that you
   made graphty, and only where it actually solves the question.
7. **Bluesky and Mastodon.** Weekly short video clips (a graph forming, an algorithm coloring a
   network) with #NetworkScience, #ComplexSystems and #dataviz. Apply to the Bluesky Data Viz Feed
   list (form in the communities file). On Mastodon, use vis.social, where Gephi posts its own
   releases. These are where network scientists actually are; X is weaker for them, and on X link
   posts from non-Premium accounts got near-zero median engagement in Buffer's study
   (https://buffer.com/resources/links-on-x/), so on X put the link in a reply.
8. **r/webdev on Showoff Saturday, then r/javascript the next week**, for graphty-element. Lead with a
   technical lesson ("running ForceAtlas2 on WebGPU in the browser") and a 10-line embed example. One
   subreddit per day at most.
9. **INSNA's newsletter and SOCNET list**, for the Gephi users. Submit graphty to the monthly
   newsletter's "In the Field" section through its form. Subscribe to SOCNET by emailing
   listserv@lists.ufl.edu with "SUBSCRIBE SOCNET Your Name"; INSNA's page says SOCNET is available to
   all INSNA members and costs nothing (https://www.insna.org/socnet). If a post is refused, join
   INSNA. Send one announcement aimed at teaching: sample datasets, a one-page lab handout, GraphML and
   Pajek import.
10. **Digital humanities**, also for the Gephi users. The Humanist Discussion Group
    (https://dhhumanist.org/) is a long-running moderated mailing list; membership is by application.
    Apply, read a few weeks of digests to see whether software announcements appear, then send one
    short note on network analysis of letters or archives with no install. r/DigitalHumanities is the
    Reddit equivalent; read its rules before posting (not checked here).

### LinkedIn: low priority for now, and why

The first three personas are on Bluesky, Mastodon, mailing lists and developer forums more than on
LinkedIn. The people LinkedIn reaches best -- marketing, fraud and supply-chain analysts -- are later
personas who need features graphty does not have yet. So for now: post the launch from your own
profile on launch day, with the video and one finding on a real dataset. Once those later personas are
in scope, start a weekly post from your own profile showing one finding on a real dataset, and look
for social-network-analysis and fraud-analytics groups (check each group's member count and activity
before joining).

### Stage 2 content: two or three "graph of X" pieces

The posts that spread in this category are maps of something people care about, made with the tool,
not announcements of the tool: Andrei Kashcha's Map of GitHub (717 points on Hacker News, 2024-12),
"Network visualization of 50k blogs" (222), a knowledge graph of restaurants and chefs (201), and
dep-tree's 3D graph of a codebase (180). Make two or three of these with graphty, each opening from a
single shareable link:

- **For the biologists:** a well-known protein-interaction network (for example the TP53 neighborhood
  already in the samples) explored with centrality, linked from the Biostars post.
- **For developers and Hacker News:** the dependency graph of the most-used npm packages, in 3D, with
  the hubs (the packages everything depends on) highlighted.
- **For the Gephi users, only with consent:** the follow graph of a Bluesky network-science starter
  pack, with communities colored. Network scientists are alert to privacy, and a map of named people
  with community labels can backfire. Ask the starter-pack curator first, include only public accounts
  that agree (or publish the pack's own list with a clear opt-out), and never post a graph of private
  individuals. If the curator says no, skip this piece.

Two cautions: Joel Gustafson found plain ForceAtlas2 made "blobby" clusters at multi-million-node scale
and switched to UMAP plus force smoothing
(https://joelgustafson.com/posts/2024-11-12/visualizing-13-million-bluesky-users), so keep these maps
to a size graphty draws beautifully. And post each one to r/dataisbeautiful as [OC] with a comment
naming the data source and "Tool: graphty (graphty.app)", but no more than one a month: that subreddit
banned Flourish-made visuals and bar-chart races once they flooded it.

---

## 5. Stage 3: the public launch

### Recommendation in one paragraph

Do one concentrated launch, with Show HN as the main event on a Sunday afternoon, one Reddit post a day
on the days after it, and Product Hunt on the following Tuesday as a low-effort side act. Do it only
if the stage 2 numbers say you are ready (see "Metrics"). Open-source projects that
concentrated every channel into one window reached GitHub Trending; Open SaaS's Show HN sent three
times the visitors of its Product Hunt launch, and the combined push put it on Trending with 2,500
stars a week later (https://docs.opensaas.sh/blog/2025-05-07-you-should-still-launch-your-product-on-ph/).
Expect a spike, not a growth engine: "A Show HN launch is not a growth strategy. It's a pulse."
(https://danfking.github.io/blog/2026/04/23/show-hn-by-the-numbers/)

### Show HN: whether and how

Yes. graphty fits the rules better than most products, because it needs no account. The rules
(https://news.ycombinator.com/showhn.html):

- It must be something people can try, ideally with no signup or email. Landing pages, signup pages
  and blog posts are not Show HNs.
- It must be your own, non-trivial work, and you must be there to discuss it. "Don't post
  quickly-generated one-offs; anybody can do that now" -- which is why the hand-written sentence on how
  graphty was built matters.
- Do not ask friends to upvote or comment.
- The moderator's guide (https://news.ycombinator.com/item?id=22336638) adds: "Don't use an LLM to
  generate any of it (not even a tiny bit, including to edit or spruce it up)". That covers the title,
  the text and every comment. Use a personal username, not "graphty"; no marketing language; put an
  email in your HN profile so moderators can contact you; repost only for a significantly new version,
  once or twice a year.

**Your account must be allowed to post a Show HN.** Hacker News is temporarily restricting Show HN
posts from accounts with little history, because of an influx of new users; it asks newcomers to
become good contributors first and publishes no threshold (https://news.ycombinator.com/showlim).
Create your personal account now and comment usefully every week. Well before launch, open the Show HN
submit page to confirm the account is not restricted. If it is, keep commenting and move the launch.

Set expectations honestly. Of 188,085 Show HN posts, the median score is 2; 50 points is the top 6% and
250 the top 1% (danfking study above). The closest comparable, a Cytoscape.js biology tool, got 39
points and 28 comments (https://news.ycombinator.com/item?id=44682033), and its thread was taken over
by 502 errors and a broken mobile view. A success for graphty is 50+ points, a few hundred stars and a
dozen good bug reports.

**What to link:** directly to a graph that is already open and looks good (one of the "graph of X"
pieces, via `?url=` or `?sample=`), not to the start screen and not to the README.

**When:** the largest study of Show HN posts found weekend slots did best: posts at Monday 00:00 UTC
(Sunday 4 pm Pacific) reached 50+ points most often (10.8%), and Friday 12:00-15:00 UTC (4-7 am
Pacific) had the best average score (https://danfking.github.io/blog/2026/04/23/show-hn-by-the-numbers/).
Pick one of those, and pick a time you can stay at the keyboard for 6-8 hours afterward. This plan uses
Sunday at 4 pm Pacific.

**Title.** It must be yours, written by hand, under 80 characters, plain, naming the edge. These two
only show what a title should cover -- rewrite them in your own words:

- example covering the formats angle: "Show HN: Graphty (beta) - analyze GraphML, GEXF and Cytoscape
  files in the browser"
- example covering a dataset angle, if the npm dependency map turns out striking: "Show HN: A 3D map of
  npm's dependency graph, made with my browser graph tool"

**First comment: what to cover.** Write it yourself, in your own voice, the night before. Cover, in
your own words:

- who you are and the real reason you built graphty (the moment a desktop tool failed you, or a file
  you could not open);
- what it opens (the 13 formats, named), what it does (2D and 3D layouts, about 60 algorithms whose
  results drive the styling), and that it runs in the browser with no account and no upload;
- how it is built: a web component on Lit and Babylon.js, ForceAtlas2 on WebGPU where the browser
  supports it and on the CPU otherwise, the same component on npm, MIT licensed;
- your one honest sentence on how much of it AI wrote and what you did;
- honest limits: it is a beta, best on a desktop browser, WebGPU is off on most Linux setups, and the
  size where it starts to struggle;
- what the link opens and the one interesting thing it shows;
- the ask: where it breaks on readers' own files, especially formats from tools you have not tested.

**During the thread:** answer every comment for the first 2-3 hours and keep checking for 6-8 hours.
Agree with critics first, then explain. File every bug as a GitHub issue while you read it, and reply
when it is fixed. Expect the "nobody looks at a billion-node hairball" objection; the answer is that
graphty is for filtering and finding structure (communities, hubs, paths), not for drawing everything
at once. Expect "was this written by AI?"; point to your sentence and answer plainly.

**If it sinks** (under about 10 points): do not repost that week. The email in your profile lets
moderators contact you. Later, a technical write-up ("ForceAtlas2 on WebGPU in the browser") can go in
as a regular story, not a Show HN. Excalidraw's first Show HN got 30 points; later ordinary posts got
241 and 738.

### Reddit, one post a day after Show HN

Spreading them out means you can answer each thread properly instead of four at once.

- **Monday: r/InternetIsBeautiful** (about 16.6 million): a link that opens the striking pre-loaded
  graph, a descriptive title. One shot only. It bans static images, videos and blog posts and has a
  90/10 self-promotion rule.
- **Wednesday: r/SideProject**: the story of why you built it, the GIF, and specific questions.
- **Thursday: r/TrueOpenSource** as the open-source post. **Do not post in r/opensource**: since about
  2026-10-24 it bans AI-made projects, projects under a year old, accounts under a year old and
  non-English speakers (https://gizmodo.com/tokens-are-cheap-open-source-subreddit-bans-ai-2000830386).

Write every Reddit post yourself, in a human voice, and be honest about AI assistance where a subreddit
asks.

### Product Hunt: yes, but small

Do it on the Tuesday after Show HN, because it is free and leaves a permanent page and backlink, but
spend no more than a day on it. One tracker reported that only about 4% of 2026 launches were featured
(https://hunted.space/product-hunt-pulse; unverified, the page was down when checked). Product Hunt's
own rules (https://help.producthunt.com/en/articles/17734646-8-launch-faq-and-myths):

- hunt it yourself from your personal account; a hunter gives no advantage;
- **never ask for upvotes**; it is listed among behaviors that get an account flagged as spam. Ask
  people to "try it and tell me what breaks";
- votes from brand-new accounts count for little, so a burst of friends signing up does nothing;
- launches go live at 12:01 am Pacific on the date you schedule, and no day guarantees a top spot:
  pick the day you are most prepared for.

Assets: a one-line tagline that states the edge ("Open and analyze any network file in your browser.
Nothing uploaded."), the 30-60 second video, four gallery images of real graphs, and a maker comment
telling the story, written by you.

### Directories: one afternoon after the launch

Skip BetaList (paid only, built for pre-launch email capture). Submit to the free ones as backlink
work, in one sitting: DevHunt (for graphty-element), Uneed's free queue, Microlaunch's free queue,
Peerlist, and SaaSHub's list of 110 submission sites. Skip any that requires a badge on graphty.app.
Expect about 100 impressions each; they help search ranking, not users.

### Launch-day checklist

The week before:

- [ ] Every fix in "Fix these before any outsider sees graphty" is live, and the stage 2 gate (see
      "Metrics") is met.
- [ ] Your HN account can open the Show HN submit page without the restriction notice
      (https://news.ycombinator.com/showlim). If not, move the launch and keep commenting.
- [ ] Deploy freeze from 48 hours before the post until 48 hours after (Supabase never deploys on
      launch day: https://supabase.com/blog/supabase-how-we-launch). Have a one-command rollback.
- [ ] The demo link opens in Chrome, Edge, Firefox and Safari, with and without WebGPU, and on an
      iPhone and an Android phone (read-only is fine; broken is not).
- [ ] First-visit bytes measured and the hosting spike check passed.
- [ ] README has the GIF, the value bullets, the embed example, the "Get release notes" link and your
      sentence on how graphty was built; Discussions on; good first issues labeled.
- [ ] HN account: personal name, comment history, an email in the profile.
- [ ] Umami dashboard open, with one tracked link per channel (`?ref=hn`, `?ref=reddit-iib`, ...).
- [ ] Stage 1 testers told the date and asked to try it and comment if they want, never to vote.
- [ ] Title and first comment written by hand the night before, with no AI editing.

On the day (Sunday):

- [ ] Post Show HN at 4 pm Pacific. Post the first comment immediately.
- [ ] Clear the evening and the next morning. Answer everything for the first 6-8 hours.
- [ ] File each reported bug as an issue as you read it; fix small ones live and say so (after the
      freeze, or with the rollback ready).
- [ ] Watch GitHub's traffic page and Umami every couple of hours.

The days after: Monday r/InternetIsBeautiful, plus posts on Bluesky, vis.social and your own LinkedIn
profile; Tuesday Product Hunt at 12:01 am Pacific; Wednesday r/SideProject; Thursday r/TrueOpenSource.
Then pitches to Changelog News (as news of the release, not a tutorial: it excludes how-tos and
tutorials, https://changelog.com/news/submit) and the JavaScript Weekly editors (Cooperpress contact
page) with the launch as proof.

The week after: reply to every person who filed an issue; write a short "what launch week taught me"
note in Discussions; hold your own retrospective (visitors per channel, activation, stars, release-note
sign-ups, top complaints) and keep it for the next launch.

---

## 6. Stage 4: growth after launch

### First, protect your time

One person cannot run every channel. If time runs short, keep only: the three test rounds, Show HN,
AlternativeTo, and the format pages. Everything else in this section can wait.

### Do these three first

These need no new persona and keep paying off after the launch spike fades:

1. **Format pages** (see "Search" below).
2. **The embed link** (see "Embeds that advertise themselves").
3. **The Jupyter widget** (see "Developer relations").

Everything else in this section is **only if the post-launch survey says so**: build what the "very
disappointed" users and the persona with the most of them ask for.

### Search: pages for "open my file" and "do this task"

Searches such as "open graphml online", "gexf viewer online" and "visualize neo4j export without
neo4j" returned no strong maintained web app on 2026-11-16: only file-extension sites, GitHub demo
repositories, a dead Flash viewer and Neo4j's own docs. (Search volumes are unknown.) Build one page per
format, roughly 13 pages, starting with GEXF, GraphML and Cytoscape sessions: "Open a GEXF file
online", "Open a Cytoscape session in your browser", "View a Neo4j CSV export without a database", and
so on. Each page must be a working tool, not text: a drop zone, a sample file that opens in one click,
what the format holds, where it comes from, and how to export to other formats.

Do not mass-generate thin pages: Google's scaled-content-abuse policy targets pages produced in bulk
mainly to rank (https://developers.google.com/search/blog/2024/03/core-update-spam-policies). Dozens
of real pages, each with a working graph, is the right size.

Then **honest comparison pages**: graphty vs Gephi Lite, Cytoscape Web, Cosmograph, Kumu, yEd and pyvis.
InfraNodus's Gephi-alternative page is the pattern: a plain comparison table, an honest admission where
the other tool wins, and a worked example on a famous dataset
(https://infranodus.com/docs/gephi-alternative).

Then a **gallery of famous datasets** (Zachary's karate club, Les Miserables, Diseasome, airline
routes, citation networks), each its own page with a live graph and a "remix in graphty" button.

### Embeds that advertise themselves

Add an iframe embed and a standalone HTML export, each with a small "Open in graphty" link carrying a
tracking parameter. Datawrapper's growth came from embeds on newsroom homepages ("We had no marketing,
just word-of-mouth": https://www.datawrapper.de/blog/datawrapper-beta-anniversary), and Gephi Lite's
v1.0 post names embeds as an opportunity. Measure the link's clicks before believing any badge-loop
numbers.

### Developer relations for the npm packages

- **A Jupyter widget** built on graphty-element (with anywidget): pass a NetworkX graph, get a 2D/3D
  view and an "open in graphty.app" button. pyvis is downloaded about 468,000 times a week
  (https://pypistats.org/packages/pyvis). Cosmograph already ships a widget, but exporting from it
  needs a Cosmograph API key; graphty needs none.
- A "drop-in 3D graph in 15 lines" page aimed squarely at 3d-force-graph and sigma users, with
  examples on CodePen, StackBlitz and Observable.
- Post in the Babylon.js forum and Lit Discord at each graphty-element release.
- Only if the survey asks for them: **an Obsidian plugin** showing a vault's link graph with
  communities (the top graph plugins have about 85,000, 82,000 and 30,000 downloads,
  community-plugin-stats.json, 2026-11-16; submit through community.obsidian.md:
  https://docs.obsidian.md/Plugins/Releasing/Submit+your+plugin), and **a VS Code extension** that
  previews .graphml, .gexf, .dot and .gml files.

### Academic and education channels

- **awesome-network-analysis** (https://github.com/briatte/awesome-network-analysis; about 4,150
  stars, merged 11 of its last 15 pull requests): once outside users exist, add the app to its
  Software section next to Gephi and Retina. Follow its CONTRIBUTING.md exactly (a reason why it is
  useful, alphabetical, Title Case, US spelling).
- **A citable paper and a CITATION.cff file.** Cytoscape Web launched with a paper in the Nucleic Acids
  Research web-server issue (https://doi.org/10.1093/nar/gkaf365), and Gephi Lite asks users to cite a
  2025 Digital Humanities paper. Two targets:
    - the NAR web-server issue for the biology workflow. It refuses tools that require login, which
      suits graphty (https://pmc.ncbi.nlm.nih.gov/articles/PMC12230694/). Its current guidelines take
      proposals at any time (year-round from November 2026), and the manuscript is due two months after
      the approval email (https://academic.oup.com/nar/pages/submission_webserver). So there is no
      deadline collision with the launch: send the proposal after launch, once outside biologists use
      graphty.
    - the Journal of Open Source Software for the algorithms and layout packages.
- **A teaching kit**: the classic datasets, a one-page lab handout that mirrors a typical Gephi lab, and
  slides. Email it individually to instructors whose syllabi assign Gephi, and offer it on SOCNET.
  Martin Grandjean's Gephi tutorial is still reused across courses a decade later
  (https://www.martingrandjean.ch/gephi-introduction).
- Only if the survey asks for it: **a short YouTube series**, "network analysis in your browser", one
  classic dataset per video.

### Conferences (what is still open)

Submit only to the ones you have decided to travel to (see "Decisions only you can make"). Several
calls already closed this fall (Sunbelt 2027 workshops on Nov 6, SANS CTI on Oct 26, SO-CON on Nov 15).
Still open, in date order:

- **GIJC27**, the Global Investigative Journalism Conference (Rotterdam, Oct 20-23, 2027): session ideas
  due **January 17, 2027**. Only if you commit to going: propose "link analysis for sensitive data, with
  nothing uploaded"; GIJC23 ran a social-network-analysis session that taught Gephi and NodeXL.
  Otherwise skip it; journalists are a later persona.
- **Sunbelt 2027** (INSNA, Montreal, June 21-26, 2027): oral and poster proposals due **February 1,
  2027** on Whova (https://www.insna.org/events/sunbelt-2027-montreal). The best fit for the Gephi
  users; propose a half-day software workshop for Sunbelt 2028.
- **Knowledge Graph Conference 2027** (New York, May 3-7, 2027): call for speakers open on its site.
- **ISMB/ECCB 2027** (Copenhagen, July 18-22, 2027): tutorial or poster on browser-based network biology
  that reads Cytoscape and NDEx files. A Cytoscape and NDEx tutorial ran at ISMB 2026.
- **NetSci 2027** and its NetSciEd education satellite: dates not yet official (one template says
  Dresden, May 17-21). Watch for the call; NetSciEd is the right stage for the teaching kit.
- **NODES 2027** (Neo4j's free online conference, no travel): its call usually opens in spring.

### Repeated launches

Plan a new launch for each real milestone, months apart, each framed as a major new capability:
graphty-element for developers, the in-browser AI assistant once it is on in production, VR/AR
viewing, the Jupyter widget. Obsidian launched its main app, mobile app and Canvas separately on Hacker
News. Product Hunt expects "a significant update" and scrutinizes relaunches within six months
(https://help.producthunt.com/en/articles/484934-can-i-relaunch-my-product).

### Later personas

Once the first three personas are served, bring in the next ones through integrations rather than
posts: a BloodHound OpenGraph importer gets listed in its community library (request through a
"Library Change" issue on the BloodHound docs repository), a STIX importer earns a demo in the OpenCTI
Slack's #community-spotlight channel, and a Maltego-to-graphty how-to fits r/OSINT, which allows only
completely free tools written up in a human voice. This is also when LinkedIn becomes worth regular
effort.

---

## 7. Metrics, and what number means move on

Define **activation** as: the visitor loaded a graph (a sample or their own file) and then did one real
action (changed the layout, ran an algorithm, styled by a value, or exported).

Do not copy someone else's activation number. Lenny Rachitsky's survey of 500+ products found median
activation of 25% (https://www.lennysnewsletter.com/p/what-is-a-good-activation-rate), but it counts
users who have already signed up. graphty's denominator is every anonymous visitor, drive-by clicks
included, so its share of all visitors will be much lower and is not comparable. Instead:

- measure your own baseline during stage 2;
- gate on **visitors who loaded a graph**: of those, the share who did one real action;
- track the share of all visitors separately, with no gate.

Count **own_file_opened** separately: a visitor who opens their own file is the strongest sign of real
use. Count returning visitors with the `return_visit` event (days since first visit, no ID).

**Reaching repeat users for the survey.** graphty has no accounts, so there is no list to email. Show
an in-app prompt on a visitor's third visit day (known from the stored first-seen date and visit
count). It links to a three-question survey: the Sean Ellis question, which persona they are, and one
open question. The prompt is dismissible and never shown again.

**Stage 1 (feedback users). Move on when all of these hold:**

- at least 20 testers have used graphty on their own data, across all three personas;
- the last round found no new blocker (something that stopped a person from finishing the task);
- at least half the round-3 testers finished the task without help;
- no open crash bugs on current Chrome, Edge, Firefox or Safari.

**Stage 2 (first few hundred). Move on to the public launch when:**

- of visitors who loaded a graph, at least 40% did one real action, for two weeks running;
- at least 25 people have come back on two or more days, from at least two personas;
- the in-app survey has collected answers from those repeat users. The Sean Ellis question is "How
  would you feel if you could no longer use graphty?"; split the answers by persona. 40% or more "very
  disappointed" suggests a strong fit. Superhuman started at 22%, reached 33% by focusing on its best
  segment, and later 58% (https://review.firstround.com/how-superhuman-built-an-engine-to-find-product-market-fit).
  Below 40% is not a reason to stop: build what the "somewhat disappointed" group says is missing,
  and focus on the persona with the most "very disappointed" answers.

**Stage 3 (launch). What a good result looks like:**

- 50+ points on the Show HN (top 6% of all Show HN posts);
- 5,000+ visitors over 48 hours, with activation (of graph loaders) near your baseline;
- 150+ new GitHub stars in the first week (a study of AI-tool repositories on Hacker News found means
  of 121 stars in 24 hours and 289 in a week: https://arxiv.org/abs/2511.04453);
- 20+ issues or discussions opened by people you have never met;
- release-note sign-ups (email, GitHub release watchers and Bluesky followers), counted the week after.

A weaker result is information, not failure.

**Stage 4 (growth). Watch monthly:**

- weekly `return_visit` events (the one number that means people rely on it);
- visitors from search, by landing page;
- npm weekly downloads of graphty-element (978 at the start; 10,000 a week is a real foothold);
- clicks on the "Open in graphty" embed link;
- release-note sign-ups, GitHub stars and outside contributors.

---

## 8. Risks and what to do about them

- **You burn out.** The plan assumes about 15 hours a week. If a week overruns, drop the small task
  first, then the outreach item; never skip the test rounds.
- **The Show HN gets 5 points.** Likely, given the median is 2. It is one channel. Keep the email in
  your profile, post the technical write-up as a regular story weeks later, and lean on search, awesome
  lists, embeds and academic channels, which do not depend on one afternoon.
- **Your HN account is restricted from posting a Show HN.** Hacker News is limiting Show HN posts from
  low-history accounts (https://news.ycombinator.com/showlim). Start commenting now, check well before
  launch and again the week before, and move the launch rather than post from a borrowed account.
- **"This was built with AI" takes over the thread.** Show HN now warns against quickly-generated
  one-offs, and 2026 threads are often hostile to AI-built projects. Say it first, by hand, in the
  README and the first comment, and show what is yours (the design, the decisions, the tests).
- **The site breaks under traffic.** The nodes.bio thread became a thread about 502 errors. Do the
  hosting spike check, freeze deploys, and keep large files off GitHub Pages if the numbers say so.
- **Users lose saved projects.** Safari deletes script-written storage for sites not visited in 7 days,
  and clearing site data or a careless update deletes the rest. Make save-to-file obvious, ask for
  persistent storage, and never ship an update that cannot read older projects.
- **A share link is abused.** `?url=` loads any public file. Show the host before loading, cap the
  size and render every label as text, never HTML.
- **Many visitors have no WebGPU** (most Linux setups, Firefox on Linux, many phones). The CPU path must
  be the quiet default with one honest status line. Never let "WebGPU" be the headline.
- **Phones.** A share of launch traffic will be on phones. Show a working read-only view and a "best
  on desktop" note, never a broken canvas.
- **Subreddits that ban AI-assisted projects.** r/opensource bans AI-made projects outright, and
  r/OSINT bans AI-generated tools and text. Write every post yourself, disclose honestly where asked,
  skip the subreddits that forbid it, and ask moderators first where in doubt.
- **"Your data never leaves your machine" is challenged.** Someone will open the network tab. Make sure
  nothing but page counts and the days-since-first-visit bucket leaves by default, publish the privacy
  page, and keep session replays opt-in and masked.
- **3D is dismissed as eye candy.** Lead with analysis and file formats; show 3D only after the
  algorithm has found something.
- **Scale claims draw the "useless hairball" reply.** Pair any size number with a readable view that
  shows a finding (communities, hubs, paths).
- **The repository looks chaotic** (595 open, mostly internal issues). Explain it in the README and
  label outside reports so they are easy to find and answer fast.
- **Gephi Lite catches up.** It already has share links, and its v1.0 post has floated GPU layouts and
  embeds (https://gephi.wordpress.com/2025/10/08/gephi-lite-v1/). graphty's lasting edges are formats,
  algorithms, 3D, the embeddable component and the privacy story. Ship embeds early, and keep talking to
  users, which is the thing Gephi Lite's own team said it had not done.

---

## 9. Things NOT to do

- **Never ask anyone to upvote**, on Hacker News, Product Hunt or Reddit. HN bans it and Product Hunt
  treats it as spam. Say "try it and tell me what breaks".
- **Never write Hacker News titles, posts or comments with an LLM**, not even to edit them. The rules
  forbid it, and readers can tell.
- **No mass DMs and no copy-pasted invitations.** One person, one message, one reason you wrote to them.
- **Do not post in r/opensource** (bans AI-made and young projects and young accounts) and **do not
  self-promote in r/bioinformatics** (removes self-promoted software).
- **Do not market in competitors' spaces**: the Gephi Matrix room and Facebook group, the Cytoscape help
  desk, the Graphistry Slack, the Cosmograph Discord. Read them for pain points only.
- **Do not flood r/dataisbeautiful** with graphty visuals, or graphty becomes the next banned tool.
- **Do not publish a graph of named people without their consent.**
- **No waitlist or signup gate** in front of the app. It would disqualify the Show HN and throw away
  graphty's best advantage. The release-notes email list is optional and never in the way.
- **Do not pay for vanity**: no BetaList, no paid TLDR placement, no upvote services, no paid hunters,
  no UserTesting contract, no paid directory fast lanes.
- **Do not advertise a feature that is still off in production on launch day.** Check the production
  site's switches before recording or posting; VR/AR and node models are featured.
- **Do not deploy on launch day**, and do not repost a sunk Show HN the same week.
- **Do not read friends' praise as demand.** Returning visitors and the "very disappointed" share are
  the measures; compliments are not.
- **Do not add graphty to Wikipedia yourself.** Its social-network-analysis software table needs
  independent coverage; self-added entries get reverted. Wait for a paper or press.
