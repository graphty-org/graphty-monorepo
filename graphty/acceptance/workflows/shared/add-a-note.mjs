/**
 * Add a note: with a node, an edge or nothing selected, N (or the Notes place's "Add note") opens a
 * note about it; its text and tags are saved and listed in the Notes place
 * (design/user-research/app-coverage/acceptance/common-functionality.md, "Add a note").
 */
import assert from "node:assert/strict";

import { openSample } from "../steps.mjs";

/**
 * Find, the name typed, then one of the results: the first node, or the first edge.
 * @param u the user's hands
 * @param name what to type
 * @param kind "Nodes" or "Edges": the results group to pick from
 */
async function findAndPick(u, name, kind) {
    await u.page.getByRole("combobox", { name: "Find" }).click();
    await u.type(name);
    await u.page
        .getByRole("listbox", { name: "Find results" })
        .getByRole("group", { name: kind })
        .getByRole("option")
        .first()
        .click();
}

/**
 * The open note's text, its tags (each typed and Enter), then Save note.
 * @param u the user's hands
 * @param text the note's text
 * @param tags its tags
 */
async function writeNote(u, text, tags = []) {
    await u.page.getByRole("textbox", { name: "Note", exact: true }).click();
    await u.type(text);
    if (tags.length > 0) {
        await u.page.getByRole("textbox", { name: "Tags", exact: true }).click();
        for (const tag of tags) {
            await u.type(tag);
            await u.key("Enter");
        }
        // the tags' suggestion list covers Save note until it closes
        await u.key("Escape");
    }
    await u.click("Save note");
}

/**
 * The one saved note, and what it names, read through graphty-element.
 * @param g the readers
 * @returns the note's text, tags and targets, with each target's node names
 */
const theNote = (g) =>
    g.session((s) => {
        const notes = s.notes.list();
        if (notes.length !== 1) throw new Error(`${notes.length} notes are saved, not 1`);
        const [note] = notes;
        // an edge target is saved by its two ends
        const edgeEnds = (edge) => [edge.source, edge.target].map((end) => s.data.nodeName(end).name);
        const named = (t) => {
            if ("node" in t) return { node: s.data.nodeName(t.node).name };
            return "edge" in t ? { edge: edgeEnds(t.edge) } : t;
        };
        return {
            text: note.text,
            tags: [...(note.tags ?? [])].sort(),
            targets: note.targets.map((t) => named(t)),
        };
    });

/**
 * The note is listed in the Notes place by its text.
 * @param text the note's text
 * @returns the check
 */
const listed = (text) => async (g) =>
    assert.equal(
        await g.page.getByRole("list", { name: "Notes" }).getByRole("listitem", { name: text, exact: true }).count(),
        1,
    );

export default {
    id: "add-a-note",
    name: "Add a note",
    cases: [
        {
            name: "on a node",
            async walk(u) {
                await u.step("open the Florentine families sample", () => openSample(u, "Florentine families"));
                await u.step("find and select Medici", () => findAndPick(u, "Medici", "Nodes"));
                await u.step("press N, write the note and save it", async () => {
                    await u.key("n");
                    await writeNote(u, "Ask about the bank");
                });
            },
            checks: {
                "the saved note is about Medici, with its text": async (g) =>
                    assert.deepEqual(await theNote(g), {
                        text: "Ask about the bank",
                        tags: [],
                        targets: [{ node: "Medici" }],
                    }),
                "the Notes place lists it": listed("Ask about the bank"),
            },
        },
        {
            name: "on an edge",
            async walk(u) {
                await u.step("open the Florentine families sample", () => openSample(u, "Florentine families"));
                await u.step("find and select an edge of Medici", () => findAndPick(u, "Medici", "Edges"));
                await u.step("press N, write the note and save it", async () => {
                    await u.key("n");
                    await writeNote(u, "A marriage tie");
                });
            },
            checks: {
                "the saved note is about one edge with Medici at an end": async (g) => {
                    const note = await theNote(g);
                    assert.equal(note.text, "A marriage tie");
                    assert.equal(note.targets.length, 1, JSON.stringify(note.targets));
                    assert.ok(note.targets[0].edge?.includes("Medici"), JSON.stringify(note.targets));
                },
                "the Notes place lists it": listed("A marriage tie"),
            },
        },
        {
            name: "on the graph",
            async walk(u) {
                await u.step("open the Florentine families sample", () => openSample(u, "Florentine families"));
                await u.step("the Notes place, then Add note, write the note and save it", async () => {
                    await u.page
                        .getByRole("toolbar", { name: "Places" })
                        .getByRole("button", { name: "Notes", exact: true })
                        .click();
                    await u.click("Add note");
                    await writeNote(u, "Fifteen families");
                });
            },
            checks: {
                "the saved note is about the graph": async (g) =>
                    assert.deepEqual(await theNote(g), {
                        text: "Fifteen families",
                        tags: [],
                        targets: [{ graph: true }],
                    }),
                "the Notes place lists it": listed("Fifteen families"),
            },
        },
        {
            name: "with tags",
            async walk(u) {
                await u.step("open the Florentine families sample", () => openSample(u, "Florentine families"));
                await u.step("find and select Strozzi", () => findAndPick(u, "Strozzi", "Nodes"));
                await u.step("press N, write the note with two tags and save it", async () => {
                    await u.key("n");
                    await writeNote(u, "Rivals of the Medici", ["rivals", "banking"]);
                });
            },
            checks: {
                "the saved note is about Strozzi, with its text and both tags": async (g) =>
                    assert.deepEqual(await theNote(g), {
                        text: "Rivals of the Medici",
                        tags: ["banking", "rivals"],
                        targets: [{ node: "Strozzi" }],
                    }),
                "the Notes place lists it": listed("Rivals of the Medici"),
            },
        },
    ],
};
