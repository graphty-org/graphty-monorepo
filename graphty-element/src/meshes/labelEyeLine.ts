import { Camera } from "@babylonjs/core/Cameras/camera.js";
import { type Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { Scene } from "@babylonjs/core/scene.js";

import type { LabelPlane } from "./LabelPlane";

/** The pivot's center in the camera's frame, kept so a slide allocates nothing. */
const inView = new Vector3();

/**
 * Read a label plane as it is placed before its slide onto the eye line, and put the slide back after.
 *
 * The slide depends on where the camera is, so a framing that measured the slid plane and then moved the camera
 * would have framed a plane that is no longer there. Unslid, the plane is where the camera's own axis puts it:
 * further from the view's middle than the slid one, which is always moved toward the eye, so a box that takes
 * in the unslid plane takes in what is drawn from wherever the framing puts the camera.
 * @param mesh - The label plane.
 * @param read - Reads it; whatever it keeps must be copied, since the plane moves back after.
 * @returns What `read` returns.
 */
export function withoutEyeLine<T>(mesh: LabelPlane, read: () => T): T {
    const { pivot } = mesh;
    if (pivot?.eyeLine !== true) {
        mesh.computeWorldMatrix(true);
        return read();
    }

    pivot.eyeLine = false;
    mesh.computeWorldMatrix(true);
    try {
        return read();
    } finally {
        pivot.eyeLine = true;
        mesh.computeWorldMatrix(true);
    }
}

/**
 * Slide the frame of a label drawn in front of its node onto the line from the node's center to the eye.
 *
 * The label hangs from a pivot at the node's center that is turned like the camera (Babylon's billboard), so
 * its depth offset points along the camera's own axis, not at the eye. Seen off the middle of the view, a
 * point moved along that axis toward the camera is drawn further from the middle than the node: a centered
 * label slid down on a node low in the view, and up on one high in it. The slide moves the label sideways in the
 * pivot's frame by what puts it back on the node's line of sight. An orthographic camera draws no such slide, so
 * there it is none.
 * @param scene - The scene, whose active camera the label is seen from.
 * @param frame - The pivot's world matrix: its origin at the node's center, turned like the camera. Slid in place.
 * @param depth - How far in front of the pivot the label is, in the pivot's units (negative, toward the camera).
 */
export function slideOntoEyeLine(scene: Scene, frame: Matrix, depth: number): void {
    const camera = scene.activeCamera;
    if (!camera || camera.mode === Camera.ORTHOGRAPHIC_CAMERA) {
        return;
    }

    // The node's center in the camera's frame, whose axes the pivot's are (scaled alike on all three).
    const { m } = frame;
    inView.copyFromFloats(m[12], m[13], m[14]);
    Vector3.TransformCoordinatesToRef(inView, camera.getViewMatrix(), inView);
    if (inView.z <= 0) {
        return;
    }

    // A point `depth` nearer along the view axis is drawn where the center is when it also moves by the
    // center's sideways offset times depth / distance: similar triangles through the eye.
    const k = depth / inView.z;
    const x = inView.x * k;
    const y = inView.y * k;
    frame.setTranslationFromFloats(
        m[12] + x * m[0] + y * m[4],
        m[13] + x * m[1] + y * m[5],
        m[14] + x * m[2] + y * m[6],
    );
}
