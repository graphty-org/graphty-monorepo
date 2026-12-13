// The app cannot do this shared step yet: its one case is pending, and it turns on when the feature lands.
export default {
    id: "track-community-evolution",
    name: "Track community evolution",
    cases: [
        {
            name: "Track community evolution",
            pending: [
                {
                    step: 1,
                    action: "Match communities across periods and show them as an alluvial diagram",
                    reason: "the app cannot match communities across periods",
                },
            ],
        },
    ],
};
