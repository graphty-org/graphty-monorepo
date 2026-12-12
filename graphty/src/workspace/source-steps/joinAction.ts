import type { GraphSession, NodeId } from "@graphty/graphty-element/session";

import type { AttributeAction } from "../data-place/attributeActions";
import { sourceStepsOn } from "../features";
import type { WorkspaceStore } from "../state/store";
import { nodeSpace, openJoinWorkspace } from "./join";
import { JOIN_WORDS } from "./words";

/**
 * The inspector's Join on a node, an item of its "..." menu: opens the join workspace with a card
 * whose node 1 is the node's type, on its key. Only with the source-steps experiment on and a node
 * the element keyed in a space.
 * @param session - the element's session.
 * @param store - the chrome store.
 * @param id - the inspected node, if one is.
 * @returns the verb, or none.
 */
export function nodeJoinAction(
    session: GraphSession,
    store: WorkspaceStore,
    id: NodeId | undefined,
): AttributeAction[] {
    const space = id === undefined || !sourceStepsOn(session) ? null : nodeSpace(session, id);
    if (space === null) {
        return [];
    }
    return [
        {
            label: JOIN_WORDS.join,
            disabledReason: null,
            run: () => {
                openJoinWorkspace(store, { into: space });
            },
        },
    ];
}
