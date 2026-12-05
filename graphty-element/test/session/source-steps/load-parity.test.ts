/**
 * @file The two load pipelines give the same result (issue #10877): each load fixture crossed with
 * each entry point runs with the source-steps experiment off and on, and both give the same graph
 * or the same error code. A pair that differs on purpose is listed in `INTENDED` with its reason, and
 * one that differs by a defect not fixed yet in `OPEN` with its issue. A listed pair that stops
 * differing fails too, so both lists stay true: a fix deletes its rows.
 */

import { assert, describe, it } from "vitest";

import { defineSource, registerSource } from "../../../session";
import { isGraphtyError } from "../../../src/errors";
import { createGraphSession, type GraphSession } from "../../../src/session";
import type { ImportColumnsInput, JoinChoices, LoadChoices } from "../../../src/session/types";

type Source = { type: string; config: { data: string }; name: string };

/**
 * A CSV source.
 * @param name - Its name.
 * @param data - Its lines.
 * @returns What `import`, `replaceSource` and `stage` take.
 */
function csv(name: string, ...data: string[]): Source {
    return { type: "csv", config: { data: data.join("\n") }, name };
}

/** A load fixture: what the session holds first, then the source every entry point loads. */
interface Fixture {
    /** The graph's `data.knownFields`. */
    readonly knownFields?: Record<string, unknown>;
    /** The sources loaded before, each as an import. */
    readonly held?: readonly (readonly [Source, LoadChoices])[];
    /** The source under test and its choices. */
    readonly source: Source;
    readonly choices?: LoadChoices;
}

const PEOPLE = csv("people.csv", "id,name", "p1,Ann", "p2,Bo");
/** Ids meet across sources only when both name one type (design 9.1). */
const PERSON = { type: "person", space: "person" } as const;
const EDGES = csv("edges.csv", "source,target,w", "a,b,2", "b,c,3");

const FIXTURES: Readonly<Record<string, Fixture>> = {
    "empty file": { held: [[PEOPLE, {}]], source: csv("empty.csv", "") },
    "header only": { held: [[PEOPLE, {}]], source: csv("empty.csv", "id,name", "") },
    ...Object.fromEntries(
        (["sum", "min", "max", "first", "last", "error"] as const).map((policy) => [
            `repeated edges, ${policy}`,
            {
                knownFields: { repeatedEdges: policy, edgeWeightPath: "w" },
                source: csv("repeat.csv", "source,target,w,k", "a,b,2,x", "a,b,5,y"),
            },
        ]),
    ),
    "missing endpoints, add": {
        held: [[PEOPLE, PERSON]],
        source: csv("knows.csv", "source,target", "p1,p9", "p2,p1"),
        choices: { ...PERSON, mode: "merge" },
    },
    "missing endpoints, leave out": {
        held: [[PEOPLE, PERSON]],
        source: csv("knows.csv", "source,target", "p1,p9", "p2,p1"),
        choices: { ...PERSON, mode: "merge", unmatched: "leave-out" },
    },
    "id spellings": {
        held: [[csv("numbers.csv", "id,name", "1,one", "2,two"), PERSON]],
        source: csv("links.csv", "source,target", "1,2", "2,3"),
        choices: { ...PERSON, mode: "merge" },
    },
    "merge onto held nodes, keep": {
        held: [[PEOPLE, PERSON]],
        source: csv("more.csv", "id,name,age", "p1,Anne,30", "p3,Cy,40"),
        choices: { ...PERSON, mode: "merge" },
    },
    "merge onto held nodes, update": {
        held: [[PEOPLE, PERSON]],
        source: csv("more.csv", "id,name,age", "p1,Anne,30", "p3,Cy,40"),
        choices: { ...PERSON, mode: "merge", existing: "update" },
    },
    "edges then nodes": {
        held: [[EDGES, PERSON]],
        source: csv("nodes.csv", "id,label", "a,A", "z,Z"),
        choices: { ...PERSON, mode: "merge" },
    },
    "no named type": {
        held: [[PEOPLE, {}]],
        source: csv("more.csv", "id,name,age", "p1,Anne,30", "p3,Cy,40"),
        choices: { mode: "merge" },
    },
};

/** The ways a source is loaded. */
const ENTRIES = ["import", "replaceSource", "stage then commit", "draft add", "reload"] as const;
type Entry = (typeof ENTRIES)[number];

/**
 * The entries a fixture runs through: `replaceSource` needs a held source to replace.
 * @param fixture - The fixture.
 * @returns Its entries.
 */
function entriesOf(fixture: Fixture): readonly Entry[] {
    return fixture.held === undefined ? ENTRIES.filter((entry) => entry !== "replaceSource") : ENTRIES;
}

/**
 * Every pair `<fixture> / <entry>` of some fixtures and entries.
 * @param fixtures - The fixtures.
 * @param entries - The entries.
 * @param why - The reason each pair differs.
 * @returns The pairs, each with the reason.
 */
function pairs(fixtures: readonly string[], entries: readonly string[], why: string): Record<string, string> {
    return Object.fromEntries(fixtures.flatMap((fixture) => entries.map((entry) => [`${fixture} / ${entry}`, why])));
}

/** The entries that add a source beside what is held. */
const ADDS = ["import", "stage then commit", "draft add"] as const;

/**
 * Pairs that differ on purpose, each with its reason. A new row needs a reason a reviewer agrees
 * with: every other difference is a rule one pipeline lacks.
 */
const INTENDED: Readonly<Record<string, string>> = {
    ...pairs(
        ["no named type"],
        [...ADDS, "reload"],
        "design 9.1: ids meet only when both loads name one type or space; else each keeps its own space",
    ),
};

/** Pairs that differ by a defect not fixed yet, each with its issue. A fix deletes its rows. */
const OPEN: Readonly<Record<string, string>> = {
    ...pairs(
        ["missing endpoints, add", "missing endpoints, leave out", "id spellings", "edges then nodes"],
        ["replaceSource"],
        "#10896: replaceSource with a file of another shape leaves an empty graph under source-steps",
    ),
    "merge onto held nodes, keep / reload": "#11507: reloadSource of a keep merge overwrites another load's values",
    ...pairs(
        ["repeated edges, sum", "repeated edges, max"],
        ["reload"],
        "#10899: reloadSource with source-steps off keeps a held pair's first row instead of reducing its repeats",
    ),
};

/**
 * Assert that the two pipelines agree on a pair, or differ when it is listed.
 * @param pair - The pair.
 * @param off - What it left with the experiment off.
 * @param on - What it left with the experiment on.
 */
function agree(pair: string, off: Outcome, on: Outcome): void {
    const listed = INTENDED[pair] ?? OPEN[pair];
    if (listed === undefined) {
        assert.deepStrictEqual(on, off);
    } else {
        assert.notDeepEqual(on, off, `${pair} is listed (${listed}) but no longer differs: delete its row`);
    }
}

/** The graph as a reader sees it. */
type Picture = { readonly nodes: readonly string[]; readonly edges: readonly string[] };

/** What a load left: the graph, and the code it was refused with when it was refused. */
type Outcome = Picture | (Picture & { readonly error: string });

/**
 * The graph as a reader sees it, without element-assigned edge ids.
 * @param session - The session.
 * @returns Its nodes and edges, sorted.
 */
function picture(session: GraphSession): Picture {
    // By value: the order of a record's columns is no part of the graph.
    const text = (record: object): string => JSON.stringify(Object.fromEntries(Object.entries(record).sort()));
    const nodes = session.data.nodes().map((n) => text(n));
    const edges = session.data.edges().map(({ id: _id, ...rest }) => text(rest));
    return { nodes: nodes.sort(), edges: edges.sort() };
}

/**
 * Load a fixture by one entry point.
 * @param fixture - The fixture.
 * @param entry - The entry point. With the experiment off, `stage` and drafts do not exist, so
 *   `stage then commit` and `draft add` are the load they stand for there: an import beside what
 *   is held.
 * @param on - Whether the source-steps experiment is on.
 * @returns What the load left.
 */
async function load(fixture: Fixture, entry: Entry, on: boolean): Promise<Outcome> {
    const session = createGraphSession({
        features: on ? ["source-steps"] : [],
        ...(fixture.knownFields === undefined ? {} : { config: { data: { knownFields: fixture.knownFields } } }),
    });
    const choices = fixture.choices ?? {};
    try {
        for (const [source, held] of fixture.held ?? []) {
            await session.data.import(source, held);
        }
        const steps = on && (entry === "stage then commit" || entry === "draft add");
        if (entry === "import" || entry === "reload" || (!steps && entry !== "replaceSource")) {
            await session.data.import(
                fixture.source,
                entry === "import" || entry === "reload" ? choices : { ...choices, mode: "merge" },
            );
            if (entry === "reload") {
                await session.data.reloadSource(session.data.sources().at(-1)?.key ?? "", {});
            }
        } else if (entry === "replaceSource") {
            const key = session.data.sources().at(-1)?.key;
            assert.isDefined(key, "replaceSource runs only on a fixture with a held source");
            await session.data.replaceSource(key, fixture.source);
        } else if (entry === "stage then commit") {
            const key = await session.data.stage(fixture.source, choices);
            const draft = session.data.draft();
            draft.add(key);
            await draft.commit();
        } else {
            const draft = session.data.draft();
            await draft.import(fixture.source, choices);
            await draft.commit();
        }
        return picture(session);
    } catch (error) {
        if (!isGraphtyError(error)) {
            throw error;
        }
        // The graph a refusal leaves is compared too: a refusal after clearing it is a difference.
        return { error: error.code, ...picture(session) };
    } finally {
        session.dispose();
    }
}

describe("load parity: the same graph or the same error with the source-steps experiment off and on", () => {
    for (const [name, fixture] of Object.entries(FIXTURES)) {
        for (const entry of entriesOf(fixture)) {
            const pair = `${name} / ${entry}`;
            it(pair, async () => {
                const off = await load(fixture, entry, false);
                const on = await load(fixture, entry, true);
                agree(pair, off, on);
            });
        }
    }
});

/** A join fixture: the graph's file, the joined table and the join. */
const JOINS: Readonly<Record<string, readonly [base: string, table: string, join: JoinChoices]>> = {
    "node-values": [
        "id,score\na,5\nb,6",
        "id,label\na,A\nq,Q",
        { shape: "node-values", keys: [{ file: "id", graph: "id" }] },
    ],
    edges: [
        "id,score\na,5\nb,6",
        "from,to\na,b\nb,z",
        {
            shape: "edges",
            keys: [
                { file: "from", graph: "id" },
                { file: "to", graph: "id" },
            ],
        },
    ],
    merge: ["id,score\na,5\nb,6", "id,label\na,A\nq,Q", { shape: "merge", keys: [{ file: "id", graph: "id" }] }],
    link: [
        "id,score\na,5\nb,6\nc,7",
        "id,phone\na,1\nb,1\nc,2",
        { shape: "link", keys: [{ file: "id", graph: "id" }], link: { columns: ["phone"] } },
    ],
    "link as nodes": [
        "id,score\na,5\nb,6\nc,7",
        "id,phone\na,1\nb,1\nc,2",
        {
            shape: "link",
            keys: [{ file: "id", graph: "id" }],
            link: { columns: ["phone"], as: "nodes", kind: "phone" },
        },
    ],
    "link sharing two": [
        "id,score\na,5\nb,6\nc,7",
        "id,phone,mail\na,1,x\nb,1,x\nc,1,y",
        {
            shape: "link",
            keys: [{ file: "id", graph: "id" }],
            link: { columns: ["phone", "mail"], minShared: 2, kind: "same" },
        },
    ],
    "link sharing none": [
        "id,score\na,5\nb,6",
        "id,phone\na,1\nb,2",
        { shape: "link", keys: [{ file: "id", graph: "id" }], link: { columns: ["phone"] } },
    ],
    rows: ["id,score\na,5\nb,6", "id,score\nc,7", { shape: "rows", keys: [{ file: "id", graph: "id" }] }],
};

/**
 * Join a table onto a graph.
 * @param base - The graph's file.
 * @param table - The joined table.
 * @param join - The join.
 * @param on - Whether the source-steps experiment is on.
 * @returns What the join left.
 */
async function joined(base: string, table: string, join: JoinChoices, on: boolean): Promise<Outcome> {
    const session = createGraphSession({ features: on ? ["source-steps"] : [] });
    try {
        await session.data.import(csv("base.csv", base));
        const draft = await session.data.prepare(csv("table.csv", table), { onto: "graph" });
        try {
            await draft.load({ join });
        } finally {
            draft.dispose();
        }
        return picture(session);
    } catch (error) {
        if (!isGraphtyError(error)) {
            throw error;
        }
        // The graph a refusal leaves is compared too: a refusal after clearing it is a difference.
        return { error: error.code, ...picture(session) };
    } finally {
        session.dispose();
    }
}

describe("load parity: each join kind gives the same graph with the experiment off and on", () => {
    for (const [kind, [base, table, join]] of Object.entries(JOINS)) {
        const pair = `join ${kind} / prepare then load`;
        it(pair, async () => {
            const off = await joined(base, table, join, false);
            const on = await joined(base, table, join, true);
            agree(pair, off, on);
        });
    }
});

/** Column fixtures for `importColumns`, which sends no source through the file readers. */
const COLUMNS: Readonly<Record<string, ImportColumnsInput>> = {
    // Empty columns load an empty graph with the experiment off and on; they are not a file load.
    empty: { sources: [], targets: [], nodeCount: 0 },
    triangle: { sources: [0, 1, 2], targets: [1, 2, 0], nodeCount: 3, ids: ["a", "b", "c"] },
};

/**
 * Load columns.
 * @param columns - The columns.
 * @param on - Whether the source-steps experiment is on.
 * @returns What the load left.
 */
async function columnsLoaded(columns: ImportColumnsInput, on: boolean): Promise<Outcome> {
    const session = createGraphSession({ features: on ? ["source-steps"] : [] });
    try {
        await session.data.importColumns(columns);
        return picture(session);
    } catch (error) {
        if (!isGraphtyError(error)) {
            throw error;
        }
        return { error: error.code, ...picture(session) };
    } finally {
        session.dispose();
    }
}

describe("load parity: importColumns gives the same graph with the experiment off and on", () => {
    for (const [name, columns] of Object.entries(COLUMNS)) {
        const pair = `columns ${name} / importColumns`;
        it(pair, async () => {
            agree(pair, await columnsLoaded(columns, false), await columnsLoaded(columns, true));
        });
    }
});

describe("load parity: a merge onto held nodes reads existing keep and update one way (#10898)", () => {
    for (const [existing, p1] of [
        ["keep", { age: 30, id: "p1", name: "Ann" }],
        ["update", { age: 30, id: "p1", name: "Anne" }],
    ] as const) {
        for (const on of [false, true]) {
            it(`${existing}, source-steps ${on ? "on" : "off"}`, async () => {
                const fixture = FIXTURES[`merge onto held nodes, ${existing}`];
                const { nodes } = await load(fixture, "import", on);
                const node = nodes
                    .map((each) => JSON.parse(each) as Record<string, unknown>)
                    .find((n) => n.id === "p1");
                assert.deepInclude(node, p1);
            });
        }
    }
});

describe("load parity: a reload counts what it does as its load did (#10897)", () => {
    it("a left-out edge and its missing end are not counted as added, source-steps off", async () => {
        const session = createGraphSession();
        try {
            const fixture = FIXTURES["missing endpoints, leave out"];
            for (const [source, held] of fixture.held ?? []) {
                await session.data.import(source, held);
            }
            await session.data.import(fixture.source, fixture.choices);
            const report = await session.data.reloadSource(session.data.sources().at(-1)?.key ?? "", {});
            assert.deepStrictEqual(
                { nodes: report.nodes, edges: report.edges },
                { nodes: { added: 0, removed: 0, changed: 0 }, edges: { added: 0, removed: 0, changed: 0 } },
            );
        } finally {
            session.dispose();
        }
    });
});

/** The edge rows a mutable network source serves; a test changes them between a load and a refresh. */
let served: { source: string; target: string; w: number; k?: string }[] = [];

registerSource(
    defineSource({
        id: "parity-repeat-live",
        descriptor: { plainName: "Repeated edges (live)", params: [] },
        records: () =>
            Promise.resolve({
                nodes: [{ id: "a" }, { id: "b" }, { id: "c" }],
                edges: served.map((row) => ({ ...row })),
            }),
    }),
);

/**
 * Load the live repeated-edge source under `repeatedEdges: "last"`, optionally serve new rows and
 * refresh it, and read the graph.
 * @param rows - The rows the load reads.
 * @param on - Whether the source-steps experiment is on.
 * @param refreshed - The rows a refresh reads, when the load is refreshed.
 * @returns What the load, or the refresh, left.
 */
async function repeatLoad(rows: typeof served, on: boolean, refreshed?: typeof served): Promise<Picture> {
    const session = createGraphSession({
        features: on ? ["source-steps"] : [],
        config: { data: { knownFields: { repeatedEdges: "last", edgeWeightPath: "w" } } },
    });
    try {
        served = rows;
        await session.data.import({ source: "parity-repeat-live", config: {} });
        if (refreshed !== undefined) {
            served = refreshed;
            await session.data.refresh(session.data.loads()[0]?.key ?? "");
        }
        return picture(session);
    } finally {
        session.dispose();
    }
}

describe("load parity: a network refresh folds a repeated pair as a load of its new rows does (#11531)", () => {
    const before = [
        { source: "a", target: "b", w: 2 },
        { source: "a", target: "b", w: 5 },
    ];
    const after = [
        { source: "a", target: "b", w: 3 },
        { source: "a", target: "b", w: 7 },
    ];
    // A pair the graph holds takes the refresh's values; a pair it lacks is added by the refresh.
    for (const [kind, rows] of [
        ["changed", before],
        ["added", [{ source: "a", target: "c", w: 1 }]],
    ] as const) {
        for (const on of [false, true]) {
            it(`repeated edges, last / refresh, ${kind} pair, source-steps ${on ? "on" : "off"}`, async () => {
                assert.deepStrictEqual(await repeatLoad([...rows], on, after), await repeatLoad(after, on));
            });
        }
    }
});

describe("load parity: a network load folds a repeated pair one way with the experiment off and on (#11535)", () => {
    // The last row's weight and its other values both win, as a file of the same rows does.
    it("repeated edges, last / network import", async () => {
        const rows = [
            { source: "a", target: "b", w: 2, k: "x" },
            { source: "a", target: "b", w: 5, k: "y" },
        ];
        const on = await repeatLoad([...rows], true);
        assert.deepStrictEqual(on, await repeatLoad([...rows], false));
        assert.include(on.edges[0], '"w":5');
        assert.include(on.edges[0], '"k":"y"');
    });
});

describe("load parity: a network refresh reads the edges its load had none of (#11536)", () => {
    const after = [
        { source: "a", target: "b", w: 3 },
        { source: "b", target: "c", w: 4 },
    ];
    for (const on of [false, true]) {
        it(`no edges / refresh with edges, source-steps ${on ? "on" : "off"}`, async () => {
            const refreshed = await repeatLoad([], on, after);
            assert.deepStrictEqual(refreshed, await repeatLoad(after, on));
            assert.lengthOf(refreshed.edges, 2);
        });
    }
});
