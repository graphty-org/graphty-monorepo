/**
 * @file A layout that cannot place the graph an add leaves -- planar over the edges of K5 -- is
 * reported on the element's error channel before the awaited add resolves, on both render paths, so
 * a consumer that awaits the add and then reads its errors sees it.
 */

import "../../src/graphty-element";

import { afterEach, assert, describe, it } from "vitest";

import { operationQueueOf } from "../../src/Graph";
import type { RenderPath } from "../../src/meshes/NodeBatch";

afterEach(() => {
    document.body.replaceChildren();
});

describe("a layout error during an add", () => {
    for (const path of ["objects", "batched"] as RenderPath[]) {
        it(`is reported before the add resolves (${path})`, async () => {
            const element = document.createElement("graphty-element");
            element.renderPath = path;
            element.style.display = "block";
            element.style.width = "400px";
            element.style.height = "300px";
            document.body.appendChild(element);
            await element.updateComplete;
            await operationQueueOf(element.graph).waitForCompletion();

            await element.graph.setLayout("planar");
            const ids = ["a", "b", "c", "d", "e"];
            await element.session.data.addNodes(ids.map((id) => ({ id })));
            const errors: unknown[] = [];
            element.graph.on("error", (event) => errors.push(event));

            // The edges of K5, which planar refuses.
            await element.session.data.addEdges(ids.flatMap((src, i) => ids.slice(i + 1).map((dst) => ({ src, dst }))));

            assert.lengthOf(errors, 1, "reported once, before the add resolved");
        });
    }
});
