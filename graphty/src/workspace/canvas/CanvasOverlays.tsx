import "./canvas.css";

import type { BasemapStatusEvent, LayoutWarningEvent } from "@graphty/graphty-element";
import type { GraphSession, LegendBlock, ProgressChange, RunId, RunStatus } from "@graphty/graphty-element/session";
import { Button, Tooltip } from "@mantine/core";
import React, { useEffect, useRef, useState } from "react";

import { APP_GLOBE_SOURCE } from "../../constants/globe";
import { groupsAnnouncement, pathAnnouncement, topAnnouncement } from "../analyze/words";
import { GLYPHS } from "../glyphs";
import { runFailureWords, selectedNameWords } from "../inspector/words";
import { layoutWarningWords } from "../layout/refusalWords";
import { RenderCount } from "../renderCount";
import { runName } from "../runWords";
import { useCommand, useWorkspace, useWorkspaceState } from "../state/WorkspaceContext";
import { LegendCard } from "./LegendCard";
import { legendSections } from "./legendSections";
import { dataBlocks, isEffectBlock, keyBlocks } from "./legendWords";
import { runNotice } from "./runNotice";
import { StateCard } from "./StateCard";

/** How a run that ended is announced, by its status. */
const ENDED: Partial<Record<RunStatus, string>> = { succeeded: "finished", failed: "failed", canceled: "stopped" };

/**
 * The element's events after which the legend or the node count may read differently: a filter
 * step changes what the key counts. `style:batch-changed` closes a repaint once, however many
 * edits it carried (a grouping run adds a layer per group). `project:derived`, not
 * `project:changed`: a data edit's categories and domains are prepared by the pass after the
 * commit, and a legend read at the commit keeps the old ones.
 */
const REDRAW_EVENTS = ["style:batch-changed", "run:changed", "project:derived", "visibility:changed"] as const;

/** What the canvas draws from, read from the session. */
interface CanvasReading {
    readonly blocks: readonly LegendBlock[];
    readonly nodeCount: number;
    readonly edgeCount: number;
    /** Nodes in the whole graph, shown or hidden: a filter that hides them all leaves a graph. */
    readonly totalNodes: number;
    /** The load in flight, from the element's progress event, or null. */
    readonly load: ProgressChange | null;
}

const NOTHING: CanvasReading = { blocks: [], nodeCount: 0, edgeCount: 0, totalNodes: 0, load: null };

/**
 * Reads the legend, the node and edge counts and the load in flight from the session, again after every
 * event that can change them; announces a finished load with its size and a finished run by name;
 * and, when a run finishes, posts the notice its painting calls for.
 * @param session - the element's session, or null.
 * @param paused - the selection workspace draws its own key: the canvas key is not read meanwhile.
 * @returns what the canvas draws from.
 */
function useCanvasReading(session: GraphSession | null, paused: boolean): CanvasReading {
    const { store } = useWorkspace();
    // on reload: fresh: read: what the graph holds, read again from graphty-element
    const [reading, setReading] = useState<CanvasReading>(NOTHING);
    // Whether the graph was read with nodes and a key in it: the pause below skips only the
    // re-reads after such a reading. A workspace a reload brought back open (issue #9655) opens
    // before the work is in, so the canvas reads until it is there rather than calling the graph
    // empty or keyless, then pauses as it would under any open workspace.
    const readOpen = useRef(false);

    useEffect(() => {
        if (session === null) {
            readOpen.current = false;
            setReading(NOTHING);
            store.set({ keyHasEntries: false });
            return undefined;
        }
        let load: ProgressChange | null = null;
        // A run that ends after the session changed must not post a notice for the old session.
        let live = true;
        // What the last read gave, so a read that gives the same draws nothing again: a style
        // update the key does not show (an animation's, once a frame) redrew the card (#9423).
        let last: string | null = null;
        const read = (): void => {
            // While the selection workspace draws its own key the canvas key is not drawn: it is
            // read again when the workspace closes, not on every edit (ws-polish 2).
            if (paused && readOpen.current) {
                return;
            }
            const { nodeCount, edgeCount } = session.data.statistics();
            const totalNodes = session.data.statistics({ scope: "all" }).nodeCount;
            const blocks = keyBlocks(dataBlocks(session));
            readOpen.current ||= nodeCount > 0 && blocks.length > 0;
            // An effect is listed in a key that shows, and never opens it: a style write of an
            // effect is no reason for the key to appear. Nor is a file's own drawing, the layers its
            // styles made, which the load's report names from the moment they are drawn: the reader
            // opens its key with Legend.
            const fileLayers = new Set(session.data.lastImport()?.styles?.layers ?? []);
            const keyHasEntries = blocks.some((block) => !isEffectBlock(block) && !fileLayers.has(block.layerId));
            if (store.get().keyHasEntries !== keyHasEntries) {
                store.set({ keyHasEntries });
            }
            // The card names and groups each block from the session (a layer's or a run's name, a
            // run's folder), so its sections are part of what it draws: a rename changes no block.
            const key = JSON.stringify([
                blocks,
                legendSections(session, blocks),
                nodeCount,
                edgeCount,
                totalNodes,
                load,
            ]);
            if (key === last) {
                return;
            }
            last = key;
            setReading({ blocks, nodeCount, edgeCount, totalNodes, load });
        };
        read();
        const offs = [
            ...REDRAW_EVENTS.map((event) => session.on(event, read, { afterFrame: true, progress: "frame" })),
            session.on("selection:changed", () => {
                const { nodes, edges } = session.selection;
                // While a selection editor is open its own count is what is said, never this one.
                if (nodes.length + edges.length > 0 && store.get().editingSelection === null) {
                    // "Selection cleared" would contradict the new selection beside it.
                    const ended = store.get().notice?.endsWithSelection === true;
                    store.set({ announcement: selectedNameWords(session), ...(ended ? { notice: null } : {}) });
                }
            }),
            session.on("progress:changed", (change) => {
                if (change.task === "load") {
                    load = change.phase === "end" ? null : change;
                    if (change.phase !== "end" && last !== null) {
                        // Mid-load only the progress moves; the key is read again when the load ends,
                        // rather than reading every attribute column once per chunk.
                        const progress = load;
                        setReading((was) => ({ ...was, load: progress }));
                        // What is shown is no longer the last full read, so the read at the end sets it again.
                        last = "";
                        return;
                    }
                    read();
                    // A load from the Data page is announced by the page, once it has named the
                    // graph and the place is showing again.
                    if (change.phase === "end" && store.get().page !== "data-page") {
                        const { nodeCount, edgeCount } = session.data.statistics();
                        const name = store.get().project?.name ?? "Graph";
                        store.set({
                            announcement: `${name}: ${nodeCount.toLocaleString()} nodes, ${edgeCount.toLocaleString()} edges`,
                        });
                    }
                }
            }),
            session.on("run:changed", (change) => {
                if (change.phase !== "end" || change.cause !== "command") {
                    return;
                }
                const ended = ENDED[change.run.status];
                const name = runName(session, change.run);
                // The event carries the run's record; its result is on the live run.
                const run = change.run.status === "succeeded" ? session.runs.get(change.run.id) : undefined;
                // A grouping run says what it made once its layers are in the tree.
                const grouped = run?.result?.summary().groups !== undefined;
                if (ended !== undefined && !grouped) {
                    // A path says its ends; a ranking says who ranks first.
                    const said =
                        run === undefined
                            ? null
                            : (pathAnnouncement(session, run) ?? topAnnouncement(session, run, name));
                    store.set({ announcement: said ?? `${name} ${ended}` });
                }
                // A failed run says so where the reader is, whatever started it; its row marks it too.
                if (change.run.status === "failed") {
                    const code = session.runs.get(change.run.id)?.error?.code;
                    store.set({ notice: { message: runFailureWords(code), error: true } });
                    return;
                }
                // The painting is decided once the element has finished painting for the run.
                void session.styles.settled().then(() => {
                    if (!live) {
                        return;
                    }
                    const groups = run === undefined ? null : groupsAnnouncement(session, run, name);
                    if (groups !== null) {
                        store.set({ announcement: groups });
                    }
                    const notice = runNotice(session, change.run.id, name);
                    if (notice !== null) {
                        store.set({ notice });
                    }
                });
            }),
        ];
        return () => {
            live = false;
            offs.forEach((off) => {
                off();
            });
        };
    }, [session, store, paused]);

    return reading;
}

/**
 * The widest data, in degrees of latitude or longitude, the app draws over a street map rather
 * than the bundled Natural Earth picture, which is a 4096 pixel world: at the scale of a country or
 * a city it is a blur.
 */
const DETAILED_MAP_SPAN = 20;

/** The element's long work the canvas shows a bar for, with the words the card says. */
const LONG_WORK_TITLES: Readonly<Record<"dimension" | "layout", (session: GraphSession) => string>> = {
    dimension: (session) => `Switching to ${session.layout.dimension === "2d" ? "2D" : "3D"}`,
    layout: () => "Arranging the graph",
};

/** Long work under way: what the card says, and how far along it is (null: not known). */
interface LongWork {
    /** The task the report is about: `"dimension"`, `"layout"`, or `"run:<id>"` for one analysis run. */
    readonly key: string;
    readonly title: string;
    readonly fraction: number | null;
    /**
     * Shown from the first frame, not faded in: a change of layout that is not animated ends on its
     * first frame, often within 0.5 s, and the reader is owed a bar for it all the same.
     */
    readonly now: boolean;
}

/**
 * The 2D/3D switch, change of layout or analysis run the element reports while it runs, or null.
 * The element sends a switch's start a frame before the work, which may hold the main thread until
 * it ends, so the card mounts on the start. A switch's card is faded in by CSS after 0.5 s: work done
 * sooner never shows it, and work that may pass 1.5 s shows it for at least the last second. A change
 * of layout's card shows at once. Each task's end clears only its own card; while several run, the
 * last one started shows.
 * @param session - the element's session, or null.
 * @returns the work, or null.
 */
function useLongWork(session: GraphSession | null): LongWork | null {
    // on reload: fresh: in flight: the element's work under way, which a reload does not carry
    const [works, setWorks] = useState<readonly LongWork[]>([]);
    useEffect(() => {
        setWorks([]);
        if (session === null) {
            return undefined;
        }
        return session.on("progress:changed", (change) => {
            const { task, phase, fraction } = change;
            let work: LongWork | null = null;
            if (task === "dimension" || task === "layout") {
                work = { key: task, title: LONG_WORK_TITLES[task](session), fraction: null, now: task === "layout" };
            } else if (task === "run" && change.run !== undefined) {
                const run = session.runs.get(change.run);
                const title = run === undefined ? "" : `Running ${runName(session, run)}`;
                work = { key: `run:${change.run}`, title, fraction, now: false };
            }
            if (work === null) {
                return;
            }
            const { key } = work;
            const shown = phase === "end" || work.title === "" ? null : work;
            setWorks((current) => {
                const at = current.findIndex((each) => each.key === key);
                if (shown === null) {
                    return at === -1 ? current : current.filter((each) => each.key !== key);
                }
                return at === -1 ? [...current, shown] : current.map((each, i) => (i === at ? shown : each));
            });
        });
    }, [session]);
    return works.at(-1) ?? null;
}

/**
 * The street map the app draws small data over: free and keyless; the map only loads the tiles in
 * view and never prefetches (https://operations.osmfoundation.org/policies/tiles/).
 */
const DETAILED_MAP_SOURCE = "openstreetmap";

/**
 * Draws data of a country or a city over a detailed street map, and wider data on a globe over
 * NASA's Blue Marble satellite picture, so the globe reads as the earth. The element's own default
 * is the bundled world picture, which contacts no third party; choosing a tiled source is the
 * app's call. Made once per project, the first time a 2D or 3D map is drawn while the reader has chosen
 * no map, as the layout's `map` option, so the Map form names it and the reader can change it.
 */
function useDetailedMapForSmallData(): void {
    const { element } = useWorkspace();
    useEffect(() => {
        const session = element?.session;
        if (element === null || session === undefined) {
            return undefined;
        }
        let chosen = false;
        const onBasemap = (): void => {
            const frame = element.mapFrame;
            const { layout } = session;
            if (chosen || frame === null || layout.id !== "location-map" || (layout.options.map ?? null) !== null) {
                return;
            }
            const [[west, south], [east, north]] = frame.bounds;
            const small = Math.max(east - west, north - south) <= DETAILED_MAP_SPAN;
            if (!small && frame.mapDimension !== "3d") {
                return;
            }
            chosen = true;
            // Only the map changes: the element swaps it under nodes that stay where they are.
            const source = small ? DETAILED_MAP_SOURCE : APP_GLOBE_SOURCE;
            void layout.set("location-map", { options: { ...layout.options, map: { source } } });
        };
        element.addEventListener("basemap-status", onBasemap);
        return () => {
            element.removeEventListener("basemap-status", onBasemap);
        };
    }, [element]);
}

/** The words a change of the map under a map layout is announced with, by its state. */
const BASEMAP_STATE_WORDS: Readonly<Partial<Record<string, string>>> = {
    ready: "Map shown",
    fallback: "Map unavailable, showing Natural Earth",
};

/**
 * Posts the location map's notice ("6 of 14 nodes unplaced", with Select), read from the
 * element's `layout-warning` event, and announces the map's state as it changes, read from its
 * `basemap-status` event. A warning from a layout that is no longer the active one is ignored, and
 * the same count for the same layout and options is posted once: a 2D/3D switch runs the layout
 * again and would otherwise post it again. A new project brings a new element and starts afresh.
 */
function useLayoutWarningNotice(): void {
    const { element, store } = useWorkspace();
    useEffect(() => {
        const session = element?.session;
        if (element === null || session === undefined) {
            return undefined;
        }
        let posted: string | null = null;
        let message: string | null = null;
        const onWarning = (event: CustomEvent<LayoutWarningEvent>): void => {
            const { layoutType, code, params } = event.detail;
            const words = layoutWarningWords(code, params);
            if (words === null || layoutType !== session.layout.id) {
                return;
            }
            // The picture under the map (`map`, which the app may choose after the first run)
            // places no node, so it does not make a count new.
            const { map: _map, ...placing } = session.layout.options;
            const key = JSON.stringify([layoutType, placing, words]);
            if (key === posted) {
                return;
            }
            posted = key;
            message = words;
            const ids = Array.isArray(params.ids) ? (params.ids as (string | number)[]) : [];
            store.set({
                notice: {
                    message: words,
                    ...(ids.length === 0
                        ? {}
                        : {
                              action: {
                                  label: "Select",
                                  run: () => {
                                      void session.selection.apply({ nodes: ids }, "replace", { cause: "user" });
                                  },
                              },
                          }),
                },
            });
        };
        let announced: string | null = null;
        const onBasemap = (event: CustomEvent<BasemapStatusEvent>): void => {
            const words = BASEMAP_STATE_WORDS[event.detail.state];
            if (words !== undefined && words !== announced) {
                announced = words;
                store.set({ announcement: words });
            }
        };
        element.addEventListener("layout-warning", onWarning);
        element.addEventListener("basemap-status", onBasemap);
        return () => {
            element.removeEventListener("layout-warning", onWarning);
            element.removeEventListener("basemap-status", onBasemap);
            // The notice was about this project's graph: it does not carry into the next.
            if (message !== null && store.get().notice?.message === message) {
                store.set({ notice: null });
            }
        };
    }, [element, store]);
}

/** Props for LoadingCard. */
interface LoadingCardProps {
    /** The project being read. */
    projectName: string;
    /** Nodes read so far. */
    nodeCount: number;
    /** Edges read so far. */
    edgeCount: number;
    /** How far the load has got, from 0 to 1, or null when the element cannot say. */
    fraction: number | null;
}

/**
 * The state card the canvas shows while the element reports a load.
 * @param props - Component props
 * @param props.projectName - The project being read
 * @param props.nodeCount - Nodes read so far
 * @param props.edgeCount - Edges read so far
 * @param props.fraction - How far the load has got
 * @returns The card
 */
export function LoadingCard({
    projectName,
    nodeCount,
    edgeCount,
    fraction,
}: Readonly<LoadingCardProps>): React.JSX.Element {
    return (
        <StateCard
            icon={<GLYPHS.loading size={20} />}
            title={`Reading ${projectName}`}
            sentence={`${nodeCount.toLocaleString()} nodes, ${edgeCount.toLocaleString()} edges...`}
            progress={fraction}
        />
    );
}

/**
 * How long work the element reports runs before its card shows, in ms: work that ends sooner shows
 * nothing, so a quick input never flashes a card. Anything over 1.5 s shows a bar (owner,
 * 2026-12-02).
 */
const WORK_CARD_DELAY_MS = 500;

/** The tasks whose progress has a card of its own elsewhere: the load card, the Data page, the model dialog. */
const OWN_CARD: ReadonlySet<string> = new Set(["load", "prepare", "asset"]);

/** One piece of the element's work in flight, as its progress reports it. */
interface Work {
    /** The run, when the work is one. */
    readonly run?: RunId;
    /** How far it has got, from 0 to 1, or null when the element cannot say. */
    readonly fraction: number | null;
}

/**
 * The work the element reports in flight once it has run past {@link WORK_CARD_DELAY_MS}: a
 * repaint drawn over several frames (`task: "paint"`, such as labels turned on at 10,000 nodes) or
 * a run, from its `run:changed` start to its end, with its `progress:changed` fraction. A load is
 * the loading card's. Null while nothing has run that long.
 * @param session - the element's session, or null.
 * @returns the newest such work, or null.
 */
function useLongWork(session: GraphSession | null): Work | null {
    // on reload: fresh: in flight: the work in flight is reported again by graphty-element
    const [shown, setShown] = useState<Work | null>(null);
    useEffect(() => {
        setShown(null);
        if (session === null) {
            return undefined;
        }
        const going = new Map<string, Work>();
        let timer: ReturnType<typeof setTimeout> | null = null;
        let showing = false;
        const update = (): void => {
            if (going.size === 0) {
                if (timer !== null) {
                    clearTimeout(timer);
                    timer = null;
                }
                showing = false;
                setShown(null);
                return;
            }
            if (showing) {
                setShown([...going.values()].at(-1) ?? null);
            } else {
                timer ??= setTimeout(() => {
                    timer = null;
                    showing = true;
                    setShown([...going.values()].at(-1) ?? null);
                }, WORK_CARD_DELAY_MS);
            }
        };
        const offs = [
            session.on("progress:changed", (change) => {
                if (OWN_CARD.has(change.task)) {
                    return;
                }
                const key = `${change.task}:${change.run ?? ""}`;
                if (change.phase === "end") {
                    going.delete(key);
                } else {
                    going.set(key, {
                        ...(change.run === undefined ? {} : { run: change.run }),
                        fraction: change.fraction,
                    });
                }
                update();
            }),
            session.on("run:changed", ({ run, phase }) => {
                const key = `run:${run.id}`;
                if (phase === "start") {
                    going.set(key, { run: run.id, fraction: null });
                } else if (phase === "end" || phase === "removed") {
                    going.delete(key);
                } else {
                    return;
                }
                update();
            }),
        ];
        return () => {
            if (timer !== null) {
                clearTimeout(timer);
            }
            offs.forEach((off) => {
                off();
            });
        };
    }, [session]);
    return shown;
}

/**
 * The state card the canvas shows while the element reports work that has run past a short
 * delay: a run by its name, or the drawing of a change of look.
 * @param props - Component props
 * @param props.session - the element's session
 * @returns The card in its slot, or null while no such work runs
 */
function LongWorkCard({ session }: Readonly<{ session: GraphSession }>): React.JSX.Element | null {
    const work = useLongWork(session);
    if (work === null) {
        return null;
    }
    const run = work.run === undefined ? undefined : session.runs.get(work.run);
    return (
        <div className="ws-state-card-slot">
            <StateCard
                icon={<GLYPHS.loading size={20} />}
                title={run === undefined ? "Drawing" : `Running ${runName(session, run)}`}
                progress={work.fraction}
            />
        </div>
    );
}

/**
 * What the canvas draws over the element (tier1-design.md section 2.4): the legend card at its
 * top left, and one state card at its center -- loading while the element reports a load, empty
 * while it holds no node, with Add data... and Open a sample, and otherwise a bar while the element
 * reports a run or a repaint that has gone on past a short delay. The canvas has no other buttons.
 *
 * Not drawn yet, because graphty-element cannot report them: the loading card's Cancel (#296);
 * the file name on the loading card and the too-large card (#902: a load event names no source,
 * a watcher cannot tell that a load was refused, or when one starts, so "No nodes to draw" can
 * show while a file is fetched); and the GPU-lost card.
 * @returns The overlays
 */
export function CanvasOverlays(): React.JSX.Element | null {
    const { session } = useWorkspace();
    const projectName = useWorkspaceState((state) => state.project?.name ?? "");
    const legendShown = useWorkspaceState((state) => state.legendShown);
    // The selection workspace draws its preview key at its own preview's corner (spec 3.0).
    const workspaceOpen = useWorkspaceState((state) => state.selectionWorkspace !== null);
    const legendAsked = useWorkspaceState((state) => state.legendAsked);
    const keyHasEntries = useWorkspaceState((state) => state.keyHasEntries);
    // The empty card's doors: the Sources "+" doors a first source most often comes through.
    const doors = [useCommand("data.add-file"), useCommand("data.samples")].filter((door) => door !== null);
    // When filters hide every node the way back is the filters, never loading other data.
    const filterDoors = [useCommand("filters.open")].filter((door) => door !== null);
    const { blocks, nodeCount, edgeCount, totalNodes, load } = useCanvasReading(session, workspaceOpen);
    const longWork = useLongWork(session);
    useLayoutWarningNotice();
    useDetailedMapForSmallData();

    if (session === null) {
        return null;
    }
    // Effects and a file's own drawing alone do not show the key: the reader asks for it (Legend), or another row keys.
    const keyed = keyHasEntries;

    let card: React.ReactNode = null;
    if (load !== null) {
        card = (
            <LoadingCard
                projectName={projectName}
                nodeCount={nodeCount}
                edgeCount={edgeCount}
                fraction={load.fraction}
            />
        );
    } else if (longWork !== null) {
        card = (
            <div className={longWork.now ? "ws-long-work ws-long-work-now" : "ws-long-work"}>
                <StateCard icon={<GLYPHS.loading size={20} />} title={longWork.title} progress={longWork.fraction} />
            </div>
        );
    } else if (nodeCount === 0) {
        const hidden = totalNodes > 0;
        const shownDoors = hidden ? filterDoors : doors;
        card = (
            <StateCard
                icon={<GLYPHS.empty size={20} />}
                title={hidden ? "Every node is hidden" : "No nodes to draw"}
                actions={
                    shownDoors.length === 0
                        ? undefined
                        : shownDoors.map((door) => (
                              <Tooltip
                                  key={door.command.id}
                                  label={door.disabledReason}
                                  disabled={door.disabledReason === null}
                              >
                                  <Button
                                      size="xs"
                                      aria-disabled={door.disabledReason !== null}
                                      data-disabled={door.disabledReason === null ? undefined : true}
                                      onClick={door.disabledReason === null ? door.run : undefined}
                                  >
                                      {door.command.label}
                                  </Button>
                              </Tooltip>
                          ))
                }
            />
        );
    }

    return (
        <RenderCount id="canvas-overlays">
            <>
                {/* Asked for over nothing, the card says nothing is styled yet. */}
                {/* While a selection is picked, the selection workspace draws its own key at its preview. */}
                {legendShown && !workspaceOpen && (keyed || legendAsked) ? (
                    <LegendCard blocks={blocks} session={session} />
                ) : null}
                {card === null ? <LongWorkCard session={session} /> : <div className="ws-state-card-slot">{card}</div>}
            </>
        </RenderCount>
    );
}
