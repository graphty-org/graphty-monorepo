/**
 * @file `@graphty/graphty-element/schema`: the vocabulary of a styled graph, as data.
 *
 * ```js
 * import { NodeShapes, defaultNodeStyle, VIRIDIS_COLORS } from "@graphty/graphty-element/schema";
 * ```
 *
 * Everything here is a type, a constant or a pure function over numbers and strings. Nothing
 * reaches a renderer, a canvas, a DOM node or a 3D engine, so this entry point runs in Node, in
 * a worker, in a test and in a build script. That is the whole reason it exists: a legend, a
 * settings panel, a color picker and a saved document all need the element's palettes, shape
 * names and style defaults, and none of them need Babylon.js.
 *
 * The failure this prevents is copying. The one application that consumes this package copied
 * the ten viridis anchors into its own source because importing them meant importing a 3D
 * engine, and a palette edited here now repaints the graph and leaves the legend beside it
 * wrong, with nothing to notice the drift.
 *
 * Node-safety is enforced by a test: `test/packaging/node-safe-entries.test.ts` resolves this
 * module's import graph and fails if Babylon.js, Lit or a DOM global appears in it.
 */

// ---------------------------------------------------------------------------------------------
// The style document vocabulary: what a layer is, and what it may say
// ---------------------------------------------------------------------------------------------

import type { RuleTree, SelectionDirection } from "./src/catalog/types";

export type { ShaderParams, ShaderParamValue, ShaderText, ShaderUse } from "./src/catalog/shaders";
export type {
    Binding,
    BindingNumberFormat,
    BindingOverflow,
    BindingStop,
    Channel,
    ChannelValue,
    CombineMode,
    EdgeId,
    EdgeLinePattern,
    EdgeMember,
    EdgeReading,
    EdgeRef,
    Encoding,
    GroupMatchCode,
    ItemKey,
    LabelStyle,
    LayerId,
    LayerKind,
    LayerSource,
    LayerSpec,
    LayerUnmatchedGroup,
    NodeId,
    PaletteToSave,
    Path,
    PathKind,
    Query,
    ResultId,
    ResultItem,
    ResultShape,
    Rgba,
    RuleTree,
    RunId,
    SavedPalette,
    Scope,
    ScopeId,
    ScopeInput,
    SelectionDirection,
    Selector,
    SetCombine,
    SetCreatedFrom,
    SetDefinition,
    SetDefinitionInput,
    SetId,
    SetOperand,
    ShaderParamAddress,
    StaticStyle,
    StyleDocument,
    TemplateValue,
    ThemeDescriptor,
} from "./src/catalog/types";
export { isResultShape, RESULT_SHAPES } from "./src/catalog/types";

// ---------------------------------------------------------------------------------------------
// The style configuration: the shapes, the defaults and the helpers
//
// The 1.x style template left this entry point with the stack it described: `StyleSchema`,
// `StyleSchemaV1`, `StyleLayerType`, `StyleTemplate` and the applied- and calculated-style types
// are no longer published. A saved stack of layers is a `StyleDocument`, declared above.
// ---------------------------------------------------------------------------------------------

export type {
    AdHocData,
    BasemapConfig,
    BasemapSourceId,
    BasemapStatus,
    ColorScheme,
    EdgeStyleConfig,
    FramingExtent,
    GlobeLook,
    GraphBackgroundConfig,
    GraphSelectionStyleConfig,
    GraphSelectionStyleInput,
    ImageData,
    LayoutTransitionConfig,
    Lighting,
    LocationSourceFact,
    MapFrameFact,
    NodeStyleConfig,
    RichTextStyleType,
    ViewMode,
} from "./src/config/index";
export {
    Basemap,
    colorToHex,
    DEFAULT_BACKGROUND_COLOR,
    DEFAULT_DARK_BACKGROUND_COLOR,
    DEFAULT_FRAMING_EXTENT,
    DEFAULT_LABEL_TEXT,
    DEFAULT_LIGHTING,
    DEFAULT_SELECTION_STYLE,
    DEFAULT_VIEW_MODE,
    defaultEdgeStyle,
    defaultNodeStyle,
    defaultRichTextLabelStyle,
    EdgeArrowTypes,
    EdgeLineTypes,
    EdgeOutlineTypes,
    EdgeStyle,
    FLAT_NODE_SHAPES,
    FRAMING_EXTENT_VALUES,
    GraphBackground,
    GraphSelectionStyleOpts,
    isLighting,
    isViewMode,
    LABEL_TEXT_VALUES,
    LIGHTING_VALUES,
    NodeBorderStyles,
    NodeShapes,
    NodeSizeSpaces,
    NodeStyle,
    RichTextStyle,
    VIEW_MODE_VALUES,
} from "./src/config/index";

// The numbers behind the default look: the default edge width (`EDGE_CONSTANTS.DEFAULT_LINE_WIDTH`),
// arrow sizes, line pattern spacing and node shape proportions. Also exported from the root entry.
export { EDGE_CONSTANTS, PolyhedronType, SHAPE_CONSTANTS } from "./src/constants/meshConstants";

// ---------------------------------------------------------------------------------------------
// The palettes themselves, and the color maths that reads them
// ---------------------------------------------------------------------------------------------

export * from "./src/config/palettes/index";
export {
    areDistinguishableInGrayscale,
    colorDifference,
    isPaletteSafe,
    simulateDeuteranopia,
    simulateProtanopia,
    simulateTritanopia,
    toGrayscale,
} from "./src/utils/styleHelpers/accessibility/colorblindSimulation";
export type { RgbColor } from "./src/utils/styleHelpers/color/interpolation";
export { hexToRgb, interpolatePalette, MISSING_DATA_COLOR } from "./src/utils/styleHelpers/color/interpolation";

// ---------------------------------------------------------------------------------------------
// Label templates: a `{ template }` line read as a row (words and one value) and written back
// ---------------------------------------------------------------------------------------------

export type { LabelTemplatePart, LabelTemplateParts, LabelTemplateRow } from "./src/session/styles/labelTemplate";
export {
    labelTemplateLine,
    labelTemplateRow,
    parseLabelTemplate,
    writeLabelTemplate,
} from "./src/session/styles/labelTemplate";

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
