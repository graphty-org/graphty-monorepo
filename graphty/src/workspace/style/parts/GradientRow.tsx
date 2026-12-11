/**
 * The gradient of a node's Fill in the Style panel by part: the
 * gradient's stops drawn and edited in the shared gradient editor, read from and written to the
 * element's two list channels (`node.gradientColors`, `node.gradientStops`) through the catalog's
 * one reader and writer of their items, both in one step. The editor picks colors without
 * opacity, so a stop keeps the opacity its color was written with. The row draws the gradient as a
 * button; the editor opens from it in a pop-out as wide as the editor's color picker (240), which
 * the panel's own column is too narrow to hold.
 */

import { type ColorStop, GradientEditor, Popout } from "@graphty/compact-mantine";
import {
    type Channel,
    readChannelList,
    supersedingValue,
    toColorValue,
    writeChannelList,
} from "@graphty/graphty-element/catalog";
import { Button } from "@mantine/core";
import React, { useRef, useState } from "react";

import { useWorkspace } from "../../state/WorkspaceContext";
import type { RowContext } from "../PropertyRow";
import { lineIn, writeIn } from "../row";
import { olderSpelling } from "../v2/things";
import { failureWords } from "../words";

/** The stops a gradient the row does not set yet starts from, for the reader to change. */
const STARTING: readonly ColorStop[] = [
    { id: "0", offset: 0, color: "#ffffff" },
    { id: "1", offset: 1, color: "#000000" },
];

/**
 * The stops a gradient's colors and offsets make: one per color, at its offset, else spread
 * evenly; and each stop's color as written, by stop id.
 * @param colors - the colors.
 * @param offsets - their offsets, if any.
 * @returns the stops and the colors as written.
 */
function stopsOf(
    colors: readonly unknown[],
    offsets: readonly unknown[],
): { stops: ColorStop[]; written: ReadonlyMap<string, string> } {
    if (colors.length === 0) {
        return { stops: [...STARTING], written: new Map() };
    }
    const even = offsets.length !== colors.length;
    return {
        stops: colors.map((color, at) => ({
            id: String(at),
            offset: even ? at / Math.max(1, colors.length - 1) : Number(offsets[at]),
            color: toColorValue(String(color))?.hex.slice(0, 7) ?? "#000000",
        })),
        written: new Map(colors.map((color, at) => [String(at), String(color)])),
    };
}

/**
 * A stop's color to write: as it was written when the reader did not change it, else the new color
 * with the opacity the stop had.
 * @param stop - the stop.
 * @param written - the color the stop was written with, if it was.
 * @returns the color.
 */
function colorOf(stop: ColorStop, written: string | undefined): string {
    const was = written === undefined ? undefined : toColorValue(written)?.hex;
    if (written === undefined || was === undefined) {
        return stop.color;
    }
    return was.slice(0, 7).toLowerCase() === stop.color.toLowerCase() ? written : `${stop.color}${was.slice(7)}`;
}

/** What the row and its pop-out are called. */
const COLORS = "Gradient colors";

/**
 * The gradient's stops row: see the file header. Drawn while the row sets the gradient's colors,
 * or waits for them.
 * @param props - Component props
 * @param props.ctx - the row
 * @returns The row
 */
export function GradientRow({ ctx }: Readonly<{ ctx: RowContext }>): React.JSX.Element {
    return (
        <div className="ws-row" data-line="node.gradientColors" data-set="">
            <span className="ws-field-label">
                <span className="ws-field-name">Colors</span>
            </span>
            <GradientButton ctx={ctx} />
        </div>
    );
}

/**
 * The gradient drawn as a button that opens the gradient editor: the row's control, and Style
 * panel v2's Fill and Line rows' control while they draw a gradient.
 * @param props - Component props
 * @param props.ctx - the row
 * @returns The button and its pop-out
 */
export function GradientButton({ ctx }: Readonly<{ ctx: RowContext }>): React.JSX.Element {
    const { store } = useWorkspace();
    const colorsChannel = ctx.side === "edge" ? "edge.gradientColors" : "node.gradientColors";
    const stopsChannel = ctx.side === "edge" ? "edge.gradientStops" : "node.gradientStops";
    const older = olderSpelling(ctx, colorsChannel);
    return (
        <GradientBar
            label={`Edit ${ctx.side} ${COLORS.toLowerCase()}`}
            colors={readChannelList(colorsChannel, drawnColors(ctx, colorsChannel, older))}
            offsets={readChannelList(stopsChannel, lineIn(ctx, stopsChannel)?.value)}
            onWrite={(colors, offsets) => {
                writeIn(
                    ctx,
                    colorsChannel,
                    { value: writeChannelList(colorsChannel, colors) },
                    // The older spelling the bar started from is cleared in the same step: the list replaces it.
                    {
                        [stopsChannel]: writeChannelList(stopsChannel, offsets),
                        ...(older === undefined ? {} : { [older]: undefined }),
                    },
                    true,
                ).catch((error: unknown) => {
                    store.set({ notice: { message: failureWords("The gradient", "changed", error), error: true } });
                });
            }}
        />
    );
}

/**
 * The gradient's colors as drawn: the row's list, else its older spelling read as the list by graphty-element.
 * @param ctx - the row.
 * @param colorsChannel - the gradient's colors channel.
 * @param older - the older spelling the row sets.
 * @returns the list's value.
 */
function drawnColors(ctx: RowContext, colorsChannel: Channel, older: Channel | undefined): unknown {
    const own = lineIn(ctx, colorsChannel)?.value;
    return own !== undefined || older === undefined
        ? own
        : supersedingValue(older, (channel) => lineIn(ctx, channel)?.value);
}

/**
 * A gradient drawn as a button that opens the shared gradient editor, over any list of colors
 * (a fill's, a line's, a label background's).
 * @param props - Component props
 * @param props.label - the button's accessible name
 * @param props.colors - the colors, in order
 * @param props.offsets - each color's offset, when the gradient has them (else spread evenly)
 * @param props.onWrite - writes the colors and their offsets, sorted by offset
 * @returns The button and its pop-out
 */
export function GradientBar({
    label,
    colors,
    offsets = [],
    onWrite,
}: Readonly<{
    label: string;
    colors: readonly unknown[];
    offsets?: readonly unknown[];
    onWrite: (colors: string[], offsets: number[]) => void;
}>): React.JSX.Element {
    const moving = useRef(false);
    // on reload: fresh: pointer: a pop-over opened for a change; each stop is written as it settles
    const [opened, setOpened] = useState(false);
    const { stops, written } = stopsOf(colors, offsets);
    const bar = stops.map((stop) => `${stop.color} ${String(stop.offset * 100)}%`).join(", ");
    const write = (next: readonly ColorStop[]): void => {
        const sorted = [...next].sort((a, b) => a.offset - b.offset);
        onWrite(
            sorted.map((stop) => colorOf(stop, written.get(stop.id))),
            sorted.map((stop) => Math.round(stop.offset * 1000) / 1000),
        );
    };
    return (
        <Popout opened={opened} onOpenChange={setOpened}>
            <Popout.Trigger>
                <Button
                    variant="default"
                    size="compact-xs"
                    fullWidth
                    aria-label={label}
                    className="ws-gradient-button"
                    style={{ background: `linear-gradient(to right, ${bar})` }}
                />
            </Popout.Trigger>
            <Popout.Panel
                width={240}
                placement="left"
                alignment="start"
                header={{ variant: "title", title: COLORS }}
                closeLabel={`Close ${COLORS.toLowerCase()}`}
            >
                <GradientEditor
                    stops={stops}
                    showDirection={false}
                    maxStops={Number.POSITIVE_INFINITY}
                    onChange={(changed) => {
                        // A drag reports every step; it is written once, when it settles.
                        if (!moving.current) {
                            write(changed);
                        }
                    }}
                    onChangeStart={() => {
                        moving.current = true;
                    }}
                    onChangeEnd={(changed) => {
                        moving.current = false;
                        write(changed);
                    }}
                />
            </Popout.Panel>
        </Popout>
    );
}
