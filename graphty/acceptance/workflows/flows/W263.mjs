/**
 * W263 Metapath Exploration and Prediction Explanation: a Hetionet-like extract
 * (fixtures/hetio-extract.graphml) with a duplicated gene folded into one, colored by type, edge
 * opacity by model importance, a name tooltip and a link prediction run. The walk opens the routes
 * between CPD-1 and DIS-4, keeps important edges and points at GENE-3 to read its tooltip.
 *
 * Against the plan: a walk cannot know where GENE-3 is drawn, so it centers the node first with
 * the Find box (Camera > Focus selected, at once under reduced motion) and rests the pointer on the
 * middle of the drawing, as a reader pointing at the node they just found would.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-09.json, W263.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { bindStyle, fixturePath, latestRoutes, runAlgorithm, simpleRoutes } from "../prepare-data.mjs";
import {
    centerNode,
    everyRoute,
    filterDone,
    filterRange,
    filterStep,
    hoverCanvasCenter,
    newFilter,
} from "../steps.mjs";

const GRAPHML = readFileSync(fixturePath("hetio-extract.graphml"), "utf8");
const fold = (id) => (id === "GENE-3 (copy)" ? "GENE-3" : id);
// the fixture's edges, with GENE-3 (copy) folded into GENE-3 as the prepared merge does
const EDGES = [...GRAPHML.matchAll(/source="([^"]+)" target="([^"]+)"/g)].map((m) => [fold(m[1]), fold(m[2])]);
// the fixture's edges of importance 0.5 or more, as "source->target", sorted
const IMPORTANT = [...GRAPHML.matchAll(/source="([^"]+)" target="([^"]+)">[^]*?key="e_importance">([^<]+)</g)]
    .filter((m) => Number(m[3]) >= 0.5)
    .map((m) => `${fold(m[1])}->${fold(m[2])}`)
    .sort();

export default {
    id: "W263",
    name: "Metapath Exploration and Prediction Explanation",
    data: "fixtures/hetio-extract.graphml (36 typed nodes, two of them one gene; 60 edges, 20 with importance >= 0.5)",

    async prepare(p) {
        await p.openFile("hetio-extract.graphml");
        // merge-matching-nodes: the two nodes sharing an entrez id folded into one
        await p.session(async (s) => {
            const byEntrez = new Map();
            for (const n of s.data.nodes())
                if (n.entrez) byEntrez.set(n.entrez, [...(byEntrez.get(n.entrez) ?? []), n.id]);
            for (const ids of byEntrez.values()) if (ids.length > 1) await s.data.mergeNodes(ids.sort());
        });
        await bindStyle(p, "node.color", "type");
        await bindStyle(p, "edge.opacity", "importance");
        // add-a-tooltip: the node's name as its tooltip, on the Everything layer
        await p.session(async (s) => {
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
            await s.styles.update(own.id, { encode: { ...own.encode, "node.tooltip": { template: ["{data.name}"] } } });
        });
        await runAlgorithm(p, "link-prediction", "Likely new links");
    },

    async walk(u) {
        await u.step("4. Open the paths between CPD-1 and DIS-4", () => everyRoute(u, "CPD-1", "DIS-4", 3));
        await u.step("9. Keep important edges only", async () => {
            await newFilter(u, "edges", "All");
            await filterStep(u, "importance", "Keep");
            await filterRange(u, "importance", { from: 0.5 });
            await filterDone(u);
        });
        await u.step("15. Point at a gene to read its provenance tooltip", async () => {
            await centerNode(u, "GENE-3");
            await u.key("Escape");
            await hoverCanvasCenter(u);
        });
    },

    checks: {
        "the pointer rests on GENE-3 and its tooltip shows its name": async (g) => {
            // tooltipText is the text a paint records whether or not the pointer is there
            assert.equal(await g.session((s) => s.selection.hovered), "GENE-3");
            const shown = await g.element((element) => element.getNode("GENE-3")?.tooltipText);
            assert.equal(shown, "GENE-3");
        },
        "three routes are listed, equal to every route of at most 3 edges": async (g) => {
            const run = await latestRoutes(g);
            assert.equal(run.routes.length, 3, JSON.stringify(run.routes));
            assert.deepEqual(run.routes, simpleRoutes(EDGES, "CPD-1", "DIS-4", 3, run.direction === "out"));
        },
        "the card keeps 20 edges and a CPD-1 to DIS-4 route survives": async (g) => {
            const shown = await g.session((s) =>
                s.data.edges({ scope: "visible" }).map((e) => [e.source, e.target, e.importance]),
            );
            // the shown edges by name, so a miss names the edges that should not be there
            const low = shown.filter((e) => typeof e[2] !== "number" || e[2] < 0.5);
            assert.deepEqual(low, [], "shown edges under 0.5, as graphty-element's records read them");
            assert.deepEqual(shown.map((e) => `${e[0]}->${e[1]}`).sort(), IMPORTANT);
            assert.equal(IMPORTANT.length, 20);
            const route = [
                ["CPD-1", "GENE-1"],
                ["GENE-1", "PW-1"],
                ["PW-1", "DIS-4"],
            ];
            for (const [a, b] of route)
                assert.ok(
                    shown.some((e) => e[0] === a && e[1] === b),
                    `${a} -> ${b} is shown`,
                );
        },
        "after the merge there is one GENE-3": async (g) => {
            const ids = await g.session((s) => s.data.nodes({ scope: "graph" }).map((n) => String(n.id)));
            assert.equal(ids.filter((id) => id.startsWith("GENE-3")).length, 1);
            assert.equal(ids.length, 35);
        },
        "edge opacity follows importance and a link prediction result exists": async (g) => {
            const pairs = await g.session((s) =>
                s.data.edges().map((e) => [e.importance, s.styles.explain({ edge: e.id }).merged["edge.opacity"]]),
            );
            const sorted = pairs.sort((a, b) => a[0] - b[0]);
            for (let i = 1; i < sorted.length; i++) assert.ok(sorted[i][1] >= sorted[i - 1][1]);
            assert.ok(sorted.at(-1)[1] > sorted[0][1]);
            assert.equal(
                await g.session((s) => s.runs.list().find((r) => r.algorithm === "link-prediction")?.status),
                "succeeded",
            );
        },
    },

    pending: [
        {
            step: 3,
            action: "Metapath table with p-values",
            reason: "search-for-a-pattern (pending: missing): Only Every route exists.",
        },
        {
            step: 8,
            action: "Join model edge importance onto existing edges after load",
            reason: "partial: joins onto edges after load are limited; the fixture carries importance on its edges instead",
        },
        {
            step: 17,
            action: "Answer subgraph provenance",
            reason: "ask-the-assistant (pending: assistant only): The Assistant needs a cloud provider key and sends data to that provider; acceptance tests run with no key. Testable only with a recorded or local provider.",
        },
    ],
    knownBugs: [
        {
            check: "the card keeps 20 edges and a CPD-1 to DIS-4 route survives",
            bug: 11680,
        },
    ],
};
