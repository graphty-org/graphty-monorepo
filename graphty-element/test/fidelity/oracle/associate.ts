/**
 * Associates an oracle SVG's raw primitives with graph elements -- nodes, edges, arrowheads,
 * labels and group boxes -- and records whatever is left as strays (a finding of its own: a
 * yellow annotation rectangle graphty never drew is a stray here).
 *
 * Where the program's markup names the element (Graphviz's `<g class="node"><title>`, Gephi's
 * `class="id_..."`), the name decides. Elsewhere (Cytoscape desktop's FreeHEP export, draw.io)
 * the drawing carries no ids, so graphty's own drawing of the same file is the guide: label text
 * pins a first similarity transform, each graphty node is projected into the oracle's frame, and
 * the closest closed shape of a matching size there is its body. Every choice is a sort with a
 * total order (cost, then id, then document order), so the same inputs always associate the same
 * way. Pure: no DOM.
 */
import { apply, deltaE, fitSimilarity, frechet, resample } from "../../../../graph-io/test/fidelity/compare";
import {
    type ArrowEnd,
    type ArrowShape,
    arrowShapeOf,
    bandPaintedAsFill,
    boxOfPoints,
    compareIds,
    figureOf,
    insideFigure,
    PAINTED_OUTLINE,
    type PaintedBand,
    type PArrow,
    type PBox,
    type PEdge,
    type PGroup,
    piecedArrowShapeOf,
    type PNode,
    type Prim,
    type PScene,
    type PShape,
    type PStop,
    type PStray,
    type PStroke,
    type Pt,
    type PText,
    shapeId,
    strokedBarb,
    taperedOutline,
    taperPaintedAsFill,
} from "./primitives";

type Similarity = NonNullable<ReturnType<typeof fitSimilarity>>;

const cx = (b: PBox): number => (b.x0 + b.x1) / 2;
const cy = (b: PBox): number => (b.y0 + b.y1) / 2;
const bw = (b: PBox): number => b.x1 - b.x0;

/**
 * Whether two lines run along one route, either way round: their Frechet distance over 64 samples within `tol`.
 * @param a - one line
 * @param b - the other
 * @param tol - how far apart, in the side's pixels
 * @returns true when they run together
 */
function sameRoute(a: readonly Pt[], b: readonly Pt[], tol: number): boolean {
    if (a.length < 2 || b.length < 2) {
        return false;
    }
    const [ra, rb] = [resample(a, 64), resample(b, 64)];
    return Math.min(frechet(ra, rb), frechet(ra, [...rb].reverse())) <= tol;
}
const bh = (b: PBox): number => b.y1 - b.y0;
const area = (b: PBox): number => Math.max(0, bw(b)) * Math.max(0, bh(b));
const union = (boxes: readonly PBox[]): PBox =>
    boxOfPoints(
        boxes.flatMap((b): Pt[] => [
            [b.x0, b.y0],
            [b.x1, b.y1],
        ]),
    );
/** Whether a box lies wholly inside another. */
const within = (a: PBox, b: PBox): boolean => a.x0 >= b.x0 && a.y0 >= b.y0 && a.x1 <= b.x1 && a.y1 <= b.y1;
/** How far, in px, a line's end may lie off the box of the arrow annotation graphty draws along it. */
const NOTE_LINE_SLACK = 3;
const inside = (p: Pt, b: PBox, slack = 0): boolean =>
    p[0] >= b.x0 - slack && p[0] <= b.x1 + slack && p[1] >= b.y0 - slack && p[1] <= b.y1 + slack;
/**
 * Whether a point is inside a closed outline (even-odd).
 * @param q - the point
 * @param poly - the outline's points
 * @returns true inside
 */
function inPolygon(q: Pt, poly: readonly Pt[]): boolean {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const [xi, yi] = poly[i];
        const [xj, yj] = poly[j];
        if (yi > q[1] !== yj > q[1] && q[0] < ((xj - xi) * (q[1] - yi)) / (yj - yi) + xi) {
            inside = !inside;
        }
    }
    return inside;
}
/** How far from its edge, in the oracle's pixels, a line of the edge's label drawn apart from the rest is looked for. */
const END_LABEL_REACH = 60;
/** Distance from a point to a box (0 inside). */
const toBox = (p: Pt, b: PBox): number =>
    Math.hypot(Math.max(b.x0 - p[0], 0, p[0] - b.x1), Math.max(b.y0 - p[1], 0, p[1] - b.y1));
const norm = (s: string): string => s.replace(/\s+/g, " ").trim();
const median = (xs: readonly number[]): number => {
    const v = [...xs].sort((a, b) => a - b);
    return v.length === 0 ? 1 : v[Math.floor(v.length / 2)];
};
// turned words (a chart's upright category names) stand side by side, each anchored as far down as it is long: read
// left to right, after the level lines (one key per kind, so the order never depends on the input's)
const byText = (a: PText, b: PText): number => {
    const [ta, tb] = [a.rotation !== 0, b.rotation !== 0];
    if (ta !== tb) {
        return ta ? 1 : -1;
    }
    return ta ? a.x - b.x || a.y - b.y : a.y - b.y || a.x - b.x;
};

/**
 * Whether two level texts share one line: each one's middle lies within the other's height.
 * @param a - one text's box
 * @param b - the other's
 * @returns true on one line
 */
const sameLine = (a: PBox, b: PBox): boolean => cy(b) >= a.y0 && cy(b) <= a.y1 && cy(a) >= b.y0 && cy(a) <= b.y1;
/**
 * Two runs on one line ({@link joinRuns}, {@link besideTexts}): on the same line, or sharing at least 0.4 of the shorter one's height, as a run
 * raised or lowered by half a line does (vis-network's `font.bold.vadjust`).
 */
const runsOnLine = (a: PBox, b: PBox): boolean =>
    sameLine(a, b) || Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) >= 0.4 * Math.min(bh(a), bh(b));

/**
 * The shape class a primitive draws.
 * @param p - a closed primitive
 * @returns the class, or null when it cannot be told
 */
export function shapeOf(p: Prim): PShape | null {
    if (p.tag === "ellipse" || p.tag === "circle") {
        return "ellipse";
    }
    if (p.tag === "rect") {
        return p.corners === 4 ? "rect" : "roundrect";
    }
    switch (p.corners) {
        case 3:
            return "triangle";
        case 4: {
            // a rectangle's corners sit on its box's corners, a diamond's on its sides; a four-sided shape with one or
            // two on the box's corners (a parallelogram, a chevron) is neither
            const b = p.box;
            // within 2% of the box: an absolute tolerance passes every corner of a node drawn a few units across
            const slack = 0.02 * Math.max(b.x1 - b.x0, b.y1 - b.y0);
            const near = (v: number, at: number): boolean => Math.abs(v - at) < slack;
            // each vertex once: a closed outline repeats its first point at its end, and a polygon the file closes
            // itself and the reader closes again repeats it twice (Graphviz's, dot-synth-nodes s_parallelogram)
            const first = p.points[0];
            const vertices = [...p.points];
            while (
                vertices.length > 1 &&
                first !== undefined &&
                near(first[0], vertices[vertices.length - 1][0]) &&
                near(first[1], vertices[vertices.length - 1][1])
            ) {
                vertices.pop();
            }
            const onCorner = vertices.filter(
                ([x, y]) => (near(x, b.x0) || near(x, b.x1)) && (near(y, b.y0) || near(y, b.y1)),
            ).length;
            if (onCorner >= 3) {
                return "rect";
            }
            // every vertex of a four-sided outline touches its box; a diamond's touch it on its sides, none at a corner
            return onCorner === 0 ? "diamond" : "other";
        }
        case 6:
            return "hexagon";
        case 8:
            return "octagon";
        case 0:
            return curvedShapeOf(p);
        default:
            // a curve its program flattened into short segments (Cytoscape Web's SVG export draws a circle as 80
            // straight lines, cx2-imatinib-smpdb) is told as the curve it is
            return p.corners >= FLATTENED_CURVE_CORNERS && onEllipse(p) ? "ellipse" : "other";
    }
}

/** The fewest corners of a polygon read as a curve flattened into segments: more than any polygon shape class has. */
const FLATTENED_CURVE_CORNERS = 16;

/**
 * Whether every point of an outline lies on the ellipse its box holds, within 6% of the radius there.
 * @param p - a closed primitive
 * @returns true on the ellipse
 */
function onEllipse(p: Prim): boolean {
    const b = p.box;
    const a = (b.x1 - b.x0) / 2;
    const c = (b.y1 - b.y0) / 2;
    const mx = b.x0 + a;
    const my = b.y0 + c;
    return a > 0 && c > 0 && p.points.every(([x, y]) => Math.abs(Math.hypot((x - mx) / a, (y - my) / c) - 1) < 0.06);
}

/**
 * The shape class of an outline with curves (an SVG path with arcs or Beziers, a rounded rect): an ellipse when every
 * sampled point lies on the ellipse its box holds, a rounded rectangle when it fills most of its box and runs along
 * its sides, otherwise a curved shape of no class graphty names. Nothing when too few points were sampled to tell.
 * @param p - a closed primitive with curves
 * @returns the class, or null when it cannot be told
 */
function curvedShapeOf(p: Prim): PShape | null {
    const b = p.box;
    const a = (b.x1 - b.x0) / 2;
    const c = (b.y1 - b.y0) / 2;
    if (p.points.length < 8 || !(a > 0 && c > 0)) {
        return null;
    }
    const mx = b.x0 + a;
    const my = b.y0 + c;
    if (onEllipse(p)) {
        return "ellipse";
    }
    let area = 0;
    p.points.forEach(([x0, y0], i) => {
        const [x1, y1] = p.points[(i + 1) % p.points.length];
        area += x0 * y1 - x1 * y0;
    });
    // an ellipse fills pi/4 of its box; a rectangle rounded at its corners (a pill too) far more, along its sides
    const fills = Math.abs(area / 2) / (4 * a * c);
    const onSide = p.points.filter(
        ([x, y]) => Math.min(x - b.x0, b.x1 - x) < 0.03 * 2 * a || Math.min(y - b.y0, b.y1 - y) < 0.03 * 2 * c,
    ).length;
    // a rounded rectangle rounds every corner: one drawn square is a shape with a curved side (yEd's delay, document
    // and stored data), which also fills most of its box
    if (p.squareCorner === true || onSide < 0.3 * p.points.length) {
        return "other";
    }
    // a short pill (corners rounded by half its shorter side) fills less than 0.86: one whose every point lies on the
    // pill its box holds is one (vis-network clamps a box's borderRadius 12 to 11 on a box 22 tall, #8197)
    return fills > 0.86 || onPill(p.points, mx, my, a, c) ? "roundrect" : "other";
}

/**
 * Whether every point lies on the pill a box holds: a rectangle rounded by half its shorter side, within 5% of that
 * radius (the rounded rectangle's signed distance).
 * @param points - the outline's sampled points
 * @param mx - the box's middle, x
 * @param my - its middle, y
 * @param a - its half width
 * @param c - its half height
 * @returns true on the pill
 */
function onPill(points: readonly Pt[], mx: number, my: number, a: number, c: number): boolean {
    const r = Math.min(a, c);
    return points.every(([x, y]) => {
        const qx = Math.abs(x - mx) - (a - r);
        const qy = Math.abs(y - my) - (c - r);
        const sd = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
        return Math.abs(sd) <= 0.05 * r;
    });
}

/**
 * How large graphty draws a node's outline, to find the program's: its fill, or for a border drawn in from the node's
 * size, out to the middle of the ring round the fill, as an SVG outline runs along the middle of its stroke.
 * @param n - graphty's node
 * @returns its larger side
 */
const guideSize = (n: PNode): number => Math.max(n.w, n.h) + (n.inset === true ? (n.stroke?.width ?? 0) : 0);

/**
 * Whether a shape of a node's drawing is the shadow yEd draws under the node, not the node: drawn before an opaque
 * body of the node and off its spot, either a hard copy of the body's box in a color of its own (`y:DropShadow`: a
 * 36 by 36 rect at 1006,604.222 under the 36 by 36 node at 1002,600.222 in `yed-graphml-specimen-node-fills-borders`),
 * or a picture about the body's size its body mostly covers (a soft shadow: the PNG under the 56 by 36 entity at
 * 1020,509.111 in `yed-graphml-specimen-node-shapes-p2` paints 1018 to 1082 across and 507.111 to 552.111 down).
 * @param u - the shape
 * @param shapes - the node's shapes
 * @param body - whether a shape can be the node's body
 * @returns true for a shadow
 */
function shadowOf(u: Prim, shapes: readonly Prim[], body: (p: Prim) => boolean): boolean {
    const picture = u.kind === "image";
    if (!picture && (!body(u) || u.stroke !== null || u.fill === null)) {
        return false;
    }
    return shapes.some((v) => {
        // a body mostly opaque hides what is under it (`graphml-galaxy-lcms-workflow`'s artifacts are filled at 0.9)
        const opaque = (v.fill?.opacity ?? 0) >= 0.5;
        if (v === u || !body(v) || v.index < u.index || !opaque || area(v.box) <= 0) {
            return false;
        }
        const off = Math.hypot(cx(u.box) - cx(v.box), cy(u.box) - cy(v.box));
        // mostly under the body: pieces side by side (stripes, a table's rows) are not under one another
        const covered =
            Math.max(0, Math.min(u.box.x1, v.box.x1) - Math.max(u.box.x0, v.box.x0)) *
                Math.max(0, Math.min(u.box.y1, v.box.y1) - Math.max(u.box.y0, v.box.y0)) >=
            0.5 * area(u.box);
        if (!picture) {
            // opaque, as yEd paints it: a see-through copy off its spot is a node beside another or a ghost
            const same = Math.abs(bw(u.box) - bw(v.box)) <= 0.5 && Math.abs(bh(u.box) - bh(v.box)) <= 0.5;
            return off >= 1 && covered && same && (u.fill?.opacity ?? 0) >= 0.99;
        }
        const near = (a: number, b: number): boolean => a >= b && a <= 1.5 * b;
        return off >= 1 && covered && near(bw(u.box), bw(v.box)) && near(bh(u.box), bh(v.box));
    });
}

/**
 * The shapes a node's drawing holds that are an underlay or a halo, not its body: a see-through, unstroked fill drawn
 * before a smaller, opaque shape of the node and reaching past it by the same padding on every side (Cytoscape.js's
 * `underlay-*`), or drawn just before an opaque copy of itself, off its spot (Cytoscape.js's `ghost`: json-cyjs-synth-nodes
 * n78). Neither its size, nor its color, nor an outline is the node's.
 * @param shapes - the node's shapes
 * @returns the underlays
 */
export function underlaysOf(shapes: readonly Prim[]): Set<Prim> {
    const body = (p: Prim): boolean => p.kind !== "image" && p.tag !== PAINTED_OUTLINE;
    const out = new Set<Prim>();
    for (const u of shapes) {
        if (shadowOf(u, shapes, body)) {
            out.add(u);
            continue;
        }
        if (!body(u) || u.stroke !== null || u.fill === null || u.fill.opacity >= 1) {
            continue;
        }
        const over = shapes.some((v) => {
            // over an opaque body: a see-through node drawn under a see-through box of its own (a label background
            // at the node's size) is the node, not an underlay
            const opaque = (v.fill?.opacity ?? 0) >= 0.99 || (v.stroke?.opacity ?? 0) >= 0.99;
            if (v === u || !body(v) || v.index < u.index || !opaque) {
                return false;
            }
            const pad = [v.box.x0 - u.box.x0, v.box.y0 - u.box.y0, u.box.x1 - v.box.x1, u.box.y1 - v.box.y1];
            const ghost =
                v.index === u.index + 1 &&
                v.fill?.color === u.fill?.color &&
                Math.abs(bw(u.box) - bw(v.box)) <= 0.5 &&
                Math.abs(bh(u.box) - bh(v.box)) <= 0.5 &&
                Math.max(...pad.map(Math.abs)) >= 1;
            return (
                ghost ||
                (Math.min(...pad) >= 1 && Math.max(...pad) - Math.min(...pad) <= Math.max(1, 0.1 * Math.min(...pad)))
            );
        });
        if (over) {
            out.add(u);
        }
    }
    return out;
}

/**
 * The ring a node's drawing holds clear outside its border (Cytoscape.js's `outline-*`, Graphviz's `peripheries`): an
 * unfilled, stroked shape centered on the node whose stroke starts at or past the outer edge of the node's own outline
 * -- its fill, else its innermost outline. A ring is told apart only beside a border of the node's own: a single
 * outline drawn outside the fill (a border positioned outside) is the node's border.
 * @param shapes - the node's shapes, its underlays left out
 * @returns the outermost such ring, or null
 */
export function outerRingOf(shapes: readonly Prim[]): Prim | null {
    const solid = shapes.filter((p) => p.kind !== "image" && p.tag !== PAINTED_OUTLINE && area(p.box) > 0);
    const byArea = (a: Prim, b: Prim): number => area(a.box) - area(b.box) || a.index - b.index;
    const stroked = (p: Prim): boolean => p.stroke !== null && Number.isFinite(p.stroke.width) && p.stroke.width > 0;
    // the node's own outline: the box its fills cover together (a striped or wedged node's pieces), else its innermost
    // outline
    const fills = solid.filter((p) => p.fill !== null);
    const inner = solid.filter(stroked).sort(byArea)[0];
    const ref: PBox | undefined = fills.length > 0 ? union(fills.map((p) => p.box)) : inner?.box;
    if (ref === undefined) {
        return null;
    }
    const half = (b: PBox): number => Math.min(bw(b), bh(b)) / 2;
    // how far out the outline reaches: its half size, and half of any stroke drawn on it
    const sameBox = (p: Prim): boolean =>
        Math.max(
            Math.abs(p.box.x0 - ref.x0),
            Math.abs(p.box.y0 - ref.y0),
            Math.abs(p.box.x1 - ref.x1),
            Math.abs(p.box.y1 - ref.y1),
        ) <= 0.5;
    const edge =
        half(ref) +
        Math.max(0, ...solid.filter((p) => stroked(p) && sameBox(p)).map((p) => (p.stroke?.width ?? 0) / 2));
    const near = Math.max(1, 0.1 * half(ref));
    const rings = solid.filter(
        (p) =>
            !sameBox(p) &&
            p.fill === null &&
            stroked(p) &&
            Math.hypot(cx(p.box) - cx(ref), cy(p.box) - cy(ref)) <= near &&
            half(p.box) - (p.stroke?.width ?? 0) / 2 >= edge - 0.25,
    );
    const ring = rings.sort(byArea).at(-1);
    return ring !== undefined && solid.some((p) => stroked(p) && !rings.includes(p)) ? ring : null;
}

/**
 * The first piece of a node whose fill is drawn in pieces (Graphviz's striped and wedged styles): two or more fills of
 * which one at least does not cover the box they make together (a wedge of 0.7 of a circle spans the whole box, its
 * 0.3 sibling does not). Its fill is the node's first color, as a program's own fill list names it, where the largest
 * piece would be decided by the size of each piece's box (a wedge's box is not its area) or, for equal stripes, by
 * rounding. A whole fill drawn first beneath smaller ones is that first piece too.
 * @param shapes - the node's shapes
 * @returns the first-drawn piece, or null when the node's fill is not in pieces
 */
function piecesFirst(shapes: readonly Prim[]): Prim | null {
    const fills = shapes.filter((s) => s.fill !== null && s.kind !== "image" && area(s.box) > 0);
    if (fills.length < 2) {
        return null;
    }
    const whole = area(union(fills.map((s) => s.box)));
    return fills.some((s) => area(s.box) < 0.95 * whole) ? [...fills].sort((a, b) => a.index - b.index)[0] : null;
}

/**
 * The line a reader sees along an outline: a narrower one drawn over it down the same path (yFiles' bevel, a line of 1
 * over a lighter one of 2), which leaves the wider only a halo either side. A line under half as wide is the gap of a
 * double line (Cytoscape.js's `double` border, a third of its width), whose outline is the wider.
 * @param line - the outline
 * @param shapes - the node's shapes
 * @returns the narrower line drawn over it, else the outline
 */
export function lineOnTop(line: Prim | undefined, shapes: readonly Prim[]): Prim | undefined {
    const width = line?.stroke?.width;
    if (line === undefined || width === undefined) {
        return line;
    }
    const along = (s: Prim): boolean =>
        s.index > line.index &&
        s.fill === null &&
        s.stroke !== null &&
        s.stroke.width < width &&
        s.stroke.width >= width / 2 &&
        samePoints(s, line);
    return shapes.filter(along).at(-1) ?? line;
}

/**
 * Whether two shapes are drawn along the same points.
 * @param a - one shape
 * @param b - the other
 * @returns whether they are
 */
const samePoints = (a: Prim, b: Prim): boolean =>
    a.points.length === b.points.length &&
    a.points.every(([x, y], i) => Math.hypot(x - b.points[i][0], y - b.points[i][1]) <= 0.01);

/**
 * How wide the part of a node's stroke a fill painted after it leaves showing: half of it, where an opaque fill with no
 * stroke is painted later along the same points, so its inner half lies under the fill (Cytoscape desktop strokes a node's
 * border along its outline inset by half the border, then fills that outline: cx-ndex-90f78bcd's 20-wide borders
 * show 10 wide); else all of it.
 * @param stroked - the node's stroked shape
 * @param shapes - the node's shapes
 * @returns the width showing, or null for a node without a stroke width
 */
function strokeShowing(stroked: Prim | undefined, shapes: readonly Prim[]): number | null {
    const width = stroked?.stroke?.width;
    // a patterned outline painted as a fill of its own has no width to halve
    if (stroked === undefined || typeof width !== "number" || !Number.isFinite(width)) {
        return null;
    }
    const over = shapes.some(
        (s) => s.index > stroked.index && s.stroke === null && (s.fill?.opacity ?? 0) >= 1 && samePoints(s, stroked),
    );
    return over ? width / 2 : width;
}

/** The node shapes whose outline is not their box's, nor an ellipse in it: a line ends on their slanted sides. */
const SLANTED: ReadonlySet<PShape> = new Set(["triangle", "diamond", "hexagon", "octagon"]);

/** The outline each node of a slanted shape was drawn with, where it was found by geometry (`nodeFrom`). */
const slantedOutlines = new WeakMap<PNode, readonly Pt[]>();

/**
 * The rows of a table drawn as boxes stacked edge to edge (`stackedRows`) that each match of bodies (`matchBodies`)
 * found, by node: part of the node's box (`nodeFrom`) in the match that is chosen, never in another.
 */
const tableRowsOf = new WeakMap<ReadonlyMap<string, Prim[]>, Map<string, ReadonlySet<Prim>>>();

/**
 * How far a point is from a closed outline's sides.
 * @param p - the point
 * @param outline - the outline's points, in order
 * @returns the distance
 */
function toOutline(p: Pt, outline: readonly Pt[]): number {
    let best = Infinity;
    for (let i = 0; i < outline.length; i++) {
        const [a, b] = [outline[i], outline[(i + 1) % outline.length]];
        const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
        const len2 = dx * dx + dy * dy;
        const t = len2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2)) : 0;
        best = Math.min(best, Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy));
    }
    return best;
}

/** How much of a node's box, and of a picture's, the two share for the picture to be the node's face. */
const FACE_COVERED = 0.9;

/**
 * How much of a node's largest shape another of its shapes covers to count toward its box: half, a hair under so a part
 * drawn exactly half as large counts whatever the file's coordinates round to (Graphviz's `fivepoverhang` and
 * `threepoverhang` bars, 24 and 12 wide: the same two bars, 0.5 by a float's rounding either way).
 */
const PART_OF_BODY = 0.499;

/** The texts `nameDrawnNodes` found to be a drawn node's icon glyph by the node's box, not by their character. */
const drawnGlyphs = new WeakSet<PText>();

/** An icon glyph: one private-use character, as FontAwesome and its kind draw their icons, or one the program's box says is. */
const iconGlyph = (t: PText): boolean => /^[\uE000-\uF8FF]$/u.test(t.content) || drawnGlyphs.has(t);

/** A text given its owner, still an icon glyph where it was one. */
function ownedText(t: PText, owner: string): PText {
    const owned = { ...t, owner };
    if (drawnGlyphs.has(t)) {
        drawnGlyphs.add(owned);
    }
    return owned;
}

/** A node built from the primitives that draw it; `fillOverStroke` as `associate()` takes it. */
function nodeFrom(
    id: string,
    drawn: readonly Prim[],
    texts: readonly PText[],
    rows: ReadonlySet<Prim> = new Set(),
    fillOverStroke = false,
): PNode {
    const under = underlaysOf(drawn);
    const ringPrim = outerRingOf(drawn.filter((p) => !under.has(p)));
    // a ring outside the border is neither the node's size nor its outline: judged on its own
    const shapes = drawn.filter((p) => !under.has(p) && p !== ringPrim);
    const all = [...shapes].sort((a, b) => area(b.box) - area(a.box) || a.index - b.index);
    // an outline drawn as a fill of its own (`outlinePaintedAsFill`) reaching far past the rest of the node (Cytoscape's
    // zigzag spikes past a small node) is its line, not its extent
    const rest = all.filter((s) => s.tag !== PAINTED_OUTLINE);
    const reach = rest.length === 0 ? Infinity : 1.25 * Math.max(bw(rest[0].box), bh(rest[0].box));
    // a wave's swing is the line's on either axis: 38 px tall round a 48 x 18 hexagon (cx2-syn-mappings 195)
    const swings = (s: Prim): boolean =>
        rest.length > 0 &&
        (s.stroke?.dashClass === "zigzag" || s.stroke?.dashClass === "sinewave") &&
        (bw(s.box) > 1.25 * bw(rest[0].box) || bh(s.box) > 1.25 * bh(rest[0].box));
    const sorted = all.filter(
        (s) => s.tag !== PAINTED_OUTLINE || (Math.max(bw(s.box), bh(s.box)) <= reach && !swings(s)),
    );
    const body = sorted[0];
    // an image drawn over a node (a custom graphic) has no outline of its own: the shape is the largest drawn one
    // and an outline drawn as a fill of its own (`outlinePaintedAsFill`) says nothing of the shape: its body does
    const outline =
        sorted.find((s) => s.kind !== "image" && s.tag !== PAINTED_OUTLINE) ?? sorted.find((s) => s.kind !== "image");
    // and a table's rows, however short each is: the table is their union (#5347)
    // a node drawn as an icon glyph and words (vis-network's icon node) is the glyph's size and the words' label, as
    // graphty reads its own glyph node (drawnPrimitives)
    const glyph = drawn.length === 0 ? texts.find(iconGlyph) : undefined;
    const words = texts.filter((t) => t !== glyph);
    // a glyph is as tall as its font's size, the icon's size the program asked for, not its text box's line height
    // (vis-network-specimen-images-charts: an "A" of 27.7 px in a line 33 px tall)
    const glyphBox = (t: PText): PBox => ({ ...t.box, y0: cy(t.box) - t.sizePx / 2, y1: cy(t.box) + t.sizePx / 2 });
    const drawnBox = body
        ? union(sorted.filter((s) => area(s.box) >= PART_OF_BODY * area(body.box) || rows.has(s)).map((s) => s.box))
        : union(glyph === undefined ? texts.map((t) => t.box) : [glyphBox(glyph)]);
    // its body's, and half the wave's line round it, as any border drawn on the body's outline reaches
    const grow = (all.find((s) => s.tag === PAINTED_OUTLINE && swings(s))?.stroke?.width ?? 0) / 2;
    const box = {
        x0: drawnBox.x0 - grow,
        y0: drawnBox.y0 - grow,
        x1: drawnBox.x1 + grow,
        y1: drawnBox.y1 + grow,
    };
    // a fill over no area paints nothing: Cytoscape draws a 1 x 1 anchor node with a 1 px border as a
    // shape of size 0, its round-capped outline a dot and its fill nowhere
    const filled = piecesFirst(sorted) ?? sorted.find((s) => s.fill !== null && area(s.box) > 0);
    // of several outlines, the one centered on the body (a line of dots passing the node is not its outline)
    const at = body ?? all[0];
    const off = (s: Prim): number => (at ? Math.hypot(cx(s.box) - cx(at.box), cy(s.box) - cy(at.box)) : 0);
    const strokedFirst = all
        .filter((s) => s.stroke !== null)
        .sort((a, b) => off(a) - off(b) || area(b.box) - area(a.box) || a.index - b.index)[0];
    const stroked = lineOnTop(strokedFirst, all);
    // the stroke showing beside a fill painted over its inner half: a ring half as wide, its middle a quarter of the
    // stroke farther out than the outline, so the node's outline grows by that on every side
    const showing = fillOverStroke ? strokeShowing(stroked, all) : (stroked?.stroke?.width ?? null);
    const grown = showing === null ? 0 : (stroked?.stroke?.width ?? showing) - showing;
    // a gradient painted as a picture over the node's whole face (Cytoscape desktop's gradient custom graphics) is the
    // node's fill as a reader sees it, not a picture on it
    const overlap = (a: PBox, b: PBox): number =>
        Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) *
        Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
    const painted = shapes.find(
        (s) =>
            s.gradient !== undefined &&
            overlap(s.box, box) >= FACE_COVERED * Math.max(area(s.box), area(box)) &&
            area(box) > 0,
    );
    const paintedFill =
        painted?.gradient === undefined
            ? null
            : { color: painted.gradient.stops[0]?.color ?? "#000000", opacity: 1, gradient: painted.gradient };
    const pictures = shapes.filter((s) => s.kind === "image" && s !== painted).map((s) => s.box);
    const faces =
        piecesFirst(sorted) === null
            ? []
            : sorted.flatMap((s) =>
                  s.fill === null || s.kind === "image" ? [] : [{ box: s.box, color: s.fill.color }],
              );
    // a node drawn as its picture alone (yEd's image and SVG nodes) is read by its picture's bounds, as graphty's side
    // reads one (`drawnPrimitives`): a box, whatever the picture draws inside it; so is a node drawn as its icon glyph
    // alone, as graphty reads its own glyph node (vis-network-specimen-images-charts: icon)
    const pictureOnly = outline === undefined && (pictures.length > 0 || glyph !== undefined);
    const pictureShape: PShape | null = pictureOnly ? "rect" : null;
    const shape = outline && area(outline.box) > 0 ? shapeOf(outline) : pictureShape;
    const nodeFill = paintedFill ?? filled?.fill ?? null;
    const bands = shapes.flatMap((s) =>
        s.uncut !== undefined && s.fill !== null && s.fill.color !== nodeFill?.color
            ? [{ box: s.box, color: s.fill.color }]
            : [],
    );
    const node: PNode = {
        id,
        ...(pictures.length > 0 ? { pictures } : {}),
        ...(faces.length > 0 ? { faces } : {}),
        ...(bands.length > 0 ? { bands } : {}),
        cx: cx(box),
        cy: cy(box),
        w: bw(box) + grown,
        h: bh(box) + grown,
        // a dot (an outline of no size, drawn by its round-capped stroke) has no shape to read
        shape,
        fill: nodeFill,
        stroke:
            stroked?.stroke === undefined || stroked.stroke === null || showing === null
                ? (stroked?.stroke ?? null)
                : { ...stroked.stroke, width: showing },
        ring:
            ringPrim === null || ringPrim.stroke === null
                ? null
                : {
                      ...ringPrim.stroke,
                      // its outer edge out from the node's box, along the axis it reaches farther on
                      reach: Math.max(
                          (bw(ringPrim.box) + ringPrim.stroke.width - bw(box)) / 2,
                          (bh(ringPrim.box) + ringPrim.stroke.width - bh(box)) / 2,
                      ),
                  },
        label: mergeTexts(words),
        // a node the program draws as its words alone (Graphviz's unfilled plain, plaintext and none: a `<g
        // class="node">` holding one `<text>`) is a text-only node, read as graphty's are (`facelessAsTexts`): its words,
        // no node, unless the other side draws a node there (dot-real-happiness c, dot-real-linux-kernel LKD)
        ...(drawn.length === 0 && texts.length > 0 ? { faceless: texts.map((t) => ownedText(t, id)) } : {}),
        ...(drawn.length > 0 ? { order: Math.max(...drawn.map((p) => p.index)) } : {}),
        ...((painted ?? filled) ? { fillOrder: (painted ?? filled)?.index } : {}),
    };
    if (outline !== undefined && shape !== null && SLANTED.has(shape) && outline.points.length >= 3) {
        slantedOutlines.set(node, outline.points);
    }
    // a figure with a dent (Pajek's man): its lines are cut, and what it hides judged, at its own outline
    const figure =
        outline?.closed === true && shape !== null ? figureOf(outline.fine ?? outline.points, node) : undefined;
    if (figure !== undefined) {
        node.figure = figure;
    }
    return node;
}

/**
 * Runs of one line drawn as separate text elements side by side, joined into the line they make: Graphviz writes each
 * font change of an HTML-like label as its own `<text>` on the same baseline (`<FONT>`, `<U>`, a `<SUP>` raised a
 * little), so "mono u s x2" is five texts and one line. A run is a text starting where the one before it on the line
 * ends (within half its font size) whose middle lies within that one's height, or that shares 0.4 of it (`runsOnLine`:
 * vis-network's bold "B" of "B x" drawn 6 px lower by `font.bold.vadjust`, its middle just past the "x" it is before,
 * vis-network-specimen-labels-p2 font-bold-vadjust); a space is put between two runs
 * apart by more than a sixth of the font size, or where either keeps a blank at that side.
 * @param texts - the texts
 * @param keepApart - two texts never joined, whatever their places
 * @returns the texts with each line's runs joined, left to right
 */
function joinRuns(texts: readonly PText[], keepApart: (a: PText, b: PText) => boolean = () => false): PText[] {
    const out: PText[] = [];
    // each joined line's last run: a run joins only the run just before it on its line, never one across a word
    // drawn between them (a chart's overlapping names "a", "b", "c" are not "ac" and "b")
    const lastRun = new Map<PText, PText>();
    // turned words are no line of text (a chart's slanted category names), as the oracle's are not
    const level = (p: PText): boolean => p.rotation === 0 && (p.lines?.length ?? 1) < 2;
    for (const t of [...texts].sort((a, b) => a.box.x0 - b.box.x0)) {
        const size = (p: PText): number => Math.max(p.sizePx, 1);
        const onLine = level(t) ? out.filter((a) => level(a) && runsOnLine(a.box, t.box)) : [];
        const last = onLine.reduce<PText | undefined>(
            (m, a) => (m === undefined || (lastRun.get(a) ?? a).box.x0 > (lastRun.get(m) ?? m).box.x0 ? a : m),
            undefined,
        );
        const before =
            last !== undefined &&
            !keepApart(lastRun.get(last) ?? last, t) &&
            t.box.x0 - last.box.x1 >= -0.2 * size(last) &&
            t.box.x0 - last.box.x1 <= 0.5 * size(last)
                ? last
                : undefined;
        if (before === undefined) {
            out.push(t);
            continue;
        }
        const apart =
            t.box.x0 - before.box.x1 > size(before) / 6 || before.blank?.after === true || t.blank?.before === true;
        const box = union([before.box, t.box]);
        const joined: PText = {
            ...before,
            content: norm(`${before.content}${apart ? " " : ""}${t.content}`),
            box,
            lines: [box],
            blank: { before: before.blank?.before ?? false, after: t.blank?.after ?? false },
        };
        out[out.indexOf(before)] = joined;
        lastRun.set(joined, t);
    }
    return out;
}

/** How much of a fill's box an outline drawn round it covers (the same box, give or take a stroke). */
const ROUND_THE_FILL = 0.9;

/** How far apart, as a share of the shorter one's height, two texts' middles may sit and still be one row. */
const ONE_ROW = 0.25;

/**
 * Texts in reading order: the level ones row by row, top to bottom (a text joins the row of the first one in it when
 * their middles are under a quarter of a line apart, `ONE_ROW`), each row left to right; the turned ones after them
 * (`byText`). Words drawn side by side on one row read left to right even where one sits a little lower than the
 * others, as a reader reads them (graphty's edge label and its head and tail labels, each placed by a rule of its own,
 * where Graphviz draws all three on one baseline: dot-specimen-edge-labels label-and-head-tail).
 * @param texts - the texts
 * @returns them, in reading order
 */
function readingOrder(texts: readonly PText[]): PText[] {
    const sorted = [...texts].sort(byText);
    const rows: PText[][] = [];
    for (const t of sorted.filter((x) => x.rotation === 0)) {
        const row = rows.at(-1);
        if (
            row !== undefined &&
            Math.abs(cy(row[0].box) - cy(t.box)) <= ONE_ROW * Math.min(bh(row[0].box), bh(t.box))
        ) {
            row.push(t);
        } else {
            rows.push([t]);
        }
    }
    return [
        ...rows.flatMap((row) => row.sort((a, b) => a.x - b.x || a.y - b.y)),
        ...sorted.filter((x) => x.rotation !== 0),
    ];
}

/**
 * Lines of one label, drawn as separate text elements, as one text.
 * @param texts - the lines
 * @param apart - two texts never joined into one line, whatever their places (see {@link apartAsGraphty})
 * @returns the label, or null when there are none
 */
export function mergeTexts(texts: readonly PText[], apart?: (a: PText, b: PText) => boolean): PText | null {
    if (texts.length === 0) {
        return null;
    }
    const lines = readingOrder(joinRuns(texts, apart));
    const first = lines[0];
    const box = union(lines.map((t) => t.box));
    return {
        ...first,
        content: lines.map((t) => t.content).join("\n"),
        box,
        x: cx(box),
        y: cy(box),
        lines: lines.flatMap((t) => t.lines ?? [t.box]),
        outline: lines.find((t) => t.outline)?.outline ?? null,
        background: lines.find((t) => t.background)?.background ?? null,
    };
}

/**
 * The program's words graphty draws as separate lines on one row, kept apart: whether words side by side are one
 * line of text or several is read once, off graphty's drawing, so a glyph box a little wider or narrower on one side
 * (graphty's DejaVu "a" against the oracle's Tahoma box, xgmml-specimen-images-charts-p7 bar-axis-label-font-size-20)
 * never groups the same words two ways. Words graphty draws on rows of their own are still joined where the program
 * runs them together, so a label graphty wraps that the program does not is still told.
 * @param picked - the program's text for each of graphty's lines, by the line's place in graphty's label
 * @param label - graphty's label
 * @returns whether two of the program's texts stay apart
 */
function apartAsGraphty(picked: readonly (Prim | undefined)[], label: PText | null): (a: PText, b: PText) => boolean {
    const rows = label === null ? [] : label.content.split("\n").filter((l) => norm(l) !== "");
    const boxes = label?.lines ?? [];
    if (rows.length !== picked.length || boxes.length !== picked.length) {
        return () => false;
    }
    const lineOf = new Map(picked.flatMap((p, i) => (p?.text ? [[p.text, i] as const] : [])));
    return (a, b) => {
        const [i, j] = [lineOf.get(a), lineOf.get(b)];
        return i !== undefined && j !== undefined && i !== j && sameLine(boxes[i], boxes[j]);
    };
}

/**
 * How far an arrowhead reaches along its edge's end direction and across it, and its shape class.
 * @param outline - the arrowhead's drawn points
 * @param path - the edge's path, source end first
 * @param end - which end it caps
 * @param look - how it is painted: whether it is filled, its color, and its shape class where the caller knows it
 *     (graphty's caps carry their mesh's shape name; an outline that is no polygon in drawing order cannot be read)
 * @param look.filled - whether it is filled
 * @param look.color - its color, or null
 * @param look.shape - its shape class, or undefined to read it off the outline
 * @param look.pieces - its subpaths, when it is drawn as several (read together where the outline makes no shape)
 * @returns the arrow
 */
export function measureArrow(
    outline: readonly Pt[],
    path: readonly Pt[],
    end: ArrowEnd,
    look: { filled: boolean; color: string | null; shape?: ArrowShape; pieces?: readonly (readonly Pt[])[] },
): PArrow {
    const { filled, color } = look;
    // one part-way along is measured along the line's direction where it is, source to target
    const RUNS: Record<ArrowEnd, () => readonly Pt[]> = {
        middle: () => middleRun(path),
        target: () => path,
        source: () => [...path].reverse(),
    };
    const pts = RUNS[end]();
    const tip = pts.at(-1) ?? [0, 0];
    const [back, front] = capRun(pts, outline) ?? [tip, tip];
    let dx = front[0] - back[0];
    let dy = front[1] - back[1];
    const len = Math.hypot(dx, dy);
    const box = boxOfPoints(outline);
    if (len < 1e-9 || outline.length === 0) {
        // no direction: the arrow's own box
        return {
            end,
            length: Math.max(bw(box), bh(box), 0),
            width: Math.max(0, Math.min(bw(box), bh(box))),
            filled,
            shape: look.shape ?? "other",
            color,
        };
    }
    dx /= len;
    dy /= len;
    [dx, dy] = stubAxis(outline, pts, [dx, dy]) ?? capAxis(outline, pts, [dx, dy]);
    const along = outline.map(([x, y]) => x * dx + y * dy);
    const across = outline.map(([x, y]) => -x * dy + y * dx);
    const at = areaCentroid(outline) ?? [cx(box), cy(box)];
    const [back0, front0] = [Math.min(...along), Math.max(...along)];
    const gap = lineGapUnder(along, across, tip, [dx, dy]);
    return {
        end,
        length: front0 - back0,
        width: Math.max(...across) - Math.min(...across),
        filled,
        shape: look.shape ?? shapeAlong(outline, look.pieces, [dx, dy]),
        color,
        at,
        ...(end === "middle" || gap === null ? {} : { lineGap: gap }),
    };
}

/** How far inside a node's box a shape's middle must lie to be inside it, and not on its outline, in pixels. */
const ON_OUTLINE_PX = 0.5;

/** How near two strokes' ends lie to be one fork of an arrowhead drawn in strokes, in pixels. */
const FORK_PX = 1;

/** The heads a program draws in strokes: a bar, an open arrow's arms, a crow's foot's tines. */
const STROKED_HEADS: ReadonlySet<ArrowShape> = new Set(["tee", "vee", "crow"]);

/** How far back from its line's end a bar may stand, in its own lengths: yEd's white_delta_bar, 21 back and 16 long. */
const BAR_REACH = 1.5;

/** How far off its line's middle a head's point may lie and still meet the line, at least, in pixels. */
const ON_LINE_PX = 1.5;

/**
 * The break between where a line stops and where its end's head first meets it, as a share of the head's length:
 * from the line's end to the head's point on the line nearest its back (within `ON_LINE_PX`, or a seventh of its
 * width), 0 where the line runs on to it or past it.
 * @param along - each of the head's points along the axis
 * @param across - each across it
 * @param end - where the line stops
 * @param dir - the axis, back to tip
 * @returns the share, or null for a head of no length or none on the line
 */
function lineGapUnder(along: readonly number[], across: readonly number[], end: Pt, dir: Pt): number | null {
    const [back, front] = [Math.min(...along), Math.max(...along)];
    const lineAt = -end[0] * dir[1] + end[1] * dir[0];
    const slack = Math.max(ON_LINE_PX, (Math.max(...across) - Math.min(...across)) / 7);
    const meets = along.filter((_, i) => Math.abs(across[i] - lineAt) <= slack);
    if (!(front - back > 1e-9) || meets.length === 0) {
        return null;
    }
    const stops = end[0] * dir[0] + end[1] * dir[1];
    return Math.min(1, Math.max(0, (Math.min(...meets) - stops) / (front - back)));
}

/**
 * An arrowhead's shape class along its axis: its outline's, or where that makes no shape and it is drawn in pieces
 * (one path of several subpaths, whose outline runs from one piece to the next), its pieces' together.
 * @param outline - the arrowhead's points
 * @param pieces - its subpaths, when it has them
 * @param dir - the axis, back to tip
 * @returns the class
 */
function shapeAlong(outline: readonly Pt[], pieces: readonly (readonly Pt[])[] | undefined, dir: Pt): ArrowShape {
    const whole = arrowShapeOf(outline, dir);
    return whole === "other" && pieces !== undefined && pieces.length > 1
        ? (piecedArrowShapeOf(pieces, dir) ?? whole)
        : whole;
}

/** The least distance a line's end direction is read over: past a coordinate's rounding. */
const END_RUN = 1;

/** How far a point of a cap may lie from its mirror image across an axis for the cap to be symmetric about it, px. */
const MIRROR_PX = 0.5;

/**
 * The direction of a line's last step when that step is shorter than END_RUN and turns across the run before it, and the
 * cap on the end lies behind the end and mirrors itself across the step: yEd clips a line at its node's outline and
 * aims the head along the line's last leg into the node, so a route run along the node's border and then into it
 * leaves only a hair of that leg (gml-synthetic-coverage 27->28: along the bottom of v26, then 0.02 px up into it, the
 * convex head under it pointing up). Read along the run before it, the head is lopsided.
 * @param outline - the cap's points
 * @param pts - the line, its end last
 * @param dir - the line's unit end direction over its run
 * @returns the step's unit direction, or null where the cap is read along the run
 */
function stubAxis(outline: readonly Pt[], pts: readonly Pt[], dir: Pt): Pt | null {
    const end = pts.at(-1);
    const from = [...pts].reverse().find((q) => end !== undefined && (q[0] !== end[0] || q[1] !== end[1]));
    if (end === undefined || from === undefined || outline.length < 3) {
        return null;
    }
    const step = Math.hypot(end[0] - from[0], end[1] - from[1]);
    const axis: Pt = [(end[0] - from[0]) / step, (end[1] - from[1]) / step];
    // a turn of under 45 degrees is the run's own direction, read well enough along the run; one of over 135 is a step
    // back, a rounding of where a curve ends (dot-real-depcruise: 0.0006 px back along a Graphviz spline)
    if (step >= END_RUN || Math.abs(axis[0] * dir[0] + axis[1] * dir[1]) > Math.SQRT1_2) {
        return null;
    }
    const behind = outline.every(([x, y]) => (x - end[0]) * axis[0] + (y - end[1]) * axis[1] <= ON_LINE_PX);
    const mirrored = outline.every(([x, y]) => {
        const off = -(x - end[0]) * axis[1] + (y - end[1]) * axis[0];
        const [mx, my] = [x + 2 * off * axis[1], y - 2 * off * axis[0]];
        return outline.some(([u, v]) => Math.hypot(u - mx, v - my) <= MIRROR_PX);
    });
    return behind && mirrored ? axis : null;
}

/**
 * The centroid of a closed outline's area (shoelace), which a point repeated or a side sampled more finely than
 * another does not move.
 * @param outline - the outline's points, in drawing order
 * @returns the centroid, or null for an outline of no area
 */
function areaCentroid(outline: readonly Pt[]): Pt | null {
    let [a, x, y] = [0, 0, 0];
    for (let i = 0; i < outline.length; i++) {
        const [p, q] = [outline[i], outline[(i + 1) % outline.length]];
        const cross = p[0] * q[1] - q[0] * p[1];
        a += cross;
        x += (p[0] + q[0]) * cross;
        y += (p[1] + q[1]) * cross;
    }
    return Math.abs(a) < 1e-9 ? null : [x / (3 * a), y / (3 * a)];
}

/**
 * The run of a line a cap on its end is read along, as the points it runs from and to. A cap drawn on beyond the
 * line's end (three quarters of its length or more ahead of it; Graphviz may set its back a pen's width behind the
 * end) points along the line's tangent there, as Graphviz sets an arrowhead on its spline's end: from the last point
 * at least END_RUN behind the end to the end. A cap the line runs into, or under, lies along the line where the cap
 * is, and points along the chord across it, as vis-network aims its arrowhead from a point a share of the curve back:
 * from half the cap's size (its box's longer side) before the line's point nearest the cap's middle to as far after
 * it, or the end. That chord also passes over a last step the line takes back under a dot centered on its end
 * (graphty's dot on a curved vis-network edge, `vis-network-specimen-mappings-bypass` edge-default) and over a line
 * vis-network runs on past its arrowhead to the node's middle (`json-vis-unix` 3 BSD -> 4 BSD). An edge's curve is read
 * as many short steps (128 by arc length), so a chord from a share of its points back runs tens of degrees off on a
 * spline that bends near its end (`dot-profile` main->fclose: 25 degrees, which read Graphviz's triangle as half an
 * arrow).
 * @param pts - the line, its end last
 * @param outline - the cap's points
 * @returns the run, or undefined for no line
 */
function capRun(pts: readonly Pt[], outline: readonly Pt[]): [Pt, Pt] | undefined {
    const end = pts.at(-1);
    const near = endBack(pts, END_RUN);
    if (end === undefined || near === undefined) {
        return undefined;
    }
    const len = Math.hypot(end[0] - near[0], end[1] - near[1]);
    const along = outline.map(
        ([x, y]) => ((x - end[0]) * (end[0] - near[0]) + (y - end[1]) * (end[1] - near[1])) / len,
    );
    if (outline.length === 0 || !(len > 0) || Math.max(...along) >= 0.75 * (Math.max(...along) - Math.min(...along))) {
        return [near, end];
    }
    const box = boxOfPoints(outline);
    const corner = lastLegUnder(pts, box);
    if (corner !== undefined) {
        return [corner, end];
    }
    const half = Math.max(bw(box), bh(box), END_RUN) / 2;
    const mid = areaCentroid(outline) ?? [cx(box), cy(box)];
    const gap = pts.map(([x, y]) => Math.hypot(x - mid[0], y - mid[1]));
    const at = gap.indexOf(Math.min(...gap));
    const before = endBack(pts.slice(0, at + 1), half) ?? pts[0];
    const after = endBack([...pts.slice(at)].reverse(), half) ?? end;
    return [before, after];
}

/** The most a straight leg's steps may turn off its last step, in radians: a coordinate's rounding along it. */
const LEG_TURN = Math.PI / 18;

/** The least a line turns under a cap, in radians, into the leg it ends on, for that leg to aim the cap. */
const CORNER_TURN = Math.PI / 4;

/**
 * Where the straight leg a line ends on starts, when the line turns a corner under a cap on its end into that leg and
 * the leg is at least END_RUN long: a program aims a head along the line's last leg however short it is (yEd's white
 * diamond on gml-synthetic-coverage 39->50, its line turning down into the node 1 px before its end, under the head's
 * middle; graphty's head on 19->30, past a corner rounded in steps of a few degrees), where a chord across the cap
 * would run along the leg before the corner. A curve that bends gently under its cap has no such corner.
 * @param pts - the line, its end last
 * @param box - the cap's box
 * @returns the leg's start, or undefined for no corner under the cap
 */
function lastLegUnder(pts: readonly Pt[], box: PBox): Pt | undefined {
    // the points that differ from the one after them, so a point repeated (yEd's doubled bends) makes no step of its own
    const at = pts.filter((q, i) => i === pts.length - 1 || q[0] !== pts[i + 1][0] || q[1] !== pts[i + 1][1]);
    const end = at.at(-1);
    const last = at.at(-2);
    if (end === undefined || last === undefined) {
        return undefined;
    }
    const unit = (u: Pt, v: Pt): Pt => {
        const len = Math.hypot(v[0] - u[0], v[1] - u[1]);
        return [(v[0] - u[0]) / len, (v[1] - u[1]) / len];
    };
    const dir = unit(last, end);
    let i = at.length - 2;
    while (i > 0) {
        const step = unit(at[i - 1], at[i]);
        if (step[0] * dir[0] + step[1] * dir[1] < Math.cos(LEG_TURN)) {
            break;
        }
        i--;
    }
    const start = at[i];
    if (i === 0 || Math.hypot(end[0] - start[0], end[1] - start[1]) < END_RUN || !inside(start, box, ON_LINE_PX)) {
        return undefined;
    }
    // the line where it comes out from under the cap, or its first point
    let j = i - 1;
    while (j > 0 && inside(at[j], box, ON_LINE_PX)) {
        j--;
    }
    // a turn of over 135 degrees is a step back, a rounding of where a curve ends under its cap (graphty's dot on a
    // curved vis-network edge steps back to the dot's middle), not a leg the cap is aimed along
    const into = unit(at[j], start);
    const turn = into[0] * dir[0] + into[1] * dir[1];
    return turn < Math.cos(CORNER_TURN) && turn > -Math.SQRT1_2 ? start : undefined;
}

/**
 * The last point of a line at least a distance behind its end, else its first.
 * @param pts - the line, its end last
 * @param reach - the distance
 * @returns the point, or undefined for no line
 */
function endBack(pts: readonly Pt[], reach: number): Pt | undefined {
    const end = pts.at(-1);
    if (end === undefined) {
        return undefined;
    }
    for (let i = pts.length - 2; i >= 0; i--) {
        if (Math.hypot(pts[i][0] - end[0], pts[i][1] - end[1]) >= reach) {
            return pts[i];
        }
    }
    return pts[0];
}

/** How closely a cap's tip and its middle must agree on its axis for it to count as symmetric about it. */
const CAP_AXIS_AGREE = (5 * Math.PI) / 180;

/**
 * The axis of a pointed cap symmetric about the line from a point through its tip: the unit direction from the cap's
 * middle (the centroid of its area, which a repeated closing point does not move) to its farthest point from the point,
 * when every point away from that tip lies well behind it (a box's or a tee's two front corners do not, nor an inverted
 * triangle's or a crow's) and the middle lies on the line from the point to the tip, within CAP_AXIS_AGREE.
 * @param pts - the cap's points
 * @param end - the point
 * @returns the direction, or null for a cap that is not so
 */
function pointedAxis(pts: readonly Pt[], end: Pt): Pt | null {
    const dist = pts.map(([x, y]) => Math.hypot(x - end[0], y - end[1]));
    const reach = Math.max(...dist);
    if (!(reach > 1e-9)) {
        return null;
    }
    const tip = pts[dist.indexOf(reach)];
    const axis: Pt = [(tip[0] - end[0]) / reach, (tip[1] - end[1]) / reach];
    const along = pts.map(([x, y]) => (x - end[0]) * axis[0] + (y - end[1]) * axis[1]);
    const length = reach - Math.min(...along);
    const pointed = pts.every(
        (p, i) => Math.hypot(p[0] - tip[0], p[1] - tip[1]) <= 0.25 * length || along[i] <= reach - 0.25 * length,
    );
    const mid = areaCentroid(pts);
    const off =
        mid === null ? Math.PI : Math.abs(Math.atan2(mid[1] - end[1], mid[0] - end[0]) - Math.atan2(axis[1], axis[0]));
    if (mid === null || !pointed || Math.min(off, 2 * Math.PI - off) > CAP_AXIS_AGREE) {
        return null;
    }
    // through its own middle: the point is only near the axis where a line's end is itself read roughly (a zigzag's
    // fitted axis, cx-syn-mappings 342->345: 6 degrees off a flat diamond's, which makes no shape of it)
    const own = Math.hypot(tip[0] - mid[0], tip[1] - mid[1]);
    return own > 1e-9 ? [(tip[0] - mid[0]) / own, (tip[1] - mid[1]) / own] : axis;
}

/**
 * A closed outline's corners: its points with each repeat (a closing point, a point drawn twice) dropped.
 * @param pts - the outline's points
 * @returns its corners, in drawing order
 */
function cornersOf(pts: readonly Pt[]): Pt[] {
    return pts.filter((p, i) => pts.findIndex((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < 1e-6) === i);
}

/**
 * The axis of an inverted triangle drawn on from a line's end, its point on the line ahead of the end: the unit
 * direction from the end to the middle of its two far corners, when those lie about as far from the end (within a
 * tenth), its point lies on that line (within a twentieth of the reach, and no more than a quarter of it behind the
 * end) and the cap's middle lies on it, within
 * CAP_AXIS_AGREE. Graphviz's `inv` on a spline that kinks at its end (dot-synth-edges-clusters c7_1 -> c8_0: the
 * line's last sampled run is 30 degrees off the head) was read along the kinked run, which makes no shape of it; and
 * Graphviz lays every part of a head of several (`invdot`, `invnormal`) along the line from the spline's end to the
 * node, up to 4 degrees off the spline's own end direction, where the `inv` against the node, its point a disc's
 * length past the line's end, read as half an arrow.
 * @param pts - the cap's points
 * @param end - the point
 * @returns the direction, or null for a cap that is not so
 */
function invertedAxis(pts: readonly Pt[], end: Pt): Pt | null {
    const corners = cornersOf(pts);
    if (corners.length !== 3) {
        return null;
    }
    const byDist = [...corners].sort(
        (a, b) => Math.hypot(a[0] - end[0], a[1] - end[1]) - Math.hypot(b[0] - end[0], b[1] - end[1]),
    );
    const [near, a, b] = byDist;
    const [da, db] = [a, b].map((p) => Math.hypot(p[0] - end[0], p[1] - end[1]));
    const back: Pt = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const reach = Math.hypot(back[0] - end[0], back[1] - end[1]);
    const mid = areaCentroid(pts);
    if (mid === null || !(reach > 1e-9) || Math.abs(da - db) > 0.1 * Math.max(da, db)) {
        return null;
    }
    const axis: Pt = [(back[0] - end[0]) / reach, (back[1] - end[1]) / reach];
    // its point on the line from the end to its back: ahead of the end, or on it for a lone `inv`, up to a quarter of
    // the reach behind it (a wide pen runs the line on past the point: dot-real-depcruise's `inv` at penwidth 2)
    const [nx, ny] = [near[0] - end[0], near[1] - end[1]];
    if (Math.abs(nx * axis[1] - ny * axis[0]) > 0.05 * reach || nx * axis[0] + ny * axis[1] < -0.25 * reach) {
        return null;
    }
    const off = Math.abs(Math.atan2(mid[1] - end[1], mid[0] - end[0]) - Math.atan2(axis[1], axis[0]));
    return Math.min(off, 2 * Math.PI - off) <= CAP_AXIS_AGREE ? axis : null;
}

/**
 * The axis of half an arrow drawn on from a line's end, one corner on the end: the unit direction from the end to its
 * farthest corner (its tip), when its third corner lies at its back (within a quarter of its length), off to one side
 * by at least a fifth of its length. Graphviz's `rnormal` and `lnormal` keep the side along the line from the end to the
 * tip; on a polyline route whose last run (under a pixel) turns 16 degrees off the run before it
 * (dot-synth-edges-clusters c1_4 -> f9, `ornormal`), the line's end direction is read over the run before, which made
 * a whole triangle of it.
 * @param pts - the cap's points
 * @param end - the line's end
 * @returns the direction, or null for a cap that is not so
 */
function halfAxis(pts: readonly Pt[], end: Pt): Pt | null {
    const corners = cornersOf(pts);
    if (corners.length !== 3) {
        return null;
    }
    const [on, side, tip] = [...corners].sort(
        (a, b) => Math.hypot(a[0] - end[0], a[1] - end[1]) - Math.hypot(b[0] - end[0], b[1] - end[1]),
    );
    const reach = Math.hypot(tip[0] - end[0], tip[1] - end[1]);
    if (!(reach > 1e-9) || Math.hypot(on[0] - end[0], on[1] - end[1]) > 0.1 * reach) {
        return null;
    }
    const axis: Pt = [(tip[0] - end[0]) / reach, (tip[1] - end[1]) / reach];
    const [sx, sy] = [side[0] - end[0], side[1] - end[1]];
    return sx * axis[0] + sy * axis[1] <= 0.25 * reach && Math.abs(sx * axis[1] - sy * axis[0]) >= 0.2 * reach
        ? axis
        : null;
}

/** How far from square a rectangle's corners may be, as the cosine of the angle between its sides. */
const SQUARE_CORNER = 0.035;

/** How far off the line's end direction a rectangle's own axis may lie and still be read as the cap's. */
const SQUARE_AXIS_TURN = (20 * Math.PI) / 180;

/**
 * The axis of a cap drawn as a rectangle (a box, a bar), as it is drawn: the one of its two side directions nearest the
 * line's end direction, within SQUARE_AXIS_TURN. Graphviz lays a head of several parts along the line from the
 * spline's end to the node, up to 5 degrees off the spline's own end direction (dot-synth-edges-clusters c6_1 -> c5_1,
 * `lteeoldiamond`), and a bar as short as `ltee`'s, read 5 degrees off its own frame, has no full width at its ends and
 * read as half an arrow.
 * @param pts - the cap's points
 * @param dir - the line's unit end direction
 * @returns the direction, or null for a cap that is no rectangle
 */
function squareAxis(pts: readonly Pt[], dir: Pt): Pt | null {
    const corners = cornersOf(pts);
    if (corners.length !== 4) {
        return null;
    }
    const sides = corners.map((p, i): Pt => {
        const q = corners[(i + 1) % 4];
        return [q[0] - p[0], q[1] - p[1]];
    });
    const lengths = sides.map(([x, y]) => Math.hypot(x, y));
    if (!lengths.every((l) => l > 1e-9)) {
        return null;
    }
    const square = sides.every(
        (u, i) =>
            Math.abs(u[0] * sides[(i + 1) % 4][0] + u[1] * sides[(i + 1) % 4][1]) <=
            SQUARE_CORNER * lengths[i] * lengths[(i + 1) % 4],
    );
    if (!square) {
        return null;
    }
    const [ux, uy] = [sides[0][0] / lengths[0], sides[0][1] / lengths[0]];
    // the side, or the one square to it, that runs nearest the line, pointing the way the line does
    const candidates: Pt[] = [
        [ux, uy],
        [-uy, ux],
    ].map(([x, y]): Pt => (x * dir[0] + y * dir[1] < 0 ? [-x, -y] : [x, y]));
    const axis = candidates.reduce((best, c) =>
        c[0] * dir[0] + c[1] * dir[1] > best[0] * dir[0] + best[1] * dir[1] ? c : best,
    );
    return Math.acos(Math.min(1, axis[0] * dir[0] + axis[1] * dir[1])) <= SQUARE_AXIS_TURN ? axis : null;
}

/**
 * The direction a cap points in. A cap drawn on from where its line stops (its back on the line's end) points along
 * its own axis, which need not be the line's end direction: Gephi ends an arc short of its node and aims the arrowhead
 * from there at the node's center, about 14 degrees off the arc's end on `gexf-specimen-arrows-p4` (34 on a short arc
 * between large nodes, `gexf-graphology-rio` ncs337->ncs291), and Graphviz draws the arrowhead of an edge whose `pos`
 * names an end point (`e,x,y`, `s,x,y`) from the spline's end to that point, at any angle to the spline
 * (`dot-specimen-edges-lines-p11` pos-arrow-both-points: 65 degrees). The axis is from the line's end through the cap's
 * tip when the cap is pointed and symmetric about that axis (`pointedAxis`), from the end to an inverted triangle's
 * back (`invertedAxis`), from the end to the tip of half an arrow with a corner on the end (`halfAxis`), or along a
 * rectangle's own side nearest the line (`squareAxis`), when it lies ahead of the line's end (a back corner may poke
 * behind it by under a third of its length), and the line three quarters of its length behind its end lies behind it
 * and outside it; otherwise -- a cap the line runs into, any other shape -- along the line where the cap is
 * (`capRun`).
 * @param outline - the cap's drawn points
 * @param line - the line, its end last
 * @param dir - the line's unit end direction
 * @returns the unit direction to read the cap along
 */
function capAxis(outline: readonly Pt[], line: readonly Pt[], dir: Pt): Pt {
    const end = line.at(-1);
    if (end === undefined) {
        return dir;
    }
    const axis =
        pointedAxis(outline, end) ?? invertedAxis(outline, end) ?? halfAxis(outline, end) ?? squareAxis(outline, dir);
    if (axis === null) {
        return dir;
    }
    const along = outline.map(([x, y]) => (x - end[0]) * axis[0] + (y - end[1]) * axis[1]);
    const length = Math.max(...along) - Math.min(...along);
    // three quarters of its length back: inside a cap the line runs into, outside one drawn on from where it stops,
    // even where the cap's back sits a little behind the line's end (Graphviz moves an arrowhead back by part of a
    // wide pen: 1.8 px on `dot-specimen-edges-lines-p11`)
    const behind = endBack(line, 0.75 * length) ?? end;
    const before = (behind[0] - end[0]) * axis[0] + (behind[1] - end[1]) * axis[1] < 0;
    // or stopped on one of its corners, its notch: yEd cuts a curved line where its standard head
    // begins and aims the head from there at the node, its back corners well behind the cut and up to 10 degrees off
    // the flattened curve's last run (yed-graphml-specimen-edges-lines arc-fixed-height-20, bezier)
    const notched = outline.some(([x, y]) => Math.hypot(x - end[0], y - end[1]) <= ON_LINE_PX);
    return (Math.min(...along) >= -0.3 * length || notched) && before && !inPolygon(behind, outline) ? axis : dir;
}

/**
 * A line's middle by its length, as the two points either side of it, source side first.
 * @param path - the line, source end first
 * @returns the points
 */
function middleRun(path: readonly Pt[]): Pt[] {
    const kept = middles.get(path);
    if (kept !== undefined) {
        return [...kept];
    }
    const run = ((): Pt[] => {
        const at = pointAlong(path, 0.5);
        let left = pathLength(path) / 2;
        for (let i = 1; i < path.length; i++) {
            const step = Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]);
            if (left <= step) {
                return [path[i - 1], at, path[i]];
            }
            left -= step;
        }
        return [...path];
    })();
    middles.set(path, run);
    return [...run];
}

/**
 * The point a share of the way along a line, by its length.
 * @param path - the line
 * @param share - 0 at its first point, 1 at its last
 * @returns the point
 */
function pointAlong(path: readonly Pt[], share: number): Pt {
    let left = pathLength(path) * share;
    for (let i = 1; i < path.length; i++) {
        const [a, b] = [path[i - 1], path[i]];
        const step = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (left <= step && step > 0) {
            const t = left / step;
            return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
        }
        left -= step;
    }
    return path.at(-1) ?? [0, 0];
}

/**
 * An arrowhead primitive as an arrow: filled where it is painted in something other than the canvas behind it (a
 * hollow arrowhead is often filled white, or painted as a ring: `outlinePaintedAsFill`), its color its fill's where
 * filled and its outline's otherwise (none, for a hollow one drawn with no outline of its own).
 * @param p - the primitive
 * @param path - the edge's path, source end first
 * @param end - which end it caps
 * @param background - the canvas color
 * @returns the arrow
 */
function arrowFrom(p: Prim, path: readonly Pt[], end: ArrowEnd, background: string): PArrow {
    // as opaque as its outline, at least half: a translucent edge's arrow (Graphviz's #00000033) is faint all over,
    // fill and outline alike, where a hollow one's faint fill sits under an outline painted at full strength
    const solid = 0.5 * (p.stroke?.opacity ?? p.fill?.opacity ?? 1);
    const filled = p.fill !== null && p.fill.opacity >= solid && deltaE(p.fill.color, background) > 3;
    const arrow = measureArrow(p.points, path, end, {
        filled,
        color: filled ? (p.fill?.color ?? null) : (p.stroke?.color ?? null),
        ...(p.subpaths === undefined ? {} : { pieces: p.subpaths }),
    });
    // a bar drawn as a stroke across the line (yEd's dash and t_shape) is solid, as long as its stroke is wide
    if (arrow.shape === "tee" && p.stroke !== null && arrow.length < p.stroke.width) {
        return { ...arrow, length: p.stroke.width, filled: true, color: p.stroke.color };
    }
    // a cross has no inside to fill: it is its strokes, whatever fill the program gave them (yEd black, yEd Live none)
    if (arrow.shape === "cross" && p.stroke !== null) {
        return { ...arrow, filled: true, color: p.stroke.color };
    }
    // half an arrow drawn as a thin strip is one open stroked barb (Cytoscape desktop's HALF_TOP), not a filled wedge
    return arrow.shape === "half" && arrow.filled && strokedBarb(p.points) ? { ...arrow, filled: false } : arrow;
}

/**
 * A path carried on to the tip of the arrowhead at one end, when the program stopped the line at
 * the arrow's base (Graphviz does), so its route is judged to the same place graphty's is: graphty
 * reports an edge as ending at its arrow's tip. It is carried along the head's axis, which runs through the tip.
 * A head drawn with a stroke ends where its stroke does, past its outline's tip (`strokeReach`).
 * @param path - the edge's path, source end first
 * @param outline - the arrowhead's points
 * @param end - which end it caps
 * @param stroke - the arrowhead's stroke, or null for a head drawn by its fill alone
 * @returns the path, extended when the tip lies beyond its end
 */
export function extendToTip(
    path: readonly Pt[],
    outline: readonly Pt[],
    end: "source" | "target",
    stroke: PStroke | null = null,
): Pt[] {
    const pts = end === "target" ? [...path] : [...path].reverse();
    const last = pts.at(-1);
    const run = capRun(pts, outline);
    if (last === undefined || run === undefined || outline.length === 0) {
        return [...path];
    }
    const [back, front] = run;
    const len = Math.hypot(front[0] - back[0], front[1] - back[1]);
    if (len < 1e-9) {
        return [...path];
    }
    // along the head's own axis where it has one (capAxis): Gephi aims a curved edge's head from the arc's end at the
    // node, so carried on along the arc's end tangent the line ends 9 px off the tip (gexf-specimen-arrows-p2 weight-4)
    const [dx, dy] = capAxis(outline, pts, [(front[0] - back[0]) / len, (front[1] - back[1]) / len]);
    const along = (q: Pt): number => (q[0] - last[0]) * dx + (q[1] - last[1]) * dy;
    // the head's reach along the line, on the line: a flat head (a tee's bar, a half circle) has its farthest points at
    // its corners, beside the line, and a line bent to one of them reads as curved
    const tipReach = Math.max(...outline.map(along));
    const reach = tipReach + strokeReach(outline, [dx, dy], last, tipReach, stroke);
    if (reach > 0.5) {
        pts.push([last[0] + dx * reach, last[1] + dy * reach]);
    }
    return end === "target" ? pts : pts.reverse();
}

/** SVG's default `stroke-miterlimit`: a sharper corner is drawn beveled. */
const MITER_LIMIT = 4;

/** How far behind a head's tip a point of its outline must lie to say how sharp the tip is, in the side's units. */
const TIP_LEVEL = 0.25;

/**
 * How far a head's stroke reaches past its outline's tip, along its axis. A stroke wider than a pixel draws the tip on
 * past the outline: Graphviz moves a thick-stroked arrowhead back so the stroke's mitered point, not the outline's,
 * lands where the line ends (dot-real-linux-kernel `HI -> HI_`, penwidth 5: the outline's tip 6.2 points short of
 * it), where graphty draws its head's tip. Only a pointed head's mitered corner is read, w/2/sin(a) for a half
 * angle a: a round, beveled or flat front reaches at most half the stroke past its outline, which programs place
 * either way (Cytoscape desktop strokes a ring head across its node's outline, associate-lineless-edges).
 * @param outline - the head's points
 * @param dir - its axis, back to tip
 * @param from - a point on the axis
 * @param tip - the outline's reach along the axis from that point
 * @param stroke - the head's stroke, or null
 * @returns the reach past the tip, 0 for an unstroked head
 */
function strokeReach(outline: readonly Pt[], dir: Pt, from: Pt, tip: number, stroke: PStroke | null): number {
    if (stroke === null || !(stroke.width > 0) || stroke.join !== undefined) {
        return 0;
    }
    // pointed as seen from well behind it on its axis: the line's end may lie a rounding past the outline's tip
    const span = Math.max(...outline.map(([x, y]) => Math.hypot(x - from[0], y - from[1])));
    if (pointedAxis(outline, [from[0] - dir[0] * 2 * span, from[1] - dir[1] * 2 * span]) === null) {
        return 0;
    }
    const half = stroke.width / 2;
    // the corner's half angle at the tip: the steepest the outline falls away from it, across over back, which on a
    // triangle is its sides' slope and on a flat front nearly square (points level with the tip are a rounding off it)
    let slope = 0;
    for (const [x, y] of outline) {
        const back = tip - ((x - from[0]) * dir[0] + (y - from[1]) * dir[1]);
        const across = Math.abs((x - from[0]) * -dir[1] + (y - from[1]) * dir[0]);
        if (back > TIP_LEVEL) {
            slope = Math.max(slope, across / back);
        }
    }
    const sin = slope / Math.hypot(1, slope);
    return sin > 0 && 1 / sin <= MITER_LIMIT ? half / sin : 0;
}

/** How far outside an arrowhead's outline a point of its line may lie and still be under it: a coordinate's rounding. */
const COVER_SLACK = 0.5;

/**
 * A line wholly under its one arrowhead: the end the arrowhead caps and the edge's route, source end first. Pajek 6.02
 * runs an arc from its source to its arrowhead's back, the tip 1 px off the target's outline, so under a large
 * arrowhead a short arc is a stub that runs from the source back to the arrowhead's back, behind the source's center
 * or inside its outline (`pajek-synth-lines` 25 -> 26 under `s 5`, 14 -> 15 with `h1 -1 h2 -1`), and the arrowhead's
 * middle is nearer the line's source end than its target end. The line's end at the arrowhead's back is the farther
 * from the tip, and the arrowhead caps it; what a reader sees of the edge is the arrowhead, from its back to its tip.
 * @param outline - the arrowhead's points
 * @param line - the line, source end first
 * @returns the end and the route, or null for a line that shows beyond its arrowhead
 */
function coveredLine(
    outline: readonly Pt[],
    line: readonly Pt[],
    tipAt?: (tip: Pt, mid: Pt) => "source" | "target" | null,
): { end: "source" | "target"; points: Pt[] } | null {
    const gap = (a: Pt, b: Pt): number => Math.hypot(a[0] - b[0], a[1] - b[1]);
    // inside it, or on one of its corners (the line's end on the arrowhead's notch)
    const under = (q: Pt): boolean => inPolygon(q, outline) || outline.some((c) => gap(q, c) <= COVER_SLACK);
    const mid = areaCentroid(outline);
    if (line.length < 2 || outline.length < 3 || mid === null || !line.every(under)) {
        return null;
    }
    const tip = outline.reduce((best, q) => (gap(q, mid) > gap(best, mid) ? q : best));
    const [first, last] = [line[0], line.at(-1) ?? line[0]];
    const far = gap(last, tip) >= gap(first, tip) ? last : first;
    // the way it points, where the edge's two nodes are known, says which end it caps: Graphviz runs a stub of a few
    // pixels under its arrowhead from the source toward the tip (dot-real-softmaint odfpr1_0_3t_18 -> 371187), its end
    // at the arrowhead's back the nearer the tip
    const end = tipAt?.(tip, mid) ?? (far === last ? "target" : "source");
    return end === "target" ? { end, points: [far, tip] } : { end, points: [tip, far] };
}

/**
 * Whether a primitive is an open stroke bent like part of a circle (bulging from its chord by a fifth of it up to
 * all of it): an arrowhead drawn as a stroke, where it caps a line's end.
 * @param p - the primitive
 * @returns true for such a stroke
 */
function strokedArc(p: Prim): boolean {
    if (p.kind !== "path" || p.closed || p.fill !== null || p.stroke === null || p.points.length < 5) {
        return false;
    }
    const [a, b] = [p.points[0], p.points.at(-1) ?? p.points[0]];
    const chord = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (chord <= 0) {
        return false;
    }
    const bulge = Math.max(
        ...p.points.map((q) => Math.abs((b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0])) / chord),
    );
    if (bulge < 0.2 * chord || bulge > chord) {
        return false;
    }
    // round, not bent at a corner (an open arrow's two strokes): every point as far from the circle through its two
    // ends and its middle point as the ends are, within a tenth
    const m = p.points[Math.floor(p.points.length / 2)];
    const d = 2 * (a[0] * (m[1] - b[1]) + m[0] * (b[1] - a[1]) + b[0] * (a[1] - m[1]));
    if (Math.abs(d) < 1e-9) {
        return false;
    }
    const sq = (q: Pt): number => q[0] * q[0] + q[1] * q[1];
    const ux = (sq(a) * (m[1] - b[1]) + sq(m) * (b[1] - a[1]) + sq(b) * (a[1] - m[1])) / d;
    const uy = (sq(a) * (b[0] - m[0]) + sq(m) * (a[0] - b[0]) + sq(b) * (m[0] - a[0])) / d;
    const r = Math.hypot(a[0] - ux, a[1] - uy);
    return p.points.every((q) => Math.abs(Math.hypot(q[0] - ux, q[1] - uy) - r) <= 0.1 * r);
}

/**
 * Splits a Graphviz edge title (`a->b`, `a--b`, `a:port->b`) into its ends: the split, and the
 * port stripping, that name known nodes; an id may itself hold `->`, `--` or `:`.
 * @param title - the title
 * @param known - the node ids the drawing names
 * @returns the ends, or null
 */
function endsOfTitle(title: string, known: ReadonlySet<string>): [string, string] | null {
    const resolve = (s: string): string | null => {
        const t = s.trim();
        if (known.has(t)) {
            return t;
        }
        // a port is `node:port` or `node:port:compass`
        for (let i = t.lastIndexOf(":"); i > 0; i = t.lastIndexOf(":", i - 1)) {
            if (known.has(t.slice(0, i))) {
                return t.slice(0, i);
            }
        }
        return null;
    };
    let first: [string, string] | null = null;
    for (const m of title.matchAll(/->|--/g)) {
        const a = title.slice(0, m.index);
        const b = title.slice(m.index + 2);
        first ??= [a.trim(), b.trim()];
        const ra = resolve(a);
        const rb = resolve(b);
        if (ra !== null && rb !== null) {
            return [ra, rb];
        }
    }
    return first;
}

/**
 * One markup-named edge's primitives split into the edges they draw. Gephi names an edge by its two end nodes only
 * (`class="id_<source> id_<target>"`), so two parallel edges it keeps apart (edges of different kinds) share one name:
 * each draws its own line, and its own arrowhead after it. Gephi draws an edge as one path, so several paths under
 * one Gephi name are several edges, each with the arrowhead of its place; anything else stays one edge.
 * @param ps - the primitives the markup names one edge
 * @returns the primitives of each edge
 */
function parallelEdges(ps: readonly Prim[]): Prim[][] {
    // Gephi's name: its two ends and nothing else (Pajek's names carry the line's place after an "@")
    const hint = ps[0]?.hint;
    const gephi = hint?.ends !== undefined && hint.key === hint.id;
    const lines = gephi ? ps.filter((p) => p.kind === "path") : [];
    if (lines.length < 2) {
        return [[...ps]];
    }
    const heads = ps.filter((p) => p.kind === "shape");
    const rest = ps.filter((p) => p.kind !== "path" && p.kind !== "shape");
    return lines.map((line, i) => {
        let own: Prim[] = [];
        if (heads.length === lines.length) {
            own = [heads[i]];
        } else if (i === 0) {
            own = heads;
        }
        return [line, ...own, ...(i === 0 ? rest : [])];
    });
}

/**
 * Whether a closed shape of an edge's markup is drawn round words of the same edge: a box behind or round its label.
 * @param p - the shape
 * @param part - the edge's primitives
 * @returns true for a label's box
 */
function labelDress(p: Prim, part: readonly Prim[]): boolean {
    return (
        p.text === null &&
        p.closed &&
        part.some((t) => t.text !== null && t.text.content.trim() !== "" && within(t.box, p.box))
    );
}

/** Whether two points are one joint. */
const joint = (a: Pt | undefined, b: Pt | undefined): boolean =>
    a !== undefined && b !== undefined && Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.05;

/**
 * Open pieces of one width laid end to end, each the right way round, from the first in document order that has a
 * free end; null unless every piece is on the one chain.
 * @param open - the pieces
 * @returns each piece with its points in chain order, or null
 */
function chainOf(open: readonly Prim[]): { piece: Prim; points: Pt[] }[] | null {
    const free = (p: Prim, at: Pt | undefined): boolean =>
        !open.some((q) => q !== p && (joint(q.points[0], at) || joint(q.points.at(-1), at)));
    const first = open.find((p) => free(p, p.points[0]) || free(p, p.points.at(-1)));
    if (first === undefined) {
        return null;
    }
    const chain = [{ piece: first, points: free(first, first.points[0]) ? first.points : [...first.points].reverse() }];
    const left = new Set(open.filter((p) => p !== first));
    for (let tail = chain[0].points.at(-1); left.size > 0; tail = chain.at(-1)?.points.at(-1)) {
        const next = [...left].find((q) => joint(q.points[0], tail) || joint(q.points.at(-1), tail));
        if (next === undefined) {
            return null;
        }
        left.delete(next);
        chain.push({ piece: next, points: joint(next.points[0], tail) ? next.points : [...next.points].reverse() });
    }
    return chain;
}

/**
 * One route drawn as open paths of one width laid end to end: Graphviz's colored segments (`color="red;0.3:blue"`,
 * emit.c `splitBSpline`), each piece in the next color, and an orthogonal route with rounded corners (`radius`), its
 * straight runs and its corners drawn apart. Read as one line; when its pieces differ in color, its stroke runs
 * through the colors with a hard switch at each joint, as a gradient along the line, its first color the line's.
 * @param part - an edge's primitives
 * @returns the line and the pieces it joins, or null when the edge is not drawn so
 */
export function segmentedLine(part: readonly Prim[]): { line: Prim; pieces: ReadonlySet<Prim> } | null {
    const open = part
        .filter((p) => p.kind === "path" && !p.closed && p.fill === null && p.stroke !== null)
        .sort((a, b) => a.index - b.index);
    const width = open[0]?.stroke?.width;
    const chain = open.length < 2 || open.some((p) => p.stroke?.width !== width) ? null : chainOf(open);
    const stroke = chain?.[0].piece.stroke ?? null;
    // A stroked arc at either end is a cap on the line's tip (Graphviz's `curve` arrowhead on its stem), not a corner
    // between two runs; and pieces all of one color are one route only with a corner drawn between two runs
    // (Graphviz's `radius`): a stub alone on a line's end is an arrowhead's stem (Graphviz's `tee`).
    const capped = chain !== null && [chain[0], chain.at(-1)].some((c) => c !== undefined && strokedArc(c.piece));
    const oneColor = chain?.every((c) => c.piece.stroke?.color === stroke?.color) ?? true;
    if (chain === null || stroke === null || capped || (oneColor && chain.length < 3)) {
        return null;
    }
    const points = chain.flatMap((c, i) => (i === 0 ? c.points : c.points.slice(1)));
    const total = pathLength(points);
    const stops: PStop[] = [];
    let at = 0;
    for (const { piece, points: run } of chain) {
        const color = piece.stroke?.color ?? stroke.color;
        const opacity = piece.stroke?.opacity ?? 1;
        stops.push({ offset: at / total, color, opacity });
        at += pathLength(run);
        stops.push({ offset: at / total, color, opacity });
    }
    const end = points.at(-1) ?? points[0];
    const angle = (Math.atan2(end[1] - points[0][1], end[0] - points[0][0]) * 180) / Math.PI;
    const painted = stops.some((stop) => stop.color !== stroke.color);
    const line: Prim = {
        ...chain[0].piece,
        points,
        box: boxOfPoints(points),
        stroke: {
            ...chain[0].piece.stroke,
            ...stroke,
            ...(painted ? { gradient: { kind: "linear", stops, angle } } : {}),
        },
    };
    return { line, pieces: new Set(open) };
}

/**
 * The parallel strands an edge's line is drawn as (Graphviz's color list with no fractions, `color="red:green:blue"`,
 * emit.c `emit_edge_graphics`: one open path per color, each the route moved sideways a fixed step, 2 points apart):
 * the open unfilled paths as wide as the line that run its length beside it, every point of each within a few widths
 * of it, the line among them, in the order drawn.
 * @param part - an edge's primitives
 * @param line - the line read from them
 * @returns the strands, or null for fewer than two
 */
export function parallelStrands(part: readonly Prim[], line: Prim): Prim[] | null {
    const width = line.stroke?.width ?? Number.NaN;
    const candidates = part.filter(
        (p) =>
            p.kind === "path" &&
            !p.closed &&
            p.fill === null &&
            p.stroke !== null &&
            Math.abs(p.stroke.width - width) <= 1e-6 * Math.max(1, width),
    );
    if (!(width > 0) || candidates.length < 2 || !candidates.includes(line)) {
        return null;
    }
    // the strands are laid a step apart, about a pen's width or two, so all of them lie within that of the line
    const reach = 2 * width * candidates.length;
    const total = pathLength(line.points);
    const near = (a: Pt | undefined, b: Pt | undefined): boolean =>
        a !== undefined && b !== undefined && Math.hypot(a[0] - b[0], a[1] - b[1]) <= reach;
    const beside = (q: Prim): boolean =>
        q === line ||
        (Math.abs(pathLength(q.points) - total) <= 0.2 * total &&
            near(q.points[0], line.points[0]) &&
            near(q.points.at(-1), line.points.at(-1)) &&
            q.points.every((pt) => distanceToPolyline(pt, line.points) <= reach));
    const strands = candidates.filter(beside).sort((a, b) => a.index - b.index);
    return strands.length >= 2 ? strands : null;
}

/**
 * How far a point lies from a polyline.
 * @param pt - the point
 * @param pts - the polyline
 * @returns the distance
 */
function distanceToPolyline(pt: Pt, pts: readonly Pt[]): number {
    let best = pts.length > 0 ? Math.hypot(pt[0] - pts[0][0], pt[1] - pts[0][1]) : Infinity;
    for (let i = 1; i < pts.length; i++) {
        const [ax, ay] = pts[i - 1];
        const [dx, dy] = [pts[i][0] - ax, pts[i][1] - ay];
        const len2 = dx * dx + dy * dy;
        const t = len2 > 0 ? Math.max(0, Math.min(1, ((pt[0] - ax) * dx + (pt[1] - ay) * dy) / len2)) : 0;
        best = Math.min(best, Math.hypot(pt[0] - (ax + t * dx), pt[1] - (ay + t * dy)));
    }
    return best;
}

const longestPath = (prims: readonly Prim[]): Prim | undefined => {
    const lines = prims.filter((p) => p.kind === "path" || (p.closed && p.fill === null));
    const reach = Math.max(0, ...lines.filter((p) => !p.closed).map((p) => pathLength(p.points)));
    // a closed outline with no fill is a line drawn as a ring (a route round a node), but one no wider across than an
    // open line beside it runs is a mark at that line's end: the open dot of a stacked head (Graphviz's normalnoneodot,
    // whose ring ran longer than its short edge's line and was read as the line), not the line
    return lines
        .filter((p) => !p.closed || reach < Math.hypot(bw(p.box), bh(p.box)))
        .sort((a, b) => pathLength(b.points) - pathLength(a.points) || a.index - b.index)[0];
};

/**
 * An edge's line drawn as one filled outline with no stroke (Graphviz's style=tapered, `taperedOutline`), as the line
 * it draws: its axis, as wide as the outline at its widest, in its fill.
 * @param part - the primitives the markup names one edge, none of them a line
 * @returns the line and the outline it was read from, or null when none is drawn so
 */
function taperedLine(part: readonly Prim[]): { line: Prim; outline: Prim } | null {
    for (const p of part) {
        const band = p.kind === "shape" && p.fill !== null && p.stroke === null ? taperedOutline(p.points) : null;
        if (band !== null && p.fill !== null) {
            const line: Prim = {
                ...p,
                kind: "path",
                closed: false,
                points: band.route ?? band.ends,
                fill: null,
                stroke: {
                    color: p.fill.color,
                    opacity: p.fill.opacity,
                    width: band.width ?? Number.NaN,
                    dash: null,
                    dashClass: band.dashClass,
                    painted: true,
                },
            };
            return { line, outline: p };
        }
    }
    return null;
}

// A drawing's point lists are never changed once read, so what is measured along one is kept by the list: matching
// a shape against every line's ends and middle asks again for each shape (json-vis-siblings: about 400 shapes against
// 284 curves of 128 points each, measured afresh over 2 s of its 7 s story, past the capture's limit on a CI runner).
const lengths = new WeakMap<readonly Pt[], number>();
const middles = new WeakMap<readonly Pt[], Pt[]>();
const reversals = new WeakMap<readonly Pt[], Pt[]>();
const drawnEnds = new WeakMap<PNode, WeakMap<readonly Pt[], Pt>>();
const nodesById = new WeakMap<readonly PNode[], Map<string, PNode>>();

/**
 * The first node of a list with an id, as `nodes.find` gives it, from a map kept per list: an arrowhead's ends are
 * looked up for every line it might cap, which searched the whole list each time (json-vis-siblings: 284 heads, 284
 * lines, 200 nodes).
 * @param nodes - the nodes
 * @param id - the id
 * @returns the node, or undefined
 */
function nodeById(nodes: readonly PNode[], id: string): PNode | undefined {
    let byId = nodesById.get(nodes);
    if (byId === undefined) {
        byId = new Map();
        for (const n of nodes) {
            if (!byId.has(n.id)) {
                byId.set(n.id, n);
            }
        }
        nodesById.set(nodes, byId);
    }
    return byId.get(id);
}

function pathLength(pts: readonly Pt[]): number {
    let s = lengths.get(pts);
    if (s === undefined) {
        s = 0;
        for (let i = 1; i < pts.length; i++) {
            s += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
        }
        lengths.set(pts, s);
    }
    return s;
}

/**
 * A line's points last to first, one list per line, so what is measured along the reversed line is kept too.
 * @param pts - the line
 * @returns its points reversed
 */
function reversedOf(pts: readonly Pt[]): Pt[] {
    let r = reversals.get(pts);
    if (r === undefined) {
        r = [...pts].reverse();
        reversals.set(pts, r);
    }
    return r;
}

const sameBox = (a: PBox, b: PBox): boolean =>
    Math.abs(a.x0 - b.x0) <= 1 &&
    Math.abs(a.y0 - b.y0) <= 1 &&
    Math.abs(a.x1 - b.x1) <= 1 &&
    Math.abs(a.y1 - b.y1) <= 1;
/** The area a closed outline encloses (shoelace). */
function polygonArea(pts: readonly Pt[]): number {
    let s2 = 0;
    for (let i = 0; i < pts.length; i++) {
        const [x0, y0] = pts[i];
        const [x1, y1] = pts[(i + 1) % pts.length];
        s2 += x0 * y1 - x1 * y0;
    }
    return Math.abs(s2) / 2;
}
const boxOfNode = (n: PNode): PBox => ({
    x0: n.cx - n.w / 2,
    y0: n.cy - n.h / 2,
    x1: n.cx + n.w / 2,
    y1: n.cy + n.h / 2,
});

/** How far apart two boxes are: 0 where they meet or overlap. */
const boxGap = (a: PBox, b: PBox): number =>
    Math.hypot(Math.max(b.x0 - a.x1, 0, a.x0 - b.x1), Math.max(b.y0 - a.y1, 0, a.y0 - b.y1));

/**
 * The largest end cap that draws nothing beyond its line: a dot or square as wide as the line. A line of no one
 * width (a pattern Cytoscape desktop paints as a filled band: slashes, arrows, a double line) has no such cap: every
 * cap at its end is an arrowhead.
 * @param e - the edge
 * @returns the size in the side's pixels
 */
export function lineCapSize(e: Pick<PEdge, "stroke">): number {
    const width = e.stroke?.width ?? 0;
    return 1.1 * (Number.isFinite(width) ? width : 0) + 0.25;
}

/**
 * How thin a shape is, however it is turned: the least of its extents square to each of its sides.
 * @param pts - the shape's points
 * @returns the extent
 */
function thinnest(pts: readonly Pt[]): number {
    const across = pts.map(([x, y], i) => {
        const [qx, qy] = pts[(i + 1) % pts.length];
        const len = Math.hypot(qx - x, qy - y);
        const offs = pts.map(([px, py]) => ((px - x) * (qy - y) - (py - y) * (qx - x)) / (len || 1));
        return len > 1e-9 ? Math.max(...offs) - Math.min(...offs) : Infinity;
    });
    return Math.min(...across);
}

/**
 * Whether a shape is the end of a line, painted in the line's own color and no wider than the line however it is turned
 * (Cytoscape desktop closes a line under a diamond head with a notched square, which is 1.4 widths across its box when
 * the line runs at 45 degrees): it is the line, not one of its arrowheads. A head of that color and box is wider than
 * the line, or points away from the line's end (yEd Live's 8 x 6 head on a 5 px line, as thin as the line across its
 * slanted sides), and stays a head.
 * @param p - the shape
 * @param e - the line
 * @param end - the end of the line nearest the shape
 * @returns true for the line's end
 */
function lineEndPiece(p: Prim, e: Pick<PEdge, "stroke">, end: Pt): boolean {
    const size = lineCapSize(e);
    return (
        p.fill !== null &&
        p.fill.color === e.stroke?.color &&
        Math.max(bw(p.box), bh(p.box)) <= Math.SQRT2 * size &&
        thinnest(p.points) <= size &&
        pointedAxis(p.points, end) === null
    );
}

/**
 * Where an edge's line meets the node at one end: its end point, or, for a line drawn on to the node's center
 * under the node (vis-network draws each edge from center to center and its arrowhead at the node's outline), where
 * it leaves the node's box, beside which the arrowhead sits.
 * @param pts - the line
 * @param end - which end
 * @param node - the node at that end
 * @returns the point
 */
function drawnEnd(pts: readonly Pt[], end: "source" | "target", node: PNode | undefined): Pt {
    const run = end === "source" ? pts : reversedOf(pts);
    // only a line that runs on to the node's very center: one that ends inside a large box (a group's) ends there
    if (node === undefined || Math.hypot(run[0][0] - node.cx, run[0][1] - node.cy) > 2) {
        return run[0];
    }
    let byLine = drawnEnds.get(node);
    if (byLine === undefined) {
        byLine = new WeakMap();
        drawnEnds.set(node, byLine);
    }
    let at = byLine.get(run);
    if (at === undefined) {
        const { endBox } = node;
        at =
            endBox === undefined
                ? leaveBox(run, boxOfNode(node), node.shape === "ellipse")
                : leaveBox(run, boxOfNode({ ...node, ...endBox }));
        byLine.set(run, at);
    }
    return at;
}

/**
 * Where a line starting inside a node crosses its outline, found as vis-network finds where to stand an arrowhead: by
 * halving the line's run from its middle, away from the node while the point is inside it and back while outside
 * (vis-network 9 `_findBorderPositionBezier`), against the ellipse for an ellipse node and the box for any other. On a
 * line that crosses the outline once that is the crossing; on a curve that comes back into the node (between
 * overlapping nodes) it need not be the first (json-vis-siblings: Deanna Jagow -> Sarah Maltese's head stands at
 * Sarah's outline beside Deanna, where the curve enters Sarah's ellipse from its source).
 * @param run - the line, starting inside the box
 * @param box - the node's box
 * @param ellipse - whether the node is the ellipse its box holds
 * @returns the crossing, or the line's start where it does not start inside
 */
function leaveBox(run: readonly Pt[], box: PBox, ellipse = false): Pt {
    const under = (p: Pt): boolean => p[0] > box.x0 + 1 && p[0] < box.x1 - 1 && p[1] > box.y0 + 1 && p[1] < box.y1 - 1;
    if (run.length < 2 || !under(run[0])) {
        return run[0];
    }
    const [ex, ey, rx, ry] = [
        (box.x0 + box.x1) / 2,
        (box.y0 + box.y1) / 2,
        (box.x1 - box.x0) / 2,
        (box.y1 - box.y0) / 2,
    ];
    const within = ellipse ? (p: Pt): boolean => ((p[0] - ex) / rx) ** 2 + ((p[1] - ey) / ry) ** 2 < 1 : under;
    // the point a share of the way along the run, by its points, as its curve's parameter
    const at = (u: number): Pt => {
        const f = u * (run.length - 1);
        const i = Math.min(Math.floor(f), run.length - 2);
        const [p, q] = [run[i], run[i + 1]];
        return [p[0] + (q[0] - p[0]) * (f - i), p[1] + (q[1] - p[1]) * (f - i)];
    };
    let [lo, hi] = [0, 1];
    for (let i = 0; i < 30; i++) {
        const m = (lo + hi) / 2;
        [lo, hi] = within(at(m)) ? [m, hi] : [lo, m];
    }
    return at(hi);
}

/**
 * How far a point lies from a line, at its nearest.
 * @param q - the point
 * @param pts - the line
 * @returns the distance
 */
function offPath(q: Pt, pts: readonly Pt[]): number {
    let best = pts.length === 1 ? Math.hypot(q[0] - pts[0][0], q[1] - pts[0][1]) : Number.POSITIVE_INFINITY;
    for (let i = 1; i < pts.length; i++) {
        const [a, b] = [pts[i - 1], pts[i]];
        const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
        const L2 = dx * dx + dy * dy;
        const t = L2 < 1e-18 ? 0 : Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / L2));
        best = Math.min(best, Math.hypot(q[0] - a[0] - t * dx, q[1] - a[1] - t * dy));
    }
    return best;
}

/** How far apart, in px, two lines between one pair of nodes are drawn to be one line to a reader (`oneRoute`). */
const ONE_ROUTE_PX = 1;

/**
 * Whether two lines of one pair of nodes are drawn over one another: one lies along the other, either way round.
 * yEd stops a line at the back of its arrowhead, so two drawn together may differ in length by a head's length, which
 * `sameRoute` reads as lines apart (graphml-synthetic-edges n13 -> n14: 6.5 px longer, 0.03 px off).
 * @param a - one line
 * @param b - the other
 * @returns true when they share a route
 */
function oneRoute(a: PEdge, b: PEdge): boolean {
    const along = (x: PEdge, y: PEdge): boolean => x.points.every((q) => offPath(q, y.points) <= ONE_ROUTE_PX);
    return along(a, b) || along(b, a);
}

const endOf = (e: PEdge, end: "source" | "target"): Pt =>
    end === "source" ? e.points[0] : (e.points.at(-1) ?? e.points[0]);

/**
 * How far a shape comes, at its nearest, to where a line drawn on under its node leaves the node: by its corners, or,
 * `across`, by its sides and, for a shape lying across the line there, by its front measured along the line. A head
 * that meets the node with a flat side (vis-network's bar, box and inv_triangle) touches it between two corners; one
 * whose front spans the line with nothing on it (vis-network's crow, its tines either side and its notch empty)
 * touches it beside the line.
 * @param p - the shape
 * @param e - the edge
 * @param end - which end
 * @param nodes - the drawn nodes
 * @param across - whether to measure by its sides and its front rather than its corners
 * @returns the distance
 */
function tipGap(p: Prim, e: PEdge, end: "source" | "target", nodes: readonly PNode[], across = false): number {
    const id = end === "source" ? e.source : e.target;
    const q = drawnEnd(e.points, end, nodeById(nodes, id));
    // a picture has no outline points: its tip is wherever its box meets the end (vis-network's image arrows)
    if (p.kind === "image") {
        return toBox(q, p.box);
    }
    if (!across) {
        return Math.min(...p.points.map((v) => Math.hypot(v[0] - q[0], v[1] - q[1])));
    }
    return Math.min(offPath(q, p.closed ? [...p.points, p.points[0]] : p.points), frontGap(p.points, e, end, q));
}

/**
 * How far a shape lying across a line stops short of a point on the line, or runs past it, measured along the line.
 * @param points - the shape's points
 * @param e - the edge
 * @param end - which end
 * @param q - the point on the line
 * @returns the distance, or infinity for a shape wholly to one side of the line
 */
function frontGap(points: readonly Pt[], e: PEdge, end: "source" | "target", q: Pt): number {
    const far = end === "source" ? (e.points.at(-1) ?? q) : e.points[0];
    const len = Math.hypot(far[0] - q[0], far[1] - q[1]);
    if (len < 1e-9) {
        return Number.POSITIVE_INFINITY;
    }
    const [ux, uy] = [(far[0] - q[0]) / len, (far[1] - q[1]) / len];
    const side = points.map((v) => (v[1] - q[1]) * ux - (v[0] - q[0]) * uy);
    if (!(Math.min(...side) < 0 && Math.max(...side) > 0)) {
        return Number.POSITIVE_INFINITY;
    }
    return Math.abs(Math.min(...points.map((v) => (v[0] - q[0]) * ux + (v[1] - q[1]) * uy)));
}

/**
 * How far a shape stops short of where its line leaves the node at one end, measured along the line there: 0 or
 * less for a shape that reaches it.
 * @param p - the shape
 * @param e - the edge
 * @param end - which end
 * @param nodes - the drawn nodes
 * @returns the distance
 */
function alongGap(p: Prim, e: PEdge, end: "source" | "target", nodes: readonly PNode[]): number {
    const id = end === "source" ? e.source : e.target;
    const q = drawnEnd(e.points, end, nodeById(nodes, id));
    const run = end === "source" ? e.points : reversedOf(e.points);
    const far = run.at(-1) ?? q;
    const len = Math.hypot(far[0] - q[0], far[1] - q[1]);
    if (len < 1e-9) {
        return 0;
    }
    // inward, from the end toward the line's other end
    const [ux, uy] = [(far[0] - q[0]) / len, (far[1] - q[1]) / len];
    return Math.min(...p.points.map((v) => (v[0] - q[0]) * ux + (v[1] - q[1]) * uy));
}

/**
 * The geometric edge end nearest a shape by a measure, within a reach.
 * @param edges - the edges; only geometric ones (`#g` ids) count
 * @param gap - the measure of an end
 * @param reach - the farthest an end may be
 * @returns the edge and the end, with the distance, or null
 */
function nearestEnd<End extends ArrowEnd>(
    edges: readonly PEdge[],
    gap: (e: PEdge, end: End) => number,
    reach: number,
    ends: readonly End[],
): { e: PEdge; end: End; d: number } | null {
    let best: { e: PEdge; end: End; d: number } | null = null;
    for (const e of edges) {
        if (!e.id.includes("#g")) {
            continue;
        }
        for (const end of ends) {
            const d = gap(e, end);
            if (d <= reach && (best === null || d < best.d)) {
                best = { e, end, d };
            }
        }
    }
    return best;
}

/**
 * A line's middle and the farther of the two points either side of it, which give the line's direction there.
 * @param path - the line, source end first
 * @returns the middle and that point
 */
function middleAxis(path: readonly Pt[]): [Pt, Pt] {
    const [a, m, b] = middleRun(path);
    const far = (p: Pt | undefined): number => (p === undefined ? -1 : Math.hypot(p[0] - m[0], p[1] - m[1]));
    return [m, far(a) >= far(b) ? a : b];
}

/**
 * The signed distances of a stroke's points from the line through one end of a path, along the run a cap there is read
 * along (`capRun`).
 * @param stroke - the stroke's points
 * @param path - the line, source end first
 * @param end - which end
 * @returns the distances (positive to the left looking along the run), or null for a run of no length
 */
function offAxis(stroke: readonly Pt[], path: readonly Pt[], end: "source" | "target"): number[] | null {
    const pts = end === "target" ? path : [...path].reverse();
    // the line through its end, along the run the stroke is read along
    const b = pts.at(-1) ?? pts[0];
    const [from, to] = capRun(pts, stroke) ?? [b, b];
    const a: Pt = [b[0] - (to[0] - from[0]), b[1] - (to[1] - from[1])];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 1e-9) {
        return null;
    }
    return stroke.map((q) => ((b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0])) / len);
}

/**
 * Whether a stroke runs along the line through one end's last run, within a pixel: a stem carrying the line on.
 * @param stroke - the stroke's points
 * @param path - the line, source end first
 * @param end - which end
 * @returns true for such a stroke
 */
function alongEnd(stroke: readonly Pt[], path: readonly Pt[], end: "source" | "target"): boolean {
    return offAxis(stroke, path, end)?.every((d) => Math.abs(d) <= 1) ?? false;
}

/**
 * Whether a stroke at one end of a line lies all to one side of the line through that end's last run (within half a
 * pixel): an arrowhead cut along its line, as Graphviz's l and r arrows are.
 * @param stroke - the stroke's points
 * @param path - the line, source end first
 * @param end - which end
 * @returns true when no point is clearly on the other side
 */
function oneSided(stroke: readonly Pt[], path: readonly Pt[], end: "source" | "target"): boolean {
    const side = offAxis(stroke, path, end);
    return side !== null && (side.every((d) => d > -0.5) || side.every((d) => d < 0.5));
}

/**
 * Whether an open stroke spans its edge's line at one end as an arrowhead drawn as a stroke does (Cytoscape's open
 * half circle): its two ends either side of the line, the chord between them across it, its middle at the line's end
 * (or at the line's middle, for a cap drawn part-way along it). A piece of a node's outline beside the end does none
 * of that.
 * @param stroke - the stroke's points
 * @param e - the edge
 * @param end - which end, or the middle
 * @param reach - how far back from the end its middle may lie, in lengths of its chord
 * @returns true for a stroke that caps the end
 */
function capsAcross(stroke: readonly Pt[], e: PEdge, end: ArrowEnd, reach = 1, nodes: readonly PNode[] = []): boolean {
    const run = end === "source" ? [...e.points] : [...e.points].reverse();
    // a line drawn on to its node's center is capped where it leaves the node (vis-network's curve and inv_curve)
    if (end !== "middle") {
        run[0] = drawnEnd(e.points, end, nodeById(nodes, end === "source" ? e.source : e.target));
    }
    // a cap part-way along the line (vis-network's middle curve) spans the line at its middle, along the longer of the
    // two runs either side of it
    const [q, back] = end === "middle" ? middleAxis(e.points) : [run[0], run[Math.min(1, run.length - 1)]];
    const a = stroke[0];
    const b = stroke.at(-1) ?? a;
    const chord = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const dir = Math.hypot(back[0] - q[0], back[1] - q[1]);
    if (chord < 1e-9 || dir < 1e-9) {
        return false;
    }
    const across = Math.abs(((b[0] - a[0]) * (back[0] - q[0]) + (b[1] - a[1]) * (back[1] - q[1])) / (chord * dir));
    const middle = Math.hypot((a[0] + b[0]) / 2 - q[0], (a[1] + b[1]) / 2 - q[1]);
    return across < 0.3 && middle <= reach * chord;
}

/**
 * The ends of an edge an open stroke caps across (`capsAcross`), as arrowhead ends.
 * @param stroke - the stroke's points
 * @param e - the edge
 * @param nodes - the drawn nodes
 * @returns each end it caps, with its edge
 */
function endsCapped(
    stroke: readonly Pt[],
    e: PEdge,
    nodes: readonly PNode[],
): { e: PEdge; end: "source" | "target" }[] {
    return (["source", "target"] as const)
        .filter((end) => capsAcross(stroke, e, end, 1, nodes))
        .map((end) => ({ e, end }));
}

/**
 * Whether a box's middle lies on an edge's line where an arrowhead at one end would sit: within a sixth of the box's
 * smaller side (and a pixel or two) of the line through that end's last run.
 * @param box - the box
 * @param e - the edge
 * @param end - which end, or the middle
 * @returns true when it is centered on the line
 */
function centeredOnLine(box: PBox, e: PEdge, end: ArrowEnd): boolean {
    const pts = end === "source" ? reversedOf(e.points) : e.points;
    const [a, b] = end === "middle" ? middleRun(pts) : [pts.at(-2) ?? pts[0], pts.at(-1) ?? pts[0]];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 1e-9) {
        return false;
    }
    const c: Pt = [cx(box), cy(box)];
    const across = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / len;
    return across <= Math.max(2, Math.min(bw(box), bh(box)) / 6);
}

/**
 * Whether a closed shape is a cap pointing along its line with its point on the line's middle: one of its points lies
 * there (within a twentieth of its size, at least a pixel and a half), and no point of it lies farther along the line
 * that way. A cap at an end has its point at that end, and a shape centered on the middle (a circle, a bar) has no
 * point there.
 * @param p - the shape
 * @param e - the edge
 * @returns true for a cap pointing at the middle
 */
function tipsMiddle(p: Prim, e: PEdge): boolean {
    const run = middleRun(e.points);
    if (run.length < 3 || p.points.length < 3 || !centeredOnLine(p.box, e, "middle")) {
        return false;
    }
    const [a, m, b] = run;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 1e-9) {
        return false;
    }
    const [ux, uy] = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
    const tol = Math.max(1.5, 0.05 * Math.max(bw(p.box), bh(p.box)));
    const along = p.points.map((v) => (v[0] - m[0]) * ux + (v[1] - m[1]) * uy);
    const [lo, hi] = [Math.min(...along), Math.max(...along)];
    return (
        hi - lo >= 2 * tol &&
        p.points.some(
            (v, i) => Math.hypot(v[0] - m[0], v[1] - m[1]) <= tol && (along[i] >= hi - 0.5 || along[i] <= lo + 0.5),
        )
    );
}

/** How far past its node's far side, in px along its line, a shape may reach and still be that line's head there. */
const PAST_NODE_SLACK = 1;

/**
 * Whether a shape runs on from a line's end through that end's node and out past its far side. A head at a line's end
 * reaches the node's outline at most, so such a shape is no head of that line there: it is a long head of another edge,
 * drawn alone across the node (cx-syn-mappings: 189->192, drawn with no line between 189 and 192, its circle and its
 * half arrow running back through 192 from 192->201's source end, were read as that line's heads).
 * @param shape - the shape's points
 * @param e - the line
 * @param end - which end
 * @param n - the node at that end
 * @returns true for a shape through the node
 */
export function runsThroughNode(
    shape: readonly Pt[],
    e: PEdge,
    end: "source" | "target",
    n: PNode | undefined,
): boolean {
    const q = endOf(e, end);
    const r = end === "source" ? (e.points[1] ?? q) : (e.points.at(-2) ?? q);
    const len = Math.hypot(r[0] - q[0], r[1] - q[1]);
    if (n === undefined || len < 1e-9 || e.source === e.target || shape.length === 0) {
        return false;
    }
    // outward, from the line into the node
    const [ux, uy] = [(q[0] - r[0]) / len, (q[1] - r[1]) / len];
    const depth = (v: Pt): number => (v[0] - q[0]) * ux + (v[1] - q[1]) * uy;
    // a line between nodes nearer than their outlines runs back from one outline to the other, away from its own node
    // (cx-radiation-bibliography 164->169), whose heads cross over: only a line leaving its node is judged
    const center = depth([n.cx, n.cy]);
    const farSide = center + (Math.abs(ux) * n.w + Math.abs(uy) * n.h) / 2;
    // a head centered on its node sits on it, not through it: yEd centers a head on a node smaller than the head
    // (graphml-stm32-func n70->n10: a 2.7 px circle on a 0.6 px junction node reaches past its far side)
    const box = boxOfPoints(shape);
    const onNode =
        Math.abs((box.x0 + box.x1) / 2 - n.cx) <= n.w / 2 + PAST_NODE_SLACK &&
        Math.abs((box.y0 + box.y1) / 2 - n.cy) <= n.h / 2 + PAST_NODE_SLACK;
    return center > 0 && !onNode && Math.max(...shape.map(depth)) > farSide + PAST_NODE_SLACK;
}

/**
 * The geometric edge end a closed shape caps as an arrowhead, or null when it caps none. An
 * arrowhead sits at the end (its box within reach of the end point), is small beside its edge
 * (no longer than the line it ends, where the line is over a few pixels long) and holds no node: a group box or an annotation drawn near an
 * edge's end is none of those.
 * @param p - the shape
 * @param edges - the edges so far; only geometric ones (`#g` ids) are capped here
 * @param nodes - the drawn nodes
 * @param centerLines - whether the drawing runs its lines on to the nodes' centers (vis-network), so an arrowhead
 *     sits where a line leaves its node rather than at the line's end
 * @returns the edge and the end, or null
 */
export function arrowheadEdge(
    p: Prim,
    edges: readonly PEdge[],
    nodes: readonly PNode[],
    centerLines = false,
): { e: PEdge; end: ArrowEnd } | null {
    const size = Math.max(bw(p.box), bh(p.box));
    const c: Pt = [cx(p.box), cy(p.box)];
    // a dot no wider than a line it touches the end of is that line's own end (Cytoscape desktop's arrow shape NONE on
    // a wide line), even over a node smaller than twice its size (xgmml-specimen-arrows-p2 arrow-on-wide-edge)
    const lineEnd = edges.some(
        (e) =>
            size <= lineCapSize(e) && (toBox(endOf(e, "source"), p.box) <= 1 || toBox(endOf(e, "target"), p.box) <= 1),
    );
    // A shape holding a node's center, or centered in a node and half its size, is part of the node's drawing. A flat
    // node's size is not its thickness: vis-network's 5 px arrowheads lying over a neighbor's 26 x 7 box, drawn after
    // every node, are their lines' (json-vis-siblings, 31 of 284 read as free shapes)
    // Two arms drawn out and back have no inside to hold anything: a plain head as wide as the small node it meets only
    // spans its middle (gml-synthetic-coverage, 29->40).
    const armsOnly = p.closed && p.points.length > 2 && areaCentroid(p.points) === null;
    // where lines run on to the nodes' centers (vis-network, which paints its arrowheads after every node), a shape
    // drawn after a later node's drawing is no piece of an earlier node's: a head over a neighbor's center
    // (json-vis-siblings: five heads left as strays)
    const lastBefore = centerLines
        ? Math.max(...nodes.map((m) => (m.order !== undefined && m.order < p.index ? m.order : -1)))
        : Number.NEGATIVE_INFINITY;
    const laterDrawn = (n: PNode): boolean => n.order !== undefined && n.order < lastBefore;
    // a program draws a node's pieces next to its body: a shape under half the node's length, drawn before another
    // node's body that comes before this node's, is no piece of this node (cx2-signor-aml: Cytoscape desktop draws every
    // line and head before the nodes, and 39 -> 38's head, lying under the flat mir-143 box drawn over it, was read as
    // that box's and left a stray). A compound's body drawn before its children (json-cyjs-synth-edges), or a border as
    // long as its node drawn well before it (cx2-wp1449-tlr 137071), still is.
    const firstAfter = Math.min(...nodes.map((m) => (m.order !== undefined && m.order > p.index ? m.order : Infinity)));
    const drawnApart = (n: PNode): boolean =>
        n.order !== undefined &&
        n.order > firstAfter &&
        size < 0.5 * Math.max(n.w, n.h) &&
        !within(boxOfNode(n), p.box);
    if (
        !lineEnd &&
        !armsOnly &&
        nodes.some(
            (n) =>
                !drawnApart(n) &&
                ((!laterDrawn(n) && inside([n.cx, n.cy], p.box)) ||
                    // its middle on the outline is its line's end, not the node's inside (yEd's transparent_circle)
                    (inside(c, boxOfNode(n), -ON_OUTLINE_PX) && size >= 0.5 * Math.sqrt(n.w * n.h))),
        )
    ) {
        return null;
    }
    // Where lines run on under the nodes, many cross one outline: an arrowhead caps the line its tip touches
    // there; one whose tip touches none is judged as anywhere else, by its middle against the lines' ends.
    // An arrowhead at a line's end sits at that end, so a shape that close to any line's end is that end's arrow. Only
    // a shape no end holds so closely, clear of its own line's ends and centered on the line at its middle (a cap
    // drawn part-way along it), is that line's middle arrow: in a dense drawing another edge's arrowhead often lies
    // across a long line's middle, and is that other edge's.
    const reach = size * 1.5 + 3;
    const from = (q: Pt): number => Math.hypot(c[0] - q[0], c[1] - q[1]);
    const mid = (p.closed ? areaCentroid(p.points) : null) ?? c;
    // the searches below measure the same tips and the same distances off each line: each is measured once
    const tips = new Map<PEdge, Partial<Record<string, number>>>();
    const tipOf = (e: PEdge, end: "source" | "target", across: boolean): number => {
        let byEnd = tips.get(e);
        if (byEnd === undefined) {
            byEnd = {};
            tips.set(e, byEnd);
        }
        return (byEnd[`${end}${String(across)}`] ??= tipGap(p, e, end, nodes, across));
    };
    // a head whose tip touches where its line, run on to the center, meets the node is at that end, not through the
    // node, however the line turns inside it: a curve between overlapping nodes meets its target beside its source and
    // runs on through the target (json-vis-siblings: Deanna Jagow -> Sarah Maltese)
    const pastNode = (e: PEdge, end: "source" | "target"): boolean =>
        !(centerLines && tipOf(e, end, false) <= 1) &&
        runsThroughNode(p.points, e, end, nodeById(nodes, end === "source" ? e.source : e.target));
    const near = nearestEnd(
        edges,
        (e, end) => (pastNode(e, end) ? Number.POSITIVE_INFINITY : from(endOf(e, end))),
        reach,
        ["source", "target"],
    );
    // How far a shape reaches back along a line from its end, inward: about 0 for a cap whose base the line stops at
    // (Cytoscape desktop stops every line at its arrowhead's base), its length for one the line runs on under.
    const behind = (e: PEdge, end: "source" | "target"): number => {
        const q = endOf(e, end);
        const r = end === "source" ? (e.points[1] ?? q) : (e.points.at(-2) ?? q);
        const len = Math.hypot(r[0] - q[0], r[1] - q[1]);
        return len < 1e-9
            ? Number.POSITIVE_INFINITY
            : Math.max(...p.points.map((v) => ((v[0] - q[0]) * (r[0] - q[0]) + (v[1] - q[1]) * (r[1] - q[1])) / len));
    };
    // Where several lines end at one node, the nearest end may lie under the middle of another line's cap (a crowded
    // Cytoscape desktop node, xgmml-syn-mappings 1269791): the line that stops at the cap's base is the cap's.
    const based =
        near !== null && toBox(endOf(near.e, near.end), p.box) <= 2 && behind(near.e, near.end) > 1.5
            ? nearestEnd(
                  edges,
                  (e, end) => {
                      const b = behind(e, end);
                      return toBox(endOf(e, end), p.box) <= 2 && b <= 1 && b >= -2
                          ? from(endOf(e, end))
                          : Number.POSITIVE_INFINITY;
                  },
                  reach,
                  ["source", "target"],
              )
            : null;
    const ends = based ?? near;
    const middleGap = (e: PEdge): number => {
        const [a, b] = middleRun(e.points);
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const across =
            len > 0 ? Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / len : Infinity;
        // the cheap tests first: this runs for every line
        if (!(
            across <= Math.max(1, 0.2 * size) &&
            from(endOf(e, "source")) > size &&
            from(endOf(e, "target")) > size
        )) {
            return Number.POSITIVE_INFINITY;
        }
        // an end's arrowhead reaches its line's end, or, where the line runs on to the node's center, its outline:
        // measured along the line, as a crow's foot's tines reach the outline beside the line rather than on it
        const touches = alongGap(p, e, "source", nodes) <= 3 || alongGap(p, e, "target", nodes) <= 3;
        return touches ? Number.POSITIVE_INFINITY : from(pointAlong(e.points, 0.5));
    };
    const middle = nearestEnd(edges, (e) => middleGap(e), reach, ["middle"]);
    const held = ends !== null && ends.d <= 0.75 * size + 2;
    // a cap whose point is its line's middle, pointing along the line, is that line's middle arrow however near an end
    // its base reaches (vis-network's arrows.middle with a scaleFactor, on a line under twice the cap's length)
    const pointed = nearestEnd(edges, (e) => (tipsMiddle(p, e) ? 0 : Number.POSITIVE_INFINITY), 1, ["middle"]);
    // Where lines run on under the nodes, lines leaving a crowded node at nearby angles all touch a head's tip there:
    // the head is the line's it lies along, its middle on that line, never one it merely touches (json-vis-siblings:
    // the nearest tip gave 23 heads to a neighbor's line, leaving 20 lines headless); lines it lies on alike (two
    // edges drawn over one another, a line's two ends) go by the nearest tip
    const offs = new Map<PEdge, number>();
    const offOf = (e: PEdge): number => {
        let d = offs.get(e);
        if (d === undefined) {
            d = offPath(mid, e.points);
            offs.set(e, d);
        }
        return d;
    };
    const touching = (across: boolean): { e: PEdge; end: "source" | "target" } | null => {
        const onLine = nearestEnd(
            edges,
            (e, end) => (tipOf(e, end, across) <= 3 && !pastNode(e, end) ? offOf(e) : Number.POSITIVE_INFINITY),
            Number.MAX_VALUE,
            ["source", "target"],
        );
        return onLine === null
            ? null
            : nearestEnd(
                  edges,
                  (e, end) => {
                      const tip = tipOf(e, end, across);
                      return tip <= 3 && offOf(e) <= onLine.d + 0.5 && !pastNode(e, end)
                          ? tip
                          : Number.POSITIVE_INFINITY;
                  },
                  3,
                  ["source", "target"],
              );
    };
    // by a corner first, unless it only comes near the end and points at a line's middle (vis-network-specimen-arrows'
    // scale-factor-middle: a middle cap's base corner 2.8 px from where the line leaves its 7 px source); only a head no
    // line's end touches at a corner, and no line's middle it points at, is measured by its sides and its front (a bar,
    // a box, a crow at the node's outline): a neighbor's head at a crowded node lies with a side by many ends
    // (json-vis-siblings), a middle cap's base across its line by the source
    const cornered = centerLines ? touching(false) : null;
    const best =
        (cornered !== null && (pointed === null || tipOf(cornered.e, cornered.end, false) <= 1) ? cornered : null) ??
        pointed ??
        (centerLines ? touching(true) : null) ??
        // a cap within reach of an end that does not reach its line's middle is that end's, stood back from it: on a
        // short line yEd's circle or bar in a row sits nearer the middle than the end (gml-specimen-arrows-p2), where a
        // middle cap, however it is set on the middle, covers it
        (held ||
        middle === null ||
        (ends !== null && (ends.d < middle.d || toBox(pointAlong(middle.e.points, 0.5), p.box) > 1))
            ? ends
            : middle);
    if (best === null) {
        return null;
    }
    // the nearest end decides; a shape longer than that edge's own line (beyond a few pixels) is something else drawn
    // near it -- unless the line ends on it and it runs on to that end's node: a program that stops its line at its
    // arrowhead's base (Cytoscape desktop) draws a long arrowhead on a short edge longer than the line it caps
    const capsShortLine = (): boolean => {
        if (best.end === "middle" || toBox(endOf(best.e, best.end), p.box) > 2) {
            return false;
        }
        const id = best.end === "source" ? best.e.source : best.e.target;
        const n = nodes.find((m) => m.id === id);
        return n !== undefined && toBox([n.cx, n.cy], p.box) <= 0.5 * Math.max(n.w, n.h) + 3;
    };
    return size > Math.max(pathLength(best.e.points), 12) && !capsShortLine() ? null : { e: best.e, end: best.end };
}

/**
 * Whether a primitive is a small open stroke in a line's own color by one of its ends: an arm of a head a program draws
 * in strokes (yEd's concave and convex arrows, two quadratic arms drawn right after the line).
 * @param q - the primitive
 * @param line - the line
 * @param ends - the line's two ends
 * @returns true for such an arm
 */
function strokedArm(q: Prim, line: Prim, ends: readonly [Pt, Pt]): boolean {
    return (
        openStroke(q) &&
        q.stroke?.color === line.stroke?.color &&
        Math.max(bw(q.box), bh(q.box)) <= 3 * OWN_HEAD_REACH &&
        ends.some((end) => toBox(end, q.box) <= OWN_HEAD_REACH)
    );
}

/**
 * Whether a primitive is a stroke with no fill, open at its ends.
 * @param p - the primitive
 * @returns true for one
 */
function openStroke(p: Prim): boolean {
    return p.kind === "path" && !p.closed && p.fill === null && p.stroke !== null;
}

/**
 * The arrowheads a program draws as separate strokes at a line's end (yEd's `<line>`s and quadratic arms): strokes from
 * one fork are one head (a crow's foot's three tines, a concave arrow's two arms), its outline each stroke drawn out from
 * the fork and back, as a program spiking a filled shape draws it; a lone straight stroke across the end is a bar. A
 * stroke of neither kind is left alone.
 * @param strokes - the candidate strokes
 * @param edges - the edges of the drawing
 * @param nodes - its nodes
 * @param centerLines - whether its lines run on to the nodes' centers
 * @param drawnAt - where in the drawing each edge found by geometry was drawn
 * @returns each head, its strokes and its outline as one primitive
 */
function strokedHeads(
    strokes: readonly Prim[],
    edges: readonly PEdge[],
    nodes: readonly PNode[],
    centerLines: boolean,
    drawnAt: ReadonlyMap<PEdge, number>,
): { e: PEdge; end: "source" | "target"; outline: Prim; parts: readonly Prim[] }[] {
    const ends = (p: Prim): [Pt, Pt] => [p.points[0], p.points.at(-1) ?? p.points[0]];
    const meet = (a: Prim, b: Prim): Pt | null =>
        ends(a).find((q) => ends(b).some((r) => Math.hypot(q[0] - r[0], q[1] - r[1]) <= FORK_PX)) ?? null;
    const outlined = (p: Prim, points: Pt[]): Prim => ({
        ...p,
        kind: "shape",
        closed: true,
        points,
        box: boxOfPoints(points),
    });
    const byEnd = new Map<string, { e: PEdge; end: "source" | "target"; parts: Prim[] }>();
    for (const p of strokes) {
        // in its line's color: at a crowded node a stroke of another color is another line's head
        const lines = edges.filter((e) => e.stroke?.color === p.stroke?.color);
        const at = arrowheadEdge(p, lines, nodes, centerLines);
        if (at !== null && at.end !== "middle") {
            // of lines drawn over one another, the last drawn before it: a bar stood back from one line's end sits at
            // the end of the line stopped short for another's head (graphml-synthetic-edges n16 -> n17)
            const before = (o: PEdge): number => drawnAt.get(o) ?? p.index;
            const e =
                lines
                    .filter(
                        (o) =>
                            o.source === at.e.source &&
                            o.target === at.e.target &&
                            before(o) < p.index &&
                            oneRoute(o, at.e),
                    )
                    .sort((x, y) => before(x) - before(y))
                    .at(-1) ?? at.e;
            const key = `${e.id}\u0000${at.end}`;
            const held = byEnd.get(key) ?? { e, end: at.end, parts: [] };
            held.parts.push(p);
            byEnd.set(key, held);
        }
    }
    return [...byEnd.values()].flatMap(({ e, end, parts }) => {
        const forked = parts.filter((p) => parts.some((q) => q !== p && meet(p, q) !== null));
        const fork = forked.length >= 2 ? meet(forked[0], forked[1]) : null;
        const bars = parts.filter(
            (p) => !forked.includes(p) && p.points.length === 2 && capsAcross(p.points, e, end, BAR_REACH),
        );
        const heads = bars.map((p) => ({ e, end, outline: outlined(p, [...p.points, p.points[0]]), parts: [p] }));
        // one stroke bent once, its bend nearer the end than either arm's end, is the two arms of an open head drawn
        // as one (yEd Live's BPMN association: M 4,0 L 8,3 L 4,6), outlined as two arms from a fork are
        const tip = endOf(e, end);
        const reach = (q: Pt): number => Math.hypot(q[0] - tip[0], q[1] - tip[1]);
        const bent = parts
            .filter(
                (p) =>
                    !forked.includes(p) &&
                    p.points.length === 3 &&
                    reach(p.points[1]) < Math.min(reach(p.points[0]), reach(p.points[2])),
            )
            .map((p) => {
                const [a, bend, b] = p.points;
                return { e, end, parts: [p], outline: outlined(p, [bend, a, a, bend, bend, b, b, bend]) };
            });
        heads.push(...bent);
        if (fork === null) {
            return heads;
        }
        const out = (p: Prim): Pt[] => {
            const [a, b] = ends(p);
            const fromFork = Math.hypot(a[0] - fork[0], a[1] - fork[1]) <= Math.hypot(b[0] - fork[0], b[1] - fork[1]);
            return fromFork ? [...p.points] : [...p.points].reverse();
        };
        const points = forked.flatMap((p) => [...out(p), ...out(p).reverse()]);
        return [
            ...heads,
            {
                e,
                end,
                parts: forked,
                outline: outlined(forked[0], points),
            },
        ];
    });
}

/**
 * graphty's drawing carried into the oracle's by the nodes both hold (their centers), or null where graphty laid the
 * graph out itself, which relates no place to the oracle's.
 * @param guide - graphty's drawing
 * @param nodes - the oracle's nodes found so far, by id
 * @param ownLayout - whether graphty laid the graph out itself
 * @returns the frame, or null
 */
function guideFrame(guide: PScene, nodes: ReadonlyMap<string, PNode>, ownLayout: boolean): Similarity | null {
    if (ownLayout) {
        return null;
    }
    const both = guide.nodes.flatMap((n) => {
        const o = nodes.get(n.id);
        return o === undefined ? [] : [{ from: [n.cx, n.cy] as Pt, to: [o.cx, o.cy] as Pt }];
    });
    return fitSimilarity(
        both.map((q) => q.from),
        both.map((q) => q.to),
    );
}

/** A box of graphty's drawing carried into the oracle's frame: the box of its four corners carried. */
const carryBox = (fit: Similarity, b: PBox): PBox =>
    boxOfPoints(
        (
            [
                [b.x0, b.y0],
                [b.x1, b.y0],
                [b.x1, b.y1],
                [b.x0, b.y1],
            ] as Pt[]
        ).map((q) => apply(fit, q)),
    );

/** How far from each of its two nodes a line under a third node may end and still be the edge between them. */
const STUB_TOUCH = 3;

/**
 * How far, in px, an arrowhead's tip may stop short of a node's outline and still point at that node: Cytoscape
 * desktop's square heads stop 2.3 to 2.5 px short of their node, its triangles about 0.4 px.
 */
const HEAD_TIP_REACH = 3;

/** How much nearer, in px, one node a line's end lands on may be than another and the two still be tied for it. */
const END_TIE = 2;

/** How near, in px, a line carried on past its end passes a node's middle to point at it. */
const AIM_PX = 1;

/** How far, in px, the nearest node's middle must lie off a line for another node it points at to take its end. */
const AIM_APART = 5;

/**
 * Re-pairs the lines read by geometry for the best total, not the first come: each line takes the pair of nodes
 * its ends land on in drawing order, and a pair graphty draws once is gone once taken, so an end tied between two
 * nodes can take the one a later line needs, leaving that line the far one (cys-annotation-example: a line from 169397
 * whose end is as near 169396 as 169391 took 169396 first, and the line ending on 169396 alone got 169391). Two lines
 * that share a node swap their other ends where each then lands on its nearest node (or one tied with it) and the
 * two ends lie nearer in all. An end its own arrowhead caps keeps its node: the head, not the line, decided it; and
 * neither line may take a pair whose edges graphty draws at another width or color than one it has now (#8382).
 * @param pieces - every line read by geometry, in drawing order
 * @param edges - the edges found so far; only the geometric ones between two nodes are re-paired
 * @param ownCaps - the arrowheads drawn with each line, by the end they cap
 * @param near - the nodes a point lands on, with how far, nearest first
 * @param paintFits - how well a line's width and color fit the edges graphty draws between two nodes (higher fits)
 * @returns whether any line changed its ends (their `#g` ids then need numbering again)
 */
function pairBestTotal(
    pieces: readonly PEdge[],
    edges: readonly PEdge[],
    ownCaps: ReadonlyMap<Prim, { e: PEdge; end: "source" | "target" }>,
    near: (q: Pt) => { n: PNode; d: number }[],
    paintFits: (e: PEdge, u: string, v: string) => number,
): boolean {
    const listed = new Set(edges);
    const capped = new Set([...ownCaps.values()].map(({ e, end }) => `${e.id}\u0000${end}`));
    const lines = pieces.filter((e) => listed.has(e) && e.id.includes("#g") && e.source !== e.target);
    type End = "source" | "target";
    const landing = new Map<string, { n: PNode; d: number }[]>();
    const at = (e: PEdge, end: End): { n: PNode; d: number }[] => {
        const k = `${e.id}\u0000${end}`;
        let list = landing.get(k);
        if (list === undefined) {
            list = near(end === "source" ? e.points[0] : (e.points.at(-1) ?? e.points[0]));
            landing.set(k, list);
        }
        return list;
    };
    const gap = (e: PEdge, end: End, id: string): number =>
        at(e, end).find((x) => x.n.id === id)?.d ?? Number.POSITIVE_INFINITY;
    const nearest = (e: PEdge, end: End, id: string): boolean =>
        gap(e, end, id) <= (at(e, end)[0]?.d ?? Number.POSITIVE_INFINITY) + END_TIE;
    let changed = false;
    for (const a of lines) {
        for (const ea of ["source", "target"] as const) {
            const shared = ea === "source" ? a.target : a.source;
            const y = a[ea];
            if (capped.has(`${a.id}\u0000${ea}`) || nearest(a, ea, y)) {
                continue;
            }
            // another line from the shared node whose free end lands where this one's should, and that can take y
            for (const b of lines) {
                if (b === a || (b.source !== shared && b.target !== shared)) {
                    continue;
                }
                const eb: End = b.source === shared ? "target" : "source";
                if (capped.has(`${b.id}\u0000${eb}`)) {
                    continue;
                }
                const z = b[eb];
                if (z === y || z === shared || !nearest(a, ea, z) || !nearest(b, eb, y)) {
                    continue;
                }
                const keeps =
                    paintFits(a, shared, z) >= paintFits(a, shared, y) &&
                    paintFits(b, shared, y) >= paintFits(b, shared, z);
                if (keeps && gap(a, ea, z) + gap(b, eb, y) < gap(a, ea, y) + gap(b, eb, z) - END_TIE) {
                    a[ea] = z;
                    b[eb] = y;
                    changed = true;
                    break;
                }
            }
        }
    }
    return changed;
}

/**
 * Re-reads a line whose pair is read more often than graphty draws it, where one of its ends also lands on a node that
 * makes a pair graphty draws and no line has taken: a node drawn over another node's edge end (cx2-signor-aml: a small
 * member drawn on its group's border, under the end of a line to the node beside it, 107 -> 65) hands that end to the
 * group, and a second line already reads the group's own edge (107 -> 55), so graphty's 107 -> 65 found no line and
 * the line was judged as a second 107 -> 55. The nearest such end moves first, and only to a pair the line's width and
 * color fit as well as they fit the pair it leaves (#8382).
 * @param pieces - every line read by geometry, in drawing order
 * @param edges - the edges found so far; only the geometric ones between two nodes are re-read
 * @param left - per unordered pair, the edges graphty draws there less the lines read for it (below 0: read too often)
 * @param pairOf - the unordered pair key of two node ids
 * @param near - the nodes a point lands on, with how far, nearest first
 * @param paintFits - how well a line's width and color fit the edges graphty draws between two nodes (higher fits)
 * @returns whether any line changed its ends (their `#g` ids then need numbering again)
 */
function readUntakenPairs(
    pieces: readonly PEdge[],
    edges: readonly PEdge[],
    left: Map<string, number>,
    pairOf: (a: string, b: string) => string,
    near: (q: Pt) => { n: PNode; d: number }[],
    paintFits: (e: PEdge, u: string, v: string) => number,
): boolean {
    const listed = new Set(edges);
    const lines = pieces.filter((e) => listed.has(e) && e.id.includes("#g") && e.source !== e.target);
    let changed = false;
    for (;;) {
        let best: { e: PEdge; end: "source" | "target"; to: string; d: number } | null = null;
        for (const e of lines) {
            for (const end of ["source", "target"] as const) {
                const shared = end === "source" ? e.target : e.source;
                const y = e[end];
                if ((left.get(pairOf(shared, y)) ?? 0) >= 0) {
                    continue;
                }
                for (const { n, d } of near(end === "source" ? e.points[0] : (e.points.at(-1) ?? e.points[0]))) {
                    if (
                        n.id !== y &&
                        n.id !== shared &&
                        (left.get(pairOf(shared, n.id)) ?? 0) > 0 &&
                        paintFits(e, shared, n.id) >= paintFits(e, shared, y) &&
                        (best === null || d < best.d)
                    ) {
                        best = { e, end, to: n.id, d };
                    }
                }
            }
        }
        if (best === null) {
            return changed;
        }
        const { e, end, to } = best;
        const shared = end === "source" ? e.target : e.source;
        const from = pairOf(shared, e[end]);
        const into = pairOf(shared, to);
        left.set(from, (left.get(from) ?? 0) + 1);
        left.set(into, (left.get(into) ?? 0) - 1);
        e[end] = to;
        changed = true;
    }
}

/**
 * Whether a line came to its end through a node: a point back along it, half the node's size or the line's length
 * from the end, is inside the node's box, and the end is not at its middle (a program that runs its lines to the
 * centers ends them there).
 * @param pts - the line, from the end
 * @param b - the node's box
 * @returns true when the line ran through the node to end on its far side
 */
export function cameThrough(pts: readonly Pt[], b: PBox): boolean {
    const size = Math.min(bw(b), bh(b));
    const end = pts[0];
    if (pts.length < 2 || Math.hypot(end[0] - cx(b), end[1] - cy(b)) < size / 4) {
        return false;
    }
    let left = size / 2;
    let q = end;
    for (const p of pts.slice(1)) {
        const len = Math.hypot(p[0] - q[0], p[1] - q[1]);
        if (len >= left) {
            q = [q[0] + ((p[0] - q[0]) / len) * left, q[1] + ((p[1] - q[1]) / len) * left];
            break;
        }
        left -= len;
        q = p;
    }
    return inside(q, b);
}

/**
 * The shapes no reader sees: each drawn wholly under an opaque shape drawn after it (the cover's outline holds every
 * point of the shape's, within half a pixel, and a stroke's every point by half its width), and not drawn with a line,
 * as a program that draws each edge whole draws its arrowheads right after its line (a head under a node drawn over it
 * stays the line's, as graphty's side keeps its own there). json-cyjs-perf draws its 500 nodes over one another, and
 * graphty hides the ones it draws under another: the oracle's hidden discs were read as arrowheads at the lines ending
 * there and as strays (#5196).
 * A shape drawn after a body the reader sees inside it covers nothing: the program's document order is not the order it
 * paints in there (Cytoscape desktop exports a compound node's box after its children, gml-specimen-groups).
 * @param prims - every primitive of the drawing, in document order
 * @param candidates - the shapes that may be hidden
 * @param seen - the shapes already read as seen (the nodes' bodies)
 * @returns the hidden ones
 */
export function hiddenShapes(prims: readonly Prim[], candidates: readonly Prim[], seen: readonly Prim[] = []): Prim[] {
    const byIndex = new Map(prims.map((p) => [p.index, p]));
    const covers = prims.filter(
        (c) =>
            c.kind === "shape" &&
            c.closed &&
            (c.subpaths?.length ?? 1) <= 1 &&
            c.tag !== PAINTED_OUTLINE &&
            c.points.length >= 3 &&
            (c.fill?.opacity ?? 0) >= OPAQUE,
    );
    // a line's own arrowheads follow it, the line first (Cytoscape.js, Cytoscape desktop, Graphviz), each by one of its
    // ends (json-cyjs-perf draws its first node right after its last line, far from either end); the pieces of its
    // other end may come between: yEd draws a line, its source end's bars, circle and crow's foot, then its target
    // head, which another edge's head of the same make can cover exactly (graphml-synthetic-edges n17 -> n25 and
    // n19 -> n27 under n8 -> n25's and n10 -> n27's blue heads), and graphty draws both there too
    const nearEnd = (q: Prim, p: Prim): boolean =>
        q.kind === "path" &&
        q.stroke !== null &&
        [q.points[0], q.points.at(-1)].some((e) => e !== undefined && toBox(e, p.box) <= OWN_HEAD_REACH);
    // other shapes in between are other heads of the line, three at most: more are other things (json-cyjs-perf's nodes)
    const withLine = (p: Prim): boolean => {
        let shapes = 0;
        for (let i = p.index - 1; i >= p.index - OWN_PIECES_BACK && shapes < 3; i--) {
            const q = byIndex.get(i);
            if (q === undefined || q.kind === "text") {
                return false;
            }
            if (nearEnd(q, p)) {
                return true;
            }
            shapes += q.kind === "shape" ? 1 : 0;
        }
        return false;
    };
    // a stroke reaches half its width past the outline it is drawn along: a border drawn under its own fill shows
    // (cx2-signor-aml's compound nodes)
    const under = (p: Prim, c: Prim): boolean => {
        const half = p.stroke === null ? null : p.stroke.width / 2;
        return p.points.every((q) =>
            half === null
                ? inPolygon(q, c.points) || toOutline(q, c.points) <= INSIDE_SLACK
                : inPolygon(q, c.points) && toOutline(q, c.points) >= half,
        );
    };
    const paintsOver = (c: Prim): boolean =>
        !seen.some((q) => q !== c && q.index < c.index && boxWithin(q.box, c.box) && under(q, c));
    return candidates.filter(
        (p) =>
            p.kind === "shape" &&
            p.points.length > 0 &&
            !withLine(p) &&
            covers.some((c) => c.index > p.index && boxWithin(p.box, c.box) && under(p, c) && paintsOver(c)),
    );
}

/** How far off a box's outline a piece of that box's own drawing may run (`outlinePiece` in `associate`). */
const OUTLINE_PX = 1.5;

/**
 * How far a line's end may lie from where a node graphty draws nothing for sits (`undrawnEnds`), past the longest
 * arrowhead graphty draws at it: graphty runs its line on to the head's tip, where a program may stop its line at the
 * head's back (gml-synthetic-coverage 49 -> 60, yEd's crow's foot at a node it draws nothing for).
 */
const UNDRAWN_END_REACH = 4;

/**
 * The edge ends at nodes graphty draws nothing for (WikiPathways' anchors: a 2 px node of no opacity, on another
 * edge's line, that an edge ends at): each where graphty's lines end at it, carried into the oracle's frame by the
 * nodes both drawings hold. Only lines' ends see them; they are no body of the drawing. So is a node graphty draws
 * whose body the oracle's reader found nothing for, at graphty's box carried: a program may draw a node as no body
 * at all (draw.io's stand-in draws yEd's flowchart annotation as an open bracket, `graphml-synthetic-nodes`
 * generic-11), and the line it draws to it ends there, not at a container whose box lies 235 px off. None where
 * graphty laid the graph out itself, which relates no place to the oracle's.
 * @param guide - graphty's drawing
 * @param nodes - the oracle's nodes found so far, by id
 * @param fit - graphty's drawing carried into the oracle's (`guideFrame`)
 * @returns the undrawn ends, as nodes, each with how far a line's end may lie from it
 */
function undrawnEnds(guide: PScene, nodes: ReadonlyMap<string, PNode>, fit: Similarity | null): Map<PNode, number> {
    if (fit === null) {
        return new Map();
    }
    const drawn = new Set([...guide.nodes.map((n) => n.id), ...guide.groups.map((g) => g.id), ...nodes.keys()]);
    const at = new Map<string, Pt[]>();
    const headAt = new Map<string, number>();
    for (const e of guide.edges) {
        const ends: [string, Pt | undefined, "source" | "target"][] = [
            [e.source, e.points[0], "source"],
            [e.target, e.points.at(-1), "target"],
        ];
        for (const [id, q, end] of ends) {
            if (q !== undefined && !drawn.has(id)) {
                at.set(id, [...(at.get(id) ?? []), apply(fit, q)]);
                const head = Math.max(0, ...e.arrows.filter((a) => a.end === end).map((a) => a.length));
                headAt.set(id, Math.max(headAt.get(id) ?? 0, head * fit.scale));
            }
        }
    }
    // the box of every line's end at it: a point for an anchor, its outline's reach for a node of some size drawn in
    // the canvas's own color (xgmml-wp4271-cy3-export: a 90 x 25 white ellipse, its lines ending round it)
    const bodiless = guide.nodes
        .filter((n) => !nodes.has(n.id) && !n.id.startsWith("cap-"))
        .map((n): [string, PBox] => [
            n.id,
            carryBox(fit, { x0: n.cx - n.w / 2, y0: n.cy - n.h / 2, x1: n.cx + n.w / 2, y1: n.cy + n.h / 2 }),
        ]);
    return new Map(
        [...[...at].map(([id, pts]): [string, PBox] => [id, boxOfPoints(pts)]), ...bodiless].map(
            ([id, box]): [PNode, number] => [
                {
                    id,
                    cx: cx(box),
                    cy: cy(box),
                    w: bw(box),
                    h: bh(box),
                    shape: null,
                    fill: null,
                    stroke: null,
                    label: null,
                },
                UNDRAWN_END_REACH + (headAt.get(id) ?? 0),
            ],
        ),
    );
}

/**
 * How far from a line's end an arrowhead drawn with it may start: a half arrow's base corner, and a line drawn in pieces
 * stopping a piece short of its base (cys-syn-mappings 408->414: 6 px, 192->204: 3 px).
 */
const OWN_HEAD_REACH = 8;

/** How many primitives back from a head its own line may be drawn: the line, then its other end's pieces (`hiddenShapes`). */
const OWN_PIECES_BACK = 8;

/** How many times longer than it is wide an arrowhead drawn alone, with no line, may be. */
const HEAD_MOST_LONG = 4;

/** The most of the sheet's longer side an arrowhead spans. */
const HEAD_MOST = 0.5;

/** The arrowheads drawn with a line, by the end each caps: its source's, its target's. */
type OwnHeads = readonly [readonly Prim[], readonly Prim[]];

/**
 * A line drawn in whole pieces of its pattern (Cytoscape desktop's arrows and slashes) stops where its last whole piece
 * ends, up to a piece short of where the line itself ends (cx2-syn-mappings 327->333: eight arrows 18.7 px apart stop
 * 8.6 px short of node 333, so its route and its label's place along it were read against a shorter line). An end with
 * no arrowhead of its own is carried on along the line to its node's box where that lies within one piece; an end
 * capped by an arrowhead stops at the head, and an end whose node lies farther off stays as read.
 * @param points - the band's route
 * @param nodes - the nodes it runs between
 * @param own - the arrowheads drawn with it, at its first end and at its last
 * @param piece - how far apart its pieces are, or undefined for a band of one outline
 * @returns the route, each such end carried to its node
 */
function carriedToNodes(
    points: readonly Pt[],
    nodes: readonly [PNode, PNode],
    own: OwnHeads,
    piece: number | undefined,
): Pt[] {
    const out = [...points];
    if (piece === undefined || !(piece > 0) || out.length < 2) {
        return out;
    }
    const boxOf = (n: PNode): PBox => ({
        x0: n.cx - n.w / 2,
        y0: n.cy - n.h / 2,
        x1: n.cx + n.w / 2,
        y1: n.cy + n.h / 2,
    });
    const carry = (end: Pt, from: Pt, heads: readonly Prim[]): Pt => {
        const d = Math.hypot(end[0] - from[0], end[1] - from[1]);
        // the node at this end: the one whose box lies nearer it
        const node = nodes.map((n) => ({ n, d: toBox(end, boxOf(n)) })).sort((a, b) => a.d - b.d)[0].n;
        if (heads.length > 0 || d === 0 || inside(end, boxOf(node))) {
            return end;
        }
        const [ux, uy] = [(end[0] - from[0]) / d, (end[1] - from[1]) / d];
        for (let s = 0.25; s <= piece; s += 0.25) {
            const q: Pt = [end[0] + ux * s, end[1] + uy * s];
            if (inside(q, boxOf(node))) {
                return q;
            }
        }
        return end;
    };
    out[0] = carry(out[0], out[1], own[0]);
    out[out.length - 1] = carry(out[out.length - 1], out[out.length - 2], own[1]);
    return out;
}

/** What else places a line's ends: its own arrowheads, and how much farther than a line's end may lie from its node. */
interface EndsBy {
    own?: OwnHeads;
    slack?: number;
    /** The line's own stroke width, which tells apart lines of one color between nodes drawn on one another. */
    width?: number;
}

const strayOf = (p: Prim): PStray => ({
    index: p.index,
    tag: p.tag,
    kind: p.kind,
    box: p.box,
    fill: p.fill?.color ?? null,
    stroke: p.stroke?.color ?? null,
    text: p.text?.content ?? null,
    ...(p.lettering === true ? { lettering: true as const } : {}),
});

/** How the oracle's primitives were associated: by the file's names, by geometry, or both. */
export interface Association {
    scene: PScene;
    /** "markup" when every node came from the program's own names, "geometry" when none did. */
    method: "markup" | "geometry" | "mixed";
    /** The graphty-to-oracle similarity that guided the geometric step, when one ran. */
    guide: { pairs: number; source: "nodes" | "labels" | "texts" | "extent" | "label-anchors" } | null;
}

/**
 * A vector oracle's own account of where its program drew each node (`drawn` in its metadata): the node's id, its
 * center and its bounding box's size and corners, in the SVG's pixels (vis-network's getPositions and getBoundingBox).
 * The box holds the node's label, so a label drawn below the shape puts it off the center.
 */
export interface DrawnNodes {
    nodes: { id: string; x: number; y: number; w: number; h: number; box?: PBox }[];
    /** The view's scale: the SVG's pixels to one of the program's own (vis-network's `observed.scale`). */
    scale?: number;
}

/**
 * The oracle's primitives with each shape, picture or text drawn centered on a node the program says it drew there
 * named as that node, as markup would name it: the only identity a drawing with no ids and no legible labels has
 * (json-vis-siblings: no positions in the file, labels below vis-network's draw threshold). A primitive centered on
 * two drawn nodes, or larger than the node's box, stays unnamed. A text is named only for a node whose box is centered
 * on it, one that draws its label inside its shape: a node whose label is drawn below its shape has a box off its
 * center, and the text on its center is another node's label (json-vis-nodelegend: 1002's Server sits on 1004's dot).
 * @param prims - the oracle's primitives
 * @param drawn - where the program drew each node
 * @returns the primitives, the named ones with a node hint
 */
export function nameDrawnNodes(prims: readonly Prim[], drawn: DrawnNodes): Prim[] {
    const labelInside = (n: DrawnNodes["nodes"][number]): boolean =>
        n.box === undefined ||
        (Math.abs(cx(n.box) - n.x) <= 1 + 0.1 * n.w && Math.abs(cy(n.box) - n.y) <= 1 + 0.1 * n.h);
    // each line of a label drawn inside its shape lies within the node's box, the outer lines off its center
    // (json-vis-synth: 29's "multi\nline\nlabel")
    const inBox = (p: Prim, b: PBox): boolean =>
        p.box.x0 >= b.x0 - 1 && p.box.x1 <= b.x1 + 1 && p.box.y0 >= b.y0 - 1 && p.box.y1 <= b.y1 + 1;
    const centered = (p: Prim, n: DrawnNodes["nodes"][number]): boolean =>
        Math.abs(cx(p.box) - n.x) <= 1 + 0.1 * n.w && Math.abs(cy(p.box) - n.y) <= 1 + 0.1 * n.h;
    // an icon glyph centered on a drawn node is its body whatever its box holds, and the words in that box are its
    // label below it (json-vis-synth 14, vis-network's icon node); a word on a dot's center stays unnamed. A glyph is
    // one private-use character (FontAwesome's and its kind's), or one character of any font as wide as the box the
    // program drew for the node, as vis-network sizes an icon node's box to its icon (vis-network-specimen-images-charts:
    // icon.code "A" in DejaVu Sans)
    // ponytail: the box's width alone tells an icon of an ordinary character from a one-letter label, which vis-network
    // boxes with its margin; a program sizing a one-letter label's box to its font size would need its shape here
    const glyphOn = (p: Prim, n: DrawnNodes["nodes"][number]): boolean =>
        p.text !== null &&
        centered(p, n) &&
        (iconGlyph(p.text) ||
            (/^.$/su.test(p.text.content) && Math.abs(n.w - p.text.sizePx) <= 1 && n.h >= p.text.sizePx - 1));
    const iconOf = new Set(drawn.nodes.filter((n) => prims.some((p) => glyphOn(p, n))));
    const on = (p: Prim, n: DrawnNodes["nodes"][number]): boolean =>
        (p.kind === "shape" || p.kind === "image" || (p.text !== null && iconGlyph(p.text))
            ? centered(p, n)
            : glyphOn(p, n) ||
              ((labelInside(n) || iconOf.has(n)) && (centered(p, n) || (n.box !== undefined && inBox(p, n.box))))) &&
        bw(p.box) <= 1.5 * n.w + 2 &&
        bh(p.box) <= 1.5 * n.h + 2;
    // A node's shapes are drawn together: a shape centered on a node that already has a shape, with another node's
    // shape drawn in between, is drawn over it later and is no piece of it (json-vis-siblings: vis-network paints its
    // arrowheads after every node, and five lying on a neighbor's center were read as its body, their lines left headless)
    const shaped = new Set<string>();
    let lastShapeOf: string | null = null;
    return prims.map((p) => {
        if (p.hint !== null || (p.kind !== "shape" && p.kind !== "image" && p.text === null)) {
            return p;
        }
        const at = drawn.nodes.filter((n) => on(p, n));
        if (at.length !== 1) {
            return p;
        }
        const { id } = at[0];
        if (p.kind === "shape") {
            if (shaped.has(id) && lastShapeOf !== id) {
                return p;
            }
            shaped.add(id);
            lastShapeOf = id;
        }
        if (p.text !== null && glyphOn(p, at[0])) {
            drawnGlyphs.add(p.text);
        }
        return { ...p, hint: { role: "node", id, key: id } };
    });
}

/** vis-network's default node margin and border width, in its own pixels. */
const VIS_MARGIN = 5;
const VIS_BORDER = 1;

/**
 * A node the program names but drew no body for (vis-network's text node, its words alone) takes its place and size
 * from where the program says it drew it, not from its words: vis-network runs each line to its center and ends the
 * arrowhead at that box, its words and a 5 px margin each side (json-vis-synth 3 -> 4). A box holding a label drawn
 * off the center reaches out from the center only as far as it does on its nearer side.
 * @param nodes - the nodes named so far, changed in place
 * @param drawn - where the program drew each node, if it said
 * @param resolveId - the drawn id as graphty's
 */
function drawnBodyless(
    nodes: Map<string, PNode>,
    drawn: DrawnNodes | undefined,
    resolveId: (raw: string) => string,
): void {
    for (const d of drawn?.nodes ?? []) {
        const id = resolveId(d.id);
        const n = nodes.get(id);
        if (
            n === undefined ||
            d.box === undefined ||
            (n.shape !== null && n.faceless?.some(iconGlyph) !== true) ||
            n.fill !== null ||
            n.stroke !== null ||
            (n.pictures?.length ?? 0) > 0
        ) {
            continue;
        }
        const hw = Math.min(d.x - d.box.x0, d.box.x1 - d.x);
        const hh = Math.min(d.y - d.box.y0, d.box.y1 - d.y);
        if (!(hw > 0 && hh > 0)) {
            continue;
        }
        if (n.faceless?.some(iconGlyph) === true) {
            // An icon node's glyph is its body (nodeFrom), its box holding the glyph alone; vis-network ends its lines
            // and arrowheads at that box with the node's margin and border round it (Icon.resize, _distanceToBorder:
            // json-vis-synth 13 -> 14 -> 15).
            // ponytail: vis-network's default margin (5) and border (1); a file setting others would need them here
            const k = drawn?.scale;
            if (k !== undefined) {
                const out = 2 * (VIS_MARGIN + VIS_BORDER) * k;
                nodes.set(id, { ...n, endBox: { w: 2 * hw + out, h: 2 * hh + out } });
            }
            continue;
        }
        nodes.set(id, { ...n, cx: d.x, cy: d.y, w: 2 * hw, h: 2 * hh, drawnBox: true });
    }
}

/** The line classes a band along a line is drawn in; a pattern drawn as a shape is a line of its own. */
const BAND_CLASSES: ReadonlySet<string> = new Set(["solid", "dashed", "dotted", "dash-dot"]);

/**
 * The lines that are bands along another line between the same nodes, each set on that line: a wider one drawn under a
 * narrower one along the same route is its outline (Cytoscape.js's line outline, vis-network's edge background, in
 * dashes of its own with `background.dashes`), and one drawn over it, solid, is its overlay (Cytoscape.js's
 * `overlay-*`). Only while more lines run between the two nodes than graphty draws edges there: coincident edges of
 * different widths (Cytoscape.js's haystack edges between one pair, cyjs-genemania) are each an edge.
 * @param edges - the edges found so far
 * @param drawnAt - where in the drawing each edge found by geometry was drawn
 * @param guide - graphty's drawing
 * @returns the lines taken as bands, to be dropped as edges
 */
function bandsAlongLines(edges: readonly PEdge[], drawnAt: ReadonlyMap<PEdge, number>, guide: PScene): PEdge[] {
    const pairOf = (e: { source: string; target: string }): string =>
        e.source < e.target ? `${e.source}\u0000${e.target}` : `${e.target}\u0000${e.source}`;
    const count = (list: readonly { source: string; target: string }[]): Map<string, number> => {
        const by = new Map<string, number>();
        list.forEach((e) => by.set(pairOf(e), (by.get(pairOf(e)) ?? 0) + 1));
        return by;
    };
    const [lines, drawn] = [count(edges), count(guide.edges)];
    const taken: PEdge[] = [];
    for (const wide of edges) {
        const band = wide.stroke;
        const pair = pairOf(wide);
        if (
            !wide.id.includes("#g") ||
            band === null ||
            !BAND_CLASSES.has(band.dashClass) ||
            !Number.isFinite(band.width) ||
            (lines.get(pair) ?? 0) <= (drawn.get(pair) ?? 0)
        ) {
            continue;
        }
        const tol = Math.max(band.width, 2);
        const line = edges.find(
            (e) =>
                e !== wide &&
                !taken.includes(e) &&
                e.id.includes("#g") &&
                e.stroke !== null &&
                pairOf(e) === pair &&
                band.width >= 1.2 * e.stroke.width &&
                sameRoute(e.points, wide.points, tol),
        );
        const over = line !== undefined && (drawnAt.get(line) ?? -1) < (drawnAt.get(wide) ?? -1);
        if (
            line === undefined ||
            (over ? line.overlay : line.outline) !== undefined ||
            (over && band.dashClass !== "solid")
        ) {
            continue;
        }
        const paint = { color: band.color, opacity: band.opacity, width: band.width };
        if (over) {
            line.overlay = paint;
        } else {
            line.outline = { ...paint, ...(band.dashClass === "solid" ? {} : { dashClass: band.dashClass }) };
        }
        lines.set(pair, (lines.get(pair) ?? 0) - 1);
        taken.push(wide);
    }
    return taken;
}

/** How close the line ends at a node drawn as nothing must lie to be one point, in oracle pixels. */
const ONE_POINT = 1;

/**
 * Places a node the markup names but draws no body for where its lines meet, not at its label: Pajek draws an `empty`
 * vertex as its label alone, set off from the vertex, and runs every line to the vertex's center (pajek-lin-rel4 v228,
 * whose label sits 16 px from where its lines end; pajek-synth-vertices `empty 6`). Only where two or more line ends
 * meet at one point: a Graphviz plaintext node's lines end round its label's box, each at another point.
 * @param nodes - the nodes the markup named, changed in place
 * @param edges - the edges the markup named
 */
function placeUndrawnBodies(nodes: Map<string, PNode>, edges: readonly PEdge[]): void {
    for (const [id, n] of nodes) {
        if (n.shape !== null || n.fill !== null || n.stroke !== null || n.pictures !== undefined) {
            continue;
        }
        const ends = edges.flatMap((e) => [
            ...(e.source === id ? [e.points[0]] : []),
            ...(e.target === id ? [e.points.at(-1) ?? e.points[0]] : []),
        ]);
        const box = boxOfPoints(ends);
        if (ends.length >= 2 && Math.max(bw(box), bh(box)) <= ONE_POINT) {
            nodes.set(id, { ...n, cx: cx(box), cy: cy(box), w: 0, h: 0 });
        }
    }
}

/** A filled, unstroked shape: what Java's `fill3DRect` draws a body and each strip of its border as. */
const flatFill = (p: Prim): boolean => p.kind === "shape" && p.fill !== null && p.stroke === null;

/**
 * The frame four shapes make, when they are a raised border: Java's `fill3DRect`, which yEd draws a UML class node and a
 * 3D rectangle with, draws four strips of one thickness all round a body, a light one left and top and a dark one
 * bottom and right (`graphml-libcitygml-mapping` CityObject: 1 px strips round a 154 x 26 body, 156 x 28 together, the
 * size the file gives). One strip lies along each side of their box; a strip's own box is read from its sampled
 * outline, which may fall a few percent short of its corners (a 208 px top strip reads 204.55).
 * @param strips - the four shapes
 * @returns the frame's outer box and its thickness, or null when they are none
 */
function raisedFrame(strips: readonly Prim[]): { box: PBox; thickness: number } | null {
    if (strips.length !== 4 || !strips.every(flatFill)) {
        return null;
    }
    const thin = (p: Prim): number => Math.min(bw(p.box), bh(p.box));
    const thickness = thin(strips[0]);
    const box = union(strips.map((p) => p.box));
    const round = 0.01;
    const near = (a: number, b: number): boolean => Math.abs(a - b) <= round;
    const side = ({ box: b }: Prim): string | null => {
        const tall = bh(b) > bw(b);
        const spans = tall ? bh(b) >= 0.9 * bh(box) : bw(b) >= 0.9 * bw(box);
        const [low, high] = tall ? [near(b.x0, box.x0), near(b.x1, box.x1)] : [near(b.y0, box.y0), near(b.y1, box.y1)];
        return spans && low !== high ? `${tall ? "x" : "y"}${low ? "0" : "1"}` : null;
    };
    const sides = new Set(strips.map(side));
    return thickness > 0 && !sides.has(null) && sides.size === 4 && strips.every((p) => near(thin(p), thickness))
        ? { box, thickness }
        : null;
}

/**
 * The drawing with each raised border folded into its body, so a strip is not read as an arrowhead at a line stopping
 * on it, and the body has its whole size. `associate` keeps the strips as strays: they are drawn, and graphty's flat box
 * does not draw them. The body is inside the frame, drawn just before it, or
 * under it at the frame's own size, drawn before the node's label (yEd's 3D rectangle in GML, gml-synthetic-coverage
 * v10: an 80 x 40 body, the label, then the strips along the body's edge). Strips round no body are left as they are.
 * @param prims - the oracle's primitives
 * @returns the primitives, each raised body at its whole size and its strips gone
 */
export function foldRaisedBorders(prims: readonly Prim[]): Prim[] {
    const out: Prim[] = [];
    const same = (a: PBox, b: PBox, by: number): boolean =>
        [a.x0 + by - b.x0, a.y0 + by - b.y0, b.x1 - a.x1 + by, b.y1 - a.y1 + by].every((d) => Math.abs(d) <= 0.01);
    for (let i = 0; i < prims.length; i++) {
        const frame = raisedFrame(prims.slice(i, i + 4));
        const at =
            frame === null
                ? -1
                : out.findIndex(
                      (p) => flatFill(p) && (same(frame.box, p.box, 0) || same(frame.box, p.box, frame.thickness)),
                  );
        if (frame === null || at < 0) {
            out.push(prims[i]);
            continue;
        }
        const body = out[at];
        const [sx, sy] = [bw(frame.box) / bw(body.box), bh(frame.box) / bh(body.box)];
        const [mx, my] = [cx(frame.box), cy(frame.box)];
        const points = body.points.map(([x, y]): Pt => [mx + (x - mx) * sx, my + (y - my) * sy]);
        out[at] = { ...body, box: frame.box, points };
        i += 3;
    }
    return out;
}

/**
 * Whether three shapes are a two-part bevel: a flat lower half, an upper half over it by a pixel at most, and a line
 * inside the two.
 * @param lower - the first shape
 * @param upper - the next
 * @param line - the one after it
 * @returns true for such shapes
 */
function areBevelHalves(lower: Prim, upper: Prim, line: Prim | undefined): boolean {
    const halves = [lower, upper].every((p) => p.tag === "path" && p.stroke === null && p.fill !== null);
    const aligned =
        Math.abs(lower.box.x0 - upper.box.x0) <= 0.01 &&
        Math.abs(lower.box.x1 - upper.box.x1) <= 0.01 &&
        upper.box.y1 >= lower.box.y0 &&
        upper.box.y1 - lower.box.y0 <= 1.5;
    if (!halves || !aligned || lower.fill?.gradient !== null || line?.fill !== null || line.stroke === null) {
        return false;
    }
    const { box } = line;
    return box.x0 > lower.box.x0 && box.x1 < lower.box.x1 && box.y0 > upper.box.y0 && box.y1 < lower.box.y1;
}

/**
 * The drawing with each two-part bevel read as the one body it is: yEd paints its BevelNode family as a flat lower half
 * and, over it, an upper half in a ramp, the two overlapping by a pixel, with the node's line inside them. Neither is
 * the node, and alone each is a box half its size. Two such halves become a whole body painted as both were.
 * @param prims - the oracle's primitives
 * @returns the primitives, each bevel's two halves one body
 */
export function foldBevelHalves(prims: readonly Prim[]): Prim[] {
    const out: Prim[] = [];
    for (let i = 0; i < prims.length; i++) {
        const [lower, upper, line] = [prims[i], prims[i + 1], prims.at(i + 2)];
        const ramp = upper?.fill?.gradient;
        const halves = ramp !== null && ramp !== undefined && areBevelHalves(lower, upper, line);
        if (!halves) {
            out.push(lower);
            continue;
        }
        const box = union([lower.box, upper.box]);
        const seam = bh(upper.box) / bh(box);
        const color = lower.fill?.color ?? "#000000";
        const { squareCorner: _seam, ...body } = upper;
        out.push({
            ...body,
            box,
            points: [
                ...upper.points.filter(([, y]) => y < lower.box.y0),
                ...lower.points.filter(([, y]) => y > upper.box.y1),
            ],
            fill: {
                color: upper.fill?.color ?? color,
                opacity: upper.fill?.opacity ?? 1,
                gradient: {
                    ...ramp,
                    stops: [
                        ...ramp.stops.map((s) => ({ ...s, offset: s.offset * seam })),
                        { color, opacity: 1, offset: seam },
                        { color, opacity: 1, offset: 1 },
                    ],
                },
            },
        });
        i += 1;
    }
    return out;
}

/**
 * Associates an oracle's primitives with graph elements.
 * @param primitives - the oracle's primitives (`readSvgPrimitives`)
 * @param width - the oracle's rendered width
 * @param height - the oracle's rendered height
 * @param guide - graphty's drawing of the same file, in graphty pixels
 * @param options - what is known of graphty's drawing
 * @param options.ownLayout - graphty placed no node where the file did (the file stores no positions): its layout is
 *     its own, so the two drawings' extents relate no node to any body, and only ids or labels can pair them
 * @param options.drawn - where the program says it drew each node (`nameDrawnNodes`): a node it names but drew no body
 *     for is as large as the program drew it (`drawnBodyless`)
 * @param options.fillOverStroke - the program paints a node's fill over the inner half of its outline (Cytoscape
 *     desktop, `strokeShowing`): a stroke an opaque fill on the same points covers is read at the half showing
 * @returns the oracle scene
 */
export function associate(
    primitives: readonly Prim[],
    width: number,
    height: number,
    guide: PScene,
    options: { ownLayout?: boolean; drawn?: DrawnNodes; fillOverStroke?: boolean } = {},
): Association {
    const fillOverStroke = options.fillOverStroke === true;
    const prims = foldBevelHalves(foldRaisedBorders(primitives));
    const kept = new Set(prims.map((p) => p.index));
    const strips = primitives.filter((p) => !kept.has(p.index));
    const used = new Set<number>();
    const take = (p: Prim): Prim => {
        used.add(p.index);
        return p;
    };

    // ---- background: a filled shape over (nearly) the whole canvas, before anything else is drawn
    let background: string | null = null;
    for (const p of prims) {
        if (p.kind === "shape" && p.fill !== null && area(p.box) >= 0.9 * width * height) {
            background ??= p.fill.color;
            take(p);
        }
    }
    const canvas = background ?? "#ffffff";

    // ---- what the markup names
    const hinted = new Map<string, Prim[]>();
    for (const p of prims) {
        if (p.hint !== null && p.hint.role !== "graph" && !used.has(p.index)) {
            const key = `${p.hint.role}\u0000${p.hint.key}`;
            hinted.set(key, [...(hinted.get(key) ?? []), p]);
        }
    }
    // The markup's ids as graphty's: Gephi writes a space in an id as "_" in its id class.
    const guideIds = new Set(guide.nodes.map((n) => n.id));
    const folded = new Map<string, string[]>();
    for (const g of guideIds) {
        const f = g.replace(/\s/g, "_");
        folded.set(f, [...(folded.get(f) ?? []), g]);
    }
    const resolveId = (raw: string): string => {
        if (guideIds.has(raw)) {
            return raw;
        }
        const hit = folded.get(raw.replace(/\s/g, "_"));
        return hit?.length === 1 ? hit[0] : raw;
    };
    const knownIds = new Set([...guideIds, ...prims.flatMap((p) => (p.hint?.role === "node" ? [p.hint.id] : []))]);
    const nodes = new Map<string, PNode>();
    // what each node was built from, to read again once graphty's frame is known (`labelPictureOf`)
    const built = new Map<string, { shapes: Prim[]; texts: PText[]; rows: ReadonlySet<Prim> | undefined }>();
    const edges: PEdge[] = [];
    const groups: PGroup[] = [];
    const keys = [...hinted.keys()].sort();
    for (const key of keys) {
        const [role, id] = key.split("\u0000");
        const ps = hinted.get(key) ?? [];
        if (role === "node") {
            const shapes = ps.filter((p) => p.kind === "shape" || p.kind === "image");
            const nid = resolveId(ps[0]?.hint?.id ?? id);
            const texts = ps.flatMap((p) => (p.text ? [p.text] : []));
            built.set(nid, { shapes, texts, rows: undefined });
            nodes.set(nid, nodeFrom(nid, shapes, texts, undefined, fillOverStroke));
            ps.forEach(take);
        }
    }
    drawnBodyless(nodes, options.drawn, resolveId);
    const edgeCount = new Map<string, number>();
    for (const key of keys) {
        const [role, id] = key.split("\u0000");
        const ps = hinted.get(key) ?? [];
        if (role === "edge") {
            const hint = ps[0]?.hint;
            const raw = hint?.ends ?? endsOfTitle(hint?.id ?? id, knownIds);
            const ends: [string, string] | null = raw === null ? null : [resolveId(raw[0]), resolveId(raw[1])];
            if (ends === null) {
                continue;
            }
            for (const whole of parallelEdges(ps)) {
                // a box round the label's words (Graphviz's HTML table, its cell borders) is the label's dress, which
                // the label backgrounds take below: no line and no arrowhead (dot-specimen-edge-labels' TABLE label
                // was read as the line, its fill and borders as arrowheads)
                const dress = new Set(whole.filter((p) => labelDress(p, whole)));
                const part = whole.filter((p) => !dress.has(p));
                const segmented = segmentedLine(part);
                // with no line drawn, a line drawn as one filled outline (Graphviz's style=tapered) is the line
                const tapered = segmented === null && longestPath(part) === undefined ? taperedLine(part) : null;
                const line = tapered?.line ?? segmented?.line ?? longestPath(part);
                if (line === undefined) {
                    continue;
                }
                const strands = tapered === null && segmented === null ? parallelStrands(part, line) : null;
                part.forEach(take);
                const pairId = `${ends[0]}->${ends[1]}`;
                const k = edgeCount.get(pairId) ?? 0;
                edgeCount.set(pairId, k + 1);
                const heads = part.filter((p) => p !== line && p !== tapered?.outline && p.kind === "shape");
                let { points } = line;
                const endOf = (h: Prim): "source" | "target" => {
                    const c: Pt = [cx(h.box), cy(h.box)];
                    const a = line.points[0];
                    const b = line.points.at(-1) ?? a;
                    return Math.hypot(c[0] - a[0], c[1] - a[1]) < Math.hypot(c[0] - b[0], c[1] - b[1])
                        ? "source"
                        : "target";
                };
                // which end a head points to, where the edge's two nodes are known and drawn apart: a head pointing
                // from the source's center toward the target's caps the target. Nodes drawn on one another say
                // nothing: Pajek's head on a line from the source's center to the target's near outline points back
                // at the source (pajek-iliad 125 -> 123)
                const tipAt = (tip: Pt, mid: Pt): "source" | "target" | null => {
                    const [from, to] = [nodes.get(ends[0]), nodes.get(ends[1])];
                    if (from === undefined || to === undefined || boxGap(boxOfNode(from), boxOfNode(to)) <= 0) {
                        return null;
                    }
                    const along = (tip[0] - mid[0]) * (to.cx - from.cx) + (tip[1] - mid[1]) * (to.cy - from.cy);
                    if (along === 0) {
                        return null;
                    }
                    return along > 0 ? "target" : "source";
                };
                const arrows = heads.map((h) => {
                    const covered = heads.length === 1 ? coveredLine(h.points, line.points, tipAt) : null;
                    if (covered !== null) {
                        ({ points } = covered);
                        return arrowFrom(h, points, covered.end, canvas);
                    }
                    const end = endOf(h);
                    points = extendToTip(points, h.points, end, h.stroke);
                    return arrowFrom(h, line.points, end, canvas);
                });
                // Graphviz's curve and icurve (and their l / r halves): a stroked stem along the line to the tip and
                // a stroked arc across it (arrows.c arrow_type_curve), both open paths; the stem carries the line to
                // the tip, the arc is the arrowhead, hollow. A piece of the route (an orthogonal route's rounded
                // corner, its next straight run) joins the line end to end; an arc of a cap joins nothing.
                const open = part.filter(
                    (q) =>
                        q !== line &&
                        segmented?.pieces.has(q) !== true &&
                        strands?.includes(q) !== true &&
                        q.kind === "path" &&
                        !q.closed &&
                        q.fill === null,
                );
                const stems = open.filter((q) => !strokedArc(q) && alongEnd(q.points, line.points, endOf(q)));
                const joints = [line, ...open.filter((q) => !strokedArc(q) && !stems.includes(q))].flatMap((q) => [
                    q.points[0],
                    q.points.at(-1) ?? q.points[0],
                ]);
                const joins = (q: Prim): boolean =>
                    [q.points[0], q.points.at(-1) ?? q.points[0]].some((a) =>
                        joints.some((b) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.05),
                    );
                const arcs = open.filter((q) => strokedArc(q) && !joins(q));
                // the stems first, so an arc is placed against the tip
                for (const p of [...stems, ...arcs]) {
                    const end = endOf(p);
                    // near the line's own end or the stem's tip (an icurve's arc sits at the stem's back, a curve's
                    // at its front)
                    const reach = Math.max(bw(p.box), bh(p.box));
                    const near = [line.points, points].some((q) => {
                        const tip = end === "target" ? (q.at(-1) ?? q[0]) : q[0];
                        return Math.hypot(cx(p.box) - tip[0], cy(p.box) - tip[1]) <= reach;
                    });
                    if (!near) {
                        continue;
                    }
                    if (arcs.includes(p)) {
                        // an l or r arc keeps the part to one side of the line (arrows.c), as graphty's cap cut to
                        // one side does: half an arrow
                        const shape = oneSided(p.points, line.points, end) ? "half" : "half-circle";
                        arrows.push({ ...arrowFrom(p, line.points, end, canvas), shape, filled: false });
                    }
                    points = extendToTip(points, p.points, end);
                }
                edges.push({
                    id: `${pairId}#${String(k)}`,
                    source: ends[0],
                    target: ends[1],
                    points,
                    // a line drawn as strands reads as the colors of its strands in the order drawn
                    stroke:
                        strands === null || line.stroke === null
                            ? line.stroke
                            : {
                                  ...line.stroke,
                                  strands: strands.map((q) => q.stroke?.color ?? line.stroke?.color ?? ""),
                              },
                    arrows,
                    label: mergeTexts(part.flatMap((p) => (p.text ? [p.text] : []))),
                });
            }
        } else if (role === "group") {
            const box = [...ps].filter((p) => p.kind === "shape").sort((a, b) => area(b.box) - area(a.box))[0];
            if (box === undefined) {
                continue;
            }
            ps.forEach(take);
            // a fill drawn in pieces under an unfilled outline (Graphviz's striped cluster: a stripe per color, then
            // the outline over them) is the group's fill, its first color, as a node's is (`piecesFirst`)
            const first = box.fill === null ? piecesFirst(ps.filter((p) => p !== box && p.kind === "shape")) : null;
            const pieces = first === null ? [] : ps.filter((p) => p !== box && p.kind === "shape" && p.fill !== null);
            groups.push({
                id: ps[0]?.hint?.id ?? id,
                box: box.box,
                fill: first?.fill ?? box.fill,
                stroke: box.stroke,
                label: mergeTexts(ps.flatMap((p) => (p.text ? [p.text] : []))),
                members: [],
                ...(pieces.length > 0
                    ? { faces: pieces.map((p) => ({ box: p.box, color: p.fill?.color ?? "#000000" })) }
                    : {}),
            });
        }
    }
    placeUndrawnBodies(nodes, edges);
    const fromMarkup = nodes.size;

    // ---- geometry, guided by graphty's drawing, for what the markup did not name
    const free = (): Prim[] => prims.filter((p) => !used.has(p.index));
    // a specimen sheet's caption (`cap-*`) is words, never a body: drawn as text only, it would take the body of the
    // specimen beside it (the captions are left out of the comparison, and still frame it as texts)
    const guideNodes = guide.nodes.filter((n) => !nodes.has(n.id) && !n.id.startsWith("cap-"));
    let guideInfo: Association["guide"] = null;
    if (guideNodes.length > 0) {
        const pool = free();
        const containers = containerGroups(guide);
        // Through one frame: graphty's drawing carried into the oracle's, refitted once on the bodies it finds; the
        // frame graphty's groups are carried into the oracle's by is the refit one, when there is one.
        const frameThrough = (at: Seed | null): { framed: Map<string, Prim[]>; groupFrame: Similarity | null } => {
            if (at === null) {
                return { framed: new Map(), groupFrame: null };
            }
            const first = matchBodies(guideNodes, pool, through(at.t), containers);
            const pairs = [...first].map(([id, shapes]) => {
                const g = guideNodes.find((n) => n.id === id);
                const box = union(shapes.map((q) => q.box));
                return { from: [g?.cx ?? 0, g?.cy ?? 0] as Pt, to: [cx(box), cy(box)] as Pt };
            });
            const refit =
                pairs.length >= 3
                    ? fitSimilarity(
                          pairs.map((q) => q.from),
                          pairs.map((q) => q.to),
                      )
                    : null;
            // the refit is a least-squares fit of body centers, which a few bodies drawn off their node's center (a
            // shadow, an event ring) can turn and shift enough to lose a body the first frame found
            // (yed-graphml-specimen-node-shapes-p3's corner anchor): it stands only where it finds as many
            const again = refit === null ? null : matchBodies(guideNodes, pool, through(refit), containers);
            const best =
                again === null || refit === null || again.size < first.size
                    ? { framed: first, groupFrame: at.t }
                    : { framed: again, groupFrame: refit };
            // A specimen sheet's corner anchors fix the frame, as they do the comparison's (`compareOracle`): a fit
            // on the bodies they found, theirs alone, finds the anchor the others' fit turned off its corner
            // (yed-live-graphml-specimen-labels-p5's anchor-sw, 7 px off through a frame turned 0.3 degrees)
            const corners = [...best.framed].filter(([id]) => id.startsWith("anchor-"));
            if (corners.length < 2) {
                return best;
            }
            const bodyAt = ([id, shapes]: [string, Prim[]]): { from: Pt; to: Pt } => {
                const g = guideNodes.find((n) => n.id === id);
                const box = union(shapes.map((q) => q.box));
                return { from: [g?.cx ?? 0, g?.cy ?? 0], to: [cx(box), cy(box)] };
            };
            const cornerPairs = corners.map(bodyAt);
            const byCorners = fitSimilarity(
                cornerPairs.map((q) => q.from),
                cornerPairs.map((q) => q.to),
            );
            if (byCorners === null) {
                return best;
            }
            const third = matchBodies(guideNodes, pool, through(byCorners), containers);
            return third.size >= best.framed.size ? { framed: third, groupFrame: byCorners } : best;
        };
        // The free texts both draw frame the drawing too (a specimen sheet's captions, where its nodes carry no
        // labels), when they find more bodies than the frame without them: a program may set every caption off its
        // node by more than a small node's size.
        const ownLayout = options.ownLayout === true;
        let seed = unlessChance(seedTransform(guide, nodes, pool, width, height), ownLayout);
        let { framed, groupFrame } = frameThrough(seed);
        const byTexts = unlessChance(seedTransform(guide, nodes, pool, width, height, true), ownLayout);
        if (byTexts !== null && byTexts !== seed && byTexts.source === "texts") {
            const other = frameThrough(byTexts);
            if (other.framed.size > framed.size) {
                seed = byTexts;
                ({ framed, groupFrame } = other);
            }
        }
        // At each node's own label, wherever the program put it: what holds when the program laid
        // the graph out otherwise, or drew its labels elsewhere relative to its nodes.
        let anchored = new Map<string, Prim[]>();
        if (seed !== null && seed.anchors.size > 0) {
            const { anchors } = seed;
            const textScale = median(
                guideNodes.flatMap((n) => {
                    const at = anchors.get(n.id)?.text;
                    return at && n.label && n.label.sizePx > 0 ? [at.sizePx / n.label.sizePx] : [];
                }),
            );
            const framedGroups = through(groupFrame ?? seed.t);
            anchored = matchBodies(
                guideNodes,
                pool,
                (n) => {
                    const at = anchors.get(n.id);
                    return at === undefined
                        ? null
                        : { x: cx(at.box), y: cy(at.box), s: textScale * guideSize(n), reach: 1.5 };
                },
                containers,
                framedGroups,
            );
        }
        const useAnchors = anchored.size > framed.size;
        guideInfo = seed === null ? null : { pairs: seed.pairs, source: useAnchors ? "label-anchors" : seed.source };
        const chosen = useAnchors ? anchored : framed;
        // An outline painted as a fill that no body took as its own (a zigzag spiking past a small node, its center
        // off the body's) belongs to the node it rings: of the bodies with no outline, the nearest whose center it holds.
        const claimed = new Set([...chosen.values()].flat().map((p) => p.index));
        for (const ring of pool.filter((p) => p.tag === PAINTED_OUTLINE && !claimed.has(p.index))) {
            let best: { id: string; d: number } | null = null;
            for (const [id, shapes] of chosen) {
                const body = shapes[0];
                const c: Pt = [cx(body.box), cy(body.box)];
                const d = Math.hypot(c[0] - cx(ring.box), c[1] - cy(ring.box));
                if (inside(c, ring.box) && !shapes.some((q) => q.stroke !== null) && (best === null || d < best.d)) {
                    best = { id, d };
                }
            }
            if (best !== null) {
                chosen.set(best.id, [...(chosen.get(best.id) ?? []), ring]);
            }
        }
        for (const [id, drawn] of [...chosen].sort(([x], [y]) => compareIds(x, y))) {
            // an underlay is left free: graphty draws one there or the oracle draws a shape graphty does not
            const under = underlaysOf(drawn);
            const shapes = drawn.filter((p) => !under.has(p));
            shapes.forEach(take);
            const rows = tableRowsOf.get(chosen)?.get(id);
            built.set(id, { shapes, texts: [], rows });
            nodes.set(id, nodeFrom(id, shapes, [], rows, fillOverStroke));
        }
    }

    // ---- what is drawn wholly under a shape drawn over it is not seen: no arrowhead, no stray, no group box
    const hiddenUnder = new Set(
        hiddenShapes(
            prims,
            free(),
            prims.filter((p) => used.has(p.index) && p.kind === "shape"),
        ).map(take),
    );

    // ---- edges by geometry: open paths whose two ends land on drawn nodes
    const frame = guideFrame(guide, nodes, options.ownLayout === true);
    // a picture graphty draws in a node's label over the node, read as the node's picture on the program's side too
    const labelPictures =
        frame === null ? [] : guide.strays.filter((x) => x.label === true).map((x) => carryBox(frame, x.box));
    for (const [id, b] of labelPictures.length === 0 ? [] : built) {
        const shapes = labelPictureOf(b.shapes, labelPictures, prims);
        if (shapes !== null) {
            nodes.set(id, nodeFrom(id, shapes, b.texts, b.rows, fillOverStroke));
        }
    }
    const nodeList = [...nodes.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
    const nodeBox = boxOfNode;
    const undrawnReach = undrawnEnds(guide, nodes, frame);
    const undrawn = [...undrawnReach.keys()];
    // How far from a node's box a path's end still lands on it: past a thick border too, which a line ends at the
    // outer edge of (Cytoscape's mapped widths run to 7 px, its dots and zigzags are drawn outside the node's
    // outline); a border of a pixel or so is inside the slack already.
    const endReach = (n: PNode): number => {
        const reach = undrawnReach.get(n);
        if (reach !== undefined) {
            return reach;
        }
        const border = n.stroke !== null && Number.isFinite(n.stroke.width) ? n.stroke.width : 0;
        return Math.max(15, 0.5 * Math.max(n.w, n.h)) + (border >= 2 ? border : 0);
    };
    // The closed shapes no body took that hold no node (arrowheads among them, of any size: Cytoscape desktop's arrow
    // size 24 is 51 px long): a line a program stops at its arrowhead's base (Cytoscape desktop's) ends an
    // arrowhead's length short of its node, so an end reaches as far as the shape it touches does.
    // the shapes drawn as a line in pieces (a plain filled bar along an edge is something else drawn there, an edge
    // label's background box)
    const painted = new Map<Prim, PaintedBand>();
    for (const p of free()) {
        const fillOnly = p.kind === "shape" && p.fill !== null && p.stroke === null;
        // a line tapering to a point (Cytoscape.js's straight-triangle) is one filled triangle along the edge
        const taper = fillOnly ? taperPaintedAsFill(p.points) : null;
        const band = taper ?? (fillOnly && p.subpaths !== undefined ? bandPaintedAsFill(p.subpaths) : null);
        if (band !== null && band.dashClass !== "solid") {
            painted.set(p, band);
        }
    }
    // a line drawn in pieces is no arrowhead (cys-syn-mappings 420->426: an open half circle at its end, read through
    // its double line to the far node, was taken for the edge)
    const shapes = free().filter((q) => q.kind === "shape" && q.lettering !== true && !painted.has(q));
    const heads = shapes.filter((q) => !nodeList.some((n) => inside([n.cx, n.cy], q.box)));
    // a big head may lie over a small node, painted alone (cx-syn-mappings 408->414: 92 px over 411, 30 px across); a
    // group's box, drawn after a line too, is outlined or holds its members
    const overNode = shapes.filter((q) => {
        const under = nodeList.filter((n) => inside([n.cx, n.cy], q.box));
        return (
            q.stroke === null &&
            q.fill !== null &&
            deltaE(q.fill.color, canvas) > 3 &&
            under.length === 1 &&
            Math.max(under[0].w, under[0].h) < Math.max(bw(q.box), bh(q.box))
        );
    });
    const gap = (a: PBox, b: PBox): number =>
        Math.hypot(Math.max(b.x0 - a.x1, 0, a.x0 - b.x1), Math.max(b.y0 - a.y1, 0, a.y0 - b.y1));
    // every node one of some shapes reaches, nearest first
    const nodesReached = (boxes: readonly PBox[]): { n: PNode; d: number }[] =>
        boxes.length === 0
            ? []
            : nodeList
                  .map((n) => ({ n, d: Math.min(...boxes.map((b) => gap(b, nodeBox(n)))) }))
                  .filter(({ n, d }) => d <= endReach(n))
                  .sort((x, y) => x.d - y.d);
    // every node a path's end lands on, by how far from where a line ends on the node, its outline or its center: an
    // end inside a big node's box but on a small node's outline drawn over it is the small node's
    // (cys-affinity-purification: a flat round rectangle drawn inside an octagon's box, each with its own edges to the
    // same nodes); an ellipse's outline is its own, not its box's (cys-import-and-save: an end on a small circle's
    // outline, in its box's corner, beside another circle's box); and a program that runs its lines to the centers ends
    // them there
    // -- save a node drawn as its words alone, placed where the program says it drew it (`drawnBodyless`), that has no
    // edge in graphty's drawing: it draws no line, and a line ending beside it is another node's (a self-loop, or a
    // line stopped short of its arrowhead, by a specimen's caption: vis-network-specimen-edges-lines, -arrows)
    const guideEnds = new Set(guide.edges.flatMap((e) => [e.source, e.target]));
    const nodesOn = (p: Pt, slack = 0): { n: PNode; d: number }[] =>
        [...nodeList, ...undrawn, ...groupEnds.map((g) => g.node)]
            .filter((n) => n.drawnBox !== true || guideEnds.has(n.id))
            .map((n) => {
                const b = nodeBox(n);
                const [rx, ry] = [bw(b) / 2, bh(b) / 2];
                const center = Math.hypot(p[0] - cx(b), p[1] - cy(b));
                if (n.shape === "ellipse" && rx > 0 && ry > 0) {
                    const k = Math.hypot((p[0] - cx(b)) / rx, (p[1] - cy(b)) / ry);
                    // along the ray from its center: the outline lies center / k out, so the end is |k - 1| of that
                    // off it (a flat ellipse's semi-minor axis would put an end far off its long side within reach,
                    // xgmml-syn-mappings: 35 px off a 38 x 15 ellipse's end read as 19)
                    return { n, d: Math.min(center, Math.abs(k - 1) * (k > 1e-9 ? center / k : Math.min(rx, ry))) };
                }
                // a slanted side is the node's own, not its box's corner (xgmml-aracne-mycccnd1: an end on one triangle's
                // side, beside another triangle's box, was the other's, and two edges to it left the first with none)
                const slanted = slantedOutlines.get(n);
                if (slanted !== undefined) {
                    return { n, d: Math.min(center, toOutline(p, slanted)) };
                }
                const d = inside(p, b)
                    ? Math.min(center, p[0] - b.x0, b.x1 - p[0], p[1] - b.y0, b.y1 - p[1])
                    : toBox(p, b);
                return { n, d };
            })
            .filter(({ n, d }) => d <= endReach(n) + slack)
            .sort((x, y) => x.d - y.d);
    // every node a path's end lands on, nearest first; through a shape it touches only where it lands on none itself
    // (an end at a crowded node also touches the arrowheads of the edges beside it)
    const nodesAt = (p: Pt, throughHeads = false, slack = 0): { n: PNode; d: number }[] => {
        const direct = nodesOn(p, slack);
        if (direct.length > 0 && !throughHeads) {
            return direct;
        }
        return nodesReached(heads.filter((h) => toBox(p, h.box) <= 2).map((h) => h.box));
    };
    // The edges graphty draws, by unordered pair, still to be found in the oracle. Where nodes overlap, a path's
    // end lands on several of them, and the nearest is often not the one the edge ends at (a small node drawn
    // over a big one's edge): the pair graphty also draws is the one the path stands for.
    const pairOf = (a: string, b: string): string => (a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`);
    const guidePairs = new Map<string, number>();
    const guideColors = new Map<string, Set<string>>();
    /** The widths graphty draws each pair's edges at, carried into the oracle's frame. */
    const guideWidths = new Map<string, number[]>();
    const guideWays = new Set<string>();
    /** The pairs graphty draws a head on, and the nodes it caps on some edge of each: `pair` and `pair NUL node`. */
    const guideCaps = new Set<string>();
    for (const e of guide.edges) {
        const k = pairOf(e.source, e.target);
        guideWays.add(`${e.source}\u0000${e.target}`);
        for (const x of e.arrows) {
            if (x.end !== "middle") {
                guideCaps.add(k);
                guideCaps.add(`${k}\u0000${x.end === "source" ? e.source : e.target}`);
            }
        }
        guidePairs.set(k, (guidePairs.get(k) ?? 0) + 1);
        guideColors.set(k, (guideColors.get(k) ?? new Set()).add(e.stroke?.color ?? ""));
        if (frame !== null && e.stroke !== null && Number.isFinite(e.stroke.width)) {
            guideWidths.set(k, [...(guideWidths.get(k) ?? []), e.stroke.width * frame.scale]);
        }
    }
    // whether graphty draws a line of this width between the pair: within 5 percent or 0.15 px
    const widthDrawn = (k: string, width: number): boolean =>
        guideWidths.get(k)?.some((w) => Math.abs(w - width) <= Math.max(0.15, 0.05 * width)) === true;
    // A line between two nodes drawn on one another runs between their outlines, which cross: which of its ends is
    // the source's its ends do not say (cx-radiation-bibliography 30 -> 44, a hexagon and a round rectangle that
    // overlap, drawn from 30's outline back to 44's, was read as 44 -> 30). The way graphty runs the edge does, where
    // it runs it one way only; the line and its arrowheads keep their own ends. So for two nodes whose drawn borders
    // overlap though their boxes do not (cx-radiation-bibliography 125 -> 768: round rectangles 0.5 px apart under
    // 1.6 px borders, a 1.1 px line between them drawn from 125's border back to 768's, was read as 768 -> 125).
    const orientOverlapping = ([a, b]: [PNode, PNode]): [PNode, PNode] =>
        a !== b &&
        boxGap(boxOfNode(a), boxOfNode(b)) <= ((a.stroke?.width ?? 0) + (b.stroke?.width ?? 0)) / 2 &&
        guideWays.has(`${b.id}\u0000${a.id}`) &&
        !guideWays.has(`${a.id}\u0000${b.id}`)
            ? [b, a]
            : [a, b];
    // A group graphty draws (a WikiPathways complex) is an edge end too: an end that lands on one of its members may
    // end at the group's box. It stands in as a node with the group's id, its members' box.
    const groupEnds = guide.groups.flatMap((g) => {
        const held = g.members.flatMap((id) => {
            const n = nodes.get(id);
            return n === undefined ? [] : [n];
        });
        if (held.length === 0 || nodes.has(g.id)) {
            return [];
        }
        // the box graphty draws round them, carried into the oracle's frame: a line ends at the group's own outline,
        // a padding out from its members (cx2-signor-aml: a compound node of one member, 52 -> 4)
        const drawnBox = frame === null ? [] : [carryBox(frame, g.box)];
        const box = union([...held.map(boxOfNode), ...drawnBox]);
        const node: PNode = {
            ...held[0],
            id: g.id,
            cx: cx(box),
            cy: cy(box),
            w: bw(box),
            h: bh(box),
            shape: "rect",
            label: null,
        };
        return [{ node, members: new Set(held) }];
    });
    const withGroups = (at: { n: PNode; d: number }[]): { n: PNode; d: number }[] => [
        ...at,
        ...groupEnds.flatMap((g) => {
            const d = Math.min(...at.filter((x) => g.members.has(x.n)).map((x) => x.d));
            return Number.isFinite(d) ? [{ n: g.node, d }] : [];
        }),
    ];
    const guideLoops = new Set(guide.edges.filter((e) => e.source === e.target).map((e) => e.source));
    // An end its own arrowhead caps lands on the node that arrowhead reaches: a line drawn in pieces (Cytoscape desktop's
    // zigzag, sine wave, slashes) stops up to a piece of its pattern short of its arrowhead's base, often nearer a
    // neighbor's box than its own node (cys-syn-mappings 426->441: 15 px from 444, its arrowhead touching 441).
    const endsBy = (
        path: readonly Pt[],
        color: string,
        { own = [[], []], slack = 0, width }: EndsBy = {},
    ): [PNode, PNode] | null => {
        // of two nodes an end lands on about as near, the one the line ran through to get there is not its node: a line
        // stops at its own node's near outline (xgmml-aracne-mycccnd1 -1->-151 runs through -165, which lies just
        // short of -151, and ends where the two touch, about a pixel from each; it was read as a second -1->-165)
        const fromEnd = (end: "source" | "target"): readonly Pt[] => (end === "source" ? path : reversedOf(path));
        const landed = (end: "source" | "target", list: { n: PNode; d: number }[]): { n: PNode; d: number }[] =>
            list.length >= 2 &&
            list[1].d - list[0].d <= END_TIE &&
            cameThrough(fromEnd(end), nodeBox(list[0].n)) &&
            !cameThrough(fromEnd(end), nodeBox(list[1].n))
                ? [list[1], list[0], ...list.slice(2)]
                : list;
        // of nodes drawn on one another that an end lands on about as near, the one the line's last leg points at the
        // middle of is its node: a program that aims its lines at node centers says which by the line, not by the end
        // (cx-radiation-bibliography: three lines from 190 to MAPT, IFNG and F4/80, three boxes side by side and
        // overlapping, the solid 190 -> 221 ending 0.5 px off MAPT and 0.8 px off IFNG was read as 190 -> 599, which
        // left the dashed 190 -> 599 only F4/80) -- only to a node graphty draws an edge to from the other end's node
        const aimed = (
            end: "source" | "target",
            list: { n: PNode; d: number }[],
            other: PNode | undefined,
        ): { n: PNode; d: number }[] => {
            const [q, back] = fromEnd(end);
            if (list.length < 2 || back === undefined) {
                return list;
            }
            const [dx, dy] = [q[0] - back[0], q[1] - back[1]];
            const len = Math.hypot(dx, dy);
            if (len < 1e-9) {
                return list;
            }
            // how far a node's middle lies off the line carried on past its end, or null when it lies behind the end
            const off = (n: PNode): number | null => {
                const [px, py] = [n.cx - q[0], n.cy - q[1]];
                return (px * dx + py * dy) / len < 0 ? null : Math.abs(px * dy - py * dx) / len;
            };
            const tied = list.filter((x) => x.d <= list[0].d + END_TIE);
            const best = tied
                .map((x) => ({ x, o: off(x.n) }))
                .filter(
                    (y): y is { x: { n: PNode; d: number }; o: number } =>
                        y.o !== null &&
                        y.o <= AIM_PX &&
                        other !== undefined &&
                        (guidePairs.get(pairOf(y.x.n.id, other.id)) ?? 0) > 0,
                )
                .sort((a, b) => a.o - b.o)[0];
            const first = off(list[0].n);
            return best === undefined || best.x === list[0] || (first !== null && first < AIM_APART)
                ? list
                : [best.x, ...list.filter((x) => x !== best.x)];
        };
        const at = (end: "source" | "target", mine: readonly Prim[]): { n: PNode; d: number }[] =>
            withGroups(landed(end, onEnd(end, mine)));
        const onEnd = (end: "source" | "target", mine: readonly Prim[]): { n: PNode; d: number }[] => {
            const q = end === "source" ? path[0] : (path.at(-1) ?? path[0]);
            const direct = nodesOn(q, slack);
            if (mine.length === 0) {
                return nodesAt(q, false, slack);
            }
            const carried = extendToTip(
                path,
                mine.flatMap((h) => h.points),
                end,
            );
            const tip = nodesOn(end === "source" ? carried[0] : (carried.at(-1) ?? q), slack);
            // an end on a node's outline is that node's, whatever arrowhead it touches -- unless its own arrowhead's tip
            // is on another node's outline: a line stopped at its head's base (Cytoscape desktop's) whose base lies on a
            // node drawn over the one its head points at is that one's (cx2-signor-aml: a curved 38 -> 50, its base on
            // 27's outline and its tip on 50's, was read as a second 92 -> 27)
            // -- and where end and tip both lie on one node drawn over the line (a stub and its head under a third node's
            // border), the others are as near as the head's tip comes too, read below (cx-radiation-bibliography
            // 190 -> 209: a 3 px line and its head under 151's outline, the tip 0.8 px off 209, the line's end 6 px)
            // -- a tip as near as Cytoscape desktop's square heads come counts as on it: they stop about 2.4 px short of
            // their node (cx2-signor-aml 35 -> 38: its line's end 1.1 px off mir-143 and its group PI3K, the square
            // head's tip 2.4 px off JAK2, was read as 35 -> 55, and each line from KIT after it took the next one's pair)
            if ((direct[0]?.d ?? Infinity) <= 2 && tip[0]?.n !== direct[0].n) {
                return tip.length > 0 && tip[0].d <= HEAD_TIP_REACH
                    ? [...tip, ...direct.filter((x) => !tip.some((y) => y.n === x.n))]
                    : nodesAt(q, false, slack);
            }
            // one short of it is also carried on to its arrowhead's tip, where the program points at its node: each node
            // either reaches, at the nearer of the two (a neighbor's box the end lies nearer than its own node, a big
            // arrowhead's tip pointing past its node, cys-syn-mappings 345->360), and the pair graphty draws decides
            const nearest = new Map<PNode, number>();
            for (const x of [...tip, ...direct]) {
                nearest.set(x.n, Math.min(nearest.get(x.n) ?? Infinity, x.d));
            }
            const both = [...nearest].map(([n, d]) => ({ n, d })).sort((x, y) => x.d - y.d);
            return both.length > 0 ? both : nodesAt(q, false, slack);
        };
        const [from0, to0] = [at("source", own[0]), at("target", own[1])];
        const from = aimed("source", from0, to0[0]?.n);
        const to = aimed("target", to0, from0[0]?.n);
        if (from.length === 0 || to.length === 0) {
            return null;
        }
        let nearest: [PNode, PNode] = [from[0].n, to[0].n];
        // A short line under a long arrowhead (Cytoscape desktop's arrow size 24 on an edge between small nodes: a
        // 13 px stub and a 51 px head; or between big ones, xgmml-pathguide-allpathwaysdb -27->-22) ends within a
        // node's reach of the node it starts from: where the file has no loop there, its end farther from that node,
        // the one under the head, lands on the node the head reaches instead.
        if (nearest[0] === nearest[1] && !guideLoops.has(nearest[0].id)) {
            const off = (q: Pt): number => Math.hypot(q[0] - nearest[0].cx, q[1] - nearest[0].cy);
            const far = off(path[0]) > off(path.at(-1) ?? path[0]) ? 0 : 1;
            const other = withGroups(nodesAt(far === 0 ? path[0] : (path.at(-1) ?? path[0]), true)).find(
                (x) => x.n !== nearest[0] && (guidePairs.get(pairOf(x.n.id, nearest[0].id)) ?? 0) > 0,
            )?.n;
            if (other !== undefined) {
                nearest = far === 0 ? [other, nearest[1]] : [nearest[0], other];
            }
        }
        // a path whose nearest ends are one node is a piece of that node's drawing, or a loop: never re-read -- unless
        // both its ends touch the two nodes of an edge graphty draws there too, as a stub between two nodes drawn
        // edge to edge does under a third (cx-radiation-bibliography 114 -> 100, under the diamond 21)
        if (nearest[0] === nearest[1] && !guideLoops.has(nearest[0].id)) {
            const stub = from
                .flatMap((x) => to.map((y) => ({ a: x.n, b: y.n, d: x.d + y.d, touch: Math.max(x.d, y.d) })))
                .filter(
                    (q) => q.a !== q.b && q.touch <= STUB_TOUCH && (guidePairs.get(pairOf(q.a.id, q.b.id)) ?? 0) > 0,
                )
                .sort((x, y) => x.d - y.d)[0];
            return stub === undefined ? nearest : [stub.a, stub.b];
        }
        // nearest first; among pairs as near as each other (two lines' stations drawn one over another), the one
        // graphty draws in the path's color; a loop where graphty draws one, its end at a crowded spot as near another
        // node (cx2-signor-aml: five loops on JAK2, their heads' tips on BRAF's outline too, read as edges to DOT1L)
        const pairs = from
            .flatMap((x) => to.map((y) => ({ a: x.n, b: y.n, d: x.d + y.d })))
            .filter(({ a, b }) => (a !== b || guideLoops.has(a.id)) && (guidePairs.get(pairOf(a.id, b.id)) ?? 0) > 0)
            .sort((x, y) => x.d - y.d);
        // Lines of one color between nodes drawn on one another (json-cyjs-perf's haystack lines, whose ends lie inside
        // several nodes) each reach several pairs graphty draws: where graphty draws the nearest at another width, a
        // reachable pair it draws at this line's width is the line's edge, or two such lines swap edges (#8382)
        // (only a line whose ends lie well inside both nodes, as a haystack line's do: one ending at outlines is read as
        // before, so a width graphty draws wrong still fails as a width)
        const deepIn = (q: Pt, n: PNode): boolean => {
            const box = nodeBox(n);
            const [dx, dy] = [(q[0] - cx(box)) / (bw(box) / 2), (q[1] - cy(box)) / (bh(box) / 2)];
            return (n.shape === "ellipse" ? Math.hypot(dx, dy) : Math.max(Math.abs(dx), Math.abs(dy))) < 0.9;
        };
        const sized = (q: { a: PNode; b: PNode }): boolean =>
            width !== undefined &&
            q.a !== q.b &&
            deepIn(path[0], q.a) &&
            deepIn(path.at(-1) ?? path[0], q.b) &&
            widthDrawn(pairOf(q.a.id, q.b.id), width);
        const first = pairs.at(0);
        const bySize =
            first === undefined || width === undefined || widthDrawn(pairOf(first.a.id, first.b.id), width)
                ? undefined
                : pairs.find(sized);
        if (bySize !== undefined) {
            return [bySize.a, bySize.b];
        }
        if (nearest[0] === nearest[1] || (guidePairs.get(pairOf(nearest[0].id, nearest[1].id)) ?? 0) > 0) {
            return nearest;
        }
        const tied = pairs.filter((q) => q.d <= (pairs[0]?.d ?? 0) + 2);
        const known = tied.find((q) => guideColors.get(pairOf(q.a.id, q.b.id))?.has(color) === true) ?? pairs.at(0);
        return known === undefined ? nearest : [known.a, known.b];
    };
    // a line its own arrowheads carry to a pair graphty does not draw is read as it was without them (a line annotation
    // with an arrowhead, xgmml-wp4271-cy3-export, is no edge of the file)
    const endsOf = (path: readonly Pt[], color: string, by: EndsBy = {}): [PNode, PNode] | null => {
        const ends = endsBy(path, color, by);
        const carried = (by.own?.[0].length ?? 0) + (by.own?.[1].length ?? 0) > 0;
        return ends === null || !carried || guidePairs.has(pairOf(ends[0].id, ends[1].id))
            ? ends
            : endsBy(path, color, { slack: by.slack, width: by.width });
    };
    // every edge found by geometry, the pieces that are no edge of the file among them, in the order found
    const withPieces: PEdge[] = [];
    const geoEdges = new Map<string, number>();
    /** Where in the drawing each edge found by geometry was drawn: what is drawn first lies under what comes after. */
    const drawnAt = new Map<PEdge, number>();
    const arcs: { readonly p: Prim; readonly piece: PEdge | null }[] = [];
    /** The strokes read as pieces of one node's drawing, which an arrowhead drawn in strokes may be. */
    const strokes = new Map<Prim, PEdge>();
    // An edge's line a program drew as a filled band (Cytoscape desktop's zigzag, sine-wave, dotted, slashed and double
    // edges), its route the band's axis: one of the pairs graphty draws, between two nodes, read after the lines.
    const byIndex = new Map(prims.map((p) => [p.index, p]));
    const headSet = new Set([...heads, ...overNode]);
    // A program that draws each edge whole draws its arrowheads right after its line (Cytoscape desktop: the line, then
    // its source's and its target's arrowheads): of those, the ones by an end, within the line's width or a band's swing,
    // cap that end.
    const ownHeads = (p: Prim, [a, b]: readonly [Pt, Pt], swing: number): OwnHeads => {
        const after: Prim[] = [];
        // its two caps; a dot no wider than the line is the line's own end, not one of them (Cytoscape desktop's)
        const dot = lineCapSize(p);
        let caps = 0;
        for (let q = byIndex.get(p.index + 1); q !== undefined && caps < 2; q = byIndex.get(q.index + 1)) {
            const end = lineEndPiece(q, p, toBox(a, q.box) <= toBox(b, q.box) ? a : b);
            // an arm of a head drawn in strokes at one end, in the line's color, is passed over to the cap after it,
            // read with the stroked heads (gml-synthetic-coverage 23->33: yEd's convex source arms, then the target's
            // filled head, which a line ending under it at the same node took)
            if (!end && strokedArm(q, p, [a, b])) {
                continue;
            }
            if (!end && !headSet.has(q)) {
                break;
            }
            after.push(q);
            caps += !end && Math.max(bw(q.box), bh(q.box)) > dot ? 1 : 0;
        }
        const reach = Math.max(OWN_HEAD_REACH, Number.isFinite(swing) ? swing : 0);
        // a line under a pixel long lies inside its head's box at both ends: the head caps the end it runs on past,
        // its middle beyond that end along the line (cx-radiation-bibliography 141 -> 142: a 0.015 px line between
        // overlapping nodes, its 5.4 px head running on from its target end, was read as a middle head)
        const pastEnd = (h: Prim, end: Pt, other: Pt): boolean => {
            const len = Math.hypot(end[0] - other[0], end[1] - other[1]);
            const m = areaCentroid(h.points) ?? [cx(h.box), cy(h.box)];
            return (
                len > 1e-9 &&
                len < 1 &&
                ((m[0] - other[0]) * (end[0] - other[0]) + (m[1] - other[1]) * (end[1] - other[1])) / len > len
            );
        };
        const by = (end: Pt, other: Pt): Prim[] =>
            // by its outline: a half arrow leaning off its line has a box nearer the far end, if the line is short
            // (cx-syn-mappings 408->414: a 33 px line under a 86 px barb); a shape along the whole line, at both its ends,
            // caps neither (yEd's framed line, its frame drawn after the band)
            after.filter(
                (h) =>
                    toBox(end, h.box) <= reach &&
                    toOutline(end, h.points) < toOutline(other, h.points) &&
                    (toBox(end, h.box) < toBox(other, h.box) ||
                        toOutline(other, h.points) > reach ||
                        pastEnd(h, end, other)),
            );
        return [by(a, b), by(b, a)];
    };
    const ownCaps = new Map<Prim, { e: PEdge; end: "source" | "target" }>();
    const bandLines = new Map<Prim, { ends: [PNode, PNode]; own: OwnHeads }>();
    const bands = [...painted].flatMap(([p, band]) => {
        const own = ownHeads(p, band.ends, band.across);
        // a band reaches half its swing either side of its axis, so its end does too
        const ends = endsOf(band.ends, p.fill?.color ?? "", { own, slack: band.across / 2 });
        if (
            p.fill === null ||
            ends === null ||
            ends[0] === ends[1] ||
            !guidePairs.has(pairOf(ends[0].id, ends[1].id))
        ) {
            return [];
        }
        const line: Prim = {
            ...p,
            kind: "path",
            closed: false,
            points: carriedToNodes(band.route ?? band.ends, ends, own, band.piece),
            fill: null,
            stroke: {
                color: p.fill.color,
                opacity: p.fill.opacity,
                width: band.width ?? Number.NaN,
                dash: null,
                dashClass: band.dashClass,
                painted: true,
                ...(band.patterned ? { patterned: true } : {}),
            },
        };
        bandLines.set(line, { ends, own });
        return [line];
    });
    // The lines of the arrow annotations graphty draws, carried into the oracle's frame: a line along one with an end on
    // no node's outline is that annotation's, not an edge (cys-annotation-example: the "NAB2 upregulated" note's arrow,
    // its tail 9 px off node 169409, read as an edge 169409->169421 the file does not have)
    const noteLines =
        frame === null
            ? []
            : guide.strays.filter((x) => x.tag === "annotation-arrow").map((x) => carryBox(frame, x.box));
    // and the arrowheads drawn right after such a line are its own, never an edge's (its "GCN3 downregulated" arrow's
    // head was read as an arrowhead of the edge 169422->169421 beside it)
    const noteHeads = new Set<Prim>();
    const alongNote = (p: Prim): boolean => {
        const ends: [Pt, Pt] = [p.points[0], p.points.at(-1) ?? p.points[0]];
        const note =
            noteLines.some((b) => ends.every((q) => inside(q, b, NOTE_LINE_SLACK))) &&
            ends.some((q) => (nodesOn(q)[0]?.d ?? Infinity) > 2);
        if (note) {
            ownHeads(p, ends, p.stroke?.width ?? 0)
                .flat()
                .forEach((h) => noteHeads.add(h));
        }
        return note;
    };
    // A path from one box's outline to that box's outline again, never leaving it, is a piece of that box's own drawing
    // (kept aside as the pieces of one node's drawing are, below), not an edge: a container's outline or its header's
    // rule, a split box's dividing line (draw.io's stand-ins, graphml-magiclantern-architecture: a swimlane's body
    // outline from one corner of its header to the other was read as an edge to a node 122 px off;
    // graphml-galaxy-lcms-workflow: a box's top line, #5387). Only a box's: a round or slanted node's box is no outline.
    const onOutline = (q: Pt, b: PBox): boolean =>
        inside(q, b, OUTLINE_PX) && Math.min(q[0] - b.x0, b.x1 - q[0], q[1] - b.y0, b.y1 - q[1]) <= OUTLINE_PX;
    const outlinePiece = (p: Prim): PNode | undefined => {
        const pts = p.points;
        const ends = [pts[0], pts.at(-1) ?? pts[0]];
        // its ends on two opposite sides, and all along its outline or a straight rule between them: a line through a
        // small node from one neighbor to another, or a stub along its side or cutting its corner, is another edge's
        // (cys-affinity-purification: lines between 24 x 8 boxes drawn edge to edge run through or along the one
        // between them)
        const near = (u: number, v: number): boolean => Math.abs(u - v) <= OUTLINE_PX;
        const [a, z] = ends;
        const wide = (b: PBox): boolean => near(Math.min(a[0], z[0]), b.x0) && near(Math.max(a[0], z[0]), b.x1);
        const tall = (b: PBox): boolean => near(Math.min(a[1], z[1]), b.y0) && near(Math.max(a[1], z[1]), b.y1);
        // every point and every segment's middle (a straight line from one side to the other crosses the box)
        const halfway = pts.slice(1).map((q, i): Pt => [(q[0] + pts[i][0]) / 2, (q[1] + pts[i][1]) / 2]);
        const along = (b: PBox): boolean => (wide(b) || tall(b)) && [...pts, ...halfway].every((q) => onOutline(q, b));
        const rule = (b: PBox): boolean =>
            pts.length === 2 && ((near(a[1], z[1]) && wide(b)) || (near(a[0], z[0]) && tall(b)));
        const box = [...nodeList, ...groupEnds.map((g) => g.node)].find((n) => {
            const b = nodeBox(n);
            return (
                (n.shape === "rect" || n.shape === "roundrect") &&
                pts.every((q) => inside(q, b, OUTLINE_PX)) &&
                ends.every((q) => onOutline(q, b)) &&
                (along(b) || rule(b))
            );
        });
        // and a container's body drawn right under its header, from one of the header's corners round to the other
        // (draw.io's swimlane: its header box, then its body's outline, then the rule between them), wherever graphty's
        // group box carried into this drawing lies a few pixels off it
        const header = byIndex.get(p.index - 1);
        if (
            box !== undefined ||
            header?.kind !== "shape" ||
            !header.closed ||
            used.has(header.index) ||
            !ends.every((q) => onOutline(q, header.box)) ||
            pts.every((q) => inside(q, header.box, OUTLINE_PX))
        ) {
            return box;
        }
        const b = header.box;
        return {
            id: `\u0000header:${String(header.index)}`,
            cx: cx(b),
            cy: cy(b),
            w: bw(b),
            h: bh(b),
            shape: "rect",
            fill: header.fill,
            stroke: header.stroke,
            label: null,
        };
    };
    for (const p of [...free().filter((q) => q.kind === "path"), ...bands]) {
        if (p.kind !== "path" || p.stroke === null || p.points.length < 2 || alongNote(p)) {
            continue;
        }
        const placed = bandLines.get(p);
        const own = placed?.own ?? ownHeads(p, [p.points[0], p.points.at(-1) ?? p.points[0]], p.stroke.width);
        const box = outlinePiece(p);
        const ends: [PNode, PNode] | null =
            box === undefined
                ? (placed?.ends ?? endsOf(p.points, p.stroke.color, { own, width: p.stroke.width }))
                : [box, box];
        if (ends === null) {
            continue;
        }
        const [a, b] = orientOverlapping(ends);
        // a band is an edge only while graphty draws one between its nodes that no line of the drawing has taken
        if (p.stroke.painted === true && (guidePairs.get(pairOf(a.id, b.id)) ?? 0) <= 0) {
            continue;
        }
        const pk = pairOf(a.id, b.id);
        if (box === undefined) {
            guidePairs.set(pk, (guidePairs.get(pk) ?? 0) - 1);
        }
        take(p);
        // A path whose two ends land on one node is a self-loop only where the file has one, and graphty draws every
        // edge of the file, loops included: elsewhere it is a piece of the node's or a nearby edge's drawing (a
        // zigzag border, a bend, an arrowhead's stroke), which no edge of the file stands for.
        const key = `${a.id}->${b.id}`;
        const k = geoEdges.get(key) ?? 0;
        if (box === undefined) {
            geoEdges.set(key, k + 1);
        }
        // kept aside, not dropped: the shapes at its ends are its own, not arrowheads of the edges beside it
        const edge: PEdge = {
            id: box === undefined ? `${key}#g${String(k)}` : `${key}#g-outline${String(p.index)}`,
            source: a.id,
            target: b.id,
            points: p.points,
            stroke: p.stroke,
            arrows: [],
            label: null,
            ...(p.lineOutline === undefined ? {} : { outline: p.lineOutline }),
        };
        withPieces.push(edge);
        drawnAt.set(edge, p.index);
        if (box === undefined && !(a === b && !guideLoops.has(a.id))) {
            edges.push(edge);
            // the arrowheads drawn with its line cap its ends, whatever line of a neighbor's ends nearer them -- an end
            // the file caps on no edge between its nodes, where it caps another end of them, excepted: the head drawn
            // next there is another edge's (cx-radiation-bibliography: the head of 403->142, drawn with no line between
            // nodes 1.5 px apart, right after 403->202's line and target head, was read as 403->202's source head); a
            // dot no wider than the line is still the line's own end
            for (const [i, hs] of own.entries()) {
                const end = i === 0 ? "source" : "target";
                const tip = end === "source" ? p.points[0] : (p.points.at(-1) ?? p.points[0]);
                const capped = !guideCaps.has(pk) || guideCaps.has(`${pk}\u0000${end === "source" ? a.id : b.id}`);
                hs.filter(
                    (h) =>
                        (capped || lineEndPiece(h, edge, tip)) &&
                        !runsThroughNode(h.points, edge, end, end === "source" ? a : b),
                ).forEach((h) => ownCaps.set(h, { e: edge, end }));
            }
        } else if (
            box === undefined &&
            p.points.length >= 5 &&
            (Math.max(bw(p.box), bh(p.box)) < 0.5 * Math.max(a.w, a.h) ||
                (strokedArc(p) && Math.max(bw(p.box), bh(p.box)) <= 3 * Math.max(a.w, a.h, 8)))
        ) {
            // a small curved open stroke beside one node may be an arrowhead drawn as a stroke (Cytoscape's open
            // half circle; vis-network's curve and inv_curve, a half circle larger than a small node), judged with the
            // arrowheads below; one bent but not round is an arm of a head drawn in strokes from one fork (yEd's
            // concave and convex arrows, two quadratic arms), judged with the stroked heads
            arcs.push({ p, piece: edge });
            if (!strokedArc(p)) {
                strokes.set(p, edge);
            }
        } else if (box === undefined && a === b) {
            strokes.set(p, edge);
        }
    }
    // how well a line's paint fits the edges graphty draws between two nodes: at its width, in its color
    const paintFits = (e: PEdge, u: string, v: string): number =>
        (e.stroke !== null && widthDrawn(pairOf(u, v), e.stroke.width) ? 1 : 0) +
        (guideColors.get(pairOf(u, v))?.has(e.stroke?.color ?? "") === true ? 1 : 0);
    const repaired = pairBestTotal(withPieces, edges, ownCaps, (q) => nodesOn(q), paintFits);
    if (readUntakenPairs(withPieces, edges, guidePairs, pairOf, (q) => nodesOn(q), paintFits) || repaired) {
        geoEdges.clear();
        for (const e of withPieces) {
            if (!e.id.includes("#g-outline")) {
                const key = `${e.source}->${e.target}`;
                const k = geoEdges.get(key) ?? 0;
                geoEdges.set(key, k + 1);
                e.id = `${key}#g${String(k)}`;
            }
        }
    }
    // A self-loop a program draws as a whole circle on its node's outline (vis-network's selfReference) is a closed
    // stroked shape, or a path whose ends meet, with no end on the node: where graphty draws a loop on that node and no line was found for it, the circle
    // centered off the node that crosses its outline is the loop. So is a polyline from the node's center through its
    // bends back to it (OGDF's drawSVG of a loop with bends).
    const loopsFound = (id: string): number => geoEdges.get(`${id}->${id}`) ?? 0;
    const loopsWanted = (id: string): number => guide.edges.filter((e) => e.source === id && e.target === id).length;
    const ringed = (p: Prim): boolean => {
        const [a, b] = [p.points[0], p.points.at(-1) ?? p.points[0]];
        // a closed shape, or an open path whose ends meet (an arc drawn all the way round)
        return p.kind === "shape" ? p.closed : p.kind === "path" && Math.hypot(b[0] - a[0], b[1] - a[1]) < 1;
    };
    for (const p of free()) {
        if (!ringed(p) || p.fill !== null || p.stroke === null || p.points.length < 5) {
            continue;
        }
        const c: Pt = [cx(p.box), cy(p.box)];
        const n = nodeList.find(
            (m) =>
                guideLoops.has(m.id) &&
                // a ring with corners is a loop only drawn through the node's own middle (OGDF's drawSVG runs a loop
                // from the node's center through its bends and back), never a polygon beside it
                (p.corners === 0 ||
                    p.points.some((q) => Math.abs(q[0] - m.cx) < 0.25 * m.w && Math.abs(q[1] - m.cy) < 0.25 * m.h)) &&
                loopsFound(m.id) < loopsWanted(m.id) &&
                // centered off the node, on or beyond its outline
                Math.hypot(c[0] - m.cx, c[1] - m.cy) > 0.4 * Math.min(m.w, m.h) &&
                Math.hypot(c[0] - m.cx, c[1] - m.cy) <= (Math.max(bw(p.box), bh(p.box)) + Math.max(m.w, m.h)) / 2,
        );
        if (n === undefined) {
            continue;
        }
        take(p);
        // run the circle from its point nearest the node's center round to it again, so the part the node covers is at
        // both ends of the route, where a route is cut at the node's outline, as a loop leaving and re-entering it
        const ring = p.points.slice(0, -1);
        const nearest = ring.reduce(
            (best, q, i) =>
                Math.hypot(q[0] - n.cx, q[1] - n.cy) < Math.hypot(ring[best][0] - n.cx, ring[best][1] - n.cy)
                    ? i
                    : best,
            0,
        );
        const around = [...ring.slice(nearest), ...ring.slice(0, nearest), ring[nearest]];
        // and the way round graphty's loop on that node runs: a route is judged point by point along it
        const wanted = guide.edges.find((e) => e.source === n.id && e.target === n.id);
        const turn = (pts: readonly Pt[]): number =>
            Math.sign(
                pts.reduce(
                    (sum, [x0, y0], i) => sum + x0 * pts[(i + 1) % pts.length][1] - pts[(i + 1) % pts.length][0] * y0,
                    0,
                ),
            );
        const route = wanted !== undefined && turn(wanted.points) * turn(around) < 0 ? around.reverse() : around;
        const key = `${n.id}->${n.id}`;
        const k = loopsFound(n.id);
        geoEdges.set(key, k + 1);
        const edge: PEdge = {
            id: `${key}#g${String(k)}`,
            source: n.id,
            target: n.id,
            points: route,
            stroke: p.stroke,
            arrows: [],
            label: null,
        };
        withPieces.push(edge);
        drawnAt.set(edge, p.index);
        edges.push(edge);
    }
    // a band under a line is its outline, one over it its overlay: one edge, not two
    for (const band of bandsAlongLines(edges, drawnAt, guide)) {
        edges.splice(edges.indexOf(band), 1);
        withPieces.splice(withPieces.indexOf(band), 1);
    }
    // An edge drawn as its heads alone: Cytoscape desktop stops a line at its heads' bases, so between two nodes nearer
    // than its heads' lengths it draws no line, only the heads, one after the other (cx-radiation-bibliography: a blue
    // edge's two circles between boxes 3.7 px apart at 148,727; a green edge's triangle between overlapping boxes at
    // 184,239). A run of one or two closed shapes no line took, touching both nodes of a pair graphty draws that no line
    // of the drawing has taken, is that edge: its route from one end of the run to the other, its line unpainted. A head
    // may be outlined only, and the two heads of one edge colored apart (cx-syn-mappings 189->192: a filled red half,
    // then an outlined dark circle 51 px across, between nodes 45 px apart).
    // A head drawn wholly under a node the program painted over it is still the program's edge, drawn and then hidden:
    // which of two nodes a reader sees on top is only the order each program paints them in (#5506), and Cytoscape
    // desktop paints in the hash order of its session's ids, which no file holds (cx2-signor-aml 99 -> 101: its lone
    // head lies under NfKb-p65/p50, painted after 99 and 101; graphty paints that node first, as the file lists it).
    const hiddenHeads = [...hiddenUnder].filter((q) => !nodeList.some((n) => inside([n.cx, n.cy], q.box)));
    const lineless = [...heads, ...hiddenHeads]
        .sort((x, y) => x.index - y.index)
        .filter(
            (q) =>
                (q.fill !== null || q.stroke !== null) &&
                q.closed &&
                !ownCaps.has(q) &&
                (!used.has(q.index) || hiddenUnder.has(q)) &&
                !painted.has(q),
        );
    const linelessSet = new Set(lineless);
    /** The heads read as an edge drawn with no line: heads by drawing order, whatever words are drawn over them. */
    const linelessCaps = new Set<Prim>();
    const paintOf = (q: Prim): string => q.fill?.color ?? q.stroke?.color ?? "";
    for (let i = 0; i < lineless.length; i++) {
        const first = lineless[i];
        const next = byIndex.get(first.index + 1);
        const paired =
            next !== undefined &&
            linelessSet.has(next) &&
            boxGap(first.box, next.box) <= Math.min(bw(first.box), bh(first.box), bw(next.box), bh(next.box));
        const run = paired ? [first, next] : [first];
        const mids = run.map((q): Pt => areaCentroid(q.points) ?? [cx(q.box), cy(q.box)]);
        const farFrom = (q: Prim, from: Pt): Pt =>
            q.points.reduce((best, p) =>
                Math.hypot(p[0] - from[0], p[1] - from[1]) > Math.hypot(best[0] - from[0], best[1] - from[1])
                    ? p
                    : best,
            );
        // one head points at its node from its middle; two run from the far side of one to the far side of the other
        const tip = farFrom(first, mids[0]);
        const probe: Pt[] = paired
            ? [farFrom(first, mids[1]), farFrom(next, mids[0])]
            : [[mids[0][0] + (mids[0][0] - tip[0]) / 2, mids[0][1] + (mids[0][1] - tip[1]) / 2], tip];
        const union = run
            .map((q) => q.box)
            .reduce((u, b) => ({
                x0: Math.min(u.x0, b.x0),
                y0: Math.min(u.y0, b.y0),
                x1: Math.max(u.x1, b.x1),
                y1: Math.max(u.y1, b.y1),
            }));
        const wanted = (x: PNode, y: PNode): boolean =>
            x !== y &&
            (guidePairs.get(pairOf(x.id, y.id)) ?? 0) > 0 &&
            // an edge the markup names is found already (gexf-graphology-rio ncs92->ncs93)
            edges.filter((e) => pairOf(e.source, e.target) === pairOf(x.id, y.id)).length <
                guide.edges.filter((e) => pairOf(e.source, e.target) === pairOf(x.id, y.id)).length;
        const probed = endsOf(probe, paintOf(first));
        // Two heads of different shapes need not line up: a big half head is one barb off to the line's side, reaching
        // past the target (cx-syn-mappings 189->192, 97 px long), so the far sides of the two find no pair. Then the
        // pair is the one wanted pair of nodes the two heads touch, and each head touches one of them.
        const touched = nodeList.filter((n) => boxGap(union, nodeBox(n)) <= STUB_TOUCH);
        const touchedPairs = touched.flatMap((x, k) =>
            touched.slice(k + 1).flatMap((y): [PNode, PNode][] => (wanted(x, y) ? [[x, y]] : [])),
        );
        const byTouch =
            paired &&
            (probed === null || !wanted(probed[0], probed[1])) &&
            touchedPairs.length === 1 &&
            run.every((q) => touchedPairs[0].some((n) => boxGap(q.box, nodeBox(n)) <= STUB_TOUCH));
        const ends = byTouch ? touchedPairs[0] : probed;
        if (
            ends === null ||
            !wanted(ends[0], ends[1]) ||
            ends.some((n) => boxGap(union, nodeBox(n)) > STUB_TOUCH) ||
            // a head hidden under a node is an edge only between two nodes apart: between two drawn on one another the
            // program hides the edge under them, as graphty does (cx2-signor-aml 106 -> 107)
            (run.some((q) => hiddenUnder.has(q)) && boxGap(nodeBox(ends[0]), nodeBox(ends[1])) <= 0) ||
            // a head is a few times longer than it is wide at most; a long thin fill is a line drawn as one (Graphviz's
            // tapered style, dot-specimen-edges-lines), running along the edge; a half head's lone barb slants off it
            // (cx-syn-mappings 189->192: 45 degrees off, ten times longer than wide)
            run.some((q, j) => {
                const far = farFrom(q, mids[j]);
                const len = Math.hypot(far[0] - mids[j][0], far[1] - mids[j][1]);
                const u: Pt = len > 1e-9 ? [(far[0] - mids[j][0]) / len, (far[1] - mids[j][1]) / len] : [1, 0];
                const along = q.points.map(([x, y]) => x * u[0] + y * u[1]);
                const across = q.points.map(([x, y]) => -x * u[1] + y * u[0]);
                const chord = Math.hypot(ends[1].cx - ends[0].cx, ends[1].cy - ends[0].cy);
                const slant =
                    chord > 1e-9
                        ? Math.abs(u[0] * (ends[1].cx - ends[0].cx) + u[1] * (ends[1].cy - ends[0].cy)) / chord
                        : 1;
                return (
                    slant >= Math.cos(Math.PI / 6) &&
                    Math.max(...along) - Math.min(...along) >
                        HEAD_MOST_LONG * (Math.max(...across) - Math.min(...across))
                );
            })
        ) {
            continue;
        }
        // which end is the source is the file's: the way graphty runs the edge, where it runs it one way only; else a
        // lone head's node is the target, and two heads keep the order they were read in
        const way = (x: PNode, y: PNode): boolean => guideWays.has(`${x.id}\u0000${y.id}`);
        const oneWay = way(ends[0], ends[1]) !== way(ends[1], ends[0]);
        // A lone head's tip is on the outline of the node it caps, a border's half width out, even where it points
        // back into the other: Cytoscape desktop aims it from the source's outline to the target's, which cross over
        // between nodes nearer than the head is long (cx-radiation-bibliography 283->279: its tip 0.9 px outside 279's
        // ellipse, pointing on into 283, 2.9 px inside its box). Where the tip lies about as near both outlines (552->612:
        // 1.2 px off 552's box, 2.9 px off 612's ellipse), the drawing does not say, and the end graphty caps decides.
        const onTip = nodesOn(tip, Infinity);
        const tipGap = (n: PNode): number => onTip.find((x) => x.n === n)?.d ?? Infinity;
        const [g0, g1] = [tipGap(ends[0]), tipGap(ends[1])];
        const [from, to] = way(ends[0], ends[1]) ? ends : [ends[1], ends[0]];
        const guideEnds = new Set(
            guide.edges.find((x) => x.source === from.id && x.target === to.id)?.arrows.map((x) => x.end) ?? [],
        );
        const capsOne = oneWay && guideEnds.has("source") !== guideEnds.has("target");
        const byGuide = guideEnds.has("target") ? to : from;
        const nearer = g0 <= g1 ? ends[0] : ends[1];
        const capped1 = Math.abs(g0 - g1) <= END_TIE && capsOne ? byGuide : nearer;
        let [a, b]: [PNode, PNode] = paired ? ends : [capped1 === ends[0] ? ends[1] : ends[0], capped1];
        if (oneWay && !way(a, b)) {
            [a, b] = [b, a];
        }
        // a lone head's route runs along its axis, from its back to its tip or the other way; two heads' across them
        // from a's side to b's
        const dir: Pt = [b.cx - a.cx, b.cy - a.cy];
        const along = (q: Pt): number => q[0] * dir[0] + q[1] * dir[1];
        const all = run.flatMap((q) => q.points);
        const across: Pt[] = [
            all.reduce((m, q) => (along(q) < along(m) ? q : m)),
            all.reduce((m, q) => (along(q) > along(m) ? q : m)),
        ];
        // a lone head drawn across its line, its far side off the line between its nodes' middles (a tee's bar:
        // cx-radiation-bibliography 776->6, 5.45 px across and 0.55 px thick), runs along that line through its middle,
        // as far as the head reaches along it: read along the bar, the tee was a head 5.5 px long and 1.1 px wide
        const chordLength = Math.hypot(dir[0], dir[1]);
        const unitDir: Pt = chordLength > 1e-9 ? [dir[0] / chordLength, dir[1] / chordLength] : [1, 0];
        const axisLength = Math.hypot(tip[0] - mids[0][0], tip[1] - mids[0][1]);
        const acrossLine =
            !paired &&
            axisLength > 1e-9 &&
            Math.abs((tip[0] - mids[0][0]) * unitDir[0] + (tip[1] - mids[0][1]) * unitDir[1]) / axisLength <
                Math.cos(Math.PI / 3);
        const reach = Math.max(along(across[1]) - along(across[0]), 0) / Math.max(chordLength, 1e-9);
        const barPath: Pt[] = [
            [mids[0][0] - (unitDir[0] * reach) / 2, mids[0][1] - (unitDir[1] * reach) / 2],
            [mids[0][0] + (unitDir[0] * reach) / 2, mids[0][1] + (unitDir[1] * reach) / 2],
        ];
        const aimed = capped1 === b ? probe : reversedOf(probe);
        const lone = acrossLine ? barPath : aimed;
        // two heads unlike each other run along the line between their nodes' middles, from where the source head's tip
        // is to where the target head's is: a half head's barb, off to the line's side, starts a third of its length off
        // its node
        const nearest = (q: Prim, n: PNode): Pt =>
            q.points.reduce((m, p) =>
                Math.hypot(p[0] - n.cx, p[1] - n.cy) < Math.hypot(m[0] - n.cx, m[1] - n.cy) ? p : m,
            );
        const chord2 = dir[0] * dir[0] + dir[1] * dir[1];
        const onChord = (q: Pt): Pt => {
            const t = chord2 > 1e-9 ? ((q[0] - a.cx) * dir[0] + (q[1] - a.cy) * dir[1]) / chord2 : 0;
            return [a.cx + t * dir[0], a.cy + t * dir[1]];
        };
        const tipToTip = paired && (byTouch || paintOf(first) !== paintOf(next));
        const pairPath = tipToTip ? [onChord(nearest(first, a)), onChord(nearest(next, b))] : across;
        const path = paired ? pairPath : lone;
        guidePairs.set(pairOf(a.id, b.id), (guidePairs.get(pairOf(a.id, b.id)) ?? 0) - 1);
        const key = `${a.id}->${b.id}`;
        const k = geoEdges.get(key) ?? 0;
        geoEdges.set(key, k + 1);
        const e: PEdge = {
            id: `${key}#g${String(k)}`,
            source: a.id,
            target: b.id,
            points: path,
            stroke: null,
            arrows: [],
            label: null,
        };
        withPieces.push(e);
        drawnAt.set(e, first.index);
        edges.push(e);
        // a lone head caps the node it points into; of two, the first is the source's (Cytoscape desktop draws an
        // edge's source head, then its target's)
        for (const q of run) {
            linelessCaps.add(q);
            // read as this edge's head, hidden or not (`markHiddenHeads` says which)
            used.delete(q.index);
        }
        if (paired) {
            ownCaps.set(first, { e, end: "source" });
            ownCaps.set(next, { e, end: "target" });
            i++;
        } else {
            ownCaps.set(first, { e, end: capped1 === b ? "target" : "source" });
        }
    }
    // a drawing whose lines mostly run on to the nodes' centers draws its arrowheads at the nodes' outlines
    const atCenter = (e: PEdge, end: "source" | "target"): boolean => {
        const n = nodes.get(end === "source" ? e.source : e.target);
        const q = end === "source" ? e.points[0] : (e.points.at(-1) ?? e.points[0]);
        return n !== undefined && Math.hypot(q[0] - n.cx, q[1] - n.cy) <= 2;
    };
    const lines = edges.filter((e) => e.id.includes("#g") && e.source !== e.target);
    const centerLines =
        lines.length > 0 &&
        lines.filter((e) => atCenter(e, "source") && atCenter(e, "target")).length > 0.5 * lines.length;
    // arrowheads: small closed shapes at an edge's end -- not a box drawn tight behind words (a label's background
    // near an edge's end), which the labels take below
    const wordsDrawn = free().flatMap((p) => (p.text === null ? [] : [{ t: p.text, index: p.index }]));
    // a shape over part of some words that another filled box, not inside it, fits more tightly is no box behind them:
    // the words have their own (Cytoscape desktop's label background beside the square head of a line ending under the
    // label, cx2-syn-mappings 408->423); a box round a smaller one (a table round its cells) still backs its words
    const backedCloser = (p: Prim, t: PText, words: number): boolean => {
        const fit = boxIoU(p.box, t.box);
        return free().some(
            (q) =>
                q !== p &&
                q.kind === "shape" &&
                q.fill !== null &&
                q.index < words &&
                !within(q.box, p.box) &&
                backsText(q, t) &&
                boxIoU(q.box, t.box) > fit,
        );
    };
    // the annotations graphty draws, carried into the oracle's frame: a shape under one is that annotation, judged as
    // such, even at a line's end (cx2-wp1449-tlr: a circle annotation where lines meet at an anchor)
    const annotated = frame === null ? [] : guide.strays.map((x) => carryBox(frame, x.box));
    const knockouts = new Map<string, { arrow: PArrow; box: PBox }>();
    // arrowheads drawn in strokes; a stroke of one is no piece another arrowhead may be read onto (yEd's circle behind a
    // bar, nearer the bar's ends than its line's)
    const stroked = strokedHeads(
        [...strokes.keys(), ...free().filter(openStroke)].filter((p) => !strokedArc(p)),
        edges,
        nodeList,
        centerLines,
        drawnAt,
    );
    const headPieces = new Set(stroked.flatMap((h) => h.parts).map((p) => strokes.get(p)));
    const capped = withPieces.filter((e) => !headPieces.has(e));
    const ownArrows = new Set<PArrow>();
    for (const p of free()) {
        const picture = p.kind === "image";
        // words drawn as glyph outlines beside an end (a custom graphic's label) are no arrowhead
        if (
            (p.kind !== "shape" && !picture) ||
            p.lettering === true ||
            // a group's title bar across the sheet by an end (graphml-cla-checker-graph) is no head of any line
            Math.max(bw(p.box), bh(p.box)) > HEAD_MOST * Math.max(width, height) ||
            annotated.some((b) => boxIoU(b, p.box) >= 0.5) ||
            noteHeads.has(p) ||
            // a box under words, drawn before them: tight round them, or the band they sit on across a node or group
            // (graphml-open-archaeo's group band, read as the head of a line ending under it); a shape drawn over the
            // words is still a head (gml-synthetic-coverage 38: a diamond over its node's label), and so is a head of an
            // edge drawn with no line, its label drawn inside it (cx2-syn-mappings 189->192: "e80" in a hollow circle)
            (!linelessCaps.has(p) &&
                wordsDrawn.some(
                    ({ t, index }) =>
                        t.sizePx > 0 &&
                        index > p.index &&
                        (backsText(p, t) || (within(t.box, p.box) && bandsGroup(p, t, p.box))) &&
                        !backedCloser(p, t, index),
                ))
        ) {
            continue;
        }
        const best = ownCaps.get(p) ?? arrowheadEdge(p, capped, nodeList, centerLines);
        // a picture is an arrowhead only centered on its line, as vis-network stands one there; a picture beside an
        // edge's end (an annotation's, a node's offset graphic) is not
        if (best === null || (picture && !centeredOnLine(p.box, best.e, best.end))) {
            continue;
        }
        // a shape inside its node's box at the end of a piece of that node's own drawing is more of that drawing (a
        // chart's slice beside the line between two slices, cys-specimen-images-charts' ring), left free to be judged
        // against what graphty draws there, never swallowed as the piece's arrowhead
        const owner = best.e.source === best.e.target ? nodes.get(best.e.source) : undefined;
        if (owner !== undefined && !edges.includes(best.e) && within(p.box, nodeBox(owner))) {
            continue;
        }
        take(p);
        // a picture at an edge's end is its arrowhead (vis-network's image arrows), measured by its box, its colors
        // its own
        if (picture) {
            const { x0, y0, x1, y1 } = p.box;
            const corners: readonly Pt[] = p.quad ?? [
                [x0, y0],
                [x1, y0],
                [x1, y1],
                [x0, y1],
            ];
            best.e.arrows.push(
                measureArrow(corners, best.e.points, best.end, { filled: true, color: null, shape: "image" }),
            );
            continue;
        }
        // A cap no wider than the line itself (Cytoscape draws a line-wide dot for arrow shape
        // NONE) shows nothing beyond the line: it is part of the line, not an arrowhead. A pointed cap is a head however
        // narrow: yEd Live draws its 8 x 6 triangle unscaled on past the end of an 8 px line
        // (yed-live-graphml-specimen-edges-lines width-8).
        const lineEnd = best.end === "source" ? best.e.points[0] : best.e.points[best.e.points.length - 1];
        if (
            (Math.max(bw(p.box), bh(p.box)) > lineCapSize(best.e) || pointedAxis(p.points, lineEnd) !== null) &&
            !lineEndPiece(p, best.e, lineEnd)
        ) {
            const arrow = arrowFrom(p, best.e.points, best.end, canvas);
            // Cytoscape.js erases the canvas under a translucent edge's arrowhead before it paints it (cytoscape.js
            // 3.34.3 `drawArrowhead`: the same shape filled white under `destination-out`, which the SVG replay records
            // as a white fill): that erasure is not a hollow arrow of its own, the arrow painted over it is the head
            const key = `${best.e.id}\u0000${best.end}`;
            const under = knockouts.get(key);
            if (under !== undefined && arrow.filled && sameBox(under.box, p.box)) {
                best.e.arrows.splice(best.e.arrows.indexOf(under.arrow), 1, arrow);
                continue;
            }
            if (!arrow.filled && p.fill !== null) {
                knockouts.set(key, { arrow, box: p.box });
            }
            best.e.arrows.push(arrow);
            if (ownCaps.has(p)) {
                ownArrows.add(arrow);
            }
            if (best.end !== "middle") {
                best.e.points = extendToTip(best.e.points, p.points, best.end, p.stroke);
            }
        }
    }
    // an end's own head comes first: a head some other line lost lands on the nearest end (a line Cytoscape desktop did
    // not draw, its two heads meeting: cx2-syn-mappings 189->192)
    for (const e of withPieces) {
        e.arrows.sort((a, b) => Number(ownArrows.has(b)) - Number(ownArrows.has(a)));
    }
    // a small open stroke at an edge's end is its arrowhead, beside the line, which it does not carry on
    // a small curved open stroke no edge took, across an edge's end: that end's arrowhead drawn as a stroke (vis-network's
    // curve and inv_curve caps, a semicircle a third of the arrow's length across the line at its end), or across its
    // middle: its middle arrow drawn so (vis-network's arrows.middle type curve)
    for (const p of free()) {
        if (strokedArc(p)) {
            arcs.push({ p, piece: null });
        }
    }
    const forkedArms = new Set(stroked.flatMap((h) => (h.parts.length >= 2 ? h.parts : [])));
    for (const { p, piece } of arcs) {
        if (forkedArms.has(p)) {
            continue;
        }
        const nearest = arrowheadEdge(
            p,
            withPieces.filter((e) => e !== piece),
            nodeList,
            centerLines,
        );
        // vis-network stands its inv_curve's half circle 0.3 of its length back from where the line leaves the node,
        // bulging away from it: too far from the end by its tip to be read as that end's, it is read as the middle
        // arrow of its line, which it does not cross there; it caps the end it crosses (json-vis-synth 6 -> 7, at a
        // star)
        const best =
            nearest?.end === "middle" && !capsAcross(p.points, nearest.e, "middle", 1, nodeList)
                ? (endsCapped(p.points, nearest.e, nodeList)[0] ?? nearest)
                : nearest;
        if (
            best !== null &&
            (best.end !== "middle" || piece === null) &&
            best.e.arrows.every((x) => x.end !== best.end) &&
            capsAcross(p.points, best.e, best.end, 1, nodeList)
        ) {
            if (piece === null) {
                take(p);
            }
            const arrow = arrowFrom(p, best.e.points, best.end, canvas);
            // a stroke bent round is the round side of a half circle alone, whichever way it bulges (vis-network's
            // curve bulges toward the node, its inv_curve away from it): hollow
            best.e.arrows.push(strokedArc(p) ? { ...arrow, shape: "half-circle", filled: false } : arrow);
        }
    }
    for (const head of stroked) {
        const arrow = arrowFrom(head.outline, head.e.points, head.end, canvas);
        // strokes meeting at a point with no head's shape are something else drawn by the line's end
        if (!STROKED_HEADS.has(arrow.shape)) {
            continue;
        }
        head.parts.filter((p) => free().includes(p)).forEach(take);
        // a crow's foot's tines are strokes with no inside to leave hollow, as graphty's filled tines are
        head.e.arrows.push(arrow.shape === "crow" ? { ...arrow, filled: true } : arrow);
        head.e.points = extendToTip(head.e.points, head.outline.points, head.end);
    }
    // a row of parts reads from the line's end back, as graphty lists its caps
    for (const e of new Set(stroked.map((h) => h.e))) {
        const fromEnd = (a: PArrow): number => {
            const q = endOf(e, a.end === "source" ? "source" : "target");
            return a.at === undefined ? 0 : Math.hypot(a.at[0] - q[0], a.at[1] - q[1]);
        };
        e.arrows.sort((a, b) => fromEnd(a) - fromEnd(b));
    }

    // ---- labels by geometry: graphty's label text near the node it belongs to. Every line goes to
    // the nearest node that wants those words, closest pairs first, so a node met early cannot take
    // a neighbor's line that sits nearer the neighbor (two labels ending in the same word).
    const guideById = new Map(guide.nodes.map((n) => [n.id, n]));
    const guideWords = new Set(guide.texts.map((t) => norm(t.content)).filter((t) => t !== ""));
    const wanting = nodeList
        .filter((n) => n.label === null)
        .map((n) => {
            const want = guideById.get(n.id)?.label?.content;
            const lines = (want ?? "")
                .split("\n")
                .map(norm)
                .filter((t) => t !== "");
            return { n, lines, picked: new Array<Prim | undefined>(lines.length), whole: false };
        });
    const textPrims = stackedTexts(free().filter((p) => p.text !== null));
    // a line graphty draws as one may stand a little wider in the program's drawing: matched as that line only
    const wantedRuns = besideTexts(
        free().filter((p) => p.text !== null),
        WANTED_LINE_GAP,
    );
    const reachOf = (n: PNode): number => 3 * Math.max(n.w, n.h, 20);
    // within reach by the words' nearest edge, not their middle: a long label set from its node's middle outward
    // (Cytoscape desktop's small-molecule squares in cx2-signor-aml, "prostaglandin E2(1-)" starting under node 41)
    // has its middle over 60 px out, though its first letter sits under the node
    const reaches = (p: Prim, n: PNode): boolean =>
        boxGap(p.box, { x0: n.cx, y0: n.cy, x1: n.cx, y1: n.cy }) <= reachOf(n);
    // a label the program wraps at other words than graphty: its stacked lines are wanted as one text
    for (const w of wanting) {
        const whole = w.lines.join(" ");
        // by the middle here: the nearest edge would reach a neighbor's own stacked label and take it for this node's
        // lines wrapped otherwise (cytoscapejs-specimen-labels-p2: label-newline's "two lines" beside line-height-2)
        const near = (p: Prim): boolean => Math.hypot(cx(p.box) - w.n.cx, cy(p.box) - w.n.cy) <= reachOf(w.n);
        if (w.lines.length > 1 && textPrims.some((p) => norm(p.text?.content ?? "") === whole && near(p))) {
            w.lines = [whole];
            w.picked = [undefined];
            w.whole = true;
        }
    }
    // Words a node shares with a node of one name drawn within two node sizes of it (two stations a few pixels apart)
    // go by where the node's own label sits from it in graphty's drawing, scaled to the node's size: by the nodes'
    // middles alone, a label set above its node is nearer the middle of a twin drawn just above it (json-cyjs-tokyo:
    // 71 labels swapped; its twins are 2.8 to 3.3 px apart, a disc 2.7 px across). Only there: farther apart,
    // graphty's offset would decide which oracle label is judged against it, and a wrong offset would pick the twin's
    // label and hide graphty's own placement error.
    const wantedBy = new Map<string, PNode[]>();
    for (const w of wanting) {
        for (const l of new Set(w.lines)) {
            const ns = wantedBy.get(l) ?? [];
            ns.push(w.n);
            wantedBy.set(l, ns);
        }
    }
    const twinNear = (n: PNode, line: string): boolean =>
        (wantedBy.get(line) ?? []).some(
            (o) => o !== n && Math.hypot(o.cx - n.cx, o.cy - n.cy) <= 2 * Math.max(n.w, n.h, o.w, o.h),
        );
    const ownPlace = (n: PNode): Pt => {
        const g = guideById.get(n.id);
        if (g === undefined || g.label === null || g.w + g.h <= 0) {
            return [n.cx, n.cy];
        }
        const k = (n.w + n.h) / (g.w + g.h);
        return [n.cx + k * (cx(g.label.box) - g.cx), n.cy + k * (cy(g.label.box) - g.cy)];
    };
    const candidates = wanting.flatMap((w) => {
        const own = ownPlace(w.n);
        return w.lines.flatMap((line, li) =>
            [...textPrims, ...wantedRuns]
                .filter((p) => norm(p.text?.content ?? "") === line)
                .map((p) => {
                    const d = Math.hypot(cx(p.box) - w.n.cx, cy(p.box) - w.n.cy);
                    const rank = twinNear(w.n, line) ? Math.hypot(cx(p.box) - own[0], cy(p.box) - own[1]) : d;
                    return { w, li, p, d, rank };
                })
                .filter((c) => reaches(c.p, w.n)),
        );
    });
    // a node's whole wrapped label, found as one stack of lines, before any single line: where two wrapped labels
    // overlap, one node's line can lie nearer a neighbor wanting the same words than the neighbor's own line does
    // (cx2-imatinib-smpdb: 11491's "Tyrosine-protein kinase" under 11495's middle), and taken by the neighbor it left
    // 11491's stack broken and the node unlabeled (#11740)
    candidates.sort(
        (a, b) =>
            Number(b.w.whole) - Number(a.w.whole) ||
            a.rank - b.rank ||
            a.p.index - b.p.index ||
            compareIds(a.w.n.id, b.w.n.id) ||
            a.li - b.li,
    );
    for (const c of candidates) {
        const parts = runParts.get(c.p) ?? [c.p];
        if (parts.every((q) => !used.has(q.index)) && c.w.picked[c.li] === undefined) {
            parts.forEach(take);
            c.w.picked[c.li] = c.p;
        }
    }
    for (const w of wanting) {
        const picked = w.picked.filter((p): p is Prim => p !== undefined);
        if (picked.length === 0) {
            // a label whose words differ is still this node's when it sits in the node's box, unless an edge of the
            // node wants those words: an end label drawn over its own node (Cytoscape.js's source label at its
            // default offset, cytoscapejs-specimen-edge-labels' source-text-rotation-none) is the edge's
            // nor are words graphty draws as a text of their own (a text-only node over a box, cx2-wp1449-tlr's
            // "Peptidoglycan(G+)" over the unlabeled group box 136935)
            const endWords = endWordsAt(guide, w.n.id);
            const box = nodeBox(w.n);
            const hit = free()
                .filter(
                    (p) =>
                        p.text !== null &&
                        !endWords.has(norm(p.text.content)) &&
                        !guideWords.has(norm(p.text.content)) &&
                        inside([cx(p.box), cy(p.box)], box),
                )
                .sort((a, b) => a.index - b.index)[0];
            if (hit !== undefined) {
                picked.push(take(hit));
            }
        }
        w.n.label = mergeTexts(
            picked.flatMap((p) => (p.text ? [p.text] : [])),
            apartAsGraphty(w.picked, guideById.get(w.n.id)?.label ?? null),
        );
    }
    // one guide edge per pair, a labeled one where parallel edges are not all labeled
    const guideEdges = new Map<string, (typeof guide.edges)[number]>();
    for (const e of guide.edges) {
        const k = `${e.source}\u0000${e.target}`;
        if ((guideEdges.get(k)?.label ?? null) === null) {
            guideEdges.set(k, e);
        }
    }
    // closest pairs first, as node labels are: many edges of a line can carry the same words, and an edge met early
    // must not take a text that sits nearer the edge it belongs to
    const freeTexts = [...free().filter((p) => p.text !== null), ...besideTexts(free().filter((p) => p.text !== null))];
    const wantOf = (e: PEdge): string | undefined =>
        (guideEdges.get(`${e.source}\u0000${e.target}`) ?? guideEdges.get(`${e.target}\u0000${e.source}`))?.label
            ?.content;
    // Every label graphty draws between a pair of nodes, each as many times as it is drawn: edges drawn one over
    // another between the same nodes (json-cyjs-tokyo's lines of two companies between stacked stations) each carry
    // their own words, and each of the oracle's lines there takes one of them.
    const pairWords = wordsByPair(guide.edges);
    const pairLines = new Map<string, PEdge[]>();
    for (const e of edges) {
        const k = unorderedPair(e.source, e.target);
        pairLines.set(k, [...(pairLines.get(k) ?? []), e]);
    }
    const edgeCandidates = edges.flatMap((e, ei) => {
        const wants = pairWords.get(unorderedPair(e.source, e.target));
        if (e.label !== null || wants === undefined) {
            return [];
        }
        // the whole label near the edge's middle, halfway along it: a straight line drawn as one segment has two
        // points, the middle one of which is its target end (cytoscapejs-specimen-edge-labels: each source label went
        // to the edge whose target end it sat next to). Lines drawn over one another share one middle: where a line
        // stops short of its arrowhead says nothing about the words, which `edgeCandidates` then give by paint order
        const mid = pointAlong(
            (pairLines.get(unorderedPair(e.source, e.target))?.find((o) => oneRoute(o, e)) ?? e).points,
            0.5,
        );
        // graphty's words for this very edge go before others within a pixel of as near: two lines drawn one over
        // the other between the same nodes, each label on the same spot, were told apart by sub-pixel noise
        // (json-cyjs-tokyo's 7634 -> 7635 and 7635 -> 7634, #5506)
        const own = norm(wantOf(e) ?? "");
        return freeTexts
            .filter((p) => wants.has(norm(p.text?.content ?? "")))
            .map((p) => {
                const d = Math.hypot(cx(p.box) - mid[0], cy(p.box) - mid[1]);
                // how far back in the drawing the line lies, none before the text counting as farthest
                const at = drawnAt.get(e) ?? p.index;
                const back = at < p.index ? p.index - at : Number.MAX_SAFE_INTEGER;
                return { ei, p, d, rank: d + (norm(p.text?.content ?? "") === own ? 0 : 1), back };
            });
    });
    // Of lines drawn over one another, words go to the last drawn before them: nothing on the page tells two such lines
    // apart, but a program that draws each edge whole draws an edge's label straight after its line and head
    // (graphml-synthetic-edges: yEd's "label 0" on n4 -> n5, 0.02 px from either line, follows the line with the
    // standard head that the file gives it, not the one with the diamond)
    edgeCandidates.sort((a, b) => a.rank - b.rank || a.back - b.back || a.p.index - b.p.index || a.ei - b.ei);
    for (const c of edgeCandidates) {
        const e = edges[c.ei];
        const parts = runParts.get(c.p) ?? [c.p];
        const wants = pairWords.get(unorderedPair(e.source, e.target));
        const words = norm(c.p.text?.content ?? "");
        const left = wants?.get(words) ?? 0;
        if (e.label === null && left > 0 && parts.every((q) => !used.has(q.index)) && c.p.text) {
            parts.forEach(take);
            e.label = c.p.text;
            wants?.set(words, left - 1);
        }
    }
    // else each line near any point of the edge: a label at each end (a source and a target label) is drawn as texts
    // of their own
    for (const e of edges) {
        const want = wantOf(e);
        if (e.label !== null || want === undefined) {
            continue;
        }
        const near = (p: Prim): number =>
            Math.min(...e.points.map((q) => Math.hypot(cx(p.box) - q[0], cy(p.box) - q[1])));
        const picked = want
            .split("\n")
            .map(norm)
            .filter((line) => line !== "")
            .flatMap((line) => {
                const best = free()
                    .filter((p) => p.text !== null && norm(p.text.content) === line && near(p) <= END_LABEL_REACH)
                    .sort((a, b) => near(a) - near(b) || a.index - b.index)[0];
                if (best?.text === undefined || best.text === null) {
                    return [];
                }
                take(best);
                return [best.text];
            });
        e.label = mergeTexts(picked);
    }

    // ---- labels drawn as glyph outlines: rows of lettering inside a node's box with no label of its own are its label,
    // inside the smallest node that holds them (yEd's HTML labels, graphml-libcitygml-mapping)
    for (const n of [...nodeList].sort((a, b) => a.w * a.h - b.w * b.h)) {
        const rows = free().filter((p) => p.lettering === true && within(p.box, nodeBox(n)));
        if (n.label === null && rows.length > 0) {
            rows.forEach(take);
            n.label = glyphLabel(rows);
        }
    }

    // ---- group boxes by geometry: a box-like closed shape around the centers of two or more drawn
    // nodes, each no wider and no taller than it (an edge drawn as a filled ribbon passes through
    // node centers but is thinner than the nodes, or encloses little of its box); a fill and an
    // outline drawn as two primitives over one box are one group. Around one node is enough where graphty draws a
    // group over the same box: a node drawn over a smaller one (json-cyjs-perf's 60 px nodes over 10 px ones,
    // SIGNOR's complexes) is read as a group on graphty's side, and the program drew that box too.
    const guideBoxes = guideGroupBoxes(guide, nodeList);
    const freeShapes = free().filter((p) => p.kind === "shape");
    for (const p of free()) {
        if (p.kind !== "shape") {
            continue;
        }
        const twin = groups.find((g) => sameBox(g.box, p.box));
        if (twin !== undefined) {
            take(p);
            // an opaque fill painted over an outline drawn first covers its inner half, as over a node's
            // (`strokeShowing`): Cytoscape desktop's group node
            const covered = fillOverStroke && twin.fill === null && p.stroke === null && (p.fill?.opacity ?? 0) >= 1;
            const width = twin.stroke?.width;
            if (covered && twin.stroke !== null && typeof width === "number" && Number.isFinite(width)) {
                twin.stroke = { ...twin.stroke, width: width / 2 };
                // the ring showing is centered a quarter of the stroke farther out than the outline
                const d = width / 4;
                twin.box = { x0: twin.box.x0 - d, y0: twin.box.y0 - d, x1: twin.box.x1 + d, y1: twin.box.y1 + d };
            }
            twin.fill ??= p.fill;
            // a ring painted as a fill round a group (yEd Live's tab and frame) is its band, not its outline, where the
            // program strokes the outline over the same box too (yed-live-graphml-specimen-groups-p3)
            if (twin.stroke?.painted === true && p.stroke !== null && p.stroke.painted !== true) {
                twin.stroke = p.stroke;
            }
            twin.stroke ??= p.stroke;
            twin.panel ??= p.panel;
            continue;
        }
        // inside the outline itself, not only its box: a wide edge drawn as a filled band has a box over the nodes it
        // passes, but holds none of them. An outline painted as a filled ring holds what is inside its hole (yEd's
        // DemoGroup, a frame with an open inside, yed-graphml-specimen-groups).
        const ring = p.tag === PAINTED_OUTLINE;
        const holds = (q: Pt): boolean => inside(q, p.box) && (ring || p.points.length < 3 || inPolygon(q, p.points));
        const members = nodeList.filter(
            (n) => holds([n.cx, n.cy]) && n.w <= bw(p.box) && n.h <= bh(p.box) && area(nodeBox(n)) < 0.8 * area(p.box),
        );
        // each of graphty's boxes stands for one box of the program's
        const guided = members.length === 1 ? guideBoxes.findIndex((b) => boxIoU(b, p.box) >= 0.5) : -1;
        if ((members.length >= 2 || guided >= 0) && (ring || polygonArea(p.points) >= 0.5 * area(p.box))) {
            // the hard shadow yEd draws under a group (`y:DropShadow`, a copy of its box 4 px off in a gray of its own,
            // graphml-magiclantern-architecture) is the group's, not a group of its own that takes its label
            if (shadowOf(p, freeShapes, (q) => q.kind === "shape")) {
                take(p);
                continue;
            }
            if (guided >= 0) {
                guideBoxes.splice(guided, 1);
            }
            take(p);
            groups.push({
                // named by its box, not its place in the list of shapes read
                id: shapeId("box", p.box),
                box: p.box,
                fill: p.fill,
                stroke: p.stroke,
                ...(p.panel === undefined ? {} : { panel: p.panel }),
                label: null,
                members: members.map((n) => n.id),
            });
        }
    }
    const twins = guideTwins(groups, guide, nodeList);
    for (const g of groups) {
        if (g.members.length === 0) {
            g.members = nodeList.filter((n) => inside([n.cx, n.cy], g.box)).map((n) => n.id);
        }
        if (g.label === null) {
            const twin = twins.get(g);
            if (twin === undefined) {
                labelUnpaired(g, free(), nodeList, take);
            } else if (twin.label !== null) {
                labelLike(g, twin.label.content, free(), take);
            }
            // a group graphty draws over the same box with no label: the words inside it are another element's
        }
    }

    // ---- label backgrounds: a box drawn tight round a label's words, under them (Cytoscape.js's text-background and
    // text-border, Cytoscape desktop's label background), is the label's, not a stray
    // A box graphty draws as an annotation round a node's label (a Cytoscape shape annotation framing it) is that
    // annotation, not the label's background: graphty's annotations carried to the oracle's label, by the two labels'
    // middles and font sizes.
    const guideAnnotations = (n: PNode | undefined, t: PText): PBox[] => {
        const gl = n === undefined ? null : guideById.get(n.id)?.label;
        if (gl === null || gl === undefined || !(gl.sizePx > 0)) {
            return [];
        }
        const k = t.sizePx / gl.sizePx;
        const at = (x: number, y: number): Pt => [cx(t.box) + (x - cx(gl.box)) * k, cy(t.box) + (y - cy(gl.box)) * k];
        return guide.strays
            .filter((a) => a.kind === "shape")
            .map((a) => boxOfPoints([at(a.box.x0, a.box.y0), at(a.box.x1, a.box.y1)]));
    };
    // a background is painted before its words: a shape drawn over them is not behind them (the label box of the next
    // node over a label beside it, graphml-synthetic-nodes label-sides-e; an arrowhead over a node's label,
    // gml-synthetic-coverage 38). A label read from no text of the drawing has no such order.
    const drawnWords = prims.filter((p) => p.text !== null);
    const wordsFrom = (t: PText): number =>
        Math.min(
            ...drawnWords
                .filter((p) => {
                    // its own words, not another label's set over it
                    const words = p.text?.content.trim() ?? "";
                    return words !== "" && t.content.includes(words) && inside([cx(p.box), cy(p.box)], t.box);
                })
                .map((p) => p.index),
        );
    const labelled: { t: PText | null; n?: PNode; group?: PBox }[] = [
        // a node's label band runs its node's width as a group's does (a closed yEd group, drawn as a node)
        ...nodeList.map((n) => ({ t: n.label, n, group: nodeBox(n) })),
        ...[...edges].sort((a, b) => compareIds(a.id, b.id)).map((e) => ({ t: e.label })),
        ...[...groups].sort((a, b) => compareIds(a.id, b.id)).map((g) => ({ t: g.label, group: g.box })),
    ];
    for (const { t, n, group } of labelled) {
        if (t === null || !(t.sizePx > 0)) {
            continue;
        }
        const framed = guideAnnotations(n, t);
        const words = wordsFrom(t);
        // a node's label and its external label read as one text: a box behind one of them, where graphty draws its
        // label with one too (graphml-synthetic-nodes label-corners-sw: "corners:sw" boxed, "second label" not)
        const guided = n !== undefined && (guideById.get(n.id)?.label?.background ?? null) !== null;
        const lines = guided && (t.lines?.length ?? 0) > 1 ? (t.lines ?? []) : [];
        const backsLine = (p: Prim): boolean => lines.some((line) => backsText(p, { ...t, box: line }));
        const backs = free()
            .filter(
                (p) =>
                    p.kind === "shape" &&
                    (p.index < words || p.fill === null) &&
                    (backsText(p, t) || backsLine(p) || (group !== undefined && bandsGroup(p, t, group))) &&
                    !framed.some((b) => boxIoU(b, p.box) >= 0.5),
            )
            .sort((a, b) => area(a.box) - area(b.box) || a.index - b.index);
        const filled = backs.find((p) => p.fill !== null);
        // the outline is the one drawn round the fill, else the smallest: a table's cell outlines are drawn inside its
        // own (Graphviz's HTML-like table label, BORDER round CELLBORDER, the table's fill and outline one box), and
        // stay shapes of their own, which graphty draws as its cells
        // an outline drawn after the words is theirs only round their fill (Graphviz strokes a table's border after its
        // cells' words: dot-specimen-edge-labels), not alone (the next label's box beside them)
        const strokes = backs.filter(
            (p) =>
                p.stroke !== null &&
                (filled === undefined || p.fill === null) &&
                (p.index < words || (filled !== undefined && boxIoU(p.box, filled.box) >= ROUND_THE_FILL)),
        );
        const inner =
            strokes.find((p) => filled !== undefined && boxIoU(p.box, filled.box) >= ROUND_THE_FILL) ?? strokes[0];
        // a double line is the outer of its two: the inner one is the same line again inside it
        const outer = inner === undefined ? undefined : strokes.find((p) => doubles(p, inner));
        const bordered = outer ?? inner;
        if (outer !== undefined && inner !== undefined) {
            take(inner);
        }
        const parts = [filled, bordered].filter((p): p is Prim => p !== undefined);
        if (parts.length === 0) {
            continue;
        }
        parts.forEach(take);
        // its shape as drawn along the words: a turned label's box turned back first
        const drawn = filled ?? parts[0];
        const outline = shapeOf(t.rotation === 0 ? drawn : turnedBack(drawn, t.rotation));
        t.background = {
            box: union(parts.map((p) => p.box)),
            fill: filled?.fill ?? null,
            stroke: (bordered ?? filled)?.stroke ?? null,
            shape:
                outline === "rect" || outline === "roundrect" || outline === "ellipse" || outline === null
                    ? outline
                    : "other",
        };
    }

    const rest = free();
    let method: Association["method"] = "mixed";
    if (fromMarkup === 0) {
        method = "geometry";
    } else if (fromMarkup === nodes.size) {
        method = "markup";
    }
    return {
        method,
        guide: guideInfo,
        scene: {
            side: "oracle",
            width,
            height,
            // A drawing that paints no background of its own (Cytoscape.js, sigma, vis-network and
            // draw.io leave the canvas transparent) is seen over a white page, and its PNG is
            // rasterized over white.
            background: background ?? "#ffffff",
            nodes: nodeList,
            edges: [...edges].sort((a, b) => compareIds(a.id, b.id)),
            groups: [...groups].sort((a, b) => (a.id < b.id ? -1 : 1)),
            texts: rest.flatMap((p) => (p.text ? [p.text] : [])).sort(byText),
            strays: [...rest.filter((p) => p.text === null), ...strips].map(strayOf),
        },
    };
}

/** The share of a group's side a band behind its label runs: a rounded group's band stops short of its outline. */
const BAND_OF_GROUP = 0.9;

/**
 * Whether a stroked outline is the outer line of a double one round a label's box: the same line drawn again inside it,
 * two of its widths in on every side (Cytoscape.js `text-border-style: double`: two lines a quarter of the border's
 * width, half of it apart).
 * @param outer - the outline that may be the outer line
 * @param inner - the outline inside it
 * @returns true when the two are one double line
 */
function doubles(outer: Prim, inner: Prim): boolean {
    const [o, i] = [outer.stroke, inner.stroke];
    if (outer === inner || o === null || i === null || o.color !== i.color || !(o.width > 0)) {
        return false;
    }
    const tol = Math.max(0.25 * o.width, 0.05);
    const insets = [
        inner.box.x0 - outer.box.x0,
        inner.box.y0 - outer.box.y0,
        outer.box.x1 - inner.box.x1,
        outer.box.y1 - inner.box.y1,
    ];
    return Math.abs(i.width - o.width) <= tol && insets.every((d) => Math.abs(d - 2 * o.width) <= 2 * tol);
}

/**
 * Whether a shape is the box drawn behind a label: it holds the label's middle and most of its words, and reaches past
 * them by no more than two font sizes on any side (a node's body or a group box round a label reaches much further).
 * A turned strip thinner than the words are tall is no box behind them, however much of their box its own box covers
 * (Cytoscape desktop's T-bar head of xgmml-syn-mappings 1269915->1269931, tilted across edge 1269937->1269927's "e0").
 * @param p - the shape
 * @param t - the label
 * @returns true for a label background
 */
function backsText(p: Prim, t: PText): boolean {
    const reach = Math.max(2 * t.sizePx, 4);
    const b = p.box;
    const w = Math.min(b.x1, t.box.x1) - Math.max(b.x0, t.box.x0);
    const h = Math.min(b.y1, t.box.y1) - Math.max(b.y0, t.box.y0);
    const covered = w > 0 && h > 0 ? (w * h) / Math.max(area(t.box), 1e-9) : 0;
    // a disc centered on the words, about as tall as their box, narrower than they are (Cytoscape.js
    // `text-background-shape: circle`: as wide as the box is tall)
    const near = Math.max(t.sizePx / 2, 2);
    const disc =
        p.closed &&
        shapeOf(p) === "ellipse" &&
        Math.abs(cx(b) - cx(t.box)) <= near &&
        Math.abs(cy(b) - cy(t.box)) <= near &&
        bh(b) >= 0.6 * bh(t.box);
    return (
        (p.fill !== null || p.stroke !== null) &&
        inside([cx(t.box), cy(t.box)], b) &&
        (covered >= 0.6 || disc) &&
        (disc || thicknessOf(p) >= THINNEST_BACKGROUND * t.sizePx) &&
        b.x0 >= t.box.x0 - reach &&
        b.y0 >= t.box.y0 - reach &&
        b.x1 <= t.box.x1 + reach &&
        b.y1 <= t.box.y1 + reach
    );
}

/** The thinnest a box behind words is, in font sizes: a box at least as tall as the words is half of one or more. */
const THINNEST_BACKGROUND = 0.4;

/**
 * How thick a closed outline is: twice its area over its perimeter, a rectangle's w * h / (w + h), its shorter side's
 * for a long strip. An outline with no area (an open path, too few points) counts as thick: nothing is told from it.
 * @param p - the shape
 * @returns its thickness, in pixels
 */
function thicknessOf(p: Prim): number {
    const pts = p.points;
    if (!p.closed || pts.length < 3) {
        return Infinity;
    }
    const first = pts[0];
    const last = pts[pts.length - 1];
    const perimeter = pathLength(pts) + Math.hypot(first[0] - last[0], first[1] - last[1]);
    return perimeter > 0 ? (2 * polygonArea(pts)) / perimeter : Infinity;
}

/**
 * A shape turned back by an angle about its middle: a turned label's box as drawn along its words.
 * @param p - the shape
 * @param degrees - the angle it is turned by
 * @returns the shape, upright
 */
function turnedBack(p: Prim, degrees: number): Prim {
    const a = (-degrees * Math.PI) / 180;
    const [ox, oy] = [cx(p.box), cy(p.box)];
    const points = p.points.map(([x, y]): Pt => [
        ox + (x - ox) * Math.cos(a) - (y - oy) * Math.sin(a),
        oy + (x - ox) * Math.sin(a) + (y - oy) * Math.cos(a),
    ]);
    return { ...p, points, box: boxOfPoints(points) };
}

/**
 * Whether a shape is the box drawn behind a turned label in the label's own frame: tight round the words
 * (`backsText`), and a box, rounded or not, once turned back by the label's angle (Cytoscape desktop's label
 * background: cx-syn-mappings' M07, at 35.8 degrees, its rounded 41.3 x 21 box under the label's matrix). Turned, its
 * bounds grow to about a small node's own.
 * @param p - the shape
 * @param t - the label
 * @returns true for a turned label's background
 */
function backsTurnedLabel(p: Prim, t: PText): boolean {
    if (t.rotation % 90 === 0 || p.kind !== "shape" || !p.closed || !backsText(p, t)) {
        return false;
    }
    // read off its outline, not its tag: a rect element turned with the page is no box in the label's frame
    const upright = shapeOf({ ...turnedBack(p, t.rotation), tag: "path" });
    return upright === "rect" || upright === "roundrect";
}

/**
 * Whether a shape is the band a group's label is drawn on: a filled box behind the words that runs the group's whole
 * width, or height for a label down its side, and reaches past the words the other way no further than a label's
 * background does (yEd's `autoSizePolicy="node_width"`: graphml-galaxy-lcms-workflow's green band under "Preprocessing").
 * @param p - the shape
 * @param t - the label
 * @param group - the group's box
 * @returns true for the group's label band
 */
export function bandsGroup(p: Prim, t: PText, group: PBox): boolean {
    const reach = Math.max(2 * t.sizePx, 4);
    const b = p.box;
    const across = bw(b) >= BAND_OF_GROUP * bw(group) && b.y0 >= t.box.y0 - reach && b.y1 <= t.box.y1 + reach;
    const down = bh(b) >= BAND_OF_GROUP * bh(group) && b.x0 >= t.box.x0 - reach && b.x1 <= t.box.x1 + reach;
    // a band is a box running one way, about inside its node or group (a group's drop shadow offset under it,
    // graphml-magiclantern-architecture): a box the whole of it both ways is a fill of it, and a disc round a node (an
    // underlay, a ghost) no band of its label
    const inBox = within(b, { x0: group.x0 - reach, y0: group.y0 - reach, x1: group.x1 + reach, y1: group.y1 + reach });
    const box = shapeOf(p);
    return (
        p.fill !== null &&
        (box === "rect" || box === "roundrect") &&
        inBox &&
        inside([cx(t.box), cy(t.box)], b) &&
        across !== down
    );
}

/** How much a node's last outline and a label picture graphty draws must share for the outline to be that picture. */
const LABEL_PICTURE_IOU = 0.5;

/**
 * A node's shapes with the last outline the program draws for it read as a picture, where graphty draws a picture in
 * the node's label at its spot: yEd draws a label icon of a node's look (a `yed:NodeRealizerIcon`) as an outline over
 * the node, which graphty draws as a picture (graphml-stm32-func n38, n39, n45, n46: a trapezoid icon on a wordless
 * label over a white box, whose outline is the label's, not the node's). The outline is its fill and its stroke along
 * the same points, drawn last, and never the node's only one. The node's own outline under it is its whole: a fill
 * along the same points as its stroke, which the outline over it hid, is the node's again.
 * @param shapes - the node's shapes
 * @param pictures - the label pictures graphty draws, in the oracle's frame
 * @param prims - every primitive of the drawing
 * @returns the shapes with that outline as one picture, or null when the node has none
 */
function labelPictureOf(shapes: readonly Prim[], pictures: readonly PBox[], prims: readonly Prim[]): Prim[] | null {
    const sorted = [...shapes].sort((a, b) => a.index - b.index);
    const last = sorted.at(-1);
    if (last === undefined || last.kind !== "shape") {
        return null;
    }
    const outline = sorted.filter((p) => p.kind === "shape" && samePoints(p, last));
    const box = union(outline.map((p) => p.box));
    if (outline.length === sorted.length || !pictures.some((b) => boxIoU(b, box) >= LABEL_PICTURE_IOU)) {
        return null;
    }
    const picture: Prim = { ...last, tag: "image", kind: "image", box, fill: null, stroke: null };
    const rest = sorted.filter((p) => !outline.includes(p));
    const hid = prims.filter(
        (p) =>
            p.kind === "shape" &&
            p.index < last.index &&
            !shapes.includes(p) &&
            rest.some((q) => q.kind === "shape" && samePoints(p, q)),
    );
    return [...hid, ...rest, picture];
}

/** Intersection over union of two boxes. */
function boxIoU(a: PBox, b: PBox): number {
    const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
    const h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
    const inter = w > 0 && h > 0 ? w * h : 0;
    const union = area(a) + area(b) - inter;
    return union > 0 ? inter / union : 0;
}

/**
 * A label from rows of lettering: where it was drawn and in what color, with no words. A row drawn twice (a halo under
 * its letters) is one line.
 * @param rows - the rows
 * @returns the label
 */
function glyphLabel(rows: readonly Prim[]): PText {
    const lines = rows
        .filter((p, i) => rows.findIndex((q) => sameBox(q.box, p.box)) === i)
        .map((p) => p.box)
        .sort((a, b) => a.y0 - b.y0);
    const box = boxOfPoints(
        lines.flatMap((b): Pt[] => [
            [b.x0, b.y0],
            [b.x1, b.y1],
        ]),
    );
    const fill = rows.find((p) => p.fill !== null)?.fill ?? null;
    return {
        content: "",
        x: cx(box),
        y: cy(box),
        box,
        sizePx: lines.reduce((s, b) => s + bh(b), 0) / lines.length,
        family: "",
        weight: 400,
        style: "normal",
        anchor: "middle",
        rotation: 0,
        color: fill?.color ?? "#000000",
        opacity: fill?.opacity ?? 1,
        lines,
        glyphs: true,
    };
}

/**
 * Each oracle group paired with the group graphty drew over the same box: by id when the markup
 * named it, else by box overlap through the fit of the nodes both sides drew, best overlap first.
 * Pairing by box, not by the first words inside it, gives a nested group its own label: the words
 * of an inner group sit inside the outer box too, and a label drawn above its box sits outside it.
 * @param groups - the oracle's groups
 * @param guide - graphty's drawing
 * @param nodes - the oracle's nodes, by graphty's ids
 * @returns graphty's group, by oracle group; an oracle group graphty draws no group over is absent
 */
function guideTwins(groups: readonly PGroup[], guide: PScene, nodes: readonly PNode[]): Map<PGroup, PGroup> {
    const out = new Map<PGroup, PGroup>();
    const left = [...guide.groups];
    for (const g of groups) {
        const k = left.findIndex((x) => x.id === g.id);
        if (k >= 0) {
            out.set(g, left.splice(k, 1)[0]);
        }
    }
    const t = guideFit(guide, nodes);
    if (t === null) {
        return out;
    }
    const framed = left.map((x) => ({ x, box: framedBox(t, x.box) }));
    const cand = groups
        .filter((g) => !out.has(g))
        .flatMap((g) => framed.map((f) => ({ g, f, v: boxIoU(g.box, f.box) })))
        .filter((c) => c.v >= 0.3)
        .sort((a, b) => b.v - a.v || (a.g.id < b.g.id ? -1 : 1) || (a.f.x.id < b.f.x.id ? -1 : 1));
    const used = new Set<PGroup>();
    for (const c of cand) {
        if (!out.has(c.g) && !used.has(c.f.x)) {
            out.set(c.g, c.f.x);
            used.add(c.f.x);
        }
    }
    return out;
}

/**
 * graphty's drawing carried into the oracle's frame by the nodes both sides drew.
 * @param guide - graphty's drawing
 * @param nodes - the oracle's nodes, by graphty's ids
 * @returns the fit, or null with under two nodes in common
 */
function guideFit(guide: PScene, nodes: readonly PNode[]): Similarity | null {
    const byId = new Map(guide.nodes.map((n) => [n.id, n]));
    const pairs = nodes.flatMap((n) => {
        const at = byId.get(n.id);
        return at === undefined ? [] : [{ from: [at.cx, at.cy] as Pt, to: [n.cx, n.cy] as Pt }];
    });
    return pairs.length >= 2
        ? fitSimilarity(
              pairs.map((q) => q.from),
              pairs.map((q) => q.to),
          )
        : null;
}

/**
 * graphty's group boxes in the oracle's frame.
 * @param guide - graphty's drawing
 * @param nodes - the oracle's nodes, by graphty's ids
 * @returns the boxes; none when the drawings share under two nodes
 */
function guideGroupBoxes(guide: PScene, nodes: readonly PNode[]): PBox[] {
    const t = guide.groups.length === 0 ? null : guideFit(guide, nodes);
    return t === null ? [] : guide.groups.map((g) => framedBox(t, g.box));
}

/** A box of graphty's drawing carried through a fit, by two opposite corners. */
function framedBox(t: Similarity, box: PBox): PBox {
    return boxOfPoints([apply(t, [box.x0, box.y0]), apply(t, [box.x1, box.y1])]);
}

/**
 * Labels a group with graphty's words for it, wherever the program put them: inside the box or
 * just outside it (Cytoscape.js draws a compound's label above its box), and even where a node
 * drawn later covers them (Cytoscape desktop paints its nodes in an order of its own, which the
 * file does not give: two loads of one file paint in different orders).
 * @param g - the group, labeled in place
 * @param want - graphty's label for it
 * @param free - the free primitives
 * @param take - marks a primitive used
 */
function labelLike(g: PGroup, want: string, free: readonly Prim[], take: (p: Prim) => Prim): void {
    const find = (line: string): Prim | undefined =>
        free
            .filter(
                (p) =>
                    p.text !== null &&
                    norm(p.text.content) === line &&
                    inside([cx(p.box), cy(p.box)], g.box, 2 * bh(p.box)),
            )
            .sort((a, b) => a.box.y0 - b.box.y0 || a.index - b.index)[0];
    // the words as one text, else line by line
    const whole = find(norm(want));
    const picked =
        whole === undefined
            ? want
                  .split("\n")
                  .map(norm)
                  .filter((line) => line !== "")
                  .flatMap((line) => {
                      const hit = find(line);
                      return hit === undefined ? [] : [take(hit)];
                  })
            : [take(whole)];
    g.label = mergeTexts(picked.flatMap((p) => (p.text ? [p.text] : [])));
}

/**
 * Labels a group graphty draws no group over with the first words inside its box that sit in no
 * node.
 * @param g - the group, labeled in place
 * @param free - the free primitives
 * @param nodeList - the oracle's nodes
 * @param take - marks a primitive used
 */
function labelUnpaired(g: PGroup, free: readonly Prim[], nodeList: readonly PNode[], take: (p: Prim) => Prim): void {
    const hit = free
        .filter((p) => p.text !== null && inside([cx(p.box), cy(p.box)], g.box))
        .filter((p) => !nodeList.some((n) => inside([cx(p.box), cy(p.box)], boxOfNode(n))))
        .sort((a, b) => a.box.y0 - b.box.y0 || a.index - b.index)[0];
    if (hit?.text) {
        take(hit);
        g.label = hit.text;
    }
}

/**
 * A first graphty-to-oracle similarity: from nodes the markup already named, else from label
 * text both sides draw once, else from the drawings' extents.
 */
/** A first graphty-to-oracle frame, and the label anchors it came from. */
interface Seed {
    t: Similarity;
    pairs: number;
    source: "nodes" | "labels" | "texts" | "extent";
    /** Root mean square residual of the pairs it was fitted on, in oracle pixels. */
    rms: number;
    /** Guide node id to the oracle text drawing its (unique) label. */
    anchors: Map<string, Prim>;
}

function seedTransform(
    guide: PScene,
    named: ReadonlyMap<string, PNode>,
    free: readonly Prim[],
    width: number,
    height: number,
    withTexts = false,
): Seed | null {
    const byId = guide.nodes.filter((n) => named.has(n.id));
    if (byId.length >= 3) {
        const t = fitSimilarity(
            byId.map((n): Pt => [n.cx, n.cy]),
            byId.map((n): Pt => {
                const o = named.get(n.id);
                return [o?.cx ?? 0, o?.cy ?? 0];
            }),
        );
        if (t !== null) {
            return { t, pairs: byId.length, source: "nodes", rms: Math.sqrt(t.sse / byId.length), anchors: new Map() };
        }
    }
    const count = <T>(xs: readonly T[], key: (x: T) => string): Map<string, T[]> => {
        const m = new Map<string, T[]>();
        for (const x of xs) {
            m.set(key(x), [...(m.get(key(x)) ?? []), x]);
        }
        return m;
    };
    const oracleTexts = count(stackedTexts(free.filter((p) => p.text !== null)), (p) => norm(p.text?.content ?? ""));
    const labelled = guide.nodes.filter((n) => n.label !== null && n.label.content !== "");
    const pairs: { from: Pt; to: Pt }[] = [];
    const anchors = new Map<string, Prim>();
    // a label's first line, then all its lines as one: the program may wrap it elsewhere (its stacked lines are
    // joined too)
    for (const key of [
        (n: PNode): string => norm((n.label?.content ?? "").split("\n")[0]),
        (n: PNode): string => norm((n.label?.content ?? "").replace(/\n/g, " ")),
    ]) {
        const guideTexts = count(labelled, key);
        for (const [text, gs] of [...guideTexts].sort(([a], [b]) => compareIds(a, b))) {
            const os = oracleTexts.get(text);
            if (gs.length === 1 && os?.length === 1 && !anchors.has(gs[0].id)) {
                pairs.push({ from: [gs[0].cx, gs[0].cy], to: [cx(os[0].box), cy(os[0].box)] });
                anchors.set(gs[0].id, os[0]);
            }
        }
    }
    // asked for: the free texts both draw too (a label-only node's words, a specimen sheet's captions), middle onto
    // middle, so a few labels that frame the drawing badly (three in one row) are weighed against the captions'
    const labelPairs = pairs.length;
    const freeTexts = count(withTexts ? guide.texts.filter((t) => norm(t.content) !== "") : [], (t) => norm(t.content));
    for (const [text, gs] of [...freeTexts].sort(([a], [b]) => compareIds(a, b))) {
        const os = oracleTexts.get(text);
        if (gs.length === 1 && os?.length === 1) {
            pairs.push({
                from: [(gs[0].box.x0 + gs[0].box.x1) / 2, (gs[0].box.y0 + gs[0].box.y1) / 2],
                to: [cx(os[0].box), cy(os[0].box)],
            });
        }
    }
    if (pairs.length >= 3) {
        const t = fitSimilarity(
            pairs.map((p) => p.from),
            pairs.map((p) => p.to),
        );
        if (t !== null) {
            return {
                t,
                pairs: pairs.length,
                source: pairs.length > labelPairs ? "texts" : "labels",
                rms: Math.sqrt(t.sse / pairs.length),
                anchors,
            };
        }
    }
    // the extents: graphty's node box onto the oracle's ink box, same scale both ways
    const ink = free.filter((p) => area(p.box) < 0.9 * width * height);
    if (ink.length === 0 || guide.nodes.length === 0) {
        return null;
    }
    const o = union(ink.map((p) => p.box));
    const g = union(
        guide.nodes.map((n) => ({ x0: n.cx - n.w / 2, y0: n.cy - n.h / 2, x1: n.cx + n.w / 2, y1: n.cy + n.h / 2 })),
    );
    const scale = Math.min(bw(o) / Math.max(1e-9, bw(g)), bh(o) / Math.max(1e-9, bh(g)));
    return {
        t: { scale, rotation: 0, reflect: false, tx: cx(o) - scale * cx(g), ty: cy(o) - scale * cy(g), sse: 0 },
        pairs: 0,
        source: "extent",
        rms: Number.POSITIVE_INFINITY,
        anchors,
    };
}

/**
 * A seed, unless it relates only the extents of two layouts each program made its own way: those pair bodies by chance.
 * @param seed - the seed
 * @param ownLayout - graphty laid every node out itself
 * @returns the seed, or null
 */
const unlessChance = (seed: Seed | null, ownLayout: boolean): Seed | null =>
    ownLayout && seed?.source === "extent" ? null : seed;

/** Two node ids as one key, either way round. */
const unorderedPair = (a: string, b: string): string => (a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`);

/**
 * The words of the edge labels drawn between each pair of nodes, each with how many edges there carry them.
 * @param edges - the edges
 * @returns by unordered pair, the count of each label's words
 */
function wordsByPair(edges: readonly PEdge[]): Map<string, Map<string, number>> {
    const out = new Map<string, Map<string, number>>();
    for (const e of edges) {
        const words = norm(e.label?.content ?? "");
        if (words === "") {
            continue;
        }
        const k = unorderedPair(e.source, e.target);
        const counts = out.get(k) ?? new Map<string, number>();
        counts.set(words, (counts.get(words) ?? 0) + 1);
        out.set(k, counts);
    }
    return out;
}

/**
 * The words of every line of the labels graphty draws on the edges of one node.
 * @param guide - graphty's scene
 * @param node - the node's id
 * @returns the lines, each normalized
 */
function endWordsAt(guide: PScene, node: string): Set<string> {
    return new Set(
        guide.edges
            .filter((e) => e.source === node || e.target === node)
            .flatMap((e) => (e.label?.content ?? "").split("\n").map(norm))
            .filter((line) => line !== ""),
    );
}

/** The most lines {@link stackedTexts} stacks into one text. */
const MAX_STACKED_LINES = 16;

/** The lines each stacked run of {@link stackedTexts} is made of. */
const runParts = new WeakMap<Prim, Prim[]>();

/**
 * The texts, and each run of two to {@link MAX_STACKED_LINES} lines stacked one under another as one text: a program
 * that wraps a long label (Cytoscape at its label width) draws it as one `<text>` per line, where graphty's label is
 * one line, or lines broken at other words (cx2-ndex-90f78bcd 304542: Cytoscape desktop's six lines, read as their
 * first two alone while runs stopped at four, put the label above its node where both programs center it).
 * @param texts - the text primitives
 * @returns the texts, then the stacked runs (each the first line's primitive with the run's words and box)
 */
export function stackedTexts(texts: readonly Prim[]): Prim[] {
    const below = (p: Prim): Prim | undefined => {
        const a = p.text;
        return a === null
            ? undefined
            : texts.find((q) => {
                  const b = q.text;
                  const dy = b === null ? 0 : b.y - a.y;
                  return (
                      b !== null &&
                      // one under another: the same anchor, or (each line centered on its own) the same middle, or
                      // (lines flush right, vis-network's font.align right) the same right edge
                      (Math.abs(b.x - a.x) <= 0.5 * a.sizePx ||
                          Math.abs(cx(q.box) - cx(p.box)) <= a.sizePx ||
                          Math.abs(q.box.x1 - p.box.x1) <= 0.5 * a.sizePx) &&
                      Math.abs(b.sizePx - a.sizePx) <= 0.1 * a.sizePx &&
                      dy > 0.5 * a.sizePx &&
                      dy <= 1.6 * a.sizePx
                  );
              });
    };
    const runs: Prim[] = [];
    for (const first of texts) {
        let run = [first];
        for (let next = below(first); next !== undefined && run.length < MAX_STACKED_LINES; next = below(next)) {
            run = [...run, next];
            const stacked: Prim = {
                ...first,
                box: union(run.map((q) => q.box)),
                text: {
                    ...(first.text as PText),
                    content: run.map((q) => q.text?.content ?? "").join(" "),
                    // the words' box is every line's, not the first line's: a label is placed by its whole box
                    box: union(run.map((q) => q.text?.box ?? q.box)),
                    lines: run.flatMap((q) => q.text?.lines ?? [q.box]),
                },
            };
            runParts.set(stacked, run);
            runs.push(stacked);
        }
    }
    return [...texts, ...runs, ...besideTexts(texts)];
}

/**
 * How far apart, in font sizes, two words side by side may stand to be read as one line graphty draws: the words
 * graphty sets on one line may stand a little wider in the program's drawing (a chart's category names under narrower
 * bars, xgmml-specimen-images-charts-p7 bar-axis-label-font-size-10, 0.61 of a font size where graphty's are 0.5).
 * Only for a line graphty draws as one: everywhere else a run is half a font size apart at most, as {@link joinRuns}
 * reads it.
 */
const WANTED_LINE_GAP = 1;

/**
 * Each run of two to eight texts side by side on one line as one text: a program that draws a label's font changes
 * as texts of their own (vis-network's multi-font blocks, "<b>B</b> <i>I</i>" as "B" and "I") draws one line where
 * graphty's label is one text. A run is each next text on the line, starting where the one before it ends (within
 * `gap` font sizes) and never across a text between them, as {@link joinRuns} joins a node's lines; the
 * words are joined with a space where the texts are apart by more than a sixth of the font size.
 * @param texts - the text primitives
 * @param gap - how far apart, in font sizes, two texts of a run may stand
 * @returns the runs (each the first text's primitive with the run's words and box)
 */
function besideTexts(texts: readonly Prim[], gap = 0.5): Prim[] {
    const size = (p: Prim): number => Math.max(p.text?.sizePx ?? 1, 1);
    // turned words are no line of text (a chart's slanted category names), on either side
    const level = texts.filter((q) => q.text?.rotation === 0);
    const beside = (p: Prim): Prim | undefined => {
        if (p.text?.rotation !== 0) {
            return undefined;
        }
        // the next word on the line, never one across a word drawn between them (as joinRuns reads a node's lines)
        const next = level
            .filter(
                (q) =>
                    q !== p &&
                    runsOnLine(p.box, q.box) &&
                    (q.box.x0 > p.box.x0 || (q.box.x0 === p.box.x0 && q.index > p.index)),
            )
            .sort((a, b) => a.box.x0 - b.box.x0 || a.index - b.index)[0];
        return next !== undefined && next.box.x0 - p.box.x1 >= -0.2 * size(p) && next.box.x0 - p.box.x1 <= gap * size(p)
            ? next
            : undefined;
    };
    const runs: Prim[] = [];
    for (const first of texts) {
        let run = [first];
        let content = first.text?.content ?? "";
        for (let next = beside(first); next !== undefined && run.length < 8 && !run.includes(next);) {
            const last = run[run.length - 1];
            // a blank a text keeps at its side (SVG's " x", whose box starts at its blank) is a space too
            const apart =
                next.box.x0 - last.box.x1 > size(last) / 6 ||
                last.text?.blank?.after === true ||
                next.text?.blank?.before === true;
            content = `${content}${apart ? " " : ""}${next.text?.content ?? ""}`;
            run = [...run, next];
            const box = union(run.map((q) => q.box));
            const joined: Prim = {
                ...first,
                box,
                text: {
                    ...(first.text as PText),
                    content,
                    box: union(run.map((q) => q.text?.box ?? q.box)),
                    lines: [union(run.map((q) => q.text?.box ?? q.box))],
                },
            };
            runParts.set(joined, run);
            runs.push(joined);
            next = beside(next);
        }
    }
    return runs;
}

/** Where a guide node should be in the oracle's frame, how big, and how far its body may sit from there (in sizes). */
/**
 * graphty's groups that are containers: drawn, holding two or more nodes, and at least twice the
 * area of the largest of them. A node that merely covers its neighbors in a dense drawing holds
 * them too, but is no box drawn around them.
 * @param guide - graphty's drawing
 * @returns the groups
 */
function containerGroups(guide: PScene): PGroup[] {
    const byId = new Map(guide.nodes.map((n) => [n.id, n]));
    return guide.groups.filter((g) => {
        const largest = Math.max(0, ...g.members.map((id) => (byId.get(id)?.w ?? 0) * (byId.get(id)?.h ?? 0)));
        return g.members.length >= 2 && (g.fill !== null || g.stroke !== null) && area(g.box) >= 2 * largest;
    });
}

/** The id prefix of a group's claim in {@link matchBodies}, which no node id starts with. */
const GROUP_CLAIM = "\u0000group:";

type Predict = (n: PNode) => { x: number; y: number; s: number; reach: number } | null;

/** Predictions through a similarity: graphty's center and size carried into the oracle's frame. */
const through =
    (t: Similarity): Predict =>
    (n) => {
        const [x, y] = apply(t, [n.cx, n.cy]);
        return { x, y, s: t.scale * guideSize(n), reach: 0.75 };
    };

/**
 * Each guide node's body among the free closed shapes: the closest of a matching size to where
 * the node lands in the oracle's frame, plus the shapes drawn on the same spot at the same size
 * (a fill and its outline drawn as two primitives).
 */
/**
 * How much of a body a shape drawn on its spot covers to be its twin (`matchBodies`): a fill and its outline cover
 * nearly all of each other, a drop shadow a few pixels off most; two boxes stacked one under the other hardly any.
 */
const TWIN_OVERLAP = 0.25;

/** What a box drawn tight round a label adds to its cost as a node's body (`matchBodies`). */
const LABEL_BACKGROUND_COST = 0.5;

/**
 * What a picture adds to its cost as a node's body (`matchBodies`): a shape on the same spot is the body and the
 * picture is drawn over it (Cytoscape.js's background image over its disc, cytoscapejs-specimen-images-charts); a
 * picture with no shape under it is still the body (yEd's SVG node).
 */
const PICTURE_BODY_COST = 0.05;

/**
 * Nodes graphty places this close in the oracle's frame, in oracle pixels, are on one spot (`matchBodies`): a quarter
 * pixel moves no pixel's center, so which of them is nearer a shape drawn there is noise of the fit, not the drawing.
 */
const COINCIDENT_PX = 0.25;

/**
 * Two shapes drawn alike: of one kind and size, and painted alike. Two such shapes on one spot are two nodes
 * (json-cyjs-tokyo's same-name stations, two 2.8 px discs on one spot), never a node's body and its outline or an
 * overlay over it (Cytoscape.js's background-blacken), which are painted differently.
 */
const drawnAlike = (a: Prim, b: Prim): boolean =>
    a.kind === b.kind &&
    Math.abs(bw(a.box) - bw(b.box)) <= 0.05 * Math.max(bw(a.box), bw(b.box)) &&
    Math.abs(bh(a.box) - bh(b.box)) <= 0.05 * Math.max(bh(a.box), bh(b.box)) &&
    a.fill?.color === b.fill?.color &&
    a.fill?.opacity === b.fill?.opacity &&
    a.stroke?.color === b.stroke?.color &&
    a.stroke?.opacity === b.stroke?.opacity &&
    a.stroke?.width === b.stroke?.width;

/** Two shapes filled in one paint and outlined alike, whatever their sizes: two bodies, never a body and its outline. */
const filledAlike = (a: Prim, b: Prim): boolean =>
    a.kind === b.kind &&
    a.fill !== null &&
    a.fill.color === b.fill?.color &&
    a.fill.opacity === b.fill.opacity &&
    a.stroke?.color === b.stroke?.color &&
    a.stroke?.width === b.stroke?.width;

/**
 * Of the shapes drawn alike on one spot as a node's body (each within the other's box but for half a pixel), the one
 * drawn last: the one a reader sees, the others under it all but hidden (cx2-wp1449-tlr's IFNA2, drawn twice 0.22 px
 * apart, the top one with its label). The ones under it are left for a node that lands on them only, not for a node
 * beside them (json-cyjs-tokyo: four stations' discs on one spot drew Shibuya's other stations off their own).
 * @param body - the shape the node matched best
 * @param free - the shapes still free for the node
 * @returns the body
 */
function topAlike(body: Prim, free: readonly Prim[]): Prim {
    return free.reduce((top, q) => (q.index > top.index && onOneSpot(q, body) && paintsOver(q, top) ? q : top), body);
}

/** Two shapes drawn alike, each within the other's box but for half a pixel: one hides the other. */
const onOneSpot = (a: Prim, b: Prim): boolean =>
    drawnAlike(a, b) && boxWithin(a.box, b.box, INSIDE_SLACK) && boxWithin(b.box, a.box, INSIDE_SLACK);

/**
 * Whether a shape's outline holds every point of another's, within half a pixel: it paints over all of it. Lines a
 * node draws inside its own outline in the outline's paint, as one path in the outline's box, hold none of its corners
 * (yEd Live's internal storage: its two inner lines drawn after the box, in the box's fill and stroke).
 * @param top - the shape drawn over
 * @param under - the shape it may hide
 * @returns true when it hides all of it
 */
const paintsOver = (top: Prim, under: Prim): boolean =>
    under.points.every((q) => inPolygon(q, top.points) || toOutline(q, top.points) <= INSIDE_SLACK);

/**
 * Whether a shape drawn alike on a body's spot is the body's own lines: inside the body's outline, without painting
 * over it (yEd Live's internal storage).
 * @param q - the shape
 * @param body - the node's body
 * @returns true for the body's own lines
 */
const ownLinesOf = (q: Prim, body: Prim): boolean => onOneSpot(q, body) && paintsOver(body, q) && !paintsOver(q, body);

/**
 * Where each node is matched from: graphty's prediction, except that nodes predicted on one spot (`COINCIDENT_PX`)
 * all take the spot of the first of them by id, so their costs to each shape there tie exactly and their ids decide
 * which takes which shape (json-cyjs-tokyo: same-name stations 0.004 px apart were paired by noise, #5506).
 * @param guideNodes - graphty's nodes
 * @param predict - where each lands in the oracle's frame
 * @returns each node's prediction, by node
 */
function spotsOf(guideNodes: readonly PNode[], predict: Predict): Map<PNode, NonNullable<ReturnType<Predict>>> {
    const out = new Map<PNode, NonNullable<ReturnType<Predict>>>();
    const byId = guideNodes.flatMap((n) => {
        const at = predict(n);
        return at === null ? [] : [{ n, at }];
    });
    byId.sort((a, b) => compareIds(a.n.id, b.n.id));
    // in buckets of a pixel, so each node is compared with its neighbors only
    const bucket = new Map<string, { x: number; y: number }[]>();
    const key = (x: number, y: number): string => `${String(Math.floor(x))},${String(Math.floor(y))}`;
    for (const { n, at } of byId) {
        let lead: { x: number; y: number } | undefined;
        for (let dx = -1; dx <= 1 && lead === undefined; dx++) {
            for (let dy = -1; dy <= 1 && lead === undefined; dy++) {
                lead = bucket
                    .get(key(at.x + dx, at.y + dy))
                    ?.find((q) => Math.hypot(q.x - at.x, q.y - at.y) <= COINCIDENT_PX);
            }
        }
        if (lead === undefined) {
            lead = { x: at.x, y: at.y };
            const k = key(at.x, at.y);
            bucket.set(k, [...(bucket.get(k) ?? []), lead]);
        }
        out.set(n, { ...at, x: lead.x, y: lead.y });
    }
    return out;
}

function matchBodies(
    guideNodes: readonly PNode[],
    free: readonly Prim[],
    predict: Predict,
    guideGroups: readonly PGroup[] = [],
    predictGroup: Predict = predict,
): Map<string, Prim[]> {
    // A closed outline of no size that is stroked is a dot as wide as its stroke: Cytoscape desktop draws a node no
    // larger than its border so, its outline inset to nothing (WikiPathways' anchors, 1 x 1 with a border of 1); the
    // body of a node of size 0. A line of no height (a table's divider) is not a body.
    const dot = (p: Prim): boolean =>
        p.kind === "shape" && area(p.box) === 0 && (p.stroke?.width ?? 0) > 0 && Math.max(bw(p.box), bh(p.box)) < 1;
    const shapes = free.filter((p) => ((p.kind === "shape" || p.kind === "image") && area(p.box) > 0) || dot(p));
    // a fill its clip cuts is matched as the whole shape it was drawn as, each piece the node's (yEd's entity header)
    const whole = (p: Prim): PBox => p.uncut ?? p.box;
    const extent = (p: Prim): number => Math.max(bw(whole(p)), bh(whole(p))) + (dot(p) ? (p.stroke?.width ?? 0) : 0);
    // A box drawn tight round a label is its background (Cytoscape's NODE_LABEL_BACKGROUND), a poorer body than any
    // shape near the node; still the body where nothing else is drawn there (vis-network's box fits its label).
    // a turned label's box is measured in the label's frame: turned, its bounds no longer hold the words' (cx2-syn-mappings'
    // M07 box, inside its words' bounds, was taken for the node's body over its parallelogram)
    const texts = free.filter((p) => p.text !== null);
    const turnedLabels = texts.flatMap((p) => (p.text !== null && p.text.rotation % 90 !== 0 ? [p.text] : []));
    const backsALabel = (p: Prim): boolean =>
        p.fill !== null &&
        (texts.some(
            (t) =>
                t.box.x0 >= p.box.x0 - 1 &&
                t.box.y0 >= p.box.y0 - 1 &&
                t.box.x1 <= p.box.x1 + 1 &&
                t.box.y1 <= p.box.y1 + 1 &&
                area(p.box) <= 2.5 * area(t.box),
        ) ||
            turnedLabels.some((t) => backsTurnedLabel(p, t)));
    const cand: { cost: number; id: string; p: Prim }[] = [];
    // graphty's container groups claim their own boxes first, so a box drawn around a few nodes is
    // not taken for the body of one of them; a group claims only a shape over its box, and what it claims stays free
    // for the group boxes found by geometry
    for (const g of guideGroups) {
        const w = bw(g.box);
        const h = bh(g.box);
        const n: PNode = {
            id: `${GROUP_CLAIM}${g.id}`,
            cx: g.box.x0 + w / 2,
            cy: g.box.y0 + h / 2,
            w,
            h,
            shape: null,
            fill: null,
            stroke: null,
            label: null,
        };
        const at = predictGroup(n);
        if (at === null) {
            continue;
        }
        const k = at.s / Math.max(w, h, 1e-9);
        const box = { x0: at.x - (k * w) / 2, y0: at.y - (k * h) / 2, x1: at.x + (k * w) / 2, y1: at.y + (k * h) / 2 };
        for (const p of shapes) {
            const v = boxIoU(box, p.box);
            // before any node: a group's box over a flat node is about as wide as the node, and would be taken for
            // the node's outline
            if (v >= 0.5) {
                cand.push({ cost: -v, id: n.id, p });
            }
        }
    }
    const spots = spotsOf(guideNodes, predict);
    const spotOf = new Map([...spots].map(([n, at]): [string, Pt] => [n.id, [at.x, at.y]]));
    // where each node lands, at its own width and height
    const landing = new Map(
        [...spots].map(([n, at]): [string, PBox] => {
            const k = at.s / Math.max(n.w, n.h, 1e-9);
            const [w, h] = [(k * n.w) / 2, (k * n.h) / 2];
            return [n.id, { x0: at.x - w, y0: at.y - h, x1: at.x + w, y1: at.y + h }];
        }),
    );
    for (const [n, at] of spots) {
        const { x: px, y: py, s, reach } = at;
        for (const p of shapes) {
            const d = Math.hypot(cx(whole(p)) - px, cy(whole(p)) - py);
            const size = extent(p);
            if (d > Math.max(s, 8) * reach) {
                continue;
            }
            cand.push({
                cost:
                    d / Math.max(s, 4) +
                    0.5 * Math.abs(Math.log((size + 1) / (s + 1))) +
                    (backsALabel(p) ? LABEL_BACKGROUND_COST : 0) +
                    (p.kind === "image" ? PICTURE_BODY_COST : 0),
                id: n.id,
                p,
            });
        }
    }
    cand.sort((a, b) => a.cost - b.cost || compareIds(a.id, b.id) || a.p.index - b.p.index);
    // the shape each node finds best: another node's best shape is that node's body, never this one's twin
    // (json-cyjs-tokyo: two stations' 2.8 px discs 0.9 px apart are two nodes)
    const bestOf = new Map<string, number>();
    for (const c of cand) {
        if (!c.id.startsWith(GROUP_CLAIM) && !bestOf.has(c.id)) {
            bestOf.set(c.id, c.p.index);
        }
    }
    const bodyOf = new Map([...bestOf].map(([id, index]) => [index, id]));
    const out = new Map<string, Prim[]>();
    const tableRows = new Map<string, ReadonlySet<Prim>>();
    tableRowsOf.set(out, tableRows);
    const taken = new Set<number>();
    // the shapes a body hides on its spot: only a node that lands on one takes it, not one beside it
    const hidden = new Set<number>();
    const landsOn = (id: string, p: Prim): boolean => {
        const at = spotOf.get(id);
        return at !== undefined && inside(at, p.box);
    };
    for (const c of cand) {
        if (out.has(c.id) || taken.has(c.p.index) || (hidden.has(c.p.index) && !landsOn(c.id, c.p))) {
            continue;
        }
        // of shapes drawn alike on one spot, the one drawn last is the one a reader sees, and the node's
        const body = c.id.startsWith(GROUP_CLAIM)
            ? c.p
            : topAlike(
                  c.p,
                  shapes.filter((q) => !taken.has(q.index) && (bodyOf.get(q.index) ?? c.id) === c.id),
              );
        taken.add(body.index);
        for (const q of shapes) {
            if (
                !c.id.startsWith(GROUP_CLAIM) &&
                q !== body &&
                !taken.has(q.index) &&
                onOneSpot(q, body) &&
                !ownLinesOf(q, body)
            ) {
                hidden.add(q.index);
            }
        }
        const size = extent(body);
        // of the body's width AND its height: a node drawn on the middle of a group box as wide as
        // it but three times as tall is another element, not the body's own outline
        const near = (a: number, b: number): boolean => a / Math.max(b, 1e-9) > 0.8 && a / Math.max(b, 1e-9) < 1.25;
        // and an outline painted as a fill round the body, however far its spikes reach
        const around = (q: Prim): boolean =>
            q.tag === PAINTED_OUTLINE &&
            bw(q.box) >= 0.8 * bw(body.box) &&
            bh(q.box) >= 0.8 * bh(body.box) &&
            Math.max(bw(q.box), bh(q.box)) <= 3 * size;
        const twins = shapes
            .filter(
                (q) =>
                    !taken.has(q.index) &&
                    (c.id.startsWith(GROUP_CLAIM) || (bodyOf.get(q.index) ?? c.id) === c.id) &&
                    // a second shape drawn like the body is another node's, a missing one's too (#4264); so is one filled
                    // in the body's own paint at another size off its middle, which no outline is (json-cyjs-perf: n571's
                    // disc drawn over n570's, a fifth wider and 5.6 px off, was read as n570's outline, and n570's lines
                    // as another node's, #5196); one on its middle is the node's own (yEd's double ellipse)
                    (!drawnAlike(q, body) || ownLinesOf(q, body)) &&
                    !(
                        filledAlike(q, body) &&
                        Math.hypot(cx(whole(q)) - cx(whole(body)), cy(whole(q)) - cy(whole(body))) > 0.05 * size + 0.5
                    ) &&
                    Math.hypot(cx(whole(q)) - cx(whole(body)), cy(whole(q)) - cy(whole(body))) <= 0.2 * size + 0.5 &&
                    // and over it, not beside it: two flat boxes stacked a little under their height apart are two nodes,
                    // however short that is of their width (cx2-wp1449-tlr: two 45.7 x 10.5 labels 9.6 px apart)
                    (dot(body) || around(q) || boxIoU(whole(q), whole(body)) >= TWIN_OVERLAP) &&
                    ((near(bw(whole(q)) + 1, bw(whole(body)) + 1) && near(bh(whole(q)) + 1, bh(whole(body)) + 1)) ||
                        around(q)) &&
                    // a group's twin is drawn over its box, not a flat node inside it of about its width
                    (!c.id.startsWith(GROUP_CLAIM) || boxIoU(q.box, body.box) >= 0.6) &&
                    // a box drawn behind a turned label, which the body is not, is the label's background
                    !turnedLabels.some((t) => backsTurnedLabel(q, t) && !backsTurnedLabel(body, t)),
            )
            // of outlines drawn alike, the one drawn next to the body: another is a twin node's on the same spot
            // (#4264); outlines painted differently (a double border's two lines) are all the body's
            .sort((a, b) => Math.abs(a.index - body.index) - Math.abs(b.index - body.index) || b.index - a.index)
            .filter((q, i, all) => !all.slice(0, i).some((t) => drawnAlike(t, q)));
        // a dot's fill, drawn as its own outline of no size under the stroke, is the same dot
        const fills = dot(body)
            ? free.filter(
                  (q) =>
                      q.kind === "shape" &&
                      !taken.has(q.index) &&
                      area(q.box) === 0 &&
                      Math.hypot(cx(q.box) - cx(body.box), cy(q.box) - cy(body.box)) <= 0.5,
              )
            : [];
        const landed = landing.get(c.id);
        const rows =
            landed === undefined || c.id.startsWith(GROUP_CLAIM)
                ? []
                : tableOf(
                      [body, ...twins],
                      stackedRows(
                          [body, ...twins],
                          shapes.filter(
                              (q) =>
                                  !taken.has(q.index) &&
                                  !twins.includes(q) &&
                                  (bodyOf.get(q.index) ?? c.id) === c.id &&
                                  // where graphty lands it, give or take the fit's play
                                  boxWithin(q.box, landed, 0.1 * Math.max(bw(landed), bh(landed))),
                          ),
                      ),
                      landed,
                  );
        if (rows.length > 0) {
            tableRows.set(c.id, new Set(rows));
        }
        [...twins, ...fills, ...rows].forEach((q) => taken.add(q.index));
        out.set(c.id, [body, ...twins, ...fills, ...rows]);
    }
    for (const id of out.keys()) {
        if (id.startsWith(GROUP_CLAIM)) {
            out.delete(id);
        }
    }
    return out;
}

/**
 * A raster oracle's own account of its drawing (`drawn` in its metadata): each node it drew and, where the record
 * has them, each edge, with the paint the program itself parsed from the display color (`fill`, `#rrggbb`, and
 * `alpha`, which it blends with) and an edge's width in the raster's pixels.
 */
export interface RasterDrawing {
    nodes: {
        id: string;
        x: number;
        y: number;
        r: number;
        label: string | null;
        /** The px tall the program drew the label (sigma's labelSize), where the record says. */
        labelSize?: number;
        fill?: string | null;
        alpha?: number | null;
    }[];
    edges?: {
        id: string;
        source: string;
        target: string;
        fill?: string | null;
        alpha?: number | null;
        width?: number;
        label?: string | null;
    }[];
}

/** How tall a raster oracle draws a label's line where its record does not say: sigma's default `labelSize`. */
const RASTER_LABEL_PX = 14;

/** A label the raster oracle names but does not place: only its words are judged (`labelGeometry: false`). */
const wordsAt = (content: string, x: number, y: number): PText => ({
    content,
    x,
    y,
    box: { x0: x, y0: y, x1: x, y1: y },
    sizePx: 0,
    family: "",
    weight: 400,
    style: "normal",
    anchor: "start",
    rotation: 0,
    color: "#000000",
    opacity: 1,
});

/**
 * A node's label as a raster oracle draws it, which its record names but does not place: a line as tall as the record
 * says the program drew it (sigma's labelSize; then its size is judged, #10932), else as sigma's default `labelSize`
 * and of no judged size, where the label starts, beside the disc (sigma's drawDiscNodeLabel: x + size + 3), its length
 * unknown. Where the words are matters when the node is not drawn and its label is a free text (a node painted over,
 * json-graphology-synth n13, n41 and n53, whose labels start right of where the nodes are).
 * @param content - the words
 * @param n - the node as the program recorded it
 * @param n.x - its center's x
 * @param n.y - its center's y
 * @param n.r - its radius
 * @param n.labelSize - the px tall the program drew its label, where its record says
 * @returns the label
 */
function nodeLabelAt(content: string, n: { x: number; y: number; r: number; labelSize?: number }): PText {
    const at = wordsAt(content, n.x + Math.max(0, n.r) + 3, n.y);
    const recorded = typeof n.labelSize === "number" && n.labelSize > 0 ? n.labelSize : null;
    const tall = recorded ?? RASTER_LABEL_PX;
    return { ...at, sizePx: recorded ?? 0, box: { ...at.box, y0: n.y - tall / 2, y1: n.y + tall / 2 } };
}

/**
 * The rows that make a node's body a table: all of them, where the table they make with the body is the node's height
 * where graphty lands it (within a tenth) and nearer it than the body alone; else none, so that a box drawn under or
 * over a node (a label's, an annotation's) stays a box of its own.
 * @param body - the node's body and its twins
 * @param rows - the rows stacked on the body (`stackedRows`)
 * @param landed - where graphty lands the node, in the oracle's frame
 * @returns the rows, or none
 */
function tableOf(body: readonly Prim[], rows: readonly Prim[], landed: PBox): Prim[] {
    if (rows.length === 0) {
        return [];
    }
    const want = bh(landed);
    const table = Math.abs(bh(union([...body, ...rows].map((p) => p.box))) - want);
    const alone = Math.abs(bh(union(body.map((p) => p.box))) - want);
    return table <= 0.1 * want && table < alone ? [...rows] : [];
}

/**
 * The rows of a table drawn round a node's body: rectangles as wide as the body, each in line with it (its left and
 * right edges within a pixel), touching it or a row already taken and reaching a pixel or more past them, up or down.
 * yEd's table node is drawn as a header row over its rows, one box each, and the node is all of them (#5347:
 * yed-graphml-specimen-groups-p2's table-lane-style-rows, drawn as a header and two rows, was read as one row). A shape
 * drawn over the body on its spot reaches past it by no pixel, so it is no row: a twin, or another node's.
 * @param body - the node's body and its twins
 * @param free - the shapes free for the node, inside where it lands
 * @returns the rows, in the order they were reached
 */
function stackedRows(body: readonly Prim[], free: readonly Prim[]): Prim[] {
    const [first] = body;
    if (first === undefined || first.kind !== "shape" || area(first.box) === 0 || shapeOf(first) !== "rect") {
        return [];
    }
    const inLine = (q: Prim): boolean =>
        q.kind === "shape" &&
        area(q.box) > 0 &&
        shapeOf(q) === "rect" &&
        Math.abs(q.box.x0 - first.box.x0) <= 1 &&
        Math.abs(q.box.x1 - first.box.x1) <= 1;
    const rows: Prim[] = [];
    let reach = union(body.map((p) => p.box));
    let left = free.filter(inLine);
    for (;;) {
        const touching = left.filter(
            (q) =>
                q.box.y0 <= reach.y1 + 0.5 &&
                q.box.y1 >= reach.y0 - 0.5 &&
                (q.box.y0 < reach.y0 - 1 || q.box.y1 > reach.y1 + 1),
        );
        if (touching.length === 0) {
            return rows;
        }
        rows.push(...touching);
        reach = union([reach, ...touching.map((q) => q.box)]);
        left = left.filter((q) => !touching.includes(q));
    }
}

/**
 * The most common color among the pixels of a disk: a node's fill read off a raster, robust to an
 * edge or a label crossing part of it.
 * @param pixels - RGBA bytes, row by row
 * @param width - the raster's width
 * @param height - the raster's height
 * @param x - the disk's center
 * @param y - the disk's center
 * @param r - its radius
 * @returns `#rrggbb`, or null when the disk holds no pixel
 */
export function diskColor(
    pixels: Uint8ClampedArray,
    width: number,
    height: number,
    x: number,
    y: number,
    r: number,
): string | null {
    const counts = new Map<string, number>();
    const step = Math.max(1, Math.floor(r / 6));
    for (let py = Math.ceil(y - r); py <= Math.floor(y + r); py += step) {
        for (let px = Math.ceil(x - r); px <= Math.floor(x + r); px += step) {
            if (px < 0 || py < 0 || px >= width || py >= height || (px - x) ** 2 + (py - y) ** 2 > r * r) {
                continue;
            }
            const i = (py * width + px) * 4;
            const hex = `#${[pixels[i], pixels[i + 1], pixels[i + 2]].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
            counts.set(hex, (counts.get(hex) ?? 0) + 1);
        }
    }
    return [...counts].sort((a, b) => b[1] - a[1] || compareIds(a[0], b[0]))[0]?.[0] ?? null;
}

/**
 * The scene of a raster oracle (the program has no vector output: sigma's WebGL drawing), from
 * the program's own account of where it drew each node and which labels it drew, with each fill the program's own
 * parse of its color where the record has one (else read off its pixels) and the background read off its pixels; a
 * node painted over by a later one is not in it. Labels carry their words only. Edges are read only from a record
 * that carries their paint.
 * @param drawing - the program's account
 * @param width - the raster's width
 * @param height - the raster's height
 * @param fillAt - the color the raster shows over a disk (`diskColor` over the PNG)
 * @returns the oracle scene
 */
export function rasterScene(
    drawing: RasterDrawing,
    width: number,
    height: number,
    fillAt: (x: number, y: number, r: number) => string | null,
): PScene {
    const colors = drawing.nodes.map((n) => fillAt(n.x, n.y, 0.5 * n.r));
    // The program draws its nodes in order, each over the ones before (sigma: the graph's order). A node whose disc
    // lies inside a later one's, which shows its color over the node, is painted over: by the rule graphty's side
    // counts a node an opaque node in front holds as not drawn. Where the program recorded its paint, the later node
    // covers it when that paint is opaque; else when the pixels show the same color over both (one see-through node
    // over another shows a blend of the two).
    const covers = (i: number, j: number): boolean => {
        const m = drawing.nodes[j];
        return typeof m.fill === "string" ? m.alpha === 1 : colors[i] !== null && colors[i] === colors[j];
    };
    const seen = drawing.nodes.filter((n, i) =>
        drawing.nodes.slice(i + 1).every((m, k) => {
            // the disc, not its box: one in a corner of a later disc's box shows there (json-graphology-synth n66)
            const inside = Math.hypot(m.x - n.x, m.y - n.y) + n.r <= m.r + 1;
            return !(inside && covers(i, i + 1 + k));
        }),
    );
    // The program's own paint where it recorded one: the pixels hold the color blended over the page (an alpha) or
    // another node's color (a node drawn over it), so they say what shows, not what the node was given. A node drawn
    // fully transparent shows nothing, as on graphty's side, unless its label is drawn.
    const shows = (n: RasterDrawing["nodes"][number]): boolean => n.alpha !== 0 || n.label !== null;
    const nodes = seen.filter(shows).map((n): PNode => {
        const color = typeof n.fill === "string" ? n.fill : colors[drawing.nodes.indexOf(n)];
        const opacity = typeof n.fill === "string" && typeof n.alpha === "number" ? n.alpha : 1;
        return {
            id: n.id,
            cx: n.x,
            cy: n.y,
            // a node of no size, or of a negative one (sigma: scaleSize of a negative size), is drawn as nothing
            w: Math.max(0, 2 * n.r),
            h: Math.max(0, 2 * n.r),
            shape: "ellipse",
            fill: color === null || n.r <= 0 ? null : { color, opacity, gradient: null },
            stroke: null,
            label: n.label === null ? null : nodeLabelAt(n.label, n),
        };
    });
    // A node painted over still has its label drawn, over every node (sigma draws its labels after its nodes), as a
    // free text it owns, as graphty's side keeps a hidden node's label (json-graphology-synth n13, under n12 and n14)
    const paintedOver = drawing.nodes
        .filter((n) => !seen.includes(n) && n.label !== null && n.label !== "")
        .map((n): PText => ({ ...nodeLabelAt(n.label ?? "", n), owner: n.id }));
    // Each edge the program recorded with its paint and width, a straight line between its nodes' centers (sigma.js
    // draws every edge type it reads as one); none drawn fully transparent. A record without them (an older oracle)
    // judges no edge, and then what graphty draws besides nodes cannot be told extra.
    const painted = drawing.nodes.some((n) => typeof n.fill === "string");
    const at = new Map(drawing.nodes.map((n) => [n.id, n]));
    const edges = (painted ? (drawing.edges ?? []) : [])
        .filter((e) => typeof e.fill === "string" && e.alpha !== 0 && at.has(e.source) && at.has(e.target))
        .map((e): PEdge => {
            const [s, t] = [at.get(e.source), at.get(e.target)] as [
                RasterDrawing["nodes"][number],
                RasterDrawing["nodes"][number],
            ];
            return {
                id: e.id,
                source: e.source,
                target: e.target,
                points: [
                    [s.x, s.y],
                    [t.x, t.y],
                ],
                stroke: {
                    color: e.fill as string,
                    opacity: typeof e.alpha === "number" ? e.alpha : 1,
                    width: e.width ?? Number.NaN,
                    dash: null,
                    dashClass: "solid",
                },
                arrows: [],
                label:
                    typeof e.label === "string" && e.label !== ""
                        ? wordsAt(e.label, (s.x + t.x) / 2, (s.y + t.y) / 2)
                        : null,
            };
        });
    return {
        side: "oracle",
        width,
        height,
        background: fillAt(0, 0, 0.5),
        nodes: nodes.sort((a, b) => compareIds(a.id, b.id)),
        edges: edges.sort((a, b) => compareIds(a.id, b.id)),
        groups: [],
        texts: paintedOver,
        strays: [],
        labelGeometry: false,
        nodesOnly: !painted,
    };
}

/** Half a pixel: how far a box may poke past another and still count as inside it (extract-scene's INSIDE_SLACK). */
const INSIDE_SLACK = 0.5;
/** The least fill opacity that hides what is behind it (extract-scene's OPAQUE). */
const OPAQUE = 0.99;

/**
 * Whether one box lies wholly inside another, within half a pixel.
 * @param inner - the box that may be inside
 * @param outer - the box that may hold it
 * @param slack - how far inner may poke past outer
 * @returns true when every side of inner is within outer
 */
export function boxWithin(inner: PBox, outer: PBox, slack = INSIDE_SLACK): boolean {
    return (
        inner.x0 >= outer.x0 - slack &&
        inner.x1 <= outer.x1 + slack &&
        inner.y0 >= outer.y0 - slack &&
        inner.y1 <= outer.y1 + slack
    );
}

/**
 * Whether a box lies wholly inside a node's shape: inside its ellipse for a round node (every corner of the box), else
 * inside its box, within the slack.
 * @param inner - the box that may be inside
 * @param outer - the node's box
 * @param ellipse - whether the node is round
 * @param slack - how far inner may poke past the node
 * @returns true when inner is inside the node
 */
export function withinShape(inner: PBox, outer: PBox, ellipse: boolean, slack = INSIDE_SLACK): boolean {
    if (!ellipse) {
        return boxWithin(inner, outer, slack);
    }
    const [mx, my] = [(outer.x0 + outer.x1) / 2, (outer.y0 + outer.y1) / 2];
    const [rx, ry] = [(outer.x1 - outer.x0) / 2 + slack, (outer.y1 - outer.y0) / 2 + slack];
    return [
        [inner.x0, inner.y0],
        [inner.x1, inner.y0],
        [inner.x0, inner.y1],
        [inner.x1, inner.y1],
    ].every(([x, y]) => ((x - mx) / rx) ** 2 + ((y - my) / ry) ** 2 <= 1);
}

/**
 * Whether a point is where a node is: within the node position tolerance of its center (a quarter of its smaller side,
 * at least a pixel and a half), as two nodes drawn one on the other are to a reader.
 * @param p - the point, a node's center
 * @param n - the node, by its center and size
 * @param n.x - its center's x
 * @param n.y - its center's y
 * @param n.w - its width
 * @param n.h - its height
 * @returns true when the point is on the node's center
 */
export function stackedOn(p: Pt, n: { x: number; y: number; w: number; h: number }): boolean {
    return Math.hypot(p[0] - n.x, p[1] - n.y) <= Math.max(0.25 * Math.min(n.w, n.h), 1.5);
}

/**
 * The oracle's edges with each end at a covered node moved to the node drawn over it, the one a reader sees the line
 * end at, as graphty's side reads one (`shownEnds` in drawn-primitives.ts). An edge between a node and the node over
 * it keeps its ends: it is no loop of the node in front.
 * @param scene - the oracle's scene
 * @param coverOf - each covered node stacked on its topmost cover, that cover
 * @returns the edges, those with no such end unchanged
 */
function edgesAtCovers(scene: PScene, coverOf: ReadonlyMap<PNode, PNode>): PEdge[] {
    const byId = new Map(scene.nodes.map((n) => [n.id, n]));
    const shownAt = (id: string): string => {
        let n = byId.get(id);
        const seen = new Set<PNode>();
        while (n !== undefined && coverOf.has(n) && !seen.has(n)) {
            seen.add(n);
            n = coverOf.get(n);
        }
        return n?.id ?? id;
    };
    return scene.edges.map((e) => {
        const [source, target] = [shownAt(e.source), shownAt(e.target)];
        const same = source === e.source && target === e.target;
        return same || (source === target && e.source !== e.target)
            ? e
            : { ...e, source, target, ownEnds: { source: e.source, target: e.target } };
    });
}

/**
 * The oracle's scene without what it draws wholly under a node, judged as graphty's side judges its own (`occluders`
 * in extract-scene.ts, `linelessCaps` in drawn-primitives.ts): a node, or a stray shape, is covered by an opaque node
 * drawn after it (later in the document) whose box, out to its outline's outer edge, holds its whole box (a stray's box
 * must lie inside a round node's ellipse). A covered
 * node's label is still drawn, as a free text it owns, as graphty's side keeps a hidden node's label. Gephi draws a
 * node at (nearly) the same place as a larger or earlier one under it (`gexf-cns-wos` n5, n23, n50, n100), which
 * graphty's scene marks hidden, and the arrowheads of edges whose nodes swallow their line under those nodes
 * (`gexf-sigma-ediaspora`). The half pixel a box may poke past is graphty's, taken into the oracle's pixels by the
 * ratio of the two drawings' sizes of the same nodes (`gexf-cns-wos` draws 1.36 oracle pixels to graphty's one).
 * An edge's end at a covered node stacked on the node over it moves there (`edgesAtCovers`).
 * @param scene - the oracle's scene
 * @param guide - graphty's scene, whose nodes' sizes give the scale; none takes the oracle's pixel as graphty's
 * @returns the scene without what is covered
 */
export function withoutCovered(scene: PScene, guide?: PScene): PScene {
    const theirs = new Map((guide?.nodes ?? []).map((n) => [n.id, n.w]));
    const ratios = scene.nodes
        .flatMap((n) => {
            const w = theirs.get(n.id) ?? 0;
            return w > 0 && n.w > 0 ? [n.w / w] : [];
        })
        .sort((a, b) => a - b);
    const slack = INSIDE_SLACK * (ratios.length > 0 ? ratios[Math.floor(ratios.length / 2)] : 1);
    const boxOf = (n: PNode): PBox => {
        const out = (n.stroke?.width ?? 0) / 2;
        return {
            x0: n.cx - n.w / 2 - out,
            y0: n.cy - n.h / 2 - out,
            x1: n.cx + n.w / 2 + out,
            y1: n.cy + n.h / 2 + out,
        };
    };
    const covers = scene.nodes
        .filter((n) => n.order !== undefined && n.fill !== null && n.fill.opacity >= OPAQUE)
        .map((n) => ({ n, box: boxOf(n), order: n.order ?? -1 }));
    // each covered node's topmost cover: the node a reader sees over it
    const coverOf = new Map<PNode, PNode>();
    // Two nodes of one size on one spot that graphty shows both of are both drawn: graphty hides neither (neither is
    // nearer the camera), and which one a reader sees on top is only the order each program draws them in
    // (json-cyjs-tokyo's same-name stations, #5506).
    const shown = new Set((guide?.nodes ?? []).map((n) => n.id));
    const twins = (a: PNode, b: PNode): boolean =>
        shown.has(a.id) &&
        shown.has(b.id) &&
        boxWithin(boxOf(a), boxOf(b), slack) &&
        boxWithin(boxOf(b), boxOf(a), slack);
    // a figure (Pajek's man) hides only what lies under its own outline, not what is in a corner of its box beside his
    // arm, and a round node only what lies under its ellipse, as graphty's side judges them (`coveredBy` in
    // extract-scene.ts): every corner of the box, or every point round a round node's outline (`pajek-1crn` v1 pokes
    // out of v289's circle, though it lies inside its box)
    const underFigure = (n: PNode, c: PNode): boolean => {
        if (c.figure === undefined && c.shape !== "ellipse") {
            return true;
        }
        const b = boxOf(n);
        const [mx, my, rx, ry] = [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, (b.x1 - b.x0) / 2, (b.y1 - b.y0) / 2];
        const points: Pt[] =
            n.shape === "ellipse"
                ? Array.from({ length: 16 }, (_, k) => [
                      mx + rx * Math.cos((k * Math.PI) / 8),
                      my + ry * Math.sin((k * Math.PI) / 8),
                  ])
                : [
                      [b.x0, b.y0],
                      [b.x1, b.y0],
                      [b.x0, b.y1],
                      [b.x1, b.y1],
                  ];
        const reach = slack + (c.stroke?.width ?? 0) / 2;
        if (c.figure === undefined) {
            const [rx, ry] = [c.w / 2 + reach, c.h / 2 + reach];
            return points.every(([x, y]) => Math.hypot((x - c.cx) / rx, (y - c.cy) / ry) <= 1);
        }
        return points.every((q) => insideFigure(c.figure ?? [], c, q, reach));
    };
    for (const n of scene.nodes) {
        const over = covers.filter(
            (c) =>
                c.n !== n &&
                c.order > (n.order ?? Infinity) &&
                boxWithin(boxOf(n), c.box, slack) &&
                underFigure(n, c.n) &&
                !twins(n, c.n),
        );
        if (over.length > 0) {
            coverOf.set(n, over.reduce((a, b) => (b.order > a.order ? b : a)).n);
        }
    }
    const covered = new Set(coverOf.keys());
    // only a node stacked on its cover moves its edges' ends there, as graphty's side moves them (`shownEnds`)
    const stacked = new Map(
        [...coverOf].filter(([n, c]) => stackedOn([n.cx, n.cy], { x: c.cx, y: c.cy, w: c.w, h: c.h })),
    );
    const edges = edgesAtCovers(scene, stacked);
    const strays = scene.strays.filter(
        (s) =>
            s.kind !== "shape" ||
            // hidden by a node that paints its fill over it: a piece drawn over the node's own fill (a chart's slice
            // before the node's other slices, cx-syn-bypass's ring on node 2280) is drawn over it, not under
            !covers.some(
                (c) =>
                    (c.n.fillOrder ?? c.order) > s.index && withinShape(s.box, c.box, c.n.shape === "ellipse", slack),
            ),
    );
    if (covered.size === 0 && strays.length === scene.strays.length) {
        return scene;
    }
    return {
        ...scene,
        nodes: scene.nodes.filter((n) => !covered.has(n)),
        edges,
        texts: [
            ...scene.texts,
            ...[...covered].flatMap((n) => (n.label === null ? [] : [{ ...n.label, owner: n.id }])),
        ],
        strays,
    };
}
