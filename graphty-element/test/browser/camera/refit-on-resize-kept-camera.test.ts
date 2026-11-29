/**
 * @file `camera.refitOnResize` and a source draft drawn with `keepCamera` (issue #10576).
 *
 * The draft's adds are drawn into the view the reader already had, so the camera keeps a framing
 * of the graph without them. A resize framed the graph again with them, so a canvas that shrank and
 * grew back -- a table opening under the preview and closing -- drew another picture than one that
 * never resized; leaving the camera alone instead kept a framing for a canvas size that was gone, so
 * whether the resize landed before or after the draft decided the picture. A resize now frames the box
 * the camera last framed for the new canvas, so both orders, and the round trip, land on one camera.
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

/**
 * A ring of people in a canvas of the given height, framed, with a staged table of visits to them.
 * @param height - The canvas height in CSS pixels.
 * @returns The graph, its box, and a function that draws the draft joining the visits, keeping the camera.
 */
async function ring(height: number): Promise<{ graph: Graph; container: HTMLElement; drawDraft: () => Promise<void> }> {
    const container = document.createElement("div");
    container.style.width = `${String(WIDTH)}px`;
    container.style.height = `${String(height)}px`;
    document.body.appendChild(container);
    containers.push(container);
    const graph = new Graph(container);
    graphs.push(graph);
    featuresFrom(graph, () => ["source-steps"]);
    await graph.init();
    graph.setLayoutBehavior({ camera: { refitOnResize: true } });
    await graph.setViewMode("2d");
    const session = graph.getSession();
    const edges = PEOPLE.map((id, i) => `e${String(i)},${id},${PEOPLE[(i + 1) % PEOPLE.length]}`);
    await session.data.import(
        { type: "csv", config: { data: ["id,from,to", ...edges].join("\n") }, name: "ring.csv" },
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
    const drawDraft = async (): Promise<void> => {
        const draft = session.data.draft();
        const space = draft.spaces()[0]?.space ?? "";
        draft.connect({ from: { source: visits, field: "person" }, into: { space } });
        await draft.display(true, { hold: true, keepCamera: true });
        await graph.waitForStableFrame();
        assert.isAbove(session.data.nodes().length, PEOPLE.length, "the draft drew its visits");
    };
    return { graph, container, drawDraft };
}

/**
 * Assert two graphs' cameras are the same.
 * @param a - One camera.
 * @param b - The other.
 * @param what - What is compared.
 */
function sameCamera(
    a: ReturnType<Graph["getCameraState"]>,
    b: ReturnType<Graph["getCameraState"]>,
    what: string,
): void {
    assert.isDefined(a.zoom);
    assert.isDefined(b.zoom);
    assert.closeTo(b.zoom, a.zoom, 1e-9, `the same zoom ${what}`);
    assert.closeTo(b.pan?.x ?? 0, a.pan?.x ?? 0, 1e-9, `the same pan ${what}`);
    assert.closeTo(b.pan?.y ?? 0, a.pan?.y ?? 0, 1e-9, `the same pan ${what}`);
}

describe("camera.refitOnResize with a draft that keeps the camera", () => {
    test("a canvas that shrinks and grows back keeps the camera it had", async () => {
        const { graph, container, drawDraft } = await ring(TALL);
        await drawDraft();
        const was = graph.getCameraState();

        await resizeTo(graph, container, SHORT);
        await resizeTo(graph, container, TALL);

        sameCamera(was, graph.getCameraState(), "after the round trip");
    });

    test("a resize frames the same picture whether it lands before or after the draft", async () => {
        const before = await ring(TALL);
        await resizeTo(before.graph, before.container, SHORT);
        await before.drawDraft();

        const after = await ring(TALL);
        await after.drawDraft();
        await resizeTo(after.graph, after.container, SHORT);

        sameCamera(before.graph.getCameraState(), after.graph.getCameraState(), "in either order");
    });
});
