/**
 * @file An arrow's end caption hangs at the same place against its node whatever the arrow type, in 2D and 3D, given
 * the same caption style and arrow size (issue #10945: round caps hung theirs half a cap further back, and an inverted
 * triangle a whole cap, because the caption hung from each cap's mesh origin instead of from where the cap meets the
 * node).
 */

import "../../src/graphty-element";

import type { Vector3 } from "@babylonjs/core";
import { afterEach, assert, describe, it } from "vitest";

import type { Graphty } from "../../index.js";
import { EdgeArrowTypes } from "../../src/config/EdgeStyle";
import { operationQueueOf } from "../../src/Graph";
import type { RichTextLabel } from "../../src/meshes/RichTextLabel";

/** Every arrow type that draws a cap. */
const TYPES = EdgeArrowTypes.options.filter((type) => type !== "none");

/** How close two captions must sit to count as the same place, in world units. */
const SAME_PLACE = 1e-3;

/** The caption style every arrow gets, the All Arrows stories' own. */
const TEXT_STYLE = { sizePx: 32, color: "#000000", background: "transparent", attachOffset: 1 };

const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

/**
 * One horizontal edge per arrow type, each with a captioned head and tail, drawn in an element of its own.
 * @param viewMode - The view mode.
 * @returns The element.
 */
async function mounted(viewMode: "2d" | "3d"): Promise<Graphty> {
    const element = document.createElement("graphty-element");
    element.style.display = "block";
    element.style.width = "480px";
    element.style.height = "480px";
    document.body.appendChild(element);
    cleanups.push(() => {
        element.remove();
    });
    await element.updateComplete;
    await element.setViewMode(viewMode);
    await operationQueueOf(element.graph).waitForCompletion();
    for (const type of TYPES) {
        await element.session.styles.add({
            name: type,
            target: "edge",
            selector: { match: "expression", where: `data.source == '${type}-src'` },
            set: {
                "edge.arrowHead": type,
                "edge.arrowHeadSize": 2,
                "edge.arrowHeadText": type,
                "edge.arrowHeadTextStyle": TEXT_STYLE,
                "edge.arrowTail": type,
                "edge.arrowTailSize": 2,
                "edge.arrowTailText": type,
                "edge.arrowTailTextStyle": TEXT_STYLE,
            },
        });
    }

    await element.session.data.addNodes(
        TYPES.flatMap((type, row) => [
            { id: `${type}-src`, position: { x: -6, y: row * 4, z: 0 } },
            { id: `${type}-dst`, position: { x: 6, y: row * 4, z: 0 } },
        ]),
    );
    await element.session.data.addEdges(TYPES.map((type) => ({ source: `${type}-src`, target: `${type}-dst` })));
    await element.graph.setLayout("fixed", { dim: 3 });
    await operationQueueOf(element.graph).waitForCompletion();
    await element.waitForStableFrame();

    return element;
}

/**
 * Where a caption's plane sits, in world space.
 * @param caption - The caption, or null when the edge built none.
 * @param what - Which caption, for the failure message.
 * @returns The position.
 */
function placeOf(caption: RichTextLabel | null, what: string): Vector3 {
    assert.isNotNull(caption, `${what} has a caption`);
    assert.isNotNull(caption.labelMesh, `${what}'s caption has a plane in the scene`);

    return caption.labelMesh.getAbsolutePosition();
}

/**
 * Each arrow type's head and tail caption, measured from the node at that end.
 * @param element - The element.
 * @returns The offsets, by arrow type.
 */
function captionOffsets(element: Graphty): Map<string, { head: Vector3; tail: Vector3 }> {
    const nodeAt = (id: string): Vector3 => {
        const node = element.graph.getNodes().find((candidate) => String(candidate.id) === id);
        assert.isDefined(node, `the graph holds ${id}`);

        return node.mesh.getAbsolutePosition();
    };
    const offsets = new Map<string, { head: Vector3; tail: Vector3 }>();
    for (const edge of element.graph.getDataManager().edges.values()) {
        const type = String(edge.srcId).replace(/-src$/, "");
        offsets.set(type, {
            head: placeOf(edge.arrowHeadText, `${type} head`).subtract(nodeAt(String(edge.dstId))),
            tail: placeOf(edge.arrowTailText, `${type} tail`).subtract(nodeAt(String(edge.srcId))),
        });
    }

    return offsets;
}

describe("an arrow's end captions sit at the same place for every arrow type", () => {
    for (const viewMode of ["3d", "2d"] as const) {
        it(`in ${viewMode}`, async () => {
            const offsets = captionOffsets(await mounted(viewMode));
            const normal = offsets.get("normal");
            assert.isDefined(normal, "the normal arrow is measured");
            for (const type of TYPES) {
                const at = offsets.get(type);
                assert.isDefined(at, `the ${type} arrow is measured`);
                for (const end of ["head", "tail"] as const) {
                    for (const axis of ["x", "y", "z"] as const) {
                        assert.closeTo(
                            at[end][axis],
                            normal[end][axis],
                            SAME_PLACE,
                            `${type} ${end} caption ${axis}: ${at[end].toString()} vs normal ${normal[end].toString()}`,
                        );
                    }
                }
            }
        });
    }
});
