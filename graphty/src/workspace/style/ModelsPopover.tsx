import { Popout, TileButton } from "@graphty/compact-mantine";
import { ActionIcon, Stack, Text, Tooltip } from "@mantine/core";
import React, { useState } from "react";

import { modelName, useModelPicture } from "../canvas/models";
import { GLYPHS } from "../glyphs";
import { useWorkspace } from "../state/WorkspaceContext";
import { closedBy } from "./closedBy";
import { roveTiles, tileStop } from "./tileRoving";
import { IconAction } from "./v2/IconAction";
import { CUSTOM_MODEL } from "./words";

/** The pop-over's width: the Shape list's, which it replaces. */
const WIDTH = 240;

/** The tile grids' columns (`.ws-gallery-grid`). */
const COLUMNS = 2;

/** A tile picture's width in CSS pixels: TileButton's md picture. */
const TILE_PX = 96;

/** Props for ModelsPopover. */
interface ModelsPopoverProps {
    /** Whether it is open. */
    readonly opened: boolean;
    /** The row it opens beside. */
    readonly anchor: React.RefObject<HTMLElement | null>;
    /** Opens beside the pop-out it is drawn in (Style panel v2's Shape list), which stays open, not at the row. */
    readonly beside?: boolean;
    /** What the layer's `node.model` names now, so its sample or project model reads as chosen. */
    readonly current?: string;
    /** Called with what the layer's `node.model` should name: an asset id or a sample's id. */
    readonly onPick: (ref: string) => void;
    /**
     * Add custom model...: the Load custom model dialog opens in the pop-over's place. Left out (a group's model in a
     * by-data list), there is no such button: the Shape's gallery is the one way to add a model to the project.
     */
    readonly onCustom?: () => void;
    /** Back to the Shape list, where there is one to go back to (none in Style panel v2: no back buttons). */
    readonly onBack?: () => void;
    /** Closed, by Escape or its close button. */
    readonly onClose: () => void;
}

/** What a tile carries for the grid's keyboard walk. */
type TileProps = ReturnType<typeof tileProps>;

/**
 * A tile's roving and pressed state.
 * @param id - the tile's id.
 * @param stop - the grid's one Tab stop.
 * @param chosen - what the layer names.
 * @param autofocus - the tile focus goes to on open.
 * @param setFocused - notes the focused tile.
 * @returns the props.
 */
function tileProps(
    id: string,
    stop: string | undefined,
    chosen: string | undefined,
    autofocus: string | undefined,
    setFocused: (id: string) => void,
): {
    "data-tile": string;
    "aria-pressed": boolean;
    "data-autofocus": true | undefined;
    tabIndex: number;
    onFocus: () => void;
} {
    return {
        "data-tile": "",
        "aria-pressed": id === chosen,
        "data-autofocus": id === autofocus ? true : undefined,
        tabIndex: id === stop ? 0 : -1,
        onFocus: () => {
            setFocused(id);
        },
    };
}

/**
 * A model of the project as a tile: its picture drawn by graphty-element, else the cube, and its name,
 * with a pencil that opens it in the Load custom model dialog and an x that removes it from the
 * project. The x is off while a layer draws the model: the minus on that layer's Shape line takes it
 * off first, so no layer is left naming a model the project no longer holds.
 * @param props - Component props
 * @param props.id - the asset id
 * @param props.name - its name
 * @param props.used - whether a layer draws it
 * @param props.tile - its roving props
 * @param props.onPick - picks it
 * @param props.onEdit - opens it in the Load custom model dialog
 * @param props.onRemove - removes it from the project
 * @returns The tile
 */
function ProjectTile({
    id,
    name,
    used,
    tile,
    onPick,
    onEdit,
    onRemove,
}: Readonly<{
    id: string;
    name: string;
    used: boolean;
    tile: TileProps;
    onPick: () => void;
    onEdit: () => void;
    onRemove: () => void;
}>): React.JSX.Element {
    const picture = useModelPicture(id, TILE_PX);
    const removeLabel = used ? CUSTOM_MODEL.inUse(name) : CUSTOM_MODEL.removeFromProject(name);
    return (
        <div className="ws-gallery-slot">
            <TileButton
                className="ws-gallery-tile"
                name={name}
                src={picture}
                glyph={<GLYPHS.model size={24} aria-hidden />}
                {...tile}
                picked={tile["aria-pressed"]}
                onClick={onPick}
            />
            <div className="ws-gallery-actions">
                <Tooltip label={CUSTOM_MODEL.edit(name)}>
                    <ActionIcon
                        size="xs"
                        variant="default"
                        aria-label={CUSTOM_MODEL.edit(name)}
                        aria-haspopup="dialog"
                        tabIndex={tile.tabIndex}
                        onClick={onEdit}
                    >
                        <GLYPHS.rename size={10} aria-hidden />
                    </ActionIcon>
                </Tooltip>
                <Tooltip label={removeLabel}>
                    <ActionIcon
                        size="xs"
                        variant="default"
                        aria-label={CUSTOM_MODEL.removeFromProject(name)}
                        aria-disabled={used || undefined}
                        data-disabled={used || undefined}
                        tabIndex={tile.tabIndex}
                        onClick={() => {
                            if (!used) {
                                onRemove();
                            }
                        }}
                    >
                        <GLYPHS.close size={10} aria-hidden />
                    </ActionIcon>
                </Tooltip>
            </div>
        </div>
    );
}

/**
 * A pop-over's section label: a heading under the pop-over's own title.
 * @param props - Component props
 * @param props.children - its words
 * @returns The heading
 */
function SectionHeading({ children }: Readonly<{ children: string }>): React.JSX.Element {
    return (
        <Text component="h3" size="xs" fw={600} m={0}>
            {children}
        </Text>
    );
}

/**
 * The Models pop-over (node-models design 13.2, 14.1), opened by the Shape list's Model... entry in
 * the list's place: graphty-element's samples and the models this project holds, each a picture
 * tile, then Add custom model..., which opens the Load custom model dialog. Each grid is one Tab stop,
 * walked with the arrows.
 * @param props - Component props
 * @param props.opened - whether it is open
 * @param props.anchor - the row it opens beside
 * @param props.beside - opens beside the pop-out it is drawn in
 * @param props.current - what `node.model` names now
 * @param props.onPick - called with what `node.model` should name
 * @param props.onCustom - opens the Load custom model dialog
 * @param props.onBack - back to the Shape list
 * @param props.onClose - closed
 * @returns The pop-over
 */
export function ModelsPopover({
    opened,
    anchor,
    beside = false,
    current,
    onPick,
    onCustom,
    onBack,
    onClose,
}: Readonly<ModelsPopoverProps>): React.JSX.Element | null {
    const { session, store } = useWorkspace();
    // on reload: fresh: pointer: the tile Tab reaches, moved by focus
    const [focused, setFocused] = useState<string | undefined>(undefined);
    // Drawn again once the reader's x removes a model, so its tile goes.
    // on reload: fresh: derived: a redraw count, read from nothing
    const [, setRemoved] = useState(0);
    if (session === null) {
        return null;
    }
    const samples = session.catalog.models();
    // Newest first.
    const own = session.assets
        .list()
        .filter((r) => r.kind === "model" && r.state === "accepted")
        .reverse();
    const chosen = current === undefined ? undefined : (session.assets.find(current)?.id ?? current);
    const sampleStop = tileStop(
        samples.map((s) => s.id),
        focused,
        chosen,
    );
    const ownStop = tileStop(
        own.map((r) => r.id),
        focused,
        chosen,
    );
    // Opening, focus goes to the chosen tile, else the first sample.
    const autofocus = own.some((r) => r.id === chosen) ? chosen : (sampleStop ?? samples[0]?.id);
    const tile = (id: string, stop: string | undefined): TileProps =>
        tileProps(id, stop, chosen, autofocus, setFocused);

    return (
        <Popout opened={opened} onOpenChange={closedBy(onClose)}>
            <Popout.Panel
                width={WIDTH}
                {...(beside ? { placement: "beside" } : { anchorY: anchor })}
                header={{ variant: "title", title: "Models" }}
                closeLabel="Close Models"
                // The back action sits at the header's end: compact-mantine has no leading header
                // action yet (issue #6233).
                actions={
                    onBack === undefined
                        ? []
                        : [
                              {
                                  id: "back",
                                  icon: <GLYPHS.back size={14} aria-hidden />,
                                  label: "Back to shapes",
                                  onClick: onBack,
                              },
                          ]
                }
            >
                <Popout.Content>
                    <Stack
                        gap={8}
                        data-testid="models-popover"
                        onKeyDown={(event) => {
                            if (onBack !== undefined && event.altKey && event.key === "ArrowLeft") {
                                event.preventDefault();
                                onBack();
                            }
                        }}
                    >
                        <SectionHeading>Samples</SectionHeading>
                        <div // eslint-disable-line jsx-a11y/prefer-tag-over-role -- an ARIA group naming a grid of tile buttons; a fieldset would draw its own border and legend
                            className="ws-gallery-grid"
                            role="group"
                            aria-label="Samples"
                            onKeyDown={(event) => {
                                roveTiles(event, COLUMNS);
                            }}
                        >
                            {samples.map((sample) => (
                                <TileButton
                                    key={sample.id}
                                    className="ws-gallery-tile"
                                    name={sample.plainName}
                                    src={sample.thumbnail}
                                    {...tile(sample.id, sampleStop)}
                                    picked={sample.id === chosen}
                                    onClick={() => {
                                        onPick(sample.id);
                                    }}
                                />
                            ))}
                        </div>
                        {own.length === 0 ? null : (
                            <>
                                <SectionHeading>In this project</SectionHeading>
                                <div // eslint-disable-line jsx-a11y/prefer-tag-over-role -- an ARIA group naming a grid of tile buttons; a fieldset would draw its own border and legend
                                    className="ws-gallery-grid"
                                    role="group"
                                    aria-label="In this project"
                                    onKeyDown={(event) => {
                                        roveTiles(event, COLUMNS);
                                    }}
                                >
                                    {own.map((record) => (
                                        <ProjectTile
                                            key={record.id}
                                            id={record.id}
                                            name={modelName(session, record.id)}
                                            used={session.assets.usedBy(record.id).length > 0}
                                            tile={tile(record.id, ownStop)}
                                            onEdit={() => {
                                                // The workspace's Load custom model dialog opens on the
                                                // model, as a reload would reopen it, whatever field
                                                // this pop-over was opened from.
                                                onClose();
                                                store.set({
                                                    customModelDraft: {
                                                        address: "",
                                                        draft: {},
                                                        models: {},
                                                        added: [],
                                                        editing: record.id,
                                                    },
                                                    dialog: "custom-model",
                                                });
                                            }}
                                            onRemove={() => {
                                                const name = modelName(session, record.id);
                                                session.assets.remove(record.id);
                                                setFocused(undefined);
                                                setRemoved((n) => n + 1);
                                                store.set({ announcement: CUSTOM_MODEL.removedFromProject(name) });
                                            }}
                                            onPick={() => {
                                                // A model held by address is named by it, as the
                                                // Load custom model dialog names it, so a save can
                                                // offer to keep it by URL.
                                                onPick(record.url ?? record.id);
                                            }}
                                        />
                                    ))}
                                </div>
                            </>
                        )}
                        {onCustom === undefined ? null : (
                            // Layout rule 10: an icon, named by its tooltip.
                            <IconAction
                                label={CUSTOM_MODEL.button}
                                glyph="upload"
                                aria-haspopup="dialog"
                                onClick={onCustom}
                            />
                        )}
                    </Stack>
                </Popout.Content>
            </Popout.Panel>
        </Popout>
    );
}
