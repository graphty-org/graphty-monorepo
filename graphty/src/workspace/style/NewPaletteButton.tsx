/**
 * The "+" beside a palette list that saves a new palette in the project: it opens the gradient
 * picker on the colors in force and a name, and Save keeps them with graphty-element's
 * `styles.savePalette`, which lists the palette in `session.catalog.palettes()` from then on.
 */

import { type ColorStop, GradientEditor, Popout, TargetTooltip } from "@graphty/compact-mantine";
import type { PaletteDescriptor } from "@graphty/graphty-element/catalog";
import type { GraphSession, SavedPalette } from "@graphty/graphty-element/session";
import { ActionIcon, Button, Stack, TextInput } from "@mantine/core";
import React, { useState } from "react";

import { GLYPHS } from "../glyphs";
import { useWorkspace } from "../state/WorkspaceContext";
import { failureWords } from "./words";

/** What the "+" that saves a palette and its pop-over are called. */
const NEW_PALETTE = "New palette";

/**
 * Colors as the gradient picker's stops, spread evenly.
 * @param colors - the colors
 * @returns the stops
 */
function stopsOf(colors: readonly string[]): ColorStop[] {
    return colors.map((color, at) => ({
        id: String(at),
        offset: at / Math.max(1, colors.length - 1),
        color: color.slice(0, 7),
    }));
}

/**
 * The "+" beside a palette list: opens the gradient picker on the colors in force and a name, and
 * Save keeps them in the project as a palette of the list's kind and paints the binding with it.
 * Where the stops sit is saved too: graphty-element samples a gradient whose stops were moved.
 * @param props - Component props
 * @param props.session - the element's session
 * @param props.kind - the kind of palette the list beside it offers
 * @param props.colors - the colors the picker starts on
 * @param props.onSaved - called with the saved palette, to paint the binding with it
 * @returns The button and its pop-over
 */
export function NewPaletteButton({
    session,
    kind,
    colors,
    onSaved,
}: Readonly<{
    session: GraphSession;
    kind: PaletteDescriptor["kind"];
    colors: readonly string[];
    onSaved: (palette: SavedPalette) => void;
}>): React.JSX.Element {
    const { store } = useWorkspace();
    // on reload: fresh: pointer: a pop-over opened to make a palette; nothing is saved until Save
    const [opened, setOpened] = useState(false);
    // on reload: fresh: pointer: the colors of the palette being made, set again each time it opens
    const [stops, setStops] = useState<ColorStop[]>(() => stopsOf(colors));
    // on reload: fresh: pointer: the name of the palette being made, set again each time it opens
    const [name, setName] = useState("");
    const open = (next: boolean): void => {
        if (next) {
            setStops(stopsOf(colors));
            setName(`Palette ${String(session.styles.savedPalettes().length + 1)}`);
        }
        setOpened(next);
    };
    const save = (): void => {
        session.styles
            .savePalette({
                name,
                kind,
                colors: stops.map((stop) => stop.color),
                positions: stops.map((stop) => stop.offset),
            })
            .then(
                (palette) => {
                    setOpened(false);
                    onSaved(palette);
                },
                (error: unknown) => {
                    store.set({ notice: { message: failureWords("The palette", "saved", error), error: true } });
                },
            );
    };
    return (
        <Popout opened={opened} onOpenChange={open}>
            <Popout.Trigger>
                <TargetTooltip label={NEW_PALETTE}>
                    <ActionIcon variant="subtle" size="sm" aria-label={NEW_PALETTE} aria-expanded={opened}>
                        <GLYPHS.add size={14} />
                    </ActionIcon>
                </TargetTooltip>
            </Popout.Trigger>
            <Popout.Panel
                width={240}
                placement="right"
                alignment="start"
                header={{ variant: "title", title: NEW_PALETTE }}
                closeLabel={`Close ${NEW_PALETTE.toLowerCase()}`}
            >
                <Popout.Content>
                    <Stack gap={8}>
                        <GradientEditor
                            stops={stops}
                            showDirection={false}
                            maxStops={Number.POSITIVE_INFINITY}
                            onChange={(changed) => {
                                setStops(changed);
                            }}
                        />
                        <TextInput
                            size="xs"
                            label="Name"
                            value={name}
                            onChange={(event) => {
                                setName(event.currentTarget.value);
                            }}
                        />
                        <Button size="compact-xs" disabled={name.trim() === ""} onClick={save}>
                            Save palette
                        </Button>
                    </Stack>
                </Popout.Content>
            </Popout.Panel>
        </Popout>
    );
}
