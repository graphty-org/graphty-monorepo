import { Popout, TargetTooltip } from "@graphty/compact-mantine";
import { ActionIcon, Menu, Stack } from "@mantine/core";
import React, { useRef, useState } from "react";

import { GLYPHS } from "../glyphs";
import { SettingsPopout } from "./SettingsPopout";

/** One group of less common settings under a "..." (design/ui/input-rules.md). */
export interface OptionGroup {
    /** Its id, unique among the groups. */
    readonly id: string;
    /** Its name: the menu entry and its pop-over's title. */
    readonly title: string;
    /** Whether the reader set something in it, which marks its entry. */
    readonly set?: boolean;
    /** Its controls, drawn while its pop-over is open. */
    readonly body: React.ReactNode;
}

/**
 * The "..." button of a surface's less common settings (design/ui/input-rules.md, "The '...' menu of
 * groups"): with several groups it opens a menu of them, each marked when set, and each opens its own
 * pop-over beside the button; with one group it opens that group's pop-over at once. Never in place.
 * Composed from ActionIcon, Menu and Popout, as compact-mantine has no such component; it needs a
 * PopoutManager above it.
 * @param props - Component props
 * @param props.groups - The groups, in menu order
 * @param props.label - The button's name and tooltip
 * @param props.width - The pop-overs' width
 * @param props.placement - Which side of the button the pop-overs open on
 * @returns The button, its menu and the pop-overs
 */
export function GroupsMenu({
    groups,
    label = "More",
    width = 300,
    placement = "left",
}: Readonly<{
    groups: readonly OptionGroup[];
    label?: string;
    width?: number;
    placement?: "left" | "right";
}>): React.JSX.Element {
    // on reload: fresh: pointer: a pop-over opened from "..." for a look
    const [open, setOpen] = useState<string | null>(null);
    const anchor = useRef<HTMLButtonElement>(null);
    const button = (
        // Off while a group is open: picking one hands the focus back to "..." for a moment, which
        // opened the tooltip against the pop-over's corner as it appeared.
        <TargetTooltip label={label} disabled={open !== null}>
            <ActionIcon ref={anchor} variant="subtle" size="sm" aria-label={label}>
                <GLYPHS.more size={14} aria-hidden />
            </ActionIcon>
        </TargetTooltip>
    );
    const panel = (group: OptionGroup, anchored: boolean): React.JSX.Element => (
        <Popout.Panel
            width={width}
            header={{ variant: "title", title: group.title }}
            closeLabel={`Close ${group.title}`}
            placement={placement}
            {...(anchored ? { anchorX: anchor, anchorY: anchor } : {})}
        >
            <Popout.Content>
                <Stack gap="xs">{group.body}</Stack>
            </Popout.Content>
        </Popout.Panel>
    );
    const [only] = groups;
    if (groups.length === 1) {
        // One group: the app's one settings pop-over, opened from "..." at once.
        return (
            <SettingsPopout
                label={label}
                title={only.title}
                width={width}
                placement={placement === "right" ? "right" : "left"}
                icon={<GLYPHS.more size={14} aria-hidden />}
            >
                <Stack gap="xs">{only.body}</Stack>
            </SettingsPopout>
        );
    }
    return (
        <>
            <Menu position="bottom-end">
                <Menu.Target>{button}</Menu.Target>
                <Menu.Dropdown>
                    {groups.map((group) => (
                        <Menu.Item
                            key={group.id}
                            aria-description={group.set === true ? "Set" : undefined}
                            rightSection={group.set === true ? <GLYPHS.check size={12} aria-hidden /> : undefined}
                            onClick={() => {
                                setOpen(group.id);
                            }}
                        >
                            {group.title}
                        </Menu.Item>
                    ))}
                </Menu.Dropdown>
            </Menu>
            {groups.map((group) => (
                // Opened from the menu, so there is no Popout.Trigger: the panel docks beside "...".
                <Popout
                    key={group.id}
                    opened={open === group.id}
                    onOpenChange={(opened) => {
                        setOpen(opened ? group.id : null);
                    }}
                >
                    {open === group.id ? panel(group, true) : null}
                </Popout>
            ))}
        </>
    );
}
