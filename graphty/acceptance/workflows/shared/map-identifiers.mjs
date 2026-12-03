/**
 * Map identifiers between namespaces: node ids mapped between namespaces or releases, with the ids that
 * did not match listed (design/user-research/app-coverage/acceptance/common-functionality.md,
 * "Map identifiers between namespaces"). The app cannot do this yet, so the one case is pending.
 */
export default {
    id: "map-identifiers",
    name: "Map identifiers between namespaces",
    cases: [
        {
            name: "map ids and list the unmatched ones",
            pending: [
                {
                    step: 1,
                    action: "Map node ids from one namespace or release to another and read the list of unmatched ids",
                    reason: "missing in the app: there is no identifier mapping",
                },
            ],
        },
    ],
};
