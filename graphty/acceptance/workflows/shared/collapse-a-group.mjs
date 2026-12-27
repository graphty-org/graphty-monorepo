/**
 * Collapse a group into one node: the members of a group collapse into one node with summed edges,
 * and expand again (design/user-research/app-coverage/acceptance/common-functionality.md, "Collapse
 * a group into one node").
 *
 * The app cannot do this yet, so the one case is pending with the reason. When a form or menu
 * reaches graphty-element's group collapse, replace the pending entry with a walk from the start
 * page and checks of its outcome.
 */
export default {
    id: "collapse-a-group",
    name: "Collapse a group into one node",
    cases: [
        {
            name: "collapse and expand a group",
            pending: [
                {
                    step: 1,
                    action: "Collapse the members of a group into one node with summed edges, then expand it again",
                    reason: "only the AI Assistant reaches graphty-element's group collapse; no form or menu does (the node menu's Collapse undoes a server Expand, not a grouping)",
                },
            ],
        },
    ],
};
