import type { FreezeReport, GraphSnapshot } from "@graphty/graph-format";

import type { AiTokenUsage } from "./ai/agents";
import type { AiVoiceConversationMode, AiVoiceSupport } from "./ai/AiManager";
import type { AiStatus } from "./ai/AiStatus";
import type { CommandResult } from "./ai/commands/types";
import type { AiSource } from "./ai/conversation/snapshot";
import type { AiPointing } from "./ai/tools/prompt";
import type { TourEndReason } from "./camera/tour";
import type { AiHostedToolId, AiResultCode, AiResultParams, AiTarget } from "./catalog/ai";
import type { EdgeId, FormatId, NodeId } from "./catalog/types";
import type { NodeIdType } from "./config";
import type { ExportLoss } from "./data/export";
import type { ImportReport, LoadError } from "./data/report";
import type { Edge } from "./Edge";
import type { GraphtyWarningCode } from "./errors/codes";
import type { Graph } from "./Graph";
import type { StatsManager } from "./managers/StatsManager";
import type { Node } from "./Node";
import type { StyleChange } from "./session/styles/StylesApi";
import type { HistoryCause } from "./session/types";

/**
 * Every event name a listener can subscribe to. OPEN UNION: event names may be added in a minor
 * release (the assistant's among them), so a `switch` over it needs a `default`.
 */
export type EventType = GraphEventType | NodeEventType | EdgeEventType | AiEventType;
/** A listener that takes any graph, node, edge or AI event. */
export type EventCallbackType = (evt: GraphEvent | NodeEvent | EdgeEvent | AiEvent) => void;

type AnyEvent = GraphEvent | NodeEvent | EdgeEvent | AiEvent;

/**
 * The event a listener for `K` receives: every member of the event unions whose `type` admits `K`.
 * Not `Extract<AnyEvent, { type: K }>`, which drops a member whose `type` is itself a union --
 * the generic events -- and would hand their listeners `never`.
 */
export type EventOfType<K extends EventType> = AnyEvent extends infer E
    ? E extends AnyEvent
        ? K extends E["type"]
            ? E
            : never
        : never
    : never;

/** The name of a graph event. */
export type GraphEventType = GraphEvent["type"];
/** The name of a node event. */
export type NodeEventType = NodeEvent["type"];
/** The name of an edge event. */
export type EdgeEventType = EdgeEvent["type"];
/** The name of an event the AI assistant emits. OPEN UNION: event names may be added in a minor release. */
export type AiEventType = AiEvent["type"];

/** Every name the element's own emitter accepts: see `EventManager.emit`. */
export type EmittableEventType = GraphEventType | AiEventType;

/** Every event about the graph as a whole: its data, layout, camera, rendering and input. */
export type GraphEvent =
    | GraphSettledEvent
    | GraphErrorEvent
    | GraphDataLoadedEvent
    | GraphDataAddedEvent
    | GraphSnapshotReplacedEvent
    | GraphSnapshotDroppedEvent
    | GraphDataClearedEvent
    | GraphLayoutInitializedEvent
    | CameraStateChangedEvent
    | CanvasResizedEvent
    | OverviewChangedEvent
    | GraphGenericEvent
    | DataLoadingProgressEvent
    | DataLoadingErrorEvent
    | DataLoadingErrorSummaryEvent
    | DataLoadingCompleteEvent
    | ElementsRemovedEvent
    | StyleChangedEvent
    | SelectionChangedEvent
    | GraphStartedEvent
    | LayoutChangedEvent
    | LayoutUpdatedEvent
    | LayoutWarningEvent
    | LimitsWarningEvent
    | BasemapStatusEvent
    | RenderLostEvent
    | RenderRestoredEvent
    | RenderWarningEvent
    | OperationCanceledEvent
    | StatsUpdateEvent
    | InputEnabledChangedEvent
    | InputBookkeepingEvent
    | ReducedMotionChangedEvent
    | AnimationProgressEvent
    | TourProgressEvent
    | TourEndedEvent
    | ViewsChangedEvent
    | XRSessionStartedEvent
    | XRSessionEndedEvent
    | XRMenuSelectEvent
    | InputPointerEvent
    | InputWheelEvent
    | InputTouchEvent
    | InputTouchEndEvent
    | InputKeyEvent
    | InputShortcutEvent;

/** A graph event type that stays inside the element: see {@link INTERNAL_EVENT_TYPES}. */
type InternalEventType =
    GraphSnapshotReplacedEvent["type"] | GraphSnapshotDroppedEvent["type"] | InputBookkeepingEvent["type"];

/**
 * The unprefixed events `<graphty-element>` forwards to the DOM, by name: every graph and AI event
 * except the element-internal ones, each a `CustomEvent` whose `detail` is the internal event.
 *
 * They are typed by the element's own `addEventListener` and `removeEventListener` rather than on
 * the global `HTMLElementEventMap`: the names carry no prefix, so a global declaration would type
 * `style-changed` on every element of the page, and `error` is already `ErrorEvent` there.
 */
export type GraphtyForwardedEventMap = {
    [K in Exclude<GraphEventType | AiEventType, InternalEventType>]: CustomEvent<EventOfType<K>>;
};

/**
 * The graph event types that stay INSIDE the element: emitted on the internal graph observable so
 * the element's own managers can react, and never re-dispatched to the DOM.
 *
 * `<graphty-element>` forwards every graph event it sees to the DOM verbatim -- the internal name
 * becomes the `CustomEvent` name and the internal event object becomes its `detail` -- so an event
 * meant for the element's own machinery escapes to consumers by default. Two rules decide what may
 * go out: a public DOM event name is prefixed and kebab-case, and its `detail` must survive
 * structured cloning. `snapshot-replaced` fails both. Its name carries no prefix, and its payload
 * is a `Graph` plus two `GraphSnapshot`s built on typed arrays, which a listener cannot clone,
 * post to a worker or serialize -- so the event would reach consumers as a name they must not rely
 * on carrying a value they cannot use.
 *
 * To keep a new internal event off the DOM, add its type to this set. Nothing else changes: the
 * forwarder asks {@link isDomForwardableEvent}, which is the only place the decision is made.
 */
// The literals stay in this initializer: scripts/dom-events.mjs reads them from here to leave these
// events out of the custom elements manifest.
export const INTERNAL_EVENT_TYPES: ReadonlySet<GraphEventType> = new Set<GraphEventType>([
    "snapshot-replaced",
    "snapshot-dropped",
    "input-initialized",
    "input-config-updated",
    "input-pointer-lock-changed",
    "input-recording-started",
    "input-recording-stopped",
    "input-playback-completed",
] satisfies InternalEventType[]);

/**
 * Whether a graph event may leave the element as a DOM CustomEvent.
 * @param event - the internal graph event about to be forwarded
 * @returns false for an element-internal event, true for one consumers are meant to see
 */
export function isDomForwardableEvent(event: GraphEvent): boolean {
    return !INTERNAL_EVENT_TYPES.has(event.type);
}

/** Emitted when the layout stops moving. */
export interface GraphSettledEvent {
    /** The event's name. */
    type: "graph-settled";
    /** The graph that settled. */
    graph: Graph;
}

/** Emitted when something the graph was doing failed. */
export interface GraphErrorEvent {
    /** The event's name. */
    type: "error";
    /** The graph, or null when it failed before the graph existed. */
    graph: Graph | null;
    /** The failure. */
    error: Error;
    /** What the graph was doing when it failed. */
    context: "init" | "data-loading" | "layout" | "algorithm" | "xr" | "other";
    /** Facts about the failure, when there are any. */
    details?: Record<string, unknown>;
}

/** Emitted when a load from a data source has finished adding its data. */
export interface GraphDataLoadedEvent {
    /** The event's name. */
    type: "data-loaded";
    /** The graph the data went into. */
    graph: Graph;
    /** What the load did. */
    details: {
        /** How many chunks the source handed over. */
        chunksLoaded: number;
        /** The data source's type, as it is registered. */
        dataSourceType: string;
        /** What the load did: the endpoint spelling it resolved, and the counts it produced. */
        report: ImportReport;
        /**
         * Which load this is about: the id `addDataFromSource`, `loadFromFile` and `loadFromUrl`
         * resolve to, and that every event about one load carries. Absent on a report about records
         * handed to a setter, which is not a load.
         */
        loadId?: number;
    };
    /** What loaded it; absent for a load that does not yet come through the session's history. */
    cause?: HistoryCause;
}

/** Emitted when nodes or edges were added to the graph. */
export interface GraphDataAddedEvent {
    /** The event's name. */
    type: "data-added";
    /** Whether nodes or edges were added. */
    dataType: "nodes" | "edges";
    /** How many were added. */
    count: number;
    /** Whether the element starts the layout for them. */
    shouldStartLayout: boolean;
    /** Whether the element frames the camera on the graph for them. */
    shouldZoomToFit: boolean;
    /**
     * What added the rows: a command, or undo, redo or a rollback bringing them back. Absent for a
     * load that does not yet come through the session's history (a data source, a file, a URL).
     * The element starts a layout, frames the camera and runs the on-load algorithms only for
     * rows a command or such a load added, never for rows undo or redo brought back.
     */
    cause?: HistoryCause;
}

/**
 * Emitted by DataManager after every freeze, once the element's position column is attached to the
 * new snapshot (graph-format design 14.4 rule 11).
 *
 * Listeners release per-snapshot resources: `Graph` releases the accelerator's buffers for
 * `previous` and for its undirected copy when that is a distinct snapshot (the release list of the
 * WebGPU design 9.4 item 2), and caches drop their entries. Nothing a WeakMap can do for them --
 * GPU memory is not garbage collected. A dataset that is cleared rather than replaced has no
 * `next` to freeze and is announced by {@link GraphSnapshotDroppedEvent} instead.
 */
export interface GraphSnapshotReplacedEvent {
    /** The event's name. */
    type: "snapshot-replaced";
    /** The graph whose data changed. */
    graph: Graph;
    /** The superseded snapshot; null on the first freeze. */
    previous: GraphSnapshot | null;
    /** The snapshot every consumer must switch to. */
    next: GraphSnapshot;
    /** freezeWithReport's report, relative to the PREVIOUS freeze of the same builder. */
    report: FreezeReport;
}

/**
 * Emitted by DataManager when the dataset is cleared: the store and every snapshot it froze are
 * discarded without a replacement, so no `snapshot-replaced` ever carries that boundary.
 *
 * Listeners drop their per-snapshot resources exactly as they do on a replacement -- `Graph`
 * releases the accelerator's buffers for the snapshot it was showing. Emitted while the outgoing
 * store is still usable, so a listener can still ask it for a derived view of what it is freeing.
 */
export interface GraphSnapshotDroppedEvent {
    /** The event's name. */
    type: "snapshot-dropped";
}

/**
 * Emitted once every time the graph's data is cleared -- by `clearData()`, and by a load that
 * replaces the dataset -- after every node and edge is gone. It carries nothing, so it survives
 * structured cloning; a consumer that wants the new counts reads them.
 */
export interface GraphDataClearedEvent {
    /** The event's name. */
    type: "data-cleared";
}

/** Emitted when a layout is ready to run. */
export interface GraphLayoutInitializedEvent {
    /** The event's name. */
    type: "layout-initialized";
    /** The layout type, as `setLayout` was given it. */
    layoutType: string;
    /** Whether the element frames the camera once the layout has placed the nodes. */
    shouldZoomToFit: boolean;
}

/** Emitted when the camera moved, with where it is now. */
export interface CameraStateChangedEvent {
    /** The event's name. */
    type: "camera-state-changed";
    /** The camera's state now. */
    state: {
        /** Where the camera is, in world space. */
        position?: {
            /** The x coordinate. */
            x: number;
            /** The y coordinate. */
            y: number;
            /** The z coordinate. */
            z: number;
        };
        /** The point the camera looks at, in world space. */
        target?: {
            /** The x coordinate. */
            x: number;
            /** The y coordinate. */
            y: number;
            /** The z coordinate. */
            z: number;
        };
        /** The 2D camera's zoom. */
        zoom?: number;
        /** The 2D camera's pan. */
        pan?: {
            /** Horizontal pan. */
            x: number;
            /** Vertical pan. */
            y: number;
        };
        /** Further camera fields, by camera type. */
        [key: string]: unknown;
    };
}

/**
 * What `getOverview()` returns has changed: the camera, the graph root or a node moved. Fired at
 * most once per drawn frame, never per node; read `getOverview()` in the listener.
 */
export interface OverviewChangedEvent {
    /** The event's name. */
    type: "overview-changed";
}

/**
 * The graph's lifecycle, operation, animation and screenshot events, which carry no declared fields beyond their
 * name; any facts they carry are extra properties.
 */
export interface GraphGenericEvent {
    /** The event's name. */
    type:
        | "render-initialized"
        | "manager-initialized"
        | "lifecycle-initialized"
        | "lifecycle-disposed"
        // A skybox image arrived (`url`), or could not be loaded (`skybox-failed`, `url`).
        | "skybox-loaded"
        | "skybox-failed"
        | "operation-queue-active"
        | "operation-queue-idle"
        | "operation-batch-complete"
        | "operation-start"
        | "operation-complete"
        | "operation-progress"
        // How far a layout on the snapshot contract has got: `layoutType`, `fraction` (0 to 1, or
        // null when the layout cannot say) and an optional `message`, as the layout reported them.
        | "layout-progress"
        | "operation-obsoleted"
        // A video capture was stopped before it finished.
        | "animation-canceled"
        | "screenshot-enhancing"
        | "screenshot-ready"
        // Emitted when auto-framing has finished moving the camera around the whole graph. It
        // was emitted and not declared, so `addListener` could not name it and no consumer could
        // subscribe to an event the element was already sending.
        | "zoom-to-fit-complete"
        // Emitted when the PICTURE is final: the layout has converged, the camera has finished
        // framing it, and a frame has been drawn in that state. `graph-settled` fires one pass
        // earlier -- the instant the layout stops, before the final framing has even been asked
        // for -- so anything that photographs, records or measures the view wants this one.
        | "graph-frame-stable"
        // Emitted when the first frame that shows the graph's nodes has been drawn: the moment a
        // page can take its loading placeholder away. Fired again when a graph emptied of every
        // node draws its next nodes. `frames` is the element's frame count.
        | "graph-first-frame";
    [key: string]: unknown;
}

/**
 * Emitted after the style stack changed and the graph was repainted for it.
 *
 * The detail is counts and words, never layers, so it survives structured cloning; a consumer
 * that wants the stack itself reads `session.styles.list()`.
 */
export interface StyleChangedEvent {
    /** The event's name. */
    type: "style-changed";
    /** Which style verb produced the change. */
    reason: StyleChange["reason"];
    /** How many layers the change touched. */
    layers: number;
    /** How much was repainted, or null when no renderer is bound. */
    painted: StyleChange["painted"];
    /** The paths the changed layers read that nothing in the session answers yet. */
    unresolvedPaths: string[];
    /** What the changed layers will paint nothing for, as codes (`W_UNKNOWN_ID`), or draw without the alpha their color asked for (`W_ALPHA_IGNORED`). */
    warnings: StyleChange["warnings"];
}

// Data loading events
/** Emitted while a load runs, with how far it has got. */
export interface DataLoadingProgressEvent {
    /** The event's name. */
    type: "data-loading-progress";
    /** The format being read. */
    format: string;
    /** Bytes of the file the source has read so far; 0 for a source that reads no file. */
    bytesProcessed: number;
    /**
     * The file's size in bytes: a File's size, else the bytes read once the source has read the
     * whole file (a URL is read whole before its first records). Absent while unknown.
     */
    totalBytes?: number;
    /** `bytesProcessed` as a percentage of `totalBytes`, whenever the total is known. */
    percentage?: number;
    /**
     * How many node RECORDS the source has handed over so far.
     *
     * Named for records because that is what it counts, and because the number the load finishes
     * with is a different one: an edge naming a node the file never declares creates that node, so
     * the graph can hold more nodes than any source handed over.
     */
    nodeRecordsLoaded: number;
    /**
     * How many edge RECORDS the source has handed over so far.
     *
     * Mid-load is before the endpoint spelling has been settled for every chunk and before a
     * rejected or merged record has been resolved into an edge or into nothing, so this is the
     * only edge number that can honestly be published while a load is running. A load of three
     * records that produces two edges progresses to three here and completes at two.
     *
     * Both halves of this event used to be called `nodesLoaded` and `edgesLoaded`, the same names
     * `data-loading-complete` carries for two different numbers -- which is the confusion the
     * import report exists to end, repeated one level down.
     */
    edgeRecordsLoaded: number;
    /** How many chunks the source has handed over so far. */
    chunksProcessed: number;
    /**
     * Which load this is about: the id `addDataFromSource`, `loadFromFile` and `loadFromUrl`
     * resolve to, and that every event about one load carries. Absent on a report about records
     * handed to a setter, which is not a load.
     */
    loadId?: number;
}

/** Emitted for each error a load meets. */
export interface DataLoadingErrorEvent {
    /** The event's name. */
    type: "data-loading-error";
    /** The failure. */
    error: Error;
    /** Which stage failed: telling the format, checking a record, or reading the source. */
    context: "detection" | "validation" | "parsing";
    /** The format being read, when it is known. */
    format?: string;
    /** The 1-based line the error is on, when the reader knows one. */
    line?: number;
    /** The node the error is about, when it is about one. */
    nodeId?: unknown;
    /** The edge the error is about, when it is about one. */
    edgeId?: string;
    /** Whether the load carries on past the error. */
    canContinue: boolean;
    /**
     * Which load this is about: the id `addDataFromSource`, `loadFromFile` and `loadFromUrl`
     * resolve to, and that every event about one load carries. Absent on a report about records
     * handed to a setter, which is not a load.
     */
    loadId?: number;
}

/**
 * Emitted when a load skipped records it could not read or store. It carries facts, not words:
 * a reader writes its own message from `code`, `params` and `errors`.
 */
export interface DataLoadingErrorSummaryEvent {
    /** The event's name. */
    type: "data-loading-error-summary";
    /** The format that was read. */
    format: string;
    /** What happened: `"load-errors"`, some records of the load were skipped. */
    code: "load-errors";
    /** The facts behind the code. */
    params: {
        /** How many errors the load recorded. */
        totalErrors: number;
        /** How many errors of each {@link LoadError.code}. */
        byCategory: Readonly<Record<string, number>>;
        /** The fields or columns the errors name, in the order first met. */
        fields: readonly string[];
    };
    /** Each recorded error as a code and its facts (the same entries `LoadReport.errors` carries). */
    errors: readonly LoadError[];
    /** How many errors the load recorded. */
    totalErrors: number;
    /** The most common {@link LoadError.code} among the errors. */
    primaryCategory?: string;
    /**
     * Which load this is about: the id `addDataFromSource`, `loadFromFile` and `loadFromUrl`
     * resolve to, and that every event about one load carries. Absent on a report about records
     * handed to a setter, which is not a load.
     */
    loadId?: number;
}

/** Emitted when a load has finished. */
export interface DataLoadingCompleteEvent {
    /** The event's name. */
    type: "data-loading-complete";
    /** The format that was read. */
    format: string;
    /**
     * How many nodes the graph HOLDS after the load.
     *
     * It used to count the node records the source handed over, which is a different number
     * whenever an edge names a node the file never declares -- the graph creates that node, and
     * the event then disagreed with `session.status.counts.nodes` about a graph neither of them
     * was wrong about. Both numbers are still published: the record count is
     * `report.counts.nodeRecords`.
     */
    nodesLoaded: number;
    /**
     * How many edges the graph HOLDS after the load.
     *
     * It used to count edge records handed over, which is a different number and was wrong by the
     * whole file whenever the endpoint columns did not resolve: `miserables.json` reported 254
     * next to a graph holding zero. The record count is still published, under the name that says
     * what it is, as `report.counts.edgeRecords`.
     */
    edgesLoaded: number;
    /** How long the load took, in milliseconds. */
    duration: number; // milliseconds
    /** How many errors the load recorded. */
    errors: number;
    /** How many warnings the load recorded. */
    warnings: number;
    /** Whether the load finished without failing. */
    success: boolean;
    /** What the load did: the endpoint spelling, the repeat policy, and every count. */
    report: ImportReport;
    /**
     * Which load this is about: the id `addDataFromSource`, `loadFromFile` and `loadFromUrl`
     * resolve to, and that every event about one load carries. Absent on a report about records
     * handed to a setter, which is not a load.
     */
    loadId?: number;
}

/**
 * Emitted once per `removeNodes` call, naming everything that went.
 *
 * Removing a node removes the edges attached to it, and before this event there was no removal
 * notification of any kind -- so a consumer watching the element saw its counts change underneath
 * it with nothing to say why, and a status bar built on the load events stayed stale until the
 * next load. The detail is ids only, so it survives structured cloning.
 */
export interface ElementsRemovedEvent {
    /** The event's name. */
    type: "elements-removed";
    /** The nodes the caller asked to remove, in the order they were removed. */
    nodes: NodeId[];
    /** Every edge that was attached to one of them, and therefore went with it. */
    edges: EdgeId[];
    /** What removed them; absent for a removal that does not yet come through the history. */
    cause?: HistoryCause;
}

/** Emitted once the render loop has started, after the element finished initializing. */
export interface GraphStartedEvent {
    /** The event's name. */
    type: "graph-started";
    /** When the loop started, in milliseconds since the epoch. */
    timestamp: number;
}

/** Emitted when a new layout engine has been built and is now the running layout. */
export interface LayoutChangedEvent {
    /** The event's name. */
    type: "layout-changed";
    /** The layout type that is now running, as `setLayout` was given it. */
    layoutType: string;
    /** The options the layout was built with: the caller's, filled in with the layout's defaults. */
    options: Record<string, unknown>;
}

/** Emitted when the running layout has moved the nodes after nodes were added to the graph. */
export interface LayoutUpdatedEvent {
    /** The event's name. */
    type: "layout-updated";
    /** How many nodes were added. */
    nodeCount: number;
}

/**
 * Emitted when a layout could not do everything it was asked.
 * The data kept it from placing every node (`W_NO_POSITION`), or it ran without options it does
 * not take (`W_UNKNOWN_OPTION`), or a 2D view replaced its dimension options
 * (`W_DIMENSION_OVERRIDDEN`). It carries a warning code and its parameters, never a sentence.
 */
export interface LayoutWarningEvent {
    /** The event's name. */
    type: "layout-warning";
    /** The layout that reported it, as `setLayout` was given it. */
    layoutType: string;
    /** What happened, such as `W_NO_POSITION` or `W_UNKNOWN_OPTION`. */
    code: GraphtyWarningCode;
    /** The code's parameters, as the code's documentation lists them. */
    params: Readonly<Record<string, unknown>>;
}

/**
 * Emitted when the `limits` the element was given are not in force: under `render-path="objects"`
 * the shipped ceilings stand (`W_LIMITS_IGNORED`, `params.renderPath`); or when more rows ask to be
 * objects than `objectRows` or `objectEdges` allows, so the rest are drawn plain (`W_OBJECT_CAP`,
 * `params.of`, `params.wanted`, `params.cap`). A code and its parameters, never a sentence.
 */
export interface LimitsWarningEvent {
    /** The event's name. */
    type: "limits-warning";
    /** What happened: `W_LIMITS_IGNORED`. */
    code: GraphtyWarningCode;
    /** The code's parameters, as the code's documentation lists them. */
    params: Readonly<Record<string, unknown>>;
}

/**
 * Emitted when the browser takes away the graphics device the graph is drawn with: the WebGL
 * context or the WebGPU device is lost, by a driver reset, a GPU process crash or the browser
 * reclaiming it. Nothing is drawn until it comes back, and `rendererStatus.drawing` is false
 * meanwhile. The data, the session, the styles, the camera and the undo history are untouched.
 *
 * The element asks for the device back by itself, and `render-restored` follows when it is
 * drawing again. Should the browser not give it back, `restartRenderer()` asks again.
 * A code and facts, never a sentence.
 * @since 3.53.0
 */
export interface RenderLostEvent {
    /** The event's name. */
    type: "render-lost";
    /** What happened: `E_RENDER_LOST`. */
    code: "E_RENDER_LOST";
    /** `renderer`: the renderer whose device was lost, `"webgl"` or `"webgpu"`. */
    params: {
        /** The renderer whose device was lost. */
        readonly renderer: "webgl" | "webgpu";
    };
}

/**
 * Emitted when the graph is drawn again after `render-lost`: the device came back, by itself or
 * through `restartRenderer()`, and every buffer, texture and shader was rebuilt from the graph
 * held in memory. `rendererStatus.drawing` is true again.
 * @since 3.53.0
 */
export interface RenderRestoredEvent {
    /** The event's name. */
    type: "render-restored";
    /** The renderer drawing again, `"webgl"` or `"webgpu"`. */
    renderer: "webgl" | "webgpu";
}

/**
 * Emitted when the graph is drawn, but not quite as it should be: the installed Babylon.js words a
 * line of its shaders differently from the one render-path="batched" edits, so batched rows are
 * shaded or placed by Babylon's own line instead (`W_SHADER_EDIT_MISSED`, `params.renderer`,
 * `params.patterns`). `rendererStatus.drawing` is unchanged. A code and facts, never a sentence.
 */
export interface RenderWarningEvent {
    /** The event's name. */
    type: "render-warning";
    /** What happened: `W_SHADER_EDIT_MISSED`. */
    code: GraphtyWarningCode;
    /** The code's parameters, as the code's documentation lists them. */
    params: Readonly<Record<string, unknown>>;
}

/**
 * Emitted when the map under the location map layout changes state: drawn, loading, or fallen
 * back to the bundled world image because its tiles failed (`error` then carries
 * `E_BASEMAP_UNREACHABLE` with `{ source, status }`, `status` being the HTTP status when the
 * browser reveals one and null otherwise; an image load never does). The fields are those of
 * `basemapStatus`. A code and facts, never a sentence.
 * @since 3.31.0
 */
export interface BasemapStatusEvent {
    /** The event's name. */
    type: "basemap-status";
    /** The source drawn: its id, `tiles`, `image`, or `none`. */
    source: string;
    /** `off`, `loading`, `ready` or `fallback`. */
    state: "off" | "loading" | "ready" | "fallback";
    /** The credits of the sources drawn. */
    attribution: readonly string[];
    /** Why the map fell back, when it did. */
    error?: {
        /** Always `E_BASEMAP_UNREACHABLE`. */
        readonly code: "E_BASEMAP_UNREACHABLE";
        /** The facts behind the code. */
        readonly params: {
            /** The source whose tiles failed. */
            readonly source: string;
            /** The HTTP status when the browser reveals one, otherwise null. */
            readonly status: number | null;
        };
    };
}

/** Emitted when a queued operation is aborted before it finished. */
export interface OperationCanceledEvent {
    /** The event's name. */
    type: "operation-canceled";
    /** The operation's id, as `operation-start` carried it. */
    id: string;
    /**
     * Why it was aborted: `"queue-cleared"` when the whole queue was cleared, `"canceled"` when
     * this one operation was canceled. Write the reader-facing words from this code.
     */
    code: "queue-cleared" | "canceled";
}

/** Emitted every 60 graph updates with the counters `getStatsManager().getStats()` returns. */
export interface StatsUpdateEvent {
    /** The event's name. */
    type: "stats-update";
    /** How many graph updates have run since the counters were last reset. */
    totalUpdates: number;
    /** The counters as they stand now. */
    stats: ReturnType<StatsManager["getStats"]>;
}

/**
 * The input manager's own bookkeeping, ELEMENT-INTERNAL: listed in `INTERNAL_EVENT_TYPES`,
 * so it never reaches the DOM. `input-initialized` carries the live input manager, and the
 * recording and playback events answer calls whose callers already hold the outcome.
 */
export interface InputBookkeepingEvent {
    /** The event's name. */
    type:
        | "input-initialized"
        | "input-config-updated"
        | "input-pointer-lock-changed"
        | "input-recording-started"
        | "input-recording-stopped"
        | "input-playback-completed";
    /** What the input manager attached to the event; element-internal, so no shape is promised. */
    [key: string]: unknown;
}

/**
 * Emitted when the canvas's drawing size changes: the element's box was resized, or the browser's
 * zoom or the screen's pixel density changed. Anything worked out from `getCanvasSize()` -- an
 * image size, whether `canCaptureScreenshot` allows it -- is out of date; read it again.
 * @since 3.66.0
 */
export interface CanvasResizedEvent {
    /** The event's name. */
    type: "canvas-resized";
    /** The new width in device pixels. */
    width: number;
    /** The new height in device pixels. */
    height: number;
}

/**
 * Emitted when whether motion is reduced changes: `setReducedMotion` was called with a different
 * answer, or, under `"auto"`, the platform's `prefers-reduced-motion` changed. Read
 * `isMotionReduced()` for the answer at any time.
 * @since 3.58.0
 */
export interface ReducedMotionChangedEvent {
    /** The event's name. */
    type: "reduced-motion-changed";
    /** Whether motion is reduced now. */
    reduced: boolean;
}

/**
 * Emitted while `captureAnimation` records: how far the recording has got, from 0 to 100. A tour
 * recording follows the tour's own clock, so it reaches 100 only with the tour.
 * @since 3.58.0
 */
export interface AnimationProgressEvent {
    /** The event's name. */
    type: "animation-progress";
    /** How far the recording has got, from 0 to 100. */
    progress: number;
}

/**
 * Emitted while a tour plays or records, on each stop or phase change (never on a timer): the
 * flight to a stop (`"flight"`, absent for a zero-length flight), the hold there (`"hold"`), or a
 * pause stop's wait where the camera is (`"pause"`, one event per pause).
 * @since 3.58.0
 */
export interface TourProgressEvent {
    /** The event's name. */
    type: "tour-progress";
    /** The saved tour's name, or null for a tour given inline. */
    tour: string | null;
    /** The 0-based stop. */
    stop: number;
    /** How many stops the tour has. */
    stops: number;
    /**
     * The saved view this stop flies to, as the tour was when it started playing (an edit while it
     * plays does not change it); absent for a stop given as a camera state and for a pause.
     */
    view?: string;
    /** The flight to the stop, the hold there, or a pause stop's wait. */
    phase: "flight" | "hold" | "pause";
}

/**
 * Emitted once when a tour ends, however it ended; `playTour` resolves with the same reason.
 * @since 3.58.0
 */
export interface TourEndedEvent {
    /** The event's name. */
    type: "tour-ended";
    /** The saved tour's name, or null for a tour given inline. */
    tour: string | null;
    /** Why the tour ended. */
    reason: TourEndReason;
}

/**
 * Emitted when anything `planTour` or `viewProblem` reads may have changed: the saved views, their
 * order or the tours, the 2D/3D dimension, an XR session starting or ending, or a camera view
 * being registered. An editor showing tour lengths or broken stops plans again on it alone.
 * @since 3.58.0
 */
export interface ViewsChangedEvent {
    /** The event's name. */
    type: "views-changed";
}

/** Emitted when user input on the canvas is switched on or off, by `setInputEnabled`. */
export interface InputEnabledChangedEvent {
    /** The event's name. */
    type: "input-enabled-changed";
    /** Whether the canvas now takes user input. */
    enabled: boolean;
}

/** Emitted when a VR or AR session has started and the graph is drawing into it. */
export interface XRSessionStartedEvent {
    /** The event's name. */
    type: "xr-session-started";
    /** Which kind of session: `"vr"` or `"ar"`, as `setViewMode` names them. */
    mode: "vr" | "ar";
    /** The reference space the configuration asked for (`xr.vr` or `xr.ar` `referenceSpaceType`). */
    requestedReferenceSpace: "local" | "local-floor" | "bounded-floor" | "unbounded";
    /**
     * The reference space the device granted: the requested one, or the first fallback it accepted
     * (`local-floor`, then `local`), or `"viewer"` when it refused all of them.
     */
    referenceSpace: "local" | "local-floor" | "bounded-floor" | "unbounded" | "viewer";
}

/** Emitted when a VR or AR session has ended and the graph is back in its 3D view. */
export interface XRSessionEndedEvent {
    /** The event's name. */
    type: "xr-session-ended";
    /** Which kind of session ended: `"vr"` or `"ar"`. */
    mode: "vr" | "ar";
    /**
     * `"exit"` when the element left the session (`setViewMode("3d")`, `exitXR()`), `"device"`
     * when the headset or browser ended it (the system button, taking the headset off).
     */
    cause: "exit" | "device";
}

/** Emitted when the reader presses an item of the in-headset menu (`xr.menu`). */
export interface XRMenuSelectEvent {
    /** The event's name. */
    type: "xr-menu-select";
    /** The pressed item's `id`. */
    id: string;
}

// Selection events
/**
 * Emitted for each pointer press, move and release on the canvas while input is enabled.
 *
 * Only the position is carried, not the button or the pointer id.
 */
export interface InputPointerEvent {
    /** The event's name. */
    type: "input:pointer-down" | "input:pointer-move" | "input:pointer-up";
    /** The DOM event's `clientX`. */
    x: number;
    /** The DOM event's `clientY`. */
    y: number;
}

/** Emitted for each wheel turn over the canvas while input is enabled. */
export interface InputWheelEvent {
    /** The event's name. */
    type: "input:wheel";
    /** The DOM event's `deltaX`. */
    deltaX: number;
    /** The DOM event's `deltaY`. */
    deltaY: number;
    /** The DOM event's `deltaZ`. */
    deltaZ: number;
    /** The DOM `WheelEvent.deltaMode`: 0 pixels, 1 lines, 2 pages. */
    deltaMode: number;
}

/** Emitted when touches start or move on the canvas while input is enabled. */
export interface InputTouchEvent {
    /** The event's name. */
    type: "input:touch-start" | "input:touch-move";
    /** One position per touch point: the touch's `clientX` and `clientY`. */
    array: {
        /** The touch's `clientX`. */
        x: number;
        /** The touch's `clientY`. */
        y: number;
    }[];
}

/** Emitted when touches end on the canvas while input is enabled. */
export interface InputTouchEndEvent {
    /** The event's name. */
    type: "input:touch-end";
    /** One entry per touch that ended, holding its touch id. */
    array: {
        /** The touch's id. */
        value: number;
    }[];
}

/** Emitted for each key press and release on the canvas while input is enabled. */
export interface InputKeyEvent {
    /** The event's name. */
    type: "input:key-down" | "input:key-up";
    /** The DOM event's `key`. */
    key: string;
    /** The DOM event's `code`. */
    code: string;
    /** Whether Ctrl was held. */
    ctrlKey: boolean;
    /** Whether Shift was held. */
    shiftKey: boolean;
    /** Whether Alt was held. */
    altKey: boolean;
    /** Whether Meta (Cmd on macOS) was held. */
    metaKey: boolean;
}

/**
 * Emitted for the undo, redo and select-all keyboard shortcuts on the canvas while input is enabled.
 *
 * Undo is Ctrl+Z, redo Ctrl+Shift+Z or Ctrl+Y, select-all Ctrl+A; Cmd replaces Ctrl on macOS.
 */
export interface InputShortcutEvent {
    /** The event's name. */
    type: "input:undo" | "input:redo" | "input:select-all";
}

/** Emitted when the selected node changed. */
export interface SelectionChangedEvent {
    /** The event's name. */
    type: "selection-changed";
    /** The node selected before, or null. */
    previousNode: Node | null;
    /** The node selected now, or null. */
    currentNode: Node | null;
    /** The id of the node selected before, or null. */
    previousNodeId: string | number | null;
    /** The id of the node selected now, or null. */
    currentNodeId: string | number | null;
}

/** Every event about one node. */
export type NodeEvent =
    NodeGenericEvent | NodeAddEvent | NodeClickEvent | NodeHoverEvent | NodeDragStartEvent | NodeDragEndEvent;

/** Emitted before and after a node is repainted. Element-internal; not forwarded to the DOM as a node event. */
export interface NodeGenericEvent {
    /** The event's name. */
    type: "node-update-after" | "node-update-before";
    /** The node. */
    node: Node;
}

/** Emitted before a node is added. */
export interface NodeAddEvent {
    /** The event's name. */
    type: "node-add-before";
    /** The new node's id. */
    nodeId: NodeIdType;
    /** The node's record data. */
    metadata: object;
}

/**
 * Emitted when a node is clicked.
 * @since 1.5.0
 */
export interface NodeClickEvent {
    /** The event's name. */
    type: "node-click";
    /** The node clicked. */
    node: Node;
    /** The node's record data. */
    data: Record<string, unknown>;
    /** The DOM pointer event of the click. */
    event: PointerEvent;
}

/**
 * Emitted when the pointer enters a node (hover start).
 * @since 1.5.0
 */
export interface NodeHoverEvent {
    /** The event's name. */
    type: "node-hover";
    /**
     * The node under the pointer's render object, when it has one. A row the `"batched"` path draws with no `Node` is
     * hovered without one, so read {@link NodeHoverEvent.nodeId}.
     */
    node?: Node;
    /**
     * The id of the node under the pointer.
     * @since 3.65.0
     */
    nodeId: NodeIdType;
    /** The node's record data. */
    data: Record<string, unknown>;
}

/**
 * Emitted when a node drag operation starts.
 * @since 1.5.0
 */
export interface NodeDragStartEvent {
    /** The event's name. */
    type: "node-drag-start";
    /** The node being dragged. */
    node: Node;
    /** Where the node is in world space. */
    position: {
        /** The x coordinate. */
        x: number;
        /** The y coordinate. */
        y: number;
        /** The z coordinate. */
        z: number;
    };
    /** Whether this node was already pinned when the drag began. */
    pinned: boolean;
}

/**
 * Emitted when a node drag operation ends.
 * @since 1.5.0
 */
export interface NodeDragEndEvent {
    /** The event's name. */
    type: "node-drag-end";
    /** The node that was dragged. */
    node: Node;
    /** Where the node is in world space. */
    position: {
        /** The x coordinate. */
        x: number;
        /** The y coordinate. */
        y: number;
        /** The z coordinate. */
        z: number;
    };
    /** Whether the node is pinned now the drag has finished, which `pinOnDrag` decides. */
    pinned: boolean;
}

/**
 * What a `graphty-node-click`, `graphty-node-hover`, `graphty-node-drag-start` or
 * `graphty-node-drag-end` DOM event carries.
 *
 * It is NOT the internal node event. The internal one carries a live `Node` -- a Babylon mesh, a
 * material and a scene -- and a `CustomEvent` detail crosses to listeners that may structure-clone
 * it or post it to a worker, where a live handle either throws on the way out or hands a listener
 * something the renderer is about to dispose. So the detail carries the node's ID, and a consumer
 * that wants the record looks it up. This is the same rule the selection and run mirrors follow.
 */
export interface NodeEventDetail {
    /** The node the pointer was on, as `session.data.node()` takes it. */
    nodeId: NodeIdType;
    /** The node's own record data, as the importer supplied it. Absent on the drag events. */
    data?: Record<string, unknown>;
    /** Where the node is in world space. Present on the drag events only. */
    position?: {
        /** The x coordinate. */
        x: number;
        /** The y coordinate. */
        y: number;
        /** The z coordinate. */
        z: number;
    };
    /**
     * Whether the node is pinned. On `graphty-node-drag-start` this is the pin as it was when the
     * drag began; on `graphty-node-drag-end` it is the pin after `pinOnDrag` has acted.
     */
    pinned?: boolean;
    /** Which pointer button produced a click, in the DOM's own numbering. */
    button?: number;
    /** The modifier keys held during a click, for a consumer distinguishing shift-click. */
    modifiers?: {
        /** Whether Shift was held. */
        shift: boolean;
        /** Whether Ctrl was held. */
        ctrl: boolean;
        /** Whether Alt was held. */
        alt: boolean;
        /** Whether Meta (Cmd on macOS) was held. */
        meta: boolean;
    };
    /**
     * The words the node's tooltip draws, on `graphty-node-hover` only, and only when a style
     * layer gave the node a tooltip (`node.tooltip`). A consumer that draws its own tooltip in
     * HTML reads the resolved words here rather than resolving the style stack itself.
     * @since 3.22.0
     */
    tooltip?: string;
}

/** The DOM event name one internal node event is mirrored under. */
export const NODE_EVENT_DOM_NAMES: Readonly<Record<string, string>> = {
    "node-click": "graphty-node-click",
    "node-hover": "graphty-node-hover",
    "node-drag-start": "graphty-node-drag-start",
    "node-drag-end": "graphty-node-drag-end",
};

/**
 * Reduce one internal node event to a detail that can leave the element.
 * @param event - the internal node event about to be mirrored
 * @returns the detail, or null for an internal node event that does not go to the DOM
 */
export function nodeEventDetail(event: NodeEvent): NodeEventDetail | null {
    switch (event.type) {
        case "node-click":
            return {
                nodeId: event.node.id,
                data: event.data,
                button: event.event.button,
                modifiers: {
                    shift: event.event.shiftKey,
                    ctrl: event.event.ctrlKey,
                    alt: event.event.altKey,
                    meta: event.event.metaKey,
                },
            };
        case "node-hover": {
            const tooltip = event.node?.tooltipText;
            return { nodeId: event.nodeId, data: event.data, ...(tooltip === undefined ? {} : { tooltip }) };
        }
        case "node-drag-start":
        case "node-drag-end":
            return { nodeId: event.node.id, position: event.position, pinned: event.pinned };
        default:
            // node-add-before, node-update-before and node-update-after are the element's own
            // update pipeline. They fire once per node per repaint and carry render objects, so
            // they stay inside.
            return null;
    }
}

// edge events
// Edge hover and click are read from the element's own edge picking, on both render paths, and their
// details are serializable (an id, the words, the button and keys), never a live `Edge`, so they can
// leave the element.
/** Every event about one edge. */
export type EdgeEvent = EdgeGenericEvent | EdgeAddEvent | EdgeHoverEvent | EdgeClickEvent;

/**
 * Emitted when an edge is clicked, on both render paths, after the click has selected it. Mirrored
 * to the DOM as `graphty-edge-click` with an {@link EdgeEventDetail}. A consumer reads the edge's
 * other data with `session.data.edge(edgeId)`.
 * @since 3.40.0
 */
export interface EdgeClickEvent {
    /** The event's name. */
    type: "edge-click";
    /** The edge clicked. */
    edgeId: EdgeId;
    /** The node the edge leaves. */
    source: NodeId;
    /** The node the edge enters. */
    target: NodeId;
    /** Which pointer button made the click, in the DOM's own numbering. */
    button: number;
    /** The modifier keys held during the click. */
    modifiers: {
        /** Whether Shift was held. */
        shift: boolean;
        /** Whether Ctrl was held. */
        ctrl: boolean;
        /** Whether Alt was held. */
        alt: boolean;
        /** Whether Meta was held. */
        meta: boolean;
    };
}

/**
 * Emitted when the pointer moves onto an edge, on both render paths. Mirrored to the DOM as
 * `graphty-edge-hover` with an {@link EdgeEventDetail}.
 * @since 3.40.0
 */
export interface EdgeHoverEvent {
    /** The event's name. */
    type: "edge-hover";
    /** The edge the pointer is over. */
    edgeId: EdgeId;
    /** The words the edge's tooltip draws, when a style layer gave it one (`edge.tooltip`). */
    tooltip?: string;
}

/**
 * What a `graphty-edge-hover` or `graphty-edge-click` DOM event carries: the edge's id; on a hover,
 * its tooltip's words when a style layer gave it one (a consumer that draws its own tooltip in HTML
 * reads the words here); on a click, its two ends, the button and the modifier keys.
 * @since 3.40.0
 */
export interface EdgeEventDetail {
    /** The edge the pointer is over or clicked. */
    edgeId: EdgeId;
    /** The words the edge's tooltip draws, only when a style layer gave it one (`edge.tooltip`). */
    tooltip?: string;
    /** The node the edge leaves. Present on a click only. */
    source?: NodeId;
    /** The node the edge enters. Present on a click only. */
    target?: NodeId;
    /** Which pointer button made a click, in the DOM's own numbering. Present on a click only. */
    button?: number;
    /** The modifier keys held during a click. Present on a click only. */
    modifiers?: EdgeClickEvent["modifiers"];
}

/** Emitted before and after an edge is repainted. */
export interface EdgeGenericEvent {
    /** The event's name. */
    type: "edge-update-after" | "edge-update-before";
    /** The edge. */
    edge: Edge;
}

/** Emitted before an edge is added. */
export interface EdgeAddEvent {
    /** The event's name. */
    type: "edge-add-before";
    /** The id of the node the edge starts at. */
    srcNodeId: NodeIdType;
    /** The id of the node the edge ends at. */
    dstNodeId: NodeIdType;
    /** The edge's record data. */
    metadata: object;
}

/**
 * Every event the AI assistant emits. OPEN UNION: events may be added in a minor release, so a
 * `switch` over `type` needs a `default`; a listener subscribed by name never receives one it
 * did not ask for.
 */
export type AiEvent =
    | AiStatusChangeEvent
    | AiCommandStartEvent
    | AiCommandCompleteEvent
    | AiCommandErrorEvent
    | AiCommandCanceledEvent
    | AiStreamChunkEvent
    | AiStreamToolCallEvent
    | AiStreamToolResultEvent
    | AiVoiceStartEvent
    | AiVoiceTranscriptEvent
    | AiVoiceEndEvent
    | AiVoiceLevelEvent
    | AiVoiceSupportChangeEvent
    | AiSpeechStartEvent
    | AiSpeechEndEvent
    | AiApprovalRequestedEvent
    | AiExportReadyEvent
    | AiConversationChangedEvent
    | AiPendingResolvedEvent
    | AiQuestionAskedEvent
    | AiAgentStartEvent
    | AiAgentEndEvent
    | AiHostedToolResultEvent
    | AiCapabilityUnavailableEvent;

/** Main event for UI binding - single source of truth for AI status */
export interface AiStatusChangeEvent {
    /** The event's name. */
    type: "ai-status-change";
    /** The assistant's status now. */
    status: AiStatus;
}

/** Emitted when an AI command starts processing */
export interface AiCommandStartEvent {
    /** The event's name. */
    type: "ai-command-start";
    /** The command's text. */
    input: string;
    /** When it started, in milliseconds since the epoch. */
    timestamp: number;
}

/** Emitted when an AI command completes successfully */
export interface AiCommandCompleteEvent {
    /** The event's name. */
    type: "ai-command-complete";
    /** The command's result. */
    result: CommandResult;
    /** How long it took, in milliseconds. */
    duration: number;
}

/** Emitted when an AI command encounters an error */
export interface AiCommandErrorEvent {
    /** The event's name. */
    type: "ai-command-error";
    /** The failure. */
    error: Error;
    /** Why it failed, as the result the command resolves with carries it (`ExecutionResult.code`). */
    code: AiResultCode;
    /** The command's text. */
    input: string;
    /** Whether running it again unchanged could succeed. */
    canRetry: boolean;
}

/** Emitted when an AI command is canceled */
export interface AiCommandCanceledEvent {
    /** The event's name. */
    type: "ai-command-canceled";
    /** The command's text. */
    input: string;
    /** Whether the reader canceled it or it ran out of time. */
    reason: "user" | "timeout";
}

/**
 * Emitted once for each piece of text the provider streams, not throttled.
 *
 * OpenAI and Anthropic stream in small pieces, so one answer can send many.
 */
export interface AiStreamChunkEvent {
    /** The event's name. */
    type: "ai-stream-chunk";
    /** The piece of text that just arrived. */
    text: string;
    /** The message's text so far, every turn of it. */
    accumulated: string;
}

/** Emitted when the LLM makes a tool call */
interface AiStreamToolCallEvent {
    /** The event's name. */
    type: "ai-stream-tool-call";
    /** The tool called. */
    name: string;
    /** The arguments the model passed. */
    params: unknown;
}

/** Emitted when a tool call completes */
export interface AiStreamToolResultEvent {
    /** The event's name. */
    type: "ai-stream-tool-result";
    /** The tool that ran. */
    name: string;
    /** What it returned. */
    result: unknown;
    /** Whether it succeeded. */
    success: boolean;
}

/** Emitted when voice input starts */
export interface AiVoiceStartEvent {
    /** The event's name. */
    type: "ai-voice-start";
    /**
     * How the press reaches the model, when `AiVoiceOptions.mode` is set: `"live"`, or `"turns"`.
     * Live asked for but run turn by turn carries `code` and `params`.
     */
    mode?: AiVoiceConversationMode;
    /** Why a press asked to be live runs turn by turn: `AI_VOICE_UNAVAILABLE`. */
    code?: AiResultCode;
    /** The facts behind `code` (`{ path: "input", reason }`). */
    params?: AiResultParams;
}

/** Emitted when voice transcript is available */
export interface AiVoiceTranscriptEvent {
    /** The event's name. */
    type: "ai-voice-transcript";
    /** The words recognized so far. */
    transcript: string;
    /** Whether this is the press's final transcript. */
    isFinal: boolean;
    /**
     * What the reader pointed at during the press, on a press's final transcript under
     * `AiVoiceOptions.review`, to pass on as `aiCommand(transcript, { via: "voice", pointing })`.
     */
    pointing?: AiPointing;
}

/**
 * The assistant held a batch of its changes for the reader's approval: it was large, slow,
 * replaced the graph, could not be undone or fetched a URL the reader did not give. Nothing it
 * asked for has happened. Answer with `resolveAiApproval(request.id, { approve })`; the id expires
 * at the reader's next message. A host that listens for none of these never runs a held batch.
 */
export interface AiApprovalRequestedEvent {
    /** The event's name. */
    type: "ai-approval-requested";
    /** What the reader is asked to approve. */
    request: AiApprovalRequest;
    /**
     * True when the request was made earlier and is asked again: the assistant reopened a saved
     * conversation still waiting on it (after a reload, in a new element). Draw it as any other.
     */
    replayed: boolean;
}

/** What the assistant asks the reader to approve. */
export interface AiApprovalRequest {
    /** The single-use id `resolveAiApproval` takes. */
    readonly id: string;
    /**
     * Why it was held; `"policy"` when the host's approval policy asked, `"plan"` for a hand-off
     * to a helper while `confirmPlans` is set, `"web-content"` for a change asked for while the
     * message holds web content, `"paid"` for a call the provider bills (a generated picture). OPEN
     * UNION.
     */
    readonly gate:
        | "slow"
        | "large"
        | "replaces"
        | "irreversible"
        | "network"
        | "policy"
        | "plan"
        | "web-content"
        | "paid"
        | (string & {}); // the open-union idiom
    /** The tool calls held, as the model made them. */
    readonly calls: readonly {
        /** The tool the model called. */
        readonly tool: string;
        /** The arguments the model passed it. */
        readonly arguments: Readonly<Record<string, unknown>>;
    }[];
    /** What the reader is shown before approving; empty for a `"policy"` hold. */
    readonly preview: AiApprovalPreview;
    /** The saved conversation it belongs to, when the assistant keeps `history`. */
    readonly conversationId?: string;
    /** The conversation message whose calls are held. */
    readonly messageId?: string;
    /** When it was held, as an ISO 8601 time. */
    readonly createdAt?: string;
    /** The helper (`AiAgentRole.name`) whose calls are held, when a helper made them. */
    readonly agent?: string;
}

/**
 * The model asked the reader a question with a few choices, and the message waits for the answer
 * (the command resolved `AI_QUESTION_ASKED`). Draw the question and its choices; answer with
 * `answerAiQuestion(request.id, choice)`, by the choice's value. Only with `questions: true`.
 */
export interface AiQuestionAskedEvent {
    /** The event's name. */
    type: "ai-question-asked";
    /** What the reader is asked. */
    request: AiQuestionRequest;
    /** True when the question was asked earlier and is asked again, as for an approval. */
    replayed: boolean;
}

/** A question the model asks the reader. */
export interface AiQuestionRequest {
    /** The single-use id `answerAiQuestion` takes. */
    readonly id: string;
    /** The question, as the model wrote it, in the reader's language. */
    readonly question: string;
    /** The answers the reader may give, as the model wrote them: two to ten. */
    readonly choices: readonly string[];
    /** Whether the reader may pick more than one. */
    readonly multiple: boolean;
    /** The saved conversation it belongs to, when the assistant keeps `history`. */
    readonly conversationId?: string;
    /** The conversation message that asked. */
    readonly messageId?: string;
    /** When it was asked, as an ISO 8601 time. */
    readonly createdAt?: string;
}

/** The assistant handed a task to a helper (`AiAgentRole`), which starts on it. */
export interface AiAgentStartEvent {
    /** The event's name. */
    type: "ai-agent-start";
    /** The helper's name. */
    agent: string;
    /** The task it was handed, as the main model or the plan wrote it. */
    task: string;
    /**
     * The helpers before it in a sequence or a plan, and how each ended: it was told their answers
     * beside its task. Absent when there were none.
     */
    after?: readonly {
        /** The earlier helper's name. */
        readonly agent: string;
        /** How it ended. */
        readonly code: AiResultCode;
    }[];
}

/** A helper finished its task. */
export interface AiAgentEndEvent {
    /** The event's name. */
    type: "ai-agent-end";
    /** The helper's name. */
    agent: string;
    /** How it ended, as an AI command's result code. */
    code: AiResultCode;
    /** The facts behind `code`. */
    params: AiResultParams;
    /** The tokens the helper used. */
    usage: AiTokenUsage;
}

/**
 * A tool the provider ran for the assistant (a web search, reading a web page) finished, or a
 * helper that had it answered without using it. Draw its sources as text or as links, http and
 * https only.
 */
export interface AiHostedToolResultEvent {
    /** The event's name. */
    type: "ai-hosted-tool-result";
    /** The tool. */
    tool: AiHostedToolId;
    /**
     * `"done"`; `"result-unavailable"` when the provider ran it but its results did not come back;
     * `"not-used"` when the helper offered it answered without running it (from the model's own
     * knowledge), so there are no sources.
     */
    status: "done" | "result-unavailable" | "not-used";
    /** The pages it read or found, in the provider's order. */
    sources: readonly AiSource[];
}

/**
 * A tool the configuration asked for (`AiToolOptions`) cannot be used with this provider and
 * model, so it is left out of every turn; emitted once each time the assistant is enabled.
 */
export interface AiCapabilityUnavailableEvent {
    /** The event's name. */
    type: "ai-capability-unavailable";
    /** The tool. */
    tool: AiHostedToolId;
    /** Why: `AI_HOSTED_TOOL_UNSUPPORTED`. */
    code: AiResultCode;
    /** The facts behind `code`: `{ provider, model, tool }`. */
    params: AiResultParams;
}

/**
 * Something the assistant waited on the reader for ended: an approval was answered, superseded
 * by a new message or a new conversation (`AI_APPROVAL_STALE` with `reason: "superseded"`),
 * canceled (`AI_CANCELED`) or undone (`AI_UNDONE`). Remove what was drawn for it.
 */
export interface AiPendingResolvedEvent {
    /** The event's name. */
    type: "ai-pending-resolved";
    /** The request's id, as `ai-approval-requested` or `ai-question-asked` gave it. */
    id: string;
    /** What was waiting. OPEN UNION. */
    kind: "approval" | "question" | (string & {}); // the open-union idiom
    /**
     * How it ended: `AI_COMPLETED` (approved), `AI_APPROVAL_DENIED`, `AI_APPROVAL_STALE`,
     * `AI_CANCELED` or `AI_UNDONE`.
     */
    code: AiResultCode;
    /**
     * The facts behind `code` (`reason` for a stale request). `reason: "disposed"`: the assistant
     * went (`disableAiControl`, or a new `enableAiControl`); the request stays saved, and the next
     * assistant on its conversation asks it again.
     */
    params: AiResultParams;
}

/**
 * What a held change would do, for the reader to judge. Each gate sets the fields it measured:
 * `large` the counts and the first affected nodes, `slow` the algorithm and its seconds, `replaces`
 * and `network` what an import or a clear would replace and from where, `irreversible` the run it
 * would cancel. OPEN: fields may be added in a minor release.
 */
export interface AiApprovalPreview {
    /** Nodes the message would remove in all; a `"replaces"` hold sets it when it removes the graph and loads nothing. */
    readonly removeNodes?: number;
    /** Edges the message would remove in all. */
    readonly removeEdges?: number;
    /** Attribute values the message would change in all. */
    readonly changedValues?: number;
    /** The first nodes it would change, at most ten, with their labels. */
    readonly ids?: readonly {
        /** The node's id. */
        readonly id: string;
        /** The node's label. */
        readonly label: string;
    }[];
    /** The algorithm a slow run or a cancel names, by its catalog key. */
    readonly algorithm?: string;
    /** How long a slow run is estimated to take, or `"unbounded"`. */
    readonly seconds?: number | "unbounded";
    /** The run's cost class (`"linear"`, `"iterative"`, ...). */
    readonly costClass?: string;
    /** The run a cancel would stop. */
    readonly run?: string;
    /** Nodes the graph holds, which a replacing import or a clear discards. */
    readonly nodes?: number;
    /** Edges the graph holds, which a clear discards. */
    readonly edges?: number;
    /** How an import treats the graph there: `"merge"` or `"replace"`. */
    readonly mode?: "merge" | "replace";
    /** The URL an import would fetch, which the reader did not give. */
    readonly url?: string;
    /** The provider a `"paid"` call is billed by (`AiProviderId`). */
    readonly provider?: string;
    /** The model a `"paid"` call runs (an `AI_IMAGE_MODELS` id). */
    readonly model?: string;
    /** What a `"paid"` call is expected to cost, in US dollars (`AiImageModelDescriptor.costUsd`). */
    readonly costUsd?: number;
    /**
     * Every element a `large` change would touch, for `session.selection.peek(target)`, where `ids`
     * stops at ten. Under the generated tools.
     */
    readonly target?: AiTarget;
}

/**
 * The assistant exported the graph or captured a picture or a video: the document is handed to
 * the application, which saves or shows it. The model receives only its size.
 */
export interface AiExportReadyEvent {
    /** The event's name. */
    type: "ai-export-ready";
    /** The format: a graph format's id (`graphml`), or a picture's or a video's (`png`, `webm`). */
    format: FormatId;
    /** The document: text for a graph format, a `Blob` for a picture or a video. */
    data: string | Blob;
    /** What the format could not carry, as coded facts. */
    losses: readonly ExportLoss[];
}

/**
 * The open conversation changed: it was saved, reopened, switched to, started anew
 * (`newAiConversation`, `clearAiHistory`) or changed by another tab, or its store failed. Read it
 * again with `getAiConversation()`. Only with `history` set.
 */
export interface AiConversationChangedEvent {
    /** The event's name. */
    type: "ai-conversation-changed";
    /** The open conversation's id. */
    conversationId: string;
    /**
     * Set when the store failed: `AI_STORAGE_FAILED` (a write failed; the conversation carries on
     * in memory) or `AI_HISTORY_UNAVAILABLE` (the browser's storage could not open).
     */
    code?: AiResultCode;
    /** The facts behind `code`. */
    params?: AiResultParams;
}

/** Emitted when voice input ends */
export interface AiVoiceEndEvent {
    /** The event's name. */
    type: "ai-voice-end";
    /** Whether the reader stopped it, it ran out of time, or it failed. */
    reason: "user" | "timeout" | "error";
    /**
     * How a press of `aiTalk` ended: `AI_COMPLETED`, `AI_CANCELED`, `AI_VOICE_UNAVAILABLE`,
     * `AI_NOT_ENABLED`, `AI_FAILED` (the voice code would not load) or a provider's failure code
     * from transcription (`AI_PROVIDER_ERROR`, `AI_KEY_REJECTED`, ...). Absent for `startVoiceInput`.
     */
    code?: AiResultCode;
    /** The facts behind `code` (`{ path, reason }` for `AI_VOICE_UNAVAILABLE`). */
    params?: AiResultParams;
}

/** How loud the microphone is while talk is held, at most once per animation frame. */
export interface AiVoiceLevelEvent {
    /** The event's name. */
    type: "ai-voice-level";
    /** From 0 (silence) to 1. */
    level: number;
}

/**
 * How speech would be carried changed since `getAiVoiceSupport()` last said: the assistant was
 * enabled, enabled again or disabled, a press asked for the microphone or learned whether the
 * browser recognizes speech, a key was set, an immersive session began or ended. Redraw what
 * depends on it from `support`.
 */
export interface AiVoiceSupportChangeEvent {
    /** The event's name. */
    type: "ai-voice-support-change";
    /** Both directions now, as `getAiVoiceSupport()` returns them. */
    support: AiVoiceSupport;
}

/** The assistant started speaking an answer. */
export interface AiSpeechStartEvent {
    /** The event's name. */
    type: "ai-speech-start";
}

/** The assistant stopped speaking. */
export interface AiSpeechEndEvent {
    /** The event's name. */
    type: "ai-speech-end";
    /**
     * Why: `AI_COMPLETED` (it finished), `AI_CANCELED` (talk or `stopAiSpeech()` cut it off),
     * `AI_VOICE_UNAVAILABLE` or a provider's failure code.
     */
    code: AiResultCode;
    /** The facts behind `code`. */
    params: AiResultParams;
}
