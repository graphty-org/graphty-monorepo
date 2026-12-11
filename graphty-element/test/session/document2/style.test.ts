/**
 * @file The version 2 style section codec (spec 4.2): what a save writes from the session, that it
 * validates against the style schema, that an open adds the layers in one step, and that a section
 * opened and saved again comes back byte for byte, unknown members and layers this release cannot
 * apply included. Experimental (`save-files-v2`).
 */

import { readFileSync } from "node:fs";

import { Ajv2020 } from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";
import { assert, describe, it } from "vitest";

import { createGraphSession, type GraphSession } from "../../../session";
import type { LayerSpec } from "../../../src/catalog/types";
import { layerNamesElements } from "../../../src/session/document2/codecs/elementNaming";
import { renameRuns } from "../../../src/session/document2/codecs/recipeCommands";
import { runName, styleCodec } from "../../../src/session/document2/codecs/style";
import { openDocument2, saveDocument2 } from "../../../src/session/document2/document";
import { parseDocument } from "../../../src/session/document2/framing";
import type { CodecRegistry, DocumentProblem, JsonObject, SectionCodec } from "../../../src/session/document2/types";
import { expressionPaths } from "../../../src/session/styles/predicate";
import { withoutDefaultLook } from "../../helpers/withoutDefaultLook";

const SPEC = new URL("../../../spec/", import.meta.url);
const readJson = (path: string): JsonObject => JSON.parse(readFileSync(new URL(path, SPEC), "utf8")) as JsonObject;
const ON = { features: ["save-files-v2"] };

/**
 * A new session whose default look has been deleted, so a test reads only the layers it wrote.
 * @returns The session.
 */
async function blankSession(): Promise<GraphSession> {
    return withoutDefaultLook(createGraphSession(ON));
}

const ajv = new Ajv2020({ allErrors: true, strict: false });
const addFormats = (addFormatsModule as unknown as { default?: typeof addFormatsModule }).default ?? addFormatsModule;
addFormats(ajv);
ajv.addSchema(readJson("schemas/common/v2.json"));
const validateStyle = ajv.compile(readJson("schemas/graphty-style/v2.json"));

/**
 * The schema errors of a style section.
 * @param section - The section.
 * @returns The errors, empty when it validates.
 */
function invalid(section: JsonObject): string[] {
    return validateStyle(section)
        ? []
        : (validateStyle.errors ?? []).map((error) => `${error.instancePath} ${String(error.message)}`);
}

/** A recipe codec that reads nothing, so a style can be opened beside a recipe. */
const quietRecipe: SectionCodec = {
    section: "recipe",
    version: 2,
    reads: [2],
    bound: false,
    members: ["namespace", "commands"],
    write: () => Promise.resolve({ body: { commands: [] } }),
    read: () => Promise.resolve(),
};
const CODECS: CodecRegistry = { style: styleCodec, recipe: quietRecipe };

/**
 * Save the session's style section as a section file.
 * @param session - The session.
 * @returns The section and the problems.
 */
async function saveStyle(session: GraphSession): Promise<{ section: JsonObject; problems: DocumentProblem[] }> {
    const saved = await saveDocument2(session, CODECS, { sections: ["style"], form: "section" }, () => false);
    return { section: saved.document, problems: saved.problems };
}

/**
 * Open a file into a session through the codecs.
 * @param session - The session.
 * @param file - A section file or a full file.
 * @param applyRecipe - Whether the caller asks to apply a recipe the file holds.
 * @returns The problems.
 */
async function open(session: GraphSession, file: JsonObject, applyRecipe = false): Promise<DocumentProblem[]> {
    const parsed = parseDocument(file, CODECS);
    const opened = await openDocument2(
        session,
        CODECS,
        parsed,
        { applyRecipe },
        { canned: new Map(), restoreDerived: () => undefined, beforeReplace: () => undefined, name: null },
    );
    return opened.problems;
}

/**
 * A section without the members a save always rewrites.
 * @param section - The section.
 * @returns Its text.
 */
function content(section: JsonObject): string {
    const { created: _created, modified: _modified, generator: _generator, ...rest } = section;
    return JSON.stringify(rest);
}

/**
 * The session's own layers, without what an open stamps on them.
 * @param session - The session.
 * @returns The layers.
 */
function ownLayers(session: GraphSession): object[] {
    return session.styles.toDocument().layers.map(({ source: _source, row: _row, ...rest }) => rest);
}

const pointerParams = (problems: readonly DocumentProblem[], code: string): unknown[] =>
    problems.filter((problem) => problem.code === code).map((problem) => problem.params.pointer);

describe("the style codec writes", () => {
    it("layers with ids, carried built-in palettes, runs by name and dependencies, and validates", async () => {
        const session = await blankSession();
        await session.styles.add({
            name: "Base",
            target: "node",
            selector: { match: "everything" },
            set: { "node.color": "#90a4ae" },
        });
        await session.styles.add({
            name: "Hubs",
            target: "node",
            selector: { match: "has", path: "results.team__hubs.value" },
            encode: { "node.color": { by: "results.team__hubs.value", scale: "linear", palette: "viridis" } },
        });
        await session.styles.add({
            name: "Big",
            target: "edge",
            selector: { match: "expression", where: "data.amount > `500`" },
            set: { "edge.color": "#c62828" },
        });
        const { section, problems } = await saveStyle(session);
        assert.deepEqual(invalid(section), []);

        const layers = section.layers as JsonObject[];
        assert.deepEqual(
            layers.map((layer) => layer.name),
            ["Base", "Hubs", "Big"],
        );
        assert.isTrue(layers.every((layer) => typeof layer.id === "string" && layer.id !== ""));
        assert.strictEqual((layers[1].selector as JsonObject).path, "results.hubs.value");
        assert.deepEqual(
            (section.palettes as JsonObject[]).map((palette) => palette.id),
            ["viridis"],
        );
        assert.deepEqual((section.dependencies as JsonObject).results, ["hubs"]);
        assert.deepEqual(
            ((section.dependencies as JsonObject).columns as JsonObject[]).map((column) => column.name),
            ["amount"],
        );
        assert.deepEqual(problems, []);
    });

    it("leaves out a layer that names elements and reports it", async () => {
        const session = await blankSession();
        await session.styles.add({
            name: "Keep",
            target: "node",
            selector: { match: "everything" },
            set: { "node.size": 2 },
        });
        await session.styles.add({
            name: "Picked",
            target: "node",
            selector: { match: "ids", nodes: ["a"] },
            set: { "node.color": "#ff0000" },
        });
        const { section, problems } = await saveStyle(session);
        assert.deepEqual(
            (section.layers as JsonObject[]).map((layer) => layer.name),
            ["Keep"],
        );
        assert.deepEqual(problems, [
            {
                code: "W_ELEMENT_NAMING_LEFT_OUT",
                params: {
                    section: "style",
                    pointer: "/layers/1",
                    layer: session.styles.list().find((layer) => layer.name === "Picked")?.id ?? null,
                },
            },
        ]);
        assert.deepEqual(invalid(section), []);
    });

    it("opens a layer that reads nothing as it was left, on or off (#10843)", async () => {
        const session = await blankSession();
        const layer = {
            target: "node",
            selector: { match: "everything" },
            encode: { "node.size": { by: "data.weight" } },
        } as const;
        await session.styles.add({ name: "Busy", ...layer });
        await session.styles.add({ name: "Quiet", ...layer, enabled: false });
        const { section } = await saveStyle(session);

        const opened = await blankSession();
        await open(opened, section);
        assert.deepEqual(
            opened.styles.list().map((each) => [each.name, each.enabled]),
            [
                ["Busy", true],
                ["Quiet", false],
            ],
        );
    });

    it("writes the style tree by layer id, and each folder with its id", async () => {
        const session = await blankSession();
        await session.styles.add({
            name: "A",
            target: "node",
            selector: { match: "everything" },
            set: { "node.size": 2 },
        });
        await session.styles.addFolder("Looks");
        const { section } = await saveStyle(session);
        const [id] = (section.layers as JsonObject[]).map((layer) => layer.id);
        const tree = section.tree as JsonObject[];
        assert.deepEqual(tree[0], { layer: id });
        assert.deepEqual(tree[1], { folder: "Looks", id: "folder:looks_1", children: [] });
        assert.deepEqual(invalid(section), []);
    });
});

describe("the style codec round-trips", () => {
    it("state -> section -> state", async () => {
        // Both sessions hold the column the layers read: a layer whose paths nothing answers is
        // added disabled (StylesApi.applyTemplate).
        const first = await blankSession();
        await first.data.addNodes([{ id: "a", score: 1 }]);
        await first.styles.add({
            name: "Base",
            target: "node",
            selector: { match: "everything" },
            set: { "node.shape": "box" },
        });
        await first.styles.add({
            name: "Score",
            target: "node",
            selector: { match: "has", path: "data.score" },
            encode: { "node.size": { by: "data.score", scale: "linear", range: [1, 4] } },
        });
        const { section } = await saveStyle(first);

        const second = await blankSession();
        await second.data.addNodes([{ id: "a", score: 1 }]);
        assert.deepEqual(await open(second, section), []);
        assert.deepEqual(ownLayers(second), ownLayers(first));
    });

    it("section -> state -> section, byte for byte", async () => {
        const first = await blankSession();
        await first.styles.add({
            name: "Base",
            target: "node",
            selector: { match: "everything" },
            set: { "node.shape": "box" },
        });
        await first.styles.add({
            name: "Hubs",
            target: "node",
            selector: { match: "has", path: "results.hubs.value" },
            encode: { "node.color": { by: "results.hubs.value", palette: "viridis" } },
        });
        await first.styles.addFolder("Looks");
        const { section } = await saveStyle(first);

        const second = await blankSession();
        await open(second, section);
        assert.strictEqual(content((await saveStyle(second)).section), content(section));
    });

    it("the worked example, a layer this release cannot apply kept in its place", async () => {
        const example = readJson("examples/card-fraud.graphty-style.json");
        const session = await blankSession();
        const problems = await open(session, example);
        // Every layer applies; the `type` layer to no node here.
        assert.deepEqual(pointerParams(problems, "W_UNKNOWN_MEMBER"), []);
        assert.include(
            session.styles.list().map((layer) => layer.name),
            "Merchants",
        );
        assert.strictEqual(content((await saveStyle(session)).section), content(example));
    });
});

describe("the style codec reads", () => {
    const layer = (extra: JsonObject): JsonObject => ({
        id: "one",
        name: "One",
        target: "node",
        selector: { match: "everything" },
        ...extra,
    });
    const file = (layers: JsonObject[], more: JsonObject = {}): JsonObject => ({
        kind: "graphty-style",
        version: 2,
        generator: { name: "test", version: "0" },
        ...more,
        layers,
    });

    it("adds the layers beside what the session holds, in one undoable step", async () => {
        const session = await blankSession();
        await session.styles.add({
            name: "Mine",
            target: "node",
            selector: { match: "everything" },
            set: { "node.size": 3 },
        });
        const names = (): string[] => session.styles.list().map((each) => each.name);
        await open(session, file([layer({ set: { "node.size": 2 } })]));
        assert.deepEqual(names(), ["Mine", "One"]);
        await session.undo();
        assert.deepEqual(names(), ["Mine"]);
    });

    it("replaces the open project's style rows with styleMode replace, in one undoable step", async () => {
        const source = await blankSession();
        await source.styles.add({ name: "Kept", target: "node", selector: { match: "state", state: "selected" } });
        const { text } = await source.project.save({ format: 2, sections: ["style"], form: "section" });
        const session = await blankSession();
        await session.styles.add({ name: "Mine", target: "node", selector: { match: "state", state: "selected" } });
        const names = (): string[] => session.styles.list().map((each) => each.name);
        await session.project.open(text, { styleMode: "replace" });
        assert.deepEqual(names(), ["Kept"]);
        await session.undo();
        assert.deepEqual(names(), ["Mine"]);
        // Added beside them by default.
        await session.project.open(text);
        assert.deepEqual(names(), ["Mine", "Kept"]);
    });

    it("saves every layer after a section's base look took the place of the project's", async () => {
        const source = createGraphSession(ON);
        await source.styles.add({ name: "Theirs", target: "node", selector: { match: "has", path: "data.x" } });
        const { text } = await source.project.save({ format: 2, sections: ["style"], form: "section" });
        const session = createGraphSession(ON);
        await session.styles.add({ name: "Mine", target: "node", selector: { match: "has", path: "data.y" } });
        await session.project.open(text);

        const written = (await saveStyle(session)).section.layers as JsonObject[];
        assert.deepEqual(
            written.map((each) => each.name),
            ["Everything", "Everything", "Mine", "Theirs"],
        );
        assert.strictEqual(new Set(written.map((each) => each.id)).size, written.length, "no id twice");
    });

    it("puts a section's base look in place of the project's, rather than over every layer", async () => {
        const source = createGraphSession(ON);
        await source.styles.add({ name: "Theirs", target: "node", selector: { match: "has", path: "data.x" } });
        const { text } = await source.project.save({ format: 2, sections: ["style"], form: "section" });
        const session = createGraphSession(ON);
        await session.styles.add({ name: "Mine", target: "node", selector: { match: "has", path: "data.y" } });
        const floor = session.styles.list().find((each) => each.target === "node");
        await session.styles.update(floor?.id ?? "", { set: { "node.color": "#123456" } });

        await session.project.open(text);

        const names = session.styles.list().map((each) => each.name);
        assert.deepEqual(names, ["Everything", "Everything", "Mine", "Theirs"], "one base look, at the bottom");
        assert.notEqual(session.styles.list()[1].set?.["node.color"], "#123456", "the file's");
    });

    it("drops an unknown channel and an unknown built-in name, applies the rest, writes both back", async () => {
        const session = await blankSession();
        const written = file([layer({ set: { "node.colour": "#f00", "node.shape": "not-a-shape", "node.size": 2 } })]);
        const problems = await open(session, written);
        assert.deepEqual(pointerParams(problems, "W_UNKNOWN_MEMBER"), [
            "/layers/0/set/node.colour",
            "/layers/0/set/node.shape",
        ]);
        const [applied] = session.styles.list();
        assert.deepEqual(applied.set, { "node.size": 2 });
        assert.deepEqual((await saveStyle(session)).section.layers, written.layers);
    });

    it("fails the layer or channel entry an unknown selector, binding or palette member is in, and keeps them", async () => {
        const session = await blankSession();
        const written = file(
            [
                // A selector is closed: an unknown member could narrow it, so the layer fails.
                layer({ id: "picked", selector: { match: "everything", later: 1 }, set: { "node.size": 4 } }),
                // A binding is closed: its channel entry fails, the rest of the layer applies.
                layer({
                    id: "bound",
                    encode: { "node.color": { by: "data.x", later: 2 } },
                    set: { "node.size": 2 },
                }),
                // A carried palette is closed: a binding to it fails the same way.
                layer({
                    id: "painted",
                    encode: { "node.color": { by: "data.x", palette: "lab-reds" } },
                    set: { "node.size": 3 },
                }),
            ],
            {
                palettes: [
                    {
                        id: "lab-reds",
                        plainName: "Lab reds",
                        kind: "sequential",
                        colors: ["#fee0d2", "#de2d26"],
                        capacity: null,
                        colorblindSafe: [],
                        later: 3,
                    },
                ],
            },
        );
        const problems = await open(session, written);
        const pointers = pointerParams(problems, "W_UNKNOWN_MEMBER");
        for (const pointer of ["/palettes/0/later", "/layers/0/selector/later", "/layers/1/encode/node.color/later"]) {
            assert.include(pointers, pointer);
        }

        const applied = session.styles.list();
        assert.deepEqual(
            applied.map((each) => [each.set, each.encode ?? {}]),
            [
                [{ "node.size": 2 }, {}],
                [{ "node.size": 3 }, {}],
            ],
        );
        const saved = (await saveStyle(session)).section;
        assert.deepEqual(saved.layers, written.layers);
        assert.deepEqual(saved.palettes, written.palettes);
    });

    it("binds a run named by `as` to the run a recipe applied alongside starts", async () => {
        const session = await blankSession();
        const style = file([
            layer({
                selector: { match: "has", path: "results.hubs.value" },
                encode: { "node.size": { by: "results.hubs.value" } },
            }),
        ]);
        const recipe = {
            kind: "graphty-recipe",
            version: 2,
            generator: { name: "test", version: "0" },
            namespace: "team",
            commands: [{ op: "algo.run", algorithm: "degree", as: "hubs", style: false }],
        };
        await open(
            session,
            {
                kind: "graphty-document",
                version: 2,
                generator: { name: "test", version: "0" },
                sections: { style, recipe },
            },
            true,
        );
        const [applied] = session.styles.list();
        assert.deepEqual(applied.selector, { match: "has", path: "results.team__hubs.value" });
        // Saved again, the run is named by its `as`.
        assert.deepEqual((await saveStyle(session)).section.layers, style.layers);
    });
});

describe("the version 2 style section's own rules", () => {
    it("opens a layer a file says the element made as an ordinary layer anyone may change", async () => {
        const session = await blankSession();
        const written = {
            kind: "graphty-style",
            version: 2,
            generator: { name: "test", version: "0" },
            layers: [
                {
                    id: "x",
                    name: "Node defaults",
                    source: { by: "element", reason: "default" },
                    selector: { match: "everything" },
                    set: { "node.size": 2 },
                },
            ],
        };
        await open(session, written);
        const layer = session.styles.list().find((each) => each.name === "Node defaults");
        assert.isDefined(layer);
        assert.deepStrictEqual(layer.source, { by: "user" });
        await session.styles.update(layer.id, { set: { "node.size": 3 } });
        await session.styles.remove(layer.id);
        assert.isUndefined(session.styles.get(layer.id));
    });

    it("writes no layer kind, value labels by path, and reports a layer kind read as unknown", async () => {
        const session = await blankSession();
        await session.data.addNodes([{ id: "a", mcc: "5947" }]);
        await session.styles.add({
            name: "A",
            target: "node",
            selector: { match: "everything" },
            set: { "node.size": 2 },
        });
        await session.data.setValueLabel("data.mcc", "5947", "Gift shops");
        const { section } = await saveStyle(session);
        assert.notProperty((section.layers as JsonObject[])[0], "kind");
        assert.deepEqual(section.valueLabels, [{ path: "data.mcc", value: "5947", label: "Gift shops" }]);
        assert.deepEqual(invalid(section), []);

        const other = await blankSession();
        const written = {
            kind: "graphty-style",
            version: 2,
            generator: { name: "test", version: "0" },
            layers: [{ id: "x", name: "X", kind: "base", selector: { match: "everything" }, set: { "node.size": 2 } }],
        };
        const problems = await open(other, written);
        assert.deepEqual(pointerParams(problems, "W_UNKNOWN_MEMBER"), ["/layers/0/kind"]);
        assert.deepEqual((await saveStyle(other)).section.layers, written.layers, "kept on re-save");
    });

    it("writes a labelled value in its column's JSON type", async () => {
        const session = await blankSession();
        await session.data.addNodes([
            { id: "a", rank: 3, flag: true, mcc: "5947" },
            { id: "b", rank: 4, flag: false, mcc: "12" },
        ]);
        await session.data.setValueLabel("data.rank", 3, "Third");
        await session.data.setValueLabel("data.flag", true, "Flagged");
        await session.data.setValueLabel("data.mcc", "12", "Twelve");
        const { section } = await saveStyle(session);
        assert.sameDeepMembers(section.valueLabels as JsonObject[], [
            { path: "data.rank", value: 3, label: "Third" },
            { path: "data.flag", value: true, label: "Flagged" },
            { path: "data.mcc", value: "12", label: "Twelve" },
        ]);
    });

    it("writes the number 5 and the text 5 of a mixed column apart, each in its own type", async () => {
        const session = await blankSession();
        await session.data.addNodes([
            { id: "a", m: 5 },
            { id: "b", m: "5" },
        ]);
        await session.data.setValueLabel("data.m", 5, "five-number");
        await session.data.setValueLabel("data.m", "5", "five-text");
        const { section } = await saveStyle(session);
        assert.sameDeepMembers(section.valueLabels as JsonObject[], [
            { path: "data.m", value: 5, label: "five-number" },
            { path: "data.m", value: "5", label: "five-text" },
        ]);

        const reopened = await blankSession();
        await open(reopened, section);
        assert.sameDeepMembers((await saveStyle(reopened)).section.valueLabels as JsonObject[], [
            { path: "data.m", value: 5, label: "five-number" },
            { path: "data.m", value: "5", label: "five-text" },
        ]);
        session.dispose();
        reopened.dispose();
    });

    it("reports a run name no open run, or several, has, and leaves it as written", async () => {
        const session = await blankSession();
        const problems = await open(session, {
            kind: "graphty-style",
            version: 2,
            generator: { name: "test", version: "0" },
            layers: [
                {
                    id: "x",
                    name: "X",
                    selector: { match: "has", path: "results.pagerank.value" },
                    set: { "node.size": 2 },
                },
            ],
        });
        assert.deepEqual(
            problems.filter((problem) => problem.code === "W_REFERENCE_UNBOUND"),
            [{ code: "W_REFERENCE_UNBOUND", params: { section: "style", pointer: "/layers/0", ref: "pagerank" } }],
        );
        const [applied] = session.styles.list();
        assert.deepEqual(applied.selector, { match: "has", path: "results.pagerank.value" });
    });

    it("writes dependency columns with their table", async () => {
        const session = await blankSession();
        await session.styles.add({
            name: "Big",
            target: "edge",
            selector: { match: "expression", where: "data.amount > `500`" },
            set: { "edge.color": "#c62828" },
        });
        const { section } = await saveStyle(session);
        assert.deepEqual((section.dependencies as JsonObject).columns, [{ kind: "edge", name: "amount", schema: {} }]);
    });
});

describe("layerNamesElements", () => {
    const session = createGraphSession(ON);
    const spec = (selector: LayerSpec["selector"], source?: LayerSpec["source"]): LayerSpec => ({
        name: "x",
        selector,
        ...(source === undefined ? {} : { source }),
    });

    it("is true for ids, listed members, inline fixed sets and element-naming rule leaves", () => {
        assert.isTrue(layerNamesElements(spec({ match: "ids", nodes: ["a"] }), session));
        assert.isTrue(layerNamesElements(spec({ match: "member", of: { nodes: ["a"] } }), session));
        assert.isTrue(
            layerNamesElements(
                spec({ match: "member", of: { define: { kind: "fixed", nodes: ["a"], reading: "induced" } } }),
                session,
            ),
        );
        assert.isTrue(
            layerNamesElements(
                spec({
                    match: "rule",
                    where: { kind: "all", of: [{ kind: "neighborhood", seeds: ["a"], depth: 1 }] },
                }),
                session,
            ),
        );
    });

    it("is false for reusable selectors", () => {
        assert.isFalse(layerNamesElements(spec({ match: "everything" }), session));
        assert.isFalse(layerNamesElements(spec({ match: "member", of: "selection" }), session));
        assert.isFalse(layerNamesElements(spec({ match: "member", of: { set: "set_missing" } }), session));
        assert.isFalse(
            layerNamesElements(spec({ match: "rule", where: { kind: "expression", where: "data.x > `1`" } }), session),
        );
    });

    it("is true for a run source whose params name a node", () => {
        const algorithm = session.catalog
            .algorithms()
            .find((each) => each.options.some((option) => option.type === "node-id"));
        assert.isDefined(algorithm);
        const option = algorithm.options.find((each) => each.type === "node-id");
        assert.isDefined(option);
        const source = (params: Record<string, unknown>): LayerSpec["source"] => ({
            by: "run",
            runId: "r",
            algorithm: algorithm.key,
            params,
        });
        assert.isTrue(layerNamesElements(spec({ match: "everything" }, source({ [option.name]: "a" })), session));
        assert.isFalse(layerNamesElements(spec({ match: "everything" }, source({})), session));
    });
});

describe("runName", () => {
    it("drops the namespace and makes a valid as", () => {
        assert.strictEqual(runName("team_overview__influence"), "influence");
        assert.strictEqual(runName("Hubs 2024"), "hubs_2024");
        assert.strictEqual(runName("2nd"), "r_2nd");
    });
});

describe("paths in a style section are renamed by token", () => {
    it("renames a quoted run fully and never a string literal holding a path", () => {
        const layer = {
            selector: {
                match: "expression",
                where: "results.\"min-cut\".value > `1` && data.note != 'results.min-cut.value'",
            },
            encode: { "node.size": { by: "results.min-cut.value" } },
            name: "results.min-cut.value",
        };
        const renamed = renameRuns(layer, (run) => (run === "min-cut" ? "ns__min-cut" : undefined));
        assert.deepEqual(renamed, {
            selector: {
                match: "expression",
                where: "results.\"ns__min-cut\".value > `1` && data.note != 'results.min-cut.value'",
            },
            encode: { "node.size": { by: "results.ns__min-cut.value" } },
            name: "results.min-cut.value",
        });
    });

    /**
     * Open a style section with its columns mapped, and give back the selectors and bindings the
     * session holds.
     * @param layers - The layers.
     * @param node - The node column renames.
     * @returns The applied layers' selectors and encodings.
     */
    async function mapped(layers: JsonObject[], node: Record<string, string>): Promise<unknown[]> {
        const session = await blankSession();
        const file = { kind: "graphty-style", version: 2, generator: { name: "test", version: "0" }, layers };
        await openDocument2(
            session,
            CODECS,
            parseDocument(file, CODECS),
            { columns: { node } },
            { canned: new Map(), restoreDerived: () => undefined, beforeReplace: () => undefined, name: null },
        );
        return session.styles.list().map((each) => ({ selector: each.selector, encode: each.encode }));
    }

    const layer = (id: string, selector: JsonObject, encode?: JsonObject): JsonObject => ({
        id,
        name: id,
        target: "node",
        selector,
        ...(encode === undefined ? { set: { "node.size": 2 } } : { encode }),
    });

    it("writes a mapped column raw in a path member and quoted in an expression", async () => {
        const applied = await mapped(
            [
                layer("has", { match: "has", path: "data.amount" }),
                layer("expression", { match: "expression", where: "data.amount > `100`" }),
            ],
            { amount: "amount (usd)" },
        );
        assert.deepEqual(applied, [
            { selector: { match: "has", path: "data.amount (usd)" }, encode: undefined },
            { selector: { match: "expression", where: 'data."amount (usd)" > `100`' }, encode: undefined },
        ]);
    });

    it("maps a column to a dotted name that still parses", async () => {
        const [applied] = (await mapped([layer("dotted", { match: "expression", where: "data.amount > `1`" })], {
            amount: "a.b",
        })) as { selector: { where: string } }[];
        assert.strictEqual(applied.selector.where, "data.a.b > `1`");
        assert.deepEqual(expressionPaths(applied.selector.where), ["data.a.b"]);
    });

    it("leaves a binding with no root alone when a column of that name is mapped", async () => {
        const session = await blankSession();
        const bare = layer("bare", { match: "everything" }, { "node.size": { by: "run", scale: "linear" } });
        const file = { kind: "graphty-style", version: 2, generator: { name: "test", version: "0" }, layers: [bare] };
        await openDocument2(
            session,
            CODECS,
            parseDocument(file, CODECS),
            { columns: { node: { run: "renamed" } } },
            { canned: new Map(), restoreDerived: () => undefined, beforeReplace: () => undefined, name: null },
        );
        assert.deepEqual((await saveStyle(session)).section.layers, [bare]);
    });

    it("reads no value through a version 2 binding with no root: the layer is kept, not applied", async () => {
        const session = await blankSession();
        const bare = layer("bare", { match: "everything" }, { "node.size": { by: "amount", scale: "linear" } });
        const problems = await open(session, {
            kind: "graphty-style",
            version: 2,
            generator: { name: "test", version: "0" },
            layers: [bare],
        });
        assert.deepEqual(ownLayers(session), []);
        assert.deepInclude(problems, {
            code: "W_UNKNOWN_MEMBER",
            params: { section: "style", pointer: "/layers/0", reason: "E_UNKNOWN_ATTRIBUTE" },
        });
        assert.deepEqual((await saveStyle(session)).section.layers, [bare]);
    });
});
