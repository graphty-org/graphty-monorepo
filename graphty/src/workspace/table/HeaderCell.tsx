import { Popout, PopoutManager } from "@graphty/compact-mantine";
import type { DataIssue } from "@graphty/graphty-element/session";
import { TextInput, Tooltip, VisuallyHidden } from "@mantine/core";
import React, { useEffect, useId, useRef } from "react";

import { GLYPHS } from "../glyphs";
import { useKeptEntry } from "../state/useKeptEntry";
import { issueLabel, rolePill, type TableColumnChoice } from "./columns";
import { TYPE_ICONS } from "./typeIcons";

/** What an icon is the size of in a header. */
const ICON = 14;

/**
 * A header's leading icons: the type (a key's key), the role pill when its word is not the
 * column's name (never on a key), the origin (a joined column's link, a computed column's sigma).
 * @param props - Component props
 * @param props.column - the column
 * @returns the icons
 */
export function HeaderIcons({ column }: Readonly<{ column: TableColumnChoice }>): React.JSX.Element {
    const typeName = column.descriptor?.type ?? (column.numeric ? "number" : "category");
    const Type = column.group === "key" ? GLYPHS.key : (TYPE_ICONS[typeName] ?? GLYPHS.mixed);
    const origin = column.group === "result" ? "computed" : column.descriptor?.origin;
    const pill = rolePill(column);
    return (
        <span className="ws-th-icons" data-type={column.descriptor?.type}>
            <Type size={ICON} />
            {pill === undefined ? null : (
                <span className="ws-th-role" data-role={column.role}>
                    {pill}
                </span>
            )}
            {origin === "joined" ? <GLYPHS.joined size={ICON} data-origin="joined" /> : null}
            {origin === "computed" ? <GLYPHS.computed size={ICON} data-origin="computed" /> : null}
        </span>
    );
}

/**
 * The warning on a header: a mark whose tooltip lists each issue as a short label with its count.
 * Its fixes, Ignore and Show rows are in the header's menu and the Issues list; a screen reader
 * hears the warning's name and, as its description, each issue's label.
 * @param props - Component props
 * @param props.header - the column's name
 * @param props.issues - the column's issues
 * @returns the warning
 */
export function HeaderWarning({
    header,
    issues,
}: Readonly<{ header: string; issues: readonly DataIssue[] }>): React.JSX.Element {
    const described = useId();
    const words = issues.map(issueLabel).join(", ");
    return (
        <Tooltip label={words}>
            <span // eslint-disable-line jsx-a11y/prefer-tag-over-role -- a glyph named by aria-label; an <img> cannot hold the icon component
                className="ws-th-warning"
                role="img"
                aria-label={`Issues in ${header}`}
                aria-describedby={described}
            >
                <GLYPHS.warning size={ICON} aria-hidden />
                <VisuallyHidden id={described}>{words}</VisuallyHidden>
            </span>
        </Tooltip>
    );
}

/**
 * The column's new name, typed in a pop-over under its header: Enter renames, Escape or a click
 * outside cancels.
 * @param props - Component props
 * @param props.name - the name now
 * @param props.onDone - takes the new name, or null to cancel
 * @returns the pop-over
 */
export function RenamePopover({
    name,
    onDone,
}: Readonly<{ name: string; onDone: (name: string | null) => void }>): React.JSX.Element {
    // Kept while the pop-over is open, so a reload reopens it on the name being typed.
    const [kept, keep] = useKeptEntry("textDrafts", "dock:rename:words");
    const text = kept?.words ?? name;
    const setText = (words: string): void => {
        keep({ words });
    };
    const input = useRef<HTMLInputElement>(null);
    const anchor = useRef<HTMLSpanElement>(null);
    // Focused once the menu that opened it has closed and handed focus back to its header, so the
    // hand-back does not land after it.
    useEffect(() => {
        const timer = setTimeout(() => {
            input.current?.focus();
            input.current?.select();
        }, 0);
        return () => {
            clearTimeout(timer);
        };
    }, []);
    return (
        <>
            <span className="ws-th-anchor" ref={anchor} />
            {/* Opened from the header menu, so there is no Popout.Trigger: the panel docks to the header. */}
            <PopoutManager>
                <Popout
                    opened
                    onOpenChange={(opened) => {
                        if (!opened) {
                            onDone(null);
                        }
                    }}
                >
                    <Popout.Panel
                        width={220}
                        header={{ variant: "title", title: "Rename column" }}
                        closeLabel="Close Rename column"
                        anchorX={anchor}
                        anchorY={anchor}
                        placement="bottom"
                    >
                        <Popout.Content>
                            <TextInput
                                size="xs"
                                ref={input}
                                aria-label="Column name"
                                value={text}
                                onChange={(event) => {
                                    setText(event.currentTarget.value);
                                }}
                                onKeyDown={(event) => {
                                    if (event.key === "Enter") {
                                        onDone(text);
                                    } else if (event.key === "Escape") {
                                        onDone(null);
                                    }
                                }}
                            />
                        </Popout.Content>
                    </Popout.Panel>
                </Popout>
            </PopoutManager>
        </>
    );
}
