import { Popout } from "@graphty/compact-mantine";
import { type Channel } from "@graphty/graphty-element/schema";
import React from "react";

import { type RowContext } from "./PropertyRow";
import { type DataChoice } from "./row";
import { ValuePicker } from "./ValuePicker";

/** The source list's width: as wide as the panel's rows. */
const LIST_WIDTH = 248;

/** The source list's first choice: words the reader types, the same on every element. */
const FIXED_TEXT = "Fixed text";
/** The source list's row for text built from words and values. */
export const FORMATTED_STRING = "Formatted string";

/**
 * The source list in a pop-out, docked to its trigger, with "Fixed text" first.
 * @param props - Component props
 * @param props.target - nodes or edges
 * @param props.channel - the channel the pick goes on
 * @param props.opened - whether it is open
 * @param props.onOpenChange - opens or closes it
 * @param props.onPick - called with the pick
 * @param props.onFixed - called when the reader picks Fixed text; left out, the list has no such row
 * @param props.inUse - the path already read, listed first
 * @param props.fixedInForce - whether the line holds typed words, so Fixed text is marked
 * @param props.onFormatted - called when the reader picks Formatted string; left out, the list has no such row
 * @param props.formattedInForce - whether the line holds a formatted string, so Formatted string is marked
 * @param props.title - the pop-out's title
 * @param props.children - the trigger
 * @param props.before - drawn above the list: a linked value's unlink
 * @returns The pop-out
 */
export function SourcePicker({
    target,
    channel,
    opened,
    onOpenChange,
    onPick,
    onFixed,
    inUse = [],
    fixedInForce = false,
    onFormatted,
    formattedInForce = false,
    title,
    before,
    children,
}: Readonly<{
    target: RowContext["side"];
    channel: Channel;
    opened: boolean;
    onOpenChange: (open: boolean) => void;
    onPick: (choice: DataChoice) => void;
    onFixed?: () => void;
    inUse?: readonly string[];
    fixedInForce?: boolean;
    onFormatted?: () => void;
    formattedInForce?: boolean;
    title: string;
    /** Drawn above the list: a linked value's unlink (Style panel v2, layout rule 9). */
    before?: React.ReactNode;
    children: React.ReactElement;
}>): React.JSX.Element {
    return (
        <Popout opened={opened} onOpenChange={onOpenChange}>
            <Popout.Trigger>{children}</Popout.Trigger>
            <Popout.Panel width={LIST_WIDTH} header={{ variant: "title", title }} closeLabel={`Close ${title}`}>
                {before}
                <ValuePicker
                    title={title}
                    target={target}
                    channel={channel}
                    inUse={inUse}
                    onPick={onPick}
                    fixedLabel={onFixed === undefined ? undefined : FIXED_TEXT}
                    onFixed={onFixed}
                    fixedInForce={fixedInForce}
                    formattedLabel={onFormatted === undefined ? undefined : FORMATTED_STRING}
                    onFormatted={onFormatted}
                    formattedInForce={formattedInForce}
                    onClose={() => {
                        onOpenChange(false);
                    }}
                />
            </Popout.Panel>
        </Popout>
    );
}
