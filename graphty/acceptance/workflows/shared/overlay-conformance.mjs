/**
 * Overlay conformance on a model: deviations and fitness numbers are drawn on a process model.
 * (design/user-research/app-coverage/acceptance/common-functionality.md, "Overlay conformance on a model").
 *
 * The app cannot do this yet, so the one case is pending with the reason. When the capability lands,
 * replace the pending entry with a walk from the start page and checks of its outcome.
 */
export default {
    id: "overlay-conformance",
    name: "Overlay conformance on a model",
    cases: [
        {
            name: "Overlay conformance on a model",
            pending: [
                {
                    step: 1,
                    action: "Deviations and fitness numbers are drawn on a process model.",
                    reason: "the app has no process model and no conformance overlay",
                },
            ],
        },
    ],
};
