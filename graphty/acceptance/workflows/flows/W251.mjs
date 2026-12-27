/**
 * W251 ceRNA and miRNA-Target Networks: miRNA links with two test statistics
 * (fixtures/cerna-edges.csv) and RNA classes joined on (fixtures/cerna-nodes.csv), shape and
 * color by class, size by interactions, width by regulation similarity. The walk filters on both
 * statistics at once, then switches the saved filter off and on: off, the toolbar's filter chip
 * (with its Clear filters) goes, as nothing is hidden; on, it comes back.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-09.json, W251.
 */
import assert from "node:assert/strict";

import { hideRunLayers } from "../prepare-analysis.mjs";
import { applyLayout, bindStyle, cardCount, joinOntoNodes, look, runAlgorithm } from "../prepare-data.mjs";
import { filterDone, filterRange, filterStep, newFilter, place, useFilter } from "../steps.mjs";

let qualifying = null;

export default {
    id: "W251",
    name: "ceRNA and miRNA-Target Networks",
    data: "fixtures/cerna-edges.csv (40 links among 24 RNAs; 15 with hyper_p <= 0.01 and cor_p <= 0.05) and fixtures/cerna-nodes.csv",

    async prepare(p) {
        await p.openFile("cerna-edges.csv");
        const report = await joinOntoNodes(p, "cerna-nodes.csv", "id", [
            "rna_class",
            "symbol",
            "fold_change",
            "interactions",
        ]);
        // 23 RNAs have a link; m07 has none, so it is the one row not in the graph
        assert.deepEqual(
            { matched: report.matched, notInGraph: report.notInGraph },
            { matched: 23, notInGraph: 1 },
            JSON.stringify(report),
        );
        assert.deepEqual(
            await p.session((s) =>
                ["rna_class", "symbol", "fold_change", "interactions"].filter(
                    (name) => !s.data.attributes().some((a) => a.kind === "node" && a.name === name),
                ),
            ),
            [],
            "the join brought all four columns onto the nodes",
        );
        await bindStyle(p, "node.shape", "rna_class");
        await bindStyle(p, "node.color", "rna_class");
        await bindStyle(p, "node.size", "interactions");
        await bindStyle(p, "edge.width", "reg_sim");
        const degree = await runAlgorithm(p, "degree", "Degree");
        // Degree's color layer sits above the Everything layer and paints every node by degree
        // (the legend read "Color: Degree"), so the analyst switches it off to keep color by class
        await hideRunLayers(p, [degree]);
        await applyLayout(p, "force", { engine: "forceatlas2", options: { seed: 1 } });
        qualifying = await p.session((s) =>
            s.data
                .edges()
                .filter((e) => e.hyper_p <= 0.01 && e.cor_p <= 0.05)
                .map((e) => e.id)
                .sort(),
        );
        assert.equal(qualifying.length, 15);
    },

    async walk(u) {
        await u.step("5. Filter on two statistics at once", async () => {
            // the graph's own Filters (every source), not the first source's: after the join the
            // cerna-nodes.csv source is the one open, and a card there filters only its rows
            await newFilter(u, "edges", "All", null);
            await filterStep(u, "hyper_p", "Keep");
            await filterRange(u, "hyper_p", { to: 0.01 });
            await filterStep(u, "cor_p", "Keep");
            await filterRange(u, "cor_p", { to: 0.05 });
            await filterDone(u);
        });
        await u.step("6. Switch the saved filter off and on", async () => {
            await place(u, "Data");
            // the toolbar's filter chip and its Clear filters go while no card hides anything
            const clear = u.page.getByRole("button", { name: "Clear filters", exact: true });
            await clear.waitFor();
            await useFilter(u, null, false);
            await clear.waitFor({ state: "detached" });
            await useFilter(u, null, true);
            await clear.waitFor();
        });
    },

    checks: {
        "the two-condition filter shows exactly the 15 qualifying edges": async (g) => {
            const shown = await g.session((s) =>
                s.data
                    .edges({ scope: "visible" })
                    .map((e) => e.id)
                    .sort(),
            );
            assert.deepEqual(shown, qualifying);
            assert.deepEqual(await cardCount(g, "edges"), { shown: 15, total: 40 });
        },
        "the card is on and keeps its two conditions": async (g) => {
            const card = await g.session((s) => s.visibility.conditions[0]);
            assert.equal(card.on, true);
            const steps = card.rule.branches[0].steps.map((x) => `${x.op} ${x.rule.attribute} ${x.rule.max}`);
            assert.deepEqual(steps, ["keep data.hyper_p 0.01", "keep data.cor_p 0.05"], JSON.stringify(card.rule));
        },
        "shape and color give one value per RNA class": async (g) => {
            // the nodes the filter shows, as look reads them
            const nodes = await g.session((s) => s.data.nodes());
            for (const channel of ["node.shape", "node.color"]) {
                const drawn = await look(g, "node", channel);
                const per = new Map();
                for (const n of nodes)
                    per.set(n.rna_class, (per.get(n.rna_class) ?? new Set()).add(JSON.stringify(drawn[n.id])));
                assert.equal(per.size, 3);
                for (const v of per.values()) assert.equal(v.size, 1, channel);
                assert.equal(new Set([...per.values()].map((v) => [...v][0])).size, 3, `${channel}: 3 values`);
            }
        },
        "node size follows interactions and edge width follows reg_sim": async (g) => {
            const [nodes, sizes] = [await g.session((s) => s.data.nodes()), await look(g, "node", "node.size")];
            const n = [...nodes].sort((a, b) => a.interactions - b.interactions);
            for (let i = 1; i < n.length; i++) assert.ok(sizes[n[i].id] >= sizes[n[i - 1].id]);
            const [edges, widths] = [await g.session((s) => s.data.edges()), await look(g, "edge", "edge.width")];
            const e = [...edges].sort((a, b) => a.reg_sim - b.reg_sim);
            for (let i = 1; i < e.length; i++) assert.ok(widths[e[i].id] >= widths[e[i - 1].id]);
        },
        "every edge keeps hyper_p, cor_p and reg_sim, and Degree is on every node": async (g) => {
            const ok = await g.session((s) => ({
                edges: s.data
                    .edges({ scope: "graph" })
                    .every((e) => [e.hyper_p, e.cor_p, e.reg_sim].every((v) => typeof v === "number")),
                degree: s.data
                    .nodes({ scope: "graph" })
                    .every(
                        (n) =>
                            typeof s.results.get(s.runs.list().find((r) => r.algorithm === "degree")?.id)?.node(n.id)
                                ?.value === "number",
                    ),
            }));
            assert.deepEqual(ok, { edges: true, degree: true });
        },
    },

    pending: [
        {
            step: 7,
            action: "Check sign agreement across each triplet",
            reason: "missing: capability triplet-sign-consistency: no triplet sign check",
        },
        {
            step: 8,
            action: "Map gene symbols across namespaces",
            reason: "map-identifiers (pending: missing): Missing.",
        },
    ],
    knownBugs: [],
};
