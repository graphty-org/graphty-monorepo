import { ModalFooter, PageList } from "@graphty/compact-mantine";
import { CANVAS_KEY_DESCRIPTORS } from "@graphty/graphty-element/catalog";
import { Button, Kbd, Modal, Stack, Text, Title } from "@mantine/core";
import React from "react";

import { BrandLogo } from "../../components/BrandLogo";
import { switchedOff } from "../commands/registry";
import { canvasKeyCap, formatKey } from "../keys/keys";
import { useWorkspace, useWorkspaceState } from "../state/WorkspaceContext";
import { readBuildStamp } from "./buildStamp";

/**
 * Help > About: what the app is and which build this is (the build stamp).
 * @returns The dialog, open while the workspace dialog is "about"
 */
function AboutDialog(): React.JSX.Element {
    const { store } = useWorkspace();
    const opened = useWorkspaceState((state) => state.dialog === "about");
    const stamp = readBuildStamp();
    const close = (): void => {
        store.set({ dialog: null });
    };
    return (
        <Modal opened={opened} onClose={close} title="About graphty">
            <Stack gap="xs">
                <BrandLogo variant="lockup" height={40} />
                <Text size="sm">Graph visualization in your browser. Files are read on this computer.</Text>
                <Text size="sm" data-testid="build-stamp">
                    {stamp === null ? "Build: not stamped" : `Build ${stamp.commit}, release ${stamp.release}`}
                </Text>
            </Stack>
            <ModalFooter>
                <Button onClick={close}>Close</Button>
            </ModalFooter>
        </Modal>
    );
}

/** The group the drawing's own keys are listed under: they work while the drawing has focus. */
const CANVAS_GROUP = "Drawing";

/** The dialog id's prefix for a picked group: "shortcuts:<group>". */
const SHORTCUTS_GROUP = "shortcuts:";

/**
 * The keys graphty-element answers on the focused drawing, from its catalog: one row per action
 * and view, such as "Zoom in, 3D: W = +".
 * @returns The rows.
 */
function canvasRows(): { label: string; keys: string[] }[] {
    return CANVAS_KEY_DESCRIPTORS.map((entry) => ({
        label: `${entry.plainName}, ${entry.view.toUpperCase()}`,
        keys: entry.keys.map((key) => canvasKeyCap(key)),
    }));
}

/**
 * Keyboard shortcuts: every built command that has a key, and the drawing's own keys, in a centered two-column dialog like
 * Settings -- "All" plus one entry per command group on the left, that group's rows on the right.
 * @returns The dialog, open while the workspace dialog is "shortcuts" (All) or "shortcuts:<group>"
 */
function ShortcutsDialog(): React.JSX.Element {
    const workspace = useWorkspace();
    const { store, registry, session } = workspace;
    const dialog = useWorkspaceState((state) => state.dialog);
    const opened = dialog === "shortcuts" || (dialog?.startsWith(SHORTCUTS_GROUP) ?? false);
    // The group shown rides in the kept dialog id, as Settings' section does, so a reload reopens on it.
    const picked = dialog?.startsWith(SHORTCUTS_GROUP) === true ? dialog.slice(SHORTCUTS_GROUP.length) : "all";
    const setCurrent = (group: string): void => {
        store.set({ dialog: group === "all" ? "shortcuts" : `${SHORTCUTS_GROUP}${group}` });
    };
    const close = (): void => {
        store.set({ dialog: null });
    };
    const groups = new Map<string, { label: string; keys: string[] }[]>();
    for (const command of registry.live) {
        const keys = [...(command.keys ?? []), ...(command.rowKeys ?? [])];
        const featureOff =
            command.feature !== undefined && session?.features.enabled.includes(command.feature) !== true;
        if (keys.length > 0 && !featureOff && !switchedOff(command, workspace)) {
            const rows = groups.get(command.group) ?? [];
            rows.push({ label: command.label, keys: keys.map((key) => formatKey(key)) });
            groups.set(command.group, rows);
        }
    }
    groups.set(CANVAS_GROUP, canvasRows());
    // A group no longer there (a command switched off) shows All.
    const current = groups.has(picked) ? picked : "all";
    const shown = current === "all" ? [...groups] : [...groups].filter(([group]) => group === current);
    const title = current === "all" ? "All" : current;
    return (
        <Modal opened={opened} onClose={close} title="Keyboard shortcuts" size="lg">
            <div className="ws-dialog-columns">
                <PageList
                    label="Shortcut groups"
                    items={[
                        { id: "all", name: "All" },
                        ...[...groups.keys()].map((group) => ({ id: group, name: group })),
                    ]}
                    current={current}
                    onCurrentChange={setCurrent}
                />
                <section className="ws-dialog-page ws-shortcuts" aria-label={title}>
                    {shown.map(([group, rows]) => (
                        <div key={group}>
                            <Title order={2} size="sm" mb={4}>
                                {group}
                            </Title>
                            {rows.map((row) => (
                                <div className="ws-shortcut-row" key={`${row.label} ${row.keys.join(" ")}`}>
                                    <Text size="sm">{row.label}</Text>
                                    <span>
                                        {row.keys.map((key) => (
                                            <Kbd key={key}>{key}</Kbd>
                                        ))}
                                    </span>
                                </div>
                            ))}
                        </div>
                    ))}
                </section>
            </div>
            <ModalFooter>
                <Button onClick={close}>Done</Button>
            </ModalFooter>
        </Modal>
    );
}

/**
 * The Frame's own dialogs: About and Keyboard shortcuts.
 * @returns The dialogs
 */
export function HelpDialogs(): React.JSX.Element {
    return (
        <>
            <AboutDialog />
            <ShortcutsDialog />
        </>
    );
}
