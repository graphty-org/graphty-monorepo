/**
 * W316 ONA Executive Readout and Recurring Dashboard: an organization's email network prepared for a
 * readout. Prepared: Louvain and Degree, the node label taken off the Everything layer, nodes colored
 * by team, a note on the director, two saved cameras, p12's removal simulated and a two-stop tour.
 * The walk shows the legend; the checks read the readout's state. Aggregating to teams and handling
 * marks are missing in the app.
 *
 * The runs' own style layers (Louvain's groups, Degree, Removal impact) sit above the Everything
 * layer and paint every node, so a readout colored by team needs them turned off, as its author
 * would in the Style panel. The prepare ends by turning off every run's layer, and the checks read
 * the team colors from what each node is drawn in.
 *
 * Data: design/ui/studio/tool/files/people.csv (12 people, id,name,team) as the node table and
 * design/ui/studio/tool/files/messages.csv (23 rows, from,to,emails) as the edge table, directed;
 * its end p13 is not in people.csv and is added as a node with no team.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-11.json, W316.
 */
import assert from "node:assert/strict";

import { legendNames, noteOn, removalImpact, runFor, showLegend } from "../prepare-analysis.mjs";
import { bindStyle, loadTables } from "../prepare-data.mjs";

const TEAMS = ["Director", "Finance", "Operations", "Outreach", "Programs"];

export default {
    id: "W316",
    name: "ONA Executive Readout and Recurring Dashboard",
    data: "design/ui/studio/tool/files/people.csv (12 rows) and messages.csv (23 rows; p13 added as an unmatched end), directed",

    async prepare(p) {
        await loadTables(p, {
            nodes: "people.csv",
            edges: "messages.csv",
            roles: { nodes: { key: "id", label: "name" }, edges: { source: "from", target: "to", weight: "emails" } },
            directed: true,
        });
        assert.deepEqual(
            await p.session((s) => [s.data.nodes().length, s.data.edges().length]),
            [13, 23],
            "12 people and the unmatched end p13, 23 messages",
        );
        await runFor(p, "louvain", "Louvain");
        await runFor(p, "degree", "Degree");
        await p.session(async (s) => {
            // set-graph-display-options: the node label taken off the node Everything layer
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
            const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "node.label"));
            const encode = Object.fromEntries(Object.entries(own.encode ?? {}).filter(([c]) => c !== "node.label"));
            await s.styles.update(own.id, { set, encode });
        });
        await bindStyle(p, "node.color", "team");
        await noteOn(p, "Director is the only bridge to Operations", "p12");
        await p.session(async (s) => {
            await s.views.save([{ name: "Readout 1" }, { name: "Readout 2" }]);
        });
        await removalImpact(p, { nodes: ["p12"] });
        await p.session(async (s) => {
            await s.tours.save([{ name: "Readout", tour: { stops: [{ view: "Readout 1" }, { view: "Readout 2" }] } }]);
        });
        await p.session(async (s) => {
            // the readout shows team colors: the runs' own color layers are turned off
            for (const layer of s.styles.list())
                if (layer.source?.by === "run" && layer.enabled !== false)
                    await s.styles.update(layer.id, { enabled: false });
        });
    },

    async walk(u) {
        await u.step("6. Show the legend", () => showLegend(u));
    },

    checks: {
        "the legend shows the five teams, as graphty-element's legend lists them": async (g) => {
            const team = await g.session((s) => {
                const block = s.styles
                    .legend()
                    .find((b) => b.channel === "node.color" && JSON.stringify(b.field?.path ?? "").includes("team"));
                return (
                    block && {
                        names: block.swatches
                            .map((w) => String(w.name ?? w.value))
                            .filter((v) => v !== "undefined" && v !== "null" && v !== "")
                            .sort(),
                        facts: block.facts.map((f) => f.code),
                    }
                );
            });
            assert.deepEqual(team?.names, TEAMS, JSON.stringify(team));
            assert.ok(!team.facts.includes("legend.painted-over"), JSON.stringify(team));
            await legendNames(g, TEAMS);
        },
        "no node label is drawn": async (g) => {
            const labels = await g.session((s) =>
                s.data.nodes().map((n) => s.styles.explain({ node: n.id }).merged["node.label"] ?? ""),
            );
            assert.ok(
                labels.every((l) => l === "" || l === null),
                JSON.stringify(labels),
            );
        },
        "the nodes are drawn in five team colors, one per team": async (g) => {
            const drawn = await g.session((s) => {
                const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
                return {
                    bound: JSON.stringify(own.encode?.["node.color"] ?? null),
                    nodes: s.data
                        .nodes()
                        .filter((n) => n.team)
                        .map((n) => [n.team, s.styles.explain({ node: n.id }).merged["node.color"]?.hex ?? null]),
                };
            });
            assert.match(drawn.bound, /team/);
            const byTeam = new Map();
            for (const [team, color] of drawn.nodes) {
                if (byTeam.has(team)) assert.equal(color, byTeam.get(team), team);
                byTeam.set(team, color);
            }
            assert.deepEqual([...byTeam.keys()].sort(), TEAMS);
            assert.equal(new Set(byTeam.values()).size, 5, JSON.stringify([...byTeam]));
        },
        "the removal of p12 is simulated and leaves the graph's counts unchanged": async (g) => {
            const facts = await g.session((s) => ({
                run: s.runs.list().findLast((r) => r.algorithm === "removal-impact")?.status,
                counts: [s.data.nodes().length, s.data.edges().length],
            }));
            assert.deepEqual(facts, { run: "succeeded", counts: [13, 23] });
        },
        "the tour 'Readout' has two stops": async (g) =>
            assert.deepEqual(await g.session((s) => s.tours.get("Readout")?.stops.map((stop) => stop.view)), [
                "Readout 1",
                "Readout 2",
            ]),
        "the note on p12 is listed": async (g) =>
            assert.ok(
                await g.session((s) =>
                    s.notes.list().some((n) => n.text === "Director is the only bridge to Operations"),
                ),
            ),
    },

    pending: [
        {
            step: 12,
            action: "Aggregate to teams so no individual is exposed",
            reason: "privacy-aggregation (missing): no aggregation to group level",
        },
        {
            step: 14,
            action: "Mark slides with handling caveats",
            reason: "deliverable-handling-marking (missing): no handling marking",
        },
    ],
    knownBugs: [],
};
