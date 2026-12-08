/**
 * graphty-element's drawing in the oracle comparison's primitive model (`primitives.ts`): the
 * scene `extractScene` built from the renderer (with its precedence rules: a hidden node, a
 * covered fill, an occluded label are not drawn) plus what only the raw drawn read
 * (`drawn-scene.ts`) carries -- a label's weight, style, family and rotation, a gradient fill,
 * each flat arrowhead's outline. Lengths are render pixels, y down. Pure: no DOM, but for an SVG picture's own reading.
 */
import { deltaE } from "../../../../graph-io/test/fidelity/compare";
import type { Scene, SceneNode, ShapeClass } from "../../../../graph-io/test/fidelity/scene";
import type { DrawnEdge, DrawnGraph, DrawnLabel, DrawnNode } from "../drawn-scene";
import { borderInset } from "../extract-scene";
import { extendToTip, measureArrow, mergeTexts, stackedOn, withinShape } from "./associate";
import { legiblePx } from "./compare-oracle";
import { underCovers } from "./hidden-heads";
import {
    type ArrowShape,
    boxOfPoints,
    compareIds,
    type DashClass,
    dashClassOf,
    type PArrow,
    type PBox,
    type PEdge,
    type PFill,
    type PGradient,
    PICTURE_PART,
    PICTURE_WHOLE,
    type PNode,
    type PScene,
    type PShape,
    type Pt,
    type PText,
    rampAngleOnScreen,
    TAPER_POINT,
} from "./primitives";
import { readSvgPrimitives, type SvgPrimitives } from "./svg-primitives";

/** The SVG pictures read so far, by URL: a sheet's nodes share them. */
const svgPictures = new Map<string, SvgPrimitives>();

const SHAPES: Partial<Record<ShapeClass, PShape>> = {
    ellipse: "ellipse",
    rect: "rect",
    roundrect: "roundrect",
    triangle: "triangle",
    diamond: "diamond",
    hexagon: "hexagon",
    octagon: "octagon",
};

/**
 * The part of a label's words box its inked lines fill: a blank line before or after the words is room in the plane
 * and not words, as an SVG text's box holds only its letters (yEd's "\nCS" in graphml-stm32-func draws "CS" on the
 * second of two lines). The text holds one line per laid-out line (wrapped lines too), and `tall` says which of them
 * were drawn a line tall; a label turned other than a quarter turn at a time is left as it is.
 * @param d - the drawn label
 * @param box - its words box on screen
 * @returns the box of its inked lines
 */
export function inkedLines(d: DrawnLabel, box: PBox): PBox {
    // only the lines drawn a line tall share the box: a blank line with no height is in the text and not the box
    const lines = d.text.split("\n").filter((_, i) => d.tall?.[i] !== false);
    const inked = lines.flatMap((l, i) => (l.trim() === "" ? [] : [i]));
    const quarter = (((Math.round(d.rotation / 90) % 4) + 4) % 4) as 0 | 1 | 2 | 3;
    if (inked.length === 0 || Math.abs(d.rotation - 90 * Math.round(d.rotation / 90)) > 1e-6) {
        return box;
    }
    const [from, to] = [inked[0] / lines.length, (inked[inked.length - 1] + 1) / lines.length];
    if (from === 0 && to === 1) {
        return box;
    }
    // the lines step down the plane's y axis, which is drawn turned clockwise by the label's rotation
    const across = (a0: number, a1: number, back: boolean): [number, number] =>
        back ? [a1 - to * (a1 - a0), a1 - from * (a1 - a0)] : [a0 + from * (a1 - a0), a0 + to * (a1 - a0)];
    if (quarter === 0 || quarter === 2) {
        const [y0, y1] = across(box.y0, box.y1, quarter === 2);
        return { ...box, y0, y1 };
    }
    const [x0, x1] = across(box.x0, box.x1, quarter === 1);
    return { ...box, x0, x1 };
}

/**
 * The class of a label panel's outline: a disc, a rounded rectangle, a rectangle or, pointed, another shape.
 * @param bg - the panel
 * @param bg.circle - whether it is a disc
 * @param bg.pointed - whether its ends come to a point (a hexagon)
 * @param bg.rounded - whether its corners are rounded
 * @returns the class
 */
function panelShape(bg: {
    circle: boolean;
    rounded: boolean;
    pointed?: boolean;
}): "ellipse" | "roundrect" | "rect" | "other" {
    if (bg.circle) {
        return "ellipse";
    }
    if (bg.pointed === true) {
        return "other";
    }
    return bg.rounded ? "roundrect" : "rect";
}

function textOf(d: DrawnLabel): PText {
    // the words' own box, as an SVG text's box is its letters', not the plane they are drawn on with its margins
    const b = d.textBox ?? d.box;
    const box = { x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1 };
    const n = Math.max(1, d.lineCount);
    const bg = d.background;
    const words = inkedLines(d, box);
    const lineH = (words.y1 - words.y0) / n;
    return {
        content: d.text,
        x: (words.x0 + words.x1) / 2,
        y: (words.y0 + words.y1) / 2,
        box: words,
        sizePx: d.fontPx,
        family: d.family,
        weight: d.weight,
        style: d.style === "italic" || d.style === "oblique" ? d.style : "normal",
        ...((d.underlines?.length ?? 0) > 0 ? { underline: true as const } : {}),
        anchor: "middle",
        rotation: d.rotation,
        color: d.color,
        opacity: d.opacity,
        // graphty draws its lines in one plane: their count is read, their alignment declared
        lines: Array.from({ length: n }, (_, i) => ({
            ...words,
            y0: words.y0 + i * lineH,
            y1: words.y0 + (i + 1) * lineH,
        })),
        align: d.align,
        outline: d.outline,
        background:
            bg === null
                ? null
                : {
                      box: bg.box,
                      fill: bg.color === null ? null : { color: bg.color, opacity: bg.opacity, gradient: null },
                      stroke:
                          bg.border === null
                              ? null
                              : {
                                    color: bg.border.color,
                                    opacity: bg.border.opacity,
                                    width: bg.border.width,
                                    dash: null,
                                    dashClass: "solid",
                                },
                      shape: panelShape(bg),
                  },
    };
}

/**
 * The line class of each pattern graphty draws an edge or a border in. Its discrete patterns are elements one and a half
 * element lengths apart (`patternElementPeriod`), a gap no reader takes for a solid line, so the dash class
 * `dashClassOf` reads a dash array by is the element's: a dash three widths long is a dash, a dot or a square box one
 * width long a dot. A star or a diamond is a pattern no class names.
 */
const LINE_CLASS: Readonly<Record<string, DashClass>> = {
    solid: "solid",
    dashed: "dashed",
    dotted: "dotted",
    double: "double",
    dash: "dashed",
    dot: "dotted",
    box: "dotted",
    "dash-dot": "dash-dot",
    sinewave: "sinewave",
    zigzag: "zigzag",
    "forward-slash": "slashes",
    "backward-slash": "slashes",
    "vertical-slash": "slashes",
    "separate-arrow": "arrows",
    "contiguous-arrow": "arrows",
};

/** The patterns whose elements are dashes or dots, whose class the drawn element lengths and gaps decide. */
const DASHED_PATTERNS: ReadonlySet<string> = new Set(["dash", "dot", "box", "dash-dot", "dashed", "dotted"]);

/**
 * The line class of an edge as graphty drew it: a dashed or dotted pattern by its elements' drawn lengths and the gaps
 * between them against the line's width (`dashClassOf`, the rule the oracle's dash arrays are read by), so elements
 * crowded together on a short edge read as the solid line they show; any other pattern by its name.
 * @param style - the scene's line style
 * @param pattern - the pattern graphty drew, or null
 * @param dashPx - the drawn elements and gaps, or null where none were read
 * @param width - the line's width in pixels
 * @param taper - its width at the target over its width at the source, where it tapers
 * @param taperSource - its width at the source over the line's width, where it tapers there
 * @returns the class; a line narrowing to a point at one end is tapered, by the rule the oracle's tapered outlines are
 * read by (`taperedOutline`)
 */
function drawnLineClass(
    style: string,
    pattern: string | null,
    dashPx: readonly number[] | null,
    width: number,
    taper: number | undefined,
    taperSource?: number,
): DashClass {
    const ends = [taperSource ?? 1, taper ?? 1];
    if ((taper !== undefined || taperSource !== undefined) && Math.min(...ends) <= TAPER_POINT * Math.max(...ends, 1)) {
        return "tapered";
    }
    const name = pattern ?? style;
    if (dashPx !== null && dashPx.length >= 2 && DASHED_PATTERNS.has(name)) {
        return dashClassOf(dashPx, width);
    }
    return LINE_CLASS[name] ?? "other";
}

/**
 * The drawn elements and gaps a line's class is measured off, or null where it is read by name.
 * @param style - the scene's line style
 * @param pattern - the pattern graphty drew, or null
 * @param dashPx - the drawn elements and gaps, or null
 * @returns the dash array in pixels, or null
 */
const dashed = (style: string, pattern: string | null, dashPx: readonly number[] | null): number[] | null =>
    dashPx !== null && dashPx.length >= 2 && DASHED_PATTERNS.has(pattern ?? style) ? [...dashPx] : null;

/** The shape class of each cap type graphty draws; a hollow cap's is its filled twin's. */
const ARROW_SHAPE: Readonly<Record<string, ArrowShape>> = {
    normal: "triangle",
    "open-normal": "triangle",
    inverted: "inverted",
    vee: "vee",
    crow: "crow",
    // a vee read at its line's other end (drawn-scene.ts, POINTS_BACK)
    "inverted-vee": "inverted-vee",
    diamond: "diamond",
    "open-diamond": "diamond",
    dot: "circle",
    "open-dot": "circle",
    "sphere-dot": "circle",
    box: "box",
    tee: "tee",
    "half-open": "half",
    // half-open's arm as one thin stroke (Cytoscape's HALF_TOP and HALF_BOTTOM)
    "half-barb": "half",
    // one slanted stroke, read as the oracle reads yEd's skewed_dash
    slash: "half",
    "half-circle": "half-circle",
    "open-half-circle": "half-circle",
    // the round side of a half circle alone, bulging toward the node (vis-network's curve), drawn as a stroke
    curve: "half-circle",
    // a triangle with a bar behind it reads as the triangle
    "triangle-tee": "triangle",
    "triangle-cross": "triangle",
    // a disc at the tip with a triangle behind it pointing at it, read as itself whichever way it points
    "circle-triangle": "circle-triangle",
    // a picture standing on the line
    image: "image",
    // a delta with a bar across the line behind it, a gap between them; a hollow one's is its filled twin's
    "cross-delta": "cross-delta",
    "open-cross-delta": "cross-delta",
    // two strokes crossing on the line
    cross: "cross",
    // darts: a reader's triangle, as their outlines read
    kite: "triangle",
    deltoid: "triangle",
    // a vee's arms alone, read as the notch they leave
    "open-vee": "vee",
    "hollow-vee": "vee",
};

/** Where along its edge each of graphty's caps sits. */
/**
 * The band graphty draws under an edge's line, with the line class of the pattern it is drawn in (a joined line's dots
 * dotted, its dashes dashed); none for a solid band.
 * @param o - the band as drawn, or null
 * @returns the band, or null for none
 */
function outlineOf(o: DrawnEdge["outline"] | undefined): PEdge["outline"] {
    if (o === null || o === undefined) {
        return null;
    }
    const { pattern, ...band } = o;
    const dashClass = pattern === undefined ? "solid" : (LINE_CLASS[pattern] ?? "other");
    return dashClass === "solid" ? band : { ...band, dashClass };
}

const CAP_END: Readonly<Record<DrawnEdge["caps"][number]["end"], PArrow["end"]>> = {
    arrowHead: "target",
    arrowTail: "source",
    arrowMiddleHead: "middle",
    arrowMiddleTail: "middle",
};

/** The shape classes a cap cut to one side of its line keeps: its front still runs across the line. */
const SIDED_KEEP_CLASS: ReadonlySet<ArrowShape> = new Set(["box", "tee", "inverted"]);

/** A shape class turned to point back along its line, where turning it changes its class. */
const POINTING_BACK: Partial<Record<ArrowShape, ArrowShape>> = {
    triangle: "inverted",
    inverted: "triangle",
    // a vee turned round has no tine along its line: no crow's foot
    vee: "inverted-vee",
    "inverted-vee": "vee",
    crow: "vee",
};

/** One of graphty's drawn caps. */
type DrawnCap = DrawnEdge["caps"][number];

/** How far off its line's end a cap may sit before a reader sees it stand off, sit back or sit aside, in pixels. */
const CAP_PLACE_PX = 2;

/**
 * graphty's cap as drawn: its shape by its name, unless its outline points the other way along the line (a head drawn
 * backward), and how far it sits off its line's end. The name alone read a head drawn backward, or one standing 15 px
 * off its line, 30 px back along it or 12 px to its side, as a head in its place (extendToTip bridged a gap to it).
 * @param c - the cap
 * @param line - the line as drawn, source end first, before any cap carries it on
 * @param lineEnds - where the line itself ends, source end first, short of its caps' tips; undefined where not read
 * @param standing - whether a stem stands it back from the line's end, so how far back is judged against the program's
 * @returns the arrow
 */
function drawnArrow(
    c: DrawnCap,
    line: readonly Pt[],
    lineEnds?: readonly [Pt, Pt],
    standing = false,
    background = "#ffffff",
): PArrow {
    const end = CAP_END[c.end];
    const open =
        ((c.name.includes("open") || c.name.includes("hollow")) &&
            !FILLED_OPEN_NAMES.some((n) => c.name.includes(n))) ||
        STROKED_NAMES.some((n) => c.name.includes(n));
    // a cap part-way along is classed against the line's direction, source to target, as the oracle's is: a mid tail
    // points back along it
    const named = arrowShapeNamed(c.name);
    const shape = c.end === "arrowMiddleTail" ? (POINTING_BACK[named] ?? named) : named;
    // an open cap with an inside (`ArrowStyle.fillColor`) reads as the oracle's arrowheads do (associate.ts arrowFrom):
    // filled in its inside's color where that differs from the canvas, else hollow in its outline's
    const inside = open && c.fill !== undefined && deltaE(c.fill, background) > 3 ? c.fill : null;
    // a picture's colors are its own, not the cap's
    const look = {
        filled: !open || inside !== null,
        color: shape === "image" ? null : (inside ?? c.color),
        shape,
    };
    if (c.outline === null) {
        return { end, length: c.sizePx, width: c.sizePx, ...look };
    }
    const read = measureArrow(c.outline, line, end, { filled: look.filled, color: look.color });
    const backward = end !== "middle" && POINTING_BACK[shape] !== undefined && read.shape === POINTING_BACK[shape];
    const measured = measureArrow(c.outline, line, end, backward ? { ...look, shape: read.shape } : look);
    // the line stops short of the tip `line` runs on to: the break between it and the cap is read where it stops
    let lineGap: number | undefined;
    if (end !== "middle" && lineEnds !== undefined) {
        const ownLine = end === "target" ? [...line.slice(0, -1), lineEnds[1]] : [lineEnds[0], ...line.slice(1)];
        ({ lineGap } = measureArrow(c.outline, ownLine, end, look));
    }
    const arrow = lineGap === undefined ? measured : { ...measured, lineGap };
    // an end's head its style draws part-way along the line is no head at the line's end: where along the line it sits
    // is judged against the program's (pajek-graphstream-b: Pajek's and graphty's both at the middle, failed for
    // standing 260 px off the line's end)
    const position = c.position ?? 0;
    if (end !== "middle" && position > 0 && position < 1) {
        return { ...arrow, partWay: true };
    }
    if (standing) {
        return { ...arrow, standing };
    }
    // a half arrow lies to one side of its line by its make
    // and a slash lies back from its line's end behind its stem
    const misplaced =
        end === "middle" || (shape === "half" && c.name.includes("slash"))
            ? 0
            : capPlaceMiss(c.outline, line, end, !shape.startsWith("half"));
    return misplaced > 0 ? { ...arrow, misplaced } : arrow;
}

/**
 * How far past `CAP_PLACE_PX` a cap at a line's end sits off it: ahead of the end with a gap between, behind it
 * wholly back along the line, or its middle aside from the line by more than a quarter of its width.
 * @param outline - the cap's points
 * @param line - the line, source end first
 * @param end - the end it caps
 * @param centered - whether the cap is drawn centered on its line (not half an arrow)
 * @returns the pixels past the allowance, 0 for a cap on its end
 */
export function capPlaceMiss(
    outline: readonly Pt[],
    line: readonly Pt[],
    end: "source" | "target",
    centered = true,
): number {
    const run = end === "target" ? line : [...line].reverse();
    const tip = run.at(-1);
    const from = [...run].reverse().find((p) => tip !== undefined && Math.hypot(p[0] - tip[0], p[1] - tip[1]) >= 1);
    if (tip === undefined || from === undefined || outline.length === 0) {
        return 0;
    }
    const len = Math.hypot(tip[0] - from[0], tip[1] - from[1]);
    const [ux, uy] = [(tip[0] - from[0]) / len, (tip[1] - from[1]) / len];
    const along = outline.map(([x, y]) => (x - tip[0]) * ux + (y - tip[1]) * uy);
    const across = outline.map(([x, y]) => -(x - tip[0]) * uy + (y - tip[1]) * ux);
    const width = Math.max(...across) - Math.min(...across);
    const middle = (Math.max(...across) + Math.min(...across)) / 2;
    const ahead = Math.max(0, Math.min(...along));
    const behind = Math.max(0, -Math.max(...along));
    const aside = centered ? Math.max(0, Math.abs(middle) - 0.25 * width) : 0;
    return Math.max(0, Math.max(ahead, behind, aside) - CAP_PLACE_PX);
}

/** The caps whose name says "open" though they are drawn filled: graphty's half-open is one filled barb (a half vee). */
const FILLED_OPEN_NAMES: readonly string[] = ["half-open"];

/** Cap names drawn as a stroke, hollow whatever their name says (vis-network's curve, an arc; the half barb). */
const STROKED_NAMES: readonly string[] = ["curve", "half-barb", "slash"];

/**
 * A path carried on to where its line itself ends, when the line runs on past the path's end (past its cap's tip).
 * @param path - the edge's path, source end first
 * @param lineEnd - where the line itself ends at that end
 * @param end - which end
 * @returns the path, its end moved out to the line's where that lies beyond it
 */
function toLineEnd(path: readonly Pt[], lineEnd: Pt, end: "source" | "target"): Pt[] {
    const pts = end === "target" ? [...path] : [...path].reverse();
    const [last, back] = [pts.at(-1), pts.at(-2)];
    if (last === undefined || back === undefined) {
        return [...path];
    }
    const past = (lineEnd[0] - last[0]) * (last[0] - back[0]) + (lineEnd[1] - last[1]) * (last[1] - back[1]);
    if (past > 0) {
        pts[pts.length - 1] = lineEnd;
    }
    return end === "target" ? pts : pts.reverse();
}

/**
 * A path whose end at an open half circle is moved back to the arc's back, where the line meets the stroke.
 * @param path - the edge's path, source end first, ending at the cap's mouth
 * @param outline - the arc's points
 * @param end - which end it caps
 * @returns the path, its end moved back along its last segment
 */
function backToArc(
    path: readonly [number, number][],
    outline: readonly [number, number][],
    end: "source" | "target",
): [number, number][] {
    const pts = end === "target" ? [...path] : [...path].reverse();
    const last = pts.at(-1);
    const back = pts.at(-2);
    if (last === undefined || back === undefined || outline.length === 0) {
        return [...path];
    }
    const len = Math.hypot(last[0] - back[0], last[1] - back[1]);
    if (len < 1e-9) {
        return [...path];
    }
    const [dx, dy] = [(last[0] - back[0]) / len, (last[1] - back[1]) / len];
    const reach = Math.min(...outline.map((q) => (q[0] - last[0]) * dx + (q[1] - last[1]) * dy));
    if (reach < 0 && -reach < len) {
        pts[pts.length - 1] = [last[0] + dx * reach, last[1] + dy * reach];
    }
    return end === "target" ? pts : pts.reverse();
}

/**
 * A cap's shape class by its mesh's name (`arrow-2d-open-normal`, `sphere-dot-arrow-3d`): the longest cap type the name
 * holds, so "open-normal" is not read as "normal".
 * @param name - the cap's mesh name
 * @returns the class
 */
function arrowShapeNamed(name: string): ArrowShape {
    const type = Object.keys(ARROW_SHAPE)
        .filter((t) => name.includes(t))
        .sort((a, b) => b.length - a.length)[0];
    const shape = type === undefined ? "other" : (ARROW_SHAPE[type] ?? "other");
    // a cap cut along its line to one side (`arrowHead.side`) is half an arrow when its tip is a point on the line; a
    // box, a bar or a triangle pointing back still meets the line along its whole front, and reads as itself
    return /-(?:left|right)-half\b/.test(name) && !SIDED_KEEP_CLASS.has(shape) ? "half" : shape;
}

/**
 * A gradient color as a stop: `#rrggbb` and its alpha, from `#rrggbb`, `#rrggbbaa` or `#rgba` (NodeMesh paints a stop's
 * alpha, reading the ramp's alpha through the material).
 * @param color - the color as the style holds it
 * @returns the stop's color and opacity
 */
function stopColor(color: string): { color: string; opacity: number } {
    const c = color.toLowerCase();
    if (/^#[0-9a-f]{4}$/.test(c)) {
        const [r, g, b, a] = c.slice(1);
        return {
            color: `#${r}${r}${g}${g}${b}${b}`,
            opacity: Math.round((Number.parseInt(a + a, 16) / 255) * 1000) / 1000,
        };
    }
    if (/^#[0-9a-f]{8}$/.test(c)) {
        return { color: c.slice(0, 7), opacity: Math.round((Number.parseInt(c.slice(7), 16) / 255) * 1000) / 1000 };
    }
    return { color: c, opacity: 1 };
}

/**
 * A node's fill as graphty paints it: a flat color, or a gradient, whose color and opacity are its first stop's (times
 * the node's fill opacity), as the oracle reads an SVG gradient fill.
 * @param color - the fill's color
 * @param opacity - the node's fill opacity
 * @param ramp - the drawn ramp, or null for a flat fill
 * @param box - the node's box on screen
 * @param box.w - its width
 * @param box.h - its height
 * @returns the fill
 */
function gradientFill(color: string, opacity: number, ramp: DrawnNode["ramp"], box: { w: number; h: number }): PFill {
    const gradient = gradientOf(ramp, box.w, box.h);
    const first = gradient?.stops[0];
    return first === undefined
        ? { color, opacity, gradient }
        : { color: stopColor(color).color, opacity: Math.round(opacity * first.opacity * 1000) / 1000, gradient };
}

/**
 * A node's gradient as graphty paints it: its colors at their stops (evenly spaced when it has none), a linear one
 * along the direction its color changes on screen. NodeMesh paints the ramp at its direction across a square texture
 * and stretches the square over the node's box, so on a box wider than tall its color changes along
 * atan2(sin(direction) / height, cos(direction) / width) (`rampAngleOnScreen`), not along its direction.
 * @param ramp - the drawn ramp
 * @param w - the node's width on screen
 * @param h - the node's height on screen
 * @returns the gradient, or null
 */
function gradientOf(ramp: DrawnNode["ramp"], w: number, h: number): PGradient | null {
    if (ramp === null) {
        return null;
    }
    const last = Math.max(ramp.colors.length - 1, 1);
    const rad = ((ramp.direction ?? 0) * Math.PI) / 180;
    return {
        kind: ramp.kind,
        stops: ramp.colors.map((color, i) => ({ offset: ramp.stops?.[i] ?? i / last, ...stopColor(color) })),
        angle: ramp.kind === "linear" ? (rampAngleOnScreen([Math.cos(rad), Math.sin(rad)], [w, 0, 0, h]) ?? 0) : null,
        ...(ramp.center === undefined ? {} : { center: ramp.center }),
    };
}

/**
 * An edge's gradient as graphty draws it: each piece's color at the piece's middle, a linear one along the line's
 * chord from its source end, a radial one by its distance from the line's middle.
 * @param drawn - the drawn gradient
 * @param points - the line on screen, source end first
 * @returns the gradient, or null
 */
function edgeGradientOf(drawn: DrawnEdge["gradient"], points: readonly [number, number][]): PGradient | null {
    if (drawn === null || drawn.colors.length === 0) {
        return null;
    }
    const n = drawn.colors.length;
    // where each piece starts and ends along the line: as drawn, or equal shares
    const at = (i: number): number => (drawn.shares?.length === n + 1 ? drawn.shares[i] : i / n);
    // a linear piece is one flat color from its start to its end: a hard switch between two pieces is drawn as one, not
    // blended across the two pieces' middles (dot-specimen-edges-lines color-segments, red;0.5:blue)
    const stops = drawn.colors
        .flatMap((color, i) =>
            drawn.kind === "radial"
                ? [{ offset: Math.abs((2 * (i + 0.5)) / n - 1), color, opacity: 1 }]
                : [
                      { offset: at(i), color, opacity: 1 },
                      { offset: at(i + 1), color, opacity: 1 },
                  ],
        )
        .sort((a, b) => a.offset - b.offset);
    const [a, b] = [points[0], points.at(-1) ?? points[0]];
    return {
        kind: drawn.kind,
        stops,
        angle:
            drawn.kind === "linear" && a !== undefined ? (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI : null,
    };
}

/**
 * The glyph a node with no body draws, as the free text a program draws it as: its character over the node's box.
 * @param n - the node
 * @param glyph - its glyph and color, or null
 * @returns the text, none without a glyph
 */
function glyphTexts(n: SceneNode, glyph: { text: string; color: string | null } | null): PText[] {
    if (glyph === null) {
        return [];
    }
    const box = { x0: n.x - n.w / 2, y0: n.y - n.h / 2, x1: n.x + n.w / 2, y1: n.y + n.h / 2 };
    return [
        {
            content: glyph.text,
            x: n.x,
            y: n.y,
            box,
            sizePx: n.h,
            family: "",
            weight: 400,
            style: "normal",
            anchor: "middle",
            rotation: 0,
            color: glyph.color ?? "#000000",
            opacity: 1,
            owner: n.id,
        },
    ];
}

/**
 * A box's name among the pictures drawn over nodes.
 * @param x - its left
 * @param y - its top
 * @returns the name
 */
const boxKey = (x: number, y: number): string => `${x.toFixed(3)},${y.toFixed(3)}`;

/**
 * What an SVG picture URL draws, read by the same reader as the oracle's own SVG.
 * @param src - the `data:image/svg+xml` URL
 * @returns its primitives
 */
function svgOfPicture(src: string): SvgPrimitives {
    const known = svgPictures.get(src);
    if (known !== undefined) {
        return known;
    }
    const comma = src.indexOf(",");
    const payload = src.slice(comma + 1);
    const svg = src.slice(0, comma).endsWith(";base64") ? atob(payload) : decodeURIComponent(payload);
    const read = readSvgPrimitives(svg);
    svgPictures.set(src, read);
    return read;
}

/**
 * The shapes and words of the pictures graph-io draws over nodes (`data-node-drawing`), each in its place on the
 * canvas: a program draws them one by one (yEd Live's UML sections), and each is judged against the program's by its
 * box and its words, as any free shape or text is, so a picture of the wrong things or in the wrong place fails. A
 * picture from the file stays one picture.
 * @param scene - the scene
 * @param drawn - `readDrawn` of the same frame
 * @returns the shapes, as strays without their index, the words, and the places of the pictures themselves
 */
function pictureParts(
    scene: Scene,
    drawn: DrawnGraph,
): {
    shapes: { tag: string; kind: "shape"; box: PBox; fill: string | null; stroke: null; text: null }[];
    texts: PText[];
    wholes: Set<string>;
} {
    const shapes = [];
    const texts = [];
    const wholes = new Set<string>();
    for (const n of scene.nodes) {
        const picture = n.visible ? drawn.nodes.get(n.id)?.svgPicture : undefined;
        if (picture === undefined) {
            continue;
        }
        const { box, src } = picture;
        wholes.add(boxKey(box.x0, box.y0));
        const read = svgOfPicture(src);
        const [sx, sy] = [(box.x1 - box.x0) / read.width, (box.y1 - box.y0) / read.height];
        const placed = (b: PBox): PBox => ({
            x0: box.x0 + b.x0 * sx,
            y0: box.y0 + b.y0 * sy,
            x1: box.x0 + b.x1 * sx,
            y1: box.y0 + b.y1 * sy,
        });
        for (const p of read.prims) {
            if (p.text === null) {
                shapes.push({
                    // a program's open line is no stray on its side, so nothing there can answer for one of graphty's
                    tag: p.kind === "path" && !p.closed && p.fill === null ? PICTURE_WHOLE : PICTURE_PART,
                    kind: "shape" as const,
                    box: placed(p.box),
                    fill: p.fill?.color ?? null,
                    stroke: null,
                    text: null,
                });
            } else {
                texts.push({ ...p.text, box: placed(p.box), sizePx: p.text.sizePx * sy, owner: n.id });
            }
        }
    }
    return { shapes, texts, wholes };
}

/**
 * The outlines of the cells of the tables graphty draws edge labels as (`label.table`: a Graphviz HTML-like table
 * label's cells), as free shapes: the oracle draws each cell's outline as a polygon of its own, which no label takes
 * (its label background is the table's own fill and outline), so each is judged against graphty's by its box
 * (stray.present, stray.extra), and a cell graphty leaves out or draws elsewhere still fails.
 * @param scene - the scene
 * @param drawn - `readDrawn` of the same frame
 * @returns the cells, as strays without their index
 */
function labelCells(
    scene: Scene,
    drawn: DrawnGraph,
): { tag: string; kind: "shape"; box: PBox; fill: null; stroke: null; text: null }[] {
    return scene.edges.flatMap((e) => {
        const label = drawn.edges.get(e.id)?.label;
        return label === undefined || label === null || !label.enabled
            ? []
            : (label.cells ?? []).map((box) => ({
                  tag: "label-cell",
                  kind: "shape" as const,
                  box,
                  fill: null,
                  stroke: null,
                  text: null,
              }));
    });
}

/**
 * The closed lines graphty draws over node faces that are no node's outline (a yEd bevel's line 8 in from its edge,
 * `faceLine`), as free shapes: the oracle's side leaves such a line a stray, so each is judged against graphty's by its
 * box (stray.present, stray.extra), and a line graphty leaves out or draws elsewhere still fails.
 * @param scene - the scene
 * @param drawn - `readDrawn` of the same frame
 * @returns the lines, as strays without their index
 */
function faceLines(
    scene: Scene,
    drawn: DrawnGraph,
): { tag: string; kind: "shape"; box: PBox; fill: null; stroke: null; text: null }[] {
    return scene.nodes.flatMap((n) => {
        const d = drawn.nodes.get(n.id);
        return d?.visible === true && d.faceLine !== undefined
            ? [{ tag: "face-line", kind: "shape" as const, box: d.faceLine, fill: null, stroke: null, text: null }]
            : [];
    });
}

/**
 * Whether an arrowhead lies wholly under round or square nodes graphty fills opaquely, one or several together
 * (`underCovers`; no group's box, which is drawn behind the edges): graphty draws its nodes over its edges, so such a
 * head is drawn under the node and seen nowhere, as the program's head under a node drawn after it is
 * (cx2-signor-aml's heads under node 8, PML-RARalpha, which both drawings hide). The edge's own end nodes can be left out: the oracle's reader still gives an edge the
 * head drawn under its own end node.
 * @param scene - the scene
 * @param drawn - `readDrawn` of the same frame
 * @returns the test, true for a cap drawn under a node other than `ends`
 */
function capUnderNode(scene: Scene, drawn: DrawnGraph): (c: DrawnCap, ends?: readonly string[]) => boolean {
    // a group's box is drawn behind the edges, and only a round or a square node fills its box's shape
    const groups = new Set(scene.groups.map((g) => g.id));
    const opaque = scene.nodes.flatMap((n) => {
        const d = drawn.nodes.get(n.id);
        return d !== undefined &&
            d.visible &&
            !groups.has(n.id) &&
            (n.shape === "ellipse" || n.shape === "rect") &&
            d.fillDrawn !== null &&
            d.fillOpacity >= 0.99
            ? [{ id: n.id, box: d.box, ellipse: n.shape === "ellipse" }]
            : [];
    });
    return (c, ends = []) =>
        c.outline !== null &&
        c.outline.length > 0 &&
        underCovers(
            boxOfPoints(c.outline),
            opaque.filter((n) => !ends.includes(n.id)),
        );
}

/**
 * The arrowheads graphty draws on edges it draws no line for (Gephi's swallowed curved edge keeps its arrowhead,
 * `gexf-sigma-ediaspora`), as free shapes: no line carries them on either side, so the oracle's are strays, and each
 * is judged against graphty's by its box (stray.present, stray.extra). One wholly inside an opaque node is drawn under
 * it and seen nowhere, as the oracle's side leaves out a stray under a node drawn after it (`withoutCovered`).
 * @param scene - the scene
 * @param drawn - `readDrawn` of the same frame
 * @returns the caps, as strays without their index
 */
function linelessCaps(
    scene: Scene,
    drawn: DrawnGraph,
): { tag: string; kind: "shape"; box: PBox; fill: string | null; stroke: null; text: null }[] {
    const opaque = scene.nodes.flatMap((n) => {
        const d = drawn.nodes.get(n.id);
        return d !== undefined && d.visible && d.fillDrawn !== null && d.fillOpacity >= 0.99
            ? [{ box: d.box, ellipse: n.shape === "ellipse" }]
            : [];
    });
    return scene.edges.flatMap((e) => {
        const d = drawn.edges.get(e.id);
        if (d === undefined || !d.shown || (e.points.length >= 2 && e.width > 0 && e.opacity > 0)) {
            return [];
        }
        return d.caps.flatMap((c) =>
            c.outline === null ||
            c.outline.length === 0 ||
            c.opacity <= 0 ||
            c.sizePx <= 0 ||
            opaque.some((n) => withinShape(boxOfPoints(c.outline ?? []), n.box, n.ellipse))
                ? []
                : [
                      {
                          tag: "arrowhead",
                          kind: "shape" as const,
                          box: boxOfPoints(c.outline),
                          fill: c.color,
                          stroke: null,
                          text: null,
                      },
                  ],
        );
    });
}

/**
 * Where a reader sees each edge end: an end at a node drawn wholly under another at the same place (`hiddenBy`, a
 * station drawn over another line's station, json-cyjs-tokyo's 199) is at the node drawn over it, the one the line is
 * seen to end at, as the oracle's side reads it (`withoutCovered`). Only a node centered on the one over it (within
 * the node position tolerance, `stackedOn`): one merely inside a bigger node's box is told hidden or not by a half
 * pixel each side measures alike only by chance (json-cyjs-perf), and moving its ends there would part the sides. An
 * edge between two nodes drawn one over the other keeps its own ends: it is no loop of the node in front.
 * @param scene - the scene, its nodes' `drawn.hiddenBy` set
 * @param drawnIds - the nodes the primitives draw
 * @returns each edge's ends as seen
 */
function shownEnds(
    scene: Scene,
    drawnIds: ReadonlySet<string>,
): (e: { source: string; target: string }) => Pick<PEdge, "source" | "target" | "ownEnds"> {
    const byId = new Map(scene.nodes.map((n) => [n.id, n]));
    const hider = new Map<string, string>();
    for (const n of scene.nodes) {
        const by = n.drawn?.hiddenBy;
        const over = typeof by === "string" ? byId.get(by) : undefined;
        if (over !== undefined && stackedOn([n.x, n.y], over)) {
            hider.set(n.id, over.id);
        }
    }
    const shownAt = (id: string): string => {
        const seen = new Set([id]);
        let at = hider.get(id);
        while (at !== undefined && !drawnIds.has(at) && !seen.has(at)) {
            seen.add(at);
            at = hider.get(at);
        }
        return at !== undefined && drawnIds.has(at) ? at : id;
    };
    return ({ source, target }) => {
        const [s, t] = [shownAt(source), shownAt(target)];
        if ((s === t && source !== target) || (s === source && t === target)) {
            return { source, target };
        }
        return { source: s, target: t, ownEnds: { source, target } };
    };
}

/**
 * graphty's drawing as primitives.
 * @param scene - `extractScene` of the drawing
 * @param drawn - `readDrawn` of the same frame
 * @param options - what to read
 * @param options.groups - false to compare every node as a node: a node drawn over smaller ones is no group box
 * @returns the scene in the primitive model
 */
export function drawnPrimitives(
    scene: Scene,
    drawn: DrawnGraph,
    options: { groups: boolean } = { groups: true },
): PScene {
    const sceneGroups = options.groups ? scene.groups : [];
    const groupIds = new Set(sceneGroups.map((g) => g.id));
    const parts = pictureParts(scene, drawn);
    const nodes: PNode[] = [];
    for (const n of scene.nodes) {
        if (!n.visible || groupIds.has(n.id)) {
            continue;
        }
        const d = drawn.nodes.get(n.id);
        const inset = d === undefined ? 0 : 2 * borderInset(d);
        // up the screen, the inset the scene added to the node's height (a polygon's fill is drawn in further up than
        // across: `sceneNode`'s `sizeUp`)
        const insetUp = d === undefined ? 0 : 2 * (d.insetYPx ?? borderInset(d));
        // the node's size less the border's own inset on each side: a polygon's drawn-in fill is further in than that
        // (a star's arms thin to points), but its outline, which the oracle's is judged against, is where it was
        const drawnIn = d?.drawnInPx === undefined ? null : 2 * d.drawnInPx;
        const ownLabel = n.label?.visible === true && d?.label ? textOf(d.label) : null;
        const rule = d?.label?.sizeRule;
        const sized =
            rule !== undefined && d?.label && (n.label?.visible === true || n.drawn?.labelHiddenBySize === true)
                ? { sizedLabel: { label: textOf(d.label), acrossPx: rule.acrossPx, min: rule.min } }
                : {};
        // its further texts (a record's fields) are its label too, as the oracle reads every text in the node's box
        // each drawn on its own line at its own place, so their alignment is read off their boxes, as the oracle's is;
        // an external label of several lines is drawn in one plane, so its own alignment is declared for them all
        // (yed-graphml-specimen-labels configuration-er-labels: "Entity" centered over "id" and "name" set left)
        const drawnParts = d?.texts ?? [];
        const parts = drawnParts.map((t) => ({ ...textOf(t), align: undefined }));
        const several = drawnParts.find((t) => t.lineCount >= 2);
        const merged =
            parts.length === 0
                ? ownLabel
                : mergeTexts([...(ownLabel === null || ownLabel.content === "" ? [] : [ownLabel]), ...parts]);
        const label = several === undefined || merged === null ? merged : { ...merged, align: several.align };
        // a node that draws no body (shape "none", no picture in its place) is its label and its glyph alone, as a
        // program draws a text-only or an icon-only node (vis-network's text and icon shapes): the comparison reads
        // those as free texts, never as a node shape (withoutCaptions)
        const faceless =
            d?.faceless === true
                ? [...(label === null ? [] : [{ ...label, owner: n.id }]), ...glyphTexts(n, d.glyph ?? null)]
                : undefined;
        // A fill under one render pixel is drawn all the same: the comparison judges it at the oracle's scale, where a
        // layout graphty spreads wider than the program's does not shrink it out of sight (`compareOracle`).
        const sub = n.drawn;
        const tiny = n.visible && sub?.subPixel === true && !sub.fillCovered && n.fillOpacity > 0;
        const fill: string | null = n.fill ?? (tiny && typeof sub.fillDrawn === "string" ? sub.fillDrawn : null);
        // an outer ring beside a border of the node's own is judged on its own (`ring`): the node is its fill out to
        // that border, as the oracle reads a ring clear of the outline; a ring with no border is the node's outline
        const outer = d?.outer ?? null;
        const split = outer !== null && (d?.innerBorder ?? null) !== null;
        // a table's background drawn as the node's body has its cells' outline as its own, as an SVG draws it
        const table = split || n.border.width > 0 ? null : (d?.tableOutline ?? null);
        const own = split ? (d?.innerBorder ?? null) : (d?.border ?? table);
        // the rings inside the outermost are the node's own outlines, as the program's further peripheries are
        const rings = outer?.ringsPx ?? 0;
        const gap = split ? 2 * (outer.gapPx - rings) : 0;
        const borderColor = split ? (own?.color ?? null) : (table?.color ?? n.border.color);
        const borderWidth = split ? (own?.widthPx ?? 0) : (table?.widthPx ?? n.border.width);
        // a line waving round the node is as thick as it is drawn, in a ring as wide as the border
        const waved = split ? null : (d?.border?.lineWidthPx ?? null);
        // a figure's outline in halves of its fill from its center, as the oracle's side reads its own (`figureOf`)
        const [hw, hh] = [(n.w - inset - gap) / 2, (n.h - insetUp - gap) / 2];
        const unit = ([x, y]: readonly [number, number]): Pt => [(x - n.x) / hw, (y - n.y) / hh];
        const figure = hw > 0 && hh > 0 ? d?.figure?.map(([a, b]): [Pt, Pt] => [unit(a), unit(b)]) : undefined;
        // a node drawn as its picture alone, with no fill and no border (yEd's image and SVG nodes), is read by its
        // picture's bounds, as the oracle's side reads one (`nodeFrom`): a box
        const pictureOnly = d?.picture !== undefined && fill === null && !(borderColor !== null && borderWidth > 0);
        nodes.push({
            id: n.id,
            cx: n.x,
            cy: n.y,
            // the fill, which graphty's border rings from outside (the scene's size takes the inset back)
            w: n.w - (drawnIn ?? inset) - gap,
            h: n.h - (drawnIn ?? insetUp) - gap,
            shape: pictureOnly ? "rect" : (SHAPES[n.shape] ?? "other"),
            fill: fill === null ? null : gradientFill(fill, n.fillOpacity, d?.gradient === true ? d.ramp : null, n),
            stroke:
                borderColor !== null && borderWidth > 0
                    ? {
                          color: borderColor,
                          opacity: own?.opacity ?? 1,
                          width: borderWidth,
                          dash: dashed(own?.style ?? n.border.style, null, own?.dashPx ?? null),
                          // the style the ring was built in (the scene folds a double border into "other"), and a ring
                          // cut into dashes or dots by the pieces it drew
                          dashClass: drawnLineClass(
                              own?.style ?? n.border.style,
                              null,
                              own?.dashPx ?? null,
                              borderWidth,
                              undefined,
                          ),
                          ...(own?.screen === true ? { screen: true } : {}),
                          ...(waved === null ? {} : { line: waved }),
                      }
                    : null,
            ring:
                split && outer.border.color !== null && outer.border.widthPx > 0
                    ? {
                          color: outer.border.color,
                          opacity: outer.border.opacity,
                          width: outer.border.widthPx,
                          dash: null,
                          dashClass: LINE_CLASS[outer.border.style] ?? "other",
                          reach: outer.gapPx - rings + outer.border.widthPx,
                      }
                    : null,
            label,
            ...sized,
            inset: inset > 0,
            ...(faceless === undefined ? {} : { faceless }),
            ...(d?.picture === undefined ? {} : { pictures: [d.picture] }),
            ...(figure === undefined ? {} : { figure }),
        });
    }
    const ends = shownEnds(scene, new Set(nodes.map((n) => n.id)));
    const underNode = capUnderNode(scene, drawn);
    const edges = scene.edges.flatMap((e) => {
        const d = drawn.edges.get(e.id);
        if (d === undefined || !d.shown || e.points.length < 2 || e.width <= 0 || e.opacity <= 0) {
            return [];
        }
        // a cap drawn at no opacity or no size draws nothing
        const isStem = (c: DrawnCap): boolean => c.name.includes("stem");
        // a slash's middle is off a bent line, where it is read off the bend, so how far back it stands is not judged
        const standsBack = (c: DrawnCap, k: number): boolean =>
            !c.name.includes("slash") && d.caps.slice(0, k).some((s) => s.end === c.end && isStem(s));
        // a stem is a length of the line, no arrow: what stands behind it is; a head under a third node is marked
        // hidden, and left out only where the oracle's head at the same end is hidden too (`withoutHiddenInBoth`)
        const arrows: PArrow[] = d.caps.flatMap((c, k) => {
            if (c.opacity <= 0 || c.sizePx <= 0 || isStem(c)) {
                return [];
            }
            const a = drawnArrow(c, d.points, d.lineEnds, standsBack(c, k), scene.background ?? undefined);
            return [underNode(c, [e.source, e.target]) ? { ...a, hidden: true } : a];
        });
        // a cap that reaches past the end the edge reports (a circle or an inverted triangle placed by its middle)
        // carries the line on to its tip, as the oracle's line is carried on to its arrowhead's (extendToTip) -- except
        // an open half circle standing off its node (a gap, Cytoscape's OPEN_HALF_CIRCLE): the line stops at the arc's
        // back, where the oracle's reader ends it too (associate.ts, "a small open stroke at an edge's end"), not at
        // the cap's mouth the scene reports. One against its node (vis-network's inv_curve) has the line run on under it.
        let { points } = e;
        for (const c of d.caps) {
            const end = CAP_END[c.end];
            if (end === "middle" || c.outline === null || c.opacity <= 0 || c.sizePx <= 0) {
                continue;
            }
            // an open half circle's mouth faces the node (Cytoscape's OPEN_HALF_CIRCLE); a curve straddles the line's end
            const openArc = c.name.includes("open-half-circle") && (c.gap ?? 0) > 0;
            points = openArc ? backToArc(points, c.outline, end) : extendToTip(points, c.outline, end);
        }
        // a line drawn on past its cap's tip toward the node carries the route on to its own end, as the oracle's
        // reader ends a route at its ink (a sine wave's first period is centered on the line's start, so half a period
        // runs on past a half barb's tip: Cytoscape desktop's SINEWAVE under HALF_TOP, cx-syn-mappings 309 -> 312, #9953)
        if (d.lineEnds !== undefined) {
            points = toLineEnd(toLineEnd(points, d.lineEnds[0], "source"), d.lineEnds[1], "target");
        }
        const gradient = edgeGradientOf(d.gradient, d.points);
        // by the pattern graphty drew (the scene folds a dash-dot, a zigzag and a sine wave into "other"), a dashed or
        // dotted one measured off its drawn elements
        const dashClass = drawnLineClass(
            e.style,
            d.pattern,
            d.dashPx ?? null,
            d.thicknessPx > 0 ? d.thicknessPx : e.width,
            d.taper,
            d.taperSource,
        );
        return [
            {
                id: e.id,
                ...ends(e),
                points,
                stroke: {
                    // a line painted in a gradient shows its first stop's color, as the oracle's does
                    color: gradient?.stops[0]?.color ?? e.color,
                    opacity: e.opacity,
                    width: e.width,
                    // a line drawn at its screen floor is that many pixels at any zoom, as a program's floor is
                    ...(d.screenFloored === true ? { screen: true } : {}),
                    // the elements and gaps it drew, where its class was measured off them
                    dash: dashed(e.style, d.pattern, d.dashPx ?? null),
                    dashClass,
                    gradient,
                    // a line drawn as strands, side by side in the order drawn
                    ...(d.strands !== undefined && d.strands.length >= 2 ? { strands: d.strands } : {}),
                },
                arrows,
                outline: outlineOf(d.outline),
                // a band over the line, which graphty draws solid
                overlay:
                    d.overlay === null || d.overlay === undefined
                        ? null
                        : { color: d.overlay.color, opacity: d.overlay.opacity, width: d.overlay.width },
                // the texts at its ends belong to it too, as the oracle reads every text beside an edge
                label: mergeTexts(
                    [e.label !== null ? d.label : null, ...d.endLabels]
                        .filter((l): l is DrawnLabel => l !== null && l.enabled && legiblePx(l.fontPx) && l.text !== "")
                        .map(textOf),
                ),
            },
        ];
    });
    // a group graphty draws no fill and no outline for is no box on the canvas (json-cyjs-tokyo's 204 invisible
    // compound parents); a label it draws for one is free text, as the oracle reads a cluster drawn with no outline
    // (Graphviz's peripheries=0 or penwidth=0): words with no box round them
    const drawnGroups = sceneGroups.map((g) => {
        const n = scene.nodes.find((x) => x.id === g.id);
        const d = drawn.nodes.get(g.id);
        return {
            id: g.id,
            box: { x0: g.bbox.x, y0: g.bbox.y, x1: g.bbox.x + g.bbox.w, y1: g.bbox.y + g.bbox.h },
            fill: g.fill === null ? null : { color: g.fill, opacity: n?.fillOpacity ?? 1, gradient: null },
            stroke:
                n !== undefined && n.border.color !== null && n.border.width > 0
                    ? {
                          color: n.border.color,
                          opacity: d?.border?.opacity ?? 1,
                          width: n.border.width,
                          dash: dashed(d?.border?.style ?? n.border.style, null, d?.border?.dashPx ?? null),
                          dashClass: drawnLineClass(
                              d?.border?.style ?? n.border.style,
                              null,
                              d?.border?.dashPx ?? null,
                              n.border.width,
                              undefined,
                          ),
                      }
                    : null,
            label: g.label !== null && d?.label ? textOf(d.label) : null,
            members: [...g.members].sort(),
        };
    });
    const boxed = (g: (typeof drawnGroups)[number]): boolean =>
        (g.fill !== null && g.fill.opacity > 0) || g.stroke !== null;
    const groups = drawnGroups.filter(boxed);
    return {
        side: "graphty",
        width: drawn.width,
        height: drawn.height,
        background: scene.background ?? null,
        nodes: nodes.sort((a, b) => compareIds(a.id, b.id)),
        edges: edges.sort((a, b) => compareIds(a.id, b.id)),
        groups: groups.sort((a, b) => (a.id < b.id ? -1 : 1)),
        // the labels graphty draws for nodes it draws no body for (a label-only node), which no node carries here
        texts: [
            ...scene.nodes.flatMap((n) => {
                const d = drawn.nodes.get(n.id);
                return !n.visible && !groupIds.has(n.id) && n.label?.visible === true && d?.label
                    ? [{ ...textOf(d.label), owner: n.id }]
                    : [];
            }),
            ...drawnGroups.flatMap((g) => (!boxed(g) && g.label !== null ? [g.label] : [])),
            ...parts.texts,
        ],
        strays: [
            ...(scene.annotations ?? []).flatMap((a) => [
                {
                    tag: parts.wholes.has(boxKey(a.bbox.x, a.bbox.y)) ? PICTURE_WHOLE : `annotation-${a.kind}`,
                    kind: a.kind === "text" ? ("text" as const) : ("shape" as const),
                    box: { x0: a.bbox.x, y0: a.bbox.y, x1: a.bbox.x + a.bbox.w, y1: a.bbox.y + a.bbox.h },
                    fill: a.fill ?? null,
                    stroke: null,
                    text: a.text ?? null,
                    ...(a.label === true ? { label: true as const } : {}),
                },
                // an arrow's heads are shapes of their own to a reader, as the program's drawing has them (Cytoscape
                // desktop's annotation arrows on the specimen-images-charts pages, 68 heads a page read as missing)
                ...(a.heads ?? []).map((h) => ({
                    tag: "annotation-arrow-head",
                    kind: "shape" as const,
                    box: { x0: h.x, y0: h.y, x1: h.x + h.w, y1: h.y + h.h },
                    fill: null,
                    stroke: null,
                    text: null,
                })),
            ]),
            ...linelessCaps(scene, drawn),
            ...labelCells(scene, drawn),
            ...faceLines(scene, drawn),
            ...parts.shapes,
        ].map((s, index) => ({ index, ...s })),
    };
}
