/**
 * Refresh or load more from a network source: a network or web-address source's menu in the Data place
 * reads it again ("Refresh") or fetches its next page ("Load more")
 * (design/user-research/app-coverage/acceptance/common-functionality.md, "Refresh or load more from a
 * network source").
 *
 * Every variant needs a network source that answers differently on a second read. The run serves only the
 * app's build and stays offline, and a walk may not answer the page's requests itself, so each case is
 * pending until a test server for network sources is part of the run.
 */
const OFFLINE =
    "needs a network source that answers a changed result on a second read; the run serves only the app's build and stays offline, with no test server for network sources";

export default {
    id: "refresh-a-network-source",
    name: "Refresh or load more from a network source",
    cases: [
        {
            name: "Refresh",
            pending: [
                {
                    step: 1,
                    action: "Data place > Sources > a network source's menu > Refresh: counts change by the receipt's '+N -M, K changed', node ids kept",
                    reason: OFFLINE,
                },
            ],
        },
        {
            name: "Load more",
            pending: [
                {
                    step: 1,
                    action: "Data place > Sources > a capped network source's menu > Load more: the next page is added",
                    reason: OFFLINE,
                },
            ],
        },
        {
            name: "read the capped mark",
            pending: [
                {
                    step: 1,
                    action: "Data place > Sources: a network source that stopped at its cap is marked as capped",
                    reason: OFFLINE,
                },
            ],
        },
    ],
};
