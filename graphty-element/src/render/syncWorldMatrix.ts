import type { Matrix } from "@babylonjs/core/Maths/math.vector.js";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode.js";

import type { LabelPlane } from "../meshes/LabelPlane";

/**
 * A node's world matrix as of now, computing only the nodes on its way to the root that changed.
 *
 * Babylon answers an unforced `computeWorldMatrix` from the last render even when the node moved since, so a reader
 * between renders has to make it recompute. Forcing it (`computeWorldMatrix(true)`) also forces every parent up to the
 * graph root, and a forced root bumps its child counter: every other node under it goes stale and is computed again by
 * whoever reads it next. A label's texture fit forced its node that way once per label, so at 100,000 labeled nodes
 * every node's matrix was computed again on the next frame that read it, about 100 ms after every camera move
 * (issue #11667; the same trap as Node's `syncWorldMatrix`, issue #9420).
 * @param node - The node.
 * @returns Its world matrix.
 */
export function syncWorldMatrix(node: TransformNode | LabelPlane): Matrix {
    const { parent } = node;
    if (parent instanceof TransformNode && !parent.isSynchronized()) {
        syncWorldMatrix(parent);
    }

    if (!node.isSynchronized()) {
        // Dirty, so the unforced compute below cannot answer from the last render.
        node.markAsDirty();
    }

    return node.computeWorldMatrix();
}
