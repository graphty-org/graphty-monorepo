/**
 * @file A model node's underlay, overlay and shadow are built round the model, not round the shape the node was drawn
 * as while the model loaded, and at the model's drawn size (issue #10685: the plates were cached under the node's style
 * alone, so the placeholder's plate was handed back after the model landed, while the border, keyed per model, was
 * rebuilt; and a plate was laid out in the model's unit box, so its padding and depth were multiplied by the model's
 * scale).
 *
 * Measured on the plates' meshes, in the node's own frame scaled to the model's drawn size, against the model's own
 * box: in 2D the underlay and overlay reach their padding (up to a mitred corner's reach) past the model's box on every
 * side and the shadow is the
 * model's box moved by its offset; in 2D the underlay and the shadow lie just behind the model's back and the
 * overlay just before its front, each as thin as a plate is. An underlay and an overlay are drawn in the 2D view only
 * (their channels' drawnWhen), so in 3D the model has neither, and its shadow still lies just behind its back.
 */

import { type AbstractMesh, type InstancedMesh, Vector3, VertexBuffer } from "@babylonjs/core";
import { afterEach, assert, describe, it } from "vitest";

import type { Graphty } from "../../../index.js";
import { operationQueueOf } from "../../../src/Graph";
import { NodeMesh } from "../../../src/meshes/NodeMesh";
import { nodeInternals } from "../../../src/Node";
import { cleanups, drawnAsModel, mount, nextModelEvent } from "./helpers";

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

const SIZE = 4;
const PAD = 0.3;
const OFFSET = 0.3;
/** Drawn units per unit of size (no `sizeMode` set). */
const PER_SIZE = NodeMesh.extentPerSize(undefined);
/** The model's drawn scale: its largest extent, 1 in its own box, is drawn `SIZE` across. */
const UNIT = SIZE * PER_SIZE;
/** A plate's thickness: 0.02 of the node's extent, as NodeMesh builds it. */
const DEPTH = 0.02 * UNIT;
/** How far the outline traced from the model's triangles may differ from its box, in drawn units. */
const TRACE = 0.02 * UNIT;

/** A box in drawn units. */
interface Box {
    min: Vector3;
    max: Vector3;
}

/**
 * The sample person with an underlay, an overlay and a shadow, in an element of its own.
 * @param viewMode - The view mode.
 * @returns The element, once the person is drawn.
 */
async function person(viewMode: "2d" | "3d"): Promise<Graphty> {
    const element = await mount(400, 400);
    await element.setViewMode(viewMode);
    await operationQueueOf(element.graph).waitForCompletion();
    await element.session.data.addNodes([{ id: "n", position: { x: 0, y: 0, z: 0 } }]);
    await element.graph.setLayout("fixed", { dim: 3 });
    const drawn = nextModelEvent(element, (c) => c.ref === "asset:sample/person" && c.state === "drawn");
    await element.session.styles.add({
        name: "probe",
        target: "node",
        selector: { match: "ids", nodes: ["n"] },
        set: {
            "node.model": "asset:sample/person",
            "node.size": SIZE,
            "node.underlayColor": "#00ff00",
            "node.underlayOpacity": 1,
            "node.underlayPadding": PAD,
            "node.overlayColor": "#0000ff",
            "node.overlayOpacity": 0.5,
            "node.overlayPadding": PAD,
            "node.shadowColor": "#000000",
            "node.shadowOpacity": 0.5,
            "node.shadowOffsetX": OFFSET,
            "node.shadowOffsetY": OFFSET,
        },
    });
    await drawn;
    await operationQueueOf(element.graph).waitForCompletion();
    assert.isTrue(drawnAsModel(element.graph, "n"), "the node draws the person");
    await element.waitForStableFrame();

    return element;
}

/**
 * The box of a plate's own vertices, scaled to the model's drawn size.
 * @param mesh - The plate's instance.
 * @returns The box.
 */
function plateBox(mesh: AbstractMesh): Box {
    const positions = (mesh as InstancedMesh).sourceMesh.getVerticesData(VertexBuffer.PositionKind) ?? [];
    const [min, max] = [new Vector3(Infinity, Infinity, Infinity), new Vector3(-Infinity, -Infinity, -Infinity)];
    for (let i = 0; i < positions.length; i += 3) {
        const at = new Vector3(positions[i], positions[i + 1], positions[i + 2]).scaleInPlace(UNIT);
        min.minimizeInPlace(at);
        max.maximizeInPlace(at);
    }

    return { min, max };
}

/**
 * The node's model box and its plates' boxes, scaled to the model's drawn size.
 * @param element - The element.
 * @returns The boxes.
 */
function measured(element: Graphty): { model: Box; underlay: Box; overlay: Box; shadow: Box } {
    const node = element.graph.getDataManager().nodes.get("n");
    assert.isDefined(node);
    const drawn = nodeInternals.drawn(node);
    assert.isNotNull(drawn.underlay, "the node has an underlay");
    assert.isNotNull(drawn.overlay, "the node has an overlay");
    assert.strictEqual(drawn.shadow.length, 1, "the node has one shadow layer");
    const box = node.mesh.getBoundingInfo().boundingBox;
    const model = { min: box.minimum.scale(UNIT), max: box.maximum.scale(UNIT) };

    return {
        model,
        underlay: plateBox(drawn.underlay),
        overlay: plateBox(drawn.overlay),
        shadow: plateBox(drawn.shadow[0]),
    };
}

/**
 * Assert a plate lies just behind (or, for an overlay, just before) the model along z, as thin as a plate.
 * @param plate - The plate's box.
 * @param model - The model's box.
 * @param side - Where it lies: past the model's largest z (behind, as the view looks along +z) or its least.
 * @param name - The plate, for the messages.
 */
function assertBeside(plate: Box, model: Box, side: "behind" | "before", name: string): void {
    assert.closeTo(plate.max.z - plate.min.z, DEPTH, DEPTH * 0.05, `${name}: as thin as a plate`);
    if (side === "behind") {
        assert.isAtLeast(plate.min.z, model.max.z, `${name}: behind the model's back`);
        assert.isAtMost(plate.min.z - model.max.z, 4 * DEPTH, `${name}: just behind the model's back`);
    } else {
        assert.isAtMost(plate.max.z, model.min.z, `${name}: before the model's front`);
        assert.isAtMost(model.min.z - plate.max.z, 4 * DEPTH, `${name}: just before the model's front`);
    }
}

describe("a model node's underlay, overlay and shadow are built round the model (#10685)", () => {
    it("fits the plates to the model in 2D", async () => {
        const { model, underlay, overlay, shadow } = measured(await person("2d"));
        const pad = PAD * PER_SIZE;
        const [dx, dy] = [OFFSET * PER_SIZE, -OFFSET * PER_SIZE];

        for (const [name, plate] of [
            ["underlay", underlay],
            ["overlay", overlay],
        ] as const) {
            const reaches = {
                right: plate.max.x - model.max.x,
                left: model.min.x - plate.min.x,
                top: plate.max.y - model.max.y,
                bottom: model.min.y - plate.min.y,
            };
            for (const [side, reach] of Object.entries(reaches)) {
                // at least the padding everywhere; a corner of the person's outline cut square past its mitre
                // reaches further along an axis, but never twice the padding
                assert.isAtLeast(reach, pad - TRACE, `${name}: its padding past the model's ${side}`);
                assert.isAtMost(reach, 2 * pad + TRACE, `${name}: no more than its padding past the model's ${side}`);
            }
        }
        assert.closeTo(shadow.min.x, model.min.x + dx, TRACE, "shadow: the model's left, moved by its offset");
        assert.closeTo(shadow.max.x, model.max.x + dx, TRACE, "shadow: the model's right, moved by its offset");
        assert.closeTo(shadow.min.y, model.min.y + dy, TRACE, "shadow: the model's bottom, moved by its offset");
        assert.closeTo(shadow.max.y, model.max.y + dy, TRACE, "shadow: the model's top, moved by its offset");
        assertBeside(underlay, model, "behind", "underlay");
        assertBeside(shadow, model, "behind", "shadow");
        assertBeside(overlay, model, "before", "overlay");
    });

    it("puts the shadow at the model's back in 3D, and draws no underlay or overlay there", async () => {
        const element = await person("3d");
        const node = element.graph.getDataManager().nodes.get("n");
        assert.isDefined(node);
        const drawn = nodeInternals.drawn(node);
        assert.isNull(drawn.underlay, "no underlay in 3D (2D only)");
        assert.isNull(drawn.overlay, "no overlay in 3D (2D only)");
        assert.strictEqual(drawn.shadow.length, 1, "the node has one shadow layer");
        const box = node.mesh.getBoundingInfo().boundingBox;
        const model = { min: box.minimum.scale(UNIT), max: box.maximum.scale(UNIT) };
        assertBeside(plateBox(drawn.shadow[0]), model, "behind", "shadow");
    });
});
