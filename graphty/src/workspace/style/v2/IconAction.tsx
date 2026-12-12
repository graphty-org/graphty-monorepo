/**
 * Layout rule 10: every button in the Style panel, its pop-overs and the link dialog is an icon button, named by its
 * tooltip and its aria-label, with no word beside its glyph.
 */

import { ActionIcon, Tooltip } from "@mantine/core";
import React from "react";

import { GLYPHS } from "../../glyphs";

/** Props for IconAction. */
interface IconActionProps extends Omit<React.ComponentPropsWithoutRef<"button">, "children" | "color"> {
    /** Its name: its tooltip and aria-label. */
    readonly label: string;
    readonly glyph: keyof typeof GLYPHS;
}

/**
 * An icon button with its tooltip.
 * @param props - Component props
 * @param props.label - its name
 * @param props.glyph - its icon
 * @returns The button
 */
export const IconAction = React.forwardRef<HTMLButtonElement, IconActionProps>(function IconAction(
    { label, glyph, ...rest },
    ref,
) {
    const Glyph = GLYPHS[glyph];
    return (
        <Tooltip label={label}>
            <ActionIcon ref={ref} {...rest} variant="subtle" size="sm" aria-label={rest["aria-label"] ?? label}>
                <Glyph size={14} aria-hidden />
            </ActionIcon>
        </Tooltip>
    );
});
