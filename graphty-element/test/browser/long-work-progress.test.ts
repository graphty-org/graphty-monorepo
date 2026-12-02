/**
 * @file A 2D/3D switch and a change of layout on a graph of 50,000 nodes and edges or more are
 * reported on `progress:changed` as tasks `"dimension"` and `"layout"`: one change before the work,
 * one `phase: "end"` change once the result is drawn. Between the two the element lets the page
 * present a frame in which the scene is still the old one, so an indicator shown on the first change
 * is on screen while the work holds the main thread. A smaller graph reports neither.
 */

import "../../src/graphty-element";

import { afterEach, assert, describe, it } from "vitest";

import type { Graphty } from "../../index.js";
import { operationQueueOf } from "../../src/Graph";
import type { ProgressChange } from "../../src/session/shared";

/** 17,000 nodes and 34,000 edges: 51,000 together, over the 50,000 from which the work is reported. */
const N = 17_000;

/**
 * A ring where each node joins the next two along.
 * @param n - The nodes.
 * @returns The nodes and edges.
 */
function ring(n: number): { nodes: { id: number }[]; edges: { src: number; dst: number }[] } {
    const nodes = Array.from({ length: n }, (_, id) => ({
        id,
        position: { x: (id % 200) * 3, y: Math.floor(id / 200) * 3, z: 0 },
    }));
    const edges = Array.from({ length: 2 * n }, (_, at) => ({
        src: at % n,
        dst: ((at % n) + 1 + (at >= n ? 1 : 0)) % n,
    }));
    return { nodes, edges };
}

afterEach(() => {
    document.body.replaceChildren();
});

/**
 * Mount a batched element in 3D under a fixed layout and load a ring of `n` nodes.
 * @param n - The nodes.
 * @returns The element, at rest.
 */
async function loaded(n: number): Promise<Graphty> {
    const element = document.createElement("graphty-element");
    element.renderPath = "batched";
    element.viewMode = "3d";
    element.style.display = "block";
    element.style.width = "400px";
    element.style.height = "300px";
    document.body.appendChild(element);
    await element.updateComplete;
    await operationQueueOf(element.graph).waitForCompletion();
    const { nodes, edges } = ring(n);
    await element.session.data.addNodes(nodes);
    await element.graph.setLayout("fixed", { dim: 3 });
    await element.session.data.addEdges(edges);
    await operationQueueOf(element.graph).waitForCompletion();
    await element.waitForStableFrame();
    return element;
}

/** What one piece of long work looked like from the page. */
interface Watched {
    /** Each report, as `<task>:<phase>[:<outcome>]`. */
    reports: string[];
    /** The scene's drawing on the first animation frame after the start report, read by `look`. */
    frameAfterStart: string | undefined;
    /** The scene's drawing on each frame drawn before the end report, read by `look`. */
    drawnBeforeEnd: string[];
}

/**
 * Watch the element's long-work reports while `work` runs, and what the page shows around them.
 * @param element - The element.
 * @param look - What the scene draws now, in a word.
 * @param work - The work.
 * @returns What was seen, once the end report came.
 */
async function watch(element: Graphty, look: () => string, work: () => Promise<unknown>): Promise<Watched> {
    const seen: Watched = { reports: [], frameAfterStart: undefined, drawnBeforeEnd: [] };
    let ended = false;
    let end: () => void = () => undefined;
    const done = new Promise<void>((resolve) => {
        end = resolve;
    });
    const scene = element.graph.getScene();
    const drawn = scene.onAfterRenderObservable.add(() => {
        if (seen.reports.length > 0 && !ended) {
            seen.drawnBeforeEnd.push(look());
        }
    });
    const off = element.session.on("progress:changed", (change: ProgressChange) => {
        if (change.task !== "dimension" && change.task !== "layout") {
            return;
        }

        const first = seen.reports.length === 0;
        seen.reports.push(
            change.phase === "end" ? `${change.task}:end:${change.outcome ?? ""}` : `${change.task}:${change.phase}`,
        );
        if (first) {
            requestAnimationFrame(() => {
                seen.frameAfterStart = look();
            });
        }

        if (change.phase === "end") {
            ended = true;
            end();
        }
    });
    try {
        await work();
        await done;
    } finally {
        off();
        scene.onAfterRenderObservable.remove(drawn);
    }

    return seen;
}

describe("long work on a graph of 51,000 nodes and edges", () => {
    it("reports a 2D/3D switch, with a frame of the old scene before the work and the end once it is drawn", async () => {
        const element = await loaded(N);
        const dimension = (): string =>
            (element.graph.getScene().metadata as { twoD?: boolean } | null)?.twoD === true ? "2d" : "3d";

        const seen = await watch(element, dimension, () => element.setViewMode("2d"));

        assert.deepEqual(seen.reports, ["dimension:progress", "dimension:end:succeeded"]);
        assert.strictEqual(seen.frameAfterStart, "3d", "the page presented a frame before the switch ran");
        assert.include(seen.drawnBeforeEnd, "2d", "the end came once the switched scene was drawn");
    });

    it("reports a change of layout engine, with a frame of the old layout before the work", async () => {
        const element = await loaded(N);
        const engine = (): string => element.graph.getLayoutManager().layoutType ?? "none";

        const seen = await watch(element, engine, () => element.session.layout.set("circular"));

        assert.deepEqual(seen.reports, ["layout:progress", "layout:end:succeeded"]);
        assert.strictEqual(seen.frameAfterStart, "fixed", "the page presented a frame before the layout ran");
        assert.include(seen.drawnBeforeEnd, "circular", "the end came once the new layout was drawn");
    });
});

describe("work on a small graph", () => {
    it("reports neither a 2D/3D switch nor a change of layout", async () => {
        const element = await loaded(100);
        const reports: string[] = [];
        const off = element.session.on("progress:changed", (change: ProgressChange) => {
            reports.push(change.task);
        });
        await element.setViewMode("2d");
        await element.session.layout.set("circular");
        await operationQueueOf(element.graph).waitForCompletion();
        await element.waitForStableFrame();
        off();

        assert.deepEqual(reports, []);
    });
});
