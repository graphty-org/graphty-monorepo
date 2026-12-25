/**
 * Derive a process map: A directly-follows map with frequencies and durations is built from an event log and re-derived when filters change.
 * The app cannot do this yet (missing), so the one case is pending with the reason. When the
 * feature lands, replace the case with a walk through the UI from the start page and its checks.
 */
export default {
    id: "derive-a-process-map",
    name: "Derive a process map",
    cases: [
        {
            name: "Derive a process map",
            pending: [
                {
                    step: 1,
                    action: "A directly-follows map with frequencies and durations is built from an event log and re-derived when filters change.",
                    reason: "No process-map derivation.",
                },
            ],
        },
    ],
};
