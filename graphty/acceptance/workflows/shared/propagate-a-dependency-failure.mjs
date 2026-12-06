// The app cannot do this shared step yet: its one case is pending, and it turns on when the feature lands.
export default {
    id: "propagate-a-dependency-failure",
    name: "Propagate a dependency failure",
    cases: [
        {
            name: "Propagate a dependency failure",
            pending: [
                {
                    step: 1,
                    action: "Fail one node and see the failure propagate through required inputs, honoring alternates",
                    reason: "no dependency-failure propagation exists in the app or in any graphty package",
                },
            ],
        },
    ],
};
