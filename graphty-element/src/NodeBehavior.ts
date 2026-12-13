// Installs scene.createPickingRay; see test/packaging/babylon-side-effects.test.ts.
import "@babylonjs/core/Culling/ray.js";

import type { ActionEvent, PointerInfoPre } from "@babylonjs/core";
import { ActionManager } from "@babylonjs/core/Actions/actionManager.js";
import { ExecuteCodeAction } from "@babylonjs/core/Actions/directActions.js";
import { Ray } from "@babylonjs/core/Culling/ray.core.js";
import { PointerEventTypes, type PointerInfo } from "@babylonjs/core/Events/pointerEvents.js";
import { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode.js";
import { Scene } from "@babylonjs/core/scene.js";

import type { CameraManager } from "./cameras/CameraManager";
import { expansionOf } from "./data/expand";
import type { Graph } from "./Graph";
import { hearPenHover } from "./input/penHover";
import { layoutEngineInternals } from "./layout/LayoutEngine";
import { NGraphEngine } from "./layout/NGraphLayoutEngine";
import { SimulationLayoutEngine } from "./layout/SimulationLayoutEngine";
import type { GraphContext } from "./managers/GraphContext";
import type { Node as GraphNode, NodeIdType } from "./Node";
import { HOVER_RADIUS_PX } from "./render/NodeIdTarget";
import {
    filterPointerPicks,
    hoverNodeId,
    type HoverPick,
    pickNodeId,
    pickPressedNodeId,
    rowUnderPoint,
} from "./render/PickService";
import { dispatcherOf } from "./session/GraphSession";
import {
    cancelReasonOf,
    type Dispatcher,
    type DispatchFunction,
    type TransactionScope,
} from "./session/project/Dispatcher";
import { sourceLoadsOf } from "./session/sources/ids";
import type { HoverDrawn } from "./session/types";
import { inXR } from "./xr/inXR";

/**
 * When a pointer event HAPPENED, on the `performance.now()` clock.
 *
 * A click is told from a long press by how long the button was down, and that has to be read from
 * the events' own time stamps, not from when the page got round to handling them. A pointerup
 * waits in the queue while the page is busy -- a long frame, a layout step, the browser
 * descheduled -- and measured at handling time a quick click made then read as a long press and
 * selected nothing. An event without a usable stamp (one built by hand) is stamped now.
 * @param event - The pointer event Babylon passed on, if any.
 * @returns The event's time stamp in milliseconds.
 */
export function pointerEventTime(event: object | null | undefined): number {
    // Babylon types the event as its own IMouseEvent, which does not declare the DOM's stamp.
    const stamp: unknown = event && "timeStamp" in event ? event.timeStamp : undefined;
    return typeof stamp === "number" && Number.isFinite(stamp) && stamp > 0 ? stamp : performance.now();
}

interface NodeBehaviorOptions {
    pinOnDrag?: boolean;
}

// Define drag state interface
interface DragState {
    dragging: boolean;
    dragStartMeshPosition: Vector3 | null;
    dragStartWorldPosition: Vector3 | null;
    /** Where the pointer was at the last drag update, for the XR tracking-glitch guard. */
    lastWorldPosition: Vector3 | null;
    /** When the last drag update (or the drag start) came, in ms, for the same guard. */
    lastUpdateTime: number;
    dragPlaneNormal: Vector3 | null;
    /** The pointer moved the node during this drag (set with or without a session). */
    moved: boolean;
}

/**
 * One drag as one undoable step: the transaction the drag opens at drag start and records at the
 * drop (design/undo/undo-design.md section 5.3).
 */
interface DragGesture {
    readonly dispatcher: Dispatcher;
    /** The drag's transaction; what is dispatched through it joins the drag's step. */
    scope: TransactionScope | null;
    /** Let the transaction's body settle: the drop has dispatched everything it will. */
    readonly finish: () => void;
    /** An undo aborted the drag: the rest of the gesture does nothing. */
    aborted: boolean;
    /** The pointer moved the node, so the drop places it. */
    moved: boolean;
}

// Click detection state
interface ClickState {
    pointerDownTime: number;
    pointerDownPosition: { x: number; y: number };
    hasMoved: boolean;
    pointerEvent: PointerEvent | null;
}

/**
 * The nodes of one scene that a pointer event can concern, behind the one observer they share.
 *
 * An event reaches only the nodes it can change, never every node: the one under the pointer
 * (found by ONE pick per event), the ones with a press or a drag in progress, and the ones the
 * pointer was over until now. Asking every node "is the pointer over you?" made each node pick
 * the scene, and each pick tests every mesh, so one mouse move over n nodes cost about n x n mesh
 * tests (issue #2941). A node joins and leaves these in constant time instead of adding and
 * removing observers of its own, whose `remove` searches every observer the scene holds (issue
 * #2894).
 */
export interface NodePointerRoster {
    /** Each node, by id. Its handler is built when the pointer first reaches it (`dragHandler`). */
    readonly byId: Map<NodeIdType, GraphNode>;
    /** Handlers with a press or a drag in progress: they hear every move and every release. */
    readonly engaged: Set<NodeDragHandler>;
    /** Handlers whose node the pointer is over: they hear the move that leaves it. */
    readonly hovered: Set<NodeDragHandler>;
    /** Pointer moves so far, numbering each move's hover answer. */
    moves: number;
    /** The newest move whose hover answer was delivered, so an older answer landing later is dropped. */
    heard: number;
    /** The node the last move found under the pointer. */
    overId: NodeIdType | undefined;
    /** Whether a camera drag hovers nodes (`camera.hoverWhileDragging`); the graph sets it, true when unset. */
    hoverWhileDragging?: () => boolean;
    /** A camera drag is holding the hover back until the release. */
    dragHoldsHover: boolean;
    /**
     * What the last press found and where: a click released at the same point reuses it, so one
     * click picks the scene once, not again on release (issue #10116).
     */
    pressed: { readonly id: NodeIdType | undefined; readonly x: number; readonly y: number } | null;
    /** A press on no node is held: a camera drag, during which Babylon makes no pick of its own on a move. */
    cameraDrag: boolean;
    /** The pointer is over the canvas: it moved there and has not left. */
    pointerIn: boolean;
    /** Frames since the pointer last moved or the still pointer was last checked; see {@link hoverUnderStillPointer}. */
    stillFrames: number;
    /**
     * The node the last check found under the still pointer, null for none, undefined when not checked since the move.
     * An id, not a row: a removal or its undo renumbers the rows under a pointer that never moved.
     */
    stillId: NodeIdType | null | undefined;
    /** The move whose pick is still being read back from the node ID target (WebGPU), or 0 for none. */
    reading: number;
    /** The rows a batch draws with no `Node`, while the graph draws on the `"batched"` path; see {@link RowHover}. */
    rows?: RowHover;
    /** The row the pointer is over that is hovered with no `Node`, until the pointer leaves it. */
    rowHoveredId?: NodeIdType;
}

/**
 * Hover on a row a batch draws with no `Node` (issue #11213). The batched path draws and picks such a row without
 * one, so its hover is told to the selection and the `node-hover` event from the row's own data, building none. A
 * row whose hover draws something only a `Node` can draw (its tooltip) gets that `Node` built.
 */
export interface RowHover {
    /**
     * The `Node` a row's hover draws with, built now when its hover needs one.
     * @param id - The row's node.
     * @returns The `Node`, or undefined when the row's hover needs none.
     */
    nodeFor(id: NodeIdType): GraphNode | undefined;
    /**
     * The pointer arrived on the row.
     * @param id - The row's node.
     * @param drawn - Where the pick found it drawn, when the pick says.
     */
    enter(id: NodeIdType, drawn: HoverDrawn | undefined): void;
    /**
     * The pointer left the row.
     * @param id - The row's node.
     */
    leave(id: NodeIdType): void;
}

/**
 * Hover a row with no `Node` that a move arrived on ({@link RowHover}).
 * @param roster - The scene's nodes.
 * @param pick - The node under the pointer, if any, and where the pick found it drawn.
 * @returns The row now hovered with no `Node`, or undefined for none.
 */
function enterRow(roster: NodePointerRoster, pick: HoverPick): NodeIdType | undefined {
    const { rows } = roster;
    const { id, drawn } = pick;
    if (rows === undefined || id === undefined || roster.byId.has(id) || rows.nodeFor(id) !== undefined) {
        return undefined;
    }

    if (roster.rowHoveredId !== id) {
        rows.enter(id, drawn);
    }

    return id;
}

/**
 * Leave the row hovered with no `Node`, if any: the pointer left the canvas, or the graph left the batched path.
 * @param roster - The scene's nodes.
 */
export function leaveRow(roster: NodePointerRoster): void {
    const left = roster.rowHoveredId;
    roster.rowHoveredId = undefined;
    if (left !== undefined) {
        roster.rows?.leave(left);
    }
}

/**
 * Whether a layout holds a dragged node still in its own simulation for the drag: a simulation left to integrate it
 * keeps moving it between pointer moves.
 * @param engine - The layout, if any.
 * @returns True for one that does.
 */
function holdsDrags(engine: unknown): engine is SimulationLayoutEngine | NGraphEngine {
    return engine instanceof SimulationLayoutEngine || engine instanceof NGraphEngine;
}

/** How many drag handlers were built; see {@link dragHandlersBuilt}. */
let handlersBuilt = 0;

/**
 * How many drag handlers this page has built, so a test can count that a node the pointer never
 * reached has none.
 * @returns The count.
 * @internal
 */
export function dragHandlersBuilt(): number {
    return handlersBuilt;
}

/**
 * Whether a node batch draws this node now, so the pointer reaches it through the roster and not
 * through its mesh's actions (design/rendering/row-renderer.md 4.4).
 * @param node - The node.
 * @returns True when a batch draws it.
 */
function drawnByBatch(node: GraphNode): boolean {
    return node.parentGraph.getNodeBatches?.()?.draws(node) ?? false;
}

/**
 * The node a tap landed on: the mesh Babylon picked, as its actions read it, or else the row the
 * element's own pick finds there.
 * @param scene - The scene.
 * @param roster - The scene's nodes.
 * @param pointerInfo - The tap.
 * @returns The node, or undefined.
 */
function tappedNode(scene: Scene, roster: NodePointerRoster, pointerInfo: PointerInfo): GraphNode | undefined {
    const metadata = pointerInfo.pickInfo?.pickedMesh?.metadata as { graphNode?: GraphNode } | null | undefined;
    if (metadata?.graphNode) {
        return metadata.graphNode;
    }

    const id = inXR(scene) ? undefined : pickNodeId(scene, scene.pointerX, scene.pointerY);
    return id === undefined ? undefined : roster.byId.get(id);
}

/**
 * Deliver a press to the node under it.
 *
 * A SECOND FINGER MAKES IT A PINCH. A press on a node switches the camera's input off, its pinch
 * recognizer with it, so a pinch whose first finger landed on a node moved nothing at all. A press
 * by a later finger drops every press that has not started dragging, which gives the camera its
 * input back (see {@link NodeDragHandler.cancelPress}), and presses no node.
 * @param scene - The scene.
 * @param roster - The scene's nodes.
 * @param pointerInfo - The press.
 */
function deliverPress(scene: Scene, roster: NodePointerRoster, pointerInfo: PointerInfoPre): void {
    if ((pointerInfo.event as Partial<PointerEvent>).isPrimary === false) {
        for (const handler of roster.engaged) {
            handler.cancelPress();
        }

        return;
    }

    // nodeId from mesh metadata works with both regular and instanced meshes
    const pickedId = pickPressedNodeId(scene);
    roster.pressed = { id: pickedId, x: scene.pointerX, y: scene.pointerY };
    roster.cameraDrag = pickedId === undefined;
    if (pickedId !== undefined) {
        roster.byId.get(pickedId)?.dragHandler?.onPointerDown(pointerInfo);
    }
}

/** The roster of each scene; see {@link nodePointerRosterOf}. */
const nodePointerRosters = new WeakMap<Scene, NodePointerRoster>();

/**
 * Deliver one pointer event to the nodes it concerns.
 * @param scene - The scene.
 * @param roster - The scene's nodes.
 * @param pointerInfo - The event.
 */
function deliverPointerEvent(scene: Scene, roster: NodePointerRoster, pointerInfo: PointerInfoPre): void {
    // Skip desktop pointer handling in XR mode - XRInputHandler handles it. This prevents
    // conflicts where XR generates pointer events that the desktop handler would misinterpret
    // with wrong world position calculations.
    if (inXR(scene)) {
        return;
    }

    switch (pointerInfo.type) {
        case PointerEventTypes.POINTERDOWN:
            deliverPress(scene, roster, pointerInfo);
            break;
        case PointerEventTypes.POINTERMOVE: {
            // A release the element never heard (outside the page) ends the camera drag at the next move.
            roster.cameraDrag &&= pointerInfo.event.buttons !== 0;
            roster.pointerIn = true;
            roster.stillFrames = 0;
            roster.stillId = undefined;
            for (const handler of roster.engaged) {
                handler.onPointerMove();
            }

            // A NODE HELD BY THE POINTER KEEPS THE HOVER until it is let go: no other node is hovered
            // under a drag. The pick on the batched path answers from a frame drawn before the
            // dragged node caught up with the pointer, so it found the node beside it and hovered
            // that one mid-drag (issue #9514); the "objects" path, picking synchronously, found the
            // dragged node. Skipping the pick gives both paths the same answer.
            if (roster.engaged.size > 0) {
                break;
            }

            // A camera drag (a button or a touch down, no node held) hovers nothing when
            // `camera.hoverWhileDragging` is off: the release picks the hover up again (#10221).
            // The option is read first, so a move with the option on never reads the event.
            if (roster.hoverWhileDragging?.() === false && pointerInfo.event.buttons !== 0) {
                roster.dragHoldsHover = true;
                break;
            }

            pickHover(scene, roster);
            break;
        }
        case PointerEventTypes.POINTERUP:
            roster.cameraDrag = false;
            for (const handler of roster.engaged) {
                handler.onPointerUp(pointerInfo);
            }

            if (roster.dragHoldsHover) {
                roster.dragHoldsHover = false;
                pickHover(scene, roster);
            }

            break;
        default:
            // Ignore other pointer events
            break;
    }
}

/**
 * Hover whatever is under the pointer now.
 *
 * Picked AFTER a move's drags have moved their nodes, so the hover reads where things are now. On
 * the batched path the answer is read from the node ID target and comes later. An answer is
 * dropped only when a newer move's answer was already heard: a pointer that moves every frame
 * while each read takes several frames still hears each answer one read late, instead of never
 * (#8016).
 * @param scene - The scene.
 * @param roster - The scene's nodes.
 */
function pickHover(scene: Scene, roster: NodePointerRoster): void {
    const move = ++roster.moves;
    const picked = hoverNodeId(scene, scene.pointerX, scene.pointerY);
    if (picked instanceof Promise) {
        roster.reading = move;
        void picked
            .then((pick) => {
                hearHover(roster, move, pick);
            })
            .finally(() => {
                if (roster.reading === move) {
                    roster.reading = 0;
                }
            });
    } else {
        hearHover(roster, move, picked);
    }
}

/** How many frames apart a still pointer is checked while a layout moves the nodes. */
const STILL_POINTER_FRAMES = 3;

/** The work {@link hoverUnderStillPointer} did: `checks` walks for what is under the still pointer. */
export const stillHoverWork = { checks: 0 };

/**
 * Hover what a running layout moved under a pointer held still (issue #10553).
 *
 * Hover is picked on a pointer move, so a node that drifted under a pointer at rest was never hovered, nor left when
 * it drifted away. Called on each frame the layout moved the nodes. Every {@link STILL_POINTER_FRAMES} frames it finds
 * what a click there would land on from the rows' bounds and the label planes ({@link rowUnderPoint}: no Babylon pick
 * over every mesh, no read of the node ID target), and hovers it when that changed, or at the first check after a
 * move. The frame the nodes come to rest is checked whatever the count, so hover ends on what lies under the pointer
 * where they stopped. A pointer outside the canvas or a press or drag in progress checks nothing.
 *
 * NOR DOES A MOVE'S PICK STILL BEING READ. On WebGPU the node ID target answers a move a frame or two later, and a
 * check in between counted as a newer move, so the move's own answer was dropped. Where two nodes overlap at the
 * same depth the target named the one drawn on top and the row scan then the lower row, so the hover went to the node
 * drawn underneath (issue #10810; the scan now names the one on top too, #11209). The check waits for the move's answer, and its next check answers as usual.
 * @param scene - The scene.
 * @param last - The nodes have stopped moving: check now, not on the frame count.
 * @returns Whether the hover was delivered again.
 */
export function hoverUnderStillPointer(scene: Scene, last = false): boolean {
    const roster = nodePointerRosters.get(scene);
    if (
        roster === undefined ||
        !roster.pointerIn ||
        roster.engaged.size > 0 ||
        roster.dragHoldsHover ||
        roster.cameraDrag ||
        roster.reading !== 0 ||
        (++roster.stillFrames < STILL_POINTER_FRAMES && !last) ||
        inXR(scene)
    ) {
        return false;
    }

    roster.stillFrames = 0;
    stillHoverWork.checks++;
    const under = rowUnderPoint(scene, scene.pointerX, scene.pointerY);
    // The first check after a move answers too: the layout may have moved the nodes since the move's own pick.
    if (under === undefined || (under.id ?? null) === roster.stillId) {
        return false;
    }

    roster.stillId = under.id ?? null;
    hearHover(roster, ++roster.moves, { id: under.id });
    return true;
}

/**
 * Deliver a move's hover answer unless a newer move's answer was already delivered.
 * @param roster - The scene's nodes.
 * @param move - The move's number.
 * @param pick - The node under the pointer at that move, if any, and where the pick found it drawn.
 */
function hearHover(roster: NodePointerRoster, move: number, pick: HoverPick): void {
    // An answer to a move made before a press lands while the press holds a node, or while a camera
    // drag holds the hover: dropped, as above.
    if (move > roster.heard && roster.engaged.size === 0 && !roster.dragHoldsHover) {
        roster.heard = move;
        // The row arrived on is hovered before the one left is left, so a move from one to the other reports one
        // hover change, as a move between two `Node`s does (issue #11210).
        const left = roster.rowHoveredId;
        roster.rowHoveredId = enterRow(roster, pick);
        deliverHover(roster, pick);
        // A row still under the pointer stays hovered, by the `Node` a press built for it if not as a row.
        if (left !== undefined && left !== pick.id) {
            roster.rows?.leave(left);
        }
    }
}

/**
 * Tell the hovered nodes and the node under the pointer where the pointer is.
 * @param roster - The scene's nodes.
 * @param pick - The node under the pointer, if any, and where the pick found it drawn.
 */
function deliverHover(roster: NodePointerRoster, pick: HoverPick): void {
    const { id: pickedId, drawn } = pick;
    roster.overId = pickedId;
    // The node arrived on hears first, so a move from one node straight onto another reports one hover change,
    // a to b: the node left then finds the hover already moved on and leaves it be. Heard the other way round,
    // the move reported a hover of nothing in between (issue #11210).
    const target = pickedId === undefined ? undefined : roster.byId.get(pickedId)?.dragHandler;
    const before = [...roster.hovered];
    if (target && !roster.hovered.has(target)) {
        target.onHover(pickedId, drawn);
    }

    for (const handler of before) {
        handler.onHover(pickedId, drawn);
    }
}

/**
 * The nodes a drop left drawn at the pointer's exact place, which the 32-bit position lane holds only rounded: the
 * layout's redraw of such a node at the rounded place is no move (`Node.followLayout`). Moved by the rounding error,
 * it counted as one and redrew every mesh of the scene on the frame after the drop, about 150 ms at 100,000 nodes
 * (issue #10729). Only a drop: every other place is drawn as the layout gives it, so a node is drawn the same however
 * its places arrived.
 */
export const droppedOffLane = new WeakSet<GraphNode>();

/**
 * The roster of a scene's nodes, created with its one `onPrePointerObservable` observer on first
 * use. The graph creates it when it sets up its scene, so the shared observer sits where the
 * first node's own observers used to.
 * @param scene - The scene.
 * @returns The scene's roster.
 */
export function nodePointerRosterOf(scene: Scene): NodePointerRoster {
    let roster = nodePointerRosters.get(scene);
    if (!roster) {
        const created: NodePointerRoster = {
            byId: new Map(),
            engaged: new Set(),
            hovered: new Set(),
            overId: undefined,
            pressed: null,
            moves: 0,
            heard: 0,
            dragHoldsHover: false,
            cameraDrag: false,
            pointerIn: false,
            stillFrames: 0,
            stillId: undefined,
            reading: 0,
        };
        scene.onPrePointerObservable.add((pointerInfo) => {
            deliverPointerEvent(scene, created, pointerInfo);
        });
        // A row a batch draws answers a click here, as an object row's mesh answers it through its
        // actions: the same taps Babylon's own click detection makes.
        scene.onPointerObservable.add((pointerInfo) => {
            const node = tappedNode(scene, created, pointerInfo);
            if (node !== undefined && !node.isDisposed() && drawnByBatch(node)) {
                clickNode(node);
            }
        }, PointerEventTypes.POINTERTAP);
        listenForDoubleClicks(scene, created);
        listenForLeaving(scene, created);
        // And says it can be clicked, as Babylon says over a mesh with actions. Babylon has just
        // put back its default cursor on this move. Any hovered node, not only a batched row: a node
        // drawn smaller than a pixel is hovered within its pick disc, where Babylon's exact pick of
        // its mesh misses, and the cursor said nothing there on the objects path (issue #11271).
        scene.onPointerObservable.add((pointerInfo) => {
            const canvas = scene.getEngine().getInputElement();
            const { buttons } = pointerInfo.event as { buttons?: number };
            const node = created.overId === undefined ? undefined : created.byId.get(created.overId);
            const overRow = created.overId !== undefined && created.overId === created.rowHoveredId;
            if (canvas && !scene.doNotHandleCursors && (buttons ?? 0) === 0 && (overRow || node)) {
                canvas.style.cursor = scene.hoverCursor;
            }
        }, PointerEventTypes.POINTERMOVE);
        filterPointerPicks(scene);
        skipMovePicksInCameraDrags(scene, created);
        hearPenHover(scene);
        nodePointerRosters.set(scene, created);
        roster = created;
    }

    return roster;
}

/**
 * Let Babylon skip its own pick of a pointer move while a camera drag is held (`scene.skipPointerMovePicking`).
 *
 * That pick walks every mesh -- about 19 ms a move at 100,000 nodes -- for the cursor and the meshes' pointer-over
 * actions, and the node meshes carry only pick actions. Under a camera drag the cursor is the drag's and the batched
 * path never showed the hover cursor there either. The element's own hover pick is untouched, so
 * `camera.hoverWhileDragging` still hovers what the drag crosses. A value the consumer sets is kept: the scene skips
 * while either asks.
 * @param scene - The scene.
 * @param roster - The scene's nodes.
 */
function skipMovePicksInCameraDrags(scene: Scene, roster: NodePointerRoster): void {
    let held = scene.skipPointerMovePicking;
    Object.defineProperty(scene, "skipPointerMovePicking", {
        configurable: true,
        enumerable: true,
        get: () => held || roster.cameraDrag,
        set: (skip: boolean) => {
            held = skip;
        },
    });
}

/**
 * Note when the pointer leaves the canvas, so a still-pointer check ({@link hoverUnderStillPointer}) stops there.
 *
 * The pointer is then over no node. The node it left over was kept as the one under it, and on WebGPU, where a move's
 * pick answers a frame later, the first move back took the pointer as still over that node: the hover cursor and no
 * edge hover, wherever it came back (issue #11293). A pick still being read for a move before the leave is dropped,
 * as a later move's would be, so it hovers no node the pointer has left.
 * @param scene - The scene.
 * @param roster - The scene's nodes.
 */
function listenForLeaving(scene: Scene, roster: NodePointerRoster): void {
    const canvas = scene.getEngine().getInputElement();
    if (!canvas) {
        return;
    }

    const onLeave = (): void => {
        roster.pointerIn = false;
        roster.overId = undefined;
        roster.heard = roster.moves;
        leaveRow(roster);
    };
    canvas.addEventListener("pointerleave", onLeave);
    scene.onDisposeObservable.addOnce(() => {
        canvas.removeEventListener("pointerleave", onLeave);
    });
}

/**
 * Expand the node a double-click of the mouse lands on, object row or batched row alike.
 *
 * THE BROWSER JUDGES THE DOUBLE-CLICK, NOT BABYLON. Babylon calls two presses a double-click when
 * the second release is handled within 300 ms of the first press, timed with `Date.now()` when the
 * page gets round to each event. A busy page -- a long frame, the restyle the first click's
 * selection starts, a slow CI machine -- handles them later than they happened, and a quick
 * double-click read as two single clicks and expanded nothing. The canvas's `dblclick` comes from
 * the input itself (the system's double-click setting, or the click count an automation sends), so
 * it holds however long the page takes.
 * @param scene - The scene.
 * @param roster - The scene's nodes.
 */
function listenForDoubleClicks(scene: Scene, roster: NodePointerRoster): void {
    const canvas = scene.getEngine().getInputElement();
    if (!canvas) {
        return;
    }

    const onDoubleClick = (event: MouseEvent): void => {
        if (inXR(scene)) {
            return;
        }

        // The node the second press picked, the one its click selected: the pointer may have drifted
        // onto a touching neighbor by the time the browser reports the double-click (issue #11354).
        const box = canvas.getBoundingClientRect();
        const id = roster.pressed
            ? roster.pressed.id
            : pickNodeId(scene, event.clientX - box.left, event.clientY - box.top);
        const node = id === undefined ? undefined : roster.byId.get(id);
        if (node !== undefined && !node.isDisposed()) {
            expandNode(node);
        }
    };
    canvas.addEventListener("dblclick", onDoubleClick);
    scene.onDisposeObservable.addOnce(() => {
        canvas.removeEventListener("dblclick", onDoubleClick);
    });
}

/** The one action manager the nodes of each scene share; see {@link nodeActionManagerOf}. */
const nodeActionManagers = new WeakMap<Scene, ActionManager>();

/**
 * The action manager every node mesh of a scene carries, with the double-click that expands a node.
 *
 * ONE PER SCENE, NOT ONE PER NODE. Babylon keeps every action manager in `scene.actionManagers`, and
 * disposing a mesh disposes its own manager, which takes it out of that list by `indexOf` and
 * walks `scene.meshes` twice for other owners: repainting or disposing one node cost the size of the
 * graph (issue #2894). The shared manager is never disposed with a mesh (`disposeWhenUnowned` is
 * off, which also skips the owner search); it goes with the scene. Which node was double-clicked
 * is read from the picked mesh, whose metadata names it.
 *
 * REGISTERED UNCONDITIONALLY, and the pair of fetchers is looked up when the reader double-clicks
 * rather than when the node is built. A consumer switches expansion on by setting
 * `element.layoutBehavior`, which can happen at any moment -- before the data arrives, after it, or
 * from a settings panel while the graph is on screen. Deciding at construction meant every node
 * already drawn kept the answer it was born with, so a consumer who loaded a graph and THEN turned
 * expansion on had a graph of nodes that ignored a double-click for ever.
 * @param scene - The scene.
 * @returns The scene's node action manager, created on first use.
 */
export function nodeActionManagerOf(scene: Scene): ActionManager {
    let manager = nodeActionManagers.get(scene);
    if (!manager) {
        manager = new ActionManager(scene);
        manager.disposeWhenUnowned = false;
        manager.registerAction(
            new ExecuteCodeAction({ trigger: ActionManager.OnDoublePickTrigger }, (event?: ActionEvent) => {
                const metadata = (event?.source as { metadata?: { graphNode?: GraphNode } } | undefined)?.metadata;
                const node = metadata?.graphNode;
                // A double-click of the mouse is the canvas's `dblclick` (listenForDoubleClicks); this
                // answers an XR controller's double pick and a call made without a pointer event.
                const fromMouse = event?.sourceEvent !== undefined && event.sourceEvent !== null && !inXR(scene);
                if (node && !node.isDisposed() && !fromMouse) {
                    expandNode(node);
                }
            }),
        );
        manager.registerAction(
            new ExecuteCodeAction({ trigger: ActionManager.OnPickTrigger }, (event?: ActionEvent) => {
                const metadata = (event?.source as { metadata?: { graphNode?: GraphNode } } | undefined)?.metadata;
                const node = metadata?.graphNode;
                if (node && !node.isDisposed() && !drawnByBatch(node)) {
                    clickNode(node);
                }
            }),
        );
        nodeActionManagers.set(scene, manager);
    }

    return manager;
}

/**
 * A tap on a node in XR: expand it from its source when no fetchers are set.
 *
 * OUTSIDE XR THE DRAG HANDLER'S CLICK DECIDES, NOT BABYLON'S TAP (see {@link expandOnClick}). The tap
 * picks again where the button came up, so a click that drifted onto a neighbor selected one node and
 * expanded the other (issue #11292), and a release that drifted off every node selected the node and
 * expanded nothing (issue #11354). In XR, or with no press heard, the tapped node stands.
 * @param tapped - The node Babylon's tap found.
 */
function clickNode(tapped: GraphNode): void {
    const scene = tapped.parentGraph.getScene();
    if (nodePointerRosterOf(scene).pressed !== null && !inXR(scene)) {
        return;
    }

    if (!tapped.isDisposed()) {
        expandOnClick(tapped);
    }
}

/**
 * A click on a node: expand it from its source when no fetchers are set and `behavior.expand.trigger`
 * is `"click"`.
 * @param node - The node clicked.
 */
function expandOnClick(node: GraphNode): void {
    const graph = node.parentGraph as Graph & { fetchNodes?: unknown; fetchEdges?: unknown };
    if (!graph.fetchNodes || !graph.fetchEdges) {
        expandFromSource(node, "click");
    }
}

/**
 * Expand a double-clicked node: fetch its neighborhood through the layout behavior's fetchers
 * and add it as one step.
 * @param node - The node.
 */
function expandNode(node: GraphNode): void {
    const context: GraphContext = node.parentGraph;
    // Only Graph has fetchNodes/fetchEdges, not GraphContext
    const graph = node.parentGraph as Graph & { fetchNodes?: unknown; fetchEdges?: unknown };

    // No fetchers: the node's own network source expands it, when the consumer
    // switched that on (`behavior.expand.trigger`). Neither is the default, and
    // neither is an error: a graph that holds everything it is ever going to
    // hold has nothing to expand.
    const command = expansionOf(graph, node);
    if (command === undefined) {
        expandFromSource(node, "double-click");
        return;
    }

    // make sure the graph is running, unless the consumer paused it
    context.getLayoutManager().running = true;

    // Add what was fetched as one step; the command adds the edges under
    // `repeated: "first"`, because a neighborhood legitimately names edges the
    // graph already holds.
    void dispatcherOf(graph.getSession())
        .dispatch(command)
        .catch((error: unknown) => {
            console.error("[graphty] Expanding a node failed:", error);
        });
}

/**
 * Expand a node from the network source that loaded it, when `behavior.expand.trigger` names
 * the gesture that just happened. A failure is published as `source:expand-failed`, so nothing
 * more is done with it here.
 * @param node - the node
 * @param gesture - what the reader did
 */
function expandFromSource(node: GraphNode, gesture: "click" | "double-click"): void {
    const context: GraphContext = node.parentGraph;
    const session = context.getSession?.();
    if (session === undefined) {
        return;
    }

    // The load that brought the node may carry its own expand behavior, which wins over the config.
    const keys = sourceLoadsOf(session.data.node(node.id)).map((key) => key.split("/")[0]);
    // ponytail: loads() walks every node; only a node a source brought pays for it, once per click.
    const own = keys.length === 0 ? undefined : session.data.loads().find((load) => keys.includes(load.key))?.expand;
    const { trigger, ...options } = { ...context.getStyles().config.behavior.expand, ...own };
    if (trigger !== gesture) {
        return;
    }

    session.data.expand([node.id], options).catch(() => undefined);
}

/*
 * The XR tracking-glitch guard: the largest move a reader's hand can make between two drag updates,
 * in meters of the reader's own space, measured before `zAxisAmplification`. A bigger jump is a
 * controller losing and reacquiring tracking (a snap of tens of centimeters in one frame), not a
 * hand, and is ignored.
 *
 * - XR_MAX_HAND_SPEED: 10 m/s. Deliberate arm movement peaks well below it: fast reaching runs 1 to
 *   3 m/s at the hand, the hardest VR rhythm-game swings and punches reach 6 to 10 m/s. A 30 cm
 *   tracking snap inside one 72 Hz frame is 22 m/s.
 * - The time is what passed since the previous update, so the bound holds at any frame rate. It is
 *   never less than one frame of the fastest headset display (120 Hz), so updates that arrive
 *   close together (an emulator, a script) still allow a hand's frame of movement.
 * - XR_MAX_HAND_REACH: 2 m, about a standing adult's arm span. However long tracking was lost, a
 *   hand comes back no further than that from where it went, so a long gap cannot excuse a bigger
 *   snap.
 */
const XR_MAX_HAND_SPEED = 10;
const XR_SHORTEST_FRAME_SECONDS = 1 / 120;
const XR_MAX_HAND_REACH = 2;

/**
 * The longest pointer move one XR drag update may make. XRInputHandler moves the drag pointer by the
 * hand's movement in the reader's own space (its position under the pivot, turned with the pivot
 * but never scaled by zoom), so the pointer moves in meters.
 * @param elapsedMs - Time since the previous update.
 * @returns The limit, in meters.
 */
function xrMaxDragStep(elapsedMs: number): number {
    const seconds = Math.max(elapsedMs / 1000, XR_SHORTEST_FRAME_SECONDS);
    return Math.min(XR_MAX_HAND_SPEED * seconds, XR_MAX_HAND_REACH);
}

// Click detection thresholds
const CLICK_MAX_DURATION_MS = 300; // Maximum time for a click (vs long press/drag)
const CLICK_MAX_MOVEMENT_PX = 5; // Maximum pixels of movement for a click

/**
 * Main drag handler class - unified for both desktop and XR
 */
export class NodeDragHandler {
    private readonly node: GraphNode;
    private readonly dragState: DragState;
    private clickState: ClickState | null = null;
    /** Whether a press is held that is still a click: the drag starts once it moves. */
    private pressed = false;
    private gesture: DragGesture | null = null;
    private readonly scene: Scene;
    private readonly roster: NodePointerRoster;
    private isHovered = false;
    private zAxisAmplification = 10;
    private enableZAmplificationInDesktop = false;

    /**
     * Creates a new drag handler for a node.
     * @param node - The graph node to enable dragging on
     */
    constructor(node: GraphNode) {
        this.node = node;
        this.scene = node.drawnScene;
        this.dragState = {
            dragging: false,
            dragStartMeshPosition: null,
            dragStartWorldPosition: null,
            lastWorldPosition: null,
            lastUpdateTime: 0,
            dragPlaneNormal: null,
            moved: false,
        };

        const context = this.getContext();

        // A restyle rebuilds the node's mesh and this handler with it, often while the pointer is
        // over the node (a hover layer restyles the node it hovers). Starting from the session's
        // answer, not from false, is what lets the next move off the node end the hover.
        this.isHovered = context.getSelectionManager?.()?.isHovered(node.id) ?? false;

        // The scene's pointer roster, which already names the node; see nodePointerRosterOf.
        handlersBuilt++;
        this.roster = nodePointerRosterOf(this.scene);
        if (this.isHovered) {
            this.roster.hovered.add(this);
        }
    }

    // Public API for both desktop and XR
    /**
     * Initiates a drag operation for the node.
     * @param worldPosition - World space position where drag started
     */
    public onDragStart(worldPosition: Vector3): void {
        // Debug: console.log("🔍 [Drag] Drag Start:", {
        //     nodeId: this.node.id,
        //     isXRMode: this.isXRMode(),
        // });

        // Opened FIRST, so its before-arrangement is taken before the layout is reheated and
        // before anything has moved: undoing the drag puts every node back where it was now. A
        // drag that never saw its drop is closed with what it did.
        this.gesture?.finish();
        this.gesture = this.openGesture();

        // Read at each drag start, so `setXRConfig` reaches nodes drawn before it.
        const input = this.getContext().getConfig().xr?.input;
        this.zAxisAmplification = input?.zAxisAmplification ?? 10;
        this.enableZAmplificationInDesktop = input?.enableZAmplificationInDesktop ?? false;

        this.dragState.dragging = true;
        this.dragState.moved = false;
        this.roster.engaged.add(this);
        this.dragState.dragStartMeshPosition = this.node.drawnPosition.clone();
        this.dragState.dragStartWorldPosition = worldPosition.clone();
        this.dragState.lastWorldPosition = worldPosition.clone();
        this.dragState.lastUpdateTime = performance.now();
        this.node.dragging = true;

        // Capture the drag plane orientation at drag start
        // This prevents the plane from rotating with camera during drag
        const camera = this.scene.activeCamera;
        if (camera) {
            this.dragState.dragPlaneNormal = camera.getForwardRay().direction.clone();

            // Disable camera input handler during node drag
            // This prevents OrbitInputController from rotating camera while dragging nodes
            const cameraManager = (this.scene.metadata as { cameraManager?: CameraManager } | null)?.cameraManager;
            if (cameraManager) {
                // Debug: console.log("📷 Disabling camera input during node drag");
                cameraManager.temporarilyDisableInput();
            }
        }

        // Make sure graph is running -- through the INTERNAL write, which a consumer's pause
        // refuses: a drag moves the node without resuming a paused layout.
        const context = this.getContext();
        context.getLayoutManager().running = true;

        // HOLD THE NODE STILL WHILE THE POINTER HAS IT. A simulation layout keeps arranging the
        // row and publishing where it put it, so without a fixed bit the forces would fight the
        // pointer. The bit is temporary: `onDragEnd` gives it back unless the drop pins the node.
        const { layoutEngine } = context.getLayoutManager();
        if (holdsDrags(layoutEngine)) {
            layoutEngine.beginDrag(this.node);
        }

        // Emit node-drag-start event
        const eventManager = context.getEventManager?.();
        if (eventManager) {
            const pos = this.node.drawnPosition;
            eventManager.emitNodeEvent("node-drag-start", {
                node: this.node,
                position: { x: pos.x, y: pos.y, z: pos.z },
                // As it was when the drag BEGAN. A pin now survives a layout change, so "was this
                // node already fixed before I touched it?" is a question a consumer can act on --
                // an inspector showing a Pinned badge, a handler that refuses to move one.
                pinned: this.node.isPinned(),
            });
        }
    }

    /**
     * Updates node position during drag operation.
     * @param worldPosition - Current world space position of the drag pointer
     */
    public onDragUpdate(worldPosition: Vector3): void {
        if (
            !this.dragState.dragging ||
            !this.dragState.dragStartWorldPosition ||
            !this.dragState.dragStartMeshPosition ||
            this.gesture?.aborted === true
        ) {
            return;
        }

        const isXR = this.isXRMode();
        const jump = worldPosition.subtract(this.dragState.lastWorldPosition ?? worldPosition);
        const now = performance.now();
        const elapsedMs = now - this.dragState.lastUpdateTime;
        this.dragState.lastWorldPosition = worldPosition.clone();
        this.dragState.lastUpdateTime = now;
        // A controller that loses and reacquires tracking reports one huge jump. Absorb it into the
        // drag start, so the node stays where it is and later movement carries on from here.
        if (isXR && jump.length() > xrMaxDragStep(elapsedMs)) {
            this.dragState.dragStartWorldPosition.addInPlace(jump);
            return;
        }

        // Calculate delta from drag start
        const delta = worldPosition.subtract(this.dragState.dragStartWorldPosition);

        // Amplify depth only: in XR, reaching forward and back is what the arm cannot do far. In XR
        // depth is the reader's, along the Z of the pivot the camera is parented to: once the reader
        // turns the scene, scene Z is sideways to them.
        if (isXR || this.enableZAmplificationInDesktop) {
            const parent = isXR ? this.scene.activeCamera?.parent : null;
            const frame = parent instanceof TransformNode ? parent.absoluteRotationQuaternion : Quaternion.Identity();
            delta.rotateByQuaternionToRef(Quaternion.Inverse(frame), delta);
            delta.z *= this.zAxisAmplification;
            delta.rotateByQuaternionToRef(frame, delta);
        }

        // Calculate new position
        const newPosition = this.dragState.dragStartMeshPosition.add(delta);

        // Update mesh position (triggers edge updates automatically)
        this.node.setMeshPosition(newPosition.x, newPosition.y, newPosition.z);
        // Bring the selection halo along now: the update loop visits nodes only while a layout runs,
        // so over a settled layout the halo stayed where the drag began until the drop.
        this.node.update();
        this.dragState.moved = true;
        if (this.gesture !== null) {
            this.gesture.moved = true;
        }

        // Update layout engine
        const context = this.getContext();
        const engine = context.getLayoutManager().layoutEngine;
        if (engine !== undefined) {
            layoutEngineInternals.setNodePosition(engine, this.node, {
                x: newPosition.x,
                y: newPosition.y,
                z: newPosition.z,
            });
        }
    }

    /**
     * Completes a drag operation and updates node state.
     */
    public onDragEnd(): void {
        if (!this.dragState.dragging) {
            return;
        }

        const context = this.getContext();
        const { gesture } = this;
        this.gesture = null;
        // `layoutBehavior.node.pinOnDrag` read at the drop, so a change reaches nodes already drawn
        const pins =
            this.node.pinOnDrag && context.getStyles().config.behavior.node.pinOnDrag && this.placedByPointer();
        // An undo during the drag already released the node, put everything back and stopped
        // the layout: the drop of that gesture does nothing.
        if (gesture?.aborted !== true) {
            // Make sure graph is running -- through the INTERNAL write, which a consumer's pause
            // refuses: a drag moves the node without resuming a paused layout.
            context.getLayoutManager().running = true;

            // BEFORE THE PIN, so the fixed bit is never cleared and set again inside one frame: a
            // drop that pins keeps the bit it has been holding, and a drop that does not gives the
            // row back to the simulation.
            const { layoutEngine } = context.getLayoutManager();
            if (holdsDrags(layoutEngine)) {
                layoutEngine.endDrag(this.node, pins);
            }

            this.drop(gesture, pins);
            this.releaseCamera();
        }

        // Emit node-drag-end event before resetting drag state
        const eventManager = context.getEventManager?.();
        if (eventManager) {
            const pos = this.node.drawnPosition;
            eventManager.emitNodeEvent("node-drag-end", {
                node: this.node,
                position: { x: pos.x, y: pos.y, z: pos.z },
                // Read AFTER the pin above, so this reports what the drop actually did rather
                // than what it was about to do.
                pinned: this.node.isPinned(),
            });
        }

        // Reset drag state
        this.node.dragging = false;
        this.dragState.dragging = false;
        this.dragState.dragStartMeshPosition = null;
        this.dragState.dragStartWorldPosition = null;
        this.dragState.lastWorldPosition = null;
        this.dragState.dragPlaneNormal = null;
        this.settle();
    }

    /** Leave the engaged handlers once no press or drag is left in progress. */
    private settle(): void {
        if (!this.dragState.dragging && this.clickState === null) {
            this.roster.engaged.delete(this);
        }
    }

    /**
     * Set node position directly (for XR mode).
     * XRInputHandler calculates the position with pivot transform and amplification,
     * then calls this method to update the node and layout engine.
     *
     * This bypasses the delta calculation in onDragUpdate() which doesn't account
     * for pivot rotation changes during drag.
     * @param newPosition - New position to set for the node
     */
    public setPositionDirect(newPosition: Vector3): void {
        if (!this.dragState.dragging || this.gesture?.aborted === true) {
            return;
        }

        // Update mesh position
        this.node.setMeshPosition(newPosition.x, newPosition.y, newPosition.z);
        // Bring the selection halo along now: the update loop visits nodes only while a layout runs,
        // so over a settled layout the halo stayed where the drag began until the drop.
        this.node.update();
        this.dragState.moved = true;
        if (this.gesture !== null) {
            this.gesture.moved = true;
        }

        // Update layout engine
        const context = this.getContext();
        const engine = context.getLayoutManager().layoutEngine;
        if (engine !== undefined) {
            layoutEngineInternals.setNodePosition(engine, this.node, {
                x: newPosition.x,
                y: newPosition.y,
                z: newPosition.z,
            });
        }
    }

    /**
     * Open the drag's transaction. Its body waits for the drop; an undo while it is open aborts
     * it, which ends the drag (design/undo/undo-design.md section 5.3).
     * @returns The gesture, or null for a graph with no session.
     */
    private openGesture(): DragGesture | null {
        const session = this.getContext().getSession?.();
        if (session === undefined) {
            return null;
        }

        let finish: () => void = () => undefined;
        const dropped = new Promise<void>((resolve) => {
            finish = resolve;
        });
        const gesture: DragGesture = {
            dispatcher: dispatcherOf(session),
            scope: null,
            finish: () => {
                finish();
            },
            aborted: false,
            moved: false,
        };
        gesture.dispatcher
            .transaction(
                `Dragged node ${String(this.node.id)}`,
                (tx, signal) => {
                    gesture.scope = tx;
                    signal.addEventListener(
                        "abort",
                        () => {
                            this.abortGesture(gesture);
                        },
                        { once: true },
                    );
                    return dropped;
                },
                { moves: true, fact: { code: "node.drag", params: { node: this.node.id } } },
            )
            // An aborted drag rejects; the abort has already ended it.
            .catch(() => undefined);
        return gesture;
    }

    /**
     * The drop: place the node where the pointer left it and, when it pins, pin it, both
     * through the drag's transaction, then let the transaction record.
     * @param gesture - The drag's gesture, or null for a graph with no session.
     * @param pins - Whether the drop pins: `pinOnDrag` and the pointer placed the node.
     */
    private drop(gesture: DragGesture | null, pins: boolean): void {
        const { scope } = gesture ?? {};
        if (gesture === null || scope === null || scope === undefined) {
            if (pins) {
                this.node.pin();
            }

            return;
        }

        if (gesture.moved) {
            const { x, y, z } = this.node.drawnPosition;
            droppedOffLane.add(this.node);
            scope
                .dispatch({ op: "positions.set", entries: [{ id: this.node.id, x, y, z }] })
                .catch((error: unknown) => {
                    // An undo during the drag aborts it; that ends the drag, and is no failure.
                    if (gesture.aborted || cancelReasonOf(error) !== undefined) {
                        return;
                    }

                    this.getContext()
                        .getEventManager?.()
                        ?.emitGraphError(
                            this.getContext(),
                            error instanceof Error ? error : new Error(String(error)),
                            "other",
                            { op: "positions.set", node: this.node.id },
                        );
                });
        }

        if (pins) {
            // Through `pin` itself, routed into the drag, so there is one way a node is pinned.
            const via: DispatchFunction = (command, options) => scope.dispatch(command, options);
            gesture.dispatcher.routed(via, () => {
                this.node.pin();
            });
        }

        gesture.finish();
    }

    /**
     * An undo aborted the drag: the dispatcher has rolled it back, restoring where everything
     * was at drag start and stopping the layout. Release the node in the engine and give the
     * camera its input back; the rest of the gesture is ignored until the pointer is released.
     * @param gesture - The aborted gesture.
     */
    private abortGesture(gesture: DragGesture): void {
        gesture.aborted = true;
        if (this.gesture !== gesture) {
            return;
        }

        this.node.dragging = false;
        const { layoutEngine } = this.getContext().getLayoutManager();
        if (holdsDrags(layoutEngine)) {
            layoutEngine.endDrag(this.node, false);
        }

        this.releaseCamera();
    }

    /** Give the camera its input back after a drag. */
    private releaseCamera(): void {
        const cameraManager = (this.scene.metadata as { cameraManager?: CameraManager } | null)?.cameraManager;
        if (cameraManager) {
            cameraManager.temporarilyEnableInput();
        }
    }

    /**
     * Get the node being dragged.
     * Used by XRInputHandler to read the node's position.
     * @returns The graph node associated with this drag handler
     */
    public getNode(): GraphNode {
        return this.node;
    }

    // Internal methods
    /**
     * A press on this node: start a drag. The scene's roster calls it for the node it picked.
     * @param pointerInfo - The event.
     */
    public onPointerDown(pointerInfo: PointerInfoPre): void {
        // Initialize click tracking
        this.clickState = {
            pointerDownTime: pointerEventTime(pointerInfo.event),
            pointerDownPosition: {
                x: this.scene.pointerX,
                y: this.scene.pointerY,
            },
            hasMoved: false,
            pointerEvent: pointerInfo.event as PointerEvent,
        };

        // A PRESS IS A CLICK UNTIL THE POINTER TRAVELS. Starting the drag here reheated the layout,
        // opened an undo gesture and thawed every frozen mesh on each plain click, which on 99,000
        // nodes cost a click several hundred milliseconds (issue #10116). The drag starts from the
        // press once the pointer passes CLICK_MAX_MOVEMENT_PX; the camera stops turning at once.
        this.pressed = true;
        this.roster.engaged.add(this);
        (this.scene.metadata as { cameraManager?: CameraManager } | null)?.cameraManager?.temporarilyDisableInput();
    }

    /**
     * Drop a press that has not started dragging, as if it never happened: no click, no drag, and
     * the camera has its input back. A drag already under way carries on.
     */
    public cancelPress(): void {
        if (!this.pressed) {
            return;
        }

        this.pressed = false;
        this.clickState = null;
        this.releaseCamera();
        this.settle();
    }

    /** A move: carry this node along while it is being dragged. Called for engaged handlers. */
    public onPointerMove(): void {
        if (!this.dragState.dragging) {
            if (!this.pressed || this.clickState === null) {
                return;
            }
            const dx = this.scene.pointerX - this.clickState.pointerDownPosition.x;
            const dy = this.scene.pointerY - this.clickState.pointerDownPosition.y;
            if (Math.hypot(dx, dy) <= CLICK_MAX_MOVEMENT_PX) {
                return;
            }
            this.clickState.hasMoved = true;
            this.pressed = false;
            // The press's point measured now, at the depth the node has now, as every move is: a
            // layout still running moved the node since the press, and a start point taken at the
            // press's depth added that move again on every pointer move, throwing the node away
            // along the line of sight.
            const { x, y } = this.clickState.pointerDownPosition;
            this.onDragStart(this.pointerWorldPosition(x, y));
        }

        // Track movement for click detection
        if (this.clickState && !this.clickState.hasMoved) {
            const dx = this.scene.pointerX - this.clickState.pointerDownPosition.x;
            const dy = this.scene.pointerY - this.clickState.pointerDownPosition.y;
            const distance = Math.hypot(dx, dy);
            if (distance > CLICK_MAX_MOVEMENT_PX) {
                this.clickState.hasMoved = true;
            }
        }

        this.onDragUpdate(this.pointerWorldPosition());
    }

    /**
     * A release: end this node's drag, and select it when the drag was a click. Called for engaged
     * handlers.
     * @param pointerInfo - The event.
     */
    public onPointerUp(pointerInfo: PointerInfoPre): void {
        if (this.dragState.dragging) {
            // Check if this was a click (short duration, minimal movement)
            const wasClick = this.isClick(pointerEventTime(pointerInfo.event));

            this.onDragEnd();

            // If it was a click, select this node
            if (wasClick) {
                this.handleClick();
            }
        } else if (this.pressed) {
            // A press that never traveled: no drag was started, so there is nothing to drop.
            this.pressed = false;
            this.releaseCamera();
            if (this.isClick(pointerEventTime(pointerInfo.event))) {
                this.handleClick();
            }
        }

        // Reset click state
        this.clickState = null;
        this.settle();
    }

    /**
     * Where the pointer is in the world, on this node's drag plane.
     * @param x - The canvas x, the pointer's by default.
     * @param y - The canvas y, the pointer's by default.
     * @returns The point.
     */
    private pointerWorldPosition(x = this.scene.pointerX, y = this.scene.pointerY): Vector3 {
        const ray = this.scene.createPickingRay(x, y, Matrix.Identity(), this.scene.activeCamera);
        return this.getWorldPositionFromRay(ray);
    }

    /**
     * A move: emit node-hover when the pointer arrives on this node, and hide its tooltip when it
     * leaves. The scene's roster calls it for the node under the pointer and the hovered ones.
     * @param pickedNodeId - The node under the pointer, if any.
     * @param drawn - Where the pick found it drawn, when the pick says (a read that answers frames
     *     later); absent, the pick read the scene as it stands, so it is measured now.
     */
    public onHover(pickedNodeId: NodeIdType | undefined, drawn?: HoverDrawn): void {
        // Skip if we're currently dragging
        if (this.dragState.dragging) {
            return;
        }

        const isOverThisNode = pickedNodeId === this.node.id;

        // Tell the session which node is under the pointer, for `{ match: "hover" }` layers.
        // Asked on every move over the node, not only on arrival, because the pointer can
        // leave the canvas and come back onto the same node without this node seeing it go.
        const selection = this.getContext().getSelectionManager?.();
        if (isOverThisNode && selection && !selection.isHovered(this.node.id)) {
            selection.hover(this.node.id, drawn ?? this.drawnNow());
        }

        // Emit node-hover when entering the node (not when already hovering)
        if (isOverThisNode && !this.isHovered) {
            this.isHovered = true;
            this.roster.hovered.add(this);
            this.node.shaderStateChanged("hovered", true);

            // THE TOOLTIP IS DRAWN HERE, and this is the only moment it can be. A tooltip is
            // an answer to pointing at something, so no style pass knows when to draw one:
            // the paint records what this node's tooltip should say and the pointer arriving
            // is what puts it on screen. The channel has been published as `renderable` and
            // documented as "the words to show on hover" since before there were channels,
            // and until this line nothing drew one in any version of the package.
            this.node.showTooltip();

            const context = this.getContext();
            const eventManager = context.getEventManager?.();
            if (eventManager) {
                eventManager.emitNodeEvent("node-hover", {
                    node: this.node,
                    nodeId: this.node.id,
                    data: this.node.data,
                });
            }

            // The scene hears the pointer only while it is over the canvas, so leaving the
            // canvas -- for a panel, a menu, another window -- is heard here or never.
            this.pointerArea()?.addEventListener("pointerleave", this.endHover);
        } else if (!isOverThisNode && this.isHovered) {
            this.endHover();
        }
    }

    /**
     * Where this node is drawn now, with the radius hover picks it within: on a batch, never under
     * the radius the node ID target keeps a small row at its own depth within.
     * @returns The place, or undefined when the graph cannot say.
     */
    private drawnNow(): HoverDrawn | undefined {
        const screen = this.getContext().nodeScreenPosition?.(this.node.id);
        if (screen === undefined) {
            return undefined;
        }

        const least = drawnByBatch(this.node) ? HOVER_RADIUS_PX * this.scene.getEngine().getHardwareScalingLevel() : 0;
        return { x: screen.x, y: screen.y, radius: Math.max(screen.radius, least) };
    }

    /**
     * The element the scene takes pointer events from.
     * @returns The canvas, or null when the engine has none (a headless engine).
     */
    private pointerArea(): HTMLElement | null {
        const engine = this.scene.getEngine();
        return engine.getInputElement() ?? engine.getRenderingCanvas();
    }

    /**
     * The pointer left this node, or the canvas: the tooltip goes and the node is no longer
     * hovered, so the next arrival on it starts a hover again.
     */
    private readonly endHover = (): void => {
        this.pointerArea()?.removeEventListener("pointerleave", this.endHover);
        this.roster.hovered.delete(this);
        if (!this.isHovered) {
            return;
        }

        this.isHovered = false;
        this.node.shaderStateChanged("hovered", false);
        this.node.hideTooltip();
        this.getContext().getSelectionManager?.()?.leave(this.node.id);
    };

    /**
     * Whether the pointer placed the node, which is what `pinOnDrag` pins for.
     * @returns True for a real drag; false for a click, however the hand shook during it.
     */
    private placedByPointer(): boolean {
        // A mouse press carries click state, and moving under the click tolerance is a click the
        // hand shook through, not a placement. XR and direct callers have no click state; for
        // them any move counts.
        return this.clickState === null ? this.dragState.moved : this.clickState.hasMoved;
    }

    /**
     * Check if the current pointer interaction qualifies as a click.
     * A click is defined as a short duration interaction with minimal movement.
     * @param pointerUpTime - When the pointer went up, from {@link pointerEventTime}.
     * @returns True if the interaction qualifies as a click
     */
    private isClick(pointerUpTime: number): boolean {
        if (!this.clickState) {
            return false;
        }

        const duration = pointerUpTime - this.clickState.pointerDownTime;
        return duration < CLICK_MAX_DURATION_MS && !this.clickState.hasMoved;
    }

    /**
     * Handle a click on this node - select it (Shift-click, and Ctrl-click or Cmd-click, add it to
     * the selection, or take it out) and emit node-click event.
     */
    private handleClick(): void {
        const context = this.getContext();
        // Shift, Ctrl or Cmd adds the node to the selection, or takes it out when it is already in;
        // a plain click replaces it. XR's select() has no pointer event, so it always replaces.
        const selectionManager = context.getSelectionManager?.();
        // A right-click is a request for a menu about the selection, so on a node already in it
        // the selection stays whole; on any other node it selects that node, as a click does.
        const secondary = this.clickState?.pointerEvent?.button === 2;
        if (selectionManager && !(secondary && selectionManager.isSelected(this.node))) {
            selectionManager.byInput("click", () => {
                const pointer = this.clickState?.pointerEvent;
                const multi = pointer?.shiftKey === true || pointer?.ctrlKey === true || pointer?.metaKey === true;
                if (multi && !secondary) {
                    selectionManager.toggle(this.node);
                } else {
                    selectionManager.select(this.node);
                }
            });
        }

        // A click does NOT pin. `pinOnDrag` means what it says: a node is fixed because the user
        // placed it, and placing is dragging. Pinning here as well made every node a reader merely
        // clicked on permanently fixed -- nothing in the element releases a pin, so a session spent
        // inspecting nodes ended with the layout frozen one node at a time, and the reader had no
        // way to tell which nodes were stuck or why. It was done to stop the layout drifting under
        // the selection styling; a moving node keeps its own highlight, so what that bought was a
        // still node, at the price of a pin the reader never asked for.
        //
        // Emit node-click event
        const eventManager = context.getEventManager?.();
        if (eventManager && this.clickState?.pointerEvent) {
            eventManager.emitNodeEvent("node-click", {
                node: this.node,
                data: this.node.data,
                event: this.clickState.pointerEvent,
            });
        }

        // The click a pointer made expands the node it selected, whatever the release landed on
        // (issue #11354). XR's select() has no pointer event: its tap expands (clickNode).
        if (this.clickState?.pointerEvent) {
            expandOnClick(this.node);
        }
    }

    /**
     * Public API to select this node.
     * Called by XRInputHandler when user taps on a node without dragging.
     */
    public select(): void {
        this.handleClick();
    }

    private getWorldPositionFromRay(ray: Ray): Vector3 {
        // Strategy: Plane intersection parallel to camera view
        // This maintains predictable drag behavior
        const camera = this.scene.activeCamera;
        if (!camera) {
            return this.node.drawnPosition.clone();
        }

        const nodePosition = this.node.drawnPosition;

        // Use stored plane normal from drag start if available
        // Otherwise fall back to current camera forward (for initial calculation)
        const cameraForward = camera.getForwardRay().direction;
        const planeNormal = this.dragState.dragPlaneNormal ?? cameraForward;

        // Calculate distance from camera to node along plane normal
        const cameraToNode = nodePosition.subtract(camera.position);
        const depth = Vector3.Dot(cameraToNode, planeNormal);

        // Create plane at node depth, with orientation from drag start
        const planePoint = camera.position.add(planeNormal.scale(depth));

        // Ray-plane intersection
        const denominator = Vector3.Dot(ray.direction, planeNormal);
        if (Math.abs(denominator) < 0.0001) {
            // Ray parallel to plane, return current position
            return this.node.drawnPosition.clone();
        }

        const t = Vector3.Dot(planePoint.subtract(ray.origin), planeNormal) / denominator;

        return ray.origin.add(ray.direction.scale(t));
    }

    private isXRMode(): boolean {
        // Check if we're in an XR session
        // The scene has an xrSession property when XR is active
        return inXR(this.scene);
    }

    private getContext(): GraphContext {
        // Check if parentGraph has GraphContext methods
        if ("getStyles" in this.node.parentGraph) {
            return this.node.parentGraph;
        }

        // Otherwise, it's a Graph instance which implements GraphContext
        return this.node.parentGraph;
    }

    /**
     * Cleans up event observers and releases resources.
     */
    public dispose(): void {
        // A node removed mid-drag: its drag records nothing more, and leaves nothing pending.
        this.gesture?.finish();
        this.gesture = null;
        if (this.pressed) {
            this.pressed = false;
            this.releaseCamera();
        }
        // Leaving the roster, not searching the scene's observers: see nodePointerRosterOf.
        this.roster.engaged.delete(this);

        // A node removed under the pointer is no longer hovered.
        this.endHover();
    }
}

/**
 * Manages node interaction behaviors including dragging and clicking.
 * This class uses static methods to provide utility functions for node behavior management.
 */
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- Static utility class pattern for node behavior management
export class NodeBehavior {
    /**
     * Add default interaction behaviors to a node
     * @param node - The graph node to add behaviors to
     * @param options - Configuration options for node behaviors
     */
    static addDefaultBehaviors(node: GraphNode, options: NodeBehaviorOptions = {}): void {
        // Set pinOnDrag config
        node.pinOnDrag = options.pinOnDrag ?? true;

        // The roster names the node; its handler is built when the pointer first reaches it
        // (`Node.dragHandler`), so a node never pointed at costs no handler. ONE HANDLER FOR THE
        // NODE'S LIFE, kept when a restyle rebuilds the mesh: it reads the node's drawn* accessors
        // whenever it acts, so it needs nothing from the new mesh, and it holds what the pointer is
        // in the middle of. Rebuilding it on every restyle dropped a hover without telling the
        // selection, so a Hovered layer kept painting a node the pointer had left.
        nodePointerRosterOf(node.drawnScene).byId.set(node.id, node);

        this.addClickBehavior(node);
    }

    /**
     * Add click behavior for node expansion: the scene's shared action manager, see
     * {@link nodeActionManagerOf}.
     * @param node - The graph node to add click behavior to
     */
    private static addClickBehavior(node: GraphNode): void {
        node.makeDrawnPickable(nodeActionManagerOf(this.getContext(node).getScene()));
    }

    /**
     * Helper to get GraphContext from a Node
     * @param node - The graph node to get context from
     * @returns The graph context for the node
     */
    private static getContext(node: GraphNode): GraphContext {
        // Check if parentGraph has GraphContext methods
        if ("getStyles" in node.parentGraph) {
            return node.parentGraph;
        }

        // Otherwise, it's a Graph instance which implements GraphContext
        return node.parentGraph;
    }
}
