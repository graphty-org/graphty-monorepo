/**
 * W256 Drug-Disease Network Proximity Screen and Hand-off to a Figure: the Stelzl human protein
 * interaction sample cut to its largest component, disease genes, drug targets and precomputed
 * proximity scores joined on (fixtures/disease-genes.csv, fixtures/drug-targets.csv,
 * fixtures/proximity.csv; ids taken from the sample), styled and laid out. The walk finds the
 * shortest path from a drug target to a disease gene and shows only the module, the targets and
 * the connectors.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-09.json, W256.
 */
import assert from "node:assert/strict";

import { applyLayout, csvRows, joinOntoNodes, latestPath, look, runAlgorithm, styleLayer } from "../prepare-data.mjs";
import { filterDone, filterStep, newFilter, pathBetween, yesOrNo } from "../steps.mjs";

const DISEASE = csvRows("disease-genes.csv").map((r) => String(r.id));
const TARGETS = csvRows("drug-targets.csv").map((r) => String(r.id));
// the From and To names the path form is typed with (the sample's HUGO labels), read in prepare
let ends = [];

export default {
    id: "W256",
    name: "Drug-Disease Network Proximity Screen and Hand-off to a Figure",
    data: "Sample 'Human protein interaction network (Stelzl 2005)' (1,691 proteins, 3,128 interactions) and fixtures/disease-genes.csv, fixtures/drug-targets.csv, fixtures/proximity.csv",

    async prepare(p) {
        await p.openSample("Human protein interaction network (Stelzl 2005)");
        const components = await runAlgorithm(p, "components", "Connected components");
        // add-a-filter-card: keep the largest component (the Components result's top group by size)
        await p.session(async (s, id) => {
            const path = s.results.path(id);
            const r = s.results.get(id);
            const size = new Map();
            for (const n of s.data.nodes()) {
                const v = s.styles.valueAt({ node: n.id }, path);
                size.set(v, (size.get(v) ?? 0) + 1);
            }
            const [largest] = [...size.entries()].sort((a, b) => b[1] - a[1])[0];
            await s.visibility.addCondition({
                effect: "keep",
                name: "Largest component",
                rule: {
                    kind: "union",
                    side: "nodes",
                    within: "graph",
                    branches: [
                        {
                            start: "all",
                            steps: [
                                {
                                    op: "keep",
                                    rule: { kind: "categories", attribute: path, values: [String(largest)] },
                                },
                            ],
                        },
                    ],
                },
            });
            return r !== undefined;
        }, components);
        await joinOntoNodes(p, "disease-genes.csv", "id", ["is_disease"]);
        await joinOntoNodes(p, "drug-targets.csv", "id", ["is_target"]);
        await joinOntoNodes(p, "proximity.csv", "target_id", ["drug", "z"]);
        await styleLayer(p, {
            name: "Disease module",
            target: "node",
            selector: { match: "expression", where: "is_disease == true" },
            set: { "node.color": "#6A1B9A" },
        });
        await styleLayer(p, {
            name: "Drug targets",
            target: "node",
            selector: { match: "expression", where: "is_target == true" },
            set: { "node.shape": "box", "node.color": "#00897B" },
        });
        await applyLayout(p, "force", { engine: "forceatlas2", options: { seed: 1 } });
        ends = await p.session((s, ids) => ids.map((id) => s.data.node(id)?.label ?? id), [TARGETS[0], DISEASE[0]]);
    },

    async walk(u) {
        await u.step("7. Find the shortest path from one drug target to one disease gene", () =>
            pathBetween(u, ...ends, { follow: "All" }),
        );
        await u.step("9. Show only the module, the targets and the connectors", async () => {
            // a card of every source: the project has the sample and three joined tables
            await newFilter(u, "nodes", "No", null);
            await filterStep(u, "is_disease", "Add");
            await yesOrNo(u, "is_disease", "Yes");
            await filterStep(u, "is_target", "Add");
            await yesOrNo(u, "is_target", "Yes");
            // the path step finds its own route between the step's From and To, then keeps the
            // nodes on it (the step's "On the route is" Yes)
            await filterStep(u, "Shortest path");
            const editor = u.page.getByRole("dialog", { name: /^Filters/ });
            // the step is named by the calculated value and its output ("Shortest path: On the
            // route"), and so is its verb control; a further step starts as Keep
            await editor
                .getByRole("radiogroup", { name: "What Shortest path: On the route does" })
                .last()
                .getByText("Add", { exact: true })
                .click();
            for (const [end, name] of [
                ["From", ends[0]],
                ["To", ends[1]],
            ]) {
                await editor.getByRole("button", { name: end, exact: true }).last().click();
                await u.type(name);
                await u.page
                    .getByRole("listbox", { name: "References" })
                    .getByRole("option", { name, exact: true })
                    .first()
                    .click();
            }
            await yesOrNo(u, "On the route", "Yes");
            await filterDone(u);
        });
    },

    checks: {
        "a Shortest path layer is drawn and its path runs from the target to the disease gene": async (g) => {
            const layers = await g.session((s) => s.styles.list().map((l) => l.name));
            assert.ok(layers.some((n) => /Shortest path/.test(n)));
            const { nodes } = await latestPath(g);
            assert.equal(nodes[0], TARGETS[0]);
            assert.equal(nodes.at(-1), DISEASE[0]);
        },
        "the shown nodes are exactly the disease genes in the component, the targets and the path's connectors": async (
            g,
        ) => {
            const { nodes: path } = await latestPath(g);
            const { shown, component } = await g.session((s) => {
                // the largest group of the Connected components run, over the whole graph
                const run = s.runs.list().findLast((r) => r.algorithm === "components");
                const at = s.results.path(run.id);
                const all = s.data.nodes({ scope: "graph" });
                const size = new Map();
                for (const n of all) {
                    const v = s.styles.valueAt({ node: n.id }, at);
                    size.set(v, (size.get(v) ?? 0) + 1);
                }
                const [largest] = [...size.entries()].sort((a, b) => b[1] - a[1])[0];
                return {
                    shown: s.data
                        .nodes({ scope: "visible" })
                        .map((n) => String(n.id))
                        .sort(),
                    component: all
                        .filter((n) => s.styles.valueAt({ node: n.id }, at) === largest)
                        .map((n) => String(n.id)),
                };
            });
            const inComponent = new Set(component);
            const disease = (await g.session((s) => s.data.nodes({ scope: "graph" })))
                .filter((n) => n.is_disease === true)
                .map((n) => String(n.id));
            const want = [...new Set([...disease, ...TARGETS, ...path])].filter((id) => inComponent.has(id));
            assert.deepEqual(shown, want.sort());
        },
        "the joins matched 12 disease genes, 6 targets and 6 proximity rows": async (g) => {
            const counts = await g.session((s) => ({
                disease: s.data.nodes({ scope: "graph" }).filter((n) => n.is_disease === true).length,
                targets: s.data.nodes({ scope: "graph" }).filter((n) => n.is_target === true).length,
                z: s.data.nodes({ scope: "graph" }).filter((n) => typeof n.z === "number").length,
            }));
            assert.deepEqual(counts, { disease: 12, targets: 6, z: 6 });
        },
        "disease genes are drawn in the module color and targets as boxes": async (g) => {
            const [colors, shapes] = [await look(g, "node", "node.color"), await look(g, "node", "node.shape")];
            // a Shortest path run's mark paints the nodes on its path over the module color; the
            // walk's run and the card step's run may pick different routes of the same length
            const path = await g.session((s) =>
                s.runs
                    .list()
                    .filter((r) => r.algorithm === "shortest-path")
                    .flatMap((run) => {
                        const r = s.results.get(run.id);
                        return s.data
                            .nodes({ scope: "graph" })
                            .filter((n) => r?.node(n.id)?.onPath)
                            .map((n) => String(n.id));
                    }),
            );
            const plain = DISEASE.filter((x) => colors[x] !== undefined && !TARGETS.includes(x) && !path.includes(x));
            assert.ok(plain.length > 0, "a disease gene off the path is shown");
            for (const id of plain) assert.equal(colors[id], "#6A1B9A", id);
            for (const id of TARGETS) assert.equal(shapes[id], "box", id);
        },
        "the path run records its ends and settings": async (g) => {
            const { params } = await latestPath(g);
            assert.deepEqual([String(params?.source), String(params?.target)], [TARGETS[0], DISEASE[0]]);
        },
    },

    pending: [
        {
            step: 5,
            action: "Compute proximity z-scores with a degree-matched null",
            reason: "missing: capability network-proximity-statistics: no proximity statistics",
        },
    ],
    knownBugs: [],
};
