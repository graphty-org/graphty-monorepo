/**
 * Buttons as icons (owner, 2026-11-28: "add a rule that buttons must use icons"): an action button, and the tab strip
 * whose grouped buttons keep the tab rule (all icons, or all words).
 */

import { ActionIcon, Tooltip } from "@mantine/core";
import React from "react";

import { GLYPHS } from "../glyphs";
import { InTabStrip } from "./segmentGlyphs";

/**
 * A pop-over's tab strip: the strip's line, whose grouped buttons are tabs (all icons, or all words).
 * @param props - Component props
 * @param props.children - the strip's line
 * @returns The strip
 */
export function TabStrip({ children }: Readonly<{ children: React.ReactNode }>): React.JSX.Element {
    return (
        <div data-strip="">
            <InTabStrip.Provider value>{children}</InTabStrip.Provider>
        </div>
    );
}

/**
 * Marks its grouped buttons as a tab strip's, for a strip drawn in an element of its own.
 * @param props - Component props
 * @param props.children - the strip
 * @returns The children
 */
export function TabStripOptions({ children }: Readonly<{ children: React.ReactNode }>): React.JSX.Element {
    return <InTabStrip.Provider value>{children}</InTabStrip.Provider>;
}

/**
 * An action button: its icon, named by its tooltip and to a screen reader (owner, 2026-11-28: "add a rule that buttons
 * must use icons"). A dialog's commit buttons (Done, OK, Cancel) keep their words.
 * @param props - Component props
 * @param props.label - what it does, its tooltip and accessible name
 * @param props.glyph - its icon
 * @param props.onClick - what it does
 * @param props.expanded - whether what it opens is open, for a button that opens something
 * @returns The button
 */
export function IconButton({
    label,
    glyph,
    onClick,
    expanded,
}: Readonly<{
    label: string;
    glyph: keyof typeof GLYPHS;
    onClick: () => void;
    expanded?: boolean;
}>): React.JSX.Element {
    const Glyph = GLYPHS[glyph];
    return (
        <Tooltip label={label}>
            <ActionIcon variant="subtle" size="sm" aria-label={label} aria-expanded={expanded} onClick={onClick}>
                <Glyph size={14} aria-hidden />
            </ActionIcon>
        </Tooltip>
    );
}
