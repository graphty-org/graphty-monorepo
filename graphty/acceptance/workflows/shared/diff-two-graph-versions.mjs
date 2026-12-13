// The app cannot do this shared step yet: its one case is pending, and it turns on when the feature lands.
export default {
    id: "diff-two-graph-versions",
    name: "Diff two graph versions",
    cases: [
        {
            name: "Diff two graph versions",
            pending: [
                {
                    step: 1,
                    action: "Open two versions of a graph and see their differences",
                    reason: "graphty-element has a compare join, but the app never reaches it",
                },
            ],
        },
    ],
};
