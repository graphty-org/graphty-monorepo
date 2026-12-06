/**
 * @file A note on an edge or a node is found by `notes.list({ target })` after its project is saved
 * and opened again in either save format, as `notes.status` binds it (issues #11727, #11747).
 */

import { assert, describe, it } from "vitest";

import { createElementSession } from "../../../src/session/GraphSession";
import type { NoteInput, NoteTargetInput } from "../../../src/session/notes/types";

/** Three nodes, one edge and a parallel pair; the element names these edges by their place. */
const GRAPHML = [
    '<?xml version="1.0"?><graphml xmlns="http://graphml.graphdrawing.org/xmlns"><graph edgedefault="directed">',
    '<node id="Trust"/><node id="Risk"/><node id="Cost"/>',
    '<edge id="e1" source="Trust" target="Risk"/>',
    '<edge id="e2" source="Risk" target="Cost"/>',
    '<edge id="e3" source="Risk" target="Cost"/>',
    "</graph></graphml>",
].join("\n");

/** The same graph as JSON, its edges carrying ids. */
const JSON_FILE = JSON.stringify({
    directed: true,
    nodes: [{ id: "Trust" }, { id: "Risk" }, { id: "Cost" }],
    links: [
        { eid: "e1", source: "Trust", target: "Risk" },
        { eid: "e2", source: "Risk", target: "Cost" },
        { eid: "e3", source: "Risk", target: "Cost" },
    ],
});

/** Edges named by their place among their pair, and by the file's edge ids. */
const CASES = [
    ["edges by place", {}, "graphml", GRAPHML],
    ["edges by file id", { config: { data: { knownFields: { edgeIdPath: "eid" } } } }, "json", JSON_FILE],
] as const;

describe.each(CASES)("notes.list after a project is opened again (%s)", (_name, options, type, data) => {
    it.each([
        [1, false],
        [1, true],
        [2, false],
    ] as const)(
        "finds the note on an edge and on a node by the reopened ids (format %d, batched %s)",
        async (format, batched) => {
            const session = createElementSession(options, { batched: () => batched });
            await session.data.import({ type, name: `g.${type}`, config: { data } });
            const edgeBetween = (source: string, target: string, nth = 0): string => {
                const found = session.data
                    .edges({ scope: "graph" })
                    .filter((edge) => String(edge.source) === source && String(edge.target) === target);
                return found[nth].id;
            };

            const notes: NoteInput[] = [
                { text: "trust", targets: [{ edge: edgeBetween("Trust", "Risk") }] },
                { text: "second", targets: [{ edge: edgeBetween("Risk", "Cost", 1) }] },
                { text: "node", targets: [{ node: "Risk" }] },
            ];
            for (const note of notes) {
                session.notes.add(note);
            }

            const texts = (target: NoteTargetInput): string[] =>
                session.notes.list({ target }).map((note) => note.text);
            assert.deepEqual(texts({ edge: edgeBetween("Trust", "Risk") }), ["trust"]);
            assert.deepEqual(texts({ edge: edgeBetween("Risk", "Cost", 1) }), ["second"]);

            const { text } = await session.project.save({ format });
            await session.project.open(text, { discard: true });

            assert.equal(
                session.config.data.knownFields.edgeIdPath,
                "config" in options ? options.config.data.knownFields.edgeIdPath : undefined,
            );
            assert.lengthOf(session.notes.list(), 3);
            for (const note of session.notes.list()) {
                assert.deepEqual(
                    session.notes.status(note.id).targets.map((target) => target.state),
                    ["present"],
                    note.text,
                );
            }

            assert.deepEqual(texts({ edge: edgeBetween("Trust", "Risk") }), ["trust"]);
            assert.deepEqual(texts({ edge: edgeBetween("Risk", "Cost", 1) }), ["second"]);
            assert.deepEqual(texts({ edge: edgeBetween("Risk", "Cost", 0) }), []);
            assert.deepEqual(texts({ node: "Risk" }), ["node"]);
            session.dispose();
        },
    );
});
