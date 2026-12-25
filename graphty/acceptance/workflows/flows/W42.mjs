/**
 * W42 Measurement Robustness Before Reporting: the threshold-and-rerun part of a robustness check on
 * Les Miserables. Betweenness is measured on the whole graph, the weak ties are filtered out, and it
 * is measured again on what is left; a seeded Leiden run is re-executed to show it gives the same
 * groups. Every runnable step of this workflow is a shared step, so the walk is empty and the test
 * is the prepared state plus the plan's deliverable check. The subsampling, null and side-by-side
 * comparisons the workflow wants are pending.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-02.json, W42.
 */
import assert from "node:assert/strict";

// the groups of the seeded Leiden run before it was re-executed, recorded by the prepare
let leidenBefore = null;

export default {
    id: "W42",
    name: "Measurement Robustness Before Reporting",
    data: "Sample: Les Miserables (77 nodes, 254 edges; edge column shared_chapters as the weight threshold)",

    async prepare(p) {
        await p.openSample("Les Miserables");
        leidenBefore = await p.session(async (s) => {
            // run-an-algorithm, with the style the app's Run passes (graphty/src/workspace/analyze/run.ts)
            const style = (name) => ({
                name,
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
            });
            await s.runs.start("degree", {}, { style: style("Degree") });
            await s.runs.start("betweenness", {}, { style: style("Betweenness") });
            // add-a-filter-card: keep the edges of two or more shared chapters
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "edges", where: "data.shared_chapters >= `2`" },
                name: "Strong ties",
            });
            // the same algorithm again, now on the thresholded (working) graph: a new run
            await s.runs.start("betweenness", {}, { style: style("Betweenness") });
            const leiden = s.runs.start("leiden", { randomSeed: 5 }, { style: style("Leiden") });
            await leiden;
            const groups = Object.fromEntries(
                s.data.nodes().map((n) => [n.id, s.results.get(leiden.id).node(n.id)?.group]),
            );
            // the same settings re-executed, for the reproducibility check
            await s.runs.get(leiden.id).rerun();
            return groups;
        });
    },

    // every runnable step of this workflow is a shared step, prepared above
    async walk() {},

    checks: {
        "the shown graph keeps exactly the edges of two or more shared chapters": async (g) => {
            const { visible, strong } = await g.session((s) => ({
                visible: s.data.statistics({ scope: "visible" }).edgeCount,
                strong: s.data.edges().filter((e) => e.shared_chapters >= 2).length,
            }));
            assert.ok(visible < 254, `fewer than 254 edges are shown (${visible})`);
            assert.equal(visible, strong);
        },
        "the two Betweenness runs are different runs whose values differ, the second on the shown graph": async (g) => {
            const facts = await g.session((s) => {
                const runs = s.runs.list().filter((r) => s.runs.get(r.id).record.algorithm === "betweenness");
                const [first, second] = runs.map((r) => s.results.get(r.id));
                return {
                    ids: runs.map((r) => r.id),
                    secondScope: s.runs.get(runs[1].id).record.scope.spec,
                    secondEdges: s.runs.get(runs[1].id).record.scope.edges,
                    visibleEdges: s.data.statistics({ scope: "visible" }).edgeCount,
                    differ: s.data.nodes().some((n) => first.node(n.id)?.value !== second.node(n.id)?.value),
                };
            });
            assert.equal(facts.ids.length, 2, `two Betweenness runs: ${JSON.stringify(facts.ids)}`);
            assert.notEqual(facts.ids[0], facts.ids[1]);
            assert.ok(facts.differ, "the values differ on at least one node");
            assert.equal(facts.secondScope, "visible");
            assert.equal(facts.secondEdges, facts.visibleEdges, "the second run read the shown graph");
        },
        "the seeded Leiden run gives the same groups when re-executed": async (g) => {
            const after = await g.session((s) => {
                const run = s.runs.list().find((r) => s.runs.get(r.id).record.algorithm === "leiden");
                return Object.fromEntries(s.data.nodes().map((n) => [n.id, s.results.get(run.id).node(n.id)?.group]));
            });
            assert.ok(
                Object.values(leidenBefore).every((v) => typeof v === "number"),
                "every node had a group before",
            );
            assert.deepEqual(after, leidenBefore);
        },
        "the run history lists four runs in order, each record naming its algorithm and settings": async (g) => {
            const runs = await g.session((s) =>
                s.runs.list().map((r) => {
                    const record = s.runs.get(r.id).record;
                    return {
                        id: r.id,
                        algorithm: record.algorithm,
                        params: record.params,
                        seed: record.params?.randomSeed,
                    };
                }),
            );
            assert.deepEqual(
                runs.map((r) => r.algorithm),
                ["degree", "betweenness", "betweenness", "leiden"],
                JSON.stringify(runs),
            );
            assert.equal(
                new Set(runs.map((r) => r.id)).size,
                4,
                "four distinct runs: the re-executed Leiden is the same run",
            );
            for (const r of runs) assert.ok(r.params && typeof r.params === "object", `${r.id} records its settings`);
            assert.equal(runs[3].seed, 5, "the Leiden record names randomSeed 5");
        },
    },

    pending: [
        {
            step: 8,
            action: "Subsample edges/nodes at random with seeds and correlate rankings",
            reason: "pending shared step check-result-stability (missing in the app: no seeded subsampling with rank correlation)",
        },
        {
            step: 9,
            action: "Compare results against a null",
            reason: "pending shared step generate-a-null-ensemble (missing: no null of the loaded graph)",
        },
        {
            step: 10,
            action: "Compare original and thresholded results side by side",
            reason: "pending shared step compare-networks-side-by-side (missing: no result comparison view)",
        },
    ],
    knownBugs: [],
};
