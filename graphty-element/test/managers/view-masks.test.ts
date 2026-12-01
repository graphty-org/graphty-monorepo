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

/** An edge as the mask pass sees it, on the same terms. */
interface FakeEdge {
    index: number;
    visible: boolean;
    selected: boolean;
    visibleWrites: number;
    isRenderVisible(): boolean;
    setRenderVisible(next: boolean): boolean;
    setSelected(next: boolean): boolean;
}

/**
 * Build an edge that behaves like the real one.
 * @param index - The dense edge index.
 * @returns The fake.
 */
function fakeEdge(index: number): FakeEdge {
    const edge: FakeEdge = {
        index,
        visible: true,
        selected: false,
        visibleWrites: 0,
        isRenderVisible: () => edge.visible,
        setRenderVisible: (next) => {
            if (edge.visible === next) {
                return false;
            }

            edge.visible = next;
            edge.visibleWrites += 1;
            return true;
        },
        setSelected: (next) => {
            const changed = edge.selected !== next;
            edge.selected = next;
            return changed;
        },
    };

    return edge;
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
 * An UpdateManager over fake nodes and edges. The mask pass reaches the data manager and the
 * scene's observables, and nothing else.
 * @param nodes - The nodes, by id.
 * @param edges - The edges, by id.
 * @returns The manager.
 */
function managerOver(nodes: Map<string, FakeNode>, edges: Map<string, FakeEdge>): UpdateManager {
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
 * Masks over a node mask and an edge mask.
 * @param nodeMask - The node mask.
 * @param edgeMask - The edge mask.
 * @param bind - Which of the two the masks are bound as.
 * @returns The masks.
 */
function masksOf(
    nodeMask: ElementMask<NodeId>,
    edgeMask: ElementMask<EdgeId>,
    bind: readonly ("selection" | "visibility")[],
): ViewMasks {
    const source = { nodes: () => nodeMask, edges: () => edgeMask };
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
        const manager = managerOver(nodes, new Map());
        const nodeMask = fullMask<NodeId>(["a", "b", "c"]);
        nodeMask.clear();

        manager.bindViewMasks(masksOf(nodeMask, fullMask<EdgeId>([]), ["selection", "visibility"]));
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
        const edges = new Map([["a:b", fakeEdge(0)]]);
        const manager = managerOver(nodes, edges);
        const nodeMask = fullMask<NodeId>(["a", "b"]);
        const edgeMask = fullMask<EdgeId>(["a:b"]);
        nodeMask.delete(0);
        edgeMask.delete(0);

        manager.bindViewMasks(masksOf(nodeMask, edgeMask, ["visibility"]));
        manager.syncViewMasks();
        assert.equal(nodes.get("a")?.state, "hidden");
        assert.isFalse(edges.get("a:b")?.visible);

        // New render objects, which start drawn, under masks whose versions did not move.
        nodes.set("a", fakeNode(0));
        edges.set("a:b", fakeEdge(0));
        manager.invalidateViewMasks();
        manager.syncViewMasks();

        assert.equal(nodes.get("a")?.state, "hidden");
        assert.equal(nodes.get("a")?.stateWrites, 1);
        assert.isFalse(edges.get("a:b")?.visible);
        assert.equal(edges.get("a:b")?.visibleWrites, 1);
    });

    it("unbinding draws the whole graph again", () => {
        const nodes = new Map([
            ["a", fakeNode(0)],
            ["b", fakeNode(1)],
        ]);
        const edges = new Map([["a:b", fakeEdge(0)]]);
        const manager = managerOver(nodes, edges);
        const nodeMask = fullMask<NodeId>(["a", "b"]);
        const edgeMask = fullMask<EdgeId>(["a:b"]);
        nodeMask.clear();
        edgeMask.clear();

        // Selected: everything, in masks of their own, so unbinding has a highlight to take away.
        manager.bindViewMasks({
            ...masksOf(nodeMask, edgeMask, ["visibility"]),
            ...masksOf(fullMask<NodeId>(["a", "b"]), fullMask<EdgeId>(["a:b"]), ["selection"]),
        });
        manager.syncViewMasks();
        assert.equal(nodes.get("a")?.state, "hidden");
        assert.isFalse(edges.get("a:b")?.visible);
        assert.isTrue(nodes.get("a")?.selected);
        assert.isTrue(edges.get("a:b")?.selected);

        manager.bindViewMasks(null);
        manager.syncViewMasks();

        // Nothing says anything about the masks any more, so nothing is hidden and nothing is
        // highlighted -- not "whatever the last filter said, for ever".
        for (const node of nodes.values()) {
            assert.equal(node.state, "visible");
            assert.isFalse(node.selected);
        }

        for (const edge of edges.values()) {
            assert.isTrue(edge.visible);
            assert.isFalse(edge.selected);
        }
    });
});
