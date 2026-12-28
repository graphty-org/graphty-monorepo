/**
 * Cytoscape Web's reading of a CX2 style (web.cytoscape.org, NDEx's viewer, cytoscape-web ee27dd45ed1b). It draws
 * with Cytoscape.js from the same visual properties Cytoscape desktop reads, and draws several of them differently.
 * The desktop resolver reads the style; these steps turn its reading into Cytoscape Web's, before and after it:
 *
 * - a node's border is `border-width` centered on its outline, all of it showing, where desktop shows half of it
 *   under its fill (`cyJsVisualPropertyConverter.ts`: NODE_BORDER_WIDTH to `border-width`, no `border-position`);
 * - a hexagon fills its node's box (Cytoscape.js `hexagon`), not desktop's regular hexagon squashed into it;
 * - `EDGE_CURVED`, the arrow sizes and `nodeSizeLocked` are not read (`cxVisualPropertyConverter.ts` has no entry
 *   for them); every edge is a Cytoscape.js `bezier` edge (the curves of cx2-imatinib-smpdb's oracle): straight
 *   alone, and fanned among the edges joining the same two nodes, a loop always curved;
 * - a mapping over `shared interaction` or `shared name` reads that column only (`computeViewUtil.ts`), so on a file
 *   without it every element takes the default;
 * - a label's font is the CSS family the file names, drawn by the browser, not the face Java draws it in.
 *
 * What is left unset is drawn as Cytoscape Web draws it: the tool defaults `"cytoscape-web"`.
 */

import type { StyleColumn, StyleTarget, StyleValue } from "../types.js";
import { borderUnderFill, JAVA_MONO, JAVA_SANS, JAVA_SERIF } from "./lexicon.js";
import type { CytoscapeMapping, CytoscapeStyle, CytoscapeTargetStyle } from "./mappings.js";
import type { CytoscapeBypass } from "./resolve.js";

/** The edge visual properties Cytoscape Web does not read. */
const UNREAD_EDGE_VPS: readonly string[] = ["EDGE_CURVED", "EDGE_SOURCE_ARROW_SIZE", "EDGE_TARGET_ARROW_SIZE"];
/** The node border's visual property. */
const BORDER_VP = "NODE_BORDER_WIDTH";
/** How tall a regular hexagon is for its width (resolve.ts `squashHexagons`). */
const HEXAGON_ASPECT = Math.sqrt(3) / 2;
/** The columns the desktop resolver adds for its own arrowheads, loops and fans, which Cytoscape Web does not draw. */
const DESKTOP_EDGE_COLUMNS: readonly string[] = [
    "fanSpacing",
    "sourceArrowLength",
    "targetArrowLength",
    "sourceArrowWidth",
    "targetArrowWidth",
    "sourceArrowGap",
    "targetArrowGap",
];

/** The faces Java draws CSS generic families in (lexicon.ts `javaFamily`), back to the families. */
const CSS_FAMILIES: ReadonlyMap<string, string> = new Map([
    [JAVA_SANS, "sans-serif"],
    [JAVA_SERIF, "serif"],
    [JAVA_MONO, "monospace"],
]);

/**
 * A label font as the browser draws it: the family the file names, without the Java face the desktop reading put
 * before a generic family or after a font Java does not have.
 * @param font - the font as the desktop reading gives it
 * @returns the font as Cytoscape Web draws it
 */
function cssFamily(font: StyleValue | null): StyleValue | null {
    if (typeof font !== "string") {
        return font;
    }
    const generic = CSS_FAMILIES.get(font);
    if (generic !== undefined) {
        return generic;
    }
    return font.endsWith(`, ${JAVA_SANS}`) ? `${font.slice(0, -JAVA_SANS.length)}sans-serif` : font;
}

/**
 * A raw border width doubled: the desktop resolver reads `NODE_BORDER_WIDTH` as the half desktop's fill leaves
 * showing (lexicon.ts `visibleBorder`), so twice the width reads as the whole of it.
 * @param raw - the raw value
 * @returns the doubled value, or the value as it was when it is not a number
 */
function doubled(raw: unknown): unknown {
    if (typeof raw === "string" && raw.trim() !== "" && Number.isFinite(Number(raw))) {
        return 2 * Number(raw);
    }
    return typeof raw === "number" && Number.isFinite(raw) ? 2 * raw : raw;
}

/**
 * A mapping with every raw value doubled.
 * @param m - the mapping
 * @returns the doubled mapping
 */
function doubledMapping(m: CytoscapeMapping): CytoscapeMapping {
    if (m.kind === "discrete") {
        return { ...m, table: m.table.map(([k, raw]) => [k, doubled(raw)] as const) };
    }
    if (m.kind === "continuous") {
        return {
            ...m,
            points: m.points.map((p) => ({
                ...p,
                below: doubled(p.below),
                value: doubled(p.value),
                above: doubled(p.above),
            })),
        };
    }
    return m;
}

/**
 * Turns a target's style into what Cytoscape Web reads of it, in place.
 * @param target - nodes or edges
 * @param s - the target's style, changed in place
 */
function webTargetStyle(target: StyleTarget, s: CytoscapeTargetStyle): void {
    if (target === "node") {
        s.dependencies.delete("nodeSizeLocked");
        const d = s.defaults.get(BORDER_VP);
        if (d !== undefined) {
            s.defaults.set(BORDER_VP, doubled(d));
        }
        const m = s.mappings.get(BORDER_VP);
        if (m !== undefined) {
            s.mappings.set(BORDER_VP, doubledMapping(m));
        }
        return;
    }
    for (const vp of UNREAD_EDGE_VPS) {
        s.defaults.delete(vp);
        s.mappings.delete(vp);
    }
}

/**
 * Turns a style into what Cytoscape Web reads of it, in place.
 * @param style - the style, changed in place
 */
function cytoscapeWebStyle(style: CytoscapeStyle): void {
    webTargetStyle("node", style.node);
    webTargetStyle("edge", style.edge);
}

/**
 * Turns each element's bypasses into what Cytoscape Web reads of them.
 * @param target - nodes or edges
 * @param maps - each element's bypasses
 * @returns the bypasses Cytoscape Web reads
 */
function cytoscapeWebBypasses(target: StyleTarget, maps: readonly CytoscapeBypass[]): CytoscapeBypass[] {
    return maps.map((m) => {
        if (m === null) {
            return m;
        }
        const out = new Map(m);
        if (target === "node") {
            if (out.has(BORDER_VP)) {
                out.set(BORDER_VP, doubled(out.get(BORDER_VP)));
            }
        } else {
            for (const vp of UNREAD_EDGE_VPS) {
                out.delete(vp);
            }
        }
        return out;
    });
}

/**
 * Which edges Cytoscape.js draws curved when every edge is a `bezier` edge: each loop, and each edge of a bundle
 * joining the same two nodes (either way round) but the middle one of an odd bundle (cyjs/cascade.ts
 * `straightenUnpairedBeziers`), so a lone edge is straight.
 * @param source - each edge's source node index
 * @param target - each edge's target node index
 * @returns whether each edge is curved
 */
function bezierCurved(source: ArrayLike<number>, target: ArrayLike<number>): boolean[] {
    const bundles = new Map<string, number[]>();
    const curved = Array.from({ length: source.length }, (_, e) => source[e] === target[e]);
    for (let e = 0; e < source.length; e++) {
        const [s, t] = [source[e], target[e]];
        if (s !== t) {
            const key = s < t ? `${s} ${t}` : `${t} ${s}`;
            const bundle = bundles.get(key) ?? [];
            bundle.push(e);
            bundles.set(key, bundle);
        }
    }
    for (const bundle of bundles.values()) {
        const middle = bundle.length % 2 === 1 ? bundle[(bundle.length - 1) / 2] : -1;
        for (const e of bundle) {
            curved[e] = e !== middle;
        }
    }
    return curved;
}

/**
 * Turns the desktop resolver's values, read from a style and bypasses that went through `cytoscapeWebStyle()` and
 * `cytoscapeWebBypasses()`, into what Cytoscape Web draws, in place: a hexagon its whole height, a border its whole
 * width (the resolver gives back the whole of a border desktop's fill does not cover, which here is twice it), a
 * label font the browser's, the edges curved as Cytoscape.js bezier edges, and none of desktop's own arrowhead,
 * loop and fan columns.
 * @param target - nodes or edges
 * @param out - the values per property, changed in place
 * @param ends - the edges' ends, for edges
 * @param ends.source - each edge's source node index
 * @param ends.target - each edge's target node index
 */
function cytoscapeWebValues(
    target: StyleTarget,
    out: Partial<Record<string, StyleColumn>>,
    ends?: { readonly source: ArrayLike<number>; readonly target: ArrayLike<number> },
): void {
    if (out.labelFont !== undefined) {
        out.labelFont = out.labelFont.map((f) => cssFamily(f));
    }
    if (target === "edge") {
        for (const p of DESKTOP_EDGE_COLUMNS) {
            Reflect.deleteProperty(out, p);
        }
        if (ends !== undefined) {
            out.curved = bezierCurved(ends.source, ends.target);
        }
        return;
    }
    const { borderWidth, shape, height } = out;
    if (shape !== undefined && height !== undefined) {
        // undoes squashHexagons: h' = (h - w) * aspect + w with w = min(2 * border, h)
        out.height = height.map((h, i): StyleValue | null => {
            const b = borderWidth?.[i];
            const w = typeof b === "number" ? 2 * b : 0;
            return shape[i] === "hexagon" && typeof h === "number" && h > w ? (h - w) / HEXAGON_ASPECT + w : h;
        });
    }
    if (borderWidth !== undefined) {
        out.borderWidth = borderWidth.map((b, i) =>
            typeof b !== "number" || borderUnderFill((p) => out[p]?.[i] ?? null) ? b : b / 2,
        );
    }
}

/**
 * The steps that read a style as a program draws it: Cytoscape Web's above, or none for Cytoscape desktop, whose
 * reading the resolver is.
 */
interface CytoscapeProgramReading {
    /** The program's tool defaults. */
    readonly tool: "cytoscape" | "cytoscape-web";
    /** Whether the program fills a mapping's missing shared column from the plain one. */
    readonly sharedFallback: boolean;
    /** Turns the style into what the program reads of it, in place. */
    readonly style: (style: CytoscapeStyle) => void;
    /** Turns each element's bypasses into what the program reads of them. */
    readonly bypasses: (target: StyleTarget, maps: CytoscapeBypass[]) => CytoscapeBypass[];
    /** Turns the resolver's values into what the program draws, in place. */
    readonly values: typeof cytoscapeWebValues;
}

/**
 * How a program reads a CX or CX2 style.
 * @param program - the program, Cytoscape desktop unless `"cytoscape-web"`
 * @returns its reading
 */
export function cytoscapeProgramReading(program: "cytoscape" | "cytoscape-web" | undefined): CytoscapeProgramReading {
    if (program === "cytoscape-web") {
        return {
            tool: program,
            sharedFallback: false,
            style: cytoscapeWebStyle,
            bypasses: cytoscapeWebBypasses,
            values: cytoscapeWebValues,
        };
    }
    return {
        tool: "cytoscape",
        sharedFallback: true,
        style: () => undefined,
        bypasses: (_target, maps) => maps,
        values: () => undefined,
    };
}
