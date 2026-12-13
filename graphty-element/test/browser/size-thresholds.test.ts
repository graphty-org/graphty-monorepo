/**
 * @file `batchedAboveNodes` and `atRestAboveEdges` (issue #10664): the element switches its own render path by node
 * count and its antialias mode by edge count, whether the rows arrive in one write or over many. Left unset, nothing
 * switches.
 */

import "../../src/graphty-element";

import { afterEach, assert, describe, it } from "vitest";

import type { Graphty } from "../../index.js";
import { dataManagerInternals } from "../../src/managers/DataManager";

const mounted: Graphty[] = [];

afterEach(() => {
    for (const element of mounted.splice(0)) {
        element.remove();
    }
});

/**
 * Mount an element on fixed positions.
 * @param setup - What to set before it is attached.
 * @returns The element.
 */
async function mount(setup: (element: Graphty) => void = () => undefined): Promise<Graphty> {
    const element = document.createElement("graphty-element");
    element.style.display = "block";
    element.style.width = "300px";
    element.style.height = "200px";
    setup(element);
    element.layout = "fixed";
    document.body.appendChild(element);
    mounted.push(element);
    await element.updateComplete;
    return element;
}

/**
 * Nodes with ids from `from`, on a line.
 * @param from - The first id.
 * @param count - How many.
 * @returns The records.
 */
function nodes(from: number, count: number): { id: number; position: { x: number; y: number; z: number } }[] {
    return Array.from({ length: count }, (_, i) => ({ id: from + i, position: { x: from + i, y: 0, z: 0 } }));
}

/**
 * Start on the objects path by hand: `batchedAboveNodes` switches from there, and the forced-batched project
 * starts every element on batched.
 * @param setup - What else to set before it is attached.
 * @returns The setup for {@link mount}.
 */
function onObjects(setup: (element: Graphty) => void = () => undefined): (element: Graphty) => void {
    return (element) => {
        element.renderPath = "objects";
        setup(element);
    };
}

describe("batchedAboveNodes", () => {
    it("is unset by default, and the path stays objects however many nodes arrive", async () => {
        const element = await mount(onObjects());
        assert.isUndefined(element.batchedAboveNodes);
        await element.session.data.addNodes(nodes(0, 20));
        assert.strictEqual(element.renderPath, "objects");
    });

    it("switches to batched on the write that crosses it, nodes split over writes, and stays", async () => {
        const element = await mount(
            onObjects((e) => {
                e.batchedAboveNodes = 5;
            }),
        );
        await element.session.data.addNodes(nodes(0, 3));
        await element.session.data.addNodes(nodes(3, 2));
        assert.strictEqual(element.renderPath, "objects", "at the threshold nothing changes");

        await element.session.data.addNodes(nodes(5, 1));
        assert.strictEqual(element.renderPath, "batched");
        await element.waitForStableFrame();
        const counts = element.rowCounts;
        assert.strictEqual(counts.batchedNodes, 6, "every node is drawn by a batch");
        assert.strictEqual(counts.objectNodes, 0);

        await element.session.data.removeNodes([0, 1, 2, 3]);
        assert.strictEqual(element.renderPath, "batched", "one way: a smaller graph stays batched");
    });

    it("switches before the nodes of one large write are stored", async () => {
        const element = await mount(
            onObjects((e) => {
                e.setAttribute("batched-above-nodes", "4");
            }),
        );
        assert.strictEqual(element.batchedAboveNodes, 4);
        await element.session.data.addNodes(nodes(0, 10));
        assert.strictEqual(element.renderPath, "batched");
        await element.waitForStableFrame();
        assert.strictEqual(element.rowCounts.batchedNodes, 10);
    });

    it("switches at once when set on a graph already past it, and ignores a value below 0", async () => {
        const element = await mount(onObjects());
        await element.session.data.addNodes(nodes(0, 8));
        element.batchedAboveNodes = -1;
        assert.isUndefined(element.batchedAboveNodes);
        assert.strictEqual(element.renderPath, "objects");
        element.batchedAboveNodes = 7;
        assert.strictEqual(element.renderPath, "batched");
    });

    it("switches once: a renderPath the consumer sets afterwards survives later writes", async () => {
        const element = await mount(
            onObjects((e) => {
                e.batchedAboveNodes = 5;
            }),
        );
        await element.session.data.addNodes(nodes(0, 10));
        assert.strictEqual(element.renderPath, "batched");
        element.renderPath = "objects";
        await element.session.data.addNodes(nodes(10, 1));
        await element.session.data.addEdges([{ src: 0, dst: 11 }]);
        assert.strictEqual(element.renderPath, "objects");
    });

    it("switches before the first rows of a file that ends past it are stored, so they get no Node", async () => {
        // A file loads in chunks of 2000 rows: the first chunks alone stay under 2500, the file does not.
        const element = await mount(
            onObjects((e) => {
                e.batchedAboveNodes = 2500;
            }),
        );
        const nodeTags = Array.from({ length: 3000 }, (_, i) => `<node id="n${i}"/>`).join("");
        const text = `<?xml version="1.0"?><graphml xmlns="http://graphml.graphdrawing.org/xmlns"><graph edgedefault="undirected">${nodeTags}</graph></graphml>`;
        const report = await element.session.project.open(new File([text], "big.graphml"), { load: {} });
        await report.draft?.load({});
        await element.waitForStableFrame();
        assert.strictEqual(element.renderPath, "batched");
        assert.strictEqual(element.session.data.nodes().length, 3000);
        assert.strictEqual(
            [...dataManagerInternals.builtNodes(element.graph.getDataManager())].length,
            0,
            "no row was stored with a Node",
        );
    });

    it("reads an empty attribute as no threshold", async () => {
        const element = await mount(
            onObjects((e) => {
                e.setAttribute("batched-above-nodes", "");
            }),
        );
        assert.isUndefined(element.batchedAboveNodes);
        await element.session.data.addNodes(nodes(0, 3));
        assert.strictEqual(element.renderPath, "objects");
    });
});

describe("atRestAboveEdges", () => {
    it("is unset by default, and antialias stays true", async () => {
        const element = await mount();
        assert.isUndefined(element.atRestAboveEdges);
        await element.session.data.addNodes(nodes(0, 4));
        await element.session.data.addEdges([
            { src: 0, dst: 1 },
            { src: 1, dst: 2 },
            { src: 2, dst: 3 },
        ]);
        assert.strictEqual(element.antialias, true);
    });

    it('reads "at-rest" while past it, edges split over writes, and true again below it', async () => {
        const element = await mount((e) => {
            e.atRestAboveEdges = 2;
        });
        await element.session.data.addNodes(nodes(0, 4));
        await element.session.data.addEdges([{ src: 0, dst: 1 }]);
        await element.session.data.addEdges([{ src: 1, dst: 2 }]);
        assert.strictEqual(element.antialias, true, "at the threshold nothing changes");

        await element.session.data.addEdges([{ src: 2, dst: 3 }]);
        assert.strictEqual(element.antialias, "at-rest");

        await element.session.data.removeNodes([3]);
        assert.strictEqual(element.antialias, true);
    });

    it("keeps following the edge count when the antialias it reads is written back", async () => {
        const element = await mount((e) => {
            e.atRestAboveEdges = 0;
        });
        await element.session.data.addNodes(nodes(0, 2));
        await element.session.data.addEdges([{ src: 0, dst: 1 }]);
        assert.strictEqual(element.antialias, "at-rest");
        // A settings round-trip: write back what was read.
        const read = element.antialias;
        element.antialias = read;
        await element.session.data.removeNodes([1]);
        assert.strictEqual(element.antialias, true);
    });

    it("leaves an antialias other than true alone", async () => {
        const element = await mount((e) => {
            e.antialias = false;
            e.atRestAboveEdges = 0;
        });
        await element.session.data.addNodes(nodes(0, 2));
        await element.session.data.addEdges([{ src: 0, dst: 1 }]);
        assert.strictEqual(element.antialias, false);
    });
});
