// The app cannot do this shared step yet: its one case is pending, and it turns on when the feature lands.
export default {
    id: "build-a-network-per-window",
    name: "Build one network per time window",
    cases: [
        {
            name: "Build one network per time window",
            pending: [
                {
                    step: 1,
                    action: "Build one network per time slice and show them as small multiples",
                    reason: "the app cannot build one network per time window or show small multiples",
                },
            ],
        },
    ],
};
