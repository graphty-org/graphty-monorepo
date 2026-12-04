/**
 * W1096 Deforestation Due Diligence Statement from Plot to Product (EUDR): 12 plots (2 without
 * coordinates) on a map, linked plot to cooperative to mill to batch; two plots are flagged as a
 * set and a card keeps what they feed. The walk switches the map to the Layered supply tree. GeoJSON
 * import, geometry validation, compliance propagation and lasso selection on the map are pending.
 *
 * Differences from the plan, from the source: the plot table opens with "Open a file" (its id column
 * makes it a node table) and lat and lon are declared as the location roles; the supply table is
 * added as a source (session.data.import, mode "merge"), which adds the cooperatives, mills and
 * batches; the map notice is read in the prepare, before the 'Fed by flagged' card hides nodes (the
 * notice counts the nodes shown) and before the walk changes the layout.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-15.json, W1096.
 */
import assert from "node:assert/strict";

import { addSource, csvRows } from "../prepare-data.mjs";
import { declareLocation, mapLayout } from "../prepare-analysis.mjs";
import { layeredLayout } from "../steps.mjs";

const SUPPLY = csvRows("w1096-supply.csv");
const PLACED = csvRows("w1096-plots.csv").filter((r) => r.lat !== "");
const stage = (id) => (id.startsWith("P") ? "plot" : id.split(" ")[0].toLowerCase());

/** The map's notice and the placed plots' positions, read before the walk. */
const before = { notice: "", at: [] };

export default {
    id: "W1096",
    name: "Deforestation Due Diligence Statement from Plot to Product (EUDR)",
    data: "fixtures/w1096-plots.csv (12 plots, 2 without coordinates) and w1096-supply.csv (17 links)",

    async prepare(p) {
        await p.openFile("w1096-plots.csv");
        await declareLocation(p, "lat", "lon");
        await addSource(p, "w1096-supply.csv");
        await p.session((s) => s.config.set({ data: { directed: true } }));
        await mapLayout(p);
        // read before the card below hides what the flagged plots do not feed: the notice counts the
        // nodes shown
        const notice = p.page.getByText(/nodes? unplaced/).first();
        await notice.waitFor();
        before.notice = await notice.innerText();
        before.at = await p.session(
            (s, ids) => ids.map((id) => [s.positions.get(id).x, s.positions.get(id).y]),
            PLACED.map((r) => r.id),
        );
        await p.session(async (s) => {
            const set = await s.sets.createFrom({ nodes: ["P3", "P7"] }, { name: "Flagged plots" });
            await s.visibility.addCondition({
                effect: "keep",
                name: "Fed by flagged",
                rule: {
                    kind: "union",
                    side: "nodes",
                    within: "graph",
                    branches: [
                        {
                            start: "none",
                            steps: [{ op: "add", rule: { kind: "hops", of: { set }, direction: "out" } }],
                        },
                    ],
                },
            });
            await s.selection.apply({ nodes: ["P7"] }, "replace", { cause: "user" });
        });
    },

    async walk(u) {
        await u.step("3. Show the supply tree from plots to the batch", async () => {
            await layeredLayout(u, "TB");
            await u.page.getByText(/nodes? unplaced/).waitFor({ state: "hidden" });
        });
    },

    checks: {
        "on the map, 8 of the 18 nodes were unplaced (2 plots and the 6 the supply links add)": async () =>
            assert.match(before.notice, /\b8 of 18 nodes unplaced\b/),
        "on the map, the 10 plots with coordinates sat at them": () => {
            // x in proportion to longitude, y in latitude's order (the same way for every plot)
            const { at } = before;
            const n = PLACED.length - 1;
            const scale = (at[n][0] - at[0][0]) / (PLACED[n].lon - PLACED[0].lon);
            assert.ok(PLACED.length === 10 && scale > 0, `x grows eastward: ${JSON.stringify(at)}`);
            for (const [i, plot] of PLACED.entries())
                assert.ok(
                    Math.abs(at[i][0] - at[0][0] - scale * (plot.lon - PLACED[0].lon)) <= scale * 0.0001,
                    `${plot.id} x ${at[i][0]}`,
                );
            const latSign = Math.sign((at[n][1] - at[0][1]) / (PLACED[n].lat - PLACED[0].lat));
            for (const [i, plot] of PLACED.entries())
                if (i > 0) assert.equal(Math.sign((at[i][1] - at[i - 1][1]) / (plot.lat - PLACED[i - 1].lat)), latSign);
            assert.notEqual(latSign, 0);
        },
        "the set 'Flagged plots' holds P3 and P7": async (g) => {
            const members = await g.session(async (s) => {
                const set = s.sets.list().find((x) => x.name === "Flagged plots");
                await s.selection.apply({ scope: { set: set.id } }, "replace", { cause: "user" });
                return s.selection.nodes.map(String).sort();
            });
            assert.deepEqual(members, ["P3", "P7"]);
        },
        "with 'Fed by flagged' on, the nodes shown are exactly what P3 and P7 reach": async (g) => {
            const reach = new Set(["P3", "P7"]);
            for (let grew = true; grew;) {
                grew = false;
                for (const { from, to } of SUPPLY)
                    if (reach.has(from) && !reach.has(to)) {
                        reach.add(to);
                        grew = true;
                    }
            }
            const shown = await g.session((s) =>
                s.data
                    .nodes({ scope: "visible" })
                    .map((n) => String(n.id))
                    .sort(),
            );
            assert.deepEqual(shown, [...reach].sort());
        },
        "the tree puts plots, cooperatives, mills and batches each on one rank, and the ranks differ": async (g) => {
            const ys = await g.session((s) =>
                s.data.nodes({ scope: "visible" }).map((n) => [String(n.id), s.positions.get(n.id).y]),
            );
            const by = {};
            for (const [id, y] of ys) {
                by[stage(id)] ??= new Set();
                by[stage(id)].add(Math.round(y * 1000) / 1000);
            }
            assert.deepEqual(Object.keys(by).sort(), ["batch", "coop", "mill", "plot"]);
            for (const [name, set] of Object.entries(by)) assert.equal(set.size, 1, `${name}: ${[...set]}`);
            assert.equal(new Set(Object.values(by).map((set) => [...set][0])).size, 4);
        },
        "the map notice no longer shows": async (g) =>
            assert.equal(await g.page.getByText(/nodes? unplaced/).count(), 0),
    },

    pending: [
        {
            step: 1,
            action: "Import GeoJSON plot files (points and polygons)",
            reason: "geospatial-file-io (pending: missing; shared step open-an-unsupported-format): no GeoJSON reader; plots with a latitude and longitude CSV load instead",
        },
        {
            step: 2,
            action: "Validate geometry (rings, holes, six decimals, country code, 25 MB cap)",
            reason: "data-validation (missing): no geometry validation",
        },
        {
            step: 4,
            action: "Show that every input to a mixed node is traced and compliant",
            reason: "dependency-propagation (missing): no propagation rule",
        },
        {
            step: 5,
            action: "Select plots inside a drawn area on the map",
            reason: "spatial-selection (element-only): the element's lasso is off in the app",
        },
    ],
    knownBugs: [],
};
