/**
 * Draw a graph by hand: clicking adds nodes and dragging connects them.
 * (design/user-research/app-coverage/acceptance/common-functionality.md, "Draw a graph by hand").
 *
 * The app cannot do this yet, so the one case is pending with the reason. When the capability lands,
 * replace the pending entry with a walk from the start page and checks of its outcome.
 */
export default {
    id: "draw-a-graph-by-hand",
    name: "Draw a graph by hand",
    cases: [
        {
            name: "Draw a graph by hand",
            pending: [
                {
                    step: 1,
                    action: "Clicking adds nodes and dragging connects them.",
                    reason: "only the Assistant or Paste add nodes and edges; the canvas has no click-to-add or drag-to-connect authoring",
                },
            ],
        },
    ],
};
