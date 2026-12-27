/**
 * W141 Trace a Wrong GraphRAG Answer to Its Cause: an engineer takes the three entities a wrong
 * answer cited, keeps them and their neighbors, finds the path that joins two of them, colors by
 * community and reads a cited entity's community report by resting the real pointer on it. The
 * cause is written down as a note.
 *
 * The data is fixtures/graphrag-index.graphml, written by fixtures/generate-investigation-data.mjs.
 * The walk cannot read the element, so E-0101's place on the screen is read at the end of the
 * prepare and the pointer is moved there; a listener for graphty-node-hover is installed in the
 * prepare and a check reads what it heard.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-05.json, W141.
 */
import assert from "node:assert/strict";

import { bind, listenForHovers, looksBy, run, screenPoint } from "../fixtures/prepared-state.mjs";
import { hideRunLayers } from "../prepare-analysis.mjs";

const CITED = ["E-0101", "E-0102", "E-0103"];
/** The shortest path from E-0101 to E-0103. */
const PATH = ["E-0101", "E-0207", "E-0208", "E-0103"];
/** Where E-0101 is drawn on the page, read at the end of the prepare. */
let citedAt = null;

export default {
    id: "W141",
    name: "Trace a Wrong GraphRAG Answer to Its Cause",
    data: "fixtures/graphrag-index.graphml (1,200 entities, 1,900 undirected relationships)",

    async prepare(p) {
        await p.openFile("graphrag-index.graphml");
        await p.session(async (s, cited) => {
            // find-a-node: the three cited entities
            await s.selection.apply({ nodes: cited }, "replace", { cause: "user" });
            // filter-to-a-neighborhood: them and their neighbors
            await s.visibility.addCondition({
                effect: "keep",
                name: "Around the cited entities",
                rule: { kind: "neighborhood", seeds: cited, depth: 1 },
            });
        }, CITED);
        // find-a-path: E-0101 to E-0103, as the Path form runs it
        await run(p, "shortest-path", "Shortest path", { source: "E-0101", target: "E-0103" });
        await bind(p, { channel: "node.color", column: "community_level_1" });
        await bind(p, { channel: "node.tooltip", column: "community_report" });
        const louvain = await run(p, "louvain", "Louvain", {}, { seed: 1 });
        // the reader switches the Louvain groups off in the Style tree, so the community colors show
        await hideRunLayers(p, [louvain]);
        await p.session((s) =>
            s.notes.add({
                text: "Retrieval fault: the cited path skips the source chunk",
                tags: ["retrieval"],
                targets: [{ graph: true }],
            }),
        );
        await listenForHovers(p);
        citedAt = await screenPoint(p, "E-0101");
    },

    async walk(u) {
        await u.step("5. Read a cited entity's community report on hover", async () => {
            await u.page.mouse.move(citedAt.x - 4, citedAt.y - 4);
            await u.page.mouse.move(citedAt.x, citedAt.y);
        });
    },

    checks: {
        "resting on E-0101 heard its hover, with its community report as the tooltip": async (g) => {
            const { heard, hovered, report } = await g.session((s) => ({
                heard: globalThis.heardHovers ?? [],
                hovered: s.selection.hovered,
                report: s.data.node("E-0101").community_report,
            }));
            assert.ok(
                heard.some((h) => h.node === "E-0101" && h.tooltip === report),
                `a hover on E-0101 saying "${report}": ${JSON.stringify(heard)}`,
            );
            assert.equal(String(hovered), "E-0101");
        },
        "the shown entities are the three cited ones and their neighbors": async (g) => {
            const { shown, near } = await g.session((s, cited) => {
                const near = new Set(cited);
                // every loaded edge: a neighbor the card wrongly hid would hide its edge too
                for (const e of s.data.edges({ scope: "graph" })) {
                    if (cited.includes(String(e.source))) near.add(String(e.target));
                    if (cited.includes(String(e.target))) near.add(String(e.source));
                }
                return { shown: [...s.visibility.nodes].map(String).sort(), near: [...near].sort() };
            }, CITED);
            assert.deepEqual(shown, near);
        },
        "the shortest path runs E-0101, E-0207, E-0208, E-0103": async (g) => {
            const path = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "shortest-path");
                const result = s.results.get(run.id);
                const on = s.data.nodes().filter((n) => result.node(n.id)?.onPath === true);
                return {
                    status: run.status,
                    order: on
                        .map((n) => [String(n.id), result.node(n.id).order])
                        .sort((a, b) => a[1] - b[1])
                        .map(([id]) => id),
                };
            });
            assert.equal(path.status, "succeeded");
            assert.deepEqual(path.order, PATH);
        },
        "colors follow the level-1 community": async (g) => {
            // the shortest path's layer paints its own nodes over the community color
            const looks = await looksBy(g, {
                kind: "node",
                column: "community_level_1",
                channel: "node.color",
                except: PATH,
            });
            for (const [value, seen] of Object.entries(looks))
                assert.equal(seen.length, 1, `every ${value} looks alike`);
        },
        "the Louvain run finished, its record naming the algorithm and seed": async (g) => {
            const r = await g.session((s) => {
                const record = s.runs.list().find((r) => r.algorithm === "louvain")?.record;
                return { status: record?.status, algorithm: record?.algorithm, seed: record?.seed };
            });
            assert.equal(r.status, "succeeded");
            assert.equal(r.algorithm, "louvain");
            assert.equal(r.seed, 1);
        },
        "each cited entity's record carries its text units": async (g) => {
            const units = await g.session((s, cited) => cited.map((id) => s.data.node(id).text_unit_ids), CITED);
            assert.ok(
                units.every((u) => typeof u === "string" && u.length > 0),
                JSON.stringify(units),
            );
        },
        "the retrieval note is on the graph": async (g) => {
            const tags = await g.session((s) => s.notes.list().flatMap((n) => n.tags ?? []));
            assert.ok(tags.includes("retrieval"), JSON.stringify(tags));
        },
    },

    pending: [],
    knownBugs: [],
};
