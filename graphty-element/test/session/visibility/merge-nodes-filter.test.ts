/**
 * @file A load's filter condition after `session.data.mergeNodes` (#11680): the edges the merge
 * moves to the kept node keep their ids, so they are still the load's edges, and a keep condition
 * that judges only that load's elements hides the moved ones its range leaves out.
 */

import { assert, describe, it } from "vitest";

import { createGraphSession, type GraphSession } from "../../../session";

const GRAPHML = `<?xml version="1.0" encoding="UTF-8"?>
<graphml xmlns="http://graphml.graphdrawing.org/xmlns">
  <key id="w" for="edge" attr.name="importance" attr.type="double"/>
  <graph id="G" edgedefault="directed">
    <node id="a"/><node id="b"/><node id="copy"/><node id="c"/><node id="d"/>
    <edge source="a" target="b"><data key="w">0.9</data></edge>
    <edge source="b" target="c"><data key="w">0.1</data></edge>
    <edge source="copy" target="c"><data key="w">0.8</data></edge>
    <edge source="copy" target="d"><data key="w">0.03</data></edge>
    <edge source="a" target="copy"><data key="w">0.26</data></edge>
    <edge source="c" target="d"><data key="w">0.6</data></edge>
  </graph>
</graphml>`;

/**
 * The visible edges' importance, sorted.
 * @param session - The session.
 * @returns The values.
 */
function shown(session: GraphSession): number[] {
    return session.data
        .edges({ scope: "visible" })
        .map((edge) => Number(edge.importance))
        .sort((x, y) => x - y);
}

describe("a load's filter condition after a merge", () => {
    it("judges the moved edges as the load's own, by their own values", async () => {
        const session = createGraphSession();
        await session.data.import({ type: "graphml", config: { data: GRAPHML } });
        const [{ key }] = session.data.sources();
        const before = new Map(session.data.edges().map((edge) => [Number(edge.importance), edge.id]));
        await session.data.mergeNodes(["b", "copy"]);

        // The moved edges keep their ids, so the load still supplied them.
        for (const edge of session.data.edges()) {
            assert.strictEqual(edge.id, before.get(Number(edge.importance)));
            assert.deepStrictEqual(session.data.sourcesOf(edge.id, { kind: "edge" }), [key]);
        }

        await session.visibility.addCondition({
            id: "important",
            source: key,
            effect: "keep",
            rule: { kind: "range", attribute: "data.importance", min: 0.5 },
        });
        assert.deepStrictEqual(shown(session), [0.6, 0.8, 0.9]);

        // An exclude condition on the same load hides the moved matches too.
        await session.visibility.updateCondition("important", { on: false });
        await session.visibility.addCondition({
            id: "weak",
            source: key,
            effect: "exclude",
            rule: { kind: "range", attribute: "data.importance", max: 0.5 },
        });
        assert.deepStrictEqual(shown(session), [0.6, 0.8, 0.9]);
        session.dispose();
    });
});
