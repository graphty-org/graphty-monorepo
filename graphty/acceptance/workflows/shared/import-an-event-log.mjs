/**
 * Import an event log: An event log opens with case, activity, timestamp and resource roles.
 * The app cannot do this yet (missing), so the one case is pending with the reason. When the
 * feature lands, replace the case with a walk through the UI from the start page and its checks.
 */
export default {
    id: "import-an-event-log",
    name: "Import an event log",
    cases: [
        {
            name: "Import an event log",
            pending: [
                {
                    step: 1,
                    action: "An event log opens with case, activity, timestamp and resource roles.",
                    reason: "No event-log import.",
                },
            ],
        },
    ],
};
