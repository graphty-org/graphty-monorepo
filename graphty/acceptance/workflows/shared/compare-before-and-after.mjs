/**
 * Compare before and after a join: while a join or a replace is a draft in the join workspace, its
 * header's Before / After switch (key B) shows the graph before and after it, and the key lists merged,
 * new, removed and changed items (design/user-research/app-coverage/acceptance/common-functionality.md,
 * "Compare before and after a join").
 *
 * The join workspace is the source-steps experiment's; without it the app's join screen has no Before /
 * After switch. Both cases are pending until a test can open the app with that experiment on.
 */
const EXPERIMENT =
    "the app does this only in the join workspace of the source-steps experiment (?features=source-steps), and the runner turns an experiment on for a whole run (--features), not for one test";

export default {
    id: "compare-before-and-after",
    name: "Compare before and after a join",
    cases: [
        {
            name: "after a merge",
            pending: [
                {
                    step: 1,
                    action: "Join workspace on a merge draft > Before / After (B): Before shows the counts before the join, After the joined graph's; the key's merged / new / changed counts equal the join report",
                    reason: EXPERIMENT,
                },
            ],
        },
        {
            name: "after a replace",
            pending: [
                {
                    step: 1,
                    action: "A source's menu > Replace with file... in the join workspace > Before / After (B): the key's new / removed / changed counts equal the replace's difference",
                    reason: EXPERIMENT,
                },
            ],
        },
    ],
};
