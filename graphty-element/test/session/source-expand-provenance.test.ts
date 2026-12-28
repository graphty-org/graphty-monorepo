/**
 * Nodes and edges an expansion from a network source brought are supplied by the load the
 * expansion grew (issue #11686): data.sourcesOf names that load for them, as for the load's own rows.
 */

import { afterEach, assert, describe, it } from "vitest";

import { createGraphSession } from "../../session";
import type { GraphSession } from "../../src/session/types";
import { loadRecordedSeed } from "../../stories/fixtures/expand/source";

const sessions: GraphSession[] = [];

afterEach(() => {
    for (const session of sessions.splice(0)) {
        session.dispose();
    }
});

describe("data.sourcesOf after an expansion from a network source", () => {
    it("names the expanded load for the nodes and edges the expansion brought", async () => {
        const session = createGraphSession();
        sessions.push(session);
        await loadRecordedSeed(session);
        const loads = session.data.sourcesOf("valjean");
        assert.lengthOf(loads, 1);
        const before = new Set(session.data.nodes().map((node) => String(node.id)));

        await session.data.expand(["valjean"]);

        const brought = session.data.nodes().filter((node) => !before.has(String(node.id)));
        assert.isNotEmpty(brought);
        for (const node of brought) {
            assert.deepEqual(session.data.sourcesOf(node.id), loads, String(node.id));
        }

        for (const edge of session.data.edges()) {
            assert.deepEqual(session.data.sourcesOf(edge.id, { kind: "edge" }), loads, edge.id);
        }

        await session.undo();
        for (const node of brought) {
            assert.deepEqual(session.data.sourcesOf(node.id), [], "undo takes the expansion's rows back");
        }

        await session.redo();
        for (const node of brought) {
            assert.deepEqual(session.data.sourcesOf(node.id), loads, "redo restores them");
        }

        const entry = session.data.sources().find((each) => each.key === loads[0]);
        assert.strictEqual(entry?.counts.nodes, session.data.nodes().length, "the load counts what it brought");

        await session.data.import(
            { type: "gml", config: { data: 'graph [ node [ id "other" ] ]' } },
            { mode: "merge" },
        );
        for (const node of brought) {
            assert.deepEqual(session.data.sourcesOf(node.id), loads, "a later load keeps them the expanded load's");
        }
    });
});
