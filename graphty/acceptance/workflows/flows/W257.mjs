/**
 * W257 Disease Module Detection then Target Prioritization: the Stelzl human protein interaction
 * sample with seed genes (fixtures/seed-genes.csv: 15 sample ids, 10 of them one connected patch,
 * and one id not in the sample) and drug targets (fixtures/drug-targets.csv) joined on, Degree and
 * PageRank run on every node, a Seeds filter, Components on the seeds, seeds drawn as boxes. The
 * walk turns the seeds-only filter off to show the patch's one-hop neighborhood and combines the
 * two results into a target score.
 *
 * Against the plan: the plan selects the 10 patch seeds by Shift-clicking each on the canvas; a
 * walk cannot know where a node is drawn, so it selects them with the Find box (each found, the
 * rest Shift-picked from its results, which adds them to the selection).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-09.json, W257.
 */
import assert from "node:assert/strict";

import {
    applyLayout,
    csvRows,
    filterCard,
    joinOntoNodes,
    look,
    runAlgorithm,
    scoreOf,
    styleLayer,
} from "../prepare-data.mjs";
import { filterDone, findAndPick, newFilter, place, relativeStep, resultAction, useFilter } from "../steps.mjs";

const SEEDS = csvRows("seed-genes.csv").map((r) => String(r.id));
// the first 10 rows of the fixture are the connected patch
const PATCH = SEEDS.slice(0, 10);
const TARGETS = csvRows("drug-targets.csv").map((r) => String(r.id));
let patchNames = [];

export default {
    id: "W257",
    name: "Disease Module Detection then Target Prioritization",
    data: "Sample 'Human protein interaction network (Stelzl 2005)' and fixtures/seed-genes.csv, fixtures/drug-targets.csv",

    async prepare(p) {
        await p.openSample("Human protein interaction network (Stelzl 2005)");
        await joinOntoNodes(p, "seed-genes.csv", "id", ["is_seed"]);
        await joinOntoNodes(p, "drug-targets.csv", "id", ["is_target", "drug"]);
        // the evidence for the score runs before the Seeds filter, so it covers every node
        await runAlgorithm(p, "degree", "Degree");
        await runAlgorithm(p, "pagerank", "PageRank");
        await filterCard(p, {
            name: "Seeds",
            side: "nodes",
            steps: [{ op: "keep", rule: { kind: "categories", attribute: "data.is_seed", values: ["true"] } }],
        });
        await runAlgorithm(p, "components", "Connected components");
        await styleLayer(p, {
            name: "Seeds",
            target: "node",
            selector: { match: "expression", where: "is_seed == true" },
            set: { "node.shape": "box" },
        });
        await applyLayout(p, "force", { engine: "forceatlas2", options: { seed: 1 } });
        patchNames = await p.session((s, ids) => ids.map((id) => s.data.node(id)?.label ?? id), PATCH);
    },

    async walk(u) {
        await u.step("7. Turn off the seeds-only filter and show the seeds' one-hop neighborhood", async () => {
            const [first, ...rest] = patchNames;
            await findAndPick(u, first);
            for (const name of rest) await findAndPick(u, name, "Nodes", true);
            await u.key("Escape");
            await place(u, "Data");
            await useFilter(u, "Seeds", false);
            // a card of every source: the project has the sample and two joined tables
            await newFilter(u, "nodes", "All", null);
            await relativeStep(u, "Neighbors of selection");
            await filterDone(u);
        });
        await u.step("12. Combine evidence into a ranking score", async () => {
            // Data, Calculated, More for Degree, Combine into a score...: the Custom score dialog
            // opens on Degree (Metric 1); Add metric adds the next result not yet used, a select
            await resultAction(u, "Degree", "Combine into a score");
            const dialog = u.page.getByRole("dialog", { name: "Custom score" });
            await dialog.getByRole("button", { name: "Add metric", exact: true }).click();
            const metric = dialog.getByRole("combobox", { name: "Metric 2", exact: true });
            if ((await metric.inputValue()) !== "PageRank") {
                await metric.click();
                await u.page.getByRole("option", { name: "PageRank", exact: true }).first().click();
            }
            // both weights stay at their 1
            await dialog.getByRole("textbox", { name: "Name", exact: true }).click();
            await u.key("ControlOrMeta+a");
            await u.type("Target score");
            await dialog.getByRole("button", { name: "Create", exact: true }).click();
        });
    },

    checks: {
        "the shown nodes are the patch seeds and their direct neighbors": async (g) => {
            const { shown, want } = await g.session((s, patch) => {
                const near = new Set(patch);
                for (const e of s.data.edges({ scope: "graph" })) {
                    if (patch.includes(String(e.source))) near.add(String(e.target));
                    if (patch.includes(String(e.target))) near.add(String(e.source));
                }
                return {
                    shown: s.data
                        .nodes({ scope: "visible" })
                        .map((n) => String(n.id))
                        .sort(),
                    want: [...near].sort(),
                };
            }, PATCH);
            assert.deepEqual(shown, want);
        },
        "the seeds are drawn as boxes and the added proteins are not": async (g) => {
            const [shapes, shown] = [
                await look(g, "node", "node.shape"),
                await g.session((s) => s.data.nodes({ scope: "visible" }).map((n) => String(n.id))),
            ];
            for (const id of shown) assert.equal(shapes[id] === "box", SEEDS.includes(id), id);
        },
        "Target score is on every node and equals Degree plus PageRank, each rescaled": async (g) => {
            const rows = await g.session((s) => {
                // results are read by run id: the last run of each algorithm
                const result = (key) => s.results.get(s.runs.list().findLast((r) => r.algorithm === key).id);
                const [degree, pagerank] = [result("degree"), result("pagerank")];
                return s.data
                    .nodes({ scope: "graph" })
                    .map((n) => [n["Target score"], degree.node(n.id).value, pagerank.node(n.id).value]);
            });
            const want = scoreOf([rows.map((r) => r[1]), rows.map((r) => r[2])], [1, 1]);
            rows.forEach(([score], at) => assert.ok(Math.abs(score - want[at]) < 1e-9, `${score} is ${want[at]}`));
            assert.ok(await g.session((s) => s.data.derivedColumns().some((c) => c.name === "Target score")));
        },
        "the Components result on the seeds has a largest component of 10": async (g) => {
            const largest = await g.session((s) => {
                const run = s.runs.list().findLast((r) => r.algorithm === "components");
                const path = s.results.path(run.id);
                const size = new Map();
                for (const n of s.data.nodes({ scope: "graph" })) {
                    const v = s.styles.valueAt({ node: n.id }, path);
                    if (v !== undefined && v !== null) size.set(v, (size.get(v) ?? 0) + 1);
                }
                return Math.max(...size.values());
            });
            assert.equal(largest, 10);
        },
        "drug and is_target are on the 6 targets": async (g) =>
            assert.deepEqual(
                await g.session(
                    (s, ids) => ids.map((id) => [s.data.node(id)?.is_target, Boolean(s.data.node(id)?.drug)]),
                    TARGETS,
                ),
                TARGETS.map(() => [true, true]),
            ),
    },

    pending: [
        {
            step: 5,
            action: "Test the seed component against random sets",
            reason: "missing: capability network-proximity-statistics: no random-set test",
        },
        {
            step: 6,
            action: "Grow the module (DIAMOnD)",
            reason: "missing: capability neighborhood-expansion: no DIAMOnD; only one-hop neighborhood",
        },
    ],
    knownBugs: [],
};
