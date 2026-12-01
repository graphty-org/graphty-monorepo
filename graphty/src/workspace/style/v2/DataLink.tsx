/**
 * A value is fixed by default; making it calculated (from a data field or a Graph value) is always the link icon
 * right after its control, never an option, tab or menu row of the control itself (owner, 2026-11-28: "calculated
 * MUST always be the calculated link icon, not a separate option"). The link's menu lists where the value can come
 * from; once calculated, its menu starts with Unlink, which returns the value to fixed.
 */

import { ActionIcon, Menu, Tooltip } from "@mantine/core";
import React from "react";

import { GLYPHS } from "../../glyphs";

/** One place the value can come from, a row of the link's menu ("Field", "Graph value"). */
export interface LinkSource {
    readonly id: string;
    readonly name: string;
    readonly onPick: () => void;
}

/**
 * The control and its link in one control area: the control takes the room, the link its 24 px slot after it.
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

/**
 * The link icon and its menu.
 * @param props - Component props
 * @param props.label - its name, tooltip and menu's name ("Node stripes by data")
 * @param props.linked - whether the value is calculated now
 * @param props.sources - where it can come from
 * @param props.onUnlink - returns the value to fixed
 * @returns The link
 */
export function DataLink({
    label,
    linked,
    sources,
    onUnlink,
}: Readonly<{
    label: string;
    linked: boolean;
    sources: readonly LinkSource[];
    onUnlink: () => void;
}>): React.JSX.Element {
    return (
        <Menu position="bottom-end">
            <Menu.Target>
                <Tooltip label={label}>
                    <ActionIcon
                        variant="subtle"
                        size="sm"
                        aria-label={label}
                        aria-pressed={linked}
                        data-linked={linked ? "" : undefined}
                    >
                        <GLYPHS.link size={14} aria-hidden />
                    </ActionIcon>
                </Tooltip>
            </Menu.Target>
            <Menu.Dropdown aria-label={label}>
                {linked ? (
                    <Menu.Item leftSection={<GLYPHS.unlink size={14} aria-hidden />} onClick={onUnlink}>
                        Unlink
                    </Menu.Item>
                ) : null}
                {sources.map((source) => (
                    <Menu.Item key={source.id} onClick={source.onPick}>
                        {source.name}
                    </Menu.Item>
                ))}
            </Menu.Dropdown>
        </Menu>
    );
}
