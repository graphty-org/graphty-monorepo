/**
 * The project file: save a whole session as a graphty document, open it in another, and get the
 * same project back. A saved run names its algorithm and options, and the open computes it again
 * (design/owner-standing-rules.md, rule 6).
 */
import { assert, describe, it } from "vitest";

import type { RunId } from "../../src/catalog/types";
import type { GraphStore } from "../../src/data/GraphStore";
import { isGraphtyError } from "../../src/errors";
import { createRunResult } from "../../src/session/results";
import type { RunExecutionContext, RunOutcome } from "../../src/session/runs";
import { withoutKinds } from "../helpers/without-kinds";
import { type Harness, makeSession } from "./helpers";

/**
 * A session whose degree runs count every node's links, and which counts how often it was asked.
 * @returns The harness and the number of executions so far.
 */
function withDegree(): { harness: Harness; calls: () => number } {
    let calls = 0;
    let store: GraphStore | null = null;
    const execute = (context: RunExecutionContext): Promise<RunOutcome> => {
        calls++;
        if (store === null) {
            throw new Error("no store");
        }

        const snapshot = store.getSnapshot();
        const degrees = snapshot.degree();
        const nodes = [];
        for (let index = 0; index < snapshot.nodeCount; index++) {
            const id = snapshot.ids.idOf(index);
            // One value JSON text cannot hold, so a test can tell the columns keep it.
            nodes.push({ id, values: { value: id === "d" ? Number.POSITIVE_INFINITY : degrees[index] } });
        }

        // Each edge carries the label of the node it leaves, so a test can tell edges apart.
        const edges = harness.session.data
            .edges()
            .map((edge) => ({ id: edge.id, values: { from: String(edge.source) } }));

        // The fields name the run "$", as the element's own algorithms declare them.
        const result = createRunResult({
            runId: context.runId,
            shape: "node-metric",
            fields: [
                {
                    name: "value",
                    plainName: "Connections",
                    technicalName: "degree",
                    kind: "node",
                    type: "number",
                    path: "results.$.value",
                },
                {
                    name: "from",
                    plainName: "From",
                    technicalName: "from",
                    kind: "edge",
                    type: "string",
                    path: "results.$.from",
                },
            ],
            measured: { nodes: snapshot.nodeCount, edges: snapshot.edgeCount },
            nodes,
            edges,
            caveats: { exact: true, direction: "as-loaded", precision: "f64", method: "degree", facts: [], notes: [] },
            durationMs: 1,
        });
        // The summary rides along, as the element's own executor hands it over.
        return Promise.resolve({ result, summary: result.summary() });
    };
    const harness: Harness = makeSession({ runs: { execute } });
    ({ store } = harness);
    return { harness, calls: () => calls };
}

/**
 * A session holding one of everything a project file saves.
 * @returns The harness.
 */
async function busySession(): Promise<Harness> {
    const { harness } = withDegree();
    const { session } = harness;
    await session.data.addNodes([
        { id: "a", type: "host" },
        { id: "b", type: "router" },
        { id: "c", type: "host" },
        { id: "d", type: "host" },
    ]);
    await session.data.addEdges([
        { src: "a", dst: "b", kind: "wire" },
        { src: "b", dst: "c", kind: "wire" },
        { src: "c", dst: "d", kind: "radio" },
    ]);
    await session.runs.start("degree", undefined, { as: "links", style: false });
    await session.styles.encode({ run: "links" as RunId, channel: "node.color" });
    await session.styles.add({
        name: "Hosts in orange",
        target: "node",
        selector: { match: "expression", where: 'data.type == `"host"`' },
        set: { "node.color": "#ff9900" },
        enabled: false,
    });
    session.sets.create({ kind: "fixed", nodes: ["a", "b"], reading: "induced" }, { name: "Core" });
    session.notes.add({ text: "b is the router", targets: [{ node: "b" }] });
    await session.views.save([
        { name: "Overview", camera: { position: { x: 0, y: 0, z: 10 }, target: { x: 0, y: 0, z: 0 } } },
    ]);
    await session.positions.set([
        { id: "a", x: 1, y: 2, z: 3 },
        { id: "b", x: 4, y: 5, z: 6 },
    ]);
    await session.positions.pin(["a"]);
    await session.selection.apply({ nodes: ["c"] });
    await session.visibility.set({ kind: "degree", min: 1 });
    return harness;
}

/**
 * Open a file in a session, and the code it was refused with.
 * @param session - The session.
 * @param source - The file's text.
 * @param options - The open options.
 * @returns The code, or null when it opened.
 */
async function refusal(
    session: Harness["session"],
    source: string,
    options: Parameters<Harness["session"]["project"]["open"]>[1] = {},
): Promise<string | null> {
    try {
        await session.project.open(source, options);
        return null;
    } catch (error) {
        return isGraphtyError(error) ? error.code : "not a GraphtyError";
    }
}

describe("the project file", () => {
    it("opens a run whose options name nodes, with those nodes", async () => {
        const { harness: source } = withDegree();
        await source.session.data.addNodes([{ id: "a" }, { id: "b" }, { id: "c" }]);
        await source.session.data.addEdges([
            { src: "a", dst: "b" },
            { src: "b", dst: "c" },
        ]);
        await source.session.runs.start("shortest-path", { source: "a", target: "c" }, { as: "route" });
        const { text } = await source.session.project.save();

        const { harness: target } = withDegree();
        const report = await target.session.project.open(new Blob([text]));

        assert.deepStrictEqual(report.problems, []);
        const [run] = target.session.runs.list();
        assert.strictEqual(run?.id, "route");
        assert.include(run?.params, { source: "a", target: "c" });
    });

    it("is a graphty document holding every member, and opens in another session, computing each run again", async () => {
        const source = await busySession();
        await source.session.project.rename("Network study");
        const { text, report: saved } = await source.session.project.save({
            extensions: { "com.example.app": { tab: "values" } },
        });
        const file = JSON.parse(text) as Record<string, unknown>;
        assert.strictEqual(file.kind, "graphty-document");
        assert.strictEqual(file.version, 1);
        assert.strictEqual(file.name, "Network study");
        assert.deepStrictEqual(saved.written, [
            "graphty-data",
            "graphty-session",
            "graphty-arrangement",
            "graphty-results",
            "graphty-style",
            "graphty-notes",
            "graphty-view-state",
        ]);
        assert.deepStrictEqual(file.requires, ["graphty-data", "graphty-session", "graphty-results"]);
        assert.strictEqual(saved.bytes, new TextEncoder().encode(text).length);
        assert.deepStrictEqual(saved.leftOut, []);
        assert.isFalse(source.session.project.dirty);
        const members = file.members as { kind: string; runs?: Record<string, unknown>[] }[];
        assert.deepStrictEqual(
            members.find((member) => member.kind === "graphty-results")?.runs,
            [
                {
                    id: "links",
                    derived: false,
                    algorithm: "degree",
                    // What "visible" stood for when it ran, so the open computes it under the same.
                    live: { visible: { filter: null, conditions: [], window: null } },
                },
            ],
            "a run is saved as what started it, never as its result",
        );

        const { harness: target, calls } = withDegree();
        const { session } = target;
        const report = await session.project.open(new Blob([text]));

        assert.strictEqual(report.opened, "project");
        assert.deepStrictEqual(report.problems, [], "everything came back");
        assert.includeMembers(
            [...report.restored],
            [
                "config",
                "graph",
                "layout",
                "arrangement",
                "pins",
                "runs",
                "styles",
                "visibility",
                "sets",
                "views",
                "notes",
            ],
        );
        assert.deepStrictEqual(report.extensions, { "com.example.app": { tab: "values" } });
        assert.strictEqual(report.name, "Network study");
        assert.strictEqual(session.project.name, "Network study");
        assert.isFalse(session.project.dirty);

        assert.deepStrictEqual(session.data.nodes(), source.session.data.nodes());
        assert.deepStrictEqual(
            session.data.edges().map(({ id: _id, ...edge }) => edge),
            source.session.data.edges().map(({ id: _id, ...edge }) => edge),
        );

        assert.strictEqual(calls(), 1, "the saved run was computed again, not read from the file");
        assert.deepStrictEqual(
            session.runs.list().map((run) => run.id),
            ["links"],
        );
        const result = session.results.get("links");
        assert.strictEqual(result?.node("b")?.value, 2);
        assert.strictEqual(result?.node("d")?.value, Number.POSITIVE_INFINITY, "a typed column keeps Infinity");

        assert.deepStrictEqual(
            withoutKinds(session.styles.toDocument()),
            withoutKinds(source.session.styles.toDocument()),
        );
        assert.deepStrictEqual(
            session.sets.list().map((set) => [set.name, set.definition]),
            source.session.sets.list().map((set) => [set.name, set.definition]),
        );
        assert.deepStrictEqual(
            session.notes.list().map((note) => note.text),
            ["b is the router"],
        );
        assert.deepStrictEqual([...session.views.keys()], ["Overview"]);
        assert.deepStrictEqual([...session.positions.pinned], ["a"]);
        const at = { x: 0, y: 0, z: 0 };
        session.positions.read(1, at);
        assert.deepStrictEqual(at, { x: 4, y: 5, z: 6 });
        assert.deepStrictEqual([...session.selection.nodes], ["c"]);
        assert.deepStrictEqual(session.visibility.filter, source.session.visibility.filter);

        source.session.dispose();
        session.dispose();
    });

    it("computes a reopened run over the filtered graph it was saved over", async () => {
        const { harness } = withDegree();
        const { session } = harness;
        await session.data.addNodes([{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }]);
        await session.data.addEdges([
            { src: "a", dst: "b" },
            { src: "b", dst: "c" },
        ]);
        // d has no links, so the filter hides it; the run names no scope, so it reads the visible graph.
        await session.visibility.set({ kind: "degree", min: 1 });
        await session.runs.start("degree", undefined, { as: "links", style: false });
        const before = session.runs.get("links")?.record;
        assert.strictEqual(before?.scope.nodes, 3);
        const { text } = await session.project.save();

        const { harness: target } = withDegree();
        await target.session.project.open(text);
        const after = target.session.runs.get("links")?.record;
        assert.strictEqual(after?.scope.nodes, 3, "the run read the filtered graph, not the whole one");
        assert.strictEqual(after?.scope.edges, before?.scope.edges);
        assert.isNull(after?.stale, "the restored filter is the one the run read");

        session.dispose();
        target.session.dispose();
    });

    it("computes a reopened run under the filter it ran under, though the project's filter changed after", async () => {
        const { harness } = withDegree();
        const { session } = harness;
        await session.data.addNodes([{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }]);
        await session.data.addEdges([
            { src: "a", dst: "b" },
            { src: "b", dst: "c" },
        ]);
        await session.visibility.set({ kind: "degree", min: 1 });
        await session.runs.start("degree", undefined, { as: "links", style: false });
        // The project's filter moves on: the run was computed over three nodes, now four show.
        await session.visibility.set(null);
        const before = session.runs.get("links")?.record;
        const staleBefore = session.runs.get("links")?.stale;
        assert.strictEqual(before?.scope.nodes, 3);
        const { text } = await session.project.save();

        const { harness: target } = withDegree();
        assert.deepStrictEqual((await target.session.project.open(text)).problems, []);
        const run = target.session.runs.get("links");
        assert.strictEqual(run?.record.scope.nodes, 3, "computed under the filter it ran under");
        assert.strictEqual(run?.record.scope.digest, before?.scope.digest);
        assert.deepStrictEqual(run?.stale, staleBefore, "as stale as it was before the save");
        assert.isNull(target.session.visibility.filter, "the project's own filter is back after the runs");
        assert.strictEqual(target.session.visibility.nodes.size, 4);

        session.dispose();
        target.session.dispose();
    });

    it("computes a reopened run before a filter that reads its own result hides anything", async () => {
        const { harness } = withDegree();
        const { session } = harness;
        await session.data.addNodes([{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }]);
        await session.data.addEdges([
            { src: "a", dst: "b" },
            { src: "b", dst: "c" },
        ]);
        await session.runs.start("degree", undefined, { as: "links", style: false });
        // Keeps the nodes with two links or more: b.
        await session.visibility.set({ kind: "range", attribute: "results.links.value", min: 2 });
        const before = session.runs.get("links")?.record;
        const staleBefore = session.runs.get("links")?.stale;
        assert.deepStrictEqual([...session.visibility.nodes], ["b"]);
        const { text } = await session.project.save();

        const { harness: target } = withDegree();
        assert.deepStrictEqual((await target.session.project.open(text)).problems, []);
        const run = target.session.runs.get("links");
        assert.strictEqual(run?.record.scope.nodes, 4, "computed over the graph it ran over, not an empty one");
        assert.strictEqual(target.session.results.get("links")?.node("b")?.value, 2);
        assert.deepStrictEqual(run?.stale, staleBefore, "as stale as it was before the save");
        assert.strictEqual(run?.record.scope.digest, before?.scope.digest);
        assert.deepStrictEqual([...target.session.visibility.nodes], ["b"], "the filter shows what it showed");

        session.dispose();
        target.session.dispose();
    });

    it("computes a reopened run over the selection it was made under, then restores the saved selection", async () => {
        const { harness } = withDegree();
        const { session } = harness;
        await session.data.addNodes([{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }]);
        await session.data.addEdges([{ src: "a", dst: "b" }]);
        await session.selection.apply({ nodes: ["a", "b"] });
        await session.runs.start("degree", undefined, { as: "picked", style: false, scope: "selection" });
        await session.selection.apply({ nodes: ["c"] });
        const before = session.runs.get("picked")?.record;
        const staleBefore = session.runs.get("picked")?.stale;
        assert.strictEqual(before?.scope.nodes, 2);
        const { text } = await session.project.save();

        const { harness: target } = withDegree();
        assert.deepStrictEqual((await target.session.project.open(text)).problems, []);
        const run = target.session.runs.get("picked");
        assert.strictEqual(run?.record.scope.nodes, 2, "computed over the two nodes it was made under");
        assert.strictEqual(run?.record.scope.digest, before?.scope.digest);
        assert.deepStrictEqual(run?.stale, staleBefore, "as stale as it was before the save");
        assert.deepStrictEqual([...target.session.selection.nodes], ["c"], "the saved selection is back");

        session.dispose();
        target.session.dispose();
    });

    it("gives a reopened run the record it was saved with, summary included", async () => {
        const source = await busySession();
        const before = source.session.runs.get("links")?.record;
        assert.isDefined(before?.summary?.measured, "the run has a count");
        const { text } = await source.session.project.save();

        const { harness: target } = withDegree();
        await target.session.project.open(text);
        const after = target.session.runs.get("links")?.record;
        // Caveats and duration are the record's own, saved from it; the counts come back as they were.
        assert.strictEqual(after?.summary?.measured, before?.summary?.measured);
        assert.strictEqual(after?.summary?.count, before?.summary?.count);
        assert.deepStrictEqual(after?.summary?.groups, before?.summary?.groups);

        source.session.dispose();
        target.session.dispose();
    });

    it("keeps the name the reader gave a run, and opens a file whose runs carry none (#829)", async () => {
        const source = await busySession();
        await source.session.runs.rename("links", "My links");
        const { text } = await source.session.project.save();
        const saved = JSON.parse(text) as { members: { kind: string; runs?: { name?: string }[] }[] };
        const runs = saved.members.find((member) => member.kind === "graphty-results")?.runs;
        assert.strictEqual(runs?.[0].name, "My links");

        const { harness: target } = withDegree();
        await target.session.project.open(text);
        assert.strictEqual(target.session.runs.get("links")?.record.name, "My links");

        // A file written before runs carried a name: the run opens unnamed.
        delete runs?.[0].name;
        const { harness: older } = withDegree();
        const report = await older.session.project.open(JSON.stringify(saved));
        assert.deepStrictEqual(report.problems, []);
        assert.isNull(older.session.runs.get("links")?.record.name);
        assert.strictEqual(older.session.results.get("links")?.node("b")?.value, 2);

        source.session.dispose();
        target.session.dispose();
        older.session.dispose();
    });

    it("carries edge results and the edge selection over to the edge ids of the session it opens in", async () => {
        const source = await busySession();
        const [, middle] = source.session.data.edges();
        await source.session.selection.apply({ edges: [middle.id] });
        const { text } = await source.session.project.save();

        // A session that has already numbered edges of its own numbers the opened ones afresh.
        const { harness } = withDegree();
        const { session } = harness;
        await session.data.addNodes([{ id: "x" }, { id: "y" }]);
        await session.data.addEdges([
            { src: "x", dst: "y" },
            { src: "y", dst: "x" },
        ]);

        const report = await session.project.open(text, { discard: true });
        assert.deepStrictEqual(report.problems, []);

        const result = session.results.get("links");
        for (const edge of session.data.edges()) {
            assert.strictEqual(result?.edge(edge.id)?.from, edge.source, "each edge keeps its own value");
        }

        const [selected] = session.selection.edges;
        assert.strictEqual(session.data.edge(selected)?.source, "b", "the selected edge is still b to c");
        source.session.dispose();
        session.dispose();
    });

    it("reopens in the session that saved it: a set-scoped run, the filter and a layer follow the set's new id", async () => {
        const { harness } = withDegree();
        const { session } = harness;
        await session.data.addNodes([{ id: "a" }, { id: "b" }, { id: "c" }]);
        const core = session.sets.create({ kind: "fixed", nodes: ["a", "b"], reading: "induced" }, { name: "Core" });
        await session.runs.start("degree", undefined, { as: "in_core", style: false, scope: { set: core } });
        await session.visibility.set({ kind: "member", of: { set: core } });
        await session.styles.add({
            name: "Core in red",
            target: "node",
            selector: { match: "member", of: { set: core } },
            set: { "node.color": "#ff0000" },
        });
        const { text } = await session.project.save();

        // The session has issued the set's id already, so the reopened set is minted another.
        const report = await session.project.open(text);
        assert.deepStrictEqual(report.problems, []);
        const [reopened] = session.sets.list();
        assert.notStrictEqual(reopened.id, core);
        assert.deepStrictEqual(
            session.runs.list().map((run) => run.id),
            ["in_core"],
        );
        assert.deepStrictEqual(session.visibility.filter, { kind: "member", of: { set: reopened.id } });
        const layer = session.styles.list().find((held) => held.name === "Core in red");
        assert.deepStrictEqual(layer?.selector, { match: "member", of: { set: reopened.id } });
        session.dispose();
    });

    it("binds a saved layer to a run whose fields name it by the placeholder", async () => {
        const harness = await busySession();
        const report = await harness.session.styles.applyTemplate(harness.session.styles.toDocument());
        assert.deepStrictEqual(report.unbound, [], "results.links.value is answered by the run links");
        const [block] = harness.session.styles.legend().filter((entry) => entry.runId === "links");
        assert.strictEqual(block.field?.result?.algorithm, "degree", "the legend names the run field by its algorithm");
        harness.session.dispose();
    });

    it("opens a project with a fresh history whose baseline is the opened state", async () => {
        const source = await busySession();
        const { text } = await source.session.project.save();
        const { harness } = withDegree();
        const { session } = harness;
        await session.data.addNodes([{ id: "z" }]);

        await session.project.open(text, { discard: true });
        assert.strictEqual(session.data.nodes().length, 4);
        assert.deepStrictEqual(session.history.steps, []);
        assert.isFalse(session.canUndo);

        source.session.dispose();
        session.dispose();
    });

    it("refuses to open a project over unsaved changes unless told to discard them", async () => {
        const source = await busySession();
        const { text } = await source.session.project.save();
        const { harness } = withDegree();
        const { session } = harness;
        await session.data.addNodes([{ id: "kept" }]);

        assert.strictEqual(await refusal(session, text), "E_UNSAVED_CHANGES");
        assert.deepStrictEqual(
            session.data.nodes().map((node) => node.id),
            ["kept"],
        );
        assert.isNull(await refusal(session, text, { discard: true }));
        source.session.dispose();
        session.dispose();
    });

    it("is dirty after a change, clean after a save, and clean again when undo returns to the save", async () => {
        const { harness } = withDegree();
        const { session } = harness;
        const heard: { name: string | null; dirty: boolean }[] = [];
        session.on("project:status", (change) => heard.push(change));

        assert.isFalse(session.project.dirty);
        await session.data.addNodes([{ id: "a" }]);
        assert.isTrue(session.project.dirty);
        await session.project.save();
        assert.isFalse(session.project.dirty);

        await session.data.addNodes([{ id: "b" }]);
        assert.isTrue(session.project.dirty);
        await session.undo();
        assert.isFalse(session.project.dirty, "undo back to the saved step");

        await session.selection.apply({ nodes: ["a"] });
        assert.isFalse(session.project.dirty, "the selection is not project state");

        await session.project.rename("Renamed");
        assert.strictEqual(session.project.name, "Renamed");
        assert.isTrue(session.project.dirty);
        await session.undo();
        assert.isNull(session.project.name, "a rename is one undoable step");

        assert.deepStrictEqual(heard, [
            { name: null, dirty: true },
            { name: null, dirty: false },
            { name: null, dirty: true },
            { name: null, dirty: false },
            { name: "Renamed", dirty: true },
            { name: null, dirty: false },
        ]);
        session.dispose();
    });

    it("with markSaved false, stays dirty until the caller marks the file written", async () => {
        const { harness } = withDegree();
        const { session } = harness;
        await session.data.addNodes([{ id: "a" }]);

        const failed = await session.project.save({ markSaved: false });
        assert.isTrue(session.project.dirty, "a write that never happened leaves it dirty");

        const saved = await session.project.save({ markSaved: false });
        session.project.markSaved(saved);
        assert.isFalse(session.project.dirty);
        session.project.markSaved(failed);
        assert.isFalse(session.project.dirty, "an older save marked late changes nothing");

        await session.data.addNodes([{ id: "b" }]);
        const late = await session.project.save({ markSaved: false });
        await session.data.addNodes([{ id: "c" }]);
        session.project.markSaved(late);
        assert.isTrue(session.project.dirty, "an edit made while the file was written stays unsaved");
        await session.undo();
        assert.isFalse(session.project.dirty, "undo returns to the marked save");
        session.dispose();
    });

    describe("the first import into a new session", () => {
        const GML = "graph [\n node [ id 1 ]\n node [ id 2 ]\n edge [ source 1 target 2 ]\n]";
        const load = (session: Harness["session"]): Promise<void> =>
            session.data.import({ type: "gml", config: { data: GML } });

        it("is the baseline: the project is not dirty, and undoing it makes it dirty", async () => {
            const { session } = withDegree().harness;
            await load(session);
            assert.strictEqual(session.data.nodes().length, 2);
            assert.isFalse(session.project.dirty);
            await session.undo();
            assert.isTrue(session.project.dirty, "undoing past the baseline");
            await session.redo();
            assert.isFalse(session.project.dirty);
            session.dispose();
        });

        it("is the baseline inside a transaction that also sets up the load", async () => {
            const { session } = withDegree().harness;
            await session.transaction("Load the sample", async (tx) => {
                await tx.data.import({ type: "gml", config: { data: GML } });
                await tx.styles.add({
                    name: "Orange",
                    target: "node",
                    selector: { match: "everything" },
                    set: { "node.color": "#ff9900" },
                });
            });
            assert.isFalse(session.project.dirty);
            await session.styles.add({
                name: "Later",
                target: "node",
                selector: { match: "everything" },
                set: { "node.color": "#0099ff" },
            });
            assert.isTrue(session.project.dirty, "a change after the load");
            session.dispose();
        });

        it("is the only one: a second import makes the project dirty", async () => {
            const { session } = withDegree().harness;
            await load(session);
            await load(session);
            assert.isTrue(session.project.dirty);
            session.dispose();
        });

        it("is not one after a save or an open", async () => {
            const saved = withDegree().harness.session;
            await saved.project.save();
            await load(saved);
            assert.isTrue(saved.project.dirty, "after a save");

            const source = await busySession();
            const { text } = await source.session.project.save();
            const opened = withDegree().harness.session;
            await opened.project.open(text);
            await load(opened);
            assert.isTrue(opened.project.dirty, "after an open");
            for (const each of [saved, source.session, opened]) {
                each.dispose();
            }
        });

        it("is not one after another change", async () => {
            const { session } = withDegree().harness;
            await session.data.addNodes([{ id: "a" }]);
            await session.undo();
            await load(session);
            assert.isTrue(session.project.dirty);
            session.dispose();
        });

        it("is one again after a change and a cleared history, until a save", async () => {
            const { session } = withDegree().harness;
            await session.config.set({ name: "Set up first" });
            session.history.clear();
            assert.isFalse(session.project.dirty, "what a cleared new session holds is not unsaved");
            await load(session);
            assert.isFalse(session.project.dirty, "the import is the baseline");
            await session.undo();
            assert.isTrue(session.project.dirty, "undoing past the baseline");

            const saved = withDegree().harness.session;
            await saved.project.save();
            await saved.config.set({ name: "Changed" });
            saved.history.clear();
            await load(saved);
            assert.isTrue(saved.project.dirty, "a saved session never starts again");

            const kept = withDegree().harness.session;
            await kept.project.save({ markSaved: false });
            await load(kept);
            assert.isFalse(kept.project.dirty, "a save never marked written is not a save");
            for (const each of [session, saved, kept]) {
                each.dispose();
            }
        });
    });

    it("ignores a save marked after a project was opened over it", async () => {
        const source = await busySession();
        const { text } = await source.session.project.save();
        const { harness } = withDegree();
        const { session } = harness;
        await session.data.addNodes([{ id: "z" }]);
        const stale = await session.project.save({ markSaved: false });
        await session.project.open(text, { discard: true });
        await session.data.addNodes([{ id: "y" }]);
        session.project.markSaved(stale);
        assert.isTrue(session.project.dirty);
        source.session.dispose();
        session.dispose();
    });

    it("lists a run still computing as left out", async () => {
        const { harness } = withDegree();
        const { session } = harness;
        await session.data.addNodes([{ id: "a" }]);
        const pending = session.runs.start("degree", undefined, { as: "later", style: false });
        const { report } = await session.project.save();
        assert.deepStrictEqual(report.leftOut, [{ code: "W_RUN_PENDING", params: { slice: "runs", id: "later" } }]);
        await pending;
        session.dispose();
    });

    it("leaves out the members the caller names", async () => {
        const harness = await busySession();
        const { report } = await harness.session.project.save({ leaveOut: ["graphty-notes", "graphty-view-state"] });
        assert.notInclude(report.written, "graphty-notes");
        assert.notInclude(report.written, "graphty-view-state");
        harness.session.dispose();
    });

    it("reports what did not come back: an unknown member kind, an algorithm this session lacks; reruns over edited data", async () => {
        const source = await busySession();
        const file = JSON.parse((await source.session.project.save()).text) as {
            members: { kind: string; version: number; graph?: { links: unknown[] }; runs?: { algorithm: string }[] }[];
        };
        file.members.push({ kind: "org.example.bookmarks", version: 1 });
        // A hand edit: one more link. The run is computed again over it, so nothing is left out.
        file.members[0].graph?.links.push({ source: "a", target: "d" });

        const { harness, calls } = withDegree();
        const report = await harness.session.project.open(JSON.stringify(file));
        assert.deepStrictEqual(report.problems, [
            { code: "W_UNKNOWN_KIND", params: { index: 7, kind: "org.example.bookmarks" } },
        ]);
        // The run is computed again over the edited data, so it comes back whole.
        assert.strictEqual(calls(), 1, "the run is computed again");
        const result = harness.session.results.get("links");
        assert.strictEqual(result?.node("d")?.value, Number.POSITIVE_INFINITY);
        assert.strictEqual(result?.node("a")?.value, 2, "computed over the edited data: a gained a link");
        assert.strictEqual(result?.edge(harness.session.data.edges()[0].id)?.from, "a", "edge values are there");

        const results = file.members.find((member) => member.kind === "graphty-results");
        results!.runs![0].algorithm = "not-installed";
        const { harness: other } = withDegree();
        const missing = await other.session.project.open(JSON.stringify(file));
        assert.deepInclude(missing.problems, { code: "E_UNKNOWN_ALGORITHM", params: { slice: "runs", id: "links" } });
        source.session.dispose();
        harness.session.dispose();
        other.session.dispose();
    });

    it("gives back a layer as it was left, on or off, though its binding reads nothing (#10843)", async () => {
        const source = makeSession();
        await source.session.data.addNodes([
            { id: "a", name: "Valjean" },
            { id: "b", name: "Javert" },
        ]);
        await source.session.data.addEdges([{ src: "a", dst: "b" }]);
        // Only an encoding, so the layer reads nothing at all: one that also sets values on every
        // element still paints them and is not reported unbound (#11011).
        const layer = {
            target: "node",
            selector: { match: "everything" },
            encode: { "node.size": { by: "data.weight" } },
        } as const;
        await source.session.styles.add({ name: "Busy", ...layer });
        await source.session.styles.add({ name: "Quiet", ...layer, enabled: false });
        const { text } = await source.session.project.save();

        const target = makeSession();
        const report = await target.session.project.open(text);
        assert.deepStrictEqual(
            target.session.styles
                .list()
                .filter((each) => each.name === "Busy" || each.name === "Quiet")
                .map((each) => [each.name, each.enabled]),
            [
                ["Busy", true],
                ["Quiet", false],
            ],
            "nothing the reader did turned Busy off",
        );
        // That it reads nothing is still reported.
        assert.isTrue(report.problems.some((problem) => problem.code === "E_UNKNOWN_ATTRIBUTE"));

        // A saved view's layers come back as they were left, too.
        await target.session.views.save([
            {
                name: "Kept",
                camera: { position: { x: 0, y: 0, z: 10 }, target: { x: 0, y: 0, z: 0 } },
                include: ["layers"],
            },
        ]);
        await target.session.styles.update(target.session.styles.list().find((each) => each.name === "Busy")!.id, {
            enabled: false,
        });
        await target.session.views.open("Kept");
        assert.isTrue(target.session.styles.list().find((each) => each.name === "Busy")?.enabled);
        source.session.dispose();
        target.session.dispose();
    });

    it("adds a bare style document as one undoable step", async () => {
        const harness = await busySession();
        const { session } = harness;
        const before = session.styles.list().length;
        const style = {
            kind: "graphty-style",
            version: 1,
            layers: [
                {
                    name: "Routers big",
                    selector: { match: "expression", where: 'data.type == `"router"`' },
                    set: { "node.size": 3 },
                },
            ],
        };
        const report = await session.project.open(JSON.stringify(style));
        assert.strictEqual(report.opened, "document");
        assert.deepStrictEqual(report.restored, ["styles"]);
        assert.strictEqual(session.styles.list().length, before + 1);
        await session.undo();
        assert.strictEqual(session.styles.list().length, before);
        session.dispose();
    });

    it("a document opened with history start is where the history starts, not a step", async () => {
        const harness = await busySession();
        const { session } = harness;
        assert.isTrue(session.canUndo, "steps from before the open");
        const style = {
            kind: "graphty-style",
            version: 1,
            layers: [{ name: "Big", selector: { match: "everything" }, set: { "node.size": 3 } }],
        };
        const report = await session.project.open(JSON.stringify(style), { history: "start" });

        assert.deepStrictEqual(report.restored, ["styles"]);
        assert.lengthOf(session.history.steps, 0);
        assert.isFalse(session.project.dirty);
        session.dispose();
    });

    it("work the reader starts while a project opens stays a step of its own", async () => {
        const source = await busySession();
        const saved = await source.session.project.save();
        source.session.dispose();
        const { harness } = withDegree();
        const { session } = harness;

        // The reader's edit is dispatched the moment the open is pending work.
        let styled: PromiseLike<unknown> | undefined;
        const off = session.on("history:changed", () => {
            if (session.history.pending.some((each) => each.fact.code === "project.open")) {
                off();
                styled = session.styles.add({
                    name: "during",
                    target: "node",
                    selector: { match: "everything" },
                    set: { "node.color": "#ff0000" },
                });
            }
        });
        await session.project.open(saved.text, { discard: true });
        await styled;

        assert.lengthOf(session.history.steps, 1, "the reader's edit is theirs to undo");
        assert.isTrue(session.project.dirty, "and it is an unsaved change");
        session.dispose();
    });

    it("adds a bare notes document beside what the session holds (#913)", async () => {
        const source = await busySession();
        const notes = source.session.notes.toDocument();
        source.session.dispose();
        const { harness } = withDegree();
        const { session } = harness;
        await session.data.addNodes([{ id: "b" }]);

        const report = await session.project.open(JSON.stringify(notes));

        assert.strictEqual(report.opened, "document");
        assert.deepStrictEqual(report.restored, ["notes"]);
        assert.include(
            session.notes.list().map((note) => note.text),
            "b is the router",
        );
        assert.deepStrictEqual(
            session.data.nodes().map((node) => node.id),
            ["b"],
            "the graph is left as it was",
        );
        session.dispose();
    });

    it("reads a data file into a load draft, the one intake verb (#913)", async () => {
        const { harness } = withDegree();
        const { session } = harness;
        await session.data.addNodes([{ id: "kept" }]);
        const csv = new File(["source,target\na,b\nb,c\n"], "ties.csv");

        const report = await session.project.open(csv);

        assert.strictEqual(report.opened, "graph");
        assert.strictEqual(report.draft?.type, "csv");
        assert.deepStrictEqual(report.restored, []);
        assert.deepStrictEqual(
            session.data.nodes().map((node) => node.id),
            ["kept"],
            "nothing loads until the draft does",
        );
        await report.draft?.load();
        assert.strictEqual(session.data.statistics().edgeCount, 2);

        const gml = await session.project.open("graph [ node [ id 1 ] node [ id 2 ] edge [ source 1 target 2 ] ]", {
            fileName: "ring.gml",
        });
        assert.strictEqual(gml.opened, "graph");
        assert.strictEqual(gml.draft?.type, "gml");
        const json = await session.project.open('{ "nodes": [{ "id": "x" }], "edges": [] }');
        assert.strictEqual(json.opened, "graph", "JSON that is not a graphty document is data");
        session.dispose();
    });

    it("refuses what it cannot read and leaves the session as it was", async () => {
        const { harness } = withDegree();
        const { session } = harness;
        await session.data.addNodes([{ id: "kept" }]);

        assert.strictEqual(await refusal(session, "{ not json"), "E_PARSE_FAILED");
        assert.strictEqual(await refusal(session, "<not a graph>"), "E_UNKNOWN_FORMAT");
        assert.strictEqual(
            // A version no reader takes.
            await refusal(session, '{ "kind": "graphty-document", "version": 99, "members": [] }'),
            "E_UNSUPPORTED_VERSION",
        );
        assert.strictEqual(await refusal(session, '{ "kind": "graphty-document", "version": 1 }'), "E_BAD_DOCUMENT");
        assert.strictEqual(
            await refusal(
                session,
                '{ "kind": "graphty-document", "version": 1, "members": [], "x": { "__proto__": {} } }',
            ),
            "E_BAD_DOCUMENT",
        );
        assert.strictEqual(
            await refusal(
                session,
                '{ "kind": "graphty-document", "version": 1, "requires": ["org.example.x"], "members": [] }',
            ),
            "E_UNSUPPORTED",
        );
        assert.strictEqual(
            await refusal(session, '{ "kind": "graphty-document", "version": 1, "members": [] }', {
                limits: { fileBytes: 10 },
            }),
            "E_TOO_LARGE",
        );
        assert.deepStrictEqual(
            session.data.nodes().map((node) => node.id),
            ["kept"],
        );
        session.dispose();
    });
});
