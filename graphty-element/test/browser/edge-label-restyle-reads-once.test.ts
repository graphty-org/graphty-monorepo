/**
 * @file A restyle that labels every edge from an attribute reads each edge's record once, on both render paths
 * (issue #11204).
 *
 * WHAT WENT WRONG. Preparing a bound channel walks its whole column to settle the scale's domain, and painting the
 * layer then read every element's value again, so an edge label restyle read each edge's record twice -- and each
 * read of a record loaded with `src` / `dst` keys copied it through a new set and entry list to drop those keys. At
 * 50,000 nodes and 500,000 edges those reads were 1.8 s of a 9.1 s restyle. Counted, never timed: the edge records
 * read, which a second walk doubles.
 */

import "../../src/graphty-element";

import { afterEach, assert, describe, it, vi } from "vitest";

import type { Graphty } from "../../index.js";
import { operationQueueOf } from "../../src/Graph";
import type { RenderPath } from "../../src/meshes/NodeBatch";
import { RecordMap } from "../../src/session/project/recordMap";

afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
});

const N = 24;
const NODES = Array.from({ length: N }, (_, id) => ({
    id,
    position: { x: (id % 6) * 1.6 - 4, y: Math.floor(id / 6) * 1.6 - 2.4, z: 0 },
}));
const EDGES = NODES.map(({ id }) => ({ src: id, dst: (id + 1) % N, name: `e${String(id)}` }));

/**
 * Mount a 2D element with the graph on fixed positions.
 * @param path - The render path.
 * @returns The element, its picture final.
 */
async function loaded(path: RenderPath): Promise<Graphty> {
    const element = document.createElement("graphty-element");
    element.renderPath = path;
    element.viewMode = "2d";
    element.style.display = "block";
    element.style.width = "400px";
    element.style.height = "300px";
    document.body.appendChild(element);
    await element.updateComplete;
    await operationQueueOf(element.graph).waitForCompletion();
    await element.graph.setLayout("fixed", { dim: 2 });
    element.nodeData = NODES;
    element.edgeData = EDGES;
    await operationQueueOf(element.graph).waitForCompletion();
    await element.waitForStableFrame();
    return element;
}

describe.each<RenderPath>(["objects", "batched"])("an edge label restyle on the %s path", (path) => {
    it("reads each edge's record once and labels every edge", async () => {
        const element = await loaded(path);
        // The columns are described once per data revision and shared by every reader -- the data panel, every
        // layer's check -- so they are described first: what is counted is the restyle's own reading.
        assert.isTrue(element.session.data.attributes().some((each) => each.kind === "edge" && each.name === "name"));

        const reads = vi.spyOn(RecordMap.prototype, "atCounter");
        await element.session.styles.add({
            name: "labels",
            target: "edge",
            selector: { match: "everything" },
            encode: { "edge.label": { by: "data.name", scale: "passthrough" } },
        });
        await element.waitForStableFrame();
        const read = reads.mock.calls.length;
        reads.mockRestore();

        const drawn = element.graph
            .getDataManager()
            .edgesByIndex.map((edge) =>
                edge?.label?.textRuns.map((line) => line.map((run) => run.text).join("")).join(""),
            )
            .filter((text) => text !== undefined)
            .sort();
        assert.deepEqual(drawn, EDGES.map(({ name }) => name).sort(), "every edge is labelled with its name");
        assert.isAtMost(read, EDGES.length, `edge records read by the restyle: ${String(read)}`);
        element.remove();
    });
});
