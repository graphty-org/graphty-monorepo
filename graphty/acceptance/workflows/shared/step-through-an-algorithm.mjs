// The app cannot do this shared step yet: its one case is pending, and it turns on when the feature lands.
export default {
    id: "step-through-an-algorithm",
    name: "Step through an algorithm",
    cases: [
        {
            name: "Step through an algorithm",
            pending: [
                {
                    step: 1,
                    action: "Play an algorithm's steps with previous, next and play",
                    reason: "the app has no way to step through an algorithm's progress, and graphty-element does not offer one either",
                },
            ],
        },
    ],
};
