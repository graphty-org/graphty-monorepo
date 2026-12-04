import { AdvancedButton, Popout } from "@graphty/compact-mantine";
import { Tooltip } from "@mantine/core";
import React, { useContext } from "react";

import { GLYPHS } from "../glyphs";
import { type MoreGroup, SettingsDepth, useMoreOptions } from "./MoreOptions";
import { useHeaderMore } from "./useHeaderMore";

/** Props for SettingsPopout. */
interface SettingsPopoutProps {
    /** Names the button: its tooltip and accessible name, and the panel's heading unless `title` is set. */
    label: string;
    /** The panel's heading, when it differs from the button's name. */
    title?: string;
    /** The button's tooltip, when it says more than its name. */
    tip?: string;
    /** Whether a setting inside is changed from its default, drawn on and said by the button. */
    changed?: boolean;
    /** Whether the panel is open, when the caller drives it. */
    opened?: boolean;
    /** Called when the panel opens or closes. */
    onOpenChange?: (opened: boolean) => void;
    /** The panel's width. */
    width?: number;
    /** The side of the button it opens on: `right` only where the row sits at the window's start edge. */
    placement?: "left" | "right";
    /** The highest the panel's top may sit. */
    boundaryTop?: number;
    /** What the panel lines up beside, when not its button: the whole pop-over the button sits in (`usePopoverAnchor`). */
    anchor?: React.RefObject<HTMLElement | null>;
    /** The button's glyph; the settings gear by default. */
    icon?: React.ReactNode;
    /** More settings behind the header's "...", each group opening its own pop-over beside this one. */
    more?: readonly MoreGroup[];
    /** The settings. */
    children: React.ReactNode;
}

/**
 * A row's settings, the one way every panel shows them: a row draws its key values inline, and all
 * its other settings go in this one light popover, opened by the 24px settings button in the row's
 * trailing slot and anchored to it. Its less common settings go behind the "..." in its header
 * (`more`), which opens a second-level pop-over beside it. Pop-overs nest at most two levels deep
 * (design/ui/input-rules.md), so one of these opened from a second-level pop-over throws while
 * developing; a child that picks a value (a color, a column) is a dedicated picker and no level.
 * @param props - Component props
 * @param props.label - Names the button, and the panel unless `title` is set
 * @param props.title - The panel's heading
 * @param props.tip - The button's tooltip
 * @param props.changed - Whether a setting inside is changed from its default
 * @param props.opened - Whether the panel is open, when the caller drives it
 * @param props.onOpenChange - Called when the panel opens or closes
 * @param props.width - The panel's width
 * @param props.placement - The side of the button it opens on
 * @param props.boundaryTop - The highest the panel's top may sit
 * @param props.anchor - What the panel lines up beside, when not its button
 * @param props.icon - The button's glyph
 * @param props.more - More settings behind the header's "..."
 * @param props.children - The settings
 * @returns The button and its popover
 */
export function SettingsPopout({
    label,
    title = label,
    tip = label,
    changed = false,
    opened,
    onOpenChange,
    width = 264,
    placement = "left",
    boundaryTop,
    anchor,
    icon = <GLYPHS.settings size={14} aria-hidden />,
    more = [],
    children,
}: Readonly<SettingsPopoutProps>): React.JSX.Element {
    const header = useHeaderMore();
    const depth = useContext(SettingsDepth);
    if (depth >= 2 && import.meta.env.DEV) {
        throw new Error(`The ${label} popover would open a third level of pop-overs: draw its settings flat there.`);
    }
    const { action, panels } = useMoreOptions(more);
    return (
        <Popout opened={opened} onOpenChange={onOpenChange}>
            <Popout.Trigger>
                <Tooltip label={tip}>
                    <AdvancedButton label={label} changed={changed} icon={icon} />
                </Tooltip>
            </Popout.Trigger>
            <Popout.Panel
                width={width}
                placement={placement}
                alignment="start"
                boundaryTop={boundaryTop}
                anchorX={anchor}
                header={{ variant: "title", title }}
                more={header.more}
                closeLabel={`Close ${title}`}
                actions={action === undefined ? undefined : [action]}
            >
                <Popout.Content>
                    <SettingsDepth.Provider value={depth + 1}>
                        {header.body(children)}
                        {panels}
                    </SettingsDepth.Provider>
                </Popout.Content>
            </Popout.Panel>
        </Popout>
    );
}
