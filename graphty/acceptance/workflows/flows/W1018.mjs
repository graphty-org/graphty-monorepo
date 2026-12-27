/**
 * W1018 Reading a Graph Deliverable Someone Else Made: a reader opens a saved project, reads its
 * legend, steps through the producer's cameras, reads the overview and follows a claim to its
 * source. The project is a fixture (fixtures/build-w1018-deliverable.mjs): the Les Miserables poster
 * with node color bound to the Degree result, two saved cameras and a second source.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-15.json, W1018.
 */
import assert from "node:assert/strict";

import { canvasTool, graphValues } from "../steps.mjs";

/**
 * A data source's entry in the Data place, as a reader sees it.
 * @param g the readers
 * @param name the source's name
 * @returns the entry's text
 */
const sourceEntry = (g, name) =>
    g.page.getByRole("list", { name: "Data sources" }).getByRole("listitem", { name, exact: true }).innerText();

export default {
    id: "W1018",
    name: "Reading a Graph Deliverable Someone Else Made",
    data: "fixtures/w1018-deliverable.graphty.json (built by fixtures/build-w1018-deliverable.mjs)",

    async prepare(p) {
        await p.openProject("w1018-deliverable.graphty.json");
        // a stale fixture fails here, loudly, rather than in the walk
        const facts = await p.session((s) => ({
            nodes: s.data.nodes().length,
            edges: s.data.edges().length,
            views: ["Overview", "Valjean's circle"].filter((name) => s.views.has(name)),
        }));
        assert.deepEqual(
            facts,
            { nodes: 77, edges: 258, views: ["Overview", "Valjean's circle"] },
            "the fixture is what its builder makes",
        );
    },

    async walk(u) {
        await u.step("2. Read the legend before the network", async () => {
            const legend = canvasTool(u, "Legend");
            if ((await legend.getAttribute("aria-pressed")) !== "true") await u.click(legend);
        });
        await u.step("4. Step through the producer's guided views", async () => {
            await u.page
                .getByRole("toolbar", { name: "Places" })
                .getByRole("button", { name: "Views", exact: true })
                .click();
            await u.click("Go to Overview");
            await u.click("Go to Valjean's circle");
        });
        await u.step("5. Read the graph overview without seeing the drawing", async () => {
            await u.page
                .getByRole("toolbar", { name: "Places" })
                .getByRole("button", { name: "Graph", exact: true })
                .click();
            await graphValues(u);
        });
        await u.step("6. Follow a claim to its source", async () => {
            // the Overview stays in the inspector while the Data place opens beside it
            await u.page
                .getByRole("toolbar", { name: "Places" })
                .getByRole("button", { name: "Data", exact: true })
                .click();
            await u.page.getByRole("listitem", { name: "w1018-letters.csv", exact: true }).waitFor();
        });
    },

    checks: {
        "the legend is shown, with node color by the Degree result": async (g) => {
            assert.ok(await g.page.getByRole("region", { name: "Legend" }).isVisible(), "the Legend region is visible");
            const blocks = await g.session((s) =>
                s.styles.legend().map((b) => ({ channel: b.channel, path: JSON.stringify(b.field?.path ?? null) })),
            );
            assert.ok(
                blocks.some((b) => b.channel === "node.color" && b.path.includes("degree")),
                JSON.stringify(blocks),
            );
        },
        "the camera is the last view gone to, Valjean's circle": async (g) => {
            const { now, saved } = await g.element((element) => ({
                now: element.getCameraState(),
                saved: element.session.views.get("Valjean's circle").camera,
            }));
            for (const part of ["position", "target"])
                for (const axis of ["x", "y", "z"])
                    assert.ok(
                        Math.abs(now[part][axis] - saved[part][axis]) < 0.01,
                        `camera ${part}.${axis}: ${now[part][axis]} is ${saved[part][axis]}`,
                    );
        },
        "the Overview's nodes, edges, density and components equal the graph's": async (g) => {
            const st = await g.session((s) => {
                const all = s.data.statistics({ scope: "all" });
                return {
                    nodes: all.nodeCount,
                    edges: all.edgeCount,
                    density: all.density,
                    components: all.components.count,
                };
            });
            const overview = g.page.getByRole("group", { name: "Overview" });
            const read = async (name) =>
                Number(
                    (await overview.getByRole("group", { name, exact: true }).innerText())
                        .replace(name, "")
                        .replaceAll(",", "")
                        .trim(),
                );
            assert.equal(await read("Nodes"), st.nodes);
            assert.equal(await read("Edges"), st.edges);
            assert.ok(
                Math.abs((await read("Density")) - st.density) < 1e-4,
                `density ${await read("Density")} is ${st.density}`,
            );
            assert.equal(await read("Components"), st.components);
        },
        "the second source's entry names the file and the edges it added": async (g) => {
            const added = await g.session((s) => s.data.sources().find((x) => x.name === "w1018-letters.csv")?.added);
            assert.deepEqual(
                added,
                { nodes: 0, edges: 4 },
                "the file added its 4 edges between characters already there",
            );
            assert.match(await sourceEntry(g, "w1018-letters.csv"), /Edge\s+4\b/);
        },
        "the first source still reads the 77 nodes and 254 edges it loaded": async (g) => {
            const counts = await g.session((s) => s.data.sources().find((x) => x.name === "Les Miserables")?.counts);
            assert.deepEqual(counts, { nodes: 77, edges: 254 });
            const text = await sourceEntry(g, "Les Miserables");
            assert.match(text, /Node\s+77\b/);
            assert.match(text, /Edge\s+254\b/);
        },
        "the two sources have different keys": async (g) => {
            const keys = await g.session((s) => s.data.sources().map((x) => x.key));
            assert.equal(new Set(keys).size, keys.length, `source keys ${JSON.stringify(keys)}`);
        },
    },

    pending: [
        {
            step: 1,
            action: "Open a shared link or embed with no install and no account",
            reason: "deep-links are missing: no URL that opens a project or view, no private share link, no viewer-only mode",
        },
        {
            step: 3,
            action: "Read the audience and handling restriction on the deliverable",
            reason: "deliverable-handling-marking is missing: no audience, handling marking or data date",
        },
    ],
    knownBugs: [
        {
            check: "the first source still reads the 77 nodes and 254 edges it loaded",
            bug: 11099,
        },
        { check: "the two sources have different keys", bug: 11099 },
    ],
};
