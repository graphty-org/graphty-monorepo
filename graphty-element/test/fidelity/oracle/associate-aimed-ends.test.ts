/**
 * The oracle association's edge ends on nodes drawn on one another: a line whose end lands about as near two
 * overlapping nodes is the edge to the one it points at (cx-radiation-bibliography: Cytoscape desktop's three lines from
 * Gly-Tyr to MAPT, IFNG and F4/80, three boxes side by side and overlapping, were read one node round, so the dashed
 * line to MAPT was judged as graphty's solid edge to F4/80 and failed edge.dash and edge.route).
 */
import { assert, describe, it } from "vitest";

import { associate } from "./associate";
import { boxOfPoints, type PEdge, type PNode, type Prim, type PScene, type PStroke, type Pt } from "./primitives";

/** A rectangle's outline sampled every half pixel, as the SVG reader samples one. */
function rect(cx: number, cy: number, w: number, h: number): Pt[] {
    const corners: Pt[] = [
        [cx - w / 2, cy - h / 2],
        [cx + w / 2, cy - h / 2],
        [cx + w / 2, cy + h / 2],
        [cx - w / 2, cy + h / 2],
    ];
    const out: Pt[] = [];
    for (let i = 0; i < 4; i++) {
        const [a, b] = [corners[i], corners[(i + 1) % 4]];
        const n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.5);
        for (let k = 0; k < n; k++) {
            out.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
        }
    }
    return out;
}

const white = { color: "#ffffff", opacity: 1, gradient: null };
const border: PStroke = { color: "#999999", opacity: 1, width: 1.557, dash: null, dashClass: "solid", gradient: null };
const solid: PStroke = { color: "#009900", opacity: 1, width: 0.389, dash: null, dashClass: "solid", gradient: null };
const dashed: PStroke = { ...solid, dash: [1.557, 0.779], dashClass: "dashed" };

/** Cytoscape's boxes, in its SVG's frame: Gly-Tyr above, MAPT, IFNG and F4/80 side by side below, overlapping. */
const NODES: [string, number, number][] = [
    ["k1", 100, 100],
    ["k2", 1100, 100],
    ["k3", 100, 800],
    ["k4", 1100, 800],
    ["190", 417.1, 473.5],
    ["599", 398.0, 523.5],
    ["221", 420.5, 524.8],
    ["191", 446.7, 524.2],
];
const [W, H] = [54.9, 14];

const node = ([id, cx, cy]: [string, number, number]): PNode => ({
    id,
    cx,
    cy,
    w: W,
    h: H,
    shape: "rect",
    fill: white,
    stroke: border,
    label: null,
});
const edge = (target: string, stroke: PStroke): PEdge => ({
    id: `190->${target}`,
    source: "190",
    target,
    points: [],
    stroke,
    arrows: [],
    label: null,
});

describe("edge ends on nodes drawn on one another", () => {
    it("gives each line the node its last leg points at, not the nearest box its end touches", () => {
        const prims: Prim[] = [];
        const add = (over: Partial<Prim> & { points: Pt[] }): void => {
            prims.push({
                index: prims.length,
                tag: "path",
                kind: "shape",
                box: boxOfPoints(over.points),
                closed: true,
                corners: 4,
                fill: white,
                stroke: border,
                text: null,
                markers: { start: false, end: false },
                hint: null,
                ...over,
            });
        };
        for (const [, x, y] of NODES) {
            add({ points: rect(x, y, W, H) });
        }
        // Cytoscape desktop's lines, each stopped at its arrowhead's base 5 px short of the boxes; the solid line to
        // IFNG ends 0.5 px nearer MAPT's box than IFNG's, and comes first
        const line = (stroke: PStroke, points: Pt[]): void => {
            add({ kind: "path", closed: false, corners: 0, fill: null, stroke, points });
        };
        line(solid, [
            [417.479, 481.285],
            [419.594, 511.597],
        ]);
        line(solid, [
            [421.449, 481.186],
            [439.979, 512.738],
        ]);
        line(dashed, [
            [414.006, 481.245],
            [402.876, 510.659],
        ]);
        const guide: PScene = {
            side: "graphty",
            width: 1200,
            height: 900,
            background: "#ffffff",
            nodes: NODES.map(node),
            edges: [edge("599", dashed), edge("221", solid), edge("191", solid)],
            groups: [],
            texts: [],
            strays: [],
        };
        const read = associate(prims, 1200, 900, guide).scene.edges.map(
            (e) => `${e.source}->${e.target} ${e.stroke?.dashClass ?? "none"}`,
        );
        assert.sameMembers(read, ["190->599 dashed", "190->221 solid", "190->191 solid"]);
    });
});
