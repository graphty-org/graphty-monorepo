import { ColorInputAddProvider } from "@graphty/compact-mantine";
import type { Graphty as GraphtyElement } from "@graphty/graphty-element";
import { GraphtyLogger } from "@graphty/graphty-element/logging";
import type { GraphSession } from "@graphty/graphty-element/session";
import { Menu, VisuallyHidden } from "@mantine/core";
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { bootSignal } from "../bootSignal";
import { APP_CALLER_KEY } from "../lib/analytics";
import { findKept, reopenOwn } from "./autosave/autosave";
import { createRegistry, type WorkspaceRegistration } from "./commands/registry";
import { ScoreDialog } from "./data-place/ScoreDialog";
import { ExportDialog } from "./export/ExportDialog";
import { focusIsLost, focusOpenedGraph, focusOpenedGraphLater, installFocusGuard } from "./frame/focus";
import { HelpDialogs } from "./frame/HelpDialogs";
import { NoticeSlot } from "./frame/NoticeSlot";
import { loadedFrame, loadFrame } from "./frameLoader";
import { useCommandKeys } from "./keys/useCommandKeys";
import { ReportDialog } from "./privacy/ReportDialog";
import { SurveyCard } from "./privacy/SurveyCard";
import { useAnalyticsSends } from "./privacy/usageData";
import { UsageDataCard } from "./privacy/UsageDataCard";
import { useUsageEvents } from "./privacy/useUsageEvents";
import { openingFile } from "./project/actions";
import { ProjectDialogs } from "./project/ProjectDialogs";
import { notReadWords } from "./project/words";
import { REGISTRATIONS } from "./registrations";
import { cardPalette } from "./selection/cardPalette";
import { addDefaultStyle } from "./settings/defaultStyle";
import { readAuthor, readPreference, TIMELINE_STYLE } from "./settings/preferences";
import { SettingsDialog } from "./settings/SettingsDialog";
import { DraftOpenDialog } from "./source-steps/DraftOpenDialog";
import { openAgain, useDropToOpen } from "./start/open";
import { SamplesDialog } from "./start/SamplesDialog";
import { StartScreen } from "./start/StartScreen";
import {
    createWorkspaceStore,
    keepLayout,
    keepPlace,
    keptBlank,
    keptEntry,
    keptOpener,
    keptPlace,
    newProjectId,
    stashPlace,
    useStoreValue,
    type WorkspaceState,
    type WorkspaceStore,
} from "./state/store";
import { makeWorkspaceValue, WorkspaceContext } from "./state/WorkspaceContext";
import { CustomModelHost } from "./style/CustomModelHost";
import { wholeGraphRow } from "./style/row";
import { ShaderEditorHost } from "./style/ShaderEditorHost";

/** The workspace's facts about opening and reopening projects: ids and booleans, never data. */
const logger = GraphtyLogger.getLogger(["graphty", "workspace"]);

/** The look a new project gives a pinned node: a thin gray ring. */
const PINNED_LOOK = { color: "#868e96", scale: 1.3, opacity: 1 } as const;

/**
 * The look a new project gives a selected node: a solid yellow ring (owner, 2026-10-13: "the
 * highlight for the selected node is gray instead of yellow"). Only the node halo's color is the
 * app's; the edge band and the sizes stay graphty-element's defaults.
 */
const SELECTED_HALO_COLOR = "#FFD700";

/** The look a new project gives the hovered node: a faint blue ring. */
const HOVERED_LOOK = { color: "#0077BB", scale: 1.3, opacity: 0.5 } as const;

/** Props for Workspace. */
interface WorkspaceProps {
    /** Chrome state to start from: a story's or a test's. */
    initialState?: Partial<WorkspaceState>;
    /** A store made outside, so a story or test can change the chrome state; one is made by default. */
    store?: WorkspaceStore;
    /** The registrations; every package's by default. */
    registrations?: readonly WorkspaceRegistration[];
}

/** The start screen's first way in (Resume, else Open a file), read when focus goes to it. */
const firstDoor = {
    get current(): HTMLElement | null {
        return document.querySelector<HTMLElement>(".ws-land-go, .ws-land-tint");
    },
};

/**
 * Where a load lands after autosave has been asked, for the loading screen's log. Names no project.
 * @param own - this tab's kept work, if any.
 * @param recovered - other kept work to offer, if any.
 * @returns the landing, in words.
 */
function keptLanding(own: unknown, recovered: unknown): string {
    if (own !== null) {
        return "this tab's project, reopening";
    }
    return recovered === null ? "start screen, nothing kept" : "start screen, other kept work offered";
}

/**
 * The reader's workspace: the new graphty app shell (design/ui/tier1-real-app/tier1-design.md).
 * The start screen while no project is open, else the frame around one graphty-element; the
 * dialogs on top; every command's keys live.
 * @param props - Component props
 * @param props.initialState - Chrome state to start from
 * @param props.store - A store made outside
 * @param props.registrations - The registrations
 * @returns The workspace
 */
export function Workspace({
    initialState,
    store: given,
    registrations = REGISTRATIONS,
}: Readonly<WorkspaceProps>): React.JSX.Element {
    // on reload: fresh: derived: the store is made again, and its fields come back as ON_RELOAD in state/store.ts says
    const [store] = useState(() => given ?? createWorkspaceStore(initialState));
    const registry = useMemo(() => createRegistry(registrations), [registrations]);
    // on reload: fresh: read: the element and its session, handed up again by the frame once it is ready
    const [element, setElement] = useState<{ element: GraphtyElement | null; session: GraphSession | null }>({
        element: null,
        session: null,
    });
    const onElementReady = useCallback((next: GraphtyElement | null, session: GraphSession | null) => {
        setElement({ element: next, session });
    }, []);
    const value = useMemo(
        () => makeWorkspaceValue(store, registry, element.session, element.element),
        [store, registry, element],
    );
    // Every color picker's "+" (Figma's color picker header): what a color leads on to, reached
    // from the picker rather than a menu of the graph. Saved styles and gradients: issues to follow.
    const colorAdd = useMemo(
        () => ({
            label: "Add",
            children: (
                <Menu.Item
                    onClick={() => {
                        store.set({ dialog: "shader-editor" });
                    }}
                >
                    New shader...
                </Menu.Item>
            ),
        }),
        [store],
    );
    useCommandKeys(value);
    // Anonymous usage counts from the project's element and the panels (lib/analytics.ts).
    useUsageEvents(element.session, store);
    // The survey corner only where the page sends PostHog: the surveys come from it.
    const usageAnalytics = useAnalyticsSends();
    // The project the workspace started with (a story's, a test's) is left as its maker set it.
    // on reload: fresh: derived: the project the store starts with, read from it again
    const [startProjectId] = useState(() => store.get().project?.id);
    // Set while a just-opened project's sample is read, so focus waits for it.
    const loading = useRef(false);
    // A project opened from the start screen loads its sample or file once its element is up. If
    // the load fails, the project was never really opened: back to the start screen, with the
    // reason staying until it is dismissed.
    useDropToOpen(value);
    useEffect(() => {
        const { opening, project } = store.get();
        const { session, element: host } = element;
        if (session === null || host === null) {
            return;
        }
        // The app's choice for every project it opens (graphty-element's defaults stay neutral):
        // the style tree starts with Everything, Selected, Pinned and Hovered, Everything holds the
        // base look as values a reader edits, a pinned node wears a thin gray ring (under Selected,
        // which wins), a finished run's layer lands on top, where the reader sees it, and the
        // Timeline Hidden row, added when the timeline first turns on, starts with the reader's
        // Default timeline style. Set
        // before anything loads, so the rows are there from the first frame.
        // The app's run limits for selection steps (design/ui/selection-groups/spec.md, section 6):
        // a run that follows hover or edits starts under 50 ms; one above a second waits for Run.
        // The selection workspace's cards go past the element's six branch colors (cardPalette).
        session.scope.setOptions({
            liveMs: 50,
            askAboveMs: 1000,
            branchPalette: cardPalette(session.catalog.palettes()),
        });
        // The app's starting cameras for every project (design/ui/camera-views-tours-and-capture.md,
        // section 3.3): ordinary saved cameras the element writes once into a project that never had
        // them, with no undo step, and never again once the reader changed them. Handed to every new
        // element before its first load, whatever opens it.
        const starting = session.views.setStartingCameras([
            { name: "Top", follows: "topView", key: "7" },
            { name: "Bottom", follows: "bottomView" },
            { name: "Front", follows: "frontView", key: "1" },
            { name: "Side", follows: "sideView", key: "3" },
            { name: "Isometric", follows: "isometric" },
        ]);
        // The reader's name from Settings, which graphty-element stamps on each note and never
        // saves in a project file, so each opened project is told it again.
        const author = readAuthor();
        const patch = {
            ...(session.config.startingRows && session.config.hideUnpainted && session.config.runPlacement === "top"
                ? {}
                : {
                      startingRows: true,
                      hideUnpainted: true,
                      runPlacement: "top" as const,
                      selectionStyle: { ...session.config.selectionStyle, color: SELECTED_HALO_COLOR },
                      pinnedStyle: PINNED_LOOK,
                      hoveredStyle: HOVERED_LOOK,
                      timelineHiddenLook: readPreference(TIMELINE_STYLE),
                  }),
            ...(author === "" || session.config.author === author ? {} : { author }),
        };
        // The starting choices are one step marked as the app's own, so they are not counted as the reader's.
        const writeDefaults = (): Promise<unknown> =>
            session.transaction("Starting settings", (tx) => tx.config.set(patch), {
                callerKey: APP_CALLER_KEY,
            });
        // The reader's default style (Settings > General) goes into every new project before its data,
        // except kept work coming back and a file still to be read, which adds it once it is data (openFirst).
        const styled = project?.id !== startProjectId && opening?.restores !== true && !openingFile(store);
        const defaults = starting
            .then(() =>
                project?.id === startProjectId || Object.keys(patch).length === 0 ? undefined : writeDefaults(),
            )
            .then(() => (styled ? addDefaultStyle(session) : undefined));
        if (opening === null) {
            // Nothing waits on the app's starting choices here; a refusal is logged, not shown.
            void defaults.catch((error: unknown) => {
                logger.error(
                    "the app's starting project settings were refused",
                    error instanceof Error ? error : undefined,
                );
            });
            return;
        }
        store.set({ opening: null });
        loading.current = true;
        // Focus goes to the graph's heading (or where the opening says) once it is read, so its
        // size is heard, unless the reader went somewhere else meanwhile.
        const focusLater = focusOpenedGraphLater(opening.focus);
        defaults
            .then(() => opening.load(session, host))
            // Each load sets the project's history itself (open.ts: a sample's is one undo step, a
            // file's passes the element's `history: "start"`; a project file or kept work starts it on opening).
            .then(() => {
                bootSignal({ line: "project opened" });
                // A project opens with the row that paints every element selected (owner,
                // 2026-10-21), so its first Style tab holds the node color and size. A reopened
                // tab keeps the place it left. Drawn at once, so focus below finds the row.
                const whole = wholeGraphRow(session);
                if (opening.focus === undefined && store.get().inspected === null && whole !== undefined) {
                    flushSync(() => {
                        store.set({ inspected: { kind: "layer-row", id: whole } });
                    });
                }
                focusLater(store.get().page === "panels");
                opening.settle();
            })
            .catch((error: unknown) => {
                focusLater(false);
                opening.settle({ error });
                const notice = { message: notReadWords(opening.name, error, "opened"), error: true };
                store.set((state) =>
                    state.project?.id === project?.id
                        ? { project: null, page: "panels", inspected: null, dialog: null, renaming: false, notice }
                        : { notice },
                );
            })
            .finally(() => {
                bootSignal({ done: true });
            });
    }, [element, store, startProjectId]);
    // This tab's own work (a reload, or a tab the browser discarded and loaded again) reopens
    // straight into the workspace; other work graphty-element kept is offered on the start screen.
    // Asked once per load; the start screen waits for the answer, so it never flashes before a reopen.
    // A tab that had a project open is never offered another project's work in its place; an
    // empty project, which writes nothing, comes back empty.
    // on reload: fresh: in flight: the look for kept work, asked again on every load
    const [checking, setChecking] = useState(() => store.get().autosave && store.get().project === null);
    // In the commit itself, so the loading screen hears it before it would go at the first commit.
    useLayoutEffect(() => {
        if (checking) {
            bootSignal({ hold: true });
        }
    }, [checking]);
    useEffect(() => {
        if (!checking) {
            return undefined;
        }
        let live = true;
        findKept()
            .then(({ own, recovered, ids }) => {
                if (!live) {
                    return;
                }
                if (store.get().project !== null) {
                    bootSignal({ done: true });
                    return;
                }
                // Opened again only when its work was never written: work another tab (a duplicate
                // of this one) is writing is not opened twice.
                const written = keptEntry();
                const opened = written !== null && ids.includes(written) ? null : keptOpener();
                const hadProject = Object.keys(keptPlace()).length > 0;
                bootSignal({
                    line: `kept work checked: landing on ${keptLanding(own ?? opened ?? (keptBlank() ? true : null), hadProject ? null : recovered)}`,
                });
                if (own !== null) {
                    logger.info("decision", { decision: "reopen", entry: own.id, reason: "own-entry" });
                    reopenOwn(store, own);
                } else if (opened !== null) {
                    // Reloaded before the project's first write landed: open it again as it was opened.
                    logger.info("decision", { decision: "open-again", entry: null, reason: "kept-opener-no-entry" });
                    openAgain(store, opened);
                } else if (keptBlank()) {
                    logger.info("decision", { decision: "blank", entry: null, reason: "kept-empty-project" });
                    store.set((state) => ({
                        project: { name: "Untitled", id: newProjectId(state), blank: true },
                        ...keptPlace(),
                    }));
                } else if (hadProject) {
                    // This tab had a project and its entry cannot be found: not someone else's work.
                    logger.info("decision", { decision: "landing", entry: null, reason: "kept-project-no-entry" });
                } else {
                    logger.info("decision", {
                        decision: recovered === null ? "landing" : "offer",
                        entry: recovered?.id ?? null,
                        reason: recovered === null ? "nothing-kept" : "other-work",
                    });
                    store.set({ recovered });
                }
            })
            .catch((error: unknown) => {
                // Nothing is known about the kept work (graphty-element could not list it while
                // another tab held the database): the start screen, never opening work again that
                // another tab may be writing.
                logger.info("decision", { decision: "landing", entry: null, reason: "kept-work-not-listed" });
                bootSignal({ line: `kept work check failed: ${String(error)}`, error: true });
            })
            .finally(() => {
                if (live) {
                    setChecking(false);
                }
            });
        return () => {
            live = false;
        };
    }, [store, checking]);
    // The reader's place is kept for a reload of this tab while autosave keeps the work, and the
    // panel sizes, table dock and legend switch for the next visit.
    useEffect(() => {
        if (!store.get().autosave) {
            return undefined;
        }
        const stops = [keepPlace(store), keepLayout(store)];
        return () => {
            stops.forEach((stop) => {
                stop();
            });
        };
    }, [store]);
    // The entry the project's work is written to, so a reload can tell work never written.
    useEffect(() => {
        const host = element.element;
        if (host === null) {
            return undefined;
        }
        const note = (): void => {
            const { entry } = host.autosaver.status;
            const { project } = store.get();
            if (entry !== null && project !== null && project.entry !== entry) {
                store.set({ project: { ...project, entry } });
            }
        };
        host.addEventListener("graphty-autosave-status", note);
        return () => {
            host.removeEventListener("graphty-autosave-status", note);
        };
    }, [store, element.element]);
    // The reader's place goes with the work, for a Restore in another tab.
    useEffect(
        () => (element.element !== null && store.get().autosave ? stashPlace(store, element.element) : undefined),
        [store, element.element],
    );
    // A project that opened empty is no longer empty once data is loaded into it: a reload that
    // cannot find its work must not bring it back empty.
    useEffect(
        () =>
            element.session?.on("project:changed", ({ slices }) => {
                const { project } = store.get();
                if (project?.blank === true && slices.includes("graph")) {
                    const { blank: _blank, ...rest } = project;
                    store.set({ project: rest });
                }
            }),
        [store, element.session],
    );
    const projectId = useStoreValue(store, (state) => state.project?.id ?? null);
    useEffect(() => {
        if (projectId !== null) {
            logger.info("project opened", { how: store.get().project?.blank === true ? "blank" : "data" });
        }
    }, [store, projectId]);
    const projectOpen = projectId !== null;
    useEffect(() => {
        if (!checking && !projectOpen) {
            bootSignal({ done: true });
        }
    }, [checking, projectOpen]);
    // The frame's code, loaded on demand (frameLoader.ts); a project that opens before it has
    // loaded shows once it has.
    // on reload: fresh: derived: the frame's code, loaded again when a project is open
    const [Frame, setFrame] = useState(loadedFrame);
    useEffect(() => {
        if (projectOpen && Frame === null) {
            void loadFrame().then((loaded) => {
                setFrame(() => loaded);
            });
        }
    }, [projectOpen, Frame]);

    const announcement = useStoreValue(store, (state) => state.announcement);
    const announced = useStoreValue(store, (state) => state.announced);
    // A message is spoken as it is written; the reader's next key or press empties the line, so
    // reading the page later (browse mode) never finds an old message. A message the key itself
    // causes is written after this runs, since it listens first.
    useEffect(() => {
        const empty = (): void => {
            const { announcement, announced } = store.get();
            if (announcement === "") {
                return;
            }
            // After the key's own listeners, unless one of them said something: emptying the line
            // re-renders at once, and a re-render in the middle of the key's dispatch swaps the
            // window listener an open Mantine modal closes on, so that modal would miss its Escape.
            setTimeout(() => {
                if (store.get().announced === announced) {
                    store.set({ announcement: "" });
                }
            });
        };
        globalThis.addEventListener("keydown", empty, true);
        globalThis.addEventListener("pointerdown", empty, true);
        return () => {
            globalThis.removeEventListener("keydown", empty, true);
            globalThis.removeEventListener("pointerdown", empty, true);
        };
    }, [store]);
    // Focus after the control that held it goes away. The project the workspace started with (a
    // story's, a test's) is left alone; every project opened since (a sample, a file, a recent
    // project, New project) hands focus to the open place's list as its element comes up (the
    // style layers), never the drawing's outline. Its element is keyed by project, so this runs
    // once per project. Closing a project hands focus to the start screen's first way in.
    // Focus never falls to the page, on the start screen or in a project: Tab wraps, and a
    // control that goes while it holds focus hands it on (focus.ts).
    useEffect(() => installFocusGuard(), []);
    // The Assistant's Selection scope lasts until the selection empties; it is watched here, not in
    // the panel, so closing the panel keeps it. A new session starts on the whole graph.
    const { session: elementSession } = element;
    useEffect(() => {
        const forget = (): void => {
            store.set({ assistantScopeSelection: false });
        };
        const off = elementSession?.on("selection:changed", () => {
            const { nodes, edges } = elementSession.selection;
            if (nodes.length + edges.length === 0) {
                forget();
            }
        });
        return () => {
            off?.();
            forget();
        };
    }, [elementSession, store]);
    useEffect(() => {
        // A project that opens on the Data page (New from data...) keeps focus on that page; one
        // with a sample or file to read takes focus once it is read (focusOpenedGraph).
        const { project, page } = store.get();
        const reads = loading.current || openingFile(store);
        loading.current = false;
        if (element.element !== null && project?.id !== startProjectId && page === "panels" && !reads) {
            focusOpenedGraph();
        }
    }, [element, store, startProjectId]);
    const projectWasOpen = useRef(false);
    useEffect(() => {
        if (projectOpen) {
            projectWasOpen.current = true;
        } else if (projectWasOpen.current && focusIsLost()) {
            firstDoor.current?.focus();
        }
    }, [projectOpen]);

    return (
        <WorkspaceContext.Provider value={value}>
            <ColorInputAddProvider value={colorAdd}>
                {projectOpen && Frame !== null ? <Frame onElementReady={onElementReady} /> : null}
                {projectOpen || checking ? null : <StartScreen />}
                {/* A failed open lands on the start screen with its reason: the one notice slot, there too. */}
                {projectOpen || checking ? null : <NoticeSlot returnFocus={firstDoor} />}
                <HelpDialogs />
                <ExportDialog />
                <ScoreDialog />
                <ShaderEditorHost />
                <CustomModelHost />
                <SettingsDialog />
                <ReportDialog />
                {/* One corner for the usage data question (on whatever page a first visit lands, until it
                is answered) and a short survey, only while usage data is shared (usage-analytics.md
                section 4.4): stacked, so neither covers or hides the other. Where the page sends PostHog
                nothing (a site with no PostHog ids, or off the site's own host), the
                question alone, with no survey, in a plain wrapper that draws nothing: the card keeps
                its place in the tree when site.json switches PostHog on, so it is not remounted and
                keeps its answer line and focus. */}
                <div className={usageAnalytics ? "ws-usage-corner" : undefined}>
                    <UsageDataCard returnFocus={projectOpen ? undefined : firstDoor} />
                    {usageAnalytics ? <SurveyCard /> : null}
                </div>
                <ProjectDialogs />
                <DraftOpenDialog />
                {/* The one status line, outside the start screen, the frame and every surface the Data
                page hides, so it is on the page, empty, before anything is written to it and a
                message is spoken once, politely, as it happens. Each write puts in a new text node,
                so the same words written again are spoken again. */}
                <VisuallyHidden role="status" aria-live="polite">
                    <span key={announced}>{announcement}</span>
                </VisuallyHidden>
                <SamplesDialog />
            </ColorInputAddProvider>
        </WorkspaceContext.Provider>
    );
}
