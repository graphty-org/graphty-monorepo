/**
 * @file A peek is drawn by an ordinary layer: the default rows' Peeked row selects the state
 * `"peeked"`, `styles.list()` lists it, `styles.update` changes it, and a reader's own layer on the
 * same state draws a peek like any other.
 */

import { assert, describe, it } from "vitest";

import { createGraphSession, type GraphSession } from "../../src/session";

/**
 * A session holding three nodes and an edge, drawing the default rows.
 * @returns The session.
 */
async function graph(): Promise<GraphSession> {
    const session = createGraphSession();
    await session.data.addNodes([{ id: "a" }, { id: "b" }, { id: "c" }]);
    await session.data.addEdges([{ source: "a", target: "b" }]);
    await session.config.set({ startingRows: true });
    return session;
}

/**
 * The id of the one edge.
 * @param session - The session.
 * @returns Its id.
 */
function edgeId(session: GraphSession): string {
    const [edge] = session.data.edges();
    assert.isDefined(edge);
    return edge.id;
}

/**
 * The halo color a node is drawn with, and the layer it came from.
 * @param session - The session.
 * @param node - The node.
 * @returns The color as upper-case hex and the layer's id, or undefined.
 */
function halo(session: GraphSession, node: string): { hex?: string; layer?: string } {
    const explained = session.styles.explain({ node });
    const hex = explained.merged["node.haloColor"]?.hex.toUpperCase();
    const layer = explained.channels.find((each) => each.channel === "node.haloColor")?.layerId;
    return hex === undefined ? {} : { hex, layer };
}

describe("the Peeked row", () => {
    it("draws a peek from an ordinary layer that styles.list() lists and styles.update changes", async () => {
        const session = await graph();
        const peeked = session.styles
            .list()
            .find(
                (layer) =>
                    layer.target === "node" && layer.selector.match === "state" && layer.selector.state === "peeked",
            );
        assert.isDefined(peeked, "a layer on the state peeked");
        assert.isUndefined(halo(session, "a").hex, "nothing peeked yet");
        assert.notStrictEqual(peeked.locked, true, "a layer like any other");

        await session.selection.peek({ ids: ["a"] });
        await session.styles.settled();
        assert.deepStrictEqual(halo(session, "a"), { hex: "#334155", layer: peeked.id });
        assert.isUndefined(halo(session, "b").hex, "only what the peek names");
        assert.strictEqual(
            session.styles.explain({ edge: edgeId(session) }).merged["edge.bandColor"],
            undefined,
            "an edge the peek leaves out",
        );

        await session.styles.update(peeked.id, { set: { "node.haloColor": "#ff0000" } });
        await session.styles.settled();
        assert.strictEqual(halo(session, "a").hex, "#FF0000");

        await session.selection.peek(null);
        await session.styles.settled();
        assert.isUndefined(halo(session, "a").hex, "cleared with the peek");
        session.dispose();
    });

    it("draws nothing once the row is removed: no layer of the element's own draws a peek", async () => {
        const session = await graph();
        const row = session.styles.tree().find((each) => each.name === "Peeked");
        assert.isDefined(row);
        await session.styles.deleteRow(row.id);

        await session.selection.peek({ ids: ["a"] });
        await session.styles.settled();
        assert.isUndefined(halo(session, "a").hex);
        session.dispose();
    });

    it("lets any layer on the state peeked draw it, edges too", async () => {
        const session = createGraphSession();
        await session.data.addNodes([{ id: "a" }, { id: "b" }]);
        await session.data.addEdges([{ source: "a", target: "b" }]);
        await session.styles.add({
            name: "Mine",
            target: "edge",
            selector: { match: "state", state: "peeked" },
            set: { "edge.bandColor": "#00ff00" },
        });

        await session.selection.peek({ ids: [edgeId(session)] });
        await session.styles.settled();
        assert.strictEqual(
            session.styles.explain({ edge: edgeId(session) }).merged["edge.bandColor"]?.hex.toUpperCase(),
            "#00FF00",
        );
        session.dispose();
    });
});
