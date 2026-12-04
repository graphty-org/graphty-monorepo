/**
 * W211 Audience and Influencer Map for a Marketing Brief: an agency loads creator engagement, joins
 * creator metrics, finds communities with Louvain and names them, ranks creators by Degree and
 * Betweenness, sizes nodes by Degree, keeps video engagement and applies the agency's saved style.
 * The walk reads the legend; the overlap table is missing.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-08.json, W211.
 * Fixtures: fixtures/engagement-edges.csv (180 directed rows between 60 accounts: gamer01-19,
 * cook01-19 and traveler01-19 tied inside their community, and bridge1-3 tied to every community),
 * fixtures/creator-metrics.csv (one row per account; every fourth has 10,000 followers or more) and
 * fixtures/marketing.style.json (one layer, Big accounts, coloring followers >= 10000), written by
 * hand in graphty-element's style file format. The load is the base open itself (the CSV opens with
 * its roles guessed, then is read again with them set), not a project fixture.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { bindStyle, filterCard, fixturePath, joinOntoNodes, loadTables } from "../prepare-data.mjs";
import {
    hideRunLayers,
    layerMembers,
    legendNames,
    renameGroupsByMembers,
    resultValues,
    runFor,
    showLegend,
} from "../prepare-analysis.mjs";

const COMMUNITIES = { gamer: "Gamers", cook: "Cooks", traveler: "Travelers" };

export default {
    id: "W211",
    name: "Audience and Influencer Map for a Marketing Brief",
    data: "fixtures/engagement-edges.csv (60 accounts, 180 directed rows), fixtures/creator-metrics.csv, fixtures/marketing.style.json",

    async prepare(p) {
        await loadTables(p, { edges: "engagement-edges.csv", roles: { edges: { weight: "weight" } }, directed: true });
        await joinOntoNodes(p, "creator-metrics.csv", "id", ["engagement_rate", "followers"]);
        const louvain = await runFor(p, "louvain", "Louvain");
        await renameGroupsByMembers(p, louvain, { idPattern: String.raw`^([a-z]+?)\d+$` }, COMMUNITIES);
        const degree = await runFor(p, "degree", "Degree");
        const betweenness = await runFor(p, "betweenness", "Betweenness");
        // Degree's and Betweenness's color layers sit above Louvain's and color every node, so the
        // named communities would be painted over: the reader switches those two runs' layers off.
        await hideRunLayers(p, [degree, betweenness]);
        await bindStyle(p, "node.size", { run: degree, field: "value" });
        await filterCard(p, {
            name: "Video only",
            side: "edges",
            steps: [{ op: "keep", rule: { kind: "categories", attribute: "data.platform", values: ["video"] } }],
        });
        await p.session(
            async (s, preset) => {
                await s.styles.applyTemplate(preset);
            },
            JSON.parse(readFileSync(fixturePath("marketing.style.json"), "utf8")),
        );
    },

    async walk(u) {
        await u.step("1. Read the legend card the styling drew", () => showLegend(u));
    },

    checks: {
        "the legend names Gamers, Cooks and Travelers and the Degree size": async (g) => {
            await legendNames(g, ["Size: Degree"]);
            await legendNames(g, ["Gamers", "Cooks", "Travelers"]);
            const blocks = await g.session((s) => s.styles.legend().map((b) => `${b.channel} ${JSON.stringify(b)}`));
            assert.ok(
                blocks.some((b) => b.startsWith("node.size") && /degree/i.test(b)),
                JSON.stringify(blocks),
            );
        },
        "each named community holds its planted accounts": async (g) => {
            for (const [prefix, name] of Object.entries(COMMUNITIES)) {
                const members = await layerMembers(g, name);
                assert.ok(members.length > 0, `${name} paints nodes`);
                const planted = members.filter((id) => id.startsWith(prefix)).length;
                assert.ok(planted > members.length / 2, `${name} is mostly ${prefix} accounts: ${members.join(" ")}`);
            }
        },
        "every account carries a Louvain group": async (g) => {
            const values = await resultValues(g, "louvain");
            assert.deepEqual(
                Object.entries(values).filter(([, v]) => v === undefined || v === null),
                [],
            );
        },
        "the highest-Degree account is drawn larger than the lowest": async (g) => {
            const degree = await resultValues(g, "degree");
            const ranked = Object.entries(degree).sort((a, b) => b[1] - a[1]);
            const [high, low] = [ranked[0][0], ranked.at(-1)[0]];
            const size = await g.session(
                (s, ids) => ids.map((id) => s.styles.explain({ node: id }).merged["node.size"]),
                [high, low],
            );
            assert.ok(size[0] > size[1], `${high} ${size[0]} > ${low} ${size[1]}`);
        },
        "every shown account carries Degree, Betweenness, engagement_rate and followers": async (g) => {
            const shown = await g.session((s) =>
                s.data
                    .nodes({ scope: "visible" })
                    .map((n) => ({ id: n.id, rate: n.engagement_rate, followers: n.followers })),
            );
            assert.ok(shown.length > 0);
            const degree = await resultValues(g, "degree");
            const betweenness = await resultValues(g, "betweenness");
            const missing = shown.filter(
                (n) =>
                    typeof degree[n.id] !== "number" ||
                    typeof betweenness[n.id] !== "number" ||
                    typeof n.rate !== "number" ||
                    typeof n.followers !== "number",
            );
            assert.deepEqual(missing, []);
        },
        "the three bridge accounts rank top 3 by Betweenness": async (g) => {
            const betweenness = await resultValues(g, "betweenness");
            const top = Object.entries(betweenness)
                .sort((a, b) => b[1] - a[1])
                .slice(0, 3)
                .map(([id]) => id)
                .sort();
            assert.deepEqual(top, ["bridge1", "bridge2", "bridge3"]);
        },
        "the agency's Big accounts layer is applied": async (g) => {
            const members = await layerMembers(g, "Big accounts");
            assert.equal(members.length, 15, "the 15 accounts with 10,000 followers or more");
        },
    },

    pending: [
        {
            step: 2,
            action: "Show pairwise audience overlap between shortlisted creators",
            reason: "audience-overlap-matrix is missing: no overlap matrix in the app or graphty-element",
        },
    ],
    knownBugs: [],
};
