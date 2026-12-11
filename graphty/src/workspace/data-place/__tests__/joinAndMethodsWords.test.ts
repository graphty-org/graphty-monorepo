/**
 * The Data place's words for a joined table's details, a load's format and size, a refused label,
 * a column's glyph and a result's methods text, read over a real headless session where the
 * element's own facts are needed.
 */

import type { AttributeDescriptor } from "@graphty/graphty-element/catalog";
import { createGraphSession, type GraphSession, type LoadedSource } from "@graphty/graphty-element/session";
import { afterEach, assert, describe, it } from "vitest";

import {
    attributeRows,
    columnGlyph,
    countWords,
    fileKindChoices,
    labelRefusalWords,
    leftOutFacts,
    methodsWords,
    sourceFacts,
} from "../words";

const sessions: GraphSession[] = [];

afterEach(() => {
    for (const session of sessions.splice(0)) {
        session.dispose();
    }
});

const PEOPLE: LoadedSource = {
    key: "people",
    kind: "file",
    name: "people.csv",
    counts: { nodes: 3, edges: 0 },
    added: { nodes: 3, edges: 0 },
    tables: ["people.csv"],
};

/**
 * A load's facts by name, over every section.
 * @param source - the load.
 * @param sources - every load.
 * @param waiting - it is a network load that has not run.
 * @returns the facts by name.
 */
function factsOf(
    source: LoadedSource,
    sources: readonly LoadedSource[] = [source],
    waiting = false,
): Record<string, string | number> {
    const { source: about, statistics, join } = sourceFacts(source, sources, { issues: 0, waiting });
    return Object.fromEntries([...about, ...statistics, ...join].map(({ name, value }) => [name, value]));
}

/**
 * A joined table's load.
 * @param shape - how its rows were read.
 * @param extra - what else its join record holds.
 * @returns the load.
 */
function joined(
    shape: NonNullable<LoadedSource["join"]>["shape"],
    extra: { via?: string; unread?: number } = {},
): LoadedSource {
    return {
        ...PEOPLE,
        key: "scores",
        kind: "join",
        name: "scores.csv",
        joinedOnto: "people",
        join: {
            shape,
            source: "scores",
            onto: "people",
            choices: {
                keys: [
                    { file: "who", graph: "data.name" },
                    { file: "id", graph: "id" },
                ],
                ...(extra.via === undefined ? {} : { via: extra.via }),
            },
            columns: [],
            matched: 2,
            rows: 4,
            table: {
                name: "scores.csv",
                columns: ["who", "score"],
                rows: [],
                ...(extra.unread === undefined ? {} : { unreadRows: extra.unread }),
            },
        },
    };
}

describe("a joined table's details", () => {
    it("names what it joined onto, its keys, the table it went through and the lines it could not read", () => {
        const facts = factsOf(joined("edge-values", { via: "people", unread: 2 }), [PEOPLE, joined("edge-values")]);
        assert.strictEqual(facts["Joined onto"], "people.csv");
        assert.strictEqual(facts["Reads as"], "Values on edges");
        assert.strictEqual(facts.Key, "who = name, id = Id");
        assert.strictEqual(facts.Through, "people.csv");
        assert.strictEqual(facts["Lines not read"], 2);
        assert.strictEqual(facts["Edges matched"], 2);
        assert.notProperty(facts, "Nodes", "a join of values adds no nodes of its own");
    });

    it("counts what each shape matched", () => {
        assert.strictEqual(factsOf(joined("merge"))["Nodes matched"], 2);
        assert.strictEqual(factsOf(joined("rows"))["Rows matched"], 2);
        assert.notProperty(factsOf(joined("rows")), "Joined onto", "the load it joined onto is gone");
    });
});

describe("a load's details", () => {
    it("tells a TSV from a CSV by its name, and says sizes in bytes and megabytes", () => {
        assert.strictEqual(factsOf({ ...PEOPLE, name: "people.tsv", type: "csv", size: 45 }).Format, "TSV");
        assert.strictEqual(factsOf({ ...PEOPLE, name: "people.tsv", type: "csv", size: 45 }).Size, "45 B");
        assert.strictEqual(factsOf({ ...PEOPLE, type: "gml", size: 1_400_000 }).Size, "1.4 MB");
        assert.strictEqual(factsOf({ ...PEOPLE, kind: "sample", name: undefined, type: "csv" }).Format, "CSV");
    });

    it("says a network load that has not run waits, and what an expansion's limit capped", () => {
        const facts = factsOf({ ...PEOPLE, kind: "server", capped: 1 }, undefined, true);
        assert.strictEqual(facts.Status, "Not fetched yet");
        assert.strictEqual(facts["Capped expansions"], 1);
    });

    it("counts a load that brought part of what its source holds", () => {
        assert.strictEqual(
            countWords({ ...PEOPLE, counts: { nodes: 0, edges: 0 }, total: 1, totalEdges: 1 }),
            "0 of 1 node, 0 of 1 edge",
        );
    });

    it("offers a kind named after the file, or none without a load", () => {
        assert.deepEqual(fileKindChoices(PEOPLE, "person"), ["people", "person"]);
        assert.deepEqual(fileKindChoices(undefined, null), []);
    });

    it("leaves out a missing value and a load that kept no edges", () => {
        const facts = leftOutFacts({
            rows: 1,
            values: 0,
            endColumns: { source: "from", target: "to" },
            edges: [{ source: "a", target: "b", line: 3, values: { weight: null } }],
        });
        assert.deepEqual(facts.missing, { name: "Missing nodes", value: 0 });
        assert.deepEqual(facts.rows[0].facts.at(-1), { name: "weight", value: "" });
        assert.deepEqual(leftOutFacts({ rows: 2, values: 0 }).rows, []);
    });
});

describe("a column's words", () => {
    it("says why a column cannot be a label", () => {
        assert.strictEqual(
            labelRefusalWords({ code: "E_UNSUPPORTED", params: { measurement: null } }),
            "Has no values",
        );
        assert.strictEqual(
            labelRefusalWords({ code: "E_UNSUPPORTED", params: { measurement: "quantitative" } }),
            "Cannot be drawn as a label",
        );
        assert.strictEqual(labelRefusalWords({ code: "E_LOCKED", params: {} }), "Cannot be drawn as a label");
    });

    it("names a result's run, or says it came from a run when the run is gone", () => {
        const result = {
            kind: "node",
            name: "degree",
            path: "data.degree",
            origin: "result",
            runId: "r1",
            completeness: 1,
        };
        const rows = attributeRows([result as AttributeDescriptor], "node");
        assert.strictEqual(rows[0].typeWord, "Result of a run");
        const named = attributeRows([result as AttributeDescriptor], "node", "", () => "Degree");
        assert.strictEqual(named[0].typeWord, "Result of Degree");
    });

    it("draws a result column as a result, and a text column as text", async () => {
        const session = createGraphSession();
        sessions.push(session);
        await session.data.addNodes([
            { id: "a", name: "Ann" },
            { id: "b", name: "Ben" },
        ]);
        const result = { kind: "node", name: "degree", path: "data.degree", origin: "result" } as AttributeDescriptor;
        assert.strictEqual(columnGlyph(session, result), "result");
        const name = session.data.attributes().find((each) => each.kind === "node" && each.name === "name");
        assert.isDefined(name);
        if (name !== undefined) {
            assert.notStrictEqual(columnGlyph(session, name), "result");
        }
    });
});

describe("a result's methods text", () => {
    it("names the method, its settings and its seed", async () => {
        const session = createGraphSession();
        sessions.push(session);
        await session.data.addNodes([{ id: "a" }, { id: "b" }, { id: "c" }]);
        await session.data.addEdges([
            { source: "a", target: "b" },
            { source: "b", target: "c" },
        ]);
        const plain = session.runs.start("degree", {}, { style: false });

        assert.include(methodsWords(session, plain), "was computed over 3 nodes and 2 edges, with direction = total.");
        // A run whose method left the catalog and that took no settings, as a reopened project holds it.
        const bare = methodsWords(session, {
            algorithm: "retired-method",
            params: {},
            scope: plain.scope,
            engine: plain.engine,
            record: plain.record,
        } as unknown as typeof plain);
        assert.include(bare, "retired-method was computed over 3 nodes and 2 edges.");
        const seeded = session.runs.start("louvain", { resolution: 1.5 }, { style: false, seed: 7 });

        const seededWords = methodsWords(session, seeded);
        assert.include(seededWords, "resolution = 1.5", seededWords);
        assert.include(seededWords, "Seed: 7.");
    });
});
