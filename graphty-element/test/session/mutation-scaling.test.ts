/**
 * @file Counted-work scaling of the session's mutating methods: each runs on a graph of n and of
 * 4n nodes, and the elements it visits (Map, Set and Array iterator steps and array scans, see
 * `visitsDuring`) may grow no faster than the method's own reach. A method that touches every node
 * may grow 4x, never 16x; a method that touches one record may grow at most 2x. Counted, never timed.
 *
 * The sessions are built with strict state off, as a consumer's are: the strict checks every other
 * test runs under walk the whole history on every write by design, and would be counted here.
 */

import { afterEach, assert, describe, it, vi } from "vitest";

import { createRunResult } from "../../src/session/results";
import type { RunExecutionContext, RunOutcome } from "../../src/session/runs";
import { edgeSpaceOf } from "../../src/session/scope/ScopeApi";
import type { GraphSession } from "../../src/session/types";
import { assertScalesLinearly, type Growth, visitsDuring } from "../helpers/cost";
import { makeSession, withConsumerStrictState } from "./helpers";

/** The two graph sizes: big enough that a quadratic path is 16x, small enough to stay cheap. */
const SIZES = [200, 800] as const;

/**
 * An executor that publishes a partition of every node of a path session into five groups.
 * @param size - The node count.
 * @returns The executor.
 */
function partitionOf(size: number): (context: RunExecutionContext) => Promise<RunOutcome> {
    return (context) =>
        Promise.resolve({
            result: createRunResult({
                runId: context.runId,
                shape: "community",
                fields: [
                    {
                        name: "group",
                        plainName: "Group",
                        technicalName: "community",
                        kind: "node",
                        type: "integer",
                        path: `results.${context.runId}.group`,
                    },
                ],
                measured: { nodes: size, edges: size - 1 },
                nodes: ids(size).map((id, at) => ({ id, values: { group: at % 5 } })),
                caveats: {
                    exact: true,
                    direction: "as-loaded",
                    precision: "f64",
                    method: "louvain",
                    facts: [],
                    notes: [],
                },
                durationMs: 1,
            }),
        });
}

/**
 * A session over a path of `size` nodes, each with a weight and one of five groups, whose runs
 * publish that partition. Build it inside `withConsumerStrictState`.
 * @param size - The node count.
 * @returns The session.
 */
function pathSession(size: number): GraphSession {
    const harness = makeSession({ runs: { execute: partitionOf(size) } });
    const nodes = ids(size).map((id, at) => ({ id, weight: at, group: at % 5 }));
    const edges = nodes.slice(1).map((node, at) => ({ src: `n${String(at)}`, dst: node.id, w: at }));
    harness.add(nodes, edges);
    return harness.session;
}

/**
 * Every node id of a path session.
 * @param size - The node count.
 * @returns The ids.
 */
function ids(size: number): string[] {
    return Array.from({ length: size }, (_, at) => `n${String(at)}`);
}

/**
 * Every edge id of a session.
 * @param session - The session.
 * @returns The ids.
 */
function edgeIds(session: GraphSession): string[] {
    const snapshot = session.data.snapshot();
    const space = edgeSpaceOf(snapshot);
    return Array.from({ length: snapshot.edgeCount }, (_, edge) => space.idOf(edge));
}

/** One method under test: what to set up, and the call whose work is counted. */
interface Case {
    /** `Owner.method`, as the cost-coverage registry spells it. */
    readonly method: string;
    /** `linear` when the call reaches every node, `constant` when it reaches one record. */
    readonly growth: Growth;
    /**
     * Build the state the call needs and return the call.
     * @param session - A fresh session over a path of `size` nodes.
     * @param size - The node count.
     * @returns The call to count.
     */
    prepare(session: GraphSession, size: number): Promise<() => unknown>;
}

const RED = "#ff0000";

/** A node shader with one parameter, as a reader pastes it. */
const TINT = `/* graphty-shader 1
{
    "id": "user/tint",
    "name": "Tint",
    "place": "paint",
    "params": [{ "name": "amount", "type": "number", "default": 0.5, "min": 0, "max": 1 }]
}
*/
vec4 shade(NodeInput n) {
    return vec4(n.color.rgb * amount, n.color.a);
}
`;

/** A saved view: one camera state, the same at any graph size. */
const VIEW = { position: { x: 0, y: 0, z: 10 }, target: { x: 0, y: 0, z: 0 } };
/** A text annotation the annotation cases write. */
const NOTE = {
    id: "note",
    kind: "text",
    layer: "foreground",
    z: 0,
    rotation: 0,
    text: "note",
    at: { x: 0, y: 0 },
    anchor: "center",
    fontSize: 12,
    fontFamily: "sans-serif",
    bold: false,
    italic: false,
    color: "#000000",
    opacity: 1,
} as const;
const BLUE = "#0000ff";

/**
 * A fixed set holding every node.
 * @param session - The session.
 * @param size - The node count.
 * @param name - Its name.
 * @returns Its id.
 */
function everyNodeSet(session: GraphSession, size: number, name = "All"): string {
    return session.sets.create({ kind: "fixed", nodes: ids(size), reading: "induced" }, { name });
}

/**
 * A layer painting every node red.
 * @param session - The session.
 * @param name - Its name.
 * @returns Its id.
 */
async function everyNodeLayer(session: GraphSession, name = "Red"): Promise<string> {
    const layer = await session.styles.add({ name, selector: { match: "everything" }, set: { "node.color": RED } });
    await session.styles.settled();
    return layer.id;
}

/**
 * A layer coloring every node by its group.
 * @param session - The session.
 * @returns Its id.
 */
async function groupLayer(session: GraphSession): Promise<string> {
    const layer = await session.styles.add({
        name: "Groups",
        selector: { match: "everything" },
        encode: { "node.color": { by: "data.group" } },
    });
    await session.styles.settled();
    return layer.id;
}

/**
 * A layer coloring every node by its group as categories, whose values take entries.
 * @param session - The session.
 * @returns The layer's id.
 */
async function categoryLayer(session: GraphSession): Promise<string> {
    const layer = await session.styles.add({
        name: "Categories",
        selector: { match: "everything" },
        encode: { "node.color": { by: "data.group", scale: "ordinal" } },
    });
    await session.styles.settled();
    return layer.id;
}

/**
 * Add as many new nodes as the graph holds, as one recorded step.
 * @param session - The session.
 * @param size - The node count.
 */
async function addAsManyNodes(session: GraphSession, size: number): Promise<void> {
    await session.data.addNodes(Array.from({ length: size }, (_, at) => ({ id: `x${String(at)}` })));
    assert.lengthOf(session.history.steps, 1, "the nodes were added as one step");
}

const CASES: readonly Case[] = [
    // Sets
    {
        method: "SetsApi.create",
        growth: "linear",
        prepare: (session, size) => Promise.resolve(() => everyNodeSet(session, size)),
    },
    {
        method: "SetsApi.addMembers",
        growth: "linear",
        prepare: (session, size) => {
            const id = session.sets.create({ kind: "fixed", nodes: ids(size - 1), reading: "induced" }, { name: "A" });
            return Promise.resolve(() => session.sets.addMembers(id, { nodes: [`n${String(size - 1)}`] }));
        },
    },
    {
        method: "SetsApi.removeMembers",
        growth: "linear",
        prepare: (session, size) => {
            const id = everyNodeSet(session, size);
            return Promise.resolve(() => session.sets.removeMembers(id, { nodes: ["n0"] }));
        },
    },
    {
        method: "SetsApi.rename",
        growth: "linear",
        prepare: (session, size) => {
            const id = everyNodeSet(session, size);
            return Promise.resolve(() => session.sets.rename(id, "Renamed"));
        },
    },
    {
        method: "SetsApi.redefine",
        growth: "linear",
        prepare: (session, size) => {
            const id = everyNodeSet(session, size);
            const half = ids(size).filter((_, at) => at % 2 === 0);
            return Promise.resolve(() => session.sets.redefine(id, { kind: "fixed", nodes: half, reading: "induced" }));
        },
    },
    {
        method: "SetsApi.remove",
        growth: "linear",
        prepare: (session, size) => {
            const id = everyNodeSet(session, size);
            return Promise.resolve(() => session.sets.remove(id));
        },
    },
    {
        method: "SetsApi.restore",
        growth: "linear",
        prepare: (session, size) => {
            const id = everyNodeSet(session, size);
            // A set something still names keeps its record when removed, so it can come back.
            session.sets.create({ kind: "rule", where: { kind: "member", of: { set: id } }, reading: "induced" });
            session.sets.remove(id);
            return Promise.resolve(() => session.sets.restore(id));
        },
    },
    {
        method: "SetsApi.combine",
        growth: "linear",
        prepare: (session, size) => {
            const a = everyNodeSet(session, size, "A");
            const b = session.sets.create({ kind: "fixed", nodes: ["n0"], reading: "induced" }, { name: "B" });
            return Promise.resolve(() => session.sets.combine("union", [{ set: a }, { set: b }]));
        },
    },
    {
        method: "SetsApi.createFrom",
        growth: "linear",
        prepare: async (session, size) => {
            await session.selection.apply({ nodes: ids(size) });
            return () => session.sets.createFrom("selection", { name: "Picked" });
        },
    },
    {
        method: "SetsApi.createPath",
        growth: "linear",
        prepare: async (session) => {
            await session.selection.apply({ edges: edgeIds(session) });
            return () => session.sets.createPath("selection", { name: "Route" });
        },
    },
    // Selection
    {
        method: "SelectionApi.apply",
        growth: "linear",
        prepare: (session, size) => Promise.resolve(() => session.selection.apply({ nodes: ids(size) })),
    },
    {
        method: "SelectionApi.clear",
        growth: "linear",
        prepare: async (session, size) => {
            await session.selection.apply({ nodes: ids(size) });
            return () => session.selection.clear();
        },
    },
    {
        method: "SelectionApi.restore",
        growth: "linear",
        prepare: async (session, size) => {
            await session.selection.apply({ nodes: ids(size) });
            session.selection.clear();
            return () => session.selection.restore();
        },
    },
    {
        method: "SelectionApi.previewHover",
        growth: "linear",
        prepare: async (session, size) => {
            await session.config.set({ startingRows: true });
            await session.selection.apply({ nodes: ids(size) });
            return async () => {
                session.selection.previewHover(true);
                await session.styles.settled();
            };
        },
    },
    {
        method: "SelectionApi.peek",
        growth: "linear",
        prepare: (session, size) => {
            return Promise.resolve(async () => {
                await session.selection.peek({ nodes: ids(size) });
                await session.styles.settled();
            });
        },
    },
    {
        method: "SelectionApi.hover",
        growth: "linear",
        prepare: async (session) => {
            await session.styles.add({
                name: "Fade the rest",
                target: "node",
                selector: { match: "hover", reach: "neighbors", invert: true },
                set: { "node.opacity": 0.25 },
            });
            return () => {
                session.selection.hover("n5");
            };
        },
    },
    {
        method: "SelectionApi.promote",
        growth: "linear",
        prepare: async (session, size) => {
            await session.selection.apply({ nodes: ids(size) });
            return () => session.selection.promote("Picked");
        },
    },
    // Styles
    {
        method: "StylesApi.add",
        growth: "linear",
        prepare: (session) =>
            Promise.resolve(async () => {
                await everyNodeLayer(session);
            }),
    },
    {
        method: "StylesApi.update",
        growth: "linear",
        prepare: async (session) => {
            const id = await everyNodeLayer(session);
            return async () => {
                await session.styles.update(id, { set: { "node.color": BLUE } });
                await session.styles.settled();
            };
        },
    },
    {
        method: "StylesApi.addRow",
        growth: "linear",
        prepare: (session) =>
            Promise.resolve(async () => {
                await session.styles.addRow({
                    name: "Both",
                    target: "both",
                    selector: { match: "everything" },
                    set: { color: BLUE },
                });
                await session.styles.settled();
            }),
    },
    {
        method: "StylesApi.writeRow",
        growth: "linear",
        prepare: async (session) => {
            const row = await session.styles.addRow({
                name: "Both",
                target: "both",
                selector: { match: "everything" },
                set: { color: BLUE },
            });
            return async () => {
                await session.styles.writeRow(row.id, { set: { color: "#ff0000" } });
                await session.styles.settled();
            };
        },
    },
    {
        method: "StylesApi.remove",
        growth: "linear",
        prepare: async (session) => {
            const id = await everyNodeLayer(session);
            return async () => {
                await session.styles.remove(id);
                await session.styles.settled();
            };
        },
    },
    {
        method: "StylesApi.move",
        growth: "linear",
        prepare: async (session) => {
            const first = await everyNodeLayer(session, "First");
            await everyNodeLayer(session, "Second");
            return async () => {
                await session.styles.move(first, null);
                await session.styles.settled();
            };
        },
    },
    {
        method: "StylesApi.removeBySource",
        growth: "linear",
        prepare: async (session) => {
            await everyNodeLayer(session, "First");
            await everyNodeLayer(session, "Second");
            return async () => {
                await session.styles.removeBySource((source) => source.by === "user");
                await session.styles.settled();
            };
        },
    },
    {
        method: "StylesApi.encode",
        growth: "linear",
        prepare: async (session) => {
            const run = await session.runs.start("louvain", {}, { style: false });
            return async () => {
                await session.styles.encode({ run: run.runId, channel: "node.color" });
                await session.styles.settled();
            };
        },
    },
    {
        method: "StylesApi.resolveToStatic",
        growth: "linear",
        prepare: async (session) => {
            const id = await groupLayer(session);
            return async () => {
                await session.styles.resolveToStatic(id, "node.color");
                await session.styles.settled();
            };
        },
    },
    {
        method: "StylesApi.setValueHidden",
        growth: "linear",
        prepare: async (session) => {
            const id = await groupLayer(session);
            return async () => {
                await session.styles.setValueHidden(id, "node.color", 2, true);
                await session.styles.settled();
            };
        },
    },
    {
        method: "StylesApi.setValueEntry",
        growth: "linear",
        prepare: async (session) => {
            const id = await categoryLayer(session);
            return async () => {
                await session.styles.setValueEntry(id, "node.color", 2, "#123456");
                await session.styles.settled();
            };
        },
    },
    {
        method: "StylesApi.setValueEntries",
        growth: "linear",
        prepare: async (session) => {
            const id = await categoryLayer(session);
            return async () => {
                await session.styles.setValueEntries(id, "data.group", [
                    { channel: "node.color", value: 2, entry: "#123456" },
                    { channel: "node.shape", value: 2, entry: "box" },
                ]);
                await session.styles.settled();
            };
        },
    },
    {
        method: "StylesApi.setFoldBelow",
        growth: "linear",
        prepare: async (session) => {
            const id = await categoryLayer(session);
            let below = 2;
            return async () => {
                below = below === 2 ? 3 : 2;
                await session.styles.setFoldBelow(id, "data.group", below);
                await session.styles.settled();
            };
        },
    },
    {
        method: "StylesApi.moveListItems",
        growth: "linear",
        prepare: async (session) => {
            const layer = await session.styles.add({
                name: "Stripes",
                selector: { match: "everything" },
                set: { "node.stripeColors": "red green blue", "node.stripeSizes": "0.5 0.3 0.2" },
            });
            await session.styles.settled();
            return async () => {
                await session.styles.moveListItems(layer.id, ["node.stripeColors", "node.stripeSizes"], [2, 0, 1]);
                await session.styles.settled();
            };
        },
    },
    {
        method: "StylesApi.applyTemplate",
        growth: "linear",
        prepare: async (session) => {
            await everyNodeLayer(session);
            await groupLayer(session);
            const document = session.styles.toDocument();
            return async () => {
                await session.styles.applyTemplate(document);
                await session.styles.settled();
            };
        },
    },
    {
        method: "StylesApi.addFolder",
        growth: "linear",
        prepare: async (session) => {
            await everyNodeLayer(session);
            return async () => {
                await session.styles.addFolder("Folder");
                await session.styles.settled();
            };
        },
    },
    {
        method: "StylesApi.renameRow",
        growth: "linear",
        prepare: async (session) => {
            const id = await everyNodeLayer(session);
            return async () => {
                await session.styles.renameRow(id, "Renamed");
                await session.styles.settled();
            };
        },
    },
    {
        method: "StylesApi.savePalette",
        growth: "constant",
        prepare: async (session) => {
            await everyNodeLayer(session);
            return async () => {
                await session.styles.savePalette({ name: "Saved", colors: ["#000000", "#ffffff"] });
                await session.styles.settled();
            };
        },
    },
    {
        method: "StylesApi.removeSavedPalette",
        growth: "constant",
        prepare: async (session) => {
            await everyNodeLayer(session);
            const saved = await session.styles.savePalette({ name: "Saved", colors: ["#000000", "#ffffff"] });
            return async () => {
                await session.styles.removeSavedPalette(saved.id);
                await session.styles.settled();
            };
        },
    },
    {
        method: "StylesApi.moveRow",
        growth: "linear",
        prepare: async (session) => {
            const id = await everyNodeLayer(session);
            const folder = await session.styles.addFolder("Folder");
            return async () => {
                await session.styles.moveRow(id, { parent: folder.id });
                await session.styles.settled();
            };
        },
    },
    {
        method: "StylesApi.pinRow",
        growth: "linear",
        prepare: async (session) => {
            const id = await everyNodeLayer(session, "First");
            await everyNodeLayer(session, "Second");
            return async () => {
                await session.styles.pinRow(id, "top");
                await session.styles.settled();
            };
        },
    },
    {
        method: "StylesApi.lockRow",
        growth: "linear",
        prepare: async (session) => {
            const id = await everyNodeLayer(session);
            return async () => {
                await session.styles.lockRow(id, true);
                await session.styles.settled();
            };
        },
    },
    {
        method: "StylesApi.hideRow",
        growth: "linear",
        prepare: async (session) => {
            const id = await everyNodeLayer(session);
            return async () => {
                await session.styles.hideRow(id, true);
                await session.styles.settled();
            };
        },
    },
    {
        method: "StylesApi.replaceColor",
        growth: "linear",
        prepare: async (session) => {
            const id = await everyNodeLayer(session);
            return async () => {
                await session.styles.replaceColor([id], RED, "#00ff00");
                await session.styles.settled();
            };
        },
    },
    {
        method: "StylesApi.updateMany",
        growth: "linear",
        prepare: async (session) => {
            const id = await everyNodeLayer(session);
            return async () => {
                await session.styles.updateMany([{ id, patch: { set: { "node.color": "#00ff00" } } }]);
                await session.styles.settled();
            };
        },
    },
    {
        method: "StylesApi.deleteRow",
        growth: "linear",
        prepare: async (session) => {
            const id = await everyNodeLayer(session);
            return async () => {
                await session.styles.deleteRow(id);
                await session.styles.settled();
            };
        },
    },
    {
        method: "StylesApi.duplicateRow",
        growth: "linear",
        prepare: async (session) => {
            const id = await everyNodeLayer(session);
            return async () => {
                await session.styles.duplicateRow(id);
                await session.styles.settled();
            };
        },
    },
    // Notes: one note per node, so a write that walks every note grows with the graph. The write
    // itself does not (#1890, test/session/notes/scaling.test.ts), nor does the commit after it,
    // which no longer republishes the whole step list (#2733).
    {
        method: "NotesApi.update",
        growth: "constant",
        prepare: async (session, size) => {
            const notes = ids(size).map((node) => session.notes.add({ text: node, targets: [{ node }] }));
            // Measured after the adds' pass has finished, so the count never depends on whether
            // it has (#2844).
            await session.styles.settled();
            return () => session.notes.update(notes[0], { text: "edited" });
        },
    },
    {
        method: "NotesApi.remove",
        growth: "constant",
        prepare: async (session, size) => {
            const notes = ids(size).map((node) => session.notes.add({ text: node, targets: [{ node }] }));
            // Measured after the adds' pass has finished, so the count never depends on whether
            // it has (#2844).
            await session.styles.settled();
            return () => session.notes.remove(notes[0]);
        },
    },
    {
        method: "NotesApi.mergeDocument",
        growth: "linear",
        prepare: (session, size) => {
            const source = pathSession(size);
            for (const node of ids(size)) {
                source.notes.add({ text: node, targets: [{ node }] });
            }

            const document = source.notes.toDocument();
            source.dispose();
            return Promise.resolve(() => session.notes.mergeDocument(document));
        },
    },
    // Data
    {
        method: "SessionDataApi.updateNodes",
        growth: "linear",
        prepare: async (session, size) => {
            await everyNodeLayer(session);
            const updates = ids(size).map((id, at) => ({ id, values: { weight: at + 1 } }));
            return async () => {
                await session.data.updateNodes(updates);
                await session.styles.settled();
            };
        },
    },
    {
        method: "SessionDataApi.updateEdges",
        growth: "linear",
        prepare: (session) => {
            const updates = edgeIds(session).map((id, at) => ({ id, values: { w: at + 1 } }));
            return Promise.resolve(() => session.data.updateEdges(updates));
        },
    },
    {
        method: "SessionDataApi.removeEdges",
        growth: "linear",
        prepare: (session) => {
            const edges = edgeIds(session);
            return Promise.resolve(() => session.data.removeEdges(edges));
        },
    },
    {
        method: "SessionDataApi.declare",
        growth: "linear",
        prepare: (session) =>
            Promise.resolve(() =>
                session.data.declare({ kind: "node", name: "group" }, { measurement: "categorical" }),
            ),
    },
    {
        method: "SessionDataApi.setValueLabel",
        growth: "linear",
        prepare: (session) => Promise.resolve(() => session.data.setValueLabel("data.group", 1, "First")),
    },
    // The column commands: each walks the column once, never once per row per row.
    {
        method: "SessionDataApi.setRole",
        growth: "linear",
        prepare: (session) => Promise.resolve(() => session.data.setRole({ kind: "node", name: "group" }, "label")),
    },
    {
        method: "SessionDataApi.setType",
        growth: "linear",
        prepare: (session) => Promise.resolve(() => session.data.setType({ kind: "node", name: "weight" }, "text")),
    },
    {
        method: "SessionDataApi.renameColumn",
        growth: "linear",
        prepare: (session) =>
            Promise.resolve(() => session.data.renameColumn({ kind: "node", name: "weight" }, "mass")),
    },
    {
        method: "SessionDataApi.setHidden",
        growth: "linear",
        prepare: (session) => Promise.resolve(() => session.data.setHidden([{ kind: "node", name: "group" }], true)),
    },
    // Visibility, scope and settings
    {
        method: "VisibilityApi.set",
        growth: "linear",
        prepare: (session) => Promise.resolve(() => session.visibility.set({ kind: "degree", min: 2 })),
    },
    {
        method: "VisibilityApi.setSteps",
        growth: "linear",
        prepare: (session) =>
            Promise.resolve(() =>
                session.visibility.setSteps([{ id: "s", on: true, rule: { kind: "degree", min: 2 } }]),
            ),
    },
    {
        method: "VisibilityApi.setConditions",
        growth: "linear",
        prepare: (session) =>
            Promise.resolve(() =>
                session.visibility.setConditions([
                    { effect: "exclude", rule: { kind: "degree", min: 2 } },
                    { effect: "select", rule: { kind: "degree", max: 1 } },
                ]),
            ),
    },
    {
        method: "VisibilityApi.addCondition",
        growth: "linear",
        prepare: (session) =>
            Promise.resolve(() =>
                session.visibility.addCondition({ effect: "select", rule: { kind: "degree", min: 2 } }),
            ),
    },
    {
        method: "VisibilityApi.updateCondition",
        growth: "linear",
        prepare: async (session) => {
            await session.visibility.addCondition({ id: "c", effect: "keep", rule: { kind: "degree", min: 2 } });
            return () => session.visibility.updateCondition("c", { effect: "select" });
        },
    },
    {
        method: "FilterDraft.commit",
        growth: "linear",
        prepare: (session) => {
            const draft = session.visibility.draft({ effect: "keep", rule: { kind: "degree", min: 2 } });
            draft.update({ rule: { kind: "degree", min: 1 } });
            return Promise.resolve(() => draft.commit());
        },
    },
    {
        method: "VisibilityApi.removeCondition",
        growth: "linear",
        prepare: async (session) => {
            await session.visibility.addCondition({ id: "c", effect: "exclude", rule: { kind: "degree", min: 2 } });
            return () => session.visibility.removeCondition("c");
        },
    },
    {
        method: "VisibilityApi.moveStep",
        growth: "linear",
        prepare: async (session) => {
            await session.visibility.setConditions([
                { id: "a", effect: "keep", rule: { kind: "degree", min: 1 } },
                { id: "b", effect: "exclude", rule: { kind: "degree", min: 3 } },
            ]);
            return () => session.visibility.moveStep("b", 0);
        },
    },
    {
        method: "VisibilityApi.setWindow",
        growth: "linear",
        prepare: (session, size) =>
            Promise.resolve(() => session.visibility.setWindow({ attribute: "data.weight", from: 0, to: size / 2 })),
    },
    {
        method: "TimeApi.setField",
        growth: "linear",
        prepare: (session) => Promise.resolve(() => session.time.setField({ edges: { start: "w" } })),
    },
    {
        method: "TimeApi.window",
        growth: "linear",
        prepare: async (session, size) => {
            await session.time.setField({ edges: { start: "w" } });
            return () => session.time.window({ from: 0, to: size / 2 });
        },
    },
    {
        method: "TimeApi.stepBy",
        growth: "linear",
        prepare: async (session) => {
            await session.time.setField({ edges: { start: "w" } });
            await session.time.window({ from: 0, to: 10, step: 10 });
            return () => session.time.stepBy(1);
        },
    },
    {
        method: "TimeApi.commit",
        growth: "linear",
        prepare: async (session, size) => {
            await session.time.setField({ edges: { start: "w" } });
            await session.time.window({ from: 0, to: 10, step: 10 });
            await session.time.seek(size / 2, { commit: false });
            return () => session.time.commit();
        },
    },
    {
        method: "TimeApi.seek",
        growth: "linear",
        prepare: async (session, size) => {
            await session.time.setField({ edges: { start: "w" } });
            await session.time.window({ from: 0, to: 10, step: 10 });
            return () => session.time.seek(size / 2);
        },
    },
    {
        method: "TimeApi.setSettings",
        growth: "linear",
        prepare: async (session, size) => {
            await session.time.setField({ edges: { start: "w" } });
            await session.time.window({ from: 0, to: size / 2, step: 10 });
            return () => session.time.setSettings({ step: 5 });
        },
    },
    {
        method: "ScopeApi.save",
        growth: "linear",
        prepare: (session, size) => Promise.resolve(() => session.scope.save("Half", { nodes: ids(size / 2) })),
    },
    {
        method: "ScopeApi.remove",
        growth: "linear",
        prepare: (session, size) => {
            const id = session.scope.save("Half", { nodes: ids(size / 2) });
            return Promise.resolve(() => session.scope.remove(id));
        },
    },
    {
        method: "SessionViews.save",
        growth: "constant",
        prepare: (session) => Promise.resolve(() => session.views.save([{ name: "Saved", camera: VIEW }])),
    },
    {
        method: "SessionViews.remove",
        growth: "constant",
        prepare: async (session) => {
            await session.views.save([{ name: "Saved", camera: VIEW }]);
            return () => session.views.remove(["Saved"]);
        },
    },
    {
        method: "SessionViews.rename",
        growth: "constant",
        prepare: async (session) => {
            await session.views.save([{ name: "Saved", camera: VIEW }]);
            return () => session.views.rename("Saved", "Renamed");
        },
    },
    {
        method: "SessionViews.move",
        growth: "constant",
        prepare: async (session) => {
            await session.views.save([
                { name: "Saved", camera: VIEW },
                { name: "Second", camera: VIEW },
            ]);
            return () => session.views.move("Second", 0);
        },
    },
    {
        method: "SessionViews.setKey",
        growth: "constant",
        prepare: async (session) => {
            await session.views.save([
                { name: "Saved", camera: VIEW, key: "1" },
                { name: "Second", camera: VIEW },
            ]);
            return () => session.views.setKey("Second", "1");
        },
    },
    {
        method: "SessionViews.setStartingCameras",
        growth: "constant",
        prepare: (session) =>
            Promise.resolve(() => session.views.setStartingCameras([{ name: "Top", follows: "topView", key: "1" }])),
    },
    {
        method: "SessionTours.save",
        growth: "constant",
        prepare: (session) =>
            Promise.resolve(() => session.tours.save([{ name: "Saved", tour: { stops: [{ view: "fitToGraph" }] } }])),
    },
    {
        method: "SessionTours.remove",
        growth: "constant",
        prepare: async (session) => {
            await session.tours.save([{ name: "Saved", tour: { stops: [] } }]);
            return () => session.tours.remove(["Saved"]);
        },
    },
    {
        method: "SessionTours.rename",
        growth: "constant",
        prepare: async (session) => {
            await session.tours.save([{ name: "Saved", tour: { stops: [] } }]);
            return () => session.tours.rename("Saved", "Renamed");
        },
    },
    {
        method: "SessionTours.move",
        growth: "constant",
        prepare: async (session) => {
            await session.tours.save([
                { name: "Saved", tour: { stops: [] } },
                { name: "Second", tour: { stops: [] } },
            ]);
            return () => session.tours.move("Second", 0);
        },
    },
    {
        method: "SessionAnnotations.add",
        growth: "constant",
        prepare: (session) => Promise.resolve(() => session.annotations.add(NOTE)),
    },
    {
        method: "SessionAnnotations.update",
        growth: "constant",
        prepare: async (session) => {
            await session.annotations.add(NOTE);
            return () => session.annotations.update(NOTE.id, { text: "changed" });
        },
    },
    {
        method: "SessionAnnotations.remove",
        growth: "constant",
        prepare: async (session) => {
            await session.annotations.add(NOTE);
            return () => session.annotations.remove(NOTE.id);
        },
    },
    {
        method: "SessionAnnotations.clear",
        growth: "constant",
        prepare: async (session) => {
            await session.annotations.add(NOTE);
            return () => session.annotations.clear();
        },
    },
    {
        method: "SessionConfig.set",
        growth: "linear",
        prepare: async (session) => {
            await everyNodeLayer(session);
            return async () => {
                await session.config.set({ data: { knownFields: { nodeLabelPath: "group" } } });
                await session.styles.settled();
            };
        },
    },
    // Commands
    {
        method: "GraphSession.execute",
        growth: "constant",
        prepare: (session) => {
            // One record: a structural edit would rebuild the frozen snapshot, whatever its size.
            const id = session.sets.create({ kind: "fixed", nodes: ["n0"], reading: "induced" }, { name: "One" });
            return Promise.resolve(async () => {
                await session.execute({ op: "set.rename", id, name: "Renamed" });
                assert.lengthOf(session.history.steps, 2, "the rename was recorded as a step");
            });
        },
    },
    // History: a step that adds as many nodes as the graph holds, so moving across it touches
    // every one of them.
    {
        method: "GraphSession.redo",
        growth: "linear",
        prepare: async (session, size) => {
            await addAsManyNodes(session, size);
            await session.undo();
            return async () => {
                assert.strictEqual((await session.redo()).kind, "redone");
            };
        },
    },
    {
        method: "SessionHistory.restoreTo",
        growth: "linear",
        prepare: async (session, size) => {
            await addAsManyNodes(session, size);
            return async () => {
                assert.strictEqual((await session.history.restoreTo(null)).kind, "restored");
            };
        },
    },
    {
        method: "SessionHistory.clear",
        growth: "linear",
        prepare: async (session, size) => {
            await addAsManyNodes(session, size);
            return () => {
                session.history.clear();
                assert.lengthOf(session.history.steps, 0);
            };
        },
    },
    // Project
    {
        method: "ProjectApi.rename",
        growth: "constant",
        prepare: (session) => Promise.resolve(() => session.project.rename("Renamed")),
    },
    {
        method: "ProjectApi.open",
        growth: "linear",
        prepare: async (session, size) => {
            const source = pathSession(size);
            everyNodeSet(source, size);
            await everyNodeLayer(source);
            const { text } = await source.project.save();
            source.dispose();
            return async () => {
                await session.project.open(text, { discard: true });
                await session.styles.settled();
            };
        },
    },
    // Runs, highlight color and playback
    {
        method: "RunsApi.move",
        growth: "linear",
        prepare: async (session) => {
            const run = await session.runs.start("louvain", {});
            await session.styles.settled();
            await everyNodeLayer(session);
            return async () => {
                await session.runs.move(run.runId, null);
                await session.styles.settled();
            };
        },
    },
    {
        method: "RunsApi.rename",
        growth: "constant",
        prepare: async (session) => {
            const run = await session.runs.start("louvain", {});
            await session.styles.settled();
            return async () => {
                await session.runs.rename(run.runId, "Groups");
            };
        },
    },
    {
        method: "StylesApi.setHighlightColor",
        growth: "constant",
        prepare: (session) =>
            Promise.resolve(() => {
                session.styles.setHighlightColor(BLUE);
            }),
    },
    {
        method: "StylesApi.switchFamily",
        growth: "linear",
        prepare: async (session) => {
            const id = await everyNodeLayer(session);
            return async () => {
                await session.styles.switchFamily(id, "node.fill", "gradient", {
                    set: { "node.gradientColors": `${BLUE} #ffffff` },
                });
                await session.styles.settled();
            };
        },
    },
    {
        method: "TimeApi.play",
        growth: "linear",
        prepare: async (session) => {
            await session.time.setField({ edges: { start: "w" } });
            // One step of a play: it opens the first window, and is paused once that step is shown.
            return () =>
                new Promise<void>((done) => {
                    const off = session.on("time:step", () => {
                        off();
                        session.time.pause();
                        done();
                    });
                    session.time.play({ motion: "steps", step: 10 });
                });
        },
    },
    // Loads that replace the graph with one of the same size
    {
        method: "SessionDataApi.generate",
        growth: "linear",
        prepare: (session, size) => Promise.resolve(() => session.data.generate("cycle", { n: size })),
    },
    {
        method: "SessionDataApi.loadDataset",
        growth: "linear",
        prepare: (session, size) => {
            const source = pathSession(size);
            const bytes = source.data.snapshot().toBytes();
            source.dispose();
            // A mirror answering from memory, never the network.
            vi.stubGlobal("fetch", (): Promise<Response> => Promise.resolve(new Response(bytes)));
            return Promise.resolve(() => session.data.loadDataset("scaling-path", { baseUrl: "https://mirror.test/" }));
        },
    },
    // Shaders, applied to a layer painting every node
    {
        method: "SessionShaders.add",
        growth: "linear",
        prepare: async (session) => {
            const layer = await everyNodeLayer(session);
            return async () => {
                assert.isTrue((await session.shaders.add(TINT, { apply: { layer } })).ok);
                await session.styles.settled();
            };
        },
    },
    {
        method: "SessionShaders.replace",
        growth: "linear",
        prepare: async (session) => {
            const layer = await everyNodeLayer(session);
            await session.shaders.add(TINT, { apply: { layer } });
            await session.styles.settled();
            return async () => {
                assert.isTrue((await session.shaders.replace("user/tint", TINT.replace("0.5", "0.25"))).ok);
                await session.styles.settled();
            };
        },
    },
    {
        method: "SessionShaders.remove",
        growth: "linear",
        prepare: async (session) => {
            const layer = await everyNodeLayer(session);
            await session.shaders.add(TINT, { apply: { layer } });
            await session.styles.settled();
            return async () => {
                await session.shaders.remove("user/tint");
                await session.styles.settled();
            };
        },
    },
    {
        method: "SessionShaders.approve",
        growth: "linear",
        prepare: async (session) => {
            const layer = await everyNodeLayer(session);
            // Text that arrives in content is held until the reader approves it.
            await session.shaders.add(TINT, { source: "content", apply: { layer } });
            await session.styles.settled();
            return async () => {
                assert.isTrue((await session.shaders.approve("user/tint")).ok);
                await session.styles.settled();
            };
        },
    },
    {
        method: "SessionShaders.fromCatalog",
        growth: "linear",
        prepare: async (session) => {
            // The project holds pearl's id with other text, so the pick copies pearl in under a fresh id.
            await session.styles.applyTemplate({
                version: 1,
                layers: [],
                shaders: [{ id: "pearl", text: TINT.replace('"user/tint"', '"pearl"') }],
            });
            await session.styles.settled();
            return async () => {
                assert.notStrictEqual(await session.shaders.fromCatalog("pearl"), "pearl");
                await session.styles.settled();
            };
        },
    },
];

describe("the session's mutating methods do work in proportion to their reach", () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        // Put back this file's default (the timeline on) after a case that switched more on.
    });
    for (const { method, growth, prepare } of CASES) {
        const reach = growth === "linear" ? "no more than linear in the graph" : "about the same at any size";
        it(`${method}: ${reach}`, async () => {
            await assertScalesLinearly(
                (size) =>
                    withConsumerStrictState(async () => {
                        const session = pathSession(size);
                        const call = await prepare(session, size);
                        const visits = await visitsDuring(call);
                        session.dispose();
                        return visits;
                    }),
                { sizes: SIZES, growth, counter: `elements visited by ${method}` },
            );
        });
    }
});
