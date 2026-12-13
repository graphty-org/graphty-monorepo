/**
 * @file A 2D selection halo is the node's outline grown by one band, the same width all round, for every shape.
 *
 * THE DEFECT. A halo was a copy of the node's shape stretched on each axis, so a star's tips moved out further than its
 * notches and a triangle's corners further than its sides: the band was uneven, unlike the node's shadow, underlay and
 * outer border, which are its outline grown by a distance (issue #10949).
 *
 * WHAT IS MEASURED. Each shape is selected with the real mouse. The halo instance's triangles and the node's own,
 * placed in the scene and seen along the 2D camera's view, give two outlines; the halo's must lie on the node's grown by
 * the band ({@link growOutline}), everywhere within a tenth of the band.
 */

import "../../src/graphty-element";

import { type AbstractMesh, InstancedMesh, Vector3 } from "@babylonjs/core";
import { afterEach, assert, describe, it } from "vitest";

import type { Graphty } from "../../index.js";
import { flatShapeOutline, growOutline, outlineOfTriangles, type Point2 } from "../../src/meshes/shapeOutlines";
import { SELECTION_HALO_MESH } from "../../src/Node";
import { click } from "../helpers/real-input";

let element: Graphty | null = null;

afterEach(() => {
    element?.remove();
    element = null;
});

/** The halo's size over its node's: the selection style's default. */
const HALO_SCALE = 1.45;

const SHAPES: { id: string; shape: string; set: Record<string, unknown> }[] = [
    { id: "circle", shape: "ellipse", set: {} },
    { id: "box", shape: "rectangle", set: {} },
    { id: "star", shape: "star", set: {} },
    { id: "triangle", shape: "triangle", set: {} },
    { id: "ellipse", shape: "ellipse", set: { "node.width": 2, "node.height": 1 } },
];

/**
 * A mesh's outline seen along the 2D camera's view (+z), in scene units, about a center.
 * @param mesh - The mesh, placed.
 * @param center - The point the outline is measured about.
 * @returns The outline, counter-clockwise.
 */
function outlineOf(mesh: AbstractMesh, center: Vector3): Point2[] {
    const world = mesh.computeWorldMatrix(true);
    const positions = mesh.getVerticesData("position") ?? [];
    const points = Array.from({ length: positions.length / 3 }, (_, i): Point2 => {
        const p = Vector3.TransformCoordinates(
            new Vector3(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]),
            world,
        );
        return [p.x - center.x, p.y - center.y];
    });
    return outlineOfTriangles(points, mesh.getIndices() ?? []);
}

/**
 * How far a point is from the nearest side of an outline.
 * @param p - The point.
 * @param outline - The outline.
 * @returns The distance.
 */
function distanceTo(p: Point2, outline: Point2[]): number {
    let nearest = Infinity;
    outline.forEach(([ax, ay], i) => {
        const [bx, by] = outline[(i + 1) % outline.length];
        const [dx, dy] = [bx - ax, by - ay];
        const t = Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / (dx * dx + dy * dy || 1)));
        nearest = Math.min(nearest, Math.hypot(p[0] - ax - t * dx, p[1] - ay - t * dy));
    });
    return nearest;
}

describe("a 2D selection halo", () => {
    it("is its node's outline grown by one even band, for every shape", async () => {
        element = document.createElement("graphty-element");
        element.style.cssText = "display:block;width:400px;height:400px";
        element.viewMode = "2d";
        element.renderPath = "objects";
        document.body.appendChild(element);
        await element.updateComplete;
        await element.session.data.addNodes(
            SHAPES.map(({ id }, i) => ({ id, position: { x: (i % 3) * 4, y: Math.floor(i / 3) * 4, z: 0 } })),
        );
        for (const { id, shape, set } of SHAPES) {
            await element.session.styles.add({
                name: id,
                target: "node",
                selector: { match: "ids", nodes: [id] },
                set: { ...set, "node.shape": shape, "node.size": 1.5, "node.haloScale": HALO_SCALE },
            });
        }
        await element.graph.setLayout("fixed", { dim: 2 });
        await element.waitForSettled();
        await element.zoomToNodes(SHAPES.map(({ id }) => id));
        await element.waitForStableFrame();

        for (const [i, { id }] of SHAPES.entries()) {
            const at = element.nodeScreenPosition(id);
            assert.isTrue(at?.visible === true, `${id} is on screen`);
            if (at === undefined) {
                throw new Error("unreachable");
            }
            await click(element, at, i > 0 ? { shift: true } : undefined);
            await element.waitForStableFrame();
        }
        assert.sameMembers(
            [...element.session.selection.nodes],
            SHAPES.map(({ id }) => id),
            "every node is selected",
        );

        const { scene } = element.graph;
        const halos = scene.meshes.filter(
            (m): m is InstancedMesh =>
                m instanceof InstancedMesh && m.sourceMesh.name.startsWith(SELECTION_HALO_MESH) && m.isEnabled(),
        );
        const report: string[] = [];
        for (const { id, shape } of SHAPES) {
            const mesh: AbstractMesh | undefined = element.graph.getNode(id)?.mesh;
            assert.exists(mesh, `${id} has a mesh`);
            if (mesh === undefined) {
                throw new Error("unreachable");
            }
            const center: Vector3 = mesh.getAbsolutePosition();
            const halo: InstancedMesh | undefined = halos.find(
                (h) => Math.hypot(h.position.x - center.x, h.position.y - center.y) < 0.5,
            );
            assert.exists(halo, `${id} has a halo`);
            if (halo === undefined) {
                throw new Error("unreachable");
            }

            // the node's outline: its shape's own, at the size its mesh is drawn
            const drawn = outlineOf(mesh, center);
            const xs = drawn.map(([x]) => x);
            const ys = drawn.map(([, y]) => y);
            const [width, height] = [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
            const nodeOutline = flatShapeOutline(shape, width, height);
            const haloOutline = outlineOf(halo, center);
            // the band the halo's look asks for: `scale - 1` times the smaller half-extent across the face
            const face = Math.min(width, height) / 2;
            const band = (HALO_SCALE - 1) * face;
            const grown = growOutline(nodeOutline, band);
            const apart = Math.max(
                ...haloOutline.map((p) => distanceTo(p, grown)),
                ...grown.map((p) => distanceTo(p, haloOutline)),
            );
            report.push(`${id}: ${apart.toFixed(3)} off a ${band.toFixed(3)} band`);
            assert.isAtMost(apart, 0.1 * band, `${id}'s halo is its outline grown by the band: ${report.join("; ")}`);
        }
    });
});
