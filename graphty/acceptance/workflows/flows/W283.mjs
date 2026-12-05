/**
 * W283 Embedding a 3D Graph: an explorable 3D graph (Les Miserables, sized by
 * PageRank, a flowing edge shader) that a keyboard reaches, that takes three new nodes live while the
 * old ones keep their places, and whose drawing goes away when the reader leaves the project.
 * Mounting graphty-element in a host app is pending (developer work outside the app).
 *
 * The plan colors nodes by a group column, which the app's sample does not have
 * (graphty/public/samples/les-miserables.gml carries only name), so that binding is pending.
 * The walk ends on the start page (step 5), where no workspace element is left to read. So what the
 * earlier steps leave is read before that: the prepared drawing (3D, size by PageRank, the edge shader)
 * is checked at the end of prepare, and the walk waits on the page for each step's outcome (the VR
 * button disabled with its reason, focus on "Graph drawing", the status bar counting 80 nodes).
 * Two outcomes are read only through the element: the camera moving on the arrow key, and the old
 * nodes keeping their positions through the replace. A recorder the test starts in prepare keeps them
 * in a page global on every frame while the element is in the page, through its public
 * getCameraState() and session.positions, so the checks can read them after the element is gone
 * (leaving the project does not reload the page). The new data is
 * fixtures/lesmis-plus-3.gml: the app's own Les Miserables sample file (graphty/public/samples/
 * les-miserables.gml) with three characters added, so the 77 ids match. (The plan names a .json file;
 * the sample is GML, and the same format keeps its ids.)
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-10.json, W283.
 */
import assert from "node:assert/strict";

import { bind, run } from "../fixtures/prepared-state.mjs";
import { canvasTool, replaceSource } from "../steps.mjs";

/**
 * Main menu > Back to start, answering Discard when the project has unsaved changes.
 * @param u the user's hands
 */
async function leaveProject(u) {
    await u.click("Main menu");
    await u.page.getByRole("menuitem", { name: "Back to start", exact: true }).click();
    const discard = u.page
        .getByRole("dialog", { name: "Discard unsaved changes?" })
        .getByRole("button", { name: "Discard" });
    const start = u.page.getByRole("button", { name: /^Open a file/ });
    await discard.or(start).first().waitFor();
    if (await discard.isVisible()) await discard.click();
}

export default {
    id: "W283",
    name: "Embedding a 3D Graph",
    data: "Sample 'Les Miserables' (77 nodes, 254 edges); fixtures/lesmis-plus-3.gml (80 nodes)",

    async prepare(p) {
        await p.openSample("Les Miserables");
        // switch-2d-and-3d
        await p.session((s) => s.layout.setDimension("3d"));
        const pagerank = await run(p, "pagerank", "PageRank");
        // bind-a-node-style-to-a-column: size by the PageRank result (the sample has no group column: pending)
        await bind(p, { channel: "node.size", run: pagerank, field: "value" });
        const facts = await p.session(async (s, prId) => {
            // apply-a-layout: force in 3D with the app's starting seed, settled
            await s.layout.set("force", { options: { seed: 1 } });
            await s.layout.settle();
            // add-a-shader: an edge shader from the catalog, on the Everything edge layer
            // a catalog shader, added to the project as the Style tab's gallery does (graphty/src/workspace/style/shaderSlots.ts)
            const entry = s.catalog
                .shaders()
                .find((d) => d.target === "edge" && /comet/i.test(`${d.id} ${d.plainName}`));
            if (entry === undefined)
                throw new Error(
                    `no comet-tracers edge shader in ${JSON.stringify(s.catalog.shaders().map((d) => [d.id, d.target]))}`,
                );
            const shader = { id: await s.shaders.fromCatalog(entry.id) };
            const edges = s.styles.list().find((l) => l.name === "Everything" && l.target === "edge");
            await s.styles.update(
                edges.id,
                { set: { ...edges.set, "edge.shaders": [{ shader: shader.id }] } },
                { keepEmpty: true },
            );
            // what step 5 takes away, read while it is here
            const pr = s.results.get(prId);
            const bySize = [...s.data.nodes()]
                .sort((a, b) => pr.node(a.id).value - pr.node(b.id).value)
                .map((n) => s.styles.explain({ node: n.id }).merged["node.size"]);
            return {
                dimension: s.layout.dimension,
                nodes: s.data.nodes().length,
                sizeRises: bySize.every((v, i) => i === 0 || v >= bySize[i - 1]) && bySize.at(-1) > bySize[0],
            };
        }, pagerank);
        // the recorder: the camera just before the canvas first has focus and the last camera before
        // the replace; every node's position on the last frame with 77 nodes and on the last with 80
        await p.element((element) => {
            const s = element.session;
            const record = { focusCamera: null, camera77: null, at77: null, at80: null };
            let last = null;
            globalThis.w283Record = record;
            const tick = () => {
                if (!element.isConnected) return;
                const nodes = s.data.nodes();
                const at = Object.fromEntries(
                    nodes.map((n) => {
                        const v = s.positions.get(n.id);
                        return [String(n.id), v && [v.x, v.y, v.z]];
                    }),
                );
                if (nodes.length === 77) {
                    const camera = JSON.stringify(element.getCameraState());
                    // the camera on the last frame before the canvas first had focus
                    if (record.focusCamera === null && document.activeElement === element) record.focusCamera = last;
                    last = camera;
                    record.camera77 = camera;
                    record.at77 = at;
                } else if (nodes.length === 80) record.at80 = at;
                requestAnimationFrame(tick);
            };
            tick();
        });
        assert.equal(facts.dimension, "3d");
        assert.equal(facts.nodes, 77);
        assert.ok(facts.sizeRises, "node size rises with PageRank");
    },

    async walk(u) {
        await u.step("2. Look for VR in the Mode menu", async () => {
            await u.click(canvasTool(u, "Mode"));
            const vr = u.page.getByRole("dialog", { name: /^Mode/ }).getByRole("radio", { name: "VR" });
            if (!(await vr.isDisabled())) throw new Error("the VR button is enabled in a browser with no headset");
            // the disabled mode says its reason in its tooltip
            await u.page.getByRole("dialog", { name: /^Mode/ }).getByText("VR", { exact: true }).hover();
            await u.page.getByRole("tooltip", { name: /^VR\b.*Not available/ }).waitFor();
            await u.key("Escape");
        });
        await u.step("3. Reach the canvas with the keyboard and move the camera", async () => {
            const focused = u.page.locator('graphty-element[aria-label="Graph drawing"]:focus');
            // counted work: at most this many Tab presses reach any control on the page
            for (let presses = 0; presses < 80 && !(await focused.count()); presses++) await u.key("Tab");
            await focused.waitFor();
            await u.key("ArrowLeft");
        });
        await u.step("4. Add nodes live while keeping positions", async () => {
            await replaceSource(u, "lesmis-plus-3.gml");
            // replaceSource leaves the Data place open (no Style tree): the status bar counts the new graph
            await u.page
                .getByRole("contentinfo", { name: "Status" })
                .getByRole("status")
                .filter({ hasText: /^80 nodes, 257 edges$/ })
                .waitFor();
        });
        await u.step("5. Leave the project and check the old drawing is removed", async () => {
            await leaveProject(u);
        });
    },

    checks: {
        "the camera moved after the arrow key, with focus on the canvas": async (g) => {
            const { focusCamera, camera77 } = await g.page.evaluate(() => globalThis.w283Record);
            assert.ok(focusCamera !== null, "the canvas had focus");
            assert.notEqual(camera77, focusCamera);
        },
        "the replace kept every old node's position and added the 3 new nodes": async (g) => {
            const { at77, at80 } = await g.page.evaluate(() => globalThis.w283Record);
            assert.equal(Object.keys(at80 ?? {}).length, 80);
            for (const [id, before] of Object.entries(at77)) {
                const after = at80[id];
                assert.ok(after, `${id} is still drawn`);
                for (const [i, v] of before.entries())
                    assert.ok(Math.abs(after[i] - v) < 1e-6, `${id} moved: ${before} -> ${after}`);
            }
        },
        "no workspace graph drawing is left in the page": async (g) =>
            assert.equal(await g.page.locator('graphty-element[aria-label="Graph drawing"]').count(), 0),
        "the start page shows": async (g) =>
            assert.ok(await g.page.getByRole("button", { name: /^Open a file/ }).isVisible()),
    },

    pending: [
        {
            step: "prepared bind-a-node-style-to-a-column",
            action: "Color nodes by group",
            reason: "the app's Les Miserables sample has no group column: graphty/public/samples/les-miserables.gml carries only name (and its original id)",
        },
        {
            step: 1,
            action: "Mount graphty-element in the host app",
            reason: "element-only (framework-neutral-embedding): a developer task outside the app",
        },
    ],
    knownBugs: [
        {
            // a settled seeded force layout starts over from its seed when the replace adds nodes, so
            // every old node moves (LayoutManager restartsForNewData); no option keeps them in place
            check: "the replace kept every old node's position and added the 3 new nodes",
            bug: 11626,
        },
    ],
};
