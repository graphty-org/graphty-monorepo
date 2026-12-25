/**
 * W171 Retrieving Published Networks and Predicting Missing Interactions: two pollination webs
 * merged into one metaweb on species id, and link prediction run over it. The first web is a
 * project fixture (fixtures/build-brain-ecology-projects.mjs, pollination-web.graphty.json); the
 * second, fixtures/pollination-web-b.csv, is added as a second source whose species ids meet the
 * first web's. Link prediction answers a table of scored node pairs and draws nothing, so styling
 * and filtering predicted links are pending.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-06.json, W171.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

export default {
    id: "W171",
    name: "Retrieving Published Networks and Predicting Missing Interactions",
    data: "fixtures/pollination-web.graphty.json (built by fixtures/build-brain-ecology-projects.mjs) and fixtures/pollination-web-b.csv (5 visits sharing P1, P2, P4, A1, A2, A4)",

    async prepare(p) {
        await p.openProject("pollination-web.graphty.json");
        assert.deepEqual(
            await p.session((s) => [s.data.nodes().length, s.data.edges().length]),
            [9, 12],
            "the fixture is what its builder makes",
        );
        await p.session(
            async (s, second) => {
                // merge-matching-nodes: the second web added as a source whose species meet the first by id
                const file = new File([second], "pollination-web-b.csv", { type: "text/csv" });
                await s.data.import(
                    { config: { file }, name: file.name },
                    {
                        mode: "merge",
                        directed: false,
                        mapping: { rowsAre: "edges", source: "plant", target: "pollinator", weight: "visits" },
                    },
                );
                // run-an-algorithm: link prediction, with the style the app's Run passes (graphty/src/workspace/analyze/run.ts)
                await s.runs.start(
                    "link-prediction",
                    {},
                    {
                        style: {
                            name: "Link prediction",
                            groups: "layers",
                            groupName: ({ rank, taken }) => {
                                let n = rank;
                                while (taken.includes(`Group ${n}`)) n += 1;
                                return `Group ${n}`;
                            },
                            groupPalettes: s.catalog
                                .palettes()
                                .filter((palette) => palette.kind === "categorical" && palette.colors.length > 2)
                                .map((palette) => palette.id),
                        },
                    },
                );
            },
            readFileSync(join(here, "../fixtures/pollination-web-b.csv"), "utf8"),
        );
    },

    // Every runnable step of this workflow is pending (below).
    async walk() {},

    checks: {
        "the metaweb is 11 species (P1-P5, A1-A6) and 17 observed links": async (g) =>
            assert.deepEqual(
                await g.session((s) => ({
                    species: s.data
                        .nodes()
                        .map((n) => String(n.id))
                        .sort(),
                    links: s.data.edges().length,
                })),
                {
                    species: ["A1", "A2", "A3", "A4", "A5", "A6", "P1", "P2", "P3", "P4", "P5"],
                    links: 17,
                },
            ),
        "link prediction lists scored pairs that are not links yet, each two plants or two animals": async (g) => {
            const facts = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "link-prediction");
                const pairs = s.results.get(run.id).graph.pairs ?? [];
                const linked = new Set(
                    s.data.edges().flatMap((e) => [`${e.source}|${e.target}`, `${e.target}|${e.source}`]),
                );
                return pairs.map((pair) => ({
                    pair: `${pair.source}|${pair.target}`,
                    linked: linked.has(`${pair.source}|${pair.target}`),
                    score: pair.score,
                    sameSide: String(pair.source)[0] === String(pair.target)[0],
                }));
            });
            assert.ok(facts.length > 0, "some pairs are listed");
            for (const f of facts) {
                assert.equal(f.linked, false, `${f.pair} is not a link already`);
                assert.ok(f.score > 0, `${f.pair} scores above 0`);
                assert.ok(f.sameSide, `${f.pair} is two plants or two animals`);
            }
        },
    },

    pending: [
        {
            step: 1,
            action: "Style predicted links apart from observed ones",
            reason: "missing: predicted pairs are a graph-level table (link-prediction has shape 'pair-list' and draws nothing, graphty-element/src/catalog/algorithms.ts and session/results/types.ts); graphty-element cannot draw them as edges. File a graphty-element issue for drawing pair-list results as edges.",
        },
        {
            step: 2,
            action: "Filter predicted links by probability",
            reason: "missing: predicted pairs are a graph-level table; graphty-element cannot draw them as edges, so no filter card can keep them",
        },
    ],
    knownBugs: [],
};
