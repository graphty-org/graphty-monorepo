/**
 * A value is fixed by default; making it calculated (from a data field or a Graph value) is always THE calculated link
 * icon right after its control (`LinkPopout`, the one every line draws), never an option, tab or menu row of the
 * control itself (owner, 2026-11-28: "calculated MUST always be the calculated link icon, not a separate option"). Its
 * pop-out is the shared value picker: the fixed choice first (picking it unlinks), then Graph value, then the fields.
 */

import type { DataChannel } from "@graphty/graphty-element/catalog";
import React, { useState } from "react";

import { IconButton } from "../IconButtons";
import { LinkPopout, type RowContext } from "../PropertyRow";
import { ValuePicker } from "../ValuePicker";
import { fieldsFor } from "./dataEntries";

/** Why a node-id column is refused: it names nodes, it holds no amounts or groups to draw. */
const NODE_IDS = "Holds node ids";

/**
 * A data row's or entry's link.
 * @param props - Component props
 * @param props.ctx - the row
 * @param props.channel - the data channel, whose fields fit
 * @param props.label - its name, tooltip and pop-out's title ("Node stripes by data")
 * @param props.fixedLabel - the fixed choice's name ("Fixed values")
 * @param props.linked - whether the value is calculated now
 * @param props.inUse - the fields it reads now
 * @param props.onField - makes it read a field, by path
 * @param props.onGraph - makes it a Graph value
 * @param props.onUnlink - returns it to fixed
 * @returns The link
 */
export function DataLink({
    ctx,
    channel,
    label,
    fixedLabel,
    linked,
    inUse,
    onField,
    onGraph,
    onUnlink,
}: Readonly<{
    ctx: RowContext;
    channel: DataChannel;
    label: string;
    fixedLabel: string;
    linked: boolean;
    inUse: readonly string[];
    onField: (path: string) => void;
    onGraph: () => void;
    onUnlink: () => void;
}>): React.JSX.Element {
    // on reload: fresh: pointer: the pop-out held open by its link
    const [open, setOpen] = useState(false);
    const fits = new Map(fieldsFor(ctx.session, channel, []).map((field) => [field.id, field.disabledReason]));
    const close = (then: () => void) => (): void => {
        setOpen(false);
        then();
    };
    return (
        <LinkPopout label={label} open={open} onOpenChange={setOpen} linked={linked}>
            {/* Layout rule 9 (owner, 2026-12-03): no "Fixed ..." row; a calculated value's unlink icon returns it to
                its fixed value. */}
            {linked ? (
                <IconButton
                    label={`Unlink, back to ${fixedLabel.toLowerCase()}`}
                    glyph="unlink"
                    onClick={close(onUnlink)}
                />
            ) : null}
            <ValuePicker
                title={label}
                target="node"
                inUse={inUse}
                refusal={(path) => (fits.has(path) ? fits.get(path) : NODE_IDS)}
                formattedLabel="Graph value"
                onFormatted={close(onGraph)}
                onPick={(_, path) => {
                    close(() => {
                        onField(path);
                    })();
                }}
                onClose={close(() => undefined)}
            />
        </LinkPopout>
    );
}

/**
 * The control and its link in one control area (layout rule 12): the control takes the room, the link its 24 px slot
 * after it, so the link never covers the value and the value truncates before it.
 * @param props - Component props
 * @param props.control - the line's control
 * @param props.link - its link
 * @returns The two
 */
export function LinkedControl({
    control,
    link,
}: Readonly<{ control: React.ReactNode; link: React.ReactNode }>): React.JSX.Element {
    return (
        <div className="ws-linked-control">
            <div>{control}</div>
            <span className="ws-slot">{link}</span>
        </div>
    );
}
