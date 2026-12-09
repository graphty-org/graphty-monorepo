/**
 * @file A switch between 2D and 3D on the batched path draws each row with no `Node` again with the paint it was
 * drawn with, rather than resolving its style again (issue #11867): the switch replaces every row's source mesh and
 * changes no style, and resolving 100,000 rows' styles again was about 85 ms of the switch's first frame, and queueing
 * each row to the painter to be taken again one at a time about 55 ms more. Counted, never timed: the switch resolves
 * no row's style and queues no row, and every row ends drawn with the paint its style resolves to, from a live source.
 *
 * Run (from graphty-element):
 *   ../tools/with-browser.sh ../tools/low-priority.sh npx vitest run --project=browser \
 *     test/browser/view-switch-keeps-row-paint.test.ts
 * The file sets its render path itself.
 */
import "../../src/graphty-element";

import { afterEach, assert, describe, it } from "vitest";

import type { Graphty } from "../../index.js";
import { operationQueueOf } from "../../src/Graph";
import { dataManagerInternals } from "../../src/managers/DataManager";
import { ColumnRow } from "../../src/meshes/NodeBatch";

const IDS = Array.from({ length: 40 }, (_, i) => `n${String(i)}`);

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

/**
 * An element on the batched path showing two looks of nodes, added after the first frame so its rows have no
 * `Node`, as the graphty app's do; at rest.
 * @param view - The view it opens in.
 * @returns The element.
 */
async function mounted(view: "2d" | "3d"): Promise<Graphty> {
    const element = document.createElement("graphty-element");
    element.renderPath = "batched";
    element.style.display = "block";
    element.style.width = "400px";
    element.style.height = "300px";
    document.body.appendChild(element);
    cleanups.push(() => {
        element.remove();
    });
    await element.updateComplete;
    await element.setViewMode(view);
    await element.session.styles.add({
        name: "Blue",
        target: "node",
        selector: { match: "everything" },
        set: { "node.color": "#2040ff" },
    });
    await element.session.styles.add({
        name: "Big orange",
        target: "node",
        selector: { match: "ids", nodes: IDS.filter((_, i) => i % 3 === 0) },
        set: { "node.color": "#ff8000", "node.size": 2 },
    });
    await operationQueueOf(element.graph).waitForCompletion();
    await element.waitForStableFrame();
    await element.session.data.addNodes(
        IDS.map((id, i) => ({ id, position: { x: (i % 8) * 3 - 12, y: Math.floor(i / 8) * 3, z: i } })),
    );
    await element.session.data.addEdges(IDS.slice(1).map((id, i) => ({ source: IDS[i], target: id })));
    await element.graph.setLayout("fixed", { dim: 3 });
    await operationQueueOf(element.graph).waitForCompletion();
    await element.waitForStableFrame();
    return element;
}

describe("a switch between 2D and 3D on the batched path", () => {
    it.each([
        ["3d", "2d"],
        ["2d", "3d"],
    ] as const)("draws every row from %s to %s with the paint it had", async (from, to) => {
        const element = await mounted(from);
        const { graph } = element;
        const batches = graph.getNodeBatches();
        assert.isNotNull(batches);
        const rows = dataManagerInternals.unbuiltRows(graph.getDataManager());
        // Rows with no `Node` are what the switch paints again; a graph that built them all tests nothing.
        assert.isAtLeast(rows.length, IDS.length - 2, "rows drawn with no Node");

        const painter = graph.getStylePainter();
        const resolve = painter.rowPaint.bind(painter);
        let resolved = 0;
        painter.rowPaint = (index) => {
            resolved++;
            return resolve(index);
        };
        // Each row is drawn again by the batches, one look at a time, not queued to the painter and taken again one
        // row at a time (about 55 ms at 100,000 rows).
        const queue = painter.queue.bind(painter);
        let queued = 0;
        painter.queue = (target, index, added) => {
            queued += target === "node" ? 1 : 0;
            queue(target, index, added);
        };
        // Each look is measured once, not each row (issue #11867): `measure` works one row's extent out.
        const table = graph.getRowTable();
        assert.isNotNull(table);
        let measureCalls = 0;
        const measure = table.measure.bind(table);
        table.measure = (node) => {
            measureCalls += node instanceof ColumnRow ? 1 : 0;
            measure(node);
        };
        try {
            await element.setViewMode(to);
            await operationQueueOf(graph).waitForCompletion();
            await element.waitForStableFrame();
        } finally {
            painter.rowPaint = resolve;
            painter.queue = queue;
            table.measure = measure;
        }

        assert.strictEqual(measureCalls, 0, "rows with no Node measured one at a time by the switch");

        assert.strictEqual(resolved, 0, "row styles resolved again by the switch");
        assert.strictEqual(queued, 0, "node rows queued to the painter by the switch");
        for (const row of rows) {
            const drawn = batches?.columnRowOf(row);
            assert.isDefined(drawn, `row ${String(row)} is drawn with no Node`);
            // the switch disposed every source of the old dimension
            assert.isFalse(drawn?.paintedSourceMesh.isDisposed(), `row ${String(row)} draws a live source`);
            assert.deepEqual(drawn?.paint, resolve(row), `row ${String(row)} is drawn with its style's paint`);
        }
    });
});
