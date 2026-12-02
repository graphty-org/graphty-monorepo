import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import type { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";

import type { RenderPath } from "../meshes/NodeBatch";
import type { Antialias, PulledLineBatch, StraightPieceHolder } from "../meshes/PulledLineBatch";
import type * as BatchedRendererModule from "./batchedRenderer";

/**
 * @file What the objects path reads of the batched renderer: its switches, its counters and its
 * small helpers, with no class of the renderer in it. The renderer itself (`./batchedRenderer.ts`:
 * the node batches, the pulled lines and the ID targets) loads with `import()` the
 * first time a graph draws from the row table, so a page that never does downloads none of it
 * (issue #10153).
 */

/** The batched renderer's classes, once {@link loadBatchedRenderer} has loaded them. */
export type BatchedRenderer = typeof BatchedRendererModule;

let loaded: BatchedRenderer | null = null;
let loading: Promise<BatchedRenderer> | null = null;

/**
 * Load the batched renderer, once per page; later calls get the same promise.
 * @returns Its classes.
 */
export function loadBatchedRenderer(): Promise<BatchedRenderer> {
    loading ??= import("./batchedRenderer").then(
        (module) => (loaded = module),
        (error: unknown) => {
            // a chunk that failed to download (offline, a stale deploy) is tried again by the next call
            loading = null;
            throw error;
        },
    );
    return loading;
}

/**
 * The batched renderer, which only code that runs after {@link loadBatchedRenderer} settled asks for:
 * a graph opens its batches only once it has loaded.
 * @returns Its classes, or null before it has loaded.
 */
export function batchedRendererLoaded(): BatchedRenderer | null {
    return loaded;
}

/**
 * The batched renderer, for code that only runs once it has loaded.
 * @returns Its classes.
 * @throws An Error when it has not loaded: a caller ran before the graph opened its batches.
 */
export function batchedRenderer(): BatchedRenderer {
    if (loaded === null) {
        throw new Error("the batched renderer has not loaded: await loadBatchedRenderer() first");
    }

    return loaded;
}

/** The path a graph starts on. Only the test projects that force `"batched"` write it. */
export const renderPathDefault: { value: RenderPath } = { value: "objects" };

/**
 * The internal switch that routes qualifying edges to `PulledLineBatch` (`Edge.createLine`) on any
 * render path. The `"batched"` path pulls them without it; off by default, only the test projects
 * that prove the path on `"objects"` write it.
 */
export const pulledEdgesDefault: { value: boolean } = { value: false };

/**
 * Whether an element with no `antialias` property or attribute multisamples. True, the documented
 * default; only render-parity's `VITE_PARITY_ANTIALIAS=false` run writes it, so every story's three
 * loads draw without multisampling and the batched one uses the lean line program.
 */
export const antialiasDefault: { value: Antialias } = { value: true };

/** Each scene's {@link StraightPieceHolder}s. */
export const STRAIGHT_PIECE_HOLDERS = new WeakMap<Scene, Set<StraightPieceHolder>>();

/**
 * Name a holder of a scene's straight pieces (`PulledLineBatch.moveStraightInto`).
 * @param scene - The scene.
 * @param holder - The holder.
 */
export function holdStraightPieces(scene: Scene, holder: StraightPieceHolder): void {
    let holders = STRAIGHT_PIECE_HOLDERS.get(scene);
    if (holders === undefined) {
        holders = new Set();
        STRAIGHT_PIECE_HOLDERS.set(scene, holders);
    }

    holders.add(holder);
}

/** Each scene's batches that can draw their pieces with either program; see {@link drawLinesLean}. */
const SWITCHING_LINE_BATCHES = new WeakMap<Scene, Set<PulledLineBatch>>();

/**
 * A scene's line batches that can draw their pieces with either program, which a batch joins when it is made.
 * @param scene - The scene.
 * @returns The set, made on first use.
 */
export function switchingLineBatches(scene: Scene): Set<PulledLineBatch> {
    let switching = SWITCHING_LINE_BATCHES.get(scene);
    if (switching === undefined) {
        switching = new Set();
        SWITCHING_LINE_BATCHES.set(scene, switching);
    }

    return switching;
}

/**
 * Draw every straight line batch of a scene with the lean program (`EDGE_PULLED_LEAN`) or with
 * the join template, from the next frame on: `antialias: "at-rest"` draws its moving frames lean
 * and the frame it rests on joined, the picture `antialias: true` draws. Neither moves a piece or
 * sends a table again; the first use of each program compiles it.
 * @param scene - The scene.
 * @param lean - Whether to draw the lean program.
 * @returns How many batches draw the lean program now.
 */
export function drawLinesLean(scene: Scene, lean: boolean): number {
    let count = 0;
    for (const batch of SWITCHING_LINE_BATCHES.get(scene) ?? []) {
        batch.drawLean(lean);
        count += lean ? 1 : 0;
    }

    return count;
}

/**
 * A 2D pulled line batch's mesh to the line batch an `Edge` of its width draws into: the graph's opaque order draws it
 * right after that batch. A 2D scene draws coplanar meshes in the order their materials were made, and a pulled batch's
 * is made at its first row, which may come long after the first `Edge` of its width.
 */
export const pulledLineSortsWith = new WeakMap<AbstractMesh, AbstractMesh>();

/** A read of the node ID target that landed on nothing. */
export const ID_NONE = -1;
/** A read that landed on a mesh that is not a batched row: the mesh pick answers. */
export const ID_OBJECT = -2;

/**
 * The radius, in device pixels, within which a row smaller than it keeps its own depth in the node ID
 * target: half a pixel's diagonal, the farthest a point can be from a pixel center, so its center pixel
 * is always at its own depth. A pointer this close to a row's center finds it unless something nearer is
 * drawn there; out to `MIN_RADIUS_PX` (`NodeIdTarget`), only where nothing else is drawn at its own
 * size. Hover reports this radius, or MIN_RADIUS_PX when it found the row in that outer ring.
 */
export const HOVER_RADIUS_PX = 0.71;

/**
 * How many times any edge's drawn line may have changed between straight and bent, been shown or
 * hidden, added or removed. The edge ID target rebuilds its list when this moved.
 * ponytail: one count for every graph, so one graph's change rebuilds another's list too; a count per scene if that shows up.
 */
export const edgeDrawChanges = { count: 0 };

/**
 * A row's measure as the CPU took it, when the row table's 32-bit copy is that measure rounded: the object path
 * works in the doubles it measured, and a last bit of difference moves a trimmed edge end by a pixel (#6287).
 * @param stored - What the row table holds.
 * @param measured - What the row measured when it was written, or null.
 * @returns The measure, or what the table holds when it holds something else (a shrink part of the way).
 */
export function exactOf(stored: number, measured: number | null): number {
    return measured !== null && Math.fround(measured) === stored ? measured : stored;
}

/** What a node batch mesh carries in its metadata. */
export interface RowBatchMetadata {
    /** The table that places its rows. */
    readonly rowPlaces: { readonly positionTexture: RawTexture };
    /** Whether the batch sends no matrices, its rows all unscaled. */
    readonly rowUnscaled?: boolean;
}

/**
 * The row table of a batch mesh.
 * @param mesh - Any mesh.
 * @returns What places its rows, or undefined for anything but a batch.
 */
export function rowPlacesOf(mesh: AbstractMesh | undefined): RowBatchMetadata["rowPlaces"] | undefined {
    return (mesh?.metadata as Partial<RowBatchMetadata> | null | undefined)?.rowPlaces;
}

/**
 * Whether a mesh is a node batch, for the walks that must leave one alone.
 * @param mesh - Any mesh.
 * @returns True for a batch.
 */
export function isRowBatch(mesh: AbstractMesh): boolean {
    return rowPlacesOf(mesh) !== undefined;
}

/**
 * Whether a batch sends no matrices, its rows all unscaled: a shader drawing it takes each row's matrix as the identity.
 * @param mesh - The mesh.
 * @returns True for such a batch.
 */
export function isUnscaledRowBatch(mesh: AbstractMesh): boolean {
    return (mesh.metadata as Partial<RowBatchMetadata> | null | undefined)?.rowUnscaled === true;
}

/** Each engine's listener for rewrites a batch shader it built lacks (`RowPullPlugin`). */
export const rewriteMissedListeners = new WeakMap<AbstractEngine, (patterns: string[]) => void>();

/**
 * Hear the rewrites a batch shader an engine built lacks, once per shader; replaces the engine's
 * earlier listener.
 * @param engine - The engine.
 * @param listener - Called with the patterns that matched nothing.
 */
export function onRewriteMissed(engine: AbstractEngine, listener: (patterns: string[]) => void): void {
    rewriteMissedListeners.set(engine, listener);
}
