// The app cannot do this shared step yet: its one case is pending, and it turns on when the feature lands.
export default {
    id: "search-for-a-pattern",
    name: "Search for a pattern",
    cases: [
        {
            name: "Search for a pattern",
            pending: [
                {
                    step: 1,
                    action: "Type a pattern or motif and list its matches",
                    reason: "the app has no pattern or motif search; only its Every route (match every node or edge) exists",
                },
            ],
        },
    ],
};
