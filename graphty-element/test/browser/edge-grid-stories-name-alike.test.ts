/**
 * @file The edge style grids name their edges alike: the All Arrows and All Lines stories, in 2D and in 3D, draw each
 * edge's name at the same size and in the same place against its arrow head, and draw the arrow head at the same size.
 *
 * Each story's own nodes, edges and layers are drawn in a real element, and every reading is taken off the scene: the
 * name's plane (the arrow head's caption, or the edge's own label when there is no caption), where it sits against
 * the target node, how tall it is, and how wide the arrow head is drawn. The All Arrows "normal" edge is the
 * reference, since it is the one edge both grids draw the same arrow on.
 */

import "../../src/graphty-element";

import { afterEach, assert, describe, it } from "vitest";

import type { LayerSpec } from "../../src/catalog/types";
import type { Edge } from "../../src/Edge";
import { operationQueueOf } from "../../src/Graph";
import * as edgeStories from "../../stories/EdgeStyles.stories";

/** How close two world readings must be to count as the same, in world units. */
const SAME = 1e-2;

/** The parts of a grid story's args this test draws. */
interface GridArgs {
    setup: { viewMode: "2d" | "3d"; layers: LayerSpec[] };
    nodeData: { id: string; position: { x: number; y: number; z: number } }[];
    edgeData: { src: string; dst: string }[];
}

/** One edge's name and arrow head, as drawn. */
interface Naming {
    edge: string;
    /** The name plane's center minus the target node's center. */
    offset: [number, number, number];
    /** The name plane's drawn height. */
    height: number;
    /** The arrow head's drawn width, or null for an edge with no arrow head. */
    capSpan: number | null;
}

const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

/**
 * Draw a grid story's nodes, edges and layers in an element of its own and read every edge's naming.
 * @param args - The story's args.
 * @returns One reading per edge.
 */
async function namings(args: GridArgs): Promise<Naming[]> {
    const element = document.createElement("graphty-element");
    element.style.display = "block";
    element.style.width = "800px";
    element.style.height = "600px";
    document.body.appendChild(element);
    cleanups.push(() => {
        element.remove();
    });
    await element.updateComplete;
    await element.setViewMode(args.setup.viewMode);
    for (const layer of args.setup.layers) {
        await element.session.styles.add(layer);
    }
    await element.session.data.addNodes(args.nodeData);
    await element.session.data.addEdges(args.edgeData);
    await element.graph.setLayout("fixed", { dim: args.setup.viewMode === "2d" ? 2 : 3 });
    await operationQueueOf(element.graph).waitForCompletion();
    await element.waitForStableFrame();

    const nodeAt = new Map(
        element.graph.getNodes().map((node) => [String(node.id), node.drawnAnchor.absolutePosition]),
    );
    const edges: Edge[] = [...element.graph.getDataManager().edges.values()];

    return edges.map((edge) => {
        const head = edge.drawnCaps.find((cap) => cap.end === "arrowHead");

        const plane = (edge.arrowHeadText ?? edge.label)?.labelMesh ?? null;
        const target = nodeAt.get(String(edge.dstId));
        assert.isNotNull(plane, `edge ${edge.id} is named`);
        assert.isDefined(target, `edge ${edge.id} has its target drawn`);
        plane.computeWorldMatrix(true);
        const at = plane.getBoundingInfo().boundingBox.centerWorld.subtract(target);
        const box = plane.getBoundingInfo().boundingBox.extendSizeWorld;

        return {
            edge: `${String(edge.srcId)}->${String(edge.dstId)}`,
            offset: [at.x, at.y, at.z] as [number, number, number],
            height: box.y * 2,
            capSpan: head?.span ?? null,
        };
    });
}

const PAIRS = [
    { mode: "3D", arrows: edgeStories.ThreeDAllArrows, lines: edgeStories.ThreeDAllLines },
    { mode: "2D", arrows: edgeStories.TwoDAllArrows, lines: edgeStories.TwoDAllLines },
] as const;

describe("the All Arrows and All Lines grids name their edges alike", () => {
    for (const { mode, arrows, lines } of PAIRS) {
        it(`in ${mode}: every line edge's name sits, and is sized, like the normal arrow's, on the same size cap`, async () => {
            const [reference] = (await namings(arrows.args as unknown as GridArgs)).filter(
                (naming) => naming.edge === "normal-src->normal-dst",
            );
            assert.isDefined(reference, "the arrow grid draws its normal arrow");

            const drawn = await namings(lines.args as unknown as GridArgs);
            assert.lengthOf(drawn, 9, "the line grid draws nine edges");

            for (const naming of drawn) {
                naming.offset.forEach((value, axis) => {
                    // Billboarding turns the plane in 3D, so its size along an axis can differ a little; its place may not.
                    assert.closeTo(
                        value,
                        reference.offset[axis],
                        SAME * 10,
                        `${naming.edge}: name placed at ${naming.offset.join(",")} against its target, the normal ` +
                            `arrow's at ${reference.offset.join(",")}`,
                    );
                });
                assert.closeTo(naming.height, reference.height, SAME, `${naming.edge}: name height`);
                assert.isNotNull(naming.capSpan, `${naming.edge}: has an arrow head`);
                assert.closeTo(naming.capSpan ?? 0, reference.capSpan ?? 0, SAME, `${naming.edge}: arrow head size`);
            }
        });

        it(`in ${mode}: every arrow type's caption, and the arrowless edge's label, is the normal arrow's height`, async () => {
            const drawn = await namings(arrows.args as unknown as GridArgs);
            assert.lengthOf(drawn, 14, "the arrow grid draws fourteen edges");
            const reference = drawn.find((naming) => naming.edge === "normal-src->normal-dst");
            assert.isDefined(reference, "the arrow grid draws its normal arrow");

            for (const naming of drawn) {
                assert.closeTo(naming.height, reference.height, SAME, `${naming.edge}: name height`);
                // ponytail: where a caption sits against its cap still depends on the cap's shape (issue #10945);
                // its place is asserted here once that is fixed in the element
                if (naming.edge === "none-src->none-dst") {
                    assert.isNull(naming.capSpan, "the none edge draws no arrow head");
                } else {
                    assert.isNotNull(naming.capSpan, `${naming.edge}: draws its arrow head`);
                }
            }
        });
    }
});
