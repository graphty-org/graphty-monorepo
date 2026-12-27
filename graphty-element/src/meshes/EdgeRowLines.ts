import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { INVALID_INDEX } from "@graphty/graph-format";

import type { EdgeStyleConfig } from "../config";
import { drawnText } from "../config/RichTextStyle";
import { EDGE_CONSTANTS } from "../constants/meshConstants";
import { GraphtyError } from "../errors/GraphtyError";
import { type EdgePaint, isPlainPaint } from "../managers/StylePainter";
import { EXTENT_FLOATS, type RowTable } from "../render/RowTable";
import type { ArrowCapBatch } from "./ArrowCapBatch";
import { DirtyRuns } from "./DirtyRuns";
import type { EdgeLineBatch } from "./EdgeLineBatch";
import { EdgeMesh } from "./EdgeMesh";
import type { Xyz } from "./edgeRoute";
import { batchUploadFrames } from "./FrameRoster";
import type { MeshCache } from "./MeshCache";
import { CURVE_STRIDE, curvePath, curveSpan, MAX_PIECES } from "./pulledCurve";
import { type PulledHead, pulledHeadBatch, pulledHeadOf, roundRow } from "./pulledHead";
import {
    holdStraightPieces,
    type LeanLines,
    type PulledLineBatch,
    type PulledRowTextures,
    type StraightPieceHolder,
} from "./PulledLineBatch";

/** Style keys a row line may set: any other needs an `Edge` (a label or a band is drawn by one). */
const ROW_STYLE_KEYS = new Set(["line", "label", "tooltip", "arrowHead", "arrowTail", "band", "visible"]);

/**
 * Line keys a row line draws exactly as an `Edge`'s pulled straight line does. A curve, a fan, a gap, bends, a
 * support point is shaped per edge, and an animation (a non-zero `animationSpeed`) moves, so each needs an `Edge`.
 */
const ROW_LINE_KEYS = new Set([
    "type",
    "animationSpeed",
    "width",
    "color",
    "opacity",
    "minScreenWidth",
    "route",
    // a dashed or dotted line's pattern, which a pulled line draws in its shader (`EdgeMesh.pulledPattern`)
    "dashLength",
    "dashGap",
    "dashArray",
    "patternCount",
    "drawOrder",
    // a lone curve with no head ({@link EdgeRowLines.drawsCurve}); one a bundle fans is drawn by an `Edge`
    "bezier",
    "fanned",
]);

/** The entries past its first a curve's run may take: a curve of {@link MAX_PIECES} takes this many more. */
const RUN = Math.ceil(MAX_PIECES / CURVE_STRIDE) - 1;

/**
 * Whether every key set on a style block is one of the keys named.
 * @param block - The block.
 * @param keys - The keys it may set.
 * @returns False when it sets any other.
 */
function setsOnly(block: object, keys: ReadonlySet<string>): boolean {
    return Object.entries(block).every(([key, value]) => value === undefined || value === false || keys.has(key));
}

/** What a row line is drawn with: a straight pulled piece, the batch it came from, and its nodes' rows. */
/** A row's batch column value when the row draws no line here. */
const NO_LINE = -1;

/** The node rows that moved: a flag a row, 1 for moved; true for every row; null for none. */
type MovedEnds = Uint8Array | true | null;

/** Floats a curve's box takes in {@link LineColumns.box}. */
const BOX_FLOATS = 6;

/** The first rows the line columns hold before they grow. */
const FIRST_ROWS = 1024;

/**
 * The row lines, by edge row, as columns: no object per row line (43 B an edge at a million).
 */
class LineColumns {
    /** Each row's batch, as its place in {@link batches}, or {@link NO_LINE}. */
    batchOf = new Int32Array(FIRST_ROWS).fill(NO_LINE);
    piece = new Int32Array(FIRST_ROWS);
    source = new Int32Array(FIRST_ROWS);
    target = new Int32Array(FIRST_ROWS);
    /** 1 for a row the edge masks hide: its piece draws nothing, and keeps its rows here to be shown again. */
    hidden = new Uint8Array(FIRST_ROWS);
    /**
     * Each row's head's batch, as its place in `EdgeRowLines.capBatches`, or {@link NO_LINE} for no head; empty until a
     * row has a head ({@link LineColumns.holdHeads}), so lines with no heads keep nothing for them. Read past its end
     * as no head.
     */
    capBatchOf = new Int32Array(0);
    capSlot = new Int32Array(0);
    /**
     * Each row's curve, empty until a row draws one ({@link LineColumns.holdCurves}), so straight lines keep nothing
     * for them: 1 for a curve; its block in the route table (-1 for none) and the points written there; and the
     * entries past its first its run took, {@link RUN} a row, -1 for none. Read past its end as no curve. `box` holds
     * the box in graph-root's space around a curve's points, {@link BOX_FLOATS} a row (least x, y, z, then most), so
     * an edge pick away from a curve reads none of its points (issue #11870).
     */
    curve = new Uint8Array(0);
    route = new Int32Array(0);
    points = new Int32Array(0);
    runs = new Int32Array(0);
    box = new Float32Array(0);

    /** Size the curve columns to the line columns, the first time a row draws a curve. */
    holdCurves(): void {
        const rows = this.batchOf.length;
        if (this.curve.length < rows) {
            const curve = new Uint8Array(rows);
            curve.set(this.curve);
            const route = new Int32Array(rows).fill(-1);
            route.set(this.route);
            const points = new Int32Array(rows);
            points.set(this.points);
            const runs = new Int32Array(rows * RUN).fill(-1);
            runs.set(this.runs);
            const box = new Float32Array(rows * BOX_FLOATS);
            box.set(this.box);
            this.curve = curve;
            this.route = route;
            this.points = points;
            this.runs = runs;
            this.box = box;
        }
    }

    /**
     * Whether a row draws a curve.
     * @param row - The edge row.
     * @returns True when it does.
     */
    curved(row: number): boolean {
        return (this.curve[row] ?? 0) === 1;
    }

    /** Size the head columns to the line columns, the first time a row takes a head. */
    holdHeads(): void {
        if (this.capBatchOf.length < this.batchOf.length) {
            const capBatchOf = new Int32Array(this.batchOf.length).fill(NO_LINE);
            capBatchOf.set(this.capBatchOf);
            const capSlot = new Int32Array(this.batchOf.length);
            capSlot.set(this.capSlot);
            this.capBatchOf = capBatchOf;
            this.capSlot = capSlot;
        }
    }

    has(row: number): boolean {
        return (this.batchOf[row] ?? NO_LINE) !== NO_LINE;
    }

    set(row: number, batch: number, piece: number, source: number, target: number): void {
        if (row >= this.batchOf.length) {
            const rows = Math.max(row + 1, this.batchOf.length * 2);
            const grown = (from: Int32Array<ArrayBuffer>): Int32Array<ArrayBuffer> => {
                const to = new Int32Array(rows);
                to.set(from);
                return to;
            };
            const batchOf = grown(this.batchOf);
            batchOf.fill(NO_LINE, this.batchOf.length);
            this.batchOf = batchOf;
            if (this.capBatchOf.length > 0) {
                const capBatchOf = grown(this.capBatchOf);
                capBatchOf.fill(NO_LINE, this.capBatchOf.length);
                this.capBatchOf = capBatchOf;
                this.capSlot = grown(this.capSlot);
            }
            this.piece = grown(this.piece);
            this.source = grown(this.source);
            this.target = grown(this.target);
            const hidden = new Uint8Array(rows);
            hidden.set(this.hidden);
            this.hidden = hidden;
            if (this.curve.length > 0) {
                this.holdCurves();
            }
        }

        this.batchOf[row] = batch;
        this.piece[row] = piece;
        this.source[row] = source;
        this.target[row] = target;
        this.hidden[row] = 0;
        if (row < this.capBatchOf.length) {
            this.capBatchOf[row] = NO_LINE;
        }
        if (row < this.curve.length) {
            this.curve[row] = 0;
        }
    }
}

/** What a style draws a row line with ({@link EdgeRowLines.paintRow}); `setLook` copies `rgb`, so it is shared. */
interface RowLook {
    readonly style: EdgeStyleConfig;
    readonly draws: boolean;
    readonly width: number;
    readonly color: string;
    /** Its pieces' color, opacity and drawn width (`EdgeMesh.drawnLineWidth`). */
    readonly piece: PulledLineOrder["look"];
    /** Whether it was judged for a 2D scene, whose head is placed at full size (`pulledHeadOf`). */
    readonly flat: boolean;
    /** Its head drawn from the row table, null for none; only judged when the style draws one. */
    readonly head: PulledHead | null;
    /** Whether its line is a lone curve ({@link EdgeRowLines.drawsCurve}), placed on the CPU from its rows. */
    readonly curve: boolean;
    /** Its head's cap batch, found once for every row the look paints. */
    headBatch?: ArrowCapBatch;
    /** In 2D, the line batch an `Edge` of this look draws into, made once for every row the look paints. */
    objectLine?: EdgeLineBatch | null;
}

/**
 * A 2D pulled line batch's mesh to the line batch an `Edge` of its width draws into: the graph's opaque order draws it
 * right after that batch. A 2D scene draws coplanar meshes in the order their materials were made, and a pulled batch's
 * is made at its first row, which may come long after the first `Edge` of its width.
 */
export const pulledLineSortsWith = new WeakMap<AbstractMesh, AbstractMesh>();

/** What {@link pullLine} makes a pulled line from. */
export interface PulledLineOrder {
    readonly options: { styleId: string; width: number; color: string };
    readonly style: EdgeStyleConfig;
    readonly rows: () => PulledRowTextures;
    /** How the line is routed and drawn (`EdgeMesh.pulledBatch`'s `edge`). */
    readonly route: Parameters<typeof EdgeMesh.pulledBatch>[5];
    /** Its piece's color, opacity and drawn width (`EdgeMesh.drawnLineWidth`). */
    readonly look: { readonly color: Color3; readonly opacity: number; readonly width: number };
    /** Whether it is a curve, which takes its draw slot when first placed (`PulledLineBatch.acquire`). */
    readonly curve: boolean;
    /** Where a caller keeps the 2D line batch of its look, so it is found once; unset, it is looked up each time. */
    readonly held?: {
        objectLine?: EdgeLineBatch | null;
        /** The pulled batch the last line of this holder (one style's: a row line's look) was drawn into ({@link pullLine}). */
        lineBatch?: {
            readonly cache: MeshCache;
            readonly batches: number;
            readonly lean: LeanLines | undefined;
            readonly straightInCurve: boolean | undefined;
            readonly batch: PulledLineBatch;
        };
    };
}

/**
 * Make a pulled line, the one way an `Edge` (`Edge.pullLine`) and a row line ({@link EdgeRowLines.paintRow}) both make
 * one: in 2D, the line batch of its width first, and the pulled batch drawn where it draws ({@link pulledLineSortsWith}):
 * the objects path draws a width's lines in the order their batches were made (#10083, #10387). Then a piece of the
 * pulled batch, given the line's look. A caller makes a head's batch before calling this, as an object edge makes its
 * cap before its line.
 * @param scene - The scene.
 * @param cache - The mesh cache.
 * @param order - The line.
 * @returns The batch and the piece; a null piece, with the error, when the card can hold no more of the batch.
 */
export function pullLine(
    scene: Scene,
    cache: MeshCache,
    order: PulledLineOrder,
): { batch: PulledLineBatch; piece: number } | { batch: PulledLineBatch; piece: null; refused: GraphtyError } {
    const { options, style, look, held = {} } = order;
    if (EdgeMesh.drawsFlat(scene) && (held.objectLine === undefined || held.objectLine?.disposed === true)) {
        held.objectLine = EdgeMesh.lineBatch(cache, options, style, scene, false, true);
    }

    // Found once for the lines a holder (a row line's look) draws one after another: finding it builds its cache key
    // from the style, and showing a layer over 100,000 row lines spent about 55 ms on those keys (issue #11470). The
    // cache only grows until it is cleared, which disposes every batch, so the same cache at the same size, and a
    // batch not disposed, finds the same batch.
    const kept = held.lineBatch;
    const { lean, straightInCurve } = order.route ?? {};
    const batch =
        kept?.cache === cache &&
        kept.batches === cache.pulledBatchMap.size &&
        kept.lean === lean &&
        kept.straightInCurve === straightInCurve &&
        !kept.batch.mesh.isDisposed()
            ? kept.batch
            : EdgeMesh.pulledBatch(cache, options, style, scene, order.rows, order.route);
    held.lineBatch = { cache, batches: cache.pulledBatchMap.size, lean, straightInCurve, batch };
    if (EdgeMesh.drawsFlat(scene) && held.objectLine) {
        pulledLineSortsWith.set(batch.mesh, held.objectLine.mesh);
    }

    let piece: number;
    try {
        piece = batch.acquire(look.width, style.line?.drawOrder, order.curve);
    } catch (error) {
        if (error instanceof GraphtyError && error.code === "E_TOO_LARGE") {
            return { batch, piece: null, refused: error };
        }

        throw error;
    }

    batch.setLook(piece, look.color, look.opacity, look.width);
    return { batch, piece };
}

/** What {@link EdgeRowLines} reads from the graph. */
export interface EdgeRowLinesHost {
    readonly scene: Scene;
    readonly cache: MeshCache;
    readonly rows: RowTable;
    /** Whether lines take the lean program (`GraphContext.leansLines`). */
    readonly lean: () => LeanLines;
    /** Ask for a frame, so a row painted or unpainted shows. */
    readonly requestFrame: () => void;
    /** Whether no layout is moving the rows, so heads are placed on the CPU at rest (`restPlacement.ts`). */
    readonly settled: () => boolean;
    /**
     * A test of whether a point lies outside a node row's drawn shape, as an `Edge` cuts its curve there
     * (`Edge.outside`); null for a row it cannot measure. Unset, no curve is drawn here.
     */
    readonly outside?: (row: number, centre: Xyz) => ((x: number, y: number, z: number) => boolean) | null;
    /** How many edges join two node rows, either way round: a curve in a bundle of more fans, and an `Edge` draws it. */
    readonly edgesJoining?: (source: number, target: number) => number;
    /** A curve the card cannot hold more of: the row is painted again, and its `Edge` draws it and reports it. */
    readonly refused?: (row: number) => void;
    /**
     * Whether arrowheads are sized on screen (`layoutBehavior.edge.arrowMinPixels`): a head is then placed by an
     * `Edge` from the camera, never drawn here. Unset, never.
     */
    readonly sizesArrowsOnScreen?: () => boolean;
}

/**
 * Edge rows drawn with no `Edge`: each a straight line pulled from its two nodes' rows, the piece an `Edge`'s plain
 * pulled line takes (`Edge.pullLine`), with the same look. Only under `"batched"`, for the lazy-edge stage of
 * design/rendering/row-renderer.md. {@link EdgeRowLines.paintRow} returns false for a paint only an `Edge` draws;
 * a self-loop, a route the layout's map arcs, and an end drawn behind edges are the caller's to rule out.
 */
export class EdgeRowLines implements StraightPieceHolder {
    /**
     * Each drawn row's line, at its row: a million-row load spent about 0.3 s of CPU in a map keyed by row
     * (design/rendering/cosmos-gap.md G8). Rows are dense, so the array stays packed when a load paints in order.
     */
    private lines = new LineColumns();
    /** The batches the row lines are drawn in, one per look: a row names its batch by its place here. */
    private readonly batches: PulledLineBatch[] = [];
    /** The batches the row lines' heads are drawn in, one per shape and opacity: a row names its batch by its place. */
    private readonly capBatches: ArrowCapBatch[] = [];
    private drawn = 0;
    /** The batches, by their place in {@link batches}, that draw plain paints (`plainEdgePaint`). */
    private readonly plainBatches = new Set<number>();
    /** Of {@link drawn}, the rows drawn in a plain batch. */
    private plainDrawn = 0;
    private lastLook: RowLook | null = null;
    /** The rows whose line was drawn, removed, hidden or shown since the edge ID target last took them. */
    private readonly changes = new DirtyRuns();
    /** Of {@link drawn}, the rows drawn as a curve. */
    private curves = 0;
    /** The curve rows painted since {@link EdgeRowLines.placeCurves} last placed them, in paint order. */
    private unplaced: number[] = [];
    /** The row table's drawn writes when every curve was last placed; -1 for never. */
    private curvesPlacedAt = -1;
    /** The rows whose curve the card could not hold: an `Edge` draws them ({@link EdgeRowLinesHost.refused}). */
    private readonly refusedCurves = new Set<number>();
    /** The row table's bounds when the curves were last placed ({@link EdgeRowLines.movedEnds}); null for never. */
    private placedBounds: Float32Array | null = null;
    /** The node rows {@link EdgeRowLines.endChanged} named since the curves were last placed. */
    private readonly changedEnds = new Set<number>();
    /** The row table's extents when the curves were last placed (`RowTable.rowExtent`); null for never. */
    private placedExtents: Float32Array | null = null;
    /** A curve's two centers, reused by each placement. */
    private readonly ends = new Float64Array(6);

    /**
     * Start with no edge row drawn.
     * @param host - What it reads from the graph.
     */
    constructor(private readonly host: EdgeRowLinesHost) {
        holdStraightPieces(host.scene, this);
    }

    /**
     * How many edge rows are drawn here.
     * @returns The count.
     */
    get count(): number {
        return this.drawn;
    }

    /**
     * How many edge rows are drawn from a plain paint, past `limits.objectEdges` (`plainEdgePaint`).
     * @returns The count.
     */
    get plainCount(): number {
        return this.plainDrawn;
    }

    /**
     * The edge rows drawn from a plain paint, past `limits.objectEdges` (`plainEdgePaint`).
     * @returns Their rows.
     */
    plainRows(): number[] {
        return this.plainDrawn === 0
            ? []
            : this.drawnRows().filter((row) => this.plainBatches.has(this.lines.batchOf[row]));
    }

    /**
     * The objects held in plain arrays here, beyond the per-look batch list: every object slot of every
     * other array field, so a list that keeps an object per row line shows up however it is named.
     * @returns How many.
     * @internal
     */
    get rowObjects(): number {
        let count = 0;
        for (const [key, value] of Object.entries(this)) {
            if (key !== "batches" && Array.isArray(value)) {
                count += value.filter((slot) => typeof slot === "object" && slot !== null).length;
            }
        }

        return count;
    }

    /**
     * Whether an edge row is drawn here.
     * @param row - The edge row.
     * @returns True when it is.
     */
    has(row: number): boolean {
        return this.lines.has(row);
    }

    /**
     * The edge rows drawn here.
     * @returns Them, a copy.
     */
    rows(): number[] {
        return this.drawnRows();
    }

    /**
     * The nodes' rows an edge row's line is pulled from.
     * @param row - The edge row.
     * @returns Its source and target rows, or undefined for a row not drawn here.
     * @internal
     */
    endsOf(row: number): [number, number] | undefined {
        const { lines } = this;
        return lines.has(row) ? [lines.source[row], lines.target[row]] : undefined;
    }

    /**
     * One end's node row of an edge row's line, with no array made: what the label pass reads for each of the
     * edges a batch draws with no `Edge`.
     * @param row - The edge row.
     * @param end - 0 for its source, 1 for its target.
     * @returns The node row, or -1 for a row not drawn here.
     * @internal
     */
    endRow(row: number, end: 0 | 1): number {
        const { lines } = this;
        if (!lines.has(row)) {
            return -1;
        }
        return end === 0 ? lines.source[row] : lines.target[row];
    }

    /**
     * Visit each shown row line, in row order, with no object made per row: what an edge pick measures for the
     * edges drawn with no `Edge`.
     * @param visit - Given the edge row and its source and target node rows.
     * @param only - Visit only these edge rows (those not drawn here or hidden are skipped); every row when absent.
     */
    forEachShown(visit: (row: number, source: number, target: number) => void, only?: readonly number[]): void {
        const { batchOf, hidden, source, target, curve } = this.lines;
        if (only !== undefined) {
            for (const row of only) {
                if ((batchOf[row] ?? NO_LINE) !== NO_LINE && hidden[row] === 0 && (curve[row] ?? 0) === 0) {
                    visit(row, source[row], target[row]);
                }
            }

            return;
        }

        if (this.drawn === 0) {
            return;
        }

        for (let row = 0; row < batchOf.length; row++) {
            if (batchOf[row] !== NO_LINE && hidden[row] === 0 && (curve[row] ?? 0) === 0) {
                visit(row, source[row], target[row]);
            }
        }
    }

    /**
     * Visit each shown curve, in row order, with the points it is drawn through ({@link EdgeRowLines.forEachShown}
     * visits only straight lines): what an edge pick and the camera's framing measure for the curves drawn with no
     * `Edge`.
     * @param visit - Given the edge row and its points in graph-root's space, four floats a point (x, y, z, then 0).
     * @param only - Visit only these edge rows; every row when absent.
     * @param near - Asked first with the box around a curve's points in graph-root's space (least x, y, z, then most,
     *   at `at` in `box`): a curve it answers false for is skipped with none of its points read.
     */
    forEachShownCurve(
        visit: (row: number, points: Float32Array) => void,
        only?: Iterable<number>,
        near?: (box: Float32Array, at: number) => boolean,
    ): void {
        if (this.curves === 0) {
            return;
        }

        const { lines } = this;
        const each = (row: number): void => {
            if (
                lines.curved(row) &&
                lines.hidden[row] === 0 &&
                lines.route[row] >= 0 &&
                (near === undefined || near(lines.box, row * BOX_FLOATS))
            ) {
                visit(row, this.batches[lines.batchOf[row]].routePoints(lines.route[row], lines.points[row]));
            }
        };
        if (only !== undefined) {
            for (const row of only) {
                each(row);
            }

            return;
        }

        for (let row = 0; row < lines.curve.length; row++) {
            each(row);
        }
    }

    /**
     * Whether an edge row is drawn here as a curve.
     * @param row - The edge row.
     * @returns True when it is.
     */
    isCurve(row: number): boolean {
        return this.lines.has(row) && this.lines.curved(row);
    }

    /**
     * The curves drawn here whose two nodes more than one edge now joins ({@link EdgeRowLinesHost.edgesJoining}): a
     * curve in a bundle fans, so each is painted again and its `Edge` draws it (one that does not fan, `line.fanned`
     * false, is drawn here again).
     * @returns Their edge rows, in row order.
     */
    bundledCurveRows(): number[] {
        const { edgesJoining } = this.host;
        const rows: number[] = [];
        if (this.curves === 0 || edgesJoining === undefined) {
            return rows;
        }

        const { curve, source, target } = this.lines;
        for (let row = 0; row < curve.length; row++) {
            if (curve[row] === 1 && edgesJoining(source[row], target[row]) > 1) {
                rows.push(row);
            }
        }

        return rows;
    }

    /**
     * The shown curves' edge rows: the edge ID target draws only straight lines, so a hover measures these whatever
     * its window names, as it measures a curved `Edge`.
     * @returns The rows, in row order.
     */
    shownCurveRows(): number[] {
        const rows: number[] = [];
        this.forEachShownCurve((row) => rows.push(row));
        return rows;
    }

    /**
     * Whether an edge row's line is hidden ({@link EdgeRowLines.setHidden}).
     * @param row - The edge row.
     * @returns True for a drawn row that is hidden; false for a shown one or a row not drawn here.
     * @internal
     */
    isHidden(row: number): boolean {
        return this.lines.has(row) && this.lines.hidden[row] === 1;
    }

    /**
     * Hide or show an edge row's line, as the edge masks say: its piece draws nothing while hidden and keeps its
     * place, look and nodes' rows, so a time window that hides and shows rows builds no `Edge` and writes only the
     * pieces' hidden flags. Nothing for a row not drawn here.
     * @param row - The edge row.
     * @param hidden - Whether it is hidden.
     */
    setHidden(row: number, hidden: boolean): void {
        const { lines } = this;
        if (!lines.has(row) || (lines.hidden[row] === 1) === hidden) {
            return;
        }

        lines.hidden[row] = hidden ? 1 : 0;
        this.hidePieces(row, hidden);
        this.changed(row);
        this.showHead(row);
        this.host.requestFrame();
    }

    /**
     * {@link EdgeRowLines.setHidden} for many rows at once, as a visibility mask says: a row the mask holds is shown,
     * any other drawn row is hidden. A time window's jump changes tens of thousands of rows, so this reads the
     * columns straight and asks for one frame, not one a row (#6025).
     * @param rows - The edge rows; rows not drawn here are skipped.
     * @param visible - The visible edges, or null when nothing hides.
     */
    setHiddenRows(rows: ArrayLike<number>, visible: { has(row: number): boolean } | null): void {
        const { batchOf, hidden, piece } = this.lines;
        let changed = false;
        for (let at = 0; at < rows.length; at++) {
            const row = rows[at];
            const batch = batchOf[row] ?? NO_LINE;
            const flag = visible === null || visible.has(row) ? 0 : 1;
            if (batch === NO_LINE || hidden[row] === flag) {
                continue;
            }

            hidden[row] = flag;
            this.hidePieces(row, flag === 1, batch, piece[row]);
            this.changed(row);
            this.showHead(row);
            changed = true;
        }

        if (changed) {
            this.host.requestFrame();
        }
    }

    /**
     * Whether a paint is one a row line draws: a shown, plain solid straight line with no cap, words or band,
     * while lines do not fade by age. A hidden paint is refused: an `Edge` hides its line.
     * @param style - The resolved style.
     * @returns True when no `Edge` is needed.
     */
    draws(style: EdgeStyleConfig): boolean {
        return (
            this.drawsStyle(style) &&
            !batchUploadFrames.edgeAges(this.host.scene).on &&
            (EdgeMesh.drawsNoCap(style.arrowHead) || this.host.sizesArrowsOnScreen?.() !== true)
        );
    }

    /**
     * The rows drawn here with a head, which an `Edge` draws instead once heads are sized on screen
     * ({@link EdgeRowLinesHost.sizesArrowsOnScreen}).
     * @returns The edge rows.
     */
    headRows(): number[] {
        const { lines } = this;
        return this.drawnRows(lines).filter((row) => (lines.capBatchOf[row] ?? NO_LINE) !== NO_LINE);
    }

    /**
     * Whether a style alone is one a row line draws ({@link EdgeRowLines.draws} but for the scene's fading by age).
     * @param style - The resolved style.
     * @returns True when it is.
     */
    private drawsStyle(style: EdgeStyleConfig): boolean {
        const line = style.line ?? {};
        return (
            style.visible !== false &&
            (line.width ?? EDGE_CONSTANTS.DEFAULT_LINE_WIDTH) > 0 &&
            setsOnly(style, ROW_STYLE_KEYS) &&
            setsOnly(line, ROW_LINE_KEYS) &&
            EdgeMesh.pulledPattern(style, line.width ?? EDGE_CONSTANTS.DEFAULT_LINE_WIDTH) !== null &&
            !line.animationSpeed &&
            (!EdgeMesh.pullsCurve(style) || EdgeRowLines.drawsCurve(style)) &&
            drawnText(style.label) === undefined &&
            (EdgeMesh.drawsNoCap(style.arrowHead) || pulledHeadOf(style) !== null) &&
            EdgeMesh.drawsNoCap(style.arrowTail) &&
            style.band?.color === undefined
        );
    }

    /**
     * Whether a curved style is one a row line draws: a lone solid curve (`line.bezier`) with no head, on no raised
     * route, placed on the CPU from its rows as `Edge.pullCurve` places it ({@link EdgeRowLines.placeCurves}).
     * @param style - The resolved style.
     * @returns True when it is.
     */
    private static drawsCurve(style: EdgeStyleConfig): boolean {
        const line = style.line ?? {};
        return (
            line.bezier === true &&
            (line.route === undefined || line.route === "straight") &&
            EdgeMesh.drawsNoCap(style.arrowHead) &&
            EdgeMesh.pulledPattern(style, line.width ?? EDGE_CONSTANTS.DEFAULT_LINE_WIDTH) === undefined
        );
    }

    /**
     * What a style draws a row line with, decided once for every row painted with that style in a row: a load paints
     * a million rows with one style object (`StylePainter.edgePaint` reuses it).
     * @param style - The resolved style.
     * @returns Its look.
     */
    private lookOf(style: EdgeStyleConfig): RowLook {
        const flat = EdgeMesh.drawsFlat(this.host.scene);
        if (this.lastLook?.style !== style || this.lastLook.flat !== flat) {
            const color = style.line?.color ?? "#FFFFFF";
            const head = EdgeMesh.drawsNoCap(style.arrowHead) ? null : pulledHeadOf(style, flat);
            // a curve is pulled in 3D only, with a host that measures its ends (`Edge.pullsLine`)
            const curve = EdgeMesh.pullsCurve(style);
            const width = style.line?.width ?? EDGE_CONSTANTS.DEFAULT_LINE_WIDTH;
            this.lastLook = {
                style,
                // a head a 2D scene does not pull (`pulledHeadOf`) is drawn by an `Edge`
                draws:
                    this.drawsStyle(style) &&
                    (head !== null || EdgeMesh.drawsNoCap(style.arrowHead)) &&
                    (!curve || (!flat && this.host.outside !== undefined)),
                curve,
                width,
                color,
                piece: {
                    color: Color3.FromHexString(color),
                    opacity: EdgeMesh.opacityOf(style),
                    width: EdgeMesh.drawnLineWidth(style, this.host.scene, width).width,
                },
                flat,
                head,
            };
        }

        return this.lastLook;
    }

    /**
     * Draw an edge row from its paint, between its two nodes' rows, replacing what drew it before.
     * @param row - The edge row.
     * @param source - Its source node's row.
     * @param target - Its target node's row.
     * @param paint - Its paint.
     * @returns False, drawing nothing, for a paint only an `Edge` draws ({@link EdgeRowLines.draws}).
     */
    paintRow(row: number, source: number, target: number, paint: EdgePaint): boolean {
        this.unpaintRow(row);
        const { style, meshKey } = paint;
        const look = this.lookOf(style);
        const { scene, cache, rows } = this.host;
        const { head } = look;
        // a head is stood at closed ends: a round one at each end, which the shader reaches with no ray
        // (`Edge.interceptPointsFromColumns`)
        if (!this.drawsRow(look, row, source, target)) {
            return false;
        }

        const { width, color } = look;
        // a head's batch is made before its line's, as an object edge makes its cap first: a head and the line under
        // it are coplanar, and two opaque meshes draw in the order they were made
        const headBatch = head === null ? null : this.headBatchOf(look, head);
        // ...and in 2D its line's batch after it, though this row draws none there: an `Edge` drawn later (one a layout
        // routes) shares it, and a 2D scene draws coplanar meshes in the order they were made, so made only then it drew
        // over every head made since, where the objects path draws it under them
        const made = pullLine(scene, cache, {
            options: { styleId: meshKey, width, color },
            style,
            rows: () => rows,
            route: {
                route: "straight",
                lean: this.host.lean(),
                straightInCurve: this.joinsCurves(head, source, target),
            },
            look: look.piece,
            curve: look.curve,
            held: look,
        });
        if (made.piece === null) {
            // a batch the card cannot hold more of: the row's `Edge` draws it, and reports it (`Edge.refuseTooLarge`)
            return false;
        }

        const { batch, piece } = made;
        batch.setRows(piece, source, target);
        batch.restFrom(this.host);
        let at = this.batches.indexOf(batch);
        if (at === -1) {
            at = this.batches.push(batch) - 1;
        }

        this.lines.set(row, at, piece, source, target);
        this.startLine(row, batch, piece, look.curve);

        if (head !== null && headBatch !== null) {
            batch.setCapBack(piece, head.lineStop, head.look, this.host);
            this.paintHead(row, head, headBatch, source, target);
        }

        this.drawn++;
        this.changed(row);
        if (isPlainPaint(paint)) {
            this.plainBatches.add(at);
            this.plainDrawn++;
        }

        this.host.requestFrame();
        return true;
    }

    /**
     * Stop drawing an edge row here; nothing for a row not drawn here.
     * @param row - The edge row.
     */
    unpaintRow(row: number): void {
        const { lines } = this;
        if (lines.has(row)) {
            this.releaseCurve(row);
            this.batches[lines.batchOf[row]].release(lines.piece[row]);
            this.releaseHead(row);
            this.plainDrawn -= this.plainBatches.has(lines.batchOf[row]) ? 1 : 0;
            lines.batchOf[row] = NO_LINE;
            this.drawn--;
            this.changed(row);
            this.host.requestFrame();
        }
    }

    /**
     * A freeze renumbered the rows: each line moves to its edge's new row and is pulled from its nodes' new rows,
     * and a line whose edge row or either node row the freeze dropped stops being drawn.
     * @param nodeRemap - The freeze's node remap: old row to new, INVALID_INDEX for a dropped row; null when none moved.
     * @param edgeRemap - The freeze's edge remap, the same way.
     */
    rowsMoved(nodeRemap: ArrayLike<number> | null, edgeRemap: ArrayLike<number> | null): void {
        if ((nodeRemap === null && edgeRemap === null) || this.drawn === 0) {
            return;
        }

        const moved = (remap: ArrayLike<number> | null, row: number): number =>
            remap === null ? row : (remap[row] ?? INVALID_INDEX);
        const { lines } = this;
        this.lines = new LineColumns();
        this.drawn = 0;
        this.plainDrawn = 0;
        for (const row of this.drawnRows(lines)) {
            const batch = this.batches[lines.batchOf[row]];
            const piece = lines.piece[row];
            const edge = moved(edgeRemap, row);
            const source = moved(nodeRemap, lines.source[row]);
            const target = moved(nodeRemap, lines.target[row]);
            const capBatch = lines.capBatchOf[row] ?? NO_LINE;
            if (edge === INVALID_INDEX || source === INVALID_INDEX || target === INVALID_INDEX) {
                this.moveCurve(lines, row, null);
                batch.release(piece);
                if (capBatch !== NO_LINE) {
                    this.capBatches[capBatch].release(lines.capSlot[row]);
                }

                continue;
            }

            const hidden = lines.hidden[row] === 1;
            batch.setRows(piece, source, target);
            this.lines.set(edge, lines.batchOf[row], piece, source, target);
            this.lines.hidden[edge] = hidden ? 1 : 0;
            this.moveCurve(lines, row, edge);
            if (capBatch !== NO_LINE) {
                this.lines.holdHeads();
                this.lines.capBatchOf[edge] = capBatch;
                this.lines.capSlot[edge] = lines.capSlot[row];
            }
            this.showHead(edge);
            this.drawn++;
            this.plainDrawn += this.plainBatches.has(lines.batchOf[row]) ? 1 : 0;
        }

        // the unplaced curves' rows moved with them, and a node renumbering moves the bounds they are compared with:
        // every curve is placed again
        if (nodeRemap !== null || this.unplaced.length > 0) {
            this.unplaced = [];
            this.placedBounds = null;
            this.placedExtents = null;
            this.curvesPlacedAt = -1;
        }
        this.changes.whole();
        this.host.requestFrame();
    }

    /** Stop drawing every edge row here. */
    clear(): void {
        for (const row of this.drawnRows()) {
            this.unpaintRow(row);
        }

        this.lines = new LineColumns();
        this.batches.length = 0;
        this.capBatches.length = 0;
        this.plainBatches.clear();
        this.plainDrawn = 0;
        this.curves = 0;
        this.unplaced = [];
        this.placedBounds = null;
        this.placedExtents = null;
        this.refusedCurves.clear();
        this.changes.whole();
    }

    /**
     * The rows whose line was drawn, removed, hidden or shown since the last call: what the edge ID target writes
     * again, so a change costs it the rows changed, not every line. Its one reader takes them each time it draws.
     * @returns Runs of rows as flat pairs of first row and end row (exclusive), [] for none, or null for every row.
     * @internal
     */
    takeChanged(): readonly number[] | null {
        return this.changes.dirty ? this.changes.take(true) : [];
    }

    /**
     * The row an edge row's line is drawn between and whether it shows, for the edge ID target.
     * @param row - The edge row.
     * @returns Its source and target node rows, or undefined for a row drawn nowhere here, hidden or a curve.
     * @internal
     */
    shownEnds(row: number): readonly [number, number] | undefined {
        const { lines } = this;
        return lines.has(row) && lines.hidden[row] === 0 && !lines.curved(row)
            ? [lines.source[row], lines.target[row]]
            : undefined;
    }

    /**
     * Note a row's line changed, for {@link EdgeRowLines.takeChanged}. Past half the rows the list becomes "every
     * row", so it stays bounded while nothing takes it.
     * @param row - The edge row.
     */
    private changed(row: number): void {
        this.changes.mark(row, true, this.lines.batchOf.length);
    }

    /**
     * Place the curves drawn here, as `Edge.pullCurve` places a pulled curve: the ones painted since the last call, or
     * every one when the row table moved a row or changed one's measure since (`RowTable.drawnWrites`). Called once a
     * frame after the edges are placed, so a restyle's curves take the pieces past their first in paint order, as an
     * `Edge`'s placement takes them.
     */
    placeCurves(): void {
        if (this.curves === 0) {
            this.unplaced = [];
            return;
        }

        const { drawnWrites } = this.host.rows;
        const moved = this.withChangedEnds(drawnWrites === this.curvesPlacedAt ? null : this.movedEnds());
        this.curvesPlacedAt = drawnWrites;
        if (moved === null && this.unplaced.length === 0) {
            return;
        }

        const { curve } = this.lines;
        if (moved !== true) {
            for (const row of this.unplaced) {
                if (curve[row] === 1) {
                    this.placeCurve(row);
                }
            }
        }

        this.unplaced = [];
        if (moved !== null) {
            this.placeMoved(moved);
        }

        this.host.requestFrame();
    }

    /**
     * Place the curves on the node rows that moved, in row order.
     * @param moved - A flag a node row, 1 for moved; or true for every curve.
     */
    private placeMoved(moved: Uint8Array | true): void {
        const { curve, source, target } = this.lines;
        for (let row = 0; row < curve.length; row++) {
            if (curve[row] === 1 && (moved === true || moved[source[row]] === 1 || moved[target[row]] === 1)) {
                this.placeCurve(row);
            }
        }
    }

    /**
     * Say a node row's outline or ends changed in a way the row table may not show (a flat shape turned another of the
     * same box, whose outline it keeps only for a seen-through row): the next {@link EdgeRowLines.placeCurves} cuts the
     * curves on it again.
     * @param row - The node row.
     */
    endChanged(row: number): void {
        if (this.curves > 0) {
            this.changedEnds.add(row);
            this.host.requestFrame();
        }
    }

    /** Place every curve at the next {@link EdgeRowLines.placeCurves}, however little its nodes moved. */
    placeEveryCurve(): void {
        this.placedBounds = null;
        this.placedExtents = null;
        this.curvesPlacedAt = -1;
    }

    /**
     * The moved node rows with those {@link EdgeRowLines.endChanged} named since the last placement added.
     * @param moved - What {@link EdgeRowLines.movedEnds} found.
     * @returns The flags, true or null as `movedEnds` gives them.
     */
    private withChangedEnds(moved: MovedEnds): MovedEnds {
        const changed = this.changedEnds;
        if (changed.size === 0 || moved === true) {
            changed.clear();
            return moved;
        }

        let highest = 0;
        for (const row of changed) {
            highest = Math.max(highest, row);
        }

        const flags = moved ?? new Uint8Array(highest + 1);
        for (const row of changed) {
            if (row < flags.length) {
                flags[row] = 1;
            }
        }

        changed.clear();
        return flags;
    }

    /**
     * The node rows whose place, size or outline changed since the curves were last placed, read off the row table's
     * places, bounds and extents (`RowTable.rowPosition`, `RowTable.rowBounds`, `RowTable.rowExtent`), so a drag of one node places only its curves, as it places only its `Edge`s.
     * ponytail: a move below a float32 step of a held row is not seen; the heads' rest placement reads those.
     * @returns A flag a node row, 1 for moved; true for every row (the first placement, or the rows renumbered); null
     *     for none.
     */
    private movedEnds(): MovedEnds {
        const { rows } = this.host;
        const places = rows.rowPosition;
        const bounds = rows.rowBounds;
        const placed = this.placedBounds;
        const { placedExtents } = this;
        // x, y and z from the places, the bounding radius from the bounds, four floats a row
        const now = places.slice();
        for (let at = 3; at < now.length; at += 4) {
            now[at] = bounds[at] ?? 0;
        }

        // ...and each row's shape, radius, border and extents, which cut its curves (`Edge.outside`)
        const extents = rows.rowExtent.slice();
        this.placedBounds = now;
        this.placedExtents = extents;
        if (placed?.length !== now.length || placedExtents?.length !== extents.length) {
            return true;
        }

        const flags = new Uint8Array(now.length / 4);
        let moved = false;
        for (let at = 0; at < now.length; at++) {
            if (now[at] !== placed[at]) {
                flags[at >> 2] = 1;
                moved = true;
            }
        }

        const ends = Math.min(extents.length, flags.length * EXTENT_FLOATS);
        for (let at = 0; at < ends; at++) {
            if (extents[at] !== placedExtents[at]) {
                flags[Math.floor(at / EXTENT_FLOATS)] = 1;
                moved = true;
            }
        }

        return moved ? flags : null;
    }

    /**
     * Place one curve: cut its path where it leaves each node (`curveSpan`), keep the cut path's points in its batch's
     * route table, and write the span to its entry and the run past it, as `Edge.writeSpan` does. Past what the card
     * can hold, the row is handed to an `Edge` ({@link EdgeRowLinesHost.refused}).
     * @param row - The edge row.
     */
    private placeCurve(row: number): void {
        const { lines, ends } = this;
        const batch = this.batches[lines.batchOf[row]];
        const piece = lines.piece[row];
        const source = lines.source[row];
        const target = lines.target[row];
        this.host.rows.restingPlaceOf(source, ends, 0);
        this.host.rows.restingPlaceOf(target, ends, 3);
        const src = { x: ends[0], y: ends[1], z: ends[2] };
        const dst = { x: ends[3], y: ends[4], z: ends[5] };
        const outSrc = this.host.outside?.(source, src) ?? null;
        const outDst = this.host.outside?.(target, dst) ?? null;
        const span = outSrc === null || outDst === null ? null : curveSpan(src, dst, outSrc, outDst);
        const run = lines.runs.subarray(row * RUN, row * RUN + RUN);
        try {
            const points = span === null ? null : curvePath(src, dst, span);
            let route = lines.route[row];
            if (points === null) {
                batch.releaseRoute(route);
                route = -1;
            } else {
                route = batch.writeRoute(route, points);
            }

            lines.route[row] = route;
            lines.points[row] = points === null ? 0 : points.length / 3;
            if (points !== null) {
                boxAround(points, lines.box, row * BOX_FLOATS);
            }
            const at = Math.max(route, 0);
            const parts = Math.ceil((span?.pieces ?? 0) / CURVE_STRIDE);
            batch.setCurve(piece, 0, span, at);
            for (let part = 1; part <= RUN && (part < parts || run[part - 1] >= 0); part++) {
                if (run[part - 1] < 0) {
                    run[part - 1] = batch.acquireLike(piece);
                    batch.setHidden(run[part - 1], lines.hidden[row] === 1);
                }

                batch.setCurve(run[part - 1], part, span, at);
            }
        } catch (error) {
            if (!(error instanceof GraphtyError) || error.code !== "E_TOO_LARGE") {
                throw error;
            }

            this.refusedCurves.add(row);
            this.host.refused?.(row);
        }
    }

    /**
     * Whether a curve may be drawn on a row here: both ends are rows the host measures, neither is seen through (an
     * `Edge` stops a curve's uncut ends at such an end's outline), the card held its curve before, and it is alone
     * between its nodes or does not fan (`line.fanned` false), as a curve in a bundle fans out of it (`Edge.fanOf`).
     * @param row - The edge row.
     * @param source - Its source node's row.
     * @param target - Its target node's row.
     * @param style - Its style.
     * @returns True when it may.
     */
    private curveRow(row: number, source: number, target: number, style: EdgeStyleConfig): boolean {
        const { rows, outside, edgesJoining } = this.host;
        const origin = { x: 0, y: 0, z: 0 };
        return (
            !this.refusedCurves.has(row) &&
            !rows.seenThrough(source) &&
            !rows.seenThrough(target) &&
            (outside?.(source, origin) ?? null) !== null &&
            (outside?.(target, origin) ?? null) !== null &&
            (style.line?.fanned === false || (edgesJoining?.(source, target) ?? 2) <= 1)
        );
    }

    /**
     * Whether a look is drawn on a row here, between its nodes: not while lines fade by age, a head only between round
     * ends, a curve only where {@link EdgeRowLines.curveRow} allows it.
     * @param look - The look.
     * @param row - The edge row.
     * @param source - Its source node's row.
     * @param target - Its target node's row.
     * @returns True when it is.
     */
    private drawsRow(look: RowLook, row: number, source: number, target: number): boolean {
        const { head } = look;
        return (
            look.draws &&
            !batchUploadFrames.edgeAges(this.host.scene).on &&
            (head === null ||
                (this.host.sizesArrowsOnScreen?.() !== true && this.headRow(source) && this.headRow(target))) &&
            (!look.curve || this.curveRow(row, source, target, look.style))
        );
    }

    /**
     * Start drawing a row just painted: a straight line at once; a curve marked to be placed by the next
     * {@link EdgeRowLines.placeCurves}, drawing nothing until then, as `Edge.buildPulled` leaves a curve.
     * @param row - The edge row.
     * @param batch - Its batch.
     * @param piece - Its piece.
     * @param curve - Whether it is a curve.
     */
    private startLine(row: number, batch: PulledLineBatch, piece: number, curve: boolean): void {
        if (!curve) {
            batch.drawStraight(piece);
            return;
        }

        batch.setCurve(piece, 0, null);
        this.lines.holdCurves();
        this.lines.curve[row] = 1;
        this.curves++;
        this.unplaced.push(row);
    }

    /**
     * Carry a curve row's run and route block across a freeze ({@link EdgeRowLines.rowsMoved}), its line already at its
     * new row with its new nodes' rows; nothing for a straight row.
     * @param from - The line columns before the freeze.
     * @param row - Its old edge row.
     * @param edge - Its new edge row, or null when the freeze dropped it: its run and block are handed back.
     */
    private moveCurve(from: LineColumns, row: number, edge: number | null): void {
        if (!from.curved(row)) {
            return;
        }

        const batch = this.batches[from.batchOf[row]];
        const run = from.runs.subarray(row * RUN, row * RUN + RUN);
        if (edge === null) {
            for (const part of run) {
                if (part >= 0) {
                    batch.release(part);
                }
            }

            batch.releaseRoute(from.route[row]);
            this.curves--;
            return;
        }

        const { lines } = this;
        for (const part of run) {
            if (part >= 0) {
                batch.setRows(part, lines.source[edge], lines.target[edge]);
            }
        }

        lines.holdCurves();
        lines.curve[edge] = 1;
        lines.route[edge] = from.route[row];
        lines.points[edge] = from.points[row];
        lines.runs.set(run, edge * RUN);
        lines.box.set(from.box.subarray(row * BOX_FLOATS, row * BOX_FLOATS + BOX_FLOATS), edge * BOX_FLOATS);
    }

    /**
     * Hand a curve row's run and route block back to its batch; nothing for a straight row.
     * @param row - The edge row.
     */
    private releaseCurve(row: number): void {
        const { lines } = this;
        if (!lines.curved(row)) {
            return;
        }

        const batch = this.batches[lines.batchOf[row]];
        for (let part = 0; part < RUN; part++) {
            const at = row * RUN + part;
            if (lines.runs[at] >= 0) {
                batch.release(lines.runs[at]);
                lines.runs[at] = -1;
            }
        }

        batch.releaseRoute(lines.route[row]);
        lines.route[row] = -1;
        lines.points[row] = 0;
        lines.curve[row] = 0;
        this.curves--;
    }

    /**
     * Hide or show a row's pieces: its line's, and a curve's run past it.
     * @param row - The edge row.
     * @param hidden - Whether they draw nothing.
     * @param batch - The row's batch, by its place.
     * @param piece - The row's piece.
     */
    private hidePieces(
        row: number,
        hidden: boolean,
        batch = this.lines.batchOf[row],
        piece = this.lines.piece[row],
    ): void {
        const lines = this.batches[batch];
        lines.setHidden(piece, hidden);
        if (this.lines.curved(row)) {
            for (const part of this.lines.runs.subarray(row * RUN, row * RUN + RUN)) {
                if (part >= 0) {
                    lines.setHidden(part, hidden);
                }
            }
        }
    }

    /**
     * Draw a row line's head from the row table, in the cap batch of its shape and opacity.
     * @param row - The edge row.
     * @param head - Its head.
     * @param batch - Its head's batch.
     * @param source - Its source node's row.
     * @param target - Its target node's row.
     */
    private paintHead(row: number, head: PulledHead, batch: ArrowCapBatch, source: number, target: number): void {
        let at = this.capBatches.indexOf(batch);
        if (at === -1) {
            at = this.capBatches.push(batch) - 1;
        }

        const slot = batch.acquire();
        batch.setPulled(slot, { from: source, head: target }, head.place, head.look, head.colour, head.opacity);
        this.lines.holdHeads();
        this.lines.capBatchOf[row] = at;
        this.lines.capSlot[row] = slot;
    }

    /**
     * Draw a row's head between its line's rows, or nothing while the row is hidden; nothing for a row with no head.
     * @param row - The edge row.
     */
    private showHead(row: number): void {
        const { lines } = this;
        const at = lines.capBatchOf[row] ?? NO_LINE;
        if (at === NO_LINE) {
            return;
        }

        const shown = lines.hidden[row] === 0;
        this.capBatches[at].setPulledRows(
            lines.capSlot[row],
            shown ? lines.source[row] : -1,
            shown ? lines.target[row] : -1,
        );
    }

    /**
     * The cap batch a look's head is drawn in, found once for every row the look paints: a paint run of a million rows
     * looks it up once, not once a row.
     * @param look - The look.
     * @param head - Its head.
     * @returns The batch.
     */
    private headBatchOf(look: RowLook, head: PulledHead): ArrowCapBatch {
        let batch = look.headBatch;
        if (batch === undefined || batch.disposed) {
            batch = pulledHeadBatch(head, this.host.scene);
            look.headBatch = batch;
        }

        return batch;
    }

    /**
     * Hand a row's head back to its batch; nothing for a row with no head.
     * @param row - The edge row.
     */
    private releaseHead(row: number): void {
        const { lines } = this;
        const at = lines.capBatchOf[row] ?? NO_LINE;
        if (at !== NO_LINE) {
            this.capBatches[at].release(lines.capSlot[row]);
            lines.capBatchOf[row] = NO_LINE;
        }
    }

    /**
     * The edge rows a row line can no longer draw: a head on an end that is no longer round, or an end the caller says
     * is gone (its style hid it). An `Edge` draws them now, so they are painted again (`UpdateManager.syncStyles`). Also
     * a straight line in a curve batch with an end turned seen through, which painted again takes the straight batch.
     * @param endGone - Whether a node row is no end a row line draws to.
     * @param among - Only these edge rows; every row drawn here when left out.
     * @returns The rows.
     */
    rowsOffEnds(endGone: (row: number) => boolean, among?: Iterable<number>): number[] {
        const { lines } = this;
        const off: number[] = [];
        for (const row of among ?? this.drawnRows(lines)) {
            if (!lines.has(row)) {
                continue;
            }

            if (
                endGone(lines.source[row]) ||
                endGone(lines.target[row]) ||
                (this.batches[lines.batchOf[row]].drawsCurves &&
                    !this.joinsCurves(null, lines.source[row], lines.target[row]))
            ) {
                off.push(row);
                continue;
            }

            if (
                (lines.capBatchOf[row] ?? NO_LINE) !== NO_LINE &&
                (!this.headRow(lines.source[row]) || !this.headRow(lines.target[row]))
            ) {
                off.push(row);
            }
        }

        return off;
    }

    /**
     * The row lines of a straight batch that a curve batch can draw ({@link EdgeRowLines.joinsCurves}), for a curve
     * batch of its key just made (`PulledLineBatch.moveStraightInto`).
     * @param batch - The straight batch.
     * @returns Each line's piece, with what moves the line to its new batch and piece.
     */
    straightPieces(batch: PulledLineBatch): ReturnType<StraightPieceHolder["straightPieces"]> {
        const from = this.batches.indexOf(batch);
        const { lines } = this;
        return from === -1
            ? []
            : this.drawnRows(lines)
                  .filter(
                      (row) =>
                          lines.batchOf[row] === from &&
                          (lines.capBatchOf[row] ?? NO_LINE) === NO_LINE &&
                          this.joinsCurves(null, lines.source[row], lines.target[row]),
                  )
                  .map((row) => ({
                      piece: lines.piece[row],
                      moved: (to: PulledLineBatch, piece: number) => {
                          let at = this.batches.indexOf(to);
                          if (at === -1) {
                              at = this.batches.push(to) - 1;
                          }

                          if (this.plainBatches.has(from)) {
                              this.plainBatches.add(at);
                          }

                          lines.batchOf[row] = at;
                          lines.piece[row] = piece;
                      },
                  }));
    }

    /**
     * Whether a row line may be drawn from a curve batch, which runs it center to center with no head
     * (`EdgeMesh.pulledBatch`'s `straightInCurve`): it has no head and neither end is seen through, as the straight
     * program trims a line at a seen-through end's outline. A row turned seen through later is painted again
     * ({@link EdgeRowLines.rowsOffEnds}).
     * @param head - Its head, or null.
     * @param source - The source node's row.
     * @param target - The target node's row.
     * @returns True when it may.
     */
    private joinsCurves(head: PulledHead | null, source: number, target: number): boolean {
        const { rows } = this.host;
        return head === null && !rows.seenThrough(source) && !rows.seenThrough(target);
    }

    /**
     * Whether a pulled head can stand on a node row: one with a round outline, drawn by a node batch or its `Node`.
     * @param row - The node row.
     * @returns True when it can.
     */
    private headRow(row: number): boolean {
        return roundRow(this.host.rows, row);
    }

    /**
     * The rows a line list draws, in row order.
     * @param lines - The list, by row.
     * @returns Them.
     */
    private drawnRows(lines = this.lines): number[] {
        const rows: number[] = [];
        lines.batchOf.forEach((batch, row) => {
            if (batch !== NO_LINE) {
                rows.push(row);
            }
        });
        return rows;
    }
}

/**
 * Write the box around a path's points, least x, y, z then most, at `at` in `into`.
 * @param points - The points, flat (x, y, z) triples.
 * @param into - The array to write it into.
 * @param at - Where in it.
 */
function boxAround(points: readonly number[], into: Float32Array, at: number): void {
    into.fill(Infinity, at, at + 3);
    into.fill(-Infinity, at + 3, at + 6);
    for (let k = 0; k < points.length; k += 3) {
        for (let axis = 0; axis < 3; axis++) {
            into[at + axis] = Math.min(into[at + axis], points[k + axis]);
            into[at + 3 + axis] = Math.max(into[at + 3 + axis], points[k + axis]);
        }
    }
}
