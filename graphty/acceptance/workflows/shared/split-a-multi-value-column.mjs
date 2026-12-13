/**
 * Split a multi-value column: in the join workspace, the join card "Node per <field>" with a Split
 * delimiter makes one node per value of a cell such as "a;b;c"
 * (design/user-research/app-coverage/acceptance/common-functionality.md, "Split a multi-value column").
 *
 * The join workspace is the source-steps experiment's; without it the app's join screen offers no split.
 * Both cases are pending until a test can open the app with that experiment on.
 */
const EXPERIMENT =
    "the app does this only in the join workspace of the source-steps experiment (?features=source-steps), and the runner turns an experiment on for a whole run (--features), not for one test";

export default {
    id: "split-a-multi-value-column",
    name: "Split a multi-value column",
    cases: [
        {
            name: "Split on ';'",
            pending: [
                {
                    step: 1,
                    action: "Join workspace > 'Node per <field>' > Split on ';' > Done: one node per distinct value, one edge per row and value",
                    reason: EXPERIMENT,
                },
            ],
        },
        {
            name: "Split on '|'",
            pending: [
                {
                    step: 1,
                    action: "Join workspace > 'Node per <field>' > Split on '|' > Done: one node per distinct value, one edge per row and value",
                    reason: EXPERIMENT,
                },
            ],
        },
    ],
};
