import { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { Node as SceneNode } from "@babylonjs/core/node.js";

/**
 * Counts every write that can show or hide a scene node without moving one: its own enabled state or
 * `isVisible`, `inheritVisibility`, a mesh's layer mask, a new parent, an ancestor's enabled state reaching it, a disposal, and a graph
 * node selected or deselected (`Node.setSelected`, which rings or unrings its label). Unchanged, no mesh in any
 * scene was shown or hidden, so a frame at rest reads this instead of asking every mesh (issue #10582).
 *
 * The count is taken in Babylon's own `Node` prototype, so it cannot miss a writer: a consumer's mesh hidden with
 * `setEnabled(false)` or `isVisible = false` goes through the same setter as the element's own.
 * ponytail: one count for every scene, as `nodeMeshMoves` is; a write in one graph makes the others look once.
 */
export const sceneWrites = { count: 0 };

/** The members of Babylon's `Node` the count wraps, as its prototype holds them. */
interface NodeInternals {
    _nodeDataStorage: {
        _isEnabled: boolean;
        _isVisible: boolean;
        _inheritVisibility: boolean;
        _isParentEnabled: boolean;
    };
    _parentNode: SceneNode | null;
}

const INSTALLED = Symbol.for("graphty.sceneWrites");

/**
 * Wrap a setter of Babylon's `Node` so a write that changes what it reads bumps {@link sceneWrites}.
 * @param proto - The prototype.
 * @param name - The accessor.
 * @param read - What the write changes, read before and after.
 */
function countSetter(proto: object, name: string, read: (node: NodeInternals) => unknown): void {
    const descriptor = Object.getOwnPropertyDescriptor(proto, name);
    if (descriptor?.set === undefined) {
        return;
    }

    const original = descriptor;

    Object.defineProperty(proto, name, {
        ...descriptor,
        set(this: NodeInternals, value: unknown) {
            const before = read(this);
            original.set?.call(this, value);
            if (read(this) !== before) {
                sceneWrites.count++;
            }
        },
    });
}

/**
 * Wrap a method of Babylon's `Node` so a call that changes what it reads bumps {@link sceneWrites}.
 * @param proto - The prototype.
 * @param name - The method.
 * @param read - What the call changes, read before and after; undefined counts every call.
 */
function countCall(proto: object, name: string, read?: (node: NodeInternals) => unknown): void {
    const methods = proto as Record<string, unknown>;
    const original = methods[name];
    if (typeof original !== "function") {
        return;
    }

    methods[name] = function (this: NodeInternals, ...args: unknown[]): unknown {
        const before = read?.(this);
        const result: unknown = original.apply(this, args);
        if (read === undefined || read(this) !== before) {
            sceneWrites.count++;
        }

        return result;
    };
}

/** Put the count on Babylon's `Node` prototype, once per page however many copies of this module load. */
function install(): void {
    const proto = SceneNode.prototype as unknown as Record<symbol, unknown>;
    if (proto[INSTALLED] === true) {
        return;
    }

    proto[INSTALLED] = true;
    countSetter(proto, "isVisible", (node) => node._nodeDataStorage._isVisible);
    countSetter(proto, "inheritVisibility", (node) => node._nodeDataStorage._inheritVisibility);
    countSetter(proto, "parent", (node) => node._parentNode);
    countCall(proto, "setEnabled", (node) => node._nodeDataStorage._isEnabled);
    countCall(proto, "_syncParentEnabledState", (node) => node._nodeDataStorage._isParentEnabled);
    countCall(proto, "dispose");
    // A layer mask of 0 keeps a mesh out of every camera's frame (`drawOnlyEnabledMeshes`).
    const meshProto = AbstractMesh.prototype as unknown as Record<symbol, unknown>;
    countSetter(meshProto, "layerMask", (node) => (node as unknown as { layerMask: number }).layerMask);
}

install();
