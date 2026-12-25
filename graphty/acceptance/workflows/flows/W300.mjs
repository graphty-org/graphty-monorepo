/**
 * W300 Survey Network Data -- Roster (Sociometric) and Personal-Network (Egocentric) Surveys: a class
 * roster with two non-respondents and the respondents' nominations become a directed network, with
 * non-respondents colored apart and one respondent's personal network filtered out. Reshaping wide
 * nominations and loading ego networks as a collection are pending. Data: fixtures/survey-roster.csv (8
 * students s1-s8, s7 and s8 did not respond) and fixtures/survey-nominations.csv (14 nominations, all
 * from s1-s6; named so because fixtures/nominations.csv holds another workflow's data).
 *
 * The plan's ego filter follows only nominations made (Follow Out): graphty-element's hops step with
 * direction "out", the shape the app's Relative to steps write.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-10.json, W300.
 */
import assert from "node:assert/strict";
import { bind, hopsRule, loadTables } from "../fixtures/prepared-state.mjs";

export default {
    id: "W300",
    name: "Survey Network Data - Roster (Sociometric) and Personal-Network (Egocentric) Surveys",
    data: "fixtures/survey-roster.csv (Key: id) and fixtures/survey-nominations.csv (From: from, To: to), directed",

    async prepare(p) {
        await p.openFile("survey-roster.csv");
        await loadTables(
            p,
            "survey-roster.csv",
            "survey-nominations.csv",
            { key: "id", source: "from", target: "to" },
            { directed: true },
        );
        await bind(p, { channel: "node.color", column: "responded" });
        // filter-to-a-neighborhood: the first respondent, one hop, following only nominations made
        await p.session(
            (s, rule) => s.visibility.addCondition({ effect: "keep", rule }),
            hopsRule({ nodes: ["s1"] }, "out", 1),
        );
    },

    async walk() {},

    checks: {
        "8 students, the 2 non-respondents in one color and the respondents in another": async (g) => {
            const rows = await g.session((s) =>
                s.data
                    .nodes({ scope: "graph" })
                    .map((n) => [n.responded, JSON.stringify(s.styles.explain({ node: n.id }).merged["node.color"])]),
            );
            assert.equal(rows.length, 8);
            const no = new Set(rows.filter(([r]) => r === false).map(([, c]) => c));
            const yes = new Set(rows.filter(([r]) => r === true).map(([, c]) => c));
            assert.equal(rows.filter(([r]) => r === false).length, 2);
            assert.equal(no.size, 1);
            assert.equal(yes.size, 1);
            assert.notDeepEqual([...no], [...yes]);
        },
        "14 directed nominations, none from a non-respondent": async (g) => {
            const { edges, directedness, fromSilent } = await g.session((s) => ({
                edges: s.data.edges({ scope: "graph" }).length,
                directedness: s.data.statistics({ scope: "all" }).directedness,
                fromSilent: s.data.edges({ scope: "graph" }).filter((e) => ["s7", "s8"].includes(String(e.source)))
                    .length,
            }));
            assert.deepEqual([edges, directedness, fromSilent], [14, "directed", 0]);
        },
        "the ego filter with Follow Out keeps exactly s1 and the students it nominated": async (g) => {
            const shown = await g.session((s) =>
                s.data
                    .nodes({ scope: "visible" })
                    .map((n) => String(n.id))
                    .sort(),
            );
            // s1 nominated s2, s3 and s7 (s2 and s4 nominated s1, and are left out)
            assert.deepEqual(shown, ["s1", "s2", "s3", "s7"]);
        },
    },

    pending: [
        {
            step: 1,
            action: "Turn wide nominations into edges",
            reason: "capability survey-network-import (missing): no wide-to-long reshape; the fixture is already long",
        },
        {
            step: 2,
            action: "Load many ego networks as a collection",
            reason: "capability network-collection-small-multiples (missing): one graph per project",
        },
    ],
    knownBugs: [],
};
