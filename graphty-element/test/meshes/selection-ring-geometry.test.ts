/**
 * @file The ring that marks a selected node (`node.outerBorder*`, the selection layer's ring) is built round what the
 * node draws, on every shape and border (issue #10617). The selection halo and `node.outline` these cases were first
 * found on are gone; the ring draws the selection now, and the same shapes and borders apply to it:
 *
 * - it starts where the border ends, on every ray from the node's middle, with no background between them and none
 *   of the ring over the border: on a wide tetrahedron's sharp point, cut square; on a star whose inside border
 *   closes its points up; on a capsule's short side as on its long one; and with a border drawn inside, centered or
 *   outside the shape, round a box's, a rectangle's and a diamond's corners;
 * - round a flat shape with a notch (a vee, a star) it follows the notch in, and does not bridge it;
 * - round a flat shape in 3D it is no thicker than the node.
 *
 * Measured on the built meshes' world vertices, seen along z from in front of the node.
 */
import {
    type AbstractMesh,
    Camera,
    FreeCamera,
    type InstancedMesh,
    NullEngine,
    Scene,
    TransformNode,
    Vector3,
    VertexBuffer,
} from "@babylonjs/core";
import { afterEach, assert, beforeEach, describe, test } from "vitest";

import type { NodeStyleConfig } from "../../src/config";
import { MeshCache } from "../../src/meshes/MeshCache";
import { NodeMesh } from "../../src/meshes/NodeMesh";
import { convexHull, type Point2 } from "../../src/meshes/shapeOutlines";

type Shape = NonNullable<NodeStyleConfig["shape"]>;
type Border = NodeStyleConfig["border"];
type Triangle = [Point2, Point2, Point2];

/** The selection ring's width at the default selection scale of 1.45: `(scale - 1) / 2`. */
const RING = { width: 0.225, color: "#0077bb" };

let scene: Scene;

beforeEach(() => {
    scene = new Scene(new NullEngine());
    const camera = new FreeCamera("camera", new Vector3(0, 0, -10), scene);
    camera.setTarget(Vector3.Zero());
    camera.mode = Camera.ORTHOGRAPHIC_CAMERA;
    scene.activeCamera = camera;
});

afterEach(() => {
    scene.getEngine().dispose();
});

/**
 * A mesh's triangles in world (x, y), seen along z, from a node's middle.
 * @param mesh - The mesh or instance.
 * @param middle - The node's middle.
 * @returns Its triangles.
 */
function trianglesOf(mesh: AbstractMesh, middle: Vector3): Triangle[] {
    const source = (mesh as InstancedMesh).sourceMesh ?? mesh;
    const positions = source.getVerticesData(VertexBuffer.PositionKind) ?? [];
    const world = mesh.computeWorldMatrix(true);
    const points: Point2[] = [];
    for (let i = 0; i + 2 < positions.length; i += 3) {
        const p = Vector3.TransformCoordinates(new Vector3(positions[i], positions[i + 1], positions[i + 2]), world);
        points.push([p.x - middle.x, p.y - middle.y]);
    }
    const indices = Array.from(source.getIndices() ?? []);
    const triangles: Triangle[] = [];
    for (let t = 0; t + 2 < indices.length; t += 3) {
        triangles.push([points[indices[t]], points[indices[t + 1]], points[indices[t + 2]]]);
    }
    return triangles;
}

/**
 * Where a ray from the origin crosses the sides of some triangles.
 * @param triangles - The triangles.
 * @param a - The ray's angle.
 * @returns Each crossing's distance along the ray.
 */
function crossings(triangles: readonly Triangle[], a: number): number[] {
    const [dx, dy] = [Math.cos(a), Math.sin(a)];
    const out: number[] = [];
    for (const [p0, p1, p2] of triangles) {
        for (const [[px, py], [qx, qy]] of [
            [p0, p1],
            [p1, p2],
            [p2, p0],
        ] as const) {
            const [ex, ey] = [qx - px, qy - py];
            const den = dx * ey - dy * ex;
            if (Math.abs(den) < 1e-12) {
                continue;
            }
            const t = (px * ey - py * ex) / den;
            const u = (px * dy - py * dx) / den;
            if (t >= 0 && u >= -1e-9 && u <= 1 + 1e-9) {
                out.push(t);
            }
        }
    }
    return out;
}

/**
 * Whether a point lies in any of some triangles.
 * @param triangles - The triangles.
 * @param p - The point.
 * @returns True when one covers it.
 */
function covers(triangles: readonly Triangle[], p: Point2): boolean {
    const side = (a: Point2, b: Point2): number => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
    return triangles.some(([a, b, c]) => {
        const [s0, s1, s2] = [side(a, b), side(b, c), side(c, a)];
        return (s0 >= 0 && s1 >= 0 && s2 >= 0) || (s0 <= 0 && s1 <= 0 && s2 <= 0);
    });
}

/**
 * How far a point is from the nearest side of some triangles.
 * @param triangles - The triangles.
 * @param p - The point.
 * @returns The distance.
 */
function distanceTo(triangles: readonly Triangle[], p: Point2): number {
    let near = Infinity;
    for (const [a, b, c] of triangles) {
        for (const [[ax, ay], [bx, by]] of [
            [a, b],
            [b, c],
            [c, a],
        ] as const) {
            const [ex, ey] = [bx - ax, by - ay];
            const length = ex * ex + ey * ey;
            const t = length === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - ax) * ex + (p[1] - ay) * ey) / length));
            near = Math.min(near, Math.hypot(p[0] - (ax + t * ex), p[1] - (ay + t * ey)));
        }
    }
    return near;
}

/**
 * Build a node, its border and its selection ring as Node does, centered on the origin.
 * @param shape - The node's shape.
 * @param border - Its border.
 * @param is2D - Whether the view is 2D.
 * @returns The meshes.
 */
function build(
    shape: Shape,
    border: Border,
    is2D: boolean,
): { node: AbstractMesh; border: AbstractMesh | null; ring: AbstractMesh } {
    const cache = new MeshCache();
    const options = { styleId: `ring-${shape.type ?? ""}-${border?.position ?? "outside"}`, is2D, size: 1 };
    const anchor = new TransformNode("node", scene);
    const node = NodeMesh.create(cache, options, { shape, border }, scene);
    node.parent = anchor;
    // a new instance waits parked off the scene until it is placed; Node places it, and its rings at its middle
    node.position.setAll(0);
    const drawn = NodeMesh.createBorder(cache, options, { shape, border }, node, scene);
    if (drawn !== null) {
        drawn.parent = node;
        drawn.position.setAll(0);
    }
    const ring = NodeMesh.createOuterBorder(cache, options, { shape, border, outerBorder: RING }, node, scene);
    assert.isNotNull(ring, "the ring is built");
    ring.parent = node;
    ring.position.setAll(0);
    // a solid's ring is rebuilt round the outline the camera sees before a frame is drawn
    scene.render();
    return { node, border: drawn, ring };
}

/**
 * Along rays from the node's middle: how far the ring's inner edge lies past the furthest thing the node draws.
 * @param shape - The node's shape.
 * @param border - Its border.
 * @param is2D - Whether the view is 2D.
 * @returns The gap on each ray, in world units: positive is background between the node and its ring, negative is
 *     ring over the node's border.
 */
function gaps(shape: Shape, border: Border, is2D: boolean): number[] {
    const built = build(shape, border, is2D);
    const middle = built.node.getAbsolutePosition();
    const drawn = [built.node, ...(built.border === null ? [] : [built.border])].flatMap((m) => trianglesOf(m, middle));
    const ring = trianglesOf(built.ring, middle);
    return Array.from({ length: 180 }, (_, k) => {
        const a = (2 * Math.PI * k) / 180;
        return Math.min(...crossings(ring, a)) - Math.max(...crossings(drawn, a));
    });
}

const box = (type: Shape["type"], extents: Partial<Shape> = {}): Shape => ({ type, size: 1, ...extents });

const RAY_CASES: { name: string; shape: Shape; border: Border; is2D: boolean }[] = [
    {
        name: "a wide tetrahedron's sharp point, cut square by its border",
        shape: box("tetrahedron", { width: 1.6, height: 1 }),
        border: { width: 0.3, color: "#0000ff" },
        is2D: true,
    },
    {
        name: "a star whose inside border closes its points up",
        shape: box("star", { width: 1.6, height: 1 }),
        border: { width: 0.3, position: "inside", color: "#0000ff" },
        is2D: false,
    },
    { name: "a star with no border, into its notches", shape: box("star"), border: undefined, is2D: false },
    { name: "a capsule with no border, in 2D", shape: box("capsule"), border: undefined, is2D: true },
    { name: "a capsule with no border, in 3D", shape: box("capsule"), border: undefined, is2D: false },
    {
        name: "a wide ellipse with an outside border",
        shape: box("ellipse", { width: 4, height: 2 }),
        border: { width: 0.45, color: "#0000ff" },
        is2D: true,
    },
    {
        name: "a sphere with an inside border",
        shape: box("sphere"),
        border: { width: 0.3, position: "inside", color: "#0000ff" },
        is2D: false,
    },
    {
        name: "a sphere with a centered border",
        shape: box("sphere"),
        border: { width: 0.3, position: "center", color: "#0000ff" },
        is2D: false,
    },
    ...(["box", "rectangle", "diamond"] as const).flatMap((type) =>
        ([true, false] as const).map((is2D) => ({
            name: `a ${type} with an inside border, in ${is2D ? "2D" : "3D"}`,
            shape: box(type),
            border: { width: 0.2, position: "inside" as const, color: "#0000ff" },
            is2D,
        })),
    ),
    {
        name: "a wide diamond with an outside border",
        shape: box("diamond", { width: 4, height: 2 }),
        border: { width: 0.3, color: "#0000ff" },
        is2D: true,
    },
    {
        name: "a wide hexagon with an outside border, in 3D",
        shape: box("hexagon", { width: 4, height: 2 }),
        border: { width: 0.2, color: "#0000ff" },
        is2D: false,
    },
];

describe("the selection ring starts where the node's border ends, on every ray", () => {
    for (const { name, shape, border, is2D } of RAY_CASES) {
        test(name, () => {
            const g = gaps(shape, border, is2D);
            assert.isBelow(Math.max(...g), 1e-3, `ring past the node by ${String(Math.max(...g))}`);
            assert.isAbove(Math.min(...g), -1e-3, `ring over the node's border by ${String(-Math.min(...g))}`);
        });
    }
});

describe("the selection ring round a flat shape with a notch follows the notch in", () => {
    // a star's notches are shallower than the ring is wide: the rays above walk into them
    for (const type of ["vee"] as const) {
        test(`a ${type}'s ring covers nothing in its notches further from the node than the ring's width`, () => {
            const shape = box(type);
            const built = build(shape, undefined, false);
            // the ring's width in the node's own units, as createOuterBorder scales it
            const width = RING.width * NodeMesh.extentPerSize(shape);
            const middle = built.node.getAbsolutePosition();
            const drawn = trianglesOf(built.node, middle);
            const ring = trianglesOf(built.ring, middle);
            const hull = convexHull(drawn.flat());
            const inHull = hull.map((p, i, all): Triangle => [hull[0], p, all[(i + 1) % all.length]]);
            const xs = hull.map(([x]) => x);
            const ys = hull.map(([, y]) => y);
            const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
            let notch = 0;
            let bridged = 0;
            const STEPS = 120;
            for (let i = 0; i <= STEPS; i++) {
                for (let j = 0; j <= STEPS; j++) {
                    const p: Point2 = [x0 + ((x1 - x0) * i) / STEPS, y0 + ((y1 - y0) * j) / STEPS];
                    if (!covers(inHull, p) || covers(drawn, p) || distanceTo(drawn, p) < width * 1.1) {
                        continue;
                    }
                    notch++;
                    bridged += covers(ring, p) ? 1 : 0;
                }
            }
            assert.isAbove(notch, 0, `${type}: the shape has notches deeper than the ring is wide`);
            assert.strictEqual(
                bridged,
                0,
                `${type}: the ring covers ${String(bridged)} of ${String(notch)} notch points`,
            );
        });
    }
});

describe("the selection ring round a flat shape in 3D", () => {
    for (const type of ["star", "hexagon", "box"] as const) {
        test(`is no thicker than a ${type} with an outside border`, () => {
            const built = build(box(type), { width: 0.2, color: "#0000ff" }, false);
            const depth = (mesh: AbstractMesh): number => {
                mesh.computeWorldMatrix(true);
                const b = mesh.getBoundingInfo().boundingBox;
                return b.maximumWorld.z - b.minimumWorld.z;
            };
            assert.isAtMost(
                depth(built.ring),
                depth(built.node) + 1e-6,
                `the ring round the ${type} is thicker than it`,
            );
        });
    }
});
