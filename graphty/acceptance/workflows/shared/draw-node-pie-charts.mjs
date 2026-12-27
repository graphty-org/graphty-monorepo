/**
 * Draw a pie or chart on each node: Nodes are drawn as pies from a column of value lists.
 * The app cannot do this yet (experiment and open PR), so the one case is pending with the reason. When the
 * feature lands, replace the case with a walk through the UI from the start page and its checks.
 */
export default {
    id: "draw-node-pie-charts",
    name: "Draw a pie or chart on each node",
    cases: [
        {
            name: "Draw a pie or chart on each node",
            pending: [
                {
                    step: 1,
                    action: "Nodes are drawn as pies from a column of value lists.",
                    reason: "Needs the file-styles experiment and open PR 10588 (a node chart replaces the node's shape), not on master.",
                },
            ],
        },
    ],
};
