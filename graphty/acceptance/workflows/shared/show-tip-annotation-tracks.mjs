// Pending until the app can do it: Strips or bars aligned beside tree tips.
// When the feature lands, replace the pending case with a walk from the start page and its checks
// (design/user-research/app-coverage/acceptance/common.json, "show-tip-annotation-tracks").
export default {
    id: "show-tip-annotation-tracks",
    name: "Show tip annotation tracks",
    cases: [
        {
            name: "show tip annotation tracks",
            pending: [{ step: 1, action: "Show tip annotation tracks", reason: "the app cannot do this yet: Missing" }],
        },
    ],
};
