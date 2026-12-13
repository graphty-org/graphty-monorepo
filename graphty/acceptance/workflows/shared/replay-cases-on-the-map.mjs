/**
 * Replay cases on the map: cases animate as tokens along the process map.
 * (design/user-research/app-coverage/acceptance/common-functionality.md, "Replay cases on the map").
 *
 * The app cannot do this yet, so the one case is pending with the reason. When the capability lands,
 * replace the pending entry with a walk from the start page and checks of its outcome.
 */
export default {
    id: "replay-cases-on-the-map",
    name: "Replay cases on the map",
    cases: [
        {
            name: "Replay cases on the map",
            pending: [
                {
                    step: 1,
                    action: "Cases animate as tokens along the process map.",
                    reason: "the app has no process map and no case replay",
                },
            ],
        },
    ],
};
