/**
 * A dialog with an advanced "..." in its header (design/ui/input-rules.md): the less used settings
 * open in a pop-over beside the dialog, never in place of it. A dialog with one group of them opens
 * it straight from "..."; one with several lists the groups in a menu, and each opens its own
 * pop-over beside the dialog, one at a time.
 */

import { AdvancedButton, Popout, PopoutManager } from "@graphty/compact-mantine";
import { Menu, Modal, type ModalProps, useMantineTheme } from "@mantine/core";
import React, { useRef, useState } from "react";

import { GLYPHS } from "../glyphs";

/** One group of advanced settings: its name and its lines. */
export interface AdvancedGroup {
    /** The group's name: the menu entry and the pop-over's title. */
    readonly label: string;
    /** Whether any setting in it differs from its default (the "..." says so). */
    readonly changed?: boolean;
    /** Its settings. */
    readonly content: React.ReactNode;
}

/** The props of {@link AdvancedModal}. */
export interface AdvancedModalProps extends Pick<ModalProps, "opened" | "onClose" | "size" | "centered"> {
    /** The dialog's title. */
    readonly title: React.ReactNode;
    /** The "..." button's name, said by its tooltip and to a screen reader. */
    readonly advancedLabel: string;
    /** The groups behind "..."; none draws no "...". */
    readonly advanced: readonly AdvancedGroup[];
    /** The dialog's body. */
    readonly children: React.ReactNode;
}

/** The pop-over's width beside the dialog. */
const BESIDE_WIDTH = 280;

/**
 * The "..." of a dialog with several groups: a menu of them, each opening its own pop-over.
 * @param props - Component props
 * @param props.label - the button's name
 * @param props.groups - the groups
 * @param props.onOpen - opens one group's pop-over
 * @returns The button and its menu
 */
function GroupsMenu({
    label,
    groups,
    onOpen,
}: Readonly<{ label: string; groups: readonly AdvancedGroup[]; onOpen: (label: string) => void }>): React.JSX.Element {
    return (
        <Menu position="bottom-end" withinPortal>
            <Menu.Target>
                <AdvancedButton
                    label={label}
                    icon={<GLYPHS.more size={14} aria-hidden />}
                    changed={groups.some((group) => group.changed === true)}
                />
            </Menu.Target>
            <Menu.Dropdown>
                {groups.map((group) => (
                    <Menu.Item
                        key={group.label}
                        onClick={() => {
                            onOpen(group.label);
                        }}
                    >
                        {group.label}
                    </Menu.Item>
                ))}
            </Menu.Dropdown>
        </Menu>
    );
}

/**
 * A Mantine dialog with an advanced "..." in its header and its groups' pop-overs beside it, each a
 * compact-mantine Popout lined up with the dialog's right edge and top.
 * @param props - Component props
 * @param props.opened - whether the dialog shows
 * @param props.onClose - closes it
 * @param props.size - its width
 * @param props.centered - whether it is centered on the page
 * @param props.title - its title
 * @param props.advancedLabel - the "..." button's name
 * @param props.advanced - the groups behind "..."
 * @param props.children - its body
 * @returns The dialog
 */
export function AdvancedModal({
    opened,
    onClose,
    size,
    centered = true,
    title,
    advancedLabel,
    advanced,
    children,
}: Readonly<AdvancedModalProps>): React.JSX.Element {
    // on reload: fresh: pointer: a pop-over opened beside the dialog for a look
    const [open, setOpen] = useState<string | null>(null);
    const dialog = useRef<HTMLDivElement>(null);
    const shown = opened && advanced.some((group) => group.label === open);
    const close = (): void => {
        setOpen(null);
        onClose();
    };
    const more = <GLYPHS.more size={14} aria-hidden />;
    const single = advanced.length === 1 ? advanced[0] : undefined;
    // Modal.Root reads the theme's ModalRoot defaults, not Modal's, so it would fade in and out
    // over a dark backdrop where every other dialog appears at once over a clear one: hand it the
    // theme's Modal defaults. A dialog still fading out also kept the page's command keys.
    const themed = useMantineTheme().components.Modal as { defaultProps?: Partial<ModalProps> } | undefined;
    const modal = themed?.defaultProps;
    return (
        <Modal.Root
            opened={opened}
            onClose={close}
            size={size}
            centered={centered}
            // Esc closes the pop-over beside first; only a second Esc closes the dialog.
            closeOnEscape={!shown}
            transitionProps={modal?.transitionProps}
        >
            <Modal.Overlay {...modal?.overlayProps} />
            <Modal.Content ref={dialog}>
                <PopoutManager>
                    <Modal.Header>
                        <Modal.Title>{title}</Modal.Title>
                        <span style={{ display: "flex", gap: 4, marginInlineStart: "auto" }}>
                            {advanced.length > 1 ? (
                                <GroupsMenu label={advancedLabel} groups={advanced} onOpen={setOpen} />
                            ) : null}
                            {advanced.map((group) => (
                                <Popout
                                    key={group.label}
                                    opened={opened && open === group.label}
                                    onOpenChange={(next) => {
                                        setOpen(next ? group.label : null);
                                    }}
                                >
                                    {group === single ? (
                                        <Popout.Trigger>
                                            <AdvancedButton
                                                label={advancedLabel}
                                                icon={more}
                                                changed={group.changed === true}
                                            />
                                        </Popout.Trigger>
                                    ) : null}
                                    <Popout.Panel
                                        width={BESIDE_WIDTH}
                                        placement="right"
                                        alignment="start"
                                        anchorX={dialog}
                                        anchorY={dialog}
                                        header={{ variant: "title", title: group.label }}
                                        label={group.label}
                                        closeLabel={`Close ${group.label}`}
                                    >
                                        <Popout.Content>{group.content}</Popout.Content>
                                    </Popout.Panel>
                                </Popout>
                            ))}
                            <Modal.CloseButton aria-label="Close" style={{ marginInlineStart: 0 }} />
                        </span>
                    </Modal.Header>
                    <Modal.Body>{children}</Modal.Body>
                </PopoutManager>
            </Modal.Content>
        </Modal.Root>
    );
}
