/**
 * The card model's words for what the other card tests leave out: an Ends card read either way,
 * an absent value, a list of picked ids, data source cards, a Top card over the edges, a rule no
 * card edits, a long row name, the selection's own row and turning a row's node or edge part on
 * and off. A real headless session throughout, so every field and fact is the element's own.
 */

import { createGraphSession, type GraphSession } from "@graphty/graphty-element/session";
import { afterEach, assert, describe, it } from "vitest";

import {
    type Card,
    type CardField,
    cardFields,
    cardsName,
    cardWords,
    nodeCards,
    selectionName,
    writeKind,
} from "../cards";

const sessions: GraphSession[] = [];

afterEach(() => {
    for (const session of sessions.splice(0)) {
        session.dispose();
    }
});

/**
 * A headless session over four scored nodes in a chain, with weighted edges.
 * @returns the session.
 */
async function chain(): Promise<GraphSession> {
    const session = createGraphSession();
    sessions.push(session);
    await session.data.addNodes(
        ["a", "b", "c", "d"].map((id, i) => ({ id, score: i + 1, nickname: `the node called ${id}` })),
    );
    await session.data.addEdges([
        { source: "a", target: "b", weight: 1 },
        { source: "b", target: "c", weight: 2 },
        { source: "c", target: "d", weight: 3 },
    ]);
    return session;
}

/**
 * One field of a kind, by its path.
 * @param session - the session.
 * @param side - node or edge.
 * @param path - the field's path.
 * @returns the field.
 */
function fieldOf(session: GraphSession, side: "node" | "edge", path: string): CardField {
    const field = cardFields(session, side).find((each) => each.path === path);
    if (field === undefined) {
        throw new Error(`no field ${path}`);
    }
    return field;
}

describe("a card's words", () => {
    it("says an Ends card either way, an absent value and a list of picked ids", async () => {
        const session = await chain();
        const score = fieldOf(session, "node", "data.score");
        const nickname = fieldOf(session, "node", "data.nickname");
        assert.strictEqual(
            cardWords(session, { type: "ends", key: "ends", reading: "incident" }),
            "Ends: either in this layer's nodes",
        );
        assert.strictEqual(
            cardWords(session, { type: "number", key: "score", field: score, match: "absent" }),
            `${score.name}: no value`,
        );
        const list: Card = {
            type: "text",
            key: "nickname",
            field: nickname,
            match: "list",
            text: "",
            caseSensitive: false,
            ids: ["a", "b"],
        };
        assert.notStrictEqual(cardWords(session, list), cardWords(session, { ...list, ids: undefined }));
    });

    it("names a data source card's sources, a removed one, and counts more than three", async () => {
        const session = await chain();
        const field = fieldOf(session, "node", "data.score");
        const card = (sources: string[]): Card => ({ type: "source", key: "source", field, sources });
        assert.strictEqual(cardWords(session, card(["gone"])), `${field.name}: a removed source`);
        assert.strictEqual(cardWords(session, card(["1", "2", "3", "4"])), `${field.name}: 4 sources`);
    });

    it("says a Top card over the edges, and over what is shown", async () => {
        const session = await chain();
        const weight = fieldOf(session, "edge", "data.weight");
        const top = (field: CardField, count: number): Card => ({
            type: "number",
            key: "weight",
            field,
            match: "top",
            top: count,
        });
        assert.strictEqual(cardWords(session, top(weight, 1)), `top 1 by ${weight.name}`);
        assert.strictEqual(cardWords(session, top({ ...weight, within: "visible" }, 3)), `${weight.name}: all 3`);
    });
});

describe("a rule no card edits", () => {
    it("names a saved selection, or says it is gone", async () => {
        const session = await chain();
        const fields = cardFields(session, "node");
        const set = session.sets.create({ kind: "fixed", nodes: ["a"], reading: "induced" }, { name: "Hubs" });
        const words = (of: string): string =>
            cardWords(
                session,
                nodeCards(session, { match: "rule", where: { kind: "member", of: { set: of } } }, fields)[0],
            );
        assert.strictEqual(words(set), "In a saved selection: Hubs");
        assert.strictEqual(words("gone"), "In a saved selection: a saved selection");
    });

    it("picks edges by hand with no nodes", async () => {
        const session = await chain();
        const edge = session.data.edges()[0];
        const [card] = nodeCards(session, { match: "ids", edges: [edge.id] }, cardFields(session, "node"));
        assert.strictEqual(card.type, "fixed");
        assert.notStrictEqual(cardWords(session, card), "");
    });
});

describe("a row's name from its cards", () => {
    it("shortens a long name to its fields, then to the first field and how many more", async () => {
        const session = await chain();
        const score = fieldOf(session, "node", "data.score");
        const nickname = fieldOf(session, "node", "data.nickname");
        const picked = nodeCards(session, { match: "ids", nodes: ["a", "b"] }, cardFields(session, "node"))[0];
        const cards: Card[] = [
            { type: "number", key: "score", field: score, match: "range", min: 1, max: 3 },
            {
                type: "text",
                key: "nickname",
                field: nickname,
                match: "substring",
                text: "called",
                caseSensitive: false,
            },
            picked,
        ];
        const name = cardsName(session, cards);
        assert.isDefined(name);
        assert.isAtMost(name?.length ?? 0, `${score.name} +2`.length + 20);
        assert.match(name ?? "", new RegExp(`^${score.name}`));
    });
});

describe("the selection's own row", () => {
    it("is named by one edge's ends, or by how many are selected", async () => {
        const session = await chain();
        const [edge] = session.data.edges();
        await session.selection.apply({ edges: [edge.id] });
        assert.strictEqual(selectionName(session), "a -> b");
        await session.selection.apply({ nodes: ["a", "b"] }, "replace");
        assert.notStrictEqual(selectionName(session), "a");
    });

    it("is named by the rule that selected it", async () => {
        const session = await chain();
        await session.selection.apply({ text: "=score >= `3`" });
        assert.notStrictEqual(selectionName(session), "");
        assert.notInclude(selectionName(session), "=");
    });
});

describe("turning a row's node or edge part on and off", () => {
    it("adds an edge part that follows the node cards, removes the node part, and does nothing twice", async () => {
        const session = await chain();
        const layer = await session.styles.add({
            name: "High",
            target: "node",
            selector: { match: "rule", where: { kind: "threshold", path: "data.score", above: 2 } },
            set: { "node.size": 2 },
        });
        const row = layer.row ?? layer.id;
        assert.isTrue(await writeKind(session, session, row, "edge", true));
        const parts = session.styles.parts(row);
        assert.isDefined(parts?.edge);
        assert.isFalse(await writeKind(session, session, row, "edge", true), "the edge part is already on");
        assert.isTrue(await writeKind(session, session, row, "node", false));
        assert.isUndefined(session.styles.parts(row)?.node);
        assert.isFalse(await writeKind(session, session, row, "edge", false), "the last part stays");
        assert.isTrue(await writeKind(session, session, row, "node", true));
        assert.isDefined(session.styles.parts(row)?.node);
    });
});
