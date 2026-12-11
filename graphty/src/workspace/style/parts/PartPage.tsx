/**
 * One setting of a part as a line, as a part's settings and Find a setting draw it: a set one is
 * its ordinary line with its minus; an unset one is its name and a "+" that adds its line, waiting
 * for a value.
 */

import type { Channel } from "@graphty/graphty-element/catalog";
import { ActionIcon, Tooltip } from "@mantine/core";
import React, { useState } from "react";

import { GLYPHS } from "../../glyphs";
import { useWorkspace } from "../../state/WorkspaceContext";
import { shownChannel } from "../offered";
import { Field, type RowContext } from "../PropertyRow";
import { lineIn, partlySet } from "../row";
import { WireframeRow } from "../Section";
import { writeWireframe } from "../shaderSlots";
import { focusLineNext } from "../useFocusLine";
import { failureWords } from "../words";
import { partWord } from "./find";

/**
 * One setting as a line: its field when the row sets it or it waits for a value, else its name
 * and a "+" that adds it.
 * @param props - Component props
 * @param props.ctx - the row
 * @param props.channel - the setting
 * @param props.word - its name on the line, where its item is already said ("Blur" under Drop shadow)
 * @returns The line, or nothing for a setting the element does not offer here
 */
export function ChannelLine({
    ctx,
    channel,
    word = partWord(channel),
}: Readonly<{ ctx: RowContext; channel: Channel; word?: string }>): React.JSX.Element | null {
    const { store } = useWorkspace();
    // on reload: fresh: pointer: a line added by "+" waiting for a value; nothing is written until a pick
    const [waiting, setWaiting] = useState(false);
    const held = lineIn(ctx, channel) !== undefined || partlySet(ctx, channel) !== undefined;
    const descriptor = shownChannel(ctx.session, ctx.side, channel, held);
    if (descriptor?.renderable !== true) {
        return null;
    }
    if (channel === "node.wireframe" && held) {
        return <WireframeRow ctx={ctx} />;
    }
    if (held || waiting) {
        return (
            <Field
                ctx={ctx}
                descriptor={descriptor}
                word={word}
                pending={!held}
                onCancel={() => {
                    setWaiting(false);
                }}
            />
        );
    }
    // Named in full, as it is away from its item's heading: "Add node shadow blur".
    const label = `Add ${ctx.side} ${partWord(channel).toLowerCase()}`;
    const add = (): void => {
        focusLineNext(ctx.session, channel);
        if (channel === "node.wireframe") {
            writeWireframe(ctx, true).catch((error: unknown) => {
                store.set({ notice: { message: failureWords(partWord(channel), "added", error), error: true } });
            });
            return;
        }
        setWaiting(true);
        store.set({ announcement: `${partWord(channel)} added: pick a value` });
    };
    return (
        // Not a `data-line`: focus asked for the line "+" adds goes to its field, never to this "+".
        <div className="ws-row" data-unset-line={channel}>
            <div className="ws-field" data-named="">
                <span className="ws-field-label">
                    <span className="ws-field-name" title={word}>
                        {word}
                    </span>
                </span>
                <div className="ws-field-control" />
                <span className="ws-slot" />
                <span className="ws-slot">
                    <Tooltip label={label} position="top">
                        <ActionIcon variant="subtle" size="sm" aria-label={label} onClick={add}>
                            <GLYPHS.add size={14} aria-hidden />
                        </ActionIcon>
                    </Tooltip>
                </span>
            </div>
        </div>
    );
}
