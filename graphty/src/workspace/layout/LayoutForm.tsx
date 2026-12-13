import { FieldRow, PanelField, PanelLabelsProvider, Popout } from "@graphty/compact-mantine";
import type { Graphty as GraphtyElement } from "@graphty/graphty-element";
import type { LayoutDescriptor, OptionDescriptor } from "@graphty/graphty-element/catalog";
import type { BasemapConfig } from "@graphty/graphty-element/schema";
import type { GraphSession } from "@graphty/graphty-element/session";
import { Button, Checkbox, Group, Input, Stack, Text, Tooltip } from "@mantine/core";
import React, { useEffect, useId, useRef, useState } from "react";

import { costLine, optionWords } from "../analyze/words";
import { cutOptions, groupName, MAX_ROWS, useMoreOptions } from "../options/MoreOptions";
import { OptionsForm } from "../options/OptionsForm";
import { layoutChanged } from "../privacy/useUsageEvents";
import { useWorkspace, useWorkspaceState } from "../state/WorkspaceContext";
import { MapSourceFields } from "./MapSourceFields";
import {
    engineOf,
    isDrawn,
    LAYOUT_SEED,
    layoutName,
    MAP_LAYOUT,
    randomSeed,
    startingValues,
    unavailable,
} from "./methods";
import { columnFitWords, layoutErrorWords, locationFieldWords } from "./refusalWords";

/**
 * The map's options its form does not draw: Data > Fields designates its location columns, Shape
 * is its 3D | 2D, and a reader has no use for another name for the same choice in Projection.
 */
const MAP_UNDRAWN_OPTIONS: ReadonlySet<string> = new Set([
    "location",
    "latitude",
    "longitude",
    "mapDimension",
    "projection",
]);

/**
 * The columns the map reads: the ones its options name, else what the element says (the
 * designated columns, or the ones it finds itself), as one line.
 * @param session - the element's session.
 * @param values - the layout's options.
 * @returns the column, or the pair; empty when there is none.
 */
function locationLine(session: GraphSession, values: Readonly<Record<string, unknown>>): string {
    const named = (name: string): string | null => (typeof values[name] === "string" ? values[name] : null);
    const own = { location: named("location"), latitude: named("latitude"), longitude: named("longitude") };
    const { location, latitude, longitude } =
        own.location === null && own.latitude === null && own.longitude === null
            ? session.layout.locationColumns()
            : own;
    return location ?? [latitude, longitude].filter((column) => column !== null).join(", ");
}

/**
 * The columns the drawn map read, as {@link locationLine} writes them.
 * @param element - the element.
 * @returns the line, or undefined when no map is drawn.
 */
function drawnLine(element: GraphtyElement | null): string | undefined {
    const location = element?.mapFrame?.location;
    if (location === undefined) {
        return undefined;
    }
    return location.kind === "columns" ? `${location.latitude}, ${location.longitude}` : location.column;
}

/** Props for LayoutForm. */
interface LayoutFormProps {
    session: GraphSession;
    /** The layout being edited. */
    descriptor: LayoutDescriptor;
    /** What the form's pop-over opens beside: the Layout list. */
    anchor: React.RefObject<HTMLElement | null>;
    /** Called as the form's pop-over closes (its close button, Esc). */
    onClose: () => void;
    /** Focus starts on the button (the popover), so Enter applies at once. */
    focusButton?: boolean;
    /** Called once a layout has been applied (the popover closes). */
    onApplied?: () => void;
    /** Key handling of the host (the popover's Esc). */
    onKeyDown?: (event: React.KeyboardEvent) => void;
    /**
     * Whether the form offers its own Flat box (the popover). Graph settings leaves it out.
     */
    shapeChoice?: boolean;
}

/**
 * Whether two option sets hold the same values; a missing key and an undefined one are the same.
 * @param a - one set.
 * @param b - the other.
 * @returns true when every key holds the same value.
 */
function sameValues(a: Readonly<Record<string, unknown>>, b: Readonly<Record<string, unknown>>): boolean {
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].every(
        // An object value (the map's `map`) is the same when it says the same.
        (key) => Object.is(a[key], b[key]) || JSON.stringify(a[key]) === JSON.stringify(b[key]),
    );
}

/**
 * The shape a set of values asks for: its `dim`, else what is drawn when it is the current layout
 * with its own engine, else the element's default in the 3D view.
 * @param values - the values.
 * @param drawn - what the current layout is drawn in, when these values are its own.
 * @returns "2d" or "3d".
 */
function shapeOf(values: Readonly<Record<string, unknown>>, drawn: "2d" | "3d" | undefined): "2d" | "3d" {
    if (values.dim === 2) {
        return "2d";
    }
    return values.dim === 3 ? "3d" : (drawn ?? "3d");
}

/**
 * The map's shape: the map it asks for, which is the element's default 3D map unless it says 2D.
 * @param values - the values.
 * @returns "2d" or "3d".
 */
function mapShapeOf(values: Readonly<Record<string, unknown>>): "2d" | "3d" {
    return values.mapDimension === "2d" ? "2d" : "3d";
}

/**
 * The form's last row: the cost of applying, or why it cannot be, and Apply ("Applied" when the
 * graph is drawn so already).
 * @param props - Component props
 * @param props.reason - Why the layout cannot run, or null
 * @param props.seconds - The estimated run time
 * @param props.differs - Whether applying would change the drawing
 * @returns The row
 */
function ApplyRow({
    reason,
    seconds,
    differs,
}: Readonly<{ reason: string | null; seconds: number; differs: boolean }>): React.JSX.Element {
    return (
        <Group justify="space-between" wrap="nowrap" className="ws-layout-apply">
            <Text size="xs" c={reason === null ? "dimmed" : "red"}>
                {reason ?? costLine(seconds)}
            </Text>
            <Button size="xs" type="submit" disabled={!differs || reason !== null}>
                {differs ? "Apply" : "Applied"}
            </Button>
        </Group>
    );
}

/**
 * What picking a shape asks for.
 * @param picked - The shape picked.
 * @param start - What the form started with, when the shape picked is the one it is drawn in.
 * @param values - The form's values.
 * @param isMap - Whether the layout is the map, whose shape is its `mapDimension`, not its `dim`.
 * @returns The values.
 */
function shapePicked(
    picked: "2d" | "3d",
    start: Readonly<Record<string, unknown>> | null,
    values: Record<string, unknown>,
    isMap: boolean,
): Record<string, unknown> {
    const key = isMap ? "mapDimension" : "dim";
    if (start !== null) {
        // Back to what is drawn: its own value (or none).
        const { [key]: _shape, ...rest } = values;
        return start[key] === undefined ? rest : { ...rest, [key]: start[key] };
    }
    if (isMap) {
        return { ...values, mapDimension: picked };
    }
    return { ...values, dim: picked === "2d" ? 2 : 3 };
}

/**
 * Flat: whether the layout is drawn flat in the 3D view (for the map, a flat map rather than a
 * globe). A box, not a 2D | 3D choice: the Mode tool is the one place that switches the view
 * between 2D and 3D, and this only flattens the drawing inside the 3D view.
 * @param props - Component props
 * @param props.shape - The shape asked for
 * @param props.onPick - Called with the shape picked
 * @param props.isMap - Whether the layout is the map (its box is Flat map)
 * @param props.flat - Whether the layout only draws flat (Flat ticked and dimmed)
 * @returns The field
 */
function ShapeField({
    shape,
    onPick,
    isMap = false,
    flat = false,
}: Readonly<{
    shape: "2d" | "3d";
    onPick: (picked: "2d" | "3d") => void;
    isMap?: boolean;
    flat?: boolean;
}>): React.JSX.Element {
    const control = (
        <Checkbox
            size="xs"
            label={isMap ? "Flat map" : "Flat"}
            disabled={flat}
            checked={shape === "2d"}
            aria-description={flat ? "Draws flat" : undefined}
            onChange={(event) => {
                onPick(event.currentTarget.checked ? "2d" : "3d");
            }}
        />
    );
    // A layout that only draws flat shows Flat ticked and dimmed, and says so on hover.
    return flat ? (
        <Tooltip label="Draws flat">
            <div>
                <FieldRow>{control}</FieldRow>
            </div>
        </Tooltip>
    ) : (
        <FieldRow>{control}</FieldRow>
    );
}

/**
 * Seed, and Reshuffle, which applies a new seed at once.
 * @param props - Component props
 * @param props.values - The form's values
 * @param props.edit - Writes the form's values
 * @param props.onReshuffle - Applies the layout with a new random seed
 * @returns The fields
 */
function SeedField({
    values,
    edit,
    onReshuffle,
}: Readonly<{
    values: Record<string, unknown>;
    edit: (next: Record<string, unknown>) => void;
    onReshuffle: () => void;
}>): React.JSX.Element {
    const seed = typeof values.seed === "number" ? values.seed : undefined;
    return (
        <Group gap={8} wrap="nowrap" align="flex-end">
            <div style={{ flex: 1, minWidth: 0 }}>
                <FieldRow>
                    <PanelField
                        label="Seed"
                        kind="number"
                        width="fill"
                        value={seed ?? LAYOUT_SEED}
                        step={1}
                        decimalScale={0}
                        onChange={(next) => {
                            edit({ ...values, seed: Number(next) });
                        }}
                    />
                </FieldRow>
            </div>
            <Button size="compact-xs" variant="default" onClick={onReshuffle} mb={4}>
                Reshuffle
            </Button>
        </Group>
    );
}

/**
 * The map's columns: the drawn map's element (only when this map is the one drawn), the columns its
 * options read, and the ones the drawn map read.
 * @param input - what to read
 * @param input.session - the element's session
 * @param input.element - the element
 * @param input.values - the layout's options
 * @param input.isMap - whether the layout is the map
 * @param input.isCurrent - whether the layout is the one drawn
 * @returns the drawn map, and the two lines
 */
function mapLines(input: {
    session: GraphSession;
    element: GraphtyElement | null;
    values: Readonly<Record<string, unknown>>;
    isMap: boolean;
    isCurrent: boolean;
}): { mapDrawn: GraphtyElement | null; reads: string; read: string | undefined } {
    const { session, element, values, isMap, isCurrent } = input;
    const mapDrawn = isMap && isCurrent ? element : null;
    const reads = isMap ? locationLine(session, values) : "";
    return { mapDrawn, reads, read: drawnLine(mapDrawn) };
}

/**
 * Whether Apply would change the drawing: another layout, engine or options than the drawn one.
 * @param input - what to compare
 * @param input.isCurrent - whether the layout is the one drawn
 * @param input.engine - the form's engine
 * @param input.descriptor - the layout
 * @param input.current - the drawn layout
 * @param input.values - the form's options
 * @param input.read - the columns the drawn map read
 * @param input.reads - the columns the map reads now
 * @returns true when it differs
 */
function layoutDiffers(input: {
    isCurrent: boolean;
    engine: string | undefined;
    descriptor: LayoutDescriptor;
    current: GraphSession["layout"];
    values: Readonly<Record<string, unknown>>;
    read: string | undefined;
    reads: string;
}): boolean {
    const { isCurrent, engine, descriptor, current, values, read, reads } = input;
    return (
        !isCurrent ||
        (engine ?? descriptor.engine) !== current.engine ||
        !sameValues(values, current.options) ||
        // Another location designated since the map was drawn: Apply reads it.
        (read !== undefined && read !== reads)
    );
}

/**
 * The map's Location row, naming the columns it reads, with a note on what they held.
 * @param props - Component props
 * @param props.reads - the columns the map reads
 * @param props.mapNote - what the columns held
 * @param props.onLocation - goes to Data > Fields
 * @returns the row
 */
function MapLocation({
    reads,
    mapNote,
    onLocation,
}: Readonly<{ reads: string; mapNote: string; onLocation: () => void }>): React.JSX.Element {
    const name = useId();
    return (
        <Stack gap={2}>
            <Input.Wrapper size="xs" label="Location" labelElement="div" labelProps={{ id: name }}>
                <Button
                    size="compact-xs"
                    variant="default"
                    fullWidth
                    justify="flex-start"
                    aria-labelledby={name}
                    aria-description={reads === "" ? "none" : reads}
                    onClick={onLocation}
                >
                    {reads === "" ? "none" : reads}
                </Button>
            </Input.Wrapper>
            {mapNote === "" ? null : (
                <Text size="xs" c="dimmed">
                    {mapNote}
                </Text>
            )}
        </Stack>
    );
}

/**
 * The options the form draws through the shared options form: Shape is the dim control, Seed is
 * drawn with Reshuffle, and the map has fields of its own (its location columns, its map).
 * @param descriptor - the layout.
 * @param isMap - whether it is the map.
 * @returns the options, in catalog order.
 */
function drawnOptions(descriptor: LayoutDescriptor, isMap: boolean): OptionDescriptor[] {
    return descriptor.options.filter(
        (o) => o.name !== "dim" && o.name !== "seed" && o.name !== "map" && !(isMap && MAP_UNDRAWN_OPTIONS.has(o.name)),
    );
}

/**
 * The form's lines that are not options: Shape, Seed, the map's Location and Map (with room for the
 * Address and Credit of a map of the reader's own), and Apply. The options fill the rest of six.
 * @param shape - whether Shape is drawn.
 * @param isMap - whether the layout is the map.
 * @param seed - whether it takes a seed.
 * @returns how many lines.
 */
function ownLines(shape: boolean, isMap: boolean, seed: boolean): number {
    return (shape ? 1 : 0) + (isMap ? 4 : 0) + (seed ? 1 : 0) + 1;
}

/**
 * The form for one layout, in its own pop-over beside the Layout list: Shape, its key options,
 * Seed and Reshuffle, the cost line and Apply, at most six lines, with the rest of its options
 * behind the pop-over's "..." (beside it again). Nothing runs while the reader edits; Apply (or Enter on it) lays the graph out, as one
 * undoable step of the element's, and a disabled "Applied" says the graph is drawn so already.
 * Enter in a field applies too but keeps the form open, so several values can be tried in turn.
 * A refusal shows above the button and the form stays.
 * @param props - Component props
 * @param props.session - The element's session
 * @param props.descriptor - The layout
 * @param props.anchor - What the form's pop-over opens beside
 * @param props.onClose - Called as the form's pop-over closes
 * @param props.focusButton - Whether focus starts on the button
 * @param props.onApplied - Called once a layout has been applied
 * @param props.onKeyDown - The host's key handling
 * @param props.shapeChoice - Whether the form offers its own Shape
 * @returns The form
 */
export function LayoutForm({
    session,
    descriptor,
    anchor,
    onClose,
    focusButton = false,
    onApplied,
    onKeyDown,
    shapeChoice = true,
}: Readonly<LayoutFormProps>): React.JSX.Element {
    const { element, store } = useWorkspace();
    const current = session.layout;
    // The descriptor carries the engine its row applies: an engine row's, else the default.
    const isCurrent = isDrawn(session, descriptor);
    // on reload: fresh: read: the values the form opens on, read again from graphty-element's layout
    const [start] = useState(() => ({
        values: startingValues(session, descriptor),
        engine: engineOf(descriptor),
    }));
    // What the reader edited and has not applied is kept in the store (layoutDrafts), so a form
    // closed without Apply, or a reload, opens again on the edits while it would still open on the
    // same values (the drawn layout, the selection, unchanged).
    const draftKey = `${descriptor.id}/${start.engine ?? ""}`;
    const draft = useWorkspaceState(
        (state) => state.layoutDrafts[draftKey] as (typeof state.layoutDrafts)[string] | undefined,
    );
    const values: Record<string, unknown> =
        draft !== undefined && sameValues(draft.basis, start.values) ? draft.values : start.values;
    const setValues = (next: Record<string, unknown>): void => {
        store.set((state) => {
            const { [draftKey]: _was, ...rest } = state.layoutDrafts;
            return {
                layoutDrafts: sameValues(next, start.values)
                    ? rest
                    : { ...rest, [draftKey]: { basis: start.values, values: next } },
            };
        });
    };
    // Undefined: the catalog's default engine for the layout. Each engine has a row of its own.
    const { engine } = start;
    // on reload: fresh: notice: a refusal shown above Apply, which Apply shows again
    const [error, setError] = useState<string | null>(null);
    const formRef = useRef<HTMLFormElement>(null);
    // Focus starts on the button so Enter applies; on the first control when it is disabled
    // ("Applied"), so focus stays in the form and Esc still steps back.
    useEffect(() => {
        if (focusButton) {
            const form = formRef.current;
            const submit = form?.querySelector<HTMLButtonElement>('button[type="submit"]:not(:disabled)');
            (submit ?? form?.querySelector<HTMLElement>("button, input"))?.focus();
        }
    }, [focusButton]);

    // The map's form: its Shape picks the map, and it names the columns it reads (designated in
    // Data > Fields), the warnings about what they held, and the map it draws on.
    const isMap = descriptor.id === MAP_LAYOUT;
    const arranged = isCurrent ? current.arrangedDimension : undefined;
    const drawnShape = values.dim === start.values.dim ? arranged : undefined;
    const shape = isMap ? mapShapeOf(values) : shapeOf(values, drawnShape);
    const startShape = isMap ? mapShapeOf(start.values) : shapeOf(start.values, arranged);
    const showShape = shapeChoice && current.dimension === "3d" && descriptor.maxDimensions === 3;
    const drawsFlat = shapeChoice && current.dimension === "3d" && descriptor.maxDimensions === 2;
    const { mapDrawn, reads, read } = mapLines({ session, element, values, isMap, isCurrent });
    const differs = layoutDiffers({ isCurrent, engine, descriptor, current, values, read, reads });
    const reason = unavailable(session, descriptor, values);
    const estimate = session.estimate({ op: "layout.set", id: descriptor.id, engine, options: values });

    const edit = (next: Record<string, unknown>): void => {
        setValues(next);
        setError(null);
    };
    const apply = (asked: Record<string, unknown>, close = true): void => {
        setError(null);
        session.layout.set(descriptor.id, engine === undefined ? { options: asked } : { engine, options: asked }).then(
            () => {
                layoutChanged(session, descriptor.id, "applied");
                if (close) {
                    onApplied?.();
                }
            },
            (failure: unknown) => {
                layoutChanged(session, descriptor.id, "failed");
                setError(
                    layoutErrorWords(failure) ??
                        `${layoutName(descriptor)} could not lay out this graph, so the drawing is unchanged`,
                );
            },
        );
    };
    // A new map is drawn under nodes that stay where they are, so on the applied map with nothing
    // else edited it applies at once, and the form stays open.
    const pickMap = (map: BasemapConfig): void => {
        const next = { ...values, map };
        if (isCurrent && !differs) {
            setValues(next);
            setError(null);
            session.layout.set(descriptor.id, { options: next }).then(
                () => {
                    layoutChanged(session, descriptor.id, "applied");
                },
                () => {
                    layoutChanged(session, descriptor.id, "failed");
                    setError(`${layoutName(descriptor)} could not draw this map`);
                },
            );
            return;
        }
        edit(next);
    };
    const pickShape = (picked: "2d" | "3d"): void => {
        edit(shapePicked(picked, picked === startShape ? start.values : null, values, isMap));
    };

    // One note under Location: what the columns held.
    const mapNote = (mapDrawn?.mapFrame?.warnings ?? [])
        .flatMap((w) => locationFieldWords(w.code, w.params) ?? [])
        .join("; ");
    const words = (option: OptionDescriptor): ReturnType<typeof optionWords> => optionWords(descriptor.id, option);

    const takesSeed = descriptor.options.some((o) => o.name === "seed");
    const seed = takesSeed ? (
        <SeedField
            values={values}
            edit={edit}
            onReshuffle={() => {
                const next = { ...values, seed: randomSeed() };
                setValues(next);
                apply(next);
            }}
        />
    ) : undefined;

    const drawn = drawnOptions(descriptor, isMap);
    const { shown, groups } = cutOptions(
        drawn,
        undefined,
        MAX_ROWS - ownLines(showShape || drawsFlat, isMap, takesSeed),
    );
    const optionsForm = (options: typeof drawn, after?: React.ReactNode): React.JSX.Element => (
        <OptionsForm
            session={session}
            options={options}
            values={values}
            flat
            words={words}
            canUseSelectedNode
            onChange={(name, value) => {
                edit({ ...values, [name]: value });
            }}
            after={after}
            choiceNote={(_option, refusal) => columnFitWords(refusal) ?? ""}
        />
    );
    // Apply, or Enter in a field: a field's Enter applies and leaves the form open.
    const submit = (fromField: boolean): void => {
        if (differs && reason === null) {
            apply(values, !fromField);
        }
    };
    const { action, panels } = useMoreOptions(
        groups.map((group, at) => ({ name: groupName(groups.length, at), content: optionsForm(group) })),
        () => {
            submit(true);
        },
    );

    return (
        <Popout
            opened
            onOpenChange={(open) => {
                if (!open) {
                    onClose();
                }
            }}
        >
            <Popout.Panel
                width={300}
                placement="right"
                alignment="end"
                anchorX={anchor}
                anchorY={anchor}
                header={{ variant: "title", title: layoutName(descriptor) }}
                closeLabel={`Close ${layoutName(descriptor)}`}
                actions={action === undefined ? undefined : [action]}
            >
                <Popout.Content>
                    <form // eslint-disable-line jsx-a11y/no-noninteractive-element-interactions -- catches Esc bubbling from the form's own controls for the host
                        aria-label={layoutName(descriptor)}
                        ref={formRef}
                        onKeyDown={onKeyDown}
                        onSubmit={(event) => {
                            event.preventDefault();
                            const focused = document.activeElement;
                            submit(focused instanceof HTMLInputElement && formRef.current?.contains(focused) === true);
                        }}
                    >
                        <PanelLabelsProvider showLabels>
                            <Stack gap={4}>
                                {showShape ? <ShapeField shape={shape} onPick={pickShape} isMap={isMap} /> : null}
                                {drawsFlat ? <ShapeField shape="2d" onPick={pickShape} flat /> : null}
                                {isMap ? (
                                    <MapLocation
                                        reads={reads}
                                        mapNote={mapNote}
                                        onLocation={() => {
                                            store.set({ page: "panels", place: "data" });
                                        }}
                                    />
                                ) : null}
                                {optionsForm(shown, seed)}
                                {isMap ? (
                                    <MapSourceFields
                                        value={values.map as BasemapConfig | null | undefined}
                                        onChange={pickMap}
                                    />
                                ) : null}
                                {error === null ? null : (
                                    <Text size="xs" c="var(--cm-text-danger)" role="alert">
                                        {error}
                                    </Text>
                                )}
                                <ApplyRow reason={reason} seconds={estimate.seconds} differs={differs} />
                            </Stack>
                        </PanelLabelsProvider>
                    </form>
                    {panels}
                </Popout.Content>
            </Popout.Panel>
        </Popout>
    );
}
