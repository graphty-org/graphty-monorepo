/**
 * W243 Overlay Data on a Curated Directed Pathway Map: expression joined onto a hand-drawn
 * pathway (fixtures/pathway-map.gexf, positions on every node), colored by fold change on a
 * diverging scale, with inhibition edges drawn with a tee. The walk searches a gene and checks the
 * curated drawing did not move.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-09.json, W243.
 */
import assert from "node:assert/strict";

import { bindStyle, joinOntoNodes, look, styleLayer } from "../prepare-data.mjs";
import { findNode } from "../steps.mjs";

// the map's own positions (fixtures/pathway-map.gexf, viz:position x and y)
const DRAWN = {
    TLR4: [0, 0],
    MYD88: [0, -60],
    IRAK4: [0, -120],
    IRAK1: [0, -180],
    TRAF6: [0, -240],
    MAP3K7: [0, -300],
    IKBKA: [-80, -360],
    IKBKB: [-160, -360],
    NFKBIA: [-120, -420],
    NFKB1: [-160, -480],
    RELA: [-80, -480],
    MAPK8: [120, -360],
    JUN: [80, -420],
    FOS: [160, -480],
};
const INHIBITIONS = ["NFKBIA>NFKB1", "NFKBIA>RELA", "MAPK8>FOS"];

/**
 * Every node's position, read from the element.
 * @param g the readers
 * @returns id to [x, y]
 */
const positions = (g) =>
    g.session((s) =>
        Object.fromEntries(s.data.nodes().map((n) => [n.id, [s.positions.get(n.id).x, s.positions.get(n.id).y]])),
    );

/**
 * Whether drawn positions are the file's, up to one scale and shift on each axis (graphty-element
 * may fit a file's coordinates into its scene).
 * @param at id to [x, y]
 */
function isTheDrawing(at) {
    for (const axis of [0, 1]) {
        const [a, b] = ["TLR4", "FOS"];
        const scale = (at[b][axis] - at[a][axis]) / (DRAWN[b][axis] - DRAWN[a][axis]);
        for (const [id, xy] of Object.entries(DRAWN)) {
            const want = at[a][axis] + (xy[axis] - DRAWN[a][axis]) * scale;
            assert.ok(
                Math.abs(at[id][axis] - want) < 1e-3 * Math.max(1, Math.abs(scale) * 500),
                `${id} axis ${axis}: ${at[id][axis]} is ${want}`,
            );
        }
    }
}

let before = null;

export default {
    id: "W243",
    name: "Overlay Data on a Curated Directed Pathway Map",
    data: "fixtures/pathway-map.gexf (14 genes with positions, 12 activation and 3 inhibition edges) and fixtures/pathway-expression.csv (12 of the genes and 2 ids not on the map)",

    async prepare(p) {
        await p.openFile("pathway-map.gexf");
        await joinOntoNodes(p, "pathway-expression.csv", "id", ["log2fc", "p"]);
        await bindStyle(p, "node.color", "log2fc", { midpoint: 0 });
        await styleLayer(p, {
            name: "Inhibition",
            target: "edge",
            selector: { match: "expression", where: "interaction == 'inhibition'" },
            set: { "edge.arrowHead": "tee" },
        });
        before = await positions({ session: p.session });
    },

    async walk(u) {
        await u.step("9. Search a gene on the curated map", () => findNode(u, "IRAK4"));
    },

    checks: {
        "IRAK4 alone is selected": async (g) => assert.deepEqual(await g.session((s) => s.selection.nodes), ["IRAK4"]),
        "the search moved no node": async (g) => assert.deepEqual(await positions(g), before),
        "the layout keeps the file's positions": async (g) => {
            assert.equal(await g.session((s) => s.layout.id), "fixed");
            isTheDrawing(await positions(g));
        },
        "the 12 joined genes carry log2fc; a negative and a positive differ in color; the unmatched keep the default":
            async (g) => {
                const [nodes, colors] = [await g.session((s) => s.data.nodes()), await look(g, "node", "node.color")];
                const joined = nodes.filter((n) => typeof n.log2fc === "number");
                assert.equal(joined.length, 12);
                const neg = joined.find((n) => n.log2fc < 0);
                const pos = joined.find((n) => n.log2fc > 0);
                assert.notEqual(colors[neg.id], colors[pos.id]);
                const [jun, fos] = [colors.JUN, colors.FOS];
                assert.equal(jun, fos, "the two genes without data share one color");
                assert.ok(!joined.some((n) => colors[n.id] === jun), "no gene with data is drawn in the no-data color");
            },
        "the color scale is diverging around 0": async (g) => {
            const kinds = await g.session((s) =>
                s.styles
                    .legend()
                    .filter((b) => b.channel === "node.color")
                    .map((b) => b.kind),
            );
            assert.ok(kinds.includes("diverging"), JSON.stringify(kinds));
        },
        "exactly the 3 inhibition edges end in a tee": async (g) => {
            const [edges, heads] = [await g.session((s) => s.data.edges()), await look(g, "edge", "edge.arrowHead")];
            const tees = edges.filter((e) => heads[e.id] === "tee").map((e) => `${e.source}>${e.target}`);
            assert.deepEqual(tees.sort(), [...INHIBITIONS].sort());
        },
    },

    pending: [
        {
            step: 2,
            action: "Load a KGML or GPML pathway file",
            reason: "missing: capability biological-network-formats: no KGML, GPML, SBGN or Reactome reader",
        },
        {
            step: 5,
            action: "Map Entrez/Ensembl/KEGG ids to map nodes",
            reason: "map-identifiers (pending: missing): Missing.",
        },
    ],
    knownBugs: [],
};
