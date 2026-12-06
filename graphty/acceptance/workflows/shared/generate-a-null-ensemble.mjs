/**
 * Generate a null-model ensemble: randomized graphs that keep degrees or totals are generated for comparison.
 * (design/user-research/app-coverage/acceptance/common-functionality.md, "Generate a null-model ensemble").
 *
 * The app cannot do this yet, so the one case is pending with the reason. When the capability lands,
 * replace the pending entry with a walk from the start page and checks of its outcome.
 */
export default {
    id: "generate-a-null-ensemble",
    name: "Generate a null-model ensemble",
    cases: [
        {
            name: "Generate a null-model ensemble",
            pending: [
                {
                    step: 1,
                    action: "Randomized graphs that keep degrees or totals are generated for comparison.",
                    reason: "the app has no control that generates randomized null-model graphs",
                },
            ],
        },
    ],
};
