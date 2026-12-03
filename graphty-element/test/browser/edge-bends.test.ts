/**
 * @file An edge with `edge.bends` is drawn through its bends: straight segments from the source
 * node's surface, through each bend, to the target node's surface, the arrow head along the last
 * segment -- and rounded at the corners when it is also curved. Without bends the edge is one straight segment, as
 * before.
 */
import { afterEach, assert, beforeEach, describe, it } from "vitest";

import { Graph, operationQueueOf } from "../../src/Graph";
import { click } from "../helpers/real-input";

/** Two nodes eight units apart on the x axis. */
const NODES = [
    { id: "a", position: { x: 0, y: 0, z: 0 } },
    { id: "b", position: { x: 8, y: 0, z: 0 } },
];

/** A right-angle route: down four from the source, across, up to the target (y up). */
const ROUTE = "0,-0.5 1,-0.5";

describe("edges drawn through bends", () => {
    let container: HTMLElement;
    let graph: Graph;

    beforeEach(async () => {
        container = document.createElement("div");
        container.style.width = "640px";
        container.style.height = "480px";
        document.body.appendChild(container);
        graph = new Graph(container);
        await graph.init();
        await graph.addNodes(NODES);
        await graph.addEdges([{ src: "a", dst: "b" }]);
        await graph.setLayout("fixed", { dim: 3 });
    });

    afterEach(() => {
        graph.dispose();
        container.remove();
    });

    /**
     * Paint the edge and wait for it to be drawn.
     * @param set - The channels to write.
     * @returns The points its line is drawn through, or null for one straight segment.
     */
    async function drawn(set: Record<string, unknown>): Promise<[number, number][] | null> {
        await graph.getSession().styles.add({ name: "route", target: "edge", selector: { match: "everything" }, set });
        await operationQueueOf(graph).waitForCompletion();
        await graph.waitForStableFrame();
        const [edge] = graph.getDataManager().edges.values();
        return edge.drawnCurve?.map((v): [number, number] => [v.x, v.y]) ?? null;
    }

    it("draws one straight segment without bends", async () => {
        assert.isNull(await drawn({ "edge.width": 1 }));
    });

    it("draws straight segments through the bends, leaving and meeting the nodes along them", async () => {
        const points = await drawn({ "edge.bends": ROUTE });
        assert.isNotNull(points);
        const route = points ?? [];
        // start, the two bends, end: three segments
        assert.lengthOf(route, 4);
        const [start, b1, b2, end] = route;
        assert.closeTo(b1[0], 0, 1e-6);
        assert.closeTo(b1[1], -4, 1e-6);
        assert.closeTo(b2[0], 8, 1e-6);
        assert.closeTo(b2[1], -4, 1e-6);
        // the line leaves the source straight down, below its center, and reaches the target from below
        assert.closeTo(start[0], 0, 1e-6);
        assert.isBelow(start[1], 0);
        assert.isAbove(start[1], -4);
        assert.closeTo(end[0], 8, 1e-6);
        assert.isBelow(end[1], 0);
        // the arrow head points up the last segment, into the target
        const [edge] = graph.getDataManager().edges.values();
        const cap = edge.arrowCap;
        assert.isNotNull(cap);
        assert.closeTo(cap?.position.x ?? Number.NaN, 8, 1e-6);
    });

    it("keeps a corner under the arrow head, so the line meets the head along the last segment (#8840, #8844)", async () => {
        // the second bend lies 0.35 below the target's outline: under the head, nearer its tip than its back
        const route = (await drawn({ "edge.bends": "0,-0.1375 1,-0.1375" })) ?? [];
        assert.lengthOf(route, 4, "start, both bends, end");
        const [, , b2, end] = route;
        assert.closeTo(b2[0], 8, 1e-6);
        assert.closeTo(b2[1], -1.1, 1e-6);
        // the line ends on the head's axis, straight below the target, not off to the side of it
        assert.closeTo(end[0], 8, 1e-6);
    });

    it("rounds the corners when the edge is also curved", async () => {
        const route = (await drawn({ "edge.bends": ROUTE, "edge.curvature": true })) ?? [];
        // each of the two corners becomes a run of points, none of which is the corner itself
        assert.isAbove(route.length, 4);
        assert.isFalse(route.some(([x, y]) => Math.hypot(x, y + 4) < 1e-6));
    });

    // down two, across six, then up the diagonal into b: the middle segment's middle (3, -2) is not halfway along the
    // whole line (3.41, -2), nor the middle of the straight run between the two rounded corners (2.9, -2)
    for (const [what, set] of [
        ["a solid", {}],
        ["a dash-dot", { "edge.style": "dash-dot" }],
        ["a rounded solid", { "edge.curvature": true }],
        ["a rounded dash-dot", { "edge.style": "dash-dot", "edge.curvature": true }],
    ] as const) {
        it(`hangs ${what} line's label on the middle of its middle segment through its bends (#8190)`, async () => {
            await drawn({
                ...set,
                "edge.bends": "0,-0.25 0.75,-0.25",
                "edge.label": "e",
                "edge.labelStyle": { location: "top", attachOffset: 0 },
            });
            const [edge] = graph.getDataManager().edges.values();
            const at = edge.label?.labelMesh?.getAbsolutePosition();
            assert.isDefined(at, "the edge draws its label");
            assert.closeTo(at?.x ?? Number.NaN, 3, 1e-3);
        });
    }

    it("draws an arc through its one bend on the circle through both centers (edge.bendCurve arc)", async () => {
        // yEd's arc edge: the bend is the apex, 2 above the middle of the 8 between the centers
        const route =
            (await drawn({ "edge.bends": "0.5,0.25", "edge.curvature": true, "edge.bendCurve": "arc" })) ?? [];
        assert.isAbove(route.length, 3);
        // that circle's center is (4, -3) and its radius 5; every drawn point is on it, the ends cut at the outlines
        // within the 0.011 a 7.5-degree piece's middle strays from the circle
        for (const [x, y] of route) {
            assert.closeTo(Math.hypot(x - 4, y + 3), 5, 0.011);
        }
        // and the arc reaches the apex
        assert.closeTo(Math.max(...route.map(([, y]) => y)), 2, 0.011);
    });
});

// The owner (2026-10-18): "could we potentially support edge ports and edge bends in 3D?". They are
// supported in the 3D view with a stated rule (EdgeStyle `bends` and `sourcePort`): a route bends in
// the x-y plane, each bend's depth runs from the source's depth to the target's, and a port sits at
// its node center's depth.
describe("edges through bends and ports in the 3D view", () => {
    let container: HTMLElement;
    let graph: Graph;

    beforeEach(async () => {
        container = document.createElement("div");
        container.style.width = "640px";
        container.style.height = "480px";
        document.body.appendChild(container);
        graph = new Graph(container);
        await graph.init();
        // b is eight along x and four deep in z from a
        await graph.addNodes([
            { id: "a", position: { x: 0, y: 0, z: 0 } },
            { id: "b", position: { x: 8, y: 0, z: 4 } },
        ]);
        await graph.addEdges([{ src: "a", dst: "b" }]);
        await graph.setLayout("fixed", { dim: 3 });
    });

    afterEach(() => {
        graph.dispose();
        container.remove();
    });

    /**
     * Paint the edge and wait for it to be drawn.
     * @param set - The channels to write.
     * @returns The points its line is drawn through.
     */
    async function drawn3d(set: Record<string, unknown>): Promise<[number, number, number][]> {
        await graph.getSession().styles.add({ name: "route", target: "edge", selector: { match: "everything" }, set });
        await operationQueueOf(graph).waitForCompletion();
        await graph.waitForStableFrame();
        assert.isFalse(graph.is2D(), "the graph is drawn in 3D");
        const [edge] = graph.getDataManager().edges.values();
        return edge.drawnCurve?.map((v): [number, number, number] => [v.x, v.y, v.z]) ?? [];
    }

    it("bends in the x-y plane, each bend at its share of the way in depth", async () => {
        const route = await drawn3d({ "edge.bends": "0.5,0.25 0.75,0" });
        assert.lengthOf(route, 4, "start, both bends, end");
        const [start, b1, b2, end] = route;
        // halfway, a quarter of the 8 the centers are apart along x to the left (up in y)
        assert.closeTo(b1[0], 4, 1e-6);
        assert.closeTo(b1[1], 2, 1e-6);
        assert.closeTo(b1[2], 2, 1e-6);
        assert.closeTo(b2[0], 6, 1e-6);
        assert.closeTo(b2[1], 0, 1e-6);
        assert.closeTo(b2[2], 3, 1e-6);
        // the line leaves a straight toward the first bend and meets b along the last leg, from
        // (6, 0, 3) toward b's center (8, 0, 4), cut where it reaches b's outline
        assert.closeTo(start[1] / start[0], 0.5, 1e-6);
        assert.closeTo(start[2] / start[0], 0.5, 1e-6);
        assert.closeTo(end[1], 0, 1e-6);
        assert.closeTo((end[2] - 3) / (end[0] - 6), 0.5, 1e-6);
        assert.isAbove(end[0], 6);
    });

    it("leaves and meets the nodes at their ports, at each node center's depth", async () => {
        const route = await drawn3d({ "edge.sourcePort": "0,1", "edge.targetPort": "0,-1", "edge.bends": "0.5,0" });
        assert.isAtLeast(route.length, 3);
        const start = route[0];
        // the line leaves the top of a, straight above its center, at its depth
        assert.closeTo(start[0], 0, 1e-6);
        assert.isAbove(start[1], 0);
        assert.closeTo(start[2], 0, 1e-6);
        // and its arrow head points into the bottom of b, straight below its center, at its depth
        const [edge] = graph.getDataManager().edges.values();
        const cap = edge.arrowCap;
        assert.isNotNull(cap);
        assert.closeTo(cap?.position.x ?? Number.NaN, 8, 1e-6);
        assert.isBelow(cap?.position.y ?? Number.NaN, 0);
        assert.closeTo(cap?.position.z ?? Number.NaN, 4, 1e-6);
    });
});

describe("a self-loop drawn through a closed ring of bends", () => {
    let container: HTMLElement;
    let graph: Graph;

    beforeEach(async () => {
        container = document.createElement("div");
        container.style.width = "640px";
        container.style.height = "480px";
        document.body.appendChild(container);
        graph = new Graph(container);
        await graph.init();
        await graph.addNodes([{ id: "a", position: { x: 0, y: 0, z: 0 } }]);
        await graph.addEdges([{ src: "a", dst: "a" }]);
        await graph.setLayout("fixed", { dim: 3 });
    });

    afterEach(() => {
        graph.dispose();
        container.remove();
    });

    /**
     * A ring of bends round a point above the node, from its bottom all the way round and back to it.
     * @param cy - The ring's center above the node's, in node half sizes.
     * @param r - Its radius, in node half sizes.
     * @returns The bends.
     */
    function ring(cy: number, r: number): string {
        const points: string[] = [];
        for (let k = 0; k <= 24; k++) {
            const a = -Math.PI / 2 + (2 * Math.PI * (k % 24)) / 24;
            points.push(`${(r * Math.cos(a)).toFixed(4)},${(cy + r * Math.sin(a)).toFixed(4)}`);
        }
        return points.join(" ");
    }

    /**
     * Paint the loop's bends and wait for it to be drawn.
     * @param bends - The bends.
     * @returns The points its line is drawn through.
     */
    async function drawn(bends: string): Promise<[number, number][]> {
        await graph.getSession().styles.add({
            name: "ring",
            target: "edge",
            selector: { match: "everything" },
            set: { "edge.bends": bends, "edge.arrowHead": "none" },
        });
        await operationQueueOf(graph).waitForCompletion();
        await graph.waitForStableFrame();
        const [edge] = graph.getDataManager().edges.values();
        return edge.drawnCurve?.map((v): [number, number] => [v.x, v.y]) ?? [];
    }

    it("draws a ring that meets its node nowhere as the ring alone, as vis-network draws its circle", async () => {
        const [node] = graph.getDataManager().nodes.values();
        const half = node.drawnHalfExtents.y;
        // a ring three half sizes up, its bottom a half size clear of the node
        const points = await drawn(ring(3, 1.5));
        assert.lengthOf(points, 25, "the ring's points, closed, and no line out from the node");
        for (const [x, y] of points) {
            assert.isAbove(Math.hypot(x, y), 1.4 * half, "no point of the line is at the node");
        }
        assert.closeTo(points[0][0], points[24][0], 1e-6);
        assert.closeTo(points[0][1], points[24][1], 1e-6);
    });

    it("still runs a ring that crosses its node out of the node and back, cut at its outline", async () => {
        const [node] = graph.getDataManager().nodes.values();
        const half = node.drawnHalfExtents.y;
        const points = await drawn(ring(1.5, 1.5));
        // the ring's bottom lies inside the node: the line starts and ends on the node's outline
        assert.closeTo(Math.hypot(...points[0]), half, 0.05 * half);
        assert.closeTo(Math.hypot(...(points.at(-1) ?? [0, 0])), half, 0.05 * half);
    });

    it("measures the ring against the node's size, not the fill an inside border shrinks", async () => {
        // Gephi's loop, sized from its node's size, was drawn smaller by the node's inside border (gexf specimens)
        const [node] = graph.getDataManager().nodes.values();
        await graph.getSession().styles.add({
            name: "flat",
            target: "node",
            selector: { match: "everything" },
            set: { "node.shape": "ellipse" },
        });
        await drawn(ring(3, 1.5));
        // the node's size: what its flat ellipse draws without a border
        const half = node.drawnHalfExtents.y;
        await graph.getSession().styles.add({
            name: "border",
            target: "node",
            selector: { match: "everything" },
            set: {
                "node.shape": "ellipse",
                "node.borderWidth": 0.2,
                "node.borderPosition": "inside",
                "node.borderColor": "#000000",
            },
        });
        const points = await drawn(ring(3, 1.5));
        assert.isBelow(node.drawnHalfExtents.y, 0.9 * half, "the inside border shrinks the fill");
        // the ring's top is 4.5 half sizes of the node's size up, not 4.5 of its shrunk fill
        assert.closeTo(Math.max(...points.map(([, y]) => y)), 4.5 * half, 0.02 * half);
    });
});

describe("patterned lines drawn along their route (issue #3102)", () => {
    let container: HTMLElement;
    let graph: Graph;

    beforeEach(async () => {
        container = document.createElement("div");
        container.style.width = "640px";
        container.style.height = "480px";
        document.body.appendChild(container);
        graph = new Graph(container);
        await graph.init();
    });

    afterEach(() => {
        graph.dispose();
        container.remove();
    });

    /**
     * Add nodes and edges, paint every edge and wait for the drawing.
     * @param nodes - The nodes.
     * @param edges - The edges.
     * @param set - The channels to write.
     * @returns Where the first edge's pattern elements are drawn.
     */
    async function elements(
        nodes: typeof NODES,
        edges: { src: string; dst: string }[],
        set: Record<string, unknown>,
    ): Promise<[number, number][]> {
        await graph.addNodes(nodes);
        await graph.addEdges(edges);
        await graph.setLayout("fixed", { dim: 3 });
        await graph.getSession().styles.add({ name: "route", target: "edge", selector: { match: "everything" }, set });
        await operationQueueOf(graph).waitForCompletion();
        await graph.waitForStableFrame();
        const [edge] = graph.getDataManager().edges.values();
        return edge.drawnPattern.map((e): [number, number] => [e.position.x, e.position.y]);
    }

    for (const style of ["dash-dot", "forward-slash", "zigzag"]) {
        it(`lays a ${style} line's elements through its bends, round the corner, not straight across`, async () => {
            const drawn = await elements(NODES, [{ src: "a", dst: "b" }], { "edge.style": style, "edge.bends": ROUTE });
            assert.isAbove(drawn.length, 2);
            // the route runs four below the nodes; the straight line between them is y = 0
            assert.isTrue(
                drawn.some(([x, y]) => x > 2 && x < 6 && Math.abs(y + 4) < 1e-3),
                "elements on the bottom leg",
            );
            assert.isTrue(
                drawn.some(([x, y]) => Math.abs(x) < 1e-3 && y < -1),
                "elements on the leg down from a",
            );
        });
    }

    /** The legs of ROUTE between NODES: down from a, across, up into b, each with its direction. */
    const LEGS = [
        { from: [0, 0], to: [0, -4] },
        { from: [0, -4], to: [8, -4] },
        { from: [8, -4], to: [8, 0] },
    ];

    /**
     * The leg of ROUTE a point is on, within a tolerance.
     * @param x - The point's x.
     * @param y - The point's y.
     * @returns The leg's index, or -1 when the point is on none.
     */
    function legOf(x: number, y: number): number {
        return LEGS.findIndex(({ from, to }) => {
            const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
            const t = Math.max(0, Math.min(1, ((x - from[0]) * dx + (y - from[1]) * dy) / (dx * dx + dy * dy)));
            return Math.hypot(x - (from[0] + t * dx), y - (from[1] + t * dy)) < 1e-3;
        });
    }

    // A star, box or diamond line is a joined line whose shader draws its elements (issue #7404): it runs through the
    // route's corners as one run of pieces, with no element of its own.
    for (const style of ["star", "box", "diamond"]) {
        it(`draws a ${style} line through its bends as one joined line`, async () => {
            const drawn = await elements(NODES, [{ src: "a", dst: "b" }], { "edge.style": style, "edge.bends": ROUTE });
            assert.lengthOf(drawn, 0, "no pattern element of its own");
            const [edge] = graph.getDataManager().edges.values();
            const route = edge.drawnCurve ?? [];
            for (const [x, y] of [
                [0, -4],
                [8, -4],
            ]) {
                assert.isTrue(
                    route.some((p) => Math.hypot(p.x - x, p.y - y) < 1e-3),
                    `the run turns the corner at ${String(x)},${String(y)}`,
                );
            }
        });
    }

    // issue #3094: each of the element patterns, not only the ones #3102 tested
    for (const style of ["dash-dot", "sinewave", "zigzag"]) {
        it(`places every ${style} element on the bent route, pointing along the leg it sits on`, async () => {
            await elements(NODES, [{ src: "a", dst: "b" }], { "edge.style": style, "edge.bends": ROUTE });
            const [edge] = graph.getDataManager().edges.values();
            const pieces = edge.drawnPattern;
            assert.isAbove(pieces.length, 2);
            const legs = new Set<number>();
            for (const piece of pieces) {
                const { x, y } = piece.position;
                const leg = legOf(x, y);
                assert.notStrictEqual(leg, -1, `${style} element at ${x},${y} is off the bent route`);
                legs.add(leg);
                const direction = piece.drawnAppearance?.direction;
                assert.exists(direction, `${style} element has a direction`);
                const { from, to } = LEGS[leg];
                const along = Math.hypot(to[0] - from[0], to[1] - from[1]);
                const cos = (direction.x * (to[0] - from[0]) + direction.y * (to[1] - from[1])) / along;
                // an element on a corner may point along either leg it joins
                const corner = LEGS.some((l) => Math.hypot(x - l.to[0], y - l.to[1]) < 1e-3);
                assert.isTrue(corner || cos > 0.999, `${style} element at ${x},${y} points along its leg`);
            }
            assert.strictEqual(legs.size, 3, `${style} elements on every leg`);
        });

        it(`lays a curved ${style} line's elements along the curve`, async () => {
            await elements(NODES, [{ src: "a", dst: "b" }], { "edge.style": style, "edge.curvature": true });
            const [edge] = graph.getDataManager().edges.values();
            const route = edge.drawnCurve;
            assert.isNotNull(route, "the curve is a run of points");
            const pieces = edge.drawnPattern;
            assert.isAbove(pieces.length, 2);
            assert.isAbove(Math.max(...pieces.map((p) => Math.abs(p.position.y))), 0.2, "bowed off the chord");
            for (const { position: p } of pieces) {
                const near = route.slice(1).some((b, i) => {
                    const a = route[i];
                    const ab = b.subtract(a);
                    const t = Math.max(0, Math.min(1, p.subtract(a).dot(ab) / ab.lengthSquared()));
                    return p.subtract(a.add(ab.scale(t))).length() < 1e-3;
                });
                assert.isTrue(near, `${style} element at ${p.x},${p.y} is off the curve`);
            }
        });
    }

    it("draws a curved dash-dot line as its elements along the curve, not as a solid line", async () => {
        const drawn = await elements(NODES, [{ src: "a", dst: "b" }], {
            "edge.style": "dash-dot",
            "edge.curvature": true,
        });
        assert.isAbove(drawn.length, 2, "drawn as pattern elements");
        assert.isAbove(Math.max(...drawn.map(([, y]) => Math.abs(y))), 0.2, "bowed off the straight line");
    });

    /**
     * Click the canvas at a world point with the real mouse.
     * @param world - The point, in graph space.
     * @param world.x - Its x.
     * @param world.y - Its y.
     * @returns The edges the click selected.
     */
    async function clickAt(world: { x: number; y: number }): Promise<readonly string[]> {
        const canvas = container.querySelector("canvas");
        assert.isNotNull(canvas);
        await click(canvas, graph.worldToScreen({ ...world, z: 0 }));
        await operationQueueOf(graph).waitForCompletion();
        return graph.getSession().selection.edges;
    }

    const clicks: [string, Record<string, unknown>][] = [
        ["a curved dash-dot", { "edge.style": "dash-dot", "edge.curvature": true }],
        // a shallower route than ROUTE, so its bottom leg is inside the 480-pixel-high canvas
        ["a bent forward-slash", { "edge.style": "forward-slash", "edge.bends": "0,-0.2 1,-0.2" }],
    ];
    for (const [what, set] of clicks) {
        it(`selects ${what} line by a click on its drawn route, not on the straight line between its nodes`, async () => {
            const drawn = await elements(NODES, [{ src: "a", dst: "b" }], set);
            const [edge] = graph.getDataManager().edges.values();
            // the element farthest off the straight line y = 0, away from the nodes
            const [x, y] = drawn
                .filter(([px]) => px > 2 && px < 6)
                .reduce((far, p) => (Math.abs(p[1]) > Math.abs(far[1]) ? p : far));
            const off = graph.worldToScreen({ x, y, z: 0 });
            const chord = graph.worldToScreen({ x, y: 0, z: 0 });
            assert.isAbove(Math.hypot(off.x - chord.x, off.y - chord.y), 20, "the route is well off the chord");
            assert.isTrue(off.x > 0 && off.x < 640 && off.y > 0 && off.y < 480, "the point is on the canvas");

            assert.deepStrictEqual(await clickAt({ x, y }), [edge.id], "a click on the drawn route selects it");
            assert.deepStrictEqual(await clickAt({ x, y: 0 }), [], "a click on the empty chord does not");
        });
    }

    it("draws a patterned self-loop round its teardrop, out of its node and back", async () => {
        const one = [{ id: "a", position: { x: 0, y: 0, z: 0 } }];
        const drawn = await elements(one, [{ src: "a", dst: "a" }], { "edge.style": "forward-slash" });
        assert.isAbove(drawn.length, 2);
        const [node] = graph.getDataManager().nodes.values();
        const half = Math.max(node.drawnHalfExtents.x, node.drawnHalfExtents.y);
        assert.isAbove(Math.max(...drawn.map(([x, y]) => Math.hypot(x, y))), 1.5 * half, "the loop reaches out");
    });
});
