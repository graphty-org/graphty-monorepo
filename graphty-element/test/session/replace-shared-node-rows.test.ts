/**
 * @file Replacing a node table beside a separate edge table that only linked its nodes: a node the
 * newer node table drops goes with its links, as the edge table named it by its ends and supplied
 * no node row of its own (issue #11691).
 */

import { assert, describe, it } from "vitest";

import { createGraphSession } from "../../session";

const nodesCsv = (ids: string[]): string => ["id,name", ...ids.map((id) => `${id},name ${id}`)].join("\n");
const EDGES = "from,to\nA,B\nB,C\nC,D\nA,D\nA,Z\n";

describe("replaceSource beside an edge table that only linked nodes", () => {
    it("removes the nodes the newer node table drops", async () => {
        const session = createGraphSession();
        const nodes = await session.data.prepare({
            config: { file: new File([nodesCsv(["A", "B", "C", "D"])], "n.csv") },
        });
        await nodes.load({ mapping: { rowsAre: "nodes", key: "id" }, unmatched: "leave-out", mode: "merge" });
        const edges = await session.data.prepare({ config: { file: new File([EDGES], "e.csv") } });
        await edges.load({
            mapping: { rowsAre: "edges", source: "from", target: "to" },
            unmatched: "leave-out",
            mode: "merge",
        });
        assert.strictEqual(session.data.nodes({ scope: "graph" }).length, 4, "the edge table made no node");
        assert.strictEqual(session.data.edges({ scope: "graph" }).length, 4, "A-Z is left out");
        const key = session.data.sources()[0]?.key;
        assert.isDefined(key);

        await session.data.replaceSource(
            key,
            { config: { file: new File([nodesCsv(["A", "B", "E"])], "n2.csv") }, name: "n2.csv" },
            { mapping: { rowsAre: "nodes", key: "id" } },
        );

        const ids = session.data
            .nodes({ scope: "graph" })
            .map((node) => String(node.id))
            .sort();
        assert.deepStrictEqual(ids, ["A", "B", "E"], "C and D are in no node row any more");
        assert.deepStrictEqual(
            session.data.edges({ scope: "graph" }).map((edge) => [String(edge.source), String(edge.target)]),
            [["A", "B"]],
            "the links to C and D go with them",
        );
    });
});
