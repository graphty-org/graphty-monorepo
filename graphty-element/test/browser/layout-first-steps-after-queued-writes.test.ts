/**
 * @file A layout's first steps run over the whole run of queued graph writes (issue #10483).
 *
 * `nodeData` and `edgeData` assigned together are two commands. A frame that fell between them --
 * on a busy machine -- paid the owed pre-steps and stepped d3 over the nodes alone; the edges then
 * reheated it from wherever those steps had got to, so the same data drew another picture. d3 has no
 * seed, so nothing started it over. The frame here is the frame loop's layout step, taken once the
 * nodes are in and the edge write is still queued.
 */

import { afterEach, assert, describe, test } from "vitest";

import { Graphty } from "../../src/graphty-element";
import { dispatcherOf } from "../../src/session/dispatchers";

const NODES = Array.from({ length: 25 }, (_, i) => ({ id: `n${String(i)}` }));
const EDGES: { source: string; target: string }[] = [];
for (let cluster = 0; cluster < 5; cluster++) {
    const first = cluster * 5;
    for (let a = first; a < first + 5; a++) {
        for (let b = a + 1; b < first + 5; b++) {
            EDGES.push({ source: `n${String(a)}`, target: `n${String(b)}` });
        }
    }

    EDGES.push({ source: `n${String(first)}`, target: `n${String(((cluster + 1) % 5) * 5)}` });
}

const hosts: HTMLElement[] = [];

afterEach(() => {
    for (const host of hosts.splice(0)) {
        host.remove();
    }
});

/**
 * Draw the graph in 2D with d3, settled.
 * @param path - The render path.
 * @param frameBetween - Whether a frame's layout step runs after the nodes land, with the edge write still queued.
 * @returns Every row's settled position, and whether the edge write was queued when that frame ran.
 */
async function draw(
    path: "objects" | "batched",
    frameBetween: boolean,
): Promise<{ drawn: [number, number, number][]; queuedAtFrame: boolean | null }> {
    const host = document.createElement("div");
    host.style.width = "600px";
    host.style.height = "400px";
    document.body.append(host);
    hosts.push(host);

    const element = new Graphty();
    element.style.width = "100%";
    element.style.height = "100%";
    element.style.display = "block";
    element.renderPath = path;
    element.viewMode = "2d";
    element.layout = "d3";
    let queuedAtFrame: boolean | null = null;
    if (frameBetween) {
        const stop = element.graph.on("data-added", (event) => {
            if ((event as { dataType?: string }).dataType !== "nodes") {
                return;
            }

            stop();
            queuedAtFrame = dispatcherOf(element.graph.getSession()).graphWritesQueued;
            element.graph.getLayoutManager().step();
        });
    }

    element.nodeData = NODES;
    element.edgeData = EDGES;
    host.append(element);
    await element.waitForSettled();
    await element.waitForStableFrame();

    const session = element.graph.getSession();
    const at = { x: 0, y: 0, z: 0 };
    const drawn: [number, number, number][] = [];
    for (let row = 0; row < session.snapshot().nodeCount; row++) {
        session.positions.read(row, at);
        drawn.push([at.x, at.y, at.z]);
    }

    return { drawn, queuedAtFrame };
}

describe.each(["objects", "batched"] as const)("a d3 drawing on the %s path", (path) => {
    test("is the same whether or not a frame falls between the node write and the queued edge write", async () => {
        const { drawn: together } = await draw(path, false);
        const { drawn: split, queuedAtFrame } = await draw(path, true);

        assert.isTrue(queuedAtFrame, "the frame ran with the nodes in and the edge write still queued");
        assert.lengthOf(split, together.length);
        const xs = together.map((p) => p[0]);
        const ys = together.map((p) => p[1]);
        const width = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
        assert.isAbove(width, 0, "the drawing is spread out");
        for (const [row, at] of together.entries()) {
            for (const axis of [0, 1, 2] as const) {
                assert.closeTo(split[row][axis], at[axis], width * 1e-6, `row ${String(row)} axis ${String(axis)}`);
            }
        }
    });
});
