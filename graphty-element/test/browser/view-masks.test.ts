/**
 * The renderer honoring the session's two masks, on a real element: which render state each node
 * and edge lands in for a filter and a selection, that `showContext` draws a filtered-out node
 * faintly instead of not at all, and that the pass is a delta -- a node whose state did not move is
 * never changed, and frames over unchanged masks change nothing.
 *
 * Changes are counted on the real `Node` and `Edge`: a `setRenderState`, `setRenderVisible` or
 * `setSelected` call that answered true is one that changed what is drawn. A node with no store row
 * yet is a moment inside a load no consumer can hold still, so the pass's guard for one is not
 * driven here.
 */
import "../../src/graphty-element";

import { afterEach, assert, describe, it, type MockInstance, vi } from "vitest";

import type { Graphty } from "../../index.js";
import { Edge } from "../../src/Edge";
import { Node } from "../../src/Node";

const DATA = {
    nodes: [{ id: "a" }, { id: "b" }, { id: "c" }],
    edges: [
        { src: "a", dst: "b" },
        { src: "b", dst: "c" },
    ],
};

let mounted: Graphty | null = null;

afterEach(() => {
    vi.restoreAllMocks();
    mounted?.remove();
    mounted = null;
});

/**
 * A three-node path, drawn by objects so every node and edge has its own `Node` and `Edge`.
 * @returns The element.
 */
async function pathElement(): Promise<Graphty> {
    const element = document.createElement("graphty-element");
    element.renderPath = "objects";
    // Off, so showContext draws the context nodes it asks for.
    element.workingGraph = false;
    element.style.width = "400px";
    element.style.height = "300px";
    element.style.display = "block";
    document.body.appendChild(element);
    mounted = element;
    await element.updateComplete;
    await vi.waitFor(() => {
        assert.isTrue(element.graph.initialized, "the element initialised its graph");
    });
    await element.graph.setLayout("circular");
    element.dataSource = "json";
    element.dataSourceConfig = { data: JSON.stringify(DATA) };
    await drawn(element);
    return element;
}

/**
 * Wait for what the masks say to reach the picture.
 * @param element - The element.
 */
async function drawn(element: Graphty): Promise<void> {
    await element.waitForSettled();
    await element.waitForStableFrame();
}

/**
 * The node with an id.
 * @param element - The element.
 * @param id - The id.
 * @returns The node.
 */
function nodeOf(element: Graphty, id: string): Node {
    const node = element.graph.getDataManager().nodes.get(id);
    assert.isDefined(node, `node ${id}`);
    return node;
}

/**
 * The edge between two nodes.
 * @param element - The element.
 * @param src - Its source.
 * @param dst - Its target.
 * @returns The edge.
 */
function edgeOf(element: Graphty, src: string, dst: string): Edge {
    const edge = [...element.graph.getDataManager().edges.values()].find(
        (each) => each.srcId === src && each.dstId === dst,
    );
    assert.isDefined(edge, `edge ${src}-${dst}`);
    return edge;
}

/**
 * The objects a spied method changed: the calls that answered true.
 * @param spy - The spy.
 * @returns Each changed object, once per change.
 */
function changed<T>(spy: MockInstance): T[] {
    return spy.mock.contexts.filter((_, at) => spy.mock.results[at]?.value === true) as T[];
}

/**
 * Spy on every write the mask pass can make.
 * @returns The spies.
 */
function spyOnWrites(): {
    nodeState: MockInstance;
    nodeSelected: MockInstance;
    edgeVisible: MockInstance;
    edgeSelected: MockInstance;
} {
    return {
        nodeState: vi.spyOn(Node.prototype, "setRenderState"),
        nodeSelected: vi.spyOn(Node.prototype, "setSelected"),
        edgeVisible: vi.spyOn(Edge.prototype, "setRenderVisible"),
        edgeSelected: vi.spyOn(Edge.prototype, "setSelected"),
    };
}

describe("the renderer follows the view masks", () => {
    it("draws everything and highlights nothing with no filter and no selection, and frames change nothing", async () => {
        const element = await pathElement();
        const writes = spyOnWrites();
        await element.waitForStableFrame();
        await element.waitForStableFrame();

        for (const id of ["a", "b", "c"]) {
            assert.strictEqual(nodeOf(element, id).getRenderState(), "visible");
            assert.isFalse(nodeOf(element, id).isSelected());
        }

        for (const spy of Object.values(writes)) {
            assert.lengthOf(changed(spy), 0);
        }
    });

    it("hides the nodes and edges a filter leaves out", async () => {
        const element = await pathElement();
        await element.session.visibility.set({ kind: "member", of: { nodes: ["a", "c"] } });
        await drawn(element);

        assert.strictEqual(nodeOf(element, "a").getRenderState(), "visible");
        assert.strictEqual(nodeOf(element, "b").getRenderState(), "hidden");
        assert.strictEqual(nodeOf(element, "c").getRenderState(), "visible");
        assert.isFalse(edgeOf(element, "a", "b").isRenderVisible());
        assert.isFalse(edgeOf(element, "b", "c").isRenderVisible());
    });

    it("draws a filtered-out node faintly instead of not at all when showContext is on", async () => {
        const element = await pathElement();
        await element.session.visibility.set({ kind: "member", of: { nodes: ["a", "c"] } });
        await drawn(element);
        assert.strictEqual(nodeOf(element, "b").getRenderState(), "hidden");

        element.session.visibility.showContext = true;
        await drawn(element);
        assert.strictEqual(nodeOf(element, "b").getRenderState(), "context");
        // Still filtered out as far as the data scope is concerned: a context node is drawn, not visible.
        assert.isFalse(element.session.visibility.isVisible("b"));
    });

    it("highlights exactly what the selection holds", async () => {
        const element = await pathElement();
        const bc = edgeOf(element, "b", "c");
        await element.session.selection.apply({ nodes: ["c"], edges: [bc.id] });
        await drawn(element);

        assert.isFalse(nodeOf(element, "a").isSelected());
        assert.isFalse(nodeOf(element, "b").isSelected());
        assert.isTrue(nodeOf(element, "c").isSelected());
        assert.isFalse(edgeOf(element, "a", "b").isSelected());
        assert.isTrue(bc.isSelected());
    });

    it("changes nothing on frames after the masks were drawn", async () => {
        const element = await pathElement();
        await element.session.visibility.set({ kind: "member", of: { nodes: ["b", "c"] } });
        await drawn(element);
        const writes = spyOnWrites();

        await element.waitForStableFrame();
        await element.waitForStableFrame();

        assert.strictEqual(nodeOf(element, "a").getRenderState(), "hidden");
        for (const spy of Object.values(writes)) {
            assert.lengthOf(changed(spy), 0);
        }
    });

    it("changes only the nodes whose state moved", async () => {
        const element = await pathElement();
        await element.session.visibility.set({ kind: "member", of: { nodes: ["a", "b", "c"] } });
        await drawn(element);
        const writes = spyOnWrites();

        await element.session.visibility.set({ kind: "member", of: { nodes: ["a", "b"] } });
        await drawn(element);

        assert.deepStrictEqual(
            changed<Node>(writes.nodeState).map((node) => node.id),
            ["c"],
        );
        assert.deepStrictEqual(
            changed<Edge>(writes.edgeVisible).map((edge) => `${String(edge.srcId)}-${String(edge.dstId)}`),
            ["b-c"],
        );
    });

    it("shows a node again on the same object and row, with no layout run", async () => {
        const element = await pathElement();
        const b = nodeOf(element, "b");
        const row = b.index;
        await element.session.visibility.set({ kind: "member", of: { nodes: ["a", "c"] } });
        await drawn(element);
        assert.strictEqual(b.getRenderState(), "hidden");

        const engine = element.graph.getLayoutManager().layoutEngine;
        const { x, y } = b.mesh.position;
        await element.session.visibility.set(null);
        await drawn(element);

        assert.strictEqual(nodeOf(element, "b"), b, "the same render object");
        assert.strictEqual(b.getRenderState(), "visible");
        assert.strictEqual(b.index, row);
        assert.strictEqual(element.graph.getLayoutManager().layoutEngine, engine, "no layout was built");
        assert.deepStrictEqual([b.mesh.position.x, b.mesh.position.y], [x, y], "it was not placed again");
    });

    it("draws the filter on the new render objects a reload builds", async () => {
        const element = await pathElement();
        await element.session.visibility.set({ kind: "member", of: { nodes: ["b", "c"] } });
        await drawn(element);
        const before = nodeOf(element, "a");
        assert.strictEqual(before.getRenderState(), "hidden");

        // A dataset boundary: the same ids on new render objects, which start drawn.
        element.dataSourceConfig = { data: JSON.stringify(DATA) };
        await drawn(element);

        const after = nodeOf(element, "a");
        assert.notStrictEqual(after, before, "the reload built new render objects");
        assert.strictEqual(after.getRenderState(), "hidden");
        assert.strictEqual(nodeOf(element, "b").getRenderState(), "visible");
    });

    it("draws a node added under a filter that leaves it out as hidden, though the mask's members did not move", async () => {
        const element = await pathElement();
        await element.session.visibility.set({ kind: "member", of: { nodes: ["a", "b", "c"] } });
        await drawn(element);

        // A new render object starts drawn; the mask only grows by a row outside its set (issue #2953).
        await element.session.data.addNodes([{ id: "d" }]);
        await drawn(element);

        assert.isFalse(element.session.visibility.isVisible("d"));
        assert.strictEqual(nodeOf(element, "d").getRenderState(), "hidden");
        assert.strictEqual(nodeOf(element, "a").getRenderState(), "visible");
    });

    it("draws the whole graph again once the filter and the selection are cleared", async () => {
        const element = await pathElement();
        await element.session.visibility.set({ kind: "member", of: { nodes: [] } });
        await element.session.selection.apply({ nodes: ["a", "b", "c"] });
        await drawn(element);
        assert.strictEqual(nodeOf(element, "a").getRenderState(), "hidden");

        await element.session.visibility.set(null);
        element.session.selection.clear();
        await drawn(element);

        // Nothing says anything about the masks any more, so nothing is hidden and nothing is
        // highlighted -- not "whatever the last filter said, for ever".
        for (const id of ["a", "b", "c"]) {
            assert.strictEqual(nodeOf(element, id).getRenderState(), "visible");
            assert.isFalse(nodeOf(element, id).isSelected());
        }

        for (const edge of element.graph.getDataManager().edges.values()) {
            assert.isTrue(edge.isRenderVisible());
        }
    });
});
