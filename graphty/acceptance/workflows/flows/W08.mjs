/**
 * W08 Network Proximity Drug Repurposing and Target Discovery: a disease gene set and a drug
 * target set joined onto a protein network, a path from a target to a disease gene, the disease set
 * marked, a tree from the first target, and the legend. The proximity z-score ranking, the core of
 * this workflow's deliverable, and the fill color by it are pending.
 *
 * Data: design/ui/studio/tool/files/yeast-galactose.graphml, and fixtures/yeast-sets.csv
 * (name,disease,target): 12 genes of the network's largest component, the first six (ACS2 to LSM2)
 * the disease set and the last six (NIP1 to YDR070C) the targets.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-01.json, W08.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { canvasTool } from "../steps.mjs";

const here = dirname(fileURLToPath(import.meta.url));

/**
 * A data file's text, found as u.file finds it: fixtures/ first, then the design studio's files.
 * (The test cannot import the runner's own fileOf: the runner imports this file.)
 * @param name the file's name
 * @returns its text
 */
const textOf = (name) => {
    const own = join(here, "../fixtures", name);
    return readFileSync(existsSync(own) ? own : join(here, "../../../../design/ui/studio/tool/files", name), "utf8");
};

const DISEASE = ["ACS2", "CDC19", "DDI1", "GCR1", "HAP4", "LSM2"];
const TARGETS = ["NIP1", "PRE10", "RPL18B", "SNF3", "SYF3", "YDR070C"];

export default {
    id: "W08",
    name: "Network Proximity Drug Repurposing and Target Discovery",
    data: "yeast-galactose.graphml; and fixtures/yeast-sets.csv (name,disease,target; 12 genes of the largest component)",

    async prepare(p) {
        await p.openFile("yeast-galactose.graphml");
        await p.session((s) =>
            s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "member", of: "largest-component" },
                name: "Largest component",
            }),
        );
        // join-columns-onto-nodes: disease and target joined by gene name
        await p.session(async (s, text) => {
            const file = new File([text], "yeast-sets.csv", { type: "text/csv" });
            // joined through a draft onto the graph: session.data.import drops a join choice
            // (issue #11096)
            const joined = await s.data.prepare({ config: { file }, name: file.name }, { onto: "graph" });
            await joined.load({
                join: { keys: [{ file: "name", graph: "data.name" }], columns: ["disease", "target"] },
            });
        }, textOf("yeast-sets.csv"));
        await p.session(
            async (s, [target, disease]) => {
                const idOf = (name) => s.data.nodes().find((n) => n.name === name).id;
                await s.runs.start(
                    "shortest-path",
                    { source: idOf(target), target: idOf(disease) },
                    { style: { name: "Shortest path" } },
                );
                await s.styles.add({
                    name: "Disease set",
                    target: "node",
                    selector: { match: "expression", where: "data.disease == `true` || data.disease == 'true'" },
                    set: { "node.color": "#D55E00" },
                });
                // apply-a-layout: the tree (the bfs engine) from the first target gene
                await s.layout.set("hierarchical", { options: { start: idOf(target) } });
                await s.layout.settle();
            },
            [TARGETS[0], DISEASE[0]],
        );
    },

    async walk(u) {
        await u.step("10. Show the legend", async () => {
            const legend = canvasTool(u, "Legend");
            if ((await legend.getAttribute("aria-pressed")) !== "true") await u.click(legend);
        });
    },

    checks: {
        "the Legend region lists the 'Disease set' layer": async (g) => {
            const legend = g.page.getByRole("region", { name: "Legend" });
            assert.ok(await legend.isVisible());
            assert.match(await legend.innerText(), /Disease set/);
        },
        "the 12 genes carry their disease or target values": async (g) => {
            const marked = await g.session((s) =>
                s.data
                    .nodes()
                    .filter((n) => n.disease !== undefined && n.disease !== null)
                    .map((n) => [n.name, String(n.disease), String(n.target)])
                    .sort(),
            );
            assert.deepEqual(
                marked,
                [...DISEASE.map((n) => [n, "true", "false"]), ...TARGETS.map((n) => [n, "false", "true"])].sort(),
            );
        },
        "the Shortest path run from NIP1 to ACS2 finished with its nodes in order, NIP1 first and ACS2 last": async (
            g,
        ) => {
            const path = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "shortest-path");
                const result = s.results.get(run.id);
                return {
                    status: run.status,
                    on: s.data
                        .nodes()
                        .filter((n) => result.node(n.id)?.onPath)
                        .sort((a, b) => result.node(a.id).order - result.node(b.id).order)
                        .map((n) => n.name),
                };
            });
            assert.equal(path.status, "succeeded");
            assert.ok(path.on.length >= 2);
            assert.equal(path.on[0], TARGETS[0]);
            assert.equal(path.on.at(-1), DISEASE[0]);
        },
        "the 'Disease set' layer colors exactly the 6 disease genes": async (g) => {
            const painted = await g.session((s) =>
                s.data
                    .nodes()
                    .filter((n) => s.styles.explain({ node: n.id }).contributions.some((c) => c.name === "Disease set"))
                    .map((n) => n.name)
                    .sort(),
            );
            assert.deepEqual(painted, [...DISEASE].sort());
        },
        "the layout is the tree, and NIP1 is alone in its first layer": async (g) => {
            // the tree's default alignment, "vertical", lays each layer out as a column
            // (layout/src/indexed/bfs.ts), so a layer shares one x
            const facts = await g.session((s, root) => {
                const rootId = s.data.nodes().find((n) => n.name === root).id;
                const at = s.data.nodes({ scope: "visible" }).map((n) => [n.id, s.positions.get(n.id)?.x]);
                const rootX = s.positions.get(rootId).x;
                return {
                    id: s.layout.id,
                    level: at.filter(([, x]) => Math.abs(x - rootX) < 1e-6).map(([id]) => id),
                    extreme: at.every(([, x]) => x <= rootX + 1e-6) || at.every(([, x]) => x >= rootX - 1e-6),
                    rootId,
                };
            }, TARGETS[0]);
            assert.equal(facts.id, "hierarchical");
            assert.deepEqual(facts.level, [facts.rootId], "the root is alone in its layer");
            assert.ok(facts.extreme, "the root's layer is the tree's first");
        },
        "what shows is the largest component, carrying the joined columns": async (g) => {
            const facts = await g.session((s) => ({
                visible: s.data.statistics({ scope: "visible" }).nodeCount,
                largest: s.data.statistics({ scope: "all" }).components.largestSize,
                joined: s.data.nodes({ scope: "visible" }).filter((n) => n.disease !== undefined && n.disease !== null)
                    .length,
            }));
            assert.equal(facts.visible, facts.largest);
            assert.equal(facts.joined, 12);
        },
    },

    pending: [
        {
            step: 5,
            action: "Compute set-to-set proximity with a degree-matched null and z-score",
            reason: "capability network-proximity-statistics is missing in the app: no package computes proximity, separation or DIAMOnD",
        },
        {
            step: 8,
            action: "Style nodes: Fill color by the z-score column (diverging)",
            reason: "needs the z-score column that pending step 5 would make (network-proximity-statistics is missing); the binding itself is the shared step bind-a-node-style-to-a-column",
        },
    ],
    knownBugs: [],
};
