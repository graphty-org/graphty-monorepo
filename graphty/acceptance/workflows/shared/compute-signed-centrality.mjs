// Pending until the app can do it: Strength and expected influence on signed weights.
// When the feature lands, replace the pending case with a walk from the start page and its checks
// (design/user-research/app-coverage/acceptance/common.json, "compute-signed-centrality").
export default {
    id: "compute-signed-centrality",
    name: "Compute signed centrality",
    cases: [
        {
            name: "compute signed centrality",
            pending: [{ step: 1, action: "Compute signed centrality", reason: "the app cannot do this yet: Missing" }],
        },
    ],
};
