/**
 * @file The ring that marks a selected node (`node.outerBorder*`) is drawn right outside the border the node shows
 * the camera, never over it and never off it, from any view (issue #10617). The selection halo and `node.outline`
 * these cases were first found on (#10406, #10426, #10437, #10503, and the halo painted over a solid's rings in
 * perspective) are gone; the ring draws the selection now:
 *
 * - a wide ellipse on a rolled 2D view, a tetrahedron in 2D, a box and a cone seen obliquely, a wide hexagon seen
 *   nearly edge-on, and a tetrahedron, a torus, a cone and a box seen in perspective;
 * - a capsule, an ellipse, a sphere, a box, a rectangle and a diamond with a border outside, centered or inside,
 *   through their corners, in 2D and 3D.
 *
 * WHAT IS MEASURED. One unlit red node with a blue border is drawn, then selected, its ring in yellow. Walking out
 * from the node's center on screen in eight directions: the ring must not cover any of the border the unselected
 * node showed, and must start right where the node's last pixel is, with no background between.
 */

import { Matrix, Vector3 } from "@babylonjs/core";
import { afterEach, assert, describe, it } from "vitest";

import { Graph, operationQueueOf } from "../../src/Graph";

const WIDTH = 640;
const HEIGHT = 480;

/** Pixels of blending allowed: border pixels lost under the ring, and background between the node and the ring. */
const SLACK = 3;

type Pixel = "fill" | "border" | "ring" | "other";
interface Walk {
    border: number;
    /** Background pixels between the node's last pixel and the ring; -1 when no ring was met. */
    gap: number;
}

const ORTHO = { orthoLeft: -6, orthoRight: 6, orthoTop: 4.5, orthoBottom: -4.5, pan: { x: 0, y: 0 } };
const WIDE_ORTHO = { orthoLeft: -10, orthoRight: 10, orthoTop: 7.5, orthoBottom: -7.5, pan: { x: 0, y: 0 } };
const OBLIQUE = { position: { x: 5, y: 5, z: -7.07 }, target: { x: 0, y: 0, z: 0 } };
const AT = (x: number, y: number, z: number): Record<string, unknown> => ({
    position: { x, y, z },
    target: { x: 0, y: 0, z: 0 },
});
const WIDE = { "node.width": 1.6, "node.height": 1 };

/**
 * Each view: the node, the camera, and whether the node is a flat shape seen nearly edge-on. A flat shape's fill,
 * border and ring are slabs of one depth side by side in its plane, so seen nearly edge-on the near side of each
 * stands in front of the outer part of the one inside it: the ring hides some of the border there, as the border
 * hides some of the fill. There the border must still show on every walk, and the ring must still meet the node.
 */
const VIEWS: {
    name: string;
    mode: "2d" | "3d";
    set: Record<string, unknown>;
    camera: Record<string, unknown>;
    edgeOn?: true;
}[] = [
    {
        name: "a wide ellipse on a rolled 2D view",
        mode: "2d",
        set: { "node.shape": "ellipse", "node.width": 4, "node.height": 2 },
        camera: { ...ORTHO, rotation: 0.8 },
    },
    { name: "a tetrahedron in 2D", mode: "2d", set: { "node.shape": "tetrahedron", "node.size": 1.5 }, camera: ORTHO },
    { name: "a box seen obliquely", mode: "3d", set: { "node.shape": "box", "node.size": 3 }, camera: OBLIQUE },
    { name: "a cone seen obliquely", mode: "3d", set: { "node.shape": "cone", "node.size": 3 }, camera: OBLIQUE },
    {
        name: "a wide hexagon seen 76 degrees off its front",
        mode: "3d",
        set: { "node.shape": "hexagon", "node.width": 4, "node.height": 2 },
        camera: AT(0, 9.7, -2.43),
        edgeOn: true,
    },
    {
        name: "a wide tetrahedron seen from behind",
        mode: "3d",
        set: { "node.shape": "tetrahedron", ...WIDE },
        camera: AT(0, 0, -7),
    },
    {
        name: "a tetrahedron seen in perspective",
        mode: "3d",
        set: { "node.shape": "tetrahedron" },
        camera: AT(5, 0, -5),
    },
    { name: "a torus seen in perspective", mode: "3d", set: { "node.shape": "torus" }, camera: AT(5, 0, -5) },
    {
        name: "a wide torus seen from above",
        mode: "3d",
        set: { "node.shape": "torus", ...WIDE },
        camera: AT(0, 6.8, -1.7),
    },
    {
        name: "a wide cone seen in perspective",
        mode: "3d",
        set: { "node.shape": "cone", ...WIDE },
        camera: AT(0, 5, -5),
    },
    {
        name: "a wide box seen in perspective",
        mode: "3d",
        set: { "node.shape": "box", ...WIDE },
        camera: AT(3.5, 3.5, -5),
    },
];

const BORDERS: { name: string; set: Record<string, unknown> }[] = [
    { name: "a capsule with no border", set: { "node.shape": "capsule", "node.borderWidth": 0 } },
    { name: "a capsule with an outside border", set: { "node.shape": "capsule", "node.borderWidth": 0.45 } },
    {
        name: "a wide ellipse with an outside border",
        set: { "node.shape": "ellipse", "node.width": 4, "node.height": 2, "node.borderWidth": 0.45 },
    },
    {
        name: "a sphere with an inside border",
        set: { "node.shape": "sphere", "node.borderWidth": 0.3, "node.borderPosition": "inside" },
    },
    {
        name: "a sphere with a centered border",
        set: { "node.shape": "sphere", "node.borderWidth": 0.3, "node.borderPosition": "center" },
    },
    ...(["box", "rectangle", "diamond"] as const).map((shape) => ({
        name: `a ${shape} with an inside border`,
        set: { "node.shape": shape, "node.borderWidth": 0.2, "node.borderPosition": "inside" },
    })),
    {
        name: "a wide diamond with an outside border",
        set: { "node.shape": "diamond", "node.width": 4, "node.height": 2, "node.borderWidth": 0.3 },
    },
];

describe("the selection ring is drawn against the border the node shows the camera", () => {
    let container: HTMLElement | undefined;
    let graph: Graph | undefined;

    afterEach(() => {
        graph?.dispose();
        container?.remove();
        graph = undefined;
        container = undefined;
    });

    /**
     * Draw one node with a border, under a camera, its selection ring in yellow when it is selected.
     * @param mode - The view mode.
     * @param set - The shape channels.
     * @param camera - The camera state.
     * @returns The graph.
     */
    async function draw(
        mode: "2d" | "3d",
        set: Record<string, unknown>,
        camera: Record<string, unknown>,
    ): Promise<Graph> {
        container = document.createElement("div");
        container.style.width = `${String(WIDTH)}px`;
        container.style.height = `${String(HEIGHT)}px`;
        document.body.appendChild(container);
        const g = new Graph(container);
        graph = g;
        await g.init();
        await g.setViewMode(mode);
        g.setSelectionStyle({ color: "#ffff00", opacity: 1 });
        await g.addNodes([{ id: "a", position: { x: 0, y: 0, z: 0 } }]);
        await g.setLayout("fixed", { dim: mode === "2d" ? 2 : 3 });
        await g.getSession().styles.add({
            name: "red node, blue border",
            target: "node",
            selector: { match: "everything" },
            set: {
                "node.unlit": true,
                "node.color": "#ff0000",
                "node.size": 2,
                "node.borderColor": "#0000ff",
                "node.borderWidth": 0.2,
                ...set,
            },
        });
        await settle(g);
        await g.setCameraState(camera, { animate: false });
        await settle(g);
        return g;
    }

    /**
     * Wait until the graph has drawn what it was given.
     * @param g - The graph.
     */
    async function settle(g: Graph): Promise<void> {
        await operationQueueOf(g).waitForCompletion();
        await g.waitForStableFrame();
        await g.scene.whenReadyAsync();
    }

    /**
     * Walks out from the node's center on screen in eight directions.
     * @param g - The graph.
     * @returns Each walk's border pixels, and its gap before the ring.
     */
    async function walks(g: Graph): Promise<Walk[]> {
        const { engine, scene } = g;
        scene.render();
        const width = engine.getRenderWidth();
        const height = engine.getRenderHeight();
        const pixels = (await engine.readPixels(0, 0, width, height)) as unknown as Uint8Array;
        const camera = scene.activeCamera;
        assert.isNotNull(camera);
        const mesh = g.getNode("a")?.mesh;
        assert.isOk(mesh);
        const s = Vector3.Project(
            mesh.getAbsolutePosition(),
            Matrix.Identity(),
            scene.getTransformMatrix(),
            camera.viewport.toGlobal(width, height),
        );
        const x0 = Math.round(s.x);
        const y0 = Math.round(height - s.y);
        const kind = (x: number, y: number): Pixel => {
            // rows are bottom-up as WebGL reads them
            const at = ((height - 1 - y) * width + x) * 4;
            const [r, gr, b] = [pixels[at], pixels[at + 1], pixels[at + 2]];
            if (r > 200 && gr < 80 && b < 80) {
                return "fill";
            }
            if (b > 150 && r < 80 && gr < 80) {
                return "border";
            }
            return r > 150 && gr > 150 && b < 100 ? "ring" : "other";
        };
        const inside = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < width && y < height;
        const walk = (dx: number, dy: number): Walk => {
            const counted: Walk = { border: 0, gap: -1 };
            let [x, y] = [x0, y0];
            let lastNode = 0;
            for (let step = 0; inside(x, y); step++) {
                const k = kind(x, y);
                if (k === "ring") {
                    counted.gap = step - lastNode - 1;
                    break;
                }
                if (k === "border") {
                    counted.border++;
                }
                if (k !== "other") {
                    lastNode = step;
                }
                x += dx;
                y += dy;
            }
            return counted;
        };
        return [walk(-1, 0), walk(1, 0), walk(0, -1), walk(0, 1), walk(-1, -1), walk(1, -1), walk(-1, 1), walk(1, 1)];
    }

    /**
     * Draw a node, then select it, and check its ring against its border on every walk.
     * @param mode - The view mode.
     * @param set - The shape and border channels.
     * @param camera - The camera state.
     * @param edgeOn - Whether the node is a flat shape seen nearly edge-on (see VIEWS).
     */
    async function ringsAgainstBorder(
        mode: "2d" | "3d",
        set: Record<string, unknown>,
        camera: Record<string, unknown>,
        edgeOn = false,
    ): Promise<void> {
        const g = await draw(mode, set, camera);
        const bare = await walks(g);
        await g.select({ nodes: ["a"] });
        await settle(g);
        const ringed = await walks(g);
        const seen = `selected ${JSON.stringify(ringed)}, bare ${JSON.stringify(bare)}`;
        const bordered = set["node.borderWidth"] !== 0;
        for (const [i, want] of bare.entries()) {
            if (bordered) {
                assert.isAbove(want.border, 0, `walk ${String(i)} crosses the bare node's border: ${seen}`);
            }
            const kept = edgeOn ? Math.min(1, want.border) : want.border - SLACK;
            assert.isAtLeast(ringed[i].border, kept, `walk ${String(i)} border covered: ${seen}`);
            assert.isAtLeast(ringed[i].gap, 0, `walk ${String(i)} meets the ring: ${seen}`);
            assert.isAtMost(ringed[i].gap, SLACK, `walk ${String(i)}: background between node and ring: ${seen}`);
        }
    }

    for (const { name, mode, set, camera, edgeOn } of VIEWS) {
        it(`rings ${name} against its border`, async () => {
            await ringsAgainstBorder(mode, set, camera, edgeOn);
        });
    }

    for (const mode of ["2d", "3d"] as const) {
        for (const { name, set } of BORDERS) {
            it(`rings ${name} against it in ${mode}`, async () => {
                // far enough out that the ring round the widest of them is on the canvas
                await ringsAgainstBorder(mode, set, mode === "2d" ? WIDE_ORTHO : AT(0, 0, -20));
            });
        }
    }
});
