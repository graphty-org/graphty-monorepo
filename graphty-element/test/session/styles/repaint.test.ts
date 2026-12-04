/**
 * What the repaint paints, and -- just as load-bearing -- what it refuses to touch.
 *
 * Every assertion about a COUNT here is a correctness assertion and a cost assertion at the same
 * time. "Adding a layer over three nodes repaints three nodes" is what stops an algorithm's layer
 * painting the whole graph, and it is also the reason a single-layer edit fits in a frame. The
 * budget itself is asserted next door, in `repaint.bench.test.ts`.
 */

import { afterEach, assert, describe, it } from "vitest";

import { addPastedShaderSource, shaderDescriptor } from "../../../src/catalog/shaderRegistry";
import type { LayerSpec, Path } from "../../../src/catalog/types";
import { listItemAddress } from "../../../src/session/styles/channels";
import {
    type CompiledLayer,
    createStylesApi,
    type ElementLayerSpec,
    type SessionStylesApi,
    type StyleChange,
} from "../../../src/session/styles/index";
import {
    channelRole,
    createStyleInterner,
    internCounters,
    meshChannelsFor,
    type StyleRole,
} from "../../../src/session/styles/intern";
import type { SelectorSource } from "../../../src/session/styles/predicate";
import {
    createLayerRepaint,
    type RepaintEngine,
    type RepaintProblem,
    type RepaintSources,
    type ResolvedStyle,
} from "../../../src/session/styles/repaint";
import { quietContext } from "../helpers";

/** One element's columns, keyed by the path a selector or a binding names. */
type Row = Readonly<Record<Path, unknown>>;

/**
 * Six nodes, arranged so that every case has an element in it: three a community run measured,
 * four a centrality run measured, and two that no run measured at all.
 */
const NODES: readonly Row[] = [
    { "data.kind": "host", "data.weight": 0, "results.louvain.group": "a", "results.betweenness.score": 0 },
    { "data.kind": "host", "data.weight": 4, "results.louvain.group": "b", "results.betweenness.score": 4 },
    { "data.kind": "switch", "data.weight": 8, "results.louvain.group": "a", "results.betweenness.score": 8 },
    { "data.kind": "switch", "data.weight": 12, "results.betweenness.score": 12 },
    { "data.kind": "host" },
    { "data.kind": "switch" },
];

/** Which nodes each run measured, which is what a `has` selector walks instead of the node list. */
const MEASURED: Readonly<Record<Path, readonly number[]>> = {
    "results.louvain.group": [0, 1, 2],
    "results.betweenness.score": [0, 1, 2, 3],
};

/** The element's own layer, seeded at the bottom of every stack below. */
const ELEMENT_BASE: ElementLayerSpec = {
    name: "Default",
    source: { by: "element", reason: "default" },
    selector: { match: "everything" },
    set: { "node.color": "#333333" },
};

interface Harness {
    /** The engine under test. */
    readonly engine: RepaintEngine;
    /** The stack it paints from. */
    readonly styles: SessionStylesApi;
    /** Every change announcement, which is where the painted counts arrive. */
    readonly changes: StyleChange[];
    /** Every node index whose columns were read, in the order they were read. */
    readonly reads: number[];
    /** Paint every element from the whole stack, as a first draw does. */
    paintAll(): Promise<{ nodes: number; edges: number }>;
    /** The stack, compiled. */
    stack(): readonly CompiledLayer[];
}

/**
 * A session of six nodes and no edges, with a repaint bound to it.
 * @param rows - The node columns. Defaults to {@link NODES}.
 * @param extra - Anything to override on the repaint's sources.
 * @returns The harness.
 */
function makeHarness(rows: readonly Row[] = NODES, extra: Partial<RepaintSources> = {}): Harness {
    const changes: StyleChange[] = [];
    const reads: number[] = [];

    const elements: SelectorSource = {
        nodeValue: (index, path) => {
            reads.push(index);

            return rows[index]?.[path];
        },
        edgeValue: () => undefined,
        nodeIdOf: (index) => `n${String(index)}`,
        edgeIdOf: (index) => `e${String(index)}`,
    };

    const engine = createLayerRepaint({
        nodeCount: () => rows.length,
        edgeCount: () => 0,
        elements,
        measured: (path, target) => (target === "node" ? MEASURED[path] : undefined),
        ...extra,
    });

    const styles = createStylesApi({
        elements,
        base: [ELEMENT_BASE],
        repaint: engine.repaint,
        // The real wiring: the stack reads what the pass prepared, so `legend()` and `explain()`
        // are exercised here through the same seam a session uses rather than through a stub.
        encoding: engine.encoding,
        onChange: (change) => {
            changes.push(change);
        },
    });

    return {
        engine,
        styles,
        changes,
        reads,
        paintAll: () => engine.repaintAll(styles.compiled(), quietContext()),
        stack: () => styles.compiled(),
    };
}

/** The color one node is painted, as a hex string, or "unpainted". */
function colorOf(engine: RepaintEngine, index: number): string {
    const style: ResolvedStyle = engine.styleOf("node", index);

    return style["node.color"]?.hex ?? "unpainted";
}

/** How much the last edit painted. */
function paintedNodes(harness: Harness): number {
    return harness.changes[harness.changes.length - 1]?.painted?.nodes ?? -1;
}

describe("a layer a pass already painted (issue #5897)", () => {
    // A layer's use names a project shader; this harness has no session, so it stands in for a
    // project that holds a copy of the catalog's uncertainty-aura.
    let stopProject: (() => void) | undefined;
    afterEach(() => stopProject?.());

    it("is not applied a second time by the repaint its own add asks for", async () => {
        stopProject = addPastedShaderSource({
            descriptor: (id) => (id === "uncertainty-aura" ? shaderDescriptor(id) : undefined),
            ids: () => ["uncertainty-aura"],
        });
        const h = makeHarness();
        await h.paintAll();
        await h.styles.add({
            name: "Aura",
            selector: { match: "everything" },
            set: { "node.shaders": [{ shader: "uncertainty-aura" }] },
        });
        const stack = h.stack();
        const fromIndex = stack.length - 1;

        // Graph passes read the stack as written, so one can paint a layer before its add's own pass.
        await h.engine.repaint(
            { reason: "add", edits: [{ previous: null, next: stack[fromIndex] }], stack, fromIndex },
            quietContext(),
        );

        assert.lengthOf(h.engine.styleOf("node", 0)["node.shaders"] ?? [], 1);
    });
});

describe("what a repaint paints", () => {
    it("paints every element a layer that selects everything matches", async () => {
        const harness = makeHarness();
        const report = await harness.paintAll();

        assert.strictEqual(report.nodes, NODES.length);
        assert.strictEqual(colorOf(harness.engine, 0), "#333333");
        assert.strictEqual(colorOf(harness.engine, 5), "#333333");
    });

    it("paints only the elements a run measured", async () => {
        const harness = makeHarness();

        await harness.paintAll();
        await harness.styles.add({
            name: "Communities",
            selector: { match: "has", path: "results.louvain.group" },
            set: { "node.color": "#ff0000" },
        });

        assert.strictEqual(paintedNodes(harness), 3);
        assert.strictEqual(colorOf(harness.engine, 0), "#ff0000");
        assert.strictEqual(colorOf(harness.engine, 2), "#ff0000");
        assert.strictEqual(colorOf(harness.engine, 3), "#333333", "node 3 was not in the run");
        assert.strictEqual(colorOf(harness.engine, 5), "#333333", "node 5 was not in the run");
    });

    it("leaves an element the encoding has nothing to say about to the layers beneath it", async () => {
        const harness = makeHarness();

        await harness.paintAll();
        await harness.styles.add({
            name: "Weight",
            selector: { match: "everything" },
            encode: { "node.color": { by: "data.weight", scale: "linear", palette: "viridis" } },
        });

        // Every node is repainted, because the selector says so -- but the two that carry no
        // weight are not PAINTED, because "skip" is what a missing value defaults to.
        assert.strictEqual(paintedNodes(harness), NODES.length);
        assert.notStrictEqual(colorOf(harness.engine, 0), "#333333");
        assert.strictEqual(colorOf(harness.engine, 4), "#333333");
        assert.strictEqual(colorOf(harness.engine, 5), "#333333");
    });

    it("lets the layer later in the stack win the channel both write", async () => {
        const harness = makeHarness();

        await harness.paintAll();
        await harness.styles.add({
            name: "Lower",
            selector: { match: "everything" },
            set: { "node.color": "#00ff00" },
        });
        await harness.styles.add({
            name: "Upper",
            selector: { match: "expression", where: 'data.kind == `"switch"`' },
            set: { "node.color": "#0000ff" },
        });

        assert.strictEqual(colorOf(harness.engine, 0), "#00ff00");
        assert.strictEqual(colorOf(harness.engine, 2), "#0000ff");
    });

    it("paints nothing for a layer that is disabled, while still repainting what it covered", async () => {
        const harness = makeHarness();

        await harness.paintAll();
        const layer = await harness.styles.add({
            name: "Communities",
            selector: { match: "has", path: "results.louvain.group" },
            set: { "node.color": "#ff0000" },
        });

        assert.strictEqual(colorOf(harness.engine, 0), "#ff0000");

        await harness.styles.update(layer.id, { enabled: false });

        assert.strictEqual(paintedNodes(harness), 3, "the elements it had covered are repainted");
        assert.strictEqual(colorOf(harness.engine, 0), "#333333");
    });
});

describe("one list item, overridden from above", () => {
    it("paints only that item of the list beneath", async () => {
        const h = makeHarness();
        await h.paintAll();
        await h.styles.add({
            name: "Pie",
            selector: { match: "everything" },
            set: { "node.pieColors": "#111111 #222222 #333333" },
        });
        await h.styles.add({
            name: "Slice",
            selector: { match: "everything" },
            encode: { [listItemAddress("node.pieColors", 1)]: { value: "#ff0000" } },
        });

        assert.strictEqual(h.engine.styleOf("node", 0)["node.pieColors"], "#111111 #ff0000 #333333");
    });

    it("paints a share or an opacity item over a number list left unset, per node", async () => {
        const h = makeHarness();
        await h.paintAll();
        // Typed apart: a computed key widens an inline range to number[].
        const range: [number, number] = [0.2, 0.8];
        await h.styles.add({
            name: "Stripes",
            selector: { match: "everything" },
            set: { "node.stripeColors": "#111111 #222222" },
            encode: {
                [listItemAddress("node.stripeSizes", 0)]: { by: "data.weight", scale: "linear", range },
                [listItemAddress("node.stripeOpacities", 1)]: { value: 0.5 },
            },
        });

        // The shares list is unset: its first item comes from each node's weight, the second stays unset.
        assert.strictEqual(h.engine.styleOf("node", 0)["node.stripeSizes"], "0.2");
        assert.strictEqual(h.engine.styleOf("node", 3)["node.stripeSizes"], "0.8");
        // The opacities list is unset: the first item stays unset (the "auto" placeholder) and the second is 0.5.
        assert.strictEqual(h.engine.styleOf("node", 0)["node.stripeOpacities"], "auto 0.5");
    });
});

describe("an edit repaints a dirty set, not the graph", () => {
    it("repaints nothing for a layer that matches nothing", async () => {
        const harness = makeHarness();

        await harness.paintAll();
        await harness.styles.add({
            name: "Nothing",
            selector: { match: "ids", nodes: [] },
            set: { "node.color": "#ff0000" },
        });

        assert.strictEqual(paintedNodes(harness), 0);
    });

    it("repaints the elements the previous version matched as well as the new one", async () => {
        const harness = makeHarness();

        await harness.paintAll();
        const layer = await harness.styles.add({
            name: "Moving",
            selector: { match: "has", path: "results.louvain.group" },
            set: { "node.color": "#ff0000" },
        });

        await harness.styles.update(layer.id, { selector: { match: "ids", nodes: ["n3"] } });

        // Three it used to match, one it matches now, none of them shared.
        assert.strictEqual(paintedNodes(harness), 4);
        assert.strictEqual(colorOf(harness.engine, 0), "#333333", "it lost the paint it had");
        assert.strictEqual(colorOf(harness.engine, 3), "#ff0000");
    });

    it("gives an element back what the layers beneath it painted when a layer is removed", async () => {
        const harness = makeHarness();

        await harness.paintAll();
        const layer = await harness.styles.add({
            name: "Communities",
            selector: { match: "has", path: "results.louvain.group" },
            set: { "node.color": "#ff0000" },
        });

        assert.strictEqual(colorOf(harness.engine, 1), "#ff0000");

        await harness.styles.remove(layer.id);

        assert.strictEqual(paintedNodes(harness), 3);
        assert.strictEqual(colorOf(harness.engine, 1), "#333333");
    });

    it("runs the layers beneath a new one over an element nothing has painted yet", async () => {
        // No first draw: these elements have never had the stack applied. A layer added on top
        // of an already-painted element may skip what is beneath it, and this one may not --
        // there is nothing underneath to skip over.
        const harness = makeHarness();

        await harness.styles.add({
            name: "Sizes",
            selector: { match: "has", path: "results.louvain.group" },
            set: { "node.size": 3 },
        });

        assert.deepStrictEqual(Object.keys(harness.engine.styleOf("node", 0)).sort(), ["node.color", "node.size"]);
        assert.strictEqual(colorOf(harness.engine, 0), "#333333", "the base layer ran too");
    });

    it("runs the whole stack again for a layer inserted underneath another", async () => {
        const harness = makeHarness();

        await harness.paintAll();
        const top = await harness.styles.add({
            name: "Top",
            selector: { match: "ids", nodes: ["n0"] },
            set: { "node.color": "#0000ff" },
        });

        await harness.styles.add(
            {
                name: "Slid underneath",
                selector: { match: "ids", nodes: ["n0", "n1"] },
                set: { "node.color": "#00ff00" },
            },
            { below: top.id },
        );

        assert.strictEqual(colorOf(harness.engine, 0), "#0000ff", "the layer above still wins");
        assert.strictEqual(colorOf(harness.engine, 1), "#00ff00");
    });

    it("never reads a column for an element outside the dirty set", async () => {
        const harness = makeHarness();

        await harness.paintAll();
        harness.reads.length = 0;

        await harness.styles.add({
            name: "Communities",
            selector: { match: "has", path: "results.louvain.group" },
            set: { "node.color": "#ff0000" },
        });

        assert.isNotEmpty(harness.reads);
        assert.deepStrictEqual(
            [...new Set(harness.reads)].sort((left, right) => left - right),
            [0, 1, 2],
            "the three the run measured, and no others",
        );
    });

    it("iterates the run's measured column rather than the element list", async () => {
        // Every node above ten is a landmine: an implementation that walks the node list to find
        // what a run-bound layer matches steps on one. That a run-bound layer iterates the run's
        // measured column is stated here as a test rather than as an ambition.
        const measured = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
        const elements: SelectorSource = {
            nodeValue: (index, path) => {
                if (index >= measured.length) {
                    throw new Error(`the repaint read node ${String(index)}, which no run measured`);
                }

                return path === "results.pagerank.score" ? index : undefined;
            },
            edgeValue: () => undefined,
            nodeIdOf: (index) => `n${String(index)}`,
        };

        const engine = createLayerRepaint({
            nodeCount: () => 50_000,
            edgeCount: () => 0,
            elements,
            measured: (path) => (path === "results.pagerank.score" ? measured : undefined),
        });
        const styles = createStylesApi({ elements, repaint: engine.repaint });

        await styles.add({
            name: "PageRank",
            selector: { match: "has", path: "results.pagerank.score" },
            encode: { "node.size": { by: "results.pagerank.score", scale: "linear", range: [1, 4] } },
        });

        assert.strictEqual(engine.styleOf("node", 0)["node.size"], 1);
        assert.strictEqual(engine.styleOf("node", 9)["node.size"], 4);
        assert.isUndefined(engine.styleOf("node", 10)["node.size"]);
    });
});

describe("style identity", () => {
    it("does not mint a source mesh per colour", async () => {
        const harness = makeHarness();

        await harness.paintAll();
        await harness.styles.add({
            name: "Betweenness",
            selector: { match: "has", path: "results.betweenness.score" },
            encode: { "node.color": { by: "results.betweenness.score", scale: "linear", palette: "viridis" } },
        });

        const colors = new Set([0, 1, 2, 3].map((index) => colorOf(harness.engine, index)));

        assert.isAbove(colors.size, 1, "the ramp really did paint different colours");
        assert.strictEqual(harness.engine.meshCount("node"), 1, "colour is per-instance state");
    });

    it("mints one source mesh per distinct shape", async () => {
        const harness = makeHarness();

        await harness.paintAll();
        await harness.styles.add({
            name: "Hosts",
            selector: { match: "expression", where: 'data.kind == `"host"`' },
            set: { "node.shape": "box" },
        });
        await harness.styles.add({
            name: "Switches",
            selector: { match: "expression", where: 'data.kind == `"switch"`' },
            set: { "node.shape": "cylinder" },
        });

        // Three: the default an unpainted element keeps, plus one per shape.
        assert.strictEqual(harness.engine.meshCount("node"), 3);
        assert.strictEqual(harness.engine.meshKeyOf("node", 0), harness.engine.meshKeyOf("node", 1));
        assert.notStrictEqual(harness.engine.meshKeyOf("node", 0), harness.engine.meshKeyOf("node", 2));
        assert.deepStrictEqual(harness.engine.meshStyleOf("node", harness.engine.meshKeyOf("node", 0)), {
            "node.shape": "box",
        });
    });

    it("gives an arrow-headed edge and an arrow-tailed edge two source meshes", async () => {
        // An edge has TWO numeric mesh channels, width and animation speed, so the channels after
        // them sit at a different place in the interned sequence depending on which of the two an
        // edge carries. These two styles both folded to the same sequence before a number was
        // announced by a tag of its own, and the second edge was drawn from the first's mesh --
        // with its arrow on the wrong end.
        const elements: SelectorSource = {
            nodeValue: () => undefined,
            edgeValue: () => undefined,
            nodeIdOf: (index) => `n${String(index)}`,
            edgeIdOf: (index) => `e${String(index)}`,
        };
        const engine = createLayerRepaint({ nodeCount: () => 0, edgeCount: () => 2, elements });
        const styles = createStylesApi({ elements, repaint: engine.repaint });

        await styles.add({
            name: "Head",
            target: "edge",
            selector: { match: "ids", edges: ["e0"] },
            set: { "edge.width": 0, "edge.arrowHead": "normal" },
        });
        await styles.add({
            name: "Tail",
            target: "edge",
            selector: { match: "ids", edges: ["e1"] },
            set: { "edge.animationSpeed": 0, "edge.arrowTail": "normal" },
        });

        const head = engine.meshKeyOf("edge", 0);
        const tail = engine.meshKeyOf("edge", 1);

        assert.notStrictEqual(head, tail);
        assert.deepStrictEqual(engine.meshStyleOf("edge", head), { "edge.width": 0, "edge.arrowHead": "normal" });
        assert.deepStrictEqual(engine.meshStyleOf("edge", tail), {
            "edge.arrowTail": "normal",
            "edge.animationSpeed": 0,
        });
    });

    it("forgets a source mesh no element is drawn from any more", async () => {
        // Every edit to a mesh-keying channel mints a key. Only the keys some element is still
        // drawn from may be kept, or a session that edits a size a hundred times holds a hundred
        // source meshes for a picture that has two.
        const harness = makeHarness();
        await harness.paintAll();
        const layer = await harness.styles.add({
            name: "Size",
            selector: { match: "everything" },
            set: { "node.size": 1 },
        });
        const seen = [harness.engine.meshKeyOf("node", 0)];

        for (let size = 2; size <= 6; size++) {
            await harness.styles.update(layer.id, { set: { "node.size": size } });

            const key = harness.engine.meshKeyOf("node", 0);

            assert.notInclude(seen, key, "a released key is never handed out again for another look");
            assert.isUndefined(harness.engine.meshStyleOf("node", seen[seen.length - 1]));
            seen.push(key);
            // Two: the default an unpainted element keeps, and the size every node has now.
            assert.strictEqual(harness.engine.meshCount("node"), 2, `after setting the size to ${String(size)}`);
            assert.deepStrictEqual(harness.engine.meshStyleOf("node", key), { "node.size": size });
        }

        await harness.styles.remove(layer.id);

        assert.strictEqual(harness.engine.meshKeyOf("node", 0), 0);
        assert.strictEqual(harness.engine.meshCount("node"), 1, "only the default is left");
    });

    it("releases the keys of elements that are gone", async () => {
        const rows: Row[] = [...NODES];
        const harness = makeHarness(rows);
        await harness.styles.add({
            name: "Shapes",
            selector: { match: "expression", where: 'data.kind == `"switch"`' },
            set: { "node.shape": "box" },
        });

        assert.strictEqual(harness.engine.meshCount("node"), 2);

        // Only hosts are left, so nothing is drawn as a box any more.
        rows.splice(0, rows.length, NODES[0], NODES[1]);
        await harness.paintAll();

        assert.strictEqual(harness.engine.meshCount("node"), 1);
    });

    it("keeps colour, opacity and labels out of a mesh's identity", () => {
        const colorRole: StyleRole = channelRole("node.color");

        assert.strictEqual(colorRole, "instance");
        assert.strictEqual(channelRole("node.opacity"), "instance");
        assert.strictEqual(channelRole("edge.color"), "instance");
        assert.strictEqual(channelRole("node.label"), "content");
        assert.strictEqual(channelRole("node.shape"), "mesh");
        assert.strictEqual(channelRole("node.size"), "mesh");

        for (const channel of meshChannelsFor("node")) {
            assert.strictEqual(channelRole(channel), "mesh");
        }

        assert.notInclude([...meshChannelsFor("node")], "node.color");
        assert.notInclude([...meshChannelsFor("edge")], "edge.color");
    });
});

describe("a uniform mesh-key fill (cosmos-gap G6)", () => {
    /**
     * Paint every node one shape under the fill switch, and count the interner's comparisons.
     * @param fill - What `uniformFill` reads.
     * @param rows - The node columns.
     * @returns The harness and the comparisons the last edit cost.
     */
    async function paintShapes(
        fill: boolean,
        rows: readonly Row[] = NODES,
    ): Promise<{ h: Harness; compared: number; id: string }> {
        const h = makeHarness(rows, { uniformFill: () => fill });

        await h.paintAll();
        const before = internCounters.comparisons;
        const layer = await h.styles.add({
            name: "Boxes",
            selector: { match: "everything" },
            set: { "node.shape": "box" },
        });

        return { h, compared: internCounters.comparisons - before, id: layer.id };
    }

    it("interns one sequence when every mesh channel is constant", async () => {
        const rows: Row[] = Array.from({ length: 40 }, () => ({ "data.kind": "host" }));
        const off = await paintShapes(false, rows);
        const on = await paintShapes(true, rows);

        // Per row, every row after the first looks its sequence up and compares it once.
        assert.isAtLeast(off.compared, 39);
        assert.isAtMost(on.compared, 1);

        for (const { h } of [off, on]) {
            const key = h.engine.meshKeyOf("node", 0);

            assert.deepStrictEqual(h.engine.meshStyleOf("node", key), { "node.shape": "box" });
            assert.isTrue(rows.every((_, index) => h.engine.meshKeyOf("node", index) === key));
            assert.strictEqual(h.engine.meshCount("node"), 2);
        }
    });

    it("never shares a mesh between an effect switched off and a transparent colour", async () => {
        for (const transparent of ["#00000000", "rgba(0,0,0,0)", "transparent"]) {
            const keys = [];

            for (const fill of [false, true]) {
                const h = makeHarness(NODES, { uniformFill: () => fill });

                await h.styles.add({
                    name: "Off",
                    selector: { match: "expression", where: 'data.kind == `"host"`' },
                    set: { "node.glow": "none" },
                });
                await h.styles.add({
                    name: "Clear",
                    selector: { match: "expression", where: 'data.kind == `"switch"`' },
                    set: { "node.glow": transparent },
                });
                await h.paintAll();
                keys.push(NODES.map((_, index) => h.engine.meshKeyOf("node", index)));
            }

            assert.deepStrictEqual(keys[1], keys[0], transparent);
            assert.notStrictEqual(keys[0][0], keys[0][2], transparent);
        }
    });

    it("keeps the per-row path for a shape that follows the data", async () => {
        const h = makeHarness(NODES, { uniformFill: () => true });

        await h.paintAll();
        await h.styles.add({
            name: "Hosts",
            selector: { match: "expression", where: 'data.kind == `"host"`' },
            set: { "node.shape": "box" },
        });
        await h.styles.add({
            name: "Switches",
            selector: { match: "expression", where: 'data.kind == `"switch"`' },
            set: { "node.shape": "cylinder" },
        });

        assert.strictEqual(h.engine.meshCount("node"), 3);
        assert.strictEqual(h.engine.meshKeyOf("node", 0), h.engine.meshKeyOf("node", 1));
        assert.notStrictEqual(h.engine.meshKeyOf("node", 0), h.engine.meshKeyOf("node", 2));
        assert.deepStrictEqual(h.engine.meshStyleOf("node", h.engine.meshKeyOf("node", 2)), {
            "node.shape": "cylinder",
        });
    });

    it("moves every row back to the default mesh when the shape is taken away", async () => {
        const { h, id } = await paintShapes(true);

        await h.styles.remove(id);

        assert.isTrue(NODES.every((_, index) => h.engine.meshKeyOf("node", index) === 0));
        assert.strictEqual(h.engine.meshCount("node"), 1);
    });
});

describe("the interner behind a mesh key", () => {
    it("gives one key to two identical sequences and mints the style once", () => {
        const interner = createStyleInterner<{ mark: number }>();
        let mints = 0;

        /**
         * Intern one shape-and-size pair.
         * @param shape - The shape.
         * @param size - The size.
         * @returns The key.
         */
        const intern = (shape: string, size: number): number => {
            interner.begin();
            interner.pushText(shape);
            interner.pushNumber(size);

            return interner.end(() => {
                mints++;

                return { mark: mints };
            });
        };

        const first = intern("box", 2);

        assert.strictEqual(intern("box", 2), first);
        assert.notStrictEqual(intern("box", 3), first);
        assert.notStrictEqual(intern("sphere", 2), first);
        assert.strictEqual(interner.size, 3);
        assert.strictEqual(mints, 3, "the style object is built once per distinct style");
        assert.deepStrictEqual(interner.get(first), { mark: 1 });
        assert.isUndefined(interner.get(99));
    });

    it("tells an absent channel apart from a false one", () => {
        const interner = createStyleInterner<string>();

        interner.begin();
        interner.pushAbsent();
        const absent = interner.end(() => "absent");

        interner.begin();
        interner.pushFlag(false);
        const off = interner.end(() => "off");

        assert.notStrictEqual(absent, off);
        assert.strictEqual(interner.size, 2);
    });

    it("keeps a number in one channel apart from a word in the next", () => {
        // A number is two whole numbers where every other kind of value is one, so the values
        // after it slide. Without a tag announcing the number, these two sequences are identical
        // and two genuinely different styles share one key.
        const bits = new ArrayBuffer(8);
        const asFloat = new Float64Array(bits);
        const asInts = new Int32Array(bits);

        asInts[0] = 0x3ff0_0000;
        asInts[1] = 0;

        const interner = createStyleInterner<string>();

        interner.begin();
        interner.pushNumber(1);
        interner.pushAbsent();
        const numberFirst = interner.end(() => "number first");

        interner.begin();
        interner.pushAbsent();
        interner.pushNumber(asFloat[0]);
        const numberSecond = interner.end(() => "number second");

        assert.notStrictEqual(numberFirst, numberSecond);
        assert.strictEqual(interner.size, 2);
    });

    it("reads every NaN and every zero as one value", () => {
        const interner = createStyleInterner<string>();

        /**
         * Intern one number.
         * @param value - The number.
         * @returns The key.
         */
        const intern = (value: number): number => {
            interner.begin();
            interner.pushNumber(value);

            return interner.end(() => String(value));
        };

        assert.strictEqual(intern(Number.NaN), intern(Number.NaN));
        assert.strictEqual(intern(0), intern(-0));
        assert.strictEqual(interner.size, 2);
    });

    it("forgets a released style and never reuses its key", () => {
        const interner = createStyleInterner<string>();

        /**
         * Intern one size.
         * @param size - The size.
         * @returns The key.
         */
        const intern = (size: number): number => {
            interner.begin();
            interner.pushNumber(size);

            return interner.end(() => String(size));
        };

        const small = intern(1);
        const large = intern(2);

        interner.retain(small);
        interner.retain(small);
        interner.retain(large);
        interner.release(small);

        assert.strictEqual(interner.size, 2, "one element is still drawn small");

        interner.release(small);

        assert.strictEqual(interner.size, 1);
        assert.isUndefined(interner.get(small));
        assert.strictEqual(interner.get(large), "2");

        const again = intern(1);

        assert.notStrictEqual(again, small, "a key names one look for the life of the session");
        assert.notStrictEqual(again, large);
        assert.strictEqual(intern(2), large, "a live style is still found");
        assert.strictEqual(interner.size, 2);
    });

    it("still finds a live style after thousands of others have come and gone", () => {
        const interner = createStyleInterner<number>();

        /**
         * Intern one number.
         * @param value - The number.
         * @returns The key.
         */
        const intern = (value: number): number => {
            interner.begin();
            interner.pushNumber(value);

            return interner.end(() => value);
        };

        const kept = intern(-1);
        interner.retain(kept);

        for (let value = 0; value < 20_000; value++) {
            const key = intern(value);

            interner.retain(key);
            interner.release(key);
        }

        assert.strictEqual(interner.size, 1);
        assert.strictEqual(intern(-1), kept, "the released sequences were compacted around it");
        assert.strictEqual(interner.get(kept), -1);
    });

    it("stays flat as the number of distinct styles grows", () => {
        const interner = createStyleInterner<number>();

        for (let value = 0; value < 5000; value++) {
            interner.begin();
            interner.pushNumber(value);
            interner.end(() => value);
        }

        assert.strictEqual(interner.size, 5000);

        interner.begin();
        interner.pushNumber(4999);

        assert.strictEqual(
            interner.end(() => -1),
            4999,
            "an existing style is found, not re-minted",
        );
        assert.strictEqual(interner.size, 5000);
    });
});

describe("a layer the session cannot paint", () => {
    it("is reported and disabled for the pass, and the layers beneath it still paint", async () => {
        const rows: Row[] = Array.from({ length: 12 }, (_, index) => ({ "data.group": `g${String(index)}` }));
        const harness = makeHarness(rows);

        await harness.paintAll();
        await harness.styles.add({
            name: "Too many groups",
            selector: { match: "everything" },
            encode: { "node.color": { by: "data.group", scale: "ordinal", palette: "okabe-ito" } },
        });

        const problems: readonly RepaintProblem[] = harness.engine.problems();
        const [problem] = problems;

        assert.strictEqual(problem?.code, "E_CAP_EXCEEDED");
        assert.include(problem?.message ?? "", "okabe-ito");
        assert.strictEqual(colorOf(harness.engine, 0), "#333333", "the base layer painted anyway");
    });

    it("does not take the repaint down with it", async () => {
        const rows: Row[] = Array.from({ length: 12 }, (_, index) => ({ "data.group": `g${String(index)}` }));
        const harness = makeHarness(rows);

        await harness.paintAll();

        // The broken layer sits UNDER a good one, which is the arrangement that proves a refusal
        // is not a frame taken down: an exception here would leave the layer above unpainted.
        await harness.styles.add({
            name: "Too many groups",
            selector: { match: "everything" },
            encode: { "node.color": { by: "data.group", scale: "ordinal", palette: "okabe-ito" } },
        });
        await harness.styles.add({
            name: "Above it",
            selector: { match: "everything" },
            set: { "node.opacity": 0.5 },
        });

        assert.strictEqual(harness.engine.styleOf("node", 0)["node.opacity"], 0.5);
    });
});

describe("what the repaint hands back", () => {
    it("materialises only the channels something painted", async () => {
        const harness = makeHarness();

        await harness.paintAll();
        await harness.styles.add({
            name: "Sizes",
            selector: { match: "ids", nodes: ["n1"] },
            set: { "node.size": 4 },
        });

        assert.deepStrictEqual(Object.keys(harness.engine.styleOf("node", 1)).sort(), ["node.color", "node.size"]);
        assert.deepStrictEqual(Object.keys(harness.engine.styleOf("node", 0)), ["node.color"]);
    });

    it("answers with nothing for an element that does not exist", async () => {
        const harness = makeHarness();

        await harness.paintAll();

        assert.deepStrictEqual(harness.engine.styleOf("node", 99), {});
        assert.deepStrictEqual(harness.engine.styleOf("edge", 0), {});
        assert.strictEqual(harness.engine.meshKeyOf("node", 99), 0);
    });

    it("stops when it is canceled rather than finishing quietly", async () => {
        const harness = makeHarness();
        const controller = new AbortController();

        controller.abort();

        let refusal = "resolved";

        try {
            await harness.engine.repaintAll(harness.stack(), {
                signal: controller.signal,
                report: () => undefined,
            });
        } catch (error) {
            refusal = error instanceof Error ? error.name : "not-an-error";
        }

        assert.strictEqual(refusal, "AbortError");
        assert.strictEqual(colorOf(harness.engine, 0), "unpainted");
    });
});

describe("a binding prepared against a column that has moved", () => {
    it("keeps the domain it was prepared with until the engine is told the data changed", async () => {
        const rows: Row[] = [{ "data.score": 0 }, { "data.score": 5 }, { "data.score": 10 }];
        const harness = makeHarness(rows);
        const spec: LayerSpec = {
            name: "Scores",
            selector: { match: "everything" },
            encode: { "node.size": { by: "data.score", scale: "linear", range: [0, 100] } },
        };

        await harness.paintAll();
        await harness.styles.add(spec);

        assert.strictEqual(harness.engine.styleOf("node", 1)["node.size"], 50);

        // The same layer, the same stack -- only the data underneath it moved.
        rows[2] = { "data.score": 20 };
        await harness.paintAll();

        assert.strictEqual(harness.engine.styleOf("node", 1)["node.size"], 50, "the old domain still stands");

        harness.engine.invalidate();
        await harness.paintAll();

        assert.strictEqual(harness.engine.styleOf("node", 1)["node.size"], 25, "the domain was read again");
    });
});

/**
 * WHAT THE LAST PASS PAINTED FROM, WHICH IS WHAT A LEGEND IS ALLOWED TO SAY.
 *
 * `styles.legend()` and `styles.explain()` are reads of the prepared bindings the repaint
 * painted from -- the scale, the domain it settled against the column, the palette. That is what
 * makes them a reading of the object that made the picture instead of a second guess at it, and
 * it is why the pass publishes them through `RepaintEngine.encoding` rather than preparing a
 * fresh set on demand. A fresh set would be wrong as well as slow: a domain is settled against
 * the element count the pass last sized its stores to, so preparing outside a pass invents one.
 *
 * Two properties of that read are not obvious, and both were wrong in a first attempt at it.
 */
describe("the bindings the last pass painted from", () => {
    it("reports the scale and the domain the pass settled, per layer", async () => {
        const harness = makeHarness();
        const layer = await harness.styles.add({
            name: "Weight",
            selector: { match: "everything" },
            encode: { "node.size": { by: "data.weight", scale: "linear", range: [0, 100] } },
        });

        const entry = harness.stack().find((candidate) => candidate.layer.id === layer.id);

        assert.isDefined(entry);

        const [binding] = harness.engine.encoding(entry);

        assert.isDefined(binding, "a layer that painted reports what it painted from");
        assert.strictEqual(binding.channel, "node.size");
        // 0 to 12 across the four nodes that carry a weight: read off the column by the pass, not
        // declared by the layer, which is the whole reason a legend has to ask the pass.
        assert.deepStrictEqual(binding.domain, [0, 12]);
    });

    it("reports nothing for a layer that was never painted", async () => {
        const harness = makeHarness();
        const layer = await harness.styles.add({
            name: "Nobody",
            selector: { match: "has", path: "results.nothing.here" },
            set: { "node.color": "#ff0000" },
        });

        const entry = harness.stack().find((candidate) => candidate.layer.id === layer.id);

        assert.isDefined(entry);
        assert.deepStrictEqual(
            harness.engine.encoding(entry),
            [],
            "a layer whose selector matched nothing was never prepared, and a legend row for it would be invented",
        );
    });

    /**
     * A LAYER ID IS RECYCLED, so the record cannot be kept under one.
     *
     * An id is a slug of the layer's name plus the lowest number no layer in the stack is using,
     * and "in the stack" is worked out fresh on every mint. So removing a layer puts its id back
     * in circulation, and the next layer of the same name takes it. An index keyed by id would
     * hand the new layer the removed one's bindings, and the legend would name one layer while
     * reporting another layer's channel, domain and palette -- which is exactly the false claim
     * the legend is built to avoid making.
     */
    it("does not hand a new layer the bindings of a removed layer that had its id", async () => {
        const harness = makeHarness();
        const first = await harness.styles.add({
            name: "Weight",
            selector: { match: "everything" },
            encode: { "node.size": { by: "data.weight", scale: "linear", range: [0, 100] } },
        });

        await harness.paintAll();
        await harness.styles.remove(first.id);

        // The same name, so the same id -- and a selector that matches nothing, so the pass never
        // prepares it and there is nothing of its own for it to report.
        const second = await harness.styles.add({
            name: "Weight",
            selector: { match: "has", path: "results.nothing.here" },
            set: { "node.color": "#00ff00" },
        });

        assert.strictEqual(second.id, first.id, "the id really was reissued, which is what makes this a trap");

        const entry = harness.stack().find((candidate) => candidate.layer.id === second.id);

        assert.isDefined(entry);
        assert.deepStrictEqual(
            harness.engine.encoding(entry),
            [],
            "and it reports its own nothing, not the old layer's size ramp",
        );
    });

    /**
     * INVALIDATING IS NOT FORGETTING WHAT IS ON SCREEN.
     *
     * `invalidate()` says "the next pass must settle its domains again", which is true the moment
     * the data behind a column moves. It does not say "nothing is painted": the pixels the last
     * pass produced are still there until something repaints them, and there are ordinary paths
     * where nothing does -- a run announces its end before the auto-apply policy is consulted,
     * and the policy declines a re-run because it keeps its id and already has its layers.
     * Clearing the record here would blank the legend over a graph that is visibly painted.
     */
    it("keeps describing the picture after invalidate, until a pass replaces it", async () => {
        const rows: Row[] = NODES.map((row) => ({ ...row }));
        const harness = makeHarness(rows);
        const layer = await harness.styles.add({
            name: "Weight",
            selector: { match: "everything" },
            encode: { "node.size": { by: "data.weight", scale: "linear", range: [0, 100] } },
        });

        await harness.paintAll();

        const entryOf = (): CompiledLayer => {
            const found = harness.stack().find((candidate) => candidate.layer.id === layer.id);

            assert.isDefined(found);

            return found;
        };

        harness.engine.invalidate();

        assert.deepStrictEqual(
            harness.engine.encoding(entryOf())[0].domain,
            [0, 12],
            "the screen still shows the picture this domain produced",
        );

        rows[3] = { "data.kind": "switch", "data.weight": 40 };
        await harness.paintAll();

        assert.deepStrictEqual(
            harness.engine.encoding(entryOf())[0].domain,
            [0, 40],
            "and the pass that repainted it is what moves the story on",
        );
    });
});

/**
 * A layer's removal has to reach every element the layer PAINTED, not the elements its selector
 * happens to match when the removal lands. Removing a run deletes its result column first and
 * removes the run's layers after, so by the time the removal repaints, a `{ match: "has" }`
 * selector over that column matches nothing -- and an element nobody revisits keeps the removed
 * layer's paint on screen.
 */
describe("removing a layer whose selector no longer matches what it painted", () => {
    /**
     * A harness whose rows and measured columns can be changed under the painter, as a run being
     * removed changes them, without the whole-graph pass a dataset load would bring.
     * @returns The harness, the rows and the measured columns it reads.
     */
    function mutableHarness(): {
        harness: Harness;
        rows: Record<Path, unknown>[];
        measured: Record<Path, number[] | undefined>;
    } {
        const rows = NODES.map((row) => ({ ...row }));
        const measured: Record<Path, number[] | undefined> = {
            "results.louvain.group": [0, 1, 2],
        };
        const harness = makeHarness(rows, {
            measured: (path, target) => (target === "node" ? measured[path] : undefined),
        });

        return { harness, rows, measured };
    }

    it("gives an element back the layers beneath it when the column its layer selected on has gone", async () => {
        const { harness, rows, measured } = mutableHarness();

        await harness.paintAll();
        const layer = await harness.styles.add({
            name: "Communities",
            selector: { match: "has", path: "results.louvain.group" },
            set: { "node.color": "#ff0000" },
        });

        assert.strictEqual(colorOf(harness.engine, 1), "#ff0000");

        // The run goes, and its column with it, before its layer is removed.
        for (const row of rows) {
            delete row["results.louvain.group"];
        }
        measured["results.louvain.group"] = undefined;

        await harness.styles.remove(layer.id);

        assert.strictEqual(paintedNodes(harness), 3, "the three nodes it painted are repainted");
        assert.strictEqual(colorOf(harness.engine, 0), "#333333");
        assert.strictEqual(colorOf(harness.engine, 1), "#333333");
        assert.strictEqual(colorOf(harness.engine, 2), "#333333");
    });

    it("takes the paint away from an element whose data stopped matching an expression layer", async () => {
        const { harness, rows } = mutableHarness();

        await harness.paintAll();
        const layer = await harness.styles.add({
            name: "Switches",
            selector: { match: "expression", where: 'data.kind == `"switch"`' },
            set: { "node.size": 4 },
        });

        assert.strictEqual(harness.engine.styleOf("node", 2)["node.size"], 4);

        rows[2]["data.kind"] = "host";
        await harness.styles.remove(layer.id);

        assert.isUndefined(harness.engine.styleOf("node", 2)["node.size"], "node 2 lost the size it was painted");
        assert.strictEqual(colorOf(harness.engine, 2), "#333333");
    });

    it("repaints what the previous version painted when a layer is updated after its column went", async () => {
        const { harness, rows, measured } = mutableHarness();

        await harness.paintAll();
        const layer = await harness.styles.add({
            name: "Communities",
            selector: { match: "has", path: "results.louvain.group" },
            set: { "node.color": "#ff0000" },
        });

        for (const row of rows) {
            delete row["results.louvain.group"];
        }
        measured["results.louvain.group"] = undefined;

        await harness.styles.update(layer.id, { enabled: false });

        assert.strictEqual(colorOf(harness.engine, 1), "#333333");
    });

    it("falls back to the layers beneath once a whole-graph pass sees the data has changed", async () => {
        const { harness, rows } = mutableHarness();

        await harness.paintAll();
        await harness.styles.add({
            name: "Switches",
            selector: { match: "expression", where: 'data.kind == `"switch"`' },
            set: { "node.color": "#0000ff" },
        });

        assert.strictEqual(colorOf(harness.engine, 2), "#0000ff");

        // A data edit on the element ends in a whole-graph pass, which is what un-matches it.
        rows[2]["data.kind"] = "host";
        await harness.paintAll();

        assert.strictEqual(colorOf(harness.engine, 2), "#333333");
    });
});

/**
 * What a layer was applied to is recorded by dense index, and a dataset boundary renumbers the
 * index space: index 1 after a reload is a different element from index 1 before it. A record
 * carried across the boundary would make a later edit to the layer repaint whichever new elements
 * happen to sit at the old indices -- the whole new graph, for a layer that painted the whole old
 * one.
 */
describe("what a layer was applied to, across a dataset boundary", () => {
    it("forgets the old dataset's indices, so an edit to a layer that matches nothing now repaints nothing", async () => {
        const rows: Row[] = NODES.map((row) => ({ ...row }));
        const measured: Record<Path, number[] | undefined> = { "results.louvain.group": [0, 1, 2] };
        const harness = makeHarness(rows, {
            measured: (path, target) => (target === "node" ? measured[path] : undefined),
        });

        await harness.paintAll();
        const layer = await harness.styles.add({
            name: "Communities",
            selector: { match: "has", path: "results.louvain.group" },
            set: { "node.color": "#ff0000" },
        });

        assert.strictEqual(paintedNodes(harness), 3);

        // A different dataset of five nodes, none measured by the run the layer is bound to.
        rows.splice(0, rows.length, ...[0, 1, 2, 3, 4].map(() => ({ "data.kind": "host" })));
        measured["results.louvain.group"] = undefined;
        harness.engine.renumbered();

        await harness.styles.update(layer.id, { name: "Communities, over a graph it never saw" });

        assert.strictEqual(paintedNodes(harness), 0, "nothing in the new dataset was painted by this layer");
    });
});

describe("an edit that moves no element to another mesh (issue #10302)", () => {
    /**
     * Paint the nodes in two shapes and a color, then edit one layer and count the interner's comparisons.
     * @param set - What the color layer is changed to.
     * @returns The comparisons the edit cost, and each node's mesh key before and after it.
     */
    async function edit(set: LayerSpec["set"]): Promise<{ compared: number; before: number[]; after: number[] }> {
        const h = makeHarness(NODES);
        await h.styles.add({
            name: "Hosts",
            selector: { match: "expression", where: 'data.kind == `"host"`' },
            set: { "node.shape": "box" },
        });
        const layer = await h.styles.add({
            name: "Paint",
            selector: { match: "everything" },
            set: { "node.color": "#ff0000" },
        });
        await h.paintAll();
        const keys = (): number[] => NODES.map((_, index) => h.engine.meshKeyOf("node", index));
        const before = keys();
        const counted = internCounters.comparisons;
        await h.styles.update(layer.id, { set });

        return { compared: internCounters.comparisons - counted, before, after: keys() };
    }

    it("re-keys no node for a color change", async () => {
        const { compared, before, after } = await edit({ "node.color": "#00ff00" });

        assert.strictEqual(compared, 0);
        assert.deepStrictEqual(after, before);
    });

    it("re-keys every node after a pass that was canceled before it interned", async () => {
        let clock = 0;
        // every slice has run out, so the pass yields after each chunk and a cancel lands between them
        const h = makeHarness(NODES, { now: () => (clock += 1e6) });
        const sized = async (size: number, color: string): Promise<CompiledLayer[]> => {
            const other = makeHarness(NODES);
            await other.styles.add({
                name: "Paint",
                selector: { match: "everything" },
                set: { "node.size": size, "node.color": color },
            });
            return [...other.stack()];
        };
        const [small, large, recolored] = [
            await sized(1, "#ff0000"),
            await sized(3, "#ff0000"),
            await sized(3, "#00ff00"),
        ];
        await h.engine.repaintAll(small, quietContext());
        const controller = new AbortController();
        // after the base layer's slice and the edited layer's: the edited values are in the columns, not interned
        setTimeout(() => {
            setTimeout(() => {
                controller.abort();
            }, 0);
        }, 0);
        const canceled = await h.engine.repaintAll(large, { signal: controller.signal, report: () => undefined }).then(
            () => false,
            () => true,
        );
        // a pass over one node (a hover) must not settle the others the canceled pass left
        await h.engine.repaintElements(large, { node: [0], edge: [] }, quietContext());
        await h.engine.repaintAll(recolored, quietContext());

        assert.isTrue(canceled);
        const sizes = NODES.map(
            (_, index) => h.engine.meshStyleOf("node", h.engine.meshKeyOf("node", index))?.["node.size"],
        );
        assert.deepStrictEqual(
            sizes,
            NODES.map(() => 3),
        );
    });

    it("still re-keys every node a size change moves", async () => {
        const { compared, before, after } = await edit({ "node.color": "#00ff00", "node.size": 3 });

        assert.isAtLeast(compared, 1);
        assert.isTrue(after.every((key, index) => key !== before[index]));
    });
});

describe("a pass's slice is its own work (issue #10323)", () => {
    it("hands the thread back for none of the time other work took between its runs", async () => {
        let clock = 0;
        const h = makeHarness(NODES, { now: () => clock });
        await h.styles.add({ name: "Boxes", selector: { match: "everything" }, set: { "node.shape": "box" } });
        await h.styles.add({ name: "Red", selector: { match: "everything" }, set: { "node.color": "#ff0000" } });
        await h.paintAll();
        let timerRan = false;
        setTimeout(() => {
            timerRan = true;
        }, 0);

        const pass = h.engine.repaintAll(h.stack(), quietContext());
        // what the input that started the pass queued behind it: a render that holds the thread for 50 ms
        queueMicrotask(() => {
            clock += 50;
        });
        const painted = await pass;

        assert.strictEqual(painted.nodes, NODES.length);
        assert.isAbove(clock, 0, "the other work ran between the pass's runs");
        assert.isFalse(timerRan, "the pass finished without waiting for a timer behind the other work");
    });
});
