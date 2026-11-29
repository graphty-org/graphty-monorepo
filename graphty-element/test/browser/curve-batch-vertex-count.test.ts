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
import { JOIN_TEMPLATE_VERTICES } from "../../src/meshes/edgeJoinShader";
import { CURVE_STRIDE } from "../../src/meshes/pulledCurve";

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
 * The copies of the join template a line batch draws each slot with: the most pieces any of its edges' curves draws,
 * rounded up to a multiple of 8 (`EdgeLineBatch.fitCurveTemplate`, #10423).
 * @param element - The element, every edge drawn in one batch.
 * @returns The copies.
 */
function templateCopies(element: Graphty): number {
    let longest = 0;
    for (const edge of element.graph.getDataManager().edges.values()) {
        longest = Math.max(longest, (edge.drawnCurve ?? []).length - 1);
    }

    return Math.ceil(longest / 8) * 8;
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
        const copies = templateCopies(element);
        assert.isBelow(copies, CURVE_STRIDE, "no curve of the ring is cut into the most pieces");
        assert.strictEqual(vertexWork(element, batch).vertices, slots * copies * JOIN_TEMPLATE_VERTICES);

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
        assert.strictEqual(vertices, straight * JOIN_TEMPLATE_VERTICES, "one join template a slot");
    });
});

describe.each(RENDERERS)("a straight line batch holding one self-loop on %s", (renderer) => {
    // A self-loop is a lone curve drawn from one slot whatever its style, so a batch of straight lines took the curve's
    // template the moment one loop joined it: every straight line ran 64 copies of the join template, 63 drawing
    // nothing (#10423). The template now holds a copy a piece of the batch's longest curve, the loop's.
    it("runs each slot as many copies as the loop has pieces, not 64", async () => {
        const element = await curved(renderer, "objects", { "edge.curvature": false });
        await element.session.data.addEdges([{ src: 0, dst: 0 }]);
        await operationQueueOf(element.graph).waitForCompletion();
        await element.waitForStableFrame();

        const batches = element.graph.scene.meshes.filter((mesh) => mesh.name.startsWith("edge-line")) as Mesh[];
        assert.lengthOf(batches, 1, "the straight lines and the loop share one batch");
        const [batch] = batches as [Mesh];
        const loop = [...element.graph.getDataManager().edges.values()].find((edge) => edge.srcId === edge.dstId);
        const pieces = (loop?.drawnCurve ?? []).length - 1;
        assert.isAtLeast(pieces, 2, "the loop is drawn as a curve");

        const slots = batch.forcedInstanceCount;
        assert.isAtLeast(slots, EDGES.length + 1, "every edge has a slot");
        const copies = Math.ceil(pieces / 8) * 8;
        assert.isBelow(copies, CURVE_STRIDE, "a loop is cut into fewer than the most pieces");
        const { vertices, draws } = vertexWork(element, batch);
        assert.strictEqual(draws, 1, "the batch draws once a frame");
        assert.strictEqual(vertices, slots * copies * JOIN_TEMPLATE_VERTICES, "a copy a piece of the loop, a slot");
    });
});
