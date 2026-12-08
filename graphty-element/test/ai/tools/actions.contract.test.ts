/**
 * @file Every action of every generated tool, run through the scripted engine on a real session:
 * a reference call that succeeds, and what it leaves behind. A write adds exactly one undo step,
 * and one undo restores what the project saves; a read or an exempt action (the camera, the
 * selection) adds none and changes nothing saved. A table row per action, and a test that fails
 * when an action has no row, so a new action is contract-tested the day it is generated.
 */

import { fromEdgeArrays } from "@graphty/graph-format";
import { defineSource, registerSource, registry } from "@graphty/graph-io";
import { afterAll, afterEach, assert, describe, it, vi } from "vitest";

import { createGraphSession, type GraphSession } from "../../../session";
import { buildToolset, isAssistantTool } from "../../../src/ai/tools/toolset";
import type { Reach } from "../../../src/ai/tools/types";
import { Algorithm } from "../../../src/algorithms/Algorithm";
import { clearRegisteredAlgorithmsForTesting } from "../../../src/catalog/registry";
import { setDefaultFeatures } from "../../../src/features/resolve";
import { loadRecordedSeed } from "../../../stories/fixtures/expand/source";
import { assistantSession, digest, ScriptedAssistant } from "../../helpers/assistant";
import { ReachRecorder } from "./reach-recorder";

// A generated background is decoded and scaled by the browser, which this project has not got:
// here it passes through unchanged (test/browser/ai/generate-background.test.ts decodes it).
vi.mock("../../../src/session/backgroundImage", async (original) => ({
    ...(await original<typeof import("../../../src/session/backgroundImage")>()),
    prepareBackgroundImage: () =>
        Promise.resolve({ ok: true, data: "data:image/png;base64,iVBORw0KGgo=", width: 1, height: 1, scaled: false }),
}));

// Every action runs, so the experiments that gate some of them are on: network sources
// (network-data) and a file's own styles (file-styles).
setDefaultFeatures(["network-data", "file-styles"]);

/** A stand-in renderer: the camera, captures and XR answer as a renderer would. */
const RENDERER = {
    applyCameraView: () => Promise.resolve(),
    getCameraState: () => ({ position: { x: 0, y: 0, z: 10 }, target: { x: 0, y: 0, z: 0 } }),
    captureScreenshot: () =>
        Promise.resolve({ blob: new Blob(["png"]), metadata: { width: 10, height: 10, format: "png", byteSize: 3 } }),
    captureAnimation: () =>
        Promise.resolve({
            blob: new Blob(["webm"]),
            metadata: { width: 10, height: 10, format: "webm", duration: 1000 },
        }),
    cancelAnimationCapture: () => false,
    playTour: () => Promise.resolve({ reason: "finished" }),
    stopAnimationCapture: () => false,
    isVRSupported: () => Promise.resolve(false),
    isARSupported: () => Promise.resolve(false),
    exportGraph: () => Promise.resolve({ text: () => Promise.resolve("<graphml/>"), losses: [] }),
};

/** A renderer whose layout behavior fetches a node's neighbors: node "a" is joined to a new "x". */
const EXPANDING = {
    ...RENDERER,
    getNode: (id: string) => ({ id }),
    fetchEdges: () => new Set([{ source: "a", target: "x" }]),
    fetchNodes: (ids: Set<string>) => new Set([...ids].map((id) => ({ id }))),
};

/** One reference call. */
interface Row {
    readonly args: Record<string, unknown> | ((session: GraphSession) => Record<string, unknown>);
    /** The renderer behind the session; the stand-in when absent. */
    readonly graph?: object;
    /** The session to call on; the small graph when absent. */
    readonly session?: () => Promise<GraphSession>;
    /** The code the model reads; `AI_OK` (or the session's own success code) when absent. */
    readonly code?: string;
    /** The gate: off for a row whose small graph trips its share of nodes. */
    readonly gate?: false;
    /** State the call acts on, made before the message. */
    readonly setup?: (session: GraphSession) => unknown;
    /** The provider makes pictures: its image model answers with a picture. */
    readonly image?: true;
    /** Calls the assistant makes in a message of its own first: a step of its own to undo. */
    readonly prior?: readonly { readonly tool: string; readonly args: Record<string, unknown> }[];
}

/** What each action's reference calls touched, by `tool.action`: what its reach claims are checked against. */
const TOUCHED = new Map<string, Set<string>>();

/**
 * The reference tests that fill `TOUCHED`, and those that finished: the reach check reads `TOUCHED`
 * only when every one of them ran and passed, so a filtered run or an earlier failure is reported as
 * that, never as a list of unverified claims.
 */
const REFERENCE = { expected: new Set<string>(), kept: new Set<string>() };

/**
 * An assistant over a session that records what each action touches into `TOUCHED`.
 * @param session - The session.
 * @param options - The assistant's options.
 * @returns The assistant and its recorder.
 */
function recordingAssistant(
    session: GraphSession,
    options: ConstructorParameters<typeof ScriptedAssistant>[1] = {},
): { assistant: ScriptedAssistant; recorder: ReachRecorder } {
    const recorder = new ReachRecorder();
    const assistant = new ScriptedAssistant(recorder.session(session), {
        ...options,
        graph: recorder.renderer(options.graph ?? RENDERER),
    });
    recorder.watch(assistant.registry.getAll().filter(isAssistantTool));
    return { assistant, recorder };
}

/**
 * File what a recorder saw under each action.
 * @param recorder - The recorder.
 * @param test - The reference test's name.
 */
function keep(recorder: ReachRecorder, test: string): void {
    REFERENCE.kept.add(test);
    for (const [action, touched] of recorder.touched) {
        const own = TOUCHED.get(action) ?? new Set<string>();
        for (const item of touched) {
            own.add(item);
        }

        TOUCHED.set(action, own);
    }
}

/** A session holding a node a network source loaded. */
const seededSession = async (): Promise<GraphSession> => {
    const session = await assistantSession();
    await loadRecordedSeed(session);
    return session;
};
/** A run of degree, for the actions that read one. */
/** One triangle as an ASCII STL, for a model to give settings to. */
const ONE_TRIANGLE_STL =
    "solid t\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid t\n";

const withRun = async (session: GraphSession): Promise<unknown> => session.runs.start("degree");
/** A set, for the sets actions. */
const withSet = (session: GraphSession): Promise<unknown> =>
    Promise.resolve(session.sets.create({ kind: "fixed", nodes: ["a", "b"], reading: "induced" }, { name: "pair" }));
/** A note, for the notes actions. */
const withNote = (session: GraphSession): Promise<unknown> =>
    Promise.resolve(session.notes.add({ text: "first", targets: [{ node: "a" }] }));

/** A shader for the shaders actions. */
const TINT = `/* graphty-shader 1
{ "id": "user/tint", "name": "Tint", "place": "paint", "params": [{ "name": "amount", "type": "number", "default": 0.5, "min": 0, "max": 1 }] }
*/
vec4 shade(NodeInput n) {
    return vec4(n.color.rgb * amount, n.color.a);
}
`;
/** That shader, in the project. */
const withShader = (session: GraphSession): Promise<unknown> => session.shaders.add(TINT);
/** A designated time field and a window on it, for the time actions. */
const withTime = async (session: GraphSession): Promise<void> => {
    await session.data.updateNodes(["a", "b", "c", "d"].map((id, at) => ({ id, values: { year: 2000 + at } })));
    await session.time.setField({ nodes: { start: "year" } });
    await session.time.ready;
    await session.time.window({ step: "year" });
};
/** A session for the time actions. */
const timeSession = (): Promise<GraphSession> => assistantSession();
/** A condition to change. */
const withCondition = (session: GraphSession): Promise<unknown> =>
    Promise.resolve(
        session.visibility.addCondition({
            id: "c1",
            effect: "keep",
            rule: { kind: "expression", where: "data.load > `0.5`" },
        }),
    );
/** A column with padded values, which the session lists as an issue. */
const withIssue = (session: GraphSession): Promise<unknown> =>
    session.data.updateNodes([{ id: "a", values: { padded: " x " } }]);
/** A load of its own, for the sources actions. */
const withLoad = (session: GraphSession): Promise<unknown> =>
    session.data.import({ type: "csv", config: { data: "source,target\nx,y" } }, { mode: "merge" });
/** A network source of one sample, read with no request. */
const withSample = (): void => {
    if (!registry.hasSource("contract-source")) {
        registerSource(
            defineSource({
                id: "contract-source",
                descriptor: {
                    plainName: "Contract source",
                    params: [],
                    examples: [{ id: "contract-sample", plainName: "Contract sample", params: {} }],
                },
                async *records() {
                    await Promise.resolve();
                    yield { nodes: [{ id: "sampled" }], next: null };
                },
            }),
        );
    }
};

/**
 * Answers every download with a two-node dataset file, until the test ends. It is sent unzipped,
 * as a server using `Content-Encoding: gzip` delivers it: a made-up gzip file would fail the
 * dataset's published checksum.
 */
function answerDownloads(): void {
    const bytes = fromEdgeArrays({
        directed: false,
        nodeCount: 2,
        src: new Uint32Array([0]),
        dst: new Uint32Array([1]),
        ids: ["d1", "d2"],
    }).toBytes();
    vi.stubGlobal("fetch", () => Promise.resolve(new Response(bytes.slice())));
}

/** A reference call for every action, by `tool.action`. */
const ROWS: Record<string, Row> = {
    "catalog.search": { args: { action: "search", text: "communities" } },
    "catalog.describe": { args: { action: "describe", kind: "algorithm", name: "pagerank" } },
    "query.overview": { args: { action: "overview" } },
    "query.nodes": { args: { action: "nodes", where: "data.type == 'server'", fields: ["id", "label"] } },
    "query.edges": { args: { action: "edges", node: "a" } },
    "query.node": { args: { action: "node", ids: ["Alpha"] } },
    "query.neighbors": { args: { action: "neighbors", ids: ["c"], hops: 2 } },
    "query.find": { args: { action: "find", text: "Del" } },
    "query.attributes": { args: { action: "attributes" } },
    "query.histogram": { args: { action: "histogram", column: "team" } },
    "query.statistics": { args: { action: "statistics" } },
    "query.distances": { args: { action: "distances" } },
    "query.count": { args: { action: "count", where: "data.load > `0.5`" } },
    "select.set": { args: { action: "set", where: "data.type == 'server'" } },
    "select.add": { args: { action: "add", ids: ["b"] } },
    "select.remove": { args: { action: "remove", ids: ["a"] }, setup: (s) => s.selection.apply({ ids: ["a", "b"] }) },
    "select.clear": { args: { action: "clear" } },
    "select.neighborhood": { args: { action: "neighborhood", ids: ["a"], hops: 1 } },
    "select.save_as_set": {
        args: { action: "save_as_set", name: "picked" },
        setup: (s) => s.selection.apply({ ids: ["a"] }),
    },
    "run_algorithm.run": { args: { name: "degree" } },
    "results.list": { args: { action: "list" }, setup: withRun },
    "results.summary": { args: { action: "summary", run: "degree" }, setup: withRun },
    "results.top": { args: { action: "top", run: "degree", k: 2 }, setup: withRun },
    "results.histogram": { args: { action: "histogram", run: "degree" }, setup: withRun },
    "results.page": { args: { action: "page", run: "degree", limit: 2 }, setup: withRun },
    "results.rerun": { args: { action: "rerun", run: "degree" }, setup: withRun },
    "results.cancel": { args: { action: "cancel", run: "degree" }, setup: withRun, code: "AI_CONFIRM_REQUIRED" },
    "results.remove": { args: { action: "remove", run: "degree" }, setup: withRun },
    "results.move": {
        args: { action: "move", run: "moved" },
        setup: async (s) => {
            await s.runs.start("degree", {}, { as: "moved" });
            await s.styles.encode({ run: "moved", field: "value", channel: "node.size" });
            await s.styles.add({
                name: "top",
                target: "node",
                selector: { match: "everything" },
                set: { "node.color": "#000000" },
            });
        },
    },
    "style.add": {
        args: { action: "add", where: "data.team == 'red'", values: { "node.color": "red" } },
        code: "style.add-layer",
    },
    "style.update": {
        args: { action: "update", layer: "mine", values: { "node.color": "blue" } },
        setup: (s) =>
            s.styles.add({
                name: "mine",
                target: "node",
                selector: { match: "everything" },
                set: { "node.color": "red" },
            }),
    },
    "style.get": {
        args: { action: "get", layer: "mine" },
        setup: (s) =>
            s.styles.add({
                name: "mine",
                target: "node",
                selector: { match: "everything" },
                set: { "node.color": "red" },
            }),
    },
    "style.remove": {
        args: { action: "remove", layer: "mine" },
        setup: (s) =>
            s.styles.add({
                name: "mine",
                target: "node",
                selector: { match: "everything" },
                set: { "node.color": "red" },
            }),
    },
    "style.move": {
        args: { action: "move", layer: "mine", position: "bottom" },
        setup: async (s) => {
            await s.styles.add({
                name: "other",
                target: "node",
                selector: { match: "everything" },
                set: { "node.size": 2 },
            });
            await s.styles.add({
                name: "mine",
                target: "node",
                selector: { match: "everything" },
                set: { "node.color": "red" },
            });
        },
    },
    "style.encode": {
        args: { action: "encode", encode: { channel: "node.color", attribute: "team" } },
        code: "style.encode",
    },
    "style.apply_suggestion": {
        args: { action: "apply_suggestion", run: "degree" },
        setup: async (s) => s.runs.start("degree", {}, { style: false }),
    },
    "style.highlight": {
        args: { action: "highlight", run: "shortest-path" },
        setup: (s) => s.runs.start("shortest-path", { source: "a", target: "e" }),
    },
    "style.hide_value": {
        args: { action: "hide_value", layer: "teams", channel: "node.color", value: "red", hidden: true },
        setup: (s) => s.styles.encode({ column: { kind: "node", name: "team" }, channel: "node.color", name: "teams" }),
    },
    "style.clear_mine": {
        args: { action: "clear_mine" },
        setup: (s) =>
            s.styles.add({
                name: "ai",
                target: "node",
                selector: { match: "everything" },
                set: { "node.color": "red" },
                source: { by: "plugin", name: "graphty-ai" },
            }),
    },
    "style.list": { args: { action: "list" } },
    "style.legend": { args: { action: "legend" } },
    "style.explain": { args: { action: "explain", node: "a" } },
    "filter.show_only": { args: { action: "show_only", where: "data.weight > `0.5`", on: "edge" } },
    "filter.hide": { args: { action: "hide", where: "data.type == 'client'" } },
    "filter.clear": {
        args: { action: "clear" },
        setup: (s) => s.visibility.set({ kind: "expression", where: "data.type == 'server'" }),
    },
    "filter.range": { args: { action: "range", attribute: "load", from: 0.3, to: 1 } },
    "filter.keep_neighbors": { args: { action: "keep_neighbors", ids: ["a"], hops: 1 } },
    "filter.context": { args: { action: "context", enabled: true } },
    "layout.set": { args: { action: "set", name: "circular" } },
    "layout.scope": { args: { action: "scope", where: "data.team == 'red'" } },
    "layout.pin": { args: { action: "pin", ids: ["a"] } },
    "layout.unpin": { args: { action: "unpin", ids: ["a"] }, setup: (s) => s.positions.pin(["a"]) },
    "layout.set_positions": { args: { action: "set_positions", positions: [{ id: "a", x: 1, y: 2 }] } },
    "view.dimension": { args: { action: "dimension", dimension: "2d" } },
    "view.camera": { args: { action: "camera", preset: "topView" }, code: "AI_NOT_AVAILABLE" },
    "view.zoom_to": { args: { action: "zoom_to", where: "data.type == 'server'" } },
    "view.fit": { args: { action: "fit" } },
    "hidden.hide": { args: { action: "hide", ids: ["a"] } },
    "hidden.show": { args: { action: "show", ids: ["a"] }, setup: (s) => s.hidden.add(["a"]) },
    "view.save": { args: { action: "save", name: "overview" } },
    "view.restore": {
        args: { action: "restore", name: "kept" },
        // Brings back what the view keeps; a session that draws nothing has no camera to move.
        setup: (s) => s.views.save([{ name: "kept", camera: { zoom: 2 }, hidden: ["a"] }]),
    },
    "view.remove_saved": {
        args: { action: "remove_saved", name: "kept" },
        setup: (s) => s.views.save([{ name: "kept", camera: { zoom: 2 } }]),
    },
    "view.list_saved": { args: { action: "list_saved" } },
    "view.rename": {
        args: { action: "rename", name: "kept", to: "hub" },
        setup: (s) => s.views.save([{ name: "kept", camera: { zoom: 2 } }]),
    },
    "tour.list": {
        args: { action: "list" },
        setup: (s) => s.tours.save([{ name: "intro", tour: { stops: [{ view: "fitToGraph" }] } }]),
    },
    "tour.save": {
        args: {
            action: "save",
            name: "intro",
            stops: [{ view: "fitToGraph", hold: 500 }, { pause: 250 }],
            easing: "linear",
        },
    },
    "tour.play": {
        args: { action: "play", name: "intro" },
        setup: (s) => s.tours.save([{ name: "intro", tour: { stops: [{ view: "fitToGraph" }] } }]),
    },
    "edit_data.add_nodes": { args: { action: "add_nodes", records: [{ id: "f", type: "client" }] } },
    "edit_data.add_edges": { args: { action: "add_edges", records: [{ source: "Alpha", target: "e" }] } },
    "edit_data.update_nodes": {
        args: { action: "update_nodes", where: "data.team == 'red'", values: { team: "green" } },
    },
    "edit_data.update_edges": {
        args: { action: "update_edges", where: "data.weight > `0.5`", values: { heavy: true } },
    },
    "edit_data.remove_nodes": { args: { action: "remove_nodes", ids: ["e"] }, gate: false },
    "edit_data.remove_edges": { args: { action: "remove_edges", where: "data.weight < `0.25`" } },
    "edit_data.expand": { args: { action: "expand", ids: ["Alpha"] }, graph: EXPANDING },
    "edit_data.delete_all": { args: { action: "delete_all" }, code: "AI_CONFIRM_REQUIRED" },
    "undo.undo": {
        args: { action: "undo" },
        code: "AI_UNDO_NOT_MINE",
        setup: (s) => s.data.updateNodes([{ id: "a", values: { team: "x" } }]),
    },
    "undo.redo": { args: { action: "redo" }, code: "AI_UNDO_NOTHING" },
    "undo.recent": { args: { action: "recent" } },
    "sets.create": { args: { action: "create", where: "data.type == 'server'", name: "Servers" } },
    "sets.create_from": { args: { action: "create_from", ids: ["a", "c"], name: "AC" } },
    "sets.path": {
        args: { action: "path", name: "route" },
        setup: async (s) => {
            await s.selection.apply({ ids: ["a", "c"] });
            await s.selection.apply({ where: "data.weight == `0.5`" }, "add");
        },
    },
    "sets.combine": { args: { action: "combine", op: "union", sets: ["pair", "pair"], name: "both" }, setup: withSet },
    "sets.rename": { args: { action: "rename", set: "pair", name: "couple" }, setup: withSet },
    "sets.redefine": { args: { action: "redefine", set: "pair", where: "data.team == 'blue'" }, setup: withSet },
    "sets.add_members": { args: { action: "add_members", set: "pair", nodes: ["c"] }, setup: withSet },
    "sets.remove_members": { args: { action: "remove_members", set: "pair", nodes: ["b"] }, setup: withSet },
    "sets.remove": { args: { action: "remove", set: "pair" }, setup: withSet },
    "sets.restore": {
        args: { action: "restore", set: "removed" },
        setup: async (s) => {
            const id = s.sets.create({ kind: "fixed", nodes: ["a"], reading: "induced" }, { name: "gone" });
            // Something names it, so its record is kept when it is removed.
            await s.styles.add({
                name: "members",
                target: "node",
                selector: { match: "member", of: { set: id } },
                set: { "node.color": "red" },
            });
            s.sets.remove(id);
            restored.id = id;
        },
    },
    "sets.list": { args: { action: "list" }, setup: withSet },
    "sets.get": { args: { action: "get", set: "pair" }, setup: withSet },
    "sets.containing": { args: { action: "containing", node: "a" }, setup: withSet },
    "sets.offers": { args: { action: "offers", run: "louvain" }, setup: (s) => s.runs.start("louvain") },
    "notes.add": { args: { action: "add", ids: ["a"], text: "checked" } },
    "notes.update": { args: { action: "update", note: "NOTE", text: "second" }, setup: withNote },
    "notes.remove": { args: { action: "remove", note: "NOTE" }, setup: withNote },
    "notes.list": { args: { action: "list" }, setup: withNote },
    "notes.get": { args: { action: "get", note: "NOTE" }, setup: withNote },
    "import_data.import": { args: { action: "import", format: "csv", text: "source,target\nx,y" } },
    "time.status": { session: timeSession, args: { action: "status" }, setup: withTime },
    "time.set_field": { session: timeSession, args: { action: "set_field", column: "load" } },
    "time.settings": {
        session: timeSession,
        args: { action: "settings", mode: "cumulative", outside: "ghost" },
        setup: withTime,
    },
    "time.window": {
        session: timeSession,
        args: { action: "window", from: "2001-01-01", to: "2003-01-01" },
        setup: withTime,
    },
    "time.step": { session: timeSession, args: { action: "step", count: 1 }, setup: withTime },
    "time.seek": { session: timeSession, args: { action: "seek", instant: "end" }, setup: withTime },
    "time.play": { session: timeSession, args: { action: "play", interval: 3_600_000 }, setup: withTime },
    "time.pause": {
        session: timeSession,
        args: { action: "pause" },
        setup: async (s) => {
            await withTime(s);
            s.time.play({ interval: 3_600_000 });
        },
    },
    "conditions.list": { args: { action: "list" }, setup: withCondition },
    "conditions.add": { args: { action: "add", where: "data.load > `0.5`", effect: "exclude" } },
    "conditions.update": { args: { action: "update", id: "c1", enabled: false }, setup: withCondition },
    "conditions.remove": { args: { action: "remove", id: "c1" }, setup: withCondition },
    "conditions.clear": { args: { action: "clear" }, setup: withCondition },
    "conditions.move_step": {
        args: { action: "move_step", id: "c2", index: 0 },
        setup: async (session: GraphSession) => {
            await withCondition(session);
            await session.visibility.addCondition({ id: "c2", effect: "exclude", rule: { kind: "degree", max: 0 } });
        },
    },
    "conditions.set_steps": { args: { action: "set_steps", steps: [{ id: "s1", where: "data.load > `0.5`" }] } },
    "columns.list": { args: { action: "list" } },
    "columns.values": { args: { action: "values", column: "team" } },
    "columns.over_represented": { args: { action: "over_represented", column: "team" } },
    "columns.group_table": {
        args: { action: "group_table", column: "team", summaries: { "data.load": ["mean"] } },
    },
    "columns.collapse_group": { args: { action: "collapse_group", column: "team", group: "red" } },
    "columns.expand_group": {
        args: { action: "expand_group", column: "team", group: "red" },
        setup: async (s) => {
            await s.groups.collapse({ groupBy: "data.team", group: "red" });
        },
    },
    "columns.collapsed_groups": { args: { action: "collapsed_groups" } },
    "columns.preview_type": { args: { action: "preview_type", column: "load", type: "text" } },
    "columns.rename": { args: { action: "rename", column: "team", name: "squad" } },
    "columns.set_type": { args: { action: "set_type", column: "load", type: "text" } },
    "columns.set_role": { args: { action: "set_role", column: "team", role: "label" } },
    "columns.compute": { args: { action: "compute", column: "heavy", expression: "data.load > `0.5`" } },
    "columns.score": { args: { action: "score", column: "weighted", terms: [{ path: "data.load", weight: 2 }] } },
    "columns.hide": { args: { action: "hide", columns: ["team"] } },
    "columns.label_value": { args: { action: "label_value", column: "team", value: "red", label: "Reds" } },
    "sources.list": { args: { action: "list" }, setup: withLoad },
    "sources.of": { args: { action: "of", node: "a" } },
    "sources.remove": {
        args: (s) => ({ action: "remove", key: s.data.sources().at(-1)?.key ?? "none" }),
        setup: withLoad,
        gate: false,
    },
    "sources.generate": { args: { action: "generate", name: "path", params: { n: 3 } } },
    "sources.load_dataset": { args: { action: "load_dataset", name: "karate" }, code: "AI_CONFIRM_REQUIRED" },
    "sources.load_example": {
        args: { action: "load_example", source: "contract-source", id: "contract-sample" },
        setup: withSample,
        code: "AI_CONFIRM_REQUIRED",
    },
    "sources.expand": {
        args: { action: "expand", ids: ["a"] },
        code: "AI_CONFIRM_REQUIRED",
    },
    "sources.collapse": {
        args: { action: "collapse", node: "valjean" },
        session: seededSession,
        setup: (s) => s.data.expand(["valjean"]),
    },
    "issues.list": { args: { action: "list" }, setup: withIssue },
    "issues.fix": {
        args: (s) => ({ action: "fix", id: s.data.issues()[0]?.id ?? "none", fix: "trim" }),
        setup: withIssue,
    },
    "issues.ignore": { args: (s) => ({ action: "ignore", ids: [s.data.issues()[0]?.id ?? "none"] }), setup: withIssue },
    "issues.merge_nodes": { args: { action: "merge_nodes", ids: ["e", "d"], values: { merged: true } } },
    "shaders.list": { args: { action: "list" }, setup: withShader },
    "shaders.get": { args: { action: "get", id: "user/tint" }, setup: withShader },
    "shaders.check": { args: { action: "check", text: TINT } },
    "shaders.add": { args: { action: "add", text: TINT } },
    "shaders.replace": {
        args: { action: "replace", id: "user/tint", text: TINT.replace("* amount", "* amount * 0.5") },
        setup: withShader,
    },
    "shaders.remove": { args: { action: "remove", id: "user/tint" }, setup: withShader },
    "import_data.rename_source": {
        args: { action: "rename_source", name: "Servers" },
        setup: (s) => s.data.import({ type: "csv", config: { data: "source,target\np,q" } }),
    },
    "import_data.last_import": { args: { action: "last_import" } },
    "export_graph.export": { args: { format: "graphml" } },
    "project.settings": { args: { action: "settings", runAlgorithmsOnLoad: true } },
    "project.model_settings": {
        args: { action: "model_settings", model: "asset:tool-model", values: { "node.modelTurn": 90 } },
        setup: (s) =>
            s.assets.add(
                { files: new Map([["tool.stl", new TextEncoder().encode(ONE_TRIANGLE_STL)]]) },
                { name: "asset:tool-model" },
            ),
    },
    "project.generate_background": {
        args: { action: "generate_background", prompt: "a starry night" },
        image: true,
        gate: false,
    },
    "project.rename": { args: { action: "rename", name: "Network" } },
    "project.rename_run": { args: { action: "rename_run", run: "degree", runName: "Hubs" }, setup: withRun },
    "project.declare": { args: { action: "declare", column: "load", measurement: "quantitative" } },
    "project.status": { args: { action: "status" } },
    "capture.screenshot": { args: { action: "screenshot", width: 100, height: 100 } },
    "capture.animation": { args: { action: "animation", seconds: 1 } },
    "capture.cancel": { args: { action: "cancel" } },
    "capture.stop": { args: { action: "stop" } },
    "immersive.enter": { args: { action: "enter", mode: "vr" }, code: "AI_NOT_AVAILABLE" },
    "immersive.exit": { args: { action: "exit" }, code: "AI_NOT_AVAILABLE" },
    "immersive.support": { args: { action: "support" } },
};

/**
 * A row's arguments.
 * @param row - The row.
 * @param session - The session it calls on.
 * @returns The arguments.
 */
function argsOf(row: Row, session: GraphSession): Record<string, unknown> {
    return typeof row.args === "function" ? row.args(session) : row.args;
}

/** The id of the set `sets.restore` brings back, filled in by its setup. */
const restored: { id?: string } = {};

/** Every `tool.action` the generator makes. */
function generatedActions(): { key: string; effect: string }[] {
    return buildToolset(createGraphSession()).tools.flatMap((tool) =>
        tool.definition.actions.map((action) => ({ key: `${tool.name}.${action.name}`, effect: action.effect })),
    );
}

describe("every generated action", () => {
    const actions = generatedActions();

    it("has a reference call in this table", () => {
        const keys = actions.map((action) => action.key).sort();
        assert.deepStrictEqual(Object.keys(ROWS).sort(), keys);
    });

    for (const { key, effect } of actions) {
        const row = ROWS[key] as Row | undefined;
        if (row === undefined) {
            continue;
        }

        const reference = `${key}: ${effect === "write" ? "one undo step that one undo takes back" : "no step, nothing saved changes"}`;
        REFERENCE.expected.add(reference);
        it(reference, async () => {
            const session = await (row.session ?? assistantSession)();
            await row.setup?.(session);
            await session.styles.settled();
            const [tool] = key.split(".");
            const args = { ...argsOf(row, session) };
            if (args.note === "NOTE") {
                args.note = session.notes.list()[0].id;
            }

            if (key === "sets.restore") {
                args.set = restored.id;
            }

            const { assistant, recorder } = recordingAssistant(session, {
                ...(row.gate === false ? { gate: false } : {}),
                ...(row.graph === undefined ? {} : { graph: row.graph }),
            });
            if (row.image === true) {
                assistant.engine.scriptImage(new Blob(["png"], { type: "image/png" }));
            }

            const before = await digest(session);
            const steps = session.history.position;
            const { result } = await assistant.say(`do ${key}`, [{ tool, args }]);
            const [read] = assistant.lastResults();
            const expected = row.code ?? (read.code.startsWith("style.") ? read.code : "AI_OK");
            assert.strictEqual(read.code, expected, JSON.stringify(read));
            const added = session.history.position - steps;
            const succeeded = read.code === "AI_OK" || read.code.startsWith("style.");
            if (effect === "write" && succeeded) {
                assert.strictEqual(added, 1, `${key} adds one step (${JSON.stringify(result)})`);
                await session.undo();
                assert.strictEqual(await digest(session), before, `${key}: one undo restores what a project saves`);
            } else if (effect === "write") {
                assert.strictEqual(added, 0, `${key} refused adds no step`);
                assert.strictEqual(await digest(session), before);
            } else {
                assert.strictEqual(added, 0, `${key} adds no step`);
                assert.strictEqual(await digest(session), before, `${key} changes nothing a project saves`);
            }

            keep(recorder, reference);
        });

        it(`${key}: refuses a field it does not take, running nothing`, async () => {
            const session = await assistantSession();
            const [tool, action] = key.split(".");
            const assistant = new ScriptedAssistant(session, { graph: RENDERER, gate: false });
            const before = await digest(session);
            const steps = session.history.position;
            const args =
                tool === "run_algorithm" || tool === "export_graph"
                    ? { ...argsOf(row, session) }
                    : { ...argsOf(row, session), action };
            await assistant.say(`stray ${key}`, [{ tool, args: { ...args, notAField: "x" } }]);
            const [read] = assistant.lastResults();
            assert.strictEqual(read.code, "AI_ARG_INVALID", JSON.stringify(read));
            assert.strictEqual(read.params.path, "notAField");
            assert.strictEqual(session.history.position, steps);
            assert.strictEqual(await digest(session), before);
        });
    }

    it("refuses an action a tool does not have, naming the ones it has", async () => {
        const session = await assistantSession();
        const assistant = new ScriptedAssistant(session);
        const tools = buildToolset(createGraphSession()).tools.filter((tool) => tool.definition.actions.length > 1);
        for (const tool of tools) {
            await assistant.say(`no such action of ${tool.name}`, [{ tool: tool.name, args: { action: "teleport" } }]);
            const [read] = assistant.lastResults();
            assert.strictEqual(read.code, "AI_UNKNOWN_ACTION", tool.name);
            assert.deepStrictEqual(
                read.params.allowed,
                tool.definition.actions.map((action) => action.name),
            );
        }
    });

    it("reads a channel spelled 'Node Color' or nodesize as the channel it names", async () => {
        const session = await assistantSession();
        const assistant = new ScriptedAssistant(session);
        await assistant.say("paint", [
            {
                tool: "style",
                args: { action: "add", where: "all", values: { "Node Color": "#ff0000", nodesize: 2 } },
            },
        ]);
        const [read] = assistant.lastResults();
        assert.strictEqual(read.code, "style.add-layer", JSON.stringify(read));
        const layer = session.styles.list().at(-1);
        assert.include(JSON.stringify(layer), "#ff0000");
    });

    it("changes its own layer when a second add sets a channel that layer sets on the same elements", async () => {
        const session = await assistantSession();
        const assistant = new ScriptedAssistant(session);
        const servers = "data.type == 'server'";
        await assistant.say("blue and big", [
            {
                tool: "style",
                args: { action: "add", where: servers, values: { "node.color": "#0000ff", "node.size": 2 } },
            },
        ]);
        const first = session.styles.list().at(-1);
        const before = session.styles.list().length;
        await assistant.say("orange instead", [
            { tool: "style", args: { action: "add", where: servers, values: { "node.color": "#ffa500" } } },
        ]);
        const [changed] = assistant.lastResults();
        assert.strictEqual(changed.code, "AI_OK", JSON.stringify(changed));
        assert.deepInclude(changed.params, { layer: first?.id, updated: true });
        const layer = session.styles.get(first?.id ?? "");
        assert.deepInclude(layer?.set, { "node.color": "#ffa500", "node.size": 2 });
        assert.strictEqual(session.styles.list().length, before, "no second layer");
        // Another channel on the same elements, or the same channel elsewhere, is a layer of its own.
        await assistant.say("labels", [
            { tool: "style", args: { action: "add", where: servers, values: { "node.label": "server" } } },
        ]);
        assert.strictEqual(assistant.lastResults()[0].code, "style.add-layer");
        await assistant.say("the others", [
            {
                tool: "style",
                args: { action: "add", where: "data.type != 'server'", values: { "node.color": "#ffa500" } },
            },
        ]);
        assert.strictEqual(assistant.lastResults()[0].code, "style.add-layer");
    });

    it("colors the largest community in one turn: the run, then a style on its biggest group", async () => {
        const session = await assistantSession();
        const assistant = new ScriptedAssistant(session);
        await assistant.say("color the largest community", [
            { tool: "run_algorithm", args: { name: "louvain", style: false } },
            {
                tool: "style",
                // The group field is read whatever field is named: only it holds the group ids.
                args: {
                    action: "add",
                    result: { run: "louvain", field: "community", op: "largest" },
                    values: { "node.color": "#ff0000" },
                },
            },
        ]);
        const [, styled] = assistant.lastResults();
        assert.strictEqual(styled.code, "style.add-layer", JSON.stringify(styled));
        const run = session.runs.list().at(-1);
        const sizes = run?.result?.graph.sizes as { group: unknown; size: number }[];
        assert.strictEqual(styled.params.matched, sizes[0].size);
        assert.include(String(styled.params.rewritten), `== \`${JSON.stringify(sizes[0].group)}\``);
        // "=" is how a model spells "==" for a result target.
        await assistant.say("again with =", [
            {
                tool: "style",
                args: {
                    action: "add",
                    result: { run: "louvain", field: "group", op: "=", value: sizes[0].group },
                    values: { "node.color": "#00ff00" },
                },
            },
        ]);
        assert.strictEqual(assistant.lastResults()[0].code, "AI_OK", JSON.stringify(assistant.lastResults()[0]));
        await assistant.say("a field the run does not have", [
            {
                tool: "style",
                args: {
                    action: "add",
                    result: { run: "louvain", field: "community", op: "==", value: 1 },
                    values: { "node.size": 2 },
                },
            },
        ]);
        const [unknown] = assistant.lastResults();
        assert.strictEqual(unknown.code, "AI_UNKNOWN_COLUMN", JSON.stringify(unknown));
        assert.include(unknown.params.didYouMean as string[], "group");
        await assistant.say("largest of a ranking", [
            { tool: "run_algorithm", args: { name: "degree", style: false } },
            {
                tool: "style",
                args: {
                    action: "add",
                    result: { run: "degree", field: "value", op: "largest" },
                    values: { "node.color": "#0000ff" },
                },
            },
        ]);
        const [, refused] = assistant.lastResults();
        assert.strictEqual(refused.code, "AI_ARG_INVALID", JSON.stringify(refused));
        assert.strictEqual(refused.params.path, "result.op");
    });

    it("saves a keyed following view and a tour with a pause, and lists both back", async () => {
        const session = await assistantSession();
        const assistant = new ScriptedAssistant(session);
        await assistant.say("save", [
            { tool: "view", args: { action: "save", name: "above", preset: "topView", key: "7" } },
            {
                tool: "tour",
                args: { action: "save", name: "walk", stops: [{ view: "above", hold: 100 }, { pause: 400 }] },
            },
        ]);
        assert.deepStrictEqual(
            assistant.lastResults().map((each) => each.code),
            ["AI_OK", "AI_OK"],
        );
        assert.deepStrictEqual(session.views.get("above"), { follows: "topView", key: "7" });

        await assistant.say("list", [
            { tool: "view", args: { action: "list_saved" } },
            { tool: "tour", args: { action: "list" } },
        ]);
        const [views, tours] = assistant.lastResults();
        const listed = views.data as { following: Record<string, string>; keys: Record<string, string> };
        assert.deepStrictEqual(listed.following, { above: "topView" });
        assert.deepStrictEqual(listed.keys, { above: "7" });
        assert.deepStrictEqual(tours.data, {
            tours: [{ name: "walk", stops: [{ view: "above", hold: 100 }, { pause: 400 }] }],
        });
    });

    it("describes an entry by its name alone when only one kind has it", async () => {
        const session = await assistantSession();
        const assistant = new ScriptedAssistant(session);
        await assistant.say("describe", [{ tool: "catalog", args: { action: "describe", name: "pagerank" } }]);
        const [read] = assistant.lastResults();
        assert.strictEqual(read.code, "AI_OK", JSON.stringify(read));
        await assistant.say("describe", [{ tool: "catalog", args: { action: "describe", name: "no-such-entry" } }]);
        const [refused] = assistant.lastResults();
        assert.strictEqual(refused.code, "AI_ARG_INVALID");
        assert.strictEqual(refused.params.path, "kind");
    });

    it("describes several entries of different kinds in one call, a missing one as its own row (#7412)", async () => {
        const session = await assistantSession();
        const assistant = new ScriptedAssistant(session);
        await assistant.say("describe several", [
            {
                tool: "catalog",
                args: { action: "describe", name: "louvain, node.shape,node.color,no-such-entry" },
            },
        ]);
        const [read] = assistant.lastResults();
        assert.strictEqual(read.code, "AI_OK", JSON.stringify(read));
        const rows = read.data as { name: string; code?: string; results?: unknown; byData?: unknown }[];
        assert.deepEqual(
            rows.map((row) => row.name),
            ["louvain", "node.shape", "node.color", "no-such-entry"],
        );
        assert.isDefined(rows[0].results, "the algorithm's result fields");
        assert.deepEqual(rows[1].byData, {
            action: "encode",
            encode: { channel: "node.shape", attribute: "<attribute>" },
        });
        assert.strictEqual(rows[3].code, "AI_ARG_INVALID");
        const nine = Array.from({ length: 9 }, () => "pagerank").map((name, at) => `${name}${String(at)}`);
        await assistant.say("too many", [{ tool: "catalog", args: { action: "describe", name: nine.join(",") } }]);
        assert.strictEqual(assistant.lastResults()[0].code, "AI_ARG_INVALID");
    });
    it("takes a call that names no action as the only action its fields fit", async () => {
        const session = await assistantSession();
        const assistant = new ScriptedAssistant(session);
        await assistant.say("find", [{ tool: "catalog", args: { text: "communities", kind: "algorithm" } }]);
        const [read] = assistant.lastResults();
        assert.strictEqual(read.code, "AI_OK", JSON.stringify(read));
        // `view {dimension}` is how a model often asks for 2D (#7699).
        await assistant.say("make it 2D", [{ tool: "view", args: { dimension: "2d" } }]);
        const [switched] = assistant.lastResults();
        assert.strictEqual(switched.code, "AI_OK", JSON.stringify(switched));
        assert.strictEqual(session.layout.dimension, "2d");
        // Fields more than one action takes do not choose one.
        await assistant.say("which", [{ tool: "catalog", args: { kind: "algorithm" } }]);
        const [refused] = assistant.lastResults();
        assert.strictEqual(refused.code, "AI_UNKNOWN_ACTION");
    });

    it("keeps a message's writes when a call naming no action is refused after them", async () => {
        const session = await assistantSession();
        const assistant = new ScriptedAssistant(session);
        const steps = session.history.position;
        await assistant.say(
            "make a set, then look at it",
            [{ tool: "sets", args: { action: "create", where: "data.type == 'server'", name: "servers" } }],
            [{ tool: "sets", args: { set: "servers" } }],
        );
        assert.strictEqual(session.history.position, steps + 1, "the refused call took the set back");
        assert.isDefined(session.sets.list().find((set) => set.name === "servers"));
    });

    it("gives a path run's route in order, a metric's spread, and a stray nested field's own siblings", async () => {
        const session = await assistantSession();
        const assistant = new ScriptedAssistant(session);
        await assistant.say("route", [
            { tool: "run_algorithm", args: { name: "shortest-path", options: { source: "a", target: "e" } } },
        ]);
        const [route] = assistant.lastResults();
        const path = (route.data as { path?: { id: string }[] }).path?.map((step) => step.id);
        assert.isDefined(path, JSON.stringify(route));
        assert.strictEqual(path[0], "a");
        assert.strictEqual(path.at(-1), "e");
        await assistant.say("degree", [{ tool: "run_algorithm", args: { name: "degree", style: false } }]);
        const [degree] = assistant.lastResults();
        assert.isNumber((degree.data as { summary: { stdev?: unknown } }).summary.stdev);
        await assistant.say("color", [
            {
                tool: "style",
                args: { action: "encode", encode: { channel: "node.color", attribute: "load", centre: 0 } },
            },
        ]);
        const [stray] = assistant.lastResults();
        assert.strictEqual(stray.params.path, "encode.centre");
        assert.include(stray.params.allowed as string[], "midpoint");
    });

    it("encodes around a midpoint, and highlights a run's route in the colors asked for", async () => {
        const session = await assistantSession();
        const assistant = new ScriptedAssistant(session);
        await assistant.say("diverging", [
            {
                tool: "style",
                args: {
                    action: "encode",
                    encode: {
                        channel: "node.color",
                        attribute: "load",
                        palette: "red-blue",
                        midpoint: 0.5,
                        reverse: true,
                    },
                },
            },
        ]);
        const [encoded] = assistant.lastResults();
        assert.strictEqual(encoded.code, "style.encode", JSON.stringify(encoded));
        await assistant.say(
            "route in red",
            [
                {
                    tool: "run_algorithm",
                    args: { name: "shortest-path", options: { source: "a", target: "e" }, style: false },
                },
            ],
            [
                {
                    tool: "style",
                    args: { action: "highlight", run: "shortest-path", values: { node: "red", "edge.color": "red" } },
                },
            ],
        );
        const [, highlighted] = assistant.lastResults();
        assert.strictEqual(highlighted.code, "AI_OK", JSON.stringify(highlighted));
        assert.include(JSON.stringify(session.styles.list()), "red");
    });

    it("reads a run named by its algorithm key in a selector, hyphens and all", async () => {
        const session = await assistantSession();
        const assistant = new ScriptedAssistant(session);
        await assistant.say(
            "select",
            [{ tool: "run_algorithm", args: { name: "clustering-coefficient", style: false } }],
            [{ tool: "select", args: { action: "set", where: "results.clustering-coefficient.value >= 0" } }],
        );
        const [, selected] = assistant.lastResults();
        assert.strictEqual(selected.code, "AI_OK", JSON.stringify(selected));
        assert.include(String(selected.params.rewritten), "results.clustering_coefficient.value");
    });
});

/** More calls for an action whose reference call stops short of something it reaches: a held change, a refusal. */
const MORE: Record<string, Row[]> = {
    "sources.load_dataset": [{ args: { action: "load_dataset", name: "karate" }, setup: answerDownloads, gate: false }],
    "sources.load_example": [
        {
            args: { action: "load_example", source: "contract-source", id: "contract-sample" },
            setup: withSample,
            gate: false,
        },
    ],
    "sources.expand": [{ args: { action: "expand", ids: ["valjean"] }, session: seededSession, gate: false }],
    "import_data.import": [
        {
            args: {
                action: "import",
                format: "gml",
                styles: "file",
                text: 'graph [ node [ id 1 graphics [ fill "#ff0000" ] ] node [ id 2 ] edge [ source 1 target 2 ] ]',
            },
        },
        // A replacing load of a file with an annotation (a DOT diagram's title) writes the annotations.
        {
            args: {
                action: "import",
                format: "dot",
                mode: "replace",
                styles: "file",
                text: 'digraph { graph [bb="0,0,300,100", label="The title"]; a [pos="50,50"]; b [pos="250,50"]; a -> b; }',
            },
            gate: false,
        },
    ],
    "results.cancel": [{ args: { action: "cancel", run: "degree" }, setup: withRun, gate: false }],
    "edit_data.delete_all": [{ args: { action: "delete_all" }, gate: false }],
    "undo.undo": [
        {
            args: { action: "undo" },
            prior: [{ tool: "edit_data", args: { action: "add_nodes", records: [{ id: "f" }] } }],
        },
    ],
    "undo.redo": [
        {
            args: { action: "redo" },
            prior: [{ tool: "edit_data", args: { action: "add_nodes", records: [{ id: "f" }] } }],
            setup: (s) => s.undo(),
        },
    ],
    "view.camera": [{ args: { action: "camera", preset: "topView", options: {} } }],
    "capture.animation": [
        {
            args: { action: "animation", tour: "intro" },
            setup: (s) => s.tours.save([{ name: "intro", tour: { stops: [{ view: "fitToGraph" }] } }]),
        },
    ],
    "results.summary": [
        {
            args: { action: "summary", run: "degree" },
            session: stalledSession,
            setup: (s) => s.runs.start("degree"),
        },
    ],
    "query.edges": [{ args: (s) => ({ action: "edges", ids: [s.data.edges()[0].id] }) }],
    "style.legend": [
        {
            args: { action: "legend", layer: "teams" },
            setup: (s) =>
                s.styles.encode({ column: { kind: "node", name: "team" }, channel: "node.color", name: "teams" }),
        },
    ],
    "style.encode": [
        {
            args: { action: "encode", encode: { channel: "node.color", run: "degree" } },
            setup: withRun,
            code: "style.encode",
        },
    ],
    "filter.clear": [
        {
            args: { action: "clear" },
            setup: async (s) => {
                await s.data.updateNodes([{ id: "a", values: { seen: "2020-06-01" } }]);
                await s.visibility.setWindow({ attribute: "data.seen", from: "2020-01-01", to: "2021-01-01" });
            },
        },
    ],
    "filter.range": [
        {
            args: { action: "range", attribute: "seen", from: "2020-01-01", to: "2021-01-01" },
            setup: (s) => s.data.updateNodes([{ id: "a", values: { seen: "2020-06-01" } }]),
        },
    ],
    "layout.unpin": [{ args: { action: "unpin", where: "all" }, setup: (s) => s.positions.pin(["a"]) }],
    "hidden.show": [{ args: { action: "show", where: "all" }, setup: (s) => s.hidden.add(["a"]) }],
    // The layout the session already has, so it is run again; a session with no renderer has no
    // layout to run.
    "layout.set": [{ args: { action: "set", name: "force" }, code: "AI_NOT_AVAILABLE" }],
    "run_algorithm.run": [
        {
            // A class registered with no descriptor runs by its address, through the legacy op.
            args: { name: "acme:legacy-rank" },
            session: async () => {
                Algorithm.register(
                    class LegacyRank extends Algorithm {
                        static namespace = "acme";
                        static type = "legacy-rank";
                        async run(): Promise<void> {
                            await Promise.resolve();
                        }
                    },
                );
                return assistantSession();
            },
            // A session with no renderer has nothing to run a legacy class on.
            code: "AI_NOT_AVAILABLE",
        },
    ],
};

/**
 * A session whose runs never finish until canceled: a run read while it is going.
 * @returns The session.
 */
async function stalledSession(): Promise<GraphSession> {
    const session = createGraphSession({
        runs: {
            execute: (context) =>
                new Promise((_, reject) => {
                    context.signal.addEventListener("abort", () => {
                        reject(context.signal.reason as Error);
                    });
                }),
        },
    });
    await session.data.addNodes([{ id: "a" }, { id: "b" }]);
    return session;
}

describe("actions whose reference call stops short", () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });
    afterAll(() => {
        clearRegisteredAlgorithmsForTesting();
    });

    for (const [key, rows] of Object.entries(MORE)) {
        for (const row of rows) {
            const reference = `${key}: ${typeof row.args === "function" ? "computed" : JSON.stringify(row.args)}`;
            REFERENCE.expected.add(reference);
            it(reference, async () => {
                const session = await (row.session ?? assistantSession)();
                const [tool] = key.split(".");
                const { assistant, recorder } = recordingAssistant(session, {
                    ...(row.gate === false ? { gate: false } : {}),
                    ...(row.graph === undefined ? {} : { graph: row.graph }),
                });
                if (row.prior !== undefined) {
                    await assistant.say("before", [...row.prior]);
                }

                // A run started here is left going: its handle is not awaited.
                const started = row.setup?.(session);
                if (row.session === undefined) {
                    await started;
                }

                await assistant.say(`do ${key}`, [{ tool, args: { ...argsOf(row, session) } }]);
                const [read] = assistant.lastResults();
                assert.strictEqual(read.code, row.code ?? "AI_OK", JSON.stringify(read));
                keep(recorder, reference);
            });
        }
    }
});

/**
 * The item a reach claims a call touches: a member or an op. Catalog entries and options are
 * checked by the coverage test.
 * @param reach - The reach.
 * @returns The item key, or undefined.
 */
function claimOf(reach: Reach): string | undefined {
    if ("door" in reach) {
        return `door:${reach.door}`;
    }

    return "op" in reach ? `op:${reach.op}` : undefined;
}

describe("what each action claims to reach", () => {
    it("is a member or an op its reference calls touch", () => {
        const missing = [...REFERENCE.expected].filter((test) => !REFERENCE.kept.has(test));
        assert.deepStrictEqual(missing, [], "reference calls that did not run or did not pass; run the whole file");
        const unverified: string[] = [];
        for (const tool of buildToolset(createGraphSession()).tools) {
            for (const action of tool.definition.actions) {
                const key = `${tool.name}.${action.name}`;
                const touched = TOUCHED.get(key) ?? new Set<string>();
                for (const reach of action.reaches) {
                    const item = claimOf(reach);
                    if (item !== undefined && !touched.has(item)) {
                        unverified.push(`${key} claims ${item}`);
                    }
                }
            }
        }

        if (process.env.PRINT_TOUCHED === "1") {
            for (const [key, touched] of TOUCHED) {
                console.log("TOUCHED", key, [...touched].filter((item) => item.startsWith("op:")).join(","));
            }
        }

        assert.deepStrictEqual(unverified, []);
    });
});
