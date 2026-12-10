/// <reference types="@webgpu/types" />
/**
 * @file The drawn place and size of every row of one graph, as float textures a shader can read
 * and as a CPU table picking can walk (design/rendering/row-renderer.md 4.1).
 *
 * A row is the node's index in the snapshot. Node batches draw from these tables. They are built
 * only when something opens them (`Graph.openRowTable`), so a graph on the `"objects"` path pays
 * one null check per move.
 */

import type { AbstractEngine, ThinEngine } from "@babylonjs/core";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { INVALID_INDEX, type U32 } from "@graphty/graph-format";

import type { ElementPositions } from "../data/positions";
import type { Xyz } from "../meshes/edgeRoute";
import {
    ROW_EXTENT_ELLIPSE,
    ROW_EXTENT_HIDDEN_PLACED,
    ROW_EXTENT_ROUND,
    ROW_EXTENT_SCREEN_BORDER,
    ROW_EXTENT_SEEN_THROUGH,
} from "../meshes/edgeTrim";
import { batchUploadFrames } from "../meshes/FrameRoster";
import type { Node } from "../Node";
import type { GraphSceneMetadata } from "../types/sceneMetadata";
import type { GpuBufferHandle, GpuDeviceHandle } from "./gpuHandles";
import { NodeMoveLog } from "./NodeMoveLog";

/** Texels across both textures: a shader reads texel `i` at `(i % 1024, i / 1024)`. */
const ROW_TEXTURE_WIDTH = 1024;

const FLOATS_PER_TEXEL = 4;
/** `rowPosition` and `rowBounds`: x, y, z and w; x, y, z and radius times w. */
const POSITION_FLOATS = 4;
/**
 * `rowExtent`, three texels a row: scale, round radius, border reach, flags; half extents and
 * bounding radius; outline half extents and the row's reach outline in `rowOutline` (its first side
 * times 1024 plus its count of sides, 0 for none).
 */
export const EXTENT_FLOATS = 12;
const EXTENT_BOUNDING_RADIUS = 7;

/** `rowOutline`: one side a texel, its start x and y and its end x and y. */
const OUTLINE_FLOATS = 4;
/** Sides one reach outline may hold in `rowExtent`'s code; past it the row ends a line at its box. */
const OUTLINE_MOST_SIDES = 1023;
/** Sides `rowOutline` may hold before a float can no longer name the first one exactly. */
const OUTLINE_TABLE_SIDES = 16384;

/** Drawn somewhere other than its lane row (a drag, a transition, a group), so a repack leaves it. */
const HELD = 1;
/** Filtered out, hidden by a style or removed: w stays 0. */
const HIDDEN = 2;
/** Shrunk by a particle transition: a repack keeps its w, and paint measures it once it is whole. */
const SHRUNK = 4;
/** Measured at least once since it took this row. */
const KNOWN = 8;

/** What {@link RowTable.measure} reads of a row: a `Node`, or a row drawn with no `Node` (`ColumnRow`). */
export interface RowMeasure {
    readonly index: number;
    readonly drawnScale: number;
    readonly roundRadius: number | null;
    readonly borderReach: number;
    /** Whether its border is drawn in screen pixels, so {@link RowMeasure.borderReach} changes with the zoom. */
    readonly screenBorder?: boolean;
    readonly drawnHalfExtents: Readonly<{ x: number; y: number; z: number }>;
    readonly drawnBoundingRadius: number;
    readonly outlineHalfExtents: Readonly<{ x: number; y: number; z: number }>;
    /** The opacity its style draws its body at. */
    readonly paintedOpacity: number;
    /** Its shape. */
    readonly shapeType?: string | undefined;
    /** A flat shape's outline in units of its box's half size, or null (`surfaceReach`). */
    readonly reachOutline: readonly (readonly [x: number, y: number])[] | null;
    /** How far past its fill a line leaving it in a unit direction stops, at its border's outer edge. */
    borderReachAlong(dir: Readonly<{ x: number; y: number; z: number }>): number;
}

/** What {@link RowTable.extentOf} reads. */
/** Where a layout on the drawing device fills `rowPosition` (design/rendering/row-renderer.md 4.5). */
export interface DrawnTarget {
    readonly table: RowTable;
    /**
     * The device the texture lives on when the layout shares it, so a landing is copied on the card; null when
     * the renderer draws elsewhere (WebGL, or WebGPU on its own device), so a landing's drawn rows come back in
     * the batch's readback and go up as they came ({@link RowTable.uploadLanded}).
     */
    readonly device: GpuDeviceHandle | null;
    /** A layout transition is drawing rows off their lanes: landings go up by upload, not by copy. */
    readonly suspended?: boolean;
}

export interface RowExtent {
    /** The node's own scale, the same on every axis: a stretched node (a group, a model) is no batch's. */
    scale: number;
    /** Its radius when it is round, else null. */
    round: number | null;
    /** How far its surface reaches along each axis. */
    half: Xyz;
    /**
     * How far its border reaches past its surface as layout counts it (`Node.layoutRadius`): 0 for a border drawn in
     * screen pixels, whose reach changes with the zoom.
     */
    border: number;
}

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

/** One float texture and the CPU copy it is uploaded from. */
class RowTexture {
    floats: Float32Array<ArrayBuffer>;
    texture: RawTexture;
    /** First and last dirty rows; `first > last` when nothing waits to go up. */
    private first = Number.POSITIVE_INFINITY;
    private last = -1;

    constructor(
        private readonly scene: Scene,
        private readonly floatsPerRow: number,
        capacity: number,
    ) {
        this.floats = new Float32Array(this.lineFloats(capacity));
        this.texture = this.build();
    }

    /**
     * The floats of a whole number of texture lines.
     * @param rows - The rows they must hold.
     * @returns The floats.
     */
    private lineFloats(rows: number): number {
        const line = ROW_TEXTURE_WIDTH * FLOATS_PER_TEXEL;
        return Math.max(1, Math.ceil((rows * this.floatsPerRow) / line)) * line;
    }

    private build(): RawTexture {
        return RawTexture.CreateRGBATexture(
            this.floats,
            ROW_TEXTURE_WIDTH,
            this.floats.length / FLOATS_PER_TEXEL / ROW_TEXTURE_WIDTH,
            this.scene,
            false,
            false,
            Constants.TEXTURE_NEAREST_SAMPLINGMODE,
            Constants.TEXTURETYPE_FLOAT,
        );
    }

    /**
     * Take the rows to their new places and make room for `capacity`, in a new texture when the
     * old one is too small.
     * @param remap - Old row to new row, or null when no row moved.
     * @param capacity - The rows to hold.
     */
    follow(remap: U32 | null, capacity: number): void {
        const length = this.lineFloats(capacity);
        const grown = length > this.floats.length;
        if (remap !== null || grown) {
            const next = new Float32Array(Math.max(length, this.floats.length));
            moveRows(this.floats, next, this.floatsPerRow, remap);
            this.floats = next;
        }

        if (grown) {
            this.texture.dispose();
            this.texture = this.build();
        }
    }

    /**
     * Whether rows wait to go up.
     * @returns True when a row was touched since the last upload.
     */
    get dirty(): boolean {
        return this.first <= this.last;
    }

    /**
     * The rows the next {@link RowTexture.upload} sends: every row of each whole texture line it sends.
     * @returns The first row and one past the last, equal when nothing waits to go up.
     */
    dirtyRows(): [number, number] {
        if (this.first > this.last) {
            return [0, 0];
        }

        const lineRows = (ROW_TEXTURE_WIDTH * FLOATS_PER_TEXEL) / this.floatsPerRow;
        return [Math.floor(this.first / lineRows) * lineRows, (Math.floor(this.last / lineRows) + 1) * lineRows];
    }

    touch(first: number, last = first): void {
        this.first = Math.min(this.first, first);
        this.last = Math.max(this.last, last);
    }

    /**
     * Send what changed, in whole texture lines.
     * @param whole - Send everything: the texture came back empty.
     * @returns The bytes sent.
     */
    /** Forget what changed: the card already has it. */
    clean(): void {
        this.first = Number.POSITIVE_INFINITY;
        this.last = -1;
    }

    /**
     * Send the first `rows` rows from `from`, laid out as `floats` is, without touching `floats`.
     * @param from - The rows, `floatsPerRow` floats each.
     * @param rows - Rows to send.
     * @returns The bytes sent, 0 when the texture is not on the card yet.
     */
    uploadFrom(from: Float32Array, rows: number): number {
        const internal = this.texture.getInternalTexture();
        if (internal === null || rows <= 0) {
            return 0;
        }

        const lineFloats = ROW_TEXTURE_WIDTH * FLOATS_PER_TEXEL;
        const lineRows = lineFloats / this.floatsPerRow;
        const lines = Math.floor(rows / lineRows);
        const rest = rows % lineRows;
        const engine = this.scene.getEngine() as AbstractEngine & Pick<ThinEngine, "updateTextureData">;
        if (lines > 0) {
            engine.updateTextureData(internal, from.subarray(0, lines * lineFloats), 0, 0, ROW_TEXTURE_WIDTH, lines);
        }

        if (rest > 0) {
            const start = lines * lineFloats;
            const texels = (rest * this.floatsPerRow) / FLOATS_PER_TEXEL;
            engine.updateTextureData(
                internal,
                from.subarray(start, start + rest * this.floatsPerRow),
                0,
                lines,
                texels,
                1,
            );
        }

        return rows * this.floatsPerRow * 4;
    }

    upload(whole: boolean): number {
        const lineFloats = ROW_TEXTURE_WIDTH * FLOATS_PER_TEXEL;
        const firstLine = whole ? 0 : Math.floor((this.first * this.floatsPerRow) / lineFloats);
        const endLine = whole
            ? this.floats.length / lineFloats
            : Math.floor(((this.last + 1) * this.floatsPerRow - 1) / lineFloats) + 1;
        const internal = this.texture.getInternalTexture();
        const dirty = whole || this.first <= this.last;
        this.first = Number.POSITIVE_INFINITY;
        this.last = -1;
        if (!dirty || internal === null) {
            return 0;
        }

        const bytes = this.floats.subarray(firstLine * lineFloats, endLine * lineFloats);
        // Both engines have it; AbstractEngine does not declare it.
        const engine = this.scene.getEngine() as AbstractEngine & Pick<ThinEngine, "updateTextureData">;
        engine.updateTextureData(internal, bytes, 0, firstLine, ROW_TEXTURE_WIDTH, endLine - firstLine);
        return bytes.byteLength;
    }
}

/**
 * Copy rows to their new places.
 * @param from - The rows.
 * @param to - Where they go, zeroed.
 * @param perRow - Values a row.
 * @param remap - Old row to new row or INVALID_INDEX, or null to keep every row where it is.
 */
/** How many turned rows {@link RowTable.takeTurned} lists before it says "every row". */
const MAX_TURNED = 4096;

/**
 * Renumber the turned rows through a freeze's remap, dropping removed ones.
 * @param turned - The rows, or null for every row.
 * @param remap - The remap, or null when no row moved.
 * @returns The renumbered rows.
 */
function followTurned(turned: Set<number> | null, remap: U32 | null): Set<number> | null {
    if (turned === null || remap === null || turned.size === 0) {
        return turned;
    }

    const moved = new Set<number>();
    for (const row of turned) {
        const to = remap[row] ?? INVALID_INDEX;
        if (to !== INVALID_INDEX) {
            moved.add(to);
        }
    }

    return moved;
}

function moveRows(
    from: Float64Array | Float32Array | Uint8Array,
    to: Float64Array | Float32Array | Uint8Array,
    perRow: number,
    remap: U32 | null,
): void {
    if (remap === null) {
        to.set(from);
        return;
    }

    const rows = Math.min(remap.length, from.length / perRow);
    for (let row = 0; row < rows; row++) {
        const moved = remap[row] ?? INVALID_INDEX;
        if (moved !== INVALID_INDEX) {
            for (let i = 0; i < perRow; i++) {
                to[moved * perRow + i] = from[row * perRow + i] ?? 0;
            }
        }
    }
}

/** The extent flags a head pulled from the row table reads: round, and a border in scene units (`RowTable.isRound`). */
const HEAD_FLAGS = ROW_EXTENT_ROUND | ROW_EXTENT_SCREEN_BORDER;

/**
 * The extent flags whose change asks for the lines pulled onto a row to be checked again ({@link RowTable.roundWrites}):
 * a head's, and whether the row is seen through, which a straight line drawn from a curve batch does not follow
 * (`EdgeRowLines.rowsOffEnds`).
 */
const TURN_FLAGS = HEAD_FLAGS | ROW_EXTENT_SEEN_THROUGH;

/**
 * The row tables of one graph. `rowPosition` holds what is drawn, which is usually the lane row
 * (z = 0 in 2D) and is otherwise whatever the mesh funnel last said: every other drawn place (a
 * drag, a transition, a group's set-back) reaches a row through {@link RowTable.place}, which
 * keeps it out of the repack until the mesh and the lane agree again.
 */
export class RowTable {
    /** Rows in the tables: the lane's count at the last freeze. */
    rows = 0;
    /** Calls that sent a texture to the card. */
    uploads = 0;
    /** Bytes those calls sent. */
    uploadedBytes = 0;
    /**
     * Counts every write that can move a row: a repack from the lane, a placed row, a freeze or a
     * clear. Unchanged, no row is drawn anywhere new, so a walk of the drawn positions skips the rows.
     */
    moves = 0;
    /** What the edge walk reads to learn which rows were drawn somewhere new since it last read (issue #10871). */
    readonly moveLog = new NodeMoveLog();
    /** The lane's `relocations` when the table last followed it; see {@link RowTable.logLaneMoves}. */
    private laneRelocations = -1;
    /** The lane's `changes` when the table last logged its rows; see {@link RowTable.logLaneMoves}. */
    private laneLogged = -1;
    /**
     * The float64 place of each row held off its lane, three a row ({@link RowTable.restingPlaceOf}); null until a row
     * is first held, so a table whose rows all stand on their lane keeps none.
     */
    private heldExact: Float64Array | null = null;
    /** Whether the repack under way wrote a row a value it did not hold. */
    private repackChanged = false;
    /**
     * Counts every write that changed where or how a row is drawn: a row's place or w (a hide, a shrink), its extent
     * (its scale, radius, border or shape), a landing put on the card, a freeze or a clear. A write of the value a row
     * already holds is not counted, so a move held at its pose, which writes every row with the same value each frame,
     * leaves the rows at rest. Unchanged, what was placed from the rows at rest still stands (`restPlacement.ts`).
     */
    drawnWrites = 0;

    /**
     * Counts every row whose outline turned round or stopped being round, whose border turned to or from screen
     * pixels, or which turned seen through or opaque: a head pulled from the row table stands only on round rows, and
     * a straight line in a curve batch only between opaque ones (`EdgeRowLines`), so a change asks for the edges on it
     * to be painted again.
     */
    roundWrites = 0;

    /**
     * The node rows counted in {@link roundWrites} since {@link RowTable.takeTurned}, or null for "every row": past
     * {@link MAX_TURNED} of them, or after the dataset was cleared.
     */
    private turned: Set<number> | null = new Set();

    /**
     * The node rows whose outline turned since the last call ({@link roundWrites}), which the edges pulled onto them
     * are checked against again.
     * @returns The rows, or null for every row.
     */
    takeTurned(): ReadonlySet<number> | null {
        const { turned } = this;
        this.turned = new Set();
        return turned;
    }

    /**
     * Keep a row held off its lane at its float64 place ({@link heldExact}), counting a move of it in
     * {@link drawnWrites} even below a float32 step: the CPU stands its pieces there at rest.
     * @param row - The row.
     * @param x - Its x.
     * @param y - Its y.
     * @param z - Its z.
     */
    private holdExact(row: number, x: number, y: number, z: number): void {
        const rows = this.positions.floats.length / POSITION_FLOATS;
        if (this.heldExact === null || this.heldExact.length < rows * 3) {
            const grown = new Float64Array(rows * 3);
            grown.set(this.heldExact ?? []);
            this.heldExact = grown;
        }

        const exact = this.heldExact;
        if (exact[row * 3] !== x || exact[row * 3 + 1] !== y || exact[row * 3 + 2] !== z) {
            // the place the CPU stands it at rest moved, if by less than a float32 step
            this.drawnWrites++;
        }

        exact[row * 3] = x;
        exact[row * 3 + 1] = y;
        exact[row * 3 + 2] = z;
    }

    /** Calls that sent the `rowPosition` texture to the card. */
    positionUploads = 0;
    /** Landings sent to the `rowPosition` texture as the layout's readback brought them, with no row written. */
    landedUploads = 0;
    /** Landings copied into the `rowPosition` texture on the card, with no upload. */
    copies = 0;
    /**
     * Told of every row written other than by a repack from the lane, while a layout fills the
     * `rowPosition` texture on the card: it keeps the layout's copy of those rows the same. Rows are
     * told at {@link RowTable.tellMirror}, each run of consecutive rows in one call with its stride-4
     * rows (x, y, z, w), so a layer shown at 10,000 rows is a few writes to the ring, not 10,000 each
     * (issue #10323).
     */
    drawnMirror: ((first: number, rows: Float32Array) => void) | null = null;
    /** Calls to {@link RowTable.drawnMirror}: one a run of consecutive rows told together. */
    mirrorRuns = 0;
    /** Rows written since the last {@link RowTable.tellMirror}, to tell the mirror then. */
    private readonly mirrorRows = new Set<number>();

    /**
     * Rows brought to a publish the lane owes one at a time, for the texture lines a frame sends while
     * the rest stay owed (`catchUpLines`): what a few rows drawn from the CPU cost per landing.
     */
    owedRowsCaughtUp = 0;
    /**
     * Rows told to a layout's ring ({@link RowTable.drawnMirror}): each is sent again over the landings
     * of the batches in flight when it was told, so a test of what a landing costs waits for them to stop.
     */
    rowsTold = 0;
    /** Rows {@link RowTable.flush} copied from the lane: CPU rows a frame touched. */
    repackedRows = 0;
    /**
     * Counts every write that can change which rows keep their own place ({@link RowTable.keepsOwnRow}):
     * unchanged, a layout skips the walk that finds them.
     */
    ownRowWrites = 0;

    /** x, y, z and bounding radius times w, so radius 0 means hidden. */
    private bounds: Float32Array<ArrayBuffer>;
    private readonly positions: RowTexture;
    private readonly extents: RowTexture;
    /** Every reach outline a row has named, one side a texel: rows of one shape share theirs. */
    private readonly outlines: RowTexture;
    /** Each outline's code in `rowExtent`, by its points. */
    private readonly outlineCodes = new Map<string, number>();
    /** The same, by the array a row handed in, so a row measured again joins no string. */
    private readonly outlineArrays = new WeakMap<object, number>();
    /** Sides written to {@link RowTable.outlines}. */
    private outlineSides = 0;
    private flags: Uint8Array<ArrayBuffer>;
    private laneChanges = -1;
    /** The lane's `changes` at a freeze that moved no row ({@link RowTable.replaced}), or -1. */
    private keptChanges = -1;
    /** How many of the first {@link RowTable.rows} rows are hidden. */
    private hiddenCount = 0;
    /** The widest half extent {@link RowTable.measure} has written since the last clear. */
    private widest = 0;
    /**
     * The lane's `changes` when a landing was last copied to the card, or -1: a repack of exactly
     * that lane sends no row, and a lane written since (a settle copies the owed landing again just
     * before the write that asked for it) sends every row.
     */
    private copiedAt = -1;
    private twoD = false;
    private readonly laneRow = { x: 0, y: 0, z: 0 };
    private readonly stopFlush: () => void;

    /**
     * Start with no rows: {@link RowTable.replaced} brings them in.
     * @param scene - The scene whose frames upload the tables.
     * @param lane - The coordinate lane, asked each time: a cleared graph has a new one.
     */
    constructor(
        private readonly scene: Scene,
        private readonly lane: () => ElementPositions,
    ) {
        const { capacity } = lane();
        this.positions = new RowTexture(scene, POSITION_FLOATS, capacity);
        this.extents = new RowTexture(scene, EXTENT_FLOATS, capacity);
        this.outlines = new RowTexture(scene, OUTLINE_FLOATS, 1);
        this.bounds = new Float32Array(this.positions.floats.length);
        this.flags = new Uint8Array(this.positions.floats.length / POSITION_FLOATS);
        this.stopFlush = batchUploadFrames.join(scene, () => {
            this.flush();
        });
    }

    /**
     * How many rows are filtered out, hidden by a style or dropped, kept as rows change rather than counted.
     * @returns The count.
     */
    get hiddenRows(): number {
        return this.hiddenCount;
    }

    /**
     * What a measure of the rows reads, as values that move whenever it would read something else: the lane and its
     * generation (where each row is laid out), {@link drawnWrites} (a row's place, size, shape or w), the rows, how
     * many are hidden, and the view. Equal to an earlier answer, a box measured then over the rows still stands.
     * @returns The values.
     */
    measuredState(): readonly unknown[] {
        const lane = this.lane();
        return [lane, lane.generation, this.drawnWrites, this.rows, this.hiddenCount, this.twoD];
    }

    /**
     * At least the widest half extent of any row, on any axis: what a box around the rows' centers
     * grows by to hold the rows. It never shrinks until the dataset is cleared, so it may be wider.
     * @returns The half extent.
     */
    get widestHalf(): number {
        return this.widest;
    }

    /**
     * {@link RowTable.moves} once the CPU copy is up to what the layout last published.
     * @returns The count.
     */
    settledMoves(): number {
        this.catchUp();
        return this.moves;
    }

    /**
     * The CPU copy of `rowPosition`: x, y, z and w, a multiplier on the row's size.
     * @returns The array.
     */
    get rowPosition(): Float32Array<ArrayBuffer> {
        this.catchUp();
        return this.positions.floats;
    }

    /**
     * The `rowBounds` table: x, y, z and bounding radius times w, so radius 0 means hidden.
     * @returns The array.
     */
    get rowBounds(): Float32Array<ArrayBuffer> {
        this.catchUp();
        return this.bounds;
    }

    /** {@link RowTable.scanBounds} read ahead of a publish the lane owes, and what it was read at. */
    private ahead: Float32Array<ArrayBuffer> | null = null;
    /** The lane's generation, the table's `drawnWrites`, its rows and the view when {@link ahead} was read. */
    private readonly aheadAt = [-1, -1, -1, -1];
    /**
     * {@link RowTable.rowBounds} as they stand once the publish the lane owes is written, read without writing it:
     * what the pick scan walks over every row (a hover under a still pointer, a click). Bringing every row up to a
     * running layout's owed landing for that walk wrote the whole publish (about 55 ms at 100,000 rows) and repacked
     * every row (about 22 ms), every third frame of a running layout under a still pointer, undoing the owed publish
     * (issue #11867). Read once per lane generation and table write; the table's own rows are left as they were.
     * @returns The bounds, four floats a row as `rowBounds` holds them.
     */
    get scanBounds(): Float32Array<ArrayBuffer> {
        const lane = this.lane();
        if (!lane.owesRows) {
            return this.rowBounds;
        }

        const twoD = (this.scene.metadata as GraphSceneMetadata | null)?.twoD === true;
        const key = [lane.generation, this.drawnWrites, this.rows, twoD ? 1 : 0];
        const { aheadAt } = this;
        if (this.ahead?.length === this.bounds.length && key.every((value, i) => aheadAt[i] === value)) {
            return this.ahead;
        }

        const ahead = this.ahead?.length === this.bounds.length ? this.ahead : new Float32Array(this.bounds.length);
        // rows the repack leaves (held, shrunk, past the lane) stand as the table holds them
        ahead.set(this.bounds);
        const rows = lane.aheadView();
        if (rows === null) {
            // the publish cannot be read by row: write it, as before
            return this.rowBounds;
        }

        this.readAhead(rows, ahead, twoD);
        this.ahead = ahead;
        key.forEach((value, i) => {
            aheadAt[i] = value;
        });
        return ahead;
    }

    /**
     * Fill {@link RowTable.scanBounds}' rows from the lane's rows read ahead of its owed publish, as `repackRowAt`
     * writes them.
     * @param lane - The lane's rows, three floats a row.
     * @param ahead - The bounds, holding the table's own.
     * @param twoD - Whether the view is 2D.
     */
    private readAhead(lane: Readonly<Float32Array>, ahead: Float32Array, twoD: boolean): void {
        const radii = this.extents.floats;
        const last = Math.min(this.rows, lane.length / 3);
        for (let row = 0; row < last; row++) {
            const flags = this.flags[row] ?? 0;
            if ((flags & (HELD | SHRUNK)) !== 0) {
                continue;
            }

            const x = lane[3 * row] ?? Number.NaN;
            const placed = Number.isFinite(x);
            const to = row * POSITION_FLOATS;
            ahead[to] = placed ? x : 0;
            ahead[to + 1] = placed ? (lane[3 * row + 1] ?? 0) : 0;
            ahead[to + 2] = placed && !twoD ? (lane[3 * row + 2] ?? 0) : 0;
            ahead[to + 3] =
                placed && (flags & HIDDEN) === 0 ? (radii[row * EXTENT_FLOATS + EXTENT_BOUNDING_RADIUS] ?? 0) : 0;
        }
    }

    /**
     * The CPU copy of `rowExtent`.
     * @returns The array.
     */
    get rowExtent(): Float32Array<ArrayBuffer> {
        return this.extents.floats;
    }

    /**
     * The `rowPosition` texture, replaced when it grows.
     * @returns The texture.
     */
    get positionTexture(): RawTexture {
        return this.positions.texture;
    }

    /**
     * The `rowExtent` texture, replaced when it grows.
     * @returns The texture.
     */
    get extentTexture(): RawTexture {
        return this.extents.texture;
    }

    /**
     * The `rowOutline` texture: the reach outlines `rowExtent` names, replaced when it grows.
     * @returns The texture.
     */
    get outlineTexture(): RawTexture {
        return this.outlines.texture;
    }

    /**
     * Whether a row is held where {@link RowTable.place} put it, off its lane: its node's own
     * position is then the exact one, which this table keeps only to 32 bits.
     * @param row - The row.
     * @returns True when it is held.
     */
    isHeld(row: number): boolean {
        return ((this.flags[row] ?? 0) & HELD) !== 0;
    }

    /**
     * Whether a row is filtered out or hidden by a style ({@link RowTable.hide}).
     * @param row - The row.
     * @returns True when it is hidden.
     */
    isHidden(row: number): boolean {
        return ((this.flags[row] ?? 0) & HIDDEN) !== 0;
    }

    /**
     * One row's CPU copies as they stand, without catching up a publish the lane owes (which `rowPosition` does):
     * for a test that records what a frame drew from, where catching up would change it.
     * @param row - The row.
     * @returns Its position (x, y, z, w), its extent, and whether it is hidden or held.
     * @internal
     */
    rawRow(row: number): { position: number[]; extent: number[]; hidden: boolean; held: boolean } {
        return {
            position: Array.from(this.positions.floats.subarray(POSITION_FLOATS * row, POSITION_FLOATS * (row + 1))),
            extent: Array.from(this.extents.floats.subarray(EXTENT_FLOATS * row, EXTENT_FLOATS * (row + 1))),
            hidden: this.isHidden(row),
            held: this.isHeld(row),
        };
    }

    /**
     * Whether a row is drawn from its own writes rather than repacked from the lane: held or shrunk.
     * @param row - The row.
     * @returns True when the repack leaves it alone.
     */
    keepsOwnRow(row: number): boolean {
        return ((this.flags[row] ?? 0) & (HELD | SHRUNK)) !== 0;
    }

    /**
     * Fill the first `rows` rows of the `rowPosition` texture from a layout's drawn buffer on the
     * card (design/rendering/row-renderer.md 4.5): one copy, no upload. The CPU copy follows at
     * the next repack, which then sends none of its rows.
     * @param handle - The device the texture and the buffer live on.
     * @param landed - Four floats per row, x, y, z and w, as `rowPosition` holds them.
     * @param rows - Rows to copy.
     * @returns False when the texture is not on the card yet, so nothing was copied.
     */
    copyLanded(handle: GpuDeviceHandle, landed: GpuBufferHandle, rows: number): boolean {
        const device = handle as GPUDevice;
        const buffer = landed as GPUBuffer;
        const texture = this.positions.texture.getInternalTexture()?._hardwareTexture?.underlyingResource as
            GPUTexture | undefined;
        if (texture === undefined || rows <= 0) {
            return false;
        }

        const bytesPerRow = ROW_TEXTURE_WIDTH * FLOATS_PER_TEXEL * 4;
        const lines = Math.floor(rows / ROW_TEXTURE_WIDTH);
        const rest = rows % ROW_TEXTURE_WIDTH;
        const encoder = device.createCommandEncoder({ label: "rowPosition/landed" });
        if (lines > 0) {
            encoder.copyBufferToTexture(
                { buffer, bytesPerRow },
                { texture },
                {
                    width: ROW_TEXTURE_WIDTH,
                    height: lines,
                },
            );
        }

        if (rest > 0) {
            encoder.copyBufferToTexture(
                { buffer, offset: lines * bytesPerRow, bytesPerRow },
                { texture, origin: { x: 0, y: lines } },
                { width: rest, height: 1 },
            );
        }

        device.queue.submit([encoder.finish()]);
        this.positions.clean();
        this.copiedAt = this.lane().changes;
        // The rows are drawn somewhere new, whether or not the lane follows them this frame.
        this.moves++;
        this.moveLog.everyRowMoved();
        this.drawnWrites++;
        this.copies++;
        return true;
    }

    /**
     * Fill the first `rows` rows of the `rowPosition` texture from a layout's drawn rows read back from its own
     * device (design/rendering/row-renderer.md 4.5): the bytes go up as they came, with no row written on the
     * CPU. The CPU copy follows at the next repack, which then sends none of its rows, as after a copy.
     * @param from - Four floats per row, x, y, z and w, as `rowPosition` holds them.
     * @param rows - Rows to send.
     * @returns False when the texture is not on the card yet, so nothing was sent.
     */
    uploadLanded(from: Float32Array, rows: number): boolean {
        const bytes = this.positions.uploadFrom(from, Math.min(rows, from.length / POSITION_FLOATS));
        if (bytes === 0) {
            return false;
        }

        this.positions.clean();
        this.copiedAt = this.lane().changes;
        this.moves++;
        this.moveLog.everyRowMoved();
        this.drawnWrites++;
        this.landedUploads++;
        this.uploads++;
        this.uploadedBytes += bytes;
        return true;
    }

    /**
     * Send a row's CPU copy at the next flush, over the landing just copied: the layout's ring held
     * something else for the row when that batch landed.
     * @param row - The row.
     */
    resend(row: number): void {
        if (row < this.rows) {
            this.drawnWrites++;
            this.positions.touch(row);
        }
    }

    /**
     * A layout published by upload after a landing was copied and before the repack: the copy no
     * longer holds the lane, so the next repack sends every row it writes. Without this a settling
     * batch that landed in the same frame as the last copy never went up, and the texture rested
     * on the copied landing while the CPU copy held the settled rows.
     */
    dropCopy(): void {
        this.copiedAt = -1;
    }

    /**
     * Where a row is drawn.
     * @param row - The row.
     * @returns A new vector.
     */
    centerOf(row: number): Vector3 {
        // A pinned row is one an owed publish leaves where it is, and a held or shrunk row one the repack
        // leaves, so a frame that reads it writes no row. Any other row is read as the owed publish
        // writes it, one row and not every row: a label or an arrowhead is drawn from the CPU each frame.
        const lane = this.lane();
        if (((this.flags[row] ?? 0) & (HELD | SHRUNK)) === 0 && row < this.rows && !lane.keeps(row)) {
            const at = this.laneRow;
            if (lane.readOwed(row, at)) {
                // as `repackRow` copies it: an unplaced row at the origin, and flat in 2D
                const placed = Number.isFinite(at.x);
                return new Vector3(placed ? at.x : 0, placed ? at.y : 0, placed && !this.twoD ? at.z : 0);
            }

            this.catchUp();
        }

        const { floats } = this.positions;
        const base = row * POSITION_FLOATS;
        return new Vector3(floats[base], floats[base + 1], floats[base + 2]);
    }

    /**
     * What {@link RowTable.measure} wrote of a row, at the size the row is drawn now.
     * @param row - The row.
     * @returns Its scale, its radius when it is round, and its half extents.
     */
    extentOf(row: number): RowExtent {
        const { floats } = this.extents;
        const base = row * EXTENT_FLOATS;
        const part = this.drawnPart(row);
        const of = (i: number): number => (floats[base + i] ?? 0) * part;
        return {
            scale: of(0),
            round: ((floats[base + 3] ?? 0) & ROW_EXTENT_ROUND) === 0 ? null : of(1),
            half: { x: of(4), y: of(5), z: of(6) },
            border: ((floats[base + 3] ?? 0) & ROW_EXTENT_SCREEN_BORDER) === 0 ? of(2) : 0,
        };
    }

    /**
     * Whether a row's outline is round, with its border in scene units, as {@link RowTable.extentOf} reads it, with
     * nothing allocated: what a head pulled from the row table stands on (a border drawn in screen pixels reaches as
     * far as the zoom says).
     * @param row - The row.
     * @returns True when it is.
     */
    isRound(row: number): boolean {
        return ((this.extents.floats[row * EXTENT_FLOATS + 3] ?? 0) & HEAD_FLAGS) === ROW_EXTENT_ROUND;
    }

    /**
     * How far a row keeps others away for `nodeGap`, from {@link RowTable.extentOf} with nothing allocated: a round
     * row's radius plus its border, any other row's half extents' length. A simulation asks it of every row when it
     * starts, about 7 ms at 100,000 rows through `extentOf` on a 2D/3D switch (issue #11867).
     * @param row - The row.
     * @param flat - Whether depth does not count.
     * @returns The radius; null before the row is measured.
     */
    spacingRadiusOf(row: number, flat: boolean): number | null {
        const { floats } = this.extents;
        const base = row * EXTENT_FLOATS;
        const part = this.drawnPart(row);
        if ((floats[base] ?? 0) * part <= 0) {
            return null;
        }

        const code = floats[base + 3] ?? 0;
        if ((code & ROW_EXTENT_ROUND) !== 0) {
            const border = (code & ROW_EXTENT_SCREEN_BORDER) === 0 ? (floats[base + 2] ?? 0) * part : 0;
            return (floats[base + 1] ?? 0) * part + border;
        }

        return Math.hypot(
            (floats[base + 4] ?? 0) * part,
            (floats[base + 5] ?? 0) * part,
            flat ? 0 : (floats[base + 6] ?? 0) * part,
        );
    }

    /**
     * {@link RowTable.extentOf}'s scale, round radius and border, written into `out`, with nothing allocated: what a
     * rest placement reads of every row (`restPlacement.ts`).
     * @param row - The row.
     * @param out - Written with its scale, its radius and its border, in that order.
     * @returns False for a row that is not round, `out` then unwritten.
     */
    roundExtentOf(row: number, out: Float64Array): boolean {
        const { floats } = this.extents;
        const base = row * EXTENT_FLOATS;
        const code = floats[base + 3] ?? 0;
        if ((code & HEAD_FLAGS) !== ROW_EXTENT_ROUND) {
            return false;
        }

        const part = this.drawnPart(row);
        out[0] = (floats[base] ?? 0) * part;
        out[1] = (floats[base + 1] ?? 0) * part;
        out[2] = (code & ROW_EXTENT_SCREEN_BORDER) === 0 ? (floats[base + 2] ?? 0) * part : 0;
        return true;
    }

    /**
     * {@link RowTable.extentOf}'s scale and its half extents grown by its border, written into `out`, with nothing
     * allocated: the box a fit frames a row drawn with no `Node` by, which a 2D/3D switch asks of every row twice in
     * its first frame (issue #11867).
     * @param row - The row.
     * @param out - Written with its scale, then its half extents plus its border along x, y and z.
     */
    boxExtentOf(row: number, out: Float64Array): void {
        const { floats } = this.extents;
        const base = row * EXTENT_FLOATS;
        const part = this.drawnPart(row);
        const border = ((floats[base + 3] ?? 0) & ROW_EXTENT_SCREEN_BORDER) === 0 ? (floats[base + 2] ?? 0) * part : 0;
        out[0] = (floats[base] ?? 0) * part;
        out[1] = (floats[base + 4] ?? 0) * part + border;
        out[2] = (floats[base + 5] ?? 0) * part + border;
        out[3] = (floats[base + 6] ?? 0) * part + border;
    }

    /**
     * How much of a row's measure is drawn: a shrunk row keeps its whole size in the table, and how much of it is
     * drawn in w, which hiding zeroes.
     * @param row - The row.
     * @returns The part, 1 for a row drawn whole.
     */
    private drawnPart(row: number): number {
        const flags = this.flags[row] ?? 0;
        return (
            ((flags & SHRUNK) !== 0 && (flags & HIDDEN) === 0 ? this.positions.floats[row * POSITION_FLOATS + 3] : 1) ??
            1
        );
    }

    /**
     * Where every row is drawn while the rows rest: x, y, z and w a row, the CPU copy as the card last had it, with no
     * catch-up from the lane, which a frame that moved nothing has nothing to bring up to date (`restPlacement.ts`).
     * @returns The floats; read them, never write them.
     */
    get restingPositions(): Float32Array<ArrayBuffer> {
        return this.positions.floats;
    }

    /**
     * Where a row is drawn while the rows rest, x, y and z, to the full precision its place was given in: a row held
     * off its lane ({@link RowTable.place}, a layout transition's pose) at its node's own float64 place, which
     * `rowPosition` keeps only to 32 bits, so what the CPU places at rest from it is what the objects path places
     * from the node; any other row as the lane, and the card, hold it.
     * @param row - The row.
     * @param out - Written with x, y and z from `at`.
     * @param at - Where in `out`.
     */
    restingPlaceOf(row: number, out: Float64Array, at: number): void {
        const exact = this.heldExact;
        if (exact !== null && ((this.flags[row] ?? 0) & HELD) !== 0) {
            out[at] = exact[row * 3];
            out[at + 1] = exact[row * 3 + 1];
            out[at + 2] = exact[row * 3 + 2];
            return;
        }

        const { floats } = this.positions;
        out[at] = floats[row * POSITION_FLOATS];
        out[at + 1] = floats[row * POSITION_FLOATS + 1];
        out[at + 2] = floats[row * POSITION_FLOATS + 2];
    }

    /**
     * Whether a row's body is drawn translucent, so a line leaves it at its outline (`ROW_EXTENT_SEEN_THROUGH`).
     * @param row - The row.
     * @returns True when it is.
     */
    seenThrough(row: number): boolean {
        return ((this.extents.floats[row * EXTENT_FLOATS + 3] ?? 0) & ROW_EXTENT_SEEN_THROUGH) !== 0;
    }

    /**
     * {@link RowTable.extentOf} in the doubles a row's own measure gives, where the table holds them rounded: a row
     * drawn with no `Node` trims its edges from these, as a `Node` does from its own (#6287).
     * @param row - The row and its measure.
     * @returns Its extent.
     */
    exactExtentOf(row: RowMeasure): RowExtent {
        const stored = this.extentOf(row.index);
        const { round, half } = stored;
        const measured = row.drawnHalfExtents;
        return {
            ...stored,
            round: round === null ? null : exactOf(round, row.roundRadius),
            half: { x: exactOf(half.x, measured.x), y: exactOf(half.y, measured.y), z: exactOf(half.z, measured.z) },
        };
    }

    /**
     * Where the coordinate lane puts a row, as the repack draws it: flat in 2D.
     * @param row - The row.
     * @param out - Written with the place.
     * @param out.x - X.
     * @param out.y - Y.
     * @param out.z - Z.
     * @returns False when the lane places the row nowhere.
     */
    laneOf(row: number, out: { x: number; y: number; z: number }): boolean {
        this.lane().read(row, out);
        if (this.twoD) {
            out.z = 0;
        }

        return Number.isFinite(out.x);
    }

    /**
     * Say a node's mesh was put at a point: the mesh funnel's write.
     * @param row - The node's row.
     * @param x - Drawn x.
     * @param y - Drawn y.
     * @param z - Drawn z.
     * @param byNode - False when no `Node` draws the row (a transition's row): the edge walk is told the row.
     */
    place(row: number, x: number, y: number, z: number, byNode = true): void {
        if (row >= this.rows) {
            return;
        }

        const lane = this.laneRow;
        const laneRows = this.lane();
        // A row the owed landing writes is one the card already draws there (the layout copied it in)
        const onCard = laneRows.owedWrites(row, lane);
        if (!onCard) {
            laneRows.read(row, lane);
        }

        // Flat by the view the frame draws, not the one the table last followed: a node a 2D engine's first walk
        // puts at its Z, before the table turned 2D, is held there, as the objects path draws it, and not flattened
        // by the repack that turns the table.
        const twoD = (this.scene.metadata as GraphSceneMetadata | null)?.twoD === true;
        const atLane = Math.fround(x) === lane.x && Math.fround(y) === lane.y && Math.fround(z) === (twoD ? 0 : lane.z);
        const flags = this.flags[row] ?? 0;
        const next = atLane ? flags & ~HELD : flags | HELD;
        this.flags[row] = next;
        // a held row has a place
        this.markHiddenPlaced(row, (next & HIDDEN) !== 0);
        // A node that follows its lane row each frame (a labeled one) changes nothing a skip walk reads.
        this.ownRowWrites += next === flags ? 0 : 1;
        const base = row * POSITION_FLOATS;
        const { floats } = this.positions;
        const { moves } = this;
        const unchanged = this.countPlace(base, flags, next, atLane, x, y, z);
        this.logPlace(this.moves !== moves, row, byNode);
        const { bounds } = this;
        floats[base] = bounds[base] = x;
        floats[base + 1] = bounds[base + 1] = y;
        floats[base + 2] = bounds[base + 2] = z;
        if (!atLane) {
            this.holdExact(row, x, y, z);
        }

        // ...so a node put exactly where the card already draws it sends nothing: either where the owed landing
        // puts it (the layout copied it in), or where it already was and was sent (a row the landing leaves, as a
        // pinned one). A labeled node costs its own row each frame, and no texture line goes up to be caught up.
        // Hidden counts as long as it was hidden before (its w is 0 on the card); held and shrunk rows are drawn
        // from their own writes. A measured row counts: KNOWN says nothing about where the row is drawn.
        if (
            atLane &&
            (onCard ? Math.fround(z) === lane.z : unchanged) &&
            (flags & (HELD | SHRUNK)) === 0 &&
            floats[base + 3] === ((flags & HIDDEN) === 0 ? 1 : 0)
        ) {
            return;
        }
        if ((flags & (HIDDEN | SHRUNK)) === 0) {
            this.writeW(row, 1);
        } else {
            this.positions.touch(row);
            this.mirror(row);
        }
    }

    /**
     * Tell the move log about a {@link RowTable.place} write.
     * @param moved - Whether the write drew the row somewhere new.
     * @param row - The row.
     * @param byNode - Whether a `Node` draws it, whose own walk finds it.
     */
    private logPlace(moved: boolean, row: number, byNode: boolean): void {
        if (!moved) {
            return;
        }

        if (byNode) {
            this.moveLog.nodeMoved();
        } else {
            this.moveLog.rowMoved(row);
        }
    }

    /**
     * Count what a {@link RowTable.place} write changes, before it is written.
     * @param base - The row's first float.
     * @param flags - The row's flags before the write.
     * @param next - Its flags after it.
     * @param atLane - Whether the write puts it where its lane row is.
     * @param x - Drawn x.
     * @param y - Drawn y.
     * @param z - Drawn z.
     * @returns Whether the row stays where it stood.
     */
    private countPlace(
        base: number,
        flags: number,
        next: number,
        atLane: boolean,
        x: number,
        y: number,
        z: number,
    ): boolean {
        const { floats } = this.positions;
        // The row as it stood: one put again where it already was (a pinned labeled node, each frame) is unchanged.
        const unchanged =
            floats[base] === Math.fround(x) &&
            floats[base + 1] === Math.fround(y) &&
            floats[base + 2] === Math.fround(z);
        // A write that leaves the row where it is drawn moves nothing: a node built lazily for its row (a
        // selection, a hover) places it again where it already is, and must not tell the edge ID target, the
        // nodes that follow the rows or the update loop that rows moved. Drawn where the lane says unless held,
        // and where the floats say when held.
        const unmoved =
            next === flags && (atLane || unchanged) && ((flags & (HIDDEN | SHRUNK)) !== 0 || floats[base + 3] === 1);
        if (!unmoved) {
            this.moves++;
        }

        if (!unchanged) {
            this.drawnWrites++;
        }

        return unchanged;
    }

    /**
     * Say how much of its size a row is drawn at while a particle transition carries it.
     * @param row - The row.
     * @param w - Between 0 and 1; 1 when it is whole again.
     */
    shrink(row: number, w: number): void {
        if (row >= this.rows) {
            return;
        }

        const flags = this.flags[row] ?? 0;
        this.ownRowWrites++;
        this.flags[row] = w === 1 ? flags & ~SHRUNK : flags | SHRUNK;
        if ((flags & HIDDEN) === 0) {
            this.writeW(row, w);
        }
    }

    /**
     * Say whether a row is drawn at all.
     * @param row - The row.
     * @param hidden - True when it is filtered out or hidden by a style.
     */
    hide(row: number, hidden: boolean): void {
        if (row >= this.rows) {
            return;
        }

        const flags = this.flags[row] ?? 0;
        if (((flags & HIDDEN) !== 0) !== hidden) {
            this.hiddenCount += hidden ? 1 : -1;
        }

        this.flags[row] = hidden ? flags | HIDDEN : flags & ~HIDDEN;
        const placed = (flags & HELD) !== 0 || this.lane().isPlaced(row);
        this.markHiddenPlaced(row, hidden && placed);
        if (!hidden && (flags & (HIDDEN | SHRUNK)) === SHRUNK) {
            // Still drawn, part of the way through a shrink: its W is the shrink's.
            return;
        }

        const w = !hidden && placed ? 1 : 0;
        // A paint says "shown" of every row it reaches: one already shown at that w has nothing to upload or
        // mirror (a restyle of 50,000 rows mirrored each one to every ring slot: about 30 ms, issue #10557).
        if (((flags & HIDDEN) !== 0) === hidden && this.positions.floats[row * POSITION_FLOATS + 3] === w) {
            return;
        }

        this.writeW(row, w);
    }

    /**
     * Forget a row's node: it stays hidden until the next freeze hands the row to another.
     * @param row - The row.
     */
    drop(row: number): void {
        if (row < this.rows) {
            this.hiddenCount += ((this.flags[row] ?? 0) & HIDDEN) === 0 ? 1 : 0;
            this.ownRowWrites++;
            this.flags[row] = HIDDEN;
            this.markHiddenPlaced(row, false);
            this.writeW(row, 0);
        }
    }

    /**
     * Write a row's `rowExtent` row and its bounding radius. Paint calls it, never a move.
     * @param node - The node, or the row drawn with no `Node` (`ColumnRow`).
     */
    measure(node: RowMeasure): void {
        const flags = this.flags[node.index] ?? SHRUNK;
        if (node.index < this.rows && (flags & SHRUNK) === 0) {
            this.writeExtent(node.index, this.measureOf(node));
        }
    }

    /**
     * {@link RowTable.measure} for rows that all measure as one does (rows drawn with no `Node` from one paint and
     * source): measured once, written to each row that does not hold it already. Measured a row at a time, a 2D/3D
     * switch measured 100,000 rows of a few looks; written to each, it rewrote every row the switch left at its size
     * (issue #11867).
     * @param like - What every row measures as.
     * @param rows - The rows.
     */
    measureAll(like: RowMeasure, rows: readonly number[]): void {
        let extent: Float32Array | null = null;
        for (const row of rows) {
            if (row < this.rows && ((this.flags[row] ?? SHRUNK) & SHRUNK) === 0) {
                extent ??= Float32Array.from(this.measureOf(like));
                if (!this.holdsExtent(row, extent)) {
                    this.writeExtent(row, extent);
                }
            }
        }
    }

    /**
     * Whether a measured row holds a measure already, but for {@link ROW_EXTENT_HIDDEN_PLACED}, which a measure keeps.
     * @param row - The row, in the table and not shrunk.
     * @param measured - Its `rowExtent` floats.
     * @returns True when writing them would change nothing.
     */
    private holdsExtent(row: number, measured: Float32Array): boolean {
        if (((this.flags[row] ?? 0) & KNOWN) === 0) {
            return false;
        }

        const base = row * EXTENT_FLOATS;
        const { floats } = this.extents;
        for (let i = 0; i < EXTENT_FLOATS; i++) {
            const held = floats[base + i] ?? 0;
            if ((i === 3 ? held & ~ROW_EXTENT_HIDDEN_PLACED : held) !== measured[i]) {
                return false;
            }
        }

        return true;
    }

    /**
     * What {@link RowTable.measure} writes for a row, but for {@link ROW_EXTENT_HIDDEN_PLACED}, which hide and place
     * keep.
     * @param node - The row.
     * @returns Its `rowExtent` floats.
     */
    private measureOf(node: RowMeasure): number[] {
        const half = node.drawnHalfExtents;
        this.widest = Math.max(this.widest, half.x, half.y, half.z);
        const outline = node.outlineHalfExtents;
        const round = node.roundRadius;
        const extentFlags =
            (round === null ? 0 : ROW_EXTENT_ROUND) |
            (node.shapeType === "ellipse" ? ROW_EXTENT_ELLIPSE : 0) |
            (node.paintedOpacity < 1 ? ROW_EXTENT_SEEN_THROUGH : 0) |
            (node.screenBorder === true ? ROW_EXTENT_SCREEN_BORDER : 0);
        return [
            node.drawnScale,
            round ?? 0,
            node.borderReach,
            extentFlags,
            half.x,
            half.y,
            half.z,
            node.drawnBoundingRadius,
            outline.x,
            outline.y,
            outline.z,
            (extentFlags & ROW_EXTENT_SEEN_THROUGH) === 0 ? 0 : this.outlineCode(node.reachOutline),
        ];
    }

    /**
     * Write one row's measure ({@link RowTable.measureOf}).
     * @param row - The row, in the table and not shrunk.
     * @param measured - Its `rowExtent` floats.
     */
    private writeExtent(row: number, measured: ArrayLike<number>): void {
        const base = row * EXTENT_FLOATS;
        const { floats } = this.extents;
        // not a measure: hide and place keep it
        const extentFlags = (measured[3] ?? 0) | ((floats[base + 3] ?? 0) & ROW_EXTENT_HIDDEN_PLACED);
        if (((floats[base + 3] ?? 0) & TURN_FLAGS) !== (extentFlags & TURN_FLAGS)) {
            this.roundWrites++;
            this.turned = this.turned === null || this.turned.size >= MAX_TURNED ? null : this.turned.add(row);
        }

        let changed = false;
        for (let i = 0; i < EXTENT_FLOATS && !changed; i++) {
            changed = floats[base + i] !== Math.fround(i === 3 ? extentFlags : (measured[i] ?? 0));
        }

        if (changed) {
            this.drawnWrites++;
        }

        floats.set(measured, base);
        floats[base + 3] = extentFlags;
        this.flags[row] = (this.flags[row] ?? 0) | KNOWN;
        this.extents.touch(row);
        // A measure keeps the row's place and w: only its bound moves. Writing w through `writeW` uploaded
        // and mirrored a row nothing moved, one GPU queue write per ring slot per row (a restyle of 50,000
        // rows: about 55 ms, issue #10557), and put the CPU's place over the layout's newer one in the ring.
        const at = row * POSITION_FLOATS + 3;
        this.bounds[at] = (floats[base + EXTENT_BOUNDING_RADIUS] ?? 0) * (this.positions.floats[at] ?? 0);
    }

    /**
     * A reach outline's code in `rowExtent`: its first side in `rowOutline` times 1024 plus its count of sides, written
     * there the first time a row names it.
     * ponytail: outlines are kept for the table's life, and past {@link OUTLINE_TABLE_SIDES} sides a new one ends its
     * line at the row's box; a table that forgets unused outlines can come when shapes churn that much.
     * @param outline - The outline, or null.
     * @returns The code, 0 for none.
     */
    private outlineCode(outline: RowMeasure["reachOutline"]): number {
        if (outline === null || outline.length < 3 || outline.length > OUTLINE_MOST_SIDES) {
            return 0;
        }

        const known = this.outlineArrays.get(outline) ?? this.outlineCodes.get(outline.join());
        if (known !== undefined) {
            this.outlineArrays.set(outline, known);
            return known;
        }

        const start = this.outlineSides;
        if (start + outline.length > OUTLINE_TABLE_SIDES) {
            return 0;
        }

        this.outlines.follow(null, start + outline.length);
        const { floats } = this.outlines;
        outline.forEach(([x, y], i) => {
            const [nx, ny] = outline[(i + 1) % outline.length];
            floats.set([x, y, nx, ny], (start + i) * OUTLINE_FLOATS);
        });
        this.outlines.touch(start, start + outline.length - 1);
        this.outlineSides += outline.length;
        const code = start * 1024 + outline.length;
        this.outlineCodes.set(outline.join(), code);
        this.outlineArrays.set(outline, code);
        return code;
    }

    /**
     * Follow a freeze: rows renumbered, the lane grown or truncated, new nodes on new rows.
     * @param remap - The freeze report's nodeRemap, or null when no row moved.
     * @param nodes - The graph's nodes.
     */
    replaced(remap: U32 | null, nodes: Iterable<Node>): void {
        const lane = this.lane();
        // A freeze that only renumbered or appended rows, with no coordinate written since the last
        // pack, draws every row where it was: the rows follow the remap and an appended row is new,
        // not moved. Counted as a move, it made the next frame place every edge again (issue #9164).
        const kept =
            lane.changes === this.laneChanges &&
            this.twoD === ((this.scene.metadata as GraphSceneMetadata | null)?.twoD === true);
        if (!kept) {
            this.moves++;
            this.drawnWrites++;
        }

        if (remap !== null) {
            this.moveLog.renumber(remap);
        }

        if (!kept) {
            this.logLaneMoves(lane);
        }

        this.keptChanges = kept ? lane.changes : -1;
        this.turned = followTurned(this.turned, remap);
        this.ownRowWrites++;
        this.positions.follow(remap, lane.capacity);
        this.extents.follow(remap, lane.capacity);
        const { length } = this.positions.floats;
        if (remap !== null || length > this.bounds.length) {
            const bounds = new Float32Array(length);
            moveRows(this.bounds, bounds, POSITION_FLOATS, remap);
            this.bounds = bounds;
            const flags = new Uint8Array(length / POSITION_FLOATS);
            moveRows(this.flags, flags, 1, remap);
            this.flags = flags;
            if (this.heldExact !== null) {
                const exact = new Float64Array((length / POSITION_FLOATS) * 3);
                moveRows(this.heldExact, exact, 3, remap);
                this.heldExact = exact;
            }
        }

        this.rows = lane.count;
        this.laneChanges = -1;
        this.measureUnknown(nodes, lane);
        this.hiddenCount = 0;
        for (let row = 0; row < this.rows; row++) {
            this.hiddenCount += ((this.flags[row] ?? 0) & HIDDEN) === 0 ? 0 : 1;
        }
    }

    /**
     * Measure and place again each built node whose row the table no longer knows, after a freeze.
     * @param nodes - The built nodes.
     * @param lane - The lane the rows are read from.
     */
    private measureUnknown(nodes: Iterable<Node>, lane: ElementPositions): void {
        for (const node of nodes) {
            const row = node.index;
            if (row < this.rows && ((this.flags[row] ?? 0) & KNOWN) === 0) {
                this.flags[row] = 0;
                this.measure(node);
                this.hide(row, node.getRenderState() !== "visible");
                if (lane.isPlaced(row)) {
                    const { x, y, z } = node.drawnPosition;
                    this.place(row, x, y, z);
                }
            }
        }
    }

    /** Forget every row: the dataset was cleared. */
    cleared(): void {
        this.turned = null;
        this.moves++;
        this.moveLog.everyRowMoved();
        this.laneLogged = -1;
        this.drawnWrites++;
        this.ownRowWrites++;
        this.flags.fill(0);
        this.hiddenCount = 0;
        this.widest = 0;
        this.rows = 0;
        this.laneChanges = -1;
    }

    /** Bring the tables up to the lane and send what changed. Runs before every frame. */
    flush(): void {
        const lane = this.lane();
        // Babylon gives a texture back as it was made after a lost context, so every row goes
        // up again; the same rule as the batches on this roster.
        const whole = batchUploadFrames.isRestoring(this.scene);
        // Rows go up in whole texture lines from the CPU copy, so a publish the lane owes is written
        // first, or the line would carry the rest of its rows back to an older landing. A restore
        // sends every row, so the whole owed publish is written: the landing the texture held is gone.
        if (whole || (this.positions.dirty && !this.catchUpLines(lane))) {
            lane.settle();
        }

        const twoD = (this.scene.metadata as GraphSceneMetadata | null)?.twoD === true;
        if (lane.changes !== this.laneChanges || twoD !== this.twoD) {
            this.followLane(lane, twoD);
        }

        this.tellMirror();
        for (const table of [this.positions, this.extents, this.outlines]) {
            const bytes = table.upload(whole);
            if (bytes > 0) {
                this.uploads++;
                this.uploadedBytes += bytes;
                this.positionUploads += table === this.positions ? 1 : 0;
            }
        }
    }

    /**
     * Repack the rows after the lane changed or the view turned between 2D and 3D, counting what moved.
     * @param lane - The lane.
     * @param twoD - Whether the view is 2D now.
     */
    private followLane(lane: ElementPositions, twoD: boolean): void {
        this.drawnWrites += twoD === this.twoD ? 0 : 1;
        // The repack a freeze asked for moves no row when no coordinate was written since.
        const kept = this.keptChanges === lane.changes && twoD === this.twoD;
        this.keptChanges = -1;
        this.twoD = twoD;
        this.laneChanges = lane.changes;
        if (!kept) {
            this.moves++;
        }

        // a lane change that left every repacked row where it was (a drag's own row, written by place) moves none
        const moved = this.repack(lane.view(Math.min(this.rows, lane.count)), this.copiedAt !== lane.changes);
        if (kept) {
            // nothing moved; the rows the lane lists up to here are drawn where they were
            this.laneLogged = lane.changes;
            this.laneRelocations = lane.relocations;
        } else if (moved) {
            this.logLaneMoves(lane);
        } else {
            this.moveLog.nodeMoved();
            this.laneLogged = lane.changes;
            this.laneRelocations = lane.relocations;
        }

        this.copiedAt = -1;
    }

    /**
     * Tell the move log which rows the lane moved since the table last told it. Only a placed row drawn somewhere
     * else moves an edge: a seeded new row, or a freeze that renumbered rows, leaves every other row where it was, and
     * walking every placed edge for them was the cost of an add (issue #9164). A GPU landing owes the lane its
     * publish (`ElementPositions.owe`): its rows moved, but `changes` waits for the publish, so the lane lists none of
     * them, and the log is told every row (issue #9858).
     * @param lane - The lane.
     */
    private logLaneMoves(lane: ElementPositions): void {
        const { relocations } = lane;
        if (relocations === this.laneRelocations) {
            this.moveLog.nodeMoved();
        } else {
            const rows = this.laneLogged < 0 ? null : lane.rowsChangedSince(this.laneLogged);
            if (rows === null || rows.length === 0) {
                this.moveLog.everyRowMoved();
            } else {
                this.moveLog.rowsMoved(rows);
            }
        }

        this.laneRelocations = relocations;
        this.laneLogged = lane.changes;
    }

    /**
     * Bring only the texture lines about to go up to a publish the lane owes, one row at a time, so a
     * few touched rows (a labeled node, an arrowed edge's ends) cost their lines and not every row.
     * @param lane - The lane.
     * @returns False when the lane owes a publish it cannot read by row: settle it.
     */
    private catchUpLines(lane: ElementPositions): boolean {
        if (!lane.owesRows) {
            return false;
        }

        const [first, end] = this.positions.dirtyRows();
        const last = Math.min(end, this.rows, lane.count);
        const at = this.laneRow;
        let moved = false;
        for (let row = first; row < last; row++) {
            if (((this.flags[row] ?? 0) & (HELD | SHRUNK)) !== 0) {
                continue;
            }

            if (!lane.readOwed(row, at)) {
                // the publish cannot be read by row now: the caller writes it, and the repack copies every row
                return false;
            }

            moved = this.repackRowAt(row, at.x, at.y, at.z) || moved;
        }

        // the repack after it finds these rows already where the lane put them, so they count here: a landing
        if (moved) {
            this.moveLog.everyRowMoved();
        }

        this.owedRowsCaughtUp += Math.max(0, last - first);
        return true;
    }

    /**
     * Say this many rows are about to be read one at a time (each built node's, both ends of every placed edge): when a landing
     * the lane owes would be written partway through them anyway, it is written now, before the first, so no
     * row is answered one at a time only to be written with the rest.
     * @param rows - Rows about to be read.
     */
    willRead(rows: number): void {
        if (this.lane().owedReadsSpill(rows)) {
            this.catchUp();
        }
    }

    /** Bring the CPU copy up to a publish the lane owes (`ElementPositions.owe`) before it is read. */
    private catchUp(): void {
        if (this.lane().settle()) {
            this.flush();
        }
    }

    /** Stop following the frames and free the textures. */
    dispose(): void {
        this.stopFlush();
        this.positions.texture.dispose();
        this.extents.texture.dispose();
        this.outlines.texture.dispose();
    }

    /**
     * One typed pass from the lane over every row nothing else holds.
     * @param lane - The lane's live rows.
     * @param send - False when a landing already put these rows on the card.
     * @returns True when a row was drawn somewhere new.
     */
    private repack(lane: Float32Array, send: boolean): boolean {
        const { flags } = this;
        const rows = lane.length / 3;
        this.repackedRows += rows;
        let moved = false;
        this.repackChanged = false;
        for (let row = 0; row < rows; row++) {
            if (((flags[row] ?? 0) & (HELD | SHRUNK)) === 0) {
                moved = this.repackRow(row, lane) || moved;
            }
        }

        this.drawnWrites += this.repackChanged ? 1 : 0;

        if (rows > 0 && send) {
            this.positions.touch(0, rows - 1);
        }

        return moved;
    }

    /**
     * Copy one row from the lane: flat in 2D, and collapsed when it is unplaced or hidden.
     * @param row - The row.
     * @param lane - The lane's live rows.
     * @returns True when the row is drawn somewhere new.
     */
    private repackRow(row: number, lane: Float32Array): boolean {
        const from = row * 3;
        return this.repackRowAt(row, lane[from] ?? Number.NaN, lane[from + 1] ?? 0, lane[from + 2] ?? 0);
    }

    /**
     * {@link RowTable.repackRow} from one row's coordinates.
     * @param row - The row.
     * @param x - Its x, NaN when unplaced.
     * @param y - Its y.
     * @param z - Its z.
     * @returns True when the row is drawn somewhere new.
     */
    private repackRowAt(row: number, x: number, y: number, z: number): boolean {
        const to = row * POSITION_FLOATS;
        const { floats } = this.positions;
        const { bounds } = this;
        const placed = Number.isFinite(x);
        const hidden = ((this.flags[row] ?? 0) & HIDDEN) !== 0;
        const w = placed && !hidden ? 1 : 0;
        this.markHiddenPlaced(row, placed && hidden);
        const nx = placed ? x : 0;
        const ny = placed ? y : 0;
        const nz = placed && !this.twoD ? z : 0;
        const shownBefore = floats[to + 3];
        const moved = floats[to] !== nx || floats[to + 1] !== ny || floats[to + 2] !== nz || shownBefore !== w;
        if (moved) {
            this.repackChanged = true;
        }
        floats[to] = bounds[to] = nx;
        floats[to + 1] = bounds[to + 1] = ny;
        floats[to + 2] = bounds[to + 2] = nz;
        floats[to + 3] = w;
        bounds[to + 3] = (this.extents.floats[row * EXTENT_FLOATS + EXTENT_BOUNDING_RADIUS] ?? 0) * w;
        // The layout's ring keeps the w it was given, so a row the lane first places (or unplaces)
        // tells it, and goes up once, since the landing already copied holds the old w.
        if (w !== shownBefore && this.drawnMirror !== null) {
            this.positions.touch(row);
            this.mirror(row);
        }

        return moved;
    }

    /**
     * Say whether a row is hidden with a place (`ROW_EXTENT_HIDDEN_PLACED`): its w is 0 either way, and the edge
     * programs still draw its lines and caps to its center, as the objects path does, but none to a row with no place.
     * @param row - The row.
     * @param on - True when it is hidden and placed.
     */
    private markHiddenPlaced(row: number, on: boolean): void {
        const at = row * EXTENT_FLOATS + 3;
        const { floats } = this.extents;
        const flags = floats[at] ?? 0;
        if (((flags & ROW_EXTENT_HIDDEN_PLACED) !== 0) !== on) {
            floats[at] = on ? flags | ROW_EXTENT_HIDDEN_PLACED : flags & ~ROW_EXTENT_HIDDEN_PLACED;
            this.extents.touch(row);
        }
    }

    private writeW(row: number, w: number): void {
        const base = row * POSITION_FLOATS;
        if (this.positions.floats[base + 3] !== Math.fround(w)) {
            this.drawnWrites++;
        }

        this.positions.floats[base + 3] = w;
        this.bounds[base + 3] = (this.extents.floats[row * EXTENT_FLOATS + EXTENT_BOUNDING_RADIUS] ?? 0) * w;
        this.positions.touch(row);
        this.mirror(row);
    }

    private mirror(row: number): void {
        if (this.drawnMirror !== null) {
            this.mirrorRows.add(row);
        }
    }

    /**
     * Tell {@link RowTable.drawnMirror} the rows written since the last call, as they stand now, a run of
     * consecutive rows a call. The layout calls it before it submits a batch or copies a landing, and
     * {@link RowTable.flush} before every frame, so the ring holds every write a batch or a copy reads.
     */
    tellMirror(): void {
        const tell = this.drawnMirror;
        const pending = this.mirrorRows;
        if (pending.size === 0) {
            return;
        }

        const rows = Array.from(pending).sort((a, b) => a - b);
        pending.clear();
        if (tell === null) {
            return;
        }

        const { floats } = this.positions;
        for (let i = 0; i < rows.length;) {
            const first = rows[i] ?? 0;
            let end = i + 1;
            while (end < rows.length && rows[end] === first + (end - i)) {
                end++;
            }

            this.rowsTold += end - i;
            this.mirrorRuns++;
            tell(first, floats.subarray(first * POSITION_FLOATS, (first + end - i) * POSITION_FLOATS));
            i = end;
        }
    }
}
