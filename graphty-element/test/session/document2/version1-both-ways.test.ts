/**
 * @file Version 1 project files opened both ways: through the version 1 reader, and through the
 * version 1 to 2 migration (`migrate: true`). Each file's session state is compared slice by slice
 * with the state digest (`src/session/project/digest.ts`), so a slice the migration opens
 * differently shows up by name.
 *
 * Issue #10876 routes every version 1 open through the migration once the two agree. Until then
 * `STILL_DIFFERENT` lists, per file, the slices that still differ: the test fails when a slice
 * starts differing (a regression) and when one stops (shrink the list). Filter steps, filter
 * conditions, data issues and what the session keeps of the loads beside the graph (each load's
 * key and record, the network loads' records and which wait) are not in the digest, and are
 * compared on their own. Each run's execution token and duration are left out: every session mints
 * its own token and the clock decides the duration. `rows` compares the rows alone, positions and
 * pins among them; `restored` compares the open report's list of restored slices. Not yet in the
 * corpus: drawn annotations (the migration never reads the session member's `annotations`), and
 * embedded assets with no style member.
 */

import { readFileSync } from "node:fs";

import type { GraphSnapshot } from "@graphty/graph-format";
import { afterAll, assert, beforeAll, describe, it, vi } from "vitest";

import { createGraphSession, defineSource, type GraphSession, registerSource } from "../../../session";
import type { RunId } from "../../../src/catalog/types";
import { dispatcherOf } from "../../../src/session/GraphSession";
import { stateDigest } from "../../../src/session/project/digest";
import { createProjectState, type ProjectState, type RunEntry } from "../../../src/session/project/state";
import { binaryStl } from "../../fixtures/models/fixtures";
import { baseSession, sessionWithRuns } from "../../helpers/project-session";
import { FIXTURE_EDGES, FIXTURE_NODES, SELF_CONTAINED_KINDS } from "../../saved-format/kinds";

/** The session options a version 2 save needs, and a version 1 reference read again. */
const V2 = { features: ["save-files-v2", "source-references"] };

/** A filter step list: one keep step, one hide step and one switched off. */
const STEPS = [
    { id: "big", on: true, rule: { kind: "range", attribute: "data.weight", min: 2 } },
    {
        id: "not-g2",
        on: true,
        rule: { kind: "not", of: { kind: "categories", attribute: "data.grp", values: ["g2"] } },
    },
    { id: "off", on: false, rule: { kind: "degree", min: 5 } },
] as const;

/**
 * A session holding the saved-format fixture graph.
 * @returns The session.
 */
async function fixtureSession(): Promise<GraphSession> {
    const session = createGraphSession();
    await session.data.addNodes(FIXTURE_NODES);
    await session.data.addEdges(FIXTURE_EDGES);
    return session;
}

/**
 * Read a visibility fixture.
 * @param name - The file name.
 * @returns Its text.
 */
function fixture(name: string): string {
    return readFileSync(new URL(`../visibility/fixtures/${name}`, import.meta.url), "utf8");
}

/**
 * The version 1 files: what the saved-format tests save, files with filter steps (written by
 * this release, with conditions beside them, and by an older one, steps only, well formed and
 * not; only the older one has no conditions, so only it reads its steps as conditions), files
 * with a fixed data issue, one of a load's column, files of what a session holds beside its data
 * (a run, notes, tours, a filter), a collapsed group, and a load saved as a reference.
 * @returns Each file by name.
 */
async function corpus(): Promise<[string, string][]> {
    const files: [string, string][] = [];
    for (const row of SELF_CONTAINED_KINDS) {
        const source = await fixtureSession();
        const { saves } = await row.useEvery(source);
        files.push([`${row.kind} 0`, (await source.project.save()).text]);
        saves.forEach((text, at) => files.push([`${row.kind} ${String(at + 1)}`, text]));
        source.dispose();
    }

    const stepped = await fixtureSession();
    await stepped.visibility.setSteps(STEPS);
    files.push(["steps", (await stepped.project.save()).text]);
    stepped.dispose();

    const fixedIssue = createGraphSession();
    await fixedIssue.data.import({ type: "csv", config: { data: "source,target\nA,B\nA,B\nC,D\n" }, name: "e.csv" });
    await fixedIssue.data.fix("repeated-edge:edge", "keep");
    files.push(["fixed issue", (await fixedIssue.project.save()).text]);
    fixedIssue.dispose();

    const fixedColumn = createGraphSession();
    await fixedColumn.data.import({
        type: "csv",
        config: { data: "source,target,name\nA,B,Acme \nB,C,Bolt\n" },
        name: "named.csv",
    });
    await fixedColumn.data.fix("padded-space:edge:name", "trim");
    files.push(["fixed column issue", (await fixedColumn.project.save()).text]);
    fixedColumn.dispose();

    files.push(["master-steps", fixture("master-steps.project.json")]);
    files.push(["master-steps-malformed", fixture("master-steps-malformed.project.json")]);
    files.push(...(await sessionFiles()));
    files.push(["groups", await groupsFile()]);
    files.push(["reference", await referenceFile()]);
    files.push(["network", await networkFile()]);
    files.push(["reader rows first", await readerFirstFile()]);
    files.push(["assets, no style", await assetsNoStyleFile()]);
    return files;
}

/**
 * A version 1 file of the small run-ready graph, after a change to it.
 * @param change - What to do to the graph before saving.
 * @returns Its text.
 */
async function savedAfter(change: (session: GraphSession) => Promise<void>): Promise<string> {
    const session = await baseSession();
    await change(session);
    const { text } = await session.project.save();
    session.dispose();
    return text;
}

/**
 * The version 1 files of things a session holds beside its data: a run and the layer reading it;
 * a set, notes on a node and an edge, a pin and a selection; saved views and a tour; a filter.
 * @returns Each file by name.
 */
async function sessionFiles(): Promise<[string, string][]> {
    return [
        [
            "run",
            await savedAfter(async (session) => {
                await session.runs.start("degree", undefined, { as: "links", style: false });
                await session.styles.encode({ run: "links" as RunId, channel: "node.color" });
            }),
        ],
        [
            "notes",
            await savedAfter(async (session) => {
                session.sets.create({ kind: "fixed", nodes: ["a", "b"], reading: "induced" }, { name: "Core" });
                session.notes.add({ text: "b is the hub", targets: [{ node: "b" }] });
                session.notes.add({ text: "the second link", targets: [{ edge: session.data.edges()[1].id }] });
                // A pinned node and one only placed.
                await session.positions.set([
                    { id: "a", x: 1, y: 2, z: 3 },
                    { id: "b", x: 5, y: 6, z: 7 },
                ]);
                await session.positions.pin(["a"]);
                await session.selection.apply({ nodes: ["c"], edges: [] });
            }),
        ],
        [
            "tours",
            await savedAfter(async (session) => {
                await session.views.save([
                    {
                        name: "overview",
                        camera: { mode: "3d", position: { x: 0, y: 0, z: 10 }, target: { x: 0, y: 0, z: 0 } },
                    },
                    {
                        name: "hub",
                        camera: { mode: "3d", position: { x: 5, y: 0, z: 5 }, target: { x: 0, y: 0, z: 0 } },
                    },
                ]);
                await session.tours.save([
                    {
                        name: "intro",
                        tour: {
                            stops: [
                                { view: "overview", hold: 2000 },
                                { view: "hub", duration: 1500 },
                            ],
                        },
                    },
                ]);
            }),
        ],
        [
            "filter",
            await savedAfter(async (session) => {
                await session.visibility.set({ kind: "expression", where: "data.dept >= `2`" });
            }),
        ],
        [
            "value labels",
            await savedAfter(async (session) => {
                await session.data.setValueLabel("data.dept", 1, "Research");
            }),
        ],
        [
            "timed",
            await savedAfter(async (session) => {
                await session.time.setField({ nodes: { start: "dept" } });
            }),
        ],
        [
            "annotations",
            await savedAfter(async (session) => {
                await session.annotations.add({
                    id: "note-1",
                    kind: "text",
                    layer: "foreground",
                    z: 0,
                    rotation: 0,
                    text: "the hub",
                    at: { x: 1, y: 2 },
                    anchor: "center",
                    fontSize: 12,
                    fontFamily: "sans-serif",
                    bold: false,
                    italic: false,
                    color: "#000000",
                    opacity: 1,
                });
            }),
        ],
        [
            "declarations",
            await savedAfter(async (session) => {
                // A column no type carries: the file's loads used no kinds.
                await session.data.declare({ kind: "node", name: "dept" }, { measurement: "categorical" });
                await session.data.declare({ kind: "edge", name: "weight" }, { measurement: "quantitative" });
            }),
        ],
        [
            "derived",
            await savedAfter(async (session) => {
                await session.runs.start("degree", undefined, { as: "links", style: false });
                await session.data.derive("double", "data.dept * `2`");
                await session.data.deriveScore("score", [
                    { path: "data.dept", weight: 1 },
                    { path: "results.links.value", weight: 2 },
                ]);
            }),
        ],
    ];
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

/**
 * A version 1 file holding a network load beside a file load and a node the reader added: its
 * record waits to be run again on open.
 * @returns Its text.
 */
async function networkFile(): Promise<string> {
    const session = createGraphSession();
    await session.data.import({ type: "csv", config: { data: "source,target\nA,B\n" }, name: "e.csv" });
    await session.data.import({ source: NETWORK_SOURCE, config: {} }, { mode: "merge" });
    await session.data.addNodes([{ id: "Z" }]);
    const { text } = await session.project.save();
    session.dispose();
    return text;
}

/**
 * A version 1 file whose reader-added rows come before a load's rows.
 * @returns Its text.
 */
async function readerFirstFile(): Promise<string> {
    const session = createGraphSession();
    await session.data.addNodes([{ id: "Z" }, { id: "Y" }]);
    await session.data.import(
        { type: "csv", config: { data: "source,target\nA,B\n" }, name: "e.csv" },
        { mode: "merge" },
    );
    const { text } = await session.project.save();
    session.dispose();
    return text;
}

/**
 * A version 1 file holding an embedded asset and no style member.
 * @returns Its text.
 */
async function assetsNoStyleFile(): Promise<string> {
    const session = await baseSession();
    await session.assets.add(binaryStl(1), { name: "asset:rack" });
    const { text } = await session.project.save({ leaveOut: ["graphty-style"] });
    session.dispose();
    return text;
}

/**
 * A version 1 file holding a collapsed group.
 * @returns Its text.
 */
async function groupsFile(): Promise<string> {
    const session = createGraphSession();
    await session.data.addNodes([
        { id: "a", team: "x" },
        { id: "b", team: "x" },
        { id: "c", team: "y" },
    ]);
    await session.data.addEdges([
        { source: "a", target: "b" },
        { source: "b", target: "c" },
    ]);
    await session.groups.collapse({ groupBy: "data.team", group: "x" });
    const { text } = await session.project.save();
    session.dispose();
    return text;
}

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
 * A version 1 file whose load is saved as a reference, read again on open.
 * @returns Its text.
 */
async function referenceFile(): Promise<string> {
    const session = createGraphSession({ features: ["source-references"] });
    session.network.setPolicy("allow");
    await session.data.import({ type: "json", config: { url: REFERENCED } });
    session.data.setCopy(session.data.sources()[0]?.key ?? "", "reference");
    const { text } = await session.project.save();
    session.dispose();
    return text;
}

let built: Promise<[string, string][]> | undefined;

/**
 * The corpus, built once for every test here.
 * @returns Each file by name.
 */
function corpusOnce(): Promise<[string, string][]> {
    built ??= corpus();
    return built;
}

/**
 * The one intended difference, per file: a layer's `kind`. The layer the run file's encoding made
 * keeps `kind: "encoding"` in a version 1 open and comes back `custom` from the migration. Version 2
 * has no layer kind on purpose (spec 4.2 rule 1; CLAUDE.md, "there are no special layers": code
 * never branches on a layer's kind), so a migrated layer opens without one. `differing` reports
 * `layer kind` only when the style layers match once their kinds are left out; any other style
 * difference still reads `styles`.
 */
const INTENDED: Readonly<Record<string, string>> = {
    run: "layer kind",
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
 * @param migrate - Whether to open it through the migration.
 * @returns What the session holds after.
 */
async function open(text: string, migrate: boolean): Promise<Opened> {
    // A session that can run the corpus's runs again, so a run is compared by what it computes.
    const session = sessionWithRuns(V2.features);
    session.network.setPolicy("allow");
    vi.setSystemTime(OPENED_AT);
    const report = await session.project.open(text, { migrate, fetchSources: true });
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

/**
 * The slices of two states whose digests differ, and whether the rows behind the graph differ.
 * @param a - The version 1 open.
 * @param b - The migrated open.
 * @returns The slice names, sorted, with `rows` when the rows differ.
 */
function differing(a: Opened, b: Opened): string {
    const [left, right] = [comparable(a.state), comparable(b.state)];
    const base = stateDigest(left);
    const slices = (Object.keys(left) as (keyof ProjectState)[])
        .filter((key) => stateDigest({ ...left, [key]: right[key] }) !== base)
        .map((key) =>
            key === "styles" &&
            stateDigest({ ...left, styles: kindless(right.styles) }) ===
                stateDigest({ ...left, styles: kindless(left.styles) })
                ? "layer kind"
                : key,
        );
    // The rows alone, the positions and pins among them: one state, each open's snapshot.
    const rows =
        stateDigest(left, { snapshot: a.snapshot, arrangement: true }) ===
        stateDigest(left, { snapshot: b.snapshot, arrangement: true });
    // The report's list of what came back, which a caller reads.
    const report = a.restored === b.restored ? [] : ["restored"];
    return [...slices, ...(rows ? [] : ["rows"]), ...report].sort().join(",");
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
    return { ...state, runs };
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
        const files = new Map(await corpusOnce());
        const migrated = createGraphSession(V2);
        await migrated.views.setStartingCameras(starting);
        await migrated.project.open(files.get("steps") ?? "", { migrate: true });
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
});

describe("a version 1 file opened through the migration", () => {
    it("keeps its filter steps, its conditions, its data issues and its loads, keys, records and waiting ones too", async () => {
        for (const [name, text] of await corpusOnce()) {
            const [a, b] = [await open(text, false), await open(text, true)];
            assert.strictEqual(b.steps, a.steps, `${name}: steps`);
            assert.strictEqual(b.conditions, a.conditions, `${name}: conditions`);
            assert.strictEqual(b.issues, a.issues, `${name}: issues`);
            assert.strictEqual(b.loads, a.loads, `${name}: loads`);
            assert.strictEqual(b.assets, a.assets, `${name}: assets`);
        }
    });

    it("keeps them through a version 2 save of the migrated session and a reopen", async () => {
        for (const [name, text] of await corpusOnce()) {
            const migrated = createGraphSession(V2);
            migrated.network.setPolicy("allow");
            await migrated.project.open(text, { migrate: true, fetchSources: true });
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

    it("differs from the version 1 open only in the slices still listed", async () => {
        const found: Record<string, string> = {};
        for (const [name, text] of await corpusOnce()) {
            const slices = differing(await open(text, false), await open(text, true));
            if (slices !== "") {
                found[name] = slices;
            }
        }

        assert.deepEqual(found, INTENDED);
    });

    it("differs in the same way summarized", async () => {
        const found: Record<string, string> = {};
        for (const [name, text] of await corpusOnce()) {
            const slices = summaryDiff(summaryOf(await open(text, false)), summaryOf(await open(text, true)));
            if (slices !== "") {
                found[name] = slices;
            }
        }

        assert.deepEqual(found, INTENDED);
    });

    it("holds a fixed issue the corpus file fixed and a steps list the corpus file set", async () => {
        const files = new Map(await corpusOnce());
        type Issue = { code: string; status?: string; fixedBy?: string; load: boolean | string };
        const fixed = JSON.parse((await open(files.get("fixed issue") ?? "", true)).issues) as Issue[];
        assert.isTrue(
            fixed.some(
                (issue) => issue.code === "repeated-edge" && issue.status === "fixed" && issue.fixedBy === "keep",
            ),
            "the corpus file holds a fix, so the comparison means something",
        );
        const column = JSON.parse((await open(files.get("fixed column issue") ?? "", true)).issues) as Issue[];
        const trimmed = column.find((issue) => issue.fixedBy === "trim");
        assert.isDefined(trimmed, "the corpus file holds a column fix");
        assert.strictEqual(trimmed?.load, true, "its fix names a load the session holds");
        const stepped = await open(files.get("steps") ?? "", true);
        assert.include(stepped.steps, "not-g2", "the corpus file holds steps, so the comparison means something");
        // Each file of what a session holds beside its data holds it, opened both ways.
        for (const migrate of [false, true]) {
            const { state } = await open(files.get("tours") ?? "", migrate);
            assert.lengthOf(state.tours, 1, "the tours file holds a tour");
            assert.strictEqual(state.views.size, 2, "and the views its stops name");
            assert.strictEqual((await open(files.get("notes") ?? "", migrate)).state.notes.size, 2, "two notes");
            assert.strictEqual((await open(files.get("groups") ?? "", migrate)).state.graph.nodes.size, 2, "a group");
        }

        // The reference file holds a reference: both opens read the load again.
        for (const migrate of [false, true]) {
            const before = fetched;
            await open(files.get("reference") ?? "", migrate);
            assert.isAbove(
                fetched,
                before,
                `the reference file's load is read again on open (migrate: ${String(migrate)})`,
            );
        }

        // Each file of what the data holds beside its rows holds it, opened both ways, so the
        // comparisons above mean something.
        for (const migrate of [false, true]) {
            const network = await open(files.get("network") ?? "", migrate);
            const loads = JSON.parse(network.loads) as {
                sources: { key: string }[];
                records: unknown[];
                pending: string[];
            };
            assert.deepEqual(
                loads.sources.map((load) => load.key),
                ["s1", "s2"],
                "the network file lists a file load and a network load, by their version 1 keys",
            );
            assert.lengthOf(loads.records, 1, "the network load's record");
            assert.deepEqual(loads.pending, ["s2"], "which waits to be run");
            const declared = await open(files.get("declarations") ?? "", migrate);
            assert.sameMembers([...declared.state.attributes.keys()].map(String), ["node:dept", "edge:weight"]);
            const derived = await open(files.get("derived") ?? "", migrate);
            assert.deepEqual(derived.derived, ["double", "score"], "the derived file's computed columns are back");
        }
    });
});
