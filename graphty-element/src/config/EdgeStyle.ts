import { z } from "zod";

import { EDGE_CONSTANTS } from "../constants/meshConstants";
import { ColorStyle } from "./common";
import { RichTextStyle } from "./RichTextStyle";

/**
 * Every arrow the edge renderer can draw at the head or tail of an edge, in schema order.
 * Read `EdgeArrowTypes.options` for the list, e.g. to build a picker.
 */
export const EdgeArrowTypes = z.enum([
    // https://graphviz.org/docs/attr-types/arrowType/
    // https://manual.cytoscape.org/en/stable/Styles.html#available-shapes-and-line-styles
    "normal",
    "inverted",
    "dot",
    "sphere-dot",
    "open-dot",
    "none",
    "tee",
    "open-normal",
    "diamond",
    "open-diamond",
    "crow",
    "box",
    "half-open",
    "vee",
    // a half disc, its flat side at the tip (Cytoscape HALF_CIRCLE), and its round side alone
    // (OPEN_HALF_CIRCLE, vis-network inv_curve); the arc turned to bulge at the tip (vis curve)
    "half-circle",
    "open-half-circle",
    "curve",
    // https://js.cytoscape.org/#style/edge-arrow
    "triangle-tee",
    "triangle-cross",
    "circle-triangle",
    // half-open reflected across its line, its one arm on the line's other side (Cytoscape
    // HALF_BOTTOM, where half-open is HALF_TOP)
    "half-open-flipped",
    // a box's outline (Cytoscape OPEN_SQUARE, Cytoscape.js a hollow square)
    "open-box",
    // the arrow's `image`, a picture standing on the line (vis-network arrows type "image")
    "image",
    // a delta with a bar across the line behind it, filled and outlined (Cytoscape CROSS_DELTA,
    // CROSS_OPEN_DELTA)
    "cross-delta",
    "open-cross-delta",
    // the inverted triangle's outline (Graphviz oinv, invempty)
    "open-inverted",
    // half-open's arm drawn as one thin stroke, the line running on under it to where it meets the line
    // (Cytoscape HALF_TOP), and that barb on the line's other side (HALF_BOTTOM)
    "half-barb",
    "half-barb-flipped",
    // a vee turned round: its point on the line, its two corners toward the node and its notch empty, with no tine
    // along the line (vis-network crow)
    "inverted-vee",
    // two strokes crossing on the line, the line stopping where they cross (yEd and yEd Live cross)
    "cross",
    // a dart widest near its back, whose back comes to a point on the line (yEd Live kite)
    "kite",
    // a dart wider than it is long, its sides bowed in and its back notched (yEd Live deltoid)
    "deltoid",
    // a vee's two arms as strokes, nothing between them (yEd plain, concave and convex)
    "open-vee",
    // one slanted stroke across the line, which runs on under it to the cap's tip (yEd skewed_dash)
    "slash",
    // a length of the line itself, as thick as the line whatever the cap's `width`: first in a row (`stack`), it stands
    // the caps behind it back from the line's end with the line running on to the end (yEd's crow's foot bars, circles)
    "stem",
    // a vee's outline, its inside empty (yEd's standard head on a framed edge with no fill color)
    "hollow-vee",
]);

const ArrowStyle = z.strictObject({
    /** The shape of the cap, one of `EdgeArrowTypes`; "none" draws no cap. Default "normal", a filled triangle. */
    type: EdgeArrowTypes.default("normal").optional(),
    /** 0 draws no cap, and the line runs as it would with none (EdgeMesh.createArrowHead). */
    size: z.number().nonnegative().default(1).optional(),
    /**
     * How wide the cap is drawn across its line, as a multiple of its type's own width: unset or 1
     * keeps the type's proportions, 0.5 draws it half as wide for the same length. Programs differ
     * here (Cytoscape's delta is half as wide as it is long, Graphviz's normal 0.7), so a file's
     * arrows keep their shape through this.
     */
    width: z.number().nonnegative().optional(),
    /**
     * Draw only the half of the cap on one side of its line, cut along the line: `left` or `right`
     * looking along the line toward the cap's tip (Graphviz's `l` and `r` arrow modifiers: `lcrow`,
     * `rdiamond`). Unset, the whole cap.
     */
    side: z.enum(["left", "right"]).optional(),
    /**
     * How thick an open cap's outline is drawn (open-normal, open-diamond, open-dot, open-inverted, open-box), in the
     * line's own width units (`line.width`): set it to the line's width to stroke the cap with the line's pen, as
     * Graphviz and Cytoscape.js do. Unset or 0, the cap keeps its own thin frame. Other cap types ignore it. The
     * outline is never drawn more than half way to the shape's middle, so the cap always reads as open.
     */
    outlineWidth: z.number().nonnegative().optional(),
    /**
     * Where along the line the cap is drawn, as a fraction of the line measured from the cap's own
     * end: unset or 0 at the end, 0.5 at the middle. Above 0 the line runs on to its node and the
     * cap sits on it, pointing the way the line goes at that end.
     */
    position: z.number().min(0).max(1).optional(),
    /**
     * How far from its node the cap is drawn, as a multiple of the cap's own length along its line; the line stops
     * there too, leaving the gap empty (Cytoscape desktop draws its T bar four of its lengths off the node, its half
     * circles one). Unset or 0, the cap touches the node; below 0 it overlaps the node by that much, its tip inside
     * it (Pajek draws a part-way arrowhead on a short line with its tip past the target's outline). A cap drawn
     * part-way along (`position`) ignores it.
     */
    gap: z.number().optional(),
    /**
     * More caps drawn in a row behind this one, as Graphviz draws `boxdotnormal` and `lteeoldiamond`: cap types
     * separated by spaces, nearest this one first, each drawn from where the one before it ends, pointing the same way,
     * in this cap's color and opacity; the line stops at the last. A type may be followed by `:left` or `:right` for
     * the half it keeps (as `side`), then `*` and its size (as `size`; unset, this cap's), then `x` and its width (as
     * `width`), then `o` and its outline width (as `outlineWidth`; unset, this cap's): `"dot normal"`,
     * `"open-diamond:left*1.2x0.7"`, `"tee open-diamond:lefto2"`. A word that is not a cap type draws nothing. Unset,
     * this cap alone. At most 8 are drawn; later ones are left out. A cap drawn part-way along (`position`) draws its
     * row there too.
     */
    stack: z.string().optional(),
    /**
     * The color to draw the cap in, or unset to follow the line it caps.
     *
     * NO DEFAULT, DELIBERATELY, and the absence is load-bearing. `Edge` draws a cap with
     * `style.arrowHead?.color ?? style.line?.color ?? "#FFFFFF"`, so an unset color is how an
     * arrow is told to follow its line -- and a default here fills one in whenever the arrow key
     * is present at all, which made that fallback unreachable for the head. With the head pinned
     * and the tail (optional, and absent from the element's defaults) unpinned, one magenta edge
     * with caps at both ends was drawn with a magenta tail and a gray head.
     */
    color: ColorStyle.optional(),
    /**
     * The color an open cap's inside is filled with (open-normal, open-diamond, open-dot, open-inverted, open-box),
     * inside its outline, which stays in `color`: yEd's framed edges fill their arrowheads so. Unset, the inside is left
     * empty. Other cap types ignore it.
     */
    fillColor: ColorStyle.optional(),
    /** How opaque the cap is drawn, from 0 (invisible) to 1 (solid). Default 1. */
    opacity: z.number().min(0).max(1).default(1).optional(),
    /**
     * The picture an `image` cap draws, a URL or a data URL: stretched over the cap with its top
     * edge across the tip, as long along the line as the cap (`size`) and as wide across it as
     * the cap is long times `width`. A cap of another type ignores it; an `image` cap without one
     * draws nothing. Drawn flat, turned along its line, in 3D as in 2D.
     */
    image: z.string().optional(),
    /** A caption drawn beside this end of the edge, with its own text, font, color and placement. */
    text: RichTextStyle.optional(),
    /**
     * Where the caption (`text`) sits along the line: unset, beside the cap at this end; set,
     * centered on the line this far from where the line leaves this end's node, in scene units
     * (Cytoscape.js `source-text-offset`, `target-text-offset`).
     */
    textDistance: z.number().optional(),
});

/** A cap drawn part-way along the line: an end cap's settings, with no caption. */
const MidArrowStyle = ArrowStyle.omit({ text: true, textDistance: true, gap: true, stack: true });

/**
 * Every line pattern the edge renderer can draw, in schema order.
 * Read `EdgeLineTypes.options` for the list, e.g. to build a picker.
 */
export const EdgeLineTypes = z.enum([
    // Phase 4: Instanced Mesh Line Patterns
    "solid", // CustomLineRenderer (continuous line)
    "dot", // Circle instances
    "star", // Star instances
    "box", // Square box instances (1:1 aspect ratio)
    "dash", // Elongated box instances (3:1 aspect ratio)
    "diamond", // Diamond instances
    "dash-dot", // Alternating boxes and circles
    "sinewave", // Repeating wave period meshes
    "zigzag", // Repeating zigzag period meshes
    "double", // Two thin parallel lines (Cytoscape desktop PARALLEL_LINES)
    "forward-slash", // Short strokes across the line leaning forward, "/" (Cytoscape FORWARD_SLASH)
    "backward-slash", // Short strokes across the line leaning back (Cytoscape BACKWARD_SLASH)
    "vertical-slash", // Short strokes straight across the line, "|" (Cytoscape VERTICAL_SLASH)
    "separate-arrow", // A row of small arrows, each with its own shaft (Cytoscape SEPARATE_ARROW)
    "contiguous-arrow", // A line with chevrons along it, pointing to the target (Cytoscape CONTIGUOUS_ARROW)
]);

/**
 * The patterns an edge's outline band (`line.outline.type`) can be drawn in.
 * @experimental file-styles
 */
export const EdgeOutlineTypes = z.enum(["solid", "dash", "dot", "dash-dot"]);

const LineStyle = z.strictObject({
    /** The line's pattern, one of `EdgeLineTypes` (solid, dot, dash, zigzag, ...). Default "solid". */
    type: EdgeLineTypes.optional(),
    /**
     * How fast a moving pattern runs along the line, as a multiple of the element's normal pace. Unset or 0, the
     * line does not move. Default 0.
     */
    animationSpeed: z.number().min(0).optional(),
    /** 0 draws no line, unless `minScreenWidth` is set; the arrow caps and the label are still drawn (Edge.createLine). */
    width: z.number().nonnegative().optional(),
    /**
     * The fewest screen pixels wide the line is drawn, at any zoom: a line whose `width` comes to less
     * on screen, 0 included, is drawn this wide. Unset or 0, the line is drawn at its width alone.
     */
    minScreenWidth: z.number().nonnegative().optional(),
    /**
     * Which of two crossing lines is drawn on top: the higher, from 0 to 100. A line with none is drawn over every
     * line with one, and lines with none keep the order they always had. A line drawn as a row of shapes (dots,
     * stars, boxes) is not ordered.
     */
    drawOrder: z.number().min(0).max(100).optional(),
    /**
     * How many pattern elements (dots, dashes, ...) to draw along a patterned edge.
     *
     * Unset means "as many as the spacing rule asks for", which is the historical behavior:
     * the elements sit one and a half element-widths apart, so a longer edge gets more of
     * them and a THINNER line gets more of them too. Each element is a real mesh with its
     * own draw call, so on a large graph at a small line width that count can reach tens of
     * thousands and the frame rate collapses. Set this to cap it: the elements are then
     * spread evenly over the edge whatever its length or width.
     *
     * It applies to the discrete patterns only (dot, star, box, dash, diamond, dash-dot).
     * Zigzag and sinewave are drawn as fixed-length connected segments that always tile the
     * whole edge, so they ignore it.
     *
     * This is a USER choice, deliberately. The renderer does not silently impose a ceiling,
     * because that would change how a graph looks to buy performance the caller never asked
     * for -- the same reason an algorithm's style layer never mutes another layer.
     *
     * A fraction is drawn rounded down (`discreteMeshCount`), which is what the channel accepts.
     */
    patternCount: z.number().min(2).optional(),
    /**
     * A sinewave or zigzag line's swing to either side of its path, in the line's own width units.
     * Set, the wave is drawn with this swing and `wavePeriod`, and `width` is the thickness of the
     * waving line itself; unset, the wave is drawn within `width`. Cytoscape desktop swings 10 px.
     */
    waveAmplitude: z.number().nonnegative().optional(),
    /**
     * How far along its path a sinewave or zigzag line runs before it repeats, in the line's own
     * width units; used with `waveAmplitude`, which it defaults to four times (as does 0). A sine wave is one
     * crest and one trough a period, each a quadratic arc, drawn as a band whose two edges run
     * `width` apart where it crosses its path and half that at its crests; a zigzag turns every
     * half period. Cytoscape desktop repeats every 20 px.
     */
    wavePeriod: z.number().nonnegative().optional(),
    /**
     * How long each dash of a "dash" line is, in the line's own width units. Unset, 3. On a "dot" line with a
     * `dashGap`, the length of each dot in a program's pattern: the dot is still drawn round, one width across, and
     * the dots repeat every `dashLength + dashGap` widths, as the program's do; a dot shorter than 1 is drawn as a
     * square-ended dash that long, as a disc that short would not show. Unset there, 1.
     * @experimental file-styles
     */
    dashLength: z.number().nonnegative().optional(),
    /**
     * The clear space between two dashes of a "dash" line, or two dots of a "dot" line, in the line's own width units.
     * Set, the pattern repeats from the line's start, as a dash pattern does, and the last dash is cut where the line
     * ends (unless `patternCount` is set). Unset, the first and last element touch the line's ends and the rest
     * spread between them at least half an element apart.
     * @experimental file-styles
     */
    dashGap: z.number().nonnegative().optional(),
    /**
     * A pattern of several dash lengths: dashes and gaps alternating from the line's start, in the line's own width
     * units, separated by spaces or commas ("8 1 2 1" draws a dash 8 widths long, a gap of 1, a dash of 2 and a gap of
     * 1, then repeats). An odd count is repeated once, as an SVG dash array is; up to 8 numbers are drawn. Set on a
     * "dash", "dot" or "dash-dot" line, the line is drawn as these square-ended dashes in place of its own elements,
     * `dashLength`, `dashGap` and `patternCount`; unset, or on any other line type, it changes nothing.
     * @experimental file-styles
     */
    dashArray: z.string().optional(),
    /** The line's color, any CSS color. Default "darkgrey". */
    color: ColorStyle.optional(),
    /**
     * Draw the line in the color the style layers painted one of its nodes: "source" its source node's, "target" its
     * target node's, in place of `color`. Kept current: a later layer that recolors the node recolors the line. An end
     * node no layer colored leaves the line its own `color`. "none", or unset, draws the line in `color`.
     */
    colorFrom: z.enum(["source", "target", "none"]).optional(),
    /** How opaque the line is drawn, from 0 (invisible) to 1 (solid). Unset, 1. */
    opacity: z.number().min(0).max(1).optional(),
    /**
     * Fade the line with its length on screen, in CSS pixels (cosmos.gl's
     * `linkVisibilityDistanceRange`): a line of `start` pixels or fewer draws at its `opacity`, one of
     * `end` or more at that times `fade.opacity`, and one between at a value between. No `end` draws
     * no fade; `start` defaults to 0 and `opacity` to 0.25. A faded line does not animate. The line
     * alone fades, not its arrowheads or bands, and a line drawn as separate pattern elements or as
     * a gradient does not fade.
     */
    fade: z
        .strictObject({
            /** The on-screen length in CSS pixels up to which the line draws at full `opacity`. Default 0. */
            start: z.number().nonnegative().optional(),
            /** The on-screen length in CSS pixels from which the line draws at its faded opacity. Unset, no fade. */
            end: z.number().nonnegative().optional(),
            /** The share of the line's `opacity` a line of `end` pixels or longer keeps, from 0 to 1. Default 0.25. */
            opacity: z.number().min(0).max(1).optional(),
        })
        .optional(),
    /**
     * `false` draws the line without alpha blending (cosmos.gl's `linkBlending`), which costs less
     * on a dense graph and keeps overlapping lines from muddying: every pixel it covers is its
     * color at full strength, so `opacity` and `fade` have no effect and a line under a pixel wide is
     * drawn at full strength. Unset or `true`, the line blends.
     */
    blending: z.boolean().optional(),
    /**
     * A band drawn under the line along its whole length (Cytoscape.js `line-outline-*`,
     * vis-network `edges.background`): `width` is how much wider than the line it is, in the
     * line's own width units (half of it each side), `color` and `opacity` its paint, `type` its
     * own pattern: "solid" (the default), "dash", "dot" or "dash-dot" (vis-network's
     * `background.dashes`). No width draws none. Drawn under solid lines; a dotted or dashed line
     * drawn as separate pieces has none.
     */
    outline: z
        .strictObject({
            /** The outline band's color, any CSS color. */
            color: ColorStyle.optional(),
            /**
             * How much wider than the line the band is, in the line's width units, half on each side. Unset or 0, no band.
             */
            width: z.number().nonnegative().optional(),
            /** How opaque the band is drawn, from 0 (invisible) to 1 (solid). */
            opacity: z.number().min(0).max(1).optional(),
            /** The band's pattern, one of `EdgeOutlineTypes`. Default "solid". */
            type: EdgeOutlineTypes.optional(),
        })
        .optional(),
    /**
     * A band drawn beneath the line along its whole length, `padding` either side of the line's
     * middle (in the line's width units) whatever the line's own width, in `color` at `opacity`
     * (Cytoscape.js `underlay-*`). No opacity, or 0, draws none.
     */
    underlay: z
        .strictObject({
            /** The band's color, any CSS color. */
            color: ColorStyle.optional(),
            /** How opaque the band is drawn, from 0 (invisible) to 1 (solid). Unset or 0, no band. */
            opacity: z.number().min(0).max(1).optional(),
            /** How far the band reaches on each side of the line's middle, in the line's width units. */
            padding: z.number().nonnegative().optional(),
        })
        .optional(),
    /** The same band drawn over the line (Cytoscape.js `overlay-*`). */
    overlay: z
        .strictObject({
            /** The band's color, any CSS color. */
            color: ColorStyle.optional(),
            /** How opaque the band is drawn, from 0 (invisible) to 1 (solid). Unset or 0, no band. */
            opacity: z.number().min(0).max(1).optional(),
            /** How far the band reaches on each side of the line's middle, in the line's width units. */
            padding: z.number().nonnegative().optional(),
        })
        .optional(),
    /**
     * A gradient the line is painted in, over its `color` (Cytoscape.js `line-fill` with
     * `line-gradient-stop-colors` and `-positions`): `colors` are CSS colors separated by spaces,
     * `stops` where each sits as fractions from 0 to 1 separated by spaces (unset, or not one per
     * color: evenly spaced), and `kind` "linear" from the source end to the target end (the
     * default), "radial" out from the line's middle to both ends, or "none" for no gradient. Fewer
     * than two colors draw none.
     */
    gradient: z
        .strictObject({
            /** The gradient's CSS colors, separated by spaces, from the start of the gradient to its end. */
            colors: z.string().optional(),
            /** Where each color sits, as fractions from 0 to 1 separated by spaces. Unset, evenly spaced. */
            stops: z.string().optional(),
            /**
             * "linear" from the source end to the target end (the default), "radial" out from the middle, or "none".
             */
            kind: z.enum(["linear", "radial", "none"]).optional(),
        })
        .optional(),
    /**
     * Draw the line as parallel strands side by side, one per color, in place of its `color` (Graphviz's color list
     * with no fractions, `color="red:green:blue"`): `colors` are CSS colors separated by spaces, the first strand on
     * the right of the line's direction from its source to its target and the last on its left, each drawn over the
     * one before; `spacing` is how far apart the strands' middles are, in the line's own width units (unset, 1:
     * strands that touch). Each strand is as wide as the line. Fewer than two colors draw the line as it is. Drawn
     * on solid lines; in 3D the strands are laid apart in the layout's plane.
     * @experimental file-styles
     */
    strands: z
        .strictObject({
            /** The strands' CSS colors, separated by spaces, first on the right. */
            colors: z.string().optional(),
            /** How far apart the strands' middles are, in the line's width units (unset, 1). */
            spacing: z.number().nonnegative().optional(),
        })
        .optional(),
    /**
     * True draws the line as a smooth curve: through its `bends` with rounded corners, or bowed apart from other
     * edges between the same two nodes. Unset or false, a straight line.
     */
    bezier: z.boolean().optional(),
    /**
     * The points the line passes through between its two nodes, as `along,across` pairs separated
     * by spaces: `along` is the fraction of the way from the source node's center to the target's,
     * `across` the distance to the left of that line (y up) as a fraction of its length. Relative, so
     * the route keeps its shape wherever the layout puts the nodes. With `bezier` the corners are
     * rounded. A file's route (yEd bends) arrives here through its style layer. A self-loop has no
     * line between two centers, so its pairs are `x,y` around its node, as `sourcePort` is written;
     * a loop whose points all lie inside its node is drawn as the usual loop. In 3D the route
     * bends in the x-y plane: `across` is measured in x and y, and each bend's depth is `along`
     * of the way from the source node's depth to the target's.
     */
    bends: z.string().optional(),
    /** The width at the target as a multiple of the width at the source; 1 draws no taper. */
    taper: z.number().min(0).max(4).optional(),
    /**
     * The width at the source as a multiple of the line's width; 1 draws no taper there. When it and `taper` are both
     * below 1, the line is its full width at the middle and narrows straight to each end.
     */
    taperSource: z.number().min(0).max(4).optional(),
    /** How far the route's middle rises out of a flat layout's plane in the 3D view, world units. */
    lift: z.number().optional(),
    /**
     * How far apart, at their middle, neighboring curved edges between the same two nodes are drawn,
     * in the scene's units. Unset, they are two node radii apart (the larger node's), closer when the
     * nodes are close. A file's fanning distance (Cytoscape's) arrives here through its style layer.
     */
    fanSpacing: z.number().min(0).optional(),
    /**
     * Where a fanned curved edge sits in its bundle of edges between the same two nodes: this many
     * fan spacings (`fanSpacing`) to the left of its own direction, source to target, at its middle
     * (negative: to the right). Unset, the bundle spreads its curved edges to alternate sides of its
     * first edge's direction. A file's fan (Cytoscape desktop's, which picks each edge's side by the
     * order it created the nodes in) arrives here through its style layer.
     */
    fanSlot: z.number().optional(),
    /**
     * Where a fanned curved edge's bow is measured from: unset or "centers", a curve between the two
     * node centers whose middle is the fan's offset off the line; "outlines", a curve through an
     * anchor twice that offset off the middle of the line, from where the lines to the anchor leave
     * the two nodes, so close or wide nodes bow it further (as Cytoscape desktop draws its fans). A
     * file's rule arrives here through its style layer.
     */
    fanFrom: z.enum(["centers", "outlines"]).optional(),
    /**
     * Whether a curved edge is spread apart from the other curved edges joining the same two nodes
     * (unset or true, as Cytoscape fans a bundle), or drawn as its own curve, bowing to the left of
     * its direction whatever its siblings are (false, as Gephi draws every curved edge: two edges
     * joined either way round then bow apart into a lens). A file's rule arrives here through its
     * style layer.
     */
    fanned: z.boolean().optional(),
    /**
     * How a curved line (`bezier`) is drawn through its bends: unset or "corners", straight
     * through each bend with its corner rounded; "midpoints", one smooth curve that uses the bends
     * as its control points rather than passing through them, running from the middle of each
     * segment to the next, pulled toward the bend between them, and leaving each end along its
     * first and last segments; "midpoints-headroom", the same curve with each end that carries an
     * arrowhead keeping its control at least the head's length behind the line's end, so a bend just
     * behind a head draws the line doubling back under it (as Cytoscape desktop draws a curved edge
     * through its handles, and the loops it draws itself); "bezier", one Bezier curve whose control points are the bends
     * (one bend a quadratic curve, two a cubic), leaving each end toward the bend next to it (as
     * vis-network draws its smooth edges); "arc", an arc of the circle through both ends and its one
     * bend, the bend on the arc between them (as yEd draws an arc edge, saving the arc's apex as its
     * bend; with another number of bends, drawn as "corners"). A file's rule arrives here through its
     * style layer.
     */
    bendCurve: z.enum(["corners", "midpoints", "midpoints-headroom", "bezier", "arc"]).optional(),
    /**
     * The curve a curved line (`bezier`) is drawn as when it does not fan out of a bundle: unset,
     * the element's own bow; a number, an arc of the circle through both node centers whose radius
     * is this many times the distance between them (at least 0.5, a half circle), bowing to the
     * left of the line's direction and cut off where it leaves each node (as Gephi draws a curved
     * edge: its arc curveness 1.2 is a radius of 1 / 1.2). A file's rule arrives here through its
     * style layer.
     */
    arcRadius: z.number().min(0.5).optional(),
    /**
     * Draws a curved line (`bezier`) as one quadratic curve through a support point that a force
     * simulation places, under this force law: `"barnesHut"`, every node and every other support
     * point pushes it away by `supportRepulsion / d^2` and it is pulled toward the middle of the
     * nodes by a constant `supportCentralGravity`; `"forceAtlas2"`, pushed by `supportRepulsion / d`
     * and pulled by `supportCentralGravity * d`. Two springs of half `supportSpringLength`, of
     * stiffness `supportSpringConstant`, tie it to the edge's two nodes. The nodes stay where the
     * layout puts them and only the support points move, so an edge bows away from crowding and
     * edges between the same two nodes bow apart (as vis-network draws its "dynamic" smooth
     * edges: barnesHut and forceAtlas2Based are its solvers of those names). Unset, no support
     * point. A file's setting arrives here through its style layer.
     */
    supportModel: z.enum(["barnesHut", "forceAtlas2"]).optional(),
    /** The support point's springs, together, rest at this length (in `supportUnit`s; 95 when unset). */
    supportSpringLength: z.number().nonnegative().optional(),
    /** How hard the support point's springs pull per unit they are stretched (0.04 when unset). */
    supportSpringConstant: z.number().nonnegative().optional(),
    /** How hard nodes and other support points push the support point away (2000 when unset). */
    supportRepulsion: z.number().nonnegative().optional(),
    /** How hard the support point is pulled toward the middle of the nodes (0.3 when unset). */
    supportCentralGravity: z.number().nonnegative().optional(),
    /**
     * How many scene units one unit of the support's lengths and forces is (1 when unset or 0): a
     * file's constants keep their meaning however its lengths are scaled into the scene.
     */
    supportUnit: z.number().nonnegative().optional(),
    /**
     * What unit the support's lengths and forces are in: `"unit"` (when unset), `supportUnit`'s;
     * `"drawing"`, the drawing's own, the size at which the forces hold the drawn nodes in balance,
     * so a curve bows among nodes any layout placed as among nodes those forces placed themselves
     * (a file whose program lays its nodes out under the same forces, drawn by another layout).
     */
    supportScale: z.enum(["unit", "drawing"]).optional(),
    /**
     * The path the line takes between its nodes, whether or not it is curved: unset, the active
     * layout's choice (the `location-map` layout raises arcs over a flat map in 3D and draws
     * great-circle arcs on its globe; every other layout, and the 2D view, a straight line);
     * "straight", a straight line; "arc", a raised arc in the vertical plane through both ends,
     * bowed toward the viewer (-z); "great-circle", along the great circle about the scene's origin
     * between the two ends, lifted at its middle. A self-loop ignores it.
     */
    route: z.enum(["straight", "arc", "great-circle"]).optional(),
    /**
     * How high a raised route (`route` "arc" or "great-circle") rises at its middle, as a share of
     * the straight distance between its ends (across the map for an arc). Unset, 0.25 for an arc
     * and 0.1 for a great circle, which then rises at most a fifth of the globe's radius; 0 draws it
     * flat.
     */
    arcHeight: z.number().nonnegative().optional(),
    /**
     * How far from each of its nodes' outlines the line stops, in the scene's units, leaving that much empty between
     * the node and the line's end (and the arrow cap there, which moves out with it). Unset or 0, the line meets the
     * outline. A self-loop ignores it. A file's setting (Gephi's `edge.radius`) arrives here through its style layer.
     */
    nodeGap: z.number().nonnegative().optional(),
    /**
     * How far from its source node's outline the line stops, in place of `nodeGap` at that end (Cytoscape.js
     * `source-distance-from-node`). Unset, `nodeGap`.
     */
    sourceNodeGap: z.number().nonnegative().optional(),
    /** How far from its target node's outline the line stops, in place of `nodeGap` at that end; see `sourceNodeGap`. */
    targetNodeGap: z.number().nonnegative().optional(),
    /**
     * Where the line leaves its source node, when not where the line from the node's center crosses
     * its outline: `x,y` from the node's center as fractions of its half width and half height, y up
     * (`"1,0"` is the middle of its right side, `"0,1"` the middle of its top). Relative to the node's
     * size, so the point keeps its place on the node at any size. A file's port (yEd `sx sy`) arrives
     * here through its style layer. In 3D the point is at the node center's depth: a port is a
     * place on the node's x-y outline.
     */
    sourcePort: z.string().optional(),
    /** Where the line meets its target node: written as `sourcePort` is. */
    targetPort: z.string().optional(),
});

/**
 * Everything a style layer can say about how one edge is drawn.
 *
 * `enabled` was withdrawn in 2.0: a switch superseded by the session's visibility mask, which is
 * what decides whether an edge is drawn. Nothing read it. Only the label block's own `enabled` is
 * read, and that one stays. The removal is recorded in `WITHDRAWN_CAPABILITIES` in
 * `src/catalog/unreachable.ts`. This object is strict, so a style document that still carries the
 * key is a parse error rather than a silent no-op.
 */
export const EdgeStyle = z.strictObject({
    /** The cap at the target end of the edge. Unset, no cap, except on a directed graph, which draws a "normal" one. */
    arrowHead: ArrowStyle.optional(),
    /** The cap at the source end of the edge. Unset, no cap. */
    arrowTail: ArrowStyle.optional(),
    /**
     * A cap drawn part-way along the line, pointing toward the target, besides any at the ends
     * (Cytoscape.js `mid-target-arrow-*`, vis-network `arrows.middle`). Its `position` is how far
     * back from the target end its tip sits, as a fraction of the line: unset, the middle.
     */
    arrowMiddleHead: MidArrowStyle.optional(),
    /** The same, pointing toward the source (Cytoscape.js `mid-source-arrow-*`); `position` from the source end. */
    arrowMiddleTail: MidArrowStyle.optional(),
    /** How the line between the two nodes is drawn: its pattern, width, color, curve and route. */
    line: LineStyle.optional(),
    /**
     * The edge's label: its text, font, color and where it sits. Drawn above the line's middle unless `location`
     * says otherwise.
     */
    label: RichTextStyle.prefault({ location: "top" }).optional(),
    /**
     * A second label drawn beside the line's middle (Graphviz's `xlabel` on an edge that also has a label), switched
     * on by its words. It is drawn in the label's look -- font, size, color, outline -- and any field set here wins
     * over the label's. Unset `location`, it sits up and left of the line's middle, its lower right corner on it, or
     * centered where the layout placed it when the layout places one (a Graphviz layout's `xlp`).
     */
    xlabel: RichTextStyle.optional(),
    /**
     * The edge's tooltip, in the label's style vocabulary: drawn only while the pointer is over the
     * edge, where the pointer met the line, and only when it has words. Unset fields default to the
     * top right, black on white, as a node's tooltip.
     * @since 3.40.0
     */
    tooltip: RichTextStyle.prefault({
        location: "top-right",
        textColor: "#000000",
        backgroundColor: "#FFFFFF",
    }).optional(),
    /**
     * A wider line drawn behind the edge's own, as a casing: the selection look, as a style.
     * Drawn only when it names a color. `scale` is a multiple of twice the line's width; the
     * `edge.band*` channels write it.
     */
    band: z
        .strictObject({
            /** The casing's color, any CSS color. Unset, no casing is drawn. */
            color: ColorStyle.optional(),
            /** How wide the casing is, as a multiple of twice the line's width. Default 2.5. */
            scale: z.number().nonnegative().optional(),
            /** How opaque the casing is drawn, from 0 (invisible) to 1 (solid). Default 1. */
            opacity: z.number().min(0).max(1).optional(),
        })
        .optional(),
    /**
     * False stops drawing the edge (its line, caps and words) and nothing else: it stays in the
     * graph, counted, selectable and measured. The `edge.visible` channel writes it.
     * @since 3.26.0
     */
    visible: z.boolean().optional(),
    // effects: glow // https://playground.babylonjs.com/#H1LRZ3#35
});

/** The settings one edge is drawn with: the TypeScript type of what `EdgeStyle` accepts. */
export type EdgeStyleConfig = z.infer<typeof EdgeStyle>;
/**
 * The look every edge starts from before any style layer: a solid dark gray line of width 8, not animated,
 * with no arrow caps (a directed graph adds a target cap).
 */
export const defaultEdgeStyle: EdgeStyleConfig = {
    line: {
        type: "solid",
        animationSpeed: 0,
        width: EDGE_CONSTANTS.DEFAULT_LINE_WIDTH,
        color: "darkgrey",
    },
    // NO ARROWHEAD HERE. Whether an edge has a direction is a fact about the graph, not a
    // default look: the painter adds a `normal` head only when the graph is directed and no layer
    // set the head's type (`StylePainter` `EDGE_BASE_DIRECTED`). Named here, the element's own
    // base layer would write it to every edge and an undirected graph would draw arrows.
};
