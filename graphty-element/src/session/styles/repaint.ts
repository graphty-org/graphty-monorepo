/**
 * @file The repaint: the one pass that turns a stack of layers into what each element is painted,
 * held to a budget that is measured rather than asserted in prose.
 *
 * THE BUDGET IS THE DESIGN. A single-layer edit on 50,000 nodes completes in under 16 ms of
 * main-thread work -- one frame -- and `test/session/styles/repaint.bench.test.ts` fails if it
 * does not. That number exists because the sentence "a repaint is an O(n) pass" was already in
 * the element, above three loops that were not.
 *
 * THE FOUR MECHANISMS THAT MAKE IT REACHABLE, and where each one lives:
 *
 * 1. ONLY AN EXPRESSION REACHES AN EVALUATOR. The selector was compiled when the layer was added
 *    (`./predicate`), so what runs here is a closure: a column presence test, a set membership
 *    test, or no call at all for `{match:"everything"}`. Nothing is parsed per element, ever.
 * 2. A RUN-BOUND LAYER ITERATES THE RUN'S MEASURED COLUMN. {@link RepaintSources.measured} hands
 *    back the dense indices a column holds a value for, and a layer whose selector is
 *    `{match:"has", path}` walks those instead of the element list. A run that measured 300 nodes
 *    of 50,000 visits 300, not 50,000, and the elements the run never measured are not consulted.
 * 3. AN EDIT REPAINTS A DIRTY SET, NOT THE GRAPH. The elements the edited layer matches, unioned
 *    with those its previous version matched AND those its previous version was last applied to.
 *    A layer that matches nothing repaints nothing, and an edit to a layer over 300 elements
 *    repaints 300 elements whatever the graph's size. The "applied to" half is not redundant:
 *    removing a run deletes its result column before its layers are removed, so by then a
 *    `{match:"has"}` selector over that column matches nothing, and marking by the selector alone
 *    left the run's paint on screen after the run had gone. One byte per element per layer
 *    records it -- membership, not values, which is why it is cheap where a per-layer history of
 *    what was painted (below) is not.
 * 4. THE REPRESENTATION IS COLUMNAR. A resolved style is a 23-key object, and building one per
 *    element costs about 47 ms at 50,000 nodes on its own. So one is built only where a caller
 *    asks about ONE element -- {@link RepaintEngine.styleOf} -- and the pass itself merges one
 *    column per channel, allocating a column the first time something writes to it and never for
 *    a channel nothing paints.
 *
 * WHEN THE LAYERS BELOW THE EDIT ARE SKIPPED, AND WHEN THEY ARE NOT. The design also asks that
 * only the layers at or above the edit be visited, and that holds exactly when a layer is ADDED ON TOP of
 * elements the stack has already painted: their columns already hold what the layers beneath
 * painted, so the new layer is simply applied over them and nothing below it runs.
 *
 * Every other edit -- an update, a removal, a move, an add in the middle of the stack -- repaints
 * its dirty elements from the BOTTOM. Undoing the paint of a layer that has been changed or taken
 * away needs the value the layers beneath it painted, and an element keeps no per-layer history
 * to read that out of; keeping one means a merged snapshot per layer, 23 columns times the stack
 * depth, to save a walk over a set that is already small. The ELEMENT bound, which is the one
 * that decides the budget, is honored exactly in every case: an element outside the dirty set is
 * never visited by any layer.
 *
 * STYLE IDENTITY IS A HASH, NOT A SCAN. See `./intern`. Color and opacity are per-instance GPU
 * state and do not key a source mesh, so a viridis ramp over 50,000 nodes still needs one mesh.
 *
 * NOTHING HERE THROWS PER ELEMENT. A binding that cannot be prepared -- a palette with fewer
 * colors than the encoding has groups, a scale nobody registered -- disables its layer for the
 * pass and is reported through {@link RepaintEngine.problems}. One layer the session cannot paint
 * must not cost every other layer its paint, which is exactly what `calculatedStyle` did.
 *
 * Nothing here reaches Babylon.js, Lit or the DOM.
 */

import type { DataChannel, PieData } from "../../catalog/data-lists";
import { LABEL_STYLE_DEFAULTS } from "../../catalog/label-style";
import type { ShaderUse } from "../../catalog/shaders";
import type { Binding, Channel, CombineMode, GraphtyErrorCode, LabelStyle, LayerId, Path } from "../../catalog/types";
import { isGraphtyError } from "../../errors";
import { nextTask } from "../nextTask";
import { isNotePath } from "../notes/paths";
import { resolvePalette, withLabelLook } from "./carried";
import {
    asColorValue,
    type ChannelDescriptor,
    channelDescriptor,
    type ChannelValues,
    EFFECT_OFF,
    type LabelFieldName,
    labelFieldOf,
    labelPatchOf,
    mergeChannelValue,
    parseLabelFieldAddress,
    parseListItemAddress,
    parseShaderParamAddress,
    placeOfUse,
} from "./channels";
import { dataBindings, type DataGraph, isDataChannel, prepareData } from "./dataLists";
import { overflowHalf, prepareBinding, type PreparedBinding } from "./encoding";
import { createStyleInterner, meshChannelsFor, type StyleInterner } from "./intern";
import type {
    CompiledLayer,
    LayerEdit,
    LayerRepaint,
    RepaintContext,
    RepaintReason,
    RepaintReport,
    RepaintRequest,
} from "./Layer";
import { columnsFor, type ElementColumns, type SelectorSource, type SelectorTarget } from "./predicate";
import { createScaleRegistry, type ScaleRegistry } from "./scales";

// ---------------------------------------------------------------------------------------------
// What a repaint produces
// ---------------------------------------------------------------------------------------------

/**
 * Everything one element is painted, as one object.
 *
 * MATERIALIZED ONE ELEMENT AT A TIME, NEVER IN A LOOP. Building this for every element is what
 * the design's columnar rule forbids: it is 46.7 ms at 50,000 nodes for an answer the
 * repaint already holds in its columns. It exists for the two callers that genuinely ask about a
 * single element -- "why is this node red" and an element inspector.
 *
 * A channel that nothing painted is ABSENT rather than set to a default. The element keeps
 * whatever the renderer draws for a channel no layer wrote, and "not painted" is a different fact
 * from "painted the default", which is the distinction an algorithm's suggested styles depend on.
 */
export type ResolvedStyle = Readonly<Partial<ChannelValues>>;

/** A style that paints nothing, which is what an element no layer matched is left with. */
const EMPTY_STYLE: ResolvedStyle = Object.freeze({});

/**
 * One layer that could not be painted, and why.
 *
 * Reported rather than thrown: a layer whose palette is too small for its groups is a layer to
 * disable with a reason, and taking the whole repaint down with it would leave every other layer
 * unpainted for a fault none of them have.
 */
export interface RepaintProblem {
    /** The layer that could not be painted. */
    readonly layerId: LayerId;
    /** The machine-readable reason. */
    readonly code: GraphtyErrorCode;
    /** What is wrong, in a sentence. */
    readonly message: string;
}

// ---------------------------------------------------------------------------------------------
// What a repaint reads
// ---------------------------------------------------------------------------------------------

/** Everything the pass needs from the session it paints. */
export interface RepaintSources {
    /**
     * How many nodes the session holds.
     *
     * Read at the start of every pass rather than captured, because the graph moves and a pass
     * bounded by a stale count would paint rows that are gone and skip rows that arrived.
     * @returns The node count.
     */
    nodeCount(): number;
    /**
     * How many edges the session holds.
     * @returns The edge count.
     */
    edgeCount(): number;
    /** What the session can answer about one element, which is what the selectors were compiled against. */
    readonly elements: SelectorSource;
    /**
     * The dense indices that carry a value for one column, when the session can enumerate them.
     *
     * THIS IS RULE 3 OF THE COST CONTRACT, and it is the difference between a run-bound layer
     * costing its run's element count and costing the graph's. Absent, or absent for a particular
     * path, the pass falls back to walking every element and asking the compiled selector, which
     * is correct and merely slower.
     *
     * The indices must be within the current element count and must not repeat.
     * @param path - The column path, such as `results.louvain.group`.
     * @param target - Whether the asking layer paints nodes or edges.
     * @returns The indices, or undefined when this session cannot enumerate that column.
     */
    readonly measured?: (path: Path, target: SelectorTarget) => ArrayLike<number> | undefined;
    /**
     * The elements a binding's automatic scale reads: what the filters show while the session reads
     * the working graph (design/working-graph 2), so a hidden element moves no domain, category or
     * rank. Absent, or null, reads every element.
     * @param target - Nodes or edges.
     * @returns One byte per element, 1 for shown, or null for every element.
     */
    readonly shown?: (target: "node" | "edge") => Uint8Array | null;
    /** The scales a binding may name. Absent builds a registry holding the built-ins. */
    readonly scales?: ScaleRegistry;
    /**
     * Whether an element no enabled layer paints anything on is drawn hidden (`visible: false`),
     * read at the start of every pass. The project setting `hideUnpainted` turns it on, so hiding
     * the Everything row hides what no other layer paints. Absent is off.
     * @returns True to hide what nothing paints.
     */
    readonly hideUnpainted?: () => boolean;
    /**
     * The elements drawn hidden (`visible: false`) whatever the layers paint: the nodes
     * `session.hidden` holds and the edges touching them. Read after the layers in every pass.
     * @param target - Nodes or edges.
     * @returns One byte per element, 1 to hide, or null while none is.
     */
    readonly hidden?: (target: "node" | "edge") => Uint8Array | null;
    /**
     * Whether a pass may fill the mesh keys of a dirty set in one go when every mesh-keying
     * channel is absent or the same over it, interning one sequence instead of one per element.
     * Read at the start of every interning; absent is off. The element turns it on, on every render
     * path (design/rendering/cosmos-gap.md, G6); the keys come out the same either way, so this is
     * a cost switch and nothing else.
     * @returns True to allow the fill.
     */
    readonly uniformFill?: () => boolean;
    /**
     * The clock a pass's slices are timed on. Absent is `performance.now()`; a test that drives
     * the session's clock itself hands it in, so how often a pass yields depends on that clock and
     * not on how busy the machine is.
     * @returns Milliseconds.
     */
    readonly now?: () => number;
    /**
     * Called once per layer and code when a pass finds a layer that paints nothing, so a host
     * can publish it. Absent says nothing; `problems()` still holds it.
     * @param problem - The layer and why.
     */
    readonly onProblem?: (problem: RepaintProblem) => void;
    /**
     * Every column one kind of element carries (data columns and finished runs' fields), which a data
     * spec's pattern entries match. Absent, a pattern matches nothing.
     * @param target - Nodes or edges.
     * @returns The paths.
     */
    readonly columns?: (target: SelectorTarget) => readonly Path[];
    /**
     * A column's plain name, which names a data spec's parts. Absent, a part is named by its path's last name.
     * @param path - The path.
     * @param target - Nodes or edges.
     * @returns The name, or undefined.
     */
    readonly plainName?: (path: Path, target: SelectorTarget) => string | undefined;
    /**
     * The structure a data spec's Graph values walk (edges, neighbors, members), read once per preparation; the
     * pass adds the edge values. Absent, every Graph value is missing.
     * @returns The structure, or null.
     */
    readonly dataGraph?: () => Omit<DataGraph, "edgeValue"> | null;
}

/**
 * What the last pass painted, as a renderer reads it.
 *
 * READS AND A FIRST DRAW, AND NOTHING THAT EDITS. A renderer asks what one element is painted,
 * which source mesh it belongs to and which elements the last pass touched; it paints the whole
 * graph only at a boundary no edit describes. Nothing in this module talks to a renderer, and
 * binding one to these columns is a separate step.
 */
export interface ElementPaint {
    /**
     * Paint every element from the whole stack.
     *
     * The FIRST DRAW and the dataset boundary, which no edit describes: `LayerRepaint` is handed
     * what one edit changed, and "everything changed, because the graph did" is not an edit. A
     * renderer binding to a session calls this once and then lets the edits keep it up to date.
     * @param stack - The stack to paint from, bottom first.
     * @param context - The signal to stop on and the progress channel.
     * @returns How much was painted.
     */
    repaintAll(stack: readonly CompiledLayer[], context: RepaintContext): Promise<RepaintReport>;
    /**
     * Everything one element is painted.
     * @param target - Whether it is a node or an edge.
     * @param index - Its dense index.
     * @returns The style, holding only the channels something painted.
     */
    styleOf(target: SelectorTarget, index: number): ResolvedStyle;
    /**
     * Whether one element's words in a text channel are drawn as plain text, every character as
     * written, never as label markup: true where they came from a `store.graphty.notes.*` binding
     * (design/notes 6.3).
     * @param target - Whether it is a node or an edge.
     * @param index - Its dense index.
     * @param channel - A text channel, such as `node.label`.
     * @returns True when the words are plain text.
     */
    plainText(target: SelectorTarget, index: number, channel: Channel): boolean;
    /**
     * Which source mesh one element is drawn from.
     * @param target - Whether it is a node or an edge.
     * @param index - Its dense index.
     * @returns The key. Zero is the mesh of an element no mesh-keying channel was written for.
     */
    meshKeyOf(target: SelectorTarget, index: number): number;
    /**
     * What one source mesh key stands for.
     * @param target - Whose key space it belongs to.
     * @param key - The key.
     * @returns The mesh-keying channels of that style, or undefined when the key is not one.
     */
    meshStyleOf(target: SelectorTarget, key: number): ResolvedStyle | undefined;
    /**
     * How many distinct source meshes one kind of element needs.
     *
     * This is the number a structural hash exists to keep small: it must follow the distinct
     * SHAPES and SIZES in the picture, never the element count, and a color encoding must not
     * move it. A mesh no element is drawn from any more is not counted: its key is released and
     * never handed out again.
     * @param target - Nodes or edges.
     * @returns The count, which is at least one.
     */
    meshCount(target: SelectorTarget): number;
    /**
     * The elements the last pass repainted.
     *
     * THE HALF OF RULE 3 A RENDERER NEEDS. The pass bounds its own work by the dirty set, but a
     * renderer has its own work to do per element -- a mesh to rebuild, a buffer to write -- and
     * a renderer that walked the graph to find out what moved would put the cost back that this
     * whole file exists to take away. So the set is readable, and an edit over 300 elements costs
     * the renderer 300 elements whatever the graph's size.
     *
     * VALID ONLY UNTIL THE NEXT PASS. It is a view onto the pass's own scratch array, not a copy:
     * the next `repaint` or `repaintAll` overwrites it. A caller that keeps it past the end of the
     * announcement it arrived with is reading somebody else's dirty set. Which is why a renderer
     * reads it from {@link ElementPaint.onPainted} rather than after its own `await`; see there.
     * @param target - Nodes or edges.
     * @returns The dense indices, in the order they were marked.
     */
    lastPainted(target: SelectorTarget): ArrayLike<number>;
    /**
     * Whether the last pass was asked for with `rowsOnly`. Read as {@link ElementPaint.lastPainted} is.
     * @returns True when what it painted is all that changed.
     */
    lastPaintRowsOnly(): boolean;
    /**
     * Be told what a pass painted, at the end of that pass and before any other can begin.
     *
     * THE ONLY SAFE MOMENT TO READ {@link ElementPaint.lastPainted}, and reading it anywhere else
     * is what stranded a whole graph on its bootstrap appearance. The dirty set is one scratch
     * array per element kind, so it belongs to whichever pass is running; a caller that awaited a
     * pass and then read the set was reading it one or more turns of the event loop later, and by
     * then a pass that had begun in between had reset it. Measured on the Kruskal story: a load's
     * whole-graph pass, the pass a finished run asks for, and the pass that applies the run's own
     * layer all reported the same nineteen edges and no nodes at all, so the twenty nodes the
     * first pass painted never reached a mesh and every one of them kept the appearance the
     * element gives a node it has not styled yet.
     *
     * Announced rather than polled, so the set a listener sees is the set the pass that just
     * ended actually painted. Listeners run synchronously, in the order they subscribed, at the
     * end of the pass and before it resolves; a listener that throws ends that pass, and must
     * therefore not throw.
     * @param listener - Called once per finished pass.
     * @returns A function that stops the notifications.
     */
    onPainted(listener: () => void): () => void;
    /**
     * Whether a pass has been asked for and has not finished yet.
     *
     * A pass YIELDS TO THE EVENT LOOP and waits behind the pass in front of it, so between the
     * edit that asks for it and the announcement that ends it there are frames -- as many as the
     * machine is slow. Nothing is in {@link ElementPaint.lastPainted} for those frames, and a
     * renderer that asked only whether paint was waiting to be drawn would call the picture
     * finished, and frame the camera on it, while a node's new size was still on its way.
     * @returns True from the moment a pass is requested until it has announced what it painted.
     */
    painting(): boolean;
    /**
     * The layers the last pass could not paint, and why.
     * @returns The problems, emptied at the start of every pass.
     */
    problems(): readonly RepaintProblem[];
}

/**
 * The pass itself: everything a renderer reads, plus the seam the styles API drives it through.
 *
 * Split from {@link ElementPaint} so that what the renderer is handed is exactly what it reads.
 * `repaint` belongs to the styles API and `invalidate` to the session that owns the data; a
 * renderer holding either could repaint behind the stack's back, and the stack would go on
 * describing a picture that had moved.
 */
export interface RepaintEngine extends ElementPaint {
    /** What `createStylesApi` takes as its `repaint`. */
    readonly repaint: LayerRepaint;
    /**
     * Resolve once every pass asked for so far has finished, painted or failed. What
     * `styles.settled()` waits on for the passes nobody awaits: a selection or pointer change
     * asks for one and returns, and the pass yields to the event loop when a slice runs out.
     * @returns A promise that never rejects.
     */
    idle(): Promise<void>;
    /**
     * What one layer was last painted FROM.
     *
     * THE READ THAT MAKES A LEGEND HONEST. `styles.legend()` tells a reader what the picture
     * means and `styles.explain()` tells them why one element looks the way it does, and both
     * are only trustworthy if they read the same object the paint came from. A second set of
     * bindings prepared for the purpose would walk every bound column again -- milliseconds per
     * continuous binding at fifty thousand values -- to produce an answer that could disagree
     * with what is on screen. It would also be WRONG rather than merely slow: a domain is
     * settled against the element count the pass last sized its stores to, so preparing outside
     * a pass invents a domain from a count of zero before the first draw. So the pass keeps what
     * it prepared and publishes it here, and this read never prepares anything.
     *
     * Deliberately NOT on {@link ElementPaint}: a renderer draws from the resolved columns and
     * has no business reading a scale's domain.
     *
     * KEYED BY THE COMPILED LAYER, NOT BY ITS ID, and the difference is a false legend. An id is
     * minted as a slug of the layer's name plus the lowest free number, and "free" is worked out
     * from the layers the stack holds NOW -- so removing a layer puts its id back in circulation
     * and the next layer of the same name takes it. An index keyed by id would hand the new
     * layer the removed one's bindings, and a legend block would name one layer while reporting
     * another layer's channel, domain and palette. An object cannot be recycled that way.
     *
     * The list is in the order the pass applies them, fixed values first and rules second, and
     * every binding names the channel it paints.
     * @param entry - The compiled layer, as `styles.compiled()` holds it.
     * @returns Its prepared bindings. Empty for a layer that paints nothing, for one the pass
     *   could not prepare at all, and for one that has never been painted.
     */
    encoding(entry: CompiledLayer): readonly PreparedBinding[];
    /**
     * A number that moves whenever what {@link RepaintEngine.encoding} answers for some layer
     * changes: a pass prepared a layer it had not prepared before, or prepared it again. A reader
     * that keeps an answer read from `encoding` keys it on this, because a pass that first paints
     * a kind (the first edges arriving) moves nothing else a reader can see.
     * @returns The revision.
     */
    encodingRevision(): number;
    /**
     * Prepare one layer's bindings now, ahead of the pass that will paint it, and answer what
     * {@link RepaintEngine.encoding} then answers. The pass that follows reuses them.
     *
     * For a layer that has never been painted: until its pass, `encoding` answers nothing, and
     * every reading of the stack would read it as painting nothing and be read again once the pass
     * lands (issue #11770). Nor does a pass under way: preparing reads columns and fills only the
     * engine's cache, never what the pass is painting, and on 50,000 nodes the panel reads between
     * the slices of the pass a run's result starts, before its layer's own pass (issue #11798).
     * Declined -- answering `encoding` unchanged -- while the stores are not sized to the elements
     * there are now (a domain settled against the wrong count would be invented, then reused by
     * the pass).
     * @param entry - The compiled layer, as `styles.compiled()` holds it.
     * @param before - Called just before preparing outside a pass, once the engine has agreed to;
     *     a pass under way has already brought the engine up to the current data.
     * @returns Its prepared bindings.
     */
    prepare(entry: CompiledLayer, before?: () => void): readonly PreparedBinding[];
    /**
     * Forget every prepared binding.
     *
     * A binding's domain, its percentile clamp and its category list are properties of the COLUMN
     * it was prepared against, worked out once and then never read again. When the data behind
     * that column moves -- a run publishes, a dataset loads -- they describe the previous data,
     * and the next pass has to work them out again.
     *
     * It does NOT empty {@link RepaintEngine.encoding}. Those are two different questions: what
     * the next pass must work out again, and what the last pass actually painted from. The
     * second stays true after the data moves, because the pixels that pass produced are still on
     * screen until something repaints them -- and there are ordinary paths where nothing does. A
     * run announces its end before the auto-apply policy is consulted, and the policy declines a
     * re-run because it keeps its id and already has its layers; a batch never consults the
     * policy at all. Emptying the read here would blank the legend and empty every explanation
     * over a graph that is visibly, correctly painted.
     */
    invalidate(): void;
    /**
     * Forget which elements each layer was applied to, because the dense indices now name
     * different elements.
     *
     * A DATASET BOUNDARY, and only that. The record is kept by index, so across a new snapshot
     * index 1 is somebody else, and revisiting "what the old layer painted" would repaint the new
     * elements that happen to sit at the old indices -- the whole new graph, for a layer that
     * painted the whole old one. A run publishing does not renumber anything and must not call
     * this: the record is what lets a removed run's layer take its paint back.
     */
    renumbered(): void;
    /**
     * Repaint named elements from the whole stack, because what a layer matches moved without the
     * layer changing: a `{match:"member"}` layer whose set was redefined repaints exactly the
     * elements that entered or left it (design/sets 11).
     *
     * Indices at or past the element count are skipped, and repeats are painted once.
     * @param stack - The stack to paint from, bottom first.
     * @param dirty - The dense indices to repaint, per kind of element.
     * @param context - The signal to stop on and the progress channel.
     * @returns How much was painted.
     */
    repaintElements(
        stack: readonly CompiledLayer[],
        dirty: ElementIndices,
        context: RepaintContext,
    ): Promise<RepaintReport>;
    /**
     * Carry what each element shows to the index a renumbering freeze moved it to, then paint the
     * elements nothing was carried to, and the named ones, from the whole stack.
     *
     * What a removal from the middle of the rows costs the picture: the elements after it move
     * down, and moving their paint is a copy per column rather than every layer evaluated over
     * every element again. The record of what each layer was applied to moves with them, so a
     * layer can still take its paint back.
     *
     * A layer that encodes is settled against the rows as they stand first, and when any of them
     * settles differently (a domain, a list of categories, a set of cut points) every element is
     * painted, because the same value now paints differently. Beyond that, an element's paint
     * must depend on no other element unless the caller names it in `dirty`.
     * @param stack - The stack to paint from, bottom first.
     * @param moved - The freeze's remaps, old index to new, or null for a kind it did not renumber.
     * @param kept - How many elements of each kind, from index zero up, were painted before it.
     * @param kept.node - Nodes.
     * @param kept.edge - Edges.
     * @param dirty - Further indices to repaint, in the new index space.
     * @param context - The signal to stop on and the progress channel.
     * @param still - Whether `moved` still describes the rows, asked once the pass has its turn:
     *     when the rows moved again while it waited, it repaints every element instead.
     * @returns How much was painted.
     */
    repaintMoved(
        stack: readonly CompiledLayer[],
        moved: ElementRemaps,
        kept: { readonly node: number; readonly edge: number },
        dirty: ElementIndices,
        context: RepaintContext,
        still: () => boolean,
    ): Promise<RepaintReport>;
}

/**
 * Everything a layer's paint closures took from the whole column, as one comparable string: two
 * preparations with the same facts paint the same value the same. A template's `|count` and
 * `|rank` read the column too and are not here, so the caller keeps those off a narrowed pass.
 * @param layer - The prepared layer.
 * @returns The facts.
 */
function settledFacts(layer: PreparedLayer): string {
    return JSON.stringify(
        layer.channels.map(({ binding }) => [
            binding.domain,
            binding.categories,
            binding.lumped,
            binding.steps,
            binding.groups,
            binding.palette,
            binding.range,
        ]),
    );
}

/** A renumbering per kind of element: old index to new, INVALID_INDEX for one dropped. */
export interface ElementRemaps {
    /** The node remap, or null when nodes kept their indices. */
    readonly node: ArrayLike<number> | null;
    /** The edge remap, or null when edges kept their indices. */
    readonly edge: ArrayLike<number> | null;
}

/** Dense indices per kind of element. */
export interface ElementIndices {
    /** Node indices. */
    readonly node: ArrayLike<number>;
    /** Edge indices. */
    readonly edge: ArrayLike<number>;
}

// ---------------------------------------------------------------------------------------------
// The columns
// ---------------------------------------------------------------------------------------------

/** How many elements one slice of a pass covers before the clock is consulted. */
const CHUNK = 4096;

/** What {@link RepaintEngine.encoding} answers for a layer nothing was prepared for. */
const NO_PREPARED_BINDINGS: readonly PreparedBinding[] = Object.freeze([]);

/** An element a layer's preparation did not read, so its paint reads it itself. */
const UNREAD = Symbol("unread");

/** How long the pass may hold the thread before it hands it back, in milliseconds. */
const SLICE_MS = 8;

/**
 * The share of the time the thread was away that the next slice may take, when that is more than
 * {@link SLICE_MS}. A slice hands the thread back so frames keep drawing, and a frame that takes
 * 4 s (50,000 nodes on software rendering) then gave the pass 8 ms in every 4 s: a repaint of 300 ms
 * of work took two and a half minutes to reach the screen (#5816). The same quarter as a repaint's
 * share of a slow frame (`STYLE_FRAME_SHARE` in UpdateManager.ts).
 */
const SLICE_SHARE = 0.25;

/**
 * How long the thread has to be away before the next slice takes as long as it was away.
 *
 * The renderer's rule for a slow frame (`SLOW_FRAME_MS` in UpdateManager.ts), here for the pass
 * that feeds it. A quarter share keeps frames short only while the pass is what makes them long;
 * behind a running layout's 250-450 ms frames on 50,000 nodes it spread a repaint of about 120 ms
 * over three of them, and the new color reached the screen about 1.9 s after Enter (#10322).
 * Past this, a slice takes the time the thread was away, so a frame at most doubles and the pass
 * ends in one or two of them.
 */
const SLOW_AWAY_MS = 100;

/**
 * How long a pass's next slice may hold the thread.
 * @param awayMs - How long the thread was away after the last slice handed it back.
 * @returns The slice, in milliseconds: {@link SLICE_MS} on a page that answers at once, a share of
 *     a longer absence, and a slow absence's own length.
 */
export function sliceAfter(awayMs: number): number {
    if (awayMs >= SLOW_AWAY_MS) {
        return awayMs;
    }

    return Math.max(SLICE_MS, awayMs * SLICE_SHARE);
}

/** Rows a store holds before its first growth. */
const INITIAL_CAPACITY = 1024;

/** The byte a switch column carries where nothing painted it. */
const FLAG_ABSENT = 0;

/** The byte a switch column carries where something painted it off. */
const FLAG_FALSE = 1;

/** The byte a switch column carries where something painted it on. */
const FLAG_TRUE = 2;

/**
 * The generation counter is reset before it can overflow a signed 32-bit stamp, because a wrapped
 * generation would mark every element of the previous pass as already dirty in this one.
 */
const MAX_GENERATION = 0x7f_ff_ff_fe;

/** One channel's values, in the shape that channel's kind of value packs into. */
type ChannelColumn =
    | { readonly channel: Channel; readonly kind: "number"; values: Float64Array }
    | { readonly channel: Channel; readonly kind: "flag"; values: Uint8Array }
    | {
          readonly channel: Channel;
          readonly kind: "ref";
          values: unknown[];
          /**
           * For a text channel, 1 where the words came from a `store.graphty.notes.*` binding and are
           * drawn as plain text, never as label markup (design/notes 6.3); null for any other
           * channel.
           */
          plainText: Uint8Array | null;
      }
    | { readonly channel: Channel; readonly kind: "merge"; values: unknown[] };

/**
 * Which column shape a channel's values pack into.
 *
 * Numbers and switches go into typed arrays, so a column of 50,000 sizes is 400 KB of contiguous
 * memory with no per-element object in it. Everything else -- a color, a word from a closed
 * list, a label, a label style -- is held by reference, which costs nothing extra because the
 * encoding hands back a bounded set of shared values rather than a new one per element. A label
 * style is held by reference too, but merged with what the layers beneath painted: see
 * {@link writeColumn}.
 * @param channel - The channel.
 * @returns The shape its column takes.
 */
function kindFor(channel: Channel): ChannelColumn["kind"] {
    const accepts = channelDescriptor(channel)?.accepts;

    if (accepts === "number") {
        return "number";
    }

    // A list merges too: a list item's address changes one item of what the layers beneath resolve.
    if (
        accepts === "labelStyle" ||
        accepts === "shaderUses" ||
        accepts === "labelEntries" ||
        channelDescriptor(channel)?.listOf !== undefined
    ) {
        return "merge";
    }

    return accepts === "boolean" ? "flag" : "ref";
}

/**
 * Turn one label field's painted values into one-field label styles, one object per distinct
 * value, so a column of fifty thousand sizes holds a bounded set of shared styles rather than an
 * object per element.
 * @param field - The label style field.
 * @returns The conversion.
 */
function labelPatcher(field: LabelFieldName): (painted: unknown) => unknown {
    const made = new Map<unknown, LabelStyle>();

    return (painted) => {
        const key = typeof painted === "object" && painted !== null && "hex" in painted ? painted.hex : painted;
        let patch = made.get(key);

        if (patch === undefined) {
            patch = labelPatchOf(field, painted);
            made.set(key, patch);
        }

        return patch;
    };
}

/**
 * Build an empty column.
 * @param channel - The channel it holds.
 * @param capacity - How many rows it must hold.
 * @returns The column, painted nowhere.
 */
function makeColumn(channel: Channel, capacity: number): ChannelColumn {
    const kind = kindFor(channel);

    if (kind === "number") {
        // NaN is "nothing painted this": no real channel value is NaN, and a separate presence
        // byte would double the reads in the hottest loop in the file.
        return { channel, kind, values: new Float64Array(capacity).fill(Number.NaN) };
    }

    if (kind === "flag") {
        return { channel, kind, values: new Uint8Array(capacity) };
    }

    if (kind === "ref") {
        const plainText = channelDescriptor(channel)?.accepts === "text" ? new Uint8Array(capacity) : null;
        return { channel, kind, values: new Array<unknown>(capacity), plainText };
    }

    return { channel, kind, values: new Array<unknown>(capacity) };
}

/**
 * Grow a column in place, keeping what it already holds.
 *
 * The column OBJECT is kept and only its array replaced, because a prepared layer holds a
 * reference to the column it writes and would otherwise go on writing into the old array.
 * @param column - The column to grow.
 * @param capacity - The new row count.
 */
function growColumn(column: ChannelColumn, capacity: number): void {
    if (column.kind === "number") {
        const grown = new Float64Array(capacity).fill(Number.NaN);
        grown.set(column.values);
        column.values = grown;

        return;
    }

    if (column.kind === "flag") {
        const grown = new Uint8Array(capacity);
        grown.set(column.values);
        column.values = grown;

        return;
    }

    if (column.kind === "ref" && column.plainText !== null) {
        const grown = new Uint8Array(capacity);
        grown.set(column.plainText);
        column.plainText = grown;
    }

    column.values.length = capacity;
}

/**
 * An empty column of the same channel and kind, at a new capacity.
 * @param column - The column.
 * @param capacity - The row count.
 * @returns The arrays, painted nowhere.
 */
function emptyLike(column: ChannelColumn, capacity: number): ChannelColumn {
    return makeColumn(column.channel, capacity);
}

/**
 * Move one column's values to the rows a renumbering moved them to, in place on the column
 * object, which prepared layers hold.
 * @param column - The column.
 * @param sourceOf - For each new row, the old row it came from, or -1.
 * @param capacity - The new row count.
 */
function moveColumn(column: ChannelColumn, sourceOf: Int32Array, capacity: number): void {
    const next = emptyLike(column, capacity);
    for (let row = 0; row < sourceOf.length; row++) {
        const from = sourceOf[row];
        if (from >= 0) {
            next.values[row] = column.values[from];
            if (next.kind === "ref" && column.kind === "ref" && next.plainText !== null && column.plainText !== null) {
                next.plainText[row] = column.plainText[from];
            }
        }
    }

    column.values = next.values;
    if (column.kind === "ref" && next.kind === "ref") {
        column.plainText = next.plainText;
    }
}

/**
 * The rows from one to another.
 * @param from - The first.
 * @param to - One past the last.
 * @returns They, ascending.
 */
function rowsBetween(from: number, to: number): number[] {
    const rows: number[] = [];
    for (let row = from; row < to; row++) {
        rows.push(row);
    }

    return rows;
}

/**
 * The rows an order-keeping removal drops below `carried`, ascending: each kept row moves down to the next free
 * row, in order. Null when the remap moves rows any other way.
 * @param remap - Old index to new; an index at or past `count` is dropped.
 * @param carried - How many rows, from zero, the remap reaches.
 * @param count - The new row count.
 * @returns The dropped rows, or null.
 */
function droppedRows(remap: ArrayLike<number>, carried: number, count: number): number[] | null {
    const dropped: number[] = [];
    let next = 0;
    for (let from = 0; from < carried; from++) {
        const to = remap[from];
        if (to >= count) {
            dropped.push(from);
        } else if (to === next) {
            next++;
        } else {
            return null;
        }
    }

    return dropped;
}

/**
 * Close up an array in place over an order-keeping removal: the rows between the dropped ones move down in runs,
 * and what the move frees, up to `used`, is written with the empty value.
 * @param values - The array: typed, or a plain one.
 * @param dropped - The dropped rows, ascending, all below `carried`.
 * @param carried - How many rows, from zero, are kept or dropped; those from it on are dropped too.
 * @param used - How many rows held values before.
 * @param empty - The value of a row nothing painted.
 */
function closeUp(
    values: Float64Array | Uint8Array | unknown[],
    dropped: readonly number[],
    carried: number,
    used: number,
    empty: unknown,
): void {
    if (Array.isArray(values)) {
        // A plain array's own `splice` moves its rows natively, where its `copyWithin` visits each one; the length
        // it gives back reads as holes, which are rows nothing painted.
        const { length } = values;
        values.splice(carried, Math.max(0, used - carried));
        for (let at = dropped.length - 1; at >= 0; at--) {
            values.splice(dropped[at], 1);
        }

        values.length = length;
        return;
    }

    let to = dropped.length === 0 ? carried : dropped[0];
    for (let at = 0; at < dropped.length; at++) {
        const from = dropped[at] + 1;
        const end = at + 1 < dropped.length ? dropped[at + 1] : carried;
        if (end > from) {
            values.copyWithin(to, from, end);
            to += end - from;
        }
    }

    if (used > to) {
        values.fill(empty as number, to, used);
    }
}

/**
 * Close up one column in place over an order-keeping removal ({@link closeUp}), keeping the column object,
 * which prepared layers hold, and its arrays: no array of the graph's length is made again.
 * @param column - The column.
 * @param dropped - The dropped rows, ascending.
 * @param carried - How many rows the remap reaches.
 * @param used - How many rows held values before.
 */
function closeUpColumn(column: ChannelColumn, dropped: readonly number[], carried: number, used: number): void {
    if (column.kind === "number") {
        closeUp(column.values, dropped, carried, used, Number.NaN);
    } else if (column.kind === "flag") {
        closeUp(column.values, dropped, carried, used, FLAG_ABSENT);
    } else {
        closeUp(column.values, dropped, carried, used, undefined);
        if (column.kind === "ref" && column.plainText !== null) {
            closeUp(column.plainText, dropped, carried, used, 0);
        }
    }
}

/**
 * What one column holds for one element.
 * @param column - The column.
 * @param index - The element's dense index.
 * @returns The value, or undefined where nothing painted it.
 */
function readColumn(column: ChannelColumn, index: number): unknown {
    if (column.kind === "number") {
        const value = column.values[index];

        return Number.isNaN(value) ? undefined : value;
    }

    if (column.kind === "flag") {
        const value = column.values[index];

        if (value === FLAG_ABSENT) {
            return undefined;
        }

        return value === FLAG_TRUE;
    }

    return column.values[index];
}

/**
 * For a label style channel, the step that paints a named look as if the layer wrote its fields,
 * beneath the layer's own, resolving the look against what an opened file carried first.
 * @param channel - The channel.
 * @param scales - The session's registry.
 * @returns The step, or null for any other channel.
 */
function lookFiller(channel: string, scales: ScaleRegistry): ((painted: unknown) => unknown) | null {
    if (!channel.endsWith("Style")) {
        return null;
    }

    return (painted) =>
        typeof painted === "object" && painted !== null ? withLabelLook(painted, scales.carried) : painted;
}

/** Each dirty element's mesh-keying values as they stood before a pass, by channel and then by dirty position. */
interface MeshValues {
    readonly columns: ReadonlyMap<ChannelColumn, readonly unknown[]>;
    /** By dirty position, 1 when the element's key was interned from those values (see `TargetStore.unkeyed`). */
    readonly settled: Uint8Array;
}

/**
 * Read each dirty element's mesh-keying values before a pass paints over them.
 * @param store - The store.
 * @returns The values of every mesh-keying column that exists, by dirty position.
 */
function meshValuesOf(store: TargetStore): MeshValues {
    const values = new Map<ChannelColumn, unknown[]>();
    for (const channel of meshChannelsFor(store.target)) {
        const column = store.columns.get(channel);
        if (column !== undefined) {
            const read = new Array<unknown>(store.dirtyCount);
            for (let at = 0; at < store.dirtyCount; at++) {
                read[at] = readColumn(column, store.dirty[at]);
            }

            values.set(column, read);
        }
    }

    const settled = new Uint8Array(store.dirtyCount);
    for (let at = 0; at < store.dirtyCount; at++) {
        settled[at] = store.unkeyed[store.dirty[at]] === 0 ? 1 : 0;
    }

    return { columns: values, settled };
}

/**
 * Whether a pass left every mesh-keying value of one element as it was, so the key it holds still names its mesh.
 * A value compared by identity: an object built again with equal fields counts as changed, and is interned.
 *
 * Key zero is the style with nothing painted (`makeStore` interns it first), so an element holding it is kept only
 * while it still has nothing painted. One holding it with values is one whose row was given up and taken again, whose
 * columns still hold the old element's values: interned.
 * @param before - The values before the pass.
 * @param columns - The mesh-keying columns now, by channel.
 * @param written - The positions in `columns` that exist.
 * @param at - The element's dirty position.
 * @param index - Its dense index.
 * @param held - The key it holds.
 * @returns True when nothing changed.
 */
function meshValuesKept(
    before: MeshValues,
    columns: readonly (ChannelColumn | null)[],
    written: readonly number[],
    at: number,
    index: number,
    held: number,
): boolean {
    if (before.settled[at] !== 1) {
        return false;
    }

    for (const which of written) {
        const column = columns[which] as ChannelColumn;
        const was = before.columns.get(column);
        const value = readColumn(column, index);
        if ((held === 0 && value !== undefined) || !Object.is(value, was === undefined ? undefined : was[at])) {
            return false;
        }
    }

    return true;
}

/**
 * Paint one element in one column.
 * @param column - The column.
 * @param index - The element's dense index.
 * @param value - What the layer painted, already checked against the channel by the encoding.
 * @param plainText - Whether text it painted is drawn as plain text.
 */
function writeColumn(column: ChannelColumn, index: number, value: unknown, plainText: boolean): void {
    if (column.kind === "number") {
        column.values[index] = typeof value === "number" ? value : Number.NaN;

        return;
    }

    if (column.kind === "flag") {
        column.values[index] = value === true ? FLAG_TRUE : FLAG_FALSE;

        return;
    }

    // A label style is a bag of fields, and each field takes the value of the highest layer that
    // wrote it; a shader parameter map and an effects map merge by id and then by field the same
    // way. `mergeChannelValue` is the one rule, shared with `explain()`. A label field channel
    // (`node.labelSize`) arrives here as a one-field label style in this same column. A named look
    // was filled in beneath the layer's own fields before it got here (`lookFiller`).
    if (column.kind === "merge") {
        if (typeof value !== "object" || value === null) {
            column.values[index] = value;

            return;
        }

        column.values[index] = mergeChannelValue(column.channel, column.values[index], value);

        return;
    }

    if (column.kind === "ref" && column.plainText !== null) {
        column.plainText[index] = plainText ? 1 : 0;
    }

    column.values[index] = value;
}

/**
 * Take one element's value out of one column, so the layers can paint it again from nothing.
 * @param column - The column.
 * @param index - The element's dense index.
 */
function clearColumn(column: ChannelColumn, index: number): void {
    if (column.kind === "number") {
        column.values[index] = Number.NaN;

        return;
    }

    if (column.kind === "flag") {
        column.values[index] = FLAG_ABSENT;

        return;
    }

    if (column.kind === "ref" && column.plainText !== null) {
        column.plainText[index] = 0;
    }

    column.values[index] = undefined;
}

/**
 * Push one element's value for one mesh-keying channel into the interner.
 *
 * Absent is pushed for a channel with no column and for an element nothing painted. A value
 * announces its own kind and therefore its own length, so a sequence decodes one way only however
 * many tokens each channel contributed -- see NUMBER_TOKEN in `./intern`.
 *
 * A COLOR IS ITS FOUR COMPONENTS, AND LEAVING IT OUT WAS A SILENT DEFECT. A resolved color
 * arrives here as a `ColorValue` object, so until this branch existed it fell past the
 * three `typeof` tests and was pushed as ABSENT: every color folded into the key as "nothing
 * painted this", which made every color equal to every other color and to no color at all.
 * The two channels that suffered were `edge.arrowHeadColor` and `edge.arrowTailColor` -- the only
 * colors whose role is `mesh` -- and the symptom was exact: a cap was drawn in the right color
 * on the first paint, because the first paint builds every mesh anyway, and a color written to a
 * graph already on screen changed nothing at all, because the key it should have changed could
 * not see it. Writing a cap SIZE afterwards rebuilt the cap and the color appeared, which is how
 * the resolved value was shown to have been right the whole time.
 *
 * THE COMPONENTS RATHER THAN THE HEX STRING, because {@link StyleInterner.pushText} mints a token
 * per distinct word into a table that is never emptied. That is the right trade for a word from a
 * closed list -- a node shape, a line pattern -- and the wrong one for a color, where a
 * continuous encoding would put one string per element in it. The components are already parsed
 * and cost nothing to read.
 * @param meshes - The interner mid-sequence.
 * @param column - The channel's column, or null when nothing has ever written that channel.
 * @param index - The element's dense index.
 */
function pushMeshValue(meshes: StyleInterner<ResolvedStyle>, column: ChannelColumn | null, index: number): void {
    if (column === null) {
        meshes.pushAbsent();

        return;
    }

    const value = readColumn(column, index);

    if (typeof value === "number") {
        meshes.pushNumber(value);

        return;
    }

    if (typeof value === "boolean") {
        meshes.pushFlag(value);

        return;
    }

    if (typeof value === "string") {
        meshes.pushText(value);

        return;
    }

    const color = asColorValue(value);

    // An effect written off draws what an unpainted one draws, so it keys the same mesh.
    if (color === null || color.hex === EFFECT_OFF) {
        meshes.pushAbsent();

        return;
    }

    meshes.pushNumber(color.r);
    meshes.pushNumber(color.g);
    meshes.pushNumber(color.b);
    meshes.pushNumber(color.a);
}

/**
 * Whether two values of one mesh-keying channel push the same tokens into the interner.
 *
 * Conservative: a pair it calls different may still key one mesh, which only costs the per-row path.
 * @param a - One value, as {@link readColumn} returns it.
 * @param b - The other.
 * @returns True when they key the same mesh.
 */
function sameMeshValue(a: unknown, b: unknown): boolean {
    if (Object.is(a, b)) {
        return true;
    }

    const first = asColorValue(a);
    const second = asColorValue(b);

    return (
        first !== null &&
        second !== null &&
        // An effect written off pushes absent, never its zero components (see pushMeshValue).
        (first.hex === EFFECT_OFF) === (second.hex === EFFECT_OFF) &&
        first.r === second.r &&
        first.g === second.g &&
        first.b === second.b &&
        first.a === second.a
    );
}

/**
 * Whether every mesh-keying channel is absent or one value over a dirty set, so every element in
 * it is drawn from the same source mesh.
 * @param columns - The mesh-keying channels' columns, null where nothing wrote one.
 * @param dirty - The dense indices.
 * @param count - How many of them are in use; at least one.
 * @returns True when one interned sequence keys them all.
 */
function uniformOver(columns: readonly (ChannelColumn | null)[], dirty: Uint32Array, count: number): boolean {
    return columns.every((column) => {
        if (column === null) {
            return true;
        }

        const first = readColumn(column, dirty[0]);

        for (let at = 1; at < count; at++) {
            if (!sameMeshValue(first, readColumn(column, dirty[at]))) {
                return false;
            }
        }

        return true;
    });
}

// ---------------------------------------------------------------------------------------------
// What one kind of element holds
// ---------------------------------------------------------------------------------------------

/** Everything the pass keeps about one kind of element. */
interface TargetStore {
    /** Whether it holds nodes or edges. */
    readonly target: SelectorTarget;
    /** What the session can answer about one of them. */
    readonly elements: ElementColumns;
    /** The distinct source meshes this kind of element needs. */
    readonly meshes: StyleInterner<ResolvedStyle>;
    /** One column per channel something has painted, allocated on first write. */
    readonly columns: Map<Channel, ChannelColumn>;
    /** How many rows every array here holds. */
    capacity: number;
    /** How many of those rows are elements that exist. */
    count: number;
    /** Which source mesh each element is drawn from. Doubles, because a key outgrows 32 bits. */
    meshKeys: Float64Array;
    /** The pass that last marked each element dirty, which is how a mark is cleared for free. */
    stamps: Int32Array;
    /** This pass's number. */
    generation: number;
    /** The elements this pass repaints, in the order they were marked. */
    dirty: Uint32Array;
    /** How many of them there are. */
    dirtyCount: number;
    /**
     * Which elements have been through a pass over the WHOLE stack.
     *
     * An element that has not cannot have the layers below an edit skipped over it: its columns
     * hold nothing for them to have painted, so the skip would leave it showing the edited layer
     * and nothing else.
     */
    painted: Uint8Array;
    /** Whether any layer has ever painted a channel that keys a source mesh. */
    meshWritten: boolean;
    /**
     * Which elements a pass painted and did not intern, one byte each: a pass canceled between the two leaves their
     * keys out of step with their values, so whichever pass reaches each of them next interns it whatever it held.
     */
    unkeyed: Uint8Array;
}

/** One channel one layer paints, with everything knowable already worked out. */
interface PreparedChannel {
    /** The column it writes into. */
    readonly column: ChannelColumn;
    /**
     * What a painted value becomes in that column, or null when it is written as painted. A
     * label field's value becomes a one-field label style.
     */
    readonly toColumn: ((painted: unknown) => unknown) | null;
    /** The path it reads, or null when it writes a literal and reads nothing. */
    readonly path: Path | null;
    /** The binding, prepared against the whole column exactly once. */
    readonly binding: PreparedBinding;
    /** Whether it reads a note, whose text is drawn as plain text. */
    readonly plainText: boolean;
    /**
     * How a number it writes meets what lies beneath, or null to write over it. Set only on a
     * number channel whose binding asked for a mode other than replace.
     */
    readonly combine: Combine | null;
    /** Whether it is a template, whose binding reads the element through a function. */
    readonly template: boolean;
    /** The label style field it writes, for a label field channel (`node.labelSize`); null otherwise. */
    readonly labelField: LabelFieldName | null;
}

/** A number channel's combine mode, with what to combine with where nothing beneath painted. */
interface Combine {
    /** Every mode but replace. */
    readonly mode: Exclude<CombineMode, "replace">;
    /** The channel's own default, or the mode's identity when it states none. */
    readonly fallback: number;
    /** The smallest value the channel draws. */
    readonly min: number;
    /** The largest value the channel draws. */
    readonly max: number;
}

/**
 * Combine a number a layer painted with the number beneath it.
 * @param combine - The mode and the channel's bounds.
 * @param beneath - What the column holds, NaN where nothing painted.
 * @param painted - What the layer painted.
 * @returns The value to write, clamped to what the channel draws.
 */
function combined(combine: Combine, beneath: number, painted: number): number {
    const base = Number.isNaN(beneath) ? combine.fallback : beneath;
    let value: number;
    switch (combine.mode) {
        case "multiply":
            value = base * painted;
            break;
        case "add":
            value = base + painted;
            break;
        case "subtract":
            value = base - painted;
            break;
        default:
            // Divide. Dividing by 0 leaves what lies beneath (CombineMode's documented rule).
            value = painted === 0 ? base : base / painted;
            break;
    }

    return Math.min(combine.max, Math.max(combine.min, value));
}

/**
 * A shape painted over a `replace` use: the topmost layer's is drawn, so a `replace` use a lower
 * layer wrote on this element is taken back. A use at any other place stays.
 * @param shaders - The `node.shaders` column.
 * @param index - The element.
 */
function dropReplaceUnderShape(shaders: ChannelColumn, index: number): void {
    const uses = readColumn(shaders, index);
    if (
        shaders.kind === "merge" &&
        Array.isArray(uses) &&
        (uses as readonly ShaderUse[]).some((use) => placeOfUse(use) === "replace")
    ) {
        shaders.values[index] = (uses as readonly ShaderUse[]).filter((use) => placeOfUse(use) !== "replace");
    }
}

/**
 * The combine a binding asks for, ready for the pass.
 * @param descriptor - The channel.
 * @param binding - The binding.
 * @returns The combine, or null for a plain write.
 */
function combineOf(descriptor: ChannelDescriptor, binding: Binding): Combine | null {
    const mode = "combine" in binding ? binding.combine : undefined;

    if (descriptor.accepts !== "number" || mode === undefined || mode === "replace") {
        return null;
    }

    const identity = mode === "multiply" || mode === "divide" ? 1 : 0;

    return {
        mode,
        fallback: typeof descriptor.default === "number" ? descriptor.default : identity,
        min: descriptor.min ?? Number.NEGATIVE_INFINITY,
        max: descriptor.max ?? Number.POSITIVE_INFINITY,
    };
}

/**
 * Write what one channel painted on one element into its column, combined with what is beneath
 * when the channel combines numbers.
 * @param channel - The channel.
 * @param index - The element.
 * @param painted - What the channel painted (never undefined).
 */
function writeChannel(channel: PreparedChannel, index: number, painted: unknown): void {
    const { column, combine, labelField } = channel;
    if (combine !== null && column.kind === "number" && typeof painted === "number") {
        column.values[index] = combined(combine, column.values[index], painted);
        return;
    }

    // A label field combines with the same field of the label style beneath, which its column holds: written over
    // it, "label size x 1.5" drew every label 1.5 pixels tall. Where nothing beneath sets the field, it combines
    // with what is drawn then, the field's default.
    if (combine !== null && labelField !== null && typeof painted === "number") {
        const set = (readColumn(column, index) as Record<string, unknown> | undefined)?.[labelField];
        const drawn: unknown = LABEL_STYLE_DEFAULTS[labelField];
        const beneath = typeof set === "number" ? set : drawn;
        const value = combined(combine, typeof beneath === "number" ? beneath : Number.NaN, painted);
        writeColumn(column, index, channel.toColumn === null ? value : channel.toColumn(value), channel.plainText);
        return;
    }

    writeColumn(column, index, channel.toColumn === null ? painted : channel.toColumn(painted), channel.plainText);
}

/** One layer, ready to paint. */
interface PreparedLayer {
    /** What it paints, in the order it will be applied. */
    readonly channels: readonly PreparedChannel[];
    /** Whether any of those channels keys a source mesh. */
    readonly touchesMesh: boolean;
    /** Why it paints nothing at all, or null when it paints. */
    readonly problem: RepaintProblem | null;
}

/**
 * Whether an edit is purely layers ADDED ON TOP of the stack.
 *
 * The one shape of edit whose dirty elements do not have to be merged from the bottom again: the
 * layers beneath the new ones did not move, so what they painted is still what the columns hold,
 * and the new layers go straight over it. Anything else -- an update, a removal, a move, an add
 * in the middle -- can take paint AWAY from an element, and giving that element back what the
 * layers beneath it painted means running them.
 * @param request - What the edit asked for.
 * @returns True when only the layers at or above `fromIndex` have to be applied.
 */
function addedOnTop(request: RepaintRequest): boolean {
    const { edits, stack, fromIndex } = request;

    if (edits.length === 0) {
        return false;
    }

    for (const edit of edits) {
        if (edit.previous !== null || edit.next === null) {
            return false;
        }
    }

    return fromIndex === stack.length - edits.length;
}

/**
 * What the `styles` hook of the derivation lane hands the repaint: the difference between the
 * stack the picture shows and the stack project state holds, whatever moved it -- an edit, an
 * undo, a redo, a rollback, or several of them folded into one pass.
 *
 * A layer is the same layer when it is the same compiled object: an update replaces it, so the
 * old and new objects under one id are an edit from one to the other; a layer only in one of the
 * two stacks was added or removed. A layer kept by identity whose place among the kept layers
 * changed was moved, and is marked with itself on both sides, so the repaint visits the elements
 * it matches.
 * @param previous - The stack the picture shows, bottom first.
 * @param next - The stack to show.
 * @returns The request; no edits when the two stacks are the same.
 */
export function stackChange(previous: readonly CompiledLayer[], next: readonly CompiledLayer[]): RepaintRequest {
    const before = new Map(previous.map((entry) => [entry.layer.id, entry]));
    const after = new Map(next.map((entry) => [entry.layer.id, entry]));
    const edits: LayerEdit[] = [];

    for (const [id, entry] of before) {
        const now = after.get(id);
        if (now !== entry) {
            edits.push({ previous: entry, next: now ?? null });
        }
    }

    for (const [id, entry] of after) {
        if (!before.has(id)) {
            edits.push({ previous: null, next: entry });
        }
    }

    // ponytail: every kept layer whose place among the kept layers changed is marked, not the
    // fewest that explain the reorder; a move repaints a little more than it strictly must.
    const inNext = new Set(next);
    const inPrevious = new Set(previous);
    const keptBefore = previous.filter((entry) => inNext.has(entry));
    const keptAfter = next.filter((entry) => inPrevious.has(entry));
    keptBefore.forEach((entry, index) => {
        if (keptAfter[index] !== entry) {
            edits.push({ previous: entry, next: entry });
        }
    });

    let fromIndex = 0;
    while (fromIndex < next.length && fromIndex < previous.length && next[fromIndex] === previous[fromIndex]) {
        fromIndex++;
    }

    return { reason: reasonOf(edits), edits, stack: next, fromIndex };
}

/**
 * What a set of layer edits amounts to, for the repaint request and the change announcement.
 * @param edits - The edits.
 * @returns The reason.
 */
function reasonOf(edits: readonly LayerEdit[]): RepaintReason {
    if (edits.length > 0 && edits.every((edit) => edit.previous === null)) {
        return "add";
    }

    if (edits.length > 0 && edits.every((edit) => edit.next === null)) {
        return edits.length === 1 ? "remove" : "sweep";
    }

    return edits.length > 0 && edits.every((edit) => edit.previous === edit.next) ? "move" : "update";
}

// ---------------------------------------------------------------------------------------------
// The pass
// ---------------------------------------------------------------------------------------------

/**
 * Build the repaint one session paints through.
 *
 * One per session. The engine holds the painted columns, so two of them over one session would
 * each hold half an answer.
 * @param sources - What the pass reads: the element counts, the value readers, the measured
 *     columns and the scales.
 * @returns The repaint seam and the questions that can be asked of what it painted.
 */
export function createLayerRepaint(sources: RepaintSources): RepaintEngine {
    const scales = sources.scales ?? createScaleRegistry();
    const now = sources.now ?? ((): number => performance.now());

    /**
     * Prepared layers, keyed by the compiled layer they were built from.
     *
     * A compiled layer object is replaced only when that layer is added or updated, so an edit to
     * one layer leaves every other layer's prepared bindings untouched. Without this, every edit
     * would re-walk every bound column -- 3.3 to 4.6 ms per continuous binding at 50,000 values --
     * for layers that did not change.
     */
    let prepared = new WeakMap<CompiledLayer, PreparedLayer>();

    /**
     * What preparing a layer read from each element during the pass under way, by channel and
     * then by element index, so painting that layer reads none of them again (issue #11204).
     *
     * Preparing a bound channel walks its whole column to settle the domain, and painting walked
     * it again element by element: two record reads per element for one restyle, which at 500,000
     * edges was most of an edge label restyle. Only reads taken inside the pass are kept, and each
     * channel's are dropped once its layer is painted, so a value read before a later edit of the
     * data is never painted from. {@link UNREAD} marks an element preparing skipped (a hidden one).
     */
    let passReads: Map<PreparedChannel, unknown[]> | null = null;

    /**
     * What the last pass painted each layer FROM, which is a different fact with a different
     * lifetime.
     *
     * The map above is a CACHE: it answers "can the next pass skip preparing this layer again",
     * and `invalidate` empties it the moment the data behind a domain moves. This one is a
     * RECORD: it answers "what did the paint currently on screen come from", and that stays true
     * until something actually repaints. Conflating them blanks the legend of a picture nobody
     * has changed, because a run ending invalidates and then, on a re-run or a batch, repaints
     * nothing.
     *
     * Written together with the cache, so the two can never describe different bindings, and
     * weak for the same reason the cache is: an entry lives exactly as long as the compiled
     * layer it describes, and a layer dropped from the stack takes its record with it.
     */
    const lastPreparedFrom = new WeakMap<CompiledLayer, PreparedLayer>();
    /** Moves whenever {@link lastPreparedFrom} changes; see {@link RepaintEngine.encodingRevision}. */
    let preparedRevision = 0;

    /**
     * Which elements each layer was applied to, one byte per element.
     *
     * READ WHEN THE LAYER IS TAKEN AWAY OR REPLACED, because by then its selector is no longer a
     * reliable answer to "what did this paint": the data it selected on may have moved or gone.
     * Keyed by the compiled layer for the reason {@link lastPreparedFrom} is, and weak so a layer
     * dropped from the stack takes its record with it.
     *
     * Set by a pass and emptied only by {@link RepaintEngine.renumbered}, so within one index space
     * it can over-report an element the layer stopped matching. That costs a repaint of an
     * element that did not need one, never a wrong picture.
     */
    let appliedTo = new WeakMap<CompiledLayer, Uint8Array>();

    /** The layers the pass in progress could not paint. */
    let problems: RepaintProblem[] = [];
    /**
     * The problems already handed to `onProblem`, by layer and code. `problems()` is internal, so
     * without this a layer the pass refused -- a palette with fewer colors than the groups --
     * would paint nothing and tell no one why.
     */
    const reported = new Set<string>();

    /**
     * The pass that is running, so the next one can wait for it rather than interleave with it.
     *
     * See {@link exclusively} for what interleaving costs.
     */
    let inFlight: Promise<void> = Promise.resolve();

    /** How many passes have been asked for and not finished: the one running and those behind it. */
    let unfinished = 0;
    /** Whether a pass is running now, and so has brought the engine up to the current data; one waiting its turn has not. */
    let passing = false;

    /** Who is told what a pass painted, in the order they asked. */
    const painted = new Set<() => void>();

    /** Whether the pass announcing was asked for with `rowsOnly`. */
    let rowsOnly = false;

    /**
     * Tell everyone what this pass painted, while its dirty set is still its own.
     *
     * A LISTENER MUST NOT THROW, and one that does is not caught here. What subscribes is the
     * half of the element that reads the dirty set and remembers it -- indices into a set -- so a
     * throw would be a defect rather than a condition, and swallowing it would hide the one
     * notification the picture depends on. It ends the pass that was running; the pass behind it
     * still runs, because {@link exclusively} lets a waiter through whether the pass in front of
     * it finished or threw.
     */
    const announcePainted = (): void => {
        for (const listener of painted) {
            listener();
        }
    };

    /**
     * Start a store for one kind of element.
     * @param target - Nodes or edges.
     * @returns The store, holding nothing and knowing the default mesh.
     */
    const makeStore = (target: SelectorTarget): TargetStore => {
        const meshes = createStyleInterner<ResolvedStyle>();
        const meshChannels = meshChannelsFor(target).length;

        // Mint the mesh of an element nothing painted first, so that it is key zero and an
        // element whose mesh-keying channels are all absent needs no interning at all.
        meshes.begin();

        for (let at = 0; at < meshChannels; at++) {
            meshes.pushAbsent();
        }

        meshes.end(() => EMPTY_STYLE);

        return {
            target,
            elements: columnsFor(sources.elements, target),
            meshes,
            columns: new Map<Channel, ChannelColumn>(),
            capacity: INITIAL_CAPACITY,
            count: 0,
            meshKeys: new Float64Array(INITIAL_CAPACITY),
            stamps: new Int32Array(INITIAL_CAPACITY),
            generation: 0,
            dirty: new Uint32Array(INITIAL_CAPACITY),
            dirtyCount: 0,
            painted: new Uint8Array(INITIAL_CAPACITY),
            meshWritten: false,
            unkeyed: new Uint8Array(INITIAL_CAPACITY),
        };
    };

    const stores: Readonly<Record<SelectorTarget, TargetStore>> = {
        node: makeStore("node"),
        edge: makeStore("edge"),
    };

    /**
     * Make room for every element that now exists.
     * @param store - The store to grow.
     * @param count - How many elements of that kind the session holds.
     */
    const ensureCapacity = (store: TargetStore, count: number): void => {
        // An element that is gone is drawn from nothing, so the mesh it was drawn from loses it.
        for (let index = count; index < store.count; index++) {
            if (store.meshKeys[index] !== 0) {
                store.meshes.release(store.meshKeys[index]);
                store.meshKeys[index] = 0;
            }
        }

        store.count = count;

        if (count <= store.capacity) {
            return;
        }

        let { capacity } = store;

        while (capacity < count) {
            capacity *= 2;
        }

        const meshKeys = new Float64Array(capacity);
        meshKeys.set(store.meshKeys);
        const stamps = new Int32Array(capacity);
        stamps.set(store.stamps);
        const painted = new Uint8Array(capacity);
        painted.set(store.painted);
        const unkeyed = new Uint8Array(capacity);
        unkeyed.set(store.unkeyed);

        for (const column of store.columns.values()) {
            growColumn(column, capacity);
        }

        store.capacity = capacity;
        store.meshKeys = meshKeys;
        store.stamps = stamps;
        store.painted = painted;
        store.unkeyed = unkeyed;
        store.dirty = new Uint32Array(capacity);
    };

    /**
     * The column one channel's values go into, allocated the first time anything writes it.
     * @param store - The store it belongs to.
     * @param channel - The channel.
     * @returns The column.
     */
    const columnFor = (store: TargetStore, channel: Channel): ChannelColumn => {
        const existing = store.columns.get(channel);

        if (existing !== undefined) {
            return existing;
        }

        const column = makeColumn(channel, store.capacity);
        store.columns.set(channel, column);

        return column;
    };

    /**
     * Turn a thrown refusal into a problem the pass can carry.
     * @param layerId - The layer that could not be prepared.
     * @param thrown - What was thrown.
     * @returns The problem.
     */
    const problemFrom = (layerId: LayerId, thrown: unknown): RepaintProblem => {
        if (isGraphtyError(thrown)) {
            return { layerId, code: thrown.code, message: thrown.message };
        }

        return {
            layerId,
            code: "E_INTERNAL",
            message: thrown instanceof Error ? thrown.message : String(thrown),
        };
    };

    /**
     * Every value one column holds, walked once, so a binding can settle its domain against it.
     *
     * A column the session can enumerate is read at the indices it names, which is what makes a
     * run's domain a property of what the run measured rather than of the whole graph.
     * @param store - Whose column it is.
     * @param path - The column path.
     * @returns The values and how many elements in the store carry none.
     */
    // What each layer's "index" bindings have numbered so far, kept for the life of the layer.
    const indexOrders = new Map<string, Map<string, number>>();
    const indexOrder = (layerId: LayerId, name: string): Map<string, number> => {
        const key = `${layerId}\u0000${name}`;
        let order = indexOrders.get(key);
        if (order === undefined) {
            order = new Map();
            indexOrders.set(key, order);
        }

        return order;
    };

    const readWholeColumn = (
        store: TargetStore,
        path: Path,
        byIndex?: unknown[],
    ): { values: unknown[]; unmeasured: number } => {
        const measured = sources.measured?.(path, store.target);
        const shown = sources.shown?.(store.target) ?? null;
        const counted = (index: number): boolean => shown === null || shown[index] === 1;

        if (measured !== undefined) {
            const rows = Array.from(measured).filter((index) => counted(index));
            const of =
                shown === null ? store.count : shown.subarray(0, store.count).filter((byte) => byte === 1).length;

            return {
                values: rows.map((index) => store.elements.value(index, path)),
                unmeasured: Math.max(0, of - rows.length),
            };
        }

        const values: unknown[] = [];
        let unmeasured = 0;

        for (let index = 0; index < store.count; index++) {
            if (!counted(index)) {
                continue;
            }

            const value = store.elements.value(index, path);
            values.push(value);
            if (byIndex !== undefined) {
                byIndex[index] = value;
            }

            if (value === undefined || value === null) {
                unmeasured++;
            }
        }

        return { values, unmeasured };
    };

    /**
     * Work out everything one layer can know before it sees an element.
     *
     * The literal values come first and the encoded bindings second, so a layer that writes both
     * to one channel lets the rule win and leaves the literal standing for the elements the rule
     * skips. That is the only reading under which writing both means anything, and it is written
     * down in the layer, so an export explains itself.
     * @param entry - The compiled layer.
     * @returns The prepared layer, or one carrying the reason it cannot be painted.
     */
    const buildPreparedLayer = (entry: CompiledLayer): PreparedLayer => {
        const { layer } = entry;
        const store = stores[layer.target];
        const channels: PreparedChannel[] = [];
        let touchesMesh = false;

        /**
         * Prepare one channel of the layer.
         * @param name - The channel name, as the layer spelled it.
         * @param path - The path it reads, or null for a literal.
         * @param binding - The binding to prepare.
         */
        const add = (name: string, path: Path | null, binding: Binding): void => {
            // A shader parameter's address paints into its shader map.
            // A shader parameter's address paints into its shader map, a list item's into its list.
            const descriptor = channelDescriptor(
                parseShaderParamAddress(name)?.channel ??
                    parseListItemAddress(name)?.channel ??
                    parseLabelFieldAddress(name)?.channel ??
                    name,
            );

            // A channel of the wrong target, a channel the element cannot draw and a name that is
            // not a channel are all refused by the layer check before a layer is accepted. Here
            // they are simply not painted: a repaint is not the place to relitigate a spec.
            if (descriptor?.target !== layer.target || !descriptor.renderable) {
                return;
            }

            const { channel } = descriptor;
            // A run's measured column is read at its own rows, which are not the element indices.
            const byIndex =
                path === null || passReads === null || sources.measured?.(path, store.target) !== undefined
                    ? undefined
                    : new Array<unknown>(store.count).fill(UNREAD);
            const column = path === null ? undefined : readWholeColumn(store, path, byIndex);
            const labelField = labelFieldOf(channel);

            const ready: PreparedChannel = {
                // A label field writes into its label style's column, so the two merge field by
                // field in layer order however the stack mixes them.
                column: columnFor(store, labelField?.into ?? channel),
                toColumn: labelField === undefined ? lookFiller(channel, scales) : labelPatcher(labelField.field),
                path,
                plainText: path !== null && isNotePath(path),
                combine: combineOf(descriptor, binding),
                labelField: labelField?.field ?? null,
                template: "template" in binding,
                binding: prepareBinding({
                    channel: name as Channel,
                    binding,
                    scales,
                    order: indexOrder(layer.id, name),
                    columnOf: (read) => readWholeColumn(store, read).values,
                    ...(column === undefined ? {} : { column: column.values, unmeasured: column.unmeasured }),
                }),
            };
            channels.push(ready);
            if (byIndex !== undefined) {
                passReads?.set(ready, byIndex);
            }

            touchesMesh = touchesMesh || meshChannelsFor(layer.target).includes(channel);
        };

        /**
         * Prepare a data spec: one channel per list it fills, each resolving the node once.
         * @param name - The data channel.
         * @param spec - Its spec.
         */
        const addData = (name: DataChannel, spec: unknown): void => {
            const { test } = entry.selector;
            const data = prepareData(
                name,
                spec as PieData,
                {
                    count: () => store.count,
                    value: (index, path) => store.elements.value(index, path),
                    covers: (index) => test === null || test(index),
                    columns: () => sources.columns?.(layer.target) ?? [],
                    plainName: (path) => sources.plainName?.(path, layer.target),
                    palette: (id) => resolvePalette(scales.carried, id),
                    graph: () => {
                        const structure = sources.dataGraph?.() ?? null;
                        return structure === null
                            ? null
                            : { ...structure, edgeValue: (edge, path) => stores.edge.elements.value(edge, path) };
                    },
                },
                layer.set ?? {},
            );
            for (const binding of dataBindings(data, spec)) {
                channels.push({
                    column: columnFor(store, binding.channel),
                    toColumn: null,
                    path: null,
                    plainText: false,
                    combine: null,
                    labelField: null,
                    template: false,
                    binding,
                });
                touchesMesh = touchesMesh || meshChannelsFor(layer.target).includes(binding.channel);
            }
        };

        /**
         * Prepare one fixed value: a data spec fills its lists, anything else is written as given.
         * @param name - The channel.
         * @param value - The value.
         */
        const addSet = (name: string, value: unknown): void => {
            if (isDataChannel(name)) {
                addData(name, value);
            } else {
                add(name, null, { value } as Binding);
            }
        };

        try {
            for (const [name, value] of Object.entries(layer.set ?? {})) {
                addSet(name, value);
            }

            for (const [name, binding] of Object.entries(layer.encode ?? {})) {
                if (binding !== undefined) {
                    add(name, "by" in binding ? binding.by : null, binding);
                }
            }

            // A color that cycles a second cue past its palette draws that cue too, whether or
            // not the layer stores it: a layer the cue's own binding was never written into
            // (its color binding edited to "shape") must not repeat colors with nothing else
            // to tell the groups apart. A stored binding of the cue's channel wins.
            for (const [name, binding] of Object.entries(layer.encode ?? {})) {
                const half = binding === undefined ? null : overflowHalf(name as Channel, binding);
                if (half !== null && layer.encode?.[half[0]] === undefined) {
                    add(half[0], half[1].by, half[1]);
                }
            }
        } catch (thrown) {
            return { channels: [], touchesMesh: false, problem: problemFrom(layer.id, thrown) };
        }

        return { channels, touchesMesh, problem: null };
    };

    /**
     * The prepared form of one layer, built once and kept until the data moves.
     * @param entry - The compiled layer.
     * @returns The prepared layer.
     */
    const prepareLayer = (entry: CompiledLayer): PreparedLayer => {
        const cached = prepared.get(entry);

        if (cached !== undefined) {
            // Written on the cache hit as well as the miss, so the record stays in step with the
            // cache without anybody having to reason about which paths clear which. One map
            // write per layer per pass, against a read that has to be right every time.
            if (lastPreparedFrom.get(entry) !== cached) {
                lastPreparedFrom.set(entry, cached);
                preparedRevision++;
            }

            return cached;
        }

        const built = buildPreparedLayer(entry);
        prepared.set(entry, built);
        lastPreparedFrom.set(entry, built);
        preparedRevision++;

        return built;
    };

    /**
     * What {@link RepaintEngine.encoding} answers.
     * @param entry - The compiled layer.
     * @returns The bindings it was last prepared with.
     */
    const encodingOf = (entry: CompiledLayer): readonly PreparedBinding[] => {
        const layer = lastPreparedFrom.get(entry);

        if (layer === undefined || layer.channels.length === 0) {
            return NO_PREPARED_BINDINGS;
        }

        // Built per call rather than kept, because the pass holds the channel and the reader
        // wants the binding, and a legend is read once a picture rather than once an element.
        return layer.channels.map((channel) => channel.binding);
    };

    /**
     * Where a layer's elements come from: the column its selector names, or every element.
     *
     * `{match:"has"}` and `{match:"top"}` NARROW to their column's measured elements, and that is
     * the design's rule that a run-bound layer iterates the run's measured column rather than a
     * shortcut. An expression is not narrowed even when it reads one column, because
     * ``path == `null` `` is a perfectly good expression that matches exactly the elements the
     * column does NOT hold, and the compiled selector reports which columns it reads without
     * reporting what it asks of them. Narrowing on that would silently paint the wrong set, which
     * is worse than walking the element list at seven nanoseconds an element.
     * @param entry - The compiled layer.
     * @returns The indices to walk, or null for every element.
     */
    const iterationFor = (entry: CompiledLayer): ArrayLike<number> | null => {
        const { selector } = entry;

        // A top selector paints a subset of its column's measured elements, so it narrows too.
        if (selector.match !== "has" && selector.match !== "top") {
            return null;
        }

        const path = selector.paths[0];

        return path === undefined ? null : (sources.measured?.(path, selector.target) ?? null);
    };

    /**
     * Start a pass for one kind of element.
     * @param store - The store.
     */
    const beginPass = (store: TargetStore): void => {
        store.dirtyCount = 0;

        if (store.generation >= MAX_GENERATION) {
            store.stamps = new Int32Array(store.capacity);
            store.generation = 0;
        }

        store.generation++;
    };

    /**
     * Put one element in the dirty set, unless it is already in it.
     * @param store - The store.
     * @param index - The element's dense index.
     */
    const markDirty = (store: TargetStore, index: number): void => {
        if (store.stamps[index] === store.generation) {
            return;
        }

        store.stamps[index] = store.generation;
        store.dirty[store.dirtyCount] = index;
        store.dirtyCount++;
    };

    /**
     * Put everything one layer matches in the dirty set.
     *
     * Called for the layer as it was AND for the layer as it will be, because an element the
     * edited layer no longer matches has to be repainted to lose the paint it had.
     * @param entry - The compiled layer.
     */
    const markLayer = (entry: CompiledLayer): void => {
        const { reading } = sources.elements;
        if (reading === undefined) {
            markLayerNow(entry);
        } else {
            reading(() => {
                markLayerNow(entry);
            });
        }
    };
    /**
     * {@link markLayer}'s walk, the element states its test asks about resolved once for it.
     * @param entry - The compiled layer.
     */
    const markLayerNow = (entry: CompiledLayer): void => {
        const store = stores[entry.layer.target];
        const { test } = entry.selector;
        const indices = iterationFor(entry);

        if (indices === null) {
            for (let index = 0; index < store.count; index++) {
                if (test === null || test(index)) {
                    markDirty(store, index);
                }
            }

            return;
        }

        for (let at = 0; at < indices.length; at++) {
            const index = indices[at];

            if (index < store.count && (test === null || test(index))) {
                markDirty(store, index);
            }
        }
    };

    /**
     * Put everything one layer was applied to in the dirty set, whatever its selector matches now.
     *
     * A walk over one byte per element rather than over the layer's own elements: at fifty
     * thousand nodes that is tens of microseconds, against a frame of sixteen milliseconds.
     * @param entry - The compiled layer, as it was painted.
     */
    const markApplied = (entry: CompiledLayer): void => {
        const covered = appliedTo.get(entry);

        if (covered === undefined) {
            return;
        }

        const store = stores[entry.layer.target];
        const end = Math.min(covered.length, store.count);

        for (let index = 0; index < end; index++) {
            if (covered[index] === 1) {
                markDirty(store, index);
            }
        }
    };

    /**
     * The record of which elements one layer was applied to, sized to the store.
     * @param entry - The compiled layer.
     * @param store - The store it paints.
     * @returns The record.
     */
    const appliedRecord = (entry: CompiledLayer, store: TargetStore): Uint8Array => {
        const existing = appliedTo.get(entry);

        if (existing !== undefined && existing.length >= store.capacity) {
            return existing;
        }

        const grown = new Uint8Array(store.capacity);

        if (existing !== undefined) {
            grown.set(existing);
        }

        appliedTo.set(entry, grown);

        return grown;
    };

    /**
     * Take the dirty elements' values out of every column, so the stack can paint them again.
     * @param store - The store.
     */
    const clearDirty = (store: TargetStore): void => {
        for (const column of store.columns.values()) {
            for (let at = 0; at < store.dirtyCount; at++) {
                clearColumn(column, store.dirty[at]);
            }
        }
    };

    /**
     * How long the passes have held the thread themselves: the time their runs of work took, and
     * never the time other work took between them. A slice's deadline is read on this clock.
     *
     * NOT THE WALL CLOCK. A pass resumes in a microtask, so whatever the input that started it
     * queued runs between its runs -- a React render of 30 ms in the click that selects 5,000
     * nodes -- and on the wall clock that spent the slice: the pass, with under a millisecond of
     * its own work left, waited for a timer behind the next frame and the frame after showed
     * nothing new (issue #10323).
     */
    let ownMs = 0;

    /**
     * Run one stretch of a pass's own work, counted on {@link ownMs}.
     * @param work - The work.
     * @returns What it returns.
     */
    const charged = <T>(work: () => T): T => {
        const from = now();
        try {
            return work();
        } finally {
            ownMs += now() - from;
        }
    };

    /**
     * Give the event loop a turn when this slice has held the thread long enough ({@link ownMs}).
     *
     * A macrotask rather than a microtask, for the reason the visibility pass gives: a microtask
     * lets progress fire while starving the event loop, so the bar moves, the frame never paints
     * and the Cancel button's handler does not run until the work it was meant to stop is done.
     * The next slice grows with how long the thread was away; see {@link SLICE_SHARE}.
     * @param context - The signal to stop on.
     * @param deadline - When this slice runs out, on {@link ownMs}.
     * @returns The next slice's deadline.
     * @throws The signal's reason when the pass has been canceled.
     */
    const breathe = async (context: RepaintContext, deadline: number): Promise<number> => {
        if (ownMs < deadline) {
            return deadline;
        }

        const left = now();
        await nextTask();

        if (context.signal.aborted) {
            throw context.signal.reason as Error; // rethrows the abort signal's reason, as the platform does
        }

        const back = now();
        return ownMs + sliceAfter(back - left);
    };

    /**
     * Paint one layer over the dirty elements it matches.
     * @param store - The store.
     * @param entry - The compiled layer.
     * @param layer - Its prepared form.
     * @param context - The signal to stop on and the progress channel.
     * @param deadline - When this slice runs out.
     * @param reached - Marks each element the layer paints something on, when the pass hides
     *     what nothing paints; null otherwise.
     * @returns The next slice's deadline.
     */
    const paintLayer = async (
        store: TargetStore,
        entry: CompiledLayer,
        layer: PreparedLayer,
        context: RepaintContext,
        deadline: number,
        reached: Uint8Array | null,
    ): Promise<number> => {
        const { test } = entry.selector;
        const narrowed = iterationFor(entry);

        // Walk whichever list is shorter. The measured column bounds the layer by what the run
        // measured; the dirty list bounds it by what this edit touched. Both are correct, and the
        // smaller one is the one worth walking.
        const walk = narrowed !== null && narrowed.length < store.dirtyCount ? narrowed : null;
        const total = walk === null ? store.dirtyCount : walk.length;
        const { channels } = layer;
        const { elements } = store;
        const covered = appliedRecord(entry, store);
        let slice = deadline;
        // A template reads several paths, so it is handed a reader for the element being painted.
        // One reader for the whole pass, pointed at each element in turn, so none is allocated per element.
        let current = 0;
        const readCurrent = (path: Path): unknown => elements.value(current, path);
        // What the layers beneath painted a channel on the element being painted, for a data spec's fills.
        const beneathCurrent = (channel: Channel): unknown => {
            const column = store.columns.get(channel);
            return column === undefined ? undefined : readColumn(column, current);
        };
        // A `replace` use and a shape follow "the topmost layer wins" (see dropReplaceUnderShape).
        const shapes = store.columns.get("node.shape");
        const shaders = store.columns.get("node.shaders");

        // What preparing this layer in this pass already read, by channel position.
        const alreadyRead = channels.map((channel) => passReads?.get(channel));
        /**
         * One element's value for one channel: what preparing the layer read, else read now.
         * @param which - The channel's position.
         * @param index - The element.
         * @param path - The path the channel reads.
         * @returns The value.
         */
        const valueAt = (which: number, index: number, path: Path): unknown => {
            const reads = alreadyRead[which];
            const held = reads !== undefined && index < reads.length ? reads[index] : UNREAD;
            return held === UNREAD ? elements.value(index, path) : held;
        };
        /**
         * Paint one element: every channel of the layer. Built once per layer, not per element.
         * @param index - The element.
         */
        const paintOne = (index: number): void => {
            current = index;
            let shaderHere = false;

            // Indexed rather than `for ... of`, which would allocate an iterator per element
            // for a list whose length was settled when the layer was prepared.
            for (let which = 0; which < channels.length; which++) {
                const channel = channels[which];
                let read: unknown = channel.template ? readCurrent : undefined;
                if (channel.path !== null) {
                    read = valueAt(which, index, channel.path);
                }

                const { binding } = channel;
                const painted =
                    binding.paintAt === undefined ? binding.paint(read) : binding.paintAt(index, beneathCurrent);

                // Undefined means this layer has nothing to say about this element, so what
                // the layers below it painted stands. That is what stops an algorithm
                // painting the elements it never measured.
                if (painted === undefined) {
                    continue;
                }

                if (reached !== null) {
                    reached[index] = 1;
                }

                writeChannel(channel, index, painted);
                if (channel.column === shaders) {
                    shaderHere = true;
                } else if (channel.column === shapes && shaders !== undefined && !shaderHere) {
                    dropReplaceUnderShape(shaders, index);
                }
            }
        };

        /**
         * Paint one run of elements.
         * @param from - The first position to paint.
         * @param to - One past the last.
         */
        const paintSlice = (from: number, to: number): void => {
            for (let at = from; at < to; at++) {
                const index = walk === null ? store.dirty[at] : walk[at];

                // A measured column may name an element this edit is not repainting, and an
                // element outside the dirty set must never be visited: it keeps what it has.
                const outside = walk !== null && (index >= store.count || store.stamps[index] !== store.generation);
                if (!outside && (test === null || test(index))) {
                    covered[index] = 1;
                    paintOne(index);
                }
            }
        };

        // Each run is one synchronous read: the element states its tests ask about resolved once for it.
        const { reading } = sources.elements;
        for (let from = 0; from < total; from += CHUNK) {
            const to = Math.min(from + CHUNK, total);
            charged(() => {
                if (reading === undefined) {
                    paintSlice(from, to);
                } else {
                    reading(() => {
                        paintSlice(from, to);
                    });
                }
            });

            slice = await breathe(context, slice);
        }

        return slice;
    };

    /**
     * Work out which source mesh each dirty element is now drawn from.
     * @param store - The store.
     * @param context - The signal to stop on.
     * @param deadline - When this slice runs out.
     * @param before - Each dirty element's mesh-keying values before this pass painted it, or null to intern them all.
     * @returns The next slice's deadline.
     */
    const internDirty = async (
        store: TargetStore,
        context: RepaintContext,
        deadline: number,
        before: MeshValues | null,
    ): Promise<number> => {
        const channels = meshChannelsFor(store.target);
        const columns = channels.map((channel) => store.columns.get(channel) ?? null);
        // Only the channels something has written can differ from before: the rest are absent on both sides.
        const written = columns.flatMap((column, which) => (column === null ? [] : [which]));
        const { meshes } = store;
        let slice = deadline;

        /**
         * Which element {@link mintStyle} is to read.
         *
         * A field rather than a closed-over parameter so that the factory below is built ONCE
         * for the whole pass. Building it inside the loop would allocate a closure per element
         * for a function that runs only when a style is new -- measured at fifty thousand nodes,
         * that allocation cost more than the interning it was there for.
         */
        let minting = 0;

        /**
         * Build the style behind a source mesh key, which the interner calls only when it mints.
         * @returns The mesh-keying channels of the element at {@link minting}.
         */
        const mintStyle = (): ResolvedStyle => {
            const style: Partial<ChannelValues> = {};
            const bag = style as Record<string, unknown>;

            for (let which = 0; which < columns.length; which++) {
                const column = columns[which];
                const value = column === null ? undefined : readColumn(column, minting);

                if (value !== undefined) {
                    bag[channels[which]] = value;
                }
            }

            return style;
        };

        /**
         * Intern one element's mesh-keying channels.
         * @param index - Its dense index.
         * @returns Its source mesh key.
         */
        const keyOf = (index: number): number => {
            meshes.begin();

            for (let which = 0; which < columns.length; which++) {
                pushMeshValue(meshes, columns[which], index);
            }

            minting = index;

            return meshes.end(mintStyle);
        };

        // THE UNIFORM FILL: when no mesh channel varies over the dirty set, one sequence keys every
        // element in it, so it is interned once and the rest only move their counts.
        const uniform = charged(() =>
            sources.uniformFill?.() === true &&
            store.dirtyCount > 0 &&
            uniformOver(columns, store.dirty, store.dirtyCount)
                ? keyOf(store.dirty[0])
                : undefined,
        );

        /**
         * Intern one run of elements.
         * @param from - The first position.
         * @param to - One past the last.
         */
        const internSlice = (from: number, to: number): void => {
            for (let at = from; at < to; at++) {
                const index = store.dirty[at];
                const held = store.meshKeys[index];
                store.unkeyed[index] = 0;
                // An element whose mesh-keying values this pass left as they were keeps the key they were interned to:
                // a color edit re-keyed every node, most of its repaint at 10,000 nodes (issue #10302).
                if (
                    uniform === undefined &&
                    before !== null &&
                    meshValuesKept(before, columns, written, at, index, held)
                ) {
                    continue;
                }

                const key = uniform ?? keyOf(index);

                // Counted only when an element MOVES to another mesh, so an edit that leaves
                // every mesh where it was -- a color, a label -- costs no bookkeeping at all.
                // Key zero is the default mesh and is never released.
                if (key !== held) {
                    if (key !== 0) {
                        meshes.retain(key);
                    }

                    if (held !== 0) {
                        meshes.release(held);
                    }

                    store.meshKeys[index] = key;
                }
            }
        };

        for (let from = 0; from < store.dirtyCount; from += CHUNK) {
            charged(() => {
                internSlice(from, Math.min(from + CHUNK, store.dirtyCount));
            });
            slice = await breathe(context, slice);
        }

        return slice;
    };

    /**
     * Whether every dirty element has already been through a pass over the whole stack.
     *
     * The precondition for skipping the layers below an edit: what those layers painted has to
     * already be in the columns for the skip to leave the right picture behind.
     * @param store - The store.
     * @returns True when the layers below an edit may be skipped for this dirty set.
     */
    const everyDirtyPainted = (store: TargetStore): boolean => {
        for (let at = 0; at < store.dirtyCount; at++) {
            if (store.painted[store.dirty[at]] !== 1) {
                return false;
            }
        }

        return true;
    };

    /**
     * Prepare one layer, recording (and reporting once) a layer that paints nothing.
     * @param entry - The layer.
     * @returns The prepared layer, or null when it has nothing to paint.
     */
    const paintableLayer = (entry: CompiledLayer): PreparedLayer | null => {
        const layer = prepareLayer(entry);

        if (layer.problem !== null) {
            problems.push(layer.problem);
            const key = `${layer.problem.layerId}\u0000${layer.problem.code}`;
            if (!reported.has(key)) {
                reported.add(key);
                sources.onProblem?.(layer.problem);
            }

            return null;
        }

        return layer.channels.length === 0 ? null : layer;
    };

    /**
     * Hide every dirty element no layer reached, when hiding what nothing paints is on.
     * @param store - The store.
     * @param reached - Which elements a layer painted, or null when hiding is off.
     */
    const hideUnreached = (store: TargetStore, reached: Uint8Array | null): void => {
        if (reached === null) {
            return;
        }

        const channel: Channel = `${store.target}.visible`;
        const column = columnFor(store, channel);
        store.meshWritten = store.meshWritten || meshChannelsFor(store.target).includes(channel);
        for (let at = 0; at < store.dirtyCount; at++) {
            const index = store.dirty[at];
            if (reached[index] === 0) {
                writeColumn(column, index, false, false);
            }
        }
    };

    /**
     * Hide every dirty element the hidden rows name, over whatever the layers painted.
     * @param store - The store.
     */
    const hideHidden = (store: TargetStore): void => {
        const rows = sources.hidden?.(store.target) ?? null;
        if (rows === null) {
            return;
        }

        const channel: Channel = `${store.target}.visible`;
        const column = columnFor(store, channel);
        store.meshWritten = store.meshWritten || meshChannelsFor(store.target).includes(channel);
        for (let at = 0; at < store.dirtyCount; at++) {
            const index = store.dirty[at];
            if (rows[index] === 1) {
                writeColumn(column, index, false, false);
            }
        }
    };

    /**
     * Repaint one kind of element.
     * @param store - The store.
     * @param stack - The stack as it will stand, bottom first.
     * @param context - The signal to stop on and the progress channel.
     * @param deadline - When this slice runs out.
     * @param skipBelow - The lowest layer that has to be applied, or null to apply the whole
     *     stack. Only an add on top of already-painted elements may name one.
     * @returns How many elements were repainted, and the next slice's deadline.
     */
    const paintTarget = async (
        store: TargetStore,
        stack: readonly CompiledLayer[],
        context: RepaintContext,
        deadline: number,
        skipBelow: number | null,
    ): Promise<{ painted: number; deadline: number }> => {
        if (store.dirtyCount === 0) {
            return { painted: 0, deadline };
        }

        // Hiding what nothing paints needs every layer over each dirty element, so it never skips.
        const hide = sources.hideUnpainted?.() === true;
        const reached = hide ? new Uint8Array(store.capacity) : null;
        const from = !hide && skipBelow !== null && everyDirtyPainted(store) ? skipBelow : 0;

        // Clearing is what makes a removal and an update correct, and it is exactly what the
        // add-on-top path does not have to do: nothing below the new layer changed, so what those
        // layers painted is already right where it needs to be.
        const before = charged(() => {
            const kept = store.meshWritten ? meshValuesOf(store) : null;
            for (let at = 0; at < store.dirtyCount; at++) {
                store.unkeyed[store.dirty[at]] = 1;
            }
            if (from === 0) {
                clearDirty(store);
            }

            return kept;
        });

        let slice = deadline;

        for (let at = from; at < stack.length; at++) {
            const entry = stack[at];

            if (entry.layer.target !== store.target || !entry.layer.enabled) {
                continue;
            }

            const layer = paintableLayer(entry);
            if (layer === null) {
                continue;
            }

            store.meshWritten = store.meshWritten || layer.touchesMesh;
            slice = await paintLayer(store, entry, layer, context, slice, reached);
            for (const channel of layer.channels) {
                passReads?.delete(channel);
            }
        }

        charged(() => {
            hideUnreached(store, reached);
            hideHidden(store);
        });

        // Interning is skipped entirely while no layer has ever painted a channel that keys a
        // mesh, which is the ordinary case: a color encoding moves no element to another mesh.
        if (store.meshWritten) {
            slice = await internDirty(store, context, slice, before);
        }

        for (let at = 0; at < store.dirtyCount; at++) {
            store.painted[store.dirty[at]] = 1;
        }

        return { painted: store.dirtyCount, deadline: slice };
    };

    /**
     * Run one pass: work out what is dirty, paint it, and say how much that was.
     * @param stack - The stack to paint from, bottom first.
     * @param context - The signal to stop on and the progress channel.
     * @param mark - Puts the elements this pass repaints into the dirty sets.
     * @param skipBelow - The lowest layer that has to be applied, or null for the whole stack.
     * @returns How much was painted.
     * @throws The signal's reason when the pass is canceled part way through.
     */
    const runPass = async (
        stack: readonly CompiledLayer[],
        context: RepaintContext,
        mark: () => void,
        skipBelow: number | null,
    ): Promise<RepaintReport> => {
        problems = [];

        if (context.signal.aborted) {
            throw context.signal.reason as Error; // rethrows the abort signal's reason, as the platform does
        }

        const { node: nodes, edge: edges } = stores;

        ensureCapacity(nodes, sources.nodeCount());
        ensureCapacity(edges, sources.edgeCount());
        beginPass(nodes);
        beginPass(edges);
        mark();

        const total = nodes.dirtyCount + edges.dirtyCount;
        context.report({ phase: "painting", completed: 0, total });

        const deadline = ownMs + SLICE_MS;
        passReads = new Map();
        let node: Awaited<ReturnType<typeof paintTarget>>;
        let edge: Awaited<ReturnType<typeof paintTarget>>;
        try {
            node = await paintTarget(nodes, stack, context, deadline, skipBelow);
            context.report({ phase: "painting", completed: node.painted, total });
            edge = await paintTarget(edges, stack, context, node.deadline, skipBelow);
            context.report({ phase: "painting", completed: total, total });
        } finally {
            passReads = null;
        }
        rowsOnly = context.rowsOnly === true;
        announcePainted();

        return { nodes: node.painted, edges: edge.painted };
    };

    /**
     * Run one pass at a time, however many callers ask for one at once.
     *
     * THE STORES ARE ONE SET OF MUTABLE ARRAYS AND A PASS OWNS THEM WHILE IT RUNS. Every pass
     * yields to the event loop -- that is what keeps a 50,000 element repaint off the frame
     * budget -- so two passes started from two places do not take turns, they interleave, and
     * the second one's `beginPass` empties the dirty set the first one is still painting from.
     *
     * Not a hypothetical. Three doors into a pass fire within a few milliseconds of each other on
     * an ordinary load: the repaint a data source's load ends with, the repaint a finished run
     * asks for, and the layer that run's own suggestion adds. Measured together on one story, the
     * whole-graph pass reported painting nineteen of the twenty-nine edges it had marked and none
     * of its twenty nodes -- it had been handed the third pass's dirty set halfway through -- and
     * the nodes it was painting kept the appearance the element gives an unstyled node.
     *
     * A waiter runs whether the pass in front of it finished or threw: a canceled edit must not
     * take the pass behind it down, and a pass that never starts is a picture that never arrives.
     * @param body - The pass.
     * @returns What it painted.
     */
    const exclusively = async (body: () => Promise<RepaintReport>): Promise<RepaintReport> => {
        unfinished++;

        const run = async (): Promise<RepaintReport> => {
            passing = true;
            try {
                return await body();
            } finally {
                passing = false;
            }
        };
        const mine = inFlight.then(run, run);

        // Counted down on the chain the next pass waits on, so the caller's promise is `mine`
        // itself. Nothing depends on that any more: a style edit writes the stack when it is
        // dispatched, before any pass is asked for, and passes run in the order they were asked
        // for, so no pass paints a stack older than one already painted. Which microtask a caller
        // resumes on cannot leave a layer unpainted (test/browser/layer-before-load-resume-points).
        const finished = (): void => {
            unfinished--;
        };

        inFlight = mine.then(finished, finished);

        return mine;
    };

    /**
     * Repaint what one edit touched.
     * @param request - What changed, and the stack to paint from.
     * @param context - The signal to stop on and the progress channel.
     * @returns How much was painted.
     * @throws The signal's reason when the edit is canceled part way through.
     */
    const repaint = async (request: RepaintRequest, context: RepaintContext): Promise<RepaintReport> =>
        exclusively(async () =>
            runPass(
                request.stack,
                context,
                () => {
                    for (const edit of request.edits) {
                        // BOTH halves, and that is the whole of the dirty set: an element the
                        // layer no longer matches has to be repainted to LOSE the paint it had,
                        // and one it now matches has to be repainted to gain it.
                        if (edit.previous !== null) {
                            markLayer(edit.previous);
                            markApplied(edit.previous);
                        }

                        if (edit.next !== null) {
                            markLayer(edit.next);
                        }
                    }
                },
                // A pass already handed the stack with the new layers in it has painted them: going
                // over that paint would apply them twice, and a list like `node.shaders` keeps both.
                addedOnTop(request) && !request.stack.slice(request.fromIndex).some((entry) => appliedTo.has(entry))
                    ? request.fromIndex
                    : null,
            ),
        );

    /**
     * Whether a layer that encodes now paints a value differently from what is on screen, read
     * off everything a paint closure takes from the column.
     * @param entry - The layer.
     * @returns True when every element has to be painted again.
     */
    const settledDifferently = (entry: CompiledLayer): boolean => {
        if (entry.layer.encode === undefined || !entry.layer.enabled) {
            return false;
        }

        const before = lastPreparedFrom.get(entry);
        return before === undefined || settledFacts(before) !== settledFacts(prepareLayer(entry));
    };

    /**
     * Carry the record of what each layer was applied to through a renumbering.
     * @param stack - The layers whose records are carried. A hidden layer's stays behind: none of
     *     its paint is on screen to take back, so all a stale record costs is a needless repaint.
     * @param moved - The freeze's remaps.
     */
    const followApplied = (stack: readonly CompiledLayer[], moved: ElementRemaps): void => {
        for (const entry of stack) {
            const remap = moved[entry.layer.target];
            const record = appliedTo.get(entry);
            if (remap === null || record === undefined) {
                continue;
            }

            const store = stores[entry.layer.target];
            const reach = Math.min(record.length, remap.length);
            // An order-keeping removal closes the record up in place, as the columns are.
            const dropped = record.length === store.capacity ? droppedRows(remap, reach, store.count) : null;
            if (dropped !== null) {
                closeUp(record, dropped, reach, record.length, 0);
                continue;
            }

            const carried = new Uint8Array(store.capacity);
            for (let from = 0; from < reach; from++) {
                if (record[from] === 1 && remap[from] < store.count) {
                    carried[remap[from]] = 1;
                }
            }

            appliedTo.set(entry, carried);
        }
    };

    /** Put every element of both kinds in the dirty set. */
    const markEverything = (): void => {
        for (const store of [stores.node, stores.edge]) {
            for (let index = 0; index < store.count; index++) {
                markDirty(store, index);
            }
        }
    };

    /**
     * Carry one kind of element's paint through an order-keeping removal, in place: every array keeps its buffer
     * and its rows close up in runs between the dropped ones, so a removal from a million-element graph allocates
     * nothing of the graph's length (issue #9164).
     * @param store - The store.
     * @param dropped - The rows dropped below `carried`, ascending.
     * @param carried - How many rows the remap reaches; those from it on are dropped.
     * @param count - How many elements there are now.
     * @returns The new indices nothing was carried to.
     */
    const closeUpStore = (store: TargetStore, dropped: readonly number[], carried: number, count: number): number[] => {
        const used = store.count;
        // Gone, or not worth carrying: the mesh each was drawn from loses it.
        const release = (from: number): void => {
            if (store.meshKeys[from] !== 0) {
                store.meshes.release(store.meshKeys[from]);
            }
        };
        for (const from of dropped) {
            release(from);
        }
        for (let from = carried; from < used; from++) {
            release(from);
        }

        closeUp(store.meshKeys, dropped, carried, used, 0);
        closeUp(store.painted, dropped, carried, used, 0);
        closeUp(store.unkeyed, dropped, carried, used, 0);
        for (const column of store.columns.values()) {
            closeUpColumn(column, dropped, carried, used);
        }

        store.count = count;
        store.stamps.fill(0);
        store.dirty.fill(0);
        return rowsBetween(carried - dropped.length, count);
    };

    /**
     * Carry one kind of element's paint through a renumbering.
     * @param store - The store.
     * @param remap - Old index to new; an index at or past the new count is dropped.
     * @param kept - How many elements, from index zero, carry paint worth keeping.
     * @param count - How many elements there are now.
     * @returns The new indices nothing was carried to.
     */
    const follow = (store: TargetStore, remap: ArrayLike<number> | null, kept: number, count: number): number[] => {
        if (remap === null) {
            return rowsBetween(Math.min(kept, count), count);
        }

        let { capacity } = store;
        while (capacity < count) {
            capacity *= 2;
        }

        const carried = Math.min(kept, store.count, remap.length);
        const dropped = capacity === store.capacity ? droppedRows(remap, carried, count) : null;
        if (dropped !== null) {
            return closeUpStore(store, dropped, carried, count);
        }

        const sourceOf = new Int32Array(count).fill(-1);
        const meshKeys = new Float64Array(capacity);
        const painted = new Uint8Array(capacity);
        const unkeyed = new Uint8Array(capacity);
        for (let from = 0; from < store.count; from++) {
            const to = from < carried ? remap[from] : count;
            if (to < count) {
                sourceOf[to] = from;
                meshKeys[to] = store.meshKeys[from];
                painted[to] = store.painted[from];
                unkeyed[to] = store.unkeyed[from];
            } else if (store.meshKeys[from] !== 0) {
                // Gone, or not worth carrying: the mesh it was drawn from loses it.
                store.meshes.release(store.meshKeys[from]);
            }
        }

        for (const column of store.columns.values()) {
            moveColumn(column, sourceOf, capacity);
        }

        store.capacity = capacity;
        store.count = count;
        store.meshKeys = meshKeys;
        store.painted = painted;
        store.unkeyed = unkeyed;
        store.stamps = new Int32Array(capacity);
        store.dirty = new Uint32Array(capacity);
        const holes: number[] = [];
        for (let row = 0; row < count; row++) {
            if (sourceOf[row] < 0) {
                holes.push(row);
            }
        }

        return holes;
    };

    return {
        repaint,

        repaintMoved(
            stack: readonly CompiledLayer[],
            moved: ElementRemaps,
            kept: { readonly node: number; readonly edge: number },
            dirty: ElementIndices,
            context: RepaintContext,
            still: () => boolean,
        ): Promise<RepaintReport> {
            return exclusively(async () => {
                // A pass that paints every element is not one whose rows are all that changed.
                const whole: RepaintContext = {
                    signal: context.signal,
                    report: (progress) => {
                        context.report(progress);
                    },
                };
                if (!still()) {
                    appliedTo = new WeakMap<CompiledLayer, Uint8Array>();
                    return runPass(stack, whole, markEverything, null);
                }

                let everything = false;

                const holes = {
                    node: follow(stores.node, moved.node, kept.node, sources.nodeCount()),
                    edge: follow(stores.edge, moved.edge, kept.edge, sources.edgeCount()),
                };
                followApplied(stack, moved);
                return runPass(
                    stack,
                    {
                        signal: context.signal,
                        report: (progress) => {
                            context.report(progress);
                        },
                        get rowsOnly() {
                            return context.rowsOnly === true && !everything;
                        },
                    },
                    () => {
                        if (stack.some(settledDifferently)) {
                            everything = true;
                            markEverything();
                            return;
                        }

                        for (const store of [stores.node, stores.edge]) {
                            for (const indices of [holes[store.target], dirty[store.target]]) {
                                for (let at = 0; at < indices.length; at++) {
                                    if (indices[at] < store.count) {
                                        markDirty(store, indices[at]);
                                    }
                                }
                            }
                        }
                    },
                    null,
                );
            });
        },

        repaintAll(stack: readonly CompiledLayer[], context: RepaintContext): Promise<RepaintReport> {
            return exclusively(async () => runPass(stack, context, markEverything, null));
        },

        repaintElements(
            stack: readonly CompiledLayer[],
            dirty: ElementIndices,
            context: RepaintContext,
        ): Promise<RepaintReport> {
            return exclusively(async () =>
                runPass(
                    stack,
                    context,
                    () => {
                        for (const store of [stores.node, stores.edge]) {
                            const indices = dirty[store.target];
                            for (let at = 0; at < indices.length; at++) {
                                if (indices[at] < store.count) {
                                    markDirty(store, indices[at]);
                                }
                            }
                        }
                    },
                    null,
                ),
            );
        },

        idle(): Promise<void> {
            return inFlight;
        },

        painting(): boolean {
            return unfinished > 0;
        },

        onPainted(listener: () => void): () => void {
            painted.add(listener);

            return () => {
                painted.delete(listener);
            };
        },

        styleOf(target: SelectorTarget, index: number): ResolvedStyle {
            const store = stores[target];

            if (index < 0 || index >= store.count) {
                return EMPTY_STYLE;
            }

            const style: Partial<ChannelValues> = {};
            const bag = style as Record<string, unknown>;

            for (const [channel, column] of store.columns) {
                const value = readColumn(column, index);

                if (value !== undefined) {
                    bag[channel] = value;
                }
            }

            return style;
        },

        plainText(target: SelectorTarget, index: number, channel: Channel): boolean {
            const column = stores[target].columns.get(channel);

            return column?.kind === "ref" && column.plainText !== null && column.plainText[index] === 1;
        },

        meshKeyOf(target: SelectorTarget, index: number): number {
            const store = stores[target];

            return index >= 0 && index < store.count ? store.meshKeys[index] : 0;
        },

        meshStyleOf(target: SelectorTarget, key: number): ResolvedStyle | undefined {
            return stores[target].meshes.get(key);
        },

        meshCount(target: SelectorTarget): number {
            return stores[target].meshes.size;
        },

        lastPaintRowsOnly(): boolean {
            return rowsOnly;
        },

        lastPainted(target: SelectorTarget): ArrayLike<number> {
            const store = stores[target];

            // A view rather than a copy: the renderer reads it straight through and a copy of
            // fifty thousand indices per edit is exactly the allocation the pass avoids elsewhere.
            return store.dirty.subarray(0, store.dirtyCount);
        },

        problems(): readonly RepaintProblem[] {
            return problems;
        },

        encoding: encodingOf,

        encodingRevision(): number {
            return preparedRevision;
        },

        prepare(entry: CompiledLayer, before?: () => void): readonly PreparedBinding[] {
            const store = stores[entry.layer.target];
            const count = entry.layer.target === "node" ? sources.nodeCount() : sources.edgeCount();
            if (store.count === count) {
                if (!passing) {
                    before?.();
                }
                // What the pass under way read is kept for the layers it paints; this layer reads
                // its own columns.
                const reads = passReads;
                passReads = null;
                try {
                    prepareLayer(entry);
                } finally {
                    passReads = reads;
                }
            }

            return encodingOf(entry);
        },

        invalidate(): void {
            prepared = new WeakMap<CompiledLayer, PreparedLayer>();

            // What every element shows was worked out from the columns these bindings read, so
            // it describes the previous data too. Forgetting that they were painted forces the
            // next edit to merge them from the bottom of the stack again rather than adding a
            // layer on top of a picture that is no longer current.
            stores.node.painted.fill(0);
            stores.edge.painted.fill(0);
        },

        renumbered(): void {
            appliedTo = new WeakMap<CompiledLayer, Uint8Array>();
        },
    };
}
