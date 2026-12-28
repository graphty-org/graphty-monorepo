/**
 * The Toolbar's commands over a real headless session: Enter VR or AR with no headset is
 * refused with a notice; a new name skips the ones saved; a saved camera's row remembers it was
 * picked; a tour's row says why it cannot play with nothing drawn; Auto-rotate says why not in 2D;
 * Neighborhood on several nodes selects their neighbors and says how many; Select endpoints
 * selects an edge's ends; and the commands that need a session do nothing without one.
 */
import { createGraphSession, type GraphSession } from "@graphty/graphty-element/session";
import { afterEach, assert, describe, it } from "vitest";

import type { CommandContext } from "../../commands/registry";
import { createWorkspaceStore } from "../../state/store";
import { nextName, registration } from "../commands";

const sessions: GraphSession[] = [];

afterEach(() => {
    for (const session of sessions.splice(0)) {
        session.dispose();
    }
});

/**
 * A headless session over a path a - b - c - d.
 * @returns the session.
 */
async function pathSession(): Promise<GraphSession> {
    const session = createGraphSession();
    sessions.push(session);
    await session.data.addNodes([{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }]);
    await session.data.addEdges([
        { source: "a", target: "b" },
        { source: "b", target: "c" },
        { source: "c", target: "d" },
    ]);
    return session;
}

/**
 * The command context over a session, with no element.
 * @param session - the session, or null.
 * @returns the context.
 */
const contextOf = (session: GraphSession | null): CommandContext => ({
    session,
    element: null,
    workspace: createWorkspaceStore(),
});

/**
 * One of the Toolbar's commands by its id.
 * @param id - the command's id.
 * @returns the command.
 */
function command(id: string): (typeof registration.commands)[number] {
    const found = registration.commands.find((each) => each.id === id);
    if (found === undefined) {
        throw new Error(`no command ${id}`);
    }
    return found;
}

describe("the Toolbar's commands over a session", () => {
    it("refuses Enter VR and Enter AR without a headset, with a notice", async () => {
        const session = await pathSession();
        for (const mode of ["vr", "ar"] as const) {
            const ctx = contextOf(session);
            const enter = command(`view.enter-${mode}`);
            assert.strictEqual(enter.disabled?.(ctx), "Not available");
            await enter.run(ctx);
            const { notice } = ctx.workspace.get();
            assert.match(notice?.message ?? "", new RegExp(`^Could not enter ${mode === "vr" ? "VR" : "AR"}`));
            assert.isTrue(notice?.error);
        }
    });

    it("says Exit VR or AR is not available outside VR and AR", async () => {
        const session = await pathSession();
        assert.strictEqual(command("view.exit-xr").disabled?.(contextOf(session)), "Not in VR or AR");
    });

    it("names a new view, camera or tour after the ones saved", () => {
        assert.strictEqual(nextName(new Map(), "View"), "View 1");
        assert.strictEqual(
            nextName(
                new Map([
                    ["Camera 1", {}],
                    ["Camera 2", {}],
                ]),
                "Camera",
            ),
            "Camera 3",
        );
    });

    it("lists saved cameras with their keys and tours, and remembers a camera picked", async () => {
        const session = await pathSession();
        await session.execute({
            op: "view.save",
            views: [
                { name: "Top", follows: "fitToGraph", key: "1" },
                { name: "Side", follows: "fitToGraph" },
            ],
        });
        await session.execute({
            op: "tour.save",
            tours: [{ name: "Walk", tour: { stops: [{ view: "Top" }] } }],
        });
        const ctx = contextOf(session);
        const rows = registration.paletteRows?.(ctx) ?? [];
        assert.deepEqual(
            rows.map((row) => [row.label, row.keys]),
            [
                ["Top", ["1"]],
                ["Side", undefined],
                ["Play tour: Walk", undefined],
            ],
        );
        const tour = rows[2];
        assert.isNull(tour.disabled?.(ctx) ?? null);
        await tour.run(ctx);
        await rows[1].run(ctx);
        assert.strictEqual(ctx.workspace.get().lastView, "Side");
        await session.data.removeNodes(["a", "b", "c", "d"]);
        assert.strictEqual(tour.disabled?.(ctx), "Nothing is drawn");
    });

    it("says Auto-rotate turns only the 3D drawing", async () => {
        const session = await pathSession();
        const rotate = command("view.auto-rotate");
        assert.isNull(rotate.disabled?.(contextOf(session)) ?? null);
        await session.layout.setDimension("2d");
        assert.strictEqual(rotate.disabled?.(contextOf(session)), "Only in 3D");
    });

    it("zooms with no element without failing", async () => {
        const session = await pathSession();
        await command("view.zoom-in").run(contextOf(session));
        await command("view.zoom-out").run(contextOf(session));
        assert.strictEqual(session.data.statistics().nodeCount, 4);
    });

    it("selects the neighbors of several nodes and says how many are selected", async () => {
        const session = await pathSession();
        await session.selection.apply({ nodes: ["a", "d"] }, "replace", { cause: "user" });
        const ctx = contextOf(session);
        await command("selection.neighborhood").run(ctx);
        assert.sameMembers([...session.selection.nodes], ["a", "b", "c", "d"]);
        assert.isNull(ctx.workspace.get().inspected);
        assert.match(ctx.workspace.get().announcement ?? "", /4/);
    });

    it("selects a selected edge's two ends", async () => {
        const session = await pathSession();
        const edge = session.data.edges().find((each) => each.source === "b" && each.target === "c");
        assert.isDefined(edge);
        await session.selection.apply({ edges: [edge?.id ?? ""] }, "replace", { cause: "user" });
        const ctx = contextOf(session);
        assert.isNull(command("selection.endpoints").disabled?.(ctx) ?? null);
        await command("selection.endpoints").run(ctx);
        assert.sameMembers([...session.selection.nodes], ["b", "c"]);
    });

    it("does nothing for Neighborhood, Select endpoints and Fit selection without a session", async () => {
        const ctx = contextOf(null);
        await command("selection.neighborhood").run(ctx);
        await command("selection.endpoints").run(ctx);
        await command("view.frame-selection").run(ctx);
        assert.strictEqual(ctx.workspace.get().announcement, "");
    });
});
