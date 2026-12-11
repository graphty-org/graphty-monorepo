// Installs Mesh.prototype.thinInstanceSetBuffer and its siblings. See EdgeLineBatch.
import "@babylonjs/core/Meshes/thinInstanceMesh.js";

import { Constants } from "@babylonjs/core/Engines/constants.js";
import { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial.js";
import type { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { RenderTargetTexture } from "@babylonjs/core/Materials/Textures/renderTargetTexture.js";
import { Color4 } from "@babylonjs/core/Maths/math.color.js";
import { Matrix, Vector2 } from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { InstancedMesh } from "@babylonjs/core/Meshes/instancedMesh.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder.js";
import type { Scene } from "@babylonjs/core/scene.js";

import type { LabelPlane } from "../meshes/LabelPlane";
import { undrawnLabelPlanes } from "../meshes/RichTextLabel";
import { isRowBatch, isUnpickedRowBatch, isUnscaledRowBatch } from "../meshes/RowPullPlugin";

/**
 * @file The node ID target: what hover reads instead of picking (design/rendering/row-renderer.md 4.4).
 *
 * A render target the size of the canvas, drawn from the scene's camera with depth and no
 * antialiasing. A node batch writes row + 1 into each pixel it covers, as RGB; every other
 * pickable mesh drawn (labels, object rows, models) writes {@link OBJECT_TEXEL}, which tells the
 * reader to ask the mesh pick. Reading one pixel names the row under the pointer with no walk
 * over nodes. On WebGPU, whose reads answer frames later, the target is a float target and each
 * row's pixels also carry where the row was drawn -- its center and the radius it is picked within
 * -- so an answer says where its row stood in the frame it was read from, however far a running
 * layout has moved the row since. The target is redrawn only when a read finds it older than the
 * frame on screen,
 * and in each frame drawn while reads keep coming, so a hover that restyles its node does not
 * make the next move redraw.
 */

/** A read that landed on nothing. */
export const ID_NONE = -1;
/** A read that landed on a mesh that is not a batched row: the mesh pick answers. */
export const ID_OBJECT = -2;

/**
 * The least radius, in device pixels, a row is drawn with in the target. A row smaller than a pixel
 * may cover no pixel center at all; drawn this large, a pointer within it finds it in the pixel it is
 * in. Larger rows are drawn as they are.
 */
export const MIN_RADIUS_PX = 1.5;

/**
 * The radius, in device pixels, within which a row smaller than it keeps its own depth: half a pixel's
 * diagonal, the farthest a point can be from a pixel center, so its center pixel is always at its own
 * depth. A pointer this close to a row's center finds it unless something nearer is drawn there; out to
 * {@link MIN_RADIUS_PX}, only where nothing else is drawn at its own size. Hover reports this radius, or
 * MIN_RADIUS_PX when it found the row in that outer ring.
 */
export const HOVER_RADIUS_PX = 0.71;

/**
 * The most meshes that are not batched rows (labels, nodes drawn as objects, models) the target
 * draws. Each is a draw call of its own, and a pixel on one is answered by the mesh pick anyway, so
 * past this many the target draws nothing and every read leaves the answer to the mesh pick: a
 * pointer move then costs what it costs on the objects path, not a redraw of every such mesh.
 */
export const MAX_OBJECT_MESHES = 64;

/** The texel a non-batch mesh writes; rows go up to one less. */
const OBJECT_TEXEL = 0xffffff;

const VERTEX = `precision highp float;
attribute vec3 position;
#ifdef ROW_PULL
attribute float graphtyRow;
uniform highp sampler2D rowPosition;
#endif
#include<instancesDeclaration>
uniform mat4 viewProjection;
uniform vec2 idPixels;
uniform float shapeRadius;
#ifndef ROW_PULL
uniform vec3 shapeCenter;
#endif
varying float vId;
#ifdef ROW_PULL
// For a row drawn larger than it is: the vertex's offset from the row's center and the radius it keeps
// its own depth within, in device pixels. A radius of 0 means the row is drawn as it is.
varying vec3 vGrown;
#endif
#ifdef ID_FLOAT
// The row's center in clip space over w, and the radius it is picked within, in device pixels.
varying vec3 vPick;
#endif
void main(void) {
#ifdef ROW_PULL
    vGrown = vec3(0.0);
#endif
#ifdef ID_FLOAT
    vPick = vec3(0.0);
#endif
#include<instancesVertex>
#ifdef ROW_UNSCALED
    finalWorld = world;
#endif
    vec4 worldPos = finalWorld * vec4(position, 1.0);
#ifdef ROW_PULL
    // A row written -row - 2 is drawn from its own matrix (\`NodeBatch.own\`), as \`RowPullPlugin\` draws it:
    // only its hidden flag comes from the table, and its id is still its row's.
    bool grOwn = graphtyRow < -1.5;
    float grAt = grOwn ? -2.0 - graphtyRow : graphtyRow;
    int grRow = int(grAt + 0.5);
    vec4 grPlace = grAt < 0.0 ? vec4(0.0) : texelFetch(rowPosition, ivec2(grRow & 1023, grRow >> 10), 0);
    if (grOwn) {
        grPlace = vec4(0.0, 0.0, 0.0, grPlace.w > 0.0 ? 1.0 : 0.0);
    }
    vec3 grOrigin = world[3].xyz;
    worldPos = vec4((worldPos.xyz - grOrigin) * grPlace.w + grOrigin + mat3(world) * grPlace.xyz, worldPos.w);
    vId = grAt + 1.0;
    // A row under MIN_RADIUS_PX in radius is drawn that large around its center, so a pointer on it
    // finds it in the pixel it is in. shapeRadius is the batch's largest half-extent.
    vec3 grCenter = (finalWorld[3].xyz - grOrigin) * grPlace.w + grOrigin + mat3(world) * grPlace.xyz;
    vec4 grC = viewProjection * vec4(grCenter, 1.0);
    vec4 grX = viewProjection * vec4(grCenter + mat3(finalWorld)[0] * grPlace.w, 1.0);
    vec4 grY = viewProjection * vec4(grCenter + mat3(finalWorld)[1] * grPlace.w, 1.0);
    vec4 grV = viewProjection * worldPos;
    if (grC.w > 0.0 && grV.w > 0.0) {
        vec2 grNdc = grC.xy / grC.w;
        float grRadius = 0.5 * shapeRadius * max(length((grX.xy / grX.w - grNdc) * idPixels), length((grY.xy / grY.w - grNdc) * idPixels));
        if (grRadius > 0.0 && grRadius < MIN_RADIUS_PX) {
            grV.xy = (grNdc + (grV.xy / grV.w - grNdc) * (MIN_RADIUS_PX / grRadius)) * grV.w;
            // Never under the farthest a point can be from a pixel center: a row smaller than that could
            // cover no pixel at its own depth, and a larger node behind it would take all of them.
            vGrown = vec3(0.5 * (grV.xy / grV.w - grNdc) * idPixels, max(grRadius, HOVER_RADIUS_PX));
        }
#ifdef ID_FLOAT
        vPick = vec3(grNdc, grRadius > 0.0 ? max(grRadius, HOVER_RADIUS_PX) : 0.0);
#endif
    }
    gl_Position = grV;
#else
    vId = 0.0;
    vec4 obV = viewProjection * worldPos;
    // A mesh under MIN_RADIUS_PX in radius (a node drawn by a mesh of its own, off its batch) is drawn
    // that large too, at its own depth: a pointer on it reads it, and the mesh pick then answers, where a
    // row drawn larger behind it would take a pixel center the mesh itself misses (#9518).
    vec3 obCenter = (finalWorld * vec4(shapeCenter, 1.0)).xyz;
    vec4 obC = viewProjection * vec4(obCenter, 1.0);
    vec4 obX = viewProjection * vec4(obCenter + mat3(finalWorld)[0], 1.0);
    vec4 obY = viewProjection * vec4(obCenter + mat3(finalWorld)[1], 1.0);
    if (obC.w > 0.0 && obX.w > 0.0 && obY.w > 0.0 && obV.w > 0.0) {
        vec2 obNdc = obC.xy / obC.w;
        float obRadius = 0.5 * shapeRadius * max(length((obX.xy / obX.w - obNdc) * idPixels), length((obY.xy / obY.w - obNdc) * idPixels));
        if (obRadius > 0.0 && obRadius < MIN_RADIUS_PX) {
            obV.xy = (obNdc + (obV.xy / obV.w - obNdc) * (MIN_RADIUS_PX / obRadius)) * obV.w;
        }
    }
    gl_Position = obV;
#endif
}
`;

const FRAGMENT = `#extension GL_EXT_frag_depth : enable
precision highp float;
varying float vId;
#ifdef ROW_PULL
varying vec3 vGrown;
#endif
#ifdef ID_FLOAT
varying vec3 vPick;
#endif
void main(void) {
    // Two depth bands, each holding the whole depth range at half its precision: everything drawn at its
    // own size in the near half, and where a row is drawn only because it was grown to MIN_RADIUS_PX in
    // the far half. A pointer on a small node finds that node, not a nearer neighbor's grown disc
    // (#9377), and grown discs meet each other at their own depths, as finely ordered as the rest.
    float depthBand = 0.0;
#ifdef ROW_PULL
    depthBand = vGrown.z > 0.0 && length(vGrown.xy) > vGrown.z ? 0.5 : 0.0;
#endif
    gl_FragDepthEXT = 0.5 * gl_FragCoord.z + depthBand;
#if defined(ROW_PULL) && defined(ID_FLOAT)
    // A pixel of the grown disc picks the row out to MIN_RADIUS_PX, so that is the radius it reports.
    gl_FragColor = vec4(floor(vId + 0.5), vPick.xy, depthBand > 0.0 ? MIN_RADIUS_PX : vPick.z);
#elif defined(ROW_PULL)
    float id = floor(vId + 0.5);
    gl_FragColor = vec4(mod(id, 256.0), mod(floor(id / 256.0), 256.0), floor(id / 65536.0), 255.0) / 255.0;
#elif defined(ID_FLOAT)
    gl_FragColor = vec4(16777215.0, 0.0, 0.0, 0.0);
#else
    // A constant: interpolated, 16777215 can round to 16777216 and read as a row.
    gl_FragColor = vec4(1.0);
#endif
}
`;

/**
 * A render target that says when it really drew. Its readiness check notifies the same observers
 * a drawing does (before bind, before and after render, after unbind) while drawing nothing, so
 * no observer can tell the two apart.
 */
class IdTexture extends RenderTargetTexture {
    /** Called after each drawing, in a frame or not. */
    onDrawn: (() => void) | null = null;

    override render(useCameraPostProcess?: boolean, dumpForDebug?: boolean): void {
        // Drawn as a frame draws its targets: as intermediate rendering. Outside it -- a read
        // redrawing a stale target between frames -- the scene's effect layers (the node glow's
        // highlight layer) composite their glow into whatever is bound after each rendering
        // group, which here is this target, writing colors that name no row (#6121).
        const scene = this.getScene();
        const was = scene?._intermediateRendering ?? false;
        if (scene) {
            scene._intermediateRendering = true;
        }

        try {
            super.render(useCameraPostProcess, dumpForDebug);
        } finally {
            if (scene) {
                scene._intermediateRendering = was;
            }
        }

        this.onDrawn?.();
    }
}

/**
 * Where a row was drawn in the frame a read was answered from, in CSS pixels from the canvas's
 * top-left corner: its center, and the radius the target picks it within (at least
 * {@link HOVER_RADIUS_PX} device pixels, and {@link MIN_RADIUS_PX} when the read landed on the disc a
 * smaller row is grown to).
 */
export interface IdDrawn {
    readonly x: number;
    readonly y: number;
    readonly radius: number;
}

/** A read's answer: the texel, and where its row was drawn when the target says so. */
export interface IdPick {
    /** The row, {@link ID_NONE} or {@link ID_OBJECT}. */
    readonly texel: number;
    /** Where the row was drawn; only a float target (WebGPU) says, and only for a row. */
    readonly drawn?: IdDrawn;
}

/** What the target asks of its graph. */
export interface NodeIdHost {
    /** The texture that places each row, as the batches read it. */
    positionTexture(): RawTexture;
    /** Draw a frame soon: the target is drawn inside one. */
    requestFrame(): void;
}

/** The ID target of one scene; see the file comment. */
export class NodeIdTarget {
    /** How many times the target was drawn, and how many pixels were read from it. */
    readonly counts = { draws: 0, reads: 0 };

    private readonly target: IdTexture;
    private readonly rowMaterial: ShaderMaterial;
    /** {@link rowMaterial} for a batch that sends no matrices, its rows all unscaled. */
    private readonly unscaledRowMaterial: ShaderMaterial;
    private readonly objectMaterial: ShaderMaterial;
    /**
     * One draw of every label plane the frame leaves to the label atlas or the glyph draw (its layer mask is 0, so
     * the scene never draws it): a click's pick still hits the whole plane, margins included, so the target draws
     * the plane, not the label's drawn pixels, and a read there asks the pick a click makes (#10751).
     */
    private readonly labelPlanes: Mesh;
    private labelMatrices = new Float32Array(16);
    private readonly labelMatrix = Matrix.Identity();
    private readonly list: AbstractMesh[] = [];
    /** More than {@link MAX_OBJECT_MESHES} non-row meshes are on screen: reads leave the answer to the mesh pick. */
    private crowded = false;
    /** Whether the target is a float target whose rows also carry where they were drawn (WebGPU). */
    private readonly float: boolean;
    private readonly pixels = new Vector2();
    private readonly stops: (() => void)[] = [];
    /** The frame the target was last drawn in. */
    private drawnIn = -1;
    /** A read came since the last draw, so the next frame redraws it. */
    private inUse = false;
    /** Reads waiting for the target to be drawn. */
    private readonly waiting: (() => void)[] = [];
    private disposed = false;

    /**
     * Start the target of a scene.
     * @param scene - The scene.
     * @param host - The graph.
     */
    constructor(
        private readonly scene: Scene,
        private readonly host: NodeIdHost,
    ) {
        const engine = scene.getEngine();
        this.float = engine.isWebGPU;
        this.target = new IdTexture(
            "graphty-node-ids",
            { width: engine.getRenderWidth(), height: engine.getRenderHeight() },
            scene,
            {
                generateMipMaps: false,
                generateDepthBuffer: true,
                type: this.float ? Constants.TEXTURETYPE_FLOAT : Constants.TEXTURETYPE_UNSIGNED_BYTE,
                samplingMode: Constants.TEXTURE_NEAREST_SAMPLINGMODE,
                samples: 1,
            },
        );
        this.target.clearColor = new Color4(0, 0, 0, 0);
        this.target.refreshRate = RenderTargetTexture.REFRESHRATE_RENDER_ONCE;
        const shared = [
            ...(this.float ? ["#define ID_FLOAT"] : []),
            `#define MIN_RADIUS_PX ${MIN_RADIUS_PX.toFixed(2)}`,
        ];
        const rowDefines = ["#define ROW_PULL", `#define HOVER_RADIUS_PX ${HOVER_RADIUS_PX.toFixed(2)}`, ...shared];
        this.rowMaterial = this.material("graphty-node-id-rows", rowDefines);
        this.unscaledRowMaterial = this.material("graphty-node-id-unscaled-rows", [
            ...rowDefines,
            "#define ROW_UNSCALED",
        ]);
        this.objectMaterial = this.material("graphty-node-id-objects", shared);
        this.labelPlanes = MeshBuilder.CreatePlane("graphty-node-id-label-planes", { size: 1 }, scene);
        this.labelPlanes.isPickable = false;
        this.labelPlanes.layerMask = 0;
        this.labelPlanes.doNotSyncBoundingInfo = true;
        // The labels' rendering group, so the planes stand over the nodes as the labels are drawn.
        this.labelPlanes.renderingGroupId = 1;
        this.labelPlanes.thinInstanceSetBuffer("matrix", this.labelMatrices, 16, false);
        // What the scene chose to draw at its last evaluation: the batches and every visible mesh.
        // A hidden proxy is not among them, so the list is as long as what is on screen. Kept
        // here, because between frames the scene's own list is not.
        this.target.getCustomRenderList = () => this.list;
        this.stops.push(
            observe(scene.onAfterActiveMeshesEvaluationObservable, () => {
                const drawn = scene.getActiveMeshes();
                this.collect(drawn.data, drawn.length);
            }),
            observe(this.target.onBeforeRenderObservable, () => {
                this.placeLabelPlanes();
                const { width, height } = this.target.getSize();
                for (const material of [this.rowMaterial, this.unscaledRowMaterial]) {
                    material.setTexture("rowPosition", this.host.positionTexture());
                }

                for (const material of [this.rowMaterial, this.unscaledRowMaterial, this.objectMaterial]) {
                    material.setVector2("idPixels", this.pixels.set(width, height));
                }
            }),
            observe(scene.onBeforeRenderObservable, () => {
                this.fit();
                if (this.inUse || this.waiting.length > 0) {
                    this.target.resetRefreshCounter();
                }
            }),
            observe(scene.onAfterRenderObservable, () => {
                this.settle();
            }),
        );
        // Each mesh's own size, which a batch's source mesh was built at, and the center of a mesh drawn
        // as itself, in its own space.
        for (const material of [this.rowMaterial, this.unscaledRowMaterial, this.objectMaterial]) {
            material.onBindObservable.add((mesh) => {
                const { extendSize, center } = mesh.getRawBoundingInfo().boundingBox;
                const effect = mesh.subMeshes[0]?.effect;
                effect?.setFloat("shapeRadius", Math.max(extendSize.x, extendSize.y, extendSize.z));
                if (material === this.objectMaterial) {
                    effect?.setVector3("shapeCenter", center);
                }
            });
        }
        this.target.onDrawn = () => {
            // Babylon skips a mesh whose material has not compiled and draws the rest: such a
            // drawing does not count, and the next read draws again.
            if (this.materialsReady()) {
                this.drawnIn = scene.getFrameId();
                this.inUse = false;
                this.counts.draws++;
            }
        };
        // Not among the scene's targets until the first read (see engage).
    }

    /**
     * Join the scene's render targets, at the first read. Joined at once, the target was drawn in
     * the first frame and its three programs compiled by every `scene.isReady()` the render loop
     * asks after a change, while no pointer had read it: on a software GPU those compiles and the
     * frames drawn waiting for them cost an opening seconds (issue #11698).
     */
    private engage(): void {
        if (!this.scene.customRenderTargets.includes(this.target)) {
            this.scene.customRenderTargets.push(this.target);
            // Babylon draws a render-once target in the first frame after it joins, whatever its counter says
            // later. The read that joins it draws it itself (WebGL) or asks a frame for it (WebGPU), so that
            // drawing was a second one, inside the first hover's frame: about 90 ms of label placement at
            // 100,000 nodes that no later hover paid (issue #11925). Asking once spends it.
            this.target._shouldRender();
        }
    }

    /**
     * What is drawn at a canvas point. On WebGL the answer is now: a stale target is redrawn on
     * the spot and one pixel read back. WebGPU reads back only asynchronously, so there a stale
     * target is drawn in the next frame and the answer follows it.
     * @param x - X in CSS pixels.
     * @param y - Y in CSS pixels.
     * @returns The row, {@link ID_NONE} or {@link ID_OBJECT}, now or once read; null when the
     * target cannot answer yet, or more than {@link MAX_OBJECT_MESHES} meshes that are not rows
     * are on screen, so the caller picks.
     */
    read(x: number, y: number): number | Promise<number> | null {
        const pick = this.pick(x, y);
        if (pick === null) {
            return null;
        }

        return pick instanceof Promise ? pick.then(({ texel }) => texel) : pick.texel;
    }

    /**
     * {@link NodeIdTarget.read}, with where the row was drawn in the frame the answer was read
     * from, when the target says so (on WebGPU).
     * @param x - X in CSS pixels.
     * @param y - Y in CSS pixels.
     * @returns The answer, now or once read; null when the target cannot answer yet.
     */
    pick(x: number, y: number): IdPick | Promise<IdPick> | null {
        if (this.disposed || this.crowded) {
            return null;
        }

        this.engage();

        // A fresh target was drawn ready; only a stale one needs the walk over its meshes.
        const fresh = this.drawnIn === this.scene.getFrameId() && this.fits();
        if (!fresh && !this.ready()) {
            return null;
        }

        this.inUse = true;
        if (!this.scene.getEngine().isWebGPU) {
            if (!fresh) {
                this.fit();
                this.target.render();
            }

            return this.drawnIn === this.scene.getFrameId() ? this.pixel(x, y, true) : null;
        }

        if (fresh) {
            return this.pixel(x, y, false);
        }

        return new Promise<void>((resolve) => {
            this.waiting.push(resolve);
            this.host.requestFrame();
        }).then(() => this.pixel(x, y, false));
    }

    /** Stop drawing the target. */
    dispose(): void {
        this.disposed = true;
        for (const stop of this.stops) {
            stop();
        }

        const at = this.scene.customRenderTargets.indexOf(this.target);
        if (at >= 0) {
            this.scene.customRenderTargets.splice(at, 1);
        }

        this.target.dispose();
        this.rowMaterial.dispose();
        this.unscaledRowMaterial.dispose();
        this.objectMaterial.dispose();
        this.labelPlanes.dispose();
        this.settle(true);
    }

    /**
     * One of the two materials.
     * @param name - Its name.
     * @param defines - Its defines.
     * @returns The material.
     */
    private material(name: string, defines: string[]): ShaderMaterial {
        const rows = defines.includes("#define ROW_PULL");
        const material = new ShaderMaterial(
            name,
            this.scene,
            { vertexSource: VERTEX, fragmentSource: FRAGMENT, spectorName: name },
            {
                attributes: rows ? ["position", "graphtyRow"] : ["position"],
                uniforms: rows
                    ? ["world", "viewProjection", "idPixels", "shapeRadius"]
                    : ["world", "viewProjection", "idPixels", "shapeRadius", "shapeCenter"],
                samplers: rows ? ["rowPosition"] : [],
                defines,
            },
        );
        // A pick tests every triangle, facing the camera or not.
        material.backFaceCulling = false;
        return material;
    }

    /**
     * Give a mesh its material for the target's pass, unless it has it already. Setting it resets
     * the mesh's draw cache for the pass even when the material is the same, which disposes the
     * compiled effect a frame later through a new `onEndFrameObservable` callback; the render loop
     * reads a new frame callback as a frame somebody is waiting for, so every mesh added to the
     * scene drew two extra frames under renderPath "batched" (#9097).
     * @param mesh - The mesh.
     * @param pass - The target's render pass.
     * @param material - Its material in the target.
     */
    private static assign(mesh: AbstractMesh, pass: number, material: ShaderMaterial): void {
        if (mesh.getMaterialForRenderPass(pass) !== material) {
            mesh.setMaterialForRenderPass(pass, material);
        }
    }

    /**
     * Keep the meshes the target draws, each given its material for the target's pass.
     * @param drawn - What the scene draws.
     * @param length - How many of them.
     */
    private collect(drawn: readonly AbstractMesh[], length: number): void {
        const { list, target } = this;
        // The frame's drawing of the target came before this evaluation, from the last list: it
        // holds while the list is the same. A changed list, or a freeze evaluating outside a
        // frame, makes it stale.
        let kept = 0;
        let objects = 0;
        let same = true;
        let crowded = false;
        for (let i = 0; i < length; i++) {
            const mesh = drawn[i];
            if (isUnpickedRowBatch(mesh)) {
                // No click selects a ring round a row, so it names no row (#11214).
                continue;
            } else if (isRowBatch(mesh)) {
                NodeIdTarget.assign(mesh, target.renderPassId, this.rowMaterialFor(mesh));
            } else if (!mesh.isPickable) {
                continue;
            } else if (++objects > MAX_OBJECT_MESHES) {
                // Too many meshes of their own: draw none, and let reads go to the mesh pick.
                crowded = true;
                kept = 0;
                break;
            } else {
                const owner = mesh.isAnInstance ? (mesh as InstancedMesh).sourceMesh : mesh;
                NodeIdTarget.assign(owner, target.renderPassId, this.objectMaterial);
            }

            same &&= list[kept] === mesh;
            list[kept++] = mesh;
        }

        if (!crowded) {
            NodeIdTarget.assign(this.labelPlanes, target.renderPassId, this.objectMaterial);
            same &&= list[kept] === this.labelPlanes;
            list[kept++] = this.labelPlanes;
        }

        if (!same || kept !== list.length || crowded !== this.crowded) {
            list.length = kept;
            this.crowded = crowded;
            this.drawnIn = -1;
        }
    }

    /**
     * Put {@link labelPlanes}' instances where the planes the frame does not draw are, each the size of its plane, for
     * every one a click's pick can hit.
     */
    private placeLabelPlanes(): void {
        const planes: LabelPlane[] = [];
        for (const plane of undrawnLabelPlanes(this.scene)) {
            if (plane.isPickable && plane.isVisible && plane.isEnabled()) {
                planes.push(plane);
            }
        }

        const room = Math.max(1, planes.length);
        if (room * 16 > this.labelMatrices.length) {
            this.labelMatrices = new Float32Array(Math.max(room, this.labelMatrices.length / 8) * 16);
            this.labelPlanes.thinInstanceSetBuffer("matrix", this.labelMatrices, 16, false);
        }

        const { labelMatrices: out, labelMatrix: local } = this;
        planes.forEach((plane, i) => {
            Matrix.ScalingToRef(plane.width, plane.height, 1, local);
            local.multiplyToArray(plane.computeWorldMatrix(), out, i * 16);
        });
        if (planes.length === 0) {
            // One instance that covers nothing: a thin-instanced mesh with none draws its plane once, untransformed.
            out.fill(0, 0, 16);
        }

        this.labelPlanes.thinInstanceCount = room;
        this.labelPlanes.thinInstanceBufferUpdated("matrix");
    }

    /**
     * The material a batch is drawn with in the target.
     * @param mesh - The batch.
     * @returns The material.
     */
    private rowMaterialFor(mesh: AbstractMesh): ShaderMaterial {
        return isUnscaledRowBatch(mesh) ? this.unscaledRowMaterial : this.rowMaterial;
    }

    /**
     * Whether both materials have compiled for the meshes they draw. Until then a read would see
     * an empty target.
     * @returns True once ready.
     */
    private ready(): boolean {
        return this.target.isReadyForRendering() && this.materialsReady();
    }

    /**
     * Whether each mesh's material has compiled for it.
     * @returns True when all have.
     */
    private materialsReady(): boolean {
        // The target's own check can pass before the instanced variant of a material has compiled, and
        // a mesh drawn with an unready effect draws nothing.
        for (const mesh of this.list) {
            const batch = isRowBatch(mesh);
            const owner = mesh.isAnInstance ? (mesh as InstancedMesh).sourceMesh : (mesh as Mesh);
            const material = batch ? this.rowMaterialFor(mesh) : this.objectMaterial;
            if (!material.isReady(mesh, batch || owner.hasInstances || owner.hasThinInstances)) {
                return false;
            }
        }

        return true;
    }

    /**
     * Whether the target is the size of the canvas.
     * @returns True when it is.
     */
    private fits(): boolean {
        const engine = this.scene.getEngine();
        const { width, height } = this.target.getSize();
        return width === engine.getRenderWidth() && height === engine.getRenderHeight();
    }

    /** Make the target the size of the canvas, before a frame draws it. */
    private fit(): void {
        if (!this.fits()) {
            const engine = this.scene.getEngine();
            this.target.resize({ width: engine.getRenderWidth(), height: engine.getRenderHeight() });
            this.drawnIn = -1;
        }
    }

    /**
     * After a frame: let the reads waiting for this frame's drawing go, or ask for another frame
     * when a mesh was not ready and the target was left undrawn.
     * @param all - Let every read go, drawn or not.
     */
    private settle(all = false): void {
        if (this.waiting.length === 0) {
            return;
        }

        if (all || this.drawnIn === this.scene.getFrameId()) {
            for (const resolve of this.waiting.splice(0)) {
                resolve();
            }
        } else {
            this.host.requestFrame();
        }
    }

    /**
     * Read one pixel of the target.
     * @param x - X in CSS pixels.
     * @param y - Y in CSS pixels.
     * @param now - Read synchronously (WebGL only).
     * @returns What is drawn there.
     */
    private pixel(x: number, y: number, now: true): IdPick;
    private pixel(x: number, y: number, now: false): Promise<IdPick>;
    private pixel(x: number, y: number, now: boolean): IdPick | Promise<IdPick> {
        const engine = this.scene.getEngine();
        const scaling = engine.getHardwareScalingLevel();
        const { width, height } = this.target.getSize();
        const px = Math.floor(x / scaling);
        const row = Math.floor(y / scaling);
        const texture = this.target.getInternalTexture();
        if (this.disposed || texture === null || px < 0 || row < 0 || px >= width || row >= height) {
            const none: IdPick = { texel: ID_NONE };
            return now ? none : Promise.resolve(none);
        }

        // A render target's first row is the bottom of the picture on either engine: Babylon draws
        // into a target upside down on WebGPU (its invertY uniform) so that one samples as on WebGL.
        const py = height - 1 - row;
        this.counts.reads++;
        // Each read its own buffer: two reads in flight on WebGPU must not land in one.
        const texel = this.float ? new Float32Array(4) : new Uint8Array(4);
        if (now) {
            engine._readTexturePixelsSync(texture, 1, 1, -1, 0, texel, true, false, px, py);
            return this.decode(texel, width, height, scaling);
        }

        return engine
            ._readTexturePixels(texture, 1, 1, -1, 0, texel, true, false, px, py)
            .then(() => this.decode(texel, width, height, scaling));
    }

    /**
     * What a pixel read says.
     * @param texel - The pixel.
     * @param width - The target's width, in device pixels.
     * @param height - Its height.
     * @param scaling - Device pixels to CSS pixels.
     * @returns The row, {@link ID_NONE} or {@link ID_OBJECT}, and where a row was drawn.
     */
    private decode(texel: Uint8Array | Float32Array, width: number, height: number, scaling: number): IdPick {
        if (this.disposed) {
            return { texel: ID_NONE };
        }

        if (texel instanceof Float32Array) {
            const [id, ndcX, ndcY, radius] = texel;
            const whole = Math.round(id);
            if (whole <= 0) {
                return { texel: ID_NONE };
            }

            if (whole === OBJECT_TEXEL) {
                return { texel: ID_OBJECT };
            }

            // The center as worldToScreen places a point: x right, y down from the top-left corner.
            const drawn = {
                x: (ndcX + 1) * 0.5 * width * scaling,
                y: (1 - ndcY) * 0.5 * height * scaling,
                radius: radius * scaling,
            };
            return { texel: whole - 1, drawn };
        }

        const [r, g, b, a] = texel;
        const id = r + g * 256 + b * 65536;
        if (a === 0 || id === 0) {
            return { texel: ID_NONE };
        }

        return { texel: id === OBJECT_TEXEL ? ID_OBJECT : id - 1 };
    }
}

/**
 * Observe, and return how to stop.
 * @param observable - What to observe.
 * @param observable.add - Its add.
 * @param observable.remove - Its remove.
 * @param callback - What to run.
 * @returns The stop.
 */
function observe<T>(
    observable: { add(callback: (value: T) => void): unknown; remove(observer: never): boolean },
    callback: (value: T) => void,
): () => void {
    const observer = observable.add(callback);
    return () => {
        observable.remove(observer as never);
    };
}
