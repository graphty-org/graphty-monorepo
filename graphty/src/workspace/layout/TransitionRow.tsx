import { FieldRow, PanelField, PanelLabelsProvider } from "@graphty/compact-mantine";
import type { GraphSession } from "@graphty/graphty-element/session";
import { Checkbox, Select, Stack } from "@mantine/core";
import React, { useEffect, useRef, useState } from "react";

import { OptionsForm, RangeField } from "../options/OptionsForm";
import { useWorkspace, useWorkspaceState } from "../state/WorkspaceContext";
import { enumWords } from "../style/words";
import { SHOWN_ONLY_WORDS, TRANSITION_WORDS as WORDS } from "./words";

/** The longest transition the Seconds slider reaches. */
const MOST_SECONDS = 30;

/** The Select's value for no transition: positions jump in one frame. */
const NONE = "none";

/**
 * The layout form's Transition row (shader-styles design, section 6.5): how nodes travel to the
 * next layout, from the element's catalog of transitions, None first, and under it the chosen
 * transition's duration and parameters, in the form like every other layout setting. A pick writes the graph's `layoutTransition` at once (one undo
 * step); the next layout applied moves that way.
 * @param props - Component props
 * @param props.session - The element's session
 * @returns The row
 */
function TransitionRow({ session }: Readonly<{ session: GraphSession }>): React.JSX.Element {
    // Read again after each write: the setting is the element's.
    // on reload: fresh: read: read again from graphty-element's config.layoutTransition
    const [now, setNow] = useState(() => session.config.layoutTransition);
    const transitions = session.catalog.transitions();
    const descriptor = transitions.find((each) => each.id === now?.transition);
    const write = (next: typeof now): void => {
        setNow(next);
        void session.config.set({ layoutTransition: next });
    };
    // What a transition adds comes into view under Apply, rather than below the form's fold.
    const added = useRef<HTMLDivElement>(null);
    const chosen = now?.transition;
    const shown = useRef(chosen);
    useEffect(() => {
        if (shown.current !== chosen) {
            shown.current = chosen;
            added.current?.scrollIntoView({ block: "nearest" });
        }
    }, [chosen]);
    const setSeconds = (next: number): void => {
        if (now !== undefined) {
            write({ ...now, seconds: next });
        }
    };
    // Set, Seconds is a slider over its range. Left unset it is a box saying the element's default
    // applies: graphty-element does not say what that default is, so no slider can show it.
    let seconds: React.ReactNode = null;
    if (now?.seconds !== undefined) {
        seconds = (
            <RangeField
                label={WORDS.seconds}
                value={now.seconds}
                min={0}
                max={MOST_SECONDS}
                step={0.1}
                decimalScale={1}
                onChange={setSeconds}
            />
        );
    } else if (now !== undefined) {
        seconds = (
            <FieldRow>
                <PanelField
                    label={WORDS.seconds}
                    kind="number"
                    width="fill"
                    value={null}
                    placeholder={WORDS.defaultSeconds}
                    min={0}
                    max={MOST_SECONDS}
                    step={0.1}
                    decimalScale={1}
                    onChange={(next) => {
                        setSeconds(Number(next));
                    }}
                />
            </FieldRow>
        );
    }
    return (
        <Stack gap={4}>
            <Select
                size="xs"
                label={WORDS.transition}
                data={[
                    { value: NONE, label: WORDS.none },
                    ...transitions.map((each) => ({ value: each.id, label: each.plainName })),
                ]}
                value={now?.transition ?? NONE}
                allowDeselect={false}
                // The list stays inside the layout popover, so picking from it is not an outside click.
                comboboxProps={{ withinPortal: false }}
                onChange={(picked) => {
                    const id = picked ?? NONE;
                    write(
                        id === NONE
                            ? undefined
                            : { transition: id, ...(now?.seconds === undefined ? {} : { seconds: now.seconds }) },
                    );
                }}
            />
            {seconds !== null && (
                <div ref={added} className="ws-transition-added">
                    {seconds}
                </div>
            )}
            {now === undefined || descriptor === undefined || descriptor.params.length === 0 ? null : (
                <OptionsForm
                    session={session}
                    flat
                    options={descriptor.params}
                    values={now.params ?? {}}
                    words={(option) => ({ label: option.plainName, choice: enumWords })}
                    onChange={(name, value) => {
                        if (typeof value === "number" || typeof value === "string" || typeof value === "boolean") {
                            write({ ...now, params: { ...now.params, [name]: value } });
                        }
                    }}
                />
            )}
        </Stack>
    );
}

/**
 * "Shown nodes only": a layout over only the nodes the filter shows, laid out again when the filter
 * changes. A view preference, written on the element by the host.
 * @returns The check box
 */
function ShownOnlyBox(): React.JSX.Element {
    const { store } = useWorkspace();
    const checked = useWorkspaceState((state) => state.layoutShownOnly);
    return (
        <Checkbox
            size="xs"
            label={SHOWN_ONLY_WORDS.shownOnly}
            checked={checked}
            onChange={(event) => {
                store.set({ layoutShownOnly: event.currentTarget.checked });
            }}
        />
    );
}

/**
 * Layout settings, in the pop-over the Layout list's "..." opens: the settings that hold for every
 * layout rather than the one picked (the transition to the next layout, Shown nodes only), so each
 * has one place.
 * @param props - Component props
 * @param props.session - The element's session
 * @returns The settings
 */
export function LayoutSettings({ session }: Readonly<{ session: GraphSession }>): React.JSX.Element {
    return (
        <PanelLabelsProvider showLabels>
            <Stack gap={8} data-testid="layout-settings">
                <TransitionRow session={session} />
                <ShownOnlyBox />
            </Stack>
        </PanelLabelsProvider>
    );
}
