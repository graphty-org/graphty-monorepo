/**
 * @file Replacing a load with a newer copy: `data.replaceSource` counts what the copy added,
 * removed and changed, keeps styles, filters and runs, and one undo brings the earlier data back;
 * `data.matchesSource` names the load a file with the same header is a newer copy of.
 */

import { assert, describe, it } from "vitest";

import { createGraphSession, type GraphSession } from "../../session";
import { assertScalesLinearly, visitsDuring } from "../helpers/cost";
import { withConsumerStrictState } from "./helpers";

/** Supplier ids s01 to s40, or as many as asked. */
const supplier = (at: number, count = 40): string => `s${String((at % count) + 1).padStart(2, "0")}`;

/** The suppliers: a node file. */
function suppliersCsv(count = 40): string {
    const rows = Array.from(
        { length: count },
        (_unused, at) =>
            `${supplier(at, count)},Supplier ${String(at)},${at % 2 === 0 ? "DE" : "FR"},${String(at % 3)}`,
    );
    return ["id,name,country,tier", ...rows].join("\n");
}

/**
 * September's shipments: each supplier ships to the next four, the first `edges` of those pairs.
 * @param edges - how many edges
 * @param count - how many suppliers
 * @returns the rows, as [from, to]
 */
function pairs(edges: number, count: number): [string, string][] {
    return Array.from({ length: edges }, (_unused, at) => [
        supplier(Math.floor(at / 4), count),
        supplier(Math.floor(at / 4) + (at % 4) + 1, count),
    ]);
}

/**
 * The September file, and an October file with the same headers in another order: the first
 * three edges gone, twelve new ones (a supplier to the fifth after it), and forty volumes changed.
 * @param edges - how many September edges (150 for the fixture)
 * @param count - how many suppliers
 * @returns both files' text
 */
function shipments(edges = 150, count = 40): { september: string; october: string } {
    const september = pairs(edges, count).map(([from, to], at) => ({ from, to, volume: 100 + at, lead: at % 9 }));
    const changed = new Set(Array.from({ length: 40 }, (_unused, at) => at + 10));
    const october = [
        ...september.slice(3).map((row, at) => (changed.has(at + 3) ? { ...row, volume: row.volume + 1000 } : row)),
        ...Array.from({ length: 12 }, (_unused, at) => ({
            from: supplier(at, count),
            to: supplier(at + 5, count),
            volume: 7,
            lead: 1,
        })),
    ];
    return {
        september: [
            "from,to,volume,lead_days",
            ...september.map((row) => `${row.from},${row.to},${String(row.volume)},${String(row.lead)}`),
        ].join("\n"),
        october: [
            "lead_days,volume,to,from",
            ...october.map((row) => `${String(row.lead)},${String(row.volume)},${row.to},${row.from}`),
        ].join("\n"),
    };
}

/**
 * A file, as a dropped file arrives.
 * @param text - its text
 * @param name - its name
 * @returns the source
 */
const file = (text: string, name: string): { config: { file: File } } => ({ config: { file: new File([text], name) } });

/**
 * A session holding the suppliers and September's shipments, each loaded as a reader drops it.
 * @param edges - how many September edges
 * @param count - how many suppliers
 * @returns the session and the October file's text
 */
async function supplyChain(edges = 150, count = 40): Promise<{ session: GraphSession; october: string }> {
    const session = createGraphSession({ workingGraph: false });
    const { september, october } = shipments(edges, count);
    await (await session.data.prepare(file(suppliersCsv(count), "suppliers.csv"))).load();
    await (await session.data.prepare(file(september, "ships-to-2024-09.csv"))).load({ mode: "merge" });
    return { session, october };
}

/**
 * The volume on the edge between two suppliers.
 * @param session - the session
 * @param from - one end
 * @param to - the other
 * @returns its volume, or undefined without such an edge
 */
function volume(session: GraphSession, from: string, to: string): unknown {
    return session.data.edges().find((each) => each.source === from && each.target === to)?.volume;
}

describe("replacing a load with a newer copy", () => {
    it("names the load a file with the same header is a copy of, and none for another", async () => {
        const { session, october } = await supplyChain();
        assert.deepStrictEqual(
            session.data.sources().map((each) => [each.key, each.name]),
            [
                ["s1", "suppliers.csv"],
                ["s2", "ships-to-2024-09.csv"],
            ],
        );
        assert.strictEqual(await session.data.matchesSource(file(october, "ships-to-2024-10.csv")), "s2");
        assert.strictEqual(await session.data.matchesSource(file(suppliersCsv(), "suppliers-2.csv")), "s1");
        assert.isNull(await session.data.matchesSource(file("a,b\n1,2\n", "other.csv")));
        session.dispose();
    });

    it("names the load an edge list with only source and target columns is a copy of", async () => {
        const session = createGraphSession({ workingGraph: false });
        const text = "source,target\na,b\nb,c\nc,a\n";
        await (await session.data.prepare(file(text, "edges.csv"))).load();
        const [only] = session.data.sources();
        assert.strictEqual(await session.data.matchesSource(file(text, "edges.csv")), only.key);
        assert.isNull(await session.data.matchesSource(file("a,b\n1,2\n", "other.csv")));
        session.dispose();
    });

    it("counts +12 -3 and 40 changed edges, keeps the style and the filter, and undoes in one step", async () => {
        const { session, october } = await supplyChain();
        const layer = await session.styles.add({
            name: "Big",
            target: "edge",
            selector: { match: "expression", where: "data.volume > `1000`" },
            set: { "edge.color": "#ff0000" },
        });
        await session.visibility.set({ kind: "categories", attribute: "data.country", values: ["DE"] });
        const { filter } = session.visibility;
        const before = session.history.steps.length;
        const septemberVolume = volume(session, "s04", "s05");

        const report = await session.data.replaceSource("s2", file(october, "ships-to-2024-10.csv"));

        assert.deepStrictEqual(report, {
            nodes: { added: 0, removed: 0, changed: 0 },
            edges: { added: 12, removed: 3, changed: 40 },
            unbound: [],
        });
        assert.strictEqual(session.history.steps.length, before + 1);
        assert.strictEqual(session.data.edges().length, 150 - 3 + 12);
        assert.isUndefined(volume(session, "s01", "s02"), "a September edge October dropped");
        assert.strictEqual(volume(session, "s01", "s06"), 7, "an October edge");
        assert.notStrictEqual(volume(session, "s04", "s05"), septemberVolume);
        assert.deepStrictEqual(
            session.data.sources().map((each) => [each.key, each.name, each.counts]),
            [
                ["s1", "suppliers.csv", { nodes: 40, edges: 0 }],
                ["s2", "ships-to-2024-10.csv", { nodes: 40, edges: 159 }],
            ],
        );
        assert.isDefined(session.styles.get(layer.id));
        assert.deepStrictEqual(session.visibility.filter, filter);

        await session.undo();
        assert.strictEqual(session.data.edges().length, 150);
        assert.strictEqual(volume(session, "s04", "s05"), septemberVolume);
        assert.strictEqual(volume(session, "s01", "s02"), 100);
        assert.deepStrictEqual(
            session.data.sources().map((each) => [each.key, each.name]),
            [
                ["s1", "suppliers.csv"],
                ["s2", "ships-to-2024-09.csv"],
            ],
        );
        session.dispose();
    });

    it("removes a node only the load supplied and keeps one another load supplied", async () => {
        const session = createGraphSession({ workingGraph: false });
        await session.data.import({ type: "csv", config: { data: "source,target\nA,B\nB,C\n" }, name: "a.csv" });
        await session.data.import(
            { type: "csv", config: { data: "source,target\nC,D\nD,E\n" }, name: "b.csv" },
            { mode: "merge" },
        );
        const report = await session.data.replaceSource("s2", {
            type: "csv",
            config: { data: "source,target\nC,D\n" },
        });
        assert.deepStrictEqual(report.nodes, { added: 0, removed: 1, changed: 0 });
        assert.deepStrictEqual(report.edges, { added: 0, removed: 1, changed: 0 });
        assert.sameMembers(
            session.data.nodes().map((each) => each.id),
            ["A", "B", "C", "D"],
        );
        session.dispose();
    });

    it("reports a style layer that reads a column the copy dropped", async () => {
        const { session } = await supplyChain(20, 10);
        const layer = await session.styles.add({
            name: "Slow",
            target: "edge",
            selector: { match: "expression", where: "data.lead_days > `5`" },
            set: { "edge.color": "#0000ff" },
        });
        const copy = ["from,to,volume", ...pairs(20, 10).map(([from, to]) => `${from},${to},1`)].join("\n");
        const report = await session.data.replaceSource("s2", file(copy, "ships.csv"));
        assert.deepStrictEqual(report.unbound, [
            { code: "style-layer", params: { layer: layer.id, kind: "edge", column: "lead_days" } },
        ]);
        assert.strictEqual(report.edges.changed, 20);
        session.dispose();
    });

    for (const features of [[], ["source-steps"]] as const) {
        it(`keeps none of a column the copy dropped or renamed on a kept node or edge, and undo brings it back${features.length > 0 ? " (source steps)" : ""}`, async () => {
            const session = createGraphSession({ workingGraph: false, features: [...features] });
            await session.data.import({
                type: "csv",
                config: { data: "id,team,level\na,x,1\nb,y,2\nc,x,3\n" },
                name: "people.csv",
            });
            await session.data.import(
                { type: "csv", config: { data: "source,target,weight\na,b,1\nb,c,5\n" }, name: "team.csv" },
                { mode: "merge" },
            );
            const keyOf = (name: string): string => {
                const found = session.data.sources().find((each) => each.name === name);
                assert.isDefined(found, name);
                return found.key;
            };
            const layer = await session.styles.add({
                name: "Width",
                target: "edge",
                selector: { match: "everything" },
                encode: { "edge.width": { by: "data.weight", range: [1, 8] } },
            });
            const widths = (): unknown[] =>
                session.data
                    .edges()
                    .map(
                        (each) =>
                            (session.styles.explain({ edge: each.id }).merged as Record<string, unknown>)["edge.width"],
                    );
            assert.notStrictEqual(widths()[0], widths()[1], "the width varies with weight before the replace");
            const levels = session.data.nodes().map((each) => each.level);

            // The newer edge copy renames weight to strength; the newer node copy drops level.
            const edges = await session.data.replaceSource(keyOf("team.csv"), {
                type: "csv",
                config: { data: "source,target,strength\na,b,1\nb,c,5\nc,a,2\n" },
            });
            await session.data.replaceSource(keyOf("people.csv"), {
                type: "csv",
                config: { data: "id,team\na,x\nb,y\nc,x\n" },
            });

            assert.deepStrictEqual(edges.unbound, [
                { code: "style-layer", params: { layer: layer.id, kind: "edge", column: "weight" } },
            ]);
            for (const edge of session.data.edges()) {
                assert.notProperty(edge, "weight", `edge ${String(edge.source)}-${String(edge.target)}`);
                assert.property(edge, "strength");
            }
            for (const node of session.data.nodes()) {
                assert.notProperty(node, "level", `node ${String(node.id)}`);
            }
            const [first, ...rest] = widths();
            assert.isTrue(
                rest.every((each) => each === first),
                "the width no longer varies",
            );

            await session.undo();
            await session.undo();
            assert.sameMembers(
                session.data.edges().map((each) => each.weight),
                [1, 5],
            );
            assert.isTrue(session.data.edges().every((each) => !("strength" in each)));
            assert.sameMembers(
                session.data.nodes().map((each) => each.level),
                levels,
            );
            session.dispose();
        });
    }

    it("keeps a value written after the load on a kept node, a column the load never read", async () => {
        const session = createGraphSession({ workingGraph: false });
        await session.data.import({ type: "csv", config: { data: "id,team\na,x\nb,y\n" }, name: "people.csv" });
        await session.data.updateNodes([{ id: "a", values: { note: "hi" } }]);
        await session.data.replaceSource("s1", { type: "csv", config: { data: "id,team\na,x\nb,z\n" } });
        assert.deepStrictEqual(
            session.data.nodes().map((each) => [each.id, each.team, each.note]),
            [
                ["a", "x", "hi"],
                ["b", "z", undefined],
            ],
        );
        session.dispose();
    });

    it("drops a column from a copy whose ends the caller maps to columns the load never had", async () => {
        const session = createGraphSession({ workingGraph: false });
        await (
            await session.data.prepare(file("subject,object,weight\na,b,1\nb,c,5\n", "ties.csv"))
        ).load({ mapping: { rowsAre: "edges", source: "subject", target: "object" } });
        const [only] = session.data.sources();
        await session.data.replaceSource(only.key, file("from,to,strength\na,b,1\nb,c,5\n", "ties-v2.csv"), {
            mapping: { rowsAre: "edges", source: "from", target: "to" },
        });
        assert.deepStrictEqual(
            session.data.edges().map((each) => [each.source, each.target, each.weight, each.strength]),
            [
                ["a", "b", undefined, 1],
                ["b", "c", undefined, 5],
            ],
        );
        session.dispose();
    });

    it("reads the copy with the column roles the load was read with, the caller's choices still winning", async () => {
        const session = createGraphSession({ workingGraph: false });
        const ties = (extra: string[]): string =>
            ["subject,object,property", "a,b,p1", "b,c,p1", "c,d,p2", "d,e,p2", "e,f,p3", "f,g,p3", ...extra].join(
                "\n",
            );
        await (
            await session.data.prepare(file(ties([]), "ties.csv"))
        ).load({ mapping: { rowsAre: "edges", source: "subject", target: "object" } });
        const [only] = session.data.sources();
        assert.strictEqual(session.data.edges().length, 6);
        const report = await session.data.replaceSource(only.key, file(ties(["g,a,p4"]), "ties-v2.csv"));
        assert.strictEqual(report.edges.added, 1);
        assert.strictEqual(session.data.nodes().length, 7);
        assert.strictEqual(session.data.edges().length, 7);
        // A role the caller names wins over the load's own.
        await session.data.replaceSource(only.key, file(ties(["g,a,p4"]), "ties-v3.csv"), {
            mapping: { rowsAre: "edges", source: "object", target: "subject" },
        });
        assert.isTrue(session.data.edges().some((each) => each.source === "b" && each.target === "a"));
        session.dispose();
    });

    it("refuses a key no load has", async () => {
        const { session, october } = await supplyChain(8, 4);
        const error = await session.data.replaceSource("s9", file(october, "x.csv")).catch((thrown: unknown) => thrown);
        assert.propertyVal(error, "code", "E_SOURCE_UNKNOWN");
        session.dispose();
    });

    it("keeps a pair the copy repeats however far apart its rows are", async () => {
        // The copy's rows go in 2000 at a time; a repeat 2400 rows on is in another chunk, and the
        // configured rule ("keep") still covers it, not the fold meant for edges held before.
        const copy = (repeatAt: number): string =>
            [
                "source,target",
                ...Array.from({ length: 2500 }, (_unused, at) =>
                    at === 5 || at === repeatAt ? "x,y" : `a${String(at)},b${String(at)}`,
                ),
            ].join("\n");
        const counts: number[] = [];
        for (const repeatAt of [10, 2400]) {
            const session = createGraphSession();
            await session.data.import(file("source,target\np,q", "links.csv"), {
                mapping: { rowsAre: "edges", source: "source", target: "target" },
            });
            const [{ key }] = session.data.sources();
            await session.data.replaceSource(key, file(copy(repeatAt), "links.csv"), {
                mapping: { rowsAre: "edges", source: "source", target: "target" },
            });
            counts.push(session.data.edges().filter((edge) => `${edge.source}-${edge.target}` === "x-y").length);
            session.dispose();
        }
        assert.deepEqual(counts, [2, 2]);
    });

    it("SessionDataApi.replaceSource: no more than linear in the graph", async () => {
        await assertScalesLinearly(
            (size) =>
                withConsumerStrictState(async () => {
                    const { session, october } = await supplyChain(size, size / 4);
                    const visits = await visitsDuring(() =>
                        session.data.replaceSource("s2", file(october, "ships-to-2024-10.csv")),
                    );
                    session.dispose();
                    return visits;
                }),
            { sizes: [200, 800], growth: "linear", counter: "elements visited by SessionDataApi.replaceSource" },
        );
    });
});
