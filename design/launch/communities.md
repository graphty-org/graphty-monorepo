# Where graphty's users gather

A directory of the communities, lists, newsletters and events where graphty's likely users already
are, grouped by audience. The launch plan (`design/launch/launch-plan.md`) says when to use each.

Each entry gives the link, platform, size (with the date it was seen), the self-promotion rules, the
best way in, and a priority:

- **now** -- use during the private feedback stage (weeks 1-11);
- **at launch** -- use in the launch week or just around it (the launch is planned for Sunday,
  February 7, 2027);
- **later** -- after launch, or once a feature or integration exists.

Details marked **(unverified)** could not be confirmed from the community's own pages. Reddit blocked
automated reading, so every subreddit rule here comes from mirrors or third-party write-ups: **read the
live sidebar and pinned posts before every Reddit post.** Subreddit sizes are approximate: they come
from GummySearch (which has since closed) on the date given, and should be re-read from the subreddit
page before relying on them. Post only from a Reddit account more than a year old with real comment
history; many subreddits remove posts from new or low-karma accounts.

---

## 1. General launch channels (developers and early adopters)

**Hacker News -- Show HN**

- Link: https://news.ycombinator.com/show (rules: https://news.ycombinator.com/showhn.html)
- Platform: Hacker News
- Size: about 28,300 Show HN posts in 2025; median score 2, 50 points is the top 6% (study dated
  2026-04-23). Reader count unpublished.
- Rules: something people can try, ideally with no signup or email; your own non-trivial work, and you
  must be there to discuss it; no landing pages, blog posts or minor version bumps; do not ask friends
  to upvote or comment; write it by hand, not with an LLM; personal username; repost only for a
  significantly new version, once or twice a year; "Don't post quickly-generated one-offs; anybody
  can do that now". The moderator guide (https://news.ycombinator.com/item?id=22336638) forbids using
  an LLM for "any of it", title included.
- Account restriction: Show HN posts from accounts with little history are temporarily restricted
  (https://news.ycombinator.com/showlim); no threshold is published. Comment usefully for weeks first,
  and open the Show HN submit page a month before launch to confirm the account can post.
- Best way in: link straight to an open, striking graph; hand-written first comment that says plainly
  how much AI helped build graphty; answer every comment for 6-8 hours. Put an email in your profile so
  moderators can contact you. Best slots in the largest study: Sunday 4 pm Pacific (most posts reaching
  50+ points) or Friday 4-7 am Pacific (best average score)
  (https://danfking.github.io/blog/2026/04/23/show-hn-by-the-numbers/).
- Priority: at launch (start a personal account and comment now).

**Hacker News -- "Ask HN" threads about graph tools**

- Link: example https://news.ycombinator.com/item?id=41132095 (134 points, 109 comments, 2024-08-01)
- Platform: Hacker News
- Size: n/a
- Rules: ordinary commenting; say you are the maker.
- Best way in: watch for new "what tool to visualize a graph" threads and answer helpfully. Expect the
  "nobody views a billion-node graph" argument; answer with filtering and finding structure.
- Priority: now (read and answer), ongoing.

**Product Hunt**

- Link: https://www.producthunt.com
- Platform: launch site
- Size: about 1,000 launches a day, about 27 featured a day, about 4% of 2026 launches featured
  (hunted.space; unverified, the page was down when re-checked).
- Rules (https://help.producthunt.com/en/articles/17734646-8-launch-faq-and-myths): hunt it yourself
  from a personal account, a hunter gives no advantage; never ask for upvotes, it can get an account
  flagged as spam; brand-new accounts' votes count for little; launches go live 12:01 am Pacific; no
  day guarantees a top spot, so pick the day you are most prepared for. Relaunch only for a significant
  update, with extra scrutiny within six months.
- Best way in: one small launch on the Tuesday after Show HN, with a video, real-graph gallery and
  maker comment. Ask people to try it, never to vote.
- Priority: at launch (secondary).

**r/SideProject**

- Link: https://www.reddit.com/r/SideProject/
- Platform: Reddit
- Size: about 905,000 (approximate, 2026-11-16)
- Rules: built for sharing projects and getting feedback; exact rules (unverified).
- Best way in: why you built it, a GIF, and three specific questions about the first screen.
- Priority: now (feedback request) and at launch.

**r/InternetIsBeautiful**

- Link: https://www.reddit.com/r/InternetIsBeautiful/
- Platform: Reddit
- Size: about 16.6 million (approximate, 2026-11-03)
- Rules: 90/10 self-promotion; no aggregators, static images, GIFs, videos or blog posts (quoted mod
  rules, unverified on the live page).
- Best way in: a link that opens a striking pre-loaded graph with no account. One shot only.
- Priority: at launch.

**r/coolgithubprojects**

- Link: https://www.reddit.com/r/coolgithubprojects/
- Platform: Reddit
- Size: about 139,000 (approximate, 2026-11-16)
- Rules: project posts with a GitHub link and description (third-party guide, unverified).
- Best way in: the repository link, once the README has a GIF.
- Priority: later (after launch, one per day at most).

**r/TrueOpenSource**

- Link: https://www.reddit.com/r/TrueOpenSource/
- Platform: Reddit
- Size: unknown; created 2026-10-24, so small.
- Rules: tolerates AI-assisted projects (per news coverage).
- Best way in: the open-source launch post, in place of r/opensource.
- Priority: at launch.

**r/opensource -- do not post**

- Link: https://www.reddit.com/r/opensource/
- Size: about 402,000 (approximate)
- Rules (since about 2026-10-24): bans projects made with or for AI, projects under a year old,
  accounts under a year old and non-English speakers, per Gizmodo's report of Oct 25, 2026
  (https://gizmodo.com/tokens-are-cheap-open-source-subreddit-bans-ai-2000830386). graphty does not
  qualify.
- Priority: never.

---

## 2. Developers who embed graphs (graphty-element)

**Babylon.js forum -- Demos and projects**

- Link: https://forum.babylonjs.com/c/demos/9
- Platform: Discourse forum
- Size: 339 active users, 1,018 posts in the last 30 days (2026-11-16)
- Rules: the category exists to show sites and playgrounds built with Babylon.js.
- Best way in: post graphty and a graphty-element playground, ask for performance feedback, and report
  any engine bugs you hit. Babylon team members answer.
- Priority: now.

**Lit Discord**

- Link: https://lit.dev/discord/
- Platform: Discord
- Size: about 4,120 members (discordbotlist, 2026-11)
- Rules: help, sharing components and talks (from the listing; lit.dev itself does not say).
- Best way in: share graphty-element as a real Lit component with a 15-line embed example; ask for API
  feedback.
- Priority: now.

**WebGPU Matrix room**

- Link: https://matrix.to/#/#WebGPU:matrix.org
- Platform: Matrix
- Size: unknown
- Rules: general WebGPU chat (unverified).
- Best way in: share the WebGPU ForceAtlas2 demo and any browser bugs found; ask about being listed on
  webgpu.org.
- Priority: now.

**three.js forum -- Showcase**

- Link: https://discourse.threejs.org/c/showcase/7
- Platform: Discourse forum
- Size: 1,885 active users, 1,435 sign-ups in 30 days (2026-11-16)
- Rules: Showcase posts need moderator approval and are for three.js work.
- Best way in: graphty uses Babylon.js, not three.js, so only post in a general discussion about WebGPU
  graph layout, if that is in scope.
- Priority: later.

**r/webdev**

- Link: https://www.reddit.com/r/webdev/
- Platform: Reddit
- Size: about 3.3 million (approximate, 2026-11-16)
- Rules: project and feedback posts only on Showoff Saturday; ad-like posts removed even if free
  (mirrors, unverified).
- Best way in: on a Saturday, a technical lesson ("ForceAtlas2 on WebGPU in the browser") plus the
  embed example.
- Priority: now (Showoff Saturday, January 16, 2027).

**r/javascript**

- Link: https://www.reddit.com/r/javascript/
- Platform: Reddit
- Size: about 2.5 million (approximate, 2026-11-16)
- Rules: keep self-promotion reasonable; free and open-source tools reportedly allowed (unverified).
- Best way in: the npm packages, a 10-line example and a live demo.
- Priority: now (week 10, the week after r/webdev).

**r/threejs**

- Link: https://www.reddit.com/r/threejs/
- Platform: Reddit
- Size: about 61,000 (approximate, 2026-10-31)
- Rules: (unverified)
- Best way in: a short video of a 3D layout, framed as web-3D craft (it is Babylon.js).
- Priority: later.

**awesome-dataviz ("Charting libraries for graphs")**

- Link: https://github.com/hal9ai/awesome-dataviz
- Platform: GitHub list
- Size: about 4,465 stars; 13 of its last 15 pull requests merged (2026-11-16)
- Rules: pull request, one-line description, alphabetical.
- Best way in: add graphty-element next to 3d-force-graph, cosmos.gl, Cytoscape.js, G6 and Sigma.js.
- Priority: now (week 5).

**awesome-web-components and awesome-lit**

- Links: https://github.com/web-padawan/awesome-web-components ;
  https://github.com/web-padawan/awesome-lit
- Platform: GitHub lists
- Size: 3,630 stars (9 of last 15 pull requests merged, 36 open) and 1,739 stars (2026-11-16)
- Rules: pull request.
- Best way in: graphty-element in each list's components section.
- Priority: now (week 5).

**awesome-babylonjs**

- Link: https://github.com/Symbitic/awesome-babylonjs
- Platform: GitHub list
- Size: 359 stars (2026-11-16)
- Rules: pull request, low volume.
- Best way in: graphty-element, babylonjs-map and babylonjs-models.
- Priority: now (week 5).

**awesome-webgpu**

- Link: https://github.com/mikbry/awesome-webgpu
- Platform: GitHub list
- Size: 2,023 stars; 52 open pull requests, 8 of last 15 merged (2026-11-16)
- Rules: pull request; slow review.
- Best way in: webgpu-graph-algorithms. Expect a long wait.
- Priority: later.

**DevHunt**

- Link: https://devhunt.org
- Platform: launch directory
- Size: 705,115 visitors since launch; this week's top tools about 93-113 impressions (2026-11-16)
- Rules: weekly voting, login needed; whether free listings still exist is not stated.
- Best way in: list graphty-element for the backlink.
- Priority: later (one afternoon after launch).

**Changelog News**

- Link: https://changelog.com/news/submit
- Platform: newsletter
- Size: unknown
- Rules: open form; no commercial products, how-tos, tutorials or reader-hostile sites.
- Best way in: submit news of something that shipped (the launch, a release), not a tutorial; one
  paragraph on why developers will care.
- Priority: at launch (the week after).

**Console.dev**

- Link: https://console.dev/selection-criteria (submit: hello@console.dev)
- Platform: newsletter
- Size: unknown
- Rules: reviews 2-3 developer tools a week; the primary user must be a developer. A separate beta
  listing takes only pre-1.0 or beta-labeled releases "where developers are the primary user"; stable
  releases are not eligible.
- Best way in: pitch graphty-element (version 2.6.2, stable, built for developers) to the main review,
  with the 15-line embed example and the privacy angle. Do not pitch the app: its users are analysts.
- Priority: now (week 5).

**JavaScript Weekly, Frontend Focus, React Status (Cooperpress)**

- Link: https://cooperpress.com/publications (contact: https://cooperpress.com/contact)
- Platform: newsletters
- Size: JavaScript Weekly 170,000+; React Status nearly 40,000; Frontend Focus unpublished (2026-11-16)
- Rules: editor-curated; no public submission route found.
- Best way in: publish a good technical post first, then send the editors the link.
- Priority: at launch.

**Bytes**

- Link: https://bytes.dev
- Platform: newsletter (now published by Fireship)
- Size: not shown (unverified)
- Rules: no editorial submission route; sponsorship via sponsor@fireship.dev.
- Best way in: low odds; skip unless a big moment happens.
- Priority: later.

---

## 3. Network scientists, social network analysts and teachers (Gephi users)

**Bluesky network-science starter packs**

- Link: https://blueskystarterpack.com/network-science
- Platform: Bluesky
- Size: over 22 packs (page seen 2026-11)
- Rules: none beyond social norms.
- Best way in: follow and reply for weeks before posting. Never publish a map of a pack's members
  without asking the curator first and including only public accounts that agree. Curators: Nicholas Landry ("Network Science
  Software", the one to ask about joining once graphty is useful), Alejandro Espinosa-Rada ("Social
  Network Researchers"), Manlio De Domenico ("Complexity and Network Science", with the #NetworkScience
  and #ComplexSystems feeds), Sergi Valverde ("Complex Systems and Hypergraphs"), Kerstin Sailer (space
  syntax).
- Priority: now.

**vis.social**

- Link: https://vis.social/
- Platform: Mastodon
- Size: unknown
- Rules: joining asks for a statement of interest; AI images need content warnings (unverified).
- Best way in: release notes with alt-texted video. Gephi announced Gephi Lite v1.0 here (2025-10-09,
  unverified).
- Priority: now.

**SOCNET (INSNA mailing list)**

- Link: https://www.insna.org/socnet
- Platform: mailing list
- Size: "1,800" to "2,700+" users (both figures on INSNA's page, undated)
- Rules: INSNA's page says SOCNET is "available to all members of INSNA" and "costs nothing";
  membership is not shown as required to subscribe. Announcements are in scope; posts must be confirmed
  by replying OK.
- Best way in: subscribe by emailing listserv@lists.ufl.edu with "SUBSCRIBE SOCNET Your Name". If
  posting is refused, join INSNA. Send one announcement aimed at teaching (datasets, a lab handout,
  GraphML and Pajek import).
- Priority: now (week 10).

**INSNA monthly newsletter**

- Link: https://www.insna.org/news/insna-june-2026-newsletter-
- Platform: newsletter
- Size: unknown
- Rules: community news through its submission form; "In the Field" section.
- Best way in: submit graphty; later a short software note in INSNA's Connections journal.
- Priority: now (week 9).

**Sunbelt 2027 (INSNA)**

- Link: https://www.insna.org/events/sunbelt-2027-montreal
- Platform: conference, Montreal, June 21-26, 2027
- Size: unknown
- Rules: oral and poster proposals due Feb 1, 2027 on Whova. The workshop deadline (Nov 6, 2026) has
  passed.
- Best way in: a poster or talk, only if you will travel to Montreal (registration on the event page,
  plus flights and hotel); a half-day software workshop at Sunbelt 2028.
- Priority: now (submit by Feb 1, if you decide to go).

**NetSci 2027 and the NetSciEd satellite**

- Link: https://www.overleaf.com/latex/templates/netsci2027-abstract-template/gqryjjnvrczn
- Platform: conference
- Size: unknown
- Rules: abstract and satellite calls (dates not announced).
- Best way in: a NetSciEd talk on teaching networks with no install. Dresden, May 17-21, 2027
  (unverified; only an abstract template says so).
- Priority: later.

**NetSciX 2027**

- Link: https://easychair.org/cfp/netscix2027
- Platform: conference, Hong Kong, Jan 24-27, 2027
- Size: unknown
- Rules: call on EasyChair; deadline likely passed (unverified).
- Best way in: attend or watch; probably too soon to present.
- Priority: later.

**IC2S2 (Computational Social Science)**

- Link: https://dev.cmplxsys.w3.uvm.edu/ (2026 edition)
- Platform: conference with a tutorial day
- Size: unknown
- Rules: tutorial and abstract calls; 2027 location not found.
- Best way in: a tutorial on browser-based network analysis.
- Priority: later.

**awesome-network-analysis**

- Link: https://github.com/briatte/awesome-network-analysis
- Platform: GitHub list
- Size: about 4,150 stars; 11 of its last 15 closed pull requests merged, 9 open; last push 2026-08-20
- Rules: CONTRIBUTING.md follows the Awesome Manifesto: say why it is awesome, alphabetical, Title
  Case, US spelling, add your name to the copyright waiver; check the wiki's rejected-content page.
- Best way in: after outside users exist, one line in Software next to Gephi and Retina, and
  graphty-element under JavaScript libraries.
- Priority: later (after launch, once outside users exist).

**Complexity Digest**

- Link: https://comdig.cssociety.org/subscriptions/
- Platform: weekly newsletter
- Size: unknown
- Rules: no posting to the list; announcements go to the editor.
- Best way in: email the editor at launch.
- Priority: at launch.

**r/GraphTheory**

- Link: https://www.reddit.com/r/GraphTheory/
- Platform: Reddit
- Size: about 3,000 (approximate, 2026-11-08)
- Rules: (unverified)
- Best way in: algorithm visualizations (shortest paths, max flow) drawn in the browser; ask for testers.
- Priority: now.

**r/visualization**

- Link: https://www.reddit.com/r/visualization/
- Platform: Reddit
- Size: about 143,000 (approximate, 2026-11-05)
- Rules: (unverified)
- Best way in: process posts (how a layout or style choice reveals structure) and requests for critique
  of the styling UI.
- Priority: now.

**r/sociology**

- Link: https://www.reddit.com/r/sociology/
- Platform: Reddit
- Size: about 201,000 (approximate, 2026-11-14)
- Rules: (unverified)
- Best way in: a teaching angle: free social network analysis with no install.
- Priority: later.

**r/rstats**

- Link: https://www.reddit.com/r/rstats/
- Platform: Reddit
- Size: about 103,000 (approximate, 2026-09-30)
- Rules: (unverified)
- Best way in: a how-to: export from igraph to GraphML, open in graphty.
- Priority: later.

**Humanist Discussion Group (digital humanities)**

- Link: https://dhhumanist.org/
- Platform: moderated mailing list, sent as a daily digest
- Size: unknown
- Rules: membership is by application; every submission is moderated before it goes out. Whether
  software announcements are welcome is not stated.
- Best way in: apply, read a few weeks of digests, then send one short note on network analysis of
  letters, archives or citations with no install, aimed at teaching.
- Priority: now (apply in week 10).

**r/DigitalHumanities**

- Link: https://www.reddit.com/r/DigitalHumanities/
- Platform: Reddit
- Size: unknown
- Rules: (unverified; read the sidebar first)
- Best way in: a worked example on a humanities dataset (correspondence network, character network),
  asking for feedback.
- Priority: later (after launch).

**LinkedIn**

- Link: https://www.linkedin.com/
- Platform: professional network
- Size: n/a
- Rules: ordinary posting from your own profile; groups set their own rules.
- Best way in: for now, one launch post from your own profile with the video and a finding on a real
  dataset. The first personas gather more on Bluesky, mailing lists and forums. Once the later
  personas (fraud, supply-chain, marketing analysts) are in scope, post one finding a week and look for
  social-network-analysis or fraud-analytics groups, checking each group's activity first.
- Priority: at launch (one post), later (regular).

**Gephi community -- read only, do not market**

- Link: https://gephi.org/community
- Platform: Matrix (official); an unofficial Facebook group of about 10,000; a little-used WordPress
  forum; a developers' Slack
- Size: blog has 228 subscribers (2026-11)
- Rules: a competitor's own space.
- Best way in: do not advertise. Read for pain points; stay interoperable (GEXF).
- Priority: never for promotion.

---

## 4. Network biologists (Cytoscape users)

**Biostars**

- Link: https://www.biostars.org/
- Platform: Q&A forum
- Size: unknown (current)
- Rules: a "Tool" post type exists for announcing software; questions are for help (could not be checked
  live; unverified).
- Best way in: one "Tool" post written as a how-to (open a Cytoscape session or STRING / NDEx network in
  the browser), then honest answers to real questions. Read biostars.org/info/faq first. Before then,
  find the first biologist testers among people you know and among authors of Cytoscape and NDEx
  tutorials, emailed one at a time.
- Priority: now (week 8).

**Bioconductor support site**

- Link: https://support.bioconductor.org/
- Platform: Q&A forum
- Size: unknown
- Rules: (unverified)
- Best way in: answer RCy3 and network-sharing questions where graphty helps; disclose you made it.
- Priority: later.

**r/bioinformatics -- do not self-promote**

- Link: https://www.reddit.com/r/bioinformatics/
- Platform: Reddit
- Size: about 168,000 (approximate, 2026-11-15)
- Rules: posts promoting software you built are removed (mirrored sidebar, unverified live).
- Best way in: message the moderators first, or only answer questions. Let users or tutorials carry it.
- Priority: later.

**Cytoscape help desk -- read only**

- Link: https://groups.google.com/g/cytoscape-helpdesk
- Platform: Google Group
- Size: unknown
- Rules: support for Cytoscape, not for promotion.
- Best way in: read for pain points (sharing on the web, large networks). Do not advertise.
- Priority: never for promotion.

**Awesome-Bioinformatics**

- Link: https://github.com/danielecook/Awesome-Bioinformatics
- Platform: GitHub list
- Size: 4,370 stars (2026-11-16)
- Rules: pull request (inclusion rules unverified).
- Best way in: the app, pitched on Cytoscape session, CX/CX2, XGMML and OBO import.
- Priority: later.

**ISMB/ECCB 2027**

- Link: https://www.iscb.org/ismbeccb2027
- Platform: conference, Copenhagen, July 18-22, 2027 (hybrid)
- Size: unknown
- Rules: tutorial and poster calls (deadlines unverified).
- Best way in: a tutorial or poster on browser-based network biology that reads Cytoscape and NDEx files.
- Priority: later (watch for the call).

**Nucleic Acids Research web-server issue**

- Link: https://academic.oup.com/nar/pages/submission_webserver
- Platform: journal (annual issue)
- Size: 72 web servers in the 2025 (23rd) issue
- Rules: peer review; tools that require login are not accepted, except for sensitive human data
  (https://pmc.ncbi.nlm.nih.gov/articles/PMC12230694/). Proposals are accepted at any time (year-round
  from November 2026); the manuscript is due two months after the approval email.
- Best way in: a paper on the biology workflow; Cytoscape Web did this in 2025.
- Priority: later.

---

## 5. Data visualization practitioners and data journalists

**Data Visualization Society Slack and Nightingale**

- Links: https://www.datavisualizationsociety.org/ ; https://nightingaledvs.com/article-submission/
- Platform: Slack and online magazine
- Size: Slack 14,000+ (undated, from a mirror; unverified); 19,000+ members (2021)
- Rules: free membership; #share-critique for work in progress, #share-showcase for finished work,
  #topic-tools for tool questions. Nightingale pitches go to nightingale@datavisualizationsociety.org
  with a Google Doc; honorarium $50, a magazine copy, or a donation to DVS.
- Best way in: post graphty-made network pictures for critique; later pitch an article on when 3D
  helps network visualization.
- Priority: now (critique), later (article).

**r/dataisbeautiful**

- Link: https://www.reddit.com/r/dataisbeautiful/
- Platform: Reddit
- Size: about 21.9 million (approximate, 2026-11-13)
- Rules: your own work needs [OC] in the title; name a specific data source and the tool in the first
  comment; link to the page with the visual. It banned Flourish-made visuals (2020 or earlier) and bar
  chart races (2019) once they flooded it. Self-promotion allowed if about 90% of your activity is
  organic (2017 moderator comment).
- Best way in: never post the tool. Post a striking "map of X" made in graphty, with "Tools: graphty"
  in the comment. At most once a month.
- Priority: at launch and later.

**Bluesky Data Viz Feed**

- Link: https://docs.google.com/forms/d/e/1FAIpQLSeozPafVhGE8_CS5AdMPe_SnftRkr20YNz4m_sKxfXtudoPEQ/viewform
- Platform: Bluesky feed, curated by hand through a form
- Size: unknown
- Rules: hand-curated list (feed status unverified).
- Best way in: apply to be listed; post short videos with #dataviz.
- Priority: now.

**Data Vis Dispatch (Datawrapper)**

- Link: https://www.datawrapper.de/blog/category/data-vis-dispatch
- Platform: weekly roundup
- Size: unknown (200th edition July 2025)
- Rules: only new visualizations from the last seven days; tips to hello@datawrapper.de.
- Best way in: send a newly published network story made in graphty, not the app.
- Priority: later.

**Data Is Plural**

- Link: https://www.data-is-plural.com/
- Platform: weekly dataset newsletter
- Size: unknown
- Rules: datasets only (free, bulk download, documented, open format, licensed); suggestions to
  jsvine@gmail.com. Newest edition Aug 27, 2025, so it may be on hiatus.
- Best way in: only if graphty publishes a genuinely new open network dataset.
- Priority: later (low).

**Data Elixir**

- Link: https://dataelixir.com/ (contact page)
- Platform: weekly newsletter
- Size: 45,000+ (self-reported, 2026-11-16)
- Rules: curated; also sells sponsorships (rates unknown).
- Best way in: a short note with a visual example of community detection on a real dataset.
- Priority: at launch.

**GIJC27 (Global Investigative Journalism Conference)**

- Link: https://gijn.org/stories/gijc27-website-conference-dates-released/
- Platform: conference, Rotterdam, Oct 20-23, 2027 (pre-conference day Oct 19)
- Size: unknown
- Rules: session ideas due Jan 17, 2027 (confirmed on GIJN's translated pages; the main pages blocked
  reading).
- Best way in: propose a session on link analysis for sensitive data with nothing uploaded. GIJC23
  taught Gephi and NodeXL. Journalists and OSINT analysts are a later persona, so submit only if you
  commit to travel to Rotterdam in October 2027.
- Priority: later, unless you decide to go (then submit by Jan 17).

**NICAR 2027 (IRE)**

- Link: https://www.ire.org/training/conferences/
- Platform: conference, Denver, March 11-14, 2027
- Size: unknown
- Rules: IRE membership required to attend; speaker call not found (unverified).
- Best way in: propose a hands-on network analysis session or an IRE tipsheet.
- Priority: later.

---

## 6. OSINT, security and fraud analysts (later persona)

**r/OSINT**

- Link: https://www.reddit.com/r/OSINT/
- Platform: Reddit
- Size: about 256,000 (approximate, 2026-11-03)
- Rules (moderator post, about 2025-04-10, seen via mirrors): only completely free tools; human voice,
  no AI-generated code or text; no tools that search breach data; reportedly a public repository link,
  listed APIs and a demo video are expected (unverified).
- Best way in: a human-written walkthrough of an investigation workflow (entity CSV, betweenness to
  find brokers, nothing leaves the machine) with a demo video. Risk of removal over the AI rule; ask
  the moderators first.
- Priority: later.

**awesome-osint ("Infographics and Data Visualization")**

- Link: https://github.com/jivoi/awesome-osint
- Platform: GitHub list
- Size: 31,150 stars; 3 of last 15 pull requests merged (2026-11-16)
- Rules: pull request; selective.
- Best way in: the app as a no-install, local-only link-analysis viewer.
- Priority: later.

**Trace Labs Discord**

- Link: https://discord.com/servers/trace-labs-808030986276569118
- Platform: Discord
- Size: 31,389 members (2026-11-16)
- Rules: unknown.
- Best way in: contribute a link-analysis how-to for its Search Party events, not an announcement.
- Priority: later.

**Bellingcat Discord and Online Investigations Toolkit**

- Links: https://bellingcat.gitbook.io/toolkit
- Platform: Discord and GitBook
- Size: Discord about 15,000, about 150 monthly active (end of 2022; dated)
- Rules: toolkit entries are checked by staff. There is no public route for suggesting a tool; the
  toolkit email is for long-term volunteer writers only.
- Best way in: a Bellingcat hackathon or Tech Fellowship, or volunteering as a toolkit writer.
- Priority: later.

**BloodHound community Slack and OpenGraph library**

- Link: https://bloodhound.specterops.io/opengraph/library
- Platform: Slack and GitHub
- Size: Slack 12,000+ (Aug 2023)
- Rules: listings requested through a "Library Change" issue on the BloodHound docs repository; an
  "OpenGraph Tools" section fits a viewer.
- Best way in: build a BloodHound OpenGraph JSON importer first, get listed, then share in Slack.
- Priority: later (needs the importer).

**Filigran OpenCTI Slack**

- Link: https://filigran.io/community/
- Platform: Slack
- Size: 7,000+ (2026)
- Rules: #community-spotlight is for member how-tos and videos.
- Best way in: a STIX import demo in #community-spotlight, once STIX import exists.
- Priority: later (needs the importer).

**r/cybersecurity**

- Link: https://www.reddit.com/r/cybersecurity/
- Platform: Reddit
- Size: about 1.6 million (approximate, 2026-11-16)
- Rules: (unverified)
- Best way in: answers about attack-path and log-relationship graphs; one use-case write-up.
- Priority: later.

**Security and fraud conferences**

- SANS CTI Summit 2027 (Feb 1-2, 2027, Alexandria VA): call closed Oct 26, 2026; attend only.
  https://www.sans.org/cyber-security-training-events/cyber-threat-intelligence-summit-2027
- SO-CON 2027 (April 26 - May 1, 2027, Arlington VA): call closed Nov 15, 2026.
  https://sessionize.com/so-con-2027
- ACFE Global Fraud Conference (July 11-16, 2027, Philadelphia and virtual): no speaker call found.
  https://fraudconference.com/
- Priority: later (aim at the 2028 calls).

---

## 7. Knowledge-graph and graph-database engineers

**Neo4j Community forum**

- Link: https://community.neo4j.com/
- Platform: Discourse forum
- Size: about 15k (estimate, unverified)
- Rules: could not be read (unverified).
- Best way in: answer "visualize without a database" threads
  (https://community.neo4j.com/t/how-to-visualize-graph-without-saving-nodes-in-db/46028) with a Neo4j
  CSV how-to. Bloom is free with Desktop on a local database and with AuraDB Free; the real gap is
  self-hosted remote servers, which need a Bloom license.
- Priority: now (answers).

**Neo4j Discord**

- Link: https://discordbotlist.com/servers/neo4j
- Platform: Discord
- Size: about 10,229 (listing snapshot, unverified)
- Rules: (unverified)
- Best way in: share the Neo4j CSV how-to once it exists.
- Priority: later.

**GraphGeeks**

- Link: https://www.graphgeeks.org/
- Platform: Discord and events
- Size: 600+ Discord members, 1,400 event participants (2024-2025)
- Rules: community-run (unverified).
- Best way in: ask for early feedback; offer a talk at a session.
- Priority: now.

**r/KnowledgeGraph and r/neo4j**

- Links: https://www.reddit.com/r/KnowledgeGraph/ ; https://www.reddit.com/r/neo4j/
- Platform: Reddit
- Size: about 6,000 each (approximate, 2026-10-27 and 2026-11-14)
- Rules: (unverified)
- Best way in: ask directly for feedback users; show the Neo4j CSV and OBO import.
- Priority: now.

**awesome-knowledge-graph**

- Link: https://github.com/totogo/awesome-knowledge-graph
- Platform: GitHub list
- Size: 1,909 stars (2026-11-16)
- Rules: pull request (unverified).
- Best way in: pitch the Neo4j CSV and SPARQL sources once they settle.
- Priority: later.

**Knowledge Graph Conference 2027**

- Link: https://www.knowledgegraph.tech
- Platform: conference, Bryant Park NYC, May 3-7, 2027 (workshops May 3-4)
- Size: unknown
- Rules: call for speakers on its site.
- Best way in: a talk on looking at knowledge graphs in the browser with nothing uploaded.
- Priority: later.

**NODES (Neo4j online conference)**

- Link: https://neo4j.com/blog/graph-database/nodes-2026-coming-up-submit-your-talk/
- Platform: free 24-hour online conference
- Size: unknown
- Rules: the 2026 call closed June 15; expect the 2027 call in spring.
- Best way in: "visualize your Neo4j export in the browser, no server".
- Priority: later.

**Connected Data London**

- Link: https://aimagazine.com/events/connected-data-london
- Platform: conference
- Size: unknown
- Rules: call for the 2027 edition not yet open.
- Priority: later.

**The Weekly Edge (gdotv)**

- Link: https://gdotv.com/blog/
- Platform: newsletter
- Size: unknown
- Rules: a nomination email could not be confirmed, and the newest issue is from July 2026; contact
  support@gdotv.com to ask.
- Priority: later (low).

**GraphStuff.FM (Neo4j podcast)**

- Link: https://podcasts.apple.com/podcast/id1557747094
- Platform: podcast
- Size: unknown
- Rules: listed as accepting guests (unverified); no pitch process found.
- Best way in: after launch, pitch an episode on browser-side Neo4j visualization.
- Priority: later.

**W3C semantic-web mailing list**

- Link: https://lists.w3.org/Archives/Public/semantic-web/
- Platform: mailing list
- Size: unknown
- Rules: announcements are common.
- Best way in: only once RDF import exists.
- Priority: later.

---

## 8. Knowledge workers with large note graphs

**Obsidian community plugins and forum**

- Links: https://community.obsidian.md/ ; https://forum.obsidian.md/
- Platform: plugin directory and Discourse forum
- Size: top graph plugins: Extended Graph about 85k downloads, 3D Graph about 82k, New 3D Graph about
  30k (community-plugin-stats.json, 2026-11-16). The built-in graph freezes on very large vaults
  (130k notes; reply on 2025-10-24 says this is current behavior).
- Rules: plugins are submitted at community.obsidian.md with an Obsidian account and pass an automated
  review; the plugin id must not contain "obsidian"; the forum's "Share & showcase" category is for
  finished plugins.
- Best way in: an Obsidian plugin built on graphty-element (3D vault graph, community colors), then a
  "Share & showcase" thread.
- Priority: later (needs the plugin).

**r/ObsidianMD and r/Zettelkasten**

- Links: https://www.reddit.com/r/ObsidianMD/ ; https://www.reddit.com/r/Zettelkasten/
- Platform: Reddit
- Size: about 379,000 (2026-11-08) and about 41,000 (2026-11-04), approximate
- Rules: (unverified)
- Best way in: once the plugin exists, show a vault's link graph with communities.
- Priority: later.

---

## 9. Data scientists in notebooks and other later audiences

**Jupyter / Python (PyPI)**

- Link: https://pypistats.org/packages/pyvis
- Platform: PyPI
- Size: pyvis about 468k downloads a week (2026-11-16; download counts, not users)
- Rules: n/a
- Best way in: a pip-installable widget built on graphty-element that takes a NetworkX graph and opens
  it in graphty.app with no API key.
- Priority: later (needs the widget).

**r/datascience**

- Link: https://www.reddit.com/r/datascience/
- Platform: Reddit
- Size: about 2.8 million (approximate, 2026-11-12)
- Rules: 9:1 self-promotion limit.
- Best way in: comments only; answer network-analysis questions.
- Priority: later.

**r/Python**

- Link: https://www.reddit.com/r/Python/
- Platform: Reddit
- Size: about 1.5 million (approximate, 2026-11-16)
- Rules: Showcase posts use "What My Project Does / Target Audience / Comparison" sections.
- Best way in: only with the Jupyter widget.
- Priority: later.

**r/selfhosted**

- Link: https://www.reddit.com/r/selfhosted/
- Platform: Reddit
- Size: about 871,000 (approximate, 2026-11-16)
- Rules: new projects go in a New Project Megathread; moderators ask for openness about AI involvement.
  A reported Friday-only rule could not be confirmed.
- Best way in: only if graphty ships a one-command self-host bundle.
- Priority: later.

**r/gis**

- Link: https://www.reddit.com/r/gis/
- Platform: Reddit
- Size: about 154,000 (approximate, 2026-11-09)
- Rules: (unverified)
- Best way in: once map layouts ship, networks drawn over a map.
- Priority: later.

**r/LocalLLaMA**

- Link: https://www.reddit.com/r/LocalLLaMA/
- Platform: Reddit
- Size: about 877,000 (approximate, 2026-11-16)
- Rules: (unverified)
- Best way in: only when the in-browser AI assistant is on in production.
- Priority: later.

**Data Engineering Podcast; Data Stories**

- Links: https://dataengineeringpodcast.com/ ; Data Stories (Bertini and Stefaner; use the show's own
  feed)
- Platform: podcasts
- Size: unknown
- Rules: no pitch process confirmed; the Data Engineering Podcast favors open source.
- Best way in: after launch, pitch the open-source library stack, or a conversation on when 3D network
  views help.
- Priority: later.

---

## 10. Directories and comparison sites (search, not community)

**AlternativeTo**

- Links: https://alternativeto.net/software/cytoscape/ ; https://alternativeto.net/software/kumu/ ;
  https://alternativeto.net/software/gephi/ ; https://alternativeto.net/software/yed/
- Platform: directory
- Size: Cytoscape page 17 alternatives, top one 61 likes, rest 11 or fewer; Gephi page 50+ alternatives
  led by yEd 446, OmniGraffle 188, PlantUML 121, Graphviz 74, Tableau 66 (2026-11-16). graphty, Gephi
  Lite and Cytoscape Web are not listed.
- Rules: anyone can add an app and its alternatives; likes come from users.
- Best way in: list graphty on the Cytoscape and Kumu pages first (thin competition), then Gephi, yEd,
  Graph Commons and NodeXL. Describe the network-analysis use, not diagramming. Ask testers to like it
  only if they used it.
- Priority: now (week 5).

**SaaSHub**

- Link: https://www.saashub.com/submit
- Platform: directory
- Size: unknown
- Rules: free; verify the product first; also offers a free list of 110 submission sites.
- Best way in: list against Gephi, Cytoscape and Kumu; use the 110-site list for one afternoon of
  backlink work.
- Priority: now (week 5).

**OpenAlternative**

- Link: https://openalternative.co/submit
- Platform: directory
- Size: 9K newsletter subscribers (site, 2026-11-16)
- Rules: free queue with no stated wait; paid fast lanes $97, $137 and $197 a month.
- Best way in: the free listing, as an open-source alternative to Kumu, Neo4j Bloom and Linkurious.
- Priority: now (week 5).

**Uneed, Microlaunch, Peerlist, Fazier**

- Links: https://www.uneed.best ; https://microlaunch.net ; https://peerlist.io ; https://fazier.com
- Platform: launch directories
- Size: Peerlist claims about 80K Launchpad impressions a week (vendor); one #1 launch reported about 90
  clicks.
- Rules: Uneed free queue or $29.99 to skip; Microlaunch free queue or $49 (third-party); Peerlist
  weekly from Mondays, needs a profile; Fazier's free tier reportedly requires a badge on your site
  (third-party).
- Best way in: free queues only, as backlink work. Skip Fazier if it needs a badge in the app.
- Priority: later (one afternoon after launch).

**BetaList -- skip**

- Link: https://betalist.com/faq
- Rules: every submission is paid (refunded if not selected); built for pre-launch email capture.
- Priority: never.

**Graph-tool roundups**

- Links: https://neo4j.com/blog/developer/neo4j-graph-visualization-tools/ ;
  https://www.guideflow.com/blog/graph-visualization-tools ; https://gitnux.org/best/graph-visualization-software/
- Platform: listicles that rank for "best graph visualization tools"
- Size: n/a
- Rules: editorial.
- Best way in: after launch, write to each author with a one-paragraph case for inclusion (for Neo4j's
  list: the Neo4j CSV import).
- Priority: later.

**Wikipedia "Social network analysis software"**

- Link: https://en.wikipedia.org/wiki/Social_network_analysis_software
- Rules: lists only desktop tools and packages; an entry without independent sources is likely to be
  reverted.
- Best way in: only after a paper or press coverage exists, and preferably added by someone else.
- Priority: later.

---

## 11. Competitor communities -- read, never market

- Gephi: Matrix room, Facebook group, forum (see section 3).
- Cytoscape: help desk Google Group (see section 4).
- Graphistry: graphistry-community Slack (https://pygraphistry.readthedocs.io/en/latest/support.html).
- Cosmograph: Discord (https://github.com/cosmograph-org).

Use them to learn what users struggle with. Posting graphty there would be treated as spam and would
burn goodwill with the very people the launch plan wants to win.
