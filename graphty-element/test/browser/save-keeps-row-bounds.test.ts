/**
 * @file An autosave writes each saved view that follows a camera view with the pose it gives now, which measures the
 * whole drawing. Every style change saves, so a PageRank run landing at 100,000 rows measured every row again inside
 * the click, for a drawing the run had only recolored (issue #11868). The measure of the rows is kept until a row is
 * drawn elsewhere or otherwise. Counted, never timed: the rows the camera views measured.
 */
import "../../src/graphty-element";

import { afterEach, assert, it } from "vitest";

import type { Graphty } from "../../index.js";
import { buildParts } from "../../src/autosave/parts";
import { operationQueueOf } from "../../src/Graph";
import { framingWalk } from "../../src/managers/UpdateManager";
import { dispatcherOf } from "../../src/session/GraphSession";

const SIDE = 10;
const ROWS = SIDE * SIDE;

const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

/**
 * Let every queued write and pass finish, and the frames that draw them come to rest.
 * @param element - The element.
 */
async function settle(element: Graphty): Promise<void> {
    await operationQueueOf(element.graph).waitForCompletion();
    await dispatcherOf(element.graph.getSession()).lane.settled();
    await element.session.styles.settled();
    await element.waitForStableFrame();
}

/**
 * The rows the camera views measure for one save of the `rest` part, and the poses it wrote.
 * @param element - The element.
 * @returns The rows measured and each saved view's camera.
 */
function save(element: Graphty): { rows: number; cameras: Record<string, unknown> } {
    const before = framingWalk.rows;
    const { parts } = buildParts(element.session, new Set(["rest"]), new Map(), new Map());
    const rows = framingWalk.rows - before;
    const rest = JSON.parse(parts.rest ?? "{}") as { session: { views: { name: string; camera?: unknown }[] } };
    return { rows, cameras: Object.fromEntries(rest.session.views.map((view) => [view.name, view.camera])) };
}

it("measures the rows for a save once, and again only once a row is drawn otherwise", async () => {
    const element = document.createElement("graphty-element");
    element.renderPath = "batched";
    element.layout = "fixed";
    element.style.display = "block";
    element.style.width = "400px";
    element.style.height = "300px";
    document.body.appendChild(element);
    cleanups.push(() => {
        element.remove();
    });
    await element.waitForStableFrame();
    await element.session.config.set({ startingRows: true });
    await element.session.data.addNodes(
        Array.from({ length: ROWS }, (_, at) => ({
            id: `n${String(at)}`,
            position: { x: (at % SIDE) * 3, y: Math.floor(at / SIDE) * 3, z: 0 },
        })),
    );
    await element.session.views.save([{ name: "Saved front", follows: "frontView" }]);
    await settle(element);

    const first = save(element);
    assert.strictEqual(first.rows, ROWS, "the first save measured every row");
    assert.deepStrictEqual(first.cameras["Saved front"], element.graph.resolveCameraPreset("frontView"));

    // A recolor draws every row where it was, at its size: the next save measures none of them.
    const base = element.session.styles.tree().find((row) => row.name === "Everything");
    assert.isDefined(base, "the Everything row");
    await element.session.styles.writeRow(base.id, { set: { "node.color": "#ff0000" } });
    await settle(element);
    const recolored = save(element);
    // Before the fix every save measured every row again.
    assert.strictEqual(recolored.rows, 0, "rows measured after a recolor");
    assert.deepStrictEqual(recolored.cameras, first.cameras);

    // A size change draws every row bigger: measured again, and the pose follows it.
    await element.session.styles.writeRow(base.id, { set: { "node.size": 4 } });
    await settle(element);
    const resized = save(element);
    assert.strictEqual(resized.rows, ROWS, "rows measured after a size change");
    assert.deepStrictEqual(resized.cameras["Saved front"], element.graph.resolveCameraPreset("frontView"));
    assert.notDeepEqual(resized.cameras["Saved front"], first.cameras["Saved front"], "the bigger rows move the pose");

    // A row moved: measured again.
    await element.session.positions.set([{ id: "n0", x: -40, y: -40, z: 0 }]);
    await settle(element);
    const moved = save(element);
    assert.strictEqual(moved.rows, ROWS, "rows measured after a row moved");
    assert.deepStrictEqual(moved.cameras["Saved front"], element.graph.resolveCameraPreset("frontView"));
});
