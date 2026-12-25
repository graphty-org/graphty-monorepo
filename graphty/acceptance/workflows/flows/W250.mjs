/**
 * W250 Metabolic Flux Overlay on a Curated Pathway Map: reaction fluxes and metabolite changes
 * joined onto a drawn metabolic map (fixtures/flux-map.gexf), reaction size by flux, metabolite
 * color by change, currency metabolites hidden. The walk replaces the first flux solution with the
 * second (fixtures/flux-b.csv: only PFK's flux differs), reads the receipt and searches a reaction
 * on the map.
 *
 * Against the plan: the Before / After switch of step 10 is the source-steps experiment's join
 * workspace, and the runner opens the app with no experiment for one test (tracked as bug
 * workflow-test-cannot-declare-features, #11728), so that part is pending; the replace and its receipt are
 * walked, and the receipt is read inside step 10, before the search's announcements.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-09.json, W250.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { bindStyle, filterCard, fixturePath, joinOntoNodes, look } from "../prepare-data.mjs";
import { findNode, place } from "../steps.mjs";

const CURRENCY = ["atp", "adp", "h2o", "nadh", "nad"];
// every node's drawn position in the GEXF file
const DRAWN = Object.fromEntries(
    [
        ...readFileSync(fixturePath("flux-map.gexf"), "utf8").matchAll(
            /<node id="([^"]+)"[\s\S]*?<viz:position x="([-\d.]+)" y="([-\d.]+)"/g,
        ),
    ].map((m) => [m[1], [Number(m[2]), Number(m[3])]]),
);
let before = null;

/**
 * Whether drawn positions are the file's, up to one scale and shift on each axis (graphty-element
 * may fit a file's coordinates into its scene).
 * @param at id to { x, y }
 */
function isTheDrawing(at) {
    ["x", "y"].forEach((axis, i) => {
        const ids = Object.keys(DRAWN).sort((a, b) => DRAWN[a][i] - DRAWN[b][i]);
        const [a, b] = [ids[0], ids.at(-1)];
        const scale = (at[b][axis] - at[a][axis]) / (DRAWN[b][i] - DRAWN[a][i]);
        for (const [id, xy] of Object.entries(DRAWN)) {
            const want = at[a][axis] + (xy[i] - DRAWN[a][i]) * scale;
            assert.ok(
                Math.abs(at[id][axis] - want) < 1e-3 * Math.max(1, Math.abs(scale) * 500),
                `${id} ${axis}: ${at[id][axis]} is ${want}`,
            );
        }
    });
}

/**
 * Every node's position.
 * @param g the readers (or p)
 * @returns id to { x, y }
 */
const positions = (g) =>
    g.session((s) =>
        Object.fromEntries(
            s.data
                .nodes({ scope: "graph" })
                .map((n) => [n.id, { x: s.positions.get(n.id).x, y: s.positions.get(n.id).y }]),
        ),
    );

export default {
    id: "W250",
    name: "Metabolic Flux Overlay on a Curated Pathway Map",
    data: "fixtures/flux-map.gexf (10 metabolites, 6 reactions, 20 links, drawn positions), fixtures/flux-a.csv and fixtures/metabolite-change.csv",

    async prepare(p) {
        await p.openFile("flux-map.gexf");
        await joinOntoNodes(p, "flux-a.csv", "id", ["flux"]);
        await joinOntoNodes(p, "metabolite-change.csv", "id", ["change"]);
        await bindStyle(p, "node.size", "flux");
        await bindStyle(p, "node.color", "change", { midpoint: 0 });
        await filterCard(p, {
            name: "Currency metabolites",
            side: "nodes",
            // a node id is read by a text rule (the card's "Node id" step); a column rule refuses "id"
            steps: [
                {
                    op: "except",
                    rule: {
                        kind: "text",
                        reads: "id",
                        mode: "regex",
                        text: `^(${CURRENCY.join("|")})$`,
                        caseSensitive: true,
                    },
                },
            ],
        });
        before = await positions(p);
    },

    async walk(u) {
        await u.step(
            "10. Compare the two flux solutions: Replace with file... flux-b.csv, then the receipt",
            async () => {
                await place(u, "Data");
                await u.page.getByRole("tab", { name: "Sources", exact: true }).click();
                await u.click("flux-a.csv menu");
                await u.upload(
                    u.page.getByRole("menuitem", { name: "Replace with file...", exact: true }),
                    "flux-b.csv",
                );
                // the receipt, as the status line speaks it (graphty/src/workspace/replace/commands.ts
                // replacedWords): one node changed, none added or removed, no edge counts, nothing
                // unbound. The toast's chips carry a hidden "Node" word, so their text is not this.
                await u.page
                    .getByRole("status")
                    .filter({ hasText: /^Replaced flux-a\.csv with flux-b\.csv: nodes 1 changed$/ })
                    .waitFor();
            },
        );
        await u.step("11. Search a reaction on the map", () => findNode(u, "PFK"));
    },

    checks: {
        "PFK is selected and did not move": async (g) => {
            assert.deepEqual(await g.session((s) => s.selection.nodes), ["PFK"]);
            assert.deepEqual(await positions(g), before);
        },
        "the map keeps the file's positions": async (g) => {
            assert.equal(await g.session((s) => s.layout.id), "fixed");
            isTheDrawing(await positions(g));
        },
        "after the replace PFK's flux is the second solution's, -6": async (g) => {
            assert.equal(await g.session((s) => s.data.node("PFK").flux), -6);
        },
        "11 of 16 nodes are shown, the 5 currency metabolites hidden": async (g) => {
            const shown = await g.session((s) => s.data.nodes({ scope: "visible" }).map((n) => n.id));
            assert.equal(shown.length, 11);
            for (const c of CURRENCY) assert.ok(!shown.includes(c), `${c} is hidden`);
        },
        "reaction size never shrinks as signed flux grows": async (g) => {
            const [nodes, sizes] = [await g.session((s) => s.data.nodes()), await look(g, "node", "node.size")];
            const rx = nodes.filter((n) => typeof n.flux === "number").sort((a, b) => a.flux - b.flux);
            assert.equal(rx.length, 6);
            for (let i = 1; i < rx.length; i++) assert.ok(sizes[rx[i].id] >= sizes[rx[i - 1].id], rx[i].id);
            assert.ok(sizes[rx.at(-1).id] > sizes[rx[0].id]);
        },
        "metabolite color follows change on a diverging scale": async (g) => {
            // every metabolite, the hidden currency ones too: the scale is over the whole column
            const m = await g.session((s) =>
                s.data
                    .nodes({ scope: "graph" })
                    .filter((n) => typeof n.change === "number")
                    .map((n) => ({
                        change: n.change,
                        color: s.styles.explain({ node: n.id }).merged["node.color"]?.hex,
                    })),
            );
            assert.equal(m.length, 10);
            const lo = m.reduce((a, b) => (a.change < b.change ? a : b));
            const hi = m.reduce((a, b) => (a.change > b.change ? a : b));
            assert.ok(lo.color && hi.color, JSON.stringify(m));
            assert.notEqual(lo.color, hi.color);
        },
    },

    pending: [
        {
            step: 1,
            action: "Load an Escher map or COBRA JSON / SBML model",
            reason: "missing: capability biological-network-formats: no COBRA JSON, Escher JSON or SBML reader",
        },
        {
            step: 5,
            action: "Width and color of reaction edges by flux (flux joined onto edges)",
            reason: "partial: a join after load puts values on nodes; joining flux onto existing edges is limited (join-an-edge-table partial)",
        },
        {
            step: 8,
            action: "Duplicate a currency node per reaction",
            reason: "missing: capability currency-node-handling: no split-node control",
        },
        {
            step: 10,
            action: "Read PFK as the only changed node on the Before / After switch (key B)",
            reason: "the plan runs with ?features=source-steps (the join workspace's Before / After switch), and the runner opens the app with no experiment unless the whole run is given --features source-steps (tracked as bug workflow-test-cannot-declare-features, #11728)",
        },
    ],
    knownBugs: [],
};
