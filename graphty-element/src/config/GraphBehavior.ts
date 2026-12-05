import { z } from "zod";

import type { Graph } from "../Graph";
import type { Node as GraphNode } from "../Node";
import { NodeSizeSpaces } from "./NodeStyle";

const NodeBehaviorShape = z.strictObject({
    /**
     * Whether dropping a dragged node fixes it where the reader put it.
     *
     * IT STAYS ON BY DEFAULT even though a pin now survives a layout change, a 2D/3D switch
     * and a style template -- which means every node a reader has ever dragged stops being
     * rearranged, with nobody opting in. A drag is a deliberate placement, and an arrangement
     * that silently discards it is the defect this release is fixing, not a feature to
     * preserve.
     *
     * What makes that defensible is that a pin can now be RELEASED: `element.pin`,
     * `element.unpin` and `element.pinnedNodes` are public, so a reader who wants their
     * placements back in the layout has a way to say so. Before those existed, leaving this
     * on would have meant a session that froze one node per drag with no way out.
     */
    pinOnDrag: z.boolean().default(true),

    /**
     * How a node's drawn size follows the camera, for every node whose style sets no
     * `node.sizeSpace` (see `NodeSizeSpaces`).
     *
     * UNSET BY DEFAULT, which is "scene": a 3D view is a perspective, and a nearer node looks
     * bigger, which is what a reader exploring a space expects. "pivot" draws every node as if
     * it stood at the depth of the point the camera turns about, so two drawn sizes compare as
     * the two sizes a style gave them, at any angle; zooming still scales everything, and the
     * 2D view ignores it. "screen" keeps every node one size on screen at any depth and zoom.
     * An XR session draws every node at its scene size.
     */
    sizeSpace: NodeSizeSpaces.optional(),

    /**
     * Whether a node's chart, image, pie, stripes and glyph keep the camera's up-down as the 3D
     * camera orbits, as labels do.
     *
     * OFF BY DEFAULT, which is the mechanism underneath: on a solid node in the 3D view these face
     * the camera's position with their up along the world's Y axis, so a camera that has rolled
     * against that axis -- the element's trackball camera does, after any tilt -- sees them turned
     * clockwise or counter-clockwise. On, they take their up from the camera's, so they read the
     * same way up on screen at any orbit. Flat shapes and the 2D view do not turn them either way.
     * @since 3.72.0
     */
    upright: z.boolean().optional(),
});

/**
 * Read a saved `depthIndependentSize`, which `sizeSpace` replaced: true is `sizeSpace: "pivot"`
 * (unless `sizeSpace` is set too), false is dropped; and drop a saved `outlineWidth`, whose node
 * outline is gone. Old projects, tag attributes and `session.config.set` calls keep their look
 * instead of failing the strict parse.
 * @param value - The node behavior as given.
 * @returns It, without the old keys.
 */
function migrateDepthIndependent(value: z.input<typeof NodeBehaviorShape>): unknown {
    if (typeof value !== "object" || value === null || !("depthIndependentSize" in value || "outlineWidth" in value)) {
        return value;
    }

    const {
        depthIndependentSize,
        outlineWidth: _outlineWidth,
        ...rest
    } = value as {
        depthIndependentSize?: unknown;
        outlineWidth?: unknown;
        sizeSpace?: unknown;
    };
    return depthIndependentSize === true && rest.sizeSpace === undefined ? { ...rest, sizeSpace: "pivot" } : rest;
}

const NodeBehaviorOpts = z.preprocess(migrateDepthIndependent, NodeBehaviorShape).prefault({});

/**
 * Every way node labels can draw their words (`labels.labelText`), as a const array for validation and
 * controls: `"canvas"` each label on its own canvas, `"glyphs"` plain labels from one shared atlas.
 * @since 3.63.0
 */
export const LABEL_TEXT_VALUES = ["canvas", "glyphs"] as const;

/**
 * How node labels draw their words while `labels.labelText` is unset: each label on its own canvas.
 * @since 3.67.0
 */
export const DEFAULT_LABEL_TEXT: (typeof LABEL_TEXT_VALUES)[number] = "canvas";

const LabelBehaviorOpts = z
    .strictObject({
        /**
         * Whether node labels that would be drawn on top of each other are thinned out.
         *
         * OFF BY DEFAULT, so a graph looks the way it always has: every label a style asks for is
         * drawn. On, the element hides a label whose words would overlap a label it keeps, and it
         * keeps a selected node's label first, then the label of the node with more edges. The
         * decision is taken again whenever the camera, the viewport, a label, a node's position or
         * the selection changes, and never on a frame where none of them did.
         */
        declutter: z.boolean().default(false),
        /**
         * Whether a node label moves off the other nodes and the edges it would cover.
         *
         * OFF BY DEFAULT, so a label is drawn where its style puts it. On, the element tries the
         * label's own place first and then the places around its node (above, below, beside, the
         * four corners) and draws it at the first one that covers no other label, node or edge;
         * failing that, at one that covers no label or node. When none of them is clear of other
         * labels and nodes, `declutter` hides the label; with `declutter` off it stays where its
         * style puts it. A label whose style puts it on its node (`location: "center"` or `"inside-*"`), or
         * whose place a layer states (`node.labelLocation`, as a file's styles state a label below its node), is never
         * moved from it; `declutter` may still hide it. Decided again whenever `declutter` is.
         */
        avoidNodesAndEdges: z.boolean().default(false),
        /**
         * The size, in CSS pixels, of the square screen cells label sampling keeps one node label
         * in.
         *
         * UNSET BY DEFAULT, so every label a style asks for is built. Set, the element divides the
         * canvas into cells of this size and, once the view has settled (the camera, the canvas
         * and the node positions held still for a frame), builds the label of one node per cell:
         * a selected node first, then the node with more edges. Every other node label is not
         * built at all, which keeps a graph with a label on every node as fast as one with none;
         * `nodeLabelCounts.hiddenBySampling` counts them. `declutter` then thins the labels that
         * were built.
         */
        sampleCell: z.number().positive().optional(),
        /**
         * How node labels draw their words.
         *
         * UNSET BY DEFAULT, which is "canvas": every label is drawn on its own canvas, as it always was. "glyphs"
         * draws every plain label (words in one style, with no panel, pointer, badge, table, close
         * button, animation or depth fade) from one shared atlas of glyphs in one draw, which keeps
         * thousands of labels cheap to build and draw; its letters are drawn from a distance field,
         * so their edges differ slightly from the canvas's. A label the atlas cannot draw --
         * right-to-left and Indic scripts, emoji, combining marks, a font with ligatures, or a
         * glyph that no longer fits in the atlas -- is drawn on its own canvas, label by label.
         * Applies to labels built after it is set.
         */
        labelText: z.enum(LABEL_TEXT_VALUES).optional(),
    })
    .prefault({});

const CameraBehaviorOpts = z
    .strictObject({
        /**
         * Whether the selection becomes the camera's pivot.
         *
         * OFF BY DEFAULT, so the camera turns about the point it always has. On, selecting one node
         * makes it the pivot, and selecting several makes the plain average of their positions the
         * pivot: the 3D camera glides to look at it and orbits, spins and zooms about it, the 2D view
         * glides to center it, and in VR or AR the reader's turns and scaling happen about it without
         * moving the reader. The pivot follows the selected nodes while they move, and stays where it
         * is when the selection is cleared. A selection made by a right-click or a touch-and-hold
         * (a request for a context menu, including one the page's own `contextmenu` handler makes)
         * leaves the camera where it is, so a menu opened at the pointer stays beside its node.
         */
        pivotOnSelection: z.boolean().default(false),
        /**
         * Which selection changes move the pivot, by who made them: the `cause` of the
         * `selection:changed` event -- `user` (a click or a shift-click on the canvas), `api` (a
         * call such as `session.selection.apply`), `command` (a filter condition whose effect is
         * `select`) and `history` (an undo, a redo or a restore).
         *
         * UNSET BY DEFAULT, so every selection change moves it, as `pivotOnSelection` always has.
         * Set, a change whose cause is not listed leaves the camera where it is, as a pan of the
         * reader's does, until the selection changes again. Only read while `pivotOnSelection` is on.
         */
        pivotOnSelectionCauses: z.array(z.enum(["user", "api", "command", "history"])).optional(),
        /**
         * How fast the 3D camera turns on its own, in radians per second, about the graph's
         * vertical axis.
         *
         * 0 BY DEFAULT, so the camera stays where the reader put it. Above 0 the 3D view turns at
         * that speed every frame, and stops while the reader drags, pinches, holds an arrow key
         * or drags a node, carrying on from wherever they left it. The 2D view and a VR or AR
         * session never turn. A page that honors `prefers-reduced-motion` sets 0 for those
         * readers. The turning does not hold back `graph-frame-stable`: the picture is finished
         * when the layout and the styles are, however the camera moves.
         */
        autoRotate: z.number().min(0).default(0),
        /**
         * How long `autoRotate` waits after the reader last moved the camera -- a press or drag on
         * the canvas, a pinch, a wheel, a camera key, a node drag -- before it turns again, in
         * milliseconds of frames drawn, or "never".
         *
         * 0 BY DEFAULT, so the turning carries on as soon as the reader lets go. A number waits
         * that long once they stop, and every move of theirs starts the wait again. "never" stops
         * the turning at the reader's first move until `autoRotate` or this setting is changed.
         * Only read while `autoRotate` is above 0. The element's own framing (zoom-to-fit, a glide
         * to the pivot) and `setCameraState` are not the reader's moves and never start a wait.
         */
        autoRotateResume: z.union([z.number().min(0), z.literal("never")]).default(0),
        /**
         * Room, in CSS pixels, that framing the graph leaves clear at each edge of the canvas, for
         * a page that draws its own panels over the graph.
         *
         * ALL 0 BY DEFAULT, so the graph is framed in the whole canvas. Set, zoom-to-fit (on a
         * load, a layout change, a 2D/3D switch and `zoomToFit()`) fits the graph inside what is
         * left and centers it there, in 2D and 3D, and the 3D camera keeps that center while it
         * turns and zooms. The canvas still draws everywhere: a node turned or panned into an
         * inset is drawn and can be pointed at. Changing it frames the graph again.
         */
        fitInsets: z
            .strictObject({
                /** CSS pixels left clear at the top edge; 0 by default. */
                top: z.number().min(0).default(0),
                /** CSS pixels left clear at the right edge; 0 by default. */
                right: z.number().min(0).default(0),
                /** CSS pixels left clear at the bottom edge; 0 by default. */
                bottom: z.number().min(0).default(0),
                /** CSS pixels left clear at the left edge; 0 by default. */
                left: z.number().min(0).default(0),
            })
            .prefault({}),
        /**
         * What zoom-to-fit fits into view in 3D.
         *
         * "box" BY DEFAULT: as far out as every corner of the box around the nodes and labels
         * needs, as seen from the front, with the nodes and labels drawn in the middle of the
         * canvas. "turning" fits the nodes and labels themselves at every angle the view turns
         * to about the graph's vertical axis -- as `autoRotate` and a sideways drag turn it -- so
         * a turning graph stays in the frame and is not drawn smaller to make room for the empty
         * corners of its box. 2D always fits the box.
         */
        fitBounds: z.enum(["box", "turning"]).default("box"),
        /**
         * Whether a canvas resize frames the graph again.
         *
         * OFF BY DEFAULT: a resize that lands after the picture was reported final leaves the camera
         * where it is, and only one that lands before it is framed again. On, every resize frames
         * the graph again for the new canvas while the camera is still where the element's own
         * framing or `zoomToFit()` left it, so the picture is the same whenever the resize lands --
         * for a page whose own panels open beside the canvas and shrink it. A camera the reader
         * zoomed, turned or panned, or that was placed with `setCameraState`, is never moved; the
         * next load or layout hands framing back. While a draft drawn with
         * `display(true, { keepCamera: true })` is shown, the box the camera last framed is framed
         * again for the new canvas, without the draft's adds. Nothing happens with `autoFrame` off.
         */
        refitOnResize: z.boolean().default(false),
        /**
         * Whether nodes are hovered while the reader drags the camera (an orbit or a pan started on
         * the canvas, by a mouse button or a touch).
         *
         * ON BY DEFAULT, so a drag hovers every node the pointer crosses, as it always has. Off, a
         * camera drag hovers nothing: the hovered node stays as it was, no tooltip opens and no
         * `node-hover` fires until the drag ends, and then the node under the pointer is hovered at
         * once, without another move. Dragging a node is not a camera drag and is not affected. An
         * edge is never hovered during any drag.
         */
        hoverWhileDragging: z.boolean().default(true),
    })
    .prefault({});

const ExpandBehaviorOpts = z
    .strictObject({
        /**
         * What expands a node from the network source that loaded it.
         *
         * "none" BY DEFAULT, so a click and a double-click do what they always did. Set, the
         * element asks the node's source for its neighborhood and merges it as one undoable step;
         * `fetchNodes` and `fetchEdges`, when a host sets them, still win. A node loaded from a
         * file has nothing to ask, and the expansion fails with E_SOURCE_UNSUPPORTED. Experimental.
         */
        trigger: z.enum(["none", "click", "double-click"]).default("none"),
        /** How many hops. */
        depth: z.number().int().positive().default(1),
        /** Which edges to follow. */
        direction: z.enum(["out", "in", "both"]).default("both"),
        /** At most this many new nodes per expansion; no limit when unset, the source's own default. */
        limit: z.number().int().positive().optional(),
        /** Only these relationship types; every type when unset. */
        relationshipTypes: z.array(z.string()).optional(),
        /** "continue" plays the layout so it places the new nodes; "none" leaves it as it is. */
        layout: z.enum(["continue", "none"]).default("continue"),
    })
    .prefault({});
/** What zoom-to-fit fits into view in 3D: the nodes' box, or the nodes at every turn of the view. */
export type FitBounds = "box" | "turning";

/** Room framing leaves clear at each edge of the canvas, in CSS pixels. */
export interface FitInsets {
    /** CSS pixels left clear at the top edge. */
    readonly top: number;
    /** CSS pixels left clear at the right edge. */
    readonly right: number;
    /** CSS pixels left clear at the bottom edge. */
    readonly bottom: number;
    /** CSS pixels left clear at the left edge. */
    readonly left: number;
}

/** The rendering settings: the fields `setRenderSettings` accepts. */
export const RenderSettingsOpts = z.strictObject({
    /**
     * Whether a frame is drawn only when the picture can have changed.
     *
     * OFF BY DEFAULT, so the element draws every animation frame, as Babylon.js does and as a
     * consumer who changes the Babylon scene directly (through `element.graph.scene`) relies
     * on. On, the element skips a frame once the layout has settled, the styles are painted and
     * the camera is still, and draws again when anything it drives or the reader's input changes
     * the picture. A still graph then costs the page nothing per frame, which on a software GPU
     * is tens to hundreds of milliseconds of every frame. Something added to or removed from the
     * scene from outside the element is drawn; a property changed on something already in it
     * is not seen until something else asks for a frame. Under renderPath "batched", the frames
     * between two landings of a running GPU layout are skipped even while this is off, so such a
     * property change waits for the layout's next landing then.
     */
    onDemand: z.boolean().default(false),
});

const RenderingBehaviorOpts = RenderSettingsOpts.prefault({});

const GraphLayoutOpts = z.strictObject({
    /** The layout engine's id, as the layout catalog names it; "ngraph" by default. */
    type: z.string().default("ngraph"),
    /** Simulation steps run before the first frame is drawn; 0 by default. */
    preSteps: z.number().default(0),
    /** Simulation steps run per frame; 1 by default. */
    stepMultiplier: z.number().default(1),
    /** The move in one round of steps below which the layout has settled and stops; 0 (the default) is off. */
    minDelta: z.number().default(0),
    /** Layout steps between zoom-to-fit updates while the layout runs; at least 1, and 1 by default. */
    zoomStepInterval: z.number().min(1).default(1),

    /**
     * How many iterations of a simulation layout one frame computes.
     *
     * LEFT UNSET ON PURPOSE by default, because the right answer depends on the graph in front of
     * the reader rather than on the host: a simulation resolves it at every load from
     * `stepMultiplier`, raising it fourfold once the graph is large enough that one round trip per
     * iteration costs more than the arithmetic. On a hardware accelerator each frame's batch then ramps up
     * from that count (1, 1, 2, 4, ... up to 128, fewer on a graph of more than 31,250 nodes), so a
     * large graph settles in seconds rather than at one iteration per frame. Setting it here pins
     * the count whatever the size and whatever the hardware.
     *
     * It reaches nothing but a simulation layout -- `forceatlas2`, `spring` and `spring-electrical`
     * -- because no other engine computes in batches.
     */
    iterationsPerStep: z.number().int().positive().optional(),

    /**
     * How many accelerated batches a simulation layout may have in flight at once.
     *
     * Two is one being computed while the next is being prepared, which is what keeps the device
     * busy without letting the frame loop queue work faster than the device retires it. One makes
     * every frame wait for the readback; more than four buys nothing and costs a uniform ring
     * entry per batch. A CPU simulation ignores it: its step is synchronous.
     */
    maxInFlight: z.number().int().min(1).max(4).default(2),

    /**
     * Whether a group node with no stored position follows its members.
     *
     * A file can nest nodes in another node: a Graphviz cluster, a yEd group, a Cytoscape compound
     * node. When the file stores no position for such a group, the element does not lay it out
     * as a node of its own: it is placed on its members' bounding box, padded, every frame, drawn
     * that size behind them, and it pushes and pulls no other node. False lays it out like any
     * other node, as the element did before. A group the file places keeps its stored position and
     * box either way. Unset means true.
     */
    groupsFollowMembers: z.boolean().optional(),

    /**
     * Whether the nodes already drawn stay where they are when a source grows.
     *
     * True: when `session.data.refresh`, `replaceSource` or `reloadSource` brings more nodes, the
     * layout holds every node the graph had before where it is and lays out only the new ones,
     * round them; a seeded layout does not start over from its seed. Applying a layout again lays
     * out every node. False or unset, the default: a seeded layout starts over over the whole
     * graph, so the seed draws the same picture as a fresh load of the grown data, and an unseeded
     * one steps on over every node.
     */
    holdDrawnNodes: z.boolean().optional(),

    /**
     * Whether a layout runs over only what is shown: the working graph, what the filters leave
     * shown. The time window is never part of it: a window step, a play and its pause hide
     * elements by drawing and lay nothing out.
     *
     * True: a node a filter hides takes no part in the layout -- it pushes and pulls nothing, its
     * edges pull nothing, and a circle, a grid or any other one-pass layout gives it no slot -- and
     * it stays where it was, so taking the filter away shows it where it was. The layout runs again
     * whenever a filter changes what is shown, and when this is switched. Every layout honors it.
     * False: a layout runs over the whole graph, hidden nodes included. Unset, the default: as the
     * session's `workingGraph` option says.
     */
    visibleOnly: z.boolean().optional(),
});

/** How the element drives a layout, as the behavior configuration resolves it. */
export type GraphLayoutBehavior = z.infer<typeof GraphLayoutOpts>;

/** How the element drives the layout, as a caller supplies it: every field optional. */
export type GraphBehaviorConfig = z.input<typeof GraphBehaviorOpts>;

const SelectionBehaviorOpts = z
    .strictObject({
        /**
         * What Shift and a drag that starts on empty canvas does.
         *
         * "off" BY DEFAULT, so it pans or turns the camera as it always has. "rectangle" draws a
         * rectangle from the press to the pointer, and "lasso" a free shape along the pointer's
         * path; releasing adds every drawn node whose center is inside to the selection, as
         * `select({ region: { polygon } }, "add")` would. A press on a node still drags the node.
         */
        region: z.enum(["off", "rectangle", "lasso"]).default("off"),
    })
    .prefault({});

export const GraphBehaviorOpts = z.strictObject({
    // dimensions: z.int().min(2).max(3).default(3),
    /** How the layout is driven: its engine, its stepping and what it runs over. */
    layout: GraphLayoutOpts.prefault({}),
    /** Node behavior: pinning on drag, how drawn size follows the camera, the outline width. */
    node: NodeBehaviorOpts,
    /** Node label behavior: decluttering, avoiding nodes and edges, sampling and how words are drawn. */
    labels: LabelBehaviorOpts,
    /** Rendering settings: the fields `setRenderSettings` accepts. */
    rendering: RenderingBehaviorOpts,
    /** Camera behavior: the selection pivot, turning on its own, and how zoom-to-fit frames the graph. */
    camera: CameraBehaviorOpts,
    /** How a node is expanded from the network source that loaded it. */
    expand: ExpandBehaviorOpts,
    /** Selection behavior: what Shift and a drag on empty canvas selects. */
    selection: SelectionBehaviorOpts,
    /** A host function that returns the nodes for a set of node ids (see `FetchNodesFn`). */
    fetchNodes: z.optional(z.instanceof(Function)),
    /** A host function that returns the edges of a node (see `FetchEdgesFn`). */
    fetchEdges: z.optional(z.instanceof(Function)),
    /**
     * A host function that returns the edges of the nodes an expansion just fetched (see
     * `FetchNeighborEdgesFn`). Unset BY DEFAULT, so an expansion adds the expanded node's own
     * edges and its neighbors and nothing else. Set, an expansion also hands it the ids of the
     * nodes it fetched and adds the edges it returns whose ends are both in the graph or just
     * fetched, in the same step.
     */
    fetchNeighborEdges: z.optional(z.instanceof(Function)),
});

/* ******* REFACTOR EVERYTHING BELOW THIS LINE *********/
export type NodeIdType = string | number;

interface NodeObjectType {
    id: NodeIdType;
    metadata: object;
    [key: string]: unknown;
}

/**
 * The shape of an edge record a consumer's `fetchEdges` hands back.
 *
 * This is a RECORD, not the element's render object, so it carries the canonical endpoint
 * spelling. The element still probes `src`/`dst` and `from`/`to` at runtime, so a `fetchEdges`
 * written against 1.x keeps working; the declared type names the spelling the guides teach and
 * that every other door into the element publishes.
 */
interface EdgeObjectType {
    source: NodeIdType;
    target: NodeIdType;
    metadata: object;
    [key: string]: unknown;
}

export type FetchNodesFn = (nodeIds: Set<NodeIdType>, g: Graph) => Set<NodeObjectType>;
export type FetchEdgesFn = (node: GraphNode, g: Graph) => Set<EdgeObjectType>;
/**
 * The edges of the nodes an expansion just fetched, so a fresh neighborhood is drawn with the
 * edges among its members and to the nodes already in the graph, rather than as a star. An edge
 * whose other end is neither in the graph nor just fetched is left out.
 */
export type FetchNeighborEdgesFn = (nodeIds: Set<NodeIdType>, g: Graph) => Iterable<EdgeObjectType>;
