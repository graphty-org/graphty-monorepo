/**
 * Ask the AI Assistant: a plain-language request to the Assistant changes the graph or answers it,
 * with its steps listed (design/user-research/app-coverage/acceptance/common-functionality.md,
 * "Ask the AI Assistant").
 *
 * The run cannot test it yet, so the one case is pending with the reason. When a recorded or local
 * provider is available to the run, replace the pending entry with a walk from the start page and
 * checks of its outcome.
 */
export default {
    id: "ask-the-assistant",
    name: "Ask the AI Assistant",
    cases: [
        {
            name: "a plain-language request",
            pending: [
                {
                    step: 1,
                    action: "Ask the Assistant in plain language; it changes the graph or answers, and lists its steps",
                    reason: "the Assistant needs a cloud provider key and sends data to that provider; acceptance tests run with no key, so it is testable only with a recorded or local provider",
                },
            ],
        },
    ],
};
