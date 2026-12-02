/**
 * The graphty side of the style fidelity harness: what a mounted `<graphty-element>` DREW, as the
 * scene description of `graph-io/test/fidelity/scene.ts`. Every scored value is read off the
 * renderer's scene graph (`drawn-scene.ts`): mesh boxes projected through the camera, material and
 * instance colors, the outline and glow layers, label planes, edge line batches and arrow caps.
 * What the style ASKED for (`styles.explain`) rides along per element as `requested`, a diagnostic
 * the comparer never scores, so a miss can be told apart as a mapping bug (asked for the wrong
 * thing) or a rendering bug (asked for the right thing and drew another).
 *
 * Precedence, so a drawn value nobody can see does not pass:
 * - a node wholly behind another opaque node (inside its screen box and farther from the camera)
 *   is not visible, and nor are its fill and its label: a group drawn over its members hides them;
 * - a fill covered by an outline or glow whose inner rim reaches across the node, or on a node
 *   under one pixel across, or a transparent one (an unfilled shape that draws only its outline),
 *   is no visible fill (null);
 * - a label inside its node's box and behind the node's front face (occluded) is not visible; a
 *   label drawn small is visible, and its size is judged by `fontSize`.
 *
 * Lengths are render pixels; the comparer fits one similarity transform on node centers and
 * expresses every length in reference units with its scale. The vocabulary maps are unit-tested in
 * Node (`extract-scene.test.ts`); the reader runs in the browser (`fidelity.test.ts`).
 */
import type { GraphSnapshot } from "@graphty/graph-format";

import { resample } from "../../../graph-io/test/fidelity/compare";
import { canCarry } from "../../../graph-io/test/fidelity/routes";
import {
    type ArrowClass,
    type LineStyle,
    PROPERTIES,
    type Property,
    type Scene,
    type SceneEdge,
    type SceneGroup,
    type SceneNode,
    type ShapeClass,
} from "../../../graph-io/test/fidelity/scene";
import { channelDescriptor } from "../../catalog";
import type { Graphty } from "../../index.js";
import { polygonPoints } from "../../src/meshes/shapeOutlines";
import { childrenOf } from "../../src/session/styles/fileStyles/translate";
import type { DrawnEdge, DrawnGraph, DrawnNode, ScreenBox } from "./drawn-scene";
import { insideFigure } from "./oracle/primitives";

/**
 * What the graphty side cannot read off the drawn scene. A property here is scored "unmeasurable
 * (gap)" by the comparer, which counts as a fail. Delete an entry when the reader gains it.
 */
export const GRAPHTY_GAPS: readonly { property: Property; reason: string }[] = [];

/** graphty-element's node shapes, as the 2D class a reader sees from above. */
const SHAPES: ReadonlyMap<string, ShapeClass> = new Map<string, ShapeClass>([
    ["sphere", "ellipse"],
    ["icosphere", "ellipse"],
    ["geodesic", "ellipse"],
    ["goldberg", "ellipse"],
    ["capsule", "ellipse"],
    ["cylinder", "ellipse"],
    ["torus", "ellipse"],
    ["box", "rect"],
    ["octahedron", "diamond"],
    ["triangular_prism", "triangle"],
    ["tetrahedron", "triangle"],
    ["hexagonal_prism", "hexagon"],
    ["dodecahedron", "octagon"],
    ["icosahedron", "star"],
    // The flat shapes, drawn exactly.
    ["ellipse", "ellipse"],
    ["rectangle", "rect"],
    ["round-rectangle", "roundrect"],
    ["diamond", "diamond"],
    ["triangle", "triangle"],
    ["hexagon", "hexagon"],
    ["octagon", "octagon"],
    ["star", "star"],
    ["parallelogram", "parallelogram"],
    // a box with curved corners and a cylinder seen from the side read as rounded rectangles; a
    // rounded polygon is a curved shape of no class
    ["barrel", "roundrect"],
    ["database", "roundrect"],
]);

/** The node mesh names that are shapes; a mesh built under another name is read by its node's shape. */
const SHAPE_NAMES: ReadonlySet<string> = new Set(SHAPES.keys());

/**
 * The shape class of a graphty-element node shape, matching how the file-style import maps a
 * file's shapes onto meshes (`src/session/styles/fileStyles/shapes.ts`) in reverse.
 * @param shape - the `node.shape` value
 * @returns the class; "other" for a shape with no 2D counterpart
 */
export function shapeClassOf(shape: unknown): ShapeClass {
    return (typeof shape === "string" ? SHAPES.get(shape) : undefined) ?? "other";
}

/**
 * The shape class a node's style asks for: a polygon of three corners (`node.shapePoints`) asks for a triangle, as
 * vis-network's triangles are drawn, and a star-shaped one (`isStar`) for a star; any other polygon stays "other", the class the references give the free-form
 * polygons of DOT, GML and yEd.
 * @param shape - its `node.shape`
 * @param points - its `node.shapePoints`
 * @returns the class
 */
export function askedShapeClass(shape: unknown, points: unknown): ShapeClass {
    const corners = shape === "polygon" ? polygonPoints(typeof points === "string" ? points : undefined) : null;
    if (corners?.length === 3) {
        return "triangle";
    }
    return corners !== null && isStar(corners) ? "star" : shapeClassOf(shape);
}

/**
 * Whether a polygon is a star: five or more points, its corners alternately far from and near its middle, the near
 * ones under 0.8 of the far ones' reach (yEd's star5, star6 and star8, read as polygons). A rounded or wavy outline
 * (a cloud) has many more corners, or no such steady alternation.
 * @param corners - its corners
 * @returns whether it is
 */
function isStar(corners: readonly (readonly number[])[]): boolean {
    const n = corners.length;
    if (n < 10 || n > 24 || n % 2 !== 0) {
        return false;
    }
    const [cx, cy] = [0, 1].map((k) => corners.reduce((sum, p) => sum + p[k], 0) / n);
    const reach = corners.map(([x, y]) => Math.hypot(x - cx, y - cy));
    const [even, odd] = [0, 1].map((k) => reach.filter((_, i) => i % 2 === k));
    const under = (near: number[], far: number[]): boolean => Math.max(...near) < 0.8 * Math.min(...far);
    return under(odd, even) || under(even, odd);
}

/**
 * The shape class of a polygon node, from its corners as a reader tells them apart: by how many
 * there are, and four as a rectangle when three sit on their box's corners, else a diamond.
 * @param points - the polygon's `shape.points`
 * @param drawn - the box it is drawn in on screen, so a corner counts as on its box's corner within 2% of the box's
 * longer side, as the oracle's outlines are classed (associate.ts `shapeOf`); without it the corners are taken as drawn
 * at their own scale
 * @returns the class; "rect", the box graphty draws, without usable corners
 */
export function polygonClassOf(
    points: string | undefined,
    drawn?: Pick<ScreenBox, "x0" | "y0" | "x1" | "y1">,
): ShapeClass {
    const corners = polygonPoints(points);
    if (corners === null) {
        // without usable corners graphty draws the node's box (shapeOutlines.flatShapeOutline)
        return "rect";
    }
    if (corners.length === 4) {
        const xs = corners.map(([x]) => x);
        const ys = corners.map(([, y]) => y);
        const [spanX, spanY] = [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
        // the corners stretched to the drawn box: a node is drawn its own width and height, not square
        const [w, h] = drawn === undefined ? [spanX, spanY] : [drawn.x1 - drawn.x0, drawn.y1 - drawn.y0];
        const slack = 0.02 * Math.max(w, h);
        const near = (v: number, ends: readonly number[], scale: number): boolean =>
            ends.some((e) => Math.abs(v - e) * scale < slack);
        const onBox = corners.filter(
            ([x, y]) =>
                near(x, [Math.min(...xs), Math.max(...xs)], spanX > 0 ? w / spanX : 1) &&
                near(y, [Math.min(...ys), Math.max(...ys)], spanY > 0 ? h / spanY : 1),
        ).length;
        // as the oracle's outlines are classed (associate.ts): a diamond touches its box at no corner, and a
        // parallelogram or a trapezium, at one or two, is neither (a skewed Graphviz polygon, dot-real-crazy
        // "8th Edition", with one corner 1% of its width off its box's)
        if (onBox >= 3) {
            return "rect";
        }
        return onBox === 0 ? "diamond" : "other";
    }
    if (corners.length > 8 && fillsBoxRounded(corners)) {
        return "roundrect";
    }
    if (isStar(corners)) {
        return "star";
    }
    return (
        ({ 3: "triangle", 6: "hexagon", 8: "octagon" } as Partial<Record<number, ShapeClass>>)[corners.length] ??
        "other"
    );
}

/**
 * Whether a polygon of many points is a curve as the oracle's outlines read as a rounded rectangle (associate.ts,
 * `curvedShapeOf`): it fills most of its box and has no corner on the box's.
 * @param points - its points
 * @returns whether it is
 */
function fillsBoxRounded(points: readonly (readonly number[])[]): boolean {
    const xs = points.map(([x]) => x);
    const ys = points.map(([, y]) => y);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const on = (v: number, a: number, b: number): boolean => Math.abs(v - a) < 1e-3 || Math.abs(v - b) < 1e-3;
    const area = points.reduce((sum, [x, y], i) => {
        const [nx, ny] = points[(i + 1) % points.length];
        return sum + x * ny - nx * y;
    }, 0);
    return (
        Math.abs(area / 2) > 0.86 * (x1 - x0) * (y1 - y0) && !points.some(([x, y]) => on(x, x0, x1) && on(y, y0, y1))
    );
}

const ARROWS: Readonly<Record<string, ArrowClass | "none">> = {
    none: "none",
    normal: "filled-triangle",
    inverted: "filled-triangle",
    vee: "filled-triangle",
    "open-normal": "open-triangle",
    "hollow-vee": "open-triangle",
    diamond: "diamond",
    "open-diamond": "diamond",
    dot: "circle",
    "sphere-dot": "circle",
    "open-dot": "circle",
    tee: "tee",
};

/**
 * The arrow class of a graphty-element arrowhead, with the same folding the reference extractors
 * use (a filled arrowhead of any outline is filled-triangle; open and filled diamonds and circles
 * are one class).
 * @param arrow - the `edge.arrowHead` or `edge.arrowTail` value
 * @returns the class
 */
export function arrowClassOf(arrow: unknown): ArrowClass | "none" {
    if (arrow === undefined || arrow === null) {
        return "none";
    }
    return (typeof arrow === "string" ? ARROWS[arrow] : undefined) ?? "other";
}

/** The 3D arrow meshes' names (FilledArrowRenderer), as the arrowhead each draws. */
const ARROW_MESHES: Readonly<Record<string, ArrowClass>> = {
    "filled-triangle-arrow": "filled-triangle",
    "filled-vee-arrow": "filled-triangle",
    "filled-open-normal-arrow": "open-triangle",
    "filled-hollow-vee-arrow": "open-triangle",
    "filled-diamond-arrow": "diamond",
    "filled-circle-arrow": "circle",
    "filled-open-circle-arrow": "circle",
    "sphere-dot-arrow-3d": "circle",
    "filled-tee-arrow": "tee",
};

/**
 * The arrow class of a drawn arrowhead, from the name of the mesh its batch draws: a 2D head is
 * `arrow-2d-<arrow type>`, a 3D one a named mesh.
 * @param name - the cap's mesh name (`Edge.drawnCaps[].name`)
 * @returns the class
 */
export function capClassOf(name: string): ArrowClass | "none" {
    const flat = /^arrow-2d-(.+)$/.exec(name);
    return flat ? arrowClassOf(flat[1]) : (ARROW_MESHES[name] ?? "other");
}

/**
 * The line style of a graphty-element edge pattern.
 * @param style - the `edge.style` value
 * @returns the style
 */
export function lineStyleOf(style: unknown): LineStyle {
    if (style === undefined || style === "solid") {
        return "solid";
    }
    if (style === "dash") {
        return "dashed";
    }
    return style === "dot" ? "dotted" : "other";
}

type LabelPositionClass = NonNullable<SceneNode["label"]>["position"];

/**
 * The scene's label position class of a graphty-element label location.
 * @param location - the label style's `location` (graphty-element's default is "top")
 * @returns the class
 */
export function labelPositionOf(location: unknown): LabelPositionClass {
    // against a side or in a corner inside the node is still inside it
    if (typeof location === "string" && location.startsWith("inside-")) {
        return "inside";
    }
    switch (location ?? "top") {
        case "center":
            return "inside";
        case "top":
            return "above";
        case "bottom":
            return "below";
        case "left":
            return "left";
        case "right":
            return "right";
        default:
            return "other";
    }
}

/**
 * Splits a color as a style channel carries it -- a ColorValue (`{ hex, a }`), `#rgb`,
 * `#rrggbb` or `#rrggbbaa` -- into the scene's lowercase `#rrggbb` and an alpha.
 * @param value - the channel value
 * @returns the color and alpha, or null when it is not a hex color
 */
export function colorOf(value: unknown): { hex: string; alpha: number } | null {
    const text = typeof value === "object" && value !== null && "hex" in value ? value.hex : value;
    if (typeof text !== "string") {
        return null;
    }
    const match = /^#?([\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.exec(text.trim());
    if (!match) {
        return null;
    }
    let digits = match[1].toLowerCase();
    if (digits.length <= 4) {
        digits = digits.replace(/./g, "$&$&");
    }
    const alpha = digits.length === 8 ? Number.parseInt(digits.slice(6), 16) / 255 : 1;
    return { hex: `#${digits.slice(0, 6)}`, alpha };
}

/**
 * A channel's requested value: the merged style when a layer wrote it, otherwise the catalog's
 * published default.
 * @param merged - `explain().merged`
 * @param name - the channel name
 * @returns the value, or undefined when neither has one
 */
function channel(merged: Readonly<Record<string, unknown>>, name: string): unknown {
    return merged[name] ?? channelDescriptor(name)?.default;
}

/** Where the scene came from; the reader fills in the rest. */
export interface GraphtyProvenance {
    version: string;
    command: string;
    sourceSha256: string;
}

const round = (x: number): number => Math.round(x * 1000) / 1000;

/** Half a render pixel: how far a box may poke past another and still count as inside it. */
const INSIDE_SLACK = 0.5;

/** The least fill opacity that hides what is behind it. */
const OPAQUE = 0.99;

/**
 * Whether one screen box lies wholly inside another.
 * @param inner - the box that may be inside
 * @param outer - the box that may hold it
 * @returns true when every side of inner is within outer
 */
function boxInside(inner: ScreenBox, outer: ScreenBox): boolean {
    return (
        inner.x0 >= outer.x0 - INSIDE_SLACK &&
        inner.x1 <= outer.x1 + INSIDE_SLACK &&
        inner.y0 >= outer.y0 - INSIDE_SLACK &&
        inner.y1 <= outer.y1 + INSIDE_SLACK
    );
}

/**
 * The 2D class of a drawn node's shape, as a reader sees it from above.
 * @param d - the drawn node
 * @returns the class
 */
const drawnShapeClass = (d: DrawnNode): ShapeClass =>
    d.shapeType === "polygon"
        ? polygonClassOf(d.polygon, d.box)
        : shapeClassOf(SHAPE_NAMES.has(d.meshName) ? d.meshName : d.shapeType);

/**
 * Points around the ellipse a screen box holds, every 22.5 degrees.
 * @param b - the box
 * @returns the points
 */
const ellipsePoints = (b: ScreenBox): number[][] =>
    Array.from({ length: 16 }, (_, k) => [
        (b.x0 + b.x1) / 2 + ((b.x1 - b.x0) / 2) * Math.cos((k * Math.PI) / 8),
        (b.y0 + b.y1) / 2 + ((b.y1 - b.y0) / 2) * Math.sin((k * Math.PI) / 8),
    ]);

/**
 * Whether one screen box lies wholly under a node's outline: under its box for a shape that fills its box, else
 * under the ellipse its box holds. A shape with empty corners (a Pajek man's figure, a star) does not hide a node
 * drawn in a corner of its box (pajek-synth-vertices: man 24 beside man 32's arm, inside his box), so a figure with a
 * dent covers what lies under its own outline (`DrawnNode.figure`). ponytail: the ellipse stands for every other
 * shape that is no rectangle; a small node under a diamond's or a triangle's corner of that
 * ellipse is counted hidden although it shows. A round node is covered when its own outline is, not its box's corners:
 * a disc drawn just inside a bigger one shows nothing (json-graphology-synth n1 under n11).
 * @param node - the node that may be covered
 * @param outer - the covering node
 * @returns true when the outline covers every corner of the box, or every point of a round node's outline
 */
function coveredBy(node: DrawnNode, outer: DrawnNode): boolean {
    const inner = node.box;
    if (!boxInside(inner, outer.box)) {
        return false;
    }
    const kind = drawnShapeClass(outer);
    if (kind === "rect" || kind === "roundrect") {
        return true;
    }
    const { box: b } = outer;
    const [cx, cy, rx, ry] = [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, (b.x1 - b.x0) / 2, (b.y1 - b.y0) / 2];
    const corners =
        drawnShapeClass(node) === "ellipse"
            ? ellipsePoints(inner)
            : [
                  [inner.x0, inner.y0],
                  [inner.x1, inner.y0],
                  [inner.x0, inner.y1],
                  [inner.x1, inner.y1],
              ];
    // a figure (Pajek's man) covers what lies under its own outline, its edges already in pixels
    const { figure } = outer;
    if (figure !== undefined) {
        return corners.every(([x, y]) => insideFigure(figure, { cx: 0, cy: 0, w: 2, h: 2 }, [x, y], INSIDE_SLACK));
    }
    return corners.every(([x, y]) => Math.hypot((x - cx) / (rx + INSIDE_SLACK), (y - cy) / (ry + INSIDE_SLACK)) <= 1);
}

/** Two node fronts this close in depth, in world units, are at one depth. */
const SAME_DEPTH = 1e-6;

/**
 * For each drawn node, the node that hides it: a visible, opaque node whose outline covers the
 * whole of its box (`coveredBy`) and whose front is nearer the camera than its own. A group drawn
 * in front of its members hides every one of them this way.
 * @param nodes - what was drawn, by id
 * @returns the hiding node's id, by the hidden node's id; a node nothing hides is absent
 */
export function occluders(nodes: ReadonlyMap<string, DrawnNode>): Map<string, string> {
    const out = new Map<string, string>();
    const covers = [...nodes].filter(([, b]) => b.visible && b.fillDrawn !== null && b.fillOpacity >= OPAQUE);
    const order = new Map([...nodes.keys()].map((id, k) => [id, k]));
    // two fronts at one depth (a flat drawing of a file's z, pajek-1crn v27 inside v28) pass the depth test in the
    // order they are drawn, the graph's: the later one shows over the earlier
    const inFront = (other: string, b: DrawnNode, id: string, a: DrawnNode): boolean =>
        b.box.near < a.box.near - SAME_DEPTH ||
        (Math.abs(b.box.near - a.box.near) <= SAME_DEPTH && (order.get(other) ?? 0) > (order.get(id) ?? 0));
    for (const [id, a] of nodes) {
        const hit = covers.find(([other, b]) => other !== id && inFront(other, b, id, a) && coveredBy(a, b));
        if (hit !== undefined) {
            out.set(id, hit[0]);
        }
    }
    return out;
}

/**
 * The groups as drawn: every visible node whose screen box holds the whole box of a visible node,
 * with the visible leaf nodes (nodes holding no other) inside it as its members, the way the
 * reference extractors list a group's members (its leaf descendants). A group drawn over its
 * members shows none of them, so it has no members and is not a group here; nor is a node that is
 * not drawn (an expanded Cytoscape group's own node, which graph-io marks hidden).
 * @param scene - the scene's nodes, with their visibility already decided
 * @param nodes - what was drawn, by id
 * @param declared - the nodes the graph nests others in, when only those can be groups: the
 *     reference extractors read a group off the file's containment (a yEd group, a Cytoscape.js
 *     compound parent, a Graphviz cluster), never off a plain node drawn round a smaller one; omitted,
 *     every node holding another is one, as a drawing with no ids shows it
 * @returns the groups
 */
export function groupsOf(
    scene: readonly SceneNode[],
    nodes: ReadonlyMap<string, DrawnNode>,
    declared?: ReadonlySet<string>,
): SceneGroup[] {
    const visible = scene.filter((n) => n.visible);
    const inside = new Map(
        scene.map((g) => {
            // out to the node's size: a border drawn inside it (or centered on it) shrinks the fill the box measures,
            // and a group's members sit inside its size, not inside that fill
            const drawn = nodes.get(g.id);
            const grow = drawn ? borderInset(drawn) : 0;
            const growUp = drawn ? (drawn.insetYPx ?? grow) : 0;
            const box = drawn
                ? {
                      ...drawn.box,
                      x0: drawn.box.x0 - grow,
                      y0: drawn.box.y0 - growUp,
                      x1: drawn.box.x1 + grow,
                      y1: drawn.box.y1 + growUp,
                  }
                : undefined;
            const held = box
                ? visible.filter((n) => {
                      const own = nodes.get(n.id)?.box;
                      return n !== g && own !== undefined && boxInside(own, box);
                  })
                : [];
            return [g, held] as const;
        }),
    );
    const leaves = new Set(visible.filter((n) => (inside.get(n) ?? []).length === 0));
    return scene.flatMap((g) => {
        const box = nodes.get(g.id)?.box;
        const members = (inside.get(g) ?? []).filter((n) => leaves.has(n));
        if (!box || members.length === 0 || !g.visible || (declared !== undefined && !declared.has(g.id))) {
            return [];
        }
        return [
            {
                id: g.id,
                members: members.map((n) => n.id),
                bbox: { x: box.x0, y: box.y0, w: box.x1 - box.x0, h: box.y1 - box.y0 },
                fill: g.fill,
                border: g.border.color,
                label: g.label?.visible === true ? g.label.text : null,
            },
        ];
    });
}

/**
 * Where a label sits relative to its node, from their boxes on screen.
 * @param label - the label's screen box
 * @param node - the node's screen box and center
 * @returns the position class
 */
function labelPlace(label: ScreenBox, node: DrawnNode): LabelPositionClass {
    const cx = (label.x0 + label.x1) / 2;
    const cy = (label.y0 + label.y1) / 2;
    const b = node.box;
    if (cx >= b.x0 && cx <= b.x1 && cy >= b.y0 && cy <= b.y1) {
        return "inside";
    }
    const dx = cx - node.x;
    const dy = cy - node.y;
    if (Math.abs(dy) >= Math.abs(dx)) {
        return dy < 0 ? "above" : "below";
    }
    return dx < 0 ? "left" : "right";
}

/**
 * The border a node shows: its border ring when it has one, else the outline (highlight layer) drawn around it, else
 * none. A glow is a blurred halo, not a border: a reader sees no line round the node there.
 * @param d - what the renderer drew
 * @returns the border
 */
function drawnBorderOf(d: DrawnNode): SceneNode["border"] {
    if (d.border !== null) {
        const { style } = d.border;
        const kept: LineStyle = style === "solid" || style === "dashed" || style === "dotted" ? style : "other";
        return { color: d.border.color, width: d.border.widthPx, style: kept };
    }
    return d.ring?.kind === "outline"
        ? { color: d.ring.color, width: d.ring.reachPx, style: "solid" }
        : { color: null, width: 0, style: "solid" };
}

/**
 * How far a node's border drew its fill in from its size, in screen pixels: its whole width inside the size, half of
 * it centered on the size, nothing outside it.
 * @param d - what the renderer drew
 * @returns the inset on each side
 */
export function borderInset(d: Pick<DrawnNode, "insetPx">): number {
    return d.insetPx;
}

/**
 * One node as drawn, with the precedence rules applied, and what its style asked for.
 * @param id - the node id
 * @param d - what the renderer drew
 * @param merged - the node's merged requested style
 * @param hiddenBy - the node drawn in front of all of it, or null
 * @returns the scene node
 */
export function sceneNode(
    id: string,
    d: DrawnNode,
    merged: Readonly<Record<string, unknown>>,
    hiddenBy: string | null,
): SceneNode {
    const w = d.box.x1 - d.box.x0;
    const h = d.box.y1 - d.box.y0;
    // the node's size: its fill, out by as far as its border drew the fill in from its size
    const size = 2 * borderInset(d);
    const sizeUp = 2 * (d.insetYPx ?? borderInset(d));
    const { ring } = d;
    // The highlight layer's stroke and the glow layer's bloom both draw over the rim of the mesh
    // as far as they reach; reaching across the whole node, they cover the fill.
    const covered = ring !== null && ring.inner && 2 * ring.reachPx >= Math.min(w, h);
    const subPixel = Math.min(w, h) < 1;
    const visible = d.visible && hiddenBy === null;
    // a table's words are its label, as the source program's scene records them
    const label = d.label ?? d.tableLabel ?? null;
    // inside the node's size, not only its fill: a polygon's fill drawn in from its outline is far smaller than its box
    const across = size / 2;
    const up = sizeUp / 2;
    const sized = { ...d.box, x0: d.box.x0 - across, x1: d.box.x1 + across, y0: d.box.y0 - up, y1: d.box.y1 + up };
    const place = label ? labelPlace(label.box, { ...d, box: sized }) : "other";
    const occluded =
        label !== null && place === "inside" && !label.onTop && (label.box.near + label.box.far) / 2 > d.box.near;
    // a label a reader could see, whether or not it is enabled now, at any size: how small it is drawn is `fontSize`'s
    // to judge, in the reference's units, and a cut-off in render pixels would fail its text, color and place too for a
    // label drawn in proportion in a frame that shrinks the whole drawing (cx-ddram's 1 pt labels)
    const labelShown = label !== null && d.shown && (hiddenBy === null || label.onTop) && !occluded;
    const requestedFill = colorOf(channel(merged, "node.color"));
    const opacity = channel(merged, "node.opacity");
    const labelStyle = (merged["node.labelStyle"] ?? {}) as Readonly<Record<string, unknown>>;
    return {
        id,
        x: d.x,
        y: d.y,
        w: w + size,
        h: h + sizeUp,
        shape: drawnShapeClass(d),
        fill: visible && !covered && !subPixel && d.fillOpacity > 0 ? d.fillDrawn : null,
        fillOpacity: d.fillOpacity,
        border: drawnBorderOf(d),
        label:
            label === null
                ? null
                : {
                      text: label.text,
                      fontSize: label.fontPx,
                      color: label.color,
                      position: place,
                      // a label is drawn whatever its node's fill: an unfilled group still shows it, and one drawn on
                      // top of everything shows over the node that hides its own (Gephi's, gexf-cns-wos n5)
                      visible: labelShown && label.enabled,
                  },
        visible,
        z: -d.box.near,
        requested: {
            size: channel(merged, "node.size"),
            shape: askedShapeClass(channel(merged, "node.shape"), merged["node.shapePoints"]),
            fill: requestedFill?.hex ?? null,
            fillOpacity: (typeof opacity === "number" ? opacity : 1) * (requestedFill?.alpha ?? 1),
            borderColor: colorOf(merged["node.borderColor"] ?? merged["node.outline"])?.hex ?? null,
            labelColor: colorOf(labelStyle.color ?? channel(merged, "node.labelColor"))?.hex ?? null,
            fontSize: labelStyle.sizePx ?? channel(merged, "node.labelSize"),
            labelPosition: labelPositionOf(labelStyle.location),
        },
        drawn: {
            screenW: round(w),
            screenH: round(h),
            fillDrawn: d.fillDrawn,
            fillCovered: covered,
            subPixel,
            instanceColor: d.instanceColor,
            ring: ring ? { ...ring, reachPx: round(ring.reachPx) } : null,
            border: d.border ? { ...d.border, widthPx: round(d.border.widthPx) } : null,
            labelFontPx: label ? round(label.fontPx) : null,
            labelOccluded: occluded,
            // shown but for its size rule (`DrawnLabel.sizeRule`), which another framing may meet
            labelHiddenBySize: labelShown && label?.sizeRule?.hidden === true,
            hiddenBy,
        },
    };
}

/** The file-style rule that draws each node a file nests others in behind its members. */
const GROUPS_RULE = "node.groups";

const MAX_PATH_POINTS = 65;

const PATTERN_STYLES: Readonly<Record<string, LineStyle>> = { dash: "dashed", dot: "dotted" };

/**
 * The line style of a drawn edge, by its pattern's name; a dash pattern whose every element is no longer than the line is
 * wide draws dots (a dot shorter than the line is wide is drawn as a short square-ended dash, `EdgeMesh.joinedPattern`).
 * @param d - what the renderer drew
 * @returns the style
 */
function drawnStyleOf(d: DrawnEdge): LineStyle {
    if (d.pattern === null) {
        return "solid";
    }
    const on = d.dashPx?.filter((_, i) => i % 2 === 0) ?? [];
    if (d.pattern === "dash" && on.length > 0 && on.every((len) => len <= d.thicknessPx)) {
        return "dotted";
    }
    return PATTERN_STYLES[d.pattern] ?? "other";
}

/**
 * One edge as drawn, and what its style asked for.
 * @param record - the edge's id and ends
 * @param record.id - the edge id
 * @param record.source - the source node id
 * @param record.target - the target node id
 * @param d - what the renderer drew
 * @param merged - the edge's merged requested style
 * @returns the scene edge
 */
function sceneEdge(
    record: { id: string; source: string; target: string },
    d: DrawnEdge,
    merged: Readonly<Record<string, unknown>>,
): SceneEdge {
    const capAt = (end: "arrowHead" | "arrowTail"): ArrowClass | "none" => {
        const cap = d.caps.find((c) => c.end === end);
        return cap ? capClassOf(cap.name) : "none";
    };
    const color = colorOf(channel(merged, "edge.color"));
    const opacity = channel(merged, "edge.opacity");
    const width = channel(merged, "edge.width");
    const label = merged["edge.label"];
    return {
        ...record,
        // ponytail: the comparer resamples every path to THRESHOLDS.pathSamples points anyway; a
        // curve drawn as thousands of slots would otherwise make each scene tens of megabytes.
        points: d.points.length > MAX_PATH_POINTS ? resample(d.points, MAX_PATH_POINTS) : d.points,
        curved: d.kind === "curve",
        color: d.color ?? "#000000",
        opacity: d.opacity,
        width: d.thicknessPx,
        style: drawnStyleOf(d),
        arrow: { source: capAt("arrowTail"), target: capAt("arrowHead") },
        label: d.label?.enabled === true && d.label.text !== "" ? d.label.text : null,
        requested: {
            edgeColor: color?.hex ?? null,
            edgeOpacity: (typeof opacity === "number" ? opacity : 1) * (color?.alpha ?? 1),
            edgeWidth: width,
            lineStyle: lineStyleOf(channel(merged, "edge.style")),
            arrows: {
                source: arrowClassOf(channel(merged, "edge.arrowTail")),
                target: arrowClassOf(channel(merged, "edge.arrowHead")),
            },
            edgeLabel: typeof label === "string" && label !== "" ? label : null,
        },
        drawn: {
            kind: d.kind,
            thicknessPx: round(d.thicknessPx),
            caps: d.caps.map((c) => ({ end: c.end, name: c.name, sizePx: round(c.sizePx) })),
            pathPoints: d.points.length,
        },
    };
}

/**
 * Each edge's id for the reference-scene comparer: "<source>-><target>", with "#k" for the k-th parallel edge of that
 * pair in the graph's order, the form the references give an edge the program names no other way
 * (`references/cyrest.mjs`, `yed_gml.py`).
 *
 * Never the record's `id`: that is graphty-element's own counter (0, 1, 2 ... in load order), not the file's edge id,
 * and the comparer pairs edges by id first. A counter that happened to equal a reference's numeric file id for another
 * edge of the same pair (cyjs-genemania: graphty's counter 98 is one of the three edges between 97 and 94, the file's
 * edge 98 another) paired graphty's edge with the wrong one of the pair and judged its color and width against a
 * sibling's (#8200). The oracle scorecard keeps the counters: it pairs by geometry and names extras by them.
 * @param records - the edges, in the graph's order
 * @returns each record's comparer id, by its element id
 */
export function comparerEdgeIds(
    records: readonly { id: string; source: unknown; target: unknown }[],
): Map<string, string> {
    const seen = new Map<string, number>();
    const ids = new Map<string, string>();
    for (const record of records) {
        const key = `${String(record.source)}->${String(record.target)}`;
        const k = seen.get(key) ?? 0;
        seen.set(key, k + 1);
        ids.set(record.id, k === 0 ? key : `${key}#${String(k)}`);
    }
    return ids;
}

/**
 * The nodes a graph nests others in (graph-io's `parent` or `parents` column), by id: the ones the reference
 * extractors read groups off.
 * @param snapshot - the graph
 * @returns their ids
 */
export function nestingNodes(snapshot: GraphSnapshot): Set<string> {
    return new Set([...childrenOf(snapshot).keys()].map((row) => String(snapshot.ids.idOf(row))));
}

/**
 * Builds the scene from what was drawn. Call `readDrawn(element.graph)` after
 * `waitForStableFrame()` and hand its result here.
 * @param element - the mounted element, for its records and the requested styles
 * @param drawn - what the renderer drew
 * @param provenance - the element's version, how it was loaded, and the sample's hash
 * @returns the scene
 */
export function extractScene(element: Graphty, drawn: DrawnGraph, provenance: GraphtyProvenance): Scene {
    const { session } = element;
    // `explain().merged` is typed ResolvedStyle, which no entry point exports; read as a record.
    const styleOf = (target: { node: string } | { edge: string }): Readonly<Record<string, unknown>> =>
        session.styles.explain(target).merged;
    const hidden = occluders(drawn.nodes);
    const nodes: SceneNode[] = [];
    // the nodes the file nests others in: the file styles draw each behind its members by the "node.groups" rule
    // (`fileStyles/translate.ts`), which matches the file's containment (graph-io's `parent` or `parents` column);
    // that rule's name is gone once the file's layers are folded to the cap (`fileStyles/fold.ts`;
    // dot-synth-edges-clusters), so the containment is read off the data too
    const declared = nestingNodes(session.data.snapshot());
    for (const record of session.data.nodes()) {
        const id = String(record.id);
        const d = drawn.nodes.get(id);
        if (d !== undefined) {
            const explained = session.styles.explain({ node: id });
            nodes.push(sceneNode(id, d, explained.merged, hidden.get(id) ?? null));
            if (explained.contributions.some((c) => c.name === GROUPS_RULE)) {
                declared.add(id);
            }
        }
    }
    const edges: SceneEdge[] = [];
    for (const record of session.data.edges()) {
        const d = drawn.edges.get(record.id);
        if (d !== undefined) {
            edges.push(
                sceneEdge(
                    { id: record.id, source: String(record.source), target: String(record.target) },
                    d,
                    styleOf({ edge: record.id }),
                ),
            );
        }
    }
    // A clear color with no alpha shows the page behind the canvas, which is white in the test page.
    const background = drawn.background.alpha < 0.01 ? "#ffffff" : drawn.background.hex;
    return {
        provenance: {
            side: "graphty",
            route: "graphty",
            tool: "graphty-element, read off its Babylon.js scene graph",
            generatedAt: new Date().toISOString(),
            ...provenance,
        },
        canCarry: canCarry("graphty", PROPERTIES),
        nodes,
        edges,
        groups: groupsOf(nodes, drawn.nodes, declared),
        annotations: drawn.annotations.map((a) => ({
            kind: a.kind,
            bbox: { x: a.box.x0, y: a.box.y0, w: a.box.x1 - a.box.x0, h: a.box.y1 - a.box.y0 },
            ...(a.text === undefined ? {} : { text: a.text }),
            ...(a.fill === undefined ? {} : { fill: a.fill }),
            ...(a.label === true ? { label: true as const } : {}),
            ...(a.heads === undefined
                ? {}
                : { heads: a.heads.map((h) => ({ x: h.x0, y: h.y0, w: h.x1 - h.x0, h: h.y1 - h.y0 })) }),
        })),
        background,
        gaps: [...GRAPHTY_GAPS],
    };
}
