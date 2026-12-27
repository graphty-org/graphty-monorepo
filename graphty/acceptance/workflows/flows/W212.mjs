/**
 * W212 Follow-Network Community Map (Attentive Clustering): a researcher loads who follows whom
 * with the account table, fixes the planted data issues, keeps the core (degree 2 or more), finds
 * and names four clusters with Leiden, lays the map out, sizes accounts by followers inside the
 * network, scores influence and notes the amplifier. The walk reads the legend.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-08.json, W212.
 * Fixtures: fixtures/follow-edges.csv (follower, followed; 300 rows between 80 accounts in four
 * clusters of 20, two accounts per cluster following just one other, acct01 tied across clusters,
 * plus a row to the unknown ghost99 and one repeated row) and fixtures/follow-accounts.csv (id, bio,
 * follower_count; each bio says its cluster's word). Named for the follow network because
 * follows.csv and accounts.csv belong to other tests. The load is the base open itself (the CSV
 * opens with its roles guessed, then the two tables are read again with them set), not a project
 * fixture.
 */
import assert from "node:assert/strict";

import { applyLayout, bindStyle, filterCard, loadTables } from "../prepare-data.mjs";
import {
    fixEveryIssue,
    hideRunLayers,
    layerMembers,
    legendNames,
    noteOn,
    renameGroupsByMembers,
    resultPath,
    resultValues,
    runFor,
    score,
    showLegend,
    topBy,
} from "../prepare-analysis.mjs";

const CLUSTERS = { chess: "Chess", jazz: "Jazz", climbing: "Climbing", baking: "Baking" };
const BIO = (word) => `loves ${word} and coffee`;
// accounts of degree 2 or more after the fixes (ghost99 is added with degree 1, the repeated row folded)
const CORE = 72;

export default {
    id: "W212",
    name: "Follow-Network Community Map (Attentive Clustering)",
    data: "fixtures/follow-edges.csv (302 directed rows) with fixtures/follow-accounts.csv (80 accounts) as its node table",

    async prepare(p) {
        await loadTables(p, {
            edges: "follow-edges.csv",
            nodes: "follow-accounts.csv",
            roles: { nodes: { key: "id" }, edges: { source: "follower", target: "followed" } },
            directed: true,
        });
        const fixed = await fixEveryIssue(p);
        assert.equal(fixed.length, 2, `the repeated row and the unknown end: ${fixed.join("; ")}`);
        const degree = await runFor(p, "degree", "Degree");
        await filterCard(p, {
            name: "Core",
            side: "nodes",
            steps: [{ op: "keep", rule: { kind: "range", attribute: await resultPath(p, degree), min: 2 } }],
        });
        const leiden = await runFor(p, "leiden", "Leiden");
        await renameGroupsByMembers(
            p,
            leiden,
            { column: "bio" },
            Object.fromEntries(Object.entries(CLUSTERS).map(([word, name]) => [BIO(word), name])),
        );
        await applyLayout(p, "force", { engine: "forceatlas2", options: { seed: 1 } });
        const inDegree = await runFor(p, "degree", "Degree", { direction: "in" });
        await bindStyle(p, "node.size", { run: inDegree, field: "value" });
        const betweenness = await runFor(p, "betweenness", "Betweenness");
        // node color: the Leiden run's own (renamed) Group layers. The app's Run adds a color layer
        // for each Degree and Betweenness run, above Leiden's, and those paint over every cluster
        // (the legend lists a category only where it shows); the researcher switches them off
        await hideRunLayers(p, [degree, inDegree, betweenness]);
        await score(p, "Influence", [degree, betweenness]);
        const amplifier = await p.session((s, run) => {
            const path = s.results.path(run);
            return s.data
                .nodes()
                .map((n) => [n.id, s.styles.valueAt({ node: n.id }, path)])
                .sort((a, b) => b[1] - a[1])[0][0];
        }, betweenness);
        await noteOn(p, "Amplifier: reposts every cluster", amplifier);
    },

    async walk(u) {
        await u.step("1. Read the legend card the styling drew", () => showLegend(u, Object.values(CLUSTERS)));
    },

    checks: {
        "the legend names Chess, Jazz, Climbing and Baking and the Degree size": async (g) => {
            await legendNames(g, Object.values(CLUSTERS));
            const blocks = await g.session((s) => s.styles.legend().map((b) => `${b.channel} ${JSON.stringify(b)}`));
            assert.ok(
                blocks.some((b) => b.startsWith("node.size") && /degree/i.test(b)),
                JSON.stringify(blocks),
            );
        },
        "each named cluster's members share the bio word its name says": async (g) => {
            const bio = await g.session((s) => Object.fromEntries(s.data.nodes().map((n) => [String(n.id), n.bio])));
            for (const [word, name] of Object.entries(CLUSTERS)) {
                const members = await layerMembers(g, name);
                assert.ok(members.length > 0, `${name} paints nodes`);
                const others = members.filter((id) => bio[id] !== BIO(word));
                assert.deepEqual(others, [], `every ${name} member's bio says ${word}`);
            }
        },
        "the Core filter shows the accounts of degree 2 or more": async (g) =>
            assert.equal(await g.session((s) => s.data.statistics({ scope: "visible" }).nodeCount), CORE),
        "every shown account carries a Leiden group, Degree, Influence and a bio": async (g) => {
            const shown = await g.session((s) =>
                s.data.nodes({ scope: "visible" }).map((n) => ({ id: n.id, influence: n.Influence, bio: n.bio })),
            );
            const leiden = await resultValues(g, "leiden");
            const degree = await resultValues(g, "degree");
            const missing = shown.filter(
                (n) =>
                    leiden[n.id] === undefined ||
                    leiden[n.id] === null ||
                    typeof degree[n.id] !== "number" ||
                    typeof n.influence !== "number" ||
                    !n.bio,
            );
            assert.deepEqual(missing, []);
        },
        "one note, on the account with the highest Betweenness": async (g) => {
            const top = await topBy(g, "betweenness");
            const notes = await g.session((s) => s.notes.list().map((n) => ({ text: n.text, targets: n.targets })));
            assert.deepEqual(notes, [{ text: "Amplifier: reposts every cluster", targets: [{ node: top }] }]);
        },
    },

    pending: [],
    knownBugs: [],
};
