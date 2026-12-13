/**
 * W07 Threat Hunting: a hunter loads a logon table, narrows to three days around a suspected
 * fan-out, keeps the remote logons, ranks hosts by out-degree, keeps the top talkers, traces a path
 * and saves the camera. Every walkable step is a shared step, so the walk is empty and the checks
 * read the documented-hunt state; the pattern search and anomaly scoring are pending.
 *
 * Data: fixtures/logons.csv, 20 logons among hosts h01 to h08 (from,to,logon_type,time, 2026-03-01
 * to 2026-03-10); on 2026-03-07 h01 logs on remotely to five other hosts.
 *
 * Corrections to the plan, from the source: the time window never hides anything
 * (graphty-element/src/session/visibility/VisibilityApi.ts), so the logons in the window are read
 * from their times, not from what is visible; and out-degree needs a directed graph, so the table is
 * loaded directed (a logon goes from one host to another). The path from h01 to h08 is prepared
 * before the 'Top talkers' card, not after it as the plan orders: a run reads what is shown, and h08
 * is not a top talker, so after the card graphty-element refuses the path (its target is outside the
 * run's scope).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-01.json, W07.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

/**
 * A data file's text, found as u.file finds it: fixtures/ first, then the design studio's files.
 * (The test cannot import the runner's own fileOf: the runner imports this file.)
 * @param name the file's name
 * @returns its text
 */
const textOf = (name) => {
    const own = join(here, "../fixtures", name);
    return readFileSync(existsSync(own) ? own : join(here, "../../../../design/ui/studio/tool/files", name), "utf8");
};

export default {
    id: "W07",
    name: "Threat Hunting",
    data: "fixtures/logons.csv (from,to,logon_type,time; 20 logons among h01 to h08, 2026-03-01 to 2026-03-10)",

    async prepare(p) {
        await p.openFile("logons.csv");
        // load-tables-with-column-roles: From, To, Kind and Time stated, directed
        await p.session(async (s, text) => {
            const file = new File([text], "logons.csv", { type: "text/csv" });
            const draft = await s.data.prepare({ config: { file }, name: file.name }, { guess: "values" });
            await draft.load({
                mapping: { source: "from", target: "to", kind: "logon_type", time: "time" },
                directed: true,
                mode: "replace",
            });
        }, textOf("logons.csv"));
        await p.session(async (s) => {
            // declare-a-field-role (time) and move-the-timeline-window
            await s.time.setField({ edges: { start: "data.time" } }, { asDates: true });
            await s.time.window({ from: "2026-03-06", to: "2026-03-08T23:59:59" });
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "edges", where: "data.logon_type == 'remote'" },
                name: "Remote logons",
            });
            const { runId } = await s.runs.start(
                "degree",
                { direction: "out" },
                {
                    style: {
                        name: "Degree",
                        groups: "layers",
                        groupPalettes: s.catalog
                            .palettes()
                            .filter((palette) => palette.kind === "categorical" && palette.colors.length > 2)
                            .map((palette) => palette.id),
                    },
                },
            );
            // find-a-path before the Top talkers card: h08 is not among the top talkers, and a run reads what shows
            await s.runs.start("shortest-path", { source: "h01", target: "h08" }, { style: { name: "Shortest path" } });
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "threshold", path: s.results.path(runId, "value"), top: 3 },
                name: "Top talkers",
            });
            await s.views.save([{ name: "Hunt 2026-03-07" }]);
        });
    },

    // every runnable step of this workflow is a shared step, proven in its own test
    async walk() {},

    checks: {
        "the time window is 2026-03-06 to 2026-03-08": async (g) => {
            const current = await g.session((s) => s.time.current);
            assert.equal(new Date(current.from).toISOString().slice(0, 10), "2026-03-06");
            assert.equal(new Date(current.to).toISOString().slice(0, 10), "2026-03-08");
        },
        "every visible logon is remote, each with its time": async (g) => {
            const shown = await g.session((s) =>
                s.data.edges({ scope: "visible" }).map((e) => [e.logon_type ?? e.kind, typeof e.time]),
            );
            assert.ok(shown.length > 0);
            for (const [type, time] of shown) {
                assert.equal(type, "remote");
                assert.notEqual(time, "undefined");
            }
        },
        "h01 has the highest out-degree: five remote logons": async (g) => {
            const ranking = await g.session((s) =>
                s.results
                    .get(s.runs.list().find((r) => r.algorithm === "degree").id)
                    .ranking("value", 3)
                    .map((r) => [r.id, r.value]),
            );
            assert.deepEqual(ranking[0], ["h01", 5]);
            assert.ok(ranking[1][1] < 5);
        },
        "the 'Top talkers' card keeps at most 3 of the 8 hosts, h01 among them, by the out-degree ranking": async (
            g,
        ) => {
            const facts = await g.session((s) => {
                const result = s.results.get(s.runs.list().find((r) => r.algorithm === "degree").id);
                const visible = s.data.nodes({ scope: "visible" }).map((n) => n.id);
                return {
                    visible,
                    lowestShown: Math.min(...visible.map((id) => result.node(id).value)),
                    highestHidden: Math.max(
                        ...s.data
                            .nodes()
                            .filter((n) => !visible.includes(n.id))
                            .map((n) => result.node(n.id)?.value ?? 0),
                    ),
                };
            });
            assert.ok(facts.visible.includes("h01"), facts.visible.join(" "));
            assert.ok(facts.visible.length <= 3, facts.visible.join(" "));
            assert.ok(facts.lowestShown >= facts.highestHidden, JSON.stringify(facts));
        },
        "the 'Remote logons' card is a named condition, on": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s.visibility.conditions.filter((c) => c.name === "Remote logons").map((c) => c.on),
                ),
                [true],
            ),
        "the Shortest path run from h01 to h08 finished, and the camera view 'Hunt 2026-03-07' exists": async (g) => {
            const facts = await g.session((s) => ({
                path: s.runs.list().find((r) => r.algorithm === "shortest-path")?.status,
                view: s.views.has("Hunt 2026-03-07"),
            }));
            assert.deepEqual(facts, { path: "succeeded", view: true });
        },
    },

    pending: [
        {
            step: 13,
            action: "Search for a fan-out or first-seen pattern",
            reason: "pending shared step search-for-a-pattern: missing; no pattern search",
        },
        {
            step: 14,
            action: "Score anomalies (rare edges, outliers)",
            reason: "capability anomaly-detection is missing in the app: no anomaly scoring",
        },
    ],
    knownBugs: [],
};
