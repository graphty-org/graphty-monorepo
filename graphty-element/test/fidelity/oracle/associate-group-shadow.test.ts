/**
 * A group's hard drop shadow: yEd draws `y:DropShadow` under a group as a copy of its box 4 px off, in a gray of its
 * own, before the group (graphml-magiclantern-architecture). That copy is the group's shadow, not a group of its own:
 * read as one, it took the group's label and the group was judged with none.
 */
import { assert, describe, it } from "vitest";

import { associate } from "./associate";
import { compareOracle } from "./compare-oracle";
import { boxOfPoints, type PGroup, type PNode, type Prim, type PScene, type Pt, type PText } from "./primitives";

const NODES: [string, number, number][] = [
    ["a", 150, 200],
    ["b", 350, 200],
    ["c", 550, 500],
    ["d", 100, 450],
    ["e", 300, 550],
    ["f", 620, 120],
];
const node = (id: string, cx: number, cy: number): PNode => ({
    id,
    cx,
    cy,
    w: 40,
    h: 40,
    shape: "rect",
    fill: { color: "#cccccc", opacity: 1, gradient: null },
    stroke: null,
    label: null,
});
const rect = (x0: number, y0: number, x1: number, y1: number): Pt[] => [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
];
const BOX = { x0: 100, y0: 120, x1: 400, y1: 260 };
const text = (content: string): PText => ({
    content,
    x: 300,
    y: 135,
    box: { x0: 300, y0: 124, x1: 390, y1: 138 },
    sizePx: 12,
    family: "sans-serif",
    weight: 400,
    style: "normal",
    anchor: "start",
    rotation: 0,
    color: "#000000",
    opacity: 1,
});
const group: PGroup = {
    id: "g",
    box: BOX,
    fill: { color: "#f2f0d8", opacity: 1, gradient: null },
    stroke: null,
    label: text("Boot process"),
    members: ["a", "b"],
};
const graphty: PScene = {
    side: "graphty",
    width: 700,
    height: 600,
    background: "#ffffff",
    nodes: NODES.map(([id, x, y]) => node(id, x, y)),
    edges: [],
    groups: [group],
    texts: [],
    strays: [],
};

/** The program's drawing: the shadow, the group's face, its label, then the nodes. */
function drawing(): Prim[] {
    let index = 0;
    const prim = (over: Partial<Prim> & { points: Pt[] }): Prim => ({
        index: index++,
        tag: "rect",
        kind: "shape",
        box: boxOfPoints(over.points),
        closed: true,
        corners: 4,
        fill: null,
        stroke: null,
        text: null,
        markers: { start: false, end: false },
        hint: null,
        ...over,
    });
    const shadow = prim({
        points: rect(BOX.x0 + 4, BOX.y0 + 4, BOX.x1 + 4, BOX.y1 + 4),
        fill: { color: "#d2d2d2", opacity: 1, gradient: null },
    });
    const face = prim({ points: rect(BOX.x0, BOX.y0, BOX.x1, BOX.y1), fill: group.fill });
    const label = prim({
        tag: "text",
        kind: "text",
        closed: false,
        points: rect(300, 124, 390, 138),
        text: text("Boot process"),
    });
    const nodes = NODES.map(([, x, y]) =>
        prim({ points: rect(x - 20, y - 20, x + 20, y + 20), fill: { color: "#cccccc", opacity: 1, gradient: null } }),
    );
    return [shadow, face, label, ...nodes];
}

describe("a group's drop shadow", () => {
    it("is the group's, and the group keeps its label", () => {
        const o = associate(drawing(), 700, 600, graphty).scene;
        assert.strictEqual(o.groups.length, 1);
        assert.strictEqual(o.groups[0].fill?.color, "#f2f0d8");
        assert.strictEqual(o.groups[0].label?.content, "Boot process");
        assert.lengthOf(o.strays, 0);
        const r = compareOracle("t", o, graphty);
        assert.strictEqual(r.properties["group.label"].passRate, 1);
        assert.strictEqual(r.properties["group.extra"].passRate, 1);
    });
});
