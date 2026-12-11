import { PanelField, TargetTooltip } from "@graphty/compact-mantine";
import { ActionIcon, Menu, Tooltip } from "@mantine/core";
import React, { useEffect, useRef, useState } from "react";

import { GLYPHS } from "../glyphs";
import { useWorkspace } from "../state/WorkspaceContext";
import { type RowContext } from "./PropertyRow";
import { lineIn } from "./row";
import { writeWireframe } from "./shaderSlots";
import { channelWord, failureWords, fieldName, TWO_WORDS } from "./words";

/**
 * The Shape section's Wireframe row: On or Off, and a minus. On writes `node.wireframe` with the
 * low-detail mesh, off writes it off and drops the detail, the minus takes both away; each is one
 * undo step (decisions-v2, section 7).
 * @param props - Component props
 * @param props.ctx - the row
 * @returns The row
 */
export function WireframeRow({ ctx }: Readonly<{ ctx: RowContext }>): React.JSX.Element {
    const { store } = useWorkspace();
    const value = lineIn(ctx, "node.wireframe")?.value;
    const label = channelWord("node.wireframe");
    const fail = (verb: string) => (error: unknown) => {
        store.set({ notice: { message: failureWords(label, verb, error), error: true } });
    };
    const words = TWO_WORDS["node.wireframe"] ?? [];
    return (
        <div className="ws-row" data-line="node.wireframe" data-set="">
            <div className="ws-field" data-named="">
                <span className="ws-field-label">
                    <span className="ws-field-name" title={label} aria-hidden>
                        {label}
                    </span>
                </span>
                <div className="ws-field-control">
                    <PanelField
                        label={fieldName("node.wireframe")}
                        kind="select"
                        width="fill"
                        value={value === true ? "on" : "off"}
                        data={words.map(([on, word]) => ({ value: on ? "on" : "off", label: word }))}
                        onChange={(picked) => {
                            if (picked === "on" || picked === "off") {
                                writeWireframe(ctx, picked === "on").catch(fail("changed"));
                            }
                        }}
                    />
                </div>
                <span className="ws-slot" />
                <span className="ws-slot">
                    <Tooltip label={`Remove ${label.toLowerCase()}`} position="top">
                        <ActionIcon
                            variant="subtle"
                            size="sm"
                            aria-label={`Remove ${label.toLowerCase()}`}
                            onClick={() => {
                                writeWireframe(ctx, undefined).catch(fail("removed"));
                            }}
                        >
                            <GLYPHS.remove size={14} aria-hidden />
                        </ActionIcon>
                    </Tooltip>
                </span>
            </div>
        </div>
    );
}

/**
 * One thing a section's "+" can add: its key and its name in the menu, or, with `choices`, a
 * submenu whose items are what is added.
 */
export interface AddOption {
    readonly key: string;
    readonly label: string;
    readonly choices?: readonly AddOption[];
    /** Words drawn at the item's end, such as how many values will not convert. */
    readonly detail?: string;
    /** Shown but not pickable: its name only. */
    readonly disabled?: boolean;
    /** What it does, as its tooltip, where its name alone does not say. */
    readonly hint?: string;
    /** Drawn before its name, such as a pencil on an item that edits something already there. */
    readonly icon?: React.ReactNode;
    /** Its accessible name, where it says more than its words ("Edit card 2"); it holds them. */
    readonly name?: string;
}

/**
 * A "+" button's name: "Add to node shape", or "Add to background" where the title is the kind.
 * @param kind - nodes, edges or the background.
 * @param title - what it adds to.
 * @returns the name.
 */
function addName(kind: string, title: string): string {
    const what = title.toLowerCase();
    return what === kind ? `Add to ${kind}` : `Add to ${kind} ${what}`;
}

/**
 * A section's "+", named for the kind and the section ("Add to node shape"), so a layer on nodes
 * and edges never has two controls with one name: a menu of what it can still add, or, with one
 * thing left, a button that adds it. An option with choices opens a submenu of them. With nothing
 * left it stays in place, disabled, saying so in its tooltip on hover, and is no Tab stop: a "+"
 * that adds nothing is a dead stop on a keyboard walk, and the lines it would add are already
 * there, each one a stop of its own.
 * @param props - Component props
 * @param props.kind - nodes or edges
 * @param props.title - the section's title
 * @param props.options - what it can add, in menu order
 * @param props.onAdd - adds one, by its key
 * @param props.disabledReason - why it adds nothing on this graph, which disables it as a full one is
 * @param props.expanded - whether the pop-out its one item opens is open (a shader gallery)
 * @param props.inRow - a style's own "+" on its row ("Add to node glow"), which adds its settings
 * @param props.groups - what it can add in groups, drawn as one list in group order; in place of `options`
 * @param props.opened - whether its menu is open, when the caller drives it
 * @param props.onOpenChange - called when its menu opens or closes
 * @param props.alwaysMenu - opens its menu even for one item (Style panel v2)
 * @param props.name - its accessible name and tooltip, in place of "Add to <kind> <title>" (a list's
 *   "Add slice", Style panel v2)
 * @returns The button and its menu
 */
export function AddButton({
    kind,
    title,
    options: flat = [],
    onAdd,
    disabledReason,
    expanded,
    inRow = false,
    groups,
    opened,
    onOpenChange,
    alwaysMenu = false,
    name: named,
}: Readonly<{
    kind: "node" | "edge" | "background";
    title: string;
    options?: readonly AddOption[];
    onAdd: (key: string) => void;
    disabledReason?: string;
    expanded?: boolean;
    /** A style's own "+" on its row, adding the style's settings: never its section's "+". */
    inRow?: boolean;
    groups?: readonly (readonly AddOption[])[];
    opened?: boolean;
    onOpenChange?: (opened: boolean) => void;
    /** Opens its menu even for one item, so the reader sees what it adds (Style panel v2). */
    alwaysMenu?: boolean;
    name?: string;
}>): React.JSX.Element | null {
    const shown = menuGroups(groups, flat);
    const options = shown.flat();
    const name = named ?? addName(kind, title);
    const full = options.every((option) => option.disabled === true) || disabledReason !== undefined;
    const reason = disabledReason ?? `Everything in ${kind} ${title.toLowerCase()} is set`;
    const button = (
        <ActionIcon
            variant="subtle"
            size="sm"
            className={inRow ? "ws-row-add" : "cm-section-add"}
            aria-label={name}
            aria-disabled={full ? true : undefined}
            data-disabled={full ? true : undefined}
            aria-description={full ? reason : undefined}
            tabIndex={full ? -1 : undefined}
            data-plus={inRow ? undefined : ""}
        >
            <GLYPHS.add size={14} aria-hidden />
        </ActionIcon>
    );
    if (full) {
        return <Tooltip label={reason}>{button}</Tooltip>;
    }
    const [only] = options;
    if (options.length === 1 && only.choices === undefined && !alwaysMenu) {
        // A menu of one item is one more click for nothing: the "+" adds it. Its tooltip is its
        // name, so a reader who hovers it and one who hears it meet one name. One that opens a
        // gallery says it opens one, and whether it is open.
        const opens = only.key === "shader:gallery";
        return (
            <Tooltip label={name}>
                {React.cloneElement(button, {
                    "aria-haspopup": opens ? "dialog" : undefined,
                    "aria-expanded": opens ? expanded === true : undefined,
                    onClick: () => {
                        onAdd(only.key);
                    },
                })}
            </Tooltip>
        );
    }
    return (
        <AddMenu
            groups={shown}
            onAdd={onAdd}
            opened={opened}
            onOpenChange={onOpenChange}
            target={<TargetTooltip label={name}>{button}</TargetTooltip>}
        />
    );
}

/**
 * A "+" menu's groups: the groups given, less the empty ones, else the one list.
 * @param groups - the groups, if any.
 * @param flat - the one list.
 * @returns the groups to draw.
 */
function menuGroups(
    groups: readonly (readonly AddOption[])[] | undefined,
    flat: readonly AddOption[],
): readonly (readonly AddOption[])[] {
    return groups === undefined ? [flat] : groups.filter((group) => group.length > 0);
}

/**
 * A "+" menu, its groups drawn as one list. Without a target it opens from a zero-width
 * anchor at the header's end, beside the "+" an empty section carries; with nothing pickable it
 * draws nothing.
 * @param props - Component props
 * @param props.groups - the items, in groups
 * @param props.onAdd - adds one, by its key
 * @param props.opened - whether it is open, when the caller drives it
 * @param props.onOpenChange - called when it opens or closes
 * @param props.target - the "+" that opens it
 * @returns The menu
 */
function AddMenu({
    groups,
    onAdd,
    opened,
    onOpenChange,
    target = <span aria-hidden style={{ display: "inline-block", width: 0, height: 24 }} />,
}: Readonly<{
    groups: readonly (readonly AddOption[])[];
    onAdd: (key: string) => void;
    opened?: boolean;
    onOpenChange?: (opened: boolean) => void;
    target?: React.JSX.Element;
}>): React.JSX.Element | null {
    // on reload: fresh: pointer: a menu held open by its control
    const [own, setOwn] = useState(false);
    const isOpen = opened ?? own;
    const dropdown = useRef<HTMLDivElement>(null);
    const change = (next: boolean): void => {
        setOwn(next);
        onOpenChange?.(next);
    };
    const changeRef = useRef(change);
    changeRef.current = change;
    // A menu whose first item is disabled opens with focus left on its "+", where the menu's own Escape never
    // hears the key: Escape there closes it too, as it does with focus in the menu.
    useEffect(() => {
        if (!isOpen) {
            return undefined;
        }
        const onKey = (event: KeyboardEvent): void => {
            const inMenu = dropdown.current?.contains(document.activeElement) === true;
            if (event.key === "Escape" && !inMenu) {
                changeRef.current(false);
            }
        };
        document.addEventListener("keydown", onKey);
        return () => {
            document.removeEventListener("keydown", onKey);
        };
    }, [isOpen]);
    if (groups.flat().every((option) => option.disabled === true)) {
        return null;
    }
    return (
        <Menu position="bottom-end" opened={isOpen} onChange={change}>
            <Menu.Target>{target}</Menu.Target>
            <Menu.Dropdown ref={dropdown}>
                {/* One list, no lines between its groups (owner, 2026-12-01). */}
                {groups.flat().map((option) => menuItem(option, onAdd))}
            </Menu.Dropdown>
        </Menu>
    );
}

/**
 * One item of a "+" menu, or a submenu of its choices.
 * @param option - the item.
 * @param onAdd - adds one, by its key.
 * @returns the menu item.
 */
function menuItem(option: AddOption, onAdd: (key: string) => void): React.JSX.Element {
    const item = (each: AddOption): React.JSX.Element => (
        <Menu.Item
            key={each.key}
            leftSection={each.icon}
            rightSection={each.detail}
            aria-label={each.name}
            disabled={each.disabled}
            data-named={each.name === undefined ? undefined : ""}
            title={each.hint}
            onClick={() => {
                onAdd(each.key);
            }}
        >
            {each.label}
        </Menu.Item>
    );
    return option.choices === undefined ? (
        item(option)
    ) : (
        <Menu.Sub key={option.key}>
            <Menu.Sub.Target>
                <Menu.Sub.Item>{option.label}</Menu.Sub.Item>
            </Menu.Sub.Target>
            <Menu.Sub.Dropdown>{option.choices.map((each) => item(each))}</Menu.Sub.Dropdown>
        </Menu.Sub>
    );
}
