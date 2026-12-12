// The app cannot do this shared step yet: its one case is pending, and it turns on when the feature lands.
export default {
    id: "export-per-window-metrics",
    name: "Export metrics for every window",
    cases: [
        {
            name: "Export metrics for every window",
            pending: [
                {
                    step: 1,
                    action: "Export the metrics of every timeline window as one table",
                    reason: "only one window's metrics can be exported at a time",
                },
            ],
        },
    ],
};
