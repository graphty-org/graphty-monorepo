/**
 * W325 Replace or Extend the Built-in Note Graph with a Plugin: a note vault with the Reading list
 * selected, the canvas filtered to its neighborhood, the note pinned and a camera saved; the project
 * is saved and opened again, and the pin and the camera must come back. The walk then renders a large
 * vault: back to the start page, "Open a file" with a 50,000-node graph, and a click on a node.
 * Installing as a note-app plugin and sending the clicked note back to the host are missing in the app.
 *
 * The plan's deliverable check reopens the saved project after the walk, but the walk's large vault
 * replaces it; so the save and the reopen are made at the end of the prepare, through
 * session.project.save and session.project.open (open-a-saved-project's element-api equivalent), and
 * the checks read what came back then.
 *
 * Data: fixtures/notes-nodes.csv (21 rows) and fixtures/notes-links.csv (24 typed links), directed;
 * the large vault is design/ui/studio/tool/files/staff-50k.graphml, which git ignores: run
 * `python3 design/ui/studio/tool/files/big-50k.py` first to write it.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-11.json, W325.
 */
import assert from "node:assert/strict";

import { loadTables } from "../prepare-data.mjs";
import { clickCanvasCenter, find, opened } from "../steps.mjs";

// what the saved project held and what came back when it was opened again, read in the prepare
let reopened = null;

export default {
    id: "W325",
    name: "Replace or Extend the Built-in Note Graph with a Plugin",
    data: "fixtures/notes-nodes.csv and fixtures/notes-links.csv; step 3 opens design/ui/studio/tool/files/staff-50k.graphml",

    async prepare(p) {
        await loadTables(p, {
            nodes: "notes-nodes.csv",
            edges: "notes-links.csv",
            roles: {
                nodes: { key: "id", label: "title" },
                edges: { source: "source", target: "target", kind: "kind" },
            },
            directed: true,
        });
        assert.deepEqual(
            await p.session((s) => [s.data.nodes({ scope: "graph" }).length, s.data.edges({ scope: "graph" }).length]),
            [21, 24],
        );
        reopened = await p.session(async (s) => {
            await s.selection.apply({ nodes: ["n06"] }, "replace", { cause: "user" });
            await s.visibility.addCondition({
                effect: "keep",
                name: "Neighbors of Reading list",
                rule: { kind: "neighborhood", seeds: ["n06"], depth: 1 },
            });
            await s.positions.pin(["n06"]);
            await s.views.save([{ name: "Vault" }]);
            const saved = await s.project.save({ format: 1 });
            await s.project.open(saved.text);
            return {
                // the graphty-arrangement member keeps the pinned ids under "pins" (graphty-element projectFile.ts)
                savedPinned: /"pins"\s*:\s*\[[^\]]*"n06"/.test(saved.text),
                savedViews: saved.text.includes('"Vault"'),
                pinText: (/.{0,60}"pins".{0,160}/s.exec(saved.text) ?? [""])[0],
                pinned: [...s.positions.pinned].map(String),
                view: s.views.has("Vault"),
                nodes: s.data.nodes({ scope: "graph" }).length,
            };
        });
    },

    async walk(u) {
        await u.step("3. Render a large vault", async () => {
            await u.click(u.page.getByRole("button", { name: /^Main menu/ }));
            await u.page.getByRole("menuitem", { name: /^Back to start/ }).click();
            await u.upload(u.page.getByRole("button", { name: /^Open a file/ }), "staff-50k.graphml");
            await opened(u);
        });
        // fails on a known bug (#11552: the force layout of the 50,000-node vault never settles, so
        // u.still() never returns and no node holds still under the pointer to be clicked)
        await u.step("3. Click a node in the large vault once it holds still", async () => {
            // the middle of a 50,000-node drawing is often empty: Find puts a node there first, then
            // the selection Find made is cleared (Escape leaves the Find box, Escape on the drawing
            // clears), so the click alone selects what is under the pointer
            // (centerNode, inlined: the large vault keeps its names in a "name" column, which a graph
            // format does not read as the label -- only "label" -- so the inspector heads the node
            // with its id, n0, not the name Find matched)
            await u.page.emulateMedia({ reducedMotion: "reduce" });
            await find(u, "Person 00000");
            await u.page.getByRole("heading", { name: "n0", level: 2 }).waitFor();
            await u.still();
            await u.key("/");
            await u.key("Escape");
            await u.key("Escape");
            await u.page.getByRole("treeitem", { name: /^Selected, .*\b0 nodes\b/ }).waitFor();
            await clickCanvasCenter(u);
        });
    },

    checks: {
        "the saved project held n06 in the arrangement's pins and the 'Vault' view": async () => {
            assert.equal(reopened.savedPinned, true, reopened.pinText);
            assert.equal(reopened.savedViews, true);
        },
        "opened again, the pin and the view are back": async () =>
            assert.deepEqual([reopened.nodes, reopened.pinned, reopened.view], [21, ["n06"], true]),
        "the large vault has 50,000 nodes and 100,000 edges": async (g) =>
            assert.deepEqual(
                await g.session((s) => [
                    s.data.nodes({ scope: "graph" }).length,
                    s.data.edges({ scope: "graph" }).length,
                ]),
                [50_000, 100_000],
            ),
        "the click selected the node under the pointer": async (g) => {
            const facts = await g.element((e) => {
                const ids = e.session.selection.nodes;
                const box = e.getBoundingClientRect();
                const at = ids.length === 1 ? e.nodeScreenPosition(ids[0]) : null;
                return { count: ids.length, off: at && Math.hypot(at.x - box.width / 2, at.y - box.height / 2) };
            });
            assert.equal(facts.count, 1);
            assert.ok(facts.off < 20, `the selected node is drawn ${facts.off} px from the click`);
        },
    },

    pending: [
        {
            step: 1,
            action: "Install as a note-app plugin and read the host's link index",
            reason: "host-link-index-adapter (missing): no plugin or adapter; embedded-host-view is element-only",
        },
        {
            step: 10,
            action: "Send the clicked note back to the host editor",
            reason: "active-item-sync (element-only): graphty-element has selection events; the app hands no id back",
        },
    ],
    knownBugs: [{ step: "3. Click a node in the large vault once it holds still", bug: 11552 }],
};
