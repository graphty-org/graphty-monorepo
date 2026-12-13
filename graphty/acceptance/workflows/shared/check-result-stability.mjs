/**
 * Check result stability: centrality or community results are rerun by subsampling or bootstrap to show their stability.
 * (design/user-research/app-coverage/acceptance/common-functionality.md, "Check result stability").
 *
 * The app cannot do this yet, so the one case is pending with the reason. When the capability lands,
 * replace the pending entry with a walk from the start page and checks of its outcome.
 */
export default {
    id: "check-result-stability",
    name: "Check result stability",
    cases: [
        {
            name: "Check result stability",
            pending: [
                {
                    step: 1,
                    action: "Centrality or community results are rerun by subsampling or bootstrap to show their stability.",
                    reason: "graphty-element has runs.stability and runs.sweep, but no app control reaches them",
                },
            ],
        },
    ],
};
