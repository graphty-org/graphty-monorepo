/**
 * @file A file's edge ids survive a save whatever the column holding them is called, `id`
 * included, although a session's edge record holds the element's edge id under `id` (issue
 * #11739): a version 1 file keeps them on its links, so a note on such an edge still binds it
 * once reopened, and a version 2 file keeps them in its copy and keys the note by them.
 */

import { assert, describe, it } from "vitest";

import { createGraphSession } from "../../../src/session/GraphSession";
import type { GraphSession } from "../../../src/session/types";

const V2 = ["save-files-v2", "source-references", "source-steps"];

/**
 * A session holding three edges, two of them parallel, whose ids are in `column`, and a note on
 * the last one.
 * @param column - The edge id column.
 * @param features - Experiments to switch on.
 * @returns The session and the note.
 */
async function noted(column: string, features?: string[]): Promise<{ session: GraphSession; note: string }> {
    const links = [
        { [column]: "e1", source: "Trust", target: "Risk" },
        { [column]: "e2", source: "Risk", target: "Cost" },
        { [column]: "e3", source: "Risk", target: "Cost" },
    ];
    const text = JSON.stringify({ directed: true, nodes: [{ id: "Trust" }, { id: "Risk" }, { id: "Cost" }], links });
    const session = createGraphSession({
        ...(features === undefined ? {} : { features }),
        config: { data: { knownFields: { edgeIdPath: column } } },
    });
    await session.data.import({ type: "json", config: { data: text } });
    const [, , third] = session.data.edges({ scope: "graph" });
    const note = session.notes.add({ text: "x", targets: [{ edge: third.id }] });
    return { session, note };
}

describe("an edge id column", () => {
    for (const column of ["id", "eid"]) {
        it(`named ${column} keeps its ids on a version 1 file's links, and a note binds after reopen`, async () => {
            const { session, note } = await noted(column);
            const { text } = await session.project.save({ format: 1 });
            const file = JSON.parse(text) as {
                members: { kind: string; graph?: { links: Record<string, unknown>[] } }[];
            };
            const links = file.members.find((member) => member.kind === "graphty-data")?.graph?.links ?? [];
            assert.deepEqual(
                links.map((link) => link[column]),
                ["e1", "e2", "e3"],
            );

            const again = createGraphSession();
            await again.project.open(text, { discard: true });
            assert.deepEqual(
                again.notes.status(note).targets.map((each) => each.state),
                ["present"],
            );
            session.dispose();
            again.dispose();
        });

        it(`named ${column} keeps its ids in a version 2 file's copy, and keys a note by them`, async () => {
            const { session } = await noted(column, V2);
            const file = JSON.parse((await session.project.save({ format: 2 })).text) as {
                sections: {
                    data: {
                        sources: {
                            copy: { edges: Record<string, unknown[]> };
                            mapping: { edges: { edgeId?: string } };
                        }[];
                    };
                    notes: { notes: { targets: { edge: { key: string } }[] }[] };
                };
            };
            const [source] = file.sections.data.sources;
            assert.deepEqual(source.copy.edges[column], ["e1", "e2", "e3"]);
            assert.strictEqual(source.mapping.edges.edgeId, column);
            assert.strictEqual(file.sections.notes.notes[0].targets[0].edge.key, "e3");
            session.dispose();
        });
    }
});
