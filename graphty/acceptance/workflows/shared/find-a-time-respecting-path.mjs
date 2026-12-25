/**
 * Find a time-respecting path: A shortest path in event-time order.
 * The app cannot do this yet (assistant only), so the one case is pending with the reason. When the
 * feature lands, replace the case with a walk through the UI from the start page and its checks.
 */
export default {
    id: "find-a-time-respecting-path",
    name: "Find a time-respecting path",
    cases: [
        {
            name: "Find a time-respecting path",
            pending: [
                {
                    step: 1,
                    action: "A shortest path in event-time order.",
                    reason: "graphty-element's path takes a time order, but the Path form hides it; only the Assistant reaches it.",
                },
            ],
        },
    ],
};
