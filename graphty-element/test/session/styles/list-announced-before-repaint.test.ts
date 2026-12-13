/**
 * @file `styles.list()` shows a write as soon as it is dispatched, while `style:changed` follows
 * the repaint that write starts (#10726). `style:list-changed` is the event that announces the
 * list: it fires as soon as what `list()` returns has changed, before the repaint.
 */

import { assert, describe, it } from "vitest";

import type { NodeId } from "../../../src/catalog/types";
import type { GraphSession } from "../../../src/session/types";
import { makeSession } from "../helpers";

/**
 * A session of two nodes.
 * @returns The session.
 */
function session(): GraphSession {
    const harness = makeSession();
    harness.add([{ id: "a" }, { id: "b" }]);
    return harness.session;
}

const SPEC = {
    name: "Red a",
    target: "node",
    selector: { match: "ids", nodes: ["a" as NodeId] },
    set: { "node.color": "#d55e00" },
} as const;

describe("styles.list() and the events that announce it", () => {
    it("lists a write before style:changed announces it (the window #10726 names)", async () => {
        const graph = session();
        let announced = 0;
        graph.on("style:changed", () => announced++);

        const run = graph.styles.add(SPEC);
        assert.isTrue(
            graph.styles.list().some((layer) => layer.name === SPEC.name),
            "list() shows the layer at once",
        );
        assert.strictEqual(announced, 0, "style:changed waits for the repaint");
        await run;
        assert.strictEqual(announced, 1);
    });

    it("announces the list change with style:list-changed before the repaint", async () => {
        const graph = session();
        const seen: { names: string[]; cause: string; changedBefore: number }[] = [];
        let changed = 0;
        graph.on("style:changed", () => changed++);
        graph.on("style:list-changed", ({ cause }) => {
            seen.push({ names: graph.styles.list().map((layer) => layer.name ?? ""), cause, changedBefore: changed });
        });

        const run = graph.styles.add(SPEC);
        assert.lengthOf(seen, 1, "told as soon as the write is dispatched");
        assert.include(seen[0]?.names, SPEC.name, "and list() already shows it when told");
        assert.strictEqual(seen[0]?.changedBefore, 0, "before style:changed");
        assert.strictEqual(seen[0]?.cause, "command");
        await run;
        await graph.styles.settled();

        await graph.undo();
        assert.lengthOf(seen, 2, "an undo is told too");
        assert.notInclude(seen[1]?.names, SPEC.name);
        assert.strictEqual(seen[1]?.cause, "undo");
    });

    it("is not told for a write that leaves the list as it was", async () => {
        const graph = session();
        await graph.styles.settled();
        let told = 0;
        graph.on("style:list-changed", () => told++);

        await graph.data.addNodes([{ id: "c" }]);
        assert.strictEqual(told, 0, "a data write does not change list()");
    });
});
