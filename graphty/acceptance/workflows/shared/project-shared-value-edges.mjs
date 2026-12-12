/**
 * Project a membership table into edges: in the join workspace, the join type "Edge between <items>
 * sharing <field>" makes one-mode edges from a two-mode table, with Minimum shared and a cap on nodes per
 * value (design/user-research/app-coverage/acceptance/common-functionality.md, "Project a membership table
 * into edges").
 *
 * The join workspace is the source-steps experiment's; without it the app's join screen offers no
 * projection. Both cases are pending until a test can open the app with that experiment on.
 */
const EXPERIMENT =
    "the app does this only in the join workspace of the source-steps experiment (?features=source-steps), and the runner turns an experiment on for a whole run (--features), not for one test";

export default {
    id: "project-shared-value-edges",
    name: "Project a membership table into edges",
    cases: [
        {
            name: "Minimum shared 1",
            pending: [
                {
                    step: 1,
                    action: "Join workspace > join type 'Edge between <items> sharing <field>' > Minimum shared 1 > Done: an edge between every two items sharing a value, weighted by how many they share",
                    reason: EXPERIMENT,
                },
            ],
        },
        {
            name: "Minimum shared 2 with a per-value cap",
            pending: [
                {
                    step: 1,
                    action: "Join workspace > 'Edge between <items> sharing <field>' > Minimum shared 2 > Max nodes per value > Done: edges only between items sharing at least 2 values, none from a value over the cap",
                    reason: EXPERIMENT,
                },
            ],
        },
    ],
};
