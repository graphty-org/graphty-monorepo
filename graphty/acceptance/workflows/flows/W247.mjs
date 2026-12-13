/**
 * W247 WGCNA and Other Matrix-Derived Networks: topological-overlap pairs among 30 genes in three
 * modules (fixtures/tom-pairs.csv, fixtures/tom-genes.csv), thresholded at 0.2, with Degree as the
 * hub score, colored by module, sized by the score and laid out. The walk shows the legend.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-09.json, W247.
 */
import assert from "node:assert/strict";

import { hideRunLayers } from "../prepare-analysis.mjs";
import {
    applyLayout,
    bindStyle,
    cardCount,
    filterCard,
    layoutOf,
    legendShows,
    loadTables,
    look,
    rises,
    runAlgorithm,
} from "../prepare-data.mjs";
import { legend } from "../steps.mjs";

export default {
    id: "W247",
    name: "WGCNA and Other Matrix-Derived Networks",
    data: "fixtures/tom-pairs.csv (120 pairs among 30 genes; 40 at weight >= 0.2, all inside a module) and fixtures/tom-genes.csv (module and kME per gene)",

    async prepare(p) {
        await loadTables(p, {
            nodes: "tom-genes.csv",
            edges: "tom-pairs.csv",
            roles: { nodes: { key: "id" }, edges: { source: "gene1", target: "gene2", weight: "weight" } },
            directed: false,
        });
        await filterCard(p, {
            name: "TOM threshold",
            side: "edges",
            steps: [{ op: "keep", rule: { kind: "range", attribute: "data.weight", min: 0.2 } }],
        });
        const degree = await runAlgorithm(p, "degree", "Degree");
        // the Degree run's own color layer sits above the Everything layer and would paint over the
        // module colors, so the analyst switches it off (the result stays for the hub score)
        await hideRunLayers(p, [degree]);
        await p.session(async (s, id) => {
            await s.data.deriveScore("Hub score", [{ path: s.results.path(id), weight: 1 }], { kind: "node" });
        }, degree);
        await bindStyle(p, "node.color", "module");
        await bindStyle(p, "node.size", "Hub score");
        await bindStyle(p, "edge.width", "weight");
        await applyLayout(p, "force", { engine: "forceatlas2", options: { seed: 1 } });
    },

    async walk(u) {
        await u.step("10. Show the legend", () => legend(u));
    },

    checks: {
        "the Legend region lists the modules and the size by hub score": async (g) => {
            await legendShows(g, [
                ["node.color", "module"],
                ["node.size", "Hub score"],
            ]);
            const text = await g.page.getByRole("region", { name: "Legend" }).innerText();
            for (const m of ["turquoise", "blue", "brown"]) assert.match(text, new RegExp(m), `${m} in the legend`);
        },
        "the filter shows 40 of 120 edges": async (g) => {
            assert.deepEqual(await cardCount(g, "edges"), { shown: 40, total: 120 });
        },
        "every node has a Degree result and a Hub score": async (g) => {
            const bad = await g.session((s) =>
                s.data
                    .nodes()
                    .filter(
                        (n) =>
                            typeof n["Hub score"] !== "number" ||
                            typeof s.results
                                .get(s.runs.list().findLast((r) => r.algorithm === "degree")?.id)
                                ?.node(n.id)?.value !== "number",
                    )
                    .map((n) => n.id),
            );
            assert.deepEqual(bad, []);
        },
        "node color has exactly 3 values, one per module": async (g) => {
            const [nodes, colors] = [await g.session((s) => s.data.nodes()), await look(g, "node", "node.color")];
            const per = new Map();
            for (const n of nodes) per.set(n.module, (per.get(n.module) ?? new Set()).add(colors[n.id]));
            assert.deepEqual([...per.keys()].sort(), ["blue", "brown", "turquoise"]);
            for (const c of per.values()) assert.equal(c.size, 1);
            assert.equal(new Set(Object.values(colors)).size, 3);
        },
        "node size rises with Hub score": async (g) =>
            rises(
                await g.session((s) => s.data.nodes()),
                await look(g, "node", "node.size"),
                (n) => n["Hub score"],
                "node size",
            ),
        "edge width rises with weight": async (g) =>
            rises(
                await g.session((s) => s.data.edges()),
                await look(g, "edge", "edge.width"),
                (e) => e.weight,
                "edge width",
            ),
        "the 40 shown edges carry their weights and the layout is force with seed 1": async (g) => {
            const shown = await g.session((s) => s.data.edges({ scope: "visible" }).map((e) => e.weight));
            assert.equal(shown.length, 40);
            assert.ok(shown.every((w) => w >= 0.2));
            assert.deepEqual(await layoutOf(g), {
                id: "force",
                seed: 1,
            });
        },
    },

    pending: [
        {
            step: 6,
            action: "Combine kME (a data column) with connectivity into the hub score",
            reason: "partial: Combine into a score takes result columns only, not data columns such as kME",
        },
    ],
    knownBugs: [],
};
