/**
 * Export node positions: the layout's coordinates written out as node columns
 * (design/user-research/app-coverage/acceptance/common-functionality.md, "Export node positions").
 * The app cannot do this yet, so the one case is pending; give it a walk and checks when it can.
 */
export default {
    id: "export-node-positions",
    name: "Export node positions",
    cases: [
        {
            name: "layout coordinates as node columns",
            pending: [
                {
                    step: 1,
                    action: "Export the graph with each node's layout coordinates as node columns",
                    reason:
                        "missing in the app: the CSV exporters drop the position role " +
                        "(graph-io/src/formats/csv/exporter.ts, SKIPPED_ROLES), so no table export carries x and y " +
                        "columns; only the graphology and vis.js JSON variants and GEXF write positions",
                },
            ],
        },
    ],
};
