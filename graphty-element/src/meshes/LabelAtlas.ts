/**
 * @file One draw for every label drawn from its own canvas (issue #10230).
 *
 * A label is a plane with its own material and texture, so 10,000 labeled nodes put 10,000 meshes
 * in Babylon's transparent pass: sorted and drawn one at a time, about 100 ms of every frame, and
 * every input waited for those frames. Here a label shrunk for its size on screen (see
 * LabelTexture) is copied into one texture array, and one thin-instanced mesh draws every such
 * label, each instance at its plane's world matrix, in the order Babylon would have drawn the
 * planes: farthest first.
 *
 * The plane stays, as the glyph draw keeps it (GlyphLabels): it places, declutters, hides and picks
 * the label, and its layer mask of 0 keeps it out of the frame. What it would have drawn is drawn
 * through a StandardMaterial set up as the label's own, so the picture is the same; only where the
 * color is read from differs: the label's region of the array, read as the label's own texture is
 * (bilinear, no mip levels, clamped to its edge).
 */

// Installs Mesh.prototype.thinInstanceSetBuffer and its siblings. See EdgeLineBatch.
import "@babylonjs/core/Meshes/thinInstanceMesh.js";
// Installs createRawTexture2DArray on the engine.
import "@babylonjs/core/Engines/Extensions/engine.rawTexture.js";

import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import type { ICanvas } from "@babylonjs/core/Engines/ICanvas.js";
import type { ThinEngine } from "@babylonjs/core/Engines/thinEngine.js";
import { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { RawTexture2DArray } from "@babylonjs/core/Materials/Textures/rawTexture2DArray.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder.js";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode.js";
import type { Observer } from "@babylonjs/core/Misc/observable.js";
import type { RenderingGroupInfo } from "@babylonjs/core/Rendering/renderingManager.js";
import type { Scene } from "@babylonjs/core/scene.js";

import { syncWorldMatrix } from "../render/syncWorldMatrix";
import { PREMULTIPLIED_ALPHA_MODE } from "./LabelBatch";
import type { LabelPlane } from "./LabelPlane";

/** The name of a scene's one label draw. */
const LABEL_ATLAS_NAME = "labelAtlas";

/** Whether a new scene draws its shrunk labels from an atlas; tests turn it off to draw the same labels on their own planes. */
export const labelAtlasEnabled = { value: true };

/** The rendering group labels are drawn in (RichTextLabel's LABEL_RENDERING_GROUP). */
const LABEL_GROUP = 1;

/**
 * Drawn before every label plane still drawn on its own (their `alphaIndex` is Babylon's default,
 * `Number.MAX_VALUE`) and after every annotation: those are the planes drawn whole, which are the
 * labels nearest the camera, so the array's labels behind them are drawn first, as before.
 */
const ATLAS_ALPHA_INDEX = 1e308;

/** Floats {@link LabelAtlas.gather} keeps a shown label: its unturned matrix (12), size (2), turn (1) and texels (5). */
const GATHERED = 20;

/** The side of one layer of the array, in texels. */
const SIDE = 2048;
/** The side of a page: a square of a layer holding the slots of one size. */
const PAGE = 512;
/** Pages in one layer. */
const PAGES_PER_LAYER = (SIDE / PAGE) ** 2;
/** The most layers the array grows to: 1 GB of texels, about what 10,000 whole label textures take. */
const MAX_LAYERS = 64;

/** A label's place in the array: a power-of-two box, so a freed one fits the next label of its size. */
interface Slot {
    readonly page: Page;
    readonly index: number;
    readonly layer: number;
    readonly x: number;
    readonly y: number;
}

/**
 * Order labels back to front, ties in the order they came in (Babylon's transparent sort, which is stable), in place.
 *
 * One number a label, sorted natively: its distance's float32 bits, reversed, above its index. A comparator over
 * 100,000 labels was most of the rest of a camera-move frame (issue #11659).
 * @param keys - Each label's distance from the camera, as its float32 bits reversed (nearer is larger).
 * @returns The same array, now the labels' indices, farthest first.
 */
function backToFront(keys: Float64Array): Float64Array {
    if (keys.length > INDEX_SPAN) {
        // ponytail: past 4 million shown labels an index no longer fits under its distance: a comparator.
        const indices = Array.from(keys, (_, i) => i);
        indices.sort((a, b) => keys[a] - keys[b] || a - b);
        keys.set(indices);
        return keys;
    }
    for (let i = 0; i < keys.length; i++) {
        keys[i] = keys[i] * INDEX_SPAN + i;
    }
    keys.sort();
    for (let i = 0; i < keys.length; i++) {
        keys[i] %= INDEX_SPAN;
    }
    return keys;
}

/** A page given to one slot size, and its free slots. */
interface Page {
    readonly layer: number;
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
    readonly free: number[];
    used: number;
}

/**
 * A label drawn from the array: its plane, the size of what it was last given and where that is. The canvas itself is
 * not kept: its pixels live only in the array, so the label can free them (LabelTexture).
 */
interface Entry {
    readonly mesh: LabelPlane;
    width: number;
    height: number;
    slot: Slot;
    /**
     * The plane's world matrix before the camera's turn: rows x, y and z of its 3x3 part, then its position. A
     * camera-facing plane's world matrix is this, turned like the camera (see {@link LabelAtlas.place}); only the turn
     * changes when the camera moves.
     */
    readonly unturned: Float64Array;
    /** What {@link Entry.unturned} was read from: null until it is read. */
    placedFrom: Placement | null;
}

/** What a camera-facing plane's world matrix, but for the camera's turn, follows: its parent's and its own place. */
interface Placement {
    parent: unknown;
    /** The parent's world matrix, and the update it was copied at. */
    readonly parentWorld: Float32Array;
    parentFlag: number;
    /** The parent's parent's {@link versionOf} when the parent's matrix was copied, or NaN. */
    grandVersion: number;
    /**
     * The plane's billboard mode, position, scaling and rotation (a quaternion's w, or NaN for Euler angles); then, for a
     * plane hung from a pivot, the pivot's position, scaling and eye line, and the camera's view it was read under.
     */
    readonly own: Float64Array;
}

/**
 * Whether what a camera-facing plane's world matrix follows, but for the camera's turn, is still what a placement
 * holds; when it is not, the placement is brought up to date.
 *
 * The parent's matrix is compared by value when its update counter moved: a label's fit to the screen computes it
 * again, forced, without moving it (RichTextLabel's `screenFit`).
 * @param mesh - The plane.
 * @param into - The placement.
 * @returns True when the plane may have moved.
 */
function readPlacement(mesh: LabelPlane, into: Placement): boolean {
    const { parent, position, scaling, rotationQuaternion: q, rotation } = mesh;
    let moved = into.parent !== parent;
    into.parent = parent;
    if (parent instanceof TransformNode) {
        moved = readParent(parent, into, moved) || moved;
    }
    const { own } = into;
    let changed = own[0] !== mesh.facing;
    own[0] = mesh.facing;
    changed = setIfChanged(own, 1, position.x) || changed;
    changed = setIfChanged(own, 2, position.y) || changed;
    changed = setIfChanged(own, 3, position.z) || changed;
    changed = setIfChanged(own, 4, scaling.x) || changed;
    changed = setIfChanged(own, 5, scaling.y) || changed;
    changed = setIfChanged(own, 6, scaling.z) || changed;
    changed = setIfChanged(own, 7, q ? q.x : rotation.x) || changed;
    changed = setIfChanged(own, 8, q ? q.y : rotation.y) || changed;
    changed = setIfChanged(own, 9, q ? q.z : rotation.z) || changed;
    changed = setIfChanged(own, 10, q ? q.w : Number.NaN) || changed;
    const { pivot } = mesh;
    if (pivot !== null) {
        // A pivot turns like the camera, and the label hangs in front of it: every camera move moves the label.
        changed = setIfChanged(own, 11, pivot.position.x) || changed;
        changed = setIfChanged(own, 12, pivot.position.y) || changed;
        changed = setIfChanged(own, 13, pivot.position.z) || changed;
        changed = setIfChanged(own, 14, pivot.scaling.x) || changed;
        changed = setIfChanged(own, 15, pivot.scaling.y) || changed;
        changed = setIfChanged(own, 16, pivot.scaling.z) || changed;
        changed = setIfChanged(own, 17, pivot.eyeLine ? 1 : 0) || changed;
        const camera = mesh.getScene().activeCamera;
        changed = setIfChanged(own, 18, camera?.getViewMatrix().updateFlag ?? Number.NaN) || changed;
    } else {
        changed = setIfChanged(own, 11, Number.NaN) || changed;
    }
    return moved || changed;
}

/**
 * Bring a placement's copy of the parent's world matrix up to date, unless it still holds.
 * @param parent - The label's parent.
 * @param into - The placement.
 * @param reparented - Whether the label was hung from another parent since the placement was read.
 * @returns True when the parent's matrix changed.
 */
function readParent(parent: TransformNode, into: Placement, reparented: boolean): boolean {
    const current = !reparented && parentCurrent(parent, into);
    if (current && parent.worldMatrixFromCache.updateFlag === into.parentFlag) {
        return false;
    }
    // As of now, not as of the last render: the node it hangs from may have been rescaled this frame. A parent computed
    // again since, with nothing of its own or its parent's moved, is read as it was computed: computed again here,
    // every label's node was, when the graph root was stale to Babylon (a pick's target computes it, forced) --
    // 100,000 of them on the first hover after a read of every node's place (issue #11925).
    const world = current ? parent.worldMatrixFromCache : syncWorldMatrix(parent);
    let changed = false;
    if (world.updateFlag !== into.parentFlag) {
        into.parentFlag = world.updateFlag;
        changed = copyIfChanged(world.m, into.parentWorld);
    }
    const { parent: grand } = parent;
    into.grandVersion = grand instanceof TransformNode ? versionOf(grand) : -1;
    return changed;
}

/** A parent's parent's world matrix as {@link parentCurrent} last read it, and a count of the times its numbers changed. */
interface Grandparent {
    flag: number;
    readonly world: Float64Array;
    version: number;
}

const grandparents = new WeakMap<TransformNode, Grandparent>();

/** {@link versionOf}'s last answer: the node, the render and its matrix's update it was given for. */
const lastVersion: { node: WeakRef<TransformNode> | null; renderId: number; flag: number; version: number } = {
    node: null,
    renderId: Number.NaN,
    flag: Number.NaN,
    version: 0,
};

/**
 * How many times a node's world matrix has changed by value since it was first asked about. Babylon counts a matrix
 * computed again to the same numbers as changed (its update flag), and the graph root is computed again, to the same
 * numbers, by any forced computation below it (a pick's target, a framing): every node under it is then stale to
 * Babylon, and reading 100,000 label parents' matrices on the next camera move computed each one again, about 80 ms
 * (issue #11667).
 * @param node - The node.
 * @returns The count.
 */
function versionOf(node: TransformNode): number {
    // Every label of a graph shares one: asked again in the same render, unmoved, it is the last answer.
    const memo = lastVersion;
    const renderId = node.getScene().getRenderId();
    if (
        memo.node?.deref() === node &&
        memo.renderId === renderId &&
        memo.flag === node.worldMatrixFromCache.updateFlag &&
        node.isSynchronized()
    ) {
        return memo.version;
    }
    let seen = grandparents.get(node);
    if (seen === undefined) {
        seen = { flag: Number.NaN, world: new Float64Array(16), version: 0 };
        grandparents.set(node, seen);
    }
    const world = syncWorldMatrix(node);
    if (world.updateFlag !== seen.flag) {
        seen.flag = world.updateFlag;
        const { m } = world;
        let changed = false;
        for (let i = 0; i < 16; i++) {
            if (seen.world[i] !== m[i]) {
                seen.world[i] = m[i];
                changed = true;
            }
        }
        if (changed) {
            seen.version++;
        }
    }
    if (memo.node?.deref() !== node) {
        memo.node = new WeakRef(node);
    }
    memo.renderId = renderId;
    memo.flag = world.updateFlag;
    memo.version = seen.version;
    return seen.version;
}

/**
 * Whether a label's parent's cached world matrix is its world matrix now, without asking Babylon to compute it:
 * nothing of its own moved since its last compute, and its own parent's world matrix holds the same numbers as when
 * the placement was read. When its update flag is also the one copied, the placement still holds.
 * @param parent - The label's parent.
 * @param into - The placement, which keeps the parent's parent's {@link versionOf} it was read under.
 * @returns True when the parent's cached matrix is current.
 */
function parentCurrent(parent: TransformNode, into: Placement): boolean {
    const { parent: grand } = parent;
    const version = grand instanceof TransformNode ? versionOf(grand) : -1;
    return (
        version === into.grandVersion &&
        !(parent as unknown as { _isDirty: boolean })._isDirty &&
        parent._isSynchronized()
    );
}

/**
 * Set one number of an array, saying whether it changed (NaN is the same as NaN).
 * @param into - The array.
 * @param at - Where.
 * @param value - The number.
 * @returns True when it differs from what was there.
 */
function setIfChanged(into: Float64Array, at: number, value: number): boolean {
    if (Object.is(into[at], value)) {
        return false;
    }
    into[at] = value;
    return true;
}

/**
 * Copy a matrix's numbers, saying whether any changed.
 * @param from - The matrix's numbers.
 * @param into - The copy.
 * @returns True when one differed.
 */
function copyIfChanged(from: ArrayLike<number>, into: Float32Array): boolean {
    let changed = false;
    for (let i = 0; i < 16; i++) {
        if (into[i] !== from[i]) {
            into[i] = from[i];
            changed = true;
        }
    }
    return changed;
}

/**
 * The span of a label's index in its back-to-front sort key, below its distance's float32 bits (at most 2^31): the key
 * stays under 2^53, a whole number a double holds exactly. See {@link LabelAtlas.update}.
 */
const INDEX_SPAN = 2 ** 22;

/**
 * The next power of two at or above a size.
 * @param size - The size, at least 1.
 * @returns The power of two.
 */
function pow2(size: number): number {
    return 2 ** Math.ceil(Math.log2(Math.max(1, size)));
}

/** Hands out slots of power-of-two sizes from pages of the layers, and takes them back. */
class Packer {
    /** Pages not given to any size. */
    private readonly spare: { layer: number; x: number; y: number }[] = [];
    /** By slot size, the pages with a free slot. */
    private readonly open = new Map<string, Set<Page>>();
    layers = 0;

    /**
     * Add layers' pages to the spare ones.
     * @param layers - The array's new number of layers.
     */
    grow(layers: number): void {
        for (let layer = this.layers; layer < layers; layer++) {
            for (let p = 0; p < PAGES_PER_LAYER; p++) {
                this.spare.push({ layer, x: (p % (SIDE / PAGE)) * PAGE, y: Math.floor(p / (SIDE / PAGE)) * PAGE });
            }
        }
        this.layers = layers;
    }

    /**
     * A slot for a canvas of this size.
     * @param width - Its width, at most a page.
     * @param height - Its height, at most a page.
     * @returns The slot, or null when every page is taken.
     */
    take(width: number, height: number): Slot | null {
        const w = pow2(width);
        const h = pow2(height);
        const key = `${w}x${h}`;
        let pages = this.open.get(key);
        if (pages === undefined) {
            pages = new Set();
            this.open.set(key, pages);
        }
        let page: Page | undefined = pages.values().next().value;
        if (page === undefined) {
            const at = this.spare.pop();
            if (at === undefined) {
                return null;
            }
            const count = (PAGE / w) * (PAGE / h);
            page = {
                ...at,
                width: w,
                height: h,
                used: 0,
                free: Array.from({ length: count }, (_, i) => count - 1 - i),
            };
            pages.add(page);
        }
        const index = page.free.pop() as number;
        page.used++;
        if (page.free.length === 0) {
            pages.delete(page);
        }
        const across = PAGE / w;
        return {
            page,
            index,
            layer: page.layer,
            x: page.x + (index % across) * w,
            y: page.y + Math.floor(index / across) * h,
        };
    }

    /**
     * Take a slot back; a page left empty goes back to the spare ones.
     * @param slot - The slot.
     */
    give(slot: Slot): void {
        const { page } = slot;
        const pages = this.open.get(`${page.width}x${page.height}`);
        page.free.push(slot.index);
        page.used--;
        if (page.used === 0) {
            pages?.delete(page);
            this.spare.push({ layer: page.layer, x: page.x, y: page.y });
        } else {
            pages?.add(page);
        }
    }
}

/**
 * Reads a label's color from its region of the array instead of from a texture of its own, as its own texture is
 * read: bilinear on its one level (Babylon's BILINEAR_SAMPLINGMODE has no mip levels), clamped to its edge.
 *
 * The four texels are fetched and blended here, with weights taken from the label's own texel coordinates, rather
 * than by the sampler from the array's: the array's coordinate adds the slot's offset, which rounds away low bits
 * of the fraction as the offset grows, and a sampler with few bits of weight (WebKit's) then blends some pixels a
 * level or two differently in one slot than in another. Which slot a label gets follows the order labels were put,
 * which varies between loads, so the same label drew differently from load to load (issue #10632).
 */
class LabelAtlasPlugin extends MaterialPluginBase {
    constructor(material: StandardMaterial) {
        super(material, "GraphtyLabelAtlas", 300, { GRAPHTY_LABEL_ATLAS: true });
        this._enable(true);
    }

    override getClassName(): string {
        return "GraphtyLabelAtlas";
    }

    override isCompatible(shaderLanguage: ShaderLanguage): boolean {
        return shaderLanguage === ShaderLanguage.GLSL;
    }

    override getAttributes(attributes: string[]): void {
        attributes.push("labelBox", "labelLayer");
    }

    override getCustomCode(shaderType: string): Record<string, string> | null {
        if (shaderType === "vertex") {
            return {
                CUSTOM_VERTEX_DEFINITIONS: `attribute vec4 labelBox;
attribute float labelLayer;
flat varying vec4 vLabelBox;
flat varying float vLabelLayer;`,
                CUSTOM_VERTEX_MAIN_BEGIN: "vLabelBox = labelBox;\nvLabelLayer = labelLayer;",
            };
        }
        return {
            "!uniform sampler2D diffuseSampler;": "uniform highp sampler2DArray diffuseSampler;",
            CUSTOM_FRAGMENT_DEFINITIONS: `flat varying vec4 vLabelBox;
flat varying float vLabelLayer;
vec4 labelAtlasSample(vec2 uv) {
    vec2 p = uv * vLabelBox.zw - 0.5;
    vec2 f = fract(p);
    ivec2 lo = ivec2(vLabelBox.xy);
    ivec2 hi = lo + ivec2(vLabelBox.zw) - 1;
    ivec2 a = lo + ivec2(floor(p));
    int layer = int(vLabelLayer);
    vec4 t00 = texelFetch(diffuseSampler, ivec3(clamp(a, lo, hi), layer), 0);
    vec4 t10 = texelFetch(diffuseSampler, ivec3(clamp(a + ivec2(1, 0), lo, hi), layer), 0);
    vec4 t01 = texelFetch(diffuseSampler, ivec3(clamp(a + ivec2(0, 1), lo, hi), layer), 0);
    vec4 t11 = texelFetch(diffuseSampler, ivec3(clamp(a + ivec2(1, 1), lo, hi), layer), 0);
    return mix(mix(t00, t10, f.x), mix(t01, t11, f.x), f.y);
}`,
            "!baseColor=TEXRD\\(diffuseSampler,vDiffuseUV\\+uvOffset\\);":
                "baseColor=labelAtlasSample(vDiffuseUV+uvOffset);",
        };
    }
}

/**
 * The WebGL 2 context of an engine that has one.
 * @param engine - The engine.
 * @returns Its context; null for WebGPU, WebGL 1 and the null engine.
 */
function webgl2Of(engine: AbstractEngine): WebGL2RenderingContext | null {
    if (engine.isWebGPU || typeof WebGL2RenderingContext === "undefined") {
        return null;
    }
    const gl = (engine as unknown as { _gl?: unknown })._gl;
    return gl instanceof WebGL2RenderingContext ? gl : null;
}

/**
 * Whether the scene's list of active meshes is frozen: Babylon then recomputes no world matrix.
 * @param scene - The scene.
 * @returns Babylon's private flag.
 */
function activeMeshesFrozen(scene: Scene): boolean {
    return (scene as unknown as { _activeMeshesFrozen: boolean })._activeMeshesFrozen;
}

/** Every label of a scene drawn from the array, in one draw. */
export class LabelAtlas {
    private static readonly perScene = new WeakMap<Scene, LabelAtlas | null>();

    private readonly mesh: Mesh;
    private readonly material: StandardMaterial;
    private texture: RawTexture2DArray | null = null;
    private readonly packer = new Packer();
    private readonly entries = new Map<LabelPlane, Entry>();
    private matrices = new Float32Array(16 * 64);
    private boxes = new Float32Array(4 * 64);
    private layers = new Float32Array(64);
    private readonly shown: Entry[] = [];
    /** Back-to-front sort keys, one per shown label; see {@link LabelAtlas.update}. */
    private keys = new Float64Array(64);
    /**
     * What each shown label's instance is written from, {@link GATHERED} floats a label in the order the labels were
     * walked; see {@link LabelAtlas.gather}.
     */
    private gathered = new Float64Array(GATHERED * 64);
    /** Reads a distance's float32 bits for its sort key. */
    private readonly bits = new Float32Array(1);
    private readonly bitsAsInt = new Uint32Array(this.bits.buffer);
    /** A node turned as each camera-facing mode turns a plane, to read this frame's turn from; never in the scene. */
    private readonly turner: TransformNode;
    /** This frame's turn of a plane facing the camera on every axis, and of one facing it about x and y (2D). */
    private readonly turnAll = new Float64Array(9);
    private readonly turnXY = new Float64Array(9);
    /** The camera and the update of its view matrix the turns were read for. */
    private turnCamera: unknown = null;
    private turnView = Number.NaN;
    /** The turn each label's {@link Entry.unturned} was read under, to undo: the frame's, when it was read. */
    private readonly undo = new Float64Array(9);
    /**
     * Whether a label was put, moved or dropped since the last frame's instances were written. While the scene's list
     * of active meshes is frozen nothing else can change them: whatever moves, hides, shows, adds or removes a mesh
     * thaws it first (UpdateManager's `settleActiveMeshFreeze`), but for a label that moves clear of a selection's
     * halo, which says so ({@link LabelAtlas.moved}).
     */
    private changed = true;
    /** Instances written since the atlas was made, for tests: a still scene writes none. */
    private written = 0;
    /** Labels copied into the array since the atlas was made, for tests. */
    private uploads = 0;
    /**
     * World matrices computed for labels since the atlas was made, for tests: a camera move computes none, since a
     * camera-facing plane's matrix is its unturned one turned like the camera.
     */
    private computed = 0;
    /** Reads the label's region of the array; see {@link LabelAtlasPlugin}. */
    private readonly plugin: LabelAtlasPlugin;
    /** Stops listening to the scene and the engine. */
    private readonly stop: () => void;

    /**
     * The scene's draw, made on first use; null where it cannot be made (WebGPU, WebGL 1, no GPU),
     * where every label keeps drawing on its own.
     * @param scene - The scene.
     * @returns Its draw, or null.
     */
    static of(scene: Scene): LabelAtlas | null {
        let atlas = LabelAtlas.perScene.get(scene);
        if (atlas === undefined) {
            const gl = webgl2Of(scene.getEngine());
            atlas = gl === null || !labelAtlasEnabled.value ? null : new LabelAtlas(scene, gl);
            LabelAtlas.perScene.set(scene, atlas);
        }
        return atlas;
    }

    /**
     * Stop drawing a label from the array; nothing when it is not drawn from it.
     * @param scene - The label's scene.
     * @param mesh - Its plane.
     */
    static remove(scene: Scene, mesh: LabelPlane): void {
        const atlas = LabelAtlas.perScene.get(scene);
        if (!atlas) {
            return;
        }
        atlas.drop(mesh);
        // The draw goes with the last label it draws, as an edge batch goes with its last edge: a cleared graph leaves
        // nothing in the scene, and the next label makes a new one.
        if (atlas.entries.size === 0) {
            atlas.dispose();
        }
    }

    /**
     * Say that a label drawn from the array moved while the list of what is drawn may be frozen (a label clearing a
     * selection's halo), so the next frame writes the instances again.
     * @param scene - The label's scene.
     */
    static moved(scene: Scene): void {
        const atlas = LabelAtlas.perScene.get(scene);
        if (atlas) {
            atlas.changed = true;
        }
    }

    /**
     * A label's world matrix but for the camera's turn, up to date: rows x, y and z of its 3x3 part, then its position.
     * Its row y's length is its plane's world scale up the screen, and the camera does not change it, so a label's size
     * on screen is read from it without computing its camera-facing world matrix (RichTextLabel's `screenFit`).
     * @param scene - The label's scene.
     * @param mesh - Its plane.
     * @returns The matrix, or null when the label is not drawn from the array.
     */
    static unturnedOf(scene: Scene, mesh: LabelPlane): Float64Array | null {
        const atlas = LabelAtlas.perScene.get(scene);
        const entry = atlas?.entries.get(mesh);
        if (!atlas || entry === undefined) {
            return null;
        }
        // Its parent's world matrix as of now, which the placement reads (readPlacement).
        atlas.place(entry);
        return entry.unturned;
    }

    /**
     * How many labels are drawn from the array, how many instances the last frame drew, how many instances have
     * been written in all, how many labels have been copied in, and how many layers deep the array is.
     * @param scene - The scene.
     * @returns The counts; zero where there is no array.
     */
    static countsOf(scene: Scene): {
        labels: number;
        drawn: number;
        written: number;
        uploads: number;
        layers: number;
        computed: number;
    } {
        const atlas = LabelAtlas.perScene.get(scene);
        return atlas
            ? {
                  labels: atlas.entries.size,
                  drawn: atlas.mesh.thinInstanceCount,
                  written: atlas.written,
                  uploads: atlas.uploads,
                  layers: atlas.packer.layers,
                  computed: atlas.computed,
              }
            : { labels: 0, drawn: 0, written: 0, uploads: 0, layers: 0, computed: 0 };
    }

    private constructor(
        private readonly scene: Scene,
        private readonly gl: WebGL2RenderingContext,
    ) {
        this.mesh = MeshBuilder.CreatePlane(LABEL_ATLAS_NAME, { size: 1 }, scene);
        this.mesh.isPickable = false;
        this.mesh.alwaysSelectAsActiveMesh = true;
        this.mesh.doNotSyncBoundingInfo = true;
        this.mesh.renderingGroupId = LABEL_GROUP;
        this.mesh.alphaIndex = ATLAS_ALPHA_INDEX;
        this.material = this.buildMaterial();
        this.plugin = new LabelAtlasPlugin(this.material);
        this.mesh.material = this.material;
        this.mesh.thinInstanceSetBuffer("matrix", this.matrices, 16, false);
        this.mesh.thinInstanceSetBuffer("labelBox", this.boxes, 4, false);
        this.mesh.thinInstanceSetBuffer("labelLayer", this.layers, 1, false);
        this.mesh.thinInstanceCount = 1;
        this.grow(1);
        // Not pure: kept out of the scene's lists, so no frame walks it.
        this.turner = new TransformNode("labelAtlasTurn", scene, false);

        const frame: Observer<RenderingGroupInfo> = scene.onBeforeRenderingGroupObservable.add(() => {
            this.update();
        }, 1 << LABEL_GROUP);
        // A lost context loses what was copied in; Babylon gives the array back empty, then rebuilds every label's
        // texture (DynamicTexture's `_rebuild` is its `update`), which paints the label again and puts it back here.
        const disposed = scene.onDisposeObservable.addOnce(() => {
            this.dispose();
        });
        this.stop = () => {
            scene.onBeforeRenderingGroupObservable.remove(frame);
            scene.onDisposeObservable.remove(disposed);
        };
    }

    /** Take the draw out of the scene and release what it holds. */
    private dispose(): void {
        this.stop();
        LabelAtlas.perScene.delete(this.scene);
        this.mesh.dispose();
        this.turner.dispose();
        this.material.dispose();
        this.texture?.dispose();
        this.texture = null;
    }

    /**
     * Draw a label from the array with what its canvas holds now.
     * @param mesh - The label's plane.
     * @param canvas - What its texture would upload: its canvas, at the size it is drawn at.
     * @returns False when it does not fit (larger than a page, or the array is full); the label then draws itself.
     */
    put(mesh: LabelPlane, canvas: ICanvas): boolean {
        const { width, height } = canvas;
        if (width > PAGE || height > PAGE || width < 1 || height < 1) {
            this.drop(mesh);
            return false;
        }
        let entry = this.entries.get(mesh);
        // A label moved to a slot of another size keeps its place: refitted for a camera move, it has not moved.
        const kept = entry;
        if (entry !== undefined && (pow2(width) !== entry.slot.page.width || pow2(height) !== entry.slot.page.height)) {
            this.drop(mesh);
            entry = undefined;
        }
        if (entry === undefined) {
            const slot = this.takeSlot(width, height);
            if (slot === null) {
                return false;
            }
            entry = {
                mesh,
                width,
                height,
                slot,
                unturned: kept?.unturned ?? new Float64Array(12),
                placedFrom: kept?.placedFrom ?? null,
            };
            this.entries.set(mesh, entry);
        }
        entry.width = width;
        entry.height = height;
        this.upload(entry, canvas);
        this.changed = true;
        return true;
    }

    private takeSlot(width: number, height: number): Slot | null {
        const slot = this.packer.take(width, height);
        if (slot !== null || this.packer.layers >= MAX_LAYERS) {
            return slot;
        }
        this.grow(Math.min(MAX_LAYERS, this.packer.layers * 2));
        return this.packer.take(width, height);
    }

    private drop(mesh: LabelPlane): void {
        const entry = this.entries.get(mesh);
        if (entry !== undefined) {
            this.packer.give(entry.slot);
            this.entries.delete(mesh);
            this.changed = true;
        }
    }

    /**
     * Make the array this many layers deep, keeping every label where it was: the old layers are copied over on the
     * GPU, so no label's canvas is needed again (issue #10552).
     * @param layers - The new depth.
     */
    private grow(layers: number): void {
        const old = this.texture;
        const texture = new RawTexture2DArray(
            null,
            SIDE,
            SIDE,
            layers,
            Constants.TEXTUREFORMAT_RGBA,
            this.scene,
            false,
            false,
            Texture.BILINEAR_SAMPLINGMODE,
            Constants.TEXTURETYPE_UNSIGNED_BYTE,
        );
        texture.name = "labelAtlasTexture";
        texture.wrapU = Texture.CLAMP_ADDRESSMODE;
        texture.wrapV = Texture.CLAMP_ADDRESSMODE;
        texture.wrapR = Texture.CLAMP_ADDRESSMODE;
        texture.anisotropicFilteringLevel = 1;
        texture.hasAlpha = true;
        if (old !== null) {
            this.copyLayers(old, texture, this.packer.layers);
        }
        this.texture = texture;
        this.material.diffuseTexture = texture;
        old?.dispose();
        this.packer.grow(layers);
        this.changed = true;
    }

    /**
     * Copy the first layers of one array into another, texel for texel, on the GPU.
     * @param from - The array copied from.
     * @param to - The array copied into, at least as deep.
     * @param layers - How many layers.
     */
    private copyLayers(from: RawTexture2DArray, to: RawTexture2DArray, layers: number): void {
        const source = from.getInternalTexture()?._hardwareTexture?.underlyingResource as WebGLTexture | undefined;
        const target = to.getInternalTexture();
        if (source === undefined || !target) {
            return;
        }
        const { gl } = this;
        const engine = this.scene.getEngine() as unknown as ThinEngine;
        const read = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
        const framebuffer = gl.createFramebuffer();
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, framebuffer);
        engine._bindTextureDirectly(gl.TEXTURE_2D_ARRAY, target, true);
        for (let layer = 0; layer < layers; layer++) {
            gl.framebufferTextureLayer(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, source, 0, layer);
            gl.copyTexSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, layer, 0, 0, SIDE, SIDE);
        }
        engine._bindTextureDirectly(gl.TEXTURE_2D_ARRAY, null);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, read);
        gl.deleteFramebuffer(framebuffer);
    }

    /**
     * Copy a label's canvas into its slot, as Babylon uploads a label's own texture: flipped, its
     * colors multiplied by their alpha. The rest of the slot is never read.
     * @param entry - The label.
     * @param canvas - What it is drawn from, at the entry's size.
     */
    private upload(entry: Entry, canvas: ICanvas): void {
        this.uploads++;
        const internal = this.texture?.getInternalTexture();
        if (!internal) {
            return;
        }
        const { gl } = this;
        const engine = this.scene.getEngine() as unknown as ThinEngine;
        const { slot } = entry;
        const target = gl.TEXTURE_2D_ARRAY;
        engine._bindTextureDirectly(target, internal, true);
        engine._unpackFlipY(true);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
        gl.texSubImage3D(
            target,
            0,
            slot.x,
            slot.y,
            slot.layer,
            entry.width,
            entry.height,
            1,
            gl.RGBA,
            gl.UNSIGNED_BYTE,
            canvas as unknown as TexImageSource,
        );
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        engine._bindTextureDirectly(target, null);
    }

    /**
     * Before the label group is drawn: one instance per shown label, farthest first.
     *
     * A label's plane faces the camera, so Babylon computes its world matrix again on every frame the camera moves,
     * through its billboard path (a decomposition and an inverse each), and at 100,000 labels that was about 105 ms
     * of every such frame (issue #11659). That matrix is the plane's unturned one -- its own place under its parent,
     * which no camera move changes -- turned by one matrix the whole frame shares, the camera's turn. So each label's
     * unturned matrix is kept, read again from Babylon only when the plane or its parent moved, and turned here.
     */
    private update(): void {
        const camera = this.scene.activeCamera;
        if (!camera) {
            return;
        }

        // Babylon leaves planes no camera draws out of the meshes it chooses from (enabledMeshCandidates), and
        // computes nothing while the list is frozen, when nothing moves.
        const frozen = activeMeshesFrozen(this.scene);
        if (frozen && !this.changed) {
            // A still scene: the instances written last frame are this frame's.
            return;
        }
        this.changed = false;
        this.readTurns();
        const eye = camera.globalPosition;
        const { shown, bits, bitsAsInt } = this;
        shown.length = 0;
        if (this.keys.length < this.entries.size) {
            this.keys = new Float64Array(this.entries.size * 2);
        }
        if (this.gathered.length < this.entries.size * GATHERED) {
            this.gathered = new Float64Array(this.entries.size * GATHERED * 2);
        }
        const { keys } = this;
        for (const entry of this.entries.values()) {
            const { mesh } = entry;
            if (mesh.isDisposed()) {
                this.drop(mesh);
                continue;
            }
            if (!mesh.isEnabled() || !mesh.isVisible || mesh.visibility <= 0) {
                continue;
            }
            this.place(entry);
            const u = entry.unturned;
            bits[0] = Math.hypot(u[9] - eye.x, u[10] - eye.y, u[11] - eye.z);
            keys[shown.length] = 0x7fffffff - bitsAsInt[0];
            this.gather(shown.length, entry);
            shown.push(entry);
        }
        const count = shown.length;
        const order = backToFront(keys.subarray(0, count));

        const room = Math.max(1, count);
        if (room > this.boxes.length / 4) {
            const size = Math.max(room, (this.boxes.length / 4) * 2);
            this.matrices = new Float32Array(size * 16);
            this.boxes = new Float32Array(size * 4);
            this.layers = new Float32Array(size);
            this.mesh.thinInstanceSetBuffer("matrix", this.matrices, 16, false);
            this.mesh.thinInstanceSetBuffer("labelBox", this.boxes, 4, false);
            this.mesh.thinInstanceSetBuffer("labelLayer", this.layers, 1, false);
        }
        for (let i = 0; i < count; i++) {
            this.write(i, order[i]);
        }
        this.written += count;
        if (count === 0) {
            // One instance that covers nothing: a thin-instanced mesh with none draws its plane once, untransformed.
            this.matrices.fill(0, 0, 16);
        }
        this.mesh.thinInstanceCount = room;
        this.mesh.thinInstanceBufferUpdated("matrix");
        this.mesh.thinInstanceBufferUpdated("labelBox");
        this.mesh.thinInstanceBufferUpdated("labelLayer");
    }

    /** Read the active camera's turns, unless its view is the one they were read for. */
    private readTurns(): void {
        const camera = this.scene.activeCamera;
        const view = camera?.getViewMatrix().updateFlag ?? Number.NaN;
        if (camera === this.turnCamera && view === this.turnView) {
            return;
        }
        this.turnCamera = camera;
        this.turnView = view;
        this.readTurn(Mesh.BILLBOARDMODE_ALL, this.turnAll);
        this.readTurn(Mesh.BILLBOARDMODE_X | Mesh.BILLBOARDMODE_Y, this.turnXY);
    }

    /**
     * This frame's turn of a plane that faces the camera in a mode: the world matrix Babylon gives a plane at the
     * origin, unscaled, with no parent.
     * @param mode - The billboard mode.
     * @param into - Its 3x3 part, row by row.
     */
    private readTurn(mode: number, into: Float64Array): void {
        this.turner.billboardMode = mode;
        const { m } = this.turner.computeWorldMatrix(true);
        for (let r = 0; r < 3; r++) {
            into[r * 3] = m[r * 4];
            into[r * 3 + 1] = m[r * 4 + 1];
            into[r * 3 + 2] = m[r * 4 + 2];
        }
    }

    /**
     * Keep a label's unturned world matrix: read again from Babylon only when its plane or the plane's parent moved,
     * by undoing the frame's turn (a rotation: its inverse is its transpose).
     * @param entry - The label.
     */
    private place(entry: Entry): void {
        const placedFrom = (entry.placedFrom ??= {
            parent: undefined,
            parentWorld: new Float32Array(16).fill(Number.NaN),
            parentFlag: Number.NaN,
            grandVersion: Number.NaN,
            own: new Float64Array(19).fill(Number.NaN),
        });
        if (!readPlacement(entry.mesh, placedFrom)) {
            return;
        }
        this.readTurns();
        // Computed again: a matrix computed earlier in this render may be from a camera that has moved since. Not
        // forced, which would force the graph root too and leave every other node's matrix stale.
        const { m } = syncWorldMatrix(entry.mesh);
        this.computed++;
        const turn = this.turnOf(entry.mesh.facing);
        const { undo } = this;
        for (let r = 0; r < 3; r++) {
            for (let c = 0; c < 3; c++) {
                undo[r * 3 + c] = turn[c * 3 + r];
            }
        }
        const u = entry.unturned;
        for (let r = 0; r < 3; r++) {
            for (let c = 0; c < 3; c++) {
                u[r * 3 + c] = m[r * 4] * undo[c] + m[r * 4 + 1] * undo[3 + c] + m[r * 4 + 2] * undo[6 + c];
            }
        }
        u[9] = m[12];
        u[10] = m[13];
        u[11] = m[14];
    }

    /**
     * This frame's turn for a plane's billboard mode.
     * @param mode - The plane's billboard mode: every axis, or x and y.
     * @returns The turn, row by row.
     */
    private turnOf(mode: number): Float64Array {
        return mode === Mesh.BILLBOARDMODE_ALL ? this.turnAll : this.turnXY;
    }

    /**
     * Copy what a shown label's instance is written from into {@link LabelAtlas.gathered}, while the walk has its
     * plane and entry at hand: its unturned matrix, its size, its turn and where its texels are. The instances are
     * written back to front, an order unrelated to where the entries and planes lie in memory, and reading each one's
     * scattered objects there cost about 0.8 microseconds a label: 80 ms of a camera move at 100,000 labels
     * (issue #11667). From here they read one packed array.
     * @param at - The label's place in the walk.
     * @param entry - The label.
     */
    private gather(at: number, entry: Entry): void {
        const { mesh } = entry;
        const g = this.gathered;
        const o = at * GATHERED;
        const u = entry.unturned;
        for (let k = 0; k < 12; k++) {
            g[o + k] = u[k];
        }
        g[o + 12] = mesh.width;
        g[o + 13] = mesh.height;
        g[o + 14] = mesh.facing === Mesh.BILLBOARDMODE_ALL ? 1 : 0;
        const { slot } = entry;
        g[o + 15] = slot.x;
        g[o + 16] = slot.y;
        g[o + 17] = entry.width;
        g[o + 18] = entry.height;
        g[o + 19] = slot.layer;
    }

    /**
     * One instance: a gathered label's unturned matrix turned like the camera, scaled from the unit plane to the
     * label's, and where its texels are.
     * @param i - The instance.
     * @param at - The label's place in {@link LabelAtlas.gathered}.
     */
    private write(i: number, at: number): void {
        const g = this.gathered;
        const o = at * GATHERED;
        const turn = g[o + 14] === 1 ? this.turnAll : this.turnXY;
        const out = this.matrices;
        const m = i * 16;
        for (let r = 0; r < 3; r++) {
            let scale = 1;
            if (r === 0) {
                scale = g[o + 12];
            } else if (r === 1) {
                scale = g[o + 13];
            }
            const a = g[o + r * 3];
            const b = g[o + r * 3 + 1];
            const c = g[o + r * 3 + 2];
            out[m + r * 4] = (a * turn[0] + b * turn[3] + c * turn[6]) * scale;
            out[m + r * 4 + 1] = (a * turn[1] + b * turn[4] + c * turn[7]) * scale;
            out[m + r * 4 + 2] = (a * turn[2] + b * turn[5] + c * turn[8]) * scale;
            out[m + r * 4 + 3] = 0;
        }
        out[m + 12] = g[o + 9];
        out[m + 13] = g[o + 10];
        out[m + 14] = g[o + 11];
        out[m + 15] = 1;
        this.boxes[i * 4] = g[o + 15];
        this.boxes[i * 4 + 1] = g[o + 16];
        this.boxes[i * 4 + 2] = g[o + 17];
        this.boxes[i * 4 + 3] = g[o + 18];
        this.layers[i] = g[o + 19];
    }

    /**
     * A label's own material (RichTextLabel's `_createMaterial`); the plugin makes it read the array.
     * @returns The material.
     */
    private buildMaterial(): StandardMaterial {
        const material = new StandardMaterial("labelAtlasMaterial", this.scene);
        material.specularColor = new Color3(0, 0, 0);
        material.stencil.enabled = true;
        material.stencil.mask = 0x00;
        material.diffuseColor = new Color3(0, 0, 0);
        material.emissiveColor = new Color3(1, 1, 1);
        material.backFaceCulling = false;
        material.useAlphaFromDiffuseTexture = true;
        material.alphaMode = PREMULTIPLIED_ALPHA_MODE;
        return material;
    }
}
