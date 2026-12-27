// The app cannot do this shared step yet: its one case is pending, and it turns on when the feature lands.
export default {
    id: "simulate-a-cascade",
    name: "Simulate a cascade",
    cases: [
        {
            name: "Simulate a cascade",
            pending: [
                {
                    step: 1,
                    action: "Run a threshold cascade or DebtRank in rounds",
                    reason: "no cascade simulation exists in the app or in any graphty package",
                },
            ],
        },
    ],
};
