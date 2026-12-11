/**
 * @file A vector figure of the graph as it is drawn now (issue #819): every visible node as a
 * filled shape where the canvas draws it, every visible edge as a line, every shown label and node glyph as
 * text, and the key a screenshot draws, as an SVG or a PDF document. It reads the picture the last frame
 * drew -- the same screen positions `nodeScreenPosition` reports -- so the figure lines up with a
 * screenshot taken at the same moment.
 */

import { Camera } from "@babylonjs/core/Cameras/camera.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { InstancedMesh } from "@babylonjs/core/Meshes/instancedMesh.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";

import type { EdgeStyleConfig } from "../config/EdgeStyle";
import { type Edge, type EdgeCapEnd, edgeInternals } from "../Edge";
import type { DrawnNodeSpot, Graph, NodeScreenPosition } from "../Graph";
import { dataManagerInternals } from "../managers/DataManager";
import type { ArrowCap } from "../meshes/ArrowCapBatch";
import { EdgeMesh } from "../meshes/EdgeMesh";
import type { LabelPlane } from "../meshes/LabelPlane";
import type { NodeDecorationMetadata } from "../meshes/NodeDecorationMesh";
import { type PulledHead, pulledHeadBatch, pulledHeadOf } from "../meshes/pulledHead";
import { roundRowsEnds } from "../meshes/restPlacement";
import type { PanelGradientShape, RichTextLabel } from "../meshes/RichTextLabel";
import { pixelsPerUnit } from "../meshes/screenSize";
import { convexHull, flatShapeOutline, isFlatShape, type Point2 } from "../meshes/shapeOutlines";
import { type Node, nodeInternals } from "../Node";
import type { RowMeasure, RowTable } from "../render/RowTable";
import { toColorValue } from "../session/styles/channels";
import { downloadBlob } from "../utils/download";
import { captureError } from "./captureError";
import { LEGEND_METRICS, legendSections, legendSize, rowChips } from "./drawLegend";
import { figurePdf, readPictures } from "./figurePdf";
import type { ScreenshotLegendPosition, ScreenshotLegendSection, ScreenshotOptions } from "./types";

/** What {@link Graphty.exportFigure} draws and where it goes. */
export interface FigureOptions {
    /** The file format: `"svg"`, or `"pdf"` for a one-page PDF the canvas's size. @default "svg" */
    format?: "svg" | "pdf";
    /** The key drawn into the figure, exactly as `ScreenshotOptions.legend` takes it. Absent, no key. */
    legend?: ScreenshotOptions["legend"];
    /** Leave the canvas background out, so the figure has no backdrop. @default false */
    transparentBackground?: boolean;
    /** Also hand the file to the reader as a download. @default false */
    download?: boolean;
    /** The download's file name. @default "graph.svg", or "graph.pdf" for a PDF */
    downloadFilename?: string;
}

/** A figure {@link Graphty.exportFigure} made. */
export interface FigureResult {
    /** The file: `image/svg+xml`, or `application/pdf` for a PDF. */
    blob: Blob;
    /** Its width in CSS pixels, the canvas's. */
    width: number;
    /** Its height in CSS pixels, the canvas's. */
    height: number;
    /** Whether a download was started. */
    downloaded: boolean;
}

/** A triangle on screen. */
type Triangle = readonly [Point2, Point2, Point2];

/**
 * One filled shape in screen pixels: a node as a circle or a closed outline, or a mesh the canvas
 * draws (an arrow cap, a node's border) as its triangles, all wound one way so they fill as one
 * shape and a ring keeps its hole.
 */
export type FigureShape = (
    { circle: { x: number; y: number; r: number } } | { points: readonly Point2[] } | { triangles: readonly Triangle[] }
) & {
    fill: string;
    opacity: number;
};

/**
 * A picture the canvas draws (an image arrowhead), its whole image laid on the screen's parallelogram whose corners
 * are the image's top-left, top-right and bottom-left.
 */
export interface FigurePicture {
    picture: { src: string; corners: readonly [Point2, Point2, Point2] };
    opacity: number;
}

/** One label's lines of text, centered on its point, over its panel when it has one. */
export interface FigureText {
    x: number;
    y: number;
    lines: readonly string[];
    size: number;
    font: string;
    weight: string;
    style: string;
    color: string;
    /** The panel drawn behind the words, in screen pixels, filled with `fill` or, when it has one, its gradient. */
    background?: {
        x: number;
        y: number;
        w: number;
        h: number;
        radius: number;
        fill: string;
        opacity: number;
        gradient?: FigureGradient;
    };
}

/** A gradient in screen pixels: its line or circle, its colors and where each sits, 0 to 1. */
export type FigureGradient = PanelGradientShape & { colors: readonly string[]; stops: readonly number[] };

/** One mark of the key: a box, a color ramp, a filled outline or a line of text centered on its `y`. */
export type FigureMark =
    | {
          rect: { x: number; y: number; w: number; h: number; radius?: number };
          fill: string;
          opacity?: number;
          stroke?: string;
      }
    | { ramp: { x: number; y: number; w: number; h: number }; colors: readonly string[] }
    | { polygon: readonly Point2[]; fill: string }
    | { text: string; x: number; y: number; anchor: "start" | "end"; color: string; weight?: string };

/** Everything one figure draws, in screen pixels: what {@link figureSvg} and `figurePdf` write out. */
export interface FigureDrawing {
    width: number;
    height: number;
    background?: string;
    /** Each edge's line through the points the canvas draws it through: two for a straight line, more for a curve. */
    edges: readonly { points: readonly Point2[]; color: string; opacity: number; width: number }[];
    /** The arrow caps, drawn over the nodes, as the canvas draws a cap over its node's border. */
    caps: readonly (FigureShape | FigurePicture)[];
    /** The nodes, far first, each followed by its border and outer border. */
    nodes: readonly FigureShape[];
    texts: readonly FigureText[];
    legend?: {
        sections: readonly ScreenshotLegendSection[];
        position: ScreenshotLegendPosition;
        /** The card's inner width and its height, as `legendSize` measures them. */
        inner: number;
        height: number;
    };
}

const LEGEND_FONT = "system-ui, sans-serif";
/** The key's text color, and its quieter one for values and notes. */
const INK = "#1a1a1a";
const FAINT = "#666666";

/**
 * Text made safe inside an SVG element or attribute.
 * @param text - Any text.
 * @returns It, escaped.
 */
function esc(text: string): string {
    return text.replaceAll(/[&<>"']/g, (c) => `&#${String(c.codePointAt(0))};`);
}

/**
 * An opacity attribute, or nothing at full strength.
 * @param name - The attribute.
 * @param opacity - The opacity.
 * @returns ` name="value"`, or an empty string.
 */
function opacityAttr(name: string, opacity: number): string {
    return opacity < 1 ? ` ${name}="${num(opacity)}"` : "";
}

/**
 * Points as a polygon's `points` attribute takes them.
 * @param points - The points.
 * @returns `x,y x,y ...`.
 */
function pointList(points: readonly Point2[]): string {
    return points.map(([x, y]) => `${num(x)},${num(y)}`).join(" ");
}

/**
 * A number short enough for a file, exact enough for a figure.
 * @param n - The number.
 * @returns Two decimals at most.
 */
function num(n: number): string {
    return String(Math.round(n * 100) / 100);
}

/**
 * A box as SVG takes it: a rectangle, rounded when it has a radius.
 * @param box - The box.
 * @param box.x - Its left.
 * @param box.y - Its top.
 * @param box.w - Its width.
 * @param box.h - Its height.
 * @param box.radius - Its corner radius.
 * @param paint - The rest of its attributes.
 * @returns The element.
 */
function rectSvg(box: { x: number; y: number; w: number; h: number; radius?: number }, paint: string): string {
    const rx = box.radius === undefined || box.radius <= 0 ? "" : ` rx="${num(box.radius)}"`;
    return `<rect x="${num(box.x)}" y="${num(box.y)}" width="${num(box.w)}" height="${num(box.h)}"${rx} ${paint}/>`;
}

/**
 * One mark of the key as SVG.
 * @param mark - The mark.
 * @param index - Its place in the key, naming a ramp's gradient.
 * @returns The element.
 */
function markSvg(mark: FigureMark, index: number): string {
    if ("rect" in mark) {
        const stroke = mark.stroke === undefined ? "" : ` stroke="${esc(mark.stroke)}"`;
        return rectSvg(mark.rect, `fill="${esc(mark.fill)}"${opacityAttr("fill-opacity", mark.opacity ?? 1)}${stroke}`);
    }
    if ("ramp" in mark) {
        const id = `graphty-ramp-${String(index)}`;
        const last = Math.max(mark.colors.length - 1, 1);
        const stops = mark.colors.map((c, i) => `<stop offset="${num(i / last)}" stop-color="${esc(c)}"/>`).join("");
        const fill = `fill="url(#${id})"`;
        return `<defs><linearGradient id="${id}">${stops}</linearGradient></defs>${rectSvg(mark.ramp, fill)}`;
    }
    if ("polygon" in mark) {
        return `<polygon points="${pointList(mark.polygon)}" fill="${esc(mark.fill)}"/>`;
    }
    const anchor = mark.anchor === "end" ? ` text-anchor="end"` : "";
    const weight = mark.weight === undefined ? "" : ` font-weight="${esc(mark.weight)}"`;
    return `<text x="${num(mark.x)}" y="${num(mark.y)}"${anchor}${weight} fill="${esc(mark.color)}">${esc(mark.text)}</text>`;
}

/**
 * A filled shape as SVG.
 * @param shape - The shape.
 * @returns The element.
 */
function shapeSvg(shape: FigureShape | FigurePicture): string {
    if ("picture" in shape) {
        const [[ax, ay], [bx, by], [cx, cy]] = shape.picture.corners;
        const matrix = [bx - ax, by - ay, cx - ax, cy - ay, ax, ay].map((n) => num(n)).join(" ");
        return (
            `<image href="${esc(shape.picture.src)}" width="1" height="1" preserveAspectRatio="none" ` +
            `transform="matrix(${matrix})"${opacityAttr("opacity", shape.opacity)}/>`
        );
    }
    const paint = `fill="${esc(shape.fill)}"${opacityAttr("fill-opacity", shape.opacity)}`;
    if ("circle" in shape) {
        return `<circle cx="${num(shape.circle.x)}" cy="${num(shape.circle.y)}" r="${num(shape.circle.r)}" ${paint}/>`;
    }
    if ("points" in shape) {
        return `<polygon points="${pointList(shape.points)}" ${paint}/>`;
    }
    const d = shape.triangles.map(([a, b, c]) => `M${corner(a)}L${corner(b)}L${corner(c)}Z`).join("");
    return `<path d="${d}" ${paint}/>`;
}

/**
 * A gradient as an SVG paint server, in the figure's own pixels.
 * @param g - The gradient.
 * @param id - Its id.
 * @returns The element.
 */
function gradientSvg(g: FigureGradient, id: string): string {
    const stops = g.colors.map((c, i) => `<stop offset="${num(g.stops[i] ?? 0)}" stop-color="${esc(c)}"/>`).join("");
    const at =
        g.kind === "linear"
            ? `x1="${num(g.x1)}" y1="${num(g.y1)}" x2="${num(g.x2)}" y2="${num(g.y2)}"`
            : `cx="${num(g.cx)}" cy="${num(g.cy)}" r="${num(g.r)}"`;
    const tag = g.kind === "linear" ? "linearGradient" : "radialGradient";
    return `<${tag} id="${id}" gradientUnits="userSpaceOnUse" ${at}>${stops}</${tag}>`;
}

/**
 * A point as a path takes it.
 * @param point - The point.
 * @returns `x y`.
 */
function corner(point: Point2): string {
    return `${num(point[0])} ${num(point[1])}`;
}

/**
 * The SVG document for a drawing: background, edges, nodes, arrow caps, labels, then the key on top.
 * @param drawing - What to draw.
 * @param key - The key's marks.
 * @returns The document.
 */
function figureSvg(drawing: FigureDrawing, key: readonly FigureMark[]): string {
    const out: string[] = [
        `<svg xmlns="http://www.w3.org/2000/svg" width="${num(drawing.width)}" height="${num(drawing.height)}" ` +
            `viewBox="0 0 ${num(drawing.width)} ${num(drawing.height)}">`,
    ];
    if (drawing.background !== undefined) {
        out.push(`<rect width="100%" height="100%" fill="${esc(drawing.background)}"/>`);
    }
    out.push(`<g fill="none" stroke-linecap="round" stroke-linejoin="round">`);
    for (const e of drawing.edges) {
        const paint = `stroke="${esc(e.color)}" stroke-width="${num(e.width)}"${opacityAttr("stroke-opacity", e.opacity)}`;
        const [[x1, y1], [x2, y2]] = e.points;
        out.push(
            e.points.length > 2
                ? `<polyline points="${pointList(e.points)}" ${paint}/>`
                : `<line x1="${num(x1)}" y1="${num(y1)}" x2="${num(x2)}" y2="${num(y2)}" ${paint}/>`,
        );
    }
    // One push per shape: spreading a million shapes into one call overflows the stack (#9034).
    out.push(`</g><g>`);
    for (const n of drawing.nodes) {
        out.push(shapeSvg(n));
    }
    out.push(`</g><g>`);
    for (const c of drawing.caps) {
        out.push(shapeSvg(c));
    }
    out.push(`</g><g text-anchor="middle" dominant-baseline="central">`);
    drawing.texts.forEach((t, i) => {
        if (t.background !== undefined) {
            const bg = t.background;
            const id = `graphty-panel-${String(i)}`;
            const fill = bg.gradient === undefined ? esc(bg.fill) : `url(#${id})`;
            if (bg.gradient !== undefined) {
                out.push(`<defs>${gradientSvg(bg.gradient, id)}</defs>`);
            }
            out.push(rectSvg(bg, `fill="${fill}"${opacityAttr("fill-opacity", bg.opacity)}`));
        }
        const first = t.y - ((t.lines.length - 1) * t.size * 1.2) / 2;
        const spans = t.lines
            .map((line, i) => `<tspan x="${num(t.x)}" y="${num(first + i * t.size * 1.2)}">${esc(line)}</tspan>`)
            .join("");
        out.push(
            `<text font-family="${esc(t.font)}" font-size="${num(t.size)}" font-weight="${esc(t.weight)}" ` +
                `font-style="${esc(t.style)}" fill="${esc(t.color)}">${spans}</text>`,
        );
    });
    out.push(`</g>`);
    if (key.length > 0) {
        out.push(
            `<g font-family="${LEGEND_FONT}" font-size="${String(LEGEND_METRICS.FONT_SIZE)}" dominant-baseline="central">`,
            ...key.map((mark, i) => markSvg(mark, i)),
            `</g>`,
        );
    }
    out.push(`</svg>`);
    return out.join("\n");
}

/**
 * The key as marks, laid out as `drawLegend` lays it out on a screenshot: a light card in its
 * corner holding each section's title, rows, ramp and note. Both file formats draw these.
 * @param legend - The key and its measured size, or nothing for no key.
 * @param width - The figure's width.
 * @param height - The figure's height.
 * @returns The marks, in drawing order.
 */
function legendMarks(legend: FigureDrawing["legend"], width: number, height: number): FigureMark[] {
    if (legend === undefined || legend.sections.length === 0) {
        return [];
    }
    const { PAD, LINE, GAP, RAMP_HEIGHT } = LEGEND_METRICS;
    const cardWidth = legend.inner + PAD * 2;
    const cardLeft = legend.position.endsWith("left") ? PAD : width - PAD - cardWidth;
    const cardTop = legend.position.startsWith("top") ? PAD : height - PAD - legend.height;
    const left = cardLeft + PAD;
    const right = left + legend.inner;
    const marks: FigureMark[] = [
        {
            rect: { x: cardLeft, y: cardTop, w: cardWidth, h: legend.height, radius: 4 },
            fill: "#ffffff",
            opacity: 0.92,
            stroke: "#d0d0d0",
        },
    ];
    let y = cardTop + PAD;
    for (const section of legend.sections) {
        marks.push({ text: section.title, x: left, y: y + LINE / 2, anchor: "start", color: INK, weight: "600" });
        y = rowMarks(section.rows ?? [], left, right, y + LINE, marks);
        if (section.ramp) {
            const colors = section.ramp.colors ?? [];
            if (colors.length > 0) {
                marks.push({ ramp: { x: left, y, w: right - left, h: RAMP_HEIGHT }, colors });
            } else {
                // A size wedge: thin at the low end, full height at the high end.
                const wedge: Point2[] = [
                    [left, y + RAMP_HEIGHT],
                    [right, y],
                    [right, y + RAMP_HEIGHT],
                ];
                marks.push({ polygon: wedge, fill: "#888888" });
            }
            const mid = y + RAMP_HEIGHT + GAP + LINE / 2;
            marks.push(
                { text: section.ramp.min, x: left, y: mid, anchor: "start", color: INK },
                { text: section.ramp.max, x: right, y: mid, anchor: "end", color: INK },
            );
            y += RAMP_HEIGHT + GAP + LINE;
        }
        if (section.note !== undefined) {
            marks.push({ text: section.note, x: left, y: y + LINE / 2, anchor: "start", color: FAINT });
            y += LINE;
        }
        y += GAP;
    }
    return marks;
}

/**
 * A key section's rows: each one's chip, label and value.
 * @param rows - The rows.
 * @param left - The card's inner left.
 * @param right - The card's inner right.
 * @param top - Where the first row starts.
 * @param marks - The key's marks so far, added to.
 * @returns Where the next thing starts.
 */
function rowMarks(
    rows: NonNullable<ScreenshotLegendSection["rows"]>,
    left: number,
    right: number,
    top: number,
    marks: FigureMark[],
): number {
    const { LINE, GAP, CHIP } = LEGEND_METRICS;
    let y = top;
    for (const row of rows) {
        let x = left;
        const mid = y + LINE / 2;
        for (const color of rowChips(row)) {
            marks.push({ rect: { x, y: mid - CHIP / 2, w: CHIP, h: CHIP }, fill: color });
            x += CHIP + GAP;
        }
        marks.push({ text: row.label, x, y: mid, anchor: "start", color: INK });
        if (row.value !== undefined) {
            marks.push({ text: row.value, x: right, y: mid, anchor: "end", color: FAINT });
        }
        y += LINE;
    }
    return y;
}

/**
 * A color as SVG takes it.
 * @param c - Channels 0-255 and alpha 0-1.
 * @param c.r - Red.
 * @param c.g - Green.
 * @param c.b - Blue.
 * @returns `rgb(r,g,b)`.
 */
function rgb(c: { r: number; g: number; b: number }): string {
    return `rgb(${String(Math.round(c.r))},${String(Math.round(c.g))},${String(Math.round(c.b))})`;
}

/**
 * The settled legend option: the caller's sections, or the element's own legend, and its corner.
 * The same rules a screenshot follows.
 * @param graph - The graph.
 * @param legend - The option.
 * @returns The sections (none for no key) and their corner.
 */
function resolveLegend(
    graph: Graph,
    legend: FigureOptions["legend"],
): { sections: readonly ScreenshotLegendSection[]; position: ScreenshotLegendPosition } {
    if (legend === undefined || legend === false) {
        return { sections: [], position: "top-left" };
    }
    if (typeof legend === "object" && "length" in legend) {
        return { sections: legend, position: "top-left" };
    }
    const options = typeof legend === "object" ? legend : {};
    const bound = legendSections(graph.getSession().styles.legend());
    const sections =
        legend === "auto" && bound.length === 0
            ? []
            : [...(options.title === undefined ? [] : [{ title: options.title }]), ...bound];
    return { sections, position: options.position ?? "bottom-right" };
}

/**
 * A label as text where it is drawn, or nothing when it is not shown.
 * @param label - The label.
 * @param graph - The graph.
 * @param camera - The camera.
 * @param css - CSS pixels per render pixel.
 * @returns The text, or undefined.
 */
function labelText(
    label: RichTextLabel | null | undefined,
    graph: Graph,
    camera: Camera,
    css: number,
): FigureText | undefined {
    const mesh = label?.labelMesh;
    if (!label || !mesh || !mesh.isEnabled() || !mesh.isVisible || mesh.visibility <= 0) {
        return undefined;
    }
    const lines = label.textRuns.map((runs) => runs.map((run) => run.text).join(""));
    const first = label.textRuns[0]?.[0]?.style;
    const size = label.screenFontPx(camera) * css;
    if (first === undefined || size <= 0 || lines.every((line) => line === "")) {
        return undefined;
    }
    const at = graph.worldToScreen(mesh.getAbsolutePosition());
    const background = labelPanel(label, mesh, graph);
    return {
        ...at,
        lines,
        size,
        font: first.font,
        weight: first.weight,
        style: first.style,
        color: first.color,
        ...(background === undefined ? {} : { background }),
    };
}

/**
 * A label's solid panel where it is drawn: its plane's box on screen, cut to the panel's share of it.
 * @param label - The label.
 * @param mesh - Its plane.
 * @param graph - The graph.
 * @returns The panel, or undefined when the label has no solid one.
 */
function labelPanel(label: RichTextLabel, mesh: LabelPlane, graph: Graph): FigureText["background"] {
    const { panel } = label;
    const color = panel === undefined ? null : toColorValue(panel.color);
    if (panel === undefined || color === null || (panel.gradient === undefined && color.a <= 0)) {
        return undefined;
    }
    const corners = mesh.getBoundingInfo().boundingBox.vectorsWorld.map((c) => graph.worldToScreen(c));
    const xs = corners.map((c) => c.x);
    const ys = corners.map((c) => c.y);
    const left = Math.min(...xs);
    const top = Math.min(...ys);
    const w = Math.max(...xs) - left;
    const h = Math.max(...ys) - top;
    // ponytail: a pointer or a border is drawn as the panel's box only.
    const box = {
        x: left + panel.left * w,
        y: top + panel.top * h,
        w: (panel.right - panel.left) * w,
        h: (panel.bottom - panel.top) * h,
        radius: panel.radius * w,
        fill: rgb(color),
    };
    const g = panel.gradient;
    if (g === undefined) {
        return { ...box, opacity: color.a };
    }
    const shape: PanelGradientShape =
        g.kind === "linear"
            ? { kind: "linear", x1: left + g.x1 * w, y1: top + g.y1 * h, x2: left + g.x2 * w, y2: top + g.y2 * h }
            : { kind: "radial", cx: left + g.cx * w, cy: top + g.cy * h, r: g.r * w };
    return { ...box, opacity: g.opacity, gradient: { ...shape, colors: g.colors, stops: g.stops } };
}

/**
 * A node's outline on screen: a circle for a round shape, a flat shape fitted to its projected
 * box, or the hull of a solid's box corners as the camera sees them (exact for a box).
 * @param graph - The graph.
 * @param spot - Where the node is drawn, from its `Node` or its row.
 * @returns The outline, unpainted.
 */
function nodeOutline(
    graph: Graph,
    spot: DrawnNodeSpot,
): { circle: { x: number; y: number; r: number } } | { points: readonly Point2[] } {
    const { at, node, column } = spot;
    if ((node?.roundRadius ?? column?.roundRadius ?? null) !== null) {
        return { circle: { x: at.x, y: at.y, r: at.radius } };
    }
    const type = node?.shapeType ?? column?.paint.style.shape?.type ?? "";
    if (isFlatShape(type)) {
        // ponytail: fitted to the projected box, so a flat shape turned away from the camera is drawn facing it.
        const { left, right, top, bottom } = at.bounds;
        const outline = flatShapeOutline(type, right - left, bottom - top);
        return { points: outline.map(([x, y]): Point2 => [at.x + x, at.y - y]) };
    }
    const corners = spot.corners.map((c): Point2 => {
        const p = graph.worldToScreen(c);
        return [p.x, p.y];
    });
    return { points: convexHull(corners) };
}

/**
 * How wide a line is drawn on screen, by the line renderers' rules: world units of `width / 40`
 * in 2D, `width * 20` screen units over the clip w in 3D (CustomLineRenderer's vertex shader).
 * @param width - The style's `line.width`.
 * @param mid - The line's middle, in the world.
 * @param camera - The camera.
 * @param is2D - Whether the view is flat.
 * @param css - CSS pixels per render pixel.
 * @returns The width in CSS pixels.
 */
function lineWidthPx(width: number, mid: Vector3, camera: Camera, is2D: boolean, css: number): number {
    if (is2D) {
        return (width / 40) * pixelsPerUnit(camera, mid) * css;
    }
    const clipW =
        camera.mode === Camera.ORTHOGRAPHIC_CAMERA ? 1 : Vector3.TransformCoordinates(mid, camera.getViewMatrix()).z;
    return (width * 10) / Math.max(clipW, 1e-6);
}

/** A visible node as the figure reads it: where it is on screen, and its center in the world. */
interface ShownNode {
    readonly at: NodeScreenPosition;
    readonly centre: Vector3;
    /** Its `Node`, or the row that draws it. */
    readonly measure: RowMeasure | null;
}

/** One edge to draw: its ends' rows, its paint's style and, for an `Edge`, the `Edge` (its label and caps). */
interface FigureEdge {
    readonly source: number;
    readonly target: number;
    readonly style: EdgeStyleConfig | undefined;
    readonly edge: Edge | undefined;
    /** For a row line drawn as a curve, the points it is drawn through, in graph-root's space. */
    readonly curve?: readonly Vector3[];
}

/**
 * Every edge drawn now, building no `Edge` or `Node`: each `Edge` built, then on the `"batched"`
 * path each row line drawn with no `Edge`, in row order -- the order `getEdges()` lists them.
 * @param graph - The graph.
 * @yields Each visible edge.
 */
function* drawnEdges(graph: Graph): Generator<FigureEdge> {
    const painter = graph.getStylePainter();
    const data = graph.getDataManager();
    for (const edge of dataManagerInternals.builtEdges(data).values()) {
        if (edge.isRenderVisible()) {
            // By id, not `srcNode`: an `Edge` builds the `Node` of an end it is asked for.
            const source = dataManagerInternals.rowOf(data, edge.srcId);
            const target = dataManagerInternals.rowOf(data, edge.dstId);
            yield { source, target, style: painter.edgePaint(edge.index)?.style, edge };
        }
    }

    const lines = graph.getEdgeRowLines();
    // a curve drawn with no `Edge` (`EdgeRowLines.forEachShownCurve`), four floats a point
    const curves = new Map<number, Vector3[]>();
    lines?.forEachShownCurve((row, points) => {
        const curve: Vector3[] = [];
        for (let at = 0; at < points.length; at += 4) {
            curve.push(new Vector3(points[at], points[at + 1], points[at + 2]));
        }

        curves.set(row, curve);
    });
    for (const row of lines?.rows() ?? []) {
        const ends = lines?.endsOf(row);
        if (ends !== undefined && !(lines?.isHidden(row) ?? true)) {
            const style = painter.edgePaint(row)?.style;
            yield { source: ends[0], target: ends[1], style, edge: undefined, curve: curves.get(row) };
        }
    }
}

/**
 * Every visible edge as a straight line between its ends' centers, its label added to `texts` and
 * its arrow caps to `caps`.
 * @param graph - The graph.
 * @param shown - Where each visible node is drawn, by row.
 * @param camera - The camera.
 * @param css - CSS pixels per render pixel.
 * @param texts - The labels drawn so far, added to.
 * @param caps - The caps drawn so far, added to.
 * @returns The lines.
 */
function edgeLines(
    graph: Graph,
    shown: ReadonlyMap<number, ShownNode>,
    camera: Camera,
    css: number,
    texts: FigureText[],
    caps: FigureDrawing["caps"][number][],
): FigureDrawing["edges"][number][] {
    const is2D = graph.getViewMode() === "2d";
    const root = graph.scene.getTransformNodeByName("graph-root")?.getWorldMatrix() ?? Matrix.Identity();
    const fromWorld = root.clone().invert();
    const edges: FigureDrawing["edges"][number][] = [];
    for (const { source, target, style, edge, curve } of drawnEdges(graph)) {
        const src = shown.get(source);
        const dst = shown.get(target);
        if (!src || !dst || !style) {
            continue;
        }
        const line = style.line ?? {};
        const mid = Vector3.Center(src.centre, dst.centre);
        const px = Math.max(lineWidthPx(line.width ?? 0.25, mid, camera, is2D, css), line.minScreenWidth ?? 0);
        if (px <= 0) {
            continue;
        }
        // Where the canvas draws the line: along its curve, bends or bundle, or straight and stopped at
        // its arrowheads or a translucent node's outline; a row line drawn with no `Edge` runs between its
        // nodes, stopped at a translucent one's outline as its pulled piece's shader stops it, or along its curve.
        const pulled = pulledHeadDrawn(graph, edge, style, source, target);
        const path =
            curve === undefined
                ? figureLine(edge, pulled, src, dst, root, fromWorld)
                : curve.map((p) => Vector3.TransformCoordinates(p, root));
        const points = path.map((p): Point2 => {
            const at = graph.worldToScreen(p);
            return [at.x, at.y];
        });
        edges.push({
            points,
            color: typeof line.color === "string" ? line.color : "#a9a9a9",
            opacity: line.opacity ?? 1,
            width: px,
        });
        if (edge) {
            caps.push(...edgeCaps(graph, edge, style, camera));
        }

        if (pulled !== null) {
            caps.push(...pulledHeadShapes(graph, pulled, style, root, camera));
        }
        const words = labelText(edge?.label, graph, camera, css);
        if (words) {
            texts.push(words);
        }
    }

    return edges;
}

/**
 * Where an edge's line is drawn, in the world: an `Edge`'s own line, a row line stopped at its pulled head's back, or a
 * row line between its nodes.
 * @param edge - The edge's `Edge`, or undefined for a row line.
 * @param pulled - Its pulled head's place, or null.
 * @param src - Its source node.
 * @param dst - Its target node.
 * @param root - graph-root's world matrix.
 * @param fromWorld - Its inverse.
 * @returns The line's points.
 */
function figureLine(
    edge: Edge | undefined,
    pulled: PulledHeadPlace | null,
    src: ShownNode,
    dst: ShownNode,
    root: Matrix,
    fromWorld: Matrix,
): Vector3[] {
    const own = edge === undefined ? null : edgeInternals.lineInWorld(edge);
    if (own !== null) {
        return own;
    }

    return pulled === null
        ? rowLine(src, dst, root, fromWorld)
        : [pulled.from, pulled.back].map((p) => Vector3.TransformCoordinates(p, root));
}

/** A head drawn from the row table at rest, in graph-root's space: the line's start and back, and the head's frame. */
interface PulledHeadPlace {
    readonly head: PulledHead;
    readonly from: Vector3;
    readonly back: Vector3;
    readonly centre: Vector3;
    readonly direction: Vector3;
    readonly length: number;
}

/** Scratch for {@link pulledHeadDrawn}: the line's start, its tip and where it stops, x, y, z each. */
const pulledEnds = new Float64Array(9);

/**
 * Where an arrowhead pulled from the row table on renderPath "batched" is drawn (`ArrowCapBatch.placePulled`, step for
 * step): for a row line with a head, or an `Edge` whose head is pulled with its line (no cap of its own).
 * @param graph - The graph.
 * @param edge - The edge's `Edge`, or undefined for a row line.
 * @param style - Its style.
 * @param source - Its source row.
 * @param target - Its target row.
 * @returns The head's place, or null for an edge that draws no pulled head.
 */
function pulledHeadDrawn(
    graph: Graph,
    edge: Edge | undefined,
    style: EdgeStyleConfig,
    source: number,
    target: number,
): PulledHeadPlace | null {
    const rows: RowTable | null = graph.getRowTable();
    if (
        rows === null ||
        EdgeMesh.drawsNoCap(style.arrowHead) ||
        (edge !== undefined &&
            (edge.arrowCap !== null || !edge.isPulled || !edge.drawnCaps.some((cap) => cap.end === "arrowHead")))
    ) {
        return null;
    }

    const head = pulledHeadOf(style, EdgeMesh.drawsFlat(graph.getScene()));
    const scale = head === null ? 0 : roundRowsEnds(rows, source, target, head.look, pulledEnds);
    if (head === null || scale === 0) {
        return null;
    }

    const e = pulledEnds;
    const tip = new Vector3(e[3], e[4], e[5]);
    const direction = tip.subtract(new Vector3(e[0], e[1], e[2]));
    const span = direction.length();
    if (span !== 0) {
        direction.scaleInPlace(1 / span);
    }

    const length = head.look.size * scale;
    return {
        head,
        from: new Vector3(e[0], e[1], e[2]),
        back: new Vector3(e[6], e[7], e[8]),
        centre: tip.subtract(direction.scale(head.look.centreBackAt(length))),
        direction,
        length,
    };
}

/**
 * A pulled head's shape, as the billboard shader draws its batch's mesh at its place ({@link capPlace}'s frame).
 * @param graph - The graph.
 * @param place - Where the head is.
 * @param style - Its edge's style, for its color.
 * @param root - graph-root's world matrix.
 * @param camera - The camera.
 * @returns The shape, or none when the head is not drawn.
 */
function pulledHeadShapes(
    graph: Graph,
    place: PulledHeadPlace,
    style: EdgeStyleConfig,
    root: Matrix,
    camera: Camera,
): FigureDrawing["caps"][number][] {
    const { head } = place;
    if (head.opacity <= 0) {
        return [];
    }

    const { mesh } = pulledHeadBatch(head, graph.getScene());
    const centre = Vector3.TransformCoordinates(place.centre, root);
    const forward = Vector3.TransformNormal(place.direction, root).normalize();
    const size = Vector3.TransformNormal(new Vector3(place.length, 0, 0), root).length();
    const frame = billboardFrame(centre, forward, size, camera);
    const color = style.arrowHead?.color ?? style.line?.color;
    return [
        {
            triangles: meshTriangles(graph, mesh, frame),
            fill: typeof color === "string" ? color : "#FFFFFF",
            opacity: head.opacity,
        },
    ];
}

/**
 * The billboard shader's frame (FilledArrowRenderer, filledArrowVertexShader): along the line, across it facing the
 * camera, at the cap's length.
 * @param centre - The cap's center in the world.
 * @param forward - Its unit direction along the line.
 * @param size - Its length.
 * @param camera - The camera.
 * @returns Where a vertex of the cap's mesh is drawn.
 */
function billboardFrame(
    centre: Vector3,
    forward: Vector3,
    size: number,
    camera: Camera,
): (x: number, y: number, z: number) => Vector3 {
    let right = Vector3.Cross(forward, camera.globalPosition.subtract(centre).normalize());
    if (right.lengthSquared() < 1e-12) {
        right = Vector3.Cross(forward, Math.abs(forward.y) < 0.99 ? Vector3.Up() : Vector3.Right());
    }

    right.normalize();
    const up = Vector3.Cross(right, forward);
    return (x, y, z) =>
        centre.add(forward.scale(x).addInPlace(up.scale(y)).addInPlace(right.scale(z)).scaleInPlace(size));
}

/**
 * A straight line between two nodes' centers, each end stopped at its node's outline when the node is translucent.
 * @param src - The source node.
 * @param dst - The target node.
 * @param root - graph-root's world matrix, the space a node is measured in.
 * @param fromWorld - Its inverse.
 * @returns The line's two ends in the world.
 */
function rowLine(src: ShownNode, dst: ShownNode, root: Matrix, fromWorld: Matrix): Vector3[] {
    const a = Vector3.TransformCoordinates(src.centre, fromWorld);
    const b = Vector3.TransformCoordinates(dst.centre, fromWorld);
    const stop = (end: ShownNode, from: Vector3, to: Vector3): Vector3 =>
        end.measure === null
            ? end.centre
            : Vector3.TransformCoordinates(edgeInternals.seenThroughStop(end.measure, from, to), root);
    return [stop(src, a, b), stop(dst, b, a)];
}

/**
 * An edge's arrow caps as the canvas draws them: each cap's own triangles, placed as its batch's
 * shader or its slot's matrix places them, then projected. Heads, tails, middle caps and stacks.
 * @param graph - The graph.
 * @param edge - The edge.
 * @param style - Its style, for each cap's color and an open cap's inside color.
 * @param camera - The camera.
 * @returns The caps, each its inside (when it has a fill) before its frame.
 */
function edgeCaps(graph: Graph, edge: Edge, style: EdgeStyleConfig, camera: Camera): FigureDrawing["caps"][number][] {
    const caps: [EdgeCapEnd, ArrowCap | null][] = [
        ["arrowHead", edge.arrowCap],
        ...edge.arrowHeadStackCaps.map((cap): [EdgeCapEnd, ArrowCap] => ["arrowHead", cap]),
        ["arrowTail", edge.arrowTailCap],
        ...edge.arrowTailStackCaps.map((cap): [EdgeCapEnd, ArrowCap] => ["arrowTail", cap]),
        ["arrowMiddleHead", edge.arrowMiddleHeadCap],
        ["arrowMiddleTail", edge.arrowMiddleTailCap],
    ];
    return caps.flatMap(([end, cap]) => (cap === null ? [] : capShapes(graph, cap, style, end, camera)));
}

/**
 * One cap's shapes: its inside when it has a fill, then its frame or whole shape.
 * @param graph - The graph.
 * @param cap - The cap.
 * @param style - Its edge's style.
 * @param end - Which of the edge's caps it is drawn for: a stacked cap is its end's.
 * @param camera - The camera.
 * @returns The shapes, none for a hidden cap; an image cap's picture.
 */
function capShapes(
    graph: Graph,
    cap: ArrowCap,
    style: EdgeStyleConfig,
    end: EdgeCapEnd,
    camera: Camera,
): FigureDrawing["caps"][number][] {
    const opacity = cap.visibility;
    const mesh = cap.batchMesh;
    if (cap.isDisposed() || opacity <= 0 || mesh === null) {
        return [];
    }
    if (cap.name === "arrow-2d-image") {
        return capPicture(graph, cap, mesh, camera, opacity);
    }
    const triangles = capTriangles(graph, cap, mesh, camera);
    const arrow = style[end];
    const color = arrow?.color ?? style.line?.color;
    const out: FigureShape[] = [];
    // An open cap with a fill has its inside's triangles first (FilledArrowRenderer.splitInside).
    const inside = mesh.subMeshes.length > 1 ? ((mesh.metadata as { capFill?: number } | null)?.capFill ?? 0) / 3 : 0;
    if (inside > 0 && typeof arrow?.fillColor === "string") {
        out.push({ triangles: triangles.slice(0, inside), fill: arrow.fillColor, opacity });
    }
    if (triangles.length > inside) {
        out.push({ triangles: triangles.slice(inside), fill: typeof color === "string" ? color : "#FFFFFF", opacity });
    }
    return out;
}

/**
 * An image cap's picture where the canvas draws it: its quad's corners (`EdgeMesh.createImageCap`: the picture's
 * top-left, top-right, bottom-right, bottom-left) on screen.
 * @param graph - The graph.
 * @param cap - The cap.
 * @param mesh - Its batch's mesh, whose material holds the picture.
 * @param camera - The camera.
 * @param opacity - How opaque it is drawn.
 * @returns The picture, or none when the cap is hidden.
 */
function capPicture(graph: Graph, cap: ArrowCap, mesh: Mesh, camera: Camera, opacity: number): FigurePicture[] {
    const texture = mesh.material instanceof StandardMaterial ? mesh.material.diffuseTexture : null;
    const place = capPlace(cap, mesh, camera);
    const p = mesh.getVerticesData("position");
    if (!(texture instanceof Texture) || texture.url === null || place === null || !p || p.length < 12) {
        return [];
    }
    const screen = (i: number): Point2 => {
        const at = graph.worldToScreen(place(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]));
        return [at.x, at.y];
    };
    return [{ picture: { src: texture.url, corners: [screen(0), screen(1), screen(3)] }, opacity }];
}

/**
 * Where a vertex of a cap's mesh is drawn in the world, as its batch's shader or its slot's matrix places it.
 * @param cap - The cap.
 * @param mesh - Its batch's mesh: its shape at scale 1, tip at the origin, pointing along +X.
 * @param camera - The camera.
 * @returns The placement, or null when the cap is hidden.
 */
function capPlace(cap: ArrowCap, mesh: Mesh, camera: Camera): ((x: number, y: number, z: number) => Vector3) | null {
    const slot = cap.transform;
    if (slot.m[15] === 0) {
        return null;
    }
    const world = slot.multiply(mesh.getWorldMatrix());
    const look = cap.drawnAppearance;
    if (look === null) {
        // A 2D cap, an image cap or the 3D sphere-dot: its geometry under its slot's matrix.
        return (x, y, z) => Vector3.TransformCoordinates(new Vector3(x, y, z), world);
    }
    return billboardFrame(world.getTranslation(), look.direction.normalizeToNew(), look.size, camera);
}

/**
 * One cap's triangles on screen, in its mesh's index order.
 * @param graph - The graph.
 * @param cap - The cap.
 * @param mesh - Its batch's mesh: its shape at scale 1, tip at the origin, pointing along +X.
 * @param camera - The camera.
 * @returns The triangles; none when the cap is hidden.
 */
function capTriangles(graph: Graph, cap: ArrowCap, mesh: Mesh, camera: Camera): Triangle[] {
    const place = capPlace(cap, mesh, camera);
    return place === null ? [] : meshTriangles(graph, mesh, place);
}

/**
 * A mesh's triangles on screen, each wound the same way, in its index order.
 * @param graph - The graph.
 * @param mesh - The mesh whose geometry is drawn.
 * @param place - Where a vertex of it is in the world.
 * @returns The triangles.
 */
function meshTriangles(graph: Graph, mesh: Mesh, place: (x: number, y: number, z: number) => Vector3): Triangle[] {
    const positions = mesh.getVerticesData("position");
    const indices = mesh.getIndices();
    if (!positions || !indices) {
        return [];
    }
    const screen: Point2[] = [];
    for (let i = 0; i < positions.length; i += 3) {
        const p = graph.worldToScreen(place(positions[i], positions[i + 1], positions[i + 2]));
        screen.push([p.x, p.y]);
    }
    const triangles: Triangle[] = [];
    for (let i = 0; i + 2 < indices.length; i += 3) {
        const a = screen[indices[i]];
        const b = screen[indices[i + 1]];
        const c = screen[indices[i + 2]];
        const turn = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
        // One winding for all, so a cap's triangles fill as one shape and an open cap keeps its hole.
        triangles.push(turn < 0 ? [a, c, b] : [a, b, c]);
    }
    return triangles;
}

/**
 * The border a node batch draws for a row with no `Node` (issue #10928), as {@link nodeRings} reads a `Node`'s: the
 * border source's triangles about the row's place, turned and scaled as the graph root draws them.
 * @param graph - The graph.
 * @param row - The row.
 * @param centre - Where the row is drawn, in the world.
 * @returns The ring, or none.
 */
function rowRing(graph: Graph, row: number, centre: Vector3): FigureShape[] {
    const mesh = graph.getNodeBatches()?.borderMeshOf(row) ?? null;
    const material = mesh?.material;
    if (mesh === null || !(material instanceof StandardMaterial) || material.alpha <= 0) {
        return [];
    }
    const root = mesh.parent?.computeWorldMatrix(true) ?? Matrix.IdentityReadOnly;
    const place = (x: number, y: number, z: number): Vector3 =>
        Vector3.TransformNormal(new Vector3(x, y, z), root).addInPlace(centre);
    const c = material.emissiveColor;
    return [
        {
            triangles: meshTriangles(graph, mesh, place),
            fill: rgb({ r: c.r * 255, g: c.g * 255, b: c.b * 255 }),
            opacity: material.alpha,
        },
    ];
}

/**
 * A node's border and outer border as the canvas draws them: each ring's triangles, placed by its
 * instance (turned to the camera for a solid in 3D), in its material's color.
 * @param graph - The graph.
 * @param node - The node, or null for a row drawn with no `Node`, whose border its batch draws.
 * @param row - The node's row.
 * @param centre - Where the row is drawn, in the world.
 * @returns The rings, border first.
 */
function nodeRings(graph: Graph, node: Node | null, row: number, centre: Vector3): FigureShape[] {
    if (node === null) {
        return rowRing(graph, row, centre);
    }
    const { border, outerBorder } = nodeInternals.drawn(node);
    const out: FigureShape[] = [];
    for (const ring of [border, outerBorder]) {
        const material = ring?.material;
        if (
            !(ring instanceof InstancedMesh) ||
            !ring.isEnabled() ||
            !ring.isVisible ||
            !(material instanceof StandardMaterial) ||
            material.alpha <= 0
        ) {
            continue;
        }
        const world = ring.computeWorldMatrix(true);
        const place = (x: number, y: number, z: number): Vector3 =>
            Vector3.TransformCoordinates(new Vector3(x, y, z), world);
        const triangles = meshTriangles(graph, ring.sourceMesh, place);
        const c = material.emissiveColor;
        out.push({ triangles, fill: rgb({ r: c.r * 255, g: c.g * 255, b: c.b * 255 }), opacity: material.alpha });
    }
    return out;
}

/**
 * A node's glyph (`node.glyph`, a character or icon drawn on its face) as text where the canvas draws it: centered
 * on the glyph's mesh, the font's size measured on screen from the mesh's own ink box.
 * @param graph - The graph.
 * @param node - The node.
 * @returns The text, or undefined when the node draws no glyph.
 */
function nodeGlyph(graph: Graph, node: Node): FigureText | undefined {
    const { decorations, drawnStyle } = nodeInternals.drawn(node);
    const glyph = drawnStyle?.glyph;
    const mesh = decorations.find((m) => m instanceof InstancedMesh && m.sourceMesh.name === "node-glyph");
    const text = glyph?.text ?? "";
    if (!(mesh instanceof InstancedMesh) || text === "" || !mesh.isEnabled() || !mesh.isVisible) {
        return undefined;
    }
    const ink = (mesh.sourceMesh.metadata as Partial<NodeDecorationMetadata> | null)?.nodePieces?.[0]?.box;
    if (ink === undefined) {
        return undefined;
    }
    const world = mesh.computeWorldMatrix(true);
    const z = mesh.sourceMesh.getVerticesData("position")?.[2] ?? 0;
    const centre = graph.worldToScreen(Vector3.TransformCoordinates(new Vector3(0, 0, z), world));
    const top = graph.worldToScreen(Vector3.TransformCoordinates(new Vector3(0, ink.y1, z), world));
    const size = Math.hypot(top.x - centre.x, top.y - centre.y) * 2;
    if (size <= 0) {
        return undefined;
    }
    return {
        x: centre.x,
        y: centre.y,
        lines: [text],
        size,
        font: glyph?.font ?? "sans-serif",
        weight: String(glyph?.weight ?? 400),
        style: "normal",
        color: glyph?.color ?? "#000000",
    };
}

/**
 * A node's words: its glyph, then its label.
 * @param graph - The graph.
 * @param node - The node, or null for a row drawn with no `Node`, which draws neither.
 * @param camera - The camera.
 * @param css - CSS pixels per render pixel.
 * @returns The texts it shows.
 */
function nodeTexts(graph: Graph, node: Node | null, camera: Camera, css: number): FigureText[] {
    if (node === null) {
        return [];
    }
    return [nodeGlyph(graph, node), labelText(node.label, graph, camera, css)].filter(
        (t): t is FigureText => t !== undefined,
    );
}

/**
 * Reads the picture the last frame drew into a {@link FigureDrawing}.
 * @param graph - The graph.
 * @param options - The figure's options.
 * @returns The drawing.
 */
function figureDrawing(graph: Graph, options: FigureOptions = {}): FigureDrawing {
    const { scene } = graph;
    const camera = scene.activeCamera;
    if (!camera) {
        throw captureError("E_CAPTURE_FAILED", "No active camera in scene", { media: "figure" });
    }
    const engine = scene.getEngine();
    const css = engine.getHardwareScalingLevel();
    const width = engine.getRenderWidth() * css;
    const height = engine.getRenderHeight() * css;
    const view = scene.getViewMatrix();
    const painter = graph.getStylePainter();
    const depthOf = (p: Vector3): number => Vector3.TransformCoordinates(p, view).z;

    const shown = new Map<number, ShownNode>();
    const nodes: { depth: number; shape: FigureShape }[] = [];
    const texts: FigureText[] = [];
    const batches = graph.getNodeBatches();
    // Read off the row tables, so a row drawn with no `Node` gets none built for it (#8204).
    for (const spot of graph.drawnNodeSpots()) {
        const { at, node, column, row } = spot;
        if (!at.visible) {
            continue;
        }
        shown.set(row, { at, centre: spot.centre, measure: node ?? column });
        const color = (node ?? column)?.drawnInstanceColor ??
            painter.nodePaint(row)?.color ?? { r: 255, g: 255, b: 255, a: 1 };
        const opacity = node?.drawnOpacity ?? (column === null ? 1 : (batches?.columnOpacityOf(column) ?? 1));
        const paint = { fill: rgb(color), opacity: color.a * opacity };
        const depth = depthOf(spot.centre);
        nodes.push({ depth, shape: { ...nodeOutline(graph, spot), ...paint } });
        for (const ring of nodeRings(graph, node, row, spot.centre)) {
            nodes.push({ depth, shape: ring });
        }
        // ponytail: a glyph is drawn with the labels, over every node, not under a nearer node that covers it.
        texts.push(...nodeTexts(graph, node, camera, css));
    }
    // Far first, so a nearer node covers a farther one as it does on the canvas; a stable sort,
    // so a node's rings stay over it.
    nodes.sort((a, b) => b.depth - a.depth);

    const caps: FigureDrawing["caps"][number][] = [];
    const edges = edgeLines(graph, shown, camera, css, texts, caps);

    const { sections, position } = resolveLegend(graph, options.legend);
    const bg = scene.clearColor;
    return {
        width,
        height,
        ...(options.transparentBackground === true || bg.a === 0
            ? {}
            : { background: rgb({ r: bg.r * 255, g: bg.g * 255, b: bg.b * 255 }) }),
        edges,
        caps,
        nodes: nodes.map((n) => n.shape),
        texts,
        ...(sections.length > 0 ? { legend: { sections, position, ...legendSize(sections) } } : {}),
    };
}

/**
 * Draws the graph as it is on the canvas now into a vector figure.
 * @param graph - The graph, its picture final.
 * @param options - What to draw and where it goes.
 * @returns The figure.
 */
export async function exportFigure(graph: Graph, options: FigureOptions = {}): Promise<FigureResult> {
    const format = options.format ?? "svg";
    if (format !== "svg" && format !== "pdf") {
        throw captureError("E_BAD_COMMAND", "Unknown figure format", { field: "format", value: String(format) });
    }
    const drawing = figureDrawing(graph, options);
    const key = legendMarks(drawing.legend, drawing.width, drawing.height);
    const blob =
        format === "pdf"
            ? new Blob([figurePdf(drawing, key, await readPictures(drawing))], { type: "application/pdf" })
            : new Blob([figureSvg(drawing, key)], { type: "image/svg+xml" });
    const download = options.download === true;
    if (download) {
        downloadBlob(blob, options.downloadFilename ?? `graph.${format}`);
    }
    return { blob, width: drawing.width, height: drawing.height, downloaded: download };
}
