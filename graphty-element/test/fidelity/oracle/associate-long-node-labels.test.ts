/**
 * A long label a program sets from its node's middle outward: Cytoscape desktop draws cx2-signor-aml's small-molecule
 * squares (18 px) with the words starting under the node, so "prostaglandin E2(1-)" (126 px wide) has its middle 63 px
 * from node 41's. Reached by the words' middle, they were out of the 60 px a small node reaches and were read as a
 * free text, and the node as unlabeled (label.present failed on 41 and 7). Reached by the words' nearest edge, they are
 * the node's.
 */
import { assert, describe, it } from "vitest";

import { associate } from "./associate";
import { type PNode, type Prim, type PScene, type PText } from "./primitives";

const square = (index: number, id: string, cx: number, cy: number): Prim => {
    const r = 9;
    const points: [number, number][] = [
        [cx - r, cy - r],
        [cx + r, cy - r],
        [cx + r, cy + r],
        [cx - r, cy + r],
        [cx - r, cy - r],
    ];
    return {
        index,
        tag: "path",
        kind: "shape",
        points,
        box: { x0: cx - r, y0: cy - r, x1: cx + r, y1: cy + r },
        closed: true,
        corners: 4,
        fill: { color: "#ffcc00", opacity: 1, gradient: null },
        stroke: null,
        text: null,
        markers: { start: false, end: false },
        hint: { role: "node", id, key: id },
    };
};
const words = (content: string, x0: number, y0: number, width: number): PText => ({
    content,
    x: x0,
    y: y0 + 11,
    box: { x0, y0, x1: x0 + width, y1: y0 + 14 },
    sizePx: 12,
    family: "Helvetica",
    weight: 400,
    style: "normal",
    anchor: "start",
    rotation: 0,
    color: "#262626",
    opacity: 1,
});
const text = (index: number, t: PText): Prim => ({
    index,
    tag: "text",
    kind: "text",
    points: [],
    box: t.box,
    closed: false,
    corners: 0,
    fill: null,
    stroke: null,
    text: t,
    markers: { start: false, end: false },
    hint: null,
});
const guideNode = (id: string, cx: number, cy: number, label: PText): PNode => ({
    id,
    cx,
    cy,
    w: 18,
    h: 18,
    shape: "rect",
    fill: { color: "#ffcc00", opacity: 1, gradient: null },
    stroke: null,
    label,
});
const guide = (nodes: PNode[]): PScene => ({
    side: "graphty",
    width: 600,
    height: 400,
    background: "#ffffff",
    nodes,
    edges: [],
    groups: [],
    texts: [],
    strays: [],
});

describe("a long label set from its node's middle outward", () => {
    it("is the node's, though the words' middle lies farther than a small node reaches", () => {
        const long = words("prostaglandin E2(1-)", 133, 110, 126);
        const prims = [square(0, "41", 135, 100), text(1, long)];
        const { scene } = associate(prims, 600, 400, guide([guideNode("41", 135, 100, long)]));
        assert.strictEqual(scene.nodes.find((n) => n.id === "41")?.label?.content, "prostaglandin E2(1-)");
    });

    it("stays a free text where even its nearest edge is out of reach", () => {
        const far = words("prostaglandin E2(1-)", 233, 110, 126);
        const prims = [square(0, "41", 135, 100), text(1, far)];
        const { scene } = associate(prims, 600, 400, guide([guideNode("41", 135, 100, far)]));
        assert.isNull(scene.nodes.find((n) => n.id === "41")?.label ?? null);
    });
});

/**
 * Two wrapped labels that overlap: Cytoscape Web draws cx2-imatinib-smpdb's reaction 11495 just above 11491, each
 * label stacked upward from its node, so 11491's third line "Tyrosine-protein kinase" lies nearer 11495's middle than
 * 11495's own first line with the same words. Taken line by line, nearest first, 11495 took 11491's line, and 11491,
 * whose four lines read together as its whole label, lost that line and was read as unlabeled.
 */
describe("two wrapped labels that overlap", () => {
    // each line centered on its node's x, its bottom at `bottom`, 16 px type, 8 px a character
    const line = (index: number, content: string, cx: number, bottom: number): Prim => {
        const width = 8 * content.length;
        return text(index, {
            ...words(content, cx - width / 2, bottom - 16, width),
            x: cx,
            y: bottom,
            box: { x0: cx - width / 2, y0: bottom - 16, x1: cx + width / 2, y1: bottom },
            sizePx: 16,
            anchor: "middle",
        });
    };
    const lower = ["BCR-ABL/GRB2/GAB2/SOS1", "complex activates", "Tyrosine-protein kinase", "JAK2"];
    const upper = ["Tyrosine-protein kinase", "JAK2 activates STAT5A", "homodimer complex"];
    const [lx, ly, ux, uy] = [276.6, 255.6, 261.7, 211.7];
    // in the order the program wrote them: the lower node's label first
    const prims = [
        square(0, "11491", lx, ly),
        square(1, "11495", ux, uy),
        ...lower.map((l, i) => line(2 + i, l, lx, ly - 8 - 16 * (lower.length - 1 - i))),
        ...upper.map((l, i) => line(6 + i, l, ux, uy - 8 - 16 * (upper.length - 1 - i))),
    ];
    const label = (lines: string[], cx: number, bottom: number): PText => ({
        ...words(lines.join("\n"), cx - 90, bottom - 16 * lines.length, 180),
        sizePx: 16,
    });
    const { scene } = associate(
        prims,
        600,
        400,
        guide([
            guideNode("11491", lx, ly, label(lower, lx, ly - 8)),
            guideNode("11495", ux, uy, label(upper, ux, uy - 8)),
        ]),
    );
    const read = (id: string): string | undefined =>
        scene.nodes
            .find((n) => n.id === id)
            ?.label?.content.replace(/\s+/g, " ")
            .trim();

    it("gives the lower node all four of its lines", () => {
        assert.strictEqual(read("11491"), lower.join(" "));
    });

    it("gives the upper node its own first line, not the lower node's", () => {
        assert.strictEqual(read("11495"), upper.join(" "));
    });
});
