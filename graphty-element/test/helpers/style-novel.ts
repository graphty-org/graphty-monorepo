/**
 * @file The novel style combination sweep (issue #10370, second sweep): node and edge settings drawn together
 * under viewing conditions the first sweep (style-matrix.ts) never used, judged only by mesh geometry and pixel
 * measurement against models computed from the settings. Pure: no browser, no scene. The browser runner
 * (test/browser/style-novel-matrix.test.ts) draws each case and hands frames, masks and mesh facts here.
 *
 * The spec this follows: tmp/style-novel/design/spec.md (in the repository root, not committed). Names that
 * differ from the spec, each for a reason the element gives:
 * - "circle" is drawn as `ellipse` and "square" as `rectangle` (NodeShapes has no circle or square; uniform
 *   extents make them one).
 * - outer "count3" sets `outerBorderOffset` 0.2 with the count: the rings are `offset` apart (NodeStyle
 *   outerBorder.count), and at offset 0 three rings of one color are one band no measurement can split.
 * - the glow color is not the spec's #FFBE00, which is the halo's color, and the raised border's light strip is
 *   not #FFFFFF, which is the white background: every color is a point of the 85-step lattice, so any two drawn
 *   colors are at least 85 apart (more than twice CLASS_DISTANCE).
 * - under sizeSpace screen the size is multiplied by 6, as the first sweep did: size 1 covers 3% of the view's
 *   height, too few pixels for a ring to be read.
 * - the dimensions outside a family's group that need a new element (engine, renderPath, antialias, canvas, dpr,
 *   nodeCount, renderOnDemand) take their first value: they vary in the pairwise backbone, in G6 and G7, and a
 *   random draw would remount the element on almost every case.
 */

import type { LayerSpec } from "../../src/catalog/types";
import { random } from "./style-matrix";

// ---------------------------------------------------------------------------------------------
// Dimensions
// ---------------------------------------------------------------------------------------------

/** Every dimension and its values, in generator order (a group's `dim:k` takes the first k). */
export const DIMS = {
    // node
    shape: [
        "circle",
        "box",
        "star",
        "sphere",
        "model-server",
        "round-rectangle",
        "square",
        "polygon-concave",
        "round-polygon",
        "cylinder",
        "torus",
        "model-fox",
    ],
    border: ["none", "outside", "inside", "screen", "zigzag", "center", "dotted", "double", "sinewave"],
    borderOpacity: ["1", "0.5", "0"],
    outer: ["none", "abut", "gap", "count3", "negative", "dashed", "translucent"],
    plate: ["none", "underlay", "overlay", "both", "underlay-ellipse", "overlay-round-rect", "underlay-translucent"],
    shadow: ["none", "offset", "blurred-translucent", "negative"],
    effects: ["none", "halo", "outline", "glow", "halo+outline", "halo+glow", "outline+glow", "all"],
    haloVariant: ["std", "wide", "translucent"],
    fillOpacity: ["1", "0.5", "0.1", "0"],
    fillPaint: ["solid", "equal-bg", "equal-border", "linear-gradient", "radial-gradient"],
    material: ["unlit", "lit", "flat", "wireframe"],
    size: ["1", "0.05", "0", "1-diameter", "1-uniform"],
    sizeSpace: ["scene", "pivot", "screen", "graph-default-screen"],
    extents: ["uniform", "wide", "thin-depth", "deep", "relative"],
    planar: ["false", "true"],
    meshDetail: ["full", "low", "3", "64"],
    shapeRotation: ["0", "30", "90", "-20"],
    corner: ["0", "0.1", "0.5", "exact", "fraction"],
    face: [
        "none",
        "image-contain",
        "image-cover-clip-none",
        "image-shape-none",
        "pie",
        "stripes",
        "chart-bar",
        "glyph",
        "parts-lines",
        "raised-border",
    ],
    order: ["default", "zIndex-neg", "drawOrder50", "onTop"],
    visible: ["true", "false"],
    labelLocation: ["none", "bottom", "top-right", "left", "center", "inside-top", "inside-bottom-left", "automatic"],
    labelBox: [
        "plain",
        "bg-border",
        "circle-translucent",
        "rotated-offset",
        "onTop",
        "xlabel",
        "table",
        "fit-inside",
        "fit-bounds-square",
    ],
    declutter: ["off", "degree", "minNodeScreenSize"],
    // edge
    edgeStyle: ["solid", "dash", "dot", "zigzag", "double", "contiguous-arrow", "sinewave"],
    edgeWidth: ["0.5", "8", "40", "min3"],
    arrow: ["none", "normal", "sphere-dot", "open-diamond", "crow", "tee", "half-barb", "stack", "directed-auto"],
    arrowSize: ["size1", "size2", "gap0.5"],
    edgeRoute: ["straight", "curvature", "bends-bezier", "arc", "fanned", "lift", "taper"],
    nodeGap: ["0", "gap0.5", "port-n"],
    edgeLayers: ["none", "outline", "underlay", "overlay", "gradient", "strands", "colorFrom"],
    edgeOpacity: ["1", "0.5", "blending", "fade"],
    edgeDrawOrder: ["0", "50", "100"],
    edgeLabel: ["none", "center-bg", "xlabel", "arrowHeadText"],
    // layers, state, graph
    layers: [
        "single",
        "two-full-override",
        "partial-border-override",
        "subset-selector",
        "removed-readded",
        "swapped-order",
    ],
    state: [
        "none",
        "hovered",
        "selected",
        "pinned",
        "selected+pinned",
        "selected+layer-halo-false",
        "selected+own-haloColor",
        "unhovered",
        "unselected",
    ],
    selectionStyle: ["default", "scale3-opacity0.5", "edge"],
    background: ["white", "black", "equal-fill", "dark-scheme", "skybox"],
    shaders: ["none", "node-shader", "edge-shader"],
    // viewing conditions
    view: ["2d", "3d"],
    zoom: ["far", "mid", "near", "extreme-far", "near-clip"],
    angle: ["0", "1", "2", "3", "4", "5", "6", "7", "8"],
    fov: ["0.8", "0.3", "1.5", "2.5"],
    roll: ["0", "0.5", "1.5708", "3.1416"],
    canvas: ["480x360", "200x800", "1600x300", "64x64", "333x211"],
    dpr: ["1", "1.5", "2", "3"],
    engine: ["webgl", "webgpu"],
    renderPath: ["objects", "batched", "batched-past-objectRows"],
    antialias: ["true", "false", "at-rest", "shader"],
    nodeCount: ["3", "500", "5000"],
    overlap: ["separate", "behind-line-of-sight", "intersecting", "co-located", "edge-in-front"],
    offCanvas: ["centered", "straddle-left", "mostly-off"],
    motion: ["fixed", "layout-running", "restyle-during-layout"],
    restyle: ["none", "A-B", "A-B-A", "border-add-remove", "shape-change"],
    dimSwitch: ["none", "2d-3d", "3d-2d-3d"],
    lighting: ["studio", "headlight", "matte", "flat"],
    renderOnDemand: ["false", "true"],
} as const satisfies Record<string, readonly string[]>;

/** A dimension's name. */
export type Dim = keyof typeof DIMS;
/** One value of every dimension. */
export type Row = Record<Dim, string>;

/** Every dimension name, in order. */
export const DIM_NAMES = Object.keys(DIMS) as Dim[];

/** The dimensions whose change needs a new element (spec section 3.5). */
export const MOUNT_DIMS: readonly Dim[] = [
    "engine",
    "renderPath",
    "antialias",
    "canvas",
    "dpr",
    "nodeCount",
    "renderOnDemand",
];

/** Every dimension at its first value. */
export const DEFAULT_ROW: Row = Object.fromEntries(DIM_NAMES.map((d) => [d, DIMS[d][0]])) as Row;

// ---------------------------------------------------------------------------------------------
// Constraints
// ---------------------------------------------------------------------------------------------

const SOLIDS = new Set(["box", "sphere", "cylinder", "torus"]);
const CURVED = new Set(["sphere", "cylinder", "torus"]);
const CORNERED = new Set(["box", "square", "round-rectangle"]);
const MODELS = new Set(["model-server", "model-fox"]);
/** The flat shapes of {@link DIMS}.shape: drawn as a slab. */
export const FLAT_SHAPES = new Set(["circle", "star", "round-rectangle", "square", "polygon-concave", "round-polygon"]);

/**
 * Whether a value of a dimension means anything in a row: an inapplicable value is repaired to the dimension's first
 * applicable value (spec section 3.4).
 * @param dim - The dimension.
 * @param value - Its value.
 * @param row - The rest of the row.
 * @returns True when it applies.
 */
export function applies(dim: Dim, value: string, row: Readonly<Row>): boolean {
    const first = DIMS[dim][0];
    if (value === first) {
        return true;
    }
    switch (dim) {
        case "fov":
        case "roll":
            return row.view === "3d";
        case "planar":
            return SOLIDS.has(row.shape);
        case "extents":
            return value === "thin-depth" || value === "deep" ? SOLIDS.has(row.shape) : !MODELS.has(row.shape);
        case "meshDetail":
            return CURVED.has(row.shape);
        case "corner":
            return CORNERED.has(row.shape);
        case "face":
            return !MODELS.has(row.shape);
        case "shapeRotation":
            return FLAT_SHAPES.has(row.shape);
        case "haloVariant":
            return row.effects.includes("halo") || row.effects === "all" || row.state.includes("selected");
        case "nodeCount":
            return value !== "5000" || row.renderPath !== "objects";
        case "renderPath":
            return row.nodeCount !== "5000" || value !== "objects";
        case "labelBox":
        case "declutter":
            return row.labelLocation !== "none";
        case "labelLocation":
            return true;
        case "arrowSize":
            return row.arrow !== "none";
        case "edgeLabel":
            return value !== "arrowHeadText" || row.arrow !== "none";
        case "arrow":
            return true;
        case "selectionStyle":
            return row.state.includes("selected") || row.state === "unselected";
        case "state":
            // real input needs node a on the canvas, drawn and big enough to be hit
            return (
                row.offCanvas === "centered" &&
                row.visible === "true" &&
                row.size !== "0" &&
                row.size !== "0.05" &&
                row.zoom !== "extreme-far" &&
                row.zoom !== "near-clip" &&
                row.overlap !== "co-located" &&
                row.fillOpacity !== "0" &&
                row.material !== "wireframe"
            );
        default:
            return true;
    }
}

/** The dimensions an applies() rule of a dimension reads, so repair knows what it may change. */
const READS: Partial<Record<Dim, readonly Dim[]>> = {
    fov: ["view"],
    roll: ["view"],
    planar: ["shape"],
    extents: ["shape"],
    meshDetail: ["shape"],
    corner: ["shape"],
    face: ["shape"],
    shapeRotation: ["shape"],
    haloVariant: ["effects", "state"],
    nodeCount: ["renderPath"],
    renderPath: ["nodeCount"],
    labelBox: ["labelLocation"],
    declutter: ["labelLocation"],
    arrowSize: ["arrow"],
    edgeLabel: ["arrow"],
    selectionStyle: ["state"],
    state: ["offCanvas", "visible", "size", "zoom", "overlap", "fillOpacity", "material"],
};

/**
 * Every dimension whose value does not apply in a row.
 * @param row - The row.
 * @returns The dimensions.
 */
export function violations(row: Readonly<Row>): Dim[] {
    return DIM_NAMES.filter((d) => !applies(d, row[d], row));
}

/**
 * Repair a row: each inapplicable value not in `fixed` goes to its dimension's first value; a fixed one that does
 * not apply has the dimensions its rule reads moved (when they are not fixed) to the first value that makes it apply.
 * @param row - The row.
 * @param fixed - The dimensions that must keep their values.
 * @returns The repaired row, or null when the fixed values cannot all apply.
 */
export function repair(row: Readonly<Row>, fixed: ReadonlySet<Dim> = new Set()): Row | null {
    const out = { ...row };
    // a dimension moved to make a fixed one apply is held too, so a later pass mends what it needs instead of undoing it
    const held = new Set(fixed);
    for (let pass = 0; pass < 8; pass++) {
        const bad = violations(out);
        if (bad.length === 0) {
            return out;
        }
        for (const d of bad) {
            if (applies(d, out[d], out)) {
                continue;
            }
            if (!held.has(d)) {
                out[d] = DIMS[d][0];
                continue;
            }
            if (!mend(out, d, held)) {
                return null;
            }
        }
    }
    return violations(out).length === 0 ? out : null;
}

/**
 * Move the free dimensions a held dimension's rule reads so its value applies: one of them to the first value that
 * does it, else every one of them to its first value (a rule over several, like state's).
 * @param out - The row, changed.
 * @param d - The held dimension.
 * @param held - The dimensions that may not move, grown by what moves.
 * @returns Whether it applies now.
 */
function mend(out: Row, d: Dim, held: Set<Dim>): boolean {
    const free = (READS[d] ?? []).filter((r) => !held.has(r));
    for (const r of free) {
        for (const v of DIMS[r]) {
            const trial = { ...out, [r]: v };
            if (applies(d, trial[d], trial)) {
                out[r] = v;
                held.add(r);
                return true;
            }
        }
    }
    const trial = { ...out };
    for (const r of free) {
        trial[r] = DIMS[r][0];
    }
    if (!applies(d, trial[d], trial)) {
        return false;
    }
    Object.assign(out, trial);
    for (const r of free) {
        held.add(r);
    }
    return true;
}

// ---------------------------------------------------------------------------------------------
// Generator
// ---------------------------------------------------------------------------------------------

/**
 * Every set of `t` indices out of `n`, in order.
 * @param n - How many.
 * @param t - Set size.
 * @returns The sets.
 */
export function choose(n: number, t: number): number[][] {
    if (t === 0) {
        return [[]];
    }
    const out: number[][] = [];
    for (let last = t - 1; last < n; last++) {
        for (const head of choose(last, t - 1)) {
            out.push([...head, last]);
        }
    }
    return out;
}

/** A dimension and how many of its values a group takes. */
interface Taken {
    dim: Dim;
    count: number;
}

/**
 * Parse a group's dimension list (`dim` or `dim:k`).
 * @param names - The list.
 * @returns Each dimension and its value count.
 */
function taken(names: readonly string[]): Taken[] {
    return names.map((n) => {
        const [dim, k] = n.split(":") as [Dim, string | undefined];
        return { dim, count: k === undefined ? DIMS[dim].length : Number(k) };
    });
}

/** How many random starts the greedy covering tries per row. */
const TRIES = 3;

/** A tuple's code: its set's index, then each value in base 16 (no dimension has 16 values). */
function codeOf(setIndex: number, set: readonly number[], values: readonly number[]): number {
    let code = setIndex;
    for (const i of set) {
        code = code * 16 + values[i];
    }
    return code;
}

/**
 * Every `t`-tuple over `dims` some valid row can hold (repair keeps its values), as codes.
 * @param dims - The dimensions and their counts.
 * @param t - The strength.
 * @param base - The row the other dimensions start from.
 * @returns The satisfiable tuples' codes.
 */
export function satisfiableTuples(dims: readonly Taken[], t: number, base: Readonly<Row>): Set<number> {
    const out = new Set<number>();
    choose(dims.length, t).forEach((set, s) => {
        let combos: number[][] = [[]];
        for (const i of set) {
            combos = combos.flatMap((c) => Array.from({ length: dims[i].count }, (_, v) => [...c, v]));
        }
        for (const combo of combos) {
            const row = { ...base };
            const fixed = new Set<Dim>();
            const values = new Array<number>(dims.length).fill(0);
            set.forEach((i, k) => {
                row[dims[i].dim] = DIMS[dims[i].dim][combo[k]];
                fixed.add(dims[i].dim);
                values[i] = combo[k];
            });
            if (repair(row, fixed) !== null) {
                out.add(codeOf(s, set, values));
            }
        }
    });
    return out;
}

/**
 * The tuples a set of rows covers, as codes over a group's dimensions.
 * @param names - The group's dimensions (`dim` or `dim:k`).
 * @param t - The strength.
 * @param rows - The rows.
 * @returns The codes.
 */
export function coveredTuples(names: readonly string[], t: number, rows: readonly Row[]): Set<number> {
    const dims = taken(names);
    const sets = choose(dims.length, t);
    const out = new Set<number>();
    for (const row of rows) {
        const values = dims.map((d) => (DIMS[d.dim] as readonly string[]).indexOf(row[d.dim]));
        sets.forEach((set, s) => {
            if (set.every((i) => values[i] >= 0 && values[i] < dims[i].count)) {
                out.add(codeOf(s, set, values));
            }
        });
    }
    return out;
}

/**
 * The tuples a group must cover: every satisfiable one.
 * @param names - The group's dimensions.
 * @param t - The strength.
 * @returns The codes.
 */
export function requiredTuples(names: readonly string[], t: number): Set<number> {
    return satisfiableTuples(taken(names), t, DEFAULT_ROW);
}

/**
 * A covering array of strength `t` over a group of dimensions, under the constraints: every satisfiable t-tuple of
 * their values is in some row. Greedy, as style-matrix.ts `covering`: each row starts from an uncovered tuple, each
 * other group dimension takes the value that covers most of what is left (among values that repair cleanly), the
 * dimensions outside the group come from `fill`, and the row is repaired with the group's values fixed.
 * @param names - The group's dimensions (`dim` or `dim:k`).
 * @param t - The strength.
 * @param seed - The generator's seed.
 * @param fill - The values of the dimensions outside the group, for the n-th row.
 * @returns The rows.
 */
export function coveringRows(names: readonly string[], t: number, seed: number, fill: (n: number) => Row): Row[] {
    const dims = taken(names);
    const sets = choose(dims.length, t);
    const uncovered = satisfiableTuples(dims, t, DEFAULT_ROW);
    const next = random(seed);
    const fixedDims = new Set(dims.map((d) => d.dim));
    const rows: Row[] = [];
    while (uncovered.size > 0) {
        const [start] = uncovered;
        // decode the starting tuple: its set, then its values
        let code = start;
        const setIndex = Math.floor(code / 16 ** t);
        const startSet = sets[setIndex];
        const pinned = new Map<number, number>();
        for (let k = t - 1; k >= 0; k--) {
            pinned.set(startSet[k], code % 16);
            code = Math.floor(code / 16);
        }
        const outside = fill(rows.length);
        const toRow = (vals: readonly number[]): Row => {
            const row = { ...outside };
            dims.forEach((d, i) => {
                row[d.dim] = DIMS[d.dim][vals[i]];
            });
            return row;
        };
        const gain = (vals: readonly number[]): number => {
            let g = 0;
            sets.forEach((set, s) => {
                if (set.every((i) => vals[i] < dims[i].count) && uncovered.has(codeOf(s, set, vals))) {
                    g++;
                }
            });
            return g;
        };
        const only = new Set([...pinned.keys()].map((i) => dims[i].dim));
        // a few random starts for the free values, keeping the row that covers most
        let row: Row | null = null;
        let rowGain = -1;
        for (let attempt = 0; attempt < TRIES; attempt++) {
            const values = dims.map((d, i) => pinned.get(i) ?? Math.floor(next() * d.count));
            dims.forEach((d, i) => {
                if (pinned.has(i)) {
                    return;
                }
                let best = values[i];
                let most = -1;
                for (let v = 0; v < d.count; v++) {
                    values[i] = v;
                    if (repair(toRow(values), fixedDims) === null) {
                        continue;
                    }
                    const g = gain(values);
                    if (g > most) {
                        most = g;
                        best = v;
                    }
                }
                values[i] = best;
            });
            const candidate = repair(toRow(values), fixedDims) ?? repair(toRow(values), only);
            if (candidate === null) {
                continue;
            }
            const g = gain(dims.map((d) => (DIMS[d.dim] as readonly string[]).indexOf(candidate[d.dim])));
            if (g > rowGain) {
                rowGain = g;
                row = candidate;
            }
        }
        if (row === null) {
            // unreachable: the starting tuple was satisfiable
            uncovered.delete(start);
            continue;
        }
        const drawn = dims.map((d) => (DIMS[d.dim] as readonly string[]).indexOf(row[d.dim]));
        let covered = 0;
        sets.forEach((set, s) => {
            if (set.every((i) => drawn[i] < dims[i].count) && uncovered.delete(codeOf(s, set, drawn))) {
                covered++;
            }
        });
        if (covered === 0) {
            uncovered.delete(start);
        }
        rows.push(row);
    }
    return rows;
}

/** The three-way groups (spec section 3.2): dimensions whose drawing mechanisms touch. */
export const GROUPS: Readonly<Record<string, readonly string[]>> = {
    G1: ["fillOpacity", "borderOpacity", "plate", "effects", "shadow", "overlap", "order", "edgeOpacity"],
    G2: ["effects", "haloVariant", "state", "selectionStyle", "layers", "border", "declutter"],
    G3: [
        "arrow",
        "arrowSize",
        "border",
        "outer",
        "plate",
        "edgeRoute",
        "nodeGap",
        "shapeRotation",
        "edgeStyle",
        "edgeWidth",
    ],
    G4: ["labelLocation", "labelBox", "border:5", "outer", "plate", "effects", "shadow", "shapeRotation", "sizeSpace"],
    G5: ["shape", "corner", "shapeRotation", "meshDetail", "extents", "planar", "border", "outer"],
    G6: ["view", "zoom", "angle", "fov", "roll", "canvas", "dpr", "sizeSpace", "border"],
    G7: ["engine", "renderPath", "antialias", "nodeCount", "shape:6", "border:5", "effects", "plate", "material"],
    G8: ["restyle", "dimSwitch", "motion", "renderOnDemand", "state", "layers", "visible", "border", "effects"],
    G9: ["background", "fillPaint", "material", "lighting", "effects", "shadow", "face"],
    G10: ["overlap", "offCanvas", "order", "plate", "effects", "zoom", "view", "edgeDrawOrder"],
    G11: ["edgeLayers", "edgeOpacity", "edgeDrawOrder", "edgeLabel", "edgeStyle", "arrow", "state", "shaders"],
};

/** Each family's name in ids. */
export const FAMILY_NAMES: Readonly<Record<string, string>> = {
    F1: "pairwise",
    G1: "transparency",
    G2: "effects-state-layers",
    G3: "arrows-trim",
    G4: "labels",
    G5: "outline-geometry",
    G6: "projection",
    G7: "parity",
    G8: "lifecycle",
    G9: "color-background",
    G10: "occlusion-region",
    G11: "edge-layers",
    E1: "arrow-shapes",
    E2: "edge-patterns",
    E3: "label-locations",
    E4: "border-patterns",
    E5: "models",
};

/** Settings a case carries beyond its row: the exhaustive families' long-list values. */
export interface Extra {
    /** Which exhaustive family the value is for. */
    kind?: "arrow" | "pattern" | "label" | "border" | "model";
    /** E1: the arrowHead type (or "middle", "tail", "image", "stack"); E2: the edge style; E3: the label location; E4: the border style; E5: the model. */
    value?: string;
    /** E1: the ring setup; E3: the decoration; E5: the variant. */
    setup?: string;
}

/** One case of the sweep. */
export interface NovelCase {
    id: string;
    family: string;
    row: Row;
    extra: Extra;
}

/**
 * The values of the dimensions outside a group for its n-th row: drawn from each dimension's values, the mount
 * dimensions at their first value (see the file comment).
 * @param seed - The seed.
 * @returns The fill.
 */
function filler(seed: number, still: readonly Dim[] = []): (n: number) => Row {
    const next = random(seed);
    return () => {
        const row = Object.fromEntries(DIM_NAMES.map((d) => [d, DIMS[d][Math.floor(next() * DIMS[d].length)]])) as Row;
        for (const d of [...MOUNT_DIMS, ...still]) {
            row[d] = DIMS[d][0];
        }
        return row;
    };
}

/**
 * The dimensions the parity family holds at their first value outside its group: parity draws one final state on two
 * elements, and a lifecycle (restyles, switches, a layout, input) cannot be replayed on the reference.
 */
const PARITY_STILL: readonly Dim[] = ["restyle", "dimSwitch", "motion", "state", "layers"];

/** Every arrowHead type the element draws (EdgeArrowTypes but none), and the E1 extras. */
export const ARROW_TYPES = [
    "normal",
    "inverted",
    "dot",
    "sphere-dot",
    "open-dot",
    "tee",
    "open-normal",
    "diamond",
    "open-diamond",
    "crow",
    "box",
    "half-open",
    "vee",
    "half-circle",
    "open-half-circle",
    "curve",
    "triangle-tee",
    "triangle-cross",
    "circle-triangle",
    "half-open-flipped",
    "open-box",
    "cross-delta",
    "open-cross-delta",
    "open-inverted",
    "half-barb",
    "half-barb-flipped",
] as const;

/** Every edge line pattern (EdgeLineTypes). */
export const EDGE_PATTERNS = [
    "solid",
    "dot",
    "star",
    "box",
    "dash",
    "diamond",
    "dash-dot",
    "sinewave",
    "zigzag",
    "double",
    "forward-slash",
    "backward-slash",
    "vertical-slash",
    "separate-arrow",
    "contiguous-arrow",
] as const;

/** Every label location (TextLocation). */
export const LABEL_LOCATIONS = [
    "top",
    "top-right",
    "top-left",
    "left",
    "center",
    "right",
    "bottom",
    "bottom-left",
    "bottom-right",
    "inside-top",
    "inside-bottom",
    "inside-left",
    "inside-right",
    "inside-top-left",
    "inside-top-right",
    "inside-bottom-left",
    "inside-bottom-right",
] as const;

/** Every node border style but solid (NodeBorderStyles). */
export const BORDER_STYLES = [
    "dashed",
    "dotted",
    "double",
    "dash-dot",
    "zigzag",
    "sinewave",
    "forward-slash",
    "backward-slash",
    "vertical-slash",
    "separate-arrow",
    "contiguous-arrow",
] as const;

/** The E5 models: assets/models and test/fixtures/models. */
export const E5_MODELS = ["server", "tree", "person", "box", "Fox", "police"] as const;

let memo: NovelCase[] | undefined;

/**
 * Every case, deterministic: the pairwise backbone, the three-way groups and the exhaustive families, sorted by
 * mount key so cases that share an element run together.
 * @returns The cases.
 */
export function novelCases(): NovelCase[] {
    if (memo !== undefined) {
        return memo;
    }
    const cases: NovelCase[] = [];
    const pad = (n: number): string => String(n).padStart(4, "0");
    // F1: every satisfiable pair over every dimension (no dimension outside the group, so nothing to fill)
    coveringRows(DIM_NAMES, 2, 10370, () => ({ ...DEFAULT_ROW })).forEach((row, n) => {
        cases.push({ id: `pairwise-${pad(n)}`, family: "pairwise", row, extra: {} });
    });
    Object.entries(GROUPS).forEach(([g, dims], k) => {
        const index = k + 1;
        coveringRows(dims, 3, 10370 + index, filler(20000 + index, g === "G7" ? PARITY_STILL : [])).forEach(
            (row, n) => {
                cases.push({ id: `${FAMILY_NAMES[g]}-${pad(n)}`, family: FAMILY_NAMES[g], row, extra: {} });
            },
        );
    });
    // near: a node about 75 device px across, so its rings and its core can be read
    const base = (view: string): Row => ({ ...DEFAULT_ROW, view, shape: "circle", zoom: "near" });
    for (const view of DIMS.view) {
        // E1: every arrow, plus a middle head, a tail and an image head, against three ring setups
        for (const value of [...ARROW_TYPES, "middle", "tail", "image"]) {
            for (const setup of ["outside", "screen", "outside+gap"]) {
                cases.push({
                    id: `arrow-shapes-${value}-${setup}-${view}`,
                    family: "arrow-shapes",
                    row: {
                        ...base(view),
                        border: setup === "screen" ? "screen" : "outside",
                        outer: setup === "outside+gap" ? "gap" : "none",
                    },
                    extra: { kind: "arrow", value, setup },
                });
            }
        }
        for (const value of EDGE_PATTERNS) {
            for (const arrow of ["none", "normal"]) {
                for (const route of ["straight", "curvature"]) {
                    cases.push({
                        id: `edge-patterns-${value}-${arrow}-${route}-${view}`,
                        family: "edge-patterns",
                        row: { ...base(view), border: "outside", arrow, edgeRoute: route },
                        extra: { kind: "pattern", value },
                    });
                }
            }
        }
        for (const value of LABEL_LOCATIONS) {
            for (const setup of ["border+gap", "underlay", "halo"]) {
                cases.push({
                    id: `label-locations-${value}-${setup}-${view}`,
                    family: "label-locations",
                    row: {
                        ...base(view),
                        border: setup === "border+gap" ? "outside" : "none",
                        outer: setup === "border+gap" ? "gap" : "none",
                        plate: setup === "underlay" ? "underlay" : "none",
                        effects: setup === "halo" ? "halo" : "none",
                        labelLocation: "bottom",
                    },
                    extra: { kind: "label", value, setup },
                });
            }
        }
        for (const value of BORDER_STYLES) {
            for (const setup of ["inside", "center", "outside"]) {
                for (const shape of ["circle", "square", "star"]) {
                    cases.push({
                        id: `border-patterns-${value}-${setup}-${shape}-${view}`,
                        family: "border-patterns",
                        row: { ...base(view), shape, border: setup },
                        extra: { kind: "border", value },
                    });
                }
            }
        }
        for (const model of E5_MODELS) {
            for (const deco of ["border", "halo", "outline", "border+halo"]) {
                for (const variant of ["contain-bounds", "stretch-origin", "turn90-up-z"]) {
                    cases.push({
                        id: `models-${model}-${deco}-${variant}-${view}`,
                        family: "models",
                        row: {
                            ...base(view),
                            shape: "sphere",
                            border: deco.includes("border") ? "outside" : "none",
                            effects: { outline: "outline", halo: "halo", "border+halo": "halo" }[deco] ?? "none",
                        },
                        extra: { kind: "model", value: model, setup: variant },
                    });
                }
            }
        }
    }
    const order = (c: NovelCase): string => [...MOUNT_DIMS.map((d) => c.row[d]), c.row.view].join("|");
    memo = cases.sort((a, b) => order(a).localeCompare(order(b)) || a.id.localeCompare(b.id));
    return memo;
}

/**
 * The key of the element a case needs: cases with the same key share one.
 * @param row - The case's row.
 * @returns The key.
 */
export function mountKey(row: Readonly<Row>): string {
    return MOUNT_DIMS.map((d) => `${d}=${row[d]}`).join(",");
}

/**
 * A spread of cases over every family, for a pilot: an even share from each family, evenly through its list.
 * @param cases - All cases.
 * @param total - How many to take.
 * @returns The pilot, in the cases' order.
 */
export function pilotOf(cases: readonly NovelCase[], total: number): NovelCase[] {
    const families = [...new Set(cases.map((c) => c.family))];
    const chosen = new Set<string>();
    families.forEach((family, f) => {
        const list = cases.filter((c) => c.family === family);
        // an even share, the remainder to the first families
        const per = Math.floor(total / families.length) + (f < total % families.length ? 1 : 0);
        for (let i = 0; i < per && i < list.length; i++) {
            chosen.add(list[Math.floor((i * list.length) / per)].id);
        }
    });
    return cases.filter((c) => chosen.has(c.id));
}

// ---------------------------------------------------------------------------------------------
// Colors
// ---------------------------------------------------------------------------------------------

/** An RGB color as bytes. */
export type Rgb = readonly [number, number, number];

/** The flat colors parts are painted, every one a point of the 85-step lattice. Node b paints {@link PALETTE_B}. */
export const PALETTE_A = {
    fill: [255, 0, 0],
    border: [85, 170, 0],
    outer: [0, 170, 0],
    underlay: [0, 255, 255],
    overlay: [0, 255, 85],
    shadow: [0, 0, 255],
    halo: [255, 170, 0],
    outline: [170, 0, 255],
    glow: [255, 255, 0],
    label: [0, 85, 85],
    labelBg: [170, 255, 170],
    fill2: [170, 0, 85],
    border2: [85, 85, 255],
    halo2: [255, 85, 170],
    label2: [85, 85, 0],
} as const satisfies Record<string, Rgb>;

/** Node b's colors: each of {@link PALETTE_A}'s turned to another lattice point, so two nodes can be told apart. */
export const PALETTE_B = {
    fill: [0, 170, 170],
    border: [170, 85, 255],
    outer: [255, 170, 255],
    underlay: [255, 0, 0 + 85],
    overlay: [255, 0, 170],
    shadow: [255, 255, 85],
    halo: [0, 85, 255],
    outline: [85, 255, 0],
    glow: [85, 0, 255],
    label: [255, 170, 170],
    labelBg: [85, 0, 85],
    fill2: [85, 255, 170],
    border2: [170, 170, 0],
    halo2: [0, 170, 85],
    label2: [170, 170, 255],
} as const satisfies Record<keyof typeof PALETTE_A, Rgb>;

/** Colors the edges and their layers and every face decoration paint. */
export const PALETTE_EDGE = {
    edge: [85, 85, 85],
    edgeOutline: [0, 170, 255],
    edgeUnderlay: [170, 255, 0],
    edgeOverlay: [255, 85, 0],
    gradientA: [170, 0, 0],
    gradientB: [0, 0, 170],
    strandA: [85, 0, 170],
    strandB: [170, 85, 0],
    edgeLabel: [0, 255, 170],
    edgeLabelBg: [255, 255, 170],
    raisedLight: [255, 170, 85],
    raisedDark: [170, 0, 170],
    glyph: [0, 255, 0],
    selectionDefault: [0, 119, 187],
    selectionSet: [170, 255, 255],
} as const satisfies Record<string, Rgb>;

/** Every background the sweep draws on, as bytes (skybox has no one color and is not listed). */
export const BACKGROUNDS: Readonly<Record<string, Rgb>> = {
    white: [255, 255, 255],
    black: [0, 0, 0],
    "dark-scheme": [16, 16, 16],
};

/**
 * Hex for a color.
 * @param c - The color.
 * @returns `#rrggbb`.
 */
export function hexOf(c: Rgb): string {
    return `#${c.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * The RGB distance between two colors.
 * @param a - One.
 * @param b - The other.
 * @returns The distance.
 */
export function distance(a: Rgb, b: Rgb): number {
    return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/** Every named color in use, for the separation check. */
export function allColors(): [string, Rgb][] {
    return [
        ...Object.entries(PALETTE_A).map(([k, v]): [string, Rgb] => [`a.${k}`, v]),
        ...Object.entries(PALETTE_B).map(([k, v]): [string, Rgb] => [`b.${k}`, v]),
        ...Object.entries(PALETTE_EDGE)
            .filter(([k]) => k !== "selectionDefault")
            .map(([k, v]): [string, Rgb] => [`e.${k}`, v]),
    ];
}

/** How many RGB units a classified pixel may be off its color (style-matrix.ts CLASS_DISTANCE). */
export const CLASS_DISTANCE = 40;

/** A palette color's class index: 0 is the background, 1 unknown or blended, then {@link allColors} in order. */
export const BG = 0;
export const MIXED = 1;

/**
 * Sort every pixel of a frame by its nearest drawn color, the background being whatever the empty frame shows at
 * that pixel: background within 2 per channel of the empty frame, a palette color within CLASS_DISTANCE, else mixed.
 * @param frame - RGBA, any row order (the empty frame must have the same).
 * @param empty - The same view with nothing drawn.
 * @param colors - The colors to classify by.
 * @returns One class per pixel: BG, MIXED, or 2 + the color's index in `colors`.
 */
export function classifyAgainst(
    frame: Uint8Array | Uint8ClampedArray,
    empty: Uint8Array | Uint8ClampedArray,
    colors: readonly Rgb[],
): Int16Array {
    const n = frame.length / 4;
    const out = new Int16Array(n);
    for (let p = 0; p < n; p++) {
        const i = p * 4;
        const r = frame[i];
        const g = frame[i + 1];
        const b = frame[i + 2];
        if (Math.abs(r - empty[i]) <= 2 && Math.abs(g - empty[i + 1]) <= 2 && Math.abs(b - empty[i + 2]) <= 2) {
            out[p] = BG;
            continue;
        }
        let best = MIXED;
        let bestD = CLASS_DISTANCE;
        for (let k = 0; k < colors.length; k++) {
            const c = colors[k];
            const d = Math.hypot(r - c[0], g - c[1], b - c[2]);
            if (d < bestD) {
                bestD = d;
                best = 2 + k;
            }
        }
        out[p] = best;
    }
    return out;
}

// ---------------------------------------------------------------------------------------------
// Settings to layers
// ---------------------------------------------------------------------------------------------

/** The amounts each value sets, in its channel's units. */
export const NOVEL_AMOUNTS = {
    borderWidth: 0.3,
    borderScreenWidth: 4,
    waveAmplitude: 1,
    wavePeriod: 4,
    outerWidth: 0.2,
    outerGap: 0.2,
    negativeOffset: -0.5,
    underlayPadding: 0.4,
    overlayPadding: 0.3,
    shadowOffset: 0.3,
    shadowBlur: 0.3,
    haloScale: 1.45,
    wideHaloScale: 3,
    outlineWidth: 4,
    glowStrength: 1,
    wideWidth: 1.6,
    screenSizeFactor: 6,
} as const;

/** World units per size unit under the default sizeMode (NODE_EXTENT_PER_SIZE). */
export const PER_SIZE = 1.5;

/** The URLs the runner resolves for files a case draws. */
export interface Assets {
    models: Readonly<Record<string, string>>;
    image: string;
    skybox: string;
}

/**
 * The node size a row draws.
 * @param row - The row.
 * @returns The size.
 */
export function sizeOfRow(row: Readonly<Row>): number {
    const base = ({ "0.05": 0.05, "0": 0 } as Record<string, number>)[row.size] ?? 1;
    const screen = row.sizeSpace === "screen" || row.sizeSpace === "graph-default-screen";
    return screen ? base * NOVEL_AMOUNTS.screenSizeFactor : base;
}

/**
 * The background color a row draws the frame on, when it is one color.
 * @param row - The row.
 * @returns The color, or null for the skybox.
 */
export function backgroundOf(row: Readonly<Row>): Rgb | null {
    if (row.background === "skybox") {
        return null;
    }
    if (row.background === "equal-fill") {
        return PALETTE_A.fill;
    }
    return BACKGROUNDS[row.background];
}

/**
 * The fill color a row asks for node a (or b), before layers above it.
 * @param row - The row.
 * @param palette - The node's palette.
 * @returns The color.
 */
export function fillColorOf(row: Readonly<Row>, palette: typeof PALETTE_A | typeof PALETTE_B): Rgb {
    if (row.fillPaint === "equal-bg") {
        return backgroundOf(row) ?? [255, 255, 255];
    }
    if (row.fillPaint === "equal-border") {
        return palette.border;
    }
    return palette.fill;
}

/**
 * The node channels a row sets for one node, in one palette.
 * @param row - The row.
 * @param palette - The palette.
 * @param assets - File URLs.
 * @param extra - The exhaustive families' extras.
 * @returns The channels.
 */
export function nodeSet(
    row: Readonly<Row>,
    palette: typeof PALETTE_A | typeof PALETTE_B,
    assets: Assets,
    extra: Extra = {},
): Record<string, unknown> {
    const set: Record<string, unknown> = {};
    const A = NOVEL_AMOUNTS;
    // shape
    const shapes: Record<string, string> = {
        circle: "ellipse",
        square: "rectangle",
        "polygon-concave": "polygon",
        "model-server": "sphere",
        "model-fox": "sphere",
    };
    set["node.shape"] = shapes[row.shape] ?? row.shape;
    if (row.shape === "polygon-concave" || row.shape === "round-polygon") {
        set["node.shapePoints"] = "0,1 1,-1 0,-0.4 -1,-1";
    }
    if (row.shape === "model-server") {
        set["node.model"] = assets.models.server;
    } else if (row.shape === "model-fox") {
        set["node.model"] = assets.models.Fox;
    }
    if (extra.kind === "model" && extra.value !== undefined) {
        set["node.model"] = assets.models[extra.value];
        if (extra.setup === "contain-bounds") {
            Object.assign(set, { "node.modelFit": "contain", "node.modelCenter": "bounds" });
        } else if (extra.setup === "stretch-origin") {
            Object.assign(set, { "node.modelFit": "stretch", "node.modelCenter": "origin" });
        } else {
            Object.assign(set, { "node.modelTurn": 90, "node.modelSourceUp": "z" });
        }
    }
    // material and fill
    set["node.unlit"] = row.material === "unlit" || row.material === "wireframe";
    if (row.material === "flat") {
        set["node.flat"] = true;
    }
    if (row.material === "wireframe") {
        set["node.wireframe"] = true;
    }
    const fill = fillColorOf(row, palette);
    set["node.color"] = hexOf(fill);
    if (row.fillPaint === "linear-gradient" || row.fillPaint === "radial-gradient") {
        Object.assign(set, {
            "node.gradientKind": row.fillPaint === "linear-gradient" ? "linear" : "radial",
            "node.gradientColors": `${hexOf(palette.fill)},${hexOf(palette.fill2)}`,
            "node.gradientStops": "0,1",
        });
        if (row.fillPaint === "linear-gradient") {
            set["node.gradientDirection"] = 30;
        } else {
            Object.assign(set, {
                "node.gradientCenterX": 0.5,
                "node.gradientCenterY": 0.5,
                "node.gradientRadius": 0.5,
            });
        }
    }
    if (row.fillOpacity !== "1") {
        set["node.opacity"] = Number(row.fillOpacity);
    }
    // size
    set["node.size"] = sizeOfRow(row);
    if (row.size === "1-diameter") {
        set["node.sizeMode"] = "diameter";
    } else if (row.size === "1-uniform") {
        set["node.sizeMode"] = "uniform";
    }
    if (row.sizeSpace !== "graph-default-screen") {
        set["node.sizeSpace"] = row.sizeSpace;
    }
    if (row.extents === "wide") {
        Object.assign(set, { "node.width": A.wideWidth, "node.height": 1 });
    } else if (row.extents === "thin-depth") {
        set["node.depth"] = 0.05;
    } else if (row.extents === "deep") {
        set["node.depth"] = 3;
    } else if (row.extents === "relative") {
        Object.assign(set, { "node.relativeExtents": true, "node.width": A.wideWidth });
    }
    if (row.planar === "true") {
        set["node.planar"] = true;
    }
    if (row.meshDetail !== "full") {
        set["node.meshDetail"] = row.meshDetail === "low" ? "low" : Number(row.meshDetail);
    }
    if (row.shapeRotation !== "0") {
        set["node.shapeRotation"] = Number(row.shapeRotation);
    }
    if (row.corner === "exact") {
        Object.assign(set, { "node.exactCornerRadius": true, "node.cornerRadius": 0.2 });
    } else if (row.corner === "fraction") {
        set["node.cornerFraction"] = 0.5;
    } else if (row.corner !== "0") {
        set["node.cornerRadius"] = Number(row.corner);
    }
    // border
    const style = extra.kind === "border" ? extra.value : undefined;
    if (row.border !== "none") {
        set["node.borderColor"] = hexOf(palette.border);
        if (row.border === "screen") {
            set["node.borderScreenWidth"] = A.borderScreenWidth;
        } else {
            set["node.borderWidth"] = A.borderWidth;
            const positioned = ["outside", "inside", "center"].includes(row.border);
            set["node.borderPosition"] = positioned ? row.border : "outside";
            if (!positioned) {
                set["node.borderStyle"] = row.border;
            }
            if (style !== undefined) {
                set["node.borderStyle"] = style;
            }
            if (row.border === "zigzag" || row.border === "sinewave") {
                Object.assign(set, {
                    "node.borderWaveAmplitude": A.waveAmplitude,
                    "node.borderWavePeriod": A.wavePeriod,
                });
            }
        }
        if (row.borderOpacity !== "1") {
            set["node.borderOpacity"] = Number(row.borderOpacity);
        }
    }
    if (row.outer !== "none") {
        Object.assign(set, {
            "node.outerBorderWidth": A.outerWidth,
            "node.outerBorderColor": hexOf(palette.outer),
            "node.outerBorderOffset": outerOffsetOf(row.outer),
        });
        if (row.outer === "count3") {
            set["node.outerBorderCount"] = 3;
        } else if (row.outer === "dashed") {
            set["node.outerBorderStyle"] = "dashed";
        } else if (row.outer === "translucent") {
            set["node.outerBorderOpacity"] = 0.5;
        }
    }
    // plates
    if (["underlay", "both", "underlay-ellipse", "underlay-translucent"].includes(row.plate)) {
        Object.assign(set, {
            "node.underlayColor": hexOf(palette.underlay),
            "node.underlayOpacity": row.plate === "underlay-translucent" ? 0.5 : 1,
            "node.underlayPadding": A.underlayPadding,
        });
        if (row.plate === "underlay-ellipse") {
            set["node.underlayShape"] = "ellipse";
        }
    }
    if (["overlay", "both", "overlay-round-rect"].includes(row.plate)) {
        Object.assign(set, {
            "node.overlayColor": hexOf(palette.overlay),
            "node.overlayOpacity": 1,
            "node.overlayPadding": A.overlayPadding,
        });
        if (row.plate === "overlay-round-rect") {
            Object.assign(set, { "node.overlayShape": "round-rectangle", "node.overlayCornerRadius": 0.3 });
        }
    }
    if (row.shadow !== "none") {
        const off = row.shadow === "negative" ? -A.shadowOffset : A.shadowOffset;
        Object.assign(set, {
            "node.shadowColor": hexOf(palette.shadow),
            "node.shadowOpacity": row.shadow === "blurred-translucent" ? 0.5 : 1,
            "node.shadowOffsetX": off,
            "node.shadowOffsetY": off,
        });
        if (row.shadow === "blurred-translucent") {
            set["node.shadowBlur"] = A.shadowBlur;
        }
    }
    // effects
    const fx = effectsOf(row);
    if (fx.halo) {
        Object.assign(set, {
            "node.halo": true,
            "node.haloColor": hexOf(palette.halo),
            "node.haloOpacity": row.haloVariant === "translucent" ? 0.5 : 1,
            "node.haloScale": row.haloVariant === "wide" ? A.wideHaloScale : A.haloScale,
        });
    }
    if (fx.outline) {
        Object.assign(set, { "node.outline": hexOf(palette.outline), "node.outlineWidth": A.outlineWidth });
    }
    if (fx.glow) {
        Object.assign(set, { "node.glow": hexOf(palette.glow), "node.glowStrength": A.glowStrength });
    }
    // faces
    Object.assign(set, faceSet(row, palette, assets));
    // order
    if (row.order === "zIndex-neg") {
        set["node.zIndex"] = -10;
    } else if (row.order === "drawOrder50") {
        set["node.drawOrder"] = 50;
    } else if (row.order === "onTop") {
        set["node.onTop"] = true;
    }
    // labels
    if (row.labelLocation !== "none") {
        Object.assign(set, {
            "node.label": "Ab",
            "node.labelLocation": extra.kind === "label" ? extra.value : row.labelLocation,
            "node.labelColor": hexOf(palette.label),
            "node.labelBackground": hexOf(palette.labelBg),
        });
        Object.assign(set, labelBoxSet(row, palette));
        if (row.declutter === "degree") {
            set["node.labelDeclutter"] = "degree";
        } else if (row.declutter === "minNodeScreenSize") {
            set["node.labelMinNodeScreenSize"] = 20;
        }
    }
    if (row.shaders === "node-shader") {
        set["node.shaders"] = [{ shader: "pearl" }];
    }
    return set;
}

/**
 * Which effects a row draws.
 * @param row - The row.
 * @returns The three flags.
 */
export function effectsOf(row: Readonly<Row>): { halo: boolean; outline: boolean; glow: boolean } {
    const e = row.effects;
    return {
        halo: e === "all" || e.split("+").includes("halo"),
        outline: e === "all" || e.split("+").includes("outline"),
        glow: e === "all" || e.split("+").includes("glow"),
    };
}

/**
 * How far an outer ring starts past the border, in border units.
 * @param outer - The outer setting.
 * @returns The offset.
 */
function outerOffsetOf(outer: string): number {
    return (
        ({ abut: 0, negative: NOVEL_AMOUNTS.negativeOffset } as Record<string, number>)[outer] ?? NOVEL_AMOUNTS.outerGap
    );
}

/**
 * The face decoration channels of a row.
 * @param row - The row.
 * @param palette - The palette.
 * @param assets - File URLs.
 * @returns The channels.
 */
function faceSet(
    row: Readonly<Row>,
    palette: typeof PALETTE_A | typeof PALETTE_B,
    assets: Assets,
): Record<string, unknown> {
    const three = [palette.fill2, palette.border2, palette.halo2].map(hexOf).join(",");
    switch (row.face) {
        case "image-contain":
            return { "node.image": assets.image, "node.imageFit": "contain" };
        case "image-cover-clip-none":
            return { "node.image": assets.image, "node.imageFit": "cover", "node.imageClip": "none" };
        case "image-shape-none":
            return { "node.image": assets.image, "node.shape": "none" };
        case "pie":
            return { "node.pieSizes": "1,1,2", "node.pieColors": three, "node.pieHole": 0.5 };
        case "stripes":
            return { "node.stripeColors": three, "node.stripeDirection": "down" };
        case "chart-bar":
            return { "node.chartKind": "bar", "node.chartValues": "1,2,3", "node.chartColors": three };
        case "glyph":
            return { "node.glyph": "X", "node.glyphColor": hexOf(PALETTE_EDGE.glyph) };
        case "parts-lines":
            return {
                "node.shapeParts": "M -0.5 -0.2 L 0.5 -0.2 M -0.5 0.2 L 0.5 0.2",
                "node.shapeLineWidth": 0.1,
                "node.shapeLineHaloWidth": 0.2,
                "node.shapeLineHaloColor": hexOf(palette.halo2),
            };
        case "raised-border":
            return {
                "node.raisedBorderWidth": 0.5,
                "node.raisedBorderLightColor": hexOf(PALETTE_EDGE.raisedLight),
                "node.raisedBorderDarkColor": hexOf(PALETTE_EDGE.raisedDark),
            };
        default:
            return {};
    }
}

/**
 * The label box channels of a row.
 * @param row - The row.
 * @param palette - The palette.
 * @returns The channels.
 */
function labelBoxSet(row: Readonly<Row>, palette: typeof PALETTE_A | typeof PALETTE_B): Record<string, unknown> {
    switch (row.labelBox) {
        case "bg-border":
            return {
                "node.labelBackground": hexOf(palette.label2),
                "node.labelBorder": hexOf(palette.border2),
                "node.labelBorderWidth": 2,
                "node.labelBorderAlign": "outside",
            };
        case "circle-translucent":
            return { "node.labelBackgroundShape": "circle", "node.labelBackgroundOpacity": 0.5 };
        case "rotated-offset":
            return { "node.labelRotation": 45, "node.labelOffsetX": 0.3 };
        case "onTop":
            return { "node.labelOnTop": true };
        case "xlabel":
            return { "node.xlabel": "X", "node.xlabelLocation": "bottom-right" };
        case "table":
            return { "node.labelTable": "a|b\nc|d" };
        case "fit-inside":
            return { "node.labelFit": "inside" };
        case "fit-bounds-square":
            return { "node.labelFit": "bounds", "node.labelFitSquare": true };
        default:
            return {};
    }
}

/**
 * The edge channels a row sets.
 * @param row - The row.
 * @param extra - The exhaustive families' extras.
 * @returns The channels.
 */
export function edgeSet(row: Readonly<Row>, extra: Extra = {}): Record<string, unknown> {
    const E = PALETTE_EDGE;
    const set: Record<string, unknown> = { "edge.color": hexOf(E.edge), "edge.visible": true };
    set["edge.style"] = extra.kind === "pattern" ? extra.value : row.edgeStyle;
    if (row.edgeWidth === "min3") {
        Object.assign(set, { "edge.width": 0.5, "edge.minScreenWidth": 3 });
    } else {
        set["edge.width"] = Number(row.edgeWidth);
    }
    const arrow = extra.kind === "arrow" ? (extra.value ?? row.arrow) : row.arrow;
    if (arrow === "stack") {
        Object.assign(set, { "edge.arrowHead": "normal", "edge.arrowHeadStack": "normal" });
    } else if (arrow === "middle") {
        set["edge.arrowMiddleHead"] = "normal";
    } else if (arrow === "tail") {
        set["edge.arrowTail"] = "normal";
    } else if (arrow === "image") {
        set["edge.arrowHead"] = "image";
    } else if (arrow !== "none" && arrow !== "directed-auto") {
        set["edge.arrowHead"] = arrow;
    }
    if (row.arrowSize === "size2") {
        set["edge.arrowHeadSize"] = 2;
    } else if (row.arrowSize === "gap0.5") {
        set["edge.arrowHeadGap"] = 0.5;
    }
    const route = row.edgeRoute;
    if (route === "curvature") {
        set["edge.curvature"] = true;
    } else if (route === "bends-bezier") {
        Object.assign(set, { "edge.bends": "0.5,1", "edge.bendCurve": "bezier" });
    } else if (route === "arc") {
        set["edge.route"] = "arc";
    } else if (route === "fanned") {
        set["edge.fanned"] = true;
    } else if (route === "lift") {
        set["edge.lift"] = 1;
    } else if (route === "taper") {
        set["edge.taper"] = 2;
    }
    if (row.nodeGap === "gap0.5") {
        set["edge.targetNodeGap"] = 0.5;
    } else if (row.nodeGap === "port-n") {
        set["edge.targetPort"] = "n";
    }
    switch (row.edgeLayers) {
        case "outline":
            Object.assign(set, { "edge.outlineWidth": 2, "edge.outlineColor": hexOf(E.edgeOutline) });
            break;
        case "underlay":
            Object.assign(set, { "edge.underlayPadding": 2, "edge.underlayColor": hexOf(E.edgeUnderlay) });
            break;
        case "overlay":
            Object.assign(set, { "edge.overlayPadding": 2, "edge.overlayColor": hexOf(E.edgeOverlay) });
            break;
        case "gradient":
            set["edge.gradientColors"] = `${hexOf(E.gradientA)} ${hexOf(E.gradientB)}`;
            break;
        case "strands":
            set["edge.strandColors"] = `${hexOf(E.strandA)} ${hexOf(E.strandB)}`;
            break;
        case "colorFrom":
            set["edge.colorFrom"] = "target";
            break;
        default:
            break;
    }
    if (row.edgeOpacity === "0.5") {
        set["edge.opacity"] = 0.5;
    } else if (row.edgeOpacity === "blending") {
        set["edge.blending"] = true;
    } else if (row.edgeOpacity === "fade") {
        Object.assign(set, { "edge.fadeStart": 1, "edge.fadeEnd": 1, "edge.fadeOpacity": 0 });
    }
    if (row.edgeDrawOrder !== "0") {
        set["edge.drawOrder"] = Number(row.edgeDrawOrder);
    }
    if (row.edgeLabel === "center-bg") {
        Object.assign(set, {
            "edge.label": "e",
            "edge.labelLocation": "center",
            "edge.labelColor": hexOf(E.edgeLabel),
            "edge.labelBackground": hexOf(E.edgeLabelBg),
        });
    } else if (row.edgeLabel === "xlabel") {
        set["edge.xlabel"] = "x";
    } else if (row.edgeLabel === "arrowHeadText") {
        set["edge.arrowHeadText"] = "h";
    }
    if (row.shaders === "edge-shader") {
        set["edge.shaders"] = [{ shader: "neon-line" }];
    }
    return set;
}

/** One layer the runner adds, with the role the model reads. */
export interface PlannedLayer {
    role: "ring" | "nodes" | "node-b" | "second" | "hidden-a" | "state" | "edges";
    spec: LayerSpec;
}

/** The second layer's colors (spec: fill2, border2, halo2). */
function secondSet(row: Readonly<Row>, palette: typeof PALETTE_A | typeof PALETTE_B): Record<string, unknown> {
    if (row.layers === "partial-border-override") {
        return { "node.borderColor": hexOf(palette.border2) };
    }
    return {
        "node.color": hexOf(palette.fill2),
        "node.borderColor": hexOf(palette.border2),
        "node.haloColor": hexOf(palette.halo2),
    };
}

/**
 * The layers a row draws with, bottom to top as the runner adds them (swapped-order adds the second layer first).
 * @param row - The row.
 * @param assets - File URLs.
 * @param extra - The exhaustive families' extras.
 * @returns The layers.
 */
export function layersOf(row: Readonly<Row>, assets: Assets, extra: Extra = {}): PlannedLayer[] {
    const nodes: PlannedLayer = {
        role: "nodes",
        spec: {
            name: "novel nodes",
            target: "node",
            selector: { match: "ids", nodes: ["a", "b", "c"] },
            set: nodeSet(row, PALETTE_A, assets, extra),
        },
    };
    const b: PlannedLayer = {
        role: "node-b",
        spec: {
            name: "novel node b",
            target: "node",
            selector: { match: "ids", nodes: ["b"] },
            set: colorsOnly(nodeSet(row, PALETTE_B, assets, extra)),
        },
    };
    const layers: PlannedLayer[] = [nodes, b];
    if (row.layers !== "single") {
        const subset = row.layers === "subset-selector";
        const second: PlannedLayer = {
            role: "second",
            spec: {
                name: "novel second",
                target: "node",
                selector: { match: "ids", nodes: subset ? ["b"] : ["a", "b", "c"] },
                set: secondSet(row, subset ? PALETTE_B : PALETTE_A),
            },
        };
        if (row.layers === "swapped-order") {
            layers.unshift(second);
        } else {
            layers.push(second);
        }
    }
    if (row.visible === "false") {
        layers.push({
            role: "hidden-a",
            spec: {
                name: "novel hidden a",
                target: "node",
                selector: { match: "ids", nodes: ["a"] },
                set: { "node.visible": false },
            },
        });
    }
    if (row.state === "selected+layer-halo-false" || row.state === "selected+own-haloColor") {
        layers.push({
            role: "state",
            spec: {
                name: "novel selected",
                target: "node",
                selector: { match: "state", state: "selected" },
                set:
                    row.state === "selected+layer-halo-false"
                        ? { "node.halo": false }
                        : { "node.haloColor": hexOf(PALETTE_A.halo2) },
            },
        });
    }
    if (row.nodeCount !== "3") {
        // the crowd on the ring only loads the render path: drawn plain, so a restyle is not 5000 rebuilds of the
        // measured look (a camera move took 23 s to settle and a restyle 56 s with the full look on every node)
        layers.unshift({
            role: "ring",
            spec: {
                name: "novel ring",
                target: "node",
                selector: { match: "everything" },
                set: { "node.color": hexOf(PALETTE_A.fill), "node.unlit": true, "node.shape": "sphere" },
            },
        });
    }
    layers.push({
        role: "edges",
        spec: { name: "novel edges", target: "edge", selector: { match: "everything" }, set: edgeSet(row, extra) },
    });
    return layers;
}

/**
 * Only the color channels of a set, so node b's layer repaints without restating geometry.
 * @param set - The channels.
 * @returns The color channels.
 */
function colorsOnly(set: Record<string, unknown>): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(set)) {
        if (
            /Color$|^node\.color$|^node\.glow$|^node\.outline$|^node\.labelBackground$|^node\.labelBorder$|Colors$/.test(
                k,
            )
        ) {
            out[k] = v;
        }
    }
    return out;
}

/** The layers that hide everything, for the empty frame, or only the edges, for the nodes frame. */
export function hideLayers(what: "all" | "edges"): LayerSpec[] {
    const edges: LayerSpec = {
        name: "novel hide edges",
        target: "edge",
        selector: { match: "everything" },
        set: { "edge.visible": false },
    };
    const nodes: LayerSpec = {
        name: "novel hide nodes",
        target: "node",
        selector: { match: "everything" },
        set: { "node.visible": false },
    };
    return what === "all" ? [nodes, edges] : [edges];
}

/** The graph-wide settings a row sets on the element. */
export interface GraphSettings {
    background: Record<string, unknown>;
    colorScheme: "light" | "dark";
    lighting: string;
    directed: boolean;
    selectionStyle: Record<string, unknown>;
    sizeSpace: "screen" | undefined;
    labelDeclutter: boolean;
}

/**
 * The element-wide settings of a row.
 * @param row - The row.
 * @param assets - File URLs.
 * @returns The settings.
 */
export function graphSettingsOf(row: Readonly<Row>, assets: Assets): GraphSettings {
    const bg = backgroundOf(row);
    const color = hexOf(bg ?? [255, 255, 255]);
    const backgrounds: Record<string, Record<string, unknown>> = {
        skybox: { backgroundType: "skybox", data: assets.skybox },
        "dark-scheme": { backgroundType: "color", color: "#ffffff", darkColor: hexOf(BACKGROUNDS["dark-scheme"]) },
    };
    const background = backgrounds[row.background] ?? { backgroundType: "color", color };
    const selections: Record<string, Record<string, unknown>> = {
        "scale3-opacity0.5": {
            color: "#0077BB",
            scale: 3,
            opacity: 0.5,
            edgeColor: "#0077BB",
            edgeScale: 1.5,
            edgeOpacity: 1,
        },
        edge: {
            color: "#0077BB",
            scale: 1.45,
            opacity: 1,
            edgeColor: hexOf(PALETTE_EDGE.selectionSet),
            edgeScale: 2,
            edgeOpacity: 0.5,
        },
    };
    const selectionStyle = selections[row.selectionStyle] ?? { color: "#0077BB", scale: 1.45, opacity: 1 };
    return {
        background,
        colorScheme: row.background === "dark-scheme" ? "dark" : "light",
        lighting: row.lighting,
        directed: row.arrow === "directed-auto",
        selectionStyle,
        sizeSpace: row.sizeSpace === "graph-default-screen" ? "screen" : undefined,
        labelDeclutter: row.declutter !== "off",
    };
}

// ---------------------------------------------------------------------------------------------
// Scene and camera
// ---------------------------------------------------------------------------------------------

/** A point in graph space. */
export interface P3 {
    x: number;
    y: number;
    z: number;
}

/** Where node a, b and c sit (the first sweep's places), and where b goes for each overlap. */
export const NODE_A: P3 = { x: 0, y: 0, z: 0 };
export const NODE_C: P3 = { x: 3.8, y: -1.2, z: 2 };

/**
 * Where node b sits for a row.
 * @param row - The row.
 * @returns Its place.
 */
export function placeOfB(row: Readonly<Row>): P3 {
    switch (row.overlap) {
        case "behind-line-of-sight":
            // straight behind a from every camera that looks at a down -z (the front camera), 4 units further
            return { x: 0.4, y: 0.3, z: 4 };
        case "intersecting":
            return { x: 0.6, y: 0, z: 0 };
        case "co-located":
            return { x: 0, y: 0, z: 0 };
        case "edge-in-front":
            // so the a->c... edge b->? passes: b sits on the far side of a from c, in front, and the a-b edge runs over a
            return { x: -3.8, y: 1.2, z: -3 };
        default:
            return { x: -3.8, y: 1.2, z: -3 };
    }
}

/** The extra nodes on a ring at radius 30 for nodeCount, outside the measured region. */
export function ringNodes(count: number): { id: string; position: P3 }[] {
    return Array.from({ length: Math.max(0, count - 3) }, (_, i) => {
        const t = (2 * Math.PI * i) / Math.max(1, count - 3);
        return { id: `r${String(i)}`, position: { x: 30 * Math.cos(t), y: 30 * Math.sin(t), z: 0 } };
    });
}

/**
 * The near plane the 3D camera draws with (OrbitCameraController DEFAULT_NEAR_PLANE).
 */
export const NEAR_PLANE = 1;

/**
 * The camera state for a row: 3D a position round node a (or round the offCanvas target), 2D orthographic edges and
 * a roll.
 * @param row - The row.
 * @param aspect - The canvas's width over its height.
 * @returns A camera state for setCameraState.
 */
export function cameraOfRow(row: Readonly<Row>, aspect: number): Record<string, unknown> {
    const angle = Number(row.angle);
    const size = Math.max(sizeOfRow(row), 0.05);
    // the target moves so node a straddles the left edge or is 80% above the top edge
    const target = targetOf(row, aspect);
    if (row.view === "2d") {
        const half = { far: 18, mid: 9, near: 3.6, "extreme-far": 1000, "near-clip": 0.8 }[row.zoom] ?? 9;
        const rolls = [0, 0.4, 0.8, 1.6, 3, 0.2, 1.2, 2.4, Math.PI];
        return {
            orthoLeft: -half * aspect,
            orthoRight: half * aspect,
            orthoTop: half,
            orthoBottom: -half,
            pan: { x: target.x, y: target.y },
            rotation: rolls[angle],
        };
    }
    const distance =
        row.zoom === "near-clip"
            ? NEAR_PLANE + 0.25 * size * PER_SIZE
            : ({ far: 36, mid: 14, near: 6.5, "extreme-far": 2000 }[row.zoom] ?? 14);
    // the first sweep's five, then straight down, straight up, 89 degrees off a flat face's normal, and behind
    const directions: [number, number, number][] = [
        [0, 0, -1],
        [Math.SQRT1_2, 0, -Math.SQRT1_2],
        [0, Math.SQRT1_2, -Math.SQRT1_2],
        [0.5, 0.5, -Math.SQRT1_2],
        [0, 0.97, -0.243],
        [0, 1, 0],
        [0, -1, 0],
        [Math.sin((89 * Math.PI) / 180), 0, -Math.cos((89 * Math.PI) / 180)],
        [0, 0, 1],
    ];
    const [x, y, z] = directions[angle];
    const length = Math.hypot(x, y, z);
    // near-clip puts the eye that far from node a's center, not from the target
    return {
        position: {
            x: target.x + (x / length) * distance,
            y: target.y + (y / length) * distance,
            z: target.z + (z / length) * distance,
        },
        target,
        fov: Number(row.fov),
        pivotRotation: { x: 0, y: 0, z: Number(row.roll) },
    };
}

/**
 * Where the camera looks for a row's offCanvas: at node a, or moved so a straddles the left edge or sits mostly above
 * the top edge. The move is a fraction of the view's half-extent at node a's depth.
 * @param row - The row.
 * @param aspect - The canvas's width over its height.
 * @returns The target.
 */
export function targetOf(row: Readonly<Row>, aspect: number): P3 {
    if (row.offCanvas === "centered") {
        return { ...NODE_A };
    }
    // half the view's height at node a, in graph units
    const halfH =
        row.view === "2d"
            ? ({ far: 18, mid: 9, near: 3.6, "extreme-far": 1000, "near-clip": 0.8 }[row.zoom] ?? 9)
            : Math.tan(Number(row.fov) / 2) * ({ far: 36, mid: 14, near: 6.5, "extreme-far": 2000 }[row.zoom] ?? 2);
    return row.offCanvas === "straddle-left" ? { x: halfH * aspect, y: 0, z: 0 } : { x: 0, y: -halfH * 0.9, z: 0 };
}

/**
 * The canvas size of a row in CSS pixels.
 * @param row - The row.
 * @returns Width and height.
 */
export function canvasOf(row: Readonly<Row>): { width: number; height: number } {
    const [w, h] = row.canvas.split("x").map(Number);
    return { width: w, height: h };
}

// ---------------------------------------------------------------------------------------------
// Tolerance terms (spec section 5)
// ---------------------------------------------------------------------------------------------

/** One blended pixel each side of an edge plus half a ray sample (style-matrix.ts EDGE_PX). */
export const EDGE_PX = 1.5;

/**
 * What an antialias setting adds to EDGE_PX: a hard edge is off by at most half a pixel less, FXAA blends one more.
 * @param antialias - The setting.
 * @returns Device pixels.
 */
export function aaPx(antialias: string): number {
    if (antialias === "false") {
        return -0.5;
    }
    return antialias === "shader" ? 1 : 0;
}

/** The pixels a color must lie inside a mask to be read away from any blend. */
export function interiorPx(antialias: string): number {
    return EDGE_PX + aaPx(antialias) + 1;
}

/** 8-bit rounding: one unit per channel per blend step. */
export const Q = 1;

// ---------------------------------------------------------------------------------------------
// Masks
// ---------------------------------------------------------------------------------------------

/** A 2D point. */
export type P2 = readonly [number, number];

/** A pixel mask, one byte a pixel, rows top-down. */
export interface Mask {
    data: Uint8Array;
    width: number;
    height: number;
    /**
     * Set when the mask is the whole frame because the geometry could not be placed (a mesh past a clip plane with no
     * triangles to clip): it may cover any pixel, so it blocks but never says where paint must be.
     */
    fallback?: boolean;
}

/**
 * An empty mask.
 * @param width - Width.
 * @param height - Height.
 * @returns The mask.
 */
export function emptyMask(width: number, height: number): Mask {
    return { data: new Uint8Array(width * height), width, height };
}

/**
 * Mark a convex polygon's pixels (pixel centers inside it) in a mask.
 * @param mask - The mask, changed.
 * @param hull - The polygon, device pixels, y down, in either winding.
 */
export function fillConvex(mask: Mask, hull: readonly P2[]): void {
    if (hull.length < 3) {
        return;
    }
    const ys = hull.map((p) => p[1]);
    const y0 = Math.max(0, Math.floor(Math.min(...ys)));
    const y1 = Math.min(mask.height - 1, Math.ceil(Math.max(...ys)));
    for (let y = y0; y <= y1; y++) {
        const cy = y + 0.5;
        let lo = Infinity;
        let hi = -Infinity;
        for (let i = 0; i < hull.length; i++) {
            const [ax, ay] = hull[i];
            const [bx, by] = hull[(i + 1) % hull.length];
            if ((ay <= cy && by > cy) || (by <= cy && ay > cy)) {
                const x = ax + ((cy - ay) / (by - ay)) * (bx - ax);
                lo = Math.min(lo, x);
                hi = Math.max(hi, x);
            }
        }
        if (lo > hi) {
            continue;
        }
        const x0 = Math.max(0, Math.ceil(lo - 0.5));
        const x1 = Math.min(mask.width - 1, Math.floor(hi - 0.5));
        for (let x = x0; x <= x1; x++) {
            mask.data[y * mask.width + x] = 1;
        }
    }
}

/**
 * Mark every pixel whose square a convex polygon touches: the conservative raster an allowed-ink mask needs, since a
 * multisampled edge leaves partial pixels where no pixel center is inside. A hull of one or two points (a mesh seen
 * edge-on, or smaller than a pixel) marks the pixels it lies in.
 * @param mask - The mask, changed.
 * @param hull - The convex polygon, device pixels, y down, in either winding; one point or more.
 */
export function fillConvexConservative(mask: Mask, hull: readonly P2[]): void {
    if (hull.length === 0) {
        return;
    }
    const ys = hull.map((p) => p[1]);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    // the rows whose strip [y, y + 1) holds some of the polygon
    const y0 = Math.max(0, Math.floor(minY));
    const y1 = Math.min(mask.height - 1, maxY > minY ? Math.ceil(maxY) - 1 : Math.floor(maxY));
    for (let y = y0; y <= y1; y++) {
        // the polygon's x extent over the strip: its vertices inside the strip and where its edges cross the strip's
        // two lines (a convex polygon's cut by a strip is convex, so these bound it)
        const lo = Math.max(y, minY);
        const hi = Math.min(y + 1, maxY);
        const xs: number[] = [];
        for (let i = 0; i < hull.length; i++) {
            const [ax, ay] = hull[i];
            const [bx, by] = hull[(i + 1) % hull.length];
            if (ay >= lo && ay <= hi) {
                xs.push(ax);
            }
            for (const line of [lo, hi]) {
                if ((ay < line && by > line) || (by < line && ay > line)) {
                    xs.push(ax + ((line - ay) / (by - ay)) * (bx - ax));
                }
            }
        }
        if (xs.length === 0) {
            continue;
        }
        const left = Math.min(...xs);
        const right = Math.max(...xs);
        const x0 = Math.max(0, Math.floor(left));
        const x1 = Math.min(mask.width - 1, right > left ? Math.ceil(right) - 1 : Math.floor(right));
        for (let x = x0; x <= x1; x++) {
            mask.data[y * mask.width + x] = 1;
        }
    }
}

/** A point in a camera's view space: x and y across the view, z the depth in front of the eye. */
export type V3 = readonly [number, number, number];

/**
 * Clip a convex polygon in view space to the depths a camera draws, near <= z <= far (Sutherland-Hodgman against the
 * two planes): what the rasterizer keeps of a triangle that reaches behind the eye or past the far plane.
 * @param poly - The polygon, view space.
 * @param near - The near plane's depth.
 * @param far - The far plane's depth (Infinity for none).
 * @returns The clipped polygon; empty when none of it is drawn.
 */
export function clipToDepth(poly: readonly V3[], near: number, far: number): V3[] {
    let out: V3[] = [...poly];
    const planes: [number, number][] = [
        [near, 1],
        [far, -1],
    ];
    for (const [depth, side] of planes) {
        if (!Number.isFinite(depth) || out.length === 0) {
            continue;
        }
        const keep = (p: V3): boolean => (p[2] - depth) * side >= 0;
        const next: V3[] = [];
        for (let i = 0; i < out.length; i++) {
            const a = out[i];
            const b = out[(i + 1) % out.length];
            if (keep(a)) {
                next.push(a);
            }
            if (keep(a) !== keep(b)) {
                const t = (depth - a[2]) / (b[2] - a[2]);
                next.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), depth]);
            }
        }
        out = next;
    }
    return out;
}

/**
 * Mark a triangle mesh's pixels triangle by triangle, each clipped to the drawn depths first: exact for a concave mesh
 * (a convex hull fills its notches) and for one that crosses the near plane (no vertex there projects).
 * @param mask - The mask, changed.
 * @param view - The vertices, view space.
 * @param indices - Three per triangle.
 * @param near - The near plane's depth.
 * @param far - The far plane's depth.
 * @param project - A view-space point to device pixels, y down.
 * @param conservative - Mark every pixel a triangle touches (fillConvexConservative) rather than pixel centers.
 * @returns False: every triangle was placed (the mask is never a fallback).
 */
export function fillTriangles(
    mask: Mask,
    view: readonly V3[],
    indices: ArrayLike<number>,
    near: number,
    far: number,
    project: (p: V3) => P2,
    conservative: boolean,
): boolean {
    for (let t = 0; t + 2 < indices.length; t += 3) {
        const tri = [view[indices[t]], view[indices[t + 1]], view[indices[t + 2]]];
        const inside = tri.every(([, , z]) => z >= near && z <= far);
        const poly = inside ? tri : clipToDepth(tri, near, far);
        if (poly.length === 0) {
            continue;
        }
        const screen = poly.map(project);
        if (conservative) {
            fillConvexConservative(mask, screen);
        } else {
            fillConvex(mask, screen);
        }
    }
    return false;
}

/**
 * The mask to assert paint in: empty for a fallback mask, which only says the part may cover anything.
 * @param mask - The part's mask.
 * @returns It, or an empty mask of its size.
 */
export function readable(mask: Mask): Mask {
    return mask.fallback === true ? emptyMask(mask.width, mask.height) : mask;
}

/**
 * Whether any camera drawing the frame draws a mesh: Babylon draws a mesh only for a camera whose layer mask shares a
 * bit with the mesh's (the element's edge-id pick mesh is layer mask 0, drawn only into its own target).
 * @param meshMask - The mesh's layerMask.
 * @param cameraMasks - The layerMask of each active camera.
 * @returns Whether it is drawn.
 */
export function cameraDraws(meshMask: number, cameraMasks: readonly number[]): boolean {
    return cameraMasks.some((c) => (c & meshMask) !== 0);
}

/**
 * How far past its meshes a Babylon HighlightLayer (the node glow) draws, in device pixels. Its blur
 * (GlowBlurPostProcess) takes 7 taps at -3..3 x blurWidth blur texels, so it reaches 3 x blur texels each side; a blur
 * texel is 1 / (mainTextureRatio x blurTextureSizeRatio) device pixels; and each of its two bilinear reads (blur
 * texture into main, main onto the frame) spreads one more texel:
 * reach = (3 x blurHorizontalSize + 2) / (mainTextureRatio x blurTextureSizeRatio).
 * @param blurHorizontalSize - The layer's blurHorizontalSize.
 * @param mainTextureRatio - Its options' mainTextureRatio.
 * @param blurTextureSizeRatio - Its options' blurTextureSizeRatio.
 * @returns Device pixels.
 */
export function glowReachPx(
    blurHorizontalSize: number,
    mainTextureRatio: number,
    blurTextureSizeRatio: number,
): number {
    return (3 * blurHorizontalSize + 2) / (mainTextureRatio * blurTextureSizeRatio);
}

/**
 * Which node a mesh is drawn round: the node whose drawn body's center is nearest the mesh's, and on a tie (two nodes at
 * one place) the node whose fields hold it. A node with no drawn body (hidden) has a null center and wins nothing.
 * @param centers - Each node's body center, device pixels, or null.
 * @param fieldOwner - The node whose fields hold the mesh.
 * @param at - The mesh's center.
 * @returns The node.
 */
export function ownerOf(centers: ReadonlyMap<string, P2 | null>, fieldOwner: string, at: P2): string {
    const own = centers.get(fieldOwner) ?? null;
    let owner = fieldOwner;
    let best = own === null ? Infinity : Math.hypot(own[0] - at[0], own[1] - at[1]);
    for (const [k, c] of centers) {
        const d = c === null ? Infinity : Math.hypot(c[0] - at[0], c[1] - at[1]);
        if (d < best) {
            best = d;
            owner = k;
        }
    }
    return owner;
}

/** What recordFrames reads of a scene. */
export interface FrameScene {
    onAfterRenderObservable: { add(f: () => void): unknown; remove(observer: unknown): unknown };
    render(): void;
}

/**
 * Read something after each of `frames` drawn frames. An element drawing on demand stops drawing once nothing moves
 * (a 3-node layout settles at once), so with `ask` each frame not yet drawn is drawn here, after `between` (the next
 * animation frame, so a running layout steps between them).
 * @param scene - The scene.
 * @param frames - How many frames.
 * @param ask - Draw the frames rather than wait for the element to.
 * @param read - What to read after a frame.
 * @param between - What to wait for before asking for a frame.
 * @returns One reading a frame.
 */
export async function recordFrames<T>(
    scene: FrameScene,
    frames: number,
    ask: boolean,
    read: () => T,
    between: () => Promise<void> = () => new Promise((resolve) => requestAnimationFrame(() => resolve())),
): Promise<T[]> {
    const out: T[] = [];
    let resolveDone = (): void => {};
    const done = new Promise<void>((resolve) => {
        resolveDone = resolve;
    });
    const observer = scene.onAfterRenderObservable.add(() => {
        if (out.length < frames) {
            out.push(read());
        }
        if (out.length >= frames) {
            resolveDone();
        }
    });
    if (ask) {
        while (out.length < frames) {
            await between();
            if (out.length < frames) {
                scene.render();
            }
        }
    }
    await done;
    scene.onAfterRenderObservable.remove(observer);
    return out;
}

/** flatHalo.ts FLAT_HALO_LIFT: the most a 2D halo is lifted toward the camera, world units. */
export const FLAT_HALO_LIFT = 0.003;

/**
 * How far a 2D halo is drawn toward the camera (down z) from its body, as flatHalo.ts documents sourceHaloLift: half
 * the depth the body's front reaches toward the camera at its depth scale, at most FLAT_HALO_LIFT, and nothing for a
 * body whose front is not toward the camera (or a halo with no flat source):
 * lift = front < 0 ? min(FLAT_HALO_LIFT, -front x |scale.z| / 2) : 0.
 * @param front - The halo source's flatHaloFront (the body source's least z), or undefined.
 * @param depthScale - The body's scaling.z.
 * @returns World units.
 */
export function haloLiftOf(front: number | undefined, depthScale: number): number {
    return front !== undefined && front < 0 ? Math.min(FLAT_HALO_LIFT, (-front * Math.abs(depthScale)) / 2) : 0;
}

/**
 * The radial band a contiguous-arrow border covers, by design past its ring (shapeOutlines.ts arrowChainRing, after
 * Cytoscape's ContiguousArrowStroke): bars 3w long and w thick laid along the tangent, with chevrons 2w to either side
 * of the ring's middle, so it reaches in to middle - 2w and out to the bar end of a chevron's tip,
 * hypot(middle + 2w, 1.5w).
 * @param band - The ring's band [inner, outer] (w = outer - inner).
 * @returns The band the border's pixels lie in.
 */
export function contiguousArrowBand(band: readonly [number, number]): [number, number] {
    const w = band[1] - band[0];
    const middle = (band[0] + band[1]) / 2;
    return [middle - 2 * w, Math.hypot(middle + 2 * w, 1.5 * w)];
}

/**
 * Whether the size-zero check reads a row: node a at size 0 draws "the smallest visible node" only where size sets
 * every extent. Uniform extents are size's; relative ones multiply the floored size. Wide, deep and thin-depth set
 * width, height or depth as drawn extents in size units (NodeStyle), which size 0 does not shrink (NodeMesh
 * extentsOf floors only size). A label that fits the node grows it, and a model has its own extents.
 * @param row - The row.
 * @param extra - The case's extra.
 * @returns Whether to read it.
 */
export function sizeZeroBodyApplies(row: Readonly<Row>, extra: Readonly<Extra>): boolean {
    return (
        row.size === "0" &&
        (row.extents === "uniform" || row.extents === "relative") &&
        row.labelBox !== "fit-inside" &&
        row.labelBox !== "fit-bounds-square" &&
        extra.kind !== "model" &&
        !row.shape.startsWith("model")
    );
}

/**
 * Whether the screen-size check reads a row: a screen-sized sphere, unturned, at the view's center, drawn as a sphere
 * (image-shape-none draws a fitted flat square instead), whose poles lie on the screen's vertical. A sphere of few
 * segments (meshDetail other than full) has rings every 180 / (segments + 2) degrees, so rolled off the vertical its
 * extent there is r x sin(k x 180 / (segments + 2)), not the diameter: it is read only unrolled (3D roll 0 or pi; 2D
 * angle 0 or 8, cameraOfRow's rolls 0 and pi). meshDetail low draws an icosahedron (NodeMesh.createSphere), which has no
 * vertex on the vertical: its vertices reach phi / sqrt(1 + phi^2) = 0.85 of the radius there, so it is not read.
 * @param row - The row.
 * @returns Whether to read it.
 */
export function screenSizeApplies(row: Readonly<Row>): boolean {
    const screen = row.sizeSpace === "screen" || row.sizeSpace === "graph-default-screen";
    const unrolled =
        row.view === "2d" ? row.angle === "0" || row.angle === "8" : row.roll === "0" || row.roll === "3.1416";
    return (
        screen &&
        row.shape === "sphere" &&
        row.face !== "image-shape-none" &&
        row.extents === "uniform" &&
        row.offCanvas === "centered" &&
        ["1", "0.05"].includes(row.size) &&
        row.planar !== "true" &&
        row.meshDetail !== "low" &&
        (row.meshDetail === "full" || unrolled)
    );
}

/**
 * Grow (positive) or shrink (negative) a mask by a radius in pixels, by the distance to the nearest pixel of the
 * other kind (a square-root-exact disk, brute force over the disk's offsets).
 * @param mask - The mask.
 * @param radius - Pixels; 0 copies.
 * @returns A new mask.
 */
export function dilate(mask: Mask, radius: number): Mask {
    const { width, height } = mask;
    const out = emptyMask(width, height);
    const grow = radius >= 0;
    const r = Math.abs(radius);
    const ri = Math.ceil(r);
    const offsets: [number, number][] = [];
    for (let dy = -ri; dy <= ri; dy++) {
        for (let dx = -ri; dx <= ri; dx++) {
            if (dx * dx + dy * dy <= r * r) {
                offsets.push([dx, dy]);
            }
        }
    }
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const own = mask.data[y * width + x] === 1;
            if (grow ? own : !own) {
                out.data[y * width + x] = grow ? 1 : 0;
                continue;
            }
            // grow: set if any neighbor is in; shrink: keep only if every neighbor is in (off-frame counts as in)
            let hit = false;
            for (const [dx, dy] of offsets) {
                const nx = x + dx;
                const ny = y + dy;
                if (nx < 0 || ny < 0 || nx >= width || ny >= height) {
                    continue;
                }
                const v = mask.data[ny * width + nx] === 1;
                if (grow ? v : !v) {
                    hit = true;
                    break;
                }
            }
            out.data[y * width + x] = grow === hit ? 1 : 0;
        }
    }
    return out;
}

/**
 * The pixels of `a` not in `b`.
 * @param a - A mask.
 * @param b - Another of the same size.
 * @returns A new mask.
 */
export function minus(a: Mask, b: Mask): Mask {
    const out = emptyMask(a.width, a.height);
    for (let i = 0; i < a.data.length; i++) {
        out.data[i] = a.data[i] === 1 && b.data[i] === 0 ? 1 : 0;
    }
    return out;
}

/**
 * The union of masks.
 * @param masks - Masks of one size.
 * @param width - Width when the list is empty.
 * @param height - Height when the list is empty.
 * @returns A new mask.
 */
export function union(masks: readonly Mask[], width: number, height: number): Mask {
    const out = emptyMask(width, height);
    for (const m of masks) {
        for (let i = 0; i < m.data.length; i++) {
            if (m.data[i] === 1) {
                out.data[i] = 1;
            }
        }
    }
    return out;
}

/**
 * How many pixels a mask holds.
 * @param mask - The mask.
 * @returns The count.
 */
export function area(mask: Mask): number {
    let n = 0;
    for (const v of mask.data) {
        n += v;
    }
    return n;
}

// ---------------------------------------------------------------------------------------------
// Models
// ---------------------------------------------------------------------------------------------

/** A color with its opacity, one layer of a composition. */
export interface Paint {
    color: Rgb;
    alpha: number;
}

/**
 * Standard alpha blending, back to front: C = a x Cpart + (1 - a) x Cbehind for each layer in turn.
 * @param behind - What the bottom layer is drawn over.
 * @param layers - The parts, bottom first.
 * @returns The color.
 */
export function composite(behind: Rgb, layers: readonly Paint[]): Rgb {
    let c: [number, number, number] = [behind[0], behind[1], behind[2]];
    for (const { color, alpha } of layers) {
        c = [0, 1, 2].map((k) => alpha * color[k] + (1 - alpha) * c[k]) as [number, number, number];
    }
    return c;
}

/** A layer as the merge model reads it: its selector and the channels it sets. */
export interface ModelLayer {
    selector: { match: string; nodes?: readonly string[]; state?: string };
    set: Readonly<Record<string, unknown>>;
}

/**
 * The channel values that reach a node, by the rows.ts merge: in layer order, each layer whose selector matches the
 * node sets its channels over the ones before (last writer wins).
 * @param layers - Every layer in the element's order, bottom first.
 * @param node - The node's id.
 * @param states - The states the node is in.
 * @returns The merged channels.
 */
export function mergedChannels(
    layers: readonly ModelLayer[],
    node: string,
    states: ReadonlySet<string>,
): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const { selector, set } of layers) {
        const hit =
            selector.match === "everything" ||
            (selector.match === "ids" && (selector.nodes ?? []).includes(node)) ||
            (selector.match === "state" && selector.state !== undefined && states.has(selector.state));
        if (hit) {
            Object.assign(out, set);
        }
    }
    return out;
}

/**
 * Bytes of a hex color channel value.
 * @param value - `#rrggbb` (or `#rgb`).
 * @returns The color, or null when it is not one.
 */
export function rgbOfHex(value: unknown): Rgb | null {
    if (typeof value !== "string" || !value.startsWith("#")) {
        return null;
    }
    const h = value.length === 4 ? value.slice(1).replace(/./g, (c) => c + c) : value.slice(1, 7);
    const n = Number.parseInt(h, 16);
    return Number.isNaN(n) ? null : [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/**
 * The radii of a flat circle's parts in 2D, in world units from its center, by the channel docs: the fill is the
 * outline (PER_SIZE x size across) drawn in by an inside or centered border; the border sits wholly outside, centered
 * on, or wholly inside the outline; outer rings start `offset` border units past the border's outer edge, `width`
 * wide, each the next `offset` past the one before.
 * @param row - The row.
 * @param size - The node size.
 * @returns Each part's band [inner, outer], absent when it draws none.
 */
export function circleBands(
    row: Readonly<Row>,
    size: number,
): Partial<Record<"fill" | "border" | "outer", [number, number][]>> {
    const A = NOVEL_AMOUNTS;
    const R = (PER_SIZE * size) / 2;
    const w = A.borderWidth * PER_SIZE * size;
    const solid = ["outside", "inside", "center"].includes(row.border);
    const pos = solid ? row.border : "outside";
    const hasBorder = row.border !== "none" && row.border !== "screen";
    // the border's outer edge past the outline: all of its width outside, half centered, none inside
    const past = ({ outside: w, center: w / 2 } as Record<string, number>)[pos] ?? 0;
    const outerEdge = hasBorder ? R + past : R;
    const inner = outerEdge - (hasBorder ? w : 0);
    const out: Partial<Record<"fill" | "border" | "outer", [number, number][]>> = {
        fill: [[0, hasBorder ? inner : R]],
    };
    if (hasBorder) {
        out.border = [[inner, outerEdge]];
    }
    if (row.outer !== "none") {
        const offset = outerOffsetOf(row.outer) * PER_SIZE * size;
        const width = A.outerWidth * PER_SIZE * size;
        const count = row.outer === "count3" ? 3 : 1;
        out.outer = Array.from({ length: count }, (_, k): [number, number] => {
            const start = outerEdge + offset + k * (width + offset);
            return [start, start + width];
        });
    }
    return out;
}

/**
 * A node's drawn extent in device pixels under sizeSpace screen, as nodeSizeSpace.ts documents it: "a node of size `s`
 * covers `s / reference` of the view's height at any depth and zoom".
 * @param size - The node size.
 * @param renderHeight - Device pixels the frame is high.
 * @param reference - The layout's node screen reference.
 * @returns The extent in device pixels.
 */
export function screenDiameterPx(size: number, renderHeight: number, reference: number): number {
    return (size / reference) * renderHeight;
}

// ---------------------------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------------------------

/** One measured invariant: the first sweep's Check. */
export interface NovelCheck {
    name: string;
    /** Which node or part it reads. */
    subject: string;
    measured: number;
    expected: number;
    tolerance: number;
    pass: boolean;
    unread?: boolean;
    note?: string;
}

/**
 * A check of |measured - expected| <= tolerance; NaN is unread, never a pass of substance.
 * @param name - The check.
 * @param subject - What it reads.
 * @param measured - The measured value.
 * @param expected - The model's value.
 * @param tolerance - The derived tolerance.
 * @param note - Why, briefly.
 * @returns The check.
 */
export function within(
    name: string,
    subject: string,
    measured: number,
    expected: number,
    tolerance: number,
    note?: string,
): NovelCheck {
    if (Number.isNaN(measured)) {
        return {
            name,
            subject,
            measured,
            expected,
            tolerance,
            pass: true,
            unread: true,
            ...(note === undefined ? {} : { note }),
        };
    }
    const pass = Number.isFinite(measured) && Math.abs(measured - expected) <= tolerance;
    return { name, subject, measured, expected, tolerance, pass, ...(note === undefined ? {} : { note }) };
}

/**
 * Pixels of a frame that differ from the empty frame (more than 2 in any channel) outside a mask.
 * @param frame - RGBA.
 * @param empty - RGBA, the same view with nothing drawn.
 * @param mask - Where ink may be.
 * @returns How many, and the first few positions.
 */
export function inkOutside(
    frame: Uint8Array | Uint8ClampedArray,
    empty: Uint8Array | Uint8ClampedArray,
    mask: Mask,
): { count: number; at: P2[] } {
    let count = 0;
    const at: P2[] = [];
    for (let p = 0; p < mask.data.length; p++) {
        if (mask.data[p] === 1) {
            continue;
        }
        const i = p * 4;
        if (
            Math.abs(frame[i] - empty[i]) > 2 ||
            Math.abs(frame[i + 1] - empty[i + 1]) > 2 ||
            Math.abs(frame[i + 2] - empty[i + 2]) > 2
        ) {
            count++;
            if (at.length < 8) {
                at.push([p % mask.width, Math.floor(p / mask.width)]);
            }
        }
    }
    return { count, at };
}

/**
 * How many pixels two frames differ at (more than `tol` in any channel), inside a mask when given.
 * @param a - RGBA.
 * @param b - RGBA of the same size.
 * @param tol - Per-channel tolerance.
 * @param mask - Only these pixels, when given.
 * @returns The count.
 */
export function framesDiffer(
    a: Uint8Array | Uint8ClampedArray,
    b: Uint8Array | Uint8ClampedArray,
    tol = 2,
    mask?: Mask,
): number {
    let n = 0;
    for (let p = 0; p < a.length / 4; p++) {
        if (mask !== undefined && mask.data[p] === 0) {
            continue;
        }
        const i = p * 4;
        if (Math.abs(a[i] - b[i]) > tol || Math.abs(a[i + 1] - b[i + 1]) > tol || Math.abs(a[i + 2] - b[i + 2]) > tol) {
            n++;
        }
    }
    return n;
}

/**
 * The per-channel median color of a frame over a mask.
 * @param frame - RGBA.
 * @param mask - The pixels.
 * @returns The median and how many pixels it read; NaN channels when none.
 */
export function medianColor(
    frame: Uint8Array | Uint8ClampedArray,
    mask: Mask,
): { color: [number, number, number]; pixels: number } {
    const ch: number[][] = [[], [], []];
    for (let p = 0; p < mask.data.length; p++) {
        if (mask.data[p] === 1) {
            for (let k = 0; k < 3; k++) {
                ch[k].push(frame[p * 4 + k]);
            }
        }
    }
    const med = (xs: number[]): number => {
        if (xs.length === 0) {
            return Number.NaN;
        }
        xs.sort((x, y) => x - y);
        return xs[Math.floor(xs.length / 2)];
    };
    return { color: [med(ch[0]), med(ch[1]), med(ch[2])], pixels: ch[0].length };
}

/**
 * The share of a mask's pixels whose color is more than `tol` per channel off `expected`.
 * @param frame - RGBA.
 * @param mask - The pixels.
 * @param expected - The model color.
 * @param tol - Per-channel tolerance.
 * @returns The fraction off, NaN with no pixels.
 */
export function offColorShare(frame: Uint8Array | Uint8ClampedArray, mask: Mask, expected: Rgb, tol: number): number {
    let n = 0;
    let off = 0;
    for (let p = 0; p < mask.data.length; p++) {
        if (mask.data[p] === 0) {
            continue;
        }
        n++;
        const i = p * 4;
        if (
            Math.abs(frame[i] - expected[0]) > tol ||
            Math.abs(frame[i + 1] - expected[1]) > tol ||
            Math.abs(frame[i + 2] - expected[2]) > tol
        ) {
            off++;
        }
    }
    return n === 0 ? Number.NaN : off / n;
}

/** One mesh as the inventory lists it. */
export interface InventoryRow {
    owner: string;
    part: string;
    vertices: number;
    bbox: readonly number[];
    color: string;
    alpha: number;
    group: number;
    alphaIndex: number;
}

/**
 * The differences between two mesh inventories: rows only in one, matched by owner, part, vertex count, material and
 * order, with world bounding boxes compared within `eps`.
 * @param a - One inventory.
 * @param b - The other.
 * @param eps - World units a box corner may move.
 * @returns A sentence fragment per difference.
 */
export function inventoryDiff(a: readonly InventoryRow[], b: readonly InventoryRow[], eps: number): string[] {
    const key = (r: InventoryRow): string =>
        `${r.owner}|${r.part}|${String(r.vertices)}|${r.color}|${r.alpha.toFixed(3)}|${String(r.group)}|${String(r.alphaIndex)}`;
    const left = [...b];
    const out: string[] = [];
    for (const r of a) {
        // equal non-finite corners match: Infinity - Infinity is NaN, which no tolerance accepts
        const i = left.findIndex(
            (s) => key(s) === key(r) && s.bbox.every((v, k) => v === r.bbox[k] || Math.abs(v - r.bbox[k]) <= eps),
        );
        if (i < 0) {
            out.push(`only before: ${key(r)} ${r.bbox.map((v) => v.toFixed(3)).join(",")}`);
        } else {
            left.splice(i, 1);
        }
    }
    for (const r of left) {
        out.push(`only after: ${key(r)} ${r.bbox.map((v) => v.toFixed(3)).join(",")}`);
    }
    return out;
}

/**
 * A ray walk from a center in device pixels: the class at each step out to `reach` pixels.
 * @param classes - One class per pixel, rows top-down.
 * @param width - Frame width.
 * @param height - Frame height.
 * @param cx - Center x.
 * @param cy - Center y.
 * @param angle - Radians.
 * @param reach - Pixels.
 * @param step - Pixels a step.
 * @returns The classes along the ray, and the radius of each.
 */
export function walk(
    classes: Int16Array,
    width: number,
    height: number,
    cx: number,
    cy: number,
    angle: number,
    reach: number,
    step = 0.25,
): { r: number; c: number }[] {
    const out: { r: number; c: number }[] = [];
    for (let r = 0; r <= reach; r += step) {
        const x = Math.floor(cx + r * Math.cos(angle));
        const y = Math.floor(cy + r * Math.sin(angle));
        if (x < 0 || y < 0 || x >= width || y >= height) {
            break;
        }
        out.push({ r, c: classes[y * width + x] });
    }
    return out;
}

/**
 * The radii, in pixels, at which a class is seen along each of `rays` rays: the smallest and largest, per ray.
 * @param classes - One class per pixel.
 * @param width - Frame width.
 * @param height - Frame height.
 * @param center - The center in device pixels.
 * @param cls - The class.
 * @param reach - Pixels.
 * @param rays - How many rays.
 * @param blocked - Classes that end a ray (another node, an edge, a label): what lies past them is not read.
 * @returns Per ray, the class's [min, max] radius, or null when not seen.
 */
export function bandRadii(
    classes: Int16Array,
    width: number,
    height: number,
    center: P2,
    cls: number,
    reach: number,
    rays: number,
    blocked: ReadonlySet<number>,
): ([number, number] | null)[] {
    return Array.from({ length: rays }, (_, k) => {
        const samples = walk(classes, width, height, center[0], center[1], (2 * Math.PI * k) / rays, reach);
        let lo = Infinity;
        let hi = -Infinity;
        for (const { r, c } of samples) {
            if (blocked.has(c)) {
                break;
            }
            if (c === cls) {
                lo = Math.min(lo, r);
                hi = Math.max(hi, r);
            }
        }
        return lo === Infinity ? null : [lo, hi];
    });
}
