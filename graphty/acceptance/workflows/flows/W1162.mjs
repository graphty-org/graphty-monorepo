/**
 * W1162 Open a Specialist Interchange File and Check What Was Read: the base open is the plan's step
 * 17, the dynamic GEXF (8 nodes with time intervals) through Start page > Open a file. The walk then
 * opens an XGMML network (10 nodes, 12 edges, node attributes of types string, integer and real)
 * through the Data page with its format chosen by hand, reads the preview, loads it, reads the
 * source's report and the Overview's counts. Because the base open is a different file, the XGMML
 * counts, source line and attributes can only come from the walked Load. Unsupported formats,
 * naming the reader for an unrecognized file and the egocentric survey tables are pending.
 *
 * Differences from the plan, from the source: the column type glyphs have no accessible name, so
 * the types are read from graphty-element (session.data.attributes()); the Overview is opened from
 * the Graph place's title, as graphValues does; the plan's base open (the XGMML file) is replaced by
 * the dynamic GEXF, so the walked Load is the only thing that can make the XGMML network. The GEXF's
 * counts and time facts are read at the end of prepare (before the walk replaces that graph) and
 * asserted in a check.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-15.json, W1162.
 */
import assert from "node:assert/strict";

import { graphValues, newFromData, place } from "../steps.mjs";

const FILE = "w1162-network.xgmml";
const DYNAMIC = "w1162-dynamic.gexf";

// what the dynamic GEXF opened as, read at the end of prepare, before the walk replaces it
let dynamic = null;

/**
 * For checks: one of the Overview's numbers, as the reader sees it.
 * @param g the readers
 * @param name the number's label
 * @returns the number
 */
async function overview(g, name) {
    const text = await g.page
        .getByRole("group", { name: "Overview" })
        .getByRole("group", { name, exact: true })
        .innerText();
    return Number(text.replace(name, "").replaceAll(",", "").trim());
}

export default {
    id: "W1162",
    name: "Open a Specialist Interchange File and Check What Was Read",
    data: "fixtures/w1162-network.xgmml (10 nodes, 12 edges; string, integer and real node attributes)",

    async prepare(p) {
        // the plan's step 17, through the UI: Start page > Open a file > w1162-dynamic.gexf
        await p.openFile(DYNAMIC);
        dynamic = await p.session((s) => ({
            nodes: s.data.nodes().length,
            field: s.time.field,
            extent: s.time.extent(),
        }));
    },

    async walk(u) {
        const page = u.page.getByRole("region", { name: "Data page" });
        await u.step("1. Override the detected format", async () => {
            await newFromData(u, [FILE]);
            // the Format select is in the page's "More" menu, File settings
            await page.getByRole("button", { name: "More", exact: true }).click();
            await u.page.getByRole("menuitem", { name: /^File settings/ }).click();
            await u.page
                .getByRole("textbox", { name: /^Format/ })
                .or(u.page.getByRole("combobox", { name: /^Format/ }))
                .first()
                .click();
            await u.page.getByRole("option", { name: /^XGMML/ }).click();
            // the pick reads the file again, which takes File settings off the page: open it again
            await page.getByRole("button", { name: "More", exact: true }).click();
            await u.page.getByRole("menuitem", { name: /^File settings/ }).click();
            const format = await u.page
                .getByRole("textbox", { name: /^Format/ })
                .or(u.page.getByRole("combobox", { name: /^Format/ }))
                .first()
                .inputValue();
            if (!/XGMML/.test(format)) throw new Error(`the Format select shows ${format}`);
            // closed again, as the pick left it, so it covers nothing the next steps read or press
            await u.page.getByRole("button", { name: "Close File settings", exact: true }).click();
        });
        await u.step("2. Preview nodes and edges with the format's fields as typed columns", async () => {
            await page
                .getByText(/\b10 nodes\b/)
                .first()
                .waitFor();
            await page
                .getByText(/\b12 edges\b/)
                .first()
                .waitFor();
            const preview = await page.innerText();
            for (const column of ["name", "rank", "score"])
                if (!new RegExp(String.raw`\b${column}\b`).test(preview))
                    throw new Error(`the preview has no ${column} column`);
        });
        await u.step("3. Load and read the report", async () => {
            await page.getByRole("button", { name: /^Load/ }).click();
            await place(u, "Data");
            await u.page.getByRole("tab", { name: "Sources", exact: true }).click();
            await u.page.getByRole("listitem", { name: FILE, exact: true }).waitFor();
        });
        await u.step("4. Compare node and edge counts with the file's record counts", async () => {
            // step 3 left the Data place open; the graph's title is in the Graph place
            await place(u, "Graph");
            await graphValues(u);
            // the inspector keeps the graph's Overview; the Data place's Sources tab comes back so
            // the source's line (step 3's check) is on the page beside it
            await place(u, "Data");
            await u.page.getByRole("tab", { name: "Sources", exact: true }).click();
            await u.page.getByRole("listitem", { name: FILE, exact: true }).waitFor();
        });
    },

    checks: {
        "17. the dynamic GEXF opened as 8 nodes with a time field and a range": () => {
            assert.equal(dynamic?.nodes, 8, JSON.stringify(dynamic));
            assert.ok(dynamic.field?.nodes ?? dynamic.field?.edges, `no time field: ${JSON.stringify(dynamic)}`);
            assert.ok(dynamic.extent && dynamic.extent.to > dynamic.extent.from, JSON.stringify(dynamic));
        },
        "the source's line states what the load made": async (g) => {
            const counts = await g.session((s) => s.data.lastImport().counts);
            const text = await g.page.getByRole("listitem", { name: FILE, exact: true }).innerText();
            assert.match(text, new RegExp(String.raw`\b${counts.nodes}\b`), text);
            assert.match(text, new RegExp(String.raw`\b${counts.edges}\b`), text);
            assert.deepEqual([counts.nodes, counts.edges], [10, 12]);
        },
        "the Overview reads Nodes 10 and Edges 12": async (g) => {
            assert.equal(await overview(g, "Nodes"), 10);
            assert.equal(await overview(g, "Edges"), 12);
        },
        "the nodes carry the file's typed attributes": async (g) => {
            // the plan's text, whole number and number are AttributeDescriptor types string, integer, number
            const types = await g.session((s) =>
                Object.fromEntries(
                    s.data
                        .attributes()
                        .filter((a) => a.kind === "node" && ["name", "rank", "score"].includes(a.name))
                        .map((a) => [a.name, a.type]),
                ),
            );
            assert.deepEqual(types, { name: "string", rank: "integer", score: "number" });
            const values = await g.session((s) => {
                const n = s.data.nodes()[0];
                return [typeof n.name, typeof n.rank, typeof n.score, Number.isInteger(n.rank)];
            });
            assert.deepEqual(values, ["string", "number", "number", true]);
        },
    },

    pending: [
        {
            step: 5,
            action: "Be told which reader would open an unrecognized file",
            reason: "plugin-file-reader-contract (element-only): the app cannot load third-party readers and does not name one",
        },
        ...[
            [
                6,
                "Open MITAB, KGML or other biology formats",
                "biological-network-formats",
                "no MITAB, KGML, GPML, SBML or BioPAX reader",
            ],
            [7, "Open Web of Science or RIS records", "bibliographic-record-import", "no bibliographic reader"],
            [8, "Open SharpHound zip or STIX bundle", "security-format-import", "no security format reader"],
            [
                9,
                "Open an SBOM or dbt manifest",
                "dependency-format-import",
                "only DOT is read; no SBOM or manifest reader",
            ],
            [10, "Open an RDF file (Turtle, JSON-LD)", "rdf-import", "only SPARQL endpoints load; no RDF file reader"],
            [11, "Open a Newick tree", "tree-import-and-axes", "no tree reader"],
            [12, "Open an XES event log", "event-log-import", "no event-log reader"],
            [13, "Open a FollowTheMoney stream", "investigation-format-import", "no FTM reader"],
            [14, "Open a Parquet or Arrow table", "columnar-table-import", "no columnar reader"],
            [15, "Open a GeoJSON file", "geospatial-file-io", "no GeoJSON reader"],
            [16, "Open a muxViz multilayer file", "multilayer-format-import", "no multilayer reader"],
        ].map(([step, action, capability, why]) => ({
            step,
            action,
            reason: `${capability} (pending: missing; shared step open-an-unsupported-format): ${why}`,
        })),
        {
            step: 18,
            action: "Open an egocentric survey session's person and edge tables",
            reason: "a runner limit, not a plan gap: the plan walks this step in its own short test from the start page, and the runner gives a workflow test one case with one base open (tracked as bug workflow-test-has-one-case, #11728); in this page the survey tables would replace the XGMML network the checks read",
        },
    ],
    knownBugs: [],
};
