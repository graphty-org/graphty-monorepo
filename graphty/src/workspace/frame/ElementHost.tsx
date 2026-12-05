import type { Graphty as GraphtyElement } from "@graphty/graphty-element";
import type { GraphSession } from "@graphty/graphty-element/session";
import { Button, Stack, Text } from "@mantine/core";
import { useEffect, useMemo, useRef, useState } from "react";

import { APP_GLOBE_LOOK } from "../../constants/globe";
import { APP_HIGHLIGHT_COLOR } from "../../constants/highlight";
import { siteConfig } from "../../siteConfig";
import { useElementDefined } from "../../useElementDefined";
import { WORKSPACE_AUTOSAVE_KEY, WORKSPACE_AUTOSAVE_OPTIONS } from "../autosave/autosave";
import { cosmographOn } from "../features";
import { LAYOUT_SEED, MAP_LAYOUT } from "../layout/methods";
import { ACCELERATION, readPreference } from "../settings/preferences";
import { bindShaderSettings } from "../settings/shaderPreferences";
import { useWorkspaceState } from "../state/WorkspaceContext";
import { attachXrMenu } from "../xr/xrMenu";
import { useLayoutId } from "./useLayoutId";
import { useSizeBound } from "./useSizeBound";

/**
 * The element's force layout (its catalog id; the element picks the engine), from the app's
 * seed, so every file and sample draws the same way each time it is opened. Declared on the tag,
 * it is where the project starts, not an undoable step.
 */
const LAYOUT_ID = "force";
const LAYOUT_CONFIG = { seed: LAYOUT_SEED } as const;

/**
 * The workspace's Mode menu offers VR and AR, so XR is on (graphty-element leaves it off unless a
 * page asks) and the element draws no XR buttons of its own on the canvas.
 */
const XR_CONFIG = { enabled: true, ui: { enabled: false } } as const;

/**
 * The element's limits under the Cosmograph-inspired rendering experiment (#6389): a million nodes
 * and a million edges may load, and each may draw as an object of its own, on the batched path.
 */
const COSMOGRAPH_LIMITS = {
    renderCeiling: 1_000_000,
    edgesDrawn: 1_000_000,
    objectRows: 1_000_000,
    objectEdges: 1_000_000,
} as const;

/**
 * Above this many edges the element smooths only the frame the view rests on (antialias "at-rest"):
 * frames drawn while the view moves are not multisampled, which at a million edges costs a third
 * of a smoothed frame (owner, 2026-11-15).
 */
export const AT_REST_ABOVE_EDGES = 100_000;

/**
 * Above this many nodes the element draws on renderPath "batched", one draw per look, instead of a
 * mesh per node: on "objects" a 50,000-node graph costs 200-300 ms a frame while its layout runs
 * (issue #10557). The element makes the switch, one way.
 */
export const BATCHED_ABOVE_NODES = 10_000;

/** How fast Camera > Auto-rotate turns the 3D view, in radians per second: the start page's turn. */
const AUTO_ROTATE_SPEED = 0.15;

/** Props for ElementHost. */
interface ElementHostProps {
    /**
     * Called once the element has upgraded, with the element and its session; called with nulls
     * when it unmounts.
     */
    onReady: (element: GraphtyElement | null, session: GraphSession | null) => void;
    /** Whether the element keeps the reader's work in the browser (graphty-element's autosave). */
    autosave?: boolean;
    /** Loads graphty-element's code; the app's loader unless a test hands in one that fails. */
    loadElement?: () => Promise<void>;
    /** See {@link AT_REST_ABOVE_EDGES}; a test hands in a smaller one. */
    atRestAboveEdges?: number;
    /** See {@link BATCHED_ABOVE_NODES}; a test hands in a smaller one. */
    batchedAboveNodes?: number;
}

/**
 * Mounts the one graphty-element and hands its session up. Every graph change goes through that
 * session; this component draws nothing else.
 * @param props - Component props
 * @param props.onReady - Called with the element and its session, and with nulls on unmount
 * @param props.autosave - Whether the element autosaves
 * @param props.loadElement - Loads graphty-element's code (the app's loader by default)
 * @param props.atRestAboveEdges - The edge count above which the element smooths only at rest
 * @param props.batchedAboveNodes - The node count above which the element draws batched
 * @returns The element, filling its region
 */
export function ElementHost({
    onReady,
    autosave = false,
    loadElement,
    atRestAboveEdges = AT_REST_ABOVE_EDGES,
    batchedAboveNodes = BATCHED_ABOVE_NODES,
}: Readonly<ElementHostProps>): React.JSX.Element {
    const ref = useRef<GraphtyElement>(null);
    // Every label a style asks for is drawn, overlapping or not, unless the reader turns on Graph
    // settings' "Hide overlapping labels" (owner 2026-11-11), and a still graph is not drawn again on every animation
    // frame: the workspace never changes the Babylon scene behind the element's back, so nothing it
    // shows needs those frames, and on a software GPU each one holds the page's main thread for
    // tens of milliseconds (issue #1943). View settings written on the tag; they record no step.
    const allLabelsShown = useWorkspaceState((state) => state.allLabelsShown);
    // A size bound to data is compared across nodes, so in 3D every node is drawn at one depth's
    // scale: otherwise perspective draws a nearer, smaller value larger than a farther, larger one.
    // Read from this host's own element: the workspace still holds the previous project's session,
    // disposed with its element, until this one hands its own up.
    const [hosted, setHosted] = useState<GraphSession | null>(null);
    const sizeBound = useSizeBound(hosted);
    // Graph settings: the reader's choices, view preferences that record no step. Same size at
    // any depth follows the size binding until the reader sets it.
    const labelsAvoid = useWorkspaceState((state) => state.labelsAvoid);
    const keepUpright = useWorkspaceState((state) => state.keepUpright);
    const labelText = useWorkspaceState((state) => state.labelText);
    const labelSampleCell = useWorkspaceState((state) => state.labelSampleCell);
    const sameSize = useWorkspaceState((state) => state.sameSizeAtAnyDepth) ?? sizeBound;
    // Settings' "Map layout automatically enables depth-independent size": while the map is drawn,
    // every node keeps one size on screen, so zooming to a region pulls apart the nodes a world
    // view draws on top of one another. A layer that sets `node.sizeSpace` still wins for its nodes.
    const mapAuto = useWorkspaceState((state) => state.mapDepthIndependentSize);
    const onMap = useLayoutId(hosted) === MAP_LAYOUT;
    const pivot = sameSize ? "pivot" : undefined;
    const sizeSpace = mapAuto && onMap ? "screen" : pivot;
    const lighting = useWorkspaceState((state) => state.lighting);
    const autoRotate = useWorkspaceState((state) => state.autoRotate);
    const layoutShownOnly = useWorkspaceState((state) => state.layoutShownOnly);
    const followSelection = useWorkspaceState((state) => state.followSelection);
    const layoutBehavior = useMemo<NonNullable<GraphtyElement["layoutBehavior"]>>(
        () => ({
            labels: {
                declutter: !allLabelsShown,
                avoidNodesAndEdges: labelsAvoid,
                ...(labelText === null ? {} : { labelText }),
                ...(labelSampleCell === null ? {} : { sampleCell: labelSampleCell }),
            },
            node: { sizeSpace, upright: keepUpright },
            rendering: { onDemand: true },
            // The app seeds every layout; a refresh or replace that grows a drawn graph keeps the
            // nodes the reader was watching and lays out only the new ones (#11626).
            layout: { visibleOnly: layoutShownOnly, holdDrawnNodes: true },
            // A pick moves the camera; a filter card's Select or an undo does not. The inspector
            // opens beside the canvas and narrows it, before or after the first framing is final;
            // framing again on a resize draws the same picture either way (#5097). Camera > Follow
            // selection turns the gliding off. A camera drag hovers no node it crosses (#10221).
            camera: {
                pivotOnSelection: followSelection,
                pivotOnSelectionCauses: ["user", "api"],
                refitOnResize: true,
                hoverWhileDragging: false,
            },
        }),
        [
            allLabelsShown,
            labelsAvoid,
            keepUpright,
            labelText,
            labelSampleCell,
            sizeSpace,
            layoutShownOnly,
            followSelection,
        ],
    );
    // The element follows the system's reduced-motion setting itself (no glides, no auto-rotate, a
    // running layout shown once settled), and the globe is drawn as the earth from space
    // (constants/globe.ts). View settings, written on the element; they record no step.
    useEffect(() => {
        const element = ref.current;
        if (element === null || hosted === null) {
            return undefined;
        }

        element.reducedMotion = "auto";
        element.globeLook = APP_GLOBE_LOOK;
        return undefined;
    }, [hosted]);

    // React 19 writes a prop onto a custom element as a property only when the tag is defined at
    // commit time; before that it writes `String(value)` as an attribute, or drops a `false`, and
    // never tries again (issue #3375). The frame's code can arrive before the element's, so the tag
    // is rendered only once it is defined, as graphty-element's React guide asks.
    const { defined, failed, retry } = useElementDefined("workspace", loadElement);

    useEffect(() => {
        const element = ref.current;
        const session: GraphSession | undefined = element?.session;
        if (defined && element !== null && session?.status.ready === true) {
            // The app keeps one highlight color, a presentation choice (constants/highlight.ts).
            session.styles.setHighlightColor(APP_HIGHLIGHT_COLOR);
            // The Cosmograph-inspired rendering experiment draws with the batched render path (#3247).
            if (cosmographOn(session)) {
                element.renderPath = "batched";
                element.limits = COSMOGRAPH_LIMITS;
            }
            // The reader's shader preferences and remembered approvals (Graph settings).
            const unbindShaders = bindShaderSettings(element);
            // The app's XR layer: Analyze from inside the headset, on the element's in-headset menu.
            const detachXrMenu = attachXrMenu(element, session);
            setHosted(session);
            onReady(element, session);
            // The element disposes its session when it leaves the page, which React does not always
            // do (a story's page emptied under it): nothing may render from it after that.
            const off = session.on("session:disposed", () => {
                setHosted(null);
                onReady(null, null);
            });
            return () => {
                unbindShaders();
                detachXrMenu();
                off();
                // Already handed down when the element left the page first.
                if (session.status.ready) {
                    onReady(null, null);
                }
            };
        }
        return () => {
            onReady(null, null);
        };
    }, [onReady, defined]);

    // A press on the drawing while a pop-out is open only closes the pop-out, as in Figma (#10381):
    // it never reaches the drawing, so it selects nothing and the inspector keeps the layer it shows.
    // Stopped on the way down, at the host; the pop-outs still hear the press as its mousedown,
    // which is how compact-mantine reads a touch, and close. Babylon.js ignores the pointer up of a
    // press it never saw.
    useEffect(() => {
        const element = ref.current;
        if (!defined || element === null) {
            return undefined;
        }

        const claim = (event: PointerEvent): void => {
            if (document.querySelector("[data-popout-id]") !== null) {
                event.stopPropagation();
            }
        };
        element.addEventListener("pointerdown", claim, { capture: true });
        return () => {
            element.removeEventListener("pointerdown", claim, { capture: true });
        };
    }, [defined]);

    if (failed) {
        // The element's code could not be fetched (a network error, or a chunk gone after a
        // deploy): said, with Retry, the start page's words for the same failure.
        return (
            <Stack gap={8} p="md" align="center" justify="center" h="100%" role="alert">
                <Text size="sm">The graph could not load.</Text>
                <Button variant="default" size="xs" onClick={retry}>
                    Retry
                </Button>
            </Stack>
        );
    }

    if (!defined) {
        return <div data-element-host="loading" style={{ display: "block", width: "100%", height: "100%" }} />;
    }

    return (
        <graphty-element
            ref={ref}
            // Usage data never captures a click on the drawing, and a replay shows it blank.
            className="ph-no-capture"
            aria-label="Graph drawing"
            layout={LAYOUT_ID}
            layoutConfig={LAYOUT_CONFIG}
            layoutBehavior={layoutBehavior}
            lighting={lighting}
            // Camera > Auto-rotate at the app's own speed, the start page's; never for a reader who
            // prefers less motion.
            autoRotate={autoRotate ? AUTO_ROTATE_SPEED : 0}
            // The app's own Undo and Redo take these keys everywhere, the drawing included, so
            // every step taken back is named in a notice.
            historyKeys={false}
            // Every reader -- layouts, counts, algorithms -- reads what the filter and the time
            // window leave shown (design/working-graph/design.md).
            workingGraph
            zoomToPointer
            // The camera keys work wherever focus is in the page, not only on the drawing, except
            // in a field, menu or other control that takes those keys (issue #10377).
            cameraKeysRoot={document}
            // A large graph is drawn batched and smoothed only once the view is still: the app
            // chooses the thresholds, the element watches the counts and switches.
            batchedAboveNodes={batchedAboveNodes}
            atRestAboveEdges={atRestAboveEdges}
            xr={XR_CONFIG}
            {...(autosave ? { autosave: WORKSPACE_AUTOSAVE_KEY, autosaveOptions: WORKSPACE_AUTOSAVE_OPTIONS } : {})}
            // On the tag, so the reader's policy is in force before the element's first GPU probe.
            acceleration={readPreference(ACCELERATION)}
            // The site's experiments and the address's ?features=, read when the session is made.
            features={siteConfig().features}
            style={{ display: "block", width: "100%", height: "100%" }}
        />
    );
}
