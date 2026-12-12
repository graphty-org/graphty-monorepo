/**
 * @file `@graphty/graphty-element/catalog`: what the element can do, published as plain JSON.
 *
 * ```js
 * import { BUILT_IN_ALGORITHMS, LAYOUT_DESCRIPTORS } from "@graphty/graphty-element/catalog";
 * ```
 *
 * Every algorithm, layout, file format, palette, camera view, log destination and scale the
 * element offers is described here as data: a plain name, a technical name, what it computes,
 * what it costs and what it can be configured with. An options form, a metrics panel, a file
 * picker, a camera menu and a cost gate can all be built from these tables without importing a
 * class, a renderer or a 3D engine -- which is the point, because the alternative is an
 * application that hard-codes its own list and falls silently out of step the first time the
 * element gains or loses a capability.
 *
 * Option schemas cross this boundary as {@link OptionDescriptor}, never as Zod objects. Shipping
 * Zod across a package boundary makes the consumer's Zod version part of this package's API and
 * forces it to read Zod internals to recover a type, a default and a range.
 *
 * The descriptor barrel is re-exported wholesale on purpose: the catalog module's own public
 * list is the single declaration of what a descriptor is, and restating it here would guarantee
 * the two drift. The tables are listed by name, because a table is a thing a consumer asks for
 * by name.
 *
 * Node-safety is enforced by a test: `test/packaging/node-safe-entries.test.ts` resolves this
 * module's import graph and fails if Babylon.js, Lit or a DOM global appears in it.
 */

import type { RuleTree, SelectionDirection } from "./src/catalog/types";

export * from "./src/catalog/index";

// ---------------------------------------------------------------------------------------------
// The tables
// ---------------------------------------------------------------------------------------------

export type {
    AiCallInput,
    AiCapabilities,
    AiCapabilityStatus,
    AiEffect,
    AiEffectCode,
    AiHostedToolId,
    AiImageModelDescriptor,
    AiInputKind,
    AiKeyShape,
    AiKeyShapeCheck,
    AiKeyShapeCode,
    AiMessageScope,
    AiModelDescriptor,
    AiModelReasoning,
    AiPageRetrieval,
    AiProviderDescriptor,
    AiProviderId,
    AiProviderVoice,
    AiReasoningEffort,
    AiResultCode,
    AiResultParams,
    AiRule,
    AiRuleTerm,
    AiTarget,
    AiToolCapabilities,
    AiVoiceDestination,
    AiVoiceDirection,
    AiVoiceReadiness,
    AiVoiceRoute,
    AiVoiceUnavailableReason,
} from "./src/catalog/ai";
export {
    AI_CONVERSATION_FORMAT,
    AI_CONVERSATION_FORMAT_VERSION,
    AI_EFFECT_CODES,
    AI_HOSTED_TOOL_CAPABILITIES,
    AI_HOSTED_TOOL_IDS,
    AI_IMAGE_MODELS,
    AI_INPUT_KINDS,
    AI_PROVIDER_DESCRIPTORS,
    AI_PROVIDER_IDS,
    AI_REASONING_EFFORTS,
    AI_RESULT_CODES,
    AI_STAGES,
    AI_STATES,
    AI_TOOL_CALL_STATUSES,
    AI_VOICE_APPROVABLE_GATES,
    AI_VOICE_CAPABILITIES,
    AI_VOICE_UNAVAILABLE_REASONS,
    aiHostedToolStatus,
    aiProviderDescriptor,
    aiVoiceStatus,
    checkApiKeyShape,
} from "./src/catalog/ai";
export type { BuiltInAlgorithmDescriptor, LegacyAlgorithmKey, LegacyAlgorithmMapping } from "./src/catalog/algorithms";
export { algorithmByKey, algorithmByLegacyKey, BUILT_IN_ALGORITHMS, calledAlgorithm } from "./src/catalog/algorithms";
export type {
    AiToolCauseCode,
    AssistantToolDescriptor,
    AssistantToolProfile,
    CatalogKind,
} from "./src/catalog/assistant";
export { AI_TOOL_CAUSE_CODES, ASSISTANT_TOOLS, CATALOG_KINDS } from "./src/catalog/assistant";
export type { BasemapSourceDescriptor } from "./src/catalog/basemaps";
export { BASEMAP_SOURCE_DESCRIPTORS } from "./src/catalog/basemaps";
export { CAMERA_DESCRIPTORS, cameraDescriptor, camerasForMode } from "./src/catalog/cameras";
export type { DetectionInput } from "./src/catalog/detect";
export { detectFormat, detectFormats } from "./src/catalog/detect";
export type { ElementStateDescriptor } from "./src/catalog/element-states";
export { ELEMENT_STATE_DESCRIPTORS } from "./src/catalog/element-states";
export type { UnservedFormat } from "./src/catalog/formats";
export { FORMAT_DESCRIPTORS, formatDescriptor, formatsForExtension, UNSERVED_FORMAT_IDS } from "./src/catalog/formats";
export type {
    LayoutCatalogEntry,
    LayoutImplementation,
    LayoutImplementationCode,
    UnservedLayout,
} from "./src/catalog/layouts";
export {
    LAYOUT_CATALOG,
    LAYOUT_DESCRIPTORS,
    layoutDescriptor,
    layoutEntry,
    layoutIdForEngine,
    UNSERVED_LAYOUT_IDS,
} from "./src/catalog/layouts";
export { listGraphs } from "./src/catalog/listGraphs";
export { LOG_SINK_DESCRIPTORS, logSinkDescriptor } from "./src/catalog/logSinks";
export type {
    AssetKind,
    BuiltInModelFormat,
    ModelDetection,
    ModelDetectionInput,
    ModelFormat,
} from "babylonjs-models/detect";
export { assetFileExtensions, detectAssetKind, detectModelFormat } from "babylonjs-models/detect";
// The sample 3D models a style layer names in `node.model` ("asset:sample/server") without adding
// a file, the same list `session.catalog.models()` returns, each with a thumbnail picture.
export type { ModelOrientation, ModelTurnStep, ModelUpAxis } from "./src/catalog/modelOrientation";
export { turnModelOrientation } from "./src/catalog/modelOrientation";
export type { ModelDescriptor } from "./src/catalog/models";
export { MODEL_DESCRIPTORS } from "./src/catalog/models";
export { PALETTE_DESCRIPTORS, paletteDescriptor, palettesOfKind } from "./src/catalog/palettes";
export { SCALE_DESCRIPTORS, scaleDescriptor, scalesForDomain } from "./src/catalog/scales";
// Shaders as catalog data: targets and places, the descriptor `session.catalog.shaders()` lists,
// the uses a layer lists, the channels a shader covers, the shader text format read and written
// with no DOM, and a working template for each place.
export type { ScreenshotPreset, ScreenshotPresetId } from "./src/catalog/screenshotPresets";
export { SCREENSHOT_PRESET_DESCRIPTORS } from "./src/catalog/screenshotPresets";
export type {
    ShaderClock,
    ShaderClockBinding,
    ShaderCost,
    ShaderDescriptor,
    ShaderFilter,
    ShaderGlyph,
    ShaderInput,
    ShaderMotion,
    ShaderMotionInput,
    ShaderOrigin,
    ShaderParamChoice,
    ShaderParamDescriptor,
    ShaderParamDraft,
    ShaderParams,
    ShaderParamValue,
    ShaderPlace,
    ShaderPreview,
    ShaderProblem,
    ShaderProblemCode,
    ShaderRegistration,
    ShaderRequirement,
    ShaderSource,
    ShaderTarget,
    ShaderText,
    ShaderTextDraft,
    ShaderTextParts,
    ShaderTextResult,
    ShaderUse,
    ShaderWebGpu,
} from "./src/catalog/shaders";
export {
    minSizeApplies,
    SHADER_CLOCKS,
    SHADER_MIN_SIZE_RANGE,
    SHADER_PARAM_TYPES,
    SHADER_REACH_RANGE,
    shaderAnimates,
    shaderCovers,
    shaderIdForName,
    shaderMatches,
    shaderParamShape,
    shaderPlaceUsesReach,
} from "./src/catalog/shaders";
export { shaderTemplate, type ShaderTemplatePlace } from "./src/catalog/shaderTemplate";
export {
    bindShaderParamClock,
    changeShaderParamType,
    formatShaderDraft,
    formatShaderText,
    parseShaderText,
    removeShaderParam,
    renameShaderParam,
    retypeShaderParam,
    type ShaderParamClock,
    shaderParamClock,
    shaderParamPlainName,
    type ShaderTextOptions,
    splitShaderText,
} from "./src/catalog/shaderText";
export { sourceDescriptors } from "./src/catalog/sources";
export type { LabelFieldAddress, ListItemAddress, ShaderParamAddress } from "./src/catalog/types";
export type { CodedFact, CodedFactParam } from "./src/session/shared";
export type { SourceCatalogEntry, SourceFeatures } from "./src/session/sources/types";
export type { TransitionDescriptor, TransitionDrawable } from "./src/transitions/registry";
export type { SourceInfo } from "@graphty/graph-io";
export type { GraphListing } from "@graphty/graph-io";

// The sample datasets `session.data.loadDataset` downloads and the graph generators
// `session.data.generate` runs, the same lists `session.catalog.datasets()` and
// `session.catalog.generators()` return, for a page that lists them before any graph exists.
// `DEFAULT_DATASET_BASE_URL` is where a dataset's file and its `thumbnail` picture are read from
// when `loadDataset` is given no `baseUrl`.
export type { DatasetMeta, GeneratorDescriptor, GeneratorParamDescriptor } from "@graphty/graph-samples";
export {
    DATASETS as DATASET_DESCRIPTORS,
    DEFAULT_DATASET_BASE_URL,
    GENERATOR_CATALOG as GENERATOR_DESCRIPTORS,
} from "@graphty/graph-samples";
export type { GeneratorParams } from "@graphty/graph-samples/generators";

// The style channels a layer can paint, described as data: the plain name, the kind of value
// each accepts, its enum values or numeric bounds, where it lands in a parsed style, and whether
// the renderer draws it. A style inspector reads these the way a picker reads the tables above,
// instead of copying the facts into the application where they drift the first time a channel's
// bounds or values change. `CHANNEL_DESCRIPTORS` is defined beside the channel value types in
// `src/session/styles/channels.ts`; it is plain data and carries no renderer.
export type {
    ChannelCaveatCode,
    ChannelCondition,
    ChannelDescriptor,
    ChannelGroup,
    ChannelNeed,
    ChannelScalar,
    ChannelValueKind,
    LabelFieldName,
    LabelFieldTarget,
    ListItemTarget,
    ShaderParamTarget,
} from "./src/session/styles/channels";
export {
    CHANNEL_DESCRIPTORS,
    channelDescriptor,
    CHANNELS,
    channelsFor,
    edgeBandWidthAs,
    labelFieldAddress,
    labelFieldOf,
    listItemAddress,
    parseLabelFieldAddress,
    parseListItemAddress,
    parseShaderParamAddress,
    PRIMARY_CHANNELS,
    shaderParamAddress,
    textFieldOf,
} from "./src/session/styles/channels";
// Whether a channel or a label style field changes the picture where it is set (its `drawnWhen`),
// read the one way: an unset channel counts as its default.
export type { DrawnResult, DrawnView } from "./src/catalog/drawnWhen";
export { channelDrawn, combineDrawn, drawnDefault, labelFieldDrawn, valueDrawn } from "./src/catalog/drawnWhen";
// Every value of an enum channel with a default name and picture (`catalog.channelValues`), and the
// one reader and writer of a list channel's items (`ChannelDescriptor.listOf`).
export type { ChannelValueDescriptor } from "./src/catalog/channelValues";
export type { PlacedListItem, ReadChannelListOptions } from "./src/catalog/channelValues";
export {
    listShares,
    readChannelList,
    setListShare,
    supersedingValue,
    UNSET_LIST_ITEM,
    writeChannelList,
} from "./src/catalog/channelValues";
// The one reader and writer of a structured text channel's items (a polygon's points, a node's
// lines and texts, an edge's bends, ports and cap stacks, a label table's rows), by the parsers the
// renderer draws them with.
export type {
    ArrowStackPart,
    ChannelItemTypes,
    ChannelPoint,
    ItemChannel,
    LabelTable,
    LabelTableCell,
    LabelTableImage,
    LabelTableLine,
    LabelTableRow,
    ShapeTextItem,
    ShapeTextLook,
    TableAlign,
    TableVAlign,
} from "./src/catalog/channelItems";
export { readChannelItems, writeChannelItems } from "./src/catalog/channelItems";
// Pie, chart and record from data: the spec `node.pieData`, `node.chartData` and `node.recordData`
// take, the one value formatter, the field fit a picker reads and the facts `styles.dataFacts` returns.
export type {
    CategoryOverrides,
    ChartData,
    DataCategoryFact,
    DataChannel,
    DataEntry,
    DataEntryCommon,
    DataEntryFact,
    DataFacts,
    DataFitCode,
    DataFormat,
    DataListCommon,
    DataPartFact,
    DataSpecReason,
    DataUndrawnCode,
    GraphMeasure,
    PieData,
    RecordData,
    StripeData,
    WalkPath,
} from "./src/catalog/data-lists";
export { DATA_FIXED_CHANNELS, dataFit, formatValue, naturalCompare } from "./src/catalog/data-lists";
// What a shader parameter declared `varies` is bound as, by its encode address: the descriptor an
// editor's vary picker and `styles.proposeEncoding` read for it.
export { shaderParamChannel } from "./src/session/styles/encoding";
// Every `action` a `style.patch` command may carry, so an application that reads the journal can
// check one against the element's own list rather than copy it.
export { STYLE_PATCH_ACTIONS } from "./src/session/commands/style";
// The one color reader a channel uses: a hex string, any CSS color the element understands, or
// Rgba components in, a clamped and rounded color with its `#rrggbb[aa]` hex out (null when the
// value is not a color). A color control reads a layer's value through this rather than
// building hex by hand.
export type { ColorValue } from "./src/session/styles/channels";
export { toColorValue } from "./src/session/styles/channels";

// ---------------------------------------------------------------------------------------------
// Sets: what a kept set holds, and the one validator for it
//
// `parseSetDefinition` checks any value -- from a form, a file or an assistant -- and returns the
// canonical definition, or refuses it with `E_BAD_COMMAND`. `parseScope` does the same for a scope,
// which may carry a definition inline. Neither reaches a graph.
// ---------------------------------------------------------------------------------------------

export { parseScope, parseSetDefinition } from "./src/catalog/sets/parse";
export type {
    AttributeLeafNodes,
    BySizeLeaf,
    EdgeMember,
    EdgeReading,
    EdgeRef,
    ElementState,
    HopsLeaf,
    ItemKey,
    MeasureLeaf,
    MeasureTest,
    MissingValues,
    NonemptyLeaf,
    PathKind,
    ResultId,
    ResultItem,
    RuleSide,
    RuleTree,
    SameValueLeaf,
    Scope,
    ScopeId,
    ScopeInput,
    SelectionDirection,
    SetCombine,
    SetCreatedFrom,
    SetDefinition,
    SetDefinitionInput,
    SetId,
    SetOperand,
    SourceKey,
    StateLeaf,
    StepReference,
    TextMatchMode,
    TopTies,
    TouchingLeaf,
    UnionBranch,
    UnionLeaf,
    UnionStep,
    ValueKind,
} from "./src/catalog/types";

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
