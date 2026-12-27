/**
 * Drill into a case: A case's event history or a named set of cases opens.
 * The app cannot do this yet (missing), so the one case is pending with the reason. When the
 * feature lands, replace the case with a walk through the UI from the start page and its checks.
 */
export default {
    id: "drill-into-a-case",
    name: "Drill into a case",
    cases: [
        {
            name: "Drill into a case",
            pending: [
                {
                    step: 1,
                    action: "A case's event history or a named set of cases opens.",
                    reason: "Missing.",
                },
            ],
        },
    ],
};
