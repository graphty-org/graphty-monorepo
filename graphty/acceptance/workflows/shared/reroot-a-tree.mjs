// Pending until the app can do it: A tree reroots on an outgroup or edge.
// When the feature lands, replace the pending case with a walk from the start page and its checks
// (design/user-research/app-coverage/acceptance/common.json, "reroot-a-tree").
export default {
    id: "reroot-a-tree",
    name: "Reroot a tree",
    cases: [
        {
            name: "reroot a tree",
            pending: [{ step: 1, action: "Reroot a tree", reason: "the app cannot do this yet: Missing" }],
        },
    ],
};
