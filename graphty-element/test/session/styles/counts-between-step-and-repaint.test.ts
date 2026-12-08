/**
 * @file A layer's counts read between a style edit that records a new undo step and the repaint
 * that follows it (issue #9981). `history:changed` is told when the step is recorded, before the
 * pass that prepares the edited layer has run: a read there must answer what the layer last
 * painted, never "painted on 0" for a layer that still paints its elements.
 */

import { assert, describe, it } from "vitest";

import { createGraphSession, type GraphSession } from "../../../src/session";

describe("styles.counts read on history:changed after a style edit", () => {
    it("answers the layer's last painted count, not 0", async () => {
        const session = createGraphSession();
        await session.data.addNodes(Array.from({ length: 5 }, (_, at) => ({ id: `n${String(at)}` })));
        const layer = await session.styles.add({
            name: "Red",
            target: "node",
            selector: { match: "everything" },
            set: { "node.color": "#ff0000" },
        });
        await session.styles.settled();
        assert.strictEqual(session.styles.counts(layer.id).painted["node.color"], 5);

        const seen: (number | undefined)[] = [];
        const stop = session.on("history:changed", () => {
            seen.push(session.styles.counts(layer.id).painted["node.color"]);
        });
        await session.styles.update(layer.id, { set: { "node.color": "#00ff00" } });
        await session.styles.settled();
        stop();

        assert.isAbove(seen.length, 0, "the edit recorded a step");
        assert.isTrue(
            seen.every((count) => count === 5),
            `every read on history:changed saw the layer paint: ${seen.join(",")}`,
        );
        assert.strictEqual(session.styles.counts(layer.id).painted["node.color"], 5);
        session.dispose();
    });

    it("answers 0 once the repaint lands for a layer that no longer paints anything", async () => {
        const session = createGraphSession();
        await session.data.addNodes(Array.from({ length: 3 }, (_, at) => ({ id: `n${String(at)}` })));
        const layer = await session.styles.add({
            name: "Red",
            target: "node",
            selector: { match: "everything" },
            set: { "node.color": "#ff0000" },
        });
        await session.styles.settled();
        await session.styles.update(layer.id, { set: {} });
        await session.styles.settled();
        assert.strictEqual(session.styles.counts(layer.id).painted["node.color"] ?? 0, 0);
        session.dispose();
    });
});

describe("styles.agreement read on history:changed after hiding a value (issue #11696)", () => {
    /**
     * Nine nodes in two groups under a layer that colors them by group.
     * @returns The session and the layer's id.
     */
    async function grouped(): Promise<{ session: GraphSession; id: string }> {
        const session = createGraphSession();
        await session.data.addNodes(Array.from({ length: 9 }, (_, at) => ({ id: `n${String(at)}`, group: at % 2 })));
        const layer = await session.styles.add({
            name: "Groups",
            target: "node",
            selector: { match: "has", path: "data.group" },
            encode: { "node.color": { by: "data.group", scale: "ordinal" } },
        });
        await session.styles.settled();
        return { session, id: layer.id };
    }

    it("answers the hidden value once its repaint lands, not the answer read before it", async () => {
        const { session, id } = await grouped();
        const before = JSON.stringify(session.styles.agreement("graph", "node.color"));

        let reads = 0;
        const stop = session.on("history:changed", () => {
            reads++;
            session.styles.agreement("graph", "node.color");
        });
        await session.styles.setValueHidden(id, "node.color", 0, true);
        await session.styles.settled();
        stop();
        const after = JSON.stringify(session.styles.agreement("graph", "node.color"));

        // The same edit with no read in between: what the agreement is once the repaint lands.
        const fresh = await grouped();
        await fresh.session.styles.setValueHidden(fresh.id, "node.color", 0, true);
        await fresh.session.styles.settled();
        const expected = JSON.stringify(fresh.session.styles.agreement("graph", "node.color"));

        assert.isAbove(reads, 0, "the edit recorded a step");
        assert.notStrictEqual(expected, before, "hiding the value changes the agreement");
        assert.strictEqual(after, expected);
        session.dispose();
        fresh.session.dispose();
    });
});
