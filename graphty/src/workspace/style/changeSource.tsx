/**
 * Style panel v2's Change source for the link-a-value dialog: a button in the dialog's header and the attribute list
 * in a pop-over beside the dialog (owner's input rules: nothing opens in place).
 */

import type { PopoutPanelProps } from "@graphty/compact-mantine";
import type { ChannelDescriptor } from "@graphty/graphty-element/catalog";
import React, { useState } from "react";

import { GLYPHS } from "../glyphs";
import type { DataChoice } from "./row";
import { BesidePopover } from "./v2/dataLines";
import { ValuePicker } from "./ValuePicker";

/** Change source's name: its button's and the pop-over's it opens. */
const CHANGE_SOURCE = "Change source";

/** A button in a pop-out panel's header (compact-mantine's `actions`). */
type HeaderAction = NonNullable<PopoutPanelProps["actions"]>[number];

/**
 * Style panel v2's Change source: a button in the link dialog's header, which opens the attribute list in a pop-over
 * beside the dialog (owner's input rules: nothing opens in place, and the dialog is at most 6 lines tall). The
 * dialog's title already names the source. The host puts `action` in its panel's header and `picker` in its content.
 * @param props - what the list needs
 * @param props.descriptor - the bound property
 * @param props.inUse - the path the binding reads now, listed first; none for Layer
 * @param props.onSource - reads another attribute or result instead
 * @param props.byLayer - several layers: the list's "each layer's own value" row, which puts each layer back on its
 *   own value
 * @returns the header button and the pop-over
 */
export function useChangeSource({
    descriptor,
    inUse,
    onSource,
    byLayer,
}: Readonly<{
    descriptor: ChannelDescriptor;
    inUse: readonly string[];
    onSource: (choice: DataChoice) => void;
    byLayer?: { readonly count: number; readonly onPick: () => void };
}>): { action: HeaderAction; picker: React.ReactNode } {
    // on reload: fresh: pointer: a list held open by its button
    const [choosing, setChoosing] = useState(false);
    return {
        action: {
            id: "change-source",
            label: CHANGE_SOURCE,
            icon: <GLYPHS.switchTo size={14} aria-hidden />,
            onClick: () => {
                setChoosing((now) => !now);
            },
        },
        picker: (
            <BesidePopover title={CHANGE_SOURCE} opened={choosing} onOpenChange={setChoosing}>
                <ValuePicker
                    title={CHANGE_SOURCE}
                    target={descriptor.target}
                    channel={descriptor.channel}
                    inUse={inUse}
                    byLayer={
                        byLayer === undefined
                            ? undefined
                            : {
                                  count: byLayer.count,
                                  onPick: () => {
                                      setChoosing(false);
                                      byLayer.onPick();
                                  },
                              }
                    }
                    onPick={(choice) => {
                        setChoosing(false);
                        onSource(choice);
                    }}
                    onClose={() => {
                        setChoosing(false);
                    }}
                />
            </BesidePopover>
        ),
    };
}
