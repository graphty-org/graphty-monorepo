/**
 * Record a dataset version: a source records its release or materialization version.
 * (design/user-research/app-coverage/acceptance/common-functionality.md, "Record a dataset version").
 *
 * The app cannot do this yet, so the one case is pending with the reason. When the capability lands,
 * replace the pending entry with a walk from the start page and checks of its outcome.
 */
export default {
    id: "record-a-dataset-version",
    name: "Record a dataset version",
    cases: [
        {
            name: "Record a dataset version",
            pending: [
                {
                    step: 1,
                    action: "A source records its release or materialization version.",
                    reason: "the app has no control that records a source's release or materialization version",
                },
            ],
        },
    ],
};
