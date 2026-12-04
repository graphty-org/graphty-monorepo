/**
 * The timeline dock (design/data/timeline-attribute.md section 6.6): under the canvas while a time
 * field is designated. The transport, the speed and the readout on the first row; the histogram of
 * the designated field with its range brush and the selection's activity on the second. Everything
 * it shows is graphty-element's (`session.time`): the bins, their step, the window and whether it is
 * at either end. The app holds only a drag in progress and the stretch of the axis zoomed to, and
 * writes the words. A phone gets the same parts in another arrangement (`TimePhoneDock`).
 */

import "./time.css";

import {
    FieldRow,
    HistogramRow,
    PanelField,
    PanelLabelsProvider,
    Popout,
    PopoutManager,
    SegmentedControl,
} from "@graphty/compact-mantine";
import type {
    GraphSession,
    TimeBin,
    TimeStep,
    TimeUnit,
    TimeWindow,
    TimeWindowInput,
} from "@graphty/graphty-element/session";
import { ActionIcon, Button, Group, Text, Tooltip, UnstyledButton } from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import React, { useEffect, useRef, useState } from "react";

import { TimeCard } from "../data-place/TimeCard";
import { GLYPHS } from "../glyphs";
import { runFailureWords } from "../inspector/words";
import { formatKey } from "../keys/keys";
import { SettingsPopout } from "../options/SettingsPopout";
import { TIME_EVENTS, useSessionEvents } from "../sessionEvents";
import { formatCount } from "../settings/numberFormat";
import type { WorkspaceStore } from "../state/store";
import { useKeptEntry } from "../state/useKeptEntry";
import { useWorkspace, useWorkspaceState } from "../state/WorkspaceContext";
import { useBoxSize } from "../useBoxSize";
import {
    announceWindow,
    changeSpeed,
    jumpToSelection,
    openTimeSheet,
    PHONE_WIDTH,
    reportTimeError,
    selectionSpan,
    stepWindow,
    togglePlay,
    unitOf,
} from "./timeActions";
import { TimePhoneDock } from "./TimePhoneDock";
import { countWords, instantWords, rangeWords, readoutRange, SPEEDS, windowWords } from "./timeWords";
import { useTimeZoom } from "./useTimeZoom";

/** The narrowest a bar is drawn: the element is asked for at most one bin per this many pixels. */
const PX_PER_BIN = 3;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/**
 * How far a brush thumb moves: a fixed calendar step's length, a day for months and longer, or the
 * bins' own number step.
 * @param step - the bins' step.
 * @returns milliseconds, or ordinal units.
 */
function brushStep(step: TimeStep | undefined): number {
    if (typeof step === "number") {
        return step;
    }
    if (step === "hour") {
        return HOUR;
    }
    return step === "week" ? 7 * DAY : DAY;
}

/**
 * The readout: a range being dragged, else the window, else the whole span.
 * @param drag - the range being dragged, or null.
 * @param window - the window, or null.
 * @param extent - the data's span.
 * @param extent.from - its start.
 * @param extent.to - its end.
 * @param unit - how the field reads numbers.
 * @param zone - the zone it reads in.
 * @returns the words.
 */
function readoutWords(
    drag: readonly [number, number] | null,
    window: TimeWindow | null,
    extent: { readonly from: number; readonly to: number },
    unit: TimeUnit,
    zone: string,
): string {
    if (drag !== null) {
        return readoutRange(drag, unit, window?.step, zone);
    }
    return window === null
        ? rangeWords(extent.from, extent.to, unit, undefined, zone)
        : windowWords(window, unit, zone);
}

/**
 * Whether a bin overlaps a range.
 * @param bin - the bin.
 * @param range - the range, `[from, to)`.
 * @returns true when they overlap.
 */
function overlaps(bin: TimeBin, range: readonly [number, number]): boolean {
    return bin.start < range[1] && bin.end > range[0];
}

/**
 * The window as typed: its first and last day, starting from the range shown now.
 * @param props - Component props
 * @param props.session - the element's session.
 * @param props.store - the chrome store.
 * @param props.unit - how the field reads numbers.
 * @param props.zone - the zone dates read in, so a typed date means what the readout shows.
 * @param props.range - the range shown now.
 * @param props.onSet - called once a typed range has been sent to the element.
 * @returns the form.
 */
function RangeForm({
    session,
    store,
    unit,
    zone,
    range,
    onSet,
}: Readonly<{
    session: GraphSession;
    store: WorkspaceStore;
    unit: TimeUnit;
    zone: string;
    range: readonly [number, number];
    onSet: () => void;
}>): React.JSX.Element {
    // The words the form opens on: the range shown then, its last included instant as the readout
    // writes it. What the reader types over them comes back on reload while the same range is shown.
    // on reload: fresh: derived: rebuilt from the window graphty-element restores
    const [start] = useState(() => ({
        range: range.join(),
        from: instantWords(range[0], unit, undefined, zone),
        to: instantWords(range[1] - 1, unit, undefined, zone),
    }));
    const [typedFrom, keepFrom] = useKeptEntry("textDrafts", "time:window:from");
    const [typedTo, keepTo] = useKeptEntry("textDrafts", "time:window:to");
    const from = (typedFrom?.typing === start.range ? typedFrom.words : undefined) ?? start.from;
    const to = (typedTo?.typing === start.range ? typedTo.words : undefined) ?? start.to;
    const setFrom = (words: string): void => {
        keepFrom({ typing: start.range, words });
    };
    const setTo = (words: string): void => {
        keepTo({ typing: start.range, words });
    };
    // A refusal shows in the form, which may cover the notice slot.
    // on reload: fresh: notice: Set says it again
    const [refused, setRefused] = useState(false);
    const ordinal = unit === "ordinal";
    // An inclusive last value back to the half-open end the element takes: the next number, or the
    // end of that day on the element's calendar, which a clock change makes 23 or 25 hours long.
    const endAfter = (last: number): number | undefined =>
        ordinal
            ? last + 1
            : session.time.bins({ from: last, to: last + 1, step: "day", maxCount: 1, timeZone: zone })?.at(-1)?.end;
    const submit = (): void => {
        const start = session.time.parse(from, { timeZone: zone });
        const last = session.time.parse(to, { timeZone: zone });
        const end = last === null ? undefined : endAfter(last);
        if (start === null || last === null || last < start || end === undefined) {
            setRefused(true);
            return;
        }
        session.time.pause();
        session.time.window({ from: start, to: end }).then(() => {
            announceWindow(session, store);
        }, reportTimeError(store));
        onSet();
    };
    const field = (label: string, value: string, set: (next: string) => void): React.JSX.Element => (
        <PanelField
            label={label}
            kind={ordinal ? "number" : "text"}
            value={ordinal && value !== "" && !Number.isNaN(Number(value)) ? Number(value) : value}
            onChange={(next) => {
                set(String(next));
                setRefused(false);
            }}
        />
    );
    return (
        <form
            className="tl-range-form"
            style={{ flexWrap: "wrap" }}
            onSubmit={(event) => {
                event.preventDefault();
                submit();
            }}
        >
            {/* From and To on one line, each with its small label above. */}
            <PanelLabelsProvider showLabels>
                <FieldRow>
                    {field("From", from, setFrom)}
                    {field("To", to, setTo)}
                </FieldRow>
            </PanelLabelsProvider>
            <Button size="compact-xs" type="submit">
                Set
            </Button>
            {refused ? (
                <Text size="xs" c="var(--cm-text-danger)" role="alert" w="100%">
                    Not a range of dates
                </Text>
            ) : null}
        </form>
    );
}

/**
 * The readout's popover: type the first and last day of the window.
 * @param props - Component props
 * @param props.readout - the readout's words.
 * @param props.form - the range form's props, but for what closes the popover.
 * @returns the readout button and its popover.
 */
function ReadoutEntry({
    readout,
    form,
}: Readonly<{
    readout: string;
    form: Omit<React.ComponentProps<typeof RangeForm>, "onSet">;
}>): React.JSX.Element {
    // Open comes back on reload, with what was typed in it; it goes when the dock does.
    const [kept, keep] = useKeptEntry("textDrafts", "time:window");
    const opened = kept?.settings === true;
    const setOpened = (next: boolean): void => {
        keep(next ? { settings: true } : undefined);
    };
    return (
        <PopoutManager>
            <Popout opened={opened} onOpenChange={setOpened}>
                <Popout.Trigger>
                    <UnstyledButton
                        className="tl-readout"
                        data-testid="time-readout"
                        aria-label={`Time window ${readout}`}
                        aria-haspopup="dialog"
                        aria-expanded={opened}
                    >
                        {readout}
                    </UnstyledButton>
                </Popout.Trigger>
                <Popout.Panel
                    width={300}
                    placement="top"
                    alignment="start"
                    header={{ variant: "title", title: "Time window" }}
                    closeLabel="Close Time window"
                >
                    <Popout.Content>
                        <RangeForm
                            {...form}
                            onSet={() => {
                                setOpened(false);
                            }}
                        />
                    </Popout.Content>
                </Popout.Panel>
            </Popout>
        </PopoutManager>
    );
}

/**
 * How many of the timed elements a bin holds.
 * @param bin - The bin, or undefined for none.
 * @param onEdges - Whether time is on the edges, so a bin counts edges rather than nodes.
 * @returns The count; 0 for no bin.
 */
function countIn(bin: TimeBin | undefined, onEdges: boolean): number {
    if (bin === undefined) {
        return 0;
    }
    return onEdges ? bin.edges : bin.nodes;
}

/**
 * The histogram's accessible name: what it counts, the total and the busiest bar, read from the
 * whole timeline's bins, so it stays the same while the window moves.
 * @param bins - the whole timeline's bins.
 * @param onEdges - Whether time is on the edges.
 * @param unit - how the field reads numbers.
 * @param zone - the zone it reads in.
 * @returns the words.
 */
function histogramName(bins: readonly TimeBin[], onEdges: boolean, unit: TimeUnit, zone: string): string {
    const noun = onEdges ? "edge" : "node";
    const name = onEdges ? "Edges over time" : "Nodes over time";
    const busiest = bins.reduce<TimeBin | undefined>(
        (top, bin) => (countIn(bin, onEdges) > countIn(top, onEdges) ? bin : top),
        undefined,
    );
    if (busiest === undefined) {
        return name;
    }
    const total = bins.reduce((sum, bin) => sum + countIn(bin, onEdges), 0);
    const when = rangeWords(busiest.start, busiest.end, unit, busiest.step, zone);
    return `${name}, ${countWords(total, noun)}, busiest ${when}: ${countWords(countIn(busiest, onEdges), noun)}`;
}

/** A brush gesture under way: the window it took hold of, as it was and as the axis showed it. */
interface BrushHold {
    readonly at: TimeWindow | null;
    readonly shown: readonly [number, number];
    sliding: boolean;
}

/**
 * How wide a range is.
 * @param range - the range.
 * @returns its width.
 */
function widthOf(range: readonly [number, number]): number {
    return range[1] - range[0];
}

/**
 * The window a brush's value on release means. The axis may show less of the window than there is,
 * so the value moves the real window and never replaces it: a value as wide as the range shown
 * moves the whole window, and an end the gesture left alone stays where it is, cut off or not.
 * @param at - The window, or null.
 * @param value - The brush's value.
 * @param shown - The window as the axis showed it.
 * @param tapped - Whether a tap on a bar set the value, which starts the window there.
 * @returns What to set.
 */
function windowAfter(
    at: TimeWindow | null,
    value: readonly [number, number],
    shown: readonly [number, number],
    tapped: boolean,
): TimeWindowInput {
    if (at === null) {
        return { from: value[0], to: value[1] };
    }
    const from = Number(at.from);
    const to = Number(at.to);
    if (widthOf(value) === widthOf(shown)) {
        const start = tapped ? value[0] : from + value[0] - shown[0];
        return { ...at, from: start, to: start + to - from };
    }
    return { ...at, from: value[0] === shown[0] ? from : value[0], to: value[1] === shown[1] ? to : value[1] };
}

/**
 * What the brush's gesture does: a whole window dragged slides the element's cursor, the graph
 * following, and its release commits it; an end dragged is drawn here and set on release. One
 * gesture, one undoable step. A release that moved nothing, or ended a pinch, writes nothing.
 * @param session - The session.
 * @param store - The workspace store, for errors and the announcement.
 * @param setDrag - Sets the brush drawn while an end is dragged.
 * @param hold - The gesture under way.
 * @param pinched - Whether the last touch gesture was a pinch.
 * @param shown - The window as the axis shows it.
 * @returns The brush's change handlers.
 */
function brushGesture(
    session: GraphSession,
    store: WorkspaceStore,
    setDrag: (value: [number, number] | null) => void,
    hold: React.RefObject<BrushHold | null>,
    pinched: React.RefObject<boolean>,
    shown: readonly [number, number],
): { onChange: (value: [number, number]) => void; onChangeEnd: (value: [number, number]) => void } {
    const { time } = session;

    return {
        onChange: (value) => {
            time.pause();
            // Sliding changes how much of the window the axis shows, so the gesture keeps its start.
            hold.current ??= { at: time.current, shown, sliding: false };
            const start = hold.current;
            const unmoved = value[0] === start.shown[0] && value[1] === start.shown[1];
            if (unmoved && !start.sliding) {
                return;
            }
            if (start.at !== null && start.at.mode !== "cumulative" && widthOf(value) === widthOf(start.shown)) {
                // The whole window dragged: the graph follows the drag, row by row, and the
                // release records it.
                setDrag(null);
                start.sliding = true;
                time.seek(Number(start.at.from) + value[0] - start.shown[0], { commit: false }).then(
                    () => undefined,
                    reportTimeError(store),
                );
                return;
            }
            setDrag(value);
        },
        onChangeEnd: (value) => {
            time.pause();
            const start = hold.current;
            hold.current = null;
            const from = start?.shown ?? shown;
            const sliding = start?.sliding === true;
            if (!sliding && (pinched.current || (value[0] === from[0] && value[1] === from[1]))) {
                setDrag(null);
                return;
            }
            // A slid cursor is committed as a step of its own, never merged into the window step
            // before it (#4400). Only a tap reaches here with no change before it.
            const moved: PromiseLike<unknown> = sliding
                ? time.commit()
                : time.window(windowAfter(time.current, value, from, start === null));
            moved.then(
                () => {
                    setDrag(null);
                    announceWindow(session, store);
                },
                (error: unknown) => {
                    setDrag(null);
                    reportTimeError(store)(error);
                },
            );
        },
    };
}

/**
 * The bar's buttons that come and go: Jump to selection while the selection has a time, and Show
 * whole timeline while the axis is zoomed, since no gesture may be the only way back.
 * @param props - Component props
 * @param props.session - the element's session.
 * @param props.store - the chrome store.
 * @param props.zoomed - whether the axis is zoomed.
 * @param props.reset - shows the whole timeline.
 * @returns the buttons.
 */
function ViewButtons({
    session,
    store,
    zoomed,
    reset,
}: Readonly<{
    session: GraphSession;
    store: WorkspaceStore;
    zoomed: boolean;
    reset: () => void;
}>): React.JSX.Element {
    return (
        <>
            {selectionSpan(session) === null ? null : (
                <Tooltip label="Jump to selection">
                    <ActionIcon
                        variant="subtle"
                        aria-label="Jump to selection"
                        onClick={() => {
                            jumpToSelection(session, store);
                        }}
                    >
                        <GLYPHS.jumpToSelection size={14} aria-hidden />
                    </ActionIcon>
                </Tooltip>
            )}
            {zoomed ? (
                <Tooltip label="Show whole timeline">
                    <ActionIcon variant="subtle" aria-label="Show whole timeline" onClick={reset}>
                        <GLYPHS.wholeTimeline size={14} aria-hidden />
                    </ActionIcon>
                </Tooltip>
            ) : null}
        </>
    );
}

/**
 * Step back, play or pause, and step forward.
 * @param props - Component props
 * @param props.session - the element's session.
 * @param props.store - the chrome store.
 * @returns the three buttons.
 */
function Transport({ session, store }: Readonly<{ session: GraphSession; store: WorkspaceStore }>): React.JSX.Element {
    const { playing, atStart, atEnd } = session.time;
    const playLabel = playing ? "Pause" : "Play";
    // Space plays and pauses: the button says so, as every hotkey's button does.
    const playTip = `${playLabel} (Space)`;
    return (
        <>
            <Tooltip label={`Step back (${formatKey(",")})`}>
                <ActionIcon
                    variant="subtle"
                    aria-label="Step back"
                    disabled={atStart}
                    onClick={() => {
                        stepWindow(session, store, -1);
                    }}
                >
                    <GLYPHS.stepBack size={16} aria-hidden />
                </ActionIcon>
            </Tooltip>
            <Tooltip label={playTip}>
                <ActionIcon
                    variant={playing ? "light" : "subtle"}
                    aria-label={playLabel}
                    onClick={() => {
                        togglePlay(session, store);
                    }}
                >
                    {playing ? <GLYPHS.pause size={16} aria-hidden /> : <GLYPHS.play size={16} aria-hidden />}
                </ActionIcon>
            </Tooltip>
            <Tooltip label={`Step forward (${formatKey(".")})`}>
                <ActionIcon
                    variant="subtle"
                    aria-label="Step forward"
                    disabled={atEnd}
                    onClick={() => {
                        stepWindow(session, store, 1);
                    }}
                >
                    <GLYPHS.stepForward size={16} aria-hidden />
                </ActionIcon>
            </Tooltip>
        </>
    );
}

/**
 * Speed: grouped buttons, one per speed (owner, 2026-11-23: fewer than six choices are grouped buttons).
 * @param props - Component props
 * @param props.session - the element's session.
 * @param props.store - the chrome store.
 * @param props.speed - the speed now.
 * @returns the buttons.
 */
function SpeedButton({
    session,
    store,
    speed,
}: Readonly<{ session: GraphSession; store: WorkspaceStore; speed: (typeof SPEEDS)[number] }>): React.JSX.Element {
    return (
        <SegmentedControl
            label="Speed"
            size="xs"
            className="tl-speed"
            value={String(speed)}
            data={SPEEDS.map((each) => ({
                value: String(each),
                label: `${String(each)}x`,
                tooltip: `Speed ${String(each)}x`,
            }))}
            onChange={(picked) => {
                const next = SPEEDS.find((each) => String(each) === picked) ?? speed;
                store.set({ timeSpeed: next });
                // A play in progress goes on at the new speed.
                if (session.time.playing) {
                    changeSpeed(session, store, next);
                }
            }}
        />
    );
}

/**
 * The button that clears the window, while there is one.
 * @param props - Component props
 * @param props.session - the element's session.
 * @param props.store - the chrome store.
 * @returns the button, or nothing with no window.
 */
function AllTimeButton({
    session,
    store,
}: Readonly<{ session: GraphSession; store: WorkspaceStore }>): React.JSX.Element | null {
    if (session.time.current === null) {
        return null;
    }
    return (
        <Tooltip label="Show all time">
            <ActionIcon
                variant="subtle"
                aria-label="Show all time"
                onClick={() => {
                    session.time.pause();
                    session.time.window(null).then(() => undefined, reportTimeError(store));
                }}
            >
                <GLYPHS.allTime size={14} aria-hidden />
            </ActionIcon>
        </Tooltip>
    );
}

/**
 * The dock's settings button: the timeline's settings (field, step, mode, zone and the rest) in the
 * settings popover every panel uses.
 * @param props - Component props
 * @param props.session - the element's session.
 * @returns the button and its popover.
 */
function SettingsButton({ session }: Readonly<{ session: GraphSession }>): React.JSX.Element {
    return (
        <PopoutManager>
            <SettingsPopout label="Timeline settings" width={280}>
                <TimeCard session={session} />
            </SettingsPopout>
        </PopoutManager>
    );
}

/**
 * A bin's words with how many of its elements are selected, when there is a selection.
 * @param words - the bin's words.
 * @param selected - how many are selected, or undefined with no selection.
 * @returns the words.
 */
function withSelected(words: string, selected: number | undefined): string {
    return selected === undefined ? words : `${words}, ${formatCount(selected)} selected`;
}

/**
 * What the line over the bars is, while it is drawn: a swatch of it and its name.
 * @param props - Component props
 * @param props.shown - whether the line is drawn.
 * @returns the legend, or nothing.
 */
function SelectionLegend({ shown }: Readonly<{ shown: boolean }>): React.JSX.Element | null {
    if (!shown) {
        return null;
    }
    return (
        <Group gap={4} wrap="nowrap" className="tl-legend">
            <svg width="16" height="8" aria-hidden="true">
                <line x1="0" y1="4" x2="16" y2="4" />
            </svg>
            <Text size="xs" c="dimmed">
                Selection
            </Text>
        </Group>
    );
}

/**
 * Where on the axis the pointer rests over the chart, for its tooltip: nowhere over a bar the
 * brush leaves uncovered, which has its own.
 * @param event - the pointer's move.
 * @param min - the axis's start, at the chart's left edge.
 * @param max - the axis's end, at its right edge.
 * @returns the value there, or null.
 */
function pointedAt(event: React.PointerEvent<HTMLElement>, min: number, max: number): number | null {
    const box = event.currentTarget.getBoundingClientRect();
    if ((event.target as Element).hasAttribute("title") || box.width === 0) {
        return null;
    }
    return min + ((event.clientX - box.left) / box.width) * (max - min);
}

/**
 * The selection's count in each bin, for the line over the bars.
 * @param profile - the selection's bins, or null with no selection.
 * @param countOf - what a bin counts.
 * @returns the counts, or null when there is no line to draw.
 */
function profileCounts(profile: readonly TimeBin[] | null, countOf: (bin: TimeBin) => number): number[] | null {
    return profile === null || profile.length === 0 ? null : profile.map(countOf);
}

/**
 * The chart's tooltip: the words of the bin under the pointer.
 * @param props - Component props
 * @param props.binAt - the bin at a value on the axis.
 * @param props.binWords - a bin's words.
 * @param props.min - the axis's start.
 * @param props.max - the axis's end.
 * @param props.children - the chart.
 * @returns the chart with its tooltip.
 */
function ChartTooltip({
    binAt,
    binWords,
    min,
    max,
    children,
}: Readonly<{
    binAt: (value: number) => TimeBin | undefined;
    binWords: (bin: TimeBin) => string;
    min: number;
    max: number;
    children: React.ReactNode;
}>): React.JSX.Element {
    // on reload: fresh: pointer: the bar under the pointer
    const [at, setAt] = useState<number | null>(null);
    const bin = at === null ? undefined : binAt(at);
    return (
        <Tooltip.Floating label={bin === undefined ? "" : binWords(bin)} disabled={bin === undefined}>
            <div
                onPointerMove={(event) => {
                    setAt(pointedAt(event, min, max));
                }}
                onPointerLeave={() => {
                    setAt(null);
                }}
            >
                {children}
            </div>
        </Tooltip.Floating>
    );
}

/**
 * The dock, or nothing while no time field is designated.
 * @returns the dock.
 */
export function TimeDock(): React.JSX.Element | null {
    const { session, store } = useWorkspace();
    useSessionEvents(session, TIME_EVENTS);
    const speed = useWorkspaceState((state) => state.timeSpeed);
    const open = useWorkspaceState((state) => state.timelineOpen);
    // The brush while it is dragged; written to the element once, on release.
    // on reload: fresh: pointer: a drag under way; the window it was moving is graphty-element's
    const [drag, setDrag] = useState<[number, number] | null>(null);
    // A brush gesture under way; a whole-window drag's release commits it as its own step.
    const hold = useRef<BrushHold | null>(null);
    const { ref, width } = useBoxSize();
    const phone = useMediaQuery(PHONE_WIDTH, false, { getInitialValueInEffect: false });
    const maxCount = Math.max(10, Math.floor((width > 0 ? width : 300) / PX_PER_BIN));
    const { view, reset, chartRef, pinched } = useTimeZoom(session, maxCount);

    // A run the Re-run setting could not re-run says so.
    useEffect(() => {
        if (session === null) {
            return undefined;
        }
        return session.on("time:rerun-failed", ({ error }) => {
            store.set({ notice: { message: runFailureWords(error.code as never), error: true } });
        });
    }, [session, store]);

    const extent = session === null ? null : session.time.extent();
    if (session === null || extent === null || !open) {
        return null;
    }
    const { time } = session;
    const unit = unitOf(session);
    const onEdges = time.field?.edges !== undefined;
    const noun = onEdges ? "edge" : "node";
    const window: TimeWindow | null = time.current;
    const { timeZone: zone } = time;
    // The track counts every timed element; the bars over it, what the filter passes.
    const whole = time.bins({ maxCount, scope: "all" }) ?? [];
    const all = time.bins({ ...view, maxCount, scope: "all" }) ?? [];
    const visible = time.bins({ ...view, maxCount, scope: "visible" }) ?? [];
    const first = all.at(0);
    const last = all.at(-1);
    const min = first?.start ?? extent.from;
    const max = last?.end ?? extent.to;
    const clamp = (value: number): number => Math.min(max, Math.max(min, value));
    const shown: [number, number] =
        window === null ? [min, max] : [clamp(Number(window.from)), clamp(Number(window.to))];
    const range = drag ?? shown;
    const countOf = (bin: TimeBin | undefined): number => countIn(bin, onEdges);
    const { nodes, edges } = session.selection;
    const profile =
        nodes.length + edges.length === 0
            ? null
            : time.bins({ ...view, maxCount, of: { nodes, edges, incident: true } });
    const step = window?.step;
    const selected = profileCounts(profile, countOf);
    // A bin's words, as its tooltip, its row for a screen reader and a thumb's name: what it holds,
    // and with a selection, how many of those are the selection's.
    const binWords = (bin: TimeBin): string =>
        withSelected(
            `${rangeWords(bin.start, bin.end, unit, bin.step, zone)}: ${countWords(countOf(bin), noun)}`,
            selected?.[all.indexOf(bin)],
        );
    const readout = readoutWords(drag, window, extent, unit, zone);
    // What the window holds (the window narrows only the drawing); with no window, what the filters keep.
    const { visibleEdges, visibleNodes } = session.visibility.summary;
    const inside = time.inside ?? { nodes: visibleNodes, edges: visibleEdges };
    const valueText = (value: number, thumb: 0 | 1): string =>
        thumb === 0 ? instantWords(value, unit, step, zone) : rangeWords(value - 1, value, unit, step, zone);
    const binAt = (value: number): TimeBin | undefined => all.find((bin) => value >= bin.start && value < bin.end);
    // With no window and no zoom the axis is the whole span, which the readout already names.
    const axisHidden = window === null && view === null;
    const minLabel = axisHidden ? "" : instantWords(min, unit, first?.step, zone);
    const maxLabel = axisHidden ? "" : instantWords(max - 1, unit, last?.step, zone);
    const label = histogramName(whole, onEdges, unit, zone);
    // The window the readout names, not the brush's range clamped to the bins.
    const named: [number, number] =
        window === null ? [extent.from, extent.to] : [Number(window.from), Number(window.to)];
    const form = { session, store, unit, zone, range: named };
    const transport = <Transport session={session} store={store} />;
    const speedButton = <SpeedButton session={session} store={store} speed={speed} />;
    const counts = (
        <Text size="xs" c="dimmed" className="tl-counts">
            {`${countWords(inside.nodes, "node")}, ${countWords(inside.edges, "edge")}`}
        </Text>
    );
    // What the line over the bars is, while it is drawn: a swatch of it and its name.
    const legend = <SelectionLegend shown={selected !== null} />;
    const viewButtons = <ViewButtons session={session} store={store} zoomed={view !== null} reset={reset} />;
    // Always the bar's last buttons, at its right end, whatever comes and goes before them. Show all
    // time is drawn in the same flow, so it stays beside the gear on whatever line the bar wraps it to.
    const settingsButton = (
        <div className="tl-settings">
            <AllTimeButton session={session} store={store} />
            <SettingsButton session={session} />
        </div>
    );
    const chart = (
        <div className="tl-chart" data-panel-start="" ref={chartRef}>
            <ChartTooltip binAt={binAt} binWords={binWords} min={min} max={max}>
                <HistogramRow
                    label={label}
                    bins={all.map((bin, index) => {
                        const inside = window !== null && overlaps(bin, range);
                        const shown = countOf(visible[index]);
                        return {
                            label: binWords(bin),
                            count: shown,
                            ghost: countOf(bin),
                            from: bin.start,
                            to: bin.end,
                            // Lit only for a bin holding something the window shows; outside it, dimmed.
                            highlighted: inside && shown > 0,
                            dimmed: window !== null && !inside,
                        };
                    })}
                    minLabel={minLabel}
                    maxLabel={maxLabel}
                    {...(selected === null ? {} : { overlay: { label: "Selection over time", values: selected } })}
                    brush={{
                        min,
                        max,
                        step: Math.min(brushStep(first?.step), brushStep(step)),
                        value: range,
                        startLabel: "Window start",
                        endLabel: "Window end",
                        bodyLabel: "Window",
                        valueText,
                        rangeText: (value) => rangeWords(value[0], value[1], unit, step, zone),
                        thumbLabel: (value) => {
                            const bin = binAt(value);
                            return bin === undefined ? instantWords(value, unit, step, zone) : binWords(bin);
                        },
                        ...brushGesture(session, store, setDrag, hold, pinched, shown),
                    }}
                />
            </ChartTooltip>
        </div>
    );

    return (
        <section // eslint-disable-line jsx-a11y/no-noninteractive-element-interactions -- Space plays and pauses as it bubbles from the dock's own controls
            className={phone ? "tl-dock tl-phone" : "tl-dock"}
            aria-label="Timeline"
            ref={ref}
            onPointerCancel={() => {
                hold.current = null;
            }}
            onKeyDown={(event) => {
                // Space plays and pauses from anywhere in the dock but a button or a field. The phone's
                // sheet bubbles here through its portal, and has nothing to stop a play with.
                const target = event.target as HTMLElement;
                if (
                    event.key === " " &&
                    event.currentTarget.contains(target) &&
                    !(target instanceof HTMLButtonElement) &&
                    target.tagName !== "INPUT"
                ) {
                    event.preventDefault();
                    togglePlay(session, store);
                }
            }}
        >
            {phone ? (
                <TimePhoneDock
                    transport={transport}
                    readout={readout}
                    onOpen={() => {
                        openTimeSheet(session, store);
                    }}
                    line={{ label, minLabel, maxLabel, values: visible.map(countOf) }}
                    tools={
                        <>
                            {speedButton}
                            {counts}
                            {legend}
                            {viewButtons}
                            {settingsButton}
                        </>
                    }
                    chart={chart}
                    renderFields={(close) => <RangeForm key={form.range.join()} {...form} onSet={close} />}
                />
            ) : (
                <>
                    <Group gap={4} className="tl-bar">
                        {transport}
                        {speedButton}
                        <ReadoutEntry readout={readout} form={form} />
                        {counts}
                        {legend}
                        {viewButtons}
                        {settingsButton}
                    </Group>
                    {chart}
                </>
            )}
        </section>
    );
}
