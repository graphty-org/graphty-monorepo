import type { Vector3 } from "@babylonjs/core/Maths/math.vector.js";

import { writableLane } from "../data/lane";
import { type DataManager, dataManagerInternals } from "../managers/DataManager";
import { nodeMeshMoves } from "./PickService";
import type { RowTable } from "./RowTable";

/** How many counts {@link drawnPositionWrites} writes before the held nodes' positions. */
export const DRAWN_POSITION_WRITES = 8;

/** A number for each row table, so a table replaced by another is a change. */
const tableIds = new WeakMap<RowTable, number>();
let tables = 0;

/**
 * The counts of every write that can move where a node is drawn (`Node.drawnPosition`), read without visiting a
 * node: a node's own mesh moves only through `Node.setMeshPosition`, a new mesh or a switch in or out of a batch
 * (`nodeMeshMoves`; the `local/node-position-funnel` lint rule keeps those the only writers), a batched row only
 * through its row table (`moves`, and its move log's `writes`) or the lane it reads an owed publish from, and a new node is counted by
 * `nodesBuilt`. A consumer that read a node's mesh (`Node.mesh`) can move it with no method of ours, so those
 * nodes, and only those, are read each time: their x, y and z each, so a swap of two of them is a change too. While
 * none of them changed, no node is drawn anywhere new, so a frame at rest walks no node to find out (issue #10582).
 * @param dataManager - The graph's data.
 * @param table - Its row table, if it has one.
 * @param held - The nodes whose mesh a consumer read (`UpdateManager.nodesWithHeldMeshes`).
 * @param into - Filled with the counts, {@link DRAWN_POSITION_WRITES} of them, then `extra` slots the caller fills,
 * then x, y and z of each held node; its length is set to fit.
 * @param extra - How many slots after the counts the caller keeps for its own counts.
 * @returns `into`.
 */
export function drawnPositionWrites(
    dataManager: DataManager,
    table: RowTable | null | undefined,
    held: Iterable<{ readonly drawnPosition: Readonly<Vector3> }>,
    into: number[],
    extra = 0,
): number[] {
    const lane = writableLane(dataManager);
    into[0] = nodeMeshMoves.count;
    into[1] = table?.moves ?? -1;
    into[2] = table?.moveLog.writes ?? -1;
    into[3] = dataManagerInternals.nodesBuilt(dataManager);
    into[4] = dataManager.nodes.size;
    into[5] = lane?.relocations ?? -1;
    into[6] = lane?.changes ?? -1;
    let id = -1;
    if (table) {
        id = tableIds.get(table) ?? ++tables;
        tableIds.set(table, id);
    }

    into[7] = id;
    let at = DRAWN_POSITION_WRITES + extra;
    for (const node of held) {
        const { x, y, z } = node.drawnPosition;
        into[at++] = x;
        into[at++] = y;
        into[at++] = z;
    }

    into.length = at;
    return into;
}

/**
 * Whether two readings of {@link drawnPositionWrites} are the same.
 * @param a - One.
 * @param b - The other.
 * @returns True when they are as long and every count is equal (a NaN never is).
 */
export function sameWrites(a: readonly number[], b: readonly number[]): boolean {
    if (a.length !== b.length) {
        return false;
    }

    for (let at = 0; at < a.length; at++) {
        if (a[at] !== b[at]) {
            return false;
        }
    }

    return true;
}
