/**
 * W175 Quick Network, Map and Timeline Exploration (Palladio Style): letters between correspondents,
 * the correspondents' places and dates joined on, people sized by letters, a time window over
 * 1650-1675, then the same project switched from the network to the map. The switch to the map
 * with a time window already set is walked here: linked views are this workflow's own check.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-06.json, W175.
 * Corrections to the plan, from the source: s.data.editJoin only edits a join that already
 * exists (common.json, join-columns-onto-nodes), so correspondents.csv is joined onto the nodes by
 * id in one join; latitude and longitude are declared as column roles (session.data.setRole), the
 * call the Fields panel makes; the time window never hides anything, so the window's letters are
 * the shown edges not outside it.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { canvasTool } from "../steps.mjs";

const here = dirname(fileURLToPath(import.meta.url));

/**
 * The Layout list, a layout by its name, then Apply.
 * @param u the user's hands
 * @param name the layout as the list names it
 */
async function applyLayout(u, name) {
    await u.click(canvasTool(u, "Layout"));
    await u.page
        .getByRole("listbox", { name: "Layouts" })
        .getByRole("option")
        .filter({ has: u.page.getByText(name, { exact: true }) })
        .click();
    await u.page.getByRole("form", { name }).getByRole("button", { name: "Apply" }).click();
}

export default {
    id: "W175",
    name: "Quick Network, Map and Timeline Exploration (Palladio Style)",
    data: "fixtures/letters-clean.csv (19 dated letters between p01-p12) and fixtures/correspondents.csv (name, group, lat, lon, died)",

    async prepare(p) {
        await p.openFile("letters-clean.csv");
        await p.session(
            async (s, people) => {
                await s.config.set({ data: { directed: true } });
                // join-columns-onto-nodes: name, lat, lon and died from correspondents.csv, by id
                // a draft held onto the graph and loaded with the join, as the app's join screen does
                // (session.data.import ignores a join choice, issue #11096)
                const file = new File([people], "correspondents.csv", { type: "text/csv" });
                await (
                    await s.data.prepare({ config: { file }, name: file.name }, { onto: "graph" })
                ).load({
                    join: {
                        keys: [{ file: "id", graph: "id" }],
                        shape: "node-values",
                        columns: ["name", "lat", "lon", "died"],
                    },
                });
                // apply-a-layout
                await s.layout.set("force", { engine: "forceatlas2", options: { seed: 1 } });
                await s.layout.settle();
                // run-an-algorithm: Degree (letters per person), with the style the app's Run passes
                const run = await s.runs.start(
                    "degree",
                    {},
                    {
                        style: {
                            name: "Degree",
                            groups: "layers",
                            groupName: ({ rank, taken }) => {
                                let n = rank;
                                while (taken.includes(`Group ${n}`)) n += 1;
                                return `Group ${n}`;
                            },
                            groupPalettes: s.catalog
                                .palettes()
                                .filter((palette) => palette.kind === "categorical" && palette.colors.length > 2)
                                .map((palette) => palette.id),
                        },
                    },
                );
                // bind-a-node-style-to-a-column: size by Degree
                const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
                const size = s.styles.proposeEncoding({ run: run.runId, field: "value", channel: "node.size" });
                if (!size.ok) throw new Error(`no size by Degree: ${JSON.stringify(size)}`);
                await s.styles.update(own.id, {
                    set: Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "node.size")),
                    encode: { ...own.encode, "node.size": size.binding },
                });
                // declare-a-field-role: latitude, longitude and the letters' dates
                await s.data.setRole({ kind: "node", name: "lat" }, "latitude");
                await s.data.setRole({ kind: "node", name: "lon" }, "longitude");
                await s.time.setField({ edges: { start: "data.date" } }, { asDates: true });
                // move-the-timeline-window
                await s.time.window({ from: "1650-01-01", to: "1675-01-01" });
            },
            readFileSync(join(here, "../fixtures/correspondents.csv"), "utf8"),
        );
    },

    async walk(u) {
        await u.step("1. Switch the same project to the map view", () => applyLayout(u, "Map"));
    },

    checks: {
        "the layout is the map": async (g) => assert.equal(await g.session((s) => s.layout.id), "location-map"),
        "London, Cambridge and Philadelphia are placed apart, each group together": async (g) => {
            const rows = await g.session((s) => s.data.nodes().map((n) => ({ lat: n.lat, at: s.positions.get(n.id) })));
            const place = (lat) => rows.filter((r) => r.lat === lat).map((r) => r.at);
            const centers = [51.5, 52.2, 40].map((lat) => {
                const at = place(lat);
                return {
                    x: at.reduce((t, a) => t + a.x, 0) / at.length,
                    y: at.reduce((t, a) => t + a.y, 0) / at.length,
                };
            });
            const [london, cambridge, philadelphia] = centers;
            assert.ok(
                philadelphia.x < london.x && philadelphia.x < cambridge.x,
                `Philadelphia is west: ${JSON.stringify(centers)}`,
            );
            assert.ok(cambridge.y > london.y, `Cambridge is north of London: ${JSON.stringify(centers)}`);
        },
        "the time window is unchanged: the shown letters are those dated 1650 to 1675": async (g) => {
            const shown = await g.session(async (s) => {
                const outside = await s.scope.resolve({
                    define: { kind: "rule", where: { kind: "state", state: "outsideWindow" }, reading: "clipped" },
                });
                return s.data
                    .edges({ scope: "visible" })
                    .filter((e) => !outside.edges.has(e.id))
                    .map((e) => String(e.date).slice(0, 4))
                    .sort();
            });
            assert.deepEqual(shown, ["1650", "1653", "1655", "1658", "1661", "1664", "1666", "1669", "1672", "1674"]);
        },
        "people carry lat and lon from correspondents.csv and are sized by their letters": async (g) => {
            const rows = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "degree");
                const result = s.results.get(run.id);
                return s.data.nodes().map((n) => ({
                    lat: n.lat,
                    lon: n.lon,
                    degree: result.node(n.id).value,
                    size: Number(s.styles.explain({ node: n.id }).merged["node.size"]),
                }));
            });
            assert.ok(
                rows.every((r) => typeof r.lat === "number" && typeof r.lon === "number"),
                JSON.stringify(rows),
            );
            const sorted = rows.toSorted((a, b) => a.degree - b.degree);
            for (let i = 1; i < sorted.length; i++)
                assert.ok(sorted[i].size >= sorted[i - 1].size, JSON.stringify(sorted));
            assert.ok(sorted.at(-1).size > sorted[0].size, `sizes differ with Degree: ${JSON.stringify(sorted)}`);
        },
        "the project saves with its time window and layers": async (g) => {
            const saved = JSON.parse(await g.session(async (s) => (await s.project.save({ format: 1 })).text));
            const session = saved.members.find((m) => m.visibility);
            const window = session.visibility.window;
            assert.ok(window, `the saved window is set: ${JSON.stringify(session.visibility)}`);
            assert.deepEqual(
                [new Date(window.from).getUTCFullYear(), new Date(window.to).getUTCFullYear()],
                [1650, 1675],
                JSON.stringify(window),
            );
            const layers = saved.members.find((m) => m.kind === "graphty-style").layers;
            const everything = layers.find((l) => l.name === "Everything" && l.target === "node");
            assert.ok(everything, `the Everything layer is saved: ${JSON.stringify(layers.map((l) => l.name))}`);
            assert.match(String(everything.encode?.["node.size"]?.by), /degree/, JSON.stringify(everything));
        },
    },

    pending: [],
    knownBugs: [],
};
