# Graphty app feature coverage

This map answers one question for every user need found in the [user research](../README.md): can a person using the
graphty app do it? It joins the research communities, the Designloom personas and workflows
(`design/designloom/`) and the 487 capabilities those workflows require, and records for each capability
what the app offers, where in the UI, how to test it and what is still missing. The question is always what a user of
the app can do: something graphty-element or the algorithm, layout and file packages can do, but which no app control
reaches, counts as element-only.

## What the map assumes

The app as on master on 2026-11-28, with every experiment switched on (`?features=all`) and the open feature pull
requests treated as merged:

- cosmograph -- Cosmograph-inspired batched rendering, long-edge fade and blending in the Style tab's Line section (issue #3247). graphty/src/workspace/features.ts
- file-styles -- read a file's styles on load, write styles into exported files, style settings for other programs' files (issue #706)
- source-steps -- a second source arrives staged in the Sources list instead of opening the join screen (issue #9152 / #8928)
- source-references -- Save as keeps each data source as a copy or a reference (issue #8813)
- PR 10588 origin/feat/10585-chart-replaces-shape -- a node chart can replace the node's shape (graphty-element)
- PR 10531 origin/feat/310-distance-statistics -- eccentricity, diameter, radius, average path length (algorithms)
- PR 10427 origin/fix/join-workspace-feedback -- join workspace renames cards, clearer options (graphty)
- PR 10393 origin/fix/join-workspace-matches-data-workspace -- join workspace uses selection workspace cards; every loaded source drawn (graphty)
- PR 10284 origin/fix/10208-filters-per-source -- filters listed per data source (graphty)
- PR 7325 origin/fix/6812-every-style-has-a-control -- every graphty-element style has a Style panel control (graphty)
- PR 7799 origin/feat/7786-gazetteer-package -- place names for the location map as @graphty/gazetteer
- PR 1677 origin/major/graphty-element-group -- bound labels, Web Crypto AI keys, one weight rule, world-unit edges

The app's AI Assistant counts as an app control: its tools reach some graphty-element features no form draws. It needs
a cloud provider key and sends the conversation and tool results to that provider, so capabilities that only the
assistant reaches are marked `assistant`, and a workflow that requires local-only processing is scored without them.

## Glossary

| Word                                      | Meaning                                                                                                                                                                                                                                                                                                         |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tier A persona                            | A persona the requirements are written for first: graph work is core to the job, the app can close the gap, and the population is large, or medium and working with graphs daily or weekly ([persona index](../population-to-designloom-persona-index.md), tier rule). Every other persona is Tier B.           |
| Tier A population                         | A roster persona with Tier A. Variant persona files inherit their roster persona's tier, so counts here are of distinct roster personas.                                                                                                                                                                        |
| Facet, none                               | Tiers of persona files outside the roster: `facet` (publication-figure-author, a part of every research persona) and `none` (deferred and out-of-scope files).                                                                                                                                                  |
| In scope, deferred, out of scope, retired | A persona's or workflow's scope. Deferred: a population put off for now; out of scope: a population whose graph work needs something outside a graph tool (a simulation solver, a GIS engine, a disassembler); retired: a workflow withdrawn. Only in-scope workflows count toward persona and community means. |
| Must, Should, Could                       | A requirement's priority from the research: needed for the workflow, wanted, nice to have.                                                                                                                                                                                                                      |
| Library parity                            | A requirement that other graph libraries and tools meet, recorded so the app is not behind them; not tied to one workflow.                                                                                                                                                                                      |
| Blocking capability                       | A workflow's first step or deliverable; while it is missing or element-only (without the assistant), the workflow cannot start. Set for a reviewed list of workflows in rollup.mjs.                                                                                                                             |
| Out of app scope                          | A property of graphty-element for embedding developers that an app user has no part in. Listed, never counted.                                                                                                                                                                                                  |

## Status definitions

| Status       | Meaning                                                                                                                                                                                                                              |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| have         | Every Must requirement (every requirement, when there is no Must) is met from the app UI. Other requirements may still be unmet; those gaps are listed in [missing-features.md](missing-features.md) as "have, with remaining gaps". |
| partial      | Some requirement is met or partly met from the app; the gap column says what is not reachable.                                                                                                                                       |
| element-only | Nothing is reachable from the app, but graphty-element or another package does at least one requirement.                                                                                                                             |
| missing      | Nothing in the app or the packages does any requirement.                                                                                                                                                                             |

A capability's status follows from its requirement rows by these rules; rollup.mjs checks every capability and records
an exception only with a reason (pattern-search: its partial rows are credited for Every route, not a pattern search).

A workflow's coverage gives each required capability a weight: have 1; partial the share of its Must requirements met
(have 1, partial half; all its requirements when it has no Must); element-only and missing 0. Coverage is the mean
weight. Classes: supported (all have), mostly (75% or more), partly (25% or more), unsupported (under 25%), and cannot
start, which overrides the others when a blocking capability is missing or element-only. A persona's and a community's
coverage is the mean coverage of their in-scope workflows, put in the same classes.

## Headline counts

Capabilities by status (2 more are out of app scope: embedded-host-view, framework-neutral-embedding):

| Status       | Capabilities |
| ------------ | ------------ |
| have         | 21           |
| partial      | 291          |
| element-only | 9            |
| missing      | 164          |

Requirements by priority and status:

| Priority       | have | partial | element-only | missing | Total |
| -------------- | ---- | ------- | ------------ | ------- | ----- |
| Must           | 160  | 404     | 24           | 249     | 837   |
| Could          | 0    | 6       | 0            | 8       | 14    |
| Library parity | 161  | 131     | 17           | 136     | 445   |
| Should         | 26   | 115     | 8            | 166     | 315   |

Workflows by class (474 scored, 2 retired not scored):

| Class           | In scope | Deferred | Out of scope |
| --------------- | -------- | -------- | ------------ |
| supported       | 0        | 0        | 0            |
| mostly          | 0        | 0        | 0            |
| partly          | 440      | 13       | 6            |
| unsupported     | 0        | 0        | 0            |
| cannot start    | 15       | 0        | 0            |
| no requirements | 0        | 0        | 0            |

In-scope Tier A populations (16, from 81 persona files; the embedding developers are not
scored) and communities (38 scored, 1 not) by mean
coverage of their in-scope workflows:

| Class           | Tier A populations | Communities |
| --------------- | ------------------ | ----------- |
| supported       | 0                  | 0           |
| mostly          | 0                  | 0           |
| partly          | 16                 | 38          |
| unsupported     | 0                  | 0           |
| cannot start    | 0                  | 0           |
| no requirements | 0                  | 0           |

Mean in-scope workflow coverage: 54% (54% without the
assistant). In-scope workflows range from 27% to 74%, and scored
communities from 40% to 62%. No in-scope workflow can be finished in the app (none is supported or mostly); 303 of
455 need at least one capability that is missing or not reachable from the app, and
15 cannot start because a blocking capability is missing.

## The ten widest missing capabilities

Missing or element-only capabilities ranked by how many in-scope workflows require them.

| Capability                                                                   | Status       | In-scope workflows | Tier A populations | Communities | Gap                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ---------------------------------------------------------------------------- | ------------ | ------------------ | ------------------ | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| pattern-search -- Subgraph Pattern Search                                    | missing      | 25                 | 7                  | 15          | The whole pattern search: a pattern editor with typed, directed, attribute-constrained placeholders and bounded or time-ordered steps; typed metapath counts; saved parameterized templates and shipped typologies (fan-in, fan-out, cycles); match count and cap reported first; match list, highlight, ranking; and motif significance. Nearby: Every route lists bounded simple paths between two selected nodes. |
| network-collection-small-multiples -- Network Collections as Small Multiples | missing      | 23                 | 2                  | 10          | No small-multiples view of many networks or time windows with shared positions and scales, and no per-network metric comparison or difference view.                                                                                                                                                                                                                                                                  |
| matrix-view -- Sortable adjacency matrix view                                | missing      | 21                 | 4                  | 10          | An adjacency (DSM) matrix view reordered by attribute, module or cluster, with block outlines, signed-weight color, click for path and selection linked to the node-link view, exportable as a figure.                                                                                                                                                                                                               |
| graph-diff -- Graph Version Diff                                             | element-only | 18                 | 7                  | 8           | Surface the element's compare join in the join workspace (an element feature the app never reaches); beyond it, edge and path comparison, metric deltas, moved or reparented nodes, and synchronized side-by-side navigation exist nowhere.                                                                                                                                                                          |
| overview-minimap -- Overview Minimap                                         | element-only | 12                 | 6                  | 9           | The app has no minimap toggle or inset; graphty-element's minimap (with viewport rectangle, click-to-jump and keyboard access) is never switched on.                                                                                                                                                                                                                                                                 |
| identifier-mapping -- Identifier mapping and disambiguation                  | missing      | 12                 | 3                  | 3           | An identifier mapping step (namespaces, species filter, match/unmatched/duplicate counts with the unmatched listed), Excel date-mangled symbol detection, and genome-release id conversion with a changed count.                                                                                                                                                                                                     |
| measurement-robustness -- Measurement Robustness                             | missing      | 10                 | 2                  | 4           | No robustness panel: subsampling with spread and rank correlation, random edge removal or addition, threshold, database or resolution sweeps, rerun spread for non-deterministic methods, and a clustering tree across resolutions.                                                                                                                                                                                  |
| bibliographic-record-import -- Bibliographic, patent and grant record import | missing      | 10                 | 1                  | 2           | No reader for Web of Science, Scopus, Dimensions, Lens, PubMed, RIS, BibTeX or OpenAlex, no many-file corpus load (the Data page takes at most two files) and no DOI/title deduplication. A raw-count co-authorship or co-occurrence projection exists through the source-steps join from a tab-delimited table; fractional counting and coupling do not.                                                            |
| tree-import-and-axes -- Phylogenetic Tree Import and Axis Switching          | missing      | 10                 | 1                  | 3           | Tree readers and tree layouts with switchable time and divergence axes, re-rooting and branch annotations.                                                                                                                                                                                                                                                                                                           |
| process-map-derivation -- Process Map Derivation                             | missing      | 9                  | 1                  | 1           | Read an event log (CSV or XES), choose case id, activity and timestamp columns, build the directly-follows graph with start and end nodes, frequency and duration on nodes and edges, and rebuild it from the filtered events on every filter or threshold change.                                                                                                                                                   |

## Files

| File                                                 | What it holds                                                                                                                             |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| [capabilities.md](capabilities.md)                   | Every capability by category: status, availability, what the app does, the gap.                                                           |
| [workflows.md](workflows.md)                         | Every workflow: personas, class, coverage (with and without the assistant), blocking capabilities and what it lacks.                      |
| [communities.md](communities.md)                     | Each research community: personas with tier, scope and coverage inside the community, workflow classes, most-needed missing capabilities. |
| [have-features.md](have-features.md)                 | Every have and partial capability by the app area its UI path starts from, with UI path, test sketch and existing tests.                  |
| [missing-features.md](missing-features.md)           | Every capability with a gap (including have ones with remaining gaps), with who needs it and the raw counts.                              |
| [element-feature-gaps.md](element-feature-gaps.md)   | Every graphty-element feature checked against the app, and the 262 missing or partial ones ranked major, moderate and minor.              |
| [capability-coverage.json](capability-coverage.json) | All of the above in one machine-readable file, with requirement-level evidence.                                                           |
| [inventory/](inventory/)                             | The surveys of the app's code and tests that are the evidence for each have claim.                                                        |

## How the two follow-on jobs use it

Acceptance tests start from [have-features.md](have-features.md): each row names the UI path a test should drive and
a sketch of what it should assert, and rows marked "NO REAL-BROWSER TEST" have no test that drives the app in a real
browser today (some have unit tests). [inventory/existing-tests.md](inventory/existing-tests.md) describes the test
harnesses a new Playwright test should reuse.

Prioritization starts from [missing-features.md](missing-features.md): for each gap, including the remaining gaps of
have capabilities, it gives the communities, Tier A populations and in-scope workflows that need it, and it lists the
wiring jobs where graphty-element already does the work.

## Shared steps and workflow plans

The workflow acceptance tests do not repeat common work in every workflow. Steps many workflows share (opening a file or a
sample, running an algorithm, applying a layout, binding a style, adding a filter, exporting) are each proven once through
the real UI in a shared-step test. A workflow test then starts from that state set up directly through graphty-element's
public API, walks only the steps specific to the workflow, and checks its deliverable. Steps the app cannot do yet stay in
each plan as pending, with the reason.

- [acceptance/common-functionality.md](acceptance/common-functionality.md): the shared steps, how each is proven once, and
  how a workflow test prepares the same state without the UI (`acceptance/common.json` holds the same for scripts).
- [acceptance/workflow-plans.md](acceptance/workflow-plans.md): the plan for every workflow, with counts and one row per
  in-scope workflow (`acceptance/workflow-plans/batch-*.json` holds the full plans).
