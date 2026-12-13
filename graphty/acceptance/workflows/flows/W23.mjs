/**
 * W23 Hub Gene Identification and Ranking: five centralities of an interaction network, a Hub
 * score combining Degree and Betweenness, the top 10 kept, sized by the score and labeled by name,
 * the top hub's neighborhood selected and its removal simulated. Every walkable step is a shared
 * step, so the walk is empty; ranking robustness under subsampling is pending.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-01.json, W23.
 */
import assert from "node:assert/strict";

/**
 * run-an-algorithm's prepared form, in the page: the algorithm started as the app's Analyze Run
 * starts it (graphty/src/workspace/analyze/run.ts), its layers named for it.
 * @param s the workspace element's session
 * @param run the algorithm's key and the app's name for it
 * @returns the run's id
 */
async function runAs(s, run) {
    const { key, name } = run;
    const style = {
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
    };
    return (await s.runs.start(key, {}, { style })).runId;
}

const CENTRALITIES = [
    ["degree", "Degree"],
    ["betweenness", "Betweenness"],
    ["closeness", "Closeness"],
    ["eigenvector", "Eigenvector"],
    ["clustering-coefficient", "Clustering coefficient"],
];

export default {
    id: "W23",
    name: "Hub Gene Identification and Ranking",
    data: "yeast-galactose.graphml (331 nodes, 361 edges)",

    async prepare(p) {
        await p.openFile("yeast-galactose.graphml");
        for (const [key, name] of CENTRALITIES) await p.session(runAs, { key, name });
        await p.session(async (s) => {
            // combine-results-into-a-score
            await s.data.deriveScore(
                "Hub score",
                [
                    { path: s.results.path("degree", "value"), weight: 1 },
                    { path: s.results.path("betweenness", "value"), weight: 1 },
                ],
                { kind: "node" },
            );
            await s.visibility.addCondition({
                effect: "keep",
                // the Data place's Top card keeps the whole tie group at its cut
                // (graphty-element/src/session/styles/conditions.ts), so ties: "all" as it writes it
                rule: { kind: "threshold", path: "data.Hub score", top: 10, ties: "all" },
                name: "Top hubs",
            });
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
            const propose = (name, channel) => {
                const proposal = s.styles.proposeEncoding({ column: { kind: "node", name }, channel });
                if (!proposal.ok) throw new Error(`no ${channel} binding: ${JSON.stringify(proposal)}`);
                return proposal.binding;
            };
            const set = Object.fromEntries(
                Object.entries(own.set ?? {}).filter(([c]) => c !== "node.size" && c !== "node.label"),
            );
            await s.styles.update(own.id, {
                set,
                encode: {
                    ...own.encode,
                    "node.size": propose("Hub score", "node.size"),
                    "node.label": propose("name", "node.label"),
                },
            });
            const top = [...s.data.nodes()].sort((a, b) => b["Hub score"] - a["Hub score"])[0].id;
            await s.selection.apply({ neighborsOf: [top], depth: 1 }, "replace", { cause: "user" });
            await s.runs.start("removal-impact", { nodes: [top] });
        });
    },

    // every runnable step of this workflow is a shared step, proven in its own test
    async walk() {},

    checks: {
        "the five centrality runs finished with a value on every node": async (g) => {
            const missing = await g.session(
                (s, keys) =>
                    keys.flatMap(([key]) => {
                        // a run's id is its algorithm's suggested name ("clustering_coefficient"),
                        // not its key, so find it by algorithm
                        const run = s.runs.list().find((r) => r.algorithm === key);
                        if (run?.status !== "succeeded") return [`${key} ${run?.status}`];
                        const result = s.results.get(run.id);
                        return s.data
                            .nodes()
                            .filter((n) => typeof result.node(n.id)?.value !== "number")
                            .map((n) => `${key} ${n.id}`);
                    }),
                CENTRALITIES,
            );
            assert.deepEqual(missing, []);
        },
        "Hub score is on every node, and the 'Top hubs' card shows the 10 highest": async (g) => {
            const facts = await g.session((s) => {
                // the whole graph, the nodes the Top hubs card hides included
                const scores = s.data.nodes({ scope: "graph" }).map((n) => n["Hub score"]);
                const shown = s.data.nodes({ scope: "visible" }).map((n) => n["Hub score"]);
                const hidden = s.data
                    .nodes({ scope: "graph" })
                    .filter((n) => !s.visibility.isVisible(n.id))
                    .map((n) => n["Hub score"]);
                const cut = [...scores].sort((a, b) => b - a)[9];
                return {
                    all: scores.every((v) => typeof v === "number"),
                    shown,
                    highestHidden: Math.max(...hidden),
                    // the 10 highest, and any node tied with the 10th
                    expected: scores.filter((v) => v >= cut).length,
                };
            });
            assert.ok(facts.all, "every node has a Hub score");
            assert.equal(facts.shown.length, facts.expected, `${facts.shown.length} shown`);
            assert.ok(facts.expected >= 10);
            assert.ok(Math.min(...facts.shown) >= facts.highestHidden, JSON.stringify(facts));
        },
        "node size follows Hub score and labels read name": async (g) => {
            const facts = await g.session((s) => {
                const rows = s.data
                    .nodes({ scope: "visible" })
                    .map((n) => ({
                        score: n["Hub score"],
                        name: n.name,
                        look: s.styles.explain({ node: n.id }).merged,
                    }))
                    .sort((a, b) => a.score - b.score);
                const named = rows.find((r) => typeof r.name === "string");
                return {
                    sizes: [rows[0].look["node.size"], rows.at(-1).look["node.size"]],
                    label: JSON.stringify(named.look["node.label"]),
                    name: named.name,
                };
            });
            assert.ok(facts.sizes[1] > facts.sizes[0], JSON.stringify(facts));
            assert.ok(facts.label.includes(facts.name), JSON.stringify(facts));
        },
        "the visible nodes carry every metric as a column": async (g) => {
            const rows = await g.session((s, keys) => {
                const results = keys.map(([key]) => s.results.get(s.runs.list().find((r) => r.algorithm === key).id));
                return s.data
                    .nodes({ scope: "visible" })
                    .map((n) => results.every((result) => typeof result.node(n.id)?.value === "number"));
            }, CENTRALITIES);
            assert.ok(rows.length > 0 && rows.every(Boolean));
        },
        "the removal-impact run of the top hub finished": async (g) => {
            const facts = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "removal-impact");
                return { status: run?.status, removed: run && s.results.get(run.id)?.graph.removedNodes };
            });
            assert.deepEqual(facts, { status: "succeeded", removed: 1 });
        },
    },

    pending: [
        {
            step: 16,
            action: "Check ranking robustness under subsampling",
            reason: "pending shared step check-result-stability: element-only; no robustness tools",
        },
    ],
    knownBugs: [],
};
