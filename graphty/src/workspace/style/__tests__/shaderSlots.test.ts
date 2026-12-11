/**
 * The Shaders section's writes over a real headless session: a shader added with its parameters,
 * a second use of the same shader removed without its bindings, a move to the same place doing
 * nothing, a group outline grouped by a path and back, a parameter cleared back to its default, a
 * row with no layer yet given a wireframe, the Everything row writing its own layer, and a pasted
 * shader picked under its own id.
 */
import type { ShaderUse } from "@graphty/graphty-element/catalog";
import { createGraphSession, type GraphSession } from "@graphty/graphty-element/session";
import { afterEach, assert, describe, it } from "vitest";

import type { RowContext } from "../PropertyRow";
import { EVERYTHING_LAYER, type NewLayer, rowLayers, writeLine } from "../row";
import {
    addShader,
    moveShader,
    pickedShader,
    removeShader,
    shaderEntries,
    writeGroupBy,
    writeParam,
    writeWireframe,
} from "../shaderSlots";

const sessions: GraphSession[] = [];

afterEach(() => {
    for (const session of sessions.splice(0)) {
        session.dispose();
    }
});

/** A new layer that paints the nodes scoring above 2. */
const ONLY_A: NewLayer = {
    name: "Only a",
    selector: { match: "rule", where: { kind: "threshold", path: "data.score", above: 2 } },
};

/**
 * A headless session with two nodes and an edge.
 * @returns the session.
 */
async function twoNodes(): Promise<GraphSession> {
    const session = createGraphSession();
    sessions.push(session);
    await session.data.addNodes([
        { id: "a", team: "x", score: 3 },
        { id: "b", team: "y", score: 1 },
    ]);
    await session.data.addEdges([{ source: "a", target: "b" }]);
    return session;
}

/**
 * The node tab of a row over the session as it is now.
 * @param session - the session.
 * @param row - the row's layer ids.
 * @param fresh - the layer the row's first edit adds.
 * @returns the row.
 */
function nodeRow(session: GraphSession, row: readonly string[], fresh?: NewLayer): RowContext {
    return {
        session,
        row,
        side: "node",
        layers: rowLayers(session, row, "node"),
        ...(fresh === undefined ? {} : { fresh }),
        beneath: () => ({}),
        documentColors: [],
    };
}

/**
 * The node shader list a layer holds.
 * @param session - the session.
 * @param id - the layer.
 * @returns the list.
 */
function usesOn(session: GraphSession, id: string): readonly ShaderUse[] | undefined {
    return session.styles.list().find((layer) => layer.id === id)?.set?.["node.shaders"] as
        readonly ShaderUse[] | undefined;
}

/**
 * A layer holding a node shader list, as a first edit writes one.
 * @param session - the session.
 * @param uses - the list.
 * @returns the layer's id.
 */
function layerWith(session: GraphSession, uses: readonly ShaderUse[]): Promise<string> {
    return writeLine(session, [], "node", "node.shaders", { value: uses }, ONLY_A);
}

describe("the Shaders section's writes, on a real session", () => {
    it("adds a shader with its parameters to the row's list, as one step", async () => {
        const session = await twoNodes();
        const id = await layerWith(session, [{ shader: "uncertainty-aura" }]);
        await addShader(nodeRow(session, [id]), "lock-on-reticle", { spin: 2 });
        assert.deepEqual(usesOn(session, id), [
            { shader: "uncertainty-aura" },
            { shader: "lock-on-reticle", params: { spin: 2 } },
        ]);
    });

    it("removes one of two uses of a shader and keeps the other's parameter bindings", async () => {
        const session = await twoNodes();
        const id = await layerWith(session, [
            { shader: "uncertainty-aura" },
            { shader: "uncertainty-aura", params: { intensity: 0.5 } },
        ]);
        const ctx = nodeRow(session, [id]);
        const [, second] = shaderEntries(ctx);
        await removeShader(ctx, second);
        assert.deepEqual(usesOn(session, id), [{ shader: "uncertainty-aura" }]);
    });

    it("leaves the list alone for a move to the same place or from a place with no row", async () => {
        const session = await twoNodes();
        const id = await layerWith(session, [{ shader: "uncertainty-aura" }, { shader: "lock-on-reticle" }]);
        const steps = session.history.steps.length;
        await moveShader(nodeRow(session, [id]), 1, 1);
        await moveShader(nodeRow(session, [id]), 5, 0);
        assert.equal(session.history.steps.length, steps);
        await moveShader(nodeRow(session, [id]), 1, 0);
        assert.deepEqual(
            usesOn(session, id)?.map((use) => use.shader),
            ["lock-on-reticle", "uncertainty-aura"],
        );
    });

    it("groups a group outline by a path and back to one outline, touching only that use", async () => {
        const session = await twoNodes();
        const id = await layerWith(session, [{ shader: "metaball-hull" }, { shader: "uncertainty-aura" }]);
        const [hull] = shaderEntries(nodeRow(session, [id]));
        await writeGroupBy(nodeRow(session, [id]), hull, "team");
        assert.deepEqual(usesOn(session, id), [
            { shader: "metaball-hull", groupBy: "team" },
            { shader: "uncertainty-aura" },
        ]);
        const [grouped] = shaderEntries(nodeRow(session, [id]));
        await writeGroupBy(nodeRow(session, [id]), grouped, undefined);
        assert.deepEqual(usesOn(session, id), [{ shader: "metaball-hull" }, { shader: "uncertainty-aura" }]);
    });

    it("clears a row's only parameter back to its default, leaving the use bare", async () => {
        const session = await twoNodes();
        const id = await layerWith(session, [{ shader: "uncertainty-aura", params: { intensity: 0.5 } }]);
        const [aura] = shaderEntries(nodeRow(session, [id]));
        await writeParam(nodeRow(session, [id]), aura, "intensity", undefined);
        assert.deepEqual(usesOn(session, id), [{ shader: "uncertainty-aura" }]);
    });

    it("gives a row with no layer yet a wireframe on a new layer, and taking it off adds none", async () => {
        const session = await twoNodes();
        const before = session.styles.list().length;
        await writeWireframe(nodeRow(session, [], ONLY_A), undefined);
        assert.equal(session.styles.list().length, before);
        await writeWireframe(nodeRow(session, [], ONLY_A), true);
        const added = session.styles.list().find((layer) => layer.name === "Only a");
        assert.deepEqual(added?.set, { "node.wireframe": true, "node.meshDetail": "low" });
    });

    it("writes the Everything row's own layer, not another layer of the row", async () => {
        const session = await twoNodes();
        const other = await layerWith(session, [{ shader: "uncertainty-aura" }]);
        const everything = await writeLine(session, [], "node", "node.wireframe", { value: false }, EVERYTHING_LAYER);
        const row = session.styles.list().filter((layer) => layer.id === everything || layer.id === other);
        await writeWireframe(
            nodeRow(
                session,
                row.map((layer) => layer.id),
                EVERYTHING_LAYER,
            ),
            true,
        );
        const own = session.styles.list().find((layer) => layer.id === everything);
        assert.equal(own?.set?.["node.wireframe"], true);
        assert.isUndefined(session.styles.list().find((layer) => layer.id === other)?.set?.["node.wireframe"]);
    });

    it("picks a pasted shader under its own id", async () => {
        const session = await twoNodes();
        const text = await session.shaders.source("uncertainty-aura");
        const added = await session.shaders.add(text.replace("uncertainty-aura", "my-aura"));
        assert.isTrue(added.ok);
        const pasted = added.ok ? added.descriptor.id : "";
        assert.equal(await pickedShader(session, pasted), pasted);
    });
});
