/**
 * @file The styles API: the stack of layers a session holds, and the verbs that change it.
 *
 * LAYERS ARE ADDRESSED BY ID. There is no `insertLayer(position)`, no `removeLayerByIndex`, no
 * `updateLayerByIndex` and no `reorderLayers(from, to)`, and there will not be: every verb here
 * names a layer by {@link Layer.id}, and a position is said as "above this layer" or "below this
 * layer". The cost of the old spelling is on the record -- the one consumer had to keep an index
 * reconciliation module beside the element and delete its layers highest-index-first, and one
 * off-by-one took the element's own base layer with it, after which the next load died in mesh
 * building. An id survives every insertion, removal and reorder around it, so none of that
 * arithmetic has anywhere to go wrong.
 *
 * INDEX 0 IS THE BOTTOM. {@link StylesApi.list} returns the stack bottom first, which is paint
 * order: a layer later in the list paints over a layer earlier in it. This is the fact every
 * consumer gets wrong once, so it is stated here, on `list`, on `move` and in the design.
 *
 * READING IS SYNCHRONOUS, WRITING IS A COMMAND. `list`, `get`, `validate`, `legend`, `explain`,
 * `agreement` and `toDocument` answer from what the session already holds, without waiting.
 * `explain` walks the stack for one element; `agreement` walks it for every element of its scope,
 * which on a large graph takes a noticeable time, and keeps its answer over the graph or the
 * selection until the stack, the data, a run or the selection changes. `add`, `update`,
 * `remove`, `move`, `removeBySource`, `encode`, `highlight`, `applyTemplate` and
 * `resolveToStatic` each dispatch a command (`style.patch`, `style.encode`, `style.template`),
 * which is one undoable step in the session's history, and each returns a `Run` that can be
 * fired from a click handler and forgotten without an unhandled rejection. Awaiting one gives the
 * layer.
 *
 * ONE ANALYSIS LAYER PER RUN AND CHANNEL. `encode()` is the one path an analysis layer takes, and
 * it REPLACES the layer already painting that channel from that run rather than stacking a second
 * one on top of it: in place, keeping the layer's id and its place in the stack. Without that rule
 * a quickstart that runs an algorithm and then colors by it produces two layers and two legend
 * blocks on one channel, one of them invisible under the other, and a reader has no way to tell
 * which of the two made the picture.
 *
 * A HIGHLIGHT IS EXCLUSIVE. `highlight()` takes every highlight layer out of the stack before it
 * adds its own, because a second route or a second chosen set REPLACES the first rather than being
 * painted beside it. Which runs it accepts is read from the run's shape -- a route, a node set and
 * an edge set -- and never from the algorithm's name.
 *
 * A MARK IS NOT. `mark()` paints the same chosen elements with the channel values it is given, as
 * ordinary layers that stack with everything else; it is what an algorithm's own suggested style
 * for a chosen subset is applied as, so two algorithms' pictures stay side by side and neither
 * follows the element's highlight color.
 *
 * NO WRITE VERB THROWS. A malformed spec, an unknown id, a locked layer: every refusal arrives as
 * a REJECTED run, never as a synchronous exception. A verb that threw would undo the thing the
 * `Run` is for, because a fire-and-forget call in a click handler would put the exception on the
 * window. The door for "is this valid" before anything is committed is {@link StylesApi.validate},
 * which is synchronous, writes nothing, and reports every problem at once.
 *
 * THE STACK MOVES AT ONCE, AND THE PICTURE FOLLOWS IT. The stack is project state: the command
 * writes the new stack when it is dispatched, so `add()` followed immediately by `list()` shows
 * the new layer. The repaint then runs on the session's derivation lane, from the stack the
 * picture shows to the stack state holds, whatever moved it -- an edit, an undo, a redo -- so
 * restoring a stack restores the picture. Several edits made faster than a repaint are drawn by
 * one pass. What a verb's `Run` means follows from that:
 *
 * - it settles once the pass that repaints the edit has run, and rejects when that repaint fails
 *   (the edit stays recorded, and undo takes it back);
 * - a signal already aborted when the verb is called refuses the edit, and nothing is written;
 * - `cancel()`, or an abort after the call, does NOT take the edit back: it has been recorded,
 *   and may have merged into a larger step (a color picker's drag is one step), so undo is the
 *   way back. The run then resolves with the edit applied;
 * - it is never listed in `history.pending` or in `runs`.
 *
 * NO LAYER IS SPECIAL. Every layer in the stack, a new project's default look included, may be
 * changed, moved or removed; the only refusal is the reader's own row lock (`E_LOCKED`).
 *
 * WHERE THE REPAINT PLUGS IN. `sources.repaint` is the seam, and nothing in this module
 * implements it: see {@link LayerRepaint} in `./Layer`. This module registers the `styles` hook
 * of the derivation lane, which hands the repaint the difference between two stacks
 * (`stackChange` in `./repaint`). A session with no renderer hands none in and paints nothing,
 * which is not a degraded mode -- the stack is the session's and the paint is the renderer's.
 *
 * Nothing here reaches Babylon.js, Lit or the DOM.
 */

import { type GraphSnapshot, maskToIndices, type U32 } from "@graphty/graph-format";

import { normalizeHexAnchor } from "../../catalog/color";
import type { DataChannel, DataFacts } from "../../catalog/data-lists";
import { drawnDefault } from "../../catalog/drawnWhen";
import { type ChannelStyleFamily, styleFamily, type StyleFamilyId } from "../../catalog/families";
import { type LabelEntry, MAIN_LABEL_ID } from "../../catalog/label-style";
import { knownPaletteIds } from "../../catalog/palettes";
import type { ShaderProblem } from "../../catalog/shaders";
import type {
    AttributeDescriptor,
    Binding,
    Channel,
    ChannelValue,
    EdgeId,
    Encoding,
    FieldDescriptor,
    LayerId,
    LayerSource,
    LayerSpec,
    MeasurementDeclaration,
    NodeId,
    PaletteId,
    PaletteToSave,
    Path,
    RuleTree,
    RunId,
    SavedPalette,
    Scope,
    StaticStyle,
    StyleDocument,
    UnionLeaf,
} from "../../catalog/types";
import { DEFAULT_SELECTION_STYLE } from "../../config/GraphStyle";
import { GraphtyError, isGraphtyError } from "../../errors";
import type { GraphtyWarningCode } from "../../errors/codes";
import { GraphtyLogger } from "../../logging/GraphtyLogger";
import { resolveColumn } from "../columns";
import {
    dropUnusedShaderCopies,
    loadNamedShaders,
    namedShaders,
    settleShaderCopies,
    shaderIdsIn,
    withoutShaderUses,
} from "../commands/shaderCopies";
import {
    STYLE_DEFINITIONS,
    type StyleCommand,
    type StyleEncodeCommand,
    type StylePatchCommand,
} from "../commands/style";
import { hidesUnpainted } from "../configKeys";
import { Dispatcher } from "../project/Dispatcher";
import type { Draft } from "../project/draft";
import type { ProjectState } from "../project/state";
import { resultPath, type RunRef } from "../results/types";
import {
    type Caveats,
    deriveRunId,
    type EngineVersions,
    ManagedRun,
    type ResolvedScope,
    type Run,
    RUN_ENGINE,
    type RunBody,
    type RunDefinition,
    type RunOptions,
    type RunQueue,
    type RunQueueContext,
    type RunSurroundings,
    type RunTicket,
} from "../runs";
import { resolutionBehind } from "../scope/ScopeApi";
import { sealedSet } from "../sealed";
import { dependenciesOf } from "../sets/dependencies";
import type { Resolution } from "../sets/resolve";
import type { CodedFact, ColumnRef } from "../shared";
import type { HistoryCause, SourceElementRef } from "../types";
import { valueLabelsAt } from "../valueLabels";
import { type HiddenNotDrawn, hiddenNotDrawn } from "../visibility/VisibilityApi";
import { beneathAuthored, placementLayers } from "./autoApply";
import { branchLayers, draftLayers, draftRings, isStateMark } from "./branchesView";
import { carriedFor, checkCarried, holdCarried, savedPaletteDescriptor, withPalettesRenamed } from "./carried";
import {
    channelDescriptor,
    labelStyleFieldChannels,
    mergeLabelEntries,
    parseLabelFieldAddress,
    parseShaderParamAddress,
    readRemovedChannels,
    toColorValue,
} from "./channels";
import {
    colorsOf,
    DEFAULT_GRAY_THRESHOLD,
    grayCollisionsOf,
    grayUsesOf,
    replaceColorPatch,
    type StyleColor,
    type StyleGrayCollision,
    type StyleGrayCollisionOptions,
} from "./colors";
import type { PreparedData } from "./dataLists";
import { floorLayerIds, specsHoldFloor } from "./defaultLook";
import { DEFAULT_CATEGORICAL_PALETTE } from "./defaultPalettes";
import {
    type BindingPreview,
    type PreparedBinding,
    previewBinding,
    type PreviewSpan,
    requireChannel,
    type RuleBinding,
    sequenceOf,
    type StyleSequence,
} from "./encoding";
import {
    type ColumnEncodingSpec,
    type EncodingProposal,
    type EncodingSource,
    type EncodingSpec,
    type ParamEncodingSpec,
    planColumnEncoding,
    planEncoding,
    proposeColumnBinding,
} from "./EncodingSpec";
import {
    agreementCounters,
    type AgreementElements,
    countedChannels,
    createPaintAnswers,
    createSelectorMatches,
    type ExplainSources,
    explainStyle,
    type ExplainTarget,
    type PaintAnswers,
    read as readAt,
    resolveToStatic as resolveRule,
    type SelectorMatches,
    type StyleAgreement,
    styleAgreement,
    type StyleCounts,
    styleCounts,
    type StyleExplanation,
    type UnboundLayer,
    unboundLayers,
    valueReach,
} from "./explain";
import { memberOf, type StyleFamilyValues, switchedPatch, valuesOf } from "./families";
import {
    checkLayerSpec,
    type CompiledLayer,
    documentLayerIds,
    type Layer,
    type LayerCheck,
    type LayerCheckOptions,
    type LayerPosition,
    type LayerRepaint,
    mintLayerId,
    type PathDirectory,
    type RepaintContext,
    type RepaintReason,
    type RepaintReport,
    SAVED_LAYER_ID,
    sourceOf,
    specOf,
    type ValidationResult,
} from "./Layer";
import {
    buildLayerLegend,
    buildLegend,
    type EncodingLookup,
    type FieldWords,
    type LegendBlock,
    type LegendSources,
} from "./legend";
import { moveListItemsPatch } from "./listMoves";
import { assertDefaultPalettes, createPaletteDefaults } from "./paletteDefaults";
import { colorsProblem, evenlySpread } from "./palettes";
import { quotePath, type SelectorSource, type SelectorTarget } from "./predicate";
import { createReadingCache } from "./readingCache";
import { stackChange } from "./repaint";
import {
    assertRouted,
    partPatch,
    retargetSelector,
    rowOf,
    type RowParts,
    rowParts,
    type RowSpec,
    type RowTarget,
    type RowWrite,
    startingRows,
} from "./rows";
import {
    chosenField,
    DEFAULT_HIGHLIGHT,
    halfOfStyle,
    isDerivedFor,
    replacedBy,
    requireRun,
    runIdOf,
    runPainting,
} from "./runLayers";
import { createScaleRegistry, type ScaleRegistry } from "./scales";
import { selectorStates } from "./selector";
import { checkDocument, DOCUMENT_VERSION, documentRowKeys, stamped } from "./styleDocument";
import { badCommand, noRuns, plainParams, readerLocked, refusedSpec, unknownLayer, unknownRow } from "./styleErrors";
import {
    arrange,
    documentRows,
    findRow,
    folderIdsOf,
    hiddenRowKeys,
    insertRow,
    layerIdsOf,
    lockedByReader,
    mapRow,
    normalize,
    paintedStack,
    palettesOf,
    pruneRows,
    publicRow,
    publicRows,
    readDocumentRows,
    reconcile,
    rowKeyOf,
    type RowNode,
    type Rows,
    rowsOf,
    type StyleRow,
    type StyleRowId,
    type StyleRowPin,
    type StyleRowPlace,
} from "./tree";
import {
    categoriesOf,
    foldPatch,
    groupsOf,
    type LayerGroup,
    type ScaleRead,
    type ValueCategory,
    valueEntriesPatch,
    valueEntryPatch,
    type ValueEntryWrite,
    type ValueGroup,
} from "./values";

// ---------------------------------------------------------------------------------------------
// The surface
// ---------------------------------------------------------------------------------------------

/**
 * What `highlight()` is asked for: a run that named a subset, and what that subset looks like.
 *
 * There is no channel here and no scale, because a highlight says "these ones" rather than "this
 * much": the run's shape already publishes which elements it chose, and the only question left is
 * what being chosen looks like.
 */
export interface HighlightSpec {
    /** The run, its awaited result, or its bare id. All three are what a caller has in hand. */
    readonly run: RunRef;
    /** The field that says which elements were chosen. Defaults to the shape's primary field. */
    readonly field?: string;
    /** What to call the layer. Defaults to the run's label. */
    readonly name?: string;
    /**
     * What a chosen element is painted.
     *
     * Absent, the element's own highlight color is used. Channels of the half the run did not
     * choose are ignored, so a route's `set` may name node and edge channels together.
     */
    readonly set?: StaticStyle;
}

/**
 * What {@link StylesApi.agreement} reads besides its scope and channel.
 * @since 3.26.0
 */
export interface AgreementOptions {
    /** Read only the layers beneath this row of the tree. */
    readonly below?: StyleRowId;
    /** Read only the elements this row matches; see {@link StylesApi.agreement}. */
    readonly over?: StyleRowId;
    /**
     * What tells two elements' answers apart on a channel: `"value"` (the default), the value and
     * the layer that decided it; `"layer"`, the deciding layer alone. See
     * {@link StylesApi.agreement}.
     * @since 3.40.0
     */
    readonly compare?: "value" | "layer";
}

/**
 * What `mark()` is asked for: a run that named a subset, and the channel values its chosen
 * elements are painted with.
 *
 * The same fields as {@link HighlightSpec}, except that `set` is required: a mark is an ordinary
 * layer that writes exactly the channels it names, and nothing about it follows the element's
 * highlight color.
 */
export interface MarkSpec extends HighlightSpec {
    /**
     * What a chosen element is painted. Channels of the half the run did not choose are ignored,
     * so a route's `set` may name node and edge channels together.
     */
    readonly set: StaticStyle;
}

/** What applying a style document did, per layer. */
export interface TemplateReport {
    /** The layers that bound and now paint, bottom first. */
    readonly applied: readonly LayerId[];
    /**
     * The layers that read nothing this session answers, and the layers naming a set this project
     * does not hold (detached).
     *
     * They are IN the stack and disabled, never dropped: a layer naming a run that has not been
     * started is a correct layer over a session that will answer it later, and the way to make it
     * paint is `update(id, { enabled: true })` once the data is there.
     */
    readonly unbound: readonly UnboundLayer[];
    /**
     * What happened to the document's shaders, as codes: `shader.held` with `ids`, the ones that
     * wait for `session.shaders.approve`; `shader.id-taken` with `id`, one the project already
     * holds with other text (the project's stays); `shader.unknown` with `layer`, `channel` (a
     * shader list or an encode key) and `shader`, a use an opening file names whose text it does
     * not carry or that does not read, dropped while the rest of the layer opens. Absent when the
     * document carries none and drops none.
     * @since 3.36.0
     */
    readonly shaders?: readonly CodedFact<"shader.held" | "shader.id-taken" | "shader.unknown">[];
}

/** What applying a style document accepts beyond the document itself. */
export interface TemplateOptions extends RunOptions {
    /**
     * What to record as the template the layers came from, on every layer that named no source of
     * its own. That is what lets the whole import be swept away again in one call.
     */
    readonly templateId?: string;
    /**
     * Where the document's layers go: `"top"` (the default) above every layer, `"aboveBase"`
     * directly above the floor (the bottom row, when it selects everything: a new project's
     * default look) and beneath every layer added since, or
     * `{ before: id }` directly beneath one layer. A file's styles land above the base so that
     * the layers a reader added stay on top of them.
     */
    readonly at?: TemplatePosition;
    /**
     * What to do with the shaders the document carries, for this call only: `"hold"` until
     * `session.shaders.approve`, `"run"` them, or `"refuse"` them (layers naming them draw what
     * lies beneath). A refused shader is still kept, held, so a save carries it back out. Absent: the element's `shaderSettings.untrusted`, which holds by default.
     * A `shaderSettings` member in the document itself is ignored.
     * @since 3.36.0
     */
    readonly shaders?: "run" | "hold" | "refuse";
    /**
     * Keep every layer's own `enabled`, as the document writes it, even for a layer that reads
     * nothing this session answers (still reported in `unbound`). For a document that holds layers
     * somebody left on or off, a saved project or a saved view, where turning one off would undo a
     * choice nobody undid. Absent: such a layer is added disabled.
     * @since 4.0.0
     */
    readonly keepEnabled?: boolean;
}

/** Where `applyTemplate` puts a document's layers. */
export type TemplatePosition =
    | "top"
    | "aboveBase"
    | {
          /** The layer the document's layers go directly beneath. */
          readonly before: LayerId;
      };

/**
 * How `styles.update` runs: a signal and a progress handler, and whether the layer may be left
 * writing nothing.
 */
export interface StyleUpdateOptions extends RunOptions {
    /**
     * Keep the layer when the patch takes its last value away: it stays in its place, painting
     * nothing until something is written again. Every layer may write nothing, so an update does
     * this with or without the option, which is kept for callers that pass it.
     * @since 3.26.0
     */
    readonly keepEmpty?: boolean;
}

/**
 * One layer row {@link StylesApi.layersUnder} reaches.
 * @since 3.29.0
 */
export interface LayerReach {
    /** The row: a layer row's id. */
    readonly row: StyleRowId;
    /** Its layers: one, or both parts of a two-kind row, bottom first. */
    readonly layers: readonly LayerId[];
    /** Whether it paints nothing because it, or a folder above it, is hidden. */
    readonly hidden: boolean;
    /** Whether the reader locked it, or a folder above it: an edit skips it. */
    readonly locked: boolean;
    /** The channels its layers set or encode. */
    readonly sets: readonly Channel[];
    /**
     * Every channel its layers write: what {@link LayerReach.sets} lists, and for each label style
     * value it sets (`node.labelStyle`, `node.tooltipStyle`, `node.xlabelStyle`, an arrow
     * caption's style), each field it holds as the channel that writes that field on its own: a
     * `node.labelStyle` of `{ font: "Georgia" }` writes `node.labelFont` too. What a style editor
     * reads to tell which of its rows a layer fills.
     * @since 3.40.0
     */
    readonly writes: readonly Channel[];
}

/**
 * How many drawn elements carry one value of a channel: see {@link StylesApi.drawnValues}.
 * @since 3.40.0
 */
export interface DrawnValue {
    /** The value, as {@link StylesApi.explain} reports it for one element. */
    readonly value: unknown;
    /** How many drawn elements carry it. */
    readonly count: number;
}

/**
 * One layer and what to change about it, for {@link StylesApi.updateMany}.
 * @since 3.29.0
 */
export interface LayerPatch {
    /** The layer to change. */
    readonly id: LayerId;
    /** What to change about it, as {@link StylesApi.update} takes it. */
    readonly patch: Partial<LayerSpec>;
}

/**
 * What {@link StylesApi.updateMany} changed and what it left alone.
 * @since 3.29.0
 */
export interface UpdateManyResult {
    /** The layers changed, as they now stand, in the order of the patches. */
    readonly updated: readonly Layer[];
    /** The layers left as they were: `E_LOCKED`, the reader's lock on their row. */
    readonly skipped: readonly {
        /** The layer left as it was. */
        readonly id: LayerId;
        /** Why it was left: `E_LOCKED`, the reader locked its row. */
        readonly code: "E_LOCKED";
    }[];
}

/**
 * What `styles.showBranches` draws: a selection built from branches, the rest drawn faint or as
 * the element's base look.
 * Experimental: may change or be removed in a minor release.
 * @beta
 */
export interface BranchesView {
    /** The selection, a `union` leaf. Its branches' colors are filled when absent. */
    readonly rule: UnionLeaf;
    /** How what no branch holds is drawn: faint, or at the base look (default `"plain"`). */
    readonly rest?: "faint" | "plain";
    /**
     * A filter condition the reader is editing, by id: what it would remove stays drawn, faint,
     * while the view is shown (it still decides what is visible). Absent, nothing is held.
     * While the session's `workingGraph` option is on, nothing outside what is shown is drawn:
     * the condition is held but its removals are not drawn, and the view's `notDrawn` says so
     * (`W_HIDDEN_NOT_DRAWN`, `asked: "hold"`).
     */
    readonly hold?: string;
    /**
     * A branch to mark, by id: its members stay in its color at full strength and every other
     * branch's are drawn faint, so a reader pointing at a branch sees which elements it holds.
     * Absent, or naming no branch, nothing is marked.
     * Experimental: may change or be removed in a minor release.
     * @beta
     */
    readonly mark?: string;
    /**
     * What the view is drawn over: `"visible"` (the default) draws what the filter leaves, and
     * `"full"` lifts every filter condition while the view is shown, so a selection counted on the
     * full graph is drawn there: what the conditions remove is drawn faint, as ghosts, and a
     * branch's members are drawn in its color even when a condition removes them. What is visible
     * does not change, and nothing is recorded. While the session's `workingGraph` option is on,
     * `"full"` draws as `"visible"` does, and with a `hold` the view's `notDrawn`
     * says so (`W_HIDDEN_NOT_DRAWN`, `asked: "full"`); with no `hold`, `"full"` lifts nothing.
     * Experimental: may change or be removed in a minor release.
     * @beta
     */
    readonly base?: "visible" | "full";
    /**
     * Whether a node branch also draws the edges between its members in its color (the edges a
     * filter of those nodes would leave). Absent or false, edges keep the base look.
     * Experimental: may change or be removed in a minor release.
     * @beta
     */
    readonly edges?: boolean;
}

/**
 * What `styles.showDraft` draws a source draft's join preview in: one color for what its commit
 * would merge, one for what it would add.
 * Experimental: may change or be removed in a minor release.
 * @beta
 */
export interface DraftView {
    /** The ring's color, on each node the commit would merge into one already in the graph. */
    readonly merged: string;
    /** The fill of each node the commit would add, at its own size, and the color of each edge it would add. */
    readonly new: string;
    /**
     * A dotted border's color on each node of a space a step joins into that no row of the step
     * reached. Absent, those nodes keep the base look.
     */
    readonly untouched?: string;
    /**
     * While Before shows: the fill of each node the commit would remove, and the color of each edge
     * it would remove, both drawn at 0.4 opacity. Absent, they keep the base look.
     */
    readonly removed?: string;
    /** `"faint"` draws every element the view does not mark faint; absent or `"plain"`, at the base look. */
    readonly rest?: "faint" | "plain";
    /**
     * Elements drawn at full strength, the rest faint: one step's (by its place in `draft.steps()`)
     * or a list of element references. Read when the view is shown: show it again after the draft
     * changes.
     */
    readonly mark?:
        | {
              /** The step's place in `draft.steps()`. */
              readonly step: number;
          }
        | {
              /** The elements to mark. */
              readonly refs: readonly SourceElementRef[];
          };
    /**
     * Colors by step instead of by what the commit does: each listed step's merged nodes get a ring,
     * its new nodes a fill and its new edges a color, and, with an `untouched` color, its untouched nodes a
     * dotted border, all in the step's color; `merged`, `new` and `untouched` then draw only what no
     * listed step drew. Read when the view is shown: show it again after the draft changes.
     */
    readonly steps?: readonly {
        /** The step's place in `draft.steps()`. */
        readonly step: number;
        /** The step's color, any CSS color. */
        readonly color: string;
    }[];
    /**
     * Steps whose merged nodes get a ring of their own, drawn over every other ring: the step's color
     * from `steps`, else `merged`, at `ring` times the node's size. What the reader is deciding about
     * then reads apart from what other steps merged. Only a node every focused step that merges a node
     * merges gets it: in a join of several steps (a watchlist read through the identifiers onto
     * accounts) a node only some of them reach keeps the merged ring. Absent, no step's ring differs.
     */
    readonly focus?: {
        /** The steps, by their place in `draft.steps()`. */
        readonly steps: readonly number[];
        /** The ring's scale, a multiple of the node's size, above 0 (the merged ring is 1.4). */
        readonly ring: number;
    };
    /**
     * The size on screen each node the commit would add, or remove (drawn while Before shows, with
     * `removed`), is drawn at, as `node.size` with `node.sizeSpace: "screen"` (a node of size s covers
     * s / 50 of the view's height), so it stays in sight on a graph framed whole. Absent, such a node
     * keeps its own size.
     */
    readonly newSize?: number;
    /**
     * False draws none of what the commit changes -- no merged ring, new fill, untouched or removed mark, step
     * color or wider ring -- only `mark` at full strength and `rest`, over the graph's own style: picking
     * elements of a draft shown in its own look. Absent or true, the changes are drawn.
     */
    readonly changes?: boolean;
}

/**
 * A ring a draft view draws wider than the merged ring, and how many nodes it is drawn on: what a key beside the
 * canvas names, one row a kind.
 * Experimental: may change or be removed in a minor release.
 * @beta
 */
export interface DraftRing {
    /**
     * `"mergedAgain"`: a node two or more of the view's `steps` merge. `"focus"`: a node every step of the view's
     * `focus` merges, drawn over the other.
     */
    readonly kind: "mergedAgain" | "focus";
    /** The ring's scale, a multiple of the node's size (the merged ring is 1.4). */
    readonly scale: number;
    /** The nodes it is drawn on, each counted under the ring drawn on top. */
    readonly nodes: number;
}

/**
 * Some counts of a draft's step, element references, or the draft's untouched nodes, whose session
 * ids a draft view reads.
 * @internal
 */
export type DraftIdsQuery =
    | { readonly refs: readonly SourceElementRef[] }
    | { readonly step: number; readonly buckets: readonly string[] }
    | { readonly untouched: true };

/**
 * The style stack, the verbs that change it, and the three questions a reader asks of it.
 *
 * Everything on this surface addresses a layer by its id. Nothing on it takes an index, and
 * nothing on it returns one.
 */
export interface StylesApi {
    /**
     * Draw a selection built from branches while a reader picks: every layer of the stack is
     * suspended (kept, listed, and not an undo step), each branch's members are drawn in its color
     * at the base look (the first branch wins), and the rest is drawn faint or plain. The
     * selection ring and the hover mark stay. One view at a time: a second call replaces the
     * first, whose `end()` then does nothing. Not a layer, not saved.
     * Experimental: may change or be removed in a minor release.
     * @param view - What to draw.
     * @returns Ends the view, the stack's picture back in the same repaint; and `notDrawn`, what
     *   the view asked to draw outside what is shown (`hold`, `base: "full"`) that is not drawn
     *   because the session's `workingGraph` option is on, empty otherwise; read when it is read, so
     *   it follows the option, and empty once the view has ended (since 3.40.0).
     * @throws `E_BAD_COMMAND` for a rule that is not a valid union leaf.
     * @beta
     */
    showBranches(view: BranchesView): {
        /** Ends the view and puts the stack's picture back in the same repaint. */
        end(): void;
        /** What the view asked to draw that is not drawn while `workingGraph` is on. */
        readonly notDrawn: readonly HiddenNotDrawn[];
    };
    /**
     * Draw a displayed source draft's join preview (`draft.display(true)`, under the `source-steps`
     * experiment): every layer of the stack is suspended (kept, listed, and not an undo step), as a
     * branches view suspends it; a ring is drawn on each node the commit would merge, a fill in
     * `new` at the node's own size, in front of the edges and behind every node the graph holds (so the
     * graph the reader has stays in sight under hundreds of new nodes), on each node it would add, and each edge it
     * would add is drawn dashed, read from `graphty.draft`; with `steps`, a node two listed steps
     * merge gets a wider ring; with `removed`, what it would remove is marked while Before shows. The selection ring and the hover mark stay. It shares the one view with
     * `showBranches`: either call replaces the other's view, whose `end()` then does nothing. Not
     * a layer, not saved, and not a branches view (`showingBranches` stays false).
     * Experimental: may change or be removed in a minor release.
     * @param view - The colors.
     * @returns Ends the view, the stack's picture back in the same repaint; and `rings`, the rings it draws wider
     *   than the merged ring, read when it is read (empty once the view has ended).
     * @beta
     */
    showDraft(view: DraftView): {
        /** Ends the view, the stack's picture back in the same repaint. */
        end(): void;
        /** The rings the view draws wider than the merged ring, one a kind, each on at least one node. */
        readonly rings: readonly DraftRing[];
    };
    /**
     * The draft view drawn now, as it was given, or null: what a key beside the canvas describes.
     * Experimental: may change or be removed in a minor release.
     * @beta
     */
    readonly shownDraft: DraftView | null;
    /**
     * Whether a branches view is drawn now; `style:branches-shown-changed` tells each change.
     * Experimental: may change or be removed in a minor release.
     * @beta
     */
    readonly showingBranches: boolean;
    /**
     * The branches view drawn now, as it was given, or null: what a key or a table beside the
     * canvas describes, whichever caller drew it. `style:branches-shown-changed` tells each change,
     * a view that replaces another included.
     * Experimental: may change or be removed in a minor release.
     * @beta
     */
    readonly shownBranches: BranchesView | null;
    /**
     * Every layer in the stack, BOTTOM FIRST.
     *
     * Index 0 is the bottom, which is paint order: a layer later in the list paints over a layer
     * earlier in it. The array and the layers in it are frozen, and the same array comes back
     * until the stack changes, so `previous === next` is a valid staleness test.
     *
     * The index a layer happens to sit at is NOT its identity. Read {@link Layer.id} for that,
     * and pass the id to every other verb.
     * @returns The layers, bottom first.
     */
    list(): readonly Layer[];
    /**
     * One layer, by id.
     * @param id - The layer id.
     * @returns The layer, or undefined when the stack holds none with that id.
     */
    get(id: LayerId): Layer | undefined;
    /**
     * Check a layer specification without adding it.
     *
     * SYNCHRONOUS, and it writes nothing: this is what a form calls on every keystroke and before
     * a person presses Apply. It reports every problem it finds rather than the first, each with
     * a path into the specification and, for an expression, the character offset -- and reports
     * separately the paths that parsed but that nothing in this session answers, which are not
     * errors.
     *
     * It deliberately does not say how many elements would match. Counting is a pass over the
     * graph; that question is `session.plan()`, which is a command and says so.
     * @param spec - The layer as it would be added.
     * @returns The verdict.
     */
    validate(spec: LayerSpec): ValidationResult;
    /**
     * Add a layer.
     *
     * The element mints the id. A specification naming an element source is refused: only the
     * element owns element layers.
     * @param spec - The layer to add.
     * @param at - Which neighbor to sit next to. Neither means the top of the stack; both is
     *     refused, because a layer sits in one place.
     * @param options - A signal to cancel with, and a progress handler.
     * @returns A run that resolves with the layer as the stack now holds it, and rejects with a
     *     `GraphtyError` when the specification, the position or the source is refused.
     */
    add(spec: LayerSpec, at?: LayerPosition, options?: RunOptions): Run<Layer>;
    /**
     * Change a layer, keeping its id.
     *
     * The patch is applied over the layer's current specification, one key deep. A key present
     * with `undefined` CLEARS it, so `{ set: undefined }` drops the literal values; a key absent
     * leaves what was there. Inside `set` and `encode` the same holds for a channel: one written
     * as `undefined` is left out, so `{ set: { ...layer.set, "node.gradientColor": undefined } }`
     * takes that one value off (since 3.70.0). The merged specification is checked exactly as a new one would be,
     * so an update cannot leave a layer in a state `add` would have refused. A patch that takes
     * the last value away leaves the layer in place, painting nothing.
     * @param id - The layer to change.
     * @param patch - What to change about it.
     * @param options - A signal to cancel with, a progress handler, and `keepEmpty`.
     * @returns A run that resolves with the layer as it now stands, and rejects with
     *     `E_UNKNOWN_LAYER` for an id the stack does not hold.
     */
    update(id: LayerId, patch: Partial<LayerSpec>, options?: StyleUpdateOptions): Run<Layer>;
    /**
     * Take a layer out of the stack.
     * @param id - The layer to remove.
     * @param options - A signal to cancel with, and a progress handler.
     * @returns A run that resolves when the layer is gone, and rejects with `E_UNKNOWN_LAYER` for
     *     an id the stack does not hold.
     */
    remove(id: LayerId, options?: RunOptions): Run<void>;
    /**
     * Move a layer to another place in the stack.
     *
     * `before` names the layer this one is to sit IMMEDIATELY BELOW, in the bottom-first order
     * {@link StylesApi.list} returns -- the same reading as `insertBefore` in the DOM. `null`
     * means the top of the stack, where nothing sits above it.
     * @param id - The layer to move.
     * @param before - The layer to sit below, or null for the top of the stack.
     * @param options - A signal to cancel with, and a progress handler.
     * @returns A run that resolves when the layer has moved, and rejects with `E_UNKNOWN_LAYER`
     *     when either id is not in the stack.
     */
    move(id: LayerId, before: LayerId | null, options?: RunOptions): Run<void>;
    /**
     * Take away every layer whose source the predicate accepts.
     *
     * This is how a consumer sweeps up after itself -- every layer a run produced, every layer a
     * template applied -- without keeping its own list of what it added, which is the list that
     * goes stale.
     * @param predicate - Which sources to sweep.
     * @param options - A signal to cancel with, and a progress handler.
     * @returns A run that resolves with the ids that were removed, bottom first. An empty list
     *     when nothing matched, which is not a failure.
     */
    removeBySource(predicate: (source: LayerSource) => boolean, options?: RunOptions): Run<readonly LayerId[]>;
    /**
     * Add one row, which may paint nodes AND edges: with target `"both"` it is a node part and an
     * edge part sharing the selector, one undo step. A selector that speaks both kinds (a value
     * both carry, such as a path's `onPath`) is read by each part for its own kind; a node rule
     * reads its edges by its `edges` reading (`clipped` or `induced` for the edges between its
     * nodes, `incident` for the edges touching them). `set` and `encode` keys are channels
     * (`"edge.width"`) or bare properties (`"color"`), each going to the parts whose kind has it.
     * {@link StylesApi.remove} and {@link StylesApi.move} on either part act on the whole row;
     * {@link StylesApi.list} still returns one layer per part, each with its own `target`.
     * A row may start with no `set` and no `encode`, painting nothing until its first write.
     * @param spec - The row.
     * @param at - Which neighbor to sit next to; the top of the stack when absent.
     * @param options - A signal to cancel with, and a progress handler.
     * @returns A run that resolves with the row, and rejects with `E_BAD_COMMAND` (reason
     *     `row-channel-unknown`) for a key no part of the row has.
     */
    addRow(spec: RowSpec, at?: LayerPosition, options?: RunOptions): Run<RowParts>;
    /**
     * Write to every part of a row at once, one undo step: each `set` and `encode` key goes to the
     * parts whose kind has that channel (`color` to both, `width` to the edges), merging one key
     * deep (`undefined` clears one); `name` and `enabled` reach every part.
     * @param id - The row, or any of its parts. A layer that is no part of a row is a row of one.
     * @param write - What to write.
     * @param options - A signal to cancel with, and a progress handler.
     * @returns A run that resolves with the row, and rejects with `E_UNKNOWN_LAYER` or
     *     `E_BAD_COMMAND` (reason `row-channel-unknown`).
     */
    writeRow(id: LayerId, write: RowWrite, options?: RunOptions): Run<RowParts>;
    /**
     * The parts of the row a layer belongs to, and what they paint together.
     * @param id - The row, or any of its parts.
     * @returns The row, or undefined when the stack holds no such layer.
     */
    parts(id: LayerId): RowParts | undefined;
    /**
     * The fixed colors some rows of the tree write: set values, literal bindings and value-table
     * (`map`) entries, never a palette's or a ramp's. Two spellings of one color are one entry.
     * @param rowIds - Rows of {@link StylesApi.tree}: a layer row (both parts of a two-kind row),
     *     or a folder (every layer in it).
     * @returns One entry per color, with every layer and channel writing it, in paint order.
     * @throws A `GraphtyError` with code `E_UNKNOWN_LAYER` for an id the tree does not hold.
     * @since 3.26.0
     */
    colors(rowIds: readonly StyleRowId[]): readonly StyleColor[];
    /**
     * Write one color in place of another wherever {@link StylesApi.colors} finds it under the
     * same rows, as one undoable step. A layer the reader locked is left as it is.
     * @param rowIds - The rows, as {@link StylesApi.colors} takes them.
     * @param from - The color replaced, in any spelling.
     * @param to - The color written.
     * @param options - A signal to cancel with, and a progress handler.
     * @returns A run that resolves with the layers changed, and rejects with `E_UNKNOWN_LAYER`,
     *     or `E_BAD_COMMAND` when `from` or `to` is not a color.
     * @since 3.26.0
     */
    replaceColor(rowIds: readonly StyleRowId[], from: string, to: string, options?: RunOptions): Run<readonly Layer[]>;
    /**
     * The pairs of colors in use that fall on the same gray: what a grayscale print, or a reader
     * who sees no color, cannot tell apart. Every color the shown layers draw is checked, on
     * every color channel (fills, outlines, edges, glows, label colors), fixed colors and each
     * row of a category palette alike; a color ramp is left out, as its steps are meant to blend.
     * A row painted over by a layer above, or a layer that paints nothing now, is not in use.
     *
     * Lightness is CIE L* (0 black to 100 white, D65), and two colors collide when theirs differ
     * by less than `threshold` (default 10).
     *
     * ```ts
     * for (const { colors: [a, b], difference } of session.styles.grayCollisions()) {
     *     console.log(a.color, b.color, difference.toFixed(1));
     * }
     * ```
     * @param options - The threshold.
     * @returns Each pair once, closest first; empty when every color in use stands apart.
     * @since 3.40.0
     */
    grayCollisions(options?: StyleGrayCollisionOptions): readonly StyleGrayCollision[];
    /**
     * The layer rows some rows of the tree reach, folders walked through at every depth: what an
     * edit of "these rows" would write to, and what it would leave alone.
     *
     * ```ts
     * const reach = session.styles.layersUnder([folder.id]);
     * reach.filter((row) => row.locked).length; // how many an edit would skip
     * ```
     * @param rowIds - Rows of {@link StylesApi.tree}: layer rows and folders.
     * @returns One entry per layer row, BOTTOM FIRST (paint order), each once.
     * @throws A `GraphtyError` with code `E_UNKNOWN_LAYER` for an id the tree does not hold.
     * @since 3.29.0
     */
    layersUnder(rowIds: readonly StyleRowId[]): readonly LayerReach[];
    /**
     * Change many layers as ONE undo step and one repaint: the patches of {@link StylesApi.update},
     * each applied to its own layer. A layer the reader locked (or the element owns) is left as it
     * is and reported in `skipped`; it never fails the others.
     *
     * ```ts
     * await session.styles.updateMany(ids.map((id) => ({ id, patch: { set: { "node.color": "#0072b2" } } })));
     * ```
     * @param patches - Each layer and what to change about it, applied in order.
     * @param options - A signal, a progress handler, and `keepEmpty` (for every patch).
     * @returns A run that resolves with the layers changed and the ones skipped, and rejects with
     *     `E_UNKNOWN_LAYER` or the refusal of a patch `update` would refuse; then nothing is written.
     * @since 3.29.0
     */
    updateMany(patches: readonly LayerPatch[], options?: StyleUpdateOptions): Run<UpdateManyResult>;
    /**
     * Paint a run's measurement onto a channel. The one path an analysis layer takes.
     *
     * The layer writes itself: the path of the field, the selector that scopes the layer to
     * exactly the elements the run measured, the kind, the name and the source that records which
     * run, which algorithm and which parameters produced it. A caller supplies the run, the
     * channel and its taste, and cannot get the rest wrong.
     *
     * IT REPLACES RATHER THAN STACKS. A layer already painting this channel from this run is taken
     * over in place, keeping its id and its position, so a run that was encoded twice leaves one
     * layer and one legend block rather than two. Any other layer writing that channel is left
     * alone: an encoding replaces a derived layer, not a decision somebody made.
     *
     * A PLAIN DATA COLUMN is encoded the same way, with `column` in place of `run`. Whatever the
     * spec leaves off is chosen from what the column measures (`session.data.declare`) and
     * written into the new layer: one color per value for a categorical column, a ramp or a size
     * range of 1 to 3 for a quantitative one, the declared order for an ordinal one. A later
     * declaration or a new file never changes a layer that already exists. A column encoding adds
     * a layer; it does not replace one.
     *
     * ```ts
     * await session.styles.encode({ column: { kind: "node", name: "department" }, channel: "node.color" });
     * ```
     *
     * `values` names what each category paints, and leaves a category it does not list alone.
     * That is how each kind of node is drawn as its own model; `node.model` takes asset ids and
     * URLs, and a URL waits for its host to be allowed (`session.network`) before it is fetched:
     *
     * ```ts
     * await session.styles.encode({
     *     column: { kind: "node", name: "kind" },
     *     channel: "node.model",
     *     values: { server: "asset:server", person: "asset:person" },
     * });
     * ```
     * @param spec - The run or the column, the channel and the taste.
     * @param options - A signal to cancel with, and a progress handler.
     * @returns A run that resolves with the layer, and rejects with `E_UNKNOWN_RUN` for a run this
     *     session does not hold, `E_UNKNOWN_ATTRIBUTE` for a field or column that does not exist,
     *     `E_BAD_COMMAND` when the result has nothing per element to bind a channel to, and with
     *     the refusal's code (see {@link StylesApi.proposeEncoding}) when a column cannot be drawn
     *     on the channel by default.
     */
    encode(spec: EncodingSpec | ColumnEncodingSpec, options?: RunOptions): Run<Layer>;
    /**
     * What `encode()` would store for a spec, without storing anything: the binding, or why the
     * column or field cannot be drawn on that channel by default.
     *
     * SYNCHRONOUS and cheap: it reads the cached attribute descriptors, never the column, so a
     * menu can ask it for every column and channel on every render.
     *
     * A refusal is a coded fact whose codes `EncodingRefusalCode` lists; a run spec's refusal carries
     * the code `E_BAD_COMMAND` that `encode()` would reject with.
     *
     * `channel` may also be a shader parameter declared `varies`, by its address
     * (`"node.shaders.uncertainty-aura.intensity"`, since 3.36.0): the binding then maps onto the
     * parameter's declared range, and is written under that address in a layer's `encode`.
     * @param spec - What `encode()` would be asked.
     * @returns `{ ok: true, binding }` or `{ ok: false, refusal }`.
     * @throws A `GraphtyError` with `E_UNKNOWN_ATTRIBUTE`, `E_UNKNOWN_RUN` or `E_UNKNOWN_CHANNEL`
     *     for something that does not exist, `E_UNKNOWN_SHADER` or `E_UNKNOWN_SHADER_PARAM` for an
     *     address naming no shader or no parameter that varies.
     */
    proposeEncoding(spec: EncodingSpec | ColumnEncodingSpec | ParamEncodingSpec): EncodingProposal;
    /**
     * Paint the elements a run chose: a route, a chosen set of nodes, a chosen set of edges.
     *
     * EXCLUSIVE. Every highlight layer already in the stack is taken away first, because a second
     * route replaces the first rather than being painted over it. Which layers count as highlights
     * is read from the run's shape, so an algorithm cannot opt out of it by being called something
     * else.
     *
     * A route publishes its membership on nodes AND on edges, and one layer never paints both, so
     * this adds one layer per half the run chose. That is why it resolves with a list.
     * @param spec - The run, the field that says which elements it chose, and what they look like.
     * @param options - A signal to cancel with, and a progress handler.
     * @returns A run that resolves with the layers it added, bottom first, and rejects with
     *     `E_UNKNOWN_RUN` for a run this session does not hold and `E_BAD_COMMAND` when the run
     *     measured every element rather than choosing some, which is `encode()`'s work.
     */
    highlight(spec: HighlightSpec, options?: RunOptions): Run<readonly Layer[]>;
    /**
     * Choose the color a highlight paints when it names no style of its own.
     *
     * That covers every route and chosen set a finished run paints by itself, and every
     * `highlight()` called without `set`. A highlighted edge is still drawn three times as wide.
     * The element's own color is ultramarine `#0000AA`; a consumer whose drawings need a
     * route to stand apart from its own node colors more strongly sets its own.
     *
     * A view setting, not a step: it records nothing in the history, is not saved with the
     * styles, and changes no layer already in the stack -- only highlights painted after it.
     *
     * ```ts
     * session.styles.setHighlightColor("#000000");
     * ```
     * @param color - Any color a layer's `node.color` accepts, or undefined for the element's
     *     own.
     * @throws A `GraphtyError` with `E_BAD_COMMAND` when the color is not one a layer accepts.
     */
    setHighlightColor(color: string | undefined): void;
    /**
     * The static style `highlight()` paints on one half of the graph when it is called without
     * `set`: the session's highlight color (see {@link StylesApi.setHighlightColor}), and for an
     * edge three times the default width as well.
     *
     * A consumer that lets a reader style chosen elements by hand can start them on the same look
     * a highlight would give them.
     *
     * ```ts
     * session.styles.highlightStyle("edge"); // { "edge.color": "#0000AA", "edge.width": 24 }
     * ```
     * @param target - Nodes or edges.
     * @returns A fresh object; changing it changes nothing in the session.
     */
    highlightStyle(target: SelectorTarget): StaticStyle;
    /**
     * Which member of a style family a layer draws (see `STYLE_FAMILIES` in the catalog): a basic
     * shape, a model or a shader drawn in the shape's place; a flat fill, a gradient or a picture.
     * A style editor that offers "switch to" shows this one as chosen.
     *
     * ```ts
     * session.styles.familyMember(layer.id, "node.fill"); // "solid", "gradient" or "picture"
     * ```
     * @param layer - The layer.
     * @param family - A node or edge family's id.
     * @returns The member's id, or undefined for a layer this session does not hold or a family
     *     that is not a node or edge family.
     * @since 3.59.0
     */
    familyMember(layer: LayerId, family: StyleFamilyId): string | undefined;
    /**
     * What one member of a style family holds on a layer: its own channels' values and bindings and
     * its shader uses. An editor that lets a reader switch back to a member it left reads this
     * before {@link StylesApi.switchFamily} and hands it back as the switch's `start`.
     *
     * ```ts
     * const left = session.styles.familyValues(layer.id, "node.shape"); // the member drawn now
     * ```
     * @param layer - The layer.
     * @param family - A node or edge family's id.
     * @param member - The member's id; the one the layer draws now when left out.
     * @returns Its values, or undefined for an unknown layer, family or member.
     * @since 3.59.0
     */
    familyValues(layer: LayerId, family: StyleFamilyId, member?: string): StyleFamilyValues | undefined;
    /**
     * Switch a layer to another member of a style family, as one step: the member drawn now loses
     * its own channels (less those the new one keeps, as a model keeps its fallback shape) and its
     * shader uses, `start` is written for the new member, and everything belonging to the thing as
     * a whole (a size, an opacity) stays. The layer stays even when nothing is left on it.
     *
     * ```ts
     * await session.styles.switchFamily(layer.id, "node.fill", "gradient", {
     *     set: { "node.gradientColors": "#ff0000 #ffffff" },
     * });
     * await session.styles.switchFamily(layer.id, "node.shape", "replace", { uses: [{ shader: "sticker" }] });
     * ```
     * @param layer - The layer.
     * @param family - A node or edge family's id.
     * @param member - The member to draw.
     * @param start - What to write for it: values, bindings and shader uses. A member drawn by a
     *     shader needs its use here.
     * @param options - A signal to cancel with, and a progress handler.
     * @returns A run that resolves with the layer as it now is.
     * @throws A `GraphtyError` with `E_BAD_COMMAND` for an unknown layer, family or member.
     * @since 3.59.0
     */
    switchFamily(
        layer: LayerId,
        family: StyleFamilyId,
        member: string,
        start?: Partial<StyleFamilyValues>,
        options?: RunOptions,
    ): Run<Layer>;
    /**
     * What the element draws for a channel when no layer writes it, on the graph as it is now:
     * the channel's catalog default (`ChannelDescriptor.default`), else its off value
     * (`ChannelDescriptor.off`: a label background with no color draws none, `"none"`), except
     * where the graph decides it. An edge's head is the one such channel today: a directed edge
     * draws the catalog's default head, an undirected edge draws none (`"none"`). Asked about one
     * edge, it answers for that edge's own direction (a file can mix directed and undirected
     * edges); asked with no edge, or about an edge the session does not hold, it answers `"none"`
     * only when no edge of the graph is directed.
     *
     * A consumer that shows a reader what an unwritten field gives reads it here rather than from
     * the static catalog, which cannot know the graph.
     *
     * ```ts
     * session.styles.defaultValue("edge.arrowHead"); // "none" on an undirected graph
     * session.styles.defaultValue("edge.arrowHead", "e1"); // "none" when edge e1 is undirected
     * ```
     * Given `read`, what the same row holds for other channels, a default that depends on one of them is answered
     * for it (`drawnDefault`): an edge's support scale is "unit" once its support unit is set.
     *
     * ```ts
     * session.styles.defaultValue("edge.supportScale", undefined, (c) => (c === "edge.supportUnit" ? 2 : undefined)); // "unit"
     * ```
     * @param channel - The channel.
     * @param edge - An edge to answer for, where the edge's own direction decides the value.
     * @param read - What another channel holds where this one is unset, undefined when nothing sets it.
     * @returns The value, or undefined for a channel with neither a default nor an off value.
     */
    defaultValue(channel: Channel, edge?: EdgeId, read?: (other: Channel) => unknown): ChannelValue | undefined;
    /**
     * Paint the elements a run chose with fixed channel values, as ordinary layers: what an
     * algorithm's suggested style for a route, a chosen set of nodes or a chosen set of edges is.
     *
     * NOT EXCLUSIVE, unlike {@link StylesApi.highlight}: a mark stacks with every other layer, so
     * two algorithms' marks both stay, and the one higher in the stack wins only on the elements
     * both chose. Marking the same run's field again replaces that run's earlier mark rather than
     * stacking a second copy. Each layer is scoped to the elements whose field is `true`, so an
     * element the run did not choose is never painted.
     *
     * One layer per half the run chose and `set` names a channel of, so it resolves with a list.
     * @param spec - The run, the field that says which elements it chose, and what they look like.
     * @param options - A signal to cancel with, and a progress handler.
     * @returns A run that resolves with the layers it added, bottom first, and rejects with
     *     `E_UNKNOWN_RUN` for a run this session does not hold and `E_BAD_COMMAND` when the run
     *     measured every element rather than choosing some, or `set` names nothing to paint.
     */
    mark(spec: MarkSpec, options?: RunOptions): Run<readonly Layer[]>;
    /**
     * What the picture is telling a reader, derived from the encoding model and never from the
     * canvas.
     *
     * SYNCHRONOUS, and it measures nothing: every figure in it was worked out when the bindings
     * were prepared. It therefore exists headlessly, in a Node test, and at any export scale.
     * @returns One block per channel a layer paints from the data, BOTTOM FIRST -- the same order
     *     {@link StylesApi.list} returns. Empty when nothing is bound to paint.
     */
    legend(): readonly LegendBlock[];
    /**
     * The legend blocks of one layer: what it paints, channel by channel, read the way
     * {@link StylesApi.legend} reads it. Unlike `legend()`, a base layer is answered too, so a
     * layer list can show every layer's paint (a fixed color is one swatch). A hidden layer
     * paints nothing and answers no blocks.
     * @param id - The layer.
     * @returns One block per channel the layer paints, fixed values included.
     * @throws A `GraphtyError` with code `E_UNKNOWN_LAYER` when the stack holds no layer with that id.
     * @since 3.17.0
     */
    legendOf(id: LayerId): readonly LegendBlock[];
    /**
     * An id for a new label of a label list (`node.labels`, `edge.labels`) that no label on the
     * layer's stack uses yet, so a label added to that layer never merges into another one.
     * @param id - The layer the label is added to; its target picks the list.
     * @param taken - Ids to skip as well, such as ones already handed to labels not yet written.
     * @returns The id, such as `"label-2"`.
     * @throws A `GraphtyError` with code `E_UNKNOWN_LAYER` when the stack holds no layer with that id.
     * @example
     * ```ts
     * const labelId = session.styles.newLabelId("hubs");
     * await session.styles.update("hubs", { set: { "node.labels": [{ id: labelId, text: "Hub" }] } });
     * ```
     * @since 3.63.0
     */
    newLabelId(id: LayerId, taken?: readonly string[]): string;
    /**
     * The further labels (beside `node.label`'s own) the layers beneath one layer add to a label list, merged by
     * id the way the repaint merges them: each with the last words and the style the layers gave it, those a
     * layer switched off left out, in the order they were first added. Selectors are not read: this is what the
     * layers write, for an editor that offers a lower layer's label to restyle by its id.
     * @param target - Whose list: `"node"` reads `node.labels`, `"edge"` reads `edge.labels`.
     * @param below - The layer to read beneath; omitted, every layer of the stack is read.
     * @returns The entries, never the main label's.
     * @throws A `GraphtyError` with code `E_UNKNOWN_LAYER` when `below` names no layer on the stack.
     * @example
     * ```ts
     * const beneath = session.styles.labelsBeneath("node", "hubs");
     * await session.styles.update("hubs", { set: { "node.labels": [{ id: beneath[0].id, style: { color: "red" } }] } });
     * ```
     * @since 3.63.0
     */
    labelsBeneath(target: "node" | "edge", below?: LayerId): readonly LabelEntry[];
    /**
     * What one node draws from a layer's data spec (`node.pieData`, `node.chartData` or `node.recordData`): each
     * entry's value and its text in the entry's format, a spreading entry's parts with their colors, why the node
     * draws nothing (a code with params, null when it draws), and every category the spec yields over the layer's
     * nodes in color order. An editor shows these; it never counts, formats or colors itself.
     * @param layerId - The layer that holds the spec.
     * @param channel - The data channel.
     * @param node - The node.
     * @returns The facts.
     * @throws A `GraphtyError`: `E_UNKNOWN_LAYER` for no such layer, `E_BAD_COMMAND` when the session holds no such
     *     node. A layer that has not painted a spec on that channel (hidden, disabled, or holding none) answers
     *     `undrawn: data.notPainted` with no entries.
     * @example
     * ```ts
     * const facts = session.styles.dataFacts("animals", "node.pieData", "n1");
     * facts.entries[0].parts; // [{ key: "dog", text: "2", color: "#E69F00", ... }, ...]
     * ```
     * @since 3.68.0
     */
    dataFacts(layerId: LayerId, channel: DataChannel, node: NodeId): DataFacts;
    /**
     * A node to show as a data spec's sample: the first the layer covers that draws, the next one after `after`
     * that draws, one that draws nothing, or one with a missing entry value. Null when there is none.
     * @param layerId - The layer that holds the spec.
     * @param channel - The data channel.
     * @param find - Which node to find.
     * @param after - For "next": the node to start after; omitted, from the first.
     * @returns The node, or null (also when the layer has not painted a spec on that channel).
     * @throws `E_UNKNOWN_LAYER` for no such layer.
     * @since 3.68.0
     */
    dataSample(
        layerId: LayerId,
        channel: DataChannel,
        find: "first" | "next" | "undrawn" | "missing",
        after?: NodeId,
    ): NodeId | null;
    /**
     * Resolve once the element has finished painting everything it started for itself.
     *
     * WHY A CONSUMER NEEDS THIS. The element paints a run's suggested encoding on the run's first
     * completion, and it does so WITHOUT making the caller await the picture -- a reader who asked
     * for a measurement is waiting on the numbers, not on the repaint. The consequence is that
     * `await runs.start(...)` hands back the result while the paint is still on its way, so a
     * consumer that reads {@link StylesApi.list} or {@link StylesApi.legend} in the same turn sees
     * the picture as it stood a moment earlier and can reasonably conclude the element painted
     * nothing.
     *
     * Working that out by counting turns is coordination code, and coordination code is exactly
     * what a consumer should never have to write against this element. So the element answers the
     * question instead.
     *
     * It waits for the runs on the session's queue, the repaint of every style edit written so
     * far, and the repaint passes asked for by the time those are done, such as the one a
     * selection or pointer change asks for (`selection.apply`, `hover`, `previewHover`). Passes
     * asked for later are not waited for, so steady pointer input cannot keep it from resolving.
     * A layer that selects the members of a live set is waited for too: after the graph changes,
     * the set's new membership is resolved and painted before it resolves.
     * @returns A promise that resolves when the work listed above has finished.
     */
    settled(): Promise<void>;
    /**
     * Why one element looks the way it does: what it is painted, which layer painted each part of
     * it, and whether a person may change any of it where they are looking.
     *
     * SYNCHRONOUS. It walks the stack once for one element with the same closures the repaint ran,
     * so it is not a second reading of the merge that can drift from the first.
     * @param target - The node or the edge to explain.
     * @returns The merged style, who contributed what, and which channels are editable.
     * @throws A `GraphtyError` with code `E_BAD_COMMAND` when the session holds no such element.
     */
    explain(target: ExplainTarget): StyleExplanation;
    /**
     * How several elements look, channel by channel: whether they agree, and on what.
     *
     * The several-elements counterpart of {@link StylesApi.explain}, read through the same walk
     * over the stack, so it says about each element what an explanation of that element says.
     * Two elements agree on a channel only when they carry the same value AND the same layer
     * decided it. The answer is counts, never lists of ids, and it costs one pass over the scope.
     * Over `"graph"` or `"selection"` the answer is kept: asked again before the stack, the data, a
     * run, the selection or an element's state changes, it is returned without another pass.
     * On a list channel (`node.pieColors`) the value is the whole list as the layers resolve it,
     * items a layer changed by their address (`"node.pieColors.1"`) included; an editor that
     * changes one item reads the item there and writes it back by its address.
     * @param scope - The elements to read: the selection, a kept set, a list of node ids, or any
     *     other scope the session resolves.
     * @param channel - One channel to restrict the answer to. Absent, every channel something
     *     painted is answered.
     * @param options - What else to read.
     * @param options.below - A row of {@link StylesApi.tree}. Given, the answer reads only the
     *     layers beneath that row, so it is what
     *     those elements would look like without the row and everything above it: the value a
     *     panel shows as an empty field's placeholder. Beneath the bottom row it is the element's
     *     own floor. Since 3.26.0.
     * @param options.over - A row of {@link StylesApi.tree}. Given, the answer reads only the
     *     elements of `scope` that row matches, so `{ below: row, over: row }` is what lies beneath
     *     the row on its own elements. When the row matches none of them (Selected with nothing
     *     selected, Hovered), it reads the elements of the row's kinds through only the layers whose
     *     selector matches every element -- what an element would get on entering the row -- and
     *     says so in {@link StyleAgreement.readOver}. Since 3.26.0.
     * @param options.compare - `"layer"` folds the elements by the layer that decided each channel,
     *     whatever value it painted: a channel is `"agree"` when one layer decides every painted
     *     element, and each share stands for one layer, its `value` the first one met. For a reader
     *     that asks only who decides a channel and how often (a label read from each node's name
     *     paints 50,000 different values, and comparing them is most of the read). Since 3.40.0.
     * @returns Per channel, the value and deciding layer they all share or how they split, and how
     *     many elements nothing painted on it.
     * @throws A `GraphtyError` with code `E_UNKNOWN_CHANNEL` when `channel` names no channel, and
     *     `E_UNKNOWN_LAYER` when `below` or `over` names no row.
     */
    agreement(scope: Scope, channel?: Channel, options?: AgreementOptions): StyleAgreement;
    /**
     * What a binding would paint, read before it is written: the bins of its scale over the
     * channel's kind of element, how many elements fall in each and what each paints, where a
     * stepped scale changes step, and how many elements sit below or above the domain, carry no
     * value, or carry one the scale has no place for.
     *
     * Prepared exactly as the repaint prepares a written binding (the session's default palettes
     * filled in the same way), so a layer written with this binding paints what the preview said.
     * Counts only, in one pass over the elements of the channel's kind: those the filters show
     * while `session.workingGraph` is on (the default), every element while it is off.
     * @param binding - The binding, as it would be written: `{ by, scale, palette or stops, ... }`.
     * @param options - Where to read it.
     * @param options.channel - The channel it would paint.
     * @param options.bins - How many bins to cut a numeric domain into (20 when absent); a scale of
     *     categories has one bin per category.
     * @param options.span - What the numeric bins span: `"domain"` (the default) cuts the
     *     binding's domain; `"data"` cuts the values' whole extent together with the domain, for an
     *     editor whose axis must stay put while the domain moves inside it (since 3.26.0).
     * @param options.within - A layer: the bins count only the elements it selects, while the scale
     *     is still the channel's whole kind's, so each bin paints what the binding would paint written into
     *     that layer. A layer of the other kind counts nothing (since 3.29.0).
     * @returns The preview.
     * @throws A `GraphtyError`: `E_UNKNOWN_CHANNEL` for a channel the element does not have,
     *     `E_UNKNOWN_LAYER` for a `within` the stack does not hold,
     *     `E_BAD_COMMAND` for a binding that reads no value, `E_BAD_LAYER`, `E_UNKNOWN_SCALE`,
     *     `E_UNKNOWN_PALETTE` or `E_CAP_EXCEEDED` for one the channel cannot take, as writing it
     *     would.
     * @since 3.26.0
     */
    preview(
        binding: RuleBinding,
        options: {
            readonly channel: Channel;
            readonly bins?: number;
            readonly span?: PreviewSpan;
            readonly within?: LayerId;
        },
    ): BindingPreview;
    /**
     * What a binding paints for each of `count` items taken in order -- one value per layer of a
     * folder, per row of a list -- without reading any data: item `i` is read as the value `i`.
     * The same palettes, ranges, choices and overflow policies as a written binding, so "a
     * palette across these 8 layers" or "a size from 1 to 3 across them" is one call, and each
     * value can be written as a plain literal.
     *
     * ```ts
     * const { values } = session.styles.sequence({ palette: "okabe-ito" }, { channel: "node.color", count: 8 });
     * ```
     *
     * A color or a list value (a shape, a line pattern) reads the items as categories, in order
     * (scale `"ordinal"` unless the binding names one): item `i` takes the palette's `i`-th color
     * or the channel's `i`-th value, and past the palette the binding's `overflow` decides
     * (`"extend"`, or `"shape"` / `"pattern"`, whose second cue comes back in `cue`). A number reads
     * them as amounts spread evenly over the binding's `range` (the channel's default range when
     * absent), first item at its first end; a single item takes the first end.
     * @param binding - The binding without `by`: `{ palette, range, choices, overflow, ... }`.
     * @param options - What to paint.
     * @param options.channel - The channel.
     * @param options.count - How many items.
     * @returns One value per item, first item first, and the overflow's second cue.
     * @throws A `GraphtyError`: `E_UNKNOWN_CHANNEL`, `E_BAD_LAYER`, `E_UNKNOWN_SCALE`,
     *     `E_UNKNOWN_PALETTE` or `E_CAP_EXCEEDED` for a binding the channel cannot take, as writing
     *     it would.
     * @since 3.30.0
     */
    sequence(
        binding: Omit<RuleBinding, "by">,
        options: { readonly channel: Channel; readonly count: number },
    ): StyleSequence;
    /**
     * Several layers read as the groups of one binding across them, so a group editor built for a
     * data value's groups (`styles.groups`) lists layers the same way: each layer is one group,
     * top of the stack first, with its name, how many elements it matches, whether it is hidden,
     * its own entry and what the binding paints it ({@link StylesApi.sequence}, item i being the
     * i-th layer). Writes nothing: give each layer its `paints` as plain values to apply it.
     *
     * ```ts
     * const groups = session.styles.layerGroups(folderLayerIds, { palette: "okabe-ito" }, { channel: "node.color" });
     * groups[0].paints["node.color"]; // the top layer's colour
     * ```
     *
     * The binding's `map` is keyed by layer id: an entry gives that layer its own value in place of
     * the sequence's, and comes back in `entries`.
     * @param ids - The layers, in any order.
     * @param binding - The binding without `by`, as {@link StylesApi.sequence} takes it.
     * @param options - What to paint.
     * @param options.channel - The channel.
     * @returns One group per layer, top first.
     * @throws A `GraphtyError`: `E_UNKNOWN_LAYER` for an id the stack does not hold, and what
     *     {@link StylesApi.sequence} throws for a binding the channel cannot take.
     * @since 3.30.0
     */
    layerGroups(
        ids: readonly LayerId[],
        binding: Omit<RuleBinding, "by">,
        options: { readonly channel: Channel },
    ): readonly LayerGroup[];
    /**
     * How many elements one layer covers, and on how many it decides each channel it writes.
     *
     * Read through the same walk over the stack as {@link StylesApi.explain} and
     * {@link StylesApi.agreement}, so the three never disagree. Counts only, in one pass over the
     * layer's kind of element. Re-read it when `revision` would change: on `style:changed`, and
     * after a data or run change.
     * @param id - The layer.
     * @param options - How to count.
     * @param options.scope - Which elements are counted (since 3.40.0): `"graph"` the whole graph,
     *     `"visible"` only what the filter and the time window leave shown. Absent, the whole
     *     graph, or what is shown while the session reads the working graph.
     * @returns What it matches, where it wins each channel, and what it could not paint.
     * @throws A `GraphtyError` with code `E_UNKNOWN_LAYER` when the stack holds no layer with that id.
     * @since 3.16.0
     */
    counts(id: LayerId, options?: { readonly scope?: "graph" | "visible" }): StyleCounts;
    /**
     * The values one channel is drawn with across the graph, and how many drawn elements carry
     * each, most first: what a value picker lists as "in this graph". Elements a filter hides and
     * elements nothing paints on the channel are left out; one value decided by several layers is
     * one entry. Read through the same walk as {@link StylesApi.agreement}, so the two never
     * disagree, and kept until the stack, the data, a run or an element's state changes.
     *
     * ```ts
     * session.styles.drawnValues("node.shape"); // [{ value: "box", count: 40 }, { value: "sphere", count: 2 }]
     * ```
     * @param channel - The channel.
     * @returns One entry per value, most elements first.
     * @throws A `GraphtyError` with code `E_UNKNOWN_CHANNEL` when `channel` names no channel.
     * @since 3.40.0
     */
    drawnValues(channel: Channel): readonly DrawnValue[];
    /**
     * How many of the elements a layer's rule matches are drawn now: `counts(id).matched` less those
     * a filter hides.
     * @param id - The layer.
     * @returns The count.
     */
    drawnCount(id: LayerId): number;
    /**
     * Turn a rule into the fixed value it currently produces, so a person can then edit it.
     *
     * THE PAIRED VERB OF {@link StylesApi.explain}, which reports a channel worked out from the
     * data as not editable: a control offered there would take a value, write it, and be painted
     * over by the rule on the same repaint. This takes the value the rule produces and writes it
     * as a literal, which is what makes the control honest.
     * @param id - The layer carrying the rule.
     * @param channel - The channel the rule paints.
     * @param at - The element whose painted value to fix on. Absent, the rule is asked about the
     *     largest group it found or the middle of the extent it measured, so the fixed value is a
     *     value out of this picture rather than an invented one.
     * @param options - A signal to cancel with, and a progress handler.
     * @returns A run that resolves with the layer as it now stands, and rejects with
     *     `E_UNKNOWN_LAYER` for an id the stack does not hold, and `E_BAD_COMMAND` when that layer
     *     works the channel out from nothing.
     */
    resolveToStatic(id: LayerId, channel: Channel, at?: ExplainTarget, options?: RunOptions): Run<Layer>;
    /**
     * Hide or show the paint of one value of a layer's encoding -- one group of a community run's
     * colors, say -- as one undoable step that is saved with the project.
     *
     * The value is hidden in `channel` and in every other channel of the layer that reads the same
     * field, so a group drawn by color and shape disappears from both; a channel reading another
     * field is left alone, because a value of one field is not the same value in another. An
     * element carrying it is drawn as the layers beneath paint it, as an unmeasured element is.
     * The legend keeps the value's row, marked `hidden`, with the color it comes back in. Values
     * are compared as the legend spells them, so `0` and `"0"` are the same group; pass the
     * `channel` and a swatch `value` of a legend block, or the `group` of a run summary's group.
     * @param id - The layer, such as the one `encode()` returned.
     * @param channel - The channel whose value it is, such as a legend block's `channel`.
     * @param value - The value to hide or show.
     * @param hidden - True to hide it, false to paint it again.
     * @param options - A signal to cancel with, and a progress handler.
     * @returns A run that resolves with the layer as it now stands (its bindings' `hidden` lists),
     *     and rejects with `E_UNKNOWN_LAYER` for an id the stack does not hold, and
     *     `E_BAD_COMMAND` when the layer does not encode `channel` from the data.
     */
    setValueHidden(
        id: LayerId,
        channel: Channel,
        value: string | number | boolean,
        hidden: boolean,
        options?: RunOptions,
    ): Run<Layer>;
    /**
     * The values one channel of a layer paints by category -- a community run's groups, a data
     * column's values -- largest group first, from what the last repaint painted: each value, how
     * many of the layer's elements carry it, whether it is hidden, and its value-table entry.
     *
     * When a run re-runs, a group the run made up is matched to the new group sharing most of its
     * members, and every layer's entries, hidden values and rule conditions naming it follow it; a
     * value that is a name is matched by name; what matched nothing is reported in the layer's
     * `unmatched` as codes.
     * @param id - The layer.
     * @param channel - The channel, such as `"node.color"`.
     * @returns The values; none when the layer does not paint the channel by category.
     * @throws `E_UNKNOWN_LAYER` for an id the stack does not hold.
     */
    categories(id: LayerId, channel: Channel): readonly ValueCategory[];
    /**
     * Every value a layer paints by one category path, with what each channel paints it: one read
     * for a group editor that shows a group's color, shape and text together. Largest first, with
     * each value's count, hidden state, name and per-channel value-table entries.
     *
     * ```ts
     * const groups = session.styles.groups(layer.id, "results.louvain.group");
     * groups[0].entries["node.shape"]; // "box", when the largest group has a shape entry
     * ```
     * @param id - The layer.
     * @param path - The category path, such as `results.<run>.group`.
     * @returns The values; none when no channel of the layer reads the path by category.
     * @throws `E_UNKNOWN_LAYER` for an id the stack does not hold.
     * @since 3.26.0
     */
    groups(id: LayerId, path: Path): readonly ValueGroup[];
    /**
     * Write several value-table entries of one category path as one undoable step: several groups,
     * several channels. A channel the layer does not yet vary by the path is bound to it, and every
     * value without an entry keeps the one value the layer painted that channel before (its set
     * value, else the channel's default) as the binding's `otherwise`.
     *
     * ```ts
     * await session.styles.setValueEntries(layer.id, "results.louvain.group", [
     *     { channel: "node.shape", value: 3, entry: "box" },
     *     { channel: "node.label", value: 3, entry: "Students" },
     * ]);
     * ```
     * @param id - The layer.
     * @param by - The category path every write is a value of.
     * @param writes - The writes, applied in order.
     * @param options - A signal to cancel with, and a progress handler.
     * @returns A run that resolves with the layer, and rejects with `E_BAD_COMMAND` when a channel
     *   already varies by another path (`details.reason` `"bound-to-other-path"`) or an entry is
     *   not a text or a number (`"bad-entry"`), `E_UNKNOWN_LAYER` and `E_LOCKED`.
     * @since 3.26.0
     */
    setValueEntries(id: LayerId, by: Path, writes: readonly ValueEntryWrite[], options?: RunOptions): Run<Layer>;
    /**
     * Fold the small groups of one category path into one Other group, in every channel of the
     * layer that reads the path, as one undoable step: a group with fewer elements than `below`
     * paints what Other paints (a color paints the Other gray; any other channel the one value
     * it paints every group without an entry). A channel bound to the path later folds the same
     * way. `styles.groups` lists the folded groups last, marked `folded`.
     *
     * ```ts
     * await session.styles.setFoldBelow(layer.id, "results.louvain.group", 3); // under 3 nodes
     * await session.styles.setFoldBelow(layer.id, "results.louvain.group", undefined); // unfold
     * ```
     * @param id - The layer.
     * @param by - The category path.
     * @param below - Fold groups with fewer elements than this, a whole number of 1 or more;
     *   undefined unfolds every group.
     * @param options - A signal to cancel with, and a progress handler.
     * @returns A run that resolves with the layer, and rejects with `E_BAD_COMMAND` when no channel
     *   of the layer reads the path (`details.reason` `"not-bound"`) or `below` is not a whole
     *   number of 1 or more (`"bad-threshold"`), `E_UNKNOWN_LAYER` and `E_LOCKED`.
     * @since 3.27.0
     */
    setFoldBelow(id: LayerId, by: Path, below: number | undefined, options?: RunOptions): Run<Layer>;
    /**
     * Reorder or remove items of parallel list channels on one layer, as one undoable step: each list the layer
     * holds, and every item value and item binding (`node.stripeColors.1`) of those channels, moves with its item.
     * `order[newIndex]` is the old index of the item that goes there; an old index left out is removed, with its item
     * values and bindings.
     *
     * ```ts
     * // Move a node's third stripe first, with its size, opacity and any binding on them.
     * const lists = ["node.stripeColors", "node.stripeSizes", "node.stripeOpacities"] as const;
     * await session.styles.moveListItems(layer.id, lists, [2, 0, 1]);
     * ```
     * @param id - The layer.
     * @param channels - The parallel list channels (each a channel whose descriptor has `listOf`).
     * @param order - The old index of each new place.
     * @param options - A signal to cancel with, and a progress handler.
     * @returns A run that resolves with the layer, and rejects with `E_BAD_COMMAND` when a channel is not a list
     *   (`details.reason` `"not-a-list"`) or the order is not distinct whole numbers from 0 (`"bad-order"`),
     *   `E_UNKNOWN_LAYER`, `E_PROTECTED` and `E_LOCKED`.
     * @since 3.69.0
     */
    moveListItems(
        id: LayerId,
        channels: readonly Channel[],
        order: readonly number[],
        options?: RunOptions,
    ): Run<Layer>;
    /**
     * The value one node or edge carries for a path, read the way a layer reads it: which group of
     * `results.louvain.group` the selected node is in, say, so a group list can put it first.
     *
     * ```ts
     * session.styles.valueAt({ node: "Valjean" }, "results.louvain.group"); // 3
     * ```
     * @param target - The node or the edge.
     * @param path - The path, such as `results.<run>.group` or `data.dept`.
     * @returns The value, or undefined when the element carries none.
     * @throws `E_BAD_COMMAND` when the session holds no such element.
     * @since 3.27.0
     */
    valueAt(target: ExplainTarget, path: Path): unknown;
    /**
     * Set what one value of a categorical binding paints, or let it follow the palette again, as
     * one undoable step: an entry in the binding's value table (its `map`). A palette change
     * reaches every value without an entry and leaves the entries alone.
     * @param id - The layer.
     * @param channel - A channel the layer paints from a value, such as `"node.color"`.
     * @param value - The value, as {@link ValueCategory.value} spells it.
     * @param entry - What the value paints, or undefined to clear the entry.
     * @param options - A signal to cancel with, and a progress handler.
     * @returns A run that resolves with the layer, and rejects with `E_BAD_COMMAND` when the layer
     *   does not paint `channel` from a value (`details.reason` `"not-bound"`) or the entry is not
     *   a text or a number (`"bad-entry"`), `E_UNKNOWN_LAYER` and `E_LOCKED`.
     */
    setValueEntry(
        id: LayerId,
        channel: Channel,
        value: string | number | boolean,
        entry: ChannelValue | undefined,
        options?: RunOptions,
    ): Run<Layer>;
    /**
     * Add a saved stack of layers to this one.
     *
     * THREE OUTCOMES PER LAYER, AND ALL THREE ARE REPORTED. A layer whose paths this session
     * answers is applied and paints. A layer whose paths nothing answers is added DISABLED and
     * reported in `unbound` with what it needs -- never dropped in silence, and never left enabled
     * to match nothing, because a confident empty screen reads exactly like a correct answer of
     * zero. A layer the element would refuse outright takes the whole document down, so an import
     * either lands or leaves the stack exactly as it was.
     * @param document - The layers to add, bottom first, as {@link StylesApi.toDocument} writes
     *     them.
     * @param options - What to record as the template, a signal to cancel with, and a progress
     *     handler.
     * @returns A run that resolves with what bound and what did not, and rejects with
     *     `E_BAD_LAYER` for a malformed layer and `E_UNSUPPORTED` for a palette this element does
     *     not have.
     */
    applyTemplate(document: StyleDocument, options?: TemplateOptions): Run<TemplateReport>;
    /**
     * The stack as a portable document, for saving, sharing and applying to another dataset.
     *
     * SYNCHRONOUS. It holds every layer, a new project's default look (the Everything row, an
     * ordinary row) included, and says so with `defaultLookInLayers: true`. Applied with
     * {@link StylesApi.applyTemplate}, such a document's floor (its bottom row, when it selects
     * everything) takes the place of the stack's floor, so the stack keeps one base look.
     *
     * It carries the text of every shader the project holds (`shaders`), so it opens the same on a
     * build that no longer ships a shader it used. A layer use, an encode key or the background
     * naming a shader the project does not hold is reported in `problems` as `shader.not-saved`.
     * @returns The document, bottom first.
     */
    toDocument(): StyleDocument;
    /**
     * The style tree: the consumer's layers as rows, with folders, pins, the reader's locks and
     * hidden rows, BOTTOM FIRST at every level.
     *
     * Flattening it gives the consumer's layers in exactly {@link StylesApi.list}'s order, so the
     * tree order is the paint order. A new project's default look is a row like any other.
     * Within one folder, rows pinned to the bottom come first and rows pinned to the top last. A
     * folder's eye and lock reach every row in it. The same array comes back until the stack
     * changes.
     * @returns The top-level rows, bottom first.
     */
    tree(): readonly StyleRow[];
    /**
     * Add an empty folder.
     * @param name - What to call it.
     * @param at - The folder to put it in and its index there, bottom first; the top of the
     *     unpinned top-level rows when absent.
     * @param options - A signal to cancel with, and a progress handler.
     * @returns A run that resolves with the folder's row, and rejects with `E_UNKNOWN_LAYER` for a
     *     parent the tree does not hold and `E_BAD_COMMAND` for a parent that is not a folder.
     */
    addFolder(name: string, at?: StyleRowPlace, options?: RunOptions): Run<StyleRow>;
    /**
     * Rename a row: a folder, or a layer (which renames the layer). Allowed on a locked row.
     * @param id - The row.
     * @param name - The new name.
     * @param options - A signal to cancel with, and a progress handler.
     * @returns A run that resolves with the row, and rejects with `E_UNKNOWN_LAYER` for a row the
     *     tree does not hold.
     */
    renameRow(id: StyleRowId, name: string, options?: RunOptions): Run<StyleRow>;
    /**
     * The palettes a person saved in the project, in the order saved. They are listed in
     * `session.catalog.palettes()` after the element's own, a binding names one by its id
     * (`palette`), and they are saved with the project and in {@link StylesApi.toDocument}; a style
     * document applied adds the ones it carries.
     * @returns The palettes; the same array until they change.
     * @since 3.40.0
     */
    savedPalettes(): readonly SavedPalette[];
    /**
     * Save a palette in the project, as one undoable step. Nothing on the canvas changes until a
     * binding names it.
     * @param palette - Its name and two or more CSS colors, lowest first; optionally its kind (a
     *     sequential ramp by default) and where each color sits along the ramp, 0 to 1, for a
     *     gradient shaped by moving its stops.
     * @param options - A signal to cancel with, and a progress handler.
     * @returns A run that resolves with the saved palette, and rejects with `E_BAD_COMMAND` for an
     *     empty name, colors that are not two or more colors, or positions that are not one number
     *     from 0 to 1 per color.
     * @example
     * const harbor = await session.styles.savePalette({ name: "Harbor", colors: ["#0b1d51", "#f2a65a"] });
     * await session.styles.update(layerId, { encode: { "node.color": { by: "data.score", palette: harbor.id } } });
     * @since 3.40.0
     */
    savePalette(palette: PaletteToSave, options?: RunOptions): Run<SavedPalette>;
    /**
     * Remove a saved palette, as one undoable step.
     * @param id - The palette.
     * @param options - A signal to cancel with, and a progress handler.
     * @returns A run that rejects with `E_BAD_COMMAND` for an id the project does not hold, or one
     *     a layer still paints with (`details.layers` names them).
     * @since 3.40.0
     */
    removeSavedPalette(id: string, options?: RunOptions): Run<void>;
    /**
     * Move a row, with everything in it, to a folder (or the top level) and an index there. The
     * layers it holds move in the paint order with it.
     * @param id - The row.
     * @param to - The folder and the index, bottom first, counted without the row itself. A pinned
     *     row stays in its pin band.
     * @param options - A signal to cancel with, and a progress handler.
     * @returns A run that resolves with the row, and rejects with `E_UNKNOWN_LAYER` for a row or
     *     parent the tree does not hold, and `E_BAD_COMMAND` for a parent that is not a folder or
     *     lies inside the row.
     */
    moveRow(id: StyleRowId, to: StyleRowPlace, options?: RunOptions): Run<StyleRow>;
    /**
     * Pin a row to the top or the bottom of its folder, or unpin it. A row pinned to the bottom
     * stays beneath every unpinned row, including those added later.
     * @param id - The row.
     * @param pin - Where to pin it.
     * @param options - A signal to cancel with, and a progress handler.
     * @returns A run that resolves with the row.
     */
    pinRow(id: StyleRowId, pin: StyleRowPin, options?: RunOptions): Run<StyleRow>;
    /**
     * Set the reader's lock on a row. While it, or a folder holding it, is locked, `update` (and
     * every verb that changes a layer's look) refuses the layer with `E_LOCKED`. Renaming, moving,
     * pinning, hiding and deleting still work.
     * @param id - The row.
     * @param locked - True to lock it.
     * @param options - A signal to cancel with, and a progress handler.
     * @returns A run that resolves with the row.
     */
    lockRow(id: StyleRowId, locked: boolean, options?: RunOptions): Run<StyleRow>;
    /**
     * Hide or show a row. A hidden row, and every row in a hidden folder, paints nothing and keeps
     * its place; {@link StylesApi.list} still reports its layers as their authors wrote them.
     * @param id - The row.
     * @param hidden - True to hide it.
     * @param options - A signal to cancel with, and a progress handler.
     * @returns A run that resolves with the row.
     */
    hideRow(id: StyleRowId, hidden: boolean, options?: RunOptions): Run<StyleRow>;
    /**
     * Delete a row: a layer, or a folder with every row and layer in it.
     * @param id - The row.
     * @param options - A signal to cancel with, and a progress handler.
     * @returns A run that resolves with the ids of the layers removed, bottom first.
     */
    deleteRow(id: StyleRowId, options?: RunOptions): Run<readonly LayerId[]>;
    /**
     * Copy a layer row whole, just above itself in the same folder, as one undo step: every part
     * (both parts of a row that paints nodes and edges), with its selector, values, bindings,
     * source and `userData`, and the row's pin, lock and eye. The copy gets new ids.
     * @param id - The layer row; a folder is refused.
     * @param name - The copy's name; the source's when absent.
     * @param options - A signal to cancel with, and a progress handler.
     * @returns A run that resolves with the copy, and rejects with `E_UNKNOWN_LAYER` for a row the
     *     tree does not hold and `E_BAD_COMMAND` for a folder.
     */
    duplicateRow(id: StyleRowId, name?: string, options?: RunOptions): Run<RowParts>;
    /**
     * The stack as a style file: {@link StylesApi.toDocument} marked `kind: "graphty-style"`, the
     * same member a project file holds. It carries the layers (and the palettes they name) and
     * nothing else -- no data, no ids, no runs -- so it styles another dataset that has the same
     * columns. Apply one with {@link StylesApi.applyTemplate}.
     * @returns The style file.
     * @since 3.30.0
     */
    toFile(): StyleFileDocument;
    /**
     * Choose the palette a color binding uses when it names none, one per palette kind: a
     * binding on groups takes the categorical default, one on amounts the sequential default, and
     * one with a `midpoint` the diverging default. A kind left out keeps its current default.
     *
     * RESOLVED WHEN A LAYER IS WRITTEN: a binding that names no palette records the default's id,
     * so a saved document always names a concrete palette. The call therefore belongs before the
     * layers are added. A later call leaves the layers that took the previous default as they are
     * and logs a warning naming them; with `reapply: true` it re-resolves those layers instead.
     * A layer that names its palette is never touched.
     * @param palettes - The palette id per kind. Each must name a palette of that kind.
     * @param options - How a late call treats the layers already written.
     * @param options.reapply - True re-resolves the layers that took the previous default.
     * @returns Settles once every re-resolved layer has been written and painted, at once when
     *   there is none. Rejects with the first layer update's error; a layer whose update failed
     *   keeps the previous default and counts as having taken it, so a later call retries it.
     * @throws `E_UNKNOWN_PALETTE` for an id no palette answers to, `E_BAD_COMMAND` for a palette
     *   of the wrong kind or a slot that is not a palette kind.
     */
    setDefaultPalettes(palettes: DefaultPalettes, options?: { readonly reapply?: boolean }): Promise<void>;
}

/** A style file: the layers alone, as {@link StylesApi.toFile} writes it. */
export interface StyleFileDocument extends StyleDocument {
    /** Always `"graphty-style"`: marks the document as a style file. */
    readonly kind: "graphty-style";
}

/** The palette a color binding naming none uses, per palette kind. */
export interface DefaultPalettes {
    /** The id of the categorical palette a binding on groups uses; absent keeps the current one. */
    readonly categorical?: string;
    /** The id of the sequential palette a binding on amounts uses; absent keeps the current one. */
    readonly sequential?: string;
    /** The id of the diverging palette a binding with a `midpoint` uses; absent keeps the current one. */
    readonly diverging?: string;
}

/**
 * The style stack as the session holds it: the consumer surface, plus the compiled form.
 *
 * `compiled()` is separate rather than folded into `list()` because the two shapes disagree on
 * purpose. A consumer reads layers as data; a repaint needs the predicate that was built when the
 * layer was added, and a consumer has no business holding one.
 */
export interface SessionStylesApi extends StylesApi {
    /**
     * The stack with every selector already compiled, BOTTOM FIRST.
     *
     * What a renderer binding to this session reads when it paints from scratch -- a first draw,
     * a dataset change, a resumed view -- rather than from the dirty set an edit hands it.
     * @returns The compiled layers, bottom first.
     */
    compiled(): readonly CompiledLayer[];
    /** Work the shown draft view's layers out again from the draft as it is drawn now, repainting nothing. */
    refreshDraftView(): void;
    /**
     * Whether the page's own code named this model URL, in a layer it added or updated directly
     * (`styles.add`, `styles.update`). Only such a URL is fetched without the page allowing its
     * host; a URL from a project file, a template, an AI command, suggested styles, an encoding or
     * an expression is not (design/rendering/node-models.md, section 2.6).
     * @param url - The URL as the layer named it.
     * @returns True when code named it.
     */
    modelUrlFromCode(url: string): boolean;
}

/** What one change to the stack was, as a host mirrors it onto an event. */
export interface StyleChange {
    /** Which verb produced it. */
    readonly reason: RepaintReason;
    /** The layers it touched, bottom first. */
    readonly layers: readonly LayerId[];
    /**
     * How much the pass that drew this change repainted, or null when no renderer is bound to
     * this session. When one pass covers several edits (a color picker's drag, a held undo),
     * each edit's change carries that pass's whole report.
     */
    readonly painted: RepaintReport | null;
    /**
     * The paths the changed layers read that nothing in this session answers.
     *
     * Not a failure: a selector naming a run that has not been started is a correct selector over
     * a session that will answer it later. It is reported so a consumer can say why a layer
     * paints nothing instead of showing a confident empty screen.
     */
    readonly unresolvedPaths: readonly Path[];
    /**
     * What the changed layers will paint nothing for, as codes; see
     * {@link ValidationResult.warnings}. Empty for an undo, a redo, a restore or a rollback.
     */
    readonly warnings: readonly CodedFact<GraphtyWarningCode>[];
    /**
     * What moved the stack: an edit (`"command"`), or an undo, a redo, a restore or a rollback,
     * which each publish one change per step they passed.
     */
    readonly cause: HistoryCause;
}

/**
 * Every `style:changed` one repaint published, told once after the last of them.
 *
 * One pass can carry many edits -- a grouping run adds a layer per group, a held undo passes
 * several steps -- and `style:changed` tells each one. A consumer that only re-reads what the
 * stack draws (`styles.legend()`, `styles.counts()`) listens here instead and reads once.
 * @since 3.36.0
 */
export interface StyleBatchChange {
    /** How many `style:changed` events this batch closes; at least 1. */
    readonly edits: number;
    /** Every layer those edits touched, each once, in the order the edits named them. */
    readonly layers: readonly LayerId[];
    /** What moved the stack: the cause of the batch's last edit. */
    readonly cause: HistoryCause;
}

/** Everything the style stack is built from. */
export interface StylesSources {
    /**
     * What the session can answer about one element, which is what a selector compiles against.
     *
     * Read per element by the predicate rather than captured, so a compiled layer stays correct
     * across a freeze that renumbers the index space.
     */
    readonly elements: SelectorSource;
    /** See {@link LayerCheckOptions.admitScope}. */
    readonly admitScope?: LayerCheckOptions["admitScope"];
    /** See {@link LayerCheckOptions.admitRule}. */
    readonly admitRule?: LayerCheckOptions["admitRule"];
    /**
     * The row a new project's look starts from, written once at construction as an ordinary row:
     * it takes every operation any row takes.
     */
    readonly base?: RowSpec;
    /**
     * Element layers painted above the whole stack and never part of it: not listed, saved or
     * undone (the selection's ring while the starting rows are off). Answer the same array until
     * they change: each new one is compiled once.
     */
    readonly transient?: () => readonly LayerSpec[];
    /** Which paths this session answers. Absent means it cannot say, and none are reported. */
    readonly paths?: PathDirectory;
    /**
     * Whether any edge of the graph is directed now, which decides whether an edge draws a head
     * when no layer sets one.
     */
    readonly directed?: () => boolean;
    /** See {@link ExplainSources.edgeDirected}. */
    readonly edgeDirected?: (edge: number) => boolean;
    /** Whether `edge.lift` draws now: a flat layout in the 3D view. See {@link ExplainSources.liftDrawn}. */
    readonly liftDrawn?: () => boolean;
    /** The scales a binding may name. Absent builds a registry holding the built-ins. */
    readonly scales?: ScaleRegistry;
    /**
     * Where a run is looked up, for the two verbs that take one.
     *
     * Absent, `encode()` and `highlight()` refuse with `E_UNSUPPORTED`: a session that cannot
     * resolve a run cannot write a layer bound to one, and writing a layer bound to a run it never
     * checked would produce a selector that matches nothing and says nothing about why.
     */
    readonly runs?: EncodingSource;
    /**
     * Where a column encoding looks its column up. Absent, `encode({ column })` and
     * `proposeEncoding({ column })` refuse with `E_UNSUPPORTED`.
     */
    readonly columns?: {
        /** @returns What `session.data.attributes()` lists now. */
        attributes(): readonly AttributeDescriptor[];
        /**
         * @param column - The column.
         * @returns What it was declared to measure, if anything.
         */
        declaration(column: ColumnRef): MeasurementDeclaration | undefined;
    };
    /**
     * The prepared bindings the last repaint painted from, by layer.
     *
     * What {@link StylesApi.legend} and {@link StylesApi.explain} read, which is what makes both
     * of them a reading of the object that made the picture rather than a second guess at it. A
     * binding's domain, its palette and its category list are settled once, against the column, by
     * whatever prepared it; nothing here prepares one, because preparing one is a pass over the
     * data and these two verbs are synchronous reads.
     *
     * Absent, the session has nothing prepared to read: the legend is empty and an explanation
     * paints nothing. That is the truthful answer for a session with no renderer bound to it, not
     * a degraded one.
     *
     * Asked by the COMPILED layer rather than by its id, because a layer id is recycled: it is a
     * slug of the layer's name plus the lowest number no layer in the stack is using, so removing
     * a layer frees its id for the next layer of the same name. A lookup by id would answer for
     * the departed layer, and a legend block would name one layer while reporting another's
     * channel, domain and palette. This API still speaks ids to its own callers -- {@link
     * EncodingLookup} is what the legend and the explanation take -- and the translation happens
     * once, here, where the stack that resolves an id to its compiled layer lives.
     */
    readonly encoding?: (entry: CompiledLayer) => readonly PreparedBinding[];
    /**
     * A number that moves whenever what {@link StylesSources.encoding} answers for some layer changes,
     * so a kept reading of the stack is read again once a pass has prepared a layer it read as
     * painting nothing (issue #9218). Absent, the readings are kept as if `encoding` never moved
     * between the events that move the rest of the reading token.
     */
    readonly encodingRevision?: () => number;
    /**
     * Prepare a layer that has never been painted ahead of its pass, and answer what
     * {@link StylesSources.encoding} then answers (issue #11770). Absent, such a layer reads as
     * painting nothing until its pass lands.
     */
    readonly prepare?: (entry: CompiledLayer) => readonly PreparedBinding[];
    /**
     * The dense index of one node, for {@link StylesApi.explain}.
     *
     * Absent, no node id resolves and every explanation refuses with `E_BAD_COMMAND`, which is
     * what a session that holds no element to explain should say.
     * @param id - The node id.
     * @returns Its index, or undefined when the session holds no node with that id.
     */
    readonly nodeIndex?: (id: NodeId) => number | undefined;
    /**
     * The dense index of one edge, for {@link StylesApi.explain}.
     * @param id - The edge id.
     * @returns Its index, or undefined when the session holds no edge with that id.
     */
    readonly edgeIndex?: (id: EdgeId) => number | undefined;
    /**
     * The words one field goes by, from the session's attributes and run fields.
     *
     * Absent, or absent for a particular path, a legend humanises the path's last segment and says
     * so rather than pretending a plain name was found.
     * @param path - The column path.
     * @param target - Whether the layer asking paints nodes or edges.
     * @returns The words, or undefined when nothing in the session names that path.
     */
    readonly field?: (path: Path, target: SelectorTarget) => FieldWords | undefined;
    /**
     * Each group's place by size in one run, from the run's `sizes` table, keyed by the group as
     * a category name. Absent, a legend ranks a run's groups by their place among its swatches.
     * @param runId - The run.
     * @returns The rank by group, or undefined when the run has no sizes table.
     */
    readonly groupRanks?: (runId: RunId) => ReadonlyMap<string, number> | undefined;
    /**
     * What a node is called (`session.data.name`): a data spec's sample is named by it when no layer sets
     * `node.label` to plain words. Absent, the node's id.
     * @param node - The node.
     * @returns The name, or undefined for a node the graph does not hold.
     */
    readonly nodeName?: (node: NodeId) => string | undefined;
    /**
     * What paints the elements a change touched.
     *
     * THE SEAM, and the one thing this module does not do. Absent, an edit changes the stack and
     * paints nothing, which is exactly right for a headless session.
     */
    readonly repaint?: LayerRepaint;
    /**
     * Resolves once every repaint pass asked for so far has ended, which `settled()` waits on: a
     * selection or pointer change starts a pass without awaiting it. Absent, nothing is waited.
     */
    readonly idle?: () => Promise<void>;
    /**
     * Resolves now every live set queued for re-resolution after a graph change, which `settled()`
     * calls so the repaint each one asks for is among the passes it waits for. Absent, nothing is
     * queued.
     */
    readonly resolveQueuedSets?: () => void;
    /**
     * The queue the session's runs take their turn in, which `settled()` waits on because a run
     * paints its suggested layers when it finishes. An edit does not take a turn in it: it is
     * written when it is dispatched.
     */
    readonly queue?: RunQueue;
    /**
     * The one path every change to project state takes, and the history it records. The stack
     * lives in its `styles` slice. Absent, the stack gets a dispatcher of its own.
     */
    readonly dispatcher?: Dispatcher;
    /**
     * Resolve a scope specification, so an edit can record what it looked at.
     *
     * Absent, an edit records a scope of no elements. A style edit's real extent is decided by
     * the layers it touches rather than by a node set, so nothing depends on this being exact.
     * @param spec - What to resolve.
     * @returns What it resolves to now.
     */
    readonly resolveScope?: (spec: Scope) => ResolvedScope;
    /**
     * What the drawing shows, when it shows more than is visible: under a time window whose
     * outside the stack draws (Outside: Ghost), what every filter keeps, so a layer styling what
     * lies outside the window counts it. Absent or null, the visible elements.
     * @returns The rows, or null.
     */
    readonly drawn?: () => AgreementElements | null;
    /**
     * Whether the session reads the working graph: a layer's categories and its legend rows are
     * then counted among what the filter and the time window leave shown. Absent, never.
     * @returns True while it does.
     */
    readonly workingGraph?: () => boolean;
    /**
     * The elements a binding's automatic scale reads, as the repaint reads them: what the filters
     * show while the working graph is on, the time window aside. Absent, or null, every element.
     * @param target - Nodes or edges.
     * @returns One byte per element, 1 for shown, or null for every element.
     */
    readonly scaleRows?: (target: "node" | "edge") => Uint8Array | null;
    /** Which versions are doing the work. Defaults to the element's own. */
    readonly engine?: EngineVersions;
    /**
     * Called whenever the stack changes, so a host can mirror it onto an event.
     * @param change - What changed, and how much was painted.
     */
    readonly onChange?: (change: StyleChange) => void;
    /**
     * Called when a layer is refused for facts carrying a code, so a host can publish them.
     * @param refusal - The facts.
     */
    readonly onRefused?: (refusal: StyleRefusal) => void;
    /**
     * Called when a repaint nobody awaited fails (a branches view's), so a host can publish it.
     * @param failure - What the repaint was for, and why it failed.
     */
    readonly onRepaintFailed?: (failure: StyleRepaintFailure) => void;
    /**
     * Called once after the last {@link StylesSources.onChange} of one repaint.
     * @param batch - The edits that pass told.
     */
    readonly onBatch?: (batch: StyleBatchChange) => void;
    /**
     * Called when the highlight color changes (`setHighlightColor`).
     * @param color - The color a highlight that names none paints now.
     */
    readonly onHighlightColor?: (color: string) => void;
    /**
     * Called when a branches view starts or ends.
     * @param shown - Whether one is drawn now.
     */
    readonly onBranchesShown?: (shown: boolean) => void;
    /**
     * Holds a filter condition while a branches view is drawn, or lets it go with null; `all`
     * lifts every condition (a view drawn over the full graph).
     */
    readonly holdCondition?: (id: string | null, all?: boolean) => void;
    /**
     * The session ids of some elements of the drawn source draft, which `showDraft` marks and
     * colors by step; null while no draft is drawn.
     */
    readonly draftIds?: (
        query: DraftIdsQuery,
    ) => { readonly nodes: readonly NodeId[]; readonly edges: readonly EdgeId[] } | null;
    /**
     * A number that moves whenever the data or the run results change, which is half of what
     * {@link StyleCounts.revision} is made of. Absent, only style changes move it.
     */
    readonly inputRevision?: () => number;
    /**
     * A number that moves whenever an element enters or leaves a state a `{ match: "state" }`
     * selector reads (selected, hovered, ghosted, pinned) while a layer reads one. Absent, the
     * readings of the stack are never kept between calls, because they could not tell when a
     * state layer's elements moved.
     */
    readonly stateRevision?: () => number;
    /**
     * Like {@link stateRevision}, but it does not move when only the selection, the hover or the
     * pins change. Lets `counts` keep a layer's answer across a click or a hover when no layer that
     * reads those states can change it. Absent, every state change drops every kept count.
     */
    readonly stateRevisionBesidesPointer?: () => number;
    /** {@link inputRevision} less its moves for the selection, the hover and the pins; see `stateRevisionBesidesPointer`. */
    readonly inputRevisionBesidesPointer?: () => number;
    /**
     * {@link inputRevision} less its moves for a run's execution starting, which changes no value a
     * count reads: its result moves the input revision again when it lands. Lets `counts` keep a
     * layer's answer while a run computes (issue #11593), and less a result landing that no layer,
     * filter or filter draft reads (issue #11696). Absent, {@link inputRevision}.
     */
    readonly inputRevisionBesidesExecutions?: () => number;
    /** {@link inputRevisionBesidesPointer} less the executions; see `inputRevisionBesidesExecutions`. */
    readonly inputRevisionBesidesPointerAndExecutions?: () => number;
    /**
     * {@link inputRevision} less its moves for a run's execution starting and for every result
     * landing, read or not; {@link resultRevision} counts the results. Lets `counts` keep the
     * answer of a layer that reads no run's result when a run lands (issue #11798). Absent,
     * `inputRevisionBesidesExecutions`.
     */
    readonly inputRevisionBesidesResults?: () => number;
    /** {@link inputRevisionBesidesPointer} less the executions and the results; see `inputRevisionBesidesResults`. */
    readonly inputRevisionBesidesPointerAndResults?: () => number;
    /** Moves on every result landing that {@link inputRevisionBesidesResults} leaves out. */
    readonly resultRevision?: () => number;
    /** Moves on every commit of a set's members, which a `member` selector reads with no input move. */
    readonly setsRevision?: () => number;
    /**
     * Aborted when the session holding the stack is disposed. Every edit still pending is
     * canceled with it, so a caller awaiting one gets an `AbortError` rather than waiting for
     * ever, and an edit issued afterwards is canceled before it starts.
     */
    readonly disposed?: AbortSignal;
}

// ---------------------------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------------------------

/** What a style edit records as the scope it looked at. */
const WHOLE_GRAPH: Scope = "graph";

/** The elements no visibility step hides: what a legend counts. */
const DRAWN: Scope = "visible";

/** A style edit publishes no per-element field: the stack is not a result bag. */
const NO_FIELDS: readonly FieldDescriptor[] = Object.freeze([]);

/**
 * What, in a layer spelled as text, can read a run's result: a `results.` path, a set defined
 * inline, or a union rule, whose `measure` steps read one by naming its algorithm (issue #11798).
 * A layer's text may be spelled inside another string, its quotes escaped.
 */
const RESULT_READERS = /results\.|\\*"define\\*"|\\*"kind\\*":\\*"union\\*"/;

/** How many bound bindings' texts {@link createStylesApi}'s keys name by number before it forgets them all. */
const BINDING_NUMBERS_CAP = 256;

/** The node column holding the reader's pins: a path reading it follows a pin as a state leaf does. */
const PINNED_PATH = "graphty.pinned";

/**
 * Whether a scope or a rule tree can hold different elements when the selection, the hover or the
 * pins move: it reads a state leaf, the selection, or the hovered-or-selected reference, at any
 * depth of `all`, `any`, `not`, a union step or an inline definition. A kept set or a saved scope
 * counts too, since a saved scope may name the selection; following it would cost a lookup the
 * stack does not have, and the price of a wrong yes is only a recount.
 * @param value - The scope or rule tree.
 * @returns True when it may follow them.
 */
function readsReader(value: Scope | RuleTree): boolean {
    return dependenciesOf(value).some(({ kind }) => kind === "selection" || kind === "set");
}

/**
 * Whether a count reads a channel's fixed value, not only whether it paints: an end caption
 * counts against its arrow's type, a lift against 0, a shader list use by use, and what is drawn
 * against whether an element is visible.
 * @param channel - The channel.
 * @returns True when the value is read.
 */
const COUNTED_BY_VALUE = (channel: string): boolean =>
    channel === "edge.arrowHead" ||
    channel === "edge.arrowTail" ||
    channel === "edge.lift" ||
    channel.endsWith(".visible") ||
    channel.includes("shader");

/**
 * A layer's fixed values as its counts read them: each value no count reads by value stands as
 * whether it is set.
 * @param set - The layer's fixed values.
 * @returns The values as counted.
 */
function shapeOfSet(set: Layer["set"]): Record<string, unknown> | undefined {
    return set === undefined
        ? undefined
        : Object.fromEntries(
              Object.entries(set).map(([channel, value]) => [
                  channel,
                  COUNTED_BY_VALUE(channel) || value === undefined || value === null ? value : true,
              ]),
          );
}

/**
 * Whether a layer can paint differently when the selection, the hover or the pins move: its
 * selector follows the reader (a state or hover selector, a member of the selection, a rule
 * reading either), or the selector or a binding reads the pins' column. Decided by the selector's
 * kind and its scope, never by the layer's name, and a selector kind added later counts as
 * following until it is listed here.
 * @param layer - The layer.
 * @returns True when it may follow them.
 */
function followsReader(layer: Layer): boolean {
    const { selector } = layer;
    switch (selector.match) {
        case "state":
            // The filter and the time window move these, and they move both state revisions.
            return (
                selector.state !== "ghosted" && selector.state !== "filteredOut" && selector.state !== "outsideWindow"
            );
        case "hover":
            return true;
        case "member":
            if (readsReader(selector.of)) {
                return true;
            }
            break;
        case "rule":
            if (readsReader(selector.where)) {
                return true;
            }
            break;
        case "everything":
        case "expression":
        case "has":
        case "ids":
        case "top":
        case "type":
            break;
        default:
            return true;
    }
    return JSON.stringify([selector, layer.encode ?? null]).includes(PINNED_PATH);
}

/**
 * The channels and shader addresses a layer writes, fixed or bound.
 * @param layer - The layer.
 * @returns Their names.
 */
function channelsOf(layer: Layer): Set<string> {
    return new Set([...Object.keys(layer.set ?? {}), ...Object.keys(layer.encode ?? {})]);
}

/** Nothing further qualifies a style edit. */
const NO_NOTES: readonly string[] = Object.freeze([]);

/** No paths went unanswered. */
const NO_PATHS: readonly Path[] = Object.freeze([]);

/** Nothing to warn about. */
const NO_WARNINGS: readonly CodedFact<GraphtyWarningCode>[] = Object.freeze([]);

/** A layer nothing prepared has no bindings to read. */
const NO_BINDINGS: readonly PreparedBinding[] = Object.freeze([]);

/**
 * The index of an element in a session that cannot resolve ids.
 * @returns Undefined, always: no id names an element here.
 */
const NO_INDEX = (): number | undefined => undefined;

/** What a highlight paints when its caller names no style; see `runLayers.ts`. */
export { DEFAULT_HIGHLIGHT } from "./runLayers";

/**
 * Which door one edit came through.
 *
 * Wider than {@link RepaintReason}, which says what a repaint has to do rather than what was
 * asked: an encode that replaces a layer is an update to the repaint and an encode to the person
 * who called it, and both facts are worth keeping.
 */
type StyleVerb = "encode" | "highlight" | "mark" | "resolve" | "template" | RepaintReason;

/** Style commands worked out when the edit runs and recorded together as one step. */
interface StyleBatch {
    readonly batch: () => readonly StyleCommand[];
    /** What the run resolves with, from each member's result; the list of them when absent. */
    readonly result?: (results: readonly unknown[]) => unknown;
}

/** Nothing qualifies a style edit's work: it is exact, it reads no weights, it samples nothing. */
const EDIT_CAVEATS: Caveats = Object.freeze({
    direction: "as-loaded",
    exact: true,
    method: "layer-stack",
    facts: [],
    notes: NO_NOTES,
    precision: "f64",
    seed: null,
    weight: null,
});

/** The stack an edit produces, worked out before anything is written. */
interface EditPlan<T> {
    /** The stack as it will stand, bottom first. */
    readonly stack: readonly CompiledLayer[];
    /** What the run resolves to. */
    readonly result: T;
    /** The layers the edit touched, for the change announcement. */
    readonly layers: readonly LayerId[];
    /** The paths those layers read that nothing answers. */
    readonly unresolvedPaths: readonly Path[];
    /** What those layers will paint nothing for, when the plan checked any. */
    readonly warnings?: readonly CodedFact<GraphtyWarningCode>[];
    /**
     * What the change announcement says this edit was. Worked out by the plan, because an
     * `encode()` only knows whether it adds a layer or replaces one once it has looked at the
     * stack.
     */
    readonly reason: RepaintReason;
    /** The style tree the edit leaves, when it changes the tree itself; else worked out from the stack. */
    readonly rows?: Rows;
    /** A layer the edit moved, whose tree row is placed again by its new neighbors. */
    readonly moved?: LayerId;
    /** The saved palettes the edit leaves, when it changes them; else the stack's. */
    readonly palettes?: readonly SavedPalette[];
}

/** What a style command's dispatch resolves with. */
interface EditOutcome<T> {
    /** What the verb resolves with. */
    readonly result: T;
    /** How much the pass repainting the edit painted; rejects when that repaint failed. */
    readonly painted: Promise<RepaintReport | null>;
}

/** An edit written and not yet repainted, told once the pass covering it has run. */
interface Announcement {
    readonly change: Omit<StyleChange, "painted" | "cause">;
    /**
     * The draft of the step it was written in. Every command of one batch or transaction writes
     * through the same draft, and they are told as one change: one edit, one event.
     */
    readonly step: object;
    settle(painted: RepaintReport | null): void;
    refuse(error: unknown): void;
}

/**
 * The change of one edit, from the changes of the commands it was made of.
 * @param parts - The commands' announcements, in the order they were written.
 * @returns One change: the reason they share ("update" when they differ), and every layer, path
 *     and warning they name, each once.
 */
function joined(parts: readonly Announcement[]): Omit<StyleChange, "painted" | "cause"> {
    if (parts.length === 1) {
        return parts[0].change;
    }

    const reasons = new Set(parts.map((part) => part.change.reason));
    return {
        reason: reasons.size === 1 ? parts[0].change.reason : "update",
        layers: [...new Set(parts.flatMap((part) => part.change.layers))],
        unresolvedPaths: [...new Set(parts.flatMap((part) => part.change.unresolvedPaths))],
        warnings: parts.flatMap((part) => part.change.warnings),
    };
}

/** What an edit's run is handed in place of a queue slot: it is never stopped. */
const IMMEDIATE: RunQueueContext = {
    signal: new AbortController().signal,
    progress: { setProgress: () => undefined, setMessage: () => undefined, setPhase: () => undefined },
    id: "style-edit",
};

/** An edit's run has nothing on a queue to cancel. */
const NO_TICKET: RunTicket = { cancel: () => undefined };

/**
 * A pass's repaint is never canceled: a newer change waits for the next pass instead.
 */
const PASS_CONTEXT: RepaintContext = {
    signal: new AbortController().signal,
    report: () => undefined,
};

/** What a pass paints when the stack it is handed is the one it already shows. */
const NOTHING_PAINTED: RepaintReport = Object.freeze({ nodes: 0, edges: 0 });

/** What every folder id starts with, which no layer id can (a layer id has no colon). */
const FOLDER = "folder:";

/** The tree a consumer reads, per stack, so the same array comes back until the stack changes. */
const treeCache = new WeakMap<readonly CompiledLayer[], readonly StyleRow[]>();

/** One layer of a style document, in both the form it was written in and the form it compiled to. */
interface ImportedLayer {
    /** The specification the document carried, kept so the layer can be re-checked disabled. */
    readonly spec: LayerSpec;
    /** The layer it compiled to, carrying the id it will keep. */
    readonly compiled: CompiledLayer;
}

/** The dense indices of each resolution's bitmaps, built once for the resolution the cache holds. */
const indicesOfResolution = new WeakMap<Resolution, AgreementElements>();

/** Work done narrowing a scope to the drawn elements, for a test that counts it rather than times it. */
export const shownCounters = {
    /** Scopes filtered down to what the working graph draws. */
    filters: 0,
};

/**
 * The dense indices a resolution's bitmaps hold.
 * @param resolution - The resolution.
 * @param graph - The snapshot it covers.
 * @returns Its nodes and edges, as indices into that snapshot.
 */
function indicesBehind(resolution: Resolution, graph: GraphSnapshot): AgreementElements {
    let elements = indicesOfResolution.get(resolution);
    if (elements === undefined) {
        elements = {
            nodes: maskToIndices(resolution.nodes, graph.nodeCount),
            edges: maskToIndices(resolution.edges, graph.edgeCount),
        };
        indicesOfResolution.set(resolution, elements);
    }

    return elements;
}

/**
 * The dense indices of the ids a scope resolved to, skipping any the session no longer holds.
 * @param ids - The ids.
 * @param indexOf - Where an id is resolved.
 * @yields Each index, in the order the ids came.
 */
function* indicesOf<Id>(ids: Iterable<Id>, indexOf: (id: Id) => number | undefined): Generator<number> {
    for (const id of ids) {
        const index = indexOf(id);
        if (index !== undefined) {
            yield index;
        }
    }
}

/**
 * A scope of no elements, for a session that hands in no resolver.
 * @returns The resolved scope.
 */
function emptyScope(): ResolvedScope {
    return Object.freeze({
        digest: "",
        edgeCount: 0,
        edges: sealedSet<never>([], "A resolved scope is an answer, not a place to write."),
        nodeCount: 0,
        nodes: sealedSet<never>([], "A resolved scope is an answer, not a place to write."),
        resolvedAt: new Date().toISOString(),
        spec: WHOLE_GRAPH,
    });
}

/**
 * A layer refused for what it says about shaders, as `style:refused` publishes it.
 * @since 3.46.0
 */
export interface StyleRefusal {
    /** Why, as codes the application words; see {@link LayerProblem.fact}. */
    readonly problems: readonly ShaderProblem[];
}

/**
 * What a repaint the element started on its own was for, as `style:repaint-failed` names it:
 * `selection`, `hover` and `peek` follow the reader's state, `sets` a set whose members changed,
 * `branches` a branches view, `hidden` nodes hidden or shown (`session.hidden`), `layer` a
 * layer a pass could not paint at all, and `draft` a source draft drawn or shown otherwise
 * (experimental: source-steps).
 * @since 3.52.0
 */
export type StyleRepaintCause = "selection" | "hover" | "peek" | "sets" | "branches" | "hidden" | "layer" | "draft";

/**
 * A repaint nobody awaited that failed, or a layer a pass could not paint, as
 * `style:repaint-failed` publishes it. The picture on screen is stale until the next repaint.
 * @since 3.52.0
 */
export interface StyleRepaintFailure {
    /** What the repaint was for. */
    readonly cause: StyleRepaintCause;
    /** Why, as a code; for `cause: "layer"` its `target` names the layer. */
    readonly error: GraphtyError;
}

/**
 * A layer patch with every channel its `set` or `encode` writes as `undefined` left out, so writing one undefined
 * clears it as writing the whole key undefined clears that key; a map left with no channel is cleared whole.
 * @param patch - The patch.
 * @returns The patch as it is applied.
 */
function clearedEntries(patch: Partial<LayerSpec>): Partial<LayerSpec> {
    const kept = (map: object | undefined): object | undefined => {
        const entries = Object.entries(map ?? {}).filter(([, value]) => value !== undefined);
        return entries.length === 0 ? undefined : Object.fromEntries(entries);
    };
    return {
        ...patch,
        ...("set" in patch ? { set: kept(patch.set) } : {}),
        ...("encode" in patch ? { encode: kept(patch.encode) as LayerSpec["encode"] } : {}),
    };
}

/**
 * The failure a repaint nobody awaited publishes.
 * @param cause - What the repaint was for.
 * @param error - What it threw.
 * @returns The failure, its error coded `E_INTERNAL` when what was thrown carried no code.
 */
export function repaintFailure(cause: StyleRepaintCause, error: unknown): StyleRepaintFailure {
    return {
        cause,
        error: isGraphtyError(error)
            ? error
            : new GraphtyError({
                  code: "E_INTERNAL",
                  message: `A ${cause} repaint failed.`,
                  source: "style",
                  details: { cause },
                  cause: error,
              }),
    };
}

/**
 * Whether an update would change the kind of a row part, which would leave the row with two parts
 * of one kind.
 * @param layer - The layer being updated.
 * @param patch - The update.
 * @returns True for a row part given another target.
 */
function retargetsRowPart(layer: Layer, patch: Partial<LayerSpec>): boolean {
    return layer.row !== undefined && patch.target !== undefined && patch.target !== layer.target;
}

// ---------------------------------------------------------------------------------------------
// The model
// ---------------------------------------------------------------------------------------------

/**
 * The patch that hides or shows one value in the bindings of a layer that read one field.
 *
 * Only the bindings reading the same field as `channel` are touched: a value of one field is not
 * the same value in another, so hiding community 2 must not hide the nodes whose degree is 2.
 * @param layer - The layer, or undefined when the stack holds none with that id.
 * @param channel - The channel whose field the value belongs to.
 * @param value - The value.
 * @param hidden - Whether to hide it.
 * @returns The patch: the layer's whole `encode` with the matching bindings' `hidden` lists
 *   updated, or nothing to change for a layer that is not there (the update then refuses it).
 * @throws `E_BAD_COMMAND` when the layer does not encode `channel` from the data.
 */
function hiddenValuePatch(
    layer: Layer | undefined,
    channel: Channel,
    value: string | number | boolean,
    hidden: boolean,
): Partial<LayerSpec> {
    if (layer === undefined) {
        return {};
    }

    const own = layer.encode?.[channel];
    if (own === undefined || !("by" in own)) {
        throw badCommand(`Layer ${layer.id} does not encode ${channel} from the data, so it has no value to hide.`, {
            id: layer.id,
            channel,
        });
    }

    const encode: Encoding = {};
    for (const [name, binding] of Object.entries(layer.encode ?? {}) as [Channel, Binding][]) {
        if (!("by" in binding) || binding.by !== own.by) {
            encode[name] = binding;
            continue;
        }

        // The same spelling the legend compares by: 0 and "0" are one value.
        const kept = (binding.hidden ?? []).filter((entry) => String(entry) !== String(value));
        const list = hidden ? [...kept, value] : kept;
        const { hidden: _previous, ...rest } = binding;
        encode[name] = list.length === 0 ? rest : { ...rest, hidden: list };
    }

    return { encode };
}

/**
 * The layer one id names in a state, for a verb that computes its patch from it.
 * @param state - The project state.
 * @param id - The layer.
 * @returns The layer, or undefined when the state holds none with that id.
 */
function layerIn(state: ProjectState, id: LayerId): Layer | undefined {
    return state.styles.find((entry) => entry.layer.id === id)?.layer;
}

/**
 * A node or edge style family by id: the families a layer's channels draw.
 * @param id - The family's id.
 * @returns The family, or undefined for a label or graph family or an unknown id.
 */
function drawnFamily(id: StyleFamilyId): ChannelStyleFamily | undefined {
    const family = styleFamily(id);
    return family?.target === "node" || family?.target === "edge" ? family : undefined;
}

/**
 * Build the style stack one session holds.
 * @param sources - What a selector compiles against, the element's own layers, the scales, the
 *     repaint seam, the dispatcher and the change hook.
 * @returns The stack, including the compiled form a renderer reads.
 * @throws A `GraphtyError` with code `E_INTERNAL` when one of the element's own layers is
 *     malformed, which is a bug in the element rather than in the call.
 */
export function createStylesApi(sources: StylesSources): SessionStylesApi {
    const engine = sources.engine ?? RUN_ENGINE;
    const scales = sources.scales ?? createScaleRegistry();
    const dispatcher = sources.dispatcher ?? new Dispatcher({ definitions: STYLE_DEFINITIONS });

    let listCache: {
        readonly of: readonly CompiledLayer[];
        readonly layers: readonly Layer[];
        readonly byId: ReadonlyMap<LayerId, Layer>;
    } | null = null;
    let indexCache: {
        readonly of: readonly CompiledLayer[];
        readonly byId: ReadonlyMap<LayerId, CompiledLayer>;
    } | null = null;
    let edits = 0;
    /** What a highlight that names no style paints; see {@link StylesApi.setHighlightColor}. */
    let highlightColor: string = DEFAULT_HIGHLIGHT.color;
    /** How many `style:changed` events this stack has published, for {@link StyleCounts.revision}. */
    let styleRevision = 0;
    /** Edits written since the last pass, told once it has repainted them. */
    const announcements: Announcement[] = [];
    /** What the last pass changed and painted, which an undo, a redo or a rollback reports. */
    let lastPass: {
        reason: RepaintReason;
        layers: readonly LayerId[];
        painted: RepaintReport | null;
        failed: boolean;
    } = {
        reason: "update",
        layers: [],
        painted: null,
        failed: false,
    };

    /**
     * The stack as project state holds it now.
     * @returns The compiled layers, bottom first.
     */
    const current = (): readonly CompiledLayer[] => dispatcher.state.styles;

    /** A document's saved palettes while its layers are checked, before they are in the stack. */
    let pendingPalettes: readonly SavedPalette[] | undefined;
    // A binding resolves a saved palette by id from the stack as it stands, so undo reaches it.
    scales.carried.saved = (id) => {
        const found = (pendingPalettes ?? palettesOf(current())).find((each) => each.id === id);
        return found === undefined ? undefined : savedPaletteDescriptor(found);
    };

    /**
     * The floor of a stack: its bottom row, when every layer of it selects everything (see
     * {@link floorLayerIds}). Read from where the row sits and what it selects, never from who
     * made it, so every row is read the same way.
     * @param stack - The stack.
     * @returns The floor's layer ids.
     */
    const floorOf = (stack: readonly CompiledLayer[]): ReadonlySet<LayerId> =>
        floorLayerIds(stack.map((entry) => entry.layer));

    /**
     * Everything a reading of the whole stack (`agreement`) depends on besides its own
     * arguments: the stack, a branches view, the repaints that landed, the data and runs, the
     * element states, the settings the walk reads, and the bindings the passes prepared. Equal tokens give equal answers.
     * @returns The token, or null when the session cannot say when element states move.
     */
    const readingToken = (): readonly unknown[] | null =>
        sources.stateRevision === undefined
            ? null
            : [
                  current(),
                  branchesShown,
                  viewPending,
                  styleRevision,
                  sources.inputRevision?.() ?? 0,
                  sources.stateRevision(),
                  hidesUnpainted(dispatcher.state.config),
                  sources.liftDrawn?.() ?? false,
                  sources.encodingRevision?.() ?? 0,
              ];
    /**
     * Run a fresh read with each element state resolved once for it (`SelectorSource.reading`).
     * @param read - The read.
     * @returns What it returns.
     */
    const reading = <T>(read: () => T): T =>
        sources.elements.reading === undefined ? read() : sources.elements.reading(read);
    /** A reading of the stack, kept while nothing it reads changes (see `readingCache.ts`). */
    const kept = createReadingCache(readingToken, reading);
    /**
     * The selector and paint answers of one moment, kept apart from the readings: a reading asks for
     * them mid-read. A set's members are read by a selector that names the set, and a Top-N rule
     * with no `within` ranks within what the working graph shows; both move with no other part of
     * the token.
     */
    const keptMatches = createReadingCache((): readonly unknown[] | null => {
        const token = readingToken();
        return token === null ? null : [...token, sources.setsRevision?.() ?? 0, sources.workingGraph?.() === true];
    }, reading);
    /**
     * What a layer's counts read of the stack, kept while the reading token stands: each layer's
     * spec with the fixed values no count reads left out, and the bindings the counts walk with.
     */
    const keptShape = createReadingCache(readingToken, reading);
    /**
     * The legend, kept while nothing it prints can move: the reading token, plus what a key reads
     * beside the stack -- the working graph, set commits (a painted count), the columns' and the
     * runs' names, and the values' names, a slice written in place and so read by content.
     * A legend reader hears every style batch, catch-up and run report, and on 50,000 nodes one
     * build took seconds (issue #10227).
     */
    const keptLegend = createReadingCache((): readonly unknown[] | null => {
        const token = readingToken();
        return token === null
            ? null
            : [
                  ...token,
                  sources.workingGraph?.() === true,
                  sources.setsRevision?.() ?? 0,
                  sources.columns?.attributes(),
                  JSON.stringify([...dispatcher.state.valueLabels]),
              ];
    }, reading);
    /**
     * What one layer's counts read of the stack: the layers of its kind that write a channel its
     * counts read ({@link countedChannels}), each with only those channels, and the layer itself
     * whole. A fixed value is read only for whether it paints and how the element adjusts it,
     * except on the channels a count reads by value; a bound one is its prepared binding. So a
     * color or size edit leaves the shape where it was (issue #10296), and a label added to one
     * layer leaves every other layer's counts kept (issue #11639).
     * @param id - The layer.
     * @returns The shape, spelled as text.
     */
    const countShapeOf = (id: LayerId): string =>
        keptShape(JSON.stringify(["countShape", id]), () => {
            const stack = basePainting(current());
            const own = stack.find(({ layer }) => layer.id === id)?.layer;
            if (own === undefined) {
                return "";
            }
            const reads = countedChannels(own);
            const read = (channel: string): boolean =>
                reads.has((parseShaderParamAddress(channel)?.channel ?? channel) as Channel);
            // A layer left with none of them reads as one that never had any.
            const only = <T>(values: Readonly<Record<string, T>> | undefined): Record<string, T> | undefined => {
                const kept = Object.entries(values ?? {}).filter(([channel]) => read(channel));
                return kept.length === 0 ? undefined : Object.fromEntries(kept);
            };
            return JSON.stringify(
                stack.flatMap(({ layer }) => {
                    if (layer.target !== own.target) {
                        return [];
                    }
                    const mine = layer.id === id;
                    const bindings = encodingOf(layer.id).filter((binding) => mine || reads.has(binding.channel));
                    if (!mine && bindings.length === 0) {
                        return [];
                    }
                    const shown = mine ? layer : { ...layer, set: only(layer.set), encode: only(layer.encode) };
                    return [
                        JSON.stringify({ ...shown, set: shapeOfSet(shown.set) }),
                        ...bindings.flatMap((binding): readonly unknown[] =>
                            binding.path === null && !COUNTED_BY_VALUE(binding.channel)
                                ? [
                                      binding.channel,
                                      binding.paint(undefined) === undefined,
                                      binding.adjustment(undefined),
                                  ]
                                : bindingShape(binding),
                        ),
                    ];
                }),
            );
        });
    /**
     * What decides which elements are drawn, which every count reads (`visible`, the drawn
     * elements a count is taken over): each layer of the stack as it paints, with only its
     * `visible` values. A label or a color written on a layer leaves it where it was.
     * @returns The shape, spelled as text.
     */
    const drawnShape = (): string =>
        keptShape("drawnShape", () =>
            JSON.stringify(
                basePainting(current()).flatMap(({ layer }) => {
                    const visible = (values: Readonly<Record<string, unknown>> | undefined): unknown =>
                        values?.[`${layer.target}.visible`];
                    const set = visible(layer.set);
                    const encode = visible(layer.encode);
                    // A layer that neither writes `visible` nor selects a state that decides what is
                    // drawn leaves the drawing as it is: adding one keeps every count (issue #11696).
                    const states = selectorStates(layer.selector);
                    if (
                        set === undefined &&
                        encode === undefined &&
                        !states.includes("outsideWindow") &&
                        !states.includes("filteredOut")
                    ) {
                        return [];
                    }
                    return [{ ...layer, set, encode }];
                }),
            ),
        );
    /**
     * Whether any layer paints `edge.lift`, the one channel whose count reads the layout.
     * @returns True when one does.
     */
    const liftPainted = (): boolean =>
        keptShape("liftPainted", () =>
            basePainting(current()).some(
                ({ layer }) => layer.set?.["edge.lift"] !== undefined || layer.encode?.["edge.lift"] !== undefined,
            ),
        );
    /**
     * Counts kept while nothing they read moves: the reading token less the stack's identity, the
     * style and binding revisions and the layout, with {@link drawnShape} instead; each count is
     * kept under its layer's {@link countShapeOf} too. A layout switch or an edit of a value no
     * count reads keeps every layer's counts.
     * @param input - The input revision to read.
     * @param state - The state revision to read.
     * @returns The cache.
     */
    const countCache = (
        input: (() => number) | undefined,
        state: (() => number) | undefined,
    ): ReturnType<typeof createReadingCache> =>
        createReadingCache(
            () =>
                readingToken() === null || input === undefined || state === undefined
                    ? null
                    : [
                          branchesShown,
                          viewPending,
                          input(),
                          state(),
                          sources.setsRevision?.() ?? 0,
                          hidesUnpainted(dispatcher.state.config),
                          drawnShape(),
                      ],
            reading,
        );
    // Counts read neither a run's status nor its execution, only its result: kept while one computes.
    const countInput = sources.inputRevisionBesidesExecutions ?? sources.inputRevision ?? ((): number => 0);
    const countInputBesidesPointer =
        sources.inputRevisionBesidesPointerAndExecutions ?? sources.inputRevisionBesidesPointer;
    // A count reads a run's result only through a path its layers name, so the caches leave every
    // result landing out and a count that names a result is keyed on them ({@link resultsReadBy}): a
    // run landing then keeps the counts of every layer that does not read it (issue #11798).
    const countResultFree = sources.inputRevisionBesidesResults ?? countInput;
    const countResultFreeBesidesPointer = sources.inputRevisionBesidesPointerAndResults ?? countInputBesidesPointer;
    /**
     * The results landed so far, when what a count reads can read a run's result: a `results.`
     * path, a set defined inline, or a union rule, whose steps (a `measure`) read an algorithm's
     * result by naming the algorithm; null when it can read none.
     * @param shapes - What the count reads, spelled as text.
     * @returns The result revision, or null.
     */
    const resultsReadBy = (...shapes: readonly string[]): number | null =>
        shapes.some((shape) => RESULT_READERS.test(shape)) ? (sources.resultRevision?.() ?? 0) : null;
    const keptCounts = countCache(countResultFree, sources.stateRevision);
    /** {@link keptCounts} across selection, hover and pin changes, for a layer they cannot move ({@link pointerFree}). */
    const keptCountsPointerFree = countCache(countResultFreeBesidesPointer, sources.stateRevisionBesidesPointer);
    /**
     * Agreements, kept while nothing they read besides the stack moves; each is kept under the
     * layers it reads too ({@link agreementStackKey}).
     */
    const keptAgreement = createReadingCache(
        (): readonly unknown[] | null =>
            readingToken() === null || sources.stateRevision === undefined
                ? null
                : [
                      branchesShown,
                      viewPending,
                      countInput(),
                      sources.stateRevision(),
                      sources.setsRevision?.() ?? 0,
                      hidesUnpainted(dispatcher.state.config),
                      sources.liftDrawn?.() ?? false,
                  ],
        reading,
    );
    /** Each kept count stamped with a later revision, so a kept answer still says when counts may have moved. */
    const restamped = new WeakMap<StyleCounts, StyleCounts>();
    /**
     * A kept count with the revision of now.
     * @param counts - The kept count.
     * @param revision - The revision now.
     * @returns The count, the same object while the revision stands.
     */
    const stampedWith = (counts: StyleCounts, revision: string): StyleCounts => {
        if (counts.revision === revision) {
            return counts;
        }
        const last = restamped.get(counts);
        if (last?.revision === revision) {
            return last;
        }
        const next = { ...counts, revision };
        restamped.set(counts, next);
        return next;
    };
    // What a layer selects among the drawn elements, kept as its counts are: what is drawn reads
    // the stack too (a hidden look, the time window's layer between ghost and hide).
    const keptMembership = countCache(countResultFree, sources.stateRevision);
    /** {@link keptMembership} across selection, hover and pin changes, for a selector that does not follow them. */
    const keptMembershipPointerFree = countCache(countResultFreeBesidesPointer, sources.stateRevisionBesidesPointer);

    /**
     * The stack as it paints: a hidden row's layers read as disabled. A branches view suspends
     * every layer but the floor, so under one the floor paints the base look: without it every
     * node would be drawn unstyled, a new mesh for each of them, and again for each when the view
     * ends.
     * @param stack - The stack.
     * @returns The stack the repaint and every reading of it use.
     */
    const painting = (stack: readonly CompiledLayer[]): readonly CompiledLayer[] => {
        const shown =
            branchesShown === null ? basePainting(stack) : previewStack(paintedStack(stack), branchesShown.layers);
        const specs = sources.transient?.() ?? [];
        if (specs.length === 0) {
            return shown;
        }
        // The same array while the stack and the transient layers stand, so a reading keyed by
        // the stack (an incremental repaint) is not thrown away on every call.
        // Kept per stack, so an undo back to a stack reads the identical joined stack again.
        const layers = transientLayers(specs);
        let joined = paintedWith.get(shown);
        if (joined?.layers !== layers) {
            joined = { layers, stack: [...shown, ...layers] };
            paintedWith.set(shown, joined);
        }
        return joined.stack;
    };

    /** Each painting stack joined with the transient layers, by the stack and the layers it joined. */
    const paintedWith = new WeakMap<
        readonly CompiledLayer[],
        { layers: readonly CompiledLayer[]; stack: readonly CompiledLayer[] }
    >();

    /** The transient layers last compiled, by the array that named them. */
    let compiledTransient: { specs: readonly LayerSpec[]; layers: readonly CompiledLayer[] } | undefined;
    /**
     * The transient layers, compiled.
     * @param specs - The layers.
     * @returns Them, bottom first.
     */
    const transientLayers = (specs: readonly LayerSpec[]): readonly CompiledLayer[] => {
        if (compiledTransient?.specs !== specs) {
            const id = minter();
            const layers = specs.map((spec) => {
                const checked = check(spec, id(spec.name));
                if (checked.layer === null) {
                    // The element writes these layers itself: a malformed one is the element's bug.
                    throw new GraphtyError({
                        code: "E_INTERNAL",
                        message: `The element's own style layer "${spec.name}" is malformed.`,
                        source: "style",
                        details: { errors: checked.result.errors },
                    });
                }
                return checked.layer;
            });
            compiledTransient = { specs, layers };
        }

        return compiledTransient.layers;
    };

    /** The branches view drawn now, and the layers it draws. */
    // A draft view (`showDraft`) is held here too, with no branches view to tell.
    let branchesShown: {
        layers: readonly CompiledLayer[];
        readonly view: BranchesView | null;
        readonly draft?: DraftView;
    } | null = null;
    /** One suspended stand-in per layer, so a repaint sees the same object each time. */
    const suspended = new WeakMap<CompiledLayer, CompiledLayer>();

    /**
     * The stack a branches view paints: the floor as it is, every other layer
     * suspended in its place, the view's layers on top, and the selection ring and hover mark
     * above them, so a reader still sees what is selected and what the pointer is on.
     * @param stack - The stack as it paints without the view.
     * @param layers - The view's layers.
     * @returns The stack.
     */
    const previewStack = (
        stack: readonly CompiledLayer[],
        layers: readonly CompiledLayer[],
    ): readonly CompiledLayer[] => {
        const floor = floorOf(stack);
        const marks = stack.filter((entry) => !floor.has(entry.layer.id) && entry.layer.enabled && isStateMark(entry));
        const rest = stack
            .filter((entry) => !marks.includes(entry))
            .map((entry) => {
                if (floor.has(entry.layer.id) || !entry.layer.enabled) {
                    return entry;
                }

                let standIn = suspended.get(entry);
                if (standIn === undefined) {
                    standIn = Object.freeze({ ...entry, layer: Object.freeze({ ...entry.layer, enabled: false }) });
                    suspended.set(entry, standIn);
                }

                return standIn;
            });

        return [...rest, ...layers, ...marks];
    };

    /**
     * Repaint from one picture of the stack to another, outside any edit.
     * @param before - What is drawn.
     * @param after - What to draw.
     */
    const repaintBetween = (before: readonly CompiledLayer[], after: readonly CompiledLayer[]): void => {
        const request = stackChange(before, after);
        const { repaint } = sources;
        if (repaint === undefined || request.edits.length === 0) {
            return;
        }

        // In order, so an end never lands before the view it ends; `settled()` waits on the chain.
        viewPending++;
        viewPasses = viewPasses
            .then(() => repaint(request, PASS_CONTEXT))
            .then(
                () => undefined,
                (error: unknown) => {
                    sources.onRepaintFailed?.(repaintFailure("branches", error));
                },
            )
            .finally(() => {
                viewPending--;
            });
    };
    /** The branches view's repaints, chained. */
    let viewPasses: Promise<void> = Promise.resolve();
    /** How many of {@link viewPasses} have not landed yet. */
    let viewPending = 0;

    /** What each layer of the view drawn now draws (see `branchLayers`). */
    let shownKeys: readonly string[] = [];

    /**
     * The stack as it paints without a branches view: a hidden row's layers read as disabled.
     * @param stack - The stack.
     * @returns The stack.
     */
    const basePainting = (stack: readonly CompiledLayer[]): readonly CompiledLayer[] => paintedStack(stack);

    /**
     * The layers of the stack by id, cached until the stack changes.
     * @returns The index.
     */
    const byId = (): ReadonlyMap<LayerId, CompiledLayer> => {
        const stack = current();
        if (indexCache?.of !== stack) {
            indexCache = { of: stack, byId: new Map(stack.map((entry) => [entry.layer.id, entry])) };
        }

        return indexCache.byId;
    };

    /**
     * The stack as data, cached until it changes.
     * @returns The layers, bottom first.
     */
    const listed = (): NonNullable<typeof listCache> => {
        const stack = current();
        if (listCache?.of !== stack) {
            // A hidden row's layers keep their own `enabled` and say `hidden`, so a reader of the
            // list sees what paints without losing what the author wrote.
            const hidden = hiddenRowKeys(stack);
            const layers = Object.freeze(
                stack.map((entry) =>
                    hidden.has(rowKeyOf(entry))
                        ? Object.freeze({ ...entry.layer, hidden: true as const })
                        : entry.layer,
                ),
            );
            listCache = { of: stack, layers, byId: new Map(layers.map((layer) => [layer.id, layer])) };
        }

        return listCache;
    };
    const listLayers = (): readonly Layer[] => listed().layers;

    /**
     * The first version of each edited layer, by every later version of it. An edit compiles a new
     * layer object under the same id, and so does a removal followed by an add of the same name,
     * which recycles the id: only an edit continues the layer, so only an edit is linked here.
     */
    const firstVersion = new WeakMap<CompiledLayer, CompiledLayer>();
    const versionsOf = (entry: CompiledLayer): CompiledLayer => firstVersion.get(entry) ?? entry;

    /** The last bindings each layer was painted with, by its first version, for {@link steadyEncodingOf}. */
    const lastPainted = new WeakMap<CompiledLayer, readonly PreparedBinding[]>();
    /**
     * The layer versions a finished repaint has passed over. A version not in it was written after
     * the last pass, and its repaint is still to come (issue #9981).
     */
    const repainted = new WeakSet<CompiledLayer>();
    /**
     * Note the layer versions a pass has painted; a failed pass painted none of them.
     * @param stack - The stack the pass painted.
     * @param failure - What the pass threw, or null.
     */
    const markRepainted = (stack: readonly CompiledLayer[], failure: unknown): void => {
        if (failure === null) {
            for (const entry of stack) {
                repainted.add(entry);
            }
        }
    };

    /**
     * The bindings one layer was painted from, by the id its readers know it by.
     *
     * The translation between the two ways a layer is addressed, in the one place that holds
     * both: `legend()` and `explain()` have a `LayerId`, and the pass that prepared the bindings
     * is keyed by the compiled layer object so that a recycled id cannot answer for a layer that
     * has gone. A layer that is not in the stack, and a session with nothing prepared at all,
     * both read as no bindings -- which is the truthful answer rather than a degraded one.
     * @param layerId - The layer.
     * @returns Its prepared bindings, fixed values first and rules second.
     */
    const encodingOf: EncodingLookup = (layerId) => {
        // A branches view's layers are drawn and explained, though the stack does not hold them.
        const own = byId().get(layerId);
        const entry = own ?? branchesShown?.layers.find((each) => each.layer.id === layerId);
        const prepared = entry === undefined || sources.encoding === undefined ? NO_BINDINGS : sources.encoding(entry);
        if (own === undefined) {
            return prepared;
        }
        if (prepared.length > 0) {
            lastPainted.set(versionsOf(own), prepared);
            return prepared;
        }
        // A layer edited while a branches view suspends it is not painted until the view ends and
        // its repaint lands, and nor is one edited since the last pass (an edit that records an
        // undo step tells `history:changed` before its repaint, issue #9981). Until then the
        // stack's readings (counts, agreement, the legend) read what it last painted, never
        // "nothing" -- which would read it as covered by a layer below on every element it matches.
        const steady = branchesShown === null && viewPending === 0 && repainted.has(own);
        if (steady) {
            return prepared;
        }
        const last = lastPainted.get(versionsOf(own));
        if (last !== undefined) {
            return last;
        }
        // A layer never painted (a run's new layer, before its pass) is prepared now, as its pass
        // will prepare it, rather than read as painting nothing: a reading taken before the pass
        // would otherwise be thrown away and walked again when it lands (issue #11770).
        if (branchesShown !== null || viewPending !== 0 || sources.prepare === undefined) {
            return prepared;
        }
        const ahead = sources.prepare(own);
        if (ahead.length > 0) {
            lastPainted.set(versionsOf(own), ahead);
        }
        return ahead;
    };

    /**
     * Whether {@link encodingOf} answers a layer from its last paint: an edited version not yet
     * prepared. Its bindings then change when the repaint lands, even where a key spelling them
     * (a `hidden` set, a paint function) cannot tell the two apart.
     * @param own - The layer's compiled entry in the stack.
     * @returns True while it is read from its last paint.
     */
    const readsLastPaint = (own: CompiledLayer): boolean =>
        !repainted.has(own) && (sources.encoding?.(own).length ?? 0) === 0 && lastPainted.has(versionsOf(own));

    /**
     * The scale the last paint read each channel of one layer through, for a value-table edit that
     * names the scale a binding left to its column.
     * @param layerId - The layer.
     * @returns The lookup by channel.
     */
    const scaleReadOf =
        (layerId: LayerId): ScaleRead =>
        (channel) =>
            encodingOf(layerId).find((each) => each.channel === channel)?.scale;

    /**
     * What a layer was last painted with, for the group reads: between an edit of a layer and the
     * repaint that follows it the layer has no prepared bindings, and `groups` and `categories`
     * would answer "none" for that moment -- a group editor reading them on the edit's change
     * event would close and reopen. They read the layer's last paint instead; `categoriesOf`
     * matches each binding by its path, so a binding that now reads another value is not answered
     * from the old one. A layer added under a departed layer's id is not that layer and has no
     * last paint, so it is never answered from the departed layer's.
     * @param layerId - The layer.
     * @returns Its prepared bindings, or the last ones while a repaint is pending.
     */
    const steadyEncodingOf: EncodingLookup = (layerId) => {
        const prepared = encodingOf(layerId);
        const entry = byId().get(layerId);
        return entry === undefined || prepared.length > 0 ? prepared : (lastPainted.get(versionsOf(entry)) ?? prepared);
    };

    /**
     * What a layer's counts are read from: the stack's own layers, never a branches view's.
     * @returns The sources.
     */
    const countSources = (): ExplainSources => ({
        ...explainSources,
        stack: () => basePainting(current()),
        matches: selectorMatches(),
        paints: paintAnswers(),
    });

    /**
     * Which elements each selector matches, kept while the reading token stands: the several
     * readings a panel takes after one filter change test each selector on each element once.
     * @returns The selector answers of this moment.
     */
    const selectorMatches = (): SelectorMatches => keptMatches("selectorMatches", createSelectorMatches);
    /**
     * Whether each binding that reads data paints each element, kept as the selector answers are.
     * @returns The paint answers of this moment.
     */
    const paintAnswers = (): PaintAnswers => keptMatches("paintAnswers", createPaintAnswers);

    /** What an explanation, an unbound report and a resolved rule are read from. */
    const explainSources: ExplainSources = {
        stack: () => painting(current()),
        encoding: encodingOf,
        elements: sources.elements,
        nodeIndex: sources.nodeIndex ?? NO_INDEX,
        edgeIndex: sources.edgeIndex ?? NO_INDEX,
        ...(sources.paths === undefined ? {} : { paths: sources.paths }),
        ...(sources.directed === undefined ? {} : { directed: sources.directed }),
        ...(sources.edgeDirected === undefined ? {} : { edgeDirected: sources.edgeDirected }),
        ...(sources.liftDrawn === undefined ? {} : { liftDrawn: sources.liftDrawn }),
    };

    /**
     * The elements a scope resolves to, as dense indices.
     * @param scope - The scope.
     * @returns Its nodes and edges.
     */
    const elementsOf = (scope: Scope): AgreementElements => {
        const resolved = sources.resolveScope?.(scope) ?? emptyScope();
        // The bitmaps behind the scope are already in dense index order: read them, rather than
        // spell every element as an id and look each id up again. A legend reads this once per
        // layer on every style change, and on the airline routes (36,906 edges, 31 layers) the
        // id round trip held the page for a minute after a Louvain run.
        const behind = resolutionBehind(resolved);
        if (behind !== undefined) {
            return indicesBehind(behind.resolution, behind.graph);
        }

        return {
            nodes: indicesOf(resolved.nodes, (id) => explainSources.nodeIndex(id)),
            edges: indicesOf(resolved.edges, (id) => explainSources.edgeIndex(id)),
        };
    };

    /**
     * The elements drawn, as sets, kept while the reading token stands: a panel's readings each
     * asked for them, and building them is about 15 ms on 50,000 nodes (issue #10557).
     * @returns The drawn nodes and edges.
     */
    const drawnSets = (): { readonly nodes: ReadonlySet<number>; readonly edges: ReadonlySet<number> } =>
        kept("drawnSets", () => {
            const drawn = elementsOf(DRAWN);
            return { nodes: new Set(drawn.nodes), edges: new Set(drawn.edges) };
        });

    /**
     * The elements of a scope that the working graph shows: all of them while it is off.
     * @param scope - The scope.
     * @returns Its elements, less what a filter hides while the working graph is on.
     */
    const shownElementsOf = (scope: Scope): AgreementElements => {
        if (sources.workingGraph?.() !== true) {
            return elementsOf(scope);
        }
        const shown = (): AgreementElements => {
            shownCounters.filters++;
            // Both bitmaps at hand: one AND a word, in dense index order as the filter below keeps.
            const of = sources.resolveScope?.(scope);
            const drawn = sources.resolveScope?.(DRAWN);
            const a = of === undefined ? undefined : resolutionBehind(of);
            const b = drawn === undefined ? undefined : resolutionBehind(drawn);
            if (a !== undefined && a.graph === b?.graph) {
                const both = (x: U32, y: U32): U32 => x.map((word, at) => word & (y[at] ?? 0));
                return {
                    nodes: maskToIndices(both(a.resolution.nodes, b.resolution.nodes), a.graph.nodeCount),
                    edges: maskToIndices(both(a.resolution.edges, b.resolution.edges), a.graph.edgeCount),
                };
            }
            const elements = elementsOf(scope);
            const { nodes, edges } = drawnSets();
            return {
                nodes: [...elements.nodes].filter((index) => nodes.has(index)),
                edges: [...elements.edges].filter((index) => edges.has(index)),
            };
        };
        // A panel reads the graph or the selection beneath and over a row, more than once a render: kept
        // while the reading token stands, the drawn elements of 50,000 nodes are filtered once, not per read
        // (issue #11798).
        return typeof scope === "string" ? kept(`shown:${scope}`, shown) : shown();
    };

    /**
     * Whether every element of a kind is drawn: no filter step hides any.
     * @param target - The kind.
     * @returns True when the drawn elements are all of them.
     */
    const everyDrawn = (target: SelectorTarget): boolean => {
        const drawn = sources.resolveScope?.(DRAWN);
        const whole = sources.resolveScope?.(WHOLE_GRAPH);
        if (drawn === undefined || whole === undefined) {
            return false;
        }
        return target === "node" ? drawn.nodeCount === whole.nodeCount : drawn.edgeCount === whole.edgeCount;
    };

    /**
     * How many of the elements in a scope one layer selects carry each value of a path.
     * @param id - The layer.
     * @param path - The category path.
     * @param scope - The elements counted.
     * @returns The count by value, spelled as a category is.
     */
    const categoryCounts = (id: LayerId, path: Path, scope: Scope): Map<string, number> => {
        const { selector, layer } = require(id);
        const { nodes, edges } = elementsOf(scope);
        const onNodes = layer.target === "node";
        const read = onNodes ? sources.elements.nodeValue : sources.elements.edgeValue;
        const held = new Map<string, number>();
        for (const index of onNodes ? nodes : edges) {
            if (selector.test === null || selector.test(index)) {
                const key = String(read(index, path));
                held.set(key, (held.get(key) ?? 0) + 1);
            }
        }

        return held;
    };

    /**
     * What a layer selects among the elements no filter step hides, and how many of its kind those
     * are: the style selector's base (`StyleCounts.visible`, a legend block's `scope`).
     * @param id - The layer.
     * @returns The two counts.
     */
    const amongDrawn = (id: LayerId): { readonly matched: number; readonly of: number } => {
        // Kept as `counts` is: the graphty app reads the legend on every run and style event, and
        // each read walked every drawn element through the layer's selector (issue #10227).
        const layer = byId().get(id)?.layer;
        const cache = layer === undefined || followsReader(layer) ? keptMembership : keptMembershipPointerFree;
        const selector = JSON.stringify(layer?.selector ?? null);
        const key = [
            "amongDrawn",
            id,
            sources.workingGraph?.() === true,
            layer?.target,
            layer?.selector,
            resultsReadBy(selector, drawnShape()),
        ];
        return cache(JSON.stringify(key), () => walkDrawn(id));
    };
    /**
     * The walk behind {@link amongDrawn}.
     * @param id - The layer.
     * @returns The two counts.
     */
    const walkDrawn = (id: LayerId): { readonly matched: number; readonly of: number } => {
        drawnCounters.walks++;
        const compiled = byId().get(id);
        const edges = compiled?.layer.target === "edge";
        const drawn = sources.drawn?.() ?? elementsOf(DRAWN);
        const test = compiled?.selector.test ?? null;
        // Through the kept answers: the layer's counts test the same selector on the same elements.
        const matches = selectorMatches();
        let matched = 0;
        let of = 0;
        for (const index of edges ? drawn.edges : drawn.nodes) {
            of++;
            if (test === null || matches(test, index)) {
                matched++;
            }
        }
        return { matched, of };
    };

    /**
     * The layers some rows of the tree hold: both parts of a two-kind row, every layer in a folder.
     * @param ids - The rows.
     * @returns The layers, bottom first, once each.
     * @throws A `GraphtyError` with code `E_UNKNOWN_LAYER` when the tree holds no such row.
     */
    const layersOfRows = (ids: readonly StyleRowId[]): Layer[] => {
        const stack = current();
        const rows = rowsOf(stack);
        const wanted = new Set<LayerId>();
        for (const id of ids) {
            const found = findRow(rows, id);
            if (found === undefined) {
                throw unknownRow(id, rows);
            }

            const keys = found.row.kind === "folder" ? layerIdsOf(found.row.children ?? []) : [found.row.id];
            for (const key of keys) {
                for (const part of rowParts(stack, key)) {
                    wanted.add(part.layer.id);
                }
            }
        }

        return stack.filter((entry) => wanted.has(entry.layer.id)).map((entry) => entry.layer);
    };

    /**
     * The stack as it paints, cut beneath one row of the tree: every layer under it.
     * @param id - The row.
     * @returns The layers beneath it, bottom first.
     * @throws A `GraphtyError` with code `E_UNKNOWN_LAYER` when the tree holds no such row.
     */
    const stackBelow = (id: StyleRowId): readonly CompiledLayer[] => {
        const rows = rowsOf(current());
        if (findRow(rows, id) === undefined) {
            throw unknownRow(id, rows);
        }

        // The tree order is the paint order, so the rows met before this one are the consumer
        // layers beneath it, and they are a prefix of the consumer layers in the stack.
        const beneath = new Set<LayerId>();
        const walk = (list: Rows): boolean =>
            list.some((row) => {
                if (row.id === id) {
                    return true;
                }

                if (row.kind === "layer") {
                    beneath.add(row.id);
                    return false;
                }

                return walk(row.children ?? []);
            });
        walk(rows);

        // The stack's own layers: a branches view drawn for picking is not what a row lies on.
        const painted = basePainting(current());
        const cut = painted.findIndex((entry) => !beneath.has(rowKeyOf(entry)));

        return cut === -1 ? painted : painted.slice(0, cut);
    };

    /** What a legend is read from. */
    const legendSources: LegendSources = {
        // The stack's own layers: a branches view's stand-ins are not layers and never reach a key.
        layers: () => basePainting(current()).map((entry) => entry.layer),
        holdsBase: (layer) => floorOf(current()).has(layer.id),
        encoding: encodingOf,
        ...(sources.field === undefined ? {} : { field: sources.field }),
        ...(sources.groupRanks === undefined ? {} : { groupRanks: sources.groupRanks }),
        valueLabels: (path) => valueLabelsAt(dispatcher.state.valueLabels, path),
        // Among what is shown while the working graph is on, as the scale it paints with (decision 18).
        painted: (id) => api.counts(id, sources.workingGraph?.() === true ? {} : { scope: "graph" }).painted,
        // What the layer selects among the elements drawn: a filter step that hides some of them
        // takes them out of the count, so a key never counts nodes the drawing does not show.
        selects: (id) => {
            const whole = sources.resolveScope?.(WHOLE_GRAPH) ?? emptyScope();
            const edges = byId().get(id)?.layer.target === "edge";
            const { matched, of } = amongDrawn(id);
            return { count: matched, of: edges ? whole.edgeCount : whole.nodeCount, visible: of };
        },
        reach: (id, channel) =>
            kept(JSON.stringify(["reach", id, channel]), () =>
                valueReach(id, channel, elementsOf(WHOLE_GRAPH), countSources()),
            ),
        carried: (id, path) => kept(JSON.stringify(["carried", id, path]), () => categoryCounts(id, path, WHOLE_GRAPH)),
        // With the working graph on, a row is a category some shown element of the layer carries.
        shown: (id, channel) => {
            const binding = byId().get(id)?.layer.encode?.[channel];
            if (sources.workingGraph?.() !== true || binding === undefined || !("by" in binding)) {
                return undefined;
            }

            // A layer that selects every element, with every element drawn, shows every category its column
            // carries: no walk (a label read from each of 50,000 names counted them all, issue #11695).
            const target = byId().get(id)?.layer.target;
            if (byId().get(id)?.selector.test === null && target !== undefined && everyDrawn(target)) {
                return undefined;
            }

            drawnCounters.shownWalks++;
            const held = categoryCounts(id, binding.by, DRAWN);
            return new Set([...held].filter(([, count]) => count > 0).map(([key]) => key));
        },
        reached: (id, channel) => {
            const binding = byId().get(id)?.layer.encode?.[channel];
            if (binding === undefined || !("by" in binding)) {
                return undefined;
            }
            const { bins } = api.preview(binding, { channel, within: id });
            return new Set(
                bins.filter((bin) => bin.count > 0 && bin.value !== undefined).map((bin) => String(bin.value)),
            );
        },
        // Only a `{match:"has"}` layer below can be answered: its elements are the ones a column
        // lists, and each is put to the compiled test of the layer above. Every other shape would
        // need a walk over the whole graph, and a legend is read on every style change.
        covers: (above, below) => {
            if (below.selector.match !== "has") {
                return false;
            }

            const rows = sources.elements.measured?.(below.selector.path, below.target);
            const test = byId().get(above.id)?.selector.test;

            if (rows === undefined || rows.length === 0 || test === undefined) {
                return false;
            }

            for (let at = 0; at < rows.length; at++) {
                if (test !== null && !test(rows[at])) {
                    return false;
                }
            }

            return true;
        },
    };

    /** The default palettes this session fills in, and the bindings that took one (see `paletteDefaults.ts`). */
    const paletteState = createPaletteDefaults({
        scales,
        fresh: (id) => {
            const own = byId().get(id);
            return own === undefined || sources.encoding === undefined ? NO_BINDINGS : sources.encoding(own);
        },
    });
    const { defaulted, paletteKindOf, withDefaultPalettes, withResolvedPalettes } = paletteState;

    /**
     * What a data spec's sample node is called: the plain words a layer sets as its label, else its name in the
     * data (a template such as "{data.label}" is not words), else its id.
     * @param node - The node.
     * @param label - What the stack sets on `node.label` for it.
     * @returns The name.
     */
    const sampleName = (node: NodeId, label: unknown): string => {
        if (typeof label === "string" && label !== "" && !label.includes("{")) {
            return label;
        }

        return sources.nodeName?.(node) ?? String(node);
    };

    /**
     * The prepared data spec one layer paints on a data channel.
     * @param layerId - The layer.
     * @param channel - The data channel.
     * @returns The preparation, or null when the layer has not painted one (hidden, disabled, or no such spec).
     * @throws `E_UNKNOWN_LAYER`.
     */
    const dataPrepared = (layerId: LayerId, channel: DataChannel): PreparedData | null => {
        if (!byId().has(layerId)) {
            throw unknownLayer(
                layerId,
                listLayers().map((each) => each.id),
            );
        }

        return encodingOf(layerId).find((binding) => binding.data?.channel === channel)?.data?.prepared ?? null;
    };

    /**
     * What one node draws from a prepared spec, with the layers above it read: the one answer `dataFacts` and
     * `dataSample` share, so a node a layer above paints over is undrawn in both.
     * @param prepared - The preparation.
     * @param layerId - Its layer.
     * @param channel - The data channel.
     * @param node - The node.
     * @param index - Its dense index.
     * @returns The facts.
     */
    const dataFactsAt = (
        prepared: PreparedData,
        layerId: LayerId,
        channel: DataChannel,
        node: NodeId,
        index: number,
    ): DataFacts => {
        const explained = explainStyle({ node }, explainSources);
        const result = prepared.resolve(index, (each) => (explained.merged as Record<string, unknown>)[each]);
        const order = listLayers().map((each) => each.id);
        const above = explained.channels.find(
            (each) =>
                result.fills[each.channel] !== undefined &&
                each.layerId !== layerId &&
                order.indexOf(each.layerId) > order.indexOf(layerId),
        );
        return Object.freeze({
            node,
            name: sampleName(node, explained.merged["node.label"]),
            entries: result.entries,
            undrawn:
                above === undefined
                    ? result.undrawn
                    : {
                          code: "data.paintedOver" as const,
                          params: { channel, layerId: above.layerId, filled: above.channel },
                      },
            categories: prepared.categories(),
            ...paletteOfSpec(byId().get(layerId)?.layer.set?.[channel]),
            ...(prepared.largestTotal === null ? {} : { largestTotal: prepared.largestTotal }),
        });
    };

    /**
     * The palette a data spec colors its categories from: its own, else the default for groups; none when it lists
     * its own colors.
     * @param spec - The spec as the layer holds it.
     * @returns The palette, as a facts member.
     */
    const paletteOfSpec = (spec: unknown): { palette?: PaletteId } => {
        const own = spec as { readonly palette?: PaletteId; readonly colors?: readonly string[] } | undefined;
        if (own?.colors !== undefined) {
            return {};
        }

        return { palette: own?.palette ?? DEFAULT_CATEGORICAL_PALETTE };
    };

    /**
     * How many nodes the session holds, counted from the ids it answers.
     * @returns The count.
     */
    const nodeCountOf = (): number => (sources.resolveScope?.(WHOLE_GRAPH) ?? emptyScope()).nodeCount;

    /**
     * The refusal of a specification, told to whoever watches as well: a run nobody awaited
     * rejects with no trace, so a layer refused for its shaders went unseen (issue #5972).
     * @param name - What the layer was called.
     * @param result - The verdict.
     * @returns The error to reject with.
     */
    const refused = (name: string, result: ValidationResult): GraphtyError => {
        const problems = result.errors.flatMap((problem) => (problem.fact === undefined ? [] : [problem.fact]));
        if (problems.length > 0) {
            sources.onRefused?.({ problems: Object.freeze(problems) });
        }

        return refusedSpec(name, result);
    };

    /**
     * Check one layer specification against this session.
     * @param given - The specification.
     * @param id - The id it would carry.
     * @param admit - Whether a scope selector is admitted as at a write door (false for a
     *     document's layer, which may name a set of the session it was saved in).
     * @param mayBeEmpty - Passed on to the check, which no longer reads it (issue #5905).
     * @returns The verdict and, when it is sound, the compiled layer.
     */
    const check = (given: LayerSpec, id: LayerId, admit = true, mayBeEmpty = false): LayerCheck => {
        const options: LayerCheckOptions = {
            id,
            ...(mayBeEmpty ? { mayBeEmpty } : {}),
            elements: sources.elements,
            scales,
            ...(sources.paths === undefined ? {} : { paths: sources.paths }),
            // A document's layer may name a set of the session it was saved in: kept, and reported
            // detached, rather than refused.
            ...(sources.admitScope === undefined || !admit ? {} : { admitScope: sources.admitScope }),
            ...(sources.admitRule === undefined || !admit ? {} : { admitRule: sources.admitRule }),
            // A document's layer may name a shader this page has not registered: kept, and
            // reported as drawing nothing (`styles.counts`), rather than refused.
            ...(admit ? {} : { shaders: "report" as const }),
        };

        // A layer naming a removed channel (a saved halo or node outline) reads as the look's current channels.
        const read = readRemovedChannels(given);
        const checked = checkLayerSpec(withDefaultPalettes(read.spec, id), options);
        if (read.dropped.length === 0) {
            return checked;
        }

        const removed = read.dropped.map((channel): CodedFact<GraphtyWarningCode> => ({
            code: "W_CHANNEL_REMOVED",
            params: { channel, layer: given.name },
        }));

        return {
            ...checked,
            result: { ...checked.result, warnings: Object.freeze([...checked.result.warnings, ...removed]) },
        };
    };

    /**
     * A minter for one edit, which remembers what it has already handed out.
     *
     * An edit that adds several layers at once -- a route that paints nodes and edges, a document
     * with three layers of the same name -- mints several ids before any of them is in the stack,
     * so the ids it has just minted have to count as taken or the second would collide with the
     * first and quietly replace it.
     * @returns A function that mints one free id per call.
     */
    const minter = (): ((name: unknown) => LayerId) => {
        const taken = new Set(byId().keys());

        return (name: unknown): LayerId => {
            const id = mintLayerId(typeof name === "string" ? name : "", taken);
            taken.add(id);

            return id;
        };
    };

    /**
     * The ids a document's layers get: each one's saved id when it is a legible id no layer in the
     * session (nor an earlier layer of the document) holds, else one minted from its name. The
     * saved ids are claimed first, so a minted id never takes one a later layer saved.
     * @param document - The document.
     * @param freed - Ids the same step takes out of the session, which the document may have.
     * @returns The ids, by place.
     */
    const documentIds = (document: StyleDocument, freed: ReadonlySet<LayerId> = new Set()): LayerId[] =>
        documentLayerIds(
            document.layers.map((spec) => spec.name),
            document.ids,
            new Set([...byId().keys()].filter((id) => !freed.has(id))),
        );

    /**
     * The id a new layer gets, which is free of every id the stack already holds.
     * @param name - What the layer is called.
     * @returns The minted id.
     */
    const mint = (name: unknown): LayerId => minter()(name);

    /**
     * The layer at an id, or the refusal for naming one that is not there.
     * @param id - The id.
     * @returns The compiled layer.
     * @throws A `GraphtyError` with code `E_UNKNOWN_LAYER` when the stack holds none with that id.
     */
    const require = (id: LayerId): CompiledLayer => {
        const found = byId().get(id);

        if (found === undefined) {
            throw unknownLayer(
                id,
                current().map((entry) => entry.layer.id),
            );
        }

        return found;
    };

    /**
     * Where a layer sits in the stack now.
     * @param id - The layer id.
     * @returns The index, bottom first.
     */
    const positionOf = (id: LayerId): number => current().findIndex((entry) => entry.layer.id === id);

    /**
     * What a run asks of the session holding it.
     * @param label - What to call the edit.
     * @returns The surroundings.
     */
    const surroundingsFor = (label: string): RunSurroundings => ({
        label: () => label,
        // A style edit is not one of the runs a consumer browses: it holds no result to rank and
        // nothing binds a layer to it, so it never takes a place in the runs list.
        queuePosition: () => null,
        // Never stale: the stack is the session's own state, so an edit's answer cannot go on
        // describing a stack that has changed underneath it.
        stale: () => null,
        resolveScope: () => sources.resolveScope?.(WHOLE_GRAPH) ?? emptyScope(),
        // No queue: the edit is written when it is dispatched, and the repaint follows on the
        // derivation lane, which never cancels or reorders it.
        enqueue: (body: RunBody): RunTicket => {
            void body(IMMEDIATE);

            return NO_TICKET;
        },
    });

    /**
     * Make one edit: dispatch its command, which writes the new stack at once, and hand back a
     * run that settles once the pass repainting it has run.
     *
     * A signal already aborted writes nothing. A cancel or an abort after the call does NOT take
     * the edit back: it has been recorded, and may have merged into a larger step, so undo is the
     * way back. The run then resolves with the edit applied.
     * @param verb - Which door the edit came through, which is what the run is called.
     * @param label - What to call it.
     * @param command - The command, or a function from state to one for a door that resolves late.
     * @param options - A signal, and a progress handler.
     * @returns The run.
     */
    /**
     * The model URLs the page's code named in a layer it added or updated itself.
     *
     * ponytail: grows for the life of the session, so a URL code once named stays fetchable after
     * its layer is gone; track it per layer id if a page ever needs to withdraw that.
     */
    const codeModelUrls = new Set<string>();

    /**
     * Record the model URL a direct add or update from code names. A layer that says it came from
     * anything but the user (an AI command, a run, a template, a plugin) is not code's own.
     * @param spec - The specification or patch as the caller handed it.
     */
    const noteCodeModel = (spec: Partial<LayerSpec>): void => {
        for (const named of [spec.set?.["node.model"], spec.set?.["node.texture"], spec.set?.["node.image"]]) {
            if (typeof named === "string" && !named.startsWith("asset:") && (spec.source?.by ?? "user") === "user") {
                codeModelUrls.add(named);
            }
        }
    };

    const edit = <T>(
        verb: StyleVerb,
        label: string,
        command: StyleCommand | ((state: ProjectState) => StyleCommand) | StyleBatch,
        options: RunOptions,
    ): Run<T> => {
        edits++;
        const params: Readonly<Record<string, unknown>> = Object.freeze({ edit: edits, verb });
        // Only a signal that is already aborted is handed over: it refuses the edit before anything
        // is written. One aborted later has nothing left to stop. Disposal cancels what is pending.
        const stops = [options.signal?.aborted === true ? options.signal : undefined, sources.disposed].filter(
            (entry) => entry !== undefined,
        );
        const signal = stops.length > 1 ? AbortSignal.any(stops) : stops[0];
        const definition: RunDefinition<T> = {
            algorithm: `styles.${verb}`,
            caveats: EDIT_CAVEATS,
            engine,
            exact: null,
            fields: NO_FIELDS,
            id: deriveRunId({
                algorithm: `styles.${verb}`,
                exact: null,
                params,
                sample: null,
                scope: WHOLE_GRAPH,
                seed: null,
            }),
            params,
            sample: null,
            seed: null,
            // "fact" rather than a per-element shape: an edit publishes what changed about the
            // stack, not a column of values to rank or bin.
            shape: "fact",
            style: false,
            timeBoxMs: null,
            // A cancel settles the run with the edit applied rather than rejecting it.
            publishOnCancel: true,
            execute: async () => {
                if (options.dryRun === true) {
                    throw new GraphtyError({
                        code: "E_UNSUPPORTED",
                        message:
                            "A style edit cannot be a dry run. Ask whether a layer is valid with " +
                            "styles.validate(spec), which performs nothing, and how much it would match " +
                            "with session.plan().",
                        source: "style",
                        details: { op: `styles.${verb}` },
                    });
                }

                if ("batch" in command) {
                    // Several layers written as one step: a transaction, joining the caller's own
                    // when there is one, since the dispatcher routes it there.
                    const members = command.batch();
                    const loading = loadNamedShaders(members);
                    // Dispatched together, not one after another: each member writes its draft as it is
                    // dispatched, and awaiting each in turn would let a repaint pass run between them.
                    const transact = (): Promise<EditOutcome<unknown>[]> =>
                        dispatcher.transaction(
                            label,
                            async (scope) =>
                                (await Promise.all(
                                    members.map((member) => scope.dispatch(member)),
                                )) as EditOutcome<unknown>[],
                        );
                    // A shader body still loading holds the write off the queue: counted as owed
                    // meanwhile, so a settle wait does not find the queue idle and end without it.
                    const outcomes = await (loading === undefined
                        ? transact()
                        : dispatcher.ahead(loading.then(transact)));
                    await Promise.all(outcomes.map((outcome) => outcome.painted));
                    const results = outcomes.map((outcome) => outcome.result);

                    return { result: (command.result === undefined ? results : command.result(results)) as T };
                }

                const loading = loadNamedShaders(command);
                const outcome = (await (loading === undefined
                    ? dispatcher.dispatch(command)
                    : dispatcher.ahead(loading.then(() => dispatcher.dispatch(command))))) as EditOutcome<T>;
                await outcome.painted;

                return { result: outcome.result };
            },
            ...(signal === undefined ? {} : { signal }),
            ...(options.onProgress === undefined ? {} : { onProgress: options.onProgress }),
        };

        const run = new ManagedRun<T>(definition, surroundingsFor(label));
        run.start();

        return run;
    };

    /**
     * Where a new layer goes, read from the neighbor it was told to sit next to.
     * @param at - The position, or undefined for the top of the stack.
     * @returns The index it would be inserted at, bottom first.
     * @throws A `GraphtyError` with code `E_BAD_COMMAND` when both neighbors were named, and
     *     `E_UNKNOWN_LAYER` when the named one is not in the stack.
     */
    const insertionIndex = (at: LayerPosition | undefined): number => {
        const { length } = current();
        if (at === undefined) {
            return length;
        }

        if (at.above !== undefined && at.below !== undefined) {
            throw new GraphtyError({
                code: "E_BAD_COMMAND",
                message: "A layer sits in one place: name either the layer to sit above or the layer to sit below.",
                source: "style",
                details: { above: at.above, below: at.below },
            });
        }

        if (at.above !== undefined) {
            require(at.above);
            const [last] = rowParts(current(), at.above).slice(-1);

            return positionOf(last.layer.id) + 1;
        }

        if (at.below !== undefined) {
            require(at.below);

            return positionOf(rowParts(current(), at.below)[0].layer.id);
        }

        return length;
    };

    /**
     * Where a style document's layers go.
     * @param at - The position, or undefined for the top.
     * @returns The index they are inserted at, bottom first.
     * @throws A `GraphtyError` with `E_BAD_COMMAND` for a position that is none of the three, and
     *     `E_UNKNOWN_LAYER` when the layer to sit beneath is not in the stack.
     */
    const templateIndex = (at: TemplatePosition | undefined): number => {
        const stack = current();
        if (at === undefined || at === "top") {
            return stack.length;
        }

        if (at === "aboveBase") {
            // Directly above the floor, the bottom row that selects everything.
            const floor = floorOf(stack);
            return stack.filter((entry) => floor.has(entry.layer.id)).length;
        }

        if (typeof at === "object" && at !== null && typeof at.before === "string") {
            require(at.before);
            return positionOf(at.before);
        }

        throw badCommand('A style document goes at "top", "aboveBase" or { before: <layer id> }.', { field: "at" });
    };

    /**
     * The runs this session can look up, or the refusal a session that cannot look one up gives.
     * @param verb - What was being attempted, for the refusal.
     * @returns Where a run is looked up.
     * @throws A `GraphtyError` with code `E_UNSUPPORTED` when no lookup was handed in.
     */
    /**
     * The column a column encoding names, and its declaration.
     * @param spec - The column encoding.
     * @returns The column's descriptor and declaration.
     * @throws A `GraphtyError` with `E_UNSUPPORTED` in a session with no columns, and
     *     `E_UNKNOWN_ATTRIBUTE` for a column no record carries.
     */
    const columnOf = (
        spec: ColumnEncodingSpec,
    ): { column: AttributeDescriptor; declaration: MeasurementDeclaration | undefined } => {
        const { columns } = sources;
        if (columns === undefined) {
            throw new GraphtyError({
                code: "E_UNSUPPORTED",
                message: "This session holds no data columns to encode.",
                source: "style",
                details: { op: "styles.encode" },
            });
        }

        const column = resolveColumn(columns.attributes(), spec.column);
        return { column, declaration: columns.declaration(column) };
    };

    /**
     * The layer a column encoding adds, with its defaults written in.
     * @param spec - The column encoding.
     * @returns The layer.
     */
    const planColumn = (spec: ColumnEncodingSpec): LayerSpec => {
        const { column, declaration } = columnOf(spec);
        return planColumnEncoding(spec, column, declaration, scales);
    };

    const requireRuns = (verb: string): EncodingSource => {
        const { runs } = sources;

        if (runs === undefined) {
            throw noRuns(verb);
        }

        return runs;
    };

    /**
     * The plan for putting one new layer into the stack.
     * @param spec - The layer as it would be added.
     * @param index - Where it goes, bottom first.
     * @param id - The id it will carry for the rest of its life.
     * @returns The plan.
     * @throws A `GraphtyError` when the specification is refused.
     */
    const planInsert = (spec: LayerSpec, index: number, id: LayerId): EditPlan<Layer> => {
        const checked = check(spec, id);

        if (checked.layer === null) {
            throw refused(spec.name, checked.result);
        }

        const next = [...current()];
        next.splice(index, 0, checked.layer);

        return {
            stack: next,
            result: checked.layer.layer,
            layers: [checked.layer.layer.id],
            unresolvedPaths: checked.result.unresolvedPaths,
            warnings: checked.result.warnings,
            reason: "add",
        };
    };

    /**
     * The plan for changing one layer, keeping its id and its place in the stack.
     * @param id - The layer to change.
     * @param patch - What to change about it.
     * @param base - The stack to change, when an edit changes several layers in one step.
     * @param keepEmpty - Whether the layer may be left writing nothing.
     * @returns The plan.
     * @throws A `GraphtyError` with whatever the check refuses the merged specification with, and
     *     `E_LOCKED` for a layer the reader locked.
     */
    const planUpdate = (
        id: LayerId,
        patch: Partial<LayerSpec>,
        base: readonly CompiledLayer[] = current(),
        keepEmpty = false,
    ): EditPlan<Layer> => {
        const existing = base.find((entry) => entry.layer.id === id) ?? require(id);

        const key = rowKeyOf(existing);
        if (lockedByReader(rowsOf(current()), key)) {
            const found = findRow(rowsOf(current()), key);
            const holder = [...(found?.ancestors ?? []), ...(found === undefined ? [] : [found.row])].find(
                (row) => row.locked,
            );
            throw readerLocked(existing.layer, holder?.id ?? key);
        }

        const before = specOf(existing.layer);
        const merged: LayerSpec = { ...before, ...clearedEntries(patch) };

        // A layer the stack already holds empty (a row added with no look yet) stays admissible
        // until something writes to it: renaming it or changing what it matches is not emptying it.
        const alreadyEmpty =
            Object.keys(before.set ?? {}).length === 0 && Object.keys(before.encode ?? {}).length === 0;
        const checked = check(merged, id, true, keepEmpty || alreadyEmpty);

        if (checked.layer === null) {
            throw refused(merged.name, checked.result);
        }

        const next = [...base];
        next[base.indexOf(existing)] = checked.layer;

        return {
            stack: next,
            result: checked.layer.layer,
            layers: [id],
            unresolvedPaths: checked.result.unresolvedPaths,
            warnings: checked.result.warnings,
            reason: "update",
        };
    };

    /**
     * The plan for taking one layer out.
     * @param id - The layer.
     * @returns The plan.
     */
    const planRemove = (id: LayerId): EditPlan<void> => {
        require(id);
        const parts = rowParts(current(), id);

        return {
            stack: current().filter((entry) => !parts.includes(entry)),
            result: undefined,
            layers: parts.map((entry) => entry.layer.id),
            unresolvedPaths: NO_PATHS,
            reason: "remove",
        };
    };

    /**
     * The plan for moving one layer.
     * @param id - The layer.
     * @param before - The layer to sit below, or null for the top.
     * @returns The plan.
     */
    const planMove = (id: LayerId, before: LayerId | null): EditPlan<void> => {
        const existing = require(id);

        if (before === id) {
            throw new GraphtyError({
                code: "E_BAD_COMMAND",
                message: "A layer cannot be moved below itself.",
                source: "style",
                target: { kind: "layer", id },
                details: { id },
            });
        }

        const parts = rowParts(current(), id);
        const without = current().filter((entry) => !parts.includes(entry));
        let to = without.length;

        if (before !== null) {
            require(before);
            // Below a row means below its bottom part, so the move never splits a row.
            const below = rowParts(current(), before)[0];
            to = without.indexOf(below);
            if (to === -1) {
                throw new GraphtyError({
                    code: "E_BAD_COMMAND",
                    message: "A row cannot be moved below one of its own parts.",
                    source: "style",
                    target: { kind: "layer", id },
                    details: { id, before },
                });
            }
        }

        const next = [...without];
        next.splice(to, 0, ...parts);

        return {
            stack: next,
            result: undefined,
            layers: parts.map((entry) => entry.layer.id),
            unresolvedPaths: NO_PATHS,
            reason: "move",
            moved: rowKeyOf(existing),
        };
    };

    /**
     * The plan for a sweep: the layers it named, except any the element owns.
     * @param ids - The layers the sweep matched when it was dispatched.
     * @returns The plan.
     */
    const planSweep = (ids: readonly LayerId[]): EditPlan<readonly LayerId[]> => {
        const removing = new Set(
            current()
                .filter((entry) => ids.includes(entry.layer.id))
                .map((entry) => entry.layer.id),
        );
        const removed = current()
            .filter((entry) => removing.has(entry.layer.id))
            .map((entry) => entry.layer.id);

        return {
            stack: current().filter((entry) => !removing.has(entry.layer.id)),
            result: Object.freeze(removed),
            layers: removed,
            unresolvedPaths: NO_PATHS,
            reason: "sweep",
        };
    };

    /**
     * The plan for an encoding, which replaces this run's derived layer for the channel in place.
     * @param spec - The encoding, naming its run by id.
     * @param beneath - Place a new layer beneath the authored layers driving its channel.
     * @returns The plan.
     */
    const planEncode = (spec: StyleEncodeCommand["spec"], beneath = false): EditPlan<Layer> => {
        const planned = planEncoding(spec, requireRuns("encode"));
        const source = sourceOf(planned);
        const stack = current();
        const previous =
            source.by === "run"
                ? stack.find((entry) => isDerivedFor(entry.layer, source.runId, spec.channel))
                : undefined;

        if (previous === undefined) {
            const at = beneath
                ? beneathAuthored(
                      placementLayers(
                          stack.map((entry) => entry.layer),
                          floorOf(stack),
                      ),
                      [spec.channel],
                  )
                : stack.length;

            return planInsert(planned, at, mint(planned.name));
        }

        // The one place a locked layer is written rather than refused, and it is what the
        // replacement rule is for: the layer being taken over is the one the element derived from
        // this very run, and what replaces it says so in its source. A layer somebody wrote by
        // hand is never this layer -- `isDerivedFor` asks what the layer paints, not what it is
        // called.
        const { id } = previous.layer;
        const checked = check(planned, id);

        if (checked.layer === null) {
            throw refused(planned.name, checked.result);
        }

        const next = [...stack];
        next[positionOf(id)] = checked.layer;

        return {
            stack: next,
            result: checked.layer.layer,
            layers: [id],
            unresolvedPaths: checked.result.unresolvedPaths,
            warnings: checked.result.warnings,
            reason: "update",
        };
    };

    /**
     * The plan for a highlight, which takes every other highlight out first, or for a mark, which
     * is an ordinary layer and replaces only the same run's earlier mark of the same field.
     * @param spec - The highlight or mark, naming its run by id.
     * @param beneath - Place it beneath the authored layers driving a color it paints.
     * @param exclusive - True for a highlight; false for a mark.
     * @returns The plan.
     */
    const planHighlight = (
        spec: Extract<StylePatchCommand, { action: "highlight" | "mark" }>["spec"],
        beneath = false,
        exclusive = true,
    ): EditPlan<readonly Layer[]> => {
        const runSource = requireRuns(exclusive ? "highlight" : "mark");
        const run = requireRun(spec.run, runSource);
        const field = chosenField(run, spec, exclusive);
        const painting = runPainting(run, field, spec.set, highlightColor);
        const path = resultPath(run.id, field);
        const where = `${quotePath(path)} == \`true\``;
        const called = spec.name ?? runSource.defaultLayerName(run.id) ?? run.algorithm;
        const id = minter();
        const added: CompiledLayer[] = [];
        const unresolved = new Set<Path>();
        // Both halves make one row, as `addRow` makes it, both carrying the node part's id as
        // their row. The node part stays first, as `highlight()` has always returned it.
        const ids = [...painting.keys()].map(() => id(called));
        const row = painting.size > 1 ? ids[0] : undefined;

        for (const [index, [half, set]] of [...painting].entries()) {
            const layerSpec: LayerSpec = {
                name: called,
                target: half,
                kind: exclusive ? "highlight" : "encoding",
                // The membership column carries FALSE for the elements the run looked at and did
                // not choose, so a presence test would paint the whole neighborhood of a route in
                // the color of the route. The value is what says "chosen", so the value is what
                // is asked about.
                selector: { match: "expression", where },
                set,
                source: {
                    by: "run",
                    runId: run.id,
                    algorithm: run.algorithm,
                    params: run.params,
                    ...(exclusive ? { exclusive: true as const } : {}),
                },
                ...(row === undefined ? {} : { row }),
            };
            const checked = check(layerSpec, ids[index]);

            if (checked.layer === null) {
                throw refused(layerSpec.name, checked.result);
            }

            for (const unanswered of checked.result.unresolvedPaths) {
                unresolved.add(unanswered);
            }

            added.push(checked.layer);
        }

        const stack = current();
        const replaced = replacedBy(exclusive, run.id, where);
        const removing = new Set(stack.filter((entry) => replaced(entry.layer)).map((entry) => entry.layer.id));

        const kept = stack.filter((entry) => !removing.has(entry.layer.id));
        const at = beneath
            ? beneathAuthored(
                  placementLayers(
                      kept.map((entry) => entry.layer),
                      floorOf(kept),
                  ),
                  added.flatMap((entry) => Object.keys(entry.layer.set ?? {}) as Channel[]),
              )
            : kept.length;

        return {
            stack: [...kept.slice(0, at), ...added, ...kept.slice(at)],
            result: Object.freeze(added.map((entry) => entry.layer)),
            layers: [...removing, ...added.map((entry) => entry.layer.id)],
            unresolvedPaths: Object.freeze([...unresolved]),
            reason: "add",
        };
    };

    /**
     * What a document's shaders do to the project: the ones it adds, and the facts to report.
     * @param document - The document.
     * @param asked - The trust the call asked for, if any.
     * @returns The entries to write and the facts.
     */
    const documentShaders = (
        document: StyleDocument,
        asked: ShaderTrustMode | undefined,
    ): {
        readonly mode: ShaderTrustMode;
        readonly writes: readonly { readonly id: string; readonly text: string }[];
        readonly facts: readonly CodedFact<"shader.held" | "shader.id-taken">[];
    } => {
        const trust = SHADER_TRUST.get(api);
        const mode = asked ?? trust?.mode() ?? "hold";
        const writes: { id: string; text: string }[] = [];
        const facts: CodedFact<"shader.held" | "shader.id-taken">[] = [];
        const held: string[] = [];
        for (const { id, text } of document.shaders ?? []) {
            // Text that does not read is not written: an opening file drops the uses naming it.
            if (trust?.readable(id, text) === false) {
                continue;
            }

            // Trust is the entry's content hash, read as the project stores it; never its id.
            const trusted = trust?.trusted(id, text, mode === "refuse") === true;
            const existing = dispatcher.state.shaders.get(id);
            if (existing !== undefined) {
                // The first loaded wins; a second text under the id is reported, not swapped in.
                if (existing.text !== text) {
                    facts.push({ code: "shader.id-taken", params: { id } });
                }

                continue;
            }

            writes.push({ id, text });
            if (mode !== "run" && !trusted) {
                held.push(id);
            }
        }

        if (held.length > 0) {
            facts.push({ code: "shader.held", params: { ids: held } });
        }

        return { mode, writes, facts };
    };

    /**
     * Where a style document's layers land: at `index`, with the document's floor (when it brings
     * one) at the very bottom in place of the stack's, and its tree read into the stack's rows.
     * @param document - The document.
     * @param final - Its layers, compiled, in its order.
     * @param where - Where they go.
     * @param where.index - The index they go at.
     * @param where.documentFloor - The document's floor.
     * @param where.replacedFloor - The stack's floor it replaces.
     * @returns The stack, and its rows when the document has a tree.
     * @throws A `GraphtyError` with `E_BAD_COMMAND` for a tree naming a layer it does not hold.
     */
    const placedTemplate = (
        document: StyleDocument,
        final: readonly CompiledLayer[],
        where: { index: number; documentFloor: ReadonlySet<LayerId>; replacedFloor: ReadonlySet<LayerId> },
    ): { stack: CompiledLayer[]; rows: Rows | undefined } => {
        const { index, documentFloor, replacedFloor } = where;
        const floorParts = final.filter((entry) => documentFloor.has(entry.layer.id));
        const stack = current().filter((entry) => !replacedFloor.has(entry.layer.id));
        stack.splice(
            Math.max(0, index - replacedFloor.size),
            0,
            ...final.filter((entry) => !documentFloor.has(entry.layer.id)),
        );
        stack.unshift(...floorParts);
        const written = document.tree;
        if (written === undefined) {
            return { stack, rows: undefined };
        }

        const read = readDocumentRows(
            written,
            (at) => {
                const entry = final[at];
                return entry === undefined ? undefined : rowKeyOf(entry);
            },
            folderMinter(rowsOf(current())),
        );
        if (read === null) {
            throw badCommand("The style document's tree names a layer it does not hold, or one twice.", {
                layers: document.layers.length,
            });
        }

        const replacedRows = new Set(
            current()
                .filter((entry) => replacedFloor.has(entry.layer.id))
                .map((entry) => rowKeyOf(entry)),
        );
        const floorRows = new Set(floorParts.map((entry) => rowKeyOf(entry)));
        const rows = Object.freeze([
            ...read.filter((row) => floorRows.has(row.id)),
            ...rowsOf(current()).filter((row) => !replacedRows.has(row.id)),
            ...read.filter((row) => !floorRows.has(row.id)),
        ]);
        return { stack, rows };
    };

    /**
     * The plan for applying a style document: every layer lands, bound or disabled, or none does.
     * @param document - The document.
     * @param templateId - What to record as the template.
     * @param at - Where the layers go.
     * @param keepEnabled - Whether a layer that reads nothing keeps its own `enabled`.
     * @returns The plan.
     */
    const planTemplate = (
        document: StyleDocument,
        templateId: string | undefined,
        at: TemplatePosition | undefined,
        keepEnabled: boolean,
    ): EditPlan<TemplateReport> => {
        checkDocument(document);
        const index = templateIndex(at);

        // A document holding a whole look brings its base look: its floor takes the place of the
        // project's floor at the bottom, so the project is not left with two base looks, the
        // document's painting over every layer the project had. Read by position, like every
        // floor. The project's floor frees its ids.
        const bringsFloor = document.defaultLookInLayers === true && specsHoldFloor(document.layers);
        const replacedFloor = bringsFloor ? floorOf(current()) : new Set<LayerId>();

        const imported: ImportedLayer[] = [];
        const unresolved = new Set<Path>();
        const warnings: CodedFact<GraphtyWarningCode>[] = [];
        const ids = documentIds(document, replacedFloor);
        const rowKeys = documentRowKeys(document.layers, ids);

        for (const [index, spec] of document.layers.entries()) {
            const authored = stamped(rowKeys.has(index) ? { ...spec, row: rowKeys.get(index) } : spec, templateId);

            const checked = check(authored, ids[index], false);

            if (checked.layer === null) {
                throw refused(authored.name, checked.result);
            }

            for (const unanswered of checked.result.unresolvedPaths) {
                unresolved.add(unanswered);
            }

            warnings.push(...checked.result.warnings);

            imported.push({ spec: authored, compiled: checked.layer });
        }

        // Asked of the imported layers ALONE, so a layer that was already in the stack and has
        // been waiting for its run is not reported as this import's problem.
        // A layer kept as it was left is still reported when it reads nothing (#10843, #11404).
        const unbound = unboundLayers(
            {
                ...explainSources,
                stack: () => imported.map((entry) => entry.compiled),
            },
            !keepEnabled,
        );
        const disabled = new Set(keepEnabled ? [] : unbound.map((entry) => entry.layerId));
        const final = imported.map((entry): CompiledLayer => {
            if (!disabled.has(entry.compiled.layer.id)) {
                return entry.compiled;
            }

            const off = check({ ...entry.spec, enabled: false }, entry.compiled.layer.id, false);

            if (off.layer === null) {
                throw refused(entry.spec.name, off.result);
            }

            return off.layer;
        });

        const documentFloor = bringsFloor ? floorOf(final) : new Set<LayerId>();
        const { stack, rows } = placedTemplate(document, final, { index, documentFloor, replacedFloor });

        return {
            ...(rows === undefined ? {} : { rows }),
            stack,
            result: Object.freeze({
                applied: Object.freeze(
                    final.filter((entry) => !disabled.has(entry.layer.id)).map((entry) => entry.layer.id),
                ),
                unbound,
            }),
            layers: final.map((entry) => entry.layer.id),
            unresolvedPaths: Object.freeze([...unresolved]),
            warnings: Object.freeze(warnings),
            reason: "add",
        };
    };

    /**
     * The plan for adding a row: one layer per kind it paints, the edge part right under the node
     * part, both carrying the node part's id as their row.
     * @param spec - The row.
     * @param at - Which neighbor to sit next to.
     * @param into - A stack to add it to at an index, when an edit adds several rows in one step.
     * @param into.stack - That stack.
     * @param into.index - Where in it.
     * @returns The plan.
     */
    const planAddRow = (
        spec: RowSpec,
        at: LayerPosition | undefined,
        into?: { readonly stack: readonly CompiledLayer[]; readonly index: number },
    ): EditPlan<RowParts> => {
        const kinds: SelectorTarget[] = spec.target === "both" ? ["edge", "node"] : [spec.target];
        assertRouted(spec.set, kinds, "set");
        assertRouted(spec.encode, kinds, "encode");

        const id = minter();
        const { target: _target, set: _set, encode: _encode, ...shared } = spec;
        const ids = kinds.map(() => id(spec.name));
        // The row is known by its node part's id, the last minted.
        const row = spec.target === "both" ? ids.at(-1) : undefined;
        const added: CompiledLayer[] = [];
        const unresolved = new Set<Path>();
        const warnings: CodedFact<GraphtyWarningCode>[] = [];

        kinds.forEach((kind, index) => {
            const layerSpec: LayerSpec = {
                ...shared,
                target: kind,
                ...partPatch({ target: kind }, { set: spec.set, encode: spec.encode }),
                ...(row === undefined ? {} : { row }),
            };
            // A row may start empty, whichever kinds it paints: its first write gives it a value.
            const checked = check(layerSpec, ids[index], true, true);
            if (checked.layer === null) {
                throw refused(spec.name, checked.result);
            }

            checked.result.unresolvedPaths.forEach((path) => unresolved.add(path));
            warnings.push(...checked.result.warnings);
            added.push(checked.layer);
        });

        const next = [...(into?.stack ?? current())];
        next.splice(into?.index ?? insertionIndex(at), 0, ...added);

        return {
            stack: next,
            result: rowOf(added) as RowParts,
            layers: added.map((entry) => entry.layer.id),
            unresolvedPaths: Object.freeze([...unresolved]),
            warnings: Object.freeze(warnings),
            reason: "add",
        };
    };

    /**
     * Whether a run's layer goes beneath the reader's: only when it asked to, and the project's
     * `runPlacement` is not `"top"` (on top it lands above the unpinned rows, as a call does).
     * @param asked - The command's `beneathAuthored`.
     * @returns True to place it beneath.
     */
    const runBeneath = (asked: boolean | undefined): boolean | undefined =>
        asked === true && dispatcher.services.config?.().runPlacement === "top" ? false : asked;

    /**
     * The plan that writes the default rows once, as plain data: Everything at the very bottom of
     * the reader's rows, the rest at the top; or, for the timeline, only Timeline Hidden at the top.
     * Everything takes the place of the floor (the bottom row that selects everything, a new
     * project's default look) and its values, so the look does not change and no second row holds
     * it. Every other row is added; it never looks for a row already there, so a row a reader
     * deleted or changed stays as the reader left it.
     * @param timelineHidden - True for the timeline's row alone.
     * @returns The plan.
     */
    const planDefaultRows = (timelineHidden: boolean): EditPlan<readonly RowParts[]> => {
        const config = dispatcher.services.config?.();
        const floor = timelineHidden ? new Set<LayerId>() : floorOf(current());
        const everything = current()
            .filter((entry) => floor.has(entry.layer.id))
            .reduce<StaticStyle>((all, entry) => Object.assign(all, entry.layer.set), {});
        const rowsToAdd = startingRows(
            timelineHidden
                ? { timelineHidden: config?.timelineHiddenLook ?? "hidden" }
                : {
                      selection: config?.selectionStyle ?? DEFAULT_SELECTION_STYLE,
                      ...(floor.size === 0 ? {} : { everything }),
                      ...(config?.pinnedStyle === undefined ? {} : { pinned: config.pinnedStyle }),
                      ...(config?.hoveredStyle === undefined ? {} : { hovered: config.hoveredStyle }),
                  },
        );
        let stack: readonly CompiledLayer[] = current().filter((entry) => !floor.has(entry.layer.id));
        const added: RowParts[] = [];
        const layers: LayerId[] = [];
        const pins: [LayerId, "top" | "bottom"][] = [];
        for (const { pin, spec } of rowsToAdd) {
            const index = pin === "bottom" ? 0 : stack.length;
            const plan = planAddRow(spec, undefined, { stack, index });
            ({ stack } = plan);
            pins.push([plan.result.id, pin]);
            added.push(plan.result);
            layers.push(...plan.layers);
        }

        // Pinned once every row is placed, so each top row lands above the one added before it.
        let rows = reconcile(rowsOf(current()), stack);
        for (const [id, pin] of pins) {
            rows = mapRow(rows, id, (row) => ({ ...row, pin }));
        }

        return {
            stack,
            rows: normalize(rows),
            result: Object.freeze(added),
            layers,
            unresolvedPaths: NO_PATHS,
            reason: "add",
        };
    };

    /**
     * The stack with a row painting other kinds: a part for each kind it lacks, added empty with the
     * row's name, rule and eye, and its parts of kinds no longer wanted dropped. The row keeps its
     * id, which stays a layer's id: the node part's when it paints nodes, else its one part's. Its
     * rule is carried across kinds ({@link retargetSelector}). The parts stay together where the
     * row was, the edge part under the node part, every one carrying the row's key.
     * @param key - The row's key.
     * @param target - What it paints from now on.
     * @param changed - Collects the layers added, dropped or rewritten.
     * @returns The stack.
     * @throws Whatever {@link planUpdate} refuses a part with: a locked row is not retargeted.
     */
    const retargetRow = (key: LayerId, target: RowTarget, changed: LayerId[]): readonly CompiledLayer[] => {
        const stack = current();
        const parts = stack.filter((entry) => rowKeyOf(entry) === key);
        const wanted: SelectorTarget[] = target === "both" ? ["edge", "node"] : [target];
        if (wanted.length === parts.length && parts.every((entry) => wanted.includes(entry.layer.target))) {
            return stack;
        }

        // The same refusals a write to each part gets: locked by the element or by the reader.
        for (const part of parts) {
            planUpdate(part.layer.id, {}, stack);
        }

        const id = minter();
        const keyPart = parts.find((entry) => entry.layer.id === key) ?? parts[0];
        const shared = specOf(keyPart.layer);
        const selector = retargetSelector(shared.selector, keyPart.layer.target, wanted, sources.paths);
        const keyKind: SelectorTarget = wanted.includes("node") ? "node" : wanted[0];
        const placed = wanted.map((kind): CompiledLayer => {
            const kept = parts.find((entry) => entry.layer.target === kind);
            const own = kept !== undefined && kept.layer.id !== key ? kept.layer.id : undefined;
            const layerId = kind === keyKind ? key : (own ?? id(shared.name));
            if (kept?.layer.id === layerId && kept.layer.row === key && kept.layer.selector === selector) {
                return kept;
            }

            // Values set for a kind the row no longer paints went with its part.
            const spec: LayerSpec =
                kept === undefined
                    ? { ...shared, target: kind, selector, set: undefined, encode: undefined, row: key }
                    : { ...specOf(kept.layer), selector, row: key };

            const checked = check(spec, layerId);
            if (checked.layer === null) {
                throw refused(spec.name, checked.result);
            }

            return checked.layer;
        });
        changed.push(...new Set([...parts, ...placed].map((entry) => entry.layer.id)));

        const at = stack.indexOf(parts[0]);
        const next = stack.filter((entry) => rowKeyOf(entry) !== key);
        next.splice(at, 0, ...placed);

        return next;
    };

    /**
     * The plan for one write to every part of a row, each part taking the keys its kind has.
     * @param id - The row or any part.
     * @param write - The write.
     * @returns The plan.
     */
    const planWriteRow = (id: LayerId, write: RowWrite): EditPlan<RowParts> => {
        const key = rowKeyOf(require(id));
        const changed: LayerId[] = [];
        let stack: readonly CompiledLayer[] =
            write.target === undefined ? current() : retargetRow(key, write.target, changed);
        const parts = stack.filter((entry) => rowKeyOf(entry) === key);
        assertRouted(
            write.set,
            parts.map((entry) => entry.layer.target),
            "set",
        );
        assertRouted(
            write.encode,
            parts.map((entry) => entry.layer.target),
            "encode",
        );

        const unresolved = new Set<Path>();
        const warnings: CodedFact<GraphtyWarningCode>[] = [];
        for (const part of parts) {
            const patch = partPatch(part.layer, write);
            if (patch === null) {
                continue;
            }

            const plan = planUpdate(part.layer.id, patch, stack);
            ({ stack } = plan);
            plan.unresolvedPaths.forEach((path) => unresolved.add(path));
            warnings.push(...(plan.warnings ?? NO_WARNINGS));
            changed.push(part.layer.id);
        }

        return {
            stack,
            result: rowOf(stack.filter((entry) => rowKeyOf(entry) === key)) as RowParts,
            layers: changed,
            unresolvedPaths: Object.freeze([...unresolved]),
            warnings: Object.freeze(warnings),
            reason: "update",
        };
    };

    /**
     * A minter of folder ids free of every folder id in some rows, which remembers what it handed out.
     * @param rows - The rows whose folder ids are taken.
     * @returns A function that mints one free folder id per call.
     */
    const folderMinter = (rows: Rows): ((name: string, saved?: string) => StyleRowId) => {
        const taken = new Set(folderIdsOf(rows).map((id) => id.slice(FOLDER.length)));
        return (name: string, saved?: string): StyleRowId => {
            const own = typeof saved === "string" && saved.startsWith(FOLDER) ? saved.slice(FOLDER.length) : "";
            const id = SAVED_LAYER_ID.test(own) && !taken.has(own) ? own : mintLayerId(name, taken);
            taken.add(id);
            return `${FOLDER}${id}`;
        };
    };

    /**
     * A layer row's name: its layer's.
     * @param stack - The stack.
     * @returns The lookup.
     */
    const namesIn =
        (stack: readonly CompiledLayer[]) =>
        (key: LayerId): string =>
            stack.find((entry) => entry.layer.id === key)?.layer.name ?? key;

    /**
     * A layer row's parts, and the ids their copies get, minted in stack order.
     * @param id - The layer row.
     * @param name - The copy's name, when it has a new one.
     * @returns The source row, its parts and each part's new id.
     */
    const copyIds = (
        id: StyleRowId,
        name: string | undefined,
    ): {
        readonly row: RowNode;
        readonly parts: readonly CompiledLayer[];
        readonly ids: ReadonlyMap<LayerId, LayerId>;
    } => {
        const row = requireRow(id);
        if (row.kind === "folder") {
            throw badCommand("Only a layer row can be duplicated.", { id });
        }

        const parts = current().filter((entry) => rowKeyOf(entry) === id);
        const fresh = minter();
        const ids = new Map(parts.map((entry) => [entry.layer.id, fresh(name ?? entry.layer.name)]));
        return { row, parts, ids };
    };

    /**
     * The plan for a copy of a layer row, just above it in its folder.
     * @param id - The layer row.
     * @param name - The copy's name; the source's when absent.
     * @returns The plan.
     */
    const planDuplicateRow = (id: StyleRowId, name: string | undefined): EditPlan<RowParts> => {
        const { row, parts, ids } = copyIds(id, name);
        const copyKey = ids.get(id) ?? id;
        const added = parts.map((entry) => {
            const spec: LayerSpec = {
                ...specOf(entry.layer),
                ...(name === undefined ? {} : { name }),
                ...(entry.layer.row === undefined ? {} : { row: copyKey }),
            };
            const checked = check(spec, ids.get(entry.layer.id) ?? entry.layer.id, true, true);
            if (checked.layer === null) {
                throw refused(spec.name, checked.result);
            }

            return checked.layer;
        });

        const stack = [...current()];
        const above = Math.max(...parts.map((entry) => stack.indexOf(entry))) + 1;
        stack.splice(above, 0, ...added);

        const rows = rowsOf(current());
        const found = findRow(rows, id);
        const parent = found?.ancestors.at(-1)?.id ?? null;
        const copy: RowNode = Object.freeze({ ...row, id: copyKey });

        return {
            stack,
            rows: normalize(insertRow(rows, parent, (found?.index ?? rows.length) + 1, copy)),
            result: rowOf(added) as RowParts,
            layers: added.map((entry) => entry.layer.id),
            unresolvedPaths: NO_PATHS,
            reason: "add",
        };
    };

    /**
     * The id a command that adds a layer or a folder will give it, minted as its plan mints it.
     * @param command - The command.
     * @returns The id, or undefined for a command that adds none or that its plan will refuse.
     */
    const mintedId = (command: StylePatchCommand): string | undefined => {
        try {
            switch (command.action) {
                case "add":
                    return mint(command.spec.name);
                case "addRow": {
                    // A row of two parts is known by its node part's id, minted second.
                    const fresh = minter();
                    const first = fresh(command.spec.name);
                    return command.spec.target === "both" ? fresh(command.spec.name) : first;
                }
                case "mark": {
                    const runs = requireRuns("mark");
                    const run = requireRun(command.spec.run, runs);
                    return mint(command.spec.name ?? runs.defaultLayerName(run.id) ?? run.algorithm);
                }
                case "addFolder":
                    return folderMinter(rowsOf(current()))(command.name);
                case "duplicateRow":
                    return copyIds(command.id, command.name).ids.get(command.id);
                default:
                    return undefined;
            }
        } catch {
            return undefined;
        }
    };

    /**
     * The plan for a change to the tree alone, which leaves every layer as it is.
     * @param rows - The tree it leaves.
     * @param id - The row it changed, which the run resolves with.
     * @param reason - What the change announcement says it was.
     * @param stack - The stack, when the change also changed a layer (a rename).
     * @returns The plan.
     */
    const treePlan = (
        rows: Rows,
        id: StyleRowId,
        reason: RepaintReason,
        stack: readonly CompiledLayer[] = current(),
    ): EditPlan<StyleRow> => {
        const banded = normalize(rows);
        const found = findRow(banded, id);
        if (found === undefined) {
            throw unknownRow(id, banded);
        }

        return {
            stack,
            rows: banded,
            result: publicRow(found.row, namesIn(stack)),
            layers: found.row.kind === "layer" ? [id] : layerIdsOf(found.row.children ?? []),
            unresolvedPaths: NO_PATHS,
            reason,
        };
    };

    /**
     * The row at an id, or the refusal for naming one the tree does not hold.
     * @param id - The row.
     * @returns The row.
     */
    const requireRow = (id: StyleRowId): RowNode => {
        const found = findRow(rowsOf(current()), id);
        if (found === undefined) {
            throw unknownRow(id, rowsOf(current()));
        }

        return found.row;
    };

    /**
     * The folder a place names, checked.
     * @param at - The place.
     * @param moving - The row being moved there, which may not hold the folder.
     * @returns The folder's id, or null for the top level.
     */
    const parentOf = (at: StyleRowPlace | undefined, moving?: RowNode): StyleRowId | null => {
        const parent = at?.parent ?? null;
        if (parent === null) {
            return null;
        }

        const folder = requireRow(parent);
        if (folder.kind !== "folder") {
            throw badCommand(`"${parent}" is a layer, not a folder, so nothing can be put in it.`, { parent });
        }

        if (moving !== undefined && (moving.id === parent || findRow(moving.children ?? [], parent) !== undefined)) {
            throw badCommand("A folder cannot be moved into itself.", { id: moving.id, parent });
        }

        return parent;
    };

    /**
     * The number of rows a place's folder holds.
     * @param rows - The tree.
     * @param parent - The folder, or null for the top level.
     * @returns How many rows it holds.
     */
    const sizeOf = (rows: Rows, parent: StyleRowId | null): number =>
        parent === null ? rows.length : (findRow(rows, parent)?.row.children?.length ?? 0);

    /** The kinds a saved palette may be. */
    const PALETTE_KINDS: ReadonlySet<unknown> = new Set(["sequential", "diverging", "categorical"]);

    /**
     * A saved palette, checked: a name that is not blank, a kind, and two or more colors kept as
     * evenly spread hex (a ramp whose colors were placed is sampled so it paints the same gradient).
     * @param id - Its id.
     * @param given - What a caller or a file says it is.
     * @returns The palette, frozen.
     */
    const savedPalette = (id: string, given: Partial<Record<keyof PaletteToSave, unknown>>): SavedPalette => {
        const { name, colors, kind = "sequential", positions } = given;
        if (typeof name !== "string" || name.trim() === "") {
            throw badCommand("A saved palette needs a name, which is what a person picks it by.", {
                name: typeof name === "string" ? name : null,
            });
        }

        if (!PALETTE_KINDS.has(kind)) {
            throw badCommand('A saved palette is "sequential", "diverging" or "categorical".', {
                name,
                kind: String(kind),
            });
        }

        const listed: readonly unknown[] = Array.isArray(colors) ? colors : [];
        const hexes = listed.map((color) =>
            typeof color === "string" ? (normalizeHexAnchor(color)?.toLowerCase() ?? null) : null,
        );
        if (hexes.length < 2 || hexes.includes(null)) {
            throw badCommand('A saved palette is two or more colors, lowest first, such as ["#fff7bc", "#993404"].', {
                name,
            });
        }

        let spread = hexes as string[];
        if (positions !== undefined) {
            const at: readonly unknown[] = Array.isArray(positions) ? positions : [];
            if (
                at.length !== spread.length ||
                at.some((each) => typeof each !== "number" || !(each >= 0 && each <= 1))
            ) {
                throw badCommand("A saved palette's positions are one number from 0 to 1 for each color.", { name });
            }
            const placed = spread
                .map((color, index) => ({ color, at: at[index] as number }))
                .sort((a, b) => a.at - b.at);
            spread = placed.map((each) => each.color);
            if (kind !== "categorical") {
                spread = evenlySpread(
                    spread,
                    placed.map((each) => each.at),
                ).map((color) => color.toLowerCase());
            }
        }

        return Object.freeze({
            id,
            name: name.trim(),
            kind: kind as SavedPalette["kind"],
            colors: Object.freeze(spread),
        });
    };

    /**
     * The first `palette-<n>` id that none of these palettes holds and no catalog palette is named.
     * @param palettes - The palettes.
     * @returns The id.
     */
    const paletteId = (palettes: readonly SavedPalette[]): string => {
        const taken = new Set([...palettes.map((each) => each.id), ...knownPaletteIds()]);
        let n = 1;
        while (taken.has(`palette-${String(n)}`)) {
            n++;
        }

        return `palette-${String(n)}`;
    };

    /**
     * A document's saved palette, read under its own id when that is free here, else a new one.
     * @param entry - The palette as the document writes it.
     * @param own - Its id in the document.
     * @param palettes - The palettes held so far.
     * @returns The palette, or null when it is malformed.
     */
    const documentPalette = (
        entry: Partial<SavedPalette>,
        own: string | undefined,
        palettes: readonly SavedPalette[],
    ): SavedPalette | null => {
        const free = own !== undefined && !palettes.some((each) => each.id === own) && !knownPaletteIds().includes(own);
        try {
            return savedPalette(free ? own : paletteId(palettes), entry);
        } catch {
            return null;
        }
    };

    /**
     * The saved palettes with a document's added, and the id each took here. One with the name,
     * kind and colors of a palette held already is that palette; any other keeps its id when the
     * id is free here, else gets one of its own, and the document's layers are renamed to it.
     * @param written - The document's palettes.
     * @returns The palettes (undefined when the document adds none), and each id that changed.
     */
    const withDocumentPalettes = (
        written: StyleDocument["savedPalettes"],
    ): { palettes: readonly SavedPalette[] | undefined; renamed: Map<string, string> } => {
        const renamed = new Map<string, string>();
        if (written === undefined) {
            return { palettes: undefined, renamed };
        }

        if (!Array.isArray(written)) {
            throw badCommand("A style document's savedPalettes is a list of { id, name, kind, colors }.", {});
        }

        const palettes = [...palettesOf(current())];
        const before = palettes.length;
        const same = (a: SavedPalette, b: SavedPalette): boolean =>
            a.name === b.name && a.kind === b.kind && a.colors.join() === b.colors.join();
        for (const entry of written as readonly Partial<SavedPalette>[]) {
            const own = typeof entry.id === "string" && entry.id !== "" ? entry.id : undefined;
            const read = documentPalette(entry, own, palettes);
            if (read === null) {
                // A malformed saved palette is left out, never the document.
                continue;
            }
            const held = palettes.find((each) => same(each, read));
            if (held === undefined) {
                palettes.push(read);
            }
            const id = held?.id ?? read.id;
            if (own !== undefined && own !== id) {
                renamed.set(own, id);
            }
        }

        return { palettes: palettes.length === before ? undefined : Object.freeze(palettes), renamed };
    };

    /**
     * The layers that name a saved palette.
     * @param id - The palette.
     * @returns Their names.
     */
    const namingPalette = (id: string): string[] =>
        current()
            .filter((entry) =>
                Object.values(specOf(entry.layer).encode ?? {}).some(
                    (binding) => (binding as { palette?: unknown } | undefined)?.palette === id,
                ),
            )
            .map((entry) => entry.layer.name ?? entry.layer.id);

    /**
     * The plan a saved-palette verb asks for: the layers stay as they are.
     * @param command - The command.
     * @returns The plan.
     */
    const planPalette = (
        command: Extract<StylePatchCommand, { action: "savePalette" | "removeSavedPalette" }>,
    ): EditPlan<SavedPalette | undefined> => {
        const palettes = palettesOf(current());
        const plan = { stack: current(), layers: [], unresolvedPaths: NO_PATHS } as const;
        if (command.action === "savePalette") {
            const saved = savedPalette(paletteId(palettes), command.palette);
            return { ...plan, palettes: Object.freeze([...palettes, saved]), result: saved, reason: "add" };
        }

        if (!palettes.some((each) => each.id === command.id)) {
            throw badCommand(`This project saves no palette with the id "${command.id}".`, {
                id: command.id,
                candidates: palettes.map((each) => each.id),
            });
        }

        const naming = namingPalette(command.id);
        if (naming.length > 0) {
            throw badCommand(
                `The palette "${command.id}" paints ${naming.join(", ")}; pick another palette there first.`,
                {
                    id: command.id,
                    layers: naming,
                },
            );
        }

        return {
            ...plan,
            palettes: Object.freeze(palettes.filter((each) => each.id !== command.id)),
            result: undefined,
            reason: "remove",
        };
    };

    /**
     * The plan a tree verb asks for.
     * @param command - The command.
     * @returns The plan.
     */
    const planTree = (
        command: Extract<
            StylePatchCommand,
            { action: "addFolder" | "renameRow" | "moveRow" | "pinRow" | "lockRow" | "hideRow" | "deleteRow" }
        >,
    ): EditPlan<unknown> => {
        const rows = rowsOf(current());
        switch (command.action) {
            case "addFolder": {
                const parent = parentOf(command.at);
                const id = folderMinter(rows)(command.name);
                const folder: RowNode = Object.freeze({
                    id,
                    kind: "folder",
                    name: command.name,
                    pin: "none",
                    locked: false,
                    hidden: false,
                    children: Object.freeze([]),
                });
                return treePlan(insertRow(rows, parent, command.at?.index ?? sizeOf(rows, parent), folder), id, "add");
            }
            case "renameRow": {
                const row = requireRow(command.id);
                if (row.kind === "folder") {
                    return treePlan(
                        mapRow(rows, command.id, (each) => ({ ...each, name: command.name })),
                        command.id,
                        "update",
                    );
                }

                const stack = current().map((entry) =>
                    rowKeyOf(entry) === command.id
                        ? Object.freeze({ ...entry, layer: Object.freeze({ ...entry.layer, name: command.name }) })
                        : entry,
                );
                return treePlan(rows, command.id, "update", stack);
            }
            case "moveRow": {
                const row = requireRow(command.id);
                const parent = parentOf(command.to, row);
                const without = pruneRows(rows, (each) => each.id === command.id);
                const index = command.to.index ?? sizeOf(without, parent);
                return treePlan(insertRow(without, parent, index, row), command.id, "move");
            }
            case "pinRow":
                requireRow(command.id);
                return treePlan(
                    mapRow(rows, command.id, (each) => ({ ...each, pin: command.pin })),
                    command.id,
                    "move",
                );
            case "lockRow":
                requireRow(command.id);
                return treePlan(
                    mapRow(rows, command.id, (each) => ({ ...each, locked: command.locked })),
                    command.id,
                    "update",
                );
            case "hideRow":
                requireRow(command.id);
                return treePlan(
                    mapRow(rows, command.id, (each) => ({ ...each, hidden: command.hidden })),
                    command.id,
                    "update",
                );
            default: {
                // deleteRow
                const row = requireRow(command.id);
                const keys = new Set(row.kind === "layer" ? [row.id] : layerIdsOf(row.children ?? []));
                const removed = current()
                    .filter((entry) => keys.has(rowKeyOf(entry)))
                    .map((entry) => entry.layer.id);
                return {
                    stack: current().filter((entry) => !keys.has(rowKeyOf(entry))),
                    rows: pruneRows(rows, (each) => each.id === command.id),
                    result: Object.freeze(removed),
                    layers: removed,
                    unresolvedPaths: NO_PATHS,
                    reason: "remove",
                };
            }
        }
    };

    /**
     * {@link planTemplate}, with the document's palettes and label looks held before its layers are
     * checked, and let go again when the apply is refused.
     * @param document - The document.
     * @param templateId - What to record as the template.
     * @param at - Where the layers go.
     * @param keepEnabled - Whether a layer that reads nothing keeps its own `enabled`.
     * @returns The plan.
     */
    const planCarrying = (
        document: StyleDocument,
        templateId: string | undefined,
        at: TemplatePosition | undefined,
        keepEnabled: boolean,
    ): EditPlan<TemplateReport> => {
        checkCarried(document);
        // The document's saved palettes first, so its layers resolve the ones they name, under the
        // id each takes here.
        const { palettes, renamed } = withDocumentPalettes(document.savedPalettes);
        const settled =
            renamed.size === 0
                ? document
                : { ...document, layers: document.layers.map((spec) => withPalettesRenamed(spec, renamed)) };
        const restore = holdCarried(
            scales.carried,
            settled,
            current().map((entry) => specOf(entry.layer)),
        );
        pendingPalettes = palettes;
        try {
            const plan = planTemplate(settled, templateId, at, keepEnabled);
            return palettes === undefined ? plan : { ...plan, palettes };
        } catch (error) {
            restore();
            throw error;
        } finally {
            pendingPalettes = undefined;
        }
    };

    /**
     * The plan a style command asks for, against the stack as it stands now.
     * @param command - The command.
     * @returns The plan. Throws a `GraphtyError` to refuse it.
     */
    const planOf = (command: StyleCommand): EditPlan<unknown> => {
        if (command.op === "style.encode") {
            return planEncode(command.spec, runBeneath(command.beneathAuthored));
        }

        if (command.op === "style.template") {
            const { facts } = documentShaders(command.document, command.shaders);
            // A document resolves a use only against the shaders it carries and those the project
            // holds, never the catalog by id: any other use is dropped and reported, and the rest
            // of it applies. Whether opening a file or applying a saved document, the same rule.
            const dropped: { channel: string; shader: string }[][] = [];
            let { document } = command;
            // A carried entry keeps its uses when its text reads, whether or not trust lets it
            // run: refused text draws nothing, but the author's uses survive a save.
            const readable = SHADER_TRUST.get(api)?.readable;
            const carried = new Set(
                (command.document.shaders ?? [])
                    .filter((entry) => readable?.(entry.id, entry.text) !== false)
                    .map((entry) => entry.id),
            );
            const keep = (id: string): boolean => carried.has(id) || dispatcher.services.shaderReadable?.(id) === true;
            const layers = document.layers.map((spec, at) => {
                dropped[at] = [];
                return withoutShaderUses(spec, keep, dropped[at]);
            });
            document = layers.every((spec, at) => spec === document.layers[at]) ? document : { ...document, layers };

            const plan = planCarrying(document, command.templateId, command.at, command.keepEnabled === true);
            const unknown = dropped.flatMap((uses, at) =>
                uses.map((use): CodedFact<"shader.unknown"> => ({
                    code: "shader.unknown",
                    params: { layer: plan.layers[at] ?? "", channel: use.channel, shader: use.shader },
                })),
            );
            const all = [...facts, ...unknown];
            return all.length === 0 && command.document.shaders === undefined
                ? plan
                : { ...plan, result: Object.freeze({ ...plan.result, shaders: Object.freeze(all) }) };
        }

        switch (command.action) {
            case "add":
                if (command.spec.row !== undefined) {
                    throw badCommand("A layer joins a row only through addRow.", { row: command.spec.row });
                }

                return planInsert(command.spec, insertionIndex(command.at), mint(command.spec.name));
            case "update":
                if ("row" in command.patch || retargetsRowPart(require(command.id).layer, command.patch)) {
                    throw badCommand("A row part keeps its row and its kind; write to the row with writeRow.", {
                        id: command.id,
                    });
                }

                return planUpdate(command.id, command.patch, current(), command.keepEmpty === true);
            case "addRow":
                return planAddRow(command.spec, command.at);
            case "duplicateRow":
                return planDuplicateRow(command.id, command.name);
            case "addDefaultRows":
                return planDefaultRows(command.timelineHidden === true);
            case "addFolder":
            case "renameRow":
            case "moveRow":
            case "pinRow":
            case "lockRow":
            case "hideRow":
            case "deleteRow":
                return planTree(command);
            case "writeRow":
                return planWriteRow(command.id, command.write);
            case "savePalette":
            case "removeSavedPalette":
                return planPalette(command);
            case "remove":
                return planRemove(command.id);
            case "move":
                return planMove(command.id, command.before);
            case "removeBySource":
                return planSweep(command.ids);
            case "highlight":
                return planHighlight(command.spec, runBeneath(command.beneathAuthored));
            case "mark":
                return planHighlight(command.spec, runBeneath(command.beneathAuthored), false);
            case "resolveToStatic":
                // The value and the patch are worked out by the same reading that reported the
                // channel uneditable, and applied by the same update any other patch goes through.
                return planUpdate(
                    command.id,
                    resolveRule(command.id, command.channel, explainSources, command.at).patch,
                );
            default:
                throw badCommand(`"${String((command as { action?: unknown }).action)}" is not a style.patch action.`, {
                    action: (command as { action?: unknown }).action,
                });
        }
    };

    /**
     * What a binding paints over a column of values, its palette filled in as a written layer's is.
     * @param binding - The binding, as written.
     * @param channel - The channel.
     * @param column - The values.
     * @param options - How many bins, and what they span.
     * @param options.bins - How many bins to cut a numeric domain into.
     * @param options.span - What the numeric bins span.
     * @param options.counted - The values counted into the bins, when only some are.
     * @returns The preview.
     */
    const previewColumn = (
        binding: RuleBinding,
        channel: Channel,
        column: readonly unknown[],
        options: { readonly bins?: number; readonly span?: PreviewSpan; readonly counted?: readonly unknown[] } = {},
    ): BindingPreview => {
        const descriptor = requireChannel(channel);
        const kind = descriptor.accepts === "color" ? paletteKindOf(binding) : null;
        const palette = kind === null || binding.palette !== undefined ? undefined : paletteState.defaultPalettes[kind];
        const filled: RuleBinding = palette === undefined ? binding : { ...binding, palette };

        return previewBinding({
            channel: descriptor.channel,
            binding: filled,
            column,
            scales,
            asWritten: binding,
            ...(options.bins === undefined ? {} : { bins: options.bins }),
            ...(options.span === undefined ? {} : { span: options.span }),
            ...(options.counted === undefined ? {} : { counted: options.counted }),
        });
    };

    /**
     * A document's fonts join the project; a family the project holds keeps its own font.
     * @param style - The document.
     * @param draft - The step's draft.
     */
    const addDocumentFonts = (style: StyleDocument, draft: Draft): void => {
        for (const font of style.fonts ?? []) {
            if (!dispatcher.state.fonts.has(font.family)) {
                draft.fonts.set(font.family, Object.freeze({ ...font }));
            }
        }
    };

    // The style ops of this dispatcher compile against this session.
    dispatcher.services.styles = {
        previewColumn: (binding, channel, column) => previewColumn(binding, channel, column),
        execute(command, draft) {
            // Every style write reaches here, run commits and suggested styles included: one that
            // names a catalog shader the project does not hold copies its text in, in this step. A
            // document copies nothing: it carries its shaders.
            const named = namedShaders(dispatcher.state);
            if (command.op !== "style.template") {
                settleShaderCopies(shaderIdsIn(command), draft, dispatcher.services);
            }

            const planned = planOf(command);
            if (command.op === "style.template") {
                // The layers are planned first, so a refused document writes no shader either.
                const { mode, writes } = documentShaders(command.document, command.shaders);
                if (mode === "run") {
                    SHADER_TRUST.get(api)?.trust(writes);
                } else if (mode === "refuse") {
                    SHADER_TRUST.get(api)?.refuse(writes);
                }

                for (const { id, text } of writes) {
                    draft.shaders.set(id, Object.freeze({ text }));
                }

                addDocumentFonts(command.document, draft);
            }

            const stack = current();
            // The tree follows the stack another verb planned, or is the one a tree verb planned;
            // the stack then takes the tree's order.
            const rows = reconcile(planned.rows ?? rowsOf(stack), planned.stack, planned.moved);
            const palettes = planned.palettes ?? palettesOf(stack);
            const next = arrange(planned.stack, rows, palettes);
            // A layer this command compiled anew under an id the stack already holds is that
            // layer edited, and keeps its first version; one added under a freed id has its own.
            const held = byId();
            for (const entry of next) {
                const was = held.get(entry.layer.id);
                if (was !== undefined && was !== entry) {
                    // What the old version painted is read before the edit hides it (see encodingOf).
                    encodingOf(was.layer.id);
                    firstVersion.set(entry, versionsOf(was));
                }
            }
            if (
                rows === rowsOf(stack) &&
                palettes === palettesOf(stack) &&
                next.length === stack.length &&
                next.every((entry, at) => entry === stack[at])
            ) {
                // Nothing moved (a sweep that matched nothing): no step, and a pass only to say so.
                dispatcher.lane.touch("styles", "");
            } else {
                draft.styles = next;
                dropUnusedShaderCopies(named, dispatcher.state, draft, dispatcher.services);
            }

            let settle: (painted: RepaintReport | null) => void = () => undefined;
            let refuse: (error: unknown) => void = () => undefined;
            const painted = new Promise<RepaintReport | null>((resolve, reject) => {
                settle = resolve;
                refuse = reject;
            });
            // Nobody may be awaiting it: the run's rejection is how a failed repaint is told.
            painted.catch(() => undefined);
            announcements.push({
                change: {
                    reason: planned.reason,
                    layers: planned.layers,
                    unresolvedPaths: planned.unresolvedPaths,
                    warnings: planned.warnings ?? NO_WARNINGS,
                },
                step: draft,
                settle,
                refuse,
            });

            return { result: planned.result, painted } satisfies EditOutcome<unknown>;
        },
        validate: (spec) => check(spec, mint(spec.name)).result,
        mintedId,
    };

    // What one pass told, closed by a single `onBatch`.
    let batch: StyleChange[] = [];
    const flushBatch = (): void => {
        const told = batch;
        batch = [];
        const last = told.at(-1);
        if (last !== undefined) {
            sources.onBatch?.({
                edits: told.length,
                layers: [...new Set(told.flatMap((each) => each.layers))],
                cause: last.cause,
            });
        }
    };

    // The `styles` hook: the repaint follows the stack, whatever moved it -- an edit, an undo, a
    // redo or a rollback -- from the stack the picture shows to the one state holds.
    dispatcher.lane.register("styles", async (rendered, target) => {
        const told = announcements.splice(0);
        // A hidden row's layers repaint as disabled, keeping their places.
        const request = stackChange(painting(rendered.styles), painting(target.styles));
        let painted: RepaintReport | null = null;
        let failure: unknown = null;

        if (sources.repaint !== undefined) {
            try {
                painted = request.edits.length === 0 ? NOTHING_PAINTED : await sources.repaint(request, PASS_CONTEXT);
            } catch (error) {
                failure = error;
            }
        }

        markRepainted(target.styles, failure);

        lastPass = {
            reason: request.reason,
            layers: request.edits.map((each) => (each.next ?? each.previous)?.layer.id ?? ""),
            painted,
            failed: failure !== null,
        };

        let edit: Announcement[] = [];
        for (const [at, each] of told.entries()) {
            if (failure === null) {
                each.settle(painted);
            } else {
                each.refuse(failure);
            }

            // One event per edit, not per command: a batch of 40 layers told 40 times made every
            // listener that re-reads the stack do it 40 times over, quadratic in the layers.
            edit.push(each);
            if (told[at + 1]?.step === each.step) {
                continue;
            }

            styleRevision++;
            const change: StyleChange = { ...joined(edit), painted, cause: "command" };
            batch.push(change);
            sources.onChange?.(change);
            edit = [];
        }
        flushBatch();

        // An undo, a redo, a restore or a rollback has no run to reject: the lane reports it.
        if (failure !== null && told.length === 0) {
            throw failure instanceof Error ? failure : new Error("The repaint failed", { cause: failure });
        }
    });

    // An undo, a redo, a restore or a rollback is told once the pass deriving it has run, one
    // event per step it passed.
    const previousDerived = dispatcher.events.derived;
    dispatcher.events.derived = (change) => {
        previousDerived?.(change);
        // A failed repaint is not a change painted: the lane has reported it instead.
        if (change.cause !== "command" && change.slices.includes("styles") && !lastPass.failed) {
            styleRevision++;
            const told: StyleChange = {
                reason: lastPass.reason,
                layers: lastPass.layers,
                painted: lastPass.painted,
                unresolvedPaths: NO_PATHS,
                warnings: NO_WARNINGS,
                cause: change.cause,
            };
            // The steps of one undo, redo or restore are told one after another in the same task.
            if (batch.length === 0) {
                queueMicrotask(flushBatch);
            }
            batch.push(told);
            sources.onChange?.(told);
        }
    };

    // A new project's default look is an ordinary row, written once as the baseline: never a
    // step, so undo does not take it away, and from then on a row like any other.
    if (sources.base !== undefined) {
        const { stack: seeded } = planAddRow(sources.base, undefined);
        dispatcher.seed((draft) => {
            draft.styles = Object.freeze(seeded);
        });
    }

    /**
     * What `agreement` answers, read fresh; see {@link StylesApi.agreement}.
     * @param scope - The elements to read.
     * @param channel - One channel, or every channel.
     * @param options - The row to read beneath, and the row to read over.
     * @returns The answer.
     */
    const agreementOf = (scope: Scope, channel: Channel | undefined, options: AgreementOptions): StyleAgreement => {
        const { below, over } = options;
        const byLayer = options.compare === "layer";
        // Read through the stack's own layers, never a branches view's: which layer decides a
        // value does not change while a selection is being picked.
        const read =
            below === undefined
                ? countSources()
                : {
                      ...explainSources,
                      stack: () => stackBelow(below),
                      matches: selectorMatches(),
                      paints: paintAnswers(),
                  };
        const matches = read.matches ?? createSelectorMatches();
        if (over === undefined) {
            return styleAgreement(shownElementsOf(scope), read, channel, undefined, byLayer);
        }

        // The row's elements: those of the scope some layer of the row matches, hidden or not.
        const parts = layersOfRows([over]).flatMap((layer) => byId().get(layer.id) ?? []);
        const scoped = shownElementsOf(scope);
        // Read in place, never copied: at 100,000 nodes a copy of every shown node and edge, and a
        // walk of every edge for a row of node layers only, were a click's work (issue #11868).
        const within = (target: "node" | "edge", indices: Iterable<number>): Iterable<number> => {
            const tests = parts.filter(({ layer }) => layer.target === target).map(({ selector }) => selector.test);
            // A layer of the row that matches every element keeps them all: no test per element.
            if (tests.includes(null)) {
                return indices;
            }
            const kept: number[] = [];
            if (tests.length === 0) {
                return kept;
            }
            for (const index of indices) {
                if (tests.some((test) => test !== null && matches(test, index))) {
                    kept.push(index);
                }
            }
            return kept;
        };
        const matched = { nodes: within("node", scoped.nodes), edges: within("edge", scoped.edges) };
        const isEmpty = (indices: Iterable<number>): boolean => indices[Symbol.iterator]().next().done === true;
        if (!isEmpty(matched.nodes) || !isEmpty(matched.edges)) {
            const own = new Set(parts.map(({ layer }) => layer.id));
            return { ...styleAgreement(matched, read, channel, own, byLayer), readOver: "row" };
        }

        // It matches nothing: read the row's kinds through the layers that match every element.
        const kinds = new Set(parts.map(({ layer }) => layer.target));
        const floor = { ...read, stack: () => read.stack().filter((entry) => entry.selector.test === null) };
        const every = {
            nodes: kinds.has("node") ? scoped.nodes : [],
            edges: kinds.has("edge") ? scoped.edges : [],
        };

        return { ...styleAgreement(every, floor, channel, undefined, byLayer), readOver: "everyElement" };
    };

    /**
     * What a prepared binding paints, as data a key can compare: a fixed one by the value it
     * paints and how it adjusts it, a bound one whole.
     *
     * A bound one is spelled ONCE PER PREPARED BINDING and the text kept: it holds every category
     * the column carries, so a label read from each of 50,000 nodes' names spelled 50,000 names
     * for every agreement or count a panel read, about 20 ms of each click that turned labels on
     * (issue #11695). A prepared binding never changes, so its text never goes stale.
     *
     * A KEY NAMES THAT TEXT BY A NUMBER, one per distinct text: the text itself, put in every key,
     * was spelled again, scanned and compared on every count and agreement a panel read, about
     * 20 ms of the click that turned labels on at 50,000 nodes. Equal texts share a number, so a
     * binding prepared again the same keeps the readings kept under it.
     * @param binding - The binding.
     * @returns Its shape.
     */
    const bindingShape = (binding: PreparedBinding): readonly unknown[] => {
        if (binding.path === null) {
            return [binding.channel, binding.paint(undefined) ?? null, binding.adjustment(undefined) ?? null];
        }
        let named = spelledBindings.get(binding);
        if (named === undefined) {
            agreementCounters.bindingsSpelled++;
            const text = JSON.stringify(binding);
            named = bindingNumbers.get(text);
            if (named === undefined) {
                // ponytail: forgets every text past a cap rather than tracking which are still held;
                // a forgotten one gets a new number, so a kept reading is read again, never wrong.
                if (bindingNumbers.size >= BINDING_NUMBERS_CAP) {
                    bindingNumbers.clear();
                }
                named = nextBindingNumber++;
                bindingNumbers.set(text, named);
            }
            spelledBindings.set(binding, named);
        }
        return [binding.channel, binding.path, named];
    };
    /** Each bound binding's number, once spelled; see {@link bindingShape}. */
    const spelledBindings = new WeakMap<PreparedBinding, number>();
    /** The number of each bound binding's text. */
    const bindingNumbers = new Map<string, number>();
    let nextBindingNumber = 0;
    /** A number for each object an agreement key names by identity. */
    const identities = new WeakMap<object, number>();
    let nextIdentity = 0;
    const identityOf = (held: object): number => {
        let at = identities.get(held);
        if (at === undefined) {
            at = nextIdentity++;
            identities.set(held, at);
        }
        return at;
    };
    /**
     * The layers an agreement reads, spelled as text: each compiled layer of the stack it walks,
     * by identity, with what the bindings it paints read ({@link bindingShape}: a pass that adds a
     * layer prepares the others' bindings again), and the layers of the row it is read over.
     * @param below - The row it reads beneath, if any.
     * @param over - The row it reads over, if any.
     * @returns The key, or null while a branches view or a view change is pending, a layer is read
     *     from its last paint or a row is unknown, when the agreement is kept under the whole stack
     *     instead.
     */
    const agreementStackKey = (below: StyleRowId | undefined, over: StyleRowId | undefined): string | null => {
        if (branchesShown !== null || viewPending !== 0) {
            return null;
        }
        let read: readonly CompiledLayer[];
        let parts: readonly Layer[];
        try {
            read = below === undefined ? basePainting(current()) : stackBelow(below);
            parts = over === undefined ? [] : layersOfRows([over]);
        } catch {
            return null;
        }
        const entries = [...read, ...parts.flatMap((layer) => byId().get(layer.id) ?? [])];
        // A layer read from its last paint (an edit waiting for its repaint, issue #9981) is kept
        // under the whole stack: the key cannot tell its old bindings from the new ones. A layer
        // already prepared but waiting for its pass (a run's new layer) is spelled by the bindings
        // it reads now, the ones the walk reads, so its answer is kept for when the pass lands
        // (issue #11696).
        if (entries.some((entry) => readsLastPaint(entry))) {
            return null;
        }
        return JSON.stringify(
            entries.map((entry) => [
                identityOf(entry),
                ...encodingOf(entry.layer.id).flatMap((binding) => bindingShape(binding)),
            ]),
        );
    };

    /**
     * Whether a layer's counts stay the same when the selection, the hover or the pins move.
     *
     * Its own selector must not follow the reader, and no layer whose selector can may paint
     * a channel it paints on the same kind of element, or a shader, which can cover any channel. A
     * click then recounts only the layers that follow the selection: on the yEd sample every row was
     * walked over every element on each click and hover (issue #10116).
     * @param id - The layer.
     * @returns True when no selection, hover or pin change can move its counts.
     */
    const pointerFree = (id: LayerId): boolean => {
        const stack = basePainting(current());
        const own = stack.find((entry) => entry.layer.id === id)?.layer;
        if (own === undefined || !own.enabled || followsReader(own)) {
            return false;
        }
        const mine = channelsOf(own);
        return stack.every(({ layer }) => {
            if (!layer.enabled || layer.target !== own.target || !followsReader(layer)) {
                return true;
            }
            const theirs = channelsOf(layer);
            return ![...theirs].some((channel) => mine.has(channel) || channel.includes("shaders"));
        });
    };

    /**
     * The revision a count carries: it moves on every style change and every input move.
     * @returns The revision.
     */
    const countsRevision = (): string => `${String(styleRevision)}.${String(sources.inputRevision?.() ?? 0)}`;

    /**
     * Count what one layer covers and where it wins: {@link StylesApi.counts}, read fresh.
     * @param id - The layer.
     * @param scope - Over the whole graph, or over what is shown.
     * @returns The counts.
     */
    const countsOf = (id: LayerId, scope: "graph" | "visible"): StyleCounts => {
        const revision = countsRevision();
        const shown = elementsOf(DRAWN);

        // Counted on the stack's own layers: a branches view suspends them only while it is drawn.
        const counts = {
            ...styleCounts(id, scope === "graph" ? elementsOf(WHOLE_GRAPH) : shown, countSources(), revision, shown),
            visible: amongDrawn(id),
        };
        return counts;
    };

    /**
     * See {@link SessionStylesApi.settled}.
     * @param runs - Wait for the runs queued so far too, which paint their suggested layers when they
     *     finish. Without them, only the repaint of the edits written so far is waited for.
     * @returns Settles as above.
     */
    const settledThrough = async (runs: boolean): Promise<void> => {
        // What the element starts for itself (a run's suggested layers) waits on the queue;
        // the repaint of every edit written so far waits on the derivation lane.
        // The passes nobody awaits (a selection or pointer change asks for one), read before and
        // again after the queue and lane: a finishing run may ask for one. Each read is bounded
        // by the passes asked for by then, so steady pointer input cannot extend the wait.
        // A live set a graph change queued for a later frame is resolved now, and the repaint
        // its new membership asks for is one of the passes read next.
        const passes = sources.idle?.();
        if (runs) {
            await sources.queue?.settled();
        }
        await dispatcher.lane.settled();
        sources.resolveQueuedSets?.();
        await passes;
        await viewPasses;
        await sources.idle?.();
    };
    const api: SessionStylesApi = {
        list(): readonly Layer[] {
            return listLayers();
        },

        showBranches(view: BranchesView): { end(): void; readonly notDrawn: readonly HiddenNotDrawn[] } {
            const made = branchLayers(view, sources, current(), check);
            // A layer that draws what the view drawn now draws is kept, the same object, so a view
            // that changes nothing on the canvas repaints nothing (a step with no test, the same
            // rule handed again).
            const kept = branchesShown?.layers ?? [];
            const layers = made.layers.map((layer, at) =>
                kept[at] !== undefined && shownKeys[at] === made.keys[at] ? kept[at] : layer,
            );
            shownKeys = made.keys;
            const before = painting(current());
            const shown = { layers, view: Object.freeze({ ...view }) };
            branchesShown = shown;
            sources.holdCondition?.(view.hold ?? null, view.base === "full");
            repaintBetween(before, painting(current()));
            // A view that replaces another is a change too: a reader of `shownBranches` hears it.
            sources.onBranchesShown?.(true);

            return {
                // The working graph draws only the view: what of this one it does not draw, now.
                get notDrawn(): readonly HiddenNotDrawn[] {
                    if (branchesShown !== shown || sources.workingGraph?.() !== true || shown.view.hold === undefined) {
                        return Object.freeze([]);
                    }

                    // With no hold, "full" lifts nothing, so it keeps nothing from drawing.
                    return Object.freeze([
                        hiddenNotDrawn("hold"),
                        ...(shown.view.base === "full" ? [hiddenNotDrawn("full")] : []),
                    ]);
                },
                end(): void {
                    if (branchesShown !== shown) {
                        return;
                    }

                    const drawn = painting(current());
                    branchesShown = null;
                    sources.holdCondition?.(null);
                    repaintBetween(drawn, painting(current()));
                    sources.onBranchesShown?.(false);
                },
            };
        },

        showDraft(view: DraftView): {
            /** Ends the view, the stack's picture back in the same repaint. */
            end(): void;
            /** The rings the view draws wider than the merged ring. */
            readonly rings: readonly DraftRing[];
        } {
            const layers = draftLayers(view, current(), check, sources.draftIds);
            const replaced = branchesShown?.view ?? null;
            const before = painting(current());
            const draft = Object.freeze({ ...view });
            const shown = { layers, view: null, draft };
            branchesShown = shown;
            shownKeys = [];
            if (replaced !== null) {
                sources.holdCondition?.(null);
            }
            repaintBetween(before, painting(current()));
            if (replaced !== null) {
                sources.onBranchesShown?.(false);
            }

            return {
                end(): void {
                    if (branchesShown !== shown) {
                        return;
                    }

                    const drawn = painting(current());
                    branchesShown = null;
                    repaintBetween(drawn, painting(current()));
                },
                get rings(): readonly DraftRing[] {
                    return branchesShown === shown ? draftRings(draft, sources.draftIds) : [];
                },
            };
        },

        refreshDraftView(): void {
            if (branchesShown?.draft !== undefined) {
                branchesShown.layers = draftLayers(branchesShown.draft, current(), check, sources.draftIds);
            }
        },

        get showingBranches(): boolean {
            return (branchesShown?.view ?? null) !== null;
        },

        get shownBranches(): BranchesView | null {
            return branchesShown?.view ?? null;
        },

        get shownDraft(): DraftView | null {
            return branchesShown?.draft ?? null;
        },

        compiled(): readonly CompiledLayer[] {
            // As it paints: a hidden row's layers read as disabled.
            return painting(current());
        },

        tree(): readonly StyleRow[] {
            const stack = current();
            let rows = treeCache.get(stack);
            if (rows === undefined) {
                rows = publicRows(rowsOf(stack), namesIn(stack));
                treeCache.set(stack, rows);
            }

            return rows;
        },

        addFolder(name: string, at?: StyleRowPlace, options: RunOptions = {}): Run<StyleRow> {
            return edit<StyleRow>(
                "add",
                `Add folder "${name}"`,
                { op: "style.patch", action: "addFolder", name, ...(at === undefined ? {} : { at }) },
                options,
            );
        },

        renameRow(id: StyleRowId, name: string, options: RunOptions = {}): Run<StyleRow> {
            return edit<StyleRow>(
                "update",
                `Rename row ${id}`,
                { op: "style.patch", action: "renameRow", id, name },
                options,
            );
        },

        savedPalettes(): readonly SavedPalette[] {
            return palettesOf(current());
        },

        savePalette(palette: PaletteToSave, options: RunOptions = {}): Run<SavedPalette> {
            return edit<SavedPalette>(
                "add",
                `Save palette ${palette.name}`,
                { op: "style.patch", action: "savePalette", palette },
                options,
            );
        },

        removeSavedPalette(id: string, options: RunOptions = {}): Run<void> {
            return edit(
                "remove",
                `Remove palette ${id}`,
                { op: "style.patch", action: "removeSavedPalette", id },
                options,
            );
        },

        moveRow(id: StyleRowId, to: StyleRowPlace, options: RunOptions = {}): Run<StyleRow> {
            return edit<StyleRow>("move", `Move row ${id}`, { op: "style.patch", action: "moveRow", id, to }, options);
        },

        pinRow(id: StyleRowId, pin: StyleRowPin, options: RunOptions = {}): Run<StyleRow> {
            return edit<StyleRow>("move", `Pin row ${id}`, { op: "style.patch", action: "pinRow", id, pin }, options);
        },

        lockRow(id: StyleRowId, locked: boolean, options: RunOptions = {}): Run<StyleRow> {
            return edit<StyleRow>(
                "update",
                `Lock row ${id}`,
                { op: "style.patch", action: "lockRow", id, locked },
                options,
            );
        },

        hideRow(id: StyleRowId, hidden: boolean, options: RunOptions = {}): Run<StyleRow> {
            return edit<StyleRow>(
                "update",
                `Hide row ${id}`,
                { op: "style.patch", action: "hideRow", id, hidden },
                options,
            );
        },

        deleteRow(id: StyleRowId, options: RunOptions = {}): Run<readonly LayerId[]> {
            return edit<readonly LayerId[]>(
                "remove",
                `Delete row ${id}`,
                { op: "style.patch", action: "deleteRow", id },
                options,
            );
        },

        duplicateRow(id: StyleRowId, name?: string, options: RunOptions = {}): Run<RowParts> {
            return edit<RowParts>(
                "add",
                `Duplicate row ${id}`,
                { op: "style.patch", action: "duplicateRow", id, ...(name === undefined ? {} : { name }) },
                options,
            );
        },

        modelUrlFromCode(url: string): boolean {
            return codeModelUrls.has(url);
        },

        get(id: LayerId): Layer | undefined {
            return listed().byId.get(id);
        },

        validate(spec: LayerSpec): ValidationResult {
            return check(spec, mint(spec.name)).result;
        },

        add(spec: LayerSpec, at?: LayerPosition, options: RunOptions = {}): Run<Layer> {
            noteCodeModel(spec);
            return edit<Layer>(
                "add",
                `Add layer "${spec.name}"`,
                { op: "style.patch", action: "add", spec, ...(at === undefined ? {} : { at }) },
                options,
            );
        },

        update(id: LayerId, patch: Partial<LayerSpec>, options: StyleUpdateOptions = {}): Run<Layer> {
            noteCodeModel(patch);
            const { keepEmpty, ...run } = options;
            return edit<Layer>(
                "update",
                `Update layer ${id}`,
                { op: "style.patch", action: "update", id, patch, ...(keepEmpty === true ? { keepEmpty } : {}) },
                run,
            );
        },

        remove(id: LayerId, options: RunOptions = {}): Run<void> {
            return edit("remove", `Remove layer ${id}`, { op: "style.patch", action: "remove", id }, options);
        },

        move(id: LayerId, before: LayerId | null, options: RunOptions = {}): Run<void> {
            return edit("move", `Move layer ${id}`, { op: "style.patch", action: "move", id, before }, options);
        },

        removeBySource(predicate: (source: LayerSource) => boolean, options: RunOptions = {}): Run<readonly LayerId[]> {
            // Resolved when it is dispatched: the predicate is not data, the ids it matches are.
            return edit<readonly LayerId[]>(
                "sweep",
                "Remove layers by source",
                (state) => ({
                    op: "style.patch",
                    action: "removeBySource",
                    ids: state.styles.filter((entry) => predicate(entry.layer.source)).map((entry) => entry.layer.id),
                }),
                options,
            );
        },

        addRow(spec: RowSpec, at?: LayerPosition, options: RunOptions = {}): Run<RowParts> {
            return edit<RowParts>(
                "add",
                `Add row "${spec.name}"`,
                { op: "style.patch", action: "addRow", spec, ...(at === undefined ? {} : { at }) },
                options,
            );
        },

        writeRow(id: LayerId, write: RowWrite, options: RunOptions = {}): Run<RowParts> {
            return edit<RowParts>(
                "update",
                `Write row ${id}`,
                { op: "style.patch", action: "writeRow", id, write },
                options,
            );
        },

        parts(id: LayerId): RowParts | undefined {
            return rowOf(rowParts(current(), id));
        },

        colors(rowIds: readonly StyleRowId[]): readonly StyleColor[] {
            return colorsOf(layersOfRows(rowIds));
        },

        replaceColor(
            rowIds: readonly StyleRowId[],
            from: string,
            to: string,
            options: RunOptions = {},
        ): Run<readonly Layer[]> {
            const batch = (): StyleCommand[] => {
                const before = toColorValue(from);
                if (before === null || toColorValue(to) === null) {
                    throw badCommand(`"${before === null ? from : to}" is not a color.`, { from, to });
                }

                const rows = rowsOf(current());
                const commands: StyleCommand[] = [];
                for (const layer of layersOfRows(rowIds)) {
                    const patch = lockedByReader(rows, layer.row ?? layer.id)
                        ? null
                        : replaceColorPatch(layer, before.hex, to);
                    if (patch !== null) {
                        commands.push({ op: "style.patch", action: "update", id: layer.id, patch });
                    }
                }

                return commands;
            };

            return edit<readonly Layer[]>("update", `Replace ${from} with ${to}`, { batch }, options);
        },

        grayCollisions(options: StyleGrayCollisionOptions = {}): readonly StyleGrayCollision[] {
            const uses = legendSources
                .layers()
                .flatMap((layer) => (buildLayerLegend(legendSources, layer.id) ?? []).flatMap(grayUsesOf));
            return grayCollisionsOf(uses, options.threshold ?? DEFAULT_GRAY_THRESHOLD);
        },

        layersUnder(rowIds: readonly StyleRowId[]): readonly LayerReach[] {
            const stack = current();
            const rows = rowsOf(stack);
            const reached = new Map<LayerId, { hidden: boolean; locked: boolean }>();
            const walk = (row: RowNode, hidden: boolean, locked: boolean): void => {
                const off = hidden || row.hidden;
                const held = locked || row.locked;
                if (row.kind === "folder") {
                    for (const child of row.children ?? []) {
                        walk(child, off, held);
                    }
                } else if (!reached.has(row.id)) {
                    reached.set(row.id, { hidden: off, locked: held });
                }
            };
            for (const id of rowIds) {
                const found = findRow(rows, id);
                if (found === undefined) {
                    throw unknownRow(id, rows);
                }
                walk(
                    found.row,
                    found.ancestors.some((row) => row.hidden),
                    found.ancestors.some((row) => row.locked),
                );
            }

            // Paint order: the order each row's first part sits in the stack.
            const keys = [...new Set(stack.map(rowKeyOf))].filter((key) => reached.has(key));
            return Object.freeze(
                keys.map((key) => {
                    const parts = rowParts(stack, key).map((entry) => entry.layer);
                    const sets = new Set<Channel>(
                        parts.flatMap((layer) => [
                            ...(Object.keys(layer.set ?? {}) as Channel[]),
                            ...(Object.keys(layer.encode ?? {}) as Channel[]),
                        ]),
                    );
                    const writes = new Set<Channel>(sets);
                    for (const layer of parts) {
                        for (const [channel, value] of Object.entries(layer.set ?? {})) {
                            for (const field of labelStyleFieldChannels(channel as Channel, value)) {
                                writes.add(field);
                            }
                        }
                    }
                    return Object.freeze({
                        row: key,
                        layers: Object.freeze(parts.map((layer) => layer.id)),
                        ...(reached.get(key) as { hidden: boolean; locked: boolean }),
                        sets: Object.freeze([...sets]),
                        writes: Object.freeze([...writes]),
                    });
                }),
            );
        },

        updateMany(patches: readonly LayerPatch[], options: StyleUpdateOptions = {}): Run<UpdateManyResult> {
            const { keepEmpty, ...run } = options;
            let skipped: { id: LayerId; code: "E_LOCKED" }[] = [];
            const batch = (): StyleCommand[] => {
                const rows = rowsOf(current());
                skipped = [];
                const commands: StyleCommand[] = [];
                for (const { id, patch } of patches) {
                    const { layer } = require(id);
                    if (lockedByReader(rows, layer.row ?? layer.id)) {
                        skipped.push({ id, code: "E_LOCKED" });
                        continue;
                    }
                    commands.push({
                        op: "style.patch",
                        action: "update",
                        id,
                        patch,
                        ...(keepEmpty === true ? { keepEmpty } : {}),
                    });
                }
                return commands;
            };

            return edit<UpdateManyResult>(
                "update",
                `Update ${String(patches.length)} layers`,
                {
                    batch,
                    result: (results) =>
                        Object.freeze({
                            updated: Object.freeze(results as Layer[]),
                            skipped: Object.freeze(skipped.map((each) => Object.freeze(each))),
                        }),
                },
                run,
            );
        },

        encode(spec: EncodingSpec | ColumnEncodingSpec, options: RunOptions = {}): Run<Layer> {
            if ("column" in spec) {
                // Planned when the edit runs and stored as a plain layer, so undo, redo and a
                // replay draw exactly the binding chosen now.
                return edit<Layer>(
                    "encode",
                    `Encode ${spec.channel}`,
                    () => ({ op: "style.patch", action: "add", spec: planColumn(spec) }),
                    options,
                );
            }

            return edit<Layer>(
                "encode",
                `Encode ${spec.channel}`,
                { op: "style.encode", spec: { ...spec, run: runIdOf(spec.run) } },
                options,
            );
        },

        proposeEncoding(asked: EncodingSpec | ColumnEncodingSpec | ParamEncodingSpec): EncodingProposal {
            // An address is read through its parameter's descriptor where a channel's is read.
            const spec = asked as EncodingSpec | ColumnEncodingSpec;
            if ("column" in spec) {
                const { column, declaration } = columnOf(spec);
                return proposeColumnBinding(spec, column, declaration, scales);
            }

            try {
                const planned = planEncoding(spec, requireRuns("proposeEncoding"));
                return { ok: true, binding: planned.encode?.[spec.channel] as Extract<Binding, { by: Path }> };
            } catch (error) {
                if (!(error instanceof GraphtyError) || error.code !== "E_BAD_COMMAND") {
                    throw error;
                }

                return { ok: false, refusal: { code: error.code, params: plainParams(error.details) } };
            }
        },

        setHighlightColor(color: string | undefined): void {
            if (color === undefined) {
                highlightColor = DEFAULT_HIGHLIGHT.color;
                sources.onHighlightColor?.(highlightColor);
                return;
            }

            const verdict = check(
                {
                    name: "Highlight color",
                    target: "node",
                    selector: { match: "everything" },
                    set: { "node.color": color },
                },
                mint("Highlight color"),
            ).result;

            if (!verdict.ok) {
                throw badCommand(`"${color}" is not a color a layer accepts, so it cannot be the highlight color.`, {
                    color,
                });
            }

            highlightColor = color;
            sources.onHighlightColor?.(color);
        },

        highlightStyle(target: SelectorTarget): StaticStyle {
            return halfOfStyle(undefined, target, highlightColor) ?? {};
        },

        familyMember(layer: LayerId, family: StyleFamilyId): string | undefined {
            const held = listed().byId.get(layer);
            const descriptor = drawnFamily(family);
            return held === undefined || descriptor === undefined ? undefined : memberOf(held, descriptor).id;
        },

        familyValues(layer: LayerId, family: StyleFamilyId, member?: string): StyleFamilyValues | undefined {
            const held = listed().byId.get(layer);
            const descriptor = drawnFamily(family);
            if (held === undefined || descriptor === undefined) {
                return undefined;
            }

            const chosen =
                member === undefined
                    ? memberOf(held, descriptor)
                    : descriptor.members.find((each) => each.id === member);
            return chosen === undefined ? undefined : valuesOf(held, descriptor, chosen);
        },

        switchFamily(
            layer: LayerId,
            family: StyleFamilyId,
            member: string,
            start?: Partial<StyleFamilyValues>,
            options?: RunOptions,
        ): Run<Layer> {
            const held = listed().byId.get(layer);
            const descriptor = drawnFamily(family);
            const to = descriptor?.members.find((each) => each.id === member);
            if (held === undefined || descriptor === undefined || to === undefined) {
                throw badCommand(`No member "${member}" of family "${family}" on layer "${layer}" to switch to.`, {
                    layer,
                    family,
                    member,
                });
            }

            return api.update(layer, switchedPatch(held, descriptor, to, start), { ...options, keepEmpty: true });
        },

        defaultValue(channel: Channel, edge?: EdgeId, read?: (other: Channel) => unknown): ChannelValue | undefined {
            // The painter draws a head no layer chose only on a directed edge (StylePainter).
            if (channel === "edge.arrowHead") {
                const row = edge === undefined ? undefined : explainSources.edgeIndex(edge);
                const drawn =
                    row === undefined || sources.edgeDirected === undefined
                        ? sources.directed?.()
                        : sources.edgeDirected(row);
                if (drawn === false) {
                    return "none";
                }
            }
            const descriptor = channelDescriptor(channel);
            // A channel with no default draws its off value, if it has one (an unset text background).
            const fallback = descriptor?.default ?? descriptor?.off;
            return read === undefined || descriptor === undefined
                ? fallback
                : (drawnDefault(channel, read) ?? fallback);
        },

        highlight(spec: HighlightSpec, options: RunOptions = {}): Run<readonly Layer[]> {
            return edit<readonly Layer[]>(
                "highlight",
                "Highlight a result",
                { op: "style.patch", action: "highlight", spec: { ...spec, run: runIdOf(spec.run) } },
                options,
            );
        },

        mark(spec: MarkSpec, options: RunOptions = {}): Run<readonly Layer[]> {
            return edit<readonly Layer[]>(
                "mark",
                "Mark a result",
                { op: "style.patch", action: "mark", spec: { ...spec, run: runIdOf(spec.run) } },
                options,
            );
        },

        resolveToStatic(id: LayerId, channel: Channel, at?: ExplainTarget, options: RunOptions = {}): Run<Layer> {
            return edit<Layer>(
                "resolve",
                `Fix ${channel} on layer ${id}`,
                { op: "style.patch", action: "resolveToStatic", id, channel, ...(at === undefined ? {} : { at }) },
                options,
            );
        },

        setValueHidden(
            id: LayerId,
            channel: Channel,
            value: string | number | boolean,
            hidden: boolean,
            options: RunOptions = {},
        ): Run<Layer> {
            return edit<Layer>(
                "update",
                `${hidden ? "Hide" : "Show"} ${String(value)} on layer ${id}`,
                (state) => ({
                    op: "style.patch",
                    action: "update",
                    id,
                    patch: hiddenValuePatch(
                        state.styles.find((entry) => entry.layer.id === id)?.layer,
                        channel,
                        value,
                        hidden,
                    ),
                }),
                options,
            );
        },

        categories(id: LayerId, channel: Channel): readonly ValueCategory[] {
            const entry = byId().get(id);
            if (entry === undefined) {
                throw unknownLayer(
                    id,
                    listLayers().map((layer) => layer.id),
                );
            }

            const categories = categoriesOf(entry.layer, channel, steadyEncodingOf(id), (path) =>
                valueLabelsAt(dispatcher.state.valueLabels, path),
            );
            const binding = entry.layer.encode?.[channel];
            if (
                categories.length === 0 ||
                sources.workingGraph?.() !== true ||
                binding === undefined ||
                !("by" in binding)
            ) {
                return categories;
            }

            // Counted among what is shown, as every reader of the working graph counts.
            const held = categoryCounts(id, binding.by, DRAWN);
            return categories.map((category) =>
                Object.freeze({ ...category, count: held.get(String(category.value)) ?? 0 }),
            );
        },

        groups(id: LayerId, path: Path): readonly ValueGroup[] {
            const entry = byId().get(id);
            if (entry === undefined) {
                throw unknownLayer(
                    id,
                    listLayers().map((layer) => layer.id),
                );
            }

            const groups = groupsOf(entry.layer, path, steadyEncodingOf(id), (at) =>
                valueLabelsAt(dispatcher.state.valueLabels, at),
            );
            const working = sources.workingGraph?.() === true;
            if (groups.length === 0 || (entry.layer.selector.match === "everything" && !working)) {
                return groups;
            }
            // The prepared binding reads what the working graph shows (all of it while off); a group's
            // count is how many of THIS layer's elements carry it, as `ValueGroup.count` says --
            // among what is shown, with the working graph on.
            const held = categoryCounts(id, path, working ? DRAWN : WHOLE_GRAPH);
            return groups.map((group) => Object.freeze({ ...group, count: held.get(String(group.value)) ?? 0 }));
        },

        setValueEntries(
            id: LayerId,
            by: Path,
            writes: readonly ValueEntryWrite[],
            options: RunOptions = {},
        ): Run<Layer> {
            return edit<Layer>(
                "update",
                `Change ${String(writes.length)} values of ${by} on layer ${id}`,
                (state) => ({
                    op: "style.patch",
                    action: "update",
                    id,
                    patch: valueEntriesPatch(layerIn(state, id), by, writes, scaleReadOf(id)),
                }),
                options,
            );
        },

        setFoldBelow(id: LayerId, by: Path, below: number | undefined, options: RunOptions = {}): Run<Layer> {
            return edit<Layer>(
                "update",
                below === undefined
                    ? `Unfold the groups of ${by} on layer ${id}`
                    : `Fold groups of ${by} under ${String(below)} on layer ${id}`,
                (state) => ({
                    op: "style.patch",
                    action: "update",
                    id,
                    patch: foldPatch(layerIn(state, id), by, below),
                }),
                options,
            );
        },

        moveListItems(
            id: LayerId,
            channels: readonly Channel[],
            order: readonly number[],
            options: RunOptions = {},
        ): Run<Layer> {
            return edit<Layer>(
                "update",
                `Move items of ${channels.join(", ")} on layer ${id}`,
                (state) => ({
                    op: "style.patch",
                    action: "update",
                    id,
                    patch: moveListItemsPatch(layerIn(state, id), channels, order),
                }),
                options,
            );
        },

        valueAt(target: ExplainTarget, path: Path): unknown {
            const value = readAt(path, target, explainSources);
            return value === null ? undefined : value;
        },

        setValueEntry(
            id: LayerId,
            channel: Channel,
            value: string | number | boolean,
            entry: ChannelValue | undefined,
            options: RunOptions = {},
        ): Run<Layer> {
            return edit<Layer>(
                "update",
                `Change ${channel} of ${String(value)} on layer ${id}`,
                (state) => ({
                    op: "style.patch",
                    action: "update",
                    id,
                    patch: valueEntryPatch(layerIn(state, id), channel, value, entry, scaleReadOf(id)),
                }),
                options,
            );
        },

        applyTemplate(given: StyleDocument, options: TemplateOptions = {}): Run<TemplateReport> {
            // Trust is the reader's and the page's, never the file's: a document that carries
            // shader settings has them dropped before anything reads it.
            const { shaderSettings: _ignored, ...document } = given as StyleDocument & { shaderSettings?: unknown };
            return edit<TemplateReport>(
                "template",
                "Apply a style document",
                {
                    op: "style.template",
                    document,
                    ...(options.templateId === undefined ? {} : { templateId: options.templateId }),
                    ...(options.at === undefined ? {} : { at: options.at }),
                    ...(options.shaders === undefined ? {} : { shaders: options.shaders }),
                    ...(options.keepEnabled === true ? { keepEnabled: true } : {}),
                },
                options,
            );
        },

        legend(): readonly LegendBlock[] {
            return keptLegend("legend", () => buildLegend(legendSources));
        },

        newLabelId(id: LayerId, taken: readonly string[] = []): string {
            const layers = listLayers();
            const layer = layers.find((each) => each.id === id);
            if (layer === undefined) {
                throw unknownLayer(
                    id,
                    layers.map((each) => each.id),
                );
            }

            const list = `${layer.target}.labels`;
            const used = new Set<string>([MAIN_LABEL_ID, ...taken]);
            for (const each of layers) {
                const set = each.set?.[list as Channel];
                for (const entry of Array.isArray(set) ? (set as readonly LabelEntry[]) : []) {
                    used.add(entry.id);
                }

                for (const name of Object.keys(each.encode ?? {})) {
                    const address = parseLabelFieldAddress(name);
                    if (address?.channel === list) {
                        used.add(address.id);
                    }
                }
            }

            let n = 2;
            while (used.has(`label-${String(n)}`)) {
                n++;
            }

            return `label-${String(n)}`;
        },

        labelsBeneath(target: "node" | "edge", below?: LayerId): readonly LabelEntry[] {
            const layers = listLayers();
            const at = below === undefined ? layers.length : layers.findIndex((each) => each.id === below);
            if (at < 0) {
                throw unknownLayer(
                    below ?? "",
                    layers.map((each) => each.id),
                );
            }

            const list = `${target}.labels` as Channel;
            let merged: readonly LabelEntry[] = [];
            for (const each of layers.slice(0, at)) {
                const set = each.set?.[list];
                if (each.target === target && set !== undefined) {
                    merged = mergeLabelEntries(merged, set);
                }
            }

            return merged.filter((entry) => entry.off !== true && entry.id !== MAIN_LABEL_ID);
        },

        dataFacts(layerId: LayerId, channel: DataChannel, node: NodeId): DataFacts {
            const prepared = dataPrepared(layerId, channel);
            const index = explainSources.nodeIndex(node);
            if (index === undefined) {
                throw badCommand(`There is no node with the id "${String(node)}" in this session.`, { node });
            }

            if (prepared === null) {
                return Object.freeze({
                    node,
                    name: sampleName(node, explainStyle({ node }, explainSources).merged["node.label"]),
                    entries: [],
                    undrawn: { code: "data.notPainted" as const, params: { channel, layerId } },
                    categories: [],
                });
            }

            return dataFactsAt(prepared, layerId, channel, node, index);
        },

        dataSample(
            layerId: LayerId,
            channel: DataChannel,
            find: "first" | "next" | "undrawn" | "missing",
            after?: NodeId,
        ): NodeId | null {
            const prepared = dataPrepared(layerId, channel);
            if (prepared === null) {
                return null;
            }

            const entry = painting(current()).find((each) => each.layer.id === layerId);
            const test = entry?.selector.test ?? null;
            const count = nodeCountOf();
            const start = find === "next" && after !== undefined ? (explainSources.nodeIndex(after) ?? -1) + 1 : 0;
            for (let index = start; index < count; index++) {
                if (test !== null && !test(index)) {
                    continue;
                }

                const node = sources.elements.nodeIdOf?.(index);
                if (node === undefined) {
                    continue;
                }

                // ponytail: one explain per node walked; a per-layer "painted over" index if samples get slow.
                const result = dataFactsAt(prepared, layerId, channel, node, index);
                const wanted: Record<typeof find, boolean> = {
                    first: result.undrawn === null,
                    next: result.undrawn === null,
                    undrawn: result.undrawn !== null,
                    // A whole entry missing, or one column of a pattern (a chart's x2 on a node with only x1).
                    missing: result.entries.some(
                        (each) => each.value === null || each.parts?.some((part) => part.value === null) === true,
                    ),
                };
                if (wanted[find]) {
                    return node;
                }
            }

            return null;
        },

        legendOf(id: LayerId): readonly LegendBlock[] {
            const blocks = keptLegend(JSON.stringify(["legendOf", id]), () => buildLayerLegend(legendSources, id));

            if (blocks === undefined) {
                throw new GraphtyError({
                    code: "E_UNKNOWN_LAYER",
                    message: `There is no style layer with the id "${id}".`,
                    source: "style",
                    target: { kind: "layer", id },
                    details: { id, known: listLayers().map((layer) => layer.id) },
                });
            }

            return blocks;
        },

        settled: () => settledThrough(true),

        explain(target: ExplainTarget): StyleExplanation {
            return explainStyle(target, explainSources);
        },

        agreement(scope: Scope, channel?: Channel, options: AgreementOptions = {}): StyleAgreement {
            // The graph and the selection resolve from what the token covers; any other scope is
            // read fresh.
            if (scope !== "graph" && scope !== "selection") {
                return agreementOf(scope, channel, options);
            }
            const { below, over } = options;
            const question = JSON.stringify([
                "agreement",
                scope,
                channel ?? null,
                below ?? null,
                over ?? null,
                options.compare ?? "value",
                sources.workingGraph?.() === true,
            ]);
            // Kept under the layers it reads rather than the whole stack: a layer added above the
            // row read beneath, or a run's result no layer reads, keeps it (issue #11696).
            const stack = agreementStackKey(below, over);
            agreementCounters.keyChars += stack?.length ?? 0;
            if (stack === null) {
                return kept(question, () => agreementOf(scope, channel, options));
            }
            const held = keptAgreement(question, () => ({ stack: "", answer: null as StyleAgreement | null }));
            if (held.answer === null || held.stack !== stack) {
                held.answer = reading(() => agreementOf(scope, channel, options));
                held.stack = stack;
            }
            return held.answer;
        },

        preview(
            binding: RuleBinding,
            options: {
                readonly channel: Channel;
                readonly bins?: number;
                readonly span?: PreviewSpan;
                readonly within?: LayerId;
            },
        ): BindingPreview {
            const descriptor = requireChannel(options.channel);
            if (!("by" in binding) || typeof binding.by !== "string") {
                throw badCommand("A preview reads a binding that reads a value: { by: <path>, ... }.", {
                    field: "by",
                });
            }

            if (binding.colors !== undefined) {
                const problem =
                    binding.palette === undefined
                        ? colorsProblem(binding.colors)
                        : "A binding names a palette or carries its own colors, not both.";
                if (problem !== null) {
                    throw new GraphtyError({
                        code: "E_BAD_LAYER",
                        message: problem,
                        source: "style",
                        details: { colors: binding.colors },
                    });
                }
            }

            // As the repaint reads it: with the working graph on, the scale and its bins read only
            // what the filters show (design decision 18), so a written layer paints its preview.
            const { nodes, edges } = elementsOf(WHOLE_GRAPH);
            const read = descriptor.target === "node" ? sources.elements.nodeValue : sources.elements.edgeValue;
            const rows = sources.scaleRows?.(descriptor.target) ?? null;
            const indices = [...(descriptor.target === "node" ? nodes : edges)].filter(
                (index) => rows === null || rows[index] === 1,
            );
            const column = indices.map((index) => read(index, binding.by));
            if (options.within === undefined) {
                return previewColumn(binding, descriptor.channel, column, options);
            }

            const { layer, selector } = require(options.within);
            const counted =
                layer.target === descriptor.target
                    ? column.filter((_, at) => selector.test === null || selector.test(indices[at]))
                    : [];
            return previewColumn(binding, descriptor.channel, column, { ...options, counted });
        },

        sequence(
            binding: Omit<RuleBinding, "by">,
            options: { readonly channel: Channel; readonly count: number },
        ): StyleSequence {
            const descriptor = requireChannel(options.channel);
            const rule: RuleBinding = { ...binding, by: "sequence" };
            // The session's default palette, as a written layer's and a preview's.
            const kind = descriptor.accepts === "color" ? paletteKindOf(rule) : null;
            const palette =
                kind === null || rule.palette !== undefined ? undefined : paletteState.defaultPalettes[kind];
            return sequenceOf({
                channel: descriptor.channel,
                binding: palette === undefined ? rule : { ...rule, palette },
                count: options.count,
                scales,
            });
        },

        layerGroups(
            ids: readonly LayerId[],
            binding: Omit<RuleBinding, "by">,
            options: { readonly channel: Channel },
        ): readonly LayerGroup[] {
            const entries = byId();
            const stack = listLayers().map((layer) => layer.id);
            for (const id of ids) {
                if (!entries.has(id)) {
                    throw unknownLayer(id, stack);
                }
            }
            // Top of the stack first, as a layer list draws it.
            const layers = [...new Set(ids)]
                .sort((a, b) => stack.indexOf(b) - stack.indexOf(a))
                .flatMap((id) => {
                    const layer = entries.get(id)?.layer;
                    return layer === undefined ? [] : [layer];
                });
            // The map is keyed by layer id; the sequence reads item i as the value i.
            const { map, ...rest } = binding;
            const byIndex = Object.fromEntries(
                layers.flatMap((layer, at) => {
                    const own = map?.[layer.id];
                    return own === undefined ? [] : [[String(at), own]];
                }),
            );
            const seq = api.sequence(Object.keys(byIndex).length === 0 ? rest : { ...rest, map: byIndex }, {
                channel: options.channel,
                count: layers.length,
            });
            const rows = new Map<string, StyleRow>();
            const walk = (list: readonly StyleRow[], hidden: boolean): void => {
                for (const row of list) {
                    rows.set(row.id, { ...row, hidden: hidden || row.hidden });
                    walk(row.children, hidden || row.hidden);
                }
            };
            walk(api.tree(), false);
            return layers.map((layer, at) => {
                const row = rows.get(layer.row ?? layer.id);
                const own = map?.[layer.id];
                const value = seq.values[at];
                const cue = seq.cue?.values[at];
                return Object.freeze({
                    value: layer.id,
                    name: row?.name ?? layer.name,
                    row: layer.row ?? layer.id,
                    count: api.counts(layer.id).matched,
                    hidden: layer.hidden === true || row?.hidden === true,
                    entries: Object.freeze(own === undefined ? {} : { [seq.channel]: own }),
                    paints: Object.freeze({
                        ...(value === undefined ? {} : { [seq.channel]: value }),
                        ...(cue === undefined || seq.cue === null ? {} : { [seq.cue.channel]: cue }),
                    }),
                });
            });
        },

        counts(id: LayerId, options: { readonly scope?: "graph" | "visible" } = {}): StyleCounts {
            const scope = options.scope ?? (sources.workingGraph?.() === true ? "visible" : "graph");
            if (scope !== "graph" && scope !== "visible") {
                throw new GraphtyError({
                    code: "E_OPTION_RANGE",
                    message: `styles.counts scope must be "graph" or "visible", not ${JSON.stringify(scope)}`,
                    source: "data",
                });
            }
            // Kept while nothing it reads moves, as `agreement` is: a read walks the layer's kind of
            // element, and the graphty app's panels read the same layer several times a render
            // (issue #7966).
            // An edge layer's counts read whether a lift is drawn, which the layout decides, once a
            // layer paints a lift at all.
            const lift =
                byId().get(id)?.layer.target === "edge" && liftPainted() ? (sources.liftDrawn?.() ?? false) : null;
            const shape = countShapeOf(id);
            const key = JSON.stringify(["counts", id, scope, lift, shape, resultsReadBy(shape, drawnShape())]);
            agreementCounters.keyChars += key.length;
            const counts = (pointerFree(id) ? keptCountsPointerFree : keptCounts)(key, () => countsOf(id, scope));
            return stampedWith(counts, countsRevision());
        },

        drawnCount(id: LayerId): number {
            return amongDrawn(id).matched;
        },

        drawnValues(channel: Channel): readonly DrawnValue[] {
            requireChannel(channel);
            return kept(JSON.stringify(["drawnValues", channel]), () => {
                const drawn = elementsOf(DRAWN);
                // Only the channel's own kind: the walk over the other kind would paint nothing on it.
                const own = [...(channel.startsWith("node.") ? drawn.nodes : drawn.edges)];
                const elements = channel.startsWith("node.") ? { nodes: own, edges: [] } : { nodes: [], edges: own };
                const answer = styleAgreement(elements, countSources(), channel).channels[0];
                if (answer === undefined) {
                    return Object.freeze([]);
                }
                const shares =
                    answer.state === "agree"
                        ? [{ value: answer.value, count: own.length - answer.unpainted }]
                        : answer.breakdown;
                const byValue = new Map<string, { value: unknown; count: number }>();
                for (const { value, count } of shares) {
                    const key = JSON.stringify([typeof value, value]);
                    const held = byValue.get(key);
                    if (held === undefined) {
                        byValue.set(key, { value, count });
                    } else {
                        held.count += count;
                    }
                }
                // A stable sort: equal counts keep the order the walk met them in.
                return Object.freeze(
                    [...byValue.values()].sort((a, b) => b.count - a.count).map((entry) => Object.freeze(entry)),
                );
            });
        },

        setDefaultPalettes(palettes: DefaultPalettes, options: { readonly reapply?: boolean } = {}): Promise<void> {
            assertDefaultPalettes(palettes);

            // The layers that took the default a kind is about to lose: a binding naming no palette
            // took the element's own choice, and one this session filled in took the old default.
            const previous = paletteState.defaultPalettes;
            const stale: { layer: Layer; channels: { channel: string; kind: keyof DefaultPalettes }[] }[] = [];
            for (const { layer } of current()) {
                const channels = Object.entries(layer.encode ?? {}).flatMap(([channel, binding]) => {
                    const kind =
                        binding === undefined || channelDescriptor(channel)?.accepts !== "color"
                            ? null
                            : paletteKindOf(binding);
                    if (kind === null || !("by" in binding) || palettes[kind] === undefined) {
                        return [];
                    }

                    // A binding still on the palette a default wrote took it, whichever default
                    // that was: one whose reapply failed is stale until a call lands it.
                    const took =
                        binding.palette === undefined
                            ? palettes[kind] !== previous[kind]
                            : binding.palette !== palettes[kind] &&
                              defaulted.get(`${layer.id}/${channel}`) === binding.palette;
                    return took ? [{ channel, kind }] : [];
                });
                if (channels.length > 0) {
                    stale.push({ layer, channels });
                }
            }

            paletteState.defaultPalettes = { ...previous, ...palettes };

            if (stale.length === 0) {
                return Promise.resolve();
            }

            if (options.reapply !== true) {
                GraphtyLogger.getLogger(["graphty", "style"]).warn(
                    "setDefaultPalettes: layers that took the previous default palette keep it; pass reapply",
                    { layerIds: stale.map(({ layer }) => layer.id) },
                );
                return Promise.resolve();
            }

            // A layer counts as having taken the new default only once its update lands, so a
            // failed one still reads as stale to the next call.
            return Promise.all(
                stale.map(async ({ layer, channels }) => {
                    const encode: Record<string, Binding> = { ...(layer.encode as Record<string, Binding>) };
                    for (const { channel, kind } of channels) {
                        encode[channel] = { ...encode[channel], palette: paletteState.defaultPalettes[kind] };
                    }

                    // Read before the update is awaited: a later call may change the defaults meanwhile.
                    const written = channels.map(
                        ({ channel, kind }) => [channel, paletteState.defaultPalettes[kind]] as const,
                    );
                    await api.update(layer.id, { encode });
                    for (const [channel, palette] of written) {
                        if (palette !== undefined) {
                            defaulted.set(`${layer.id}/${channel}`, palette);
                        }
                    }
                }),
            ).then(() => undefined);
        },

        toDocument(): StyleDocument {
            const mine = current();
            const layers = mine.map((entry) => withResolvedPalettes(specOf(entry.layer), entry.layer.id));
            const carried = carriedFor(layers, scales.carried);
            // The project's shaders travel with its look, verbatim, beside the palettes. A write
            // that names a catalog shader copies it into the project, so this is every shader used.
            const shaders = [...dispatcher.state.shaders].map(([id, entry]) => Object.freeze({ id, text: entry.text }));
            // Every id a layer, an encode key or the background names must be one the document
            // carries. One that is not is an element bug, reported rather than written silently.
            const background = dispatcher.state.config.get("background") as { shader?: { id?: unknown } } | undefined;
            const named = shaderIdsIn(layers);
            if (typeof background?.shader?.id === "string") {
                named.add(background.shader.id);
            }

            const problems = [...named]
                .filter((id) => !dispatcher.state.shaders.has(id))
                .map((id): ShaderProblem => Object.freeze({ code: "shader.not-saved", params: { id } }));
            // Rows name layers by place; each layer's id travels beside it in `ids`.
            const tree = documentRows(rowsOf(current()), (key) => mine.findIndex((entry) => entry.layer.id === key));

            return Object.freeze({
                version: DOCUMENT_VERSION,
                layers: Object.freeze(layers),
                defaultLookInLayers: true,
                ids: Object.freeze(mine.map((entry) => entry.layer.id)),
                // Every palette and label look a layer names, built-ins included, so a later build
                // that no longer ships one, or ships it changed, paints what this one did.
                ...(carried.palettes.length === 0 ? {} : { palettes: Object.freeze(carried.palettes) }),
                ...(carried.labelLooks.length === 0 ? {} : { labelLooks: Object.freeze(carried.labelLooks) }),
                ...(shaders.length === 0 ? {} : { shaders: Object.freeze(shaders) }),
                // Every font the project holds, with its bytes: the reader uploaded it into it.
                ...(dispatcher.state.fonts.size === 0
                    ? {}
                    : { fonts: Object.freeze([...dispatcher.state.fonts.values()]) }),
                ...(tree === undefined ? {} : { tree }),
                ...(palettesOf(current()).length === 0 ? {} : { savedPalettes: palettesOf(current()) }),
                ...(problems.length === 0 ? {} : { problems: Object.freeze(problems) }),
            });
        },

        toFile(): StyleFileDocument {
            // A style file is a look to share, not this session's work: its layers get new ids where it opens.
            const { ids: _ids, ...document } = api.toDocument();
            return Object.freeze({ kind: "graphty-style", ...document });
        },
    };

    PAINTING.set(api, painting);
    EDITS_PAINTED.set(api, () => settledThrough(false));
    return api;
}

/** Each API's {@link editsPainted} wait, by the API that owns it. */
const EDITS_PAINTED = new WeakMap<SessionStylesApi, () => Promise<void>>();

/**
 * Settles once the repaint of every edit written so far has run. Unlike `settled()` it does not
 * wait for the runs queued: a run still going (a long layout, a run waiting on the reader) would
 * hold back whatever waits for the next drawn edit until it ends.
 * @param api - A stack {@link createStylesApi} built.
 * @returns Settles as above; `settled()` for an API built elsewhere.
 */
export function editsPainted(api: SessionStylesApi): Promise<void> {
    return EDITS_PAINTED.get(api)?.() ?? api.settled();
}
/** Work the legend's reading of what a layer selects among the drawn elements did, for tests to count. */
export const drawnCounters = {
    /** Walks of the drawn elements through one layer's selector. */
    walks: 0,
    /** Walks of the drawn elements for the categories a legend block's layer shows. */
    shownWalks: 0,
};

/** Each stack's {@link paintingOf} view, by the API that owns it. */
const PAINTING = new WeakMap<SessionStylesApi, (stack: readonly CompiledLayer[]) => readonly CompiledLayer[]>();

/**
 * A stack as it paints: a hidden row's layers, and the element's base layers while the Everything
 * row holds the base look, read as disabled. What every repaint of the stack must be handed; the
 * raw stack paints a hidden layer.
 * @param api - A stack {@link createStylesApi} built.
 * @param stack - A stack of that API's project state (a lane's `rendered` or `target`).
 * @returns The stack as it paints.
 */
export function paintingOf(api: SessionStylesApi, stack: readonly CompiledLayer[]): readonly CompiledLayer[] {
    return PAINTING.get(api)?.(stack) ?? stack;
}

/** What a document's shaders do: run, wait for approval, or draw nothing. */
type ShaderTrustMode = "run" | "hold" | "refuse";

/** What a session's shaders tell its style stack about trust; see {@link setShaderTrust}. */
interface ShaderTrust {
    /** The trust a document gets when its call names none. */
    readonly mode: () => ShaderTrustMode;
    /**
     * Whether a document's entry may run without asking, by its content hash as the project stores it.
     * A refusing call leaves out the settings' `untrusted: "run"`.
     */
    readonly trusted: (id: string, text: string, refusing?: boolean) => boolean;
    /** Whether a document's entry reads as a shader under its id; one that does not is never written. */
    readonly readable: (id: string, text: string) => boolean;
    /** Approve documents' entries for this session. */
    readonly trust: (entries: readonly { readonly id: string; readonly text: string }[]) => void;
    /** Hold documents' entries a call refused, until the reader approves one, whatever the settings. */
    readonly refuse: (entries: readonly { readonly id: string; readonly text: string }[]) => void;
}

/** Each stack's shader trust, by the API that owns it. */
const SHADER_TRUST = new WeakMap<SessionStylesApi, ShaderTrust>();

/**
 * Tell a style stack how its session trusts shader text, so a document it applies reports which
 * shaders it holds.
 * @param api - The stack.
 * @param trust - The session's trust.
 */
export function setShaderTrust(api: SessionStylesApi, trust: ShaderTrust): void {
    SHADER_TRUST.set(api, trust);
}
