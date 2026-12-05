import { PopoutManager } from "@graphty/compact-mantine";
import type { GraphSession } from "@graphty/graphty-element/session";
import { Group, Stack, Text, Tooltip, UnstyledButton } from "@mantine/core";
import React, { useEffect, useRef, useState } from "react";

import { GlyphMark } from "../GlyphMark";
import { GLYPHS } from "../glyphs";
import { isPanelEscape } from "../keys/keys";
import { usePopoverAnchor } from "../options/MoreOptions";
import { SettingsPopout } from "../options/SettingsPopout";
import { useKeptEntry } from "../state/useKeptEntry";
import { LayoutForm } from "./LayoutForm";
import { LAYOUT_SECTIONS, type LayoutChoice, layoutChoices, sectionOf, useLayouts } from "./methods";
import { LayoutSettings } from "./TransitionRow";

/**
 * Keeps a row centered in the box that scrolls it until the reader scrolls, clicks or types there.
 * The popover settles its height and its rows after the row is focused (the size middleware, the
 * focus trap's own focus, the web font that rewraps the rows), so centering once left the list
 * wherever the last of those landed.
 * @param row - the row.
 * @returns stops keeping it centered.
 */
function keepCentered(row: HTMLElement): () => void {
    let box = row.parentElement;
    while (box !== null && !/auto|scroll/.test(getComputedStyle(box).overflowY)) {
        box = box.parentElement;
    }
    if (box === null) {
        return () => undefined;
    }
    const scroller = box;
    const center = (): void => {
        const at = row.getBoundingClientRect();
        const view = scroller.getBoundingClientRect();
        scroller.scrollTop += at.top + at.height / 2 - (view.top + scroller.clientTop + scroller.clientHeight / 2);
    };
    const observer = new ResizeObserver(center);
    observer.observe(scroller);
    // The scroll box keeps its size when a row in it grows (it is capped), so its sections are
    // watched too: a row that wraps again once the web font arrives moves the row off center.
    for (const section of scroller.children) {
        observer.observe(section);
    }
    const stop = (): void => {
        observer.disconnect();
        for (const type of READER_INPUT) {
            scroller.removeEventListener(type, stop);
        }
    };
    for (const type of READER_INPUT) {
        scroller.addEventListener(type, stop, { passive: true });
    }
    return stop;
}

/** What a reader does in the list that ends {@link keepCentered}. */
const READER_INPUT = ["wheel", "touchstart", "pointerdown", "keydown"] as const;

/** Props for LayoutPopover. */
interface LayoutPopoverProps {
    session: GraphSession;
    /** Closes the popover, returning focus to Layout. */
    onClose: () => void;
    /** A row to open on, for a story: a layout's id, or `<id>:<engine>`. */
    initialPick?: string;
}

/**
 * The rows the arrow keys move between: ArrowDown and ArrowUp step across sections (headings are
 * not options), Home and End go to the first and last row.
 * @param key - the key pressed.
 * @param at - the focused row's position.
 * @param count - how many rows there are.
 * @returns the row to focus, or undefined for any other key.
 */
function stepTo(key: string, at: number, count: number): number | undefined {
    switch (key) {
        case "ArrowDown":
            return Math.min(at + 1, count - 1);
        case "ArrowUp":
            return Math.max(at - 1, 0);
        case "Home":
            return 0;
        case "End":
            return count - 1;
        default:
            return undefined;
    }
}

/**
 * The toolbar's Layout popover: the list of every layout in the element's catalog and every engine
 * but a layout's default, under a heading for its catalog family, each with its description as a
 * dimmed second line, Graphviz's marked so; the current one checked, "Recommended" and "slow" beside
 * a name, and a row that cannot run now dimmed with the reason. The list is one Tab stop: focus
 * starts on the checked row, else the first that can run, and the arrow keys, Home and End move it.
 * Enter, Space or a tap opens that layout's form in its own pop-over beside the list, which stays.
 * Esc closes the form first, and then the list. Applying closes the popover. The "..." at the
 * list's top opens Layout settings: how nodes travel to the next layout, and Shown nodes only,
 * which hold for every layout.
 * @param props - Component props
 * @param props.session - The element's session
 * @param props.onClose - Closes the popover
 * @param props.initialPick - A row to open on: a layout's id, or `<id>:<engine>`
 * @returns The popover's body
 */
export function LayoutPopover({ session, onClose, initialPick }: Readonly<LayoutPopoverProps>): React.JSX.Element {
    // The form open beside the list comes back on reload; it goes with the popover's body when it closes.
    const [kept, keep] = useKeptEntry("layoutWork", "popover");
    const picked = kept === undefined ? initialPick : (kept.picked ?? undefined);
    const setPicked = (next: string | undefined): void => {
        keep({ picked: next ?? null });
    };
    const choices = layoutChoices(session, useLayouts(session));
    const open = choices.find((choice) => choice.key === picked);
    const listRef = useRef<HTMLDivElement>(null);
    // The form's pop-over opens beside the whole list.
    const bodyRef = useRef<HTMLDivElement>(null);
    const popover = usePopoverAnchor(bodyRef);
    // on reload: fresh: pointer: the row last focused; focus starts on the checked row
    const [focusKey, setFocusKey] = useState<string | undefined>(undefined);
    // The list's one Tab stop: the row last focused, else the checked row, else the first that can run.
    const stop =
        choices.find((choice) => choice.key === focusKey) ??
        choices.find((choice) => choice.current) ??
        choices.find((choice) => choice.reason === null) ??
        choices.at(0);
    // On the list, focus sits on that row, so Esc (back from a form, or a second time) reaches the
    // popover's own handler. The row is centered in the list, and kept there while the popover
    // settles, so it opens on the same picture however that settling interleaves.
    useEffect(() => {
        const row =
            picked === undefined ? listRef.current?.querySelector<HTMLElement>('[role="option"][tabindex="0"]') : null;
        if (row === null || row === undefined) {
            return undefined;
        }
        row.focus({ preventScroll: true });
        return keepCentered(row);
    }, [picked]);
    const sections = LAYOUT_SECTIONS.map(({ title }) => ({
        title,
        rows: choices.filter((choice) => sectionOf(choice.descriptor.family) === title),
    })).filter((section) => section.rows.length > 0);
    const ordered: LayoutChoice[] = sections.flatMap((section) => section.rows);

    const onListKeyDown = (event: React.KeyboardEvent): void => {
        const at = ordered.findIndex((choice) => choice.key === stop?.key);
        const next = stepTo(event.key, at, ordered.length);
        if (next === undefined) {
            return;
        }
        event.preventDefault();
        setFocusKey(ordered[next].key);
        listRef.current?.querySelectorAll<HTMLElement>('[role="option"]')[next]?.focus();
    };

    const onKeyDown = (event: React.KeyboardEvent): void => {
        if (!isPanelEscape(event)) {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        if (open === undefined) {
            onClose();
        } else {
            setPicked(undefined);
        }
    };

    return (
        // The pop-overs are drawn inside Layout, so a press in one is not outside it.
        <PopoutManager>
            <Stack gap={4} className="ws-analyze" onKeyDown={onKeyDown} ref={bodyRef}>
                <Group justify="space-between" wrap="nowrap" className="ws-layout-head">
                    <Text size="xs" fw={600} c="dimmed">
                        Layouts
                    </Text>
                    <SettingsPopout
                        label="Layout settings"
                        tip="Layout settings"
                        width={280}
                        placement="right"
                        anchor={popover}
                        icon={<GLYPHS.more size={14} aria-hidden />}
                    >
                        <LayoutSettings session={session} />
                    </SettingsPopout>
                </Group>
                <div // eslint-disable-line jsx-a11y/prefer-tag-over-role -- an ARIA listbox of rich options; a native select cannot draw them
                    className="ws-analyze-list"
                    role="listbox"
                    aria-label="Layouts"
                    ref={listRef}
                    onKeyDown={onListKeyDown}
                >
                    {sections.map(({ title, rows }) => (
                        <div // eslint-disable-line jsx-a11y/prefer-tag-over-role -- an option group inside an ARIA listbox; optgroup needs a native select
                            role="group"
                            key={title}
                            aria-label={title}
                        >
                            <Text size="xs" fw={600} c="dimmed" className="ws-analyze-heading">
                                {title}
                            </Text>
                            {rows.map((choice) => (
                                // What the layout does is a hover away, never a line under every row (owner,
                                // 2026-09-05: newbie text goes behind a hover or a click).
                                <Tooltip key={choice.key} label={choice.description} position="right" multiline w={240}>
                                    <UnstyledButton // eslint-disable-line jsx-a11y/role-supports-aria-props -- aria-description is the ARIA 1.3 attribute that gives an option its one-line gloss
                                        component="div"
                                        role="option"
                                        tabIndex={choice.key === stop?.key ? 0 : -1}
                                        // The popover's focus trap starts on this row, not on the "..." above the list.
                                        data-autofocus={choice.key === stop?.key ? true : undefined}
                                        className="ws-analyze-entry"
                                        aria-selected={choice.current}
                                        aria-disabled={choice.reason !== null}
                                        aria-description={choice.reason ?? choice.description}
                                        onFocus={() => {
                                            setFocusKey(choice.key);
                                        }}
                                        onClick={() => {
                                            if (choice.reason === null) {
                                                setPicked(choice.key);
                                            }
                                        }}
                                        onKeyDown={(event: React.KeyboardEvent) => {
                                            if (
                                                (event.key === "Enter" || event.key === " ") &&
                                                choice.reason === null
                                            ) {
                                                event.preventDefault();
                                                setPicked(choice.key);
                                            }
                                        }}
                                    >
                                        <Group gap={8} wrap="nowrap" align="flex-start">
                                            <span className="ws-analyze-icon" aria-hidden="true" style={{ width: 16 }}>
                                                {choice.current ? <GLYPHS.check size={16} /> : null}
                                            </span>
                                            <Stack gap={0} style={{ flex: 1, minWidth: 0 }}>
                                                <Group gap={6} wrap="nowrap">
                                                    <Text size="sm" c={choice.reason === null ? undefined : "dimmed"}>
                                                        {choice.name}
                                                    </Text>
                                                    {choice.graphviz ? (
                                                        <Text size="xs" c="dimmed">
                                                            Graphviz
                                                        </Text>
                                                    ) : null}
                                                    {/* Marks, not text pills (owner, 2026-11-07): a glyph named by its tooltip. */}
                                                    {choice.recommended ? (
                                                        <GlyphMark name="Recommended" glyph={GLYPHS.suggested} />
                                                    ) : null}
                                                    {choice.slow ? (
                                                        <GlyphMark name="Slow" glyph={GLYPHS.waiting} />
                                                    ) : null}
                                                </Group>
                                                {choice.reason === null ? null : (
                                                    <Text size="xs" c="dimmed">
                                                        {choice.reason}
                                                    </Text>
                                                )}
                                            </Stack>
                                        </Group>
                                    </UnstyledButton>
                                </Tooltip>
                            ))}
                        </div>
                    ))}
                </div>
            </Stack>
            {open === undefined ? null : (
                <LayoutForm
                    key={open.key}
                    session={session}
                    descriptor={open.descriptor}
                    anchor={popover}
                    focusButton
                    onApplied={onClose}
                    onKeyDown={onKeyDown}
                    onClose={() => {
                        setPicked(undefined);
                    }}
                />
            )}
        </PopoutManager>
    );
}
