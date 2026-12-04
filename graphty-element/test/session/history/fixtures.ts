/**
 * @file The round-trip fixtures: for every undoable op, one command per value of its argument's
 * discriminant, run, undone and redone by `round-trip.test.ts` (on a session) and
 * `test/browser/history-round-trip.test.ts` (on a real `Graph`, for fixtures tagged `renderer`).
 *
 * Both run them over the same small graph: nodes `n1`, `n2` and `n3`, edges `n1 -> n2` and
 * `n2 -> n3`, and a session that can run `degree` and `shortest-path`.
 *
 * The vocabulary test fails when an undoable op, or a value of its discriminant, has no fixture
 * here, and when an op that changes what is drawn has no fixture tagged `renderer`. A phase that
 * adds an op adds its fixtures (design/undo/undo-plan.md, "How to read this plan", rule 3).
 */

import type { LayerSpec } from "../../../src/catalog/types";
import { pageDefaultFeatures, setDefaultFeatures } from "../../../src/features/resolve";
import type { SessionCommand } from "../../../src/session/planning";
import type { GraphSession } from "../../../src/session/types";

/** One command whose round trip is checked. */
export interface RoundTripFixture {
    /** What the case is, for the test title. */
    readonly name: string;
    /** The command, run through `session.execute`. */
    readonly command: SessionCommand;
    /** The value of the command's discriminant it covers, for an op that has one. */
    readonly variant?: string;
    /** Where it runs: on a session, on a renderer, or both. */
    readonly tags: readonly ("session" | "renderer")[];
    /**
     * State to build before the command, as steps of their own. The round trip is checked from
     * the state after them.
     */
    readonly before?: (session: GraphSession) => Promise<void>;
    /** The experiments the command needs switched on; it is refused while they are off. */
    readonly features?: readonly string[];
}

/**
 * Run a fixture's case with the experiments it needs switched on, and put the page default back.
 * @param fixture - The fixture.
 * @param run - The case.
 * @returns What the case returns.
 */
export async function withFixtureFeatures<T>(fixture: RoundTripFixture, run: () => Promise<T>): Promise<T> {
    const before = pageDefaultFeatures();
    if (fixture.features !== undefined) {
        setDefaultFeatures([...before, ...fixture.features]);
    }
    try {
        return await run();
    } finally {
        setDefaultFeatures(before);
    }
}

/** A source of the source-steps experiment, its rows as read kept as copy `fixture-copy`. */
const STEPS_SOURCE = {
    id: "src_fixture",
    origin: { copy: "fixture-copy" },
    mapping: { nodes: { key: "id" }, edges: { source: "source", target: "target" } },
    kind: "file",
    label: "steps.csv",
    tables: [],
} as const;

/** The rows as read of {@link STEPS_SOURCE}. */
const STEPS_COPIES = {
    "fixture-copy": {
        nodes: [{ id: "s1", name: "one" }, { id: "s2" }],
        edges: [{ source: "s1", target: "s2" }],
    },
} as const;

/** The step adding {@link STEPS_SOURCE}. */
const STEPS_ADD: SessionCommand = {
    op: "data.steps-set",
    edit: { kind: "add", source: STEPS_SOURCE },
    copies: STEPS_COPIES,
};

/**
 * Add {@link STEPS_SOURCE} before a fixture.
 * @param session - The session.
 */
async function stepsSource(session: GraphSession): Promise<void> {
    await session.execute(STEPS_ADD);
}

/** A second source, staged: node rows meeting {@link STEPS_SOURCE}'s keys. */
const STAGED_SOURCE = {
    id: "src_b",
    origin: { copy: "fixture-copy-b" },
    mapping: { nodes: { key: "id" } },
    kind: "file",
    label: "b.csv",
    tables: [],
} as const;

/**
 * Add {@link STEPS_SOURCE} and stage {@link STAGED_SOURCE} before a fixture.
 * @param session - The session.
 */
async function stepsAndStaged(session: GraphSession): Promise<void> {
    await stepsSource(session);
    await session.execute({
        op: "data.steps-set",
        edit: { kind: "add", source: STAGED_SOURCE, staged: true },
        copies: { "fixture-copy-b": { nodes: [{ id: "s1", name: "uno" }] } },
    });
}

/**
 * One act's fixture.
 * @param variant - The act.
 * @param act - The act's command payload.
 * @param before - What runs first.
 * @returns The fixture.
 */
function actFixture(
    variant: string,
    act: Extract<SessionCommand, { op: "data.steps-set" }>["edit"],
    before: (session: GraphSession) => Promise<void> = stepsSource,
): RoundTripFixture {
    return {
        name: `data.steps-set: the ${variant} act`,
        variant,
        tags: ["session", "renderer"],
        features: ["source-steps"],
        before,
        command: { op: "data.steps-set", edit: act },
    };
}

/** The `data.steps-set` fixtures: one per edit kind and act. */
const STEPS_FIXTURES: readonly RoundTripFixture[] = [
    actFixture(
        "merge",
        {
            kind: "act",
            act: { act: "merge", options: { from: { source: "src_b", field: "id" }, into: { source: "src_fixture" } } },
        },
        stepsAndStaged,
    ),
    actFixture(
        "connect",
        {
            kind: "act",
            act: {
                act: "connect",
                options: { from: { source: "src_b", field: "id" }, into: { source: "src_fixture" } },
            },
        },
        stepsAndStaged,
    ),
    actFixture("extract", {
        kind: "act",
        act: { act: "extract", source: "src_fixture", options: { column: "target", space: "other" } },
    }),
    actFixture("link", {
        kind: "act",
        act: { act: "link", options: { source: "src_fixture", columns: ["target"] } },
    }),
    actFixture("move-columns", {
        kind: "act",
        act: { act: "move-columns", source: "src_fixture", options: { columns: ["target"], to: "source" } },
    }),
    actFixture("rename", {
        kind: "act",
        act: { act: "rename", rename: { source: "src_fixture", table: "nodes", from: "name", to: "label" } },
    }),
    actFixture("pick", {
        kind: "act",
        act: {
            act: "pick",
            id: "edit_p",
            ref: { space: "source:src_fixture", key: "s1" },
            column: "name",
            source: "src_fixture",
        },
    }),
    actFixture("remove-step", { kind: "act", act: { act: "remove-step", index: 0 } }),
    actFixture("set-step-off", { kind: "act", act: { act: "set-step-off", index: 0, off: true } }),
    actFixture("add-staged", { kind: "act", act: { act: "add-staged", source: "src_b" } }, stepsAndStaged),
    actFixture(
        "set-mapping",
        { kind: "act", act: { act: "set-mapping", source: "src_b", patch: { type: "thing" } } },
        stepsAndStaged,
    ),
    {
        name: "data.steps-set: a source added with join.add",
        variant: "add",
        tags: ["session", "renderer"],
        features: ["source-steps"],
        command: STEPS_ADD,
    },
    {
        name: "data.steps-set: the whole value set, a source and its step",
        variant: "set",
        tags: ["session", "renderer"],
        features: ["source-steps"],
        command: {
            op: "data.steps-set",
            edit: {
                kind: "set",
                value: {
                    sources: { [STEPS_SOURCE.id]: STEPS_SOURCE },
                    steps: [{ op: "join.add", source: STEPS_SOURCE.id }],
                    types: [],
                    reader: [],
                },
            },
            copies: STEPS_COPIES,
        },
    },
    {
        name: "data.steps-set: a saved value restored over the graph a file embedded",
        variant: "restore",
        tags: ["session", "renderer"],
        features: ["source-steps"],
        command: {
            op: "data.steps-set",
            edit: {
                kind: "restore",
                value: {
                    sources: { [STEPS_SOURCE.id]: STEPS_SOURCE },
                    steps: [{ op: "join.add", source: STEPS_SOURCE.id }],
                    types: [],
                    reader: [],
                    build: "01JZ0000000000000000000003",
                },
            },
            copies: STEPS_COPIES,
        },
    },
    {
        name: "data.steps-set: reader edits add a node and an edge and edit a built node",
        variant: "reader",
        tags: ["session", "renderer"],
        features: ["source-steps"],
        before: stepsSource,
        command: {
            op: "data.steps-set",
            edit: {
                kind: "reader",
                ops: [
                    { id: "edit_1", op: "add", node: { space: "source:reader", key: "s9" }, columns: { id: "s9" } },
                    {
                        id: "edit_2",
                        op: "add-edge",
                        edge: { load: "reader", key: "edit_2" },
                        from: { space: "source:reader", key: "s9" },
                        to: { space: "source:src_fixture", key: "s1" },
                    },
                    {
                        id: "edit_3",
                        op: "edit",
                        node: { space: "source:src_fixture", key: "s2" },
                        column: "name",
                        value: "two",
                    },
                ],
            },
        },
    },
    {
        name: "data.steps-set: a reader edit taken back",
        variant: "remove-edit",
        tags: ["session", "renderer"],
        features: ["source-steps"],
        before: async (session) => {
            await stepsSource(session);
            await session.execute({
                op: "data.steps-set",
                edit: {
                    kind: "reader",
                    ops: [{ id: "edit_r", op: "remove", node: { space: "source:src_fixture", key: "s1" } }],
                },
            });
        },
        command: { op: "data.steps-set", edit: { kind: "remove-edit", id: "edit_r" } },
    },
    {
        name: "data.steps-set: a source removed with its step",
        variant: "remove-source",
        tags: ["session", "renderer"],
        features: ["source-steps"],
        before: stepsSource,
        command: { op: "data.steps-set", edit: { kind: "remove-source", id: STEPS_SOURCE.id } },
    },
    {
        name: "data.steps-set: a source's copy swapped for newer rows",
        variant: "replace-copy",
        tags: ["session", "renderer"],
        features: ["source-steps"],
        before: stepsSource,
        command: {
            op: "data.steps-set",
            edit: { kind: "replace-copy", id: STEPS_SOURCE.id, copy: "fixture-copy-2", label: "newer.csv" },
            copies: {
                "fixture-copy-2": {
                    nodes: [{ id: "s1", name: "uno" }, { id: "s3" }],
                    edges: [{ source: "s1", target: "s3" }],
                },
            },
        },
    },
    {
        name: "data.steps-set: a reader edit whose source moved, kept",
        variant: "settle-edit",
        tags: ["session", "renderer"],
        features: ["source-steps"],
        before: async (session) => {
            await stepsSource(session);
            await session.execute({
                op: "data.steps-set",
                edit: {
                    kind: "reader",
                    ops: [
                        {
                            id: "edit_s",
                            op: "edit",
                            node: { space: "source:src_fixture", key: "s1" },
                            column: "name",
                            value: "mine",
                            was: "one",
                        },
                    ],
                },
            });
            await session.execute({
                op: "data.steps-set",
                edit: { kind: "replace-copy", id: STEPS_SOURCE.id, copy: "fixture-copy-3" },
                copies: {
                    "fixture-copy-3": {
                        ...STEPS_COPIES["fixture-copy"],
                        nodes: [{ id: "s1", name: "uno" }, { id: "s2" }],
                    },
                },
            });
        },
        command: { op: "data.steps-set", edit: { kind: "settle-edit", id: "edit_s", choice: "keep" } },
    },
    {
        name: "data.steps-set: a held step given the column that took the vanished one's place",
        variant: "resolve-step",
        tags: ["session", "renderer"],
        features: ["source-steps"],
        before: async (session) => {
            await stepsSource(session);
            await session.execute({
                op: "data.steps-set",
                edit: { kind: "replace-copy", id: STEPS_SOURCE.id, copy: "fixture-copy-4" },
                copies: {
                    "fixture-copy-4": {
                        nodes: [{ ident: "s1", name: "one" }, { ident: "s2" }],
                        edges: [{ source: "s1", target: "s2" }],
                    },
                },
            });
        },
        command: { op: "data.steps-set", edit: { kind: "resolve-step", index: 0, column: "ident" } },
    },
    {
        name: "data.steps-set: a type declared",
        variant: "declare-type",
        tags: ["session", "renderer"],
        features: ["source-steps"],
        before: stepsSource,
        command: {
            op: "data.steps-set",
            edit: {
                kind: "declare-type",
                entry: { name: "thing", kind: "node", rules: [{ source: "src_fixture" }] },
            },
        },
    },
];

/** Both twins run every style and visibility fixture. */
const BOTH = ["session", "renderer"] as const;

/** A text annotation the annotation fixtures write. */
const FIXTURE_ANNOTATION = {
    id: "fixture-note",
    kind: "text",
    layer: "foreground",
    z: 0,
    rotation: 0,
    text: "fixture note",
    at: { x: 0, y: 0 },
    anchor: "center",
    fontSize: 12,
    fontFamily: "sans-serif",
    bold: false,
    italic: false,
    color: "#000000",
    opacity: 1,
} as const;

/**
 * A node layer a fixture adds. Its id is minted from its name: "Fixture A" is `fixture-a_1`.
 * @param name - The layer's name.
 * @param color - The color it paints every node.
 * @returns The specification.
 */
function nodeLayer(name: string, color: string): LayerSpec {
    return { name, target: "node", selector: { match: "everything" }, set: { "node.color": color } };
}

/**
 * Add layers, each as a step of its own, and wait for the picture.
 * @param specs - The layers.
 * @returns The fixture's `before`.
 */
function withLayers(...specs: LayerSpec[]): (session: GraphSession) => Promise<void> {
    return async (session) => {
        for (const spec of specs) {
            await session.styles.add(spec);
        }
    };
}

/**
 * Run an algorithm without the layers it would paint by itself, and wait for everything.
 * @param session - The session.
 * @param algorithm - What to run.
 * @param as - The run's id.
 * @param params - Its parameters.
 */
async function runQuietly(
    session: GraphSession,
    algorithm: string,
    as: string,
    params: Readonly<Record<string, unknown>> = {},
): Promise<void> {
    await session.runs.start(algorithm, params, { as, style: false });
    await session.styles.settled();
}

/** The id the fixture set below is minted: the slug of its name. */
const FIXTURE_SET = "set_fixture-set";

/**
 * Keep the fixture set, nodes `n1` and `n2`, as a step of its own.
 * @param session - The session.
 */
async function withFixtureSet(session: GraphSession): Promise<void> {
    await session.execute({
        op: "set.create",
        name: "Fixture set",
        definition: { kind: "fixed", nodes: ["n1", "n2"], reading: "induced" },
    });
}

/** The note the note fixtures edit: its id is minted, so it is known once `withFixtureNote` ran. */
const FIXTURE_NOTE = { id: "" };

/**
 * Write the fixture note, about node `n1`, as a step of its own.
 * @param session - The session.
 */
async function withFixtureNote(session: GraphSession): Promise<void> {
    FIXTURE_NOTE.id = session.notes.add({ text: "Fixture note", targets: [{ node: "n1" }] });
    await Promise.resolve();
}

/** A 5 by 5 PNG a skybox can be built from without a network. */
export const SKYBOX_PNG =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAUAAAAFCAYAAACNbyblAAAAHElEQVQI12P4//8/w38GIAXDIBKE0DHxgljNBAAO9TXL0Y4OHwAAAABJRU5ErkJggg==";

/**
 * Set a label path, then add a layer, so the next settings edit is a step of its own rather than
 * a merge into this one.
 * @param session - The session.
 */
async function labelledThenLayer(session: GraphSession): Promise<void> {
    await session.config.set({ data: { knownFields: { nodeLabelPath: "name" } } });
    await session.styles.add(nodeLayer("Fixture A", "#ff0000"));
}

/** A small graph document the JSON data source reads, for the import fixtures. */
const IMPORTED = JSON.stringify({
    nodes: [{ id: "a", label: "A" }, { id: "b" }],
    edges: [{ src: "a", dst: "b" }],
});

/** Every fixture. */
export const FIXTURES: readonly RoundTripFixture[] = [
    {
        name: "data.apply add-nodes",
        variant: "add-nodes",
        tags: BOTH,
        command: { op: "data.apply", mutation: { kind: "add-nodes", records: [{ id: "n4", name: "four" }] } },
    },
    {
        name: "data.apply add-edges",
        variant: "add-edges",
        tags: BOTH,
        command: {
            op: "data.apply",
            mutation: { kind: "add-edges", records: [{ src: "n3", dst: "n1", kind: "back" }] },
        },
    },
    {
        name: "data.apply add-edges folding a repeat into the edge it repeats",
        variant: "add-edges",
        tags: ["session"],
        command: {
            op: "data.apply",
            mutation: { kind: "add-edges", records: [{ src: "n1", dst: "n2", weight: 3 }], repeated: "sum" },
        },
    },
    {
        name: "data.apply set-attributes",
        variant: "set-attributes",
        tags: BOTH,
        command: {
            op: "data.apply",
            mutation: { kind: "set-attributes", target: "node", ids: ["n1", "n2"], values: { type: "hub" } },
        },
    },
    {
        name: "data.apply update-rows on nodes",
        variant: "update-rows",
        tags: BOTH,
        command: {
            op: "data.apply",
            mutation: { kind: "update-rows", target: "node", rows: [{ id: "n3", values: { name: "three", t: 4 } }] },
        },
    },
    {
        name: "data.apply update-rows on edges",
        variant: "update-rows",
        tags: BOTH,
        command: {
            op: "data.apply",
            mutation: { kind: "update-rows", target: "edge", rows: [{ id: "1", values: { kind: "next" } }] },
        },
    },
    {
        name: "data.apply remove-nodes from the middle",
        variant: "remove-nodes",
        tags: BOTH,
        command: { op: "data.apply", mutation: { kind: "remove-nodes", ids: ["n2"] } },
    },
    {
        name: "data.apply remove-edges",
        variant: "remove-edges",
        tags: BOTH,
        command: { op: "data.apply", mutation: { kind: "remove-edges", ids: ["0"] } },
    },
    {
        name: "data.issues",
        tags: BOTH,
        command: {
            op: "data.issues",
            state: {
                facts: {
                    s1: {
                        unknownEnds: ["n9"],
                        repeatedIds: [],
                        blankIds: { nodes: 0, edges: 0, examples: [] },
                        refusedRows: [{ line: 4, issue: "E_CSV_FIELD_COUNT" }],
                    },
                },
                ignored: ["refused-row"],
                kept: [],
            },
        },
    },
    {
        name: "data.import replacing the graph",
        variant: "replace",
        tags: BOTH,
        command: { op: "data.import", source: { type: "json", config: { data: IMPORTED } }, mode: "replace" },
    },
    {
        name: "data.import merging into the graph",
        variant: "merge",
        tags: BOTH,
        command: { op: "data.import", source: { type: "json", config: { data: IMPORTED } }, mode: "merge" },
    },
    {
        name: "data.import-source: rows a network source load read, replacing the graph",
        variant: "replace",
        tags: BOTH,
        command: {
            op: "data.import-source",
            source: { type: "source:people", config: { team: "core" }, name: "People" },
            mode: "replace",
            held: {
                nodes: [{ id: "ana", name: "Ana" }, { id: "bo" }],
                edges: [{ source: "ana", target: "bo" }],
                declaredDirection: null,
                errors: [],
                errorLimit: 100,
                idPath: "id",
                source: "source",
                target: "target",
            },
        },
    },
    {
        name: "data.import-source merging, updating the nodes already there",
        variant: "merge",
        tags: BOTH,
        command: {
            op: "data.import-source",
            source: { type: "source:people", config: { team: "core" } },
            mode: "merge",
            existing: "update",
            held: {
                nodes: [{ id: "n1", name: "renamed" }, { id: "cy" }],
                edges: [{ source: "n1", target: "cy" }],
                declaredDirection: null,
                errors: [],
                errorLimit: 100,
                idPath: "id",
                source: "source",
                target: "target",
            },
        },
    },
    ...STEPS_FIXTURES,
    {
        name: "data.expand: a fetched neighbourhood, one edge of it already held",
        tags: BOTH,
        command: {
            op: "data.expand",
            seed: "n3",
            nodes: [{ id: "n5", name: "five" }],
            edges: [
                { src: "n3", dst: "n5" },
                { src: "n2", dst: "n3" },
            ],
        },
    },
    {
        name: "data.source-expand: a source neighbourhood merged, one node already held",
        tags: BOTH,
        command: {
            op: "data.source-expand",
            key: "load-1/x1",
            seeds: ["n3"],
            nodes: [{ id: "n6", name: "six", "_source.loads": ["load-1/x1"], "_source.expansion": "none" }],
            updates: [{ id: "n3", values: { "_source.loads": ["load-1"], "_source.expansion": "complete" } }],
            edges: [
                { source: "n3", target: "n6", "_source.loads": ["load-1/x1"] },
                { source: "n2", target: "n3" },
            ],
            layout: "none",
        },
    },
    {
        name: "data.collapse: what one node's expansions brought, removed",
        tags: BOTH,
        command: {
            op: "data.collapse",
            seed: "n3",
            nodes: ["n1"],
            edges: [],
            update: { id: "n3", values: { "_source.expansion": "none" } },
        },
    },
    {
        name: "batch: nodes and edges as one step",
        tags: BOTH,
        command: {
            op: "batch",
            label: "Grew the graph",
            steps: [
                { op: "data.apply", mutation: { kind: "add-nodes", records: [{ id: "n4" }] } },
                { op: "data.apply", mutation: { kind: "add-edges", records: [{ src: "n3", dst: "n4" }] } },
            ],
        },
    },
    {
        name: "data.apply clear",
        variant: "clear",
        tags: BOTH,
        command: { op: "data.apply", mutation: { kind: "clear" } },
    },
    {
        name: "algo.run: the run, its result and the layer it paints",
        tags: BOTH,
        command: { op: "algo.run", algorithm: "degree", as: "fixture-deg" },
    },
    {
        name: "algo.run applying its suggested styles over a layer that would suppress them",
        tags: BOTH,
        before: withLayers(nodeLayer("Fixture A", "#ff0000")),
        command: { op: "algo.run", algorithm: "degree", as: "fixture-deg", applySuggestedStyles: true },
    },
    {
        // The plugin is registered by test/helpers/legacyPlugins.ts; only a renderer constructs one.
        name: "algo.legacy: a plugin writing results onto nodes, edges and the graph",
        tags: ["renderer"],
        command: { op: "algo.legacy", namespace: "fixture", type: "write-everywhere" },
    },
    {
        name: "algo.remove: a run and the layer bound to it",
        tags: BOTH,
        before: async (session) => {
            await session.runs.start("degree", {}, { as: "deg" });
            await session.styles.settled();
        },
        command: { op: "algo.remove", runId: "deg" },
    },
    {
        name: "algo.move: a run's layers to the top of the stack",
        tags: BOTH,
        before: async (session) => {
            await session.runs.start("degree", {}, { as: "deg" });
            await session.styles.add(nodeLayer("Fixture above", "#00ff00"));
            await session.styles.settled();
        },
        command: { op: "algo.move", runId: "deg", before: null },
    },
    {
        name: "algo.rename: a run given the reader's own name",
        tags: BOTH,
        before: async (session) => {
            await session.runs.start("degree", {}, { as: "deg" });
            await session.styles.settled();
        },
        command: { op: "algo.rename", runId: "deg", name: "Connections" },
    },
    {
        name: "style.patch add",
        variant: "add",
        tags: BOTH,
        command: { op: "style.patch", action: "add", spec: nodeLayer("Fixture A", "#ff0000") },
    },
    {
        name: "style.patch update",
        variant: "update",
        tags: BOTH,
        before: withLayers(nodeLayer("Fixture A", "#ff0000")),
        command: {
            op: "style.patch",
            action: "update",
            id: "fixture-a_1",
            patch: { set: { "node.color": "#00ff00" } },
        },
    },
    {
        name: "style.patch remove",
        variant: "remove",
        tags: BOTH,
        before: withLayers(nodeLayer("Fixture A", "#ff0000")),
        command: { op: "style.patch", action: "remove", id: "fixture-a_1" },
    },
    {
        name: "style.patch move",
        variant: "move",
        tags: BOTH,
        before: withLayers(nodeLayer("Fixture A", "#ff0000"), nodeLayer("Fixture B", "#0000ff")),
        command: { op: "style.patch", action: "move", id: "fixture-a_1", before: null },
    },
    {
        name: "style.patch removeBySource",
        variant: "removeBySource",
        tags: BOTH,
        before: withLayers(nodeLayer("Fixture A", "#ff0000"), nodeLayer("Fixture B", "#0000ff")),
        command: { op: "style.patch", action: "removeBySource", ids: ["fixture-a_1", "fixture-b_1"] },
    },
    {
        name: "style.patch highlight",
        variant: "highlight",
        tags: BOTH,
        before: (session) => runQuietly(session, "shortest-path", "route", { source: "n1", target: "n3" }),
        command: { op: "style.patch", action: "highlight", spec: { run: "route" } },
    },
    {
        name: "style.patch mark",
        variant: "mark",
        tags: BOTH,
        before: (session) => runQuietly(session, "shortest-path", "route", { source: "n1", target: "n3" }),
        command: {
            op: "style.patch",
            action: "mark",
            spec: { run: "route", set: { "node.color": "#D55E00", "edge.color": "#D55E00" } },
        },
    },
    {
        name: "style.patch resolveToStatic",
        variant: "resolveToStatic",
        tags: BOTH,
        before: async (session) => {
            await runQuietly(session, "degree", "deg");
            await session.styles.encode({ run: "deg", channel: "node.color", name: "Fixture encoding" });
        },
        command: { op: "style.patch", action: "resolveToStatic", id: "fixture-encoding_1", channel: "node.color" },
    },
    {
        name: "style.patch addRow",
        variant: "addRow",
        tags: BOTH,
        before: withLayers(nodeLayer("Fixture A", "#ff0000")),
        command: {
            op: "style.patch",
            action: "addRow",
            spec: { name: "Fixture row", target: "both", selector: { match: "everything" }, set: { color: "#00ff00" } },
        },
    },
    {
        name: "style.patch writeRow",
        variant: "writeRow",
        tags: BOTH,
        before: async (session) => {
            await session.styles.addRow({
                name: "Fixture row",
                target: "both",
                selector: { match: "everything" },
                set: { color: "#00ff00" },
            });
        },
        command: { op: "style.patch", action: "writeRow", id: "fixture-row_2", write: { set: { width: 2 } } },
    },
    {
        name: "style.patch addFolder",
        variant: "addFolder",
        tags: BOTH,
        before: withLayers(nodeLayer("Fixture A", "#ff0000")),
        command: { op: "style.patch", action: "addFolder", name: "Fixture folder" },
    },
    {
        name: "style.patch savePalette",
        variant: "savePalette",
        tags: BOTH,
        before: withLayers(nodeLayer("Fixture A", "#ff0000")),
        command: {
            op: "style.patch",
            action: "savePalette",
            palette: { name: "Fixture palette", colors: ["#000000", "#ffffff"] },
        },
    },
    {
        name: "style.patch removeSavedPalette",
        variant: "removeSavedPalette",
        tags: BOTH,
        before: async (session) => {
            await session.styles.savePalette({ name: "Fixture palette", colors: ["#000000", "#ffffff"] });
        },
        command: { op: "style.patch", action: "removeSavedPalette", id: "palette-1" },
    },
    {
        name: "style.patch renameRow",
        variant: "renameRow",
        tags: BOTH,
        before: withLayers(nodeLayer("Fixture A", "#ff0000")),
        command: { op: "style.patch", action: "renameRow", id: "fixture-a_1", name: "Renamed" },
    },
    {
        name: "style.patch moveRow: a layer into a folder",
        variant: "moveRow",
        tags: BOTH,
        before: async (session) => {
            await session.styles.add(nodeLayer("Fixture A", "#ff0000"));
            await session.styles.add(nodeLayer("Fixture B", "#0000ff"));
            await session.styles.addFolder("Fixture folder", { index: 0 });
        },
        command: {
            op: "style.patch",
            action: "moveRow",
            id: "fixture-b_1",
            to: { parent: "folder:fixture-folder_1" },
        },
    },
    {
        name: "style.patch pinRow",
        variant: "pinRow",
        tags: BOTH,
        before: withLayers(nodeLayer("Fixture A", "#ff0000"), nodeLayer("Fixture B", "#0000ff")),
        command: { op: "style.patch", action: "pinRow", id: "fixture-a_1", pin: "top" },
    },
    {
        name: "style.patch lockRow",
        variant: "lockRow",
        tags: BOTH,
        before: withLayers(nodeLayer("Fixture A", "#ff0000")),
        command: { op: "style.patch", action: "lockRow", id: "fixture-a_1", locked: true },
    },
    {
        name: "style.patch hideRow",
        variant: "hideRow",
        tags: BOTH,
        before: withLayers(nodeLayer("Fixture A", "#ff0000")),
        command: { op: "style.patch", action: "hideRow", id: "fixture-a_1", hidden: true },
    },
    {
        name: "style.patch deleteRow: a folder and its layer",
        variant: "deleteRow",
        tags: BOTH,
        before: async (session) => {
            await session.styles.add(nodeLayer("Fixture A", "#ff0000"));
            const folder = await session.styles.addFolder("Fixture folder");
            await session.styles.moveRow("fixture-a_1", { parent: folder.id });
        },
        command: { op: "style.patch", action: "deleteRow", id: "folder:fixture-folder_1" },
    },
    {
        name: "style.patch duplicateRow",
        variant: "duplicateRow",
        tags: BOTH,
        before: withLayers(nodeLayer("Fixture A", "#ff0000")),
        command: { op: "style.patch", action: "duplicateRow", id: "fixture-a_1" },
    },
    {
        name: "style.patch addDefaultRows",
        variant: "addDefaultRows",
        tags: BOTH,
        command: { op: "style.patch", action: "addDefaultRows" },
    },
    {
        name: "style.encode",
        tags: BOTH,
        before: (session) => runQuietly(session, "degree", "deg"),
        command: { op: "style.encode", spec: { run: "deg", channel: "node.color", name: "Fixture encoding" } },
    },
    {
        name: "style.template",
        tags: BOTH,
        command: {
            op: "style.template",
            document: { version: 1, layers: [nodeLayer("Fixture T", "#00ffff")] },
            templateId: "fixture-template",
        },
    },
    {
        name: "visibility.set",
        tags: BOTH,
        // Only n2 has degree 2, so n1 and n3 are hidden, with both edges.
        command: { op: "visibility.set", filter: { kind: "degree", min: 2 } },
    },
    {
        name: "visibility.set clears a filter",
        tags: BOTH,
        // The layer ends the filter step, so clearing it is a step of its own, not a merge.
        before: async (session) => {
            await session.visibility.set({ kind: "degree", min: 2 });
            await session.styles.add(nodeLayer("Fixture A", "#ff0000"));
        },
        command: { op: "visibility.set", filter: null },
    },
    {
        name: "visibility.steps: add a step",
        tags: BOTH,
        command: { op: "visibility.steps", steps: [{ id: "s1", on: true, rule: { kind: "degree", min: 2 } }] },
    },
    {
        name: "visibility.steps: switch a step off",
        tags: BOTH,
        before: async (session) => {
            await session.visibility.setSteps([{ id: "s1", on: true, rule: { kind: "degree", min: 2 } }]);
        },
        command: { op: "visibility.steps", steps: [{ id: "s1", on: false, rule: { kind: "degree", min: 2 } }] },
    },
    {
        name: "visibility.steps: edit a step",
        tags: BOTH,
        before: async (session) => {
            await session.visibility.setSteps([{ id: "s1", on: true, rule: { kind: "degree", min: 2 } }]);
        },
        command: { op: "visibility.steps", steps: [{ id: "s1", on: true, rule: { kind: "degree", min: 1 } }] },
    },
    {
        name: "visibility.steps: remove a step",
        tags: BOTH,
        before: async (session) => {
            await session.visibility.setSteps([{ id: "s1", on: true, rule: { kind: "degree", min: 2 } }]);
        },
        command: { op: "visibility.steps", steps: [] },
    },
    {
        name: "visibility.conditions: add a keep, an exclude and a select condition",
        tags: BOTH,
        command: {
            op: "visibility.conditions",
            conditions: [
                { id: "c1", on: true, effect: "keep", rule: { kind: "degree", min: 1 } },
                { id: "c2", on: true, effect: "exclude", rule: { kind: "degree", min: 2 } },
                { id: "c3", on: true, effect: "select", rule: { kind: "degree", min: 1 } },
            ],
        },
    },
    {
        name: "visibility.conditions: change a condition's effect",
        tags: BOTH,
        before: async (session) => {
            await session.visibility.setConditions([{ id: "c1", effect: "keep", rule: { kind: "degree", min: 2 } }]);
        },
        command: {
            op: "visibility.conditions",
            conditions: [{ id: "c1", on: true, effect: "exclude", rule: { kind: "degree", min: 2 } }],
        },
    },
    {
        name: "visibility.playback",
        tags: BOTH,
        command: { op: "visibility.playback", playback: { mode: "cumulative", step: "week", results: "keep" } },
    },
    {
        name: "visibility.window",
        tags: BOTH,
        command: { op: "visibility.window", window: { attribute: "data.t", from: 0, to: 10 } },
    },
    {
        name: "visibility.context",
        tags: BOTH,
        before: async (session) => {
            await session.visibility.set({ kind: "degree", min: 2 });
        },
        command: { op: "visibility.context", show: true },
    },
    {
        name: "visibility.hide",
        tags: BOTH,
        command: { op: "visibility.hide", ids: ["n1"], hidden: true },
    },
    {
        name: "set.create: a fixed set",
        tags: ["session"],
        command: {
            op: "set.create",
            name: "Fixture set",
            definition: { kind: "fixed", nodes: ["n1", "n2"], reading: "induced" },
        },
    },
    {
        name: "set.create: a rule set",
        tags: ["session"],
        command: {
            op: "set.create",
            name: "Fixture rule",
            definition: { kind: "rule", where: { kind: "degree", min: 2 }, reading: "induced" },
        },
    },
    {
        name: "set.rename",
        tags: ["session"],
        before: withFixtureSet,
        command: { op: "set.rename", id: FIXTURE_SET, name: "Renamed set" },
    },
    {
        name: "set.redefine",
        tags: ["session"],
        before: withFixtureSet,
        command: {
            op: "set.redefine",
            id: FIXTURE_SET,
            definition: { kind: "fixed", nodes: ["n3"], reading: "induced" },
        },
    },
    {
        name: "set.members: add",
        tags: ["session"],
        before: withFixtureSet,
        command: { op: "set.members", id: FIXTURE_SET, add: { nodes: ["n3"] } },
    },
    {
        name: "set.members: remove",
        tags: ["session"],
        before: withFixtureSet,
        command: { op: "set.members", id: FIXTURE_SET, remove: { nodes: ["n1"] } },
    },
    {
        name: "set.remove",
        tags: ["session"],
        before: withFixtureSet,
        command: { op: "set.remove", id: FIXTURE_SET },
    },
    {
        name: "set.restore",
        tags: ["session"],
        before: async (session) => {
            await withFixtureSet(session);
            await session.execute({ op: "set.remove", id: FIXTURE_SET });
        },
        command: { op: "set.restore", id: FIXTURE_SET },
    },
    {
        name: "note.add",
        tags: ["session"],
        before: async (session) => {
            await session.config.set({ author: "Fixture author" });
            await session.runs.start("degree", undefined, { as: "deg", style: false });
        },
        command: {
            op: "note.add",
            note: {
                text: "A fixture note\nover two lines",
                targets: [
                    { node: "n1" },
                    { edge: { source: "n1", target: "n2", ordinal: 0, among: 1 } },
                    { graph: true },
                ],
                cites: [{ result: "deg" }],
                mediaType: "text/markdown",
                extensions: { "com.example.fixture": { done: true } },
            },
        },
    },
    {
        name: "note.update",
        tags: ["session"],
        before: withFixtureNote,
        command: {
            op: "note.update",
            get id() {
                return FIXTURE_NOTE.id;
            },
            patch: { text: "Edited fixture note", targets: [{ node: "n2" }], mediaType: "text/plain" },
        },
    },
    {
        name: "note.remove",
        tags: ["session"],
        before: withFixtureNote,
        command: {
            op: "note.remove",
            get id() {
                return FIXTURE_NOTE.id;
            },
        },
    },
    {
        name: "note.merge",
        tags: ["session"],
        before: withFixtureNote,
        command: {
            op: "note.merge",
            // A getter, because the held fixture note's id is minted when the fixture runs; the
            // document it returns is plain JSON, as mergeDocument requires.
            get document() {
                return {
                    kind: "graphty-notes",
                    version: 1,
                    name: "Fixture notes",
                    notes: [
                        {
                            id: "note_fixture-merged",
                            time: "2026-10-01T09:00:00.000Z",
                            targets: [{ node: "n1" }, { filterStep: "s1" }],
                            text: "A merged fixture note",
                            author: "Someone else",
                        },
                        // The held fixture note's id with other content: kept both, under a new id.
                        {
                            id: FIXTURE_NOTE.id,
                            time: "2026-10-01T09:00:00.000Z",
                            targets: [{ node: "n2" }],
                            text: "Another version",
                        },
                    ],
                };
            },
        },
    },
    {
        name: "data.declare",
        tags: BOTH,
        command: {
            op: "data.declare",
            column: { kind: "node", name: "name" },
            declaration: { measurement: "ordinal", order: ["a", "b"] },
        },
    },
    {
        name: "data.setSource",
        tags: ["session"],
        before: async (session) => {
            await session.data.import({ type: "json", config: { data: IMPORTED }, name: "first.json" });
        },
        command: { op: "data.setSource", source: { type: "json", name: "Renamed" } },
    },
    {
        name: "data.label",
        tags: BOTH,
        command: { op: "data.label", path: "data.name", value: "a", label: "Alpha" },
    },
    {
        name: "shader.set",
        tags: BOTH,
        command: {
            op: "shader.set",
            id: "user/fixture",
            text: "vec4 shade(NodeInput n) { return n.color; }",
        },
    },
    {
        name: "font.set",
        tags: ["session"],
        command: {
            op: "font.set",
            family: "Fixture Font",
            font: {
                family: "Fixture Font",
                sha256: "0".repeat(64),
                format: "woff2",
                byteLength: 4,
                data: "d09GMg==",
            },
        },
    },
    {
        name: "asset.defaults",
        tags: BOTH,
        command: { op: "asset.defaults", id: "asset:fixture", patch: { style: { "node.modelTurn": 90 } } },
    },
    {
        name: "data.columns",
        tags: BOTH,
        command: {
            op: "data.columns",
            settings: { hidden: ["node:name"], types: { "node:name": "category" }, renamed: {} },
        },
    },
    {
        name: "data.derive",
        tags: BOTH,
        command: {
            op: "data.derive",
            columns: [{ kind: "node", name: "copied", expression: "data.name" }],
            nodes: [{ id: "n1", values: { copied: "one" } }],
            column: { kind: "node", name: "copied" },
        },
    },
    {
        name: "annotations.set",
        tags: BOTH,
        command: {
            op: "annotations.set",
            annotations: [FIXTURE_ANNOTATION],
            scale: 2,
        },
    },
    {
        name: "annotations.patch add",
        variant: "add",
        tags: BOTH,
        command: { op: "annotations.patch", action: "add", annotation: FIXTURE_ANNOTATION },
    },
    {
        name: "annotations.patch update",
        variant: "update",
        tags: BOTH,
        before: (session) => session.annotations.add(FIXTURE_ANNOTATION),
        command: { op: "annotations.patch", action: "update", id: FIXTURE_ANNOTATION.id, patch: { text: "changed" } },
    },
    {
        name: "annotations.patch remove",
        variant: "remove",
        tags: BOTH,
        before: (session) => session.annotations.add(FIXTURE_ANNOTATION),
        command: { op: "annotations.patch", action: "remove", id: FIXTURE_ANNOTATION.id },
    },
    {
        name: "view.save",
        tags: ["session"],
        command: { op: "view.save", views: [{ name: "Fixture view", camera: { zoom: 2, pan: { x: 1, y: 2 } } }] },
    },
    {
        name: "view.save following a camera view with a key, taking the key",
        variant: "following",
        tags: ["session"],
        before: (session) => session.views.save([{ name: "Keyed view", camera: { zoom: 2 }, key: "7" }]),
        command: { op: "view.save", views: [{ name: "Fixture view", follows: "topView", key: "7" }] },
    },
    {
        name: "view.key",
        tags: ["session"],
        before: (session) =>
            session.views.save([
                { name: "Fixture view", camera: { zoom: 2 } },
                { name: "Keyed view", camera: { zoom: 3 }, key: "7" },
            ]),
        command: { op: "view.key", name: "Fixture view", key: "7" },
    },
    {
        name: "view.starting",
        tags: ["session"],
        before: (session) => session.views.save([{ name: "Top", camera: { zoom: 2 }, key: "1" }]),
        command: {
            op: "view.starting",
            views: [
                { name: "Top", follows: "topView", key: "1" },
                { name: "Below", follows: "bottomView", key: "1" },
                { name: "Iso", follows: "isometric", key: "2" },
            ],
        },
    },
    {
        name: "view.remove",
        tags: ["session"],
        before: (session) => session.views.save([{ name: "Fixture view", camera: { zoom: 2 } }]),
        command: { op: "view.remove", names: ["Fixture view"] },
    },
    {
        name: "view.rename",
        tags: ["session"],
        before: (session) => session.views.save([{ name: "Fixture view", camera: { zoom: 2 } }]),
        command: { op: "view.rename", from: "Fixture view", to: "Renamed view" },
    },
    {
        name: "view.move",
        tags: ["session"],
        before: (session) =>
            session.views.save([
                { name: "Fixture view", camera: { zoom: 2 } },
                { name: "Second view", camera: { zoom: 3 } },
            ]),
        command: { op: "view.move", name: "Second view", index: 0 },
    },
    {
        name: "view.rename rewriting a tour's stops",
        variant: "with tours",
        tags: ["session"],
        before: async (session) => {
            await session.views.save([{ name: "Fixture view", camera: { zoom: 2 } }]);
            await session.tours.save([
                { name: "Fixture tour", tour: { stops: [{ view: "Fixture view", hold: 100 }] } },
            ]);
        },
        command: { op: "view.rename", from: "Fixture view", to: "Renamed view" },
    },
    {
        name: "tour.save",
        tags: ["session"],
        command: {
            op: "tour.save",
            tours: [{ name: "Fixture tour", tour: { stops: [{ view: "fitToGraph", duration: 0, hold: 2000 }] } }],
        },
    },
    {
        name: "tour.remove",
        tags: ["session"],
        before: (session) => session.tours.save([{ name: "Fixture tour", tour: { stops: [] } }]),
        command: { op: "tour.remove", names: ["Fixture tour"] },
    },
    {
        name: "tour.rename",
        tags: ["session"],
        before: (session) => session.tours.save([{ name: "Fixture tour", tour: { stops: [] } }]),
        command: { op: "tour.rename", from: "Fixture tour", to: "Renamed tour" },
    },
    {
        name: "tour.move",
        tags: ["session"],
        before: (session) =>
            session.tours.save([
                { name: "Fixture tour", tour: { stops: [] } },
                { name: "Second tour", tour: { stops: [], easing: "linear" } },
            ]),
        command: { op: "tour.move", name: "Second tour", index: 0 },
    },
    {
        name: "config.set a data-config leaf",
        variant: "data",
        tags: BOTH,
        command: { op: "config.set", values: { data: { knownFields: { nodeLabelPath: "name" } } } },
    },
    {
        name: "config.set the on-load algorithms, replaced whole",
        variant: "data",
        tags: ["session"],
        before: async (session) => {
            await session.config.set({ data: { algorithms: ["degree", "pagerank"] } });
            await session.styles.add(nodeLayer("Fixture A", "#ff0000"));
        },
        command: { op: "config.set", values: { data: { algorithms: ["betweenness"] } } },
    },
    {
        name: "config.set returns a setting to its default",
        variant: "data",
        tags: ["session"],
        before: labelledThenLayer,
        command: { op: "config.set", values: { data: { knownFields: { nodeLabelPath: undefined } } } },
    },
    {
        name: "config.set runAlgorithmsOnLoad",
        variant: "runAlgorithmsOnLoad",
        tags: BOTH,
        command: { op: "config.set", values: { runAlgorithmsOnLoad: true } },
    },
    {
        name: "config.set background colour",
        variant: "background",
        tags: BOTH,
        command: { op: "config.set", values: { background: { backgroundType: "color", color: "#101010" } } },
    },
    {
        name: "config.set background skybox",
        variant: "background",
        tags: BOTH,
        command: { op: "config.set", values: { background: { backgroundType: "skybox", data: SKYBOX_PNG } } },
    },
    {
        name: "config.set selectionStyle",
        variant: "selectionStyle",
        tags: BOTH,
        command: { op: "config.set", values: { selectionStyle: { color: "#00ff00", scale: 2 } } },
    },
    {
        name: "config.set pinnedStyle",
        variant: "pinnedStyle",
        tags: BOTH,
        command: { op: "config.set", values: { pinnedStyle: { color: "#868e96", scale: 1.12, opacity: 1 } } },
    },
    {
        name: "config.set hoveredStyle",
        variant: "hoveredStyle",
        tags: BOTH,
        command: { op: "config.set", values: { hoveredStyle: { color: "#0077bb", scale: 1.3, opacity: 0.5 } } },
    },
    {
        name: "config.set startingRows",
        variant: "startingRows",
        tags: BOTH,
        command: { op: "config.set", values: { startingRows: true } },
    },
    {
        name: "config.set startingCamerasWritten",
        variant: "startingCamerasWritten",
        tags: BOTH,
        command: { op: "config.set", values: { startingCamerasWritten: true } },
    },
    {
        name: "config.set runPlacement",
        variant: "runPlacement",
        tags: BOTH,
        command: { op: "config.set", values: { runPlacement: "top" } },
    },
    {
        name: "config.set layoutTransition",
        variant: "layoutTransition",
        tags: BOTH,
        command: { op: "config.set", values: { layoutTransition: { transition: "fixture/glide", seconds: 0.5 } } },
    },
    {
        name: "config.set viewRotation",
        variant: "viewRotation",
        tags: BOTH,
        command: { op: "config.set", values: { viewRotation: 90 } },
    },
    {
        name: "config.set framing",
        variant: "framing",
        tags: BOTH,
        command: { op: "config.set", values: { framing: { extent: "centers", padding: 30 } } },
    },
    {
        name: "config.set minMarkSize",
        variant: "minMarkSize",
        tags: BOTH,
        command: { op: "config.set", values: { minMarkSize: { node: 0.5, edge: 1 } } },
    },
    {
        name: "config.set author",
        variant: "author",
        tags: BOTH,
        command: { op: "config.set", values: { author: "Fixture author" } },
    },
    {
        name: "config.set name",
        variant: "name",
        tags: BOTH,
        command: { op: "config.set", values: { name: "Fixture project" } },
    },
    {
        name: "config.set layoutBehavior.preSteps",
        variant: "layoutBehavior",
        tags: BOTH,
        command: { op: "config.set", values: { layoutBehavior: { preSteps: 5 } } },
    },
    {
        name: "config.set layoutBehavior.stepMultiplier",
        variant: "layoutBehavior",
        tags: BOTH,
        command: { op: "config.set", values: { layoutBehavior: { stepMultiplier: 2 } } },
    },
    {
        name: "config.set layoutBehavior.minDelta",
        variant: "layoutBehavior",
        tags: BOTH,
        command: { op: "config.set", values: { layoutBehavior: { minDelta: 0.5 } } },
    },
    {
        name: "positions.set: one node placed",
        tags: BOTH,
        command: { op: "positions.set", entries: [{ id: "n2", x: 5, y: 6, z: 7 }] },
    },
    {
        name: "positions.set over most of the rows, kept as a capture",
        tags: BOTH,
        command: {
            op: "positions.set",
            entries: [
                { id: "n1", x: 1, y: 1, z: 1 },
                { id: "n3", x: 3, y: 3 },
            ],
        },
    },
    {
        name: "positions.pin: a node pinned",
        tags: BOTH,
        command: { op: "positions.pin", ids: ["n1"], pinned: true },
    },
    {
        name: "positions.pin: a pin released",
        tags: BOTH,
        before: (session) => session.positions.pin(["n1"]),
        command: { op: "positions.pin", ids: ["n1"], pinned: false },
    },
    {
        name: "layout.set: a new layout",
        tags: BOTH,
        command: { op: "layout.set", id: "spiral" },
    },
    {
        name: "layout.set: an alternate engine with its options",
        tags: ["session"],
        command: { op: "layout.set", id: "force", engine: "d3", options: { alphaMin: 0.2 } },
    },
    {
        name: "layout.set: a layout over part of the graph",
        tags: ["session"],
        command: { op: "layout.set", id: "force", scope: { nodes: ["n1", "n2"] } },
    },
    {
        // On a renderer only: with nothing drawn, no node moves, so the step changes no state. An
        // unseeded random layout lands somewhere new on every run.
        name: "layout.rerun: the current layout run again",
        tags: ["renderer"],
        before: (session) => session.layout.set("random"),
        command: { op: "layout.rerun" },
    },
    {
        name: "layout.scope: part of the graph",
        tags: ["session"],
        command: { op: "layout.scope", scope: { nodes: ["n1", "n2"] } },
    },
    {
        name: "layout.scope: back to the whole graph",
        tags: ["session"],
        before: async (session) => {
            await session.execute({ op: "layout.scope", scope: { nodes: ["n1"] } });
        },
        command: { op: "layout.scope", scope: "graph" },
    },
    {
        name: "view.dimension: 3D to 2D",
        tags: BOTH,
        command: { op: "view.dimension", dimension: "2d" },
    },
    {
        name: "view.dimension: 2D to 3D",
        tags: BOTH,
        before: async (session) => {
            await session.layout.setDimension("2d");
        },
        command: { op: "view.dimension", dimension: "3d" },
    },
];
