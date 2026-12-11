/**
 * The join screen's commands over a real headless session: the keys a new shape starts with; a file
 * read as plain rows opens on its first column; the Join button's choices with nothing to replace;
 * Cancel offers Undo and keeps the draft while it is taken; Add as rows, Replace data and Open as a
 * separate graph each do what they say and close the screen.
 */
import { createGraphSession, type DataSourceInput, type GraphSession } from "@graphty/graphty-element/session";
import { afterEach, assert, describe, it } from "vitest";

import type { CommandContext } from "../../commands/registry";
import { createWorkspaceStore } from "../../state/store";
import { closeJoin, draftSubject, editSubject, finishJoin, howChoices, keysFor, replaceTargets } from "../commands";

const sessions: GraphSession[] = [];

afterEach(() => {
    for (const session of sessions.splice(0)) {
        session.dispose();
    }
});

/**
 * A headless session, with a people table loaded unless asked for none.
 * @param loaded - whether to load the people table.
 * @returns the session.
 */
async function sessionOf(loaded = true): Promise<GraphSession> {
    const session = createGraphSession();
    sessions.push(session);
    if (loaded) {
        await session.data.import({
            config: { file: new File(["id,name\nAna,Ana A\nBo,Bo B\nCy,Cy C"], "people.csv") },
            name: "people.csv",
        });
    }
    return session;
}

/**
 * A CSV file as a load's source.
 * @param name - the file's name.
 * @param text - its text.
 * @returns the source.
 */
const csv = (name: string, text: string): DataSourceInput => ({ config: { file: new File([text], name) }, name });

/**
 * The command context over a session.
 * @param session - the session, or null.
 * @returns the context.
 */
const contextOf = (session: GraphSession | null): CommandContext => ({
    session,
    element: null,
    workspace: createWorkspaceStore(),
});

describe("the join screen's commands over a session", () => {
    it("starts a new shape's keys from the join's keys, else from the columns", () => {
        const none = { shape: "node-values" as const, keys: [] };
        assert.deepEqual(keysFor(none, "edges", ["from", "to"]), [
            { file: "from", graph: "id" },
            { file: "to", graph: "id" },
        ]);
        assert.deepEqual(keysFor(none, "edges", ["only"]), [
            { file: "only", graph: "id" },
            { file: "only", graph: "id" },
        ]);
        assert.deepEqual(keysFor(none, "edges", []), [
            { file: "", graph: "id" },
            { file: "", graph: "id" },
        ]);
        const pair = {
            shape: "edges" as const,
            keys: [
                { file: "a", graph: "id" },
                { file: "b", graph: "id" },
            ],
        };
        assert.deepEqual(keysFor(pair, "node-values", ["x"]), [{ file: "a", graph: "id" }]);
        assert.deepEqual(keysFor(pair, "edges", ["x"]), pair.keys);
    });

    it("has no subject to edit and nothing to replace before the element comes up", async () => {
        const session = await sessionOf();
        const draft = await session.data.prepare(csv("ages.csv", "id,age\nAna,30\nBo,40"), { onto: "graph" });
        await draft.load({ join: { shape: "node-values", keys: [{ file: "id", graph: "id" }] } });
        const [record] = session.data.joins();
        assert.strictEqual(editSubject(contextOf(session), record)?.name, "ages.csv");
        const ctx = contextOf(null);
        assert.deepEqual(replaceTargets(ctx), []);
        assert.isNull(editSubject(ctx, record));
    });

    it("offers Join, Add as rows and a separate graph for a file with nothing loaded to replace", async () => {
        const session = await sessionOf(false);
        const source = csv("ages.csv", "id,age\nAna,30\nBo,40");
        const draft = await session.data.prepare(source, { onto: "graph" });
        const ctx = contextOf(session);
        const subject = draftSubject({ name: "ages.csv", draft, source });
        assert.deepEqual(howChoices(ctx, subject), ["join", "rows", "separate"]);
        const unread = draftSubject({ name: "ages.csv", draft });
        assert.deepEqual(howChoices(ctx, unread), ["join", "rows"]);
        assert.deepEqual(await subject.rows(), [
            { id: "Ana", age: 30 },
            { id: "Bo", age: 40 },
        ]);
        draft.dispose();
    });

    it("cancels a join with Undo, which opens the screen on the same draft again", async () => {
        const session = await sessionOf();
        const source = csv("ages.csv", "id,age\nAna,30\nBo,40");
        const draft = await session.data.prepare(source, { onto: "graph" });
        const ctx = contextOf(session);
        const joining = { name: "ages.csv", draft, source };
        ctx.workspace.set({ joining });
        closeJoin(ctx, draftSubject(joining));
        const { notice } = ctx.workspace.get();
        assert.strictEqual(notice?.message, "Join canceled");
        assert.strictEqual(notice?.action?.label, "Undo");
        notice?.action?.run();
        assert.strictEqual(ctx.workspace.get().joining, joining);
        ctx.workspace.set({ notice: null });
        // The screen is open on the draft again, so it is kept: it still reads its rows.
        assert.lengthOf(await draftSubject(joining).rows(), 2);
        draft.dispose();
    });

    it("adds a sample's rows, under the load's caller key", async () => {
        const session = await sessionOf();
        const source = csv("more.csv", "id,name\nDi,Di D");
        const draft = await session.data.prepare(source, { onto: "graph" });
        const ctx = contextOf(session);
        const subject = draftSubject({ name: "more.csv", draft, source, origin: "sample", callerKey: "k1" });
        assert.strictEqual(subject.origin, "sample");
        assert.strictEqual(subject.callerKey, "k1");
        await finishJoin(ctx, subject, subject.initial, "rows");
        assert.include(
            session.data.nodes().map((node) => node.id),
            "Di",
        );
        assert.isNull(ctx.workspace.get().joining);
    });

    it("replaces a loaded source with the file, and says so", async () => {
        const session = await sessionOf();
        const source = csv("people2.csv", "id,name\nEd,Ed E\nFi,Fi F");
        const draft = await session.data.prepare(source, { onto: "graph" });
        const ctx = contextOf(session);
        const subject = draftSubject({ name: "people2.csv", draft, source, matches: session.data.sources()[0].key });
        assert.strictEqual(subject.how, "replace");
        const [target] = replaceTargets(ctx);
        assert.strictEqual(target.name, "people.csv");
        assert.deepEqual(howChoices(ctx, subject), ["join", "rows", "replace", "separate"]);
        await finishJoin(ctx, subject, subject.initial, "replace", target.key);
        assert.sameMembers(
            session.data.nodes().map((node) => node.id),
            ["Ed", "Fi"],
        );
        assert.isNotNull(ctx.workspace.get().notice);
    });

    it("opens the file as a separate graph named for it", async () => {
        const session = await sessionOf();
        const source = csv("ages.csv", "id,age\nAna,30");
        const draft = await session.data.prepare(source, { onto: "graph" });
        const ctx = contextOf(session);
        await finishJoin(
            ctx,
            draftSubject({ name: "ages.csv", draft, source }),
            { shape: "node-values", keys: [] },
            "separate",
        );
        assert.strictEqual(ctx.workspace.get().project?.name, "ages");
        assert.isNull(ctx.workspace.get().joining);
    });

    it("does nothing without a session", async () => {
        const session = await sessionOf();
        const draft = await session.data.prepare(csv("ages.csv", "id,age\nAna,30"), { onto: "graph" });
        const ctx = contextOf(null);
        ctx.workspace.set({ joining: { name: "ages.csv", draft } });
        await finishJoin(ctx, draftSubject({ name: "ages.csv", draft }), { shape: "node-values", keys: [] }, "join");
        assert.isNotNull(ctx.workspace.get().joining);
        draft.dispose();
    });
});
