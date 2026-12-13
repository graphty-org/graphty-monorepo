// Pending until the app can do it: A host app sets the active node and gets clicked ids back.
// When the feature lands, replace the pending case with a walk from the start page and its checks
// (design/user-research/app-coverage/acceptance/common.json, "follow-a-host-active-item").
export default {
    id: "follow-a-host-active-item",
    name: "Follow a host's active item",
    cases: [
        {
            name: "follow a host's active item",
            pending: [
                {
                    step: 1,
                    action: "Follow a host's active item",
                    reason: "the app has no way to do this yet (only graphty-element can): graphty-element has selection API and events; the app has no host input",
                },
            ],
        },
    ],
};
