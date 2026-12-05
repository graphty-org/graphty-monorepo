/**
 * @file `@graphty/graphty-element/session`: the headless half of the element.
 *
 * ```js
 * import type { NodeId, RunId } from "@graphty/graphty-element/session";
 * ```
 *
 * A session is a graph with no view attached: data, runs, scopes, selection and style layers,
 * usable in Node, in a worker and in a test, and bindable to one or more views in a browser.
 * The model exists so that a headless test, a server-side check and two synchronized views all
 * fall out of one structure instead of four, and so that "compare these two graphs" is two
 * sessions rather than a second element.
 *
 * **What is here today.** `createGraphSession` and the session it builds: the graph data -- the
 * store, the snapshot, node and edge lookup by id, the attribute listing and the graph
 * statistics -- the node coordinates, the O(1) status facts, the catalog of everything the
 * element can offer, the configuration and what the machine can do. On top of those, runs: start
 * one and get back an object with an identity, a label, progress, a cancel and a promise that
 * resolves to the result; address what it produced at `results.<runId>.<field>`; and ask, before
 * the click, what a command would cost (`estimate`, synchronous) or what it would do (`plan`).
 * Beside them, the three models that say which elements anything applies to: `scope` turns a
 * specification into the elements it names, `selection` is the two sets a person is pointing at,
 * and `visibility` is what the filters and the time window have left showing. Then the style
 * stack: layers addressed by an id rather than by a position, read bottom first, each one a
 * selector saying which elements it paints and either literal values or declarative bindings
 * saying what it paints on them. `styles.encode()` turns a run's measurement into paint in one
 * call, `styles.legend()` reads the picture back as blocks and swatches, and `styles.explain()`
 * answers why one element looks the way it does, channel by channel and layer by layer. The
 * bottom of every stack is the element's own, marked as the element's and locked. Around all of
 * it,
 * the vocabulary a session speaks: the identities it mints and a saved document references, the
 * scope and selector shapes its verbs take, the ten result shapes a run publishes, the capability
 * document a host reads before it offers a feature, and the error model every failure arrives in.
 *
 * **One sentence to carry away about `visibility`.** It is the DATA scope -- the filters and the
 * time window -- and never the render set. Above the renderer's ceiling fewer elements are drawn
 * than are visible here, and analysis "on the visible graph" means this model rather than
 * whatever happened to be drawn.
 *
 * **What is missing.** `createComparison`, and the layout, camera, export and journal verbs that
 * hang off a session. They are absent rather than stubbed, so a consumer discovers the gap by
 * autocomplete finding nothing rather than by a call that throws at run time. Three limits are
 * worth knowing before you reach for them: the scope and filter shapes that need a query engine
 * -- `{ where }`, a `text` selection target, an `expression` filter -- are REFUSED with
 * `E_UNSUPPORTED` rather than quietly matching nothing; a session with no element behind it has
 * no algorithm executor -- the algorithms read a session's data, but the run machinery that
 * queues and publishes them is the element's -- so `runs.start` on a standalone session answers
 * `E_UNSUPPORTED` unless one was handed in; and the
 * style stack resolves what every element shows without anything yet DRAWING it, so a layer
 * added here changes the model and does not change the screen. The catalog is here with its
 * five static tables and `metrics()`, which says which metrics this graph can support, what each
 * would cost and which have already been run; what an option's bounds resolve to over a scope,
 * and whether an expression references anything real, still wait on the query engine.
 *
 * Node-safety is enforced by a test: `test/packaging/node-safe-entries.test.ts` resolves this
 * module's import graph and fails if Babylon.js, Lit or a DOM global appears in it.
 */

// ---------------------------------------------------------------------------------------------
// The session itself
// ---------------------------------------------------------------------------------------------

import type { RuleTree, SelectionDirection } from "./src/catalog/types";
import { englishReading, type ReadingOptions, type RunResult } from "./src/session/results";
import type { SelectionOp } from "./src/session/selection";

export type { EasingName, Tour, TourPause, TourStop } from "./src/camera/tour";
export type { CameraGestureKind } from "./src/cameras/gestureEnd";
export { CAMERA_GESTURE_KINDS } from "./src/cameras/gestureEnd";
export type { FramingExtent } from "./src/config/Framing";
export type { FeatureId } from "./src/features/registry";
export type { EnabledFeatures } from "./src/features/resolve";
export type {
    ByTableMapping,
    ColumnHistogram,
    ColumnRole,
    CommandOutcome,
    CommandOutcomeMap,
    ComponentStatistics,
    CreateGraphSessionOptions,
    DataChange,
    DataChangeIds,
    DataSourceDescriptor,
    DataSourceInput,
    DerivedColumn,
    DeriveOptions,
    DraftColumn,
    DraftRow,
    DraftRowFilter,
    DraftRowOptions,
    DraftTable,
    EdgeEnd,
    EdgeName,
    EdgePageOptions,
    EdgeRecord,
    EdgeRecordInput,
    ElementKinds,
    Endpoint,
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
    GraphDistances,
    GraphFraming,
    GraphKinds,
    GraphSession,
    GraphSettingKey,
    GraphStatistics,
    GroupSummary,
    GroupTable,
    GroupTableOptions,
    GroupTableRow,
    HistoryCause,
    HistoryClearOptions,
    HistoryCode,
    HistoryOutcome,
    HistoryRestoreOptions,
    HistoryStep,
    HistoryStepId,
    HoverDrawn,
    ImportColumnsInput,
    ImportOptions,
    JoinChoices,
    JoinClashRule,
    JoinKey,
    JoinLink,
    JoinLookup,
    JoinMapping,
    JoinRecord,
    JoinReduce,
    JoinRegion,
    JoinReport,
    JoinRowFate,
    JoinShape,
    JoinSuggestion,
    JoinWarning,
    LayoutMotion,
    LeftOutEdge,
    LoadChoices,
    LoadDraft,
    LoadedChoices,
    LoadedSource,
    LoadedSourceKind,
    LoadedWeight,
    LoadMapping,
    LoadMappingRead,
    LocationColumns,
    LocationKind,
    LocationUnused,
    LocationUsing,
    MergeNodesOptions,
    ModelChange,
    ModelState,
    MultipleTestingCorrection,
    Neighbor,
    NeighborOptions,
    NeighborPage,
    NeighborSort,
    NodeName,
    NodeRecord,
    NodeRecordInput,
    OverRepresentedGroup,
    OverRepresentedOptions,
    OverRepresentedValue,
    OverRepresentedValues,
    PageColumn,
    PendingId,
    PendingStep,
    PositionAxis,
    PositionEntry,
    PreparePageControl,
    ProjectConfig,
    ProjectConfigPatch,
    ProjectSlice,
    ReaderEditRow,
    RecordMatch,
    RecordMatchRank,
    RecordPage,
    RecordPageOptions,
    RecordSort,
    RemapOptions,
    RemoveSourceResult,
    ReplaceCounts,
    ReplaceReport,
    ReplaceUnboundCode,
    ResultCell,
    ResultColumn,
    ResultColumnDescriptor,
    ResultSort,
    RowReason,
    RowReasonCode,
    RowUpdate,
    RunPlacement,
    SavedView,
    SavedViewInput,
    SavedViewPart,
    ScoreTerm,
    SessionAnnotations,
    SessionAttributes,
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
    SessionRunsOptions,
    SessionStatus,
    SessionTours,
    SessionViews,
    SettingEffect,
    SettingEffectCode,
    SideMapping,
    SourceBuildState,
    SourceCellState,
    SourceCellValue,
    SourceCellValues,
    SourceClashRule,
    SourceClearPicksOptions,
    SourceColumnProfile,
    SourceConflict,
    SourceConflictQuery,
    SourceConnectOptions,
    SourceCopy,
    SourceCopyChoice,
    SourceDraft,
    SourceDraftBucket,
    SourceDraftCell,
    SourceDraftCells,
    SourceDraftCellsQuery,
    SourceDraftChange,
    SourceDraftColumn,
    SourceDraftElementsQuery,
    SourceDraftIds,
    SourceDraftMadeCounts,
    SourceDraftMarkCounts,
    SourceDraftOptions,
    SourceDraftPreview,
    SourceDraftPreviewChanges,
    SourceDraftPreviewIssue,
    SourceDraftPreviewSource,
    SourceDraftPreviewStep,
    SourceDraftPreviewTotals,
    SourceDraftRow,
    SourceDraftRows,
    SourceDraftRowsQuery,
    SourceDraftSpaceRow,
    SourceEdgeRef,
    SourceEditChoice,
    SourceElementRef,
    SourceElementsFilter,
    SourceEndOption,
    SourceExtractOptions,
    SourceField,
    SourceHubValue,
    SourceJoinAct,
    SourceJoinField,
    SourceJoinInto,
    SourceJoinMatch,
    SourceJoinOption,
    SourceJoinOutcome,
    SourceJoinOutcomeCode,
    SourceJoinOutcomes,
    SourceJoinOutcomesOptions,
    SourceJoinPart,
    SourceJoinRow,
    SourceJoinRows,
    SourceJoinRowsOptions,
    SourceJoinSide,
    SourceJoinTag,
    SourceLineage,
    SourceLinkOptions,
    SourceLoaded,
    SourceMappingPatch,
    SourceMatchCounts,
    SourceMatchOptions,
    SourceMatchPair,
    SourceMatchSuggestion,
    SourceMatchValue,
    SourceMatchValues,
    SourceMatchValuesOptions,
    SourceMergeOptions,
    SourceMoveColumnsOptions,
    SourceNodeRef,
    SourceNoPathReason,
    SourceOverlapQuestion,
    SourcePickAllOptions,
    SourceProfileKind,
    SourceRefreshIssue,
    SourceRoleName,
    SourceRoleOptions,
    SourceRolePatch,
    SourceRowCell,
    SourceRowCells,
    SourceRowFilter,
    SourceSideField,
    SourceSpaceName,
    SourceSpaceOverlap,
    SourceSpaceRow,
    SourceStepAct,
    SourceStepByName,
    SourceStepCounts,
    SourceStepCountsChange,
    SourceStepNumber,
    SourceStepOp,
    SourceStepPatch,
    SourceStepResolution,
    SourceStepRow,
    SourceTable,
    SourceTableFacts,
    SourceTableMapping,
    SourceTablePart,
    SourceTableRows,
    SourceTypeEntry,
    SourceTypeName,
    SourceTypeRule,
    SourceValue,
    SourceValuesDiffer,
    StageOptions,
    StartingCamera,
    StyleProblem,
    TableMapping,
    TableMappingRead,
    TimeFound,
    TransactionOptions,
    TransactionScope,
    TypeChangePreview,
    ValueCounts,
    ValueType,
} from "./src/session";
export type { DrawnAnnotation, DrawnAnnotations } from "./src/session";
export type { KeymapOptions, KeymapReport, KeymapRoot, KeymapSession } from "./src/session";
export { createGraphSession } from "./src/session";
export { attachKeymap } from "./src/session";
// The recording formats, here too so a consumer can read them without loading the element.
export type { VideoFormat } from "./src/video/VideoCapture";
export { VIDEO_FORMATS } from "./src/video/VideoCapture";

/**
 * What the element has to say about a load, once the load is over: which record keys named the
 * endpoints and how that was decided, what the repeat policy did, and how many edges the graph
 * actually holds -- as distinct from how many records arrived, which is the number the element
 * used to publish under the name `edgesLoaded` while the two disagreed by a whole file.
 *
 * Read it at any time from `session.data.lastImport()`, or take it off the detail of
 * `data-loaded` and `data-loading-complete`.
 */
export type { DataChannel, DataFacts, DataSpecReason, DataUndrawnCode } from "./src/catalog/data-lists";
export type { ScreenshotPreset, ScreenshotPresetId } from "./src/catalog/screenshotPresets";
export type { EndpointSpelling } from "./src/data/endpoints";
export type {
    ImportReport,
    LoadError,
    LoadPath,
    LoadPathReason,
    LoadReport,
    RepeatedEdgeCounts,
    TooLargeDetails,
} from "./src/data/report";
export { IMPORT_ROWS_KEPT } from "./src/data/report";
export type { SessionGraph, SessionGraphCreateOptions, SessionGraphs } from "./src/session/graphs/GraphsApi";
export type { DataIssue, FixCode, FixResult, IssueCode, IssueId } from "./src/session/issues";
export type {
    RecipeColumn,
    RecipeDocument,
    RecipeIgnoredIssue,
    RecipeJoin,
    RecipeLeftOutCode,
    RecipeSource,
} from "./src/session/recipe";

// ---------------------------------------------------------------------------------------------
// 3D model files: session.assets
// ---------------------------------------------------------------------------------------------

/**
 * The model files a style layer can draw nodes as (`node.model`), the ids that name them, what
 * `session.assets.add` accepts and returns, and the limits only the page's code may change.
 */
export type {
    AddAssetOptions,
    AssetId,
    AssetOffer,
    AssetRecord,
    AssetsApi,
    AssetSource,
    AssetState,
    BuiltInModelFormat,
    ModelCompression,
    ModelDefaultChannel,
    ModelDefaults,
    ModelDefaultsPatch,
    ModelEncoding,
    ModelFormat,
    ModelGeometry,
    ModelLimits,
    ModelPart,
    ModelPartRole,
    ModelPartState,
    ModelPicture,
    ModelSummary,
    NamedBlob,
    PartAnswer,
} from "./src/session";
export { DEFAULT_MODEL_LIMITS, isAssetId, MODEL_DEFAULT_CHANNELS } from "./src/session";

/** Uploaded font files labels draw in, saved with the project (`session.fonts`). */
export type { FontAddOptions, FontRecord, FontsApi, FontSource } from "./src/session";
export { FONT_BYTE_LIMIT } from "./src/session";

/**
 * The fetches the page's code did not ask for -- a model URL from a project file, an AI command or
 * the data, a reopened project's network-source loads -- waiting for the reader's answer
 * (`session.network`).
 */
export type { CollapsedGroup, GroupRef, GroupsApi, GroupValue } from "./src/session";
export type { NetworkApi, NetworkPolicy, NetworkRequest, NetworkRequestAsker, NetworkRequestKind } from "./src/session";

// ---------------------------------------------------------------------------------------------
// The node coordinates
// ---------------------------------------------------------------------------------------------

/**
 * The read half of `session.positions` and of `session.data.store.positions`, so that a consumer
 * holding one can name it. Nodes are placed and pinned through `session.positions.set`, `pin` and
 * `unpin`, which are undoable steps.
 */
export type { ReadonlyElementPositions } from "./src/session";

// ---------------------------------------------------------------------------------------------
// Which arrangement suits a graph
// ---------------------------------------------------------------------------------------------

export type { GraphvizCapability } from "./src/layout/graphviz/availability";
export { graphvizAvailability } from "./src/layout/graphviz/availability";
export type { LayoutRecommendation, LayoutRecommendationCode, LayoutRecommendationOptions } from "./src/session";
export { recommendLayout } from "./src/session";

// ---------------------------------------------------------------------------------------------
// Previewing a load: the column roles a table of each kind takes and requires
// ---------------------------------------------------------------------------------------------

export type {
    ExportFlattenReason,
    ExportStyleLossCode,
    FileStyleCode,
    FileStyleNote,
    FileStyleNoteCode,
    FileStyleOptions,
    FileStyleSummary,
    FileStyleTranslationCode,
    LoadStyleReport,
} from "./src/session";
export { COLUMN_ROLES, LOAD_ROLES } from "./src/session";
export {
    EXPORT_FLATTEN_REASONS,
    EXPORT_LOSS_CODES,
    EXPORT_STYLE_LOSS_CODES,
    FILE_STYLE_CODES,
    FILE_STYLE_ISSUE,
    FILE_STYLE_TRANSLATION_ISSUE,
    fileStyleChannels,
} from "./src/session";
export { TYPE_PATH } from "./src/session/sources/steps/paths";

// ---------------------------------------------------------------------------------------------
// Runs: starting a computation, watching it, stopping it, and finding it again
// ---------------------------------------------------------------------------------------------

export type {
    BatchResult,
    BatchStep,
    BatchStepFailure,
    CaveatCode,
    Caveats,
    ComputeBackend,
    EngineVersions,
    PartialCode,
    Precision,
    Progress,
    QueueEntry,
    QueuePolicy,
    ResolvedScope,
    Run,
    RunChange,
    RunDirection,
    RunDistinction,
    RunExecutionContext,
    RunExecutor,
    RunGroup,
    RunLayers,
    RunOptions,
    RunOutcome,
    RunPainting,
    RunPhase,
    RunProgressReport,
    RunProgressSink,
    RunQueue,
    RunQueueContext,
    RunReader,
    RunRecord,
    RunRemoval,
    RunsApi,
    RunScopeRecord,
    RunSpec,
    RunStatus,
    RunStyle,
    RunWindow,
    StabilityOptions,
    StabilityResult,
    StaleNote,
    StaleReason,
    StartOptions,
    SuggestionOutcome,
    SweepOptions,
    SweepResult,
    SweepRow,
    WeightMeaning,
    WeightSkip,
} from "./src/session/runs";
export {
    isRunId,
    isRunStatus,
    isTerminalRunStatus,
    QUEUE_POLICIES,
    RUN_ID_PATTERN,
    RUN_PHASES,
    RUN_STATUSES,
    TERMINAL_RUN_STATUSES,
} from "./src/session/runs";

// ---------------------------------------------------------------------------------------------
// The shapes every verb names things with: a column, a run's result column, a coded fact, progress
// ---------------------------------------------------------------------------------------------

export type { CodedFact, CodedFactParam, ColumnRef, ProgressChange, ResultRef } from "./src/session/shared";

// ---------------------------------------------------------------------------------------------
// Reading what a run produced
// ---------------------------------------------------------------------------------------------

export type {
    ComparedField,
    CompareSide,
    ComparisonBase,
    GroupMove,
    GroupOverlap,
    Histogram,
    HistogramBin,
    HistogramBinning,
    HistogramOptions,
    Normalization,
    NumericColumnView,
    PartitionComparison,
    RankChange,
    RankingComparison,
    RankingEntry,
    ReadingCode,
    ReadingOptions,
    ResultComparison,
    ResultsApi,
    ResultSummary,
    RunRef,
    RunResult,
    SummaryEntry,
    SummaryGroup,
    TopRanking,
} from "./src/session/results";
export type { PathParts } from "./src/session/results";
export { pathParts, RESULT_FIELD_NAMES, RESULT_ROOT, RESULT_SHAPE_CONTRACTS, resultPath } from "./src/session/results";

/**
 * Write one English sentence saying what a result means: the sentence `result.reading()` returns,
 * worded from `result.readingFact()`.
 * @param result - The result to read.
 * @param options - The locale to print numbers in, and whether to use plain or technical words.
 * @returns The sentence.
 * @deprecated Read `result.readingFact()` and word it yourself. Removed in the next major.
 */
export function defaultReading(result: RunResult, options: ReadingOptions): string {
    return englishReading(result, options);
}

// ---------------------------------------------------------------------------------------------
// Which elements a piece of work is allowed to look at
// ---------------------------------------------------------------------------------------------

export type { SavedScope, ScopeApi, ScopeCount, ScopeCountOptions } from "./src/session/scope";
export { DEFAULT_SCOPE_SAMPLE } from "./src/session/scope";
// A selection built from branches and ordered steps, read live (`scope.watchSteps`). @beta
export type {
    BranchReading,
    BranchState,
    ScopeEdit,
    ScopeStepOptions,
    StepCheckOptions,
    StepReading,
    StepReasonCode,
    StepsReading,
    StepState,
    StepsWatch,
    ValueHistogram,
    ValueHistogramOptions,
} from "./src/session/scope";
export { DEFAULT_BRANCH_PALETTE } from "./src/session/scope";

// ---------------------------------------------------------------------------------------------
// Kept sets: named groups, kept selections, communities and paths, as `session.sets`
// ---------------------------------------------------------------------------------------------

export type {
    ElementSet,
    Memberships,
    SetChange,
    SetOffer,
    SetsApi,
    SetStatus,
    SetStatusReason,
    SetUser,
} from "./src/session/sets/types";

// ---------------------------------------------------------------------------------------------
// Notes: text people write about the graph and what is in it, as `session.notes`
// ---------------------------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------------------------
// The journal: the record of the commands a session ran, as `session.journal`
// ---------------------------------------------------------------------------------------------

export type { JournalApi, JournalEntry, JournalId } from "./src/session/journal";

// ---------------------------------------------------------------------------------------------
// The project file: the whole session saved to one file and opened again, as `session.project`
// ---------------------------------------------------------------------------------------------

export type { BrowserProjects, BrowserProjectSaveOptions, StoredProject } from "./src/session";
export type { BackgroundImageProblem, PrepareBackgroundImageOptions, PreparedBackgroundImage } from "./src/session";
export { browserProjects } from "./src/session";
export { DEFAULT_BACKGROUND_IMAGE_SIZE, prepareBackgroundImage } from "./src/session";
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
// Autosaved work read and deleted without an element (a start screen that offers it first).
export type { AutosaveLookupOptions } from "./src/autosave/elementAutosave";
export { listAutosaves, removeAutosave } from "./src/autosave/elementAutosave";

// ---------------------------------------------------------------------------------------------
// What is selected: two sets, five set operations, one selection per session
// ---------------------------------------------------------------------------------------------

export type {
    NeighborhoodWindow,
    RuleCheck,
    SelectionApi,
    SelectionApplyOptions,
    SelectionAttributeStatistics,
    SelectionCause,
    SelectionDelta,
    SelectionDirection,
    SelectionOp,
    SelectionStatistics,
    SelectionStatisticsOptions,
    SelectionTarget,
    SelectionTextMode,
    SelectionVia,
    UnknownRulePath,
} from "./src/session/selection";
export { DEFAULT_SELECTION_CAP, SET_OPS } from "./src/session/selection";

// ---------------------------------------------------------------------------------------------
// What is visible: the data scope, never the render set
// ---------------------------------------------------------------------------------------------

export type {
    BySizeLeaf,
    ElementState,
    HopsLeaf,
    MeasureLeaf,
    MeasureTest,
    MissingValues,
    NonemptyLeaf,
    RuleSide,
    SameValueLeaf,
    SourceKey,
    StateLeaf,
    StepReference,
    TextMatchMode,
    TouchingLeaf,
    UnionBranch,
    UnionLeaf,
    UnionStep,
    ValueKind,
} from "./src/catalog/types";
export type {
    AttributeLeafNodes,
    FilterCondition,
    FilterConditionCount,
    FilterConditionInput,
    FilterConditionMatches,
    FilterDraft,
    FilterEffect,
    FilterResult,
    FilterSelectWithin,
    FilterStep,
    FilterStepCount,
    HiddenNotDrawn,
    RuleTree,
    StepCounts,
    TimePlayback,
    TimeResultsPolicy,
    TimeStep,
    TimeWindow,
    VisibilityApi,
    VisibilityChange,
    VisibilitySummary,
} from "./src/session/visibility";

// ---------------------------------------------------------------------------------------------
// The timeline: a designated time field and a window that moves along it
// ---------------------------------------------------------------------------------------------

export type {
    TimeApi,
    TimeBin,
    TimeBinsOptions,
    TimeCalendar,
    TimeCalendarStart,
    TimeCandidate,
    TimeChanges,
    TimeCountPair,
    TimeCounts,
    TimeExtent,
    TimeField,
    TimeFieldOptions,
    TimeFieldResult,
    TimeIds,
    TimeMeasure,
    TimeNoticeCode,
    TimePlayMode,
    TimePlayOptions,
    TimeSeries,
    TimeSeriesOptions,
    TimeSeriesRow,
    TimeSettings,
    TimeSource,
    TimeStepEvent,
    TimeUnit,
    TimeWindowInput,
} from "./src/session/time/TimeApi";

// ---------------------------------------------------------------------------------------------
// Asking what something would do and cost, before doing it
// ---------------------------------------------------------------------------------------------

export type {
    AlgorithmRunCommand,
    AssetCommand,
    FontCommand,
    Plan,
    PlanBlock,
    PlanEffect,
    SessionCommand,
} from "./src/session";
export type {
    SavedTour,
    TourCommand,
    TourMoveCommand,
    TourRemoveCommand,
    TourRenameCommand,
    TourSaveCommand,
} from "./src/session";
export { isAlgorithmRunCommand } from "./src/session";
export type {
    CostBasis,
    CostConfidence,
    CostEstimate,
    CostGateDecision,
    CostGateLimits,
    CostMeasurement,
    CostProvenanceCode,
    EstimateRefusalCode,
    MachineCalibration,
} from "./src/session/cost";
export { DEFAULT_COST_GATE_LIMITS, DEFAULT_EXACT_COMPUTATION_CAP_SECONDS } from "./src/session/cost";

// ---------------------------------------------------------------------------------------------
// Identities, scopes and results
// ---------------------------------------------------------------------------------------------

export { parseScope, parseSetDefinition } from "./src/catalog/sets/parse";
export type { ShaderParams, ShaderParamValue, ShaderText, ShaderUse } from "./src/catalog/shaders";
export type {
    AttributeDescriptor,
    AttributeRole,
    AttributeUse,
    Binding,
    BindingNumberFormat,
    BindingOverflow,
    BindingStop,
    Channel,
    CombineMode,
    EdgeId,
    EdgeMember,
    EdgeReading,
    EdgeRef,
    Encoding,
    FieldBand,
    FieldDescriptor,
    FieldInterpretation,
    FontFormat,
    GroupMatchCode,
    ItemKey,
    LayerId,
    LayerKind,
    LayerSource,
    LayerSpec,
    LayerUnmatchedGroup,
    Measurement,
    MeasurementDeclaration,
    MeasurementSource,
    NodeId,
    PaletteToSave,
    Path,
    PathKind,
    Query,
    QueryValidation,
    ReadableChannelKind,
    ReadableValue,
    ReadableValueKind,
    ResultId,
    ResultItem,
    ResultShape,
    RuleTestKind,
    RunId,
    SavedPalette,
    Scope,
    ScopeId,
    ScopeInput,
    Selector,
    SetCombine,
    SetCreatedFrom,
    SetDefinition,
    SetDefinitionInput,
    SetId,
    SetOperand,
    ShaderParamAddress,
    StaticStyle,
    StructureValue,
    StyleDocument,
    StyleDocumentFont,
    StyleDocumentRow,
    TopTies,
} from "./src/catalog/types";
export { isResultShape, RESULT_SHAPES } from "./src/catalog/types";
export type {
    ProjectShader,
    RenderQuality,
    RenderQualityChange,
    RenderQualityCode,
    SessionShaders,
    ShaderAddOptions,
    ShaderAddResult,
    ShaderAvailability,
    ShaderSettings,
    ShaderState,
    ShaderStatus,
} from "./src/session/shaders";

// ---------------------------------------------------------------------------------------------
// Style layers: what paints what, in what order, and why one element looks the way it does
// ---------------------------------------------------------------------------------------------

export type {
    AgreementOptions,
    BindingPreview,
    BindingPreviewBin,
    BranchesView,
    ChannelAgreement,
    ChannelCovers,
    ChannelExplanation,
    ChannelRefusalCode,
    ChannelShare,
    ColorWrite,
    ColumnEncodingSpec,
    DraftRing,
    DraftView,
    DrawnValue,
    ElementLayerSpec,
    EncodingOptions,
    EncodingProposal,
    EncodingRefusalCode,
    EncodingRun,
    EncodingSpec,
    EncodingSuggestion,
    ExplainTarget,
    FieldResult,
    FieldWords,
    HighlightSpec,
    HighlightSuggestion,
    Layer,
    LayerGroup,
    LayerPatch,
    LayerPosition,
    LayerProblem,
    LayerReach,
    LeftOutCode,
    LegendBlock,
    LegendFact,
    LegendFactCode,
    LegendReading,
    LegendSwatch,
    MarkSpec,
    MarkSuggestion,
    ParamEncodingSpec,
    PreviewDefaultedPart,
    PreviewSpan,
    RepaintReason,
    RepaintReport,
    RowEncoding,
    RowParts,
    RowSpec,
    RowStyle,
    RowTarget,
    RowWrite,
    RuleSelector,
    SessionStylesApi,
    StyleAdjustmentCode,
    StyleAgreement,
    StyleBatchChange,
    StyleChange,
    StyleColor,
    StyleContribution,
    StyleCounts,
    StyleExplanation,
    StyleFamilyValues,
    StyleFileDocument,
    StyleGrayCollision,
    StyleGrayCollisionOptions,
    StyleGrayColor,
    StyleGrayUse,
    StyleRepaintCause,
    StyleRepaintFailure,
    StyleRow,
    StyleRowId,
    StyleRowPin,
    StyleRowPlace,
    StylesApi,
    StyleSequence,
    StyleSuggestion,
    StyleUpdateOptions,
    TemplateOptions,
    TemplatePosition,
    TemplateReport,
    TopFactCode,
    UnboundLayer,
    UnboundLayerCode,
    UndrawnCode,
    UpdateManyResult,
    ValidationResult,
    ValueCategory,
    ValueEntryWrite,
    ValueGroup,
} from "./src/session/styles";
export type {
    Condition,
    ConditionField,
    ConditionFieldKind,
    ConditionTextMode,
    ListedConditionField,
} from "./src/session/styles";
export {
    CONDITION_SOURCE_PATH,
    conditionFields,
    conditionKey,
    conditionLeaf,
    conditionOf,
    conditionSelector,
    edgeConditions,
    isConditionFinished,
    newCondition,
    nodeConditionLeaves,
    nodeConditions,
    OVERFLOW_PATTERNS,
    OVERFLOW_SHAPES,
    quotePath,
    renamePaths,
    renameRunPaths,
    rulePath,
    ruleValuePath,
    selectorRule,
    selectorStates,
} from "./src/session/styles";

// ---------------------------------------------------------------------------------------------
// What a host may ask this session for before it offers a feature
// ---------------------------------------------------------------------------------------------

export type {
    AccelerationCapabilities,
    AccelerationPolicy,
    AccelerationPrecision,
    AccelerationState,
    AccelerationStatus,
    AcceleratorDeviceInfo,
    AcceleratorExactMaxNodes,
    Capabilities,
    CaptureCapability,
    ExactMaxNodesBasis,
    GraphAccelerator,
    Limits,
    WorkerCapability,
    XrCapability,
    XrUnavailableReason,
} from "./src/acceleration";
export { ACCELERATION_POLICIES, ACCELERATION_POLICY_DEFAULT, isAccelerationPolicy } from "./src/acceleration";
export type { DefaultableLimits, LimitsOption } from "./src/session";
export { DEFAULT_LIMITS } from "./src/session";

// ---------------------------------------------------------------------------------------------
// How every failure arrives
// ---------------------------------------------------------------------------------------------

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

/**
 * A rule tree: what the visibility filter keeps.
 * @deprecated Use {@link RuleTree}, the same type under the name the rule grammar uses: a rule
 * tree is also what a rule set holds, not only what the visibility filter keeps. Removed in the
 * major version that ships the project file.
 */
export type Filter = RuleTree;

/**
 * Which arcs a degree filter counts.
 * @deprecated Use {@link SelectionDirection}, the same type under the name the rule grammar uses.
 * Removed in the major version that ships the project file.
 */
export type FilterDirection = SelectionDirection;

/**
 * What a mutation does with the elements a target named.
 * @deprecated Use {@link SelectionOp}, the same type under a name that does not read as a set
 * operation. Removed in the major version that ships the project file.
 */
export type SetOp = SelectionOp;

// ---------------------------------------------------------------------------------------------
// Network sources (experimental): graph-io's source contract and the element's load types
// ---------------------------------------------------------------------------------------------

export * from "./src/session/sources/public";
