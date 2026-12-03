/**
 * W39 Weighted Path Measures - Deciding What a Weight Means: the same friendship network measured
 * without its weights and after the weight is declared to mean "closer", with each result carrying
 * the weight convention it used. Betweenness has no weight setting: it reads the declared Weight
 * role. So the first run is made with the Weight role cleared, then the role is set back and its
 * meaning set to closer before Betweenness, Closeness and a path from Ava to the person farthest
 * from her by hops run again, and a score of the second minus the first betweenness follows. Every
 * runnable step is a shared step, so the walk is empty and the test is the prepared state plus the
 * plan's deliverable check.
 *
 * Against the plan: it expects the closer weight to change Betweenness and the path. graphty-element
 * reads a weight for Betweenness and Dijkstra as a distance, and leaves a weight of any other
 * meaning unread, saying so on the run (caveats.weightSkipped, code "weight.meaning-mismatch":
 * graphty-element/src/algorithms/input/weight.ts, resolveRunWeight). So under "closer" both runs
 * read no weight, the second Betweenness gives the first one's values, and the path's length counts
 * its edges; the checks assert that convention on each result. Turning a closer weight into a
 * distance is the Path form's hidden invertStrength, pending below.
 *
 * Data: design/ui/studio/tool/files/friends.csv (source, target, weight; 41 rows, weights 1-5).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-02.json, W39.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// the two betweenness run ids and the path's ends, recorded by the prepare
let made = null;

// the design studio's data files (a test may not import the runner, which imports it)
const studioFile = (name) => fileURLToPath(new URL(`../../../../design/ui/studio/tool/files/${name}`, import.meta.url));

export default {
    id: "W39",
    name: "Weighted Path Measures - Deciding What a Weight Means",
    data: "design/ui/studio/tool/files/friends.csv (source, target, weight; 41 rows, weights 1-5)",

    async prepare(p) {
        await p.openFile("friends.csv");
        made = await p.session(
            async (s, text) => {
                // load-tables-with-column-roles: From, To and Weight
                const draft = await s.data.prepare(
                    { config: { file: new File([text], "friends.csv", { type: "text/csv" }) }, name: "friends.csv" },
                    { guess: "values" },
                );
                await draft.load({
                    mapping: { rowsAre: "edges", source: "source", target: "target", weight: "weight" },
                    mode: "replace",
                });
                const style = (name) => ({ name, groups: "layers" });
                // run-an-algorithm: Betweenness with no weight read, before the weight meaning is set
                await s.data.setRole({ kind: "edge", name: "weight" }, null);
                const unweighted = s.runs.start("betweenness", {}, { style: style("Betweenness") });
                await unweighted;
                await s.data.setRole({ kind: "edge", name: "weight" }, "weight");
                // set-edge-weight-meaning: closer (the UI's Closer is "strength")
                await s.config.set({ data: { knownFields: { edgeWeightMeaning: "strength" } } });
                // run-an-algorithm: Betweenness again, now weighted, and Closeness
                const weighted = s.runs.start("betweenness", {}, { style: style("Betweenness") });
                await weighted;
                await s.runs.start("closeness", {}, { style: style("Closeness") });
                // find-a-path: Ava to the node farthest from her by hops, weighted by the declared weight
                const hops = new Map([["Ava", 0]]);
                const queue = ["Ava"];
                while (queue.length) {
                    const at = queue.shift();
                    for (const e of s.data.edges()) {
                        let other = null;
                        if (e.source === at) other = e.target;
                        else if (e.target === at) other = e.source;
                        if (other !== null && !hops.has(other)) {
                            hops.set(other, hops.get(at) + 1);
                            queue.push(other);
                        }
                    }
                }
                const farthest = [...hops].sort(
                    (a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])),
                )[0][0];
                const path = s.runs.start(
                    "shortest-path",
                    { source: "Ava", target: farthest },
                    { style: { name: "Shortest path" } },
                );
                await path;
                // combine-results-into-a-score: weighted minus unweighted betweenness
                await s.data.deriveScore(
                    "Weighted minus unweighted",
                    [
                        { path: s.results.path(weighted.id), weight: 1 },
                        { path: s.results.path(unweighted.id), weight: -1 },
                    ],
                    { kind: "node" },
                );
                return { unweighted: unweighted.id, weighted: weighted.id, path: path.id, farthest };
            },
            readFileSync(studioFile("friends.csv"), "utf8"),
        );
    },

    // every runnable step of this workflow is a shared step, prepared above
    async walk() {},

    checks: {
        "every edge carries its weight": async (g) => {
            const edges = await g.edges();
            assert.equal(edges.length, 41);
            for (const e of edges) assert.equal(typeof e.weight, "number", JSON.stringify(e));
        },
        "the first Betweenness read no weight; the one under closer names the column, its meaning and that it reads distances":
            async (g) => {
                const facts = await g.session((s, ids) => {
                    const [a, b] = [s.runs.get(ids.unweighted), s.runs.get(ids.weighted)];
                    return {
                        first: {
                            weight: a.record.caveats.weight ?? null,
                            skipped: a.record.caveats.weightSkipped ?? null,
                        },
                        second: {
                            weight: b.record.caveats.weight ?? null,
                            skipped: b.record.caveats.weightSkipped ?? null,
                        },
                        same: s.data
                            .nodes()
                            .every(
                                (n) => s.results.get(a.id).node(n.id)?.value === s.results.get(b.id).node(n.id)?.value,
                            ),
                    };
                }, made);
                assert.deepEqual(facts.first, { weight: null, skipped: null }, JSON.stringify(facts));
                assert.equal(facts.second.weight, null, JSON.stringify(facts));
                assert.deepEqual(facts.second.skipped, {
                    code: "weight.meaning-mismatch",
                    params: { attribute: "weight", meaning: "strength", reads: "distance" },
                });
                assert.ok(facts.same, "with the weight unread, the values are the unweighted ones");
            },
        "the path from Ava reads the weight the same way: unread, so its length counts its edges": async (g) => {
            const facts = await g.session((s, id) => {
                const run = s.runs.get(id);
                const result = s.results.get(id);
                const order = s.data
                    .nodes()
                    .map((n) => [n.id, result.node(n.id)])
                    .filter(([, v]) => v?.onPath)
                    .sort((a, b) => a[1].order - b[1].order)
                    .map(([nid]) => nid);
                return { order, cost: result.graph.cost, skipped: run.record.caveats.weightSkipped ?? null };
            }, made.path);
            assert.equal(facts.order[0], "Ava");
            assert.equal(facts.order.at(-1), made.farthest);
            assert.equal(facts.skipped?.code, "weight.meaning-mismatch", JSON.stringify(facts));
            assert.equal(facts.cost, facts.order.length - 1, `a length of one per edge: ${JSON.stringify(facts)}`);
        },
        "every node carries the Weighted minus unweighted score": async (g) => {
            const missing = await g.session((s) =>
                s.data
                    .nodes()
                    .filter((n) => typeof n["Weighted minus unweighted"] !== "number")
                    .map((n) => n.id),
            );
            assert.deepEqual(missing, []);
        },
        "the run history lists Betweenness, Closeness and the path, in order": async (g) => {
            const algorithms = await g.session((s) => s.runs.list().map((r) => s.runs.get(r.id).record.algorithm));
            assert.deepEqual(
                algorithms.filter((a, i) => a !== algorithms[i - 1]),
                ["betweenness", "closeness", "shortest-path"],
                JSON.stringify(algorithms),
            );
        },
    },

    pending: [
        {
            step: "deliverable",
            action: "Weighted Betweenness under a closer weight differs from the unweighted run on at least one node",
            reason: "graphty-element reads a Betweenness weight only as a distance and leaves a closer (strength) weight unread (graphty-element/src/algorithms/input/weight.ts, resolveRunWeight: caveat weight.meaning-mismatch); the strength-to-distance conversion (invertStrength) is hidden in the app's Path form, so no weighted run under closer exists to compare",
        },
        {
            step: 5,
            action: "Pass the weight to closeness from the Analyze form",
            reason: "missing in the form: the Closeness form offers no weight choice (only the Assistant passes one)",
        },
        {
            step: 7,
            action: "Choose the strength-to-distance conversion (1/w, -log w, max-w)",
            reason: "hidden in the form: the Path form hides invertStrength (graphty/src/workspace/analyze/PathForm.tsx NOT_YET_SHOWN), so no strength-to-distance conversion can be chosen",
        },
    ],
    knownBugs: [],
};
