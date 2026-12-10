/**
 * @file Every question of the form "what is at this point": one module, so a click, a hover,
 * `elementAt` and an XR beam cannot disagree (design/rendering/row-renderer.md 4.4).
 *
 * Two answers merge here. Meshes keep Babylon's own picks. Rows answer from {@link RowScan}, a walk
 * over `rowBounds` that needs no per-row mesh, no frame and no GPU. The scan exists once a graph
 * opens its row table, and from then on answers every press, every pick during a layout transition
 * and every world ray. Hover on the `"batched"` path reads {@link NodeIdTarget} instead, so a
 * pointer move walks no node.
 */

// Installs scene.pick, scene.pickWithRay and scene.createPickingRay; see
// test/packaging/babylon-side-effects.test.ts.
import "@babylonjs/core/Culling/ray.js";
// Installs Mesh.createInstance for the stand-in of a row a Babylon pick lands on.
import "@babylonjs/core/Meshes/instancedMesh.js";

import type { InstancedMesh } from "@babylonjs/core";
import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import { PickingInfo } from "@babylonjs/core/Collisions/pickingInfo.js";
import { Ray } from "@babylonjs/core/Culling/ray.core.js";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import type { TransformNode } from "@babylonjs/core/Meshes/transformNode.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { INVALID_INDEX } from "@graphty/graph-format";

import type { EdgeId } from "../catalog/types";
import type { Edge } from "../Edge";
import { appendDrawnCurveInWorld, drawnCurveInWorld } from "../edgeWorldCurve";
import { convexRayHit } from "../meshes/convexHit";
import { drawnAfter } from "../meshes/instanceRowOrder";
import { isCloseLabel } from "../meshes/labelClose";
import { LabelPlane } from "../meshes/LabelPlane";
import { labelPlanesOf, ON_TOP_RENDERING_GROUP } from "../meshes/RichTextLabel";
import type { NodeIdType } from "../Node";
import { pickAtLayout, transitionUnderWay } from "../transitions/LayoutTransitionRunner";
import { type EdgeCandidates, edgeDrawChanges, type EdgeIdTarget } from "./EdgeIdTarget";
import { ID_NONE, ID_OBJECT, type IdDrawn, type IdPick, MIN_RADIUS_PX, type NodeIdTarget } from "./NodeIdTarget";
import { sceneWrites } from "./sceneWrites";

/**
 * Picks that walk every mesh or every row, counted so a test can show a pointer move makes none:
 * `meshPicks` for Babylon's pick over `scene.meshes`, `rowScans` for a walk over the rows, and `pointerPicks` for
 * Babylon's own pick of a pointer event testing the meshes along the ray ({@link filterPointerPicks}), and
 * `pointerAnswers` for one of Babylon's own picks answered from the element's pick at the same point instead.
 */
export const pickWork = { meshPicks: 0, rowScans: 0, pointerPicks: 0, pointerAnswers: 0 };

/**
 * How many edges the exact edge test measured: `measured` on screen, each with a `worldToScreen`
 * per point, and `fromRows` with both ends read from the rows on the `"batched"` path. `indexed` counts
 * the edges put on screen to build the objects path's index of edges on screen ({@link EdgeScreenIndex}),
 * a curve among them as one edge however many points it has.
 * `projections` counts the camera's matrices read for a projection to screen ({@link screenProjector}).
 * `rowLines` counts the edges drawn with no `Edge` measured: a curve among them only when its box on screen is near
 * the point (issue #11870).
 */
export const edgePickWork = { measured: 0, fromRows: 0, rowLines: 0, indexed: 0, projections: 0 };

/**
 * How many times a node's mesh was put somewhere it was not (`Node.setMeshPosition`) or handed another mesh: the
 * objects path's index of edges on screen ({@link EdgeScreenIndex}) is rebuilt when this moved.
 * ponytail: one count for every graph, as {@link edgeDrawChanges} is; a count per scene if that shows up.
 */
export const nodeMeshMoves = { count: 0 };

/**
 * How many times an edge was placed again along its nodes, its route or its support point (`Edge.followLayout`): a
 * curve whose support point settles changes shape with its nodes still, so the {@link EdgeScreenIndex} that holds
 * its box on screen is rebuilt when this moved (issue #10728).
 * ponytail: one count for every graph, as {@link nodeMeshMoves} is; a count per scene if that shows up.
 */
export const edgePlacements = { count: 0 };

/** How many notes {@link notePickRow} keeps; more since a table was made and it is made again. */
const PICK_ROW_NOTES = 256;

/**
 * The nodes whose row in a frozen graph's table of nodes may have changed, the last {@link PICK_ROW_NOTES} of them:
 * `count` counts every note, and note `n` sits at `nodes[n % PICK_ROW_NOTES]`.
 * ponytail: one log for every graph, as {@link nodeMeshMoves} is; a log per scene if busy graphs push each other out.
 */
const pickRowNotes = { count: 0, nodes: new Array<FrozenNode | undefined>(PICK_ROW_NOTES) };

/**
 * Note that a node's row in its graph's table of nodes may have changed: it moved, was scaled or stretched, was handed
 * another mesh, anchor or source, or was made pickable or not. The table then rewrites that row alone instead of every node's
 * (issue #11358). A change this does not note -- a mesh shown, hidden, reparented or disposed -- moves
 * {@link sceneWrites}, and the table is made again.
 * @param node - The node.
 */
export function notePickRow(node: FrozenNode): void {
    pickRowNotes.nodes[pickRowNotes.count % PICK_ROW_NOTES] = node;
    pickRowNotes.count++;
}

/**
 * Drop a disposed scene's nodes from the {@link pickRowNotes}: the log is module-wide, and a note left there held the
 * node, and through it its graph, its scene and its data, after the element was removed.
 * @param scene - The disposed scene.
 */
function forgetPickRows(scene: Scene): void {
    const { nodes } = pickRowNotes;
    for (let at = 0; at < nodes.length; at++) {
        if (nodes[at]?.drawnAnchor.getScene() === scene) {
            nodes[at] = undefined;
        }
    }
}

/**
 * The edges drawn with no `Edge` on the `"batched"` path (`EdgeRowLines`), as an edge pick reads them: each shown
 * line's edge row and its two node rows, and the edge id of a row, with no object built per edge.
 */
export interface RowLinePicks {
    /** Visit each shown line, or only those of `only`. */
    forEachShown(visit: (row: number, source: number, target: number) => void, only?: readonly number[]): void;
    /**
     * Visit each shown curve, or only those of `only`, with its points in graph-root's space, four floats a point
     * (`EdgeRowLines.forEachShownCurve`); `forEachShown` visits only straight lines. `near` is asked first with the box
     * around a curve's points (least x, y, z, then most, at `at` in `box`), and a curve it answers false for is skipped.
     */
    forEachShownCurve?(
        visit: (row: number, points: Float32Array) => void,
        only?: readonly number[],
        near?: (box: Float32Array, at: number) => boolean,
    ): void;
    /** The id of the edge a line draws, or undefined when the row no longer draws one. */
    idOf(row: number): EdgeId | undefined;
}

/** How far from a drawn edge's line, in CSS pixels, a click still lands on the edge. */
const EDGE_PICK_TOLERANCE_PX = 6;

/**
 * The smallest radius, in CSS pixels, a node is hit within: a node drawn smaller than this is hit as a disc of this
 * radius around its center. A large graph framed whole draws nodes a fraction of a pixel across, which no pointer
 * lands on exactly, so a reader resting the pointer on one never hovered or clicked it (issue #10553).
 */
export const NODE_PICK_MIN_RADIUS_PX = 1.5;

/**
 * How far past its shape, in CSS pixels, the canvas draws a node: a pixel the shape touches is drawn in the node's
 * color, so its drawn pixels reach up to about a pixel past its geometry. On a large node that is a sliver of its edge;
 * on a node a few pixels across it is half of what a reader sees, and the exact pick, which tests the geometry at the
 * pointer, missed solidly drawn pixels of pointed shapes (issue #11215). A node whose bounding circle on screen is
 * within this of {@link NODE_PICK_MIN_RADIUS_PX} is hit, after an exact miss, anywhere in that circle.
 */
const NODE_PICK_RASTER_SLACK_PX = 1;

/**
 * How far from its center, in CSS pixels, a node drawn small is hit after an exact pick missed it.
 * @param drawn - The radius of its bounding circle on screen, in CSS pixels.
 * @param radius - The small-node disc's radius, in CSS pixels.
 * @returns The reach, or 0 when the node is drawn large enough that its own shape answers.
 */
function smallNodeReach(drawn: number, radius: number): number {
    return drawn < radius + NODE_PICK_RASTER_SLACK_PX ? Math.max(radius, drawn) : 0;
}

/**
 * The mesh a click at a canvas point lands on, as the reader sees the picture.
 *
 * Babylon's pick returns the hit nearest the camera, whatever group it is drawn in. A label drawn
 * on top (`ON_TOP_RENDERING_GROUP`, `onTop`) covers every node, even one nearer the camera, so the nearest
 * hit is the wrong answer there: a click on the card went to the node hidden under it. A mesh drawn
 * on top that is hit wins; otherwise the nearest hit does.
 * @param scene - The scene to pick in.
 * @param x - X in CSS pixels from the canvas's left edge.
 * @param y - Y in CSS pixels from the canvas's top edge.
 * @returns The mesh, or null when the point lands on nothing.
 */
export function pickAsDrawn(scene: Scene, x: number, y: number): TransformNode | null {
    // While a layout transition moves the nodes, a click reads the layout's answer, not the
    // moving picture: what is selected is where the node is going.
    return pickAtLayout(scene, () => {
        const scan = rowScans.get(scene) ?? frozenRowScanOf(scene);
        const hit = scan === undefined ? pickMeshes(scene, x, y, drawnPickable).info.pickedMesh : scan.pickPoint(x, y);
        return hit ?? scan?.smallRowNear(x, y, NODE_PICK_MIN_RADIUS_PX) ?? smallNodeNear(scene, x, y, scan);
    });
}

/**
 * The id of the node {@link pickAsDrawn} falls back to near a point that hit nothing, with no exact pick first.
 * @param scene - The scene.
 * @param x - X in CSS pixels.
 * @param y - Y in CSS pixels.
 * @returns The id, or undefined.
 */
function smallNodeIdNear(scene: Scene, x: number, y: number): NodeIdType | undefined {
    const near = pickAtLayout(scene, () => smallNodeAnchorNear(scene, x, y));
    return (near?.metadata as { nodeId?: NodeIdType } | null | undefined)?.nodeId;
}

/**
 * The node drawn small that {@link pickAsDrawn} falls back to near a point that hit nothing exactly: a row the scan
 * holds, else a node mesh.
 * @param scene - The scene.
 * @param x - X in CSS pixels.
 * @param y - Y in CSS pixels.
 * @returns Its anchor, or null.
 */
function smallNodeAnchorNear(scene: Scene, x: number, y: number): TransformNode | null {
    const scan = rowScans.get(scene) ?? frozenRowScanOf(scene);
    return scan?.smallRowNear(x, y, NODE_PICK_MIN_RADIUS_PX) ?? smallNodeNear(scene, x, y, scan);
}

/**
 * The node mesh drawn small whose center is nearest a point and within its reach of it ({@link smallNodeReach}), for a
 * point that hit nothing exactly. A node drawn larger is hit by its own shape only.
 *
 * ponytail: a linear walk over `scene.meshes` on every miss, a few multiplies per mesh (the exact pick walks them
 * too); rows are walked by {@link RowScan.smallRowNear}. A spatial index over node centers if misses on huge graphs
 * cost too much.
 *
 * A mesh whose row the scan holds is skipped before its bounds are read: {@link RowScan.smallRowNear} has answered for
 * it, and reading every node's bounds on each pointer move over empty canvas cost a camera drag over 100,000 nodes
 * about 20 ms a move (issue #11873).
 * @param scene - The scene.
 * @param x - X in CSS pixels from the canvas's left edge.
 * @param y - Y in CSS pixels from the canvas's top edge.
 * @param scan - The rows' scan, when there is one.
 * @returns The mesh, or null.
 */
function smallNodeNear(scene: Scene, x: number, y: number, scan?: RowScan): AbstractMesh | null {
    const camera = scene.activeCamera;
    if (!camera || scene.getFrameId() === 0) {
        return null;
    }

    const engine = scene.getEngine();
    const projection = camera.getProjectionMatrix();
    const { m } = camera.getViewMatrix().multiply(projection);
    // A world length at the center's depth, in clip units per w: the projection's vertical scale.
    const scale = Math.abs(projection.m[5]);
    const css = engine.getHardwareScalingLevel();
    const halfW = 0.5 * engine.getRenderWidth() * css;
    const halfH = 0.5 * engine.getRenderHeight() * css;
    let best = Infinity;
    let found: AbstractMesh | null = null;
    for (const mesh of scene.meshes) {
        if (
            (mesh.metadata as { nodeId?: unknown } | null)?.nodeId === undefined ||
            scan?.covers(mesh) === true ||
            !drawnPickable(mesh) ||
            !drawsFaces(mesh)
        ) {
            continue;
        }

        const { centerWorld: c, radiusWorld } = mesh.getBoundingInfo().boundingSphere;
        const w = c.x * m[3] + c.y * m[7] + c.z * m[11] + m[15];
        if (w <= 0) {
            continue;
        }

        const dx = ((c.x * m[0] + c.y * m[4] + c.z * m[8] + m[12]) / w + 1) * halfW - x;
        const dy = (1 - (c.x * m[1] + c.y * m[5] + c.z * m[9] + m[13]) / w) * halfH - y;
        const d2 = dx * dx + dy * dy;
        // Drawn larger: its own shape answers, and the exact pick missed it.
        const reach = smallNodeReach((radiusWorld * scale * halfH) / w, NODE_PICK_MIN_RADIUS_PX);
        if (d2 < best && d2 < reach * reach) {
            best = d2;
            found = mesh;
        }
    }

    return found;
}

/**
 * A pick predicate that admits a mesh only when `admit` does AND the world-space ray can reach
 * its world bounding sphere.
 *
 * Babylon's pick builds a ray in each admitted mesh's own space -- a world x view x projection
 * multiply, an invert and two unprojects -- before it tests the mesh, and every node is a mesh of
 * its own, so a pick with no such filter cost one unproject per node (issue #3244). Testing the one
 * world ray against the sphere Babylon keeps in world space costs a few multiplies, and Babylon's
 * own test is against that same sphere in the mesh's space, so a mesh this rejects is one Babylon
 * would have rejected: the line test below drops Babylon's "behind the ray's origin" check and pads
 * the radius, so it only ever admits more. What is picked is unchanged.
 *
 * ponytail: Babylon's pick still walks every mesh in `scene.meshes` and calls this for each, about
 * 15-20 ms a pick at 100,000 nodes; a GPU id buffer or a spatial index over node positions is the
 * upgrade if that matters.
 * @param scene - The scene being picked.
 * @param ray - The pick's ray in world space.
 * @param admit - Which meshes may be picked at all.
 * @returns The predicate.
 */
function alongRay(
    scene: Scene,
    ray: Ray,
    admit: (mesh: AbstractMesh, thinInstanceIndex?: number) => boolean,
): (mesh: AbstractMesh, thinInstanceIndex?: number) => boolean {
    // With several active cameras Babylon recomputes a camera-dependent mesh's world matrix for the
    // pointer's camera, so the sphere read here could be the other camera's: filter nothing then.
    const cameraDependent =
        (scene.activeCameras?.length ?? 0) > 1 && scene.cameraToUseForPointers !== scene.activeCamera;
    const usable = !cameraDependent && ray.direction.lengthSquared() > 0;
    return (mesh, thinInstanceIndex = -1) => {
        if (thinInstanceIndex >= 0) {
            return admit(mesh, thinInstanceIndex);
        }

        if (!admit(mesh, thinInstanceIndex)) {
            return false;
        }

        if (!usable || mesh.hasThinInstances) {
            return true;
        }

        mesh.computeWorldMatrix();
        const { radiusWorld, offRay } = sphereByRay(mesh, ray);
        // Babylon widens the test by a line mesh's own threshold; no other mesh has one.
        const threshold =
            "intersectionThreshold" in mesh && typeof mesh.intersectionThreshold === "number"
                ? mesh.intersectionThreshold
                : 0;
        const radius = radiusWorld * (1 + 1e-5) + threshold;
        return offRay <= radius * radius;
    };
}

/**
 * Where a mesh's bounding sphere, as last computed, lies from a world ray.
 * @param mesh - The mesh.
 * @param ray - The ray, its direction of unit length.
 * @returns The sphere's world radius, how far along the ray its center is, and the square of its distance off it.
 */
function sphereByRay(
    mesh: AbstractMesh | LabelPlane,
    ray: Ray,
): { radiusWorld: number; along: number; offRay: number } {
    const { origin, direction } = ray;
    // A label plane is centered on its origin, and builds no box to be asked.
    const { centerWorld, radiusWorld } =
        mesh instanceof LabelPlane
            ? { centerWorld: mesh.getAbsolutePosition(), radiusWorld: mesh.worldRadius() }
            : mesh.getBoundingInfo().boundingSphere;
    const dx = centerWorld.x - origin.x;
    const dy = centerWorld.y - origin.y;
    const dz = centerWorld.z - origin.z;
    const along = dx * direction.x + dy * direction.y + dz * direction.z;
    return { radiusWorld, along, offRay: dx * dx + dy * dy + dz * dz - along * along };
}

/** Babylon's own pointer picks, each made with the predicate the scene holds under this name. */
const POINTER_PICK_PREDICATES = ["pointerMovePredicate", "pointerDownPredicate", "pointerUpPredicate"] as const;

/** A pick predicate as Babylon calls it: the mesh, and a thin instance's index or -1. */
type PickPredicate = (mesh: AbstractMesh, thinInstanceIndex?: number) => boolean;

/**
 * Put {@link alongRay} in front of the predicates Babylon picks with on a pointer move, press and
 * release.
 *
 * Babylon picks the scene itself on every pointer move -- for the cursor and the action manager's
 * triggers, which every node mesh carries -- with `scene.pointerMovePredicate`, so a move cost one
 * unproject per node there too, besides the element's own picks. Babylon sets its default
 * predicates on the first event, and a consumer may set its own at any time, so each property is
 * replaced on this scene by one that wraps whatever is stored in it. A pick tests
 * `scene.meshes[0]` first, so the wrapper builds the pick's world ray there, from the pointer and
 * camera Babylon's own pointer picks use.
 * @param scene - The scene.
 */
export function filterPointerPicks(scene: Scene): void {
    for (const key of POINTER_PICK_PREDICATES) {
        const wrap = (base: PickPredicate | null | undefined): PickPredicate | null | undefined => {
            if (!base) {
                return base;
            }

            const ray = Ray.Zero();
            let test = base;
            return (mesh, thinInstanceIndex = -1) => {
                if (thinInstanceIndex < 0 && mesh === scene.meshes[0]) {
                    const answer = pointerAnswer(scene, key);
                    if (answer === undefined) {
                        pickWork.pointerPicks++;
                        const pointer = scene.unTranslatedPointer;
                        scene.createPickingRayToRef(pointer.x, pointer.y, null, ray, scene.cameraToUseForPointers);
                        test = withFrozenRows(scene, pointer.x, pointer.y, alongRay(scene, ray, base), base);
                    } else {
                        pickWork.pointerAnswers++;
                        const { mesh: pressed, info } = answer;
                        test = (candidate, index) => {
                            const admitted = candidate === pressed && base(candidate, index);
                            // A mesh with thin instances is tested once per instance, which one hit cannot answer.
                            if (admitted && info !== null && !candidate.hasThinInstances) {
                                answerNextIntersect(candidate, info);
                            }

                            return admitted;
                        };
                    }
                }

                return test(mesh, thinInstanceIndex);
            };
        };
        let held = wrap(scene[key]);
        Object.defineProperty(scene, key, {
            configurable: true,
            enumerable: true,
            get: () => held,
            set: (base: PickPredicate | null | undefined) => {
                held = wrap(base);
            },
        });
    }
}

/** The last pick over `scene.meshes` ({@link pickMeshes}), for {@link pickPressedNodeId}. */
let lastMeshPick: {
    readonly scene: Scene;
    readonly mesh: AbstractMesh | null;
    readonly onTop: boolean;
    readonly info: PickingInfo;
} | null = null;

/**
 * Answer the next `intersects` call on a mesh with a hit already made, then put its own `intersects` back: Babylon's
 * pick of a pointer event tests the one mesh the element's pick at the same point hit, and that pick already holds
 * Babylon's hit on it, so the mesh's box and triangles are not tested a second time (issue #11629).
 * @param mesh - The mesh Babylon's pick has just admitted.
 * @param info - The element's hit on it at the same point.
 */
function answerNextIntersect(mesh: AbstractMesh, info: PickingInfo): void {
    const own = Object.getOwnPropertyDescriptor(mesh, "intersects");
    mesh.intersects = () => {
        if (own === undefined) {
            Reflect.deleteProperty(mesh, "intersects");
        } else {
            Object.defineProperty(mesh, "intersects", own);
        }

        return info;
    };
}

/** An element pick at the pointer that stands for Babylon's own pick there: the point, and the mesh it found. */
interface PointerAnswer {
    readonly x: number;
    readonly y: number;
    readonly mesh: AbstractMesh | null;
    /** Babylon's hit on `mesh` when the element's pick made one, so Babylon's own pick does not test `mesh` again. */
    readonly info: PickingInfo | null;
}

/** The press each scene's next pointer-down pick answers with; see {@link pickPressedNodeId}. */
const pressAnswers = new WeakMap<Scene, PointerAnswer>();

/** The hover each scene's next pointer-move pick answers with; see {@link hoverNodeId}. */
const moveAnswers = new WeakMap<Scene, PointerAnswer>();

/**
 * {@link pickNodeId} for a press, whose answer also stands for the pick Babylon makes of the same press right after
 * (for the node's actions and `pointerInfo.pickInfo`): each walks every mesh, about 45 ms at 99,000 nodes, so a click
 * paid for two (issue #10116). Only an answer that is the nearest hit stands, the one Babylon's own pick gives: a mesh
 * drawn on top is not (see {@link pickAsDrawn}), nor a row of the batched path.
 * @param scene - The scene.
 * @returns The id of the node pressed, or `undefined`.
 */
export function pickPressedNodeId(scene: Scene): NodeIdType | undefined {
    return pickAnswering(scene, pressAnswers);
}

/**
 * {@link pickNodeId} at the pointer, keeping its answer in `answers` for Babylon's own pick of the same pointer event
 * when it is the answer Babylon's nearest-hit pick gives; see {@link pickPressedNodeId}.
 * @param scene - The scene.
 * @param answers - Where the answer is kept.
 * @returns The id of the node at the pointer, or `undefined`.
 */
function pickAnswering(scene: Scene, answers: WeakMap<Scene, PointerAnswer>): NodeIdType | undefined {
    const { pointerX: x, pointerY: y } = scene;
    lastMeshPick = null;
    const picked = pickAsDrawn(scene, x, y);
    const id = (picked?.metadata as { nodeId?: NodeIdType } | null | undefined)?.nodeId;
    const pick = meshPickMade();
    // The frozen scan (objects path, no row table) answers a node with its own mesh, which is its anchor there: the
    // answer Babylon's nearest-hit pick gives too. The batched path's rows have no mesh to answer with.
    const frozen = !rowScans.has(scene) && frozenRowScanOf(scene) !== undefined;
    if (pick !== null && pick.scene === scene && !pick.onTop && !rowScans.has(scene) && !transitionUnderWay(scene)) {
        const mesh = frozen ? (picked as AbstractMesh | null) : pick.mesh;
        answers.set(scene, {
            x,
            y,
            mesh,
            info: mesh !== null && mesh === pick.mesh && pick.info.hit ? pick.info : null,
        });
    } else {
        answers.delete(scene);
    }

    return id;
}

/**
 * The pick over `scene.meshes` made since {@link lastMeshPick} was cleared, read through a call so a caller's check is
 * not narrowed away.
 * @returns The pick, or null.
 */
function meshPickMade(): typeof lastMeshPick {
    return lastMeshPick;
}

/**
 * The mesh the element's pick at the pointer found, for Babylon's own pick of the same point, or `undefined` when no
 * pick at this point left one: a press answers that press and its release at the same point, which takes it; a hover
 * answers its move, which takes it, so no later move reads an answer made before the nodes moved (issue #11212).
 * @param scene - The scene.
 * @param key - Which of Babylon's picks asks.
 * @returns The answer (its mesh null for none), or undefined.
 */
function pointerAnswer(scene: Scene, key: (typeof POINTER_PICK_PREDICATES)[number]): PointerAnswer | undefined {
    const answers = key === "pointerMovePredicate" ? moveAnswers : pressAnswers;
    const answer = answers.get(scene);
    if (key !== "pointerDownPredicate") {
        answers.delete(scene);
    }

    return answer?.x === scene.pointerX && answer.y === scene.pointerY ? answer : undefined;
}

/**
 * The id of the node a click at a canvas point lands on, or `undefined` when it lands on none.
 *
 * Every pointer handler that asks "which node is under the pointer" and `elementAt` ask it here,
 * so the public answer and what a click selects cannot drift apart.
 * @param scene - The scene to pick in.
 * @param x - X in CSS pixels from the canvas's left edge.
 * @param y - Y in CSS pixels from the canvas's top edge.
 * @returns The node's id, or `undefined`.
 */
export function pickNodeId(scene: Scene, x: number, y: number): NodeIdType | undefined {
    const metadata = pickAsDrawn(scene, x, y)?.metadata as { nodeId?: NodeIdType } | null | undefined;
    return metadata?.nodeId;
}

/** In how many checks {@link nearRayScan} measures every node's radius once, a slice each check. */
const RADIUS_SLICES = 128;

/** What {@link nearRayScan} keeps between checks of one scene. */
interface NearRayState {
    /** The pass over the nodes measuring their radius, a slice a check; null between passes. */
    pass: Iterator<FrozenNode> | null;
    /** The largest radius of the last whole pass over the nodes. */
    widest: number;
    /** The largest radius of this pass so far. */
    widestSoFar: number;
    readonly ray: Ray;
    readonly inverse: Matrix;
    /** The rows {@link rowsNearRay} found, kept from check to check so a check makes no object per row. */
    found: Int32Array;
}

const nearRayStates = new WeakMap<Scene, NearRayState>();

/**
 * The rows whose place is within `reach` of a ray, in row order, for {@link nearRayScan}: numbers and typed arrays
 * only, so V8's compiled walk holds nothing of one graph and outlives it, as {@link smallRowsNear} does. Read through
 * an object, a graph's own, the compiled walk was thrown away when that graph was collected, and the next camera move
 * under a still pointer walked every row in V8's interpreter, boxing each number (issue #11662).
 * @param positions - Three floats a row.
 * @param ray - The ray's origin, then its unit direction, in the rows' space.
 * @param reach - How far from the ray a row is near it.
 * @param out - Where the rows found are written, as far as it has room.
 * @returns How many rows are near, which can be more than `out` holds.
 */
function rowsNearRay(positions: Readonly<Float32Array>, ray: Float64Array, reach: number, out: Int32Array): number {
    const ox = ray[0];
    const oy = ray[1];
    const oz = ray[2];
    const dx = ray[3];
    const dy = ray[4];
    const dz = ray[5];
    const reach2 = reach * reach;
    const room = out.length;
    let found = 0;
    for (let row = 0, at = 0; at + 2 < positions.length; row++, at += 3) {
        const cx = (positions[at] ?? 0) - ox;
        const cy = (positions[at + 1] ?? 0) - oy;
        const cz = (positions[at + 2] ?? 0) - oz;
        const along = cx * dx + cy * dy + cz * dz;
        // NaN (a row no layout placed) fails the test.
        if (cx * cx + cy * cy + cz * cz - along * along <= reach2 && along + reach >= 0) {
            if (found < room) {
                out[found] = row;
            }

            found++;
        }
    }

    return found;
}

/** The ray {@link nearRayScan} hands {@link rowsNearRay}: origin then direction. */
const nearRay = new Float64Array(6);

/**
 * A scan of only the nodes whose place, as the layout has it, is within the widest node's radius of the ray through a
 * canvas point: the moving `"objects"` path's answer for {@link rowUnderPoint}. The walk over every row reads the
 * layout's positions, a typed array, so it costs a few multiplies a row; only the nodes it keeps are read as objects,
 * and their drawn shapes are tested as a frozen scan tests them. The widest radius is measured a slice of the nodes
 * per call ({@link RADIUS_SLICES}), so no call reads every node.
 *
 * ponytail: one radius for every row, measured over the last pass; a node that grows past it is found once the pass
 * that measures it ends, or by the next pointer move. A radius per row if sizes vary widely.
 * @param scene - The scene.
 * @param rows - Its nodes.
 * @param x - X in CSS pixels.
 * @param y - Y in CSS pixels.
 * @returns The scan.
 */
function nearRayScan(scene: Scene, rows: FrozenRows, x: number, y: number): RowScan {
    let state = nearRayStates.get(scene);
    if (state === undefined) {
        state = {
            pass: null,
            widest: 0,
            widestSoFar: 0,
            ray: Ray.Zero(),
            inverse: Matrix.Identity(),
            found: new Int32Array(64),
        };
        nearRayStates.set(scene, state);
    }

    const positions = rows.positions();
    state.pass ??= rows.nodes()[Symbol.iterator]();
    for (let left = Math.ceil(positions.length / 3 / RADIUS_SLICES); left > 0; left--) {
        const next = state.pass.next();
        if (next.done === true) {
            state.widest = state.widestSoFar;
            state.widestSoFar = 0;
            state.pass = null;
            break;
        }

        state.widestSoFar = Math.max(state.widestSoFar, next.value.drawnBoundingRadius);
    }

    const reach = Math.max(state.widest, state.widestSoFar) * BOUND_PAD;
    const root = rows.root();
    scene.createPickingRayToRef(x, y, null, state.ray, null, false);
    (root?.computeWorldMatrix() ?? Matrix.IdentityReadOnly).invertToRef(state.inverse);
    const { origin, direction } = state.ray;
    const o = Vector3.TransformCoordinates(origin, state.inverse);
    const d = Vector3.TransformNormal(direction, state.inverse).normalize();
    nearRay.set([o.x, o.y, o.z, d.x, d.y, d.z]);
    let count = rowsNearRay(positions, nearRay, reach, state.found);
    if (count > state.found.length) {
        state.found = new Int32Array(Math.max(count, state.found.length * 2));
        count = rowsNearRay(positions, nearRay, reach, state.found);
    }

    const near: FrozenNode[] = [];
    for (let slot = 0; slot < count; slot++) {
        const node = rows.nodeAt(state.found[slot]);
        if (node !== undefined) {
            near.push(nearNode(node, near.length));
        }
    }

    const table = new FrozenRowTable(near);
    return new RowScan(scene, table, (at) => table.byRow[at], root);
}

/**
 * A node as {@link nearRayScan}'s table holds it: renumbered from 0, so the table is as long as the nodes kept, not
 * as the graph.
 * @param node - The node.
 * @param index - Its place among the nodes kept.
 * @returns What the table reads of it.
 */
function nearNode(node: FrozenNode, index: number): FrozenNode {
    return {
        index,
        id: node.id,
        drawnPickMesh: node.drawnPickMesh,
        drawnAnchor: node.drawnAnchor,
        drawnSourceMesh: node.drawnSourceMesh,
        drawnScaling: node.drawnScaling,
        drawnByRowScan: node.drawnByRowScan,
        drawnBoundingRadius: node.drawnBoundingRadius,
    };
}

/** What {@link rowUnderPoint} found. */
export interface RowUnderPoint {
    /** The id of the node a click there lands on, or undefined for none. */
    readonly id?: NodeIdType;
}

/** The world ray {@link labelUnderPoint} and {@link rowUnderPoint} test, and a label's own copy of it. */
const pointRays = { world: Ray.Zero(), local: Ray.Zero(), inverse: Matrix.Identity() };

/**
 * The label plane a click at a canvas point lands on, of the labels that take the pointer (every label but a node's own
 * pass-through text): one drawn on top first, as {@link pickAsDrawn} ranks it, then the nearest. Reads the scene's
 * label planes ({@link labelPlanesOf}), never `scene.meshes`.
 *
 * ponytail: a label hit wins over a node shape hit, as it does wherever a label is drawn over its node (2D, or a label
 * in front); a node shape nearer the camera than a label covers it for a click but not here. Pass the row hit's
 * distance in if 3D scenes with labels behind nodes need it.
 * @param scene - The scene.
 * @param ray - The point's world ray.
 * @param planes - The meshes to test: the scene's label planes, or its picture-only nodes' pictures.
 * @returns The plane, or null.
 */
function labelUnderPoint(
    scene: Scene,
    ray: Ray,
    planes: Iterable<AbstractMesh | LabelPlane> | undefined,
): AbstractMesh | LabelPlane | null {
    let best: AbstractMesh | LabelPlane | null = null;
    let bestOnTop = false;
    let bestAlong = Infinity;
    for (const mesh of planes ?? []) {
        const onTop = mesh.renderingGroupId >= ON_TOP_RENDERING_GROUP;
        if ((bestOnTop && !onTop) || !(mesh.isPickable && mesh.isVisible && mesh.isEnabled())) {
            continue;
        }

        const world = mesh.computeWorldMatrix();
        const { radiusWorld, along, offRay } = sphereByRay(mesh, ray);
        const radius = radiusWorld * BOUND_PAD;
        if (offRay > radius * radius || (onTop === bestOnTop && along >= bestAlong)) {
            continue;
        }

        world.invertToRef(pointRays.inverse);
        Ray.TransformToRef(ray, pointRays.inverse, pointRays.local);
        if (mesh instanceof LabelPlane ? mesh.hitBy(pointRays.local) : mesh.intersects(pointRays.local, false).hit) {
            best = mesh;
            bestOnTop = onTop;
            bestAlong = along;
        }
    }

    return best;
}

/** Each scene's pictures of nodes drawn only as a picture (shape "none"), which {@link rowUnderPoint} tests as a label. */
const pictureMeshes = new WeakMap<Scene, Set<AbstractMesh>>();

/**
 * Let {@link rowUnderPoint} find a picture-only node by its picture, as `pickNodeId` does (issue #11502): the mesh
 * carries `metadata.nodeId` and is tested until it is disposed. A node restyled with a body builds new pictures, which
 * are not kept, and disposes these.
 * @param mesh - The node's picture (image, glyph or pie).
 */
export function keepPicturePick(mesh: AbstractMesh): void {
    const scene = mesh.getScene();
    let meshes = pictureMeshes.get(scene);
    if (meshes === undefined) {
        meshes = new Set();
        pictureMeshes.set(scene, meshes);
    }

    meshes.add(mesh);
    mesh.onDisposeObservable.addOnce(() => pictureMeshes.get(scene)?.delete(mesh));
}

/**
 * What a click at a canvas point lands on, found from the rows' bounds and the label planes alone: no Babylon pick over
 * `scene.meshes`, no frame and no GPU. A label that takes the pointer answers first ({@link labelUnderPoint}), then the
 * picture of a node drawn only as one ({@link keepPicturePick}); then, on
 * the `"batched"` path, the row table, and then the few rows drawn as objects of their own, which the batches leave
 * out of it; on the `"objects"` path, a table of the built nodes near the point (or the frozen scene's, while nothing
 * moves).
 * @param scene - The scene.
 * @param x - X in CSS pixels.
 * @param y - Y in CSS pixels.
 * @returns What it found, or undefined when the scene keeps no nodes to walk.
 */
export function rowUnderPoint(scene: Scene, x: number, y: number): RowUnderPoint | undefined {
    const rows = rowScans.get(scene);
    const held = frozenRows.get(scene);
    if (rows === undefined && held === undefined) {
        return undefined;
    }

    scene.createPickingRayToRef(x, y, null, pointRays.world, null, false);
    const label =
        labelUnderPoint(scene, pointRays.world, labelPlanesOf(scene)) ??
        labelUnderPoint(scene, pointRays.world, pictureMeshes.get(scene));
    if (label !== null) {
        return { id: (label.metadata as { nodeId?: NodeIdType } | null | undefined)?.nodeId };
    }

    // The nearer of the batched rows and the built nodes, a model among them tested by its own mesh, as pickAsDrawn
    // takes the nearer of the rows and Babylon's pick (issue #11291); a tie goes to the row, as there.
    const batched = rows?.shapeRayHit(x, y) ?? null;
    let id: NodeIdType | undefined;
    if (held !== undefined) {
        const scan = frozenRowScanOf(scene) ?? nearRayScan(scene, held.rows, x, y);
        const hit = scan.shapeRayHit(x, y, true);
        id =
            hit === null || hit.distance >= (batched?.distance ?? Infinity)
                ? undefined
                : (scan.nodeAt(hit.row) as FrozenNode | undefined)?.id;
    }

    if (id === undefined && batched !== null) {
        // The row's node, as the node ID target names a batched row on a move: hover is delivered to a built `Node`.
        return { id: held?.rows.idAt(batched.row) };
    }

    // A node drawn smaller than the pointer can land on is found within NODE_PICK_MIN_RADIUS_PX, as a click finds it
    // (pickAsDrawn): a camera move under a still pointer re-picks here, and must not drop that hover.
    return {
        id: id ?? (smallNodeAnchorNear(scene, x, y)?.metadata as { nodeId?: NodeIdType } | null | undefined)?.nodeId,
    };
}

/** How much a row's bounding radius is padded, so a rounding difference drops no true candidate. */
const BOUND_PAD = 1.001;
/** How far past the best hit, as a fraction of it, the nearest-first walk still tests a row. */
const STOP_PAST_BEST = 0.001;

/** What the scan reads of a row's table. */
export interface ScannedTable {
    readonly rows: number;
    readonly rowBounds: Float32Array;
    /** One row's center, read without bringing every row up to a landing the lane owes. */
    centerOf(row: number): Vector3;
}

/** What the scan reads of a row's node, for a candidate only. */
export interface ScannedRow {
    readonly index: number;
    readonly drawnPickMesh: AbstractMesh | null;
    readonly drawnAnchor: TransformNode;
    readonly drawnSourceMesh: AbstractMesh;
    readonly drawnScaling: Readonly<Vector3>;
    readonly drawnByRowScan: boolean;
}

/** What a ray against one row reads of what draws it. */
export type RowShape = Pick<ScannedRow, "drawnByRowScan" | "drawnSourceMesh" | "drawnScaling">;

/** A row a ray hit. */
export interface RowHit {
    readonly row: number;
    /** World distance along the ray, as Babylon measures it. */
    readonly distance: number;
    readonly point: Vector3 | null;
}

/** A mesh or row a ray landed on. */
export interface DrawnHit {
    readonly mesh: TransformNode | null;
    readonly point: Vector3 | null;
}

const drawnPickable = (mesh: AbstractMesh): boolean => mesh.isPickable && mesh.isVisible && mesh.isEnabled();
const rayPickable = (mesh: AbstractMesh): boolean => mesh.isPickable && mesh.isEnabled();
/**
 * Whether a mesh draws a face: a node of shape "none" keeps a slab with no faces, and nothing of it is drawn to pick.
 * @param mesh - The mesh.
 * @returns True when it has faces.
 */
const drawsFaces = (mesh: AbstractMesh): boolean => mesh.getTotalIndices() > 0;

/** What a node mesh's metadata says of its file's draw order, for {@link drawnLaterOver}. */
interface DrawnOrder {
    readonly drawOrder?: number;
}

/**
 * The file's draw order of the node a mesh draws (`shape.drawOrder`), or undefined for none.
 * @param mesh - The mesh.
 * @returns The order.
 */
function drawOrderOf(mesh: AbstractMesh | null): number | undefined {
    return (mesh?.metadata as DrawnOrder | null | undefined)?.drawOrder;
}

/**
 * The hit of a node a file draws later (a higher `shape.drawOrder`) inside the slab of the node the ray hit nearest,
 * or the nearest hit itself.
 *
 * In 3D a flat node is a slab as deep as a fiftieth of its smaller side, and its draw order does not move it (it only
 * orders 2D, `NodeMesh.placeByDrawOrder`). So where a file draws a box first and nodes over it in the same plane, the
 * bigger box's front face is the nearer, and a click on a node inside it took the box: every gene of the NDEx CX2
 * "Toll-like receptor pathway" sample selected its pathway box in 3D (issue #10116). Only when the nearest hit has a
 * draw order are the other hits looked at.
 * @param hits - Every hit of the pick.
 * @param nearest - The nearest hit.
 * @returns The hit to answer with.
 */
function drawnLaterOver(hits: readonly PickingInfo[], nearest: PickingInfo): PickingInfo {
    const picked = nearest.pickedMesh;
    let order = drawOrderOf(picked);
    if (picked === null || order === undefined) {
        return nearest;
    }

    const slab = 2 * picked.getBoundingInfo().boundingBox.extendSizeWorld.z;
    let best = nearest;
    for (const hit of hits) {
        const hitOrder = drawOrderOf(hit.pickedMesh);
        if (hitOrder !== undefined && hitOrder > order && hit.distance - nearest.distance <= slab) {
            best = hit;
            order = hitOrder;
        }
    }

    return best;
}

/** What a node mesh's metadata names: its node, with the row and source it is drawn from. */
interface DrawnNodeOf {
    readonly graphNode?: Pick<ScannedRow, "index" | "drawnSourceMesh">;
}

/**
 * Whether one mesh is a node drawn after another node's mesh ({@link drawnAfter}); false when either is no node.
 * @param mesh - One mesh.
 * @param other - The other.
 * @returns True when `mesh` draws later.
 */
function meshDrawnAfter(mesh: AbstractMesh | null, other: AbstractMesh | null): boolean {
    const a = (mesh?.metadata as DrawnNodeOf | null | undefined)?.graphNode;
    const b = (other?.metadata as DrawnNodeOf | null | undefined)?.graphNode;
    return (
        a !== undefined &&
        b !== undefined &&
        drawnAfter({ source: a.drawnSourceMesh, row: a.index }, { source: b.drawnSourceMesh, row: b.index })
    );
}

/**
 * The nearest of a pick's hits, as `scene.pick` finds it, except that of nodes at one depth the one drawn later wins:
 * it covers the other there (issue #11209), where `scene.pick` keeps the first mesh `scene.meshes` lists.
 * @param hits - Every hit, in `scene.meshes` order.
 * @returns The hit, or a miss.
 */
function nearestAsDrawn(hits: readonly PickingInfo[]): PickingInfo {
    let best: PickingInfo | null = null;
    for (const hit of hits) {
        if (
            best === null ||
            hit.distance < best.distance ||
            (hit.distance === best.distance && meshDrawnAfter(hit.pickedMesh, best.pickedMesh))
        ) {
            best = hit;
        }
    }

    return best ?? new PickingInfo();
}

/**
 * The on-top rule of {@link pickAsDrawn}: a mesh drawn on top that is hit wins, otherwise the
 * nearest hit does.
 * @param scene - The scene.
 * @param x - X in CSS pixels.
 * @param y - Y in CSS pixels.
 * @param admit - Which meshes may be picked.
 * @returns Babylon's answer, and whether it is a mesh drawn on top.
 */
function pickMeshes(
    scene: Scene,
    x: number,
    y: number,
    admit: (mesh: AbstractMesh) => boolean,
): { info: PickingInfo; onTop: boolean } {
    pickWork.meshPicks++;
    const ray = scene.createPickingRay(x, y, null, null);
    const onTop = babylonPick(scene)(
        x,
        y,
        alongRay(scene, ray, (mesh) => mesh.renderingGroupId >= ON_TOP_RENDERING_GROUP && admit(mesh)),
    );
    // Every hit at once, from the same per-mesh rays `scene.pick` tests: one walk answers the nearest, a tie at one
    // depth and a later draw order.
    const hits = onTop.hit ? [] : (scene.multiPick(x, y, alongRay(scene, ray, admit)) ?? []);
    const answer = onTop.hit
        ? { info: onTop, onTop: true }
        : { info: drawnLaterOver(hits, nearestAsDrawn(hits)), onTop: false };
    lastMeshPick = { scene, mesh: answer.info.pickedMesh, onTop: answer.onTop, info: answer.info };
    return answer;
}

/** Where {@link smallRowsNear} looks, in CSS pixels, and how a row's bound becomes its drawn radius. */
interface SmallRowReach {
    /** The pick radius. */
    readonly radius: number;
    /** The point's x. */
    readonly x: number;
    /** The point's y. */
    readonly y: number;
    /** Half the canvas's width. */
    readonly halfWidth: number;
    /** Half its height. */
    readonly halfHeight: number;
    /** A row's bound to its drawn radius, times its clip w. */
    readonly scale: number;
}

/**
 * The rows drawn small whose center on screen is within their reach of a point ({@link smallNodeReach}): the one loop
 * of {@link RowScan.smallRowNear} that sees every row. Each row found, in row order, and its squared distance are
 * written to `outRows` and `outD2` while they have room.
 *
 * A function of typed arrays and numbers alone, not a method: optimized code that reads one element's objects, or
 * calls its functions, holds them weakly, and V8 throws the code away when that element is collected ("embedded weak
 * objects cleared"). Every walk after that ran unoptimized, boxing numbers per row, until V8 optimized it again
 * (issue #11852). Testing each row found against what draws it is left to the caller.
 * @param bounds - Each row's center and bound, four floats a row.
 * @param rows - The rows.
 * @param clip - The rows' space to clip space.
 * @param near - The point and the reach.
 * @param outRows - Where the rows found go.
 * @param outD2 - Where their squared distances go.
 * @returns How many rows it found, which is more than `outRows` holds when it ran out of room.
 */
function smallRowsNear(
    bounds: Float32Array,
    rows: number,
    clip: Matrix["m"],
    near: SmallRowReach,
    outRows: Int32Array,
    outD2: Float64Array,
): number {
    const { radius, x, y, halfWidth, halfHeight, scale } = near;
    const reachLimit = radius + NODE_PICK_RASTER_SLACK_PX;
    const room = outRows.length;
    let found = 0;
    for (let row = 0, at = 0; row < rows; row++, at += 4) {
        const size = bounds[at + 3] ?? 0;
        const cx = bounds[at] ?? 0;
        const cy = bounds[at + 1] ?? 0;
        const cz = bounds[at + 2] ?? 0;
        const w = cx * clip[3] + cy * clip[7] + cz * clip[11] + clip[15];
        if (size <= 0 || w <= 0) {
            continue;
        }

        // smallNodeReach, written out: a call per row that takes a fraction boxes it until V8 inlines the call.
        const drawn = (size * scale) / w;
        if (drawn >= reachLimit) {
            continue;
        }

        // NaN stays NaN, so no row is near, as smallNodeReach's 0 answered.
        const reach = Math.max(radius, drawn);

        const dx = ((cx * clip[0] + cy * clip[4] + cz * clip[8] + clip[12]) / w + 1) * halfWidth - x;
        const dy = (1 - (cx * clip[1] + cy * clip[5] + cz * clip[9] + clip[13]) / w) * halfHeight - y;
        const d2 = dx * dx + dy * dy;
        if (d2 < reach * reach) {
            if (found < room) {
                outRows[found] = row;
                outD2[found] = d2;
            }

            found++;
        }
    }

    return found;
}

/**
 * The picks over the rows of one graph, Babylon's own narrow phase on a shared source mesh.
 *
 * Babylon derives a separate float32 ray for each mesh, so only the same arithmetic gets the same
 * answer: {@link RowScan.shapeRayHit} takes the screen point for that reason, and builds each
 * candidate's world matrix as the row's translation and scale, under the graph root. A closed form
 * or a hand-written triangle test disagreed at about 50,000 of 2,120,000 points.
 *
 * An exact tie goes to the row drawn later ({@link drawnAfter}), which covers the other there: the row the canvas
 * shows (issue #11209).
 */
export class RowScan {
    private readonly identity = Matrix.Identity();
    private readonly local = Matrix.Identity();
    private readonly world = Matrix.Identity();
    private readonly inverse = Matrix.Identity();
    private readonly worldRay = Ray.Zero();
    private readonly rowRay = Ray.Zero();
    /**
     * What {@link RowScan.candidates} found, kept from walk to walk so a pick makes no object per row (issue #11391):
     * each reached row, how far along the ray its bound starts, and their order nearest first, as slots of the two.
     */
    private reachedRows = new Int32Array(64);
    private reachedNear = new Float64Array(64);
    private reachedOrder = new Int32Array(64);

    /**
     * Scan one graph's rows.
     * @param scene - The scene.
     * @param table - The rows.
     * @param nodeAt - A row's node.
     * @param root - What rows are placed inside, or null when they are in the world.
     * @param shapeAt - What draws a row, for testing a ray against it: a row drawn with no `Node` answers from its
     *     row, so a ray that only passes near rows builds no `Node` for them (issue #9166). By default, its node.
     */
    constructor(
        private readonly scene: Scene,
        private readonly table: ScannedTable,
        readonly nodeAt: (row: number) => ScannedRow | undefined,
        private readonly root: TransformNode | null,
        private readonly shapeAt: (row: number) => RowShape | undefined = nodeAt,
    ) {}

    /**
     * The row at a canvas point.
     * @param x - X in CSS pixels.
     * @param y - Y in CSS pixels.
     * @param ownMeshes - Also test a row the scan leaves to Babylon (a model) by its own pick mesh, as Babylon's pick
     *     tests it, for an answer with no Babylon pick over every mesh ({@link rowUnderPoint}).
     * @returns The nearest row hit, or null.
     */
    shapeRayHit(x: number, y: number, ownMeshes = false): RowHit | null {
        const { scene, rowRay } = this;
        scene.createPickingRayToRef(x, y, null, this.worldRay, null, false);
        return this.walk(
            this.worldRay,
            (world) => {
                scene.createPickingRayToRef(x, y, world, rowRay, null, false);
                return rowRay;
            },
            ownMeshes,
        );
    }

    /**
     * Whether a canvas point lands on one row's own shape, tested as {@link RowScan.shapeRayHit} tests
     * each row, with no walk over the others.
     * @param row - The row.
     * @param x - X in CSS pixels.
     * @param y - Y in CSS pixels.
     * @returns Whether it does, or undefined for a row the scan leaves to Babylon's pick.
     */
    hitsRowAt(row: number, x: number, y: number): boolean | undefined {
        const { scene, rowRay } = this;
        const hit = this.narrow(row, this.root?.computeWorldMatrix() ?? this.identity, (world) => {
            scene.createPickingRayToRef(x, y, world, rowRay, null, false);
            return rowRay;
        });
        return hit === null ? undefined : hit.hit;
    }

    /**
     * The row a world ray hits: {@link RowScan.shapeRayHit} for what has no screen point.
     * @param ray - The ray.
     * @returns The nearest row hit, or null.
     */
    rowRayHit(ray: Ray): RowHit | null {
        return this.walk(ray, (world) => this.rayInRow(ray, world));
    }

    /**
     * Where a world ray meets one row and nothing else, as `Ray.intersectsMeshes` answers for the
     * row's mesh: {@link RowScan.rowRayHit}'s nearest row is the wrong answer for an edge's end,
     * whose ray starts inside one node and may cross others on its way.
     * @param row - The row.
     * @param ray - The ray.
     * @param drawn - What draws the row, when the caller has it: a row drawn with no `Node` passes its own source
     *     mesh, so asking where a ray meets it builds no `Node` (issue #9166).
     * @returns The point, or null for a miss.
     */
    rowRayHitOn(row: number, ray: Ray, drawn: RowShape | undefined = this.shapeAt(row)): Vector3 | null {
        const root = this.root?.computeWorldMatrix() ?? this.identity;
        // a closed convex shape (box, cylinder, cone, polyhedron) is met from its face planes, as a node's own mesh is
        const convex =
            drawn?.drawnByRowScan === true
                ? convexRayHit(drawn.drawnSourceMesh, ray, this.rowWorld(row, root, drawn))
                : null;
        return convex === undefined
            ? (this.narrow(row, root, (world) => this.rayInRow(ray, world), drawn)?.pickedPoint ?? null)
            : convex;
    }

    /**
     * A row's center in the world.
     * @param row - The row.
     * @returns The point.
     */
    worldCenter(row: number): Vector3 {
        // one row, so a landing the lane owes is read for this row alone, not written for every row
        return Vector3.TransformCoordinates(this.table.centerOf(row), this.root?.computeWorldMatrix() ?? this.identity);
    }

    /**
     * {@link RowScan.worldCenter} into a vector it is given, for a walk that must not allocate.
     * @param row - The row.
     * @param root - {@link RowScan.rootMatrix}.
     * @param out - Where to write the point.
     * @returns `out`.
     */
    worldCenterToRef(row: number, root: Matrix, out: Vector3): Vector3 {
        const { rowBounds: bounds } = this.table;
        const at = row * 4;
        return Vector3.TransformCoordinatesFromFloatsToRef(bounds[at], bounds[at + 1], bounds[at + 2], root, out);
    }

    /**
     * The drawn rows whose centers lie inside a polygon on the canvas, in one typed walk: a row
     * that is hidden or not placed has a bound of 0 and is skipped, a row behind the camera is
     * skipped, and a row drawn behind another is kept.
     * @param polygon - The polygon, in CSS pixels from the canvas's top-left corner.
     * @returns The rows, in row order.
     */
    rowsInRegion(polygon: readonly CanvasPoint[]): number[] {
        const camera = this.scene.activeCamera;
        const found: number[] = [];
        if (!camera) {
            return found;
        }

        regionWork.rows += this.table.rows;
        const { view, clip, halfWidth, halfHeight } = this.toScreen(camera);
        const box = polygonBox(polygon);
        const { rowBounds: bounds, rows } = this.table;
        for (let row = 0, at = 0; row < rows; row++, at += 4) {
            if ((bounds[at + 3] ?? 0) <= 0) {
                continue;
            }

            const x = bounds[at] ?? 0;
            const y = bounds[at + 1] ?? 0;
            const z = bounds[at + 2] ?? 0;
            if (x * view[2] + y * view[6] + z * view[10] + view[14] < camera.minZ) {
                continue;
            }

            const w = x * clip[3] + y * clip[7] + z * clip[11] + clip[15];
            const sx = ((x * clip[0] + y * clip[4] + z * clip[8] + clip[12]) / w + 1) * halfWidth;
            const sy = (1 - (x * clip[1] + y * clip[5] + z * clip[9] + clip[13]) / w) * halfHeight;
            if (
                sx >= box.minX &&
                sx <= box.maxX &&
                sy >= box.minY &&
                sy <= box.maxY &&
                insidePolygon(polygon, sx, sy)
            ) {
                found.push(row);
            }
        }

        return found;
    }

    /**
     * The row line nearest a point, within `best`, in one typed walk: each line runs between its two nodes'
     * centers, as `PulledLineBatch` draws it, put on screen as {@link screenProjector} does. A line with an end
     * behind the camera is skipped, as {@link pickEdgeAt} skips such an edge; of lines equally near, the last wins.
     * @param px - X in CSS pixels.
     * @param py - Y in CSS pixels.
     * @param best - The farthest a line may be, in the same pixels.
     * @param lines - The lines.
     * @param only - Measure only these edge rows.
     * @returns The edge row and its distance, or null when no line is that near.
     */
    nearestRowLine(
        px: number,
        py: number,
        best: number,
        lines: RowLinePicks,
        only?: readonly number[],
    ): { row: number; distance: number } | null {
        const camera = this.scene.activeCamera;
        if (!camera) {
            return null;
        }

        const { view, clip, halfWidth, halfHeight } = this.toScreen(camera);
        const { minZ } = camera;
        const { rowBounds: bounds } = this.table;
        let nearest = best;
        let found = -1;
        let measured = 0;
        lines.forEachShown((row, source, target) => {
            measured++;
            const a = source * 4;
            const b = target * 4;
            const ax = bounds[a] ?? 0;
            const ay = bounds[a + 1] ?? 0;
            const az = bounds[a + 2] ?? 0;
            const bx = bounds[b] ?? 0;
            const by = bounds[b + 1] ?? 0;
            const bz = bounds[b + 2] ?? 0;
            if (
                ax * view[2] + ay * view[6] + az * view[10] + view[14] < minZ ||
                bx * view[2] + by * view[6] + bz * view[10] + view[14] < minZ
            ) {
                return;
            }

            const aw = ax * clip[3] + ay * clip[7] + az * clip[11] + clip[15];
            const sax = ((ax * clip[0] + ay * clip[4] + az * clip[8] + clip[12]) / aw + 1) * halfWidth;
            const say = (1 - (ax * clip[1] + ay * clip[5] + az * clip[9] + clip[13]) / aw) * halfHeight;
            const bw = bx * clip[3] + by * clip[7] + bz * clip[11] + clip[15];
            const sbx = ((bx * clip[0] + by * clip[4] + bz * clip[8] + clip[12]) / bw + 1) * halfWidth;
            const sby = (1 - (bx * clip[1] + by * clip[5] + bz * clip[9] + clip[13]) / bw) * halfHeight;
            const dx = sbx - sax;
            const dy = sby - say;
            const length2 = dx * dx + dy * dy;
            const t = length2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - sax) * dx + (py - say) * dy) / length2));
            const distance = Math.hypot(px - (sax + t * dx), py - (say + t * dy));
            if (distance <= nearest) {
                nearest = distance;
                found = row;
            }
        }, only);
        // A curve whose box on screen is farther from the point than the nearest line so far is not measured: a pick
        // reads the points of the curves near it only, not every point of every curve (issue #11870).
        const near = (box: Float32Array, at: number): boolean =>
            !boxFarFrom(box, at, { view, clip, minZ, halfWidth, halfHeight }, px, py, nearest);
        lines.forEachShownCurve?.(
            (row, points) => {
                measured++;
                // The previous point on screen as two numbers, not an object per point (issue #11391); NaN when there is none.
                let previousX = Number.NaN;
                let previousY = Number.NaN;
                for (let at = 0; at < points.length; at += 4) {
                    const x = points[at];
                    const y = points[at + 1];
                    const z = points[at + 2];
                    const depth = x * view[2] + y * view[6] + z * view[10] + view[14];
                    if (depth < minZ) {
                        previousX = Number.NaN;
                        continue;
                    }

                    const pointW = x * clip[3] + y * clip[7] + z * clip[11] + clip[15];
                    const screenX = ((x * clip[0] + y * clip[4] + z * clip[8] + clip[12]) / pointW + 1) * halfWidth;
                    const screenY = (1 - (x * clip[1] + y * clip[5] + z * clip[9] + clip[13]) / pointW) * halfHeight;
                    if (!Number.isNaN(previousX)) {
                        const distance = segmentDistance(px, py, previousX, previousY, screenX, screenY);
                        if (distance <= nearest) {
                            nearest = distance;
                            found = row;
                        }
                    }

                    previousX = screenX;
                    previousY = screenY;
                }
            },
            only,
            near,
        );
        edgePickWork.rowLines += measured;
        return found === -1 ? null : { row: found, distance: nearest };
    }

    /**
     * How a row's center goes to the screen now: root, then view (for the depth), and root, view and projection
     * (for the screen), as `screenProjector` and `pickEdgeAt` take them, with half the canvas in CSS pixels. The
     * camera's matrices, not the scene's: the scene's are unset until its first frame.
     * @param camera - The scene's active camera.
     * @returns The matrices' values and the half sizes.
     */
    private toScreen(camera: Camera): {
        view: Matrix["m"];
        clip: Matrix["m"];
        halfWidth: number;
        halfHeight: number;
    } {
        const root = this.rootMatrix();
        const engine = this.scene.getEngine();
        const css = engine.getHardwareScalingLevel();
        return {
            view: root.multiply(camera.getViewMatrix()).m,
            clip: root.multiply(camera.getViewMatrix().multiply(camera.getProjectionMatrix())).m,
            halfWidth: 0.5 * engine.getRenderWidth() * css,
            halfHeight: 0.5 * engine.getRenderHeight() * css,
        };
    }

    /**
     * What places every row in the world.
     * @returns The root's world matrix, or identity when rows are in the world.
     */
    rootMatrix(): Matrix {
        return this.root?.computeWorldMatrix() ?? this.identity;
    }

    /**
     * {@link pickAsDrawn} with rows answered by the scan and everything else by Babylon.
     * @param x - X in CSS pixels.
     * @param y - Y in CSS pixels.
     * @returns The mesh, or null.
     */
    pickPoint(x: number, y: number): TransformNode | null {
        const { info, onTop } = pickMeshes(this.scene, x, y, (mesh) => drawnPickable(mesh) && !this.covers(mesh));
        return onTop ? info.pickedMesh : this.nearer(info, this.shapeRayHit(x, y)).mesh;
    }

    /**
     * The row drawn small whose center is nearest a point and within its reach of it ({@link smallNodeReach}), in one
     * typed walk: {@link smallNodeNear} for the rows. Only the row found builds its node.
     * @param x - X in CSS pixels.
     * @param y - Y in CSS pixels.
     * @param radius - The radius, in CSS pixels.
     * @returns The row's anchor, or null.
     */
    smallRowNear(x: number, y: number, radius: number): TransformNode | null {
        const camera = this.scene.activeCamera;
        if (!camera) {
            return null;
        }

        const { clip, halfHeight, halfWidth } = this.toScreen(camera);
        const r = this.rootMatrix().m;
        const scale = Math.hypot(r[0], r[1], r[2]) * Math.abs(camera.getProjectionMatrix().m[5]) * halfHeight;
        const { rowBounds: bounds, rows } = this.table;
        const near = { radius, x, y, halfWidth, halfHeight, scale };
        let count = smallRowsNear(bounds, rows, clip, near, this.reachedRows, this.reachedNear);
        if (count > this.reachedRows.length) {
            while (this.reachedRows.length < count) {
                this.growReached();
            }

            count = smallRowsNear(bounds, rows, clip, near, this.reachedRows, this.reachedNear);
        }

        let best = Infinity;
        let found = -1;
        for (let slot = 0; slot < count; slot++) {
            const row = this.reachedRows[slot];
            const d2 = this.reachedNear[slot];
            const shape = d2 < best ? this.shapeAt(row) : undefined;
            if (shape?.drawnByRowScan === true && drawsFaces(shape.drawnSourceMesh)) {
                best = d2;
                found = row;
            }
        }

        return found < 0 ? null : (this.nodeAt(found)?.drawnAnchor ?? null);
    }

    /**
     * The world point at a canvas point, as {@link pickWorldPoint} answers it: Babylon's pick
     * among the meshes the scan does not cover, and the nearer of that and the rows.
     * @param x - X in CSS pixels.
     * @param y - Y in CSS pixels.
     * @returns The point, or null when nothing is there.
     */
    pointAt(x: number, y: number): Vector3 | null {
        const info = this.scene.pick(x, y, (mesh) => drawnPickable(mesh) && !this.covers(mesh));
        return this.nearer(info, this.shapeRayHit(x, y)).point;
    }

    /**
     * What a world ray lands on, as {@link pickRayAsDrawn} answers it.
     * @param ray - The ray.
     * @returns The mesh and point.
     */
    pickRay(ray: Ray): DrawnHit {
        const admit = (mesh: AbstractMesh): boolean => rayPickable(mesh) && !this.covers(mesh);
        return this.nearer(babylonPickWithRay(this.scene)(ray, alongRay(this.scene, ray, admit)), this.rowRayHit(ray));
    }

    /**
     * Whether the scan answers for a mesh, so Babylon's pick must leave it out.
     * @param mesh - The mesh.
     * @returns True for the own mesh of a row the table holds, unless its kind stays on Babylon.
     * @internal
     */
    covers(mesh: AbstractMesh): boolean {
        const node = (mesh.metadata as { graphNode?: ScannedRow } | null | undefined)?.graphNode;
        return node?.drawnPickMesh === mesh && node.index < this.table.rows && node.drawnByRowScan;
    }

    /**
     * The nearer of a mesh and a row. An exact tie goes to the row: its mesh was built first.
     * @param info - Babylon's answer among the meshes.
     * @param row - The scan's answer among the rows.
     * @returns The mesh and point.
     */
    private nearer(info: PickingInfo | null, row: RowHit | null): DrawnHit {
        if (row !== null && (info?.hit !== true || row.distance <= info.distance)) {
            return { mesh: this.nodeAt(row.row)?.drawnAnchor ?? null, point: row.point };
        }

        return { mesh: info?.pickedMesh ?? null, point: info?.pickedPoint ?? null };
    }

    /**
     * A world ray in the space of a mesh with this world matrix.
     * @param ray - The ray.
     * @param world - The matrix.
     * @returns The ray, valid until the next call.
     */
    private rayInRow(ray: Ray, world: Matrix): Ray {
        world.invertToRef(this.inverse);
        Ray.TransformToRef(ray, this.inverse, this.rowRay);
        return this.rowRay;
    }

    /**
     * Walk the rows a ray can reach, nearest first, stopping past the best hit.
     * @param ray - The ray in world space.
     * @param rayFor - The ray Babylon would test a mesh with this world matrix against.
     * @param ownMeshes - Test a row left to Babylon by its own pick mesh ({@link RowScan.shapeRayHit}).
     * @returns The nearest row hit, or null.
     */
    private walk(ray: Ray, rayFor: (world: Matrix) => Ray, ownMeshes = false): RowHit | null {
        pickWork.rowScans++;
        const root = this.root?.computeWorldMatrix() ?? this.identity;
        root.invertToRef(this.inverse);
        const origin = Vector3.TransformCoordinates(ray.origin, this.inverse);
        const direction = Vector3.TransformNormal(ray.direction, this.inverse);
        const stretch = direction.length();
        direction.scaleInPlace(1 / stretch);

        let best: RowHit | null = null;
        const sorted = this.sortReached(this.candidates(origin, direction));
        const { reachedRows: rows, reachedNear: nears } = this;
        for (const slot of sorted) {
            const row = rows[slot];
            if (
                best !== null &&
                nears[slot] / stretch > best.distance + STOP_PAST_BEST * (1 + Math.abs(best.distance))
            ) {
                break;
            }

            const hit = this.narrow(row, root, rayFor) ?? (ownMeshes ? this.ownMeshHit(row, rayFor) : null);
            if (
                hit?.hit === true &&
                (best === null ||
                    hit.distance < best.distance ||
                    (hit.distance === best.distance && this.drawnAfter(row, best.row)))
            ) {
                best = { row, distance: hit.distance, point: hit.pickedPoint };
            }
        }

        return best === null ? null : this.drawnLaterRow(best, sorted, stretch, root, rayFor);
    }

    /**
     * Whether a row is drawn after another, which covers it where the two overlap at one depth ({@link drawnAfter}).
     * @param row - One row.
     * @param other - The other.
     * @returns True when `row` is drawn later.
     */
    private drawnAfter(row: number, other: number): boolean {
        return drawnAfter(
            { source: this.shapeAt(row)?.drawnSourceMesh, row },
            { source: this.shapeAt(other)?.drawnSourceMesh, row: other },
        );
    }

    /**
     * {@link drawnLaterOver} among the rows: the hit of a row a file draws later (a higher `shape.drawOrder`, read off
     * its source mesh) inside the slab of the nearest row, or the nearest row itself. Only a nearest row with a draw
     * order looks again.
     * @param nearest - The nearest row hit.
     * @param sorted - The slots of the rows the ray reaches ({@link RowScan.reachedRows}), nearest bound first.
     * @param stretch - How the rows' space stretches the ray.
     * @param root - {@link RowScan.rootMatrix}.
     * @param rayFor - The ray Babylon would test a mesh with this world matrix against.
     * @returns The hit to answer with.
     */
    private drawnLaterRow(
        nearest: RowHit,
        sorted: Int32Array,
        stretch: number,
        root: Matrix,
        rayFor: (world: Matrix) => Ray,
    ): RowHit {
        const shape = this.shapeAt(nearest.row);
        let order = drawOrderOf(shape?.drawnSourceMesh ?? null);
        if (shape === undefined || order === undefined) {
            return nearest;
        }

        const { m } = this.rowWorld(nearest.row, root, shape);
        const depth = Math.hypot(m[8], m[9], m[10]);
        const slab = 2 * shape.drawnSourceMesh.getBoundingInfo().boundingBox.extendSize.z * depth;
        let best = nearest;
        const { reachedRows: rows, reachedNear: nears } = this;
        for (const slot of sorted) {
            const row = rows[slot];
            if (nears[slot] / stretch > nearest.distance + slab) {
                break;
            }

            const drawn = this.shapeAt(row);
            const rowOrder = drawOrderOf(drawn?.drawnSourceMesh ?? null);
            if (rowOrder === undefined || rowOrder <= order) {
                continue;
            }

            const hit = this.narrow(row, root, rayFor, drawn);
            if (hit?.hit === true && hit.distance - nearest.distance <= slab) {
                best = { row, distance: hit.distance, point: hit.pickedPoint };
                order = rowOrder;
            }
        }

        return best;
    }

    /**
     * The rows whose padded bound a ray reaches: the one loop that sees every row.
     * @param origin - The ray's origin, in the rows' space.
     * @param direction - Its unit direction, in the rows' space.
     * @returns How many rows it found: each one's row and how far along the ray its bound starts are written to
     *     {@link RowScan.reachedRows} and {@link RowScan.reachedNear}, so the walk makes no object per row (#11391).
     */
    private candidates(origin: Vector3, direction: Vector3): number {
        const { rowBounds: bounds, rows } = this.table;
        const { x: ox, y: oy, z: oz } = origin;
        const { x: dx, y: dy, z: dz } = direction;
        let found = 0;
        for (let row = 0, at = 0; row < rows; row++, at += 4) {
            const radius = (bounds[at + 3] ?? 0) * BOUND_PAD;
            const cx = (bounds[at] ?? 0) - ox;
            const cy = (bounds[at + 1] ?? 0) - oy;
            const cz = (bounds[at + 2] ?? 0) - oz;
            const along = cx * dx + cy * dy + cz * dz;
            const reach = radius * radius - (cx * cx + cy * cy + cz * cz - along * along);
            if (radius > 0 && reach >= 0 && along + radius >= 0) {
                if (found === this.reachedRows.length) {
                    this.growReached();
                }

                this.reachedRows[found] = row;
                this.reachedNear[found] = along - Math.sqrt(reach);
                found++;
            }
        }

        return found;
    }

    /**
     * Put the slots {@link RowScan.candidates} found in order, nearest bound first and a tie in row order, as a stable
     * sort of the rows would. A heap sort in place: a typed array's sort with a comparator copies it into two arrays
     * of its length, an allocation per row reached (issue #11391).
     * @param count - How many slots it found.
     * @returns The slots in order, a view of {@link RowScan.reachedOrder}.
     */
    private sortReached(count: number): Int32Array {
        const order = this.reachedOrder;
        for (let slot = 0; slot < count; slot++) {
            order[slot] = slot;
        }

        for (let start = (count >> 1) - 1; start >= 0; start--) {
            this.siftDown(start, count);
        }

        for (let end = count - 1; end > 0; end--) {
            const top = order[0];
            order[0] = order[end];
            order[end] = top;
            this.siftDown(0, end);
        }

        return order.subarray(0, count);
    }

    /**
     * Move one slot of {@link RowScan.reachedOrder} down its heap until no slot below it sorts after it.
     * @param start - Where the slot is.
     * @param end - Where the heap ends.
     */
    private siftDown(start: number, end: number): void {
        const order = this.reachedOrder;
        let at = start;
        for (let child = 2 * at + 1; child < end; child = 2 * at + 1) {
            if (child + 1 < end && this.slotAfter(order[child + 1], order[child])) {
                child++;
            }

            if (!this.slotAfter(order[child], order[at])) {
                return;
            }

            const held = order[at];
            order[at] = order[child];
            order[child] = held;
            at = child;
        }
    }

    /**
     * Whether one slot of {@link RowScan.reachedNear} sorts after another. Slots are found in row order, so of two at
     * one distance the lower slot is the lower row.
     * @param a - One slot.
     * @param b - The other.
     * @returns True when `a` sorts after `b`.
     */
    private slotAfter(a: number, b: number): boolean {
        const near = this.reachedNear;
        return near[a] > near[b] || (near[a] === near[b] && a > b);
    }

    /** Double the room {@link RowScan.candidates} writes into, keeping what it holds. */
    private growReached(): void {
        const size = this.reachedRows.length * 2;
        const rows = new Int32Array(size);
        const near = new Float64Array(size);
        rows.set(this.reachedRows);
        near.set(this.reachedNear);
        this.reachedRows = rows;
        this.reachedNear = near;
        this.reachedOrder = new Int32Array(size);
    }

    /**
     * Babylon's own test of one row.
     * @param row - The row.
     * @param root - The matrix rows are placed under.
     * @param rayFor - The ray for a world matrix.
     * @param node - What draws the row.
     * @returns What Babylon found, or null for a row the scan leaves to Babylon.
     */
    private narrow(
        row: number,
        root: Matrix,
        rayFor: (world: Matrix) => Ray,
        node: RowShape | undefined = this.shapeAt(row),
    ): PickingInfo | null {
        if (node?.drawnByRowScan !== true) {
            return null;
        }

        return node.drawnSourceMesh.intersects(
            rayFor(this.rowWorld(row, root, node)),
            false,
            undefined,
            false,
            this.world,
            false,
        );
    }

    /**
     * Babylon's test of a row's own pick mesh, as its pick over the meshes tests it: for a row the scan leaves to
     * Babylon, a model picked by its whole box (`NodeMesh.createModelInstance`).
     * @param row - The row.
     * @param rayFor - The ray for a world matrix.
     * @returns What Babylon found, or null when the row has no pickable mesh of its own.
     */
    private ownMeshHit(row: number, rayFor: (world: Matrix) => Ray): PickingInfo | null {
        const mesh = this.nodeAt(row)?.drawnPickMesh;
        return mesh && drawnPickable(mesh) ? mesh.intersects(rayFor(mesh.computeWorldMatrix()), false) : null;
    }

    /**
     * Where a row's node is drawn in the world: its bound's center and its scaling, under graph-root.
     * @param row - The row.
     * @param root - {@link RowScan.rootMatrix}.
     * @param node - What draws the row.
     * @returns The matrix, which the next call overwrites.
     */
    private rowWorld(row: number, root: Matrix, node: RowShape | undefined = this.shapeAt(row)): Matrix {
        const { rowBounds: bounds } = this.table;
        const at = row * 4;
        const { x, y, z } = node?.drawnScaling ?? { x: 1, y: 1, z: 1 };
        Matrix.FromValuesToRef(
            x,
            0,
            0,
            0,
            0,
            y,
            0,
            0,
            0,
            0,
            z,
            0,
            bounds[at] ?? 0,
            bounds[at + 1] ?? 0,
            bounds[at + 2] ?? 0,
            1,
            this.local,
        );
        this.local.multiplyToRef(root, this.world);
        return this.world;
    }
}

/** A point on the canvas, in CSS pixels from its top-left corner. */
export interface CanvasPoint {
    readonly x: number;
    readonly y: number;
}

/** What region walks read: rows from a row table, and nodes one at a time off it. */
export const regionWork = { rows: 0, nodes: 0 };

/**
 * A polygon's bounding box.
 * @param polygon - The polygon.
 * @returns Its least and greatest x and y.
 */
function polygonBox(polygon: readonly CanvasPoint[]): {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
} {
    const box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    for (const { x, y } of polygon) {
        box.minX = Math.min(box.minX, x);
        box.minY = Math.min(box.minY, y);
        box.maxX = Math.max(box.maxX, x);
        box.maxY = Math.max(box.maxY, y);
    }

    return box;
}

/**
 * Whether a point lies inside a polygon, by the even-odd rule, so a lasso that crosses itself
 * leaves out what it wound around twice.
 * @param polygon - The polygon; its last point joins its first.
 * @param x - The point's x.
 * @param y - The point's y.
 * @returns True inside.
 */
export function insidePolygon(polygon: readonly CanvasPoint[], x: number, y: number): boolean {
    let inside = false;
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
        const a = polygon[i];
        const b = polygon[j];
        if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) {
            inside = !inside;
        }
    }

    return inside;
}

/** Each scene's scan, once its graph opened a row table. */
const rowScans = new WeakMap<Scene, RowScan>();

/**
 * Start the scan of a graph whose row table just opened.
 * @param scene - The scene.
 * @param table - The rows.
 * @param nodeAt - A row's node.
 * @param root - What rows are placed inside.
 * @param shapeAt - What draws a row, without building a `Node` for a row drawn with none.
 */
export function openRowScan(
    scene: Scene,
    table: ScannedTable,
    nodeAt: (row: number) => ScannedRow | undefined,
    root: TransformNode,
    shapeAt?: (row: number) => RowShape | undefined,
): void {
    rowScans.set(scene, new RowScan(scene, table, nodeAt, root, shapeAt));
}

/**
 * A scene's scan.
 * @param scene - The scene.
 * @returns The scan, or undefined until its graph opens a row table.
 */
export function rowScanOf(scene: Scene): RowScan | undefined {
    return rowScans.get(scene);
}

/**
 * Where a graph on the `"objects"` path, which keeps no row table, tells the picks its nodes while nothing moves.
 */
export interface FrozenRows {
    /**
     * A number that stays the same while the scene draws the frozen list of what is drawn, so nothing moved, and
     * changes when it thaws; or null while it is not frozen.
     */
    epoch(): number | null;
    /** The built nodes. */
    nodes(): Iterable<FrozenNode>;
    /** What node meshes are placed inside. */
    root(): TransformNode | null;
    /** Where the layout has each row, three floats a row in the space of {@link FrozenRows.root}. */
    positions(): Readonly<Float32Array>;
    /** A row's built node. */
    nodeAt(row: number): FrozenNode | undefined;
    /** The id of the node on a row, building its `Node` as the node ID target's hover of the row does. */
    idAt(row: number): NodeIdType | undefined;
    /** The nodes whose mesh a consumer read, which can move with no note of ours ({@link notePickRow}). */
    held(): Iterable<FrozenNode>;
}

/** A built node as the table of a frozen graph's nodes reads it. */
export type FrozenNode = ScannedRow & { readonly drawnBoundingRadius: number; readonly id: NodeIdType };

/** The table of a frozen graph's nodes: each row's place in graph-root's space and its radius, 0 when not drawn. */
class FrozenRowTable implements ScannedTable {
    readonly rowBounds: Float32Array;
    readonly rows: number;
    readonly byRow: (FrozenNode | undefined)[] = [];

    constructor(nodes: Iterable<FrozenNode>) {
        const listed: FrozenNode[] = [];
        let rows = 0;
        for (const node of nodes) {
            if (node.index !== INVALID_INDEX) {
                listed.push(node);
                rows = Math.max(rows, node.index + 1);
            }
        }

        this.rows = rows;
        this.rowBounds = new Float32Array(rows * 4);
        for (const node of listed) {
            this.write(node);
            this.byRow[node.index] = node;
        }
    }

    /**
     * Write a node's row: its place and, as the row table's bound, its drawn radius, or 0 for a node Babylon's pick
     * would not find.
     * @param node - The node.
     */
    private write(node: FrozenNode): void {
        const at = node.index * 4;
        const { x, y, z } = node.drawnAnchor.position;
        const mesh = node.drawnPickMesh;
        this.rowBounds[at] = x;
        this.rowBounds[at + 1] = y;
        this.rowBounds[at + 2] = z;
        this.rowBounds[at + 3] = mesh !== null && drawnPickable(mesh) ? node.drawnBoundingRadius : 0;
    }

    /**
     * Rewrite only the rows of the nodes noted since the table was last brought up to date, and of the nodes whose
     * mesh a consumer holds: a drag moves one node, and a table made again read every node (issue #11358).
     * @param scene - The scene of the table's graph.
     * @param since - The {@link pickRowNotes} count it was last brought up to date at.
     * @param writes - The {@link sceneWrites} count then.
     * @param held - The nodes whose mesh a consumer read.
     * @returns False when only a table made again holds: a mesh was shown, hidden, reparented or disposed, more was
     *     noted than the log keeps, or a node of this graph sits on a row the table does not hold it on.
     */
    refresh(scene: Scene, since: number, writes: number, held: Iterable<FrozenNode>): boolean {
        if (writes !== sceneWrites.count || pickRowNotes.count - since > PICK_ROW_NOTES) {
            return false;
        }

        for (let note = since; note < pickRowNotes.count; note++) {
            const node = pickRowNotes.nodes[note % PICK_ROW_NOTES];
            if (node === undefined) {
                continue;
            }

            if (this.byRow[node.index] === node) {
                this.write(node);
            } else if (node.drawnAnchor.getScene() === scene) {
                return false;
            }
        }

        for (const node of held) {
            if (this.byRow[node.index] !== node) {
                return false;
            }

            this.write(node);
        }

        return true;
    }

    centerOf(row: number): Vector3 {
        const at = row * 4;
        return new Vector3(this.rowBounds[at] ?? 0, this.rowBounds[at + 1] ?? 0, this.rowBounds[at + 2] ?? 0);
    }
}

/**
 * Each objects-path scene's nodes, and the scan of them made for the frozen list now drawn, with the table it reads
 * and the root and the {@link pickRowNotes} and {@link sceneWrites} counts that table was brought up to date at.
 */
const frozenRows = new WeakMap<
    Scene,
    {
        readonly rows: FrozenRows;
        scan: RowScan | null;
        epoch: number | null;
        table: FrozenRowTable | null;
        root: TransformNode | null;
        notes: number;
        writes: number;
    }
>();

/**
 * Let the picks of a scene with no row table answer its nodes from a table of them while its list of what is drawn
 * is frozen: nothing moves then, so the table made at the first pick stands until the list thaws, and a pick tests
 * the nodes a ray reaches instead of evaluating every node's mesh (issue #10128).
 * @param scene - The scene.
 * @param rows - Its nodes and its freeze, or null to stop.
 */
export function useFrozenRows(scene: Scene, rows: FrozenRows | null): void {
    if (rows === null) {
        frozenRows.delete(scene);
    } else {
        frozenRows.set(scene, { rows, scan: null, epoch: null, table: null, root: null, notes: 0, writes: 0 });
        scene.onDisposeObservable.addOnce(() => {
            forgetPickRows(scene);
        });
    }
}

/**
 * The scan of a frozen scene's nodes, made once per freeze. Its table is kept from the last freeze with only the rows
 * of the nodes noted since rewritten ({@link FrozenRowTable.refresh}), and made again only when that cannot hold it.
 * @param scene - The scene.
 * @returns The scan, or undefined while the scene is not frozen or keeps no such table.
 */
function frozenRowScanOf(scene: Scene): RowScan | undefined {
    const held = frozenRows.get(scene);
    const epoch = held?.rows.epoch() ?? null;
    if (held === undefined || epoch === null) {
        return undefined;
    }

    if (held.scan === null || held.epoch !== epoch) {
        const root = held.rows.root();
        let { table } = held;
        if (table === null || held.root !== root || !table.refresh(scene, held.notes, held.writes, held.rows.held())) {
            table = new FrozenRowTable(held.rows.nodes());
        }

        const rows = table;
        held.table = table;
        held.root = root;
        held.notes = pickRowNotes.count;
        held.writes = sceneWrites.count;
        held.scan = new RowScan(scene, rows, (row) => rows.byRow[row], root);
        held.epoch = epoch;
    }

    return held.scan;
}

/**
 * A pointer pick's test with the nodes answered by the frozen scan: a node's mesh passes only when it is the node the
 * scan finds nearest at the pointer, so Babylon evaluates no other node's mesh; every other mesh takes `test`.
 * @param scene - The scene.
 * @param x - The pointer's x.
 * @param y - The pointer's y.
 * @param test - The pick's test of every mesh.
 * @param base - The pick's own predicate, which the nearest node must pass too.
 * @returns The test.
 */
function withFrozenRows(scene: Scene, x: number, y: number, test: PickPredicate, base: PickPredicate): PickPredicate {
    const camera = scene.cameraToUseForPointers;
    const scan =
        rowScans.has(scene) || (camera !== null && camera !== scene.activeCamera) ? undefined : frozenRowScanOf(scene);
    if (scan === undefined) {
        return test;
    }

    const hit = scan.shapeRayHit(x, y);
    const nearest = hit === null ? null : (scan.nodeAt(hit.row)?.drawnPickMesh ?? null);
    return (mesh, thinInstanceIndex = -1) =>
        thinInstanceIndex < 0 && scan.covers(mesh)
            ? mesh === nearest && base(mesh, thinInstanceIndex)
            : test(mesh, thinInstanceIndex);
}

/**
 * A scene's `pick` as Babylon defines it, under the wrapper {@link pickRowsInBabylon} puts on the scene: the element's
 * own picks ask the scan for rows themselves.
 * @param scene - The scene.
 * @returns The pick, bound to the scene.
 */
function babylonPick(scene: Scene): Scene["pick"] {
    return (Object.getPrototypeOf(scene) as Scene).pick.bind(scene);
}

/**
 * A scene's `pickWithRay` as Babylon defines it; see {@link babylonPick}.
 * @param scene - The scene.
 * @returns The pick, bound to the scene.
 */
function babylonPickWithRay(scene: Scene): Scene["pickWithRay"] {
    return (Object.getPrototypeOf(scene) as Scene).pickWithRay.bind(scene);
}

/** The scenes whose Babylon picks {@link pickRowsInBabylon} wrapped. */
const pickingRows = new WeakSet<Scene>();

/**
 * Put an instance of a meshless row's source on the row's anchor, named and labeled as the row's mesh was, so a
 * Babylon pick that sees only meshes can land on the row: the one it had, when it still draws that source.
 * @param standIn - The stand-in put there before, if any.
 * @param source - The row's source mesh.
 * @param anchor - The row's anchor.
 * @returns The stand-in, enabled.
 */
export function rowStandIn(
    standIn: InstancedMesh | null | undefined,
    source: Mesh,
    anchor: TransformNode,
): InstancedMesh {
    if (standIn?.sourceMesh !== source || standIn.isDisposed()) {
        standIn?.dispose();
        standIn = source.createInstance(anchor.name);
        // An instance starts at its source's place; the anchor is the whole placement.
        standIn.position.setAll(0);
        standIn.rotationQuaternion = null;
        standIn.rotation.setAll(0);
        standIn.scaling.setAll(1);
        // Babylon's pointer predicates admit a mesh with no actions only with this set; a node's mesh has actions.
        standIn.enablePointerMoveEvents = true;
    }

    standIn.name = anchor.name;
    standIn.metadata = anchor.metadata as unknown;
    standIn.parent = anchor;
    standIn.setEnabled(true);
    return standIn;
}

/**
 * Let Babylon's own `scene.pick` and `scene.pickWithRay` find the rows a batch draws, which have no mesh of their own.
 *
 * On the `"objects"` path every node is a mesh, so those picks name it: a consumer's own pick, the `pickInfo` Babylon
 * gives a pointer observer, and the action Babylon runs on the mesh it picked. On `"batched"` they saw through the
 * nodes to whatever was behind, and a click on a node ran the action of a consumer's mesh behind it. Each is wrapped on
 * the scene, while its graph draws batched: Babylon picks the meshes, the scan the rows, and when a row is nearer the
 * answer names a stand-in for it -- an instance of the row's source on the row's anchor, with the name and metadata the
 * node's own mesh would carry. The stand-in is enabled only while the pick's predicate is asked, so no frame draws it
 * and no other pick finds it.
 *
 * Babylon's own pick on a pointer move (made with `scene.pointerMovePredicate`) is left to the meshes: hover reads the
 * node ID target with no walk over the rows, and a scan on every move would undo that.
 *
 * ponytail: one stand-in per scene, so a `pickInfo` kept past a later pick that lands on another row names that row;
 * one stand-in per picked row is the upgrade if a consumer needs to hold several. A move's `pickInfo` and Babylon's
 * pointer-over mesh do not name a batched row; answering a move from the hover's one ID-target read is the upgrade.
 * @param scene - The scene.
 */
function pickRowsInBabylon(scene: Scene): void {
    if (pickingRows.has(scene)) {
        return;
    }

    pickingRows.add(scene);
    const pick = babylonPick(scene);
    const pickWithRay = babylonPickWithRay(scene);
    let standIn: InstancedMesh | null = null;
    const answer = (
        info: PickingInfo | null,
        ray: Ray | null,
        hit: RowHit | null,
        scan: RowScan,
        predicate: ((mesh: AbstractMesh, thinInstanceIndex: number) => boolean) | undefined,
    ): PickingInfo | null => {
        // A tie keeps Babylon's mesh: a row with a mesh of its own, or XR's own stand-in (`laserOnRows`).
        if (hit === null || (info?.hit === true && info.distance <= hit.distance)) {
            return info;
        }

        const node = scan.nodeAt(hit.row);
        const source = node?.drawnSourceMesh;
        if (node?.drawnPickMesh !== null || !(source instanceof Mesh)) {
            return info;
        }

        standIn = rowStandIn(standIn, source, node.drawnAnchor);
        const admitted = predicate
            ? predicate(standIn, -1)
            : standIn.isPickable && standIn.isVisible && standIn.isEnabled();
        standIn.setEnabled(false);
        if (!admitted) {
            return info;
        }

        const result = new PickingInfo();
        result.hit = true;
        result.distance = hit.distance;
        result.pickedPoint = hit.point;
        result.pickedMesh = standIn;
        result.ray = info?.ray ?? ray;
        return result;
    };
    const batched = (): RowScan | undefined => (nodeIdTargets.has(scene) ? rowScans.get(scene) : undefined);

    scene.pick = (...args) => {
        const info = pick(...args);
        const [x, y, predicate, , camera] = args;
        const scan = batched();
        // The scan's ray is the active camera's, as Babylon's is unless a pick names another camera.
        const moving = predicate !== undefined && predicate === scene.pointerMovePredicate;
        if (
            scan === undefined ||
            moving ||
            (camera !== undefined && camera !== null && camera !== scene.activeCamera)
        ) {
            return info;
        }

        return answer(info, null, scan.shapeRayHit(x, y), scan, predicate) ?? info;
    };
    scene.pickWithRay = (...args) => {
        const info = pickWithRay(...args);
        const [ray, predicate] = args;
        const scan = batched();
        return scan === undefined ? info : answer(info, ray, scan.rowRayHit(ray), scan, predicate);
    };
}

/** Each scene's node ID target, while its graph draws on the `"batched"` path. */
const nodeIdTargets = new WeakMap<Scene, NodeIdReader>();

/** What hover needs besides the target. */
export interface NodeIdReader {
    readonly target: NodeIdTarget;
    /** The id of a row's node. */
    nodeIdAt(row: number): NodeIdType | undefined;
    /** Whether some rows draw nothing of their own pickable mesh (a shader surface): the target cannot see them. */
    hiddenRows(): boolean;
}

/**
 * Let hover read a scene's node ID target, or stop.
 * @param scene - The scene.
 * @param reader - The target and its graph, or null to stop.
 */
export function useNodeIdTarget(scene: Scene, reader: NodeIdReader | null): void {
    if (reader === null) {
        nodeIdTargets.delete(scene);
    } else {
        nodeIdTargets.set(scene, reader);
        pickRowsInBabylon(scene);
    }
}

/** A hover's answer: the node under the pointer, and where the node ID target drew it. */
export interface HoverPick {
    readonly id: NodeIdType | undefined;
    /** Where the target drew the node in the frame it was read from; absent when it does not say. */
    readonly drawn?: IdDrawn;
}

/**
 * The node a hover at a canvas point is over. On the `"batched"` path it is read from the node ID
 * target with no walk over nodes, at once on WebGL and once read back on WebGPU, where the answer
 * also says where the node was drawn in the frame it was read from; a pixel of a mesh that is not a batched row
 * (or of nothing, while some row is drawn only by a shader surface), a layout transition, a target not ready yet, or no target, asks {@link pickNodeId} at once.
 *
 * A pixel where two rows of the same depth overlap names the one drawn last, as a press does: the scan gives such a
 * tie to the row drawn later (design/rendering/row-renderer.md 4.4, issue #11209).
 * @param scene - The scene.
 * @param x - X in CSS pixels.
 * @param y - Y in CSS pixels.
 * @returns The node and where it was drawn, now or once read.
 */
export function hoverNodeId(scene: Scene, x: number, y: number): HoverPick | Promise<HoverPick> {
    const ids = nodeIdTargets.get(scene);
    const read = ids === undefined || transitionUnderWay(scene) ? null : ids.target.pick(x, y);
    if (ids === undefined || read === null) {
        // A hover at the pointer also answers Babylon's pick of the same move, which then walks no mesh (issue #11212).
        const atPointer = x === scene.pointerX && y === scene.pointerY;
        return { id: atPointer ? pickAnswering(scene, moveAnswers) : pickNodeId(scene, x, y) };
    }

    const answer = ({ texel, drawn }: IdPick): HoverPick => {
        if (texel === ID_OBJECT || (texel === ID_NONE && ids.hiddenRows())) {
            return { id: pickNodeId(scene, x, y) };
        }

        // The target draws a row smaller than a pixel larger than it is, and answers for a whole pixel, so a
        // pointer up to about a pixel off a row's shape can read it there. A read answered from the frame on
        // screen (WebGL: no `drawn`) is checked against the row's own shape, and a miss asks the pick a click
        // asks, so hover never names a node where a click and elementAt find none (#9915). Only that row is
        // tested; the walk happens only on a miss, along a node's rim.
        if (texel >= 0 && drawn === undefined && rowScans.get(scene)?.hitsRowAt(texel, x, y) === false) {
            return { id: pickNodeId(scene, x, y) };
        }

        // Nothing drawn under the point: a node drawn smaller than the pick radius may still be near it.
        const id = texel === ID_NONE ? smallNodeIdNear(scene, x, y) : ids.nodeIdAt(texel);
        if (id === undefined || drawn === undefined) {
            return { id };
        }

        const onDrawn = drawnAtPointer(drawn, x, y, scene.getEngine().getHardwareScalingLevel());
        return onDrawn === undefined ? { id: pickNodeId(scene, x, y) } : { id, drawn: onDrawn };
    };
    return read instanceof Promise ? read.then(answer) : answer(read);
}

/**
 * Where a read from the node ID target found its row, as a disc the pointer lies in, or undefined when the pointer is
 * off the row as drawn.
 *
 * The target answers for a whole pixel: the row is drawn there because the pixel's center lies on its disc, and the
 * pointer can be up to half a pixel's diagonal from that center. So a pointer just past a row's rim read the row, and
 * the hover reported a disc the pointer was outside (#11392). A row drawn smaller than {@link MIN_RADIUS_PX} is drawn
 * that large in the target, so a pointer within that grown disc is on it and reports that radius, as a read in the
 * grown disc does; farther, the pointer is off the row and the read is a miss.
 * @param drawn - Where the read says the row was drawn, in CSS pixels.
 * @param x - The pointer's x, in CSS pixels.
 * @param y - The pointer's y, in CSS pixels.
 * @param scaling - CSS pixels per device pixel.
 * @returns The disc, or undefined.
 */
function drawnAtPointer(drawn: IdDrawn, x: number, y: number, scaling: number): IdDrawn | undefined {
    const off = Math.hypot(x - drawn.x, y - drawn.y);
    if (off <= drawn.radius) {
        return drawn;
    }

    const grown = MIN_RADIUS_PX * scaling;
    return drawn.radius < grown && off <= grown ? { ...drawn, radius: grown } : undefined;
}

/**
 * What a world ray lands on: the XR pointer's pick. Unlike a click it has no on-top rule and
 * reads no layout transition, as the XR drag never did.
 * @param scene - The scene.
 * @param ray - The ray.
 * @returns The mesh and point, with a null mesh when it lands on nothing.
 */
export function pickRayAsDrawn(scene: Scene, ray: Ray): DrawnHit {
    const scan = rowScans.get(scene);
    if (scan !== undefined) {
        return scan.pickRay(ray);
    }

    const info = babylonPickWithRay(scene)(ray, alongRay(scene, ray, rayPickable));
    return { mesh: info?.pickedMesh ?? null, point: info?.pickedPoint ?? null };
}

/**
 * The close-button label under a point, whatever is in front of it.
 * @param scene - The scene.
 * @param x - X in CSS pixels.
 * @param y - Y in CSS pixels.
 * @returns The label's mesh, or null.
 */
export function pickCloseLabel(scene: Scene, x: number, y: number): AbstractMesh | null {
    const ray = scene.createPickingRay(x, y, null, null);
    return babylonPick(scene)(x, y, alongRay(scene, ray, isCloseLabel)).pickedMesh;
}

/**
 * The world point under a canvas point.
 * @param scene - The scene.
 * @param x - X in CSS pixels.
 * @param y - Y in CSS pixels.
 * @returns The point, or null when nothing is there.
 */
export function pickWorldPoint(scene: Scene, x: number, y: number): { x: number; y: number; z: number } | null {
    // A row drawn by a batch has no pickable mesh of its own, so the row scan answers it (issue #9861).
    const scan = rowScans.get(scene);
    // A node drawn smaller than the pointer can land on is hit as a disc (NODE_PICK_MIN_RADIUS_PX): where a click
    // there finds it, its center is the point, so screenToWorld agrees with elementAt and the click (issue #11271).
    const point =
        (scan === undefined ? scene.pick(x, y).pickedPoint : scan.pointAt(x, y)) ??
        smallNodeAnchorNear(scene, x, y)?.getAbsolutePosition() ??
        null;
    return point === null ? null : { x: point.x, y: point.y, z: point.z };
}

/**
 * Whether a box is farther from a point on screen than a distance: its eight corners put on screen as an edge pick puts
 * a point there, and the point outside the box around them by more than the distance and half a pixel (so a point
 * put on screen a last bit apart never drops a line). False when a corner is behind the camera, which has no place on
 * screen: then the line is measured point by point.
 * @param box - The box: least x, y, z, then most, at `at`.
 * @param at - Where in `box`.
 * @param screen - How a point goes to the screen: the view (for the depth), the view projection, the camera's near
 *   plane and half the canvas in CSS pixels.
 * @param screen.view - The view matrix's values.
 * @param screen.clip - The view projection's values.
 * @param screen.minZ - The near plane.
 * @param screen.halfWidth - Half the canvas's width.
 * @param screen.halfHeight - Half its height.
 * @param px - The point's x, in CSS pixels.
 * @param py - Its y.
 * @param distance - The distance, in CSS pixels.
 * @returns True when the box is that far.
 */
function boxFarFrom(
    box: Float32Array | Float64Array,
    at: number,
    screen: { view: Matrix["m"]; clip: Matrix["m"]; minZ: number; halfWidth: number; halfHeight: number },
    px: number,
    py: number,
    distance: number,
): boolean {
    const { view, clip, minZ, halfWidth, halfHeight } = screen;
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    for (let corner = 0; corner < 8; corner++) {
        const x = box[at + (corner & 1 ? 3 : 0)];
        const y = box[at + (corner & 2 ? 4 : 1)];
        const z = box[at + (corner & 4 ? 5 : 2)];
        if (x * view[2] + y * view[6] + z * view[10] + view[14] < minZ) {
            return false;
        }

        const w = x * clip[3] + y * clip[7] + z * clip[11] + clip[15];
        const screenX = ((x * clip[0] + y * clip[4] + z * clip[8] + clip[12]) / w + 1) * halfWidth;
        const screenY = (1 - (x * clip[1] + y * clip[5] + z * clip[9] + clip[13]) / w) * halfHeight;
        left = Math.min(left, screenX);
        top = Math.min(top, screenY);
        right = Math.max(right, screenX);
        bottom = Math.max(bottom, screenY);
    }

    const reach = distance + 0.5;
    return px < left - reach || px > right + reach || py < top - reach || py > bottom + reach;
}

/** Each scene's {@link CurveBoxes}: a box read in one generation is good while the scene's key stays the same. */
const curveBoxStates = new WeakMap<Scene, { key: Float64Array; generation: number }>();

/** Each curved edge's box in the world (least x, y, z, then most), and the generation it was read in, last. */
const curveBoxes = new WeakMap<Edge, Float64Array | number>();

/** Generations handed out so far, across scenes, so a box from another scene's generation is never taken. */
let curveBoxGenerations = 0;

/** The boxes around curved edges a pick reads ({@link curveBoxesOf}). */
interface CurveBoxes {
    /**
     * An edge's curve's box in the world, read from its points once a generation; null for a straight line.
     * @param edge - The edge.
     */
    of(edge: Edge): Float64Array | null;
}

/** Scratch for {@link curveBoxesOf}'s points. */
const curveScratch: number[] = [];

/**
 * The boxes around each curved edge's points in the world, as {@link drawnCurveInWorld} gives them, kept from pick to
 * pick until what places a curve changed: any node's mesh moved ({@link nodeMeshMoves}), an edge was placed again
 * ({@link edgePlacements}), shown, hidden, restyled or bent ({@link edgeDrawChanges}), or graph-root moved. Unlike
 * the objects path's {@link EdgeScreenIndex}, a camera move keeps them.
 * @param scene - The scene.
 * @returns The boxes.
 */
function curveBoxesOf(scene: Scene): CurveBoxes {
    const root = scene.getTransformNodeByName("graph-root");
    const key = new Float64Array(19);
    key.set(root === null ? Matrix.IdentityReadOnly.m : root.computeWorldMatrix().m, 0);
    key[16] = nodeMeshMoves.count;
    key[17] = edgeDrawChanges.count;
    key[18] = edgePlacements.count;
    let state = curveBoxStates.get(scene);
    if (!state?.key.every((value, i) => value === key[i])) {
        state = { key, generation: ++curveBoxGenerations };
        curveBoxStates.set(scene, state);
    }

    const { generation } = state;
    return {
        of: (edge) => {
            // a straight line holds only the generation it was seen straight in, with no box made for it
            const held = curveBoxes.get(edge);
            if (held === generation) {
                return null;
            }

            if (typeof held !== "number" && held?.[6] === generation) {
                return held;
            }

            curveScratch.length = 0;
            if (appendDrawnCurveInWorld(edge, curveScratch) === 0) {
                curveBoxes.set(edge, generation);
                return null;
            }

            const box = typeof held === "number" || held === undefined ? new Float64Array(7) : held;
            box[6] = generation;
            box.fill(Infinity, 0, 3);
            box.fill(-Infinity, 3, 6);
            for (let at = 0; at < curveScratch.length; at += 3) {
                for (let axis = 0; axis < 3; axis++) {
                    box[axis] = Math.min(box[axis], curveScratch[at + axis]);
                    box[3 + axis] = Math.max(box[3 + axis], curveScratch[at + axis]);
                }
            }

            curveBoxes.set(edge, box);
            return box;
        },
    };
}

/**
 * The world points an edge's line is drawn through: its curve's points, or its two ends.
 * @param edge - The edge.
 * @returns The points, in order along the line.
 */
function edgeWorldPoints(edge: Edge): Vector3[] {
    return drawnCurveInWorld(edge) ?? [edge.srcNode.drawnWorldPosition, edge.dstNode.drawnWorldPosition];
}

/**
 * The distance from a point to a segment, in the segment's pixels.
 * @param x - The point's x.
 * @param y - The point's y.
 * @param a - One end.
 * @param a.x - Its x.
 * @param a.y - Its y.
 * @param b - The other end.
 * @param b.x - Its x.
 * @param b.y - Its y.
 * @returns The distance.
 */
function distanceToSegment(x: number, y: number, a: { x: number; y: number }, b: { x: number; y: number }): number {
    return segmentDistance(x, y, a.x, a.y, b.x, b.y);
}

/**
 * {@link distanceToSegment} with the segment's ends as numbers, for a walk that makes no object per point.
 * @param x - The point's x.
 * @param y - The point's y.
 * @param ax - One end's x.
 * @param ay - One end's y.
 * @param bx - The other end's x.
 * @param by - The other end's y.
 * @returns The distance.
 */
function segmentDistance(x: number, y: number, ax: number, ay: number, bx: number, by: number): number {
    const dx = bx - ax;
    const dy = by - ay;
    const length2 = dx * dx + dy * dy;
    const t = length2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / length2));
    return Math.hypot(x - (ax + t * dx), y - (ay + t * dy));
}

/**
 * A scene's projection to screen as it stands now: a world point's place in CSS pixels from the
 * canvas's top-left corner. `Graph.worldToScreen` is this; a walk takes it once so each point costs
 * no matrix product.
 * @param scene - The scene.
 * @param camera - The camera it is seen through (the scene's active camera). Its matrices are
 *   read, not the scene's, which are unset until the scene's first frame.
 * @returns The projection.
 */
export function screenProjector(
    scene: Scene,
    camera: Camera,
): (point: { x: number; y: number; z: number }) => { x: number; y: number } {
    edgePickWork.projections++;
    const engine = scene.getEngine();
    const viewProjection = camera.getViewMatrix().multiply(camera.getProjectionMatrix());
    // The canvas may be drawn at a higher pixel ratio (`pixelRatio`), which the hardware scaling level undoes.
    const css = engine.getHardwareScalingLevel();
    const width = engine.getRenderWidth();
    const height = engine.getRenderHeight();
    const clip = new Vector3();
    return (point) => {
        Vector3.TransformCoordinatesFromFloatsToRef(point.x, point.y, point.z, viewProjection, clip);
        return { x: (clip.x + 1) * 0.5 * width * css, y: (1 - clip.y) * 0.5 * height * css };
    };
}

/**
 * The drawn edge nearest a point, within {@link EDGE_PICK_TOLERANCE_PX} of its line.
 *
 * MEASURED ON SCREEN, not ray cast: every line is a thin instance of a shared, unpickable
 * batch, and a line a pixel or two wide is too thin to hit with a pointer anyway.
 * @param scene - The scene.
 * @param edges - The graph's edges.
 * @param x - X in CSS pixels from the canvas's left edge.
 * @param y - Y in CSS pixels from the canvas's top edge.
 * @param toScreen - A world point's place on screen, in CSS pixels (`Graph.worldToScreen`).
 * @param rowEnds - A straight edge's two ends read from the rows, or null to measure it with
 *   `toScreen` point by point; such ends go through one {@link screenProjector}.
 * @param rowLines - The edges drawn with no `Edge`, measured after `edges` ({@link RowScan.nearestRowLine}).
 * @param rowLines.scan - The scan that places their ends.
 * @param rowLines.lines - The lines.
 * @param rowLines.only - Measure only these edge rows.
 * @returns The edge's id, or `undefined` when no drawn edge is that close.
 */
export function pickEdgeAt(
    scene: Scene,
    edges: Iterable<Edge>,
    x: number,
    y: number,
    toScreen: (point: Vector3) => { x: number; y: number },
    rowEnds?: (edge: Edge) => readonly [Vector3, Vector3] | null,
    rowLines?: { scan: RowScan; lines: RowLinePicks; only?: readonly number[] },
): EdgeId | undefined {
    const camera = scene.activeCamera;
    // Nothing is drawn before the first frame, and the scene's view matrix is unset until
    // then: a press that arrives first picks nothing.
    if (!camera || scene.getFrameId() === 0) {
        return undefined;
    }

    // Everything here is in CSS pixels: the point, the tolerance, `toScreen` (`Graph.worldToScreen`),
    // `screenProjector` and the row lines. Dividing by the hardware scaling level here lost every edge
    // at a pixel ratio other than 1 (issue #9917).
    const px = x;
    const py = y;
    let best = EDGE_PICK_TOLERANCE_PX;
    let found: EdgeId | undefined;
    const view = scene.getViewMatrix().m;
    const inFront = (p: Vector3): boolean => p.x * view[2] + p.y * view[6] + p.z * view[10] + view[14] >= camera.minZ;
    const segment = (
        id: EdgeId,
        a: Vector3,
        b: Vector3,
        screen: (point: Vector3) => { x: number; y: number },
    ): void => {
        if (!inFront(a) || !inFront(b)) {
            return;
        }

        const distance = distanceToSegment(px, py, screen(a), screen(b));
        if (distance <= best) {
            best = distance;
            found = id;
        }
    };
    const project = rowEnds === undefined ? toScreen : screenProjector(scene, camera);
    const boxes = curveBoxesOf(scene);
    const clip = camera.getViewMatrix().multiply(camera.getProjectionMatrix()).m;
    const engine = scene.getEngine();
    const halfWidth = 0.5 * engine.getRenderWidth() * engine.getHardwareScalingLevel();
    const halfHeight = 0.5 * engine.getRenderHeight() * engine.getHardwareScalingLevel();
    // Whether a curve's box on screen is farther from the point than the nearest edge so far: then none of its points
    // is put on screen. Every curve the edge ID target cannot draw used to be measured point by point on every pick,
    // 200,000 curves of 64 points each 2-3 s an input at 100,000 nodes (issue #11870).
    const far = (box: Float64Array): boolean =>
        boxFarFrom(box, 0, { view, clip, minZ: camera.minZ, halfWidth, halfHeight }, px, py, best);

    // ponytail: a linear walk over every edge per pick; a spatial index if picking huge graphs on hover.
    for (const edge of edges) {
        if (edge.isDisposed() || !edge.isRenderVisible()) {
            continue;
        }

        // The held box says whether the edge is curved: asking the edge (`drawnCurve`) builds every point of its curve,
        // 200,000 curves of 65 points each about 400 ms a pick at 100,000 nodes (issue #11870).
        const box = boxes.of(edge);
        const ends = box === null ? (rowEnds?.(edge) ?? null) : null;
        if (ends !== null) {
            edgePickWork.fromRows++;
            segment(edge.id, ends[0], ends[1], project);
            continue;
        }

        if (box !== null && far(box)) {
            continue;
        }

        edgePickWork.measured++;
        const points = edgeWorldPoints(edge);
        for (let i = 1; i < points.length; i++) {
            segment(edge.id, points[i - 1], points[i], toScreen);
        }
    }

    const line = rowLines?.scan.nearestRowLine(px, py, best, rowLines.lines, rowLines.only) ?? null;
    const lineId = line === null ? undefined : rowLines?.lines.idOf(line.row);
    return lineId ?? found;
}

/**
 * {@link pickEdgeAt}, with every straight edge between two batched rows measured from the row
 * table in one typed walk on the `"batched"` path: no `worldToScreen` and no new vector per edge.
 * The ends it reads are the ones `Node.drawnWorldPosition` answers, so the answer is the same.
 * There the edges drawn with no `Edge` are measured too, from the rows. Off the `"batched"` path
 * it is {@link pickEdgeAt}.
 * @param scene - The scene.
 * @param edges - The `Edge`s to measure.
 * @param x - X in CSS pixels.
 * @param y - Y in CSS pixels.
 * @param toScreen - A world point's place on screen, for the edges the rows cannot place.
 * @param lines - The edges drawn with no `Edge`, or null when there are none.
 * @param only - Measure only these of `lines`' edge rows; all of them when absent.
 * @returns The edge's id, or `undefined`.
 */
export function pickEdgeId(
    scene: Scene,
    edges: Iterable<Edge>,
    x: number,
    y: number,
    toScreen: (point: Vector3) => { x: number; y: number },
    lines: RowLinePicks | null = null,
    only?: readonly number[],
): EdgeId | undefined {
    const scan = rowScanOf(scene);
    if (!edgeIdTargets.has(scene) || scan === undefined) {
        return pickEdgeAt(scene, edges, x, y, toScreen);
    }

    const root = scan.rootMatrix();
    const ends: [Vector3, Vector3] = [new Vector3(), new Vector3()];
    return pickEdgeAt(
        scene,
        edges,
        x,
        y,
        toScreen,
        (edge) => {
            // Rows, not Nodes: measuring every edge must build no Node for an end drawn without one (issue #9166).
            const src = edge.batchEndRow("source");
            const dst = src === INVALID_INDEX ? INVALID_INDEX : edge.batchEndRow("target");
            // pickEdgeAt asks only for an edge its held boxes say is straight
            if (dst === INVALID_INDEX) {
                return null;
            }

            scan.worldCenterToRef(src, root, ends[0]);
            scan.worldCenterToRef(dst, root, ends[1]);
            return ends;
        },
        lines === null ? undefined : { scan, lines, only },
    );
}

/** Each scene's edge ID target, while its graph draws on the `"batched"` path. */
const edgeIdTargets = new WeakMap<Scene, EdgeIdTarget>();

/**
 * Let an edge hover read a scene's edge ID target, or stop.
 * @param scene - The scene.
 * @param target - The target, or null to stop.
 */
export function useEdgeIdTarget(scene: Scene, target: EdgeIdTarget | null): void {
    if (target === null) {
        edgeIdTargets.delete(scene);
    } else {
        edgeIdTargets.set(scene, target);
    }
}

/**
 * The drawn edge a hover at a canvas point is over: {@link pickEdgeAt}'s answer. On the `"batched"`
 * path only the edges the edge ID target draws near the point, and those it cannot draw, are
 * measured, at once on WebGL and once read back on WebGPU; a layout transition, a target not ready
 * yet, or no target, measures every edge at once.
 *
 * Where two lines cover the same pixels the target names the one drawn last, so hover may miss
 * an edge a press would find under it (design/rendering/row-renderer.md 4.4).
 * @param scene - The scene.
 * @param edges - The graph's edges, for the full walk.
 * @param x - X in CSS pixels.
 * @param y - Y in CSS pixels.
 * @param toScreen - A world point's place on screen, in CSS pixels (`Graph.worldToScreen`).
 * @param lines - The edges drawn with no `Edge`, or null when there are none.
 * @returns The edge's id or `undefined`, now or once read.
 */
export function hoverEdgeAt(
    scene: Scene,
    edges: () => Iterable<Edge>,
    x: number,
    y: number,
    toScreen: (point: Vector3) => { x: number; y: number },
    lines: RowLinePicks | null = null,
): EdgeId | undefined | Promise<EdgeId | undefined> {
    const near = edgesNear(scene, x, y);
    if (near === null) {
        return pickEdgeId(scene, wholeWalk(scene, edges, x, y), x, y, toScreen, lines);
    }

    const measure = (candidates: EdgeCandidates): EdgeId | undefined =>
        pickEdgeId(scene, candidates.edges, x, y, toScreen, lines, candidates.rows);
    return near instanceof Promise ? near.then(measure) : measure(near);
}

/**
 * The edges a walk over every edge must measure at a canvas point. On the `"batched"` path they all are (the rows
 * place their ends). On the objects path only those {@link EdgeScreenIndex} finds near the point, in the same order,
 * so the exact test names the same edge.
 * @param scene - The scene.
 * @param edges - The graph's edges.
 * @param x - X in CSS pixels.
 * @param y - Y in CSS pixels.
 * @returns The edges to measure.
 */
function wholeWalk(scene: Scene, edges: () => Iterable<Edge>, x: number, y: number): Iterable<Edge> {
    return edgeIdTargets.has(scene) ? edges() : edgesOnScreenNear(scene, edges, x, y);
}

/**
 * Every straight edge's two ends on screen, as the exact test puts them there, read once for a still picture: a
 * pointer move then puts on screen only the edges near it, not every edge's two ends (issue #10301). It holds what
 * it was built from, and is rebuilt when any of it changed: the camera, the canvas, graph-root, any node's place
 * ({@link nodeMeshMoves}) or any edge added, removed, shown, hidden or changed between straight and bent
 * ({@link edgeDrawChanges}, which the edge ID target keeps its list by too). Each curve's box on screen is cached
 * here too, and the same key keeps it fresh when a curve changes shape without turning straight or bent: a node
 * size change bumps {@link nodeMeshMoves}, a curvature change or restyle goes through paintMarked, which bumps
 * {@link edgeDrawChanges}, and a curve placed again with its nodes still (its support point settling) bumps
 * {@link edgePlacements}.
 * ponytail: a typed walk over every edge per move, with no object or projection per edge; a grid of cells if
 * millions of edges on the objects path need it.
 */
interface EdgeScreenIndex {
    /** What it was built from: the view projection, graph-root's world matrix, the canvas and both counts. */
    key: Float64Array;
    /** The edges, in the order the walk took them. */
    edges: Edge[];
    /**
     * Each straight edge's two ends on screen (x0, y0, x1, y1); each curve's box on screen (left, top, right,
     * bottom), which holds every point of it; NaN for an edge measured whole each pick (one not put on screen).
     */
    ends: Float64Array;
    /** 1 for each edge whose {@link ends} are a curve's box. */
    curves: Uint8Array;
    /**
     * The frame it holds for only, or null for every frame. A node put somewhere after a frame placed its mesh keeps
     * that frame's world place until the next frame (Babylon keeps a world matrix for the frame it was worked out
     * in), so ends read then are good until that frame only.
     */
    renderId: number | null;
}

/** Each objects-path scene's {@link EdgeScreenIndex}. */
const edgeScreenIndexes = new WeakMap<Scene, EdgeScreenIndex>();

/** {@link nodeMeshMoves} as each scene's last frame ended. */
const movesAtFrameEnd = new WeakMap<Scene, number>();

/** Floats in an {@link EdgeScreenIndex} key: two matrices, the canvas's width, height and scaling, and three counts. */
const SCREEN_KEY_FLOATS = 38;

/**
 * What the edges on screen are drawn from now, as an {@link EdgeScreenIndex} key.
 * @param scene - The scene.
 * @param viewProjection - The camera's view projection.
 * @returns The key.
 */
function screenKey(scene: Scene, viewProjection: Matrix): Float64Array {
    const key = new Float64Array(SCREEN_KEY_FLOATS);
    key.set(viewProjection.m, 0);
    const root = scene.getTransformNodeByName("graph-root");
    key.set(root === null ? Matrix.IdentityReadOnly.m : root.computeWorldMatrix().m, 16);
    const engine = scene.getEngine();
    key[32] = engine.getRenderWidth();
    key[33] = engine.getRenderHeight();
    key[34] = engine.getHardwareScalingLevel();
    key[35] = nodeMeshMoves.count;
    key[36] = edgeDrawChanges.count;
    key[37] = edgePlacements.count;
    return key;
}

/**
 * The edges within the pick tolerance of a point by the scene's {@link EdgeScreenIndex}, built first if what it was
 * built from changed, plus every edge it measures whole. The exact test then measures these and no others: the
 * same edges in the same order as a walk over all of them would find there, so it names the same one.
 * @param scene - The scene.
 * @param edges - The graph's edges.
 * @param x - X in CSS pixels.
 * @param y - Y in CSS pixels.
 * @returns The edges to measure.
 */
function edgesOnScreenNear(scene: Scene, edges: () => Iterable<Edge>, x: number, y: number): Iterable<Edge> {
    const camera = scene.activeCamera;
    if (!camera || scene.getFrameId() === 0) {
        return edges();
    }

    const key = screenKey(scene, camera.getViewMatrix().multiply(camera.getProjectionMatrix()));
    const index = edgeScreenIndexes.get(scene);
    const held =
        index !== undefined &&
        (index.renderId === null || index.renderId === scene.getRenderId()) &&
        index.key.every((value, i) => value === key[i]);
    const near = held ? nearInIndex(index, edges(), x, y) : null;
    if (near !== null) {
        return near;
    }

    const built = buildEdgeScreenIndex(scene, camera, [...edges()], key);
    edgeScreenIndexes.set(scene, built);
    return nearInIndex(built, built.edges, x, y) ?? built.edges;
}

/**
 * The edges of an {@link EdgeScreenIndex} within the pick tolerance of a point, and those it measures whole.
 * @param index - The index.
 * @param edges - The graph's edges now.
 * @param x - X in CSS pixels.
 * @param y - Y in CSS pixels.
 * @returns They, in the index's order; null when the graph's edges are not the index's.
 */
function nearInIndex(index: EdgeScreenIndex, edges: Iterable<Edge>, x: number, y: number): Edge[] | null {
    // A half-pixel wider than the exact test, so an end put on screen a last bit apart never drops an edge.
    const reach = EDGE_PICK_TOLERANCE_PX + 0.5;
    const { ends, curves } = index;
    const near: Edge[] = [];
    let i = 0;
    for (const edge of edges) {
        if (index.edges[i] !== edge) {
            return null;
        }

        const k = 4 * i;
        const whole = Number.isNaN(ends[k]);
        const close =
            curves[i++] === 1
                ? x >= ends[k] - reach &&
                  y >= ends[k + 1] - reach &&
                  x <= ends[k + 2] + reach &&
                  y <= ends[k + 3] + reach
                : distanceToSegment(x, y, { x: ends[k], y: ends[k + 1] }, { x: ends[k + 2], y: ends[k + 3] }) <= reach;
        if (whole || close) {
            near.push(edge);
        }
    }

    return i === index.edges.length ? near : null;
}

/**
 * Put every straight edge's two ends, and every curve's box, on screen once, for an {@link EdgeScreenIndex}. A curve's
 * box holds every point of it on screen, so a pick away from it measures none of its points (issue #10728).
 * @param scene - The scene.
 * @param camera - Its active camera.
 * @param edges - The graph's edges.
 * @param key - What the edges on screen are drawn from now ({@link screenKey}).
 * @returns The index.
 */
function buildEdgeScreenIndex(scene: Scene, camera: Camera, edges: Edge[], key: Float64Array): EdgeScreenIndex {
    if (!movesAtFrameEnd.has(scene)) {
        // Not known until a frame ends: the first index holds for this frame only.
        movesAtFrameEnd.set(scene, Number.NaN);
        scene.onAfterRenderObservable.add(() => {
            movesAtFrameEnd.set(scene, nodeMeshMoves.count);
        });
    }

    const renderId = movesAtFrameEnd.get(scene) === nodeMeshMoves.count ? null : scene.getRenderId();
    const project = screenProjector(scene, camera);
    const ends = new Float64Array(4 * edges.length);
    const curves = new Uint8Array(edges.length);
    for (let i = 0; i < edges.length; i++) {
        const edge = edges[i];
        const k = 4 * i;
        const curve = edge.isDisposed() ? null : drawnCurveInWorld(edge);
        if (curve !== null) {
            edgePickWork.indexed++;
            curves[i] = 1;
            screenBox(curve, project, ends, k);
            continue;
        }

        if (edge.isDisposed()) {
            ends.fill(Number.NaN, k, k + 4);
            continue;
        }

        edgePickWork.indexed++;
        const a = project(edge.srcNode.drawnWorldPosition);
        const b = project(edge.dstNode.drawnWorldPosition);
        ends[k] = a.x;
        ends[k + 1] = a.y;
        ends[k + 2] = b.x;
        ends[k + 3] = b.y;
    }

    return { key, edges, ends, curves, renderId };
}

/**
 * The box on screen that holds every point of a curve, written at `at` in `into` (left, top, right, bottom); NaN in
 * all four when a point has no place on screen (one in the camera's plane), so the curve is measured whole.
 * @param points - The curve's points, in world space.
 * @param project - The projection to screen.
 * @param into - The array to write it into.
 * @param at - Where in it.
 */
function screenBox(
    points: readonly Vector3[],
    project: (point: Vector3) => { x: number; y: number },
    into: Float64Array,
    at: number,
): void {
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    for (const point of points) {
        const { x, y } = project(point);
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
            into.fill(Number.NaN, at, at + 4);
            return;
        }

        left = Math.min(left, x);
        top = Math.min(top, y);
        right = Math.max(right, x);
        bottom = Math.max(bottom, y);
    }

    into[at] = left;
    into[at + 1] = top;
    into[at + 2] = right;
    into[at + 3] = bottom;
}

/**
 * The drawn edge `elementAt` at a canvas point finds: {@link pickEdgeAt}'s answer, now. On the `"batched"` path it
 * measures only the edges the edge ID target draws near the point, and those it cannot draw, as {@link hoverEdgeAt}
 * does, so it costs the same at a million edges as at a thousand. WebGL reads the target now. WebGPU reads it back
 * only asynchronously, so there it takes the edges near the point from the last read: the hover's window where the
 * pointer rests, or else the newest whole read of the target, drawn from what is drawn now, from the picture on
 * screen or from the one before it ({@link EdgeIdTarget.held}). A click does not use this, see {@link clickEdgeAt}.
 * ponytail: an answer no read can give is one typed walk over every row line, with no object per line: the first
 * `elementAt` on WebGPU (or the first after the target stopped whole reads, {@link EdgeIdTarget.held}), one right
 * after the lines or the canvas changed and before a frame drew them, one from an older picture whose edges near the
 * point are no longer under it, before the target is ready, or with no target. In a layout transition it walks too:
 * there every pick answers at the layout's end, which `pickAtLayout` reaches by moving every moving node there and
 * back, so the pick is a walk over the nodes whatever the edges cost. A CPU index of the lines if that matters.
 * @param args - {@link hoverEdgeAt}'s: the scene, the graph's edges, x and y, toScreen and the row lines.
 * @returns The edge's id, or `undefined`.
 */
export function pressEdgeAt(...args: Parameters<typeof hoverEdgeAt>): EdgeId | undefined {
    const [scene, edges, x, y, toScreen, lines = null] = args;
    const near = scene.getEngine().isWebGPU ? heldNear(scene, x, y, true) : edgesNear(scene, x, y);
    if (near === null || near instanceof Promise) {
        return pickEdgeId(scene, wholeWalk(scene, edges, x, y), x, y, toScreen, lines);
    }

    const found = pickEdgeId(scene, near.edges, x, y, toScreen, lines, near.rows);
    // A read of an older picture may miss the edge that moved under the point since: measure every edge then.
    return found === undefined && near.stale === true ? pickEdgeId(scene, edges(), x, y, toScreen, lines) : found;
}

/**
 * The drawn edge a click at a canvas point lands on. As {@link pressEdgeAt}, except that on WebGPU, where the last
 * read does not answer for the point, it waits for the edge ID target's read instead of walking every line, as a
 * hover does: a click on a graph whose layout is still moving its rows, or at a point the pointer never rested on,
 * costs a window's read, not a walk over a million lines.
 * @param args - {@link hoverEdgeAt}'s.
 * @returns The edge's id or `undefined`, now or once read.
 */
export function clickEdgeAt(...args: Parameters<typeof hoverEdgeAt>): EdgeId | undefined | Promise<EdgeId | undefined> {
    const [scene, , x, y, toScreen, lines = null] = args;
    const near = scene.getEngine().isWebGPU ? heldNear(scene, x, y) : null;
    return near === null ? hoverEdgeAt(...args) : pickEdgeId(scene, near.edges, x, y, toScreen, lines, near.rows);
}

/**
 * The edges the edge ID target names within the pick tolerance of a canvas point.
 * @param scene - The scene.
 * @param x - X in CSS pixels.
 * @param y - Y in CSS pixels.
 * @returns They, now or once read; null with no target, during a layout transition, or before it can answer.
 */
function edgesNear(scene: Scene, x: number, y: number): EdgeCandidates | Promise<EdgeCandidates> | null {
    const target = edgeIdTargets.get(scene);
    return target === undefined || transitionUnderWay(scene) ? null : target.candidates(x, y, pickRadius(scene));
}

/**
 * {@link edgesNear} from the last read only, for a press on WebGPU.
 * @param scene - The scene.
 * @param x - X in CSS pixels.
 * @param y - Y in CSS pixels.
 * @param whole - Also answer from the target's whole reads, as `elementAt` does ({@link EdgeIdTarget.held}).
 * @returns The edges, or null when no read answers for the point now.
 */
function heldNear(scene: Scene, x: number, y: number, whole = false): EdgeCandidates | null {
    const target = edgeIdTargets.get(scene);
    return target === undefined || transitionUnderWay(scene) ? null : target.held(x, y, pickRadius(scene), whole);
}

/**
 * The edge ID target window's half-width: it must hold every pixel within the tolerance of the pointer's pixel
 * center.
 * @param scene - The scene.
 * @returns The half-width, in render pixels.
 */
function pickRadius(scene: Scene): number {
    return Math.ceil(EDGE_PICK_TOLERANCE_PX / scene.getEngine().getHardwareScalingLevel()) + 1;
}
