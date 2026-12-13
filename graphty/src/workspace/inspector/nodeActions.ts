import type { GraphSession, NodeId } from "@graphty/graphty-element/session";

import type { AttributeAction } from "../data-place/attributeActions";
import { copyText } from "../data-place/resultItems";
import { orNotice } from "../graph-place/actions";
import type { WorkspaceStore } from "../state/store";

/** The element's events after which a node may be pinned or let go: a pin, a drag, an undo, a load. */
export const PIN_EVENTS = ["history:changed", "project:changed"] as const;

/**
 * A node's verbs for its "..." menu (tier1-design.md section 2.7: the inspector holds no verb
 * buttons): Pin (or Unpin) holds it where it is through graphty-element's `session.positions`, so a
 * layout leaves it there; Copy id puts its id on the clipboard.
 * @param session - the element's session.
 * @param store - the chrome store.
 * @param id - the node, or undefined when no single node is inspected.
 * @returns the verbs, none when no node is inspected.
 */
export function nodeActions(session: GraphSession, store: WorkspaceStore, id: NodeId | undefined): AttributeAction[] {
    if (id === undefined) {
        return [];
    }
    const { positions } = session;
    const pinned = positions.pinned.has(id);
    const pinWord = pinned ? "Unpin" : "Pin";
    return [
        {
            label: pinWord,
            disabledReason: null,
            run: () => {
                void orNotice(store, pinWord.toLowerCase(), pinned ? positions.unpin([id]) : positions.pin([id]));
            },
        },
        {
            label: "Copy id",
            disabledReason: null,
            run: () => {
                copyText(store, "id", String(id));
            },
        },
    ];
}
