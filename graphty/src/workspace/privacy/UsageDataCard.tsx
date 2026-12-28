import { Anchor, Button, CloseButton, Group, Paper, Stack, Text } from "@mantine/core";
import React, { type RefObject, useEffect, useRef, useState } from "react";

import { useWorkspace } from "../state/WorkspaceContext";
import { ANONYMOUS_COUNTS, answerUsageData, type UsageAnswer, useAnalyticsSends, useUsageAnswer } from "./usageData";
import { UsageDataText } from "./UsageDataText";

/** The line after an answer, by the answer, where the page sends PostHog nothing. */
const ANSWER_WORDS: Record<UsageAnswer, string> = {
    share: "Thank you. Usage data is on, with content masked.",
    declined: "Usage data stays off.",
};

/** The line after an answer, by the answer, where the page sends PostHog. */
const ANALYTICS_ANSWER_WORDS: Record<UsageAnswer, string> = {
    ...ANSWER_WORDS,
    declined: "Usage data stays off. Anonymous counts are still sent.",
};

/**
 * The usage data question (tier1-design.md section 2.11), pinned to the foot of the window on
 * every page -- the start screen or an open project -- until it is answered, so a first visit is
 * asked wherever it lands. It never blocks: a sample can be opened first. Where the page sends
 * PostHog, anonymous counts (PostHog's cookieless mode) are sent whatever the answer, and Share
 * switches PostHog to its shared mode and adds Sentry; elsewhere nothing is collected until the
 * reader answers. After an answer, one line says what was chosen and where to change it, until it is
 * closed; an answer from an earlier visit shows nothing.
 * @param props - Component props
 * @param props.returnFocus - Where focus goes when the answer line is closed from inside it, else
 * the drawing
 * @returns The question, the answer line, or nothing
 */
export function UsageDataCard({
    returnFocus,
}: Readonly<{ returnFocus?: RefObject<HTMLElement | null> }>): React.JSX.Element | null {
    const { run, store, element } = useWorkspace();
    const answer = useUsageAnswer();
    const analytics = useAnalyticsSends();
    const words = analytics ? ANALYTICS_ANSWER_WORDS : ANSWER_WORDS;
    // on reload: fresh: notice: the answer line is said only after an answer given on this page
    const [answeredNow, setAnsweredNow] = useState(false);
    // on reload: fresh: notice: the answer line closed
    const [closed, setClosed] = useState(false);
    // The button pressed goes with the question: when it held focus, the answer line's close takes it.
    // on reload: fresh: pointer: where focus goes with the answer line
    const [focusClose, setFocusClose] = useState(false);
    const card = useRef<HTMLDivElement>(null);
    // An answer given now that no longer holds: a Share clicked before site.json loaded, which reads as
    // unanswered once it switches PostHog on (usageData.ts). The question is asked again, focus that
    // was on the answer line moves to it, and the status line says so. Read before the answer line
    // leaves the page, while focus is still on it.
    // on reload: fresh: read: the answer is read again from the browser's storage
    const [shownAnswer, setShownAnswer] = useState(answer);
    // on reload: fresh: pointer: where focus goes with the question asked again
    const [focusQuestion, setFocusQuestion] = useState(false);
    // on reload: fresh: notice: the status line saying the question is asked again
    const [askedAgain, setAskedAgain] = useState(false);
    if (shownAnswer !== answer) {
        setShownAnswer(answer);
        if (answer === null && answeredNow) {
            setFocusQuestion(!closed && (document.activeElement?.closest(".ws-usage-notice") ?? null) !== null);
            setAnsweredNow(false);
            setClosed(false);
            setAskedAgain(true);
        }
    }
    useEffect(() => {
        if (askedAgain) {
            store.set({ announcement: "Usage data is off again. Please answer the question again." });
        }
    }, [askedAgain, store]);
    const choose = (next: UsageAnswer): void => {
        setFocusClose(card.current?.contains(document.activeElement) === true);
        setAnsweredNow(true);
        answerUsageData(next);
        // Spoken by the status line already on the page; the line below arrives with its words.
        store.set({ announcement: `${words[next]} Change this in Settings > Privacy` });
    };

    if (answer !== null) {
        if (!answeredNow || closed) {
            return null;
        }
        return (
            <Paper ref={card} withBorder p="xs" className="ws-usage-notice">
                <Group gap="xs" wrap="nowrap" align="center">
                    <Text size="xs" className="ws-start-answer">
                        {words[answer]}{" "}
                        <Anchor
                            component="button"
                            size="xs"
                            onClick={() => {
                                run("settings.privacy");
                            }}
                        >
                            Change this in Settings &gt; Privacy
                        </Anchor>
                    </Text>
                    <CloseButton
                        autoFocus={focusClose}
                        size="sm"
                        aria-label="Close"
                        onClick={() => {
                            const hadFocus = card.current?.contains(document.activeElement) === true;
                            setClosed(true);
                            if (hadFocus) {
                                (returnFocus?.current ?? element)?.focus();
                            }
                        }}
                    />
                </Group>
            </Paper>
        );
    }

    return (
        <Paper ref={card} component="aside" aria-label="Usage data" withBorder p="sm" className="ws-usage-notice">
            <Stack gap={6}>
                <UsageDataText />
                <Text size="xs" c="dimmed">
                    {analytics
                        ? `Until you share, anonymous counts are sent: ${ANONYMOUS_COUNTS}, and whether you share. No cookies, no stored id, no names or contents.`
                        : "Nothing is collected until you answer."}
                </Text>
                <Group gap="xs">
                    <Button
                        variant="default"
                        autoFocus={focusQuestion}
                        onClick={() => {
                            choose("share");
                        }}
                    >
                        Share usage data
                    </Button>
                    <Button
                        variant="default"
                        onClick={() => {
                            choose("declined");
                        }}
                    >
                        No thanks
                    </Button>
                </Group>
            </Stack>
        </Paper>
    );
}
