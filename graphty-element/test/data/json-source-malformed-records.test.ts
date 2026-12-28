/**
 * What the JSON reader does with records it cannot use as they are, and with the parse options a
 * caller can get wrong: a node or edge that is no object, a node with no id under an id path that
 * is an expression rather than a key, a pointer that is malformed or names the whole document, a
 * collection holding rows that are no objects, blank content, and a file that only looks like a
 * graphty document. Each is read through `getData()` and the reader's own error report, which is
 * what the element shows a reader of a failed or partial load.
 */
import { assert, describe, it } from "vitest";

import { JsonDataSource } from "../../src/data/JsonDataSource";
import { GraphtyError } from "../../src/errors";

interface Read {
    nodes: Record<string, unknown>[];
    edges: Record<string, unknown>[];
    errors: string[];
}

type Options = ConstructorParameters<typeof JsonDataSource>[0];

async function read(options: Options): Promise<Read> {
    const source = new JsonDataSource(options);
    const nodes: Record<string, unknown>[] = [];
    const edges: Record<string, unknown>[] = [];
    for await (const chunk of source.getData()) {
        nodes.push(...(chunk.nodes as unknown as Record<string, unknown>[]));
        edges.push(...(chunk.edges as unknown as Record<string, unknown>[]));
    }

    return {
        nodes,
        edges,
        errors: source
            .getErrorAggregator()
            .getErrors()
            .map((error) => error.message),
    };
}

async function refusal(options: Options): Promise<GraphtyError> {
    try {
        await read(options);
    } catch (error) {
        assert.instanceOf(error, GraphtyError);
        return error;
    }
    throw new Error("expected the read to be refused");
}

describe("node and edge records read by an id or endpoint expression", () => {
    it("reports each node that is no object or names no id, and keeps the rest", async () => {
        const data = JSON.stringify({
            nodes: [null, 7, "text", { id: "a" }, { name: "b" }, { colour: "red" }, { "rank()": "c" }],
            edges: [],
        });
        const { nodes, errors } = await read({ data, nodeIdPath: "rank()" });

        assert.deepEqual(nodes, [{ id: "a" }, { name: "b" }, { "rank()": "c" }]);
        assert.deepEqual(errors, [
            "Node at index 0 is null or undefined",
            "Node at index 1 is not an object (got number)",
            "Node at index 2 is not an object (got string)",
            "Node at index 5 is missing identifier field (expected 'id', 'name', 'key', 'label', or 'rank()')",
        ]);
    });

    it("reports each edge that is no object, and hands every object on for the element to resolve", async () => {
        const data = JSON.stringify({
            nodes: [{ id: "a" }, { id: "b" }],
            edges: [null, 3, { from: { id: "a" }, to: { id: "b" } }, { unrelated: true }],
        });
        const { edges, errors } = await read({ data, edgeSrcIdPath: "from.id", edgeDstIdPath: "to.id" });

        assert.deepEqual(edges, [{ from: { id: "a" }, to: { id: "b" } }, { unrelated: true }]);
        assert.deepEqual(errors, [
            "Edge at index 0 is null or undefined",
            "Edge at index 1 is not an object (got number)",
        ]);
    });
});

describe("the pointer option", () => {
    it("reads the whole document for the empty pointer", async () => {
        const data = JSON.stringify({ nodes: [{ id: "a" }, { id: "b" }], edges: [{ source: "a", target: "b" }] });
        const { nodes, edges } = await read({ data, pointer: "" });

        assert.deepEqual(
            nodes.map((node) => node.id),
            ["a", "b"],
        );
        assert.deepEqual(edges, [{ source: "a", target: "b" }]);
    });

    it("refuses a pointer with an escape RFC 6901 does not define", async () => {
        const error = await refusal({ data: JSON.stringify({ "a~2": [{ id: "x" }] }), pointer: "/a~2" });

        assert.strictEqual(error.code, "E_OPTION_RANGE");
        assert.deepInclude(error.details, { option: "pointer", value: "/a~2" });
    });

    it("reports each row of a collection that is no object, and reads the others", async () => {
        const data = JSON.stringify({ people: [{ id: "a" }, 5, null, { id: "b" }] });
        const { nodes, errors } = await read({ data, pointer: "/people" });

        assert.deepEqual(nodes, [{ id: "a" }, { id: "b" }]);
        assert.deepEqual(errors, ["Row at index 1 is not an object", "Row at index 2 is not an object"]);
    });

    it("reads an empty collection as no nodes and no edges", async () => {
        const { nodes, edges, errors } = await read({ data: JSON.stringify({ people: [] }), pointer: "/people" });

        assert.deepEqual([nodes, edges, errors], [[], [], []]);
    });
});

describe("readRows: a collection as one table for a draft", () => {
    it("has no table without a pointer, for text that does not parse, or for a pointer to an object", async () => {
        const data = JSON.stringify({ graph: { nodes: [] }, rows: [{ id: "a", n: 1 }] });

        assert.isNull(await new JsonDataSource({ data }).readRows());
        assert.isNull(await new JsonDataSource({ data: "{ not json", pointer: "/rows" }).readRows());
        assert.isNull(await new JsonDataSource({ data, pointer: "/graph" }).readRows());
        assert.deepEqual(await new JsonDataSource({ data, pointer: "/rows" }).readRows(), {
            rows: { columns: ["id", "n"], rows: [{ id: "a", n: 1 }], lines: null },
        });
    });
});

describe("content the reader takes as no graph, or as something else", () => {
    it("reads blank content as an empty graph with nothing reported", async () => {
        const { nodes, edges, errors } = await read({ data: "  \n\t " });

        assert.deepEqual([nodes, edges, errors], [[], [], []]);
    });

    it("reads a graphty-named kind with no integer version as data, and refuses one with a version", async () => {
        const nodes = [{ id: "a" }];
        const loose = await read({ data: JSON.stringify({ kind: "graphty-notes", version: "one", nodes, edges: [] }) });
        assert.deepEqual(
            loose.nodes.map((node) => node.id),
            ["a"],
        );

        const error = await refusal({ data: JSON.stringify({ kind: "graphty-styles", version: 1, nodes, edges: [] }) });
        assert.strictEqual(error.code, "E_PROJECT_FILE_AS_DATA");
        assert.deepEqual(error.details, { kind: "graphty-styles", use: "project.open" });
    });
});
