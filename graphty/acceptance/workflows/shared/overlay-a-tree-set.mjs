// Pending until the app can do it: Many trees overlay on shared tips.
// When the feature lands, replace the pending case with a walk from the start page and its checks
// (design/user-research/app-coverage/acceptance/common.json, "overlay-a-tree-set").
export default {
    id: "overlay-a-tree-set",
    name: "Overlay a set of trees",
    cases: [
        {
            name: "overlay a set of trees",
            pending: [{ step: 1, action: "Overlay a set of trees", reason: "the app cannot do this yet: Missing" }],
        },
    ],
};
