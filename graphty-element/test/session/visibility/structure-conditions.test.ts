/**
 * @file A structure condition (isolated, degree, a neighborhood, repeated edges, the largest
 * component) reads the graph the other conditions leave, not the whole graph, wherever it stands in
 * the list (issues #11397, #11627).
 */
import { assert, describe, it } from "vitest";

import { createGraphSession, type FilterConditionInput, type GraphSession, type RuleTree } from "../../../session";

/** One component over every edge; only a-b, b-c and d-e weigh 6 or more. */
const DATA = JSON.stringify({
    nodes: ["a", "b", "c", "d", "e", "f", "g"].map((id) => ({ id })),
    edges: [
        { src: "a", dst: "b", weight: 9 },
        { src: "b", dst: "c", weight: 7 },
        { src: "d", dst: "e", weight: 8 },
        { src: "a", dst: "d", weight: 1 },
        { src: "c", dst: "f", weight: 2 },
        { src: "f", dst: "g", weight: 1 },
        // A second a-b edge, light: once the light edges go it repeats nothing.
        { src: "a", dst: "b", weight: 1 },
    ],
});

const HEAVY: RuleTree = { kind: "range", attribute: "data.weight", min: 6 };
const LIGHT: RuleTree = { kind: "range", attribute: "data.weight", max: 5 };
const KEEP_HEAVY: FilterConditionInput = { id: "heavy", effect: "keep", rule: HEAVY };
const DROP_LIGHT: FilterConditionInput = { id: "light", effect: "exclude", rule: LIGHT };

async function shown(conditions: readonly FilterConditionInput[]): Promise<string[]> {
    const session: GraphSession = createGraphSession({ workingGraph: false });
    await session.data.import({ type: "json", config: { data: DATA } });
    await session.visibility.setConditions([...conditions]);
    const nodes = [...session.visibility.nodes].map(String).sort();
    session.dispose();
    return nodes;
}

describe("structure conditions read what the other conditions leave", () => {
    it("keeps the largest component of the edges an edge card kept, after except isolated", async () => {
        const nodes = await shown([
            KEEP_HEAVY,
            { id: "isolated", effect: "exclude", rule: { kind: "isolated" } },
            { id: "largest", effect: "keep", rule: { kind: "member", of: "largest-component" } },
        ]);
        assert.deepStrictEqual(nodes, ["a", "b", "c"]);
    });

    it("counts a node whose every edge another card hid as isolated, in either order", async () => {
        const isolated: FilterConditionInput = { id: "isolated", effect: "exclude", rule: { kind: "isolated" } };
        // Over the whole graph, one component, no node is isolated: alone, the card hides nothing.
        assert.deepStrictEqual(await shown([isolated]), ["a", "b", "c", "d", "e", "f", "g"]);
        assert.deepStrictEqual(await shown([DROP_LIGHT, isolated]), ["a", "b", "c", "d", "e"]);
        assert.deepStrictEqual(await shown([isolated, DROP_LIGHT]), ["a", "b", "c", "d", "e"]);
    });

    it("counts degree, walks a neighborhood and finds repeats over the edges the other cards kept", async () => {
        const degree: FilterConditionInput = { id: "degree", effect: "keep", rule: { kind: "degree", min: 2 } };
        assert.deepStrictEqual(await shown([DROP_LIGHT, degree]), ["b"]);
        const near: FilterConditionInput = {
            id: "near",
            effect: "keep",
            rule: { kind: "neighborhood", seeds: ["a"], depth: 5 },
        };
        assert.deepStrictEqual(await shown([DROP_LIGHT, near]), ["a", "b", "c"]);

        const session = createGraphSession({ workingGraph: false });
        await session.data.import({ type: "json", config: { data: DATA } });
        const repeated: FilterConditionInput = { id: "repeated", effect: "exclude", rule: { kind: "repeated-edge" } };
        await session.visibility.setConditions([repeated]);
        assert.strictEqual(session.visibility.edges.size, 6, "over the whole graph the second a-b edge repeats");
        await session.visibility.setConditions([DROP_LIGHT, repeated]);
        assert.strictEqual(session.visibility.edges.size, 3, "after the light edges go, nothing repeats");
        session.dispose();
    });
});

describe("a neighborhood walks only the edges an edges card keeps", () => {
    it("does not reach a node through an edge a group edges card hid, as the app's cards write it", async () => {
        const session = createGraphSession({ workingGraph: false });
        await session.data.import({ type: "json", config: { data: DATA } });
        await session.visibility.addCondition({
            effect: "keep",
            rule: {
                kind: "union",
                side: "edges",
                within: "graph",
                branches: [{ start: "all", steps: [{ op: "keep", rule: HEAVY }] }],
            },
        });
        await session.visibility.addCondition({
            effect: "keep",
            rule: { kind: "neighborhood", seeds: ["a"], depth: 1 },
        });
        const nodes = [...session.visibility.nodes].map(String).sort();
        session.dispose();
        // a reaches b over a heavy edge; d only over the light a-d edge the card hides.
        assert.deepStrictEqual(nodes, ["a", "b"]);
    });
});
