/**
 * Load tables with column roles on the Data page: from an open project, Quick actions > New from
 * data... opens the Data page; it reads one or two tables, the user sets a column's role, the direction
 * and what a higher weight means, and Load makes the graph those roles describe (design/user-research/
 * app-coverage/acceptance/common-functionality.md, "Load tables with column roles on the Data page").
 *
 * The crew files in fixtures/ hold one five-person crew (ana, ben, cara, dev, eli).
 */
import assert from "node:assert/strict";

import { newFromData, openSample } from "../steps.mjs";

/**
 * On the Data page, one column's role, picked from its Role list.
 * @param u the user's hands
 * @param column the column
 * @param role the role's word ("From", "Key", ...), or a pattern for one the page marks ("Date or
 *   time (suggested)")
 */
async function setRole(u, column, role) {
    await u.click(u.page.getByLabel(`Role of ${column}`, { exact: true }));
    await u.page.getByRole("option", typeof role === "string" ? { name: role, exact: true } : { name: role }).click();
}

/**
 * The Data page's "More" menu, one of its groups ("Load options", "File settings"), then one choice
 * in it.
 * @param u the user's hands
 * @param group the group
 * @param choice the choice's group label ("Direction")
 * @param value the value's word ("Directed")
 */
async function setOption(u, group, choice, value) {
    await u.click(u.page.getByRole("region", { name: "Data page" }).getByRole("button", { name: "More", exact: true }));
    await u.page.getByRole("menuitem", { name: group }).click();
    await u.page.getByRole("radiogroup", { name: choice }).getByText(value, { exact: true }).click();
    await u.key("Escape");
}

/**
 * The Data page's Load, and the wait until the graph holds what it made.
 * @param u the user's hands
 * @param nodes the node count the graph then holds
 */
async function load(u, nodes) {
    await u.click(u.page.getByRole("region", { name: "Data page" }).getByRole("button", { name: "Load", exact: true }));
    await u.page.getByRole("treeitem", { name: new RegExp(String.raw`^Everything, .*\b${nodes} nodes?\b`) }).waitFor();
}

// Why the place roles cannot be set yet: the Data page offers a column only the roles graphty-element's
// LOAD_ROLES lists for its table (graphty-element/src/session/draft.ts), and those hold no Latitude,
// Longitude, X, Y or Z, though the page has words for them (graphty/src/workspace/data-page/words.ts).
const NO_PLACE_ROLES =
    "the Data page's Role list offers no Latitude, Longitude, X, Y or Z role: it lists graphty-element's LOAD_ROLES (key, name, time and kind for nodes), so these columns are only detected, never chosen";

/**
 * Runs in the page: the graph's size.
 * @param s the session
 * @returns nodes and edges
 */
const size = (s) => ({ nodes: s.data.nodes().length, edges: s.data.edges().length });

/**
 * The walk's start: the Florentine families sample open, then New from data... with the files.
 * @param u the user's hands
 * @param files the files
 */
async function start(u, files) {
    await u.step("open the Florentine families sample", () => openSample(u, "Florentine families"));
    await u.step(`Quick actions, New from data..., then ${files.join(" and ")}`, () => newFromData(u, files));
}

export default {
    id: "load-tables-with-column-roles",
    name: "Load tables with column roles on the Data page",
    cases: [
        {
            name: "an edge table: From, To and Weight, directed, higher means closer",
            async walk(u) {
                await start(u, ["crew-shifts.csv"]);
                await u.step("source is From, target is To, hours is Weight", async () => {
                    await setRole(u, "source", "From");
                    await setRole(u, "target", "To");
                    await setRole(u, "hours", "Weight");
                });
                await u.step("Load options: Direction Directed, Higher means Closer", async () => {
                    await setOption(u, "Load options", "Direction", "Directed");
                    await setOption(u, "Load options", "Higher means", "Closer");
                });
                await u.step("Load", () => load(u, 6));
            },
            checks: {
                "one edge per row, 7, between the 6 names the rows hold": async (g) =>
                    assert.deepEqual(await g.session(size), { nodes: 6, edges: 7 }),
                "the graph is directed and a higher weight means closer": async (g) =>
                    assert.deepEqual(
                        await g.session((s) => [s.config.data.directed, s.config.data.knownFields.edgeWeightMeaning]),
                        [true, "strength"],
                    ),
            },
        },
        {
            name: "a node table: Key",
            async walk(u) {
                await start(u, ["crew-members.csv"]);
                await u.step("id is Key", () => setRole(u, "id", "Key"));
                await u.step("Load", () => load(u, 5));
            },
            checks: {
                "one node per row, keyed by id": async (g) =>
                    assert.deepEqual(
                        await g.session((s) =>
                            s.data
                                .nodes()
                                .map((n) => n.id)
                                .sort((a, b) => String(a).localeCompare(String(b))),
                        ),
                        ["ana", "ben", "cara", "dev", "eli"],
                    ),
            },
        },
        {
            name: "a node table and an edge table, unmatched ends left out",
            async walk(u) {
                await start(u, ["crew-members.csv", "crew-shifts.csv"]);
                await u.step("Unmatched ends: Leave out", () =>
                    u.page
                        .getByRole("region", { name: "Match report" })
                        .getByText("Leave out", { exact: true })
                        .click(),
                );
                await u.step("Load", () => load(u, 5));
            },
            checks: {
                "the 5 people and the 6 shifts between them; fay's shift is left out": async (g) =>
                    assert.deepEqual(await g.session(size), { nodes: 5, edges: 6 }),
            },
        },
        {
            name: "a node table and an edge table, unmatched ends added",
            async walk(u) {
                await start(u, ["crew-members.csv", "crew-shifts.csv"]);
                await u.step("Unmatched ends: Add", () =>
                    u.page.getByRole("region", { name: "Match report" }).getByText("Add", { exact: true }).click(),
                );
                await u.step("Load", () => load(u, 6));
            },
            checks: {
                "fay is added as a node, and all 7 shifts are edges": async (g) =>
                    assert.deepEqual(await g.session(size), { nodes: 6, edges: 7 }),
            },
        },
        {
            name: "a two-mode membership table",
            async walk(u) {
                await start(u, ["crew-club-memberships.csv"]);
                await u.step("person is From, club is To", async () => {
                    await setRole(u, "person", "From");
                    await setRole(u, "club", "To");
                });
                await u.step("Load", () => load(u, 7));
            },
            checks: {
                "5 people and 2 clubs, one edge per membership": async (g) =>
                    assert.deepEqual(await g.session(size), { nodes: 7, edges: 6 }),
            },
        },
        {
            name: "an edge table with a Date or time column",
            async walk(u) {
                await start(u, ["crew-shifts-dated.csv"]);
                await u.step("day is Date or time", () => setRole(u, "day", /^Date or time/));
                await u.step("Load", () => load(u, 5));
            },
            checks: {
                "the 6 dated shifts load": async (g) => assert.deepEqual(await g.session(size), { nodes: 5, edges: 6 }),
                "day is the graph's time column": async (g) =>
                    assert.deepEqual(await g.session((s) => s.time.field), { edges: { start: "day" } }),
            },
        },
        {
            name: "a table with Latitude and Longitude",
            async walk(u) {
                await start(u, ["crew-homes.csv"]);
                await u.step("Load, the lat and lon columns as the page read them", () => load(u, 5));
            },
            checks: {
                "lat and lon are the graph's location columns": async (g) =>
                    assert.deepEqual(
                        await g.session((s) => {
                            const columns = s.layout.locationColumns();
                            return [columns.latitude, columns.longitude];
                        }),
                        ["lat", "lon"],
                    ),
            },
            pending: [
                {
                    step: 2,
                    action: "Give lat the Latitude role and lon the Longitude role on the Data page",
                    reason: NO_PLACE_ROLES,
                },
            ],
        },
        {
            name: "a table with X and Y positions",
            async walk(u) {
                await start(u, ["crew-seats.csv"]);
                await u.step("Load, the x and y columns as the page read them", () => load(u, 5));
            },
            checks: {
                "the graph opens on the file's positions: ana at (0, 100), ben at (95, 31)": async (g) =>
                    assert.deepEqual(
                        await g.session((s) => {
                            const at = (id) => {
                                const p = s.positions.get(id);
                                return [p.x, p.y];
                            };
                            return { ana: at("ana"), ben: at("ben") };
                        }),
                        { ana: [0, 100], ben: [95, 31] },
                    ),
            },
            pending: [
                {
                    step: 2,
                    action: "Give x the X role and y the Y role on the Data page",
                    reason: NO_PLACE_ROLES,
                },
            ],
            knownBugs: [
                {
                    check: "the graph opens on the file's positions: ana at (0, 100), ben at (95, 31)",
                    bug: 11341,
                },
            ],
        },
    ],
};
