/**
 * Loops nested on one node in an order the file does not hold: Cytoscape desktop nests a node's loops in its session
 * ids' hash order, graphty in the file's order, so the innermost loop of one drawing is another loop of the other. Paired
 * by paint, three of cx2-signor-aml's five loops on node 38 failed their route; with the program's loop order unknown,
 * each loop's route is judged against graphty's nearest loop on that node, one to one, and its paint against its own.
 */
import { assert, describe, it } from "vitest";

import { compareOracle } from "./compare-oracle";
import type { PEdge, PNode, PScene, Pt } from "./primitives";

const node = (id: string, cx: number, cy: number): PNode => ({
    id,
    cx,
    cy,
    w: 40,
    h: 30,
    shape: "ellipse",
    fill: { color: "#cccccc", opacity: 1, gradient: null },
    stroke: null,
    label: null,
});
const NODES = [node("a", 300, 300), node("b", 100, 100), node("c", 500, 100), node("d", 100, 380), node("e", 500, 380)];
/** A loop on `a`, from its outline's upper left round over its top to its upper right, `r` px round. */
const loop = (id: string, color: string, r: number): PEdge => ({
    id,
    source: "a",
    target: "a",
    points: Array.from({ length: 33 }, (_, i): Pt => {
        const t = Math.PI * (1.15 - (1.3 * i) / 32);
        return [300 + r * Math.cos(t), 285 - r - r * Math.sin(-t)];
    }),
    stroke: { color, opacity: 1, width: 2, dash: null, dashClass: "solid" },
    arrows: [],
    label: null,
});
const scene = (side: PScene["side"], edges: PEdge[]): PScene => ({
    side,
    width: 600,
    height: 480,
    background: "#ffffff",
    nodes: NODES,
    edges,
    groups: [],
    texts: [],
    strays: [],
});
const oracle = scene("oracle", [
    loop("a->a#g0", "#ff0000", 15),
    loop("a->a#g1", "#00aa00", 30),
    loop("a->a#g2", "#0000ff", 45),
]);
const graphty = scene("graphty", [loop("1", "#0000ff", 15), loop("2", "#00aa00", 30), loop("3", "#ff0000", 45)]);

describe("loops on one node nested in another order", () => {
    it("judges each loop's route against graphty's nearest loop where the program's order is unknown", () => {
        const report = compareOracle("t", oracle, graphty, null, { loopOrderUnknown: true });
        assert.strictEqual(report.properties["edge.route"].passRate, 1);
        assert.strictEqual(report.properties["edge.color"].passRate, 1);
    });

    it("judges each against the loop it pairs with by paint otherwise", () => {
        const report = compareOracle("t", oracle, graphty);
        assert.isBelow(report.properties["edge.route"].passRate ?? 1, 1);
        assert.strictEqual(report.properties["edge.color"].passRate, 1);
    });
});
