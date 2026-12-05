/**
 * @file The one record of "did a node move since the last edge walk" (issue #10871). The row table writes it at each
 * write that draws a row somewhere new, and the update loop's edge walk reads it.
 */

import { INVALID_INDEX, type U32 } from "@graphty/graph-format";

/** Rows listed before the log says "every row" instead: past this, the walk visits every placed edge anyway. */
const MOST_LISTED = 4096;

/** What moved since the last {@link NodeMoveLog.take}. */
export interface NodeMoves {
    /** Whether any row was drawn somewhere new or a `Node` was built: false lets the walk skip the batched rows. */
    readonly moved: boolean;
    /**
     * The rows moved by something other than their own `Node` (a layout, a transition, a GPU landing): false for
     * none, null for every row, else the rows, under their numbers now.
     */
    readonly rows: readonly number[] | null | false;
}

/**
 * What moved since the edge walk last read: a `Node`'s own row (a walk of the built `Node`s finds it), listed rows,
 * or every row. "Every row" costs nothing, so a GPU landing, which writes no row on the CPU, never lists one.
 */
export class NodeMoveLog {
    /** How many writes the log was told of, ever: unchanged, it holds nothing new (`drawnPositionWrites`). */
    writes = 0;
    /** True from the start: nothing has been walked yet. */
    private moved = true;
    private rows: number[] | null | false = null;

    /** A `Node` placed its own row somewhere new, or a `Node` was built: the walk of the built `Node`s finds it. */
    nodeMoved(): void {
        this.writes++;
        this.moved = true;
    }

    /**
     * Rows moved by something other than their own `Node`.
     * @param rows - The rows.
     */
    rowsMoved(rows: readonly number[]): void {
        const listed = this.listing(rows.length);
        listed?.push(...rows);
    }

    /**
     * One row moved by something other than its own `Node` (a transition's row with no `Node`).
     * @param row - The row.
     */
    rowMoved(row: number): void {
        this.listing(1)?.push(row);
    }

    /**
     * The list to add rows to, or null once it says every row.
     * @param adding - How many rows are about to be added.
     * @returns The list.
     */
    private listing(adding: number): number[] | null {
        this.writes++;
        this.moved = true;
        if (this.rows === null) {
            return null;
        }

        const listed = this.rows === false ? [] : this.rows;
        this.rows = listed.length + adding > MOST_LISTED ? null : listed;
        return this.rows;
    }

    /** Every row may have moved: a GPU landing, a freeze that moved rows the lane cannot name, a clear. */
    everyRowMoved(): void {
        this.writes++;
        this.moved = true;
        this.rows = null;
    }

    /**
     * Follow a freeze that renumbered the rows.
     * @param remap - Old row to new; a dropped row is past the new count.
     */
    renumber(remap: U32): void {
        if (this.rows !== null && this.rows !== false) {
            this.rows = this.rows.map((row) => (row < remap.length ? remap[row] : INVALID_INDEX));
        }
    }

    /**
     * What moved since the last call, which starts the log again.
     * @returns The moves.
     */
    take(): NodeMoves {
        const moves = { moved: this.moved, rows: this.rows };
        this.moved = false;
        this.rows = false;
        return moves;
    }
}
