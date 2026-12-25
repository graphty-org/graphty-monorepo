/**
 * Read the import report: after a load, the Data place's source entry and its details state the
 * nodes and edges the load made and the edge rows it left out, and those numbers are graphty-element's
 * load report (design/user-research/app-coverage/acceptance/common-functionality.md, "Read the import
 * report").
 *
 * The data: crew-members.csv (5 people) and crew-shifts.csv (7 shifts, one of them to fay, who has
 * no row in the node table).
 */
import assert from "node:assert/strict";

import { newFromData, openFiles, openSample, place } from "../steps.mjs";

/**
 * Data, then the source entry's Collapse button: collapsing the entry selects the source, and the
 * Inspector shows its details (Statistics).
 * @param u the user's hands
 */
async function openDataSource(u) {
    await place(u, "Data");
    await u.click(u.page.getByRole("button", { name: /^Collapse crew-members\.csv/ }));
    await u.page.getByRole("complementary", { name: "Inspector" }).getByText("Statistics").waitFor();
}

export default {
    id: "read-the-import-report",
    name: "Read the import report",
    cases: [
        {
            name: "an edge table with unmatched ends, left out",
            async walk(u) {
                await u.step("open the Florentine families sample", () => openSample(u, "Florentine families"));
                await u.step("New from data..., then crew-members.csv and crew-shifts.csv", () =>
                    newFromData(u, ["crew-members.csv", "crew-shifts.csv"]),
                );
                await u.step("Unmatched ends: Leave out, then Load", async () => {
                    await u.page
                        .getByRole("region", { name: "Match report" })
                        .getByText("Leave out", { exact: true })
                        .click();
                    await u.click(u.button("Load"));
                });
                await u.step("Data, then the source's details", () => openDataSource(u));
            },
            checks: {
                "the details read 5 nodes, 6 edges and 1 row left out": async (g) => {
                    const details = g.page.getByRole("complementary", { name: "Inspector" });
                    const text = await details.innerText();
                    assert.match(text, /Nodes\s+5\b/);
                    assert.match(text, /Edges\s+6\b/);
                    assert.match(text, /Rows left out\s+1\b/);
                },
                "the details name fay, the end no node row has": async (g) =>
                    assert.match(await g.page.getByRole("complementary", { name: "Inspector" }).innerText(), /\bfay\b/),
                "graphty-element's load report says the same": async (g) =>
                    assert.deepEqual(
                        await g.session((s) => {
                            const report = s.data.lastImport();
                            const [load] = s.data.sources();
                            return {
                                nodes: report.counts.nodes,
                                edges: report.counts.edges,
                                unmatched: report.unmatched.rows,
                                leftOut: load.leftOut?.rows ?? null,
                            };
                        }),
                        { nodes: 5, edges: 6, unmatched: 1, leftOut: 1 },
                    ),
            },
        },
        {
            name: "a two-file load, nodes and edges",
            async walk(u) {
                await u.step("Open a file, then crew-members.csv and crew-shifts.csv", () =>
                    openFiles(u, ["crew-members.csv", "crew-shifts.csv"]),
                );
                await u.step("Data, then the source's details", () => openDataSource(u));
            },
            checks: {
                "the source entry reads 6 nodes and 7 edges, fay added as a node": async (g) =>
                    assert.match(
                        await g.page.getByRole("listitem", { name: /crew-members\.csv/ }).innerText(),
                        /6 nodes, 7 edges/,
                    ),
                "graphty-element's load report says the same": async (g) =>
                    assert.deepEqual(
                        await g.session((s) => {
                            const report = s.data.lastImport();
                            return { nodes: report.counts.nodes, edges: report.counts.edges };
                        }),
                        { nodes: 6, edges: 7 },
                    ),
            },
        },
    ],
};
