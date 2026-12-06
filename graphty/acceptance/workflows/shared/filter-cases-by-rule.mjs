/**
 * Filter cases by a rule: follower rules, endpoints and four-eyes conditions select cases.
 * (design/user-research/app-coverage/acceptance/common-functionality.md, "Filter cases by a rule").
 *
 * The app cannot do this yet, so the one case is pending with the reason. When the capability lands,
 * replace the pending entry with a walk from the start page and checks of its outcome.
 */
export default {
    id: "filter-cases-by-rule",
    name: "Filter cases by a rule",
    cases: [
        {
            name: "Filter cases by a rule",
            pending: [
                {
                    step: 1,
                    action: "Follower rules, endpoints and four-eyes conditions select cases.",
                    reason: "the app has no control that selects event-log cases by a rule",
                },
            ],
        },
    ],
};
