/**
 * The "..." of a settings pop-over (design/ui/input-rules.md): the advanced button in the pop-over's header, which
 * opens a new pop-over beside it, never in its place. A pop-over with one group of more settings opens it directly;
 * with several, "..." opens a menu of the groups and choosing one opens that group's pop-over beside. One group
 * pop-over is open at a time. Shared by every pop-over of options (Analyze, Shortest path, Layout, Layout settings),
 * so there is one "..." component in the app.
 */

import { Popout } from "@graphty/compact-mantine";
import type { OptionDescriptor } from "@graphty/graphty-element/catalog";
import { Menu } from "@mantine/core";
import React, { createContext, useContext, useMemo, useState } from "react";

import { GLYPHS } from "../glyphs";
import { drawnYet } from "./notYetDrawn";
import { splitOptions } from "./splitOptions";

/** The "..." button's name and tooltip, the same in every pop-over. */
const MORE_NAME = "More settings";

/** The most lines a pop-over holds (owner, 2026-11-23: six components tall). */
export const MAX_ROWS = 6;

/** A group pop-over's width: the settings pop-over's own. */
const GROUP_WIDTH = 264;

/**
 * How deep in settings pop-overs this part of the tree is: 0 on a surface, 1 in a settings pop-over, 2 in a group
 * opened from its "...". Pop-overs nest at most two deep; dedicated pickers (a drop-down's list, a color picker, a
 * menu) are not levels.
 */
export const SettingsDepth = createContext(0);

/** One group of more settings: its name and its lines. */
export interface MoreGroup {
    readonly name: string;
    readonly content: React.ReactNode;
}

/** A pop-over header's button, as compact-mantine's Popout takes it. */
interface HeaderAction {
    id: string;
    icon: React.ReactNode;
    label: string;
    onClick: () => void;
}

/**
 * A form's options cut into the lines shown in the pop-over and the groups behind its "...": the key options first,
 * as many as `room` allows, then the rest (the key options left over, then the advanced ones) in groups of six,
 * in catalog order. The cut is generic: the app knows nothing of any one algorithm or layout.
 * @param options - the options the form draws, in catalog order.
 * @param algorithm - the algorithm or layout, for the options not drawn yet.
 * @param room - how many option lines the pop-over has room for.
 * @returns the options shown, and each group's options.
 */
export function cutOptions(
    options: readonly OptionDescriptor[],
    algorithm: string | undefined,
    room: number,
): { shown: OptionDescriptor[]; groups: OptionDescriptor[][] } {
    const { key, advanced } = splitOptions(options.filter((option) => drawnYet(algorithm, option.name)));
    const fits = Math.max(0, room);
    const rest = [...key.slice(fits), ...advanced];
    const groups: OptionDescriptor[][] = [];
    for (let at = 0; at < rest.length; at += MAX_ROWS) {
        groups.push(rest.slice(at, at + MAX_ROWS));
    }
    return { shown: key.slice(0, fits), groups };
}

/**
 * Each group's name: "Advanced" alone, else numbered in order.
 * @param count - how many groups there are.
 * @param at - the group's place.
 * @returns the name.
 */
export function groupName(count: number, at: number): string {
    return count === 1 ? "Advanced" : `Advanced ${String(at + 1)}`;
}

/**
 * What a form opened from a toolbar pop-over's list opens beside: the whole pop-over, so the form sits clear of its
 * edge, never over its padding.
 * @param body - an element inside the pop-over.
 * @returns a ref to the pop-over around it, or to the element itself outside one.
 */
export function usePopoverAnchor(body: React.RefObject<HTMLElement | null>): React.RefObject<HTMLElement | null> {
    return useMemo(
        () => ({
            get current() {
                return body.current?.closest<HTMLElement>(".mantine-Popover-dropdown") ?? body.current;
            },
        }),
        [body],
    );
}

/**
 * The "..." of a pop-over: the header button to hand to its `Popout.Panel` `actions`, and the group pop-overs (and
 * the menu of them) to draw inside that panel, so they open beside it.
 * @param groups - the groups of more settings, in menu order; none draws no "...".
 * @param onEnter - the form's submit, for a pop-over that is a form: the group pop-overs render outside its
 * `<form>` (in the pop-out portal), so each group is a form of its own whose submit (Enter in a field) calls this.
 * @returns the header action, or undefined with no groups, and what to draw inside the panel.
 */
export function useMoreOptions(
    groups: readonly MoreGroup[],
    onEnter?: () => void,
): {
    action: HeaderAction | undefined;
    panels: React.ReactNode;
} {
    const depth = useContext(SettingsDepth);
    // on reload: fresh: pointer: a group pop-over or menu held open by its control
    const [open, setOpen] = useState<string | null>(null);
    // on reload: fresh: pointer: a menu held open by its control
    const [menu, setMenu] = useState(false);
    if (groups.length === 0) {
        return { action: undefined, panels: null };
    }
    if (depth >= 2 && import.meta.env.DEV) {
        throw new Error('A "..." inside a second-level pop-over would open a third level: draw its settings there.');
    }
    const [only] = groups;
    const action: HeaderAction = {
        id: "more",
        icon: <GLYPHS.more size={14} aria-hidden />,
        label: MORE_NAME,
        onClick: () => {
            if (groups.length === 1) {
                setOpen((now) => (now === only.name ? null : only.name));
            } else {
                setMenu((now) => !now);
            }
        },
    };
    const panels = (
        <>
            {groups.length > 1 ? (
                <Menu opened={menu} onChange={setMenu} position="bottom-end" withinPortal={false}>
                    <Menu.Target>
                        {/* The menu opens under the header's "...", which compact-mantine draws itself. */}
                        <span
                            aria-hidden
                            style={{
                                position: "absolute",
                                top: 0,
                                insetInlineEnd: 32,
                                width: 24,
                                height: 32,
                                // Only where the menu opens: a press goes to the "..." under it.
                                pointerEvents: "none",
                            }}
                        />
                    </Menu.Target>
                    <Menu.Dropdown aria-label={MORE_NAME}>
                        {groups.map((group) => (
                            <Menu.Item
                                key={group.name}
                                onClick={() => {
                                    setOpen(group.name);
                                }}
                            >
                                {group.name}
                            </Menu.Item>
                        ))}
                    </Menu.Dropdown>
                </Menu>
            ) : null}
            {groups.map((group) => (
                <Popout
                    key={group.name}
                    opened={open === group.name}
                    onOpenChange={(next) => {
                        if (!next) {
                            setOpen((now) => (now === group.name ? null : now));
                        }
                    }}
                >
                    <Popout.Panel
                        width={GROUP_WIDTH}
                        placement="right"
                        alignment="start"
                        anchorX="parent"
                        anchorY="parent"
                        header={{ variant: "title", title: group.name }}
                        closeLabel={`Close ${group.name}`}
                    >
                        <Popout.Content>
                            <SettingsDepth.Provider value={depth + 1}>
                                <div data-more-group={group.name}>
                                    {onEnter === undefined ? (
                                        group.content
                                    ) : (
                                        <form
                                            onSubmit={(event) => {
                                                event.preventDefault();
                                                onEnter();
                                            }}
                                        >
                                            {group.content}
                                            {/* What Enter in a field submits through, as in the pop-over's own form. */}
                                            <button type="submit" hidden tabIndex={-1} aria-hidden />
                                        </form>
                                    )}
                                </div>
                            </SettingsDepth.Provider>
                        </Popout.Content>
                    </Popout.Panel>
                </Popout>
            ))}
        </>
    );
    return { action, panels };
}
