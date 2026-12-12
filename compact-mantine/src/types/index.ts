// One place to look up any type name in @graphty/compact-mantine.
//
// Almost every entry here is a re-export. A prop description is documentation of
// the component that reads it and drifts the moment it is kept somewhere else,
// so each interface is declared beside its component and only named again here.
// `ColorStop` is the exception: it is a data shape rather than a component's
// props, and is shared by `GradientEditor` and the color-stop helpers, so it has
// no single component to live beside.

/**
 * One stop of a gradient: a color, and where along the ramp it sits.
 *
 * Build these with `createColorStop` rather than writing the object by hand, so
 * that the identifier is unique. The identifier is what React keys the stop by
 * while it is being dragged, so two stops sharing one make the editor lose track
 * of which is being moved.
 */
export interface ColorStop {
    /** A unique identifier, stable for as long as the stop exists. */
    id: string;
    /** Where the stop sits along the ramp, from 0 at the start to 1 at the end. */
    offset: number;
    /** The stop's color, as a hex string such as `#6366f1`. */
    color: string;
}

// Event handler shapes, shared by every component in the package.
export type {
    ActivationEvent,
    ActivationHandler,
    ActivationHandlerWithMeta,
    ActivationMeta,
    ChangeHandler,
    DisclosureProps,
    GestureChangeHandler,
    GestureEndHandler,
    GestureHandlers,
    GestureStartHandler,
    OpenChangeHandler,
} from "./events";

// The pop-out family: the panel, its parts, its placement vocabulary and the
// context values its hooks hand back.
export type { PopoutAnchorProps, PopoutButtonProps, PopoutManagerProps, PopoutRegionProps } from "../components/popout";
export type {
    PopoutAlignment,
    PopoutAnchorTarget,
    PopoutContentProps,
    PopoutContextValue,
    PopoutHeaderConfig,
    PopoutHeaderMore,
    PopoutHeaderProps,
    PopoutManagerContextValue,
    PopoutPanelProps,
    PopoutPlacement,
    PopoutPosition,
    PopoutProps,
    PopoutTriggerProps,
} from "./popout";

// Panel components: the controls a property panel is assembled from.
export type { ColorInputAdd, CompactColorInputLabels, CompactColorInputProps } from "../components/CompactColorInput";
export type { ControlGroupProps } from "../components/ControlGroup";
export type { ControlSectionProps } from "../components/ControlSection";
export type { GradientEditorProps } from "../components/GradientEditor";
export type { InfoCircleProps } from "../components/InfoCircle";
export type {
    RampEditorBin,
    RampEditorHandle,
    RampEditorLabels,
    RampEditorPalette,
    RampEditorProps,
} from "../components/RampEditor";
export type { ToggleWithContentProps } from "../components/ToggleWithContent";

// The data table: its columns, its values and the strings it produces.
export type {
    DataTableAlign,
    DataTableColumn,
    DataTableHandle,
    DataTableLabels,
    DataTableProps,
    DataTableRowHandler,
    DataTableRowMouseHandler,
    DataTableSelectionMode,
    DataTableSort,
    DataTableValue,
} from "../components/DataTable";

// The node and edge chip.
export type { EntityChipProps, EntityKind } from "../components/EntityChip";

// Panel rows, and the two atoms every row is built from.
export type {
    ActionRowProps,
    AdvancedButtonProps,
    CompoundRowProps,
    CompoundSegment,
    DataRowHeaderProps,
    DataRowProps,
    FieldRowProps,
    HistogramBin,
    HistogramBrushProps,
    HistogramOverlay,
    HistogramRowProps,
    MetricRowProps,
    PanelFieldProps,
    ProseBlockProps,
    RampRowProps,
    RankChipProps,
    ResetButtonProps,
    SparklineRowProps,
    ToggleRowGroupProps,
    ToggleRowProps,
    TrailingSlotProps,
} from "../components/rows";
// Named from the modules themselves, because the rows barrel does not re-export
// these two and a consumer cannot annotate a variable without them.
export type { DataRowSortDirection } from "../components/rows/DataRow";
export type { PanelFieldKind } from "../components/rows/PanelField";

// Inputs.
export type {
    ComboInputItem,
    ComboInputOption,
    ComboInputProps,
    ComboInputSeparator,
    FileDropState,
    FileSourceProps,
    FileSourceVariant,
    PickFilesOptions,
    SearchInputProps,
    TileButtonProps,
    TileButtonSize,
    UseFileDropOptions,
    VariablePillProps,
} from "../components/inputs";
// The pickers, each named from its own module.
export type { AnglePickerLabels, AnglePickerProps } from "../components/inputs/AnglePicker";
export type {
    DataField,
    DataFieldAction,
    DataFieldPickerLabels,
    DataFieldPickerMultiProps,
    DataFieldPickerProps,
} from "../components/inputs/DataFieldPicker";
export type { DataFieldType, FieldTypeGlyphProps } from "../components/inputs/FieldTypeGlyph";
export type {
    FontPickerFont,
    FontPickerLabels,
    FontPickerProps,
    FontPickerUpload,
} from "../components/inputs/FontPicker";
export type { ImagePickerItem, ImagePickerLabels, ImagePickerProps } from "../components/inputs/ImagePicker";

// Overlays.
export type {
    ContextMenuProps,
    MenuCheckItemProps,
    MenuGroupItemProps,
    ModalFooterProps,
    TargetTooltipProps,
    ToastAction,
    ToastApi,
    ToastOptions,
    ToastProps,
    ToastProviderProps,
    TooltipShortcutProps,
} from "../components/overlays";

// Selection: the alignment matrix.
export type { AlignmentMatrixProps, AlignmentMatrixValue } from "../components/selection/AlignmentMatrix";

// Buttons, chrome, color, and the tree and lists.
export type { SplitButtonProps, ToggleIconButtonProps } from "../components/buttons";
export type { ResizeHandleBounds, ResizeHandleEdge, ResizeHandleProps } from "../components/chrome/ResizeHandle";
export type {
    ColorPickerFormat,
    ColorPickerPaintType,
    ColorPickerPanelLabels,
    ColorPickerPanelProps,
} from "../components/color/ColorPickerPanel";
export type { ColorPalette, PaletteBrowserLabels, PaletteBrowserProps } from "../components/color/PaletteBrowser";
export type { GradientEditorLabels } from "../components/GradientEditor";
export type {
    FlatTreeRow,
    InlineRenameProps,
    PageListItem,
    PageListProps,
    PageRowProps,
    ResultRowProps,
    TreeItemProps,
    TreeMove,
    TreeNodeData,
    TreeProps,
    TreeRowActions,
    TreeRowTint,
} from "../components/tree";

// The editor shell.
export type {
    HelpButtonProps,
    NavRailProps,
    QuickAction,
    QuickActionsProps,
    RailButtonProps,
    SecondaryToolbarButtonProps,
    SecondaryToolbarProps,
    ShortcutEntry,
    ShortcutGroup,
    ShortcutSheetProps,
    ShortcutSheetTab,
    StatusBarProps,
    ToolbarProps,
    ToolButtonProps,
    ToolGroupProps,
    ToolItem,
} from "../components/shell";

// The theme's options.
export type { CompactAccent, CompactThemeOptions } from "../theme";

// Providers, translation and text direction.
export type { PanelLabelsProviderProps } from "../context/PanelLabelsContext";
export type { CompactMantineLabels, LabelsProviderProps } from "../i18n";
export type { LiveSetting } from "../utils/live-region";
export type { Direction } from "../utils/rtl";

// Icons.
export type { FieldGlyphName, FieldGlyphProps, FieldLetter, UiGlyphName, UiGlyphProps } from "../icons";
