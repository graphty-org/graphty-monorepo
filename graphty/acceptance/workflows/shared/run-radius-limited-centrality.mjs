// The app cannot do this shared step yet: its one case is pending, and it turns on when the feature lands.
export default {
    id: "run-radius-limited-centrality",
    name: "Run radius-limited centrality",
    cases: [
        {
            name: "Run radius-limited centrality",
            pending: [
                {
                    step: 1,
                    action: "Run betweenness and closeness limited to a distance radius, one result column per radius",
                    reason: "betweenness takes no distance radius, and closeness's radius (the algorithms package's cutoff option) is not exposed by graphty-element or the app, so there is no result column per radius",
                },
            ],
        },
    ],
};
