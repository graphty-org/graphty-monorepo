/**
 * W302 Time and Location Columns at Import: gauge stations with install and removal dates and a
 * position, some of them unparsable or unplaceable, loaded on the Data page with their columns'
 * roles chosen before Load. The base open is flows.csv through "Open a file" (it makes the workspace,
 * so Quick actions offers "New from data..."); the walk then loads the node and edge tables on the
 * Data page with installed as a date and lat / lon as the location, adds removed as the time's end
 * in Data > Fields, and opens Timeline settings, where the Untimed control must show. Choosing the
 * zone dates without one are read in, and geocoding place names, are missing in the app.
 *
 * Corrections to the plan, from the app: the Data page's Role list offers no Latitude or Longitude
 * (it lists graphty-element's LOAD_ROLES: key, name, time and kind), so lat and lon become the location
 * by graphty-element's detection of their names (as shared/load-tables-with-column-roles.mjs found);
 * and the role menu offers installed's time role as "Date or time", not "Date or time (suggested)": two of its eleven values do not parse, so graphty-element does not
 * mark the column as one that looks like time (graphty/src/workspace/data-page/choices.ts timeMarked).
 *
 * The walk opens the Data page through Quick actions because the start page's "Open a file" loads a
 * CSV at once with guessed roles (graphty/src/workspace/start/open.ts).
 *
 * Data: fixtures/gauges-dated.csv (the 11 gauges of design/ui/studio/tool/files/gauges.csv: G04 and
 * G08 with unparsable install dates, G09 with no lat, G10 with no lon, G02 and G05 removed) and
 * design/ui/studio/tool/files/flows.csv (15 rows; its end G12 is not a gauge, G03-G04 twice).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-11.json, W302.
 */
import assert from "node:assert/strict";

import { canvasTool, newFromData, place } from "../steps.mjs";

/**
 * A column's role chosen on the Data page.
 * @param u the user's hands
 * @param column the column
 * @param role the role, as the menu names it (a pattern, or the start of its name)
 */
async function role(u, column, role) {
    await u.click(u.page.getByRole("combobox", { name: `Role of ${column}`, exact: true }));
    await u.page.getByRole("option", { name: role }).first().click();
}

export default {
    id: "W302",
    name: "Time and Location Columns at Import",
    data: "fixtures/gauges-dated.csv (11 gauges) as the node table and design/ui/studio/tool/files/flows.csv (15 rows) as the edge table",

    async prepare(p) {
        await p.openFile("flows.csv");
    },

    async walk(u) {
        await u.step(
            "2. Load the node and edge tables on the Data page, with installed a date and lat / lon the location",
            async () => {
                // newFromData first answers the usage data card, which sits over the Data page's Load
                await newFromData(u, ["gauges-dated.csv", "flows.csv"]);
                const page = u.page.getByRole("region", { name: "Data page" });
                await u.click(u.page.getByRole("region", { name: "Tables" }).getByText("gauges-dated.csv").first());
                await role(u, "installed", /^Date or time/);
                // lat and lon take no role here: the Role list holds only graphty-element's LOAD_ROLES
                // (key, name, time, kind), so graphty-element detects them as the location by name
                await role(u, "id", "Key");
                await u.click(u.button("Load"));
                await page.waitFor({ state: "hidden" });
            },
        );
        await u.step("3. Add the End column to the time field to build intervals", async () => {
            await place(u, "Data");
            await u.click(u.page.getByRole("combobox", { name: / end$/ }).first());
            await u.page.getByRole("option", { name: "removed", exact: true }).click();
        });
        await u.step("Timeline (T), then Timeline settings, where the Untimed control shows", async () => {
            // the canvas toolbar's Timeline (T), pressed unless the dock is open
            const timeline = canvasTool(u, "Timeline");
            if ((await timeline.getAttribute("aria-pressed")) !== "true") await u.click(timeline);
            const dock = u.page.getByRole("region", { name: "Timeline" });
            await dock.waitFor();
            await u.click(dock.getByRole("button", { name: "Timeline settings" }));
        });
    },

    checks: {
        "the nodes' time is installed, ending at removed": async (g) => {
            const field = await g.session((s) => s.time.field?.nodes ?? null);
            assert.ok(field, "the nodes have a time field");
            assert.match(String(field.start), /(^|\.)installed$/);
            assert.match(String(field.end), /(^|\.)removed$/);
        },
        "lat and lon are the location columns": async (g) =>
            assert.match(
                JSON.stringify(await g.session((s) => s.layout.locationColumns())),
                /"lat".*"lon"|"lon".*"lat"/,
            ),
        "9 gauges carry a parsed install time and 2 do not (G04, G08)": async (g) => {
            const counts = await g.session((s) => s.time.extent()?.nodes ?? null);
            assert.deepEqual([counts?.timed, counts?.unparsed], [9, 2], JSON.stringify(counts));
        },
        "the time bins count the 9 timed gauges at their peak, and never an untimed one": async (g) => {
            // with an end column each bin counts the gauges whose interval overlaps it (TimeBin.nodes), so
            // the bins do not sum to the gauges: all 9 timed gauges run at once from G10's install
            // (2018-06-27) to G02's removal (2019-04-01), and G04 and G08, untimed, never count
            const bins = await g.session((s) => (s.time.bins() ?? []).map((b) => b.nodes));
            assert.equal(Math.max(...bins), 9, JSON.stringify(bins));
        },
        "G02 and G05 have intervals; the other dated gauges are open-ended": async (g) => {
            const spans = await g.session((s) =>
                Object.fromEntries(["G01", "G02", "G03", "G05"].map((id) => [id, s.time.spanOf({ nodes: [id] })])),
            );
            assert.ok(Number.isFinite(spans.G02?.to) && Number.isFinite(spans.G05?.to), JSON.stringify(spans));
            assert.ok(spans.G02.to <= Date.parse("2019-04-02T00:00:00Z"), JSON.stringify(spans));
            assert.ok(spans.G01.to > spans.G02.to, "G01 has no removal, so it runs on past G02's end");
        },
        "the import report names flows.csv's unmatched end G12": async (g) => {
            // an unmatched row names its missing end by role; endpoints names the column each role read
            const last = await g.session((s) => s.data.lastImport());
            const missing = (last?.rows?.unmatched ?? []).flatMap((row) =>
                row.missingEnds.map((end) => row.values[last.endpoints[end]]),
            );
            assert.ok(missing.includes("G12"), JSON.stringify(last?.rows?.unmatched));
        },
        "the import report names the unplaceable gauges (G09, G10)": async (g) => {
            // the unmatched flows row G09-G12 names G09 for another reason, so it is left out here
            const report = await g.session((s) => {
                const last = s.data.lastImport();
                return JSON.stringify({
                    last: last && { ...last, rows: { ...last.rows, unmatched: [] } },
                    issues: s.data.issues(),
                    notices: s.time.notices(),
                });
            });
            for (const id of ["G09", "G10"]) assert.ok(report.includes(`"${id}"`), `${id} in ${report.slice(0, 600)}`);
        },
        "Timeline settings show the Untimed control": async (g) =>
            assert.ok(await g.page.getByText("Untimed", { exact: false }).first().isVisible()),
    },

    pending: [
        {
            step: 2,
            action: "Give lat the Latitude role and lon the Longitude role on the Data page",
            reason: "the Data page's Role list offers no Latitude or Longitude role: it lists graphty-element's LOAD_ROLES (key, name, time and kind for nodes), so lat and lon are only detected by name, never chosen",
        },
        {
            step: 4,
            action: "Choose the time zone for dates written without one",
            reason: "element-only: graphty-element's time field accepts parseZone (graphty-element/src/session/time/zone.ts), but the app only carries an existing parseZone forward (graphty/src/workspace/data-place/Fields.tsx designateTime); the Timeline settings 'Zone' control changes the zone dates are shown in, not the zone they are parsed in",
        },
        {
            step: 7,
            action: "Geocode place names or join a cell-site reference list",
            reason: "time-location-parsing (missing): geocoding by place name needs @graphty/gazetteer (PR 7799) and a join of a cell-site list on cell id and sector has no UI",
        },
    ],
    knownBugs: [
        {
            // a load reports rows its time column cannot read (time.extent().unparsed), but no load
            // report, issue or notice names rows whose lat or lon is blank: only a location-map layout
            // run reports them (W_LOCATION_UNPARSED)
            check: "the import report names the unplaceable gauges (G09, G10)",
            bug: 11687,
        },
    ],
};
