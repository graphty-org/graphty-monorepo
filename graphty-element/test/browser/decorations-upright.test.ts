/**
 * @file `layoutBehavior.node.upright` keeps a solid node's chart and image the camera's way up as the 3D camera orbits.
 *
 * On a solid in 3D a node's face decorations turn to the camera's position with their up on the world's Y axis. The
 * element's 3D camera is a trackball, so after a tilt its up leaves that axis, and a left-right orbit then turned the
 * chart and the image clockwise or counter-clockwise on screen. Each case orbits by real pointer drags (a tilt, then a
 * sweep left and right) and reads each decoration's up from its world matrix, projected onto the screen. With the
 * option on, the up stays screen-up within 3 degrees at every stop. With it off, the card keeps today's facing (its
 * own x axis level with the world's ground) and the drags do turn it on screen, so the case is not vacuous.
 */

import { type AbstractMesh, Matrix, Vector3 } from "@babylonjs/core";
import { afterEach, assert, describe, it } from "vitest";

import { Graph, operationQueueOf } from "../../src/Graph";
import { nodeInternals } from "../../src/Node";
import { drag } from "../helpers/real-input";
import { asData } from "../helpers/testSetup";

const WIDTH = 400;
const HEIGHT = 300;
/** How far an upright card's up may lean on screen, in degrees. */
const UPRIGHT_TOLERANCE = 3;

/**
 * A small picture, as a data URL.
 * @returns The URL.
 */
function picture(): string {
    const canvas = document.createElement("canvas");
    canvas.width = 32;
    canvas.height = 32;
    const context = canvas.getContext("2d");
    assert.isNotNull(context);
    context.fillStyle = "#ff0000";
    context.fillRect(0, 0, 32, 32);
    return canvas.toDataURL("image/png");
}

let container: HTMLElement | undefined;
let graph: Graph | undefined;

afterEach(() => {
    graph?.dispose();
    container?.remove();
    graph = undefined;
    container = undefined;
});

/**
 * Mount a charted icosphere at the origin and a pictured one beside it, in 3D.
 * @param upright - The `layoutBehavior.node.upright` to set, or undefined to leave it unset.
 * @returns The graph.
 */
async function mount(upright: boolean | undefined): Promise<Graph> {
    container = document.createElement("div");
    container.style.width = `${String(WIDTH)}px`;
    container.style.height = `${String(HEIGHT)}px`;
    document.body.append(container);
    graph = new Graph(container);
    await graph.init();
    if (upright !== undefined) {
        graph.setLayoutBehavior({ node: { upright } });
    }
    await graph.setViewMode("3d");
    await graph.setLayout("fixed", { dim: 3 });
    await graph.addNode(asData({ id: "chart", position: { x: 0, y: 0, z: 0 } }));
    await graph.addNode(asData({ id: "image", position: { x: 4, y: 2, z: -3 } }));
    const session = graph.getSession();
    await session.styles.add({
        name: "gray",
        target: "node",
        selector: { match: "everything" },
        set: { "node.color": "#888888", "node.shape": "icosphere", "node.size": 2 },
    });
    await session.styles.add({
        name: "chart",
        target: "node",
        selector: { match: "ids", nodes: ["chart"] },
        set: { "node.chartValues": "1 3 2", "node.chartColors": "#ff0000 #00ff00 #0000ff" },
    });
    await session.styles.add({
        name: "image",
        target: "node",
        selector: { match: "ids", nodes: ["image"] },
        set: { "node.image": picture() },
    });
    await operationQueueOf(graph).waitForCompletion();
    await graph.waitForStableFrame();
    return graph;
}

/**
 * The decoration meshes a node draws.
 * @param g - The graph.
 * @param id - The node.
 * @returns Its decorations.
 */
function decorationsOf(g: Graph, id: string): AbstractMesh[] {
    const node = g.getDataManager().getNode(id);
    assert.isDefined(node);
    const meshes = nodeInternals.drawn(node).decorations;
    assert.isAbove(meshes.length, 0, `${id} draws a decoration`);
    return meshes;
}

/**
 * How far a decoration's up leans from screen-up, in degrees, read from its world matrix.
 * @param g - The graph.
 * @param mesh - The decoration.
 * @returns The signed lean.
 */
function screenLean(g: Graph, mesh: AbstractMesh): number {
    const camera = g.scene.activeCamera;
    assert.isNotNull(camera);
    const viewport = camera.viewport.toGlobal(g.engine.getRenderWidth(), g.engine.getRenderHeight());
    const transform = g.scene.getTransformMatrix();
    const world = mesh.getWorldMatrix();
    const center = world.getTranslation();
    const up = Vector3.TransformNormal(Vector3.Up(), world).normalize().scale(0.25);
    const a = Vector3.Project(center, Matrix.Identity(), transform, viewport);
    const b = Vector3.Project(center.add(up), Matrix.Identity(), transform, viewport);
    // Screen y grows downward.
    return (Math.atan2(b.x - a.x, a.y - b.y) * 180) / Math.PI;
}

/**
 * How far a decoration's own x axis rises out of the world's ground plane, in degrees: Babylon's position billboard
 * turns a card by yaw and pitch only, so its x stays level.
 * @param mesh - The decoration.
 * @returns The rise.
 */
function xRise(mesh: AbstractMesh): number {
    const x = Vector3.TransformNormal(Vector3.Right(), mesh.getWorldMatrix()).normalize();
    return (Math.asin(Math.abs(x.y)) * 180) / Math.PI;
}

/**
 * Orbit by real drags across empty canvas -- a tilt down the left edge, then sweeps along the bottom -- measuring
 * after each one.
 * @param g - The graph.
 * @param measure - Called after each drag, once the frame is drawn.
 */
async function orbitAndMeasure(g: Graph, measure: (where: string) => void): Promise<void> {
    const strokes: [string, { x: number; y: number }, { x: number; y: number }][] = [
        ["tilt", { x: 25, y: 50 }, { x: 25, y: 170 }],
        ["sweep right", { x: 50, y: 275 }, { x: 250, y: 275 }],
        ["sweep left", { x: 350, y: 275 }, { x: 100, y: 275 }],
        ["sweep right again", { x: 80, y: 285 }, { x: 370, y: 285 }],
    ];
    for (const [where, from, to] of strokes) {
        await drag(g.canvas, from, to);
        await g.waitForStableFrame();
        g.scene.render();
        measure(where);
    }
}

describe("layoutBehavior.node.upright", () => {
    it("keeps a chart and an image screen-up as the 3D camera orbits", async () => {
        const g = await mount(true);
        const meshes = [...decorationsOf(g, "chart"), ...decorationsOf(g, "image")];
        await orbitAndMeasure(g, (where) => {
            for (const mesh of meshes) {
                const lean = screenLean(g, mesh);
                assert.isAtMost(
                    Math.abs(lean),
                    UPRIGHT_TOLERANCE,
                    `${mesh.name} after ${where}: leans ${String(lean)}`,
                );
            }
        });
    });

    it("off by default: the cards keep a level x axis, and the orbit turns them on screen", async () => {
        const g = await mount(undefined);
        const meshes = [...decorationsOf(g, "chart"), ...decorationsOf(g, "image")];
        let mostLean = 0;
        await orbitAndMeasure(g, (where) => {
            for (const mesh of meshes) {
                assert.isAtMost(xRise(mesh), 0.5, `${mesh.name} after ${where} faces the camera as before`);
                mostLean = Math.max(mostLean, Math.abs(screenLean(g, mesh)));
            }
        });
        assert.isAbove(mostLean, 3 * UPRIGHT_TOLERANCE, "the drags roll the camera, so the option has work to do");
    });

    it("keeps a chart that replaces a flat node's shape screen-up, the node's box with it", async () => {
        const g = await mount(true);
        await g.getSession().styles.add({
            name: "chart in place",
            target: "node",
            selector: { match: "ids", nodes: ["chart"] },
            set: { "node.chartPlace": "replace" },
        });
        await operationQueueOf(g).waitForCompletion();
        await g.waitForStableFrame();
        const node = g.getDataManager().getNode("chart");
        assert.isDefined(node);
        const meshes = [node.mesh, ...decorationsOf(g, "chart")];
        await orbitAndMeasure(g, (where) => {
            for (const mesh of meshes) {
                const lean = screenLean(g, mesh);
                assert.isAtMost(
                    Math.abs(lean),
                    UPRIGHT_TOLERANCE,
                    `${mesh.name} after ${where}: leans ${String(lean)}`,
                );
            }
        });
    });

    it("turning it on redraws the cards upright without moving the camera", async () => {
        const g = await mount(false);
        const meshes = [...decorationsOf(g, "chart"), ...decorationsOf(g, "image")];
        let mostLean = 0;
        await orbitAndMeasure(g, () => {
            mostLean = Math.max(mostLean, ...meshes.map((mesh) => Math.abs(screenLean(g, mesh))));
        });
        assert.isAbove(mostLean, 3 * UPRIGHT_TOLERANCE, "the drags left the cards leaning");
        g.setLayoutBehavior({ node: { upright: true } });
        await g.waitForStableFrame();
        for (const mesh of meshes) {
            const lean = screenLean(g, mesh);
            assert.isAtMost(Math.abs(lean), UPRIGHT_TOLERANCE, `${mesh.name} leans ${String(lean)}`);
        }
    });
});
