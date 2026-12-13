import type { AttributeDescriptor } from "@graphty/graphty-element/catalog";
import { createGraphSession, type LoadedSource } from "@graphty/graphty-element/session";
import { assert, describe, it } from "vitest";

import { count } from "../../inspector/words";
import { valueName } from "../../style/words";
import {
    attributeRows,
    columnOf,
    countWords,
    fillOf,
    leftOutFacts,
    namesOnce,
    sourceFacts,
    sourcesWords,
    typeOf,
} from "../words";

/**
 * One load as `data.sources()` lists it.
 * @param name - the source's name.
 * @param tables - the tables it read.
 * @param added - the nodes and edges it added.
 * @param url - the address it was read from; null for a file.
 * @returns the entry.
 */
function loaded(
    name: string | undefined,
    tables: readonly string[],
    added: LoadedSource["added"],
    url: string | null = null,
): LoadedSource {
    return {
        key: "s1",
        kind: url === null ? "file" : "server",
        counts: added,
        ...(name === undefined ? {} : { name }),
        ...(url === null ? {} : { config: { url } }),
        tables,
        added,
    };
}

/**
 * An attribute descriptor with what the Data place reads.
 * @param kind - node or edge.
 * @param name - the column name.
 * @param measurement - what it measures.
 * @param completeness - the share of elements with a value.
 * @returns the descriptor.
 */
function attribute(
    kind: "node" | "edge",
    name: string,
    measurement: string | undefined,
    completeness = 1,
): AttributeDescriptor {
    return { kind, name, measurement, completeness } as AttributeDescriptor;
}

describe("the Data place's words", () => {
    it("counts with a singular for one", () => {
        assert.equal(count(1, "node"), "1 node");
        assert.equal(count(1234, "edge"), "1,234 edges");
    });

    it("says what a load left out as stat rows, not sentences", () => {
        assert.deepEqual(
            leftOutFacts({
                rows: 2,
                values: 2,
                endColumns: { source: "from", target: "to" },
                edges: [
                    { source: "s04", target: "s11", line: 17, values: { passes: 3 }, missingEnds: ["target"] },
                    { source: "x", target: "y", line: 18, values: {}, missingEnds: ["source", "target"] },
                ],
            }),
            {
                missing: { name: "Missing nodes", value: "s11, x, y" },
                rows: [
                    {
                        label: "Line 17",
                        facts: [
                            { name: "from", value: "s04" },
                            { name: "to", value: "s11" },
                            { name: "passes", value: "3" },
                        ],
                    },
                    {
                        label: "Line 18",
                        facts: [
                            { name: "from", value: "x" },
                            { name: "to", value: "y" },
                        ],
                    },
                ],
            },
        );
        assert.deepEqual(
            leftOutFacts({ rows: 1, values: 1, edges: [{ source: "p11", target: "p13", values: { emails: 6 } }] }),
            {
                missing: { name: "Missing nodes", value: 1 },
                rows: [
                    {
                        label: "Row 1",
                        facts: [
                            { name: "Source", value: "p11" },
                            { name: "Target", value: "p13" },
                            { name: "emails", value: "6" },
                        ],
                    },
                ],
            },
            "a project saved before lines, ends and end columns were kept",
        );
    });

    it("names the one file the graph came from, or counts them", () => {
        assert.equal(
            sourcesWords([loaded("friends.csv", ["friends.csv"], { nodes: 20, edges: 41 })]),
            "From friends.csv",
        );
        const two = loaded(undefined, ["people.csv", "messages.csv"], { nodes: 12, edges: 30 });
        assert.equal(sourcesWords([two]), "From 2 files");
        assert.equal(sourcesWords([two, loaded("more.csv", ["more.csv"], { nodes: 1, edges: 2 })]), "From 3 files");
        assert.equal(
            sourcesWords([two, loaded("g.json", [], { nodes: 1, edges: 2 }, "https://a.org/g.json")]),
            "From 3 sources",
        );
    });

    it("lists one kind's attributes by name, with the glyph for what each measures and a fill below 100%", () => {
        const attributes = [
            attribute("node", "zeta", "quantitative"),
            attribute("edge", "weight", "quantitative"),
            attribute("node", "group", "categorical", 0.2),
            attribute("node", "born", "time"),
            attribute("node", "rank", "ordinal"),
            attribute("node", "empty", undefined, 0),
        ];
        const rows = attributeRows(attributes, "node");
        assert.deepEqual(
            rows.map((r) => [r.name, r.glyph, r.fill]),
            [
                ["born", "time", null],
                ["empty", "unknown", "0%"],
                ["group", "category", "20%"],
                ["rank", "ordinal", null],
                ["zeta", "number", null],
            ],
        );
        assert.deepEqual(rows[2].column, { kind: "node", name: "group" });
        assert.equal(rows[2].label, "group, node attribute");
        assert.equal(rows[2].description, "Category, 20% have a value");
        assert.deepEqual(
            attributeRows(attributes, "edge").map((r) => r.id),
            ["edge:weight"],
        );
    });

    it("lists the results of runs first, marked by their run, then the rest by name", () => {
        const pagerank = { ...attribute("node", "pagerank", "quantitative"), origin: "result", runId: "r1" };
        const rows = attributeRows(
            [attribute("node", "age", "quantitative"), pagerank as AttributeDescriptor],
            "node",
            "",
            (id) => (id === "r1" ? "PageRank" : undefined),
        );
        assert.deepEqual(
            rows.map((r) => [r.name, r.glyph, r.typeWord]),
            [
                ["pagerank", "result", "Result of PageRank"],
                ["age", "number", "Number"],
            ],
        );
    });

    it("never shows a few values as 0% or a missing value as 100%", () => {
        assert.isNull(fillOf(1));
        assert.equal(fillOf(0), "0%");
        assert.equal(fillOf(0.004), "<1%");
        assert.equal(fillOf(0.999), "99%");
        assert.equal(fillOf(0.25), "25%");
    });

    it("filters by name, ignoring case", () => {
        const attributes = [attribute("node", "Degree", "quantitative"), attribute("node", "group", "categorical")];
        assert.deepEqual(
            attributeRows(attributes, "node", " deg").map((r) => r.name),
            ["Degree"],
        );
    });

    it("reads a column back from an inspected id, even one with a colon in its name", () => {
        assert.deepEqual(columnOf("node:a:b"), { kind: "node", name: "a:b" });
        assert.deepEqual(columnOf("edge:shared chapters"), { kind: "edge", name: "shared chapters" });
        assert.isNull(columnOf("nodes"));
        assert.isNull(columnOf("source:nodes"));
    });
});

describe("a column's kind", () => {
    it("reads a column of free text as text, never as a category", () => {
        assert.equal(typeOf("categorical", "string", "text").typeWord, "Text");
        assert.equal(typeOf("categorical", "category", "category").typeWord, "Category");
        assert.equal(typeOf("categorical", "string").typeWord, "Category", "with no readable kind, what it measures");
        assert.equal(typeOf("time", "string", "text").typeWord, "Text", "the Time role leaves text columns text");
        assert.equal(typeOf("time", "integer", "number").glyph, "number", "and number columns numbers");
        assert.equal(typeOf("time", "time", "text").glyph, "time", "a column typed date is a time");
    });

    it("reads an attribute row's kind from the readable kind it is given", () => {
        const name = {
            path: "data.name",
            name: "name",
            kind: "node",
            type: "string",
            measurement: "categorical",
            origin: "imported",
            completeness: 0.7,
        } as unknown as AttributeDescriptor;
        const [row] = attributeRows(
            [name],
            "node",
            "",
            () => undefined,
            () => "text",
        );
        assert.equal(row.description, "Text, 70% have a value");
    });
});

describe("a Sources entry's count words", () => {
    const load = (counts: { nodes: number; edges: number }, extra: Partial<LoadedSource> = {}): LoadedSource =>
        ({ counts, ...extra }) as LoadedSource;

    it("names the counts with their units, leaving out a count of 0", () => {
        assert.equal(countWords(load({ nodes: 13, edges: 18 })), "13 nodes, 18 edges");
        assert.equal(countWords(load({ nodes: 1, edges: 0 })), "1 node, 0 edges");
        assert.equal(countWords(load({ nodes: 4, edges: 0 }, { total: 12 })), "4 of 12 nodes, 0 edges");
        assert.equal(countWords(load({ nodes: 60, edges: 0 }, { total: 60 })), "60 nodes, 0 edges", "nothing partial");
    });

    it("marks a load an expansion's limit cut short as capped", () => {
        assert.equal(countWords(load({ nodes: 23, edges: 22 }, { capped: 1 })), "23 nodes, 22 edges, capped");
    });
});

describe("what uses a result", () => {
    it("names each user once, a repeat counted", () => {
        assert.strictEqual(
            namesOnce(["Shortest route", "Shortest route", "Connections"]),
            "Shortest route x2, Connections",
        );
        assert.strictEqual(namesOnce(["Filter"]), "Filter");
    });
});

describe("a value that names a source", () => {
    it("reads as the source's name, never its key", async () => {
        const session = createGraphSession({ features: ["source-steps"] });
        await session.data.import({ type: "csv", config: { data: "id,name\na,Ann" }, name: "people.csv" });
        for (const path of ["graphty.load", "graphty.space"]) {
            const read = session.data.valueCounts(path).values.map(({ value }) => valueName(session, path, value));
            assert.deepEqual(read, ["people.csv"], path);
        }
        session.dispose();
    });
});

describe("a source's details", () => {
    const facts = (source: LoadedSource): Record<string, string | number> => {
        const { source: about, statistics } = sourceFacts(source, [source], { issues: 0, waiting: false });
        return Object.fromEntries([...about, ...statistics].map(({ name, value }) => [name, value]));
    };

    it("draws no row for a fact a load does not have, such as an older project's time", () => {
        const older = facts(loaded("people.csv", ["people.csv"], { nodes: 3, edges: 0 }));
        assert.deepEqual(Object.keys(older), ["Type", "Nodes", "Edges"]);
        assert.strictEqual(older.Nodes, 3);
    });

    it("names a web address one way, whether the network form or the data page read it", () => {
        const url = "https://example.com/people.csv";
        const base = loaded("people.csv", ["people.csv"], { nodes: 3, edges: 0 });
        const form: LoadedSource = { ...base, kind: "server", type: "source:url", url };
        const { source: about } = sourceFacts(form, [form], {
            issues: 0,
            waiting: false,
            settings: [
                { name: "URL", value: url },
                { name: "Id column", value: "id" },
            ],
        });
        const page = facts({ ...base, kind: "url", type: "csv", url });
        assert.deepEqual(
            about.map(({ name }) => name),
            ["Type", "Address", "Id column"],
        );
        assert.strictEqual(about[0].value, page.Type);
        assert.strictEqual(page.Address, url);
    });

    it("says when a load was retrieved, and its size in words", () => {
        const newer = facts({
            ...loaded("people.csv", ["people.csv"], { nodes: 3, edges: 0 }),
            kind: "file",
            size: 2400,
            fileName: "people.csv",
            type: "csv",
            loadedAt: "2024-06-03T08:00:00.000Z",
        });
        assert.strictEqual(newer.File, "people.csv");
        assert.strictEqual(newer.Format, "CSV");
        assert.strictEqual(newer.Size, "3 KB");
        assert.isString(newer.Retrieved);
    });
});
