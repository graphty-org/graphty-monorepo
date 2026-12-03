/**
 * @file The style tree: folders, pins, the reader's lock and the eye, read back through what the
 * stack paints (`styles.explain`), what it saves, and what undo takes back.
 */

import { assert, describe, it } from "vitest";

import { createGraphSession, type GraphSession } from "../../session";
import type { LayerSpec } from "../../src/catalog/types";
import { isGraphtyError } from "../../src/errors";
import { withoutDefaultLook } from "../helpers/withoutDefaultLook";

/**
 * A layer painting every node one color.
 * @param name - Its name.
 * @param color - Its color.
 * @returns The specification.
 */
function paint(name: string, color: string): LayerSpec {
    return { name, target: "node", selector: { match: "everything" }, set: { "node.color": color } };
}

/**
 * A session with three nodes.
 * @returns The session.
 */
async function threeNodes(): Promise<GraphSession> {
    const session = await withoutDefaultLook(createGraphSession());
    await session.data.addNodes([{ id: "a" }, { id: "b" }, { id: "c" }]);
    return session;
}

/**
 * The layer that decides node a's color.
 * @param session - The session.
 * @returns Its id, or undefined when nothing the consumer added paints it.
 */
function colorOfA(session: GraphSession): string | undefined {
    return session.styles.explain({ node: "a" }).channels.find((entry) => entry.channel === "node.color")?.layerId;
}

/**
 * The code a call refused with.
 * @param call - The call.
 * @returns The code, or null when it did not refuse.
 */
async function codeOf(call: () => PromiseLike<unknown>): Promise<string | null> {
    try {
        await call();
    } catch (error) {
        return isGraphtyError(error) ? error.code : "not-a-graphty-error";
    }

    return null;
}

/**
 * The tree as names, bottom first, a folder as `name[children]`.
 * @param session - The session.
 * @returns The outline.
 */
function outline(session: GraphSession): string {
    const write = (rows: ReturnType<GraphSession["styles"]["tree"]>): string =>
        rows.map((row) => (row.kind === "folder" ? `${row.name}[${write(row.children)}]` : row.name)).join(",");
    return write(session.styles.tree());
}

describe("the style tree", () => {
    it("reads an existing stack as one row per layer, and leaves list() as it was", async () => {
        const session = await threeNodes();
        await session.styles.add(paint("Red", "#ff0000"));
        await session.styles.add(paint("Blue", "#0000ff"));
        const listed = session.styles.list();

        assert.strictEqual(outline(session), "Red,Blue");
        assert.deepEqual(
            session.styles.tree().map((row) => [row.kind, row.pin, row.locked, row.hidden]),
            [
                ["layer", "none", false, false],
                ["layer", "none", false, false],
            ],
        );
        assert.strictEqual(session.styles.tree(), session.styles.tree(), "the same array until the stack changes");
        assert.strictEqual(session.styles.list(), listed);
        assert.deepEqual(
            session.styles.list().map((layer) => [layer.name, layer.locked, layer.enabled, layer.target]),
            listed.map((layer) => [layer.name, layer.locked, layer.enabled, layer.target]),
        );
        assert.notProperty(session.styles.toDocument(), "tree", "a plain tree saves what it saved before");
        session.dispose();
    });

    it("paints in tree order: moving a folder below a layer changes what a node both paint is", async () => {
        const session = await threeNodes();
        const red = await session.styles.add(paint("Red", "#ff0000"));
        const blue = await session.styles.add(paint("Blue", "#0000ff"));
        const folder = await session.styles.addFolder("Annotations");
        await session.styles.moveRow(blue.id, { parent: folder.id });

        assert.strictEqual(outline(session), "Red,Annotations[Blue]");
        assert.strictEqual(colorOfA(session), blue.id, "Blue, in the folder above Red, paints a");

        await session.styles.moveRow(folder.id, { parent: null, index: 0 });

        assert.strictEqual(outline(session), "Annotations[Blue],Red");
        assert.strictEqual(colorOfA(session), red.id, "with the folder moved below Red, Red paints a");
        assert.deepEqual(
            session.styles.list().map((layer) => layer.name),
            session.styles
                .list()
                .filter((layer) => layer.locked)
                .map((layer) => layer.name)
                .concat(["Blue", "Red"]),
            "list() follows the tree",
        );
        session.dispose();
    });

    it("stops a hidden folder's rows painting, and keeps their layers as written", async () => {
        const session = await threeNodes();
        const red = await session.styles.add(paint("Red", "#ff0000"));
        const blue = await session.styles.add(paint("Blue", "#0000ff"));
        const folder = await session.styles.addFolder("Annotations");
        await session.styles.moveRow(blue.id, { parent: folder.id });

        await session.styles.hideRow(folder.id, true);

        assert.strictEqual(colorOfA(session), red.id, "the hidden folder's layer no longer paints a");
        assert.isTrue(session.styles.get(blue.id)?.enabled, "list() still says what its author wrote");
        assert.isTrue(session.styles.get(blue.id)?.hidden, "and that its row is hidden");
        assert.isTrue(session.styles.list().find((layer) => layer.id === blue.id)?.hidden, "list() says so too");
        assert.isUndefined(session.styles.get(red.id)?.hidden, "a shown row's layer says nothing");
        assert.isFalse(
            session.styles.explain({ node: "a" }).contributions.some((entry) => entry.layerId === blue.id),
            "it paints nothing at all",
        );

        await session.styles.hideRow(folder.id, false);
        assert.strictEqual(colorOfA(session), blue.id);
        assert.isUndefined(session.styles.get(blue.id)?.hidden, "shown again, the mark is gone");
        session.dispose();
    });

    it("keeps a row pinned to the bottom below a layer added later", async () => {
        const session = await threeNodes();
        const floor = await session.styles.add(paint("Everything", "#888888"));
        await session.styles.pinRow(floor.id, "bottom");
        await session.styles.add(paint("Later", "#00ff00"));
        await session.styles.add(paint("Below", "#0000ff"), { below: floor.id });

        assert.strictEqual(outline(session), "Everything,Below,Later");
        assert.strictEqual(session.styles.tree()[0]?.pin, "bottom");

        // A move out of its band puts it back in.
        await session.styles.moveRow(floor.id, { parent: null });
        assert.strictEqual(outline(session), "Everything,Below,Later");
        session.dispose();
    });

    it("refuses an update to a locked row, or to a row in a locked folder, with E_LOCKED", async () => {
        const session = await threeNodes();
        const red = await session.styles.add(paint("Red", "#ff0000"));
        const blue = await session.styles.add(paint("Blue", "#0000ff"));
        await session.styles.lockRow(red.id, true);

        assert.strictEqual(
            await codeOf(() => session.styles.update(red.id, { set: { "node.color": "#000000" } })),
            "E_LOCKED",
        );
        assert.strictEqual(session.styles.get(red.id)?.set?.["node.color"], "#ff0000");
        assert.isFalse(session.styles.get(red.id)?.locked, "the reader's lock is not Layer.locked");

        const folder = await session.styles.addFolder("Locked");
        await session.styles.moveRow(blue.id, { parent: folder.id });
        await session.styles.lockRow(folder.id, true);
        assert.strictEqual(await codeOf(() => session.styles.update(blue.id, { name: "x" })), "E_LOCKED");

        // A rename, a move and a delete still work on a locked row.
        await session.styles.renameRow(red.id, "Still red");
        assert.strictEqual(session.styles.get(red.id)?.name, "Still red");
        await session.styles.deleteRow(folder.id);
        assert.isUndefined(session.styles.get(blue.id));
        assert.strictEqual(outline(session), "Still red");
        session.dispose();
    });

    it("saves and reopens folders, pins, locks, hidden rows and order", async () => {
        const saved = await threeNodes();
        const red = await saved.styles.add(paint("Red", "#ff0000"));
        const blue = await saved.styles.add(paint("Blue", "#0000ff"));
        const green = await saved.styles.add(paint("Green", "#00ff00"));
        const folder = await saved.styles.addFolder("Annotations");
        await saved.styles.moveRow(blue.id, { parent: folder.id });
        await saved.styles.moveRow(red.id, { parent: folder.id, index: 1 });
        await saved.styles.pinRow(green.id, "bottom");
        await saved.styles.lockRow(folder.id, true);
        await saved.styles.hideRow(blue.id, true);
        const before = outline(saved);
        const { text } = await saved.project.save();

        const opened = createGraphSession();
        const report = await opened.project.open(text);

        assert.deepEqual(report.problems, []);
        assert.strictEqual(outline(opened), before);
        assert.strictEqual(before, "Green,Annotations[Blue,Red]");
        const [floor, annotations] = opened.styles.tree();
        assert.strictEqual(floor?.pin, "bottom");
        assert.isTrue(annotations?.locked);
        assert.isTrue(annotations?.children[0]?.hidden);
        assert.notStrictEqual(annotations?.id, undefined);
        assert.strictEqual(colorOfA(opened), annotations?.children[1]?.id, "Red, on top, paints a");
        saved.dispose();
        opened.dispose();
    });

    it("reopens a renamed two-kind row with its name and both parts", async () => {
        const saved = await threeNodes();
        await saved.data.addEdges([{ source: "a", target: "b" }]);
        const row = await saved.styles.addRow({
            name: "Layer 1",
            target: "both",
            selector: { match: "everything" },
            set: { "node.color": "#ffa500" },
        });
        await saved.styles.renameRow(row.id, "Poster");
        const { text } = await saved.project.save();

        const opened = createGraphSession();
        assert.deepEqual((await opened.project.open(text)).problems, []);
        const poster = opened.styles.tree().find((each) => each.name === "Poster");
        assert.isDefined(poster, outline(opened));
        const parts = opened.styles.parts(poster?.id ?? "");
        assert.strictEqual(parts?.id, poster?.id);
        assert.strictEqual(parts?.name, "Poster");
        assert.strictEqual(parts?.target, "both");
        assert.strictEqual(opened.styles.get(parts?.edge ?? "")?.name, "Poster");
        assert.strictEqual(opened.styles.counts(parts?.node ?? "").matched, 3);
        saved.dispose();
        opened.dispose();
    });

    it("makes each call one undo step and one change event", async () => {
        const session = await threeNodes();
        const red = await session.styles.add(paint("Red", "#ff0000"));
        await session.styles.add(paint("Blue", "#0000ff"));
        let changes = 0;
        const stop = session.on("style:changed", () => {
            changes++;
        });

        const folder = await session.styles.addFolder("F");
        await session.styles.settled();
        const steps = session.history.steps.length;
        const verbs: [string, () => PromiseLike<unknown>][] = [
            ["renameRow", () => session.styles.renameRow(folder.id, "G")],
            ["moveRow", () => session.styles.moveRow(red.id, { parent: folder.id })],
            ["pinRow", () => session.styles.pinRow(folder.id, "bottom")],
            ["lockRow", () => session.styles.lockRow(folder.id, true)],
            ["hideRow", () => session.styles.hideRow(folder.id, true)],
            ["deleteRow", () => session.styles.deleteRow(folder.id)],
        ];
        const outlines = [outline(session)];
        for (const [, call] of verbs) {
            await call();
            await session.styles.settled();
            outlines.push(outline(session));
        }

        assert.strictEqual(session.history.steps.length, steps + verbs.length, "one step per call");
        assert.strictEqual(changes, verbs.length + 1, "one change event per call, the folder's included");
        assert.deepEqual(
            session.history.steps.slice(-verbs.length).map((step) => step.fact.code),
            [
                "style.rename-row",
                "style.move-row",
                "style.pin-row",
                "style.lock-row",
                "style.hide-row",
                "style.delete-row",
            ],
        );

        for (let at = verbs.length - 1; at >= 0; at--) {
            await session.undo();
            await session.styles.settled();
            assert.strictEqual(outline(session), outlines[at], `undo of ${verbs[at]?.[0] ?? ""}`);
        }

        const tree = session.styles.tree();
        assert.strictEqual(tree.find((row) => row.kind === "folder")?.name, "F");
        stop();
        session.dispose();
    });

    it("duplicates a two-kind row whole, inside its folder, as one undo step", async () => {
        const session = await threeNodes();
        await session.styles.add(paint("Base", "#000000"));
        const row = await session.styles.addRow({
            name: "Same",
            target: "both",
            selector: { match: "everything" },
            set: { color: "#ff0000", "edge.width": 3 },
            userData: { note: "kept" },
        });
        await session.styles.add(paint("Same", "#00ff00"));
        const folder = await session.styles.addFolder("F");
        await session.styles.moveRow(row.id, { parent: folder.id });
        await session.styles.hideRow(row.id, true);
        const steps = session.history.steps.length;

        const copy = await session.styles.duplicateRow(row.id);
        await session.styles.settled();

        assert.notStrictEqual(copy.id, row.id);
        assert.strictEqual(copy.target, "both");
        assert.strictEqual(outline(session), "Base,Same,F[Same,Same]");
        const inFolder = session.styles.tree().find((each) => each.kind === "folder")?.children ?? [];
        assert.deepEqual(
            inFolder.map((each) => [each.id, each.hidden]),
            [
                [row.id, true],
                [copy.id, true],
            ],
        );
        for (const part of [copy.node, copy.edge]) {
            const layer = session.styles.get(part ?? "");
            assert.deepEqual(layer?.userData, { note: "kept" }, "userData copied");
            assert.strictEqual(layer?.row, copy.id);
        }
        assert.strictEqual(session.history.steps.length, steps + 1, "one step");
        const fact = session.history.steps.at(-1)?.fact;
        assert.deepEqual(fact, {
            code: "style.duplicate-row",
            params: { row: "Same", rowId: row.id, copyId: copy.id },
        });

        await session.undo();
        await session.styles.settled();
        assert.strictEqual(outline(session), "Base,Same,F[Same]");
        assert.isUndefined(session.styles.get(copy.node ?? ""));
        session.dispose();
    });

    it("names a duplicate when asked, and refuses a folder", async () => {
        const session = await threeNodes();
        const layer = await session.styles.add(paint("Red", "#ff0000"));
        const copy = await session.styles.duplicateRow(layer.id, "Red copy");
        assert.strictEqual(outline(session), "Red,Red copy");
        assert.strictEqual(copy.target, "node");
        assert.deepEqual(session.styles.get(copy.id)?.set, { "node.color": "#ff0000" });
        const folder = await session.styles.addFolder("F");
        assert.strictEqual(await codeOf(() => session.styles.duplicateRow(folder.id)), "E_BAD_COMMAND");
        assert.strictEqual(await codeOf(() => session.styles.duplicateRow("no-such-row")), "E_UNKNOWN_LAYER");
        session.dispose();
    });

    it("names each layer and row in a history fact by id as well as name", async () => {
        const session = await threeNodes();
        const first = await session.styles.add(paint("Same", "#ff0000"));
        const second = await session.styles.add(paint("Same", "#0000ff"));
        assert.deepEqual(session.history.steps.at(-1)?.fact.params, { layer: "Same", layerId: second.id });
        await session.styles.hideRow(first.id, true);
        assert.deepEqual(session.history.steps.at(-1)?.fact.params, { row: "Same", rowId: first.id, hidden: true });
        await session.styles.update(second.id, { set: { "node.color": "#00ff00" } });
        assert.strictEqual(session.history.steps.at(-1)?.fact.params.layerId, second.id);
        const folder = await session.styles.addFolder("F");
        assert.deepEqual(session.history.steps.at(-1)?.fact.params, { name: "F", rowId: folder.id });
        const row = await session.styles.addRow({ name: "Both", target: "both", selector: { match: "everything" } });
        assert.strictEqual(session.history.steps.at(-1)?.fact.params.layerId, row.id);
        session.dispose();
    });
});
