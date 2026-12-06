import {
    type DerivedGraph,
    detHypot,
    type F32,
    GraphBuilder,
    type GraphSnapshot,
    INVALID_INDEX,
    makeMask,
    maskSet,
    maskTest,
    type NodeMask,
} from "@graphty/graph-format";
import { fromPositionColumn, type LayoutResult, toPositionColumn } from "@graphty/layout";
import { z } from "zod";

import { publishLayoutDescriptor } from "../catalog/layoutRegistry";
import { type RegisterOptions, SharedImplementationMap } from "../catalog/pluginRegistry";
import type { AuthoredLayoutDescriptor } from "../catalog/types";
import type { OptionsSchema } from "../config";
import { readonlyPositions, writableLane } from "../data/lane";
import { rowOfEitherSpelling } from "../data/nodeIdSpelling";
import { ElementPositions, isStorableCoordinate, POSITION_COMPONENTS } from "../data/positions";
import type { Edge } from "../Edge";
import { GraphtyError } from "../errors";
import type { GraphContext } from "../managers/GraphContext";
import type { Node, NodeIdType } from "../Node";
import type { ReadonlyElementPositions } from "../session/types";
import { asWorkingSnapshot, wholeGraph, type WorkingSnapshot } from "../session/working/graphs";
import type { WorkingView } from "../session/working/view";
import type { ClusterColumn } from "./clusterForce";

/**
 * An edge stored with no `Edge`, under renderPath "batched": its id and its two nodes' ids. A
 * freeze renumbers rows, the ids stay.
 */
export interface EdgeRow {
    readonly key: string;
    readonly source: NodeIdType;
    readonly target: NodeIdType;
}

/**
 * How far a node reaches, for `nodeGap`: its radius (`Node.layoutRadius`), and its drawn half extents when it is not
 * round (null for a sphere).
 */
export interface RowExtent {
    readonly radius: number;
    readonly half: Readonly<{ x: number; y: number; z: number }> | null;
}

/** Where a row drawn with no `Node` finds its row, and the element's array its body publishes into. */
export interface D3RowSource {
    getSnapshot(): GraphSnapshot;
    readonly positions: ElementPositions;
    /** How far a node's row reaches as the row table measured it; null for no row, or before it is measured. */
    extentOf?(id: NodeIdType): RowExtent | null;
}

/**
 * How an engine takes rows stored with no `Node` or `Edge` (renderPath "batched") as bodies of its
 * own: see `LayoutEngine.rowTaker`.
 * @internal
 */
export interface RowBodies {
    /** Give each of these rows a body, reading its place and size from `source`. */
    addRows(ids: readonly NodeIdType[], source: D3RowSource): void;
    /** Drop the bodies of these rows. */
    removeRows(ids: Iterable<NodeIdType>): void;
    /** Link the bodies of these edge rows. */
    addEdgeRows(rows: readonly EdgeRow[]): void;
    /** Drop the links of these edge rows, by edge id. */
    removeEdgeRows(keys: Iterable<string>): void;
    /** Carry an edge row's link over to the `Edge` built for it; false when the row has none. */
    adoptEdgeRow(key: string, e: Edge): boolean;
}

/**
 * A point in the graph's scene, in scene units: where a layout puts a node, or one end of an edge.
 */
export interface Position {
    /** Distance along the horizontal axis. */
    x: number;
    /** Distance along the vertical axis. */
    y: number;
    /** Distance along the depth axis; absent (read as 0) for a point in a 2D layout. */
    z?: number;
}

/**
 * A coordinate triple with every component present, which is the shape the position array both
 * stores and fills.
 *
 * It is spelled out inline wherever it crosses the class boundary rather than being exported,
 * because the registration surface a third party imports is assembled in `extend.ts` and nothing
 * should carry a name from here that a consumer cannot import by that name.
 */
interface Coords {
    x: number;
    y: number;
    z: number;
}

/**
 * Where a layout puts an edge: its two ends, and optionally the route, labels and line ends the
 * layout laid out for it. A layout engine returns one from {@link LayoutEngine.getEdgePosition}.
 */
export interface EdgePosition {
    /** Where the edge's source end is: normally the source node's position. */
    src: Position;
    /** Where the edge's target end is: normally the target node's position. */
    dst: Position;
    /**
     * The route the layout laid the edge along, when it laid one (Graphviz's splines): `along, across`
     * pairs, flat, as `line.bends` holds them. A route the edge's style stores wins over it.
     */
    bends?: readonly number[];
    /**
     * The curve the layout laid the edge along, sampled, with how far along it the layout measures each sample, when it
     * measures its curves otherwise than by length -- whether or not it drew the edge straight (no `bends`). Graphviz
     * measures its spline so when it splits a line into color bands (`color="red;0.3:blue"`): each Bezier piece takes a
     * share as long as its control polygon, its parameter spread evenly over that share. A line painted in a gradient
     * places its colors by this measure between its two ends, so a band ends where the layout ends it. Absent, the
     * colors are placed by length along the drawn line.
     * @since 3.40.0
     */
    laidCurve?: {
        /** The samples, `along, across` pairs, flat, as `line.bends` holds them. */
        readonly points: readonly number[];
        /** How far along the curve each sample is, from 0 at its start to 1 at its end, rising: one per sample. */
        readonly params: readonly number[];
    };
    /**
     * Where the layout put the edge's label, when it placed one (Graphviz's `lp`, or `xlp` for an external label): `along` of the way from the source
     * to the target and `across` that length to the left of the line, as one pair of `bends` is given. Absent, the
     * label goes at the middle of the edge's line.
     */
    labelAt?: readonly [along: number, across: number];
    /**
     * Where the layout put the caption at the edge's target end, when it placed one (Graphviz's `head_lp`), given as
     * {@link EdgePosition.labelAt} is. Absent, or when the caption's style places it itself, it hangs beside the end.
     */
    headLabelAt?: readonly [along: number, across: number];
    /** Where the layout put the caption at the edge's source end (Graphviz's `tail_lp`), as {@link EdgePosition.headLabelAt}. */
    tailLabelAt?: readonly [along: number, across: number];
    /**
     * Where the layout put the edge's external label, drawn beside its label, when it placed one (Graphviz's `xlp`),
     * given as {@link EdgePosition.labelAt} is. Absent, or when the external label's style places it itself, it sits
     * up and left of the line's middle.
     */
    xlabelAt?: readonly [along: number, across: number];
    /**
     * The edge's labels the layout left out, which are not drawn: a Graphviz layout of a graph with
     * `forcelabels=false` leaves out an external label, an end label or (in every engine but dot) a label that would
     * cover a node or another label. Absent when none is left out.
     * @since 3.35.0
     */
    leftOut?: readonly ("label" | "xlabel" | "headLabel" | "tailLabel")[];
    /**
     * Where the layout starts and ends the edge's line, when it ends it itself, each given as
     * {@link EdgePosition.labelAt} is: `target` is where an arrowhead's tip goes. The line is drawn to these ends instead
     * of being cut at its nodes' outlines. A Graphviz layout with `nodeSize: "label"`, whose nodes Graphviz shapes as
     * the element draws them, gives them: Graphviz's spline ends, on the outer ring of a node of several peripheries, at
     * a record's field port, or on the border of the cluster an `lhead` or `ltail` names. Absent, the line is cut at
     * the outlines.
     * @since 3.36.0
     */
    lineEnds?: {
        /** Where the line starts, at the source end. */
        readonly source: readonly [along: number, across: number];
        /** Where the line ends, at the target end: where an arrowhead's tip goes. */
        readonly target: readonly [along: number, across: number];
    };
}

/**
 * The key of an ordered endpoint pair in a `pairWeights` map. JSON, so no node id -- a string or a
 * number with any characters -- can collide with another.
 * @param source - the source node id
 * @param target - the target node id
 * @returns a key unique to that ordered pair
 */
function orderedPairKey(source: NodeIdType, target: NodeIdType): string {
    return JSON.stringify([source, target]);
}

type LayoutEngineClass = new (opts: object) => LayoutEngine;
// Shared with every other copy of graphty-element on the page, so a plugin registered through one
// reaches them all.
const layoutEngineRegistry = new SharedImplementationMap<LayoutEngineClass>("layout");

/**
 * A class as {@link LayoutEngine.register} reads it: a constructor, and whatever statics it
 * happens to declare.
 *
 * Everything is optional because registration is the door a hand-written JavaScript class comes
 * through as well as a TypeScript one, and the whole point of the checks below is to name what is
 * missing rather than to file something under the string "undefined".
 */
type RegisterableLayout = LayoutEngineClass & Partial<LayoutEngineStatics>;

/**
 * Whether a layout class reads edge weights, under either spelling of the static: the deprecated
 * British `honoursWeights` when the class sets it, otherwise `honorsWeights`.
 * @param cls - The engine class.
 * @returns True when the engine arranges a weighted graph differently.
 */
export function honorsWeights(cls: Partial<Pick<LayoutEngineStatics, "honorsWeights" | "honoursWeights">>): boolean {
    // eslint-disable-next-line @typescript-eslint/no-deprecated -- reading the alias is what keeps old engines working
    return cls.honoursWeights ?? cls.honorsWeights ?? false;
}

/**
 * The engine names the element itself ships, which is also the list of names a third party may
 * not take.
 *
 * WHY IT IS SPELLED OUT HERE rather than read from the layout catalog, which is where the
 * element's editorial answer lives: the catalog module imports all nineteen engine classes so it
 * can emit their options, and every one of those imports this module in order to extend
 * {@link LayoutEngine}. Importing the catalog from here would close that loop, and a class
 * evaluated before its own base class is a "Cannot access before initialization" crash at import
 * time rather than a type error. The list is pinned against the catalog by
 * `test/browser/extensions/layout-extension.test.ts`, so the copy cannot drift in silence.
 *
 * These nineteen are also the one exemption from the descriptor requirement: the arrangements they
 * serve are authored centrally in `src/catalog/layouts.ts`, where five engines can sit behind one
 * public arrangement name, which is a judgment the element makes about its own implementations
 * and not a shape a plugin declares.
 */
const BUILT_IN_LAYOUT_ENGINES: readonly string[] = Object.freeze([
    "arf",
    "bfs",
    "bipartite",
    "circular",
    "d3",
    "fixed",
    "geographic",
    "forceatlas2",
    "graphviz-circo",
    "graphviz-dot",
    "graphviz-fdp",
    "graphviz-neato",
    "graphviz-osage",
    "graphviz-patchwork",
    "graphviz-sfdp",
    "graphviz-twopi",
    "grid",
    "kamada-kawai",
    "location-map",
    "multipartite",
    "ngraph",
    "planar",
    "radial",
    "random",
    "shell",
    "spectral",
    "spiral",
    "spring",
    "spring-electrical",
]);

/**
 * How many times the element steps a simulation to settle nodes that arrived after it started.
 *
 * Ten is what the element has always done, kept here because it is now the base class's default
 * rather than a number buried in the manager.
 */
const INCREMENTAL_STEPS = 10;

/**
 * What a layout engine class declares about itself, which is what the element and a picker read
 * without constructing one.
 */
export interface LayoutEngineStatics {
    /** The name a consumer passes to `setLayout`, and the name the class is filed under. */
    type: string;
    /** The most dimensions this engine can arrange a graph in. */
    maxDimensions: number;
    /**
     * Whether this engine arranges a graph differently when its edges carry weights.
     *
     * Optional, and false for all but two of the element's own nineteen. It exists so that a
     * picker can tell a reader which arrangements the `weighted` option actually does something
     * for, instead of offering it on seventeen layouts that ignore it.
     */
    honorsWeights?: boolean;
    /**
     * The British spelling of {@link LayoutEngineStatics.honorsWeights}, still read when a class
     * declares it.
     * @deprecated Declare `honorsWeights`. Removed in the next major.
     */
    honoursWeights?: boolean;
    /**
     * Whether this engine can lay out a set of nodes while holding every other node still, which is
     * what `setLayout(type, opts, { scope })` asks of it.
     *
     * Optional, and false unless declared: an engine that says nothing refuses a scope with
     * `E_UNSUPPORTED`, so no existing engine is handed a hold it never agreed to.
     *
     * THE CONTRACT A SCOPED ENGINE ACCEPTS. The element hands it a hold mask through
     * {@link LayoutEngine.setHoldMask} after `init()` and again whenever the graph is renumbered,
     * and the protected `writeNodePosition` already refuses a layout write onto a held row that
     * has a coordinate -- so a held node never MOVES under any engine. That alone is not enough:
     * an engine that keeps integrating a held body computes every force on its members against a
     * position the element will never draw. A scoped engine must therefore treat held nodes as
     * fixed in its own state -- a fixed-node mask, `fx`/`fy`, a pinned body -- read through
     * the protected `isHeld(index)`, including for a node added after the hold was set and a node a
     * reader unpins while it is held. The hold is never a pin: it is not written to the element's
     * pin lane, so it never leaks into saved pins or exports.
     */
    scoped?: boolean;
    /**
     * What the catalog publishes about this layout, so a picker can offer it.
     *
     * REQUIRED OF A THIRD PARTY'S ENGINE and absent from the element's own nineteen, whose
     * arrangements are authored in `src/catalog/layouts.ts` instead. `descriptor.id` must equal
     * {@link LayoutEngineStatics.type}: one key, so nothing is named twice and `layoutIdForEngine`
     * can answer a plugin's own id.
     */
    descriptor?: AuthoredLayoutDescriptor;
    /** The options this layout accepts, with their defaults and limits; absent when it takes none. */
    zodOptionsSchema?: OptionsSchema;
    /**
     * The options this layout accepts.
     * @returns The options schema, or an empty object when the layout takes no options.
     */
    getZodOptionsSchema(): OptionsSchema;
    /**
     * Whether this layout accepts any options.
     * @returns True when its options schema names at least one option.
     */
    hasZodOptions(): boolean;
}

/**
 * Whether a column entry can be published at all: a real row number and three storable coordinates.
 * @param row - the entry's row
 * @param x - scene-unit x
 * @param y - scene-unit y
 * @param z - scene-unit z
 * @returns true when nothing about the entry itself refuses it
 */
function isPublishable(row: number, x: number, y: number, z: number): boolean {
    return (
        row !== INVALID_INDEX &&
        Number.isInteger(row) &&
        row >= 0 &&
        isStorableCoordinate(x) &&
        isStorableCoordinate(y) &&
        isStorableCoordinate(z)
    );
}

/**
 * The refusal for a registration that would take one of the element's own engine names.
 *
 * Replacing a built-in changes what an already-saved document means: a graph arranged with
 * `circular` yesterday has to be arranged with `circular` today.
 * @param type - The name that was taken.
 * @returns The error to throw.
 */
function duplicateBuiltInEngine(type: string): GraphtyError {
    return new GraphtyError({
        code: "E_DUPLICATE_PLUGIN",
        message:
            `"${type}" is a layout engine the element ships, and a built-in name may not be taken: a saved ` +
            "document that named it yesterday has to mean the same thing today",
        source: "registry",
        details: { kind: "layout", name: type, builtIn: true },
    });
}

/**
 * The element's own reach into an engine's protected placement members: the hooks that apply the
 * `positions` and `pins` slices, and the drag. No entry point exports it; a consumer places and
 * pins nodes through `session.positions`.
 */
export const layoutEngineInternals = {} as {
    /** See `LayoutEngine.setNodePosition`. */
    setNodePosition(engine: LayoutEngine, n: Node, p: Position): void;
    /** See `LayoutEngine.pin`. */
    pin(engine: LayoutEngine, n: Node): void;
    /** See `LayoutEngine.unpin`. */
    unpin(engine: LayoutEngine, n: Node): void;
    /** The engine's writable coordinate array; `LayoutEngine.nodePositions` is its read-only view. */
    positions(engine: LayoutEngine): ElementPositions;
    /** See `LayoutEngine.addNode`. */
    addNode(engine: LayoutEngine, n: Node): void;
    /** See `LayoutEngine.addEdge`. */
    addEdge(engine: LayoutEngine, e: Edge): void;
    /** See `LayoutEngine.addNodes`. */
    addNodes(engine: LayoutEngine, nodes: Node[]): void;
    /** See `LayoutEngine.addEdges`. */
    addEdges(engine: LayoutEngine, edges: Edge[]): void;
    /** See `LayoutEngine.removeNode`. */
    removeNode(engine: LayoutEngine, n: Node): void;
    /** See `LayoutEngine.removeEdge`. */
    removeEdge(engine: LayoutEngine, e: Edge): void;
    /** See `LayoutEngine.attachPositions`. */
    attachPositions(engine: LayoutEngine, positions: ElementPositions): void;
    /** See `LayoutEngine.edgeProblems`. */
    edgeProblems(engine: LayoutEngine, drawn: ReadonlyMap<string, Edge>): string[];
    /** See `LayoutEngine.setFollowers`. */
    setFollowers(
        engine: LayoutEngine,
        rows: ReadonlySet<number> | null,
        members?: ReadonlyMap<number, readonly number[]>,
    ): void;
    /**
     * Hand the engine the working graph it lays out, or null for the whole graph. Set before its
     * nodes are added and again at every freeze; see `LayoutEngine.shownView`.
     */
    setView(engine: LayoutEngine, view: WorkingView | null): void;
    /** The working graph the engine lays out, or null for the whole graph. */
    view(engine: LayoutEngine): WorkingView | null;
    /**
     * Hand the engine where it reads the working graph now: the view of what the filters show, or
     * the whole graph's view when the whole graph was chosen by name. See `LayoutEngine.workingGraph`.
     */
    setWorkingSource(engine: LayoutEngine, source: () => WorkingView | null): void;
    /** See `LayoutEngine.rowTaker`; null for no engine. */
    rowTaker(engine: LayoutEngine | null | undefined): RowBodies | null;
    /** Whether the engine lays out this node: always, unless its working graph hides it. */
    takesNode(engine: LayoutEngine, n: Node): boolean;
    /** Whether the engine lays out this edge: always, unless its working graph hides it or an end. */
    takesEdge(engine: LayoutEngine, e: Edge): boolean;
    /**
     * Where a node is: the engine's answer, or for a node its working graph hides -- which the
     * engine never held -- the element's array. Undefined for a hidden node nothing has placed.
     */
    positionOf(engine: LayoutEngine, n: Node): Position | undefined;
    /**
     * Where an edge runs: the engine's answer, or for an edge its working graph hides -- which the
     * engine never held -- straight between its ends' {@link positionOf}. That covers the frames
     * between a filter or window change, which shows the edge at once, and the re-layout that
     * hands it to the engine. Undefined when an end has no position.
     *
     * `drawn` is where the edge's two nodes are drawn this frame, when the caller has read it. An engine whose
     * answer for an edge is its ends' rows, each just as it answers for the node ({@link edgeEndsAreNodeRows}),
     * answers it back rather than reading both rows again: two reads at random rows per edge per frame were a
     * tenth of a running layout's frame at 50,000 nodes on the "objects" path (issue #10557).
     */
    edgePositionOf(engine: LayoutEngine, e: Edge, drawn?: EdgePosition): EdgePosition | undefined;
    /**
     * Tell the engine whether the element has stopped stepping it (settled, paused or stopped). A
     * resting engine lets go of its publish scratch and allocates it again on its next publish.
     */
    rest(engine: LayoutEngine, resting: boolean): void;
    /** How many doubles the engine's publish scratch holds. */
    scratchHeld(engine: LayoutEngine): number;
    /**
     * Take one step unseen: whatever the engine publishes from inside its own `step()` leaves every
     * placed row where it is, so the element alone decides when a reduced-motion run is drawn (issue
     * #11628). A row with no coordinate yet is still placed.
     */
    stepUnseen(engine: LayoutEngine): void;
};

/**
 * Base class for all layout engines
 *
 * WHERE A COORDINATE LIVES. Node coordinates belong to ONE stride-3 float array owned by the
 * element -- the same array the graph snapshot carries as its `role: "position"` column -- and not
 * to the engine that computed them, nor to the mesh that draws them. This class holds that array
 * for every engine that extends it: {@link LayoutEngine.publishPositions} copies whatever the
 * engine currently holds into it, {@link LayoutEngine.readNodePosition} reads a row back out into
 * an object the CALLER supplies, and a row nothing has placed reads as NaN rather than as the
 * origin, because zero is a real coordinate and "not laid out yet" is not.
 *
 * The row number is {@link Node.index}, the node's dense index in the element's current snapshot.
 * A node that never reached the graph builder carries `INVALID_INDEX` and therefore has no row: it
 * is never published, and every read of it falls back to whatever the engine itself holds, which
 * is what such a node has always rendered at.
 *
 * Why this matters beyond tidiness: today each engine keeps its own copy of the layout and the
 * renderer asks for it one freshly allocated object at a time, so a second view of the same graph
 * is inexpressible and a frame allocates once per node. With the coordinates in one shared array,
 * a view reads them by index and allocates nothing, and a GPU layout can write into the same rows.
 */
/**
 * Whether an engine lays each edge's route itself (Graphviz's splines, and `fixed` when it routes edges through
 * Graphviz): such a route is read from the `Edge` it keys, and a line drawn from the row table would run straight.
 * Read by shape, so a caller need not import the engines.
 * @param engine - The engine, or none.
 * @returns True for an engine that lays edge routes.
 */
export function laysEdgeRoutes(engine: LayoutEngine | undefined): boolean {
    if (engine === undefined) {
        return false;
    }

    if ((engine as unknown as { config?: { edgeRoutes?: unknown } }).config?.edgeRoutes === "graphviz") {
        return true;
    }

    // Read for every pulled edge in a frame's walk, so answered once per engine class.
    const { constructor: cls } = engine;
    let lays = routeLayingClasses.get(cls);
    if (lays === undefined) {
        lays = classLaysEdgeRoutes(engine);
        routeLayingClasses.set(cls, lays);
    }

    return lays;
}

/** {@link laysEdgeRoutes}'s answer per engine class. */
const routeLayingClasses = new WeakMap<object, boolean>();

/**
 * Whether an engine's class lays edge routes: a Graphviz engine, or one with its own `getEdgePosition` (a third
 * party's), which may put an edge's ends anywhere, so its edges are asked of it rather than pulled between their
 * nodes' rows.
 * @param engine - The engine.
 * @returns True when it does.
 */
function classLaysEdgeRoutes(engine: LayoutEngine): boolean {
    const { type } = engine.constructor as { type?: unknown };
    if (typeof type === "string" && type.startsWith("graphviz-")) {
        return true;
    }

    const owner = edgePositionOwner(engine);
    return owner !== null && !edgesFollowingNodes.has(owner);
}

/** The engine classes whose own `getEdgePosition` reports an edge's ends where its two nodes are drawn. */
const edgesFollowingNodes = new WeakSet();

/**
 * The prototype that defines the `getEdgePosition` (or another method) an engine uses.
 * @param engine - The engine.
 * @param method - The method; `getEdgePosition` when not given.
 * @returns The nearest prototype on its chain with its own `method`.
 */
function edgePositionOwner(engine: LayoutEngine, method = "getEdgePosition"): object | null {
    let proto = Object.getPrototypeOf(engine) as object | null;
    while (proto !== null && !Object.hasOwn(proto, method)) {
        proto = Object.getPrototypeOf(proto) as object | null;
    }

    return proto;
}

/**
 * Marks engine classes whose own `getEdgePosition` reports an edge's ends at its nodes, so an engine using it has
 * its plain lines pulled from the row table on the batched path (see {@link laysEdgeRoutes}).
 * @internal
 * @param classes - The element's own engine classes.
 */
export function edgeEndsFollowNodes(...classes: { prototype: object }[]): void {
    for (const cls of classes) {
        edgesFollowingNodes.add(cls.prototype);
    }
}

/**
 * The engine classes whose own `getEdgePosition` answers each end's row exactly as their `getNodePosition` answers
 * the node, which is where a taken node is drawn (`Node.followLayout`).
 */
const endsAtNodeRows = new WeakSet();

/** {@link endsAreNodeRows}'s answer per engine. */
const endsAtNodeRowsOf = new WeakMap<LayoutEngine, boolean>();

/**
 * Whether an engine's answer for an edge is where its two nodes are drawn ({@link edgeEndsAreNodeRows}).
 * @param engine - The engine.
 * @returns True when the `getEdgePosition` it uses is one of those classes' own, and so is its `getNodePosition`.
 */
function endsAreNodeRows(engine: LayoutEngine): boolean {
    let known = endsAtNodeRowsOf.get(engine);
    if (known === undefined) {
        // A subclass with a `getNodePosition` of its own draws its nodes elsewhere than its edge answer's rows.
        const owner = edgePositionOwner(engine);
        known = owner !== null && endsAtNodeRows.has(owner) && edgePositionOwner(engine, "getNodePosition") === owner;
        endsAtNodeRowsOf.set(engine, known);
    }

    return known;
}

/**
 * Marks engine classes whose own `getEdgePosition` reads each end's row as their `getNodePosition` reads the node
 * (the origin for a row nothing placed), so an edge between two nodes drawn from their rows is laid where they are
 * drawn, with no second read of the rows. A subclass with a `getEdgePosition` of its own is not marked by its parent.
 * Such edges never call `getEdgePosition`, so any per-frame refresh it would run (`StaticLayoutEngine.refresh`,
 * `SnapshotLayoutEngine.refreshForFrame`) must also run from `getNodePosition`, which every node's update calls before
 * the edge pass.
 * @internal
 * @param classes - The element's own engine classes.
 */
export function edgeEndsAreNodeRows(...classes: { prototype: object }[]): void {
    for (const cls of classes) {
        endsAtNodeRows.add(cls.prototype);
    }
}

/**
 * The edges an engine holds against the edges drawn: each drawn edge held exactly once, and
 * nothing held that is not drawn.
 * @param held - What the engine holds.
 * @param drawn - What the element draws.
 * @returns One sentence per problem.
 */
export function heldEdgeProblems(held: Iterable<Edge>, drawn: ReadonlyMap<string, Edge>): string[] {
    const problems: string[] = [];
    const seen = new Set<Edge>();
    for (const edge of held) {
        if (seen.has(edge)) {
            problems.push(`edge ${edge.id} is held twice`);
        }

        seen.add(edge);
        if (drawn.get(edge.id) !== edge) {
            problems.push(`edge ${edge.id} is held but not drawn`);
        }
    }

    for (const edge of drawn.values()) {
        if (!seen.has(edge)) {
            problems.push(`edge ${edge.id} is drawn but not held`);
        }
    }

    return problems;
}

/** The base every layout engine extends: how the element adds, places, steps and removes. */
export abstract class LayoutEngine {
    static {
        layoutEngineInternals.setNodePosition = (engine, n, p) => {
            engine.setNodePosition(n, p);
        };
        layoutEngineInternals.pin = (engine, n) => {
            engine.pin(n);
        };
        layoutEngineInternals.unpin = (engine, n) => {
            engine.unpin(n);
        };
        layoutEngineInternals.positions = (engine) => engine.writablePositions;
        layoutEngineInternals.rest = (engine, resting) => {
            engine.resting = resting;
            if (resting) {
                engine.releasePublishScratch();
            }
        };
        layoutEngineInternals.scratchHeld = (engine) => engine.scratchRows.length + engine.scratchCoords.length;
        layoutEngineInternals.stepUnseen = (engine) => {
            engine.#unseen = true;
            try {
                engine.step();
            } finally {
                engine.#unseen = false;
            }
        };
        // An edge the working graph hides is drawn and, by design, never held.
        layoutEngineInternals.edgeProblems = (engine, drawn) =>
            engine.edgeProblems(
                engine.shown === null ? drawn : new Map([...drawn].filter(([, edge]) => engine.takesEdge(edge))),
            );
        // A NODE OR EDGE THE WORKING GRAPH HIDES NEVER REACHES THE ENGINE, whichever door it comes
        // through -- a build, a late arrival, a third party's engine -- so a hidden node exerts no
        // force and takes no slot in any layout (design/working-graph/design.md, section 7).
        layoutEngineInternals.addNode = (engine, n) => {
            if (engine.takesNode(n)) {
                engine.addNode(n);
            }
        };
        layoutEngineInternals.addEdge = (engine, e) => {
            if (engine.takesEdge(e)) {
                engine.addEdge(e);
            }
        };
        layoutEngineInternals.addNodes = (engine, nodes) => {
            engine.addNodes(engine.shown === null ? nodes : nodes.filter((n) => engine.takesNode(n)));
        };
        layoutEngineInternals.addEdges = (engine, edges) => {
            engine.addEdges(engine.shown === null ? edges : edges.filter((e) => engine.takesEdge(e)));
        };
        layoutEngineInternals.setView = (engine, view) => {
            engine.shown = view;
        };
        layoutEngineInternals.view = (engine) => engine.shown;
        layoutEngineInternals.setWorkingSource = (engine, source) => {
            engine.workingSource = source;
        };
        layoutEngineInternals.rowTaker = (engine) => engine?.rowTaker ?? null;
        layoutEngineInternals.takesNode = (engine, n) => engine.takesNode(n);
        layoutEngineInternals.takesEdge = (engine, e) => engine.takesEdge(e);
        layoutEngineInternals.positionOf = (engine, n) => {
            if (engine.takesNode(n)) {
                return engine.getNodePosition(n);
            }

            const out = { x: 0, y: 0, z: 0 };
            return engine.readNodePosition(n, out) ? out : undefined;
        };
        layoutEngineInternals.edgePositionOf = (engine, e, drawn) => {
            if (engine.takesEdge(e)) {
                return drawn !== undefined && endsAreNodeRows(engine) ? drawn : engine.getEdgePosition(e);
            }

            const src = layoutEngineInternals.positionOf(engine, e.srcNode);
            const dst = layoutEngineInternals.positionOf(engine, e.dstNode);
            return src === undefined || dst === undefined ? undefined : { src, dst };
        };
        layoutEngineInternals.removeNode = (engine, n) => {
            engine.removeNode(n);
        };
        layoutEngineInternals.removeEdge = (engine, e) => {
            engine.removeEdge(e);
        };
        layoutEngineInternals.attachPositions = (engine, positions) => {
            engine.attachPositions(positions);
        };
        layoutEngineInternals.setFollowers = (engine, rows, members) => {
            engine.setFollowers(rows, members);
        };
    }

    /** The name a consumer passes to `setLayout` to choose this layout. Every engine class declares one. */
    static type: string;
    /** The most dimensions this layout can arrange a graph in: 2, or 3 for one that also lays out depth. */
    static maxDimensions: number;

    /**
     * Whether this engine reads edge weights. See {@link LayoutEngineStatics.honorsWeights}.
     *
     * False here because most layouts have no weight channel at all: of the element's own
     * nineteen, only Kamada-Kawai and ForceAtlas2 can read one, and the other seventeen would be
     * advertising a control that changes nothing.
     */
    static honorsWeights = false;

    /**
     * The British spelling of {@link LayoutEngine.honorsWeights}. Undefined unless a class sets
     * it; when one does, it wins over `honorsWeights`, so an engine written against the old name
     * keeps its weight channel.
     * @deprecated Declare `static honorsWeights`. Removed in the next major.
     */
    static readonly honoursWeights?: boolean;

    /**
     * Whether this engine accepts a scope. See {@link LayoutEngineStatics.scoped}, which states the
     * contract a scoped engine accepts.
     *
     * False here because a one-shot arrangement recomputes every coordinate from scratch, and
     * where it would place a subset among nodes it may not move is a question nothing answers yet.
     */
    static scoped = false;

    /**
     * What a picker reads about this layout. See {@link LayoutEngineStatics.descriptor}.
     *
     * A third party's engine declares one and {@link LayoutEngine.register} publishes it to the
     * catalog; the element's own engines leave it undefined because their arrangements are
     * authored centrally.
     */
    static descriptor?: AuthoredLayoutDescriptor;

    /**
     * Whatever the engine wants to keep of the options it was built with.
     *
     * NOT AN OBLIGATION any more. The element used to rebuild an engine from this slot on a 2D/3D
     * switch, so an engine that never assigned it silently lost every option the consumer had set
     * -- which is what happened to the element's own two force engines. The manager rebuilds from
     * the options it was given instead, and this is now the engine's own business.
     */
    protected config?: Record<string, unknown>;

    /**
     * NEW: Zod-based options schema for unified validation and UI metadata
     *
     * Subclasses should override this to define their configurable options
     * using the new Zod-based schema system.
     */
    static zodOptionsSchema?: OptionsSchema;

    /**
     * The scene length that, filling the view's height, shows a node of size 1 under
     * `node.sizeSpace: "screen"` at 1/that of the height; null for the element's default (50, so a
     * size-1 node covers 2% of the view's height). A layout that knows the scale it draws at (the
     * location map's frame) supplies it.
     * @returns The length, or null.
     */
    get nodeScreenReference(): number | null {
        return null;
    }

    /**
     * The array in use: the element's once one has been found, otherwise this engine's own.
     *
     * Undefined until the first publish or read, so an engine that is constructed and thrown away
     * -- which is what `LayoutEngine.get()` does to probe a type -- allocates nothing.
     */
    private positionArray?: ElementPositions;

    /**
     * Set by {@link LayoutEngine.attachPositions}, which wins over the array a node offers.
     *
     * A host that hands the engine an array means it; without this flag the first published node
     * would silently swap that array for the one its own graph owns.
     */
    private positionArrayAttached = false;

    private scratchRows = new Float64Array(0);
    private scratchCoords = new Float64Array(0);
    /** Whether the element has stopped stepping this engine; see `layoutEngineInternals.rest`. */
    private resting = false;

    /** Set while the element steps the engine unseen; see `layoutEngineInternals.stepUnseen`. */
    #unseen = false;

    /**
     * The box the last {@link LayoutEngine.publishColumn} left the rows it was handed in: min x, y, z
     * then max x, y, z, in scene units. A row it kept (pinned or held) counts where it is kept.
     */
    private readonly publishedBox = new Float64Array(6);
    /** Whether {@link LayoutEngine.publishedBox} holds a row. */
    private publishedBoxHolds = false;

    /** The rows the element is holding still, or null when nothing is held. See {@link setHoldMask}. */
    private hold: NodeMask | null = null;

    /** The working graph this engine lays out, or null for the whole graph. See {@link shownView}. */
    private shown: WorkingView | null = null;

    /** Where {@link workingGraph} reads the working graph now; null for an engine with no element. */
    private workingSource: (() => WorkingView | null) | null = null;

    /** How many rows {@link hold} covers; a row at or past it is newer than the hold, so held. */
    private holdRows = 0;

    /** The rows the element places itself (group nodes following their members), or null. */
    private followers: ReadonlySet<number> | null = null;

    /** Each follower row's member rows. See {@link LayoutEngine.followerGroups}. */
    private followerMembers: ReadonlyMap<number, readonly number[]> = new Map();

    // basic functionality
    /**
     * Prepare the engine before its first step: an engine that loads code or data does it here.
     * The element awaits it once, after giving the engine the graph's nodes and edges.
     * @returns A promise that settles when the engine is ready.
     */
    abstract init(): Promise<void>;
    // The element's to call: the engine follows the graph slice, and a consumer who added or removed
    // an element here would leave the engine out of step with the graph, with no step to undo.
    // The element calls these through `layoutEngineInternals`; an engine author implements them.
    protected abstract addNode(n: Node): void;
    protected abstract addEdge(e: Edge): void;
    /**
     * Where the layout puts a node now.
     * @param n - The node.
     * @returns Its position, in scene units.
     */
    abstract getNodePosition(n: Node): Position;
    /**
     * Place one node, as a drag or a restore does. Protected: the element reaches it through
     * {@link layoutEngineInternals}, from the hooks that apply the `positions` and `pins` slices,
     * so a caller cannot place a node without a step.
     */
    protected abstract setNodePosition(n: Node, p: Position): void;
    /**
     * Where the layout puts an edge now: its two ends, and any route or label places the layout lays out.
     * @param e - The edge.
     * @returns Its ends, in scene units, and whatever else the layout placed for it.
     */
    abstract getEdgePosition(e: Edge): EdgePosition;
    /**
     * Where the layout put a node's external label (`xlabel`), when it places one (Graphviz's `xlp`): the label's
     * center, right and down of the node's center, in scene units. Undefined by default: the label then sits against
     * the node's top left corner.
     * @param _n - The node.
     * @returns The offset, or undefined when the layout places no external label.
     */
    getNodeXlabelOffset(_n: Node): readonly [right: number, down: number] | undefined {
        return undefined;
    }
    /**
     * Whether the layout left a node's external label (`xlabel`) out, so it is not drawn: a Graphviz layout of a graph
     * with `forcelabels=false` leaves out one that would cover another node. False by default.
     * @param _n - The node.
     * @returns True when the label is left out.
     * @since 3.34.0
     */
    isNodeXlabelLeftOut(_n: Node): boolean {
        return false;
    }
    // for animated layouts
    /**
     * Advance the layout by one step. An animated layout (a force simulation) moves its nodes a
     * little each call; a layout computed in one pass does nothing here. The element calls it every
     * frame until {@link LayoutEngine.isSettled} is true.
     */
    abstract step(): void;
    /** Hold a node where it is; protected for the reason {@link LayoutEngine.setNodePosition} is. */
    protected abstract pin(n: Node): void;
    /** Release a held node; protected for the reason {@link LayoutEngine.setNodePosition} is. */
    protected abstract unpin(n: Node): void;
    // properties
    /** Every node the engine lays out. */
    abstract get nodes(): Iterable<Node>;
    /**
     * Every edge the engine holds. An engine that takes an edge up later than it is told must
     * return an array: the frame loop notices that edge by the array's length.
     */
    abstract get edges(): Iterable<Edge>;
    /**
     * Whether the layout has finished moving nodes: true once further steps would change nothing,
     * which is when the element stops stepping it.
     */
    abstract get isSettled(): boolean;

    /**
     * How many edges {@link LayoutEngine.edges} holds, or -1 when it is not an array: what the frame loop reads to
     * notice an edge taken up late, without reading the list itself.
     * @returns The count.
     * @internal
     */
    get edgeCount(): number {
        const { edges } = this;
        return Array.isArray(edges) ? edges.length : -1;
    }

    /**
     * Start the layout again because a node's drawn size changed, when it keeps nodes apart by that size (`nodeGap`):
     * a node that grew after the layout came to rest may now cover another.
     * @returns True when the frame loop has to start stepping this layout again.
     * @internal
     */
    wakeForResize(): boolean {
        return false;
    }

    /**
     * Step again from where the bodies are, because the layout manager moved them: a 2D drawing
     * rising into 3D a step at a time (issue #9372). An engine that cannot is lifted in one go.
     * @returns True when the engine was woken and steps from the moved bodies.
     * @internal
     */
    wakeForLift(): boolean {
        return false;
    }

    /**
     * Whether this engine keeps nodes apart by their drawn size (`nodeGap`), so it must not step while a size is still
     * to come: see `UpdateManager.updateLayout`.
     * @returns True when the engine reads node sizes.
     * @internal
     */
    get spacesBySize(): boolean {
        return false;
    }

    /**
     * How this engine takes rows stored with no `Node` or `Edge` as bodies of its own, or null when
     * it lays out only what it is handed as `Node`s and `Edge`s, or reads every row from the snapshot.
     * The element reaches it through `layoutEngineInternals.rowTaker`.
     * @returns The hand-over, or null.
     * @internal
     */
    protected get rowTaker(): RowBodies | null {
        return null;
    }

    /**
     * Whether a 2D/3D switch starts this engine from the element's arrangement (see
     * {@link LayoutEngine.loadArrangement}) instead of placing its bodies from the seed.
     * @returns True when it does.
     * @internal
     */
    get startsFromArrangement(): boolean {
        return false;
    }

    /**
     * Add multiple nodes to the layout engine
     * @param nodes - Array of nodes to add
     */
    protected addNodes(nodes: Node[]): void {
        for (const n of nodes) {
            this.addNode(n);
        }
    }

    /**
     * Add multiple edges to the layout engine
     * @param edges - Array of edges to add
     */
    protected addEdges(edges: Edge[]): void {
        for (const e of edges) {
            this.addEdge(e);
        }
    }

    /**
     * Take a node out of the layout, before the element disposes the mesh that drew it.
     *
     * Declared here, with a default that does nothing, because it used to be duck-typed by the
     * element's data manager and implemented by none of the nineteen engines that ship here: an
     * author learned it existed by reading the element's source, and got no worked example. An
     * engine that keeps its own node list must override this, or it holds every removed node --
     * and everything that node references -- for as long as the engine lives.
     * @param _n - the node leaving the graph
     */
    protected removeNode(_n: Node): void {
        // An engine that keeps no list of its own has nothing to forget.
    }

    /**
     * The edge half of {@link LayoutEngine.removeNode}, with the same default and the same reason.
     * @param _e - the edge leaving the graph
     */
    protected removeEdge(_e: Edge): void {
        // An engine that keeps no list of its own has nothing to forget.
    }

    /**
     * Settle nodes that reached the graph after this layout was already running.
     *
     * THE DEFAULT IS THE ELEMENT'S OWN FALLBACK -- up to ten steps, stopping early if the engine
     * settles -- so a simulation behaves exactly as it did before the hook was declared, and an
     * engine that can place a newcomer without re-running the whole simulation overrides it. It
     * lives on the base class rather than in the manager because the manager cannot tell "did not
     * implement it" from "implemented it as a deliberate no-op", and the difference decides
     * whether ten steps run.
     * @param _nodes - the nodes that have just arrived
     */
    updatePositions(_nodes: readonly Node[]): void {
        for (let i = 0; i < INCREMENTAL_STEPS; i++) {
            if (this.isSettled) {
                return;
            }

            this.step();
        }
    }

    /**
     * Release whatever this engine holds. The element calls it when the reader switches layouts
     * and when the graph is torn down, and never uses the engine again afterwards.
     *
     * Declared with a do-nothing default for the same reason as `removeNode`:
     * it was duck-typed, undeclared and unimplemented by every engine here.
     */
    dispose(): void {
        // An engine that holds no worker, no timer and no listener has nothing to release.
    }

    /**
     * Strict state: what is wrong with this engine's hold on the drawn edges, checked after every
     * derivation pass. An engine that keeps a copy of the edges must hold every drawn edge once
     * and nothing else, or a redraw asks it for a position it cannot give. Reads nothing lazily:
     * the check must not change what it checks.
     * @param drawn - The edges the element draws.
     * @returns One sentence per problem; empty when there is none.
     */
    protected edgeProblems(drawn: ReadonlyMap<string, Edge>): string[] {
        return heldEdgeProblems(this.edges, drawn);
    }

    /**
     * The summed weight of every ordered endpoint pair these edges cover, read from the element's
     * graph store, or null when every weight is 1 or the edges reach no store.
     *
     * Parallel edges between the same two nodes are SUMMED into one number, keyed by
     * {@link LayoutEngine.pairWeightKey}. None of the element's own engines call this.
     * @param edges - the edges to read, usually `this._edges`
     * @returns pair key to summed weight, or null
     * @deprecated Register the layout with `registerSnapshotLayout` from
     * `@graphty/graphty-element/extend` and read the weights of the snapshot input's `stored` graph.
     */
    protected pairWeights(edges: readonly Edge[]): Map<string, number> | null {
        // An engine driven without an element has edges whose parent answers none of this.
        const data = edges[0]?.parentGraph?.getDataManager?.();
        const weights = data === undefined ? null : (wholeGraph(data).edgeList().weights ?? null);
        if (weights === null) {
            return null;
        }

        const summed = new Map<string, number>();
        let informative = false;
        for (const e of edges) {
            const stored = e.index >= 0 && e.index < weights.length ? weights[e.index] : 1;
            informative ||= stored !== 1;
            const key = orderedPairKey(e.srcId, e.dstId);
            summed.set(key, (summed.get(key) ?? 0) + stored);
        }

        return informative ? summed : null;
    }

    /**
     * The key an ordered endpoint pair is filed under in a {@link LayoutEngine.pairWeights} map.
     * @param source - the edge's source node id
     * @param target - the edge's target node id
     * @returns a key unique to that ordered pair
     * @deprecated See {@link LayoutEngine.pairWeights}.
     */
    protected pairWeightKey(source: NodeIdType, target: NodeIdType): string {
        return orderedPairKey(source, target);
    }

    /**
     * The coordinates this engine publishes, read-only.
     *
     * Read-only because the array is the element's: a write here would move or pin a node with no
     * undo step. The engine writes through `writeNodePosition`; a consumer
     * places and pins nodes through `session.positions`.
     * @returns the coordinates in use, read-only
     */
    get nodePositions(): ReadonlyElementPositions {
        return this.readonlyPositionArray;
    }

    /** The read-only view {@link LayoutEngine.nodePositions} hands out; reads the array in use now. */
    private readonly readonlyPositionArray = readonlyPositions(() => this.writablePositions);

    /**
     * The array this engine publishes node coordinates into, writable.
     *
     * Allocated on demand, so reading it is enough to make an engine that has never been handed an
     * element's array produce one of its own. The element reaches it through
     * {@link layoutEngineInternals}.
     * @returns the position array in use
     */
    private get writablePositions(): ElementPositions {
        this.positionArray ??= new ElementPositions(0);
        return this.positionArray;
    }

    /**
     * Hand this engine the array it must publish into, and stop it adopting any other.
     *
     * This is how a host says "these coordinates are mine": the engine writes into the array the
     * host already lends to its snapshots, so a layout, a drag and a GPU readback all land in the
     * one place and a re-freeze loses none of them.
     * @param positions - the element-owned array
     */
    protected attachPositions(positions: ElementPositions): void {
        this.positionArray = positions;
        this.positionArrayAttached = true;
    }

    /**
     * The working graph this engine lays out: the part of the graph the filters leave shown (never
     * the time window), while the session's `workingGraph` option is on and something is
     * hidden. Null lays out the whole graph. A node or edge it hides is never added to the engine,
     * and no layout write reaches its row, so it keeps its last position.
     * @returns The view, or null.
     * @internal
     */
    protected get shownView(): WorkingView | null {
        return this.shown;
    }

    /**
     * The graph a layout reads, as it stands now: the working graph's view of what the filters
     * show, or the whole graph's view when nothing is hidden or the whole graph was chosen by name.
     * Its `snapshot` is a `WorkingSnapshot`, the only graph a layout definition accepts, so a hidden
     * node never reaches one. Null for an engine driven with no element, which has no working graph.
     * @returns The view, or null.
     * @internal
     */
    protected get workingGraph(): WorkingView | null {
        return this.workingSource?.() ?? null;
    }

    /**
     * Whether the working graph hides this row: a row it covers whose bit is clear. A row newer
     * than the view (a node added since) is not hidden until the next freeze says so.
     * @param index - The node's row.
     * @returns True when the row is hidden.
     * @internal
     */
    protected hidesRow(index: number): boolean {
        const view = this.shown;
        return view !== null && index < view.graph.nodeCount && !maskTest(view.nodes, index);
    }

    /**
     * Whether this engine lays out a node.
     * @param n - The node.
     * @returns False for a node the working graph hides.
     */
    private takesNode(n: Node): boolean {
        return !this.hidesRow(n.index);
    }

    /**
     * Whether this engine lays out an edge: both its ends are taken, and the working graph does not
     * hide the edge itself.
     * @param e - The edge.
     * @returns False for an edge the working graph hides.
     */
    private takesEdge(e: Edge): boolean {
        const view = this.shown;
        if (view === null) {
            return true;
        }

        if (e.index < view.graph.edgeCount) {
            return maskTest(view.edges, e.index);
        }

        return this.takesNode(e.srcNode) && this.takesNode(e.dstNode);
    }

    /**
     * Hold the nodes a scoped layout may not move, or release them all with null.
     *
     * The element calls this on an engine whose class declares `static scoped = true`, after
     * `init()` and after every renumbering of the graph. A set bit is a held row. A row at or past
     * `rows` belongs to a node that arrived after the scope was captured, and is held too: the
     * members of a scoped layout are the ones it started with. An engine that overrides this calls
     * `super.setHoldMask` first and then fixes held nodes in its own state (see
     * {@link LayoutEngineStatics.scoped}).
     * @param mask - One bit per row, set for a row to hold; null holds nothing.
     * @param rows - How many rows the mask covers.
     */
    setHoldMask(mask: NodeMask | null, rows: number): void {
        this.hold = mask;
        this.holdRows = mask === null ? 0 : rows;
    }

    /**
     * The hold mask the element last handed this engine, or null when nothing is held.
     * @returns The mask, which the caller must not change.
     */
    get holdMask(): NodeMask | null {
        return this.hold;
    }

    /**
     * Whether the element is holding this row still for a scoped layout.
     * @param index - The node's row, or `INVALID_INDEX`.
     * @returns True while a hold is set and the row is held or newer than the hold.
     */
    protected isHeld(index: number): boolean {
        if (this.isFollower(index)) {
            return true;
        }

        const { hold } = this;
        if (hold === null) {
            return false;
        }

        return index >= this.holdRows || !Number.isInteger(index) || index < 0 || maskTest(hold, index);
    }

    /**
     * Hand the engine the rows the element places itself: group nodes with no stored position,
     * which follow their members' box. Each is held like a scoped layout's held row -- never
     * integrated, never written by a layout step -- and an engine with forces of its own makes
     * it exert none (see {@link LayoutEngine.isFollower}). Re-applies the hold through
     * {@link LayoutEngine.setHoldMask}, so an engine that fixes held nodes in its own state picks
     * the followers up too.
     * @param rows - The follower rows, or null for none.
     * @param members - Each follower row's member rows, the nodes it holds directly.
     */
    protected setFollowers(
        rows: ReadonlySet<number> | null,
        members: ReadonlyMap<number, readonly number[]> = new Map(),
    ): void {
        const followers = rows === null || rows.size === 0 ? null : rows;
        this.followerMembers = members;
        // No followers before or after: the hold stands as it is. Re-applied, it re-pins every body, which the first
        // frame of every new engine paid for nothing (a 2D/3D switch at 10,000 nodes, issue #10226).
        if (followers === null && this.followers === null) {
            return;
        }

        this.followers = followers;
        this.setHoldMask(this.hold, this.holdRows);
    }

    /**
     * Whether a {@link LayoutEngine.publishColumn} that may place a row for the first time leaves this
     * row as the lane holds it, judged without writing a publish the lane owes.
     * @param lane - The lane.
     * @param row - The row, inside the lane's live count.
     * @param x - The x the publish carries for it.
     * @param y - The y.
     * @param z - The z.
     * @returns True when the publish would not write the row.
     * @internal
     */
    protected publishLeavesRow(lane: ElementPositions, row: number, x: number, y: number, z: number): boolean {
        if (!isPublishable(row, x, y, z)) {
            return true;
        }

        const placed = isStorableCoordinate(lane.unsettledView()[POSITION_COMPONENTS * row]);
        return placed && this.keptInPlace(row, placed, lane.isPinned(row), this.holdsAny) !== null;
    }

    /**
     * Whether a publish leaves a row where it is: one the working graph hides keeps its place
     * undrawn, and a pinned or held row keeps its place drawn.
     * @param row - The row.
     * @param placed - Whether it has a coordinate.
     * @param pinned - Whether it is pinned.
     * @param holds - Whether any row is held.
     * @returns `"hidden"` or `"kept"` when the publish skips it, else null.
     */
    private keptInPlace(row: number, placed: boolean, pinned: boolean, holds: boolean): "hidden" | "kept" | null {
        if (placed && this.hidesRow(row)) {
            return "hidden";
        }

        if (pinned || (holds && placed && this.isHeld(row))) {
            return placed ? "kept" : "hidden";
        }

        if (placed && this.#unseen) {
            return "kept";
        }

        return null;
    }

    /**
     * Reads a `clusterBy` path through the session; set by `LayoutManager` before `init()`.
     * @internal
     */
    clusterColumn: ClusterColumn | null = null;

    /**
     * The stored record of a row with no `Node`, which the layout manager fills in; read for `clusterBy` under
     * renderPath "batched".
     * @internal
     */
    rowRecord: ((row: number) => unknown) | null = null;

    /**
     * The store's row of a node id, which the layout manager fills in; read for `clusterBy` under renderPath
     * "batched", where a row the engine holds may have no `Node` to ask.
     * @internal
     */
    storeRowOf: ((id: NodeIdType) => number) | null = null;

    /**
     * Read `clusterBy` again because a run's results changed, and start the layout again when the communities did.
     * @returns True when the frame loop has to start stepping this layout again.
     * @internal
     */
    wakeForClusters(): boolean {
        return false;
    }

    /**
     * Whether the element places this row itself, as a group following its members: an engine
     * with forces of its own gives it none, so it neither repels nor attracts another node.
     * @param index - The node's row.
     * @returns True for a follower row.
     */
    protected isFollower(index: number): boolean {
        return this.followers?.has(index) === true;
    }

    /**
     * The groups the element places round their members (see {@link LayoutEngine.isFollower}),
     * each with the rows of the members it holds directly: for an engine that keeps a group's
     * members together itself, as Graphviz does with a cluster.
     * @returns The groups by row; empty for none.
     */
    protected get followerGroups(): ReadonlyMap<number, readonly number[]> {
        return new Map([...(this.followers ?? [])].map((row) => [row, this.followerMembers.get(row) ?? []]));
    }

    /**
     * Whether any row is held, by a scope or as a follower.
     * @returns True when {@link LayoutEngine.isHeld} can answer true.
     */
    protected get holdsAny(): boolean {
        return this.hold !== null || this.followers !== null;
    }

    /**
     * Copy every node's current coordinates out of the engine and into the position array.
     *
     * Engines call this at the end of a step, so that by the time anything draws, the array is the
     * answer rather than a copy of it. The default walks the engine's own nodes through
     * {@link LayoutEngine.getNodePosition}, which is correct for any engine but allocates one
     * object per node; an engine that can read its own state without allocating overrides it, and
     * an engine that already writes straight into the array overrides it to do nothing.
     */
    publishPositions(): void {
        for (const n of this.nodes) {
            const pos = this.getNodePosition(n);
            this.writeNodePosition(n, pos.x, pos.y, pos.z ?? 0);
        }
    }

    /**
     * Take the coordinates in the position array as this engine's own, and stay at rest.
     *
     * Undo and redo write where the nodes were into the array and then call this, so the next
     * drag, add or `setRunning(true)` starts from the restored arrangement instead of the one the
     * engine was holding. The default hands every placed node back through
     * `setNodePosition`, which is right for any engine that keeps coordinates of
     * its own; an engine that can adopt the array in one pass overrides it.
     */
    loadArrangement(): void {
        const at = { x: 0, y: 0, z: 0 };
        for (const n of this.nodes) {
            if (this.readNodePosition(n, at)) {
                this.setNodePosition(n, at);
            }
        }
    }

    /**
     * Read a node's published coordinates into an object the CALLER owns.
     *
     * The point of the out parameter is that a renderer can pass the vector it is about to draw
     * with and allocate nothing per node per frame. A row that no engine has placed answers false
     * and leaves `out` untouched, so the caller keeps whatever it had rather than being handed a
     * NaN or an origin it cannot tell from a real coordinate.
     * @param n - the node to read
     * @param out - the object to fill; a Babylon `Vector3` is one, which is the point
     * @param out.x - receives the scene-unit x
     * @param out.y - receives the scene-unit y
     * @param out.z - receives the scene-unit z
     * @returns true when the node has a placed row
     */
    readNodePosition(n: Node, out: { x: number; y: number; z: number }): boolean {
        this.positionsFor(n);
        return this.readRowPosition(n.index, out);
    }

    /**
     * Read one row's published coordinates, as {@link LayoutEngine.readNodePosition} reads a node's,
     * for a row drawn with no `Node`.
     * @param row - The row.
     * @param out - The object to fill.
     * @param out.x - receives the scene-unit x
     * @param out.y - receives the scene-unit y
     * @param out.z - receives the scene-unit z
     * @param lane - The element's array the row is in, adopted as a `Node`'s is when no array is
     *     attached: an engine handed only rows has met no `Node` to adopt it from.
     * @returns true when the row is placed
     */
    protected readRowPosition(row: number, out: { x: number; y: number; z: number }, lane?: ElementPositions): boolean {
        const positions = lane === undefined ? this.writablePositions : this.positionsFor(lane);
        if (!positions.isPlaced(row)) {
            return false;
        }

        positions.read(row, out);
        return true;
    }

    /**
     * Answer a read of one node from the engine's own coordinates: publish them over the node's
     * row and read the row back, so a caller reading one node at a time sees what a caller reading
     * the array in bulk does.
     *
     * A READ NEVER PLACES A ROW. A row that is unplaced stays unplaced, and the answer is null: a
     * step or a placement places it. An engine that keeps coordinates of its own still holds one
     * for a node whose row undo has just put back to unplaced, and a redraw reading it would
     * otherwise place the node outside any history step -- at an earlier history position where it
     * was never placed (issue #582).
     * @param n - the node read
     * @param x - the engine's scene-unit x
     * @param y - the engine's scene-unit y
     * @param z - the engine's scene-unit z
     * @returns the node's published coordinates, or null when its row is unplaced or missing
     */
    protected publishOnRead(n: Node, x: number, y: number, z: number): Position | null {
        const out = { x: 0, y: 0, z: 0 };
        if (!this.readNodePosition(n, out)) {
            return null;
        }

        this.writeNodePosition(n, x, y, z);
        this.readNodePosition(n, out);
        return out;
    }

    /**
     * Publish one node's coordinates, growing the array to reach its row.
     *
     * Three things are silently skipped rather than thrown, because this runs inside a layout step
     * and a throw there kills the frame: a node with no row in the graph (`INVALID_INDEX`, which a
     * record whose id the graph builder would not take carries for its whole life), a node whose
     * index is not a row number at all, and a coordinate that cannot be stored. That last one is
     * the important one -- a force layout that divided by a zero distance produces NaN, and an
     * overflow of the f32 the array stores produces an infinity. Either one, written, would make
     * the row read back as a place: the mesh vanishes and the scene bounds and camera framing go
     * with it. Left alone, the row stays unplaced and the node keeps the coordinates it had.
     *
     * The array is GROWN to reach the row rather than the write being refused. A node's index is
     * handed out the moment its record is taken, but its row only appears when the graph is next
     * frozen, and a layout that ran in between would otherwise be thrown away in silence. Growth is
     * prefix-stable and fills what it adds with NaN, so it cannot disturb a row anything else
     * placed; the one thing it does change is that a node this engine placed before the first
     * freeze counts as placed, which is what makes a file's own coordinates yield to it.
     *
     * A PINNED ROW REFUSES A LAYOUT STEP. This is the whole of "a pin is meaningful under every
     * arrangement": fourteen of the element's nineteen engines implement `pin()` as a no-op and
     * `setNodePosition` as a no-op too, so before this guard a reader who dragged a node under a
     * static layout watched it snap back the next time the layout recomputed. One refusal here
     * covers every engine, including one written by a third party that has never heard of pinning,
     * because every engine reaches the shared array through this method.
     *
     * A DRAG IS NOT A LAYOUT STEP. `intent: "placement"` writes straight through, so a reader can
     * move a pinned node and have it stay where they put it; without that distinction the guard
     * would make a pinned node undraggable, which is the opposite of what a pin is for. The
     * default is `"layout"` so that an engine written before the parameter existed -- a plugin's
     * step loop -- is guarded without knowing it, and only the placement paths have to opt out.
     * @param n - the node being placed
     * @param x - scene-unit x
     * @param y - scene-unit y
     * @param z - scene-unit z
     * @param intent - `"layout"` for a simulation step, `"placement"` for a drag or a replay
     * @returns true when the row was written
     */
    protected writeNodePosition(
        n: Node,
        x: number,
        y: number,
        z: number,
        intent: "layout" | "placement" = "layout",
    ): boolean {
        const { index } = n;
        if (index === INVALID_INDEX || !Number.isInteger(index) || index < 0) {
            return false;
        }

        if (!isStorableCoordinate(x) || !isStorableCoordinate(y) || !isStorableCoordinate(z)) {
            return false;
        }

        const positions = this.positionsFor(n);
        // A HELD ROW IS REFUSED LIKE A PINNED ONE, once it has a coordinate. A node that arrived
        // after a scoped layout started has none, and its first coordinate lands so that it is
        // drawn somewhere; from then on it stays where that put it.
        if (
            intent === "layout" &&
            (positions.isPinned(index) ||
                ((this.isHeld(index) || this.hidesRow(index) || this.#unseen) && positions.isPlaced(index)))
        ) {
            return false;
        }

        if (index >= positions.count) {
            positions.grow(index + 1);
        }

        positions.write(index, x, y, z);
        return true;
    }

    /**
     * The reusable column an engine fills for {@link LayoutEngine.publishColumn}.
     * @param count - how many rows it will fill
     * @returns each entry's row, and three coordinates per entry. The rows are doubles, not u32s,
     *     so that an index that is no row number reaches the guard as it is instead of wrapping
     * @internal
     */
    protected publishScratch(count: number): { rows: Float64Array; coords: Float64Array } {
        if (this.scratchRows.length < count) {
            this.scratchRows = new Float64Array(count);
            this.scratchCoords = new Float64Array(3 * count);
        }

        return { rows: this.scratchRows, coords: this.scratchCoords };
    }

    /**
     * Let go of {@link LayoutEngine.publishScratch}'s arrays, which a layout that publishes once
     * and then holds its answer would otherwise keep for the life of the graph (42 MiB at a
     * million nodes). The next publish allocates them again.
     * @internal
     */
    protected releasePublishScratch(): void {
        this.scratchRows = new Float64Array(0);
        this.scratchCoords = new Float64Array(0);
    }

    /**
     * Publish a whole column: {@link LayoutEngine.writeNodePosition}'s guards in one loop over typed
     * arrays, with the array resolved once instead of per node.
     * @param n - any node of the column, or the element's array itself, which resolves the array;
     *     nothing is published without one
     * @param rows - each entry's row
     * @param coords - each entry's scene-unit x, y, z
     * @param count - how many entries to publish
     * @param firstPlacement - true when a row with no coordinate takes this one as a placement,
     *     whatever pin or hold it carries
     * @internal
     */
    protected publishColumn(
        n: Node | ElementPositions | undefined,
        rows: Float64Array,
        coords: Float64Array,
        count: number,
        firstPlacement = false,
    ): void {
        this.#publishColumn(n, rows, coords, count, firstPlacement);
        // A settled or stopped simulation publishes seldom if ever again, so the scratch (42 MiB at
        // a million nodes) is let go rather than kept for the life of the graph; a running one
        // reuses it every frame.
        if (rows === this.scratchRows && (this.resting || this.isSettled)) {
            this.releasePublishScratch();
        }
    }

    /**
     * {@link LayoutEngine.publishColumn}, before the scratch is let go.
     * @param n - see {@link LayoutEngine.publishColumn}
     * @param rows - see {@link LayoutEngine.publishColumn}
     * @param coords - see {@link LayoutEngine.publishColumn}
     * @param count - see {@link LayoutEngine.publishColumn}
     * @param firstPlacement - see {@link LayoutEngine.publishColumn}
     */
    #publishColumn(
        n: Parameters<LayoutEngine["publishColumn"]>[0],
        rows: Float64Array,
        coords: Float64Array,
        count: number,
        firstPlacement: boolean,
    ): void {
        if (n === undefined) {
            return;
        }

        const positions = this.positionsFor(n);
        const holds = this.holdsAny;
        let live = positions.count;
        let array = positions.view(live);
        let pins = positions.pinnedView(live);
        let written = 0;
        let changed = 0;
        // The rows that now hold something else, so a frame updates their nodes and no other (issue #9164).
        const changedRows = new ChangedRows(live);
        const box = this.publishedBox;
        box.fill(Infinity, 0, 3);
        box.fill(-Infinity, 3, 6);
        for (let i = 0; i < count; i++) {
            const row = rows[i];
            const x = coords[3 * i];
            const y = coords[3 * i + 1];
            const z = coords[3 * i + 2];
            if (!isPublishable(row, x, y, z)) {
                continue;
            }

            const base = POSITION_COMPONENTS * row;
            const placed = row < live && isStorableCoordinate(array[base]);
            const guarded = placed || !firstPlacement;
            const kept = guarded ? this.keptInPlace(row, placed, pins[row] === 1, holds) : null;
            if (kept !== null) {
                // A kept row is still drawn, where it was kept; an unplaced one, or one the working
                // graph hides, is not drawn.
                grow(box, array[base], array[base + 1], array[base + 2], kept === "kept");
                continue;
            }

            grow(box, x, y, z);

            if (row >= live) {
                positions.grow(row + 1);
                live = positions.count;
                array = positions.view(live);
                pins = positions.pinnedView(live);
            }

            if (
                array[base] !== Math.fround(x) ||
                array[base + 1] !== Math.fround(y) ||
                array[base + 2] !== Math.fround(z)
            ) {
                changedRows.note(row);
                changed++;
            }

            array[base] = x;
            array[base + 1] = y;
            array[base + 2] = z;
            written++;
        }

        positions.moved(written, changed, changedRows.rows ?? undefined);
        this.publishedBoxHolds = box[0] <= box[3];
    }

    /**
     * The box, in scene units, the rows of the last publish were left in, measured in the publish's
     * own loop so that reading it walks no row. Null before a publish that placed a row, and from an
     * engine that holds rows outside its publish (a scope or followers), whose box it is not.
     * Only engines whose one publish is one {@link LayoutEngine.publishColumn} answer it.
     * @returns Min x, y, z then max x, y, z, live until the next publish; or null.
     * @internal
     */
    publishedBounds(): Readonly<Float64Array> | null {
        return null;
    }

    /**
     * Take rows an engine left out of its last {@link LayoutEngine.publishColumn} (rows it keeps
     * itself, such as pinned or dragged ones) into {@link LayoutEngine.publishedBounds}, where they
     * are drawn now. An unplaced row is not drawn and does not count.
     * @param n - The element's array, or a node of its graph; undefined when nothing was published.
     * @param rows - The kept rows.
     * @internal
     */
    protected keepInPublishedBox(n: Node | ElementPositions | undefined, rows: ReadonlySet<number>): void {
        if (n === undefined || rows.size === 0) {
            return;
        }

        const positions = this.positionsFor(n);
        const live = positions.count;
        const array = positions.view(live);
        const box = this.publishedBox;
        for (const row of rows) {
            const base = POSITION_COMPONENTS * row;
            if (row < live && isStorableCoordinate(array[base])) {
                grow(box, array[base], array[base + 1], array[base + 2]);
            }
        }

        this.publishedBoxHolds = box[0] <= box[3];
    }

    /**
     * {@link LayoutEngine.publishedBounds} for an engine that publishes in one
     * {@link LayoutEngine.publishColumn}.
     * @returns The box, or null.
     * @internal
     */
    protected lastPublishedBox(): Readonly<Float64Array> | null {
        return this.publishedBoxHolds && !this.holdsAny ? this.publishedBox : null;
    }

    /**
     * The array to use for this node: the one its own graph owns, unless a host attached one.
     *
     * Resolved on every call rather than cached, because the element REPLACES its array when a
     * dataset is discarded -- the store and everything keyed into it is thrown away and rebuilt --
     * and an engine outlives that. A cached reference would keep publishing into the array of a
     * graph that no longer exists, which is invisible: every write succeeds and nothing draws.
     * @param n - the node being published or read, or the element's array itself
     * @returns the array to write to and read from
     */
    private positionsFor(n: Node | ElementPositions): ElementPositions {
        if (!this.positionArrayAttached) {
            // A node built by hand for a unit test, or one belonging to a host that keeps no
            // position array, answers nothing here and the engine keeps its own.
            const owned = n instanceof ElementPositions ? n : writableLane(n.parentGraph?.getDataManager?.());
            if (owned !== undefined) {
                this.positionArray = owned;
            }
        }

        return this.writablePositions;
    }

    /**
     * Get the type identifier for this layout engine
     * @returns The layout engine type string
     */
    get type(): string {
        return (this.constructor as typeof LayoutEngine).type;
    }

    /**
     * File a layout engine class under the name it declares, and publish what it says about
     * itself to the catalog.
     *
     * WHAT CHANGED AND WHY. This used to read `cls.type` through a cast and put the class in a
     * map, which meant a class with no `static type` registered under the string "undefined", a
     * second class under a taken name silently replaced the first, and a registered engine
     * reached no catalog at all -- so a third party's layout could run but could never be
     * offered by a picker, described in a reader's language, or found by `layoutIdForEngine`.
     *
     * A third party's class must declare a `static descriptor` whose `id` equals its
     * `static type`. The element's own nineteen are the one exemption, because their arrangements
     * are authored centrally in the layout catalog where several engines may sit behind one
     * public name.
     * @param cls - The layout engine class.
     * @param options - How to register it; `strict` refuses a different layout under a taken id.
     * @returns The same class, so a declaration can register itself in one expression.
     * @throws A `GraphtyError` with `E_BAD_COMMAND` when the class declares no `static type`, no
     * `static descriptor`, or a descriptor whose `id` disagrees with its `static type`; or with
     * `E_DUPLICATE_PLUGIN` when the name or the descriptor id is one the element itself ships.
     */
    static register<T extends LayoutEngineClass>(cls: T, options?: RegisterOptions): T {
        const declared = cls as RegisterableLayout;
        const { type, descriptor } = declared;

        if (typeof type !== "string" || type === "") {
            throw new GraphtyError({
                code: "E_BAD_COMMAND",
                message: "a layout engine is filed under its `static type`, and this class declares none",
                source: "registry",
                details: { kind: "layout", field: "type" },
            });
        }

        if (layoutEngineRegistry.get(type) === cls) {
            // The same class handed over twice, which is what a bundler re-evaluating a module or
            // hot module replacement re-running one looks like. One engine, not two.
            return cls;
        }

        const isBuiltIn = BUILT_IN_LAYOUT_ENGINES.includes(type);

        if (descriptor === undefined) {
            if (!isBuiltIn) {
                throw new GraphtyError({
                    code: "E_BAD_COMMAND",
                    message:
                        `the layout "${type}" declares no \`static descriptor\`, so nothing could offer it: a ` +
                        "picker reads the catalog, and an engine the catalog does not carry is reachable " +
                        "only by a consumer who already knows its name",
                    source: "registry",
                    details: { kind: "layout", name: type, field: "descriptor" },
                });
            }

            if (layoutEngineRegistry.hasOwn(type)) {
                throw duplicateBuiltInEngine(type);
            }

            layoutEngineRegistry.set(type, cls);
            return cls;
        }

        if (isBuiltIn) {
            throw duplicateBuiltInEngine(type);
        }

        if (descriptor.id !== type) {
            throw new GraphtyError({
                code: "E_BAD_COMMAND",
                message:
                    `the layout "${type}" describes itself as "${descriptor.id}". A layout has ONE key: the name ` +
                    "`setLayout` takes and the name the catalog publishes are the same string, so nothing has " +
                    "to be named twice and a saved document means one thing",
                source: "registry",
                details: { kind: "layout", name: type, field: "descriptor.id", id: descriptor.id },
            });
        }

        // Published BEFORE the class is filed, so a refused descriptor leaves nothing registered:
        // an engine reachable by name whose descriptor nothing carries is exactly the half-built
        // state this check exists to prevent.
        //
        // `honorsWeights` and `scoped` are taken from the class rather than from the descriptor the author
        // wrote, because the engine is where the fact is true: a descriptor that claimed weights
        // for an engine whose arrangement ignores them would put a live control in front of a
        // reader that changes nothing.
        const weightsHonored = honorsWeights(declared);
        publishLayoutDescriptor(
            {
                descriptor: {
                    ...descriptor,
                    honorsWeights: weightsHonored,
                    honoursWeights: weightsHonored,
                    scoped: declared.scoped ?? false,
                },
                type,
            },
            options,
        );
        layoutEngineRegistry.set(type, cls);
        return cls;
    }

    /**
     * Get a layout engine instance by type
     * @param type - The layout engine type identifier
     * @param opts - Configuration options for the layout engine
     * @returns A new layout engine instance or null if type not found
     */
    static get(type: string, opts: object = {}): LayoutEngine | null {
        const SourceClass = layoutEngineRegistry.get(type);
        if (SourceClass) {
            return new SourceClass(opts);
        }

        return null;
    }

    /**
     * Get dimension-specific options for this layout
     * @param dimension - The desired dimension (2 or 3)
     * @returns Options object for the dimension or null if unsupported
     */
    static getOptionsForDimension(dimension: 2 | 3): object | null {
        // Check if this layout supports the requested dimension
        if (dimension > this.maxDimensions) {
            return null;
        }

        // Default implementation returns nothing - subclasses override to provide
        // dimension-specific options (e.g., { dim: 2 } or { twoD: true })
        return {};
    }

    /**
     * Get dimension-specific options for a layout by type
     * @param type - The layout engine type identifier
     * @param dimension - The desired dimension (2 or 3)
     * @returns Options object for the dimension or null if type not found or unsupported
     */
    static getOptionsForDimensionByType(type: string, dimension: 2 | 3): object | null {
        const SourceClass = layoutEngineRegistry.get(type);
        if (!SourceClass) {
            return null;
        }

        return (SourceClass as unknown as typeof LayoutEngine).getOptionsForDimension(dimension);
    }

    /**
     * Get the Zod-based options schema for this layout
     * @returns The options schema, or an empty object if no schema defined
     */
    static getZodOptionsSchema(): OptionsSchema {
        return this.zodOptionsSchema ?? {};
    }

    /**
     * Check if this layout has a Zod-based options schema
     * @returns true if the layout has options defined
     */
    static hasZodOptions(): boolean {
        return this.zodOptionsSchema !== undefined && Object.keys(this.zodOptionsSchema).length > 0;
    }

    /**
     * Get a list of all registered layout types
     * @returns Array of registered layout type identifiers
     */
    static getRegisteredTypes(): string[] {
        return Array.from(layoutEngineRegistry.keys());
    }

    /**
     * Get a layout class by type
     * @param type - The layout engine type identifier
     * @returns The layout engine class or null if not found
     */
    static getClass(type: string): (LayoutEngineClass & LayoutEngineStatics) | null {
        return (layoutEngineRegistry.get(type) as (LayoutEngineClass & LayoutEngineStatics) | null) ?? null;
    }
}

/**
 * The options every layout computed in one pass accepts. Other keys pass through untouched, for the
 * layout itself to read.
 */
export const SimpleLayoutConfig = z.looseObject({
    /** How many scene units one layout unit spans: larger spreads the drawing out. Defaults to 100. */
    scalingFactor: z.number().default(100),
});
/** The options of a layout computed in one pass, with every default filled in. */
export type SimpleLayoutConfigType = z.infer<typeof SimpleLayoutConfig>;
/** The options a layout computed in one pass is constructed with; every one may be left out. */
export type SimpleLayoutOpts = Partial<SimpleLayoutConfigType>;

/**
 * The configuration fields a geometric layout that runs in 2D or 3D around a center shares
 * (circular, spiral): no entry point exports it.
 */
export const centeredLayoutConfigShape = {
    ...SimpleLayoutConfig.shape,
    scalingFactor: z.number().default(80),
    scale: z.number().positive().default(1),
    center: z.array(z.number()).min(2).max(3).or(z.null()).default(null),
    dim: z.number().default(2),
};

/** What a static engine reads the graph through: the element's data manager, or nothing. */
interface GraphSource {
    getSnapshot(): GraphSnapshot;
    undirected(snapshot: GraphSnapshot): DerivedGraph;
}

/** What a one-pass run reads of the element's coordinates, in the rows of the graph it arranges. */
export type RowPositions = Pick<ElementPositions, "count" | "isPlaced" | "read" | "isPinned" | "view">;

/**
 * The element's coordinates read in a working graph's rows: row `i` is the original row
 * `origin[i]`. Read-only; a one-pass layout publishes through the node's own row.
 * @param positions - The element's array.
 * @param origin - View row -> element row.
 * @returns The coordinates by view row.
 */
function positionsInRows(positions: ElementPositions, origin: Uint32Array): RowPositions {
    return {
        get count(): number {
            return origin.length;
        },
        isPlaced: (row) => row < origin.length && positions.isPlaced(origin[row]),
        isPinned: (row) => row < origin.length && positions.isPinned(origin[row]),
        read: (row, out) => {
            positions.read(origin[row], out);
        },
        view: (nodeCount) => {
            const out = new Float32Array(POSITION_COMPONENTS * nodeCount).fill(Number.NaN);
            const at = { x: 0, y: 0, z: 0 };
            for (let row = 0; row < nodeCount && row < origin.length; row++) {
                if (positions.isPlaced(origin[row])) {
                    positions.read(origin[row], at);
                    out.set([at.x, at.y, at.z], POSITION_COMPONENTS * row);
                }
            }

            return out;
        },
    };
}

/** The graph one run of a static engine arranges, and how a node finds its row in it. */
interface LoadedGraph {
    /** The undirected graph the layout reads: the working graph's, hidden nodes absent. */
    readonly snapshot: WorkingSnapshot;
    /**
     * The graph `snapshot` was derived from: the element's snapshot, or the working graph's compact
     * one while the engine lays out a view. Null for an engine driven without an element.
     */
    readonly source: WorkingSnapshot | null;
    /**
     * The element's snapshot the run arranges, itself or through its working graph: what makes the
     * next freeze an add to it. Null for an engine driven without an element.
     */
    readonly element: GraphSnapshot | null;
    /** Row of `snapshot` -> the element's row, while a working graph is arranged; else null. */
    readonly origin: Uint32Array | null;
    /** The element's array, in `snapshot`'s rows, or null for an engine driven without one. */
    readonly positions: RowPositions | null;
    /** A node's row in `snapshot`, or `INVALID_INDEX`. */
    rowOf(n: Node): number;
}

/** The freeze a static engine is told about: the snapshot it replaced, the new one, and the renumbering. */
interface SnapshotReplacement {
    readonly previous: GraphSnapshot | null;
    readonly next: GraphSnapshot;
    // The edge remap is optional: a caller that leaves it out takes the walk over every edge.
    readonly report: { readonly nodeRemap: Uint32Array | null; readonly edgeRemap?: Uint32Array | null };
}

/**
 * Drop the marked items from a list in one pass, keeping the order of the rest, and forget the marks.
 * @param list - the list, changed in place
 * @param gone - the items to drop, emptied
 * @returns the list
 */
function compact<T>(list: T[], gone: Set<T>): T[] {
    if (gone.size === 0) {
        return list;
    }

    let kept = 0;
    for (const item of list) {
        if (!gone.has(item)) {
            list[kept++] = item;
        }
    }

    list.length = kept;
    gone.clear();
    return list;
}

/**
 * Sweep a list once half of it is marked removed. See {@link StaticLayoutEngine.removeNode}.
 * @param list - the list
 * @param gone - what is marked removed from it
 */
function sweepAtHalf<T>(list: T[], gone: Set<T>): void {
    if (2 * gone.size >= list.length) {
        compact(list, gone);
    }
}

/**
 * Whether two lists hold the same items in the same order.
 * @param a - one list
 * @param b - the other
 * @returns true when they match item for item
 */
function sameItems<T>(a: readonly T[], b: readonly T[]): boolean {
    return a.length === b.length && a.every((item, i) => item === b[i]);
}

/**
 * Rows of a previous snapshot, carried into the next one's row order.
 * @param rows - the rows, in `change.previous`
 * @param change - the freeze
 * @returns the same nodes' rows in `change.next`
 */
function carryRows(rows: NodeMask, change: SnapshotReplacement): NodeMask {
    const { previous, next, report } = change;
    const out = makeMask(next.nodeCount);
    const remap = report.nodeRemap;
    for (let i = 0; i < (previous?.nodeCount ?? 0); i++) {
        const row = remap === null ? i : remap[i];
        if (maskTest(rows, i) && row !== INVALID_INDEX) {
            maskSet(out, row, true);
        }
    }

    return out;
}

/**
 * How many edges of a graph join each pair of nodes, with its ends renumbered into the next freeze.
 * @param graph - the graph before the freeze
 * @param remap - its node rows to the next freeze's, or null when they kept their rows
 * @param pair - the key of a pair of renumbered ends
 * @returns the edge count per pair key
 */
function pairCounts(
    graph: GraphSnapshot,
    remap: SnapshotReplacement["report"]["nodeRemap"],
    pair: (a: number, b: number) => number,
): Map<number, number> {
    const counts = new Map<number, number>();
    const had = graph.edgeList();
    for (let e = 0; e < graph.edgeCount; e++) {
        const a = remap === null ? had.src[e] : remap[had.src[e]];
        const b = remap === null ? had.dst[e] : remap[had.dst[e]];
        const key = pair(a, b);
        counts.set(key, (counts.get(key) ?? 0) + 1);
    }

    return counts;
}

/**
 * {@link existingRows} when nothing was renumbered: every row kept its index and the new ones were
 * appended, so the old edges are the first rows with their ends unchanged. Only an appended edge can
 * join two old nodes, and only those are looked at -- not every edge of a million-edge graph.
 * @param previous - The graph before the freeze.
 * @param next - The graph after it.
 * @returns One set bit per existing row, or null when an appended edge joins two of them.
 */
function appendedOnly(previous: GraphSnapshot, next: GraphSnapshot): NodeMask | null {
    for (let e = previous.edgeCount; e < next.edgeCount; e++) {
        if (next.edgeSource(e) < previous.nodeCount && next.edgeTarget(e) < previous.nodeCount) {
            return null;
        }
    }

    const old = makeMask(next.nodeCount);
    for (let i = 0; i < previous.nodeCount; i++) {
        maskSet(old, i, true);
    }

    return old;
}

/**
 * The rows a publish changed, let go of past a sixteenth of the rows, where a frame reads every row
 * anyway.
 */
class ChangedRows {
    /** The rows, or null once there were too many. */
    rows: number[] | null = [];

    /** The most rows listed. */
    private readonly most: number;

    /**
     * An empty list.
     * @param live - The rows the lane holds.
     */
    constructor(live: number) {
        this.most = Math.max(4096, live >>> 4);
    }

    /**
     * List a row.
     * @param row - The row.
     */
    note(row: number): void {
        if (this.rows !== null) {
            this.rows.push(row);
            this.rows = this.rows.length > this.most ? null : this.rows;
        }
    }
}

/**
 * Whether the edges between the old nodes are the old edges, read through a freeze's edge remap: every
 * old edge kept, joining the same two nodes, and every other edge touching a new node. An undo that
 * puts a node back between others renumbers every row after it, and pairing a million edges up in a
 * Map took 0.6 s of that undo (issue #9164).
 * @param previous - the snapshot before
 * @param next - the snapshot after
 * @param nodeRemap - old node row to new, or null for the same rows
 * @param edgeRemap - old edge row to new, or null for the same rows; undefined when not reported
 * @param old - the new rows of the old nodes
 * @returns whether they are, or null when the remap does not name every old edge
 */
function sameEdgesThroughRemap(
    previous: GraphSnapshot,
    next: GraphSnapshot,
    nodeRemap: Readonly<Uint32Array> | null,
    edgeRemap: Readonly<Uint32Array> | null | undefined,
    old: NodeMask,
): boolean | null {
    if (
        edgeRemap === undefined ||
        (edgeRemap === null ? previous.edgeCount : edgeRemap.length) !== previous.edgeCount
    ) {
        return null;
    }

    const before = previous.edgeList();
    const after = next.edgeList();
    const node = (row: number): number => (nodeRemap === null ? row : nodeRemap[row]);
    const kept = new Uint8Array(next.edgeCount);
    for (let e = 0; e < previous.edgeCount; e++) {
        const moved = edgeRemap === null ? e : edgeRemap[e];
        if (moved === INVALID_INDEX || moved >= next.edgeCount) {
            return false;
        }

        const a = node(before.src[e]);
        const b = node(before.dst[e]);
        const c = after.src[moved];
        const d = after.dst[moved];
        if (!((a === c && b === d) || (a === d && b === c))) {
            return null;
        }

        kept[moved] = 1;
    }

    for (let e = 0; e < next.edgeCount; e++) {
        if (kept[e] === 0 && maskTest(old, after.src[e]) && maskTest(old, after.dst[e])) {
            return false;
        }
    }

    return true;
}

/**
 * The new rows of the old nodes, as a mask over the new rows.
 * @param before - the old node count
 * @param after - the new node count
 * @param remap - old node row to new, or null for the same rows
 * @returns the mask, or null when an old node was dropped
 */
function oldRowsMask(before: number, after: number, remap: Readonly<Uint32Array> | null): NodeMask | null {
    const old = makeMask(after);
    for (let i = 0; i < before; i++) {
        const row = remap === null ? i : remap[i];
        if (row === INVALID_INDEX) {
            return null;
        }

        maskSet(old, row, true);
    }

    return old;
}

/**
 * The rows of `next` that were already nodes of `previous`, when the freeze only ADDED to the graph:
 * no node left, and the edges between two nodes that were already there are exactly the ones that
 * were there before.
 *
 * That is what an interactive add looks like -- a new node, perhaps with edges to existing ones --
 * and it is the one change after which a static layout keeps every existing node where it was
 * (graph-format design 14.4). Anything else re-arranges the whole graph: edges arriving between
 * nodes that were already drawn change what a spectral, planar or Kamada-Kawai picture should be,
 * and holding the old picture would keep it wrong.
 * @param change - the freeze
 * @returns one set bit per existing row, or null when the freeze was not an add
 */
function existingRows(change: SnapshotReplacement): NodeMask | null {
    const { previous, next, report } = change;
    if (previous === null || next.nodeCount <= previous.nodeCount) {
        return null;
    }

    const remap = report.nodeRemap;
    if (remap === null && report.edgeRemap === null && next.edgeCount >= previous.edgeCount) {
        return appendedOnly(previous, next);
    }

    const old = oldRowsMask(previous.nodeCount, next.nodeCount, remap);
    if (old === null) {
        return null;
    }

    // The edges between existing nodes must be the SAME edges, not merely as many: a freeze that
    // swaps one for another rewires the picture as surely as one that adds an edge. Followed through
    // the freeze's own edge remap when it names every old edge, in typed passes; otherwise compared
    // as unordered pairs with their multiplicity, because a static layout reads neither direction
    // nor edge identity.
    const followed = sameEdgesThroughRemap(previous, next, remap, report.edgeRemap, old);
    if (followed !== null) {
        return followed ? old : null;
    }

    const n = next.nodeCount;
    const pair = (a: number, b: number): number => Math.min(a, b) * n + Math.max(a, b);
    const before = pairCounts(previous, remap, pair);

    const { src, dst } = next.edgeList();
    let between = 0;
    for (let e = 0; e < next.edgeCount; e++) {
        if (!maskTest(old, src[e]) || !maskTest(old, dst[e])) {
            continue;
        }

        const key = pair(src[e], dst[e]);
        const left = before.get(key) ?? 0;
        if (left === 0) {
            return null;
        }

        before.set(key, left - 1);
        between++;
    }

    return between === previous.edgeCount ? old : null;
}

/**
 * Move the new rows of a re-run into the frame the held rows are drawn in.
 *
 * A re-run after an add arranges the whole enlarged graph, and its existing rows land somewhere
 * other than where they are held: a circle of ten is rotated against the circle of nine it
 * replaces, and Kamada-Kawai re-centers and rescales its answer. Taking a newcomer's coordinate
 * from that other frame as it stands can put it on top of a held node. So the re-run is moved onto
 * the held picture -- shifted centroid onto centroid, turned about z (mirrored first when that
 * fits better) by the least-squares rotation, and scaled by the ratio of the two spreads -- and
 * that move is applied to every row that is not held. With a single existing row it is a shift.
 *
 * ponytail: the rotation is fitted in the xy plane only, so a 3D arrangement that turned about
 * another axis keeps that turn; a full 3D fit (Kabsch) is the upgrade if a 3D picture shows it.
 * @param column - the re-run, scene units, stride 3; the rows not in `keep` are rewritten
 * @param positions - the element's array, holding the drawn coordinates of the rows in `keep`
 * @param keep - the held rows
 */
function alignToHeld(column: F32, positions: RowPositions, keep: NodeMask): void {
    const rows = column.length / 3;
    const held: Coords[] = [];
    const drawn = { x: 0, y: 0, z: 0 };
    const pairs: number[] = [];
    for (let row = 0; row < rows; row++) {
        if (maskTest(keep, row) && positions.isPlaced(row) && Number.isFinite(column[3 * row])) {
            positions.read(row, drawn);
            held.push({ ...drawn });
            pairs.push(row);
        }
    }

    if (pairs.length === 0) {
        return;
    }

    const from = { x: 0, y: 0, z: 0 };
    const to = { x: 0, y: 0, z: 0 };
    pairs.forEach((row, i) => {
        from.x += column[3 * row] / pairs.length;
        from.y += column[3 * row + 1] / pairs.length;
        from.z += column[3 * row + 2] / pairs.length;
        to.x += held[i].x / pairs.length;
        to.y += held[i].y / pairs.length;
        to.z += held[i].z / pairs.length;
    });

    // The turn is the least-squares rotation in the plane, the angle of sum(conj(r) h), tried also
    // on the mirrored re-run, sum(r h), because a re-run can come back mirrored (a spectral
    // eigenvector's sign is arbitrary) and a mirror is no rotation at all: fitted without it, the
    // factor sums to about zero. The scale is the ratio of the two spreads, never the fitted
    // factor's length, which shrinks toward zero whenever the re-run matches the held picture
    // poorly and would pile every newcomer onto the held nodes' centroid.
    let re = 0;
    let im = 0;
    let mirrorRe = 0;
    let mirrorIm = 0;
    let spreadFrom = 0;
    let spreadTo = 0;
    pairs.forEach((row, i) => {
        const rx = column[3 * row] - from.x;
        const ry = column[3 * row + 1] - from.y;
        const rz = column[3 * row + 2] - from.z;
        const hx = held[i].x - to.x;
        const hy = held[i].y - to.y;
        const hz = held[i].z - to.z;
        re += rx * hx + ry * hy;
        im += rx * hy - ry * hx;
        mirrorRe += rx * hx - ry * hy;
        mirrorIm += rx * hy + ry * hx;
        spreadFrom += rx * rx + ry * ry + rz * rz;
        spreadTo += hx * hx + hy * hy + hz * hz;
    });

    // Held rows on one line fit a turn and its mirror across that line equally well, and rounding
    // alone would pick either; the mirror has to win by more than rounding, or the newcomers of a
    // re-run that already matches (the fixed layout's) would be reflected across the line.
    const tie = 1e-6 * Math.sqrt(spreadFrom * spreadTo);
    const mirror = detHypot(mirrorRe, mirrorIm) > detHypot(re, im) + tie;
    const turnRe = mirror ? mirrorRe : re;
    const turnIm = mirror ? mirrorIm : im;
    const length = detHypot(turnRe, turnIm);
    const cos = length === 0 ? 1 : turnRe / length;
    const sin = length === 0 ? 0 : turnIm / length;
    const scale = spreadFrom === 0 || spreadTo === 0 ? 1 : Math.sqrt(spreadTo / spreadFrom);
    for (let row = 0; row < rows; row++) {
        if (maskTest(keep, row) || !Number.isFinite(column[3 * row])) {
            continue;
        }

        const dx = column[3 * row] - from.x;
        const dy = (mirror ? -1 : 1) * (column[3 * row + 1] - from.y);
        column[3 * row] = to.x + scale * (cos * dx - sin * dy);
        column[3 * row + 1] = to.y + scale * (sin * dx + cos * dy);
        column[3 * row + 2] = to.z + scale * (column[3 * row + 2] - from.z);
    }
}

/**
 * The element's own reach into a static engine's run: what the snapshot layout adapter
 * (`SnapshotLayoutEngine`) needs to hand a layout its fixed rows and to hold a run open while an
 * asynchronous arrangement is still being computed. No entry point exports it.
 */
export const simpleLayoutInternals = {
    /** Engines whose run is waiting for an asynchronous answer; see `StaticLayoutEngine.refresh`. */
    waiting: new WeakSet<StaticLayoutEngine>(),
} as {
    readonly waiting: WeakSet<StaticLayoutEngine>;
    /** The rows the run in progress keeps where they are (an add), or null. */
    kept(engine: StaticLayoutEngine): NodeMask | null;
    /** The element's array for the run in progress, or null for an engine driven without one. */
    positions(engine: StaticLayoutEngine): RowPositions | null;
    /** How many nodes and edges the engine's lists hold, removed ones not yet swept included, without sweeping them. */
    held(engine: StaticLayoutEngine): { readonly nodes: number; readonly edges: number };
    /** The doubles the engine's publish scratch holds, and whether it still holds the answer as computed. */
    publishHeld(engine: StaticLayoutEngine): { readonly scratch: number; readonly result: boolean };
    /**
     * Hand the engine the element's graph, so that while `byRow` answers true it lays out and
     * publishes every row of the element's snapshot, a row it was handed no `Node` for included.
     */
    attachRows(
        engine: StaticLayoutEngine,
        source: GraphSource,
        byRow: () => boolean,
        graph?: () => GraphContext | null,
    ): void;
    /** The element's graph: a built `Node`'s, else, while it lays out by row, the one attached with the rows. */
    hostGraph(engine: StaticLayoutEngine): GraphContext | undefined;
    /** Whether the engine has nothing to arrange: no node handed to it, and no row it lays out by row. */
    empty(engine: StaticLayoutEngine): boolean;
    /** Whether the engine lays out by row (renderPath "batched", a row stored), so a freeze, not a `Node` or `Edge` handed to it, says the graph changed. */
    byRow(engine: StaticLayoutEngine): boolean;
    /** Hold an `Edge` built late for an edge the engine already laid out by row, without marking the layout stale. */
    adoptEdge(engine: StaticLayoutEngine, e: Edge): void;
    /** Tell a static engine whether the consumer has paused the layout: while it has, a re-run that would move existing rows waits. Any other engine is left alone. */
    whilePaused(engine: LayoutEngine | null, paused: () => boolean): void;
    /** Mark the re-run a pause held back as due; true when there was one. */
    resume(engine: StaticLayoutEngine): boolean;
};

/**
 * Base class for static layout engines: an arrangement computed in one pass whenever the graph
 * changes, rather than stepped frame by frame.
 *
 * TWO WAYS TO WRITE ONE. The element's own engines read the protected `graph` -- the
 * element's undirected graph snapshot, whose row `i` is the node whose `index` is `i` -- and assign
 * an index-based `@graphty/layout` result to the protected `result` in `doLayout`. An
 * engine written before that existed fills the id-keyed {@link StaticLayoutEngine.positions} record
 * instead, and still works. Either way the base class scales the answer into the element's shared
 * position array, never over a pinned row.
 *
 * AFTER AN ADD, EXISTING NODES STAY PUT. When the graph only grew -- a node added, with or without
 * edges to the ones already drawn -- and no file is still loading, a re-run of an engine that
 * reads `graph` places only the new nodes and leaves every existing one where it was. The
 * existing coordinates are also offered to the layout as its start (`startPositions`), which is
 * what lets Kamada-Kawai and ARF place a newcomer among its neighbors rather than from scratch.
 * The new nodes' coordinates are then carried into the frame the existing nodes are drawn in, by
 * the turn (or mirror), scale and shift that best map the re-run's existing nodes onto their held
 * places.
 */
export abstract class StaticLayoutEngine extends LayoutEngine {
    static {
        simpleLayoutInternals.kept = (engine) => engine.#keptRows(engine.#loaded ?? engine.#load());
        simpleLayoutInternals.positions = (engine) => (engine.#loaded ?? engine.#load()).positions;
        simpleLayoutInternals.held = (engine) => ({ nodes: engine.#nodes.length, edges: engine.#edges.length });
        simpleLayoutInternals.publishHeld = (engine) => {
            const { rows, coords } = engine.publishScratch(0);
            return { scratch: rows.length + coords.length, result: engine.result !== null };
        };
        simpleLayoutInternals.attachRows = (engine, source, byRow, graph) => {
            engine.#rows = { source, byRow, graph };
        };
        // Only while laying out by row (renderPath "batched", a row stored): an empty graph, or any
        // graph on renderPath "objects", answers as on master, so place() is skipped as before.
        simpleLayoutInternals.hostGraph = (engine) =>
            engine._nodes[0]?.parentGraph ??
            (engine.#rowSource() === null ? undefined : (engine.#rows?.graph?.() ?? undefined));
        simpleLayoutInternals.empty = (engine) => engine._nodes.length === 0 && engine.#rowSource() === null;
        simpleLayoutInternals.byRow = (engine) => engine.#rowSource() !== null;
        simpleLayoutInternals.adoptEdge = (engine, e) => {
            // An edge the working graph hides is drawn but never held, as `layoutEngineInternals.addEdge` keeps it.
            if (!layoutEngineInternals.takesEdge(engine, e)) {
                return;
            }

            if (engine.#goneEdges.has(e)) {
                compact(engine.#edges, engine.#goneEdges);
            }

            engine.#edges.push(e);
        };
        simpleLayoutInternals.whilePaused = (engine, paused) => {
            if (engine instanceof StaticLayoutEngine) {
                engine.#paused = paused;
            }
        };
        simpleLayoutInternals.resume = (engine) => {
            if (!engine.#deferred) {
                return false;
            }

            engine.#deferred = false;
            engine.#keep = null;
            engine.stale = true;
            return true;
        };
    }

    /** The name a consumer passes to `setLayout` to choose this layout. Every engine class declares one. */
    static type: string;
    readonly #nodes: Node[] = [];
    readonly #edges: Edge[] = [];
    /** Nodes removed since the list was last read; see {@link StaticLayoutEngine.removeNode}. */
    readonly #goneNodes = new Set<Node>();
    /** Edges removed since the list was last read. */
    readonly #goneEdges = new Set<Edge>();
    /**
     * Whether the graph changed since the layout was last computed, so the next read of a position
     * computes it again. Set it to true to force a recompute.
     */
    stale = true;
    /** What an engine that does not read the protected `graph` computed, keyed by node id, in layout units. */
    positions: Record<string | number, number[]> = {};
    /** What an engine that reads the protected `graph` computed: row `i` is row `i` of that graph. */
    protected result: LayoutResult | null = null;
    /**
     * How many scene units one layout unit spans: the engine multiplies what `doLayout` computes by
     * this. Set from the `scalingFactor` option; 100 unless given.
     */
    scalingFactor = 100;

    /** The graph of the run in progress or the last one, once `graph` has been read. */
    #loaded: LoadedGraph | null = null;
    /** The last result in scene units, stride 3, in the row order of `#loaded`. */
    #column: F32 = new Float32Array(0);
    /** The element snapshot the last run arranged, which is what makes the next freeze an add to it. */
    #laidOut: GraphSnapshot | null = null;
    /** The rows the next run leaves where they are, set by an add. */
    #keep: NodeMask | null = null;
    /** The element snapshot a run still waiting for its answer arranges; `#keep` is in its rows. */
    #waitingFor: GraphSnapshot | null = null;
    /**
     * The element's graph, attached by the element: under renderPath "batched" (`byRow`) the
     * engine arranges and publishes every row of it, so a row drawn with no `Node` is laid out too.
     */
    #rows: {
        readonly source: GraphSource;
        readonly byRow: () => boolean;
        readonly graph?: () => GraphContext | null;
    } | null = null;
    /** For an engine driven without an element: the graph last built, and from what. */
    #built: { readonly nodes: Node[]; readonly edges: Edge[]; readonly loaded: LoadedGraph } | null = null;
    /** Whether the consumer has paused the layout; see `simpleLayoutInternals.whilePaused`. */
    #paused: (() => boolean) | null = null;
    /** Whether a re-run was held back while paused, to be applied on resume. */
    #deferred = false;

    /**
     * Create a simple layout engine
     * @param opts - Configuration options including scalingFactor
     */
    constructor(opts: SimpleLayoutOpts = {}) {
        super();
        const config = SimpleLayoutConfig.parse(opts);
        this.scalingFactor = config.scalingFactor;
    }

    /**
     * Get dimension-specific options for simple layouts
     * @param dimension - The desired dimension (2 or 3)
     * @returns Options object with dim parameter or null if unsupported
     */
    static getOptionsForDimension(dimension: 2 | 3): object | null {
        // Check if this layout supports the requested dimension
        if (dimension > this.maxDimensions) {
            return null;
        }

        // Most simple layouts use 'dim' parameter
        return { dim: dimension };
    }

    // basic functionality

    /**
     * Initialize the layout engine
     *
     * Simple layouts compute positions synchronously and don't require initialization.
     */
    async init(): Promise<void> {
        // No-op for simple layouts
    }

    /**
     * Add a node to the layout and mark positions as stale
     * @param n - The node to add
     */
    addNode(n: Node): void {
        // A node removed and added back before the list was read goes to the end, as it always has.
        if (this.#goneNodes.has(n)) {
            compact(this.#nodes, this.#goneNodes);
        }

        this.#nodes.push(n);
        // Laying out by row (renderPath "batched"), the row arrived with its freeze, which already
        // marked the layout stale; a `Node` built for it later is no change to the graph, and a
        // re-run would move every row it already placed.
        if (this.#rowSource() === null) {
            this.stale = true;
        }
    }

    /**
     * Add an edge to the layout and mark positions as stale
     * @param e - The edge to add
     */
    addEdge(e: Edge): void {
        if (this.#goneEdges.has(e)) {
            compact(this.#edges, this.#goneEdges);
        }

        this.#edges.push(e);
        this.stale = true;
    }

    /**
     * The graph this run arranges: the element's undirected snapshot, or, for an engine driven
     * without an element, a graph built from the nodes and edges it was handed, in that order.
     *
     * Read it in `doLayout`. Reading it may freeze the element's graph, which is how a node added
     * since the last run gets a row.
     * @returns the undirected graph
     */
    protected get graph(): WorkingSnapshot {
        this.#loaded ??= this.#load();
        return this.#loaded.snapshot;
    }

    /**
     * The graph {@link StaticLayoutEngine.graph} was derived from, as the element stores it: directed
     * or not, with every edge it holds and the same node rows. For an undirected graph, or an engine
     * driven without an element, it is `graph` itself.
     *
     * Read it for what making a graph undirected loses: a reciprocal pair (a->b and b->a) is one
     * edge of `graph`, carrying only one of the two weights.
     * @returns the stored graph
     */
    protected get sourceGraph(): WorkingSnapshot {
        this.#loaded ??= this.#load();
        return this.#loaded.source ?? this.#loaded.snapshot;
    }

    /**
     * The coordinates to start this run from, in layout units, `dim` values per row of
     * the protected `graph`: the element's current coordinates when the run follows an
     * add, otherwise null. An unplaced row is NaN.
     * @param dim - components per row
     * @returns the start rows, or null
     */
    protected startPositions(dim: 2 | 3): F32 | null {
        const loaded = this.#loaded ?? this.#load();
        const { positions } = loaded;
        if (this.#keep === null || positions === null) {
            return null;
        }

        const { nodeCount } = loaded.source ?? loaded.snapshot;
        return fromPositionColumn(positions.view(nodeCount), dim, this.scalingFactor, null);
    }

    /**
     * The row of a node named in an option, in the protected `graph`.
     *
     * An integer id may be written either way, and a key of an options record is always a string,
     * so `{ 1: [...] }` names the node whose id is the number 1 and `1` names node `"1"`.
     * @param id - the node id, or a record key naming one
     * @returns the row, or `INVALID_INDEX` when the graph has no such node
     */
    protected rowOfId(id: string | number): number {
        return rowOfEitherSpelling(this.graph.ids, id);
    }

    /**
     * {@link StaticLayoutEngine.rowOfId} for an option that must name a node.
     * @param id - the node id
     * @param what - what the option names, for the message
     * @returns the row
     * @throws A `GraphtyError` with `E_UNKNOWN_ELEMENT` when the graph has no such node; `details`
     * carry `kind: "node"`, the `id`, the `option` and the `layout`
     */
    protected requireRow(id: string | number, what: string): number {
        const row = this.rowOfId(id);
        if (row === INVALID_INDEX) {
            throw new GraphtyError({
                code: "E_UNKNOWN_ELEMENT",
                message: `${what} node ${String(id)} is not in the graph`,
                source: "layout",
                details: { kind: "node", id, option: what, layout: (this.constructor as typeof LayoutEngine).type },
            });
        }

        return row;
    }

    /**
     * Rows of an option that gives coordinates by node id, `dim` values per row of
     * the protected `graph`; a node the record does not give is NaN.
     * @param record - the coordinates by node id, in layout units, or null
     * @param dim - components per row
     * @returns the rows, or null for no record
     */
    protected rowsOfRecord(record: Record<string | number, number[]> | null, dim: 2 | 3): F32 | null {
        if (record === null) {
            return null;
        }

        const out = new Float32Array(dim * this.graph.nodeCount).fill(Number.NaN);
        for (const [id, coords] of Object.entries(record)) {
            const row = this.rowOfId(id);
            if (row !== INVALID_INDEX) {
                for (let k = 0; k < dim; k++) {
                    out[dim * row + k] = coords[k] ?? 0;
                }
            }
        }

        return out;
    }

    /**
     * Hear that the element's graph was frozen again.
     *
     * The layout is re-run at the next read. When the freeze only added to the graph this engine
     * last arranged, and the data is not still loading, the re-run keeps every existing node where
     * it is (see the class comment). A load is excluded because its chunks are one graph arriving,
     * not a reader adding to a finished one: a circle whose first chunk was held would be drawn as
     * two overlapping circles.
     *
     * Called by the element's layout manager on every freeze; an engine never calls it itself.
     * @param change - the freeze
     * @param loading - whether a load is still streaming records in
     */
    reload(change: SnapshotReplacement, loading: boolean): void {
        this.stale = true;
        const grown = loading ? null : existingRows(change);
        if (grown !== null && this.#laidOut !== null && this.#laidOut === change.previous) {
            this.#keep = grown;
        } else if (grown !== null && this.#keep !== null && this.#waitingFor === change.previous) {
            // Another add while the answer for the last one is still being computed: the rows that
            // run keeps are kept still, and the nodes it would have placed are placed with this one's.
            this.#keep = carryRows(this.#keep, change);
        } else {
            this.#keep = loading ? null : this.#keptWhilePaused(change, grown);
        }

        if (this.rearrangesAfter(change.next, change.previous)) {
            this.#keep = null;
        }
    }

    /**
     * Whether this freeze re-runs the whole arrangement even when it only added, because what the
     * engine drew the existing nodes from has changed with it. None of the shipped engines but the
     * fixed layout says so, whose spread is read from the edges (#9257).
     * @param _next - the graph as frozen now
     * @param _previous - the graph as frozen before, or null on the first freeze
     * @returns true to keep no node where it is
     */
    protected rearrangesAfter(_next: GraphSnapshot, _previous: GraphSnapshot | null): boolean {
        return false;
    }

    /**
     * PAUSED, A CHANGE THAT WOULD MOVE EXISTING NODES WAITS FOR THE RESUME. A removal (or any
     * change that is not only an add) re-runs the whole arrangement; while the consumer has paused
     * the layout every node that was already there keeps its row instead, and a node the change
     * brought is placed among them, as after an add. The re-run is applied on resume.
     * @param change - the freeze
     * @param grown - the existing rows when the freeze only added, else null
     * @returns the rows the next run keeps, or null when it re-runs everything
     */
    #keptWhilePaused(change: SnapshotReplacement, grown: NodeMask | null): NodeMask | null {
        const { previous } = change;
        if (this.#paused?.() !== true || previous === null || this.#laidOut === null) {
            return null;
        }

        // A run not yet read keeps what the last freeze kept; otherwise every row of the arrangement.
        const base = this.#laidOut === previous ? makeMask(previous.nodeCount, true) : this.#keep;
        if (base === null) {
            return null;
        }

        this.#deferred ||= grown === null;
        return carryRows(base, change);
    }

    /**
     * Get the position of a node, computing layout if stale
     *
     * The coordinates come from the shared position array, rounded to the f32 it stores. A node
     * with no row there falls back to what the engine computed, which is every node in an engine
     * driven by hand.
     * @param n - The node to get position for
     * @returns The node's position coordinates
     */
    getNodePosition(n: Node): Position {
        this.refresh();
        return this.publishedOr(n);
    }

    /**
     * Record where the reader has just put a node.
     *
     * A static layout has no per-node state a placement could live in, so the placement is
     * written into the SHARED array, with `"placement"` intent so that it lands even on a pinned
     * row, and into what the engine computed, so that the next publish of the same answer does
     * not put the node back.
     * @param n - the node that moved
     * @param p - where it moved to
     */
    protected setNodePosition(n: Node, p: Position): void {
        const z = p.z ?? 0;
        this.writeNodePosition(n, p.x, p.y, z, "placement");
        this.positions[n.id] = [p.x / this.scalingFactor, p.y / this.scalingFactor, z / this.scalingFactor];

        const row = this.#loaded?.rowOf(n) ?? INVALID_INDEX;
        if (row !== INVALID_INDEX && 3 * row + 2 < this.#column.length) {
            this.#column[3 * row] = p.x;
            this.#column[3 * row + 1] = p.y;
            this.#column[3 * row + 2] = z;
        }
    }

    /**
     * Get the position of an edge based on its endpoints
     * @param e - The edge to get position for
     * @returns The edge's source and destination positions
     */
    getEdgePosition(e: Edge): EdgePosition {
        this.refresh();

        // Through the same rows the endpoints themselves render at, so an edge cannot be drawn to
        // where a node used to be by reading a second copy of the layout.
        return {
            src: this.endPublished(e, "source"),
            dst: this.endPublished(e, "target"),
        };
    }

    /**
     * One end of an edge as {@link LayoutEngine.publishedOr} reads it, but by its row for an end drawn
     * with no `Node` (`Edge.rowEnd`, also for one its style hides), whose row the element's array
     * holds.
     * @param e - The edge.
     * @param end - Which end.
     * @returns The coordinates; the origin for a row nothing has placed.
     */
    private endPublished(e: Edge, end: "source" | "target"): Coords {
        const out = { x: 0, y: 0, z: 0 };
        const row = e.rowEnd(end);
        if (row === undefined) {
            return this.publishedOr(end === "source" ? e.srcNode : e.dstNode);
        }

        this.readRowPosition(row.index, out);
        return out;
    }

    /**
     * Copy the computed layout into the shared position array, recomputing it first if it is stale.
     */
    override publishPositions(): void {
        if (this.stale) {
            // refresh() publishes what it computes, so publishing again here would write every row
            // a second time for nothing.
            this.refresh();
            return;
        }

        this.publishComputed();
    }

    // for animated layouts

    /**
     * Step the layout animation
     *
     * Simple layouts are static and don't animate, so stepping has no effect.
     */
    step(): void {
        // No-op for simple layouts
    }

    /**
     * Take a node out of the layout.
     *
     * WITHOUT THIS the engine holds the removed node -- and through it the node's Babylon mesh,
     * its data record and its endpoints -- for as long as the engine lives, and the frame loop
     * keeps walking it, so a node the reader deleted still draws at wherever it last was. The
     * layout is marked stale, so the next read recomputes it without the node.
     *
     * The node is only marked here, and the list is swept once, in order, at the next read of
     * `_nodes` or once half of it is marked, whichever comes first. Finding and splicing it out at
     * once cost the length of the list per removal, so tearing down a graph of n nodes one node at a
     * time cost n^2/2 moves: 8.6 s at 100,000 nodes. Waiting only for a read held every removed
     * node for as long as nothing read the list -- and the element's own engines read the graph
     * snapshot, not the list -- so each replacing import left the whole graph it replaced behind,
     * about 900 MB at 100,000 nodes (issue #6006). Sweeping at half costs each removal amortized
     * constant time, empties the list when the whole graph goes, and holds no more removed nodes
     * than live ones.
     * @param n - the node leaving the graph
     */
    override removeNode(n: Node): void {
        this.#goneNodes.add(n);
        sweepAtHalf(this.#nodes, this.#goneNodes);
        this.stale = true;
    }

    /**
     * The edge half of {@link StaticLayoutEngine.removeNode}, with the same reason.
     * @param e - the edge leaving the graph
     */
    override removeEdge(e: Edge): void {
        this.#goneEdges.add(e);
        sweepAtHalf(this.#edges, this.#goneEdges);
        this.stale = true;
    }

    /**
     * The nodes this layout holds, in the order they were added, without any removed since the
     * last read.
     * @returns the live list
     */
    protected get _nodes(): Node[] {
        return compact(this.#nodes, this.#goneNodes);
    }

    /**
     * The edges this layout holds, in the order they were added. See {@link StaticLayoutEngine._nodes}.
     * @returns the live list
     */
    protected get _edges(): Edge[] {
        return compact(this.#edges, this.#goneEdges);
    }

    /**
     * Pin a node in place
     *
     * A static layout has nothing of its own to hold still -- it recomputes every position from
     * scratch -- so the pin is kept by the element's position array instead, and
     * `writeNodePosition` refuses to move a pinned row.
     */
    protected pin(): void {
        // See the doc comment: the element's position array holds the pin, not this engine.
    }

    /**
     * Unpin a node
     *
     * The element's position array holds the pin; see {@link StaticLayoutEngine.pin}.
     */
    protected unpin(): void {
        // See the doc comment: the element's position array holds the pin, not this engine.
    }

    /**
     * Keep the arrangement in the array instead of recomputing one: a static layout that was
     * marked stale by the graph change an undo made would otherwise lay the graph out afresh at
     * the next read and write over what was restored.
     */
    override loadArrangement(): void {
        this.keepArrangement();
        super.loadArrangement();
        this.#adoptRows();
        this.holdArray();
    }

    /**
     * The array's `changes` when this engine last held every row as the array has it: after it published its whole
     * answer, or took the array's. A row the array logs no change of since holds what the engine holds, so a write
     * of a few rows is taken by those rows alone (see `LayoutManager.loadArrangement`). -1 before either.
     * @returns The count.
     * @internal
     */
    get heldAt(): number {
        return this.#heldAt;
    }

    #heldAt = -1;

    /**
     * Note that this engine now holds every row as the array has it, after the element handed it the rows changed
     * since {@link StaticLayoutEngine.heldAt}.
     * @internal
     */
    holdArray(): void {
        this.#heldAt = layoutEngineInternals.positions(this).changes;
    }

    /**
     * Take what the element wrote into its array for rows stored with no `Node` (renderPath "batched"), as
     * {@link StaticLayoutEngine.setNodePosition} takes a node's place: into the answer only, so a stale layout
     * still recomputes; see {@link StaticLayoutEngine.loadArrangement}.
     * @internal
     */
    takeRows(): void {
        this.#adoptRows();
    }

    /**
     * Keep the arrangement in the array, as {@link StaticLayoutEngine.loadArrangement} does, when this
     * engine already holds the array as it is.
     * @internal
     */
    keepArrangement(): void {
        this.stale = false;
        this.#deferred = false;
    }

    /**
     * Take the element's array into the answer row by row, as {@link StaticLayoutEngine.setNodePosition} does for a
     * node with a `Node`. Under renderPath "batched" a row has no `Node`, so without this the answer kept what it
     * computed before a `positions.set` or a restore, and its next publish (owed pre-steps paid on a later frame)
     * wrote that back over the rows.
     *
     * ponytail: one pass over every row per call, as the base pass over every `Node` is on renderPath "objects",
     * so n single-node sets each awaited on their own cost O(n^2) on both paths; pass the rows a set wrote if that
     * pattern shows up in a profile.
     */
    #adoptRows(): void {
        const lane = this.#elementLane();
        const loaded = this.#loaded;
        const source = loaded?.source;
        if (lane === undefined || !source) {
            return;
        }

        const column = this.#column;
        const at = { x: 0, y: 0, z: 0 };
        for (let row = 0; row < source.nodeCount; row++) {
            const element = loaded.origin === null ? row : loaded.origin[row];
            if (!lane.isPlaced(element)) {
                continue;
            }

            lane.read(element, at);
            if (3 * row + 2 < column.length) {
                column[3 * row] = at.x;
                column[3 * row + 1] = at.y;
                column[3 * row + 2] = at.z;
            }

            // An id-keyed answer is published from `positions`, in layout units.
            const id = source.ids.idOf(row);
            if (id in this.positions) {
                const s = this.scalingFactor;
                this.positions[id] = [at.x / s, at.y / s, at.z / s];
            }
        }
    }

    // properties
    /**
     * Get all nodes in the layout
     * @returns Iterable of nodes
     */
    get nodes(): Iterable<Node> {
        return this._nodes;
    }

    /**
     * Get all edges in the layout
     * @returns Iterable of edges
     */
    get edges(): Iterable<Edge> {
        return this._edges;
    }

    /**
     * The edges held, less those marked removed: counted with no sweep of the list, which a read of
     * {@link StaticLayoutEngine.edges} after a removal is (issue #9164).
     * @returns The count.
     * @internal
     */
    override get edgeCount(): number {
        return this.#edges.length - this.#goneEdges.size;
    }

    /**
     * A static layout is finished the moment it exists, so this is true -- except for an arrangement
     * that is computed asynchronously, which is unsettled until its answer has been published.
     * @returns whether the arrangement is final
     */
    get isSettled(): boolean {
        return true;
    }

    /** Compute the layout: assign the protected `result` from `graph`, or fill `positions`. */
    abstract doLayout(): void;

    /**
     * Place the rows an add brought, in the add's own pass. Under renderPath "batched" a stored
     * row has no `Node` whose frame update would read it, so the stale layout is run here; on the
     * object path nothing changes.
     * @param nodes - The nodes the add built.
     */
    override updatePositions(nodes: readonly Node[]): void {
        if (this.#rowSource() !== null) {
            this.refresh();
        }

        super.updatePositions(nodes);
    }

    /**
     * Recompute the layout when it is stale, and publish what it produced.
     *
     * A simple layout is computed once and then held, so this is the ONE place the shared array is
     * filled: every reader below goes through here first, which is why a node added after the last
     * read still gets a row before anything asks for its coordinates.
     */
    protected refresh(): void {
        if (!this.stale) {
            return;
        }

        this.#loaded = null;
        this.result = null;
        // An empty graph has nothing to arrange, and an option that names a node -- a bfs start, a
        // radial root -- could only fail on it: a layout chosen before the data arrives waits for it.
        if (this._nodes.length > 0 || this.#rowSource() !== null) {
            try {
                this.doLayout();
            } catch (error) {
                // A layout that refuses the graph (planar's E_NOT_PLANAR) places nothing: every node
                // stays where it was, and no later publish puts back the answer it gave an earlier
                // graph. The refused graph was not laid out, so an add to it is not an add either.
                this.stale = false;
                this.#column = new Float32Array(0);
                this.#keep = null;
                this.#laidOut = null;
                throw error;
            }
        }

        // doLayout() clears this itself in every engine that ships here, but an engine written
        // elsewhere may not, and leaving it set would recompute the whole layout on every read.
        this.stale = false;

        // An arrangement still being computed has nothing to publish yet. The rows an add keeps and
        // the graph it was laid out for are left for the run that publishes the answer, so that a
        // node added meanwhile is laid out with the rest instead of being held unplaced.
        if (this.result === null && simpleLayoutInternals.waiting.has(this)) {
            this.#column = new Float32Array(0);
            this.#waitingFor = (this.#loaded as LoadedGraph | null)?.element ?? null;
            return;
        }

        this.#waitingFor = null;

        const loaded = this.#loaded as LoadedGraph | null;
        this.#column =
            this.result === null || loaded === null
                ? new Float32Array(0)
                : toPositionColumn(this.result, this.scalingFactor, null);
        this.#laidOut = loaded?.element ?? null;

        this.#dropKept(loaded);
        this.publishComputed();
    }

    /**
     * Take the rows an add keeps out of the answer. A held row is dropped from the answer rather
     * than skipped at publish time, so that a later publish of the same answer cannot move it
     * either: NaN is never written.
     * @param loaded - the graph the answer arranges, or null
     */
    #dropKept(loaded: LoadedGraph | null): void {
        const keep = loaded === null ? null : this.#keptRows(loaded);
        this.#keep = null;
        if (keep === null) {
            return;
        }

        if (loaded?.positions) {
            alignToHeld(this.#column, loaded.positions, keep);
        }

        for (let row = 0; row < this.#column.length / 3; row++) {
            if (maskTest(keep, row)) {
                this.#column.fill(Number.NaN, 3 * row, 3 * row + 3);
            }
        }
    }

    /**
     * The rows an add keeps where they are, in the rows of the graph this run arranges: `#keep` is
     * in the element's rows, and a working graph is arranged in its own.
     * @param loaded - the graph this run arranges
     * @returns the kept rows, or null
     */
    #keptRows(loaded: LoadedGraph): NodeMask | null {
        const keep = this.#keep;
        const { origin } = loaded;
        if (keep === null || origin === null) {
            return keep;
        }

        const rows = makeMask(origin.length);
        for (let row = 0; row < origin.length; row++) {
            if (maskTest(keep, origin[row])) {
                maskSet(rows, row, true);
            }
        }

        return rows;
    }

    /**
     * Read the graph this run arranges. See the protected `graph`.
     * @returns the loaded graph
     */
    #load(): LoadedGraph {
        // Reached the way `positionsFor` reaches the coordinate array: an engine driven directly,
        // by a test or by a host that keeps no graph, has nodes whose parent answers none of this.
        // Every node, not only those the run takes: a run that takes none still reads the element's graph.
        const manager =
            compact(this.#nodes, this.#goneNodes)[0]?.parentGraph?.getDataManager?.() ?? this.#rowSource() ?? undefined;
        const source = manager as Partial<GraphSource> | undefined;
        if (typeof source?.getSnapshot === "function" && typeof source.undirected === "function") {
            const store = wholeGraph(source as GraphSource);
            // A WORKING GRAPH IS ARRANGED IN ITS OWN ROWS: one slot per shown node, and the answer
            // reaches the element through each node's row map. Only a view of the snapshot the
            // element holds now; one left behind by a freeze arranges the whole graph.
            const view = this.shownView;
            const { nodeOrigin, nodeRows } = view ?? {};
            if (view?.graph === store && nodeOrigin && nodeRows) {
                // The view's own graph made undirected: still only what is shown.
                const snapshot = asWorkingSnapshot(source.undirected(view.snapshot).snapshot);
                const lane = writableLane(manager);
                return {
                    snapshot,
                    source: view.snapshot,
                    element: store,
                    origin: nodeOrigin,
                    positions: lane === undefined ? null : positionsInRows(lane, nodeOrigin),
                    rowOf: (n) => (n.index < nodeRows.length ? nodeRows[n.index] : INVALID_INDEX),
                };
            }

            const { undirected } = source;
            // Nothing hidden: the working graph is the element's snapshot. Also an engine whose view
            // a freeze has left behind, until the layout manager hands it the next one.
            const whole = asWorkingSnapshot(store);
            // Made undirected on first read: a layout that reads no edges (fixed) never builds a
            // second graph over every edge, which at a million edges is about 180 ms of a load.
            // The undirected graph keeps the stored node rows, so a row is found in either.
            let snapshot: WorkingSnapshot | null = null;
            return {
                get snapshot(): WorkingSnapshot {
                    snapshot ??= asWorkingSnapshot(undirected.call(source, whole).snapshot);
                    return snapshot;
                },
                source: whole,
                element: store,
                origin: null,
                positions: writableLane(manager) ?? null,
                rowOf: (n) => (n.index < store.nodeCount ? n.index : INVALID_INDEX),
            };
        }

        // The same nodes and edges give back the same snapshot, so that an asynchronous answer can
        // tell it is still for the graph being arranged.
        const built = this.#built;
        if (built !== null && sameItems(built.nodes, this._nodes) && sameItems(built.edges, this._edges)) {
            return built.loaded;
        }

        const builder = new GraphBuilder({ directed: false, addMissingNodes: true });
        for (const n of this._nodes) {
            builder.addNode(n.id);
        }

        for (const e of this._edges) {
            builder.addEdge(e.srcId, e.dstId);
        }

        // Built from the nodes and edges the engine was handed, which are only the shown ones.
        const snapshot = asWorkingSnapshot(builder.freeze({ label: "static-layout" }));
        const loaded: LoadedGraph = {
            snapshot,
            source: null,
            element: null,
            origin: null,
            positions: null,
            rowOf: (n) => snapshot.ids.indexOf(n.id),
        };
        this.#built = { nodes: this._nodes.slice(), edges: this._edges.slice(), loaded };
        return loaded;
    }

    /**
     * Write the computed answer into the shared array, scaled to scene units.
     *
     * A node the layout left unplaced (a NaN row, or no entry in `positions`) is LEFT UNPLACED
     * rather than published at the origin: the two are indistinguishable once stored, and the
     * origin is a place a reader would draw at.
     */
    private publishComputed(): void {
        // A settled static layout publishes once per run, or when the element asks it to again: the
        // scratch it publishes through is let go after each, not kept for the life of the graph.
        // One still waiting for an asynchronous answer is published every frame, so it keeps it.
        try {
            this.#publishComputed();
            this.holdArray();
        } finally {
            if (this.isSettled) {
                this.releasePublishScratch();
            }
        }
    }

    /** {@link StaticLayoutEngine.publishComputed}, through the publish scratch. */
    #publishComputed(): void {
        if (this.#publishRows()) {
            return;
        }

        const nodes = this._nodes;
        const { rows, coords } = this.publishScratch(nodes.length);
        let count = 0;
        for (const n of nodes) {
            if (this.computedCoords(n, coords, 3 * count)) {
                rows[count] = n.index;
                count++;
            }
        }

        this.publishColumn(nodes[0], rows, coords, count);
    }

    /**
     * The element's graph while the engine lays out by row: attached, under renderPath "batched",
     * and holding at least one row.
     * @returns the source, or null
     */
    #rowSource(): GraphSource | null {
        const rows = this.#rows;
        if (rows === null || !rows.byRow() || wholeGraph(rows.source).nodeCount === 0) {
            return null;
        }

        return rows.source;
    }

    /**
     * The element's coordinate array while the engine lays out by row: rows are published in the
     * element's rows, a working graph's mapped back first.
     * @returns the array, or undefined
     */
    #elementLane(): ElementPositions | undefined {
        return writableLane(this.#rowSource() ?? undefined);
    }

    /**
     * Publish the computed column row by row, every row of the element's snapshot, when the engine
     * lays out by row and computed an index-based answer for the element's graph.
     * @returns false when it does not, and the answer is published node by node
     */
    #publishRows(): boolean {
        if (this.#rowSource() === null) {
            return false;
        }

        // An id-keyed engine never reads `graph`, so nothing has loaded it yet. Loading reads the
        // element's snapshot, so it waits until there is an id-keyed answer to publish.
        const idKeyed = this.result === null && Object.keys(this.positions).length > 0;
        const loaded = this.#loaded ?? (idKeyed ? this.#load() : null);
        const column = this.#column;
        if (!loaded?.source || loaded.positions === null) {
            return false;
        }

        if (column.length === 0) {
            return idKeyed && this.#publishIdKeyedRows(loaded);
        }

        const count = Math.min(column.length / 3, loaded.source.nodeCount);
        const { rows, coords } = this.publishScratch(count);
        // A working graph is arranged in its own rows: each reaches the element through its origin.
        const { origin } = loaded;
        for (let row = 0; row < count; row++) {
            rows[row] = origin === null ? row : origin[row];
        }

        coords.set(column.subarray(0, 3 * count));
        this.publishColumn(this.#elementLane(), rows, coords, count);
        return true;
    }

    /**
     * Publish an id-keyed answer ({@link StaticLayoutEngine.positions}) row by row, so a row drawn with no `Node`
     * is placed too. A row the answer leaves out stays unplaced.
     * @param loaded - The element's graph being arranged.
     * @returns false when the answer is empty, and nothing is published by row
     */
    #publishIdKeyedRows(loaded: LoadedGraph): boolean {
        const { ids, nodeCount: count } = loaded.source ?? loaded.snapshot;
        if (count === 0 || loaded.positions === null) {
            return false;
        }

        const { rows, coords } = this.publishScratch(count);
        let placed = 0;
        for (let row = 0; row < count; row++) {
            const pos = this.positions[ids.idOf(row)] as number[] | undefined;
            if (pos && pos.length > 0) {
                rows[placed] = loaded.origin === null ? row : loaded.origin[row];
                coords[3 * placed] = pos[0] * this.scalingFactor;
                coords[3 * placed + 1] = pos[1] * this.scalingFactor;
                coords[3 * placed + 2] = (pos[2] ?? 0) * this.scalingFactor;
                placed++;
            }
        }

        this.publishColumn(this.#elementLane(), rows, coords, placed);
        return true;
    }

    /**
     * Put what the layout computed for one node, in scene units, into the column.
     * @param n - the node
     * @param coords - the column
     * @param at - where its x goes
     * @returns false when the layout has no answer for the node
     */
    private computedCoords(n: Node, coords: Float64Array, at: number): boolean {
        const loaded = this.#loaded;
        const column = this.#column;
        if (loaded !== null && column.length > 0) {
            const row = loaded.rowOf(n);
            if (row === INVALID_INDEX || 3 * row + 2 >= column.length) {
                return false;
            }

            coords[at] = column[3 * row];
            coords[at + 1] = column[3 * row + 1];
            coords[at + 2] = column[3 * row + 2];
            return true;
        }

        const pos = this.positions[n.id] as number[] | undefined;
        if (!pos || pos.length === 0) {
            return false;
        }

        coords[at] = pos[0] * this.scalingFactor;
        coords[at + 1] = pos[1] * this.scalingFactor;
        coords[at + 2] = (pos[2] ?? 0) * this.scalingFactor;
        return true;
    }

    /**
     * A node's published row, or what the engine computed when it has no row of its own.
     *
     * The fallback is not a rare path: an engine driven directly -- by a test, or by a host that
     * keeps no graph -- has nodes whose index is `INVALID_INDEX`, and none of them is ever
     * published. Both branches produce the same arrangement; only the rounding differs.
     * @param n - the node, when the caller has one
     * @returns a fresh coordinate triple; the origin for a node nothing placed
     */
    private publishedOr(n: Node | undefined): Coords {
        const out = { x: 0, y: 0, z: 0 };
        if (n === undefined || this.readNodePosition(n, out)) {
            return out;
        }

        const row = this.#loaded?.rowOf(n) ?? INVALID_INDEX;
        const column = this.#column;
        if (row !== INVALID_INDEX && 3 * row + 2 < column.length && !Number.isNaN(column[3 * row])) {
            return { x: column[3 * row], y: column[3 * row + 1], z: column[3 * row + 2] };
        }

        const pos = this.positions[n.id] as number[] | undefined;
        if (!pos || pos.length === 0) {
            return out;
        }

        return {
            x: pos[0] * this.scalingFactor,
            y: pos[1] * this.scalingFactor,
            z: (pos[2] ?? 0) * this.scalingFactor,
        };
    }
}

/**
 * The base class a third party extended to write a layout computed in one pass.
 *
 * It keeps working through graphty-element 3.x, with everything a subclass reads: `_nodes`,
 * `_edges`, `positions`, `result`, `graph`, `sourceGraph`, `scalingFactor` and `doLayout`.
 * @deprecated Register the layout with `registerSnapshotLayout` from
 * `@graphty/graphty-element/extend` instead: a function from the graph snapshot to coordinates,
 * which the element's own one-pass layouts are built on, with pins, cancellation and progress.
 */
export abstract class SimpleLayoutEngine extends StaticLayoutEngine {}

edgeEndsFollowNodes(StaticLayoutEngine);
edgeEndsAreNodeRows(StaticLayoutEngine);

/**
 * A dimension option as the index-based layouts take it.
 * @param dim - the option, a number from a config
 * @returns 3 for 3, otherwise 2
 */
export function layoutDim(dim: number): 2 | 3 {
    return dim === 3 ? 3 : 2;
}

/**
 * Grow a min x, y, z / max x, y, z box to take in a point.
 * @param box - The box.
 * @param x - X.
 * @param y - Y.
 * @param z - Z.
 * @param counts - False to leave the box as it is.
 */
function grow(box: Float64Array, x: number, y: number, z: number, counts = true): void {
    if (!counts) {
        return;
    }

    box[0] = Math.min(box[0], x);
    box[1] = Math.min(box[1], y);
    box[2] = Math.min(box[2], z);
    box[3] = Math.max(box[3], x);
    box[4] = Math.max(box[4], y);
    box[5] = Math.max(box[5], z);
}
