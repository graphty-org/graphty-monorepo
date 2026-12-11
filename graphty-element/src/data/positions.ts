import { type F32, INVALID_INDEX, remapArray, type U8, type U32 } from "@graphty/graph-format";

import { pushAll } from "../utils/pushAll";

/** Floats per node: x, y, z, in SCENE units. */
export const POSITION_COMPONENTS = 3;

/** Rows the array holds before its first growth. */
export const DEFAULT_CAPACITY = 1024;

/**
 * Distinct rows an owed publish answers one at a time even in a small lane, before it is written instead: one
 * line of the row table's position texture (1024 rows), since a row resent to the card sends its whole line and
 * every row of that line is brought up to the landing first.
 */
const OWED_ROWS_FLOOR = 1024;
/**
 * An owed publish answers up to one row in 2^this of the lane one at a time (a quarter), and then is written. A
 * reader that knows it will read more (every placed edge's ends) has it written first:
 * {@link ElementPositions.owedReadsSpill}.
 */
const OWED_ROWS_SHIFT = 2;

/**
 * Reject a row count that is not a non-negative integer.
 *
 * `fill()` and `subarray()` truncate a fractional argument and clamp a negative one, so without
 * this a `capacity` of 1.5 gives a FRACTIONAL capacity that survives every later
 * `Math.max(capacity * 2, n)`, and `Number.NaN` gives a zero-row array that defeats the
 * "at least one row" floor below.
 * @param value - the count to check
 * @param what - the parameter name, for the message
 * @returns the value, unchanged, when it is a non-negative integer
 */
function requireRowCount(value: number, what: string): number {
    if (!Number.isInteger(value) || value < 0) {
        throw new RangeError(`ElementPositions: ${what} must be a non-negative integer, found ${String(value)}`);
    }

    return value;
}

/**
 * One row as an owed publish would write it ({@link ElementPositions.owe}).
 * @param index - The row.
 * @param out - Written with the row's scene-unit coordinates when the publish writes the row.
 * @returns False when the publish leaves the row as it is, null when it cannot say for one row (the
 *     reader then writes the whole publish).
 * @internal
 */
export type OwedRow = (index: number, out: { x: number; y: number; z: number }) => boolean | null;

/**
 * Whether a coordinate can be STORED, not merely whether it is finite as a double.
 *
 * The backing array is a Float32Array, so the guard has to be f32-shaped: 1e39 passes
 * `Number.isFinite` and is rounded to Infinity by the assignment, and `isPlaced()` then reports
 * that row PLACED -- exactly the row this class exists to refuse. `Math.fround` performs the same
 * rounding the store does, so one predicate covers NaN, an infinity, and any double that OVERFLOWS
 * f32. An f32 underflow to zero stays legal: the origin is a place, an infinity is not.
 * @param value - the coordinate to check
 * @returns true when the value is finite after the round to f32
 */
export function isStorableCoordinate(value: number): boolean {
    return Number.isFinite(Math.fround(value));
}

/** The fewest changed rows {@link ElementPositions.rowsChangedSince} keeps before it lets them go. */
const MOST_LOGGED = 4096;

/**
 * The element-owned node position array (graph-format design 14.4 rule 4).
 *
 * The element -- not the snapshot -- owns node coordinates. After every freeze, GraphStore lends
 * `view(nodeCount)` to the new snapshot as its `role: "position"` column BY REFERENCE, so layout
 * engines, drag and (from E1) a GPU simulation all write into this one array and nothing a user
 * laid out is lost to a re-freeze.
 *
 * Two rules the format imposes and this class exists to keep:
 *
 * - The buffer must be a plain, NON-RESIZABLE ArrayBuffer. `columnFromTypedArray` refuses a view
 *   over a resizable ArrayBuffer or a SharedArrayBuffer with E_UNSUPPORTED (decision D-SAB,
 *   invariant I17). So growth here is allocate-and-copy; `ArrayBuffer.resize` is never called and
 *   `{ maxByteLength }` is never passed to the constructor.
 * - The attached view must be EXACTLY `3 * nodeCount` long or the attach throws E_COLUMN_LENGTH.
 *   That is what `view(n)` is for.
 *
 * "Unplaced" is NaN in the x component (14.4 rule 4; @graphty/layout's `seedPositions` seeds NaN
 * rows), and `isPlaced()` asks whether that x is STORABLE rather than merely whether it is not NaN,
 * so a stored infinity counts as unplaced too.
 *
 * That second half is NOT redundant with the write guards, and the invariant is NOT held "by
 * construction". `write()` and `fillUnplaced()` refuse any coordinate `isStorableCoordinate()`
 * rejects, but they are not the only writers: the whole point of the design is that `view()` is
 * lent to the snapshot as a `mutable: true` column, so a layout, a drag and (from E1) a GPU
 * readback write straight through the column and never reach those guards at all. An infinity that
 * arrives that way -- stored outright, or arrived at because the assignment rounded a perfectly
 * finite double like 1e39 into the f32 array -- would otherwise be reported PLACED, which in
 * Babylon makes the mesh vanish and poisons the scene bounding box and the camera framing with
 * nothing in the console. Reported unplaced, the row is handed back to the layout instead, which is
 * what an unseeded node gets anyway.
 *
 * Testing x alone is a deliberate LIMIT, not a proof: a NaN or an infinity written through the lent
 * column into y or z alone is not policed here, and only the element-side writers cover all three.
 * What testing x alone does buy: a NaN x from a force layout that divided by a zero distance is
 * treated as unplaced rather than as a coordinate, so an importer seed re-applies to it on the next
 * freeze.
 *
 * THE STALENESS CONTRACT. `grow()` past the capacity and `remap()` both REPLACE the array object,
 * so every `view()` handed out before that call is a view over a dead buffer: writes through it
 * are invisible to this class, and writes through this class are invisible to it. Nothing here
 * detects that, by design -- `GraphStore` re-attaches the column on EVERY freeze (PLAN DECISION 3)
 * and emits `snapshot-replaced`, which is what holders react to. A holder that keeps a raw `F32`
 * across a freeze is the bug; the test file pins both halves of this so a future in-place growth
 * cannot land silently.
 *
 * THE PIN LANE RIDES ALONG. Beside the three coordinate components each row also carries one byte
 * saying whether the reader has fixed that node in place. It is here rather than on a Node or
 * inside a layout engine because a pin is a statement about a coordinate, and because it then
 * grows, truncates and REMAPS with the coordinate it pins -- so a pin survives the compacting
 * freeze that renumbers every node, which is what a pin held by whichever engine happened to be
 * current never did.
 *
 * Every row accessor is bounded by the LIVE ROW COUNT, not by the allocated length. A typed array
 * answers `undefined` past its end and swallows a store past its end, so an unbounded `isPlaced`
 * would answer for a row that does not exist, an unbounded `read` would report it at the ORIGIN,
 * and an unbounded `write` would drop the coordinate with no error: the exact silent-coordinate
 * loss the NaN fill exists to prevent, one step off the end of the array.
 */
export class ElementPositions {
    /**
     * Floats per row, so a holder of an instance does not have to import POSITION_COMPONENTS to
     * index the array `view()` returns.
     */
    readonly components = POSITION_COMPONENTS;

    private array: F32;

    /**
     * One byte per row, 1 while the reader has fixed that node in place.
     *
     * IT LIVES HERE, BESIDE THE COORDINATES, and not on a Node or inside a layout engine, because
     * a pin is a statement ABOUT a coordinate: "leave this row alone". Keeping the two in one
     * object means one growth path, one remap path and one disposal, so a pin cannot drift away
     * from the position it pins, and it survives the compacting freeze that renumbers every node
     * -- which is exactly what a pin held by whichever engine happened to be current did not.
     *
     * Exactly as long as the coordinate lanes: `pins.length` is always the row capacity.
     */
    private pins: U8;

    private rows = 0;

    private moves = 0;
    private changeCount = 0;
    /** See {@link ElementPositions.relocations}. */
    private relocationCount = 0;
    /**
     * The row of each change since `changedFrom`, one entry per {@link ElementPositions.changes},
     * or null when a write since did not say its rows; see {@link ElementPositions.rowsChangedSince}.
     */
    private changedRows: number[] | null = [];
    /** The {@link ElementPositions.changes} count `changedRows` starts from. */
    private changedFrom = 0;
    /** A publish a layout owes the rows: see {@link ElementPositions.owe}. */
    private owed: (() => void) | null = null;
    /** Answers one row as the owed publish would write it: see {@link ElementPositions.owe}. */
    private owedRow: OwedRow | null = null;
    /**
     * The distinct rows `owedRow` answered since the publish was owed. Past a quarter of the lane (and at least
     * {@link OWED_ROWS_FLOOR}), writing
     * the publish is cheaper. Distinct rows, not reads: a labeled node read every frame of a long landing
     * is one row however many frames the landing spans.
     */
    private readonly owedAnswered = new Set<number>();
    private readonly owedScratch = { x: 0, y: 0, z: 0 };
    /**
     * Rows an owed publish answered one at a time, ever: what readers of a few rows cost while landings are owed.
     * @internal
     */
    owedRowsRead = 0;

    /**
     * Allocate the backing array, every row unplaced and unpinned.
     * @param capacity - rows to reserve before the first growth; a non-negative integer
     */
    constructor(capacity: number = DEFAULT_CAPACITY) {
        requireRowCount(capacity, "capacity");
        const rowCapacity = Math.max(1, capacity);
        this.array = new Float32Array(POSITION_COMPONENTS * rowCapacity);
        // A Float32Array is ZERO-filled, and zero is a perfectly good coordinate: without this the
        // spare capacity reads back as "placed at the origin" the moment grow() reaches it.
        this.array.fill(Number.NaN);
        // A Uint8Array is zero-filled, and zero is the right default here: unpinned.
        this.pins = new Uint8Array(rowCapacity);
    }

    /**
     * Rows the backing array can hold without reallocating.
     * @returns the current capacity in rows
     */
    get capacity(): number {
        return this.array.length / POSITION_COMPONENTS;
    }

    /**
     * Moves whenever coordinates are written on purpose: by {@link ElementPositions.write}, which
     * every layout, drag and placement goes through, and by {@link ElementPositions.moved}, which a
     * writer that fills the array {@link ElementPositions.view} lends (a GPU readback, a restore)
     * calls once per batch. Seeding a new row and renumbering rows do not move it: those follow
     * the graph, not the arrangement. The undo history reads {@link ElementPositions.changes}
     * instead, which a write of the coordinates a row already holds leaves alone.
     * @returns the generation
     */
    get generation(): number {
        return this.moves;
    }

    /**
     * Like {@link ElementPositions.generation}, but a write that leaves a row's coordinates as they
     * were does not count. The undo history compares it with the count at its last capture to tell
     * whether the lane has moved since (design/undo/undo-design.md 6.4).
     * @returns the count
     */
    get changes(): number {
        return this.changeCount;
    }

    /**
     * Moves when a row that was already placed is drawn somewhere else: a write that changes a
     * placed row's coordinates, a batch written into the lent array, a publish owed. Seeding an
     * unplaced row and renumbering rows leave it alone, so a reader that has to find every row
     * that moved -- the edges at rows drawn with no `Node` -- knows an add or a removal moved none.
     * @returns the count
     * @internal
     */
    get relocations(): number {
        return this.relocationCount;
    }

    /**
     * Say that coordinates were written straight into the lent array.
     * @param written - how many rows were written
     * @param changed - how many of them now hold something else
     * @param rows - the rows that changed, one per change, when the writer listed them
     */
    moved(written = 1, changed = written, rows?: readonly number[]): void {
        this.moves += written;
        this.changeCount += changed;
        this.relocationCount += changed;
        if (rows?.length === changed) {
            this.noteChanged(rows);
        } else if (changed > 0) {
            this.changedRows = null;
            this.changedFrom = this.changeCount;
        }
    }

    /**
     * The rows whose coordinates changed since a {@link ElementPositions.changes} count, one entry
     * per change and a renumbered row under its new number (INVALID_INDEX for one removed since),
     * so a frame that follows the lane updates those nodes and not every node (issue #9164).
     * @param changes - The count the reader last followed.
     * @returns The rows, or null when a write since did not say which rows it changed, or too many
     *     did, and the reader has to read every row.
     */
    rowsChangedSince(changes: number): readonly number[] | null {
        if (changes === this.changeCount) {
            return [];
        }

        if (this.changedRows === null || changes < this.changedFrom || changes > this.changeCount) {
            return null;
        }

        // An indexed copy of the tail: what is copied is what changed, never the log before it.
        const log = this.changedRows;
        const rows: number[] = [];
        for (let at = changes - this.changedFrom; at < log.length; at++) {
            rows.push(log[at]);
        }

        return rows;
    }

    /**
     * Log the rows a write changed, letting the log go once it is long enough that a reader reads
     * every row anyway.
     * @param rows - The rows.
     */
    private noteChanged(rows: readonly number[]): void {
        const log = this.changedRows;
        if (log !== null && log.length + rows.length <= Math.max(MOST_LOGGED, this.rows >>> 4)) {
            pushAll(log, rows);
            return;
        }

        // Too many to follow one by one: a reader from before reads every row, and the log starts again.
        this.changedRows = [];
        this.changedFrom = this.changeCount;
    }

    /**
     * Owe the rows a publish instead of writing them now: a layout whose answer is already drawn
     * from the card (design/rendering/row-renderer.md 4.5) writes no row per frame, and the rows are
     * published the first time anything reads or writes them. `generation` and `changes` do not ask
     * for it, so a frame that only checks whether the lane moved writes nothing. Owing moves
     * `generation`, since the coordinates a reader would get have changed; `changes` moves when the
     * publish is written.
     *
     * A reader of one row need not write them all: `row` answers one row as the publish would write
     * it, so a frame that draws a few rows from the CPU (a label, an arrowhead) costs those rows, not
     * every row of the graph. Once a quarter of the lane's rows were read that way, a read of another row
     * writes the publish instead, so a landing never costs more than about 1.25 times the publish, and a
     * reader that asks {@link ElementPositions.owedReadsSpill} first pays the publish alone.
     * @param publish - Writes the rows; null to owe nothing.
     * @param row - Answers one row as `publish` would write it, or null when every read settles.
     * @internal
     */
    owe(publish: (() => void) | null, row: OwedRow | null = null): void {
        this.owed = publish;
        this.owedRow = publish === null ? null : row;
        this.owedAnswered.clear();
        if (publish !== null) {
            this.moves++;
            this.relocationCount++;
        }
    }

    /**
     * Whether a row is pinned where it is placed: a row an owed publish leaves alone, so reading it
     * needs no {@link ElementPositions.settle}.
     * @param index - node index
     * @returns True when the row is pinned and carries a storable x.
     * @internal
     */
    keeps(index: number): boolean {
        return this.isPinned(index) && this.hasStorableX(POSITION_COMPONENTS * index);
    }

    /**
     * The rows as they stand, without writing an owed publish: only for a reader of rows that
     * publish leaves alone (a layout's pinned rows).
     * @returns The backing array; rows past `count` are not live.
     * @internal
     */
    unsettledView(): Readonly<F32> {
        return this.array;
    }

    /**
     * Take back a publish owed by {@link ElementPositions.owe}, if it is still this one.
     * @param publish - The publish.
     * @internal
     */
    forgive(publish: () => void): void {
        if (this.owed === publish) {
            this.owed = null;
            this.owedRow = null;
            this.owedAnswered.clear();
        }
    }

    /**
     * Whether a publish is owed that {@link ElementPositions.readOwed} can read one row at a time.
     * @returns True when it can.
     * @internal
     */
    get owesRows(): boolean {
        return this.owed !== null && this.owedRow !== null;
    }

    /**
     * Whether reading this many more rows one at a time from the owed publish would end in writing it: a
     * reader about to read that many (both ends of every placed edge) writes it first instead.
     * @param reads - Rows about to be read.
     * @returns True when a publish readable by row is owed and the reads would pass what it answers.
     * @internal
     */
    owedReadsSpill(reads: number): boolean {
        return this.owesRows && this.owedAnswered.size + reads > this.owedLimit();
    }

    /**
     * Distinct rows an owed publish answers one at a time before it is written instead.
     * @returns The count.
     */
    private owedLimit(): number {
        return Math.max(OWED_ROWS_FLOOR, this.rows >> OWED_ROWS_SHIFT);
    }

    /**
     * Read one row as it will stand once the owed publish is written, without writing it: what a
     * reader of a few rows calls while a publish is owed.
     * @param index - node index
     * @param out - the object to fill
     * @param out.x - receives the scene-unit x
     * @param out.y - receives the scene-unit y
     * @param out.z - receives the scene-unit z
     * @returns False when nothing is owed, or the publish cannot answer one row: read the row as usual,
     *     which writes the publish.
     * @internal
     */
    readOwed(index: number, out: { x: number; y: number; z: number }): boolean {
        const written = this.owedAnswer(index, out);
        if (written === false) {
            // the publish leaves this row as it is
            this.copyRow(POSITION_COMPONENTS * index, out);
        }

        return written !== null;
    }

    /** {@link ElementPositions.aheadView}'s rows, and the `moves` and `rows` they were read at. */
    private ahead: F32 | null = null;
    private aheadAt = [-1, -1];
    /**
     * Rows {@link ElementPositions.aheadView} read from an owed publish, ever: what the readers of every row cost
     * while landings are owed.
     * @internal
     */
    rowsReadAhead = 0;

    /**
     * Every live row as it stands once the owed publish is written, read without writing it: for a reader of every
     * row at once that only looks (the pick scan's walk over the rows, a hover under a still pointer), which wrote
     * the whole publish and had the row table repack every row, every third frame of a running layout under a still
     * pointer (issue #11867). Read once per publish owed, and not counted toward the rows the readers of a few rows
     * may read one at a time. With nothing owed it is {@link ElementPositions.view} of every row.
     * @returns Three floats a row, not to be written or kept past the next change; null when the publish cannot answer
     *     one row, when the reader writes it ({@link ElementPositions.view}).
     * @internal
     */
    aheadView(): Readonly<F32> | null {
        const answer = this.owedRow;
        if (this.owed === null) {
            return this.view(this.rows);
        }

        const floats = POSITION_COMPONENTS * this.rows;
        if (answer === null) {
            return null;
        }

        if (this.ahead !== null && this.aheadAt[0] === this.moves && this.aheadAt[1] === this.rows) {
            return this.ahead.subarray(0, floats);
        }

        const ahead = (this.ahead?.length ?? 0) >= floats ? (this.ahead as F32) : new Float32Array(this.array.length);
        const out = this.owedScratch;
        for (let row = 0, at = 0; row < this.rows; row++, at += POSITION_COMPONENTS) {
            const written = answer(row, out);
            if (written === null) {
                return null;
            }

            ahead[at] = written ? out.x : (this.array[at] ?? Number.NaN);
            ahead[at + 1] = written ? out.y : (this.array[at + 1] ?? Number.NaN);
            ahead[at + 2] = written ? out.z : (this.array[at + 2] ?? Number.NaN);
        }

        this.rowsReadAhead += this.rows;
        this.ahead = ahead;
        this.aheadAt = [this.moves, this.rows];
        return ahead.subarray(0, floats);
    }

    /**
     * Whether the owed publish writes this row, read without writing it: a row it writes is one a landing
     * on the card already draws there.
     * @param index - node index
     * @param out - the object to fill with the row's place when the publish writes it
     * @param out.x - receives the scene-unit x
     * @param out.y - receives the scene-unit y
     * @param out.z - receives the scene-unit z
     * @returns True when the publish writes the row; false when nothing is owed, the publish leaves the
     *     row, or it cannot answer one row.
     * @internal
     */
    owedWrites(index: number, out: { x: number; y: number; z: number }): boolean {
        return this.owedAnswer(index, out) === true;
    }

    /**
     * Ask the owed publish about one row, within the reads it is worth.
     * @param index - node index
     * @param out - the object to fill
     * @param out.x - receives the scene-unit x
     * @param out.y - receives the scene-unit y
     * @param out.z - receives the scene-unit z
     * @returns What {@link OwedRow} answers, or null when it is not asked.
     */
    private owedAnswer(index: number, out: { x: number; y: number; z: number }): boolean | null {
        const row = this.owedRow;
        if (this.owed === null || row === null || !Number.isInteger(index) || index < 0 || index >= this.rows) {
            return null;
        }

        // Reading many rows one at a time costs more than writing them all: past that, write the publish.
        const answered = this.owedAnswered;
        if (!answered.has(index)) {
            if (answered.size >= this.owedLimit()) {
                return null;
            }

            answered.add(index);
        }

        this.owedRowsRead++;
        return row(index, out);
    }

    /**
     * Write the publish owed, if any, before the rows are read or written.
     * @returns True when one was written.
     * @internal
     */
    settle(): boolean {
        const publish = this.owed;
        if (publish === null) {
            return false;
        }

        this.owed = null;
        this.owedRow = null;
        this.owedAnswered.clear();
        publish();
        return true;
    }

    /**
     * Rows currently in use. Equals the last snapshot's nodeCount.
     * @returns the live row count
     */
    get count(): number {
        return this.rows;
    }

    /**
     * How many live rows carry real coordinates, by the same test {@link ElementPositions.isPlaced}
     * applies one row at a time.
     *
     * The question behind it is "did the file that loaded this graph place every node?", which is
     * what decides whether the Keep Positions arrangement can be used at all: a fixed layout over a
     * graph where half the rows are NaN draws half a picture. Compare it against
     * {@link ElementPositions.count} to answer that -- equal means every node has somewhere to go.
     *
     * COUNTED ON EVERY READ, and it has to be. The array is lent to the snapshot as a mutable
     * column, so a layout, a drag and a GPU readback all write coordinates without passing through
     * this class; a counter kept up to date by `write()` would miss every one of those and would be
     * most wrong exactly while a layout was running, which is when somebody is asking. The scan is
     * one f32 read per node and touches only the x lane.
     *
     * This is deliberately NOT on `GraphStatistics`. Those are memoized against the snapshot they
     * were computed from, and how many nodes carry a coordinate changes while a layout runs WITHIN
     * one snapshot, so a cached answer would be stale in the one moment it mattered.
     * @returns how many rows in `[0, count)` carry a storable x
     */
    get placedCount(): number {
        this.settle();
        let placed = 0;

        for (let base = 0; base < POSITION_COMPONENTS * this.rows; base += POSITION_COMPONENTS) {
            if (this.hasStorableX(base)) {
                placed++;
            }
        }

        return placed;
    }

    /**
     * The exact view to hand to `snapshot.nodes.set("position", ...)`.
     *
     * Bounded by the LIVE ROW COUNT, like every other row accessor here. `subarray` CLAMPS rather
     * than throwing, so without a check a caller that forgot to `grow()` first would get a short
     * array: E_COLUMN_LENGTH from inside graph-format if it is attached, and a layout that silently
     * places only the first `count` nodes if it is not. Bounding by the CAPACITY instead would hand
     * out a writable window over the spare rows -- rows this class reports unplaced, whose NaN fill
     * every later `grow()` and `remap()` depends on, and whose contents the next growth erases.
     * @param nodeCount - the snapshot's node count
     * @returns a subarray of length `3 * nodeCount` over the same buffer
     * @throws RangeError when `nodeCount` is not a non-negative integer, or exceeds the live count
     */
    view(nodeCount: number): F32 {
        this.settle();
        requireRowCount(nodeCount, "nodeCount");
        if (nodeCount > this.rows) {
            throw new RangeError(
                `ElementPositions: view(${nodeCount}) needs ${nodeCount} live rows but only ${this.rows} exist; call grow(${nodeCount}) first`,
            );
        }

        return this.array.subarray(0, POSITION_COMPONENTS * nodeCount);
    }

    /**
     * Prefix-stable growth: existing rows keep their coordinates, EVERY row at or above the new
     * count is unplaced -- including the spare capacity, which a later grow() will hand out.
     *
     * Past the capacity this REPLACES the array object; see the staleness contract on the class.
     * @param nodeCount - the new row count; may be smaller than the current one (append-only
     *     builders never shrink, but a caller that does gets a truncation, not a throw). `grow(0)`
     *     is how a dataset is discarded while the reserve is kept
     * @throws RangeError when `nodeCount` is not a non-negative integer
     */
    grow(nodeCount: number): void {
        this.settle();
        requireRowCount(nodeCount, "nodeCount");
        if (nodeCount > this.capacity) {
            const capacity = Math.max(this.capacity * 2, nodeCount);
            const next = new Float32Array(POSITION_COMPONENTS * capacity);
            next.set(this.array);
            // From the live ROW COUNT, not from this.array.length: the old array's spare capacity
            // was copied forward by set(), and anything above `rows` is by definition unplaced.
            next.fill(Number.NaN, POSITION_COMPONENTS * this.rows);
            this.array = next;

            const nextPins = new Uint8Array(capacity);
            nextPins.set(this.pins);
            // Same reasoning as the NaN fill above: the old lane's spare capacity came forward
            // with set(), and a pin above the live row count belongs to nobody.
            nextPins.fill(0, this.rows);
            this.pins = nextPins;
        } else if (nodeCount > this.rows) {
            this.array.fill(Number.NaN, POSITION_COMPONENTS * this.rows, POSITION_COMPONENTS * nodeCount);
            this.pins.fill(0, this.rows, nodeCount);
        } else if (nodeCount < this.rows) {
            // Truncation must CLEAR, not merely move the count down. Two ways the abandoned
            // coordinates come back otherwise: a later grow() hands those rows to DIFFERENT nodes
            // already "placed" at the old graph's coordinates, so fillUnplaced() refuses to seed
            // them; and remapArray() walks `min(remap.length, data.length / components)` rows --
            // the CAPACITY, not this count -- so a later remap() copies them into the live space.
            this.array.fill(Number.NaN, POSITION_COMPONENTS * nodeCount, POSITION_COMPONENTS * this.rows);
            // The pin lane is truncated for the same reason, and one more: a pin that came back
            // on a row handed to a different node would hold a node the reader never touched,
            // with nothing on screen saying why it will not move.
            this.pins.fill(0, nodeCount, this.rows);
        }

        this.rows = nodeCount;
    }

    /**
     * Apply a freeze report's `nodeRemap` (previous index space -> new index or INVALID_INDEX).
     *
     * `remapArray` ALLOCATES, so this replaces the array object and collapses the capacity to
     * exactly `nodeCount` (PLAN DECISION 3: a removal is rare and never per frame, so paying one
     * reallocation on the next growth is cheaper than copying the remapped rows a second time into
     * a re-reserved array). Every holder of the old object is stale afterwards, which is why
     * GraphStore re-attaches the column on every freeze and emits `snapshot-replaced`.
     * @param nodeRemap - the report's nodeRemap
     * @param nodeCount - the new snapshot's node count
     * @throws RangeError when `nodeCount` is not a non-negative integer
     */
    remap(nodeRemap: U32, nodeCount: number): void {
        this.settle();
        requireRowCount(nodeCount, "nodeCount");
        this.array = remapArray(this.array, nodeRemap, nodeCount, Number.NaN, POSITION_COMPONENTS);
        // The pin lane moves WITH the coordinates, through the same map in the same call, because
        // a pin that stayed on the old row number would hold whichever node inherited that row.
        this.pins = remapArray(this.pins, nodeRemap, nodeCount, 0, 1);
        this.rows = nodeCount;
        if (this.changedRows !== null) {
            this.changedRows = this.changedRows.map((row) => (row < nodeRemap.length ? nodeRemap[row] : INVALID_INDEX));
        }
    }

    /**
     * Whether the reader has fixed this row's node in place.
     *
     * A row outside the live count is UNPINNED, never pinned, for the same reason
     * {@link ElementPositions.isPlaced} answers false there: a node with no row is a node the
     * graph builder has not taken, and answering "pinned" for one would freeze a node that does
     * not exist yet and that nothing could release.
     * @param index - node index
     * @returns true when the row is inside the live count AND carries a pin
     */
    isPinned(index: number): boolean {
        if (!Number.isInteger(index) || index < 0 || index >= this.rows) {
            return false;
        }

        return this.pins[index] === 1;
    }

    /**
     * Record or release a pin, GROWING the lane to reach the row.
     *
     * It grows rather than throwing for the same reason `LayoutEngine.writeNodePosition` does: a
     * node's index is handed out the moment the graph builder takes its record, but its row only
     * appears when the graph is next frozen, and a reader who drags a node in between would
     * otherwise have the pin thrown away in silence.
     *
     * It REFUSES rather than throwing for an index that is not a row number at all -- the
     * `INVALID_INDEX` a record the builder would not take carries for its whole life, or a
     * negative or fractional number. Pinning happens from a pointer gesture, and a throw on that
     * path takes the frame with it.
     * @param index - node index
     * @param pinned - true to pin, false to release
     * @returns true when the lane was written, false when the index names no row
     */
    setPinned(index: number, pinned: boolean): boolean {
        this.settle();
        if (index === INVALID_INDEX || !Number.isInteger(index) || index < 0) {
            return false;
        }

        if (index >= this.rows) {
            this.grow(index + 1);
        }

        this.pins[index] = pinned ? 1 : 0;
        return true;
    }

    /**
     * How many live rows are pinned.
     * @returns the count of pinned rows in `[0, count)`
     */
    get pinnedCount(): number {
        let pinned = 0;

        for (let row = 0; row < this.rows; row++) {
            if (this.pins[row] === 1) {
                pinned++;
            }
        }

        return pinned;
    }

    /**
     * The exact view to hand to `snapshot.nodes.set("graphty.pinned", ...)`.
     *
     * Bounded by the live row count, like {@link ElementPositions.view} and for the same reasons.
     * @param nodeCount - the snapshot's node count
     * @returns a subarray of length `nodeCount` over the same buffer
     * @throws RangeError when `nodeCount` is not a non-negative integer, or exceeds the live count
     */
    pinnedView(nodeCount: number): U8 {
        requireRowCount(nodeCount, "nodeCount");
        if (nodeCount > this.rows) {
            throw new RangeError(
                `ElementPositions: pinnedView(${nodeCount}) needs ${nodeCount} live rows but only ${this.rows} exist; call grow(${nodeCount}) first`,
            );
        }

        return this.pins.subarray(0, nodeCount);
    }

    /**
     * Report whether a row carries real coordinates.
     *
     * A row outside the live count is UNPLACED, never placed: this predicate is used to decide
     * whether an importer seed may be written, and answering "placed" for a row that does not
     * exist is how a coordinate gets thrown away without an error. So is a row whose x is an
     * infinity, which only a writer that bypassed `write()` -- that is, one writing through the
     * column this array is lent to -- can produce; see the class comment.
     * @param index - node index
     * @returns true when the row is inside the live count AND carries a storable x
     */
    isPlaced(index: number): boolean {
        // one row of an owed publish is read without writing the rest
        if (this.readOwed(index, this.owedScratch)) {
            return isStorableCoordinate(this.owedScratch.x);
        }

        this.settle();
        if (!Number.isInteger(index) || index < 0 || index >= this.rows) {
            return false;
        }

        return this.hasStorableX(POSITION_COMPONENTS * index);
    }

    /**
     * Read one row into a caller-supplied object (14.4 rule 7: never return a shared vector).
     * @param index - node index
     * @param out - the object to fill
     * @param out.x - receives the scene-unit x
     * @param out.y - receives the scene-unit y
     * @param out.z - receives the scene-unit z
     * @throws RangeError when `index` is not an integer in `[0, count)`
     */
    read(index: number, out: { x: number; y: number; z: number }): void {
        if (this.readOwed(index, out)) {
            return;
        }

        this.settle();
        this.copyRow(this.rowBase(index), out);
    }

    /**
     * Copy one row out of the array as it stands.
     * @param base - The offset of the row's x component.
     * @param out - The object to fill.
     * @param out.x - receives the scene-unit x
     * @param out.y - receives the scene-unit y
     * @param out.z - receives the scene-unit z
     */
    private copyRow(base: number, out: { x: number; y: number; z: number }): void {
        // The fallbacks are unreachable for a live row, and NaN rather than 0 so that a future
        // change which makes them reachable reports "unplaced" instead of "at the origin".
        out.x = this.array[base] ?? Number.NaN;
        out.y = this.array[base + 1] ?? Number.NaN;
        out.z = this.array[base + 2] ?? Number.NaN;
    }

    /**
     * Write one row.
     *
     * This is the ONE choke point every layout, every drag and (from E1) every GPU readback goes
     * through, so it is where an unstorable coordinate is stopped. NaN is this class's unplaced
     * marker: letting one in through here would unplace a placed node from the inside, and an
     * infinity would be stored and then reported placed. The test is `isStorableCoordinate`, NOT
     * `Number.isFinite`, because the array is f32: a finite double of 1e39 passes `isFinite` and
     * lands as Infinity. A caller holding such a coordinate has a bug upstream and must drop the
     * update, not hand it on.
     * @param index - node index
     * @param x - scene-unit x
     * @param y - scene-unit y
     * @param z - scene-unit z
     * @throws RangeError when `index` is not an integer in `[0, count)`. A node added since the
     *     last freeze has no row yet: freeze first (which grows this array), then write
     * @throws RangeError when any component is NaN, an infinity, or a double that overflows f32
     */
    write(index: number, x: number, y: number, z: number): void {
        this.settle();
        const base = this.rowBase(index);
        if (!isStorableCoordinate(x) || !isStorableCoordinate(y) || !isStorableCoordinate(z)) {
            throw new RangeError(
                `ElementPositions: row ${String(index)} was written the unstorable coordinate (${String(x)}, ${String(y)}, ${String(z)}); NaN is this class's UNPLACED marker, and an infinity -- including one an f32 overflow produces -- poisons the scene bounds`,
            );
        }

        const { array } = this;
        // Writing back what a row holds changes nothing: an engine that publishes every row after
        // a refresh that stepped nothing would otherwise read to the undo history as a move.
        if (
            array[base] !== Math.fround(x) ||
            array[base + 1] !== Math.fround(y) ||
            array[base + 2] !== Math.fround(z)
        ) {
            this.changeCount++;
            this.relocationCount += this.hasStorableX(base) ? 1 : 0;
            this.noteChanged([index]);
        }

        array[base] = x;
        array[base + 1] = y;
        array[base + 2] = z;
        this.moves++;
    }

    /**
     * Write a row ONLY when it is unplaced. This is how importer-seeded coordinates reach a new
     * node without overwriting anything a layout or a drag already produced.
     *
     * `false` means exactly one thing -- the row was ALREADY PLACED, by the same test `isPlaced()`
     * applies. A row that does not exist yet throws instead of returning `false`, so a caller that
     * seeds before growing finds out rather than losing the coordinate.
     * @param index - node index
     * @param x - scene-unit x
     * @param y - scene-unit y
     * @param z - scene-unit z
     * @returns true when the row was written, false when it was already placed
     * @throws RangeError when `index` is not an integer in `[0, count)`
     * @throws RangeError when any component is NaN, an infinity, or a double that overflows f32,
     *     through `write()`
     */
    fillUnplaced(index: number, x: number, y: number, z: number): boolean {
        this.settle();
        const base = this.rowBase(index);
        if (this.hasStorableX(base)) {
            return false;
        }

        this.write(index, x, y, z);
        // A seed follows the graph rather than moving the arrangement.
        this.moves--;
        return true;
    }

    /**
     * Whether the row at this offset carries a storable x, which is the one test "placed" means.
     * @param base - the array offset of the row's x component
     * @returns true when the stored x is neither NaN nor an infinity
     */
    private hasStorableX(base: number): boolean {
        return isStorableCoordinate(this.array[base] ?? Number.NaN);
    }

    /**
     * The array offset of a live row, rejecting anything else.
     * @param index - node index
     * @returns the offset of the row's x component
     */
    private rowBase(index: number): number {
        if (!Number.isInteger(index) || index < 0 || index >= this.rows) {
            throw new RangeError(
                index === INVALID_INDEX
                    ? "ElementPositions: INVALID_INDEX is the graph-format 'no node' sentinel, not a row"
                    : `ElementPositions: row ${String(index)} is outside the live range [0, ${this.rows})`,
            );
        }

        return POSITION_COMPONENTS * index;
    }
}
