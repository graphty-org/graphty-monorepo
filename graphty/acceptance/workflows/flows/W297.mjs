/**
 * W297 Bibliographic Export to Co-Authorship or Co-Occurrence Map: a bibliography's author lists
 * become a co-authorship map: one node per author, one spelling merged, authors joined when they
 * share a paper (a 12-author paper over the cap of 10 joins no one), authors with fewer than two
 * papers filtered out (pending), Louvain communities colored, and the settings recorded in the recipe. Every
 * step is shared, so the test is the prepared state and the deliverable check.
 * Data: fixtures/papers.csv (8 papers; authors ";"-separated; "Ruiz, Ana" is "Ana Ruiz" written the
 * other way; "Mega survey" has 12 authors). (The plan says 9 people and a 12-author paper, which
 * cannot both hold; the fixture has 12 people, all on the 12-author paper.)
 *
 * The split and the projection are graphty-element's source steps (s.data.extract, a draft's link),
 * which the app offers only with the source-steps experiment, so this test prepares them only in a
 * run with `--features source-steps`; in a run without it they are reported pending and the test
 * checks only the table it opened.
 * Filtering to authors with at least two papers is pending: no filter rule counts an author's papers
 * after the split (the degree rule counts co-author edges too and takes no edge type; the expression
 * language has no length function), so the checks read every author.
 * Merging the two spellings is pending: graphty-element refuses mergeNodes under that experiment
 * (graphty-element/src/session/data.ts), so "Ruiz, Ana" stays a node of its own in the checks.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-10.json, W297.
 */
import assert from "node:assert/strict";

import { run } from "../fixtures/prepared-state.mjs";

// The experiments this run opened the app with (run.mjs passes --features to every browser it starts).
const FEATURES = process.argv.includes("--features") ? process.argv[process.argv.indexOf("--features") + 1] : "";
const SOURCE_STEPS = FEATURES.split(",").includes("source-steps");

// papers per author, without the 12-author paper (over the cap); "Ruiz, Ana" stays a node of its own
// (the merge is pending)
const PAPERS = {
    "Ana Ruiz": ["Ties that bind", "Weak links", "Hubs"],
    "Ruiz, Ana": ["Brokers"],
    "Bo Chen": ["Ties that bind", "Weak links", "Brokers"],
    "Cy Dorn": ["Weak links", "Bridges"],
    "Di Fox": ["Bridges", "Small worlds"],
    "Ed Gray": ["Small worlds", "Hubs"],
    "Fay Hu": ["Cliques"],
    "Gus Ito": ["Cliques"],
    "Hal Jo": ["Brokers"],
};
const map = {
    "co-authorship weights equal shared papers, the 12-author paper adding none": async (g) => {
        const edges = await g.session((s) =>
            s.data
                .edges()
                .filter(
                    (e) => s.data.typeOf("node", e.source) === "author" && s.data.typeOf("node", e.target) === "author",
                )
                .map((e) => [String(e.source), String(e.target), e.shared]),
        );
        const expected = {};
        const names = Object.keys(PAPERS);
        for (const [i, a] of names.entries())
            for (const b of names.slice(i + 1)) {
                const both = PAPERS[a].filter((x) => PAPERS[b].includes(x)).length;
                if (both > 0) expected[[a, b].sort().join("|")] = both;
            }
        assert.deepEqual(Object.fromEntries(edges.map(([a, b, n]) => [[a, b].sort().join("|"), n])), expected);
    },
    "Louvain gives every shown author a community color": async (g) => {
        const missing = await g.session((s) => {
            const result = s.results.get("louvain");
            return s.data
                .nodes({ scope: "visible" })
                .filter((n) => result?.node(n.id)?.community === undefined && result?.node(n.id)?.value === undefined)
                .map((n) => n.id);
        });
        assert.deepEqual(missing, []);
    },
    "the recipe names the split and the cap": async (g) => {
        const recipe = JSON.stringify(await g.session((s) => s.recipe()));
        assert.match(recipe, /authors/);
        assert.match(recipe, /maxShared[^0-9]*10/);
    },
};

export default {
    id: "W297",
    name: "Bibliographic Export to Co-Authorship or Co-Occurrence Map",
    data: "fixtures/papers.csv (title, authors ;-separated, year)",

    async prepare(p) {
        // open-a-csv-file
        await p.openFile("papers.csv");
        if (!SOURCE_STEPS) return;
        await p.session(async (s) => {
            const key = s.data.sources()[0].key;
            // split-a-multi-value-column: one author node per name, carrying the paper's title
            await s.data.extract(key, {
                column: "authors",
                split: ";",
                type: "author",
                from: "row",
                columns: ["title"],
            });
            // project-shared-value-edges: authors sharing a paper, at most 10 per paper
            const draft = s.data.draft();
            draft.link({ source: key, nodes: "author", columns: ["title"], maxShared: 10 });
            await draft.commit();
        });
        await run(p, "louvain", "Louvain");
        await p.session(async (s) => {
            await s.layout.set("force", { options: { seed: 1 } });
            await s.layout.settle();
        });
    },

    async walk() {},

    checks: SOURCE_STEPS
        ? map
        : {
              "the table opens as its 8 paper rows": async (g) =>
                  assert.equal(await g.session((s) => s.data.nodes().length), 8),
          },

    pending: SOURCE_STEPS
        ? [
              {
                  step: "prepared add-a-filter-card",
                  action: "Keep only authors with at least 2 papers (documents >= 2)",
                  reason: "missing: no filter rule counts an author's papers after the split. The degree rule counts every edge, co-author edges included, and takes no edge type (RuleTree degree in graphty-element/api/session.api.md); the expression language refuses functions such as length (graphty-element/src/session/styles/predicate.ts)",
              },
              {
                  step: "prepared merge-matching-nodes",
                  action: "Merge the two spellings of one author, Ruiz, Ana and Ana Ruiz",
                  reason: "graphty-element refuses mergeNodes under the source-steps experiment, which the split needs: merging two nodes by hand there 'comes later' (graphty-element/src/session/data.ts mergeNodes, refuseUnderSteps)",
              },
          ]
        : [
              {
                  step: "prepared split, merge and projection",
                  action: "Split the authors column, merge the two spellings, project authors onto each other with a cap of 10 per paper",
                  reason: "the split and the projection are source steps the app offers only with the source-steps experiment: run with --features source-steps",
              },
          ],
    knownBugs: [],
};
