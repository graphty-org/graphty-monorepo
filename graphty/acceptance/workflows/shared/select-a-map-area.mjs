// The app cannot do this shared step yet: its one case is pending, and it turns on when the feature lands.
export default {
    id: "select-a-map-area",
    name: "Select an area on the map",
    cases: [
        {
            name: "Select an area on the map",
            pending: [
                {
                    step: 1,
                    action: "Select nodes on the map with a box, lasso, radius or polygon",
                    reason: "graphty-element has box and lasso selection, but the app never turns it on",
                },
            ],
        },
    ],
};
