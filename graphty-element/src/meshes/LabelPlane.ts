import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import { BoundingInfo } from "@babylonjs/core/Culling/boundingInfo.js";
import type { Ray } from "@babylonjs/core/Culling/ray.js";
import type { Material } from "@babylonjs/core/Materials/material.js";
import { Matrix, type Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { CreatePlaneVertexData } from "@babylonjs/core/Meshes/Builders/planeBuilder.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode.js";
import { Observable } from "@babylonjs/core/Misc/observable.js";
import type { Node } from "@babylonjs/core/node.js";
import type { Scene } from "@babylonjs/core/scene.js";

import { slideOntoEyeLine } from "./labelEyeLine";

/**
 * A label plane's own mesh. While another draw shows the label its layer mask is 0 and it has no material, and it
 * answers ready, so the scene's readiness walk builds no shader state for a plane nothing draws (issue #10978).
 */
class LabelPlaneMesh extends Mesh {
    override isReady(completeCheck = false, forceInstanceSupport = false): boolean {
        return this.layerMask === 0 || super.isReady(completeCheck, forceInstanceSupport);
    }
}

/** Each scene's label plane meshes not yet disposed; see {@link labelPlaneMeshCount}. */
const meshCounts = new WeakMap<Scene, number>();

/** Each scene's label plane meshes built since {@link takeBuiltLabelPlaneMeshes} last asked. */
const builtMeshes = new WeakMap<Scene, Mesh[]>();

/**
 * How many of a scene's meshes are label planes' own meshes. A plane builds its mesh when its label leaves the label
 * atlas, as when a camera move draws it larger than the atlas takes; before planes were scene nodes, that only handed
 * the plane's mesh a material. The readiness walk leaves these out of the scene's mesh count, so such a camera move
 * does not ask every mesh again (issue #11745).
 * @param scene - The scene.
 * @returns The count.
 */
export function labelPlaneMeshCount(scene: Scene): number {
    return meshCounts.get(scene) ?? 0;
}

/**
 * The label plane meshes a scene built since this was last asked, and forget them.
 * @param scene - The scene.
 * @returns The meshes, oldest first.
 */
export function takeBuiltLabelPlaneMeshes(scene: Scene): readonly Mesh[] {
    const built = builtMeshes.get(scene) ?? [];
    builtMeshes.delete(scene);
    return built;
}

/**
 * Whether a mesh is a label plane's own mesh.
 * @param mesh - The mesh.
 * @returns True when it is.
 */
export function isLabelPlaneMesh(mesh: unknown): boolean {
    return mesh instanceof LabelPlaneMesh;
}

/** A node's child list, which Babylon keeps protected; see {@link LabelPlane.parent}. */
type ChildList = { _children: unknown[] | null };

/**
 * Each scene's one transform node, out of the scene's lists, that computes the world matrix of a plane with no scene
 * node of its own: Babylon's own `computeWorldMatrix`, parent and billboard included, so a plane is placed exactly as
 * a scene node in its place would be.
 */
class PlaneMatrix extends TransformNode {
    /**
     * Compute a plane's world matrix.
     * @param from - Its place, turn, scale and billboard mode.
     * @param from.position - Its position.
     * @param from.rotation - Its rotation.
     * @param from.scaling - Its scaling.
     * @param from.billboardMode - Its billboard mode.
     * @param parent - What it hangs from, or null.
     * @param force - Whether to compute its parents too.
     * @returns The matrix, this node's own: copy it before the next plane's.
     */
    place(
        from: { position: Vector3; rotation: Vector3; scaling: Vector3; billboardMode: number },
        parent: Node | null,
        force: boolean,
    ): Matrix {
        // Hung from the parent for the length of one compute, without joining its child list.
        this._parentNode = parent;
        this.position.copyFrom(from.position);
        this.rotation.copyFrom(from.rotation);
        this.scaling.copyFrom(from.scaling);
        this.billboardMode = from.billboardMode;
        this.markAsDirty();
        try {
            return this.computeWorldMatrix(force);
        } finally {
            this._parentNode = null;
        }
    }
}

/** Each scene's {@link PlaneMatrix}. */
const planeMatrices = new WeakMap<Scene, PlaneMatrix>();

/**
 * A scene's {@link PlaneMatrix}, made the first time it is asked for.
 * @param scene - The scene.
 * @returns The node.
 */
function planeMatrixOf(scene: Scene): PlaneMatrix {
    let matrices = planeMatrices.get(scene);
    if (matrices === undefined) {
        matrices = new PlaneMatrix("labelPlaneMatrix", scene, false);
        planeMatrices.set(scene, matrices);
    }
    return matrices;
}

/**
 * Each scene's one transform node, out of the scene's lists, whose world matrix is whatever it was last given: a
 * pivot's frame, which a plane hung from a pivot hangs from for the length of one compute (see {@link LabelPivot}).
 */
class PivotFrame extends TransformNode {
    /** The frame's world matrix. */
    readonly frame = Matrix.Identity();

    override computeWorldMatrix(): Matrix {
        return this.frame;
    }

    override getWorldMatrix(): Matrix {
        return this.frame;
    }
}

/** Each scene's {@link PivotFrame}. */
const pivotFrames = new WeakMap<Scene, PivotFrame>();

/** A pivot has no turn of its own: the camera's, through its billboard mode, is the only one. */
const NO_TURN = Vector3.Zero();

/**
 * The point a label placed at its target's center hangs from (issue #11795). A center label sits inside its node's
 * mesh, which would hide it, so it hangs from a point at the node's center that turns like the camera, and sits in
 * front of that point along the point's -z: in front of the node from wherever it is seen. It is then slid sideways
 * onto the node's own line of sight (see labelEyeLine).
 *
 * Not a scene node: the plane computes the point's frame into its own world matrix, as two scene nodes in its place
 * would (Babylon's own compute, billboard included), which cost about 3 KB of heap a label.
 */
export interface LabelPivot {
    /** Where the point is, in the plane's parent's frame. */
    readonly position: Vector3;
    /** How the point's frame is scaled: it undoes the target's stretch. */
    readonly scaling: Vector3;
    /** Which ways the point turns to face the camera. */
    billboardMode: number;
    /** Whether the label slides onto the line from the point to the eye; a label lying on its target's face does not. */
    eyeLine: boolean;
}

/** Each scene's label planes not yet disposed; see {@link labelPlanesOf}. */
const scenePlanes = new WeakMap<Scene, Set<LabelPlane>>();

/**
 * A scene's label planes, every one made and not yet disposed, pickable or not.
 * @param scene - The scene.
 * @returns The planes, or undefined when the scene has made none.
 */
export function labelPlanesOf(scene: Scene): ReadonlySet<LabelPlane> | undefined {
    return scenePlanes.get(scene);
}

/**
 * The scene node a plane becomes (see {@link LabelPlane.ownMesh}): a transform node that, while its plane hangs from a
 * pivot, computes its world matrix hung from the pivot's frame, as the plane with no node does.
 */
class PlaneNode extends TransformNode {
    readonly #plane: LabelPlane;

    /**
     * A node for a plane.
     * @param name - Its name.
     * @param scene - Its scene.
     * @param plane - The plane it is.
     */
    constructor(name: string, scene: Scene, plane: LabelPlane) {
        super(name, scene);
        this.#plane = plane;
    }

    override computeWorldMatrix(force = false, camera: Camera | null = null): Matrix {
        if (this.#plane.pivot === null) {
            return super.computeWorldMatrix(force, camera);
        }
        if (!force && !this._isDirty && this._currentRenderId === this.getScene().getRenderId()) {
            return this._worldMatrix;
        }
        const frame = this.#plane.hangFrame(force);
        const parent = this._parentNode;
        // Hung from the pivot's frame for the length of one compute, without leaving its parent's child list.
        this._parentNode = frame;
        this.markAsDirty();
        try {
            return super.computeWorldMatrix(force, camera);
        } finally {
            this._parentNode = parent;
        }
    }

    override _isSynchronized(): boolean {
        // The pivot turns like the camera, so its frame is never known to hold, as a billboard's is not.
        return this.#plane.pivot === null && super._isSynchronized();
    }
}

/**
 * A label's plane: where the label is, how big, which way it faces, and whether it is shown and takes the pointer.
 *
 * Not a scene node (issue #11648). Most labels are drawn by another draw -- the label atlas or the glyph draw -- and
 * their plane only places, declutters and picks them. As a Babylon mesh it cost about 10 KB of heap a label, and as a
 * transform node still about 2.5 KB (its matrices, observables and node state), 250 MB at 100,000 labeled nodes, for
 * a plane nothing drew. It keeps its place, turn and scale in three vectors and computes its world matrix as a scene
 * node in its place would (Babylon's own compute, parent and billboard included). It still joins its parent's child
 * list, so it goes when its parent is disposed, and the walks that set a parent's children aside or move them to
 * another parent move it too.
 *
 * A label that draws itself, takes Babylon's own pick, or carries a close button gets a scene node and one mesh, its
 * {@link drawn} plane, hung under that node with no transform of its own, and from then on the plane is that node:
 * its vectors, parent, matrix and switches are the node's.
 *
 * Its size is {@link width} by {@link height} in its own units, centered on its origin in its xy plane; `scaling`
 * stays the label's own (an animation, a fit to the screen).
 */
export class LabelPlane {
    /** The plane's width, in its own units. */
    width = 0;
    /** The plane's height, in its own units. */
    height = 0;
    /** What a pick of the plane reads: a node id, a close button's bounds. */
    metadata: unknown = null;
    /** A number no other plane or node of its scene has. */
    readonly uniqueId: number;
    /** Called when the plane is switched on or off with {@link setEnabled}. */
    onEnabledChanged: ((enabled: boolean) => void) | null = null;
    readonly #scene: Scene;
    readonly #name: string;
    /** The scene node it became, once it needed one; see {@link ownMesh}. */
    #node: TransformNode | null = null;
    #drawn: Mesh | null = null;
    #parent: Node | null = null;
    readonly #position = Vector3.Zero();
    readonly #rotation = Vector3.Zero();
    readonly #scaling = Vector3.One();
    #billboardMode = 0;
    #world: Matrix | null = null;
    #absolute: Vector3 | null = null;
    #worldRenderId = -1;
    #dirty = true;
    #enabled = true;
    #disposed = false;
    #isVisible = true;
    #visibility = 1;
    #layerMask = 0;
    #renderingGroupId = 0;
    #isPickable = true;
    #onDispose: Observable<LabelPlane> | null = null;
    #pivot: LabelPivot | null = null;

    /**
     * A plane, the size of nothing, hung from nothing.
     * @param name - Its name, and its mesh's when it gets one.
     * @param scene - Its scene.
     */
    constructor(name: string, scene: Scene) {
        this.#name = name;
        this.#scene = scene;
        this.uniqueId = scene.getUniqueId();
        let planes = scenePlanes.get(scene);
        if (planes === undefined) {
            planes = new Set();
            scenePlanes.set(scene, planes);
        }
        planes.add(this);
    }

    /**
     * Its name.
     * @returns The name.
     */
    get name(): string {
        return this.#name;
    }

    /**
     * Its scene.
     * @returns The scene.
     */
    getScene(): Scene {
        return this.#scene;
    }

    /**
     * What it is, as Babylon names a node's class.
     * @returns "LabelPlane".
     */
    getClassName(): string {
        return "LabelPlane";
    }

    /**
     * Where it is, in its parent's frame.
     * @returns The position, changed in place.
     */
    get position(): Vector3 {
        return this.#node?.position ?? this.#position;
    }

    /**
     * Put it somewhere.
     * @param value - The new position, copied.
     */
    set position(value: Vector3) {
        this.position.copyFrom(value);
    }

    /**
     * How it is turned, in radians about each axis.
     * @returns The rotation, changed in place.
     */
    get rotation(): Vector3 {
        return this.#node?.rotation ?? this.#rotation;
    }

    /**
     * Turn it.
     * @param value - The new rotation, copied.
     */
    set rotation(value: Vector3) {
        this.rotation.copyFrom(value);
    }

    /**
     * How it is scaled along each axis.
     * @returns The scaling, changed in place.
     */
    get scaling(): Vector3 {
        return this.#node?.scaling ?? this.#scaling;
    }

    /**
     * Scale it.
     * @param value - The new scaling, copied.
     */
    set scaling(value: Vector3) {
        this.scaling.copyFrom(value);
    }

    /**
     * Its turn as a quaternion, which replaces {@link rotation} when set; only a scene node's, once it has one.
     * @returns The quaternion, or null.
     */
    get rotationQuaternion(): Quaternion | null {
        return this.#node?.rotationQuaternion ?? null;
    }

    /**
     * Which ways it turns to face the camera, as a transform node's billboard mode.
     * @returns The mode.
     */
    get billboardMode(): number {
        return this.#node?.billboardMode ?? this.#billboardMode;
    }

    /**
     * Set it.
     * @param value - The mode.
     */
    set billboardMode(value: number) {
        if (this.#node) {
            this.#node.billboardMode = value;
        } else {
            this.#billboardMode = value;
            this.#dirty = true;
        }
    }

    /**
     * Which ways it is drawn turned to face the camera: its pivot's billboard mode when it hangs from one, else its own.
     * @returns The mode.
     */
    get facing(): number {
        return this.#pivot?.billboardMode ?? this.billboardMode;
    }

    /**
     * The point it hangs from between its parent and itself; null for none.
     * @returns The pivot.
     */
    get pivot(): LabelPivot | null {
        return this.#pivot;
    }

    /**
     * Hang it from a pivot, at its parent's origin and unturned until set.
     * @returns The pivot, the one it already hangs from if it does.
     */
    hangFromPivot(): LabelPivot {
        this.markAsDirty();
        this.#pivot ??= { position: Vector3.Zero(), scaling: Vector3.One(), billboardMode: 0, eyeLine: false };
        return this.#pivot;
    }

    /** Hang it straight from its parent again. */
    dropPivot(): void {
        if (this.#pivot !== null) {
            this.#pivot = null;
            this.markAsDirty();
        }
    }

    /**
     * The world matrix of the frame its position is in: its pivot's, slid onto the eye line, when it hangs from one,
     * else its parent's.
     * @param force - Whether to compute the parent's again, whatever was computed this frame.
     * @returns The matrix, a pivot's kept by its scene and changed by the next plane's; null when it hangs from nothing.
     */
    frameMatrix(force = false): Matrix | null {
        const frame = this.hangFrame(force);
        if (frame !== null) {
            return frame.getWorldMatrix();
        }
        const { parent } = this;
        return parent instanceof TransformNode ? parent.computeWorldMatrix(force) : null;
    }

    /**
     * Compute its pivot's frame into its scene's {@link PivotFrame}.
     * @param force - Whether to compute the parent's again, whatever was computed this frame.
     * @returns The frame node, whose world matrix is the frame until the next plane's; null when it hangs from no pivot.
     */
    hangFrame(force: boolean): TransformNode | null {
        const pivot = this.#pivot;
        if (pivot === null) {
            return null;
        }
        const scene = this.#scene;
        let frame = pivotFrames.get(scene);
        if (frame === undefined) {
            frame = new PivotFrame("labelPivotFrame", scene, false);
            pivotFrames.set(scene, frame);
        }
        const at = planeMatrixOf(scene).place(
            { position: pivot.position, rotation: NO_TURN, scaling: pivot.scaling, billboardMode: pivot.billboardMode },
            this.parent,
            force,
        );
        frame.frame.copyFrom(at);
        if (pivot.eyeLine) {
            slideOntoEyeLine(scene, frame.frame, this.position.z);
        }
        return frame;
    }

    /**
     * What it hangs from.
     * @returns The parent, or null.
     */
    get parent(): Node | null {
        return this.#node ? this.#node.parent : this.#parent;
    }

    /**
     * Hang it from a scene node, joining that node's child list as a scene node would, so it goes when the parent is
     * disposed.
     * @param value - The parent, or null.
     */
    set parent(value: Node | null) {
        if (this.#node) {
            this.#node.parent = value;
            return;
        }
        if (value === this.#parent) {
            return;
        }
        this.leaveParent();
        this.#parent = value;
        this.#dirty = true;
        if (value !== null) {
            const list = value as unknown as ChildList;
            list._children ??= [];
            list._children.push(this);
        }
    }

    /** Leave its parent's child list. */
    private leaveParent(): void {
        const children = (this.#parent as unknown as ChildList | null)?._children;
        const at = children?.indexOf(this) ?? -1;
        if (at !== -1) {
            children?.splice(at, 1);
        }
    }

    /**
     * Mark its world matrix out of date; a parent marks its children so.
     * @param property - What changed, for a scene node.
     * @returns The plane.
     */
    markAsDirty(property?: string): this {
        if (this.#node) {
            this.#node.markAsDirty(property);
        } else {
            this.#dirty = true;
        }
        return this;
    }

    /**
     * Its world matrix, computed again when anything may have moved it since this frame last computed it, or always
     * when forced; as a scene node's.
     * @param force - Whether to compute it, and its parents, whatever was computed this frame.
     * @returns The matrix.
     */
    computeWorldMatrix(force = false): Matrix {
        if (this.#node) {
            return this.#node.computeWorldMatrix(force);
        }
        const renderId = this.#scene.getRenderId();
        if (this.#world !== null && !force && !this.#dirty && this.#worldRenderId === renderId) {
            return this.#world;
        }
        // A plane hung from a pivot hangs, for this compute, from the pivot's frame, and turns only with it.
        const frame = this.hangFrame(force);
        const placed = planeMatrixOf(this.#scene).place(
            {
                position: this.#position,
                rotation: this.#rotation,
                scaling: this.#scaling,
                billboardMode: frame === null ? this.#billboardMode : 0,
            },
            frame ?? this.#parent,
            force,
        );
        this.#world ??= new Matrix();
        // A plane that has not moved keeps its matrix, and its update flag, as a scene node's would.
        if (!this.#world.equals(placed)) {
            this.#world.copyFrom(placed);
        }
        this.#worldRenderId = renderId;
        this.#dirty = false;
        return this.#world;
    }

    /**
     * Whether its world matrix is known to hold as it is. A plane with no scene node does not track its vectors, so it
     * never is: a reader between renders computes it again.
     * @returns True when it holds.
     */
    isSynchronized(): boolean {
        return this.#node?.isSynchronized() ?? false;
    }

    /**
     * Its world matrix, computed if this frame has not.
     * @returns The matrix.
     */
    getWorldMatrix(): Matrix {
        if (this.#node) {
            return this.#node.getWorldMatrix();
        }
        return this.#world !== null && this.#worldRenderId === this.#scene.getRenderId()
            ? this.#world
            : this.computeWorldMatrix();
    }

    /**
     * Where it is in the world.
     * @returns The position, kept by the plane and changed by the next call.
     */
    getAbsolutePosition(): Vector3 {
        if (this.#node) {
            return this.#node.getAbsolutePosition();
        }
        this.#absolute ??= new Vector3();
        this.computeWorldMatrix().getTranslationToRef(this.#absolute);
        return this.#absolute;
    }

    /**
     * How it is scaled in the world.
     * @returns A new vector.
     */
    get absoluteScaling(): Vector3 {
        if (this.#node) {
            return this.#node.absoluteScaling;
        }
        const scale = new Vector3();
        this.getWorldMatrix().decompose(scale);
        return scale;
    }

    /**
     * Whether it is switched on, and every node it hangs from too.
     * @param checkAncestors - Whether to ask its parents as well.
     * @returns True when on.
     */
    isEnabled(checkAncestors = true): boolean {
        if (this.#node) {
            return this.#node.isEnabled(checkAncestors);
        }
        return this.#enabled && (!checkAncestors || (this.#parent?.isEnabled() ?? true));
    }

    /**
     * Switch it on or off: the visibility mask's switch, as on a mesh.
     * @param value - On or off.
     */
    setEnabled(value: boolean): void {
        if (this.isEnabled(false) === value) {
            return;
        }
        this.#enabled = value;
        this.#node?.setEnabled(value);
        this.onEnabledChanged?.(value);
    }

    /**
     * Whether it is shown; the declutter's switch, as on a mesh.
     * @returns True when shown.
     */
    get isVisible(): boolean {
        return this.#isVisible;
    }

    /**
     * Set it, on its own mesh too.
     * @param value - The new value.
     */
    set isVisible(value: boolean) {
        this.#isVisible = value;
        if (this.#drawn) {
            this.#drawn.isVisible = value;
        }
    }

    /**
     * How opaque it is drawn, 0 to 1, as on a mesh.
     * @returns The opacity.
     */
    get visibility(): number {
        return this.#visibility;
    }

    /**
     * Set it, on its own mesh too.
     * @param value - The new value.
     */
    set visibility(value: number) {
        this.#visibility = value;
        if (this.#drawn) {
            this.#drawn.visibility = value;
        }
    }

    /**
     * The cameras that draw its own mesh; 0 while another draw shows the label.
     * @returns The mask.
     */
    get layerMask(): number {
        return this.#layerMask;
    }

    /**
     * Set it, on its own mesh too.
     * @param value - The new value.
     */
    set layerMask(value: number) {
        this.#layerMask = value;
        if (this.#drawn) {
            this.#drawn.layerMask = value;
        }
    }

    /**
     * The rendering group the label is drawn in.
     * @returns The group.
     */
    get renderingGroupId(): number {
        return this.#renderingGroupId;
    }

    /**
     * Set it, on its own mesh too.
     * @param value - The new value.
     */
    set renderingGroupId(value: number) {
        this.#renderingGroupId = value;
        if (this.#drawn) {
            this.#drawn.renderingGroupId = value;
        }
    }

    /**
     * Whether it takes the pointer. A plane that does gets its mesh, which Babylon's own pick tests.
     * @returns True when it does.
     */
    get isPickable(): boolean {
        return this.#isPickable;
    }

    /**
     * Set it; a plane that takes the pointer gets its mesh.
     * @param value - The new value.
     */
    set isPickable(value: boolean) {
        this.#isPickable = value;
        if (value) {
            this.ownMesh();
        } else if (this.#drawn) {
            this.#drawn.isPickable = false;
        }
    }

    /**
     * The mesh that draws the plane, takes Babylon's pick or carries its close button; null while none needs one.
     * @returns The mesh, or null.
     */
    get drawn(): Mesh | null {
        return this.#drawn;
    }

    /**
     * The material its own mesh draws with; null while another draw shows it.
     * @returns The material.
     */
    get material(): Material | null {
        return this.#drawn?.material ?? null;
    }

    /**
     * Size the plane.
     * @param width - Its width.
     * @param height - Its height.
     */
    setSize(width: number, height: number): void {
        if (width === this.width && height === this.height) {
            return;
        }
        this.width = width;
        this.height = height;
        if (this.#drawn) {
            CreatePlaneVertexData({ width, height }).applyToMesh(this.#drawn);
        }
    }

    /**
     * The plane's mesh, made the first time it is asked for, under a scene node the plane becomes: one side, seen from
     * both (its material draws back faces too). A double-sided plane is two planes in one place, both blended, so
     * every label was drawn twice and its letters' soft edges came out darker.
     * @returns The mesh.
     */
    ownMesh(): Mesh {
        if (this.#drawn) {
            return this.#drawn;
        }
        const node = this.becomeNode();
        const scene = this.#scene;
        const mesh = new LabelPlaneMesh(`${this.#name}_drawn`, scene);
        meshCounts.set(scene, labelPlaneMeshCount(scene) + 1);
        const built = builtMeshes.get(scene);
        if (built === undefined) {
            builtMeshes.set(scene, [mesh]);
        } else {
            built.push(mesh);
        }
        mesh.onDisposeObservable.addOnce(() => {
            meshCounts.set(scene, labelPlaneMeshCount(scene) - 1);
        });
        CreatePlaneVertexData({ width: this.width, height: this.height }).applyToMesh(mesh);
        // What a pick of the mesh reads (a node id, a close button's bounds) is the plane's.
        Object.defineProperty(mesh, "metadata", {
            get: (): unknown => this.metadata,
            set: (value: unknown) => {
                this.metadata = value;
            },
            configurable: true,
        });
        mesh.isVisible = this.#isVisible;
        mesh.visibility = this.#visibility;
        mesh.layerMask = this.#layerMask;
        mesh.renderingGroupId = this.#renderingGroupId;
        mesh.isPickable = this.#isPickable;
        mesh.parent = node;
        this.#drawn = mesh;
        return mesh;
    }

    /**
     * The scene node the plane becomes when it needs a mesh: its place, turn, scale, billboard mode, parent and switch
     * handed over, and from then on the plane's.
     * @returns The node.
     */
    private becomeNode(): TransformNode {
        if (this.#node) {
            return this.#node;
        }
        const node = new PlaneNode(this.#name, this.#scene, this);
        node.position.copyFrom(this.#position);
        node.rotation.copyFrom(this.#rotation);
        node.scaling.copyFrom(this.#scaling);
        node.billboardMode = this.#billboardMode;
        node.setEnabled(this.#enabled);
        const parent = this.#parent;
        this.leaveParent();
        this.#parent = null;
        node.parent = parent;
        // Its parent's dispose takes the node, and the plane goes with it.
        node.onDisposeObservable.addOnce(() => {
            this.dispose();
        });
        this.#node = node;
        return node;
    }

    /**
     * Called once, when it is disposed.
     * @returns The observable.
     */
    get onDisposeObservable(): Observable<LabelPlane> {
        this.#onDispose ??= new Observable();
        return this.#onDispose;
    }

    /**
     * Whether it has been disposed.
     * @returns True once disposed.
     */
    isDisposed(): boolean {
        return this.#disposed;
    }

    /**
     * Dispose it, and its node and mesh if it has them. A parent's dispose calls this as it does a child's.
     * @param doNotRecurse - Unused: a plane has no children of its own.
     * @param disposeMaterialAndTextures - Whether its mesh's material and textures go too.
     */
    dispose(doNotRecurse = false, disposeMaterialAndTextures = false): void {
        if (this.#disposed) {
            return;
        }
        this.#disposed = true;
        scenePlanes.get(this.#scene)?.delete(this);
        this.leaveParent();
        this.#parent = null;
        const node = this.#node;
        if (node !== null && !node.isDisposed()) {
            node.dispose(doNotRecurse, disposeMaterialAndTextures);
        }
        this.#onDispose?.notifyObservers(this);
        this.#onDispose?.clear();
        this.onEnabledChanged = null;
        this.metadata = null;
    }

    /**
     * A parent walking its descendants: a plane has none. Babylon calls it on every child.
     * @param _results - The walk's results.
     */
    _getDescendants(_results: unknown[]): void {
        // a plane has no children
    }

    /** A parent's switch changed: a plane reads its parent's when asked. Babylon calls it on every child. */
    _syncParentEnabledState(): void {
        // isEnabled asks the parent each time
    }

    /**
     * Its box: the plane, placed by its world matrix as of now. A new box each time, kept by nothing, as a mesh's
     * would be.
     * @returns The box.
     */
    getBoundingInfo(): BoundingInfo {
        const hw = this.width / 2;
        const hh = this.height / 2;
        return new BoundingInfo(new Vector3(-hw, -hh, 0), new Vector3(hw, hh, 0), this.computeWorldMatrix());
    }

    /**
     * The radius of the sphere round the plane in the world, from its world matrix as of now.
     * @returns The radius.
     */
    worldRadius(): number {
        const { m } = this.computeWorldMatrix();
        const sx = Math.hypot(m[0], m[1], m[2]);
        const sy = Math.hypot(m[4], m[5], m[6]);
        return Math.hypot((this.width / 2) * sx, (this.height / 2) * sy);
    }

    /**
     * Whether a ray in the plane's own frame crosses the plane, in front of its origin.
     * @param ray - The ray, in the plane's frame.
     * @returns True when it hits.
     */
    hitBy(ray: Ray): boolean {
        const { origin, direction } = ray;
        if (direction.z === 0) {
            return false;
        }
        const along = -origin.z / direction.z;
        if (along < 0) {
            return false;
        }
        const x = origin.x + direction.x * along;
        const y = origin.y + direction.y * along;
        return Math.abs(x) <= this.width / 2 && Math.abs(y) <= this.height / 2;
    }
}
