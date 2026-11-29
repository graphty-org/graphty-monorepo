import type { GraphSession, LoadedSource } from "@graphty/graphty-element/session";

import { useWorkspaceState } from "../state/WorkspaceContext";
import { type FieldSide, tableRoles } from "./words";

/**
 * How a load's rows are read: whether they are nodes or edges, and while edges are being asked for,
 * their two ends.
 * @param source - the load
 * @param ends - the ends held for the load, or null
 * @returns what the rows are, or undefined when the load cannot be read again as one table
 */
export function rowsAreOf(
    source: LoadedSource | undefined,
    ends: { readonly source: string | null; readonly target: string | null } | null,
): FieldSide | undefined {
    if (source?.reloadable !== true) {
        return undefined;
    }
    const tables = Object.values(source.mapping?.tables ?? {});
    const single = tables.length === 1 ? tables[0].rowsAre : undefined;
    return ends === null ? single : "edges";
}

/**
 * Whether a load has settings chosen when its rows are read (`ReadAsRows`): it can be read again
 * and has a table to choose them for.
 * @param session - the element's session
 * @param source - the load
 * @returns true when it has
 */
export function hasReadAs(session: GraphSession, source: LoadedSource): boolean {
    if (source.reloadable !== true) {
        return false;
    }
    const shared = session.data.lastImport()?.kinds?.sharedIds ?? 0;
    return (
        rowsAreOf(source, null) !== undefined ||
        tableRoles(source, "nodes") !== undefined ||
        tableRoles(source, "edges") !== undefined ||
        shared > 0
    );
}

/**
 * The ends a reader is picking for a load whose rows were just said to be edges, or null.
 * @param source - the load
 * @returns the held ends
 */
export function useHeldEnds(
    source: LoadedSource | undefined,
): { readonly source: string | null; readonly target: string | null } | null {
    const held = useWorkspaceState((state) => state.ends);
    return source !== undefined && held?.load === source.key ? held : null;
}
