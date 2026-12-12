// Pending until the app can do it: Nodes aggregate to groups with small-cell suppression.
// When the feature lands, replace the pending case with a walk from the start page and its checks
// (design/user-research/app-coverage/acceptance/common.json, "aggregate-to-groups").
export default {
    id: "aggregate-to-groups",
    name: "Aggregate to group level",
    cases: [
        {
            name: "aggregate to group level",
            pending: [
                {
                    step: 1,
                    action: "Aggregate to group level",
                    reason: "the app cannot do this yet: Missing (collapse only through the Assistant)",
                },
            ],
        },
    ],
};
