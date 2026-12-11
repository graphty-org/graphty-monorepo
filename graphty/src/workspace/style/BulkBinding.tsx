import { Popout } from "@graphty/compact-mantine";
import type { ChannelDescriptor } from "@graphty/graphty-element/catalog";
import type { LayerId } from "@graphty/graphty-element/schema";
import type { GraphSession } from "@graphty/graphty-element/session";
import React, { useEffect, useRef, useState } from "react";

import { GLYPHS } from "../glyphs";
import { BindingPopover } from "./BindingPopover";
import { useChangeSource } from "./changeSource";
import {
    bulkHeld,
    type DataBinding,
    type DataChoice,
    type Held,
    type KeptBulk,
    type LayerBinding,
    type LayerValues,
    layerValues,
    type Prefill,
    propose,
    sourceName,
} from "./row";
import { bindingTitle } from "./words";

export type { LayerValues } from "./row";

/** What a property varied by Layer writes: the values of the first `count` layers in list order. */
export type LayerSequence = (count: number) => readonly LayerValues[];

/** The width of the popover, as every field's pop-out. */
const POPOUT_WIDTH = 240;

/** Props for BulkBinding. */
interface BulkBindingProps {
    readonly session: GraphSession;
    readonly descriptor: ChannelDescriptor;
    /** The layers a write reaches, in list order (top first), with their row names. */
    readonly layers: readonly { readonly id: LayerId; readonly name: string }[];
    /** The popover as the reader left it (bulkOpened makes it as it opens). */
    readonly kept: KeptBulk;
    /** Keeps a change to it. */
    readonly onKeep: (next: KeptBulk) => void;
    /** Told the field the reader picked with Change source, so another property opens on it. */
    readonly onPicked?: (choice: DataChoice) => void;
    /** The field last picked for these layers: from each layer's own values, one click reads it. */
    readonly remembered?: DataChoice;
    /** What the popover sits beside: the property's row. */
    readonly anchor: React.RefObject<HTMLElement | null>;
    /**
     * By Layer: writes each layer its value, at each change (`last` false) and when the popover
     * closes (`last` true); the caller makes them one undo step.
     */
    readonly onApplyEach: (sequence: LayerSequence, combine: LayerBinding["combine"], last: boolean) => void;
    /** By a value of the data: copies the binding into each layer, at each change and when it closes. */
    readonly onApplyBinding: (binding: DataBinding, last: boolean) => void;
    /** Closed with nothing to write. */
    readonly onCancel: () => void;
    /** Closed by Escape after a change: the caller hands focus back to what opened it. */
    readonly onEscaped?: () => void;
}

/**
 * A new palette by Layer: every row still on the value its layer had when the popover opened takes
 * the palette's color, so the choice shows at once (every row starts as its layer's own value, and
 * an own value outranks the palette). A row changed in this popover keeps its color, as an own
 * value on one layer keeps it.
 * @param before - the binding before the change
 * @param after - the binding after it
 * @param prefill - each layer's value when the popover opened
 * @returns the binding to hold
 */
function repaletted(before: LayerBinding, after: LayerBinding, prefill: Prefill | undefined): LayerBinding {
    if (after.palette === before.palette || after.map === undefined || prefill === undefined) {
        return after;
    }
    const opened = new Map<string, unknown>(prefill.map((each) => [each.id, each.value]));
    const map = Object.fromEntries(
        Object.entries(after.map).filter(([id, value]) => !sameValue(opened.get(id), value)),
    ) as LayerBinding["map"];
    return { ...after, map };
}

/**
 * Whether two values are one, a hex color in either case.
 * @param a - one value
 * @param b - the other
 * @returns whether they are the same
 */
function sameValue(a: unknown, b: unknown): boolean {
    return typeof a === "string" && typeof b === "string" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/**
 * Varying a property of several layers: the one binding popover, opened beside the property's row.
 * Each change is written as it is made, so the drawing and the key show it, and the writes of one
 * open are one undo step: each layer its own plain value (by Layer) or its own copy of the binding
 * (by a value of the data). Closed unchanged, it writes nothing.
 * @param props - Component props
 * @param props.session - the element's session
 * @param props.descriptor - the property
 * @param props.layers - the layers, top first
 * @param props.kept - the popover as the reader left it
 * @param props.onKeep - keeps a change to it
 * @param props.onPicked - told the field picked with Change source
 * @param props.remembered - the field last picked for these layers
 * @param props.anchor - the property's row
 * @param props.onApplyEach - writes each layer its value
 * @param props.onApplyBinding - copies a binding into each layer
 * @param props.onCancel - closed with nothing to write
 * @param props.onEscaped - closed by Escape after a change
 * @returns The popover
 */
export function BulkBinding({
    session,
    descriptor,
    layers,
    kept,
    onKeep,
    onPicked,
    remembered,
    anchor,
    onApplyEach,
    onApplyBinding,
    onCancel,
    onEscaped,
}: BulkBindingProps): React.JSX.Element | null {
    const { channel } = descriptor;
    // The values when it opened: each change is written at once, so the layers' values move on.
    const { held, opened, changed } = kept;
    // on reload: fresh: derived: mounted only while the kept popover is open, and closing it unmounts it
    const [open, setOpen] = useState(true);
    // Whether the key that closes it is Escape: the pop-out's manager closes it on that key,
    // after this listener heard it on the way down.
    const escaping = useRef(false);
    useEffect(() => {
        const hear = (event: KeyboardEvent | PointerEvent): void => {
            escaping.current = event instanceof KeyboardEvent && event.key === "Escape";
        };
        document.addEventListener("keydown", hear, true);
        document.addEventListener("pointerdown", hear, true);
        return () => {
            document.removeEventListener("keydown", hear, true);
            document.removeEventListener("pointerdown", hear, true);
        };
    }, []);
    const ids = layers.map((layer) => layer.id);
    const apply = (next: Held, last: boolean): void => {
        if (next.kind === "layers") {
            const { binding } = next;
            onApplyEach((count) => layerValues(session, binding, channel, ids, count) ?? [], binding.combine, last);
        } else {
            onApplyBinding(next.binding, last);
        }
    };
    const setHeld = (next: Held): void => {
        onKeep({ ...kept, held: next, changed: true });
        apply(next, false);
    };
    const change = (choice: DataChoice): void => {
        const next = bulkHeld(session, descriptor, ids.length, choice, opened);
        if (next !== null) {
            onPicked?.(choice);
            setHeld(next);
        }
    };
    // Back to each layer's own value, when the popover kept them.
    const byLayer =
        opened === undefined
            ? undefined
            : {
                  count: ids.length,
                  onPick: () => {
                      const next = bulkHeld(session, descriptor, ids.length, "layer", opened);
                      if (next !== null) {
                          setHeld(next);
                      }
                  },
              };
    // v2: Change source is the dialog's header button, its list beside the dialog; back on a value of the data, it
    // offers each layer's own value again.
    const changeSource = useChangeSource({
        descriptor,
        inUse: held.kind === "data" ? [held.binding.by] : [],
        onSource: change,
        byLayer: held.kind === "data" ? byLayer : undefined,
    });
    if (ids.length === 0) {
        return null;
    }
    const source = held.kind === "layers" ? undefined : (sourceName(session, held.binding) ?? held.binding.by);
    // From each layer's own values, the field last picked for these layers is one click away.
    const proposal = remembered === undefined ? undefined : propose(session, remembered, channel);
    const rememberedField =
        remembered === undefined || proposal?.ok !== true || !("by" in proposal.binding)
            ? undefined
            : {
                  name: sourceName(session, proposal.binding) ?? proposal.binding.by,
                  onPick: () => {
                      change(remembered);
                  },
              };
    return (
        <Popout
            opened={open}
            onOpenChange={(next) => {
                setOpen(next);
                if (next) {
                    return;
                }
                // Opened on the layers' own values and closed unchanged: nothing to write.
                if (opened !== undefined && changed !== true) {
                    onCancel();
                    return;
                }
                if (escaping.current) {
                    onEscaped?.();
                }
                apply(held, true);
            }}
        >
            <Popout.Panel
                width={POPOUT_WIDTH}
                anchorY={anchor}
                header={{ variant: "title", title: bindingTitle(channel, source) }}
                closeLabel={`Close ${bindingTitle(channel, source)}`}
                actions={[
                    changeSource.action,
                    // On each layer's own values, the field last picked for these layers: one click in the header.
                    ...(held.kind === "layers" && rememberedField !== undefined
                        ? [
                              {
                                  id: "remembered-field",
                                  label: `By ${rememberedField.name}`,
                                  icon: <GLYPHS.attribute size={14} aria-hidden />,
                                  onClick: rememberedField.onPick,
                              },
                          ]
                        : []),
                ]}
            >
                <Popout.Content>
                    {changeSource.picker}
                    {held.kind === "layers" ? (
                        <BindingPopover
                            descriptor={descriptor}
                            layers={ids}
                            binding={held.binding}
                            onChange={(binding) => {
                                setHeld({ kind: "layers", binding: repaletted(held.binding, binding, opened) });
                            }}
                            onSource={change}
                            remembered={rememberedField}
                        />
                    ) : (
                        <BindingPopover
                            descriptor={descriptor}
                            layerId={ids[0]}
                            binding={held.binding}
                            source={sourceName(session, held.binding) ?? held.binding.by}
                            held
                            onChange={(binding) => {
                                setHeld({ kind: "data", binding });
                            }}
                            onSource={change}
                            byLayer={byLayer}
                        />
                    )}
                </Popout.Content>
            </Popout.Panel>
        </Popout>
    );
}
