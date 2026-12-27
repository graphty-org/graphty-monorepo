/**
 * Inspect a node or edge: clicking a node on the canvas, or finding an edge, opens the inspector on
 * it, and its Values tab lists the record's columns and its degree
 * (design/user-research/app-coverage/acceptance/common-functionality.md, "Inspect a node or edge").
 */
import assert from "node:assert/strict";

import { centerNode, clickCanvasCenter, openSample, slashToFind } from "../steps.mjs";

/**
 * The inspector's region.
 * @param g the readers
 * @returns the inspector, as a locator
 */
const inspector = (g) => g.page.getByRole("complementary", { name: "Inspector" });

export default {
    id: "inspect-a-node-or-edge",
    name: "Inspect a node or edge",
    cases: [
        {
            name: "node",
            async walk(u) {
                await u.step("open the Les Miserables sample", () => openSample(u, "Les Miserables"));
                await u.step("Find Myriel: it is centered; Camera > Focus selected off; select Valjean from Find", () =>
                    centerNode(u, "Myriel", "Valjean"),
                );
                await u.step("click Myriel", () => clickCanvasCenter(u));
            },
            checks: {
                "the inspector is on Myriel, at its Values tab": async (g) => {
                    assert.equal(await inspector(g).getByRole("heading", { name: "Myriel", level: 2 }).count(), 1);
                    assert.equal(await inspector(g).getByRole("tab", { name: "Values", selected: true }).count(), 1);
                },
                "its values are the record's: id and name": async (g) => {
                    const record = await g.session((s) => s.data.nodes().find((n) => String(n.id) === "Myriel"));
                    for (const column of ["id", "name"]) {
                        const text = await inspector(g).getByRole("group", { name: column, exact: true }).innerText();
                        assert.match(text, new RegExp(String.raw`\b${String(record[column])}\b`), column);
                    }
                },
                "its Degree is the number of its edges": async (g) => {
                    const degree = await g.session(
                        (s) =>
                            s.data.edges().filter((e) => String(e.source) === "Myriel" || String(e.target) === "Myriel")
                                .length,
                    );
                    assert.ok(degree > 0);
                    assert.equal(
                        await inspector(g)
                            .getByRole("button", { name: `Degree ${degree}`, exact: true })
                            .count(),
                        1,
                    );
                },
            },
        },
        {
            name: "edge",
            async walk(u) {
                await u.step("open the Les Miserables sample", () => openSample(u, "Les Miserables"));
                await u.step("Find Javert, then the edge Javert -- Valjean", async () => {
                    await slashToFind(u);
                    await u.type("Javert");
                    await u.page
                        .getByRole("listbox", { name: "Find results" })
                        .getByRole("option", { name: "Javert -- Valjean", exact: true })
                        .click();
                });
            },
            checks: {
                "the edge between Javert and Valjean is selected": async (g) => {
                    const { selected, id } = await g.session((s) => ({
                        selected: s.selection.edges.map(String),
                        id: String(
                            s.data
                                .edges()
                                .find((e) => [String(e.source), String(e.target)].sort().join() === "Javert,Valjean")
                                .id,
                        ),
                    }));
                    assert.deepEqual(selected, [id]);
                },
                "the inspector shows the edge's two nodes and its values from the record": async (g) => {
                    const record = await g.session((s) =>
                        s.data
                            .edges()
                            .find((e) => [String(e.source), String(e.target)].sort().join() === "Javert,Valjean"),
                    );
                    const panel = inspector(g);
                    assert.equal(await panel.getByRole("heading", { name: "Javert -- Valjean", level: 2 }).count(), 1);
                    assert.equal(await panel.getByRole("button", { name: /^Node [AB] (Javert|Valjean)$/ }).count(), 2);
                    const columns = Object.keys(record).filter((k) => !["id", "source", "target"].includes(k));
                    assert.ok(columns.length > 0, "the record has a value column");
                    for (const column of columns) {
                        const text = await panel.getByRole("group", { name: column, exact: true }).innerText();
                        assert.match(text, new RegExp(String.raw`\b${String(record[column])}\b`), column);
                    }
                },
            },
        },
        {
            name: "a node from a network source",
            pending: [
                {
                    step: 1,
                    action: "Load from a network source, click one of its nodes, and read its values in the inspector",
                    reason: "a network source needs a graph server answering a canned query; the run serves only the build, stays offline and has no mock server, and a walk may not route requests",
                },
            ],
        },
    ],
};
