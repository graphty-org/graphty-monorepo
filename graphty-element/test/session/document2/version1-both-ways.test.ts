/**
 * @file Version 1 project files open through the version 1 to 2 migration, and restore what the
 * version 1 reader restored before it was removed (issue #10876).
 *
 * `fixtures/version1-opens.json` holds the corpus and, for each file, what the version 1 reader's
 * open left, recorded before that reader was deleted: each state slice's digest
 * (`src/session/project/digest.ts`), the rows (positions and pins among them), the open report's
 * restored slices, filter steps and conditions, every data issue, the loads the session keeps beside
 * the graph (keys, records, network records, which wait), the embedded models and the computed
 * columns. The corpus: what the saved-format tests save, filter steps (current and older files,
 * well formed and not), fixed data issues, a run, notes with a set, pins and a selection, saved views
 * and a tour, a filter, value labels, a time field, declarations, computed columns, drawn
 * annotations, a collapsed group, a load saved as a reference, a network load, rows the reader added
 * before a load, an embedded model with no style member, a file of the source-steps experiment, a
 * style tree, a label look and a palette, edges named by id in a layer, shaders named by id and
 * not carried, saved views to keep and to skip, session fields of a newer version and members not
 * read, a model's own settings, runs made under a filter and a selection changed since, older
 * timed files saved before the outside-window state (with a style member and without), layers the
 * view section carries placed in the style tree (in a folder, locked, pinned), and two style and
 * two notes members. Each run's execution token and duration
 * are left out: every session mints its own token and the clock decides the duration; so are the
 * ids of the reader source's operations, which every source-steps open mints afresh.
 *
 * Opening a file now must differ from the record only in `INTENDED`. Run with
 * `UPDATE_VERSION1_OPENS=1` to write today's opens into the record, only after a change that
 * deliberately changes how a slice is held (its digest), never to accept a change in what an open
 * restores.
 */

import { readFileSync, writeFileSync } from "node:fs";

import type { GraphSnapshot } from "@graphty/graph-format";
import { afterAll, assert, beforeAll, describe, it, vi } from "vitest";

import { createGraphSession, defineSource, type GraphSession, registerSource } from "../../../session";
import type { RunId } from "../../../src/catalog/types";
import { migrateDocument1 } from "../../../src/session/document2/migration";
import { dispatcherOf } from "../../../src/session/GraphSession";
import { stateDigest } from "../../../src/session/project/digest";
import { createProjectState, type ProjectState, type RunEntry } from "../../../src/session/project/state";
import { SOURCE_STEPS_VALUE } from "../../../src/session/sources/steps/project";
import { sessionWithRuns } from "../../helpers/project-session";

/** The session options a version 2 save needs, and a version 1 reference read again. */
const V2 = { features: ["save-files-v2", "source-references", "source-steps"] };

/** Where the corpus and the version 1 reader's opens are recorded. */
const RECORD = new URL("./fixtures/version1-opens.json", import.meta.url);

/** The recorded corpus: each file's text, and what the version 1 reader's open of it left. */
const RECORDED = (
    JSON.parse(readFileSync(RECORD, "utf8")) as { files: Record<string, { text: string; opened: Summary }> }
).files;

/** Each corpus file's text, by name. */
const FILES = new Map(Object.entries(RECORDED).map(([name, { text }]) => [name, text]));

/**
 * A corpus file's text.
 * @param name - The file's name.
 * @returns Its text.
 */
function file(name: string): string {
    const text = FILES.get(name);
    assert.isDefined(text, `the corpus holds ${name}`);
    return text ?? "";
}

/** The registered source the network file loads from. */
const NETWORK_SOURCE = "both-ways-people";

registerSource(
    defineSource({
        id: NETWORK_SOURCE,
        descriptor: { plainName: "People", params: [] },
        records: () =>
            Promise.resolve({
                nodes: [
                    { id: "p1", team: "x" },
                    { id: "p2", team: "y" },
                ],
                edges: [{ source: "p1", target: "p2" }],
            }),
    }),
);

/** The address the reference file's load reads from. */
const REFERENCED = "https://data.example.com/graph.json";

/** What it answers. */
const REFERENCED_GRAPH = JSON.stringify({
    nodes: [{ id: "a" }, { id: "b" }, { id: "c" }],
    edges: [
        { source: "a", target: "b" },
        { source: "b", target: "c" },
    ],
});

/**
 * The intended differences, per file. First, a layer's `kind`. The layer an encoding made (in the run
 * file, and in the file whose view layers sit in the style tree) keeps `kind: "encoding"` in a
 * version 1 open and comes back `custom` from the migration. Version 2
 * has no layer kind on purpose (spec 4.2 rule 1; CLAUDE.md, "there are no special layers": code
 * never branches on a layer's kind), so a migrated layer opens without one. `summaryDiff`
 * reports `layer kind` only when the style layers match once their kinds are left out; any other
 * style difference still reads `styles`.
 *
 * Then what this release removed after the record was made: a node's halo reads as its outer ring
 * (`node.haloSize` becomes `node.outerBorder*`, in the file of newer and unreadable members), and
 * group outlines are gone, so the soap-bubble and metaball-hull presets and the group shader place
 * the recorded nebula text used no longer exist: the shaders files open without those uses, and
 * nebula is copied from today's text where a file names it by id.
 */
const INTENDED: Readonly<Record<string, string>> = {
    run: "layer kind",
    "view layers in the tree": "layer kind",
    "newer and unreadable members": "styles",
    "shaders 0": "config,shaders,styles",
    "shaders 1": "config,shaders,styles",
    "shaders named by id": "shaders",
};

/** What one open left. */
interface Opened {
    readonly state: ProjectState;
    /** The slices the open's report says it restored, sorted. */
    readonly restored: string;
    /** The rows behind the graph. */
    readonly snapshot: GraphSnapshot;
    readonly steps: string;
    readonly conditions: string;
    /** Every issue, ignored and fixed ones too, each naming whether its load is one the session holds. */
    readonly issues: string;
    /** The same, each load named only by whether the session holds it: a version 2 save names it by its source id. */
    readonly issuesHeld: string;
    /** The computed columns, by name. */
    readonly derived: readonly string[];
    /**
     * What the session keeps of the loads beside the graph: each load as `data.sources()` lists it
     * (its key among it), the network loads' records and which of them wait to be run.
     */
    readonly loads: string;
    /** The embedded models and pictures, each id, state and digest. */
    readonly assets: string;
}

/**
 * Open a file into a new session.
 * @param text - The file.
 * @returns What the session holds after.
 */
async function open(text: string): Promise<Opened> {
    // A session that can run the corpus's runs again, so a run is compared by what it computes.
    const session = sessionWithRuns(V2.features);
    session.network.setPolicy("allow");
    vi.setSystemTime(OPENED_AT);
    const report = await session.project.open(text, { fetchSources: true });
    const opened = { ...openedOf(session), restored: [...report.restored].sort().join(",") };
    session.dispose();
    return opened;
}

/**
 * What a session holds now.
 * @param session - The session.
 * @returns What it holds.
 */
function openedOf(session: GraphSession): Omit<Opened, "restored"> {
    const { state } = dispatcherOf(session);
    const loads = new Set(session.data.sources().map((each) => each.key));
    const issues = session.data
        .issues({ includeFixed: true, includeIgnored: true })
        .map((issue) => ({ ...issue, load: issue.source === undefined ? "none" : loads.has(issue.source) }));
    return {
        state,
        snapshot: session.snapshot(),
        steps: JSON.stringify(session.visibility.steps),
        conditions: JSON.stringify(session.visibility.conditions),
        issues: JSON.stringify(issues),
        issuesHeld: JSON.stringify(issues.map(({ source: _source, ...rest }) => rest)),
        derived: session.data.derivedColumns().map((column) => column.name),
        assets: JSON.stringify(session.assets.list().map((asset) => [asset.id, asset.state, asset.digest])),
        loads: JSON.stringify({
            sources: session.data.sources(),
            records: session.data.loads(),
            pending: session.data.pendingSourceLoads().map((load) => load.id),
        }),
    };
}

/** What a version 1 open left, kept as text and digests so it can be recorded in a fixture. */
interface Summary {
    /** Each slice's digest, the rest of the state empty. */
    readonly slices: Readonly<Record<string, string>>;
    /** The style layers' digest with their kinds left out. */
    readonly kindless: string;
    /** The rows' digest, positions and pins among them. */
    readonly rows: string;
    readonly restored: string;
    readonly steps: string;
    readonly conditions: string;
    readonly issues: string;
    readonly loads: string;
    readonly assets: string;
    readonly derived: string;
}

/**
 * An open, summarized.
 * @param opened - The open.
 * @returns Its summary.
 */
function summaryOf(opened: Opened): Summary {
    const base = createProjectState();
    const state = comparable(opened.state);
    const keys = Object.keys(base) as (keyof ProjectState)[];
    return {
        slices: Object.fromEntries(keys.map((key) => [key, stateDigest({ ...base, [key]: state[key] })])),
        kindless: stateDigest({ ...base, styles: kindless(state.styles) }),
        rows: stateDigest(base, { snapshot: opened.snapshot, arrangement: true }),
        restored: opened.restored,
        steps: opened.steps,
        conditions: opened.conditions,
        issues: opened.issues,
        loads: opened.loads,
        assets: opened.assets,
        derived: opened.derived.join(","),
    };
}

/**
 * What differs between two summaries: each slice, `layer kind` when the style layers differ only
 * in their kinds, `rows`, and each other part by its name.
 * @param a - The version 1 open's.
 * @param b - The open compared with it.
 * @returns The names, sorted and joined.
 */
function summaryDiff(a: Summary, b: Summary): string {
    const slices = Object.keys(a.slices)
        .filter((key) => a.slices[key] !== b.slices[key])
        .map((key) => (key === "styles" && a.kindless === b.kindless ? "layer kind" : key));
    const parts = (["rows", "restored", "steps", "conditions", "issues", "loads", "assets", "derived"] as const).filter(
        (key) => a[key] !== b[key],
    );
    return [...slices, ...parts].sort().join(",");
}

/**
 * A state as two opens of one file can hold it alike: each run's execution token, which every
 * session mints afresh from a counter of its own (design/sets 5.2), and how long it took, which
 * the clock decides, left out.
 * @param state - The state.
 * @returns The state to compare.
 */
function comparable(state: ProjectState): ProjectState {
    const runs = new Map<RunId, RunEntry>(
        [...state.runs].map(([id, entry]) => [
            id,
            { ...entry, execution: undefined, record: { ...entry.record, durationMs: 0 } },
        ]),
    );
    // Every open mints the reader source's operation ids afresh (the source-steps experiment).
    const steps = state.graph.values.get(SOURCE_STEPS_VALUE) as { reader?: { id?: string }[] } | undefined;
    if (steps?.reader === undefined) {
        return { ...state, runs };
    }

    const reader = steps.reader.map((op, at) => ({ ...op, id: `edit_${String(at)}` }));
    const values = new Map(state.graph.values).set(SOURCE_STEPS_VALUE, { ...steps, reader });
    return { ...state, runs, graph: { ...state.graph, values } };
}

/**
 * Style layers with their kinds left out, the style tree kept.
 * @param styles - The layers.
 * @returns The same layers, each with no `kind`.
 */
function kindless(styles: ProjectState["styles"]): ProjectState["styles"] {
    const layers = styles.map((entry) => ({ ...entry, layer: { ...entry.layer, kind: undefined } }));
    // The style tree rides on the array itself, under a symbol (styles/tree.ts `ownRows`).
    for (const key of Object.getOwnPropertySymbols(styles)) {
        Object.defineProperty(layers, key, { value: (styles as unknown as Record<symbol, unknown>)[key] });
    }

    return layers as unknown as ProjectState["styles"];
}

/** How many times the reference file's load has been read. */
let fetched = 0;

/** The time every open happens at, so what an open stamps with its time (a note's `opened`) compares. */
const OPENED_AT = new Date("2026-12-01T00:00:00Z");

beforeAll(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // The reference file's load, read again by every open.
    vi.stubGlobal("fetch", (input: string | URL | Request) => {
        const url = input instanceof Request ? input.url : String(input);
        fetched += url === REFERENCED ? 1 : 0;
        return Promise.resolve(
            url === REFERENCED ? new Response(REFERENCED_GRAPH, { status: 200 }) : new Response("", { status: 404 }),
        );
    });
});

afterAll(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

describe("a migrated version 1 file saved as version 2", () => {
    it("keeps a starting view the reader removed removed, after a reopen", async () => {
        const starting = [
            { name: "Top", follows: "topView" },
            { name: "Side", follows: "sideView" },
        ] as const;
        const migrated = createGraphSession(V2);
        await migrated.views.setStartingCameras(starting);
        await migrated.project.open(file("steps"));
        assert.deepEqual([...migrated.views.keys()], ["Top", "Side"], "the file had not written them, so the open did");
        await migrated.views.remove(["Side"]);
        const { text } = await migrated.project.save({ format: 2 });
        migrated.dispose();

        const reopened = createGraphSession(V2);
        await reopened.views.setStartingCameras(starting);
        await reopened.project.open(text);
        assert.deepEqual([...reopened.views.keys()], ["Top"], "written once, never again");
        assert.notInclude(text, "writtenOnce", "what only an open reads is never saved");
        reopened.dispose();
    });

    it("keeps its steps, conditions and issues through a version 2 save and a reopen", async () => {
        for (const [name, text] of FILES) {
            const migrated = createGraphSession(V2);
            migrated.network.setPolicy("allow");
            await migrated.project.open(text, { fetchSources: true });
            const before = openedOf(migrated);
            const { text: saved } = await migrated.project.save({ format: 2 });
            migrated.dispose();
            const reopened = createGraphSession(V2);
            reopened.network.setPolicy("allow");
            await reopened.project.open(saved, { fetchSources: true });
            const after = openedOf(reopened);
            reopened.dispose();
            assert.strictEqual(after.steps, before.steps, `${name}: steps`);
            assert.strictEqual(after.conditions, before.conditions, `${name}: conditions`);
            assert.strictEqual(after.issuesHeld, before.issuesHeld, `${name}: issues`);
        }
    });
});

describe("a version 1 file", () => {
    it("opens as the version 1 reader opened it, apart from the intended difference", async () => {
        const found: Record<string, string> = {};
        const update: Record<string, { text: string; opened: Summary }> = {};
        for (const [name, { text, opened }] of Object.entries(RECORDED)) {
            const now = summaryOf(await open(text));
            update[name] = { text, opened: now };
            const differs = summaryDiff(opened, now);
            if (differs !== "") {
                found[name] = differs;
            }
        }

        if (process.env.UPDATE_VERSION1_OPENS === "1") {
            writeFileSync(RECORD, `${JSON.stringify({ files: update }, null, 4)}\n`);
            return;
        }

        assert.deepEqual(found, INTENDED);
    });

    it("holds what each corpus file was made to hold, so the comparison means something", async () => {
        type Issue = { code: string; status?: string; fixedBy?: string; load: boolean | string };
        const fixed = JSON.parse((await open(file("fixed issue"))).issues) as Issue[];
        assert.isTrue(
            fixed.some(
                (issue) => issue.code === "repeated-edge" && issue.status === "fixed" && issue.fixedBy === "keep",
            ),
            "the fixed issue file holds a fix",
        );
        const column = JSON.parse((await open(file("fixed column issue"))).issues) as Issue[];
        const trimmed = column.find((issue) => issue.fixedBy === "trim");
        assert.strictEqual(trimmed?.load, true, "the column fix names a load the session holds");
        assert.include((await open(file("steps"))).steps, "not-g2", "the steps file holds steps");
        const tours = (await open(file("tours"))).state;
        assert.lengthOf(tours.tours, 1, "the tours file holds a tour");
        assert.strictEqual(tours.views.size, 2, "and the views its stops name");
        assert.strictEqual((await open(file("notes"))).state.notes.size, 2, "two notes");
        assert.strictEqual((await open(file("groups"))).state.graph.nodes.size, 2, "a collapsed group");

        const before = fetched;
        await open(file("reference"));
        assert.isAbove(fetched, before, "the reference file's load is read again on open");

        const network = JSON.parse((await open(file("network"))).loads) as {
            sources: { key: string }[];
            records: unknown[];
            pending: string[];
        };
        assert.deepEqual(
            network.sources.map((load) => load.key),
            ["s1", "s2"],
            "the network file lists a file load and a network load, by their version 1 keys",
        );
        assert.lengthOf(network.records, 1, "the network load's record");
        assert.deepEqual(network.pending, ["s2"], "which waits to be run");
        const declared = await open(file("declarations"));
        assert.sameMembers([...declared.state.attributes.keys()].map(String), ["node:dept", "edge:weight"]);
        assert.deepEqual((await open(file("derived"))).derived, ["double", "score"], "computed columns are back");

        const annotated = await open(file("annotations"));
        assert.include(JSON.stringify([...annotated.state.graph.values]), "the hub", "the drawn annotation is back");
        assert.include((await open(file("assets, no style"))).assets, "asset:rack", "the model with no style is back");
        const labelled = await open(file("value labels"));
        assert.deepEqual(
            [...labelled.state.valueLabels.keys()],
            [JSON.stringify(["data.dept", 1])],
            "keyed by the number",
        );
        const firsts = await open(file("reader rows first"));
        assert.deepEqual([...firsts.state.graph.nodes.keys()].slice(0, 2), ["Z", "Y"], "the reader's rows stay first");
    });
});

/**
 * A corpus file with its members changed.
 * @param name - The corpus file.
 * @param change - What to change in each member.
 * @returns The changed file's text.
 */
function changed(name: string, change: (member: Record<string, unknown>) => void): string {
    const value = JSON.parse(file(name)) as { members: Record<string, unknown>[] };
    value.members.forEach(change);
    return JSON.stringify(value);
}

describe("a version 1 file, edge cases the version 1 reader was not recorded on", () => {
    it("opens every saved view the session takes, reporting the one it refuses alone", async () => {
        const text = changed("views to keep and skip", (member) => {
            if (member.kind === "graphty-session") {
                member.views = [
                    { name: "Overview", camera: { zoom: 3 } },
                    { name: "", camera: { zoom: 2 } },
                    { name: "Later", camera: { zoom: 4 } },
                ];
            }
        });
        const session = createGraphSession(V2);
        const report = await session.project.open(text);
        assert.deepEqual([...session.views.keys()], ["Overview", "Later"], "the refused view alone is left out");
        assert.include(report.restored, "views");
        assert.deepInclude(report.problems, {
            code: "E_BAD_DOCUMENT",
            params: { section: "view", pointer: "/sections/view/views/1" },
        });
        session.dispose();
    });

    it("keeps a model's own settings when it is migrated outside a project open", async () => {
        const migrated = migrateDocument1(JSON.parse(file("model defaults")) as Record<string, unknown>, []) as {
            sections: { style: { assets: { id: string; defaults?: unknown }[] } };
        };
        const defaults = { style: { "node.modelTurn": 90 }, hiddenTextures: ["a.png"] };
        assert.deepEqual(
            migrated.sections.style.assets.find((asset) => asset.id === "asset:crate")?.defaults,
            defaults,
        );

        const session = createGraphSession(V2);
        await session.project.open(JSON.stringify(migrated));
        assert.deepEqual(session.assets.get("asset:crate")?.defaults, defaults, "and opens with them");
        session.dispose();
    });

    it("binds an edge a layer names by id to the link the open numbered so, whatever ids the links carry", async () => {
        // The first link carries the id "1" of its own; the session numbered it 0 all the same.
        const text = changed("edges by id", (member) => {
            if (member.kind === "graphty-data") {
                (member.graph as { links: Record<string, unknown>[] }).links = [
                    { source: "n1", target: "n2", eid: "1" },
                    { source: "n2", target: "n3" },
                ];
            }

            if (member.kind === "graphty-session") {
                const { data } = member.config as { data: { knownFields: Record<string, unknown> } };
                data.knownFields.edgeIdPath = "eid";
            }

            if (member.kind === "graphty-style") {
                (member.layers as { selector: unknown }[])[0].selector = { match: "ids", edges: ["1"] };
            }
        });
        const session = createGraphSession(V2);
        await session.project.open(text);
        const layer = session.styles.list().find((each) => each.name === "Two edges");
        const named = (layer?.selector as { edges?: string[] } | undefined)?.edges ?? [];
        const edges = session.data.edges({ scope: "graph" }).filter((edge) => named.includes(edge.id));
        assert.deepEqual(
            edges.map((edge) => [edge.source, edge.target]),
            [["n2", "n3"]],
        );
        session.dispose();
    });
});
