/**
 * Two guards of the renderer's view-mask pass that no element can be brought to show, kept on
 * stand-ins for `Node` and `Edge` that count what the pass asks of them. Everything else the pass
 * does is drawn on a real element in test/browser/view-masks.test.ts.
 *
 * Why stand-ins here (issue #264): a node with no store row exists only for a moment inside a load,
 * which no consumer can hold still; the element binds its masks once and never unbinds them; and
 * every element path that builds new render objects also
 * moves a mask or puts the new object in line itself, so the rewrite that `invalidateViewMasks`
 * forces is never the only thing that draws the right state.
 */

import { INVALID_INDEX } from "@graphty/graph-format";
import { assert, describe, it } from "vitest";

import type { EdgeId, NodeId } from "../../src/catalog/types";
import type { DataManager } from "../../src/managers/DataManager";
import type { GraphContext } from "../../src/managers/GraphContext";
import { UpdateManager, type ViewMasks } from "../../src/managers/UpdateManager";
import type { NodeRenderState } from "../../src/Node";
import { ElementMask, type MaskIdSpace } from "../../src/session/scope/index";
import { Styles } from "../../src/Styles";

/** A node as the mask pass sees it, counting every change it is handed. */
interface FakeNode {
    index: number;
    state: NodeRenderState;
    selected: boolean;
    stateWrites: number;
    getRenderState(): NodeRenderState;
    setRenderState(next: NodeRenderState): boolean;
    setSelected(next: boolean): boolean;
}

/**
 * Build a node that behaves like the real one: a write that changes nothing changes nothing.
 * @param index - The dense node index.
 * @returns The fake.
 */
function fakeNode(index: number): FakeNode {
    const node: FakeNode = {
        index,
        state: "visible",
        selected: false,
        stateWrites: 0,
        getRenderState: () => node.state,
        setRenderState: (next) => {
            if (node.state === next) {
                return false;
            }

            node.state = next;
            node.stateWrites += 1;
            return true;
        },
        setSelected: (next) => {
            const changed = node.selected !== next;
            node.selected = next;
            return changed;
        },
    };

    return node;
}

/**
 * A mask over the ids given, with everything in the set.
 * @param ids - The ids, in row order.
 * @returns The mask.
 */
function fullMask<TId>(ids: readonly TId[]): ElementMask<TId> {
    const space: MaskIdSpace<TId> = { indexOf: (id) => ids.indexOf(id), idOf: (index) => ids[index] };
    const mask = new ElementMask<TId>(() => space, Math.max(1, ids.length));
    mask.grow(ids.length);
    mask.fill();
    return mask;
}

/**
 * An UpdateManager over fake nodes and no edges. The mask pass reaches the data manager and the
 * scene's observables, and nothing else.
 * @param nodes - The nodes, by id.
 * @returns The manager.
 */
function managerOver(nodes: Map<string, FakeNode>): UpdateManager {
    const edges = new Map();
    const dataManager = {
        nodes,
        edges,
        nodeMap: { built: () => nodes.values(), builtOf: (id: string) => nodes.get(id) },
        edgeMap: { builtView: () => edges },
    } as unknown as DataManager;
    const observable = { add: () => null, remove: () => true };
    const scene = {
        onAfterRenderObservable: observable,
        onBeforeRenderObservable: observable,
        onBeforeDrawPhaseObservable: observable,
        onNewMeshAddedObservable: observable,
        onMeshRemovedObservable: observable,
        getEngine: () => ({ onResizeObservable: observable }),
    };
    const graphContext = { getScene: () => scene, getStyles: () => Styles.default() } as unknown as GraphContext;
    return new UpdateManager(null as never, null as never, null as never, dataManager, null as never, graphContext);
}

/**
 * Masks over a node mask, with an empty edge mask.
 * @param nodeMask - The node mask.
 * @param bind - Which of the two the mask is bound as.
 * @returns The masks.
 */
function masksOf(nodeMask: ElementMask<NodeId>, bind: readonly ("selection" | "visibility")[]): ViewMasks {
    const source = { nodes: () => nodeMask, edges: () => fullMask<EdgeId>([]) };
    return Object.fromEntries(bind.map((name) => [name, source]));
}

describe("UpdateManager view-mask guards no element reaches", () => {
    it("draws a record the store has no row for, and never selects it", () => {
        const nodes = new Map([
            ["a", fakeNode(0)],
            ["b", fakeNode(1)],
            ["c", fakeNode(2)],
            ["orphan", fakeNode(INVALID_INDEX)],
        ]);
        const manager = managerOver(nodes);
        const nodeMask = fullMask<NodeId>(["a", "b", "c"]);
        nodeMask.clear();

        manager.bindViewMasks(masksOf(nodeMask, ["selection", "visibility"]));
        manager.syncViewMasks();

        assert.equal(nodes.get("orphan")?.state, "visible");
        assert.isFalse(nodes.get("orphan")?.selected);
        assert.equal(nodes.get("a")?.state, "hidden");
    });

    it("rewrites everything after the render objects are invalidated", () => {
        const nodes = new Map([
            ["a", fakeNode(0)],
            ["b", fakeNode(1)],
        ]);
        const manager = managerOver(nodes);
        const nodeMask = fullMask<NodeId>(["a", "b"]);
        nodeMask.delete(0);

        manager.bindViewMasks(masksOf(nodeMask, ["visibility"]));
        manager.syncViewMasks();
        assert.equal(nodes.get("a")?.state, "hidden");

        // New render objects, which start drawn, under masks whose versions did not move.
        nodes.set("a", fakeNode(0));
        manager.invalidateViewMasks();
        manager.syncViewMasks();

        assert.equal(nodes.get("a")?.state, "hidden");
        assert.equal(nodes.get("a")?.stateWrites, 1);
    });

    it("unbinding draws the whole graph again", () => {
        const nodes = new Map([
            ["a", fakeNode(0)],
            ["b", fakeNode(1)],
        ]);
        const manager = managerOver(nodes);
        const nodeMask = fullMask<NodeId>(["a", "b"]);
        nodeMask.clear();

        manager.bindViewMasks(masksOf(nodeMask, ["selection", "visibility"]));
        manager.syncViewMasks();
        assert.equal(nodes.get("a")?.state, "hidden");

        manager.bindViewMasks(null);
        manager.syncViewMasks();

        // Nothing says anything about the masks any more, so nothing is hidden and nothing is
        // highlighted -- not "whatever the last filter said, for ever".
        for (const node of nodes.values()) {
            assert.equal(node.state, "visible");
            assert.isFalse(node.selected);
        }
    });
});
