/**
 * Run a removal sweep: each node or link is removed in turn (or in order, with replicates) and the impact written as a column or survival curve.
 * (design/user-research/app-coverage/acceptance/common-functionality.md, "Run a removal sweep").
 *
 * The app cannot do this yet, so the one case is pending with the reason. When the capability lands,
 * replace the pending entry with a walk from the start page and checks of its outcome.
 */
export default {
    id: "run-a-removal-sweep",
    name: "Run a removal sweep",
    cases: [
        {
            name: "Run a removal sweep",
            pending: [
                {
                    step: 1,
                    action: "Each node or link is removed in turn (or in order, with replicates) and the impact written as a column or survival curve.",
                    reason: "only a single Simulate removing exists; the app has no removal sweep or removal sequence",
                },
            ],
        },
    ],
};
