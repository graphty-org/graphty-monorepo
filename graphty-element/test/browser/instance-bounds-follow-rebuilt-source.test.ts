/**
 * @file A node decoration shared between nodes (a shadow, an underlay, a border, a picture) is one source mesh with an
 * instance per node. Babylon copies the source's bounding box into an instance once, when it is made, so a source rebuilt
 * later (a solid's plate following the camera, a picture shaped when it loads) left every instance with the old box:
 * Babylon culled plates that were on screen and picked against the wrong box (issue #10678). Measured on the meshes:
 * every instance's own box equals its source's, and every instance with a vertex on the canvas is drawn.
 */

import "../../src/graphty-element";

import { type AbstractMesh, BoundingBox, type InstancedMesh, Matrix, Vector3, VertexBuffer } from "@babylonjs/core";
import { afterEach, assert, describe, it } from "vitest";

import type { Graphty } from "../../index.js";
import { operationQueueOf } from "../../src/Graph";
import { drag } from "../helpers/real-input";

const WIDTH = 480;
const HEIGHT = 360;

const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

/**
 * Nodes styled one way, in a view, settled.
 * @param view - 2D or 3D.
 * @param set - The nodes' style.
 * @param nodes - The nodes.
 * @returns The element.
 */
async function mounted(
    view: "2d" | "3d",
    set: Record<string, unknown>,
    nodes: { id: string; position: { x: number; y: number; z: number } }[],
): Promise<Graphty> {
    const element = document.createElement("graphty-element");
    element.style.display = "block";
    element.style.width = `${String(WIDTH)}px`;
    element.style.height = `${String(HEIGHT)}px`;
    document.body.appendChild(element);
    cleanups.push(() => {
        element.remove();
    });
    await element.updateComplete;
    await element.setViewMode(view);
    await operationQueueOf(element.graph).waitForCompletion();
    await element.session.styles.add({ name: "probe", target: "node", selector: { match: "everything" }, set });
    await element.session.data.addNodes(nodes);
    await element.graph.setLayout("fixed", { dim: view === "3d" ? 3 : 2 });
    await operationQueueOf(element.graph).waitForCompletion();
    await element.waitForStableFrame();
    return element;
}

/**
 * Every drawn instance whose own box is not its source's, by name.
 * @param element - The element.
 * @returns The names with the two boxes.
 */
function staleBoxes(element: Graphty): string[] {
    const stale: string[] = [];
    for (const mesh of element.graph.getScene().meshes) {
        if (mesh.getClassName() !== "InstancedMesh" || !mesh.isEnabled() || mesh.getBoundingInfo().isLocked) {
            continue;
        }
        const own = mesh.getBoundingInfo();
        const source = (mesh as InstancedMesh).sourceMesh.getBoundingInfo();
        // where Babylon culls and picks it: the source's box placed by the instance's own world matrix
        const placed = new BoundingBox(source.minimum, source.maximum, mesh.worldMatrixFromCache);
        const gap = Math.max(
            Vector3.Distance(own.minimum, source.minimum),
            Vector3.Distance(own.maximum, source.maximum),
            Vector3.Distance(own.boundingBox.minimumWorld, placed.minimumWorld),
            Vector3.Distance(own.boundingBox.maximumWorld, placed.maximumWorld),
        );
        if (gap > 1e-6) {
            stale.push(
                `${mesh.name}: ${own.minimum.toString()}..${own.maximum.toString()} vs ${source.minimum.toString()}..${source.maximum.toString()}`,
            );
        }
    }
    return stale;
}

/**
 * Whether any of an instance's vertices is in front of the camera and on the canvas.
 * @param element - The element.
 * @param mesh - The instance.
 * @returns True when one is.
 */
function onCanvas(element: Graphty, mesh: AbstractMesh): boolean {
    const scene = element.graph.getScene();
    const camera = scene.activeCamera;
    assert.isNotNull(camera);
    const engine = scene.getEngine();
    const viewport = camera.viewport.toGlobal(engine.getRenderWidth(), engine.getRenderHeight());
    const positions = (mesh as InstancedMesh).sourceMesh.getVerticesData(VertexBuffer.PositionKind) ?? [];
    const world = mesh.computeWorldMatrix(true);
    const view = camera.getViewMatrix();
    const ahead = scene.useRightHandedSystem ? -1 : 1;
    const at = new Vector3();
    for (let i = 0; i < positions.length; i += 3) {
        Vector3.TransformCoordinatesFromFloatsToRef(positions[i], positions[i + 1], positions[i + 2], world, at);
        if (Vector3.TransformCoordinates(at, view).z * ahead <= camera.minZ) {
            continue;
        }
        const p = Vector3.Project(at, Matrix.Identity(), scene.getTransformMatrix(), viewport);
        if (p.x > 0 && p.y > 0 && p.x < viewport.width && p.y < viewport.height) {
            return true;
        }
    }
    return false;
}

/**
 * Every visible instance with a vertex on the canvas that was not drawn in the last frame.
 * @param element - The element.
 * @returns Their names.
 */
function culledOnCanvas(element: Graphty): string[] {
    const scene = element.graph.getScene();
    const active = new Set(scene.getActiveMeshes().data);
    return scene.meshes
        .filter((m) => m.getClassName() === "InstancedMesh" && m.isEnabled() && m.isVisible && m.visibility > 0)
        .filter((m) => !active.has(m) && onCanvas(element, m))
        .map((m) => m.name);
}

/**
 * A picture of a size, as a local PNG `data:` URL.
 * @param width - Its width in pixels.
 * @param height - Its height in pixels.
 * @returns The URL.
 */
function picture(width: number, height: number): string {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    assert(context, "a 2D canvas");
    context.fillStyle = "#ff0000";
    context.fillRect(0, 0, width, height);
    return canvas.toDataURL("image/png");
}

describe("an instance of a rebuilt shared decoration", () => {
    it("keeps its source's box as a solid's shadow and underlay follow the camera", async () => {
        // deep boxes spread to the canvas edge, their offset shadow and padded underlay rebuilt on every turn
        const element = await mounted(
            "3d",
            {
                "node.shape": "box",
                "node.width": 2,
                "node.height": 1,
                "node.depth": 6,
                "node.shadowColor": "#ff0000",
                "node.shadowOffsetX": 1.5,
                "node.shadowOffsetY": 1,
                "node.underlayColor": "#00ff00",
                "node.underlayPadding": 1,
                "node.underlayOpacity": 1,
            },
            [
                { id: "a", position: { x: 0, y: 0, z: 0 } },
                { id: "b", position: { x: 14, y: 6, z: -4 } },
                { id: "c", position: { x: -14, y: -6, z: 5 } },
                { id: "d", position: { x: 8, y: -9, z: 9 } },
            ],
        );
        const canvas = element.graph.getScene().getEngine().getRenderingCanvas();
        assert.isNotNull(canvas);
        await drag(canvas, { x: 20, y: HEIGHT - 20 }, { x: 180, y: HEIGHT - 80 });
        await element.waitForStableFrame();

        const plates = element.graph
            .getScene()
            .meshes.filter((m) => m.getClassName() === "InstancedMesh" && /shadow|underlay/.test(m.name));
        assert.isAbove(plates.length, 0, "the plates are drawn");
        assert.deepEqual(staleBoxes(element), [], "every instance carries its source's box");
        assert.deepEqual(culledOnCanvas(element), [], "every instance on the canvas is drawn");
    });

    it("keeps its source's box when a node's picture loads after the instance is made", async () => {
        const element = await mounted(
            "2d",
            {
                "node.shape": "rectangle",
                "node.width": 4,
                "node.height": 4,
                "node.image": picture(64, 32),
                "node.imageFit": "contain",
            },
            [
                { id: "a", position: { x: 0, y: 0, z: 0 } },
                { id: "b", position: { x: 8, y: 0, z: 0 } },
            ],
        );
        const pictures = element.graph
            .getScene()
            .meshes.filter((m) => m.getClassName() === "InstancedMesh" && m.name.includes("image"));
        assert.isAbove(pictures.length, 0, "the pictures are drawn");
        // 2D draws its nodes outside Babylon's list of active meshes, so only the boxes are compared here
        assert.deepEqual(staleBoxes(element), [], "every instance carries its source's box");
    });
});
