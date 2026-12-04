/**
 * @file The catalog: descriptor types, and the one emitter that produces option descriptors.
 *
 * Everything exported here is plain data or a pure function over plain data. Nothing reaches
 * the renderer, the DOM or a graph, which is what lets a catalog be built, serialized and
 * inspected without a canvas.
 */

export type { FeatureDescriptor, FeatureId } from "../features/registry";
export { FEATURES, GRADUATED_FEATURES } from "../features/registry";
export type { EnabledFeatures } from "../features/resolve";
export { featuresFromUrl, resolveFeatures } from "../features/resolve";
export type { CanvasKeyAction, CanvasKeyDescriptor, CanvasKeyView } from "./canvasKeys";
export { CANVAS_KEY_DESCRIPTORS } from "./canvasKeys";
export type {
    ChannelStyleFamily,
    FieldStyleFamily,
    StyleFamilyBase,
    StyleFamilyDescriptor,
    StyleFamilyId,
    StyleFamilyMember,
} from "./families";
export { STYLE_FAMILIES, styleFamily } from "./families";
export type { KeymapAction, KeymapDescriptor } from "./keymap";
export { KEYMAP_DESCRIPTORS } from "./keymap";
export type { LabelLookDescriptor, LabelLookId } from "./label-looks";
export { LABEL_LOOKS, labelLook, labelLookChanges } from "./label-looks";
export type {
    LabelAnimation,
    LabelBadge,
    LabelDeclutterOrder,
    LabelEntry,
    LabelFieldCondition,
    LabelFieldNeed,
    LabelFieldValueKind,
    LabelGradientDirection,
    LabelGradientType,
    LabelIconPosition,
    LabelLocation,
    LabelLocationPlace,
    LabelOverflowMode,
    LabelPointerDirection,
    LabelSizeMode,
    LabelStyleFieldDescriptor,
    LabelTextAlign,
} from "./label-style";
export {
    LABEL_CAP,
    LABEL_LOCATION_PLACES,
    LABEL_STYLE_DEFAULTS,
    LABEL_STYLE_DESCRIPTORS,
    LABEL_STYLE_FIELDS,
    MAIN_LABEL_ID,
} from "./label-style";
export type { OptionsFromZodOptions, OptionsSource, OptionUiMeta } from "./optionsFromZod";
export { optionsFromZod } from "./optionsFromZod";
export type { EdgeArrowKind, GlyphDescriptor, NodeShape, NodeShapeDescriptor } from "./shapes";
export { EDGE_ARROW_DESCRIPTORS, EDGE_LINE_DESCRIPTORS, NODE_SHAPE_DESCRIPTORS } from "./shapes";
export type {
    AlgorithmDescriptor,
    AlgorithmKey,
    AttributeDescriptor,
    AttributeType,
    Binding,
    BindingStop,
    CameraDescriptor,
    CameraId,
    CatalogApi,
    Channel,
    ChannelValue,
    CostClass,
    DeprecatedCatalogMethod,
    DrawingMode,
    EdgeId,
    EdgeLinePattern,
    Encoding,
    FieldBand,
    FieldDescriptor,
    FieldInterpretation,
    FormatDescriptor,
    FormatExportVariant,
    FormatId,
    FormatStyles,
    FunctionDescriptor,
    GraphtyErrorCode,
    GroupMatchCode,
    KnownAlgorithm,
    LabelStyle,
    LayerId,
    LayerKind,
    LayerSource,
    LayerSpec,
    LayerUnmatchedGroup,
    LayoutDescriptor,
    LayoutId,
    LayoutRequirements,
    LogSinkDescriptor,
    LogSinkId,
    Measurement,
    MeasurementDeclaration,
    MeasurementSource,
    MetricAvailability,
    NodeId,
    OptionBound,
    OptionChoice,
    OptionChoiceRefusal,
    OptionDescriptor,
    OptionType,
    OptionUnsupported,
    OptionUnsupportedCode,
    PaletteDescriptor,
    PaletteId,
    PaletteToSave,
    Path,
    Query,
    QueryValidation,
    ReadableChannelKind,
    ReadableValue,
    ReadableValueKind,
    ResultShape,
    Rgba,
    RunId,
    SavedPalette,
    ScaleDescriptor,
    Scope,
    ScopeId,
    Selector,
    StaticStyle,
    StructureValue,
    StyleDocument,
    StyleDocumentRow,
    SuggestedName,
    ThemeDescriptor,
} from "./types";
export {
    ATTRIBUTE_TYPES,
    COST_CLASSES,
    DEPRECATED_LAYOUT_IDS,
    isAttributeType,
    isCostClass,
    isOptionBound,
    isOptionType,
    isResultShape,
    KNOWN_ALGORITHMS,
    KNOWN_CAMERA_IDS,
    KNOWN_FORMAT_IDS,
    KNOWN_LAYOUT_IDS,
    KNOWN_LOG_SINK_IDS,
    KNOWN_PALETTE_IDS,
    OPTION_BOUND_SOURCES,
    OPTION_TYPES,
    RESULT_SHAPES,
} from "./types";

/**
 * What the element does NOT serve on the styling surface, said out loud.
 *
 * The same promise `UNSERVED_LAYOUT_IDS` and `UNSERVED_FORMAT_IDS` make for layouts and file
 * formats: a capability the element cannot give you is named here with a reason, rather than
 * left to be discovered by writing a layer that quietly does nothing. Both lists are checked
 * against the element itself -- the schemas, the channel table and a real painted frame -- so
 * an entry cannot outlive the gap it describes.
 */
export type {
    ByDesignWaiver,
    DefectWaiver,
    UnpaintedChannel,
    UnreachableStyleField,
    Waiver,
    WithdrawnCapability,
} from "./unreachable";
export {
    UNPAINTED_CHANNELS,
    UNREACHABLE_STYLE_FIELDS,
    WAIVER_EXPIRY_UNSET,
    WAIVER_HORIZON_DAYS,
    WAIVER_OWNER_UNASSIGNED,
    WITHDRAWN_CAPABILITIES,
} from "./unreachable";
