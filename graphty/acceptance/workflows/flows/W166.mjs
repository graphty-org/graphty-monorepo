/**
 * W166 Extinction and Robustness Simulation: two simulated removals from a plant-pollinator web,
 * one that leaves the survivors in one piece and one that cuts a pollinator off. The web is a
 * project fixture (fixtures/build-brain-ecology-projects.mjs, pollination-web.graphty.json).
 * Removal sequences with replicates and the survival curve are missing in the app.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-06.json, W166.
 */
import assert from "node:assert/strict";

/**
 * A removal-impact run's facts: its components before and after, and the nodes it cuts off.
 * @param g the readers
 * @param id the run's id
 * @returns the facts
 */
const impactOf = (g, id) =>
    g.session((s, id) => {
        const run = s.runs.get(id);
        const result = run && s.results.get(run.id);
        return {
            status: run?.status,
            removed: [...(run?.record.params.nodes ?? [])].map(String).sort(),
            before: result?.graph.componentsBefore,
            after: result?.graph.componentsAfter,
            cutOff: s.data
                .nodes()
                .filter((n) => result?.node(n.id)?.in === true)
                .map((n) => String(n.id))
                .sort(),
        };
    }, id);

export default {
    id: "W166",
    name: "Extinction and Robustness Simulation",
    data: "fixtures/pollination-web.graphty.json (pollination-visits.csv and pollination-species.csv, built by fixtures/build-brain-ecology-projects.mjs)",

    async prepare(p) {
        await p.openProject("pollination-web.graphty.json");
        assert.deepEqual(
            await p.session((s) => [s.data.nodes().length, s.data.edges().length]),
            [9, 12],
            "the fixture is what its builder makes",
        );
        await p.session(async (s) => {
            // run-an-algorithm: Degree, with the style the app's Run passes (graphty/src/workspace/analyze/run.ts)
            await s.runs.start(
                "degree",
                {},
                {
                    style: {
                        name: "Degree",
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
            // select-nodes-on-the-canvas, then simulate-removing-nodes, twice
            await s.selection.apply({ nodes: ["A1", "A3"] }, "replace", { cause: "user" });
            // Each removal is named: a run's parameters are not part of its identity
            // (graphty-element/src/session/runs/runId.ts), so a second unnamed removal-impact run
            // over the same scope re-runs the first with the new nodes instead of adding a run.
            await s.runs.start("removal-impact", { nodes: ["A1", "A3"] }, { as: "removal-a1-a3" });
            await s.runs.start("removal-impact", { nodes: ["P1", "P3"] }, { as: "removal-p1-p3" });
        });
    },

    // Every runnable step of this workflow is a shared step, proven in its own test.
    async walk() {},

    checks: {
        "removing A1 and A3 leaves the survivors in one piece": async (g) =>
            assert.deepEqual(await impactOf(g, "removal-a1-a3"), {
                status: "succeeded",
                removed: ["A1", "A3"],
                before: 1,
                after: 1,
                cutOff: [],
            }),
        "removing P1 and P3 cuts A2 off": async (g) =>
            assert.deepEqual(await impactOf(g, "removal-p1-p3"), {
                status: "succeeded",
                removed: ["P1", "P3"],
                before: 1,
                after: 2,
                cutOff: ["A2"],
            }),
        "the web itself is unchanged: 9 species and 12 visits": async (g) =>
            assert.deepEqual(
                await g.session((s) => {
                    const st = s.data.statistics();
                    return [st.nodeCount, st.edgeCount];
                }),
                [9, 12],
            ),
    },

    pending: [
        {
            step: 1,
            action: "Run removal sequences with replicates and plot survival against species removed",
            reason: "pending: missing (shared step run-a-removal-sweep): one simulated removal block at a time; no sequence, replicates or curve",
        },
    ],
    knownBugs: [],
};
