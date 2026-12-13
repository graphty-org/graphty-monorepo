/**
 * Share a link: a private read-only link, an interactive page or an embed opens the project or view with no account.
 * (design/user-research/app-coverage/acceptance/common-functionality.md, "Share a link").
 *
 * The app cannot do this yet, so the one case is pending with the reason. When the capability lands,
 * replace the pending entry with a walk from the start page and checks of its outcome.
 */
export default {
    id: "share-a-link",
    name: "Share a link",
    cases: [
        {
            name: "Share a link",
            pending: [
                {
                    step: 1,
                    action: "A private read-only link, an interactive page or an embed opens the project or view with no account.",
                    reason: "the app has no share control: no private link, interactive page or embed",
                },
            ],
        },
    ],
};
