/**
 * A large GraphML file's first nodes are read from the head of the file and handed to the load
 * before the rest of the file is read, so they are drawn while it is (issue #10556). What the load
 * holds in the end is what one read of the whole file gives.
 */

import { assert, describe, test } from "vitest";

import type { DataSourceChunk } from "../../src/data/DataSource.js";
import { GraphMLDataSource } from "../../src/data/GraphMLDataSource.js";
import { allowEarlyRecords } from "../../src/data/lateRecords.js";
import { createGraphSession } from "../../src/session";

/**
 * A GraphML document of `count` nodes in a chain, each with a name and a score.
 * @param count - How many nodes.
 * @param after - Markup written after the nodes and edges, inside the graph.
 * @returns The document.
 */
function chain(count: number, after = ""): string {
    const lines = [
        `<?xml version="1.0" encoding="UTF-8"?>`,
        `<graphml xmlns="http://graphml.graphdrawing.org/xmlns">`,
        `<key id="name" for="node" attr.name="name" attr.type="string"/>`,
        `<key id="score" for="node" attr.name="score" attr.type="double"/>`,
        `<graph id="G" edgedefault="directed">`,
    ];
    for (let i = 0; i < count; i++) {
        lines.push(`<node id="n${i}"><data key="name">Person ${i}</data><data key="score">${i / 4}</data></node>`);
    }
    for (let i = 1; i < count; i++) {
        lines.push(`<edge source="n${i - 1}" target="n${i}"/>`);
    }
    lines.push(after, `</graph>`, `</graphml>`);
    return lines.join("\n");
}

/**
 * Every chunk a reader yields, and whether it had declared the file's direction when it yielded each.
 * @param source - The reader, allowed to yield early as a load allows it.
 * @returns The chunks and, per chunk, whether the whole file had been read (its direction declared).
 */
async function read(source: GraphMLDataSource): Promise<{ chunks: DataSourceChunk[]; whole: boolean[] }> {
    // As a load does, which writes the late records once the reader ends.
    allowEarlyRecords(source);
    const chunks: DataSourceChunk[] = [];
    const whole: boolean[] = [];
    for await (const chunk of source.getData()) {
        chunks.push(chunk);
        whole.push(source.declaredDirection !== null);
    }
    return { chunks, whole };
}

describe("a large GraphML file's head is read first", () => {
    test("the first chunk comes from the head, before the whole file is read, and the records are those of a whole read", async () => {
        const xml = chain(2500);
        const { chunks, whole } = await read(new GraphMLDataSource({ data: xml }));
        // Read whole: a chunk as large as the file leaves no head to read first.
        const once = await read(new GraphMLDataSource({ data: xml, chunkSize: 100_000 }));

        assert.strictEqual(chunks[0].nodes.length, 1000);
        assert.lengthOf(chunks[0].edges, 0);
        assert.isTrue(chunks[0].moreToRead);
        assert.isFalse(whole[0], "the first chunk came before the whole file was read");
        assert.isTrue(whole[1]);
        assert.isUndefined(chunks.at(-1)?.moreToRead);
        assert.deepEqual(
            chunks.flatMap((chunk) => chunk.nodes),
            once.chunks.flatMap((chunk) => chunk.nodes),
        );
        assert.deepEqual(
            chunks.flatMap((chunk) => chunk.edges),
            once.chunks.flatMap((chunk) => chunk.edges),
        );
        assert.isUndefined(once.chunks[0].moreToRead);
    });

    test("bytes are read the same way as text", async () => {
        const xml = chain(1500);
        const { chunks } = await read(new GraphMLDataSource({ data: new TextEncoder().encode(xml) }));
        assert.isTrue(chunks[0].moreToRead);
        assert.strictEqual(chunks.flatMap((chunk) => chunk.nodes).length, 1500);
        assert.strictEqual(chunks.flatMap((chunk) => chunk.edges).length, 1499);
    });

    test("a file of fewer nodes than a chunk, or of nothing after them, is read whole", async () => {
        const small = await read(new GraphMLDataSource({ data: chain(999) }));
        assert.lengthOf(small.chunks, 1);
        assert.isUndefined(small.chunks[0].moreToRead);

        const lines = chain(1000).split("\n");
        const nodesOnly = lines.filter((line) => !line.startsWith("<edge")).join("\n");
        const exact = await read(new GraphMLDataSource({ data: nodesOnly }));
        assert.isUndefined(exact.chunks[0].moreToRead);
    });

    test("a head with stored positions is not read first: the whole file places them", async () => {
        const lines = [
            `<?xml version="1.0"?>`,
            `<graphml xmlns="http://graphml.graphdrawing.org/xmlns">`,
            `<key id="x" for="node" attr.name="x" attr.type="double"/>`,
            `<key id="y" for="node" attr.name="y" attr.type="double"/>`,
            ...["r", "g", "b"].map((c) => `<key id="${c}" for="node" attr.name="${c}" attr.type="int"/>`),
            `<graph edgedefault="undirected">`,
        ];
        // Gephi's own drawing: x and y beside its r, g and b color keys.
        const rgb = `<data key="r">1</data><data key="g">2</data><data key="b">3</data>`;
        for (let i = 0; i < 1500; i++) {
            lines.push(`<node id="n${i}"><data key="x">${i}</data><data key="y">${-i}</data>${rgb}</node>`);
        }
        lines.push(`<edge source="n0" target="n1"/>`, `</graph>`, `</graphml>`);
        const { chunks } = await read(new GraphMLDataSource({ data: lines.join("\n") }));
        assert.isTrue(chunks.every((chunk) => chunk.moreToRead === undefined));
        assert.property(chunks[0].nodes[0], "position");
    });

    test("a node the file repeats after the head holds the repeat's values once the load ends", async () => {
        const xml = chain(1500, `<node id="n3"><data key="name">Renamed</data></node>`);
        const session = createGraphSession();
        await session.data.import({ type: "graphml", config: { data: xml } });
        const whole = createGraphSession();
        await whole.data.import({ type: "graphml", config: { data: xml, chunkSize: 100_000 } });

        const name = (each: ReturnType<typeof createGraphSession>): unknown =>
            (each.data.nodes().find((node) => node.id === "n3") as Record<string, unknown> | undefined)?.name;
        assert.strictEqual(name(whole), "Renamed", "a whole read takes the repeat's value");
        assert.strictEqual(name(session), "Renamed");
        assert.strictEqual(session.data.nodes().length, 1500);
        assert.strictEqual(session.data.edges().length, 1499);
        session.dispose();
        whole.dispose();
    });

    test("a draft and a plain getData() read the whole file once, so a repeated node keeps the repeat's values", async () => {
        const xml = chain(1500, `<node id="n3"><data key="name">Renamed</data></node>`);
        const session = createGraphSession();
        const draft = await session.data.prepare({ type: "graphml", config: { data: xml } });
        await draft.load();
        const n3 = session.data.nodes().find((node) => node.id === "n3") as Record<string, unknown> | undefined;
        assert.strictEqual(n3?.name, "Renamed");
        assert.strictEqual(session.data.nodes().length, 1500);
        session.dispose();

        const chunks: DataSourceChunk[] = [];
        for await (const chunk of new GraphMLDataSource({ data: xml }).getData()) {
            chunks.push(chunk);
        }
        assert.isTrue(chunks.every((chunk) => chunk.moreToRead === undefined));
        const records = chunks.flatMap((chunk) => chunk.nodes);
        assert.strictEqual(records.length, 1500);
        assert.strictEqual(records.find((record) => record.id === "n3")?.name, "Renamed");
    });
});
