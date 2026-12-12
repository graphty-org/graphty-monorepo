import "./frame.css";

import { Popout, PopoutRegion, ResizeHandle, StatusBar } from "@graphty/compact-mantine";
import type { Graphty as GraphtyElement } from "@graphty/graphty-element";
import type { GraphSession } from "@graphty/graphty-element/session";
import React, { useEffect, useRef } from "react";

import { AssistantPlace } from "../assistant-door/AssistantPlace";
import { useLeftPanel } from "../assistant-door/leftPanel";
import { AutosaveChip } from "../autosave/AutosaveChip";
import { CanvasMenu } from "../canvas/CanvasMenu";
import { CanvasOverlays } from "../canvas/CanvasOverlays";
import { DataPage } from "../data-page/DataPage";
import { DataPlace } from "../data-place/DataPlace";
import { GraphPlace } from "../graph-place/GraphPlace";
import { DATA_PLACE_KINDS } from "../inspector/inspected";
import { Inspector } from "../inspector/Inspector";
import { JoinScreen } from "../join/JoinScreen";
import { NotesPlace } from "../notes/NotesPlace";
import { PrivacyChip } from "../privacy/PrivacyChip";
import { NodeMenu } from "../server/NodeMenu";
import { JoinWorkspaceHost } from "../source-steps/JoinWorkspace";
import { DOCK_DEFAULT, DOCK_MAX, DOCK_MIN, PANEL_MAX, PANEL_MIN, type WorkspaceStore } from "../state/store";
import { useWorkspace, useWorkspaceState } from "../state/WorkspaceContext";
import { TableDock } from "../table/TableDock";
import { TimeDock } from "../time/TimeDock";
import { WorkspaceToolbar } from "../toolbar/WorkspaceToolbar";
import { ViewsPlace } from "../views-place/ViewsPlace";
import { ElementHost } from "./ElementHost";
import { focusIsLost, focusOpenedGraph } from "./focus";
import { Header } from "./Header";
import { NoticeSlot } from "./NoticeSlot";
import { PanelBoundary } from "./PanelBoundary";
import { Rail } from "./Rail";
import { SiteChip } from "./SiteChip";
import { WebGpuChip } from "./WebGpuChip";

/** What each rail place draws in the left panel. */
const PLACES = {
    graph: <GraphPlace />,
    assistant: <AssistantPlace />,
    data: <DataPlace />,
    views: <ViewsPlace />,
    notes: <NotesPlace />,
} as const;

/** Props for Frame. */
interface FrameProps {
    /** Called with the element and its session once it has come up, and with nulls when it goes. */
    onElementReady: (element: GraphtyElement | null, session: GraphSession | null) => void;
}

/**
 * Whether the side panels show: Hide panels takes both away together (the rail stays, and going
 * to a place brings them back), and the control that had focus in one hands it to the drawing.
 * @param panels - Whether the panels page is showing.
 * @param element - The element, which takes focus.
 * @returns Whether both side panels show.
 */
function useSidePanels(panels: boolean, element: GraphtyElement | null): boolean {
    const panelsHidden = useWorkspaceState((state) => state.panelsHidden);
    useEffect(() => {
        if (panelsHidden && focusIsLost()) {
            element?.focus();
        }
    }, [panelsHidden, element]);
    return panels && !panelsHidden;
}

/** The project each store holds its drafts for (a note, a message, a source card being made). */
const draftsFor = new WeakMap<WorkspaceStore, number>();

/**
 * The workspace frame (tier1-design.md section 2): the header across the top; under it the rail,
 * the left panel, the canvas with the toolbar floating at its foot, and the inspector; the table
 * dock along the canvas's foot; and the status bar along the bottom, with the autosave state and the
 * privacy chip. The Data page takes the area right of the rail while the element stays mounted
 * underneath.
 * @param props - Component props
 * @param props.onElementReady - Called with the element and its session
 * @returns The frame
 */
export function Frame({ onElementReady }: Readonly<FrameProps>): React.JSX.Element {
    const { store, element } = useWorkspace();
    const projectId = useWorkspaceState((state) => state.project?.id ?? 0);
    const page = useWorkspaceState((state) => state.page);
    const place = useWorkspaceState((state) => state.place);
    const left = useLeftPanel();
    const rightWidth = useWorkspaceState((state) => state.rightWidth);
    const dockOpen = useWorkspaceState((state) => state.dockOpen);
    const dockHeight = useWorkspaceState((state) => state.dockHeight);
    const dockMaximized = useWorkspaceState((state) => state.dockMaximized);
    const autosave = useWorkspaceState((state) => state.autosave);
    // The full-screen selection workspace covers both side panels: they take no focus under it.
    const covered = useWorkspaceState((state) => state.selectionWorkspace?.host ?? null);
    const panels = page === "panels";
    const sides = useSidePanels(panels, element);
    // Leaving the Data page (Load, Cancel, Esc) takes away the control that had focus; focus goes
    // to the graph's heading, or the open place's list while the inspector shows something else
    // (focusOpenedGraph), not the page or the drawing's outline.
    // Closing the table dock hands it to the drawing the table sat under. Not on the first render.
    const surfaces = useRef<string | null>(null);
    useEffect(() => {
        const now = `${String(panels)}:${String(dockOpen)}`;
        const was = surfaces.current;
        surfaces.current = now;
        if (was === null || was === now || !focusIsLost()) {
            return;
        }
        if (panels && was.startsWith("false")) {
            focusOpenedGraph();
        } else {
            element?.focus();
        }
    }, [panels, dockOpen, element]);
    // TEMPORARY workaround of a compact-mantine defect (issue #9145): Chrome slides an input's overflowing
    // text under a sideways wheel, focused or not, and compact-mantine's Select shows its value in an input,
    // so a touchpad swipe over the panels moves a long value sideways. A side-panel field nobody is typing
    // in (a Select keeps focus on its read-only input after a pick) goes back to its start. Delete this when
    // compact-mantine's Select stops its value scrolling.
    useEffect(() => {
        const unslide = (event: Event): void => {
            const field = event.target;
            if (
                field instanceof HTMLInputElement &&
                field.scrollLeft !== 0 &&
                !(field === document.activeElement && !field.readOnly) &&
                field.closest(".ws-panel-body, [data-thing-popover]") !== null
            ) {
                field.scrollLeft = 0;
            }
        };
        document.addEventListener("scroll", unslide, true);
        return () => {
            document.removeEventListener("scroll", unslide, true);
        };
    }, []);
    // A row only the Data place shows (a source, an attribute, a filter step) is not left open in
    // the inspector once another place is showing: nothing on that page is its row.
    useEffect(() => {
        const kind = store.get().inspected?.kind;
        if (place !== "data" && kind !== undefined && DATA_PLACE_KINDS.includes(kind)) {
            store.set({ inspected: null });
        }
    }, [place, store]);
    // A note or a message being written, or a source card, is about this project's graph: another
    // project drops it. Not the project this store already held them for: a reload mounts the frame
    // again on the same work, and what the reader was writing comes back with it (issue #9661).
    useEffect(() => {
        const was = draftsFor.get(store);
        draftsFor.set(store, projectId);
        if (was === undefined || was === projectId) {
            return;
        }
        store.set({
            noteDraft: null,
            assistantDraft: "",
            assistantEnded: null,
            assistantWaiting: 0,
            assistantSpoken: null,
            assistantTalkPress: false,
            assistantRefused: false,
            // Staged ends name this project's sources.
            stagedEnds: null,
            draftOpen: null,
        });
    }, [projectId, store]);

    return (
        <div className="ws-app">
            <Header />
            <div
                className="ws-body"
                style={
                    {
                        "--ws-left": `${String(sides ? left.width : 0)}px`,
                        "--ws-right": `${String(sides ? rightWidth : 0)}px`,
                    } as React.CSSProperties
                }
            >
                <Rail />
                <aside className="ws-left" aria-label="Left panel" hidden={!sides} inert={covered !== null}>
                    <div className="ws-panel-body">
                        <PanelBoundary key={place} name="Place">
                            {PLACES[place]}
                        </PanelBoundary>
                    </div>
                    <ResizeHandle
                        edge="end"
                        label="Resize left panel"
                        value={left.width}
                        // on reload: fresh: derived: the double-click reset width; the width is the store's leftWidth
                        defaultValue={left.defaultWidth}
                        min={PANEL_MIN}
                        max={left.max}
                        onChange={left.setWidth}
                    />
                </aside>
                <main className="ws-main" hidden={!panels}>
                    {/* A region named for the drawing, holding it and its key, so a screen reader can
                        land on it and read it as one place. */}
                    {/* Under the maximized table, the canvas and its tools take no input or focus. */}
                    <section
                        className="ws-canvas"
                        aria-label="Graph drawing"
                        data-testid="canvas"
                        inert={dockOpen && dockMaximized}
                    >
                        <CanvasMenu>
                            <ElementHost key={projectId} onReady={onElementReady} autosave={autosave} />
                        </CanvasMenu>
                        <div className="ws-canvas-overlays">
                            <CanvasOverlays />
                            {/* The workspace's columns and matches table lie over the toolbar while it is
                                open: it is hidden and takes no focus until it closes (spec 3.0). */}
                            <div className="ws-toolbar-dock" inert={covered !== null} hidden={covered !== null}>
                                <WorkspaceToolbar />
                            </div>
                            <NoticeSlot />
                        </div>
                    </section>
                    <TimeDock />
                    {dockOpen ? (
                        // Maximized, the dock covers the canvas area (table.css), so it takes no height
                        // of its own and has nothing to resize. Under an open selection workspace it
                        // keeps its place (the canvas is not resized) but is not drawn and takes no
                        // input or focus: the workspace's matches strip is the one table there.
                        <section
                            className="ws-dock"
                            aria-label="Table"
                            data-maximized={dockMaximized ? "" : undefined}
                            data-covered={covered === null ? undefined : ""}
                            inert={covered !== null}
                            style={dockMaximized ? undefined : { height: dockHeight }}
                        >
                            {dockMaximized ? null : (
                                <ResizeHandle
                                    edge="top"
                                    label="Resize table"
                                    value={dockHeight}
                                    // on reload: fresh: derived: the double-click reset height; the height is the store's dockHeight
                                    defaultValue={DOCK_DEFAULT}
                                    min={DOCK_MIN}
                                    max={DOCK_MAX}
                                    onChange={(value) => {
                                        store.set({ dockHeight: value });
                                    }}
                                />
                            )}
                            <TableDock />
                        </section>
                    ) : null}
                    <JoinScreen />
                    <NodeMenu />
                </main>
                {/* Every pop-out opened in the inspector opens to its left, flush with its edge,
                    level with the row that opened it (Figma's right panel). */}
                <PopoutRegion id="inspector" placement="left" alignment="start">
                    <Popout.Anchor>
                        <aside className="ws-right" aria-label="Inspector" hidden={!sides} inert={covered !== null}>
                            <div className="ws-panel-body">
                                <PanelBoundary name="Inspector">
                                    <Inspector />
                                </PanelBoundary>
                            </div>
                            <ResizeHandle
                                edge="start"
                                label="Resize inspector"
                                value={rightWidth}
                                // on reload: fresh: derived: the double-click reset width; the width is the store's rightWidth
                                defaultValue={PANEL_MIN}
                                min={PANEL_MIN}
                                max={PANEL_MAX}
                                onChange={(value) => {
                                    store.set({ rightWidth: value });
                                }}
                            />
                        </aside>
                    </Popout.Anchor>
                </PopoutRegion>
                {panels ? null : (
                    <div className="ws-page">
                        <DataPage />
                    </div>
                )}
            </div>
            {/* State the reader reads rather than acts on: the autosave state (with the workspace's
                polite status region), whether WebGPU is on, the site when it is canary or
                nightly, and the privacy chip. */}
            <StatusBar
                role="contentinfo"
                aria-label="Status"
                left={
                    <>
                        <AutosaveChip />
                        <WebGpuChip />
                        <SiteChip />
                    </>
                }
                right={<PrivacyChip />}
            />
            {/* The join workspace, drawn over the page: its code comes with the frame's, never the
                start page's, as it opens only on a project. */}
            <JoinWorkspaceHost />
        </div>
    );
}
