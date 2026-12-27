// Pending until the app can do it: In, out, net and gross flows per place and two-way pair merge.
// When the feature lands, replace the pending case with a walk from the start page and its checks
// (design/user-research/app-coverage/acceptance/common.json, "compute-flow-balances").
export default {
    id: "compute-flow-balances",
    name: "Compute flow balances",
    cases: [
        {
            name: "compute flow balances",
            pending: [{ step: 1, action: "Compute flow balances", reason: "the app cannot do this yet: Missing" }],
        },
    ],
};
