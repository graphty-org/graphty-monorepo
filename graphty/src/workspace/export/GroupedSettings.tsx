import { AdvancedButton, Popout, PopoutManager } from "@graphty/compact-mantine";
import { Box, Menu, Tooltip } from "@mantine/core";
import React, { useEffect, useRef, useState } from "react";

import { GLYPHS } from "../glyphs";

/** One group of settings: a menu entry under "...", opening its own pop-over. */
export interface SettingsGroup {
    readonly id: string;
    /** The entry's words and the pop-over's heading. */
    readonly title: string;
    /** Whether a setting in it is changed from its default, marked on its entry. */
    readonly changed?: boolean;
    readonly content: React.ReactNode;
}

/** A command under "...", below the groups: a menu row that runs at once. */
interface SettingsAction {
    readonly label: string;
    readonly disabled?: boolean;
    readonly onRun: () => void;
}

/** Props for GroupedSettings. */
interface GroupedSettingsProps {
    /** Names the "..." button: its tooltip and accessible name. */
    readonly label: string;
    readonly groups: readonly SettingsGroup[];
    /** Commands listed after the groups, under their heading. */
    readonly actions?: { readonly heading: string; readonly items: readonly SettingsAction[] };
    /** Called when a group's pop-over opens or closes. */
    readonly onOpenChange?: (opened: boolean) => void;
}

/**
 * The "..." menu's entries: each group, marked when set, then the commands under their heading.
 * @param props - Component props
 * @param props.groups - The groups
 * @param props.actions - The commands
 * @param props.onPick - Opens a group's pop-over
 * @returns The entries
 */
function MenuEntries({
    groups,
    actions,
    onPick,
}: Readonly<{
    groups: readonly SettingsGroup[];
    actions: GroupedSettingsProps["actions"];
    onPick: (id: string) => void;
}>): React.JSX.Element {
    return (
        <>
            {groups.map((group) => (
                <Menu.Item
                    key={group.id}
                    aria-description={group.changed === true ? "Changed" : undefined}
                    rightSection={
                        group.changed === true ? (
                            <Box
                                w={6}
                                h={6}
                                bg="var(--mantine-primary-color-filled)"
                                style={{ borderRadius: 3 }}
                                aria-hidden
                            />
                        ) : null
                    }
                    onClick={() => {
                        onPick(group.id);
                    }}
                >
                    {group.title}
                </Menu.Item>
            ))}
            {actions === undefined ? null : (
                <>
                    {groups.length > 0 ? <Menu.Divider /> : null}
                    <Menu.Label>{actions.heading}</Menu.Label>
                    {actions.items.map((item) => (
                        <Menu.Item key={item.label} disabled={item.disabled} onClick={item.onRun}>
                            {item.label}
                        </Menu.Item>
                    ))}
                </>
            )}
        </>
    );
}

/** The pop-overs' width. */
const WIDTH = 264;

/**
 * A surface's "..." (design/ui/input-rules.md): with one group and nothing else it opens that
 * group's pop-over directly; otherwise it opens a menu of the groups (each marked when set) and
 * commands, and a group opens its own pop-over. Every pop-over opens beside the dialog the button
 * sits in, never over it, and only one is open at a time.
 * @param props - Component props
 * @param props.label - Names the button
 * @param props.groups - The groups
 * @param props.actions - The commands after the groups
 * @param props.onOpenChange - Told when a pop-over opens or closes
 * @returns The button, its menu and the open group's pop-over
 */
export function GroupedSettings({ label, groups, actions, onOpenChange }: GroupedSettingsProps): React.JSX.Element {
    // on reload: fresh: pointer: the group pop-over the reader opened for a look
    const [open, setOpen] = useState<string | null>(null);
    const button = useRef<HTMLButtonElement>(null);
    // The dialog's edge the pop-over opens beside, else the button's.
    const edge = useRef<HTMLElement | null>(null);
    const show = (id: string | null): void => {
        edge.current = button.current?.closest<HTMLElement>(".mantine-Modal-content") ?? button.current;
        setOpen(id);
        onOpenChange?.(id !== null);
    };
    const shown = groups.find((group) => group.id === open);
    // A group that goes while open (the last pinned item unpinned) closes its pop-over.
    const gone = open !== null && shown === undefined;
    useEffect(() => {
        if (gone) {
            setOpen(null);
            onOpenChange?.(false);
        }
    }, [gone, onOpenChange]);
    const direct = groups.length === 1 && actions === undefined;
    const changed = groups.some((group) => group.changed === true);
    const More = GLYPHS.more;
    const face = (
        <AdvancedButton
            ref={button}
            label={label}
            changed={changed}
            icon={<More size={14} aria-hidden />}
            // A press on it while its pop-over is open is the button's, not a press outside.
            data-popout-trigger
            aria-expanded={direct ? open !== null : undefined}
            aria-haspopup={direct ? "dialog" : undefined}
            onClick={
                direct
                    ? () => {
                          show(open === null ? groups[0].id : null);
                      }
                    : undefined
            }
        />
    );
    return (
        <PopoutManager>
            {direct ? (
                <Tooltip label={label}>{face}</Tooltip>
            ) : (
                <Menu position="bottom-end" withinPortal>
                    {/* The tooltip outside the target, so the button itself says it opens a menu. */}
                    <Tooltip label={label}>
                        <Menu.Target>{face}</Menu.Target>
                    </Tooltip>
                    <Menu.Dropdown aria-label={label}>
                        <MenuEntries groups={groups} actions={actions} onPick={show} />
                    </Menu.Dropdown>
                </Menu>
            )}
            {/* compact-mantine's outside-press check closes a pop-over on its host dialog's backdrop only
                when that dialog holds an expanded data-popout-trigger, and the Menu owns the button's
                aria-expanded. Opened from a menu entry, the pop-over has no such trigger, so this
                hidden mark stands in for it until compact-mantine handles pop-overs opened from a menu. */}
            {!direct && shown !== undefined ? <span hidden data-popout-trigger aria-expanded="true" /> : null}
            <Popout
                opened={shown !== undefined}
                onOpenChange={(opened) => {
                    if (!opened) {
                        show(null);
                    }
                }}
            >
                {shown === undefined ? null : (
                    <Popout.Panel
                        width={WIDTH}
                        placement="right"
                        alignment="start"
                        anchorX={edge}
                        anchorY={button}
                        gap={8}
                        header={{ variant: "title", title: shown.title }}
                        closeLabel={`Close ${shown.title}`}
                    >
                        <Popout.Content>{shown.content}</Popout.Content>
                    </Popout.Panel>
                )}
            </Popout>
        </PopoutManager>
    );
}
