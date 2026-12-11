import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";

import type { Edge } from "./Edge";
import { PatternedLineMesh } from "./meshes/PatternedLineMesh";

/**
 * The world points an edge's curve -- or its line through its bends -- is drawn through, or null
 * when its line is one straight segment. {@link Edge.drawnCurve} gives them in graph-root's space,
 * which an XR gesture moves; these are where they are seen.
 * @param edge - The edge.
 * @returns The points, in order along the line, or null for a straight line.
 */
export function drawnCurveInWorld(edge: Edge): Vector3[] | null {
    const curve = edge.drawnCurve;
    if (curve === null) {
        return null;
    }

    // A patterned line's pieces are slots in batches parented to graph-root, and it has no mesh of its own.
    const root =
        edge.mesh instanceof PatternedLineMesh
            ? edge.srcNode.drawnScene.getTransformNodeByName("graph-root")
            : edge.mesh;
    if (root === null) {
        return curve;
    }

    const world = root.getWorldMatrix();
    return curve.map((point) => Vector3.TransformCoordinates(point, world));
}

const scratch = new Vector3();

/**
 * {@link drawnCurveInWorld}'s points appended to `out` as flat x, y, z, with no vector made per point, transformed
 * as `Vector3.TransformCoordinates` transforms them, to the last bit.
 * @param edge - The edge.
 * @param out - Where the points go.
 * @returns How many points were appended: none for a straight line.
 */
export function appendDrawnCurveInWorld(edge: Edge, out: number[]): number {
    const from = out.length;
    const count = edge.appendDrawnCurve(out);
    if (count === 0) {
        return 0;
    }

    const root =
        edge.mesh instanceof PatternedLineMesh
            ? edge.srcNode.drawnScene.getTransformNodeByName("graph-root")
            : edge.mesh;
    if (root === null) {
        return count;
    }

    const world = root.getWorldMatrix();
    // the identity moves no point, to the last bit: the graph's root is one unless an XR gesture moved it
    if (world.isIdentity()) {
        return count;
    }

    for (let at = from; at < out.length; at += 3) {
        Vector3.TransformCoordinatesFromFloatsToRef(out[at], out[at + 1], out[at + 2], world, scratch);
        out[at] = scratch.x;
        out[at + 1] = scratch.y;
        out[at + 2] = scratch.z;
    }

    return count;
}
