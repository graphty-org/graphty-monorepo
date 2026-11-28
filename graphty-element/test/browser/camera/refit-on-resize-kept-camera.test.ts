/**
 * @file `camera.refitOnResize` and a source draft drawn with `keepCamera` (issue #10576).
 *
 * The draft's adds are drawn into the view the reader already had, so the camera keeps a framing
 * of the graph without them. A resize framed the graph again with them, so a canvas that shrank and
 * grew back -- a table opening under the preview and closing -- drew another picture than one that
 * never resized. A resize now leaves a kept camera alone, and the round trip lands where it started.
 */
import { afterEach, assert, describe, test } from "vitest";

import { featuresFrom, Graph, operationQueueOf } from "../../../src/Graph.js";

const WIDTH = 480;
const TALL = 400;
/** The canvas while a table under it is open. */
const SHORT = 240;

const PEOPLE = Array.from({ length: 6 }, (_, i) => `P${String(i)}`);

const graphs: Graph[] = [];
const containers: HTMLElement[] = [];

afterEach(() => {
    for (const graph of graphs.splice(0)) {
        graph.dispose();
    }
    for (const container of containers.splice(0)) {
        container.remove();
    }
});

/**
 * Size the canvas's box and tell the element, as its ResizeObserver does.
 * @param graph - The graph.
 * @param container - Its box.
 * @param height - The new height in CSS pixels.
 */
async function resizeTo(graph: Graph, container: HTMLElement, height: number): Promise<void> {
    container.style.height = `${String(height)}px`;
    graph.resize();
    await graph.waitForStableFrame();
}

describe("camera.refitOnResize with a draft that keeps the camera", () => {
    test("a canvas that shrinks and grows back keeps the camera it had", async () => {
        const container = document.createElement("div");
        container.style.width = `${String(WIDTH)}px`;
        container.style.height = `${String(TALL)}px`;
        document.body.appendChild(container);
        containers.push(container);
        const graph = new Graph(container);
        graphs.push(graph);
        featuresFrom(graph, () => ["source-steps"]);
        await graph.init();
        graph.setLayoutBehavior({ camera: { refitOnResize: true } });
        await graph.setViewMode("2d");
        const session = graph.getSession();
        const ring = PEOPLE.map((id, i) => `e${String(i)},${id},${PEOPLE[(i + 1) % PEOPLE.length]}`);
        await session.data.import(
            { type: "csv", config: { data: ["id,from,to", ...ring].join("\n") }, name: "ring.csv" },
            { edges: { from: { column: "from" }, to: { column: "to" }, id: "id" } },
        );
        const rows = PEOPLE.map((id, i) => `V${String(i)},${id}`);
        const visits = await session.data.stage(
            { type: "csv", config: { data: ["visit,person", ...rows].join("\n") }, name: "visits.csv" },
            { key: "visit" },
        );
        await graph.setLayout("circular", {});
        await operationQueueOf(graph).waitForCompletion();
        await graph.waitForStableFrame();

        const draft = session.data.draft();
        const space = draft.spaces()[0]?.space ?? "";
        draft.connect({ from: { source: visits, field: "person" }, into: { space } });
        await draft.display(true, { hold: true, keepCamera: true });
        await graph.waitForStableFrame();
        assert.isAbove(session.data.nodes().length, PEOPLE.length, "the draft drew its visits");
        const was = graph.getCameraState();

        await resizeTo(graph, container, SHORT);
        await resizeTo(graph, container, TALL);

        const now = graph.getCameraState();
        assert.isDefined(was.zoom);
        assert.isDefined(now.zoom);
        assert.closeTo(now.zoom, was.zoom, 1e-9, "the same zoom after the round trip");
        assert.closeTo(now.pan?.x ?? 0, was.pan?.x ?? 0, 1e-9, "the same pan after the round trip");
        assert.closeTo(now.pan?.y ?? 0, was.pan?.y ?? 0, 1e-9, "the same pan after the round trip");
    });
});
