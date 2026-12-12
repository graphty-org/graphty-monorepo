/**
 * Merge matching nodes from two sources: a join of type "Merge <B> nodes into <A>" makes nodes that share
 * a key one node, resolves "Both have" cells by a chosen rule and keeps each edge's source
 * (design/user-research/app-coverage/acceptance/common-functionality.md, "Merge matching nodes from two
 * sources").
 *
 * The merge join type is the join workspace's, which is the source-steps experiment's; the app's join
 * screen without it has no merge type. The Table has no control that merges duplicate nodes (graphty-element's
 * data.mergeNodes is not offered anywhere in the app). Every case is pending.
 */
const EXPERIMENT =
    "the app does this only in the join workspace of the source-steps experiment (?features=source-steps), and the runner turns an experiment on for a whole run (--features), not for one test";

export default {
    id: "merge-matching-nodes",
    name: "Merge matching nodes from two sources",
    cases: [
        {
            name: "alias / synonym table",
            pending: [
                {
                    step: 1,
                    action: "Join workspace > 'Merge <B> nodes into <A>' through an alias table > key > Both-have rule > Done: node count is A + B - matched",
                    reason: EXPERIMENT,
                },
            ],
        },
        {
            name: "two versions of a network",
            pending: [
                {
                    step: 1,
                    action: "Join workspace > 'Merge <B> nodes into <A>' on two versions of one network > Both-have rule > Done: merged values follow the rule, edges keep their source",
                    reason: EXPERIMENT,
                },
            ],
        },
        {
            name: "spelling variants via the Table's duplicate fix",
            pending: [
                {
                    step: 1,
                    action: "Table > pick nodes that are spelling variants of one name > merge them into one node",
                    reason: "the Table offers no duplicate fix: graphty-element's data.mergeNodes has no control in the app",
                },
            ],
        },
    ],
};
