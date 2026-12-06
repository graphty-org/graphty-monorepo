/**
 * @file A curve batch on `renderPath: "batched"` runs the vertex stage once for each of the join template's vertices a
 * piece, as the object path's curve batch does, not once for each of its 30 corners (issue #9486).
 *
 * A curve batch drew unindexed, 30 vertices a piece, and each of them worked out six points of its curve from the row
 * table: a still frame of 100,000 curved edges took about 40% more GPU time than the objects path, whose batch draws
 * the template's 14 vertices a piece, indexed. The batch now draws the template indexed: an instance a curve, whose
 * template is a copy of the join template for each piece it may draw (#10046).
 */

import "../../src/graphty-element";

import type { Mesh } from "@babylonjs/core";
import { afterEach, assert, describe, it } from "vitest";

import type { Graphty } from "../../index.js";
import { operationQueueOf } from "../../src/Graph";
import { JOIN_TEMPLATE_VERTICES, LEAN_TEMPLATE_OF } from "../../src/meshes/edgeJoinShader";
import { CURVE_RUN_COPIES, CURVE_STRIDE } from "../../src/meshes/pulledCurve";

const ADAPTER = (import.meta.env as Record<string, string | undefined>).GRAPHTY_BROWSER_GPU ?? "";
const RENDERERS = ADAPTER === "" ? (["webgl"] as const) : (["webgl", "webgpu"] as const);

/** A ring of nodes, each joined to the next and to the one three on. */
const NODES = Array.from({ length: 24 }, (_, id) => ({
    id,
    position: { x: Math.cos(id / 3.82) * 6, y: Math.sin(id / 3.82) * 6, z: 0 },
}));
const EDGES = NODES.flatMap((node) => [
    { src: node.id, dst: (node.id + 1) % NODES.length },
    { src: node.id, dst: (node.id + 3) % NODES.length },
]);

afterEach(() => {
    document.body.replaceChildren();
});

/**
 * Mount an element with every edge curved.
 * @param renderer - The renderer.
 * @param path - The render path.
 * @param look - What the edges' style sets besides a curve with no head.
 * @returns The element, settled.
 */
async function curved(
    renderer: "webgl" | "webgpu",
    path: "objects" | "batched" = "batched",
    look: Record<string, unknown> = {},
): Promise<Graphty> {
    const element = document.createElement("graphty-element");
    element.renderer = renderer;
    element.renderPath = path;
    element.style.display = "block";
    element.style.width = "400px";
    element.style.height = "300px";
    document.body.appendChild(element);
    await element.updateComplete;
    await operationQueueOf(element.graph).waitForCompletion();
    await element.session.data.addNodes(NODES);
    await element.session.data.addEdges(EDGES);
    await element.graph.setLayout("fixed", { dim: 3 });
    await element.session.styles.add({
        name: "curves",
        target: "edge",
        selector: { match: "everything" },
        set: { "edge.arrowHead": "none", "edge.curvature": true, "edge.fanned": false, ...look },
    } as never);
    await operationQueueOf(element.graph).waitForCompletion();
    await element.waitForStableFrame();
    return element;
}

/**
 * Render one frame and count the vertices the curve batch's draws ask the vertex stage for: an unindexed draw's
 * vertices, or an indexed draw's distinct vertices, times its instances.
 * @param element - The element.
 * @param batch - The curve batch's mesh.
 * @returns The vertices, and the draws counted.
 */
function vertexWork(element: Graphty, batch: Mesh): { vertices: number; draws: number } {
    const { scene } = element.graph;
    const engine = scene.getEngine();
    const indices = batch.getIndices() ?? [];
    let drawing = false;
    let vertices = 0;
    let draws = 0;
    const onDraw = batch.onBeforeDrawObservable;
    const observer = onDraw.add(() => {
        drawing = true;
    });
    const arrays = engine.drawArraysType.bind(engine);
    const elements = engine.drawElementsType.bind(engine);
    engine.drawArraysType = (fill, start, count, instances) => {
        if (drawing) {
            vertices += count * Math.max(1, instances ?? 0);
            draws++;
            drawing = false;
        }
        arrays(fill, start, count, instances);
    };
    engine.drawElementsType = (fill, start, count, instances) => {
        if (drawing) {
            const distinct = new Set(Array.from({ length: count }, (_, i) => indices[start + i])).size;
            vertices += distinct * Math.max(1, instances ?? 0);
            draws++;
            drawing = false;
        }
        elements(fill, start, count, instances);
    };
    try {
        scene.render();
    } finally {
        engine.drawArraysType = arrays;
        engine.drawElementsType = elements;
        onDraw.remove(observer);
    }

    return { vertices, draws };
}

/**
 * The slots a line batch's curves take: one for each `CURVE_RUN_COPIES` pieces of each (`Edge.placeCurveRun`, #10423).
 * @param element - The element, every edge drawn in one batch.
 * @returns The slots.
 */
function curveSlots(element: Graphty): number {
    let slots = 0;
    for (const edge of element.graph.getDataManager().edges.values()) {
        slots += Math.ceil(((edge.drawnCurve ?? [0]).length - 1) / CURVE_RUN_COPIES);
    }

    return slots;
}

describe.each(RENDERERS)("a curve batch's vertex work on %s", (renderer) => {
    it("runs the join template's vertices once a piece, not its corners", async () => {
        const element = await curved(renderer);
        assert.deepInclude(element.graph.rowCounts, { pulledEdges: EDGES.length, objectEdges: 0 });
        const batches = element.graph.scene.meshes.filter((mesh) => mesh.name.endsWith("|curve"));
        assert.lengthOf(batches, 1, "the curves are drawn from one curve batch");
        const [batch] = batches as [Mesh];

        let pieces = 0;
        for (const edge of element.graph.getDataManager().edges.values()) {
            const curve = edge.drawnCurve;
            assert.isNotNull(curve, "every edge is drawn as a curve");
            pieces += (curve ?? []).length - 1;
        }

        assert.isAbove(pieces, EDGES.length, "each curve is drawn in several pieces");
        const { vertices, draws } = vertexWork(element, batch);
        assert.strictEqual(draws, 1, "the batch draws once a frame");
        // one instance a curve, its template a copy of the join template a piece it may draw (#10046), as the object
        // path's batch draws a curve from one slot
        assert.strictEqual(
            vertices,
            EDGES.length * CURVE_STRIDE * JOIN_TEMPLATE_VERTICES,
            `${String(EDGES.length)} curves`,
        );
    });
});

describe.each(RENDERERS)("the objects path's line batches on %s", (renderer) => {
    /**
     * The flag each edge line batch was made with: whether its slots may draw whole curves (`curveRun`).
     * @param element - The element.
     * @returns One flag a batch.
     */
    function curveRuns(element: Graphty): boolean[] {
        return element.graph.scene.meshes
            .filter((mesh) => mesh.name.startsWith("edge-line") || mesh.name.startsWith("edge-style"))
            .map((mesh) => (mesh.metadata as { curveRun?: boolean } | null)?.curveRun === true);
    }

    it("lets a lone curve's batch draw whole curves", async () => {
        const element = await curved(renderer, "objects");
        const flags = curveRuns(element);
        assert.isNotEmpty(flags, "the edges are drawn from line batches");
        assert.isTrue(flags.every(Boolean), "every line batch may draw whole curves");
    });

    // A center arc is laid a slot a piece; a batch that also drew one whole curve drew every one of its slots from the
    // 64-copy template, and Data/File Styles GEXF's frame took 18 times as long under SwiftShader (#10349).
    it("keeps a center arc's batch on the one-piece template", async () => {
        const element = await curved(renderer, "objects", { "edge.arcRadius": 1 / 1.2 });
        const flags = curveRuns(element);
        assert.isNotEmpty(flags, "the edges are drawn from line batches");
        assert.isFalse(flags.some(Boolean), "no line batch of center arcs draws whole curves");
    });
});

describe.each(RENDERERS)("a line batch whose last curve left on %s", (renderer) => {
    // Once its first lone curve was placed, a batch drew every slot from the curve's template of `CURVE_STRIDE` copies
    // and kept it after the last curve left: a straight line ran 64 copies of the join template, 63 drawing nothing
    // (#10423). A batch holding curves keeps the template, so curves and straight lines of one width still draw in
    // row order in one draw (#9201, #10083).
    it("goes back to one join template a slot", async () => {
        const element = await curved(renderer, "objects");
        const [batch] = element.graph.scene.meshes.filter((mesh) => mesh.name.startsWith("edge-line")) as Mesh[];
        assert.isDefined(batch, "the curves are drawn from a line batch");
        const slots = batch.forcedInstanceCount;
        assert.strictEqual(slots, curveSlots(element), "a slot for each 8 pieces of each curve");
        assert.strictEqual(vertexWork(element, batch).vertices, slots * CURVE_RUN_COPIES * JOIN_TEMPLATE_VERTICES);

        await element.session.styles.add({
            name: "straight",
            target: "edge",
            selector: { match: "everything" },
            set: { "edge.curvature": false },
        } as never);
        await operationQueueOf(element.graph).waitForCompletion();
        await element.waitForStableFrame();

        assert.isFalse(batch.isDisposed(), "the straight lines are drawn from the same batch");
        const straight = batch.forcedInstanceCount;
        assert.isAtLeast(straight, EDGES.length, "every edge has a slot");
        const { vertices, draws } = vertexWork(element, batch);
        assert.strictEqual(draws, 1, "the batch draws once a frame");
        // straight lines meet no neighbor, so each slot draws the template's rectangle alone (#10725)
        assert.strictEqual(vertices, straight * LEAN_TEMPLATE_OF.length, "one join template's rectangle a slot");
    });
});

describe.each(RENDERERS)("a straight line batch holding one self-loop on %s", (renderer) => {
    // A self-loop is a lone curve whatever its style, so a batch of straight lines took the curve's template the
    // moment one loop joined it: every straight line ran 64 copies of the join template, 63 drawing nothing (#10423).
    it("runs each slot CURVE_RUN_COPIES copies, not 64", async () => {
        const element = await curved(renderer, "objects", { "edge.curvature": false });
        await element.session.data.addEdges([{ src: 0, dst: 0 }]);
        await operationQueueOf(element.graph).waitForCompletion();
        await element.waitForStableFrame();

        const batches = element.graph.scene.meshes.filter((mesh) => mesh.name.startsWith("edge-line")) as Mesh[];
        assert.lengthOf(batches, 1, "the straight lines and the loop share one batch");
        const [batch] = batches as [Mesh];
        const loop = [...element.graph.getDataManager().edges.values()].find((edge) => edge.srcId === edge.dstId);
        assert.isAtLeast((loop?.drawnCurve ?? []).length - 1, 2, "the loop is drawn as a curve");

        const slots = batch.forcedInstanceCount;
        assert.strictEqual(slots, EDGES.length + curveSlots(element), "a slot a straight edge, and the loop's");
        const { vertices, draws } = vertexWork(element, batch);
        assert.strictEqual(draws, 1, "the batch draws once a frame");
        assert.strictEqual(vertices, slots * CURVE_RUN_COPIES * JOIN_TEMPLATE_VERTICES, "8 copies a slot");
    });
});

describe.each(RENDERERS)("a line batch holding one long curve and 48 straight edges on %s", (renderer) => {
    // A long curve is cut into the most pieces, 64. Drawn from one slot, it made every slot of its batch run 64 copies
    // of the join template, so 48 straight edges cost 48 x 64 copies (#10423). Its parts now take a slot each, 8
    // pieces a slot, so the batch runs 8 copies a slot: the straight edges' one copy a slot, 8 times, plus the
    // curve's own 64 pieces, in one draw that keeps curves and straight lines in row order (#9201, #10083).
    it("runs the straight edges' slots 8 copies each and the curve's pieces once", async () => {
        const element = await curved(renderer, "objects", { "edge.curvature": false });
        await element.session.data.addNodes([
            { id: "far-a", position: { x: -60, y: 0, z: 0 } },
            { id: "far-b", position: { x: 60, y: 0, z: 0 } },
        ]);
        await element.session.styles.add({
            name: "long",
            target: "edge",
            selector: { match: "has", path: "data.long" },
            set: { "edge.curvature": true },
        } as never);
        await element.session.data.addEdges([{ src: "far-a", dst: "far-b", long: true }]);
        await operationQueueOf(element.graph).waitForCompletion();
        await element.waitForStableFrame();

        const batches = element.graph.scene.meshes.filter((mesh) => mesh.name.startsWith("edge-line")) as Mesh[];
        assert.lengthOf(batches, 1, "the straight lines and the curve share one batch");
        const [batch] = batches as [Mesh];
        const long = [...element.graph.getDataManager().edges.values()].find((edge) => edge.srcId === "far-a");
        const pieces = (long?.drawnCurve ?? []).length - 1;
        assert.strictEqual(pieces, CURVE_STRIDE, "the long curve is cut into the most pieces");

        const slots = batch.forcedInstanceCount;
        assert.strictEqual(slots, EDGES.length + pieces / CURVE_RUN_COPIES, "a slot a straight edge, 8 for the curve");
        const { vertices, draws } = vertexWork(element, batch);
        assert.strictEqual(draws, 1, "the batch draws once a frame");
        assert.strictEqual(
            vertices,
            (EDGES.length + pieces / CURVE_RUN_COPIES) * CURVE_RUN_COPIES * JOIN_TEMPLATE_VERTICES,
        );
        assert.isAtMost(
            vertices,
            CURVE_RUN_COPIES * (EDGES.length + pieces) * JOIN_TEMPLATE_VERTICES,
            "within 8 times the straight edges' one copy plus the curve's pieces",
        );
        assert.isBelow(vertices, (EDGES.length * CURVE_STRIDE * JOIN_TEMPLATE_VERTICES) / 6, "not 48 x 64 copies");
    });
});
