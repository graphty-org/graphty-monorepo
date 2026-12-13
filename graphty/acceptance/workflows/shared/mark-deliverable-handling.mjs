// Pending until the app can do it: A confidentiality marking every export carries.
// When the feature lands, replace the pending case with a walk from the start page and its checks
// (design/user-research/app-coverage/acceptance/common.json, "mark-deliverable-handling").
export default {
    id: "mark-deliverable-handling",
    name: "Mark exports with a handling marking",
    cases: [
        {
            name: "mark exports with a handling marking",
            pending: [
                {
                    step: 1,
                    action: "Mark exports with a handling marking",
                    reason: "the app cannot do this yet: Missing",
                },
            ],
        },
    ],
};
