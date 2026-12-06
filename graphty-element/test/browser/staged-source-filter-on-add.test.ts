/**
 * @file A filter made for a staged source judges its rows once the source is added, on either render path.
 *
 * WHAT WENT WRONG. Adding a staged source writes its nodes, then which source supplied them. Under
 * "batched" the layout reads the shown nodes as the rows arrive, between the two writes, so the masks
 * were evaluated with the new rows as no source's: the source's filter judged none of them and kept all.
 * The provenance write did not move the masks' tag, so they stayed that way: four rooms shown, not two.
 */
import { afterEach, assert, describe, test } from "vitest";

import { featuresFrom, Graph } from "../../src/Graph.js";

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
 * A CSV source.
 * @param name - The file's name.
 * @param data - Its text.
 * @returns The source input.
 */
function csv(name: string, data: string): { type: string; config: { data: string }; name: string } {
    return { type: "csv", config: { data }, name };
}

describe("a filter made for a staged source", () => {
    for (const path of ["objects", "batched"] as const) {
        test(`judges the source's rows once it is added (${path})`, async () => {
            const container = document.createElement("div");
            container.style.width = "400px";
            container.style.height = "300px";
            document.body.appendChild(container);
            containers.push(container);
            const graph = new Graph(container);
            graphs.push(graph);
            featuresFrom(graph, () => ["source-steps"]);
            await graph.init();
            graph.setRenderPath(path);
            const session = graph.getSession();
            await session.data.import(csv("people.csv", "badge,name\nB1,Ann\nB2,Bo\nB3,Cy"), { key: "badge" });
            const rooms = await session.data.stage(csv("rooms.csv", "room,floor\nR1,1\nR2,2\nR3,3\nR4,9"), {
                key: "room",
            });
            await session.visibility.addCondition({
                effect: "keep",
                on: true,
                source: rooms,
                rule: { kind: "range", attribute: "data.floor", min: 3 },
            });
            assert.strictEqual(session.visibility.summary.visibleNodes, 3, "the people stay");

            await session.data.add(rooms);
            await graph.waitForSettled();
            assert.strictEqual(session.visibility.summary.visibleNodes, 5, "three people and two rooms of four");
        });
    }
});
