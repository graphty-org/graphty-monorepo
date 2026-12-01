/**
 * The timeline's settings, in a popover from the timeline dock's settings button: the time field
 * (a door to its one home, Data > Fields, where its unit is set too), the step, zone, untimed rule
 * and algorithm-results setting, then an Animation section with how a play moves the window. Every value is graphty-element's (`session.time`),
 * which keeps the settings with the field (`time.settings`), so turning the window off leaves
 * them as they are. The window itself moves in the timeline dock under the canvas.
 */

import { ControlSection, FieldRow, PanelField, PanelLabelsProvider, SegmentedControl } from "@graphty/compact-mantine";
import type { GraphSession, TimeResultsPolicy, TimeStep, TimeUnit } from "@graphty/graphty-element/session";
import { Button, Input, Stack, Tooltip } from "@mantine/core";
import React, { useId } from "react";

import { TIME_FIELD_EVENTS, useSessionEvents } from "../sessionEvents";
import type { WorkspaceStore } from "../state/store";
import { useWorkspace } from "../state/WorkspaceContext";
import { reportTimeError, unitOf } from "../time/timeActions";
import {
    autoLabel,
    CALENDAR_STEPS,
    MODE_CHOICES,
    ORDINAL_STEPS,
    RESULTS_CHOICES,
    RESULTS_LABEL,
    stepLabel,
    UNTIMED_CHOICES,
    zoneChoices,
} from "../time/timeWords";

/** The words on each "When window moves" button; the full words are its tooltip. */
const RESULTS_SHORT: Readonly<Record<TimeResultsPolicy, string>> = { stale: "Flag", keep: "Keep", rerun: "Rerun" };

/** The Step menu's value for the automatic step. */
const AUTO = "auto";

/**
 * Changes how windows move, and says why when the element refuses.
 * @param session - the element's session.
 * @param store - the chrome store.
 * @param patch - what changes.
 */
function retune(
    session: GraphSession,
    store: WorkspaceStore,
    patch: Parameters<GraphSession["time"]["setSettings"]>[0],
): void {
    session.time.setSettings(patch).then(() => undefined, reportTimeError(store));
}

/**
 * The time card: the Time field's door to Data > Fields, Step, Zone and Untimed; then Animation, with
 * Mode and what algorithm results do when the window moves.
 * Drawn only inside the timeline dock, which is there only while a time field is designated.
 * @param props - Component props
 * @param props.session - the element's session.
 * @returns the card.
 */
export function TimeCard({ session }: Readonly<{ session: GraphSession }>): React.JSX.Element {
    const { store } = useWorkspace();
    useSessionEvents(session, TIME_FIELD_EVENTS);
    const fieldName = useId();
    const { time } = session;
    const { field, settings } = time;
    const designated = field?.edges ?? field?.nodes;
    const side = field?.edges === undefined ? "nodes" : "edges";
    const unit: TimeUnit = unitOf(session);
    const extent = time.extent();
    const untimed =
        extent === null
            ? 0
            : extent.nodes.untimed + extent.nodes.unparsed + extent.edges.untimed + extent.edges.unparsed;
    const steps: readonly TimeStep[] = unit === "ordinal" ? ORDINAL_STEPS : CALENDAR_STEPS;
    return (
        <div data-testid="time-card">
            <PanelLabelsProvider showLabels>
                <ControlSection label="Time" collapsible={false} headingLevel={3}>
                    <Stack gap={4}>
                        {/* The time field is set in one place, Data > Fields, with its unit: this opens it there. */}
                        <FieldRow>
                            <Input.Wrapper
                                size="xs"
                                label="Time field"
                                labelElement="div"
                                labelProps={{ id: fieldName }}
                            >
                                <Button
                                    size="compact-xs"
                                    variant="default"
                                    fullWidth
                                    justify="flex-start"
                                    aria-labelledby={fieldName}
                                    aria-description={designated?.start ?? "None"}
                                    onClick={() => {
                                        store.set({ page: "panels", place: "data", fieldsEntry: `${side}:time` });
                                    }}
                                >
                                    {designated?.start ?? "None"}
                                </Button>
                            </Input.Wrapper>
                        </FieldRow>
                        <FieldRow>
                            <PanelField
                                label="Step"
                                kind="select"
                                width="fill"
                                data={[
                                    { value: AUTO, label: autoLabel(time.current?.step) },
                                    ...steps.map((s) => ({ value: String(s), label: stepLabel(s) })),
                                ]}
                                value={String(settings.step)}
                                onChange={(picked) => {
                                    const text = String(picked);
                                    let step: TimeStep | "auto" = text as TimeStep;
                                    if (text === AUTO) {
                                        step = "auto";
                                    } else if (!Number.isNaN(Number(text))) {
                                        step = Number(text);
                                    }
                                    retune(session, store, { step });
                                }}
                            />
                        </FieldRow>
                        {unit === "ordinal" || unit === "year" ? null : (
                            <FieldRow>
                                <SegmentedControl
                                    label="Zone"
                                    fullWidth
                                    size="xs"
                                    value={settings.timeZone}
                                    data={[...zoneChoices(settings.timeZone)]}
                                    onChange={(picked) => {
                                        retune(session, store, { timeZone: picked });
                                    }}
                                />
                            </FieldRow>
                        )}
                        {untimed > 0 ? (
                            <FieldRow>
                                <SegmentedControl
                                    label="Untimed"
                                    fullWidth
                                    size="xs"
                                    value={settings.missing}
                                    data={UNTIMED_CHOICES.map((c) => ({ value: c.value, label: c.label }))}
                                    onChange={(picked) => {
                                        retune(session, store, {
                                            missing: picked === "outside" ? "outside" : "inside",
                                        });
                                    }}
                                />
                            </FieldRow>
                        ) : null}
                    </Stack>
                </ControlSection>
                {/* No info button: with Zone and Untimed it would be a seventh line (input rules). Each
                    choice says what it does in its tooltip instead. */}
                <ControlSection label="Animation" collapsible={false} headingLevel={3}>
                    <FieldRow>
                        <SegmentedControl
                            label="Mode"
                            fullWidth
                            size="xs"
                            value={settings.mode}
                            data={MODE_CHOICES.map((c) => ({
                                value: c.value,
                                label: (
                                    <Tooltip label={c.note}>
                                        <span>{c.label}</span>
                                    </Tooltip>
                                ),
                            }))}
                            onChange={(picked) => {
                                retune(session, store, {
                                    mode: picked === "cumulative" ? "cumulative" : "sliding",
                                });
                            }}
                        />
                    </FieldRow>
                    <FieldRow>
                        <SegmentedControl
                            label={RESULTS_LABEL}
                            fullWidth
                            size="xs"
                            value={settings.results}
                            data={RESULTS_CHOICES.map((c) => ({
                                value: c.value,
                                label: (
                                    <Tooltip label={c.label}>
                                        <span>{RESULTS_SHORT[c.value]}</span>
                                    </Tooltip>
                                ),
                            }))}
                            onChange={(picked) => {
                                retune(session, store, { results: picked as TimeResultsPolicy });
                            }}
                        />
                    </FieldRow>
                </ControlSection>
            </PanelLabelsProvider>
        </div>
    );
}
