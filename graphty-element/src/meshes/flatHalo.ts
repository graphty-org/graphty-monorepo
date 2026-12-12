/**
 * How far in front of the plane the edges lie on a 2D arrowhead is drawn, in scene units (issue
 * #10126): about seven times the depth buffer's resolution at the 2D camera's range, and still
 * behind the front of a node of the default size (`NodeMesh`'s `drawOrder` step, 0.00625), so a
 * node lying over an arrowhead still covers it.
 *
 * The ring that marks a selected node (`node.outerBorder*`) is drawn just behind it, at
 * {@link FLAT_RING_LIFT}.
 */
export const FLAT_CAP_LIFT = 0.0045;

/**
 * How far in front of the plane the edges lie a 2D ring (`node.outerBorder*`, a selected node's mark) is drawn, in
 * scene units, at its front: in front of the edges that cross it, as the selection halo it replaced was (issue
 * #7453), and behind a 2D arrowhead ({@link FLAT_CAP_LIFT}), so the arrowhead of an edge ending at a selected node is
 * drawn over the ring (issue #10126).
 */
export const FLAT_RING_LIFT = FLAT_CAP_LIFT / 1.5;
