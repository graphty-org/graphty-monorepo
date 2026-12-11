/**
 * @file The session: a graph with no view attached.
 *
 * This is the object the rest of the element's model hangs off. It holds the graph data, the
 * coordinates, the style layers, the status, the catalog, the configuration and what the
 * machine can do, and it holds none of the things two synchronized views of one dataset would
 * disagree about -- no camera, no canvas, no scene.
 *
 * Nothing here, and nothing it imports, reaches Babylon.js, Lit or the DOM. That is checkable
 * rather than aspirational: `test/packaging/node-safe-entries.test.ts` resolves the `./session`
 * entry point's import graph and fails if a renderer appears in it.
 */

import { directedness, edgeIsDirected, type GraphSnapshot, INVALID_INDEX, type U32 } from "@graphty/graph-format";

import {
    ACCELERATION_POLICY_DEFAULT,
    AccelerationController,
    type AccelerationPolicy,
    type CalibrationRecord,
    type GraphAccelerator,
    type XrCapability,
} from "../acceleration";
import { readNodeColumns, sessionColumns } from "../algorithms/input/columns";
import { shareInputs } from "../algorithms/input/ScopedInput";
import { YIELD_BUDGET_MS } from "../algorithms/results/types";
import type { Tour } from "../camera/tour";
import type { CameraState } from "../camera/types";
import type { CameraGestureKind } from "../cameras/gestureEnd";
import { arrangedDimension, LAYOUT_CATALOG, LAYOUT_DESCRIPTORS } from "../catalog/layouts";
import { readingOfScope } from "../catalog/sets/parse";
import type {
    EdgeId,
    EdgeMember,
    EdgeReading,
    ElementState,
    LayerId,
    LayerSpec,
    LayoutId,
    NodeId,
    Path,
    Query,
    ResultItem,
    RuleTree,
    RunId,
    Scope,
    ScopeInput,
    SetId,
    SourceKey,
} from "../catalog/types";
import { DataConfig } from "../config/DataConfig";
import { backgroundColorOf, DEFAULT_SELECTION_STYLE, type GraphSelectionStyleConfig } from "../config/GraphStyle";
import { createEdgeCounter, EDGE_ID_COLUMN, edgeCounterOf, edgeIdOf, pairsOrdered } from "../data/edgeIdentity";
import { GraphStore, type Renumbering } from "../data/GraphStore";
import { containersOf, GROUPS_VALUE, groupsOf } from "../data/groups";
import { readonlyPositions } from "../data/lane";
import { otherIdSpelling, rowOfEitherSpelling } from "../data/nodeIdSpelling";
import type { ElementPositions } from "../data/positions";
import type { LoadReport } from "../data/report";
import { GraphtyError, isGraphtyError } from "../errors";
import { type EnabledFeatures, pageDefaultFeatures, resolveFeatures } from "../features/resolve";
import { graphvizAvailability } from "../layout/graphviz/availability";
import { GRAPHVIZ_PACKAGE } from "../layout/graphviz/engines";
import { GraphtyLogger } from "../logging/GraphtyLogger";
import { pushAll } from "../utils/pushAll";
import { eachAdjacentArc } from "./adjacency";
import { type AssetsApiInternal, createAssetsApi } from "./assets/AssetsApi";
import { dataRevisionOf, type InputCounters, inputCountersOf } from "./attributes";
import { createSessionCatalog, SESSION_CATALOG_TABLES } from "./catalog";
import { DEFINITIONS } from "./commands";
import { readProjectConfig } from "./commands/config";
import { type DataMutation, declarationKey, REQUESTED_LAYOUT_VALUE, type RequestedLayoutValue } from "./commands/data";
import { DEFAULT_LAYOUT } from "./commands/layout";
import { loadNamedShaders } from "./commands/shaderCopies";
import { edgeAddsOf, freshEdgeIds, removeAndPatch, reportOfBuild } from "./commands/source-steps";
import { holdStartingCameras, SAVED_VIEW_PARTS, unknownView, writeStartingViews } from "./commands/view";
import { hidesUnpainted } from "./configKeys";
import {
    calibrateOnce,
    type CostEstimate,
    currentCalibration,
    DEFAULT_COST_GATE_LIMITS,
    type MachineCalibration,
} from "./cost";
import { headlessDataService, SessionData, sliceRecords } from "./data";
import {
    dispatcherOf,
    registerDispatcher,
    registerSessionData,
    registerSessionPlacement,
    registerSessionRuns,
} from "./dispatchers";
import { edgeAttributeOf } from "./edgeAttribute";
import { FILES_API, type FilesApi } from "./files/kindOf";
import { createGroupsApi, type GroupsApi, RESTORE } from "./groups";
import { createJournal, type JournalApi } from "./journal";
import { type LayoutRecommendation, recommendLayout } from "./layout";
import { LayoutRunner } from "./layoutRunner";
import { type DefaultableLimits, RenderLimits } from "./limits";
import { loadLineOf } from "./loadLine";
import { createNetworkApi, type NetworkApiInternal } from "./network";
import { whenIdle } from "./nextTask";
import { createNoteFacts } from "./notes/countIndex";
import { createNotesApi } from "./notes/NotesApi";
import { isNotePath, noteFieldOf } from "./notes/paths";
import { noteMembers } from "./notes/select";
import { boundTargets, edgeRowsOf } from "./notes/status";
import type { NoteId, NotesApi } from "./notes/types";
import {
    type AlgorithmRunCommand,
    estimateCommand,
    locationColumns,
    type Plan,
    planCommand,
    type PlanningContext,
    type SessionCommand,
} from "./planning";

export { dispatcherOf, sessionDataOf, sessionRunsOf } from "./dispatchers";
import { ANNOTATIONS_VALUE, type DrawnAnnotation, type DrawnAnnotations, drawnAnnotationsOf } from "./annotations";
import { createFontsApi, type FontsApi, syncFontFaces } from "./fonts";
import { graphsOf, type SessionGraphs } from "./graphs/GraphsApi";
import { boundaryOf, projectBoundary } from "./project/boundary";
import { dataDigest, dataDigestInSlices } from "./project/digest";
import {
    Dispatcher,
    type DispatchFunction,
    type JournalTrigger,
    runQueueScheduler,
    type Scheduler,
    type TransactionOptions as DispatchOptions,
    type TransactionScope as DispatchScope,
} from "./project/Dispatcher";
import {
    EDGES_ADDED,
    forEachEdgeOfKey,
    graphDiffOf,
    namesEdges,
    nodeOfKey,
    NODES_ADDED,
    ROWS_MOVED,
} from "./project/graphOps";
import type { GraphSlice, LayoutChoice, ProjectState } from "./project/state";
import { reportCaught } from "./project/strict";
import { answeringFromProject, type CannedOutcomes, clearStyleRows, type ProjectApi, projectOf } from "./projectFile";
import { createQueryEngine, type QueryEngine } from "./query";
import { type RecipeDocument, recipeOf } from "./recipe";
import { type RecipesApi, recipesOf } from "./recipes/RecipesApi";
import { createResultsApi, type ResultsApi, type ResultsRunEntry, type RunRef } from "./results";
import { resultExecutionOf } from "./results/ResultsApi";
import { indexedValuesOf, shareNodeIndex } from "./results/RunResult";
import { bindResultPath } from "./results/types";
import {
    type Caveats,
    createLocalRunQueue,
    createRunsApi,
    type EngineVersions,
    LAYOUT_ENGINE,
    ManagedRun,
    type ResolvedScope,
    type Run,
    RUN_ENGINE,
    type RunExecutionContext,
    type RunExecutor,
    type RunOptions,
    type RunOutcome,
    type RunReader,
    type RunsApi,
    type SessionRunsApi,
    withAcceleratorPackage,
} from "./runs";
import { canonicalize, freezeScope, frozenSelection, type LiveKeyword } from "./runs/runId";
import type { RunChange, RunLiveScope } from "./runs/types";
import {
    type ComponentLabels,
    createScopeApi,
    edgeSpaceOf,
    type MaskIdSpace,
    type ScopeApi,
    type ScopeEdit,
    type ScopeResolver,
} from "./scope";
import { createStepRuns, type StepRuns } from "./scope/stepRuns";
import { freezeLiveReferences, mapUnions } from "./scope/steps";
import { sealedSet } from "./sealed";
import {
    createSelectionApi,
    type RuleCheck,
    type SelectionDelta,
    type SelectionOwner,
    type SelectionSources,
    type SelectionTextMode,
} from "./selection";
import { createMaterialiser } from "./sets/algebra";
import { outcomeOf, SetsCache } from "./sets/cache";
import { captureItem, captureOf, type HeldCaptures, heldItems, nextCaptures } from "./sets/captures";
import { dependencyOf, type DependencySources, referentReading } from "./sets/dependencies";
import { LayerScopes } from "./sets/layers";
import { SetsNotifier } from "./sets/notify";
import { createOffering } from "./sets/offers";
import { createSetsApi, sessionEdgeMember, setsStoreOf } from "./sets/SetsApi";
import { identityOf, scopeSignature } from "./sets/signature";
import type { StatusRun } from "./sets/status";
import type { SetsApi, SetUser } from "./sets/types";
import { bindShadersController, createSessionShaders, type SessionShaders, type ShadersController } from "./shaders";
import type { ProgressChange } from "./shared";
import { type Provenance, PROVENANCE_VALUE, suppliedBy } from "./sources/provenance";
import { compileCommand } from "./sources/steps/compile";
import { DRAFT_PATH, RECORD_PATHS } from "./sources/steps/paths";
import type { StepsEdit } from "./sources/steps/project";
import {
    createAutoApplyPolicy,
    createStylesApi,
    type EncodingRun,
    type EncodingSource,
    type FieldWords,
    type PathDirectory,
    type SessionStylesApi,
    type StyleRepaintCause,
    type StyleRepaintFailure,
} from "./styles";
import { savedPaletteDescriptor } from "./styles/carried";
import { asColorValue, atStylePath, channelsFor } from "./styles/channels";
import { DATA_CHANNELS, type DataGraph } from "./styles/dataLists";
import { defaultLookRow, restoreDefaultLook } from "./styles/defaultLook";
import { coalescedHoverRepaint, createHoverSource, hoverRowsToRepaint } from "./styles/hover";
import { readsWholeColumn } from "./styles/labelTemplate";
import type { CompiledLayer } from "./styles/Layer";
import { renamePaths, rulePath } from "./styles/predicate";
import {
    createLayerRepaint,
    type ElementIndices,
    type ElementPaint,
    type ElementRemaps,
    type RepaintEngine,
    type ResolvedStyle,
} from "./styles/repaint";
import { createScaleRegistry } from "./styles/scales";
import { selectorScope, selectorStates } from "./styles/selector";
import {
    createSelectorSource,
    edgeEndPathOf,
    edgeEndpointOf,
    MEMBERS_PATH,
    type SessionSelectorSource,
    STRUCTURE_PATHS,
    STRUCTURE_VALUES,
} from "./styles/sources";
import { editsPainted, paintingOf, repaintFailure } from "./styles/StylesApi";
import { drawsOutsideWindow } from "./styles/tree";
import type { EdgeAgeFade } from "./time/ageFade";
import { numericBound } from "./time/parse";
import { createTimeApi, type TimeApi, type TimeInternals } from "./time/TimeApi";
import { isTimeZone } from "./time/zone";
import type {
    AccelerationControllerLike,
    CommandOutcome,
    CreateGraphSessionOptions,
    ElementSession,
    FindOptions,
    FindResult,
    GraphSession,
    GraphSettingKey,
    HistoryClearOptions,
    HistoryOutcome,
    HistoryRestoreOptions,
    HistoryStepId,
    LayoutMotion,
    LocationColumns,
    ModelChange,
    PositionEntry,
    ProjectConfig,
    ProjectConfigPatch,
    ProjectSlice,
    SavedView,
    SavedViewInput,
    SavedViewPart,
    SessionAnnotations,
    SessionCapabilities,
    SessionCatalogApi,
    SessionConfig,
    SessionDataApi,
    SessionDataConfig,
    SessionEventMap,
    SessionGraphStore,
    SessionHidden,
    SessionHistory,
    SessionLayout,
    SessionListenOptions,
    SessionPositions,
    SessionRecordSource,
    SessionRunsOptions,
    SessionStatus,
    SessionTours,
    SessionViews,
    SettingEffect,
    SettingEffectCode,
    SourceDraftChange,
    StartingCamera,
    TransactionOptions,
    TransactionScope,
} from "./types";
import {
    createVisibilityApi,
    type FilterSources,
    type FilterValueSource,
    type SessionVisibilityApi,
} from "./visibility";
import { type FilterRunResult, type TimeWindow } from "./visibility/filter";
import type { SlideCounts } from "./visibility/slide";
import { wholeGraph, type WholeSnapshot } from "./working/graphs";
import { createWorkingGraph, type WorkingGraph } from "./working/view";

/** The readable path every timed element of a source-steps build carries its time at (design 3.9). */
const STEPS_TIME = "graphty.time";

/**
 * A store with its coordinate lane writable: what the arrangement hook restores coordinates and
 * pins into. The element's data manager is one; a consumer only ever sees the read-only form.
 * @internal
 */
export interface LaneStore extends Omit<SessionGraphStore, "positions"> {
    /** The lane itself. */
    readonly positions: ElementPositions;
    /** Whether structural changes wait for the next read of the graph; see `GraphStore.deferring`. */
    readonly deferring?: boolean;
    /** How many published freezes renumbered rows; see `GraphStore.renumberCount`. */
    readonly renumberCount?: number;
    /** The last of them and its remaps; see `GraphStore.lastRenumbering`. */
    readonly lastRenumbering?: Renumbering | null;
    /** Whether the next read of the graph would freeze a snapshot; see `GraphStore.stale`. */
    readonly stale?: boolean;
    /** Whether the graph holds no node rows, answered without freezing; see `GraphStore.holdsNoRows`. */
    readonly holdsNoRows?: boolean;
    /** Data that placed some nodes and not others; see `GraphStore.partialSeeds`. */
    readonly partialSeeds?: () => {
        readonly unseeded: readonly NodeId[];
        readonly placed: readonly PositionEntry[];
    } | null;
    /**
     * The attribute revisions and input tick of whoever builds the stores (design/sets 6.2): the
     * data manager's, the same across a Clear. Absent, the store's own.
     */
    readonly inputs?: InputCounters;
    /**
     * Deliver every freeze that renumbers rows to `follower` until the returned function is
     * called, across every store its builder builds. A store built elsewhere has to offer this for
     * a session's selection to follow its compactions; without it the selection keeps the rows it
     * was given and drifts off its members.
     * @param follower - where each renumbering is delivered
     * @returns stops the delivery
     */
    readonly followRenumbering?: (follower: FreezeFollower) => () => void;
    /** Let the builder go while nothing writes the graph; see `GraphStore.releaseIdle`. */
    readonly releaseIdle?: () => void;
}

/**
 * What the element's own session takes beyond {@link CreateGraphSessionOptions}: the data
 * manager's store, whose only writer is the dispatcher, a record source, and a data configuration
 * read live. No entry point exports it.
 * @internal
 */
export interface ElementSessionOptions extends Omit<CreateGraphSessionOptions, "config" | "features" | "limits"> {
    /** The ceilings in force, which the element sets from its render path and `limits`. */
    readonly ceilings?: RenderLimits;
    /** The requested experiments, read once, when `features` is first read. */
    readonly features?: () => readonly string[] | undefined;
    /** The store to read. When absent the session builds one of its own and disposes it. */
    readonly store?: LaneStore;
    /** Where to read the attributes a record arrived with, for rows the graph slice lacks. */
    readonly records?: SessionRecordSource;
    /** What VR and AR can do on the renderer this session draws through. */
    readonly xr?: XrSource;
    /** The drawn nodes inside a polygon on the canvas, for a `region` selection target. */
    readonly region?: SelectionSources["region"];
    /** The configuration; `data` may be a function, read on every use. */
    readonly config?: Omit<NonNullable<CreateGraphSessionOptions["config"]>, "data"> & {
        readonly data?: SessionDataConfigInput | (() => SessionDataConfig);
    };
}

/**
 * Where a session reads what VR and AR can do: the renderer's own availability. Absent, the
 * session draws nothing, so neither mode can be entered.
 * @internal
 */
export interface XrSource {
    /** The current fact; the same object until it changes. */
    readonly capability: XrCapability;
    /** Hear each change; returns the unsubscribe. */
    onChange(listener: () => void): () => void;
}

/** What a session that draws nothing reports: no immersive mode, because nothing is drawn. */
const HEADLESS_XR: XrSource = {
    capability: Object.freeze({
        vr: false,
        ar: false,
        reasons: Object.freeze({ vr: "unsupported", ar: "unsupported" }),
        active: null,
    }),
    onChange: () => () => undefined,
};

/** A data configuration as a caller hands it in: any part left out takes its default. */
type SessionDataConfigInput = NonNullable<ProjectConfigPatch["data"]>;

/**
 * The acceleration states that mean an accelerator is attached and could do the work.
 *
 * "idle" is in the set because it means exactly that: the device is there and the graph is merely
 * smaller than the threshold at which the element bothers to upload it.
 */
const ACCELERATOR_ATTACHED: ReadonlySet<string> = new Set(["active", "idle"]);

/**
 * What a planned run's numbers would be qualified by before the work has said anything about them.
 *
 * The same defaults the runs API starts a run from, stated once here so that the caveats on a plan
 * and the caveats on the run that plan describes cannot drift apart.
 */
const PLANNED_CAVEATS: Caveats = Object.freeze({
    exact: true,
    seed: null,
    direction: "as-loaded",
    weight: null,
    precision: "f64",
    method: "exact",
    facts: Object.freeze([]),
    notes: Object.freeze([]),
});

/** The status a disposed session reports, so a teardown path can still ask and get an answer. */
export const DISPOSED_STATUS: SessionStatus = Object.freeze({
    ready: false,
    counts: Object.freeze({ nodes: 0, edges: 0, visibleNodes: 0, visibleEdges: 0 }),
    directed: false,
});

/** The prefix an attribute path carries in front of the key the record actually holds. */
const ATTRIBUTE_PREFIX = "data.";

/** The parts of a session whose verbs a transaction's `tx` routes into the transaction. */
const TX_PARTS = [
    "data",
    "runs",
    "results",
    "scope",
    "sets",
    "notes",
    "groups",
    "selection",
    "visibility",
    "styles",
    "shaders",
    "assets",
    "fonts",
    "time",
    "views",
    "tours",
    "annotations",
    "positions",
    // Without it `tx.hidden.add` escaped the transaction into a step of its own.
    "hidden",
    "config",
] as const satisfies readonly (keyof GraphSession)[];

/**
 * What the factory hands the session, with the ownership question already answered.
 *
 * The `owned*` members are the same objects as their neighbors when the session built them and
 * null when a caller did, which is the whole of what `dispose()` needs to know.
 */
interface SessionParts {
    /** The store to read, whoever built it. */
    readonly store: LaneStore;
    /** The catalog: the shared tables, plus the metric listing for this session's own graph. */
    readonly catalog: SessionCatalogApi;
    /** The experiments, settled on first read. */
    readonly features: () => EnabledFeatures;
    /** The store when this session built it, so that disposal releases it. */
    readonly ownedStore: GraphStore | null;
    /** Stops the renumbering delivery from a store someone else built. */
    readonly unfollowStore: () => void;
    /** The data surface over that store. */
    readonly data: SessionData;
    /** Reads the project settings, live. */
    readonly readProject: () => ProjectConfig;
    /** The renderer's graph-wide node size space, for `config.inEffect`; absent with no renderer. */
    readonly nodeSizeSpace: (() => string | undefined) | undefined;
    /** Whether the renderer's color scheme is dark, for `config.backgroundColor`; absent with no renderer. */
    readonly darkScheme: (() => boolean) | undefined;
    /** The controller whose capabilities and policy this session publishes. */
    readonly controller: AccelerationControllerLike;
    /** The controller when this session built it, so that disposal releases it. */
    readonly ownedAcceleration: AccelerationController | null;
    /** What VR and AR can do. */
    readonly xr: XrSource;
    /** The ceilings in force, for `capabilities.limits`. */
    readonly ceilings: RenderLimits;
    /** Starting runs, finding them and taking them away, plus the teardown a session owes them. */
    readonly runs: SessionRunsApi;
    /** Addressing what those runs produced. */
    readonly results: ResultsApi;
    /** Turning a scope specification into the elements it names. */
    readonly scope: ScopeApi;
    /** The kept sets. */
    readonly sets: SetsApi;
    /** The notes. */
    readonly notes: NotesApi;
    /** The record of the commands the session ran. */
    readonly journal: JournalApi;
    /** The one selection this session holds. */
    readonly selection: SelectionOwner;
    /** What the filters and the time window have left showing. */
    readonly visibility: SessionVisibilityApi;
    /** The timeline over the time window. */
    readonly time: TimeApi;
    /** The working graph: the view of what is shown, which readers naming no scope read while on. */
    readonly working: WorkingGraph;
    /** Stops playback, for `dispose()`. */
    readonly stopTime: () => void;
    /** What the renderer fades edges by age with; see {@link ElementSession.edgeAges}. */
    readonly edgeAges: () => EdgeAgeFade | null;
    /** The style stack, with the element's own layers already at the bottom of it. */
    readonly styles: SessionStylesApi;
    /** The project's shaders, and whether each may run. */
    readonly shaders: ShadersController;
    /** Cancels every style edit still pending, for `dispose()`. */
    readonly stopStyleEdits: () => void;
    /** What the last style pass painted, which is what a renderer draws from. */
    readonly paint: ElementPaint;
    /** Everything `estimate` and `plan` read. */
    readonly planning: PlanningContext;
    /** Where a run notification is delivered, so the session can publish it to its watchers. */
    readonly watchers: Watchers;
    /** The one path every change to project state takes; the styles API already writes through it. */
    readonly dispatcher: Dispatcher;
    /** Saved results waiting for the runs a project open starts; the executor answers from it. */
    readonly canned: CannedOutcomes;
    /** Settles once a frame has drawn the style paint queued, or at once when none is coming; absent with no renderer. */
    readonly paintDrawn?: () => Promise<void>;
}

/**
 * What the element's own tests hand a session besides its options: the clock of how long a
 * command ran and the repaint's slices, and the queue queued commands take their turn on, so a random
 * sequence can drive both.
 */
interface SessionInternals {
    readonly now?: () => number;
    readonly scheduler?: Scheduler;
    /** Open the baseline window: what the page declared at construction is not undoable. */
    readonly baselineWindow?: boolean;
    /** Settles on the next drawn frame, or at once when no frame is coming; absent with no renderer. */
    readonly renderedFrame?: () => Promise<void>;
    /** Settles once a frame has drawn all the style paint queued, or none is coming; absent with no renderer. */
    readonly paintDrawn?: () => Promise<void>;
    /** Whether the element draws on the `"batched"` render path. */
    readonly batched?: () => boolean;
    /** The renderer's graph-wide node size space (`layoutBehavior.node.sizeSpace`); absent with no renderer. */
    readonly nodeSizeSpace?: () => string | undefined;
    /** Whether the renderer's color scheme is dark (`Graph.setColorScheme`); absent with no renderer. */
    readonly darkScheme?: () => boolean;
    /**
     * The nodes the active layout keeps off the canvas (the location map's `unplaced: "hide"`), the
     * same array until they change; drawn as not visible with `session.hidden`'s. Absent with no renderer.
     */
    readonly layoutHidden?: () => readonly NodeId[] | null;
}

/**
 * Who is watching one session event.
 *
 * A set rather than a list, so that subscribing twice with the same function subscribes once and
 * the unsubscribe a caller holds cannot take somebody else's handler away with it.
 */
type Watchers = Map<keyof SessionEventMap, Set<(detail: never) => void>>;

/**
 * The executor a session that was handed none runs on.
 *
 * It refuses rather than doing nothing, because a run that resolved with an empty result would
 * publish a graph-wide answer of "nothing" that a style layer would happily paint. The run
 * machinery that queues and publishes an algorithm is the element's, so a session with no element
 * behind it and no executor handed in cannot run one -- and saying so with a code is the honest
 * form of that.
 * @param context - What the run handed the work.
 * @returns Never; it always rejects.
 */
function refuseToExecute(context: RunExecutionContext): Promise<RunOutcome> {
    return Promise.reject(
        new GraphtyError({
            code: "E_UNSUPPORTED",
            message:
                "This session has no algorithm executor, so it cannot run anything. A session that " +
                "belongs to a <graphty-element> has one; a standalone session is handed one through " +
                "createGraphSession({ runs: { execute } }).",
            source: "run",
            target: { kind: "run", id: context.runId },
            details: { algorithm: context.algorithm, runId: context.runId },
        }),
    );
}

/**
 * An executor whose results read their nodes through the snapshot's id index when they hold the
 * same ids in the same order, so a finished result keeps its columns and not a second index
 * (design/undo/undo-design.md section 7).
 * @param execute - The executor.
 * @param snapshot - The resident snapshot.
 * @param token - The graph token now.
 * @returns The executor, sharing.
 */
function sharingIndexes(execute: RunExecutor, snapshot: () => GraphSnapshot, token: () => number): RunExecutor {
    return async (context) => {
        const outcome = await execute(context);
        shareNodeIndex(outcome.result, snapshot().ids, token());
        return outcome;
    };
}

/**
 * A graph with no view attached.
 *
 * Build one with {@link createGraphSession} rather than with `new`: the factory is what settles
 * whether the session owns its store and its accelerator, and that ownership is what `dispose()`
 * acts on.
 */
class Session implements ElementSession {
    readonly history: SessionHistory;
    readonly data: SessionDataApi;
    readonly catalog: SessionCatalogApi;
    readonly runs: RunsApi;
    readonly results: ResultsApi;
    readonly scope: ScopeApi;
    readonly sets: SetsApi;
    readonly notes: NotesApi;
    readonly assets: AssetsApiInternal;
    readonly network: NetworkApiInternal;
    readonly groups: GroupsApi;
    readonly journal: JournalApi;
    readonly selection: SelectionOwner;
    readonly visibility: SessionVisibilityApi;
    readonly time: TimeApi;
    readonly styles: SessionStylesApi;
    readonly shaders: SessionShaders;
    readonly fonts: FontsApi;
    readonly views: SessionViews;
    readonly tours: SessionTours;
    readonly graphs: SessionGraphs;
    readonly annotations: SessionAnnotations;
    readonly layout: SessionLayout;
    readonly paint: ElementPaint;
    readonly project: ProjectApi;
    readonly recipes: RecipesApi;
    readonly files: FilesApi = FILES_API;

    /**
     * Publish what happened to a model a layer names, as `model:changed`.
     * @param change - The change.
     */
    publishModelChange(change: ModelChange): void {
        this.assets.noteState(change);
        publish(this.watchers, "model:changed", change);
    }

    /** Cancels every style edit still pending. */
    private readonly stopStyleEdits: () => void;
    /** The shaders' controller: the host, the trust settings. */
    private readonly shadersController: ShadersController;
    /** Stops playback. */
    private readonly stopTime: () => void;
    /** See {@link ElementSession.edgeAges}. */
    readonly edgeAges: () => EdgeAgeFade | null;
    private readonly sessionRuns: SessionRunsApi;
    private readonly planning: PlanningContext;
    private readonly watchers: Watchers;
    /** See {@link SessionParts.paintDrawn}. */
    private readonly paintDrawn: () => Promise<void>;
    /** The after-frame listeners' waits still to deliver; `afterFrame()` settles only once they have. */
    private readonly afterFrameWaits = new Set<Promise<void>>();
    /** The layout's motion: the renderer's, or the runner's in a session that draws nothing. */
    private motion: LayoutMotion = "settled";
    /** Runs the layout when no renderer has handed the dispatcher its own. */
    private readonly runner: LayoutRunner;
    /** The settings; identity-stable, every member read live. */
    readonly config: SessionConfig;
    private readonly sessionData: SessionData;
    private readonly store: LaneStore;
    private readonly controller: AccelerationControllerLike;
    /** The store, when this session built it and therefore has to dispose it. */
    private readonly ownedStore: GraphStore | null;
    /** The controller, when this session built it and therefore has to dispose it. */
    private readonly ownedAcceleration: AccelerationController | null;
    private readonly xr: XrSource;
    private readonly ceilings: RenderLimits;
    /** Stops the ceilings subscription `capabilities:changed` is also published from. */
    private readonly unwatchCeilings: () => void;
    /** The capability document last composed, kept while neither of its parts changes. */
    private composed: SessionCapabilities | null = null;
    /** The page's calibration the record below was made from, so the record keeps its identity. */
    private calibrationSource: MachineCalibration | undefined;
    /** What `capabilities.calibration` reports: the page's calibration without its rates. */
    private calibrationRecord: CalibrationRecord | null = null;
    /** Stops the controller subscription `capabilities:changed` is published from. */
    private readonly unwatchController: () => void;
    /** Stops the XR subscription `capabilities:changed` is also published from. */
    private readonly unwatchXr: () => void;
    /** Stops the renumbering delivery from a store someone else built. */
    private readonly unfollowStore: () => void;
    /** The one path every change to project state takes, and the history it records. */
    private readonly dispatcher: Dispatcher;
    private disposed = false;
    /** The lane with the positions verbs beside it; built once, on first read. */
    private positionsView: SessionPositions | undefined;
    private hiddenView: SessionHidden | undefined;
    private readonly settledFeatures: () => EnabledFeatures;
    /** See {@link SessionParts.working}. */
    private readonly working: WorkingGraph;

    /**
     * Assemble the session from parts the factory has already decided the ownership of.
     * @param parts - the store, the data surface, the configuration and the accelerator, each
     *     paired with whether this session is the one that has to release it
     */
    constructor(parts: SessionParts) {
        this.store = parts.store;
        this.paintDrawn = parts.paintDrawn ?? (() => Promise.resolve());
        this.ownedStore = parts.ownedStore;
        this.unfollowStore = parts.unfollowStore;
        this.sessionData = parts.data;
        this.data = parts.data;
        this.catalog = parts.catalog;
        this.settledFeatures = parts.features;
        this.working = parts.working;
        this.controller = parts.controller;
        this.ownedAcceleration = parts.ownedAcceleration;
        this.sessionRuns = parts.runs;
        this.runs = parts.runs;
        this.results = parts.results;
        this.scope = parts.scope;
        this.sets = parts.sets;
        this.notes = parts.notes;
        // Model files live beside the project, not in it: no command, no step, no recipe.
        // One gate for every fetch the page's code did not ask for, the source loads of a reopened
        // project among them.
        this.network = createNetworkApi(
            (request) => {
                publish(this.watchers, "network:pending", request);
            },
            {
                pendingSourceLoads: () => this.data.pendingSourceLoads(),
                runPendingSourceLoad: (id) => this.data.runPendingSourceLoad(id),
            },
            () => this.project.id,
        );
        this.assets = createAssetsApi(this.network, () => this.styles);
        this.journal = parts.journal;
        this.selection = parts.selection;
        this.visibility = parts.visibility;
        this.time = parts.time;
        this.stopTime = parts.stopTime;
        this.edgeAges = parts.edgeAges;
        this.styles = parts.styles;
        this.shaders = parts.shaders.api;
        this.shadersController = parts.shaders;
        bindShadersController(this, parts.shaders);
        this.stopStyleEdits = parts.stopStyleEdits;
        this.paint = parts.paint;
        this.planning = parts.planning;
        this.watchers = parts.watchers;
        // Every transition the controller makes is one event on the session, carrying the same
        // frozen document `capabilities` returns -- so a consumer that cached the last one can
        // compare it by identity rather than walking it.
        this.xr = parts.xr;
        const changed = (): void => {
            publish(this.watchers, "capabilities:changed", { capabilities: this.document() });
        };
        this.unwatchController = this.controller.onChange(changed);
        this.unwatchXr = this.xr.onChange(changed);
        this.ceilings = parts.ceilings;
        this.unwatchCeilings = this.ceilings.onChange(changed);
        let version = 0;
        this.dispatcher = parts.dispatcher;
        // A model's own settings live in the project (undone and saved with it); its records show them.
        const { assets } = this;
        assets.bindDefaults({
            read: (id) => this.dispatcher.state.modelDefaults.get(id),
            dispatch: (command) => this.dispatcher.dispatch(command),
        });
        // An uploaded font's face is on the page before the labels naming it are built.
        this.fonts = createFontsApi(this.dispatcher);
        this.dispatcher.lane.register("fonts", (rendered, target, dirty) =>
            syncFontFaces(rendered.fonts, target.fonts, dirty),
        );
        this.dispatcher.lane.register("modelDefaults", (rendered, target, dirty) => {
            assets.refreshDefaults(
                [...dirty].filter((id) => rendered.modelDefaults.get(id) !== target.modelDefaults.get(id)),
            );
        });
        // A collapse is worked out from the graph once the loads ahead of it have landed.
        // Inside a transaction or a command (`tx.groups`, a project opening) the steps join it at
        // once, as a door called through a routed facade does; on their own they are one step,
        // taken in line with the loads.
        this.groups = createGroupsApi(this, async (build) => {
            if (this.dispatcher.routing) {
                const send = this.dispatcher.capturedDispatch();
                for (const command of (await build()).steps) {
                    await send(command);
                }
                return;
            }

            await loadLineOf(this.dispatcher).edit(async () => {
                const { label, fact, steps } = await build();
                await this.dispatcher.transaction(
                    label,
                    async (tx) => {
                        for (const command of steps) {
                            await tx.dispatch(command);
                        }
                    },
                    { fact, moves: true },
                );
            }, undefined);
        });
        // Chained: the kept sets hear each change after it, to tell `set:changed`.
        const beside = this.dispatcher.events.project;
        // The stack `styles.list()` last announced: `style:list-changed` is told when it moves.
        let listedStack = this.dispatcher.state.styles;
        this.dispatcher.events.project = (change) => {
            publish(this.watchers, "project:changed", {
                slices: change.slices as readonly ProjectSlice[],
                cause: change.cause,
            });
            if (this.dispatcher.state.styles !== listedStack) {
                listedStack = this.dispatcher.state.styles;
                publish(this.watchers, "style:list-changed", { cause: change.cause });
            }
            beside?.(change);
            tellData(this.watchers, change);
        };
        this.dispatcher.events.caughtUp = (change) => {
            publish(this.watchers, "project:derived", {
                slices: change.slices as readonly ProjectSlice[],
                cause: change.cause,
            });
            // Quiet: no command runs and every pass has run, so the builder may go until the next write.
            if (this.dispatcher.idle) {
                this.store.releaseIdle?.();
            }
        };
        // A command that replaces the project is announced before it runs (autosave keeps the
        // work it replaces); chained, because a test may spy here too.
        const { dispatched } = this.dispatcher.events;
        this.dispatcher.events.dispatched = (command) => {
            const reason = boundaryOf(command, () => this.data.source());
            if (reason !== null) {
                projectBoundary(this, reason);
            }

            dispatched?.(command);
        };
        this.dispatcher.events.history = (reason) => {
            version++;
            publish(this.watchers, "history:changed", { reason });
        };
        // Undo and redo select what changed; selection itself is never a step.
        this.dispatcher.events.touched = {
            cap: () => this.selection.cap,
            select: (ids) => {
                const target = { nodes: [...ids.nodes], edges: [...ids.edges] };
                // Resolving ids reads the graph; an undo that left rows to rebuild does not rebuild
                // them only to select, it waits for whatever reads the graph next.
                if (this.store instanceof GraphStore && this.store.stale) {
                    this.selection.applyAtNextRead(target, "replace", "history");
                } else {
                    this.selection.applyNow(target, "replace", "history");
                }
            },
        };
        registerDispatcher(this, this.dispatcher);
        LANES.set(this, this.store);
        registerSessionPlacement(this, this.store, this.controller);
        registerSessionRuns(this, this.sessionRuns);
        registerSessionData(this, parts.data);
        this.history = historyOf(this.dispatcher, () => version);
        this.views = viewsOf(
            this.dispatcher,
            (names) => {
                publish(this.watchers, "views:seeded", { names });
            },
            { read: (part) => this.viewPart(part), open: (name, view) => this.openViewParts(name, view) },
        );
        this.tours = toursOf(this.dispatcher);
        this.graphs = graphsOf(this);
        this.annotations = annotationsOf(this.dispatcher);
        this.runner = new LayoutRunner({
            // The working graph, never the store: a hidden node is not laid out.
            working: () => (this.working.enabled ? this.working.filtered() : this.working.view("graph")),
            undirected: (snapshot) => this.store.undirected(snapshot),
            lane: () => this.store.positions,
            choice: () => this.dispatcher.state.layout ?? DEFAULT_LAYOUT,
            motion: (motion) => {
                this.layoutMotion(motion);
            },
            rest: () => {
                this.dispatcher.arrangement.rest();
            },
            headless: () => this.dispatcher.services.layout === undefined && !this.disposed,
            nodeValues: (path) => this.planning.nodeValues?.(path) ?? null,
            knownFields: () => this.planning.locationDesignation?.() ?? {},
        });
        // A renderer replaces it with its own layout engine.
        this.dispatcher.arrangement.engine = this.runner;
        this.layout = layoutOf(
            this.dispatcher,
            (command) => this.dispatcher.dispatch(command),
            () => locationColumns(this.planning),
            this.layoutDrive(),
        );
        // What an import asking for a recommended layout chooses, for the graph it loaded.
        const requested = (): RequestedLayoutValue | undefined =>
            this.dispatcher.state.graph.values.get(REQUESTED_LAYOUT_VALUE) as RequestedLayoutValue | undefined;
        let graphviz: boolean | undefined;
        this.dispatcher.services.layoutPrepare = async () => {
            // Probed only when the requested layout needs the Graphviz package.
            const id = requested()?.layout;
            const needs = LAYOUT_DESCRIPTORS.find((candidate) => candidate.id === id)?.requires?.package;
            if (graphviz === undefined && needs === GRAPHVIZ_PACKAGE) {
                graphviz = await graphvizAvailability().then(({ available }) => available);
            }
        };
        this.dispatcher.services.layoutAdvice = () => {
            // A group with no stored position is drawn as the box around its members, so it is
            // placed whenever they are.
            const groups = groupsOf(this.dispatcher.state.graph.values.get(GROUPS_VALUE));
            const advice = recommendLayout(this.data.statistics({ scope: "all" }), {
                placedNodes: this.store.seededNodeCount + groups.length,
                requested: requested(),
                graphvizAvailable: graphviz === true,
            });
            if (advice === undefined) {
                return undefined;
            }
            const { options } = advice;
            const advised = {
                id: advice.layout.id,
                engine: advice.layout.engine,
                ...(options === undefined ? {} : { options }),
            };

            // A file that placed some nodes and not others: its placed nodes stay where it put
            // them, and only the rest are laid out. An advised layout that cannot hold nodes still
            // (a ring for a graph with no edges) would move every placed node, so the default
            // force layout, which can, places the rest instead.
            const partial = this.store.partialSeeds?.() ?? null;
            const following = new Set(groups.map((g) => g.group));
            const unplaced = (partial?.unseeded ?? []).filter((id) => !following.has(id));
            if (partial === null || unplaced.length === 0 || partial.placed.length === 0) {
                return advised;
            }

            const base = advice.layout.scoped ? advised : { id: DEFAULT_LAYOUT.id, engine: DEFAULT_LAYOUT.engine };
            return { ...base, unplaced, placed: partial.placed };
        };
        this.config = configOf(
            this.dispatcher,
            parts.readProject,
            parts.controller,
            parts.nodeSizeSpace,
            (values) => parts.data.settingRoles(values.data?.knownFields),
            parts.darkScheme,
        );
        this.project = projectOf(this, this.dispatcher, parts.canned, {
            announce: (change) => {
                publish(this.watchers, "project:status", change);
            },
            isDerived: (id) => this.sessionRuns.isDerivedId(id),
            restoreDerived: (id) => {
                this.sessionRuns.restoreDerived(id);
            },
            scopeCountOf: (spec) => this.sessionRuns.scopeCountOf(spec),
            projectChanged: () => {
                this.network.projectChanged();
            },
            scratch: () => scratchSessionOf(this.features),
            sources: {
                restore: (read, autosave) => {
                    this.sessionData.restoreSourceMember(read, autosave);
                },
            },
        });
        this.recipes = recipesOf(this.project);
        this.sessionData.setHeldRefresh(async (load, options) => {
            // Only a version 2 open holds a source.
            const { refreshHeldSource } = await import("./document2/onDemand");
            return refreshHeldSource(this, load, {
                scratch: () => scratchSessionOf(this.features),
                ...(options.signal === undefined ? {} : { signal: options.signal }),
            });
        });
    }

    /**
     * The experiments this session switched on; settled on first read, so an element's session
     * sees every attribute the page declared.
     * @returns The enabled and unknown ids.
     */
    get features(): EnabledFeatures {
        return this.settledFeatures();
    }

    /**
     * Whether `undo()` would do something.
     * @returns True when it would undo a step or cancel pending work.
     */
    get canUndo(): boolean {
        return this.dispatcher.nextUndo !== null;
    }

    /**
     * Whether `redo()` would do something.
     * @returns True when a step has been undone and not recorded over.
     */
    get canRedo(): boolean {
        return this.dispatcher.history.position < this.dispatcher.history.length;
    }

    /**
     * Undo the last step, or cancel pending work dispatched after it.
     * @returns What was done, once the picture has caught up.
     */
    undo(): Promise<HistoryOutcome> {
        return this.dispatcher.undo() as Promise<HistoryOutcome>;
    }

    /**
     * Redo the last undone step.
     * @returns What was done, once the picture has caught up.
     */
    redo(): Promise<HistoryOutcome> {
        return this.dispatcher.redo() as Promise<HistoryOutcome>;
    }

    /**
     * Record everything `fn` dispatches through `tx` as one step.
     * @param label - The step's label.
     * @param fn - The body.
     * @param options - Provenance stamped on the step.
     * @returns What `fn` returned.
     */
    transaction<T>(
        label: string,
        fn: (tx: TransactionScope, signal: AbortSignal) => T | Promise<T>,
        options: TransactionOptions = {},
    ): Promise<T> {
        return this.dispatcher.transaction(label, (scope, signal) => fn(this.scopeOf(scope), signal), options);
    }

    /**
     * Do one command in the vocabulary.
     * @param command - The command.
     * @returns Its outcome.
     */
    execute<C extends SessionCommand>(command: C): CommandOutcome<C> {
        return this.executeThrough(
            command,
            (each, options) => this.dispatcher.dispatch(each, options),
            (label, body, options) =>
                this.dispatcher.transaction(label, (scope) => body((each) => scope.dispatch(each)), options),
        );
    }

    /**
     * Do one command through `dispatch`. A run is started through the runs API, which dispatches
     * it and hands back its handle.
     * @param command - The command.
     * @param dispatch - The session's dispatch, or a transaction's.
     * @param step - Runs `body` as one step: a new transaction, or the one already open.
     * @returns Its outcome.
     */
    private executeThrough<C extends SessionCommand>(
        command: C,
        dispatch: DispatchFunction,
        step: (
            label: string,
            body: (dispatch: DispatchFunction) => Promise<void>,
            options?: DispatchOptions,
        ) => Promise<void>,
    ): CommandOutcome<C> {
        if (
            command.op === "view.immersive" &&
            command.mode !== null &&
            (this.dispatcher.state.layout ?? DEFAULT_LAYOUT).dimension === "2d"
        ) {
            // VR and AR draw in 3D, so from 2D the switch and the entry are one step: undo
            // returns to 2D (and so ends the session), and a refused entry records nothing.
            const { mode } = command;
            return step(
                `Switched to 3D for ${mode.toUpperCase()}`,
                async (each) => {
                    await each({ op: "view.dimension", dimension: "3d" });
                    await each({ op: "view.immersive", mode });
                },
                { fact: { code: "view.immersive", params: { mode } } },
            ) as CommandOutcome<C>;
        }

        if (command.op === "set.create") {
            // The element mints these; one a caller supplied could collide with the register or
            // re-point a stored reference (design/sets/undo-integration.md section 8, decision 2).
            const minted = ["id", "order", "createdFrom"].filter((field) => Object.hasOwn(command, field));
            if (minted.length > 0) {
                return Promise.reject(
                    new GraphtyError({
                        code: "E_BAD_COMMAND",
                        message: `A set's ${minted.join(", ")} ${minted.length === 1 ? "is" : "are"} minted by the element; leave ${minted.length === 1 ? "it" : "them"} out of set.create.`,
                        source: "data",
                        // The same reason a note's element-made fields are refused with.
                        details: { fields: minted, reason: "element-field" },
                    }),
                ) as CommandOutcome<C>;
            }
        }

        if (command.op === "algo.run") {
            return this.startCommand(dispatch, command) as CommandOutcome<C>;
        }

        return dispatch(command) as unknown as CommandOutcome<C>;
    }

    /**
     * A part of the session a saved view keeps, as the session holds it now.
     * @param part - The part.
     * @returns Its value, or undefined for a legend no element draws.
     */
    private viewPart(part: SavedViewPart): unknown {
        const { visibility } = this.dispatcher.state;
        switch (part) {
            case "filters":
                return visibility.conditions;
            case "hidden":
                return visibility.hidden ?? [];
            case "layers": {
                const { problems: _problems, ...document } = this.styles.toDocument();
                return document;
            }
            case "positions": {
                const { order, xyz } = this.positions.snapshot();
                return { order: [...order], xyz: Array.from(xyz) };
            }
            default:
                return this.dispatcher.services.legend?.shown();
        }
    }

    /**
     * Bring back the parts a saved view keeps (all but the legend), as one step.
     * @param name - The view's name.
     * @param view - The view.
     * @returns Settles once the step is recorded.
     */
    private async openViewParts(name: string, view: SavedView): Promise<void> {
        const parts = SAVED_VIEW_PARTS.filter((part) => part !== "legend" && view[part] !== undefined);
        if (parts.length === 0) {
            return;
        }
        const { filters, layers, hidden, positions } = view;
        await this.dispatcher.transaction(
            "view.open",
            async (scope) => {
                const tx = this.scopeOf(scope);
                if (filters !== undefined) {
                    await tx.execute({ op: "visibility.conditions", conditions: filters });
                }
                if (layers !== undefined) {
                    await clearStyleRows(tx);
                    // The layers as the view kept them, on or off (#10843).
                    await tx.styles.applyTemplate(layers, { keepEnabled: true });
                    // A view saved before the default look was a row of the layers it keeps.
                    await restoreDefaultLook(tx, layers.defaultLookInLayers === true);
                }
                if (hidden !== undefined) {
                    const now = tx.hidden.ids;
                    const keep = new Set(hidden);
                    const show = [...now].filter((id) => !keep.has(id));
                    const hide = hidden.filter((id) => !now.has(id));
                    if (show.length > 0) {
                        await tx.hidden.remove(show);
                    }
                    if (hide.length > 0) {
                        await tx.hidden.add(hide);
                    }
                }
                if (positions !== undefined) {
                    // A node the graph no longer holds, or one nothing had placed, is skipped.
                    const held = new Set(this.positions.snapshot().order);
                    const at = positions.order.flatMap((id, index) =>
                        held.has(id) && !Number.isNaN(positions.xyz[index * 3]) ? [index] : [],
                    );
                    if (at.length > 0) {
                        const xyz = new Float32Array(at.length * 3);
                        at.forEach((index, row) => {
                            for (let axis = 0; axis < 3; axis++) {
                                xyz[row * 3 + axis] = positions.xyz[index * 3 + axis];
                            }
                        });
                        await tx.positions.restore({ order: at.map((index) => positions.order[index]), xyz });
                    }
                }
            },
            { fact: { code: "view.open", params: { name, parts } } },
        );
    }

    /**
     * Start a run command through a dispatch.
     * @param dispatch - The session's dispatch, or a transaction's.
     * @param command - The run.
     * @param options - The signal, the progress handler and how the call joins the queue.
     * @returns The run.
     */
    private startCommand(dispatch: DispatchFunction, command: AlgorithmRunCommand, options: RunOptions = {}): Run {
        return this.sessionRuns.startVia(dispatch, command.algorithm, command.params, {
            ...options,
            ...(command.scope === undefined ? {} : { scope: command.scope }),
            ...(command.seed === undefined ? {} : { seed: command.seed }),
            ...(command.sample === undefined ? {} : { sample: command.sample }),
            ...(command.exact === undefined ? {} : { exact: command.exact }),
            ...(command.as === undefined ? {} : { as: command.as }),
            ...(command.applySuggestedStyles === undefined
                ? {}
                : { applySuggestedStyles: command.applySuggestedStyles }),
        });
    }

    /**
     * The session a transaction's callback works through: this session, with every command it
     * executes joining the transaction.
     * @param scope - The dispatcher's scope for the transaction.
     * @returns The scope.
     */
    private scopeOf(scope: DispatchScope): TransactionScope {
        const via: DispatchFunction = (each, options) => scope.dispatch(each, options);
        // A run started through it carries the transaction's trigger, as its journal entry does.
        const trigger = this.dispatcher.triggerOf(scope);
        // Every verb of a part runs with its dispatches routed into the transaction, so
        // `tx.styles.add` and `tx.data.addNodes` join it exactly as `tx.execute` does.
        const parts = Object.fromEntries(
            TX_PARTS.map((name) => [name, { value: this.routedPart(this[name], via, trigger) }]),
        );
        const tx: TransactionScope = Object.create(this, {
            ...parts,
            execute: {
                value: <C extends SessionCommand>(command: C) =>
                    this.dispatcher.triggered(trigger, () =>
                        this.executeThrough(command, via, (_label, body) => body(via)),
                    ),
            },
            run: {
                value: (command: AlgorithmRunCommand, options?: RunOptions) =>
                    this.dispatcher.triggered(trigger, () => this.startCommand(via, command, options)),
            },
            // Its layout verbs join the transaction too.
            layout: {
                value: layoutOf(
                    this.dispatcher,
                    (command) => scope.dispatch(command),
                    () => locationColumns(this.planning),
                    this.layoutDrive(),
                ),
            },
            transaction: {
                value: <T>(
                    label: string,
                    fn: (inner: TransactionScope, signal: AbortSignal) => T | Promise<T>,
                    options?: TransactionOptions,
                ) => scope.transaction(label, (_same, signal) => fn(tx, signal), options),
            },
        }) as TransactionScope;
        return tx;
    }

    /**
     * A part of this session whose every method runs with its dispatches routed to `via`. Values
     * read from it are handed back as they are.
     * @param part - The part.
     * @param via - Where its dispatches go.
     * @param trigger - Why the session runs what its verbs start, when it is not a direct call.
     * @returns The routed part.
     */
    private routedPart<P extends object>(part: P, via: DispatchFunction, trigger?: JournalTrigger): P {
        return new Proxy(Object.create(null) as P, {
            get: (_target, key) => {
                const value: unknown = Reflect.get(part, key, part);
                return typeof value === "function"
                    ? (...args: unknown[]): unknown =>
                          this.dispatcher.routed(via, (): unknown =>
                              this.dispatcher.triggered(trigger, (): unknown => Reflect.apply(value, part, args)),
                          )
                    : value;
            },
            // A setter (`tx.visibility.showContext = true`) dispatches too: without this trap the
            // write landed on the proxy's own empty target and the part never heard it.
            set: (_target, key, value) => this.dispatcher.routed(via, () => Reflect.set(part, key, value, part)),
            has: (_target, key) => key in part,
        });
    }

    /**
     * The element-owned node coordinates, read-only, with the verbs that place and pin nodes.
     * @returns the coordinates and the verbs
     */
    get positions(): SessionPositions {
        this.positionsView ??= positionsOf(this.store, this.dispatcher);
        return this.positionsView;
    }

    /**
     * The nodes hidden from the drawing only, with the verbs that hide and show them.
     * @returns the hidden ids and the verbs
     */
    get hidden(): SessionHidden {
        this.hiddenView ??= hiddenOf(this.dispatcher);
        return this.hiddenView;
    }

    /**
     * How many nodes the data arrived carrying a coordinate for.
     *
     * See the interface: this is the importer's own count, which a running layout does not move.
     * @returns the count
     */
    get seededNodeCount(): number {
        return this.store.seededNodeCount;
    }

    /**
     * The O(1) facts, as a fresh frozen struct on every read so that a consumer cannot hold a
     * stale one by mistake.
     *
     * A disposed session answers rather than throwing: a status surface is what a teardown path
     * reads to find out that teardown happened, and a chip that throws during unmount is worse
     * than a chip that says "not ready".
     *
     * The two visible counts are here rather than only on `visibility.summary` because a status
     * bar reading "showing 1,204 of 50,000" needs all four numbers together, and a consumer that
     * had to read two objects to write one sentence would eventually read them a frame apart.
     * @returns the status
     */
    get status(): SessionStatus {
        if (this.disposed) {
            return DISPOSED_STATUS;
        }

        const snapshot = wholeGraph(this.store);
        const showing = this.visibility.summary;
        return Object.freeze({
            ready: true,
            counts: Object.freeze({
                nodes: snapshot.nodeCount,
                edges: snapshot.edgeCount,
                visibleNodes: showing.visibleNodes,
                visibleEdges: showing.visibleEdges,
            }),
            directed: snapshot.directed,
        });
    }

    /**
     * What this machine can do.
     *
     * Acceleration and XR today. The worker, capture, calibration and limits members of the
     * published capability document arrive with the subsystems that measure them, and reporting a
     * guess for them in the meantime would be worse than reporting nothing. Reading this never
     * asks the browser about XR: the renderer does that once, after its first frame.
     * @returns the capability document
     */
    get capabilities(): SessionCapabilities {
        // The probe starts HERE rather than at construction, and only for a controller this
        // session built. Constructing a session must not reach for the hardware: a renderer builds
        // one on its way up, and asking for a GPU adapter on the way to drawing a 30-node graph is
        // a cost nobody asked for. Asking what the machine can do is the one thing that IS a
        // request for the answer, so it is what starts the measurement. `start()` is idempotent,
        // and until it settles the state reads "probing", which is the honest word for it.
        if (!this.disposed) {
            void this.ownedAcceleration?.start().catch(() => undefined);
        }

        return this.document();
    }

    /**
     * The capability document: the acceleration status and the XR fact, the same frozen object
     * until either changes, so a consumer that cached the last one can compare it by identity.
     * @returns The document.
     */
    private document(): SessionCapabilities {
        const { acceleration } = this.controller.capabilities;
        const xr = this.xr.capability;
        const limits = this.ceilings.effective;
        const measured = currentCalibration();
        if (measured !== this.calibrationSource) {
            this.calibrationSource = measured;
            this.calibrationRecord =
                measured === undefined
                    ? null
                    : Object.freeze({ at: measured.at, machine: measured.machine, basis: measured.basis });
        }

        const calibration = this.calibrationRecord;
        if (
            this.composed?.acceleration !== acceleration ||
            this.composed.xr !== xr ||
            this.composed.limits !== limits ||
            this.composed.calibration !== calibration
        ) {
            this.composed = Object.freeze({ acceleration, xr, calibration, limits });
        }

        return this.composed;
    }

    /**
     * Measure this machine's throughput once per page, for the cost estimates.
     * @param options - `signal` stops waiting; the shared measurement still finishes.
     * @returns The limits in force.
     */
    async calibrate(options: Pick<RunOptions, "signal"> = {}): Promise<Readonly<DefaultableLimits>> {
        const { signal } = options;
        signal?.throwIfAborted();
        const before = this.document();
        const measuring = calibrateOnce();
        if (signal !== undefined) {
            await new Promise<void>((resolve, reject) => {
                const stop = (): void => {
                    reject(signal.reason as Error);
                };
                signal.addEventListener("abort", stop, { once: true });
                void measuring.then(() => {
                    signal.removeEventListener("abort", stop);
                    resolve();
                });
            });
        } else {
            await measuring;
        }

        const after = this.document();
        if (after !== before && !this.disposed) {
            publish(this.watchers, "capabilities:changed", { capabilities: after });
        }

        return after.limits;
    }

    /**
     * What the consumer asks of the hardware.
     * @returns the policy in force
     */
    get acceleration(): AccelerationPolicy {
        return this.controller.policy;
    }

    /**
     * Changes what the consumer asks of the hardware; the change applies at once.
     * @param policy - use an accelerator when there is one, never look, or refuse without one
     */
    set acceleration(policy: AccelerationPolicy) {
        this.controller.setPolicy(policy);
    }

    /**
     * Whether a reader that names no scope reads the working graph -- what the filters leave shown,
     * the time window aside -- rather than the whole graph.
     * @returns True when on, the default.
     */
    get workingGraph(): boolean {
        return this.working.enabled;
    }

    /**
     * Switches the working graph on or off; the change applies to the next read. A session
     * setting: it records no undo step and is not saved in a project file.
     * @param value - True for the working graph.
     */
    set workingGraph(value: boolean) {
        if (this.working.enabled === value) {
            return;
        }

        this.working.enabled = value;
        this.visibility.workingGraphChanged();
    }

    /**
     * Attach an accelerator the caller built, or detach the current one with `null`.
     *
     * An injected accelerator is never replaced by a probed one, and the session does not dispose
     * it: whoever built it owns its lifetime.
     * @param accelerator - the accelerator to attach, or null to detach
     */
    setAccelerator(accelerator: GraphAccelerator | null): void {
        this.controller.setAccelerator(accelerator);
    }

    /**
     * The current snapshot, with copies of its coordinate and pin columns.
     * @returns the sealed graph-format snapshot
     * @throws A `GraphtyError` with `E_DISPOSED` when the session has been disposed.
     */
    snapshot(): GraphSnapshot {
        return this.sessionData.snapshot();
    }

    /**
     * The topology fingerprint.
     * @returns the fingerprint
     * @throws A `GraphtyError` with `E_DISPOSED` when the session has been disposed.
     */
    fingerprint(): string {
        return this.sessionData.fingerprint();
    }

    /**
     * What was done to the data and how it is drawn, naming columns and never elements.
     * @returns The recipe.
     */
    recipe(): RecipeDocument {
        return recipeOf(this);
    }

    /**
     * What a find box lists, without selecting anything.
     * @param text - What was typed.
     * @param options - The window, the kinds and the scope.
     * @returns A page of hits and at most three value rows.
     * @throws A `GraphtyError` coded `E_OPTION_RANGE` for a bad window or kind.
     */
    find(text: string, options?: FindOptions): FindResult {
        // With the working graph on, a find that names no scope lists what is shown.
        const scoped =
            options?.scope === undefined && this.working.enabled ? { ...options, scope: "visible" as const } : options;
        return this.sessionData.find(text, scoped);
    }

    /**
     * Do one thing, as a command.
     * @param command - What to do.
     * @param options - The signal, the progress handler and how the call joins the queue.
     * @returns The run.
     */
    run(command: AlgorithmRunCommand, options: RunOptions = {}): Run {
        return this.startCommand((each, dispatched) => this.dispatcher.dispatch(each, dispatched), command, options);
    }

    /**
     * What one command would cost, answered synchronously so that a button can be drawn from it.
     * @param command - What would be done.
     * @returns The estimate.
     */
    estimate(command: SessionCommand): CostEstimate {
        return estimateCommand(this.planning, command);
    }

    /**
     * Which layout suits the graph this session holds, locations included.
     * @returns The recommendation.
     */
    recommendLayout(): LayoutRecommendation | undefined {
        // What the working graph reads: what is shown while it is on, and the seeded nodes among it.
        const statistics = this.data.statistics();
        return recommendLayout(statistics, {
            placedNodes: this.workingGraph ? this.seededShown(statistics.nodeCount) : this.seededNodeCount,
            locations: this.estimate({ op: "layout.set", id: "location-map" }).available,
        });
    }

    /**
     * How many of the shown nodes their data placed.
     * @param shown - How many nodes are shown.
     * @returns The count.
     */
    private seededShown(shown: number): number {
        const seeded = this.seededNodeCount;
        if (seeded === 0 || seeded >= this.data.statistics({ scope: "all" }).nodeCount) {
            return seeded === 0 ? 0 : shown;
        }

        const partial = this.store.partialSeeds?.() ?? null;
        return partial === null ? 0 : partial.placed.filter(({ id }) => this.visibility.isVisible(id)).length;
    }

    /**
     * What one command would do, what it would cost, and whether it would be allowed.
     *
     * A promise, because the commands that arrive after this one have to walk the graph to
     * preview what they would match or mutate. The algorithm run answers without waiting for
     * anything, and a caller that only wants the cost should ask {@link Session.estimate}, which
     * is the synchronous half by design.
     * @param command - What would be done.
     * @returns The plan.
     */
    plan(command: SessionCommand): Promise<Plan> {
        return Promise.resolve(planCommand(this.planning, command));
    }

    /**
     * Publishes `canvas:empty-click`.
     * @param at - Where the click landed.
     * @param at.x - Its distance from the drawing's left edge, in CSS pixels.
     * @param at.y - Its distance from the drawing's top edge, in CSS pixels.
     * @param at.secondary - Whether it was a secondary-button (right) click; false when left out.
     */
    emptyClick(at: { readonly x: number; readonly y: number; readonly secondary?: boolean }): void {
        publish(this.watchers, "canvas:empty-click", { x: at.x, y: at.y, secondary: at.secondary === true });
    }

    /**
     * Publishes `canvas:element-click`.
     * @param target - What the click landed on: a node or an edge.
     */
    elementClick(target: { readonly node: NodeId } | { readonly edge: EdgeId }): void {
        publish(
            this.watchers,
            "canvas:element-click",
            "node" in target ? { node: target.node } : { edge: target.edge },
        );
    }

    /**
     * Publishes `camera:gesture-end`.
     * @param kind - What the gesture did.
     */
    cameraGestureEnd(kind: CameraGestureKind): void {
        publish(this.watchers, "camera:gesture-end", { kind });
    }

    /**
     * Records the layout's motion and publishes `layout:motion-changed` when it changed.
     * @param motion - The motion now.
     */
    layoutMotion(motion: LayoutMotion): void {
        if (motion !== this.motion) {
            this.motion = motion;
            const { id, engine } = this.dispatcher.state.layout ?? DEFAULT_LAYOUT;
            const kind =
                LAYOUT_CATALOG.flatMap((entry) => entry.implementations).find((i) => i.engine === engine)?.kind ??
                "live";
            publish(this.watchers, "layout:motion-changed", { motion, id, engine, kind, step: this.runner.steps });
        }
    }

    /**
     * What the layout verbs reach besides the dispatcher: the motion, and the runner while no
     * renderer draws.
     * @returns The drive.
     */
    private layoutDrive(): LayoutDrive {
        return {
            motion: () => this.motion,
            provenance: () => {
                const service = this.dispatcher.services.layout;
                return service === undefined
                    ? this.runner.provenance
                    : {
                          ...withAcceleratorPackage(LAYOUT_ENGINE, this.controller.accelerator ?? null),
                          accelerator: service.accelerator?.() ?? "cpu",
                      };
            },
            steps: () => this.runner.steps,
            runner: () => (this.dispatcher.services.layout === undefined ? this.runner : null),
            rested: () =>
                this.motion !== "running" || this.disposed
                    ? Promise.resolve(this.motion === "settled" && !this.disposed)
                    : new Promise<boolean>((resolve) => {
                          const offs = [
                              this.on("layout:motion-changed", ({ motion }) => {
                                  if (motion !== "running") {
                                      offs.forEach((off) => {
                                          off();
                                      });
                                      resolve(motion === "settled");
                                  }
                              }),
                              this.on("session:disposed", () => {
                                  offs.forEach((off) => {
                                      off();
                                  });
                                  resolve(false);
                              }),
                          ];
                      }),
        };
    }

    /**
    /**
     * See {@link GraphSession.afterFrame}.
     * @returns Settles in the task after the frame that draws every style change made so far, once
     *     every `{ afterFrame: true }` listener has heard the events told before the call.
     */
    async afterFrame(): Promise<void> {
        await this.frameSettled();
        // A listener's wait that started earlier may deliver a round later than this frame: a caller
        // that awaits this reads what those listeners did, so it waits them out too.
        while (this.afterFrameWaits.size > 0) {
            await Promise.all(this.afterFrameWaits);
        }
        await nextTask();
    }

    /**
     * Settles in the task after the frame that draws every style change made so far.
     * @returns Settles as above; never rejects.
     */
    private async frameSettled(): Promise<void> {
        // Not `styles.settled()`: that waits for every queued run too, and a run still going
        // would hold every after-frame listener (and `afterFrame()`) until it ends.
        await editsPainted(this.styles).catch(() => undefined);
        await this.paintDrawn();
        await nextTask();
    }

    /**
     * Watch the session.
     * @param event - Which event.
     * @param handler - Called with the event's detail.
     * @param options - See {@link SessionListenOptions}.
     * @returns A function that stops the subscription.
     */
    on<K extends keyof SessionEventMap>(
        event: K,
        handler: (detail: SessionEventMap[K]) => void,
        options?: SessionListenOptions,
    ): () => void {
        if (options?.progress === "frame") {
            const steps = stepsPerFrame(event, handler, (run) => this.runs.get(run)?.progress.phase);
            const off = this.on(event, steps.handler, { ...options, progress: "every" });
            return () => {
                steps.stop();
                off();
            };
        }

        if (options?.afterFrame === true && !this.disposed) {
            return this.onAfterFrame(event, handler);
        }

        if (this.disposed) {
            // Nothing fires again; a host that asks too late to hear about the disposal still does.
            // Canceled by the returned function, so an effect cleanup that runs first is not told.
            let live = event === "session:disposed";

            if (live) {
                queueMicrotask(() => {
                    if (live) {
                        publish(new Map([["session:disposed", new Set([handler])]]), "session:disposed", {});
                    }
                });
            }

            return () => {
                live = false;
            };
        }

        let subscribers = this.watchers.get(event);

        if (subscribers === undefined) {
            subscribers = new Set();
            this.watchers.set(event, subscribers);
        }

        const held = subscribers;
        held.add(handler);

        return () => {
            held.delete(handler);
        };
    }

    /**
     * Subscribe a handler that hears each detail as `afterFrame()` does: once every repaint asked
     * for has run and a frame has drawn its paint, then in a task of its own: a frame waits for every task in front of it, so a handler run straight after the
     * draw, still inside it, would hold that frame off the screen as surely as one run before it.
     * @param event - Which event.
     * @param handler - Called with each detail, in order.
     * @returns A function that stops the subscription; a detail still held is dropped.
     */
    private onAfterFrame<K extends keyof SessionEventMap>(
        event: K,
        handler: (detail: SessionEventMap[K]) => void,
    ): () => void {
        let live = true;
        let waiting = false;
        const held: Array<SessionEventMap[K]> = [];
        const start = (): void => {
            const round = wait();
            this.afterFrameWaits.add(round);
            void round.finally(() => this.afterFrameWaits.delete(round));
        };
        const wait = async (): Promise<void> => {
            waiting = true;
            // After the dispatch that published the first detail has queued its repaint (an
            // edit's `history:changed` fires before it), so any event waits for that repaint.
            await Promise.resolve();
            // A detail told while this wait runs may have a repaint of its own: it waits again.
            const count = held.length;
            await this.frameSettled();
            waiting = false;
            const due = held.splice(0, count);
            if (!live || this.disposed) {
                held.length = 0;
                return;
            }

            for (const detail of due) {
                publish(new Map([[event, new Set([handler])]]), event, detail);
            }

            if (held.length > 0) {
                start();
            }
        };
        const stop = this.on(event, (detail) => {
            held.push(detail);
            if (!waiting) {
                start();
            }
        });

        return () => {
            live = false;
            stop();
        };
    }

    /**
     * Release what this session owns.
     *
     * A store or an accelerator handed in by a caller is left alone: whoever built it owns its
     * lifetime, and a session that disposed a data manager's store would take the graph out from
     * under the renderer sharing it. Calling this twice is harmless.
     */
    dispose(): void {
        if (this.disposed) {
            return;
        }

        this.disposed = true;
        this.runner.dispose();
        this.stopTime();
        // A pass still queued would repaint from a store disposed below.
        this.dispatcher.lane.close();
        // The store may be the renderer's, and gone: nothing is captured on the way out.
        this.dispatcher.arrangement.bind(null);
        this.dispatcher.clear();
        this.unwatchController();
        this.unwatchXr();
        this.unwatchCeilings();
        this.unfollowStore();
        shareInputs(this.store, null);
        // Runs first: a run still in flight holds a reference to the data it is reading, and
        // disposing the store under it would have it finish against a graph that no longer exists.
        this.sessionRuns.dispose();
        // Style edits are runs the runs list does not hold, so they are canceled on their own.
        this.stopStyleEdits();
        this.shadersController.dispose();
        // The element left the page: its model and picture downloads stop with it (#10329).
        this.assets.dispose();
        // The last event: a host drops the session here, before anything re-reads it.
        publish(this.watchers, "session:disposed", {});
        this.watchers.clear();
        this.sessionData.dispose();
        this.ownedAcceleration?.dispose();
        this.ownedStore?.dispose();
    }
}

/** Each headless session's `graph` repaint hook, by dispatcher, to unregister. */
const HEADLESS_GRAPH_PAINT = new WeakMap<Dispatcher, () => void>();

/**
 * Hand a session's repaint after a data change to the renderer drawing it, which repaints once
 * it has reconciled its own objects. Only the element calls it, before registering its own
 * `graph` hook; without it a session repaints by itself.
 * @param session - A session this module built.
 */
export function handGraphPaintToRenderer(session: GraphSession): void {
    const dispatcher = dispatcherOf(session);
    HEADLESS_GRAPH_PAINT.get(dispatcher)?.();
    HEADLESS_GRAPH_PAINT.delete(dispatcher);
}

/** Each element session's painter of named rows, by dispatcher; see {@link paintAddedRows}. */
const ROW_PAINTERS = new WeakMap<
    Dispatcher,
    (stack: readonly CompiledLayer[], dirty: ReadonlySet<string>, edgeRows: readonly number[]) => Promise<void>
>();

/** Each element session's repaint after a graph pass, by dispatcher; see {@link repaintGraphPass}. */
const GRAPH_REPAINTS = new WeakMap<
    Dispatcher,
    (dirty: ReadonlySet<string> | null, paintWhole: () => Promise<boolean>) => Promise<void>
>();

/**
 * Bring the paint up to date after a graph pass, for a renderer: the rows the pass appended and
 * edited when that is all that can look different (see `paintsRowAlone`), and otherwise the whole
 * graph (issue #5893).
 * @param session - A session this module built.
 * @param dirty - The pass's dirty keys, or null when only a whole-graph paint will do.
 * @param paintWhole - Paints the whole graph; resolves true when it did.
 * @returns Settles once the paint is up to date.
 */
export async function repaintGraphPass(
    session: GraphSession,
    dirty: ReadonlySet<string> | null,
    paintWhole: () => Promise<boolean>,
): Promise<void> {
    await GRAPH_REPAINTS.get(dispatcherOf(session))?.(dirty, paintWhole);
}

/**
 * Paint the nodes and edges a graph pass added, from the whole stack, and nothing else.
 *
 * For a renderer drawing rows that arrive while an import is still reading: the pass that ends
 * the import paints the whole graph once, and until then every element a chunk built would be
 * drawn from the element's own defaults -- for the whole of a streamed or paged load, while the
 * layout is already moving them. This paints a chunk's rows as they land, at the cost of those
 * rows, so they are drawn styled from their first frame.
 * @param session - A session this module built.
 * @param stack - The stack to paint from, bottom first.
 * @param dirty - The pass's dirty keys; the node and edge records among them are painted.
 * @param edgeRows - More edge rows to paint: edges an earlier pass stored that this one draws.
 * @returns Settles once the rows are painted.
 */
export async function paintAddedRows(
    session: GraphSession,
    stack: readonly CompiledLayer[],
    dirty: ReadonlySet<string>,
    edgeRows: readonly number[] = [],
): Promise<void> {
    await ROW_PAINTERS.get(dispatcherOf(session))?.(stack, dirty, edgeRows);
}

/** Each session's store, with its lane writable; see {@link laneOf}. */
const LANES = new WeakMap<GraphSession, LaneStore>();

/**
 * The coordinate lane behind a session, writable: what a layout engine writes every frame, and
 * what a test standing in for one writes. Not published; a consumer places nodes through
 * `session.positions.set`.
 * @param session - A session this module built.
 * @returns Its lane.
 */
export function laneOf(session: GraphSession): ElementPositions {
    const store = LANES.get(session);
    if (store === undefined) {
        throw new GraphtyError({ code: "E_INTERNAL", message: "That session was not built here.", source: "history" });
    }

    return store.positions;
}

/**
 * The pinned ids as a consumer reads them: a sealed copy, because the slice itself is project
 * state that only the dispatcher writes. Its `has` takes either spelling of an integer id, as
 * `pin` does.
 * @param pins - The pins slice.
 * @returns The copy.
 */
function pinnedOf(pins: ReadonlySet<NodeId>): ReadonlySet<NodeId> {
    // ponytail: copies per read (O(pins)); cache per pins revision if a caller reads it per frame.
    return sealedSet(pins, "Call session.positions.pin() or unpin() to change what is pinned.", otherIdSpelling);
}

/**
 * `session.hidden`: the `visibility` slice's hidden list, read as a sealed set, with the two verbs
 * that write it.
 * @param dispatcher - The dispatcher.
 * @returns The hidden nodes.
 */
function hiddenOf(dispatcher: Dispatcher): SessionHidden {
    return Object.freeze({
        get ids(): ReadonlySet<NodeId> {
            return sealedSet(
                dispatcher.state.visibility.hidden ?? [],
                "Call session.hidden.add() or remove() to change what is hidden.",
                otherIdSpelling,
            );
        },
        // An empty list is no step at all.
        add: async (ids: readonly NodeId[]) => {
            if (ids.length > 0) {
                await dispatcher.dispatch({ op: "visibility.hide", ids, hidden: true });
            }
        },
        remove: async (ids: readonly NodeId[]) => {
            if (ids.length > 0) {
                await dispatcher.dispatch({ op: "visibility.hide", ids, hidden: false });
            }
        },
    });
}

/**
 * Two lists read as one, the same array until either changes, so a reader keyed on the array
 * rebuilds only then.
 * @param first - One list.
 * @param second - The other.
 * @returns The joined list, or undefined while both are empty.
 */
function bothLists(
    first: () => readonly NodeId[] | undefined,
    second: () => readonly NodeId[] | null,
): () => readonly NodeId[] | undefined {
    let kept: { a: readonly NodeId[] | undefined; b: readonly NodeId[] | null; both: readonly NodeId[] } | null = null;
    return () => {
        const a = first();
        const b = second();
        if (b === null || b.length === 0) {
            return a;
        }

        if (a === undefined || a.length === 0) {
            return b;
        }

        if (kept?.a !== a || kept.b !== b) {
            kept = { a, b, both: [...a, ...b] };
        }

        return kept.both;
    };
}

/**
 * The rows `session.hidden` keeps off the canvas, one byte per row: each hidden node, and every
 * edge with a hidden end. Rebuilt only when the graph or the list changes.
 * @param snapshot - The current graph.
 * @param list - The hidden list now.
 * @returns The bytes for nodes or edges, or null while nothing is hidden.
 */
function hiddenRowsOf(
    snapshot: () => GraphSnapshot,
    list: () => readonly NodeId[] | undefined,
): (target: "node" | "edge") => Uint8Array | null {
    let kept: { graph: GraphSnapshot; ids: readonly NodeId[]; node: Uint8Array; edge: Uint8Array } | null = null;

    return (target) => {
        const ids = list();
        if (ids === undefined || ids.length === 0) {
            return null;
        }

        const graph = snapshot();
        if (kept?.graph !== graph || kept.ids !== ids) {
            const node = new Uint8Array(graph.nodeCount);
            for (const id of ids) {
                const row = rowOfEitherSpelling(graph.ids, id);
                if (row !== INVALID_INDEX) {
                    node[row] = 1;
                }
            }

            const edge = new Uint8Array(graph.edgeCount);
            const { src, dst } = graph.edgeList();
            for (let at = 0; at < graph.edgeCount; at++) {
                edge[at] = node[src[at]] | node[dst[at]];
            }

            kept = { graph, ids, node, edge };
        }

        return kept[target];
    };
}

/**
 * The coordinates, read-only, with the verbs that place and pin nodes as steps beside them.
 * @param store - The store whose lane it reads.
 * @param dispatcher - The dispatcher the verbs dispatch through.
 * @returns The coordinates and the verbs.
 */
function positionsOf(store: SessionGraphStore, dispatcher: Dispatcher): SessionPositions {
    const set = async (entries: readonly PositionEntry[]): Promise<void> => {
        await dispatcher.dispatch({ op: "positions.set", entries });
    };
    return Object.defineProperties(
        readonlyPositions(() => store.positions),
        {
            pinned: { get: () => pinnedOf(dispatcher.state.pins), enumerable: true },
            set: { value: set, enumerable: true },
            get: {
                value: (id: NodeId) => {
                    const row = rowOfEitherSpelling(wholeGraph(store).ids, id);
                    const { positions } = store;
                    if (row === INVALID_INDEX || !positions.isPlaced(row)) {
                        return undefined;
                    }

                    const out = { x: 0, y: 0, z: 0 };
                    positions.read(row, out);
                    return Object.freeze(out);
                },
                enumerable: true,
            },
            pinnedMask: {
                value: () => {
                    const { count } = store.positions;
                    const mask = new Uint8Array(count);
                    for (let row = 0; row < count; row += 1) {
                        mask[row] = store.positions.isPinned(row) ? 1 : 0;
                    }

                    return mask;
                },
                enumerable: true,
            },
            snapshot: { value: () => positionsSnapshot(store), enumerable: true },
            restore: {
                value: async (saved: { readonly order: readonly NodeId[]; readonly xyz: Float32Array }) => {
                    const entries = restoredEntries(saved);
                    if (entries.length > 0) {
                        await set(entries);
                    }
                },
                enumerable: true,
            },
            pin: {
                value: async (ids: readonly NodeId[]) => {
                    await dispatcher.dispatch({ op: "positions.pin", ids, pinned: true });
                },
                enumerable: true,
            },
            unpin: {
                value: async (ids: readonly NodeId[]) => {
                    await dispatcher.dispatch({ op: "positions.pin", ids, pinned: false });
                },
                enumerable: true,
            },
        },
    ) as SessionPositions;
}

/**
 * Every node's coordinates now, as a copy, in dense index order.
 * @param store - The store whose lane it reads.
 * @returns The ids and x, y, z per node; NaN for an unplaced node.
 */
function positionsSnapshot(store: SessionGraphStore): {
    readonly order: readonly NodeId[];
    readonly xyz: Float32Array;
} {
    const snapshot = wholeGraph(store);
    const n = snapshot.nodeCount;
    const xyz = new Float32Array(3 * n);
    const out = { x: 0, y: 0, z: 0 };
    for (let row = 0; row < n; row += 1) {
        store.positions.read(row, out);
        xyz.set([out.x, out.y, out.z], 3 * row);
    }

    return Object.freeze({ order: Object.freeze(snapshot.ids.toArray()), xyz });
}

/**
 * The `positions.set` entries a restore writes: every node the snapshot placed.
 * @param saved - The snapshot to restore.
 * @param saved.order - Its ids.
 * @param saved.xyz - Its coordinates, three per id.
 * @returns The entries.
 */
function restoredEntries(saved: { readonly order: readonly NodeId[]; readonly xyz: Float32Array }): PositionEntry[] {
    if (saved.xyz.length !== 3 * saved.order.length) {
        throw new GraphtyError({
            code: "E_BAD_COMMAND",
            message: `A positions snapshot holds three numbers per id: ${String(saved.order.length)} ids, ${String(saved.xyz.length)} numbers.`,
            source: "history",
            details: { ids: saved.order.length, numbers: saved.xyz.length },
        });
    }

    const entries: PositionEntry[] = [];
    saved.order.forEach((id, i) => {
        const [x, y, z] = saved.xyz.subarray(3 * i, 3 * i + 3);
        if ([x, y, z].every(Number.isFinite)) {
            entries.push({ id, x, y, z });
        }
    });
    return entries;
}

/** What the layout verbs reach besides the dispatcher. */
interface LayoutDrive {
    motion(): LayoutMotion;
    /** The code that draws the layout in force. */
    provenance(): EngineVersions;
    steps(): number;
    /** The runner while no renderer draws; null once one does. */
    runner(): LayoutRunner | null;
    /** Settles once the layout is not moving: true at rest, false paused or disposed. */
    rested(): Promise<boolean>;
}

/**
 * The `layout` slice with its verbs.
 * @param dispatcher - The session's dispatcher, whose state is read.
 * @param dispatch - Where the verbs go: the session's dispatch, or a transaction's.
 * @param locate - The columns the location map reads unless its options name some.
 * @param drive - The motion, and the runner while no renderer draws.
 * @returns The layout surface.
 */
function layoutOf(
    dispatcher: Dispatcher,
    dispatch: (command: SessionCommand) => Promise<unknown>,
    locate: () => LocationColumns,
    drive: LayoutDrive,
): SessionLayout {
    const choice = (): LayoutChoice => dispatcher.state.layout ?? DEFAULT_LAYOUT;
    const play = async (): Promise<void> => {
        const runner = drive.runner();
        if (runner === null) {
            await dispatch({ op: "layout.transport", action: "play" });
        } else {
            runner.play();
        }
    };
    return Object.freeze({
        get id() {
            return choice().id;
        },
        get engine() {
            return choice().engine;
        },
        get options() {
            return choice().options;
        },
        get dimension() {
            return choice().dimension;
        },
        get arrangedDimension() {
            return arrangedDimension(choice());
        },
        get provenance() {
            return drive.provenance();
        },
        get motion() {
            return drive.motion();
        },
        get step() {
            return drive.steps();
        },
        play,
        pause: async () => {
            const runner = drive.runner();
            if (runner === null) {
                await dispatch({ op: "layout.transport", action: "pause" });
            } else {
                runner.pause();
            }
        },
        tick: (count = 1) => {
            const runner = drive.runner();
            if (runner === null) {
                throw new GraphtyError({
                    code: "E_UNSUPPORTED",
                    message: "A renderer steps its layout every frame; use play() and pause() on a drawn session.",
                    source: "layout",
                });
            }

            runner.tick(count);
        },
        settle: async () => {
            await play();
            return drive.rested();
        },
        set: async (
            id: LayoutId,
            options?: { readonly engine?: string; readonly options?: Readonly<Record<string, unknown>> },
        ) => {
            await dispatch({
                op: "layout.set",
                id,
                ...(options?.engine === undefined ? {} : { engine: options.engine }),
                ...(options?.options === undefined ? {} : { options: options.options }),
            });
        },
        setDimension: async (dimension: "2d" | "3d") => {
            await dispatch({ op: "view.dimension", dimension });
        },
        rerun: async () => {
            await dispatch({ op: "layout.rerun" });
        },
        optionInEffect: (id: LayoutId, option: string, dimension?: "2d" | "3d"): SettingEffect => {
            const drawn =
                (dimension ?? choice().dimension) === "2d" ? IGNORED_IN_2D_OPTIONS.get(`${id}.${option}`) : undefined;
            const params: Record<string, string> = { setting: option };
            if (drawn !== undefined) {
                params.drawn = drawn;
            }
            return Object.freeze({
                inEffect: drawn === undefined,
                code: drawn === undefined ? "setting.inEffect" : "setting.notIn2d",
                params: Object.freeze(params),
            });
        },
        locationColumns: locate,
    });
}

/**
 * The layout options the 2D view ignores, as `<layout>.<option>`, with the value it draws instead:
 * it always draws the location map's 2D map.
 */
const IGNORED_IN_2D_OPTIONS: ReadonlyMap<string, string> = new Map([["location-map.mapDimension", "2d"]]);

/**
 * The annotations: the `annotations` graph value, read live, with the verbs that write it.
 * @param dispatcher - The dispatcher.
 * @returns The annotations surface.
 */
function annotationsOf(dispatcher: Dispatcher): SessionAnnotations {
    const held = (): DrawnAnnotations | null =>
        drawnAnnotationsOf(dispatcher.state.graph.values.get(ANNOTATIONS_VALUE));
    return Object.freeze({
        get scale() {
            return held()?.scale ?? 1;
        },
        list: () => held()?.annotations ?? Object.freeze([]),
        add: async (annotation: DrawnAnnotation) => {
            await dispatcher.dispatch({ op: "annotations.patch", action: "add", annotation });
        },
        update: async (id: string, patch: Readonly<Record<string, unknown>>) => {
            await dispatcher.dispatch({ op: "annotations.patch", action: "update", id, patch });
        },
        remove: async (id: string) => {
            await dispatcher.dispatch({ op: "annotations.patch", action: "remove", id });
        },
        clear: async () => {
            await dispatcher.dispatch({ op: "annotations.set", annotations: [], scale: held()?.scale ?? 1 });
        },
    });
}

/** How the saved views read and bring back the parts of the session they keep beside the camera. */
interface ViewParts {
    /**
     * A part as the session holds it now.
     * @param part - The part.
     * @returns Its value, or undefined when the session has none to keep (a legend with no element).
     */
    read(part: SavedViewPart): unknown;
    /**
     * Bring back the parts a view keeps, as one step; nothing when it keeps none.
     * @param name - The view's name.
     * @param view - The view.
     * @returns Settles once the step is recorded.
     */
    open(name: string, view: SavedView): Promise<void>;
}

/**
 * The saved camera views: the dispatcher's `views` slice, read as a map in project order, with the
 * verbs that write it.
 * @param dispatcher - The dispatcher.
 * @param seeded - Told the names the starting cameras wrote into the baseline.
 * @param parts - Reads and brings back the parts a view keeps beside the camera.
 * @returns The views.
 */
function viewsOf(dispatcher: Dispatcher, seeded: (names: readonly string[]) => void, parts: ViewParts): SessionViews {
    const { state } = dispatcher;
    const held = state.views;
    /**
     * The views as entries, in project order.
     * @returns The entries.
     */
    const ordered = (): [string, SavedView][] =>
        state.viewOrder.flatMap((name) => {
            const view = held.get(name);
            return view === undefined ? [] : [[name, view] as [string, SavedView]];
        });
    const views: SessionViews = Object.freeze({
        get size() {
            return held.size;
        },
        get: (name: string) => held.get(name),
        has: (name: string) => held.has(name),
        forEach: (
            visit: (view: SavedView, name: string, map: ReadonlyMap<string, SavedView>) => void,
            self?: unknown,
        ) => {
            for (const [name, view] of ordered()) {
                visit.call(self, view, name, views);
            }
        },
        entries: () => ordered()[Symbol.iterator](),
        keys: () =>
            ordered()
                .map(([name]) => name)
                .values(),
        values: () =>
            ordered()
                .map(([, view]) => view)
                .values(),
        [Symbol.iterator]: () => ordered()[Symbol.iterator](),
        save: async (saved: readonly SavedViewInput[]) => {
            // The camera and the kept parts are read once, here, so redo and replay never read the
            // live session again.
            const resolved = saved.map(({ include = [], ...view }) => {
                const read: Record<string, unknown> = {};
                for (const part of include) {
                    if (!(SAVED_VIEW_PARTS as readonly string[]).includes(part)) {
                        throw new GraphtyError({
                            code: "E_OPTION_RANGE",
                            message: `A saved view keeps ${SAVED_VIEW_PARTS.join(", ")}; not "${part}".`,
                            source: "view",
                            details: { option: "include", value: part },
                        });
                    }
                    read[part] = view[part] ?? parts.read(part);
                }
                const kept = {
                    ...view,
                    ...Object.fromEntries(Object.entries(read).filter(([, v]) => v !== undefined)),
                };
                return view.camera === undefined && view.follows === undefined
                    ? { ...kept, camera: currentCamera(dispatcher) }
                    : kept;
            });
            await dispatcher.dispatch({ op: "view.save", views: resolved });
        },
        open: async (name: string, options: { readonly animate?: boolean } = {}) => {
            const view = held.get(name);
            if (view === undefined) {
                throw unknownView([name], state.viewOrder);
            }
            await parts.open(name, view);
            if (view.legend !== undefined) {
                dispatcher.services.legend?.show(view.legend);
            }
            // A session that draws nothing has no camera to move; the rest is brought back.
            if (dispatcher.services.camera !== undefined) {
                await dispatcher.dispatch({ op: "view.camera", preset: name, animate: options.animate === true });
            }
        },
        remove: async (names: readonly string[]) => {
            await dispatcher.dispatch({ op: "view.remove", names });
        },
        rename: async (from: string, to: string) => {
            await dispatcher.dispatch({ op: "view.rename", from, to });
        },
        move: async (name: string, index: number) => {
            await dispatcher.dispatch({ op: "view.move", name, index });
        },
        setKey: async (name: string, key: string | null) => {
            await dispatcher.dispatch({ op: "view.key", name, key });
        },
        setStartingCameras: async (list: readonly StartingCamera[] | null) => {
            const starting = holdStartingCameras(dispatcher, list);
            if (starting === null || state.config.get("startingCamerasWritten") === true) {
                return;
            }
            // A project nobody has changed yet gets them as its starting state, never a step;
            // after a change they are one step, so undo takes them out with their record.
            if (dispatcher.seedable) {
                let names: readonly string[] = [];
                dispatcher.seed((draft) => {
                    names = writeStartingViews(state, starting, draft);
                });
                seeded(names);
                return;
            }
            await dispatcher.dispatch({ op: "view.starting", views: starting });
        },
    });

    return views;
}

/**
 * The saved camera tours: the dispatcher's `tours` slice, read as a map in project order, with the
 * verbs that write it.
 * @param dispatcher - The dispatcher.
 * @returns The tours.
 */
function toursOf(dispatcher: Dispatcher): SessionTours {
    const { state } = dispatcher;
    /**
     * The tours as entries, in project order.
     * @returns The entries.
     */
    const entries = (): [string, Tour][] => state.tours.map((saved): [string, Tour] => [saved.name, saved.tour]);
    const tours: SessionTours = Object.freeze({
        get size() {
            return state.tours.length;
        },
        get: (name: string) => state.tours.find((saved) => saved.name === name)?.tour,
        has: (name: string) => state.tours.some((saved) => saved.name === name),
        forEach: (visit: (tour: Tour, name: string, map: ReadonlyMap<string, Tour>) => void, self?: unknown) => {
            for (const [name, tour] of entries()) {
                visit.call(self, tour, name, tours);
            }
        },
        entries: () => entries()[Symbol.iterator](),
        keys: () =>
            entries()
                .map(([name]) => name)
                .values(),
        values: () =>
            entries()
                .map(([, tour]) => tour)
                .values(),
        [Symbol.iterator]: () => entries()[Symbol.iterator](),
        save: async (saved: readonly { readonly name: string; readonly tour: Tour }[]) => {
            await dispatcher.dispatch({ op: "tour.save", tours: saved });
        },
        remove: async (names: readonly string[]) => {
            await dispatcher.dispatch({ op: "tour.remove", names });
        },
        rename: async (from: string, to: string) => {
            await dispatcher.dispatch({ op: "tour.rename", from, to });
        },
        move: async (name: string, index: number) => {
            await dispatcher.dispatch({ op: "tour.move", name, index });
        },
    });

    return tours;
}

/**
 * Where the renderer's camera stands now, for a view saved with no camera.
 * @param dispatcher - The dispatcher, whose services hold the renderer's camera.
 * @returns The state.
 * @throws A `GraphtyError` with `E_UNSUPPORTED` when the session draws nothing, as `view.camera`
 *     refuses, or `{ reason: "xr", mode }` while immersive.
 */
function currentCamera(dispatcher: Dispatcher): CameraState {
    const { camera } = dispatcher.services;
    if (camera === undefined) {
        throw new GraphtyError({
            code: "E_UNSUPPORTED",
            message: "This session draws nothing, so it has no camera to save.",
            source: "view",
        });
    }

    return camera.current();
}

/**
 * A handler that hears at most one progress step a frame of each run or load (the listen option
 * `progress: "frame"`): a step within a frame of the last one heard of the same task, in the same
 * phase of the work, is held, and the newest one held is heard when that frame ends, so the last
 * step a task reports is never lost. Every other detail is heard at once, and drops a step held
 * for its task.
 * @param event - The event listened to.
 * @param handler - The listener's handler.
 * @param phaseOf - The phase of the work a run is in now.
 * @returns The filtered handler, and `stop`, which drops every held step.
 */
function stepsPerFrame<K extends keyof SessionEventMap>(
    event: K,
    handler: (detail: SessionEventMap[K]) => void,
    phaseOf: (run: RunId) => string | undefined,
): { handler: (detail: SessionEventMap[K]) => void; stop: () => void } {
    /** The last step heard of each task, and the newest step held for the end of its frame. */
    const heard = new Map<
        string,
        {
            phase: string | undefined;
            at: number;
            held?: SessionEventMap[K];
            timer?: ReturnType<typeof setTimeout>;
        }
    >();
    const taskOf = (detail: SessionEventMap[K]): { key: string; phase: string | undefined } | null => {
        if (event === "run:changed") {
            const { run } = detail as RunChange;
            return { key: run.id, phase: phaseOf(run.id) };
        }
        if (event === "progress:changed") {
            const { task, run } = detail as ProgressChange;
            return { key: `${task}:${run ?? ""}`, phase: run === undefined ? undefined : phaseOf(run) };
        }
        return null;
    };
    const forget = (key: string): void => {
        const timer = heard.get(key)?.timer;
        if (timer !== undefined) {
            clearTimeout(timer);
        }
        heard.delete(key);
    };
    const filtered = (detail: SessionEventMap[K]): void => {
        const task = taskOf(detail);
        const { phase } = detail as { readonly phase?: unknown };
        if (task !== null && phase === "progress") {
            const now = performance.now();
            const last = heard.get(task.key);
            if (last !== undefined && last.phase === task.phase && now - last.at < YIELD_BUDGET_MS) {
                last.held = detail;
                last.timer ??= setTimeout(
                    () => {
                        last.timer = undefined;
                        const { held } = last;
                        if (held !== undefined && heard.get(task.key) === last) {
                            last.held = undefined;
                            last.at = performance.now();
                            handler(held);
                        }
                    },
                    YIELD_BUDGET_MS - (now - last.at),
                );
                return;
            }
            forget(task.key);
            heard.set(task.key, { phase: task.phase, at: now });
        } else if (task !== null) {
            forget(task.key);
        }
        handler(detail);
    };
    return {
        handler: filtered,
        stop: () => {
            for (const key of [...heard.keys()]) {
                forget(key);
            }
        },
    };
}

/**
 * Read the project settings from the `config` slice, rebuilt only when the slice or the base has
 * changed since the last read, so two reads with no change between them return the same object.
 * @param dispatcher - The dispatcher holding the slice.
 * @param base - Reads the data configuration an unset `data.` key falls back to.
 * @returns The reader.
 */
function projectConfigReader(dispatcher: Dispatcher, base: () => SessionDataConfig): () => ProjectConfig {
    let cache: { writes: number; base: SessionDataConfig; value: ProjectConfig } | undefined;
    return () => {
        const writes = dispatcher.lane.writes("config");
        const from = base();
        if (cache?.writes !== writes || cache.base !== from) {
            cache = { writes, base: from, value: readProjectConfig(dispatcher.state.config, from) };
        }

        return cache.value;
    };
}

/**
 * The session's settings: every project setting read live, the acceleration policy read from the
 * controller, and `set`, which dispatches `config.set`.
 * @param dispatcher - The dispatcher.
 * @param read - Reads the project settings.
 * @param controller - The acceleration controller.
 * @param nodeSizeSpace - Reads the renderer's graph-wide node size space, for `inEffect`.
 * @param roles - Under source-steps, the role edit a settings write makes; null for none.
 * @param darkScheme - Whether the renderer's color scheme is dark, for `backgroundColor`.
 * @returns The settings.
 */
function configOf(
    dispatcher: Dispatcher,
    read: () => ProjectConfig,
    controller: AccelerationControllerLike,
    nodeSizeSpace: (() => string | undefined) | undefined,
    roles: (values: ProjectConfigPatch) => StepsEdit | null,
    darkScheme?: () => boolean,
): SessionConfig {
    return Object.freeze({
        get data() {
            return read().data;
        },
        get runAlgorithmsOnLoad() {
            return read().runAlgorithmsOnLoad;
        },
        get background() {
            return read().background;
        },
        get backgroundColor() {
            return backgroundColorOf(read().background, darkScheme?.() ?? false);
        },
        get selectionStyle() {
            return read().selectionStyle;
        },
        get pinnedStyle() {
            return read().pinnedStyle;
        },
        get hoveredStyle() {
            return read().hoveredStyle;
        },
        get startingRows() {
            return read().startingRows;
        },
        get hideUnpainted() {
            return read().hideUnpainted;
        },
        get editableBase() {
            // eslint-disable-next-line @typescript-eslint/no-deprecated -- the deprecated getter reads its own setting
            return read().editableBase;
        },
        get timelineHiddenLook() {
            return read().timelineHiddenLook;
        },
        get timelineHiddenAdded() {
            return read().timelineHiddenAdded;
        },
        get startingCamerasWritten() {
            return read().startingCamerasWritten;
        },
        get runPlacement() {
            return read().runPlacement;
        },
        get layoutBehavior() {
            return read().layoutBehavior;
        },
        get author() {
            return read().author;
        },
        get name() {
            return read().name;
        },
        get layoutTransition() {
            return read().layoutTransition;
        },
        get viewRotation() {
            return read().viewRotation;
        },
        get framing() {
            return read().framing;
        },
        get minMarkSize() {
            return read().minMarkSize;
        },
        // Read from the controller, not from a value frozen at construction: the policy and the
        // threshold are changed at runtime through the session's accessors and the element's
        // attributes.
        get acceleration() {
            return Object.freeze({ policy: controller.policy, minNodes: controller.minNodes });
        },
        set: async (values: ProjectConfigPatch) => {
            // A background naming a catalog shader copies its text in as it is set; the body
            // loads first, since the write's executor cannot wait for it. Counted as owed while it
            // loads, so a wait for the picture does not end on a canvas without it (issue #7970).
            const loading = loadNamedShaders(values);
            // Under source-steps a weight or time setting is a view of a source's role (design
            // 3.9): written to that source's mapping in the same step, or refused when several
            // built sources could take it.
            const edit = roles(values);
            const write = (): Promise<unknown> =>
                dispatcher.dispatch(
                    edit === null
                        ? { op: "config.set", values }
                        : {
                              op: "batch",
                              steps: [
                                  { op: "data.steps-set", edit },
                                  { op: "config.set", values },
                              ],
                          },
                );
            await (loading === undefined ? write() : dispatcher.ahead(loading.then(write)));
        },
        inEffect: (key: GraphSettingKey): SettingEffect =>
            settingEffect(key, dispatcher.state.layout ?? DEFAULT_LAYOUT, nodeSizeSpace?.()),
    });
}

/**
 * The graph settings the 2D view ignores: it is drawn flat, and without depth, and a flat node already faces the
 * camera, so keeping its picture upright (`node.upright`, applied only in 3D) changes nothing.
 */
const IGNORED_IN_2D: ReadonlySet<GraphSettingKey> = new Set(["lighting", "node.sizeSpace", "node.upright"]);

/** The graph settings the 3D view ignores: only the 2D view is turned on screen. */
const IGNORED_IN_3D: ReadonlySet<GraphSettingKey> = new Set(["viewRotation"]);

/** Every graph setting `config.inEffect` answers for. */
const GRAPH_SETTINGS: ReadonlySet<string> = new Set<GraphSettingKey>([
    "background",
    "lighting",
    "node.sizeSpace",
    "node.upright",
    "labels.declutter",
    "labels.avoidNodesAndEdges",
    "viewRotation",
]);

/**
 * Whether a graph setting changes the drawing in a view: see `SessionConfig.inEffect`.
 * @param key - The setting.
 * @param layout - The layout as chosen: its engine and the view's dimension.
 * @param sizeSpace - The element's `layoutBehavior.node.sizeSpace`: the 2D view keeps "screen".
 * @returns The answer, coded.
 * @throws A `GraphtyError` with code `E_BAD_COMMAND` for a key that names no graph setting.
 */
function settingEffect(key: GraphSettingKey, layout: LayoutChoice, sizeSpace: string | undefined): SettingEffect {
    if (!GRAPH_SETTINGS.has(key)) {
        throw new GraphtyError({
            code: "E_BAD_COMMAND",
            message: `"${key}" is not a graph setting.`,
            source: "config",
            details: { key, known: [...GRAPH_SETTINGS] },
        });
    }

    // "screen" holds a node's size through a 2D zoom too; "pivot" needs depth, which 2D has none of.
    const screen = key === "node.sizeSpace" && sizeSpace === "screen";
    const ignored2d = layout.dimension === "2d" && IGNORED_IN_2D.has(key) && !screen;
    const ignored3d = layout.dimension === "3d" && IGNORED_IN_3D.has(key);
    let code: SettingEffectCode = "setting.inEffect";
    if (ignored2d) {
        code = "setting.notIn2d";
    } else if (ignored3d) {
        code = "setting.notIn3d";
    }
    return Object.freeze({ inEffect: code === "setting.inEffect", code, params: { setting: key } });
}

/**
 * The published face of a dispatcher's history.
 * @param dispatcher - The dispatcher.
 * @param version - Counts `history:changed` events.
 * @returns The history.
 */
function historyOf(dispatcher: Dispatcher, version: () => number): SessionHistory {
    const { history } = dispatcher;
    // The dispatcher's steps and pending items are the published ones, with plain string ids
    // and slice names where the published types brand them.
    type Published = SessionHistory;
    return Object.freeze({
        get version() {
            return version();
        },
        get steps() {
            return history.steps as Published["steps"];
        },
        get position() {
            return history.position;
        },
        get pending() {
            return dispatcher.pending as Published["pending"];
        },
        get nextUndo() {
            return dispatcher.nextUndo as Published["nextUndo"];
        },
        get bytes() {
            return history.bytes;
        },
        get limitBytes() {
            return history.limitBytes;
        },
        set limitBytes(value: number) {
            history.limitBytes = value;
        },
        get limitSteps() {
            return history.limitSteps;
        },
        set limitSteps(value: number) {
            history.limitSteps = value;
        },
        restoreTo: (step: string | null, options?: HistoryRestoreOptions) =>
            dispatcher.restoreTo(step, options?.redo === "drop") as Promise<HistoryOutcome>,
        cancel: (pending: string) => dispatcher.cancel(pending) as Published["pending"],
        endStep: () => {
            history.endStep();
        },
        clear: (options?: HistoryClearOptions) => {
            dispatcher.clear(options?.pending === "keep");
        },
    });
}

/**
 * Settle how the data configuration is read.
 *
 * A caller that hands in an object is read from that object, every part it leaves out at its
 * default; a caller that hands in a function is asked every time, which is what a host that
 * REPLACES its configuration needs. A caller that hands in nothing gets the element's defaults.
 * Either object is parsed once, into a fresh copy rather than a shared module constant:
 * `knownFields` is a nested object the element mutates in place at run time.
 * @param given - the configuration, a reader for it, or nothing
 * @returns the reader
 * @throws A `GraphtyError` with `E_BAD_COMMAND` when the object is not a valid data configuration.
 */
function resolveDataConfig(
    given: SessionDataConfigInput | (() => SessionDataConfig) | undefined,
): () => SessionDataConfig {
    if (typeof given === "function") {
        return given;
    }

    const parsed = DataConfig.safeParse(given ?? {});
    if (!parsed.success) {
        throw new GraphtyError({
            code: "E_BAD_COMMAND",
            source: "config",
            message: `The data configuration is not valid: ${parsed.error.issues[0]?.message ?? "refused"}.`,
            details: { path: parsed.error.issues[0]?.path ?? [] },
            cause: parsed.error,
        });
    }

    const fixed: SessionDataConfig = parsed.data;
    return () => fixed;
}

/**
 * Where a freeze that renumbered elements is delivered.
 *
 * The selection is addressed by dense index, so a mask that did not follow a compacting freeze
 * would go on selecting whatever now sits at the old index -- silently, and with the right count.
 * @internal
 */
export interface FreezeFollower {
    /**
     * The nodes were renumbered.
     * @param remap - Old index to new index, or the absent marker for a node the freeze dropped.
     * @param count - How many nodes the new snapshot holds.
     */
    nodes(remap: U32, count: number): void;
    /**
     * The edges were renumbered.
     * @param remap - Old index to new index, or the absent marker for an edge the freeze dropped.
     * @param count - How many edges the new snapshot holds.
     */
    edges(remap: U32, count: number): void;
}

/**
 * Settle which store the session reads, and whether it is the session's to dispose.
 *
 * A store handed in belongs to whoever built it, and so do its freeze callbacks: that builder
 * delivers a remap to everything it holds, and this session's selection follows it through
 * `followRenumbering`.
 * @param given - the store a caller handed in, if any
 * @param readData - reads the data configuration a store built here runs under
 * @param follow - where a freeze of the store is delivered
 * @returns the store, the same object again when this call allocated it, and what stops the
 *     delivery from a store handed in
 */
function resolveStore(
    given: LaneStore | undefined,
    readData: () => SessionDataConfig,
    follow: FreezeFollower,
): { store: LaneStore; owned: GraphStore | null; unfollow: () => void } {
    if (given !== undefined) {
        return { store: given, owned: null, unfollow: given.followRenumbering?.(follow) ?? (() => undefined) };
    }

    const owned: GraphStore = new GraphStore({
        // A thunk, so a graph holding no edges follows a later `config.set` of the direction.
        directed: () => readData().directed,
        // A thunk, not a value: the element mutates `data.knownFields` in place at run time, and a
        // scale captured here would be the one known field that ignored the change.
        positionScale: () => readData().knownFields.positionScale,
        // The session's own edge counter. A headless session builds one store for its life, so
        // this only matters as the seam `DataManager` uses too: whoever builds stores owns the
        // counter, and no store rewinds it.
        edgeCounter: createEdgeCounter(),
        // The new count is read from the store rather than from the remap, because a remap says
        // where each old row went and not how many rows there now are. Reading it here is safe
        // and cheap: a freeze in delivery answers `getSnapshot()` from the snapshot it is
        // delivering rather than freezing again.
        onNodeRemap: (remap) => {
            follow.nodes(remap, wholeGraph(owned).nodeCount);
        },
        onEdgeRemap: (remap) => {
            follow.edges(remap, wholeGraph(owned).edgeCount);
        },
        onReplaced: () => undefined,
    });

    return { store: owned, owned, unfollow: () => undefined };
}

/**
 * Settle which acceleration controller the session publishes from, and whether it is the
 * session's to dispose.
 * @param given - the controller a caller handed in, if any
 * @param policy - the policy a controller built here runs under
 * @param minNodes - the threshold a controller built here runs under, or undefined for the default
 * @returns the controller, and the same object again when this call allocated it
 */
function resolveAcceleration(
    given: AccelerationControllerLike | undefined,
    policy: AccelerationPolicy,
    minNodes: number | undefined,
): { controller: AccelerationControllerLike; owned: AccelerationController | null } {
    if (given !== undefined) {
        return { controller: given, owned: null };
    }

    // Built, not started: probing is deferred to the first read of `session.capabilities`, so a
    // session that nobody asks about the hardware never reaches for it.
    const owned = new AccelerationController(minNodes === undefined ? { policy } : { policy, minNodes });

    return { controller: owned, owned };
}

/**
 * Read attribute values the way a filter and a time window address them.
 *
 * A filter names an attribute by its published path -- `data.type`, the same string
 * `data.attributes()` reports -- while a record bag is keyed by the key the record arrived with.
 * The prefix is what separates the two, and stripping it here is what keeps every other caller
 * from having to know that the session's attributes all live under one root today.
 * A run's value (`results.<run>.<field>`, the run named by its id or its algorithm) is read
 * through the source the style layers read, so a rule over a run's value holds the elements a
 * binding on that value paints.
 * @param records - Where the attribute bags are read.
 * @param readSnapshot - Reads the snapshot the indices address.
 * @param kindsOf - Which halves carry a path, as {@link fieldKindsOf} answers.
 * @param elements - The style layers' value source, read through a call: it is built later.
 * @returns The value source.
 */
function valueSourceOf(
    records: SessionRecordSource,
    readSnapshot: () => GraphSnapshot,
    kindsOf: (path: Path) => readonly string[],
    elements: () => Pick<SessionSelectorSource, "nodeValue" | "edgeValue">,
): FilterValueSource {
    const keyOf = (path: Path): string =>
        path.startsWith(ATTRIBUTE_PREFIX) ? path.slice(ATTRIBUTE_PREFIX.length) : path;
    // A run's value, every value under `graphty.` (an end's node value, a degree, a file's style
    // value) and under `store.` (a note value) are the style source's to read.
    const isResult = (path: Path): boolean =>
        path.startsWith("results.") || path.startsWith("graphty.") || path.startsWith("store.");

    return {
        nodeValue: (index: number, path: Path): unknown =>
            isResult(path)
                ? elements().nodeValue(index, path)
                : records.nodeAttributes(index, readSnapshot().ids.idOf(index))?.[keyOf(path)],
        // An edge's endpoints are read from the snapshot when the record holds nothing under the
        // key, as a style selector reads them: the importer removes the keys they arrived under.
        edgeValue: (index: number, path: Path): unknown =>
            isResult(path)
                ? elements().edgeValue(index, path)
                : (edgeAttributeOf(records, index, keyOf(path)) ?? edgeEndpointOf(readSnapshot(), index, keyOf(path))),
        halvesOf: (path: Path) => {
            const kinds = kindsOf(path);
            return { node: kinds.includes("node"), edge: kinds.includes("edge") };
        },
    };
}

/**
 * Which halves carry a value path: a run field's declared kinds, the kinds of the data attribute
 * at that path, or for a value graphty-element provides, the kinds it is on.
 * @param path - `results.<run>.<field>`, `data.<field>`, either read at an edge's end, a degree,
 *     a note value or a file's style value.
 * @param data - The session's data surface.
 * @param fieldsOf - A run's published fields, or undefined when it has no result.
 * @returns The kinds, `"node"`, `"edge"` or both.
 */
function fieldKindsOf(
    path: Path,
    data: SessionData,
    fieldsOf: (run: RunId) => readonly { readonly name: string; readonly kind: string }[] | undefined,
): readonly string[] {
    // Only edges have ends: an end path is on the edges when its node path is on the nodes.
    const end = edgeEndPathOf(path);
    if (end !== undefined) {
        return fieldKindsOf(end.node, data, fieldsOf).includes("node") ? ["edge"] : [];
    }

    if (noteFieldOf(path) !== undefined) {
        return ["node", "edge"];
    }

    if ((STRUCTURE_PATHS as readonly string[]).includes(path) || path === MEMBERS_PATH) {
        return ["node"];
    }

    if (RECORD_PATHS.includes(path)) {
        return data.readableKinds(path);
    }

    if (path.startsWith("results.")) {
        const rest = path.slice("results.".length);
        const dot = rest.indexOf(".");
        const field = rest.slice(dot + 1);

        return (fieldsOf(rest.slice(0, dot)) ?? [])
            .filter((descriptor) => descriptor.name === field)
            .map((descriptor) => descriptor.kind);
    }

    if (!path.startsWith(ATTRIBUTE_PREFIX)) {
        return [];
    }

    const name = path.slice(ATTRIBUTE_PREFIX.length);
    return (["node", "edge"] as const).filter((kind) => data.hasColumn(kind, name));
}

/**
 * Which connected component each node belongs to, as the scope resolver and a component filter
 * read it.
 *
 * Built from the statistics the session already maintains rather than walked again, and held
 * against the snapshot it was built from: the readers are a scope resolution and a filter pass,
 * and both of those can be asked for repeatedly while nothing about the graph has moved.
 * @param data - The session's data surface.
 * @returns A reader for the labels.
 */
function componentLabelsOf(data: SessionData): () => ComponentLabels {
    let against: GraphSnapshot | null = null;
    let held: ComponentLabels = { labels: new Int32Array(0), count: 0 };

    return (): ComponentLabels => {
        const snapshot = wholeGraph(data.store);

        if (against !== snapshot) {
            // The whole graph's: a component filter reads every node, not what it shows.
            const { components } = data.statistics({ scope: "all" });
            const labels = new Int32Array(snapshot.nodeCount);

            for (let index = 0; index < snapshot.nodeCount; index++) {
                labels[index] = components.componentOf(snapshot.ids.idOf(index)) ?? 0;
            }

            against = snapshot;
            held = { labels, count: components.count };
        }

        return held;
    };
}

// ---------------------------------------------------------------------------------------------
// The style stack
// ---------------------------------------------------------------------------------------------

/** The states each live repaint follows: one wakes only for a layer reading its own. */
const HOVER_STATES: readonly ElementState[] = ["hovered"];
const PEEK_STATES: readonly ElementState[] = ["peeked"];
const PIN_STATES: readonly ElementState[] = ["pinned"];
const SELECTION_STATES: readonly ElementState[] = ["selected", "hovered"];
const WINDOW_STATES: readonly ElementState[] = ["ghosted", "filteredOut", "outsideWindow"];

/** Which bytes each of {@link WINDOW_STATES} is read from. */
const STATE_BYTES = { ghosted: "ghosts", filteredOut: "filtered", outsideWindow: "outside" } as const;

/**
/** No element layers. */
const NO_LAYERS: readonly LayerSpec[] = Object.freeze([]);

/** A session's selection ring layer, kept while what made it stands. */
interface SelectionLayers {
    /**
     * The transient layers: the selection's ring while the starting rows are off.
     * @param look - The selection settings, or undefined for the defaults.
     * @param rows - Whether the starting rows are on.
     * @returns The same array while the settings' values stand, so it compiles once and an incremental
     *     repaint keyed by the stack is kept.
     */
    transient(look: Partial<GraphSelectionStyleConfig> | undefined, rows: boolean): readonly LayerSpec[];
}

/**
 * The layer that marks a selected node while the starting rows are off: a ring outside the node's
 * border (`node.outerBorder*`) in the selection settings' color and opacity, `(scale - 1) / 2` wide,
 * as the starting Selected row draws it. With the starting rows on, that row draws the selection
 * and this layer is not drawn; nor is it with settings that draw no ring (opacity 0, or a scale of
 * 1). One per session, keyed by the settings' values, not their object: the settings read back as
 * a new object on every read while unset.
 * @returns The session's selection layers.
 */
function selectionLayers(): SelectionLayers {
    let ring: { key: string; layers: readonly LayerSpec[] } | null = null;
    const ringOf = (
        look: Partial<GraphSelectionStyleConfig> | undefined,
        rows: boolean,
    ): readonly LayerSpec[] => {
        // A project's setting may hold only the fields a caller named: the rest are the defaults.
        const style = { ...DEFAULT_SELECTION_STYLE, ...look };
        // A ring that draws nothing (opacity 0, or no wider than the node) is no layer: on top of the stack it would
        // write its channels over a ring a consumer's own layer draws on the selection, as the selection halo it
        // replaced never did.
        const drawsNothing = style.opacity <= 0 || style.scale <= 1;
        const key = rows || drawsNothing ? "none" : JSON.stringify([style.color, style.scale, style.opacity]);
        if (ring?.key !== key) {
            const layers: readonly LayerSpec[] =
                rows || drawsNothing
                    ? NO_LAYERS
                    : Object.freeze([
                          {
                              name: "Selected nodes",
                              source: { by: "user" },
                              target: "node",
                              selector: { match: "state", state: "selected" },
                              set: {
                                  "node.outerBorderColor": style.color,
                                  "node.outerBorderWidth": Math.max(0, (style.scale - 1) / 2),
                                  "node.outerBorderOpacity": style.opacity,
                              },
                          },
                      ]);
            ring = { key, layers };
        }

        return ring.layers;
    };

    return {
        transient: ringOf,
    };
}

/**
 * Every path this session can answer for one kind of element.
 * @param data - The session's data surface, which lists the attributes.
 * @param runs - The runs, which publish the rest.
 * @param target - Whether the asking layer paints nodes or edges.
 * @returns The paths, attributes first.
 */
function answerablePaths(data: SessionData, runs: RunsApi, target: "node" | "edge"): readonly Path[] {
    const paths: Path[] = [];

    for (const attribute of data.columns()) {
        if (attribute.kind === target) {
            paths.push(attribute.path);
        }
    }

    paths.push(...runFieldPaths(runs, target));

    // Every node's structure (its degree; in and out degree on a directed graph) is answered from
    // the snapshot, with no run.
    if (target === "node") {
        paths.push(...structurePaths(data));
    }

    // An edge's endpoints are answered from the snapshot, whichever keys its record arrived with.
    if (target === "edge") {
        for (const endpoint of ["data.source", "data.target"]) {
            if (!paths.includes(endpoint)) {
                paths.push(endpoint);
            }
        }
    }

    return paths;
}

/**
 * The paths the runs publish for one kind of element, each bound to its run.
 * @param runs - The runs.
 * @param target - Nodes or edges.
 * @returns The paths, in run order.
 */
function runFieldPaths(runs: RunsApi, target: "node" | "edge"): Path[] {
    const paths: Path[] = [];
    for (const run of runs.list()) {
        for (const field of run.fields) {
            if (field.kind === target) {
                // A field declared by its algorithm names the run as "$" until bound to this one.
                paths.push(bindResultPath(field.path, run.id));
            }
        }
    }

    return paths;
}

/**
 * The structural node values this graph answers: degree, and in and out degree when any edge is directed.
 * @param data - The session's data surface.
 * @returns The paths.
 */
function structurePaths(data: SessionDataApi): readonly Path[] {
    const { directedness } = data.statistics({ scope: "all" });
    return directedness === "directed" || directedness === "mixed" ? STRUCTURE_PATHS : ["graphty.degree"];
}

/**
 * The structural value a bare name means when no column and no run's field is named that:
 * `degree` reads `graphty.degree`, `indegree`, `in_degree` or `in-degree` reads `graphty.inDegree`.
 * @param name - The name's last segment, in lower case.
 * @param data - The session's data surface.
 * @returns The path, or undefined.
 */
function structureCandidate(name: string, data: SessionData): Path | undefined {
    const plain = name.replaceAll(/[-_]/g, "");
    return structurePaths(data).find((path) => path.slice("graphty.".length).toLowerCase() === plain);
}

/**
 * Whether a path names a value this session answers on one kind of element: an attribute, a
 * run's field or a node's structure.
 *
 * Every attribute's path, and an edge's endpoints, are `data.` paths, and a structure value is
 * never one. So no path is checked by describing the attributes, a walk of every node and edge
 * record with its figures: a `data.` path asks the records for that one name, which stops at the
 * first record carrying it (50,000 nodes and 500,000 edges: 70 ms on the first encode, issue
 * #11585), and any other path is a run's or the structure's. A run's own suggested layer is
 * checked just after the run has moved the tick the description is cached on (3,214 nodes and
 * 36,906 edges: over 200 ms at a 6x CPU throttle).
 * @param data - The session's data surface.
 * @param runs - The runs.
 * @param path - The path.
 * @param target - Nodes or edges.
 * @returns Whether it is answered.
 */
function answersReadable(data: SessionData, runs: RunsApi, path: Path, target: "node" | "edge"): boolean {
    // An edge's endpoints are always answered, from the snapshot, so they describe nothing.
    if (target === "edge" && (path === "data.source" || path === "data.target")) {
        return true;
    }

    if (runFieldPaths(runs, target).includes(path)) {
        return true;
    }

    if (path.startsWith(ATTRIBUTE_PREFIX)) {
        return data.hasColumn(target, path.slice(ATTRIBUTE_PREFIX.length));
    }

    return target === "node" && structurePaths(data).includes(path);
}

/**
 * What a rule reads that nothing answers, with the readable values each unknown path may have
 * meant: those whose catalog name is the path's last name, ignoring case, else
 * the node structure value of that name.
 * @param where - The rule.
 * @param read - The paths it reads, as its compile records them.
 * @param paths - What this session answers.
 * @param data - The session's data surface, for the readable values.
 * @returns The check.
 */
function ruleCheckOf(where: Query, read: readonly Path[], paths: PathDirectory, data: SessionData): RuleCheck {
    const answered = (p: Path): boolean => paths.answers(p, "node") || paths.answers(p, "edge");
    const missing = read.filter((path) => !answered(path) && !answered(ATTRIBUTE_PREFIX + path));
    if (missing.length === 0) {
        return { unknown: [] };
    }
    const values = data.readableValues().filter((value) => value.end === undefined && value.path !== "id");
    const unknown = missing.map((path) => {
        const name = (path.split(".").at(-1) ?? path).toLowerCase();
        const candidates = values
            .filter((value) => [value.plainName, value.technicalName].some((each) => each.toLowerCase() === name))
            .map((value) => value.path);
        // A node's structure is the fallback: a column or a run's field of that name is what the
        // reader made, and the two would leave the rule with no one rewrite.
        const structure = candidates.length === 0 ? structureCandidate(name, data) : undefined;
        return { path, candidates: structure === undefined ? [...new Set(candidates)] : [structure] };
    });
    if (unknown.some((each) => each.candidates.length !== 1)) {
        return { unknown };
    }
    const to = new Map(unknown.map((each) => [each.path, rulePath(each.candidates[0])]));
    return { unknown, suggestion: renamePaths(where, (path) => to.get(path)) };
}

/**
 * Which paths a layer may name, and what it might have meant instead.
 *
 * A path nothing answers is not a refusal: a selector naming a run that has not been started is
 * a correct selector over a session that will answer it later. It is REPORTED, so that a
 * consumer can say why a layer paints nothing rather than showing a confident empty screen.
 * @param data - The session's data surface.
 * @param runs - The runs this session holds.
 * @param sourceSteps - Whether the source-steps experiment is on, under which `graphty.draft` answers.
 * @returns The directory.
 */
function pathDirectoryOf(data: SessionData, runs: RunsApi, sourceSteps: () => boolean): PathDirectory {
    return {
        // A note value is always answerable: it reads nothing until a note names the element. So is
        // `graphty.draft` under the source-steps experiment: it reads nothing until a draft is drawn.
        answers: (path: Path, target: "node" | "edge"): boolean => {
            const end = edgeEndPathOf(path);
            if (end !== undefined) {
                return target === "edge" && answersReadable(data, runs, end.node, "node");
            }

            if (path === DRAFT_PATH && sourceSteps()) {
                return true;
            }

            if (path === MEMBERS_PATH) {
                return target === "node";
            }

            return noteFieldOf(path) !== undefined || answersReadable(data, runs, path, target);
        },
        candidates: (_path: Path, target: "node" | "edge"): readonly Path[] => answerablePaths(data, runs, target),
    };
}

/**
 * The paths a find reads on one kind of element: every readable value it carries, run results
 * included, but the node id and the node values read at an edge's ends.
 * @param data - The session's data surface.
 * @param kind - Nodes or edges.
 * @returns The paths, in `data.readableValues()` order.
 */
function searchedPaths(data: SessionData, kind: "node" | "edge"): readonly Path[] {
    return data
        .readableValues()
        .filter((value) => value.on === kind && value.from !== "element" && value.end === undefined)
        .map((value) => value.path);
}

/**
 * The words one column goes by, for a legend that says "Connections" rather than
 * "results.degree.value".
 * @param data - The session's data surface.
 * @param runs - The runs this session holds.
 * @returns A reader for the words, answering undefined for a path nothing in the session names.
 */
function fieldWordsOf(
    data: SessionData,
    runs: RunsApi,
): (path: Path, target: "node" | "edge") => FieldWords | undefined {
    return (path: Path, target: "node" | "edge"): FieldWords | undefined => {
        for (const attribute of data.columns()) {
            if (attribute.path === path && attribute.kind === target) {
                return { plainName: attribute.plainName, technicalName: attribute.technicalName };
            }
        }

        for (const run of runs.list()) {
            for (const field of run.fields) {
                if (bindResultPath(field.path, run.id) === path && field.kind === target) {
                    return {
                        plainName: field.plainName,
                        technicalName: field.technicalName,
                        result: { algorithm: run.algorithm, field: field.name },
                    };
                }
            }
        }

        // What a shown source draft does to each element (source-steps).
        if (path === DRAFT_PATH) {
            return { plainName: "Draft", technicalName: "draft" };
        }

        // The values graphty-element keeps itself: a node's degrees.
        const structure = target === "node" ? STRUCTURE_VALUES.find((each) => each.path === path) : undefined;
        return structure === undefined
            ? undefined
            : { plainName: structure.plainName, technicalName: structure.technicalName };
    };
}

/**
 * Each group's place by size in one run, from 1 for the largest, read from the run's `sizes`
 * table -- the order its summary and its page columns rank the groups in.
 * @param runs - The session's runs.
 * @returns The reader, keyed by the group as a category name.
 */
function groupRanksOf(runs: RunsApi): (runId: RunId) => ReadonlyMap<string, number> | undefined {
    return (runId: RunId): ReadonlyMap<string, number> | undefined => {
        const sizes = runs.get(runId)?.result?.graph.sizes;

        return Array.isArray(sizes)
            ? new Map((sizes as readonly { readonly group: unknown }[]).map((row, at) => [String(row.group), at + 1]))
            : undefined;
    };
}

/**
 * The run id behind any of the three ways a caller names a run.
 * @param ref - The run, its result, or its id.
 * @returns The run id.
 */
function runIdOf(ref: RunRef): RunId {
    if (typeof ref === "string") {
        return ref;
    }

    return "runId" in ref ? ref.runId : ref.id;
}

/**
 * Where `styles.encode()` and `styles.highlight()` look a run up.
 *
 * Handed in rather than assumed, because a session that cannot resolve a run must refuse to write
 * a layer bound to one: the layer would carry a selector matching nothing and say nothing about
 * why.
 * @param runs - The runs this session holds.
 * @returns The source.
 */
function encodingSourceOf(runs: SessionRunsApi): EncodingSource {
    return {
        run: (ref: RunRef): EncodingRun | undefined => runs.get(runIdOf(ref)),
        runIds: (): readonly RunId[] => runs.list().map((run) => run.id),
        defaultLayerName: (id: RunId): string | undefined => runs.defaultLayerName(id),
    };
}

/**
 * The dense index of one node, for an explanation addressed by id.
 * @param readSnapshot - Reads the snapshot the indices address.
 * @returns The reader, answering undefined for an id this session holds no node for.
 */
function nodeIndexOf(readSnapshot: () => GraphSnapshot): (id: NodeId) => number | undefined {
    return (id: NodeId): number | undefined => {
        const index = rowOfEitherSpelling(readSnapshot().ids, id);

        return index === INVALID_INDEX ? undefined : index;
    };
}

/**
 * The dense index of one edge, for an explanation addressed by id.
 *
 * The endpoint-pair index behind it is built once per snapshot and thrown away the moment a
 * freeze replaces one: an id map built from the graph as it was would answer confidently about
 * a row that now belongs to somebody else.
 * @param readSnapshot - Reads the snapshot the indices address.
 * @returns The reader, answering undefined for an id this session holds no edge for.
 */
function edgeIndexOf(readSnapshot: () => GraphSnapshot): (id: EdgeId) => number | undefined {
    let against: GraphSnapshot | null = null;
    let space: MaskIdSpace<EdgeId> | null = null;

    return (id: EdgeId): number | undefined => {
        const graph = readSnapshot();

        if (against !== graph || space === null) {
            against = graph;
            space = edgeSpaceOf(graph);
        }

        const index = space.indexOf(id);

        return index === INVALID_INDEX ? undefined : index;
    };
}

/**
 * The renderer's reads of edges, with `edge.colorFrom` resolved: an edge that takes its color from
 * an end node is handed that node's painted `node.color` as its `edge.color`, and a pass that
 * repaints a node repaints the edges that follow it, so the line keeps up with the node.
 * @param engine - The repaint engine.
 * @param indexedBy - The snapshot whose rows the engine's indices are, or null before the first pass.
 * @returns The edge style and the edges the last pass painted.
 */
function edgeColorsFromNodes(
    engine: RepaintEngine,
    indexedBy: () => GraphSnapshot | null,
): { styleOf: (index: number) => ResolvedStyle; lastPainted: () => ArrayLike<number> } {
    // Set once any edge has been read with `edge.colorFrom`, so a graph that never uses it pays nothing per node pass.
    // ponytail: never cleared, so a removed colorFrom layer keeps the O(degree) walk below; clear it when that shows.
    let followed = false;
    // The color each node's edges were last given, by row, in the snapshot `seenIn`. A pass that repaints a node
    // without changing its color (a layer that sets only its size) repaints none of its edges: marking every edge at
    // every repainted node repainted about 150,000 of 200,000 edges on a node-only layer toggle (issue #11869).
    let seen = new Map<number, string | undefined>();
    let seenIn: GraphSnapshot | null = null;
    const seenFor = (graph: GraphSnapshot): Map<number, string | undefined> => {
        if (seenIn !== graph) {
            seen = new Map();
            seenIn = graph;
        }

        return seen;
    };
    const colorOf = (node: number): string | undefined => asColorValue(engine.styleOf("node", node)["node.color"])?.hex;

    const styleOf = (index: number): ResolvedStyle => {
        const style = engine.styleOf("edge", index);
        const from = style["edge.colorFrom"];
        const graph = indexedBy();
        if (from === undefined || from === "none" || graph === null || index >= graph.edgeCount) {
            return style;
        }

        followed = true;
        const { src, dst } = graph.edgeList();
        const node = from === "source" ? src[index] : dst[index];
        const color = engine.styleOf("node", node)["node.color"];
        // Only a first read records a color: a later one may come in the middle of a pass, before the pass's end
        // below has compared the node's new color with the one its edges were drawn in.
        const handed = seenFor(graph);
        if (!handed.has(node)) {
            handed.set(node, colorOf(node));
        }

        return color === undefined ? style : { ...style, "edge.color": color };
    };

    // Worked out once per pass, at its end, and before any other listener reads it: the engine announces to its
    // listeners in the order they subscribed, and this one subscribes with the session.
    let marked: ArrayLike<number> | null = null;
    engine.onPainted(() => {
        marked = null;
        const edges = engine.lastPainted("edge");
        const nodes = engine.lastPainted("node");
        const graph = indexedBy();
        if (!followed || nodes.length === 0 || graph === null) {
            return;
        }

        const all = new Set<number>(Array.from(edges));
        const { src, dst } = graph.edgeList();
        const handed = seenFor(graph);
        for (let at = 0; at < nodes.length; at++) {
            const node = nodes[at];
            const color = colorOf(node);
            if (handed.has(node) && handed.get(node) === color) {
                continue;
            }

            handed.set(node, color);
            eachAdjacentArc(graph, node, "all", (_other, edge) => {
                const from = engine.styleOf("edge", edge)["edge.colorFrom"];
                const end = from === "source" ? src[edge] : dst[edge];
                if (from !== undefined && from !== "none" && end === node) {
                    all.add(edge);
                }
            });
        }

        marked = all.size === edges.length ? null : Array.from(all);
    });

    const lastPainted = (): ArrayLike<number> => marked ?? engine.lastPainted("edge");

    return { styleOf, lastPainted };
}

/**
 * Wrap the repaint so that a pass over data that has moved prepares its bindings again.
 *
 * A prepared binding's domain, its percentile clamp and its category list are properties of the
 * COLUMN it was prepared against, settled once and then read rather than recomputed. When the
 * graph behind that column is replaced -- a load, a compacting freeze -- they describe data that
 * is gone, and the pass would paint a picture of the previous graph without saying so. The
 * identity of the snapshot is what says it happened, and it is one compare per pass.
 * @param engine - The repaint engine.
 * @param readSnapshot - Reads the snapshot the pass will run against.
 * @returns The repaint the styles API takes, and the invalidation a published run triggers.
 */
function repaintAgainstCurrentData(
    engine: RepaintEngine,
    readSnapshot: () => GraphSnapshot,
): {
    paint: ElementPaint;
    repaint: RepaintEngine["repaint"];
    repaintElements: RepaintEngine["repaintElements"];
    repaintMoved: RepaintEngine["repaintMoved"];
    encoding: RepaintEngine["encoding"];
    encodingRevision: RepaintEngine["encodingRevision"];
    prepare: RepaintEngine["prepare"];
    idle: RepaintEngine["idle"];
    invalidate: () => void;
} {
    let painted: GraphSnapshot | null = null;
    /** The snapshot whose index space the engine's record of what each layer painted is in. */
    let indexedBy: GraphSnapshot | null = null;

    /**
     * Prepare the bindings again when the graph behind them has been replaced.
     *
     * One identity compare, in front of BOTH doors into the pass: a renderer's first draw runs
     * against data that has just arrived, which is the moment a stale domain is most likely and
     * least visible.
     */
    const againstCurrentData = (): void => {
        const graph = readSnapshot();

        if (painted !== graph) {
            engine.invalidate();
            painted = graph;
        }

        // Its own identity rather than `painted`, which a published run clears without the
        // elements being renumbered at all.
        if (indexedBy !== graph) {
            engine.renumbered();
            indexedBy = graph;
        }
    };

    const edgeColors = edgeColorsFromNodes(engine, () => indexedBy);

    return {
        // The renderer's half: reads, plus the first draw. It carries neither `repaint` nor
        // `invalidate`, so a renderer cannot paint behind the stack's back.
        paint: {
            repaintAll: async (stack, context) => {
                againstCurrentData();

                return engine.repaintAll(stack, context);
            },
            styleOf: (target, index) => (target === "edge" ? edgeColors.styleOf(index) : engine.styleOf(target, index)),
            plainText: (target, index, channel) => engine.plainText(target, index, channel),
            meshKeyOf: (target, index) => engine.meshKeyOf(target, index),
            meshStyleOf: (target, key) => engine.meshStyleOf(target, key),
            meshCount: (target) => engine.meshCount(target),
            lastPainted: (target) => (target === "edge" ? edgeColors.lastPainted() : engine.lastPainted(target)),
            lastPaintRowsOnly: () => engine.lastPaintRowsOnly(),
            onPainted: (listener) => engine.onPainted(listener),
            painting: () => engine.painting(),
            problems: () => engine.problems(),
        },
        repaint: async (request, context) => {
            againstCurrentData();

            return engine.repaint(request, context);
        },
        repaintElements: async (stack, dirty, context) => {
            againstCurrentData();

            return engine.repaintElements(stack, dirty, context);
        },
        repaintMoved: async (stack, moved, kept, dirty, context, still) => {
            // The engine carries the record of what each layer was applied to with the rows: this
            // pass repaints too few elements to rebuild it, and a layer needs it to take its paint
            // back once its selector matches nothing. Every binding is settled again, whether or
            // not the snapshot changed, because the engine compares that with what is on screen.
            indexedBy = readSnapshot();
            painted = null;
            againstCurrentData();

            return engine.repaintMoved(stack, moved, kept, dirty, context, still);
        },
        // A READ, so it does NOT re-prepare against current data first. Two reasons, and the
        // second is the load-bearing one. `againstCurrentData` would forget what the pass
        // prepared, and a legend asked for between a data change and the repaint that answers it
        // would report nothing about a picture that is still on screen -- which happens on an
        // ordinary re-run, where the auto-apply policy declines and nothing repaints. And a
        // domain is settled against the element count the pass last sized its stores to, so
        // preparing here rather than in a pass would invent one.
        encoding: (entry) => engine.encoding(entry),
        encodingRevision: () => engine.encodingRevision(),
        // A layer that has never been painted, prepared for a reading ahead of its pass (issue
        // #11770): against current data, as the pass would be, so the pass reuses what it
        // prepares. Declined while the elements wait to be renumbered, which only a pass does.
        prepare: (entry) => {
            const graph = readSnapshot();
            if (indexedBy !== graph) {
                return engine.encoding(entry);
            }

            return engine.prepare(entry, () => {
                if (painted !== graph) {
                    engine.invalidate();
                    painted = graph;
                }
            });
        },
        idle: () => engine.idle(),
        invalidate: (): void => {
            engine.invalidate();
            painted = null;
        },
    };
}

/**
 * Build a graph session.
 *
 * With no arguments it builds a graph of its own: its own store, its own coordinates, its own
 * accelerator, disposed with it. That is the headless case -- a CI job, a Node test, a check on
 * a server -- and it needs no canvas, no GPU and no DOM.
 *
 * The session is the only writer of its graph and settings, which is what makes every change an
 * undoable step: data arrives through `session.data.import`, `addNodes` and `addEdges`, and
 * settings through `session.config.set`.
 * @param options - the starting configuration, the accelerator and how runs execute, each
 *     optional
 * @returns the session
 * @example
 * ```ts
 * import { createGraphSession } from "@graphty/graphty-element/session";
 *
 * const session = createGraphSession();
 * console.log(session.status.counts.nodes, session.data.statistics().components.count);
 * session.dispose();
 * ```
 */
export function createGraphSession(options: CreateGraphSessionOptions = {}): GraphSession {
    // Only the published options, even from a caller the types did not check: a store or a record
    // source handed in would make that caller a second writer of the graph.
    const { config, acceleration, runs, features, limits, workingGraph } = options;
    const ceilings = new RenderLimits(true);
    if (limits !== undefined) {
        ceilings.request(limits);
    }

    // Copied now, as documented: a later setDefaultFeatures, or a change to the caller's array,
    // must not reach a session that already exists.
    const requested = Object.freeze([...(features ?? pageDefaultFeatures())]);
    return buildSession({
        ...(config === undefined ? {} : { config }),
        ...(acceleration === undefined ? {} : { acceleration }),
        ...(runs === undefined ? {} : { runs }),
        ...(workingGraph === undefined ? {} : { workingGraph }),
        features: () => requested,
        ceilings,
    });
}

/**
 * Build the session a `<graphty-element>` draws.
 *
 * The same object {@link createGraphSession} builds, typed so that the render loop can reach the
 * live selection and visibility masks. It is not a privileged session and it holds nothing extra:
 * the difference is a shape one, and it exists because a renderer tests one element at a time
 * where a consumer reads a list of ids.
 * @param options - The store, the record source, the configuration and the accelerator.
 * @param internals - The history clock and queue, which only the element's own tests replace.
 * @returns The session.
 */
export function createElementSession(
    options: ElementSessionOptions = {},
    internals: SessionInternals = {},
): ElementSession {
    return buildSession(options, internals);
}

/**
 * Assemble one session.
 *
 * The order below is the one the three new models force, and the reason is that each of them can
 * name the other two: a scope can be `"selection"` or `"visible"`, a selection can be taken from
 * a scope, and a filter records the scope it walked. So the resolver is built first over readers
 * that reach the other two through a function call, and they are built afterwards holding the
 * resolver itself. Nothing reads through those readers during construction.
 * @param options - What the caller asked for.
 * @param internals - The history clock and queue, when a test replaces them.
 * @returns The session.
 */
/**
 * A time window's attribute and numeric bounds, for comparing two windows.
 * @param window - The window, or null.
 * @param zoneOf - The zone a window's text bounds read in.
 * @returns The bounds, or null for no window.
 */
function windowBoundsOf(
    window: TimeWindow | null,
    zoneOf: (attribute: string) => string | undefined,
): { readonly attribute: string; readonly from: number; readonly to: number } | null {
    if (window === null) {
        return null;
    }

    const zone = zoneOf(window.attribute);

    return { attribute: window.attribute, from: numericBound(window.from, zone), to: numericBound(window.to, zone) };
}

/**
 * A throwaway session for work whose result is read and dropped, with the parent's experiments and
 * no acceleration. Limits only where a caller passes them: a measured report must refuse what the
 * load would (#10365), but the other scratch work never refused a large graph.
 * @param features - The parent's settled experiments.
 * @param options - The data configuration and the ceilings, when the caller needs them.
 * @param options.data - The data configuration.
 * @param options.limits - The ceilings in force.
 * @returns The session; the caller disposes it.
 */
function scratchSessionOf(
    features: EnabledFeatures,
    options: {
        readonly data?: NonNullable<NonNullable<CreateGraphSessionOptions["config"]>["data"]>;
        readonly limits?: CreateGraphSessionOptions["limits"];
    } = {},
): GraphSession {
    return createGraphSession({
        features: [...features.enabled],
        config: { ...(options.data === undefined ? {} : { data: options.data }), acceleration: { policy: "off" } },
        ...(options.limits === undefined ? {} : { limits: options.limits }),
    });
}

function buildSession(options: ElementSessionOptions, internals: SessionInternals = {}): Session {
    let settledFeatures: EnabledFeatures | undefined;
    const requested = options.features ?? ((): undefined => undefined);
    const settleFeatures = (): EnabledFeatures => (settledFeatures ??= resolveFeatures(requested()));
    const ceilings = options.ceilings ?? new RenderLimits(true);
    const sourceStepsOn = (): boolean =>
        (settledFeatures ?? resolveFeatures(requested())).enabled.includes("source-steps");
    const runsOptions = options.runs ?? {};
    // ONE queue for both, whether the host handed one in or not: a filter pass and an algorithm
    // run both read the whole graph, and two queues would let one start while the other is
    // halfway through. A rendered graph hands in the element's own, so a filter also takes its
    // turn among the loads, the layouts and the style passes. A queued command (an import) takes
    // its turn there too, unless the host hands in a scheduler of its own.
    const queue = runsOptions.queue ?? createLocalRunQueue();

    // Built first: the project settings, which the store and the data surface read, live in its
    // `config` slice, and the scope resolver, the visibility model and the style stack live in its
    // other slices and write through it.
    const dispatcher = new Dispatcher({
        definitions: DEFINITIONS,
        ...(internals.now === undefined ? {} : { now: internals.now }),
        scheduler: internals.scheduler ?? runQueueScheduler(queue),
        baselineWindow: internals.baselineWindow === true,
    });
    const readProject = projectConfigReader(dispatcher, resolveDataConfig(options.config?.data));
    dispatcher.services.config = readProject;
    dispatcher.services.sourceSteps = sourceStepsOn;
    const readData = (): SessionDataConfig => readProject().data;
    // A controller handed in is the authority on its own policy: the session does not own it, so
    // it cannot make a configuration value true merely by declaring it.
    const policy = options.acceleration?.policy ?? options.config?.acceleration?.policy ?? ACCELERATION_POLICY_DEFAULT;
    // Undefined stays undefined: a threshold nobody set leaves the controller's built-in
    // per-capability floors in force, and a 0 written here would count as the consumer's own.
    const minNodes = options.acceleration?.minNodes ?? options.config?.acceleration?.minNodes;
    const watchers: Watchers = new Map();
    // Under "batched" a forward add marks its edges as one range key (cosmos-gap.md G4).
    if (internals.batched !== undefined) {
        dispatcher.services.batched = internals.batched;
    }
    dispatcher.services.progress = (change) => {
        publish(watchers, "progress:changed", change);
    };

    // Assigned below, and read only from inside a callback: a store this session built delivers
    // its freeze remaps here, and a freeze cannot happen before the store exists.
    let selection: SelectionOwner | null = null;
    /**
     * The hovered node, else the one selected node: what an `orSelected` hover layer and a union
     * step's `"hovered-or-selected"` follow.
     * @returns The node, or null.
     */
    const focusedNode = (): NodeId | null => {
        const hovered = selection?.hovered ?? null;
        const selected = selection?.nodes ?? [];
        return hovered ?? (selected.length === 1 ? selected[0] : null);
    };
    // Set once the style stack exists: what a selection change repaints.
    let repaintSelected = (_delta?: SelectionDelta): void => undefined;
    // The ring a selected node is drawn with while the starting rows are off.
    const selectionMarks = selectionLayers();
    let repaintGhosts = (_moved?: SlideCounts): void => undefined;
    /** Whether the stack last had a layer selecting `filteredOut` (`styles` `onChange`). */
    let drawsFilteredOut = false;

    // The style stack, late-bound because the runs are built before it and the auto-apply policy
    // hands a run's derived layer to it. A thunk rather than a captured object for the reason the
    // policy's own `styles` member states: a session that paints nothing is a legitimate session,
    // and the stack does not exist yet at the moment the runs are constructed.
    let stack: SessionStylesApi | null = null;
    // Set once the stack exists; until then no layer reads the pointer.
    let repaintHover = (): void => undefined;
    // Set once the style stack exists: draws a source draft again after it changed or was shown otherwise.
    let redrawDraft = (): void => undefined;
    // Set once the style stack exists: takes a drawn draft's After off the graph now.
    let stopAfter = (): void => undefined;
    // Set once the style stack exists: forgets where a closed draft drew its nodes.
    let forgetDraft = (): void => undefined;
    // Settles once the graph draws what the open source draft shows.
    let draftDrawn = (): Promise<void> => Promise.resolve();
    // The draft events waiting for the graph to draw what they say, published in order.
    let draftEvents: Promise<void> | null = null;
    // True while a drawn draft's After dispatches its own writes, which the open draft lets through.
    let drawingAfter = false;
    // True while a draft's After is drawn: the graph is the draft's, and a reader's command that
    // reads or names its elements is refused until Before shows.
    let afterDrawn = false;
    // Moves whenever the selection, the filter, or an element's state a `{match:"state"}` layer reads, moves:
    // the style stack keeps its readings until it does.
    let stateRevision = 0;
    /** Moves with `stateRevision` except when only the selection, the hover or the pins change. */
    let stateRevisionBesidesPointer = 0;
    // Set once the selection and the filter exist: what a `state` leaf and a state layer read.
    let elementInState: NonNullable<FilterSources["inState"]> = () => false;
    // Set with it: one read of the stack with each element state resolved once (`SelectorSource.reading`).
    let readingStates = <T>(read: () => T): T => read();
    // The query engine, late-bound for the same reason: it reads the style layers' selector
    // source, which reads the runs, and the scope and visibility APIs are built before both.
    let query: QueryEngine | null = null;

    const store = resolveStore(options.store, readData, {
        nodes: (remap: U32, count: number) => selection?.remapNodes(remap, count),
        edges: (remap: U32, count: number) => selection?.remapEdges(remap, count),
    });
    // The attribute revisions and the input tick (design/sets 6.2), shared with whoever writes the
    // store's records: the store owner's, so its writes, its freezes and this session's masks and
    // runs all advance one tick.
    const inputs = (store.store as { readonly inputs?: InputCounters }).inputs ?? inputCountersOf(store.store);
    const advanceTick = (): void => {
        inputs.tick.advance();
    };
    /** How many of the input tick's moves were the selection or the hover moving, and nothing else. */
    let pointerTicks = 0;
    const advancePointerTick = (): void => {
        pointerTicks++;
        advanceTick();
    };
    /** How many of its moves were a run's execution starting: its result, when it lands, moves the tick again. */
    let executionTicks = 0;
    const advanceExecutionTick = (): void => {
        executionTicks++;
        advanceTick();
    };
    /**
     * How many of its moves were a result landing that nothing in the stack, the filters or an open
     * filter draft reads: a new run's result, before a layer names it (issue #11696).
     */
    let unreadResultTicks = 0;
    /**
     * How many of its moves were a result landing, read or not: what a reading that reads no run's
     * result can leave out (issue #11798).
     */
    let resultTicks = 0;
    /** How many of its moves were a visibility mask or a peek moving: what no value of an element reads. */
    let viewTicks = 0;
    const advanceViewTick = (): void => {
        viewTicks++;
        advanceTick();
    };
    const acceleration = resolveAcceleration(options.acceleration, policy, minNodes);
    /**
     * The code a run reports when the host names none: the element, the algorithms and the
     * attached accelerator's package.
     * @returns The engine.
     */
    const runEngine = (): EngineVersions =>
        withAcceleratorPackage(RUN_ENGINE, acceleration.controller.accelerator ?? null);
    /**
     * The snapshot one read of the stack (`readingStates`) resolved, kept for the rest of it: a
     * count or a legend reads a value of every element, and each read asked the store for its
     * snapshot again (issue #10227). Null outside a read; empty inside one until first asked.
     */
    let readingGraph: { graph?: WholeSnapshot; results?: Map<RunId, ReturnType<SessionRunsApi["resultOf"]>> } | null =
        null;
    const snapshot = (): WholeSnapshot => {
        if (readingGraph === null) {
            return wholeGraph(store.store);
        }
        readingGraph.graph ??= wholeGraph(store.store);
        return readingGraph.graph;
    };
    /**
     * The input tick with every graph write in it. Only a freeze moves the tick for the rows a
     * write adds, so a write nothing has frozen yet (an import's next chunk) left a reading keyed
     * on the tick answering for the graph before it (issue #11498): freeze it first, as a read of
     * the graph would (straight from the store: a reading's kept snapshot would skip the freeze).
     * @returns The tick.
     */
    const frozenTick = (): number => {
        if ((store.store as { readonly stale?: boolean }).stale === true) {
            wholeGraph(store.store);
        }
        return inputs.tick.value;
    };
    const dataRevision = dataRevisionOf(snapshot, inputs);
    dispatcher.arrangement.bind({
        snapshot,
        get positions() {
            return store.store.positions;
        },
        // The data manager answers from the GraphStore it holds, without freezing: an edge's
        // endpoint left behind by its edge is a row with no record, which "no rows" would lose.
        holdsNoRows: () =>
            store.store instanceof GraphStore ? store.store.holdsNoRows : (store.store.holdsNoRows ?? true),
        get stale() {
            return (store.store as { readonly stale?: boolean }).stale === true;
        },
    });
    const slice = (): GraphSlice => dispatcher.state.graph;
    // What the records say, from the `graph` slice every primitive fills, then from a host's own
    // source for rows it wrote some other way.
    const records = sliceRecords(
        slice,
        snapshot,
        () =>
            data.drawnReport() ??
            (slice().values.get("importReport") as LoadReport | undefined) ??
            store.store.lastImport ??
            null,
        options.records ?? null,
    );
    const data = new SessionData(
        store.store,
        records,
        readData,
        {
            applier: () => {
                const send = dispatcher.capturedDispatch();
                return (mutation) => send({ op: "data.apply", mutation });
            },
            importer: (options) => dispatcher.capturedDispatch(options),
            folder: () => {
                const send = dispatcher.capturedDispatch();
                const routed = dispatcher.routing;
                return (command) => {
                    const top = dispatcher.history.stepAt(dispatcher.history.position - 1);
                    // Inside a routed verb it is part of that verb's step. With no step to join it
                    // is written as setup, which becomes the baseline while nothing is recorded.
                    if (routed) {
                        return send(command);
                    }
                    return top === undefined
                        ? send({ op: "batch", steps: [command], setup: true })
                        : dispatcher.transaction("Staged a source", (tx) => tx.dispatch(command), {
                              after: top.id as HistoryStepId,
                          });
                };
            },
            loadLine: loadLineOf(dispatcher),
            holdDrawn: () => dispatcher.arrangement.engine?.holdDrawn?.(new Set(dispatcher.state.graph.nodes.keys())),
            edgeMeaning: (counter) => dispatcher.services.data?.edgeMeaning?.(counter),
            ceilings,
            slice,
            measure: async (command, config) => {
                // Held to the ceilings in force, so the report's tooLarge agrees with the load (#10365).
                // Read without settling, like the other experiment checks here: measuring a draft must
                // not fix the session's experiments before its first load does.
                const features = settledFeatures ?? resolveFeatures(requested());
                const measured = async (load: SessionCommand): Promise<LoadReport> => {
                    const scratch = scratchSessionOf(features, { data: config, limits: ceilings.effective });
                    try {
                        await dispatcherOf(scratch).dispatch(load);
                        const report = scratch.data.lastImport();
                        if (report === null) {
                            throw new GraphtyError({
                                code: "E_INTERNAL",
                                source: "data",
                                message: "A measured load finished without a report.",
                            });
                        }
                        return report;
                    } finally {
                        scratch.dispose();
                    }
                };
                // Under source-steps a replacing load is measured by the step the load dispatches, so
                // the draft's report is the one the load leaves (#10905). A load that step refuses as
                // too large leaves no report; the ingest's dry run says what the refusal carries.
                // ponytail: a merge keeps the ingest's dry run against the parent's graph (`measure`);
                // measuring it as a step needs the parent's sources and copies in the scratch session.
                if (!features.enabled.includes("source-steps") || command.mode === "merge") {
                    return measured(command);
                }
                try {
                    return await measured(compileCommand(command, {}, config.knownFields));
                } catch (error) {
                    if (error instanceof GraphtyError && error.code === "E_TOO_LARGE") {
                        return measured(command);
                    }
                    throw error;
                }
            },
            declare: (column, declaration) => dispatcher.dispatch({ op: "data.declare", column, declaration }),
            setSource: (source, sources) =>
                dispatcher.dispatch({ op: "data.setSource", source, ...(sources === undefined ? {} : { sources }) }),
            declarations: () => dispatcher.state.attributes,
            label: (path, value, label) => dispatcher.dispatch({ op: "data.label", path, value, label }),
            valueLabels: () => dispatcher.state.valueLabels,
            progress: (change) => {
                publish(watchers, "progress:changed", change);
            },
            send: (command, stamp) => dispatcher.dispatch(command, stamp),
            emit: (event, detail) => {
                if (event !== "data:draft-changed") {
                    publish(watchers, event, detail);
                    return;
                }
                // Drawn before or after the redraw: either way the graph changes under the listener.
                const wasDrawn = afterDrawn;
                redrawDraft();
                const drawn = wasDrawn || afterDrawn;
                const change = detail as SourceDraftChange;
                if (change.reason === "committed" || change.reason === "discarded") {
                    forgetDraft();
                }
                // A change to a drawn After is told once the graph draws it, so a listener reading the
                // graph counts what it shows; the events after it wait their turn, in order.
                const redrawn = drawn && (change.reason === "changed" || change.reason === "displayed");
                if (draftEvents === null && !redrawn) {
                    publish(watchers, "data:draft-changed", change);
                    return;
                }
                const next: Promise<void> = (draftEvents ?? Promise.resolve()).then(async () => {
                    if (redrawn) {
                        await draftDrawn();
                    }
                    publish(watchers, "data:draft-changed", change);
                    if (draftEvents === next) {
                        draftEvents = null;
                    }
                });
                draftEvents = next;
            },
            readers: () => ({
                styles: dispatcher.state.styles,
                runs: dispatcher.state.runs,
                visibility: dispatcher.state.visibility,
            }),
            drawsLayout: () => dispatcher.services.layout !== undefined,
            drawing: {
                // Once drawn and the events saying so are out, so a caller's next act comes after them.
                active: () => afterDrawn,
                drawn: async () => {
                    await draftDrawn();
                    await draftEvents;
                },
                stop: () => {
                    stopAfter();
                },
                resume: () => {
                    redrawDraft();
                },
            },
            references: () => {
                const nodes: NodeId[] = [...dispatcher.state.pins];
                const members: EdgeMember[] = [];
                for (const { note } of dispatcher.state.notes.values()) {
                    for (const target of note.targets) {
                        if ("node" in target) {
                            nodes.push(target.node);
                        } else if ("edge" in target) {
                            members.push(target.edge);
                        }
                    }
                }
                heldBySetsAndRuns(dispatcher.state, nodes, members);
                return { nodes, edges: dispatcher.services.edgeIdentity?.idsOf(members) ?? [] };
            },
        },
        {
            revision: () => inputs.tick.value,
            dataRevision,
            // Read through a call: the resolver is built below.
            resolve: (spec: ScopeInput) => scope.resolveNow(scope.canonical(spec)),
            // And the query engine, below that.
            search: (text, request) => requireQuery(query).search(text, request),
            textTest: (text, mode, target, only) => requireQuery(query).textTest(text, mode, target, only),
            textMatch: (text, mode, target, only) => requireQuery(query).textMatch(text, mode, target, only),
            matchWhere: (where, target) =>
                new Set<NodeId | EdgeId>(
                    target === "node" ? requireQuery(query).nodes(where) : requireQuery(query).edges(where),
                ),
            valuesWhere: (where, target, overlay) => requireQuery(query).values(where, target, overlay),
            unresolvedWhere: (where) => requireQuery(query).unresolvedPathsOf(where),
            // Read through calls: the runs are built below.
            run: (id: RunId) => runs.get(id),
            runIds: () => runs.list().map((run) => run.id),
            // And the value source, below that: the one rules and bindings read.
            valueAt: (kind, index, path) => {
                values ??= valueSourceOf(records, snapshot, fieldKinds, () => elements);
                return kind === "node" ? values.nodeValue(index, path) : values.edgeValue(index, path);
            },
            // Read through calls: the timeline and the visibility are built below.
            timeParsed: (kind, column) => timeline()?.parsedCount(kind, column),
            timeCandidates: () => time.api.candidates(),
            sourceSteps: sourceStepsOn,
            sourceReferences: () =>
                (settledFeatures ?? resolveFeatures(requested())).enabled.includes("source-references"),
            batched: () => internals.batched?.() === true,
            visibleMasks: () => ({ nodes: visibility.masks.nodes(), edges: visibility.masks.edges() }),
            // And the working graph, built below the visibility.
            working: () => working,
        },
    );
    let values: FilterValueSource | undefined;
    // A session that holds a store of its own kind writes it through its own ingest; the element
    // hands its data manager's in instead.
    if (store.store instanceof GraphStore) {
        dispatcher.services.data = headlessDataService(store.store, dispatcher, readData, ceilings);
    }
    // The computed columns, brought up to date by what moves their inputs (`commands/derive.ts`).
    dispatcher.services.derive = () => data.derivedRefresh();
    // While a draft of the sources and steps is open, the data is its: every data write and every
    // move through the history is refused until it is committed or discarded (design 5.6), but for
    // the presentation writes `draftRefusal` lets through (value labels, hiding columns). The
    // computed columns are the exception: they never touch the sources and steps, and their refresh
    // follows the draft's own commit and the runs made while it is open.
    dispatcher.services.refuse = (command) => {
        if (command === "history") {
            return data.draftRefusal();
        }
        if (drawingAfter) {
            return null;
        }
        const refused = afterDrawn ? data.afterRefusal(command) : null;
        if (refused !== null) {
            return refused;
        }
        return command.op.startsWith("data.") && command.op !== "data.derive" ? data.draftRefusal(command) : null;
    };

    const components = componentLabelsOf(data);
    // Kept sets, published as `session.sets`.
    const edgeMember = (id: EdgeId): EdgeMember | undefined =>
        sessionEdgeMember(snapshot(), id, (row) => records.edgeAttributes(row), readData().knownFields.edgeIdPath);
    dispatcher.services.edgeIdentity = {
        member: edgeMember,
        idsOf: (members) => {
            const now = snapshot();
            const counters = now.edges.typed(EDGE_ID_COLUMN, "u32");
            return Array.from(edgeRowsOf(now, members), (row) =>
                row < 0 || counters === null ? undefined : edgeIdOf(counters.data[row]),
            );
        },
        ownId: (id) => {
            const counter = edgeCounterOf(id);
            const row = counter === INVALID_INDEX ? INVALID_INDEX : snapshot().edgeIndexOf(counter);
            return row === INVALID_INDEX ? undefined : records.edgeAttributes(row)?.id;
        },
    };
    // Which halves carry a value path: what a dependency and an attribute filter leaf read.
    const fieldKinds = (path: Path): readonly string[] =>
        fieldKindsOf(path, data, (run) => runs.get(run)?.result?.fields);
    // What a `{ set }` reference names and what "visible" reads, so a door can refuse a chain of
    // references that loops (design/sets 5.2). Read through calls: the sets and the visibility
    // API are built below.
    const dependencies: DependencySources = {
        referent: (id: SetId) => setsStoreOf(sets).get(id)?.definition,
        visibility: () => visibility.rule,
        pathsOf: (where: Query) => requireQuery(query).pathsOf(where),
        shapeOf: (run: RunId) => runs.get(run)?.result?.shape,
        fieldKinds,
    };
    // One resolution cache for the scope resolver and the status reads of its last passes.
    const setsCache = new SetsCache();
    // What status and "Used by" read of a run. Late-bound: the runs are built below.
    const statusRun = (run: Run): StatusRun => ({
        id: run.id,
        label: runs.defaultLayerName(run.id) ?? run.algorithm,
        algorithm: run.algorithm,
        registered: SESSION_CATALOG_TABLES.algorithms().some((descriptor) => descriptor.key === run.algorithm),
        execution: executionOf(run.id),
        scope: run.record.scope,
        scopeMoved: () => run.stale !== null,
        captures: runs.heldOf(run.id),
    });
    // Offers and Memberships. Read through calls: the runs and the scope resolver are built below.
    const offerRun = (run: Run): { id: RunId; label: string; result: Run["result"] } => ({
        id: run.id,
        label: runs.defaultLayerName(run.id) ?? run.algorithm,
        result: run.result,
    });
    const offering = createOffering({
        run: (id: RunId) => {
            const run = runs.get(id);
            return run === undefined ? undefined : offerRun(run);
        },
        runs: () => runs.list().map(offerRun),
        values: (id: RunId) => resultSource(id),
        context: () => scope.contextNow(),
        sets: () => keptSets.list(),
    });
    // Users of sets the element adds from outside the session: its running layout.
    const hostUsers: SetsUsersProvider[] = [];
    const sets = createSetsApi({
        dispatcher,
        edgeMember,
        pairsOrdered: () => pairsOrdered(snapshot()),
        sourceSteps: sourceStepsOn,
        hasNode: (id: NodeId) => snapshot().ids.indexOf(id) !== INVALID_INDEX,
        dependencies,
        offering,
        executionOf: (run: RunId) => executionOf(run),
        runs: {
            get: (id: RunId) => {
                const run = runs.get(id);
                return run === undefined ? undefined : statusRun(run);
            },
            list: () => runs.list().map(statusRun),
        },
        outcome: (record) => outcomeOf(setsCache, record),
        // Read through calls: the scope resolver and the selection are built below.
        // Style layers naming a set are its users too; the stack is built below.
        // So is the visibility filter, once however many of its leaves name the set.
        users: () => [
            ...(stack?.list() ?? []).flatMap((layer) => {
                const named = selectorScope(layer.selector);
                return named === null
                    ? []
                    : [{ user: { kind: "layer" as const, id: layer.id, label: layer.name }, scope: named }];
            }),
            ...(visibility.rule === null
                ? []
                : [{ user: { kind: "filter" as const, label: "Visibility filter" }, scope: visibility.rule }]),
            ...hostUsers.flatMap((provider) => [...provider()]),
            // And notes naming it, labeled with the note's first line (design/notes 5.7). A set a file
            // named is that file's, not this session's set of the same id.
            ...[...dispatcher.state.notes.values()].flatMap((entry) =>
                boundTargets(entry).flatMap((target) =>
                    "set" in target
                        ? [
                              {
                                  user: {
                                      kind: "note" as const,
                                      id: entry.note.id,
                                      label: firstLineOf(entry.note.text),
                                  },
                                  scope: { set: target.set },
                              },
                          ]
                        : [],
                ),
            ),
        ],
        materialise: createMaterialiser({
            snapshot,
            resolve: (spec: Scope) => scope.resolutionOf(spec),
            readingOf: (spec: Scope) => scope.readingOf(spec),
            edgeMember,
            selection: () => ({
                nodes: requireSelection(selection).nodeMembers(),
                edges: requireSelection(selection).edgeMembers(),
            }),
            offering,
        }),
    });
    const keptSets = setsStoreOf(sets);
    // Change notification (design/sets 11): live users of a set re-resolve from here, before any
    // public event. The store owner's side -- freezes and attribute writes -- arrives on the tick.
    const notifier = new SetsNotifier();
    // Moves on every set commit, which moves what a layer naming the set selects with no input tick.
    let setsRevision = 0;
    keptSets.onCommit((changes) => {
        setsRevision++;
        notifier.notify({ kind: "sets", ids: changes.map((change) => change.id) });
    });
    // The attribute fields record edits changed since the graph hook last ran, by element: what
    // lets it repaint only the layers that read them.
    const edited = { node: new Set<string>(), edge: new Set<string>() };
    const stopHearing = inputs.tick.listen((input) => {
        if (input.kind === "attributes") {
            for (const field of input.fields) {
                edited[input.element].add(field);
            }
        }

        notifier.notify(input);
    });
    keptSets.onChange((change) => {
        publish(watchers, "set:changed", change);
    });

    // The token of the result a predicate reads; a result published with none (an executor
    // outside the runs API) stands for itself, so a new result is never read as the old one.
    const executionOf = (run: RunId): string | undefined => {
        const result = runs.get(run)?.result;

        return result === undefined ? undefined : (resultExecutionOf(results, run) ?? `#${identityOf(result)}`);
    };
    // A run's current result as an `item` or `threshold` leaf reads it, by dense index.
    const resultSource = (run: RunId): FilterRunResult | undefined => {
        const result = runs.get(run)?.result;
        if (result === undefined) {
            return undefined;
        }

        return {
            execution: executionOf(run),
            // With what the run's own fields carry from the catalog (a field's unstable names).
            fields: result.fields.map((field) => ({
                ...runs.get(run)?.fields.find((each) => each.name === field.name),
                ...field,
            })),
            ...indexedValuesOf(result, snapshot()),
        };
    };

    /**
     * Pin a scope's cache entry: the kept set's definition, else the canonical scope.
     * @param spec - The scope.
     * @returns Releases the pin.
     */
    const pinScope = (spec: Scope): (() => void) => {
        const key = typeof spec === "object" && "set" in spec ? keptSets.get(spec.set)?.definition : canonicalize(spec);
        return key === undefined ? () => undefined : setsCache.pin(key);
    };

    /**
     * What some loads supplied, as the graph slice records it now.
     * @param keys - The loads' keys.
     * @returns Their node ids and edge ids.
     */
    const suppliedNow = (keys: readonly SourceKey[]): ReturnType<typeof suppliedBy> =>
        suppliedBy(dispatcher.state.graph.values.get(PROVENANCE_VALUE) as Provenance | undefined, keys);

    // The runs a union step's `measure` leaf reads, built once the runs and the planner exist.
    const stepRunsRef: { current?: StepRuns } = {};
    const scopeSources: Parameters<typeof createScopeApi>[0] = {
        snapshot,
        store: store.store,
        sourceSteps: sourceStepsOn,
        components,
        // Read through a call rather than captured: both of these are built below, and the
        // resolver only reaches them when somebody resolves a scope that names them.
        selection: { nodes: () => requireSelection(selection).nodeMembers() },
        visibility: {
            nodes: () => visibility.masks.nodes(),
            edges: () => visibility.masks.edges(),
        },
        match: (where: Query) => requireQuery(query).nodes(where),
        pathsOf: (where: Query) => requireQuery(query).pathsOf(where),
        revisions: inputs.nodes,
        edgeRevisions: inputs.edges,
        executionOf,
        result: resultSource,
        captured: (item: ResultItem) => captureOf(runs.heldOf(item.result), item),
        tick: inputs.tick,
        sets,
        edgeMember,
        fieldKinds: dependencies.fieldKinds,
        matchEdges: (where: Query) => requireQuery(query).edges(where),
        values: valueSourceOf(records, snapshot, fieldKinds, () => elements),
        supplied: suppliedNow,
        waiting: (source: SourceKey) => data.waitingGraph(source),
        focus: () => focusedNode(),
        inState: (state, target, index) => elementInState(state, target, index),
        stateRevision: () => stateRevision,
        // The runs a union step's measure reads: built once the runs and the estimate exist.
        stepRuns: () => stepRunsRef.current,
        edit: () => openEdit(),
        subscribe: (watch) => notifier.subscribe(watch),
        runScopeOf: (run: RunId) => runs.get(run)?.record.scope.spec,
    };
    const scope: ScopeResolver = createScopeApi({ ...scopeSources, cache: setsCache });
    // What a run reads as "visible": what the filter keeps inside the time window, so a run is per
    // window, as its window-moved staleness and the "rerun" results setting promise (#11098). A
    // window narrows nothing else: counts, exports and layouts read `scope`. Its own cache, since
    // the two read masks whose versions are not comparable.
    // ponytail: a second resolution cache (up to its 64 MB bound); share one keyed per mask if it shows.
    const runScope: ScopeResolver = createScopeApi({
        ...scopeSources,
        visibility: {
            nodes: () => visibility.insideMasks.nodes(),
            edges: () => visibility.insideMasks.edges(),
        },
    });

    /** The timeline's hooks, built after the runs it re-runs; read through calls until then. */
    let timeInternals: TimeInternals | null = null;
    const timeline = (): TimeInternals | null => timeInternals;
    const boundZone = (attribute: Path): string | undefined => timeline()?.boundZone(attribute);
    /** Told when the reader changes the selection by hand: the select conditions switch off. */
    let onHandSelection: (() => void) | null = null;
    const visibility = createVisibilityApi({
        snapshot,
        // Read through a call: the working graph is built below.
        dropsHiddenSelection: () => working.enabled,
        // On, nothing outside the view is drawn: no context nodes, no held condition's removals.
        workingGraph: () => working.enabled,
        // A layer selecting `filteredOut` (the Filtered Out starting row) hides or ghosts what the
        // filters leave out, so it is drawn for that layer to decide.
        stylesFilteredOut: () => stylesFilteredOut(dispatcher.state.styles),
        onNotDrawn: (notDrawn) => {
            publish(watchers, "visibility:not-drawn-changed", { notDrawn });
        },
        onDraftsChanged: (open) => {
            publish(watchers, "visibility:draft-changed", { open });
        },
        // Not behind the experiment: a saved window's bounds are instants of the parsed column.
        instants: (path: Path) => timeInternals?.instants(path) ?? null,
        boundZone,
        components,
        dispatcher,
        dependencies,
        // A filter cannot follow the pointer: a union's live references are frozen to the nodes
        // they hold as it is written (design/ui/selection-groups/element-api.md section 7).
        admit: (filter: RuleTree) =>
            mapUnions(scope.admit(filter), (leaf) =>
                freezeLiveReferences(leaf, (reference) => {
                    if (reference === "selection") {
                        return selection?.nodes ?? [];
                    }

                    const focused = focusedNode();
                    return focused === null ? [] : [focused];
                }),
            ),
        scope: (spec: Scope) => scope.leafOf(spec),
        // A condition's union reads its measure steps' runs as the scope API does.
        steps: {
            gate: (step, frame) => stepRunsRef.current?.gate(step, frame) ?? null,
            result: (leaf, frame) => stepRunsRef.current?.result(leaf, frame),
        },
        // The resolver's context turns a capture into bitmaps over the current snapshot.
        captured: (item: ResultItem) => scope.contextNow().captured?.(item),
        watch: {
            subscribe: (watch) => notifier.subscribe(watch),
            signature: (spec: Scope) => scopeSignature(spec, scope.contextNow()),
            pin: (spec: Scope) => pinScope(spec),
        },
        resolveScope: (spec: Scope) => scope.resolveNow(spec),
        match: (where: Query) => requireQuery(query).nodes(where),
        matchEdges: (where: Query) => requireQuery(query).edges(where),
        unresolvedPathsOf: (where: Query) => requireQuery(query).unresolvedPathsOf(where),
        ...(runsOptions.engine === undefined ? {} : { engine: runsOptions.engine }),
        result: resultSource,
        values: valueSourceOf(records, snapshot, fieldKinds, () => elements),
        supplied: suppliedNow,
        own: (source: SourceKey) => data.ownValues(source),
        waiting: (source: SourceKey) => data.waitingGraph(source),
        sourceSteps: sourceStepsOn,
        onChange: (change) => {
            // What the filter keeps is read by the style stack's kept readings (`styles.counts`,
            // `drawnValues`): moved before anyone hears of the change, so a reader answers fresh.
            stateRevision++;
            stateRevisionBesidesPointer++;
            notifier.notify({ kind: "visibility" });
            timeline()?.visibilityChanged(change);
            repaintGhosts();
            publish(watchers, "visibility:changed", change);
        },
        onSlide: (moved) => {
            repaintGhosts(moved);
        },
        onMaskVersion: advanceViewTick,
        selection: {
            current: () => ({
                nodes: requireSelection(selection).nodeMembers().ids(),
                edges: requireSelection(selection).edgeMembers().ids(),
            }),
            replace: (ids, cause) => {
                requireSelection(selection).applyNow(
                    { nodes: [...ids.nodes], edges: [...ids.edges] },
                    "replace",
                    cause,
                );
            },
            onHandChange: (listener) => {
                onHandSelection = listener;
            },
        },
    });

    const defaultScope: Scope = runsOptions.defaultScope ?? "visible";
    /** The result each run last announced, so the tick advances when one is published or cleared. */
    const resultsSeen = new Map<RunId, unknown>();
    /**
     * Advance the tick when the result a run holds is not the one it last held. Read through the
     * session's run, which a re-run replaces, not an announced object.
     * @param id - The run.
     */
    const noteResultTick = (id: RunId): void => {
        const result = runs.get(id)?.result;
        if (result !== resultsSeen.get(id)) {
            resultsSeen.set(id, result);
            if (resultUnread(id)) {
                unreadResultTicks++;
            }
            resultTicks++;
            advanceTick();
        }
    };
    /**
     * A run's scope, refused when it reads a removed set. A layer or filter naming a removed set
     * keeps reading its kept record, but new work over one is refused (design/sets 15.3, item 33).
     * @param spec - The scope.
     * @returns The same scope.
     */
    const attached = (spec: Scope): Scope => {
        if (typeof spec === "object" && ("set" in spec || "define" in spec)) {
            const gone = sets.status(spec).reasons.find((reason) => reason.kind === "missing-set");
            if (gone !== undefined) {
                throw new GraphtyError({
                    code: "E_BAD_COMMAND",
                    message: `The set "${gone.name}" was removed, so a run cannot read it. Restore it or choose another set.`,
                    source: "run",
                    target: { kind: "scope", id: gone.id },
                    details: { scope: spec, reason: "missing-set", id: gone.id, name: gone.name },
                });
            }
        }

        return spec;
    };
    const canned: CannedOutcomes = new Map();
    // What a run compares to tell "the data changed under me" from "my scope moved".
    const dataNow = (): string => dataDigest(dispatcher.state.graph, snapshot);
    // What the live keywords a scope names stand for now, so a saved run can be resolved again
    // under them on open.
    const liveScopeOf = (spec: Scope): { live?: RunLiveScope } => {
        const used = new Set<LiveKeyword>();
        freezeScope(spec, (keyword) => used.add(keyword));
        if (used.size === 0) {
            return {};
        }

        const visible = used.has("visible")
            ? {
                  visible: {
                      filter: visibility.filter,
                      conditions: visibility.conditions,
                      window: visibility.window,
                  },
              }
            : {};
        const selected = used.has("selection")
            ? { selection: frozenSelection(requireSelection(selection).nodeMembers().ids()) }
            : {};
        return { live: { ...visible, ...selected } };
    };
    const runs = createRunsApi({
        queue,
        // Finished runs are the `runs` slice, recorded in this session's history.
        dispatcher,
        catalog: SESSION_CATALOG_TABLES,
        resolveScope: (spec: Scope) => runScope.resolveNow(attached(spec)),
        admitScope: (spec: ScopeInput) => scope.admit(spec) as Scope,
        // A derived run id hashes what a live keyword stands for now, so the same unscoped call
        // under another filter or selection is another result (design/sets 15.3, item 34).
        liveScope: (keyword: LiveKeyword) =>
            keyword === "visible"
                ? { filter: visibility.rule, window: visibility.window }
                : frozenSelection(requireSelection(selection).nodeMembers().ids()),
        scopeFacts: (spec: Scope) => {
            const reading = readingOfScope(spec, referentReading(dependencies)) as EdgeReading;
            const kept = typeof spec === "object" && "set" in spec ? sets.get(spec.set) : undefined;

            const data = dataNow();
            // A run over the visible graph records the time window it was computed in.
            const bounds = spec === "visible" ? windowBoundsOf(visibility.window, boundZone) : undefined;
            // How much the window held: what a run over the visible graph resolves to.
            const inside = bounds === undefined || bounds === null ? null : visibility.windowCounts();
            const window =
                bounds === undefined
                    ? {}
                    : {
                          window:
                              bounds === null || inside === null
                                  ? null
                                  : { ...bounds, nodes: inside.nodes, edges: inside.edges },
                      };

            const live = liveScopeOf(spec);
            return kept === undefined
                ? { reading, dataDigest: data, ...window, ...live }
                : { set: { id: kept.id, revision: kept.revision }, reading, dataDigest: data, ...window, ...live };
        },
        dataDigest: () => dataNow(),
        defaultWeight: () => data.weightKey(),
        acceptedDigest: (id: RunId, ranOn: string) => timeline()?.acceptedDigest(id, ranOn),
        windowNow: () => windowBoundsOf(visibility.window, boundZone),
        acceptedWindow: (id: RunId) => timeline()?.acceptedWindow(id),
        setName: (id: SetId) => sets.get(id)?.name,
        execute: sharingIndexes(
            answeringFromProject(runsOptions.execute ?? refuseToExecute, canned),
            snapshot,
            () => dispatcher.state.graph.token,
        ),
        // Read when a run is defined, so a run records the accelerator attached when it ran.
        engine: runsOptions.engine ?? runEngine,
        defaultScope,
        onExecution: advanceExecutionTick,
        onRemoved: (id: RunId) => {
            resultsSeen.delete(id);
            advanceTick();
            notifier.notify({ kind: "run", run: id });
        },
        // Before a re-run replaces a result, what kept rules, style layers and the visibility filter
        // hold of it is captured onto the run (design/sets 5.2).
        captureHeld: (runId: RunId, prior: HeldCaptures) => {
            const result = resultSource(runId);
            const graph = snapshot();
            const space = edgeSpaceOf(graph);
            const held = heldItems(
                [
                    ...keptSets.list().map((set) => set.definition),
                    ...layerScopesOf(stack, working.enabled),
                    visibility.rule,
                    // A note's item target selects what its run held (design/notes 5.6).
                    ...[...dispatcher.state.notes.values()].flatMap((entry) =>
                        boundTargets(entry).flatMap((target) =>
                            "item" in target ? [{ kind: "item", item: target.item }] : [],
                        ),
                    ),
                ],
                runId,
            );

            return nextCaptures(
                prior,
                held,
                executionOf(runId),
                result === undefined
                    ? undefined
                    : (key) => captureItem(result, key, graph, (row) => edgeMember(space.idOf(row))),
            );
        },
        ...(runsOptions.defaultCaveats === undefined
            ? {}
            : { defaultCaveats: { facts: [], ...runsOptions.defaultCaveats } }),
        // ONE POLICY, EVERY ROUTE. A run paints itself on its first completion, from the encoding
        // its own shape derives -- see `./styles/autoApply` for the six rules and `./styles/derive`
        // for what a shape suggests. It is handed in here rather than called at each door because
        // the console, the panel, an agent's tool call and a bare `runs.start()` all end at this
        // one API, and a decision made at the doors is a decision made more than once.
        styling: createAutoApplyPolicy({
            styles: () => (stack === null ? undefined : { list: () => stack?.list() ?? [] }),
            placement: () => readProject().runPlacement,
            // WHERE A REFUSAL GOES WHEN NOBODY ASKED FOR THE LAYER. The element paints a run's
            // suggestion in the step that records the run, which nobody called for layer by
            // layer, so a refused suggestion has no call site to arrive at. The run is still
            // recorded without it, and the refusal is published here rather than swallowed --
            // a graph that kept its old picture while the element believed it had painted a new
            // one is the silent failure the whole style system exists to replace.
            onProblem: (runId, error) => {
                publish(watchers, "style:problem", {
                    runId,
                    error: isGraphtyError(error)
                        ? error
                        : new GraphtyError({
                              code: "E_INTERNAL",
                              message: `Applying the styling suggested by run "${runId}" failed.`,
                              source: "style",
                              target: { kind: "run", id: runId },
                              cause: error,
                          }),
                });
            },
        }),
        // WHICH LAYERS READ A RUN, which is the question behind "Removes 2 style layers" on a
        // confirmation dialog and behind not leaving a layer pointing at a column that has gone.
        // A layer records the run it came from in its own `source`, so this is a read of the
        // stack rather than a second register that could disagree with it. Late-bound for the
        // same reason the policy above is: the stack is built from this API and cannot exist yet.
        // A layer's removal with its run is planned into the removal's own step, through this
        // dispatcher's style stack; only the question of which layers read a run is asked here.
        layers: {
            bindings: (runId) =>
                (stack?.list() ?? [])
                    .filter((layer) => layer.source.by === "run" && layer.source.runId === runId)
                    .map((layer) => layer.id),
            // The selections whose steps read a run: what its removal leaves waiting.
            readers: (runId) => runReaders(runId),
        },
        onChange: (change) => {
            // The token is minted when the work starts, but the result it stamps is published
            // later (and a re-run clears it when queued). A signature memoized under the tick in
            // between would go on reading the result as it was, so the tick advances again
            // whenever the result a run holds is not the one it last held.
            noteResultTick(change.run.id);

            if (change.phase !== "start" && change.phase !== "progress") {
                notifier.notify({ kind: "run", run: change.run.id });
            }

            publish(watchers, "run:changed", change);
            // The announced record is a snapshot without the progress; the live run holds it.
            const progress = runs.get(change.run.id)?.progress;
            if (progress !== undefined && (change.phase === "progress" || change.phase === "end")) {
                const { completed, total, fraction } = progress;
                publish(watchers, "progress:changed", {
                    task: "run",
                    run: change.run.id,
                    phase: change.phase,
                    completed,
                    total,
                    fraction,
                });
            }
        },
    });

    const readableZone = (zone: string | null | undefined): string | null => (isTimeZone(zone) ? zone : null);
    const time = createTimeApi({
        snapshot,
        workingGraph: () => working.enabled,
        token: () => dispatcher.state.graph.token,
        rewrites: () => dispatcher.graph.rewrites,
        loading: () => dispatcher.services.data?.loading?.() ?? null,
        column: (kind, key) => records.column(kind, key),
        dataRevision,
        values: valueSourceOf(records, snapshot, fieldKinds, () => elements),
        knownFields: () => {
            const known = readProject().data.knownFields;
            // Under source-steps the timeline reads `graphty.time` wherever a built source has a
            // time role (design 3.9): the build has already parsed each source's own column.
            const timed = data.stepsTimed();
            return {
                nodeTimePath: timed.node ? STEPS_TIME : known.nodeTimePath,
                nodeTimeUnit: known.nodeTimeUnit ?? null,
                // A saved zone stays saved with the timeline off or a name this engine lacks, unread.
                nodeTimeParseZone: timed.node ? null : readableZone(known.nodeTimeParseZone),
                nodeTimeEndPath: timed.node ? null : (known.nodeTimeEndPath ?? null),
                nodeTimeSpellsPath: timed.node ? null : (known.nodeTimeSpellsPath ?? null),
                edgeTimePath: timed.edge ? STEPS_TIME : known.edgeTimePath,
                edgeTimeUnit: known.edgeTimeUnit ?? null,
                edgeTimeParseZone: timed.edge ? null : readableZone(known.edgeTimeParseZone),
                edgeTimeEndPath: timed.edge ? null : (known.edgeTimeEndPath ?? null),
                edgeTimeSpellsPath: timed.edge ? null : (known.edgeTimeSpellsPath ?? null),
            };
        },
        declarations: () => dispatcher.state.attributes,
        columns: () =>
            data
                .columns()
                .filter((each) => each.origin !== "result")
                .map((each) => ({ kind: each.kind, name: each.name })),
        dispatcher,
        visibility,
        runs: () => runs.list(),
        digestOf: (spec: Scope) => runScope.resolveNow(spec).digest,
        emit: (event, detail) => {
            publish(watchers, event, detail);
        },
        ...(internals.renderedFrame === undefined ? {} : { renderedFrame: internals.renderedFrame }),
        asDates: (kind, name) => {
            // Converting a column is no source step yet, so under source-steps the column keeps its
            // type: the time role reads its text dates as they are.
            if (sourceStepsOn()) {
                return undefined;
            }
            const column = data.columns().find((each) => each.kind === kind && each.name === name);
            if (column?.type !== "string" || data.previewType({ kind, name }, "date").fails > 0) {
                return undefined;
            }

            return data.setType({ kind, name }, "date");
        },
        settingRoles: (knownFields) => data.settingRoles(knownFields),
    });
    timeInternals = time.internals;
    dispatcher.services.timeFieldChanged = () => {
        publish(watchers, "time:field", { field: time.api.field });
    };

    const results = createResultsApi({
        entry: (id) => runEntry(runs, id),
        entries: () => runs.list().map((run) => toResultsEntry(runs, run)),
    });

    // Notes, published as `session.notes`: a result a note names is known while its run is, and
    // a cite or an item pins the token of its current finished run.
    const noteResult = (id: RunId): { readonly execution: string | undefined } | undefined =>
        runs.get(id) === undefined ? undefined : { execution: executionOf(id) };
    const notes = createNotesApi({
        dispatcher,
        edgeMember,
        status: {
            snapshot,
            visible: {
                node: (row: number) => visibility.masks.nodes().has(row),
                edge: (row: number) => visibility.masks.edges().has(row),
            },
            set: (id: SetId) => keptSets.get(id),
            result: noteResult,
        },
        onChange: (change) => {
            publish(watchers, "note:changed", change);
        },
    });

    // The journal, published as `session.journal`: every command that finishes writes one entry,
    // before its promise resolves, so a run reports its entry by the time it reports done.
    const journal = createJournal({
        engine: runsOptions.engine ?? runEngine(),
        onAppend: (entry) => {
            publish(watchers, "journal:appended", { entry });
        },
    });
    dispatcher.events.executed = (done) => {
        const entry = journal.append(done);
        const run = entry.runId === undefined ? undefined : runs.get(entry.runId);
        if (run instanceof ManagedRun) {
            run.journalId = entry.id;
        }
    };

    // The real columns, read per element and never captured: a compiled selector stays correct
    // across a freeze that renumbers the index space because every lookup starts from the
    // snapshot the session holds NOW.
    const elements: SessionSelectorSource = createSelectorSource({
        snapshot,
        // Inside one read of the stack, each run's result looked up once: a walk reads a run's value
        // for every element, and each read looked the run up again (issue #11868).
        results: (runId) => {
            if (readingGraph === null) {
                return runs.resultOf(runId);
            }
            readingGraph.results ??= new Map();
            if (!readingGraph.results.has(runId)) {
                readingGraph.results.set(runId, runs.resultOf(runId));
            }
            return readingGraph.results.get(runId);
        },
        records,
        sourceSteps: sourceStepsOn,
        draft: (target, id) => {
            const shown = data.shownDraft();
            return shown === null ? undefined : (target === "node" ? shown.nodes : shown.edges).get(id);
        },
        members: membersOf(() => dispatcher.state.graph.values.get(GROUPS_VALUE)),
        notes: createNoteFacts(
            () => dispatcher.state.notes,
            () => dispatcher.lane.writes("notes"),
            snapshot,
        ),
    });
    // ONE query engine, over the same source the style layers read, so a layer selector and a
    // scope, a selection or a filter with the same expression match the same elements.
    const paths = pathDirectoryOf(data, runs, sourceStepsOn);
    query = createQueryEngine({
        snapshot,
        // The input tick less the pointer's, the masks' and the peek's moves: the find index reads
        // data and run values only, so a hover, a filter or a peek between two keystrokes no longer
        // rebuilds it (#10801: at 100k nodes each rebuild took a Find keystroke past 300 ms, and the
        // first find's own mask fill rebuilt it on the second).
        revision: () => inputs.tick.value - pointerTicks - viewTicks,
        elements,
        answers: (path, target) => paths.answers(path, target),
        // Every readable value but the id (read once, as "id") and the node values read at an
        // edge's ends (an edge is found by its ends' names through `edgeNameJoiner`).
        searchPaths: () => searchedPaths(data, "node"),
        edgeSearchPaths: () => searchedPaths(data, "edge"),
        wordsOf: fieldWordsOf(data, runs),
        labelPath: () => {
            const key = readData().knownFields.nodeLabelPath;
            return key === null ? null : `data.${key}`;
        },
        idPath: () => `data.${readData().knownFields.nodeIdPath}`,
        excluded: (target, index) =>
            !(target === "node" ? visibility.masks.nodes() : visibility.masks.edges()).has(index),
    });
    const engine = query;

    // What a peek shows, as dense rows: a freeze that renumbers ends the peek, so they stay put.
    let peekedRows: { readonly node: ReadonlySet<number>; readonly edge: ReadonlySet<number> } | null = null;
    selection = createSelectionApi({
        snapshot,
        scope,
        results,
        ...(options.region === undefined ? {} : { region: options.region }),
        match: (where: Query) => engine.select(where),
        find: (text: string, mode: SelectionTextMode) => engine.find(text, mode),
        // A rule or a text names no scope: what is shown while the working graph is on.
        defaultScope: () => (working.enabled ? "visible" : undefined),
        // With the working graph on, no target selects a node a filter hides (owner decision B).
        filterKeeps: () => (working.enabled ? visibility.passingBytes() : null),
        shownEdges: () => {
            const view = working.view();
            return view.whole ? null : view.edges;
        },
        // A rule reads a file column by its bare name ("minutes"); the published path is the
        // attribute's ("data.minutes"), so a caller can look the column up in `data.attributes()`.
        pathsOf: (where: Query) =>
            engine.pathsOf(where).map((path) => {
                const answered = (p: Path): boolean => paths.answers(p, "node") || paths.answers(p, "edge");
                return !answered(path) && answered(ATTRIBUTE_PREFIX + path) ? ATTRIBUTE_PREFIX + path : path;
            }),
        note: (id: NoteId, target: number | undefined) => {
            const status = notes.status(id);
            return noteMembers(notes.get(id)?.targets ?? [], status, snapshot(), target);
        },
        checkRule: (where: Query) => ruleCheckOf(where, engine.pathsOf(where), paths, data),
        // Read through the compiled stack the counts read, so "select what it paints" picks
        // exactly the elements `styles.counts(id).matched` counts.
        layer: (id: LayerId) => {
            const entry = styles.compiled().find((each) => each.layer.id === id);
            if (entry === undefined) {
                throw new GraphtyError({
                    code: "E_UNKNOWN_LAYER",
                    message: `There is no style layer with the id "${id}".`,
                    source: "style",
                    target: { kind: "layer", id },
                    details: { id },
                });
            }
            const graph = snapshot();
            const { test } = entry.selector;
            const passes = (at: number): boolean => test === null || test(at);
            if (entry.layer.target === "edge") {
                const space = edgeSpaceOf(graph);
                const edges: EdgeId[] = [];
                for (let at = 0; at < graph.edgeCount; at++) {
                    if (passes(at)) {
                        edges.push(space.idOf(at));
                    }
                }
                return { edges };
            }
            const nodes: NodeId[] = [];
            for (let at = 0; at < graph.nodeCount; at++) {
                if (passes(at)) {
                    nodes.push(graph.ids.idOf(at));
                }
            }
            return { nodes };
        },
        records,
        onChange: (delta) => {
            stateRevision++; // not stateRevisionBesidesPointer: only the selection moved
            notifier.notify({ kind: "selection" });
            repaintSelected(delta);
            publish(watchers, "selection:changed", delta);
            // A hover layer that falls back to the selection follows it too.
            repaintHover();
            if (delta.cause === "user") {
                onHandSelection?.();
            }
        },
        onHover: (before, after, drawn) => {
            const nodes = [before, after].flatMap((id) => {
                const at = id === null ? undefined : nodeIndex(id);
                return at === undefined ? [] : [at];
            });
            // An input moved: what a count read before the move is stale now.
            advancePointerTick();
            // A union step reading "hovered-or-selected" follows the pointer.
            notifier.notify({ kind: "hover" });
            repaintStates({ node: nodes, edge: [] }, HOVER_STATES);
            // The pointer moved to another node, or off every node: repaint what a hover layer paints.
            repaintHover();
            publish(
                watchers,
                "selection:hover-changed",
                drawn === undefined ? { before, after } : { before, after, drawn },
            );
        },
        onHoverPreview: (ids) => {
            advancePointerTick();
            repaintStates({ node: ids.flatMap((id) => nodeIndex(id) ?? []), edge: [] }, HOVER_STATES);
        },
        onPeek: (dirty, peeked) => {
            peekedRows =
                peeked === null
                    ? null
                    : {
                          node: new Set(peeked.nodes.flatMap((id) => nodeIndex(id) ?? [])),
                          edge: new Set(peeked.edges.flatMap((id) => edgeIndex(id) ?? [])),
                      };
            advanceViewTick();
            // A layer on the state `"peeked"` draws it: the elements whose state moved repaint.
            repaintStates(dirty, PEEK_STATES);
        },
        // The origin moved with no member: `selection:changed` stays a membership event, so the
        // origin has its own.
        onOriginChange: (origin) => {
            notifier.notify({ kind: "selection" });
            publish(watchers, "selection:origin-changed", { origin });
        },
        onMaskVersion: advancePointerTick,
    });

    // ONE registry for the stack and for the pass that paints from it. Two would let a layer be
    // accepted against a scale the repaint then could not find, which reads as a layer that
    // validated and paints nothing.
    const scales = createScaleRegistry();
    const reportRepaintFailure = (failure: StyleRepaintFailure): void => {
        GraphtyLogger.getLogger(["graphty", "style"]).error("Repaint failed", failure.error, {
            cause: failure.cause,
            code: failure.error.code,
        });
        publish(watchers, "style:repaint-failed", failure);
    };
    // The columnar pass, over the session's own data. It resolves what every element shows and
    // stops there: binding a renderer to those columns is a separate step, and nothing here
    // reaches one.
    const scaleRows = (target: "node" | "edge"): Uint8Array | null => {
        if (!working.enabled) {
            return null;
        }

        const passing = visibility.passingBytes();
        return target === "node" ? passing.nodes : passing.edges;
    };
    const painter = repaintAgainstCurrentData(
        createLayerRepaint({
            nodeCount: () => snapshot().nodeCount,
            edgeCount: () => snapshot().edgeCount,
            elements: { ...elements, reading: (read) => readingStates(read) },
            // `session.hidden`: drawn as not visible over whatever the layers paint.
            // So are the nodes the active layout keeps off the canvas.
            hidden: hiddenRowsOf(
                snapshot,
                bothLists(
                    () => dispatcher.state.visibility.hidden,
                    () => internals.layoutHidden?.() ?? null,
                ),
            ),
            // What makes a run-bound layer cost its RUN rather than the graph: a layer selecting
            // the elements one run measured walks that run's 300 rows, not the graph's 50,000.
            measured: elements.measured,
            scales,
            // What a data spec's pattern entries match, and the names its parts go by.
            columns: (target) => answerablePaths(data, runs, target),
            plainName: (path, target) => fieldWordsOf(data, runs)(path, target)?.plainName,
            // What a data spec's Graph values walk.
            dataGraph: () =>
                dataGraphOf(snapshot(), dispatcher.state.graph.values.get(GROUPS_VALUE), nodeIndexOf(snapshot), (row) =>
                    records.nodeAttributes(row, snapshot().ids.idOf(row)),
                ),
            // With `hideUnpainted` on, what no shown layer paints is not drawn.
            hideUnpainted: () => hidesUnpainted(dispatcher.state.config),
            // A binding's automatic scale reads what the filters show while the working graph is on.
            shown: (target) => scaleRows(target),
            ...(internals.now === undefined ? {} : { now: internals.now }),
            // On every render path: the keys come out the same, and showing a hidden layer re-keys every element
            // to one look, which per element was a fifth of a second at 50,000 nodes (issue #10748). On "objects"
            // hiding a layer over 10,000 nodes interned every row one by one (issue #10323).
            uniformFill: () => true,
            onProblem: (problem) => {
                reportRepaintFailure({
                    cause: "layer",
                    error: new GraphtyError({
                        code: problem.code,
                        message: problem.message,
                        source: "style",
                        target: { kind: "layer", id: problem.layerId },
                    }),
                });
            },
        }),
        snapshot,
    );

    const teardown = new AbortController();
    // The data digest a run records is one pass over the whole graph per data change (about half a
    // second at 100k nodes). It is made while idle after the data moves, a slice at a time with the
    // thread handed back between slices, so neither the run that reads it -- a click on Analyze's
    // Run -- nor an input that lands while it is made waits on the whole pass (#10801).
    // A running layout is not idle: every slice taken while it runs is taken from a frame. A load starts the layout,
    // so the pass of a 10,000-node graph (about 200 ms of slices and sorts) landed in the layout's first second and
    // slowed its landings by a seventh (#11749). The pass waits while the layout runs, and goes on once it rests or
    // is paused; a layout that never rests leaves the digest to be made when a run reads it, as before #10801.
    let digestAsked = false;
    let digesting: object | null = null;
    const live = (): boolean =>
        !teardown.signal.aborted && !(store.store as { readonly isDisposed?: boolean }).isDisposed;
    const layoutStill = async (): Promise<void> => {
        if (session.layout.motion !== "running") {
            return;
        }

        await new Promise<void>((resolve) => {
            const done = (): void => {
                off();
                teardown.signal.removeEventListener("abort", done);
                resolve();
            };
            const off = session.on("layout:motion-changed", ({ motion }) => {
                if (motion !== "running") {
                    done();
                }
            });
            teardown.signal.addEventListener("abort", done);
        });
        // The layout comes to rest inside a frame: the next slice waits for a task of its own, never that frame's.
        await nextTask();
    };
    const digestInSlices = async (graph: ProjectState["graph"]): Promise<void> => {
        // Stopped when the data moves again (a newer pass is asked for) or the session ends.
        const current = (): boolean => live() && dispatcher.state.graph === graph;
        await layoutStill();
        if (!current()) {
            return;
        }

        const work = dataDigestInSlices(graph, snapshot);
        for (let step = work.next(); step.done !== true; step = work.next()) {
            await nextTask();
            await layoutStill();
            if (!current()) {
                return;
            }
        }
    };
    const stopDigesting = inputs.tick.listen(() => {
        if (digestAsked) {
            return;
        }
        digestAsked = true;
        whenIdle(() => {
            digestAsked = false;
            const { graph } = dispatcher.state;
            if (!live() || digesting === graph) {
                return;
            }
            digesting = graph;
            // Made ahead only: a pass that fails leaves the digest to be made when a run reads it.
            digestInSlices(graph)
                .catch(() => undefined)
                .finally(() => {
                    if (digesting === graph) {
                        digesting = null;
                    }
                });
        });
    });
    teardown.signal.addEventListener("abort", stopDigesting);
    // A repaint the element starts on its own has no caller to reject: its failure is logged and
    // published as a coded `style:repaint-failed`, unless the session ending stopped it.
    const repaintFailed =
        (cause: StyleRepaintCause) =>
        (error: unknown): void => {
            if (!teardown.signal.aborted) {
                reportRepaintFailure(repaintFailure(cause, error));
            }
        };
    // A `{match:"state"}` layer reads the selection and the pointer live, which change with no
    // step: each change repaints exactly the elements whose state moved, when a layer reads it.
    const readsState = (states: readonly ElementState[]): boolean =>
        stack
            ?.compiled()
            .some(({ layer: { selector } }) => selector.match === "state" && states.includes(selector.state)) ?? false;
    /** The graph the data hook below last left painted: renumbering freezes then, and its row counts. */
    let paintedThrough: { readonly renumbers: number; readonly nodes: number; readonly edges: number } | null = null;
    const repaintStates = (dirty: ElementIndices, states: readonly ElementState[], rowsOnly = false): void => {
        if (dirty.node.length > 0 || dirty.edge.length > 0) {
            stateRevision++;
            if (states === WINDOW_STATES) {
                stateRevisionBesidesPointer++;
            }
            // A rule reading a state follows it through its live scope.
            notifier.notify({ kind: "state" });
        }
        if (stack === null || (dirty.node.length === 0 && dirty.edge.length === 0) || !readsState(states)) {
            return;
        }

        painter
            .repaintElements(stack.compiled(), dirty, { signal: teardown.signal, report: () => undefined, rowsOnly })
            .catch(repaintFailed("selection"));
    };
    // A drawn source draft: every element reads `graphty.draft` afresh.
    // ponytail: repaints every element per draft act while one is drawn; repaint only the marks
    // that moved if a large graph's drafting feels it.
    const draftMoved = (): void => {
        // Every element's `graphty.draft` moved, as a write to that field would move it: what a rule,
        // a set or a count read of it is stale now.
        const { field } = dependencyOf(DRAFT_PATH) as { readonly field: string };
        inputs.nodes.bump([field]);
        inputs.edges.bump([field]);
        notifier.notify({ kind: "attributes", element: "node", fields: [field] });
        notifier.notify({ kind: "attributes", element: "edge", fields: [field] });
        stateRevision++;
        stateRevisionBesidesPointer++;
    };
    // Ends the draft repaint under way: the graph it reads is about to be written, and another follows.
    let draftPass = new AbortController();
    const repaintDraft = (): void => {
        draftMoved();
        if (stack === null) {
            return;
        }
        draftPass.abort();
        const pass = new AbortController();
        draftPass = pass;
        // The view's layers name elements by the ids they had when it was shown: drawn anew, they may have others.
        stack.refreshDraftView();
        const graph = snapshot();
        const all = (count: number): number[] => Array.from({ length: count }, (_, index) => index);
        // A layer reading the path matched other elements before, as after a note changed.
        painter.invalidate();
        painter
            .repaintElements(
                stack.compiled(),
                { node: all(graph.nodeCount), edge: all(graph.edgeCount) },
                { signal: AbortSignal.any([teardown.signal, pass.signal]), report: () => undefined },
            )
            .catch((error: unknown) => {
                if (!pass.signal.aborted) {
                    repaintFailed("draft")(error);
                }
            });
    };
    // A drawn draft's After (design 5.3): the graph its commit would leave, drawn by writing what the
    // commit would remove, patch and add -- the graph's rows only, never the sources and steps --
    // inside a transaction that is never recorded nor listed as pending. Taking After off aborts it,
    // which puts every row and the arrangement back but for the nodes the reader moved meanwhile,
    // so the history never holds it, and a save takes it off while it writes. While it is on,
    // statistics, the legend and a count read the draft's graph, and a reader's command that would
    // measure or name its elements (a run, a pin, a note) is refused. `marks` is what it was drawn for.
    let after: {
        readonly marks: object;
        /** The nodes the committed graph holds, which a held preview keeps where they are. */
        readonly committed: ReadonlySet<NodeId>;
        readonly abort: () => void;
        readonly ended: Promise<void>;
    } | null = null;
    // Where After last drew the nodes the draft adds, under a held preview: the next After, and the commit, draw
    // them from there.
    const places = new Map<NodeId, { readonly x: number; readonly y: number; readonly z: number }>();
    const keepPlaces = (committed: ReadonlySet<NodeId>): void => {
        const added = [...dispatcher.state.graph.nodes.keys()].filter((id) => !committed.has(id));
        const drawn = added.length === 0 ? null : dispatcher.arrangement.rowsNow(added);
        drawn?.ids.forEach((id, row) => {
            const [x, y, z] = drawn.values.subarray(6 * row + 3, 6 * row + 6);
            if ([x, y, z].every((each) => Number.isFinite(each))) {
                places.set(id, { x, y, z });
            }
        });
        dispatcher.arrangement.engine?.seed?.(places);
    };
    const forgetPlaces = (): void => {
        if (places.size > 0) {
            places.clear();
            dispatcher.arrangement.engine?.seed?.(places);
        }
    };
    // Settles once the graph draws what the draft shows now: After landed, or taken off again.
    let drawing: Promise<void> = Promise.resolve();
    // Whether the graph is still on its way to what the draft shows: the latest drawing has not settled.
    let drawingDraft = false;
    const drawTo = (next: Promise<void>): void => {
        drawing = next;
        drawingDraft = true;
        void next.finally(() => {
            if (drawing === next) {
                drawingDraft = false;
            }
        });
    };
    /**
     * Dispatch one of After's writes through its transaction, past the open draft's refusal.
     * @param tx - The transaction.
     * @param mutation - The write.
     * @returns Settles once it is written.
     */
    const writeAfter = (tx: DispatchScope, mutation: DataMutation): Promise<unknown> => {
        drawingAfter = true;
        try {
            // Beside the queue: drawing After is no operation of the reader's to wait in line.
            return tx.dispatch({ op: "data.apply", mutation }, { beside: true });
        } finally {
            drawingAfter = false;
        }
    };
    const holdDraft = (committed: ReadonlySet<NodeId>): void => {
        const holds = data.draftHolds();
        const added = [...dispatcher.state.graph.nodes.keys()].some((id) => !committed.has(id));
        dispatcher.arrangement.engine?.hold?.(holds ? committed : null, holds && added);
    };
    const drawAfter = (marks: object): void => {
        const drawn = data.draftAfterDiff();
        if (drawn === null) {
            return;
        }
        const { diff, idPath } = drawn;
        draftPass.abort();
        // The After taken off for this one is still rolling back: its rollback lands first, or the
        // two interleave and leave neither graph drawn.
        const prior = drawing;
        let abort = (): void => undefined;
        let land = (): void => undefined;
        const landed = new Promise<void>((resolve) => {
            land = resolve;
        });
        const committed = new Set<NodeId>();
        const held = dispatcher.transaction(
            "source-draft-after",
            async (tx, signal) => {
                abort = (): void => {
                    dispatcher.abort(tx);
                };
                await prior;
                if (signal.aborted) {
                    return;
                }
                for (const id of dispatcher.state.graph.nodes.keys()) {
                    committed.add(id);
                }
                // Held before the first write, so no step moves the reader's graph round a node half added.
                holdDraft(committed);
                const writes: DataMutation[] = [];
                removeAndPatch(diff, (mutation) => writes.push(mutation));
                if (diff.addNodes.length > 0) {
                    writes.push({ kind: "add-nodes", records: diff.addNodes, idPath });
                }
                for (const mutation of writes) {
                    await writeAfter(tx, mutation);
                }
                const ids: Record<string, EdgeId> = { ...diff.kept };
                for (const { mutation, built } of edgeAddsOf(diff.addEdges)) {
                    const before = new Set(dispatcher.state.graph.edges.keys());
                    await writeAfter(tx, mutation);
                    freshEdgeIds(before, dispatcher.state.graph.edges.keys(), built, ids);
                }
                // Taken off while the last write landed: what it drew is gone again.
                if (signal.aborted) {
                    return;
                }
                // The commit names its whole build's ends once its writes land; After reads the same.
                const sealed = dispatcher.state.graph.values.get("importReport") as LoadReport | undefined;
                data.drawnAfter(ids, reportOfBuild(sealed, drawn.after));
                repaintDraft();
                await dispatcher.lane.settled();
                // Again over the rows After wrote: a row newer than the hold is held until then.
                holdDraft(committed);
                land();
                // Held open until After comes off the graph.
                await new Promise((_resolve, reject) => {
                    signal.addEventListener(
                        "abort",
                        () => {
                            reject(signal.reason as Error);
                        },
                        { once: true },
                    );
                });
            },
            // Its before-arrangement is where a layout stood before the draft's elements pushed it;
            // a reader's moves recorded meanwhile are put back over it when it ends.
            { moves: true, unlisted: true },
        );
        // Aborting it is how it ends; a waiter on the drawing is never left waiting.
        // Let go before the next After holds: that one waits for this to end.
        const ended = held
            .catch(() => undefined)
            .finally(() => {
                dispatcher.arrangement.engine?.hold?.(null, false);
                land();
            });
        afterDrawn = true;
        drawTo(landed);
        after = {
            marks,
            committed,
            abort: () => {
                abort();
            },
            ended,
        };
    };
    stopAfter = (): void => {
        if (after === null) {
            return;
        }
        const { abort, committed, ended } = after;
        draftPass.abort();
        if (data.draftHolds()) {
            keepPlaces(committed);
        }
        after = null;
        drawTo(ended);
        afterDrawn = false;
        data.drawnAfter(null);
        abort();
        // The abort queues the arrangement it began from for the next pass; a save made now reads it.
        dispatcher.arrangement.flush();
    };
    // A drawing begun while the last one was landing is waited for too.
    draftDrawn = async (): Promise<void> => {
        let waited: Promise<void> | null = null;
        while (waited !== drawing) {
            waited = drawing;
            await waited;
        }
    };
    forgetDraft = forgetPlaces;
    let draftShown = false;
    redrawDraft = (): void => {
        const shown = data.shownDraft();
        // The marks stand for the draft's state: a new state is drawn afresh.
        const wanted = shown?.side === "after" ? shown.nodes : null;
        if (after !== null && after.marks !== wanted) {
            stopAfter();
        }
        const drawn = wanted !== null && after === null;
        if (drawn) {
            drawAfter(wanted);
        }
        if (after !== null && !drawn) {
            holdDraft(after.committed);
        }
        if (!draftShown && shown === null) {
            return;
        }
        draftShown = shown !== null;
        draftMoved();
        if (drawn && after !== null) {
            // Painted once it lands: a pass over the graph it is still writing meets rows that go.
            return;
        }
        // An After just taken off is still rolling back: painted once its rows are gone.
        void draftDrawn().then(() => {
            if (!teardown.signal.aborted) {
                repaintDraft();
            }
        });
    };
    // A pin or a release moves nodes in or out of a `{ match: "state", state: "pinned" }` layer.
    dispatcher.lane.register("pins", (_rendered, _target, dirty) => {
        const nodes = [...dirty].flatMap((key) => {
            const at = key.startsWith("n:") ? nodeIndex(nodeOfKey(key)) : undefined;
            return at === undefined ? [] : [at];
        });
        repaintStates({ node: nodes, edge: [] }, PIN_STATES);
    });
    // The selection as last repainted, by id, so a change repaints the elements that entered or left
    // it -- however the rows were renumbered since, by an add, a removal or their undo. By row, a
    // change after any of those found every row moved and repainted the whole graph (issue #9164).
    // Kept while no layer reads the selection too: a layer added later paints the selection as it
    // is then, which is the last one remembered here.
    let paintedSelection: { readonly node: Set<NodeId>; readonly edge: Set<EdgeId> } = {
        node: new Set(),
        edge: new Set(),
    };
    const selectedRowOfNode = nodeIndexOf(snapshot);
    const selectedRowOfEdge = edgeIndexOf(snapshot);
    const enteredOrLeft = <TId>(
        before: ReadonlySet<TId>,
        now: ReadonlySet<TId>,
        rowOf: (id: TId) => number | undefined,
    ): number[] => {
        const rows: number[] = [];
        for (const [from, to] of [
            [before, now],
            [now, before],
        ] as const) {
            for (const id of from) {
                const row = to.has(id) ? undefined : rowOf(id);
                if (row !== undefined) {
                    rows.push(row);
                }
            }
        }

        return rows;
    };
    // The rows a change's own delta says entered or left, kept in step with `paintedSelection`: one add to a
    // selection of a thousand no longer copies the thousand ids. Null when the delta does not account for the
    // selection as it now stands, which is then read whole.
    const deltaRows = (delta: SelectionDelta | undefined): { node: number[]; edge: number[] } | null => {
        if (delta === undefined) {
            return null;
        }

        const owner = requireSelection(selection);
        const nodes = owner.nodeMembers();
        const edges = owner.edgeMembers();
        const rows = { node: [] as number[], edge: [] as number[] };
        const note = (into: number[], row: number | undefined): void => {
            if (row !== undefined) {
                into.push(row);
            }
        };
        for (const id of delta.added) {
            if (nodes.hasId(id) && !paintedSelection.node.has(id)) {
                paintedSelection.node.add(id);
                note(rows.node, selectedRowOfNode(id));
            } else if (typeof id === "string" && edges.hasId(id) && !paintedSelection.edge.has(id)) {
                paintedSelection.edge.add(id);
                note(rows.edge, selectedRowOfEdge(id));
            }
        }

        for (const id of delta.removed) {
            if (paintedSelection.node.has(id) && !nodes.hasId(id)) {
                paintedSelection.node.delete(id);
                note(rows.node, selectedRowOfNode(id));
            } else if (typeof id === "string" && paintedSelection.edge.has(id) && !edges.hasId(id)) {
                paintedSelection.edge.delete(id);
                note(rows.edge, selectedRowOfEdge(id));
            }
        }

        return paintedSelection.node.size === nodes.size && paintedSelection.edge.size === edges.size ? rows : null;
    };
    /** The selection repaint waiting for the data passes in flight, or null. */
    let selectionRepaint: Promise<void> | null = null;
    /** The one change the waiting repaint accounts for, or undefined when several (or none) arrived. */
    let waitingDelta: SelectionDelta | undefined;
    // A selection change repaints once the data passes in flight have run, so its rows are numbered
    // as the painter's are (an undo selects what it changed while its own pass may still be due).
    // Changes that arrive while one waits are read whole, by id, when it runs.
    repaintSelected = (delta?: SelectionDelta): void => {
        if (selectionRepaint !== null) {
            waitingDelta = undefined;
            return;
        }

        waitingDelta = delta;
        selectionRepaint = dispatcher.lane.settled().then(() => {
            selectionRepaint = null;
            paintSelection(waitingDelta);
        });
    };
    const paintSelection = (delta: SelectionDelta | undefined): void => {
        if (teardown.signal.aborted) {
            return;
        }

        const owner = requireSelection(selection);
        const quick = deltaRows(delta);
        let rows = quick;
        if (rows === null) {
            const now = { node: new Set(owner.nodeMembers().ids()), edge: new Set(owner.edgeMembers().ids()) };
            const before = paintedSelection;
            paintedSelection = now;
            rows = {
                node: enteredOrLeft(before.node, now.node, selectedRowOfNode),
                edge: enteredOrLeft(before.edge, now.edge, selectedRowOfEdge),
            };
        }

        if (readsState(SELECTION_STATES)) {
            repaintStates(rows, SELECTION_STATES);
        }
    };
    const changedBytes = (before: Uint8Array | undefined, after: Uint8Array): number[] => {
        const changed: number[] = [];
        for (let index = 0; index < after.length; index++) {
            if (before?.length !== after.length || before[index] !== after[index]) {
                changed.push(index);
            }
        }

        return changed;
    };
    // The ghosts and what lies outside the time window, as last repainted: a window move, a slide
    // or a held condition repaints the elements that entered or left either state.
    type StateBytes = ReturnType<typeof visibility.ghosts>;
    const painted: { ghosts: StateBytes; outside: StateBytes; filtered: StateBytes } = {
        ghosts: null,
        outside: null,
        filtered: null,
    };
    const seen: { ghosts: StateBytes; outside: StateBytes; filtered: StateBytes } = {
        ghosts: null,
        outside: null,
        filtered: null,
    };
    /** What {@link filteredOutNow} answered this turn and under what, or null in a new turn. */
    let filteredTurn: {
        readonly state: unknown;
        readonly graph: GraphSnapshot;
        readonly ghosts: StateBytes;
        readonly bytes: StateBytes;
    } | null = null;
    /**
     * One byte per element, 1 for what the filters leave out while a layer selecting
     * `"filteredOut"` draws it, a held condition's ghosts aside; null while none does or nothing
     * is left out. Kept for one turn, as the ghosts are, since a set a filter names can move with
     * no command.
     * @returns The bytes, or null.
     */
    const filteredOutNow = (): StateBytes => {
        if (!stylesFilteredOut(dispatcher.state.styles)) {
            return null;
        }

        const ghosts = visibility.ghosts();
        const graph = snapshot();
        const turn = filteredTurn;
        if (turn?.state === dispatcher.state && turn.graph === graph && turn.ghosts === ghosts) {
            return turn.bytes;
        }

        if (filteredTurn === null) {
            queueMicrotask(() => {
                filteredTurn = null;
            });
        }

        const passing = visibility.passingBytes();
        let bytes: StateBytes = null;
        if (passing.nodes !== null || passing.edges !== null) {
            const out = (kept: Uint8Array | null, held: Uint8Array | undefined, count: number): Uint8Array => {
                const row = new Uint8Array(count);
                if (kept !== null) {
                    for (let at = 0; at < count; at++) {
                        row[at] = kept[at] === 1 || held?.[at] === 1 ? 0 : 1;
                    }
                }

                return row;
            };
            bytes = {
                node: out(passing.nodes, ghosts?.node, graph.nodeCount),
                edge: out(passing.edges, ghosts?.edge, graph.edgeCount),
            };
        }

        filteredTurn = { state: dispatcher.state, graph, ghosts, bytes };
        return bytes;
    };
    /**
     * The rows of one state that moved since it was last repainted, and remember it repainted.
     * @param which - The state.
     * @param now - Its bytes now, or null when nothing is in it.
     * @param moved - The rows a slide moved, which are all that can have moved when its bytes were brought forward.
     * @returns The rows, by kind.
     */
    const movedRows = (
        which: "ghosts" | "outside" | "filtered",
        now: StateBytes,
        moved?: SlideCounts,
    ): ElementIndices => {
        const before = painted[which];
        painted[which] = now;
        if (now === null && before === null) {
            return { node: [], edge: [] };
        }

        // The same bytes, brought forward by the slide's rows: those rows are all that moved.
        if (moved !== undefined && now !== null && now.node === before?.node) {
            const { enteredNodes, leftNodes, enteredEdges, leftEdges } = moved.rows;
            return {
                node: [...Array.from(enteredNodes), ...Array.from(leftNodes)],
                edge: [...Array.from(enteredEdges), ...Array.from(leftEdges)],
            };
        }

        if (before === now) {
            return { node: [], edge: [] };
        }

        const graph = snapshot();
        const bytes = now ?? { node: new Uint8Array(graph.nodeCount), edge: new Uint8Array(graph.edgeCount) };
        return { node: changedBytes(before?.node, bytes.node), edge: changedBytes(before?.edge, bytes.edge) };
    };
    // What a filter change or the working graph switch moves: the elements a binding's automatic
    // scale reads, so the layers binding a value are prepared again and repainted from the lowest.
    let scaleRowsPainted: { node: Uint8Array | null; edge: Uint8Array | null } = { node: null, edge: null };
    const repaintScaleReaders = (): void => {
        const now = { node: scaleRows("node"), edge: scaleRows("edge") };
        const before = scaleRowsPainted;
        scaleRowsPainted = now;
        if (stack === null || (sameBytes(before.node, now.node) && sameBytes(before.edge, now.edge))) {
            return;
        }

        const compiled = stack.compiled();
        const readers = compiled.filter(({ layer }) =>
            Object.values(layer.encode ?? {}).some((binding) => binding !== undefined && "by" in binding),
        );
        if (readers.length === 0) {
            return;
        }

        painter.invalidate();
        painter
            .repaint(
                {
                    reason: "update",
                    edits: readers.map((entry) => ({ previous: entry, next: entry })),
                    stack: compiled,
                    fromIndex: compiled.indexOf(readers[0]),
                },
                RUNS_PASS,
            )
            .catch(repaintFailed("hidden"));
    };
    repaintGhosts = (moved?: SlideCounts): void => {
        // A window step never moves what the filters show, so only a filter change or the switch asks.
        if (moved === undefined) {
            repaintScaleReaders();
        }
        const ghosts = visibility.ghosts();
        const outside = visibility.outsideWindowBytes();
        const filtered = filteredOutNow();
        // A slide can carry the same bytes forward with different rows in them.
        if (ghosts !== seen.ghosts || outside !== seen.outside || filtered !== seen.filtered || moved !== undefined) {
            seen.ghosts = ghosts;
            seen.outside = outside;
            seen.filtered = filtered;
            stateRevision++;
            stateRevisionBesidesPointer++;
            notifier.notify({ kind: "state" });
        }

        if (!readsState(WINDOW_STATES)) {
            painted.ghosts = null;
            painted.outside = null;
            painted.filtered = null;
            return;
        }

        // Only a slide's rows, carried forward in place, are all that changed.
        const carried = moved !== undefined && outside !== null && outside.node === painted.outside?.node;
        const held = movedRows("ghosts", ghosts);
        const left = movedRows("filtered", filtered);
        const window = movedRows("outside", outside, moved);
        const rowsOnly =
            carried &&
            held.node.length === 0 &&
            held.edge.length === 0 &&
            left.node.length === 0 &&
            left.edge.length === 0;
        repaintStates(
            {
                node: [...Array.from(held.node), ...Array.from(left.node), ...Array.from(window.node)],
                edge: [...Array.from(held.edge), ...Array.from(left.edge), ...Array.from(window.edge)],
            },
            WINDOW_STATES,
            rowsOnly,
        );
    };
    // A pin or an unpin, forward or on undo and redo, repaints the nodes whose pin moved, for a
    // `"pinned"` state layer. Registered after the arrangement's own hook, so the lane's pin bytes
    // that `inState` reads already agree.
    dispatcher.lane.register("pins", (_rendered, _target, dirty) => {
        const graph = snapshot();
        repaintStates(
            {
                node: [...dirty].flatMap((key) => {
                    const row = graph.ids.indexOf(nodeOfKey(key));
                    return row === INVALID_INDEX ? [] : [row];
                }),
                edge: [],
            },
            PIN_STATES,
        );
    });
    // The live scopes `{match:"member"}` layers test (design/sets 11): each watches its scope and
    // repaints exactly the elements that moved, or both halves whole after a freeze.
    const layerScopes = new LayerScopes({
        snapshot,
        resolve: (spec: Scope) => scope.resolutionOf(spec),
        signature: (spec: Scope) => scopeSignature(spec, scope.contextNow()),
        subscribe: (watch) => notifier.subscribe(watch),
        pin: (spec: Scope) => pinScope(spec),
        repaint: (dirty) => {
            if (stack === null || (dirty.node.length === 0 && dirty.edge.length === 0)) {
                return undefined;
            }

            return painter
                .repaintElements(stack.compiled(), dirty, { signal: teardown.signal, report: () => undefined })
                .then(() => {
                    // The members moved without a command: a key and a count read again on this.
                    dispatcher.repaintedOutsidePass(["styles"]);
                })
                .catch(repaintFailed("sets"));
        },
    });
    // What a find and a type preview read once per data revision -- the find index, each kind's
    // records -- is built once the data has moved and the page is idle, so the first Find
    // keystroke or Data panel open after a load does not walk the graph (#10801). After the first
    // data, each part prepares only once a find or preview has read since its last preparation, so
    // edits nobody finds or previews after cost no walk of the graph.
    let prepared: unknown;
    let preparing = false;
    const stopPreparing = inputs.tick.listen(() => {
        if (preparing) {
            return;
        }
        preparing = true;
        whenIdle(() => {
            preparing = false;
            // A store disposed since the tick (the session's own, or a graph's cleared one) has nothing to read.
            if (teardown.signal.aborted || (store.store as { readonly isDisposed?: boolean }).isDisposed === true) {
                return;
            }
            const now = dataRevision();
            if (now === prepared) {
                return;
            }
            prepared = now;
            engine.prepare();
            data.prepareReads();
        });
    });
    teardown.signal.addEventListener("abort", stopPreparing);
    teardown.signal.addEventListener("abort", () => {
        stopHearing();
        layerScopes.dispose();
        notifier.dispose();
        selection?.endPeek();
    });
    // What the renderer draws, by row, for a layer's count while the stack draws what lies outside
    // a time window: what every filter keeps, a held condition's ghosts left out. Each kind read
    // only when asked, and again only when its drawn mask or the ghosts move, which a window step
    // never does.
    const drawnRowsOf = (
        target: "node" | "edge",
        mask: () => { readonly version: number; forEachMember(visit: (index: number) => void): void },
    ) => {
        let kept: { of: unknown; version: number; ghosts: unknown; filtered: unknown; rows: number[] } | null = null;
        return (): number[] => {
            const now = mask();
            const ghosts = visibility.ghosts()?.[target] ?? null;
            // What the filters leave out is drawn for its layer, never counted.
            const filtered = filteredOutNow()?.[target] ?? null;
            if (
                kept?.of !== now ||
                kept.version !== now.version ||
                kept.ghosts !== ghosts ||
                kept.filtered !== filtered
            ) {
                const rows: number[] = [];
                now.forEachMember((index) => {
                    if (ghosts?.[index] !== 1 && filtered?.[index] !== 1) {
                        rows.push(index);
                    }
                });
                kept = { of: now, version: now.version, ghosts, filtered, rows };
            }

            return kept.rows;
        };
    };
    const drawnNodeRows = drawnRowsOf("node", () => visibility.drawnMasks.nodes());
    const drawnEdgeRows = drawnRowsOf("edge", () => visibility.drawnMasks.edges());
    const drawnRows = {
        get nodes(): number[] {
            return drawnNodeRows();
        },
        get edges(): number[] {
            return drawnEdgeRows();
        },
    };
    const nodeIndex = nodeIndexOf(snapshot);
    const edgeIndex = edgeIndexOf(snapshot);
    const hoverSource = createHoverSource(snapshot, () => {
        const id = selection?.hovered ?? null;
        return id === null ? undefined : nodeIndex(id);
    });
    // The hovered node, else the one selected node: what an `orSelected` hover layer follows.
    const focusSource = createHoverSource(snapshot, () => {
        const id = focusedNode();
        return id === null ? undefined : nodeIndex(id);
    });
    // Inside one read of the stack (a count, a legend), what each state reads, resolved once: a
    // read tests every element, and resolving per element re-checked the time window's masks, the
    // selection and the snapshot each time (layers x elements of it on every timeline step).
    type Bytes = ReturnType<typeof visibility.ghosts>;
    let resolved: {
        ghosts?: Bytes;
        outside?: Bytes;
        filtered?: Bytes;
        hovered?: number | undefined | null;
        nodes?: ReturnType<SelectionOwner["nodeMembers"]>;
        edges?: ReturnType<SelectionOwner["edgeMembers"]>;
    } | null = null;
    readingStates = <T>(read: () => T): T => {
        if (resolved !== null) {
            return read();
        }

        resolved = {};
        readingGraph = {};
        try {
            return read();
        } finally {
            resolved = null;
            readingGraph = null;
        }
    };
    const selectedNodes = (owner: SelectionOwner): ReturnType<SelectionOwner["nodeMembers"]> => {
        if (resolved === null) {
            return owner.nodeMembers();
        }

        resolved.nodes ??= owner.nodeMembers();
        return resolved.nodes;
    };
    const hoveredRow = (owner: SelectionOwner): number | undefined | null => {
        if (resolved === null) {
            return owner.hovered === null ? null : nodeIndex(owner.hovered);
        }

        if (!("hovered" in resolved)) {
            resolved.hovered = owner.hovered === null ? null : nodeIndex(owner.hovered);
        }

        return resolved.hovered;
    };
    const selectedEdges = (owner: SelectionOwner): ReturnType<SelectionOwner["edgeMembers"]> => {
        if (resolved === null) {
            return owner.edgeMembers();
        }

        resolved.edges ??= owner.edgeMembers();
        return resolved.edges;
    };
    const resolvedBytes = (key: "ghosts" | "outside" | "filtered"): Bytes => {
        const now = resolved as NonNullable<typeof resolved>;
        if (now[key] === undefined) {
            if (key === "ghosts") {
                now[key] = visibility.ghosts();
            } else {
                now[key] = key === "outside" ? visibility.outsideWindowBytes() : filteredOutNow();
            }
        }

        return now[key] ?? null;
    };
    elementInState = (state, target, index) => {
        // A pass still running as the session ends reads no state: the store under it is going.
        if (teardown.signal.aborted) {
            return false;
        }

        if (state === "ghosted" || state === "filteredOut" || state === "outsideWindow") {
            const key = STATE_BYTES[state];
            if (resolved !== null) {
                return resolvedBytes(key)?.[target][index] === 1;
            }

            if (key === "ghosts") {
                return visibility.ghosted(target, index);
            }

            return key === "outside"
                ? visibility.outsideWindow(target, index)
                : filteredOutNow()?.[target][index] === 1;
        }

        if (state === "pinned") {
            return target === "node" && store.store.positions.isPinned(index);
        }

        if (state === "peeked") {
            return peekedRows?.[target].has(index) === true;
        }

        const owner = requireSelection(selection);
        if (state === "hovered") {
            return (
                target === "node" &&
                (hoveredRow(owner) === index || (owner.hoverPreview && selectedNodes(owner).has(index)))
            );
        }

        return (target === "node" ? selectedNodes(owner) : selectedEdges(owner)).has(index);
    };
    // The rows in a state, listed from the masks rather than tested row by row (`SelectorSource.inStateRows`).
    const rowsOfMask = (mask: { forEachMember(visit: (index: number) => void): void }): number[] => {
        const rows: number[] = [];
        mask.forEachMember((index) => rows.push(index));
        return rows.sort((a, b) => a - b);
    };
    const elementRowsInState = (state: ElementState, target: "node" | "edge"): readonly number[] | null => {
        if (state === "selected") {
            const owner = requireSelection(selection);
            return rowsOfMask(target === "node" ? selectedNodes(owner) : selectedEdges(owner));
        }

        if (state === "hovered") {
            if (target !== "node") {
                return [];
            }

            const owner = requireSelection(selection);
            const rows = owner.hoverPreview ? rowsOfMask(selectedNodes(owner)) : [];
            const hovered = hoveredRow(owner);
            if (typeof hovered === "number" && hovered >= 0 && !rows.includes(hovered)) {
                rows.push(hovered);
                rows.sort((a, b) => a - b);
            }

            return rows;
        }

        if (state === "peeked") {
            return [...(peekedRows?.[target] ?? [])].sort((a, b) => a - b);
        }

        return null;
    };
    const styles = createStylesApi({
        dispatcher,
        // Read through a call: the working graph is built below.
        workingGraph: () => working.enabled,
        scaleRows,
        elements: {
            ...elements,
            nodeIndex,
            edgeIndex,
            scope: (spec: Scope) => layerScopes.live(spec),
            workingGraph: () => working.enabled,
            inState: elementInState,
            inStateRows: elementRowsInState,
            reading: readingStates,
            hover: hoverSource,
            focus: focusSource,
        },
        admitScope: (spec: unknown) => scope.admit(spec),
        admitRule: (rule: unknown) => scope.canonicalUnions(rule),
        base: defaultLookRow(),
        transient: () =>
            selectionMarks.transient(
                dispatcher.state.config.get("selectionStyle") as Partial<GraphSelectionStyleConfig> | undefined,
                dispatcher.state.config.get("startingRows") === true,
            ),
        // Any edge directed: a file can mix directed and undirected edges (graph-format's role
        // "directed" column), and a head no layer chose is drawn on each directed one.
        directed: () => directedness(snapshot()) !== "undirected",
        // Read per edge by a count: inside a read, `snapshot` is looked up once (issues #10557, #10227).
        edgeDirected: (edge: number) => edgeIsDirected(snapshot(), edge),
        // `edge.lift` rises out of a flat layout's plane: drawn only for a flat layout in 3D.
        liftDrawn: () => {
            const layout = dispatcher.state.layout ?? DEFAULT_LAYOUT;
            return layout.dimension === "3d" && arrangedDimension(layout) === "2d";
        },
        paths,
        scales,
        runs: encodingSourceOf(runs),
        columns: {
            attributes: () => data.columns(),
            declaration: (column) => dispatcher.state.attributes.get(declarationKey(column)),
        },
        nodeIndex,
        edgeIndex,
        field: fieldWordsOf(data, runs),
        groupRanks: groupRanksOf(runs),
        nodeName: (node: NodeId) => data.name(node),
        repaint: painter.repaint,
        // The passes a selection or pointer change starts without awaiting: `settled()` waits for
        // those already asked for when it is called, a selection repaint still waiting its turn too.
        idle: () => (selectionRepaint ?? Promise.resolve()).then(() => painter.idle()),
        // Live sets a freeze queued for a later frame: `settled()` resolves them now (issue #3667).
        resolveQueuedSets: () => {
            notifier.drain();
        },
        // What `styles.legend()` and `styles.explain()` read: the bindings the last pass actually
        // painted from. Without it both verbs fall back to "nothing is prepared" and report an
        // empty picture on a graph that is plainly painted.
        encoding: painter.encoding,
        // A pass that first prepares a layer (the first edges arriving) moves what `encoding`
        // answers and nothing else the kept readings key on (issue #9218).
        encodingRevision: painter.encodingRevision,
        prepare: painter.prepare,
        // THE SAME QUEUE the runs and the filters take their turn in. A style write that ran
        // beside a load would paint half a graph and then be handed the other half.
        queue,
        resolveScope: (spec: Scope) => scope.resolveNow(spec),
        // Counted over what the drawing shows: what lies outside a time window only while the
        // stack draws it (Outside: Ghost), never a held condition's ghosts.
        drawn: () =>
            visibility.outsideWindowBytes() !== null && drawsOutsideWindow(dispatcher.state.styles) ? drawnRows : null,
        engine: runsOptions.engine ?? runEngine(),
        inputRevision: () => frozenTick(),
        stateRevision: () => stateRevision,
        stateRevisionBesidesPointer: () => stateRevisionBesidesPointer,
        inputRevisionBesidesPointer: () => frozenTick() - pointerTicks,
        inputRevisionBesidesExecutions: () => frozenTick() - executionTicks - unreadResultTicks,
        inputRevisionBesidesPointerAndExecutions: () =>
            frozenTick() - pointerTicks - executionTicks - unreadResultTicks,
        inputRevisionBesidesResults: () => frozenTick() - executionTicks - resultTicks,
        inputRevisionBesidesPointerAndResults: () => frozenTick() - pointerTicks - executionTicks - resultTicks,
        resultRevision: () => resultTicks,
        setsRevision: () => setsRevision,
        onChange: (change) => {
            // Only the scopes the stack names stay live.
            layerScopes.keep(layerScopesOf(stack, working.enabled));
            // A layer selecting `filteredOut` came or went: what is drawn, and so what is filtered
            // out and drawn, moved with it.
            const readsFilteredOut = stylesFilteredOut(dispatcher.state.styles);
            if (readsFilteredOut !== drawsFilteredOut) {
                drawsFilteredOut = readsFilteredOut;
                repaintGhosts();
            }

            publish(watchers, "style:changed", change);
        },
        onRefused: (refusal) => {
            publish(watchers, "style:refused", refusal);
        },
        onRepaintFailed: reportRepaintFailure,
        onBatch: (batch) => {
            publish(watchers, "style:batch-changed", batch);
        },
        onBranchesShown: (shown) => {
            publish(watchers, "style:branches-shown-changed", { shown });
        },
        onHighlightColor: (color) => {
            publish(watchers, "style:highlight-color-changed", { color });
        },
        holdCondition: (id, all) => {
            visibility.hold(id, all);
        },
        draftIds: (query) => data.drawnDraftIds(query),
        disposed: teardown.signal,
    });

    stack = styles;
    // What the hover layers were last repainted from: the hovered node and the focused one (the
    // hovered node, else a lone selected one), by row, on that snapshot.
    let hoverPainted: { graph: GraphSnapshot | null; hovered?: number; focus?: number } = { graph: null };
    // A hover or selection change repaints only the rows whose hover reading can have moved: the
    // old and new node's neighborhoods, for each layer whose followed node moved. An inverted
    // layer turning on or off, or a new snapshot, still repaints every element. Rows asked for
    // while an earlier hover pass waits its turn join that pass.
    const requestHoverRepaint = coalescedHoverRepaint((dirty) => {
        const pass = painter.repaintElements(styles.compiled(), dirty, {
            signal: teardown.signal,
            report: () => undefined,
        });
        pass.catch(repaintFailed("hover"));
        return pass;
    }, snapshot);
    repaintHover = (): void => {
        const graph = snapshot();
        const hoveredId = selection?.hovered ?? null;
        const focusId = focusedNode();
        const now = {
            graph,
            hovered: hoveredId === null ? undefined : nodeIndex(hoveredId),
            focus: focusId === null ? undefined : nodeIndex(focusId),
        };
        const before = hoverPainted;
        hoverPainted = now;
        const compiled = styles.compiled();
        const selectors = compiled.flatMap(({ layer }) => (layer.selector.match === "hover" ? [layer.selector] : []));
        if (selectors.length === 0) {
            return;
        }

        const rows = before.graph === graph ? hoverRowsToRepaint(graph, selectors, before, now) : null;
        if (rows?.node.length !== 0 || rows.edge.length !== 0) {
            requestHoverRepaint(rows);
        }
    };

    // `session.hidden`, forward or on undo and redo: repaint the nodes whose hiding moved and the
    // edges touching them, so the pass draws them hidden or as their layers paint them.
    dispatcher.lane.register("visibility", (rendered, target): Promise<unknown> | undefined => {
        const before = rendered.visibility.hidden ?? [];
        const after = target.visibility.hidden ?? [];
        if (stack === null || before === after) {
            return undefined;
        }

        const graph = snapshot();
        const moved = new Set<number>();
        const now = new Set(after);
        const was = new Set(before);
        for (const id of [...before.filter((each) => !now.has(each)), ...after.filter((each) => !was.has(each))]) {
            const row = rowOfEitherSpelling(graph.ids, id);
            if (row !== INVALID_INDEX) {
                moved.add(row);
            }
        }

        if (moved.size === 0) {
            return undefined;
        }

        // ponytail: walks every edge (O(E)) per hide; an incidence index if hiding is ever per frame.
        const edge: number[] = [];
        const { src, dst } = graph.edgeList();
        for (let at = 0; at < graph.edgeCount; at++) {
            if (moved.has(src[at]) || moved.has(dst[at])) {
                edge.push(at);
            }
        }

        // Returned, so the pass -- and the step or undo that waits on it -- settles once it is drawn;
        // a pass that hides nothing new stays synchronous.
        return painter
            .repaintElements(
                stack.compiled(),
                { node: [...moved], edge },
                { signal: teardown.signal, report: () => undefined },
            )
            .catch(repaintFailed("hidden"));
    });

    // The `runs` hook: a run whose entry changed -- recorded, re-run, undone, redone -- has
    // replaced the columns under `results.<runId>`, which any layer may read (a run's own layers,
    // and a reader's layer selecting on the run's values), so what was prepared is forgotten and
    // every kept layer that reads a changed run is repainted. Layers added or removed with the
    // run are the `styles` hook's, which runs after this one.
    //
    // ONLY THE READERS. Repainting every kept layer repainted the element's own "Edge defaults"
    // layer, which matches every edge, after every finished run: a community run over 36,906
    // airline routes rebuilt every edge's paint in one frame, about 5.8 seconds on a phone-class
    // CPU, for a run that colors nodes alone.
    dispatcher.lane.register("runs", async (rendered, target, dirty) => {
        // By result: an entry that changed only around its columns (a rename) repaints nothing.
        const changed = new Set(
            [...dirty].filter((id) => rendered.runs.get(id)?.result !== target.runs.get(id)?.result),
        );
        if (changed.size === 0) {
            return;
        }

        painter.invalidate();
        const kept = new Set(rendered.styles);
        // As it paints: a hidden row's layer repaints as disabled, never as its author wrote it.
        const stack = paintingOf(styles, target.styles);
        // An edge reading a value at one of its ends (`graphty.source.results.<run>...`) reads that run.
        const readsChanged = (path: Path): boolean => {
            const dependency = dependencyOf(edgeEndPathOf(path)?.node ?? path);
            return "run" in dependency && changed.has(dependency.run);
        };
        // A layer over a set may read a run through the set's own rule, which its `reads` do not
        // list, so it is repainted whatever run changed, as every layer was before.
        const edits = stack
            .filter(
                (entry, index) =>
                    kept.has(target.styles[index]) &&
                    (entry.selector.match === "member" || entry.reads.some(readsChanged)),
            )
            .map((entry) => ({ previous: entry, next: entry }));

        if (edits.length > 0) {
            await painter.repaint({ reason: "update", edits, stack, fromIndex: 0 }, RUNS_PASS);
        }
    });

    // The `notes` hook: a note written, edited, removed, merged, undone or redone moves the
    // `store.graphty.notes.*` values of the nodes and edges it names (design/notes 8.3), so the layers
    // reading one are repainted over what they matched before and match now, from the lowest of
    // them up. A stack reading no note path paints nothing.
    // ponytail: a reader repaints all it matches, not only the elements whose notes changed, so a
    // domain over the count stays whole; paint the changed rows alone if a big noted graph shows it.
    dispatcher.lane.register("notes", async (rendered, target, dirty) => {
        const readers = target.styles.filter((entry) => entry.reads.some(isNotePath));
        if (readers.length === 0 || ![...dirty].some((id) => rendered.notes.get(id) !== target.notes.get(id))) {
            return;
        }

        painter.invalidate();
        const stack = paintingOf(styles, target.styles);
        const edits = stack
            .filter((entry) => entry.reads.some(isNotePath))
            .map((entry) => ({ previous: entry, next: entry }));
        const fromIndex = target.styles.indexOf(readers[0]);
        await painter.repaint({ reason: "update", edits, stack, fromIndex }, RUNS_PASS);
    });

    // The `graph` hook of a session with no renderer: a layer may select on any value a data
    // command wrote, and a node a command added has no paint until a pass reaches it. So a change
    // to the rows -- an add, a removal, a replace, a weight or the direction, forward or on undo
    // and redo -- repaints every layer. A change to records' attributes alone repaints only the
    // layers that read a field it changed, from the lowest of them up: a record edit the stack does
    // not read paints nothing. A renderer that reconciles its own objects and repaints from there
    // takes this over; see `handGraphPaintToRenderer`.
    //
    // A CHANGE TO THE ROWS PAINTS ONLY THE ROWS IT CHANGED when every layer paints each element
    // from that element alone -- a fixed `set`, selected by everything, a column's presence or
    // named ids (issue #1253). Then nothing an add or a removal does changes how another element
    // looks; it only moves where it is. So an existing element keeps its paint, carried to its new
    // row when a removal's freeze renumbered the rows, and the pass paints the rows nothing was
    // carried to and the rows whose records changed. At a hundred thousand nodes that is the
    // difference between one row and a hundred thousand per layer. The default layers are of
    // this kind, so a session nobody styled takes this path on every add.
    //
    // AN ADD ALSO LEAVES AN ENCODING OR AN EXPRESSION ON THAT PATH (issue #5897), when rows were
    // only appended and the layer reads nothing but its own row and a whole column: the engine
    // settles each binding again and paints everything if one settled differently, and a degree
    // moves only at the ends of the added edges, which are painted with the new rows.
    /**
     * The counts {@link paintedThrough} holds, as the graph stands now.
     * @returns The renumber count and the row counts.
     */
    /**
     * The states an element is in or out of by itself now: `"filteredOut"` too while no filter
     * leaves anything out.
     * @returns The states.
     */
    const rowLocalStates = (): ReadonlySet<string> =>
        filteredOutNow() === null ? ROW_LOCAL_STATES_UNFILTERED : ROW_LOCAL_STATES;
    const rowsNow = (): { readonly renumbers: number; readonly nodes: number; readonly edges: number } => {
        const graph = snapshot();
        return {
            renumbers: store.store.renumberCount ?? Number.NaN,
            nodes: graph.nodeCount,
            edges: graph.edgeCount,
        };
    };
    /**
     * Paint the rows nothing was carried to and the rows whose records changed, and nothing else,
     * when no other element can look different.
     * @param stack - The stack as it paints.
     * @param dirty - The pass's dirty keys.
     * @param followsRenumbering - Whether the caller can take rows that moved, or only rows appended.
     * @returns True when it painted them; false leaves the paint to the caller.
     */
    const paintChangedRows = async (
        stack: readonly CompiledLayer[],
        dirty: ReadonlySet<string>,
        followsRenumbering: boolean,
    ): Promise<boolean> => {
        const now = rowsNow();
        const through = paintedThrough;
        const moved = rowsMoved(through, now, store.store.lastRenumbering ?? null);
        const followed = moved !== null && (followsRenumbering || (moved.node === null && moved.edge === null));
        const added = dirty.has(NODES_ADDED) || dirty.has(EDGES_ADDED);
        const rowLocal = rowLocalStates();
        const narrows = (entry: CompiledLayer): boolean =>
            added && through?.renumbers === now.renumbers
                ? paintsFromRowAndColumn(entry, rowLocal)
                : paintsRowAlone(entry, rowLocal);
        if (through === null || !followed || ![...dirty].every(changesRowsOnly) || !stack.every(narrows)) {
            return false;
        }

        const kept = { node: through.nodes, edge: through.edges };
        const still = (): boolean => store.store.renumberCount === now.renumbers;
        const graph = snapshot();
        const rows = editedRows(graph, dirty);
        if (stack.some(readsStructure)) {
            pushEndsOfEdgesFrom(rows.node, graph, through.edges);
        }

        await painter.repaintMoved(stack, moved, kept, rows, ROWS_PASS, still);
        // A freeze that renumbered the rows while the pass ran leaves the next pass to paint
        // everything.
        paintedThrough = still() ? now : null;
        return true;
    };
    /**
     * Repaint after a record edit some layer reads: the edited rows alone when every layer paints
     * each element from that element alone, else what the readers match now, from the lowest of
     * them up, and the edited rows.
     * @param stack - The stack as it paints.
     * @param readers - The layers that read a field the edit changed, in stack order.
     * @param dirty - The pass's dirty keys, record keys only.
     */
    const repaintReaders = async (
        stack: readonly CompiledLayer[],
        readers: readonly CompiledLayer[],
        dirty: ReadonlySet<string>,
    ): Promise<void> => {
        if (await paintChangedRows(stack, dirty, true)) {
            return;
        }

        const now = rowsNow();
        painter.invalidate();
        const edits = readers.map((entry) => ({ previous: entry, next: entry }));
        const fromIndex = stack.indexOf(readers[0]);
        await painter.repaint({ reason: "update", edits, stack, fromIndex }, RUNS_PASS);
        // The layers above paint what the edited field's readers match now; an element the edit
        // took out of a reader's match is found by its own row, repainted whole.
        await painter.repaintElements(stack, editedRows(snapshot(), dirty), RUNS_PASS);
        // Only the readers' elements were painted: one that moved with a renumbering and matches
        // none of them still shows what its old row showed.
        paintedThrough =
            paintedThrough?.renumbers === now.renumbers && store.store.renumberCount === now.renumbers ? now : null;
    };
    // The renderer's half of the same rule: an add, a removal (whose renumbering the paint follows)
    // and a record edit paint the rows they changed when no other element can look different, and a
    // record edit no layer reads paints nothing. At a million edges a whole-graph pass per edit was
    // most of a minute (issue #9164).
    // ponytail: an add settles every encoding again, O(n log n) per continuous binding, and paints
    // only if one moved; keep running extents per column if adds to a huge encoded graph show it.
    GRAPH_REPAINTS.set(dispatcher, async (dirty, paintWhole) => {
        const changed = { node: [...edited.node], edge: [...edited.edge] };
        edited.node.clear();
        edited.edge.clear();
        const stack = styles.compiled();
        // A removal marks only the records it took: the rows it moved are told by the counts.
        const through = paintedThrough;
        const now = rowsNow();
        const rowsKept =
            through !== null &&
            through.renumbers === now.renumbers &&
            through.nodes === now.nodes &&
            through.edges === now.edges;
        // A record edit of a kind whose changed fields were not heard is painted whole, as before.
        const keys = [...(dirty ?? [])];
        const heard =
            (changed.node.length > 0 || !keys.some((key) => key.startsWith("n:"))) &&
            (changed.edge.length > 0 || !keys.some((key) => namesEdges(key)));
        if (dirty !== null && rowsKept && heard && recordsOnlyKeys(dirty)) {
            const readers = stack.filter((entry) => readsAnyField(entry, changed));
            if (readers.length > 0) {
                await repaintReaders(stack, readers, dirty);
            }

            return;
        }

        if (dirty !== null && (await paintChangedRows(stack, dirty, true))) {
            return;
        }

        const painted = await paintWhole();
        paintedThrough = painted && store.store.renumberCount === now.renumbers ? now : null;
    });
    ROW_PAINTERS.set(dispatcher, async (layers, dirty, edgeRows) => {
        const graph = snapshot();
        const rows = editedRows(graph, dirty);
        pushAll(
            rows.edge,
            edgeRows.filter((row) => row < graph.edgeCount),
        );
        if (layers.length > 0 && (rows.node.length > 0 || rows.edge.length > 0)) {
            // Under layers that paint each element from itself, the added rows are all that changed:
            // the renderer places them and walks nothing else (issue #9164).
            const rowLocal = rowLocalStates();
            const alone = layers.every((entry) => paintsRowAlone(entry, rowLocal));
            await painter.repaintElements(layers, rows, alone ? ROWS_PASS : RUNS_PASS);
            // These rows settled each binding against a graph the other rows were not painted for.
            if (!alone) {
                paintedThrough = null;
            }
        }
    });
    HEADLESS_GRAPH_PAINT.set(
        dispatcher,
        dispatcher.lane.register("graph", async (_rendered, target, dirty) => {
            const changed = { node: [...edited.node], edge: [...edited.edge] };
            edited.node.clear();
            edited.edge.clear();
            // Undone rows wait to be rebuilt until something reads the graph, so a run of undos
            // rebuilds it once; painting now would read it. The picture catches up at the next
            // pass over a settled graph, which paints the whole stack again.
            // ponytail: no pass is owed for it; repaint on the store's next rebuild if a headless
            // reader needs the picture current between an unawaited undo and its next edit.
            if (target.styles.length === 0 || store.store.deferring === true) {
                paintedThrough = null;
                return;
            }

            // As it paints: a hidden row's layer repaints as disabled, never as its author wrote it.
            const stack = paintingOf(styles, target.styles);
            const recordsOnly = recordsOnlyKeys(dirty);
            const readers = recordsOnly ? stack.filter((entry) => readsAnyField(entry, changed)) : stack;
            if (readers.length === 0) {
                return;
            }

            if (!recordsOnly && (await paintChangedRows(stack, dirty, true))) {
                return;
            }

            if (recordsOnly) {
                await repaintReaders(stack, readers, dirty);
                return;
            }

            const now = rowsNow();
            painter.invalidate();
            const edits = readers.map((entry) => ({ previous: entry, next: entry }));
            await painter.repaint({ reason: "update", edits, stack, fromIndex: 0 }, RUNS_PASS);
            paintedThrough = store.store.renumberCount === now.renumbers ? now : null;
        }),
    );

    const working = createWorkingGraph(
        { snapshot, masks: visibility.masks, kept: visibility.keptMasks, store: store.store },
        options.workingGraph !== false,
    );
    shareInputs(store.store, working.shared);
    // A layout's availability also reads the graph, the values its grouping names, and the tick
    // that says neither has changed since the last estimate.
    const planning: PlanningContext = {
        ...planningContext(
            runsOptions,
            data,
            (spec: Scope) => runScope.resolveNow(spec),
            defaultScope,
            acceleration.controller,
            () => keptSets.list(),
        ),
        inputTick: () => inputs.tick.value,
        workingGraph: () => working.enabled,
        dataRevision,
        snapshot,
        nodeValues: (path) =>
            sessionColumns(session, [], {}, "layout").read(snapshot(), path, "node", String)?.values ?? null,
        nodeColumns: (paths, rows) =>
            readNodeColumns(session, snapshot(), paths, rows).map((column) => column?.values ?? null),
        runOf: (path) => results.roots.find((root) => root.fields.some((field) => field.path === path))?.runId,
        nodeAttributes: () => data.columns().flatMap((a) => (a.kind === "node" ? [a.name] : [])),
        locationDesignation: () => session.config.data.knownFields,
        previewSteps: (steps) => visibility.previewSteps(steps),
    };
    stepRunsRef.current = createStepRuns({
        runs,
        execute: sharingIndexes(
            answeringFromProject(runsOptions.execute ?? refuseToExecute, canned),
            snapshot,
            () => dispatcher.state.graph.token,
        ),
        resolveScope: (spec: Scope) => scope.resolveNow(spec),
        idsOf: (nodes) => {
            const graph = snapshot();
            const ids: NodeId[] = [];
            nodes.forEach((byte, index) => {
                if (byte === 1) {
                    ids.push(graph.ids.idOf(index));
                }
            });
            return ids;
        },
        readerOf: (result, run) => {
            return {
                execution: run === undefined ? `#${identityOf(result)}` : executionOf(run),
                fields: result.fields,
                ...indexedValuesOf(result, snapshot()),
            };
        },
        estimateMs: (algorithm, params, spec) => {
            const estimate = estimateCommand(planning, { op: "algo.run", algorithm, params, scope: spec });
            return estimate.available ? estimate.seconds * 1000 : undefined;
        },
        optionType: (algorithm, option) =>
            SESSION_CATALOG_TABLES.algorithms()
                .find((descriptor) => descriptor.key === algorithm)
                ?.options.find((descriptor) => descriptor.name === option)?.type,
        registered: (algorithm) =>
            SESSION_CATALOG_TABLES.algorithms().some((descriptor) => descriptor.key === algorithm),
        options: () => scope.options,
        hovering: () => (selection?.hovered ?? null) !== null,
        moved: () => {
            advanceTick();
            notifier.notify({ kind: "run", run: "graphty-steps" });
        },
    });

    /**
     * The selections whose steps read a run: style layers' selectors, then filter conditions.
     * @param id - The run.
     * @returns The readers.
     */
    function runReaders(id: RunId): RunReader[] {
        const run = runs.get(id);
        const stepRuns = stepRunsRef.current;
        if (run === undefined || stepRuns === undefined) {
            return [];
        }

        const reads = (rule: RuleTree): boolean => ruleReadsRun(stepRuns, rule, run);
        return [
            ...(stack?.list() ?? []).flatMap((layer): RunReader[] =>
                layer.selector.match === "rule" && reads(layer.selector.where) ? [{ kind: "layer", id: layer.id }] : [],
            ),
            ...visibility.conditions.flatMap((condition): RunReader[] =>
                reads(condition.rule) ? [{ kind: "filter", id: condition.id }] : [],
            ),
        ];
    }

    /**
     * Whether nothing a style count reads can read a run's result: no layer names the run, and no
     * layer rule, filter or open filter draft reads it through a step. A set that reads it moves
     * the sets revision when its members do.
     * @param id - The run.
     * @returns True when its result landing changes no count.
     */
    function resultUnread(id: RunId): boolean {
        const layers = stack?.list() ?? [];
        return (
            !layers.some((layer) => JSON.stringify(layer).includes(id)) &&
            runReaders(id).length === 0 &&
            !draftReads(id)
        );
    }

    /**
     * Whether an open filter draft's steps read a run.
     * @param id - The run.
     * @returns True when one does.
     */
    function draftReads(id: RunId): boolean {
        const run = runs.get(id);
        const stepRuns = stepRunsRef.current;
        if (run === undefined || stepRuns === undefined) {
            return false;
        }

        return visibility.openDrafts().some((condition) => ruleReadsRun(stepRuns, condition.rule, run));
    }

    /**
     * Open a visit to a selection editor: the runs its steps start while it is open are its own.
     * @returns The visit.
     */
    function openEdit(): ScopeEdit {
        const from = stepRunsRef.current?.begun().length ?? 0;
        const before = new Set(runs.list().map((run) => run.id));
        let open = true;
        const started = (): RunId[] =>
            [...new Set((stepRunsRef.current?.begun() ?? []).slice(from))].filter(
                (id) => !before.has(id) && runs.get(id) !== undefined,
            );
        const end = async (keep: (id: RunId) => boolean): Promise<void> => {
            if (!open) {
                return;
            }

            open = false;
            const drop = started().filter((id) => !keep(id));
            if (drop.length === 0) {
                return;
            }

            await dispatcher.transaction("Remove runs", (tx) =>
                Promise.all(drop.map((runId) => tx.dispatch({ op: "algo.remove", runId }))),
            );
            // Forgotten once gone, so a step that names one again later starts it rather than
            // waiting as it does for a run the reader removed.
            stepRunsRef.current?.forget(new Set(drop));
        };
        return {
            get started() {
                return Object.freeze(started());
            },
            // A filter draft still open is written after the visit ends (the editor's Done closes
            // the visit, then commits the draft), so a run its steps read is kept too.
            commit: () => end((id) => runReaders(id).length > 0 || runs.bindings(id).length > 0 || draftReads(id)),
            discard: () => end(() => false),
        };
    }

    const shaders = createSessionShaders({
        dispatcher,
        styles,
        publish: (event, detail) => {
            publish(watchers, event, detail);
        },
    });
    const session = new Session({
        working,
        store: store.store,
        ownedStore: store.owned,
        unfollowStore: store.unfollow,
        data,
        // THE SAME COST MODEL THE BUTTON ASKS. A metric listing quotes the number a run of that
        // metric would be estimated at, so it is produced by the estimate rather than by a second
        // model beside it: one source, consulted twice, cannot disagree with itself.
        catalog: createSessionCatalog({
            algorithms: () => SESSION_CATALOG_TABLES.algorithms(),
            estimate: (algorithm) => estimateCommand(planning, { op: "algo.run", algorithm }),
            runs: () => runs.list(),
            resolve: (spec) => scope.resolutionOf(spec ?? defaultScope),
            attributes: () => data.attributes(),
            results: () => results,
            projectShaders: () => shaders.descriptors(),
            projectPalettes: () => styles.savedPalettes().map((palette) => savedPaletteDescriptor(palette)),
            nodeValues: (path) => planning.nodeValues?.(path) ?? null,
            // The input tick less the pointer's moves: a write, a freeze or a run moves a column.
            columnsRevision: () => inputs.tick.value - pointerTicks,
            nodeColumns: planning.nodeColumns,
            timeCandidates: () => time.api.candidates(),
            query: {
                unresolvedPathsOf: (where) => engine.unresolvedPathsOf(where),
                answerablePaths: () => [
                    ...(paths.candidates?.("", "node") ?? []),
                    ...(paths.candidates?.("", "edge") ?? []),
                ],
            },
        }),
        features: settleFeatures,
        readProject,
        nodeSizeSpace: internals.nodeSizeSpace,
        darkScheme: internals.darkScheme,
        controller: acceleration.controller,
        ownedAcceleration: acceleration.owned,
        xr: options.xr ?? HEADLESS_XR,
        ceilings,
        runs,
        results,
        scope,
        sets,
        notes,
        journal,
        selection,
        visibility,
        time: time.api,
        stopTime: () => {
            time.internals.dispose();
        },
        edgeAges: () => time.internals.edgeAges(),
        styles,
        stopStyleEdits: () => {
            teardown.abort(new DOMException("The session was disposed.", "AbortError"));
        },
        paint: painter.paint,
        shaders,
        planning,
        watchers,
        dispatcher,
        canned,
        ...(internals.paintDrawn === undefined ? {} : { paintDrawn: internals.paintDrawn }),
    });
    // A finished run's result is readable from the moment its entry lands in the project, which is
    // told before the run's own "end" (that waits for the run's layers to repaint): the tick moves
    // there, before the change is told, so a reading taken in between is never kept under the tick
    // of the graph without the result, nor taken again when "end" is told (issue #11696).
    const toldProject = dispatcher.events.project;
    dispatcher.events.project = (change) => {
        if (change.slices.includes("runs")) {
            for (const id of dispatcher.state.runs.keys()) {
                noteResultTick(id);
            }
        }
        toldProject?.(change);
    };
    sessionInputs.set(session, inputs);
    sessionScopes.set(session, scope);
    sessionWorking.set(session, working);
    sessionNotifiers.set(session, notifier);
    sessionDraftDrawing.set(session, { pending: () => drawingDraft, settled: () => draftDrawn() });
    sessionHostUsers.set(session, hostUsers);

    return session;
}

/**
 * The rows of the records a pass's dirty keys name, that the snapshot holds.
 * @param graph - The snapshot.
 * @param dirty - The `graph` slice's dirty keys.
 * @returns Their dense indices, by element.
 */
function editedRows(graph: GraphSnapshot, dirty: ReadonlySet<string>): { node: number[]; edge: number[] } {
    const rows = { node: [] as number[], edge: [] as number[] };
    const space = edgeSpaceOf(graph);
    for (const key of dirty) {
        if (key.startsWith("n:")) {
            const row = graph.ids.indexOf(nodeOfKey(key));
            if (row !== INVALID_INDEX) {
                rows.node.push(row);
            }
        } else {
            forEachEdgeOfKey(key, (id) => {
                const row = space.indexOf(id);
                if (row !== INVALID_INDEX) {
                    rows.edge.push(row);
                }
            });
        }
    }

    return rows;
}

/**
 * Whether a pass's dirty keys name record edits and graph values alone: no row added, removed or
 * moved, and nothing else that can change every element.
 * @param dirty - The pass's dirty keys.
 * @returns True when they do.
 */
function recordsOnlyKeys(dirty: ReadonlySet<string>): boolean {
    for (const key of dirty) {
        if (key === ROWS_MOVED || !(key.startsWith("n:") || namesEdges(key) || key.startsWith("v:"))) {
            return false;
        }
    }

    return true;
}

/**
 * Whether a dirty key is one an add or a removal of rows marks: a node or edge record, a graph
 * value, or a rows marker. Anything else -- the direction, say -- can change every element.
 * @param key - The lane key.
 * @returns True for such a key.
 */
function changesRowsOnly(key: string): boolean {
    return (
        key.startsWith("n:") ||
        namesEdges(key) ||
        // A graph value (the import report an add replaces) is read by no layer.
        key.startsWith("v:") ||
        key === ROWS_MOVED ||
        key === NODES_ADDED ||
        key === EDGES_ADDED
    );
}

/**
 * Whether a layer paints each element from that element alone: fixed values only, selected by
 * everything, a column's presence or named ids. Rows appended beside it change nothing it painted.
 *
 * A binding reads the whole column for its domain and can read a node's degree, which an added
 * edge moves at both its ends; a `top` ranks a column; the other selectors can follow the
 * structure or a set. A presence test at an edge's end reads another element's row, which the
 * same pass may have edited. So a layer with any of those is not of this kind.
 * @param entry - The layer.
 * @param rowLocal - The states an element is in or out of by itself now.
 * @returns True when it does.
 */
function paintsRowAlone(entry: CompiledLayer, rowLocal: ReadonlySet<string> = ROW_LOCAL_STATES): boolean {
    return (
        entry.layer.encode === undefined &&
        entry.selector.match !== "expression" &&
        paintsFromRowAndColumn(entry, rowLocal)
    );
}

/** The element states one element is in or out of by itself; see {@link paintsFromRowAndColumn}. */
/** The stack {@link stylesFilteredOut} last answered for, and its answer. */
let filteredOutSeen: { readonly stack: unknown; readonly reads: boolean } | null = null;

/**
 * Whether any layer of a stack selects the state `"filteredOut"`, its eye on or off: then that
 * layer, not the filter, decides how what the filters leave out looks.
 * @param stack - The compiled stack.
 * @returns True when one does.
 */
function stylesFilteredOut(stack: readonly CompiledLayer[]): boolean {
    if (filteredOutSeen?.stack !== stack) {
        filteredOutSeen = {
            stack,
            reads: stack.some(({ layer }) => selectorStates(layer.selector).includes("filteredOut")),
        };
    }

    return filteredOutSeen.reads;
}

const ROW_LOCAL_STATES: ReadonlySet<string> = new Set(["selected", "hovered", "pinned", "outsideWindow", "peeked"]);

/**
 * {@link ROW_LOCAL_STATES} while no filter leaves anything out: `"filteredOut"` holds no element
 * before or after an edit then, so a layer selecting it (the Filtered Out starting row) paints
 * nothing an edit beside it could change.
 */
const ROW_LOCAL_STATES_UNFILTERED: ReadonlySet<string> = new Set([...ROW_LOCAL_STATES, "filteredOut"]);

/**
 * Whether a layer paints each element from that element's own values, read through bindings the
 * engine can tell have settled differently. Appended rows beside it change nothing it painted but
 * what those two checks find: a degree at an added edge's end, and a binding that settled apart.
 *
 * Not of this kind, so an add under one paints the whole graph: a `top`, which ranks a column; a
 * `member` or `rule` selector, whose set can follow the structure; `hover`, which can reach a
 * neighbor; the state `"ghosted"`, which a held filter over the structure decides; a value read at
 * an edge's end, which an edit or a degree moves on every edge at that node; a group's member count,
 * which follows the structure; and a template's
 * `|count` or `|rank`, which no settled fact describes. The other states are of this kind
 * (`ROW_LOCAL_STATES`): an element is selected, hovered or pinned on its own, its own time places
 * it outside the window, each follows a renumbering, and the pass that changes one repaints what
 * it moved in or out.
 * @param entry - The layer.
 * @param rowLocal - The states an element is in or out of by itself now.
 * @returns True when it does.
 */
function paintsFromRowAndColumn(entry: CompiledLayer, rowLocal: ReadonlySet<string> = ROW_LOCAL_STATES): boolean {
    const { match } = entry.selector;
    const { selector } = entry.layer;
    return (
        (match === "everything" ||
            match === "has" ||
            match === "ids" ||
            match === "expression" ||
            (selector.match === "state" && rowLocal.has(selector.state))) &&
        !entry.reads.some((path) => edgeEndPathOf(path) !== undefined || path === MEMBERS_PATH) &&
        // A data spec colors each category over the whole graph, shares a chart's scale and walks Graph values.
        !DATA_CHANNELS.some((channel) => entry.layer.set?.[channel] !== undefined) &&
        !Object.values(entry.layer.encode ?? {}).some(
            (binding) => binding !== undefined && "template" in binding && readsWholeColumn(binding.template),
        )
    );
}

/**
 * The structure a data spec's Graph values walk: each edge at a node by direction, the nodes a group holds, and the
 * member records a collapsed group keeps.
 * @param graph - The snapshot.
 * @param groups - The graph's groups value.
 * @param rowOf - A node id's row.
 * @param recordOf - A node row's record.
 * @returns The structure.
 */
function dataGraphOf(
    graph: GraphSnapshot,
    groups: unknown,
    rowOf: (id: NodeId) => number | undefined,
    recordOf: (row: number) => Readonly<Record<string, unknown>> | undefined,
): Omit<DataGraph, "edgeValue"> {
    const members = new Map<number, number[]>();
    for (const group of containersOf(groups)) {
        const row = rowOf(group.group);
        if (row !== undefined) {
            members.set(
                row,
                group.members.flatMap((id) => rowOf(id) ?? []),
            );
        }
    }

    return {
        directed: graph.directed,
        edgeCount: graph.edgeCount,
        adjacent: (node, direction, visit) => {
            if (!graph.directed) {
                eachAdjacentArc(graph, node, "all", (other, edge) => {
                    visit(other, edge, "out");
                });
                return;
            }

            for (const way of ["out", "in"] as const) {
                if (direction === "both" || direction === way) {
                    eachAdjacentArc(graph, node, way, (other, edge) => {
                        visit(other, edge, way);
                    });
                }
            }
        },
        members: (node) => members.get(node) ?? [],
        held: (node) =>
            (recordOf(node)?.[RESTORE] as { nodes?: Readonly<Record<string, unknown>>[] } | undefined)?.nodes ?? [],
    };
}

/**
 * How many nodes each group holds, read from the graph's groups and rebuilt only when they change.
 * @param read - The graph's groups value, as it stands now.
 * @returns The reader, undefined for a node that holds none.
 */
function membersOf(read: () => unknown): (id: NodeId) => number | undefined {
    let from: unknown = undefined;
    let counts = new Map<NodeId, number>();
    return (id: NodeId): number | undefined => {
        const value = read();
        if (value !== from) {
            from = value;
            counts = new Map(containersOf(value).map((group) => [group.group, group.members.length]));
        }

        return counts.get(id);
    };
}

/**
 * Whether a layer reads a node's degree.
 * @param entry - The layer.
 * @returns True when it does.
 */
function readsStructure(entry: CompiledLayer): boolean {
    return entry.reads.some((path) => (STRUCTURE_PATHS as readonly string[]).includes(path));
}

/**
 * Add the node rows at the ends of the edges from one row on, repeats included. Pushed one by one
 * because an add can carry more edges than a call can take arguments.
 * @param rows - Where they go.
 * @param graph - The snapshot.
 * @param from - The first edge row.
 */
function pushEndsOfEdgesFrom(rows: number[], graph: GraphSnapshot, from: number): void {
    for (let edge = from; edge < graph.edgeCount; edge++) {
        rows.push(graph.edgeSource(edge), graph.edgeTarget(edge));
    }
}

/**
 * How the rows moved since the graph hook last left the picture current, when the store can say:
 * not at all, or by the one renumbering freeze since.
 * @param through - The graph the hook last painted: renumberings then, and its row counts.
 * @param through.renumbers - The store's renumber count then.
 * @param through.nodes - Its node count.
 * @param through.edges - Its edge count.
 * @param now - The same, now.
 * @param now.renumbers - The store's renumber count now.
 * @param now.nodes - The node count now.
 * @param now.edges - The edge count now.
 * @param last - The store's last renumbering.
 * @returns The remaps, null for a kind that kept its rows; or null when the picture cannot follow.
 */
function rowsMoved(
    through: { readonly renumbers: number; readonly nodes: number; readonly edges: number } | null,
    now: { readonly renumbers: number; readonly nodes: number; readonly edges: number },
    last: Renumbering | null,
): ElementRemaps | null {
    if (through === null) {
        return null;
    }

    if (now.renumbers === through.renumbers) {
        return now.nodes >= through.nodes && now.edges >= through.edges ? { node: null, edge: null } : null;
    }

    return now.renumbers === through.renumbers + 1 && last?.count === now.renumbers
        ? { node: last.node, edge: last.edge }
        : null;
}

/**
 * Whether a layer reads an attribute field a record edit changed: one of its paths names the field,
 * on the kind of element it paints.
 * @param entry - The layer.
 * @param changed - The fields changed, by element.
 * @param changed.node - The node fields changed.
 * @param changed.edge - The edge fields changed.
 * @returns True when it does.
 */
function readsAnyField(entry: CompiledLayer, changed: { readonly node: string[]; readonly edge: string[] }): boolean {
    // A node layer's Graph values read edge values too.
    const walks = DATA_CHANNELS.some((channel) =>
        (entry.layer.set?.[channel] as { entries?: readonly object[] } | undefined)?.entries?.some(
            (each) => "graph" in each,
        ),
    );
    const fields = walks ? [...changed.node, ...changed.edge] : changed[entry.layer.target];
    if (fields.length === 0) {
        return false;
    }

    return entry.reads.some((path) => {
        const read = dependencyOf(path);
        return "field" in read && fields.includes(read.field);
    });
}

/**
 * The scopes a stack's `{match:"member"}` and `{match:"rule"}` layers name.
 * @param stack - The stack, or null before it exists.
 * @param shownByDefault - Whether the session reads the working graph (`selectorScope`).
 * @returns The scopes.
 */
function layerScopesOf(stack: SessionStylesApi | null, shownByDefault: boolean): Scope[] {
    return (stack?.list() ?? []).flatMap((layer) => {
        const scope = selectorScope(layer.selector, shownByDefault);
        return scope === null ? [] : [scope];
    });
}

/**
 * A note's first line with any characters, cut to 80 code points: how `sets.usedBy` labels it.
 * @param text - The note's text.
 * @returns The label.
 */
function firstLineOf(text: string): string {
    const line = text.split(/\r\n|\r|\n/).find((candidate) => candidate.trim() !== "") ?? "";
    return Array.from(line.trim()).slice(0, 80).join("");
}

/** What names a set from outside the session, for `usedBy`. */
type SetsUsersProvider = () => Iterable<{ readonly user: SetUser; readonly scope: Scope | RuleTree }>;

/** Each session's outside users of sets. */
const sessionHostUsers = new WeakMap<GraphSession, SetsUsersProvider[]>();

/**
 * Add users of sets that live outside the session -- the element's running layout -- to what
 * `sets.usedBy` reports. Internal.
 * @param session - a session this module built
 * @param provider - reads the users now
 * @throws An Error for a session this module did not build.
 */
export function addSetsUsers(session: GraphSession, provider: SetsUsersProvider): void {
    const providers = sessionHostUsers.get(session);
    if (providers === undefined) {
        throw new Error("Not a session built by createGraphSession.");
    }

    providers.push(provider);
}

/** Each session's change notifier, for the live users of sets and the element's frame source. */
const sessionNotifiers = new WeakMap<GraphSession, SetsNotifier>();

/**
 * A session's change notifier and re-resolution scheduler (design/sets 11). Internal.
 * @param session - a session this module built
 * @returns its notifier
 * @throws An Error for a session this module did not build.
 */
export function setsNotifierOfSession(session: GraphSession): SetsNotifier {
    const notifier = sessionNotifiers.get(session);
    if (notifier === undefined) {
        throw new Error("Not a session built by createGraphSession.");
    }

    return notifier;
}

/** Each session's input counters, beside it rather than on it so the published type gains nothing. */
const sessionInputs = new WeakMap<GraphSession, InputCounters>();

/**
 * Whether any step of a rule's selections reads a run.
 * @param stepRuns - The session's step runs.
 * @param rule - The rule.
 * @param run - The run.
 * @returns True when one does.
 */
function ruleReadsRun(stepRuns: StepRuns, rule: RuleTree, run: Run): boolean {
    let found = false;
    mapUnions(rule, (leaf) => {
        found ||= leaf.branches.some((branch) => branch.steps.some((step) => stepRuns.reads(step, leaf.within, run)));
        return leaf;
    });
    return found;
}

/** Each session's working graph, for the internal readers of its view. */
const sessionWorking = new WeakMap<GraphSession, WorkingGraph>();

/**
 * A session's working graph: the view of what is shown, which every reader naming no scope reads
 * while `workingGraph` is on. Internal.
 * @param session - a session this module built
 * @returns its working graph
 * @throws An Error for a session this module did not build.
 */
export function workingGraphOfSession(session: GraphSession): WorkingGraph {
    const working = sessionWorking.get(session);
    if (working === undefined) {
        throw new Error("Not a session built by createGraphSession.");
    }

    return working;
}

/** Each session's source draft drawing, for the element's waits for the final picture. */
const sessionDraftDrawing = new WeakMap<GraphSession, DraftDrawing>();

/** Whether a session's graph is still on its way to what its source draft shows, and how to wait for it. */
export interface DraftDrawing {
    /** True while the draft's After is landing or being taken off again. */
    pending(): boolean;
    /** Settles once the graph draws what the draft shows now. */
    settled(): Promise<void>;
}

/**
 * A session's source draft drawing: a drawn After is written to the graph beside the queue, so a wait for the
 * final picture asks this as well, or it could end on the graph halfway between Before and After. Internal.
 * @param session - a session this module built
 * @returns its draft drawing
 * @throws An Error for a session this module did not build.
 */
export function draftDrawingOfSession(session: GraphSession): DraftDrawing {
    const drawing = sessionDraftDrawing.get(session);
    if (drawing === undefined) {
        throw new Error("Not a session built by createGraphSession.");
    }

    return drawing;
}

/** Each session's scope resolver, for the internal readers that want its bitmaps. */
const sessionScopes = new WeakMap<GraphSession, ScopeResolver>();

/**
 * A session's scope resolver, with the synchronous doors the published `session.scope` lacks.
 * Internal.
 * @param session - a session this module built
 * @returns its resolver
 * @throws An Error for a session this module did not build.
 */
export function scopeResolverOfSession(session: GraphSession): ScopeResolver {
    const scope = sessionScopes.get(session);
    if (scope === undefined) {
        throw new Error("Not a session built by createGraphSession.");
    }

    return scope;
}

/**
 * A session's kept sets. Internal: the tests' spelling of `session.sets`.
 * @param session - a session
 * @returns its sets
 */
export function setsOfSession(session: GraphSession): SetsApi {
    return session.sets;
}

/**
 * A session's input counters: its input tick and its attribute revisions (design/sets 6.2).
 * Internal.
 * @param session - a session this module built
 * @returns its counters
 * @throws An Error for a session this module did not build.
 */
export function inputCountersOfSession(session: GraphSession): InputCounters {
    const inputs = sessionInputs.get(session);
    if (inputs === undefined) {
        throw new Error("Not a session built by createGraphSession.");
    }

    return inputs;
}

/** The context of the `runs` hook's repaint: nothing cancels it, and it reports nowhere. */
/**
 * Whether two byte masks hold the same bytes; null is every element.
 * @param a - One mask.
 * @param b - The other.
 * @returns True when they agree.
 */
function sameBytes(a: Uint8Array | null, b: Uint8Array | null): boolean {
    if (a === b) {
        return true;
    }
    if (a === null || b === null) {
        return false;
    }
    return a.length === b.length && a.every((byte, at) => byte === b[at]);
}

const RUNS_PASS = Object.freeze({ signal: new AbortController().signal, report: () => undefined });

/**
 * {@link RUNS_PASS} for a pass that paints only the rows an edit changed: what it paints is all
 * that changed, so the renderer places those and visits nothing else.
 */
const ROWS_PASS = Object.freeze({ ...RUNS_PASS, rowsOnly: true });

/**
 * The selection, once the session has one.
 *
 * The scope resolver reads the selection through a call, and this is the one moment where that
 * could be asked too early. It is an internal invariant rather than a consumer's mistake, so it
 * fails loudly instead of answering with an empty set -- a `"selection"` scope silently resolving
 * to nothing is a run over no elements that reports success.
 * @param held - The selection, or null while the session is still being assembled.
 * @returns The selection.
 * @throws A `GraphtyError` coded `E_UNSUPPORTED` when it is asked for too early.
 */
function requireSelection(held: SelectionOwner | null): SelectionOwner {
    if (held === null) {
        throw new GraphtyError({
            code: "E_UNSUPPORTED",
            message: "This session's selection was read before the session finished being built.",
            source: "run",
        });
    }

    return held;
}

/**
 * The query engine, which is built after the scope and visibility APIs that read it.
 * @param held - The engine, once built.
 * @returns The engine.
 * @throws A `GraphtyError` coded `E_UNSUPPORTED` when it is asked for too early.
 */
function requireQuery(held: QueryEngine | null): QueryEngine {
    if (held === null) {
        throw new GraphtyError({
            code: "E_UNSUPPORTED",
            message: "This session's query engine was read before the session finished being built.",
            source: "run",
        });
    }

    return held;
}

/**
 * Publish one session event to whoever is watching it.
 *
 * A copy of the subscriber set is walked, so that a handler unsubscribing itself -- which a
 * "tell me once" listener does -- cannot change the set under the loop it is in. A throwing
 * handler is contained: one broken status chip must not stop the next one being told, and its
 * error still reaches the console and `window.onerror`.
 * @param watchers - Every subscriber, by event.
 * @param event - Which event.
 * @param detail - What to tell them.
 */
function publish<K extends keyof SessionEventMap>(watchers: Watchers, event: K, detail: SessionEventMap[K]): void {
    const subscribers = watchers.get(event);

    if (subscribers === undefined) {
        return;
    }

    for (const handler of [...subscribers]) {
        try {
            (handler as (value: SessionEventMap[K]) => void)(detail);
        } catch (error) {
            // A watcher's failure is the watcher's: the session carries on, and the error is
            // reported and rethrown unhandled, as an EventTarget listener's is.
            reportCaught(error);
            queueMicrotask(() => {
                throw error;
            });
        }
    }
}

/**
 * Publish `data:changed` for a project change that applied graph op logs, when anyone listens and
 * the change added, removed or rewrote a node or edge. A rollback publishes nothing: what it reverts
 * was never told.
 * @param watchers - The session's watchers.
 * @param change - The project change.
 * @param change.cause - What made it.
 * @param change.graph - The op logs it applied, in order.
 */
function tellData(
    watchers: Watchers,
    change: {
        readonly cause: SessionEventMap["data:changed"]["cause"];
        readonly graph?: Parameters<typeof graphDiffOf>[0];
    },
): void {
    if (change.graph === undefined || change.cause === "rollback" || (watchers.get("data:changed")?.size ?? 0) === 0) {
        return;
    }

    const diff = graphDiffOf(change.graph);
    const count = (ids: { readonly nodes: unknown[]; readonly edges: unknown[] }): number =>
        ids.nodes.length + ids.edges.length;
    if (count(diff.added) + count(diff.removed) + count(diff.updated) === 0) {
        return;
    }

    const frozen = <T extends object>(ids: T): Readonly<T> => {
        for (const list of Object.values(ids)) {
            Object.freeze(list);
        }

        return Object.freeze(ids);
    };
    publish(
        watchers,
        "data:changed",
        Object.freeze({
            added: frozen(diff.added),
            removed: frozen(diff.removed),
            updated: frozen(diff.updated),
            fields: frozen(diff.fields),
            cause: change.cause,
        }),
    );
}

/**
 * One run, in the shape the results API looks runs up in.
 * @param runs - The runs this session holds, which name it.
 * @param run - The run.
 * @returns The entry.
 */
function toResultsEntry(runs: SessionRunsApi, run: Run): ResultsRunEntry {
    return {
        id: run.id,
        distinguishedBy: run.distinguishedBy,
        siblingsDifferBy: run.siblingsDifferBy,
        shape: run.shape,
        ...(run.result === undefined ? {} : { result: run.result }),
        ...(run instanceof ManagedRun && run.resultExecution !== undefined ? { execution: run.resultExecution } : {}),
    };
}

/**
 * One run by id, in the shape the results API looks runs up in.
 * @param runs - The runs this session holds.
 * @param id - The run id.
 * @returns The entry, or undefined when there is no such run.
 */
function runEntry(runs: SessionRunsApi, id: string): ResultsRunEntry | undefined {
    const run = runs.get(id);

    return run === undefined ? undefined : toResultsEntry(runs, run);
}

/**
 * Assemble what `estimate` and `plan` read.
 * @param runsOptions - What the host said about running algorithms.
 * @param data - The session's data surface, which maintains the statistics.
 * @param resolveScope - Resolves a scope specification against the graph as it stands.
 * @param defaultScope - What a command that names no scope gets.
 * @param acceleration - The controller whose capabilities decide whether an accelerator is here.
 * @param keptSets - The kept sets, for the scopes a refused run is pointed at.
 * @returns The context.
 */
function planningContext(
    runsOptions: SessionRunsOptions,
    data: SessionData,
    resolveScope: (spec: Scope) => ResolvedScope,
    defaultScope: Scope,
    acceleration: AccelerationControllerLike,
    keptSets: NonNullable<PlanningContext["keptSets"]>,
): PlanningContext {
    const defaultCaveats: Caveats =
        runsOptions.defaultCaveats === undefined ? PLANNED_CAVEATS : { facts: [], ...runsOptions.defaultCaveats };

    return {
        algorithms: () => SESSION_CATALOG_TABLES.algorithms(),
        // The whole graph's shape: a run's scope is resolved against it.
        statistics: () => data.statistics({ scope: "all" }),
        resolveScope,
        defaultScope,
        limits: runsOptions.limits ?? DEFAULT_COST_GATE_LIMITS,
        defaultCaveats,
        // The one weight rule is judged over the edges the run reads (design 8.6).
        loadedWeight: (spec) => {
            const loaded = data.loadedWeightOver(null);
            // Only a source-steps build mixes meanings; nothing else resolves the scope here.
            if (loaded?.mixed === undefined || spec === undefined || spec === "graph") {
                return loaded;
            }
            const { edges } = resolveScope(spec);
            return data.loadedWeightOver((edge) => edges.has(edge));
        },
        // "idle" counts: an accelerator IS attached and the node count is merely below the
        // threshold at which the element bothers to use it, so an algorithm that needs one can run.
        acceleratorAvailable: () => ACCELERATOR_ATTACHED.has(acceleration.capabilities.acceleration.state),
        keptSets,
        // The page's own calibration unless the host supplies its measured throughput.
        calibration: runsOptions.calibration ?? currentCalibration,
        ...(runsOptions.measurements === undefined ? {} : { measurements: runsOptions.measurements }),
    };
}

/**
 * Add what kept sets and runs name to a rebuild's references: a fixed set's or a path's members,
 * and the nodes a run's node-id parameters hold (a shortest path's source and target).
 * @param state - The project state.
 * @param nodes - The node references, added to.
 * @param members - The edge references, added to.
 */
function heldBySetsAndRuns(state: Pick<ProjectState, "sets" | "runs">, nodes: NodeId[], members: EdgeMember[]): void {
    for (const { definition } of state.sets.values()) {
        if (definition.kind === "fixed" || definition.kind === "path") {
            pushAll(nodes, definition.nodes);
            const edges: readonly (EdgeMember | readonly EdgeMember[] | null)[] = definition.edges ?? [];
            pushAll(
                members,
                edges.flat().filter((edge) => edge !== null),
            );
        }
    }
    const algorithms = SESSION_CATALOG_TABLES.algorithms();
    for (const { command } of state.runs.values()) {
        const options = algorithms.find((each) => each.key === command.algorithm)?.options ?? [];
        for (const option of options) {
            const value = command.params?.[option.name];
            if (option.type === "node-id" && (typeof value === "string" || typeof value === "number")) {
                nodes.push(value);
            }
        }
    }
}

/**
 * Settles in a task of its own, after every task already queued.
 * @returns Settles as above.
 */
function nextTask(): Promise<void> {
    return new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
    });
}
