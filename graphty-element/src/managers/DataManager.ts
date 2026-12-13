import type { AbstractActionManager, Node as SceneNode } from "@babylonjs/core";
import { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { TransformNode } from "@babylonjs/core/Meshes/transformNode.js";
import type { Scene } from "@babylonjs/core/scene.js";
import {
    type DerivedGraph,
    GraphFormatError,
    type GraphSnapshot,
    INVALID_INDEX,
    type U32,
} from "@graphty/graph-format";

import type { EdgeId } from "../catalog/types";
import type { AdHocData } from "../config";
import { createEdgeCounter, edgeCounterOf, edgeIdOf, EdgeIdRows } from "../data/edgeIdentity";
import { EdgeSetLog } from "../data/edgeSetLog";
import { GraphStore } from "../data/GraphStore";
import { GROUPS_VALUE, groupsOf, type NodeGroup, RANK_SETS_VALUE, type RankSet, rankSetsOf } from "../data/groups";
import { readonlyPositions, WRITABLE_LANE } from "../data/lane";
import { otherIdSpelling } from "../data/nodeIdSpelling";
import type { ElementPositions } from "../data/positions";
import type { ImportReport, LoadReport } from "../data/report";
import { RowEdges, RowIdRecords } from "../data/RowMap";
import { adoptEdgeRecord, Edge, edgeBuildSerial, placeEdgeRow, setEdgeBuildSerial } from "../Edge";
import { GraphtyError } from "../errors/GraphtyError";
import { type EdgeRow, type LayoutEngine, layoutEngineInternals } from "../layout/LayoutEngine";
import { isEdgeLineBatchMesh } from "../meshes/EdgeLineBatch";
import { EdgeShaderDrawing } from "../meshes/EdgeShaderDrawing";
import { disposeSwappedTogether, whileListsSetAside } from "../meshes/handOverTogether";
import { disposeLabelsTogether } from "../meshes/LabelBatch";
import { MeshCache } from "../meshes/MeshCache";
import { NodeShaderDrawing } from "../meshes/NodeShaderDrawing";
import { LabelAnchor } from "../meshes/NodeShapeGeometry";
import { armPoolReserve, clearPoolReserve } from "../meshes/poolReserve";
import { SupportPoints } from "../meshes/supportPoints";
import {
    adoptNodeRecord,
    Node,
    NodeIdType,
    nodeRebuildsFor,
    nodeResizedFrom,
    placeNodeRow,
    releaseNodeMesh,
} from "../Node";
import { inputCountersOf } from "../session/attributes";
import { legacyScopeOf } from "../session/commands/algo";
import {
    addsRows,
    type DataImportCommand,
    type DataMutation,
    replaceEdgesCommand,
    replaceNodesCommand,
} from "../session/commands/data";
import type { FreezeFollower, LaneStore } from "../session/GraphSession";
import { fullDetailOverBudget } from "../session/limits";
import { loadLineOf, supersededError } from "../session/loadLine";
import type { SessionCommand } from "../session/planning";
import type { Dispatcher, UndoableContext } from "../session/project/Dispatcher";
import type { Draft } from "../session/project/draft";
import { forEachEdgeOfKey, GraphOps, type GraphWriter } from "../session/project/graphOps";
import {
    type AddEdgesOptions,
    type Ceilings,
    Ingest,
    type IngestHost,
    isStorableId,
    type StoredEdge,
} from "../session/project/ingest";
import { fromColumns } from "../session/project/recordMap";
import type { GraphSlice } from "../session/project/state";
import { readonlyMapView } from "../session/sealed";
import type { ProgressChange } from "../session/shared";
import type { ImportOutcome } from "../session/styles/fileStyles/apply";
import type { DirectionProvenance, HistoryCause, ReadonlyElementPositions } from "../session/types";
import type { Styles } from "../Styles";
import { pushAll } from "../utils/pushAll";
import type { EventManager } from "./EventManager";
import type { GraphContext } from "./GraphContext";
import type { Manager } from "./interfaces";
import { loadSlicer } from "./loadFrames";
import { RowRenumbering } from "./RowRenumbering";
import { bootstrapEdgePaint, bootstrapNodePaint, type EdgePaint, type NodePaint } from "./StylePainter";

/** The graph value a plugin algorithm's graph-level results are kept under. */
const GRAPH_RESULTS = "graphResults";
/** Torn-down `Edge`s the filing queue may hold beyond twice the live ones before it is swept of them. */
const DEAD_QUEUE_SLACK = 1024;

/**
 * Kept for a row whose record the graph slice holds as columns (row-renderer.md 4.6, "Records into
 * columns"), so this manager holds no second reference to it and reads it from the slice when needed.
 */
const IN_SLICE: Record<string | number, unknown> = Object.freeze({});

export type { AddEdgesOptions } from "../session/project/ingest";

/** Where an edge is drawn among the edges joining the same two nodes: see `DataManager.drawnBundle`. */
export interface EdgeBundle {
    /** Its place in the bundle, from zero. */
    readonly rank: number;
    /** How many edges the bundle holds. */
    readonly count: number;
    /** The source node of the bundle's first edge, whose direction the fan is measured from. */
    readonly firstSource: NodeIdType;
    /**
     * Every edge of the bundle, in bundle order: its `Edge`, or, under "batched", the row of an edge stored with none,
     * which a row line draws straight and so never fans.
     */
    readonly members: readonly (Edge | number)[];
}

/**
 * Dispose the given nodes and edges -- `teardown` does that -- at a cost in proportion to them,
 * not to the scene they leave.
 *
 * Babylon takes each disposed mesh and action manager out of a scene-wide list
 * with `indexOf` and `splice`, and checks whether an action manager is still owned by walking
 * `scene.meshes`. Disposing k elements one at a time out of a scene of N costs k x N: about 20 s
 * for a clear at the 50,000-node render ceiling (issue #543), and quadratic for removing half a
 * graph (issue #2732). So, before `teardown` runs, everything the elements are about to dispose
 * is taken out of those lists in one pass over each: their meshes out of `scene.meshes` and their
 * parent's children, and each mesh's action manager out of `scene.actionManagers`. (A node's
 * pointer callbacks leave a set of their own in constant time; see `nodePointerRosterOf`.)
 * While `teardown` runs, the survivors are set aside and
 * the two scene lists are empty, so every search a dispose makes finds nothing at once; Babylon
 * still runs the rest of its dispose, including the `onMeshRemovedObservable` notification and
 * the scene root-node bookkeeping. Afterwards the survivors go back in their order, less any that
 * `teardown` disposed, followed by anything it added.
 *
 * An action manager a surviving mesh shares is unhooked from the doomed mesh first, so the
 * doomed mesh's dispose, finding no other owner in the emptied list, does not dispose it.
 *
 * No frame runs during `teardown`: it is synchronous.
 *
 * ONLY MESHES THE CALLER IS ABOUT TO DISPOSE may be passed: a live mesh dropped here would stay
 * alive and simply stop being drawn. Each element's own mesh and everything parented to it (a
 * node's label plane) are collected; those are what `Node.dispose` and `Edge.dispose` free. A
 * shared batch an edge's line or arrowhead is a slot in is never collected, because it still draws
 * the edges that stay. A mesh not collected -- a batch, a tooltip, a halo, a patterned line's
 * segments -- is still freed correctly by its own dispose, and cheaply while the lists are empty.
 * @param nodes - The nodes `teardown` disposes.
 * @param edges - The edges `teardown` disposes.
 * @param teardown - Disposes them.
 * @param keep - Meshes of those nodes that `teardown` keeps, losing only what hangs from them (a
 *     2D/3D switch, `keepNodeMeshForDimension`): they stay in the scene lists where they were.
 * @returns What `teardown` returns.
 */
export function disposeReleased<T>(
    nodes: Iterable<Node>,
    edges: Iterable<Edge>,
    teardown: () => T,
    keep?: ReadonlySet<AbstractMesh>,
): T {
    // The labels go together too, after the lists below are restored: see LabelBatch (issue #2804).
    return disposeLabelsTogether(() => setAsideAndDispose(nodes, edges, teardown, keep));
}

/**
 * The body of {@link disposeReleased}, inside its label batch.
 * @param nodes - The nodes `teardown` disposes.
 * @param edges - The edges `teardown` disposes.
 * @param teardown - Disposes them.
 * @param keep - The meshes it keeps.
 * @returns What `teardown` returns.
 */
function setAsideAndDispose<T>(
    nodes: Iterable<Node>,
    edges: Iterable<Edge>,
    teardown: () => T,
    keep?: ReadonlySet<AbstractMesh>,
): T {
    const doomed = new Set<TransformNode>();
    collectDoomed(nodes, edges, doomed);
    for (const mesh of keep ?? []) {
        doomed.delete(mesh);
    }

    // Only the parents that are not going themselves: a label's node mesh is, and its child list
    // is a handful long anyway.
    const parents = new Set<SceneNode>();
    let scene: Scene | undefined;
    for (const mesh of doomed) {
        scene ??= mesh.getScene();
        const { parent } = mesh;
        if (parent !== null && !doomed.has(parent as TransformNode)) {
            parents.add(parent);
        }
    }

    if (scene === undefined) {
        return teardown();
    }

    dropAll(scene.meshes, doomed);
    const managers = unownedManagers(scene, doomed);

    // Read through a plain shape: `Scene` declares this list itself, undeprecated, but also inherits
    // the deprecation `IAssetContainer` puts on it for asset containers, and lint sees only that.
    const { actionManagers } = scene as { actionManagers: AbstractActionManager[] };
    dropAll(actionManagers, managers);

    // A disposed mesh leaves its parent by an `indexOf` over the parent's child list, and every
    // node mesh shares one parent, the graph root: that list is set aside too (issues #2733, #2749).
    const families: [SceneNode, SceneNode[], SceneNode[]][] = [];
    for (const parent of parents) {
        // Babylon has no public way to edit a node's child list in place; `getChildren()` copies it.
        const children = (parent as unknown as { _children: SceneNode[] | null })._children;
        if (children) {
            dropAll(children, doomed);
            families.push([parent, children, children.splice(0)]);
        }
    }

    const meshes = scene.meshes.splice(0);
    const owned = actionManagers.splice(0);
    // Each dispose also frees the rendering groups, a visit to every texture (one per label): setting the
    // block frees them once, and nothing is drawn until it lifts (issue #10018).
    const blocked = scene.blockfreeActiveMeshesAndRenderingGroups;
    scene.blockfreeActiveMeshesAndRenderingGroups = true;
    try {
        return whileListsSetAside(teardown);
    } finally {
        scene.blockfreeActiveMeshesAndRenderingGroups = blocked;
        restore(scene.meshes, meshes, (mesh) => !mesh.isDisposed());
        restore(actionManagers, owned, () => true);
        for (const [parent, children, kept] of families) {
            restore(children, kept, (child) => child.parent === parent && !child.isDisposed());
        }
    }
}

/**
 * The action managers the doomed meshes take with them: an action manager goes with its mesh only when no mesh that
 * stays uses it (AbstractMesh.dispose). One a surviving mesh shares is unhooked from the doomed mesh instead.
 * @param scene - The scene, its meshes already less the doomed.
 * @param doomed - What is about to be disposed.
 * @returns The managers to drop from the scene's list.
 */
function unownedManagers(scene: Scene, doomed: ReadonlySet<TransformNode>): Set<AbstractActionManager> {
    const kept = new Set(scene.meshes.map((mesh) => mesh.actionManager));
    const managers = new Set<AbstractActionManager>();
    for (const mesh of doomed) {
        // a batched row's label anchor is no mesh and has no action manager
        const manager = mesh instanceof AbstractMesh ? mesh.actionManager : null;
        if (manager && kept.has(manager)) {
            (mesh as AbstractMesh).actionManager = null;
        } else if (manager?.disposeWhenUnowned) {
            managers.add(manager);
        }
    }

    return managers;
}

/**
 * Release, in one teardown, the meshes of the nodes whose new paint rebuilds them.
 * @param painted - Each node and the paint it is about to take.
 * @returns The nodes whose mesh was released.
 */
export function releaseRebuiltMeshes(painted: readonly [Node, NodePaint][]): Node[] {
    const rebuilt = painted.filter(([node, paint]) => nodeRebuildsFor(node, paint)).map(([node]) => node);
    if (rebuilt.length === 0) {
        return rebuilt;
    }

    disposeReleased(rebuilt, [], () => {
        for (const node of rebuilt) {
            releaseNodeMesh(node);
        }
    });
    return rebuilt;
}

/**
 * Put the survivors a teardown set aside back into a list it emptied, ahead of anything it added.
 * @param list - The list.
 * @param survivors - What was in it before.
 * @param alive - Whether a survivor is still alive.
 */
function restore<T>(list: T[], survivors: readonly T[], alive: (item: T) => boolean): void {
    const added = list.splice(0);
    for (const item of survivors) {
        if (alive(item)) {
            list.push(item);
        }
    }

    for (const item of added) {
        list.push(item);
    }
}

/**
 * Collect what {@link disposeReleased} drops: each element's own live mesh and everything
 * parented to it.
 * @param nodes - The nodes about to be disposed.
 * @param edges - The edges about to be disposed.
 * @param doomed - Receives the meshes.
 */
function collectDoomed(nodes: Iterable<Node>, edges: Iterable<Edge>, doomed: Set<TransformNode>): void {
    // Anything that is not a live Babylon mesh is skipped: a patterned line, whose segments go by
    // their own dispose. A batched row's label anchor is no mesh but hangs from the graph root like one, its label
    // plane under it, so it goes the same way (issue #10978).
    const add = (mesh: unknown): void => {
        if ((mesh instanceof AbstractMesh || mesh instanceof LabelAnchor) && !mesh.isDisposed()) {
            doomed.add(mesh);
            for (const child of mesh.getChildMeshes(false)) {
                doomed.add(child);
            }
        }
    };
    for (const node of nodes) {
        add(node.teardownMesh);
    }

    for (const edge of edges) {
        // A line drawn as a slot in a shared batch (instanced, or one plain mesh on a software
        // renderer) points `edge.mesh` at the batch, which still draws every other edge in it: the batch disposes itself with its last slot. Arrowheads
        // are always such slots (ArrowCap), so they own no mesh here.
        // An edge that has drawn nothing yet has no line to collect, and reading `mesh` would build one.
        const mesh = edge.builtMesh;
        if (!(mesh instanceof AbstractMesh && (mesh.hasThinInstances || isEdgeLineBatchMesh(mesh)))) {
            add(mesh);
        }
    }
}

/**
 * Remove every member of a set from an array in place, keeping the order of what stays.
 * @param list - The array.
 * @param doomed - What to remove.
 */
function dropAll(list: unknown[], doomed: ReadonlySet<unknown>): void {
    let kept = 0;
    for (const item of list) {
        if (!doomed.has(item)) {
            list[kept++] = item;
        }
    }

    list.length = kept;
}

/**
 * Paint `Node`s just built for rows a batch drew with no `Node`, releasing every mesh the paint
 * rebuilds in one teardown: `disposeReleased` passes over every scene list whatever it is handed,
 * so one call per node made building N rows cost N times the scene (issue #9184).
 * @param painted - Each new `Node` and its paint.
 */
function paintBuilt(painted: readonly [Node, NodePaint][]): void {
    releaseRebuiltMeshes(painted);
    for (const [node, paint] of painted) {
        node.applySessionPaint(paint);
        // and at its place, which a frame's update would otherwise write only at the next frame
        node.update();
    }
}

/** One pending edge: in the store already, waiting for both endpoints to have a render object. */
interface PendingEdge {
    /** The raw edge record. */
    record: Record<string | number, unknown>;
    /**
     * The endpoint ids `addEdges` already resolved.
     *
     * Held rather than re-resolved because the same record used to be resolved against the same
     * configured paths in three separate places, which meant a deferred edge could resolve
     * differently from an immediate one and nothing would say so.
     */
    readonly sourceId: NodeIdType;
    /** The target endpoint id `addEdges` already resolved. */
    readonly targetId: NodeIdType;
    /** The edge's index in the builder, walked through every `edgeRemap` until the Edge is built. */
    edgeIndex: number;
    /** The counter the store stamped into this edge's id column; becomes `Edge.id`. */
    readonly edgeId: number;
}

/**
 * A data manager as its own session reads it: every store member, with the writable lane under
 * `positions`, which the session's dispatcher writes when it places, pins or restores nodes. No
 * entry point exports it; the manager's own `positions` is read-only.
 * @param manager - The data manager.
 * @returns The store the session is handed.
 */
export function laneStoreOf(manager: DataManager): LaneStore {
    return {
        getSnapshot: () => manager.getSnapshot(),
        undirected: (snapshot) => manager.undirected(snapshot),
        get positions() {
            return manager[WRITABLE_LANE];
        },
        get seededNodeCount() {
            return manager.seededNodeCount;
        },
        partialSeeds: () => dataManagerInternals.partialSeeds(manager),
        get directionSettledBy() {
            return manager.directionSettledBy;
        },
        get lastImport() {
            return manager.lastImport;
        },
        get stale() {
            return manager.snapshotStale;
        },
        get holdsNoRows() {
            return manager.holdsNoRows;
        },
        get inputs() {
            return inputCountersOf(manager);
        },
        followRenumbering: (follower) => dataManagerInternals.followRenumbering(manager, follower),
        get renumberCount() {
            return dataManagerInternals.renumberCount(manager);
        },
        get lastRenumbering() {
            return dataManagerInternals.lastRenumbering(manager);
        },
        releaseIdle: () => {
            dataManagerInternals.releaseIdle(manager);
        },
    };
}

/**
 * An edge the graph already holds between one ordered pair, whether or not its render object has
 * been built yet.
 *
 * A repeat policy has to be able to reach both: an edge whose endpoints have not arrived is in the
 * store, so a `sum` that ignored it would lose a weight, and a `first` that ignored it would
 * create the second edge it exists to prevent.
 */
interface ExistingEdge {
    /** The edge's index in the builder. */
    readonly edgeIndex: number;
    /** The render object, or null while it is still pending or stored with none (`storeUnbuiltEdge`). */
    readonly edge: Edge | null;
    /** The pending entry, or null once the render object exists or the edge is stored with none. */
    readonly pending: PendingEdge | null;
}

/**
 * A standalone renderer test's reach into a data manager's collections: registering a render
 * object it built by hand, as ingest would have. No entry point exports it; the collections are
 * read-only to everything else, and nodes and edges arrive through the data doors.
 */
export const dataManagerInternals = {} as {
    /** The styles the manager reads now; see `DataManager.updateStyles`. */
    styles(manager: DataManager): Styles;
    /** The load id each data source's configuration was read under; see `DataManager.loadIds`. */
    loadIds(manager: DataManager): WeakMap<object, number>;
    /** Register a node under its id. */
    adoptNode(manager: DataManager, node: Node): void;
    /** Register an edge under its id, its endpoint pair and, when it has one, its row. */
    adoptEdge(manager: DataManager, edge: Edge): void;
    /** Free the meshes of removed nodes still waiting for the end of their run; see `releaseLater`. */
    flushReleasing(manager: DataManager): void;
    /** Deliver every renumbering freeze of this manager's stores to `follower`; see `laneStoreOf`. */
    followRenumbering(manager: DataManager, follower: FreezeFollower): () => void;
    /** How many freezes renumbered rows; see `GraphStore.renumberCount`. */
    renumberCount(manager: DataManager): number;
    /** Let the store's builder go while nothing writes the graph; see `GraphStore.releaseIdle`. */
    releaseIdle(manager: DataManager): void;
    /** The last of them and its remaps; see `GraphStore.lastRenumbering`. */
    lastRenumbering(manager: DataManager): GraphStore["lastRenumbering"];
    /** Data that placed some nodes and not others; see `GraphStore.partialSeeds`. */
    partialSeeds(manager: DataManager): ReturnType<GraphStore["partialSeeds"]>;
    /**
     * Settles once the edit a data door dispatched last has landed, been canceled or failed (a
     * failure is published as a graph error): at once unless it waited in the load line.
     */
    lastEdit(manager: DataManager): Promise<void>;
    /**
     * How many `Node` render objects this manager has built, ever: the count the lazy-node stage
     * of design/rendering/row-renderer.md drives toward zero under `"batched"`.
     */
    nodesBuilt(manager: DataManager): number;
    /** How many nodes the graph holds once the write being stored is in; see `DataManager.nodesOnceStored`. */
    nodesOnceStored(manager: DataManager): number;
    /**
     * How many `Edge` render objects this manager has built, ever: the count the lazy-edge stage
     * of design/rendering/row-renderer.md drives toward zero under `"batched"`.
     */
    edgesBuilt(manager: DataManager): number;
    /** How many `Node`s exist now: built and not yet removed or cleared (what `limits.objectRows` caps). */
    nodesLive(manager: DataManager): number;
    /** How many `Edge`s exist now: built and not yet removed or cleared (what `limits.objectEdges` caps). */
    edgesLive(manager: DataManager): number;
    /** The `Edge`s built so far by id, building none: what a check of the drawn edges walks. */
    builtEdges(manager: DataManager): ReadonlyMap<string, Edge>;
    /**
     * An edge's row (the index the style painter paints it at) and its two ends' node rows, building no `Edge`;
     * undefined for an id not held.
     */
    edgeRowOf(manager: DataManager, id: EdgeId): { row: number; ends: readonly [number, number] } | undefined;
    /** A stored node id's row in the store, read with no `Node`; `INVALID_INDEX` for an id it does not hold. */
    rowOf(manager: DataManager, id: NodeIdType): number;
    /** Run work that changes no setting with the store's direction setting read once; see `GraphStore.withSettingHeld`. */
    withSettingHeld(manager: DataManager, work: () => void): void;
    /** The `Node` built for a row, building none; undefined when the row has none. */
    builtNodeAtRow(manager: DataManager, row: number): Node | undefined;
    /** The `Node`s built so far, walked without building one for a row that has none. */
    builtNodes(manager: DataManager): IterableIterator<Node>;
    /** The rows stored with no `Node` yet (see `LazyView`), by row number. */
    unbuiltRows(manager: DataManager): number[];
    /** How many source nodes ingest's duplicate-pair index holds now (0 when it holds none). */
    pairIndexSources(manager: DataManager): number;
    /**
     * How much of {@link DataManager.nodeVersion} came from building the `Node` of a row already
     * drawn with no `Node`: the set of rows did not change, so the applied view masks still hold.
     */
    lateNodeVersions(manager: DataManager): number;
    /** The record keys of the elements built or stored whose rows no pass has painted since (see `drawHeld`). */
    unpaintedKeys(manager: DataManager): string[];
    /**
     * A stored node's id as the graph spells it, either spelling accepted, building no `Node`;
     * undefined for an id it does not hold.
     */
    storedIdOf(manager: DataManager, id: NodeIdType): NodeIdType | undefined;
    /** A node's `Node` if one was built, building none. */
    builtNode(manager: DataManager, id: NodeIdType): Node | undefined;
    /** See `DataManager.incidentEdgeIds`, by id, so a row with no `Node` is not given one. */
    incidentEdgeIds(manager: DataManager, id: NodeIdType): EdgeId[];
    /** The built `Edge`s at a node, building none. */
    builtEdgesAt(manager: DataManager, id: NodeIdType): Iterable<Edge>;
    /**
     * How many built `Edge`s {@link builtEdgesAt} has looked at, ever: the edges of the stored nodes asked about, never
     * every built edge (issue #10028).
     */
    edgesWalkedByEnd(manager: DataManager): number;
    /**
     * The edges at a node row, building nothing: its built `Edge`s and the rows of every live edge attached to it,
     * read from the store's incidence lists, so O(degree).
     */
    edgesAtRow(manager: DataManager, row: number): { built: Iterable<Edge>; rows: number[] };
    /** The id of a row stored with no `Node` yet, or undefined when a `Node` draws it or none is stored there. */
    unbuiltAt(manager: DataManager, index: number): NodeIdType | undefined;
    /** How many rows are stored with no `Node` yet: 0 on the `"objects"` path, where every row has its `Node`. */
    unbuiltCount(manager: DataManager): number;
    /** The record of a row stored with no `Node` yet, or undefined when a `Node` draws it or none is stored there. */
    unbuiltRecord(manager: DataManager, index: number): Record<string | number, unknown> | undefined;
    /**
     * Build the `Node` of a row stored with no `Node` yet, and hand it back. `paintedNow` says the caller paints the
     * row on this frame (a repaint batch that took it), so it is not queued to be painted again; `paint` is the row's
     * paint that caller already read, so it is not built again.
     */
    buildRow(manager: DataManager, id: NodeIdType, paintedNow?: boolean, paint?: NodePaint): Node | undefined;
    /**
     * Run work that builds many rows' `Node`s (`buildRow`), and release the meshes their paint
     * rebuilds in one teardown when it ends, not one per row (issue #9184). Each `Node` is painted
     * when the work returns.
     */
    buildRowsTogether<T>(manager: DataManager, work: () => T): T;
    /**
     * Inside {@link buildRowsTogether}: paint the rows built so far now, rather than when the work returns, so a
     * caller that watches the clock sees what their paint cost. What their paint lets go is still disposed together.
     */
    paintBuiltSoFar(manager: DataManager): void;
    /** Build the `Node` of every row stored with no `Node` yet, then the `Edge` of every edge stored with none. */
    buildAll(manager: DataManager): void;
    /**
     * Every node as an array, building none until its element is read (see `Graph.getNodes`), in
     * the order `nodes` walks them.
     */
    nodeList(manager: DataManager): Node[];
    /** Every edge as an array, building none until its element is read, as {@link nodeList} does for nodes. */
    edgeList(manager: DataManager): Edge[];
    /**
     * How the current layout engine is handed a row stored with no `Node`: a function given the
     * ids of each arrival's such rows (a no-op for an engine that reads every row of the
     * snapshot), or null for an engine that lays out only `Node`s, for which every row gets one.
     */
    setLayoutRows(manager: DataManager, rows: ((ids: readonly NodeIdType[]) => void) | null): void;
    /**
     * Store each edge whose ends are stored with no `Edge`, building one only when the edge maps
     * are read (true), never (false). Until set, the element decides: on under `"batched"` with row
     * lines to draw such an edge, off otherwise.
     */
    storeEdgesUnbuilt(manager: DataManager, on: boolean): void;
    /**
     * The rows of the two ends of an edge stored with no `Edge`, or undefined when an `Edge` draws
     * the row or none is stored there.
     */
    unbuiltEdgeEnds(manager: DataManager, row: number): readonly [number, number] | undefined;
    /**
     * How many edges join two node rows, in either direction, read from the store with no object built: a curve in a
     * bundle of more than one fans (`Edge.fanOf`).
     */
    edgesJoining(manager: DataManager, u: number, v: number): number;
    /** The id of an edge stored with no `Edge`, building none; undefined when an `Edge` draws the row or none is stored there. */
    unbuiltEdgeId(manager: DataManager, row: number): EdgeId | undefined;
    /**
     * Build the `Edge` of an edge row stored with no `Edge` yet, and hand it back; its paint is queued
     * unless the caller paints it now (`paintingNow`).
     */
    buildEdgeAt(manager: DataManager, row: number, paintingNow?: boolean): Edge | undefined;
    /**
     * How the current layout engine is handed an edge stored with no `Edge`: d3 and ngraph take its
     * edge row and let it go again (a no-op for an engine that reads every edge of the snapshot), or
     * null for an engine that lays out only `Edge`s, for which every edge gets one.
     */
    setLayoutEdgeRows(manager: DataManager, rows: LayoutEdgeRows | null): void;
    /**
     * The edge rows of the edges stored with no `Edge` (each one's id and its two node ids), only
     * those whose row `keep` keeps when it is given.
     */
    unbuiltEdgeRows(manager: DataManager, keep?: (row: number) => boolean): EdgeRow[];
    /**
     * Each edge stored with no `Edge`, its row and its two node ids, with no object or id string made per edge:
     * what a walk that only needs the ends reads instead of {@link unbuiltEdgeRows}.
     */
    forEachUnbuiltEdgeEnds(
        manager: DataManager,
        visit: (row: number, sourceId: NodeIdType, targetId: NodeIdType) => void,
    ): void;
};

/** How a layout engine takes and lets go of the edges stored with no `Edge`. See `dataManagerInternals.setLayoutEdgeRows`. */
export interface LayoutEdgeRows {
    add(rows: readonly EdgeRow[]): void;
    remove(keys: Iterable<string>): void;
    /**
     * Hand an `Edge` built late the place its row already has in the layout, without unsettling it.
     * @returns False when the engine must be handed the `Edge` as a new edge instead.
     */
    adopt(key: string, e: Edge): boolean;
}

/** No layout engine yet, or one that reads the snapshot: an edge stored with no `Edge` needs no hand-over. */
export const noLayoutEdgeRows: LayoutEdgeRows = {
    add: () => undefined,
    remove: () => undefined,
    adopt: () => false,
};

/**
 * The edge row a layout engine is handed for an edge stored with no `Edge`.
 * @param stored - The edge.
 * @returns Its id and its two node ids.
 */
function edgeRowOf(stored: StoredEdge): EdgeRow {
    return { key: edgeIdOf(stored.edgeId), source: stored.sourceId, target: stored.targetId };
}

/** No layout engine yet: a row stored with no `Node` needs no hand-over. */
function noLayoutRows(): void {
    // Nothing to hand over.
}

/** A row with no `Node` that a reconcile keeps on another row. */
interface UnbuiltMove {
    readonly id: NodeIdType;
    readonly record: Record<string | number, unknown>;
    readonly from: number;
    readonly to: number;
}

/** The rows stored with no render object yet, as a {@link LazyView} reads them. */
interface UnbuiltRows<K, V> {
    has(id: K): boolean;
    count(): number;
    /** Their ids, as a fresh array. */
    ids(): K[];
    build(id: K): V | undefined;
    /** Run a walk that builds many rows, when building them together is cheaper than one by one. */
    together?<T>(work: () => T): T;
}

/**
 * An array of `built` followed by one element per id in `ids`, each made by `make` the first time it
 * is read (by index, a walk, an array method or a property check) and kept in the array after.
 * @param built - The elements there already.
 * @param ids - The ids of the elements made on demand, in order after `built`.
 * @param make - Makes an id's element; undefined for an id gone since.
 * @returns The array.
 */
function lazyArray<K, V>(built: V[], ids: readonly K[], make: (id: K) => V | undefined): V[] {
    const offset = built.length;
    const target = built;
    target.length = offset + ids.length;
    const fill = (key: string | symbol): void => {
        if (typeof key !== "string") {
            return;
        }

        const index = Number(key);
        if (Number.isInteger(index) && index >= offset && index < offset + ids.length && !Object.hasOwn(target, key)) {
            // An id removed since the array was made reads as undefined, as it would after removal.
            target[index] = make(ids[index - offset]) as V;
        }
    };
    return new Proxy(target, {
        get(t, key, receiver) {
            fill(key);
            return Reflect.get(t, key, receiver) as unknown;
        },
        has(t, key) {
            fill(key);
            return Reflect.has(t, key);
        },
        getOwnPropertyDescriptor(t, key) {
            fill(key);
            return Reflect.getOwnPropertyDescriptor(t, key);
        },
    });
}

/**
 * One key for a pair of node ids, the same either way round.
 * @param a - One id.
 * @param b - The other.
 * @returns The key.
 */
function pairKey(a: NodeIdType, b: NodeIdType): string {
    const x = `${typeof a}:${String(a)}`;
    const y = `${typeof b}:${String(b)}`;
    return x < y ? `${x}|${y}` : `${y}|${x}`;
}

/**
 * The rows of every edge joining two node rows in either direction (a self-loop's when they are one), read from a
 * snapshot's arcs.
 * @param snapshot - The snapshot.
 * @param u - One node's row.
 * @param v - The other's.
 * @returns The edge rows.
 */
function snapshotRowsBetween(snapshot: GraphSnapshot, u: number, v: number): Set<number> {
    const rows = new Set<number>();
    for (const [from, to] of [
        [u, v],
        [v, u],
    ]) {
        const [lo, hi] = snapshot.arcsBetween(from, to);
        for (let arc = lo; arc < hi; arc++) {
            rows.add(snapshot.arcToEdge[arc]);
        }
    }

    return rows;
}

/**
 * A map of render objects (`Node`s or `Edge`s) by id that also answers for the rows stored under
 * `"batched"` with no render object yet: it counts and finds them, and builds a row's object the
 * first time it is read, or every missing one when it is walked. The object is kept, so the same
 * one is handed out until removal. Internal walks that only want what is drawn as an object use
 * {@link LazyView.built}.
 */
class LazyView<K, V> extends Map<K, V> {
    #rows: UnbuiltRows<K, V> | null = null;

    /**
     * Answer for unbuilt rows too.
     * @param rows - The rows with no `Node` yet.
     * @returns This.
     */
    lazy(rows: UnbuiltRows<K, V>): this {
        this.#rows = rows;
        return this;
    }

    override get(id: K): V | undefined {
        return super.get(id) ?? (this.#rows?.has(id) === true ? this.#rows.build(id) : undefined);
    }

    override has(id: K): boolean {
        return super.has(id) || this.#rows?.has(id) === true;
    }

    override get size(): number {
        return super.size + (this.#rows?.count() ?? 0);
    }

    /**
     * An id's object if it was built, building none.
     * @param id - The id.
     * @returns Its object, or undefined.
     */
    builtOf(id: K): V | undefined {
        return super.get(id);
    }

    /**
     * The objects built so far, building none.
     * @returns They.
     */
    built(): MapIterator<V> {
        return super.values();
    }

    #builtView: ReadonlyMap<K, V> | undefined;

    /**
     * The objects built so far as a read-only map, building none: a live view, not a copy.
     * @returns It.
     */
    builtView(): ReadonlyMap<K, V> {
        const entries = (): MapIterator<[K, V]> => super.entries();
        const size = (): number => super.size;
        this.#builtView ??= readonlyMapView<K, V>({
            get size() {
                return size();
            },
            get: (id) => super.get(id),
            has: (id) => super.has(id),
            keys: () => super.keys(),
            values: () => super.values(),
            entries,
            forEach: (callback, thisArg) => {
                super.forEach(callback, thisArg);
            },
            [Symbol.iterator]: entries,
        });
        return this.#builtView;
    }

    #buildAll(): void {
        const rows = this.#rows;
        if (rows !== null) {
            const buildEach = (): void => {
                for (const id of rows.ids()) {
                    rows.build(id);
                }
            };
            if (rows.together) {
                rows.together(buildEach);
            } else {
                buildEach();
            }
        }
    }

    /**
     * Every id, building nothing: the built objects' ids, then the unbuilt rows' in row order, the
     * order a walk that built them would give.
     * @returns They.
     */
    override keys(): MapIterator<K> {
        const ids = this.#rows?.ids() ?? [];
        return ids.length === 0 ? super.keys() : [...super.keys(), ...ids].values();
    }

    /**
     * Every object as an array, building none now: an unbuilt row's object is built the first time
     * its element is read, so the array of a million rows stored with none costs its ids, not a
     * million objects. Walking the whole array still builds every one. The order is that of
     * {@link LazyView.values}.
     * @returns The array.
     */
    lazyValues(): V[] {
        const built = [...super.values()];
        const ids = this.#rows?.ids() ?? [];
        return ids.length === 0 ? built : lazyArray(built, ids, (id) => this.get(id));
    }

    override values(): MapIterator<V> {
        this.#buildAll();
        return super.values();
    }

    override entries(): MapIterator<[K, V]> {
        this.#buildAll();
        return super.entries();
    }

    override [Symbol.iterator](): MapIterator<[K, V]> {
        return this.entries();
    }

    override forEach(callback: (value: V, key: K, map: Map<K, V>) => void, thisArg?: unknown): void {
        this.#buildAll();
        super.forEach(callback, thisArg);
    }
}

/**
 * Manages all data operations for nodes and edges
 * Handles CRUD operations, caching, and data source loading
 *
 * THE AUTHORITATIVE COPY OF THE GRAPH IS THE STORE, NOT THE MESHES. `nodes` and `edges` hold the
 * render objects -- a `Node` builds a Babylon mesh in its constructor -- and they remain how the
 * scene is drawn. Alongside them this manager keeps ONE `GraphStore` for the life of the
 * graph: every record that arrives is pushed into its builder, and `getSnapshot()` hands out an
 * immutable graph-format snapshot of it. `Node.index` and `Edge.index` are that snapshot's dense
 * row numbers, so an id maps to a row without walking a map of meshes.
 *
 * The two copies are not always in step, and the direction of the discrepancy is deliberate:
 *
 * - An edge whose endpoints have not arrived is in the STORE already (the builder is
 *   `addMissingNodes: true`, so it materializes both endpoints) while its render object waits in
 *   `pendingEdges` for the `Node` objects it reads in its constructor. The snapshot is therefore
 *   the more complete of the two mid-load.
 * - A NODE whose configured id path yields something graph-format will not accept -- `null` from a
 *   record with no id key, most often -- gets a render object with `index === INVALID_INDEX` and no
 *   row in the store. The element has always drawn such a record; refusing it would be a new
 *   failure in the middle of a data load.
 *
 * An EDGE is the exception, and deliberately: one whose endpoint ids the store will not take is
 * REJECTED, counted in the import report, and never becomes a render object at all. An edge with
 * no store row could not be filtered -- the per-frame mask forces an unplaced edge visible -- so it
 * was permanently on screen with nothing able to hide it.
 */
export class DataManager implements Manager {
    // Node and edge collections: written only here, as commands add, remove and renumber rows.
    /**
     * Rows stored under `"batched"` with no `Node`, by row: the id and record each `Node` is built
     * from when one is asked for, in two arrays (no Map entry or object per row). The batches draw
     * them from their paint (`NodeBatches.paintRow`).
     */
    private readonly unbuilt = new RowIdRecords<NodeIdType, Record<string | number, unknown>>();
    /** The rows of {@link unbuilt} by id, so a removal finds its row once the store has let it go. */
    private readonly unbuiltIds = new Map<NodeIdType, number>();
    /** {@link unbuilt} as the node maps read it. */
    private readonly unbuiltRows: UnbuiltRows<NodeIdType, Node> = {
        has: (id) => this.unbuiltRowOf(id) !== INVALID_INDEX,
        count: () => this.unbuilt.size,
        ids: () => [...this.unbuilt.values()].map((row) => row.id),
        build: (id) => this.buildRow(id),
        together: (work) => this.buildRowsTogether(work),
    };
    private readonly nodeMap = new LazyView<NodeIdType, Node>().lazy(this.unbuiltRows);
    /**
     * Edges stored with no `Edge`, by row: what each `Edge` is built from when one is asked for.
     * Only while {@link storesWithoutEdge} says so.
     */
    private readonly unbuiltEdges = new RowEdges<NodeIdType, StoredEdge["record"]>();
    /** The rows of {@link unbuiltEdges} by edge id, held by the id's counter (no Map entry or id string per edge). */
    private readonly unbuiltEdgeIds = new EdgeIdRows();
    /**
     * Whether an edge whose ends are stored is stored with no `Edge` (`dataManagerInternals.storeEdgesUnbuilt`),
     * or null for {@link storesWithoutEdge} to decide.
     */
    private edgesUnbuilt: boolean | null = null;
    private readonly edgeMap = new LazyView<string, Edge>().lazy({
        has: (id) => this.unbuiltEdgeIds.has(id),
        count: () => this.unbuiltEdges.size,
        ids: () => [...this.unbuiltEdgeIds.keys()],
        build: (id) => this.buildEdgeRow(this.unbuiltEdgeIds.get(id) ?? INVALID_INDEX),
    });
    private edgeRows: (Edge | undefined)[] = [];

    /** The built `Edge`s at each node, filed under both ends; see {@link DataManager.dropRenderNodes}. */
    private readonly builtEdgesAt = new Map<NodeIdType, Set<Edge>>();
    /**
     * `Edge`s built since {@link builtEdgesAt} was last read, filed under their ends on the next read or
     * teardown: a restyle under "batched" builds half a million and reads none of them by end.
     */
    private unfiledEdges: Edge[] = [];

    /** The renumberings of the edge rows each `Edge` brings its row forward through; see {@link walkEdgeRemap}. */
    private readonly edgeRenumbering = new RowRenumbering();
    /** Who else holds rows by index (the session's selection), told after the render objects. */
    private readonly renumberFollowers = new Set<FreezeFollower>();
    /** See `dataManagerInternals.nodesBuilt`. */
    private builtNodes = 0;
    /** See `dataManagerInternals.edgesBuilt`. */
    private builtEdges = 0;
    /** See `dataManagerInternals.edgesWalkedByEnd`. */
    private walkedByEnd = 0;
    /** The store degrees {@link builtEdgesOf} has walked since the queue was last filed. */
    private walkedUnfiled = 0;

    static {
        dataManagerInternals.nodesBuilt = (manager) => manager.builtNodes;
        dataManagerInternals.nodesOnceStored = (manager) => manager.nodesOnceStored;
        dataManagerInternals.loadIds = (manager) => manager.loadIds;
        dataManagerInternals.styles = (manager) => manager.styles;
        dataManagerInternals.edgesBuilt = (manager) => manager.builtEdges;
        dataManagerInternals.edgesWalkedByEnd = (manager) => manager.walkedByEnd;
        dataManagerInternals.nodesLive = (manager) => manager.nodeMap.builtView().size;
        dataManagerInternals.edgesLive = (manager) => manager.edgeMap.builtView().size;
        dataManagerInternals.builtEdges = (manager) => manager.edgeMap.builtView();
        dataManagerInternals.edgeRowOf = (manager, id) => {
            const row = manager.edgeMap.builtView().get(id)?.index ?? manager.unbuiltEdgeIds.get(id);
            const { reads } = manager.store;
            return row === undefined || !reads.hasEdge(row) ? undefined : { row, ends: reads.edgeEndpoints(row) };
        };
        dataManagerInternals.rowOf = (manager, id) => manager.store.reads.indexOf(id);
        dataManagerInternals.withSettingHeld = (manager, work) => {
            manager.store.withSettingHeld(work);
        };
        dataManagerInternals.builtNodes = (manager) => manager.nodeMap.built();
        dataManagerInternals.builtNodeAtRow = (manager, row) => {
            const id = manager.nodeIdAtRow(row);
            const node = id === undefined ? undefined : manager.nodeMap.builtOf(id);
            return node?.index === row ? node : undefined;
        };
        dataManagerInternals.unbuiltRows = (manager) => [...manager.unbuilt.keys()];
        dataManagerInternals.pairIndexSources = (manager) => manager.ingest.pairIndexSources;
        dataManagerInternals.lateNodeVersions = (manager) => manager.lateNodeVersions;
        dataManagerInternals.unpaintedKeys = (manager) => [...manager.unpainted];
        dataManagerInternals.storedIdOf = (manager, id) => {
            if (manager.nodeMap.has(id)) {
                return id;
            }

            const other = otherIdSpelling(id);
            return other !== undefined && manager.nodeMap.has(other) ? other : undefined;
        };
        dataManagerInternals.builtNode = (manager, id) => manager.nodeMap.builtOf(id);
        dataManagerInternals.incidentEdgeIds = (manager, id) => manager.incidentEdgeIdsOf(id);
        dataManagerInternals.builtEdgesAt = (manager, id) => manager.builtEdgesOf(id);
        dataManagerInternals.edgesAtRow = (manager, row) => {
            const id = manager.nodeIdAtRow(row);
            if (id === undefined) {
                return { built: [], rows: [] };
            }

            const rows: number[] = [];
            for (const counter of manager.store.incidentEdgeIds([id])) {
                const edgeRow = manager.store.edgeIndexOf(counter);
                if (edgeRow !== INVALID_INDEX) {
                    rows.push(edgeRow);
                }
            }

            return { built: manager.builtEdgesOf(id), rows };
        };
        dataManagerInternals.unbuiltAt = (manager, index) => manager.unbuilt.get(index)?.id;
        dataManagerInternals.unbuiltCount = (manager) => manager.unbuilt.size;
        dataManagerInternals.unbuiltRecord = (manager, index) => {
            const row = manager.unbuilt.get(index);
            return row === undefined ? undefined : manager.recordOf(row.id, row.record);
        };
        dataManagerInternals.buildRow = (manager, id, paintedNow, paint) => manager.buildRow(id, paintedNow, paint);
        dataManagerInternals.buildRowsTogether = (manager, work) => manager.buildRowsTogether(work);
        dataManagerInternals.paintBuiltSoFar = (manager) => {
            if (manager.builtTogether !== null) {
                paintBuilt(manager.builtTogether.splice(0));
            }
        };
        dataManagerInternals.nodeList = (manager) => manager.nodeMap.lazyValues();
        dataManagerInternals.edgeList = (manager) => manager.edgeMap.lazyValues();
        dataManagerInternals.buildAll = (manager) => {
            manager.buildRowsTogether(() => {
                for (const id of manager.unbuiltRows.ids()) {
                    manager.buildRow(id);
                }
            });

            // Only a row line draws an edge stored with no `Edge`, and the objects path has none.
            for (const row of [...manager.unbuiltEdges.keys()]) {
                manager.buildEdgeRow(row);
            }
        };
        dataManagerInternals.setLayoutRows = (manager, rows) => {
            manager.layoutRows = rows;
        };
        dataManagerInternals.storeEdgesUnbuilt = (manager, on) => {
            manager.edgesUnbuilt = on;
        };
        dataManagerInternals.edgesJoining = (manager, u, v) => manager.edgesJoining(u, v);
        dataManagerInternals.unbuiltEdgeId = (manager, row) => {
            const counter = manager.unbuiltEdges.edgeIdAt(row);
            return counter === undefined ? undefined : edgeIdOf(counter);
        };
        dataManagerInternals.unbuiltEdgeEnds = (manager, row) => {
            const edges = manager.unbuiltEdges;
            if (edges.edgeIdAt(row) === undefined) {
                return undefined;
            }

            // The store's row holds this edge's end rows: two array reads, not two id lookups per painted row.
            // A row the store has let go (undo of its add) and not yet reconciled is found by its ids.
            const builder = manager.store.reads;
            return builder.hasEdge(row)
                ? builder.edgeEndpoints(row)
                : [
                      builder.indexOf(edges.sourceAt(row) as NodeIdType),
                      builder.indexOf(edges.targetAt(row) as NodeIdType),
                  ];
        };
        dataManagerInternals.buildEdgeAt = (manager, row, paintingNow = false) =>
            manager.buildEdgeRow(row, !paintingNow);
        dataManagerInternals.setLayoutEdgeRows = (manager, rows) => {
            manager.layoutEdgeRows = rows;
        };
        dataManagerInternals.unbuiltEdgeRows = (manager, keep) =>
            [...manager.unbuiltEdges]
                .filter(([row]) => keep === undefined || keep(row))
                .map(([, stored]) => edgeRowOf(stored));
        dataManagerInternals.forEachUnbuiltEdgeEnds = (manager, visit) => {
            manager.unbuiltEdges.forEachEnds(visit);
        };
        dataManagerInternals.followRenumbering = (manager, follower) => {
            manager.renumberFollowers.add(follower);
            return () => {
                manager.renumberFollowers.delete(follower);
            };
        };
        dataManagerInternals.renumberCount = (manager) => manager.store.renumberCount;
        dataManagerInternals.releaseIdle = (manager) => {
            manager.store.releaseIdle();
        };
        dataManagerInternals.lastRenumbering = (manager) => manager.store.lastRenumbering;
        dataManagerInternals.partialSeeds = (manager) => manager.store.partialSeeds();
        dataManagerInternals.lastEdit = (manager) => manager.lastEdit;
        dataManagerInternals.adoptNode = (manager, node) => {
            manager.nodeMap.set(node.id, node);
            manager.nodeVersion++;
        };
        dataManagerInternals.flushReleasing = (manager) => {
            manager.flushReleasing();
        };
        dataManagerInternals.adoptEdge = (manager, edge) => {
            manager.noteBuilt(edge);
            // On its row as it is, following the renumberings of the edge rows from now on.
            placeEdgeRow(edge, edge.index, manager.edgeRenumbering);
            manager.edgeMap.set(edge.id, edge);
            manager.indexBuiltEdge(edge);
            manager.edgeSetChanged(edge.srcId, edge.dstId);
            if (edge.index !== INVALID_INDEX) {
                manager.edgeRows[edge.index] = edge;
            }
        };
    }

    /**
     * Every node the graph holds, keyed by id. Read-only: nodes arrive and leave through the data
     * doors, which are undoable steps.
     * @returns The nodes.
     */
    get nodes(): ReadonlyMap<string | number, Node> {
        return this.nodeView;
    }

    /** {@link DataManager.nodes}: the node map with no writer. */
    private readonly nodeView = readonlyMapView(this.nodeMap);

    /**
     * Every edge the graph holds, keyed by `Edge.id`.
     *
     * The key type is `string` and not `string | number`, because `Edge.id` is the element's own
     * edge counter printed as a string and nothing else. While the key was widened, `getEdge(0)`
     * compiled, answered `undefined` for the edge whose id is `"0"`, and said nothing about it.
     * @returns The edges.
     */
    get edges(): ReadonlyMap<string, Edge> {
        return this.edgeView;
    }

    /** {@link DataManager.edges}: the edge map with no writer. */
    private readonly edgeView = readonlyMapView(this.edgeMap);

    /**
     * Goes up on every edge added or removed, so a cache over the edge set knows it is stale. Most
     * changes also say which pair of nodes they touched (`edgeSetChangesSince`).
     */
    edgeVersion = 0;

    /** How many `Edge`s were ever put in the edge map: the counter of {@link edgeBuildSerial}. */
    private builtSerial = 0;

    /**
     * Note where an `Edge` about to enter the edge map falls in its order: last, or where the edge it
     * replaces under the same id stood, as a `Map` keeps a key's place.
     * @param edge - The edge.
     * @param counter - Its counter when the caller holds it: one above every counter built before has no `Edge` to
     *   replace, so the edge map is not asked. A load of a million edges asked it once per edge, 5.8 s (issue #11647).
     */
    private noteBuilt(edge: Edge, counter = edgeCounterOf(edge.id)): void {
        if (counter !== INVALID_INDEX && counter > this.highestBuiltCounter) {
            this.highestBuiltCounter = counter;
            setEdgeBuildSerial(edge, ++this.builtSerial);
            return;
        }

        const prior = this.edgeMap.builtOf(edge.id);
        setEdgeBuildSerial(edge, prior === undefined ? ++this.builtSerial : edgeBuildSerial(prior));
    }

    /** The highest edge counter an `Edge` was ever built for; see {@link noteBuilt}. */
    private highestBuiltCounter = -1;

    /** The pairs each tracked {@link edgeVersion} change touched. */
    private readonly edgeSetLog = new EdgeSetLog();

    /**
     * Count one edge between two nodes added or removed, and say which pair it joined.
     * @param source - One end.
     * @param target - The other.
     */
    private edgeSetChanged(source: NodeIdType, target: NodeIdType): void {
        const before = this.edgeVersion;
        this.edgeVersion++;
        this.edgeSetLog.record(before, this.edgeVersion, [source, target], this.edgeMap.size);
    }

    /**
     * The node pairs whose edges came or went since an {@link edgeVersion}: what a cache over the
     * edge set updates instead of walking every edge.
     * @param version - The version the caller last followed.
     * @returns The pairs, repeats included; or null when the caller has to walk the whole set.
     * @internal
     */
    edgeSetChangesSince(version: number): readonly (readonly [NodeIdType, NodeIdType])[] | null {
        return this.edgeSetLog.since(version, this.edgeVersion);
    }
    /** Goes up on every node added or removed, so a cache over the node set knows it is stale. */
    nodeVersion = 0;
    /** See `dataManagerInternals.lateNodeVersions`. */
    private lateNodeVersions = 0;
    /**
     * The graph's nodes by id, as render objects. It also answers for nodes stored without one yet,
     * building a node's object the first time it is read, so `get(id)` always finds a node the graph
     * holds. Read it; add and remove nodes through the data API, never through this map.
     */
    nodeCache: Map<NodeIdType, Node> = new LazyView<NodeIdType, Node>().lazy(this.unbuiltRows);
    /** See `dataManagerInternals.setLayoutRows`; no engine yet needs no hand-over. */
    private layoutRows: ((ids: readonly NodeIdType[]) => void) | null = noLayoutRows;
    /** See `dataManagerInternals.setLayoutEdgeRows`. */
    private layoutEdgeRows: LayoutEdgeRows | null = noLayoutEdgeRows;
    /** The ids of this arrival's rows stored with no `Node`, handed to the layout when it ends. */
    private arrivedRows: NodeIdType[] = [];

    /**
     * Render objects by their store edge index, so a freeze report's `edgeRemap` -- and a removal,
     * which hands back the incident edge indices and nothing else -- can find them in O(1). Sparse:
     * an index with no render object yet, or whose edge was removed, reads `undefined`.
     * @returns The edges by row, read-only.
     */
    get edgesByIndex(): readonly (Edge | undefined)[] {
        return this.edgeRows;
    }

    /**
     * Render objects by their store node index, the nodes' {@link edgesByIndex}: built on the first
     * read after the node set changed or a freeze renumbered it, so O(n) per data change and never
     * per step of a time window. Sparse, as that one is.
     * @returns The nodes by row, read-only.
     * @internal
     */
    get nodesByIndex(): readonly (Node | undefined)[] {
        if (this.nodeRowsVersion !== this.nodeVersion) {
            this.nodeRows = [];
            for (const node of this.nodeMap.built()) {
                if (node.index !== INVALID_INDEX) {
                    this.nodeRows[node.index] = node;
                }
            }

            this.nodeRowsVersion = this.nodeVersion;
        }

        return this.nodeRows;
    }

    /** What {@link nodesByIndex} answers, as of {@link nodeRowsVersion}. */
    private nodeRows: (Node | undefined)[] = [];

    /** The {@link nodeVersion} {@link nodeRows} was built at. */
    private nodeRowsVersion = -1;

    /** The one graph-format builder and its cached snapshot; replaced only by `clear()`/`dispose()`. */
    private store: GraphStore;

    /** Removed nodes whose meshes leave the scene at the end of the run; see `releaseLater`. */
    private releasing: Node[] = [];

    /**
     * The edge counter every store this manager builds draws from, so a Clear or a replacing
     * import never rewinds it and an edge id is never issued twice (design/sets 4.2).
     */
    private readonly edgeCounter = createEdgeCounter();

    /**
     * The attribute revisions and the input tick (design/sets 6.2), the same object the session
     * over this manager reads, handed to every store this manager builds so a freeze advances it
     * and a Clear never rewinds it.
     */
    private readonly inputs = inputCountersOf(this);

    /**
     * Graph-level results a plugin algorithm without a descriptor wrote, kept as the `graphResults`
     * value of the graph. Read-only, except to a plugin while `algo.legacy` runs it: what it writes
     * then is part of that command's step.
     * @returns The value, or undefined when none was written.
     */
    get graphResults(): AdHocData | undefined {
        const { values } = this.graph.slice;
        const scope = legacyScopeOf(this.dispatcher);
        return (scope === undefined ? values.get(GRAPH_RESULTS) : scope.graph(values)[GRAPH_RESULTS]) as
            AdHocData | undefined;
    }

    /**
     * Write graph-level results; only a plugin can, while `algo.legacy` runs it.
     * @param value - The results.
     * @throws A `GraphtyError` with `E_UNSUPPORTED` outside a plugin run.
     */
    set graphResults(value: AdHocData | undefined) {
        const scope = legacyScopeOf(this.dispatcher);
        if (scope === undefined) {
            throw new GraphtyError({
                code: "E_UNSUPPORTED",
                message:
                    "graphResults is written by a plugin algorithm while graph.runAlgorithm runs it, so the write is " +
                    "part of that step; it cannot be written from anywhere else.",
                source: "data",
            });
        }

        scope.graph(this.graph.slice.values)[GRAPH_RESULTS] = value;
    }

    /**
     * The meshes shared between nodes and edges that look the same, keyed by their appearance, so
     * a graph of many alike elements builds each geometry once. Emptied when the graph is cleared.
     */
    meshCache: MeshCache;

    // GraphContext for creating nodes and edges
    private graphContext: GraphContext | null = null;

    /** The pause a load takes between chunks, so its first nodes are drawn before it ends. */
    private readonly loadPause = loadSlicer();

    // State management flags
    private shouldStartLayout = false;
    private shouldZoomToFit = false;

    // Buffer for edges whose RENDER objects cannot be built yet because a Node is missing. The
    // store already has every one of them; see the class comment.
    private pendingEdges: PendingEdge[] = [];

    /**
     * {@link pendingEdges} indexed by ordered endpoint pair, so a repeat policy can see an edge
     * whose render object has not been built yet.
     *
     * Nested maps rather than one map keyed by a joined pair string, for the same reason
     * {@link Edge.id} stopped being one: a node id may contain any character, so any single-string
     * encoding of two ids is ambiguous for some pair of them.
     */
    private readonly pendingByPair = new Map<NodeIdType, Map<NodeIdType, PendingEdge[]>>();

    /** Turns records and data sources into the graph; this manager draws what it produces. */
    private readonly ingest: Ingest<ExistingEdge> = new Ingest(this.ingestHost());

    /**
     * Where the ingest reads the ceilings in force and whether rows are drawn batched: the graph
     * sets it from its render path and `limits`. Unset, a load meets the shipped defaults.
     * @internal
     */
    renderLimits: {
        ceilings(): Readonly<Ceilings> | undefined;
        batched(): boolean;
        /** The most rows drawn as a `Node` of their own (`limits.objectRows`). */
        objectRows?(): number;
        /** The most edge rows drawn as an `Edge` of their own (`limits.objectEdges`). */
        objectEdges?(): number;
        /** Rows past a budget are drawn plain: `wanted` rows asked for an object, `cap` were given one. */
        objectCap?(of: "nodes" | "edges", wanted: number, cap: number): void;
        /** The most triangles full-detail nodes draw before nodes are drawn at low detail (`limits.fullDetailTriangleBudget`). */
        fullDetailTriangleBudget?(): number;
        /** A write is about to bring the graph to `total` nodes, before its ceiling is checked: the graph may switch path. */
        nodesComing?(total: number): void;
    } | null = null;

    /**
     * How many nodes the graph holds once the batch being stored is in, while one is; 0 otherwise. A node of that
     * batch is built at the detail the pass after it paints the whole graph at, or that pass rebuilds every one.
     */
    private nodesOnceArrived = 0;

    /**
     * How many nodes the graph holds once the load being read is in, as its reader announced before its first chunk
     * (`nodesAhead`), which {@link nodesOnceArrived}, one chunk at a time, does not know; 0 outside a load. Without it
     * a load whose first chunk was under `limits.fullDetailTriangleBudget` built that chunk at full detail, and the
     * first pass after the load rebuilt every one of its nodes at low detail: 3,000 of 10,000 LFR nodes built twice
     * (issue #12019).
     */
    private nodesAnnounced = 0;

    /**
     * How many nodes the graph will hold once the write being stored is in: what decides whether a node is drawn at
     * low detail (`limits.fullDetailTriangleBudget`), for a node built now and for the pass that paints it, so the two
     * agree and the pass rebuilds none of them.
     * @returns The node count.
     */
    private get nodesOnceStored(): number {
        return Math.max(this.nodes.size, this.nodesOnceArrived, this.nodesAnnounced);
    }

    /**
     * The graph primitives every write goes through. A data manager on its own has nothing to
     * record into; the graph's session hands it its own in {@link DataManager.bindSession}.
     */
    private graph: GraphOps = GraphOps.standalone();

    /** The session's dispatcher, once bound: the data doors dispatch through it. */
    private dispatcher: Dispatcher | null = null;

    /** The edit a data door dispatched last, settled once it landed; see `dispatchEdit`. */
    private lastEdit: Promise<void> = Promise.resolve();

    /** The edges the last removal took out, for the doors that answer with them. */
    private removedEdges: readonly EdgeId[] = [];

    /** Why rows are arriving: set while a dispatched command writes, for the `data-added` event. */
    private cause: HistoryCause | undefined = undefined;

    /**
     * Bumped by every REPLACING load as it is asked for, and by `supersedeLoads`. A load that
     * sees it move has been overtaken, and stops with `E_SUPERSEDED` rather than touching the
     * graph: see `addDataFromSource`.
     */
    private replaceGeneration = 0;

    /** The loads dispatched and not yet settled, so a newer replacing load can withdraw them. */
    private readonly inFlight = new Set<{ generation: number; controller: AbortController; type: string }>();

    /**
     * The id each load's events carry, by its source's configuration: the dispatcher hands the
     * command on as a frozen copy, and `data.import` keeps only the configuration by reference.
     */
    private readonly loadIds = new WeakMap<object, number>();

    /** The id of the import running now, for the events it emits. */
    private loadId: number | undefined = undefined;

    /**
     * The finished-load events of the import running now, held until its step is recorded: an
     * import reaches its last chunk before its placement, its whole-graph paint and its commit, and
     * a load withdrawn in between must not have been announced (issue #3384). Null outside an
     * import dispatched through the session, where the events go out at once.
     */
    private heldLoadEvents: (() => void) | null = null;

    /** Numbers each held announcement, so two imports in one step each keep theirs. */
    private heldLoadSeq = 0;

    /**
     * Creates an instance of DataManager
     * @param eventManager - Event manager for emitting data events
     * @param styles - Styles instance for applying styles to data
     */
    constructor(
        private readonly eventManager: EventManager,
        private styles: Styles,
    ) {
        this.meshCache = new MeshCache();
        this.store = this.createStore();
    }

    /**
     * The current graph snapshot, freezing first when records have arrived since the last one.
     *
     * The same object is returned until the graph changes again, so a burst of records -- through
     * the operation queue, through `skipQueue`, or through `addDataFromSource`, which bypasses the
     * queue entirely -- costs exactly one freeze however many readers ask afterwards. The snapshot
     * is immutable; the node coordinates it carries are not, because the element lends it
     * {@link positions} by reference.
     * @returns the snapshot
     */
    getSnapshot(): GraphSnapshot {
        return this.store.getSnapshot();
    }

    /**
     * Whether the graph is directed, which decides whether an edge draws an arrowhead by default.
     * @returns the store's direction, read without a freeze
     */
    get directed(): boolean {
        return this.store.directed;
    }

    /**
     * Whether the edge on a snapshot row is directed: its own direction in a graph whose edges
     * state one (a GraphML or GEXF file that mixes both), the graph's otherwise.
     * @param row - The edge's row.
     * @returns true when the edge is directed
     * @internal
     */
    edgeDirected(row: number): boolean {
        return this.store.edgeDirected(row);
    }

    /**
     * The node on a row of the snapshot.
     * @param row - The row.
     * @returns The node, or undefined when the row holds none.
     * @internal
     */
    nodeAtRow(row: number): Node | undefined {
        const id = this.nodeIdAtRow(row);
        return id === undefined ? undefined : this.nodes.get(id);
    }

    /**
     * The id of the node on a row of the snapshot, without building a `Node` for a row that has none
     * yet: a region over a million batched rows built one per row and ran out of heap.
     * @param row - The row.
     * @returns The id, or undefined when the row holds no node.
     * @internal
     */
    nodeIdAtRow(row: number): NodeIdType | undefined {
        try {
            const id = this.store.reads.idOf(row);
            return this.nodeMap.has(id) ? id : undefined;
        } catch (error) {
            // A row past the end or removed holds no node: a hover read of the node ID target can
            // name one, and a pointer observer that throws stops delivering every later event.
            if (error instanceof GraphFormatError && error.code === "E_INDEX_RANGE") {
                return undefined;
            }
            throw error;
        }
    }

    /**
     * Whether the next {@link getSnapshot} would freeze a new snapshot.
     * @returns True when the store is not settled.
     */
    get snapshotStale(): boolean {
        return this.store.stale;
    }

    /**
     * Whether the graph holds no node rows, answered without freezing a snapshot.
     * @returns True when it holds none.
     * @internal
     */
    get holdsNoRows(): boolean {
        return this.store.holdsNoRows;
    }

    /**
     * The undirected view of a snapshot, built once per snapshot and cached.
     * @param snapshot - a snapshot this manager produced
     * @returns the derived graph, including the edge remap an edge-result adapter needs
     */
    undirected(snapshot: GraphSnapshot): DerivedGraph {
        return this.store.undirected(snapshot);
    }

    /**
     * The undirected view of a snapshot if one was derived, deriving none.
     * @param snapshot - a snapshot this manager produced
     * @returns the derived graph, or undefined when none was derived
     * @internal
     */
    peekUndirected(snapshot: GraphSnapshot): DerivedGraph | undefined {
        return this.store.peekUndirected(snapshot);
    }

    /**
     * The element-owned node coordinates: a stride-3 Float32Array indexed by `Node.index`.
     *
     * The element owns these, not the snapshot -- every freeze lends the array to the new snapshot
     * as its `role: "position"` column BY REFERENCE -- so a layout, a drag or a GPU readback writes
     * in one place and nothing is lost when the graph is frozen again. A row that no layout has
     * placed reads as NaN, never as the origin: zero is a real coordinate and "not placed yet" is
     * not.
     *
     * Read-only here: a write would move nodes with no step. The element's own engines reach the
     * writable lane through `writableLane`; a consumer places nodes through
     * `session.positions.set`.
     * @returns the coordinates, read-only
     */
    get positions(): ReadonlyElementPositions {
        return this.readonlyLane;
    }

    /** The coordinates, read-only; reads whichever lane the store holds now. */
    private readonly readonlyLane = readonlyPositions(() => this.store.positions);

    /**
     * The writable lane, for the element's own engines and nodes. See `writableLane`.
     * @returns the live position array
     */
    get [WRITABLE_LANE](): ElementPositions {
        return this.store.positions;
    }

    /**
     * How many nodes the DATA arrived carrying a coordinate for.
     *
     * Distinct from `positions.placedCount`, which counts what anything has placed -- including
     * a layout that has run for one frame. See `GraphStore.seededNodeCount`.
     * @returns the count
     */
    get seededNodeCount(): number {
        return this.store.seededNodeCount;
    }

    /**
     * How the direction of the loaded graph was settled, and by what text.
     * @returns the provenance; `"unsettled"` until a file or the configuration says
     */
    get directionSettledBy(): DirectionProvenance {
        return this.store.directionSettledBy;
    }

    /**
     * The groups the loaded files nest nodes in and store no position for, which the layout
     * places on their members' box.
     * @returns The groups; empty when no file nested any.
     */
    get groups(): readonly NodeGroup[] {
        return groupsOf(this.graph.slice.values.get(GROUPS_VALUE));
    }

    /**
     * The rank subgraphs of the loaded files (`rank=same` and the like), which a Graphviz layout
     * hands back to Graphviz.
     * @returns The rank sets; empty when the files have none.
     */
    get rankSets(): readonly RankSet[] {
        return rankSetsOf(this.graph.slice.values.get(RANK_SETS_VALUE));
    }

    /**
     * What the last load did: which endpoint spelling answered, how many repeats were seen and
     * what the policy did with them, and how many edges the graph actually holds.
     *
     * A door rather than only an event, because the two load events are fire-and-forget and a
     * consumer that subscribed after the load has no way to ask otherwise.
     * @returns the report, or null when nothing has been loaded into this graph
     */
    get lastImport(): LoadReport | null {
        return (this.graph.slice.values.get("importReport") as LoadReport | undefined) ?? null;
    }

    /**
     * Publish a change of progress as the session's `progress:changed`, once a session is bound;
     * nothing before.
     * @param change - The change.
     * @internal
     */
    publishProgress(change: ProgressChange): void {
        this.dispatcher?.services.progress?.(change);
    }

    /**
     * Write through the session from here on: the data doors dispatch `data.apply` and
     * `data.import`, and the session carries both out through this manager's ingest, over this
     * manager's store.
     * @param dispatcher - The session's dispatcher.
     * @param hooks - What the graph does around a write.
     * @param hooks.rowsAdded - Called by each command that adds rows, after it wrote them, with how
     *     that command starts work as its deferred members.
     * @param hooks.loading - Called with true when an import starts reading and false when it stops.
     * @param hooks.removing - Called with the nodes and edges a removal names, before it writes.
     */
    bindSession(
        dispatcher: Dispatcher,
        hooks: {
            rowsAdded(after: UndoableContext["after"] | undefined): void;
            loading(active: boolean): void;
            removing(nodes: readonly NodeIdType[], edges: readonly EdgeId[]): void;
        },
    ): void {
        this.dispatcher = dispatcher;
        this.graph = dispatcher.graph;
        dispatcher.services.data = {
            loading: () => this.ingest.settling,
            edgeMeaning: (counter) => this.ingest.meaningAt(counter),
            apply: (mutation, draft, after) => {
                if (mutation.kind === "remove-nodes") {
                    hooks.removing(mutation.ids, []);
                } else if (mutation.kind === "remove-edges") {
                    hooks.removing([], mutation.ids);
                }

                this.applyMutation(mutation, this.graph.writer(draft, this.store));
                if (mutation.kind === "add-nodes" || mutation.kind === "add-edges") {
                    hooks.rowsAdded(after);
                }
            },
            applyPaced: (mutation, draft, signal, after) => {
                // As `importOne` does, the cause is the command's for the whole write, pauses included.
                const { cause } = this;
                this.cause = "command";
                const paced = this.ingest.applyPaced(mutation, this.graph.writer(draft, this.store), signal);
                if (paced === null) {
                    this.cause = cause;
                    return null;
                }

                return paced.then(
                    () => {
                        this.cause = cause;
                        hooks.rowsAdded(after);
                    },
                    (error: unknown) => {
                        this.cause = cause;
                        throw error;
                    },
                );
            },
            values: (values, draft) => {
                this.graph.writer(draft, this.store).setGraphValues(values);
            },
            direct: (directed, statedBy, draft) => {
                this.graph.writer(draft, this.store).setDirected(directed, statedBy);
            },
            import: (command, draft, signal, after) => {
                // One import at a time (the ingest's `oneAtATime`, issue #3535): this manager's load
                // id, held announcement and cause are one import's too, so they are set inside the
                // turn. It counts as reading from the moment it is queued, so the graph does not
                // place and paint the whole graph between two queued imports.
                hooks.loading(true);
                return this.ingest.oneAtATime(() => this.importOne(command, draft, signal, after, hooks));
            },
        };
    }

    /**
     * Carry out one import through the ingest, with the load id, the held announcement and the
     * cause its own while it runs.
     * @param command - The import.
     * @param draft - The command's draft.
     * @param signal - Fires when the import is canceled.
     * @param after - Starts work once the import's step is recorded.
     * @param hooks - What the graph does around a write.
     * @param hooks.rowsAdded - Called once the import added rows.
     * @param hooks.loading - Called with false when it stops reading; the caller called it with true.
     * @returns What the ingest returned.
     */
    private async importOne(
        command: DataImportCommand,
        draft: Draft,
        signal: AbortSignal | undefined,
        after: UndoableContext["after"] | undefined,
        hooks: { rowsAdded(after: UndoableContext["after"] | undefined): void; loading(active: boolean): void },
    ): Promise<ImportOutcome | null> {
        const { cause } = this;
        this.cause = "command";
        this.loadId = command.source.config === undefined ? undefined : this.loadIds.get(command.source.config);
        let outcome: ImportOutcome | null;
        this.heldLoadEvents = () => undefined;
        let announce: () => void;
        try {
            outcome = await this.ingest.importSource(command, this.graph.writer(draft, this.store), signal);
        } finally {
            this.cause = cause;
            this.loadId = undefined;
            announce = this.heldLoadEvents;
            this.heldLoadEvents = null;
            hooks.loading(false);
        }

        this.announceOnCommit(announce, after);

        if (addsRows(command)) {
            hooks.rowsAdded(after);
        }

        return outcome;
    }

    /**
     * Announce a finished import once it can no longer be withdrawn: when its step is recorded and
     * the pass that places and paints it has run, still before the import's promise settles. A
     * step that rolls back drops the announcement with it.
     * @param announce - Emits the import's finished-load events.
     * @param after - The import's way to start work once its step is recorded, when it has one.
     */
    private announceOnCommit(announce: () => void, after: UndoableContext["after"] | undefined): void {
        const lane = this.dispatcher?.lane;
        if (after === undefined || lane === undefined) {
            announce();
            return;
        }

        after(`load-complete:${String(this.heldLoadSeq++)}`, () => {
            queueMicrotask(() => {
                void lane.settled().then(announce);
            });
        });
    }

    /**
     * Emit `data-loading-complete` and `data-loaded` for one finished load.
     * @param format - The load's format.
     * @param report - What the load did.
     * @param chunks - How many chunks it read.
     * @param duration - How long it took, in milliseconds.
     * @param errors - How many errors its source counted.
     * @param loadId - Which load it is.
     */
    private emitLoadComplete(
        format: string,
        report: ImportReport,
        chunks: number,
        duration: number,
        errors: number,
        loadId: number | undefined,
    ): void {
        if (!this.graphContext) {
            return;
        }

        // one sample per load, of the time the import measured
        const { loadTime } = this.graphContext.getStatsManager();
        loadTime.fetchNewFrame();
        loadTime.addCount(duration, true);

        this.eventManager.emitDataLoadingComplete(
            format,
            report.counts.nodes,
            report.counts.edges,
            duration,
            errors,
            0, // warnings
            true,
            report,
            loadId,
        );
        // Keep existing data-loaded event for backward compatibility
        this.eventManager.emitGraphDataLoaded(this.graphContext, chunks, format, report, loadId);
    }

    /**
     * Carry out one mutation through ingest, drawing what it adds as it goes.
     * @param mutation - The mutation.
     * @param writer - The command's writer.
     */
    private applyMutation(mutation: DataMutation, writer: GraphWriter): void {
        const { cause } = this;
        this.cause = "command";
        try {
            this.ingest.apply(mutation, writer, (target, id) => this.resolveId(target, id));
        } finally {
            this.cause = cause;
        }
    }

    /**
     * The id a node is held under, for an id that may be spelled as the other type (see
     * {@link DataManager.getNode}); an edge id is taken as it is.
     * @param target - Node or edge.
     * @param id - The id as given.
     * @returns The id the graph holds it under, or the one given when it holds none.
     */
    private resolveId(target: "node" | "edge", id: NodeIdType): NodeIdType {
        // Building no `Node`: a row drawn with none keeps none.
        return target === "node" ? (dataManagerInternals.storedIdOf(this, id) ?? id) : id;
    }

    /**
     * Strict state: the drawn maps keyed exactly like the `graph` slice. An edge the slice holds
     * may instead be waiting for an endpoint that has not arrived.
     * @param slice - The slice the last pass derived.
     * @returns One sentence per problem; empty when there is none.
     */
    sliceProblems(slice: GraphSlice): string[] {
        const problems: string[] = [];
        const waiting = new Set(this.pendingEdges.map((entry) => entry.edgeId));
        for (const id of [...[...this.nodeMap.built()].map((node) => node.id), ...this.unbuiltRows.ids()]) {
            if (!slice.nodes.has(id)) {
                problems.push(`node ${JSON.stringify(id)} is drawn but not in the slice`);
            }
        }

        for (const id of slice.nodes.keys()) {
            if (!this.nodes.has(id)) {
                problems.push(`node ${JSON.stringify(id)} is in the slice but not drawn`);
            }
        }

        // Building no `Edge`: the check must not change what it checks.
        for (const id of [...this.edgeMap.builtView().keys(), ...this.unbuiltEdgeIds.keys()]) {
            if (!slice.edges.has(id)) {
                problems.push(`edge ${JSON.stringify(id)} is drawn but not in the slice`);
            }
        }

        for (const id of slice.edges.keys()) {
            if (!this.edges.has(id) && !waiting.has(edgeCounterOf(id))) {
                problems.push(`edge ${JSON.stringify(id)} is in the slice but neither drawn nor waiting`);
            }
        }

        return problems;
    }

    /**
     * Bring the render objects in line with the `graph` slice: what the derivation lane's `graph`
     * hook runs, forward and on undo, redo and rollback alike. A node or edge the slice holds and
     * nothing draws is built; one drawn that the slice no longer holds is torn down; one whose
     * record changed is handed the new record. Forward adds were drawn as they were ingested, so
     * for them this finds nothing to build.
     * @param slice - The slice to draw.
     * @param dirty - The slice's keys changed since the last pass.
     * @param cause - What moved the state, for the events.
     * @returns How many rows were built and torn down.
     */
    reconcile(
        slice: GraphSlice,
        dirty: ReadonlySet<string>,
        cause: HistoryCause,
    ): {
        /** How many nodes and edges were built. */
        added: number;
        /** How many nodes and edges were torn down. */
        removed: number;
    } {
        const removedNodes: NodeIdType[] = [];
        const removedEdges: EdgeId[] = [];
        let addedNodes = 0;
        let addedEdges = 0;
        const edgeKeys: EdgeId[] = [];
        const doomed = new Set<NodeIdType>();
        const moves: UnbuiltMove[] = [];
        for (const key of dirty) {
            // A forward batched add's range key (`e+:`) is skipped: its edges were drawn as they were
            // ingested, and undo, redo, restore and rollback touch each edge they move by its own
            // `e:` key (cosmos-gap.md G4).
            if (key.startsWith("e:")) {
                edgeKeys.push(key.slice(2));
            } else if (key.startsWith("n:")) {
                addedNodes += this.reconcileNode(JSON.parse(key.slice(2)) as NodeIdType, slice, doomed, moves);
            }
        }

        this.moveUnbuilt(moves);

        // Torn down together: one pass over the edges for all of them, not one per node, and the
        // nodes in the order they were built, which is the order the scene holds their meshes in.
        if (doomed.size > 0) {
            pushAll(removedEdges, this.dropRenderNodes(doomed, slice));
            pushAll(removedNodes, doomed);
        }

        // Edges after nodes: an edge is built only once both its endpoints are drawn. The waiting
        // ones looked up by id from one index, not one scan of the queue per edge: a scan per edge
        // is edges x waiting, which never finished on a million of each.
        const waiting = new Map(this.pendingEdges.map((entry) => [entry.edgeId, entry]));
        for (const id of edgeKeys) {
            addedEdges += this.reconcileEdge(id, slice, waiting, removedEdges);
        }

        if (addedNodes > 0) {
            this.layOutArrivedRows();
            this.processPendingEdges();
            this.eventManager.emitDataAdded("nodes", addedNodes, false, false, cause);
        }

        if (addedEdges > 0) {
            this.eventManager.emitDataAdded("edges", addedEdges, false, false, cause);
        }

        if (removedNodes.length > 0 || removedEdges.length > 0) {
            this.eventManager.emitElementsRemoved(removedNodes, removedEdges, cause);
        }

        return { added: addedNodes + addedEdges, removed: removedNodes.length + removedEdges.length };
    }

    /**
     * Bring one node's render object in line with the slice: build it, mark it to be torn down, or
     * hand it its new record.
     * @param id - The node.
     * @param slice - The slice to draw.
     * @param doomed - Receives a drawn node the slice no longer holds.
     * @param moves - Receives a row with no `Node` the slice keeps on another row.
     * @returns 1 when the node was built or stored, else 0.
     */
    private reconcileNode(id: NodeIdType, slice: GraphSlice, doomed: Set<NodeIdType>, moves: UnbuiltMove[]): number {
        const unbuilt = this.unbuiltRowOf(id);
        // A row kept with its record in the slice's columns keeps reading it there: reading it
        // here would build every record of a load on the pass after it.
        const inSlice =
            unbuilt !== INVALID_INDEX && this.unbuilt.get(unbuilt)?.record === IN_SLICE && slice.nodes.has(id);
        const record = inSlice ? IN_SLICE : slice.nodes.get(id);
        if (unbuilt !== INVALID_INDEX) {
            // A row drawn with no `Node` takes its record and keeps no `Node`.
            const index = record === undefined ? INVALID_INDEX : this.store.reads.indexOf(id);
            if (record === undefined) {
                doomed.add(id);
            } else if (index === unbuilt || index === INVALID_INDEX) {
                this.unbuilt.set(unbuilt, { id, record });
            } else {
                // Kept on a new row (undo of a replacing load), as `placeKept` moves a `Node`.
                // Moved once every row's move is known: two rows may swap.
                moves.push({ id, record, from: unbuilt, to: index });
            }

            return 0;
        }

        const node = this.nodes.get(id);
        if (record === undefined) {
            if (node !== undefined) {
                doomed.add(node.id);
            }

            return 0;
        }

        if (node === undefined) {
            const index = this.store.reads.indexOf(id);
            if (this.storesWithoutNode(index)) {
                // As a forward add stores it: the layout is handed the row, and it is announced
                // and counted, so its waiting edges are built and undo's listeners hear of it.
                this.storeUnbuilt(id, record, index);
                return 1;
            }

            this.buildNode(id, record, index);
            return 1;
        }

        adoptNodeRecord(node, record as AdHocData<string | number>);
        this.placeKept("node", node, this.store.reads.indexOf(id));
        return 0;
    }

    /**
     * Put rows with no `Node` on their new rows: every one off its old row first, then each on its
     * new one, so a row moving onto one another row is leaving is not lost.
     * @param moves - The moves.
     */
    private moveUnbuilt(moves: readonly UnbuiltMove[]): void {
        const batches = this.graphContext?.getNodeBatches?.();
        for (const { id, from } of moves) {
            if (this.unbuilt.get(from)?.id === id) {
                this.unbuilt.delete(from);
                batches?.unpaintRow(from);
            }
        }

        for (const { id, record, to } of moves) {
            this.unbuilt.set(to, { id, record });
            this.unbuiltIds.set(id, to);
            this.graphContext?.getStylePainter?.()?.queue("node", to);
        }

        if (moves.length > 0) {
            this.nodeVersion++;
        }
    }

    /**
     * Bring one edge's render object in line with the slice: build it, tear it down, drop it from
     * the waiting queue, or hand it (drawn or waiting) its new record.
     * @param id - The edge.
     * @param slice - The slice to draw.
     * @param waiting - The waiting edges, by counter; loses the edge when its ends moved.
     * @param removedEdges - Receives the edge when it is torn down or dropped from the queue.
     * @returns 1 when the edge was built, else 0.
     */
    private reconcileEdge(
        id: EdgeId,
        slice: GraphSlice,
        waiting: Map<number, PendingEdge>,
        removedEdges: EdgeId[],
    ): number {
        const record = slice.edges.get(id);
        if (record !== undefined) {
            this.dropIfEndsMoved(id, waiting);
        }

        if (this.reconcileUnbuiltEdge(id, record, removedEdges)) {
            return 0;
        }

        const counter = edgeCounterOf(id);
        // A stored edge's `Edge` from its row: a forward add of a million edges reconciles each one it already drew, and
        // asking the edge map by id string for each took 1.8 s (issue #11656).
        const row = record === undefined ? INVALID_INDEX : this.store.edgeIndexOf(counter);
        const atRow = row === INVALID_INDEX ? undefined : this.edgeRows[row];
        const edge = atRow?.id === id ? atRow : this.edges.get(id);
        const pending = waiting.get(counter);
        if (record === undefined) {
            if (edge !== undefined) {
                this.teardownEdge(edge, edge.index);
                removedEdges.push(id);
            } else if (pending !== undefined) {
                this.forgetPending(pending);
                this.pendingEdges.splice(this.pendingEdges.indexOf(pending), 1);
                removedEdges.push(id);
            }

            return 0;
        }

        if (edge !== undefined) {
            adoptEdgeRecord(edge, record as AdHocData);
            this.placeKept("edge", edge, row);
            return 0;
        }

        if (pending !== undefined) {
            pending.record = record;
            return 0;
        }

        if (row === INVALID_INDEX) {
            return 0;
        }

        const [source, target] = this.store.reads.edgeEndpoints(row);
        this.buildEdge({
            record: record,
            sourceId: this.store.reads.idOf(source),
            targetId: this.store.reads.idOf(target),
            edgeIndex: row,
            edgeId: counter,
        });
        return 1;
    }

    /**
     * Tear down an edge's render object, built, stored or waiting, when its row in the store no
     * longer joins the nodes it was drawn between, so it is built again between the ones it joins
     * now. An edge keeps its id when a merge moves it onto the kept node, and undoing the merge
     * moves it back (issue #11680); removing the merged node on redo queues it to wait for that
     * node. It stays in the graph, so nothing reports it removed.
     * @param id - The edge.
     * @param waiting - The waiting edges, by counter; loses the edge when it waits between old ends.
     */
    private dropIfEndsMoved(id: EdgeId, waiting: Map<number, PendingEdge>): void {
        const counter = edgeCounterOf(id);
        const row = this.store.edgeIndexOf(counter);
        if (row === INVALID_INDEX) {
            return;
        }

        const [source, target] = this.store.reads.edgeEndpoints(row);
        const sourceId = this.store.reads.idOf(source);
        const targetId = this.store.reads.idOf(target);
        const pending = waiting.get(counter);
        if (pending !== undefined && (pending.sourceId !== sourceId || pending.targetId !== targetId)) {
            this.forgetPending(pending);
            this.pendingEdges.splice(this.pendingEdges.indexOf(pending), 1);
            waiting.delete(counter);
        }

        const built = this.edgeMap.builtView().get(id);
        if (built !== undefined) {
            if (built.srcId !== sourceId || built.dstId !== targetId) {
                this.teardownEdge(built, built.index);
            }

            return;
        }

        const from = this.unbuiltEdgeIds.get(id);
        const stored = from === undefined ? undefined : this.unbuiltEdges.get(from);
        if (
            from !== undefined &&
            stored !== undefined &&
            (stored.sourceId !== sourceId || stored.targetId !== targetId)
        ) {
            this.forgetUnbuiltEdge(from);
        }
    }

    /**
     * Bring an edge stored with no `Edge` in line with the slice, building none: forget it, or
     * hand it its record and move it to its row in the store now, queued to be painted there.
     * @param id - The edge.
     * @param record - Its record in the slice, or undefined when the slice no longer holds it.
     * @param removedEdges - Receives the edge when it is forgotten.
     * @returns False when the edge is not one stored with no `Edge`.
     */
    private reconcileUnbuiltEdge(
        id: EdgeId,
        record: Record<string | number, unknown> | undefined,
        removedEdges: EdgeId[],
    ): boolean {
        const from = this.unbuiltEdgeIds.get(id);
        const stored = from === undefined ? undefined : this.unbuiltEdges.get(from);
        if (from === undefined || stored === undefined) {
            return false;
        }

        const row = this.store.edgeIndexOf(stored.edgeId);
        if (record === undefined || row === INVALID_INDEX) {
            this.forgetUnbuiltEdge(from);
            removedEdges.push(id);
            return true;
        }

        if (row !== from) {
            // An edge moved here earlier in this reconcile keeps its place.
            if (this.unbuiltEdges.edgeIdAt(from) === stored.edgeId) {
                this.unbuiltEdges.delete(from);
            }

            // Its line is drawn again on its new row, from the paint queued below.
            this.graphContext?.getEdgeRowLines?.()?.unpaintRow(from);

            this.graphContext?.getStylePainter?.()?.queue("edge", row);
        }

        this.unbuiltEdges.set(row, { ...stored, record, edgeIndex: row });
        this.unbuiltEdgeIds.set(stored.edgeId, row);

        return true;
    }

    /**
     * Put a render object the slice keeps back on its row, and queue it to be drawn from that row's
     * paint. Undoing a replacing load puts the graph it replaced back as a new builder, whose walk
     * from the old rows names none of them, so a node or edge drawn in both graphs (a file opened
     * over itself) was left with no row: every later repaint missed it and it kept the look it had.
     * @param target - Node or edge.
     * @param element - The render object.
     * @param row - Its row in the store now.
     */
    private placeKept(target: "node" | "edge", element: Node | Edge, row: number): void {
        if (element.index === row) {
            return;
        }

        if (element instanceof Node) {
            placeNodeRow(element, row);
            this.nodeVersion++;
        } else {
            placeEdgeRow(element, row, this.edgeRenumbering);
            if (row !== INVALID_INDEX) {
                this.edgeRows[row] = element;
            }
        }

        this.graphContext?.getStylePainter?.()?.queue(target, row);
    }

    /**
     * Tear down nodes' render objects and every render edge attached to one of them, leaving the
     * store alone: the store already reflects the state being drawn.
     * @param ids - The nodes.
     * @param slice - The slice being drawn, which may still hold an edge of a node going.
     * @returns The ids of the edges torn down with them and not left waiting.
     */
    private dropRenderNodes(ids: ReadonlySet<NodeIdType>, slice: GraphSlice): EdgeId[] {
        // An edge stored with no `Edge` goes the same way, with nothing to tear down: reading it
        // would build one.
        const removed = this.dropUnbuiltEdgesOf(ids, slice);
        // The built edges of the nodes going, from the index by end and one scan of the edges not yet filed in it:
        // a scan of every built edge was a walk of a million edges on each redo of a removal (issue #9164), and
        // filing them all first took half a second after a restyle built a million (issue #10028).
        const edges = this.builtEdgesAtAny(ids);
        disposeReleased(
            // Built ones only: a row removed with no `Node` has none to release, and is not given one.
            [...ids].flatMap((id) => this.nodeMap.builtOf(id) ?? []),
            edges.filter((edge) => ids.has(edge.srcId) || ids.has(edge.dstId)),
            () => {
                for (const edge of edges) {
                    if (ids.has(edge.srcId) || ids.has(edge.dstId)) {
                        // An edge the slice still holds outlives its endpoint's render object: it goes
                        // back to waiting, as it waited before the endpoint arrived, so the redo that
                        // brings the endpoint back draws it again.
                        const record = slice.edges.get(edge.id);
                        const counter = edgeCounterOf(edge.id);
                        const row = this.store.edgeIndexOf(counter);
                        const { srcId, dstId } = edge;
                        this.teardownEdge(edge, edge.index);
                        if (record !== undefined && row !== INVALID_INDEX) {
                            const pending: PendingEdge = {
                                record: record,
                                sourceId: srcId,
                                targetId: dstId,
                                edgeIndex: row,
                                edgeId: counter,
                            };
                            this.pendingEdges.push(pending);
                            this.rememberPending(pending);
                            continue;
                        }

                        removed.push(edge.id);
                    }
                }

                this.dropUnbuiltIds(ids);
                for (const node of [...this.nodeMap.built()]) {
                    if (ids.has(node.id)) {
                        this.disposeRenderNode(node);
                    }
                }
            },
        );

        return removed;
    }

    /**
     * {@link dropRenderNodes} for the edges stored with no `Edge`: one the slice still holds goes
     * back to waiting for its ends, any other is forgotten. Builds none.
     * @param ids - The nodes going.
     * @param slice - The slice being drawn.
     * @returns The ids of the edges forgotten.
     */
    private dropUnbuiltEdgesOf(ids: ReadonlySet<NodeIdType>, slice: GraphSlice): EdgeId[] {
        const removed: EdgeId[] = [];
        for (const [row, stored] of [...this.unbuiltEdges]) {
            if (!ids.has(stored.sourceId) && !ids.has(stored.targetId)) {
                continue;
            }

            this.forgetUnbuiltEdge(row);
            const id = edgeIdOf(stored.edgeId);
            const record = slice.edges.get(id);
            if (record === undefined || this.store.edgeIndexOf(stored.edgeId) === INVALID_INDEX) {
                removed.push(id);
                continue;
            }

            const pending: PendingEdge = { ...stored, record, edgeIndex: this.store.edgeIndexOf(stored.edgeId) };
            this.pendingEdges.push(pending);
            this.rememberPending(pending);
        }

        return removed;
    }

    /**
     * Tear down what draws rows a forward removal took out of the store: the edges first, since an
     * edge reads its endpoints' meshes while it goes, then the nodes. One `elements-removed`.
     * @param nodes - The node ids removed.
     * @param edges - The edge ids removed, including every edge attached to a removed node.
     */
    private dropRendered(nodes: readonly NodeIdType[], edges: readonly EdgeId[]): void {
        // An edge with no `Edge` goes with nothing to tear down: reading it would build one.
        for (const id of edges) {
            const row = this.unbuiltEdgeIds.get(id);
            if (row !== undefined) {
                this.forgetUnbuiltEdge(row);
            }
        }

        // The edges go now. The nodes leave every map now too, but their meshes leave the scene at
        // the end of the run, with every other node removed in it: see `releaseLater`.
        disposeReleased(
            [],
            edges.flatMap((id) => this.edges.get(id) ?? []),
            () => {
                for (const id of edges) {
                    const edge = this.edges.get(id);
                    if (edge !== undefined) {
                        this.teardownEdge(edge, edge.index);
                        continue;
                    }

                    const counter = edgeCounterOf(id);
                    const pending = this.pendingEdges.findIndex((entry) => entry.edgeId === counter);
                    if (pending !== -1) {
                        this.forgetPending(this.pendingEdges[pending]);
                        this.pendingEdges.splice(pending, 1);
                    }
                }
            },
        );
        const dropped = this.dropUnbuiltIds(new Set(nodes));
        for (const id of nodes) {
            const node = dropped.has(id) ? undefined : this.nodes.get(id);
            if (node !== undefined) {
                this.disposeRenderNode(node, true);
            }
        }

        this.removedEdges = edges;
        if (nodes.length > 0 || edges.length > 0) {
            this.eventManager.emitElementsRemoved([...nodes], [...edges], this.cause);
        }
    }

    /** Tear down every render object: the graph was emptied. */
    private dropEverythingRendered(): void {
        // The dataset boundary. The empty graph is frozen lazily, so no `snapshot-replaced` would
        // name the snapshot on screen until something read the graph, and a holder of per-snapshot
        // resources -- an accelerator's device buffers, which no garbage collector can reach --
        // would keep them for a graph that no longer exists. The store then forgets it, so the
        // next freeze does not name it a second time.
        this.eventManager.emitSnapshotDropped();
        this.store.forgetSnapshot();
        // Nothing that was waiting for its style is drawn any more, and no row is held plain.
        this.unpainted.clear();
        this.graphContext?.getUpdateManager?.().dataCleared();
        this.clearStoredUnpainted();

        // The layout lets go of them too, as it does of a node removed one at a time: an engine
        // still holding the old nodes would lay out a graph that no longer exists and write their
        // old rows into the position array, growing it under the snapshot it is lent to.
        this.layoutEdgeRows?.remove(this.unbuiltEdgeIds.keys());
        this.unbuiltEdges.clear();
        this.unbuiltEdgeIds.clear();
        for (const edge of this.edgeMap.built()) {
            if (this.layoutEngine) {
                layoutEngineInternals.removeEdge(this.layoutEngine, edge);
            }
        }

        for (const index of [...this.unbuilt.keys()]) {
            this.dropUnbuilt(index);
        }
        // Before the mesh cache lets their batches go: the empty graph is frozen lazily, so no
        // freeze would name these rows dropped (`EdgeRowLines.rowsMoved`).
        this.graphContext?.getEdgeRowLines?.()?.clear();

        for (const node of this.nodeMap.built()) {
            placeNodeRow(node, INVALID_INDEX);
            if (this.layoutEngine) {
                layoutEngineInternals.removeNode(this.layoutEngine, node);
            }
        }

        // Free the per-node and per-edge Babylon resources BEFORE dropping the references to
        // them. See disposeNodesAndEdges: meshCache.clear() below only reaches CACHED meshes,
        // and arrowheads, patterned lines and labels are not cached.
        this.disposeNodesAndEdges();
        this.nodeMap.clear();
        this.edgeMap.clear();
        this.builtEdgesAt.clear();
        this.unfiledEdges = [];
        this.nodeVersion++;
        this.edgeVersion++;
        this.nodeCache.clear();
        this.edgeRows.length = 0;
        this.pendingEdges = [];
        this.pendingByPair.clear();
        this.meshCache.clear();

        // Announced last, once the graph is empty. The LayoutManager hears it too, and rebuilds
        // its engine so the next load does not start from the old graph's bodies and settled state.
        this.eventManager.emitDataCleared();
    }

    /**
     * Take one node's render object out of every structure that holds it and free it. Its edges
     * must already be gone.
     * @param node - The node.
     * @param later - Free its meshes at the end of the run rather than now; see `releaseLater`.
     */
    private disposeRenderNode(node: Node, later = false): void {
        this.nodeMap.delete(node.id);
        this.nodeVersion++;
        this.nodeCache.delete(node.id);
        placeNodeRow(node, INVALID_INDEX);
        if (this.layoutEngine) {
            layoutEngineInternals.removeNode(this.layoutEngine, node);
        }

        if (later) {
            this.releaseLater(node);
        } else {
            node.dispose();
        }
    }

    /**
     * Free a node's meshes with the other nodes removed in the same synchronous run, at its end.
     *
     * Setting the scene's lists aside for a teardown costs a pass over them however few elements
     * go, so a consumer removing nodes one call at a time -- `removeNodeAndIncidentEdges` in a
     * loop -- paid a pass over the whole scene per node (issue #2733). Batched, the run pays one.
     * The node has already left every map and the layout; only its meshes wait, and no frame is
     * drawn before a microtask runs. Whatever tears every node down, or the mesh cache, frees the
     * waiting ones first (`flushReleasing`).
     * @param node - The node.
     */
    private releaseLater(node: Node): void {
        this.releasing.push(node);
        if (this.releasing.length === 1) {
            queueMicrotask(() => {
                this.flushReleasing();
            });
        }
    }

    /** Free every node waiting in `releaseLater`, in one pass over the scene. */
    private flushReleasing(): void {
        const nodes = this.releasing;
        if (nodes.length === 0) {
            return;
        }

        this.releasing = [];
        disposeReleased(nodes, [], () => {
            for (const node of nodes) {
                node.dispose();
            }
        });
    }

    /**
     * What ingest needs from the render half: which edges exist (built or pending), and what to
     * do with each record once the store holds it.
     * @returns the host, reading this manager's fields lazily
     */
    private ingestHost(): IngestHost<ExistingEdge> {
        return {
            store: () => this.store,
            dataConfig: () => this.styles.config.data,
            hasNode: (id) => this.nodeCache.has(id),
            nodeCount: () => this.nodes.size,
            edgesBetween: (sourceId, targetId) => this.existingBetween(sourceId, targetId),
            edgeAt: (edgeIndex) => this.existingAt(edgeIndex),
            replaceEdgeRecord: (known, record) => {
                if (known.edge) {
                    adoptEdgeRecord(known.edge, record as AdHocData);
                } else if (known.pending) {
                    known.pending.record = record;
                } else {
                    this.replaceUnbuiltRecord(known.edgeIndex, record);
                }
            },
            rowsRemoved: (nodes, edges) => {
                this.dropRendered(nodes, edges);
            },
            cleared: () => {
                this.dropEverythingRendered();
            },
            nodeStored: (id, record, index) => {
                if (this.storesWithoutNode(index)) {
                    this.storeUnbuilt(id, record, index);
                    return;
                }

                this.buildNode(id, record, index);
            },
            edgeStored: (edge) => {
                // The rows stored before this edge get their bodies first, as each one's `Node`
                // would have at store time: an edge reaching the layout first makes its ends'
                // bodies in edge order, and a seeded simulation then draws another picture.
                this.layOutArrivedRows();
                this.buildEdge(edge);
            },
            // On the "batched" path a batch's caps, built with its edges, make room once (`poolReserve.ts`).
            edgesArriving: (count) => {
                if (this.graphContext && (this.graphContext.getNodeBatches?.() ?? null) !== null) {
                    armPoolReserve(this.graphContext.getScene(), count, ["caps"]);
                }
            },
            nodesAhead: (total) => {
                this.nodesAnnounced = total;
            },
            nodesArriving: (count) => {
                this.nodesOnceArrived = this.nodes.size + count;
            },
            ceilings: () => this.renderLimits?.ceilings(),
            batched: () => this.renderLimits?.batched() ?? false,
            nodesComing: (total) => {
                this.renderLimits?.nodesComing?.(total);
            },
            nodesArrived: (count) => {
                this.nodesOnceArrived = 0;
                this.layOutArrivedRows();

                // Request layout start and zoom to fit
                this.shouldStartLayout = true;
                this.shouldZoomToFit = true;

                // Process any pending edges whose nodes now exist
                this.processPendingEdges();

                // Emit event to notify graph that data has been added
                this.eventManager.emitDataAdded("nodes", count, true, true, this.cause);
            },
            edgesArrived: (count) => {
                if (this.graphContext && (this.graphContext.getNodeBatches?.() ?? null) !== null) {
                    clearPoolReserve(this.graphContext.getScene(), ["caps"]);
                }

                this.shouldStartLayout = true;
                this.eventManager.emitDataAdded("edges", count, true, false, this.cause);
            },
            loadProgress: (progress) => {
                if (this.graphContext) {
                    this.eventManager.emitDataLoadingProgress(
                        progress.format,
                        progress.bytesRead,
                        progress.fileSize,
                        progress.nodeRecords,
                        progress.edgeRecords,
                        progress.chunks,
                        this.loadId,
                    );
                }
            },
            loadErrors: (format, errors) => {
                if (this.graphContext) {
                    this.eventManager.emitDataLoadingErrorSummary(format, errors, this.loadId);
                }
            },
            loadComplete: (format, report, progress, duration, errors) => {
                const { loadId } = this;
                const emit = (): void => {
                    this.emitLoadComplete(format, report, progress.chunks, duration, errors, loadId);
                };
                if (this.heldLoadEvents === null) {
                    emit();
                } else {
                    this.heldLoadEvents = emit;
                }
            },
            progress: (change) => {
                this.publishProgress(change);
            },
            betweenChunks: (chunks) => {
                const engine = this.graphContext?.getScene().getEngine();
                const lane = this.dispatcher?.lane;
                return this.loadPause(chunks, {
                    rendering: (engine?.activeRenderLoops.length ?? 0) > 0,
                    ...(lane === undefined ? {} : { painted: () => lane.settled() }),
                    held: () => this.drawHeld,
                });
            },
            loadFailed: (format, error, progress) => {
                if (this.graphContext) {
                    const { loadId } = this;
                    // With the line a reader blamed, when it named one.
                    const line: unknown = error instanceof GraphtyError ? error.details.line : undefined;
                    this.eventManager.emitDataLoadingError(error, "parsing", format, {
                        canContinue: false,
                        ...(typeof line === "number" ? { line } : {}),
                        ...(loadId === undefined ? {} : { loadId }),
                    });
                    // Keep existing error event for backward compatibility
                    this.eventManager.emitGraphError(this.graphContext, error, "data-loading", {
                        chunksLoaded: progress.chunks,
                        dataSourceType: format,
                        loadId,
                    });
                }
            },
        };
    }

    /**
     * Build the store, wiring its three freeze callbacks back into this manager.
     *
     * `positionScale` is passed as a thunk rather than a value because the element mutates
     * `config.data.knownFields` in place at run time; a scale captured here would be the one known
     * field that ignored a later change.
     * @returns the new store
     */
    private createStore(): GraphStore {
        return new GraphStore({
            // Read again when the graph is emptied, so a clear takes the setting in force then.
            directed: () => this.styles.config.data.directed,
            positionScale: () => this.styles.config.data.knownFields.positionScale,
            edgeCounter: this.edgeCounter,
            inputs: this.inputs,
            denseEdgeIds: () => this.renderLimits?.batched() === true,
            releaseBuilder: () => this.renderLimits?.batched() === true,
            // The count is read from the store, as the headless session does: a freeze in delivery
            // answers `getSnapshot()` from the snapshot it is delivering.
            onNodeRemap: (remap) => {
                this.walkNodeRemap(remap);
                for (const follower of this.renumberFollowers) {
                    follower.nodes(remap, this.store.getSnapshot().nodeCount);
                }
            },
            onEdgeRemap: (remap) => {
                this.walkEdgeRemap(remap);
                for (const follower of this.renumberFollowers) {
                    follower.edges(remap, this.store.getSnapshot().edgeCount);
                }
            },
            onReplaced: (replacement) => {
                // Before the graph context is set there is nobody to emit to, and nothing has been
                // rendered either -- the event exists so holders can release per-snapshot
                // resources, and at that point there are none.
                if (this.graphContext) {
                    this.eventManager.emitSnapshotReplaced(
                        this.graphContext,
                        replacement.previous,
                        replacement.next,
                        replacement.report,
                    );
                }
            },
        });
    }

    /**
     * Move every render node onto its row in the new snapshot after a compacting freeze.
     *
     * Delivered BEFORE `snapshot-replaced`, so no listener ever reads a `Node.index` that still
     * points into the previous index space.
     * @param remap - the freeze report's nodeRemap: old index -> new index, or INVALID_INDEX for a
     *     node the freeze dropped
     */
    private walkNodeRemap(remap: U32): void {
        const unbuilt = [...this.unbuilt];
        this.unbuilt.clear();
        this.unbuiltIds.clear();
        for (const [index, row] of unbuilt) {
            let moved = remap[index] ?? INVALID_INDEX;
            if (moved === INVALID_INDEX) {
                // A builder put back in place of the one remapped (undo of a replacing load) names
                // none of the old rows; a row it still holds is drawn on its row there, as a kept
                // `Node` is placed by `placeKept`, and one it does not is let go.
                moved = this.store.reads.indexOf(row.id);
                if (moved === INVALID_INDEX) {
                    continue;
                }

                this.graphContext?.getStylePainter?.()?.queue("node", moved);
            }

            this.unbuilt.set(moved, row);
            this.unbuiltIds.set(row.id, moved);
        }

        for (const node of this.nodeMap.built()) {
            // A node that never reached the store carries INVALID_INDEX, which is 0xFFFFFFFF and
            // therefore past the end of the remap: the read is `undefined` and it stays invalid.
            placeNodeRow(node, remap[node.index] ?? INVALID_INDEX);
        }

        this.nodeVersion++;
    }

    /**
     * Re-key {@link edgesByIndex} and every `Edge.index` after a compacting freeze, and drop any
     * pending edge whose store edge died with the freeze.
     * @param remap - the freeze report's edgeRemap: old index -> new index, or INVALID_INDEX
     */
    private walkEdgeRemap(remap: U32): void {
        // In place, column by column: reading a million stored edges out as objects and setting each again
        // was most of a removal's cost (issue #9164).
        this.unbuiltEdges.remap(
            remap,
            (edgeId, row) => {
                this.unbuiltEdgeIds.set(edgeId, row);
            },
            (edgeId) => {
                this.unbuiltEdgeIds.delete(edgeId);
            },
        );

        // An order-keeping renumbering -- every removal -- is kept as runs, and each `Edge` brings its
        // row forward when it is next read: a removal from a million edges places none of them
        // (issue #9164). Only the row-indexed list is renumbered here, in one pass with no `Edge` read.
        const renumbering = this.edgeRenumbering;
        if (renumbering.full) {
            // Every `Edge` is brought forward once in so many renumberings, so the kept runs stay few.
            this.restampEdges(null);
        }

        if (renumbering.record(remap)) {
            this.edgeRows = RowRenumbering.remapRows(this.edgeRows, remap);
        } else {
            this.restampEdges(remap);
        }

        const survivors: PendingEdge[] = [];
        for (const pending of this.pendingEdges) {
            const moved = remap[pending.edgeIndex] ?? INVALID_INDEX;
            if (moved === INVALID_INDEX) {
                // The store edge is gone, so there is no longer anything for the render object to
                // be built FOR.
                this.forgetPending(pending);
                continue;
            }

            pending.edgeIndex = moved;
            survivors.push(pending);
        }

        this.pendingEdges = survivors;
    }

    /**
     * Place every `Edge` on its row again, through a renumbering that cannot be kept as runs, and
     * let go of the runs kept: a walk of every edge, once in many renumberings.
     * @param remap - The renumbering, or null to bring each forward to the rows it has now.
     */
    private restampEdges(remap: U32 | null): void {
        const before = Array.from(this.edgeMap.built(), (edge) => [edge, edge.index] as const);
        this.edgeRenumbering.restart();
        this.edgeRows = [];
        for (const [edge, row] of before) {
            const moved = remap === null ? row : (remap[row] ?? INVALID_INDEX);
            placeEdgeRow(edge, moved, this.edgeRenumbering);
            if (moved !== INVALID_INDEX) {
                this.edgeRows[moved] = edge;
            }
        }
    }

    /**
     * File a pending edge under its endpoint pair.
     * @param pending - the entry
     */
    private rememberPending(pending: PendingEdge): void {
        let byTarget = this.pendingByPair.get(pending.sourceId);
        if (!byTarget) {
            byTarget = new Map();
            this.pendingByPair.set(pending.sourceId, byTarget);
        }

        const parallel = byTarget.get(pending.targetId);
        if (parallel) {
            parallel.push(pending);
            return;
        }

        byTarget.set(pending.targetId, [pending]);
    }

    /**
     * Take a pending edge out of the pair index, without touching {@link pendingEdges} itself.
     * @param pending - the entry
     */
    private forgetPending(pending: PendingEdge): void {
        const byTarget = this.pendingByPair.get(pending.sourceId);
        const parallel = byTarget?.get(pending.targetId);
        if (!byTarget || !parallel) {
            return;
        }

        const at = parallel.indexOf(pending);
        if (at !== -1) {
            parallel.splice(at, 1);
        }

        if (parallel.length === 0) {
            byTarget.delete(pending.targetId);
        }

        if (byTarget.size === 0) {
            this.pendingByPair.delete(pending.sourceId);
        }
    }

    /**
     * Every edge the graph already holds between one ordered pair, built or still pending.
     * @param sourceId - the source endpoint id
     * @param targetId - the target endpoint id
     * @returns the existing edges, oldest first; empty when the pair is new
     */
    private existingBetween(sourceId: NodeIdType, targetId: NodeIdType): ExistingEdge[] {
        // Builds no `Edge`: an edge stored with none is built when its row is painted, in row order, as the objects
        // path builds every one. Building the first of a pair when its repeat arrives drew it under the rows before it.
        const found: ExistingEdge[] = [];
        if (isStorableId(sourceId) && isStorableId(targetId)) {
            const { builder } = this.store;
            const u = builder.indexOf(sourceId);
            const v = builder.indexOf(targetId);
            if (u !== INVALID_INDEX && v !== INVALID_INDEX) {
                for (const e of builder.findEdges(u, v)) {
                    // A row with neither is pending, and is found below by its pair.
                    const edge = this.edgeRows[e] ?? null;
                    const source = edge?.srcId ?? this.unbuiltEdges.sourceAt(e);
                    if (source !== undefined && builder.indexOf(source) === u) {
                        found.push({ edgeIndex: e, edge, pending: null });
                    }
                }
            }
        }

        const pending = this.pendingByPair.get(sourceId)?.get(targetId) ?? [];
        return [...found, ...pending.map((entry) => ({ edgeIndex: entry.edgeIndex, edge: null, pending: entry }))];
    }

    /**
     * Hand an edge stored with no `Edge` the record a repeat policy replaced its own with, which its `Edge` is built
     * from.
     * @param row - Its row.
     * @param record - The record.
     */
    private replaceUnbuiltRecord(row: number, record: Record<string | number, unknown>): void {
        const stored = this.unbuiltEdges.get(row);
        if (stored !== undefined && stored.record !== IN_SLICE) {
            this.unbuiltEdges.set(row, { ...stored, record });
        }
    }

    /**
     * Discard the store and everything keyed into it, and start a fresh one.
     *
     * The builder's own `clear()` would drop the DECLARED columns along with the data, so the seed
     * and edge-id columns -- and the handles this manager holds for them -- would all have to be
     * re-made at the call site. A fresh `GraphStore` re-runs those declarations in the one place
     * they are written. The discarded `ElementPositions` goes with it, which is correct: a cleared
     * dataset has no coordinates to keep.
     */
    private resetStore(): void {
        this.edgeRows.length = 0;
        this.unbuiltEdges.clear();
        this.unbuiltEdgeIds.clear();
        this.pendingEdges = [];
        this.pendingByPair.clear();
        this.ingest.reset();
        this.store.dispose();
        this.store = this.createStore();
    }

    /**
     * Update the configuration document reference when it changes
     * @param styles - New configuration document to read from
     */
    updateStyles(styles: Styles): void {
        this.styles = styles;
    }

    /**
     * Set the GraphContext for creating nodes and edges
     * @param context - GraphContext instance to use for node/edge creation
     */
    setGraphContext(context: GraphContext): void {
        this.graphContext = context;
    }

    /**
     * Set the layout engine reference for adding nodes/edges
     */
    private layoutEngine?: LayoutEngine;

    /**
     * Set the layout engine reference for managing node and edge positions
     * @param engine - Layout engine instance or undefined to clear
     */
    setLayoutEngine(engine: LayoutEngine | undefined): void {
        this.layoutEngine = engine;
    }

    /**
     * Initializes the data manager
     * @returns Promise that resolves when initialization is complete
     */
    async init(): Promise<void> {
        // DataManager doesn't need async initialization
        return Promise.resolve();
    }

    /**
     * Dispose every node and edge currently held, in the one order that is not wasted work.
     *
     * EDGES BEFORE NODES: an edge reads `srcNode.mesh` / `dstNode.mesh` while tearing itself down
     * and its arrowheads are positioned against those meshes, so a node must still be intact when
     * its edges go.
     *
     * BOTH BEFORE `meshCache.clear()`: the cache disposes the SOURCE meshes, and Babylon disposes
     * a source's instances along with it. Disposing an instance whose source is already gone is
     * wasted work at best; more importantly, everything a node or edge created OUTSIDE the cache
     * -- arrowheads, patterned lines, bezier curves, labels, drag handlers -- is invisible to the
     * cache and is only ever freed here. Before this existed, roughly sixty arrowheads per
     * dataset stayed in the scene forever; see Edge.dispose for the full account.
     *
     * NOTE ON THE LAYOUT ENGINE: `clear()` takes every node and edge out of it before calling
     * this (#121); `dispose()` does not, so there the engine keeps its own lists of these
     * now-disposed objects and UpdateManager can keep walking them. Node and Edge both carry a
     * `disposed` guard for exactly that reason -- without it, the next frame would rebuild the
     * meshes this method just freed.
     */
    private disposeNodesAndEdges(): void {
        this.flushReleasing();
        disposeReleased(this.nodeMap.built(), this.edgeMap.built(), () => {
            for (const edge of this.edgeMap.built()) {
                edge.dispose();
            }

            for (const node of this.nodeMap.built()) {
                node.dispose();
            }
        });
    }

    /**
     * Disposes of the data manager and cleans up all resources
     */
    dispose(): void {
        // Free the per-node and per-edge Babylon resources BEFORE dropping the references to
        // them -- once the maps are cleared nothing can reach those meshes again.
        this.disposeNodesAndEdges();

        // Clear all collections
        this.nodeMap.clear();
        this.edgeMap.clear();
        this.builtEdgesAt.clear();
        this.unfiledEdges = [];
        // Rows stored under "batched" with no `Node`: the node map counts them, so a disposed graph held them.
        this.unbuilt.clear();
        this.unbuiltIds.clear();
        this.unbuiltEdges.clear();
        this.unbuiltEdgeIds.clear();
        this.nodeVersion++;
        this.edgeVersion++;
        this.nodeCache.clear();

        // Drop the graph data itself, not only the render objects built from it.
        this.resetStore();

        // Clear mesh cache
        this.meshCache.clear();
    }

    // Node operations

    /**
     * Adds a single node to the graph
     * @param node - Node data object
     * @param idPath - JMESPath expression to extract node ID from data
     */
    addNode(node: AdHocData, idPath?: string): void {
        this.addNodes([node], idPath);
    }

    /**
     * Replace every node with these, as one step: a node the records name again keeps its row,
     * its position and its edges and takes its new record, and one they no longer name goes, with
     * its edges. A set past the render ceiling
     * is refused with `E_TOO_LARGE` and the step rolls back, so the graph keeps the nodes it had.
     * @param nodes - the nodes the graph should hold afterwards
     * @param idPath - JMESPath expression to extract the id; the configured node id path when unset
     */
    setNodes(nodes: Record<string | number, unknown>[], idPath?: string): void {
        this.ingest.refuseNodeReplacement(nodes, idPath);
        const query = idPath ?? this.styles.config.data.knownFields.nodeIdPath;
        const held = new Map([...this.nodes].map(([id, node]) => [id, node.data]));
        const command = replaceNodesCommand(held, nodes, query);
        if (this.dispatcher === null) {
            for (const step of command.steps) {
                this.write((step as { mutation: DataMutation }).mutation);
            }

            return;
        }

        this.dispatchEdit(command);
    }

    /**
     * Adds multiple nodes to the graph
     * @param nodes - Array of node data objects
     * @param idPath - JMESPath expression to extract node ID from data
     */
    addNodes(nodes: Record<string | number, unknown>[], idPath?: string): void {
        if (this.dispatcher === null) {
            this.ingest.addNodes(nodes, idPath, this.graph.writer(null, this.store));
            return;
        }

        this.dispatchEdit({
            op: "data.apply",
            mutation: { kind: "add-nodes", records: nodes, ...(idPath === undefined ? {} : { idPath }) },
        });
    }

    /**
     * Hand the layout the rows stored with no `Node` since it was last handed any.
     */
    private layOutArrivedRows(): void {
        const rows = this.arrivedRows;
        this.arrivedRows = [];
        if (rows.length > 0) {
            this.layoutRows?.(rows);
        }
    }

    /**
     * The record keys of the render objects built from the element's own defaults whose rows no
     * pass has painted since. An import builds each chunk as it reads it, ahead of the pass that
     * paints it; until that pass has painted them and a frame's update has applied the paint, no
     * frame is drawn ({@link drawHeld}), so none shows an element in the defaults.
     */
    private readonly unpainted = new Set<string>();

    /**
     * The edges stored with no `Edge` ({@link storeUnbuiltEdge}) that hold the frame as {@link unpainted}'s keys do,
     * one byte per edge counter, 1 while unpainted: a million `e:<id>` strings cost a load 2 s (cosmos-gap.md G8).
     */
    private unpaintedEdges = new Uint8Array(0);

    /** How many of {@link unpaintedEdges} are set. */
    private unpaintedEdgeCount = 0;

    /** Rows painted since the last frame's update applied what the painter had queued. */
    private paintUndrawn = false;

    /**
     * The waiting edges built since the last pass took them: an edge whose endpoint arrived in a
     * later chunk is built then, and its record is not among that pass's dirty keys.
     */
    private lateEdges: { readonly row: number; readonly key: string }[] = [];

    /** The keys of the late edges the pass now painting took; see {@link takeLateEdgeRows}. */
    private lateKeysPainting: readonly string[] = [];

    /**
     * Note a render object built from the defaults, and queue its row to be drawn: the pass that
     * paints the row may already have run, its paint taken by a frame before this object existed.
     * @param key - Its record key in the graph slice.
     * @param target - Node or edge.
     * @param index - Its row.
     */
    private builtUnpainted(key: string, target: "node" | "edge", index: number): void {
        this.unpainted.add(key);
        this.graphContext?.getStylePainter?.()?.queue(target, index, true);
    }

    /**
     * {@link builtUnpainted} for an edge stored with no `Edge`, held by its counter and not by a key.
     * @param counter - Its edge counter.
     * @param index - Its row.
     */
    private storedUnpainted(counter: number, index: number): void {
        if (counter >= this.unpaintedEdges.length) {
            const grown = new Uint8Array(Math.max(counter + 1, this.unpaintedEdges.length * 2, 1024));
            grown.set(this.unpaintedEdges);
            this.unpaintedEdges = grown;
        }

        if (this.unpaintedEdges[counter] === 0) {
            this.unpaintedEdges[counter] = 1;
            this.unpaintedEdgeCount++;
        }

        this.graphContext?.getStylePainter?.()?.queue("edge", index, true);
    }

    /**
     * Note painted the edges stored with no `Edge` that a lane key names, by counter.
     * @param key - The lane key: `e:<id>`, `e+:<first>:<count>`, or any other, which names none.
     */
    private paintedStored(key: string): void {
        let first = INVALID_INDEX;
        let end = INVALID_INDEX;
        if (key.startsWith("e:")) {
            first = edgeCounterOf(key.slice(2));
            end = first + 1;
        } else if (key.startsWith("e+:")) {
            const [from, count] = key.slice(3).split(":").map(Number);
            first = from;
            end = from + count;
        }

        const flags = this.unpaintedEdges;
        for (let counter = Math.max(first, 0); counter < Math.min(end, flags.length); counter++) {
            if (flags[counter] === 1) {
                flags[counter] = 0;
                this.unpaintedEdgeCount--;
            }
        }
    }

    /** Forget every edge stored with no `Edge` that held the frame. */
    private clearStoredUnpainted(): void {
        this.unpaintedEdges = new Uint8Array(0);
        this.unpaintedEdgeCount = 0;
    }

    /**
     * Take the rows of the waiting edges built since the last pass took them, for the pass to
     * paint with its own rows; {@link notePainted} then counts them painted.
     * @returns Their rows.
     * @internal
     */
    takeLateEdgeRows(): number[] {
        const taken = this.lateEdges;
        this.lateEdges = [];
        this.lateKeysPainting = taken.map((late) => late.key);
        return taken.map((late) => late.row);
    }

    /**
     * Note that the style stack has painted the rows of some records (and the late edges last
     * taken), or of every record.
     * @param dirty - The keys of the records painted, or null for the whole graph.
     * @internal
     */
    notePainted(dirty: ReadonlySet<string> | null): void {
        const before = this.unpainted.size + this.unpaintedEdgeCount;
        if (dirty === null) {
            this.unpainted.clear();
            this.clearStoredUnpainted();
        } else {
            for (const key of [...dirty, ...this.lateKeysPainting]) {
                this.unpainted.delete(key);
                if (this.unpaintedEdgeCount > 0) {
                    this.paintedStored(key);
                }

                // A batched add's range key names its edges' per-edge keys (cosmos-gap.md G4).
                if (key.startsWith("e+:") && this.unpainted.size > 0) {
                    forEachEdgeOfKey(key, (id) => this.unpainted.delete(`e:${id}`));
                }
            }
        }

        this.lateKeysPainting = [];
        this.paintUndrawn ||= this.unpainted.size + this.unpaintedEdgeCount < before;
    }

    /**
     * Note that a frame's update has applied everything the painter had queued.
     * @internal
     */
    notePaintDrawn(): void {
        this.paintUndrawn = false;
    }

    /**
     * Hold the frames until a frame's update has applied the paint queued so far: rows queued to be
     * painted again onto new sources (a switch between 2D and 3D) are drawn whole, never part way.
     * @internal
     */
    notePaintQueued(): void {
        this.paintUndrawn = true;
    }

    /**
     * Whether a frame drawn now would show an element in the defaults: one was built from them
     * and its style is not painted, or painted and not yet applied.
     * @returns True while the frames should wait.
     * @internal
     */
    get drawHeld(): boolean {
        return this.unpainted.size > 0 || this.unpaintedEdgeCount > 0 || this.paintUndrawn;
    }

    /**
     * Build the render object for a node the store has just taken.
     * @param nodeId - the node id
     * @param node - the raw record
     * @param index - the row the store gave it; INVALID_INDEX for an id graph-format will not
     *     take, and the node renders anyway. See the class comment.
     * @param late - For a row stored earlier, which already emitted `node-add-before` and held the
     *     draw: `look` is what a batch drew it as, for the `Node` to be built from the same source and
     *     take the paint it had, as the row's `Node` would have had them built at store time, and
     *     `paint` is the paint it is about to take. Null for a new row, which announces itself and
     *     holds the draw for the pass that paints it.
     * @param late.look - What a batch drew the row as, or null.
     * @param late.paint - The row's paint, or null with no session painter.
     * @param late.paintedNow - Whether the caller paints the row on this frame, so its paint is not queued.
     * @returns the `Node`
     */
    private buildNode(
        nodeId: NodeIdType,
        node: Record<string | number, unknown>,
        index: number,
        late: {
            look: { sourcePaint: NodePaint; paint: NodePaint } | null;
            paint: NodePaint | null;
            paintedNow?: boolean;
        } | null = null,
    ): Node {
        if (!this.graphContext) {
            throw new Error("GraphContext not set. Call setGraphContext before adding nodes.");
        }

        // The element's own defaults, because the row index the session's paint is addressed
        // by is assigned on the line below this one. The pass that paints the row replaces it,
        // and no frame is drawn before then. A row stored earlier with no Node keeps its key
        // among the unpainted until a pass paints it; once painted, no pass will come for it,
        // so its paint is queued and only the next frame's update is waited for.
        const announce = late === null;
        if (announce) {
            this.builtUnpainted(`n:${JSON.stringify(nodeId)}`, "node", index);
        } else {
            // Not for a row a repaint batch took and paints on this frame: queued again, it was painted a second time
            // once the batch had gone round every row, so turning labels on at 10,000 nodes left the queue at 9,999
            // for 30 frames of label builds and then went over every row again (issue #11649).
            if (late.paintedNow !== true) {
                this.graphContext.getStylePainter?.()?.queue("node", index);
            }

            // A `Node` built with its row's paint is painted before any frame (`paintBuiltRow`), so no frame need wait
            // for it. Held until the painter's queue empties, a label build spread over frames under "batched" (each
            // labeled row builds its `Node`) drew no frame until its last row: 0.5-1 s at 1,000-5,000 nodes.
            this.paintUndrawn ||= late.paint === null;
        }

        // A row stored earlier is built from the paint it is about to take, so that paint keeps the
        // mesh: built from the defaults, a fallback style (a border, a glow) rebuilt it at once, and
        // a mesh rebuilt outside a bulk teardown costs a pass over every scene list.
        const rowPaint = late?.paint ?? null;
        const look = late?.look ?? null;
        // A row stored earlier arrived then, not now: a node a layer's style pass builds plays no
        // entrance for that layer's add (design/rendering/shader-styles.md section 3.2, issue #9447).
        // With no drawing yet, the row arrived before there was one, so it arrived into none.
        const arrivedAt = announce
            ? undefined
            : (NodeShaderDrawing.peek(this.graphContext.getScene())?.rowArrivalOf(nodeId) ?? Number.NEGATIVE_INFINITY);
        const n = new Node(
            this.graphContext,
            nodeId,
            look?.sourcePaint ?? rowPaint ?? bootstrapNodePaint(this.arrivesAtLowDetail()),
            node as AdHocData,
            {
                pinOnDrag: this.graphContext.getConfig().pinOnDrag,
                ...(arrivedAt === undefined ? {} : { arrivedAt }),
                // painted below, before any frame, and synced to its batch then: no instance for the batch to drop
                ...(rowPaint !== null && this.graphContext.getNodeBatches?.()?.drawsBuilt(rowPaint) === true
                    ? { drawnByBatch: true }
                    : {}),
            },
        );
        if (look !== null) {
            n.takeDrawnPaint(look.paint);
        }
        this.builtNodes++;
        // A Node built where its row already is moves no row, and only a walk of every Node finds it (#9739).
        this.graphContext.getRowTable?.()?.moveLog.nodeMoved();
        placeNodeRow(n, index);
        this.nodeCache.set(nodeId, n);
        this.nodeMap.set(nodeId, n);
        this.nodeVersion++;

        // Add to layout engine if it exists
        if (this.layoutEngine) {
            layoutEngineInternals.addNode(this.layoutEngine, n);
        }
        this.graphContext.getUpdateManager?.().placeBuiltNode(n);

        // after the engine has it: drawing reads its place from the engine
        if (rowPaint !== null) {
            this.paintBuiltRow(n, rowPaint);
        }

        // Emit node added event
        if (announce) {
            this.eventManager.emitNodeEvent("node-add-before", {
                nodeId,
                metadata: node,
            });
        }

        return n;
    }

    /**
     * Whether a node built now is drawn at low detail by the pass that first paints it: the graph's nodes, the batch
     * being stored included, pass `limits.fullDetailTriangleBudget` (`StylePainter`'s `coarsened`).
     * @returns True to build it from the low-detail bootstrap paint.
     */
    private arrivesAtLowDetail(): boolean {
        const budget = this.renderLimits?.fullDetailTriangleBudget?.();
        return budget !== undefined && fullDetailOverBudget(this.nodesOnceStored, budget);
    }

    /**
     * Draw a `Node` built for a row a batch drew with no `Node` as that row was drawn, at once: a
     * caller that asked for the `Node` reads its mesh and place before the next frame paints it.
     * @param node - The new `Node`.
     * @param paint - Its row's paint.
     */
    private paintBuiltRow(node: Node, paint: NodePaint): void {
        if (this.builtTogether === null) {
            paintBuilt([[node, paint]]);
        } else {
            this.builtTogether.push([node, paint]);
        }
    }

    /** The rows built while {@link buildRowsTogether} runs, with their paint; null outside it. */
    private builtTogether: [Node, NodePaint][] | null = null;

    /**
     * See `dataManagerInternals.buildRowsTogether`. Nested calls join the outermost one.
     * @param work - Builds the rows.
     * @returns What `work` returns.
     */
    private buildRowsTogether<T>(work: () => T): T {
        if (this.builtTogether !== null) {
            return work();
        }

        const built: [Node, NodePaint][] = [];
        this.builtTogether = built;
        // A built row a batch draws trades its new mesh for an anchor when painted: those go together too (#10018).
        return disposeSwappedTogether(() => {
            try {
                return work();
            } finally {
                this.builtTogether = null;
                paintBuilt(built);
            }
        });
    }

    /**
     * Store a row with no `Node`: drawn by its batch, handed to the layout with the next rows that
     * arrive, and announced with `node-add-before` as its `Node` would have been.
     * @param id - The id.
     * @param record - The record.
     * @param index - Its row.
     */
    private storeUnbuilt(id: NodeIdType, record: Record<string | number, unknown>, index: number): void {
        this.graphContext?.getNodeBatches?.()?.prepareSource(bootstrapNodePaint());
        this.unbuilt.set(index, { id, record: fromColumns(record) ? IN_SLICE : record });
        this.unbuiltIds.set(id, index);
        if (this.graphContext !== null) {
            NodeShaderDrawing.peek(this.graphContext.getScene())?.rowArrived(id);
        }

        this.arrivedRows.push(id);
        this.builtUnpainted(`n:${JSON.stringify(id)}`, "node", index);
        this.nodeVersion++;
        this.eventManager.emitNodeEvent("node-add-before", { nodeId: id, metadata: record });
    }

    /**
     * Whether a row the store has just taken is drawn with no `Node`: under `"batched"`, with
     * batches to draw it, a row in the store, and a layout that places rows it was never handed.
     * @param index - The row.
     * @returns True to store it with no `Node`.
     */
    private storesWithoutNode(index: number): boolean {
        return (
            index !== INVALID_INDEX &&
            this.layoutRows !== null &&
            this.renderLimits?.batched() === true &&
            (this.graphContext?.getNodeBatches?.() ?? null) !== null
        );
    }

    /**
     * The row of an id stored with no `Node`.
     * @param id - The id.
     * @returns Its row, or INVALID_INDEX when it has a `Node` or is not stored.
     */
    private unbuiltRowOf(id: NodeIdType): number {
        // By its own map, not the store's: a row the store has just let go (undo of its add) is
        // still drawn, and still has to be found to be torn down.
        return this.unbuiltIds.get(id) ?? INVALID_INDEX;
    }

    /**
     * A row's record as this manager keeps it, read from the graph slice when the slice holds it as
     * columns ({@link IN_SLICE}).
     * @param id - The node.
     * @param record - What this manager keeps.
     * @returns The record.
     */
    private recordOf(id: NodeIdType, record: Record<string | number, unknown>): Record<string | number, unknown> {
        return record === IN_SLICE ? (this.graph.slice.nodes.get(id) ?? record) : record;
    }

    /**
     * Build the `Node` of a row stored with no `Node`, which then draws the row in its place.
     * @param id - The id.
     * @param paintedNow - Whether the caller paints the row on this frame, so its paint is not queued.
     * @param paint - The row's paint, when the caller read it already outside a pass: read again here, every row a
     *     label build built was read twice, about 0.07 ms a row at 50,000 nodes (issue #11695).
     * @returns The `Node`, or undefined for an id with no such row.
     */
    private buildRow(id: NodeIdType, paintedNow = false, paint?: NodePaint): Node | undefined {
        const index = this.unbuiltRowOf(id);
        const row = this.unbuilt.get(index);
        if (row === undefined) {
            return undefined;
        }

        this.unbuilt.delete(index);
        this.unbuiltIds.delete(id);
        const batches = this.graphContext?.getNodeBatches?.();
        // The `Node` is built from the source the batch drew the row from only while the row's
        // paint keeps that source; under a paint that does not (a restyle that borders it) it is
        // built from that paint, which keeps the mesh: built from the old source, the paint would
        // rebuild it at once, and each such rebuild is a pass over every scene list.
        //
        // Not while a pass is painting (`StylePainter.settledNodePaint`): the row is queued, so the
        // frame after the pass draws it; until then the `Node` keeps the look the batch drew it with.
        //
        // Nor for a row no frame has drawn yet whose paint is waiting for one: it is built from the defaults, as the
        // objects path built it, and that frame paints it among the other rows, in row order. Painted at once, it made
        // its look's meshes before every other look's, and drew under them where the objects path draws it over
        // (issue #9185).
        const painter = this.graphContext?.getStylePainter?.();
        const drawn = batches?.lookOf(index) ?? null;
        const undrawn = drawn === null && painter?.isNodePending(index) === true;
        const rowPaint = undrawn ? null : (paint ?? painter?.settledNodePaint(index) ?? null);
        const look = rowPaint !== null && batches?.keepsLook(index, rowPaint) === false ? null : drawn;
        batches?.unpaintRow(index);
        const before = this.nodeVersion;
        const node = this.buildNode(id, this.recordOf(id, row.record), index, { look, paint: rowPaint, paintedNow });
        // Built at its new size, its paint sees no resize, and the batch it left no longer draws it to
        // see one: what that paint would have told the layout and the node's edges is told here.
        if (drawn !== null && look === null && rowPaint !== null) {
            nodeResizedFrom(node, drawn.paint.style, rowPaint.style);
        }

        // Not painted yet, but placed: paintBuilt places a node it paints, and with no paint nothing else put this one
        // where its layout has it before the frames that paint it, which left it at the mesh template's place.
        if (undrawn) {
            node.update();
        }

        this.lateNodeVersions += this.nodeVersion - before;
        this.graphContext?.getUpdateManager?.().adoptBuiltNode(node);
        return node;
    }

    /**
     * Forget a row stored with no `Node`, and stop drawing it.
     * @param index - The row.
     */
    private dropUnbuilt(index: number): void {
        const row = this.unbuilt.get(index);
        this.unbuilt.delete(index);
        // Only while the id still names this row: a replacing load may have stored it on another.
        if (row !== undefined && this.unbuiltIds.get(row.id) === index) {
            this.unbuiltIds.delete(row.id);
        }

        this.graphContext?.getNodeBatches?.()?.unpaintRow(index);
        // An engine that takes rows as bodies holds one for the row; one left behind keeps pushing the rest.
        const engine = this.layoutEngine;
        if (row !== undefined) {
            layoutEngineInternals.rowTaker(engine)?.removeRows([row.id]);
        }
    }

    /**
     * Forget the rows stored with no `Node` among some ids, which the store may no longer hold.
     * @param ids - The ids.
     * @returns The ids that were such rows.
     */
    private dropUnbuiltIds(ids: ReadonlySet<NodeIdType>): Set<NodeIdType> {
        const dropped = new Set<NodeIdType>();
        for (const id of ids) {
            const index = this.unbuiltIds.get(id);
            if (index !== undefined) {
                this.dropUnbuilt(index);
                dropped.add(id);
            }
        }

        return dropped;
    }

    /**
     * Build the render objects for pending edges whose nodes now exist.
     *
     * Called after nodes are added. Only the RENDER object was deferred: every one of these edges
     * is already in the store, which is why the entry carries the index the builder gave it.
     */
    private processPendingEdges(): void {
        if (this.pendingEdges.length === 0) {
            return;
        }

        // Try to process all pending edges
        const stillPending: PendingEdge[] = [];

        for (const pending of this.pendingEdges) {
            // No JMESPath and no resolution here: `addEdges` already decided what this record's
            // endpoints are and wrote them onto the entry, so a deferred edge can no longer
            // resolve differently from an immediate one.
            const { record, sourceId, targetId, edgeIndex, edgeId } = pending;

            // Check if both nodes now exist. `has`, not `get`: the edge reaches its ends through its
            // accessors, so building it needs neither end's `Node`.
            if (!this.nodeCache.has(sourceId) || !this.nodeCache.has(targetId)) {
                // Nodes still don't exist, keep it pending
                stillPending.push(pending);
                continue;
            }

            this.forgetPending(pending);

            // A waiting edge is stored as one that never waited is: with no `Edge` when the element says so.
            // Without this every edge that arrived before its ends got an `Edge`.
            if (this.storesWithoutEdge(pending)) {
                this.storeUnbuiltEdge(pending);
            } else {
                this.buildPendingEdge(pending);
            }

            this.lateEdges.push({ row: edgeIndex, key: `e:${edgeIdOf(edgeId)}` });

            // Emit edge added event
            this.eventManager.emitEdgeEvent("edge-add-before", {
                srcNodeId: sourceId,
                dstNodeId: targetId,
                metadata: record,
            });
        }

        // Update the queue with edges that still couldn't be processed
        this.pendingEdges = stillPending;
    }

    /**
     * Build the `Edge` of a waiting edge whose ends are now stored, and hand it to the layout.
     * @param pending - The edge.
     */
    private buildPendingEdge(pending: PendingEdge): void {
        const { record, sourceId, targetId, edgeIndex, edgeId } = pending;
        // No duplicate check. A second edge between the same pair is a second EDGE, and the
        // repeat policy already decided that in `addEdges`, before the store was told. The
        // check that used to be here dropped a render object for an edge the snapshot holds,
        // which left a store edge with no `Edge` and a permanently occupied index slot.
        const opts = {};
        if (!this.graphContext) {
            throw new Error("GraphContext not set. Call setGraphContext before adding edges.");
        }

        const e = new Edge(
            this.graphContext,
            sourceId,
            targetId,
            edgeId,
            bootstrapEdgePaint(this.store.directed),
            record as AdHocData,
            opts,
        );
        this.registerEdge(e, edgeIndex, edgeId);
        this.builtUnpainted(`e:${edgeIdOf(edgeId)}`, "edge", edgeIndex);

        // Add to layout engine if it exists
        if (this.layoutEngine) {
            layoutEngineInternals.addEdge(this.layoutEngine, e);
        }
    }

    /**
     * Record a freshly built render edge in all three of the places that index it.
     * @param edge - the new render object
     * @param edgeIndex - the index the builder gave this edge. Never INVALID_INDEX: an edge whose
     *     endpoint ids graph-format will not store is rejected before it reaches here
     * @param counter - the edge's counter, the number its id prints
     */
    private registerEdge(edge: Edge, edgeIndex: number, counter: number): void {
        this.builtEdges++;
        placeEdgeRow(edge, edgeIndex, this.edgeRenumbering);
        this.edgeRows[edgeIndex] = edge;
        this.noteBuilt(edge, counter);
        this.edgeMap.set(edge.id, edge);
        this.indexBuiltEdge(edge);
        this.edgeSetChanged(edge.srcId, edge.dstId);
    }

    /**
     * Queue a built `Edge` to be filed under its ends; see {@link unfiledEdges}. Torn-down `Edge`s left in the queue
     * are dropped once they outnumber the live ones, so builds and teardowns with no read between keep it bounded.
     * @param edge - The edge.
     */
    private indexBuiltEdge(edge: Edge): void {
        this.unfiledEdges.push(edge);
        if (this.unfiledEdges.length > 2 * this.edgeMap.builtView().size + DEAD_QUEUE_SLACK) {
            this.unfiledEdges = this.unfiledEdges.filter((queued) => this.isLive(queued));
        }
    }

    /**
     * Whether a built `Edge` has not been torn down since.
     * @param edge - The edge.
     * @returns Whether the edge map still holds it.
     */
    private isLive(edge: Edge): boolean {
        return this.edgeMap.builtOf(edge.id) === edge;
    }

    /**
     * A node's built `Edge`s, building none, and filing the queued ones only once that is cheap.
     *
     * Filing every queued `Edge` costs the whole queue: after a restyle under "batched" turned a million arrowed
     * edges into `Edge`s, the first hover filed them all and took half a second (issue #10028). So while the queue
     * is long, a stored node's edges are read from the store's incidence lists in O(degree), and a node the store no
     * longer holds (a reconcile tearing it down) has the queue scanned for it. The degrees walked are counted, and once
     * they reach the queue's length the queue is filed and the index answers again: a single hover never pays for the
     * whole queue, and a pass over many nodes (a running layout, a node-size restyle) pays for it at most twice.
     * @param id - The node's id.
     * @returns They.
     */
    private builtEdgesOf(id: NodeIdType): Iterable<Edge> {
        if (this.edgeMap.builtView().size === 0) {
            return [];
        }

        if (this.unfiledEdges.length > 0 && this.store.reads.indexOf(id) === INVALID_INDEX) {
            return this.builtEdgesAtAny(new Set([id]));
        }

        if (this.unfiledEdges.length > 0) {
            const counters = this.store.incidentEdgeIds([id]);
            this.walkedUnfiled += counters.length;
            if (this.walkedUnfiled < this.unfiledEdges.length) {
                const edges: Edge[] = [];
                for (const counter of counters) {
                    const edge = this.edgeMap.builtOf(edgeIdOf(counter));
                    if (edge !== undefined) {
                        edges.push(edge);
                    }
                }

                this.walkedByEnd += edges.length;
                return edges;
            }
        }

        this.fileBuiltEdges();
        const filed = this.builtEdgesAt.get(id);
        this.walkedByEnd += filed?.size ?? 0;
        return filed ?? [];
    }

    /**
     * The built `Edge`s at any of some nodes, filing none: the filed ones from the index, the queued ones by one scan
     * of the queue, which costs far less than filing it.
     * @param ids - The nodes.
     * @returns The edges, each once.
     */
    private builtEdgesAtAny(ids: ReadonlySet<NodeIdType>): Edge[] {
        const edges = new Set<Edge>();
        for (const id of ids) {
            for (const edge of this.builtEdgesAt.get(id) ?? []) {
                edges.add(edge);
            }
        }

        for (const edge of this.unfiledEdges) {
            if ((ids.has(edge.srcId) || ids.has(edge.dstId)) && this.isLive(edge)) {
                edges.add(edge);
            }
        }

        this.walkedByEnd += edges.size;
        return [...edges];
    }

    /** File every queued `Edge` that is still built under each of its ends, in the order they were built. */
    private fileBuiltEdges(): void {
        this.walkedUnfiled = 0;
        if (this.unfiledEdges.length === 0) {
            return;
        }

        const edges = this.unfiledEdges;
        this.unfiledEdges = [];
        this.walkedByEnd += edges.length;
        for (const edge of edges) {
            if (this.isLive(edge)) {
                this.indexBuiltEdgeAt(edge.srcId, edge);
                this.indexBuiltEdgeAt(edge.dstId, edge);
            }
        }
    }

    /**
     * File a built `Edge` under one of its ends.
     * @param end - The end's id.
     * @param edge - The edge.
     */
    private indexBuiltEdgeAt(end: NodeIdType, edge: Edge): void {
        const at = this.builtEdgesAt.get(end);
        if (at === undefined) {
            this.builtEdgesAt.set(end, new Set([edge]));
        } else {
            at.add(edge);
        }
    }

    /**
     * Take a torn-down `Edge` out of {@link builtEdgesAt}. One still queued is left there, and filing and the scan
     * skip it, since the edge map no longer holds it: filing the whole queue here made the first removal after a
     * restyle that built a million `Edge`s take half a second (issue #10028).
     * @param edge - The edge.
     */
    private unindexBuiltEdge(edge: Edge): void {
        for (const end of [edge.srcId, edge.dstId]) {
            const at = this.builtEdgesAt.get(end);
            if (at?.delete(edge) === true && at.size === 0) {
                this.builtEdgesAt.delete(end);
            }
        }
    }

    /**
     * Gets a node by its ID, in either of the two types an integer id can be written as.
     *
     * The map is keyed on the id the source file carried, untouched: GML parses a bare integer
     * with `parseInt`, so the shipped Karate Club and Football samples hold NUMBER keys, while
     * every id that has been through a URL, a DOM attribute, a JSON document or a consumer's own
     * UI is a string by the time it comes back. `Map.get("34")` misses the key `34` in silence --
     * no throw, no event -- so `pin`, `selectNode` and `zoomToNodes` were no-ops on exactly those
     * samples, and the one consumer carried its own retry for the two verbs whose return value
     * made the miss detectable at all.
     *
     * The exact key always wins, so a graph holding both `34` and `"34"` is unaffected. The
     * retry is integers only: a float or a hexadecimal id would round-trip through `Number` into
     * a different value than the file carried, and finding an id the file never had is worse
     * than a lookup that missed.
     * @param nodeId - Node identifier
     * @returns Node instance or undefined if not found
     */
    getNode(nodeId: NodeIdType): Node | undefined {
        const exact = this.nodes.get(nodeId);
        if (exact !== undefined) {
            return exact;
        }

        const other = otherIdSpelling(nodeId);
        return other === undefined ? undefined : this.nodes.get(other);
    }

    /**
     * The edges attached to a node that have render objects, found through the store's incidence
     * lists in O(degree) rather than by walking every edge.
     * @param node - The node.
     * @returns Their ids.
     * @internal
     */
    incidentEdgeIds(node: Node): EdgeId[] {
        return this.incidentEdgeIdsOf(node.id);
    }

    /**
     * See {@link DataManager.incidentEdgeIds}.
     * @param nodeId - The node.
     * @returns The ids of its edges.
     */
    private incidentEdgeIdsOf(nodeId: NodeIdType): EdgeId[] {
        const ids: EdgeId[] = [];
        for (const counter of this.store.incidentEdgeIds([nodeId])) {
            const id = edgeIdOf(counter);
            if (this.edgeMap.has(id)) {
                ids.push(id);
            }
        }

        return ids;
    }

    /**
     * Remove a node AND every edge attached to it, as one undoable step.
     *
     * The cascade is what the name says, and it used to be missing: the store side already
     * tombstoned the incident edges, but their render objects survived with their meshes, their
     * place in the layout engine's own lists and a hard reference to the disposed `Node`. Three
     * things followed from that, all of them visible to a reader. The edge kept drawing, because
     * the frame loop walks the engine's list rather than this manager's. The edge became
     * permanently visible and unfilterable, because the mask application forces an edge with no
     * store row visible. And the removed `Node` stayed reachable through `Edge.srcNode`, so
     * disposing it freed the Babylon resources and not the JavaScript retention -- which on a
     * large graph is the removal leak that matters.
     * @param nodeId - Node identifier to remove
     * @returns the ids of the edges that went with it, or null when there was no such node
     */
    removeNodeAndIncidentEdges(nodeId: NodeIdType): readonly EdgeId[] | null {
        // Through `getNode`, so an id printed as text still names a node the file supplied as a
        // number; the rows are held under the id the node actually carries.
        // `has`, not `get`: a row with no `Node` is removed without building one.
        const id = this.nodes.has(nodeId) ? nodeId : otherIdSpelling(nodeId);
        if (id === undefined || !this.nodes.has(id)) {
            return null;
        }

        this.removedEdges = [];
        this.write({ kind: "remove-nodes", ids: [id] });
        return this.removedEdges;
    }

    /**
     * Carry out one mutation: through the session's dispatcher once bound, so it is a step, or
     * straight through the primitives on a data manager with no session.
     * @param mutation - The mutation.
     */
    private write(mutation: DataMutation): void {
        if (this.dispatcher === null) {
            this.applyMutation(mutation, this.graph.writer(null, this.store));
            return;
        }

        this.dispatchEdit({ op: "data.apply", mutation });
    }

    /**
     * Dispatch an edit in the session's load line (issue #3604): at once, throwing what it throws,
     * when no load asked for earlier is still reading, as a synchronous door always did; otherwise
     * once that load has dispatched, queued behind its step so it lands on what the load loaded. A
     * clear asked for while it waits cancels it. A failure after the wait has no caller to throw
     * to, so it is published as a graph error.
     * @param command - The edit.
     */
    private dispatchEdit(command: SessionCommand): void {
        const { dispatcher } = this;
        if (dispatcher === null) {
            return;
        }

        let waited = false;
        const edit = loadLineOf(dispatcher).edit((): Promise<unknown> => {
            if (waited) {
                return dispatcher.dispatch(command);
            }

            dispatcher.dispatchNow(command);
            return Promise.resolve();
        }, undefined);
        waited = true;
        this.lastEdit = edit.then(
            () => undefined,
            (error: unknown) => {
                this.reportEditFailure(error);
            },
        );
    }

    /**
     * Publish an edit's failure that came after it waited in the load line.
     * @param error - What it failed with.
     */
    private reportEditFailure(error: unknown): void {
        this.eventManager.emitGraphError(
            this.graphContext,
            error instanceof Error ? error : new Error(String(error)),
            "other",
        );
    }

    /**
     * Take one render edge out of every structure that holds it, and free its meshes.
     *
     * The store row is NOT released here: this is called both from the node cascade, where the
     * builder has already tombstoned the row, and from `removeEdge`, which releases it itself.
     * @param edge - the edge to tear down
     * @param edgeIndex - the row it occupied, which the caller has in hand
     */
    private teardownEdge(edge: Edge, edgeIndex: number): void {
        this.edgeMap.delete(edge.id);
        this.unindexBuiltEdge(edge);
        // Its bundle's other members are worked out again from the pair; this one has no answer left.
        this.bundles?.byEdge.delete(edge);
        this.edgeSetChanged(edge.srcId, edge.dstId);
        this.edgeRows[edgeIndex] = undefined;
        placeEdgeRow(edge, INVALID_INDEX);

        // Told BEFORE the meshes go, so the engine is never asked to read a position off geometry
        // that is already disposed.
        if (this.layoutEngine) {
            layoutEngineInternals.removeEdge(this.layoutEngine, edge);
        }

        // This is what frees the edge's arrowheads and label, none of which live in the mesh
        // cache -- see Edge.dispose.
        edge.dispose();
    }

    // Edge operations

    /**
     * Adds a single edge to the graph
     * @param edge - Edge data object
     * @param options - the endpoint expressions and the repeat policy for this call
     */
    addEdge(edge: AdHocData, options?: AddEdgesOptions): void {
        this.addEdges([edge], options);
    }

    /**
     * Add edge records to the graph, resolving their endpoints once for the whole batch.
     *
     * THREE THINGS HAPPEN HERE THAT USED TO HAPPEN ELSEWHERE OR NOT AT ALL.
     *
     * The endpoint spelling is decided once per batch and reported, rather than read from two
     * configured paths whose defaults disagreed with every guide the element ships. A batch whose
     * records answer none of the accepted spellings throws instead of quietly producing a graph
     * with nodes and no edges.
     *
     * A record naming an ordered pair the graph already holds is handed to the repeat policy,
     * which by default KEEPS it as a second edge. It used to be dropped before the store could
     * see it, which is why `statistics().repeatedEdgeCount` has always been zero.
     *
     * A record whose endpoint ids graph-format will not store is REJECTED and counted, rather than
     * becoming a render object with no store row -- which is how an edge ended up permanently
     * visible and unfilterable.
     * @param edges - Array of edge data objects
     * @param options - the endpoint expressions and the repeat policy for this call
     * @throws A `GraphtyError` with `E_EDGE_ENDPOINTS_UNRESOLVED` when no spelling answers, and
     *     with `E_DUPLICATE_EDGE` under the `"error"` repeat policy.
     */
    addEdges(edges: Record<string | number, unknown>[], options?: AddEdgesOptions): void {
        if (this.dispatcher === null) {
            this.ingest.addEdges(edges, options, this.graph.writer(null, this.store));
            return;
        }

        this.dispatchEdit({
            op: "data.apply",
            mutation: {
                kind: "add-edges",
                records: edges,
                ...(options?.source === undefined ? {} : { source: options.source }),
                ...(options?.target === undefined ? {} : { target: options.target }),
                ...(options?.repeated === undefined ? {} : { repeated: options.repeated }),
            },
        });
    }

    /**
     * Build the render object for an edge the store has just taken, or defer it until both
     * endpoints have one.
     * @param stored - the edge, its resolved endpoints and the row and counter the store gave it
     */
    private buildEdge(stored: StoredEdge): void {
        const { record: edge, sourceId: srcNodeId, targetId: dstNodeId, edgeIndex, edgeId } = stored;

        // Check if both nodes exist before creating the RENDER object. `has`, not `get`: the edge
        // reaches its ends through its accessors, so building it needs neither end's `Node`.
        if (!this.nodeCache.has(srcNodeId) || !this.nodeCache.has(dstNodeId)) {
            // Defer the render object until the nodes exist
            const pending: PendingEdge = {
                record: edge,
                sourceId: srcNodeId,
                targetId: dstNodeId,
                edgeIndex,
                edgeId,
            };
            this.pendingEdges.push(pending);
            this.rememberPending(pending);
            return;
        }

        if (this.storesWithoutEdge(stored)) {
            this.storeUnbuiltEdge(stored);
        } else {
            this.makeEdge(stored);
        }

        // Emit edge added event
        this.eventManager.emitEdgeEvent("edge-add-before", {
            srcNodeId,
            dstNodeId,
            metadata: edge,
        });
    }

    /**
     * Store an edge whose ends are stored with no `Edge` ({@link storesWithoutEdge}), handed to the layout and
     * queued to be painted as a row line.
     * @param stored - The edge, its ends and its row.
     */
    private storeUnbuiltEdge(stored: StoredEdge): void {
        const { edgeIndex, edgeId } = stored;
        this.unbuiltEdges.set(edgeIndex, fromColumns(stored.record) ? { ...stored, record: IN_SLICE } : stored);
        this.unbuiltEdgeIds.set(edgeId, edgeIndex);
        if (this.graphContext !== null) {
            EdgeShaderDrawing.peek(this.graphContext.getScene())?.rowArrived(edgeIndex);
        }

        // ponytail: one hand-over per edge; buffer them as `arrivedRows` does if a profile shows the calls.
        this.layoutEdgeRows?.add([edgeRowOf(stored)]);
        this.storedUnpainted(edgeId, edgeIndex);
        this.edgeSetChanged(stored.sourceId, stored.targetId);
    }

    /**
     * Whether an edge the store has just taken, with both ends stored, is stored with no `Edge`: when
     * switched on, or, unless switched off, under `"batched"` with row lines to draw it; and always with a
     * row and a layout that takes edge rows.
     * @param stored - The edge.
     * @returns True to store it with no `Edge`.
     */
    private storesWithoutEdge(stored: StoredEdge): boolean {
        if (stored.edgeIndex === INVALID_INDEX || this.layoutEdgeRows === null) {
            return false;
        }

        if (this.edgesUnbuilt !== null) {
            return this.edgesUnbuilt;
        }

        return this.renderLimits?.batched() === true && (this.graphContext?.getEdgeRowLines?.() ?? null) !== null;
    }

    /**
     * Build the `Edge` of an edge whose ends are stored, and register it.
     * @param stored - The edge, its ends and its row.
     * @param announce - False for an edge stored earlier with no `Edge`, whose key a pass may have painted
     *   already, so only its paint is queued (as `buildNode` does for a row with no `Node`).
     * @param queue - With `announce` false: false when the caller paints it now, so it is not painted twice.
     * @param paint - What to build it from, when the caller already holds the paint it is about to draw; the
     *   placeholder ({@link bootstrapEdgePaint}) otherwise.
     * @returns The `Edge`.
     */
    private makeEdge(stored: StoredEdge, announce = true, queue = true, paint: EdgePaint | null = null): Edge {
        const { record: edge, sourceId: srcNodeId, targetId: dstNodeId, edgeIndex, edgeId } = stored;
        if (!this.graphContext) {
            throw new Error("GraphContext not set. Call setGraphContext before adding edges.");
        }

        // An edge stored earlier arrived then, not now: an edge a layer's style pass builds plays no
        // entrance for that layer's add (design/rendering/shader-styles.md section 3.2, issue #9438).
        const drawing = announce ? undefined : EdgeShaderDrawing.peek(this.graphContext.getScene());
        const opts = drawing === undefined ? {} : { arrivedAt: drawing.rowArrivalOf(edgeIndex) };
        const e = new Edge(
            this.graphContext,
            srcNodeId,
            dstNodeId,
            edgeId,
            paint ?? bootstrapEdgePaint(this.store.directed),
            edge as AdHocData,
            opts,
        );
        this.registerEdge(e, edgeIndex, edgeId);
        if (announce) {
            this.builtUnpainted(`e:${edgeIdOf(edgeId)}`, "edge", edgeIndex);
        } else if (queue) {
            this.graphContext.getStylePainter?.()?.queue("edge", edgeIndex);
            this.paintUndrawn = true;
        }

        // Add to layout engine if it exists; an edge it already lays out by row keeps its place there.
        const adopted = !announce && this.layoutEdgeRows?.adopt(edgeIdOf(edgeId), e) === true;
        if (this.layoutEngine && !adopted) {
            layoutEngineInternals.addEdge(this.layoutEngine, e);
        }

        return e;
    }

    /**
     * Build the `Edge` of an edge stored with no `Edge`, which then draws it.
     * @param row - Its row.
     * @param queue - False when the caller paints it now, so its paint is not queued too.
     * @returns The `Edge`, or undefined for a row with no such edge.
     */
    private buildEdgeRow(row: number, queue = true): Edge | undefined {
        const stored = this.unbuiltEdges.get(row);
        if (stored === undefined) {
            return undefined;
        }

        // A row line's paint is one an `Edge` pulls (a straight line, or a lone curve placed below): the `Edge` takes it
        // now, so reading the edge map never shows its placeholder look until the frame loop paints it.
        const lined = queue && this.graphContext?.getEdgeRowLines?.()?.has(row) === true;
        // The layout keeps the row's place for the `Edge` (`adopt`), so it is not dropped here.
        this.forgetUnbuiltEdge(row, false);
        const record =
            stored.record === IN_SLICE
                ? (this.graph.slice.edges.get(edgeIdOf(stored.edgeId)) ?? IN_SLICE)
                : stored.record;
        const painter = this.graphContext?.getStylePainter?.();
        // Not while a pass is painting (`StylePainter.settledEdgePaint`): the row is queued, so the frame after the
        // pass draws it; until then the `Edge` keeps the defaults it is built with.
        const paint = painter?.settledEdgePaint(row) ?? null;
        // A row a pass is still to paint takes that paint then, once: painted now as well, it was painted twice.
        const owed = painter?.isEdgePending(row) === true;
        // Painted in this pass (`queue` false): built from that paint, not from the placeholder the paint would
        // replace at once. Built from the placeholder, each such edge took a cap and a line slot and gave them
        // straight back, and a batch whose last slot leaves is disposed: on "batched", where edges are built one
        // at a time as they are painted, every edge built and disposed whole batches (issue #9181).
        const edge = this.makeEdge({ ...stored, record }, false, queue, queue ? null : paint);
        // A row a style hides draws no line to pull, but its `Edge` must not read as drawn until the next frame.
        if (queue && !owed && paint !== null && (lined || paint.style.visible === false)) {
            edge.applySessionPaint(paint);
        } else if (queue && !lined && paint === null && painter?.isPainting === true) {
            // Mid-pass, a row with no row line was not on screen (a row a style hides draws none), and the pass's paint
            // cannot say yet whether it is hidden: its `Edge` stays hidden until the frame after the pass paints it.
            // Shown with the defaults, a row a style hides drew as a plain line until then.
            const placeholder = bootstrapEdgePaint();
            edge.applySessionPaint({ ...placeholder, style: { ...placeholder.style, visible: false } });
        }

        this.graphContext?.getUpdateManager?.().adoptBuiltEdge(edge);
        // ...but a row line drawn as a curve is placed from its rows (`EdgeRowLines.placeCurves`): its `Edge` is placed
        // now too, so a read of its drawn curve finds it at once, as it found the curve of an `Edge` that drew it before
        if (lined && !owed && paint?.style.line?.bezier === true) {
            edge.update();
        }

        return edge;
    }

    /**
     * Forget an edge stored with no `Edge`.
     * @param row - Its row.
     * @param leaves - False when its `Edge` is being built, which takes over the row's place in the layout.
     */
    private forgetUnbuiltEdge(row: number, leaves = true): void {
        const stored = this.unbuiltEdges.get(row);
        this.unbuiltEdges.delete(row);
        // Its row line goes with it; a built `Edge` draws it from here on.
        this.graphContext?.getEdgeRowLines?.()?.unpaintRow(row);
        // Only while the id still names this row; the layout lets its edge row go with it, before a
        // built `Edge` reaches the engine in its place.
        if (stored !== undefined && this.unbuiltEdgeIds.at(stored.edgeId) === row) {
            this.unbuiltEdgeIds.delete(stored.edgeId);
            if (leaves) {
                this.layoutEdgeRows?.remove([edgeIdOf(stored.edgeId)]);
            }
        }

        if (stored === undefined) {
            this.edgeVersion++;
        } else {
            this.edgeSetChanged(stored.sourceId, stored.targetId);
        }
    }

    /**
     * The edge occupying one store row, whether or not its render object has been built.
     * @param edgeIndex - the row
     * @returns the existing edge, or null when the row is not one this manager holds
     */
    private existingAt(edgeIndex: number): ExistingEdge | null {
        const edge = this.edgesByIndex[edgeIndex];
        if (edge) {
            return { edgeIndex, edge, pending: null };
        }

        if (this.unbuiltEdges.edgeIdAt(edgeIndex) !== undefined) {
            return { edgeIndex, edge: null, pending: null };
        }

        // A linear scan, and deliberately so: it is reached only when `edgeIdPath` is configured
        // AND that identifier has been seen before AND the earlier record's endpoints have still
        // not arrived. The pending queue is empty in every load that supplies nodes before edges.
        const pending = this.pendingEdges.find((entry) => entry.edgeIndex === edgeIndex);
        return pending ? { edgeIndex, edge: null, pending } : null;
    }

    /**
     * {@link dataManagerInternals.edgesJoining}: the builder's incidence lists, or the snapshot's arcs once the builder
     * is let go, as {@link getEdgesBetween} reads them.
     * @param u - One node's row.
     * @param v - The other's.
     * @returns The count.
     */
    private edgesJoining(u: number, v: number): number {
        if (this.store.builderRelease.released) {
            return snapshotRowsBetween(this.getSnapshot(), u, v).size;
        }

        const rows = new Set<number>();
        const { builder } = this.store;
        for (const [from, to] of [
            [u, v],
            [v, u],
        ]) {
            for (const e of builder.findEdges(from, to)) {
                rows.add(e);
            }
        }

        return rows.size;
    }

    /**
     * Gets an edge by its ID
     * @param edgeId - Edge identifier
     * @returns Edge instance or undefined if not found
     */
    getEdge(edgeId: string): Edge | undefined {
        return this.edges.get(edgeId);
    }

    /**
     * Where an edge is drawn among every edge joining the same two nodes, in either direction (a
     * self-loop among the loops on its node): its place, how many there are, and the bundle's
     * first edge, whose direction the fan is measured from. Worked out over the whole edge set
     * once per change to it, so a frame's worth of edges costs one pass, not a walk of each
     * endpoint's edges per edge.
     * @param edge - The edge.
     * @returns Its bundle; a lone edge is a bundle of one.
     */
    drawnBundle(edge: Edge): EdgeBundle {
        if (this.bundles !== null && this.bundles.version !== this.edgeVersion) {
            this.followBundles(this.bundles);
        }

        if (this.bundles?.version !== this.edgeVersion) {
            const byEdge = new Map<Edge, EdgeBundle>();
            // By id, not by `Node`: reading an end's `Node` would build one for a row drawn with none.
            // An edge stored with no `Edge` joins by its row and stays unbuilt: a row line is straight, so it holds its
            // place in the fan without fanning, and building it here took its draw slot after every row painted before.
            const pairs = new Map<NodeIdType, Map<NodeIdType, (Edge | number)[]>>();
            const join = (a: NodeIdType, b: NodeIdType, each: Edge | number): void => {
                let group = pairs.get(a)?.get(b) ?? pairs.get(b)?.get(a);
                if (group === undefined) {
                    group = [];
                    const inner = pairs.get(a) ?? new Map<NodeIdType, (Edge | number)[]>();
                    inner.set(b, group);
                    pairs.set(a, inner);
                }

                group.push(each);
            };
            for (const each of this.edgeMap.built()) {
                join(each.srcId, each.dstId, each);
            }

            this.unbuiltEdges.forEachEnds((row, sourceId, targetId) => {
                join(sourceId, targetId, row);
            });

            const byRow = this.renderLimits?.batched() === true;
            for (const inner of pairs.values()) {
                for (const joined of inner.values()) {
                    if (joined.length > 1) {
                        this.joinBundle(joined, byRow, byEdge);
                    }
                }
            }

            this.bundles = { version: this.edgeVersion, byEdge };
        }

        return this.bundles.byEdge.get(edge) ?? { rank: 0, count: 1, firstSource: edge.srcId, members: [edge] };
    }

    /**
     * Bring {@link drawnBundle}'s answers up to the edge set by working out again only the bundles
     * of the pairs whose edges came or went since, found in the snapshot: one edit costs its pairs'
     * edges, not a pass over a million (issue #9164). Leaves them stale when the log cannot say
     * what changed, for the whole pass.
     * @param bundles - The answers, worked out at an earlier version.
     * @param bundles.version - That version.
     * @param bundles.byEdge - The answers by edge.
     */
    private followBundles(bundles: { version: number; byEdge: Map<Edge, EdgeBundle> }): void {
        const changed = this.edgeSetLog.since(bundles.version, this.edgeVersion);
        // Never a freeze from inside a frame's edge walk: with a change still to be frozen, the
        // whole pass works the bundles out from the edge map, as it always has.
        if (changed === null || this.store.stale) {
            return;
        }

        const byRow = this.renderLimits?.batched() === true;
        for (const { members: joined } of this.membersOfPairs(changed)) {
            // The bundles as they stood: an edge that left keeps no answer, and one left alone is lone.
            for (const each of joined) {
                const stood = typeof each === "number" ? undefined : bundles.byEdge.get(each);
                (stood?.members ?? []).forEach((member) => typeof member !== "number" && bundles.byEdge.delete(member));
            }

            if (joined.length > 1) {
                this.joinBundle(joined, byRow, bundles.byEdge);
            }
        }

        // Building a member's `Edge` above moved the version; what it moved is answered.
        bundles.version = this.edgeVersion;
    }

    /**
     * The `Edge`s joining each of some pairs of nodes, in either direction, building none: the edges
     * an edit between them can move. Each pair once, whichever way round and however often it is
     * named. Read off the snapshot the graph is drawn from. A caller in the middle of placing edges
     * passes `freeze: false`, so no freeze (and the renumbering it can announce) lands under it:
     * while a change is still to be frozen it then answers null, and the caller walks every edge.
     * @param pairs - The pairs, repeats allowed.
     * @param freeze - Whether a change still to be frozen may be frozen now, at a frame's boundary.
     * @returns Each pair's two ends and edges; or null while the snapshot is behind the graph.
     * @internal
     */
    builtEdgesOfPairs(
        pairs: Iterable<readonly [NodeIdType, NodeIdType]>,
        freeze: boolean,
    ): { readonly a: NodeIdType; readonly b: NodeIdType; readonly edges: Edge[]; readonly rows: number[] }[] | null {
        if (!freeze && this.store.stale) {
            return null;
        }

        return this.membersOfPairs(pairs).map(({ a, b, members }) => ({
            a,
            b,
            edges: members.filter((each): each is Edge => typeof each !== "number"),
            rows: members.filter((each): each is number => typeof each === "number"),
        }));
    }

    /**
     * Each of some pairs of nodes once, whichever way round and however often it is named, with
     * {@link pairMembers}'s edges between them, off the current snapshot.
     * @param pairs - The pairs, repeats allowed.
     * @returns Each pair's two ends and members.
     */
    private membersOfPairs(
        pairs: Iterable<readonly [NodeIdType, NodeIdType]>,
    ): { readonly a: NodeIdType; readonly b: NodeIdType; readonly members: (Edge | number)[] }[] {
        const snapshot = this.getSnapshot();
        // Stored pairs by their rows, as one number: a frame after a slice of a paced load reads hundreds of thousands of
        // pairs, and a string key for each took most of the 8 s those reads cost (issue #11656).
        const seenRows = new Set<number>();
        const seen = new Set<string>();
        const found: { readonly a: NodeIdType; readonly b: NodeIdType; readonly members: (Edge | number)[] }[] = [];
        for (const [a, b] of pairs) {
            const u = isStorableId(a) ? snapshot.ids.indexOf(a) : INVALID_INDEX;
            const v = isStorableId(b) ? snapshot.ids.indexOf(b) : INVALID_INDEX;
            if (u === INVALID_INDEX || v === INVALID_INDEX) {
                const key = pairKey(a, b);
                if (!seen.has(key)) {
                    seen.add(key);
                    found.push({ a, b, members: [] });
                }
            } else {
                const key = Math.min(u, v) * snapshot.nodeCount + Math.max(u, v);
                if (!seenRows.has(key)) {
                    seenRows.add(key);
                    found.push({ a, b, members: this.pairMembers(snapshot, u, v) });
                }
            }
        }

        return found;
    }

    /**
     * Every edge joining two nodes, in either direction (a self-loop's when they are one), as
     * {@link drawnBundle} gathers them: the `Edge` of each that has one, in build order on the
     * objects path, and the row of each stored with none.
     * @param snapshot - The current snapshot.
     * @param u - One node's row.
     * @param v - The other's.
     * @returns The members.
     */
    private pairMembers(snapshot: GraphSnapshot, u: number, v: number): (Edge | number)[] {
        const rows = snapshotRowsBetween(snapshot, u, v);
        const built: Edge[] = [];
        const unbuilt: number[] = [];
        for (const row of rows) {
            const edge = this.edgeRows[row];
            if (edge !== undefined) {
                built.push(edge);
            } else if (this.unbuiltEdges.edgeIdAt(row) !== undefined) {
                unbuilt.push(row);
            }
        }

        unbuilt.sort((x, y) => x - y);

        // The whole pass meets the built edges in the order the map holds them, the order they were built.
        built.sort((x, y) => edgeBuildSerial(x) - edgeBuildSerial(y));
        return [...built, ...unbuilt];
    }

    /**
     * Record one fan of {@link drawnBundle}'s.
     * @param joined - Its members: `Edge`s, and the rows of edges stored with no `Edge`.
     * @param byRow - Under "batched": order it by row, oldest first, so an `Edge` built late (from a row
     *   stored with none) is not last in its fan for that. The objects path keeps its build order.
     * @param byEdge - Where each `Edge` member's place is recorded.
     */
    private joinBundle(joined: (Edge | number)[], byRow: boolean, byEdge: Map<Edge, EdgeBundle>): void {
        if (byRow) {
            const rowOf = (each: Edge | number): number => (typeof each === "number" ? each : each.index);
            joined.sort((x, y) => rowOf(x) - rowOf(y));
        }

        const [first] = joined;
        const firstSource = typeof first === "number" ? (this.unbuiltEdges.sourceAt(first) as NodeIdType) : first.srcId;
        joined.forEach((each, rank) => {
            if (typeof each !== "number") {
                byEdge.set(each, { rank, count: joined.length, firstSource, members: joined });
            }
        });
    }

    /** {@link DataManager.drawnBundle}'s answers, and the edge set they were worked out over. */
    private bundles: { version: number; byEdge: Map<Edge, EdgeBundle> } | null = null;

    /**
     * The support points of the edges drawn through one (`line.supportModel`): stepped by the update
     * loop before the edges are placed, read by each edge as it is placed.
     * @internal
     */
    readonly supportPoints = new SupportPoints<Edge>();

    /**
     * Every edge running from one node to another.
     *
     * Plural because "the edge between a and b" stopped being a single thing the moment parallel
     * edges became representable.
     *
     * Answered by the store: the builder's incidence lists name the live edges between the two
     * rows, and `edgesByIndex` turns each into its render object, built here for an edge stored
     * with none. An edge whose render object is still pending is left out, and so, in an undirected graph, is an edge recorded the other way
     * round -- the pair is ORDERED, the same question for either direction.
     * @param srcNodeId - Source node identifier
     * @param dstNodeId - Destination node identifier
     * @returns the edges, oldest first; empty when there are none
     */
    getEdgesBetween(srcNodeId: NodeIdType, dstNodeId: NodeIdType): readonly Edge[] {
        if (!isStorableId(srcNodeId) || !isStorableId(dstNodeId)) {
            return [];
        }

        // A let-go builder is not brought back for a read: the snapshot holds the same rows.
        if (this.store.builderRelease.released) {
            return this.snapshotEdgesBetween(srcNodeId, dstNodeId);
        }

        const { builder } = this.store;
        const u = builder.indexOf(srcNodeId);
        const v = builder.indexOf(dstNodeId);
        if (u === INVALID_INDEX || v === INVALID_INDEX) {
            return [];
        }

        const found: Edge[] = [];
        for (const e of builder.findEdges(u, v)) {
            const edge = this.edgeRows[e] ?? this.buildEdgeRow(e);
            if (edge !== undefined && builder.indexOf(edge.srcId) === u) {
                found.push(edge);
            }
        }

        return found;
    }

    /**
     * {@link getEdgesBetween} answered from the snapshot, as the builder answers it: the edges from
     * one node to the other, oldest first.
     * @param srcNodeId - Source node identifier
     * @param dstNodeId - Destination node identifier
     * @returns the edges
     */
    private snapshotEdgesBetween(srcNodeId: NodeIdType, dstNodeId: NodeIdType): readonly Edge[] {
        const snapshot = this.getSnapshot();
        const u = snapshot.ids.indexOf(srcNodeId);
        const v = snapshot.ids.indexOf(dstNodeId);
        if (u === INVALID_INDEX || v === INVALID_INDEX) {
            return [];
        }

        const [lo, hi] = snapshot.arcsBetween(u, v);
        const rows = new Set<number>();
        for (let arc = lo; arc < hi; arc++) {
            rows.add(snapshot.arcToEdge[arc]);
        }

        const found: Edge[] = [];
        for (const row of [...rows].sort((x, y) => x - y)) {
            const edge = this.edgeRows[row] ?? this.buildEdgeRow(row);
            if (edge !== undefined && snapshot.ids.indexOf(edge.srcId) === u) {
                found.push(edge);
            }
        }

        return found;
    }

    /**
     * Whether a load from a data source is still streaming records in.
     *
     * A static layout reads it to tell a chunk of a load, after which the whole graph is arranged
     * again, from a reader's add to a finished graph, after which existing nodes stay put.
     * @returns true between a load's first chunk and its end
     */
    get isLoading(): boolean {
        return this.ingest.isLoading;
    }

    /**
     * What the graph HOLDS right now: the node and edge counts of the store, the same numbers
     * `statistics()` and the import report give. An edge endpoint no record declared as a node is
     * counted, and so is an edge still waiting for an endpoint.
     * @returns the node and edge counts the graph holds
     */
    heldCounts(): {
        /** How many nodes the graph holds. */
        nodes: number;
        /** How many edges the graph holds. */
        edges: number;
    } {
        return this.ingest.heldCounts();
    }

    /**
     * Replace every built edge with a new set, or leave the graph exactly as it was.
     *
     * The ceiling is decided BEFORE anything is removed. Removing first and letting `addEdges`
     * refuse would leave a host that assigned too many edges with its old edges gone and none of
     * the new ones held, which is neither the graph it had nor the one it asked for. The new
     * batch is counted against an emptied graph, since the old edges are what it replaces; a
     * pending edge, whose endpoints have not arrived, survives the replace as it always has.
     * @param edges - the edges the graph should hold afterwards
     * @param options - the endpoint expressions and the repeat policy for this call
     * @throws A `GraphtyError` with `E_TOO_LARGE` when the new set is past the ceiling, and
     *     whatever `addEdges` throws.
     */
    setEdges(edges: Record<string | number, unknown>[], options?: AddEdgesOptions): void {
        this.ingest.refuseReplacement(edges, this.edges.size, options);

        if (this.dispatcher === null) {
            const writer = this.graph.writer(null, this.store);
            const removed = writer.removeEdges([...this.edges.keys()]);
            this.dropRendered(removed.nodes, removed.edges);
            this.ingest.addEdges(edges, options, writer);
            return;
        }

        // One step: the removal and the new edges roll back together.
        this.dispatchEdit(replaceEdgesCommand([...this.edges.keys()], edges, options));
    }

    /**
     * Removes an edge from the graph
     * @param edgeId - Edge identifier to remove
     * @returns True if the edge was removed, false if not found
     */
    removeEdge(edgeId: string): boolean {
        if (!this.edges.has(edgeId)) {
            return false;
        }

        this.write({ kind: "remove-edges", ids: [edgeId] });
        return true;
    }

    // Data source operations

    /**
     * Loads data from a registered data source, as one step: a `data.import` on its turn in the
     * queue. A REPLACING load empties the graph in the same step, and a load that fails rolls the
     * whole step back, so a malformed or empty file leaves the graph it would have replaced
     * exactly as it was.
     *
     * A load that reads no node records and no edge records at all fails with `E_EMPTY_LOAD`
     * rather than completing with zero counts. A file of edges alone is not empty: its endpoints
     * become nodes.
     *
     * The load that STARTED last wins. Once a replacing load has started, every load started
     * before it -- replacing or additive -- is superseded: it adds nothing more and rejects with
     * `E_SUPERSEDED`, whichever order the sources finish in. A superseded load emits no
     * `data-loading-error`, because nothing went wrong with its source.
     * @param type - Data source type identifier
     * @param opts - Options to pass to the data source
     * @param load - Which load this is, for every event it emits, and whether it replaces the graph
     * @param load.loadId - The id every event about this load carries
     * @param load.replace - Swap the graph for what the source holds, once it has all parsed
     * @param load.generation - The place `beginLoad` reserved for this load when the caller's call
     *     was made; left unset, the load takes its place now
     * @param load.coalesce - The key imports coalesce under while the first waits its turn
     * @param load.signal - Cancels the load: it rejects with the signal's reason and adds nothing
     * @param load.setup - Declared at construction: it becomes the baseline
     */
    async addDataFromSource(
        type: string,
        opts: object = {},
        load: {
            loadId?: number;
            replace?: boolean;
            generation?: number;
            coalesce?: string;
            setup?: boolean;
            signal?: AbortSignal;
        } = {},
    ): Promise<void> {
        const replace = load.replace === true;
        const generation = load.generation ?? this.beginLoad(replace);
        const command: DataImportCommand = {
            op: "data.import",
            source: { type, config: opts as Readonly<Record<string, unknown>> },
            mode: replace ? "replace" : "merge",
            ...(load.coalesce === undefined ? {} : { coalesce: load.coalesce }),
            ...(load.setup === true ? { setup: true } : {}),
        };
        if (load.generation !== undefined || this.dispatcher === null) {
            // Called by a door that already holds the load's place in line (Graph's loads).
            await this.runLoad(command, generation, load.loadId, load.signal);
            return;
        }

        // Called directly: its place in the session's load line is taken now (issue #3604).
        await loadLineOf(this.dispatcher).run(() => this.runLoad(command, generation, load.loadId, load.signal));
    }

    /**
     * Dispatch an import as one load: it carries its id into every event it emits, and it is
     * withdrawn with `E_SUPERSEDED` once a replacing load asked for after it, or `clearData`,
     * moves the generation on.
     * @param command - The import.
     * @param generation - What `beginLoad` returned when the load was asked for.
     * @param loadId - The id its events carry.
     * @param signal - The caller's cancel signal: it withdraws the load as a superseding load does.
     */
    private async runLoad(
        command: DataImportCommand,
        generation: number,
        loadId?: number,
        signal?: AbortSignal,
    ): Promise<void> {
        const type = command.source.type ?? "data";
        this.throwIfSuperseded(generation, type);
        signal?.throwIfAborted();
        if (loadId !== undefined && command.source.config !== undefined) {
            this.loadIds.set(command.source.config, loadId);
        }

        if (this.dispatcher === null) {
            await this.ingest.oneAtATime(() =>
                this.ingest.addDataFromSource(
                    type,
                    command.source.config ?? {},
                    this.graph.writer(null, this.store),
                    signal,
                ),
            );
            return;
        }

        const load = { generation, controller: new AbortController(), type };
        const cancel = (): void => {
            load.controller.abort(signal?.reason);
        };
        signal?.addEventListener("abort", cancel, { once: true });
        this.inFlight.add(load);
        try {
            // A load's own step, not a reader's: its journal entry says so (`JournalEntry.trigger`).
            await this.dispatcher.dispatch(command, { signal: load.controller.signal, trigger: "load" });
        } catch (error) {
            // Withdrawn because a newer load took the graph: that, not the abort, is the answer.
            this.throwIfSuperseded(generation, type);
            throw error;
        } finally {
            signal?.removeEventListener("abort", cancel);
            this.inFlight.delete(load);
        }
    }

    /**
     * Reserve a load's place in line, at the moment the caller asked for it.
     *
     * A caller that reads a file or sniffs a URL before it loads calls this FIRST, so a load that
     * was asked for later still wins however long the earlier one spends reading. A replacing load
     * supersedes every load reserved before it.
     * @param replace - Whether the load will replace the graph
     * @returns The generation to hand to `addDataFromSource` and `throwIfSuperseded`
     */
    beginLoad(replace: boolean): number {
        if (replace) {
            this.supersedeLoads();
        }

        return this.replaceGeneration;
    }

    /**
     * Abandon every load in flight: each rejects with `E_SUPERSEDED`, its step rolled back, and
     * adds nothing. The element's `clearData` calls this, so a load finishing after the graph was
     * closed does not bring its data back.
     */
    supersedeLoads(): void {
        this.replaceGeneration++;
        for (const load of this.inFlight) {
            load.controller.abort(supersededError(load.type));
        }
    }

    /**
     * Throw `E_SUPERSEDED` when a load reserved at `generation` has been overtaken.
     * @param generation - What `beginLoad` returned for the load
     * @param type - The load's format, for the message
     */
    throwIfSuperseded(generation: number, type: string): void {
        if (this.replaceGeneration !== generation) {
            throw supersededError(type);
        }
    }

    // Utility methods

    /**
     * Remove every node, edge, record and graph-level value, as one undoable step.
     */
    clear(): void {
        if (this.dispatcher === null) {
            this.write({ kind: "clear" });
            return;
        }

        // A load still in flight would otherwise put its data back after the graph was closed:
        // the graph's own, dispatched or not, and every load or edit still waiting in the
        // session's line (issues #3524, #3604). The clear itself happens before this returns,
        // except while a project open writes: then it lands once the open has written.
        this.supersedeLoads();
        const { dispatcher } = this;
        loadLineOf(dispatcher)
            .clear(() => {
                dispatcher.dispatchNow({ op: "data.apply", mutation: { kind: "clear" } });
                return Promise.resolve();
            })
            .catch((error: unknown) => {
                this.reportEditFailure(error);
            });
    }

    /**
     * Start label animations for all nodes
     * Called when layout has settled
     */
    startLabelAnimations(): void {
        for (const node of this.nodeMap.built()) {
            node.label?.startAnimation();
        }
    }

    /**
     * Get statistics about the data
     * @returns the node and edge counts the graph holds -- the same numbers `statistics()` and the
     *     stats panel give -- and the cached mesh count
     */
    getStats(): {
        /** How many nodes the graph holds. */
        nodeCount: number;
        /** How many edges the graph holds. */
        edgeCount: number;
        /** How many shared meshes the mesh cache holds. */
        cachedMeshes: number;
    } {
        const { nodes, edges } = this.heldCounts();
        return {
            nodeCount: nodes,
            edgeCount: edges,
            cachedMeshes: this.meshCache.size(),
        };
    }
}
