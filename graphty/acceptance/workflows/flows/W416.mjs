/**
 * W416 Single-Cell VR Session with an Automatic Report (CellexalVR): 24 cells in three clusters at
 * x, y, z with a GATA1 expression column and no edges. Prepared: the cells with GATA1 of 5 or more
 * selected, node color bound to GATA1, two saved cameras (Front and Side) and a tour "Fly-by"
 * through them. The walk reads the selection's summary in the inspector, the report's content. VR,
 * lasso selection (element-only), a transcription-factor network for a group and multi-user
 * collaboration are pending.
 *
 * Against the plan: the plan rotates the camera between the two saved cameras; the session has no
 * camera verb to rotate with, so both cameras are saved from the same view (the tour still has two
 * stops, which is what the deliverable reads).
 *
 * Data: fixtures/cells.gexf (made by fixtures/make-research-network-files.mjs).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-14.json, W416.
 */
import assert from "node:assert/strict";

import { bindStyle, look } from "../prepare-data.mjs";

const ERYTHROID = ["c01", "c02", "c03", "c04", "c05", "c06", "c07", "c08"];

/**
 * For checks: one labeled value of the inspector's Summary, as it reads.
 * @param g the readers
 * @param name the label
 * @returns its text
 */
async function summaryValue(g, name) {
    const text = await g.page
        .getByRole("complementary", { name: "Inspector" })
        .getByRole("group", { name: "Summary", exact: true })
        .getByRole("group", { name, exact: true })
        .innerText();
    return text.replace(name, "").replaceAll(/\s+/g, " ").trim();
}

export default {
    id: "W416",
    name: "Single-Cell VR Session with an Automatic Report (CellexalVR)",
    data: "fixtures/cells.gexf (24 cells in 3 clusters at x, y, z; GATA1 expression; no edges)",

    async prepare(p) {
        await p.openFile("cells.gexf");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [24, 0]);
        await p.session(async (s) => {
            await s.selection.apply(
                {
                    scope: {
                        define: {
                            kind: "rule",
                            where: { kind: "range", attribute: "data.GATA1", min: 5 },
                            reading: "induced",
                        },
                    },
                },
                "replace",
                { cause: "user" },
            );
        });
        await bindStyle(p, "node.color", "GATA1");
        // the opening camera as "Front"; "Side" is the same camera orbited 90 degrees about the
        // vertical axis through its target
        await p.element(async (element) => {
            const front = element.getCameraState();
            const t = front.target;
            const side = {
                ...front,
                position: {
                    x: t.x - (front.position.z - t.z),
                    y: front.position.y,
                    z: t.z + (front.position.x - t.x),
                },
            };
            await element.session.views.save([{ name: "Front", camera: front }]);
            await element.session.views.save([{ name: "Side", camera: side }]);
            await element.session.tours.save([
                { name: "Fly-by", tour: { stops: [{ view: "Front" }, { view: "Side" }] } },
            ]);
        });
    },

    async walk(u) {
        await u.step("3. Read the selection's summary", async () => {
            await u.page.getByRole("heading", { name: "8 nodes selected", level: 2 }).waitFor();
            await u.page
                .getByRole("complementary", { name: "Inspector" })
                .getByRole("group", { name: "Summary", exact: true })
                .waitFor();
        });
    },

    checks: {
        "the selection holds exactly the 8 erythroid cells": async (g) =>
            assert.deepEqual(await g.session((s) => [...s.selection.nodes].map(String).sort()), ERYTHROID),
        "the summary's node count equals the selection statistics": async (g) => {
            const st = await g.session(async (s) => (await s.selection.statistics()).nodes);
            assert.equal(st, 8);
            assert.equal(await summaryValue(g, "Nodes"), String(st));
        },
        "color follows GATA1: the erythroid cells share none of the others' color": async (g) => {
            const nodes = await g.session((s) => s.data.nodes());
            const colors = await look(g, "node", "node.color");
            const others = new Set(nodes.filter((n) => !ERYTHROID.includes(String(n.id))).map((n) => colors[n.id]));
            assert.equal(others.size, 1, JSON.stringify(colors));
            for (const id of ERYTHROID) assert.ok(!others.has(colors[id]), `${id} is colored apart`);
            assert.ok(new Set(ERYTHROID.map((id) => colors[id])).size > 1, "the erythroid colors vary with GATA1");
        },
        "the cameras Front and Side are in different places": async (g) => {
            const at = await g.session((s) => ["Front", "Side"].map((name) => s.views.get(name)?.camera?.position));
            assert.ok(at[0] && at[1], JSON.stringify(at));
            assert.ok(Math.hypot(at[0].x - at[1].x, at[0].y - at[1].y, at[0].z - at[1].z) > 1e-3, JSON.stringify(at));
        },
        "the tour Fly-by has 2 stops": async (g) =>
            // session.tours is a map from a tour's name to the tour
            assert.equal(await g.session((s) => s.tours.get("Fly-by")?.stops.length), 2),
    },

    pending: [
        {
            step: 1,
            action: "Enter VR",
            reason: "enter-vr-or-ar (pending: no WebXR in the test browser): WebXR has no device in headless Chromium; the command is disabled there ('Not available').",
        },
        {
            step: 2,
            action: "Select cells freehand (lasso)",
            reason: "element-only (node-selection): graphty-element has box and lasso selection off by default; the app never turns them on",
        },
        {
            step: 4,
            action: "Compute a transcription-factor network for a selected group",
            reason: "missing (computed-attributes): No such computation",
        },
        {
            step: 5,
            action: "Collaborate with other participants",
            reason: "missing (multi-user-session): No shared session",
        },
    ],
    knownBugs: [],
};
