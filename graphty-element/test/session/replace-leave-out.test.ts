/**
 * @file Replacing a load that left unmatched edges out: a node the newer node table drops goes,
 * even when a left-out edge row of the copy still names it, as a fresh load of the copy never
 * makes it.
 */

import { assert, describe, it } from "vitest";

import { createGraphSession } from "../../session";

const nodesCsv = (ids: string[]): string =>
    ["id,cluster", ...ids.map((id) => `${id},${id === "C" || id === "D" ? 2 : 1}`)].join("\n");
const EDGES = "source,target\nA,B\nC,D\nA,C\n";

describe("replaceSource with unmatched leave-out", () => {
    it("removes the nodes the newer node table drops though a left-out edge names them", async () => {
        const session = createGraphSession();
        const draft = await session.data.prepare({
            config: {
                nodeFile: new File([nodesCsv(["A", "B", "C", "D"])], "n.csv"),
                edgeFile: new File([EDGES], "e.csv"),
            },
        });
        await draft.load({ unmatched: "leave-out" });
        assert.strictEqual(session.data.nodes().length, 4);
        const key = session.data.sources()[0]?.key;
        assert.isDefined(key);

        const report = await session.data.replaceSource(
            key,
            {
                config: {
                    nodeFile: new File([nodesCsv(["A", "B", "E"])], "n.csv"),
                    edgeFile: new File([EDGES], "e.csv"),
                },
            },
            { unmatched: "leave-out" },
        );

        const ids = session.data
            .nodes()
            .map((node) => String(node.id))
            .sort();
        assert.deepStrictEqual(ids, ["A", "B", "E"], "C and D are in no node row, and their edges are left out");
        assert.strictEqual(session.data.nodes().filter((node) => node.cluster === 2).length, 0);
        assert.deepStrictEqual(
            session.data.edges().map((edge) => [String(edge.source), String(edge.target)]),
            [["A", "B"]],
        );
        assert.strictEqual(report.nodes.removed, 2);
    });
});
