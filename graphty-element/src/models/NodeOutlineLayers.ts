/**
 * @file The silhouette mark of a model node: its halo, outline or glow drawn as a band around the
 * model's real outline on screen, by Babylon's selection outline layer with a band pass of its own.
 *
 * A built-in shape marks itself with a copy of its own mesh, scaled out, or a ring that faces the
 * camera. Neither works for a model: a model node is one instance per merged part, a copy of one
 * part marks only that part (a large "X" over BrainStem, a second, misaligned tree over tree.obj),
 * and a ring is a circle whatever the model's shape. The selection outline layer draws only the
 * marked nodes into a mask and runs one screen-wide edge pass, so the band hugs every part of the
 * model, is per node, follows an animated model, and costs the same for one marked node or a
 * thousand.
 *
 * One layer per scene and distinct look (color and thickness), made on first mark and disposed
 * when it marks nothing, and at most {@link MAX_LAYERS} per scene: each layer holds a screen-sized
 * target and runs its own pass, so a look past the limit (a palette over many nodes) is drawn by
 * the layer whose look is nearest. Each node carries one mark at a time. Reached only through the model
 * chunk (./chunk.ts), so a page that never draws a model never loads it.
 */

// The shaders the layer and the depth renderer it reads would otherwise import lazily: a bundler
// turns each into a separate file fetched at draw time (see src/meshes/bundledStandardShaders.ts).
import "@babylonjs/core/Shaders/selection.vertex.js";
import "@babylonjs/core/Shaders/selection.fragment.js";
import "@babylonjs/core/Shaders/glowMapMerge.vertex.js";
import "@babylonjs/core/Shaders/selectionOutline.fragment.js";
import "@babylonjs/core/Shaders/depth.vertex.js";
import "@babylonjs/core/Shaders/depth.fragment.js";
import "@babylonjs/core/ShadersWGSL/selection.vertex.js";
import "@babylonjs/core/ShadersWGSL/selection.fragment.js";
import "@babylonjs/core/ShadersWGSL/glowMapMerge.vertex.js";
import "@babylonjs/core/ShadersWGSL/selectionOutline.fragment.js";
import "@babylonjs/core/ShadersWGSL/depth.vertex.js";
import "@babylonjs/core/ShadersWGSL/depth.fragment.js";

import { ShaderStore } from "@babylonjs/core/Engines/shaderStore.js";
import { SelectionOutlineLayer } from "@babylonjs/core/Layers/selectionOutlineLayer.js";
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { VertexBuffer } from "@babylonjs/core/Meshes/buffer.js";
import { InstancedMesh } from "@babylonjs/core/Meshes/instancedMesh.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import type { Scene } from "@babylonjs/core/scene.js";

/** The band's fragment shader, by name (Babylon appends "PixelShader"). */
const BAND = "graphtyModelBand";

/** Directions sampled per ring, and the most rings (the widest band, in pixels). */
const BAND_DIRECTIONS = 12;
const BAND_MAX = 16;

// A pixel is in the band when it is outside every marked model and a marked model lies within the
// band's width of it. Babylon's own selection outline compares a pixel with ONE neighbor the
// band's width away, which draws a thin part (a tree's trunk) as a copy shifted sideways by that
// width instead of a band around it. The depth sampler is read only so both bindings stay used.
ShaderStore.ShadersStore[`${BAND}PixelShader`] =
    `uniform sampler2D maskSampler;uniform sampler2D depthSampler;varying vec2 vUV;uniform vec2 screenSize;uniform vec3 outlineColor;uniform float outlineThickness;uniform float occlusionStrength;uniform float occlusionThreshold;
void main(void) {
vec2 texel=1.0/screenSize;float hit=0.0;
for(int r=1;r<=${String(BAND_MAX)};r++){if(float(r)>outlineThickness){break;}
for(int k=0;k<${String(BAND_DIRECTIONS)};k++){float a=float(k)*${String((2 * Math.PI) / BAND_DIRECTIONS)};
if(texture2D(maskSampler,vUV+vec2(cos(a),sin(a))*float(r)*texel).r>0.0){hit=1.0;}}}
if(texture2D(maskSampler,vUV).r>0.0){hit=0.0;}
hit*=step(-1.0,texture2D(depthSampler,vUV).r);
gl_FragColor=vec4(outlineColor,hit);
}`;
ShaderStore.ShadersStoreWGSL[`${BAND}PixelShader`] =
    `var maskSamplerSampler: sampler;var maskSampler: texture_2d<f32>;var depthSamplerSampler: sampler;var depthSampler: texture_2d<f32>;varying vUV: vec2f;uniform screenSize: vec2f;uniform outlineColor: vec3f;uniform outlineThickness: f32;uniform occlusionStrength: f32;uniform occlusionThreshold: f32;
@fragment
fn main(input: FragmentInputs)->FragmentOutputs {
let texel: vec2f=1.0/uniforms.screenSize;var hit: f32=0.0;
for(var r: i32=1;r<=${String(BAND_MAX)};r++){if(f32(r)>uniforms.outlineThickness){break;}
for(var k: i32=0;k<${String(BAND_DIRECTIONS)};k++){let a: f32=f32(k)*${String((2 * Math.PI) / BAND_DIRECTIONS)};
if(textureSampleLevel(maskSampler,maskSamplerSampler,fragmentInputs.vUV+vec2f(cos(a),sin(a))*f32(r)*texel,0.0).r>0.0){hit=1.0;}}}
if(textureSampleLevel(maskSampler,maskSamplerSampler,fragmentInputs.vUV,0.0).r>0.0){hit=0.0;}
hit*=step(-1.0,textureSampleLevel(depthSampler,depthSamplerSampler,fragmentInputs.vUV,0.0).r);
fragmentOutputs.color=vec4f(uniforms.outlineColor,hit);
}`;

/** The define under which the mask pass drops every instance this layer does not mark. */
const MARKED_ONLY = "GRAPHTY_MARKED_ONLY";

// The mask pass draws a model's instances in one batch, each with its selection id, 0 for an
// unmarked node. A live frame's batch holds only the marked instances; a frame drawn from the
// frozen list of what is drawn holds every instance of the model, and an unmarked one in front
// wrote depth over the marked one, so the band moved to the part left uncovered: the same marks
// drew one band in a live frame and another in a frozen one (#10837). Under MARKED_ONLY an
// unmarked instance draws nothing into the mask, whichever list the frame drew from.
for (const [store, anchor, drop] of [
    [ShaderStore.ShadersStore, "float id=vSelectionId;", "if(id<=0.0){discard;}"],
    [ShaderStore.ShadersStoreWGSL, "var id: f32=fragmentInputs.vSelectionId;", "if(id<=0.0){discard;}"],
] as const) {
    const source = store.selectionPixelShader;
    if (!source.includes(MARKED_ONLY)) {
        store.selectionPixelShader = source.replace(anchor, `${anchor}\n#ifdef ${MARKED_ONLY}\n${drop}\n#endif\n`);
    }
}

/** Babylon's selection outline layer, its edge pass swapped for {@link BAND}'s. */
class ModelBandLayer extends SelectionOutlineLayer {
    constructor(name: string, scene: Scene) {
        super(name, scene, { mainTextureRatio: 1 });
        // Every shader the layer draws with is imported at the top of this module. Left false, the
        // layer imports them again before its first mask effect compiles, and under Babylon.js 9
        // that took a few frames in which a stable frame showed a selected model with no band.
        this._shadersLoaded = true;
        const engine = scene.getEngine();
        const shaderLanguage = this._shaderLanguage;
        const thin = this._thinEffectLayer;
        const addDefines = thin._addCustomEffectDefines.bind(thin);
        thin._addCustomEffectDefines = (defines: string[]) => {
            addDefines(defines);
            defines.push(`#define ${MARKED_ONLY}`);
        };
        this._thinEffectLayer._createMergeEffect = () =>
            engine.createEffect(
                { vertex: "glowMapMerge", fragment: BAND },
                {
                    attributes: [VertexBuffer.PositionKind],
                    uniformsNames: [
                        "screenSize",
                        "outlineColor",
                        "outlineThickness",
                        "occlusionStrength",
                        "occlusionThreshold",
                    ],
                    samplers: ["maskSampler", "depthSampler"],
                    defines: "",
                    fallbacks: null,
                    onCompiled: null,
                    onError: null,
                    shaderLanguage,
                },
                engine,
            );
    }
}

/** How a mark is drawn. */
export interface ModelMarkLook {
    /** The band's color, `#rrggbb`. */
    readonly color: string;
    /** The band's width in pixels. */
    readonly thickness: number;
}

/** The instanced attribute the layer reads to tell marked instances apart. */
const SELECTION_ID = "instanceSelectionId";

/** The most layers a scene holds; further looks share the nearest one's. */
const MAX_LAYERS = 8;

/** One layer, its look and the nodes it marks. */
interface Marked {
    readonly layer: SelectionOutlineLayer;
    readonly look: ModelMarkLook;
    readonly owners: Map<object, readonly AbstractMesh[]>;
}

/** A node's mark: the look it asked for, and the layer that draws it (the nearest when merged). */
interface NodeMark {
    readonly asked: string;
    readonly layer: string;
}

/** Each scene's layers by look, and each node's mark. */
interface SceneMarks {
    readonly layers: Map<string, Marked>;
    readonly looks: Map<object, NodeMark>;
    /** The source meshes of every instance ever marked, whose selection ids a clear takes away. */
    readonly sources: Set<Mesh>;
}

const scenes = new WeakMap<Scene, SceneMarks>();

/**
 * A look as a key.
 * @param look - The look.
 * @returns The key.
 */
function keyOf(look: ModelMarkLook): string {
    return `${look.color.toLowerCase()}|${String(look.thickness)}`;
}

/**
 * The layer whose look is nearest a look: the closest color, a pixel of thickness counting as
 * much as 16 steps of one color channel.
 * @param marks - The scene's marks; holds at least one layer.
 * @param look - The look asked for.
 * @returns The nearest layer's key.
 */
function nearestKey(marks: SceneMarks, look: ModelMarkLook): string {
    const asked = Color3.FromHexString(look.color.slice(0, 7));
    let best = "";
    let bestDistance = Infinity;
    for (const [key, marked] of marks.layers) {
        const color = Color3.FromHexString(marked.look.color.slice(0, 7));
        const distance =
            ((asked.r - color.r) * 255) ** 2 +
            ((asked.g - color.g) * 255) ** 2 +
            ((asked.b - color.b) * 255) ** 2 +
            ((look.thickness - marked.look.thickness) * 16) ** 2;
        if (distance < bestDistance) {
            best = key;
            bestDistance = distance;
        }
    }

    return best;
}

/**
 * Take a node's mark off its layer, and drop the layer when it marks nothing more.
 * @param marks - The scene's marks.
 * @param owner - The node.
 */
function unmark(marks: SceneMarks, owner: object): void {
    const key = marks.looks.get(owner)?.layer;
    if (key === undefined) {
        return;
    }

    marks.looks.delete(owner);
    const marked = marks.layers.get(key);
    if (marked === undefined) {
        return;
    }

    marked.owners.delete(owner);
    // The layer has no way to forget one mesh: it forgets all of them, and takes the rest back.
    marked.layer.clearSelection();
    if (marked.owners.size === 0) {
        marked.layer.dispose();
        marks.layers.delete(key);
    } else {
        for (const others of marked.owners.values()) {
            marked.layer.addSelection(others.filter((mesh) => !mesh.isDisposed()));
        }
    }

    // Clearing takes the selection id off each model's source mesh, which every layer's
    // instances of that model share: give it back, unmarked, for every layer (#10683).
    for (const source of marks.sources) {
        if (source.isDisposed()) {
            marks.sources.delete(source);
        } else if (source.instancedBuffers?.[SELECTION_ID] === undefined) {
            source.registerInstancedBuffer(SELECTION_ID, 1);
        }
    }
    paint(marks, undefined);
}

/**
 * Set the selection id of every instance of a marked model: nonzero for the nodes one layer
 * marks, 0 for all others. Every instance of a model is drawn in one batch into every layer's
 * mask, and the mask takes every nonzero id, so the ids are set for each layer just before it
 * draws its mask; else a node marked by one layer is ringed by every layer (#10683).
 * @param marks - The scene's marks.
 * @param marked - The layer about to draw, or undefined for none (every instance unmarked).
 */
function paint(marks: SceneMarks, marked: Marked | undefined): void {
    // ponytail: walks every instance of every marked model once per layer per frame; per-layer
    // copies of the source mesh if a scene ever marks thousands of instances.
    for (const source of marks.sources) {
        if (source.isDisposed() || source.instancedBuffers?.[SELECTION_ID] === undefined) {
            continue;
        }
        source.instancedBuffers[SELECTION_ID] = 0;
        for (const instance of source.instances) {
            instance.instancedBuffers[SELECTION_ID] = 0;
        }
    }
    let id = 1;
    for (const meshes of marked?.owners.values() ?? []) {
        for (const mesh of meshes) {
            if (mesh instanceof InstancedMesh && !mesh.isDisposed()) {
                mesh.instancedBuffers[SELECTION_ID] = id;
            }
        }
        id++;
    }
}

/**
 * Make a layer for a look, which sets its instances' ids just before it draws its mask.
 * @param scene - The scene.
 * @param marks - The scene's marks.
 * @param key - The look's key.
 * @param look - The look.
 * @returns The layer, empty.
 */
function makeLayer(scene: Scene, marks: SceneMarks, key: string, look: ModelMarkLook): Marked {
    const layer = new ModelBandLayer(`graphty-model-mark-${key}`, scene);
    layer.outlineColor = Color3.FromHexString(look.color.slice(0, 7));
    layer.outlineThickness = look.thickness;
    const marked: Marked = { layer, look, owners: new Map() };
    layer.onBeforeRenderMainTextureObservable.add(() => {
        paint(marks, marked);
    });
    marks.layers.set(key, marked);
    sortLayers(scene, marks);
    return marked;
}

/**
 * Keep the scene's mark layers in key order. Layers are composited in `scene.effectLayers` order,
 * so where two nodes' bands overlap the later layer's band is drawn on top: left in the order the
 * layers were made, the same marks drew a different overlap depending on which was made first
 * (#10733). Other effect layers keep their places.
 * @param scene - The scene.
 * @param marks - The scene's marks.
 */
function sortLayers(scene: Scene, marks: SceneMarks): void {
    const ours = new Set<unknown>([...marks.layers.values()].map((marked) => marked.layer));
    const slots: number[] = [];
    scene.effectLayers.forEach((layer, i) => {
        if (ours.has(layer)) {
            slots.push(i);
        }
    });
    const sorted = slots.map((i) => scene.effectLayers[i]).sort((a, b) => a.name.localeCompare(b.name));
    slots.forEach((slot, i) => {
        scene.effectLayers[slot] = sorted[i];
    });
}

/**
 * Mark a model node with a silhouette band, change its mark, or take it off.
 * @param scene - The node's scene.
 * @param owner - The node, as a key.
 * @param meshes - Its model's instances, every part; marked as one unit.
 * @param look - The band, or null for no mark.
 */
export function markModelNode(
    scene: Scene,
    owner: object,
    meshes: readonly AbstractMesh[],
    look: ModelMarkLook | null,
): void {
    let marks = scenes.get(scene);
    if (marks === undefined) {
        if (look === null) {
            return;
        }

        marks = { layers: new Map(), looks: new Map(), sources: new Set() };
        scenes.set(scene, marks);
    }

    const key = look === null ? undefined : keyOf(look);
    const current = marks.looks.get(owner);
    if (current !== undefined && current.asked === key) {
        const before = marks.layers.get(current.layer)?.owners.get(owner) ?? [];
        if (before.length === meshes.length && before.every((mesh, i) => mesh === meshes[i])) {
            return;
        }
    }

    unmark(marks, owner);
    if (look === null || key === undefined || meshes.length === 0) {
        return;
    }

    let layerKey = key;
    if (!marks.layers.has(layerKey) && marks.layers.size >= MAX_LAYERS) {
        layerKey = nearestKey(marks, look);
    }

    const marked = marks.layers.get(layerKey) ?? makeLayer(scene, marks, key, look);
    for (const mesh of meshes) {
        if (mesh instanceof InstancedMesh) {
            marks.sources.add(mesh.sourceMesh);
        }
    }
    marked.owners.set(owner, [...meshes]);
    marks.looks.set(owner, { asked: key, layer: layerKey });
    marked.layer.addSelection([...meshes]);
}
