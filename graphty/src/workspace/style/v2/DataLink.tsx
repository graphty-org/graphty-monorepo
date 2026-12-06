/**
 * A value is fixed by default; making it calculated (from a data field or a Graph value) is always THE calculated link
 * icon right after its control (`PropertyRow`'s link pop-out, the one every line draws), never an option, tab or menu
 * row of the control itself (owner, 2026-11-28: "calculated MUST always be the calculated link icon, not a separate
 * option").
 */

import React from "react";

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
