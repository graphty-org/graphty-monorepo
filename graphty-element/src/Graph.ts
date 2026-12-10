/// <reference types="@webgpu/types" />
// Force side-effect imports to not be tree-shaken
import "./data/index"; // register all internal data sources
import "./layout/index"; // register all internal layouts
import "./algorithms/index"; // register all internal algorithms
// Babylon.js installs scene.pick and scene.beginAnimation / stopAnimation only when these load.
// test/packaging/babylon-side-effects.test.ts requires them wherever those methods are called.
import "@babylonjs/core/Culling/ray.js";
import "@babylonjs/core/Animations/animatable.js";

import type { AbstractEngine, Nullable, Observer } from "@babylonjs/core";
import { Animation } from "@babylonjs/core/Animations/animation.js";
import { CubicEase, EasingFunction } from "@babylonjs/core/Animations/easing.js";
import { Camera } from "@babylonjs/core/Cameras/camera.js";
import { Engine } from "@babylonjs/core/Engines/engine.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { WebGPUEngine } from "@babylonjs/core/Engines/webgpuEngine.js";
import { PointerEventTypes } from "@babylonjs/core/Events/pointerEvents.js";
import type { Effect } from "@babylonjs/core/Materials/effect.js";
import { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import { Observable } from "@babylonjs/core/Misc/observable.js";
import { Scene } from "@babylonjs/core/scene.js";
import type { WebXRDefaultExperience } from "@babylonjs/core/XR/webXRDefaultExperience.js";
import { WebXRState } from "@babylonjs/core/XR/webXRTypes.js";
import type { GraphSnapshot } from "@graphty/graph-format";
import cloneDeep from "lodash/cloneDeep.js";
import isEqual from "lodash/isEqual.js";

import { ACCELERATION_POLICY_DEFAULT, AccelerationController } from "./acceleration";
import { VoiceInputAdapter } from "./ai/input/VoiceInputAdapter";
import type { ApiKeyManager } from "./ai/keys";
import { sessionColumns } from "./algorithms/input/columns";
import { peekDerivedInputs } from "./algorithms/input/ScopedInput";
import type { BasemapConfig, BasemapStatus, GlobeLook, MapFrameFact } from "./config/Basemap";
import type { LocationMapFrame } from "./layout/locationMap/place";
import { flatMapReach } from "./layout/locationMap/reach";
import { GraphtyLogger, type Logger } from "./logging";
import { BasemapManager, mapCorners } from "./managers/BasemapManager";
import { CAMERA_LOG_INTERVAL_MS, frameFacts, throttle, viewLog } from "./managers/viewLog";
import type { GraphSceneMetadata } from "./types/sceneMetadata";
import { pushAll } from "./utils/pushAll";

const graphLogger: Logger = GraphtyLogger.getLogger(["graphty", "graph"]);

/**
 * Whether an engine draws on a WebGL1 context, which compiles no GLSL ES 3.00 shader.
 * @param engine - The engine.
 * @returns True for WebGL1; false for WebGL2, WebGPU and NullEngine.
 */
function isWebGL1(engine: AbstractEngine): boolean {
    return engine instanceof Engine && !(engine instanceof NullEngine) && engine.webGLVersion < 2;
}

/** One {@link Graph.waitForStableFrame} call: whether it gave up, and how to stop its current round. */
/** The parts of a click's pointer event that decide what it does to the selection. */
interface ClickModifiers {
    button?: number;
    shiftKey?: boolean;
    ctrlKey?: boolean;
    altKey?: boolean;
    metaKey?: boolean;
}

interface StableFrameWait {
    gaveUp: boolean;
    stop: (() => void) | undefined;
    /** How many rounds found the canvas resized and went round again, for the reason a timeout names. */
    resizes: number;
}

/**
 * How long {@link Graph.waitForStableFrame} waits before it gives up and says so.
 *
 * Generous, because it is not a pacing device: every graph this has been measured on reaches a
 * final picture inside two and a half seconds, and the cases that do not are broken rather than
 * slow -- a data source that never answers, a render loop nothing is driving. The wait exists to
 * name that failure out loud instead of handing back a moving picture.
 */
const DEFAULT_STABLE_FRAME_TIMEOUT_MS = 30000;

/**
 * The default wait of {@link Graph.waitForStableFrame}: 30 seconds, or a test harness's own hang
 * guard when it sets the global `globalThis.__GRAPHTY_WAIT_GUARD_MS__` (a positive number). A
 * harness on a busy machine draws slower than any fixed default, and its one guard is what ends a
 * real hang there; the graphty monorepo's test setup sets it from tools/test-wait-guard.mjs.
 * @returns The default wait in milliseconds.
 */
function defaultStableFrameTimeoutMs(): number {
    const guard = (globalThis as { __GRAPHTY_WAIT_GUARD_MS__?: unknown }).__GRAPHTY_WAIT_GUARD_MS__;
    return typeof guard === "number" && guard > 0 ? guard : DEFAULT_STABLE_FRAME_TIMEOUT_MS;
}

/**
 * Whether a shader module's code can be drawn with. Which type `code` has depends on the WebGPU
 * types a compilation sees: Babylon's also allow SPIR-V, which is binary and not looked into.
 * @param code - The module's code.
 * @returns False for WGSL with no entry point.
 */
function hasEntryPoint(code: string | Uint32Array): boolean {
    return typeof code !== "string" || /@(?:vertex|fragment|compute)\b/.test(code);
}

/**
 * How much one `zoomStep` moves the camera: a fifth nearer or further, the smallest change that
 * reads as a change on a graph of any size.
 */
const ZOOM_STEP_FACTOR = 1.25;

/**
 * How near the camera comes to a map, as a share of its size: about 640 m above the earth on a
 * globe. Single-precision positions are good to about a pixel there, whatever the map's size.
 */
const MAP_CLEARANCE = 1e-4;
/** The most frames an after-frame listener waits for a repaint spread over several to finish. */
const PAINT_DRAWN_FRAMES = 8;

/**
 * From this many nodes and edges together, a 2D/3D switch or a change of layout is announced as
 * long work (`progress:changed` with task `"dimension"` or `"layout"`) and the page presents one
 * frame before it runs. Measured at 50,000 nodes and 100,000 edges, a 2D/3D switch took about
 * 0.55 s (batched) and 1.2 s (objects); a graph under this floor switches in well under a second,
 * and the frame the announcement costs is not spent on it.
 */
const LONG_WORK_ELEMENTS = 50_000;

/**
 * The gap a held draft preview keeps between a node the draft adds and any other node, as a share of the two
 * nodes' radii.
 */
const DRAFT_SPREAD_GAP = 0.15;

/**
 * Above this many comparisons of a node the draft adds with another node, a held preview leaves the nodes it
 * adds where the layout put them.
 */
const DRAFT_SPREAD_LIMIT = 4_000_000;

/** How many times a node the draft adds is pushed off the nodes it is drawn over, at most. */
const DRAFT_SPREAD_ROUNDS = 4;

/** The pending work a held preview's push waits beside: its own, and nothing else. */
const DRAFT_SPREAD_WORK: ReadonlySet<string> = new Set(["draft-spread"]);

/** A move in the plane facing the camera, in scene units. */
interface PlaneMove {
    x: number;
    y: number;
}

/** A node in the plane facing the camera, and how far it reaches, in scene units. */
interface PlaneDisc {
    readonly x: number;
    readonly y: number;
    readonly radius: number;
}

/**
 * How far to move a disc in the plane facing the camera so it is drawn over none of some others, with a gap between.
 * @param disc - The disc.
 * @param others - The others.
 * @returns The move, or null when it is drawn over none.
 */
function pushOff(disc: PlaneDisc, others: readonly PlaneDisc[]): PlaneMove | null {
    const now = { x: disc.x, y: disc.y };
    for (let round = 0; round < DRAFT_SPREAD_ROUNDS; round++) {
        const push = { x: 0, y: 0 };
        for (const other of others) {
            addPush(push, { ...now, radius: disc.radius }, other);
        }

        if (push.x === 0 && push.y === 0) {
            break;
        }

        now.x += push.x;
        now.y += push.y;
    }

    const free = clearSpot({ ...now, radius: disc.radius }, disc, others) ?? now;
    return free.x === disc.x && free.y === disc.y ? null : { x: free.x - disc.x, y: free.y - disc.y };
}

/** How many spots around a node a disc squeezed between nodes tries, to get out. */
const DRAFT_SPREAD_ANGLES = 16;

/**
 * Where a disc the pushes left drawn over others goes instead: the pushes off two nodes on either side cancel out,
 * so it tries each spot just clear of a node it is drawn over and takes the one clear of all nearest where it began.
 * @param at - Where the pushes left it.
 * @param disc - Where it began.
 * @param others - The others.
 * @returns The spot; `at` when it is clear already, or null when no spot tried is clear.
 */
function clearSpot(at: PlaneDisc, disc: PlaneDisc, others: readonly PlaneDisc[]): PlaneMove | null {
    const over = (x: number, y: number): PlaneDisc[] =>
        others.filter((other) => shortOf({ x, y, radius: at.radius }, other) > 0);
    const under = over(at.x, at.y);
    if (under.length === 0) {
        return at;
    }

    // ponytail: tries DRAFT_SPREAD_ANGLES spots round each node it is over, each against every other node.
    let best: PlaneMove | null = null;
    let bestDistance = Infinity;
    for (const other of under) {
        // A little past the gap, so the spot found is clear of the node it was tried round.
        const reach = (at.radius + other.radius) * (1 + DRAFT_SPREAD_GAP) * 1.001;
        for (let k = 0; k < DRAFT_SPREAD_ANGLES; k++) {
            const angle = (2 * Math.PI * k) / DRAFT_SPREAD_ANGLES;
            const x = other.x + Math.cos(angle) * reach;
            const y = other.y + Math.sin(angle) * reach;
            const distance = Math.hypot(x - disc.x, y - disc.y);
            if (distance < bestDistance && over(x, y).length === 0) {
                best = { x, y };
                bestDistance = distance;
            }
        }
    }

    return best;
}

/**
 * How much nearer one disc is to another than the gap allows; zero or less when they are apart.
 * @param disc - The one.
 * @param other - The other.
 * @returns The shortfall, in scene units.
 */
function shortOf(disc: PlaneDisc, other: PlaneDisc): number {
    return (disc.radius + other.radius) * (1 + DRAFT_SPREAD_GAP) - Math.hypot(disc.x - other.x, disc.y - other.y);
}

/**
 * Add to a push what moves one disc off another, with a gap between; nothing when they are apart.
 * @param push - The push so far.
 * @param disc - The disc moved.
 * @param other - The other.
 */
function addPush(push: PlaneMove, disc: PlaneDisc, other: PlaneDisc): void {
    const dx = disc.x - other.x;
    const dy = disc.y - other.y;
    const apart = Math.hypot(dx, dy);
    const short = shortOf(disc, other);
    if (short <= 0) {
        return;
    }

    // Right on top of it: any way out will do.
    const centred = apart < 1e-6;
    push.x += centred ? short : (dx / apart) * short;
    push.y += centred ? 0 : (dy / apart) * short;
}

import { measureBounds } from "./camera/bounds.js";
import { fullInsets } from "./camera/insets.js";
import { cameraRefusal, stateProblem } from "./camera/mode.js";
import { FLAT_HALF_WIDTH_AT_ZOOM_ONE, orbitAnglesToPosition } from "./camera/orbit.js";
import { orientationOf } from "./camera/orientation.js";
import type { GraphOverview, OverviewOptions } from "./camera/overview.js";
import { presetsOf, type SkippedPreset, splitPresetImport } from "./camera/presets.js";
import {
    type CameraViewContext,
    cameraViewIds,
    cameraViewModes,
    isCameraViewName,
    resolveCameraView,
} from "./camera/resolve.js";
import {
    type EasingName,
    isTourPause,
    planTourStops,
    stopTarget,
    type TourEndReason,
    type TourInput,
    type TourPlan,
    type TourPlanContext,
} from "./camera/tour.js";
import type { CameraState, CameraViewExtent, DrawingMode, GraphBounds, ViewInsets } from "./camera/types.js";
import { type CameraController, cameraForViewMode, type CameraKey, CameraManager } from "./cameras/CameraManager";
import type { CameraGestureKind } from "./cameras/gestureEnd";
import { OrbitCameraController } from "./cameras/OrbitCameraController";
import { type OverviewInputs, OverviewSource, watchOverview } from "./cameras/overview";
import { TwoDCameraController } from "./cameras/TwoDCameraController";
import { algorithmByKey, algorithmByLegacyKey } from "./catalog/algorithms";
import { onCameraViewRegistered } from "./catalog/cameraRegistry";
import type { CanvasKeyAction } from "./catalog/canvasKeys";
import { undetectedFormat } from "./catalog/detect";
import { layoutIdForEngine } from "./catalog/layouts";
import { registeredAlgorithmByKey } from "./catalog/registry";
import type {
    AlgorithmKey,
    Channel,
    ChannelValue,
    DrawnShaders,
    EdgeId,
    ElementAtResult,
    FormatId,
    GroupOutlineAtResult,
    NodeId,
    Scope,
    ScopeInput,
} from "./catalog/types";
import {
    AdHocData,
    type ColorScheme,
    DEFAULT_SELECTION_STYLE,
    defaultXRConfig,
    FetchEdgesFn,
    FetchNeighborEdgesFn,
    FetchNodesFn,
    GraphBackground,
    type GraphBackgroundConfig,
    type GraphBehaviorConfig,
    GraphBehaviorOpts,
    type GraphSelectionStyleInput,
    GraphSelectionStyleOpts,
    type NodeStyleConfig,
    type StyleSchemaV1,
    StyleTemplate,
    type ViewMode,
    type XRConfig,
} from "./config";
import { type AlgorithmOnLoad, DataConfig } from "./config/DataConfig";
import { RenderSettingsOpts } from "./config/GraphBehavior";
import { DEFAULT_LIGHTING, isLighting, type Lighting, LIGHTING_VALUES } from "./config/Lighting";
import { drawnText, labelTextOf, richTextLabelOptions, type RichTextStyleType } from "./config/RichTextStyle";
import { type PartialXRConfig, xrConfigSchema } from "./config/xr-config-schema";
import { type ExportGraphOptions, type ExportResult, exportRevision, exportSession } from "./data/export";
import { WRITABLE_LANE, writableLane } from "./data/lane";
import { fetchBytes, sampleOf } from "./data/source-bytes";
import { type Edge, edgeInternals } from "./Edge";
import { GraphtyError, isGraphtyError } from "./errors";
import type { GraphtyErrorCode } from "./errors/codes";
import {
    EventCallbackType,
    EventOfType,
    EventType,
    type LimitsWarningEvent,
    type ReducedMotionChangedEvent,
    type RenderLostEvent,
    type RenderRestoredEvent,
    type RenderWarningEvent,
    type TourEndedEvent,
    type TourProgressEvent,
    type XRMenuSelectEvent,
    type XRSessionEndedEvent,
    type XRSessionStartedEvent,
} from "./events";
import { attachRegionGesture } from "./input/RegionSelectGesture";
import { FixedLayout } from "./layout/FixedLayoutEngine";
import { layoutEngineInternals } from "./layout/LayoutEngine";
import { SimulationLayoutEngine } from "./layout/SimulationLayoutEngine";
import {
    type AddEdgesOptions,
    AlgorithmManager,
    DataManager,
    DefaultGraphContext,
    EventManager,
    type GraphContext,
    type GraphContextConfig,
    InputManager,
    type InputManagerConfig,
    laneStoreOf,
    LayoutManager,
    LifecycleManager,
    type Manager,
    nodeFramingBox,
    OperationQueueManager,
    type RecordedInputEvent,
    RenderManager,
    SelectionManager,
    StatsManager,
    StylePainter,
    UpdateManager,
    type ViewMasks,
} from "./managers";
import { dataManagerInternals, disposeReleased } from "./managers/DataManager";
import { animatesEveryFrame } from "./managers/everyFrameAnimations";
import {
    type EdgeLabelCounts,
    LabelDeclutter,
    NO_EDGE_LABELS,
    NO_NODE_LABELS,
    type NodeLabel,
    type NodeLabelCounts,
} from "./managers/LabelDeclutter";
import { layoutManagerInternals } from "./managers/LayoutManager";
import { afterNextFrame } from "./managers/loadFrames";
import type { PendingWork } from "./managers/PendingWork";
import { RecoveringWebGPUEngine } from "./managers/RecoveringWebGPUEngine";
import {
    type LayoutDevice,
    openWebGPUEngine,
    type PixelRatio,
    RENDERER_REQUESTS,
    type RendererRequest,
    type RendererStatus,
} from "./managers/RenderManager";
import { bootstrapEdgePaint, bootstrapNodePaint } from "./managers/StylePainter";
import { columnBoxes, type ColumnFraming, columnRowBox } from "./managers/UpdateManager";
import { AnnotationMeshes } from "./meshes/AnnotationMeshes";
import { arrowCapMeshes, pulledCapHosts } from "./meshes/ArrowCapBatch";
import { edgeDrawPlace, edgeMeshMadeAt } from "./meshes/EdgeLineBatch";
import { EdgeRowLines, pulledLineSortsWith } from "./meshes/EdgeRowLines";
import { payLabelAnimations } from "./meshes/labelAnimationDebt";
import { closeRectOnScreen, hasCloseLabels, inRect, isCloseLabel } from "./meshes/labelClose";
import { labelFontsLoading, watchFontLoads } from "./meshes/labelFonts";
import { MeshCache } from "./meshes/MeshCache";
import type {
    ModelCheck,
    ModelCheckOptions,
    ModelPreview,
    ModelPreviewOptions,
    PreviewEngines,
} from "./meshes/ModelPreview";
import { type ColumnRow, NodeBatches, type RenderPath, renderPathDefault, type RowCounts } from "./meshes/NodeBatch";
import { forgetGlyphs } from "./meshes/NodeDecorationMesh";
import { NodeEffects } from "./meshes/NodeEffects";
import { sceneLighting } from "./meshes/NodeLighting";
import { NodeMesh } from "./meshes/NodeMesh";
import { NodeShaderDrawing } from "./meshes/NodeShaderDrawing";
import {
    modelThumbnail,
    type ModelThumbnailOptions,
    nodeThumbnail,
    type NodeThumbnailOptions,
} from "./meshes/NodeThumbnail";
import { PatternedLineMesh } from "./meshes/PatternedLineMesh";
import { type Antialias, type LeanLines, pulledEdgesDefault, smoothLinesIn } from "./meshes/PulledLineBatch";
import { keepLabelDepth, RichTextLabel } from "./meshes/RichTextLabel";
import { onRewriteMissed } from "./meshes/RowPullPlugin";
import { loadChunk, loadModel, ModelLoadFailure } from "./models/loadModel";
import { type ModelTemplate, optionsOf } from "./models/ModelCache";
import { TextureCache } from "./models/TextureCache";
import {
    keepNodeMeshForDimension,
    Node,
    type NodeIdType,
    nodeInternals,
    releaseNodeMesh,
    SELECTION_HALO_MESH,
} from "./Node";
import { leaveRow, nodeActionManagerOf, nodePointerRosterOf, pointerEventTime, type RowHover } from "./NodeBehavior";
import { EdgeIdTarget } from "./render/EdgeIdTarget";
import { HOVER_RADIUS_PX, NodeIdTarget } from "./render/NodeIdTarget";
import {
    type CanvasPoint,
    clickEdgeAt,
    hoverEdgeAt,
    insidePolygon,
    openRowScan,
    pickAsDrawn,
    pickCloseLabel,
    pickNodeId,
    pickWorldPoint,
    pressEdgeAt,
    regionWork,
    type RowLinePicks,
    rowScanOf,
    screenProjector,
    useEdgeIdTarget,
    useFrozenRows,
    useNodeIdTarget,
} from "./render/PickService";
import { type DrawnTarget, RowTable } from "./render/RowTable";
import { ScreenshotCapture } from "./screenshot/ScreenshotCapture.js";
import type { ScreenshotOptions, ScreenshotResult } from "./screenshot/types.js";
import { createElementSession, type ElementSession, type GraphSession } from "./session";
import { ANNOTATIONS_VALUE } from "./session/annotations";
import type { AssetRecord, AssetsApiInternal } from "./session/assets/AssetsApi";
import { TEMPLATE_RUNS } from "./session/commands/algo";
import { readProjectConfig } from "./session/commands/config";
import {
    addsRows,
    checkMutation,
    checkRows,
    COLUMNS_VALUE,
    type DataMutation,
    recordFault,
    SOURCE_VALUE,
    SOURCES_VALUE,
} from "./session/commands/data";
import type { BatchCommand } from "./session/commands/index";
import { DEFAULT_LAYOUT } from "./session/commands/layout";
import { unknownFollowed } from "./session/commands/view";
import {
    addSetsUsers,
    dispatcherOf,
    draftDrawingOfSession,
    handGraphPaintToRenderer,
    paintAddedRows,
    repaintGraphPass,
    scopeResolverOfSession,
    sessionDataOf,
    sessionRunsOf,
    setsNotifierOfSession,
    workingGraphOfSession,
} from "./session/GraphSession";
import { ISSUES_VALUE } from "./session/issues";
import { DEFAULT_LIMITS, fullDetailOverBudget, type LimitsOption, RenderLimits } from "./session/limits";
import { loadLineOf, type LoadTurn } from "./session/loadLine";
import type { SessionCommand } from "./session/planning";
import {
    cancelReasonOf,
    type Dispatcher,
    type DispatchFunction,
    queueScheduler,
    type TransactionOptions as DispatcherTransactionOptions,
} from "./session/project/Dispatcher";
import { deepFreeze } from "./session/project/draft";
import { EDGES_ADDED, NODES_ADDED } from "./session/project/graphOps";
import type { GraphSlice, LayoutChoice } from "./session/project/state";
import { reportCaught, strictStateEnabled, strictViolation } from "./session/project/strict";
import type { Run, StartOptions } from "./session/runs";
import type { SelectionDelta, SelectionOp, SelectionTarget } from "./session/selection";
import { shadersControllerOf } from "./session/shaders";
import type { CodedFact } from "./session/shared";
import { PROVENANCE_VALUE } from "./session/sources/provenance";
import type { StyleSuggestion } from "./session/styles";
import { suggestionCommand } from "./session/styles/autoApply";
import { toColorValue } from "./session/styles/channels";
import type { FileStyleOptions } from "./session/styles/fileStyles/translate";
import type { CompiledLayer } from "./session/styles/Layer";
import type { HistoryCause, ProjectConfig, ProjectConfigPatch, SavedView, TransactionScope } from "./session/types";
import type { WorkingGraph } from "./session/working/view";
import {
    attachTransitions,
    LayoutTransitionRunner,
    RowSubject,
    transitionsOf,
} from "./transitions/LayoutTransitionRunner";

/** The namespace every algorithm this package ships is registered under. */
const BUILT_IN_ALGORITHM_NAMESPACE = "graphty";
import { createLazyShaderHost, disposedError } from "./shaders/chunk";
import { Styles } from "./Styles";
import { XRUIManager } from "./ui/XRUIManager";
import { asError } from "./utils/asError";
import { downloadBlob } from "./utils/download";
import type { QueueableOptions, RunAlgorithmOptions, SetLayoutOptions } from "./utils/queue-migration";
import { inXR } from "./xr/inXR";
import { XrAvailability } from "./xr/XrAvailability";
import { type XRSessionEndCause, XRSessionManager } from "./xr/XRSessionManager";

/**
 * A catalog key the element can start as a run, and the parameters that go with it.
 *
 * Deliberately narrower than a catalog entry: the key and the parameters are all the run path
 * reads, and a registered plugin has no entry in the built-in table to offer.
 */
interface RunnableAlgorithm {
    /** The catalog entry, of which only the key is read. */
    readonly descriptor: { readonly key: AlgorithmKey };
    /** The parameters that reproduce what the address being translated used to do. */
    readonly params: Readonly<Record<string, unknown>>;
}

/**
 * Whether a graph whose `rendering.onDemand` was never set draws on demand. Off, as documented,
 * unless the test-only global `globalThis.__GRAPHTY_TEST_RENDER_ON_DEMAND__ = true` is set: the
 * test setups set it so a still graph in a headless (software-rendered) browser stops drawing every
 * frame. A test that needs continuous frames sets `renderOnDemand = false` explicitly.
 * @returns True when an unset `onDemand` means on.
 */
function onDemandWhenUnset(): boolean {
    return (globalThis as { __GRAPHTY_TEST_RENDER_ON_DEMAND__?: unknown }).__GRAPHTY_TEST_RENDER_ON_DEMAND__ === true;
}

/** The configuration document at its defaults: what the frozen view is merged over. */
const BASE_DOCUMENT: StyleSchemaV1 = deepFreeze(StyleTemplate.parse({ graphtyTemplate: true, majorVersion: "1" }));

/** The project settings of a graph whose session is still being built: every one at its default. */
const DEFAULT_PROJECT: ProjectConfig = readProjectConfig(new Map(), DataConfig.parse({}));

/**
 * The immersive mode a WebXR session mode names.
 * @param mode - The WebXR session mode, or null.
 * @returns `"vr"`, `"ar"` or null.
 */
function immersiveOf(mode: "immersive-vr" | "immersive-ar" | null): "vr" | "ar" | null {
    if (mode === null) {
        return null;
    }

    return mode === "immersive-vr" ? "vr" : "ar";
}

/**
 * Whether a rejection is a cancellation: work withdrawn or replaced, which is not a failure.
 * @param error - The rejection.
 * @returns True for an `AbortError`.
 */
function isAbort(error: unknown): boolean {
    return (error as { name?: unknown } | null)?.name === "AbortError";
}

/** A 2D camera's frustum edges, as a camera state names them. */
const ORTHO_EDGES = ["orthoLeft", "orthoRight", "orthoTop", "orthoBottom"] as const;

/** The camera state fields that set where the camera stands or how much of the graph it shows. */
const FRAMING_FIELDS = ["position", "target", "cameraDistance", "radius", "zoom", "pan", ...ORTHO_EDGES] as const;

/**
 * Whether a camera placement sets anything a framing sets, rather than only turning the camera.
 * @param state - The placement, presets and orbit angles resolved.
 * @returns True when it gives a position, a target, a distance, a zoom, a pan or a frustum.
 */
function placesFraming(state: import("./screenshot/types.js").CameraState): boolean {
    return FRAMING_FIELDS.some((field) => state[field] !== undefined);
}

/**
 * Dispose an edge's line and arrowheads for a 2D/3D switch, after the mesh cache was cleared.
 *
 * A batched line is not disposed here: clearing the cache disposed the batch it belongs to, and
 * `edge.mesh` then points at that disposed mesh, which is what tells `updateStyle()` to build the
 * line again. A line the cache does not track (Simple2DLineRenderer, a patterned line) is.
 *
 * An edge not painted yet has built nothing, and is left so: reading its line or its head builds its placeholder,
 * which here, after the cache was cleared and before the scene's dimension is written, built a line of the old
 * dimension into a live batch that its repaint below then kept. 3D lines drawn under the 2D camera filled the
 * whole graph (issue #10725). Its first paint builds it in the new dimension.
 * @param edge - The edge.
 */
function disposeEdgeMeshes(edge: Edge): void {
    if (edge.builtMesh === undefined) {
        return;
    }

    if (!edge.drawnInBatch && (edge.mesh instanceof PatternedLineMesh || !edge.mesh.isDisposed())) {
        edge.mesh.dispose();
    }

    if (edge.arrowCap && !edge.arrowCap.isDisposed()) {
        edge.arrowCap.dispose();
    }

    if (edge.arrowTailCap && !edge.arrowTailCap.isDisposed()) {
        edge.arrowTailCap.dispose();
    }
}

/**
 * The project-state keys a pass can write without changing the picture by itself, by slice; null
 * for every key of the slice.
 *
 * - `visibility`: the filter, its steps, the time window, the context and the playback settings
 *   reach the canvas only as the view masks (ghosts included), which the update loop watches by
 *   version (`UpdateManager.viewMasksPending`), so the frame a moved mask needs is drawn unasked.
 * - The time field and its unit: they say which column holds time, and nothing is drawn from
 *   them; what a window then hides is a mask.
 * - The graph values no layer reads and nothing draws (#3973): the issue state, which issues are
 *   ignored or settled; where the graph was loaded from, its loads and their provenance; and the
 *   column settings, whose hiding, types and rename bookkeeping repaint nothing (the rows' own
 *   edits do, and a rename's declarations are keys of their own). The graph hook repaints for a
 *   pass of graph values alone only when an earlier write left the paint owed, and that pass asks
 *   for its frame itself (`#passRepainted`). The annotations and the file styles are graph values
 *   that draw, so they are not here.
 */
const KEYS_THAT_DRAW_NOTHING: Readonly<Partial<Record<string, ReadonlySet<string> | null>>> = {
    visibility: null,
    config: new Set([
        "data.knownFields.nodeTimePath",
        "data.knownFields.nodeTimeUnit",
        "data.knownFields.nodeTimeParseZone",
        "data.knownFields.nodeTimeEndPath",
        "data.knownFields.nodeTimeSpellsPath",
        "data.knownFields.edgeTimePath",
        "data.knownFields.edgeTimeUnit",
        "data.knownFields.edgeTimeParseZone",
        "data.knownFields.edgeTimeEndPath",
        "data.knownFields.edgeTimeSpellsPath",
        "data.knownFields.nodeKindPath",
        "data.knownFields.edgeKindPath",
    ]),
    graph: new Set(
        [ISSUES_VALUE, SOURCE_VALUE, SOURCES_VALUE, PROVENANCE_VALUE, COLUMNS_VALUE].map((name) => `v:${name}`),
    ),
};

/**
 * Whether a derivation pass wrote only keys that draw nothing (see {@link KEYS_THAT_DRAW_NOTHING}).
 * @param dirty - The keys the pass derived, by slice.
 * @returns True when the pass needs no frame of its own.
 */
function drawsNothing(dirty: ReadonlyMap<string, ReadonlySet<string>>): boolean {
    if (dirty.size === 0) {
        return false;
    }

    for (const [slice, keys] of dirty) {
        const quiet = KEYS_THAT_DRAW_NOTHING[slice];
        if (quiet === undefined || (quiet !== null && [...keys].some((key) => !quiet.has(key)))) {
            return false;
        }
    }

    return true;
}

/** The three layout-behavior settings a project file saves. The others are the view's. */
const PROJECT_LAYOUT_KEYS: ReadonlySet<string> = new Set(["preSteps", "stepMultiplier", "minDelta"]);

/**
 * Check what `setRenderSettings` was handed, before anything is queued or changed.
 * @param settings - The caller's settings.
 * @returns The settings, checked.
 * @throws A `GraphtyError`: `E_UNKNOWN_OPTION` for a field that is no render setting,
 *     `E_OPTION_RANGE` for a value the setting does not take.
 */
function parseRenderSettings(settings: Record<string, unknown>): GraphBehaviorConfig["rendering"] {
    const available = Object.keys(RenderSettingsOpts.shape);
    const unknown = Object.keys(settings).filter((key) => !available.includes(key));
    if (unknown.length > 0) {
        throw new GraphtyError({
            code: "E_UNKNOWN_OPTION",
            message: `not a render setting: ${unknown.join(", ")}. The render settings are: ${available.join(", ")}`,
            source: "view",
            details: { unknown, available },
        });
    }

    const parsed = RenderSettingsOpts.partial().safeParse(settings);
    if (!parsed.success) {
        const [issue] = parsed.error.issues;
        const option = String(issue?.path[0]);
        throw new GraphtyError({
            code: "E_OPTION_RANGE",
            message: `the render setting "${option}" was refused: ${issue?.message}`,
            source: "view",
            details: { option, value: settings[option] },
            cause: parsed.error,
        });
    }

    // The caller's own fields, not the parse's: a field left out is filled with its default there,
    // which would reset a setting the caller did not name.
    return settings;
}

/**
 * The settings of this view that a project file does not save (design/undo/undo-design.md section
 * 3.2), as they were set: the camera distance, the immersive session the view is in, and the
 * layout-behavior preferences of this machine and this reader. The frozen `Styles.config` merges
 * these with the project settings and the `layout` slice, which is the one home of the dimension.
 */
interface ViewSettings {
    graph: { startingCameraDistance?: number; immersive?: "vr" | "ar" };
    behavior: GraphBehaviorConfig;
}

/**
 * The doors of a graph that change it, each with the `tx` verb that makes the same change part of
 * a `batchOperations` callback's step. Called on the graph during the callback, one warns.
 */
const BATCH_VERBS: Readonly<Record<string, string>> = {
    addNode: "tx.data.addNodes",
    addNodes: "tx.data.addNodes",
    addEdge: "tx.data.addEdges",
    addEdges: "tx.data.addEdges",
    updateNodes: "tx.data.updateNodes",
    updateEdges: "tx.data.updateEdges",
    removeNodes: "tx.data.removeNodes",
    removeEdges: "tx.data.removeEdges",
    setEdges: "tx.data.removeEdges and tx.data.addEdges",
    clearData: "tx.data.clear",
    addDataFromSource: "tx.data.import",
    loadFromFile: "tx.data.import",
    loadFromUrl: "tx.data.import",
    setLayout: "tx.layout.set",
    setViewMode: "tx.layout.setDimension",
    run: "tx.run",
    runAlgorithm: "tx.run",
    applySuggestedStyles: "tx.run with applySuggestedStyles: true",
};

/** A load's id and its places: in the data manager's generations and in the session's load line. */
interface Reservation {
    readonly loadId: number;
    readonly generation: number;
    readonly replace: boolean;
    readonly turn: LoadTurn;
    readonly signal?: AbortSignal;
}

/** Each graph's operation queue; see {@link operationQueueOf}. */
const QUEUES = new WeakMap<Graph, OperationQueueManager>();

/** How the element's data-source pair loads; see {@link loadSourcePair}. */
interface PairImport {
    readonly coalesce: string;
    readonly setup: boolean;
    /**
     * Whether a `"url"` pair finds its format. Otherwise the type is looked up like any other: a
     * registered source of that name reads it, and with none the load fails as an unknown format.
     */
    readonly findsUrlFormat: boolean;
    /** Told when a `"url"` pair's format could not be found, before any load ran to report it. */
    readonly readFailed: (error: unknown) => void;
}

/** What the element's data-source pair adds to the import its load dispatches; see {@link loadSourcePair}. */
const pairImports = new WeakMap<Graph, PairImport>();

/**
 * Load the element's data-source pair through `addDataFromSource`, as every load goes, with what
 * only the pair has: a coalesce key, so the two halves assigned in one tick are one load, and
 * whether the page declared it at construction, which makes it the baseline. A `"url"` type names
 * no format, so when `how.findsUrlFormat` says so it goes through `loadFromUrl`, which finds it. No
 * entry point exports it.
 * @param graph - The graph.
 * @param type - The data source type.
 * @param config - Its configuration.
 * @param how - The coalesce key, whether it is setup, and how a `"url"` pair finds its format.
 * @param how.coalesce - The key two pair loads coalesce under while the first waits.
 * @param how.setup - Declared at construction.
 * @param how.findsUrlFormat - Whether a `"url"` pair finds its format.
 * @param how.readFailed - Told when a `"url"` pair's format could not be found.
 * @returns The load, as `addDataFromSource` returns it.
 */
export function loadSourcePair(
    graph: Graph,
    type: string,
    config: object,
    how: PairImport,
): Promise<{ loadId: number }> {
    pairImports.set(graph, how);
    try {
        const { url, ...options } = config as { url?: unknown } & Parameters<Graph["loadFromUrl"]>[1];
        return how.findsUrlFormat && typeof url === "string"
            ? graph.loadFromUrl(url, { ...options, replace: true })
            : graph.addDataFromSource(type, config, { replace: true });
    } finally {
        pairImports.delete(graph);
    }
}

/**
 * A graph's operation queue: what the element's own parts (the element's data doors, the
 * screenshot capture) and its tests queue work on and wait for. Not published: code queued there
 * could run between the steps of a command, so a consumer waits with `graph.waitForSettled()`.
 * @param graph - The graph.
 * @returns Its queue.
 */
export function operationQueueOf(graph: Graph): OperationQueueManager {
    const queue = QUEUES.get(graph);
    if (queue === undefined) {
        throw new Error("That graph has no operation queue yet.");
    }

    return queue;
}

/** Reads a graph's private render manager; the class sets it, since only its own code may read the field. */
let readRenderManager: (graph: Graph) => RenderManager;

/**
 * A graph's render manager: what its tests hold frames, count ticks and read shader passes on, typed so a rename in
 * `Graph` fails to compile rather than at run time (issue #6988). Not published, like {@link operationQueueOf}.
 * @param graph - The graph.
 * @returns Its render manager, the one in use now.
 */
export function renderManagerOf(graph: Graph): RenderManager {
    return readRenderManager(graph);
}

/** Reads a graph's private graph context; the class sets it, like {@link readRenderManager}. */
let readGraphContext: (graph: Graph) => DefaultGraphContext;

/**
 * A graph's context: what its managers read the graph's settings through, which its tests check
 * agrees with the session, typed so a rename in `Graph` fails to compile (issue #6988). Not
 * published, like {@link operationQueueOf}.
 * @param graph - The graph.
 * @returns Its graph context, the one in use now.
 */
export function graphContextOf(graph: Graph): DefaultGraphContext {
    return readGraphContext(graph);
}

/** Each graph's record of pending picture work (its update manager's); see {@link waitFirstFor}. */
const PENDING = new WeakMap<Graph, PendingWork>();

/**
 * Enter loads that have not reached the queue yet -- the element's page loads, held while
 * autosave decides its restore -- in the graph's record of pending work, so its settle waits
 * (`waitForSettled`, `waitForStableFrame`) wait for them (issue #4219). No entry point exports it.
 * @param graph - The graph.
 * @param held - Whether such loads are held now; asked live.
 * @param queued - Settles once the loads held when it is called are queued.
 */
export function waitFirstFor(graph: Graph, held: () => boolean, queued: () => Promise<void>): void {
    PENDING.get(graph)?.watch("load", "a page load is held while autosave decides its restore", held, "wait", queued);
}

/** Where each graph's session reads the experiments its element asked for; see {@link featuresFrom}. */
const requestedFeatures = new WeakMap<Graph, () => readonly string[] | undefined>();

/**
 * Make the graph's session read its experiments from the element's `features`, when the session
 * first settles them. No entry point exports it.
 * @param graph - The graph.
 * @param read - The ids the element asked for; `undefined` takes the page default.
 */
export function featuresFrom(graph: Graph, read: () => readonly string[] | undefined): void {
    requestedFeatures.set(graph, read);
}

/** How {@link Graph.waitForStableFrame} and `element.waitForStableFrame()` wait. */
export interface StableFrameOptions {
    /**
     * How long to wait before the wait rejects; 30 seconds by default.
     * @deprecated Since 3.33. Leave it out: a per-call deadline makes a wait fail on a busy
     * machine while the picture is still on its way. To ask whether the picture is final
     * now, without waiting, read {@link Graph.isFrameStable}. Still honored.
     */
    timeoutMs?: number;
}

/** How `loadFromFile` and `loadFromUrl` load, on {@link Graph} and on the element. */
export interface FileLoadOptions {
    /** The format (e.g. "json", "csv", "graphml"); detected from the name and the content when unset. */
    format?: string;
    /** JMESPath for the node id field. */
    nodeIdPath?: string;
    /**
     * Where the node an edge starts at is named in the record. Left unset, the element reads
     * `source`, then `src`, then `from`.
     */
    edgeSource?: string;
    /** Where the node an edge ends at is named in the record. */
    edgeTarget?: string;
    /**
     * Replace the graph with this data, but only once it has all parsed: a malformed or empty
     * file rejects and leaves the current graph untouched.
     */
    replace?: boolean;
    /**
     * Which graph to read, by position, from a file that holds several (`listGraphs` from
     * `@graphty/graphty-element/catalog` lists them); the first when neither this nor `graphName` is given.
     */
    graphIndex?: number;
    /** Which graph to read, by name, from a file that holds several. */
    graphName?: string;
    /**
     * `"file"` also draws the file's own styles (colors, sizes, shapes, labels) as style layers, so
     * the graph looks as it does in the program that wrote it; `"none"` (the default) loads the data alone.
     */
    styles?: "file" | "none";
    /** How the file's styles are turned into layers. */
    styleOptions?: FileStyleOptions;
    /**
     * `"recommended"` chooses a layout for what was loaded once it is loaded: `fixed`, which draws
     * each node where the file put it, when every node arrived with a position, and a computed one
     * otherwise. `"placed"` chooses `fixed` in the same case, else the layout the file asks for (a
     * DOT file's Graphviz program; with file styles, the force layout keeping the gap the file's
     * program keeps between nodes, as an OGDF file's), and otherwise leaves the layout as it is.
     * `"keep"` (the default) leaves the layout as it is.
     */
    layout?: "recommended" | "placed" | "keep";
    /**
     * `"data"` also pins every node the file marks fixed (a Graphviz `pos="x,y!"` or `pin=true`, a
     * Cytoscape.js `"locked": true`), so a layout keeps them where the file put them and lays out
     * the rest. `"keep"` (the default) pins nothing.
     */
    pins?: "data" | "keep";
    /**
     * Cancels the load, its read or fetch included: it rejects with the signal's reason (an
     * `AbortError` by default) and adds nothing, leaving the graph as it was.
     */
    signal?: AbortSignal;
}

/**
 * Where one node is drawn on screen. Pixels count from the element's top-left corner, the same
 * pixels `worldToScreen` returns and a pointer event's `offsetX` / `offsetY` on the canvas use.
 */
export interface NodeScreenPosition {
    /** The node's center, pixels from the element's left edge. */
    x: number;
    /** The node's center, pixels from the element's top edge. */
    y: number;
    /**
     * True when the node is drawn and its center is on screen: inside the element, in front of
     * the camera and not hidden by a filter. Another node drawn in front of it does not count.
     */
    visible: boolean;
    /** The node's radius on screen in pixels: its largest half-extent, projected. 0 behind the camera. */
    radius: number;
    /**
     * The rectangle the node covers on screen, in the same pixels: its bounding box's eight
     * corners, projected. Unlike {@link NodeScreenPosition.radius} it follows the node's shape --
     * a box seen corner-on reaches past the radius, and a tall cylinder is narrower than it. The
     * corners behind the camera are left out; with none in front it is the center, zero in size.
     * @since 3.27.0
     */
    bounds: { left: number; top: number; right: number; bottom: number };
}

/**
 * The eight corners of an unturned box, in the world.
 * @param centre - Its center, in the transform it is drawn in.
 * @param half - Its half extents.
 * @param half.x - Along x.
 * @param half.y - Along y.
 * @param half.z - Along z.
 * @param world - That transform's world matrix, or undefined for the world itself.
 * @returns The corners.
 */
function boxCorners(
    centre: Vector3,
    half: Readonly<{ x: number; y: number; z: number }>,
    world: Matrix | undefined,
): Vector3[] {
    const corners: Vector3[] = [];
    for (let i = 0; i < 8; i++) {
        const corner = new Vector3(
            centre.x + ((i & 1) === 0 ? -half.x : half.x),
            centre.y + ((i & 2) === 0 ? -half.y : half.y),
            centre.z + ((i & 4) === 0 ? -half.z : half.z),
        );
        corners.push(world === undefined ? corner : Vector3.TransformCoordinates(corner, world));
    }

    return corners;
}

/**
 * Where one node is drawn, read from its `Node` or, on the `"batched"` path, from the row a batch
 * draws with no `Node` ({@link Graph.drawnNodeSpots}).
 * @internal
 */
export interface DrawnNodeSpot {
    readonly id: string | number;
    /** Its row: `Node.index`, or the row drawn with no `Node`. */
    readonly row: number;
    /** Where it is on screen. */
    readonly at: NodeScreenPosition;
    /** Its center in the world. */
    readonly centre: Vector3;
    /** The eight corners of its drawn box in the world. */
    readonly corners: readonly Vector3[];
    /** Its `Node`, or null for a row drawn with none. */
    readonly node: Node | null;
    /** The row drawn with no `Node`, or null for a node. */
    readonly column: ColumnRow | null;
}

/**
 * The entries of an options object that hold a value: a key set to null or undefined is left out,
 * so it never reaches a load as a declared-and-empty override.
 * @param options - the options
 * @returns the options without their empty entries
 */
function presentOnly<T extends Record<string, unknown>>(options: T): Partial<{ [K in keyof T]: NonNullable<T[K]> }> {
    return Object.fromEntries(
        Object.entries(options).filter(([, value]) => value !== null && value !== undefined),
    ) as Partial<{
        [K in keyof T]: NonNullable<T[K]>;
    }>;
}

/** An edge under the pointer, and its tooltip with what it was drawn from (`Graph.#hoveredEdge`). */
interface EdgeHover {
    id: EdgeId;
    /** How far along the edge the pointer met it: 0 at the first end, 1 at the second. */
    along: number;
    /** From that point on the straight run between the ends to where the pointer met the line (a curve's bulge). */
    offset: Vector3;
    camera: Camera | null;
    block: RichTextStyleType | undefined;
    words: string | undefined;
    /** The point the tooltip hangs from, moved in place as the edge moves. */
    anchor: Vector3;
    tooltip: RichTextLabel | undefined;
}

/**
 * Main orchestrator class for graph visualization and interaction.
 * Integrates Babylon.js scene management, coordinates nodes, edges, layouts, and styling.
 */
export class Graph implements GraphContext {
    /**
     * The element's configuration document, read-only: its `config` is the frozen merged view.
     * Change a setting through `getSession().config.set`, which is an undoable step.
     * @returns The configuration document.
     */
    get styles(): Styles {
        return this.#styles;
    }

    /** {@link Graph.styles}; a getter so that assigning it throws rather than replacing it. */
    readonly #styles: Styles;
    // babylon
    element: Element;
    canvas: HTMLCanvasElement;
    engine: WebGPUEngine | Engine;
    scene: Scene;
    camera: CameraManager;
    private initialCameraState?: import("./screenshot/types.js").CameraState;
    private initialCameraStateCaptured = false;
    /**
     * True from the first settlement until the framing it asked for lands: `resetCamera()` returns
     * to the camera that framing produced, which is recorded on its `zoom-to-fit-complete`. A
     * framing waits for a style pass on its way, so it can land any number of frames later.
     */
    #initialCameraStateOwed = false;

    /** The shaders {@link Graph.keepCompiledEffects} holds compiled. */
    readonly #keptEffects = new Set<Effect>();

    /**
     * Whether the camera was placed -- by the reader's own zoom, turn or pan, or explicitly
     * (`setCameraState` and every route through it) -- since the element last asked to frame the
     * graph for a load or a new layout. The element's own framing is skipped while it is set, so
     * it never moves a camera somebody has just placed.
     */
    #cameraPlaced = false;

    /** The tour playing now, if any; `#finishTour` ends it. */
    #tour: TourHandle | undefined;

    /**
     * True while the element applies a camera state itself: the 2D camera reports that move as a
     * reader's, which must not end a tour.
     */
    #applyingCameraState = false;

    /**
     * The reader moved the camera: the element's own framing stops until the next load or layout,
     * as it does for `setCameraState`. Left running, a re-frame still owed -- a layout that had not
     * settled, the first settlement -- snapped the camera back from where the reader had zoomed.
     * A consumer's own `zoomToFit()` still lands.
     */
    readonly #readerMovedCamera = (): void => {
        // The reader's own move ends a tour; the element placing a state is not the reader's.
        if (!this.#applyingCameraState) {
            this.#endTour("interrupted");
        }

        // A pan or a zoom of the reader's own is kept: the camera stops gliding back to the selection.
        this.updateManager.holdSelectionFollow();
        if (this.#cameraPlaced) {
            return;
        }

        this.#cameraPlaced = true;
        this.#initialCameraStateOwed = false;
        this.updateManager.stopAutoZoomToFit();
    };
    /**
     * A reader's camera gesture ended: published as `camera:gesture-end`.
     * @param kind - What the gesture did.
     */
    readonly #cameraGestureEnded = (kind: CameraGestureKind): void => {
        this.session.cameraGestureEnd(kind);
    };

    /** Hooks the render manager's camera's reader input to the session. */
    #hookCamera(): void {
        this.camera.onReaderMove = this.#readerMovedCamera;
        this.camera.onGestureEnd = this.#cameraGestureEnded;
    }
    /** Whether the camera frames the graph on its own; see {@link setAutoFrame}. */
    /**
     * Announces a new skybox's image: `skybox-loaded` once its texture arrived, `skybox-failed`
     * when it could not be loaded. The element turns each into its `graphty-skybox-*` DOM event.
     * @param url - The skybox image.
     * @param loaded - Whether its texture loaded.
     */
    readonly #announceSkybox = (url: string, loaded: boolean): void => {
        this.eventManager.emit(loaded ? "skybox-loaded" : "skybox-failed", { graph: this, url });
    };
    #autoFrame = true;
    /** Whether the wheel zooms toward the pointer; see {@link setZoomToPointer}. */
    #zoomToPointer = false;
    /** How the 3D nodes are lit; see {@link setLighting}. */
    #lighting: Lighting = DEFAULT_LIGHTING;
    /** The node thumbnails drawn so far, by what they draw. */
    readonly #thumbnails = new Map<string, Promise<string>>();
    /** Engines closed model previews left, for the next ones. */
    #previewEngines: PreviewEngines | undefined;
    /** The last thumbnail drawing in line. */
    #thumbnailQueue: Promise<unknown> = Promise.resolve();
    /** Whether each model's template could be built, by digest and stand-ins (`checkModel`). */
    readonly #modelChecks = new Map<string, Promise<ModelCheck>>();
    /** Where `checkModel` builds its templates; see {@link Graph.#checkScene}. */
    #checkSceneHeld: Scene | null = null;
    /** Margins of the canvas something else covers, in CSS pixels; see {@link setViewInsets}. */
    #viewInsets: Required<ViewInsets> = fullInsets(undefined);
    skybox?: string;
    xrHelper: WebXRDefaultExperience | null = null;
    /**
     * Has no effect: the element never reads it.
     * @deprecated Each edge aims its own ray when it needs one. Will be removed in
     * graphty-element 4.0.
     */
    needRays = false;
    // graph engine - delegate to LayoutManager
    pinOnDrag?: boolean;
    // graph
    fetchNodes?: FetchNodesFn;
    fetchEdges?: FetchEdgesFn;
    /**
     * The parsed `layoutBehavior.fetchNeighborEdges`, read by expansion; set it through that option.
     * @internal
     */
    fetchNeighborEdges?: FetchNeighborEdgesFn;
    initialized = false;

    /**
     * The signal of the queued build of the opening layout: it fires when a layout the consumer
     * asked for replaces the default before it is built. See {@link Graph.openingSignalFor}.
     */
    #openingSignal: AbortSignal | undefined;
    /** The build of a value of the `layout` slice under way, which a second call for it joins. */
    #applying: { readonly choice: LayoutChoice; readonly begun: Promise<void>; readonly done: Promise<void> } | null =
        null;
    #enableDetailedProfiling?: boolean;

    /**
     * Whether detailed profiling (hierarchical CPU timing in the stats manager) is on. Takes
     * effect whenever it is set, before or after `init()`; setting it to `false` turns profiling
     * off and clears what was measured.
     * @returns Whether detailed profiling is on, or `undefined` when it was never set.
     */
    get enableDetailedProfiling(): boolean | undefined {
        return this.#enableDetailedProfiling;
    }

    /**
     * Turns detailed profiling on or off at once; `false` also clears what was measured.
     * @param value - Whether detailed profiling is on.
     */
    set enableDetailedProfiling(value: boolean | undefined) {
        if (value === this.#enableDetailedProfiling) {
            return;
        }

        this.#enableDetailedProfiling = value;
        if (value) {
            this.statsManager.enableProfiling();
        } else {
            this.statsManager.disableProfiling();
        }
    }
    /** The view settings, as set; see {@link ViewSettings}. Written only through `writeViewSettings`. */
    private readonly viewSettings: ViewSettings = { graph: {}, behavior: {} };
    /** Moves on every write of the view settings, so the frozen configuration knows to rebuild. */
    private viewVersion = 0;
    /** The frozen configuration, and the three write counts it was built at. */
    private configCache:
        | { readonly writes: number; readonly layout: number; readonly view: number; readonly value: StyleSchemaV1 }
        | undefined;
    private wasSettled = false; // Track previous settlement state
    /** How many loads `addDataFromSource` has started; the last one's id. */
    private loadCount = 0;
    /** This graph's loads still holding a place in the session's load line. */
    private readonly turns = new Set<LoadTurn>();
    private readonly resizeHandler = (): void => {
        this.renderManager.resize();
    };

    /**
     * A canvas of a new size frames the graph again when `camera.refitOnResize` is on and the camera
     * is still where a fit left it. Without it, a resize after the picture was final kept a framing
     * for the old size, so a page whose panel opened before or after that point drew two pictures
     * (issue #5097). A camera somebody placed is left alone.
     */
    #refitOnResize: Nullable<Observer<AbstractEngine>> = null;

    /**
     * Fits the drawing to the canvas's current size and draws it at once, so the frame the page
     * paints after a resize holds the graph rather than the canvas the resize cleared. Called by
     * the element's ResizeObserver.
     * @internal
     */
    resize(): void {
        this.renderManager.resize();
    }

    /**
     * The one acceleration controller this graph, its session and its element share.
     *
     * Built here because it is the earliest owner both the element's `acceleration` attribute and
     * the session can reach: the element builds its Graph in its own constructor, before Lit has
     * parsed an attribute, and the Graph builds the session in its. It is disposed by
     * {@link shutdown}, so it lives and dies with the graph.
     * @since 2.0.0
     */
    readonly acceleration: AccelerationController;

    /**
     * The snapshot the graph is showing, which an accelerator may hold device buffers for.
     *
     * Null until the first freeze and again once the dataset is cleared, so a graph that never
     * loaded anything releases nothing when it shuts down and a cleared one never hands an
     * accelerator a snapshot it was already told about. There is no "has frozen" flag to ask
     * instead: the store's `stale` is true both before the first freeze and after a later edit.
     */
    #resident: GraphSnapshot | null = null;
    /** The row tables, once something has opened them; see {@link Graph.openRowTable}. */
    #rowTable: RowTable | null = null;
    /** How nodes are drawn; see {@link Graph.setRenderPath}. */
    #renderPath: RenderPath = renderPathDefault.value;
    /** The ceilings asked for through `limits`, and those in force on this render path. */
    readonly #limits = new RenderLimits(this.#renderPath === "batched");
    /** Whether the log was told that WebGL1 draws `"batched"` as objects; see `#batchesDraw`. */
    #warnedWebGL1 = false;
    /** The node batches, once the renderer is open on the `"batched"` path. */
    #nodeBatches: NodeBatches | null = null;
    /** Edge rows drawn with no `Edge`, on the `"batched"` path (`EdgeRowLines`). */
    #edgeRowLines: EdgeRowLines | null = null;
    /** What hover reads on the `"batched"` path. */
    #nodeIds: NodeIdTarget | null = null;
    #edgeIds: EdgeIdTarget | null = null;
    /** The scene is the one that stays, so batches may be built on it. */
    #renderPathOpen = false;

    /** Whether plain edges were last painted as pulled lines, the `"batched"` path's. */
    #edgesPulled = false;
    /** Imports reading now: the passes between their chunks build what arrived but do not paint. */
    #importsReading = 0;

    /** Rows a forward add brought that the layout has not placed yet: an import still reading. */
    #placementOwed = false;

    /**
     * The picture changed under a held draft preview, so the nodes the draft adds are still to be pushed off the
     * graph's own: done once nothing else moves it. See {@link Graph.spreadWhenStill}.
     */
    #spreadOwed = false;

    /** The running pass repainted the whole graph, so it needs a frame whatever keys it wrote. */
    #passRepainted = false;
    /** Whether the last whole-graph paint drew a graph past `fullDetailTriangleBudget` (low node detail). */
    #paintedLarge = false;

    /**
     * Whether the graph's nodes at full detail would draw past `fullDetailTriangleBudget`.
     * @returns True when a node no layer gives a detail is drawn low.
     */
    #overDetailBudget(): boolean {
        return fullDetailOverBudget(this.dataManager.nodes.size, this.#limits.effective.fullDetailTriangleBudget);
    }

    /** Aborted by `shutdown()`, so no whole-graph repaint runs against a torn-down graph. */
    readonly #teardown = new AbortController();
    /** How many times the project changed or was redrawn: part of what an export kept for `reuse` is checked against. */
    #projectChanges = 0;
    /** The last export made with `reuse: true`, what it asked for and the revision it was made at. */
    #keptExport: { readonly asked: string; readonly at: readonly unknown[]; readonly result: ExportResult } | null =
        null;

    /**
     * Style paint has been applied to the meshes and no frame has drawn it yet: applied outside a frame (a layout
     * reading node sizes, `update()` pumped by hand), or in the update of a frame still to render. Cleared by the
     * next drawn frame, so `waitForPainted` never takes paint the meshes hold for paint the canvas shows (#10322).
     */
    #paintUndrawn = false;

    /** Clear {@link Graph.#paintUndrawn} on every frame the scene draws; called again for a new renderer's scene. */
    #notePaintDrawnOnFrames(): void {
        this.scene.onAfterRenderObservable.add(() => {
            this.#paintUndrawn = false;
        });
    }

    /**
     * Run what may apply arrived style paint to the meshes, and note when it did.
     * @param apply - The update or the paint apply.
     */
    #notingAppliedPaint(apply: () => void): void {
        const painter = this.getStylePainter();
        const had = painter.hasPending;
        apply();
        if (had && !painter.hasPending) {
            this.#paintUndrawn = true;
        }
    }

    /** Aborted and replaced each time the data is cleared, so a repaint in flight stops. */
    #dataGeneration = new AbortController();

    // Managers
    /** Event manager for adding/removing event listeners */
    readonly eventManager: EventManager;
    /** Told the node label counts once the view is still and they changed. */
    readonly onNodeLabelCounts = new Observable<NodeLabelCounts>();
    private renderManager: RenderManager;
    static {
        readRenderManager = (graph) => graph.renderManager;
        readGraphContext = (graph) => graph.graphContext;
    }
    /** Draws the map under a geographic layout. */
    private readonly basemapManager: BasemapManager;
    private readonly lifecycleManager: LifecycleManager;
    /** The managers the lifecycle manager runs, kept so the renderer chosen at init can replace its own. */
    private readonly managers: Map<string, Manager>;
    /** See {@link Graph.setPixelRatio}. */
    #pixelRatio: PixelRatio = 1;
    /** Which renderer {@link Graph.init} opens; see {@link Graph.setRenderer}. */
    #rendererRequest: RendererRequest = "webgl";
    /** Which renderer is drawing, set by {@link Graph.init}; null before it. */
    #rendererStatus: RendererStatus | null = null;
    /** Set when {@link Graph.init} starts opening the renderer; from then on the request is fixed. */
    #rendererChosen = false;
    /** Set once {@link Graph.init} has started or been promised; an accelerator waits only then. */
    #rendererExpected = false;
    /** Called when {@link Graph.init} has opened the renderer, or the graph is gone without one. */
    #rendererOpened: (() => void) | null = null;
    /** Settles with {@link Graph.#rendererOpened}. */
    readonly #whenRendererOpened = new Promise<void>((resolve) => {
        this.#rendererOpened = resolve;
    });
    /** What shutdown has to free, set just before it disposes the managers. */
    #releaseAcceleration: (() => void) | null = null;
    /** Set from a `render-lost` until the device is back; see {@link Graph.restartRenderer}. */
    #renderLost = false;
    /** The restart waited on, settled when the device is back or the browser refuses it. */
    #restart: { promise: Promise<void>; resolve: () => void; reject: (error: unknown) => void } | null = null;
    /** WebGL's `WEBGL_lose_context`, taken while the context lives: a lost context hands out none. */
    #loseContext: { restoreContext(): void } | null = null;
    private readonly dataManager: DataManager;
    private readonly layoutManager: LayoutManager;
    private readonly statsManager: StatsManager;
    private readonly updateManager: UpdateManager;
    private readonly algorithmManager: AlgorithmManager;
    private readonly inputManager: InputManager;
    /** While an immersive session is active: its mode and when it started, stamped on steps. */
    private immersiveSince: string | null = null;

    /**
     * Whether drawing on demand is switched on (`layoutBehavior.rendering.onDemand`).
     * @returns True when the render loop may skip frames.
     */
    private readonly drawsOnDemand = (): boolean =>
        this.viewSettings.behavior.rendering?.onDemand ?? onDemandWhenUnset();
    /**
     * Whether the render loop flushes after each frame's WebGL fence and rests between layout
     * landings: only under renderPath "batched", whose frames are short enough that waiting for the
     * browser's own flush set their floor. (WebGPU frames in flight are bounded on every path.)
     * Asked each frame, so a live path change takes effect on the next one.
     * @returns True under renderPath "batched".
     */
    readonly #batchedFrames = (): boolean => this.#batchesDraw();
    /**
     * Whether rows are drawn in batches: under renderPath "batched", on an engine that compiles
     * their GLSL ES 3.00 shaders. A WebGL1 context does not, so there every row is drawn as an
     * object, as `rowCounts` says (#10022). Asked each time, so it follows the engine WebGPU replaces.
     * @returns True while batches draw.
     */
    readonly #batchesDraw = (): boolean => this.#renderPath === "batched" && !isWebGL1(this.engine);
    /**
     * Whether the render loop multisamples only the frame a still scene rests on: `antialias` is
     * `"at-rest"`. Asked each frame, so a change takes effect on the next one.
     * @returns True under `"at-rest"`.
     */
    readonly #antialiasAtRest = (): boolean => this.antialias === "at-rest";
    /**
     * Whether the picture the model describes is on screen and final, and no headset is showing
     * it -- a VR or AR view moves with the reader's head, which the loop cannot see. Asked only
     * while drawing on demand is on. A turning camera keeps it unfinished only while the canvas is
     * in view: nobody sees a frame drawn out of it (#4426). See `RenderManager.mayRest`.
     * @returns True when a frame that changes nothing may be skipped.
     */
    private readonly pictureIsFinal = (): boolean =>
        this.updateManager.frameIsStable &&
        !(this.updateManager.autoTurning && this.renderManager.canvasInView) &&
        (this.xrSessionManager?.getActiveMode() ?? null) === null;
    /**
     * Whether a tick drawing on demand, or any tick under renderPath "batched", may skip its frame
     * because the running layout landed nothing new since the last one, and no headset is showing
     * the picture. See `RenderManager.mayRest`.
     * @returns True when only a layout landing would change the picture.
     */
    private readonly awaitsLanding = (): boolean =>
        this.updateManager.awaitsLanding && (this.xrSessionManager?.getActiveMode() ?? null) === null;
    /** How many `batchOperations` callbacks are open. */
    private openBatches = 0;
    private readonly selectionManager: SelectionManager;
    /** The file annotations drawn into the current scene; made on first use, again for a new scene. */
    #annotations: AnnotationMeshes | null = null;

    /**
     * What the session's style stack resolved for each element, and which stack owns the paint.
     *
     * The renderer's one door onto the new style engine. Node and Edge read through it; the
     * update loop drives it from the dirty set a pass hands back. See StylePainter for the rule
     * that decides whether it or the legacy `Styles` stack is drawing.
     */
    private readonly stylePainter: StylePainter;

    /**
     * The headless model this renderer draws.
     *
     * The graph data, the coordinates, the statistics, the catalog, what is selected, what is
     * visible and what the machine can do belong to the session; the camera, the canvas and the
     * scene belong here. The split is what makes a graph usable without a renderer at all -- and
     * it is why every data question this class answers is forwarded rather than computed.
     */
    private readonly session: ElementSession;
    /**
     * The session's dispatcher once looked up: {@link Graph.is2D} and the configuration document are read for every
     * edge placed, every frame a layout moves (issue #9420), and a weak map lookup each time showed in the profile.
     */
    #dispatcher: Dispatcher | undefined;
    /** The queue loads, layouts, runs and style passes take their turn in; see {@link operationQueueOf}. */
    private readonly operationQueue: OperationQueueManager;

    // XR managers
    private xrSessionManager: XRSessionManager | null = null;
    private xrUIManager: XRUIManager | null = null;
    /** The in-headset menu (`xr.menu`) while a session draws one. */
    private xrMenu: import("./xr/menu").XrCardStack | null = null;
    /** What VR and AR can do here, and which is presenting: `session.capabilities.xr`. */
    private readonly xrAvailability: XrAvailability;
    /** Stops redrawing the canvas XR buttons on each availability change. */
    #unwatchXrButtons: (() => void) | null = null;
    /** Stops rebuilding labels when a web font they use loads; see {@link refreshFonts}. */
    #unwatchFonts: (() => void) | null = null;

    // GraphContext implementation
    private graphContext: DefaultGraphContext;

    // Active video capture for cancellation support
    private activeCapture: import("./video/MediaRecorderCapture.js").MediaRecorderCapture | null = null;

    /** See {@link Graph.antialias}. */
    #antialias: Antialias;
    /** Whether the engine was built multisampling: `antialias` was neither false nor "shader". */
    readonly #multisampled: boolean;

    /**
     * How the canvas multisamples: the constructor's `antialias`, or what {@link Graph.setAntialias}
     * changed it to. WebGPU, when it opens, is built the same way.
     * @returns The setting.
     */
    get antialias(): Antialias {
        const above = this.#atRestAboveEdges;
        return this.#antialias === true && above !== undefined && this.dataManager.edges.size > above
            ? "at-rest"
            : this.#antialias;
    }

    /**
     * Whether the frame on the canvas now was drawn multisampled. Under `antialias` `"at-rest"`,
     * true only for the frame a still scene rests on (and frames drawn while a screenshot is
     * taken), false for the frames drawn while anything moves; under `true`, every frame; under
     * `false` or `"shader"`, none. A reader that compares two frames' pixels compares two frames
     * drawn the same way.
     * @returns Whether the shown frame is multisampled.
     */
    get frameMultisampled(): boolean {
        return this.#multisampled && !this.renderManager.fastFrameShown;
    }

    /** See {@link Graph.atRestAboveEdges}. */
    #atRestAboveEdges: number | undefined;

    /**
     * The edge count above which an `antialias` of `true` draws as `"at-rest"`, or undefined for never.
     * @returns The threshold.
     */
    get atRestAboveEdges(): number | undefined {
        return this.#atRestAboveEdges;
    }

    /**
     * Set the edge count above which an `antialias` of `true` draws as `"at-rest"`. Read each frame,
     * so it follows the edge count however the edges arrive.
     * @param value - The threshold, or undefined for never.
     * @throws An Error when it is not a number of at least 0.
     */
    setAtRestAboveEdges(value: number | undefined): void {
        this.#atRestAboveEdges = sizeThreshold(value);
        this.renderManager.requestFrame();
    }

    /**
     * Change how the canvas multisamples, once the engine is built: between `true` and `"at-rest"`,
     * on an engine built with either. Anything else needs a new engine. Writing back the value
     * {@link Graph.antialias} reads changes nothing.
     * @param value - The setting.
     * @returns Whether it was changed (or already was the setting).
     */
    setAntialias(value: Antialias): boolean {
        // Writing back what `antialias` reads changes nothing: past `atRestAboveEdges` it reads "at-rest" while the
        // setting stays true, so a settings round-trip keeps following the edge count.
        const reads = this.antialias;
        if (value === this.#antialias || value === reads) {
            return true;
        }

        if (value === false || value === "shader" || !this.#multisampled) {
            return false;
        }

        this.#antialias = value;
        this.renderManager.requestFrame();
        return true;
    }

    /**
     * Whether the WebGL canvas keeps each drawn frame, as the engine was built: the constructor's
     * `preserveDrawingBuffer`. Fixed for the life of the graph.
     */
    readonly preserveDrawingBuffer: boolean;

    /**
     * Creates a new Graph instance and initializes the rendering engine and managers.
     * @param element - DOM element or element ID to attach the graph canvas to
     * @param options - How the engine is built; read once, here.
     * @param options.antialias - Whether the canvas multisamples (4x): always, never, only the
     *     frame a still scene rests on (`"at-rest"`), or never while the line shader smooths the
     *     lines' edges (`"shader"`). Left out, true.
     * @param options.preserveDrawingBuffer - Whether the WebGL canvas keeps each drawn frame, so
     *     the page can read it between frames. Left out, true.
     */
    constructor(
        element: Element | string,
        options: { readonly antialias?: Antialias; readonly preserveDrawingBuffer?: boolean } = {},
    ) {
        this.#antialias = options.antialias ?? true;
        this.#multisampled = this.#antialias !== false && this.#antialias !== "shader";
        this.preserveDrawingBuffer = options.preserveDrawingBuffer ?? true;
        // Initialize EventManager first as other components depend on it
        this.eventManager = new EventManager();

        // Initialize OperationQueueManager
        this.operationQueue = new OperationQueueManager(this.eventManager, {
            concurrency: 1, // Sequential execution
            autoStart: true,
        });
        QUEUES.set(this, this.operationQueue);

        // The element's configuration document: id paths, view mode, background, layout and its
        // options, the run-on-load algorithms and the behavior settings. It carries no style
        // layers -- those are `session.styles`.
        this.#styles = new Styles(() => this.configDocument());

        this.stylePainter = new StylePainter(
            (row) => this.dataManager.edgeDirected(row),
            () => this.session.config.minMarkSize,
            // eslint-disable-next-line unicorn/no-array-callback-reference -- the session's find, not Array.find
            (model) => this.session.assets.find(model)?.defaults,
            () => this.#overDetailBudget(),
            () => this.#darkScheme,
        );

        // get the element that we are going to use for placing our canvas
        if (typeof element === "string") {
            const e: Element | null = document.getElementById(element);
            if (!e) {
                throw new GraphtyError({
                    code: "E_HOST_NOT_FOUND",
                    message: `No element with id "${element}" to draw the graph in.`,
                    source: "config",
                    details: { id: element },
                });
            }

            this.element = e;
        } else if (element instanceof Element) {
            this.element = element;
        } else {
            throw new TypeError(
                "Graph constructor requires 'element' argument that is either a string specifying the ID of the HTML element or an Element",
            );
        }

        this.element.innerHTML = "";

        // get a canvas element for rendering
        this.canvas = this.createCanvas();
        this.element.appendChild(this.canvas);

        // Initialize RenderManager
        this.renderManager = new RenderManager(this.canvas, this.eventManager, {
            pixelRatio: this.#pixelRatio,
            pictureIsFinal: this.pictureIsFinal,
            awaitsLanding: this.awaitsLanding,
            drawsOnDemand: this.drawsOnDemand,
            restsBetweenLandings: this.#batchedFrames,
            flushesFrameFence: this.#batchedFrames,
            antialias: this.#multisampled,
            antialiasAtRest: this.#antialiasAtRest,
            smoothsAfterDrawing: this.#antialias === "shader",
            preserveDrawingBuffer: this.preserveDrawingBuffer,
        });
        // A shader WebGL refuses is reported as WebGPU's are; WebGPU's own engine is watched once it opens.
        if (!(this.renderManager.engine instanceof NullEngine)) {
            this.watchShaderCompiles(this.renderManager.engine);
        }

        this.basemapManager = new BasemapManager(
            () => this.scene,
            () => {
                // The map made or showed meshes, usually just before the scene draws: a frozen list
                // of what is drawn would leave them out of this frame and the frames after it.
                this.updateManager.thawActiveMeshes();
                // The map changed the picture, so the frame drawn before it is not the final one.
                this.updateManager.pending.changed();
                this.renderManager.requestFrame();
            },
            (status) => {
                this.eventManager.emit("basemap-status", status);
            },
        );

        // Get references from RenderManager for backward compatibility
        this.engine = this.renderManager.engine;
        this.scene = this.renderManager.scene;
        this.#smoothLinesUnderShader();
        this.#notePaintDrawnOnFrames();
        this.camera = this.renderManager.camera;
        this.#hookCamera();

        // Initialize StatsManager
        this.statsManager = new StatsManager(this.eventManager);
        this.statsManager.initializeBabylonInstrumentation(this.scene, this.engine);

        // Initialize DataManager
        this.dataManager = new DataManager(this.eventManager, this.styles);
        this.dataManager.renderLimits = {
            nodesComing: (total) => {
                this.#batchIfAbove(total);
            },
            ceilings: () => this.#limits.overrides,
            batched: this.#batchesDraw,
            objectRows: () => this.#limits.effective.objectRows,
            objectEdges: () => this.#limits.effective.objectEdges,
            fullDetailTriangleBudget: () => this.#limits.effective.fullDetailTriangleBudget,
            objectCap: (of, wanted, cap) => {
                this.eventManager.emit("limits-warning", {
                    code: "W_OBJECT_CAP",
                    params: { of, wanted, cap },
                } satisfies Omit<LimitsWarningEvent, "type">);
            },
        };

        // ONE controller for the element, this graph and its session. Nothing is probed until
        // `start()` is called, which the element does from `connectedCallback`. No `minNodes`
        // on purpose: passing the default would count as the consumer's own number and switch
        // off the per-capability floors, which only apply while nobody has set the threshold.
        this.acceleration = new AccelerationController({
            policy: ACCELERATION_POLICY_DEFAULT,
            // No frame is drawn while a call-shaped run is on the device: a draw of this scene
            // is what the run's readback would otherwise wait behind (issue #390).
            whileRunning: () => this.renderManager.holdFrames(),
            sharedDevice: () => this.deviceToShare(),
        });

        // The headless model, over the store the data manager already owns for the life of the
        // graph. It is handed that store rather than building one, because a second store would be
        // a second, disagreeing copy of the same graph -- and because the store's lifetime belongs
        // to whoever built it: disposing this session leaves the renderer's data untouched.
        //
        // The records live in the session's `graph` slice, which every write through the graph
        // primitives fills, so the session reads them there; the data manager is bound to the
        // session below so that its writes are those primitives.
        this.xrAvailability = new XrAvailability({
            enabled: () => {
                const xr = this.xrConfig();
                return { xr: xr.enabled, vr: xr.vr.enabled, ar: xr.ar.enabled };
            },
            // WebXR draws through an XRWebGLLayer and has no WebGPU binding in any shipping browser.
            webgpu: () => this.#rendererStatus?.active === "webgpu",
            active: () => immersiveOf(this.xrSessionManager?.getActiveMode() ?? null),
        });
        this.session = createElementSession(
            {
                acceleration: this.acceleration,
                xr: this.xrAvailability,
                ceilings: this.#limits,
                region: (polygon) => this.nodesInRegion(polygon),
                store: laneStoreOf(this.dataManager),
                features: () => requestedFeatures.get(this)?.(),
                runs: {
                    // The element's own queue, so a run takes its turn among the loads, the layouts
                    // and the style passes rather than interleaving with them.
                    queue: this.operationQueue,
                    // Late-bound on purpose: the algorithm manager is built after the session, and an
                    // algorithm needs this Graph to read the data manager through. The session only
                    // ever calls this once a run reaches the front of the queue.
                    execute: (context) => this.algorithmManager.execute(context, algorithmByKey(context.algorithm)),
                },
            },
            {
                // An import takes its turn on the element's queue, among the loads, layouts and runs.
                scheduler: queueScheduler(this.operationQueue),
                // What the page declares before the graph first holds data is where history starts.
                baselineWindow: true,
                // Late-bound on purpose: a change of renderer replaces the render manager.
                renderedFrame: () => this.renderManager.frameDrawn(),
                paintDrawn: () => this.paintDrawn(),
                // Under "batched" only, the repaint fills a uniform dirty set's mesh keys at once.
                batched: this.#batchesDraw,
                nodeSizeSpace: () => this.styles.config.behavior.node.sizeSpace,
                darkScheme: () => this.#darkScheme,
                layoutHidden: () => this.#layoutHidden,
            },
        );

        // Every data door dispatches through the session from here on, and the session's
        // `data.apply` and `data.import` are carried out by the data manager's ingest. A command
        // that adds rows starts the on-load algorithms once its step is recorded, as deferred
        // members of that step -- once for a batch of an add of nodes and one of edges too -- and
        // undo and redo never start them. While an import reads, the pass after each chunk builds
        // what arrived but does not paint; one more pass, once the last chunk is in, paints the
        // whole graph before the import's promise settles.
        this.dataManager.bindSession(dispatcherOf(this.session), {
            rowsAdded: (after) => {
                after?.("on-load", (dispatch) => {
                    // A run of queued adds starts the list once, from the last of them: each
                    // earlier start would run over a graph still arriving and freeze a snapshot
                    // for nothing.
                    // Only a queued command that adds rows defers it, since only such a command
                    // starts the list again; any other write queued behind does not.
                    if (dispatcherOf(this.session).commandWaiting(addsRows)) {
                        return;
                    }

                    this.startOnLoadRuns(dispatch);
                });
            },
            loading: (active) => {
                this.#importsReading += active ? 1 : -1;
                if (!active) {
                    dispatcherOf(this.session).graph.touch("import:settled");
                }
            },
            removing: (nodeIds, edgeIds) => {
                this.selectRemoval(nodeIds, edgeIds);
            },
        });

        // The `graph` hook: the render objects follow the slice, forward and on undo, redo and
        // rollback. Only a forward add starts the layout and frames the camera; the paint is
        // brought up to date either way, since a layer can select on any value that moved.
        const { lane } = dispatcherOf(this.session);
        handGraphPaintToRenderer(this.session);
        // Shaders compile in this scene's engine; the runtime loads on the first one.
        shadersControllerOf(this.session)?.attach(createLazyShaderHost(this.scene, this.renderManager.shaderGuard));
        this.bindRenderManager();
        lane.register("graph", async (_rendered, target, dirty) => {
            const { cause } = lane;
            this.dataManager.reconcile(target.graph, dirty, cause);
            this.drawAnnotations(target.graph.values.get(ANNOTATIONS_VALUE));
            if (dirty.has(NODES_ADDED)) {
                // A scoped layout built before any node arrived takes its members now.
                layoutManagerInternals.takeOwedMembers(this.layoutManager);
            }

            if (cause === "command" && (dirty.has(NODES_ADDED) || dirty.has(EDGES_ADDED))) {
                this.statsManager.startLayoutSession();
                this.#placementOwed = true;
                this.layoutManager.running = true;
                // A drawn draft that keeps the camera adds its nodes into the view the reader already has.
                if (dirty.has(NODES_ADDED) && !sessionDataOf(this.session).draftKeepsCamera()) {
                    this.autoFrame();
                }
            }

            // The layout places the newcomers HERE, inside the pass, and never on the operation
            // queue: queued work ran after the add's step had sealed, or inside a later undo
            // before its `arrangement` hook, and moved an arrangement being restored. An import
            // places them once, in the pass its end schedules, not after every chunk: placing
            // steps an engine like ngraph over the whole graph each time. Likewise a graph write
            // with another still waiting behind it leaves the placing to the last of them, so a
            // run of queued adds -- `addNode` in a loop -- places once over the whole graph, not
            // once per add (issue #2733); the pass that paints the run places it.
            const dispatcher = dispatcherOf(this.session);
            if (
                this.#placementOwed &&
                cause === "command" &&
                this.#importsReading === 0 &&
                !dispatcher.graphWritesWaiting
            ) {
                this.#placementOwed = false;
                await this.layoutManager.updatePositions([...dataManagerInternals.builtNodes(this.dataManager)]);
            }

            await this.paintGraphPass(target.styles, dirty, cause);
        });

        // The `arrangement` hook's engine is this graph's layout: a history call stops it, a restore
        // hands it the restored coordinates and redraws the nodes where they now are, and a pin
        // reaches it. Where it comes to rest is sealed into history (design/undo section 6.4).
        // A step recorded while VR or AR is active says so, as "<mode>:<session start>", so a
        // history list can group what was done in the headset (design/undo section 5.3).
        dispatcherOf(this.session).ambientProvenance = (): Readonly<Record<string, string>> =>
            this.immersiveSince !== null && (this.xrSessionManager?.getActiveMode() ?? null) !== null
                ? { xr: this.immersiveSince }
                : {};
        const { arrangement } = dispatcherOf(this.session);
        arrangement.engine = {
            suspend: () => {
                this.layoutManager.running = false;
            },
            loadArrangement: (restoring, wrote, byReader) => {
                const loaded = this.layoutManager.loadArrangement(restoring, wrote, byReader);
                if (restoring) {
                    this.layoutManager.running = false;
                }

                // The edges are redrawn only when coordinates were written: a redraw re-fits
                // every edge's arrowheads, and a graph step undone with nothing to place -- a
                // removal, whose rows come back where they were -- would pay for all of them to
                // move none. The nodes are redrawn only when the engine took the lane again: with
                // nothing moved, an undo of one value would walk every node (issue #9164).
                if (loaded || wrote) {
                    this.updateManager.redrawArrangement(wrote);
                }
            },
            hold: (ids, wake) => {
                layoutManagerInternals.holdDraft(this.layoutManager, ids, wake);
            },
            seed: (places) => {
                layoutManagerInternals.seedPlaces(this.layoutManager, places);
            },
            holdDrawn: (ids) => {
                layoutManagerInternals.holdDrawn(this.layoutManager, ids);
            },
            replacedFor: (choice) => this.layoutManager.replacedFor(choice),
            pin: (id, pinned) => {
                const node = this.getNode(id);
                const engine = this.layoutManager.layoutEngine;
                if (node === undefined || engine === undefined) {
                    return;
                }

                try {
                    if (pinned) {
                        layoutEngineInternals.pin(engine, node);
                    } else {
                        layoutEngineInternals.unpin(engine, node);
                    }
                } catch {
                    // An engine may refuse a node it was never told about; the pin is recorded.
                }
            },
        };
        // The renderer reads its paint from the session's stack from here on. Until the first
        // pass has run, an element draws itself from the element's own defaults; see
        // `bootstrapNodePaint` in StylePainter.
        this.stylePainter.bind(this.session.paint);

        // The `config` hook: the background and the selection highlight follow the settings,
        // forward, on undo and on redo alike. Import settings take effect at the next import and
        // the layout-behavior settings at the next layout, as they always have.
        dispatcherOf(this.session).lane.register("config", (rendered, target, dirty) => {
            const changed = (key: string): boolean =>
                dirty.has(key) && rendered.config.get(key) !== target.config.get(key);
            // Read live: a change made since this pass began gets a pass of its own, and both
            // steps below are idempotent.
            const { graph } = this.styles.config;
            if (changed("background")) {
                this.renderManager.applyBackground(graph.background, this.#announceSkybox);
                this.updateManager.meshesAdded();
            }

            if (changed("viewRotation")) {
                this.applyViewRotation(true);
            }

            if (changed("framing")) {
                this.applyFraming();
            }

            if (changed("selectionStyle") || changed("startingRows")) {
                for (const node of dataManagerInternals.builtNodes(this.dataManager)) {
                    node.refreshSelectionOverlay();
                }

                // a row with no `Node` takes its halo's look from the selection style (`NodeBatches.syncHalo`)
                this.#nodeBatches?.refreshHalos();
            }

            // Without the starting rows the selection draws its own halo, which only a `Node` does: the selected rows
            // with none are given one (`UpdateManager.selectionBuildsNodes`).
            if (changed("startingRows")) {
                this.updateManager.invalidateViewMasks();
            }

            // A selected edge's halo is drawn from the selection style: redraw it.
            if (changed("selectionStyle") || changed("startingRows")) {
                for (const edge of this.builtEdges()) {
                    if (edge.isSelected()) {
                        edge.updateStyle();
                    }
                }

                this.updateManager.forceEdgeWalk();
            }

            // Every mark is drawn again at the new minimum; the painter drops its old paints itself.
            return changed("minMarkSize") ? this.repaintFromSession() : undefined;
        });

        // A model's own settings changed (an edit, an undo): its nodes are drawn again with them.
        dispatcherOf(this.session).lane.register("modelDefaults", (rendered, target, dirty) =>
            [...dirty].some((id) => rendered.modelDefaults.get(id) !== target.modelDefaults.get(id))
                ? this.repaintFromSession()
                : undefined,
        );

        // `view.camera` moves this renderer's camera; a session with no renderer refuses it.
        dispatcherOf(this.session).services.camera = {
            poser: () => {
                const context = this.#sharedViewContext();
                return (follows) => {
                    try {
                        return this.#savedPose({ follows }, context);
                    } catch {
                        return undefined;
                    }
                };
            },
            current: () => {
                const immersive = this.#immersiveProblem();
                if (immersive !== null) {
                    throw cameraRefusal(immersive);
                }
                return this.getCameraState();
            },
            move: (command) => {
                const state =
                    command.camera === undefined
                        ? {
                              ...(command.position === undefined ? {} : { position: { ...command.position } }),
                              ...(command.target === undefined ? {} : { target: { ...command.target } }),
                          }
                        : { ...command.camera };
                return this.setCameraState(
                    command.preset === undefined ? state : { preset: command.preset },
                    command.animate === true ? { animate: true } : undefined,
                );
            },
            state: () => this.getCameraState(),
        };

        // What a file whose positions are fitted to the viewer is fitted to (sigma.js labels).
        dispatcherOf(this.session).services.viewport = () => {
            const { clientWidth: width, clientHeight: height } = this.canvas;
            return width > 0 && height > 0 ? { width, height } : null;
        };

        // Live sets re-resolve after a freeze a frame at a time, on the render loop's frames
        // (design/sets 6.2): a held frame holds that work too.
        setsNotifierOfSession(this.session).useFrames((callback) => {
            const observer = this.scene.onBeforeRenderObservable.addOnce(callback);
            return () => {
                this.scene.onBeforeRenderObservable.remove(observer);
            };
        });

        // WHAT USED TO TAKE THE DIRTY SET HERE. A style edit repaints before it commits, so this
        // fired after the pass had worked out what moved -- but "after" is turns of the event
        // loop later, and the dirty set is one scratch array per element kind that the next pass
        // empties. Three passes run within a few milliseconds of each other on an ordinary load,
        // so what arrived here was routinely another pass's set. `StylePainter.bind` subscribes
        // to the pass's own announcement instead, which happens at the end of the pass and before
        // any other can begin, so no pass's elements can go missing on the way to the renderer.
        this.session.on("style:changed", (change) => {
            // TOLD, which is the other half. `style-changed` has been in the exported event
            // union and in `EventManager.addListener` throughout, and its only emitter was the
            // 1.x StyleManager, which is gone -- so a settings panel that repainted its layer
            // list when the stack moved subscribed to a documented event and waited for ever.
            //
            // The detail is COUNTS AND WORDS, never layers: it crosses to listeners that may
            // structure-clone it, and a consumer that wants the stack reads `styles.list()`.
            this.eventManager.emit("style-changed", {
                reason: change.reason,
                layers: change.layers.length,
                painted: change.painted,
                unresolvedPaths: [...change.unresolvedPaths],
                warnings: change.warnings,
            });
        });

        // Initialize LayoutManager
        this.layoutManager = new LayoutManager(this.eventManager, this.dataManager, this.styles);
        // A rest point seals where the layout came to rest into history; while a restore is on its
        // way to the array, a new snapshot reloads the layout without starting it.
        this.layoutManager.onRest = () => {
            dispatcherOf(this.session).arrangement.rest();
            // A layout woken and at rest again within one pass left no pending work for that pass to see.
            this.#spreadOwed = layoutManagerInternals.draftHeld(this.layoutManager) !== null;
        };
        this.layoutManager.onMotion = (motion) => {
            this.session.layoutMotion(motion);
        };
        this.layoutManager.restoring = () => dispatcherOf(this.session).lane.restoring;
        this.layoutManager.replacing = () => dispatcherOf(this.session).hasPendingOp("layout.set");
        // Not the write being derived: a replacing import runs until its own placement pass, and
        // counting it there kept the seeded layout from starting over, so new data was drawn from
        // where the old graph had got to instead of as opening it draws it.
        this.layoutManager.graphWritesWaiting = () => dispatcherOf(this.session).graphWritesQueued;

        // Every change to project state reaches the picture through a pass, so a graph drawn on
        // demand draws the frame after each one: a style, the data, a setting, an undo. Not after
        // a pass that wrote only keys that draw nothing (see KEYS_THAT_DRAW_NOTHING): on a software
        // GPU every frame costs the page 200 to 800 ms of its main thread under load (#4196).
        lane.passEnded = (dirty) => {
            if (this.#passRepainted || !drawsNothing(dirty)) {
                this.renderManager.requestFrame();
            }

            this.#passRepainted = false;
        };

        // Strict state: after every pass, what is drawn is what the slice holds, keyed the same
        // way, and the layout engine can place every drawn edge.
        if (strictStateEnabled()) {
            lane.afterPass = (target) => {
                // A pass that ends after teardown has nothing drawn left to compare.
                if (!this.#teardown.signal.aborted) {
                    this.checkDrawn(target.graph);
                }
            };
        }

        // The `layout` hook: the engine, the scene's dimension and the camera follow the `layout`
        // slice, forward and on undo, redo and rollback. `layout.set` and `view.dimension` run it
        // inline in their slot, with pre-steps; a pass after undo runs it with none, and leaves
        // the layout at rest for the `arrangement` hook to place (design/undo section 4.7).
        dispatcherOf(this.session).services.layout = {
            apply: (choice, signal, explicitScope) =>
                this.applyLayout(choice, { restoring: false, signal, explicitScope }),
            transport: (action) => {
                this.layoutManager.running = action === "play";
            },
            immersive: (mode) => this.setImmersive(mode),
            followsFilters: () => this.followsShown(workingGraphOfSession(this.session)),
            accelerator: () => {
                const engine = this.layoutManager.layoutEngine;
                return engine instanceof SimulationLayoutEngine ? engine.accelerator : "cpu";
            },
            answered: () => this.layoutManager.answered(),
        };
        lane.register("layout", async (_rendered, target) => {
            const choice = target.layout ?? DEFAULT_LAYOUT;
            if (this.layoutManager.isCurrent(choice) && this.sceneDrawn(choice)) {
                return;
            }

            await this.applyLayout(choice, { restoring: lane.cause !== "command" }).catch((error: unknown) => {
                // A failure is reported on the element's error channel by the layout itself.
                if (!isAbort(error)) {
                    graphLogger.error("The layout could not follow the project.", asError(error));
                    reportCaught(error);
                }
            });
        });

        // A click on a node, also on one already selected, which no selection change reports.
        this.eventManager.onNodeEvent.add((event) => {
            if (event.type === "node-click") {
                this.session.elementClick({ node: event.node.id });
            }
        });

        // The release list (WebGPU design 9.4 item 2). GPU memory is not garbage collected, so an
        // accelerator holding device buffers for a snapshot has to be TOLD when that snapshot stops
        // being the graph -- which is what a freeze does to the one before it.
        //
        // AFTER the layout manager's own subscription, deliberately: observers run in subscription
        // order, so the running simulation has already been handed the new snapshot by the time the
        // previous one's buffers are freed, and nothing ever steps a snapshot whose memory has gone.
        this.eventManager.onGraphEvent.add((event) => {
            if (event.type === "snapshot-replaced") {
                this.#resident = event.next;
                this.#rowTable?.replaced(event.report.nodeRemap, dataManagerInternals.builtNodes(this.dataManager));
                this.#nodeBatches?.rowsMoved(event.report.nodeRemap);
                this.stylePainter.rowsMoved(event.report.nodeRemap, event.report.edgeRemap, {
                    nodes: event.next.nodeCount,
                    edges: event.next.edgeCount,
                });
                this.#edgeRowLines?.rowsMoved(event.report.nodeRemap, event.report.edgeRemap);
                // a pulled line is drawn from the row table, so there are none without one
                if (event.report.nodeRemap !== null && this.#rowTable) {
                    this.updateManager.rowsRenumbered();
                }

                if (event.report.nodeRemap !== null) {
                    this.updateManager.nodeRowsMoved(event.report.nodeRemap);
                }
                // The derived inputs of scoped runs are over the snapshot that has gone: released
                // now unless a run still holds one, and then when it lets go.
                peekDerivedInputs(this)?.freeze();
                this.releaseSnapshot(event.previous);
                return;
            }

            // The other way a snapshot stops being the graph: clearing the data discards the store
            // and everything it froze WITHOUT freezing a replacement, so no `snapshot-replaced`
            // ever names it. Without this branch the snapshot that was on screen would keep its
            // device buffers for the accelerator's life -- the leak the release list exists to
            // close -- and the field would go on pointing into a store that no longer exists.
            if (event.type === "snapshot-dropped") {
                peekDerivedInputs(this)?.freeze();
                this.releaseSnapshot(this.#resident);
                this.#resident = null;
                this.#rowTable?.cleared();
                // A repaint in flight is painting rows that no longer exist; stop it.
                this.#dataGeneration.abort(new DOMException("The graph's data was cleared.", "AbortError"));
                this.#dataGeneration = new AbortController();
            }
        });

        // A run's measurements reach the paint through the session's `runs` hook, in the pass
        // that records the run: a layer bound to `results.<runId>.<field>` is repainted there,
        // forward and on undo and redo, so nothing here repaints after a run.

        // Initialize UpdateManager
        this.updateManager = new UpdateManager(
            this.eventManager,
            this.statsManager,
            this.layoutManager,
            this.dataManager,
            this.camera,
            this, // GraphContext
            {
                layoutStepMultiplier: this.styles.config.behavior.layout.stepMultiplier,
                autoZoomToFit: true,
            },
        );
        this.#tellPicksTheRows();
        // A picture the frame on screen does not show yet: an image annotation still loading, or a
        // scene shader's (the background, a group outline) still loading, compiling or owed a draw.
        this.updateManager.fitAnnotations = () => {
            this.#annotations?.refit();
        };
        this.updateManager.pending.watch(
            "draft-spread",
            "the nodes a join preview adds are still to be moved clear of the graph's",
            () => this.#spreadOwed,
        );
        this.updateManager.spreadDraft = () => {
            this.spreadWhenStill();
        };
        this.updateManager.framingKept = () => sessionDataOf(this.session).draftKeepsCamera();
        this.updateManager.annotationMeshes = () => this.#annotations?.placedMeshes ?? [];
        this.updateManager.picturesLoading = () =>
            this.#annotations?.isLoading === true || this.renderManager.shaderPicturePending();
        // Late-bound: a change of renderer replaces the render manager.
        this.updateManager.gpuFrames = {
            fenced: () => this.renderManager.fencedFrames(),
            finished: (frame) => this.renderManager.gpuFinishedFrame(frame),
        };
        // Under antialias "at-rest" the finished picture is first drawn fast and multisampled a tick
        // or two later: a wait for the final picture waits for that frame (issue #10687). `wait`
        // scope, so the loop's own rest, which draws that frame, does not wait for itself.
        this.updateManager.pending.watch(
            "antialias",
            "the multisampled frame a still scene rests on has not been drawn",
            () => this.renderManager.smoothFrameOwed(),
            "wait",
        );
        this.layoutManager.drawArrivedPaint = () => {
            this.#notingAppliedPaint(() => {
                this.updateManager.drawArrivedPaint();
            });
        };
        // A change on its way through the derivation lane is paint on its way: its styles hook runs
        // after the graph and layout hooks it awaits, so until the pass ends the framing a
        // settling layout ends with, and the finished picture, wait for it (issue #3378).
        this.updateManager.deriving = () => dispatcherOf(this.session).lane.deriving;
        // A queued operation, or a queued command waiting beside the queue for a key, is going to
        // change the picture, so a wait for the final picture waits for it too (issue #3528).
        PENDING.set(this, this.updateManager.pending);
        this.updateManager.pending.watch(
            "operation",
            "a queued operation has not finished",
            () => this.operationsPending(),
            "wait",
            () => this.untilQueueDrained(),
        );
        // A style edit is written at once and repainted on the session's derivation lane; until the
        // repaint of every edit so far has ended, the settle waits wait for it (issue #4219).
        // A style edit still loading the body of a shader it names is going to change the picture
        // the camera frames, so until it is dispatched no frame is final and the framing stays open
        // to the extent it draws at (issue #7970).
        this.updateManager.pending.watch(
            "style",
            "a style edit is still loading a shader it names",
            () => dispatcherOf(this.session).writesAhead,
        );
        this.updateManager.pending.watch(
            "style",
            "a style edit has not been repainted yet",
            // A live set a graph change queued for a later frame is a repaint still to come (#3667).
            () =>
                dispatcherOf(this.session).lane.deriving ||
                this.getStylePainter().isPainting ||
                setsNotifierOfSession(this.session).pending > 0,
            "wait",
            () => this.session.styles.settled(),
        );
        // Work the graph starts outside the update pass that will still change the picture, entered
        // in the one record of it (issue #3546): a file's picture annotation, painted onto its
        // texture when the image arrives (issue #3383), and the map under a geographic layout --
        // its module import, its tiles and their shaders.
        this.updateManager.pending.watch(
            "picture",
            "an annotation's picture is still loading",
            () => this.#annotations?.isLoading === true,
        );
        // A label's web font still loading: its labels are rebuilt in the face when it lands.
        this.updateManager.pending.watch("font", "a label's font is still loading", () =>
            labelFontsLoading(this.scene),
        );
        this.updateManager.pending.watch(
            "basemap",
            "the map under the graph is still loading",
            () => this.basemapManager.loading,
        );
        // A picture Babylon.js loads itself (a node's `image`, a table cell's `<IMG>`, a map tile) is drawn only
        // once it lands; Babylon.js counts it as the scene's pending data until it has loaded or failed (#5344).
        // Entered after every watch that owns such a load (the map's tiles), so a wait names the owner, not this.
        this.updateManager.pending.watch(
            "picture",
            "a picture Babylon.js is loading is still on its way",
            () => this.scene.getWaitingItemsCount() > 0,
        );
        // The node label counts the picture drew are announced a few frames after it
        // (`graphty-label-change`): a page that shows them is not final until they are. Asking it
        // asks the counts to be published on the first frame with nothing left to re-decide, so it
        // is entered after the picture's own work and asked only once that is done.
        this.updateManager.pending.watch(
            "labels",
            "the node label counts have not been announced",
            () => {
                const declutter: unknown = (this.scene.metadata as GraphSceneMetadata | null)?.labelDeclutter;
                return declutter instanceof LabelDeclutter && !declutter.published();
            },
            "wait",
        );
        // A source draft's After written to the graph beside the queue, or taken off it again: until it lands the
        // graph is halfway between Before and After.
        this.updateManager.pending.watch(
            "draft",
            "a source draft's preview is still being drawn",
            () => draftDrawingOfSession(this.session).pending(),
            "wait",
            () => draftDrawingOfSession(this.session).settled(),
        );
        // A load that holds a place in the session's load line and has not dispatched its step yet:
        // its module import, download, unzip or format detection is still running.
        this.updateManager.pending.watch(
            "load",
            "a data load has not reached the graph yet",
            () => loadLineOf(dispatcherOf(this.session)).size > 0,
            "wait",
        );

        // Initialize AlgorithmManager
        this.algorithmManager = new AlgorithmManager(this.eventManager, this);
        // A plugin algorithm with no descriptor is constructed with a `Graph`, so only a renderer
        // carries out `algo.legacy`.
        dispatcherOf(this.session).services.legacy = {
            run: (command, ctx) => this.algorithmManager.runLegacy(command, ctx),
        };

        // The layout transition: where nodes are drawn on their way to a new layout.
        attachTransitions(
            this.layoutManager,
            new LayoutTransitionRunner({
                scene: () => this.scene,
                config: () => this.styles.config.graph.layoutTransition,
                quality: () => this.renderManager.shaderGuard.quality,
                nodes: () => this.layoutManager.nodes,
                rows: () => {
                    const table = this.#rowTable;
                    const rows = this.#nodeBatches?.columnRowIndices() ?? [];
                    return table === null
                        ? []
                        : rows.map(
                              (row) => new RowSubject(table, row, this.stylePainter.nodePaint(row)?.color ?? null),
                          );
                },
                edges: () => this.layoutManager.edges,
                selected: () => this.selectionManager.getSelectedNodes(),
                layoutRunning: () => this.layoutManager.running,
                reducedMotion: () => this.#motionReduced(),
            }),
        );

        // Initialize SelectionManager
        this.selectionManager = new SelectionManager(this.eventManager);
        this.selectionManager.setDataManager(this.dataManager);
        this.selectionManager.bindSelection(this.session.selection);
        // A selection change made by a cause `camera.pivotOnSelectionCauses` leaves out (a filter's
        // Select, an undo) keeps the camera where the selections before it put it, as a pan of the
        // reader's does: a glide still on its way to the last pivoting selection is finished first,
        // so where the camera stops does not depend on how many frames ran in between (#5097).
        // What was selected is worked out from the change only when a change holds the camera: a
        // walk of the selection on every change is quadratic in a removal of many selected nodes.
        let pivoted = false;
        // A right-click or a touch-and-hold asks for a menu about what is under the pointer: a
        // selection it makes (the element's own, or the menu's opener selecting the node from its
        // `contextmenu` handler) keeps the camera still, or the node would glide out from under a
        // menu opened at the pointer (issue #7452). Held for the press's own events and the
        // handlers they run, until the next task.
        let menuPress = false;
        let menuPressEnd: ReturnType<typeof setTimeout> | undefined;
        const pressMenu = (event: Event): void => {
            if (event.type !== "contextmenu" && (event as PointerEvent).button !== 2) {
                return;
            }
            menuPress = true;
            clearTimeout(menuPressEnd);
            menuPressEnd = setTimeout(() => {
                menuPress = false;
            });
        };
        for (const type of ["pointerdown", "pointerup", "contextmenu"]) {
            this.element.addEventListener(type, pressMenu, { capture: true, signal: this.#teardown.signal });
        }
        this.session.on("selection:changed", ({ cause, added, removed, nodes }) => {
            const causes = this.styles.config.behavior.camera.pivotOnSelectionCauses;
            if (!menuPress && (causes === undefined || causes.includes(cause))) {
                pivoted = true;
                // The last node left: the glide ends on what was selected, even when no frame has
                // run since it was selected to start the glide (Escape right after a click, #10256).
                if (nodes === 0 && removed.length > 0) {
                    this.updateManager.glideToCleared(removed);
                }
                return;
            }

            if (!pivoted) {
                this.updateManager.holdSelectionFollow();
                return;
            }

            // By id: the follow reads where each is drawn, building no `Node` for a batched row (#10801).
            const joined = new Set(added);
            const selected = this.selectionManager.getSelectedNodeIds();
            const stayed = (selected ?? this.selectionManager.getSelectedNodes().map((node) => node.id)).filter(
                (id) => !joined.has(id),
            );
            this.updateManager.holdSelectionFollow([...stayed, ...removed]);
            pivoted = false;
        });
        // The pointer left the graph: no node is under it, whatever node it last crossed.
        this.element.addEventListener(
            "pointerleave",
            () => {
                this.session.selection.hover(null);
            },
            { signal: this.#teardown.signal },
        );

        // The render loop honors the two masks from here on: what is drawn, and what is drawn as
        // selected, are answered by the model rather than by the style stack.
        const viewMasks: ViewMasks = {
            selection: {
                edges: () => this.session.selection.edgeMembers(),
                nodes: () => this.session.selection.nodeMembers(),
            },
            // Off while the working graph is on: nothing outside the view is drawn.
            showContext: () => this.session.visibility.drawsContext,
            // What is drawn: the visible elements, plus what lies outside a time window, which the
            // style layers hide or ghost. Visible stays the data scope everything else reads.
            visibility: this.session.visibility.drawnMasks,
            ghost: () => this.session.visibility.ghosting,
            timeWindow: () => this.session.time.current !== null,
            ageFade: () => this.session.edgeAges(),
        };
        this.updateManager.bindViewMasks(viewMasks);

        // Set up background click handler for deselection
        this.setupBackgroundClickHandler();

        // Initialize InputManager
        this.inputManager = this.createInputManager();

        // Initialize GraphContext
        const contextConfig: GraphContextConfig = {
            pinOnDrag: this.pinOnDrag,
            enableDetailedProfiling: this.enableDetailedProfiling,
            xr: defaultXRConfig,
        };
        this.graphContext = new DefaultGraphContext(
            () => this.styles,
            this.dataManager,
            this.layoutManager,
            this.dataManager.meshCache,
            this.scene,
            this.statsManager,
            contextConfig,
        );

        // Set GraphContext on managers
        this.dataManager.setGraphContext(this);
        this.layoutManager.setGraphContext(this);

        // A layout scope is canonicalized and resolved through the session, and a layout holding
        // nodes for one is a user of the sets it names.
        const resolver = scopeResolverOfSession(this.session);
        // A layout's grouping option names an attribute or a run's field the way an algorithm's does.
        const columns = sessionColumns(this.session, [], {}, "layout");
        const working = workingGraphOfSession(this.session);
        this.layoutManager.setScopeSource({
            // What layouts run over while the session reads the working graph, or while
            // `layout.visibleOnly` asks for it: the one way a layout runs over only what is shown.
            working: () => (this.followsShown(working) ? working.filtered() : null),
            // What a layout definition reads: the same, or else the whole graph chosen by name, the
            // only way one reads it. Read only when a definition places, so it freezes nothing else.
            input: () => (this.followsShown(working) ? working.filtered() : working.view("graph")),
            nodeValues: (graph, path) => columns.read(graph, path, "node", String)?.values ?? null,
            canonical: (input) => resolver.canonical(input),
            members: (scope) => resolver.nodeIdsOf(scope),
            detached: (scope) => {
                try {
                    const { freshness } = this.session.sets.status(scope);
                    return freshness === "detached" || freshness === "unresolvable";
                } catch {
                    // A reference to a set never issued cannot mean anything either.
                    return true;
                }
            },
        });
        addSetsUsers(this.session, () => {
            const user = this.layoutManager.scopeUser();
            return user === undefined ? [] : [user];
        });
        this.session.on("set:changed", (change) => {
            if (change.change === "removed") {
                this.layoutManager.releaseDetachedScope();
            }
        });
        // WHAT IS SHOWN CHANGED: a filter, or an undo or redo of one (a time window hides by style
        // and changes nothing shown, so it moves no node). While layouts run over what is shown,
        // the running layout follows it once (design/working-graph/design.md, section 7); queued,
        // so `waitForSettled` waits for it. A restore or a rollback brings back an arrangement of
        // its own.
        this.session.on("visibility:changed", ({ cause }) => {
            if (cause !== "restore" && cause !== "rollback" && this.followsShown(working)) {
                this.followShown(cause === "undo" || cause === "redo");
            }
        });
        // What a tour plan or `viewProblem` reads: the saved views, their order, the tours, and
        // the camera views registered (the drawing mode is told in `writeSceneDimension`).
        this.session.on("project:derived", () => {
            this.#projectChanges++;
        });
        this.session.on("project:changed", ({ slices }) => {
            this.#projectChanges++;
            if (slices.includes("views") || slices.includes("tours")) {
                this.eventManager.emit("views-changed", {});
            }
        });
        this.session.on("views:seeded", () => {
            this.eventManager.emit("views-changed", {});
        });
        const unwatchCameraViews = onCameraViewRegistered(() => {
            this.eventManager.emit("views-changed", {});
        });
        this.#teardown.signal.addEventListener("abort", unwatchCameraViews, { once: true });
        // A layout's `clusterBy` may name a run's field, which moves when the run ends, is undone or comes back.
        this.session.on("run:changed", ({ phase }) => {
            if (phase === "end" || phase === "removed" || phase === "restored") {
                this.layoutManager.clustersChanged();
            }
        });

        // Setup lifecycle manager
        const managers = (this.managers = new Map<string, Manager>([
            ["event", this.eventManager],
            ["queue", this.operationQueue],
            ["stats", this.statsManager],
            ["render", this.renderManager],
            ["data", this.dataManager],
            [
                "acceleration",
                {
                    init: () => Promise.resolve(),
                    // Null when a failed init rolls the managers back: only shutdown lets go.
                    dispose: () => {
                        this.#releaseAcceleration?.();
                        this.#releaseAcceleration = null;
                    },
                },
            ],
            ["layout", this.layoutManager],
            ["update", this.updateManager],
            ["algorithm", this.algorithmManager],
            ["input", this.inputManager],
            ["selection", this.selectionManager],
        ]));
        this.lifecycleManager = new LifecycleManager(managers, this.eventManager, [
            "event",
            "queue",
            "stats",
            "render",
            "data",
            "acceleration",
            "layout",
            "update",
            "algorithm",
            "input",
            "selection",
        ]);

        // The layout the graph is drawn with until one is chosen, built on the queue's first turn
        // so a layout the consumer asks for replaces it before it is built. It writes no state:
        // an empty `layout` slice means the default.
        void this.operationQueue
            .queueOperationAsync(
                "layout-set",
                async (context) => {
                    this.#openingSignal = context.signal;
                    await this.buildOpeningLayout(context.signal);
                },
                { description: "Setting the default layout" },
            )
            .catch(() => undefined);

        // The first settlement's framing has landed: that is the camera `resetCamera()` returns to.
        // Logged at most 4 times a second: a settling force layout refits on every frame.
        const fitLogDue = throttle(CAMERA_LOG_INTERVAL_MS);
        this.eventManager.addListener("zoom-to-fit-complete", () => {
            if (GraphtyLogger.isEnabled() && fitLogDue()) {
                viewLog.info("camera fit", {
                    layout: this.layoutManager.layoutType ?? null,
                    ...this.getCameraState(),
                    ...this.#drawnCounts(),
                });
            }

            if (this.#initialCameraStateOwed) {
                this.#initialCameraStateOwed = false;
                this.initialCameraState = this.getCameraState();
            }
        });

        // Listen for layout-initialized events to handle zoom to fit
        this.eventManager.addListener("layout-initialized", (event) => {
            if (event.type === "layout-initialized") {
                if (event.shouldZoomToFit) {
                    this.autoFrame();
                }
            }
        });
    }

    /**
     * Build the engine for the `layout` slice when nothing has yet: the default layout, until one
     * is chosen, in the dimension the slice holds.
     * @param signal - Fires when a layout the consumer asked for replaces this one first.
     */
    private async buildOpeningLayout(signal?: AbortSignal): Promise<void> {
        const opening = dispatcherOf(this.session).state.layout ?? DEFAULT_LAYOUT;
        if (signal?.aborted === true || this.layoutManager.isCurrent(opening)) {
            return;
        }

        try {
            await layoutManagerInternals.apply(this.layoutManager, opening, {
                restoring: false,
                ...(signal === undefined ? {} : { signal }),
            });
        } catch (e) {
            if (isAbort(e)) {
                return;
            }

            graphLogger.error("The default layout could not be set.", asError(e));
            this.eventManager.emitGraphError(this, asError(e), "layout", {
                layoutType: opening.engine,
                isDefault: true,
            });
        }
    }

    private cleanup(): void {
        // Stop render loop if it's running
        try {
            this.engine.stopRenderLoop();
        } catch {
            // Ignore errors during cleanup
        }

        // Clean up event listeners
        window.removeEventListener("resize", this.resizeHandler);
        this.engine.onResizeObservable.remove(this.#refitOnResize);
        this.#refitOnResize = null;

        // Mark as not initialized
        this.initialized = false;
    }

    /**
     * Shuts down the graph, stopping animations and disposing all resources. A second call does
     * nothing.
     */
    shutdown(): void {
        this.#previewEngines?.dispose();
        if (this.#teardown.signal.aborted) {
            return;
        }

        // First, so a repaint queued behind a load or a run -- or one already painting -- stops
        // rather than running against the store and session this is about to dispose.
        this.#teardown.abort(new DOMException("The graph was disposed.", "AbortError"));
        for (const effect of this.#keptEffects) {
            effect.dispose();
        }

        this.#keptEffects.clear();

        // A tour's holds and an untimed recording count drawn frames, which stop now: end both.
        this.#endTour("canceled");
        this.cancelAnimationCapture();

        // XR listens on the page's navigator.xr, which outlives this graph: a listener left there
        // when the element leaves the page (which shuts the graph down without disposing it) keeps
        // the whole graph, its scene and its data alive for the life of the page.
        this.#unwatchXrButtons?.();
        this.#unwatchXrButtons = null;
        this.#unwatchFonts?.();
        this.#unwatchFonts = null;
        this.#unwatchOverview?.();
        this.#unwatchOverview = null;
        this.xrAvailability.dispose();
        this.basemapManager.dispose();
        this.xrUIManager?.dispose();
        this.xrUIManager = null;
        this.xrSessionManager?.dispose();
        this.xrSessionManager = null;

        // Stop any running camera animations
        try {
            const controller = this.camera.getActiveController();
            if (controller instanceof OrbitCameraController) {
                this.scene.stopAnimation(controller.pivot);
            }
            // Note: 2D animations use direct animation on dummy objects
            // and will be cleaned up when the scene is disposed
        } catch {
            // Ignore errors during animation cleanup
        }

        // Use cleanup for common operations
        this.cleanup();

        // The session goes first: it stops answering data questions, and it deliberately does NOT
        // touch the store, which belongs to the data manager the lifecycle manager is about to
        // dispose -- nor the controller, which is handed to it and released below.
        this.session.dispose();
        this.#rendererOpened?.();
        this.#releaseAcceleration = this.accelerationRelease();

        // Dispose all managers through lifecycle manager
        this.lifecycleManager.dispose();
    }

    /**
     * Reads what the accelerator holds, before any manager is disposed, and returns the release
     * of it. That runs as a manager of its own: after the layout, whose running simulation would
     * otherwise step on a dead context, and before the data and the render managers, because
     * disposing the engine destroys a device the accelerator may share.
     * @returns Frees the resident snapshot and disposes the controller.
     */
    private accelerationRelease(): () => void {
        // The resident snapshot is read HERE because the managers ahead of the release can read
        // rows as they go, and on a cleared graph that freezes the fresh store: a snapshot no
        // accelerator ever uploaded, which would become the resident one.
        //
        // Its undirected copy is looked up here too, while the data manager still holds the store
        // that cached it: disposing that manager replaces that store, and the copy the accelerator
        // was handed would no longer be found -- so the real buffers would leak.
        const resident = this.#resident;
        const residentUndirected = resident === null ? undefined : this.residentCopy(resident);

        return () => {
            // The buffers go after the layout: disposing it is what stops the running simulation,
            // so by now no simulation can be reading the snapshot whose device memory this frees.
            this.releaseSnapshot(resident, residentUndirected);
            this.#resident = null;
            // Scoped runs' derived inputs go with it; one a run still holds goes when it lets go.
            peekDerivedInputs(this)?.dispose();

            this.acceleration.dispose();
        };
    }

    /**
     * The undirected copy of a snapshot that something derived, and so an accelerator can hold.
     *
     * Only one already derived: a copy derived for the release is a new object no accelerator ever
     * saw, so freeing it frees nothing, and deriving it is a full symmetrization of every edge --
     * on every freeze, which made each pause of a paced million-edge load derive one (issue #11665).
     * @param snapshot - The snapshot.
     * @returns Its derived undirected copy, or undefined when none was derived.
     */
    private residentCopy(snapshot: GraphSnapshot): GraphSnapshot | undefined {
        return this.dataManager.peekUndirected(snapshot)?.snapshot;
    }

    /**
     * Frees the accelerator's device buffers for a snapshot the graph has stopped showing.
     *
     * `release` is feature-tested, never required: `GraphAccelerator` declares it through the index
     * signature, so a third party may implement one layout and no residency at all. The undirected
     * copy is released beside the snapshot because that is the copy the device usually holds -- a
     * layout simulation loads the undirected view of every snapshot -- and is skipped when the
     * graph is undirected already, where the two are one object.
     * @param snapshot - The snapshot to release; null before the first freeze, and nothing is done.
     * @param undirected - Its undirected copy when one was derived ({@link residentCopy}); left
     * out, it is looked up here, from the store that holds the snapshot now.
     */
    private releaseSnapshot(snapshot: GraphSnapshot | null, undirected?: GraphSnapshot): void {
        const { accelerator } = this.acceleration;
        if (snapshot === null || accelerator === null) {
            return;
        }

        const { release } = accelerator;
        if (typeof release !== "function") {
            return;
        }

        // A third party's `release` is untrusted code on a teardown path: a throw here would skip
        // the controller dispose that destroys the device, so it is caught and reported, the way
        // the controller already treats `dispose()`.
        const free = (released: GraphSnapshot): void => {
            try {
                (release as (target: GraphSnapshot) => void).call(accelerator, released);
            } catch (error) {
                graphLogger.warn("An accelerator threw while releasing a snapshot", { error });
            }
        };

        free(snapshot);

        const copy = undirected ?? this.residentCopy(snapshot);
        if (copy !== undefined && copy !== snapshot) {
            free(copy);
        }
    }

    /**
     * Executes all algorithms specified in the style template configuration.
     */
    async runAlgorithmsFromTemplate(): Promise<void> {
        const { algorithms } = this.styles.config.data;

        if (!this.runAlgorithmsOnLoad || !algorithms) {
            return;
        }

        const errors: Error[] = [];

        // One step: every run the template starts is recorded in it, and a run that fails leaves
        // the others recorded.
        await dispatcherOf(this.session).transaction(
            "Ran the template's algorithms",
            async (tx) => {
                for (const entry of algorithms) {
                    try {
                        await this.runOnLoad(entry, (command, options) => tx.dispatch(command, options));
                    } catch (error) {
                        errors.push(error instanceof Error ? error : new Error(String(error)));
                    }
                }
            },
            TEMPLATE_RUNS,
        );

        if (errors.length > 0) {
            const summaryError = new Error(
                `${errors.length} algorithm(s) failed during template execution: ${errors.map((e) => e.message).join(", ")}`,
            );

            this.eventManager.emitGraphError(this, summaryError, "algorithm", {
                errorCount: errors.length,
                component: "Graph.runAlgorithmsFromTemplate",
            });

            throw summaryError;
        }
    }

    /**
     * Run one entry of the load-time algorithm list.
     *
     * A 1.x "namespace:type" address takes the same road `runAlgorithm` does, so a plugin with no
     * catalog descriptor still runs; a bare catalog key goes straight to `session.runs.start`.
     * The entry's run options ride along either way, with no per-algorithm branch.
     * @param entry - An algorithm, or an algorithm with its run options.
     */
    /**
     * Run the on-load algorithms, when `runAlgorithmsOnLoad` is set. Each is queued, not awaited.
     * @param dispatch - Where their commands go: the deferred members of the command that added
     *     the rows, so they merge into its step.
     */
    private startOnLoadRuns(dispatch: DispatchFunction): void {
        const { algorithms } = this.styles.config.data;
        if (this.runAlgorithmsOnLoad && algorithms && algorithms.length > 0) {
            for (const entry of algorithms) {
                void this.runOnLoad(entry, dispatch).catch((error: unknown) => {
                    // Canceled -- by an undo, the queue, or the reader -- is not a failure.
                    if (!(error instanceof Error && error.name === "AbortError")) {
                        graphLogger.error(`An algorithm run on load failed: ${JSON.stringify(entry)}`, asError(error));
                        this.eventManager.emitGraphError(this, asError(error), "algorithm", { entry });
                    }
                });
            }
        }
    }

    /**
     * Run one entry of the load-time algorithm list.
     * @param entry - An algorithm, or an algorithm with its run options.
     * @param dispatch - Where a catalog run's command goes.
     */
    private async runOnLoad(entry: AlgorithmOnLoad, dispatch: DispatchFunction): Promise<void> {
        const { algorithm, params, ...start } = typeof entry === "string" ? { algorithm: entry } : entry;
        const separator = algorithm.indexOf(":");

        if (separator === -1) {
            await sessionRunsOf(this.session).startVia(dispatch, algorithm, params, start);

            return;
        }

        await this.runLegacyAddress(
            algorithm.slice(0, separator).trim(),
            algorithm.slice(separator + 1).trim(),
            params === undefined ? undefined : { algorithmOptions: params },
            start,
            dispatch,
        );
    }

    /**
     * Chooses the renderer {@link Graph.init} opens. Read once, by `init`: a graph already drawing
     * keeps its renderer, and a change after that is refused.
     * @param request - `"webgl"` (the default), `"webgpu"`, or `"auto"` for WebGPU where the
     *     browser has it. Where it does not, WebGL draws and {@link Graph.rendererStatus} says why.
     */
    setRenderer(request: RendererRequest): void {
        if (!RENDERER_REQUESTS.includes(request)) {
            throw new TypeError(`renderer must be "webgl", "webgpu" or "auto", not ${JSON.stringify(request)}`);
        }

        if (this.#rendererChosen && request !== this.#rendererRequest) {
            throw new Error(
                `the renderer is chosen once, when the graph is first drawn; "${this.#rendererRequest}" was ` +
                    `asked for and it cannot become "${request}" now`,
            );
        }

        this.#rendererRequest = request;
    }

    /**
     * Draws the canvas at this many pixels per CSS pixel: a positive number, or `"device"` for the
     * screen's `devicePixelRatio`. 1 by default. See `RenderManager.setPixelRatio`.
     * @param ratio - The ratio.
     */
    setPixelRatio(ratio: PixelRatio): void {
        this.#pixelRatio = ratio;
        this.renderManager.setPixelRatio(ratio);
    }

    /**
     * The pixel ratio set through {@link Graph.setPixelRatio}.
     * @returns The ratio.
     */
    get pixelRatio(): PixelRatio {
        return this.#pixelRatio;
    }

    /**
     * The renderer asked for through {@link Graph.setRenderer}.
     * @returns The request; `"webgl"` unless something else was set.
     */
    get rendererRequest(): RendererRequest {
        return this.#rendererRequest;
    }

    /**
     * Which renderer is drawing, and why when it is not the one asked for.
     * @returns The status once {@link Graph.init} has chosen; null before.
     */
    get rendererStatus(): RendererStatus | null {
        const status = this.#rendererStatus;
        // Where the attached accelerator really runs, which can differ from what the renderer offered it: one
        // probed before a renderer was on its way opened its own device (issue #9986).
        const shared = this.acceleration.sharesRendererDevice;
        if (status === null || shared === undefined) {
            return status;
        }

        const layoutDevice = shared ? "shared" : "separate";
        return status.layoutDevice === layoutDevice ? status : { ...status, layoutDevice };
    }

    /**
     * Gets the graph drawn again after `render-lost`: asks the browser for the WebGL context or
     * a WebGPU device again, and rebuilds every buffer, texture and shader from the graph held in
     * memory. The data, the styles, the camera and the undo history stay as they are; nothing is
     * loaded again. The element already asks once by itself, so this is for when the browser has
     * not given the device back. Resolves at once while nothing is lost.
     * @returns A promise that resolves when the graph is drawn again (after `render-restored`).
     * @throws A `GraphtyError` with `E_RENDER_LOST` when the browser cannot give a WebGL context
     *     back, `E_DEVICE_LOST` when no new WebGPU device can be opened, or `E_DISPOSED` when the
     *     graph is shut down first.
     * @since 3.53.0
     */
    restartRenderer(): Promise<void> {
        if (!this.#renderLost) {
            return Promise.resolve();
        }

        if (this.#restart === null) {
            let resolve: () => void = () => undefined;
            let reject: (error: unknown) => void = () => undefined;
            const promise = new Promise<void>((yes, no) => {
                resolve = yes;
                reject = no;
            });
            this.#restart = { promise, resolve, reject };
        }

        const { engine } = this;
        if (engine instanceof RecoveringWebGPUEngine) {
            engine.retryRestore();
        } else {
            // In a task of its own: called from a `render-lost` listener, this runs while the
            // browser is still dispatching `webglcontextlost`, before it has seen the event
            // canceled, and a restore asked for then is refused.
            const loseContext = this.#loseContext;
            setTimeout(() => {
                loseContext?.restoreContext();
            }, 0);
        }

        return this.#restart.promise;
    }

    /**
     * Promises that {@link Graph.init} is on its way, so an accelerator looked for from now on
     * waits for the device the renderer opens. Whoever calls this must call init or shut down.
     * @internal
     */
    expectRenderer(): void {
        this.#rendererExpected = true;
    }

    /**
     * The device the accelerator runs on, when it is the one drawn with. A device a loss has taken
     * is never the answer: this waits for the engine to have the new one. With no WebGPU renderer
     * on its way nothing is waited for, since work asked for before an init that may never come
     * must still finish. Such an accelerator keeps its own device, however the graph opens later.
     * @returns The device, or undefined for one of the accelerator's own.
     */
    private async deviceToShare(): Promise<unknown> {
        if (this.#rendererRequest === "webgl" || !this.#rendererExpected) {
            return undefined;
        }

        await this.#whenRendererOpened;
        const { engine } = this;
        return engine instanceof RecoveringWebGPUEngine && engine.sharesDevice
            ? await engine.drawingDevice()
            : undefined;
    }

    /**
     * Opens the renderer asked for. The graph is built on a WebGL engine, because a WebGPU engine
     * initializes asynchronously and the scene cannot exist before it does; so when WebGPU is asked
     * for and available, the scene and everything bound to it is rebuilt here on a fresh canvas --
     * before the managers are initialized, so nothing has drawn or attached yet. What a consumer
     * set on the first scene in the meantime moves with it: see {@link openWebGPU}.
     */
    private async openRenderer(): Promise<void> {
        const requested = this.#rendererRequest;
        this.#rendererChosen = true;
        if (requested === "webgl") {
            this.#rendererStatus = {
                requested,
                active: "webgl",
                reason: null,
                drawing: !(this.engine instanceof NullEngine),
                layoutDevice: this.layoutDeviceFor(false),
            };
            return;
        }

        // NO NODE OR EDGE IS BUILT UNTIL THE RENDERER IS KNOWN. Opening WebGPU takes hundreds of
        // milliseconds (an adapter, a device, and the shader compiler fetched from Babylon's CDN),
        // and data assigned before the element was attached arrives in that window. Built then,
        // every mesh went onto the WebGL scene, was disposed with it, and was built again on the
        // WebGPU one. Disposing that many node meshes is quadratic (#680), which is what made a
        // 10k-node WebGPU load take 46 s against 3 s under WebGL (#614). Loads wait on the queue
        // instead, and take their turn once the scene they will be drawn on exists.
        //
        // The opening view is in force for that whole window, as it is at once on WebGL: a camera
        // set in it reaches the camera the graph opens with, which the swap then carries over.
        this.applyOpeningViewMode();
        const queue = this.operationQueue;
        const holdQueue = !queue.getStats().isPaused;
        if (holdQueue) {
            queue.pause();
        }

        try {
            await this.openWebGPU(requested);
            // The render path opens before the held loads run: resumed first, a load under "batched"
            // finds no batch yet and gives every row a `Node` (#8734).
            this.#openRenderPath();
        } finally {
            if (holdQueue) {
                queue.resume();
            }
        }
    }

    /**
     * Opens a WebGPU engine and moves the graph onto it, or records why WebGL stays.
     * @param requested - What was asked for: `"webgpu"` or `"auto"`.
     */
    private async openWebGPU(requested: RendererRequest): Promise<void> {
        const canvas = this.createCanvas();
        const opened = await openWebGPUEngine(
            canvas,
            (adapter) => this.acceleration.sharesDevice(adapter),
            this.#multisampled,
        );
        // Shut down while the engine was opening: nothing will ever dispose it but this.
        if (this.#teardown.signal.aborted) {
            if (typeof opened !== "string") {
                opened.dispose();
            }

            return;
        }

        if (typeof opened === "string") {
            this.#rendererStatus = {
                requested,
                active: "webgl",
                reason: opened,
                drawing: !(this.engine instanceof NullEngine),
                layoutDevice: this.layoutDeviceFor(false),
            };
            return;
        }

        this.watchShaderModules(opened);
        this.watchShaderCompiles(opened);
        opened.onRestoreFailed = (error) => {
            this.reportEngineGone(error);
        };
        const background = this.scene.clearColor;
        // a consumer that parked the scene's animations before WebGPU opened keeps them parked
        const animates = this.scene.animationsEnabled;
        const previous = this.renderManager;
        // The name, role and description a screen reader reads follow the drawing to its new canvas.
        for (const name of ["aria-label", "role", "aria-describedby"]) {
            const value = this.canvas.getAttribute(name);
            if (value !== null) {
                canvas.setAttribute(name, value);
            }
        }

        this.canvas.replaceWith(canvas);
        this.canvas = canvas;
        // The engine was opened on a canvas not yet in the page, which sized it 300 by 150.
        opened.resize();

        this.renderManager = new RenderManager(canvas, this.eventManager, {
            engine: opened,
            pixelRatio: this.#pixelRatio,
            pictureIsFinal: this.pictureIsFinal,
            awaitsLanding: this.awaitsLanding,
            drawsOnDemand: this.drawsOnDemand,
            restsBetweenLandings: this.#batchedFrames,
            flushesFrameFence: this.#batchedFrames,
            antialiasAtRest: this.#antialiasAtRest,
            smoothsAfterDrawing: this.#antialias === "shader",
        });
        this.engine = this.renderManager.engine;
        this.scene = this.renderManager.scene;
        this.#smoothLinesUnderShader();
        this.#notePaintDrawnOnFrames();
        this.#tellPicksTheRows();
        this.camera = this.renderManager.camera;
        this.#hookCamera();
        this.camera.setViewInsets(this.#viewInsets);
        this.camera.setZoomToPointer(this.#zoomToPointer);
        this.camera.setInstantGlides(this.#cameraMoveMs() === 0);
        // Where a consumer put the camera while WebGPU opened. Read before the old one is disposed.
        this.camera.takeViewOf(previous.camera);
        previous.dispose();
        // Same manager, so its listeners, recording and enabled state stay; only the scene moves.
        this.inputManager.rebind({
            scene: this.scene,
            engine: this.engine,
            canvas: this.canvas,
            eventManager: this.eventManager,
        });
        // A new engine: its shaders compile again there.
        shadersControllerOf(this.session)?.attach(createLazyShaderHost(this.scene, this.renderManager.shaderGuard));
        this.bindRenderManager();
        this.renderManager.applyLighting(this.#lighting);
        // The color scheme and a globe's background follow too, or the next background drawn is the light one.
        this.renderManager.darkScheme = this.#darkScheme;
        this.#lookOfFrame(this.#geoFrame());
        NodeEffects.setOutlineWidth(this.scene, this.styles.config.behavior.node.outlineWidth);
        this.scene.clearColor = background;
        this.scene.animationsEnabled = animates;
        this.statsManager.initializeBabylonInstrumentation(this.scene, this.engine);
        this.updateManager.rebindScene(this.camera);
        this.graphContext = new DefaultGraphContext(
            () => this.styles,
            this.dataManager,
            this.layoutManager,
            this.dataManager.meshCache,
            this.scene,
            this.statsManager,
            this.graphContext.getConfig(),
        );
        this.setupBackgroundClickHandler();
        this.managers.set("render", this.renderManager);
        this.#rendererStatus = {
            requested,
            active: "webgpu",
            reason: null,
            drawing: true,
            layoutDevice: this.layoutDeviceFor(opened.sharesDevice),
        };
    }

    /**
     * Tell the scene's picks this graph's nodes: while the list of what is drawn is frozen nothing moves, so a pick on
     * the "objects" path, which keeps no row table, reads the nodes from a table made once per freeze instead of every
     * node's mesh (issue #10128); and a still pointer's hover check names a batched row's node from them. Called again
     * for the scene WebGPU opens: without it a still pointer there hovered nothing over every row (issue #10810).
     */
    #tellPicksTheRows(): void {
        useFrozenRows(this.scene, {
            epoch: () => this.updateManager.frozenListEpoch(),
            nodes: () => dataManagerInternals.builtNodes(this.dataManager),
            root: () => this.renderManager.graphRoot,
            positions: () => {
                // a landing the lane owes read ahead, written for no row (issue #11867)
                const lane = this.dataManager[WRITABLE_LANE];
                return lane.aheadView() ?? lane.view(lane.count);
            },
            nodeAt: (row) => dataManagerInternals.builtNodeAtRow(this.dataManager, row),
            idAt: (row) => this.dataManager.nodeIdAtRow(row),
            held: () => this.updateManager.nodesWithHeldMeshes(),
        });
    }

    /**
     * Where an accelerated layout will run, as the renderer opens.
     * @param shared - Whether the renderer opened its device for the accelerator too.
     * @returns The device, or null when no accelerator is offered.
     */
    private layoutDeviceFor(shared: boolean): LayoutDevice | null {
        if (!this.acceleration.offersAccelerator) {
            return null;
        }

        return shared ? "shared" : "separate";
    }

    /**
     * Reports a shader the WebGPU device refuses or the translator loses. Nothing else would:
     * creating the module does not throw and Babylon never asks how it went, the pipeline built
     * from it is invalid, and the frame's whole command buffer is rejected, so the canvas stays
     * blank with no failed call. The translator stops at a built-in it does not handle and returns
     * the WGSL it has so far, which the device accepts and which holds no entry point.
     * ponytail: a device Babylon opens after a device loss is not watched; it compiles the same shaders.
     * @param engine - The engine whose device compiles the graph's shaders.
     */
    private watchShaderModules(engine: WebGPUEngine): void {
        const device = engine._device;
        const create = device.createShaderModule.bind(device);
        device.createShaderModule = (descriptor) => {
            const module = create(descriptor);
            void module.getCompilationInfo().then(
                ({ messages }) => {
                    const errors = messages.filter(({ type }) => type === "error").map(({ message }) => message);
                    if (errors.length > 0) {
                        this.reportRefusedShader("device", errors);
                    } else if (!hasEntryPoint(descriptor.code)) {
                        this.reportRefusedShader("translator", []);
                    }
                },
                // The GPU process died before answering: the engine's restore compiles it again.
                () => undefined,
            );
            return module;
        };
    }

    /**
     * Reports a shader the GLSL compiler stops on, under WebGL and WebGPU alike: a refused shader
     * never draws, and nothing else says so (#10022). Babylon.js 9 hands a WebGPU effect a rejection
     * of its async compile as it would a synchronous failure, so everything listening to the effect
     * hears as it does under WebGL. An effect with its own `onError` is the shader check's, which
     * has its own report. A batch shader one of `RowPullPlugin`'s edits missed still draws, so it is
     * a `render-warning` with `W_SHADER_EDIT_MISSED` (#10025), and drawing is left alone.
     * @param engine - The engine that compiles the graph's shaders.
     */
    private watchShaderCompiles(engine: AbstractEngine): void {
        engine.onEffectErrorObservable.add(({ effect, errors }) => {
            if (!effect.onError) {
                this.reportRefusedShader("compiler", [errors]);
            }
        });
        onRewriteMissed(engine, (patterns) => {
            this.eventManager.emit("render-warning", {
                code: "W_SHADER_EDIT_MISSED",
                params: { renderer: engine.isWebGPU ? "webgpu" : "webgl", patterns },
            } satisfies Omit<RenderWarningEvent, "type">);
        });
    }

    /**
     * Stops claiming to draw and says why.
     * @param stage - Which step gave up on the shader.
     * @param messages - What it said; the translator says nothing the element can read.
     */
    private reportRefusedShader(stage: "compiler" | "translator" | "device", messages: readonly string[]): void {
        if (this.#rendererStatus !== null) {
            this.#rendererStatus = { ...this.#rendererStatus, drawing: false };
        }

        const error = new GraphtyError({
            code: "E_SHADER_REFUSED",
            message: `the ${this.engine.isWebGPU ? "WebGPU" : "WebGL"} ${stage} refused a shader, so it is not drawn: ${messages.join("; ")}`,
            source: "view",
            recoverable: false,
            details: { stage, messages },
        });
        this.eventManager.emitGraphError(this, error, "other");
    }

    /**
     * Stops claiming to draw and says why: the device was lost and no new one could be had.
     * @param cause - What opening the new device said.
     */
    private reportEngineGone(cause: unknown): void {
        if (this.#rendererStatus !== null) {
            this.#rendererStatus = { ...this.#rendererStatus, drawing: false };
        }

        const error = new GraphtyError({
            code: "E_DEVICE_LOST",
            message: `the WebGPU device was lost and no new one could be opened: ${String(cause)}`,
            source: "view",
            recoverable: false,
            cause,
        });
        this.settleRestart(error);
        this.eventManager.emitGraphError(this, error, "other");
    }

    /**
     * Publishes the loss and the return of the drawing device as `render-lost` and
     * `render-restored`. Babylon already rebuilds every buffer, texture and shader from the scene
     * it holds when the device comes back (the WebGPU engine through {@link RecoveringWebGPUEngine}),
     * so the graph, its styles, its camera and its history never leave memory; this only tells the
     * consumer, and keeps `rendererStatus.drawing` true to what is on screen. The observers are
     * removed on shutdown: Babylon never clears these observables, so one left there would keep a
     * disposed graph alive.
     */
    private watchRenderLoss(): void {
        const { engine, canvas } = this;
        if (engine instanceof NullEngine) {
            return;
        }

        const renderer = engine instanceof WebGPUEngine ? "webgpu" : "webgl";
        if (engine instanceof Engine) {
            this.#loseContext = engine._gl.getExtension("WEBGL_lose_context");
        }

        const setDrawing = (drawing: boolean): void => {
            if (this.#rendererStatus !== null) {
                this.#rendererStatus = { ...this.#rendererStatus, drawing };
            }
        };
        const lost = engine.onContextLostObservable.add(() => {
            viewLog.info("render lost", { renderer });
            this.#renderLost = true;
            setDrawing(false);
            this.eventManager.emit("render-lost", {
                code: "E_RENDER_LOST",
                params: { renderer },
            } satisfies Omit<RenderLostEvent, "type">);
        });
        const restored = engine.onContextRestoredObservable.add(() => {
            viewLog.info("render restored", { renderer });
            this.#renderLost = false;
            setDrawing(true);
            this.settleRestart(null);
            this.eventManager.emit("render-restored", { renderer } satisfies Omit<RenderRestoredEvent, "type">);
            // The renderer has a working device again, so the GPU is back: the moment to try once more an
            // accelerator whose reattach failed while it was gone (issue #9987).
            this.acceleration.deviceAvailable();
        });
        const { signal } = this.#teardown;
        // The browser tried to give a WebGL context back and could not make one.
        canvas.addEventListener(
            "webglcontextcreationerror",
            () => {
                if (this.#renderLost) {
                    this.settleRestart(
                        new GraphtyError({
                            code: "E_RENDER_LOST",
                            message: "the browser could not give the WebGL context back",
                            source: "view",
                            recoverable: true,
                            details: { renderer },
                        }),
                    );
                }
            },
            { signal },
        );
        signal.addEventListener(
            "abort",
            () => {
                engine.onContextLostObservable.remove(lost);
                engine.onContextRestoredObservable.remove(restored);
                this.settleRestart(disposedError());
            },
            { once: true },
        );
    }

    /**
     * Logs the page's visibility changes and, at most a few times a second, where a moving camera
     * is, to the `view` log. The camera is read only while logging is on.
     */
    #watchViewForLog(): void {
        const { signal } = this.#teardown;
        // What the first frame drawn after a return holds: a page shown again, or a context given
        // back, that draws the map but no node or edge reads as nodesDrawn above meshesInView (#8216).
        const logFirstFrame = (after: string): void => {
            if (!GraphtyLogger.isEnabled()) {
                return;
            }

            const observer = this.scene.onAfterRenderObservable.addOnce(() => {
                viewLog.info("drawn after return", { after, ...this.#drawnCounts() });
            });
            signal.addEventListener(
                "abort",
                () => {
                    this.scene.onAfterRenderObservable.remove(observer);
                },
                { once: true },
            );
        };
        document.addEventListener(
            "visibilitychange",
            () => {
                viewLog.info("page visibility", { state: document.visibilityState });
                if (document.visibilityState === "visible") {
                    logFirstFrame("page shown");
                }
            },
            { signal },
        );
        // The WebGPU engine tells the canvas too (RecoveringWebGPUEngine), so both renderers are heard here.
        this.canvas.addEventListener(
            "webglcontextrestored",
            () => {
                logFirstFrame("render restored");
            },
            { signal },
        );
        const due = throttle(CAMERA_LOG_INTERVAL_MS);
        let last = "";
        const observer = this.scene.onAfterRenderObservable.add(() => {
            if (!GraphtyLogger.isEnabled() || !due()) {
                return;
            }

            const state = this.getCameraState();
            const text = JSON.stringify(state);
            if (text !== last) {
                last = text;
                viewLog.info("camera moved", { ...state });
            }
        });
        signal.addEventListener(
            "abort",
            () => {
                this.scene.onAfterRenderObservable.remove(observer);
            },
            { once: true },
        );
    }

    /**
     * What is drawn now, for the log: nodes held and drawn, edges held, and the meshes the last
     * frame drew (nodes, edges and map tiles in view).
     * @returns The counts.
     */
    #drawnCounts(): Record<string, number> {
        // By row: walking `nodes` builds a `Node` for every row drawn with no `Node` (renderPath "batched").
        let nodesDrawn = 0;
        for (const node of dataManagerInternals.builtNodes(this.dataManager)) {
            if (node.isDrawn) {
                nodesDrawn++;
            }
        }

        const batches = this.#nodeBatches;
        for (const index of batches?.columnRowIndices() ?? []) {
            const row = batches?.columnRowOf(index);
            // A row the visibility filter hides stays in its batch, drawn as nothing.
            if (row !== undefined && batches?.draws(row) === true && this.#rowTable?.isHidden(index) !== true) {
                nodesDrawn++;
            }
        }

        return {
            nodes: this.dataManager.nodes.size,
            nodesDrawn,
            edges: this.dataManager.edges.size,
            meshesInView: this.scene.getActiveMeshes().length,
            meshes: this.scene.meshes.length,
        };
    }

    /**
     * Settles the restart waited on, if any.
     * @param error - Why it failed, or null when the graph is drawn again.
     */
    private settleRestart(error: unknown): void {
        const restart = this.#restart;
        this.#restart = null;
        if (restart === null) {
            return;
        }

        if (error === null) {
            restart.resolve();
        } else {
            restart.reject(error);
        }
    }

    /**
     * Builds the canvas the graph draws on, not yet in the document.
     * @returns The canvas.
     */
    private createCanvas(): HTMLCanvasElement {
        const canvas = document.createElement("canvas");
        canvas.setAttribute("id", `graphty-canvas-${Date.now()}`);
        canvas.setAttribute("touch-action", "none");
        // Focusable from the keyboard, but never on its own: no autofocus, so mounting the element
        // does not pull the page's focus into the drawing.
        canvas.setAttribute("tabindex", "0");
        canvas.style.width = "100%";
        canvas.style.height = "100%";
        canvas.style.touchAction = "none";
        // A drag on the drawing never starts a text selection on the host page.
        canvas.style.userSelect = "none";
        return canvas;
    }

    /** Give the render manager what it reads from the graph, on the first scene and on the swap. */
    private bindRenderManager(): void {
        // The background shader, group outlines and bloom read the stack and the nodes' places.
        this.renderManager.bindShaderScene({
            session: this.session,
            member: (id) => {
                const node = this.dataManager.nodes.get(id);
                const color = node?.paintedColor;
                if (
                    node === undefined ||
                    color === null ||
                    color === undefined ||
                    node.getRenderState() !== "visible"
                ) {
                    return undefined;
                }

                const { x, y, z } = node.getPosition();
                return {
                    x,
                    y,
                    z,
                    radius: node.drawnRadius,
                    color: [color.r / 255, color.g / 255, color.b / 255, color.a],
                };
            },
        });
        // No frame is drawn while an element built from the defaults waits for its style.
        this.renderManager.drawHeld = (): boolean => this.dataManager.drawHeld;
        // A consumer's own light reaches the nodes a batch draws, as it reaches the objects path's.
        const relight = (): void => {
            this.renderManager.relightBatches();
            // A frozen list of what is drawn skips each mesh's material check (#9246).
            this.updateManager.thawActiveMeshes();
        };
        this.scene.onNewLightAddedObservable.add(relight);
        this.scene.onLightRemovedObservable.add(relight);
    }

    /**
     * Builds the input manager over the current scene and canvas.
     * @returns The input manager.
     */
    private createInputManager(): InputManager {
        const inputConfig: InputManagerConfig = {
            touchEnabled: true,
            keyboardEnabled: true,
            pointerLockEnabled: false,
            recordInput: false,
            // Mod+Z and Shift+Mod+Z on the focused canvas move this graph's history.
            history: {
                undo: () => this.session.undo(),
                redo: () => this.session.redo(),
            },
        };
        return new InputManager(
            {
                scene: this.scene,
                engine: this.engine,
                canvas: this.canvas,
                eventManager: this.eventManager,
            },
            inputConfig,
        );
    }

    /**
     * Initializes the graph instance, setting up managers, styles, and rendering pipeline.
     */
    async init(): Promise<void> {
        if (this.initialized) {
            return;
        }

        this.expectRenderer();

        try {
            // The renderer is chosen before anything is drawn, and never again.
            try {
                await this.openRenderer();
            } finally {
                this.#rendererOpened?.();
            }

            // Shut down while the renderer was opening: there is nothing left to initialize.
            if (this.#teardown.signal.aborted) {
                return;
            }

            this.watchRenderLoss();
            this.#watchViewForLog();
            this.#openRenderPath();

            // Enable profiling if configured (needs to be done after statsManager is created but before use)
            if (this.enableDetailedProfiling) {
                this.statsManager.enableProfiling();
                // Reset measurements to only capture data from this point forward
                this.statsManager.resetMeasurements();
            }

            // The view the graph OPENS in reaches the scene here, before anything can be drawn in
            // the wrong one. See `applyOpeningViewMode` for why this line is where it is.
            this.applyOpeningViewMode();
            this.applyStartingCameraDistance();

            // The engine follows the `layout` slice, dimension included, before any data reaches
            // it. Without this a layout built with a Z axis would keep one the orthographic camera
            // cannot show, and each flat 2D edge -- sized from the 3D distance -- would run past
            // its nodes into empty space.
            // Under the queued build's signal, so a layout the consumer has already asked for still
            // replaces the default before it is built. See `openingSignalFor`.
            await this.buildOpeningLayout(this.#openingSignal);
            if (this.#teardown.signal.aborted) {
                return;
            }

            // Mark style-init as completed since styles are initialized in constructor
            // This satisfies cross-batch dependencies for operations like data-add
            this.operationQueue.markCategoryCompleted("style-init");

            // Initialize all managers through lifecycle manager
            await this.lifecycleManager.init();
            // Shut down while the managers were initializing: they are disposed, so nothing starts.
            if (this.#teardown.signal.aborted) {
                return;
            }

            // The configured background reaches the scene here, whether it was set through
            // `element.background` before the element was attached or left at its default.
            this.renderManager.applyBackground(this.styles.config.graph.background, this.#announceSkybox);
            this.applyViewRotation(false);

            // Start the graph system (render loop, etc.)
            this.lifecycleManager.startGraph((frameMs) => {
                this.update(frameMs);
            });

            // XR (VR/AR): on unless `xr.enabled` is false; nothing is allocated until entry.
            this.initializeXR();

            // Watch for browser/canvas resize events
            window.addEventListener("resize", this.resizeHandler);
            this.#refitOnResize ??= this.engine.onResizeObservable.add(() => {
                if (
                    this.styles.config.behavior.camera.refitOnResize &&
                    !this.#cameraPlaced &&
                    this.updateManager.zoomToFitCompleted
                ) {
                    this.autoFrame();
                }
            });
            // A label drawn while its web font loaded shows the fallback face until it is rebuilt.
            this.#unwatchFonts ??= watchFontLoads(this.scene, (families) => {
                this.refreshFonts(families);
            });
            this.#unwatchOverview ??= watchOverview(
                this.scene,
                () => this.renderManager.graphRoot,
                () => writableLane(this.dataManager),
                () => {
                    this.eventManager.emit("overview-changed", {});
                },
            );

            this.initialized = true;
        } catch (error) {
            // Emit error event for user handling
            this.eventManager.emitGraphError(this, error instanceof Error ? error : new Error(String(error)), "init", {
                component: "Graph",
            });

            // Clean up any partially initialized resources
            this.cleanup();

            // A coded failure (a renderer or WebGPU refusal) keeps its code, details and stack.
            throw GraphtyError.wrap(error, { code: "E_INTERNAL", source: "view" });
        }
    }

    /**
     * Update method - kept for backward compatibility
     * All update logic is now handled by UpdateManager
     * @param frameMs - How long the previous frame took, which sets how many layout steps this
     *     frame owes; see `UpdateManager.update`. Omitted, the frame takes one step.
     */
    update(frameMs = 0): void {
        // Start frame profiling (tracks operations for blocking detection)
        this.statsManager.startFrameProfiling();

        this.statsManager.measure("Graph.update", () => {
            this.statsManager.measure("Graph.updateManager", () => {
                this.#notingAppliedPaint(() => {
                    this.updateManager.update(frameMs);
                });
            });

            // The map follows the layout's frame and its `map` option; nothing happens unless one changed.
            const frame = this.#geoFrame();
            this.basemapManager.sync(frame, this.#mapOption());
            if (frame !== this.#followedFrame) {
                // A map swapped for one on the other surface (an undo of flat to globe) is framed
                // again: the camera stood for a globe many times the flat map's size, or the reverse.
                if (frame !== null && this.#followedFrame !== null && frame.surface !== this.#followedFrame.surface) {
                    this.updateManager.enableZoomToFit();
                }

                this.#followedFrame = frame;
                viewLog.info("map frame", frameFacts(frame));
                this.#followFrame(frame);
                this.#hideOffMap(frame);
            }

            this.#drawOverMap(frame);

            this.statsManager.measure("Graph.settlementCheck", () => {
                // Only process settlement events if there are nodes - an empty graph
                // has nothing to settle, so we shouldn't emit events or log
                if (this.dataManager.nodes.size > 0) {
                    // Check if layout has settled. Not while a graph write is queued behind the
                    // one drawn now: the layout would settle on part of one step -- the nodes of a
                    // `nodeData` and `edgeData` pair, without the edges -- and run again once the
                    // rest lands, so whether it settled once or twice hung on where a frame fell
                    // (issue #8901). It settles once, over all of it.
                    if (
                        this.layoutManager.isSettled &&
                        this.layoutManager.running &&
                        !this.layoutManager.graphWritesWaiting()
                    ) {
                        this.eventManager.emitGraphSettled(this);
                        this.layoutManager.running = false;

                        // Only zoom to fit on FIRST settlement after data load.
                        // Subsequent settlements (e.g., after node selection/style change)
                        // should NOT trigger zoom to fit - the user's camera position should be preserved.
                        if (!this.initialCameraStateCaptured) {
                            this.initialCameraStateCaptured = true;
                            // Force a final zoom to fit after layout has truly settled, unless the
                            // camera was placed since the load asked for framing: that placement
                            // is the answer, and a slow machine settles after it as often as before.
                            // The camera `resetCamera()` returns to is the one this framing lands
                            // on, recorded when it lands; with no framing asked for, it is this one.
                            const framing = !this.#cameraPlaced && this.autoFrame();
                            this.#initialCameraStateOwed = framing;
                            if (!framing) {
                                this.initialCameraState = this.getCameraState();
                            }
                        }
                    }

                    this.startOwedLabelAnimations();

                    this.reportSettlementChange();
                }

                this.layoutManager.checkMotion();
            });
        });

        // End frame profiling (correlates operations with inter-frame time)
        this.statsManager.endFrameProfiling();
    }

    /**
     * Report performance when the layout goes from unsettled to settled, and start a new layout
     * session when it goes back.
     */
    private reportSettlementChange(): void {
        if (this.layoutManager.isSettled && !this.wasSettled) {
            this.wasSettled = true;
            // End layout session tracking
            this.statsManager.endLayoutSession();
            const snapshot = this.statsManager.getSnapshot();
            graphLogger.debug("Layout settled", {
                updateCalls: snapshot.cpu.find((m) => m.label === "Graph.update")?.count ?? 0,
            });
            this.statsManager.reportDetailed();
            // Reset measurements after reporting so next settlement shows fresh data
            this.statsManager.resetMeasurements();
        } else if (!this.layoutManager.isSettled && this.wasSettled) {
            // Reset when layout becomes unsettled (so we can report next settlement)
            this.wasSettled = false;
            // Restart layout session tracking
            this.statsManager.startLayoutSession();
            graphLogger.debug("Layout became unsettled, will report on next settlement");
        }
    }

    /**
     * Start the label animations the built labels owe, on the first frame that finds the layout at
     * rest -- settled, or never running -- and no style paint still to draw. A load's labels are
     * built from that paint, and a pass not drawn yet (a slow machine settles a `fixed` layout
     * first) would leave some unbuilt, start the rest early, and then start them again. See
     * `oweLabelAnimations`.
     */
    private startOwedLabelAnimations(): void {
        const painter = this.getStylePainter();
        if (
            !this.layoutManager.running &&
            !this.layoutManager.building &&
            !painter.hasPending &&
            !painter.isPainting &&
            payLabelAnimations(this.scene)
        ) {
            this.dataManager.startLabelAnimations();
        }
    }

    /**
     * Whether the algorithms in the configuration's `data.algorithms` run once data has loaded.
     * A project setting: setting it is one step, which undo takes back.
     * @returns The setting.
     */
    get runAlgorithmsOnLoad(): boolean {
        return this.session.config.runAlgorithmsOnLoad;
    }

    /**
     * Set whether the on-load algorithms run.
     * @param value - The setting.
     */
    set runAlgorithmsOnLoad(value: boolean) {
        this.setProjectConfig({ runAlgorithmsOnLoad: value });
    }

    /**
     * Set what the graph is drawn against: a flat color, or a photo-dome skybox.
     *
     * A project setting: one step, which undo takes back. The color reaches the scene's clear
     * color and a skybox builds a `PhotoDome` around the graph, announcing `skybox-loaded` once
     * its texture has arrived; the scene never holds more than one dome. A later read of
     * `styles.config.graph.background` sees the value, parsed.
     * @param background - A color (`{backgroundType: "color", color}`) or a skybox
     *     (`{backgroundType: "skybox", data}`), where `data` is an image URL or a base64 PNG;
     *     either may carry a `shader` (`{ id, params }`) drawn over it.
     * @throws A Zod error when the value is not a background; nothing is changed then.
     */
    setBackground(background: GraphBackgroundConfig): void {
        // Checked here so the throw reaches the caller, rather than a rejection nobody awaits.
        GraphBackground.parse(background);
        this.setProjectConfig({ background });
    }

    /**
     * What the map under a geographic layout is doing: its source, whether it is loading, drawn or
     * fell back to the bundled world image, and the credits that must be shown with it.
     * @returns The status; `state` is `off` while no geographic layout is active.
     * @since 3.31.0
     */
    get basemapStatus(): BasemapStatus {
        // Follow the layout's frame first: a frame published since the last frame drawn is a map
        // still to draw, which is loading, not the old map's ready.
        this.basemapManager.sync(this.#geoFrame(), this.#mapOption());
        return this.basemapManager.status;
    }

    /** See {@link setGlobeLook}. */
    #globeLook: GlobeLook = Object.freeze({});

    /**
     * How the globe under the `location-map` layout looks beyond its map; see {@link setGlobeLook}.
     * @returns The look.
     * @since 3.31.0
     */
    getGlobeLook(): GlobeLook {
        return this.#globeLook;
    }

    /**
     * Set how the globe under the `location-map` layout looks beyond its map: a glow of air around
     * its rim, a sun lighting one side, and a color the canvas is cleared to while it is drawn.
     * Every part is off unless set. A view setting, not saved with the project; it takes effect at
     * once on a globe drawn now, and on every globe drawn after.
     * @param look - The look; a part left out is off.
     * @since 3.31.0
     */
    setGlobeLook(look: GlobeLook): void {
        this.#globeLook = Object.freeze({ ...look });
        this.basemapManager.globeLook = this.#globeLook;
        this.#lookOfFrame(this.#geoFrame());
    }

    /**
     * The background the globe's look asks for while a globe is drawn, else the graph's own.
     * @param frame - The frame now active, or null.
     */
    #lookOfFrame(frame: LocationMapFrame | null): void {
        const color = this.#globeLook.background ?? null;
        this.renderManager.backgroundOverride = frame?.surface === "globe" ? color : null;
    }

    /**
     * Set what a selected node looks like: its halo's color, how far it stands out past the
     * node, and how solid it is.
     *
     * MERGED, NOT REPLACED: naming the color leaves the scale and the opacity where they were.
     * A project setting: one step, which undo takes back. It takes effect on a selection that is
     * already on screen as well as on the next one.
     *
     * THE HALO IS NOT A STYLE LAYER, deliberately. A selection is what a person is pointing at
     * rather than a property of the data, so it is drawn by the renderer from the selection mask
     * and its appearance is configuration. See `GraphStyle`'s own note for why a layer would be
     * the wrong shape.
     * @param selection - The fields to change. Anything omitted keeps its current value.
     * @throws A Zod error when a value is outside what the schema allows -- a scale that is not
     *     positive, an opacity outside `[0, 1]`, a color the element cannot read.
     */
    setSelectionStyle(selection: GraphSelectionStyleInput): void {
        const current = dispatcherOf(this.session).state.config.get("selectionStyle") as
            GraphSelectionStyleInput | undefined;
        const merged = { ...current, ...selection };

        GraphSelectionStyleOpts.parse(merged);
        this.setProjectConfig({ selectionStyle: merged });
    }

    /**
     * Set how the element drives the layout.
     *
     * MERGED, NOT REPLACED, and one level deep on purpose: a caller naming `layout.preSteps`
     * means that field and not "reset every other pacing setting to its default", which is what
     * parsing a partial document against a schema of defaults would do.
     *
     * `layout.preSteps`, `layout.stepMultiplier` and `layout.minDelta` are project settings:
     * setting any of them is one step, which undo takes back. The rest -- label declutter, pin on
     * drag, the throughput settings, the fetchers -- are preferences of this view, and undo does
     * not touch them.
     *
     * The settings take effect on the next layout the element runs. `preSteps` is read when a
     * layout starts, so setting it after a graph has already settled changes nothing that is
     * already on screen. `labels.declutter` is the exception: it takes effect on the next frame.
     * @param behavior - The fields to change. Anything omitted keeps its current value.
     * @throws A Zod error when a value is outside what the schema allows; nothing is changed then.
     */
    setLayoutBehavior(behavior: GraphBehaviorConfig): void {
        const layout: Readonly<Record<string, unknown>> = behavior.layout ?? {};
        const project = Object.fromEntries(Object.entries(layout).filter(([key]) => PROJECT_LAYOUT_KEYS.has(key)));
        // `layout.type` names the layout, whose one home is the `layout` slice.
        const { type } = layout;
        const current = this.viewSettings.behavior;
        const view: GraphBehaviorConfig = {
            ...current,
            ...behavior,
            layout: {
                ...current.layout,
                ...Object.fromEntries(
                    Object.entries(layout).filter(([key]) => !PROJECT_LAYOUT_KEYS.has(key) && key !== "type"),
                ),
            },
            node: { ...current.node, ...behavior.node },
            labels: { ...current.labels, ...behavior.labels },
            rendering: { ...current.rendering, ...behavior.rendering },
            camera: { ...current.camera, ...behavior.camera },
            expand: { ...current.expand, ...behavior.expand },
        };

        // Checked whole, the project half over the settings in force, before anything is written.
        const parsed = GraphBehaviorOpts.parse({
            ...view,
            layout: { ...view.layout, ...this.session.config.layoutBehavior, ...project },
        });

        const insetsBefore = JSON.stringify(this.styles.config.behavior.camera.fitInsets);
        this.writeViewSettings((settings) => {
            settings.behavior = view;
        });
        if (NodeEffects.outlineWidthOf(this.scene, undefined) !== (parsed.node.outlineWidth ?? 1)) {
            NodeEffects.setOutlineWidth(this.scene, parsed.node.outlineWidth);
            // A ring the shader batch draws packs the width when painted, so it is painted again.
            NodeShaderDrawing.peek(this.scene)?.outlineWidthChanged();
        }

        // A label declutter switched on or off changes the picture without moving anything.
        this.renderManager.requestFrame();
        // `layout.visibleOnly` switched lays the graph out again over what it now covers.
        this.followShown();

        // New fit insets frame the graph again inside what they leave.
        if (JSON.stringify(this.styles.config.behavior.camera.fitInsets) !== insetsBefore) {
            this.zoomToFit();
        }

        // ON-DEMAND EXPANSION IS SWITCHED ON HERE, and it is the only place it can be. The two
        // fetchers are declared in the behavior schema, so a consumer sets them the same way
        // they set the pacing settings -- and `NodeBehavior` reads them off this object's own
        // fields. Nothing used to carry them across, so the setting parsed, was stored, and was
        // never read: double-clicking a node did nothing, in every version that published the
        // property.
        this.fetchNodes = parsed.fetchNodes as FetchNodesFn | undefined;
        this.fetchEdges = parsed.fetchEdges as FetchEdgesFn | undefined;
        this.fetchNeighborEdges = parsed.fetchNeighborEdges as FetchNeighborEdgesFn | undefined;

        if (typeof type === "string") {
            // The settings and the layout it names are one step.
            const setLayout = { op: "layout.set", id: layoutIdForEngine(type) ?? type, engine: type } as const;
            const command: BatchCommand | typeof setLayout =
                Object.keys(project).length > 0
                    ? {
                          op: "batch",
                          label: "Changed the layout behavior",
                          fact: { code: "layout.behavior", params: { layout: setLayout.id } },
                          steps: [{ op: "config.set", values: { layoutBehavior: project } }, setLayout],
                      }
                    : setLayout;
            dispatcherOf(this.session)
                .dispatch(command)
                .catch((error: unknown) => {
                    if (!isAbort(error)) {
                        graphLogger.error("A layout behavior was refused and nothing was changed.", asError(error));
                    }
                });
        } else if (Object.keys(project).length > 0) {
            this.setProjectConfig({ layoutBehavior: project });
        }
    }

    /**
     * How many node labels this graph is drawing, and why the rest are not, as of the last frame
     * that decided it. All zeros before a label is drawn. Reading it never forces a frame.
     * @returns The counts.
     */
    get nodeLabelCounts(): NodeLabelCounts {
        const declutter: unknown = (this.scene.metadata as GraphSceneMetadata | null)?.labelDeclutter;
        return declutter instanceof LabelDeclutter ? declutter.counts : NO_NODE_LABELS;
    }

    /**
     * How many edge texts (labels and end captions) this graph is drawing, and why the rest are
     * not, as of the last frame that decided it. All zeros before one is drawn.
     * @returns The counts.
     */
    get edgeLabelCounts(): EdgeLabelCounts {
        const declutter: unknown = (this.scene.metadata as GraphSceneMetadata | null)?.labelDeclutter;
        return declutter instanceof LabelDeclutter ? declutter.edgeCounts : NO_EDGE_LABELS;
    }

    /**
     * One node's label as the last frame drew it: its words and whether it is on screen.
     *
     * READ FROM THE LABEL ITSELF, never worked out again: the text is the runs the label renderer
     * parsed and paints, and `drawn` is the two switches that take a label off screen -- the
     * visibility mask's `setEnabled` and the declutter pass's `isVisible`. So this can never say
     * something the picture does not show.
     * @param nodeId - The node.
     * @returns The label, or undefined when there is no such node or it draws no label.
     */
    labelOf(nodeId: string | number): NodeLabel | undefined {
        const label = this.dataManager.getNode(nodeId)?.label;
        const mesh = label?.labelMesh;
        if (!label || !mesh || mesh.isDisposed()) {
            return undefined;
        }

        const drawn = mesh.isEnabled() && mesh.isVisible;
        const closeRect = drawn && mesh.drawn !== null ? closeRectOnScreen(mesh.drawn) : undefined;
        return {
            text: label.textRuns.map((line) => line.map((run) => run.text).join("")).join("\n"),
            drawn,
            ...(closeRect !== undefined && { closeRect }),
        };
    }

    /**
     * The layout behavior: the view preferences somebody set on this graph, and the pacing
     * settings saved with the project (`preSteps`, `stepMultiplier`, `minDelta`) as they are in
     * effect. Those three always read their value, so assigning one its default reads back even
     * though it records no step.
     * @returns The behavior settings.
     */
    getLayoutBehavior(): GraphBehaviorConfig | undefined {
        const project = this.session.config.layoutBehavior;
        const merged: Record<string, unknown> = {
            ...this.viewSettings.behavior,
            layout: { ...this.viewSettings.behavior.layout, ...project },
        };
        // Only what was set: no empty groups, so an untouched graph reads undefined.
        const set = Object.fromEntries(
            Object.entries(merged).filter(
                ([, value]) =>
                    value !== undefined && (typeof value !== "object" || Object.keys(value as object).length > 0),
            ),
        );

        return Object.keys(set).length > 0 ? set : undefined;
    }

    /**
     * Change project settings as one step, reporting a refusal rather than leaving it unhandled:
     * the doors that call this hand their caller no promise.
     * @param values - The settings.
     */
    private setProjectConfig(values: ProjectConfigPatch): void {
        this.session.config.set(values).catch((error: unknown) => {
            graphLogger.error("A setting was refused and nothing was changed.", asError(error));
        });
    }

    /**
     * Write the view settings, so the frozen configuration is rebuilt on its next read.
     * @param write - Changes the settings.
     */
    private writeViewSettings(write: (settings: ViewSettings) => void): void {
        write(this.viewSettings);
        this.viewVersion++;
    }

    /**
     * The session's dispatcher, looked up once (see `#dispatcher`).
     * @returns The dispatcher.
     */
    private dispatcher(): Dispatcher {
        this.#dispatcher ??= dispatcherOf(this.session);
        return this.#dispatcher;
    }

    /**
     * The configuration document `styles.config` reads: frozen, merged from the project settings
     * and the view settings, and rebuilt only when one of them has changed since the last read,
     * so two reads with no change between them return the same object.
     * @returns The document.
     */
    private configDocument(): StyleSchemaV1 {
        // The data manager reads the document while this graph is still building its session;
        // every project setting is at its default then.
        const session = this.session as ElementSession | undefined;
        if (session === undefined) {
            return this.mergeConfig(DEFAULT_PROJECT, DEFAULT_LAYOUT);
        }

        const dispatcher = this.dispatcher();
        const writes = dispatcher.lane.writes("config");
        const layout = dispatcher.lane.writes("layout");
        let cache = this.configCache;
        if (cache?.writes !== writes || cache.layout !== layout || cache.view !== this.viewVersion) {
            cache = {
                writes,
                layout,
                view: this.viewVersion,
                value: this.mergeConfig(session.config, dispatcher.state.layout ?? DEFAULT_LAYOUT),
            };
            this.configCache = cache;
        }

        return cache.value;
    }

    /**
     * Merge project settings, the layout and the view settings into one frozen configuration
     * document. `graph.viewMode` and the deprecated `graph.twoD` are computed from the layout's
     * dimension, and from the immersive session the view is in; they are stored nowhere.
     * @param project - The project settings.
     * @param layout - The `layout` slice.
     * @returns The document.
     */
    private mergeConfig(project: ProjectConfig, layout: LayoutChoice): StyleSchemaV1 {
        const { graph, behavior } = this.viewSettings;

        return deepFreeze({
            ...BASE_DOCUMENT,
            graph: {
                ...BASE_DOCUMENT.graph,
                ...(graph.startingCameraDistance === undefined
                    ? {}
                    : { startingCameraDistance: graph.startingCameraDistance }),
                viewMode: graph.immersive ?? layout.dimension,
                twoD: layout.dimension === "2d",
                background: project.background,
                selection: project.selectionStyle,
                ...(project.startingRows ? { startingRows: true } : {}),
                ...(project.layoutTransition === undefined ? {} : { layoutTransition: project.layoutTransition }),
            },
            data: project.data,
            behavior: GraphBehaviorOpts.parse({
                ...behavior,
                layout: { ...behavior.layout, ...project.layoutBehavior },
            }),
        });
    }

    /**
     * Adds graph data from a registered data source, as one undoable step.
     *
     * The load takes its turn on the operation queue behind the loads and layouts asked for
     * before it, and is added to what the graph holds unless it replaces it. It paints what it
     * loaded before the promise settles: the pass that follows its last chunk repaints the graph
     * from the style stack, so a graph loaded this way is painted exactly as one built from
     * records is. A load that fails part way records nothing and takes back the rows that did
     * arrive, so a replacing load that fails leaves the graph it would have replaced.
     *
     * EVERY LOAD HAS AN ID. The promise resolves to it, and every event about this load --
     * `data-loading-progress`, `data-loading-complete`, `data-loading-error`, `data-loaded` and
     * the `error` beside a failure -- carries it as `loadId`, so a consumer that started two loads
     * can tell whose report is whose.
     * @param type - Type/name of the registered data source
     * @param opts - Options to pass to the data source
     * @param options - How to load
     * @param options.replace - Replace the graph with what the source holds, but only once all of
     *     it has parsed: a malformed or empty source rejects and leaves the graph as it was
     * @param options.signal - Cancels the load: it rejects with the signal's reason (an
     *     `AbortError` by default) and adds nothing, leaving the graph as it was
     * @returns Promise that resolves to the load's id when data is loaded
     */
    async addDataFromSource(
        type: string,
        opts: object = {},
        options?: { replace?: boolean; signal?: AbortSignal },
    ): Promise<{ loadId: number }> {
        return this.loadReserved(type, opts, this.reserveLoad(options?.replace, options?.signal));
    }

    /**
     * Give a load its id and its place in line, synchronously, at the moment it was asked for.
     *
     * `loadFromFile` and `loadFromUrl` read before they load, so taking the place when the read
     * finished would let an earlier, slower read overtake a later load. Ids rise in call order.
     *
     * The place is also one in the session's load line, which `session.data`'s loads share, so a
     * load dispatches only once every load asked for before it, through either door, has (issue
     * #3382). A replacing load supersedes this graph's earlier loads, which will never dispatch,
     * so it takes their places in the line at once rather than waiting for their reads.
     * @param replace - Whether the load replaces the graph
     * @param signal - Cancels the load
     * @returns The reservation to hand to `loadReserved`, which gives the place up
     */
    private reserveLoad(replace = false, signal?: AbortSignal): Reservation {
        signal?.throwIfAborted();
        if (replace) {
            for (const superseded of this.turns) {
                superseded.leave();
            }
            this.turns.clear();
        }
        const turn = loadLineOf(dispatcherOf(this.session)).join();
        this.turns.add(turn);
        return {
            loadId: ++this.loadCount,
            generation: this.dataManager.beginLoad(replace),
            replace,
            turn,
            ...(signal === undefined ? {} : { signal }),
        };
    }

    /**
     * Give up a load's place in line: it dispatched, or it failed before it could.
     * @param load - The reservation
     */
    private leaveLine(load: Reservation): void {
        load.turn.leave();
        this.turns.delete(load.turn);
    }

    /**
     * Run a load whose place `reserveLoad` already took.
     * @param type - Type/name of the registered data source
     * @param opts - Options to pass to the data source
     * @param load - The reservation
     * @param load.loadId - The load's id
     * @param load.generation - The load's place in line
     * @param load.replace - Whether the load replaces the graph
     * @param load.turn - Its place in the session's load line
     * @param load.signal - Cancels the load
     * @param pair - What a pair load adds; set only for the call that made it, so a door that reads
     *     first passes what it found before its first await
     * @returns The load's id
     */
    private async loadReserved(
        type: string,
        opts: object,
        load: Reservation,
        pair = pairImports.get(this),
    ): Promise<{ loadId: number }> {
        const { turn, ...place } = load;
        const { coalesce, setup } = pair ?? {};
        const extras = pair === undefined ? {} : { coalesce, setup };
        try {
            // Waited for only when an earlier load still reads, so one with nothing ahead of it
            // dispatches before this call returns, as it did before the line existed.
            // `source:loaded` for what it added, as `session.data`'s own loads publish it.
            await turn.take(() =>
                sessionDataOf(this.session).announcing(place.replace ? "replace" : "merge", () =>
                    this.dataManager.addDataFromSource(type, opts, { ...place, ...extras }),
                ),
            );
        } finally {
            this.leaveLine(load);
        }
        return { loadId: load.loadId };
    }

    /**
     * Load graph data from a File object with auto-format detection
     * @param file - File object from file input
     * @param options - Loading options
     * @returns Promise that resolves to the load's id when data is loaded
     */
    async loadFromFile(file: File, options?: FileLoadOptions): Promise<{ loadId: number }> {
        const load = this.reserveLoad(options?.replace, options?.signal);
        try {
            const { detectFormat } = await import("./data/format-detection.js");

            // Detect format if not explicitly provided
            let format = options?.format;

            if (!format) {
                // Read first 2KB for format detection
                const sample = sampleOf(new Uint8Array(await file.slice(0, 4096).arrayBuffer()));
                this.dataManager.throwIfSuperseded(load.generation, file.name);
                options?.signal?.throwIfAborted();
                const detected = detectFormat(file.name, sample);

                if (!detected) {
                    throw undetectedFormat(file.name, 'loadFromFile(file, { format: "graphml" })');
                }

                format = detected;
            }

            // The whole file, as bytes: the importer decodes it (a byte-order mark, an XML encoding
            // declaration), and a binary format such as a zip would not survive a text read.
            const content = new Uint8Array(await file.arrayBuffer());
            options?.signal?.throwIfAborted();

            // Load using appropriate DataSource
            const { replace: _replace, signal: _signal, ...sourceOptions } = options ?? {};
            return await this.loadReserved(
                format,
                {
                    data: content,
                    filename: file.name,
                    size: file.size,
                    ...sourceOptions,
                },
                load,
            );
        } finally {
            // A read that failed gives up its place, so the loads behind it are not held back.
            this.leaveLine(load);
        }
    }

    /**
     * Load graph data from a URL with auto-format detection
     * @remarks
     * This method attempts to detect the format from the URL extension first.
     * If the extension is not recognized (e.g., `.txt`), it fetches the content
     * and uses content-based detection. The content is then passed directly to
     * the data source to avoid a double-fetch.
     * @param url - URL to fetch graph data from
     * @param options - Loading options
     * @returns Promise that resolves to the load's id when data is loaded
     * @example
     * ```typescript
     * // Auto-detect format from extension
     * await graph.loadFromUrl("https://example.com/data.graphml");
     *
     * // Auto-detect from content when extension doesn't match
     * await graph.loadFromUrl("https://example.com/data.txt");
     *
     * // Explicitly specify format
     * await graph.loadFromUrl("https://example.com/data.txt", { format: "graphml" });
     * ```
     */
    async loadFromUrl(url: string, options?: FileLoadOptions): Promise<{ loadId: number }> {
        const load = this.reserveLoad(options?.replace, options?.signal);
        const pair = pairImports.get(this);
        try {
            const { format, fetchedContent } = options?.format
                ? { format: options.format, fetchedContent: undefined }
                : await this.urlFormat(url, load.generation, options?.signal).catch((error: unknown) => {
                      pair?.readFailed(error);
                      throw error;
                  });

            // Merge graph config with explicit options (explicit options take precedence)
            // A key is only carried when there is something to say. `edgeSource: undefined` would
            // reach the load as a declared-and-empty override and turn the probe off for a file that
            // named nothing, which is the failure this release exists to remove.
            // The configured id path rides along only when it says something: the schema's default
            // "id" would turn off the JSON reader's own-shape reading (Cytoscape.js, graphology,
            // vis, JGF and node-link documents) and load nothing, as loadFromFile never did.
            const configured = this.styles.config.data.knownFields;
            const edgeSource = options?.edgeSource ?? configured.edgeSrcIdPath;
            const edgeTarget = options?.edgeTarget ?? configured.edgeDstIdPath;
            const nodeIdPath =
                options?.nodeIdPath ?? (configured.nodeIdPath === "id" ? undefined : configured.nodeIdPath);
            const { graphIndex, graphName, styles, styleOptions } = options ?? {};
            const mergedOptions = {
                ...presentOnly({
                    nodeIdPath,
                    edgeSource,
                    edgeTarget,
                    graphIndex,
                    graphName,
                    layout: options?.layout,
                    pins: options?.pins,
                    styles,
                    styleOptions,
                }),
            };

            // If we already fetched content for detection, pass it as data to avoid double-fetch
            // Otherwise pass URL and let DataSource handle the fetch
            if (fetchedContent !== undefined) {
                return await this.loadReserved(format, { data: fetchedContent, ...mergedOptions }, load, pair);
            }

            return await this.loadReserved(format, { url, ...mergedOptions }, load, pair);
        } finally {
            this.leaveLine(load);
        }
    }

    /**
     * The format of a file at a URL: from its extension, else from its content, which is fetched for it.
     * @param url - The URL
     * @param generation - The load's generation, to stop when another load superseded it
     * @param signal - Cancels the fetch
     * @returns The format, and the content when it was fetched
     */
    private async urlFormat(
        url: string,
        generation: number,
        signal?: AbortSignal,
    ): Promise<{ format: string; fetchedContent: Uint8Array | undefined }> {
        const { detectFormat } = await import("./data/format-detection.js");
        // First try extension-based detection (no fetch needed)
        const detectedFromExtension = detectFormat(url, "");
        if (detectedFromExtension) {
            return { format: detectedFromExtension, fetchedContent: undefined };
        }

        // Extension didn't match - fetch content for detection
        // Bytes, decoded by the importer: see loadFromFile.
        const fetchedContent = await fetchBytes(url, signal);
        this.dataManager.throwIfSuperseded(generation, url);
        const detectedFromContent = detectFormat(url, sampleOf(fetchedContent));
        if (!detectedFromContent) {
            throw undetectedFormat(url, 'loadFromUrl(url, { format: "graphml" })');
        }

        return { format: detectedFromContent, fetchedContent };
    }

    /**
     * Add a single node to the graph.
     * @param node - Node data object to add
     * @param idPath - Key to use for node ID (default: "id")
     * @param options - Queue options for operation ordering
     */
    async addNode(node: AdHocData, idPath?: string, options?: QueueableOptions): Promise<void> {
        await this.addNodes([node], idPath, options);
    }

    /**
     * Add nodes to the graph incrementally.
     * @remarks
     * This method ADDS nodes to the existing graph without removing existing nodes.
     * For complete replacement, use the `nodeData` property on the web component instead.
     *
     * Nodes are added to the current layout and will animate into position if
     * a force-directed layout is active.
     * @param nodes - Array of node data objects to add
     * @param idPath - Key to use for node IDs (default: "id")
     * @param options - Queue options for operation ordering
     * @returns Promise that resolves when nodes are added
     * @since 1.0.0
     * @see {@link addEdges} for adding edges
     * @see {@link https://graphty.app/storybook/graphty-element/?path=/story/data--basic | Data Loading Examples}
     * @example
     * ```typescript
     * // Add nodes with default ID field
     * await graph.addNodes([
     *   { id: 'node-1', label: 'First Node', category: 'A' },
     *   { id: 'node-2', label: 'Second Node', category: 'B' }
     * ]);
     *
     * // Add nodes with custom ID field
     * await graph.addNodes(
     *   [{ nodeId: 'n1', name: 'Node One' }],
     *   'nodeId'
     * );
     *
     * // Wait for layout to settle after adding
     * await graph.addNodes(newNodes);
     * await graph.waitForSettled();
     * graph.zoomToFit();
     * ```
     */
    async addNodes(
        nodes: Record<string | number, unknown>[],
        idPath?: string,
        options?: QueueableOptions,
    ): Promise<void> {
        await this.applyData(
            { kind: "add-nodes", records: nodes, ...(idPath === undefined ? {} : { idPath }) },
            options,
        );
    }

    /**
     * Add a single edge to the graph.
     * @param edge - Edge data object to add
     * @param options - The endpoint expressions, the repeat policy, and queue ordering
     */
    async addEdge(edge: AdHocData, options?: AddEdgesOptions & QueueableOptions): Promise<void> {
        await this.addEdges([edge], options);
    }

    /**
     * Add edges to the graph incrementally.
     * @remarks
     * This method ADDS edges to the existing graph without removing existing edges.
     * Source and target nodes should exist before adding edges, otherwise the edges
     * will reference non-existent nodes.
     *
     * Edges connect nodes and can optionally store additional data accessible
     * via `edge.data`.
     * @param edges - Array of edge data objects to add
     * @param options - The endpoint expressions, the repeat policy, and queue ordering. With no
     *     `source` and `target` named, the element reads `source`/`target`, then `src`/`dst`, then
     *     `from`/`to`, deciding once for the whole batch and throwing
     *     `E_EDGE_ENDPOINTS_UNRESOLVED` when none of them answers
     * @returns Promise that resolves when edges are added
     * @since 1.0.0
     * @see {@link addNodes} for adding nodes first
     * @see {@link https://graphty.app/storybook/graphty-element/?path=/story/data--basic | Data Loading Examples}
     * @example
     * ```typescript
     * // Add edges with default source/target fields
     * await graph.addEdges([
     *   { source: 'node-1', target: 'node-2', weight: 1.5 },
     *   { source: 'node-2', target: 'node-3', weight: 2.0 }
     * ]);
     *
     * // Add edges naming the endpoint fields explicitly
     * await graph.addEdges(
     *   [{ start: 'a', end: 'b', label: 'connects' }],
     *   { source: 'start', target: 'end' }
     * );
     *
     * // Add nodes and edges together
     * await graph.addNodes([{id: 'a'}, {id: 'b'}]);
     * await graph.addEdges([{source: 'a', target: 'b'}]);
     * ```
     */
    async addEdges(
        edges: Record<string | number, unknown>[],
        options?: AddEdgesOptions & QueueableOptions,
    ): Promise<void> {
        await this.applyData(
            {
                kind: "add-edges",
                records: edges,
                ...(options?.source === undefined ? {} : { source: options.source }),
                ...(options?.target === undefined ? {} : { target: options.target }),
                ...(options?.repeated === undefined ? {} : { repeated: options.repeated }),
            },
            options,
        );
    }

    /**
     * Replace every edge in the graph with a new set.
     *
     * This is what the `edge-data` property does, and it has to REPLACE rather than append. Under
     * the repeat policy's `keep` default, an additive setter would double every edge already
     * present each time a host re-assigned the property -- and a host that re-renders on state
     * change re-assigns it constantly. The old drop guard was silently doing this job; deleting the
     * guard without this would have turned "assign the same edges twice" into "hold them twice".
     *
     * A set past the render ceiling is refused with `E_TOO_LARGE` before an edge is removed, so
     * the graph keeps the edges it had.
     * @param edges - the edges the graph should hold afterwards
     * @param options - The endpoint expressions, the repeat policy, and queue ordering
     * @returns Promise that resolves once the graph holds exactly these edges
     */
    async setEdges(
        edges: Record<string | number, unknown>[],
        options?: AddEdgesOptions & QueueableOptions,
    ): Promise<void> {
        await this.replaceRows(
            () => {
                this.dataManager.setEdges(edges, options);
            },
            `Replacing the graph's edges with ${edges.length}`,
            options,
        );
    }

    /**
     * Run a replacement of the graph's nodes or edges in its place in the session's load line,
     * taken when it was asked for (issue #3604): it lands on what a load asked for earlier, still
     * reading, loaded rather than under it, and at once when none is.
     * @param replace - The data manager's replacement.
     * @param description - What the operation queue calls it.
     * @param options - Queue options.
     * @returns Once the replacement has landed (and, on the queue, is drawn).
     */
    private async replaceRows(replace: () => void, description: string, options?: QueueableOptions): Promise<void> {
        const line = loadLineOf(dispatcherOf(this.session));
        const turn = line.join(undefined, "edit");
        const inTurn = (): void => {
            line.within(turn, replace);
        };
        try {
            if (options?.skipQueue) {
                inTurn();
            } else {
                await this.operationQueue.queueOperationAsync(
                    "data-add",
                    (context) => {
                        if (context.signal.aborted) {
                            throw new Error("Operation canceled");
                        }

                        inTurn();
                    },
                    { description, ...options },
                );
            }

            await dataManagerInternals.lastEdit(this.dataManager);
        } finally {
            turn.leave();
        }

        if (!options?.skipQueue) {
            // Settled once the pass that derives the replacement has drawn and painted it.
            await dispatcherOf(this.session).lane.settled();
        }
    }

    /**
     * Replace every node in the graph with a new set, as one undoable step.
     *
     * What the `node-data` property does, and the node half of {@link setEdges}. A node whose id is
     * not in the new set is removed the way {@link removeNodes} removes one, so the edges attached
     * to it go too. A node whose id IS in the new set keeps its object and its position, and its
     * data becomes the record it was just given, so a style reading a changed field repaints. A set past the render ceiling is refused with `E_TOO_LARGE` before a node
     * is removed, so the graph keeps the nodes it had.
     * @param nodes - the nodes the graph should hold afterwards
     * @param idPath - Key to use for node IDs (default: the configured node id path)
     * @param options - Queue options for operation ordering
     * @returns Promise that resolves once the graph holds exactly these nodes
     * @since 2.3.0
     */
    async setNodes(
        nodes: Record<string | number, unknown>[],
        idPath?: string,
        options?: QueueableOptions,
    ): Promise<void> {
        await this.replaceRows(
            () => {
                this.dataManager.setNodes(nodes, idPath);
            },
            `Replacing the graph's nodes with ${nodes.length}`,
            options,
        );
    }

    /**
     * Set the layout algorithm and configuration.
     * @remarks
     * Available layouts:
     * - `ngraph`: Force-directed (3D optimized, recommended for general use)
     * - `d3-force`: Force-directed (2D, web standard)
     * - `circular`: Nodes arranged in a circle
     * - `grid`: Nodes arranged in a grid
     * - `hierarchical`: Tree/DAG layout
     * - `random`: Random positions (useful for testing)
     * - `fixed`: Use pre-defined positions from node data
     *
     * Layout changes are queued and execute in order. The layout will
     * animate nodes from their current positions to new positions.
     * @param type - Layout algorithm name
     * @param opts - Layout-specific configuration options
     * @param options - Options for operation queue behavior, and `scope`: what the layout runs
     *   over (see {@link SetLayoutOptions.scope})
     * @returns Promise that resolves when layout is initialized
     * @throws A `GraphtyError` with `E_UNSUPPORTED` for a scope on a layout that is not scoped.
     * @since 1.0.0
     * @see {@link waitForSettled} to wait for layout completion
     * @see {@link https://graphty.app/storybook/graphty-element/?path=/story/layout-3d--circular | 3D Layout Examples}
     * @see {@link https://graphty.app/storybook/graphty-element/?path=/story/layout-2d--circular | 2D Layout Examples}
     * @example
     * ```typescript
     * // Use force-directed layout with custom settings
     * await graph.setLayout('ngraph', {
     *   springLength: 100,
     *   springCoefficient: 0.0008,
     *   gravity: -1.2,
     *   dim: 3
     * });
     *
     * // Wait for layout to settle then zoom to fit
     * await graph.waitForSettled();
     * graph.zoomToFit();
     *
     * // Switch to circular layout
     * await graph.setLayout('circular', { scale: 2 });
     * ```
     */
    async setLayout(type: string, opts: object = {}, options: SetLayoutOptions = {}): Promise<void> {
        // One undoable step. The engine name maps to the catalog id it serves, and the slice
        // keeps the engine itself, so undo restores the engine that was chosen, with its options.
        // A scope rides in the same step; absent, the one the slice holds is carried over.
        const { scope } = options;
        await this.dispatchSuperseded(
            {
                op: "layout.set",
                id: layoutIdForEngine(type) ?? type,
                engine: type,
                options: { ...(opts as Record<string, unknown>) },
                ...(scope === undefined ? {} : { scope: this.canonicalLayoutScope(scope) }),
            },
            options?.skipQueue === true ? { beside: true } : undefined,
        );
    }

    /**
     * What layouts run over: the scope the running layout was given, carried to the next one.
     * @returns The canonical scope, or undefined when layouts run over the whole graph.
     * @since 2.5.0
     */
    getLayoutScope(): Scope | undefined {
        return dispatcherOf(this.session).state.layout?.scope;
    }

    /**
     * Change what layouts run over, and restart the running layout over it.
     *
     * The scope is carried at once, so a layout set after this call runs over it too. It never
     * refuses a scope that cannot be laid out -- one naming a removed set, or a running layout
     * that is not scoped -- because it is not an explicit `setLayout`: such a scope is inactive,
     * and the layout runs over the whole graph.
     * @param scope - The scope; undefined or `"graph"` for the whole graph, which while
     *     `workingGraph` is on is what is shown: a layout never moves a hidden node.
     * @returns A promise that resolves once the running layout has restarted.
     * @throws A `GraphtyError` with `E_BAD_COMMAND` when the value is not a scope.
     * @since 2.5.0
     */
    async setLayoutScope(scope: ScopeInput | undefined): Promise<void> {
        // One undoable step, written at once so a layout set after this call, or one still waiting
        // for its turn, carries it; the `layout` hook restarts the running layout over it.
        const restarted = dispatcherOf(this.session).dispatch({
            op: "layout.scope",
            scope: scope === undefined ? "graph" : this.canonicalLayoutScope(scope),
        });
        // The restart takes a turn on the queue as well, so whoever waits for the queue waits for
        // it. `layout-update`: a pending `layout-set` is not canceled by it, and one set later
        // cancels only this wait, never the scope, which the slice already carries.
        void this.operationQueue
            .queueOperationAsync(
                "layout-update",
                async () => {
                    await restarted;
                },
                {
                    description: "Changing what the layout runs over",
                },
            )
            .catch(() => undefined);
        await restarted;
    }

    /**
     * A layout scope as the `layout` slice keeps it.
     * @param scope - The scope as given.
     * @returns Its canonical form; `"graph"` for the whole graph.
     * @throws A `GraphtyError` with `E_BAD_COMMAND` when it is not a scope.
     */
    private canonicalLayoutScope(scope: ScopeInput): Scope {
        return scope === "graph" ? "graph" : scopeResolverOfSession(this.session).canonical(scope);
    }

    /**
     * Run a graph algorithm, addressed the 1.10 way.
     * @remarks
     * Algorithms are identified by namespace and type (e.g., `graphty:degree`). What the run
     * produces is published on the run itself and addressed at `results.<runId>.<field>`, which
     * is what a style selector reads; nothing is written onto a node.
     *
     * Available algorithms by category:
     * - **Centrality**: degree, betweenness, closeness, pagerank, eigenvector
     * - **Community**: louvain, label-propagation, leiden
     * - **Components**: connected-components, strongly-connected
     * - **Traversal**: bfs, dfs
     * - **Shortest Path**: dijkstra, bellman-ford
     * - **Spanning Tree**: prim, kruskal
     * - **Flow**: max-flow, min-cut
     * @deprecated Since 2.0. Use {@link Graph.run}, which returns a `Run`: the result is on the
     *   object the call hands back, the work reports progress and can be canceled, and the
     *   result is addressed at `results.<runId>.<field>`. This method still works and is
     *   expressed in terms of `run`, so it produces the same run and the same result; what it
     *   cannot give back is the run object those three things hang off.
     * @param namespace - Algorithm namespace (e.g., "graphty")
     * @param type - Algorithm type (e.g., "degree", "pagerank")
     * @param options - Algorithm options and queue settings
     * @returns Promise that resolves when algorithm completes
     * @since 1.0.0
     * @see {@link Graph.run} for the verb that replaces this one
     * @see {@link applySuggestedStyles} to visualize results
     * @see {@link https://graphty.app/storybook/graphty-element/?path=/story/algorithms-centrality--degree | Centrality Examples}
     * @see {@link https://graphty.app/storybook/graphty-element/?path=/story/algorithms-community--louvain | Community Detection}
     * @example
     * ```typescript
     * // This entry point starts the work and hands nothing back. Everything below reads the
     * // result through the session, which is where a run publishes what it measured.
     * await graph.runAlgorithm('graphty', 'degree');
     *
     * const session = graph.getSession();
     * const [run] = session.runs.list();
     *
     * // What it measured, per node and as a whole
     * console.log(run.result?.node('node-1'));
     * console.log(run.result?.summary().max);
     *
     * // Paint from it. The selector is written by the element, scoped to the elements the run
     * // measured, so a node the run never reached is not painted.
     * await session.styles.encode({ run: run.id, channel: 'node.color' });
     * ```
     */
    async runAlgorithm(namespace: string, type: string, options?: RunAlgorithmOptions): Promise<void> {
        await this.runLegacyAddress(namespace, type, options);
    }

    /**
     * Run an algorithm addressed the 1.10 way, through the 2.0 run machinery where it reaches.
     *
     * Private, and called both by the deprecated public {@link Graph.runAlgorithm} and by the
     * `runAlgorithmsOnLoad` template path, so that the internal caller is not reaching for a
     * method the element is telling consumers to stop using.
     * @param namespace - Algorithm namespace.
     * @param type - Algorithm type, which is the 1.10 registry key.
     * @param options - Algorithm options and queue settings.
     * @param start - Run options for a catalog run, such as `style`; a plugin without a
     *     descriptor has no run to give them to.
     * @param dispatch - Where a catalog run's command goes; the session's own by default.
     */
    private async runLegacyAddress(
        namespace: string,
        type: string,
        options?: RunAlgorithmOptions,
        start?: StartOptions,
        dispatch?: DispatchFunction,
    ): Promise<void> {
        const mapping = namespace === BUILT_IN_ALGORITHM_NAMESPACE ? algorithmByLegacyKey(type) : undefined;

        if (mapping !== undefined) {
            await this.runLegacyAsRun(mapping, namespace, type, options, start, dispatch);

            return;
        }

        /* A PLUGIN THAT PUBLISHED A DESCRIPTOR IS STARTED AS A RUN, exactly as a built-in is.
           That is what declaring one buys: progress, cancellation, a cost estimate before the
           click, a result object with a ranking and a summary and a reading, and the styling the
           element derives from the result's shape. None of it was reachable while the catalog
           was closed, so a plugin could compute something and nothing could ask for it. */
        const registered = registeredAlgorithmByKey(`${namespace}:${type}`) ?? registeredAlgorithmByKey(type);

        if (registered !== undefined) {
            await this.runLegacyAsRun(
                { descriptor: registered.descriptor, params: {} },
                namespace,
                type,
                options,
                start,
                dispatch,
            );

            return;
        }

        // A key nothing in the catalog carries: a plugin registered through `Algorithm.register`
        // that declared no descriptor. It takes the 1.10 path, which addresses the registry
        // directly, and gets none of what a run offers -- which is the trade its author made by
        // not declaring one. It is still one step: `algo.legacy` runs it with a facade of this
        // graph, and what it writes, the doors it calls and the suggested styles asked for here
        // are recorded together.
        const command = {
            op: "algo.legacy" as const,
            namespace,
            type,
            ...(options?.algorithmOptions === undefined ? {} : { options: options.algorithmOptions }),
            ...(options?.applySuggestedStyles === true ? { applySuggestedStyles: true } : {}),
        };
        try {
            const done = (dispatch ?? ((each, dispatched) => dispatcherOf(this.session).dispatch(each, dispatched)))(
                command,
                options?.skipQueue === true ? { beside: true } : {},
            );
            await done;
        } catch (error) {
            const algorithmError = error instanceof Error ? error : new Error(String(error));
            this.eventManager.emitGraphError(this, algorithmError, "algorithm", {
                algorithm: `${namespace}:${type}`,
                component: "AlgorithmManager",
            });

            throw algorithmError;
        }
    }

    /**
     * Start an algorithm and get back something a caller can watch, stop and read.
     *
     * This is the verb {@link Graph.runAlgorithm} should have been. It returns a `Run`: an object
     * with an identity, a label, live progress, a `cancel()` and a promise that resolves to the
     * result. Awaiting it gives the result; not awaiting it is safe, because a run is a
     * `PromiseLike` rather than a `Promise` subclass and a failure nobody awaited cannot reach
     * the window as an unhandled rejection.
     * @param algorithm - Which algorithm to run, by its catalog key such as "betweenness".
     * @param params - Its parameters, as the catalog declares them.
     * @param options - The scope, the seed, the id, the signal and the progress handler.
     * @returns The run.
     * @since 2.0.0
     * @example
     * ```typescript
     * const run = graph.run("betweenness");
     * run.cancel();                                   // a Cancel button, wired
     * const result = await graph.run("degree");
     * console.log(result.summary().top);              // the ten highest, already ranked
     * ```
     */
    run(algorithm: AlgorithmKey, params?: Record<string, unknown>, options?: StartOptions): Run {
        return this.session.runs.start(algorithm, params, options);
    }

    /**
     * Run a 1.10 algorithm key through the run machinery.
     *
     * One implementation, reached three ways: a built-in's old address translated into the
     * catalog key and the parameters that reproduce what that address used to do -- `scc` is
     * `components` at `{ strength: "strong" }`, not a rename -- and a registered plugin, whose
     * key needs no translation. Everything after that is an ordinary run.
     *
     * Takes the KEY and the parameters rather than a built-in catalog entry, because those two
     * are all it reads and a plugin has no entry in that table to offer.
     * @param mapping - The catalog key to start, and the parameters it needs.
     * @param namespace - The 1.10 namespace, for the error event and the suggested styles.
     * @param type - The 1.10 type, for the same two.
     * @param options - What the caller passed. `applySuggestedStyles` is carried out in the run's
     *     own step, so one undo takes the run and those layers away together.
     * @param start - Run options to start it with, such as `style`.
     * @param dispatch - Where the run's command goes; the session's own by default.
     */
    private async runLegacyAsRun(
        mapping: RunnableAlgorithm,
        namespace: string,
        type: string,
        options?: RunAlgorithmOptions,
        start?: StartOptions,
        dispatch?: DispatchFunction,
    ): Promise<void> {
        try {
            const runs = sessionRunsOf(this.session);
            const run = runs.startVia(
                dispatch ?? ((command, dispatched) => dispatcherOf(this.session).dispatch(command, dispatched)),
                mapping.descriptor.key,
                { ...mapping.params, ...options?.algorithmOptions },
                {
                    ...start,
                    queue: options?.skipQueue === true ? "now" : "append",
                    ...(options?.applySuggestedStyles === true ? { applySuggestedStyles: true } : {}),
                },
            );

            await run;
        } catch (error) {
            const algorithmError = error instanceof Error ? error : new Error(String(error));

            this.eventManager.emitGraphError(this, algorithmError, "algorithm", {
                algorithm: `${namespace}:${type}`,
                component: "AlgorithmManager",
            });

            throw algorithmError;
        }
    }

    /**
     * Paint what an algorithm's finished runs suggest be drawn from them.
     *
     * DERIVED, NOT WRITTEN OUT. A run already declares its result shape and its fields, and that
     * is everything a first picture needs: a node metric suggests a sequential color over the
     * nodes it measured, a community suggests a categorical one, a route or a chosen set suggests
     * a mark (an ordinary layer setting a color, and an edge width, on what it chose), and a
     * table of pairs suggests nothing at all. There is one derivation for
     * every algorithm rather than a block per algorithm, so there is no per-algorithm branch that
     * can paint the elements its own run measured nothing about.
     *
     * CALLING THIS IS USUALLY UNNECESSARY, and never harmful. A run paints itself on its FIRST
     * completion through the session's auto-apply policy, and applying a suggestion again
     * replaces the layer already bound to that run and channel rather than stacking a second one
     * on it. So this is the verb for a run that was started with `{ style: false }`, or for
     * putting a picture back after a reader cleared it.
     *
     * THE LAST ALGORITHM NAMED IS THE ONE A READER SEES. Two algorithms of the same shape suggest
     * the same channel -- a node metric and a community both paint `node.color` -- so which of
     * them makes the picture is decided by which layer sits higher in the stack, and nothing
     * else. This call puts the layers it applied on top in the order they were named, which is
     * the order the argument reads in. Without that, a suggestion that replaced an
     * already-applied layer kept that layer's place, and the place it had was the order the RUNS
     * FINISHED in -- so `applySuggestedStyles(["pagerank", "louvain"])` painted a PageRank
     * picture whenever PageRank happened to finish last, and a Louvain one whenever it did not.
     *
     * It starts the style edits and returns at once. To wait for the picture, await
     * {@link Graph.waitForStableFrame} after the call: it settles only once every suggested layer
     * is added, stacked in the order named and painted.
     * @param algorithmKey - A catalog key such as "degree", a 1.10 address such as
     *     "graphty:degree", or an array of either.
     * @returns True when at least one suggestion was applied, false when no finished run of that
     *     algorithm has anything per element to paint.
     */
    applySuggestedStyles(algorithmKey: string | string[]): boolean {
        const keys = Array.isArray(algorithmKey) ? algorithmKey : [algorithmKey];
        /** The runs painted, in the order the caller named their algorithms. */
        const painted: string[] = [];
        const report = (error: unknown): void => {
            this.#reportStyleError(error, { algorithm: keys.join(","), component: "Graph.applySuggestedStyles" });
        };

        // One step: every layer this call applies, and every move putting them in order. The
        // transaction's body is synchronous and each style command writes as it is dispatched,
        // so what it applied is known before this returns.
        const applied = dispatcherOf(this.session)
            .transaction(
                "Applied suggested styles",
                (tx) => {
                    for (const key of keys) {
                        for (const suggestion of this.getSuggestedStyles(key)) {
                            // Fire and forget with the refusal reported, for the reason the auto-apply
                            // policy gives: a caller must not have to await the picture in order to
                            // have started the work, and a refusal that reached nobody is what this
                            // whole system replaces.
                            tx.dispatch(suggestionCommand(suggestion)).then(undefined, report);
                            const { run } = suggestion.spec;
                            if (typeof run === "string") {
                                painted.push(run);
                            } else {
                                painted.push("runId" in run ? run.runId : run.id);
                            }
                        }
                    }

                    if (painted.length > 0) {
                        this.#stackSuggestionsInOrder(painted, (id) => {
                            tx.dispatch({ op: "style.patch", action: "move", id, before: null }).then(
                                undefined,
                                report,
                            );
                        });
                    }
                },
                // Every entry it writes, the layers and the moves stacking them, is the suggestion's.
                { fact: { code: "style.suggested", params: { algorithms: [...keys] } }, trigger: "suggestion" },
            )
            .then(undefined, report);
        // Entered in the record of pending work until the layers are stacked, so
        // `waitForStableFrame()` and `waitForSettled()` wait for them to land (issue #4219).
        void this.updateManager.pending.track(
            "style",
            "suggested style layers have not been stacked yet",
            applied,
            "wait",
        );

        return painted.length > 0;
    }

    /**
     * Put the layers one `applySuggestedStyles` call produced on top of the stack, in call order.
     *
     * The edits have already written the stack -- a style edit is written when it is made -- so
     * the layers are ordered at once. A call whose layers are ALREADY the top of the stack in the
     * right order costs nothing, which is the common case: a first application appends.
     * @param runs - The runs painted, in the order the caller named their algorithms.
     * @param move - Moves one layer to the top of the stack, in the call's step.
     */
    #stackSuggestionsInOrder(runs: readonly string[], move: (id: string) => void): void {
        const current = this.session.styles.list();
        const wanted = [...new Set(runs)].flatMap((runId) =>
            current
                .filter((layer) => layer.source.by === "run" && layer.source.runId === runId)
                .map((layer) => layer.id),
        );

        if (wanted.length < 1) {
            return;
        }

        const top = current.slice(current.length - wanted.length).map((layer) => layer.id);

        if (top.every((id, at) => id === wanted[at])) {
            return;
        }

        for (const id of wanted) {
            move(id);
        }
    }

    /**
     * Announce a style edit the element made for a caller that is not awaiting it.
     * @param error - What refused it.
     * @param details - Where it came from.
     */
    #reportStyleError(error: unknown, details: Record<string, unknown>): void {
        this.eventManager.emitGraphError(
            this,
            error instanceof Error ? error : new Error(String(error)),
            "other",
            details,
        );
    }

    /**
     * What an algorithm's finished runs suggest be drawn from them, without painting any of it.
     * @param algorithmKey - A catalog key such as "degree", or a 1.10 address such as
     *     "graphty:degree".
     * @returns One suggestion per channel a run of that algorithm would paint, empty when it has
     *     finished no run or its result is read rather than painted.
     */
    getSuggestedStyles(algorithmKey: string): readonly StyleSuggestion[] {
        const suggestions: StyleSuggestion[] = [];

        for (const run of this.#finishedRunsOf(algorithmKey)) {
            suggestions.push(...run.suggestEncodings());
        }

        return suggestions;
    }

    /**
     * The finished runs an algorithm address names.
     *
     * Two addresses reach the same runs: the catalog key a run records, and the 1.10
     * "namespace:type" address the deprecated entry points still take. Translating here rather
     * than at each caller is what keeps "one capability, one picture" true of the old door as
     * well as the new one.
     * @param algorithmKey - The catalog key or the 1.10 address.
     * @returns The runs of that algorithm that succeeded, oldest first.
     */
    #finishedRunsOf(algorithmKey: string): readonly Run[] {
        const [namespace, type] = algorithmKey.includes(":") ? algorithmKey.split(":") : ["", algorithmKey];
        const mapped = namespace === BUILT_IN_ALGORITHM_NAMESPACE ? algorithmByLegacyKey(type) : undefined;
        const wanted = mapped?.descriptor.key ?? (namespace === "" ? algorithmKey : type);

        return this.session.runs.list().filter((run) => run.algorithm === wanted && run.status === "succeeded");
    }

    /**
     * Remove nodes from the graph by their IDs, and with them every edge attached to one, as one
     * undoable step. Undo puts them back at the rows they held.
     *
     * One `elements-removed` event is emitted per call, naming the nodes and every edge
     * that went with them. A removal used to be silent, so a consumer watching the element saw its
     * counts change with nothing to say why; cascading the incident edges made that gap bigger,
     * which is why the notification lands with the cascade rather than after it.
     * @param nodeIds - Array of node IDs to remove
     * @param options - Queue options for operation ordering
     * @returns Settles once the change is drawn
     */
    async removeNodes(nodeIds: (string | number)[], options?: QueueableOptions): Promise<void> {
        await this.applyData({ kind: "remove-nodes", ids: nodeIds }, options);
    }

    /**
     * Remove edges from the graph by their ids, as one undoable step. Undo puts them back at the
     * rows they held, with their weights and ids.
     * @param edgeIds - The element-assigned edge ids
     * @param options - Queue options for operation ordering
     * @returns Settles once the change is drawn
     */
    async removeEdges(edgeIds: string[], options?: QueueableOptions): Promise<void> {
        await this.applyData({ kind: "remove-edges", ids: edgeIds }, options);
    }

    /**
     * Update node data for existing nodes in the graph, as one undoable step.
     * @param updates - Array of update objects containing node ID and properties to update
     * @param options - Queue options for operation ordering
     * @returns Settles once the change is drawn
     */
    async updateNodes(
        updates: { id: string | number; [key: string]: unknown }[],
        options?: QueueableOptions,
    ): Promise<void> {
        checkRows("update-rows", updates, recordFault);
        await this.applyData(
            { kind: "update-rows", target: "node", rows: updates.map(({ id, ...values }) => ({ id, values })) },
            options,
        );
    }

    /**
     * Update edge data for existing edges in the graph, as one undoable step. Keys not named are
     * kept; an id the graph does not hold is skipped.
     * @param updates - The edge id and the new values of each edge
     * @param options - Queue options for operation ordering
     * @returns Settles once the change is drawn
     */
    async updateEdges(updates: { id: string; [key: string]: unknown }[], options?: QueueableOptions): Promise<void> {
        checkRows("update-rows", updates, recordFault);
        await this.applyData(
            { kind: "update-rows", target: "edge", rows: updates.map(({ id, ...values }) => ({ id, values })) },
            options,
        );
    }

    /**
     * Tell the selection about a removal before it is written, whichever door dispatched it.
     *
     * THE SELECTION IS TOLD FIRST, and that ordering is the whole of it. The session's masks are
     * keyed by dense index; an id is resolved to an index through the current snapshot. Once the
     * builder has tombstoned these rows, the next freeze compacts and every surviving edge slides
     * down -- so a mask still holding the dead indices would silently be holding the SURVIVORS
     * instead, and a removal would leave two edges the reader never selected highlighted on screen.
     * @param nodeIds - The nodes removed, whose incident edges go with them.
     * @param edgeIds - The edges removed.
     */
    private selectRemoval(nodeIds: readonly (string | number)[], edgeIds: readonly string[]): void {
        // By id, building no `Node`: a row drawn with none is given none only to be removed, and
        // one with none cannot be in the selection's `Node`s.
        const doomed = new Set<string | number>();
        for (const id of nodeIds) {
            const known = dataManagerInternals.storedIdOf(this.dataManager, id);
            if (known !== undefined) {
                doomed.add(known);
            }
        }

        const doomedEdges: string[] = [...edgeIds];
        // The edges of a doomed node, from the store's incidence lists, and only when one of them
        // could be selected: a run of removals stays linear either way.
        if (doomed.size > 0 && !this.session.selection.edgeRemovalChangesNothing()) {
            for (const id of doomed) {
                pushAll(doomedEdges, dataManagerInternals.incidentEdgeIds(this.dataManager, id));
            }
        }

        this.selectionManager.onEdgesRemoved(doomedEdges);
        for (const id of doomed) {
            const node = dataManagerInternals.builtNode(this.dataManager, id);
            if (node) {
                this.selectionManager.onNodeRemoved(node);
            }
        }
    }

    /**
     * Dispatch one `data.apply`, or a batch of them. It takes its turn on the operation queue,
     * which keeps an add ordered against the loads and layouts queued before it, or starts at once
     * with `skipQueue`.
     * @param mutation - The mutation, or the batch.
     * @param options - Queue options.
     */
    private async applyData(mutation: DataMutation | BatchCommand, options?: QueueableOptions): Promise<void> {
        const dispatcher = dispatcherOf(this.session);
        if (!("op" in mutation)) {
            checkMutation(mutation);
        }

        const command = "op" in mutation ? mutation : { op: "data.apply" as const, mutation };
        // In the session's load line (issue #3604): at once when no load asked for earlier still
        // reads, and otherwise once it has dispatched, queued behind its step rather than beside it.
        let waited = false;
        const sent = loadLineOf(dispatcher).edit(
            () => dispatcher.dispatch(command, options?.skipQueue === true && !waited ? { beside: true } : undefined),
            undefined,
        );
        waited = true;
        await sent;
        // Settled once the pass that derives it has drawn and painted it: what a caller that
        // awaited the add reads is the graph with the add in it.
        await dispatcher.lane.settled();
    }

    /**
     * Activate the camera that belongs to the current view mode: `"2d"` in 2D, `"orbit"` in 3D.
     *
     * A camera belongs to one view mode, and switching between them is `setViewMode`'s job: it
     * also rebuilds the meshes and the layout for the new mode. A camera from the other mode is
     * refused rather than activated, because activating it would leave the scene drawing through
     * one mode's camera while recording the other, and `setViewMode` would then take the scene
     * for already being where it was asked to go.
     * @param mode - Camera key to activate
     * @param options - Queue options for operation ordering
     * @throws A `GraphtyError` with `E_BAD_COMMAND` when the camera does not belong to the view
     * mode the graph is in (or is going to, once queued view-mode changes run).
     */
    async setCameraMode(mode: CameraKey, options?: QueueableOptions): Promise<void> {
        // The configured view mode, not the scene's: `setViewMode` writes it before queueing its
        // switch, so it is the mode this call will land in once the queue reaches it.
        const { viewMode } = this.styles.config.graph;
        const belongs = cameraForViewMode(viewMode);
        if (mode !== belongs) {
            const whose = belongs === undefined ? "" : `, whose camera is "${belongs}"`;
            throw new GraphtyError({
                code: "E_BAD_COMMAND",
                message: `the "${mode}" camera does not belong to the "${viewMode}" view mode${whose}. Call setViewMode to change view mode; it switches the camera with it`,
                source: "view",
                details: { mode, viewMode, ...(belongs === undefined ? {} : { expected: belongs }) },
            });
        }

        if (options?.skipQueue) {
            this.camera.activateCamera(mode);
            return;
        }

        await this.operationQueue.queueOperationAsync(
            "camera-update",
            (context) => {
                if (context.signal.aborted) {
                    throw new Error("Operation canceled");
                }

                this.camera.activateCamera(mode);
            },
            {
                description: `Setting camera mode to ${mode}`,
                ...options,
            },
        );
    }

    /**
     * Update rendering settings for the graph visualization: the `layoutBehavior.rendering` group.
     *
     * `onDemand` is the one setting: whether a frame is drawn only when the picture can have
     * changed, the same switch as the element's `renderOnDemand`. Merged, not replaced: a field
     * left out keeps its value. A preference of this view, so it records no undo step and is not
     * saved in a project file.
     * @param settings - The fields to change, e.g. `{ onDemand: true }`.
     * @param options - Queue options for operation ordering. With `skipQueue` the settings apply
     *     before this returns; otherwise they apply when the queue reaches them.
     * @throws A `GraphtyError` with `E_UNKNOWN_OPTION` for a field that is not a render setting
     *     (`details.available` lists them), or `E_OPTION_RANGE` for a value the setting does not take.
     *     Nothing is changed then.
     */
    async setRenderSettings(settings: Record<string, unknown>, options?: QueueableOptions): Promise<void> {
        const rendering = parseRenderSettings(settings);
        const apply = (): void => {
            this.setLayoutBehavior({ rendering });
        };

        if (options?.skipQueue) {
            apply();
            return;
        }

        await this.operationQueue.queueOperationAsync(
            "render-update",
            (context) => {
                if (context.signal.aborted) {
                    throw new Error("Operation canceled");
                }

                apply();
            },
            {
                description: "Updating render settings",
                ...options,
            },
        );
    }

    /**
     * Make several changes one undoable step.
     *
     * A transaction of this graph's session: what `fn` does through `tx` -- `tx.data.addNodes`,
     * `tx.layout.set`, `tx.run`, `tx.styles.add` -- is recorded as one step once `fn` settles, and
     * a throw rolls all of it back. A call on this graph itself while `fn` runs is a step of its
     * own, and logs a warning naming the `tx` verb to use instead.
     * @param fn - The changes, made through `tx`.
     * @param label - The step's label; its fact's `label` param (null when not given).
     * @returns Once the step is recorded and drawn.
     * @since 3.0.0
     * @example
     * ```typescript
     * await graph.batchOperations(async (tx) => {
     *     await tx.data.addNodes([{ id: "a" }, { id: "b" }]);
     *     await tx.data.addEdges([{ src: "a", dst: "b" }]);
     *     await tx.layout.set("circular");
     * });
     * ```
     */
    async batchOperations(fn: (tx: TransactionScope) => Promise<void> | void, label?: string): Promise<void> {
        if (this.openBatches++ === 0) {
            this.warnOutsideBatch();
        }

        try {
            const named: DispatcherTransactionOptions = {
                fact: { code: "transaction", params: { label: label ?? null } },
            };
            // An edit in the session's load line (issue #3604): it starts once every load asked
            // for before it has dispatched, so its writes land on what they loaded.
            await loadLineOf(dispatcherOf(this.session)).edit(async () => {
                await this.session.transaction(label ?? "Batch of changes", (tx) => fn(tx), named);
            }, undefined);
        } finally {
            if (--this.openBatches === 0) {
                for (const verb of Object.keys(BATCH_VERBS)) {
                    Reflect.deleteProperty(this, verb);
                }
            }
        }
    }

    /**
     * While a batch is open, make each of this graph's doors warn that it is a step of its own,
     * naming the `tx` verb that would join the batch.
     */
    private warnOutsideBatch(): void {
        for (const [verb, instead] of Object.entries(BATCH_VERBS)) {
            const door = Reflect.get(Graph.prototype, verb) as (...args: unknown[]) => unknown;
            Object.defineProperty(this, verb, {
                configurable: true,
                writable: true,
                value: (...args: unknown[]) => {
                    graphLogger.warn(
                        `${verb} was called on the graph while its batchOperations callback was open, ` +
                            `so it is a step of its own. Call ${instead} inside the callback to make it part of the batch.`,
                    );
                    return Reflect.apply(door, this, args);
                },
            });
        }
    }

    /**
     * The headless model behind this renderer: the graph data, the coordinates, the statistics,
     * the catalog, the configuration and what this machine can do.
     *
     * Everything about the graph that needs no screen is answered from here, so a consumer asking
     * "how dense is this?" or "what attributes does it carry?" asks the session rather than
     * walking the render objects.
     * @returns The session
     */
    getSession(): GraphSession {
        return this.session;
    }

    /**
     * Get the total number of nodes in the graph.
     *
     * This is the count in the graph data, which mid-load can be AHEAD of the nodes that have been
     * drawn: an edge whose endpoints have not arrived materializes them in the store while its
     * render objects wait. The data is the authority, so the data is what is counted.
     * @returns The number of nodes
     */
    getNodeCount(): number {
        return this.session.status.counts.nodes;
    }

    /**
     * Get the total number of edges in the graph.
     *
     * As with the node count, this is the count in the graph data rather than the count of edges
     * that have a mesh yet.
     * @returns The number of edges
     */
    getEdgeCount(): number {
        return this.session.status.counts.edges;
    }

    /**
     * Listen for a graph event, and get back the way to stop listening.
     *
     * THE RETURN VALUE IS THE POINT. `on` used to hand back nothing, and the events guide taught
     * `graph.off(type, handler)` to undo it -- a method that has never existed in any version of
     * this package. So a consumer who subscribed could not unsubscribe at all: the element's own
     * unsubscribe takes the id that `addListener` now returns, and `on` threw that id away. A
     * component that mounted, subscribed and unmounted leaked a listener per mount.
     *
     * The shape is the session's: `session.on(...)` returns a function that undoes it, and this
     * is the same promise for the renderer's events.
     * @param type - Event type to listen for
     * @param cb - Callback function to execute when event fires
     * @returns A function that removes this listener. Calling it twice is harmless.
     * @since 2.0.0
     * @example
     * ```typescript
     * const stop = graph.on("graph-settled", () => console.log("settled"));
     * stop();
     * ```
     */
    on<K extends EventType>(type: K, cb: (evt: EventOfType<K>) => void): () => void {
        const id = this.addListener(type, cb);

        return () => {
            this.eventManager.removeListener(id);
        };
    }

    /**
     * Add an event listener for graph events.
     * @param type - Event type to listen for
     * @param cb - Callback function to execute when event fires
     * @returns The listener's id, which `removeListener` takes. It used to be dropped here, so
     *     nothing a consumer could reach was able to undo an `addListener`.
     */
    addListener<K extends EventType>(type: K, cb: (evt: EventOfType<K>) => void): symbol {
        // The manager only ever calls a callback with an event whose `type` is `type`, which is
        // exactly the narrowing the signature promises.
        return this.eventManager.addListener(type, cb as EventCallbackType);
    }

    /**
     * Stop listening, given the id `addListener` handed back.
     * @param id - The id to remove.
     * @returns True when a listener was removed, false when that id is not registered.
     * @since 2.0.0
     */
    removeListener(id: symbol): boolean {
        return this.eventManager.removeListener(id);
    }

    /**
     * Remove every node and edge, leaving the graph empty and ready for the next dataset, as one
     * undoable step.
     *
     * The verb the data guide has always taught -- as `graph.clear()`, which has never existed.
     * `<graphty-element>` has had `clearData()` throughout; a consumer holding a `Graph` had to
     * reach through `graph.getDataManager().clear()`, which is the element's own internals.
     *
     * The graph is empty when this returns, except while a project open is writing: then the
     * clear lands once the open has written, and a read right after this call still sees the
     * graph as it was. A load still reading is abandoned: it rejects with `E_SUPERSEDED`.
     * @since 2.0.0
     * @example
     * ```typescript
     * graph.clearData();
     * ```
     */
    clearData(): void {
        // A load still in flight would otherwise put its data back after the graph was closed:
        // the graph's own, dispatched or not, and every session load or edit still waiting in line
        // (issue #3524). The clear itself happens before this returns, as it always has; only
        // while a project open writes does it wait for the open, which it would otherwise land in.
        this.dataManager.clear();
    }

    /**
     * Get the total number of registered event listeners.
     * Useful for debugging and testing to ensure listeners are properly cleaned up.
     * @returns The number of registered listeners
     */
    listenerCount(): number {
        return this.eventManager.listenerCount();
    }

    /**
     * Zoom the camera to fit all nodes in view.
     * @remarks
     * This operation executes immediately and does not go through the
     * operation queue. It may race with queued camera updates.
     *
     * For better coordination, consider using batchOperations.
     * @since 1.0.0
     * @see {@link waitForSettled} to wait for layout before zooming
     * @see {@link setCameraState} for manual camera control
     * @example
     * ```typescript
     * // Zoom to fit after data loads
     * await graph.addNodes(nodes);
     * await graph.waitForSettled();
     * graph.zoomToFit();
     *
     * // Zoom to fit within batch operations
     * await graph.batchOperations(async () => {
     *     await graph.setViewMode("2d");
     *     graph.zoomToFit(); // Will execute after the mode switch
     * });
     * ```
     */
    zoomToFit(): void {
        this.updateManager.enableZoomToFit(true);
    }

    /**
     * Whether the element is still framing the graph on its own: a layout is settling, or a framing
     * it owes has not landed, and nobody has placed the camera since. A camera read now is not where
     * the element will leave it, so a consumer that puts the camera back later frames again instead.
     * @returns True while the element's own framing is under way.
     */
    get framing(): boolean {
        return (
            this.#autoFrame &&
            !this.#cameraPlaced &&
            !(this.updateManager.zoomToFitCompleted && this.layoutManager.isSettled)
        );
    }

    // GraphContext implementation methods

    /**
     * Get the Styles instance for the graph.
     * @returns The Styles instance
     */
    getStyles(): Styles {
        return this.styles;
    }

    /**
     * Settles once a frame has drawn every row of style paint queued so far, or as soon as no
     * frame is coming. A repaint applied over several frames is waited out whole, so a listener
     * held for it does not land between those frames and stretch them.
     * @returns Settles as above; never rejects.
     * @internal
     */
    private async paintDrawn(): Promise<void> {
        // Every paint queued so far is on the canvas already: waiting for one more frame drew each
        // change twice, once for the change and once for its after-frame listeners (#11698).
        if (!this.getStylePainter().hasPending && !this.#paintUndrawn) {
            return;
        }

        // ponytail: at most this many frames, so a paint rewritten every frame (an animation)
        // cannot starve the listeners; a longer repaint is heard after its first frames.
        for (let frame = 0; frame < PAINT_DRAWN_FRAMES; frame++) {
            const before = this.renderManager.scene.getRenderId();
            // Through the draw a paint still to apply holds: the next tick applies it, then draws. A
            // loop at rest stays at rest: its picture is final, so nothing is left to draw (#10812).
            await this.renderManager.frameDrawn(true, true);
            if (!this.getStylePainter().hasPending || this.renderManager.scene.getRenderId() === before) {
                return;
            }
        }
    }

    /**
     * Get the painter that answers what the session's style stack resolved for one element.
     *
     * Part of this class's `GraphContext` half: Node and Edge reach it through here, and it is
     * what tells them which of the two style systems owns their paint.
     * @returns The painter.
     */
    getStylePainter(): StylePainter {
        return this.stylePainter;
    }

    /**
     * Bring the paint up to date at the end of a `graph` pass.
     * @param stack - The stack the pass derived.
     * @param dirty - The pass's dirty keys.
     * @param cause - What caused the pass.
     * @returns Settles once the paint this pass owes is done.
     */
    private async paintGraphPass(
        stack: readonly CompiledLayer[],
        dirty: ReadonlySet<string>,
        cause: HistoryCause,
    ): Promise<void> {
        // A pass that leaves the whole-graph paint to a later one paints the rows it added now,
        // their own rows only (and the waiting edges their nodes completed). While an import
        // reads there is no whole-graph pass until its end, so a paged or streamed load was
        // drawn in the element's defaults while the layout ran, often until after it had
        // settled. No frame is drawn while an element built from the defaults waits for this.
        const dispatcher = dispatcherOf(this.session);
        const paintsWhole = cause !== "command" || (this.#importsReading === 0 && !dispatcher.graphWritesWaiting);
        if (!paintsWhole) {
            if (dirty.has(NODES_ADDED) || dirty.has(EDGES_ADDED)) {
                await paintAddedRows(this.session, stack, dirty, this.dataManager.takeLateEdgeRows());
            }

            this.dataManager.notePainted(dirty);
        }

        // A change to graph values alone (the source's name, the import report) moves nothing
        // a layer reads, so it repaints nothing unless an earlier write left the paint owed.
        if (!dispatcher.paintOwed && dirty.size > 0 && [...dirty].every((key) => key.startsWith("v:"))) {
            return;
        }

        // While an import reads, the pass after each chunk builds what arrived but does not
        // paint; the pass its end schedules paints the whole graph once. Likewise a graph
        // write with another still waiting behind it leaves the paint to the last of them,
        // so a run of queued adds repaints once, not once per add. Everything else -- undo,
        // redo, a rollback, an edit, a session verb -- is painted here, in its own pass.
        if (paintsWhole) {
            // An edit, an undo or a redo over a picture that is current names what it changed, as
            // each touches the keys of the rows it moved; a restore, a rollback and a paint an
            // earlier write left owed have no such list. The hook still paints the whole graph when
            // the rows moved in a way it cannot follow (issue #9164).
            // Crossing `largeGraphThreshold` changes every node's detail, not only the rows it touched.
            const large = this.#overDetailBudget();
            const flipped = large !== this.#paintedLarge;
            this.#paintedLarge = large;
            const listed = cause === "command" || cause === "undo" || cause === "redo";
            const changed = listed && !dispatcher.paintOwed && !flipped ? dirty : null;
            dispatcher.paintOwed = false;
            this.#passRepainted = true;
            await repaintGraphPass(this.session, changed, () => this.repaintFromSession());
            // The whole graph is painted, whatever an import stopped part way left waiting:
            // a pass that painted only the changed rows found every other row painted already.
            this.dataManager.notePainted(null);
        } else if (this.#importsReading === 0) {
            dispatcher.paintOwed = true;
        }
    }

    /**
     * Paint every element from the session's style stack, and queue the result for the renderer.
     *
     * THE BOUNDARY NO EDIT DESCRIBES. A layer edit hands the pass what changed; a dataset load
     * changes the elements themselves, and "everything changed, because the graph did" is not an
     * edit. So this is the one place the whole stack is applied to the whole graph, and it runs
     * on the queue beside the loads and the layouts rather than beside them.
     *
     * It does nothing while no style pass is bound: a pass whose answer nothing draws is a pass
     * over the graph for no picture.
     *
     * NOTHING AFTER TEARDOWN, AND NOTHING ACROSS A CLEAR. It is queued behind loads and runs, so
     * it can come due after `dispose()` or while the data it started on is being cleared. Either
     * one stops it, quietly: the graph it was painting is gone, and that is not an error.
     * @param signal - The queue operation's own signal, when it runs as one.
     * @returns True when the whole graph was painted, false when there was nothing to paint with
     *     or the pass was stopped.
     */
    private async repaintFromSession(signal?: AbortSignal): Promise<boolean> {
        const stop = AbortSignal.any([
            this.#teardown.signal,
            this.#dataGeneration.signal,
            ...(signal === undefined ? [] : [signal]),
        ]);

        if (stop.aborted || !this.stylePainter.owns) {
            return false;
        }

        try {
            // The elements this pass paints reach the renderer through the pass's own
            // announcement, which `StylePainter.bind` subscribes to. Taking them here, after the
            // await, is what handed the renderer somebody else's dirty set.
            await this.session.paint.repaintAll(this.session.styles.compiled(), {
                signal: stop,
                report: () => undefined,
            });
        } catch (error: unknown) {
            if (stop.aborted) {
                return false;
            }

            throw error;
        }

        return true;
    }

    /**
     * Strict state: the drawn maps are keyed exactly like the `graph` slice, and the layout engine
     * holds each drawn edge once, where it can place it.
     * @param slice - The `graph` slice the pass derived.
     */
    private checkDrawn(slice: GraphSlice): void {
        const problems = this.dataManager.sliceProblems(slice);
        const engine = this.layoutManager.layoutEngine;
        if (engine !== undefined && !this.layoutManager.building) {
            problems.push(
                ...layoutEngineInternals.edgeProblems(engine, dataManagerInternals.builtEdges(this.dataManager)),
            );
        }

        if (problems.length > 0) {
            throw strictViolation(`after a derivation pass, ${problems.slice(0, 5).join("; ")}`);
        }
    }

    /**
     * Get the DataManager instance.
     * @returns The DataManager instance
     */
    getDataManager(): DataManager {
        return this.dataManager;
    }

    /**
     * Get the LayoutManager instance.
     * @returns The LayoutManager instance
     */
    getLayoutManager(): LayoutManager {
        return this.layoutManager;
    }

    /**
     * Get the UpdateManager instance.
     * @returns The UpdateManager instance
     */
    getUpdateManager(): UpdateManager {
        return this.updateManager;
    }

    /**
     * The row tables, when something has opened them.
     * @returns The tables, or null.
     * @internal
     */
    getRowTable(): RowTable | null {
        return this.#rowTable;
    }

    /**
     * Under `antialias` "shader", have the scene's edge lines smooth their own straight lines on either render path
     * (`smoothsLines`), so the object path draws the picture the batched path's lean program draws (#10593).
     */
    #smoothLinesUnderShader(): void {
        if (this.#antialias === "shader") {
            smoothLinesIn(this.scene);
        }
    }

    /**
     * Whether a straight pulled line draws the lean program, each piece's rectangle alone:
     * `antialias` false under renderPath "batched" (design/rendering/cosmos-gap.md, G12); and
     * `"smooth"`, the rectangle a pixel wider with its edges smoothed by the fragment shader, under
     * `antialias` "shader" (issue #8531).
     * @returns The program.
     * @internal
     */
    leansLines(): LeanLines {
        if (this.#nodeBatches === null) {
            return false;
        }

        return this.#antialias === "shader" ? "smooth" : this.#antialias === false;
    }

    /**
     * Every node a halo is drawn around now, by id, with the mesh that draws it: a `Node`'s own halo, or the batch
     * that draws the halo of a row with no `Node`. A reader counts halos here, the same on both render paths.
     * @returns The meshes, by node id.
     * @internal
     */
    drawnHalos(): Map<NodeIdType, AbstractMesh> {
        const halos = new Map<NodeIdType, AbstractMesh>();
        for (const node of dataManagerInternals.builtNodes(this.dataManager)) {
            const { halo } = nodeInternals.drawn(node);
            if (halo !== null && !halo.isDisposed() && halo.isVisible && halo.isEnabled()) {
                halos.set(node.id, halo);
            }
        }

        for (const [row, mesh] of this.#nodeBatches?.haloMeshes() ?? []) {
            const id = dataManagerInternals.unbuiltAt(this.dataManager, row);
            if (id !== undefined && !mesh.isDisposed() && mesh.isEnabled()) {
                halos.set(id, mesh);
            }
        }

        return halos;
    }

    /**
     * The node batches, on the `"batched"` path.
     * @returns The batches, or null.
     * @internal
     */
    getNodeBatches(): NodeBatches | null {
        return this.#nodeBatches;
    }

    /**
     * The edge rows drawn with no `Edge`, on the `"batched"` path.
     * @returns They, or null.
     * @internal
     */
    getEdgeRowLines(): EdgeRowLines | null {
        return this.#edgeRowLines;
    }

    /**
     * The node ID target hover reads, on the `"batched"` path.
     * @returns The target, or null.
     * @internal
     */
    getNodeIdTarget(): NodeIdTarget | null {
        return this.#nodeIds;
    }

    /**
     * The edge ID target an edge hover reads, on the `"batched"` path.
     * @returns The target, or null.
     * @internal
     */
    getEdgeIdTarget(): EdgeIdTarget | null {
        return this.#edgeIds;
    }

    /**
     * How nodes are drawn.
     * @returns The path asked for.
     */
    get renderPath(): RenderPath {
        return this.#renderPath;
    }

    /**
     * Choose how nodes are drawn, at any time: `"objects"`, a mesh each, or `"batched"`, eligible
     * rows in one draw per look. Under NullEngine every row stays an object row.
     * @param path - The path.
     */
    setRenderPath(path: RenderPath): void {
        if (path !== "objects" && path !== "batched") {
            throw new Error(`unknown render path "${String(path)}"`);
        }

        if (path === "objects" && this.#renderPath === "batched") {
            const refusal = this.#objectsRefusal();
            if (refusal !== null) {
                this.eventManager.emitGraphError(this, refusal, "other");
                return;
            }
        }

        if (path === "objects") {
            // Every row stored with no `Node` gets one, and every edge stored with no `Edge`: only a batch or a row
            // line draws them otherwise.
            dataManagerInternals.buildAll(this.dataManager);
        }

        this.#renderPath = path;
        this.#limits.honor(this.#batchesDraw());
        if (!this.#batchesDraw()) {
            this.#warnLimitsIgnored();
        }

        if (this.#renderPathOpen) {
            this.#applyRenderPath();
        }
    }

    /** See {@link Graph.batchedAboveNodes}. */
    #batchedAboveNodes: number | undefined;
    /** Whether {@link Graph.batchedAboveNodes} has switched the path: it does so once, never again. */
    #batchedBySize = false;

    /**
     * The node count above which the graph moves itself to `"batched"`, or undefined for never.
     * @returns The threshold.
     */
    get batchedAboveNodes(): number | undefined {
        return this.#batchedAboveNodes;
    }

    /**
     * Set the node count above which the graph moves itself to `"batched"`, once and one way. It is
     * checked before each write that adds nodes stores any of them, against the total it brings,
     * so nodes arriving over many writes switch on the write that crosses it.
     * @param value - The threshold, or undefined for never.
     * @throws An Error when it is not a number of at least 0.
     */
    setBatchedAboveNodes(value: number | undefined): void {
        this.#batchedAboveNodes = sizeThreshold(value);
        this.#batchIfAbove(this.dataManager.nodes.size);
    }

    /**
     * Move to `"batched"` when `nodes` is past {@link Graph.batchedAboveNodes}.
     * @param nodes - The node count the graph holds, or is about to.
     */
    #batchIfAbove(nodes: number): void {
        const above = this.#batchedAboveNodes;
        if (!this.#batchedBySize && above !== undefined && nodes > above && this.#renderPath === "objects") {
            // Latched: a renderPath the consumer sets afterwards is theirs, and later writes leave it.
            this.#batchedBySize = true;
            this.setRenderPath("batched");
        }
    }

    /**
     * The ceilings asked for: honored under `"batched"`, set aside under `"objects"`.
     * @returns The ceilings as given.
     */
    get limits(): Readonly<LimitsOption> {
        return this.#limits.requested;
    }

    /**
     * Ask for ceilings a load is refused above. Under `"objects"` the shipped ones stand, and
     * `limits-warning` says so with `W_LIMITS_IGNORED`.
     * @param value - The ceilings; a field left out keeps its default.
     * @throws An Error when a value is not a whole number of at least 1.
     */
    setLimits(value: LimitsOption): void {
        this.#limits.request(value);
        this.#warnLimitsIgnored();
        // A row drawn plain past an object budget is painted again, so a raised budget gives it its object.
        this.updateManager.limitsChanged();
        // A budget that moves the graph across it changes every node's detail.
        if (this.#overDetailBudget() !== this.#paintedLarge) {
            this.#paintedLarge = !this.#paintedLarge;
            void this.repaintFromSession();
        }

        this.renderManager.requestFrame();
    }

    /** Say, as a code, that the ceilings asked for are not in force. */
    #warnLimitsIgnored(): void {
        if (this.#limits.ignored) {
            this.eventManager.emit("limits-warning", {
                code: "W_LIMITS_IGNORED",
                params: { renderPath: this.#renderPath },
            } satisfies Omit<LimitsWarningEvent, "type">);
        }
    }

    /**
     * Why the graph held now cannot move to `"objects"`, whose ceilings are the shipped ones.
     * @returns The `E_TOO_LARGE` refusal, or null when it fits.
     */
    #objectsRefusal(): GraphtyError | null {
        const nodes = this.dataManager.nodes.size;
        const edges = this.dataManager.edges.size;
        const over: ["nodes" | "edges", number, number][] = [
            ["nodes", nodes, DEFAULT_LIMITS.renderCeiling],
            ["edges", edges, DEFAULT_LIMITS.edgesDrawn],
        ];
        const found = over.find(([, count, limit]) => count > limit);
        if (found === undefined) {
            return null;
        }

        const [of, count, limit] = found;
        return new GraphtyError({
            code: "E_TOO_LARGE",
            source: "view",
            message: `render path "objects" holds at most ${limit} ${of}, and the graph holds ${count}`,
            details: { limit, count, of, graph: { nodes, edges } },
        });
    }

    /**
     * How many rows each path is drawing, so a row that quietly left the fast path can be seen.
     * @returns The counts as of the last frame.
     */
    get rowCounts(): RowCounts {
        const batches = this.#nodeBatches;
        const batchedNodes = batches?.batchedNodes ?? 0;
        // Only a `Node` has a mesh of its own: a row stored with no `Node` that no batch draws is drawn by nothing.
        let objectNodes = 0;
        for (const node of dataManagerInternals.builtNodes(this.dataManager)) {
            objectNodes += batches?.draws(node) === true ? 0 : 1;
        }

        // An edge stored with no `Edge` is drawn from the row tables (`EdgeRowLines`), never as an object.
        let objectEdges = 0;
        for (const edge of this.builtEdges()) {
            objectEdges += edge.isPulled ? 0 : 1;
        }

        return {
            batchedNodes,
            objectNodes,
            pulledEdges: this.dataManager.edges.size - objectEdges,
            objectEdges,
        };
    }

    /** Start applying the render path, once, unless the graph shut down while its renderer opened. */
    #openRenderPath(): void {
        if (this.#renderPathOpen || this.#teardown.signal.aborted) {
            return;
        }

        this.#renderPathOpen = true;
        this.#applyRenderPath();
    }

    /** Open or close the batches to match the path. Proxies stay, so neither way rebuilds a row. */
    #applyRenderPath(): void {
        const batched = this.#batchesDraw() && !(this.engine instanceof NullEngine);
        // On WebGL1 the ceilings asked for are not in force: every row is an object there. Said only
        // when that is news: `setRenderPath` and `setLimits` already said it for a path they set aside.
        const wasIgnored = this.#limits.ignored;
        this.#limits.honor(this.#batchesDraw());
        if (!wasIgnored) {
            this.#warnLimitsIgnored();
        }

        if (this.#renderPath === "batched" && isWebGL1(this.engine) && !this.#warnedWebGL1) {
            this.#warnedWebGL1 = true;
            graphLogger.warn('renderPath "batched" needs WebGL2 or WebGPU: every row is drawn as an object', {
                renderPath: "objects",
            });
        }

        // Pulled edges read node places from the row table (`PulledLineBatch`).
        if (pulledEdgesDefault.value && !(this.engine instanceof NullEngine)) {
            this.openRowTable();
        }

        if (batched && this.#nodeBatches === null) {
            const places = this.openRowTable();
            // the scene's cap batches draw arrowheads pulled from the row table too (`ArrowCapBatch.setPulled`)
            pulledCapHosts.set(this.scene, {
                rows: places,
                settled: () => !this.isRunning() || this.layoutManager.layoutEngine?.isSettled !== false,
                placedCaps: (count) => {
                    // one count an arrowhead placed and its edge's ends found, as an object edge counts its own
                    for (const counter of [this.statsManager.arrowCapUpdate, this.statsManager.intersectCalc]) {
                        for (let at = 0; at < count; at++) {
                            counter.fetchNewFrame();
                        }
                    }
                },
            });
            this.#nodeBatches = new NodeBatches(
                {
                    cache: this.dataManager.meshCache,
                    places,
                    root: () => this.scene.getTransformNodeByName("graph-root"),
                    view: () => ({
                        flatOutline: this.getViewMode() !== "2d" && sceneLighting(this.scene) === "flat",
                        sizeSpace: this.styles.config.behavior.node.sizeSpace ?? "scene",
                    }),
                    nodes: () => dataManagerInternals.builtNodes(this.dataManager),
                    sourceOf: ({ meshKey, style }) => {
                        const options = {
                            styleId: meshKey,
                            is2D: this.getViewMode() === "2d",
                            size: style.shape?.size ?? 0,
                        };
                        const { shape, border } = style;
                        const source = NodeMesh.source(
                            this.dataManager.meshCache,
                            options,
                            { shape, texture: style.texture, effect: style.effect, border, picture: null },
                            this.scene,
                        );
                        // Its ring is built right after its fill, as a `Node` builds its border, so it draws between
                        // this look's fill and the next look's as on the objects path (issue #10928).
                        if (border !== undefined) {
                            const { meshCache } = this.dataManager;
                            const ring = NodeMesh.borderSourceOf(
                                meshCache,
                                options,
                                { shape, border },
                                source,
                                this.scene,
                            );
                            if (ring !== null) {
                                meshCache.ringOf.set(source, ring.source);
                            }
                        }
                        return source;
                    },
                    meshesChanged: () => {
                        this.updateManager.thawActiveMeshes();
                        this.updateManager.meshesShownOrHidden();
                    },
                    repaint: (rows) => {
                        const painter = this.getStylePainter();
                        for (const row of rows) {
                            painter?.queue("node", row);
                        }

                        this.renderManager.requestFrame();
                    },
                    resized: (row) => {
                        // a `Node` resized has its edges measured again (`remeasureEdgesOf`); a row has no `Node` to say so (#9857)
                        this.updateManager.placeEdgesOfRow(row);
                        if (this.layoutManager.layoutEngine?.wakeForResize() === true) {
                            this.layoutManager.running = true;
                        }
                    },
                    edgeEndsChanged: (row) => {
                        this.updateManager.placeEdgesOfRow(row);
                    },
                    haloOf: (row) =>
                        Node.rowHalo(
                            this.dataManager.meshCache,
                            row.paintedSourceMesh,
                            row.paint.style.effect?.halo,
                            this.styles.config.graph.selection ?? DEFAULT_SELECTION_STYLE,
                            this.getViewMode() === "2d",
                            row.borderReach,
                        ),
                    borderOf: ({ sourcePaint: paint, paintedSourceMesh }) =>
                        NodeMesh.borderSourceOf(
                            this.dataManager.meshCache,
                            {
                                styleId: paint.meshKey,
                                is2D: this.getViewMode() === "2d",
                                size: paint.style.shape?.size ?? 0,
                            },
                            { shape: paint.style.shape, border: paint.style.border },
                            paintedSourceMesh,
                            this.scene,
                        )?.source ?? null,
                },
                this.scene,
            );
            this.#edgeRowLines = new EdgeRowLines({
                scene: this.scene,
                cache: this.dataManager.meshCache,
                rows: places,
                lean: () => this.leansLines(),
                requestFrame: () => {
                    this.renderManager.requestFrame();
                },
                settled: () => !this.isRunning() || this.layoutManager.layoutEngine?.isSettled !== false,
                outside: (row, centre) => {
                    // a row a `Node` draws (one dragged, read or hovered) is measured by that `Node`, building none
                    const measure =
                        this.#nodeBatches?.columnRowOf(row) ??
                        dataManagerInternals.builtNodeAtRow(this.dataManager, row);
                    return measure === undefined ? null : edgeInternals.outside(measure, centre);
                },
                edgesJoining: (source, target) => dataManagerInternals.edgesJoining(this.dataManager, source, target),
                refused: (row) => {
                    this.getStylePainter()?.queue("edge", row);
                    this.renderManager.requestFrame();
                },
            });
            const batches = this.#nodeBatches;
            const target = new NodeIdTarget(this.scene, {
                positionTexture: () => places.positionTexture,
                requestFrame: () => {
                    this.renderManager.requestFrame();
                },
            });
            this.#nodeIds = target;
            useNodeIdTarget(this.scene, {
                target,
                // The id alone: a row with no `Node` is hovered as a row (`#rowHover`), building none (issue #11213).
                nodeIdAt: (row) => this.dataManager.nodeIdAtRow(row),
                hiddenRows: () => batches.hiddenRows(),
            });
            nodePointerRosterOf(this.scene).rows = this.#rowHover();
            this.#edgeIds = new EdgeIdTarget(this.scene, {
                positionTexture: () => places.positionTexture,
                edges: () => this.builtEdges(),
                rowLines: () => this.#edgeRowLines,
                root: () => this.scene.getTransformNodeByName("graph-root"),
                moves: (settle) => (settle ? places.settledMoves() : places.moves),
                requestFrame: () => {
                    this.renderManager.requestFrame();
                },
            });
            useEdgeIdTarget(this.scene, this.#edgeIds);
        } else if (!batched && this.#nodeBatches !== null) {
            pulledCapHosts.delete(this.scene);
            const roster = nodePointerRosterOf(this.scene);
            leaveRow(roster);
            roster.rows = undefined;
            useEdgeIdTarget(this.scene, null);
            this.#edgeIds?.dispose();
            this.#edgeIds = null;
            useNodeIdTarget(this.scene, null);
            this.#nodeIds?.dispose();
            this.#nodeIds = null;
            this.#edgeRowLines?.clear();
            this.#edgeRowLines = null;
            this.#nodeBatches.dispose();
            this.#nodeBatches = null;
            // the Nodes built under batches (a read, a hover) draw in row order with the rest (`drawInRowOrder`)
        }

        // Plain edges are pulled on "batched" (`Edge.pullsLine`): repaint them when that changes.
        const pulls = this.#nodeBatches !== null;
        if (pulls !== this.#edgesPulled) {
            this.#edgesPulled = pulls;
            for (const edge of this.builtEdges()) {
                edge.updateStyle();
            }

            // A rebuilt placed line is placed by the next edge walk.
            this.updateManager.forceEdgeWalk();
            this.updateManager.meshesAdded();
        }

        this.renderManager.requestFrame();
    }

    /**
     * How a hover reaches a row the batches draw with no `Node`: the selection and the `node-hover` event hear it from
     * the row's own data, building no `Node` unless the row's tooltip needs one to be drawn (issue #11213).
     * @returns The row hover.
     */
    #rowHover(): RowHover {
        const rowOf = (id: NodeIdType): number => dataManagerInternals.rowOf(this.dataManager, id);
        return {
            nodeFor: (id) => {
                const row = rowOf(id);
                // A tooltip is no part of a row's paint (issue #11206): asked of the painter, as `Node.tooltipText` asks.
                return drawnText(this.getStylePainter().nodeTooltip(row)) === undefined
                    ? undefined
                    : this.dataManager.nodeAtRow(row);
            },
            enter: (id, drawn) => {
                // Where a `Node` drawn by a batch says it is (`NodeDragHandler.drawnNow`), read off the row table.
                const at = drawn === undefined ? this.nodeScreenPosition(id) : undefined;
                const least = HOVER_RADIUS_PX * this.engine.getHardwareScalingLevel();
                this.selectionManager.hover(
                    id,
                    drawn ?? (at === undefined ? undefined : { x: at.x, y: at.y, radius: Math.max(at.radius, least) }),
                );
                this.eventManager.emitNodeEvent("node-hover", {
                    nodeId: id,
                    data: dataManagerInternals.unbuiltRecord(this.dataManager, rowOf(id)) ?? {},
                });
            },
            leave: (id) => {
                this.selectionManager.leave(id);
            },
        };
    }

    /**
     * Start keeping the row tables, or get them if they are kept already. The `"batched"` path
     * draws from them; otherwise only tests and the benchmark harness open them.
     * @returns The tables.
     * @internal
     */
    openRowTable(): RowTable {
        if (this.#rowTable === null) {
            this.#rowTable = new RowTable(this.scene, () => this.dataManager[WRITABLE_LANE]);
            const table = this.#rowTable;
            table.replaced(null, dataManagerInternals.builtNodes(this.dataManager));
            openRowScan(
                this.scene,
                // the scan reads a landing the lane owes ahead, and writes it for no row (issue #11867)
                {
                    get rows() {
                        return table.rows;
                    },
                    get rowBounds() {
                        return table.scanBounds;
                    },
                    centerOf: (row) => table.centerOf(row),
                },
                (row) => this.dataManager.nodeAtRow(row),
                this.renderManager.graphRoot,
                (row) => this.#nodeBatches?.columnRowOf(row) ?? this.dataManager.nodeAtRow(row),
            );
        }

        return this.#rowTable;
    }

    /**
     * Get the MeshCache instance used for mesh instancing.
     * @returns The MeshCache instance
     */
    getMeshCache(): MeshCache {
        return this.dataManager.meshCache;
    }

    /**
     * Get the Babylon.js Scene instance.
     * @returns The Scene instance
     */
    getScene(): Scene {
        return this.scene;
    }

    /**
     * Get the StatsManager instance for performance metrics.
     * @returns The StatsManager instance
     */
    getStatsManager(): StatsManager {
        return this.statsManager;
    }

    /**
     * Get the SelectionManager instance for handling node selection.
     * @returns The SelectionManager instance
     */
    getSelectionManager(): SelectionManager {
        return this.selectionManager;
    }

    /**
     * Get the EventManager instance for event handling.
     * @returns The EventManager instance
     */
    getEventManager(): EventManager {
        return this.eventManager;
    }

    /**
     * Get the acceleration controller this graph owns, for a manager reached through GraphContext.
     * @returns The acceleration controller
     * @since 2.0.0
     */
    getAcceleration(): AccelerationController {
        return this.acceleration;
    }

    /**
     * The row table an accelerated layout fills: only under renderPath "batched". On a device shared
     * with the accelerator it copies each landing on the card; on any other renderer `device` is null and
     * it sends each landing's drawn rows as its readback brought them.
     * @returns The table and the device, or null.
     * @internal
     */
    getDrawnTarget(): DrawnTarget | null {
        const { engine } = this;
        const table = this.#rowTable;
        if (!this.#batchesDraw() || table === null) {
            return null;
        }

        const shared = engine instanceof RecoveringWebGPUEngine && engine.sharesDevice;
        const device = shared ? engine.deviceNow() : null;
        if (shared && device === null) {
            return null;
        }

        // A transition draws its movers off their lanes, every frame, so the ring would only be overwritten.
        const suspended = transitionsOf(this.layoutManager)?.active === true;
        // On a device of its own (WebGL, or WebGPU not shared) the layout reads its drawn rows back instead.
        return { table, device, suspended };
    }

    // ============================================================================
    // SELECTION API
    // ============================================================================

    /**
     * Get the currently selected node.
     *
     * Superseded by `session.selection.nodes`, which is the whole selection rather than the first
     * node of it: this answers with one render object, and a selection now holds any number of
     * nodes and edges. It keeps working, and returns the first selected node.
     * @returns The first selected node, or null if nothing is selected.
     * @see {@link Graph.select} to change the selection.
     */
    getSelectedNode(): Node | null {
        return this.selectionManager.getSelectedNode();
    }

    /**
     * Select a node by its ID, replacing whatever was selected before.
     *
     * Superseded by {@link Graph.select}, which takes the same five set operations over every way
     * of naming elements. This is `select({ nodes: [nodeId] }, "replace")` with a render-object
     * lookup in front of it, and it keeps working because it is what a click has always done.
     * @remarks
     * Selection triggers a `selection-changed` event. Only one node is selected by this call;
     * it replaces any previous selection.
     *
     * Selection is often used to:
     * - Show a details panel with node information
     * - Highlight the node and its connections
     * - Enable context-specific actions
     * @param nodeId - The ID of the node to select
     * @returns True if the node was found and selected, false if not found
     * @since 1.0.0
     * @see {@link deselectNode} to clear selection
     * @see {@link getSelectedNode} to get current selection
     * @see {@link https://graphty.app/storybook/graphty-element/?path=/story/selection--mode-3-d | Selection Examples}
     * @example
     * ```typescript
     * // Select a node and show its details
     * if (graph.selectNode('node-123')) {
     *   const node = graph.getSelectedNode();
     *   console.log('Selected:', node.data);
     *   showDetailsPanel(node);
     * }
     *
     * // Handle click events for selection
     * graph.on('node-click', ({ node }) => {
     *   graph.selectNode(node.id);
     * });
     * ```
     */
    selectNode(nodeId: string | number): boolean {
        return this.selectionManager.selectById(nodeId);
    }

    /**
     * Deselect the currently selected node.
     *
     * Superseded by `session.selection.clear()`, which empties both sets. This clears the node
     * half through the same model and keeps working.
     * @remarks
     * Clears the current selection and triggers a `selection-changed` event.
     * If no node is selected, this is a no-op.
     * @since 1.0.0
     * @see {@link selectNode} to select a node
     * @see {@link getSelectedNode} to check current selection
     * @example
     * ```typescript
     * // Clear selection programmatically
     * graph.selectNode("node-123");
     * graph.deselectNode();
     * console.log(graph.getSelectedNode()); // null
     *
     * // Clear selection on escape key
     * document.addEventListener('keydown', (e) => {
     *   if (e.key === 'Escape') {
     *     graph.deselectNode();
     *   }
     * });
     * ```
     */
    deselectNode(): void {
        this.selectionManager.deselect();
    }

    /**
     * Check if a specific node is currently selected.
     *
     * Answered from the selection masks, so it is one array read and it is true for EVERY
     * selected node rather than only the first one. Superseded by `session.selection.has`, which
     * answers the same question for an edge too.
     * @param nodeId - The ID of the node to check.
     * @returns True if the node is selected, false otherwise.
     */
    isNodeSelected(nodeId: string | number): boolean {
        return this.session.selection.has(nodeId);
    }

    /**
     * Change what is selected.
     *
     * The one selection verb: five set operations over every way of naming elements -- a list of
     * ids, a pasted column, a neighborhood, a scope, the top twenty of a finished run. Selecting
     * a second node, selecting an edge and inverting a selection are all this call, which is why
     * it supersedes {@link Graph.selectNode} and {@link Graph.deselectNode}.
     * @param target - What to select.
     * @param op - What to do with it; replaces the selection when absent, which is what a click
     *     does.
     * @returns What changed: what joined, what left, and what the selection holds now.
     */
    select(target: SelectionTarget, op?: SelectionOp): Promise<SelectionDelta> {
        return this.session.selection.apply(target, op);
    }

    /**
     * The drawn nodes whose centers lie inside a polygon on the canvas: the `{ region }` selection
     * target. With a row table open it is one typed walk over `rowBounds`; otherwise each node is
     * placed as `nodeScreenPosition` places it.
     * @param polygon - The polygon, in CSS pixels from the canvas's top-left corner.
     * @returns The nodes' ids.
     */
    private nodesInRegion(polygon: readonly CanvasPoint[]): NodeId[] {
        const ids: NodeId[] = [];
        const scan = rowScanOf(this.scene);
        if (scan !== undefined) {
            for (const row of scan.rowsInRegion(polygon)) {
                const id = this.dataManager.nodeIdAtRow(row);
                if (id !== undefined) {
                    ids.push(id);
                }
            }

            return ids;
        }

        const camera = this.scene.activeCamera;
        if (!camera) {
            return ids;
        }

        const project = screenProjector(this.scene, camera);
        const view = camera.getViewMatrix().m;
        for (const node of this.dataManager.nodes.values()) {
            regionWork.nodes++;
            if (node.getRenderState() !== "visible") {
                continue;
            }

            node.drawnWorldMatrix(true);
            const centre = node.drawnWorldPosition;
            const depth = centre.x * view[2] + centre.y * view[6] + centre.z * view[10] + view[14];
            const { x, y } = project(centre);
            if (depth >= camera.minZ && insidePolygon(polygon, x, y)) {
                ids.push(node.id);
            }
        }

        return ids;
    }

    /**
     * Set up a scene pointer observer to handle background clicks for deselection.
     * When the user clicks on an area with no node, the current selection is cleared.
     */
    private setupBackgroundClickHandler(): void {
        // Track click state to distinguish from drags
        let clickStartTime = 0;
        let clickStartPos = { x: 0, y: 0 };
        const CLICK_MAX_DURATION_MS = 300;
        const CLICK_MAX_MOVEMENT_PX = 5;

        this.scene.onPrePointerObservable.add((pointerInfo) => {
            // Skip in XR mode - XR has its own input handling
            if (inXR(this.scene)) {
                return;
            }

            if (pointerInfo.type === PointerEventTypes.POINTERDOWN) {
                clickStartTime = pointerEventTime(pointerInfo.event);
                clickStartPos = {
                    x: this.scene.pointerX,
                    y: this.scene.pointerY,
                };
            } else if (pointerInfo.type === PointerEventTypes.POINTERUP) {
                // Check if this was a click (short duration, minimal movement)
                // From the events' own stamps: a quick click whose pointerup waited behind a busy
                // frame is still a click (see pointerEventTime).
                const duration = pointerEventTime(pointerInfo.event) - clickStartTime;
                const dx = this.scene.pointerX - clickStartPos.x;
                const dy = this.scene.pointerY - clickStartPos.y;
                const distance = Math.hypot(dx, dy);

                if (duration < CLICK_MAX_DURATION_MS && distance < CLICK_MAX_MOVEMENT_PX) {
                    this.session.selection.byInput("click", () => {
                        this.handleBackgroundClick(pointerInfo.event);
                    });
                }
            }
        });

        // Shift and a drag on empty canvas, when `selection.region` turns it on.
        attachRegionGesture({
            scene: this.scene,
            shape: () => this.styles.config.behavior.selection.region,
            onNode: (x, y) => pickNodeId(this.scene, x, y) !== undefined,
            holdCamera: (held) => {
                if (held) {
                    this.camera.temporarilyDisableInput();
                } else {
                    this.camera.temporarilyEnableInput();
                }
            },
            select: (polygon) => {
                this.session.selection.byInput("box", () =>
                    this.session.selection.applyNow({ region: { polygon } }, "add", "user"),
                );
            },
        });

        // The nodes' shared observer goes in right after this one, where the first node's own
        // observers used to be, so a node's handlers still hear an event after the background does.
        // Their shared action manager is made here too, so it belongs to the scene from the start.
        // Under "batched" it waits for the first object row's mesh: until a mesh has an action,
        // Babylon runs no pick on a move (design/rendering/row-renderer.md 4.4).
        const nodeRoster = nodePointerRosterOf(this.scene);
        nodeRoster.hoverWhileDragging = () => this.styles.config.behavior.camera.hoverWhileDragging;
        if (!this.#batchesDraw()) {
            nodeActionManagerOf(this.scene);
        }

        // The pointer says a line can be clicked, as Babylon already says it over a node (each
        // node mesh has pointer triggers, so Babylon sets `hoverCursor` there). Lines are thin
        // instances of an unpickable batch, so Babylon never sees them: on every move it has just
        // restored `defaultCursor`, and this sets `hoverCursor` back when the pointer is over a line.
        let edgeHoverMoves = 0;
        // The newest move whose answer was heard: an older read landing later is dropped, but a
        // pointer that keeps moving still hears each read one late, instead of never (#8016).
        let edgeHoverHeard = 0;
        // The pointer leaving the canvas ends an edge hover; a read still under way for an earlier move is dropped.
        const leaveEdge = (): void => {
            edgeHoverHeard = edgeHoverMoves;
            this.#hoverEdge(undefined, 0, 0);
        };
        this.scene.onPointerObservable.add((pointerInfo) => {
            const move = ++edgeHoverMoves;
            const canvas = this.scene.getEngine().getInputElement();
            const { buttons } = pointerInfo.event as { buttons?: number };
            const { pointerX: x, pointerY: y } = this.scene;
            // Whether a node is under the pointer is read from what Babylon picked (a mesh with pointer
            // actions) and from the nodes' own hover (a batched row), never from the cursor: a consumer
            // may handle cursors itself (`doNotHandleCursors`) or give nodes the default cursor.
            if (
                !canvas ||
                (buttons ?? 0) !== 0 ||
                nodeRoster.overId !== undefined ||
                this.scene.meshUnderPointer?._getActionManagerForTrigger()?.hasPointerTriggers === true ||
                (this.scene.metadata as GraphSceneMetadata | null)?.xrHelper?.baseExperience?.state === WebXRState.IN_XR
            ) {
                // Over a node, in a drag or in XR: no edge is hovered.
                leaveEdge();
                return;
            }

            const over = (edgeId: EdgeId | undefined): void => {
                if (move <= edgeHoverHeard) {
                    return;
                }

                edgeHoverHeard = move;
                if (edgeId !== undefined && !this.scene.doNotHandleCursors) {
                    canvas.style.cursor = this.scene.hoverCursor;
                }

                if (edgeId !== undefined) {
                    canvas.addEventListener("pointerleave", leaveEdge);
                }

                this.#hoverEdge(edgeId, x, y);
            };
            const edgeId = hoverEdgeAt(
                this.scene,
                () => this.builtEdges(),
                x,
                y,
                this.pickProjection(),
                this.rowLinePicks(),
            );
            if (edgeId instanceof Promise) {
                void edgeId.then(over);
            } else {
                over(edgeId);
            }
        }, PointerEventTypes.POINTERMOVE);

        // A hovered edge's tooltip is kept true while the pointer is still (removed edge, restyle, layout, camera).
        this.scene.onBeforeRenderObservable.add(() => {
            this.#syncHoveredEdge();
        });

        // The pointer cursor over a close button, put back when the pointer leaves it. Only the
        // cursor this set is put back, so nothing else's cursor is touched.
        let overClose = false;
        this.scene.onPointerObservable.add((pointerInfo) => {
            if (pointerInfo.type !== PointerEventTypes.POINTERMOVE || (!overClose && !hasCloseLabels(this.scene))) {
                return;
            }

            const { pointerX: x, pointerY: y } = this.scene;
            const picked = pickCloseLabel(this.scene, x, y);
            const close = picked ? closeRectOnScreen(picked) : undefined;
            const over = close !== undefined && inRect(close, x, y);
            if (over !== overClose) {
                overClose = over;
                this.canvas.style.cursor = over ? "pointer" : this.scene.defaultCursor;
            }
        });
    }

    /**
     * The edge the pointer is over: how far along it the pointer met it, and the tooltip drawn for it
     * when a style layer gave it one, with what it was drawn from so a change to any of it is seen.
     */
    #hoveredEdge: EdgeHover | undefined;

    /**
     * The pointer is over an edge, or over none. Arriving at an edge emits `edge-hover` and draws the
     * edge's tooltip (`edge.tooltip`) where the pointer met the line; leaving it takes the tooltip down.
     * The same on both render paths: an edge drawn with no `Edge` is read from its row and none is built.
     * @param edgeId - The edge, or undefined for none.
     * @param x - The pointer's x on the canvas, in CSS pixels.
     * @param y - The pointer's y on the canvas, in CSS pixels.
     */
    #hoverEdge(edgeId: EdgeId | undefined, x: number, y: number): void {
        if (edgeId === this.#hoveredEdge?.id) {
            return;
        }

        this.#hoveredEdge?.tooltip?.dispose();
        this.#hoveredEdge = undefined;
        if (edgeId === undefined) {
            return;
        }

        const at = dataManagerInternals.edgeRowOf(this.dataManager, edgeId);
        const hovered: EdgeHover = {
            id: edgeId,
            ...(at === undefined ? { along: 0.5, offset: Vector3.Zero() } : this.#whereOnEdge(at.ends, x, y)),
            camera: null,
            block: undefined,
            words: undefined,
            anchor: Vector3.Zero(),
            tooltip: undefined,
        };
        this.#hoveredEdge = hovered;
        if (at !== undefined) {
            this.#drawEdgeTooltip(hovered, at.row, at.ends);
        }

        this.eventManager.emitEdgeEvent("edge-hover", {
            edgeId,
            ...(hovered.tooltip === undefined ? {} : { tooltip: hovered.words }),
        });
    }

    /**
     * Keep the hovered edge's tooltip true while the pointer is still: it goes when the edge does, is
     * drawn again when its words, its style or the camera change, and follows the edge as a layout
     * moves it. Runs before each frame, and costs nothing while no edge is hovered.
     */
    #syncHoveredEdge(): void {
        const hovered = this.#hoveredEdge;
        if (hovered === undefined) {
            return;
        }

        const at = dataManagerInternals.edgeRowOf(this.dataManager, hovered.id);
        if (at === undefined) {
            this.#hoverEdge(undefined, 0, 0);
            return;
        }

        const { block, words } = this.#edgeTooltipWanted(hovered.id, at.row);
        if (hovered.camera !== this.scene.activeCamera || words !== hovered.words || !isEqual(block, hovered.block)) {
            hovered.tooltip?.dispose();
            hovered.tooltip = undefined;
            this.#drawEdgeTooltip(hovered, at.row, at.ends);
            return;
        }

        const point = hovered.tooltip && this.#pointOnEdge(at.ends, hovered);
        if (hovered.tooltip && point && !point.equalsWithEpsilon(hovered.anchor)) {
            hovered.anchor.copyFrom(point);
            hovered.tooltip.reattach();
        }
    }

    /**
     * What an edge's tooltip says and how it looks, as the style stack resolves it now.
     * @param edgeId - The edge.
     * @param row - The edge's row.
     * @returns The block (a copy of its own) and the words, each undefined when there is no tooltip.
     */
    #edgeTooltipWanted(
        edgeId: EdgeId,
        row: number,
    ): { block: RichTextStyleType | undefined; words: string | undefined } {
        const block = this.stylePainter.owns ? drawnText(this.stylePainter.edgePaint(row)?.style.tooltip) : undefined;
        if (block === undefined) {
            return { block: undefined, words: undefined };
        }

        const data = dataManagerInternals.builtEdges(this.dataManager).get(edgeId)?.data;
        const words = labelTextOf(data, block);
        // CLONED: the block belongs to a paint the painter rebuilds on every call (Node.syncTooltip).
        return { block: cloneDeep(block), words: words === "" ? undefined : words };
    }

    /**
     * Draw the hovered edge's tooltip as the style stack resolves it now, on the edge where the pointer met it.
     * @param hovered - The hover, whose camera, block, words, anchor and tooltip this sets.
     * @param row - The edge's row.
     * @param ends - The rows of the edge's two nodes.
     */
    #drawEdgeTooltip(hovered: EdgeHover, row: number, ends: readonly [number, number]): void {
        const { block, words } = this.#edgeTooltipWanted(hovered.id, row);
        hovered.camera = this.scene.activeCamera;
        hovered.block = block;
        hovered.words = words;
        const point = this.#pointOnEdge(ends, hovered);
        if (block === undefined || words === undefined || point === undefined) {
            return;
        }

        hovered.anchor.copyFrom(point);
        const location = block.location ?? "top-right";
        const label = new RichTextLabel(this.scene, {
            ...richTextLabelOptions(block, {
                text: words,
                attachTo: hovered.anchor,
                attachPosition: location === "automatic" ? "top" : location,
                attachOffset: block.attachOffset ?? 0,
            }),
            onTop: true,
        });
        // Under the pointer: it must not take the pointer from the edge or a node beneath it.
        if (label.labelMesh) {
            label.labelMesh.isPickable = false;
        }

        hovered.tooltip = label;
    }

    /**
     * Where on an edge the pointer meets it: the point under the pointer at the depth of the edge's middle
     * (on screen, where the pointer met the line), as how far along the edge it is and how far off the
     * straight run between the ends, so the point can follow the edge as it moves.
     * @param ends - The rows of the edge's two nodes.
     * @param x - The pointer's x on the canvas, in CSS pixels.
     * @param y - The pointer's y on the canvas, in CSS pixels.
     * @returns 0 at the first end and 1 at the second, and the offset; the middle when the ends are not drawn.
     */
    #whereOnEdge(ends: readonly [number, number], x: number, y: number): { along: number; offset: Vector3 } {
        const camera = this.scene.activeCamera;
        const [a, b] = ends.map((row) => this.#rowWorldCentre(row));
        if (!camera || a === undefined || b === undefined) {
            return { along: 0.5, offset: Vector3.Zero() };
        }

        const ray = this.scene.createPickingRay(x, y, Matrix.Identity(), camera);
        const middle = a.add(b).scaleInPlace(0.5);
        const point = ray.origin.add(ray.direction.scale(Vector3.Dot(middle.subtract(ray.origin), ray.direction)));
        const line = b.subtract(a);
        const length2 = line.lengthSquared();
        const along = length2 === 0 ? 0.5 : Math.min(1, Math.max(0, Vector3.Dot(point.subtract(a), line) / length2));
        return { along, offset: point.subtract(Vector3.Lerp(a, b, along)) };
    }

    /**
     * The point on an edge where the pointer met it, where the edge's ends are drawn now.
     * @param ends - The rows of the edge's two nodes.
     * @param where - How far along the edge, and how far off its straight run.
     * @param where.along - 0 at the first end, 1 at the second.
     * @param where.offset - Off the straight run between the ends.
     * @returns The point, or undefined when the edge's ends are not drawn.
     */
    #pointOnEdge(ends: readonly [number, number], where: { along: number; offset: Vector3 }): Vector3 | undefined {
        const [a, b] = ends.map((row) => this.#rowWorldCentre(row));
        return a === undefined || b === undefined
            ? undefined
            : Vector3.Lerp(a, b, where.along).addInPlace(where.offset);
    }

    /**
     * Where a node row is drawn in the world, building no `Node` for a row a batch draws.
     * @param row - The node's row.
     * @returns The center, or undefined when the row is not drawn.
     */
    #rowWorldCentre(row: number): Vector3 | undefined {
        const node = dataManagerInternals.builtNodeAtRow(this.dataManager, row);
        if (node !== undefined) {
            node.drawnWorldMatrix(true);
            return node.drawnWorldPosition.clone();
        }

        return this.#columnSpots([row]).next().value?.centre;
    }

    /**
     * A click on the canvas. A click on a node is the node's own handler's. On a label with a
     * close button it deselects only on the x, and anywhere else on that label does nothing. On
     * an edge it selects the edge (Shift adds it; Ctrl or Cmd adds it or takes it out); on empty canvas it clears the selection. A
     * right-click asks for a menu about the selection, so it keeps a selection that holds its
     * edge, and on empty canvas it clears nothing.
     * @param event - The pointer event: which button, and which modifier keys were held.
     */
    private handleBackgroundClick(event: ClickModifiers): void {
        const { pointerX: x, pointerY: y } = this.scene;
        // Each pick walks every mesh on the "objects" path: only a scene with a close button looks for one.
        if (hasCloseLabels(this.scene) && this.handledOnCloseLabel(x, y)) {
            return;
        }

        // The press already picked here; released at the same point, its answer stands.
        const { pressed } = nodePointerRosterOf(this.scene);
        const node = pressed !== null && pressed.x === x && pressed.y === y ? pressed.id : pickNodeId(this.scene, x, y);
        if (node !== undefined) {
            return;
        }

        // On the "batched" path on WebGPU the edge can be known only once the edge ID target is read back.
        const edgeId = clickEdgeAt(
            this.scene,
            () => this.builtEdges(),
            x,
            y,
            this.pickProjection(),
            this.rowLinePicks(),
        );
        if (edgeId instanceof Promise) {
            void edgeId.then((id) => {
                this.clickAt(id, x, y, event);
            });
        } else {
            this.clickAt(edgeId, x, y, event);
        }
    }

    /**
     * The rest of {@link handleBackgroundClick}, once the edge under the click is known.
     * @param edgeId - The edge, or undefined for none.
     * @param x - The pointer's x on the canvas.
     * @param y - The pointer's y on the canvas.
     * @param event - The pointer event.
     */
    private clickAt(edgeId: EdgeId | undefined, x: number, y: number, event: ClickModifiers): void {
        const secondary = event.button === 2;
        if (edgeId === undefined) {
            const outline = this.renderManager.pickGroupOutline(x, y);
            if (outline === null) {
                this.clickEmptyCanvas(x, y, secondary);
            } else {
                this.clearSelectionOnPrimary(secondary);
                this.session.groupOutlineClick(outline);
            }
            return;
        }

        if (!(secondary && this.session.selection.edges.includes(edgeId))) {
            let op: "toggle" | "add" | "replace" = "replace";
            if (event.ctrlKey === true || event.metaKey === true) {
                op = "toggle";
            } else if (event.shiftKey === true) {
                op = "add";
            }
            this.session.selection.applyNow({ edges: [edgeId] }, op, "user");
        }
        const ends = this.session.data.edge(edgeId);
        this.eventManager.emitEdgeEvent("edge-click", {
            edgeId,
            source: ends?.source,
            target: ends?.target,
            button: event.button ?? 0,
            modifiers: {
                shift: event.shiftKey === true,
                ctrl: event.ctrlKey === true,
                alt: event.altKey === true,
                meta: event.metaKey === true,
            },
        });
        this.session.elementClick({ edge: edgeId });
    }

    /**
     * A click on empty canvas: a primary click clears the selection; either reports the click.
     * @param x - The pointer's x on the canvas.
     * @param y - The pointer's y on the canvas.
     * @param secondary - Whether it was the secondary button.
     */
    private clickEmptyCanvas(x: number, y: number, secondary: boolean): void {
        this.clearSelectionOnPrimary(secondary);
        this.session.emptyClick({ x, y, secondary });
    }

    /**
     * A click on a label that draws a close button: on the x it clears the selection, and anywhere
     * else on that label it does nothing at all.
     * @param x - The pointer's x on the canvas.
     * @param y - The pointer's y on the canvas.
     * @returns True when the click landed on such a label, so nothing else answers it.
     */
    private handledOnCloseLabel(x: number, y: number): boolean {
        const picked = pickAsDrawn(this.scene, x, y);
        if (!(picked instanceof AbstractMesh) || !isCloseLabel(picked)) {
            return false;
        }

        const close = closeRectOnScreen(picked);
        if (close !== undefined && inRect(close, x, y)) {
            this.selectionManager.deselect();
        }

        return true;
    }

    /**
     * A click away from any node or edge clears the selection: the node selection, and the
     * session's edges when it holds any. A secondary (right) click clears nothing, since it asks
     * for a menu about the selection.
     * @param secondary - Whether the click was a secondary one.
     */
    private clearSelectionOnPrimary(secondary: boolean): void {
        if (secondary) {
            return;
        }

        this.selectionManager.deselect();
        if (this.session.selection.edges.length > 0) {
            this.session.selection.clear();
        }
    }

    /**
     * Check if the graph is in 2D mode (deprecated - use getViewMode instead).
     * @returns True if in 2D mode, false otherwise
     * @deprecated Use getViewMode() === "2d" instead
     */
    is2D(): boolean {
        return this.dimension() === "2d";
    }

    /**
     * Get the current view mode.
     * Returns the viewMode from config (always set due to default value).
     * @returns The current view mode ("2d", "3d", "ar", or "vr")
     */
    getViewMode(): ViewMode {
        return this.styles.config.graph.viewMode;
    }

    /**
     * Put the scene into the view the graph was CONFIGURED to open in, as opposed to switching it
     * out of the one it is already drawing.
     *
     * WHY THE ELEMENT NEEDED THIS AT ALL. `setupCameras` ends with an unconditional
     * `activateCamera("orbit")` and RenderManager is handed no configuration, so a freshly built
     * scene was always perspective 3D no matter what the `layout` slice's dimension said. The
     * other route to the orthographic camera is the `layout` hook, which is a TRANSITION: it
     * clears the mesh cache, rebuilds every node and edge, and reframes the camera. A graph whose
     * opening state is 2D has nothing to transition from -- there are no meshes yet -- and a
     * consumer who wrote `<graphty-element view-mode="2d">` got a graph that reported "2d" from
     * every property while drawing through a perspective camera, spreading the layout through
     * three dimensions and building every edge as a 3D tube.
     *
     * WHY HERE. This runs immediately before `markCategoryCompleted("style-init")`, and the
     * position is load-bearing: `data-add` depends on `style-init`, so no node or edge mesh can be
     * built until that line runs, and `EdgeMesh.is2DMode` needs BOTH the orthographic camera and
     * `scene.metadata.twoD` already in place when the first edge mesh is created. It is also
     * where the configured background reaches the scene, a few lines below, for the same reason:
     * a setting the consumer made before the element was attached becomes real once, at init.
     *
     * IT ESTABLISHES A STATE RATHER THAN CHANGING ONE, which is why it does none of the
     * transition's work.
     *
     * AR AND VR OPEN AS 3D, deliberately. Entering an immersive session is `requestSession`,
     * which browsers only grant inside a user gesture, so it cannot happen during init; the
     * XR session manager is merely constructed later in `init()`, and the session begins when a
     * consumer calls `setViewMode` from a click.
     */
    private applyOpeningViewMode(): void {
        const twoD = this.dimension() === "2d";
        this.writeSceneDimension(twoD);
        this.camera.activateCamera(twoD ? "2d" : "orbit");
    }

    /**
     * The dimension the `layout` slice holds: the one home of 2D versus 3D.
     * @returns "2d" or "3d".
     */
    private dimension(): "2d" | "3d" {
        return (this.dispatcher().state.layout ?? DEFAULT_LAYOUT).dimension;
    }

    /**
     * Record in the scene whether it is drawn flat, which the edge meshes read. The only writer of
     * `scene.metadata.twoD`: the `layout` hook and the opening view call it, from the slice.
     * @param twoD - Whether the scene is 2D.
     */
    private writeSceneDimension(twoD: boolean): void {
        this.scene.metadata ??= {};
        const metadata = this.scene.metadata as GraphSceneMetadata;
        const was = metadata.viewMode;
        metadata.twoD = twoD;
        keepLabelDepth(this.scene, twoD);
        metadata.viewMode = this.viewSettings.graph.immersive ?? (twoD ? "2d" : "3d");
        if (was !== undefined && was !== metadata.viewMode) {
            // The drawing mode switched: a tour playing ends, and every view is judged again.
            this.#endTour("mode-changed");
            this.eventManager.emit("views-changed", {});
        }
    }

    /**
     * Whether the scene already draws a value of the `layout` slice in its dimension.
     * @param choice - The value.
     * @returns True when nothing about the scene needs to change for it.
     */
    private sceneDrawn(choice: LayoutChoice): boolean {
        return ((this.scene.metadata as GraphSceneMetadata | null)?.twoD === true) === (choice.dimension === "2d");
    }

    /**
     * Frame the graph as the project setting `framing` says, and frame it again if the element frames on its own.
     */
    private applyFraming(): void {
        this.updateManager.framing = this.session.config.framing;
        this.autoFrame();
    }

    /**
     * Turn the 2D view as the project setting `viewRotation` says.
     * @param reframe - Whether to frame the turned drawing again, when the view is 2D and the
     *     element frames on its own initiative.
     */
    private applyViewRotation(reframe: boolean): void {
        const twoD = this.camera.getController("2d");
        if (!(twoD instanceof TwoDCameraController)) {
            return;
        }

        twoD.rotation = ((this.session.config.viewRotation ?? 0) * Math.PI) / 180;
        this.updateManager.viewMoved();
        if (reframe && (this.scene.metadata as GraphSceneMetadata | null)?.twoD === true) {
            this.autoFrame();
        }
    }

    /**
     * Frame the graph on the element's own initiative -- after a data load, a new layout, or the
     * first settlement -- unless framing was switched off with {@link setAutoFrame} or the
     * configuration placed the camera itself with `startingCameraDistance`. An explicit
     * `zoomToFit()` is not affected.
     * @returns True when a framing was asked for.
     */
    private autoFrame(): boolean {
        this.#cameraPlaced = false;
        if (this.#autoFrame && this.styles.config.graph.startingCameraDistance === undefined) {
            this.updateManager.enableZoomToFit();
            return true;
        }

        return false;
    }

    /**
     * Rebuild the labels, node glyphs and text annotations drawn in font families that have just
     * loaded, so they show and measure the loaded face rather than its fallback, and frame the graph again for their new size unless the
     * camera was placed since the element last framed it. Nothing is rebuilt when no label uses them.
     * @param families - The families that loaded, as `fontFamilies` gives them.
     */
    private refreshFonts(families: ReadonlySet<string>): void {
        // Glyphs are shared by style through the mesh cache: forget them once, and each node builds its own again.
        forgetGlyphs(this.dataManager.meshCache, families);
        let rebuilt = this.#annotations?.refreshFonts(families) === true;
        for (const node of dataManagerInternals.builtNodes(this.dataManager)) {
            rebuilt = node.refreshFonts(families) || rebuilt;
        }

        for (const edge of this.builtEdges()) {
            rebuilt = edge.refreshFonts(families) || rebuilt;
        }

        if (!rebuilt) {
            return;
        }

        if (!this.#cameraPlaced) {
            this.autoFrame();
        }

        this.updateManager.pending.changed();
        this.renderManager.requestFrame();
    }

    /**
     * Whether the camera was placed since the element last framed the graph on its own; see
     * `cameraPlaced` on the element.
     * @returns True once the reader zoomed, turned or panned, or the camera state was set.
     */
    isCameraPlaced(): boolean {
        return this.#cameraPlaced;
    }

    /**
     * Remember whether the camera counts as placed, for a camera set only for a moment -- a
     * screenshot's own view -- that must not count as the reader placing it.
     * @returns Puts back the placement and the first-settlement framing as they were.
     * @internal
     */
    saveCameraPlacement(): () => void {
        const placed = this.#cameraPlaced;
        const initialOwed = this.#initialCameraStateOwed;
        return () => {
            this.#cameraPlaced = placed;
            this.#initialCameraStateOwed = initialOwed;
        };
    }

    /**
     * Whether the camera frames the graph on its own after a data load or a layout change.
     * @returns True (the default) when it does
     */
    getAutoFrame(): boolean {
        return this.#autoFrame;
    }

    /**
     * Switch the camera's own framing after a data load or a layout change on or off. Off, the
     * camera stays where it is, and a re-frame already following a moving layout stops. An
     * explicit `zoomToFit()` frames the graph either way. A preference of the view, not saved in a
     * project file.
     * @param on - True to frame after each load or layout change, false to leave the camera alone.
     */
    setAutoFrame(on: boolean): void {
        this.#autoFrame = on;
        if (!on) {
            this.updateManager.stopAutoZoomToFit();
        }
    }

    /**
     * Whether the mouse wheel zooms toward the point under the pointer.
     * @returns True when it does; false (the default) when it zooms toward the view's center
     */
    getZoomToPointer(): boolean {
        return this.#zoomToPointer;
    }

    /**
     * Make the mouse wheel zoom toward the point under the pointer, so what is under the pointer
     * stays under it, or toward the view's center (the default). In 3D the point is taken on the
     * plane through the point the camera turns about. A preference of the view, not saved in a
     * project file.
     * @param on - True to zoom toward the pointer.
     */
    setZoomToPointer(on: boolean): void {
        this.#zoomToPointer = on;
        // On a map the wheel always zooms toward the pointer, as every map does.
        this.camera.setZoomToPointer(on || this.#geoFrame() !== null);
    }

    /**
     * The geographic frame the active layout published, or null under any other layout.
     * @returns The frame.
     */
    #geoFrame(): LocationMapFrame | null {
        const engine = this.layoutManager.layoutEngine as { geoFrame?: LocationMapFrame | null } | undefined;
        return engine?.geoFrame ?? null;
    }

    /**
     * The map the active geographic layout draws under the graph: its `map` option.
     * @returns The map, or undefined for the bundled world image.
     */
    #mapOption(): BasemapConfig | undefined {
        const engine = this.layoutManager.layoutEngine as { config?: { map?: BasemapConfig | null } } | undefined;
        return engine?.config?.map ?? undefined;
    }

    /** Whether the graph is now drawn over a map (edges under nodes); null before the first frame. */
    #overMap: boolean | null = null;

    /** The meshes the edge lines are drawn from, refreshed each frame while a map is drawn. */
    readonly #edgeMeshes = new Set<AbstractMesh>();

    /** The edge meshes drawn under the lines (outline and underlay bands), likewise. */
    readonly #edgeBandMeshes = new Set<AbstractMesh>();

    /** The meshes the nodes are drawn from (an instance draws through its source), likewise. */
    readonly #nodeMeshes = new Set<AbstractMesh>();

    /**
     * While a map is drawn, nodes are drawn after edges with edges writing no depth, so an arc
     * passing in front of a node never hides it. Undone when the map goes. Nodes and edges look as
     * their style layers paint them, as in every layout: a map adds no outline of its own.
     *
     * With or without a map, the opaque and alpha-tested edges are drawn after every other mesh (but
     * the nodes over a map): in 2D an edge and a group's border lie in one plane and the later drawn
     * wins where they cross, and Babylon's own order follows material creation, which for the node
     * and group shapes is async and so varied between loads, drawing a different picture each time.
     * @param frame - The active geographic frame, or null.
     */
    #drawOverMap(frame: LocationMapFrame | null): void {
        const mapped = frame !== null;
        this.#edgeMeshes.clear();
        this.#edgeBandMeshes.clear();
        this.#nodeMeshes.clear();
        if (mapped) {
            for (const node of dataManagerInternals.builtNodes(this.dataManager)) {
                this.#nodeMeshes.add(node.drawnSourceMesh);
            }
        }

        if (mapped) {
            for (const batch of this.dataManager.meshCache.nodeBatchMap.values()) {
                this.#nodeMeshes.add(batch.mesh);
            }
        }

        // A pulled line (`"batched"`) is drawn over a map as the line it stands for is.
        const { batchCacheMap, pulledBatchMap } = this.dataManager.meshCache;
        for (const [key, batch] of [...batchCacheMap, ...pulledBatchMap]) {
            this.#edgeMeshes.add(batch.mesh);
            // A band under the line (an outline a layer drew) must draw before it: with no depth written
            // the later of two meshes at one depth wins, and a band drawn last hid its line.
            if (key.includes("-outline") || key.includes("-underlay")) {
                this.#edgeBandMeshes.add(batch.mesh);
            }

            const { material } = batch.mesh;
            if (material !== null && material.disableDepthWrite !== mapped) {
                material.disableDepthWrite = mapped;
            }
        }

        // A cap is part of its edge: drawn among the nodes in material order, a cap and a node
        // meeting at one depth drew a different pixel on each render path (#9179).
        for (const mesh of arrowCapMeshes(this.scene)) {
            this.#edgeMeshes.add(mesh);
        }

        if (mapped === this.#overMap) {
            return;
        }

        this.#overMap = mapped;
        const rank = (mesh: AbstractMesh): number => {
            if (mesh.name.startsWith("graphty-flat-map") || mesh.name.startsWith("graphty-globe")) {
                return 1;
            }

            if (this.#edgeBandMeshes.has(mesh)) {
                return 2;
            }

            if (this.#edgeMeshes.has(mesh)) {
                return 3;
            }

            return this.#nodeMeshes.has(mesh) ? 4 : 0;
        };
        // Everything else in Babylon's own order, then the map, then the edges' bands, their lines,
        // then the nodes over them (nodes rank with everything else when no map is drawn) -- in the
        // blended pass too over a map, where the edge lines (antialiased) and their outlines are drawn.
        // edge lines with a draw order (`line.drawOrder`) are drawn lowest first, before those with none
        // (`stackByDrawOrder`); every other mesh keeps the order it had
        const lineOrder = (a: AbstractMesh, b: AbstractMesh): number => {
            const [at, bt] = [edgeDrawPlace(a), edgeDrawPlace(b)];
            if (at === bt || !this.#edgeMeshes.has(a) || !this.#edgeMeshes.has(b)) {
                return 0;
            }

            return at < bt ? -1 : 1;
        };
        const byRank =
            (then: (a: SubMesh, b: SubMesh) => number) =>
            (a: SubMesh, b: SubMesh): number =>
                rank(a.getMesh()) - rank(b.getMesh()) || lineOrder(a.getMesh(), b.getMesh()) || then(a, b);
        // a 2D pulled line batch draws where the line batch of its width does (`pulledLineSortsWith`), just after it
        const painter = (a: SubMesh, b: SubMesh): number => {
            const [ma, mb] = [a.getMesh(), b.getMesh()];
            const [pa, pb] = [pulledLineSortsWith.get(ma) ?? ma, pulledLineSortsWith.get(mb) ?? mb];
            if (pa === pb) {
                return Number(pa !== ma) - Number(pb !== mb);
            }

            // as made; an edge mesh a hidden edge made, as made when first shown, as the batched path makes it (#11165)
            return pa.material && pb.material
                ? edgeMeshMadeAt(pa, pa.material) - edgeMeshMadeAt(pb, pb.material)
                : pa.uniqueId - pb.uniqueId;
        };
        const opaque = byRank(painter);
        const transparent = transparentOrder(this.scene);
        this.scene.setRenderingOrder(0, opaque, opaque, mapped ? byRank(transparent) : transparent);
        this.renderManager.requestFrame();
    }

    /** The frame the camera last followed; see {@link #followFrame}. */
    #followedFrame: LocationMapFrame | null = null;

    /** The nodes the map layout keeps off the canvas (`unplaced: "hide"`), or null; see {@link #hideOffMap}. */
    #layoutHidden: readonly NodeId[] | null = null;

    /**
     * Keep the nodes a map frame leaves unplaced off the canvas when it hides them (`unplaced:
     * "hide"`), their edges with them, and paint again whenever that list changes.
     * @param frame - The frame now active, or null.
     */
    #hideOffMap(frame: LocationMapFrame | null): void {
        const next = frame?.hidesUnplaced === true && frame.unplacedIds.size > 0 ? [...frame.unplacedIds] : null;
        const was = this.#layoutHidden;
        if (next === null ? was === null : was?.length === next.length && next.every((id, at) => was[at] === id)) {
            return;
        }

        this.#layoutHidden = next as readonly NodeId[] | null;
        void this.operationQueue
            .queueOperationAsync(
                "style-apply",
                async () => {
                    await this.repaintFromSession();
                },
                { description: "Repainting for the map's unplaced nodes" },
            )
            .catch((error: unknown) => {
                graphLogger.error("The repaint for the map's unplaced nodes failed.", asError(error));
            });
    }

    /**
     * The camera's rules on a map: the wheel zooms toward the pointer, and on a globe the camera
     * never zooms inside it, and its near clip plane comes in as it nears the surface, so the
     * surface is never cut away. On a flat map the pivot stays on the map.
     * @param frame - The frame now active, or null.
     */
    #followFrame(frame: LocationMapFrame | null): void {
        this.camera.setZoomToPointer(this.#zoomToPointer || frame !== null);
        this.#lookOfFrame(frame);
        const orbit = this.camera.getActiveController();
        if (orbit instanceof OrbitCameraController) {
            orbit.surfaceFloor = frame?.surface === "globe" ? { radius: frame.radius * (1 + MAP_CLEARANCE) } : null;
            orbit.surfacePlane = frame?.surface === "flat" ? { floor: frame.size * MAP_CLEARANCE } : null;
            orbit.grabSphere = frame?.surface === "globe" ? { radius: frame.radius } : null;
            orbit.farReach = frame?.surface === "flat" ? { radius: flatMapReach(frame.mapFrame) } : null;
            // The clip planes follow the globe or the flat map (or their going).
            orbit.updateCameraPosition();
        }
    }

    /**
     * How long the camera takes to move to a view it is sent to, in milliseconds; see
     * {@link setCameraTransitionDuration}.
     * @returns The duration, or undefined when each move keeps its own.
     */
    getCameraTransitionDuration(): number | undefined {
        return this.#cameraTransitionMs;
    }

    /**
     * How long every animated camera move takes -- a fit, a preset view, a glide to a picked node --
     * in milliseconds, whatever the move asked for. 0 moves the camera at once, which a page sets
     * when its reader prefers reduced motion. Undefined (the default) lets each move keep its own.
     * A preference of the view, not saved in a project file.
     * @param ms - The duration, or undefined.
     * @since 3.31.0
     */
    setCameraTransitionDuration(ms: number | undefined): void {
        this.#cameraTransitionMs = ms === undefined ? undefined : Math.max(0, ms);
        this.#applyMotion();
    }

    /** See {@link setCameraTransitionDuration}. */
    #cameraTransitionMs: number | undefined = undefined;

    /**
     * Whether the view reduces motion; see {@link setReducedMotion}.
     * @returns The setting: true, false or "auto".
     */
    getReducedMotion(): boolean | "auto" {
        return this.#reducedMotion;
    }

    /**
     * Reduce motion: true makes every camera move -- a fit, a preset view, a glide to a picked
     * node -- jump to its end, stops `camera.autoRotate`, skips the layout transition, and shows a
     * running layout only once it has settled (it runs, unseen, until then). `"auto"` does so while
     * the platform asks for reduced motion (`prefers-reduced-motion: reduce`), following it as it
     * changes. False (the default) changes nothing. A preference of the view, not saved in a
     * project file.
     * @param value - true, false or "auto".
     * @since 3.54.0
     */
    setReducedMotion(value: boolean | "auto"): void {
        this.#reducedMotion = value;
        this.#motionQuery?.abort();
        this.#motionQuery = null;
        if (value === "auto" && typeof globalThis.matchMedia === "function") {
            this.#motionQuery = new AbortController();
            matchMedia("(prefers-reduced-motion: reduce)").addEventListener(
                "change",
                () => {
                    this.#applyMotion();
                },
                { signal: AbortSignal.any([this.#motionQuery.signal, this.#teardown.signal]) },
            );
        }

        this.#applyMotion();
    }

    /** See {@link setReducedMotion}. */
    #reducedMotion: boolean | "auto" = false;

    /** Ends the platform-preference listener `"auto"` adds. */
    #motionQuery: AbortController | null = null;

    /**
     * Whether motion is reduced now: the setting, with `"auto"` read from the platform.
     * @returns True when motion is reduced.
     */
    #motionReduced(): boolean {
        return this.#reducedMotion === "auto"
            ? typeof globalThis.matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches
            : this.#reducedMotion;
    }

    /**
     * How long an animated camera move takes now: 0 under reduced motion, else the view's own
     * transition time (undefined lets each move keep its own).
     * @returns The duration in milliseconds, or undefined.
     */
    #cameraMoveMs(): number | undefined {
        return this.#motionReduced() ? 0 : this.#cameraTransitionMs;
    }

    /**
     * Whether motion is reduced now: `setReducedMotion`'s setting, with `"auto"` resolved against
     * the platform's `prefers-reduced-motion`. `reduced-motion-changed` fires when the answer
     * changes.
     * @returns True when camera moves jump, auto-rotate is stopped and layouts are shown settled.
     * @since 3.58.0
     */
    isMotionReduced(): boolean {
        return this.#motionReduced();
    }

    /** The answer `reduced-motion-changed` last reported; false before any. */
    #motionWasReduced = false;

    /** Tell the camera, the layout and the frame loop whether motion is reduced. */
    #applyMotion(): void {
        const reduced = this.#motionReduced();
        this.camera.setInstantGlides(this.#cameraMoveMs() === 0);
        this.layoutManager.reducedMotion = reduced;
        this.updateManager.reducedMotion = reduced;
        if (reduced !== this.#motionWasReduced) {
            this.#motionWasReduced = reduced;
            this.eventManager.emit("reduced-motion-changed", { reduced } satisfies Omit<
                ReducedMotionChangedEvent,
                "type"
            >);
        }
    }

    /**
     * Which background color the canvas is cleared to; see {@link setColorScheme}.
     * @returns The setting: "light", "dark" or "auto".
     */
    getColorScheme(): ColorScheme {
        return this.#colorScheme;
    }

    /**
     * Clear the canvas to the background's `color` (`"light"`, the default) or its `darkColor`
     * (`"dark"`); `"auto"` follows the page's `prefers-color-scheme` as it changes. Repaints at
     * once, with nothing reloaded. Under a dark scheme a label no layer colors is drawn light, and
     * `session.config.backgroundColor` reports the dark color. A preference of the view, not saved
     * in a project file.
     * @param scheme - "light", "dark" or "auto".
     * @throws TypeError when the scheme is none of the three; nothing is changed then.
     * @since 3.58.0
     */
    setColorScheme(scheme: ColorScheme): void {
        if (scheme !== "light" && scheme !== "dark" && scheme !== "auto") {
            throw new TypeError(`colorScheme must be "light", "dark" or "auto", not ${JSON.stringify(scheme)}`);
        }

        this.#colorScheme = scheme;
        this.#schemeQuery?.abort();
        this.#schemeQuery = null;
        const query =
            scheme === "auto" && typeof globalThis.matchMedia === "function"
                ? matchMedia("(prefers-color-scheme: dark)")
                : null;
        const apply = (): void => {
            const dark = scheme === "dark" || (query?.matches ?? false);
            this.renderManager.darkScheme = dark;
            if (dark === this.#darkScheme) {
                return;
            }

            this.#darkScheme = dark;
            // Labels no layer colored change color with the scheme: paint every mark again.
            void this.operationQueue
                .queueOperationAsync(
                    "style-apply",
                    async () => {
                        await this.repaintFromSession();
                    },
                    {
                        description: "Repainting for the color scheme",
                    },
                )
                .catch((error: unknown) => {
                    graphLogger.error("The repaint for the color scheme failed.", asError(error));
                });
        };
        if (query !== null) {
            this.#schemeQuery = new AbortController();
            query.addEventListener("change", apply, {
                signal: AbortSignal.any([this.#schemeQuery.signal, this.#teardown.signal]),
            });
        }

        apply();
    }

    /** See {@link setColorScheme}. */
    #colorScheme: ColorScheme = "light";

    /** Whether the scheme in effect is dark: `"dark"`, or `"auto"` on a dark page. */
    #darkScheme = false;

    /** Ends the platform-preference listener `"auto"` adds. */
    #schemeQuery: AbortController | null = null;

    /**
     * Where the active map layout read its locations, and how it lays the map, as plain facts:
     * the surface, the box or the globe's radius, the location columns (with the half of a pair
     * it found itself) or the location column and its format, and the nodes it could not place.
     * Null when no map layout has published a frame.
     * @returns The facts.
     * @since 3.31.0
     */
    get mapFrame(): MapFrameFact | null {
        const frame = this.#geoFrame();
        if (frame === null) {
            return null;
        }

        const common = {
            dimensions: frame.dimensions,
            location: frame.location,
            unplaced: [...frame.unplacedIds] as readonly (string | number)[],
            warnings: frame.warnings,
        };
        return frame.surface === "globe"
            ? { ...common, mapDimension: "3d", radius: frame.radius, bounds: frame.bounds }
            : { ...common, mapDimension: "2d", projection: frame.projection, bounds: frame.bounds, size: frame.size };
    }

    /**
     * How the 3D nodes are lit; see {@link setLighting}.
     * @returns The lighting.
     */
    getLighting(): Lighting {
        return this.#lighting;
    }

    /**
     * Light the 3D nodes one of the {@link Lighting} ways: "studio" (the default), "headlight",
     * "matte" or "flat". Takes effect on the next frame, for every node on screen and every node
     * drawn after. 2D view is always drawn flat. A preference of the view, not saved in a project
     * file.
     * @param lighting - The lighting.
     * @throws A `GraphtyError` with `E_OPTION_RANGE` when the value is not a lighting.
     */
    setLighting(lighting: Lighting): void {
        if (!isLighting(lighting)) {
            throw new GraphtyError({
                code: "E_OPTION_RANGE",
                message: `lighting must be one of ${LIGHTING_VALUES.join(", ")}, not ${String(lighting)}`,
                source: "view",
                details: { name: "lighting", value: lighting },
            });
        }

        this.#lighting = lighting;
        this.renderManager.applyLighting(lighting);
        // A frozen list of what is drawn skips each mesh's material check, so a mesh would keep
        // drawing the old lighting's shader, or nothing once its material is marked not ready (#9246).
        this.updateManager.thawActiveMeshes();
    }

    /**
     * The margins of the canvas something else covers; see {@link setViewInsets}.
     * @returns CSS pixels per side, 0 where nothing is reserved.
     */
    getViewInsets(): Required<ViewInsets> {
        return this.#viewInsets;
    }

    /**
     * Reserve margins of the canvas that something laid over it covers -- a key, a toolbar --
     * so no fit puts a node under them: the automatic framing after a load or a layout,
     * `zoomToFit()`, and the `fitToGraph` view. In 3D the camera also centers what it looks at on
     * the part left free. Does not move the camera by itself; the element's own framing, when on,
     * picks the margins up at its next fit. A fit that landed and whose picture is not final yet
     * counts as not done: margins set then are framed before `waitForStableFrame()` resolves; set
     * after that picture is final, they wait for the next fit. A canvas resize is the one input
     * that can frame again after that, with `layoutBehavior.camera.refitOnResize` on. A
     * preference of the view, not saved in a project file.
     * @param insets - CSS pixels per side; a side left out, negative or not finite is 0.
     */
    setViewInsets(insets: ViewInsets | undefined): void {
        this.#viewInsets = fullInsets(insets);
        this.camera.setViewInsets(this.#viewInsets);
    }

    /**
     * Set how far the camera stands from the graph, and stop the element framing the graph on its
     * own. Undefined hands framing back to zoom-to-fit.
     *
     * The 3D orbit camera is moved to the distance (floored at its minimum zoom distance). The 2D
     * camera's half-width becomes the half-extent the 3D camera's field of view covers at that
     * distance, so switching view mode keeps a comparable framing.
     * @param distance - The distance, in scene units, or undefined for automatic framing.
     * @throws A `GraphtyError` with `E_OPTION_RANGE` when the distance is not a finite number.
     */
    setStartingCameraDistance(distance: number | undefined): void {
        if (distance !== undefined && !Number.isFinite(distance)) {
            throw new GraphtyError({
                code: "E_OPTION_RANGE",
                message: `startingCameraDistance must be a finite number, not ${String(distance)}`,
                source: "view",
                details: { name: "startingCameraDistance", value: distance },
            });
        }

        this.writeViewSettings((settings) => {
            settings.graph.startingCameraDistance = distance;
        });
        this.applyStartingCameraDistance();
    }

    /**
     * Place both cameras from the configured `startingCameraDistance`, when there is one.
     */
    private applyStartingCameraDistance(): void {
        const distance = this.styles.config.graph.startingCameraDistance;
        if (distance === undefined) {
            return;
        }

        const orbit = this.camera.getController("orbit");
        if (orbit instanceof OrbitCameraController) {
            orbit.cameraDistance = orbit.clampDistance(distance);
            orbit.updateCameraPosition();

            const twoD = this.camera.getController("2d");
            if (twoD instanceof TwoDCameraController) {
                // The 2D camera keeps its half-width across a resize, so that is the side matched:
                // it is the half-extent the orbit camera's vertical fov gives at this distance.
                twoD.config.initialOrthoSize = orbit.cameraDistance * Math.tan(orbit.camera.fov / 2);
                twoD.updateOrtho(twoD.config.initialOrthoSize);
            }
        }
    }

    /**
     * Set the view mode.
     * This controls the camera type, input handling, and rendering approach.
     *
     * Switching between 2D and 3D is one undoable step (`view.dimension`). Entering VR or AR is
     * not a step -- it is a device session -- but VR and AR draw in 3D, so asking for one from 2D
     * switches to 3D first, and the switch and the entry are one step. When entry fails, because
     * the browser has no WebXR or the session is refused, nothing is recorded, the graph stays in
     * the dimension it was in, the failure is reported as `graph-error` with context `"xr"`, and
     * the returned promise rejects with it.
     * @param mode - The view mode to set: "2d", "3d", "ar", or "vr"
     * @param options - Optional queueing options; `skipQueue` switches at once.
     * @returns Promise that resolves when view mode is set
     * @throws A `GraphtyError` (as a rejection) for VR or AR: `E_UNSUPPORTED` when XR is off
     *     (`xr.enabled`) or the browser has no WebXR, `E_XR_SESSION_FAILED` when the browser or
     *     headset refuses the session.
     * @example
     * ```typescript
     * // Switch to 2D orthographic view
     * await graph.setViewMode("2d");
     *
     * // Switch to VR mode
     * await graph.setViewMode("vr");
     * ```
     */
    async setViewMode(mode: ViewMode, options?: QueueableOptions): Promise<void> {
        const dispatcher = dispatcherOf(this.session);
        if (mode === "2d" || mode === "3d") {
            if (this.viewSettings.graph.immersive !== undefined) {
                await dispatcher.dispatch({ op: "view.immersive", mode: null });
            }

            // ASKED FOR BEFORE THERE IS A GRAPH, the dimension is written at once rather than on
            // the queue's turn, so the layout the graph opens with is built flat and `init()`
            // opens the scene in it. The command still runs beside the queue; it is not a step,
            // because nothing is recorded before the graph holds data.
            const beside = options?.skipQueue === true || !this.initialized;
            await this.dispatchSuperseded(
                { op: "view.dimension", dimension: mode },
                beside ? { beside: true } : undefined,
            );
            // A scene drawing through the other mode's camera is brought back: the camera is view
            // state, so asking for the mode already recorded still repairs it.
            const camera: CameraKey = this.dimension() === "2d" ? "2d" : "orbit";
            if (this.initialized && this.camera.getActiveController() !== this.camera.getController(camera)) {
                this.camera.activateCamera(camera);
            }

            return;
        }

        // From 2D the op switches to 3D itself, in the same step.
        await this.session.execute({ op: "view.immersive", mode });
    }

    /**
     * Dispatch a door's command, resolving rather than rejecting when a newer request of the same
     * kind made it redundant before it ran: that is the caller's own later decision, not a failure
     * they have to handle. Undone or failed, it rejects.
     * @param command - The command.
     * @param options - How it joins the queue.
     * @param options.beside - Start at once, beside the queue.
     */
    private async dispatchSuperseded(command: SessionCommand, options?: { readonly beside?: boolean }): Promise<void> {
        const done = dispatcherOf(this.session).dispatch(command, options);
        try {
            await done;
        } catch (error) {
            if (cancelReasonOf(error) !== "obsolete") {
                throw error;
            }
        }
    }

    /**
     * Bring the engine, the scene's dimension and the camera to a value of the `layout` slice:
     * the `layout` hook. Run inline by `layout.set` and `view.dimension`, and by the derivation
     * pass after undo, redo or a rollback.
     * @param choice - The value.
     * @param how - `restoring` for undo, redo, a restore or a rollback; `signal` stops the build.
     * @param how.restoring - Whether this is a restore: no pre-steps, the layout left at rest.
     * @param how.signal - The asking command's signal.
     * @param how.explicitScope - Whether the command named the scope, so a scope that cannot be
     *     laid out is refused rather than left inactive.
     * @returns Settles once the engine is built and its pre-steps have landed.
     */
    private async applyLayout(
        choice: LayoutChoice,
        how: { readonly restoring: boolean; readonly signal?: AbortSignal; readonly explicitScope?: boolean },
    ): Promise<void> {
        // A build of this value already under way is not started again: a long one waits a frame
        // before its work (`beginLongWork`), and the pass after the command that started it finds
        // the scene not yet switched in that frame. That pass waits only until the build has begun,
        // as it would have found it without the frame, not until it ends: a pass still running when
        // the switch settles makes the switch frame every node itself, which the pass's own framing
        // then repeats (about 200 ms at 100,000 nodes, issue #10226).
        // A build that fails before it begins fails its joiner too.
        if (this.#applying?.choice === choice) {
            await Promise.race([this.#applying.begun, this.#applying.done]);
            return;
        }

        // A build of another value still waiting out its frame finishes first: two builds never
        // tear the scene down and rebuild it at once. Its failure is its own caller's.
        const prior = this.#applying?.done.catch(() => undefined);
        let begin: () => void = () => undefined;
        const begun = new Promise<void>((resolve) => {
            begin = resolve;
        });
        const done =
            prior === undefined
                ? this.applyLayoutNow(choice, how, begin)
                : prior.then(() => this.applyLayoutNow(choice, how, begin));
        this.#applying = { choice, begun, done };
        try {
            await done;
        } finally {
            begin();
            if (this.#applying?.done === done) {
                this.#applying = null;
            }
        }
    }

    /**
     * {@link Graph.applyLayout}'s work, for a value no build is under way for.
     * @param choice - The value.
     * @param how - As `applyLayout`'s.
     * @param how.restoring - Whether this is a restore.
     * @param how.signal - The asking command's signal.
     * @param how.explicitScope - Whether the command named the scope.
     * @param begin - Called as the build's work starts, after a long one's frame.
     * @returns Settles once the engine is built and its pre-steps have landed.
     */
    private async applyLayoutNow(
        choice: LayoutChoice,
        how: { readonly restoring: boolean; readonly signal?: AbortSignal; readonly explicitScope?: boolean },
        begin: () => void,
    ): Promise<void> {
        // The default nobody chose is built only until a layout the consumer asked for replaces
        // it, and a build of it already under way stops when that happens. See `openingSignalFor`.
        const opening = how.restoring ? undefined : this.openingSignalFor(choice);
        const superseded = (): boolean => opening?.aborted === true;
        if (superseded()) {
            return;
        }

        const twoD = choice.dimension === "2d";
        // VR and AR draw in 3D: an undo or redo that makes the scene flat ends the session first.
        if (twoD && this.viewSettings.graph.immersive !== undefined) {
            await this.setImmersive(null);
        }

        const switching = !this.sceneDrawn(choice);
        const build = (): Promise<boolean> => {
            begin();
            return this.buildLayoutValue(choice, how, opening, switching);
        };
        const task = this.longWorkOf(choice, switching);
        if (task === null) {
            await build();
            return;
        }

        await this.beginLongWork(task);
        if (superseded() || how.signal?.aborted === true) {
            this.endLongWork(task, "canceled");
            return;
        }

        let outcome: "succeeded" | "failed" | "canceled" = "failed";
        try {
            outcome = (await build()) ? "succeeded" : "canceled";
        } catch (error) {
            outcome = isAbort(error) ? "canceled" : "failed";
            throw error;
        } finally {
            this.endLongWork(task, outcome);
        }
    }

    /**
     * The body of {@link Graph.applyLayout}: rebuild the scene for a new dimension when it
     * changes, build the engine, and put the nodes where the new dimension draws them.
     * @param choice - The value.
     * @param how - As `applyLayout`'s.
     * @param how.restoring - Whether this is a restore.
     * @param how.signal - The asking command's signal.
     * @param how.explicitScope - Whether the command named the scope.
     * @param opening - The signal the default nobody chose stops on; see `openingSignalFor`.
     * @param switching - Whether the scene changes dimension.
     * @returns False when a layout the consumer chose replaced this one part way.
     */
    private async buildLayoutValue(
        choice: LayoutChoice,
        how: { readonly restoring: boolean; readonly signal?: AbortSignal; readonly explicitScope?: boolean },
        opening: AbortSignal | undefined,
        switching: boolean,
    ): Promise<boolean> {
        const twoD = choice.dimension === "2d";
        if (switching) {
            this.enterDimension(twoD);
        }

        const signal =
            opening === undefined || how.signal === undefined
                ? (how.signal ?? opening)
                : AbortSignal.any([how.signal, opening]);
        try {
            await layoutManagerInternals.apply(this.layoutManager, choice, {
                ...how,
                ...(signal === undefined ? {} : { signal }),
            });
        } catch (error) {
            if (opening?.aborted === true && isAbort(error)) {
                return false;
            }

            throw error;
        }

        if (switching) {
            this.settleDimension(twoD, !how.restoring);
        }

        return true;
    }

    /**
     * Which long piece of work building a value of the `layout` slice is, when it is one: a 2D/3D
     * switch rebuilds every node and edge (`"dimension"`), and a change of layout engine places
     * every node again in one pass (`"layout"`). Null for a graph under {@link LONG_WORK_ELEMENTS},
     * and for the first layout a graph gets (its load reports its own progress).
     * @param choice - The value being built.
     * @param switching - Whether the scene changes dimension.
     * @returns The task, or null.
     */
    private longWorkOf(choice: LayoutChoice, switching: boolean): "dimension" | "layout" | null {
        if (this.dataManager.nodes.size + this.dataManager.edges.size < LONG_WORK_ELEMENTS) {
            return null;
        }

        if (switching) {
            return "dimension";
        }

        const current = this.layoutManager.layoutType;
        return current !== undefined && current !== choice.engine ? "layout" : null;
    }

    /**
     * Announce a long piece of work as `progress:changed`, then let the page present one frame
     * before it starts, so whatever the page shows for it (a progress bar) is on screen while the
     * work keeps the main thread. The canvas draws nothing in that frame: the old picture stays.
     * @param task - What is starting.
     * @returns Settles once the page has presented a frame, or at once on a hidden page.
     */
    private async beginLongWork(task: "dimension" | "layout"): Promise<void> {
        dispatcherOf(this.session).services.progress?.({
            task,
            phase: "progress",
            completed: 0,
            total: null,
            fraction: null,
        });
        if (document.hidden) {
            return;
        }

        const release = this.renderManager.holdFrames();
        try {
            await new Promise<void>((resolve) => {
                const done = (): void => {
                    document.removeEventListener("visibilitychange", done);
                    resolve();
                };
                document.addEventListener("visibilitychange", done);
                // The task after the frame's callbacks runs once that frame has been painted.
                requestAnimationFrame(() => setTimeout(done, 0));
            });
        } finally {
            release();
        }
    }

    /**
     * Announce that a long piece of work stopped, once the frame showing its result is drawn (or
     * at once when no frame is coming), so a progress bar leaves the page with the old picture.
     * @param task - What stopped.
     * @param outcome - How it stopped.
     */
    private endLongWork(task: "dimension" | "layout", outcome: "succeeded" | "failed" | "canceled"): void {
        const publish = (): void => {
            dispatcherOf(this.session).services.progress?.({
                task,
                phase: "end",
                completed: 0,
                total: null,
                fraction: null,
                outcome,
            });
        };
        if (outcome !== "succeeded") {
            publish();
            return;
        }

        void this.renderManager.frameDrawn(true).then(publish);
    }

    /**
     * The signal a build of a value of the `layout` slice stops on because the consumer chose a
     * layout: the queued opening build's, while the value is still the default nobody chose.
     *
     * WHY. `viewMode = "2d"` assigned before the element is attached writes the dimension into
     * the slice at once -- as the default layout, in 2D -- and builds it, while the consumer's
     * `layout`, assigned in the same tick, waits its turn behind the data load. That default
     * engine then held the data when it arrived and moved it for however many frames ran before
     * the consumer's layout was built, and the consumer's layout starts from the arrangement it
     * inherits: a seeded Fruchterman-Reingold drew one of two different graphs depending on
     * whether a frame landed in between. In 3D nothing is built early, so the consumer's layout
     * was the first to see the data. The consumer's layout reads the dimension from the slice
     * when its turn comes, so the default loses nothing by never being built.
     *
     * A consumer's choice always carries options of its own (`layout.set` freezes a fresh
     * object), so a value holding the default's own options object was never chosen by anyone.
     * @param choice - The value.
     * @returns The signal, or undefined when the value is a layout someone chose.
     */
    private openingSignalFor(choice: LayoutChoice): AbortSignal | undefined {
        const unchosen = choice.engine === DEFAULT_LAYOUT.engine && choice.options === DEFAULT_LAYOUT.options;
        return unchosen ? this.#openingSignal : undefined;
    }

    /**
     * Rebuild the scene for a new dimension, before the engine is rebuilt: the mesh cache, the
     * scene's record, the camera, and every node and edge mesh.
     * @param twoD - Whether the scene becomes 2D.
     */
    private enterDimension(twoD: boolean): void {
        // The shaders of everything this switch disposes stay compiled: the next switch back draws the
        // same looks with them. Released here, every switch compiled and linked each look's shaders
        // again, in both directions (issue #10226).
        this.keepCompiledEffects();

        // The meshes of nodes just removed go first: the cache disposes the source meshes they
        // are instances of.
        dataManagerInternals.flushReleasing(this.dataManager);
        // Only the `Node`s: a row drawn with no `Node` is painted again from its row below, and
        // building one for it cost 8.7 KB a row (#8204).
        const nodes = [...dataManagerInternals.builtNodes(this.dataManager)];
        const edges = [...this.builtEdges()];
        // The edge rows drawn with no `Edge` are drawn in line batches the cache is about to dispose: taken out of
        // them now, while they are live, and painted again into the new dimension's batches below (#9223).
        const lineRows = this.#edgeRowLines?.rows() ?? [];
        this.#edgeRowLines?.clear();

        // Every mesh goes in one bulk teardown, then every mesh is built again. Disposed one
        // element at a time, each mesh, action manager and drag handler left scene-wide lists by
        // a search, so the switch cost the size of the scene per element (issue #2895).
        // Each node's own instance is kept and drawn from its new source below, rather than disposed
        // and built again: what hangs from it is rebuilt as before.
        const kept = new Set<AbstractMesh>();
        for (const node of nodes) {
            const mesh = keepNodeMeshForDimension(node);
            if (mesh !== null) {
                kept.add(mesh);
            }
        }

        disposeReleased(
            nodes,
            edges,
            () => {
                // Disposes every cached source mesh and line batch, and with them each instance and
                // batched line drawn from them.
                this.dataManager.meshCache.clear();
                for (const node of nodes) {
                    releaseNodeMesh(node);
                }

                for (const edge of edges) {
                    disposeEdgeMeshes(edge);
                }
            },
            kept,
        );

        this.writeSceneDimension(twoD);

        // Activate camera BEFORE mesh recreation so that is2DMode() checks
        // in EdgeMesh.create() work correctly (camera.mode must be ORTHOGRAPHIC for 2D)
        const cameraType: CameraKey = twoD ? "2d" : "orbit";
        this.camera.activateCamera(cameraType);

        // Reset flag so initial camera state gets re-captured after layout settles
        this.initialCameraStateCaptured = false;

        for (const node of nodes) {
            node.updateStyle();
        }

        for (const edge of edges) {
            edge.updateStyle();
        }

        // The cache took every row's source with it: each row drawn with no `Node` is drawn again
        // here, onto the new dimension's source, with the paint it is drawn with: the switch changed
        // its source, not its style (issue #11867). A plain row, and one no batch draws now, is
        // queued to be painted the long way, which also offers a plain row's label to label sampling.
        const painter = this.getStylePainter();
        this.#nodeBatches?.redrawOnNewSources();
        const queuedRows = painter.pendingNodeCount > 0;

        for (const row of lineRows) {
            painter.queue("edge", row);
        }

        // No frame draws until every row queued here is drawn on its new source: a frame drawn part
        // way, when the repaint is split across frames, showed every edge and a few nodes (#9866).
        // Only the batched path has such rows; every `Node` and `Edge` was drawn again above.
        if (queuedRows || lineRows.length > 0) {
            this.dataManager.notePaintQueued();
        }

        this.updateManager.meshesAdded();
    }

    /**
     * Hold every shader the scene draws with now, so a teardown that disposes its materials does not release it: a
     * look drawn again later (the other dimension's, after a switch back) finds it compiled. Each shader is held
     * once, until the graph shuts down; what is held is the looks drawn at a switch, both dimensions' worth.
     */
    private keepCompiledEffects(): void {
        const keep = (effect: Effect | null | undefined): void => {
            if (effect && !this.#keptEffects.has(effect)) {
                effect._refCount++;
                this.#keptEffects.add(effect);
            }
        };
        for (const material of this.scene.materials) {
            keep(material.getEffect());
        }

        for (const mesh of this.scene.meshes) {
            for (const subMesh of mesh.subMeshes ?? []) {
                keep(subMesh.effect);
                // and the shader of every other pass that draws it (the fast pass's own target)
                for (const wrapper of subMesh._drawWrappers) {
                    keep(wrapper?.effect);
                }
            }
        }
    }

    /**
     * Put the nodes and edges where the new dimension draws them, once the engine is rebuilt:
     * flat in 2D, and at the coordinates the position array holds in 3D.
     * @param twoD - Whether the scene is 2D now.
     * @param frame - Frame the camera on the nodes, as a forward switch does.
     */
    private settleDimension(twoD: boolean, frame: boolean): void {
        if (twoD) {
            // A batch draws a row with no `Node` flat in 2D by itself.
            for (const node of dataManagerInternals.builtNodes(this.dataManager)) {
                const { x, y } = node.drawnPosition;
                node.setMeshPosition(x, y, 0);
            }
        } else {
            // The array kept every node's Z through the 2D view; a 3D engine that rebuilt has
            // published over it, and one that did not left it as it was. Its walk of every edge
            // places each edge between its moved ends, so the walk below is left out in 3D: it
            // found every edge placed (issue #10226).
            this.updateManager.forceEdgeWalk();
            this.updateManager.redrawArrangement();
        }

        // Now update edges to connect to the updated node positions. Each one aims its own ray
        // when it needs it, so there is nothing to prime here. While a load holds the draw the
        // redraw leaves the edges, so they are walked here in 3D too.
        if (twoD || this.dataManager.drawHeld) {
            for (const edge of this.builtEdges()) {
                edge.update();
            }
        }

        // A framing the next pass takes anyway (the new layout asked for one) replaces this one
        // before any frame is drawn, so the walk of every node it costs is left out (issue #10226).
        if (frame && !this.updateManager.framesNextPass()) {
            this.frameSwitchedNodes();
        }
    }

    /**
     * Zoom the camera to fit the nodes after a 2D/3D switch. Only the nodes, as the mode switch
     * always has: the labels are framed by zoom-to-fit, on a data load or a layout change. Every
     * row with no `Node`, not only those a batch draws: the switch dropped them from their batches
     * until the next paint, and the row table still holds where each is.
     */
    private frameSwitchedNodes(): void {
        const columns = this.updateManager.columnFraming();
        const box = nodeFramingBox(
            [...dataManagerInternals.builtNodes(this.dataManager)],
            this.session.config.framing?.extent,
            columns === undefined
                ? undefined
                : { ...columns, rows: dataManagerInternals.unbuiltRows(this.dataManager) },
        );
        if (box) {
            this.camera.zoomToBoundingBox(box.min, box.max, box.spots);
        }
    }

    /**
     * Enter or leave an immersive session: `view.immersive`. Exempt from history -- a device
     * session is not the document. From 2D, `session.execute` switches to 3D first, in the same
     * step. A failed entry is also reported as `graph-error` with context `"xr"`.
     * @param mode - VR, AR, or null to leave.
     * @throws A `GraphtyError` with `E_UNSUPPORTED` without WebXR, or `E_XR_SESSION_FAILED` when
     *     the session cannot start.
     */
    private async setImmersive(mode: "vr" | "ar" | null): Promise<void> {
        if (mode === null) {
            if (this.viewSettings.graph.immersive === undefined) {
                return;
            }

            this.writeViewSettings((settings) => {
                delete settings.graph.immersive;
            });
            try {
                await this.exitXR();
            } catch (error) {
                graphLogger.warn("Failed to exit XR mode", { error });
            }

            const twoD = this.dimension() === "2d";
            this.writeSceneDimension(twoD);
            this.camera.activateCamera(twoD ? "2d" : "orbit");
            return;
        }

        try {
            if (!this.xrSessionManager) {
                throw new GraphtyError({
                    code: "E_UNSUPPORTED",
                    message: `${mode.toUpperCase()} needs WebXR, and this graph's XR is switched off (xr.enabled).`,
                    source: "view",
                    details: { mode },
                });
            }

            await this.enterXR(mode === "vr" ? "immersive-vr" : "immersive-ar");
        } catch (error) {
            this.eventManager.emitGraphError(this, error instanceof Error ? error : new Error(String(error)), "xr", {
                mode,
            });
            throw error;
        }

        this.writeViewSettings((settings) => {
            settings.graph.immersive = mode;
        });
        this.writeSceneDimension(false);
        this.eventManager.emit("xr-session-started", {
            mode,
            requestedReferenceSpace: this.graphContext.getConfig().xr?.[mode].referenceSpaceType ?? "local-floor",
            referenceSpace: this.xrSessionManager.getReferenceSpaceType() ?? "viewer",
        } satisfies Omit<XRSessionStartedEvent, "type">);
    }

    /**
     * Get the current graph context configuration.
     * @returns The graph context configuration
     */
    getConfig(): GraphContextConfig {
        return {
            pinOnDrag: this.pinOnDrag,
            enableDetailedProfiling: this.enableDetailedProfiling,
            xr: this.graphContext.getConfig().xr,
        };
    }

    /**
     * Always false.
     * @deprecated Each edge aims its own ray when it needs one. Will be removed in
     * graphty-element 4.0.
     * @returns false
     */
    needsRayUpdate(): boolean {
        return false;
    }

    /**
     * Check if the layout engine is currently running.
     * @returns True if layout is running
     */
    isRunning(): boolean {
        return this.layoutManager.running;
    }

    /**
     * Set whether the layout engine should run.
     *
     * Resuming a simulation layout that had settled restarts it, so "play" moves nodes again;
     * pausing stops the per-frame stepping and nothing else. A pause holds until
     * `setRunning(true)`: loading data, setting a layout, an accelerator attaching or a drag
     * never resume it.
     * @param running - True to start the layout, false to stop it
     */
    setRunning(running: boolean): void {
        this.layoutManager.setPaused(!running);
    }

    /**
     * Get the current XR configuration.
     * @returns The XR configuration if set
     */
    getXRConfig(): XRConfig | undefined {
        return this.graphContext.getConfig().xr;
    }

    /**
     * Set XR configuration.
     * Merges the partial into the configuration in force, so `{ ui: { enabled: false } }` leaves
     * the rest as it was. After init the canvas buttons are redrawn from it and
     * `capabilities:changed` fires. A running VR or AR session keeps going: `input` drag settings
     * apply at once, and the session settings (`vr`, `ar`, `input.handTracking`,
     * `input.nearInteraction`) from the next session. Only turning `xr.enabled` on or off rebuilds
     * XR, ending a running session first.
     * @param config - Partial XR configuration to apply
     */
    setXRConfig(config: PartialXRConfig): void {
        const current = this.xrConfig();
        const patch = config ?? {};
        const fullConfig = xrConfigSchema.parse({
            ...current,
            ...patch,
            ui: { ...current.ui, ...patch.ui },
            vr: { ...current.vr, ...patch.vr },
            ar: { ...current.ar, ...patch.ar },
            input: { ...current.input, ...patch.input },
        });
        this.graphContext.updateConfig({ xr: fullConfig });
        if (!this.initialized) {
            return;
        }

        if (fullConfig.enabled !== current.enabled) {
            void this.reinitializeXR();
            return;
        }

        this.xrSessionManager?.configure(this.xrSessionConfig());
        this.drawXRButtons();
        void this.drawXRMenu();
        this.xrAvailability.changed();
    }

    /**
     * The XR configuration in force.
     * @returns The configuration.
     */
    private xrConfig(): XRConfig {
        return this.graphContext.getConfig().xr ?? defaultXRConfig;
    }

    /**
     * Get the XR session manager instance.
     * @returns The XR session manager if XR is initialized
     */
    getXRSessionManager(): XRSessionManager | undefined {
        return this.xrSessionManager ?? undefined;
    }

    /**
     * Check if VR mode is supported on this device/browser.
     * Returns true if WebXR is available and VR sessions are supported.
     * @returns Promise resolving to true if VR is supported
     * @example
     * ```typescript
     * const vrSupported = await graph.isVRSupported();
     * if (!vrSupported) {
     *   console.log("VR not available on this device");
     * }
     * ```
     */
    async isVRSupported(): Promise<boolean> {
        await this.xrAvailability.probe();
        return this.xrAvailability.capability.vr;
    }

    /**
     * Check if AR mode is supported on this device/browser.
     * Returns true if WebXR is available and AR sessions are supported.
     * @returns Promise resolving to true if AR is supported
     * @example
     * ```typescript
     * const arSupported = await graph.isARSupported();
     * if (!arSupported) {
     *   console.log("AR not available on this device");
     * }
     * ```
     */
    async isARSupported(): Promise<boolean> {
        await this.xrAvailability.probe();
        return this.xrAvailability.capability.ar;
    }

    // Input manager access
    /**
     * Get the input manager
     * @returns The input manager instance
     */
    get input(): InputManager {
        return this.inputManager;
    }

    /**
     * Enable or disable input
     * @param enabled - True to enable input, false to disable
     */
    setInputEnabled(enabled: boolean): void {
        this.inputManager.setEnabled(enabled);
    }

    /**
     * Start recording input for testing/automation
     */
    startInputRecording(): void {
        this.inputManager.startRecording();
    }

    /**
     * Stop recording and get recorded events
     * @returns Array of recorded input events
     */
    stopInputRecording(): RecordedInputEvent[] {
        return this.inputManager.stopRecording();
    }

    /**
     * Convert 3D world coordinates to 2D screen coordinates.
     * @param worldPos - World position to convert
     * @param worldPos.x - X coordinate in world space
     * @param worldPos.y - Y coordinate in world space
     * @param worldPos.z - Z coordinate in world space
     * @returns Screen coordinates {x, y}
     */
    worldToScreen(worldPos: { x: number; y: number; z: number }): { x: number; y: number } {
        const camera = this.scene.activeCamera;
        if (!camera?.viewport) {
            return { x: 0, y: 0 };
        }

        return screenProjector(this.scene, camera)(worldPos);
    }

    /**
     * {@link worldToScreen} for one pick's walk over the edges: the camera's matrices are read
     * once, on the walk's first point, not once per point. A curved edge has dozens of points, and
     * reading them per point cost about 440 ms per pointer move at 10,000 curved edges (issue #10728).
     * @returns The projection, valid until the camera moves.
     */
    private pickProjection(): (point: { x: number; y: number; z: number }) => { x: number; y: number } {
        let project: ((point: { x: number; y: number; z: number }) => { x: number; y: number }) | undefined;
        return (point) => {
            const camera = this.scene.activeCamera;
            if (!camera?.viewport) {
                return { x: 0, y: 0 };
            }

            project ??= screenProjector(this.scene, camera);
            return project(point);
        };
    }

    /**
     * Where a node is drawn on screen, in the same pixels {@link worldToScreen} returns.
     * @remarks
     * Read off the node's mesh, which a frame places: before the first frame after a node is
     * created it reports the hidden mesh template's position, off screen and not visible. Wait
     * for {@link Graph.waitForStableFrame} first.
     * @param nodeId - The node's id.
     * @returns The center, whether it is drawn on screen, its radius and the rectangle it covers in
     *     pixels; undefined for an id the graph does not hold.
     */
    nodeScreenPosition(nodeId: string | number): NodeScreenPosition | undefined {
        const id = dataManagerInternals.storedIdOf(this.dataManager, nodeId);
        if (id === undefined || !this.scene.activeCamera) {
            return undefined;
        }

        // A row a batch draws with no `Node` is read off the row table: a `Node` built here would
        // only be drawn by the next frame, and costs 8.7 KB (#8204).
        if (dataManagerInternals.builtNode(this.dataManager, id) === undefined) {
            const row = dataManagerInternals.rowOf(this.dataManager, id);
            // An id with no row reads no batch's row, so it falls through to its `Node`.
            const spot = this.#columnSpots([row]).next().value;
            if (spot !== undefined) {
                return spot.at;
            }
        }

        const node = this.getNode(id);
        if (!node) {
            return undefined;
        }

        // The world center, not `mesh.position`: an XR gesture moves and scales graph-root.
        node.drawnWorldMatrix(true);
        // The node's largest half-extent in the world.
        const extent = node.drawnBoundingBox.extendSize;
        const scale = node.drawnWorldScaling;
        // In 2D the depth is not scaled with the view (Node.wholeDepthScale) and is not seen: the drawing's plane alone.
        const worldRadius =
            this.getViewMode() === "2d"
                ? Math.max(extent.x * Math.abs(scale.x), extent.y * Math.abs(scale.y))
                : Math.max(extent.x, extent.y, extent.z) *
                  Math.max(Math.abs(scale.x), Math.abs(scale.y), Math.abs(scale.z));
        return this.#screenSpot(
            node.drawnWorldPosition,
            worldRadius,
            node.drawnBoundingBox.vectorsWorld,
            node.getRenderState() === "visible",
        );
    }

    /**
     * Where something drawn in the world is on screen, as {@link Graph.nodeScreenPosition} reports a node.
     * @param centre - Its center in the world.
     * @param worldRadius - Its largest half-extent in the world.
     * @param corners - The corners of its box in the world.
     * @param shown - Whether it is drawn at all.
     * @returns Its place on screen.
     */
    #screenSpot(centre: Vector3, worldRadius: number, corners: readonly Vector3[], shown: boolean): NodeScreenPosition {
        const camera = this.scene.activeCamera as Camera;
        const { x, y } = this.worldToScreen(centre);

        // Distance in front of the camera along its view axis; the same test LabelDeclutter uses.
        const view = camera.getViewMatrix().m;
        const depth = centre.x * view[2] + centre.y * view[6] + centre.z * view[10] + view[14];
        const inDepth = depth >= camera.minZ && (camera.maxZ <= 0 || depth <= camera.maxZ);

        const engine = this.scene.getEngine();
        const width = engine.getRenderWidth() * engine.getHardwareScalingLevel();
        const height = engine.getRenderHeight() * engine.getHardwareScalingLevel();
        const onScreen = x >= 0 && x <= width && y >= 0 && y <= height;

        // The largest half-extent projected: the projection's y scale over the clip w (the depth in
        // perspective, 1 in orthographic), in pixels.
        const projection = camera.getProjectionMatrix().m;
        const w = camera.mode === Camera.ORTHOGRAPHIC_CAMERA ? 1 : depth;
        const radius = inDepth ? (worldRadius * Math.abs(projection[5]) * height) / (2 * w) : 0;

        const bounds = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
        for (const corner of corners) {
            const ahead = corner.x * view[2] + corner.y * view[6] + corner.z * view[10] + view[14];
            if (ahead < camera.minZ) {
                continue;
            }

            const at = this.worldToScreen(corner);
            bounds.left = Math.min(bounds.left, at.x);
            bounds.top = Math.min(bounds.top, at.y);
            bounds.right = Math.max(bounds.right, at.x);
            bounds.bottom = Math.max(bounds.bottom, at.y);
        }

        if (bounds.left > bounds.right) {
            bounds.left = bounds.right = x;
            bounds.top = bounds.bottom = y;
        }

        return { x, y, visible: shown && inDepth && onScreen, radius, bounds };
    }

    /**
     * Push a held draft preview's new nodes off the graph's each time the picture has changed under it, once
     * nothing else is changing it. Taken only when the layout rested, the push read the nodes as they were drawn
     * then: a new node not shown yet, or still drawn at its size from before the preview's style, was left where it
     * was, over a node the graph holds, in one load and pushed clear of it in the next. Owed by every pass that
     * sees other work pending and by every rest of the layout, which a static layout woken by the last push
     * reaches within one pass, so no pass sees it running.
     */
    private spreadWhenStill(): void {
        if (layoutManagerInternals.draftHeld(this.layoutManager) === null) {
            this.#spreadOwed = false;
            return;
        }

        if (!this.updateManager.pending.pendingOnly(DRAFT_SPREAD_WORK)) {
            this.#spreadOwed = true;
            return;
        }

        if (this.#spreadOwed) {
            this.#spreadOwed = false;
            this.#spreadDraftNodes();
        }
    }

    /**
     * Under a held draft preview at rest, push each node the draft adds off every node the graph holds, and off
     * every node the draft adds that was placed before it, that it is drawn over, in the plane facing the camera,
     * and hold it there: the layout keeps nodes apart in the world, and in 3D one can still sit right behind
     * another, where the reader cannot see that it is there.
     *
     * Measured in scene units, at each node's size before the view sizes it (`node.sizeSpace`), so only the way the
     * camera faces counts, never how near it stands: measured in screen pixels, the push read whatever zoom the
     * camera had reached when the layout rested -- still framing the graph before the preview, or already framing
     * the preview -- and held the node there for good, so the same preview drew it in different places.
     */
    #spreadDraftNodes(): void {
        const held = layoutManagerInternals.draftHeld(this.layoutManager);
        const camera = this.scene.activeCamera;
        if (held === null || !camera) {
            return;
        }

        // Shown at all, not on screen now: the camera may still be on its way to framing the preview.
        const spots = [...this.drawnNodeSpots()].filter((spot) =>
            spot.node === null ? spot.at.visible : spot.node.getRenderState() === "visible",
        );
        const fresh = spots.filter((spot) => !held.has(spot.id));
        // ponytail: every new node against every node placed before it, O(new x all); DRAFT_SPREAD_LIMIT bounds it.
        if (fresh.length === 0 || fresh.length * spots.length > DRAFT_SPREAD_LIMIT) {
            return;
        }

        // The camera's right and up, which a rotation keeps unit length and square to each other.
        const view = camera.getViewMatrix().m;
        const right = new Vector3(view[0], view[4], view[8]);
        const up = new Vector3(view[1], view[5], view[9]);
        const discOf = (spot: DrawnNodeSpot): PlaneDisc => {
            const x = Vector3.Dot(spot.centre, right);
            const y = Vector3.Dot(spot.centre, up);
            // How far its drawn box reaches across the plane, at its size before the view scaled it.
            let reach = 0;
            for (const corner of spot.corners) {
                reach = Math.max(
                    reach,
                    Math.abs(Vector3.Dot(corner, right) - x),
                    Math.abs(Vector3.Dot(corner, up) - y),
                );
            }

            return { x, y, radius: reach / (spot.node?.drawnScale ?? 1) };
        };
        const kept = spots.filter((spot) => held.has(spot.id)).map((spot) => discOf(spot));
        const toLocal = this.scene.getTransformNodeByName("graph-root")?.computeWorldMatrix(true).clone().invert();
        const places = new Map<string | number, { x: number; y: number; z: number }>();
        for (const node of fresh) {
            const disc = discOf(node);
            const push = pushOff(disc, kept);
            // Where it ends up is in the way of every new node after it.
            kept.push({ x: disc.x + (push?.x ?? 0), y: disc.y + (push?.y ?? 0), radius: disc.radius });
            if (push === null) {
                continue;
            }

            const world = node.centre.add(right.scale(push.x)).add(up.scale(push.y));
            const local = toLocal === undefined ? world : Vector3.TransformCoordinates(world, toLocal);
            places.set(node.id, { x: local.x, y: local.y, z: local.z });
        }

        layoutManagerInternals.holdDraftAt(this.layoutManager, places);
        if (places.size > 0) {
            // Drawn now: on a slow machine the place reached the position array while the node stayed drawn where
            // it was, under the node it was pushed off, for good.
            this.updateManager.redrawArrangement();
        }
    }

    /**
     * Where every node is drawn, building no `Node`: each built node, then on the `"batched"` path
     * each row a batch draws with no `Node`, in row order -- the order `getNodes()` lists them.
     * A row stored with no `Node` that no batch draws yet is drawn nowhere, so it is left out.
     * @yields Each node's spot.
     * @internal
     */
    *drawnNodeSpots(): Generator<DrawnNodeSpot> {
        if (!this.scene.activeCamera) {
            return;
        }

        for (const node of dataManagerInternals.builtNodes(this.dataManager)) {
            const at = this.nodeScreenPosition(node.id);
            if (at !== undefined) {
                const corners = node.drawnBoundingBox.vectorsWorld;
                yield {
                    id: node.id,
                    row: node.index,
                    at,
                    centre: node.drawnWorldPosition,
                    corners,
                    node,
                    column: null,
                };
            }
        }

        yield* this.#columnSpots(dataManagerInternals.unbuiltRows(this.dataManager));
    }

    /**
     * Where each of some rows drawn with no `Node` is drawn; a row a batch does not draw that way
     * is left out.
     * @param rows - The rows.
     * @yields Each row's spot.
     */
    *#columnSpots(rows: Iterable<number>): Generator<DrawnNodeSpot, void> {
        const batches = this.#nodeBatches;
        const table = this.#rowTable;
        if (batches === null || table === null || batches.columnRowCount === 0) {
            return;
        }

        const root = this.scene.getTransformNodeByName("graph-root");
        const world = root?.computeWorldMatrix(true);
        const scaling = root?.absoluteScaling;
        const rootScale =
            scaling === undefined ? 1 : Math.max(Math.abs(scaling.x), Math.abs(scaling.y), Math.abs(scaling.z));
        for (const row of rows) {
            const column = batches.columnRowOf(row);
            const id = column === undefined ? undefined : dataManagerInternals.unbuiltAt(this.dataManager, row);
            if (column === undefined || id === undefined) {
                continue;
            }

            const { place, center, half } = columnRowBox(table, row, column.drawnBoxCenter);
            const corners = boxCorners(center, half, world);
            const centre = world === undefined ? place : Vector3.TransformCoordinates(place, world);
            const worldRadius = Math.max(half.x, half.y, half.z) * rootScale;
            // A row whose source is off its batch (an object row of that look) is drawn by nothing.
            const at = this.#screenSpot(centre, worldRadius, corners, batches.draws(column) && !table.isHidden(row));
            yield { id, row, at, centre, corners, node: null, column };
        }
    }

    /**
     * Convert 2D screen coordinates to 3D world coordinates via raycasting.
     * @param screenPos - Screen position to convert
     * @param screenPos.x - X coordinate in screen space
     * @param screenPos.y - Y coordinate in screen space
     * @returns World coordinates {x, y, z} or null if no intersection
     */
    screenToWorld(screenPos: { x: number; y: number }): { x: number; y: number; z: number } | null {
        return pickWorldPoint(this.scene, screenPos.x, screenPos.y);
    }

    /** The last overview projection, kept while nothing it depends on moves. */
    readonly #overview = new OverviewSource();

    /** Stops the per-frame overview watch. */
    #unwatchOverview: (() => void) | null = null;

    /**
     * Every placed node seen along the current view, laid flat in a unit frame, and the part of
     * that frame the camera shows: what a minimap draws. See `Graphty.getOverview`.
     * @param options - Point limit and density grid size.
     * @returns The overview.
     */
    getOverview(options?: OverviewOptions): GraphOverview {
        return this.#overview.read(this.overviewInputs(), options);
    }

    /**
     * Move the camera, keeping its zoom and direction, so the view is centered on a point of the
     * overview frame. See `Graphty.centerOnOverview`.
     * @param point - The point, in the frame `getOverview()` returns.
     * @param point.x - Frame x, 0 to 1 left to right.
     * @param point.y - Frame y, 0 to 1 top to bottom.
     * @param options - Animation options.
     * @returns Resolves once the camera is there.
     */
    async centerOnOverview(
        point: { x: number; y: number },
        options?: import("./screenshot/types.js").CameraAnimationOptions,
    ): Promise<void> {
        const shift = this.#overview.shift(this.overviewInputs(), point);
        if (!shift) {
            return;
        }

        const state = this.getCameraState();
        if (state.pan) {
            await this.#placeCamera({ pan: { x: state.pan.x + shift.x, y: state.pan.y + shift.y } }, options);
        } else if (state.position && state.target) {
            const move = (p: { x: number; y: number; z: number }): { x: number; y: number; z: number } => ({
                x: p.x + shift.x,
                y: p.y + shift.y,
                z: p.z + shift.z,
            });
            await this.#placeCamera({ position: move(state.position), target: move(state.target) }, options);
        }
    }

    private overviewInputs(): OverviewInputs {
        return {
            scene: this.scene,
            root: this.renderManager.graphRoot,
            lane: writableLane(this.dataManager),
            target: this.getCameraState().target,
        };
    }

    /**
     * The node or edge under a point on the element, as a click there would see it. A node wins
     * over an edge drawn beneath it; an edge is found within a few pixels of its line.
     * @param point - The point, in CSS pixels from the element's top-left corner.
     * @param point.x - X coordinate
     * @param point.y - Y coordinate
     * @returns `{ kind: "node", id }`, `{ kind: "edge", id }`, or `null` when nothing is there.
     */
    elementAt(point: { x: number; y: number }): ElementAtResult | null {
        const id = pickNodeId(this.scene, point.x, point.y);
        if (id !== undefined) {
            return { kind: "node", id };
        }

        const edgeId = this.pickEdgeId(point.x, point.y);
        return edgeId === undefined ? null : { kind: "edge", id: edgeId };
    }

    /**
     * The group outline under a point, where no node and no edge is; see
     * `Graphty.groupOutlineAt`.
     * @param point - The point, in CSS pixels from the element's top-left corner.
     * @param point.x - X coordinate
     * @param point.y - Y coordinate
     * @returns `{ kind: "group-outline", layer, shader, group }`, or `null` when no outline is there.
     */
    groupOutlineAt(point: { x: number; y: number }): GroupOutlineAtResult | null {
        if (this.elementAt(point) !== null) {
            return null;
        }

        const hit = this.renderManager.pickGroupOutline(point.x, point.y);
        return hit === null ? null : { kind: "group-outline", layer: hit.layer, shader: hit.shader, group: hit.group };
    }

    /**
     * What the shaders draw now; see `Graphty.drawnShaders`.
     * @returns Per node shader its counts, and the group outlines drawn last frame.
     */
    drawnShaders(): DrawnShaders {
        const nodes = NodeShaderDrawing.peek(this.scene)?.drawnById() ?? new Map();
        const outlines = this.renderManager.shaderPasses().outline?.drawn() ?? [];
        return {
            nodes,
            groupOutlines: outlines.map(({ layer, shader, groups }) => ({ layer, shader, groups: [...groups] })),
        };
    }

    /**
     * The drawn edge at a point.
     * @param x - X in CSS pixels from the canvas's left edge.
     * @param y - Y in CSS pixels from the canvas's top edge.
     * @returns The edge's id, or `undefined` when no drawn edge is that close.
     */
    /**
     * The `Edge`s built so far, building none: the element's own walks (a pick, a hover, a
     * restyle, a dimension switch) visit these, since an edge stored with no `Edge` has no line
     * object of its own to pick, restyle or rebuild. Every edge while all are built.
     * @returns They.
     */
    private builtEdges(): MapIterator<Edge> {
        return dataManagerInternals.builtEdges(this.dataManager).values();
    }

    private pickEdgeId(x: number, y: number): EdgeId | undefined {
        return pressEdgeAt(this.scene, () => this.builtEdges(), x, y, this.pickProjection(), this.rowLinePicks());
    }

    /**
     * The edges drawn with no `Edge` on the `"batched"` path, as an edge pick measures them: a pick names such an
     * edge by its id and builds no `Edge` for it.
     * @returns Them, or null off the `"batched"` path.
     */
    private rowLinePicks(): RowLinePicks | null {
        const lines = this.#edgeRowLines;
        if (lines === null) {
            return null;
        }

        return {
            forEachShown: (visit, only) => {
                lines.forEachShown(visit, only);
            },
            forEachShownCurve: (visit, only, near) => {
                lines.forEachShownCurve(visit, only, near);
            },
            idOf: (row) => dataManagerInternals.unbuiltEdgeId(this.dataManager, row),
        };
    }

    /**
     * Get the active camera controller.
     * @returns The active camera controller or null if none active
     */
    getCameraController(): CameraController | null {
        return this.camera.getActiveController();
    }

    /**
     * Get the Babylon.js mesh for a node by its ID.
     * @param nodeId - ID of the node
     * @returns The node's mesh or null if not found
     */
    getNodeMesh(nodeId: string): AbstractMesh | null {
        // Through `getNode`, not the raw map, so an id printed as text still finds a node the
        // file supplied as a number. Reading the map directly is what made Locate and Zoom to
        // selection silent no-ops on every sample with numeric ids.
        const node = this.dataManager.getNode(nodeId);
        return node?.mesh ?? null;
    }

    /**
     * Wait for every queued graph operation to finish.
     * @remarks
     * This waits for the operation QUEUE -- data loading, layout changes, algorithm runs -- and
     * for nothing else. When it resolves, everything asked for has been carried out; the layout
     * may still be running, the camera may still be moving, and a picture -- a background image,
     * a node's image or 3D model -- may still be loading, because none of those is a queued
     * operation. One exception: a layout a WebGPU device loss interrupted is waited for until it
     * has settled again, on the accelerator brought back or on the CPU.
     *
     * For a picture that will not change again -- a screenshot, a video frame, a visual
     * regression snapshot -- wait for {@link Graph.waitForStableFrame} instead, which waits for
     * this queue AND for the layout to converge AND for the camera to finish framing AND for a
     * frame to be drawn in that state.
     *
     * Nor does it wait for a frame, and a node's mesh is moved to its layout position only by a
     * frame. So `Node.getPosition()` and {@link Graph.nodeScreenPosition} read right after this
     * resolves can still see a new node at its mesh template's position; wait for
     * {@link Graph.waitForStableFrame} before reading where nodes are drawn.
     * @returns Promise that resolves when all operations are complete
     * @since 1.0.0
     * @see {@link zoomToFit} to zoom after settling
     * @see {@link captureScreenshot} for capturing stable views
     * @example
     * ```typescript
     * // Wait for layout to settle before zooming
     * await graph.addNodes(nodes);
     * await graph.addEdges(edges);
     * await graph.waitForSettled();
     * graph.zoomToFit();
     *
     * // Wait for the finished picture -- pictures loaded, layout at rest -- before a screenshot
     * await graph.setLayout('circular');
     * await graph.waitForStableFrame();
     * const screenshot = await graph.captureScreenshot();
     *
     * // Chain operations with settle
     * await graph.runAlgorithm('graphty', 'pagerank');
     * await graph.waitForSettled();
     * console.log('Algorithm complete, results available');
     * ```
     */
    async waitForSettled(): Promise<void> {
        // Style edits are not queued: they are written at once and repainted on the session's
        // derivation lane, which is one of the entries this waits for.
        await this.untilNothingIsAhead();
    }

    /**
     * Whether the picture on screen is the finished one.
     * @remarks
     * True only when the layout has converged, the camera has finished framing the graph, no
     * style work is queued, AND a frame has been drawn in that state. False again the moment any
     * of that stops being true -- new data, a new layout, a re-frame.
     *
     * It is deliberately silent about the reader: someone dragging the camera or a node changes
     * the picture, and the element does not call that unstable.
     * @returns True when the last frame drawn is the last frame that will change.
     * @since 2.0.0
     * @example
     * ```typescript
     * if (graph.isFrameStable) {
     *   const screenshot = await graph.captureScreenshot();
     * }
     * ```
     */
    get isFrameStable(): boolean {
        return this.updateManager.frameIsStable;
    }

    /**
     * Whether a frame showing the graph's nodes has been drawn.
     *
     * True from the first frame that draws the nodes, while the layout may still be moving them,
     * until the graph is emptied of every node. The `graph-first-frame` event announces the moment
     * it becomes true. A page uses it to take a loading placeholder away.
     * @returns True once the nodes are on screen.
     * @beta
     */
    get isGraphDrawn(): boolean {
        return this.updateManager.graphIsDrawn;
    }

    /**
     * Wait until the picture is final.
     * @remarks
     * Resolves when all four of these are true, in this order: every queued operation has run,
     * the layout has converged, the camera has finished framing what the layout arrived at, and a
     * frame has been drawn showing it. Every node's mesh is then where the layout put it, so this
     * is what to wait for before reading `Node.getPosition()` or {@link Graph.nodeScreenPosition}.
     *
     * The `graph-settled` event is NOT that moment. It fires the instant the layout engine
     * reports convergence, in the same update pass that merely ASKS for the final framing, so a
     * consumer who photographs on that event photographs a camera that is still moving -- by
     * tens of thousands of projected pixels on a force layout. This is the method that means what
     * that event is usually mistaken for.
     *
     * It rejects rather than resolving when the picture has not come to rest in time, and the
     * error names what was still moving. A wait for a final frame that quietly gives up and
     * returns a moving one is worse than no wait at all: the caller cannot tell the two apart.
     * @param options - How the wait is bounded.
     * @returns Promise that resolves once a frame of the finished picture has been drawn.
     * It also rejects, at once, when the graph is shut down -- the element was removed from the page
     * -- before the picture came to rest, or had been already when the wait started: a graph that
     * is gone will never draw again, so there is nothing to wait for.
     * @throws Error when the picture is still changing when the timeout expires; the message names
     *   what was still unfinished and how many frames were drawn while it waited.
     * @throws A `GraphtyError` with `E_DISPOSED` when the graph is shut down (the element left the
     *   page) before or during the wait.
     * @since 2.0.0
     * @example
     * ```typescript
     * await graph.addNodes(nodes);
     * await graph.addEdges(edges);
     * await graph.waitForStableFrame();
     * const screenshot = await graph.captureScreenshot();
     * ```
     */
    async waitForStableFrame(options: StableFrameOptions = {}): Promise<void> {
        // Read through a plain type: the option is deprecated for callers, not for its own implementation.
        const bound: { timeoutMs?: number } = options;
        const timeoutMs = bound.timeoutMs ?? defaultStableFrameTimeoutMs();
        // Counted so a timeout can tell a picture that kept changing from a page that stopped
        // drawing: a GPU far behind blocks the page for seconds per frame, and whatever the last
        // frame left unfinished is then all the reason names.
        const firstFrame = this.scene.getRenderId();
        const wait: StableFrameWait = { gaveUp: false, stop: undefined, resizes: 0 };
        let timer: ReturnType<typeof setTimeout> | undefined;
        let onTeardown: (() => void) | undefined;
        const teardown = this.#teardown.signal;

        try {
            await Promise.race([
                this.untilFrameIsStable(wait),
                // A shut-down graph never draws again: end the wait now rather than at the timeout.
                new Promise<never>((_resolve, reject) => {
                    onTeardown = () => {
                        reject(
                            new GraphtyError({
                                code: "E_DISPOSED",
                                message: "waitForStableFrame(): the graph was shut down (its element left the page)",
                                source: "view",
                                details: { disposed: "graph" },
                            }),
                        );
                    };

                    if (teardown.aborted) {
                        onTeardown();
                    } else {
                        teardown.addEventListener("abort", onTeardown, { once: true });
                    }
                }),
                new Promise<never>((_resolve, reject) => {
                    timer = setTimeout(() => {
                        const frames = this.scene.getRenderId() - firstFrame;
                        reject(
                            new Error(
                                `The graph was still changing ${String(timeoutMs)} ms after ` +
                                    `waitForStableFrame() was called: ${this.whyTheFrameIsNotStable(wait)}; ` +
                                    `${String(frames)} ${frames === 1 ? "frame was" : "frames were"} drawn while it waited.`,
                            ),
                        );
                    }, timeoutMs);
                }),
            ]);
        } finally {
            if (timer !== undefined) {
                clearTimeout(timer);
            }

            if (onTeardown !== undefined) {
                teardown.removeEventListener("abort", onTeardown);
            }

            // A wait that ended, timed out or was torn down starts no further round (issue #3528).
            wait.gaveUp = true;
            wait.stop?.();
        }
    }

    /**
     * Resolve once every style change made so far is drawn on the canvas: the repaint passes have
     * ended (`styles.settled()`) and the renderer has applied their last batch. A large graph's
     * repaint is spread over many frames, so `styles.settled()` alone resolves while the canvas
     * still shows the old colors (ws-polish 3), and paint applied to the meshes is not on the canvas until a frame
     * draws it: a layout reading node sizes, or `update()` pumped by hand, applies it between frames (#10322).
     * Called before an edit is made (in a listener that runs ahead of the one making it), it does not wait for that
     * edit. It does not wait for the layout or the camera, as
     * {@link Graph.waitForStableFrame} does, and it never rejects: a graph shut down ends the wait.
     * @returns Promise that resolves once the last repaint batch has been applied.
     * @beta
     */
    async waitForPainted(): Promise<void> {
        await this.getSession().styles.settled();
        const painter = this.getStylePainter();
        const teardown = this.#teardown.signal;

        if ((!painter.hasPending && !this.#paintUndrawn) || teardown.aborted) {
            return;
        }

        await new Promise<void>((resolve) => {
            const done = (): void => {
                this.scene.onAfterRenderObservable.remove(observer);
                teardown.removeEventListener("abort", done);
                resolve();
            };
            const observer = this.scene.onAfterRenderObservable.add(() => {
                if (!painter.hasPending) {
                    done();
                }
            });
            teardown.addEventListener("abort", done, { once: true });
        });
    }

    /**
     * The unbounded half of {@link Graph.waitForStableFrame}.
     * @param wait - Whether the caller gave up, and how to stop the round waiting now.
     * @returns Promise that resolves once a frame of the finished picture has been drawn.
     */
    private async untilFrameIsStable(wait: StableFrameWait): Promise<void> {
        // Until one round finds nothing owed: an operation queued while a round waited -- after its
        // queue drain, or while the label counts were announced -- is waited for by the next one
        // (issue #3528).
        do {
            // The queue first: a layout change or a data load that has not run yet is going to move
            // the picture, so a frame that is final right now is final about the wrong graph.
            await this.untilNothingIsAhead();
            // Then the frame, and what only frames end: the picture, and the label counts it drew.
            await this.untilNothingIsOwed(wait);
            // A canvas whose box changed (a panel opened beside it) is drawn at its old size until the element's
            // ResizeObserver runs, after the page's animation frames, and a frame loop at rest does not look: the
            // picture is not final, and `nodeScreenPosition` and `elementAt` read a framing for the old size
            // (issue #10320). Taken now, a refit it starts is waited for by the next round.
        } while (!wait.gaveUp && (this.resizedFor(wait) || !this.updateManager.nothingIsOwed()));
    }

    /**
     * Take the canvas's box now, counting a change for the reason a timed-out wait names.
     * @param wait - The wait asking.
     * @returns Whether the canvas's render size changed.
     */
    private resizedFor(wait: StableFrameWait): boolean {
        const resized = this.renderManager.resize();
        if (resized) {
            wait.resizes++;
        }

        return resized;
    }

    /**
     * Wait for what both settle waits wait for first, written once so the two cannot drift: the
     * queue, then the `wait` work in the record of pending work that ends without a frame -- loads
     * held behind the autosave restore, suggested styles still being stacked, the repaint of style
     * edits, and the queue again for anything they queued (issue #4219).
     */
    private async untilNothingIsAhead(): Promise<void> {
        await this.untilQueueDrained();
        await this.updateManager.pending.settled();
    }

    /**
     * Wait until every queued operation has run, including a queued command that gave its slot up
     * to wait for a key held beside the queue: the queue goes idle while that one is still owed.
     */
    private async untilQueueDrained(): Promise<void> {
        await this.operationQueue.waitForCompletion();
        while (await dispatcherOf(this.session).waitersSettled()) {
            await this.operationQueue.waitForCompletion();
        }
    }

    /**
     * Wait until nothing is owed to the picture, asked after every pass rather than on the edge the
     * `graph-frame-stable` event marks; see `UpdateManager.onceNothingIsOwed`.
     * @param wait - Whether the caller gave up, and where to leave how to stop waiting.
     * @returns Promise that resolves once nothing is owed, soon when nothing already is.
     */
    private async untilNothingIsOwed(wait: StableFrameWait): Promise<void> {
        if (wait.gaveUp) {
            return;
        }

        await new Promise<void>((resolve) => {
            wait.stop = this.updateManager.onceNothingIsOwed(resolve);
        });
    }

    /**
     * Whether an operation is queued or running, or a queued command waits beside the queue for a key.
     * @returns True while the graph is about to change.
     */
    private operationsPending(): boolean {
        return this.operationQueue.hasWork || dispatcherOf(this.session).hasWaiters;
    }

    /**
     * What is still moving, for the message a timed-out wait carries. Once the picture on screen is
     * final it names what else held the wait -- the GPU still drawing that frame, a canvas resized
     * round after round -- and never calls a wait that did not end "final" (issue #10721).
     * @param wait - The wait that timed out.
     * @returns One phrase naming what has not finished.
     */
    private whyTheFrameIsNotStable(wait: StableFrameWait): string {
        if (this.operationsPending()) {
            const queue = this.operationQueue.getStats();
            const count = queue.pending + queue.size;
            return count > 0
                ? `${String(count)} queued operations have not finished`
                : "a queued operation has not finished";
        }

        if (this.updateManager.frameIsStable) {
            // Only `wait` work is left: the label counts, a load held behind the restore, ...
            const held = this.updateManager.pending.firstPending("wait")?.reason ?? this.updateManager.whatTheGpuOwes();
            if (held !== null) {
                return held;
            }

            if (wait.resizes > 0) {
                return `the canvas was resized ${String(wait.resizes)} ${wait.resizes === 1 ? "time" : "times"} while it waited`;
            }

            // Nothing is owed now, so the timer ran before any update pass or frame could end the wait:
            // the page's main thread was held (a long task) past the timeout.
            return "nothing was owed any more, but no update pass ran to end the wait before the timeout";
        }

        return this.updateManager.whyFrameIsNotStable();
    }

    /**
     * One node of a shape and color drawn alone, as the graph draws its nodes, for a key or a
     * picker. See {@link NodeThumbnailOptions}. Drawn once per shape, color, size, 2D and lighting.
     * @param options - The shape, color and size.
     * @returns The picture as a PNG data URL, on a transparent background.
     */
    async nodeThumbnail(options: NodeThumbnailOptions): Promise<string> {
        const key = JSON.stringify([
            options.shape,
            options.color,
            options.size,
            this.getViewMode() === "2d",
            this.#lighting,
        ]);
        let shot = this.#thumbnails.get(key);
        if (shot === undefined) {
            // One at a time: every thumbnail is drawn at the same place, seen by the same mask.
            const is2D = this.getViewMode() === "2d";
            shot = this.#thumbnailQueue.then(async () => {
                // Drawn by a camera of its own from a mesh built now: a frozen list of what is
                // drawn would leave that mesh out and the picture empty. nodeThumbnail draws in
                // the same task, while the screenshot holds the frame loop that freezes it again.
                this.updateManager.thawActiveMeshes();
                return nodeThumbnail(this.engine, this.scene, is2D, options);
            });
            this.#thumbnailQueue = shot.catch(() => undefined);
            this.#thumbnails.set(key, shot);
            // A failed picture is not kept: the next call tries again.
            shot.catch(() => {
                this.#thumbnails.delete(key);
            });
        }
        return shot;
    }

    /**
     * The record of a model `modelThumbnail` or `modelPreview` can draw, and its stand-ins.
     * @param ref - What `node.model` takes.
     * @param standInMissing - Draw a model waiting for pictures or materials with them stood in for.
     * @returns The record and, for a waiting model, what stands in.
     * @throws GraphtyError as `modelThumbnail` does.
     */
    async #drawableModel(
        ref: string,
        standInMissing: boolean,
    ): Promise<{ record: AssetRecord; standIn: ReturnType<AssetsApiInternal["standIn"]> }> {
        const { assets } = this.getSession();
        const held = assets.find(ref); // the session's find, not Array.find
        if (held === undefined && !ref.startsWith("asset:sample/")) {
            throw new GraphtyError({
                code: "E_MODEL_UNKNOWN_ASSET",
                source: "data",
                message: `No model is held as ${ref}.`,
                details: { ref },
            });
        }

        // A model held while its pictures still download is drawn now, with them stood in for.
        const record =
            standInMissing && held?.state === "rejected" && (assets as AssetsApiInternal).standIn(held.id) !== undefined
                ? held
                : await assets.ready(ref);
        const problem =
            record.kind === "image"
                ? {
                      code: "E_MODEL_FORMAT_UNSUPPORTED",
                      params: { format: record.format, fileName: record.path ?? "", assetKind: "image" },
                  }
                : record.problems[0];
        const standIn =
            standInMissing && record.state !== "accepted"
                ? (assets as AssetsApiInternal).standIn(record.id)
                : undefined;
        if ((record.state !== "accepted" && standIn === undefined) || record.kind === "image") {
            throw new GraphtyError({
                code: (problem?.code ?? "E_MODEL_UNKNOWN_ASSET") as GraphtyError["code"],
                source: "data",
                message: `The model ${ref} cannot be drawn.`,
                details: problem?.params ?? { ref },
            });
        }

        return { record, standIn };
    }

    /**
     * The model's template in a scene, built for the style's geometry options. See `modelPreview`.
     * @param scene - The scene.
     * @param ref - What `node.model` takes.
     * @param record - The model's record.
     * @param standIn - What stands in for a waiting model's missing parts.
     * @param style - The node's style values.
     * @param hidden - The pictures drawn without.
     * @returns The template, the caller's to dispose.
     */
    async #modelTemplate(
        scene: Scene,
        ref: string,
        record: AssetRecord,
        standIn: ReturnType<AssetsApiInternal["standIn"]>,
        style: Readonly<Partial<Record<Channel, ChannelValue>>>,
        hidden: readonly string[] = [],
    ): Promise<ModelTemplate> {
        const { assets } = this.getSession();
        const shape = {
            type: "box",
            model: ref,
            modelSourceUp: style["node.modelSourceUp"],
            modelTurn: style["node.modelTurn"],
            modelCenter: style["node.modelCenter"],
            modelFit: style["node.modelFit"],
            modelTint: style["node.modelTint"],
            modelDoubleSided: style["node.modelDoubleSided"],
            modelAnimation: style["node.modelAnimation"],
        } as NonNullable<NodeStyleConfig["shape"]>;
        const container = await loadModel(
            scene,
            standIn?.files ?? assets.files(record.id),
            standIn?.main ?? record.path ?? "",
            standIn?.format ?? record.format,
            standIn?.skipped ?? record.skipped,
            hidden,
        ).catch((error: unknown) => {
            if (!(error instanceof ModelLoadFailure)) {
                throw error;
            }

            throw new GraphtyError({
                code: error.fact.code as GraphtyError["code"],
                source: "data",
                message: `The model ${ref} could not be drawn.`,
                details: error.fact.params,
            });
        });
        const chunk = await loadChunk();
        // `node.texture`, as a model node takes it: every material's base picture. Held while the
        // scene lives (a preview's) or until a thumbnail is drawn.
        const picture = style["node.texture"];
        const textures = typeof picture === "string" ? TextureCache.forScene(scene, this.getSession()) : null;
        const image = typeof picture === "string" ? ((await textures?.load(picture)) ?? null) : null;
        if (image !== null && typeof picture === "string") {
            textures?.hold(picture, 1);
        }
        return chunk
            .prepareTemplate(
                scene,
                container,
                `graphty-model-preview-${record.digest.slice(0, 8)}`,
                {
                    ...optionsOf(shape, standIn === undefined ? assets.inspect(record.id).upAxis : "unknown", {
                        unlit: style["node.unlit"] === true,
                        wireframe: style["node.wireframe"] === true,
                    }),
                    image,
                },
                () => chunk.neutralEnvironment(scene),
            )
            .catch((error: unknown) => {
                // As a node reports it (ModelCache): a file that loads but cannot be built into a
                // template is E_MODEL_PARSE, never a bare error that reads as "no WebGL".
                throw new GraphtyError({
                    code: "E_MODEL_PARSE",
                    source: "data",
                    message: `The model ${ref} could not be drawn.`,
                    details: { format: record.format },
                    cause: error,
                });
            });
    }

    /**
     * One model drawn live, as a node draws it, in a canvas filling an element of the caller's,
     * with a camera the reader turns by dragging. See {@link ModelPreviewOptions}.
     * @param ref - What `node.model` takes.
     * @param host - The element the preview's canvas fills.
     * @param options - The node's style values, and whether a waiting model is drawn with stand-ins.
     * @returns The preview, once the model is drawn.
     * @throws GraphtyError as `modelThumbnail` does.
     */
    async modelPreview(ref: string, host: HTMLElement, options: ModelPreviewOptions = {}): Promise<ModelPreview> {
        const { record, standIn } = await this.#drawableModel(ref, options.standInMissing === true);
        const hidden = options.hiddenTextures ?? record.defaults?.hiddenTextures ?? [];
        // Loaded on first use: most pages never show a model preview.
        const { LiveModelPreview, PreviewEngines } = await import("./meshes/ModelPreview");
        if (this.#previewEngines === undefined) {
            this.#previewEngines = new PreviewEngines();
            if (this.#teardown.signal.aborted) {
                // The graph went while the module loaded: engines given back are freed, not kept.
                this.#previewEngines.dispose();
            }
        }
        const preview = new LiveModelPreview(
            host,
            async (scene, style) => this.#modelTemplate(scene, ref, record, standIn, style, hidden),
            this.#lighting,
            this.#previewEngines,
            record.defaults?.style,
        );
        try {
            await preview.update(options.style ?? {});
        } catch (error) {
            preview.dispose();
            throw error;
        }
        return preview;
    }

    /**
     * One node drawn as a model, alone, as the graph draws it, on a transparent background. See
     * {@link ModelThumbnailOptions}. Waits for the asset to settle; queued with `nodeThumbnail` and
     * drawn once per asset digest, size, style values, 2D and lighting.
     * @param ref - What `node.model` takes: an asset id, a sample's id, or a URL the session holds.
     * @param options - The size and the node's style values.
     * @returns The picture as a PNG data URL.
     * @throws GraphtyError `E_MODEL_UNKNOWN_ASSET` when the session holds nothing under `ref`; for a
     *     rejected or waiting model, its first problem's code and params (a waiting model with
     *     `standInMissing` is drawn unless it waits for its geometry or an answer); for an accepted model that
     *     could not be drawn, the load failure's code (`E_MODEL_STRUCTURE`, `E_MODEL_PARSE`,
     *     `E_MODEL_DECODER_UNAVAILABLE`, `E_MODEL_EXTERNAL_URL`) and its params as `details`.
     */
    async modelThumbnail(ref: string, options: ModelThumbnailOptions = {}): Promise<string> {
        const { record, standIn } = await this.#drawableModel(ref, options.standInMissing === true);
        const style = { ...record.defaults?.style, ...options.style };
        const hidden = options.hiddenTextures ?? record.defaults?.hiddenTextures ?? [];
        const is2D = this.getViewMode() === "2d";
        const key = JSON.stringify([
            standIn === undefined ? "model" : "model-stand-in",
            record.digest === "" ? record.id : record.digest,
            standIn?.skipped ?? [],
            hidden,
            options.size,
            style["node.color"],
            style["node.modelSourceUp"],
            style["node.modelTurn"],
            style["node.modelCenter"],
            style["node.modelFit"],
            style["node.modelTint"],
            style["node.modelDoubleSided"],
            style["node.modelAnimation"],
            style["node.modelAnimationOffset"],
            style["node.unlit"],
            style["node.wireframe"],
            style["node.texture"],
            is2D,
            this.#lighting,
        ]);
        let shot = this.#thumbnails.get(key);
        if (shot === undefined) {
            shot = this.#thumbnailQueue.then(async () => {
                const template = await this.#modelTemplate(this.scene, ref, record, standIn, style, hidden);
                try {
                    // As nodeThumbnail: the instance is made now, so the frozen list must not leave it out.
                    this.updateManager.thawActiveMeshes();
                    return await modelThumbnail(this.engine, this.scene, is2D, template, options);
                } finally {
                    template.dispose();
                    const picture = style["node.texture"];
                    if (typeof picture === "string") {
                        TextureCache.forScene(this.scene, this.getSession())?.hold(picture, -1);
                    }
                }
            });
            this.#thumbnailQueue = shot.catch(() => undefined);
            this.#thumbnails.set(key, shot);
            shot.catch(() => {
                this.#thumbnails.delete(key);
            });
        }
        return shot;
    }

    /**
     * The scene `checkModel` builds its templates in: a virtual scene of the graph's engine, which
     * nothing draws. Built in the graph's own scene, a check's loading, meshes and shaders each
     * made the graph draw a frame that showed nothing new, about ten per model -- under software
     * WebGL on a busy machine, seconds of drawing for a dialog's check (#9219). Kept for the next
     * check, so its environment loads once; the engine frees it with itself.
     * @returns The scene.
     */
    #checkScene(): Scene {
        const held = this.#checkSceneHeld;
        if (held !== null && !held.isDisposed && held.getEngine() === this.engine) {
            return held;
        }

        const scene = new Scene(this.engine, { virtual: true });
        // Nothing is drawn or picked in it: the graph's canvas input stays the graph scene's alone.
        scene.detachControl();
        this.#checkSceneHeld = scene;
        return scene;
    }

    /**
     * Whether a model can be drawn, without drawing it: its template is built once and freed. See
     * {@link ModelCheck}. Kept by the model's files, so asking again, or for every member of a set,
     * costs one build each.
     * @param ref - What `node.model` takes.
     * @param options - A signal, and whether a waiting model's stand-ins count.
     * @returns Whether it can be drawn, and why not.
     */
    async checkModel(ref: string, options: ModelCheckOptions = {}): Promise<ModelCheck> {
        const { signal } = options;
        signal?.throwIfAborted();
        if (this.engine instanceof NullEngine) {
            return { drawable: null };
        }

        const failed = (error: unknown): ModelCheck => {
            if (!isGraphtyError(error)) {
                throw error;
            }

            return {
                drawable: false,
                failure: { code: error.code, params: (error.details ?? {}) as CodedFact["params"] },
            };
        };
        const found = await this.#drawableModel(ref, options.standInMissing === true).catch(failed);
        signal?.throwIfAborted();
        if ("drawable" in found) {
            return found;
        }

        const { record, standIn } = found;
        // A model waiting by address has no digest yet: its provisional id names it.
        const key = JSON.stringify([
            record.digest === "" ? record.id : record.digest,
            standIn === undefined ? "model" : "model-stand-in",
            standIn?.skipped ?? [],
        ]);
        let check = this.#modelChecks.get(key);
        if (check === undefined) {
            check = this.#thumbnailQueue.then(async () => {
                try {
                    (await this.#modelTemplate(this.#checkScene(), ref, record, standIn, {})).dispose();
                    return { drawable: true };
                } catch (error) {
                    return failed(error);
                }
            });
            this.#thumbnailQueue = check.catch(() => undefined);
            this.#modelChecks.set(key, check);
            // Only a success belongs to the digest: a failure can come from the record leaving the
            // assets mid-check (E_MODEL_UNKNOWN_ASSET), and the same files added again must be checked anew.
            const settled = check;
            settled.then(
                (result) => {
                    if (result.drawable !== true && this.#modelChecks.get(key) === settled) {
                        this.#modelChecks.delete(key);
                    }
                },
                () => {
                    if (this.#modelChecks.get(key) === settled) {
                        this.#modelChecks.delete(key);
                    }
                },
            );
        }

        const result = await check;
        signal?.throwIfAborted();
        return result;
    }

    /**
     * Capture a screenshot of the current graph visualization.
     * @param options - Screenshot options (format, resolution, destinations, etc.)
     * @returns Promise resolving to ScreenshotResult with blob and metadata
     * @example
     * ```typescript
     * // Basic PNG screenshot
     * const result = await graph.captureScreenshot();
     *
     * // High-res JPEG with download
     * const result = await graph.captureScreenshot({
     *   format: 'jpeg',
     *   multiplier: 2,
     *   destination: { download: true }
     * });
     *
     * // Copy to clipboard
     * const result = await graph.captureScreenshot({
     *   destination: { clipboard: true }
     * });
     * ```
     */
    async captureScreenshot(options?: ScreenshotOptions): Promise<ScreenshotResult> {
        const screenshotCapture = new ScreenshotCapture(
            this.engine,
            this.scene,
            this.canvas,
            this,
            () => {
                this.renderManager.requestFrame();
            },
            () => this.session.styles.legend(),
            () => {
                this.renderManager.drawNow();
            },
        );
        // Under antialias "at-rest" a screenshot is the multisampled picture, moving or not.
        const release = this.renderManager.holdSmooth();
        try {
            return await screenshotCapture.captureScreenshot(options);
        } finally {
            release();
        }
    }

    /**
     * Check if screenshot can be captured with given options.
     * @param options - Screenshot options to validate
     * @returns Promise<CapabilityCheck> - Result indicating whether screenshot is supported
     * @example
     * ```typescript
     * // Check if 4x multiplier is supported
     * const check = await graph.canCaptureScreenshot({ multiplier: 4 });
     * if (!check.supported) {
     *   console.error('Cannot capture:', check.reason);
     * } else if (check.warnings) {
     *   console.warn('Warnings:', check.warnings);
     * }
     *
     * // Check 8K resolution
     * const check8k = await graph.canCaptureScreenshot({
     *   width: 7680,
     *   height: 4320
     * });
     * console.log(`Memory: ${check8k.estimatedMemoryMB.toFixed(0)}MB`);
     * ```
     */
    async canCaptureScreenshot(
        options?: ScreenshotOptions,
    ): Promise<import("./screenshot/capability-check.js").CapabilityCheck> {
        const { canCaptureScreenshot } = await import("./screenshot/capability-check.js");
        return canCaptureScreenshot(this.canvas, options ?? {});
    }

    /**
     * Record a video: a still recording, or a tour.
     *
     * A still recording lasts `duration` and records from `camera` (or the camera as it is). A tour
     * recording (`tour`: a saved tour's name, a tour, or stops, as `playTour` takes) opens on the
     * first stop, flies the tour and lasts as long as it does unless `duration` is given, then puts
     * the camera back. With `motion: "authored"` each flight is recorded as authored even under
     * reduced motion. `animation-progress` reports 0 to 100 as it records; a tour also fires
     * `tour-progress` at each stop.
     * @param options - What to record and how.
     * @returns The video and what was recorded.
     * @throws A `GraphtyError`: `E_BAD_COMMAND` `{ reason: "conflict", options }` for `tour` with
     *     `cameraPath`, or either with `cameraMode: "stationary"`; `{ reason: "missing-option",
     *     option }` for a still recording (or the `string[]` tour form) without `duration`, or
     *     `cameraMode: "animated"` without a tour; `{ reason: "no-stops" }` for an empty tour; the
     *     problem `planTour` reports for a tour that cannot be played; `E_UNSUPPORTED`
     *     `{ reason: "xr", mode }` while immersive; `E_CANCELED` (an `AnimationCanceledError`) when
     *     canceled; `E_CAPTURE_FAILED` `{ media: "video", reason }` when the tab is hidden
     *     (`"hidden"`), the canvas changes size (`"resized"`), or the tour ends early
     *     (`"interrupted"`, `"replaced"`, `"mode-changed"`).
     * @example
     * ```typescript
     * // A 5-second still video
     * const still = await graph.captureAnimation({ duration: 5000 });
     *
     * // A saved tour, as long as the tour, saved as a file
     * const tour = await graph.captureAnimation({ tour: "intro", destination: { download: true } });
     *
     * // Stops given inline: a stop's duration is its flight there
     * const inline = await graph.captureAnimation({
     *   tour: [{ view: "fitToGraph", hold: 1000 }, { view: "topView", duration: 1500, hold: 1000 }],
     * });
     * ```
     */
    async captureAnimation(
        options: import("./video/VideoCapture.js").AnimationOptions,
    ): Promise<import("./video/VideoCapture.js").AnimationResult> {
        const tourInput = recordingTour(options);
        const immersive = this.#immersiveProblem();
        if (immersive !== null) {
            throw cameraRefusal(immersive);
        }
        const flown = tourInput === null ? undefined : this.#checkedTour(tourInput);

        const { AnimationCanceledError, MediaRecorderCapture, holdCameraForCapture } =
            await import("./video/MediaRecorderCapture.js");

        // A frame reaches the recorder once the engine has ended it: WebGPU submits the frame's
        // work only in endFrame(), so a copy made from the scene's after-render would read a canvas
        // that does not hold the frame yet. A tick that ends with no scene drawn is no frame.
        const capture = new MediaRecorderCapture((onFrame) => {
            let drawn = false;
            const afterRender = this.scene.onAfterRenderObservable.add(() => {
                drawn = true;
            });
            const endFrame = this.engine.onEndFrameObservable.add(() => {
                if (drawn) {
                    drawn = false;
                    onFrame();
                }
            });
            return () => {
                this.scene.onAfterRenderObservable.remove(afterRender);
                this.engine.onEndFrameObservable.remove(endFrame);
            };
        });

        const { signal } = options;
        if (signal?.aborted === true) {
            throw new AnimationCanceledError();
        }

        // Store reference for cancellation
        this.activeCapture = capture;
        const onAbort = (): void => {
            this.cancelAnimationCapture();
        };
        signal?.addEventListener("abort", onAbort, { once: true });

        // Set up progress event handler
        const onProgress = (progress: number): void => {
            this.eventManager.emit("animation-progress", { progress });
        };

        // A recording takes a frame from the canvas only when one is drawn, so a graph drawn on
        // demand draws every frame while it records: a still graph would otherwise record nothing.
        const releaseFrames = animatesEveryFrame(this.scene);

        try {
            let result: import("./video/VideoCapture.js").AnimationResult;
            if (flown !== undefined) {
                result = await this.#recordTour(options, flown, capture, onProgress);
            } else {
                // A still recording, from the camera asked for
                const restoreCamera = options.camera ? await holdCameraForCapture(this, options.camera) : undefined;
                try {
                    result = await capture.captureRealtime(this.canvas, options, onProgress);
                } finally {
                    await restoreCamera?.();
                }
            }

            this.handleVideoDownload(result, options);
            return result;
        } finally {
            releaseFrames();
            signal?.removeEventListener("abort", onAbort);
            // Clear reference when done
            if (this.activeCapture === capture) {
                this.activeCapture = null;
            }
        }
    }

    /**
     * Record a tour: stop 0 put in place before the recorder starts, the tour flown from the
     * recorder's first data, and the camera put back afterwards. Without `duration` the recording
     * ends with the tour and its progress follows the tour's frame clock; a tour ending early
     * fails the recording.
     * @param options - The recording's options.
     * @param flown - The checked tour.
     * @param capture - The recorder.
     * @param onProgress - Reports progress, 0 to 100.
     * @returns The recording.
     */
    async #recordTour(
        options: import("./video/VideoCapture.js").AnimationOptions,
        flown: FlownTour,
        capture: import("./video/MediaRecorderCapture.js").MediaRecorderCapture,
        onProgress: (progress: number) => void,
    ): Promise<import("./video/VideoCapture.js").AnimationResult> {
        const before = this.getCameraState();
        const handle = this.#beginTour(flown.name, flown.states.length);
        handle.onEnd = (reason) => {
            // A cancel that ends the tour (cancelCameraAnimation) is announced as any other.
            if (reason !== "finished" && capture.fail(reason) && reason === "canceled") {
                this.eventManager.emit("animation-canceled", {});
            }
        };
        const timed = options.duration !== undefined;
        const easing = options.easing ?? flown.easing ?? "easeInOut";
        let tourFinished = false;
        let flight: Promise<void> | undefined;
        let stopClock = (): void => undefined;

        // The first frames show stop 0 when it is reached with no flight (a pause shows the camera as it is).
        const first = flown.states[0];
        if (first !== null && flown.plan.stops[0]?.duration === 0) {
            await this.#applyTourCamera(first, 0);
        }

        try {
            return await capture.captureRealtime(this.canvas, options, timed ? onProgress : undefined, {
                lengthMs: flown.plan.totalMs,
                onStart: () => {
                    if (!timed) {
                        stopClock = this.#tourClock(flown.plan.totalMs, onProgress);
                    }
                    flight = this.#flyTour(handle, flown, easing, options.motion === "authored").then(() => {
                        if (handle.ended) {
                            return;
                        }
                        tourFinished = true;
                        // The whole tour is recorded: a press or camera move in a longer
                        // duration's trailing hold ends the hold, never the recording.
                        handle.onEnd = undefined;
                        if (!timed) {
                            stopClock();
                            onProgress(100);
                            capture.stop();
                        }
                    });
                },
            });
        } finally {
            stopClock();
            handle.onEnd = undefined;
            // The camera goes back, unless the reader, another camera move or a mode switch took it,
            // or the graph is gone.
            const { reason } = handle;
            if (
                reason !== "interrupted" &&
                reason !== "replaced" &&
                reason !== "mode-changed" &&
                !this.#teardown.signal.aborted
            ) {
                await this.#applyTourCamera(before, 0);
                // Placing the camera marks it placed and stops the element's framing: a tour that
                // has already ended (cancelCameraAnimation) put those back before, so again now.
                if (handle.ended) {
                    handle.restore();
                }
            }
            // A recording that ended before its tour (a shorter duration, a failure) cancels it.
            this.#finishTour(handle, tourFinished ? "finished" : "canceled");
            await flight;
        }
    }

    /**
     * Report a recorded tour's progress from the frames drawn, the clock its holds count in: up to
     * 99 while it plays, so 100 comes only when the tour has finished.
     * @param totalMs - The tour's planned length.
     * @param onProgress - Reports progress.
     * @returns Stops reporting.
     */
    #tourClock(totalMs: number, onProgress: (progress: number) => void): () => void {
        let elapsed = 0;
        let last = -1;
        const observer = this.scene.onAfterRenderObservable.add(() => {
            elapsed += this.engine.getDeltaTime();
            const progress = totalMs > 0 ? Math.min(99, Math.floor((elapsed / totalMs) * 100)) : 99;
            if (progress !== last) {
                last = progress;
                onProgress(progress);
            }
        });
        return () => {
            this.scene.onAfterRenderObservable.remove(observer);
        };
    }

    /**
     * Check and time a tour, moving nothing: each stop's flight, hold and start time, and why it
     * cannot be played now, if it cannot. `playTour` and a recording refuse with the same coded
     * problem the plan reports, so a caller that only plays needs no plan; an editor showing
     * lengths and broken stops plans on every `views-changed`.
     * @param tour - A saved tour's name (`session.tours`), a tour, or stops given inline.
     * @returns The plan: `totalMs`, `playable`, each stop's times and problem, and the tour's own
     *     problem.
     * @since 3.58.0
     */
    planTour(tour: TourInput): TourPlan {
        return planTourStops(tour, this.#tourContext()).plan;
    }

    /**
     * What the planner reads now: the view mode, the saved tours, and how a view name is judged.
     * @returns The context.
     */
    #tourContext(): TourPlanContext {
        return {
            mode: this.#immersiveProblem()?.mode ?? this.dimension(),
            tours: this.session.tours,
            judge: (name) => this.viewProblem(name),
        };
    }

    /**
     * A tour checked and resolved: the camera state each stop flies to, with its plan.
     * @param input - The tour.
     * @returns The tour's name, easing, plan and states.
     * @throws A `GraphtyError` with the first problem the plan reports.
     */
    #checkedTour(input: TourInput): FlownTour {
        const { tour, plan } = planTourStops(input, this.#tourContext());
        const problem = plan.problem ?? plan.stops.find((stop) => stop.problem !== null)?.problem ?? null;
        if (tour === null || problem !== null) {
            throw tourRefusal(problem ?? { code: "E_BAD_COMMAND", params: { reason: "no-stops" } });
        }

        const states = tour.stops.map((stop) => {
            if (isTourPause(stop)) {
                return null;
            }
            const target = stopTarget(stop);
            return orbitAnglesToPosition(typeof target === "string" ? this.resolveCameraPreset(target) : target);
        });
        const views = tour.stops.map((stop) => {
            const target = isTourPause(stop) ? undefined : stopTarget(stop);
            return typeof target === "string" ? target : undefined;
        });
        return { name: tour.name, easing: tour.easing, plan, states, views };
    }

    /**
     * Make a new tour the one playing, ending any tour playing now as replaced. While it plays,
     * auto-rotate and the glide to the selection wait, and a press on the canvas ends it.
     * @param name - The saved tour's name, or null for one given inline.
     * @param stops - How many stops it has.
     * @returns The tour's handle.
     */
    #beginTour(name: string | null, stops: number): TourHandle {
        this.#endTour("replaced");
        this.operationQueue.cancelByCategory("camera-update");
        const onPress = (): void => {
            this.#finishTour(tour, "interrupted");
        };
        const restorePlacement = this.saveCameraPlacement();
        const restoreFraming = this.updateManager.saveFraming();
        const tour: TourHandle = {
            name,
            stops,
            stop: 0,
            played: false,
            ended: false,
            reason: undefined,
            wake: undefined,
            onEnd: undefined,
            restore: () => {
                restoreFraming();
                restorePlacement();
            },
            release: () => {
                this.canvas.removeEventListener("pointerdown", onPress);
                this.updateManager.cameraHeld = false;
            },
        };
        this.canvas.addEventListener("pointerdown", onPress);
        this.updateManager.cameraHeld = true;
        this.#tour = tour;
        return tour;
    }

    /**
     * End a tour, once: let go of the camera, put the framing back unless the reader's own move
     * ended it, say why, and wake the flight or hold it waits on.
     * @param tour - The tour.
     * @param reason - Why it ended.
     */
    #finishTour(tour: TourHandle, reason: TourEndReason): void {
        if (tour.ended) {
            return;
        }

        tour.ended = true;
        tour.reason = reason;
        if (this.#tour === tour) {
            this.#tour = undefined;
        }

        tour.release();
        // A flight under way stops where it is.
        this.operationQueue.cancelByCategory("camera-update");
        // The reader's move stands as outside a tour: placed, and the element's framing stopped.
        if (reason !== "interrupted") {
            tour.restore();
        }

        this.eventManager.emit("tour-ended", { tour: tour.name, reason } satisfies Omit<TourEndedEvent, "type">);
        tour.onEnd?.(reason);
        tour.wake?.();
    }

    /**
     * End the tour playing now, if any.
     * @param reason - Why it ended.
     * @returns True when a tour was playing.
     */
    #endTour(reason: TourEndReason): boolean {
        const tour = this.#tour;
        if (tour === undefined) {
            return false;
        }

        this.#finishTour(tour, reason);
        return true;
    }

    /**
     * End a playing tour as replaced, for a capture about to move the camera: before the capture
     * reads the framing and placement it puts back, so it puts back the pre-tour ones.
     * @internal
     */
    replaceTour(): void {
        this.#endTour("replaced");
    }

    /**
     * Put the camera back at once after a capture, without ending a tour: not a camera API call.
     * @param state - Where the camera goes.
     * @returns Settles once the camera is placed.
     * @internal
     */
    applyCaptureCamera(state: import("./screenshot/types.js").CameraState): Promise<void> {
        return this.#applyTourCamera(state, 0);
    }

    /**
     * Place the camera for a tour: the flight time as given, never the view's own transition
     * time, and no camera API call, so the tour does not end itself.
     * @param state - Where the camera goes.
     * @param ms - The flight; 0 jumps.
     * @param easing - The flight's easing.
     * @returns Settles once the camera has arrived, or the flight was canceled.
     */
    #applyTourCamera(
        state: import("./screenshot/types.js").CameraState,
        ms: number,
        easing: EasingName = "easeInOut",
    ): Promise<void> {
        return this.#placeCamera(state, ms > 0 ? { animate: true, duration: ms, easing } : undefined, true);
    }

    /**
     * Fly a tour's stops in order, holding at each, until the last hold ends or the tour is ended.
     * The caller finishes a tour that was not ended.
     * Under reduced motion a flight is a cut at its start, held for the flight's time, so the tour
     * lasts its planned length either way.
     * @param tour - The tour's handle, from `#beginTour`.
     * @param flown - The resolved stops and their plan.
     * @param easing - The easing of each flight.
     * @param authored - Fly each flight as authored even under reduced motion (a recording's
     *     `motion: "authored"`).
     */
    async #flyTour(tour: TourHandle, flown: FlownTour, easing: EasingName, authored = false): Promise<void> {
        const progress = (stop: number, phase: TourProgressEvent["phase"]): void => {
            tour.stop = stop;
            const view = flown.views[stop];
            this.eventManager.emit("tour-progress", {
                tour: tour.name,
                stop,
                stops: tour.stops,
                ...(view === undefined ? {} : { view }),
                phase,
            } satisfies Omit<TourProgressEvent, "type">);
        };

        // From the stop it starts at: the first unless a reload plays it on (`resumeTour`).
        for (let index = tour.stop; index < flown.states.length; index++) {
            const state = flown.states[index];
            const { duration, hold } = flown.plan.stops[index];
            if (tour.ended) {
                return;
            }

            if (state === null) {
                // A pause waits where the camera is.
                progress(index, "pause");
                await this.holdTourStop(hold, tour);
                continue;
            }

            if (duration > 0) {
                progress(index, "flight");
                if (!authored && this.#motionReduced()) {
                    await this.#applyTourCamera(state, 0);
                    await this.holdTourStop(duration, tour);
                } else {
                    await this.#applyTourCamera(state, duration, easing);
                }
            } else {
                await this.#applyTourCamera(state, 0);
            }

            if (tour.ended) {
                return;
            }

            progress(index, "hold");
            await this.holdTourStop(hold, tour);
        }
    }

    /**
     * Wait while frames are drawn until their time adds up to the hold, or the tour is ended.
     * @param ms - The hold, in milliseconds.
     * @param tour - The tour's handle.
     * @returns Settles when the hold is over.
     */
    private holdTourStop(ms: number, tour: TourHandle): Promise<void> {
        if (ms <= 0 || tour.ended) {
            return Promise.resolve();
        }
        return new Promise((resolve) => {
            let held = 0;
            const done = (): void => {
                this.scene.onAfterRenderObservable.remove(observer);
                tour.wake = undefined;
                resolve();
            };
            const observer = this.scene.onAfterRenderObservable.add(() => {
                held += this.engine.getDeltaTime();
                if (held >= ms) {
                    done();
                }
            });
            tour.wake = done;
        });
    }

    /**
     * Play a camera tour: fly to each stop in turn and hold there, in 2D or in 3D. A tour is a
     * saved tour's name (`session.tours`), a tour, or stops given inline; a stop names a view (a
     * camera view or one saved in `session.views`), gives a camera state, gives a 3D
     * `position` and `target`, or is a pause (`{ pause }`, ms) that waits where the camera is.
     * Every stop is checked before the camera moves, as `planTour`
     * checks it. A stop's `duration` is the flight to it, taken as given; under reduced motion a
     * flight is a cut held for the flight's time. Auto-rotate and the glide to the selection wait
     * while it plays.
     *
     * It ends `"finished"` after the last hold, `"canceled"` on `signal` or
     * `cancelCameraAnimation()`, `"interrupted"` when the reader moves the camera or presses the
     * canvas, `"replaced"` when another tour, a recording, `setCameraState`, `applyCameraView`, the
     * `view.camera` op or a screenshot with a `camera` moves the camera, and `"mode-changed"`
     * when the drawing mode switches. `tour-progress` marks each stop and phase, `tour-ended`
     * says how it ended. The element's own framing comes back as it was before the tour, except
     * after `"interrupted"`, where the reader's move stands.
     * @param tour - A saved tour's name, a tour, or stops.
     * @param options - How to fly.
     * @param options.easing - The easing of each flight; wins over the tour's own. Default `"easeInOut"`.
     * @param options.restoreCamera - Put the camera back where it was when the tour finishes
     *     (only on `"finished"`). Default false.
     * @param options.signal - Ends the tour as `"canceled"` when it aborts.
     * @returns How the tour ended; it resolves however it ends.
     * @throws A `GraphtyError` with the problem `planTour` reports: `E_BAD_COMMAND`
     *     `{ missing, available }` for a tour name nothing is saved under, `{ reason: "no-stops" }`
     *     for no stops, `E_UNKNOWN_CAMERA` `{ name, available, stop }`, `E_UNSUPPORTED`
     *     `{ reason: "mode", ... }` or `{ reason: "xr", mode }`, or `E_OPTION_RANGE`
     *     `{ option, stop }`.
     * @example
     * ```typescript
     * await graph.session.tours.save([{ name: "intro", tour: { stops: [
     *     { view: "overview", hold: 2000 },
     *     { view: "cluster-a", duration: 1500, hold: 3000 },
     * ] } }]);
     * const { reason } = await graph.playTour("intro", { restoreCamera: true });
     * ```
     */
    async playTour(
        tour: TourInput,
        options?: { easing?: EasingName; restoreCamera?: boolean; signal?: AbortSignal },
    ): Promise<{ /** How the tour ended. */ reason: TourEndReason }> {
        return this.#playTour(tour, options, 0);
    }

    /**
     * Where the tour playing now is, for autosave's `keepCamera`: a saved tour's name and the stop
     * it is at; null when no tour plays, or it was given inline or is being recorded.
     * @returns The tour's name and stop, or null.
     * @internal
     */
    tourPlace(): { name: string; stop: number } | null {
        const tour = this.#tour;
        return tour?.played === true && tour.name !== null ? { name: tour.name, stop: tour.stop } : null;
    }

    /**
     * Play a saved tour on from one of its stops, for autosave's `keepCamera` after a reload.
     * @param name - The saved tour's name.
     * @param stop - The stop to play on from.
     * @returns How the tour ended.
     * @internal
     */
    async resumeTour(name: string, stop: number): Promise<{ reason: TourEndReason }> {
        return this.#playTour(name, undefined, stop);
    }

    async #playTour(
        tour: TourInput,
        options: { easing?: EasingName; restoreCamera?: boolean; signal?: AbortSignal } | undefined,
        from: number,
    ): Promise<{ reason: TourEndReason }> {
        const flown = this.#checkedTour(tour);
        const { signal } = options ?? {};
        if (signal?.aborted === true) {
            return { reason: "canceled" };
        }

        const before = options?.restoreCamera === true ? this.getCameraState() : undefined;
        const handle = this.#beginTour(flown.name, flown.states.length);
        handle.played = true;
        handle.stop = from;
        const onAbort = (): void => {
            this.#finishTour(handle, "canceled");
        };
        signal?.addEventListener("abort", onAbort, { once: true });
        const releaseFrames = animatesEveryFrame(this.scene);
        try {
            await this.#flyTour(handle, flown, options?.easing ?? flown.easing ?? "easeInOut");
        } finally {
            releaseFrames();
            signal?.removeEventListener("abort", onAbort);
        }

        if (!handle.ended) {
            // Put back before the tour is finished, which puts back the framing the camera had.
            if (before !== undefined) {
                await this.#applyTourCamera(before, 0);
            }
            this.#finishTour(handle, "finished");
        }
        return { reason: handle.reason ?? "finished" };
    }

    /**
     * Handle video download if requested
     * @param result - Animation result containing the video blob
     * @param options - Animation options including download settings
     */
    private handleVideoDownload(
        result: import("./video/VideoCapture.js").AnimationResult,
        options: import("./video/VideoCapture.js").AnimationOptions,
    ): void {
        const destination = options.destination ?? {
            // eslint-disable-next-line @typescript-eslint/no-deprecated -- the older spelling is still honored
            download: options.download,
            // eslint-disable-next-line @typescript-eslint/no-deprecated -- the older spelling is still honored
            filename: options.downloadFilename,
        };
        if (destination.download === true) {
            let filename = destination.filename ?? `animation-${Date.now()}.webm`;

            // Auto-fix extension based on actual format when using auto-detect
            if (!options.format || options.format === "auto") {
                const correctExtension = result.metadata.format;
                // Replace any existing video extension with the correct one
                filename = filename.replace(/\.(webm|mp4)$/i, `.${correctExtension}`);
                // If no extension exists, add the correct one
                if (!/\.(webm|mp4)$/i.exec(filename)) {
                    filename += `.${correctExtension}`;
                }
            }

            downloadBlob(result.blob, filename);
        }
    }

    /**
     * Cancel ongoing animation capture
     * @returns true if a capture was canceled, false if no capture was in progress
     * @example
     * ```typescript
     * // Start a capture
     * const capturePromise = graph.captureAnimation({
     *   duration: 10000,
     *   fps: 30,
     *   cameraMode: 'stationary'
     * });
     *
     * // Cancel it after 2 seconds
     * setTimeout(() => {
     *   const wasCanceled = graph.cancelAnimationCapture();
     *   console.log('Canceled:', wasCanceled);
     * }, 2000);
     *
     * // The promise will reject with E_CANCELED (an AnimationCanceledError)
     * try {
     *   await capturePromise;
     * } catch (error) {
     *   if (isGraphtyError(error) && error.code === 'E_CANCELED') {
     *     console.log('Capture was canceled');
     *   }
     * }
     * ```
     */
    cancelAnimationCapture(): boolean {
        if (!this.activeCapture) {
            return false;
        }

        const canceled = this.activeCapture.cancel();

        if (canceled) {
            this.eventManager.emit("animation-canceled", {});
        }

        return canceled;
    }

    /**
     * End an ongoing animation capture now and keep what was recorded: the `captureAnimation`
     * promise resolves with the video so far (and downloads it when it was asked to), where
     * `cancelAnimationCapture` throws it away. A camera tour being recorded stops where it is.
     * @returns true if a capture was stopped, false if no capture was in progress
     * @example
     * ```typescript
     * // Record until the reader stops it: a long duration as the limit, then stop.
     * const recording = graph.captureAnimation({ duration: 300_000, cameraMode: "stationary" });
     * stopButton.onclick = () => graph.stopAnimationCapture();
     * const { blob, metadata } = await recording; // metadata.duration is how long it ran
     * ```
     */
    stopAnimationCapture(): boolean {
        return this.activeCapture?.stop() ?? false;
    }

    /**
     * Stop the camera's animated moves: the one under way stops where the camera is now, and
     * moves still waiting their turn are dropped, and a tour playing (`playTour`) ends. Every caller
     * awaiting one of them resolves; a canceled move is not an error.
     * @returns True if a camera move or tour was canceled, false if none was under way or waiting
     * @example
     * ```typescript
     * const moving = graph.applyCameraView("top", { animate: true, duration: 2000 });
     * graph.cancelCameraAnimation();
     * await moving; // resolves, with the camera wherever it had got to
     * ```
     */
    cancelCameraAnimation(): boolean {
        const moves = this.operationQueue.cancelByCategory("camera-update");
        return this.#endTour("canceled") || moves > 0;
    }

    /**
     * Check if an animation capture is currently in progress
     * @returns True if currently capturing an animation
     */
    isAnimationCapturing(): boolean {
        return this.activeCapture?.isCapturing() ?? false;
    }

    /**
     * Estimate performance and potential issues for animation capture: the frames it expects,
     * whether frames are likely to drop, and the file's approximate size. Absent `width` and
     * `height` are the canvas's pixel size, as a recording takes them; an absent `duration` is the
     * tour's planned length (`planTour(tour).totalMs`).
     * @param options - The recording's length or tour, frame rate, size and bitrate.
     * @returns Promise resolving to CaptureEstimate
     * @example
     * ```typescript
     * const estimate = await graph.estimateAnimationCapture({ tour: "intro", fps: 60 });
     *
     * if (estimate.likelyToDropFrames) {
     *   console.warn(`May drop frames. Recommended: ${estimate.recommendedFps}fps`);
     * }
     * ```
     */
    async estimateAnimationCapture(
        options: Pick<
            import("./video/VideoCapture.js").AnimationOptions,
            "duration" | "fps" | "width" | "height" | "videoBitrate" | "tour"
        >,
    ): Promise<import("./video/estimation.js").CaptureEstimate> {
        const { estimateAnimationCapture, outputSize } = await import("./video/estimation.js");
        const { tour } = options;
        const duration = options.duration ?? (tour === undefined || isNameList(tour) ? 0 : this.planTour(tour).totalMs);
        return estimateAnimationCapture({
            ...outputSize(this.canvas, options),
            duration,
            fps: options.fps,
            videoBitrate: options.videoBitrate,
        });
    }

    /**
     * Get the current camera state
     * @returns Camera state including position, target, and rotation
     */
    getCameraState(): import("./screenshot/types.js").CameraState {
        const camera = this.scene.activeCamera;
        if (!camera) {
            return {};
        }

        const state: import("./screenshot/types.js").CameraState = {};

        // Get the active camera controller (OrbitCameraController or TwoDCameraController)
        const controller = this.camera.getActiveController();

        if (controller instanceof OrbitCameraController) {
            // OrbitCameraController - get world position and pivot position
            const orbitController = controller;

            // Get camera's world position
            // Compute world matrix first
            orbitController.pivot.computeWorldMatrix(true);
            orbitController.camera.computeWorldMatrix();

            // Extract world position from world matrix
            const worldMatrix = camera.getWorldMatrix();
            const worldPosition = Vector3.TransformCoordinates(Vector3.Zero(), worldMatrix);
            state.position = {
                x: worldPosition.x,
                y: worldPosition.y,
                z: worldPosition.z,
            };

            // Pivot position is the "target" (what camera looks at)
            state.target = {
                x: orbitController.pivot.position.x,
                y: orbitController.pivot.position.y,
                z: orbitController.pivot.position.z,
            };

            // Store pivot rotation and distance for restoration
            // PivotController uses rotationQuaternion, so convert to Euler for storage
            if (orbitController.pivot.rotationQuaternion) {
                const euler = orbitController.pivot.rotationQuaternion.toEulerAngles();
                state.pivotRotation = {
                    x: euler.x,
                    y: euler.y,
                    z: euler.z,
                };
            } else {
                state.pivotRotation = {
                    x: orbitController.pivot.rotation.x,
                    y: orbitController.pivot.rotation.y,
                    z: orbitController.pivot.rotation.z,
                };
            }

            state.cameraDistance = orbitController.cameraDistance;
            state.fov = orbitController.camera.fov;
            state.mode = "3d";
        } else if (controller instanceof TwoDCameraController) {
            // TwoDCameraController - get zoom and pan
            const twoDController = controller;

            // Calculate current zoom from ortho bounds
            const currentSize = (twoDController.camera.orthoRight ?? 1) - (twoDController.camera.orthoLeft ?? -1);
            const halfSize = currentSize / 2;
            state.zoom = FLAT_HALF_WIDTH_AT_ZOOM_ONE / halfSize;

            // Get pan from camera position
            state.pan = {
                x: twoDController.camera.position.x,
                y: twoDController.camera.position.y,
            };
            state.rotation = controller.rotation;
            state.mode = "2d";
        } else if ("position" in camera) {
            // Fallback for other camera types
            state.position = {
                x: camera.position.x,
                y: camera.position.y,
                z: camera.position.z,
            };

            // Check if camera has a target (ArcRotateCamera)
            if ("target" in camera && camera.target instanceof Vector3) {
                state.target = {
                    x: camera.target.x,
                    y: camera.target.y,
                    z: camera.target.z,
                };
            }
        }

        return state;
    }

    /**
     * Put the camera in a state, or at a named view.
     *
     * The state must fit the drawing mode: one with a `mode` applies only in that mode, and one
     * without applies in each mode it holds a member of (2D reads `zoom`, `pan` and `rotation`; 3D
     * reads `position`, `target`, `alpha`, `beta`, `radius`, `pivotRotation`, `cameraDistance` and
     * `fov`). `{}` fits both and changes nothing. A named view resolves first and is judged as the
     * state it resolves to.
     *
     * A 2D `zoom` never depends on the data: the same zoom draws the same half-width however the
     * graph grows. The camera stays where it is placed until the next node add, load or layout
     * change, which the element frames again on its own while auto-framing is on (see
     * {@link setAutoFrame}); a caller that drives the camera while the data grows turns it off.
     * @param state - Camera state or preset name to apply
     * @param options - Optional animation configuration
     * @returns Settles once the camera has arrived.
     * @throws A `GraphtyError` with `E_UNSUPPORTED` `{ reason: "mode", name?, modes, mode }` for a
     *     state that does not fit the drawing mode, or `{ reason: "xr", mode }` while immersive.
     */
    async setCameraState(
        state: import("./screenshot/types.js").CameraState | { preset: string },
        options?: import("./screenshot/types.js").CameraAnimationOptions,
    ): Promise<void> {
        const immersive = this.#immersiveProblem();
        if (immersive !== null) {
            throw cameraRefusal(immersive);
        }

        const name = "preset" in state ? state.preset : undefined;
        const resolved = "preset" in state ? this.resolveCameraPreset(state.preset) : state;
        const problem = stateProblem(resolved, this.dimension(), name === undefined ? {} : { name });
        if (problem !== null) {
            throw cameraRefusal(problem);
        }

        // An outside move of the camera replaces a tour playing.
        this.#endTour("replaced");
        return this.#placeCamera(resolved, options);
    }

    /**
     * Why no camera can be placed now: the element is drawing into a headset or a phone's AR view.
     * @returns The refusal's params, or null when the camera can be placed.
     */
    #immersiveProblem(): { reason: "xr"; mode: "ar" | "vr" } | null {
        const mode = this.getViewMode();
        return mode === "ar" || mode === "vr" ? { reason: "xr", mode } : null;
    }

    /**
     * Place the camera with no check of the drawing mode: for states the element built for the
     * mode it is in (a reset, a zoom step, a pan, a tour stop already judged).
     * @param state - The camera state.
     * @param options - Optional animation configuration.
     * @param ownTime - Take the move's duration as given, not the view's own transition time
     *     (a tour's flight).
     */
    async #placeCamera(
        state: import("./screenshot/types.js").CameraState,
        options?: import("./screenshot/types.js").CameraAnimationOptions,
        ownTime = false,
    ): Promise<void> {
        const camera = this.scene.activeCamera;
        if (!camera) {
            return;
        }

        const resolvedState = orbitAnglesToPosition(state);

        // An explicit placement of where the camera stands or how far it is answers any framing
        // the element still owes on its own initiative (a data load, a new layout, the first
        // settlement). Left outstanding, that request is honored on a later frame -- once a style
        // pass finishes, or once a slow machine renders one -- and moves the camera off the state
        // just placed. A later load or layout asks again. A placement that only turns the camera
        // answers nothing a framing sets, so the framing still lands (issue #3153): a turn right
        // after a switch to 3D otherwise kept the compact starting layout's framing.
        if (placesFraming(resolvedState)) {
            this.updateManager.disableZoomToFit();
            this.#cameraPlaced = true;
            // The framing the first settlement asked for is withdrawn, so it will not land: a
            // reset returns to where the camera stands when it is first asked for.
            this.#initialCameraStateOwed = false;
        }

        // The view's own transition time, when set, wins over the move's.
        const moveMs = this.#cameraMoveMs();
        if (options !== undefined && moveMs !== undefined && !ownTime) {
            options = { ...options, duration: moveMs };
        }

        // For immediate (non-animated) updates, skipQueue or a transition of no time, apply directly
        if (!options || !options.animate || options.skipQueue || options.duration === 0) {
            // A placement made now is where the camera stays: an animation still running toward an
            // earlier request would otherwise go on moving it and end at that request's target.
            this.operationQueue.cancelByCategory("camera-update");
            this.applyCameraStateImmediate(resolvedState);
            // Emit event
            this.eventManager.emit("camera-state-changed", { state: resolvedState });

            return;
        }

        // Queue animated camera transitions through operation queue
        await this.operationQueue.queueOperationAsync(
            "camera-update",
            async (context) => {
                if (context.signal.aborted) {
                    throw new Error("Operation canceled");
                }

                // Animated transitions
                const controller = this.camera.getActiveController();

                try {
                    if (controller instanceof OrbitCameraController) {
                        await this.animateOrbitCamera(resolvedState, options, context.signal);
                    } else if (controller instanceof TwoDCameraController) {
                        await this.animate2DCamera(resolvedState, options, context.signal);
                    } else {
                        // Unknown controller, apply immediately
                        this.applyCameraStateImmediate(resolvedState);
                        this.eventManager.emit("camera-state-changed", { state: resolvedState });
                    }
                } catch (error) {
                    // Check if error is due to cancellation
                    if (error instanceof Error && error.message === "Operation canceled") {
                        throw error; // Re-throw cancellation
                    }

                    graphLogger.error("Camera animation failed", asError(error));
                    // Fallback to immediate
                    this.applyCameraStateImmediate(resolvedState);
                    this.eventManager.emit("camera-state-changed", { state: resolvedState });
                }
            },
            {
                description:
                    options.description ?? `Animating camera to ${resolvedState.position ? "position" : "state"}`,
            },
        );
    }

    /**
     * Apply camera state immediately without animation
     * @param state - Camera state to apply
     */
    private applyCameraStateImmediate(state: import("./screenshot/types.js").CameraState): void {
        const camera = this.scene.activeCamera;
        if (!camera) {
            return;
        }

        // Nothing a pass tracks moves with the camera, so the last frame would still count as final.
        this.updateManager.viewMoved();

        // Get the active camera controller
        const controller = this.camera.getActiveController();

        this.#applyingCameraState = true;
        try {
            if (controller instanceof OrbitCameraController) {
                this.applyOrbitCameraState(controller, state);
            } else if (controller instanceof TwoDCameraController) {
                this.applyTwoDCameraState(controller, state);
            } else {
                this.applyFallbackCameraState(camera, state);
            }
        } finally {
            this.#applyingCameraState = false;
        }
    }

    /**
     * Apply a camera state to an orbit controller through its pivot: target, rotation, distance.
     * @param orbitController - The active orbit camera controller
     * @param state - Camera state to apply
     */
    private applyOrbitCameraState(
        orbitController: OrbitCameraController,
        state: import("./screenshot/types.js").CameraState,
    ): void {
        // Set pivot position (target)
        if (state.target) {
            orbitController.pivot.position.set(state.target.x, state.target.y, state.target.z);
        }

        // The pivot is always turned through its quaternion: Babylon's Euler `rotation` is zeroed
        // whenever `rotationQuaternion` is set, so it never says where the camera points.
        const orientation = orientationOf(state);
        if (orientation) {
            orbitController.pivot.rotationQuaternion = orientation;
        }

        // Set camera distance if provided, floored the way every orbit distance is
        if (state.cameraDistance !== undefined) {
            orbitController.cameraDistance = orbitController.clampDistance(state.cameraDistance);
        } else if (state.position && state.target) {
            // Calculate distance from position to target
            const dx = state.position.x - state.target.x;
            const dy = state.position.y - state.target.y;
            const dz = state.position.z - state.target.z;
            orbitController.cameraDistance = orbitController.clampDistance(Math.hypot(dx, dy, dz));
        }

        if (state.fov !== undefined) {
            orbitController.camera.fov = state.fov;
        }

        // Update the pivot's world matrix and camera position
        orbitController.pivot.computeWorldMatrix(true);
        orbitController.updateCameraPosition();
    }

    /**
     * Apply a camera state to a 2D controller: zoom, then rotation and pan.
     * @param controller - The active 2D camera controller
     * @param state - Camera state to apply
     */
    private applyTwoDCameraState(
        controller: TwoDCameraController,
        state: import("./screenshot/types.js").CameraState,
    ): void {
        // Set zoom (ortho bounds), then any edge the state names over it
        if (state.zoom !== undefined) {
            controller.updateOrtho(FLAT_HALF_WIDTH_AT_ZOOM_ONE / state.zoom);
        }

        for (const edge of ORTHO_EDGES) {
            const value = state[edge];
            if (value !== undefined) {
                controller.camera[edge] = value;
            }
        }

        if (state.rotation !== undefined) {
            controller.rotation = state.rotation;
        }

        // Set pan (camera position): the view's center, in world units however the view is turned
        if (state.pan) {
            controller.panTo(state.pan.x, state.pan.y);
        }
    }

    /**
     * Apply a camera state to a camera no known controller drives: position and target.
     * @param camera - The scene's active camera
     * @param state - Camera state to apply
     */
    private applyFallbackCameraState(camera: Camera, state: import("./screenshot/types.js").CameraState): void {
        // Fallback for other camera types
        if (state.position && "position" in camera) {
            camera.position.set(state.position.x, state.position.y, state.position.z);
        }

        if (state.fov !== undefined) {
            camera.fov = state.fov;
        }

        const targeted = camera as Camera & { setTarget?: (target: Vector3) => void };
        if (state.target && typeof targeted.setTarget === "function") {
            targeted.setTarget(new Vector3(state.target.x, state.target.y, state.target.z));
        }
    }

    /**
     * Apply easing function to animation
     * @param animation - Babylon.js animation to apply easing to
     * @param easing - Easing function name (linear, easeIn, easeOut, easeInOut)
     */
    private applyEasing(animation: Animation, easing?: string): void {
        if (!easing || easing === "linear") {
            return; // No easing
        }

        let easingFunction: CubicEase;

        switch (easing) {
            case "easeInOut":
                easingFunction = new CubicEase();
                easingFunction.setEasingMode(EasingFunction.EASINGMODE_EASEINOUT);
                break;
            case "easeIn":
                easingFunction = new CubicEase();
                easingFunction.setEasingMode(EasingFunction.EASINGMODE_EASEIN);
                break;
            case "easeOut":
                easingFunction = new CubicEase();
                easingFunction.setEasingMode(EasingFunction.EASINGMODE_EASEOUT);
                break;
            default:
                return; // Unknown easing, use linear
        }

        animation.setEasingFunction(easingFunction);
    }

    /**
     * Animate camera distance using dummy object pattern
     * Required because cameraDistance is not a scene node property
     * @param orbitController - Orbit camera controller instance
     * @param orbitController.cameraDistance - Current camera distance from pivot
     * @param orbitController.clampDistance - The controller's distance rule (the zoom floor)
     * @param orbitController.updateCameraPosition - Function to update camera position
     * @param requestedDistance - Camera distance to animate to, before the zoom floor applies
     * @param frameCount - Number of frames for the animation
     * @param fps - Frames per second for the animation
     * @param easing - Optional easing function name
     * @param signal - Cancels the animation: the distance stays where it is and is never written again
     */
    private async animateCameraDistance(
        orbitController: {
            cameraDistance: number;
            clampDistance: (distance: number) => number;
            updateCameraPosition: () => void;
        },
        requestedDistance: number,
        frameCount: number,
        fps: number,
        easing?: string,
        signal?: AbortSignal,
    ): Promise<void> {
        // The same floor the immediate path applies, so an animation never ends below it.
        const targetDistance = orbitController.clampDistance(requestedDistance);

        // Create dummy object to animate
        const dummy = { value: orbitController.cameraDistance };

        const distAnim = new Animation(
            "camera_distance",
            "value",
            fps,
            Animation.ANIMATIONTYPE_FLOAT,
            Animation.ANIMATIONLOOPMODE_CONSTANT,
        );

        distAnim.setKeys([
            { frame: 0, value: orbitController.cameraDistance },
            { frame: frameCount, value: targetDistance },
        ]);

        this.applyEasing(distAnim, easing);

        return new Promise((resolve) => {
            // Moves the camera, so first of the frame's observers: the passes run before the frame
            // (the group outlines, the label declutter) read the camera, which must already stand
            // where this frame draws it from (issue #5562).
            const observer = this.scene.onBeforeRenderObservable.add(
                () => {
                    orbitController.cameraDistance = dummy.value;
                    orbitController.updateCameraPosition();
                },
                undefined,
                true,
            );

            // Animate the dummy object
            const animatable = this.scene.beginDirectAnimation(dummy, [distAnim], 0, frameCount, false, 1, () => {
                // Cleanup observer
                this.scene.onBeforeRenderObservable.remove(observer);

                // Canceled: stopping raises this callback too, and the final value is not ours to write.
                if (signal?.aborted === true) {
                    resolve();
                    return;
                }

                // Ensure final value
                orbitController.cameraDistance = targetDistance;
                orbitController.updateCameraPosition();

                resolve();
            });

            // Without this a canceled animation kept writing the distance every frame and, at the
            // end of its own duration, snapped the camera to ITS target over the one that replaced it.
            signal?.addEventListener(
                "abort",
                () => {
                    this.scene.onBeforeRenderObservable.remove(observer);
                    animatable.stop();
                    resolve();
                },
                { once: true },
            );
        });
    }

    /**
     * Fly the orbit camera to a state: the pivot's position, its orientation and the camera
     * distance move together on the scene's animation clock and end on the state exactly.
     * The orientation turns from where the pivot really points, as a quaternion along the shortest
     * arc: a flight that read the Euler `rotation` started from the front view whenever the camera
     * had been placed by a cut, since a quaternion write zeroes the Euler angles.
     * @param targetState - Target camera state to animate to
     * @param options - Animation configuration options
     * @param signal - Optional abort signal to cancel animation
     */
    private async animateOrbitCamera(
        targetState: import("./screenshot/types.js").CameraState,
        options: import("./screenshot/types.js").CameraAnimationOptions,
        signal?: AbortSignal,
    ): Promise<void> {
        const controller = this.camera.getActiveController();

        if (!(controller instanceof OrbitCameraController)) {
            // Fallback to immediate if controller doesn't match
            this.applyCameraStateImmediate(targetState);
            return;
        }

        const orbitController = controller;
        const { pivot } = orbitController;

        // The field of view is not animated: it is set at the start, so the move glides in the new lens.
        if (targetState.fov !== undefined) {
            orbitController.camera.fov = targetState.fov;
        }

        const fps = 60;
        const duration = options.duration ?? 1000;
        const frameCount = Math.round((duration * fps) / 1000);
        const motions: Promise<void>[] = [];

        // Pivot position (target)
        if (targetState.target) {
            const posAnim = new Animation(
                "pivot_position",
                "position",
                fps,
                Animation.ANIMATIONTYPE_VECTOR3,
                Animation.ANIMATIONLOOPMODE_CONSTANT,
            );
            posAnim.setKeys([
                { frame: 0, value: pivot.position.clone() },
                {
                    frame: frameCount,
                    value: new Vector3(targetState.target.x, targetState.target.y, targetState.target.z),
                },
            ]);
            this.applyEasing(posAnim, options.easing);
            motions.push(this.#playDirect(pivot, posAnim, frameCount, signal));
        }

        // Pivot orientation (view direction), slerped from the real current orientation
        const endOrientation = orientationOf(targetState);
        if (endOrientation) {
            const start = pivot.rotationQuaternion ?? Quaternion.FromEulerVector(pivot.rotation);
            const turn = { value: 0 };
            const turnAnim = new Animation(
                "pivot_turn",
                "value",
                fps,
                Animation.ANIMATIONTYPE_FLOAT,
                Animation.ANIMATIONLOOPMODE_CONSTANT,
            );
            turnAnim.setKeys([
                { frame: 0, value: 0 },
                { frame: frameCount, value: 1 },
            ]);
            this.applyEasing(turnAnim, options.easing);
            // First of the frame's observers, like the distance's: the passes before the frame read
            // the camera where this frame draws it from (issue #5562).
            const observer = this.scene.onBeforeRenderObservable.add(
                () => {
                    pivot.rotationQuaternion = Quaternion.Slerp(start, endOrientation, turn.value);
                    orbitController.updateCameraPosition();
                },
                undefined,
                true,
            );
            motions.push(
                this.#playDirect(turn, turnAnim, frameCount, signal).finally(() => {
                    this.scene.onBeforeRenderObservable.remove(observer);
                }),
            );
        }

        // Camera distance
        const requestedDistance =
            targetState.cameraDistance ??
            (targetState.position && targetState.target
                ? Math.hypot(
                      targetState.position.x - targetState.target.x,
                      targetState.position.y - targetState.target.y,
                      targetState.position.z - targetState.target.z,
                  )
                : undefined);
        if (requestedDistance !== undefined) {
            motions.push(
                this.animateCameraDistance(orbitController, requestedDistance, frameCount, fps, options.easing, signal),
            );
        }

        if (motions.length === 0) {
            return;
        }

        await Promise.all(motions);

        // A canceled flight's target is not the camera's now.
        if (signal?.aborted === true) {
            return;
        }

        // End on the state exactly, once all three motions are over.
        if (targetState.target) {
            pivot.position.set(targetState.target.x, targetState.target.y, targetState.target.z);
        }

        if (endOrientation) {
            pivot.rotationQuaternion = endOrientation;
        }

        pivot.computeWorldMatrix(true);
        orbitController.updateCameraPosition();

        this.eventManager.emit("camera-state-changed", {
            state: targetState,
        });
    }

    /**
     * Play one animation on a target until it ends or `signal` aborts it.
     * @param target - What the animation writes to.
     * @param animation - The animation.
     * @param frameCount - Its last frame.
     * @param signal - Stops it where it stands.
     * @returns Settles when it has ended or been stopped.
     */
    #playDirect(target: object, animation: Animation, frameCount: number, signal?: AbortSignal): Promise<void> {
        return new Promise((resolve) => {
            if (signal?.aborted === true) {
                resolve();
                return;
            }

            const animatable = this.scene.beginDirectAnimation(target, [animation], 0, frameCount, false, 1, () => {
                resolve();
            });
            signal?.addEventListener(
                "abort",
                () => {
                    animatable.stop();
                    resolve();
                },
                { once: true },
            );
        });
    }

    /**
     * Animate 2D camera (zoom and pan)
     * @param targetState - Target camera state to animate to
     * @param options - Animation configuration options
     * @param signal - Optional abort signal to cancel animation
     */
    private async animate2DCamera(
        targetState: import("./screenshot/types.js").CameraState,
        options: import("./screenshot/types.js").CameraAnimationOptions,
        signal?: AbortSignal,
    ): Promise<void> {
        const controller = this.camera.getActiveController();

        if (!(controller instanceof TwoDCameraController)) {
            this.applyCameraStateImmediate(targetState);
            return;
        }

        const twoDController = controller;

        const fps = 60;
        const duration = options.duration ?? 1000;
        const frameCount = Math.round((duration * fps) / 1000);

        // Create dummy object to animate camera properties
        const dummy = {
            posX: twoDController.camera.position.x,
            posY: twoDController.camera.position.y,
            orthoLeft: twoDController.camera.orthoLeft ?? -1,
            orthoRight: twoDController.camera.orthoRight ?? 1,
            orthoTop: twoDController.camera.orthoTop ?? 1,
            orthoBottom: twoDController.camera.orthoBottom ?? -1,
            rotation: twoDController.rotation,
        };

        const animations: Animation[] = [];

        // The turn glides on the same eased clock as the pan and zoom, the short way round.
        if (targetState.rotation !== undefined) {
            const delta = Math.atan2(
                Math.sin(targetState.rotation - dummy.rotation),
                Math.cos(targetState.rotation - dummy.rotation),
            );
            if (Math.abs(delta) > 1e-9) {
                const rotationAnim = new Animation(
                    "camera_rotation",
                    "rotation",
                    fps,
                    Animation.ANIMATIONTYPE_FLOAT,
                    Animation.ANIMATIONLOOPMODE_CONSTANT,
                );
                rotationAnim.setKeys([
                    { frame: 0, value: dummy.rotation },
                    { frame: frameCount, value: dummy.rotation + delta },
                ]);
                this.applyEasing(rotationAnim, options.easing);
                animations.push(rotationAnim);
            }
        }

        // Animate the frustum: the zoom's symmetric frame, with any edge the state names over it
        const edges = { ...dummy };
        if (targetState.zoom !== undefined) {
            // Zoom is absolute: 1.0 = FLAT_HALF_WIDTH_AT_ZOOM_ONE units either side, 2.0 = half that
            const targetSize = FLAT_HALF_WIDTH_AT_ZOOM_ONE / targetState.zoom;
            // Keep the current proportions
            const aspect = (dummy.orthoTop - dummy.orthoBottom) / (dummy.orthoRight - dummy.orthoLeft);
            edges.orthoLeft = -targetSize;
            edges.orthoRight = targetSize;
            edges.orthoTop = targetSize * aspect;
            edges.orthoBottom = -targetSize * aspect;
        }

        for (const edge of ORTHO_EDGES) {
            edges[edge] = targetState[edge] ?? edges[edge];
        }

        const framed = targetState.zoom !== undefined || ORTHO_EDGES.some((edge) => targetState[edge] !== undefined);
        if (framed) {
            for (const edge of ORTHO_EDGES) {
                const edgeAnim = new Animation(
                    `ortho_${edge}`,
                    edge,
                    fps,
                    Animation.ANIMATIONTYPE_FLOAT,
                    Animation.ANIMATIONLOOPMODE_CONSTANT,
                );
                edgeAnim.setKeys([
                    { frame: 0, value: dummy[edge] },
                    { frame: frameCount, value: edges[edge] },
                ]);
                this.applyEasing(edgeAnim, options.easing);
                animations.push(edgeAnim);
            }
        }

        // Animate pan (camera position)
        if (targetState.pan?.x !== undefined) {
            const panXAnim = new Animation(
                "camera_pan_x",
                "posX",
                fps,
                Animation.ANIMATIONTYPE_FLOAT,
                Animation.ANIMATIONLOOPMODE_CONSTANT,
            );

            panXAnim.setKeys([
                { frame: 0, value: twoDController.camera.position.x },
                { frame: frameCount, value: targetState.pan.x },
            ]);

            this.applyEasing(panXAnim, options.easing);
            animations.push(panXAnim);
        }

        if (targetState.pan?.y !== undefined) {
            const panYAnim = new Animation(
                "camera_pan_y",
                "posY",
                fps,
                Animation.ANIMATIONTYPE_FLOAT,
                Animation.ANIMATIONLOOPMODE_CONSTANT,
            );

            panYAnim.setKeys([
                { frame: 0, value: twoDController.camera.position.y },
                { frame: frameCount, value: targetState.pan.y },
            ]);

            this.applyEasing(panYAnim, options.easing);
            animations.push(panYAnim);
        }

        if (animations.length === 0) {
            return;
        }

        await new Promise<void>((resolve) => {
            let settled = false;
            let observer: ReturnType<typeof this.scene.onBeforeRenderObservable.add> | null = null;

            const safeSettle = (): void => {
                if (!settled) {
                    settled = true;
                    // Cleanup observer
                    if (observer) {
                        this.scene.onBeforeRenderObservable.remove(observer);
                    }

                    resolve();
                }
            };

            // Moves the camera, so first of the frame's observers: the passes run before the frame
            // (the group outlines, the label declutter) read the camera, which must already stand
            // where this frame draws it from (issue #5562).
            observer = this.scene.onBeforeRenderObservable.add(
                () => {
                    twoDController.camera.position.x = dummy.posX;
                    twoDController.camera.position.y = dummy.posY;
                    twoDController.camera.orthoLeft = dummy.orthoLeft;
                    twoDController.camera.orthoRight = dummy.orthoRight;
                    twoDController.camera.orthoTop = dummy.orthoTop;
                    twoDController.camera.orthoBottom = dummy.orthoBottom;
                    twoDController.rotation = dummy.rotation;
                },
                undefined,
                true,
            );

            // Animate dummy object
            const animatable = this.scene.beginDirectAnimation(dummy, animations, 0, frameCount, false, 1, () => {
                // Apply final values exactly from dummy (already calculated during animation)
                if (targetState.pan) {
                    twoDController.camera.position.x = dummy.posX;
                    twoDController.camera.position.y = dummy.posY;
                }

                if (framed) {
                    twoDController.camera.orthoLeft = dummy.orthoLeft;
                    twoDController.camera.orthoRight = dummy.orthoRight;
                    twoDController.camera.orthoTop = dummy.orthoTop;
                    twoDController.camera.orthoBottom = dummy.orthoBottom;
                }

                if (targetState.rotation !== undefined) {
                    twoDController.rotation = targetState.rotation;
                }

                this.eventManager.emit("camera-state-changed", {
                    state: targetState,
                });

                safeSettle();
            });

            // Handle cancellation via AbortSignal - just resolve (don't reject)
            // to avoid unhandled promise rejections during cleanup
            if (signal) {
                signal.addEventListener(
                    "abort",
                    () => {
                        // Stop the animation
                        animatable.stop();
                        // Resolve instead of reject to prevent unhandled rejection during cleanup
                        // The operation queue will handle the abort signal separately
                        safeSettle();
                    },
                    { once: true },
                );
            }
        });
    }

    /**
     * Phase 4 Convenience Methods
     */

    /**
     * Set camera position (3D)
     * @param position - Camera position coordinates
     * @param position.x - X coordinate
     * @param position.y - Y coordinate
     * @param position.z - Z coordinate
     * @param options - Optional animation configuration
     * @returns Promise that resolves when camera position is set
     */
    async setCameraPosition(
        position: { x: number; y: number; z: number },
        options?: import("./screenshot/types.js").CameraAnimationOptions,
    ): Promise<void> {
        // Get current state to preserve target only
        // Don't copy pivotRotation/cameraDistance - let them be recalculated
        const currentState = this.getCameraState();
        return this.setCameraState({ position, target: currentState.target }, options);
    }

    /**
     * Set camera target (3D)
     * @param target - Camera target coordinates
     * @param target.x - X coordinate
     * @param target.y - Y coordinate
     * @param target.z - Z coordinate
     * @param options - Optional animation configuration
     * @returns Promise that resolves when camera target is set
     */
    async setCameraTarget(
        target: { x: number; y: number; z: number },
        options?: import("./screenshot/types.js").CameraAnimationOptions,
    ): Promise<void> {
        // Get current state to preserve position only
        // Don't copy pivotRotation/cameraDistance - let them be recalculated
        const currentState = this.getCameraState();
        return this.setCameraState({ position: currentState.position, target }, options);
    }

    /**
     * Set camera zoom (2D)
     * @param zoom - Zoom level (1.0 = default, >1 = zoomed in, <1 = zoomed out)
     * @param options - Optional animation configuration
     * @returns Promise that resolves when zoom is set
     */
    async setCameraZoom(zoom: number, options?: import("./screenshot/types.js").CameraAnimationOptions): Promise<void> {
        return this.setCameraState({ zoom }, options);
    }

    /**
     * Set camera pan (2D)
     * @param pan - Pan offset coordinates
     * @param pan.x - X offset
     * @param pan.y - Y offset
     * @param options - Optional animation configuration
     * @returns Promise that resolves when pan is set
     */
    async setCameraPan(
        pan: { x: number; y: number },
        options?: import("./screenshot/types.js").CameraAnimationOptions,
    ): Promise<void> {
        return this.setCameraState({ pan }, options);
    }

    /**
     * Reset camera to default state
     * @param options - Optional animation configuration
     * @returns Promise that resolves when camera is reset
     */
    async resetCamera(options?: import("./screenshot/types.js").CameraAnimationOptions): Promise<void> {
        // Get default camera state from current controller
        const defaultState = this.getDefaultCameraState();
        return this.#placeCamera(defaultState, options);
    }

    /**
     * Move the camera one step nearer or further, the way a Zoom in or Zoom out button does.
     *
     * One step is a factor of 1.25: the 3D orbit camera's distance from its pivot is divided or
     * multiplied by it, and the 2D camera's zoom multiplied or divided. The
     * camera is view state, so this is not an undoable step.
     * @param direction - `"in"` to approach, `"out"` to withdraw.
     * @param options - Optional animation configuration.
     * @returns Promise that resolves when the camera has moved.
     * @since 3.0.0
     * @example
     * ```typescript
     * await graph.zoomStep("in");
     * ```
     */
    async zoomStep(
        direction: "in" | "out",
        options?: import("./screenshot/types.js").CameraAnimationOptions,
    ): Promise<void> {
        const factor = direction === "in" ? 1 / ZOOM_STEP_FACTOR : ZOOM_STEP_FACTOR;
        const state = this.getCameraState();
        if (state.zoom !== undefined) {
            return this.#placeCamera({ zoom: state.zoom / factor }, options);
        }

        if (state.cameraDistance !== undefined) {
            return this.#placeCamera({ cameraDistance: state.cameraDistance * factor }, options);
        }

        return undefined;
    }

    /**
     * Move the camera one step of a canvas key's action, as one tap of that key on the focused
     * canvas does: an on-screen navigation button calls this.
     *
     * The actions and their keys are `CANVAS_KEY_DESCRIPTORS` (`@graphty/graphty-element/catalog`).
     * An action the drawing's camera has no key for (a turn in 2D, a pan in 3D) does nothing. The
     * camera is view state, so this is not an undoable step.
     * @param action - The action, such as `"turn-left"` or `"roll-right"`.
     * @since 3.40.0
     * @example
     * ```typescript
     * graph.cameraStep("turn-left");
     * ```
     */
    cameraStep(action: CanvasKeyAction): void {
        this.camera.tap(action);
    }

    /**
     * Center the camera on the selection, keeping where it stands.
     *
     * The camera turns to look at the center of the box around the selected nodes and the ends
     * of the selected edges (in 2D it pans that center into the middle of the view, keeping its
     * zoom); with nothing selected it does not move. It never refuses for the drawing mode. The camera is view state, so this is not an undoable step.
     * @param options - Optional animation configuration.
     * @returns Promise that resolves when the camera has moved.
     * @since 3.0.0
     * @example
     * ```typescript
     * await graph.select({ nodes: ["n1"] });
     * await graph.zoomToSelection();
     * ```
     */
    async zoomToSelection(options?: import("./screenshot/types.js").CameraAnimationOptions): Promise<void> {
        const bounds = this.boundsToFrame(this.selectionToFrame());
        if (bounds.measured === 0) {
            return undefined;
        }

        // A state the drawing mode reads: 2D pans its view's center there, 3D turns to look at it.
        const { x, y, z } = bounds.center;
        const state = this.getCameraState();
        return this.#placeCamera(
            state.position === undefined ? { pan: { x, y } } : { position: state.position, target: { x, y, z } },
            options,
        );
    }

    /**
     * Frame the given nodes: the camera moves so the box around them fills the view.
     *
     * Works the same in 2D and 3D -- it is the `fitToGraph` view measured over these nodes only.
     * Ids that name no node are skipped; when none of them names a node the camera does not
     * move. The camera is view state, so this is not an undoable step.
     * @param nodeIds - One node id, or several.
     * @param options - Optional animation configuration, and the `extent` each node is measured by.
     * @param options.extent - `"drawn"` (the default) measures each node by the box it is drawn
     *   in, so every framed node is whole; `"centers"` by its center alone.
     * @returns Promise that resolves when the camera has moved.
     * @since 3.3.0
     * @example
     * ```typescript
     * await graph.zoomToNodes(["n1", "n2"]);
     * await graph.zoomToNodes("hub", { extent: "drawn" });
     * ```
     */
    async zoomToNodes(
        nodeIds: (string | number) | readonly (string | number)[],
        options?: { extent?: CameraViewExtent } & import("./screenshot/types.js").CameraAnimationOptions,
    ): Promise<void> {
        // Each id is looked up the way getNode looks it up, so either spelling of an integer id
        // frames the node, and the scope is handed the ids the graph itself holds.
        // A lone id is not iterated: a string is iterable, and its characters name no node.
        const ids = typeof nodeIds === "string" || typeof nodeIds === "number" ? [nodeIds] : nodeIds;
        const nodes = ids.flatMap((id) => this.getNode(id)?.id ?? []);
        if (nodes.length === 0) {
            return undefined;
        }

        return this.applyCameraView("fitToGraph", { ...options, scope: { nodes } });
    }

    /**
     * Get default camera state for current camera type
     * Lazily captures the initial state on first use, or returns captured state
     * @returns The default camera state
     */
    private getDefaultCameraState(): import("./screenshot/types.js").CameraState {
        // If we haven't captured initial state yet, capture it now
        // This happens on the first call to resetCamera()
        this.initialCameraState ??= this.getCameraState();

        return this.initialCameraState;
    }

    /**
     * The box the camera is being asked to frame, measured over whatever is in scope.
     * @param nodeIds - The nodes to measure over. Undefined means every node in the graph.
     * @returns The box, marked with how many nodes it was measured over.
     */
    /**
     * What the selection covers on screen: the selected nodes and both ends of every selected edge.
     * @returns The node ids to frame.
     */
    private selectionToFrame(): Set<string | number> {
        const { selection, data } = this.session;
        const nodes = new Set<string | number>(selection.nodes);
        for (const id of selection.edges) {
            const edge = data.edge(id);
            if (edge !== undefined) {
                nodes.add(edge.source);
                nodes.add(edge.target);
            }
        }

        // While the session reads the working graph, Frame selection frames the selected nodes
        // that are shown: one the time window hides stays selected but is not framed.
        const working = workingGraphOfSession(this.session);
        const view = working.enabled ? working.view() : null;
        if (view !== null && !view.whole) {
            const { ids } = view.snapshot;
            for (const id of nodes) {
                if (!ids.has(id)) {
                    nodes.delete(id);
                }
            }
        }

        return nodes;
    }

    /**
     * The nodes a box is measured over, building no `Node`: those with a `Node`, and the rows drawn
     * with no `Node` as the row table holds them.
     * @param nodeIds - The nodes, or undefined for every node.
     * @returns The `Node`s and the rows.
     */
    #measuredNodes(nodeIds?: Iterable<string | number>): { nodes: Node[]; columns: ColumnFraming | undefined } {
        if (nodeIds === undefined) {
            // First: a row shown again is drawn by a batch then, and framed by row. Every `Node` it builds is among
            // the built ones read after it, so they are not added again: each was measured twice.
            this.#unpaintedNodes();
            return {
                nodes: [...dataManagerInternals.builtNodes(this.dataManager)],
                columns: this.updateManager.columnFraming(),
            };
        }

        const columns = this.updateManager.columnFraming();

        const nodes: Node[] = [];
        const rows: number[] = [];
        for (const asked of nodeIds) {
            const measured = this.#measuredNode(asked, columns !== undefined);
            if (typeof measured === "number") {
                rows.push(measured);
            } else if (measured !== undefined) {
                nodes.push(measured);
            }
        }

        return { nodes, columns: columns === undefined ? undefined : { ...columns, rows } };
    }

    /**
     * How one node is measured: by its `Node`, or by the row a batch draws with none.
     * @param asked - Its id, either spelling (`"1"` for `1`), as `getNode` finds it.
     * @param byRow - Whether a row drawn with no `Node` may be measured by row.
     * @returns Its `Node`, its row, or undefined for an id the graph does not hold.
     */
    #measuredNode(asked: string | number, byRow: boolean): Node | number | undefined {
        const id = dataManagerInternals.storedIdOf(this.dataManager, asked);
        if (id === undefined) {
            return undefined;
        }

        const node = dataManagerInternals.builtNode(this.dataManager, id);
        if (node !== undefined) {
            return node;
        }

        const row = dataManagerInternals.rowOf(this.dataManager, id);
        // A row no batch draws yet: only its `Node` knows where it is.
        return byRow && this.#nodeBatches?.columnRowOf(row) !== undefined ? row : this.getNode(id);
    }

    /**
     * The `Node` of every row stored with no `Node` that no batch draws yet (its paint has not been
     * applied): only its `Node` knows where it is and how big, so it gets one, as every row did
     * before #8204. A row its style hides is painted, and draws nothing to measure: a box read while a
     * layer was hidden (the app's autosave) built a `Node` for every row it hid (issue #10323).
     * @returns The `Node`s.
     */
    #unpaintedNodes(): Node[] {
        const unbuilt = dataManagerInternals.unbuiltRows(this.dataManager);
        const batches = this.#nodeBatches;
        const nodes: Node[] = [];
        if (unbuilt.length <= (batches?.columnRowCount ?? 0)) {
            return nodes;
        }

        dataManagerInternals.buildRowsTogether(this.dataManager, () => {
            for (const row of unbuilt) {
                // A row shown again is drawn now, as its frame will draw it, and gets a `Node` only if a batch cannot.
                const shown = batches?.columnRowOf(row) === undefined ? this.updateManager.paintShownAgain(row) : false;
                if (shown !== false) {
                    if (shown !== undefined) {
                        nodes.push(shown);
                    }

                    continue;
                }

                // A row its style hides is unpainted, not unpainted yet: it has no extent to measure, and building
                // its `Node` turned the whole batched graph into objects on the first fit after hiding a layer (#10639).
                // The note of it is written only when a frame paints the row, so it is checked against the paint now:
                // a new row at a hidden row's number is measured until its frame comes.
                const id =
                    batches?.columnRowOf(row) === undefined && !this.#hiddenByStyleNow(row)
                        ? dataManagerInternals.unbuiltAt(this.dataManager, row)
                        : undefined;
                const node = id === undefined ? undefined : dataManagerInternals.buildRow(this.dataManager, id);
                if (node !== undefined) {
                    nodes.push(node);
                }
            }
        });

        return nodes;
    }

    /**
     * Whether a row is hidden by its style both as last painted and as its paint now reads.
     * @param row - The node row.
     * @returns True when it is.
     */
    #hiddenByStyleNow(row: number): boolean {
        return this.updateManager.rowHiddenByStyle(row) && this.stylePainter.nodePaint(row)?.style.visible === false;
    }

    /**
     * Whether layouts run over only what is shown, the working graph's view: as
     * `layout.visibleOnly` says, and while it is unset, as the session's `workingGraph` option says.
     * @param working - The session's working graph.
     * @returns True when they do.
     */
    private followsShown(working: WorkingGraph): boolean {
        return this.styles.config.behavior.layout.visibleOnly ?? working.enabled;
    }

    /**
     * Have the running layout follow what is shown, queued so that `waitForSettled` waits for it.
     * Nothing is queued when what is shown is what it was built over: a change that moves no node
     * (a time field, a playback setting) draws no frame for it.
     * @param atRest - Whether an undo or a redo changed what is shown: see `LayoutManager.followView`.
     */
    private followShown(atRest = false): void {
        if (!this.layoutManager.viewChanged()) {
            return;
        }

        void this.operationQueue
            .queueOperationAsync(
                "layout-update",
                async () => {
                    await this.layoutManager.followView(atRest);
                },
                { description: "Laying out what is shown" },
            )
            .catch(() => undefined);
    }

    private boundsToFrame(nodeIds?: Iterable<string | number>, extentOption?: CameraViewExtent): GraphBounds {
        // The whole graph is framed as the project's framing says, and a subset by what is drawn,
        // unless the caller asks otherwise: so no framed node at the rim is cut off.
        const whole = nodeIds === undefined;
        const extent = extentOption ?? (whole ? this.session.config.framing?.extent : undefined) ?? "drawn";
        // The whole graph drawn by rows alone, measured again only once a row was drawn elsewhere or otherwise: a save
        // writes each following view's pose, and every style change saves, so a run landing at 100,000 nodes measured
        // every row again for a drawing that had not moved (issue #11868).
        const keyed = whole ? this.#rowsMeasuredState(extent) : null;
        const kept = this.#keptRowBounds;
        if (keyed !== null && kept !== null && sameState(kept.state, keyed)) {
            return kept.bounds;
        }

        // The `Node`s, and the rows drawn with no `Node` (renderPath "batched"), measured by row:
        // building a `Node` for a row only to measure it cost 8.7 KB a row (#8204).
        const { nodes: measured, columns } = this.#measuredNodes(nodeIds);
        // Only what the reader can see: a hidden node keeps its position but must not stretch the box.
        const nodes = measured.filter((node) => node.getRenderState() === "visible");

        const points = nodes.map((node) => node.getPosition());
        // "drawn" takes each node out to its drawn box, so a big node at the edge is not cut off.
        const boxes: { min: GraphBounds["min"]; max: GraphBounds["max"] }[] =
            extent === "drawn" ? nodes.map((node) => node.framingBounds()) : [];

        // Each visible row drawn with no `Node`, by the box zoom-to-fit and picking measure it by.
        for (const box of columns === undefined ? [] : columnBoxes(columns, extent)) {
            points.push(box.min.add(box.max).scaleInPlace(0.5));
            if (extent === "drawn") {
                boxes.push(box);
            }
        }

        // The whole graph on a map is the map too: its edges, or the globe.
        const frame = whole ? this.#geoFrame() : null;
        if (frame !== null && points.length > 0) {
            points.push(...mapCorners(frame));
        }

        const bounds = measureBounds(points, boxes);
        // Read after the measure: one that drew a row first leaves it drawn.
        const state = whole ? this.#rowsMeasuredState(extent) : null;
        this.#keptRowBounds = state === null ? this.#keptRowBounds : { state, bounds };
        return bounds;
    }

    /** The whole graph's box when rows alone draw it, with what it was measured over ({@link Graph.boundsToFrame}). */
    #keptRowBounds: { readonly state: readonly unknown[]; readonly bounds: GraphBounds } | null = null;

    /**
     * What a measure of the rows drawn with no `Node` reads: the rows and the row table's state, and the transform
     * they are drawn in.
     * @param extent - What each row counts as.
     * @returns The values, or null when no batch draws rows.
     */
    #rowsMeasuredState(extent: CameraViewExtent): readonly unknown[] | null {
        const batches = this.getNodeBatches();
        const table = this.getRowTable();
        // Only rows: a `Node` is measured by its mesh, a row a batch is yet to draw is drawn first, and a map's corners
        // follow its layout.
        if (
            batches === null ||
            table === null ||
            dataManagerInternals.builtNodes(this.dataManager).next().done !== true ||
            dataManagerInternals.unbuiltCount(this.dataManager) > batches.columnRowCount ||
            this.#geoFrame() !== null
        ) {
            return null;
        }

        const world = this.scene.getTransformNodeByName("graph-root")?.computeWorldMatrix(true);
        return [extent, batches, batches.columnRowWrites, table, ...table.measuredState(), ...(world?.m ?? [])];
    }

    /**
     * Everything a camera view is told: the box, the drawing mode, the viewport and where the
     * camera is now.
     * @param bounds - The box to frame.
     * @param options - The view's own options, as the caller passed them.
     * @returns The context to resolve a view against.
     * @throws A plain `Error` when there is no camera to read the mode and the viewport from.
     */
    private cameraViewContext(bounds: GraphBounds, options?: Readonly<Record<string, unknown>>): CameraViewContext {
        const camera = this.scene.activeCamera;
        if (!camera) {
            throw new Error("No active camera");
        }

        // The canvas's box first: the element's ResizeObserver delivers it only after the page's animation frames, so
        // a view asked for right after the element joined the page (`zoomToNodes` after `waitForSettled`) was framed
        // for the canvas's default 300 by 150 pixels, and the 400 by 400 canvas it then took drew the graph at half the
        // size, whichever came first deciding the picture (issue #11889).
        this.renderManager.resize();
        const engine = camera.getEngine();
        const width = engine.getRenderWidth() * engine.getHardwareScalingLevel();
        const height = engine.getRenderHeight() * engine.getHardwareScalingLevel();
        const mode: DrawingMode = camera.mode === Camera.ORTHOGRAPHIC_CAMERA ? "2d" : "3d";

        // A perspective camera is the only one with a field of view to report. Passing the
        // orthographic camera's inherited `fov` would hand a flat view a number that means
        // nothing there, and a plugin would have no way to tell it was meaningless.
        const fov = mode === "3d" && "fov" in camera && typeof camera.fov === "number" ? camera.fov : undefined;

        // The insets are CSS pixels; a view reads device pixels, as the viewport is.
        const ratio = this.canvas.clientWidth > 0 ? width / this.canvas.clientWidth : 1;
        const { top, right, bottom, left } = this.#viewInsets;

        return {
            bounds,
            mode,
            aspect: height === 0 ? 1 : width / height,
            viewport: { width, height },
            insets: { top: top * ratio, right: right * ratio, bottom: bottom * ratio, left: left * ratio },
            ...(fov === undefined ? {} : { fov }),
            current: this.getCameraState(),
            ...(this.#facing() === undefined ? {} : { facing: this.#facing() }),
            ...(options === undefined ? {} : { options }),
        };
    }

    /**
     * The side the active layout's drawing is meant to be seen from: -z while a map layout draws a
     * flat map or a globe in 3D, the side the map is laid out to face.
     * @returns The unit direction toward the viewer, or undefined when every side will do.
     */
    #facing(): CameraViewContext["facing"] {
        const engine = this.layoutManager.layoutEngine as { geoFrame?: LocationMapFrame | null } | undefined;
        const frame = engine?.geoFrame;
        return frame?.dimensions === 3 ? { x: 0, y: 0, z: -1 } : undefined;
    }

    /**
     * Work out where a named camera view would put the viewer, without moving anything.
     *
     * The name is resolved against the views the element ships and then the views a third party
     * registered, so a plugin's view is named exactly the way `"isometric"` is. A name that is
     * neither, and is not a snapshot this graph saved, is refused with `E_UNKNOWN_CAMERA`.
     * @param preset - The view's name, or the name of a snapshot saved with `saveCameraPreset`.
     * @param options - What to frame and how to configure the view.
     * @param options.nodes - The nodes to measure the box over. Absent frames the whole graph.
     * @param options.params - The view's own options, filled in from its declared defaults.
     * @param options.extent - What each node counts as in the box: `"centers"` its center,
     *   `"drawn"` the box it is drawn in. The default is `"drawn"`.
     * @returns The camera state the view computed.
     * @throws A `GraphtyError` with `E_BAD_COMMAND` `{ reason: "empty-name" }` for an empty name,
     * `E_UNKNOWN_CAMERA` `{ name, available }` (camera views, then saved views) when nothing
     * answers to the name, `E_UNSUPPORTED` when the view does not work in the drawing mode the
     * element is in, or `E_UNKNOWN_OPTION` / `E_OPTION_RANGE` when `params` is not what the view
     * declared.
     */
    resolveCameraPreset(
        preset: string,
        options?: {
            nodes?: Iterable<string | number>;
            params?: Readonly<Record<string, unknown>>;
            extent?: CameraViewExtent;
        },
    ): CameraState {
        /* A VIEW IS ASKED FIRST, AND ONLY THEN A SNAPSHOT. `saveCameraPreset` refuses a name a
           view holds AT THE MOMENT OF SAVING, which leaves one order of events open: a consumer
           saves "acme-corner" on Monday, a plugin registers a view under that name on Tuesday,
           and from then on the name means a fixed position where a rule was intended -- with
           nothing thrown and nothing logged. A built-in name is reserved from process start and
           can never be shadowed this way, so asking the views first is what gives a registered
           view the same protection the element's own five have. A snapshot whose name no view
           holds is still reached by the name its author chose. */
        if (typeof preset !== "string" || preset.trim() === "") {
            throw new GraphtyError({
                code: "E_BAD_COMMAND",
                message: "a view name is a string with something in it",
                source: "view",
                details: { reason: "empty-name" },
            });
        }

        if (!isCameraViewName(preset)) {
            const saved = this.session.views.get(preset);
            if (saved) {
                return this.#savedPose(saved);
            }
            // The same details viewProblem gives: every name that would have answered.
            const available = [...cameraViewIds(), ...this.session.views.keys()];
            throw new GraphtyError({
                code: "E_UNKNOWN_CAMERA",
                message: `no camera view or saved view is named "${preset}". The names that answer are: ${available.join(", ")}`,
                source: "view",
                details: { name: preset, available },
            });
        }

        const context = this.cameraViewContext(this.boundsToFrame(options?.nodes, options?.extent), options?.params);

        return resolveCameraView(preset, context);
    }

    /**
     * The pose a saved view gives now: its fixed camera, or the camera view it follows computed
     * with its default scope for whatever is drawn.
     * @param saved - The saved view.
     * @param context - The whole graph's camera-view context; measured anew by default.
     * @returns The camera state.
     * @throws A `GraphtyError` with `E_UNKNOWN_CAMERA` `{ name }` when the followed camera view is
     *     no longer registered, or as `resolveCameraView` refuses.
     */
    #savedPose(
        saved: SavedView,
        context: () => CameraViewContext = () => this.cameraViewContext(this.boundsToFrame()),
    ): import("./screenshot/types.js").CameraState {
        if (saved.follows === undefined) {
            return saved.camera ?? {};
        }
        if (!isCameraViewName(saved.follows)) {
            throw unknownFollowed(saved.follows);
        }
        return resolveCameraView(saved.follows, context());
    }

    /**
     * The whole graph's camera-view context, measured on the first call and shared by every call
     * after: a save that writes many following views measures every node once, not once a view
     * (issue #10314).
     * @returns The getter.
     */
    #sharedViewContext(): () => CameraViewContext {
        let context: CameraViewContext | undefined;
        return () => (context ??= this.cameraViewContext(this.boundsToFrame()));
    }

    /**
     * The saved views as fixed poses, for the older preset readers: a following view as the pose
     * it gives now, left out when it cannot give one.
     * @returns Each name with its pose, in project order.
     */
    #savedPoses(): [string, import("./screenshot/types.js").CameraState][] {
        const context = this.#sharedViewContext();
        return [...this.session.views].flatMap(([name, saved]) => {
            try {
                return [
                    [name, this.#savedPose(saved, context)] as [string, import("./screenshot/types.js").CameraState],
                ];
            } catch {
                return [];
            }
        });
    }

    /**
     * Whether a view name can be applied now, without moving anything: the same answer
     * `applyCameraView(name)` would give.
     *
     * A name is a camera view when one answers to it, and a saved view only otherwise, so a camera
     * view registered later takes the name. `{ saved: true }` judges the saved view itself, for a
     * list of saved views: a saved view whose name a camera view took cannot be reached by name
     * until it is renamed.
     * @param name - A camera view's id or a saved view's name.
     * @param options - What to judge.
     * @param options.saved - Judge the saved view under the name, not whatever the name resolves to.
     * @returns Null when it can be applied now; otherwise one coded fact, as the refusal's `code`
     *     and `details`: `E_UNSUPPORTED` `{ reason: "xr", mode }` while immersive,
     *     `E_UNSUPPORTED` `{ reason: "mode", name, modes, mode }` when it does not work in the
     *     drawing mode, `E_UNKNOWN_CAMERA` `{ name, available }` when nothing answers to the name,
     *     `E_PROTECTED` `{ name }` for `{ saved: true }` when a camera view holds the name, and
     *     `E_BAD_COMMAND` `{ reason: "empty-name" }` for an empty name.
     * @since 3.58.0
     */
    viewProblem(name: string, options?: { saved?: boolean }): CodedFact | null {
        const immersive = this.#immersiveProblem();
        if (immersive !== null) {
            return { code: "E_UNSUPPORTED", params: immersive };
        }

        if (typeof name !== "string" || name.trim() === "") {
            return { code: "E_BAD_COMMAND", params: { reason: "empty-name" } };
        }

        const mode = this.dimension();
        const modes = cameraViewModes(name);
        if (modes !== undefined) {
            if (options?.saved === true) {
                return { code: "E_PROTECTED", params: { name } };
            }
            return modes.includes(mode)
                ? null
                : { code: "E_UNSUPPORTED", params: { reason: "mode", name, modes: [...modes], mode } };
        }

        const saved = this.session.views.get(name);
        if (saved === undefined) {
            const available = options?.saved === true ? [] : [...cameraViewIds()];
            return {
                code: "E_UNKNOWN_CAMERA",
                params: { name, available: [...available, ...this.session.views.keys()] },
            };
        }

        return savedViewProblem(name, saved, mode);
    }

    /**
     * How big the drawing surface is: its pixel size and the device pixel ratio it is drawn at.
     * @returns The canvas's width and height in device pixels, and the ratio of device pixels to
     *     CSS pixels.
     * @since 3.58.0
     */
    getCanvasSize(): {
        /** The width in device pixels. */
        width: number;
        /** The height in device pixels. */
        height: number;
        /** Device pixels per CSS pixel. */
        devicePixelRatio: number;
    } {
        const width = this.engine.getRenderWidth();
        const height = this.engine.getRenderHeight();
        const css = this.canvas.clientWidth;
        return { width, height, devicePixelRatio: css > 0 ? width / css : 1 };
    }

    /**
     * Put the viewer where a named camera view says they should stand.
     *
     * This is the route that can frame a SUBSET. The element measures the box over whatever the
     * scope covers and hands the smaller box to the view, so every view -- the element's own and
     * a third party's alike -- frames a selection with no code of its own.
     * @param id - The view's name.
     * @param options - The scope to frame, the view's own options, and how to get there.
     *   Animation follows the same rules as `setCameraState`.
     * @param options.scope - What to frame. Absent frames the whole graph. `"selection"` frames the
     *   selected nodes and both ends of every selected edge.
     * @param options.params - The view's own options, filled in from its declared defaults.
     * @param options.extent - What each node counts as in the box the view is handed: `"centers"`
     *   its center, `"drawn"` the box it is drawn in. The default is `"drawn"`.
     * @returns A promise that resolves once the camera has arrived.
     * @throws A `GraphtyError` with `E_UNKNOWN_CAMERA`, `E_UNSUPPORTED`, `E_UNKNOWN_OPTION` or
     * `E_OPTION_RANGE`, exactly as `resolveCameraPreset` does; `E_UNSUPPORTED`
     * `{ reason: "mode", name, modes, mode }` for a saved view that does not fit the drawing
     * mode, and `{ reason: "xr", mode }` while immersive. `viewProblem(id)` answers the same
     * question without moving anything.
     */
    async applyCameraView(
        id: string,
        options?: {
            scope?: ScopeInput;
            params?: Readonly<Record<string, unknown>>;
            extent?: CameraViewExtent;
        } & import("./screenshot/types.js").CameraAnimationOptions,
    ): Promise<void> {
        const immersive = this.#immersiveProblem();
        if (immersive !== null) {
            throw cameraRefusal(immersive);
        }

        const scope = options?.scope;
        const resolver = scopeResolverOfSession(this.getSession());
        // Read from the scope's node bitmap, so framing a subset never builds an id Set. An inline
        // definition may name edges by session id, as at every door that takes a scope.
        let nodes: Iterable<string | number> | undefined;
        if (scope === "selection") {
            // The selection frames its edges' ends too: a selected edge is on screen as much as a node.
            nodes = this.selectionToFrame();
        } else if (scope !== undefined) {
            nodes = resolver.nodeIdsOf(resolver.canonical(resolver.admit(scope)));
        }
        const state = this.resolveCameraPreset(id, {
            ...(nodes === undefined ? {} : { nodes }),
            ...(options?.params === undefined ? {} : { params: options.params }),
            ...(options?.extent === undefined ? {} : { extent: options.extent }),
        });
        // A saved view is judged by the predicate; a camera view was judged by its declared modes.
        const problem = stateProblem(state, this.dimension(), { name: id });
        if (problem !== null) {
            throw cameraRefusal(problem);
        }

        this.#endTour("replaced");
        // The view's placement wins over `camera.pivotOnSelection`: the pivot stops gliding to the
        // selection's center until the selection changes, as after a move of the reader's.
        this.updateManager.holdSelectionFollow();
        return this.#placeCamera(state, options);
    }

    /**
     * Save where the camera is now under a name of the consumer's choosing. One undoable step.
     *
     * A snapshot records a POSITION, not a rule: it cannot re-derive itself for a different graph
     * the way a camera view does. Which is why a name a view already holds -- the element's own
     * or a registered one -- is refused rather than shadowed.
     * @param name - The name to save it under.
     * @param camera - The camera state to save instead of where the camera is now.
     * @returns Settles once the step is recorded.
     * @throws A `GraphtyError` (as a rejection) with `E_PROTECTED` when a camera view already
     *     answers to the name, as `session.views.save` refuses.
     * @deprecated Use `session.views.save([{ name, camera }])`.
     */
    saveCameraPreset(name: string, camera?: import("./screenshot/types.js").CameraState): Promise<void> {
        return this.session.views.save([{ name, ...(camera === undefined ? {} : { camera }) }]);
    }

    /**
     * Report a failure of work nobody awaits as `graph-error` (context `"other"`), instead of
     * leaving it to the page's unhandled-rejection channel.
     * @param work - The promise nobody holds.
     * @param details - What the work was.
     */
    private reportUnawaited(work: Promise<unknown>, details: Record<string, unknown>): void {
        work.catch((error: unknown) => {
            this.eventManager.emitGraphError(
                this,
                error instanceof Error ? error : new Error(String(error)),
                "other",
                details,
            );
        });
    }

    /**
     * Forget a camera state saved with `saveCameraPreset` or `importCameraPresets`. One undoable
     * step.
     * @param name - The name it was saved under.
     * @returns Settles once the step is recorded.
     * @throws A `GraphtyError` (as a rejection) with `E_BAD_COMMAND` when nothing is saved under
     *     the name.
     * @deprecated Use `session.views.remove([name])`.
     */
    removeCameraPreset(name: string): Promise<void> {
        return this.session.views.remove([name]);
    }

    /**
     * Load a camera preset (built-in or user-defined)
     * @param name - Name of the preset to load
     * @param options - Optional animation configuration
     * @returns Promise that resolves when camera state is applied
     * @throws A `GraphtyError` as `setCameraState` refuses.
     * @deprecated Use `applyCameraView(name, options)`.
     */
    async loadCameraPreset(
        name: string,
        options?: import("./screenshot/types.js").CameraAnimationOptions,
    ): Promise<void> {
        return this.setCameraState({ preset: name }, options);
    }

    /**
     * Every name `loadCameraPreset` will answer to: the camera views, then this graph's snapshots.
     *
     * `{ builtin: true }` marks a name that is a VIEW -- a rule recomputed against whatever is on
     * screen -- as against a snapshot, which is a fixed state and is returned as one. A view a
     * third party registered is listed on the same terms as one the element ships, because a
     * picker built from this list would otherwise offer the element's own views and silently omit
     * everybody else's. What each view is called in plain words, and which drawing modes it works
     * in, is in `session.catalog.cameras()`.
     * @returns Every name, mapped to the snapshot it holds or to the computed-view marker.
     * @deprecated Read `session.catalog.cameras()` for the camera views and `session.views` for
     *     the saved ones.
     */
    getCameraPresets(): Record<string, import("./screenshot/types.js").CameraState | { builtin: true }> {
        return presetsOf(this.#savedPoses());
    }

    /**
     * Export user-defined presets as JSON
     * @returns Object mapping preset names to camera states
     * @deprecated Read `session.views`, a map in project order.
     */
    exportCameraPresets(): Record<string, import("./screenshot/types.js").CameraState> {
        return Object.fromEntries(this.#savedPoses());
    }

    /**
     * Write the graph in a file format.
     *
     * The export carries whatever the format can represent: every node and edge with its
     * attributes, the current positions, every published algorithm result (as attributes named
     * by the result's path, `results.<runId>.<field>`) and the color, size and edge width each
     * element is drawn with. What the format has no place for is listed in `losses`, one coded
     * fact per kind of omission; nothing is dropped silently. The element's internal ids and columns
     * are never written.
     *
     * Notes are left out unless `{ notes: true }` asks for them; then each node and edge a note
     * names gets the `graphty.notes.count` and `graphty.notes.text` columns. Either way an export
     * of a session holding notes reports `W_GRAPHTY_NOTES`.
     *
     * The style layers are written when `{ styles: true }` asks for them: each element's look in
     * the format's own style slots and, where the format can keep them, the layers themselves, so
     * loading the file back with `styles: "file"` rebuilds them. The drawn color, size and width
     * columns are then left out, because the format's style writer carries the look. What the
     * format cannot hold is a `W_STYLE_` loss, listed before anything is written. Without the
     * option the file is what it always was, and a graph with layers of its own reports
     * `W_STYLES_NOT_EXPORTED`.
     *
     * Every built-in format can be written, and so can any format a writer was registered for
     * with `registerFormatWriter`. A Neo4j admin-import file is `exportGraph("csv", { variant:
     * "neo4j" })`; a format's `exportVariants` list each such kind of file with the options that
     * make it. `exportGraph("graphty")` writes the project file without marking the project saved;
     * it is built as one string and read back by `session.project.open`.
     * @param format - The format id, as `session.catalog.formats()` lists it.
     * @param options - The writer's options, plus graph-io's `sanitizeIds` and `onMixedDirection`
     * and the element's `notes`, `styles`, `onProgress` (told what queued work the export waits
     * behind, as `PENDING_WORK` facts, until it starts writing) and `reuse` (hand back the export the
     * last `reuse: true` call made for the same format and options while nothing it writes has
     * changed: a preview and the save after it build once).
     * @returns What the export loses (`losses`, coded facts), and the document as text or as UTF-8
     * chunks.
     * @throws A `GraphtyError` (as a rejection): `E_UNKNOWN_FORMAT` when nothing writes the format,
     * `E_UNKNOWN_OPTION` or `E_OPTION_RANGE` for an option the format's `writerOptions` does not
     * accept, `E_UNSUPPORTED` when the writer's up-front check refuses this graph under these
     * options. A refusal found only while writing rejects `text()` or `bytes` instead.
     */
    async exportGraph(format: FormatId, options?: ExportGraphOptions): Promise<ExportResult> {
        const { onProgress, reuse, ...writeOptions } = options ?? {};
        const stop = onProgress === undefined ? undefined : this.operationQueue.watchPendingWork(onProgress);
        try {
            await this.operationQueue.waitForCompletion();
        } finally {
            stop?.();
        }
        if (reuse !== true) {
            await this.#frameFirst();
            return this.#exportNow(format, writeOptions);
        }
        const asked = JSON.stringify([format, writeOptions]);
        const kept = this.#keptExport;
        const before = exportRevision(this.session, this.#projectChanges);
        if (kept?.asked === asked && kept.at.every((part, i) => Object.is(part, before[i]))) {
            return kept.result;
        }
        await this.#frameFirst();
        // Read again after the frame: what it drew may have moved the revision.
        const at = exportRevision(this.session, this.#projectChanges);
        const result = this.#exportNow(format, writeOptions);
        this.#keptExport = { asked, at, result };
        return result;
    }

    /**
     * Let the frame the caller's own input asked for be drawn before an export takes the thread: a
     * whole export at 100,000 nodes takes about 200 ms, and asked for as a dialog opens (a preview),
     * it held the dialog's first frame back that long (#10801). Nothing to wait for where no frame
     * is coming (no render loop, a hidden page). Work queued during that frame (a load, a layout) is
     * waited for again, so the export never reads a graph mid-change.
     */
    async #frameFirst(): Promise<void> {
        await afterNextFrame(this.engine.activeRenderLoops.length > 0);
        await this.operationQueue.waitForCompletion();
    }

    /**
     * Build an export now, with the drawn looks from the painter.
     * @param format - The format id.
     * @param writeOptions - The writer's options.
     * @returns The result.
     */
    #exportNow(format: FormatId, writeOptions: ExportGraphOptions): ExportResult {
        const painter = this.getStylePainter();
        return exportSession(this.session, format, writeOptions, {
            nodeStyle: (row) => {
                const paint = painter.nodePaint(row) ?? bootstrapNodePaint();
                return {
                    color: paint.color ?? toColorValue(paint.style.texture?.color as string | undefined),
                    size: paint.style.shape?.size,
                    shape: paint.style.shape?.type,
                };
            },
            edgeStyle: (row) => {
                const { style } = painter.edgePaint(row) ?? bootstrapEdgePaint();
                return { color: toColorValue(style.line?.color), width: style.line?.width };
            },
            positionFactor: () => {
                const engine = this.layoutManager.layoutEngine;
                return engine instanceof FixedLayout ? engine.spread : 1;
            },
        });
    }

    /**
     * Import user-defined presets from JSON, as one undoable step.
     * @param presets - Object mapping preset names to camera states
     * @returns The entries left out, each with the code `session.views.save` would refuse it with:
     *     `E_PROTECTED` for a camera view's name, `E_BAD_COMMAND` for an empty one.
     * @deprecated Use `session.views.save`.
     */
    importCameraPresets(presets: Record<string, import("./screenshot/types.js").CameraState>): {
        /** The presets left out, each with why. */
        skipped: SkippedPreset[];
    } {
        const { views, skipped } = splitPresetImport(presets);
        if (views.length > 0) {
            // Every name was checked above; a refusal from here on would be a defect, reported.
            this.reportUnawaited(this.session.views.save(views), { op: "views.save" });
        }

        return { skipped };
    }

    /**
     * Set graph data (delegates to data manager)
     * @param data - Graph data object
     * @param data.nodes - Array of node data objects
     * @param data.edges - Array of edge data objects. They load as one batch, so the endpoint
     * spelling (source/target, src/dst or from/to) is decided once for all of them.
     */
    setData(data: { nodes: Record<string, unknown>[]; edges: Record<string, unknown>[] }): void {
        // One step: the nodes and the edges are added, and undone, together.
        const steps: DataMutation[] = [];
        if (data.nodes.length > 0) {
            steps.push({ kind: "add-nodes", records: data.nodes });
        }

        if (data.edges.length > 0) {
            steps.push({ kind: "add-edges", records: data.edges });
        }

        if (steps.length === 0) {
            return;
        }

        this.applyData({
            op: "batch",
            label: "Set the graph data",
            fact: { code: "data.set", params: {} },
            steps: steps.map((mutation) => ({ op: "data.apply", mutation })),
        }).catch((e: unknown) => {
            // Disposing the graph cancels the step while it is pending; that is teardown, not a
            // failure of the data.
            if (this.#teardown.signal.aborted && isAbort(e)) {
                return;
            }

            graphLogger.error("The graph data could not be set.", asError(e));
            this.eventManager.emitGraphError(this, asError(e), "data-loading", { op: "setData" });
        });
    }

    /**
     * Get a specific node
     * @param nodeId - ID of the node to retrieve
     * @returns The node instance or undefined if not found
     */
    getNode(nodeId: string | number): Node | undefined {
        return this.dataManager.getNode(nodeId);
    }

    /**
     * Get all nodes.
     *
     * On the `"batched"` render path most nodes are drawn from row tables with no `Node` object.
     * The array this returns builds a node's `Node` only when that element is first read, so the
     * call itself, `length` and reading a few elements stay cheap at a million nodes. Walking the
     * whole array (a `for...of`, `map`, spread) builds every `Node`, which a graph of that size may
     * not have the memory for: to enumerate nodes there, walk {@link Graph.getNodeIds} and read
     * {@link Graph.getNode} only for the ones you need.
     * @returns Array of all node instances
     */
    getNodes(): Node[] {
        return dataManagerInternals.nodeList(this.dataManager);
    }

    /**
     * Get the id of every node, building no `Node` object, in the order {@link Graph.getNodes}
     * returns the nodes.
     * @returns The ids.
     * @since 3.40.0
     */
    getNodeIds(): (string | number)[] {
        return [...this.dataManager.nodes.keys()];
    }

    /**
     * Get all edges, in the order the edge pick walks them.
     *
     * On the `"batched"` render path most edges are drawn from row tables with no `Edge` object.
     * As with {@link Graph.getNodes}, the array builds an edge's `Edge` only when that element is
     * first read: the call and `length` stay cheap, and walking the whole array builds every `Edge`.
     * To enumerate the edges of a large graph, walk {@link Graph.getEdgeIds}.
     * @returns Array of all edge instances
     */
    getEdges(): Edge[] {
        return dataManagerInternals.edgeList(this.dataManager);
    }

    /**
     * Get the id of every edge, building no `Edge` object, in the order {@link Graph.getEdges}
     * returns the edges.
     * @returns The ids.
     * @since 3.40.0
     */
    getEdgeIds(): string[] {
        return [...this.dataManager.edges.keys()];
    }

    /**
     * Render method (public for testing)
     */
    render(): void {
        this.scene.render();
    }

    // ===========================================
    // AI Control Methods (Phase 3)
    // ===========================================

    // AI Manager instance (lazy-initialized)
    private aiManager: import("./ai/AiManager").AiManager | null = null;
    /** The assistant's XR hooks, which the class keeps off its public surface. */
    private aiXr: import("./ai/AiManager").AssistantXrHooks | null = null;
    /** Counts `enableAiControl` and `disableAiControl` calls: an enable a later call superseded does nothing. */
    private aiGeneration = 0;
    /**
     * The newest `enableAiControl` until it settles: a conversation opened or started meanwhile
     * waits for it, so the reader's choice is not lost to an assistant still coming up.
     */
    private aiEnabling: Promise<void> = Promise.resolve();

    /**
     * Enable AI-powered natural language control of the graph.
     *
     * `provider: "webllm"` runs a model in the browser: install the optional package
     * `@mlc-ai/web-llm`; the model downloads on the first command.
     * A later `enableAiControl` or `disableAiControl` supersedes one still settling: the earlier
     * call then resolves without changing anything, and the later one decides which assistant is on.
     * @param config - AI configuration including provider and optional API key
     * @returns Promise resolving when AI is ready
     * @throws A `GraphtyError` with `E_MISSING_PACKAGE` when `provider` is `"webllm"` and
     * `@mlc-ai/web-llm` is not installed.
     * @example
     * ```typescript
     * // Enable with mock provider (for testing)
     * await graph.enableAiControl({ provider: 'mock' });
     *
     * // Enable with OpenAI
     * await graph.enableAiControl({
     *   provider: 'openai',
     *   apiKey: 'sk-...'
     * });
     *
     * // Now you can send commands
     * const result = await graph.aiCommand('Show me the graph summary');
     * ```
     */
    async enableAiControl(config: import("./ai/AiManager").AiManagerConfig): Promise<void> {
        const enabling = this.enableAi(config);
        this.aiEnabling = enabling.catch(() => undefined);
        return enabling;
    }

    /**
     * Waits until no `enableAiControl` is coming up, a later one included.
     * @returns When the newest has settled.
     */
    private async aiSettled(): Promise<void> {
        let waited: Promise<void>;
        do {
            waited = this.aiEnabling;
            await waited;
        } while (waited !== this.aiEnabling);
    }

    /**
     * What `enableAiControl` does.
     * @param config - The configuration.
     * @returns When the assistant is up.
     */
    private async enableAi(config: import("./ai/AiManager").AiManagerConfig): Promise<void> {
        const generation = ++this.aiGeneration;
        // A configuration that cannot run rejects before anything is built, and the current
        // assistant stays.
        const { checkAiConfig } = await import("./ai/roles");
        checkAiConfig(config);

        // Dynamically import to avoid loading AI code when not needed
        const { AiManager, assistantXr } = await import("./ai/AiManager");

        // The in-browser provider loads asynchronously, and only when it is picked. Built before
        // the old assistant goes, so a missing package leaves the current one in place.
        let { providerInstance } = config;
        if (!providerInstance && config.provider === "webllm") {
            const { loadWebLlmProvider } = await import("./ai/providers");
            providerInstance = await loadWebLlmProvider(config.model);
        }

        // A later enable or a disable came while this one loaded: that call decides.
        if (generation !== this.aiGeneration) {
            return;
        }

        // Enabling again replaces the assistant: the previous one is disposed, not leaked.
        this.aiManager?.dispose();
        const manager = new AiManager();
        this.aiManager = manager;
        const xr = assistantXr(manager);
        this.aiXr = xr;
        manager.init(this, { ...config, providerInstance });
        // With `history`, the saved conversation is open when this resolves. A call that supersedes
        // this one meanwhile disposes `manager` itself, and leaves its own in place.
        await manager.ready();
        // Enabled inside an immersive session: bind to it now.
        const xrCameraController = (this.scene.metadata as GraphSceneMetadata | null)?.xrCameraController as
            import("./cameras/XRPivotCameraController").XRPivotCameraController | null | undefined;
        if (xrCameraController && this.aiManager === manager) {
            await xr.enter(xrCameraController.getInputHandler(), this.scene, this.graphContext.getConfig().xr?.ai);
        }

        // Speech support read before this assistant existed said "not enabled": say what it is now.
        if (this.aiManager === manager) {
            const support = await manager.getVoiceSupport();
            if (this.aiManager === manager) {
                this.eventManager.emit("ai-voice-support-change", { support });
            }
        }
    }

    /**
     * Disable AI control and clean up resources.
     * @example
     * ```typescript
     * graph.disableAiControl();
     * // AI commands will no longer work
     * ```
     */
    disableAiControl(): void {
        this.aiGeneration++;
        if (this.aiManager) {
            this.aiManager.dispose();
            this.aiManager = null;
            this.aiXr = null;
            void this.getAiVoiceSupport().then((support) => {
                if (this.aiManager === null) {
                    this.eventManager.emit("ai-voice-support-change", { support });
                }
            });
        }
    }

    /**
     * Send a natural language command to the AI controller.
     * @param input - Natural language command (e.g., "switch to circular layout")
     * @returns Promise resolving to command result
     * @example
     * ```typescript
     * // Query graph info
     * const result = await graph.aiCommand('How many nodes are there?');
     * console.log(result.message);
     *
     * // Change layout
     * await graph.aiCommand('Use circular layout');
     *
     * // Switch dimension
     * await graph.aiCommand('Show in 2D');
     * ```
     * @param options - The saved conversation to send it into (with `history` set); an unknown
     *     one resolves `AI_HISTORY_UNAVAILABLE` with `{ reason: "unknown-conversation" }`. `via:
     *     "voice"` records that the reader spoke it (a transcript from `startVoiceInput`).
     */
    async aiCommand(
        input: string,
        options?: import("./ai/AiController").AiCommandOptions,
    ): Promise<import("./ai/AiController").ExecutionResult> {
        if (!this.aiManager) {
            return {
                success: false,
                message: "AI control is not enabled. Call enableAiControl() first.",
                code: "AI_NOT_ENABLED",
                params: {},
            };
        }

        return this.aiManager.execute(input, options);
    }

    /**
     * The assistant's open conversation, as an application draws it: what the reader and the model
     * said, and the calls the model made with their outcomes as codes. Needs `history` in
     * `enableAiControl`; `ai-conversation-changed` says when to read it again.
     * @returns Its snapshot, or null without `history` or before AI is enabled.
     * @since 4.0.0
     */
    getAiConversation(): import("./ai/conversation/snapshot").AiConversationSnapshot | null {
        return this.aiManager?.getConversation() ?? null;
    }

    /**
     * The approval requests waiting on the reader (`ai-approval-requested` asked, nothing ended
     * yet): held in this page, or reopened from the saved conversation after a reload. Read it any
     * time to draw approval cards, whether or not the replayed events were heard.
     * @returns The requests, oldest first; none before AI is enabled.
     * @since 4.0.0
     */
    getPendingAiApprovals(): readonly import("./events").AiApprovalRequest[] {
        return this.aiManager?.getPendingAiApprovals() ?? [];
    }

    /**
     * The questions the model asked the reader and waits on (`ai-question-asked` asked, nothing
     * ended yet): asked in this page, or reopened from the saved conversation after a reload. Read
     * it any time to draw questions, whether or not the replayed events were heard.
     * @returns The questions, oldest first; none before AI is enabled.
     * @since 4.0.0
     */
    getPendingAiQuestions(): readonly import("./events").AiQuestionRequest[] {
        return this.aiManager?.getPendingQuestions() ?? [];
    }

    /**
     * What the assistant can use with its provider and model: web search, reading web pages and
     * in-page code (`AiToolOptions`), each `"available"`, `"unsupported"`,
     * `"results-not-returned"` or `"unknown"`. Synchronous.
     * @returns The capabilities, or null before AI is enabled.
     * @since 4.0.0
     */
    getAiCapabilities(): import("./catalog/ai").AiCapabilities | null {
        return this.aiManager?.getCapabilities() ?? null;
    }

    /**
     * Press (`true`) or release (`false`) talk: while it is held the assistant listens, then sends
     * what was said as a command (`AiManagerConfig.voice`). Without `voice`, or before AI is
     * enabled, a press ends at once with `ai-voice-end` `{ code: "AI_NOT_ENABLED" }`.
     * @param down - True to press, false to release.
     * @param options - How the press behaves (`endOnSilence`).
     * @since 4.0.0
     */
    aiTalk(down: boolean, options?: import("./ai/AiManager").AiTalkOptions): void {
        if (this.aiManager) {
            this.aiManager.talk(down, options);
        } else if (down) {
            this.eventManager.emit("ai-voice-end", { reason: "error", code: "AI_NOT_ENABLED", params: {} });
        }
    }

    /**
     * Whether talk is on: pressed with `aiTalk(true)` (or toggled on) and still listening.
     * @returns False once talk is released, even while what was heard is still being transcribed.
     * @since 4.0.0
     */
    isAiTalking(): boolean {
        return this.aiManager?.isTalking() ?? false;
    }

    /**
     * Stop speaking an answer at once (`ai-speech-end` `{ code: "AI_CANCELED" }`).
     * @since 4.0.0
     */
    stopAiSpeech(): void {
        this.aiManager?.stopSpeech();
    }

    /**
     * End a live conversation (`voice.mode: "live"`): its connection closes, a held press ends with
     * `AI_CANCELED`, and the next press opens another. Does nothing when none is open.
     * @since 4.0.0
     */
    endAiLive(): void {
        this.aiManager?.endLive();
    }

    /**
     * How speech would be carried in each direction now: the path, whether it is ready, why not,
     * and where the audio goes. May start the browser's recognition once to find out.
     * @returns Both directions; unavailable with `AI_NOT_ENABLED` without `voice`.
     * @since 4.0.0
     */
    async getAiVoiceSupport(): Promise<import("./ai/AiManager").AiVoiceSupport> {
        if (this.aiManager) {
            return this.aiManager.getVoiceSupport();
        }

        // Built here rather than imported, so the assistant's chunk stays unloaded until enabled.
        const none = {
            path: "none",
            status: "unavailable",
            code: "AI_NOT_ENABLED",
            params: {},
            destination: "none",
        } as const;
        return { input: none, output: none };
    }

    /**
     * The assistant's saved conversations, newest first: this element's scope, or every scope.
     * @param options - Which.
     * @param options.allKeys - True for every scope's.
     * @returns Their summaries; none without `history`.
     * @since 4.0.0
     */
    async listAiConversations(options?: {
        readonly allKeys?: boolean;
    }): Promise<readonly import("./ai/conversation/snapshot").AiConversationSummary[]> {
        return (await this.aiManager?.listConversations(options)) ?? [];
    }

    /**
     * Make a saved conversation the open one; the next `aiCommand` continues it.
     * @param id - Its id.
     * @returns Its snapshot, or null when there is none.
     * @since 4.0.0
     */
    async openAiConversation(id: string): Promise<import("./ai/conversation/snapshot").AiConversationSnapshot | null> {
        await this.aiSettled();
        return (await this.aiManager?.openConversation(id)) ?? null;
    }

    /**
     * Start a new conversation; the open one stays saved and listed.
     * @returns Its snapshot, or null without `history`.
     * @since 4.0.0
     */
    async newAiConversation(): Promise<import("./ai/conversation/snapshot").AiConversationSnapshot | null> {
        await this.aiSettled();
        return (await this.aiManager?.newConversation()) ?? null;
    }

    /**
     * Delete a saved conversation; deleting the open one starts a new one.
     * @param id - Its id.
     * @since 4.0.0
     */
    async deleteAiConversation(id: string): Promise<void> {
        await this.aiManager?.deleteConversation(id);
    }

    /**
     * Name a saved conversation, or clear its name so it is known by its first words again.
     * @param id - Its id.
     * @param name - The name, trimmed; null or "" clears it.
     */
    async renameAiConversation(id: string, name: string | null): Promise<void> {
        await this.aiManager?.renameConversation(id, name);
    }

    /**
     * Delete every saved conversation, of every scope: for a shared headset's or kiosk's "end session".
     * Works with no assistant enabled too: it then clears the browser's store.
     * @param options - Which store, with no assistant open on one.
     * @param options.database - The IndexedDB database `history.database` named; `graphty-ai` when absent.
     * @since 4.0.0
     */
    async clearAiHistory(options: { readonly database?: string } = {}): Promise<void> {
        const manager = this.aiManager;
        if (manager !== null && manager.getConversation() !== null) {
            await manager.clearHistory();
            return;
        }

        const { openConversationStore } = await import("./ai/conversation/Conversation");
        const { store } = await openConversationStore({ store: "browser", ...options });
        await store.clear();
        store.close();
    }

    /**
     * A saved conversation as JSON, in the published `graphty-ai-conversation` format (version 1).
     * @param id - Its id.
     * @returns The JSON text, or null when there is none.
     * @since 4.0.0
     */
    async exportAiConversation(id: string): Promise<string | null> {
        return (await this.aiManager?.exportConversation(id)) ?? null;
    }

    /**
     * Get the current AI status synchronously.
     * @returns Current AI status or null if AI is not enabled
     * @example
     * ```typescript
     * const status = graph.getAiStatus();
     * if (status?.state === 'executing') {
     *   console.log('AI is processing a command...');
     * }
     * ```
     */
    getAiStatus(): import("./ai/AiStatus").AiStatus | null {
        return this.aiManager?.getStatus() ?? null;
    }

    /**
     * Subscribe to AI status changes.
     * @param callback - Function called when status changes
     * @returns Unsubscribe function
     * @example
     * ```typescript
     * const unsubscribe = graph.onAiStatusChange((status) => {
     *   console.log('AI state:', status.state);
     *   if (status.streamedText) {
     *     console.log('Response:', status.streamedText);
     *   }
     * });
     *
     * // Later: stop listening
     * unsubscribe();
     * ```
     */
    onAiStatusChange(callback: import("./ai/AiStatus").StatusChangeCallback): () => void {
        if (!this.aiManager) {
            // Return no-op unsubscribe if AI not enabled
            return (): void => undefined;
        }

        return this.aiManager.onStatusChange(callback);
    }

    /**
     * Cancel any in-progress AI command.
     * @example
     * ```typescript
     * // Start a long-running command
     * const promise = graph.aiCommand('complex query');
     *
     * // Cancel it
     * graph.cancelAiCommand();
     * ```
     */
    cancelAiCommand(): void {
        this.aiManager?.cancel();
    }

    /**
     * Answer a request the assistant made for the reader's approval (`ai-approval-requested`): a
     * change it held because it was large, slow, replaced the graph, could not be undone, fetched a
     * URL the reader did not give, or the `approvals` policy asked. The message that made it
     * continues: approve runs the held calls (with any `calls[].arguments` the reader edited) as
     * one more step of the message; deny drops them; either way the model hears the decision and
     * answers. A new message, `cancelAiCommand()` or an undo of the message ends the request
     * instead (`ai-pending-resolved`).
     * @param id - The request's id, from the event.
     * @param answer - The reader's answer: `{ approve }`, and optionally `calls` with edited arguments.
     * @returns The message's final result, which `ai-command-complete` also carries:
     *     `AI_COMPLETED`, `AI_APPROVAL_DENIED` or `AI_APPROVAL_STALE` with the model's answer,
     *     `AI_CONFIRMATION_NEEDED` with a new request when another limit holds the calls again, or
     *     `AI_NOT_ENABLED`. An answer given while its message is still running waits for it.
     * @since 4.0.0
     */
    async resolveAiApproval(
        id: string,
        answer: import("./ai/AiController").AiApprovalAnswer,
    ): Promise<import("./ai/AiController").ExecutionResult> {
        if (!this.aiManager) {
            return { success: false, message: "", code: "AI_NOT_ENABLED", params: {} };
        }

        return this.aiManager.resolveAiApproval(id, answer);
    }

    /**
     * Answer a question the model asked the reader (`ai-question-asked`, with `questions: true`).
     * The message that asked continues: the answer is its question's result, and the model goes
     * on. A new message, `cancelAiCommand()` or an undo of the message ends the question instead
     * (`ai-pending-resolved`).
     * @param id - The question's id, from the event.
     * @param answer - One of its choices, by value; or several, for a question that takes several.
     * @param options - How it was given: `typed` lets a text the reader wrote, outside the choices,
     *     go to the model as written.
     * @returns The message's final result, which `ai-command-complete` also carries;
     *     `AI_ANSWER_INVALID` when the answer is not among the choices (the question stays open);
     *     `AI_APPROVAL_STALE` when the question is no longer open; or `AI_NOT_ENABLED`.
     * @since 4.0.0
     */
    async answerAiQuestion(
        id: string,
        answer: string | readonly string[],
        options?: import("./ai/AiController").AiAnswerOptions,
    ): Promise<import("./ai/AiController").ExecutionResult> {
        if (!this.aiManager) {
            return { success: false, message: "", code: "AI_NOT_ENABLED", params: {} };
        }

        return this.aiManager.answerQuestion(id, answer, options);
    }

    /**
     * Get the AI manager for advanced configuration.
     * Returns null if AI is not enabled.
     * @returns The AI manager or null
     * @example
     * ```typescript
     * const manager = graph.getAiManager();
     * if (manager) {
     *   // Register custom command
     *   manager.registerCommand(myCustomCommand);
     * }
     * ```
     */
    getAiManager(): import("./ai/AiManager").AiManager | null {
        return this.aiManager;
    }

    /**
     * Check if AI control is currently enabled.
     * @returns True if AI is enabled
     */
    isAiEnabled(): boolean {
        return this.aiManager !== null;
    }

    /**
     * Retry the last AI command.
     * Useful for retrying after transient errors.
     * @returns Promise resolving to command result
     * @throws Error if AI not enabled or no previous command
     * @example
     * ```typescript
     * // After a failed command
     * try {
     *   const result = await graph.retryLastAiCommand();
     *   console.log('Retry succeeded:', result);
     * } catch (error) {
     *   console.error('Retry failed:', error);
     * }
     * ```
     */
    retryLastAiCommand(): Promise<import("./ai/AiController").ExecutionResult> {
        if (!this.aiManager) {
            return Promise.reject(new Error("AI not enabled. Call enableAiControl() first."));
        }

        return this.aiManager.retry();
    }

    /**
     * Get the API key manager for configuring keys before enabling AI.
     * Returns null if AI has never been enabled.
     * @returns The API key manager or null
     * @example
     * ```typescript
     * const keyManager = graph.getApiKeyManager();
     * if (keyManager) {
     *   const providers = keyManager.getConfiguredProviders();
     *   console.log('Configured providers:', providers);
     * }
     * ```
     */
    getApiKeyManager(): ApiKeyManager | null {
        return this.aiManager?.getApiKeyManager() ?? null;
    }

    /**
     * Forget the reader's API keys, from memory and from both storages, whether or not an assistant
     * is enabled: for a "clear my data" page. An assistant already running keeps the key its provider
     * was given until `disableAiControl`.
     * @param options - Which keys.
     * @param options.provider - One provider's key; every provider's when absent.
     * @param options.prefix - `keyPersistence.prefix`, with no assistant enabled.
     */
    async forgetAiKeys(
        options: { readonly provider?: import("./ai/providers").ProviderType; readonly prefix?: string } = {},
    ): Promise<void> {
        const { provider, prefix } = options;
        const keys =
            this.getApiKeyManager() ?? (await Graph.createApiKeyManager(prefix === undefined ? {} : { prefix }));
        await (provider === undefined ? keys.forgetKeys() : keys.forgetKey(provider));
    }

    /**
     * Create a standalone ApiKeyManager for key management without enabling AI.
     * Useful for settings UIs that configure keys before AI activation.
     *
     * Asynchronous for two reasons. The key store lives behind the `./ai` entry point, so this
     * method imports it dynamically rather than making it a static import of `Graph`, which the
     * root entry point pulls in for every consumer who draws a graph. And the store restores keys
     * an earlier page saved with Web Crypto, which is asynchronous: the returned manager has
     * finished that restore.
     *
     * A consumer who wants it synchronously imports `ApiKeyManager` from
     * `@graphty/graphty-element/ai`, constructs it, and awaits `ready()` before reading keys.
     *
     * Keys saved without an `encryptionKey` are only obscured, not encrypted: anyone with access
     * to the page or the browser profile can read them. Use `enablePersistenceWithPassphrase` with
     * a passphrase the reader types.
     * @param options - Where persisted keys live
     * @returns A new ApiKeyManager instance
     * @example
     * ```typescript
     * // In a settings UI component
     * const keyManager = await Graph.createApiKeyManager();
     * await keyManager.enablePersistence({
     *   encryptionKey: userSecret,
     *   storage: 'localStorage',
     * });
     * keyManager.setKey('openai', apiKey);
     * ```
     */
    static async createApiKeyManager(options?: import("./ai/keys").ApiKeyManagerOptions): Promise<ApiKeyManager> {
        const { ApiKeyManager: KeyManager } = await import("./ai/keys");
        const manager = new KeyManager(options);
        await manager.ready();
        return manager;
    }

    // ===========================================
    // Voice Input Methods (Phase 6)
    // ===========================================

    // Voice input adapter instance (lazy-initialized)
    private voiceAdapter: VoiceInputAdapter | null = null;
    // Removes the running session's `onTranscript`, so it never hears a later session.
    private voiceTranscriptOff: (() => void) | null = null;

    /**
     * Get the voice input adapter.
     * Creates the adapter on first use.
     * @returns The voice input adapter
     * @example
     * ```typescript
     * const adapter = graph.getVoiceAdapter();
     * if (adapter.isSupported) {
     *   adapter.start({ continuous: true });
     * }
     * ```
     */
    getVoiceAdapter(): VoiceInputAdapter {
        if (!this.voiceAdapter) {
            const adapter = new VoiceInputAdapter();

            // Registered once, with the adapter, so every voice session reaches `addListener`
            // and the DOM however it was started.
            adapter.onActiveChange((active, reason) => {
                if (active) {
                    this.eventManager.emit("ai-voice-start", {});
                } else {
                    this.voiceTranscriptOff?.();
                    this.voiceTranscriptOff = null;
                    this.eventManager.emit("ai-voice-end", { reason });
                }
            });
            adapter.onInput((transcript, isFinal) => {
                this.eventManager.emit("ai-voice-transcript", { transcript, isFinal });
            });

            this.voiceAdapter = adapter;
        }

        return this.voiceAdapter;
    }

    /**
     * Start voice input and execute commands.
     * @param options - Voice input options
     * @param options.continuous - Whether to continuously listen for input
     * @param options.interimResults - Whether to return interim transcription results
     * @param options.language - BCP 47 language tag (e.g., "en-US", "fr-FR"); without one the
     *   browser recognizes the page's language (`<html lang>`)
     * @param options.onTranscript - Callback for this session's transcription events; it is not
     *   called again once the session ends or another starts
     * @param options.onStart - Callback when voice input starts
     * @returns True if voice input started successfully
     * @example
     * ```typescript
     * graph.startVoiceInput({
     *   continuous: true,
     *   interimResults: true,
     *   onTranscript: (text, isFinal) => {
     *     console.log('Transcript:', text, isFinal ? '(final)' : '(interim)');
     *     if (isFinal) {
     *       graph.aiCommand(text, { via: "voice" });
     *     }
     *   },
     * });
     * ```
     */
    startVoiceInput(options?: {
        continuous?: boolean;
        interimResults?: boolean;
        language?: string;
        onTranscript?: (text: string, isFinal: boolean) => void;
        onStart?: (started: boolean, error?: string) => void;
    }): boolean {
        const adapter = this.getVoiceAdapter();

        if (!adapter.isSupported) {
            graphLogger.warn("Voice input is not supported in this browser");
            return false;
        }

        // Register start callback if provided
        if (options?.onStart) {
            adapter.onStart(options.onStart);
        }

        // Start listening
        adapter.start({
            continuous: options?.continuous ?? false,
            interimResults: options?.interimResults ?? true,
            language: options?.language,
        });

        // Registered after `start`, which ends the previous session (and removes its callback) first.
        // This session's callback is removed when it ends.
        this.voiceTranscriptOff?.();
        this.voiceTranscriptOff = options?.onTranscript ? adapter.onInput(options.onTranscript) : null;

        // Return true because permission is being requested
        // Actual start/failure will be notified via onStart callback
        return true;
    }

    /**
     * Stop voice input.
     * @example
     * ```typescript
     * graph.stopVoiceInput();
     * ```
     */
    stopVoiceInput(): void {
        this.voiceAdapter?.stop();
    }

    /**
     * Check if voice input is currently active.
     * @returns True if voice input is active
     */
    isVoiceActive(): boolean {
        return this.voiceAdapter?.isActive ?? false;
    }

    // ===========================================
    // XR (VR/AR) Methods
    // ===========================================

    /**
     * Initialize XR (VR/AR) when `xr.enabled` is set (it is off by default): the session manager,
     * and the canvas buttons unless `xr.ui.enabled` is false. Nothing Babylon-side is allocated
     * until a session is entered, and the browser is asked which modes it supports once, after the
     * first frame.
     */
    private initializeXR(): void {
        const xrConfig = this.xrConfig();
        if (xrConfig.enabled) {
            this.xrSessionManager = new XRSessionManager(this.scene, this.xrSessionConfig());
        }

        this.#unwatchXrButtons ??= this.xrAvailability.onChange(() => {
            this.drawXRButtons();
        });
        this.drawXRButtons();
        // Off, XR asks the browser nothing: both modes already read "disabled".
        if (this.xrConfig().enabled) {
            this.scene.onAfterRenderObservable.addOnce(() => {
                void this.xrAvailability.probe();
            });
        }
    }

    /**
     * Draw the canvas XR buttons (`xr.ui.enabled`, with XR on) from the current availability, once
     * the browser has answered.
     */
    private drawXRButtons(): void {
        this.xrUIManager?.dispose();
        this.xrUIManager = null;
        const { enabled, ui } = this.xrConfig();
        const { reasons, vr, ar } = this.xrAvailability.capability;
        if (!enabled || !ui.enabled || reasons.vr === "probing" || reasons.ar === "probing") {
            return;
        }

        this.xrUIManager = new XRUIManager(this.element as HTMLElement, vr, ar, ui);
        this.xrUIManager.onEnterXR = (mode) => {
            // Failures are reported as `graph-error` (context "xr") by the op itself.
            this.session
                .execute({ op: "view.immersive", mode: mode === "immersive-vr" ? "vr" : "ar" })
                .catch((error: unknown) => {
                    graphLogger.error("Failed to enter XR mode", asError(error));
                });
        };
    }

    /**
     * What the XR session manager starts sessions with, from the configuration in force.
     * @returns The session manager's configuration.
     */
    private xrSessionConfig(): ConstructorParameters<typeof XRSessionManager>[1] {
        const { vr, ar, input } = this.xrConfig();
        return {
            vr,
            ar,
            handTracking: input.handTracking,
            nearInteraction: input.nearInteraction,
            // The headset can end the session itself; the view then leaves VR or AR as it would
            // for `view.immersive` with `null` (`xrSessionEnded`).
            onSessionEnded: ({ mode, cause }) => {
                this.xrSessionEnded(mode === "immersive-vr" ? "vr" : "ar", cause);
            },
            onFrameError: (error) => {
                this.eventManager.emitGraphError(this, error, "xr", error.details);
            },
        };
    }

    /** Rebuild the XR session manager and buttons from a changed configuration. */
    private async reinitializeXR(): Promise<void> {
        if (this.viewSettings.graph.immersive !== undefined) {
            await this.setImmersive(null);
        }

        this.xrSessionManager?.dispose();
        this.xrSessionManager = null;
        this.initializeXR();
        this.xrAvailability.changed();
    }

    /**
     * A session the XR session manager started has ended. One the headset or browser ended leaves
     * the graph still in VR or AR, so it is left the way `setViewMode("3d")` leaves it, which also
     * lets the next `setViewMode("vr")` start a new session. Either way, `xr-session-ended` says so
     * once the graph is back in 3D.
     * @param mode - The kind of session that ended
     * @param cause - `"exit"` when the element left it, `"device"` otherwise
     */
    private xrSessionEnded(mode: "vr" | "ar", cause: XRSessionEndCause): void {
        const emit = (): void => {
            this.eventManager.emit("xr-session-ended", { mode, cause } satisfies Omit<XRSessionEndedEvent, "type">);
        };
        if (cause === "exit") {
            emit();
            return;
        }

        // The XR camera controller stops now, not when the queue reaches the command below: the
        // session it reads from is gone. Its cleanup runs before exitXR's first await.
        void this.exitXR();
        dispatcherOf(this.session)
            .dispatch({ op: "view.immersive", mode: null })
            .catch((error: unknown) => {
                graphLogger.warn("Failed to leave XR after the device ended the session", { error });
            })
            .finally(emit);
    }

    /**
     * Enter XR mode (VR or AR)
     * @param mode - The XR mode to enter ('immersive-vr' or 'immersive-ar')
     * @throws A `GraphtyError`: `E_UNSUPPORTED` when XR is off or the browser has no WebXR,
     *     `E_XR_SESSION_FAILED` when the session cannot start. Nothing is left running.
     */
    public async enterXR(mode: "immersive-vr" | "immersive-ar"): Promise<void> {
        if (!this.xrSessionManager) {
            throw new GraphtyError({
                code: "E_UNSUPPORTED",
                message: "XR is off for this graph (xr.enabled).",
                source: "view",
                details: { mode: immersiveOf(mode), reason: "xr-disabled" },
            });
        }

        // Inside the click that entered, before anything waits: a headset asks for the microphone
        // and lets speech start only from a click.
        this.aiXr?.prime();
        const previousCamera = this.camera.getActiveController()?.camera;

        if (mode === "immersive-vr") {
            await this.xrSessionManager.enterVR(previousCamera ?? undefined);
        } else {
            await this.xrSessionManager.enterAR(previousCamera ?? undefined);
        }
        this.immersiveSince = `${mode === "immersive-vr" ? "vr" : "ar"}:${new Date().toISOString()}`;
        try {
            await this.bindXRSession();
        } catch (error) {
            // The session started but cannot be driven: end it rather than leave it running.
            await this.exitXR().catch((exitError: unknown) => {
                graphLogger.warn("Could not end the XR session that failed to start", { error: exitError });
            });
            throw GraphtyError.wrap(error, {
                code: "E_XR_SESSION_FAILED",
                source: "view",
                recoverable: true,
                details: { mode: immersiveOf(mode) },
            });
        }
    }

    /**
     * Drive the session just entered: the XR camera controller, its per-frame update, and the
     * assistant's controls.
     */
    private async bindXRSession(): Promise<void> {
        const xrHelper = this.xrSessionManager?.getXRHelper();
        if (!xrHelper) {
            throw new Error("XR helper not available after session creation");
        }

        // Store XR helper in scene metadata for isXRMode() detection
        this.scene.metadata ??= {};
        (this.scene.metadata as GraphSceneMetadata).xrHelper = xrHelper;

        // Create XR pivot camera controller (handles input via pivot-based system)
        const { XRPivotCameraController } = await import("./cameras/XRPivotCameraController");
        const xrCameraController = new XRPivotCameraController(this.scene, xrHelper);

        // Note: XRPivotCameraController automatically enables input when XR state changes
        // We just need to call update() every frame for input processing

        // Hook into render loop to update XR input
        // First of the frame's observers, so every pass reads where the camera stands this frame.
        const xrUpdateObserver = this.scene.onBeforeRenderObservable.add(
            () => {
                xrCameraController.update();
            },
            undefined,
            true,
        );

        // Store for cleanup
        (this.scene.metadata as GraphSceneMetadata).xrCameraController = xrCameraController;
        (this.scene.metadata as GraphSceneMetadata).xrUpdateObserver = xrUpdateObserver;

        // The assistant's talk, approve and deny buttons, pointing and cards (`xr.ai`).
        await this.aiXr
            ?.enter(xrCameraController.getInputHandler(), this.scene, this.graphContext.getConfig().xr?.ai)
            .catch((error: unknown) => {
                // The session runs on without the assistant's controls.
                graphLogger.warn("The assistant could not bind to the XR session", { error });
            });
        await this.drawXRMenu();
        this.xrAvailability.changed();
    }

    /**
     * Draw the in-headset menu (`xr.menu`) where the reader is now, or take it down when it has no
     * items or no session is running. Pressing an item emits `xr-menu-select`.
     */
    private async drawXRMenu(): Promise<void> {
        const items = this.xrConfig().menu ?? [];
        const inSession = (): boolean => Boolean((this.scene.metadata as GraphSceneMetadata | null)?.xrHelper);
        if (items.length === 0 || !inSession()) {
            this.xrMenu?.dispose();
            this.xrMenu = null;
            return;
        }

        const { menuCards, MENU_HEIGHT, MENU_SIDE, XrCardStack } = await import("./xr/menu");
        // The session can end while the module loads.
        if (!inSession()) {
            return;
        }

        this.xrMenu ??= new XrCardStack(this.scene, "graphty-xr-menu", MENU_HEIGHT, MENU_SIDE);
        this.xrMenu.show(
            menuCards(items, (id) => {
                this.eventManager.emit("xr-menu-select", { id } satisfies Omit<XRMenuSelectEvent, "type">);
            }),
        );
    }

    /**
     * Exit XR mode and return to previous camera
     */
    public async exitXR(): Promise<void> {
        if (!this.xrSessionManager) {
            return;
        }

        this.immersiveSince = null;
        // Leaving XR closes a held microphone without sending, and stops speech.
        this.aiXr?.leave();
        this.xrMenu?.dispose();
        this.xrMenu = null;

        // Clean up XR camera controller
        const metadata = this.scene.metadata as {
            xrCameraController?: import("./cameras/XRPivotCameraController").XRPivotCameraController | null;
        } | null;
        if (metadata?.xrCameraController) {
            metadata.xrCameraController.dispose();
            metadata.xrCameraController = null;
        }

        // Remove render loop observer
        const xrUpdateObserver = (this.scene.metadata as GraphSceneMetadata | null)?.xrUpdateObserver;
        if (xrUpdateObserver) {
            this.scene.onBeforeRenderObservable.remove(xrUpdateObserver);
            (this.scene.metadata as GraphSceneMetadata).xrUpdateObserver = null;
        }

        // Clear XR helper from metadata
        if ((this.scene.metadata as GraphSceneMetadata | null)?.xrHelper) {
            (this.scene.metadata as GraphSceneMetadata).xrHelper = null;
        }

        try {
            await this.xrSessionManager.exitXR();
        } finally {
            this.xrAvailability.changed();
        }
    }

    /**
     * Draw the annotations a graph value holds (see `ANNOTATIONS_VALUE`), into the current scene.
     * @param value - The graph value.
     */
    private drawAnnotations(value: unknown): void {
        if (this.#annotations?.scene !== this.scene) {
            // a picture that arrives after the frame was called final has to be drawn, on demand too
            this.#annotations = new AnnotationMeshes(
                this.scene,
                () => {
                    this.updateManager.pending.changed();
                    this.renderManager.requestFrame();
                },
                () => this.dataManager.nodes.values(),
            );
        }

        this.#annotations.update(value);
    }

    /**
     * Dispose all graph resources including voice, AI, XR, and Babylon.js components.
     */
    dispose(): void {
        transitionsOf(this.layoutManager)?.dispose();

        // Clean up voice adapter if created
        this.voiceAdapter?.dispose();
        this.voiceAdapter = null;

        // Clean up AI manager if enabled
        this.disableAiControl();

        this.shutdown();
    }
}

/**
 * Whether a recording's `tour` is the older form: view names, with `duration` split evenly.
 * @param tour - The option.
 * @returns True for a non-empty array of names.
 */
function isNameList(tour: TourInput | readonly string[]): tour is readonly string[] {
    return Array.isArray(tour) && tour.length > 0 && tour.every((stop) => typeof stop === "string");
}

/**
 * Check a recording's options and find the tour it records.
 * @param options - The recording's options.
 * @returns The tour, with the older form of names turned into stops, or null for a still recording.
 * @throws `E_BAD_COMMAND` for conflicting or missing options or an empty tour.
 */
function recordingTour(options: import("./video/VideoCapture.js").AnimationOptions): TourInput | null {
    const refuse = (details: Record<string, unknown>): GraphtyError =>
        new GraphtyError({
            code: "E_BAD_COMMAND",
            message: `the recording's options cannot be used: ${String(details.reason)}`,
            source: "view",
            details,
        });
    // eslint-disable-next-line @typescript-eslint/no-deprecated -- the older spelling is still honored
    const { tour, cameraPath, cameraMode, duration } = options;
    if (tour !== undefined && cameraPath !== undefined) {
        throw refuse({ reason: "conflict", options: ["tour", "cameraPath"] });
    }

    const path = tour ?? cameraPath;
    if (path === undefined) {
        if (cameraMode === "animated") {
            throw refuse({ reason: "missing-option", option: "tour" });
        }
        if (duration === undefined) {
            throw refuse({ reason: "missing-option", option: "duration" });
        }
        return null;
    }

    if (cameraMode === "stationary") {
        throw refuse({ reason: "conflict", options: [tour === undefined ? "cameraPath" : "tour", "cameraMode"] });
    }
    if (Array.isArray(path) && path.length === 0) {
        throw refuse({ reason: "no-stops" });
    }
    if (!isNameList(path)) {
        return path as TourInput;
    }

    // The older form: the names visited in order, the duration split evenly between the legs.
    if (duration === undefined) {
        throw refuse({ reason: "missing-option", option: "duration" });
    }
    const leg = path.length > 1 ? duration / (path.length - 1) : 0;
    return path.map((view, index) => ({ view, duration: index === 0 ? 0 : leg }));
}

/** A playing tour; `Graph.#finishTour` ends it, once. */
interface TourHandle {
    /** The saved tour's name, or null for one given inline. */
    readonly name: string | null;
    /** How many stops it has. */
    readonly stops: number;
    /** The stop it is at; before it flies, the stop it starts from. */
    stop: number;
    /** Played by `playTour`, so a reload can play it on; a recording's tour is not. */
    played: boolean;
    ended: boolean;
    reason: TourEndReason | undefined;
    /** Ends the hold the tour waits in, at once. */
    wake: (() => void) | undefined;
    /** Told how the tour ended, once: a recording fails when its tour ends early. */
    onEnd: ((reason: TourEndReason) => void) | undefined;
    /** Puts the element's framing and the camera's placement back as before the tour. */
    readonly restore: () => void;
    /** Stops holding auto-rotate and the selection glide, and stops listening for a press. */
    readonly release: () => void;
}

/** A tour checked and resolved, ready to fly. */
interface FlownTour {
    readonly name: string | null;
    readonly easing: EasingName | undefined;
    readonly plan: TourPlan;
    /** The camera state each stop flies to, or null for a pause. */
    readonly states: readonly (import("./screenshot/types.js").CameraState | null)[];
    /** The saved view each stop flies to, or undefined for a stop given as a camera state or a pause. */
    readonly views: readonly (string | undefined)[];
}

/**
 * Why a saved view cannot be applied in a drawing mode: a following view works where the camera
 * view it follows works, a fixed one where its camera state fits.
 * @param name - The saved view's name.
 * @param saved - The saved view.
 * @param mode - The drawing mode.
 * @returns Null when it can be applied; else the coded fact.
 */
function savedViewProblem(name: string, saved: SavedView, mode: "2d" | "3d"): CodedFact | null {
    if (saved.follows !== undefined) {
        const followed = cameraViewModes(saved.follows);
        if (followed === undefined) {
            return { code: "E_UNKNOWN_CAMERA", params: { name: saved.follows } };
        }
        return followed.includes(mode)
            ? null
            : { code: "E_UNSUPPORTED", params: { reason: "mode", name, modes: [...followed], mode } };
    }

    const problem = stateProblem(saved.camera ?? {}, mode, { name });
    return problem === null ? null : { code: "E_UNSUPPORTED", params: problem };
}

/**
 * The error a tour is refused with, for a problem its plan reports.
 * @param problem - The plan's problem.
 * @returns The error, whose `details` are the problem's params.
 */
function tourRefusal(problem: CodedFact): GraphtyError {
    if (problem.code === "E_UNSUPPORTED") {
        return cameraRefusal(problem.params);
    }

    return new GraphtyError({
        code: problem.code as GraphtyErrorCode,
        message: `the tour cannot be played: ${problem.code}`,
        source: "view",
        details: { ...problem.params },
    });
}

/**
 * Babylon's order for blended meshes -- alpha index, then back to front -- but with a selection halo's source placed
 * where its halos are. A halo is an instance of a source mesh parked out of view (`MeshCache`), and Babylon sorts a
 * source drawn through its instances by the source's own bounds: every halo source sat at one distance, so translucent
 * halos blended in the order they happened to be built, and the same selection drew differently after its layers were
 * removed and added again (#10745). A halo source is placed at its farthest shown halo, so it is drawn back to front
 * with the rest; a source's halos are still drawn together, in one call.
 * @param scene - The scene, whose render id stamps each distance for its frame.
 * @returns The comparison.
 */
function transparentOrder(scene: Scene): (a: SubMesh, b: SubMesh) => number {
    const placed = new WeakMap<SubMesh, { renderId: number; distance: number }>();
    const distanceOf = (subMesh: SubMesh): number => {
        const mesh = subMesh.getMesh();
        if (!mesh.name.startsWith(SELECTION_HALO_MESH) || mesh.isAnInstance) {
            return subMesh._distanceToCamera;
        }

        const renderId = scene.getRenderId();
        const known = placed.get(subMesh);
        if (known?.renderId === renderId) {
            return known.distance;
        }

        const eye = scene.activeCamera?.globalPosition ?? Vector3.ZeroReadOnly;
        let distance = -1;
        for (const halo of (mesh as Mesh).instances) {
            if (halo.isEnabled() && halo.isVisible) {
                distance = Math.max(distance, Vector3.Distance(halo.getBoundingInfo().boundingSphere.centerWorld, eye));
            }
        }

        distance = distance < 0 ? subMesh._distanceToCamera : distance;
        placed.set(subMesh, { renderId, distance });
        return distance;
    };
    return (a, b) => a._alphaIndex - b._alphaIndex || distanceOf(b) - distanceOf(a);
}

/**
 * A size threshold as given, checked.
 * @param value - A count, or undefined for none.
 * @returns The value.
 * @throws An Error when it is not a number of at least 0.
 */
function sizeThreshold(value: number | undefined): number | undefined {
    if (value !== undefined && (typeof value !== "number" || Number.isNaN(value) || value < 0)) {
        throw new Error(`a size threshold is a number of at least 0, not ${String(value)}`);
    }

    return value;
}

/**
 * Whether two lists of values are the same values, each the same object or number.
 * @param a - One list.
 * @param b - The other.
 * @returns True when they are.
 */
function sameState(a: readonly unknown[], b: readonly unknown[]): boolean {
    return a.length === b.length && a.every((value, at) => Object.is(value, b[at]));
}
