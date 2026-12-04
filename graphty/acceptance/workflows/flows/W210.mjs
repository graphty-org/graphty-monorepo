/**
 * W210 Telegram Channel Forwarding Network Investigation: which channels forward which (a GraphML
 * of forwards with counts) with the channels' names, languages and creation dates, read for the
 * clusters behind a suspect channel (c04). The channel table, in-degree, Louvain, the ForceAtlas2
 * drawing, size by in-degree and width by forwards, the renamed cluster, the creation date as time,
 * the note, the close-up camera and, last, c04's one-step neighborhood are prepared through
 * graphty-element. The walk shows the legend, reads the distribution of creation dates on the
 * Timeline, and selects two channels in the table. Per-edge message records are missing in the app.
 *
 * Differences from the plan, found in the source: the channel table is joined onto the GraphML's
 * nodes by id (session.data.prepare onto the graph, then load with the join). The plan reads the
 * creation dates on a condition card's histogram, but a date column's condition card has no
 * histogram (Before, After or Between boxes: graphty/src/workspace/style/WhichPicker.tsx, DateCard);
 * the app draws a date column's distribution on the Timeline dock, whose bars count what is shown,
 * once the column is the time field (as the prepare makes it).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-07.json, W210.
 */
import assert from "node:assert/strict";

import { legendNames } from "../prepare-analysis.mjs";
import { fileText } from "../prepare-data.mjs";
import { canvasTool, toggleLegend } from "../steps.mjs";

export default {
    id: "W210",
    name: "Telegram Channel Forwarding Network Investigation",
    data: "fixtures/telegram-forwards.graphml (9 channels, 10 forwarding edges) with fixtures/telegram-channels.csv joined onto its nodes",

    async prepare(p) {
        await p.openFile("telegram-forwards.graphml");
        await p.session(async (s, channels) => {
            const palettes = s.catalog
                .palettes()
                .filter((palette) => palette.kind === "categorical" && palette.colors.length > 2)
                .map((palette) => palette.id);
            const style = (name) => ({
                name,
                groups: "layers",
                groupName: ({ rank, taken }) => {
                    let n = rank;
                    while (taken.includes(`Group ${n}`)) n += 1;
                    return `Group ${n}`;
                },
                groupPalettes: palettes,
            });
            const bind = async (target, channel, spec) => {
                const own = s.styles.list().find((l) => l.name === "Everything" && l.target === target);
                const proposal = s.styles.proposeEncoding({ ...spec, channel });
                if (!proposal.ok) throw new Error(`no ${channel} binding: ${JSON.stringify(proposal)}`);
                const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== channel));
                await s.styles.update(own.id, { set, encode: { ...own.encode, [channel]: proposal.binding } });
            };
            const file = new File([channels], "telegram-channels.csv", { type: "text/csv" });
            const onto = await s.data.prepare({ config: { file }, name: file.name }, { onto: "graph" });
            await onto.load({
                join: { keys: [{ file: "id", graph: "id" }], columns: ["name", "language", "created"] },
            });
            const degree = await s.runs.start("degree", { direction: "in" }, { style: style("Degree") });
            await s.runs.start("louvain", {}, { seed: 1, style: style("Louvain") });
            await s.layout.set("force", { engine: "forceatlas2", options: { seed: 1 } });
            await s.layout.settle();
            await bind("node", "node.size", { run: degree.runId, field: "value" });
            await bind("edge", "edge.width", { column: { kind: "edge", name: "forwards" } });
            const folder = s.styles.tree().find((row) => row.name === "Louvain" && row.kind === "folder");
            const first = folder?.children.find((row) => row.name === "Group 1");
            if (!first) throw new Error(`no Louvain Group 1 row: ${JSON.stringify(s.styles.tree())}`);
            await s.styles.renameRow(first.id, "Russian-language cluster");
            await s.time.setField({ nodes: { start: "data.created" } }, { asDates: true });
            s.notes.add({
                text: "Unconfirmed: claims official status",
                tags: ["unconfirmed"],
                targets: [{ node: "c04" }],
            });
            await s.views.save([{ name: "Close-up c04" }]);
            // filter-to-a-neighborhood, last, so the runs and the layout above saw the whole graph
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "neighborhood", seeds: ["c04"], depth: 1 },
            });
        }, fileText("telegram-channels.csv"));
    },

    async walk(u) {
        await u.step("12. Show the legend for the color and size encodings", async () => {
            await toggleLegend(u);
        });
        await u.step("15. Read the distribution of creation dates", async () => {
            // the canvas toolbar's Timeline (T), pressed unless the dock is open
            const timeline = canvasTool(u, "Timeline");
            if ((await timeline.getAttribute("aria-pressed")) !== "true") await u.click(timeline);
            await u.page
                .getByRole("region", { name: "Timeline" })
                .getByRole("row")
                .first()
                .waitFor({ state: "attached" });
        });
        await u.step("17. Select channels in the table and see them on the canvas", async () => {
            const table = canvasTool(u, "Table");
            if ((await table.getAttribute("aria-pressed")) !== "true") await u.click(table);
            const grid = u.page.getByRole("region", { name: "Table" }).getByRole("grid", { name: "Nodes" });
            await grid.getByRole("row", { name: /^(c01|Daily Wire Echo)\b/ }).click();
            await grid.getByRole("row", { name: /^(c04|Pravda Feed)\b/ }).click({ modifiers: ["ControlOrMeta"] });
        });
    },

    checks: {
        "the Legend region is shown with size by in-degree and width by forwards": async (g) => {
            // the card's sections are titled "<Property>: <row>"; a run's binding is named by the run
            await legendNames(g, ["Size: Degree", "Edge width: forwards"]);
            const blocks = await g.session((s) =>
                s.styles.legend().map((b) => ({ channel: b.channel, path: JSON.stringify(b.field?.path ?? null) })),
            );
            assert.ok(
                blocks.some((b) => b.channel === "node.size" && b.path.includes("degree")),
                JSON.stringify(blocks),
            );
            assert.ok(
                blocks.some((b) => b.channel === "edge.width" && b.path.includes("forwards")),
                JSON.stringify(blocks),
            );
        },
        "the Timeline's bars count the 4 dated channels shown, as graphty-element counts them, none undated": async (
            g,
        ) => {
            // each bar is a row of the dock's table: its range, then the count of what is shown
            const rows = await g.page.getByRole("region", { name: "Timeline" }).getByRole("row").allInnerTexts();
            const drawn = rows
                .map((t) => Number((t.split(/\t|\n/).at(-1) ?? "").trim().replaceAll(",", "")))
                .reduce((n, count) => n + count, 0);
            const element = await g.session((s) => ({
                binned: (s.time.bins({ scope: "visible" }) ?? []).reduce((n, bin) => n + bin.nodes, 0),
                missing: s.scope.histogram("data.created", { within: "visible" }).missing,
            }));
            assert.deepEqual({ drawn, ...element }, { drawn: 4, binned: 4, missing: 0 }, JSON.stringify(rows));
        },
        "the table selected c01 and c04, drawn as selected": async (g) => {
            const facts = await g.session((s) => {
                const selected = s.styles.list().find((l) => l.name === "Selected" && l.target === "node");
                return {
                    nodes: [...s.selection.nodes].sort(),
                    drawn: selected ? s.styles.counts(selected.id).matched : null,
                };
            });
            assert.deepEqual(facts, { nodes: ["c01", "c04"], drawn: 2 });
        },
        "c04's one-step neighborhood shows c04, c01, c05 and c06": async (g) =>
            assert.deepEqual(await g.session((s) => [...s.visibility.nodes].sort()), ["c01", "c04", "c05", "c06"]),
        "in-degree is highest for c01 and c04, 3 each": async (g) =>
            assert.deepEqual(
                await g.session((s) => {
                    const run = s.runs.list().find((r) => r.algorithm === "degree");
                    const result = s.results.get(run.id);
                    const values = s.data.nodes().map((n) => [n.id, result.node(n.id)?.value]);
                    const top = Math.max(...values.map(([, v]) => v));
                    return values
                        .filter(([, v]) => v === top)
                        .map(([id, v]) => `${id}:${v}`)
                        .sort();
                }),
                ["c01:3", "c04:3"],
            ),
        "the widest edge is c05 -> c04, 55 forwards": async (g) => {
            const widest = await g.session((s) => {
                const widths = s.data
                    .edges()
                    .map((e) => [
                        `${e.source} -> ${e.target}`,
                        Number(s.styles.explain({ edge: e.id }).merged["edge.width"]),
                    ]);
                const top = Math.max(...widths.map(([, w]) => w));
                return widths.filter(([, w]) => w === top).map(([name]) => name);
            });
            assert.deepEqual(widest, ["c05 -> c04"]);
        },
        "the channel table matched 8 channels; c09 has no row": async (g) =>
            assert.deepEqual(
                await g.session((s) => ({
                    matched: s.data.joins().find((j) => j.table.name === "telegram-channels.csv")?.matched,
                    c09: s.data.node("c09")?.language ?? null,
                })),
                { matched: 8, c09: null },
            ),
        "the Louvain groups follow language": async (g) => {
            const groups = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "louvain");
                const result = s.results.get(run.id);
                const by = {};
                for (const n of s.data.nodes()) {
                    if (!n.language) continue;
                    const key = result.node(n.id)?.group;
                    by[key] ??= new Set();
                    by[key].add(n.language);
                }
                return Object.values(by).map((languages) => [...languages]);
            });
            for (const languages of groups)
                assert.equal(languages.length, 1, `one language per group: ${JSON.stringify(groups)}`);
        },
        "the note is on c04 and the close-up camera is saved": async (g) =>
            assert.deepEqual(
                await g.session((s) => ({
                    notes: s.notes.list().map((n) => [n.tags, n.targets[0]?.node]),
                    view: s.views.has("Close-up c04"),
                })),
                { notes: [[["unconfirmed"], "c04"]], view: true },
            ),
    },

    pending: [
        {
            step: 20,
            action: "Link each edge to its forwarded messages",
            reason: "missing capability: no records behind an edge",
        },
    ],
    knownBugs: [],
};
