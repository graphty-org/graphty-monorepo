/**
 * Load a set of graphs: a set of per-subject graphs loads with a covariate table.
 * (design/user-research/app-coverage/acceptance/common-functionality.md, "Load a set of graphs").
 *
 * The app cannot do this yet, so the one case is pending with the reason. When the capability lands,
 * replace the pending entry with a walk from the start page and checks of its outcome.
 */
export default {
    id: "load-a-graph-set",
    name: "Load a set of graphs",
    cases: [
        {
            name: "Load a set of graphs",
            pending: [
                {
                    step: 1,
                    action: "A set of per-subject graphs loads with a covariate table.",
                    reason: "the app opens one graph at a time; it has no way to load a set of graphs with a covariate table",
                },
            ],
        },
    ],
};
