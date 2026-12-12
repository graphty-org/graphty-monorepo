import "@babylonjs/core/Meshes/thinInstanceMesh.js";

import { VertexBuffer } from "@babylonjs/core/Buffers/buffer.js";
import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import type { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { InstancedMesh } from "@babylonjs/core/Meshes/instancedMesh.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import type { TransformNode } from "@babylonjs/core/Meshes/transformNode.js";
import { INVALID_INDEX } from "@graphty/graph-format";
import isEqual from "lodash/isEqual.js";

import type { Rgba } from "../catalog/types";
import { drawnText } from "../config/RichTextStyle";
import { RowMap } from "../data/RowMap";
import {
    batchableOf,
    type BatchView,
    isPlainPaint,
    type NodePaint,
    shaderPartOf,
    withoutBatchedRing,
} from "../managers/StylePainter";
import type { Node } from "../Node";
import type { RowMeasure } from "../render/RowTable";
import { batchUploadFrames } from "./FrameRoster";
import { handOverTogether } from "./handOverTogether";
import { blendsRows, sourceDrawOrder, viewDepth } from "./instanceRowOrder";
import type { MeshCache } from "./MeshCache";
import {
    batchLookOf,
    borderReachAlong,
    boundingRadiusOf,
    halfExtentsOf,
    repaintEffect,
    roundRadiusOf,
} from "./nodeMeasures";
import { NodeMesh, paintedBodyOpacity, watchRingRows } from "./NodeMesh";
import { attachRowPull, glowRowsInPlace, isUnpickedRowBatch } from "./RowPullPlugin";
import { isFlatShape, type Point2 } from "./shapeOutlines";

/**
 * @file Draw the rows of one source mesh in one draw call (design/rendering/row-renderer.md 4.2).
 *
 * The rows keep their instanced meshes as hidden proxies for now: `source.visibility = 0` stops
 * Babylon drawing every instance of a source, and leaves them pickable, parents of what hangs off
 * them and readable as before. Hiding is all or nothing per source, so one object row keeps all
 * its source's rows off the batch.
 */

/** How `render-path` draws: every node an object of its own, or eligible rows in batches. */
export type RenderPath = "objects" | "batched";

/** The path a graph starts on. Only the test projects that force `"batched"` write it. */
export const renderPathDefault: { value: RenderPath } = { value: "objects" };

/** How many rows each render path is drawing. */
export interface RowCounts {
    /** Nodes drawn by a batch. */
    readonly batchedNodes: number;
    /** Nodes drawn as a mesh of their own. A row drawn by neither is in neither count. */
    readonly objectNodes: number;
    /** Edges drawn from the row tables. */
    readonly pulledEdges: number;
    /** Edges drawn as objects. */
    readonly objectEdges: number;
}

const FIRST_CAPACITY = 16;
const HOLE = -1;
/**
 * A slot's `graphtyRow` at or below this is a row drawn from its own matrix ({@link NodeBatch.own}):
 * row r is written -r - 2, and the shader reads only its hidden flag from the table.
 */
const OWNED = -2;
const NO_SLOT = -1;
const MATRIX_FLOATS = 16;
/** Floats a row takes in the row table's `rowPosition`: x, y, z and w. */
const ROW_POSITION_FLOATS = 4;
const COLOR_FLOATS = 4;
/** Rows a slot's draw key orders under one source rank: `graphtyRow` is exact to 2^24. */
const ROWS_PER_RANK = 2 ** 24;
/** The share of a batch's slots that may be holes before a repaint compacts them. */
const MOST_HOLES = 0.25;

/** Scratch matrices for {@link NodeBatches.mirror}. */
const TO_BATCH = new Matrix();
const SCALE = new Matrix();
const WORLD = new Matrix();
const OWN = new Matrix();
/** Scratch for {@link NodeBatches.faceRing}. */
const RING_LOCAL = new Matrix();
const RING_SCALED = new Matrix();
const RING_VIEW = new Matrix();
const RING_UNVIEW = new Matrix();
const RING_WORLD = new Matrix();
const RING_UNROOT = new Matrix();
const RING_OUT = new Matrix();
const RING_GROWTH = new Vector3();
const RING_ROOT_SCALE = new Vector3();
/** What a right-handed scene's view is multiplied by before its turn is undone, as Babylon's billboard does. */
const RH_RESTORE = Matrix.Scaling(1, 1, -1);
/** The world rows are drawn under with no root. */
const NO_ROOT = Matrix.Identity();

/** The last few pairs {@link sameDeep} compared, and its answer for each. */
const SAME_DEEP: { a: unknown; b: unknown; same: boolean }[] = [];
/** How many pairs {@link SAME_DEEP} keeps: a row's paint compares its style, color, shape and border. */
const SAME_DEEP_KEPT = 4;

/**
 * Deep equality of two parts of a paint, remembered for the last few pairs of objects. A restyle
 * paints every row of a look from the same paint objects, so 50,000 rows ask the same few
 * questions, and a deep compare per row was about 35 ms of a 50,000-node resize (issue #10557).
 * A paint is not changed once made, so an answer for the same two objects stands.
 * @param a - One part.
 * @param b - The other.
 * @returns True when they are deep-equal.
 */
function sameDeep(a: unknown, b: unknown): boolean {
    if (a === b) {
        return true;
    }

    const kept = SAME_DEEP.find((pair) => pair.a === a && pair.b === b);
    if (kept !== undefined) {
        return kept.same;
    }

    const same = isEqual(a, b);
    SAME_DEEP.unshift({ a, b, same });
    SAME_DEEP.length = Math.min(SAME_DEEP.length, SAME_DEEP_KEPT);
    return same;
}

/** The rows a batch reads its places from. */
interface RowPlaces {
    readonly positionTexture: RawTexture;
}

/**
 * The row a slot's `graphtyRow` names.
 * @param value - The value: a row, or one drawn from its own matrix ({@link OWNED}).
 * @returns The row.
 */
function rowOf(value: number): number {
    return value <= OWNED ? OWNED - value : value;
}

/** One look's thin instances: a slot per row, in draw order (source rank, then row). */
export class NodeBatch {
    readonly mesh: Mesh;
    /** The rows in slots, holes included. */
    slots = 0;
    /** Slots left as holes. */
    holes = 0;

    /**
     * Slot of each row in a slot, and of each row that left its hole behind, by row: NO_SLOT for
     * none. A typed column, not a Map: 4 bytes a row against about 45 for a Map entry.
     */
    private slotOf = new Int32Array(FIRST_CAPACITY).fill(NO_SLOT);
    private rows = new Float32Array(FIRST_CAPACITY);
    /** Each slot's draw key, kept through a hole so a returning row keeps its place. */
    private keys = new Float64Array(FIRST_CAPACITY);
    private colors = new Float32Array(FIRST_CAPACITY * COLOR_FLOATS);
    /** Each slot's matrix, or none while every row is unscaled: 20 bytes a row instead of 84. */
    private matrices: Float32Array<ArrayBuffer> | undefined;
    private unsorted = false;
    private rowsDirty = false;
    private colorsDirty = false;
    private matricesDirty = false;
    /** The first and last slot whose own matrix ({@link NodeBatch.own}) changed since the last upload. */
    private ownedFrom = Infinity;
    private ownedTo = -1;

    /**
     * Build the mesh: a sibling of the source, since a mesh with thin instances ignores ordinary
     * ones, with a geometry of its own, since Babylon keeps thin-instance buffers on the geometry.
     * @param source - The source mesh.
     * @param places - The table that places the rows.
     * @param root - What the rows are drawn inside.
     */
    constructor(source: Mesh, places: RowPlaces, root: TransformNode | null) {
        const scene = source.getScene();
        this.mesh = new Mesh(`${source.name}-batch`, scene);
        source.geometry?.copy(`${source.name}-batch-geometry-${String(this.mesh.uniqueId)}`).applyToMesh(this.mesh);
        this.mesh.material = source.material;
        this.mesh.parent = root;
        this.mesh.metadata = { rowPlaces: places, rowUnscaled: true };
        this.mesh.alwaysSelectAsActiveMesh = true;
        this.mesh.doNotSyncBoundingInfo = true;
        this.mesh.isPickable = false;
        this.mesh.renderingGroupId = source.renderingGroupId;
        // blended in its source's place among translucent looks (NODE_BODY_ALPHA_INDEX)
        this.mesh.alphaIndex = source.alphaIndex;
        this.mesh.hasVertexAlpha = source.hasVertexAlpha;
        this.mesh.useVertexColors = source.useVertexColors;
        this.mesh.sideOrientation = source.sideOrientation;
        this.mesh.setEnabled(false);
        if (source.material) {
            attachRowPull(source.material);
            // The batch draws the rows, so the source itself is first drawn when a row gets a mesh of its own: the
            // first selection, which paid for that shader's compile (issue #10124). Compile it now, in the load.
            const subMesh = source.subMeshes?.[0];
            if (subMesh !== undefined) {
                source.material.isReadyForSubMesh(source, subMesh, true);
            }
        }

        glowRowsInPlace(this.mesh);

        this.setBuffers();
    }

    /**
     * The rows drawn.
     * @returns How many.
     */
    get liveSlots(): number {
        return this.slots - this.holes;
    }

    /**
     * Give a row a slot, or a new color or size in the one it has.
     * @param row - The row.
     * @param color - Its color, or null for white.
     * @param scale - Its size against the source the batch was built from.
     * @param rank - Where its source draws among the sources the batch draws, which the objects
     *   path draws one after another: a depth tie between two rows goes to the later draw.
     * @param matrix - Its matrix against its table place, 16 floats, in place of `scale`: a halo's stretch and lift.
     * @param depth - Its scale along z, when not `scale`: a 2D view leaves the view's scale out of it.
     */
    put(row: number, color: Rgba | null, scale = 1, rank = 0, matrix?: ArrayLike<number>, depth = scale): void {
        let slot = this.slotOfRow(row);
        if (slot === NO_SLOT) {
            slot = this.slots;
            this.grow(slot + 1);
            const key = rank * ROWS_PER_RANK + row;
            this.unsorted ||= slot > 0 && key < (this.keys[slot - 1] ?? 0);
            this.keys[slot] = key;
            this.rows[slot] = row;
            this.setSlot(row, slot);
            this.slots++;
            this.rowsDirty = true;
        } else if (this.rows[slot] === HOLE) {
            this.rows[slot] = row;
            this.holes--;
            this.rowsDirty = true;
        }

        const at = slot * COLOR_FLOATS;
        const { colors } = this;
        const r = (color?.r ?? 255) / 255;
        const g = (color?.g ?? 255) / 255;
        const b = (color?.b ?? 255) / 255;
        // Alpha too: a new slot's color is all zeros, which black would otherwise leave transparent.
        const same =
            colors[at] === Math.fround(r) &&
            colors[at + 1] === Math.fround(g) &&
            colors[at + 2] === Math.fround(b) &&
            colors[at + 3] === 1;
        if (!same) {
            // four writes, not an array built per row (a refill of 100,000 rows built 100,000: issue #11867)
            colors[at] = r;
            colors[at + 1] = g;
            colors[at + 2] = b;
            colors[at + 3] = 1;
            this.colorsDirty = true;
        }

        // A row drawn from its own matrix keeps it; any other slot's is its scale alone.
        const m = slot * MATRIX_FLOATS;
        if (matrix !== undefined) {
            const matrices = this.matrices ?? this.scaleRows();
            for (let i = 0; i < MATRIX_FLOATS; i++) {
                if (matrices[m + i] !== Math.fround(matrix[i] ?? 0)) {
                    matrices.set(matrix, m);
                    this.matricesDirty = true;
                    break;
                }
            }

            return;
        }

        const unit = Math.fround(scale) === 1 && Math.fround(depth) === 1;
        const matrices = this.matrices ?? (unit ? undefined : this.scaleRows());
        if (matrices !== undefined && (this.rows[slot] ?? 0) > OWNED && !isScale(matrices, m, scale, depth)) {
            matrices.fill(0, m, m + MATRIX_FLOATS);
            matrices[m] = matrices[m + 5] = scale;
            matrices[m + 10] = depth;
            matrices[m + 15] = 1;
            this.matricesDirty = true;
        }
    }

    /**
     * Draw a row of a slot from a matrix of its own, not from its table place: a node whose mesh a
     * consumer holds, drawn as that mesh is, in the row's place in the batch's draw order. Only the
     * table's hidden flag still applies. The matrix goes up alone ({@link NodeBatch.flushOwned}).
     * @param row - The row, which has a slot.
     * @param matrix - Its matrix against the batch mesh, 16 floats.
     */
    own(row: number, matrix: ArrayLike<number>): void {
        const slot = this.slotOfRow(row);
        if (slot === NO_SLOT || this.rows[slot] === HOLE) {
            return;
        }

        if (this.rows[slot] !== OWNED - row) {
            this.rows[slot] = OWNED - row;
            this.ownedChanged(slot);
        }

        const matrices = this.matrices ?? this.scaleRows();
        const m = slot * MATRIX_FLOATS;
        for (let i = 0; i < MATRIX_FLOATS; i++) {
            if (matrices[m + i] !== Math.fround(matrix[i] ?? 0)) {
                matrices.set(matrix, m);
                this.ownedChanged(slot);
                break;
            }
        }
    }

    /**
     * Note a slot {@link NodeBatch.own} changed.
     * @param slot - The slot.
     */
    private ownedChanged(slot: number): void {
        this.ownedFrom = Math.min(this.ownedFrom, slot);
        this.ownedTo = Math.max(this.ownedTo, slot);
    }

    /**
     * Upload the slots {@link NodeBatch.own} changed, from the first to the last in one write: a held
     * row moves every frame a layout does, and the whole buffer would cost the size of the batch.
     * @returns Whether the batch started or stopped drawing, as {@link NodeBatch.flush} says.
     */
    flushOwned(): boolean {
        if (this.rowsDirty || this.matricesDirty) {
            return this.flush();
        }

        if (this.ownedTo >= this.ownedFrom) {
            const count = this.ownedTo - this.ownedFrom + 1;
            this.mesh.thinInstancePartialBufferUpdate("graphtyRow", count, this.ownedFrom);
            this.mesh.thinInstancePartialBufferUpdate("matrix", count, this.ownedFrom);
        }

        this.ownedFrom = Infinity;
        this.ownedTo = -1;
        return false;
    }

    /**
     * Free a row's slot: one write, which the shader collapses. The slot stays its own.
     * @param row - The row.
     */
    free(row: number): void {
        const slot = this.slotOfRow(row);
        if (slot !== NO_SLOT && this.rows[slot] !== HOLE) {
            this.rows[slot] = HOLE;
            this.holes++;
            this.rowsDirty = true;
        }
    }

    /** Empty the batch. */
    clear(): void {
        this.slots = 0;
        this.holes = 0;
        this.slotOf.fill(NO_SLOT);
        this.unsorted = false;
        this.rowsDirty = true;
    }

    /**
     * Send what changed. Only a repaint changes a batch, so compacting here is never in a drag.
     * @returns Whether the batch started or stopped drawing.
     */
    flush(): boolean {
        const whole = batchUploadFrames.isRestoring(this.mesh.getScene());
        if (this.rowsDirty && (this.unsorted || this.holes > this.slots * MOST_HOLES)) {
            this.compact();
        }

        if (this.rowsDirty || whole) {
            this.mesh.thinInstanceBufferUpdated("graphtyRow");
            this.setCount();
        }

        if (this.colorsDirty || whole) {
            this.mesh.thinInstanceBufferUpdated("color");
        }

        if (this.matrices !== undefined && (this.matricesDirty || whole)) {
            this.mesh.thinInstanceBufferUpdated("matrix");
        }

        // the rows went up whole; matrices only when they did too
        if ((this.rowsDirty || whole) && (this.matrices === undefined || this.matricesDirty || whole)) {
            this.ownedFrom = Infinity;
            this.ownedTo = -1;
        }

        this.rowsDirty = false;
        this.colorsDirty = false;
        this.matricesDirty = false;
        const drawing = this.slots > 0;
        const changed = drawing !== this.mesh.isEnabled(false);
        if (changed) {
            this.mesh.setEnabled(drawing);
        }

        return changed;
    }

    /**
     * Draw the slots back to front, as the objects path draws a translucent source's instances
     * (`drawInRowOrder`): each source rank's rows farthest first, ties in draw-key order. Nothing is
     * sent while the slots are already in that order.
     * @param depthOf - A row's depth key: larger is farther.
     * @returns Whether the batch started or stopped drawing, as {@link NodeBatch.flush} says.
     */
    sortByDepth(depthOf: (row: number) => number): boolean {
        if (this.holes > 0) {
            this.compact();
        }

        const order: { slot: number; rank: number; depth: number; key: number }[] = [];
        let ordered = true;
        for (let slot = 0; slot < this.slots; slot++) {
            const key = this.keys[slot] ?? 0;
            const entry = {
                slot,
                rank: Math.floor(key / ROWS_PER_RANK),
                depth: depthOf(rowOf(this.rows[slot] ?? 0)),
                key,
            };
            const previous = order.at(-1);
            ordered &&= previous === undefined || backToFront(previous, entry) <= 0;
            order.push(entry);
        }

        if (ordered) {
            return false;
        }

        order.sort(backToFront);
        const { rows, keys, colors, matrices } = this;
        this.rows = new Float32Array(rows.length);
        this.keys = new Float64Array(keys.length);
        this.colors = new Float32Array(colors.length);
        this.matrices = matrices === undefined ? undefined : identities(rows.length);
        order.forEach(({ slot: from }, slot) => {
            this.rows[slot] = rows[from] ?? HOLE;
            this.keys[slot] = keys[from] ?? 0;
            this.copyLook(colors, matrices, from, slot);
            this.setSlot(rowOf(this.rows[slot] ?? 0), slot);
        });
        this.unsorted = false;
        this.setBuffers();
        this.rowsDirty = this.colorsDirty = true;
        this.matricesDirty = matrices !== undefined;
        const changed = this.flush();
        // depth order is not key order: the next repaint puts the slots back in key order, and the
        // frame sorts them again
        this.unsorted = true;
        return changed;
    }

    /** Dispose the mesh and its geometry, and leave the material to its source. */
    dispose(): void {
        this.mesh.dispose(false, false);
    }

    private slotOfRow(row: number): number {
        return this.slotOf[row] ?? NO_SLOT;
    }

    private setSlot(row: number, slot: number): void {
        if (row >= this.slotOf.length) {
            const grown = new Int32Array(Math.max(row + 1, this.slotOf.length * 2)).fill(NO_SLOT);
            grown.set(this.slotOf);
            this.slotOf = grown;
        }

        this.slotOf[row] = slot;
    }

    /**
     * Copy one slot's color and matrix from the arrays the slots had before a reorder.
     * @param colors - The old colors.
     * @param matrices - The old matrices, when the batch has them.
     * @param from - The slot in the old arrays.
     * @param slot - The slot in the current arrays.
     */
    private copyLook(colors: Float32Array, matrices: Float32Array | undefined, from: number, slot: number): void {
        // float by float: a view of each slot was two arrays built per row of a compaction (issue #11867)
        copyFloats(colors, from * COLOR_FLOATS, this.colors, slot * COLOR_FLOATS, COLOR_FLOATS);
        if (matrices !== undefined && this.matrices !== undefined) {
            copyFloats(matrices, from * MATRIX_FLOATS, this.matrices, slot * MATRIX_FLOATS, MATRIX_FLOATS);
        }
    }

    /**
     * Take the holes out and put the rows in draw order, which keeps depth ties as they were. The live keys are sorted
     * as one typed array, and each finds the slot it came from by its row: an object per row, sorted by a comparator,
     * cost a refill of 100,000 rows put out of row order about 7 ms of a 2D/3D switch (issue #11867).
     */
    private compact(): void {
        const keys = new Float64Array(this.slots);
        let live = 0;
        for (let slot = 0; slot < this.slots; slot++) {
            if (this.rows[slot] !== HOLE) {
                keys[live++] = this.keys[slot] ?? 0;
            }
        }

        const order = keys.subarray(0, live).sort();
        const { colors, matrices, slotOf } = this;
        const rows = this.rows.slice(0, this.slots);
        this.colors = new Float32Array(colors.length);
        this.matrices = matrices === undefined ? undefined : identities(this.rows.length);
        this.slotOf = new Int32Array(slotOf.length).fill(NO_SLOT);
        order.forEach((key, slot) => {
            // a row has one slot, which its key names: rank * ROWS_PER_RANK + row
            const from = slotOf[key % ROWS_PER_RANK] ?? NO_SLOT;
            const row = rows[from] ?? HOLE;
            this.rows[slot] = row;
            this.keys[slot] = key;
            this.copyLook(colors, matrices, from, slot);
            this.setSlot(rowOf(row), slot);
        });
        this.slots = live;
        this.holes = 0;
        this.unsorted = false;
        this.setBuffers();
    }

    /**
     * Make room for a number of slots at once, so filling them hands Babylon its buffers once instead of at each
     * doubling: a refill of 100k rows from an empty batch handed them over 13 times (issue #11867).
     * @param slots - The slots to hold.
     */
    reserve(slots: number): void {
        this.grow(slots);
    }

    /**
     * Make room, doubling until the slots fit.
     * @param wanted - The slots to hold.
     */
    private grow(wanted: number): void {
        const capacity = this.rows.length;
        if (wanted <= capacity) {
            return;
        }

        let next = capacity * 2;
        while (next < wanted) {
            next *= 2;
        }

        const { rows, colors } = this;
        this.rows = new Float32Array(next);
        this.rows.set(rows);
        const { keys } = this;
        this.keys = new Float64Array(next);
        this.keys.set(keys);
        this.colors = new Float32Array(next * COLOR_FLOATS);
        this.colors.set(colors);
        const { matrices } = this;
        if (matrices !== undefined) {
            this.matrices = identities(next);
            this.matrices.set(matrices);
        }

        this.setBuffers();
    }

    /** Hand the arrays to Babylon. */
    private setBuffers(): void {
        if (this.matrices !== undefined) {
            this.mesh.thinInstanceSetBuffer("matrix", this.matrices, MATRIX_FLOATS, false);
        }

        this.mesh.thinInstanceSetBuffer("color", this.colors, COLOR_FLOATS, false);
        this.mesh.thinInstanceSetBuffer("graphtyRow", this.rows, 1, false);
        this.setCount();
    }

    /**
     * Draw the slots: Babylon counts thin instances by their matrices, so a batch with none
     * forces the count.
     */
    private setCount(): void {
        if (this.matrices === undefined) {
            this.mesh.forcedInstanceCount = this.slots;
        } else {
            this.mesh.thinInstanceCount = this.slots;
        }
    }

    /**
     * A row is scaled: give every slot a matrix, for good, and have the material read them again
     * (it is frozen, so it would not look at this mesh's defines on its own).
     * @returns The matrices.
     */
    private scaleRows(): Float32Array<ArrayBuffer> {
        const matrices = identities(this.rows.length);
        this.matrices = matrices;
        this.mesh.metadata = { ...(this.mesh.metadata as object), rowUnscaled: false };
        this.mesh.forcedInstanceCount = 0;
        for (const subMesh of this.mesh.subMeshes ?? []) {
            subMesh.materialDefines?.markAllAsDirty();
            subMesh.resetDrawCache();
        }

        this.setBuffers();
        this.matricesDirty = true;
        return matrices;
    }
}

/**
 * {@link NodeBatch.sortByDepth}'s order: source rank, then farthest first, then draw key.
 * @param a - One slot.
 * @param a.rank - Its source rank.
 * @param a.depth - Its depth key.
 * @param a.key - Its draw key.
 * @param b - The other.
 * @param b.rank - Its source rank.
 * @param b.depth - Its depth key.
 * @param b.key - Its draw key.
 * @returns Negative when `a` draws first.
 */
function backToFront(
    a: { rank: number; depth: number; key: number },
    b: { rank: number; depth: number; key: number },
): number {
    return a.rank - b.rank || b.depth - a.depth || a.key - b.key;
}

/**
 * Whether a slot's matrix is a scale alone: `scale` across, `depth` along z.
 * @param matrices - The matrices.
 * @param m - Where the slot's starts.
 * @param scale - The scale.
 * @param depth - The scale along z.
 * @returns True when it is.
 */
function isScale(matrices: Float32Array, m: number, scale: number, depth = scale): boolean {
    const s = Math.fround(scale);
    const d = Math.fround(depth);
    for (let i = 0; i < MATRIX_FLOATS; i++) {
        // the diagonal is the scale, its depth entry the depth's, but for its last entry
        const diagonal = i === 10 ? d : s;
        const wanted = i % 5 === 0 ? diagonal : 0;
        if (matrices[m + i] !== (i === MATRIX_FLOATS - 1 ? 1 : wanted)) {
            return false;
        }
    }

    return true;
}

/**
 * Identity matrices.
 * @param count - How many.
 * @returns Them, end to end.
 */
function identities(count: number): Float32Array<ArrayBuffer> {
    const matrices = new Float32Array(count * MATRIX_FLOATS);
    for (let at = 0; at < matrices.length; at += MATRIX_FLOATS) {
        matrices[at] = matrices[at + 5] = matrices[at + 10] = matrices[at + 15] = 1;
    }

    return matrices;
}

/**
 * The size of one source mesh against another of the same shape, read from their geometry: the
 * factor every vertex of `canonical` is multiplied by to give `mesh`'s, or null when no single
 * factor does (another shape, or a creator whose geometry does not follow its size).
 * @param mesh - The source to draw scaled.
 * @param canonical - The source the batch is built from.
 * @returns The factor, or null.
 */
function scaleAgainst(mesh: Mesh, canonical: Mesh): number | null {
    if (mesh === canonical) {
        return 1;
    }

    const from = canonical.getVerticesData(VertexBuffer.PositionKind);
    const to = mesh.getVerticesData(VertexBuffer.PositionKind);
    const fromNormals = canonical.getVerticesData(VertexBuffer.NormalKind) ?? [];
    const toNormals = mesh.getVerticesData(VertexBuffer.NormalKind) ?? [];
    const fromIndices = canonical.getIndices() ?? [];
    const toIndices = mesh.getIndices() ?? [];
    if (
        from === null ||
        to?.length !== from.length ||
        fromNormals.length !== toNormals.length ||
        fromIndices.length !== toIndices.length
    ) {
        return null;
    }

    let far = 0;
    let at = 0;
    for (let i = 0; i < from.length; i++) {
        const value = Math.abs(from[i] ?? 0);
        if (value > far) {
            far = value;
            at = i;
        }
    }

    const scale = (to[at] ?? 0) / (from[at] ?? 1);
    if (far === 0 || !Number.isFinite(scale) || scale <= 0) {
        return null;
    }

    const within = (a: ArrayLike<number>, b: ArrayLike<number>, by: number, tolerance: number): boolean => {
        for (let i = 0; i < a.length; i++) {
            if (Math.abs((b[i] ?? 0) - (a[i] ?? 0) * by) > tolerance) {
                return false;
            }
        }

        return true;
    };
    return within(from, to, scale, far * scale * 1e-5) &&
        within(fromNormals, toNormals, 1, 1e-4) &&
        within(fromIndices, toIndices, 1, 0)
        ? scale
        : null;
}

/**
 * The groups one batch draws: sources of one shape and look that differ only in size, each row
 * scaled in its matrix, so a size ramp is one draw per shape (design/rendering/row-renderer.md 4.2).
 */
interface RowFamily {
    readonly key: string;
    /** The source the batch is built from; every member's geometry is a scale of its own. */
    readonly canonical: Mesh;
    readonly groups: Set<RowGroup>;
    batch: NodeBatch | null;
}

/**
 * {@link sourceDrawOrder} for two groups.
 * @param a - One group.
 * @param b - The other.
 * @returns Negative when `a` draws first.
 */
function drawsBefore(a: RowGroup, b: RowGroup): number {
    return sourceDrawOrder(a.source, b.source);
}

/**
 * A group's rows in row order: the group's own set when they joined in that order, else a sorted copy.
 * @param members - The rows.
 * @returns The rows, in row order.
 */
function inRowOrder(members: Set<BatchRow>): Iterable<BatchRow> {
    let last = -1;
    for (const row of members) {
        if (row.index < last) {
            return [...members].sort((a, b) => a.index - b.index);
        }

        last = row.index;
    }

    return members;
}

/**
 * Put a group's rows into its family's batch, in row order.
 * @param batch - The batch.
 * @param group - The group, batched.
 */
function putGroup(batch: NodeBatch, group: RowGroup): void {
    const { scale, rank } = group;
    if (group.columns === group.members.size) {
        // rows with no `Node` draw at their source's size: no getter asked per row (issue #11867)
        for (const row of inRowOrder(group.members) as Iterable<ColumnRow>) {
            batch.put(row.index, row.paint.color, scale, rank, undefined, scale);
        }

        return;
    }

    for (const node of inRowOrder(group.members)) {
        batch.put(
            node.index,
            node.drawnInstanceColor,
            scale * node.wholeScale,
            rank,
            undefined,
            scale * node.wholeDepthScale,
        );
    }
}

/**
 * Rows of several lists, each row in one, in row order: placed by their row, with no comparison.
 * ponytail: an array as long as the highest row; a merge of sorted lists if rows get sparse.
 * @param lists - The lists.
 * @returns The rows, in row order.
 */
function byRow(lists: readonly (readonly ColumnRow[])[]): ColumnRow[] {
    let highest = 0;
    for (const list of lists) {
        for (const row of list) {
            highest = Math.max(highest, row.index);
        }
    }

    const at = new Array<ColumnRow | undefined>(highest + 1);
    for (const list of lists) {
        for (const row of list) {
            at[row.index] = row;
        }
    }

    const rows: ColumnRow[] = [];
    for (const row of at) {
        if (row !== undefined) {
            rows.push(row);
        }
    }

    return rows;
}

/**
 * Copy floats from one array to another.
 * @param from - The array read.
 * @param at - Where to start reading.
 * @param to - The array written.
 * @param start - Where to start writing.
 * @param count - How many floats.
 */
function copyFloats(from: Float32Array, at: number, to: Float32Array, start: number, count: number): void {
    for (let i = 0; i < count; i++) {
        to[start + i] = from[at + i] ?? 0;
    }
}

/**
 * Whether a source draws strictly between two others on the objects path.
 * @param low - The earlier bound.
 * @param source - The source.
 * @param high - The later bound.
 * @returns Whether it does.
 */
function drawsBetween(low: Mesh, source: Mesh, high: Mesh): boolean {
    return sourceDrawOrder(low, source) < 0 && sourceDrawOrder(source, high) < 0;
}

/**
 * The first and last of some sources in the objects path's order.
 * @param first - One source.
 * @param sources - The others.
 * @returns The two.
 */
function drawSpan(first: Mesh, sources: Mesh[]): [Mesh, Mesh] {
    let low = first;
    let high = first;
    for (const source of sources) {
        low = sourceDrawOrder(source, low) < 0 ? source : low;
        high = sourceDrawOrder(source, high) > 0 ? source : high;
    }

    return [low, high];
}

/** A view in which nothing keeps a row out of a batch: what a plain paint is drawn in. */
const UNLIT_VIEW: BatchView = { flatOutline: false, sizeSpace: "scene" };

/** Each source mesh's reach outline ({@link ColumnRow.reachOutline}): every row of a look shares it. */
const REACH_OUTLINES = new WeakMap<Mesh, Point2[] | null>();
/** How far each source's outline reaches past its fill drawn in by a border ({@link ColumnRow.outlineHalfExtents}). */
const OUTLINE_GROWTH = new WeakMap<Mesh, { x: number; y: number }>();
/** Each bordered source's own outline and its drawn-in fill's ({@link ColumnRow.borderFaces}). */
const BORDER_FACES = new WeakMap<Mesh, { outline: Point2[]; fill: Point2[] }>();
/** The smallest size a node is measured at, as `Node.fillInset` floors it. */
const MIN_SIZE = 1e-3;

/**
 * A row with no `Node`, drawn from its paint alone: the look, color and size the style stack
 * resolved for it, and the source mesh that look draws from. It has no mesh, anchor, label or
 * overlay of its own, so it never needs a frame's visit (design/rendering/row-renderer.md 4.6).
 */
export class ColumnRow implements RowMeasure {
    /**
     * A row's paint draws at its source's size: only a `Node` scales with the view. A getter, not a
     * field, so a million rows do not each carry it.
     * @returns 1.
     */
    get wholeScale(): number {
        return 1;
    }

    /**
     * As {@link ColumnRow.wholeScale}.
     * @returns 1.
     */
    get wholeDepthScale(): number {
        return 1;
    }

    /**
     * Nothing hangs from the row, so a frame's walk never visits it.
     * @returns False.
     */
    get walksEachFrame(): boolean {
        return false;
    }

    /**
     * The row scan tests a ray against the row's source mesh, as it does a batched `Node`'s: a row never names a
     * model, which stays on Babylon's pick.
     * @returns True.
     */
    get drawnByRowScan(): boolean {
        return true;
    }

    /**
     * What the row scan tests a ray against.
     * @returns The source mesh.
     */
    get drawnSourceMesh(): Mesh {
        return this.paintedSourceMesh;
    }

    /**
     * The row's paint draws at its source's size, so the scan scales its bound by 1.
     * @returns One on each axis.
     */
    get drawnScaling(): Readonly<Vector3> {
        return Vector3.OneReadOnly;
    }

    /**
     * Hold a row's paint.
     * @param index - The row.
     * @param paint - What the style stack resolved for it.
     * @param paintedSourceMesh - The source mesh its paint draws from.
     * @param sourcePaint - The paint that source was made for.
     */
    constructor(
        public index: number,
        public paint: NodePaint,
        readonly paintedSourceMesh: Mesh,
        readonly sourcePaint: NodePaint = paint,
    ) {}

    /**
     * Whether a paint can be drawn with no `Node`: a batch draws it, and it names no model,
     * picture or drawn label, which a `Node` loads. A group region or a shader path is the caller's to rule out.
     * @param paint - The paint.
     * @param view - The scene state it is drawn in.
     * @returns True when it can.
     */
    static drawable(paint: NodePaint, view: BatchView): boolean {
        // Asked twice for every row painted, and rows share their paint: showing a layer over 40,000 rows answered it
        // 80,000 times, about 20 ms of one frame (issue #11470). A paint is never written after it is built, and a
        // view is replaced, never changed, so one answer per paint and view holds.
        const known = drawableOf.get(paint);
        if (known?.view === view) {
            return known.drawable;
        }

        const drawable = ColumnRow.drawableNow(paint, view);
        drawableOf.set(paint, { view, drawable });
        return drawable;
    }

    /**
     * {@link ColumnRow.drawable}, worked out.
     * @param paint - The paint.
     * @param view - The scene state it is drawn in.
     * @returns True when it can.
     */
    private static drawableNow(paint: NodePaint, view: BatchView): boolean {
        const { shape, texture, label, visible } = paint.style;
        // A label hangs from a `Node` (`Node.labelTarget`): a row with no `Node` would draw none.
        // A style that hides the row is honored by a `Node` (`Node.styleHidden`), which hides its row.
        return (
            visible !== false &&
            shape?.model === undefined &&
            (texture?.image ?? "") === "" &&
            drawnText(label) === undefined &&
            // A view-sized row needs a `Node`: only a `Node` scales with the view.
            (shape?.sizeSpace ?? view.sizeSpace) === "scene" &&
            // A plain paint is the fallback past an object budget: under 3D flat lighting, which batches nothing
            // else, it is still drawn by a batch, without the outline only a `Node` draws.
            // A solid ring is drawn by a ring batch over the row's place (`NodeBatches.syncRing`), as a `Node`'s ring
            // is an instance beside its body: a select-all built a `Node` for every selected row (issue #10622).
            batchableOf({ style: withoutBatchedRing(paint.style) }, isPlainPaint(paint) ? UNLIT_VIEW : view)
        );
    }

    /**
     * The color the batch writes for the row, as `Node.drawnInstanceColor` does with no picture.
     * @returns The color, or null when no layer painted one.
     */
    get drawnInstanceColor(): Rgba | null {
        return this.paint.color;
    }

    /**
     * What the row's batch material is built from, as `Node.batchLook` keys it with no picture.
     * @returns The look, as a key.
     */
    get batchLook(): string {
        return batchLookOf(this.paint.style, false);
    }

    /**
     * Whether a batch can draw the row in a view.
     * @param view - The scene state.
     * @returns True when it can.
     */
    batchableIn(view: BatchView): boolean {
        return ColumnRow.drawable(this.paint, view);
    }

    /**
     * The row's own scale: its source mesh is built at the size its paint gives it.
     * @returns 1.
     */
    get drawnScale(): number {
        return 1;
    }

    /**
     * Its source's box half-width when the shape is round from every side, as `Node.roundRadius` measures it.
     * @returns The radius, or null when the row is not round.
     */
    get roundRadius(): number | null {
        const { boundingBox } = this.paintedSourceMesh.getBoundingInfo();
        return roundRadiusOf(this.paint.style.shape?.type, boundingBox, Vector3.OneReadOnly);
    }

    /**
     * How far its border reaches past its fill, as `Node.borderReach` measures a node's: none when it draws none.
     * @returns The ring's width.
     */
    get borderReach(): number {
        const { shape, border } = this.paint.style;
        if (border === undefined || shape?.type === undefined || shape.type === "none" || (border.opacity ?? 1) <= 0) {
            return 0;
        }

        return NodeMesh.borderFit(shape, border, NodeMesh.extentsOf(shape, Math.max(shape.size ?? 0, MIN_SIZE))).ring;
    }

    /**
     * Its source mesh's box half-size, as `Node.drawnHalfExtents` measures an unscaled node.
     * @returns The half-extents.
     */
    get drawnHalfExtents(): Readonly<{ x: number; y: number; z: number }> {
        const { extendSize } = this.paintedSourceMesh.getBoundingInfo().boundingBox;
        return halfExtentsOf(extendSize, Vector3.OneReadOnly, { x: 0, y: 0, z: 0 });
    }

    /**
     * Where its source mesh's box is centered about the row's place: off it for a shape whose box is not centered on
     * its origin (a tetrahedron is centered on its centroid), as `Node.framingBounds` counts a node's mesh box.
     * @returns The offset: the source's own box center, read-only, not a copy, as a fit asks it of every row.
     */
    get drawnBoxCenter(): Readonly<{ x: number; y: number; z: number }> {
        return this.paintedSourceMesh.getBoundingInfo().boundingBox.center;
    }

    /**
     * Its outline's box half-size: its drawn surface, out by what a border drawn in from the outline (inside or
     * centered) drew its fill in by, measured from its outline and its fill as `Node.outlineHalfExtents` measures them.
     * @returns The half-extents.
     */
    get outlineHalfExtents(): Readonly<{ x: number; y: number; z: number }> {
        const half = this.drawnHalfExtents;
        const source = this.paintedSourceMesh;
        let grow = OUTLINE_GROWTH.get(source);
        if (grow === undefined) {
            grow = { x: 0, y: 0 };
            if (this.borderReach > 0 && this.paint.style.shape !== undefined) {
                const { outline, fill } = this.borderFaces;
                const span = (points: readonly Point2[], axis: 0 | 1): number =>
                    Math.max(...points.map((pt) => pt[axis])) - Math.min(...points.map((pt) => pt[axis]));
                grow = { x: (span(outline, 0) - span(fill, 0)) / 2, y: (span(outline, 1) - span(fill, 1)) / 2 };
            }

            OUTLINE_GROWTH.set(source, grow);
        }

        return grow.x === 0 && grow.y === 0 ? half : { x: half.x + grow.x, y: half.y + grow.y, z: half.z };
    }

    /**
     * Its shape's own outline and its fill's drawn in by its border, once per source mesh.
     * @returns The two outlines.
     */
    private get borderFaces(): { outline: Point2[]; fill: Point2[] } {
        const source = this.paintedSourceMesh;
        let faces = BORDER_FACES.get(source);
        if (faces === undefined) {
            const { shape, border } = this.paint.style;
            const size = shape?.size ?? 0;
            faces = {
                outline: NodeMesh.faceOf({ shape }, size, source).outline,
                fill: NodeMesh.faceOf({ shape, border }, size, source).outline,
            };
            BORDER_FACES.set(source, faces);
        }

        return faces;
    }

    /**
     * How far past where a line leaving it in a direction crosses its drawn fill the line stops, as
     * `Node.borderReachAlong` measures a node's: a border drawn in from the outline (inside or centered) reaches less
     * than its width past the fill along a slanted side (issue #11706).
     * @param dir - The unit direction the line leaves in.
     * @returns The distance.
     */
    borderReachAlong(dir: Readonly<{ x: number; y: number; z: number }>): number {
        const reach = this.borderReach;
        const { shape, border } = this.paint.style;
        // a solid keeps its fill under the ring in 3D and draws no fill drawn in from an outline in 2D, so a `Node`
        // ends its line the whole width out, as here
        const inset =
            reach > 0 && shape?.type !== undefined && isFlatShape(shape.type)
                ? NodeMesh.borderFit(shape, border, NodeMesh.extentsOf(shape, Math.max(shape.size ?? 0, MIN_SIZE)))
                      .inset
                : 0;
        if (inset <= 0) {
            return reach;
        }

        return borderReachAlong(dir, {
            reach,
            inset,
            outline: this.reachOutline,
            drawn: this.borderFaces,
            scaling: Vector3.OneReadOnly,
            shapeType: this.shapeType,
            outlineHalf: () => this.outlineHalfExtents,
            drawnHalf: () => this.drawnHalfExtents,
        });
    }

    /**
     * The opacity its paint draws its body at, as `Node.paintedOpacity` reads a node's.
     * @returns The opacity.
     */
    get paintedOpacity(): number {
        return paintedBodyOpacity(this.paint.style);
    }

    /**
     * Its paint's shape.
     * @returns The shape's type.
     */
    get shapeType(): string | undefined {
        return this.paint.style.shape?.type;
    }

    /**
     * The outline a line ends on, as `Node.reachOutline` builds it, once per source mesh: a row has no label to fit.
     * @returns The outline, or null for a shape whose box or ellipse is its outline.
     */
    get reachOutline(): readonly (readonly [x: number, y: number])[] | null {
        const source = this.paintedSourceMesh;
        let outline = REACH_OUTLINES.get(source);
        if (outline === undefined) {
            const { shape, border } = this.paint.style;
            outline = NodeMesh.reachOutlineOf({ shape, border }, shape?.size ?? 0, source);
            REACH_OUTLINES.set(source, outline);
        }

        return outline;
    }

    /**
     * The radius around its place that holds its source mesh, as `Node.drawnBoundingRadius` measures it.
     * @returns The radius.
     */
    get drawnBoundingRadius(): number {
        return boundingRadiusOf(this.paintedSourceMesh.getBoundingInfo().boundingSphere, Vector3.OneReadOnly);
    }

    /** The row has no mesh to give up or take back. */
    drawInBatch(): void {
        // Nothing to hand over: the batch is all that draws the row.
    }
}

/** What {@link ColumnRow.drawable} answered for a paint, and in which view. */
const drawableOf = new WeakMap<NodePaint, { view: BatchView; drawable: boolean }>();

/** A row a batch can hold: a `Node`, or a row with none ({@link ColumnRow}). */
export type BatchRow = Node | ColumnRow;

/** The rows of one source mesh. */
interface RowGroup {
    readonly source: Mesh;
    readonly members: Set<BatchRow>;
    /** Members the batch cannot draw. */
    objects: number;
    /** Members with no `Node` ({@link ColumnRow}): no instance keeps the source from a prune, so the group does. */
    columns: number;
    /** The highest row seen, which must be in the table before the batch can place it. */
    highest: number;
    /** The batch family it joins once it is batched. */
    family: RowFamily | null;
    /** Its size against the family's canonical source. */
    scale: number;
    /** Where its source draws among its family's on the objects path. */
    rank: number;
    /** Drawn by the batch, its source hidden. */
    batched: boolean;
    /** The rows moved: refill. */
    stale: boolean;
    /** The source's `visibility` while it draws. */
    readonly restVisibility: number;
}

/** What a row is drawn as: its paint, and the source it draws from with the paint that made it. */
interface RowLook {
    readonly paint: NodePaint;
    readonly sourcePaint: NodePaint;
    readonly source: Mesh;
}

/**
 * Whether two paints of a row are drawn the same size and shape, as `RowTable.measure` records it.
 * @param a - One paint.
 * @param b - The other.
 * @returns True when they measure the same.
 */
function sameSize(a: RowMeasure, b: RowMeasure): boolean {
    const ah = a.drawnHalfExtents;
    const bh = b.drawnHalfExtents;
    return (
        a.drawnScale === b.drawnScale &&
        a.roundRadius === b.roundRadius &&
        a.borderReach === b.borderReach &&
        ah.x === bh.x &&
        ah.y === bh.y &&
        ah.z === bh.z
    );
}

/** What {@link NodeBatches} needs of the graph. */
export interface NodeBatchHost {
    readonly cache: MeshCache;
    readonly places: RowPlaces & {
        readonly rows: number;
        /** Each row's x, y, z and w, in the root's space. */
        readonly rowPosition: Float32Array;
        /** Counts every write that changed where or how a row is drawn (`RowTable.drawnWrites`). */
        readonly drawnWrites?: number;
        measure(row: RowMeasure): void;
        /** {@link NodeBatchHost.places}' `measure` for rows that all measure as one does, measured once. */
        measureAll?(like: RowMeasure, rows: readonly number[]): void;
    };
    /** The transform node every row is drawn inside. */
    root(): TransformNode | null;
    /** The scene state paint does not hold. */
    view(): BatchView;
    /** Every node. */
    nodes(): Iterable<Node>;
    /** The source mesh a paint draws from, for a row with no `Node`. */
    sourceOf(paint: NodePaint): Mesh;
    /** Babylon's list of active meshes no longer holds. */
    meshesChanged(): void;
    /**
     * A row drawn with no `Node` changed its drawn size or shape, which a `nodeGap` layout spaces it by and the
     * `Edge`s built at it trim their ends to.
     * @param row - The row.
     */
    resized?(row: number): void;
    /**
     * A row drawn with no `Node` is drawn from a new source of the same size and outline (a translucent one in place
     * of an opaque one): the `Edge`s built at it measure their ends again, and no layout is woken.
     * @param row - The row.
     */
    edgeEndsChanged?(row: number): void;
    /** Rows drawn with no `Node` that a new view no longer batches: each is to be painted again. */
    repaint?(rows: readonly number[]): void;
    /**
     * The ring (`node.outerBorder*`) a row drawn with no `Node` carries, as a `Node` of its paint would build it: an
     * instance of the ring's source mesh, which the batches keep hidden while a ring batch draws from that source.
     * @param row - The row.
     * @returns The instance, or null when the row draws no ring.
     */
    ringOf?(row: ColumnRow): InstancedMesh | null;
    /**
     * The border source a row drawn with no `Node` carries, the one a `Node` of its paint would draw an instance
     * of, drawn at the row's place as it is.
     * @param row - The row.
     * @returns The source, or null when it draws none.
     */
    borderOf?(row: ColumnRow): Mesh | null;
}

/** Decides which rows are batched and keeps the batches up to date, once a frame. */
export class NodeBatches {
    private readonly groups = new Map<Mesh, RowGroup>();
    private readonly families = new Map<string, RowFamily>();
    /** Families whose batch is rebuilt at this flush. */
    private readonly refills = new Set<RowFamily>();
    /**
     * The group of each member with a `Node`. A {@link ColumnRow}'s group is its source's, read
     * by {@link NodeBatches.groupOf}: no Map entry per row (about 45 bytes each at a million rows).
     */
    private readonly nodeGroups = new Map<Node, RowGroup>();
    private readonly objectRows = new Set<BatchRow>();
    /** Of the rows drawn with no `Node`, those drawn from a plain paint ({@link plainRowCount}). */
    private plainRows = 0;
    /** The rows drawn with no `Node`, by row: an array slot each, not a Map entry (G11). */
    private readonly columnRows = new RowMap<ColumnRow>();
    /** Of the rows drawn with no `Node`, each whose ring a ring batch draws, and that batch. */
    private readonly ringRows = new RowMap<NodeBatch>();
    /** The ring batches written since the last flush. */
    private readonly ringFlushes = new Set<NodeBatch>();
    /**
     * A hidden instance of each ring source a ring batch draws from, by body source and paint key, keeping the source
     * cached: null for a paint that draws no ring.
     * ponytail: kept until the batches go, one per ring look ever drawn; drop them with their body source if a graph
     * cycles through unbounded ring looks.
     */
    private readonly ringKeepers = new Map<string, InstancedMesh | null>();
    /** Counts every row a ring batch took or let go, which turns the rows again ({@link RingRows}). */
    private ringChanges = 0;
    /**
     * What each row a style hides was drawn as ({@link NodeBatches.hideRow}), read for its size when it is shown
     * again: a hidden `Node` keeps its mesh and size, so showing it is no resize, and a row shown at the same size
     * does not wake a `nodeGap` layout (issue #10730).
     */
    private readonly hiddenLooks = new RowMap<ColumnRow>();
    /** Of the rows drawn with no `Node`, each whose border a batch draws, and that batch; flushed with the rings. */
    private readonly borderRows = new RowMap<NodeBatch>();

    /**
     * Whether any row drawn with no `Node` has been painted below z-index 0, which a 2D view draws behind edges.
     * It stays set once set: while it is unset, an edge's paint reads no end's look (`UpdateManager.endBehindEdges`).
     */
    paintedBehindEdges = false;
    /** The look a row stored with no `Node` has until its first paint, and its source. */
    private storedLook: RowLook | null = null;
    /** The nodes a frame's walk still visits: every member a batch does not draw, and any with an overlay. */
    private readonly walked = new Set<Node>();
    private readonly dirty = new Set<RowGroup>();
    /**
     * Members whose mesh a consumer holds (`Node.mesh`). Each keeps its mesh, as an object row does,
     * and while its look is batched the batch draws its slot from that mesh ({@link NodeBatches.mirror}).
     */
    private readonly held = new Set<Node>();
    /** Nodes with no mesh synced to a group not batched yet: the next flush draws each (issue #10018). */
    private readonly meshless = new Set<Node>();
    private readonly stopFlush: () => void;
    private readonly stopMirror: () => void;
    private view: BatchView;

    /**
     * Start with every node of the graph.
     * @param host - The graph.
     * @param scene - The scene whose frames flush the batches.
     */
    constructor(
        private readonly host: NodeBatchHost,
        scene: Parameters<typeof batchUploadFrames.join>[0],
    ) {
        this.view = host.view();
        this.stopFlush = batchUploadFrames.join(scene, () => {
            this.flush();
        });
        // per camera, after every before-render observer has moved the meshes
        const mirror = scene.onBeforeCameraRenderObservable.add((camera) => {
            this.mirror();
            this.sortTranslucent(camera);
        });
        this.stopMirror = (): void => {
            mirror?.remove();
        };
        this.syncAll();
    }

    /**
     * The Map entries the batches hold beyond their row store and their per-look groups: every
     * entry of every other Map on the batches and on each look's batch, so a Map that grows with
     * the rows (a group or a slot per row) shows up here however it is named.
     * @returns How many.
     */
    get rowMapEntries(): number {
        const perLook = new Set<unknown>([this.groups, this.families]);
        const entries = (owner: object): number => {
            let count = 0;
            for (const value of Object.values(owner)) {
                if (value instanceof Map && !perLook.has(value)) {
                    count += value.size;
                }
            }

            return count;
        };
        let total = entries(this);
        for (const family of this.families.values()) {
            total += family.batch === null ? 0 : entries(family.batch);
        }

        return total;
    }

    /**
     * The group a row is a member of.
     * @param row - The row.
     * @returns The group, or undefined when it is in none.
     */
    private groupOf(row: BatchRow): RowGroup | undefined {
        if (!(row instanceof ColumnRow)) {
            return this.nodeGroups.get(row);
        }

        // A ColumnRow never changes source: a paint makes a new one.
        const group = this.groups.get(row.paintedSourceMesh);
        return group?.members.has(row) === true ? group : undefined;
    }

    /**
     * How many rows are in a group.
     * @returns The count.
     */
    private grouped(): number {
        let rows = this.nodeGroups.size;
        for (const group of this.groups.values()) {
            rows += group.columns;
        }

        return rows;
    }

    /**
     * The rows the batches draw.
     * @returns How many.
     */
    get batchedNodes(): number {
        let rows = 0;
        for (const group of this.groups.values()) {
            rows += group.batched ? group.members.size : 0;
        }

        // a held row keeps a mesh of its own, so it counts as an object row
        for (const node of this.held) {
            rows -= this.nodeGroups.get(node)?.batched === true ? 1 : 0;
        }

        return rows;
    }

    /**
     * Whether a batch draws this held node's slot from its mesh ({@link NodeBatches.mirror}).
     * @param node - The node.
     * @returns True when one does.
     */
    mirrors(node: Node): boolean {
        return this.held.has(node) && this.groupOf(node)?.batched === true;
    }

    /**
     * The batch mesh that draws a held node's slot from its mesh ({@link NodeBatches.mirrors}), which is what draws
     * the node on screen while its own instance's source is hidden.
     * @param node - The node.
     * @returns The batch's mesh, or null when the node's own mesh draws it.
     * @internal
     */
    mirrorMeshOf(node: Node): Mesh | null {
        return this.mirrors(node) ? (this.groupOf(node)?.family?.batch?.mesh ?? null) : null;
    }

    /**
     * Whether a batch draws this row now: a node rather than its own mesh (a held node draws its own), or a row
     * with no `Node` at all, which nothing else draws.
     * @param row - The node or the row.
     * @returns True when it does.
     */
    draws(row: BatchRow): boolean {
        return this.groupOf(row)?.batched === true && (row instanceof ColumnRow || !this.held.has(row));
    }

    /**
     * The nodes a frame's walks visit (`Node.update`, the moved-node and border checks): the object
     * rows, and batched rows with an overlay to carry. A batched row is drawn from the row table,
     * which the coordinate lane fills in one typed pass, so it needs no visit of its own.
     * @param nodes - How many nodes the graph holds.
     * @returns The nodes, or null while some node has not been placed on a path yet, when the walk
     *     has to visit every node.
     */
    roster(nodes: number): ReadonlySet<Node> | null {
        return this.grouped() === nodes ? this.walked : null;
    }

    /**
     * Put a node on the roster or take it off, by whether it still needs a frame's visit. Called
     * whenever its batch or its overlays change.
     * @param node - The node.
     */
    rewalk(node: BatchRow): void {
        if (node instanceof ColumnRow) {
            return;
        }

        if (this.nodeGroups.has(node) && node.walksEachFrame) {
            this.walked.add(node);
        } else {
            this.walked.delete(node);
        }
    }

    /**
     * Say whether a batch draws a node, and keep the roster with it.
     * @param node - The node.
     * @param source - The batch's source mesh, or null for its own mesh.
     * @param opacity - The opacity the batch draws it at.
     */
    private draw(node: BatchRow, source: Mesh | null, opacity = 1): void {
        node.drawInBatch(source, opacity);
        this.rewalk(node);
    }

    /**
     * Whether some object rows are drawn by something other than their own mesh (a shader
     * surface hides its source), so a picture of what is drawn does not show them.
     * @returns True when one is.
     */
    hiddenRows(): boolean {
        for (const group of this.groups.values()) {
            if (!group.batched && group.members.size > 0 && group.source.visibility === 0) {
                return true;
            }
        }

        return false;
    }

    /**
     * Whether a batch can draw a `Node` of this paint as it is built, with nothing that hangs from its mesh (a border,
     * a decoration, a halo): such a `Node` is built as an anchor only (`Node`'s `drawnByBatch`, issue #10018).
     * @param paint - The paint.
     * @returns True when it can.
     * @internal
     */
    drawsBuilt(paint: NodePaint): boolean {
        // a `Node`'s ring is an instance of its own beside its anchor (`Node.syncOuterBorder`)
        return batchableOf({ ...paint, style: withoutBatchedRing(paint.style) }, this.view);
    }

    /**
     * A node was painted: put it where it now belongs.
     * @param node - The node.
     */
    sync(node: BatchRow): void {
        // The paint may have moved the node to another source: ask its paint, not the batch, so a
        // batched row is not given its mesh back on every sync.
        const source = node.paintedSourceMesh as Mesh;
        const had = this.groupOf(node);
        if (had !== undefined && had.source !== source) {
            this.leave(node);
        }

        const group = this.groupOf(node) ?? this.join(node, source);
        const object = !node.batchableIn(this.view);
        const held = !object && !(node instanceof ColumnRow) && node.drawnHeld;
        if (held) {
            this.held.add(node);
        } else if (!(node instanceof ColumnRow)) {
            this.held.delete(node);
        }

        if (object !== this.objectRows.has(node)) {
            if (object) {
                this.objectRows.add(node);
                group.objects++;
            } else {
                this.objectRows.delete(node);
                group.objects--;
            }

            this.dirty.add(group);
        }

        if (group.batched && !object) {
            group.family?.batch?.put(
                node.index,
                node.drawnInstanceColor,
                group.scale * node.wholeScale,
                group.rank,
                undefined,
                group.scale * node.wholeDepthScale,
            );
            // A row the table does not hold yet keeps its mesh until the flush settles its group, and a held one for good.
            this.draw(node, !held && node.index < this.host.places.rows ? group.source : null, group.restVisibility);
            this.dirty.add(group);
        } else if (object || held || !this.waitsForFlush(node, group)) {
            this.draw(node, null);
        }

        this.syncRowRing(node, group, object);
    }

    /**
     * Leave a node built as an anchor only, for a group the flush may yet batch, to the flush: before any frame, it
     * draws the node from the batch or gives it its mesh, rather than a mesh built now for the batch to drop (#10018).
     * Its source has no instance until then, so it is kept from the mesh cache's prune, as a batched source is.
     * @param node - A batchable node, not held, in a group not batched now.
     * @param group - Its group.
     * @returns True when the flush draws it.
     */
    private waitsForFlush(node: BatchRow, group: RowGroup): boolean {
        if (node instanceof ColumnRow || node.drawnPickMesh !== null) {
            return false;
        }

        this.meshless.add(node);
        this.host.cache.batchedSources.add(group.source);
        this.dirty.add(group);
        return true;
    }

    /**
     * {@link NodeBatches.syncRing} for a row just synced: drawn while its group is batched and it is no object row.
     * @param node - The row.
     * @param group - Its group.
     * @param object - Whether the batch cannot draw it.
     */
    private syncRowRing(node: BatchRow, group: RowGroup, object: boolean): void {
        if (node instanceof ColumnRow) {
            this.syncRing(node, group.batched && !object);
        }
    }

    /**
     * Draw a row's ring from a ring batch while the row's own batch draws it, or take it down. A `Node` draws its own
     * ring (`Node.syncBorder`); a row with no `Node` has its ring drawn here, from the source a `Node`'s ring would be
     * an instance of, at the place the row table gives the row, turned and grown as that instance would be
     * (`NodeMesh.followView`, which counts the batch's rows as drawings).
     * @param row - The row.
     * @param drawn - Whether the row is drawn by its batch.
     */
    private syncRing(row: ColumnRow, drawn: boolean): void {
        const source = drawn && row.paint.style.outerBorder !== undefined ? this.ringSourceOf(row) : null;
        const { had, batch } = this.partBatch(this.ringRows, row.index, source);
        if (had !== undefined && had !== batch) {
            this.ringChanges++;
        }

        if (batch !== undefined && source !== null && had !== batch) {
            // no click selects a ring, so the node ID target leaves its batch out (#11214)
            if (!isUnpickedRowBatch(batch.mesh)) {
                batch.mesh.metadata = { ...(batch.mesh.metadata as object), rowUnpicked: true };
            }
            // unturned until the view's next pass turns it; a 2D or flat ring needs no turn
            batch.put(row.index, null);
            this.ringRows.set(row.index, batch);
            this.ringFlushes.add(batch);
            this.ringChanges++;
            this.watchRing(source, batch);
        }

        this.syncBorder(row, drawn);
    }

    /**
     * The batch that draws one part of a row (its ring, its border) from a source, after taking the row out of the
     * batch that drew that part before when it is another one, or none now.
     * @param rows - The rows whose part a batch draws, and that batch.
     * @param row - The row.
     * @param source - The part's source, or null when the row draws no such part now.
     * @returns The batch that drew the part, and the one that draws it now.
     */
    private partBatch(
        rows: RowMap<NodeBatch>,
        row: number,
        source: Mesh | null,
    ): { had: NodeBatch | undefined; batch: NodeBatch | undefined } {
        const had = rows.get(row);
        const batch =
            source === null ? undefined : this.host.cache.batchFor(source, this.host.places, this.host.root());
        if (had !== undefined && had !== batch) {
            had.free(row);
            this.ringFlushes.add(had);
            rows.delete(row);
        }
        return { had, batch };
    }

    /**
     * Draw a row's border from a border batch while the row's own batch draws it, or take it down, as
     * {@link NodeBatches.syncRing} draws its ring: from the source a `Node`'s border would be an instance of, at the
     * row's place (issue #10928).
     * @param row - The row.
     * @param drawn - Whether the row is drawn by its batch.
     */
    private syncBorder(row: ColumnRow, drawn: boolean): void {
        const source = drawn && row.paint.style.border !== undefined ? (this.host.borderOf?.(row) ?? null) : null;
        const { batch } = this.partBatch(this.borderRows, row.index, source);

        if (batch !== undefined) {
            batch.put(row.index, null);
            this.borderRows.set(row.index, batch);
            this.ringFlushes.add(batch);
        }
    }

    /**
     * The ring source a row draws its ring from, kept cached by a hidden instance of it.
     * @param row - The row.
     * @returns The source, or null when the row draws no ring.
     */
    private ringSourceOf(row: ColumnRow): Mesh | null {
        // the ring's look is no part of the mesh key (its channels are `content`)
        const key = `${String(row.paintedSourceMesh.uniqueId)}|${row.paint.meshKey}|${JSON.stringify(row.paint.style.outerBorder)}`;
        let keeper = this.ringKeepers.get(key);
        if (keeper === undefined || keeper?.isDisposed() === true) {
            keeper = this.host.ringOf?.(row) ?? null;
            keeper?.setEnabled(false);
            this.ringKeepers.set(key, keeper);
        }

        return keeper?.sourceMesh ?? null;
    }

    /**
     * Have the view's pass over a ring source (`NodeMesh.followView`) count a ring batch's rows as drawings.
     * @param source - The ring source.
     * @param batch - The ring batch drawing from it.
     */
    private watchRing(source: Mesh, batch: NodeBatch): void {
        const { places } = this.host;
        const world = (): Matrix => this.host.root()?.getWorldMatrix() ?? NO_ROOT;
        const middle = new Vector3();
        // the rows that join, leave or move turn the rows again, as does a new world
        const version = (): string =>
            `${String(places.drawnWrites ?? 0)}|${String(world().updateFlag)}|${String(this.ringChanges)}`;
        watchRingRows(source, () => ({
            get version(): string {
                return version();
            },
            forEach: (visit) => {
                const root = world();
                const scale = this.host.root()?.absoluteScaling.x ?? 1;
                const positions = places.rowPosition;
                for (const [row, drawing] of this.ringRows) {
                    const at = row * ROW_POSITION_FLOATS;
                    // a hidden row (w 0) draws nothing, as a disabled instance does not
                    if (drawing !== batch || (positions[at + 3] ?? 0) <= 0) {
                        continue;
                    }

                    Vector3.TransformCoordinatesFromFloatsToRef(
                        positions[at] ?? 0,
                        positions[at + 1] ?? 0,
                        positions[at + 2] ?? 0,
                        root,
                        middle,
                    );
                    visit(row, middle, scale);
                }
            },
            world,
            face: (row, view, turn, growth) => {
                this.faceRing(batch, row, view, turn, growth);
            },
            faced: () => {
                if (batch.flush()) {
                    this.host.meshesChanged();
                }
            },
            rebuilt: (data) => {
                if (!batch.mesh.isDisposed()) {
                    data.applyToMesh(batch.mesh, true);
                }
            },
        }));
    }

    /**
     * Draw a row's ring as a billboarded instance of it under the row's anchor would be drawn: turned by `turn` in
     * the camera's view and grown by `growth` (`faceEachNode`), then turned to face the camera, written against the
     * world the batch is drawn under.
     * @param batch - The ring batch.
     * @param row - The row.
     * @param view - The camera's view matrix.
     * @param turn - The turn in the camera's view, or null for none.
     * @param growth - How much larger the ring is drawn.
     */
    private faceRing(batch: NodeBatch, row: number, view: Matrix, turn: Quaternion | null, growth: number): void {
        const root = this.host.root()?.getWorldMatrix() ?? Matrix.IdentityReadOnly;
        root.decompose(RING_ROOT_SCALE);
        RING_GROWTH.setAll(growth);
        Matrix.ComposeToRef(RING_GROWTH, turn ?? Quaternion.Identity(), Vector3.ZeroReadOnly, RING_LOCAL);
        Matrix.ScalingToRef(RING_ROOT_SCALE.x, RING_ROOT_SCALE.y, RING_ROOT_SCALE.z, RING_WORLD);
        RING_LOCAL.multiplyToRef(RING_WORLD, RING_SCALED);
        RING_VIEW.copyFrom(view);
        if (batch.mesh.getScene().useRightHandedSystem) {
            RING_VIEW.multiplyToRef(RH_RESTORE, RING_VIEW);
        }

        RING_VIEW.setTranslationFromFloats(0, 0, 0);
        RING_VIEW.invertToRef(RING_UNVIEW);
        RING_SCALED.multiplyToRef(RING_UNVIEW, RING_LOCAL);
        // the batch's own world is the root's: undo its turn and scale, which the shader applies after the row's matrix
        RING_WORLD.copyFrom(root);
        RING_WORLD.setTranslationFromFloats(0, 0, 0);
        RING_WORLD.invertToRef(RING_UNROOT);
        RING_LOCAL.multiplyToRef(RING_UNROOT, RING_OUT);
        batch.put(row, null, 1, 0, RING_OUT.m);
    }

    /**
     * The batch mesh that draws a row's border, for a row with no `Node` whose border a batch draws: its geometry is
     * the border source's, about the row's place, in the border's material.
     * @param row - The row.
     * @returns The mesh, or null when no batch draws the row's border.
     * @internal
     */
    borderMeshOf(row: number): Mesh | null {
        return this.borderRows.get(row)?.mesh ?? null;
    }

    /**
     * Upload the ring batches written since the last flush.
     * @returns Whether one started or stopped drawing.
     */
    private flushRings(): boolean {
        let changed = false;
        for (const batch of this.ringFlushes) {
            if (!batch.mesh.isDisposed()) {
                changed = batch.flush() || changed;
            }
        }

        this.ringFlushes.clear();
        return changed;
    }

    /**
     * The view scaled a node (`Node.wholeScale`): its batched row's matrix follows.
     * @param node - The node.
     */
    rescale(node: BatchRow): void {
        const group = this.groupOf(node);
        if (group?.batched === true && !this.objectRows.has(node)) {
            group.family?.batch?.put(
                node.index,
                node.drawnInstanceColor,
                group.scale * node.wholeScale,
                group.rank,
                undefined,
                group.scale * node.wholeDepthScale,
            );
            this.dirty.add(group);
        }
    }

    /**
     * A node went away, or left this path.
     * @param node - The node.
     */
    leave(node: BatchRow): void {
        const group = this.groupOf(node);
        if (group === undefined) {
            return;
        }

        group.members.delete(node);
        if (node instanceof ColumnRow) {
            group.columns--;
            this.syncRing(node, false);
        } else {
            this.nodeGroups.delete(node);
            this.held.delete(node);
            this.meshless.delete(node);
        }

        this.draw(node, null);
        if (this.objectRows.delete(node)) {
            group.objects--;
        }

        if (group.batched) {
            group.family?.batch?.free(node.index);
        }

        // The cache prunes right after a repaint, before the next flush settles this group: a source
        // with no members left draws nothing, so let that prune dispose it.
        if (group.members.size === 0) {
            this.host.cache.batchedSources.delete(group.source);
        }

        this.dirty.add(group);
    }

    /**
     * Make the source a row stored with no `Node` first draws from, when the store takes it, as a
     * `Node` built at store time does. Babylon draws opaque meshes in the order their materials
     * were made, so a source made at the first paint would draw after every edge.
     * @param paint - The look a row has from its store to its first paint.
     */
    prepareSource(paint: NodePaint): void {
        this.storedLook = { paint, sourcePaint: paint, source: this.host.sourceOf(paint) };
    }

    /**
     * What a row with no `Node` is drawn as, for a `Node` built for it to take over: the paint whose
     * source it draws from and the paint it has now (see {@link NodeBatches.paintRow}).
     * @param index - The row.
     * @returns The two, or null when no batch draws the row.
     */
    lookOf(index: number): { sourcePaint: NodePaint; paint: NodePaint } | null {
        return this.columnRows.get(index) ?? null;
    }

    /**
     * Whether a row with no `Node` keeps the source it draws from under a new paint (see
     * {@link NodeBatches.lookOf}): a `Node` built from that source keeps its mesh under the paint,
     * and one built from a source the paint does not keep is rebuilt as soon as it is painted.
     * @param index - The row.
     * @param paint - The paint the row is about to take.
     * @returns True when it keeps it; false when it does not, or no batch draws the row.
     */
    keepsLook(index: number, paint: NodePaint): boolean {
        const row = this.columnRows.get(index);
        return row !== undefined && this.keeps({ paint: row.paint, source: row.paintedSourceMesh }, paint);
    }

    /**
     * Whether a paint keeps the source a row draws from now, as `Node.keepsMeshFor` keeps a
     * `Node`'s mesh: the same key, or a deep-equal style and color on the same shader path.
     * @param drawn - What the row is drawn as now, if anything.
     * @param paint - The new paint.
     * @returns True when it keeps it.
     */
    private keeps(drawn: Pick<RowLook, "paint" | "source"> | null, paint: NodePaint): boolean {
        return (
            drawn !== null &&
            !drawn.source.isDisposed() &&
            (drawn.paint.meshKey === paint.meshKey ||
                (shaderPartOf(drawn.paint.meshKey) === shaderPartOf(paint.meshKey) &&
                    sameDeep(drawn.paint.style, paint.style) &&
                    sameDeep(drawn.paint.color, paint.color)))
        );
    }

    /**
     * The source a paint draws from: the one the row has while the paint keeps it, as
     * `Node.keepsMeshFor` keeps a `Node`'s mesh (the same key, or a deep-equal style and color on
     * the same shader path), or else the paint's own.
     * @param drawn - What the row is drawn as now, if anything.
     * @param paint - The new paint.
     * @returns The source and the paint it was made for.
     */
    private sourceFor(drawn: RowLook | null, paint: NodePaint): { source: Mesh; sourcePaint: NodePaint } {
        if (drawn !== null && this.keeps(drawn, paint)) {
            return drawn;
        }

        // Rows share their paint, and finding a paint's source builds its cache key: one find per paint while the
        // source lives (showing a layer over 40,000 rows found it 40,000 times, about 22 ms, issue #11470).
        const known = this.sources.get(paint);
        if (known?.view === this.view && !known.source.isDisposed()) {
            return { source: known.source, sourcePaint: paint };
        }

        const source = this.host.sourceOf(paint);
        this.sources.set(paint, { view: this.view, source });
        return { source, sourcePaint: paint };
    }

    /** The source each paint drew from when last asked, and in which view ({@link NodeBatches.sourceFor}). */
    private readonly sources = new WeakMap<NodePaint, { view: BatchView; source: Mesh }>();

    /**
     * Draw a row that has no `Node` from its paint alone, in place of any paint it had.
     * @param index - The row.
     * @param paint - What the style stack resolved for it.
     * @returns False when a batch cannot draw that paint, and the row needs a `Node`: it is then
     *     not held.
     */
    paintRow(index: number, paint: NodePaint): boolean {
        const had = this.columnRows.get(index);
        if (had !== undefined && this.recolor(had, paint)) {
            return true;
        }

        const measured = had ?? this.hiddenLooks.get(index);
        this.unpaintRow(index);
        if (!ColumnRow.drawable(paint, this.view)) {
            return false;
        }

        // Kept across paints as a `Node` keeps its mesh, so a row draws from the source, and in the
        // order, the objects path's `Node` would have.
        const { source, sourcePaint } = this.sourceFor(
            had === undefined
                ? this.storedLook
                : { paint: had.paint, sourcePaint: had.sourcePaint, source: had.paintedSourceMesh },
            paint,
        );
        // A source with an object row is drawn by its own instances, and a row with no `Node` has none.
        if ((this.groups.get(source)?.objects ?? 0) > 0) {
            return false;
        }

        const row = new ColumnRow(index, paint, source, sourcePaint);
        this.columnRows.set(index, row);
        this.plainRows += isPlainPaint(paint) ? 1 : 0;
        this.paintedBehindEdges ||= (paint.style.shape?.zIndex ?? 0) < 0;
        // what a fit, an edge's trim and a layout's gap read of the row, which no `Node` measures
        this.host.places.measure(row);
        // as `Node.paintFrom` decides it: a new shape or border is a new outline (a star's, not the sphere's it was
        // painted over), even at the same size (#9872), which a `nodeGap` layout spaces by
        const effect =
            measured === undefined || !sameSize(measured, row)
                ? "resize"
                : repaintEffect(
                      {
                          shape: measured.paint.style.shape,
                          border: measured.paint.style.border,
                          opacity: measured.paintedOpacity,
                      },
                      { shape: paint.style.shape, border: paint.style.border, opacity: row.paintedOpacity },
                      sameDeep,
                  );
        if (effect === "resize") {
            // as `Node` tells the layout when it is resized: nothing else re-reads a row's size
            this.host.resized?.(index);
        } else if (effect === "edgeEnds" && had !== undefined) {
            // a translucent paint in place of an opaque one keeps the outline: only the edges measure their ends
            // again, and a settled layout is not woken (#10084, as `Node.edgeEndsChanged`, #9875)
            this.host.edgeEndsChanged?.(index);
        }

        this.sync(row);
        // a row a style hid, shown again: a new row in a batch, a few writes, as cheap a row as a hide
        if (had === undefined && measured !== undefined) {
            this.recolored++;
        }

        return true;
    }

    /**
     * How many paints {@link NodeBatches.paintRow} took as a new color alone, and how many rows a style hid
     * ({@link NodeBatches.hideRow}) or showed again. A caller painting many rows reads it to tell a repaint that is a
     * few writes a row from one that rebuilds a look or a `Node` a row.
     * @internal
     */
    recolored = 0;

    /**
     * Draw every row with no `Node` again with the paint it is drawn with, onto the sources the view makes now, after a
     * 2D/3D switch disposed the ones it was drawn from: one look at a time, each look's source found once. Handed to
     * the style painter instead, every row's paint was queued, ranked by the view, read back and checked against the
     * visibility mask one row at a time, about 55 ms of the switch's first frame at 100,000 rows (issue #11867).
     * A plain row, and a row a batch can no longer draw, is handed to the painter (`repaint`), which paints it the
     * long way.
     * @returns How many rows were drawn again here.
     * @internal
     */
    redrawOnNewSources(): number {
        const looks = new Map<NodePaint, number[]>();
        const left: number[] = [];
        for (const [index, { paint }] of this.columnRows) {
            if (isPlainPaint(paint)) {
                // painted the long way, which also offers its label to label sampling
                left.push(index);
                continue;
            }

            const rows = looks.get(paint);
            if (rows === undefined) {
                looks.set(paint, [index]);
            } else {
                rows.push(index);
            }
        }

        this.dropDisposedGroups();
        let redrawn = 0;
        const joins = new Map<Mesh, ColumnRow[][]>();
        for (const [paint, rows] of looks) {
            redrawn += this.redrawLook(paint, rows, left, joins);
        }

        // Looks that differ only in color share a source. Joined a look at a time, a group's rows were out of row
        // order whenever two looks interleave, and the refill sorted them (issue #11867).
        for (const [source, lists] of joins) {
            this.joinAll(lists.length === 1 ? lists[0] : byRow(lists), source);
        }

        if (left.length > 0) {
            this.host.repaint?.(left);
        }

        return redrawn;
    }

    /**
     * Groups whose source the cache disposed, of rows with no `Node` alone, dissolved whole, as the rows in them are
     * about to be drawn on new sources ({@link NodeBatches.redrawOnNewSources}): each row taken out of its group one
     * at a time freed a slot in a batch the cache had already disposed (issue #11867). A group with a `Node` in it is
     * left to the flush ({@link NodeBatches.forget}).
     */
    private dropDisposedGroups(): void {
        for (const group of [...this.groups.values()]) {
            if (!group.source.isDisposed() || group.members.size !== group.columns) {
                continue;
            }

            this.groups.delete(group.source);
            this.host.cache.batchedSources.delete(group.source);
            this.dirty.delete(group);
            if (group.family !== null) {
                group.family.groups.delete(group);
                this.refills.add(group.family);
            }

            for (const row of group.members) {
                this.objectRows.delete(row);
                this.syncRing(row as ColumnRow, false);
            }
        }
    }

    /**
     * Draw the rows of one look again on the source the view makes for it now: its source found, its drawing
     * checked and its rows measured once ({@link NodeBatchHost.places}' `measureAll`), and the rows joined to their
     * new group together. A row that still draws from a live source is painted as {@link NodeBatches.paintRow} paints
     * it.
     * @param paint - The look.
     * @param rows - Its rows, each drawn with no `Node` from that paint.
     * @param left - Takes the rows no batch can draw now, for the painter.
     * @param joins - Takes the rows to join a group the flush has not batched yet, by source, joined once every look
     *   is drawn.
     * @returns How many rows were drawn again.
     */
    private redrawLook(
        paint: NodePaint,
        rows: readonly number[],
        left: number[],
        joins: Map<Mesh, ColumnRow[][]>,
    ): number {
        let painted = 0;
        const was: ColumnRow[] = [];
        for (const index of rows) {
            const had = this.columnRows.get(index);
            if (had?.paintedSourceMesh.isDisposed() === true && this.groupOf(had) === undefined) {
                was.push(had);
            } else if (this.paintRow(index, paint)) {
                painted++;
            } else {
                left.push(index);
            }
        }

        if (was.length === 0) {
            return painted;
        }

        const { source, sourcePaint } = this.sourceFor(null, paint);
        if (!ColumnRow.drawable(paint, this.view) || (this.groups.get(source)?.objects ?? 0) > 0) {
            for (const row of was) {
                this.unpaintRow(row.index);
                left.push(row.index);
            }

            return painted;
        }

        const fresh = was.map((row) => new ColumnRow(row.index, paint, source, sourcePaint));
        for (const row of fresh) {
            this.hiddenLooks.delete(row.index);
            this.columnRows.set(row.index, row);
        }

        this.paintedBehindEdges ||= (paint.style.shape?.zIndex ?? 0) < 0;
        this.measureAll(fresh);
        this.tellRedrawn(was, fresh);
        if (this.groups.get(source)?.batched === true) {
            for (const row of fresh) {
                this.sync(row);
            }
        } else {
            joins.set(source, [...(joins.get(source) ?? []), fresh]);
        }

        return painted + fresh.length;
    }

    /**
     * Measure rows of one look in the row table, once for all of them where the table can.
     * @param rows - The rows, at least one.
     */
    private measureAll(rows: readonly ColumnRow[]): void {
        const { places } = this.host;
        if (places.measureAll === undefined) {
            for (const row of rows) {
                places.measure(row);
            }
        } else {
            places.measureAll(
                rows[0],
                rows.map((row) => row.index),
            );
        }
    }

    /**
     * Tell the graph of each row {@link NodeBatches.redrawLook} drew again at another size or outline, as
     * {@link NodeBatches.paintRow} tells it, the effect found once for each source the rows were drawn from.
     * @param was - The rows as they were drawn.
     * @param fresh - The same rows drawn again, in the same order, all of one look.
     */
    private tellRedrawn(was: readonly ColumnRow[], fresh: readonly ColumnRow[]): void {
        const [first] = fresh;
        const { paint } = first;
        // as `paintRow` decides it, once for each source the rows were drawn from
        const effects = new Map<Mesh, ReturnType<typeof repaintEffect> | "resize">();
        was.forEach((had, i) => {
            let effect = effects.get(had.paintedSourceMesh);
            if (effect === undefined) {
                effect = !sameSize(had, first)
                    ? "resize"
                    : repaintEffect(
                          { shape: had.paint.style.shape, border: had.paint.style.border, opacity: had.paintedOpacity },
                          { shape: paint.style.shape, border: paint.style.border, opacity: first.paintedOpacity },
                          sameDeep,
                      );
                effects.set(had.paintedSourceMesh, effect);
            }

            if (effect === "resize") {
                this.host.resized?.(fresh[i].index);
            } else if (effect === "edgeEnds") {
                this.host.edgeEndsChanged?.(fresh[i].index);
            }
        });
    }

    /**
     * {@link NodeBatches.sync} for rows with no `Node` joining a group the flush has not batched yet, together: the
     * flush settles the group and draws each from the batch.
     * @param rows - The rows, each drawable by a batch.
     * @param source - Their source.
     */
    private joinAll(rows: readonly ColumnRow[], source: Mesh): void {
        let group = this.groups.get(source);
        for (const row of rows) {
            if (group === undefined) {
                group = this.join(row, source);
            } else {
                group.members.add(row);
                group.columns++;
                group.highest = Math.max(group.highest, row.index);
            }
        }

        if (group !== undefined) {
            this.host.cache.batchedSources.add(source);
            this.dirty.add(group);
        }
    }

    /**
     * Paint a row whose new paint keeps its style object and mesh key, so only its color can differ: one write into
     * its batch's color column, uploaded once at the flush. Repainted the long way (left, rejoined, measured, synced),
     * every row of a 50,000-row recolor freed and took back its slot, and the repaint spread over a second of frames
     * (issue #11236).
     *
     * A new mesh key over a deep-equal style on the same shader path is the same look: the source the row draws from
     * is kept for it ({@link NodeBatches.keeps}), so only the color can differ. Hiding or showing a layer whose look
     * equals the default one (a size of 1 written or not) re-keys every row it covered, and each of 100,000 rows then
     * left its slot and was measured again, the repaint spread over about 30 frames, 1 s (issue #11890).
     * @param had - The row as drawn now.
     * @param paint - Its new paint.
     * @returns False when the paint changes more than the color, or the row is not drawn by a batch alone.
     */
    private recolor(had: ColumnRow, paint: NodePaint): boolean {
        const sameLook =
            had.paint.meshKey === paint.meshKey
                ? had.paint.style === paint.style
                : shaderPartOf(had.paint.meshKey) === shaderPartOf(paint.meshKey) &&
                  sameDeep(had.paint.style, paint.style);
        if (!sameLook || had.paintedSourceMesh.isDisposed() || this.objectRows.has(had)) {
            return false;
        }

        const group = this.groupOf(had);
        if (group === undefined || group.objects > 0) {
            return false;
        }

        had.paint = paint;
        this.recolored++;
        if (group.batched) {
            group.family?.batch?.put(had.index, paint.color, group.scale, group.rank);
            this.dirty.add(group);
        } else {
            this.sync(had);
        }

        return true;
    }

    /**
     * A row drawn with no `Node` went away, or is now drawn by one.
     * @param index - The row.
     */
    unpaintRow(index: number): void {
        this.hiddenLooks.delete(index);
        const row = this.columnRows.get(index);
        if (row !== undefined) {
            this.columnRows.delete(index);
            this.plainRows -= isPlainPaint(row.paint) ? 1 : 0;
            this.leave(row);
        }
    }

    /**
     * Stop drawing a row a style hides, and keep what it was drawn as: shown again at the same size, it is not
     * resized ({@link NodeBatches.paintRow}).
     * @param index - The row.
     */
    hideRow(index: number): void {
        const row = this.columnRows.get(index) ?? this.hiddenLooks.get(index);
        this.unpaintRow(index);
        if (row !== undefined) {
            this.hiddenLooks.set(index, row);
        }

        this.recolored++;
    }

    /**
     * The rows drawn with no `Node` ({@link NodeBatches.paintRow}): what a fit or a filter reaches
     * by row, since no walk of the nodes finds them.
     * @returns Their row numbers, as a fresh array that can be walked more than once.
     */
    columnRowIndices(): number[] {
        return [...this.columnRows.keys()];
    }

    /**
     * Whether a row is drawn with no `Node` ({@link NodeBatches.columnRowIndices}), without gathering every such row.
     * @param index - The row.
     * @returns True when it is.
     */
    drawsColumnRow(index: number): boolean {
        return this.columnRows.get(index) !== undefined;
    }

    /**
     * The row drawn with no `Node` at a row number, if that row is one ({@link NodeBatches.paintRow}).
     * @param index - The row.
     * @returns The row, or undefined while a `Node` draws it or nothing does.
     */
    columnRowOf(index: number): ColumnRow | undefined {
        return this.columnRows.get(index);
    }

    /**
     * The opacity a row drawn with no `Node` is drawn at, as `Node.drawnOpacity` reads a batched node's.
     * @param row - The row.
     * @returns The opacity; 1 for a row in no batch.
     */
    columnOpacityOf(row: ColumnRow): number {
        return this.groupOf(row)?.restVisibility ?? 1;
    }

    /**
     * How many rows are drawn with no `Node`: a caller with no row number yet can skip finding one at 0.
     * @returns The count.
     */
    get columnRowCount(): number {
        return this.columnRows.size;
    }

    /**
     * What a row its style hides was drawn as before it was hidden ({@link NodeBatches.hideRow}), while it has no
     * `Node`: an edge at it is measured by it, as by any row drawn with no `Node` (issue #10774).
     * @param index - The row.
     * @returns The row as it was drawn, or undefined when it is not hidden so.
     */
    hiddenRowOf(index: number): ColumnRow | undefined {
        return this.hiddenLooks.size === 0 ? undefined : this.hiddenLooks.get(index);
    }

    /**
     * How many rows its style hides are measured by what they were drawn as ({@link NodeBatches.hiddenRowOf}).
     * @returns The count.
     */
    get hiddenRowCount(): number {
        return this.hiddenLooks.size;
    }

    /**
     * How many rows are drawn from a plain paint, past `limits.objectRows` (`plainNodePaint`).
     * @returns The count.
     */
    get plainRowCount(): number {
        return this.plainRows;
    }

    /**
     * The rows drawn from a plain paint, past `limits.objectRows` (`plainNodePaint`).
     * @param labelledOnly - Only those whose own paint draws a label.
     * @returns Their row numbers.
     */
    plainRowIndices(labelledOnly = false): number[] {
        const rows: number[] = [];
        if (this.plainRows === 0) {
            return rows;
        }

        for (const [index, { paint }] of this.columnRows) {
            if (isPlainPaint(paint) && (!labelledOnly || paint.labelled === true)) {
                rows.push(index);
            }
        }

        return rows;
    }

    /**
     * A freeze moved rows: every batch refills, and each row drawn with no `Node` takes its new row
     * number, or goes when the freeze dropped it.
     * @param remap - The freeze's node remap: old row to new, INVALID_INDEX for a dropped row;
     *     null when no row moved.
     */
    rowsMoved(remap: ArrayLike<number> | null): void {
        const rows = remap === null ? [] : [...this.columnRows.values()];
        if (remap !== null) {
            this.columnRows.clear();
            // ponytail: a moved hidden row is reported resized when shown, as before; remap these if that matters
            this.hiddenLooks.clear();
            // keyed by the old rows: each stale group's settle draws them again at the new ones
            for (const [index, batch] of this.ringRows) {
                batch.free(index);
                this.ringFlushes.add(batch);
            }

            this.ringRows.clear();
            this.ringChanges++;
            for (const [index, batch] of this.borderRows) {
                batch.free(index);
                this.ringFlushes.add(batch);
            }

            this.borderRows.clear();
        }

        for (const row of rows) {
            const moved = remap?.[row.index] ?? INVALID_INDEX;
            if (moved === INVALID_INDEX) {
                this.plainRows -= isPlainPaint(row.paint) ? 1 : 0;
                this.leave(row);
            } else {
                row.index = moved;
                this.columnRows.set(moved, row);
            }
        }

        for (const group of this.groups.values()) {
            group.stale = true;
            this.dirty.add(group);
        }
    }

    /** Stop: every source draws its rows again. */
    dispose(): void {
        this.stopFlush();
        this.stopMirror();
        for (const group of this.groups.values()) {
            this.settle(group, false);
        }

        for (const family of this.families.values()) {
            this.refill(family);
        }

        this.flushRings();
        for (const keeper of this.ringKeepers.values()) {
            keeper?.dispose();
        }

        this.ringKeepers.clear();
        this.host.meshesChanged();
    }

    /**
     * Draw each held row's slot as its mesh is drawn on the objects path: its world matrix against
     * the batch, and nothing while the mesh is hidden or disabled. The row keeps its slot, so it
     * keeps its place among its look in one draw call, and the cost is a matrix per held row.
     */
    private mirror(): void {
        if (this.held.size === 0) {
            return;
        }

        const root = this.host.root();
        const toBatch = root === null ? Matrix.IdentityReadOnly : root.computeWorldMatrix().invertToRef(TO_BATCH);
        const owned = new Set<NodeBatch>();
        for (const node of this.held) {
            const group = this.nodeGroups.get(node);
            const batch = group?.batched === true ? group.family?.batch : null;
            const mesh = node.drawnPickMesh;
            if (group === undefined || batch === null || batch === undefined || mesh === null) {
                continue;
            }

            const scale = mesh.isEnabled() && mesh.isVisible ? group.scale : 0;
            Matrix.ScalingToRef(scale, scale, scale, SCALE);
            SCALE.multiplyToRef(mesh.computeWorldMatrix(), WORLD).multiplyToRef(toBatch, OWN);
            batch.own(node.index, OWN.m);
            owned.add(batch);
        }

        let changed = false;
        for (const batch of owned) {
            changed = batch.flushOwned() || changed;
        }

        if (changed) {
            this.host.meshesChanged();
        }
    }

    /**
     * Draw each translucent batch's rows back to front from the camera, as the objects path draws a
     * translucent source's instances (issue #10045).
     * ponytail: reads every translucent row's place each frame, which brings the CPU copy of a GPU
     * layout's rows up to date; sort on the card if large translucent graphs under a GPU layout get slow.
     * @param camera - The camera about to draw.
     */
    private sortTranslucent(camera: Camera): void {
        let changed = false;
        let depthOf: ((x: number, y: number, z: number) => number) | null = null;
        let places: Float32Array | null = null;
        for (const { batch } of this.families.values()) {
            if (batch === null || !batch.mesh.isEnabled(false) || !blendsRows(batch.mesh)) {
                continue;
            }

            if (depthOf === null || places === null) {
                const root = this.host.root();
                depthOf = viewDepth(camera, root === null ? null : root.computeWorldMatrix());
                places = this.host.places.rowPosition;
            }

            const [depth, at] = [depthOf, places];
            changed =
                batch.sortByDepth((row) => {
                    const base = row * ROW_POSITION_FLOATS;
                    return depth(at[base] ?? 0, at[base + 1] ?? 0, at[base + 2] ?? 0);
                }) || changed;
        }

        if (changed) {
            this.host.meshesChanged();
        }
    }

    /** Bring every batch up to date before a frame. */
    private flush(): void {
        const view = this.host.view();
        if (view.flatOutline !== this.view.flatOutline || view.sizeSpace !== this.view.sizeSpace) {
            this.view = view;
            this.syncAll();
        }

        for (const family of this.families.values()) {
            if (family.canonical.isDisposed()) {
                this.dissolve(family);
            }
        }

        const flushes = new Set<RowFamily>();
        const changed = this.settleDirty(flushes);
        for (const node of this.meshless) {
            const group = this.groupOf(node);
            if (group?.batched !== true && group?.columns === 0) {
                this.host.cache.batchedSources.delete(group.source);
            }

            if (!this.draws(node)) {
                this.draw(node, null);
            }
        }

        this.meshless.clear();
        const drained = this.drain(flushes);
        if (this.flushRings() || drained || changed) {
            this.host.meshesChanged();
        }
    }

    /**
     * Settle every dirty group, and note which families need a rebuild or only an upload.
     * @param flushes - Takes the families whose batch only uploads.
     * @returns Whether some source changed.
     */
    private settleDirty(flushes: Set<RowFamily>): boolean {
        let changed = false;
        for (const group of this.dirty) {
            if (group.source.isDisposed()) {
                this.forget(group);
                continue;
            }

            if (group.stale) {
                this.measure(group);
            }

            const batched = group.objects === 0 && group.members.size > 0 && group.highest < this.host.places.rows;
            if (group.objects > 0 && group.columns > 0) {
                this.releaseColumns(group);
            }

            if (this.settle(group, batched)) {
                changed = true;
                if (group.family !== null) {
                    this.refills.add(group.family);
                }
            } else if (group.family !== null) {
                flushes.add(group.family);
            }
        }

        this.dirty.clear();
        return changed;
    }

    /**
     * Give each row with no `Node` in a group that an object row keeps off the batch to its paint
     * again, which builds it a `Node`: the group's source draws its rows as instances then, and such
     * a row has none, so it would be drawn by nothing (issue #9226).
     * ponytail: builds a `Node` per row of the source, which at a million rows of one look is a
     * million `Node`s; draw the object row from a source of its own if selecting there gets slow.
     * @param group - The group.
     */
    private releaseColumns(group: RowGroup): void {
        const rows: number[] = [];
        for (const row of [...group.members]) {
            if (row instanceof ColumnRow) {
                this.unpaintRow(row.index);
                rows.push(row.index);
            }
        }

        this.host.repaint?.(rows);
    }

    /**
     * Rebuild the families that need it and upload the rest.
     * @param flushes - The families whose batch only uploads.
     * @returns Whether some batch started or stopped drawing.
     */
    private drain(flushes: Set<RowFamily>): boolean {
        let changed = false;
        for (const family of this.refills) {
            changed = this.refill(family) || changed;
        }

        for (const family of flushes) {
            if (!this.refills.has(family)) {
                changed = (family.batch?.flush() ?? false) || changed;
            }
        }

        this.refills.clear();
        return changed;
    }

    /**
     * Find a group's highest row. Not at the freeze: a node it removed has lost its row by then,
     * and stays a member until it disposes.
     * @param group - The group.
     */
    private measure(group: RowGroup): void {
        group.highest = -1;
        for (const node of group.members) {
            group.highest = Math.max(group.highest, node.index);
        }
    }

    private syncAll(): void {
        for (const node of this.host.nodes()) {
            this.sync(node);
        }

        // A view that no longer batches a row drops it, and its paint again gets it a `Node`, or a plain
        // paint past `limits.objectRows`: dropped and not painted, it drew nothing.
        const dropped: number[] = [];
        for (const row of [...this.columnRows.values()]) {
            if (!row.batchableIn(this.view)) {
                this.unpaintRow(row.index);
                dropped.push(row.index);
            } else {
                this.sync(row);
            }
        }

        if (dropped.length > 0) {
            this.host.repaint?.(dropped);
        }
    }

    private join(node: BatchRow, source: Mesh): RowGroup {
        let group = this.groups.get(source);
        if (group === undefined) {
            group = {
                source,
                members: new Set(),
                objects: 0,
                columns: 0,
                highest: -1,
                family: null,
                scale: 1,
                rank: 0,
                batched: false,
                stale: false,
                restVisibility: source.visibility,
            };
            this.groups.set(source, group);
        }

        group.members.add(node);
        if (node instanceof ColumnRow) {
            group.columns++;
            this.host.cache.batchedSources.add(source);
        } else {
            this.nodeGroups.set(node, group);
        }

        group.highest = Math.max(group.highest, node.index);
        this.dirty.add(group);
        return group;
    }

    /**
     * Put a group on the batch or back on its source.
     * @param group - The group.
     * @param batched - Which.
     * @returns Whether its source changed.
     */
    private settle(group: RowGroup, batched: boolean): boolean {
        if (batched === group.batched && !group.stale) {
            return false;
        }

        group.stale = false;
        if (batched) {
            this.joinFamily(group);
            this.host.cache.batchedSources.add(group.source);
        } else if (group.columns === 0) {
            this.host.cache.batchedSources.delete(group.source);
        }

        group.batched = batched;
        // Each member trades its mesh for an anchor, or back: together, or it costs the scene's size each (#3247).
        // A row with no `Node` has no scene node to hand over, only a halo or border to draw or take down: handed over
        // one at a time with the `Node`s, 100,000 of them cost a 2D/3D switch about 8 ms (issue #11867).
        const nodes: Node[] = [];
        for (const member of group.members) {
            if (member instanceof ColumnRow) {
                this.syncRing(member, batched && !this.objectRows.has(member));
            } else {
                nodes.push(member);
            }
        }

        const source = batched ? group.source : null;
        handOverTogether(group.source.getScene(), this.host.root(), nodes, (node) => {
            this.draw(node, this.held.has(node) ? null : source, group.restVisibility);
        });

        group.source.visibility = batched ? 0 : group.restVisibility;
        return true;
    }

    /**
     * Put a group in the family of its shape and look, or start one, by its geometry.
     * @param group - The group, with at least one member.
     */
    private joinFamily(group: RowGroup): void {
        if (group.family !== null) {
            return;
        }

        const { source } = group;
        const [first] = group.members;
        const look = [
            first?.batchLook ?? "",
            source.getTotalVertices(),
            source.getTotalIndices(),
            source.renderingGroupId,
            source.sideOrientation,
            source.hasVertexAlpha,
            source.useVertexColors,
        ].join("|");
        // A translucent look keeps a batch per source: Babylon blends translucent sources one after
        // another by `alphaIndex`, and one batch across sizes would draw them in row order.
        const shared = group.restVisibility < 1 ? undefined : this.families.get(look);
        const scale = shared === undefined ? 1 : scaleAgainst(source, shared.canonical);
        // ponytail: a source whose geometry is no scale of the canonical one gets a family of its own.
        const alone =
            scale === null ||
            group.restVisibility < 1 ||
            (shared !== undefined && this.splitsDrawOrder(shared, source));
        const key = alone ? `${look}#${String(source.uniqueId)}` : look;
        let family = this.families.get(key);
        if (family === undefined) {
            family = { key, canonical: source, groups: new Set(), batch: null };
            this.families.set(key, family);
        }

        group.family = family;
        group.scale = alone ? 1 : (scale ?? 1);
        family.groups.add(group);
    }

    /**
     * Whether a source joining a family would interleave it with another opaque family in the
     * objects path's draw order. One batch draws its rows together, so a depth tie between a row
     * of the family and a row of a source drawn between two of its own would go the other way.
     * ponytail: compares every source of every family, O(sources) a join; a sorted index of
     * sources if looks with thousands of sizes appear.
     * @param family - The family.
     * @param source - The joining source.
     * @returns Whether it would.
     */
    private splitsDrawOrder(family: RowFamily, source: Mesh): boolean {
        const [low, high] = drawSpan(source, [family.canonical, ...[...family.groups].map((member) => member.source)]);
        // A border's ring draws between its look's fill and the next look's on the objects path (a `Node` builds its
        // ring right after its fill, as `NodeBatches.host.sourceOf` does a row's): one batch of both fills would draw
        // the second under the ring (issue #10928).
        for (const ring of this.host.cache.meshCacheMap.values()) {
            if (ring.name === "node-border" && drawsBetween(low, ring, high)) {
                return true;
            }
        }

        for (const other of this.families.values()) {
            const [head, ...rest] = [...other.groups]
                .filter((member) => member.restVisibility >= 1)
                .map((member) => member.source);
            if (other === family || head === undefined) {
                continue;
            }

            const sources = [head, ...rest];
            const [otherLow, otherHigh] = drawSpan(head, rest);
            if (drawsBetween(otherLow, source, otherHigh) || sources.some((one) => drawsBetween(low, one, high))) {
                return true;
            }
        }

        return false;
    }

    /**
     * Rebuild a family's batch from every batched row of its groups, a source's rows after the
     * rows of every source the objects path draws before it, each source's in row order: the rows are put a source at
     * a time in draw order, and a source's rows are sorted only when they joined out of row order. Gathered into one
     * list of every row and sorted, a refill of 100,000 rows built an object per row and sorted them all (issue
     * #11867).
     * @param family - The family.
     * @returns Whether the batch started or stopped drawing.
     */
    private refill(family: RowFamily): boolean {
        family.batch?.clear();
        const groups = [...family.groups].sort(drawsBefore);
        let rows = 0;
        let restVisibility = 1;
        groups.forEach((group, rank) => {
            group.rank = rank;
            if (group.batched) {
                // A look's opacity is its source's visibility, which a batched source gives up for 0.
                ({ restVisibility } = group);
                rows += group.members.size;
            }
        });

        if (rows > 0) {
            const batch = (family.batch ??= this.host.cache.batchFor(
                family.canonical,
                this.host.places,
                this.host.root(),
            ));
            batch.mesh.visibility = restVisibility;
            batch.reserve(rows);
            for (const group of groups) {
                if (!group.batched) {
                    continue;
                }

                putGroup(batch, group);
            }
        }

        return family.batch?.flush() ?? false;
    }

    /**
     * The cache disposed a family's canonical source, and its batch with it: every group finds a
     * family again at this flush.
     * @param family - The family.
     */
    private dissolve(family: RowFamily): void {
        this.families.delete(family.key);
        this.refills.delete(family);
        for (const group of family.groups) {
            group.family = null;
            group.stale = true;
            this.dirty.add(group);
        }
    }

    /**
     * The cache disposed a source: its nodes are about to be painted onto a new one.
     * @param group - The group.
     */
    private forget(group: RowGroup): void {
        this.groups.delete(group.source);
        this.host.cache.batchedSources.delete(group.source);
        for (const node of group.members) {
            this.draw(node, null);
            this.objectRows.delete(node);
            if (node instanceof ColumnRow) {
                // ponytail: its source is gone, so the row draws nothing until it is painted again.
                this.syncRing(node, false);
                this.columnRows.delete(node.index);
                this.plainRows -= isPlainPaint(node.paint) ? 1 : 0;
            } else {
                this.nodeGroups.delete(node);
            }
        }

        if (group.family !== null) {
            group.family.groups.delete(group);
            this.refills.add(group.family);
        }
    }
}
