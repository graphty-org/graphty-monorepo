import { VertexBuffer } from "@babylonjs/core/Buffers/buffer.js";
import { Camera } from "@babylonjs/core/Cameras/camera.js";
import { Engine } from "@babylonjs/core/Engines/engine.js";
import { GreasedLineMeshColorMode } from "@babylonjs/core/Materials/GreasedLine/greasedLineMaterialInterfaces.js";
import type { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { Vector2, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { CreateGreasedLine } from "@babylonjs/core/Meshes/Builders/greasedLineBuilder.js";
import { GreasedLineBaseMesh } from "@babylonjs/core/Meshes/GreasedLine/greasedLineBaseMesh.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData.js";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder.js";
import type { Scene } from "@babylonjs/core/scene.js";

import type { EdgeStyleConfig } from "../config";
import { drawnText } from "../config/RichTextStyle";
import { EDGE_CONSTANTS } from "../constants/meshConstants";
import { animatesEveryFrame } from "../managers/everyFrameAnimations";
import { scenePictureAddress } from "../models/assetPicture";
import type { GraphSceneMetadata } from "../types/sceneMetadata";
import type { ArrowCap } from "./ArrowCapBatch";
import { parseArrowStack } from "./arrowStack";
import { parseBends } from "./channelTexts";
import {
    CustomLineRenderer,
    type EdgeFade,
    JOINED_PATTERN_KINDS,
    type JoinedLineOptions,
    type JoinedPatternKind,
} from "./CustomLineRenderer";
import { type EdgeLineBatch, stackByDrawOrder } from "./EdgeLineBatch";
import { FilledArrowRenderer, HALF_OPEN_MEETS, TEE_DEPTH } from "./FilledArrowRenderer";
import { FLAT_CAP_LIFT } from "./flatHalo";
import { FrameRoster } from "./FrameRoster";
import { MaterialHelper } from "./MaterialHelper";
import type { MeshCache } from "./MeshCache";
import { PatternedLineMesh } from "./PatternedLineMesh";
import { PatternedLineRenderer, type PatternType } from "./PatternedLineRenderer";
import { ANIMATED_TEMPLATE, createPulledAnimatedLineMesh, followRenderSize } from "./pulledAnimatedLine";
import {
    LEAN_TEMPLATE,
    type LeanLines,
    PulledLineBatch,
    type PulledRowTextures,
    smoothsLines,
} from "./PulledLineBatch";
import type { WaveShape } from "./shapeOutlines";
import { Simple2DLineRenderer } from "./Simple2DLineRenderer";

/** The line types a dash array (`line.dashArray`) draws in place of their own elements. */
const DASH_ARRAY_TYPES: ReadonlySet<string> = new Set(["dash", "dot", "dash-dot"]);

/** The line types drawn as a run of pattern elements rather than as one line. */
/** The animated edge lines of each scene, behind one before-render observer; see {@link FrameRoster}. */
export const animatedEdgeFrames = new FrameRoster();

const PATTERNED_TYPES: ReadonlySet<string> = new Set<PatternType>([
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
]);

interface EdgeMeshOptions {
    styleId: string;
    width: number;
    color: string;
    /** The share of a solid line's width left undrawn down its middle (`JoinedLineOptions.hollow`); default 0. */
    hollow?: number;
}

export interface ArrowHeadOptions {
    type?: string;
    width: number;
    color: string;
    size?: number; // Size multiplier (default 1.0)
    breadth?: number; // Width across the line as a multiple of the type's own (default 1.0)
    opacity?: number; // Opacity 0-1 (default 1.0)
    image?: string; // The picture an "image" cap draws (a URL or a data URL)
    side?: "left" | "right"; // Draw only the cap's half on this side of its line (unset: all of it)
    outline?: number; // An open cap's outline thickness, in the line's width units (unset: the cap's own thin frame)
    fill?: string; // An open cap's inside color (unset: the inside is left empty)
}

/**
 * The part of a triangle on one side of the cap's line (z = 0), as a fan of triangles.
 * @param tri - The triangle's corners, each x, y, z.
 * @param keep - Whether a z is on the kept side.
 * @param at - Where a side crosses the line: the point between two corners.
 * @returns The kept corners, in order (none, a triangle or a quad).
 */
function clipTriangle(
    tri: readonly (readonly number[])[],
    keep: (z: number) => boolean,
    at: (a: readonly number[], b: readonly number[]) => number[],
): (readonly number[])[] {
    const out: (readonly number[])[] = [];
    for (let i = 0; i < 3; i++) {
        const a = tri[i];
        const b = tri[(i + 1) % 3];
        if (keep(a[2])) {
            out.push(a);
        }
        if (keep(a[2]) !== keep(b[2])) {
            out.push(at(a, b));
        }
    }
    return out;
}

/**
 * An arrow cap's geometry cut along its line, keeping one side: Graphviz's `l` and `r` arrow
 * modifiers ("clip the shape, leaving only the part to the left of the edge"). Left is left looking
 * along the line toward the cap's tip, which is -z in every cap's geometry, as half-open's arm is.
 * The mesh is named for its side, so the cap reads as a half arrow.
 * @param mesh - The cap's normalized geometry.
 * @param side - The side kept, or undefined for the whole cap.
 * @returns The same mesh.
 */
function sided(mesh: Mesh, side: "left" | "right" | undefined): Mesh {
    if (side === undefined) {
        return mesh;
    }

    const positions = mesh.getVerticesData(VertexBuffer.PositionKind);
    const indices = mesh.getIndices();
    if (positions === null || indices === null) {
        return mesh;
    }

    const keep = side === "left" ? (z: number): boolean => z <= 1e-9 : (z: number): boolean => z >= -1e-9;
    const at = (a: readonly number[], b: readonly number[]): number[] => {
        const t = a[2] / (a[2] - b[2]);
        return [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), 0];
    };
    const corner = (i: number): number[] => [positions[3 * i], positions[3 * i + 1], positions[3 * i + 2]];
    const out: number[] = [];
    // a filled open cap's inside comes first (FilledArrowRenderer.createOpenOutline): what is kept of it, still first
    const meta = mesh.metadata as { capFill?: number } | null;
    let inside = 0;
    for (let i = 0; i + 2 < indices.length; i += 3) {
        if (i === meta?.capFill) {
            inside = out.length / 3;
        }
        const kept = clipTriangle([corner(indices[i]), corner(indices[i + 1]), corner(indices[i + 2])], keep, at);
        for (let k = 1; k + 1 < kept.length; k++) {
            out.push(...kept[0], ...kept[k], ...kept[k + 1]);
        }
    }

    const data = new VertexData();
    data.positions = out;
    data.indices = Array.from({ length: out.length / 3 }, (_, i) => i);
    data.applyToMesh(mesh);
    if (meta?.capFill !== undefined) {
        meta.capFill = inside;
    }
    mesh.name = `${mesh.name}-${side}-half`;
    return mesh;
}

/**
 * An arrow cap's geometry drawn wider or narrower across its line: every cap's geometry lies with
 * its line along x and across it along z, in the 2D path and the billboard shader alike.
 * @param mesh - The cap's normalized geometry.
 * @param breadth - The multiple of its own width.
 * @returns The same mesh.
 */
function widened(mesh: Mesh, breadth: number): Mesh {
    const positions = breadth === 1 ? null : mesh.getVerticesData(VertexBuffer.PositionKind);
    if (positions !== null) {
        const out = Float32Array.from(positions);
        for (let i = 2; i < out.length; i += 3) {
            out[i] *= breadth;
        }

        mesh.setVerticesData(VertexBuffer.PositionKind, out);
        mesh.refreshBoundingInfo();
    }

    return mesh;
}

/**
 * What an open cap draws besides its shape, each part of its batch's key since a batch holds one geometry and one inside
 * color.
 *
 * AN OPEN CAP'S OUTLINE WIDTH (#5800), when set, frames its outline as thick as that width of line, as Graphviz and
 * Cytoscape.js stroke an open arrow with the edge's own pen: in scene units `outline / 40` (the line's, see
 * createPatternedLine) over the cap's length. Unset, the cap keeps its own thin frame.
 *
 * AN OPEN CAP'S INSIDE (#7565), when given a color, is filled inside its frame, as yEd fills a framed edge's
 * arrowheads: the frame drawn as an outline (the cap's own thin one when it has no width), its inside apart from it.
 * @param type - The cap type; only open caps with an outline take either.
 * @param options - The cap's options.
 * @param length - The cap's length in scene units.
 * @param widthKey - The key so far.
 * @returns The frame's thickness in the cap's lengths, the inside's color, and the key with both.
 */
function openLook(
    type: string,
    options: ArrowHeadOptions,
    length: number,
    widthKey: string,
): { stroke: number | undefined; fill: string | undefined; key: string } {
    if (!(type in FilledArrowRenderer.OPEN_OUTLINES)) {
        return { stroke: undefined, fill: undefined, key: widthKey };
    }
    const stroke =
        options.outline !== undefined && options.outline > 0
            ? Math.round((options.outline / 40 / length) * 1000) / 1000
            : undefined;
    const { fill } = options;
    const strokeKey = stroke === undefined ? "" : `|s${String(stroke)}`;
    const fillKey = fill === undefined ? "" : `|f${fill}`;
    return { stroke, fill, key: `${widthKey}${strokeKey}${fillKey}` };
}

/** The cap types the billboard shader draws in 3D, besides `FilledArrowRenderer.POLYGON_ARROWS`. */
const BILLBOARD_ARROWS = new Set([
    "normal",
    "inverted",
    "diamond",
    "box",
    "dot",
    "vee",
    "tee",
    "half-open",
    "crow",
    "open-normal",
    "open-diamond",
    "open-dot",
]);

/** The half of a cap kept on one side of its line, or undefined for the whole cap. */
type CapSide = "left" | "right" | undefined;

/**
 * A cap's width across its line and the side it is cut to, and the batch key they make: a batch holds one geometry,
 * so a cap drawn at another width or on one side is a batch of its own.
 * @param options - The cap's options.
 * @param length - Its length in scene units.
 * @returns Its breadth, side and key.
 */
function capWidth(options: ArrowHeadOptions, length: number): { breadth: number; side: CapSide; widthKey: string } {
    // a stem is as wide as its line: `outline`'s scene units over its length
    const breadth =
        options.type === "stem" ? Math.round((options.width / 40 / length) * 1000) / 1000 : (options.breadth ?? 1);
    const { side } = options;
    const breadthKey = breadth === 1 ? "" : `|w${String(breadth)}`;
    const sideKey = side === undefined ? "" : `|${side}`;
    return { breadth, side, widthKey: `${breadthKey}${sideKey}` };
}

/**
 * {@link openLook}, with the maker of an open cap's outline mesh (null for a filled cap).
 * @param type - The cap's type.
 * @param options - Its options.
 * @param length - Its length in scene units.
 * @param scene - The scene.
 * @returns Its inside color, its batch key and its outline's maker.
 */
function openShape(
    type: string,
    options: ArrowHeadOptions,
    length: number,
    scene: Scene,
): { fill: string | undefined; key: string; open: () => Mesh | null } {
    const { breadth, widthKey } = capWidth(options, length);
    const { stroke, fill, key } = openLook(type, options, length, widthKey);
    const open = (): Mesh | null =>
        stroke === undefined && fill === undefined
            ? null
            : FilledArrowRenderer.createOpenOutline(
                  type,
                  scene,
                  stroke ?? FilledArrowRenderer.FILLED_FRAME,
                  breadth,
                  fill !== undefined,
              );
    return { fill, key, open };
}

/**
 * How far back from its tip the line under a half barb stops, as a share of the cap: where Cytoscape 3.10.5 stops the
 * line under its HALF_TOP and HALF_BOTTOM (`HalfTopArrow.getTOffset()` 0.5 of the arrow's size from the node, its
 * barb's tip 0.3 from the node and the barb 1.135 long: ding SVG export `M -0.3 0.1 L -1.3 1.1 L -1.435 1.1 L -0.535
 * 0.2`; every half arrow on the cx-syn-mappings oracle stops its line there, issue #7769). Cytoscape's other arrows
 * the element draws already stop their lines at Cytoscape's offsets: a diamond (`getTOffset()` 2, its back) and a
 * crossed delta (2, its delta's back, 2/3 of the cap).
 */
const CYTOSCAPE_HALF_TOP_STOP = (0.5 - 0.3) / 1.135;

export interface ArrowGeometry {
    /** Whether arrow uses center positioning (sphere-like) or tip positioning (triangular) */
    positioningMode: "center" | "tip";
    /** Whether arrow mesh needs rotation to align with edge direction */
    needsRotation: boolean;
    /** Position offset from surface point (in units of arrow length) */
    positionOffset: number;
    /** Optional scale factor for variant arrows (e.g., "dot" variants are smaller) */
    scaleFactor?: number;
    /**
     * How far back from its tip the line stops, as a fraction of the cap's length (default 1, at its back): a crossed
     * delta's line runs on through its bar to the back of its delta.
     */
    lineStop?: number;
}

/**
 * Factory class for creating edge meshes and arrow heads
 *
 * Handles creation of various edge types including solid lines, patterned lines,
 * bezier curves, and different arrow head styles. Manages 2D/3D rendering modes
 * and mesh caching for performance optimization.
 */
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- Static factory class for edge mesh creation
export class EdgeMesh {
    private static readonly UNIT_VECTOR_POINTS = [0, 0, -0.5, 0, 0, 0.5];
    /** A self-loop's radius around a node it clears. */
    static readonly SELF_LOOP_RADIUS = 2;
    /** How far a self-loop stays outside a node too big for {@link EdgeMesh.SELF_LOOP_RADIUS}. */
    static readonly SELF_LOOP_CLEARANCE = 0.5;
    /**
     * Determine if 2D rendering mode should be used
     *
     * 2D mode is enabled when BOTH conditions are met:
     * 1. Camera is in orthographic mode
     * 2. Graph has twoD metadata set to true
     * @param scene - Babylon.js scene
     * @returns true if 2D mode should be used
     */
    private static is2DMode(scene: Scene): boolean {
        const camera = scene.activeCamera;
        if (!camera) {
            return false;
        }

        const isOrtho = camera.mode === Camera.ORTHOGRAPHIC_CAMERA;
        // Check scene metadata for twoD flag (will be set by Graph)
        const is2DGraph = (scene.metadata as GraphSceneMetadata | null)?.twoD === true;

        return isOrtho && is2DGraph;
    }

    /**
     * Build the line for a patterned style: a run of pattern elements, each a slot in a batch
     * shared by every element of its shape. Every other line is a slot in a line batch
     * ({@link EdgeMesh.lineBatch}), and this is only ever asked for when that answered null.
     * @param options - Edge mesh options including width and color.
     * @param style - Full edge style configuration; its `line.type` is one of the patterns.
     * @param scene - Babylon.js scene.
     * @returns The patterned line.
     */
    static createPatternedLine(options: EdgeMeshOptions, style: EdgeStyleConfig, scene: Scene): PatternedLineMesh {
        // Edge.transformArrowCap() provides start/end already adjusted for node surfaces and arrows
        return PatternedLineRenderer.create(
            style.line?.type as PatternType,
            new Vector3(0, 0, -0.5), // Placeholder start (Edge.update() will set real positions)
            new Vector3(0, 0, 0.5), // Placeholder end (Edge.update() will set real positions)
            scene,
            {
                width: options.width / 40, // Convert back from scaled width - need /40 to match solid line thickness
                color: options.color,
                opacity: this.opacityOf(style),
                is2DMode: this.is2DMode(scene), // Pass 2D mode detection flag
                patternCount: style.line?.patternCount, // undefined means follow the spacing rule
                wave: this.waveOf(style),
            },
        );
    }

    /**
     * A sinewave's or zigzag's own swing and period in world units (`line.waveAmplitude`,
     * `line.wavePeriod`, in the line's width units), or undefined to draw the wave within its width.
     * @param style - The resolved style.
     * @returns The wave, or undefined.
     */
    private static waveOf(style: EdgeStyleConfig): WaveShape | undefined {
        // A period with no swing of its own swings a quarter of it, the ratio a swing with no period gets: drawn
        // within the line's width instead, the period drew nothing.
        const wavePeriod = style.line?.wavePeriod;
        const amplitude = style.line?.waveAmplitude ?? (wavePeriod ? wavePeriod / 4 : undefined);
        if (amplitude === undefined) {
            return undefined;
        }

        // world units per unit of line width, as createPatternedLine converts the width
        const perWidth = 1 / 40;
        const period = style.line?.wavePeriod || 4 * amplitude;
        return period > 0 ? { amplitude: amplitude * perWidth, period: period * perWidth } : undefined;
    }

    /**
     * Whether a style's line is drawn as pattern elements (`PatternedLineMesh`) rather than as a
     * slot in a line batch: a pattern of two shapes (dash-dot), a wave or a glyph, laid along whatever route the edge
     * takes (issue #3102). A dash, dot, box, diamond or star line, straight or not, is a joined line in a batch that
     * draws its elements in its shader, measured along the whole route with the spacing pattern elements take
     * (`EdgeLineBatch.spacingFor`): one slot per piece of the route, where pattern elements took one per element, so
     * hundreds of thin patterned edges no longer put hundreds of thousands of pieces on every frame (issue #7404).
     * ponytail: dash-dot, waves and glyphs still draw one slot per element; give the shader their shapes if a graph of
     * many thin ones is ever slow.
     * @param style - The resolved style.
     * @returns True for pattern elements.
     */
    static drawsAsPattern(style: EdgeStyleConfig): boolean {
        const lineType = style.line?.type ?? "solid";
        if (!PATTERNED_TYPES.has(lineType) || this.dashArrayOf(style) !== null) {
            return false;
        }

        // a pattern of one plain shape draws in a joined line's shader, so it costs one slot per piece of its route
        // whatever its length or width (issue #7404)
        return !Object.hasOwn(JOINED_PATTERN_KINDS, lineType);
    }

    /**
     * The fade a style asks its line to be drawn with. A line that does not blend has none.
     * @param style - The style.
     * @returns The fade, or undefined for none.
     */
    static fadeOf(style: EdgeStyleConfig | null): EdgeFade | undefined {
        const { fade, blending } = style?.line ?? {};
        if (fade?.end === undefined || blending === false) {
            return undefined;
        }

        return { start: fade.start ?? 0, end: fade.end, opacity: fade.opacity ?? 0.25 };
    }

    /**
     * The opacity a style's line is drawn at: its own, or full strength when it does not blend.
     * @param style - The style.
     * @returns The opacity.
     */
    static opacityOf(style: EdgeStyleConfig): number {
        return this.drawsOpaque(style) ? 1 : (style.line?.opacity ?? 1);
    }

    /**
     * Whether a style's line is drawn without alpha blending.
     * @param style - The style.
     * @returns True for `line.blending` false.
     */
    static drawsOpaque(style: EdgeStyleConfig): boolean {
        return style.line?.blending === false;
    }

    /**
     * Whether a scene draws its lines as the 2D view does: flat rectangles in world units.
     * @param scene - The scene.
     * @returns True in the 2D view.
     */
    static drawsFlat(scene: Scene): boolean {
        return this.is2DMode(scene);
    }

    /**
     * The width a joined line program is handed for an edge's line, and whether it is in world units -- the one rule
     * for every joined line drawn for an edge: its 3D static line, its pulled piece, a row line, and a shader surface
     * or effect drawn along it. In 2D, or with a joined pattern ({@link EdgeMesh.pulledPattern}), the width is
     * `width / 40` world units; otherwise it is the 3D line's screen width, `width * 20`. An animated greased line is
     * no joined line: it takes `width / 40` in its own units (`createAnimatedLine`). A shader surface replaces the
     * line, pattern and all, so it passes `patterned: false` and keeps the solid line's width whatever `line.type` is.
     * @param style - The resolved style.
     * @param scene - The scene.
     * @param width - The line's width, as `EdgeMeshOptions` has it.
     * @param options - Options.
     * @param options.patterned - False when the program draws no pattern of the line's own (a shader surface).
     * @returns The width handed to the program, and whether it is in world units.
     */
    static drawnLineWidth(
        style: EdgeStyleConfig,
        scene: Scene,
        width: number,
        { patterned = true }: { patterned?: boolean } = {},
    ): { width: number; worldWidth: boolean } {
        // a pattern no joined line draws (null) is drawn as pattern elements, never by a joined line
        const pattern = patterned ? this.pulledPattern(style, width) : null;
        const worldWidth = this.drawsFlat(scene) || (pattern !== null && pattern !== undefined);
        return { width: worldWidth ? width / 40 : width * 20, worldWidth };
    }

    /**
     * The thin-instance batch that draws one edge appearance, or null for a patterned line.
     *
     * EVERY LINE BUT A PATTERNED ONE IS A SLOT HERE (issues #419 and #444), so a style draws what
     * it always drew:
     *
     * - a curve is a run of slots in the solid line's batch, one per straight segment, placed by
     *   the edge as its ends move (`Edge.placeCurve`) -- in 2D as well, which is what it drew
     * - a patterned line answers null: its elements are slots in batches of their own, kept by
     *   `PatternedLineMesh`
     * - a solid line in 2D is a slot in a batch of flat rectangles (`Simple2DLineRenderer`)
     * - an animated line is a slot in a batch of the animated greased line, whose shader reads
     *   `finalWorld` and so draws thin instances as it drew instanced meshes
     * - everything else is the straight solid 3D line
     *
     * A slot is sixteen floats; the mesh and the material are the batch's, so the color, the
     * width and the opacity stay folded into the key, and there is one batch per appearance --
     * except with `byShape`, below.
     *
     * ONE BATCH PER SHAPE, WHATEVER THE COLOR (`byShape`, issue #6026). A plain joined line -- not
     * widened, not animated -- reads its color and opacity from its slot, so its batch is keyed by
     * what its mesh is built from (the line type, width, minimum screen width, pass and dash count)
     * and not by the look's key, and the edge writes its own color into each of its slots
     * (`EdgeLineBatch.setColor`). Edges that differ only in color then share a batch, and a restyle
     * between two such looks recolors the slots where they are. Only the edge's own line asks for
     * it: a selection band, an outline or a gradient's piece keeps a batch of its own look, whose
     * material a caller may change (the selection band's depth offset).
     * @param cache - The mesh cache, which owns the batches so that they die when it does.
     * @param options - Edge mesh options including styleId, width, and color.
     * @param style - Full edge style configuration.
     * @param scene - Babylon.js scene.
     * @param widened - A batch whose slots carry a taper (`edge.taper`): a joined line with the
     *     static attributes (`EdgeLineBatch`), in a batch of its own. An animated line is drawn
     *     still when widened.
     * @param byShape - Share the batch with every line of the same shape, whatever its color (see
     *     above); the caller then colors each slot it takes.
     *
     * A line with a draw order (`line.drawOrder`) is drawn by a batch of that order, drawn after every batch of a
     * lower one and before every batch with none ({@link stackByDrawOrder}).
     * @returns The batch to take a slot in, or null for a patterned line.
     */
    static lineBatch(
        cache: MeshCache,
        options: EdgeMeshOptions,
        style: EdgeStyleConfig,
        scene: Scene,
        widened = false,
        byShape = false,
    ): EdgeLineBatch | null {
        const batch = this.lineBatchOf(cache, options, style, scene, widened, byShape);
        if (batch !== null) {
            stackByDrawOrder(batch.mesh, style.line?.drawOrder);
        }

        return batch;
    }

    /**
     * {@link EdgeMesh.lineBatch}, before it is stacked by draw order.
     * @param cache - The mesh cache.
     * @param options - Edge mesh options.
     * @param style - Full edge style configuration.
     * @param scene - Babylon.js scene.
     * @param widened - A batch whose slots carry a taper.
     * @param byShape - Share the batch with every line of the same shape.
     * @returns The batch, or null for a patterned line.
     */
    private static lineBatchOf(
        cache: MeshCache,
        options: EdgeMeshOptions,
        style: EdgeStyleConfig,
        scene: Scene,
        widened: boolean,
        byShape: boolean,
    ): EdgeLineBatch | null {
        const lineType = style.line?.type ?? "solid";
        const styleKey = `edge-style-${options.styleId}${widened ? "-w" : ""}`;
        const shared = byShape && !widened;
        // a program's own dash length and gap (`line.dashLength`, `line.dashGap`) are the batch's pattern, so they
        // part batches as the line type does
        const dashes = `${String(style.line?.dashLength ?? "")}|${String(style.line?.dashGap ?? "")}|${String(this.dashArrayOf(style))}`;
        const order = style.line?.drawOrder === undefined ? "" : `|o${String(style.line.drawOrder)}`;
        const key = shared
            ? `edge-line|${lineType}|${String(options.width)}|${String(style.line?.minScreenWidth ?? "")}|${this.pulledPass(style)}|${String(style.line?.patternCount ?? "")}|${dashes}${order}${this.drawsCurveRuns(style) ? "" : "|r"}`
            : styleKey;
        // A batch shared by shape holds edges of many opacities, so its first edge's opacity is not
        // its mesh's visibility: at 0 Babylon would draw none of them. Its translucent slots put it
        // in the transparent pass (`EdgeLineBatch.countTranslucent`).
        const made =
            (create: () => Mesh): (() => Mesh) =>
            () => {
                const mesh = create();
                if (shared) {
                    mesh.visibility = 1;
                }

                return mesh;
            };
        const curve = style.line?.bezier === true;
        // Only a widened batch knows the whole edge's length, and a band or a gradient's piece,
        // which is not one, does not fade.
        const fade = widened ? this.fadeOf(style) : undefined;
        const opaque = this.drawsOpaque(style);
        // the edge's own line smooths its straight lines under `antialias` "shader", as a pulled one does
        // (`pulledBatch`); an unblended line is painted at full alpha, which would throw the smoothed edge away
        const smooth = this.smoothsIn(scene, style, shared);
        const staticLine = made(() => this.createStaticLine(options, style, scene, widened, false, undefined, smooth));

        if (this.drawsAsPattern(style)) {
            return null;
        }

        // A DASHED OR DOTTED LINE THAT BENDS IS ONE JOINED LINE, its dashes measured along the
        // whole edge so they turn its corners (design/edges/sharp-corners.md). Pattern elements
        // are placed along a straight line from end to end, so they cannot follow a bend. Its
        // width and element sizes are the pattern elements' own (world units), so a bent dashed
        // edge is as thick as the straight one beside it.
        const dashArray = this.dashArrayOf(style);
        if (Object.hasOwn(JOINED_PATTERN_KINDS, lineType) || dashArray !== null) {
            const is2D = this.is2DMode(scene);
            const width = options.width / 40;
            return cache.getBatch(
                `${key}-joined${is2D ? "-2d" : ""}`,
                made(() =>
                    CustomLineRenderer.createJoinedLineMesh(
                        {
                            width,
                            color: options.color,
                            opacity: this.opacityOf(style),
                            worldWidth: true,
                            widened,
                            minScreenWidth: style.line?.minScreenWidth,
                            fade,
                            opaque,
                            pattern: this.pulledPattern(style, options.width) ?? undefined,
                        },
                        scene,
                    ),
                ),
                scene,
            );
        }

        // An animated straight solid line is drawn from thin-instance matrices, with its color on its
        // material, in both views: its greased line takes its width in world units, as a flat 2D line
        // does. Asked before the 2D branch, which used to take every solid line in 2D and drew it still.
        if (!curve && !widened && lineType === "solid" && style.line?.animationSpeed) {
            return cache.getBatch(styleKey, () => this.createAnimatedLine(options, style, scene), scene);
        }

        // A 2D CURVE IS A RUN OF FLAT RECTANGLES, like a straight 2D line (#125). It used to be
        // a run of slots in the 3D line batch, whose width is screen pixels -- `width * 20` -- so
        // under the 2D camera a curve drew ten pixels per unit of `line.width` at every zoom,
        // while the straight edge beside it drew `width / 40` world units: dense curved graphs
        // turned into wide hatched bands next to hairline straight edges.
        if ((curve || lineType === "solid") && this.is2DMode(scene)) {
            return cache.getBatch(
                `${key}-2d`,
                made(() =>
                    Simple2DLineRenderer.createBatchMesh(
                        options.width / 40, // Convert back from scaled width to match 3D line thickness
                        options.color,
                        this.opacityOf(style),
                        scene,
                        widened,
                        style.line?.minScreenWidth,
                        { fade, opaque, hollow: options.hollow, smooth },
                    ),
                ),
                scene,
            );
        }

        return cache.getBatch(key, staticLine, scene);
    }

    /**
     * The pattern a joined line draws in its shader: the object path's (`lineBatch`), and a pulled straight line's on
     * renderPath "batched": a dash, dot, box, diamond or star line, or a dash array. Undefined for a solid line.
     * @param style - The resolved style.
     * @param width - The line's width, as `EdgeMeshOptions` has it.
     * @returns The pattern, or null for a line type no joined line draws (one drawn as pattern elements).
     */
    static pulledPattern(style: EdgeStyleConfig, width: number): JoinedLineOptions["pattern"] | null {
        const lineType = style.line?.type ?? "solid";
        const dashArray = this.dashArrayOf(style);
        const world = width / 40;
        if (dashArray !== null) {
            return {
                kind: "dash",
                elementLength: world * dashArray[0],
                gap: world * (dashArray.reduce((a, b) => a + b, 0) - dashArray[0]),
                dashes: dashArray.map((d) => d * world),
            };
        }

        if (lineType === "solid") {
            return undefined;
        }

        return Object.hasOwn(JOINED_PATTERN_KINDS, lineType)
            ? this.joinedPattern(lineType as JoinedPatternKind, world, style)
            : null;
    }

    /**
     * A dashed, dotted or dash-dot line's own dash array (`line.dashArray`), in widths: an even count, at most 8, an
     * odd count repeated once, as an SVG dash array is.
     * ponytail: past 8 numbers the rest are dropped; the shader walks two vec4s.
     * @param style - The resolved style.
     * @returns The dashes and gaps, or null where none is drawn.
     */
    static dashArrayOf(style: EdgeStyleConfig): number[] | null {
        const text = style.line?.dashArray;
        if (text === undefined || !DASH_ARRAY_TYPES.has(style.line?.type ?? "solid")) {
            return null;
        }
        const read = text
            .split(/[\s,]+/)
            .filter((t) => t !== "")
            .map(Number);
        const all = read.length % 2 === 1 ? [...read, ...read] : read;
        const dashes = all.slice(0, 8);
        const valid = dashes.length >= 2 && dashes.every((d) => Number.isFinite(d) && d >= 0);
        return valid && dashes.reduce((a, b) => a + b, 0) > 0 ? dashes : null;
    }

    /**
     * The elements of a patterned joined line, in world units.
     * @param kind - Dashes, dots, boxes, diamonds or stars.
     * @param width - The line's width, in world units.
     * @param style - The resolved style.
     * @returns The pattern.
     */
    private static joinedPattern(
        kind: JoinedPatternKind,
        width: number,
        style: EdgeStyleConfig,
    ): NonNullable<JoinedLineOptions["pattern"]> {
        // a dash length or gap of its own is a dashed or dotted line's (`line.dashLength`, `line.dashGap`)
        const own = kind === "dash" || kind === "dot";
        const dashLength = own ? style.line?.dashLength : undefined;
        const dashGap = own ? style.line?.dashGap : undefined;
        // A dot is drawn round, one width across; a dot length of its own (a program's dotted pattern, Graphviz
        // "1,5" at width 1.5) keeps the program's period, its gap widened or narrowed by the difference. A dot
        // shorter than the line is wide cannot be a disc: it is drawn as the short square-ended dash it is
        // (Cytoscape.js's dotted line, 1 px on and 1 px off at any width), else such dots would merge into a solid line.
        const drawn = kind === "dot" && dashLength !== undefined && dashLength < 1 ? "dash" : kind;
        const dotShort = drawn === "dot" ? (dashLength ?? 1) - 1 : 0;
        return {
            kind: drawn,
            elementLength: drawn === "dash" ? width * (dashLength ?? 3) : width,
            count: style.line?.patternCount,
            gap: dashGap === undefined ? undefined : width * Math.max(0, dashGap + dotShort),
        };
    }

    /**
     * Whether a plain 3D line's batch lets a slot draw a whole curve (`curveRun`, `EdgeLineBatch.placeCurve`, #10046).
     * Once one slot of a batch draws a curve, the batch draws every slot from the curve template, `CURVE_RUN_COPIES`
     * (8) copies of the join template (#10423), so a slot laid as a run of a slot a piece costs 8 times its piece.
     * Not for a style whose curves are
     * routed (`routed`): a center arc (`line.arcRadius`) or a line through bends is laid a slot a piece, and a batch of
     * them that took the template for its few lone curves drew some fifty times the vertices it needs.
     * @param style - The resolved style.
     * @returns True when the batch's slots may draw whole curves.
     */
    static drawsCurveRuns(style: EdgeStyleConfig): boolean {
        return style.line?.arcRadius === undefined && parseBends(style.line?.bends) === null;
    }

    /**
     * Whether a pulled line is drawn from the curve batch: a curve (`line.bezier`), or a line its own style raises
     * off the map or a globe (`line.route` "arc" or "great-circle"), straight or not, a straight line through bends (`line.bends`), or a self-loop.
     * @param style - The resolved style.
     * @param loop - Whether the edge is a self-loop, whose teardrop is a curve whatever its style.
     * @param route - The route the edge takes, which the layout picks when its style does not (`Edge.route`).
     * @returns True for a pulled curve.
     */
    static pullsCurve(style: EdgeStyleConfig, loop = false, route = style.line?.route): boolean {
        return (
            loop ||
            style.line?.bezier === true ||
            route === "arc" ||
            route === "great-circle" ||
            parseBends(style.line?.bends) !== null
        );
    }

    /**
     * The batch a plain straight line between node centers is pulled into, drawn from the row table
     * (`PulledLineBatch`). A piece carries its color, width and opacity itself
     * (`PulledLineBatch.setLook`), so they key no batch: one batch per minimum screen width and
     * per pass (translucent lines draw in the transparent pass, as the plain line's do). A lone curve
     * (`line.bezier`), or a line its style raises off the map (`line.route` "arc"), is pulled into a curve batch
     * of its own, whose pieces are points of its path ({@link EdgeMesh.pullsCurve}).
     * @param cache - The cache that keeps the batches.
     * @param options - The line's look.
     * @param style - The resolved style.
     * @param scene - The scene.
     * @param rows - The row table's textures, asked each frame.
     * @param edge - How the edge is drawn.
     * @param edge.loop - Whether the edge is a self-loop ({@link EdgeMesh.pullsCurve}).
     * @param edge.route - The route the edge takes ({@link EdgeMesh.pullsCurve}).
     * @param edge.lean - Whether a straight line draws the lean program (`EDGE_PULLED_LEAN`): the
     *     graph's `antialias` is false under renderPath "batched" (cosmos-gap.md G12); `"smooth"`, the
     *     lean program with shader-smoothed edges (`antialias` "shader"). A curve never does.
     * @param edge.straightInCurve - Whether a straight line may be drawn from the curve batch of its width and pass
     *     ({@link PulledLineBatch.drawStraight}): a line with no head, between two ends it is not seen through. Once
     *     that batch exists such a line is drawn from it, and when it is made the straight batch's such lines move
     *     into it ({@link PulledLineBatch.moveStraightInto}), so straight lines and curves of one width draw in the
     *     order their pieces were taken, as the object path's one line batch draws them, not one batch over the other
     *     (#9201).
     * @returns The batch.
     */
    static pulledBatch(
        cache: MeshCache,
        options: EdgeMeshOptions,
        style: EdgeStyleConfig,
        scene: Scene,
        rows: () => PulledRowTextures,
        edge: {
            loop?: boolean;
            route?: NonNullable<EdgeStyleConfig["line"]>["route"];
            lean?: LeanLines;
            straightInCurve?: boolean;
        } = {},
    ): PulledLineBatch {
        const { loop = false, route = style.line?.route, lean = false, straightInCurve = false } = edge;
        // a patterned line is a straight line (`Edge.pullsLine`, `EdgeRowLines.drawsStyle`), never lean: the lean
        // program draws no pattern
        const pattern = this.pulledPattern(style, options.width) ?? undefined;
        // The pass is the mesh's, so every edge in one batch must want the same one: an unblended
        // line (blending false) neither blends in place nor goes in the transparent pass.
        const pass = this.pulledPass(style);
        const curve = this.pullsCurve(style, loop, route);
        if (!curve && style.line?.animationSpeed) {
            return cache.getPulledBatch("edge-pulled|animated", () => this.createPulledAnimatedBatch(scene, rows));
        }

        // a 2D line's width is in world units, so the view keys the batch and a 2D/3D switch builds another
        const flat = this.drawsFlat(scene);
        // An unblended line (blending false) is painted at full alpha, which would throw the smoothed
        // edge away and leave the widened rectangle solid: it takes the plain lean program instead.
        let leanLine: LeanLines = curve || pattern !== undefined ? false : lean;
        if (leanLine === "smooth" && pass === "unblended") {
            leanLine = true;
        }
        // A curve batch smooths the straight lines it draws as the lean program does, so a straight line is drawn the
        // same from either batch, and from the object path's line batch (#10593).
        const smooth = lean === "smooth" && pattern === undefined && this.smoothsIn(scene, style);
        let kind: "curve" | "lean" | "smooth" | true = true;
        let suffix = "";
        if (curve) {
            kind = "curve";
            suffix = "|curve";
        } else if (leanLine !== false) {
            kind = leanLine === "smooth" ? "smooth" : "lean";
            suffix = `|${kind}`;
        }

        const patterned = pattern === undefined ? "" : `|pattern|${JSON.stringify(pattern)}`;
        // a 2D batch a width, as an `Edge`'s line batch is (`EdgeMesh.lineBatch`), so it can draw where that batch
        // draws (`pulledLineSortsWith`)
        const width = flat ? `|w${String(options.width)}` : "";
        const keyOf = (kindSuffix: string): string =>
            `edge-pulled|${String(style.line?.minScreenWidth ?? 0)}${width}|${pass}${kindSuffix}${flat ? "|2d" : ""}${patterned}`;
        const key = keyOf(suffix);
        // a patterned line keeps its own batch
        const inCurves = straightInCurve && kind !== "curve" && kind !== "lean" && pattern === undefined;
        const curves = inCurves ? cache.pulledBatchMap.get(keyOf("|curve")) : undefined;
        if (curves !== undefined) {
            return curves;
        }

        return cache.getPulledBatch(key, () => {
            const mesh = flat
                ? this.createFlatPulledLine(options, style, scene, leanLine, pattern, curve, curve && smooth)
                : this.createStaticLine(options, style, scene, false, kind, pattern, curve && smooth);
            // The rows are in graph-root's space, as a line batch's slots are.
            mesh.parent = scene.getTransformNodeByName("graph-root");
            const batch = new PulledLineBatch(
                mesh,
                scene,
                () => rows().positionTexture,
                curve,
                leanLine === false ? undefined : LEAN_TEMPLATE,
                kind === true && pattern === undefined,
                rows,
            );
            if (curve && pattern === undefined) {
                this.takeStraightLines(cache, [keyOf(""), keyOf("|smooth")], batch);
            }
            return batch;
        });
    }

    /**
     * Whether a scene's line of a style smooths its own straight lines (`smoothsLines`, antialias "shader"): not an
     * unblended line, painted at full alpha, which would throw the smoothed edge away.
     * @param scene - The scene.
     * @param style - The resolved style.
     * @param ownLine - Whether the batch draws edges' own lines (a batch shared by shape), not a selection band, an
     *     outline or a gradient's piece, which keep hard edges.
     * @returns True to build its batch with `JoinedLineOptions.smooth`.
     */
    private static smoothsIn(scene: Scene, style: EdgeStyleConfig, ownLine = true): boolean {
        return ownLine && smoothsLines(scene) && !this.drawsOpaque(style);
    }

    /**
     * Move the straight lines of a curve batch's key that it can draw into it as it is made, before the curve that
     * made it takes a piece, so they stay under that curve and every later straight line of the key joins them
     * ({@link PulledLineBatch.moveStraightInto}).
     * @param cache - The cache that keeps the batches.
     * @param keys - The keys of the straight batches of the new batch's key: the join template's and the smoothed
     *     lean program's.
     * @param batch - The new curve batch.
     */
    private static takeStraightLines(cache: MeshCache, keys: readonly string[], batch: PulledLineBatch): void {
        for (const key of keys) {
            cache.pulledBatchMap.get(key)?.moveStraightInto(batch);
        }
    }

    /**
     * A 2D pulled batch's mesh: the 2D line's joined program (`Simple2DLineRenderer.createBatchMesh`), its width in
     * world units, reading its pieces from the row table.
     * @param options - The line's look.
     * @param style - The resolved style.
     * @param scene - The scene.
     * @param lean - Whether it draws the lean program (`EDGE_PULLED_LEAN`), as a straight 3D batch does.
     * @param pattern - A dashed or dotted line's pattern, as the 2D joined line draws it (`lineBatch`).
     * @param curve - Whether it is a curve batch (`EDGE_PULLED_CURVE`), as a 3D one is (#10083).
     * @param smooth - Whether a curve batch smooths the straight lines it draws (`JoinedLineOptions.smooth`).
     * @returns The mesh.
     */
    private static createFlatPulledLine(
        options: EdgeMeshOptions,
        style: EdgeStyleConfig,
        scene: Scene,
        lean: LeanLines,
        pattern: JoinedLineOptions["pattern"] | undefined,
        curve: boolean,
        smooth: boolean,
    ): Mesh {
        return CustomLineRenderer.createJoinedLineMesh(
            {
                width: options.width / 40,
                color: options.color,
                opacity: this.opacityOf(style),
                worldWidth: true,
                minScreenWidth: style.line?.minScreenWidth,
                opaque: this.drawsOpaque(style),
                pulled: true,
                pulledCurve: curve,
                pulledLean: lean,
                pattern,
                smooth,
            },
            scene,
        );
    }

    /**
     * The pass a pulled edge's batch, or a line batch shared by shape, draws in, which its mesh, not
     * its piece or slot, decides.
     * @param style - The resolved style.
     * @returns The pass.
     */
    private static pulledPass(style: EdgeStyleConfig): "unblended" | "translucent" | "opaque" {
        if (this.drawsOpaque(style)) {
            return "unblended";
        }

        return this.opacityOf(style) < 1 ? "translucent" : "opaque";
    }

    /**
     * The batch every pulled straight animated line is drawn from (`pulledAnimatedLine.ts`), and its one frame
     * callback: it moves the one `scroll` uniform for every piece, each scrolling at its own speed, and parks it at 0
     * while the scene does not animate, as {@link EdgeMesh.applyAnimatedTexture} parks a greased line's texture.
     * @param scene - The scene.
     * @param rows - The row table's textures, asked each frame.
     * @returns The batch.
     */
    private static createPulledAnimatedBatch(scene: Scene, rows: () => PulledRowTextures): PulledLineBatch {
        const mesh = createPulledAnimatedLineMesh(scene);
        mesh.parent = scene.getTransformNodeByName("graph-root");
        const material = mesh.material as ShaderMaterial;
        let scroll = 0;
        const stopFrames = animatedEdgeFrames.join(scene, () => {
            scroll = scene.animationsEnabled
                ? scroll + EDGE_CONSTANTS.MOVING_TEXTURE_ANIMATION_SPEED * scene.getAnimationRatio()
                : 0;
            material.setFloat("scroll", scroll);
        });
        const releaseFrames = animatesEveryFrame(scene);
        mesh.onDisposeObservable.addOnce(() => {
            releaseFrames();
            stopFrames();
        });
        return new PulledLineBatch(mesh, scene, () => rows().positionTexture, false, ANIMATED_TEMPLATE, false, rows);
    }

    /**
     * Creates an arrow head mesh for edge endpoints.
     *
     * Supports multiple arrow types:
     * - Filled: normal, inverted, diamond, box, dot, vee, tee, half-open, crow
     * - Open: open-normal, open-diamond, open-dot
     * - Spheres: sphere-dot
     *
     * In 2D mode, uses StandardMaterial with XY rotation.
     * In 3D mode, uses shader-based billboard rendering.
     *
     * The head is a thin-instance slot in a batch its scene shares with every head of the same
     * shape (and, where the material holds them, the same color and opacity), so a graph's
     * arrowheads cost one draw call and one material per batch, and nothing at all per edge.
     * See `ArrowCapBatch`.
     * @param options - Arrow head options including type, width, color, size, and opacity
     * @param scene - Babylon.js scene
     * @param reuse - A cap the edge draws now: handed back recolored when the new cap would be
     *     drawn by its batch (a billboarded cap of the same shape and size), so a restyle that
     *     changes only color and opacity writes the cap in place.
     * @returns The created arrow mesh, or null if type is "none" or undefined
     */
    static createArrowHead(options: ArrowHeadOptions, scene: Scene, reuse: ArrowCap | null = null): ArrowCap | null {
        // A SIZE OF 0 IS NO CAP (#2067), the same as type "none": a zero-scale slot would still be
        // drawn, and the line runs as it would with no cap at that end.
        const size = options.size ?? 1;
        if (!options.type || options.type === "none" || size <= 0) {
            return null;
        }

        const opacity = options.opacity ?? 1;
        const length = this.calculateArrowLength() * size;
        const { breadth, side, widthKey } = capWidth(options, length);

        // AN IMAGE CAP IS ITS PICTURE on a flat quad, drawn by a StandardMaterial that holds the
        // texture, so it is a batch per picture and is laid in the XY plane turned along its line in
        // 3D as in 2D: the billboard shader draws a single color and no texture.
        if (options.type === "image") {
            const src = options.image;
            if (src === undefined || src === "") {
                return null;
            }

            return FilledArrowRenderer.capOf(
                scene,
                `2d|image|${src}|${String(opacity)}${widthKey}`,
                () => widened(this.createImageCap(src, opacity, scene), breadth),
                { scale: length, billboard: false, lift: FLAT_CAP_LIFT },
            );
        }

        // Detect 2D mode
        const is2D = this.is2DMode(scene);

        // Arrow type routing:
        // All arrows use FilledArrowRenderer (unified implementation)
        const FILLED_ARROWS = [...BILLBOARD_ARROWS, "sphere-dot", ...Object.keys(FilledArrowRenderer.POLYGON_ARROWS)];

        // A CAP IS A SLOT, NOT A MESH. The note that used to stand here said thin instances had
        // been measured at a 1,147 ms bottleneck, 35 times slower than moving a mesh, and that
        // sentence is why every cap and every line in this file was a scene object with its own
        // material. What it measured was an API misuse: `thinInstanceSetMatrixAt` re-uploads the
        // WHOLE buffer unless it is told not to, so moving n of them one at a time is O(n^2) --
        // 42 seconds a frame at 20,000 instances. Writing the floats and uploading once a frame
        // is 1.7 ms for the same 20,000. See EdgeLineBatch for the lines and ArrowCapBatch for
        // these caps.

        const arrowType = options.type;
        if (!FILLED_ARROWS.includes(arrowType)) {
            throw new Error(`Unsupported arrow type: ${options.type}`);
        }

        const { fill, key: openKey, open } = openShape(arrowType, options, length, scene);

        if (is2D) {
            // StandardMaterial (no shader, XY rotation). Color and opacity live on the material,
            // so they are part of the batch key; the size and the turn are the slot's matrix.
            return FilledArrowRenderer.capOf(
                scene,
                `2d|${arrowType}|${options.color}|${String(opacity)}${openKey}`,
                () => {
                    const outline = open();
                    if (outline !== null) {
                        outline.name = `arrow-2d-${arrowType}`;
                        MaterialHelper.apply2DMaterial(outline, options.color, opacity, scene);
                    }
                    const source = sided(
                        outline ??
                            widened(
                                FilledArrowRenderer.create2DArrow(arrowType, 1, options.color, opacity, scene),
                                breadth,
                            ),
                        side,
                    );
                    if (fill !== undefined) {
                        FilledArrowRenderer.paintInside2D(source, fill, opacity, scene);
                    }
                    source.visibility = opacity;
                    return source;
                },
                { scale: length, billboard: false, lift: FLAT_CAP_LIFT },
            );
        }

        if (arrowType === "sphere-dot") {
            return this.createSphereDot(length, options.color, opacity, scene);
        }

        // 3D mode: shader-based billboard arrows; size and color are per instance.
        return FilledArrowRenderer.createArrowCap(
            `${arrowType}${openKey}`,
            () => this.billboardMesh(arrowType, breadth, side, open, scene),
            {
                size: length, // World-space length (e.g., 0.5 units)
                color: options.color,
                opacity,
                fill,
            },
            scene,
            reuse,
        );
    }

    /**
     * Whether an end draws no cap and no words: a type of "none" or a size of 0 (as {@link EdgeMesh.createArrowHead}
     * draws nothing for either), and words switched off or absent (`drawnText`).
     * @param cap - The end's style.
     * @returns True for none.
     */
    static drawsNoCap(cap: EdgeStyleConfig["arrowHead"]): boolean {
        return (
            cap === undefined ||
            (((cap.type ?? "none") === "none" || (cap.size ?? 1) <= 0) && drawnText(cap.text) === undefined)
        );
    }

    /**
     * The batch key of a 3D billboarded cap's shape, as {@link EdgeMesh.createArrowHead} keys it, for a batch that
     * places its caps on the card (`ArrowCapBatch.setPulled`). Only a cap the billboard shader draws with one material: a
     * filled or open cap of a known type, with no inside color (`fillColor`), no picture and not a sphere dot.
     * @param options - The cap's options, as {@link EdgeMesh.createArrowHead} takes them.
     * @returns Its shape's key, or null for any other cap.
     */
    static billboardShapeKey(options: ArrowHeadOptions): string | null {
        const size = options.size ?? 1;
        const type = options.type ?? "none";
        if (
            size <= 0 ||
            options.fill !== undefined ||
            !(BILLBOARD_ARROWS.has(type) || type in FilledArrowRenderer.POLYGON_ARROWS)
        ) {
            return null;
        }

        const length = this.calculateArrowLength() * size;
        return `${type}${openLook(type, options, length, capWidth(options, length).widthKey).key}`;
    }

    /**
     * A 3D billboarded cap's shape ({@link EdgeMesh.billboardShapeKey}): its batch key and its mesh.
     * @param options - The cap's options, as {@link EdgeMesh.createArrowHead} takes them.
     * @param scene - The scene.
     * @returns Its shape's key and a maker of its mesh, or null for any other cap.
     */
    static billboardShape(options: ArrowHeadOptions, scene: Scene): { key: string; create: () => Mesh } | null {
        const key = this.billboardShapeKey(options);
        const type = options.type ?? "none";
        if (key === null) {
            return null;
        }

        const length = this.calculateArrowLength() * (options.size ?? 1);
        const { breadth, side } = capWidth(options, length);
        const { open } = openShape(type, options, length, scene);
        return { key, create: () => this.billboardMesh(type, breadth, side, open, scene) };
    }

    /**
     * A billboarded cap's mesh: its open outline, or its filled shape at its breadth, cut to its side.
     * @param type - The cap's type.
     * @param breadth - Its width multiple.
     * @param side - The side it is cut to, if any.
     * @param open - Its open outline's maker, null for a filled cap.
     * @param scene - The scene.
     * @returns The mesh.
     */
    private static billboardMesh(
        type: string,
        breadth: number,
        side: CapSide,
        open: () => Mesh | null,
        scene: Scene,
    ): Mesh {
        return sided(open() ?? widened(this.createArrowShape(type, scene), breadth), side);
    }

    /**
     * A 3D sphere-dot arrowhead: an unlit sphere, batched by color and opacity, sized by the
     * slot's own scale.
     * @param length - Arrow length in world units
     * @param color - Arrow color as hex string
     * @param opacity - Arrow opacity (0-1)
     * @param scene - Babylon.js scene
     * @returns The sphere cap
     */
    private static createSphereDot(length: number, color: string, opacity: number, scene: Scene): ArrowCap {
        // CRITICAL: The sphere size must match what positioning code expects
        // calculateArrowPosition() uses actualSize = length * scaleFactor
        // So the sphere's diameter must be length * scaleFactor
        const sphereDotScaleFactor = EdgeMesh.getArrowGeometry("sphere-dot").scaleFactor ?? 1;
        const sphereDiameter = length * sphereDotScaleFactor; // as wide as a dot cap: the whole arrow length

        return FilledArrowRenderer.capOf(
            scene,
            `sphere-dot|${color}|${String(opacity)}`,
            () => {
                const sphereMesh = MeshBuilder.CreateSphere(
                    "sphere-dot-arrow-3d",
                    { diameter: 1, segments: 16 },
                    scene,
                );
                const sphereMaterial = new StandardMaterial("sphere-dot-material-3d", scene);
                sphereMaterial.diffuseColor = Color3.FromHexString(color);
                sphereMaterial.emissiveColor = Color3.FromHexString(color);
                sphereMaterial.disableLighting = true;
                sphereMesh.material = sphereMaterial;
                sphereMesh.visibility = opacity;
                return sphereMesh;
            },
            { scale: sphereDiameter, billboard: false },
        );
    }

    /**
     * An image cap's source mesh: a square quad in the XZ plane from its tip at the origin back to
     * x = -1 and half a unit either side of the line, with the picture's top edge across the tip and
     * its left edge on the -Z side (vis-network draws an image arrow so: the picture turned to
     * stand on its line, its top at the arrow's point).
     * @param src - The picture's URL or data URL.
     * @param opacity - How opaque it is drawn.
     * @param scene - Babylon.js scene
     * @returns The mesh, with its textured material
     */
    private static createImageCap(src: string, opacity: number, scene: Scene): Mesh {
        const mesh = new Mesh("arrow-2d-image", scene);
        const data = new VertexData();
        data.positions = [0, 0, -0.5, 0, 0, 0.5, -1, 0, 0.5, -1, 0, -0.5];
        // the picture's top (v = 1) at the tip, its left (u = 0) on the -Z side
        data.uvs = [0, 1, 1, 1, 1, 0, 0, 0];
        data.indices = [0, 1, 2, 0, 2, 3];
        data.applyToMesh(mesh);

        const material = new StandardMaterial(`material-2d-image|${src}`, scene);
        material.disableLighting = true;
        material.diffuseColor = Color3.Black();
        material.emissiveColor = Color3.White();
        material.specularColor = Color3.Black();
        material.backFaceCulling = false;
        material.alpha = opacity;
        // Babylon.js reads a `data:` URL itself only in base64; another (an SVG written out as text)
        // it loads as an image only when handed the URL as the picture's buffer
        // An image asset of the session (`asset:...`) loads from its bytes, accepted before a panel writes it.
        // ponytail: an asset still on its way at first draw loads as its id and fails; redraw on ready if that matters.
        const address = scenePictureAddress(scene, src, () => undefined) ?? src;
        const texture = new Texture(
            address,
            scene,
            false,
            true,
            Texture.TRILINEAR_SAMPLINGMODE,
            null,
            null,
            address.startsWith("data:") && !address.includes(";base64,") ? address : null,
        );
        texture.hasAlpha = true;
        texture.wrapU = Texture.CLAMP_ADDRESSMODE;
        texture.wrapV = Texture.CLAMP_ADDRESSMODE;
        material.diffuseTexture = texture;
        material.useAlphaFromDiffuseTexture = true;
        mesh.material = material;
        mesh.metadata = { is2D: true };

        return mesh;
    }

    /**
     * Build the normalized geometry of a billboarded arrow type (every filled type but sphere-dot).
     * @param type - Arrow type (normal, inverted, diamond, etc.)
     * @param scene - Babylon.js scene
     * @returns The arrow's geometry, with no material
     */
    private static createArrowShape(type: string, scene: Scene): Mesh {
        switch (type) {
            case "normal":
                return FilledArrowRenderer.createTriangle(false, scene);
            case "inverted":
                return FilledArrowRenderer.createTriangle(true, scene);
            case "diamond":
                return FilledArrowRenderer.createDiamond(scene);
            case "box":
                return FilledArrowRenderer.createBox(scene);
            case "dot":
                return FilledArrowRenderer.createCircle(scene);
            case "vee":
                return FilledArrowRenderer.createVee(scene);
            case "tee":
                return FilledArrowRenderer.createTee(scene);
            case "half-open":
                return FilledArrowRenderer.createHalfOpen(scene);
            case "crow":
                return FilledArrowRenderer.createCrow(scene);
            case "open-normal":
                return FilledArrowRenderer.createOpenNormal(scene);
            case "open-diamond":
                return FilledArrowRenderer.createOpenDiamond(scene);
            case "open-dot":
                return FilledArrowRenderer.createOpenCircle(scene);
            default:
                if (type in FilledArrowRenderer.POLYGON_ARROWS) {
                    return FilledArrowRenderer.createPolygonArrow(type, scene);
                }
                throw new Error(`Unsupported filled arrow type: ${type}`);
        }
    }

    private static createStaticLine(
        options: EdgeMeshOptions,
        style: EdgeStyleConfig,
        scene: Scene,
        widened = false,
        pulled: boolean | "curve" | "lean" | "smooth" = false,
        pattern?: JoinedLineOptions["pattern"],
        smooth = false,
    ): Mesh {
        // A joined line: a straight edge is one piece with square ends, as it always was; a
        // curve's or a bent edge's pieces meet at their corners (design/edges/sharp-corners.md).
        return CustomLineRenderer.createJoinedLineMesh(
            {
                // a pattern's width is in world units, as `lineBatch` gives the object path's patterned line
                ...this.drawnLineWidth(style, scene, options.width),
                pattern,
                color: options.color,
                opacity: this.opacityOf(style),
                widened,
                minScreenWidth: style.line?.minScreenWidth,
                hollow: options.hollow,
                fade: widened ? this.fadeOf(style) : undefined,
                opaque: this.drawsOpaque(style),
                pulled: pulled !== false,
                pulledCurve: pulled === "curve",
                pulledLean: pulled === "smooth" ? "smooth" : pulled === "lean",
                smooth,
                // a plain 3D line's slot may draw a whole lone curve (`EdgeLineBatch.placeCurve`, #10046)
                curveRun: pulled === false && !widened && pattern === undefined && this.drawsCurveRuns(style),
            },
            scene,
        );
    }

    /**
     * Keep a greased line's resolution at the render size. Its material reads the size once, when it is built, so
     * a line built before a resize -- the first element on a page builds its lines at the canvas's default 300 by
     * 150 -- kept drawing with that aspect.
     * @param mesh - The greased line.
     */
    private static followResolution(mesh: GreasedLineBaseMesh): void {
        followRenderSize(mesh, (width, height) => {
            const material = mesh.greasedLineMaterial;
            if (material !== undefined) {
                material.resolution = new Vector2(width, height);
            }
        });
    }

    private static createAnimatedLine(options: EdgeMeshOptions, style: EdgeStyleConfig, scene: Scene): Mesh {
        const baseColor = Color3.FromHexString(EDGE_CONSTANTS.MOVING_LINE_BASE_COLOR);
        const movingColor = Color3.FromHexString(options.color);

        const texture = this.createAnimatedTexture(baseColor, movingColor, scene);

        const mesh = CreateGreasedLine(
            "edge-moving",
            {
                points: this.UNIT_VECTOR_POINTS,
            },
            {
                // IN SCENE UNITS, WHICH IS NOT THE UNIT THE STYLE'S WIDTH IS IN. A greased line
                // takes its width in world space, and the element's `edge.width` is a screen-space
                // pixel width -- `CustomLineRenderer` multiplies it by 20 and expands the line by
                // that many pixels in the vertex shader. Handing the pixel number straight over
                // drew the element's own width of 8 as a ribbon eight scene units thick, which on
                // a graph ten units across is a band taller than the graph. `/ 40` is the
                // conversion the other two world-space renderers already use for exactly this --
                // see `Simple2DLineRenderer` and `PatternedLineRenderer`, both of which call it
                // "convert back from scaled width to match 3D line thickness".
                width: options.width / 40,
                colorMode: GreasedLineMeshColorMode.COLOR_MODE_MULTIPLY,
                // Babylon otherwise binds one colors texture shared by every engine on the page
                // and disposed with whichever engine goes first. WebGL tolerates the stale
                // binding; WebGPU refuses the draw ("Trying to bind a null gpu texture").
                colorsTexture: this.emptyColorsTexture(scene),
            },
            scene,
        );

        this.applyAnimatedTexture(mesh, texture, scene, style.line?.animationSpeed);
        this.followResolution(mesh);

        // Apply opacity if specified
        if (style.line?.opacity !== undefined) {
            mesh.visibility = style.line.opacity;
        }

        return mesh;
    }

    /**
     * An empty colors texture for one animated line, disposed with it. Not shared: the line's
     * mesh disposes its material's textures when it goes, so a shared one would be disposed under
     * every other line still using it.
     * @param scene - The scene the line is drawn in.
     * @returns The texture.
     */
    private static emptyColorsTexture(scene: Scene): RawTexture {
        const texture = new RawTexture(
            new Uint8Array(4),
            1,
            1,
            Engine.TEXTUREFORMAT_RGBA,
            scene,
            false,
            false,
            Engine.TEXTURE_NEAREST_NEAREST,
        );
        texture.name = "edge-moving-empty-colors";
        return texture;
    }

    private static createAnimatedTexture(baseColor: Color3, movingColor: Color3, scene: Scene): RawTexture {
        const r1 = Math.floor(baseColor.r * 255);
        const g1 = Math.floor(baseColor.g * 255);
        const b1 = Math.floor(baseColor.b * 255);
        const r2 = Math.floor(movingColor.r * 255);
        const g2 = Math.floor(movingColor.g * 255);
        const b2 = Math.floor(movingColor.b * 255);

        // RGBA, not RGB: WebGPU has no three-channel texture format, and Babylon refuses one there.
        const textureData = new Uint8Array([r1, g1, b1, 255, r2, g2, b2, 255]);

        const texture = new RawTexture(
            textureData,
            textureData.length / 4,
            1,
            Engine.TEXTUREFORMAT_RGBA,
            scene,
            false,
            true,
            Engine.TEXTURE_NEAREST_NEAREST,
        );

        texture.wrapU = RawTexture.WRAP_ADDRESSMODE;
        texture.name = "moving-texture";

        return texture;
    }

    /**
     * Run the moving texture along a line, at the speed the style asked for.
     *
     * `animationSpeed` IS A MULTIPLE OF THE ELEMENT'S OWN PACE, not a distance and not a
     * frequency: 1 is the pace `EDGE_CONSTANTS.MOVING_TEXTURE_ANIMATION_SPEED` sets, 2 is twice
     * that, 0.5 is half. Scaling `scene.getAnimationRatio()` rather than counting frames is what
     * keeps the pace the same on a 144 Hz screen as on a 60 Hz one.
     * @param mesh - The line the texture runs along.
     * @param texture - The moving texture, which this takes ownership of.
     * @param scene - The scene whose frames drive it.
     * @param animationSpeed - The multiple of the element's own pace, defaulting to it exactly.
     */
    private static applyAnimatedTexture(
        mesh: GreasedLineBaseMesh,
        texture: RawTexture,
        scene: Scene,
        animationSpeed = 1,
    ): void {
        const material = mesh.material as StandardMaterial;
        material.emissiveTexture = texture;
        material.disableLighting = true;
        texture.uScale = EDGE_CONSTANTS.MOVING_TEXTURE_U_SCALE;

        const perFrame = EDGE_CONSTANTS.MOVING_TEXTURE_ANIMATION_SPEED * animationSpeed;

        const stopFrames = animatedEdgeFrames.join(scene, () => {
            // PARKED AT THE START OF THE GRADIENT WHEN THE SCENE SAYS NOT TO ANIMATE, rather than
            // left wherever the last frame put it. `scene.animationsEnabled` is Babylon's own
            // switch for "do not animate", and honoring it is what lets a visual baseline of an
            // animated edge exist at all: the line is still built and drawn by this renderer, so
            // a defect in it still shows up in the picture, but the picture is the same one every
            // time. Stopping without resetting would have made every snapshot differ by however
            // far the gradient had crept before the shot, which is the whole problem.
            if (!scene.animationsEnabled) {
                texture.uOffset = 0;
                return;
            }

            texture.uOffset -= perFrame * scene.getAnimationRatio();
        });

        const releaseFrames = animatesEveryFrame(scene);

        // The texture and the per-frame callback belong to this mesh alone; without this every
        // rebuilt animated line would leave both behind.
        mesh.onDisposeObservable.addOnce(() => {
            releaseFrames();
            stopFrames();
            texture.dispose();
        });
    }

    /**
     * Gets the default arrow width based on constants.
     * @returns The default arrow width value from EDGE_CONSTANTS
     */
    static calculateArrowWidth(): number {
        return EDGE_CONSTANTS.DEFAULT_ARROW_WIDTH;
    }

    /**
     * Gets the default arrow length based on constants.
     * @returns The default arrow length value from EDGE_CONSTANTS
     */
    static calculateArrowLength(): number {
        return EDGE_CONSTANTS.DEFAULT_ARROW_LENGTH;
    }

    /**
     * How far back from its tip a vee's line stops, as a fraction of the vee's length: at its notch (half) while the
     * line's square end stays inside the vee's body, further back for a line wider than half the vee, and at the
     * vee's back for a line as wide as the vee or wider, so a thick line never covers the vee's barbs.
     * @param cap - The line's width and the vee's size and breadth; absent, the element's defaults
     * @param cap.lineWidth - The line's width (`line.width`)
     * @param cap.size - The vee's size multiple
     * @param cap.breadth - The vee's width multiple
     * @returns The fraction, from 1/2 to 1
     */
    static veeLineStop(cap?: { lineWidth?: number; size?: number; breadth?: number }): number {
        // a solid line's thickness in scene units is its width over 40 (see createPatternedLine)
        const line = (cap?.lineWidth ?? EDGE_CONSTANTS.DEFAULT_LINE_WIDTH) / 40;
        const vee =
            EDGE_CONSTANTS.NORMAL_ARROW_ASPECT * this.calculateArrowLength() * (cap?.size ?? 1) * (cap?.breadth ?? 1);
        return vee > 0 ? Math.min(1, Math.max(1 / 2, line / vee)) : 1;
    }

    /**
     * Get geometry metadata for an arrow type
     * This is the single source of truth for arrow positioning and line length calculations
     * @param arrowType - The arrow type to get geometry metadata for
     * @param cap - The line's width and the cap's size and breadth, which decide how far a vee's line runs on
     * @param cap.lineWidth - The line's width (`line.width`)
     * @param cap.size - The cap's size multiple
     * @param cap.stack - The caps drawn in a row behind it (`stack`), past which the line runs to the last
     * @param cap.breadth - The cap's width multiple
     * @returns Arrow geometry configuration including positioning mode and offsets
     */
    static getArrowGeometry(
        arrowType: string,
        cap?: { lineWidth?: number; size?: number; breadth?: number; stack?: string },
    ): ArrowGeometry {
        const own = EdgeMesh.ownArrowGeometry(arrowType, cap);
        const parts = parseArrowStack(cap?.stack);
        const last = parts.at(-1);
        if (last === undefined) {
            return own;
        }

        // a cap with a row behind it (`stack`): the line runs past it and every part but the last, and stops where
        // the last one's own line would
        const size = cap?.size ?? 1;
        let stop = EdgeMesh.capExtent(arrowType, size);
        for (const part of parts.slice(0, -1)) {
            stop += EdgeMesh.capExtent(part.type, part.size ?? size);
        }
        const lastSize = last.size ?? size;
        const lastOwn = EdgeMesh.ownArrowGeometry(last.type, {
            lineWidth: cap?.lineWidth,
            size: lastSize,
            breadth: last.width,
        });
        stop += this.calculateArrowLength() * lastSize * (lastOwn.scaleFactor ?? 1) * (lastOwn.lineStop ?? 1);
        return { ...own, lineStop: stop / (this.calculateArrowLength() * size * (own.scaleFactor ?? 1)) };
    }

    /**
     * How long a cap is drawn along its line, from its tip to its back, in scene units: its size's length, a tee's bar
     * shallower, a 3D sphere dot smaller. A cap in an end cap's row (`stack`) starts where the one before it ends.
     * @param arrowType - The cap's type.
     * @param size - Its size.
     * @returns The length.
     */
    static capExtent(arrowType: string, size: number): number {
        const depth = arrowType === "tee" ? TEE_DEPTH : 1;
        const scale = EdgeMesh.ownArrowGeometry(arrowType).scaleFactor ?? 1;
        return this.calculateArrowLength() * size * depth * scale;
    }

    /**
     * Geometry metadata for one cap of an arrow type, without the row a `stack` draws behind it.
     * @param arrowType - The arrow type.
     * @param cap - The cap's line width, size and breadth, where its line stop depends on them.
     * @param cap.lineWidth - The line's width (`line.width`)
     * @param cap.size - The cap's size multiple
     * @param cap.breadth - The cap's width multiple
     * @returns The cap's positioning mode and offsets.
     */
    private static ownArrowGeometry(
        arrowType: string,
        cap?: { lineWidth?: number; size?: number; breadth?: number },
    ): ArrowGeometry {
        switch (arrowType) {
            // Center-based arrows (all use same positioning, no scaling): a sphere dot is as wide as a dot
            case "dot":
            case "open-dot":
            case "sphere-dot":
                return {
                    positioningMode: "center", // Symmetric, positioned by center
                    needsRotation: false,
                    positionOffset: 0,
                };

            // A crossed delta's line runs on through its bar to the back of its delta
            case "cross-delta":
            case "open-cross-delta":
                return {
                    positioningMode: "tip",
                    needsRotation: false,
                    positionOffset: 0,
                    lineStop: 2 / 3,
                };

            // yEd's cross and open arrows: the line runs on to where the strokes cross, to the arms' middle (its plain
            // arrow's stops a third back from the tip, its concave arrow's two thirds)
            case "cross":
            case "open-vee":
                return { positioningMode: "tip", needsRotation: false, positionOffset: 0, lineStop: 0.5 };

            // A vee's line runs on under it to its notch, half the cap back from its tip: Graphviz strokes a shaft
            // from the notch to the back (arrows.c arrow_type_crow0), Cytoscape.js and vis-network draw the line on
            // under the vee; a hollow vee's line meets its outline at the notch
            case "vee":
            case "hollow-vee":
                return {
                    positioningMode: "tip",
                    needsRotation: false,
                    positionOffset: 0,
                    lineStop: EdgeMesh.veeLineStop(cap),
                };

            // A slash lies across its line, which runs on under it to the end
            case "slash":
                return { positioningMode: "tip", needsRotation: false, positionOffset: 0, lineStop: 0 };

            // A half arrow's line runs on under it to where its arm meets the line, so no break shows between them
            // (Graphviz's halfopen meets its line at its back): half-open's arm meets it 0.4 of the cap back from the
            // tip
            case "half-open":
            case "half-open-flipped":
                return { positioningMode: "tip", needsRotation: false, positionOffset: 0, lineStop: HALF_OPEN_MEETS };
            // The half barb is Cytoscape's HALF_TOP, whose line Cytoscape stops at the arrow's own offset (#7769)
            case "half-barb":
            case "half-barb-flipped":
                return {
                    positioningMode: "tip",
                    needsRotation: false,
                    positionOffset: 0,
                    lineStop: CYTOSCAPE_HALF_TOP_STOP,
                };

            // Filled arrows using FilledArrowRenderer (billboard shaders, no rotation)
            // These arrows have tip/front edge at origin
            case "normal":
            case "tee":
            case "inverted-vee":
            case "kite":
            case "deltoid":
            case "crow":
            case "open-normal":
            case "open-diamond":
            case "diamond":
            case "box":
            case "half-circle":
            case "open-half-circle":
            case "curve":
            case "triangle-tee":
            case "triangle-cross":
            case "circle-triangle":
            case "open-box":
            case "open-inverted":
            case "stem":
            case "image":
                return {
                    positioningMode: "tip",
                    needsRotation: false, // Billboard shaders handle orientation
                    positionOffset: 0, // Tip at origin, position mesh at surface
                };

            // Inverted arrow: geometry extends forward (+X), so we offset backward
            // to position the base (at +1.0) at the sphere surface
            // Note: subtract() in calculateArrowPosition means positive offset moves TOWARD sphere
            case "inverted":
                return {
                    positioningMode: "tip",
                    needsRotation: false, // Billboard shaders handle orientation
                    positionOffset: 1, // Move arrow backward (toward sphere) to place base at surface
                };

            default:
                return {
                    positioningMode: "tip",
                    needsRotation: true,
                    positionOffset: 0, // Tip positioned exactly at surface
                };
        }
    }

    /**
     * Calculate arrow mesh position given surface point and arrow properties
     * @param surfacePoint - Point on the node surface where arrow should be positioned
     * @param direction - Direction vector from surface to arrow
     * @param arrowLength - Length of the arrow in world units
     * @param geometry - Arrow geometry configuration
     * @returns Calculated position for the arrow mesh
     */
    static calculateArrowPosition(
        surfacePoint: Vector3,
        direction: Vector3,
        arrowLength: number,
        geometry: ArrowGeometry,
    ): Vector3 {
        return EdgeMesh.arrowPositionToRef(surfacePoint, direction, arrowLength, geometry, new Vector3());
    }

    /**
     * {@link calculateArrowPosition} into a vector the caller holds, for a placement made every frame.
     * @param surfacePoint - Point on the node surface where the arrow should touch
     * @param direction - Direction vector from surface outward
     * @param arrowLength - Length of the arrow in world units
     * @param geometry - Arrow geometry configuration
     * @param out - Receives the position.
     * @returns `out`.
     */
    static arrowPositionToRef(
        surfacePoint: Vector3,
        direction: Vector3,
        arrowLength: number,
        geometry: ArrowGeometry,
        out: Vector3,
    ): Vector3 {
        const scaleFactor = geometry.scaleFactor ?? 1;
        // Center-based: position center back by radius so front edge touches surface; tip-based: a custom offset
        const back =
            geometry.positioningMode === "center"
                ? (arrowLength * scaleFactor) / 2
                : arrowLength * geometry.positionOffset;
        return out.set(
            surfacePoint.x - direction.x * back,
            surfacePoint.y - direction.y * back,
            surfacePoint.z - direction.z * back,
        );
    }

    /**
     * Calculate where the line should end given arrow properties
     * @param surfacePoint - Point on the node surface
     * @param direction - Direction vector from surface outward
     * @param arrowLength - Length of the arrow in world units
     * @param geometry - Arrow geometry configuration
     * @returns Calculated endpoint for the line segment
     */
    static calculateLineEndpoint(
        surfacePoint: Vector3,
        direction: Vector3,
        arrowLength: number,
        geometry: ArrowGeometry,
    ): Vector3 {
        return surfacePoint.subtract(direction.scale(this.lineStopOf(arrowLength, geometry)));
    }

    /**
     * How far before the surface point a line stops for an arrow head ({@link EdgeMesh.calculateLineEndpoint}).
     * @param arrowLength - The arrow's length.
     * @param geometry - The arrow's geometry.
     * @returns The distance.
     */
    static lineStopOf(arrowLength: number, geometry: ArrowGeometry): number {
        // Line gap equals actual arrow size (base size × scale factor)
        return arrowLength * (geometry.scaleFactor ?? 1) * (geometry.lineStop ?? 1);
    }

    /**
     * Transforms an edge mesh to span between two points.
     *
     * Positions the mesh at the midpoint between source and destination,
     * orients it to look at the destination, and scales it to match the
     * distance between the two points.
     *
     * Note: This method is used for straight-line edges only.
     * Bezier curves have their geometry baked in world coordinates.
     * @param mesh - The edge mesh to transform
     * @param srcPoint - The source point (start of edge)
     * @param dstPoint - The destination point (end of edge)
     */
    static transformMesh(mesh: AbstractMesh, srcPoint: Vector3, dstPoint: Vector3): void {
        const delta = dstPoint.subtract(srcPoint);
        const midPoint = new Vector3(srcPoint.x + delta.x / 2, srcPoint.y + delta.y / 2, srcPoint.z + delta.z / 2);
        const length = delta.length();

        mesh.position = midPoint;
        mesh.lookAt(dstPoint);
        mesh.scaling.z = length;
    }

    /**
     * Generate Bezier curve points between two positions
     * @param srcPoint - Start point of the curve
     * @param dstPoint - End point of the curve
     * @param controlPoints - Optional custom control points (default: auto-calculated)
     * @param loopRadius - A self-loop's radius, when the two points are one (default
     *     {@link EdgeMesh.SELF_LOOP_RADIUS}).
     * @returns Flat array of coordinates [x1, y1, z1, x2, y2, z2, ...]
     */
    static createBezierLine(
        srcPoint: Vector3,
        dstPoint: Vector3,
        controlPoints?: Vector3[],
        loopRadius = EdgeMesh.SELF_LOOP_RADIUS,
    ): number[] {
        // Handle self-loops (source === destination)
        if (srcPoint.equalsWithEpsilon(dstPoint, 0.01)) {
            return this.createSelfLoopCurve(srcPoint, loopRadius);
        }

        // Calculate automatic control points if not provided
        const controls = controlPoints ?? this.calculateControlPoints(srcPoint, dstPoint);

        // Determine point density based on curve length, up to a ceiling: see BEZIER_MAX_SEGMENTS.
        const estimatedLength = Vector3.Distance(srcPoint, dstPoint) * 1.5; // Curve is ~1.5x longer
        const numPoints = Math.min(
            EDGE_CONSTANTS.BEZIER_MAX_SEGMENTS,
            Math.max(10, Math.ceil(estimatedLength * EDGE_CONSTANTS.BEZIER_POINT_DENSITY)),
        );

        // The cubic Bezier's points, written as plain numbers: a vector per term per point was seven objects a point,
        // about 450 a curved edge, on every placement (issue #11330). The sums run in the same order, so the points
        // are the same to the bit.
        const [p1, p2] = controls;
        const points: number[] = [];
        for (let i = 0; i <= numPoints; i++) {
            const t = i / numPoints;
            const u = 1 - t;
            const tt = t * t;
            const uu = u * u;
            const uuu = uu * u;
            const ttt = tt * t;
            const b = 3 * uu * t;
            const c = 3 * u * tt;
            points.push(
                srcPoint.x * uuu + p1.x * b + p2.x * c + dstPoint.x * ttt,
                srcPoint.y * uuu + p1.y * b + p2.y * c + dstPoint.y * ttt,
                srcPoint.z * uuu + p1.z * b + p2.z * c + dstPoint.z * ttt,
            );
        }

        return points;
    }

    /**
     * Calculate automatic control points for natural curve
     * Creates a perpendicular offset from the midpoint for a smooth arc
     * @param src - Source point of the curve
     * @param dst - Destination point of the curve
     * @returns Tuple of two control points for the bezier curve
     */
    private static calculateControlPoints(src: Vector3, dst: Vector3): [Vector3, Vector3] {
        const direction = dst.subtract(src);
        const distance = direction.length();

        // The curve bows in the XY plane, the plane a 2D graph is drawn in, to the left of the
        // direction from source to destination: (-dy, dx), as Gephi bows its curved edges. A
        // perpendicular out of that plane (the cross product with the up vector, which is along
        // z) draws a 2D curve as a straight line seen from the front.
        let perpendicular = Vector3.Cross(new Vector3(0, 0, 1), direction);

        // A line along z has no perpendicular in the XY plane: bow it sideways instead
        if (perpendicular.length() < 1e-6 * Math.max(distance, 1e-12)) {
            perpendicular = Vector3.Cross(direction, new Vector3(0, 1, 0));
        }

        perpendicular.normalize();

        // Offset control points perpendicular to line
        const offset = distance * EDGE_CONSTANTS.BEZIER_CONTROL_POINT_OFFSET;

        const midPoint = Vector3.Lerp(src, dst, 0.5);
        const control1 = Vector3.Lerp(src, midPoint, 0.5).add(perpendicular.scale(offset));
        const control2 = Vector3.Lerp(midPoint, dst, 0.5).add(perpendicular.scale(offset));

        return [control1, control2];
    }

    /**
     * Create a self-loop curve (circular arc) when source === destination
     * @param center - Center point for the self-loop
     * @param radius - The loop's radius
     * @returns Flat array of coordinates forming a circular arc
     */
    private static createSelfLoopCurve(center: Vector3, radius: number): number[] {
        const segments = 32; // Smooth circle
        const points: number[] = [];

        for (let i = 0; i <= segments; i++) {
            const angle = (i / segments) * Math.PI * 2;
            const x = center.x + Math.cos(angle) * radius;
            const y = center.y + Math.sin(angle) * radius;
            const { z } = center;
            points.push(x, y, z);
        }

        return points;
    }
}
