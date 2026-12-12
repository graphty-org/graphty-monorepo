/**
 * @file `@graphty/graphty-element`: the ordinary consumer's entry point.
 *
 * ```js
 * import "@graphty/graphty-element";
 * ```
 *
 * Importing this module defines the `<graphty-element>` custom element and registers the
 * built-in layouts, data sources and algorithms. That side effect is deliberate: every web
 * component package defines its tag on the default import, and a stranger's one-line script tag
 * depends on it.
 *
 * It also means this entry point carries the renderer, so it needs a DOM and a 3D engine. The
 * parts of the package that do not are published separately, and a consumer that wants a color
 * ramp, a palette, an options list or a plugin base class should import one of those instead of
 * this:
 *
 * - `@graphty/graphty-element/schema` -- palettes, shapes, style defaults, the style document
 *   vocabulary and the color helpers, the color-vision simulators among them.
 * - `@graphty/graphty-element/catalog` -- the algorithms, layouts, formats, palettes and scales
 *   the element offers, as plain JSON descriptors.
 * - `@graphty/graphty-element/extend` -- the registration surface for a plugin.
 * - `@graphty/graphty-element/format` -- the vocabulary for reading a graph snapshot.
 * - `@graphty/graphty-element/session` -- the headless model.
 * - `@graphty/graphty-element/logging` -- the logger, the levels, the record, the destinations
 *   the element ships and `lazy`.
 * - `@graphty/graphty-element/ai` -- the natural-language layer and its optional peers.
 * - `@graphty/graphty-element/webgpu` -- optional: registers GPU acceleration statically. This
 *   entry finds an installed `@graphty/webgpu-graph-algorithms` by itself, the first time the
 *   element probes for acceleration.
 *
 * Each of the first six resolves in Node with no renderer anywhere in its import graph.
 *
 * TWO GROUPS OF NAMES USED TO BE HERE AND ARE NOT ANY MORE, because each was published from two
 * addresses at once and a consumer reading two import lines for one symbol has no way to tell
 * they are the same object. The logging vocabulary is at `/logging`. The seven color-vision
 * simulators are at `/schema`, beside the palettes they exist to check. Reaching either through
 * this file cost a 3D engine for code that never draws anything.
 */

// IMPORTANT: Import graphty-element as a side-effect to ensure the @customElement decorator runs
// and registers the <graphty-element> custom element. This prevents tree-shaking from removing
// the custom element registration when consumers do `import "@graphty/graphty-element";`
import "./src/graphty-element";
// Registers the lazy WebGPU loader: an installed @graphty/webgpu-graph-algorithms is used with no
// consumer code. Nothing is imported until the element first probes for acceleration.
import "./src/acceleration/autoload";

// =============================================================================
// Core classes
// =============================================================================
export type { AccessibleAnnouncement, AccessibleGraphFacts, AccessibleSelection } from "./src/a11y/ScreenReader";
export { Edge, type EdgeCapEnd } from "./src/Edge";
// what `Edge.mesh` is for a line drawn as pattern elements, so a consumer can narrow it (issue #7127)
export type { GraphOverview, OverviewOptions, OverviewRect } from "./src/camera/overview";
export type { FileLoadOptions, NodeScreenPosition, StableFrameOptions } from "./src/Graph";
export { Graph } from "./src/Graph";
export type {
    GraphtyCapabilitiesChangeDetail,
    GraphtyElementEventMap,
    GraphtyHistoryChangeDetail,
    GraphtyModelChangeDetail,
    GraphtyNoteChangeDetail,
    GraphtyRunChangeDetail,
    GraphtySkyboxLoadedDetail,
} from "./src/graphty-element";
export { Graphty } from "./src/graphty-element";
export type { PatternedLineMesh } from "./src/meshes/PatternedLineMesh";
export type { NodeIdType } from "./src/Node";
export { Node } from "./src/Node";
// `Styles`, `StylesOpts`, `NodeStyleId` and `EdgeStyleId` are no longer published, and neither is
// the 1.x style template that fed them -- `StyleSchema`, `StyleSchemaV1`, `StyleLayerType`,
// `StyleTemplate`, `AppliedNodeStyleConfig`, `AppliedEdgeStyleConfig`, `CalculatedStyle` and
// `CalculatedStyleConfig` are all gone from the published surface. They were the 1.x style
// engine: a layer stack addressed by array index, resolved per element by re-parsing a JMESPath
// expression, with a `calculatedStyle` string of JavaScript behind an `eval`. The 2.0 stack is
// `session.styles`: layers with stable ids, declarative encodings, a legend and an explain. What
// the template carried besides layers is now element properties -- `viewMode`, `layout`,
// `layoutConfig`, `nodeIdPath`, `edgeSrcIdPath`, `edgeDstIdPath`, `runAlgorithmsOnLoad`,
// `background` and `startingCameraDistance`. See design/element-api/.

// =============================================================================
// Config - Styles, Templates, and Types
// =============================================================================
// Style configuration types
export type {
    AdHocData,
    // The map under the location map layout, as `element.basemap` takes it, and what it is doing
    BasemapConfig,
    BasemapSourceId,
    BasemapStatus,
    // Which background color the canvas draws, as `element.colorScheme` takes it
    ColorScheme,
    EdgeStyleConfig,
    // The room `element.fitInsets` keeps clear when the graph is framed
    FitInsets,
    // How the location map's globe looks, as `element.globeLook` takes it
    GlobeLook,
    // What the graph is drawn against, as `element.background` takes it
    GraphBackgroundConfig,
    ImageData,
    // How nodes travel to a new layout, as `session.config.set({ layoutTransition })` takes it
    LayoutTransitionConfig,
    // How the 3D nodes are lit, as `element.lighting` takes it
    Lighting,
    LocationSourceFact,
    MapFrameFact,
    // How a node's drawn size follows the camera, as `node.sizeSpace` takes it
    NodeSizeSpace,
    NodeStyleConfig,
    RichTextStyleType,
    // View mode types
    ViewMode,
    // XR configuration types
    XRAiConfig,
    XRAiControlCode,
    XRConfig,
    XRControllerButton,
    XRInputConfig,
    XRMenuItem,
    XRModeConfig,
    XRUIConfig,
} from "./src/config/index";

// One entry of `element.algorithmsOnLoad`: a name, or a name with its run options
export type { AlgorithmOnLoad } from "./src/config/DataConfig";

// XR partial config type (for setting XR options)
export type { PartialXRConfig } from "./src/config/xr-config-schema";

// Style configuration values and helpers
export {
    Basemap,
    colorToHex,
    DEFAULT_LIGHTING,
    DEFAULT_VIEW_MODE,
    defaultEdgeStyle,
    defaultNodeStyle,
    defaultRichTextLabelStyle,
    defaultXRConfig,
    EdgeStyle,
    GraphBackground,
    isLighting,
    isViewMode,
    LIGHTING_VALUES,
    NodeShapes,
    NodeSizeSpaces,
    NodeStyle,
    RichTextStyle,
    VIEW_MODE_VALUES,
} from "./src/config/index";

// The suggested-styles types are gone with the hand-written blocks they described. A run derives
// what it suggests from its own result shape: `element.getSuggestedStyles(algorithm)` answers with
// `StyleSuggestion`s, and `session.styles.encode()` / `highlight()` apply them.
export type { EncodingSuggestion, HighlightSuggestion, MarkSuggestion, StyleSuggestion } from "./src/session/styles";

// The shapes every session verb names things with: a data column, a run's result column, a coded
// fact (graphty-element reports facts, never sentences) and a progress report
export type { RenderQuality, RenderQualityChange, RenderQualityCode, ShaderSettings } from "./src/session/shaders";
export type { CodedFact, CodedFactParam, ColumnRef, ProgressChange, ResultRef } from "./src/session/shared";
// Which experiments an element switched on (element.enabledFeatures)
export type { FeatureId } from "./src/features/registry";
export type { EnabledFeatures } from "./src/features/resolve";
// How many node labels the element draws, and why the rest are not (element.nodeLabelCounts), and
// one node's label as drawn (element.labelOf)
export type { EdgeLabelCounts, NodeLabel, NodeLabelCounts } from "./src/managers/LabelDeclutter";

// What a find box lists without selecting: `element.session.find(text)`
export type {
    FindAtLeastRow,
    FindContainsRow,
    FindEnd,
    FindHit,
    FindHitBase,
    FindKind,
    FindMatchValue,
    FindNamedRow,
    FindOptions,
    FindResult,
    FindValueRow,
} from "./src/session/types";
// `session.data.neighbors(id)`: a node's neighbors, one row each, with their combined weight
export type { WeightMeaning } from "./src/session/runs";
export type { Neighbor, NeighborOptions, NeighborPage, NeighborSort } from "./src/session/types";
// `session.views`: a saved view (a fixed camera or a camera view it follows) and a starting camera
export type { SavedView, SavedViewInput, SavedViewPart, StartingCamera } from "./src/session/types";
// What `element.cameraStep(action)` takes: a canvas key's camera action
export type { CanvasKeyAction } from "./src/catalog/canvasKeys";
// The id `e.detail.nodeId` and `neighbors(id)` carry; the same type as `NodeIdType`
export type { NodeId } from "./src/catalog/types";
// What `element.elementAt({ x, y })` finds under a point
export type { DrawnShaders, ElementAtResult } from "./src/catalog/types";
// What a run's suggested style did when it first completed: `element.session.runs.painting(id)`
export type { RunPainting, SuggestionOutcome } from "./src/session/runs";

// Notes: text people write about the graph, as `element.session.notes`
export type {
    Note,
    NoteChange,
    NoteCite,
    NoteCiteStatus,
    NoteId,
    NoteInput,
    NoteListOptions,
    NoteMergeOptions,
    NotePatch,
    NotesApi,
    NotesDocument,
    NotesReport,
    NoteStatus,
    NoteTarget,
    NoteTargetInput,
    NoteTargetStatus,
    Problem,
} from "./src/session/notes/types";

// The project file: the whole session as one graphty document, as `element.session.project`
export type { FileKind, FilesApi } from "./src/session/files/kindOf";
export type {
    AssetStorage,
    DocumentBindFacts,
    DocumentCode,
    DocumentHeldFacts,
    DocumentHeldReason,
    DocumentSection,
    DocumentSectionAbout,
    DocumentSectionFacts,
    DocumentSectionNeed,
    ProjectApi,
    ProjectAssetChoice,
    ProjectFileFacts,
    ProjectFileHandle,
    ProjectFileRun,
    ProjectFileSection,
    ProjectFileSource,
    ProjectOpenOptions,
    ProjectOpenReport,
    ProjectProblem,
    ProjectSaveFacts,
    ProjectSaveOptions,
    ProjectSaveReport,
    ProjectSaveSection,
    ProjectSource,
    ProjectSourceChoice,
    ProjectSourceKind,
    ProjectStatus,
    SavedProject,
    SectionBinding,
    SourceEmbeddedReason,
    SourceStorage,
    SourceUnavailableReason,
} from "./src/session/projectFile";
export { DOCUMENT_SECTIONS, PROJECT_FILE, projectFileName } from "./src/session/projectFile";
export type { RecipesApi } from "./src/session/recipes/RecipesApi";
// What the element's `graphty-source-loaded` DOM event carries.
export type { SourceLoaded } from "./src/session/types";
// What autosave reports: its status, its codes, its entries and what a restore found.
export type { AutosaveAtRisk } from "./src/autosave/elementAutosave";
export type {
    AutosaveApi,
    AutosaveAvailable,
    AutosaveCode,
    AutosaveEntry,
    AutosaveOptions,
    AutosaveRestored,
    AutosaveStatus,
} from "./src/autosave/types";

// Color palettes for visualizations
export * from "./src/config/palettes/index";

// =============================================================================
// Layout Engine
// =============================================================================
export type { GraphvizCapability } from "./src/layout/graphviz/availability";
export { graphvizAvailability } from "./src/layout/graphviz/availability";
export type { GraphvizEngine } from "./src/layout/graphviz/engines";
export type { GraphvizFailureCode } from "./src/layout/graphviz/protocol";
export type { EdgePosition, Position, SimpleLayoutConfigType, SimpleLayoutOpts } from "./src/layout/LayoutEngine";
export { LayoutEngine, SimpleLayoutConfig } from "./src/layout/LayoutEngine";
// eslint-disable-next-line @typescript-eslint/no-deprecated -- still published through 3.x for layouts written against it
export { SimpleLayoutEngine } from "./src/layout/LayoutEngine";

// =============================================================================
// Data Sources
// =============================================================================
export type { BaseDataSourceConfig, DataSourceChunk } from "./src/data/DataSource";
export { DataSource } from "./src/data/DataSource";
export type {
    ExportGraphOptions,
    ExportGroupTable,
    ExportLoss,
    ExportLossCode,
    ExportResult,
    ExportScope,
    ExportStyleLossCode,
} from "./src/data/export";
export type { OperationCategory, PendingWorkProgress } from "./src/managers/OperationQueueManager";
export type { GroupSummary, GroupTableOptions } from "./src/session/types";

// Error aggregation for data loading
export type { DataLoadingError, ErrorSummary } from "./src/data/index";
export { ErrorAggregator } from "./src/data/index";

// =============================================================================
// Algorithms
// =============================================================================
export { Algorithm } from "./src/algorithms/Algorithm";

// =============================================================================
// Registration functions, so a `./bundle` user can register without a second module graph
// =============================================================================
// The same functions `./extend` publishes. Every registry is shared by every copy of the element
// on the page, so registering through either address reaches the same element.
export { registerCameraView } from "./src/catalog/cameraRegistry";
export { registerLogSink } from "./src/catalog/logSinkRegistry";
export { registerPalette } from "./src/catalog/paletteRegistry";
export type { FormatWriterRegistration } from "./src/catalog/writerRegistry";
export { registerFormatWriter } from "./src/catalog/writerRegistry";
export type {
    SnapshotLayoutAnswer,
    SnapshotLayoutInput,
    SnapshotLayoutProgress,
    SnapshotLayoutRegistration,
    SnapshotLayoutWarning,
} from "./src/layout/SnapshotLayoutEngine";
export { registerSnapshotLayout } from "./src/layout/SnapshotLayoutEngine";
// The simple tier's verbs, so a page with no build step reaches them from the bundle too.
export { defineAlgorithm } from "./src/simple/defineAlgorithm";
export { defineLayout } from "./src/simple/defineLayout";
export { defineLogDestination } from "./src/simple/defineLogDestination";
export { definePalette } from "./src/simple/definePalette";
export { defineShader } from "./src/simple/defineShader";

// =============================================================================
// Events
// =============================================================================
export type {
    AiCommandCanceledEvent,
    AiEventType,
    AnimationProgressEvent,
    BasemapStatusEvent,
    CameraStateChangedEvent,
    CanvasResizedEvent,
    DataLoadingCompleteEvent,
    DataLoadingErrorEvent,
    DataLoadingErrorSummaryEvent,
    DataLoadingProgressEvent,
    EdgeAddEvent,
    EdgeClickEvent,
    EdgeEvent,
    EdgeEventDetail,
    EdgeEventType,
    EdgeGenericEvent,
    EdgeHoverEvent,
    EventCallbackType,
    EventType,
    GraphDataAddedEvent,
    GraphDataClearedEvent,
    GraphDataLoadedEvent,
    GraphErrorEvent,
    GraphEvent,
    GraphEventType,
    GraphGenericEvent,
    GraphLayoutInitializedEvent,
    GraphSettledEvent,
    GraphStartedEvent,
    GraphtyForwardedEventMap,
    // The input manager's own bookkeeping events: element-internal, never dispatched on the DOM.
    InputBookkeepingEvent,
    InputEnabledChangedEvent,
    InputKeyEvent,
    InputPointerEvent,
    InputShortcutEvent,
    InputTouchEndEvent,
    InputTouchEvent,
    InputWheelEvent,
    LayoutChangedEvent,
    LayoutUpdatedEvent,
    LayoutWarningEvent,
    NodeAddEvent,
    NodeClickEvent,
    NodeDragEndEvent,
    NodeDragStartEvent,
    NodeEvent,
    // What the four `graphty-node-*` DOM events carry, which is ids and numbers rather than the
    // live render object the internal event holds.
    NodeEventDetail,
    NodeEventType,
    NodeGenericEvent,
    NodeHoverEvent,
    OperationCanceledEvent,
    OverviewChangedEvent,
    ReducedMotionChangedEvent,
    RenderLostEvent,
    RenderRestoredEvent,
    RenderWarningEvent,
    StatsUpdateEvent,
    StyleChangedEvent,
    TourEndedEvent,
    TourProgressEvent,
    ViewsChangedEvent,
    XRMenuSelectEvent,
    XRSessionEndedEvent,
    XRSessionStartedEvent,
} from "./src/events";

// =============================================================================
// Managers
// =============================================================================
export type { Manager, ManagerConfig, ManagerContext, QueueableManager } from "./src/managers/index";

// Export specific managers that may be useful for advanced integration
export {
    AlgorithmManager,
    DataManager,
    EventManager,
    InputManager,
    LayoutManager,
    OperationQueueManager,
    RenderManager,
    SelectionManager,
    StatsManager,
    UpdateManager,
} from "./src/managers/index";

// GraphContext for custom node/edge implementations
export type { GraphContext, GraphContextConfig } from "./src/managers/index";

// =============================================================================
// Operation Queue Types
// =============================================================================
export type { QueueableOptions, RunAlgorithmOptions, SetLayoutOptions } from "./src/utils/queue-migration";

// =============================================================================
// Constants
// =============================================================================
export { EDGE_CONSTANTS, PolyhedronType, SHAPE_CONSTANTS } from "./src/constants/meshConstants";

// =============================================================================
// Screenshot exports
// =============================================================================
export type {
    EasingName,
    Tour,
    TourEndReason,
    TourInput,
    TourPause,
    TourPlan,
    TourPlanStop,
    TourStop,
} from "./src/camera/tour";
export type { CameraViewExtent, ViewInsets } from "./src/camera/types";
export type { CameraKeysRoot } from "./src/cameras/cameraKeysRoot";
export type { FigureOptions, FigureResult } from "./src/screenshot/figure";
export type {
    CameraAnimationOptions,
    CameraState,
    ClipboardStatus,
    QualityEnhancementOptions,
    ScreenshotLegendOptions,
    ScreenshotLegendPosition,
    ScreenshotLegendSection,
    ScreenshotOptions,
    ScreenshotResult,
} from "./src/screenshot/types";

// One node drawn alone, for a key or a picker (element.nodeThumbnail)
export type { ModelCheck, ModelCheckOptions, ModelPreview, ModelPreviewOptions } from "./src/meshes/ModelPreview";
export type { ModelThumbnailOptions, NodeThumbnailOptions } from "./src/meshes/NodeThumbnail";

// Capability check for screenshot support
export type { CapabilityCheck, ScreenshotWarningCode } from "./src/screenshot/capability-check";

// =============================================================================
// Video capture exports
// =============================================================================
export { AnimationCanceledError } from "./src/video/MediaRecorderCapture";
export type {
    AnimationOptions,
    AnimationResult,
    CameraWaypoint,
    VideoFormat,
    ViewWaypoint,
} from "./src/video/VideoCapture";
export { VIDEO_FORMATS } from "./src/video/VideoCapture";

// Video capture estimation
export type { CaptureEstimate } from "./src/video/estimation";

/*
 * Camera presets.
 *
 * `BUILTIN_PRESETS` is the ids of the five views the element ships, kept so nothing published
 * breaks. What a picker should read instead is `session.catalog.cameras()` or `CAMERA_DESCRIPTORS`
 * from `@graphty/graphty-element/catalog`: both carry a plain name, a description and the drawing
 * modes each view works in, and both include the views a third party registered, which a fixed
 * array of five cannot.
 */
export { BUILTIN_PRESETS, type SkippedPreset } from "./src/camera/presets";
export { linkCameras, type LinkedCameraView } from "./src/cameras/linkCameras";

// =============================================================================
// Errors
// =============================================================================
export type {
    AccelerationErrorCode,
    GraphtyErrorCode,
    GraphtyErrorDetails,
    GraphtyErrorDetailsMap,
    GraphtyErrorFor,
    GraphtyErrorInit,
    GraphtyErrorJson,
    GraphtyErrorSource,
    GraphtyErrorTarget,
    GraphtyWarningCode,
} from "./src/errors";
export {
    ACCELERATION_ERROR_CODES,
    GRAPHTY_ERROR_CODES,
    GraphtyError,
    isGraphtyError,
    isGraphtyErrorCode,
} from "./src/errors";

// =============================================================================
// Renderer
// =============================================================================
export type {
    ActiveRenderer,
    LayoutDevice,
    PixelRatio,
    RendererRequest,
    RendererStatus,
} from "./src/managers/RenderManager";
export type { RenderPath, RowCounts } from "./src/meshes/NodeBatch";
export type { Antialias } from "./src/meshes/PulledLineBatch";

// =============================================================================
// Acceleration
// =============================================================================
export type {
    AccelerationCapabilities,
    AccelerationPolicy,
    AccelerationPrecision,
    AccelerationState,
    AccelerationStatus,
    AcceleratorDeviceInfo,
    AcceleratorExactMaxNodes,
    AcceleratorFactory,
    AcceleratorFactoryOptions,
    CalibrationRecord,
    Capabilities,
    CaptureCapability,
    ExactMaxNodesBasis,
    GraphAccelerator,
    Limits,
    WorkerCapability,
    XrCapability,
    XrUnavailableReason,
} from "./src/acceleration";
export {
    ACCELERATION_MIN_NODES_DEFAULT,
    ACCELERATION_MIN_NODES_KEY,
    ACCELERATION_POLICIES,
    ACCELERATION_POLICY_DEFAULT,
    CPU_PRECISION,
    isAccelerationPolicy,
} from "./src/acceleration";

// ---------------------------------------------------------------------------------------------
// Network sources (experimental): graph-io's source contract and the element's load types
// ---------------------------------------------------------------------------------------------

export type { CredentialStore, SourceCredentialTarget, StoredCredentialInfo } from "./src/credentials/CredentialStore";
export * from "./src/session/sources/public";
