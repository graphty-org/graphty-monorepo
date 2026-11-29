import type { IShaderMaterialOptions } from "@babylonjs/core";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import { Effect } from "@babylonjs/core/Materials/effect.js";
import { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { Vector2, Vector3, Vector4 } from "@babylonjs/core/Maths/math.vector.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData.js";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder.js";
import { Scene } from "@babylonjs/core/scene.js";

import {
    CURVE_RUN_SLOT_NAMES,
    EDGE_JOIN_FRAGMENT_SHADER,
    EDGE_JOIN_VERTEX_SHADER,
    EDGE_MITER_LIMIT,
    EDGE_STATIC_ATTRIBUTES,
    JOIN_TEMPLATE_INDICES,
    JOIN_TEMPLATE_POSITIONS,
    JOIN_TEMPLATE_VERTICES,
    NEAR_TRIM_GLSL,
} from "./edgeJoinShader";
import type { EdgeAgeState } from "./FrameRoster";
import { PerSceneMaterials } from "./PerSceneMaterials";
import { MAX_PIECES } from "./pulledCurve";

/** The define a line fading by age is compiled with. */
const AGED_DEFINE = "#define EDGE_AGED";

/**
 * Add or remove what fading by age adds to a line material's options.
 * @param options - The options, changed in place.
 * @param aged - Whether the line fades by age.
 * @param blends - Whether it blends without fading by age.
 */
function agedOptions(options: IShaderMaterialOptions, aged: boolean, blends: boolean): void {
    const without = <T>(list: T[], item: T): void => {
        const at = list.indexOf(item);
        if (at !== -1) {
            list.splice(at, 1);
        }
    };
    const toggle = <T>(list: T[], item: T): void => {
        without(list, item);
        if (aged) {
            list.push(item);
        }
    };
    toggle(options.defines, AGED_DEFINE);
    toggle(options.attributes, "edgeAge");
    toggle(options.uniforms, "edgeAgeWindow");
    options.needAlphaBlending = aged || blends;
}

/** A line's fade by its length on screen, in CSS pixels; see `line.fade`. */
export interface EdgeFade {
    /** The length up to which the line does not fade. */
    readonly start: number;
    /** The length from which it draws at `opacity` times its own. */
    readonly end: number;
    /** What the fade multiplies the line's opacity by at `end`. */
    readonly opacity: number;
}

/**
 * The pattern each element shape a joined line draws in its fragment shader is, by the number the shader reads
 * (`pattern.y` in `EDGE_JOIN_FRAGMENT_SHADER`): a dash or a box is a run of the line's full width, a dot a disc, a
 * diamond and a star the shapes `PatternedLineRenderer` draws, each as wide as the line.
 */
export const JOINED_PATTERN_KINDS = { dash: 1, box: 1, dot: 2, diamond: 3, star: 4 } as const;

/** A line type a joined line draws as its own pattern, one slot per piece of its route whatever its length. */
export type JoinedPatternKind = keyof typeof JOINED_PATTERN_KINDS;

/** How a joined line mesh looks; see {@link CustomLineRenderer.createJoinedLineMesh}. */
export interface JoinedLineOptions {
    /** The line's width: screen width (the 3D line's own scale), or world units with `worldWidth`. */
    width: number;
    /** Hex color. */
    color: string;
    /** Opacity 0-1; default 1. */
    opacity?: number;
    /** Whether `width` is in world units, so the line zooms with the graph (2D, and patterns). */
    worldWidth?: boolean;
    /** The fewest screen pixels wide the line is drawn at any zoom (`line.minScreenWidth`); default 0. */
    minScreenWidth?: number;
    /**
     * The share of the line's drawn width, down its middle, left undrawn (`EDGE_HOLLOW`), 0 to 1: a
     * casing around another line drawn there. Default 0, a solid line.
     */
    hollow?: number;
    /**
     * Fade by the edge's length on screen (`line.fade`, `EDGE_FADE`), read from the whole edge's
     * length, which only a widened batch carries; so it implies `widened`.
     */
    fade?: EdgeFade | undefined;
    /** Draw without alpha blending (`line.blending` false): every fragment at full strength. */
    opaque?: boolean | undefined;
    /**
     * A patterned line: its element's length along the line (world units), its kind, count and gap; with `dashes`,
     * dashes and gaps of several lengths alternating from the line's start (world units, at most 8, an even count),
     * drawn in place of its elements every `elementLength + gap`.
     */
    pattern?: {
        kind: JoinedPatternKind;
        elementLength: number;
        count?: number | undefined;
        gap?: number | undefined;
        dashes?: readonly number[] | undefined;
    };
    /**
     * Whether its slots carry the static values a taper or a shader reads (`EDGE_WIDENED`). A
     * plain line leaves it out and draws exactly as before.
     */
    widened?: boolean;
    /**
     * A shader drawn on the line (`EDGE_SHADED`): its name, the text of its fragment stage (the
     * join fragment with the shader runtime's definitions after it) and what that declares.
     * Implies `widened`.
     *
     * The text goes to Babylon inline, never through a shader store: the module that writes it
     * loads lazily, and on a page where that gave it a second copy of Babylon, its store is not
     * the engine's, which is the one the compile reads (issue #5894).
     */
    program?: {
        readonly name: string;
        readonly fragment: string;
        readonly uniforms: readonly string[];
        readonly samplers: readonly string[];
        readonly uniformBuffers: readonly string[];
    };
    /** How it blends: straight alpha over (the default), premultiplied over, or added. */
    blend?: "combine" | "premultiplied" | "add";
    /**
     * Read each piece's ends from the row table by `gl_VertexID` (`EDGE_PULLED`, `PulledLineBatch`)
     * instead of from per-piece attributes. A plain line only: not with `widened`, a `program`,
     * a `fade` or a `pattern`.
     */
    pulled?: boolean;
    /** With `pulled`, read each piece as a point of a lone curve's cut path (`EDGE_PULLED_CURVE`). */
    pulledCurve?: boolean;
    /**
     * With `pulled` and no `pulledCurve`, draw each piece's rectangle alone (`EDGE_PULLED_LEAN`);
     * `"smooth"` also widens it by a pixel and smooths its edges in the fragment shader (`EDGE_LINE_AA`).
     */
    pulledLean?: boolean | "smooth";
    /**
     * Smooth the edges of each piece that stands alone, joined to no neighbor (a straight line), in the fragment
     * shader (`EDGE_LINE_AA`, antialias "shader"), as `pulledLean` "smooth" does; a corner's pieces stay hard. For the
     * join template (the object path's line and a curve batch), so a straight line is drawn the same in every batch.
     */
    smooth?: boolean;
    /**
     * Let a slot draw a whole curve (`EDGE_CURVE_RUN`, `EdgeLineBatch.placeCurve`): a plain 3D line only, not with
     * `widened`, a `program`, a `fade`, a `pattern`, `worldWidth` or `pulled`.
     */
    curveRun?: boolean;
}

/**
 * Set a joined line's pattern on its material: (element length, kind: 0 solid, 1 dash or box, 2 dot, 3 diamond, 4 star,
 * 5 a dash array, half the width), read by the fragment shader, with the dash array's dashes and gaps.
 * @param material - The line's material.
 * @param options - The line's look.
 */
function setPattern(material: ShaderMaterial, options: JoinedLineOptions): void {
    const { pattern } = options;
    const dashes = pattern?.dashes;
    if (pattern === undefined) {
        material.setVector3("pattern", Vector3.Zero());
    } else {
        const kind = dashes === undefined ? JOINED_PATTERN_KINDS[pattern.kind] : 5;
        material.setVector3("pattern", new Vector3(pattern.elementLength, kind, options.width / 2));
    }
    const dash = (i: number): number => dashes?.[i] ?? 0;
    material.setVector4("dashA", new Vector4(dash(0), dash(1), dash(2), dash(3)));
    material.setVector4("dashB", new Vector4(dash(4), dash(5), dash(6), dash(7)));
    if (options.pulled === true && options.pulledCurve !== true) {
        // the spacing rule a pulled piece's shader runs for its own length (`patternSpacing`): element length, count
        // and gap (-1 for none), and 1 for a pattern
        material.setVector4(
            "pulledPattern",
            pattern === undefined
                ? new Vector4(0, -1, -1, 0)
                : new Vector4(pattern.elementLength, pattern.count ?? -1, pattern.gap ?? -1, 1),
        );
    }
}

/**
 * The lean program's defines for a straight pulled line: none, or the lean rectangle (also for `"smooth"`, whose
 * smoothing is {@link smoothDefines}).
 * @param options - The line's options.
 * @returns The defines.
 */
function leanDefines(options: JoinedLineOptions): string[] {
    return options.pulledLean === false || options.pulledLean === undefined ? [] : ["#define EDGE_PULLED_LEAN"];
}

/**
 * The defines that smooth a lone piece's edges in the fragment shader (`EDGE_LINE_AA`): for the lean program's
 * `"smooth"`, and for the join template's `smooth`. A 3D line (its width not in world units) also drops the
 * outer half of its smoothed fringe and its near-invisible fragments (`EDGE_LINE_AA_CUT`), which would write depth
 * and cut a hole in a farther line it crosses; the 2D view has no such hole and keeps the whole fringe.
 * @param options - The line's options.
 * @returns The defines.
 */
function smoothDefines(options: JoinedLineOptions): string[] {
    const lean = options.pulled === true && options.pulledCurve !== true && options.pulledLean === "smooth";
    if (!lean && options.smooth !== true) {
        return [];
    }

    return ["#define EDGE_LINE_AA", ...(options.worldWidth === true ? [] : ["#define EDGE_LINE_AA_CUT"])];
}

/**
 * The defines the join shader is compiled with for one look.
 * @param options - The look.
 * @param widened - Whether its batch is widened.
 * @returns The defines.
 */
function joinedLineDefines(options: JoinedLineOptions, widened: boolean): string[] {
    return [
        ...(options.worldWidth === true ? ["#define WORLD_WIDTH"] : []),
        ...(widened ? ["#define EDGE_WIDENED"] : []),
        ...(options.program === undefined ? [] : ["#define EDGE_SHADED"]),
        ...(options.fade === undefined ? [] : ["#define EDGE_FADE"]),
        ...(options.opaque === true ? ["#define EDGE_OPAQUE"] : []),
        ...((options.hollow ?? 0) > 0 ? ["#define EDGE_HOLLOW"] : []),
        ...(options.pulled === true ? ["#define EDGE_PULLED"] : []),
        ...(options.pulled === true && options.pulledCurve === true ? ["#define EDGE_PULLED_CURVE"] : []),
        ...(options.pulled === true && options.pulledCurve !== true ? leanDefines(options) : []),
        ...smoothDefines(options),
        ...(drawsSlotColor(options, widened) ? ["#define EDGE_SLOT_COLOR"] : []),
        ...(options.curveRun === true ? ["#define EDGE_CURVE_RUN"] : []),
    ];
}

/**
 * What a joined line's mesh says about how its batch draws it (`EdgeLineMeta`).
 * @param options - The look.
 * @param widened - Whether its batch is widened.
 * @param color - The look's color.
 * @returns The metadata.
 */
function joinedLineMeta(options: JoinedLineOptions, widened: boolean, color: Color3): Record<string, unknown> {
    const { pattern } = options;
    const opaque = options.opaque === true;
    return {
        joinedLine: true,
        pattern: pattern
            ? {
                  kind: pattern.kind,
                  elementLength: pattern.elementLength,
                  count: pattern.count,
                  gap: pattern.gap,
                  dashes: pattern.dashes,
              }
            : undefined,
        ...(widened ? { widened: true } : {}),
        ...(opaque ? { opaque: true } : {}),
        // What a new slot is drawn in until its edge writes its own (`EdgeLineBatch.setColor`).
        ...(drawsSlotColor(options, widened)
            ? { color: [color.r, color.g, color.b, opaque ? 1 : (options.opacity ?? 1)] as const }
            : {}),
        ...(options.curveRun === true ? { curveRun: true } : {}),
    };
}

/**
 * Whether a look's batch reads each piece's color and opacity from its slot (`edgeJoinShader`'s
 * `EDGE_SLOT_COLOR`) rather than from the material: every joined line but a widened or pulled one.
 * @param options - The look.
 * @param widened - Whether its batch is widened.
 * @returns True when the color is per slot.
 */
function drawsSlotColor(options: JoinedLineOptions, widened: boolean): boolean {
    return !widened && options.pulled !== true;
}

/**
 * The attributes the join shader reads for one look. A straight pulled line reads none: `gl_VertexID`
 * names its piece and corner.
 * @param options - The look.
 * @param widened - Whether its batch is widened.
 * @returns The attribute names.
 */
function joinedLineAttributes(options: JoinedLineOptions, widened: boolean): string[] {
    if (options.pulled === true) {
        // a curve batch draws the template indexed and reads its vertex (`EDGE_PULLED_CURVE`)
        return options.pulledCurve === true ? ["position", "curvePiece"] : [];
    }

    return [
        "position",
        ...(options.curveRun === true
            ? ["curvePiece", ...CURVE_RUN_SLOT_NAMES]
            : ["pPrev2", "pPrev", "pA", "pB", "pNext", "pNext2", "run"]),
        "edgeHidden",
        ...(drawsSlotColor(options, widened) ? ["edgeColor"] : []),
        ...(widened ? ["runTotal", ...EDGE_STATIC_ATTRIBUTES] : []),
    ];
}

/**
 * The textures the join shader itself reads for one look: a pulled line's row and edge tables.
 * @param options - The look.
 * @returns The sampler names.
 */
function joinedLineSamplers(options: JoinedLineOptions): string[] {
    if (options.pulled !== true) {
        return [];
    }

    const tables = ["rowPosition", "edgeRows", "edgeHidden", "edgeOrder"];
    // a straight piece stops at a translucent row's outline (`PULLED_TRIM_GLSL`); both read whether a hidden row has a
    // place (`ROW_END_GLSL`)
    return options.pulledCurve === true
        ? [...tables, "edgeRoutes", "edgeSlots", "rowExtent"]
        : [...tables, "rowExtent", "rowOutline", "edgeEnds"];
}

interface LineGeometry {
    positions: number[]; // Vertex positions (center line)
    directions: number[]; // Tangent directions
    sides: number[]; // -1 or +1 for perpendicular offset
    distances: number[]; // Cumulative distance for patterns
    uvs: number[]; // UV coordinates
    indices: number[]; // Triangle indices
    segmentStarts: number[]; // Segment start positions (for consistent perpendicular calculation)
    segmentEnds: number[]; // Segment end positions (for consistent perpendicular calculation)
}

/** The per-vertex arrays addVertexPair appends to: every LineGeometry array but the indices. */
type VertexPairBuffers = Omit<LineGeometry, "indices">;

interface CustomLineOptions {
    points: Vector3[]; // Path points
    width: number; // Line width in pixels
    color: string; // Line color (hex)
    opacity?: number; // Opacity 0-1
    enableInstancing?: boolean; // Enable instancing support (required for mesh caching)
    // NOTE: Patterns are handled by PatternedLineMesh, not CustomLineRenderer
    // CustomLineRenderer only renders solid lines
}

/**
 * Custom line rendering system
 *
 * Replaces GreasedLine with a custom quad-strip mesh approach that gives
 * complete control over rendering, patterns, and arrowhead integration.
 *
 * Architecture:
 * - Geometry: Quad strip along path (2 triangles per segment)
 * - Vertex Shader: Screen-space width expansion
 * - Fragment Shader: Pattern rendering (dash, dot, etc.)
 *
 * Performance:
 * - Supports thousands of edges via mesh instancing
 * - Cached geometry for static edges
 * - LOD support for distant edges
 */
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- Utility class with static state for shader registration
export class CustomLineRenderer {
    private static shadersRegistered = false;

    /** The line materials that write the age uniform as they bind. */
    private static readonly ageBound = new WeakSet<ShaderMaterial>();

    /**
     * Every line material, grouped by scene, each scene's group given that scene's render size
     * once per frame. See {@link PerSceneMaterials} for the defect (issue #45).
     */
    private static readonly resolutionTracked = new PerSceneMaterials((scene, materials) => {
        const engine = scene.getEngine();
        // In CSS pixels, so a line keeps its width in CSS pixels at any `pixelRatio`, and over
        // the capture's pixel scale, so a capture drawn larger than the canvas keeps it too.
        const css = engine.getHardwareScalingLevel();
        const scale = CustomLineRenderer.pixelScales.get(scene) ?? 1;
        const resolution = new Vector2(
            (engine.getRenderWidth() * css) / scale,
            (engine.getRenderHeight() * css) / scale,
        );
        for (const material of materials) {
            material.setVector2("resolution", resolution);
        }
    });

    /** Output pixels per canvas pixel, for a scene drawn larger than its canvas (a capture). */
    private static readonly pixelScales = new WeakMap<Scene, number>();

    /**
     * Draw a scene's lines as wide, relative to the picture, as on its canvas while it is drawn
     * at another size: a line width is in pixels, so a 4x capture would otherwise draw every line
     * a quarter as thick.
     * @param scene - The scene being drawn larger.
     * @param scale - Output pixels per canvas pixel; 1 puts it back.
     */
    static setPixelScale(scene: Scene, scale: number): void {
        if (scale === 1) {
            this.pixelScales.delete(scene);
        } else {
            this.pixelScales.set(scene, scale);
        }
    }

    /**
     * Number of line materials receiving per-frame resolution updates.
     * @param scene - Count only this scene's materials; omit for every scene
     * @returns Count of tracked materials
     */
    static getActiveMaterialCount(scene?: Scene): number {
        return this.resolutionTracked.count(scene);
    }

    /**
     * Register custom line shaders
     */
    static registerShaders(): void {
        if (this.shadersRegistered) {
            return;
        }

        const moduleShaderStore = Effect.ShadersStore;

        // Vertex Shader: Screen-space width expansion. Supports instancing (Babylon.js mesh caching
        // needs it), and both vertices of a segment take their perpendicular from
        // segmentStart/segmentEnd, so the two ends of the quad agree.
        const vertexShaderCode = `
precision highp float;

// Attributes
attribute vec3 position;      // Actual vertex position (start or end of segment)
attribute vec3 direction;     // Segment direction vector (full length from start to end)
attribute float side;         // -1 or +1 for left/right
attribute float lineDistance; // Distance along line (for patterns)
attribute vec2 uv;
attribute vec3 segmentStart;  // Segment start position (for consistent perpendicular)
attribute vec3 segmentEnd;    // Segment end position (for consistent perpendicular)

// Uniforms (world matrix provided by instancesDeclaration include)
uniform mat4 viewProjection;
uniform mat4 projection;
uniform vec2 resolution;
uniform float width;

// Varyings
varying vec2 vUV;
varying float vDistance;
varying float vWorldSpaceLineWidth;  // World-space line width for circular dots
varying float vCoverage;  // How much of the one pixel a sub-pixel line is widened to it covers

// Instance support - BabylonJS include provides finalWorld matrix
#include<instancesDeclaration>
${NEAR_TRIM_GLSL}

void main() {
    // Compute finalWorld matrix (handles both instanced and non-instanced meshes)
    #include<instancesVertex>

    // Transform vertex to clip space using finalWorld (supports instancing)
    vec4 vertexClip = viewProjection * finalWorld * vec4(position, 1.0);

    // Screen-space direction from the segment's start and end, so both vertices of the segment
    // use the same perpendicular
    vec4 segmentStartClip = viewProjection * finalWorld * vec4(segmentStart, 1.0);
    vec4 segmentEndClip = viewProjection * finalWorld * vec4(segmentEnd, 1.0);

    // An end behind the camera is trimmed to the near plane first, so it is never divided by a w
    // of 0 or less (issue #7126); a segment wholly behind the camera draws nothing.
    if (nearBehind(segmentStartClip) && nearBehind(segmentEndClip)) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        return;
    }
    vec4 startTrimmed = nearTrim(segmentStartClip, segmentEndClip);
    vec4 endTrimmed = nearTrim(segmentEndClip, segmentStartClip);
    vertexClip = position == segmentStart ? startTrimmed : endTrimmed;
    segmentStartClip = startTrimmed;
    segmentEndClip = endTrimmed;

    // Calculate line direction in screen space (after perspective divide)
    vec2 startScreen = segmentStartClip.xy / segmentStartClip.w;
    vec2 endScreen = segmentEndClip.xy / segmentEndClip.w;
    // The direction in PIXELS, not NDC. NDC x and y have different pixel scales on any
    // non-square canvas, so a perpendicular taken in NDC is not perpendicular on screen and a
    // diagonal line draws thinner than an axis-aligned one of the same width.
    vec2 screenDirPx = (endScreen - startScreen) * resolution * 0.5;
    float screenDirLength = length(screenDirPx);

    // Safety check: a segment that is (near) a point on screen has no direction to normalise.
    // The threshold is tiny so bezier curves with many short segments still get their width.
    vec2 perpendicular;
    if (screenDirLength < 0.0005) {
        // Fallback: line is degenerate in screen space, collapse to a point (zero width)
        perpendicular = vec2(0.0, 0.0);
    } else {
        vec2 screenDir = screenDirPx / screenDirLength; // Safe normalize
        // Perpendicular in pixel space (rotate 90 degrees)
        perpendicular = vec2(-screenDir.y, screenDir.x);
    }

    // A LINE THINNER THAN ONE PIXEL IS DRAWN ONE PIXEL WIDE AND FAINTER, the way a canvas or SVG
    // renderer draws a hairline: its stroke covers a fraction of each pixel it crosses, and
    // antialiasing paints that fraction. Rasterized at its own width, a sub-pixel triangle covers
    // a pixel centre only here and there, and the line breaks into dots. The line's width on
    // screen is 'width / 2' pixels over the clip w (see the offset below); under one pixel, the
    // offset grows to one pixel and the fragment's alpha takes the fraction it stands for. A
    // line of one pixel or more is untouched, and a width of 0 still draws nothing.
    float drawnPx = width * 0.5 / vertexClip.w;
    bool subPixel = drawnPx > 0.0 && drawnPx < 1.0;
    float grow = subPixel ? 1.0 / drawnPx : 1.0;
    vCoverage = subPixel ? drawnPx : 1.0;

    // Calculate offset in screen space
    // Half-width because we offset in both directions
    vec2 offset = perpendicular * width * 0.5 * side * grow;

    // Apply screen-space sizing with perspective tapering
    // The offset is not multiplied by vertexClip.w, so the GPU's perspective divide (/= w)
    // makes distant lines thinner (perspective tapering)
    // Divide by resolution to convert from pixels to NDC (-1 to +1)
    offset /= resolution;

    // Apply offset in clip space
    gl_Position = vertexClip;
    gl_Position.xy += offset;

    // World-space line width for patterns: the width in pixels (the pixel length of a
    // 'width / resolution' NDC offset, which is width / 2) over the segment's length in pixels,
    // times the segment's length in world units. Both lengths are in pixels, so the ratio does
    // not depend on the canvas's aspect ratio.
    float screenSpaceDist = length(perpendicular) * width * 0.5;
    float worldSegmentLength = length(segmentEnd - segmentStart);
    float worldPerScreen = (screenDirLength > 0.5)
        ? worldSegmentLength / screenDirLength
        : 0.0;

    vWorldSpaceLineWidth = screenSpaceDist * worldPerScreen;

    // Pass to fragment shader
    vUV = uv;
    vDistance = lineDistance;
}
`;
        moduleShaderStore.customLineVertexShader = vertexShaderCode;

        // Fragment Shader: Pattern rendering
        // Seven pattern types:
        // 0=solid, 1=dash, 2=dash-dot, 3=equal-dash, 4=sinewave, 5=zigzag, 6=dots
        const fragmentShaderCode = `
precision highp float;

// Varyings
varying vec2 vUV;
varying float vDistance;
varying float vWorldSpaceLineWidth;  // World-space line width for patterns
varying float vCoverage;

// Uniforms
uniform vec3 color;
uniform float opacity;

void main() {
    // NOTE: All patterns (dash, dot, sinewave, zigzag, etc.) are handled by PatternedLineMesh.
    // CustomLineRenderer only renders solid lines.

    // Simple solid line rendering
    gl_FragColor = vec4(color, opacity * vCoverage);
}
`;
        moduleShaderStore.customLineFragmentShader = fragmentShaderCode;

        // Point Sprite Vertex Shader for circular dots
        const circularDotVertexShaderCode = `
precision highp float;

// Attributes
attribute vec3 position;

// Uniforms (world matrix provided by instancesDeclaration include)
uniform mat4 viewProjection;
uniform float pointSize;  // Size of points in pixels

void main(void) {
    vec4 worldPos = world * vec4(position, 1.0);
    gl_Position = viewProjection * worldPos;
    gl_PointSize = pointSize;
}
`;
        moduleShaderStore.circularDotVertexShader = circularDotVertexShaderCode;

        // Point Sprite Fragment Shader with perfect circles
        const circularDotFragmentShaderCode = `
precision highp float;

// Uniforms
uniform vec3 color;
uniform float opacity;

void main(void) {
    // gl_PointCoord gives position within point square (0,0 to 1,1)
    // Center is at (0.5, 0.5)
    vec2 coord = gl_PointCoord - vec2(0.5, 0.5);
    float dist = length(coord);

    // Discard fragments outside circle (radius 0.5)
    if (dist > 0.5) {
        discard;
    }

    // Optional: smooth edges for anti-aliasing
    float alpha = 1.0 - smoothstep(0.45, 0.5, dist);

    gl_FragColor = vec4(color, opacity * alpha);
}
`;
        moduleShaderStore.circularDotFragmentShader = circularDotFragmentShaderCode;

        moduleShaderStore.edgeJoinVertexShader = EDGE_JOIN_VERTEX_SHADER;
        moduleShaderStore.edgeJoinFragmentShader = EDGE_JOIN_FRAGMENT_SHADER;

        this.shadersRegistered = true;
    }

    /**
     * The mesh a batch of joined lines is drawn from: one instance per straight piece, joined to
     * its neighbors at every corner by `edgeJoinShader`. `EdgeLineBatch` supplies the instances.
     * A piece with no neighbors is the same rectangle the line renderer always drew, at the same
     * width, so a straight edge looks exactly as it did.
     * @param options - Width, color, opacity, the width's unit and a dash or dot pattern.
     * @param scene - The scene it is drawn in.
     * @returns The template mesh with its material, marked `joinedLine` for `EdgeLineBatch`.
     */
    static createJoinedLineMesh(options: JoinedLineOptions, scene: Scene): Mesh {
        this.registerShaders();

        const mesh = new Mesh("joined-line", scene);
        this.applyJoinTemplate(mesh, options);

        const { program, fade } = options;
        const opaque = options.opaque === true;
        const pulledTranslucent = options.pulled === true && (options.opacity ?? 1) < 1;
        const widened = options.widened === true || program !== undefined || fade !== undefined;
        const defines = joinedLineDefines(options, widened);
        const material = new ShaderMaterial(
            "joinedLineMaterial",
            scene,
            program === undefined
                ? { vertex: "edgeJoin", fragment: "edgeJoin" }
                : { vertex: "edgeJoin", fragmentSource: program.fragment, spectorName: program.name },
            {
                attributes: joinedLineAttributes(options, widened),
                uniforms: [
                    "world",
                    "viewProjection",
                    "projection",
                    "resolution",
                    "fragmentSize",
                    "width",
                    "minWidth",
                    "miterLimit",
                    "color",
                    "opacity",
                    "pattern",
                    "dashA",
                    "dashB",
                    ...(options.pulled === true ? ["edgeOrdered"] : []),
                    ...(options.pulled === true && options.pulledCurve !== true ? ["endsPlaced", "pulledPattern"] : []),
                    ...(widened ? ["edgeReach"] : []),
                    ...(fade === undefined ? [] : ["edgeFade"]),
                    ...((options.hollow ?? 0) > 0 ? ["hollow"] : []),
                    ...(program?.uniforms ?? []),
                ],
                samplers: [...joinedLineSamplers(options), ...(program?.samplers ?? [])],
                uniformBuffers: [...(program?.uniformBuffers ?? [])],
                defines,
                // A faded line is translucent whatever its opacity: in the opaque pass it would
                // write depth, and hide what is drawn behind it after it. A pulled translucent
                // batch is too: its pieces carry their own opacity, so its mesh's visibility
                // cannot put it in the transparent pass.
                ...(opaque || !(program !== undefined || fade !== undefined || pulledTranslucent)
                    ? {}
                    : { needAlphaBlending: true }),
            },
        );
        if (widened) {
            material.setFloat("edgeReach", 1);
        }

        if (fade !== undefined) {
            material.setVector3("edgeFade", new Vector3(fade.start, fade.end, fade.opacity));
        }

        // The pixels the viewport being drawn holds, read as each draw binds -- the canvas, a
        // capture's larger target or one eye's half -- so the fragment shader can snap to the
        // pixel it draws (edgeJoinShader). Set on the effect just bound, which a ShaderMaterial
        // keeps on the submesh, not on the material, where a value would reach the shader one
        // draw late.
        material.onBindObservable.add((drawn) => {
            const engine = scene.getEngine();
            const viewport = scene.activeCamera?.viewport;
            drawn.subMeshes[0]?.effect?.setFloat2(
                "fragmentSize",
                engine.getRenderWidth() * (viewport?.width ?? 1),
                engine.getRenderHeight() * (viewport?.height ?? 1),
            );
        });

        const opacity = options.opacity ?? 1;
        const colorObj = Color3.FromHexString(options.color);
        material.setVector3("color", new Vector3(colorObj.r, colorObj.g, colorObj.b));
        material.setFloat("width", options.width);
        material.setFloat("minWidth", options.minScreenWidth ?? 0);
        material.setFloat("hollow", options.hollow ?? 0);
        material.setFloat("opacity", opacity);
        material.setFloat("miterLimit", EDGE_MITER_LIMIT);
        setPattern(material, options);
        // See create (issue #2894).
        material.blockDirtyMechanism = true;
        material.backFaceCulling = false;
        this.resolutionTracked.add(material);
        mesh.material = material;

        // A translucent line is drawn in the transparent pass, as every line renderer before this
        // one put it there; an opaque one blends in place, so a sub-pixel line's coverage shows.
        // A pulled batch's mesh is shared by every edge in it, each with its own opacity in its
        // piece (EDGE_PULLED), so the first edge's opacity must not become the whole mesh's: an
        // opacity of 0 would stop Babylon drawing the mesh at all.
        if (opacity < 1 && !opaque && options.pulled !== true) {
            mesh.visibility = opacity;
        }

        mesh.alwaysSelectAsActiveMesh = true;
        if (!opaque) {
            this.blendInPlace(mesh, options.blend);
        }

        mesh.metadata = joinedLineMeta(options, widened, colorObj);

        return mesh;
    }

    /**
     * Give a joined line's mesh the template its pieces are drawn from: one piece of the join template, indexed but for
     * a straight pulled batch (which draws unindexed, `PulledLineBatch`); a pulled curve batch's template of a piece a
     * copy (`setCurveTemplate`); and a curve run's piece number, copy 0, until a slot draws a curve.
     * @param mesh - The mesh.
     * @param options - Its look.
     */
    private static applyJoinTemplate(mesh: Mesh, options: JoinedLineOptions): void {
        const vertexData = new VertexData();
        vertexData.positions = [...JOIN_TEMPLATE_POSITIONS];
        // a straight pulled batch draws unindexed (`PulledLineBatch`); a curve batch draws the template indexed, an
        // instance a piece, as the object path's batch does
        if (options.pulled !== true || options.pulledCurve === true) {
            vertexData.indices = [...JOIN_TEMPLATE_INDICES];
        }
        vertexData.applyToMesh(mesh);
        if (options.pulled === true && options.pulledCurve === true) {
            // a pulled curve's entry draws every piece of its curve (`EDGE_PULLED_CURVE`)
            this.setCurveTemplate(mesh);
        } else if (options.curveRun === true) {
            // one piece, copy 0, until a slot draws a curve (`setCurveTemplate`)
            mesh.setVerticesData("curvePiece", new Array<number>(JOIN_TEMPLATE_VERTICES).fill(0), true, 1);
        }
    }

    /**
     * Give a curve run's mesh (`curveRun`) the template a slot draws a whole curve from: {@link MAX_PIECES} (the most pieces a curve is cut into)
     * copies of the join template, each vertex carrying its copy's number. Done when its batch's first curve is
     * placed (`EdgeLineBatch.placeCurve`); a batch of straight lines keeps the one-piece template, and a batch whose
     * last curve left goes back to it (`copies` 1, `EdgeLineBatch.flush`, #10423).
     * @param mesh - A mesh from {@link CustomLineRenderer.createJoinedLineMesh} with `curveRun`.
     * @param copies - How many copies: {@link MAX_PIECES}, or 1 for the one-piece template.
     */
    static setCurveTemplate(mesh: Mesh, copies = MAX_PIECES): void {
        const positions: number[] = [];
        const pieces: number[] = [];
        const indices: number[] = [];
        for (let k = 0; k < copies; k++) {
            positions.push(...JOIN_TEMPLATE_POSITIONS);
            for (let v = 0; v < JOIN_TEMPLATE_VERTICES; v++) {
                pieces.push(k);
            }
            for (const i of JOIN_TEMPLATE_INDICES) {
                indices.push(i + k * JOIN_TEMPLATE_VERTICES);
            }
        }

        mesh.setVerticesData("position", positions, true, 3);
        mesh.setVerticesData("curvePiece", pieces, true, 1);
        mesh.setIndices(indices);
    }

    /**
     * Switch a joined line's material to or from fading by age (`EDGE_AGED`), in place: the define,
     * the `edgeAge` attribute, the `edgeAgeWindow` uniform, and alpha blending, without which a
     * faded line writes depth in the opaque pass and hides what is drawn after it. The next draw
     * compiles the new program unless {@link CustomLineRenderer.warmAged} already has.
     * @param mesh - A mesh from {@link CustomLineRenderer.createJoinedLineMesh}.
     * @param aged - Whether it fades by age.
     * @param state - The scene's fade by age, whose window the uniform carries.
     */
    static setAged(mesh: Mesh, aged: boolean, state: EdgeAgeState): void {
        const material = mesh.material as ShaderMaterial;
        if (aged && !this.ageBound.has(material)) {
            this.ageBound.add(material);
            material.onBindObservable.add((drawn) => {
                const [from, to, fade] = state.window;
                drawn.subMeshes[0]?.effect?.setFloat3("edgeAgeWindow", from, to, fade);
            });
        }

        const blends = (mesh.metadata as { blends?: boolean } | null)?.blends;
        const before = blends ?? material.options.needAlphaBlending;
        mesh.metadata = { ...(mesh.metadata as object), blends: before };
        agedOptions(material.options, aged, before);
    }

    /**
     * Compile the program {@link CustomLineRenderer.setAged} would switch a line to, on a copy of its
     * material, so the switch draws at once: Babylon draws nothing with a material while its new
     * program compiles, and keeps a compiled program for every material that asks for it again.
     * @param mesh - The line's mesh.
     * @param aged - The look to compile.
     * @returns Settles once it compiled; rejects if it failed.
     */
    static async warmAged(mesh: Mesh, aged: boolean): Promise<void> {
        const material = mesh.material as ShaderMaterial;
        const probe = material.clone(`${material.name}-aged`);
        agedOptions(probe.options, aged, false);
        try {
            await probe.forceCompilationAsync(mesh, { useInstances: mesh.hasThinInstances });
        } finally {
            probe.dispose();
        }
    }

    /**
     * Calculate evenly-spaced dot positions along a line path
     * @param points - Path points defining the line
     * @param dotRadius - Radius of each dot in world units
     * @returns Array of Vector3 positions where dots should be placed
     */
    private static calculateDotPositions(points: Vector3[], dotRadius: number): Vector3[] {
        if (points.length < 2) {
            return [];
        }

        const dotDiameter = dotRadius * 2;
        const spacing = dotDiameter; // Gap equals diameter for even spacing
        const cycle = dotDiameter + spacing;

        // Calculate cumulative distances along path
        const distances: number[] = [0];
        for (let i = 1; i < points.length; i++) {
            const segmentLength = Vector3.Distance(points[i - 1], points[i]);
            distances.push(distances[distances.length - 1] + segmentLength);
        }
        const totalLength = distances[distances.length - 1];

        // Calculate dot positions at regular intervals
        const dotPositions: Vector3[] = [];
        const numDots = Math.floor(totalLength / cycle);

        for (let i = 0; i < numDots; i++) {
            const targetDistance = i * cycle + dotRadius; // Center of each dot

            // Find which segment this distance falls on
            let segmentIndex = 0;
            for (let j = 1; j < distances.length; j++) {
                if (targetDistance <= distances[j]) {
                    segmentIndex = j - 1;
                    break;
                }
            }

            // Interpolate position within segment
            const segmentStart = distances[segmentIndex];
            const segmentEnd = distances[segmentIndex + 1];
            const segmentLength = segmentEnd - segmentStart;
            const t = (targetDistance - segmentStart) / segmentLength;

            const pos = Vector3.Lerp(points[segmentIndex], points[segmentIndex + 1], t);
            dotPositions.push(pos);
        }

        return dotPositions;
    }

    /**
     * Create circular dot meshes for dotted line pattern
     *
     * Creates small disc meshes at calculated positions along the line.
     * This approach guarantees perfect circular appearance.
     * @param options Line configuration (uses points, color, opacity, width)
     * @param scene Babylon.js scene
     * @returns Parent mesh containing all dot disc meshes
     */
    private static _createPointsForDots(options: CustomLineOptions, scene: Scene): Mesh {
        // Calculate dot radius in world units
        const dotRadius = 0.1; // Fixed radius in world units for consistent appearance

        // Calculate dot positions along the path
        const dotPositions = this.calculateDotPositions(options.points, dotRadius);

        // Create parent mesh to hold all dots
        const parentMesh = new Mesh("circular-dots", scene);

        if (dotPositions.length === 0) {
            return parentMesh;
        }

        // Create a shared material for all dots
        const material = new StandardMaterial("dotMaterial", scene);
        const colorObj = Color3.FromHexString(options.color);
        material.diffuseColor = colorObj;
        material.emissiveColor = colorObj; // Make dots self-illuminated
        material.alpha = options.opacity ?? 1;
        material.backFaceCulling = false;

        // Create a disc mesh for each dot position
        for (const position of dotPositions) {
            const disc = MeshBuilder.CreateDisc(
                "dot",
                {
                    radius: dotRadius,
                    tessellation: 16, // Enough segments for a smooth circle
                },
                scene,
            );
            disc.position = position;
            disc.material = material;
            disc.parent = parentMesh;

            // Orient disc to face camera (billboard effect)
            disc.billboardMode = Mesh.BILLBOARDMODE_ALL;
        }

        parentMesh.alwaysSelectAsActiveMesh = true;

        return parentMesh;
    }

    /**
     * Generate line geometry from path points
     *
     * Creates a quad strip mesh:
     * - Each segment has 2 vertices on each side (4 total)
     * - Vertices share positions but have different 'side' attributes
     * - Shader expands vertices perpendicular to line direction
     * @param points Path points (minimum 2)
     * @returns Line geometry ready for mesh creation
     */
    static createLineGeometry(points: Vector3[]): LineGeometry {
        if (points.length < 2) {
            throw new Error("Line requires at least 2 points");
        }

        const positions: number[] = [];
        const directions: number[] = [];
        const sides: number[] = [];
        const distances: number[] = [];
        const uvs: number[] = [];
        const indices: number[] = [];
        const segmentStarts: number[] = [];
        const segmentEnds: number[] = [];
        const buffers: VertexPairBuffers = { positions, directions, sides, distances, uvs, segmentStarts, segmentEnds };

        let cumulativeDistance = 0;

        // Generate quad strip
        // For n points, we create n-1 segments
        // Each segment needs 4 vertices (2 at start, 2 at end)
        for (let i = 0; i < points.length - 1; i++) {
            const p0 = points[i];
            const p1 = points[i + 1];

            // Calculate segment direction (FULL vector, not normalized)
            const direction = p1.subtract(p0);
            const segmentLength = direction.length();

            // Add start vertices (at p0)
            this.addVertexPair(buffers, p0, direction, cumulativeDistance, p0, p1);

            // Add end vertices (at p1)
            cumulativeDistance += segmentLength;
            this.addVertexPair(buffers, p1, direction, cumulativeDistance, p0, p1);

            // Add indices for two triangles forming a quad
            const baseIndex = i * 4; // 4 vertices per segment
            indices.push(
                baseIndex,
                baseIndex + 1,
                baseIndex + 2, // First triangle
                baseIndex + 1,
                baseIndex + 3,
                baseIndex + 2, // Second triangle
            );
        }

        return {
            positions,
            directions,
            sides,
            distances,
            uvs,
            indices,
            segmentStarts,
            segmentEnds,
        };
    }

    /**
     * Generate sinewave geometry along a path
     *
     * Creates a smooth wave pattern by interpolating points along the path
     * and offsetting them perpendicular to the line direction.
     * @param points Path points (minimum 2)
     * @param amplitude Wave amplitude (perpendicular offset)
     * @param frequency Wave frequency (cycles per path length)
     * @returns Array of Vector3 points forming the wave
     */
    static createSinewaveGeometry(points: Vector3[], amplitude: number, frequency: number): Vector3[] {
        if (points.length < 2) {
            throw new Error("Sinewave requires at least 2 points");
        }

        const result: Vector3[] = [];
        const totalSegments = points.length - 1;

        for (let segIdx = 0; segIdx < totalSegments; segIdx++) {
            const p0 = points[segIdx];
            const p1 = points[segIdx + 1];
            const segmentDir = p1.subtract(p0);
            const segmentLength = segmentDir.length();
            const tangent = segmentDir.normalize();

            // Calculate perpendicular vector for wave oscillation
            // For 3D: use cross product with up vector, fallback to another axis if parallel
            let perpendicular: Vector3;
            const upVector = new Vector3(0, 1, 0);
            const crossWithUp = Vector3.Cross(tangent, upVector);

            if (crossWithUp.length() < 0.001) {
                // Tangent is parallel to up vector, use right vector instead
                const rightVector = new Vector3(1, 0, 0);
                perpendicular = Vector3.Cross(tangent, rightVector).normalize();
            } else {
                perpendicular = crossWithUp.normalize();
            }

            // Generate points along this segment with wave
            // Use 10 points per unit length for smooth curves
            const pointsPerSegment = Math.max(10, Math.ceil(segmentLength * 10));

            for (let i = 0; i <= pointsPerSegment; i++) {
                const t = i / pointsPerSegment;
                const basePoint = p0.add(segmentDir.scale(t));

                // Apply sine wave
                // waveT goes from 0 to 1 over the entire path
                const waveT = (segIdx + t) / totalSegments;
                const offset = Math.sin(waveT * frequency * Math.PI * 2) * amplitude;
                const finalPoint = basePoint.add(perpendicular.scale(offset));

                result.push(finalPoint);
            }
        }

        return result;
    }

    /**
     * Generate zigzag geometry along a path
     *
     * Creates an angular zigzag pattern by alternating perpendicular offsets.
     * @param points Path points (minimum 2)
     * @param amplitude Zigzag amplitude (perpendicular offset)
     * @param frequency Zigzag frequency (number of zigs/zags)
     * @returns Array of Vector3 points forming the zigzag
     */
    static createZigzagGeometry(points: Vector3[], amplitude: number, frequency: number): Vector3[] {
        if (points.length < 2) {
            throw new Error("Zigzag requires at least 2 points");
        }

        const result: Vector3[] = [];
        const totalSegments = points.length - 1;

        for (let segIdx = 0; segIdx < totalSegments; segIdx++) {
            const p0 = points[segIdx];
            const p1 = points[segIdx + 1];
            const segmentDir = p1.subtract(p0);
            const tangent = segmentDir.normalize();

            // Calculate perpendicular vector for zigzag oscillation
            let perpendicular: Vector3;
            const upVector = new Vector3(0, 1, 0);
            const crossWithUp = Vector3.Cross(tangent, upVector);

            if (crossWithUp.length() < 0.001) {
                // Tangent is parallel to up vector, use right vector instead
                const rightVector = new Vector3(1, 0, 0);
                perpendicular = Vector3.Cross(tangent, rightVector).normalize();
            } else {
                perpendicular = crossWithUp.normalize();
            }

            // Generate zigzag points
            // frequency determines number of corners
            const pointsPerSegment = Math.max(4, Math.ceil(frequency * 2));

            for (let i = 0; i <= pointsPerSegment; i++) {
                const t = i / pointsPerSegment;
                const basePoint = p0.add(segmentDir.scale(t));

                // Alternate +/- for zigzag
                const offset = i % 2 === 0 ? amplitude : -amplitude;
                const finalPoint = basePoint.add(perpendicular.scale(offset));

                result.push(finalPoint);
            }
        }

        return result;
    }

    /**
     * Add a pair of vertices (left and right of center line)
     *
     * Vertices are positioned along the segment at the specified position
     * Both vertices store segment start/end to ensure consistent perpendicular calculation
     * Shader will offset them perpendicular based on 'side' attribute
     * @param buffers - The vertex arrays to append to
     * @param actualPosition - Actual 3D position of this vertex
     * @param direction - Direction vector for this segment
     * @param distance - Cumulative distance at this position
     * @param segmentStart - Start position of the current segment
     * @param segmentEnd - End position of the current segment
     */
    private static addVertexPair(
        buffers: VertexPairBuffers,
        actualPosition: Vector3, // Actual 3D position (start or end)
        direction: Vector3,
        distance: number,
        segmentStart: Vector3, // Segment start for consistent perpendicular
        segmentEnd: Vector3, // Segment end for consistent perpendicular
    ): void {
        const { positions, directions, sides, distances, uvs, segmentStarts, segmentEnds } = buffers;
        // Left vertex (side = -1)
        positions.push(actualPosition.x, actualPosition.y, actualPosition.z);
        directions.push(direction.x, direction.y, direction.z);
        sides.push(-1);
        distances.push(distance);
        uvs.push(0, 0); // UV.y = 0 for left side
        segmentStarts.push(segmentStart.x, segmentStart.y, segmentStart.z);
        segmentEnds.push(segmentEnd.x, segmentEnd.y, segmentEnd.z);

        // Right vertex (side = +1)
        positions.push(actualPosition.x, actualPosition.y, actualPosition.z);
        directions.push(direction.x, direction.y, direction.z);
        sides.push(1);
        distances.push(distance);
        uvs.push(0, 1); // UV.y = 1 for right side (changed from 0)
        segmentStarts.push(segmentStart.x, segmentStart.y, segmentStart.z);
        segmentEnds.push(segmentEnd.x, segmentEnd.y, segmentEnd.z);
    }

    /**
     * Blend a line over what is already drawn, in whichever pass draws it.
     *
     * A sub-pixel line is drawn one pixel wide at a fraction of its opacity (the vertex shader),
     * and that fraction only shows if the fragment blends. An opaque line stays in the opaque
     * pass, where Babylon draws with blending off, so this turns blending on for this mesh's own
     * draw and off again after it. Moving the line to the transparent pass instead would reorder
     * it against labels and every other transparent mesh. A fragment of alpha 1 -- every line of
     * one pixel or more at full opacity -- blends to exactly the color it wrote before.
     * @param mesh - The line mesh.
     * @param blend - Straight alpha over (a line, a surface), premultiplied over or added (an effect).
     */
    private static blendInPlace(mesh: Mesh, blend: JoinedLineOptions["blend"] = "combine"): void {
        const engine = mesh.getScene().getEngine();
        const mode = {
            combine: Constants.ALPHA_COMBINE,
            premultiplied: Constants.ALPHA_PREMULTIPLIED,
            add: Constants.ALPHA_ONEONE,
        }[blend];
        mesh.onBeforeBindObservable.add(() => {
            engine.setAlphaMode(mode, true);
        });
        mesh.onAfterRenderObservable.add(() => {
            engine.setAlphaMode(Constants.ALPHA_DISABLE, true);
        });
    }

    /**
     * Create a custom line mesh
     * @param options - Line configuration
     * @param scene - Babylon.js scene
     * @returns Mesh with custom line shader
     */
    static create(options: CustomLineOptions, scene: Scene): Mesh {
        this.registerShaders();

        // Generate geometry from points
        // NOTE: All patterns (dash, dot, sinewave, zigzag, etc.) are handled by PatternedLineMesh
        const geometry = this.createLineGeometry(options.points);

        // Create mesh
        const mesh = new Mesh("custom-line", scene);

        // Set standard vertex data (positions, indices)
        const vertexData = new VertexData();
        vertexData.positions = geometry.positions;
        vertexData.indices = geometry.indices;
        vertexData.uvs = geometry.uvs;
        vertexData.applyToMesh(mesh);

        // Set custom attributes using numeric indices
        // These map to the attribute locations in the shader
        mesh.setVerticesData("direction", geometry.directions, false, 3);
        mesh.setVerticesData("side", geometry.sides, false, 1);
        mesh.setVerticesData("lineDistance", geometry.distances, false, 1);
        mesh.setVerticesData("segmentStart", geometry.segmentStarts, false, 3);
        mesh.setVerticesData("segmentEnd", geometry.segmentEnds, false, 3);

        // Create shader material
        // Build defines array based on instancing support
        const defines: string[] = [];
        if (options.enableInstancing) {
            defines.push("#define INSTANCES");
        }

        const shaderMaterial = new ShaderMaterial(
            "customLineMaterial",
            scene,
            {
                vertex: "customLine",
                fragment: "customLine",
            },
            {
                attributes: ["position", "direction", "side", "lineDistance", "uv", "segmentStart", "segmentEnd"],
                uniforms: [
                    "world", // Required for Babylon.js to bind the matrix, even though instancesDeclaration also declares it
                    "viewProjection",
                    "projection",
                    "resolution",
                    "width",
                    "color",
                    "opacity",
                ],
                // Enable instancing only when requested (cached edges need it, bezier curves don't)
                // Always pass array (even if empty) - Babylon.js crashes on undefined
                defines: defines,
            },
        );

        // Set color uniform
        const colorObj = Color3.FromHexString(options.color);
        shaderMaterial.setVector3("color", new Vector3(colorObj.r, colorObj.g, colorObj.b));

        // Set width uniform (in pixels)
        shaderMaterial.setFloat("width", options.width);

        // Set opacity
        shaderMaterial.setFloat("opacity", options.opacity ?? 1);

        // NOTE: All patterns are handled by PatternedLineMesh
        // CustomLineRenderer only renders solid lines

        // Register material for its own scene's resolution updates
        this.resolutionTracked.add(shaderMaterial);

        // Blocked for the material's life, as in FilledArrowRenderer.applyShader: a ShaderMaterial
        // re-derives its defines on every readiness check, and everything set on it later is a
        // uniform. Unblocked, the setter below walks every mesh in the scene, so a line in a new
        // color cost the size of the graph (issue #2894).
        shaderMaterial.blockDirtyMechanism = true;
        // Disable backface culling for double-sided rendering
        shaderMaterial.backFaceCulling = false;

        mesh.material = shaderMaterial;

        // CRITICAL: Disable frustum culling for line meshes
        // Line meshes can have incorrect bounding boxes due to screen-space expansion,
        // causing frustum culling to incorrectly hide lines that are actually on screen
        mesh.alwaysSelectAsActiveMesh = true;
        this.blendInPlace(mesh);

        return mesh;
    }

    /**
     * Create a straight line between two points (optimized common case)
     *
     * This is the most common use case for edges in graphs
     * @param src - Source point position
     * @param dst - Destination point position
     * @param width - Line width in pixels
     * @param color - Line color as hex string
     * @param scene - Babylon.js scene
     * @param opacity - Line opacity (0-1)
     * @returns Mesh representing the straight line
     */
    static createStraightLine(
        src: Vector3,
        dst: Vector3,
        width: number,
        color: string,
        scene: Scene,
        opacity?: number,
    ): Mesh {
        return this.create(
            {
                points: [src, dst],
                width,
                color,
                opacity,
            },
            scene,
        );
    }

    /**
     * Create mesh from LineGeometry
     *
     * This is used for both lines and arrows - they use the SAME shader!
     * Guarantees perfect alignment between lines and arrow heads.
     * @param geometry - LineGeometry from createLineGeometry() or arrow generators
     * @param options - Styling options (width, color, opacity)
     * @param options.width - Line width in pixels
     * @param options.color - Line color as hex string
     * @param options.opacity - Line opacity (0-1)
     * @param scene - Babylon.js scene
     * @returns Mesh with CustomLineRenderer shader material
     */
    static createFromGeometry(
        geometry: LineGeometry,
        options: { width: number; color: string; opacity?: number },
        scene: Scene,
    ): Mesh {
        this.registerShaders();

        const mesh = new Mesh("custom-line-geometry", scene);

        // Set vertex data
        const vertexData = new VertexData();
        vertexData.positions = geometry.positions;
        vertexData.indices = geometry.indices;
        vertexData.uvs = geometry.uvs;
        vertexData.applyToMesh(mesh);

        // Set custom attributes
        mesh.setVerticesData("direction", geometry.directions, false, 3);
        mesh.setVerticesData("side", geometry.sides, false, 1);
        mesh.setVerticesData("lineDistance", geometry.distances, false, 1);
        mesh.setVerticesData("segmentStart", geometry.segmentStarts, false, 3);
        mesh.setVerticesData("segmentEnd", geometry.segmentEnds, false, 3);

        // Create shader material (SAME shader used for lines!)
        const shaderMaterial = new ShaderMaterial(
            "customLineMaterial",
            scene,
            {
                vertex: "customLine",
                fragment: "customLine",
            },
            {
                attributes: ["position", "direction", "side", "lineDistance", "uv", "segmentStart", "segmentEnd"],
                uniforms: [
                    "world", // Required for Babylon.js to bind the matrix, even though instancesDeclaration also declares it
                    "viewProjection",
                    "projection",
                    "resolution",
                    "width",
                    "color",
                    "opacity",
                ],
                defines: ["#define INSTANCES"], // Enable instancing
            },
        );

        // Set uniforms
        const colorObj = Color3.FromHexString(options.color);
        shaderMaterial.setVector3("color", new Vector3(colorObj.r, colorObj.g, colorObj.b));
        shaderMaterial.setFloat("width", options.width);
        shaderMaterial.setFloat("opacity", options.opacity ?? 1);

        // Pattern uniforms (arrows are always solid)
        shaderMaterial.setFloat("pattern", 0); // 0 = solid
        shaderMaterial.setFloat("dashLength", 3); // Default (unused for solid)
        shaderMaterial.setFloat("gapLength", 2); // Default (unused for solid)

        // Register material for its own scene's resolution updates
        this.resolutionTracked.add(shaderMaterial);

        // See create (issue #2894).
        shaderMaterial.blockDirtyMechanism = true;
        shaderMaterial.backFaceCulling = false;
        mesh.material = shaderMaterial;

        // CRITICAL: Disable frustum culling for line meshes
        // Line meshes can have incorrect bounding boxes due to screen-space expansion,
        // causing frustum culling to incorrectly hide lines that are actually on screen
        mesh.alwaysSelectAsActiveMesh = true;
        this.blendInPlace(mesh);

        return mesh;
    }
}
