/**
 * @file The Hovered default row's look: `hoveredStyle`, set when the default rows are written,
 * is the ring the Hovered row draws on the node under the pointer; unset, the row writes nothing.
 * It is an ordinary row from then on.
 */

import { assert, describe, it } from "vitest";

import { createGraphSession, type GraphSession } from "../../src/session";

/** The look a consumer sets for the hovered node. */
const LOOK = { color: "#fab005", scale: 1.3, opacity: 0.5 } as const;

/**
 * A session holding two nodes, drawing the default rows.
 * @param config - Settings written with `startingRows`.
 * @returns The session.
 */
async function pair(config: Parameters<GraphSession["config"]["set"]>[0] = {}): Promise<GraphSession> {
    const session = createGraphSession();
    await session.data.addNodes([{ id: "a" }, { id: "b" }]);
    await session.config.set({ startingRows: true, ...config });
    return session;
}

/**
 * The ring color a node is drawn with (`node.outerBorderColor`).
 * @param session - The session.
 * @param node - The node.
 * @returns The color as upper-case hex, or undefined.
 */
function halo(session: GraphSession, node: string): string | undefined {
    return session.styles.explain({ node }).merged["node.outerBorderColor"]?.hex.toUpperCase();
}

/**
 * The Hovered row's id.
 * @param session - The session.
 * @returns Its id.
 */
function hoveredRow(session: GraphSession): string {
    const row = session.styles.tree().find((each) => each.name === "Hovered");
    assert.isDefined(row, "a Hovered row");
    return row.id;
}

describe("the Hovered row", () => {
    it("writes nothing without hoveredStyle, so the element draws no hover look of its own", async () => {
        const session = await pair();
        assert.isUndefined(session.config.hoveredStyle);
        assert.isUndefined(session.styles.get(hoveredRow(session))?.set);
        session.selection.hover("a");
        await session.styles.settled();
        assert.isUndefined(halo(session, "a"));
        session.dispose();
    });

    it("draws hoveredStyle's ring on the hovered node only, and is an ordinary row from then on", async () => {
        const session = await pair({ hoveredStyle: LOOK });
        assert.deepStrictEqual(session.styles.get(hoveredRow(session))?.set, {
            "node.outerBorderColor": "#FAB005",
            "node.outerBorderWidth": 0.15,
            "node.outerBorderOpacity": 0.5,
        });
        assert.isUndefined(halo(session, "a"));

        session.selection.hover("a");
        await session.styles.settled();
        assert.strictEqual(halo(session, "a"), "#FAB005");
        assert.isUndefined(halo(session, "b"));

        // Changing the setting later leaves the row as it was written.
        await session.config.set({ hoveredStyle: { ...LOOK, color: "#ff0000" } });
        assert.strictEqual(session.styles.get(hoveredRow(session))?.set?.["node.outerBorderColor"], "#FAB005");
        session.dispose();
    });

    it("saves hoveredStyle with the project only when it is set", async () => {
        const session = await pair({ hoveredStyle: LOOK });
        const reopened = createGraphSession();
        await reopened.project.open((await session.project.save()).text, { discard: true });
        assert.deepInclude(reopened.config.hoveredStyle ?? {}, { color: "#FAB005", scale: 1.3, opacity: 0.5 });
        session.dispose();
        reopened.dispose();
    });
});
