/**
 * Declare a field role: Data place > a source's "Add to node attributes" or "Add to edge attributes" (the
 * Fields "+") gives a column a role -- Time (with an End), Kind, Latitude and Longitude, X, Y and Z -- and
 * the app turns on what the role enables (design/user-research/app-coverage/acceptance/common-functionality.md,
 * "Declare a field role in Fields").
 *
 * depot-roles.graphml holds six depots whose columns are named so the app finds no role by itself
 * (began, ended, north, east, px, py, pz). Kind is a load-time role, offered for a table file the app can
 * read again: neighbors.csv's edges and people.csv's nodes.
 *
 * Setting a time field sets only the field: the Timeline dock opens with its own command, Timeline (T)
 * (graphty/src/workspace/time/timeActions.ts, designate), so the Time case opens it with T.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

import { canvasTool, keyboardToDrawing, openFile, place } from "../steps.mjs";

/**
 * A data file's text, from fixtures/ or else the design studio's files, as `u.file` finds it. (Importing
 * the runner from a test file would wait on the runner's own loading.)
 * @param name the file
 * @returns its text
 */
function readData(name) {
    const fixture = new URL(`../fixtures/${name}`, import.meta.url);
    return readFileSync(
        existsSync(fixture) ? fixture : new URL(`../../../../design/ui/studio/tool/files/${name}`, import.meta.url),
        "utf8",
    );
}

const DEPOTS = "depot-roles.graphml";

/**
 * Each depot's position columns, read from the file.
 * @returns id to [px, py, pz]
 */
function depotPositions() {
    const text = readData(DEPOTS);
    const out = {};
    for (const [, id, body] of text.matchAll(/<node id="([^"]+)">(.*?)<\/node>/g)) {
        const value = (key) => Number(new RegExp(`<data key="${key}">([^<]*)<`).exec(body)[1]);
        out[id] = [value("n6"), value("n7"), value("n8")];
    }
    return out;
}

/**
 * A source's "+" for one side, then the role, then the column in its submenu.
 * @param u the user's hands
 * @param side "node" or "edge"
 * @param role the role, as the menu names it
 * @param column the column
 */
async function declare(u, side, role, column) {
    await u.click(`Add to ${side} attributes`);
    await u.page.getByRole("menuitem", { name: role, exact: true }).hover();
    await u.page.getByRole("menuitem", { name: column, exact: true }).click();
}

/**
 * Open a file, then the Data place.
 * @param u the user's hands
 * @param file the file
 */
async function openData(u, file) {
    await u.step(`open ${file}`, () => openFile(u, file));
    await u.step("the Data place", () => place(u, "Data"));
}

/**
 * The check that Fields lists the role's entry with its column.
 * @param name the entry's combobox name
 * @param column the column
 * @returns the check
 */
const listed = (name, column) => ({
    [`Fields lists ${name}: ${column}`]: async (g) =>
        assert.equal(
            await g.page
                .getByRole("region", { name: "Data place" })
                .getByRole("combobox", { name, exact: true })
                .inputValue(),
            column,
        ),
});

export default {
    id: "declare-a-field-role",
    name: "Declare a field role in Fields",
    cases: [
        {
            name: "Time",
            async walk(u) {
                await openData(u, DEPOTS);
                await u.step("Add to node attributes > Time > began", () => declare(u, "node", "Time", "began"));
                await u.step("Timeline (T)", async () => {
                    const dock = u.page.getByRole("region", { name: "Timeline" });
                    await u.page.getByRole("combobox", { name: "Node time", exact: true }).waitFor();
                    // declaring a time field does not open the dock (timeActions.ts, designate); T (timeline.toggle) toggles it once the keyboard is out of every field
                    await dock.waitFor({ state: "hidden" });
                    await place(u, "Graph");
                    await keyboardToDrawing(u);
                    await u.key("t");
                    await dock.waitFor();
                });
                // the Fields check reads the Data place; the Timeline dock is not tied to a place (TimeDock.tsx)
                await u.step("back to the Data place", () => place(u, "Data"));
            },
            checks: {
                "the graph's node time is the began column": async (g) =>
                    assert.equal(await g.session((s) => s.time.field?.nodes?.start), "began"),
                ...listed("Node time", "began"),
                "the Timeline dock is open": async (g) =>
                    assert.ok(await g.page.getByRole("region", { name: "Timeline" }).isVisible()),
            },
        },
        {
            name: "Time with End",
            async walk(u) {
                await openData(u, DEPOTS);
                await u.step("Add to node attributes > Time > began", () => declare(u, "node", "Time", "began"));
                await u.step("End > ended", async () => {
                    await u.page.getByRole("combobox", { name: "Node time end" }).click();
                    await u.page.getByRole("option", { name: "ended", exact: true }).click();
                });
            },
            checks: {
                "the graph's node time runs from began to ended": async (g) =>
                    assert.deepEqual(await g.session((s) => [s.time.field?.nodes?.start, s.time.field?.nodes?.end]), [
                        "began",
                        "ended",
                    ]),
                ...listed("Node time end", "ended"),
            },
        },
        {
            name: "Kind (edges)",
            async walk(u) {
                await openData(u, "neighbors.csv");
                await u.step("Add to edge attributes > Kind > kind", () => declare(u, "edge", "Kind", "kind"));
            },
            checks: {
                "the edge kinds are the kind column's values, with their counts": async (g) =>
                    assert.deepEqual(
                        await g.session((s) => {
                            const k = s.data.kinds().edges;
                            return {
                                column: k?.column,
                                values: Object.fromEntries((k?.values ?? []).map((v) => [v.value, v.count])),
                            };
                        }),
                        { column: "kind", values: { neighbors: 16, family: 8, coworkers: 6 } },
                    ),
                ...listed("Kind", "kind"),
            },
        },
        {
            name: "Kind (nodes)",
            async walk(u) {
                await openData(u, "people.csv");
                await u.step("Add to node attributes > Kind > team", () => declare(u, "node", "Kind", "team"));
            },
            checks: {
                // the element reads a load-time Kind into its own kind column, so only the values are the file's
                "the node kinds are the team column's values, with their counts": async (g) =>
                    assert.deepEqual(
                        await g.session((s) =>
                            Object.fromEntries((s.data.kinds().nodes?.values ?? []).map((v) => [v.value, v.count])),
                        ),
                        { Programs: 3, Finance: 2, Outreach: 3, Operations: 3, Director: 1 },
                    ),
                ...listed("Kind", "team"),
            },
        },
        {
            name: "Latitude and Longitude",
            async walk(u) {
                await openData(u, DEPOTS);
                await u.step("Add to node attributes > Latitude > north", () =>
                    declare(u, "node", "Latitude", "north"),
                );
                await u.step("Add to node attributes > Longitude > east", () =>
                    declare(u, "node", "Longitude", "east"),
                );
                await u.step("the canvas toolbar's Layout", () => u.click(canvasTool(u, "Layout")));
            },
            checks: {
                "the graph's location columns are north and east": async (g) =>
                    assert.deepEqual(
                        await g.session((s) => {
                            const l = s.layout.locationColumns();
                            return [l.latitude, l.longitude];
                        }),
                        ["north", "east"],
                    ),
                "the Layout list offers Map": async (g) => {
                    const map = g.page
                        .getByRole("listbox", { name: "Layouts" })
                        .getByRole("option")
                        .filter({ has: g.page.getByText("Map", { exact: true }) });
                    assert.ok(await map.isEnabled(), "the Map option is not disabled");
                },
            },
        },
        {
            name: "X / Y / Z",
            async walk(u) {
                await openData(u, DEPOTS);
                for (const [role, column] of [
                    ["X", "px"],
                    ["Y", "py"],
                    ["Z", "pz"],
                ])
                    await u.step(`Add to node attributes > ${role} > ${column}`, () =>
                        declare(u, "node", role, column),
                    );
                await u.step("Layout > Keep positions > Apply", async () => {
                    await u.click(canvasTool(u, "Layout"));
                    await u.page
                        .getByRole("listbox", { name: "Layouts" })
                        .getByRole("option")
                        .filter({ has: u.page.getByText("Keep positions", { exact: true }) })
                        .click();
                    await u.page
                        .getByRole("form", { name: "Keep positions" })
                        .getByRole("button", { name: "Apply" })
                        .click();
                });
            },
            checks: {
                "each depot is drawn at its px, py and pz": async (g) => {
                    const at = await g.session(async (s) => {
                        await s.layout.settle();
                        return Object.fromEntries(
                            s.data.nodes().map((n) => {
                                const p = s.positions.get(n.id);
                                return [n.id, [p.x, p.y, p.z]];
                            }),
                        );
                    });
                    assert.deepEqual(at, depotPositions());
                },
            },
        },
    ],
};
