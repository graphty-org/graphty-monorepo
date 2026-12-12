import type { Channel } from "@graphty/graphty-element/schema";
import { createContext, useContext } from "react";

import { useWorkspaceState } from "../state/WorkspaceContext";
import type { RowContext } from "./PropertyRow";

/**
 * Where the condition cards or property lines below are drawn (a Which row's side and layer rows, a selection step,
 * a Style row's pop-over), so what each keeps in the workspace store is kept apart from another place's on the same
 * field.
 */
export const DraftScope = createContext("");

/**
 * Inside a Style row's settings pop-over: the scope of the row itself, so a line there that opens what the row's own
 * field draws (several layers' binding pop-over) keeps it where the row's field reads it. Undefined outside one.
 */
export const RowScope = createContext<string | undefined>(undefined);

/**
 * Whether a line's link holds several layers' binding pop-over open: the line keeps drawing that link (and so the
 * pop-over) until it closes, though the layers come to hold different values as it writes.
 * @param ctx - the row
 * @param channel - the line's channel
 * @returns whether it is open
 */
export function useLinkBulkOpen(ctx: RowContext, channel: Channel): boolean {
    const key = linkBulkKey(useContext(DraftScope), ctx, channel);
    return useWorkspaceState((state) => key in state.bulkBindings);
}

/**
 * Where a link outside a Field keeps several layers' binding pop-over.
 * @param scope - where the line is drawn
 * @param ctx - the row
 * @param to - the property
 * @returns the key
 */
export function linkBulkKey(scope: string, ctx: RowContext, to: string): string {
    return `${scope}|${ctx.side}:${ctx.row.join(",")}:${to}:link`;
}
