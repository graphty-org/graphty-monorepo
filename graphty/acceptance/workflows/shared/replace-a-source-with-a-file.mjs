/**
 * Replace a source with a newer file: a source's menu in Data place > Sources > "Replace with file..."
 * reads a same-layout file in its place, keeps the ids of the rows that stayed, and reports what was added,
 * removed and changed (design/user-research/app-coverage/acceptance/common-functionality.md, "Replace a
 * source with a newer file").
 *
 * team.csv is 16 edges among 12 people. team-next-season.csv drops the three rows that name Gil or join Jo
 * to Kit, adds two rows for a newcomer, Mo, and changes the weight of Abe to Bo from 3 to 6: nodes +1 -1,
 * edges +2 -3 and 1 changed, 15 edges among 12 people.
 */
import assert from "node:assert/strict";

import { analyze, openFile, place } from "../steps.mjs";

/**
 * team.csv's menu > Replace with file..., then team-next-season.csv in the chooser.
 * @param u the user's hands
 */
async function replace(u) {
    await place(u, "Data");
    await u.page.getByRole("tab", { name: "Sources", exact: true }).click();
    await u.click("team.csv menu");
    await u.upload(u.page.getByRole("menuitem", { name: "Replace with file...", exact: true }), "team-next-season.csv");
}

/**
 * In the page: every node id and every edge as its two ends and weight.
 * @param s the session
 * @returns the facts
 */
const graphFacts = (s) => ({
    nodes: s.data
        .nodes()
        .map((n) => String(n.id))
        .sort(),
    edges: s.data.edges().length,
    abeBo: s.data.edges().find((e) => String(e.source) === "Abe" && String(e.target) === "Bo")?.weight,
});

/**
 * team.csv's rows that team-next-season.csv keeps (Abe to Bo with its new weight), as "source>target", each
 * with its row's place in team.csv. Opened on a fresh page, team.csv's edges take the ids "0" to "15" in row
 * order; team-next-season.csv's own order would number them differently from the seventh row on.
 */
const KEPT_ROWS = [
    ["Abe>Bo", 0],
    ["Abe>Cy", 1],
    ["Bo>Cy", 2],
    ["Cy>Di", 3],
    ["Di>Ed", 4],
    ["Ed>Flo", 5],
    ["Ed>Hal", 8],
    ["Hal>Ida", 9],
    ["Ida>Jo", 10],
    ["Jo>Hal", 11],
    ["Bo>Kit", 12],
    ["Kit>Lu", 13],
    ["Lu>Abe", 14],
];

const NEXT_SEASON = ["Abe", "Bo", "Cy", "Di", "Ed", "Flo", "Hal", "Ida", "Jo", "Kit", "Lu", "Mo"];

/** What every case checks once the file is replaced. */
const replaced = {
    "the graph is the new file's: 12 people with Mo and without Gil, and 15 edges": async (g) => {
        const f = await g.session(graphFacts);
        assert.deepEqual(f.nodes, [...NEXT_SEASON].sort());
        assert.equal(f.edges, 15);
    },
    "the rows the new file keeps keep their edge ids from team.csv": async (g) => {
        const ids = await g.session((s) =>
            Object.fromEntries(s.data.edges().map((e) => [`${String(e.source)}>${String(e.target)}`, String(e.id)])),
        );
        assert.deepEqual(
            Object.fromEntries(KEPT_ROWS.map(([pair]) => [pair, ids[pair]])),
            Object.fromEntries(KEPT_ROWS.map(([pair, row]) => [pair, String(row)])),
        );
    },
    "Abe to Bo carries the new weight, 6": async (g) => assert.equal(Number((await g.session(graphFacts)).abeBo), 6),
    "the source keeps its place and key, now reading the new file's counts": async (g) =>
        assert.deepEqual(await g.session((s) => s.data.sources().map((x) => ({ key: x.key, counts: x.counts }))), [
            { key: "s1", counts: { nodes: 12, edges: 15 } },
        ]),
};

export default {
    id: "replace-a-source-with-a-file",
    name: "Replace a source with a newer file",
    cases: [
        {
            name: "same layout, rows added and removed",
            async walk(u) {
                await u.step("open team.csv", () => openFile(u, "team.csv"));
                await u.step("team.csv's menu > Replace with file... > team-next-season.csv", () => replace(u));
            },
            checks: {
                ...replaced,
                "the receipt says: nodes +1 -1, edges +2 -3 and 1 changed": async (g) =>
                    // the receipt's toast times out; the status line keeps its words for the reader
                    assert.equal(
                        (
                            await g.page
                                .getByRole("status")
                                .filter({ hasText: /^Replaced team\.csv/ })
                                .innerText()
                        ).trim(),
                        "Replaced team.csv with team-next-season.csv: nodes +1 -1, edges +2 -3 1 changed",
                    ),
            },
        },
        {
            name: "replace then rerun stale results",
            async walk(u) {
                await u.step("open team.csv", () => openFile(u, "team.csv"));
                await u.step("Analyze, then Run Degree", () => analyze(u, "Degree"));
                await u.step("team.csv's menu > Replace with file... > team-next-season.csv", () => replace(u));
                await u.step("Calculated > Degree > Values: the result is out of date, Rerun", async () => {
                    await u.page.getByRole("tab", { name: "Calculated", exact: true }).click();
                    await u.page
                        .getByRole("region", { name: "Data place" })
                        .getByRole("button", { name: /^Degree( |$)/ })
                        .first()
                        .click();
                    const inspector = u.page.getByRole("complementary", { name: "Inspector" });
                    await inspector.getByRole("tab", { name: "Values", exact: true }).click();
                    await inspector
                        .getByText(/^Data changed since this run$/)
                        .first()
                        .waitFor();
                    await inspector.getByRole("button", { name: "Rerun", exact: true }).click();
                });
            },
            checks: {
                ...replaced,
                "the Degree result is current again, and each person's value is their degree in the new file": async (
                    g,
                ) => {
                    const f = await g.session((s) => {
                        const run = s.runs.get("degree");
                        const counted = {};
                        for (const e of s.data.edges())
                            for (const end of [String(e.source), String(e.target)])
                                counted[end] = (counted[end] ?? 0) + 1;
                        return {
                            status: run?.status,
                            stale: run?.stale ?? null,
                            values: s.data.nodes().map((n) => [String(n.id), run?.result?.node(n.id)?.value ?? null]),
                            counted: s.data.nodes().map((n) => [String(n.id), counted[String(n.id)] ?? 0]),
                        };
                    });
                    assert.equal(f.status, "succeeded");
                    assert.equal(f.stale, null);
                    assert.deepEqual(f.values, f.counted);
                },
            },
        },
    ],
};
