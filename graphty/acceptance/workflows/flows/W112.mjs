/**
 * W112 Host-to-Host Logon Graph During Incident Response: a responder draws who logged on where,
 * keeps the remote and network logons inside the incident window and traces the attacker's hops
 * to the domain controller. The hosts and logons are a project fixture
 * (fixtures/build-table-projects.mjs); every runnable step is a shared step, prepared through
 * graphty-element. Reading EVTX natively is pending.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-04.json, W112.
 */
import assert from "node:assert/strict";

const shownEdges = (g) =>
    g.session((s) =>
        s.data
            .edges({ scope: "visible" })
            .map((e) => `${e.source}->${e.target}`)
            .sort(),
    );

/**
 * For checks: the colors the reader's own layers give, leaving out the layers runs added. Every
 * element read here is on the shortest path, whose run layer paints it one highlight color above
 * the Everything layer (and PageRank's group layers color the nodes), so the merged color would
 * hide the column bindings these checks are about. Read by graphty-element's explanation.
 * @param g the readers
 * @param items each `{ node: id }` or `{ edge: [source, target] }` with the channel to read
 * @returns each item's color as JSON, "null" when no own layer paints it
 */
const ownColors = (g, items) =>
    g.session((s, items) => {
        const byRun = new Set(
            s.styles
                .list()
                .filter((l) => l.source?.by === "run")
                .map((l) => l.id),
        );
        return items.map(({ node, edge, channel }) => {
            const target =
                node === undefined
                    ? {
                          edge: s.data.edges().find((x) => String(x.source) === edge[0] && String(x.target) === edge[1])
                              .id,
                      }
                    : { node };
            const own = s.styles
                .explain(target)
                .contributions.filter((x) => !byRun.has(x.layerId) && x.values[channel] !== undefined);
            return JSON.stringify(own.at(-1)?.values[channel] ?? null);
        });
    }, items);

export default {
    id: "W112",
    name: "Host-to-Host Logon Graph During Incident Response",
    data: "fixtures/w112-logons.graphty.json (w112-logons.csv and w112-hosts.csv, built by fixtures/build-table-projects.mjs)",

    async prepare(p) {
        await p.openProject("w112-logons.graphty.json");
        assert.deepEqual(
            await p.session((s) => [s.data.nodes().length, s.data.edges().length]),
            [5, 6],
            "the fixture is 5 hosts and 6 logon rows, one repeated",
        );
        await p.session(async (s) => {
            // fix-a-data-issue: the repeated wks1->jump1 row, Merge rows (fix code "merge")
            for (const issue of s.data.issues()) if (issue.code === "repeated-edge") await s.data.fix(issue, "merge");
            const bind = async (target, channel, column) => {
                const own = s.styles.list().find((l) => l.name === "Everything" && l.target === target);
                const proposal = s.styles.proposeEncoding({ column: { kind: target, name: column }, channel });
                if (!proposal.ok) throw new Error(`no ${channel} binding: ${JSON.stringify(proposal)}`);
                const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== channel));
                await s.styles.update(own.id, { set, encode: { ...own.encode, [channel]: proposal.binding } });
            };
            await bind("edge", "edge.color", "logon_type");
            await bind("node", "node.color", "privilege");
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "categories", attribute: "data.logon_type", values: ["RemoteInteractive", "Network"] },
                name: "RDP and network",
            });
            await s.visibility.addCondition({
                effect: "keep",
                rule: {
                    kind: "range",
                    attribute: "data.time",
                    as: "time",
                    min: s.time.parse("2026-11-02T00:00"),
                    max: s.time.parse("2026-11-02T06:00"),
                },
                name: "Incident window",
            });
            await s.runs.start(
                "pagerank",
                {},
                {
                    style: {
                        name: "PageRank",
                        groups: "layers",
                        groupName: ({ rank, taken }) => {
                            let n = rank;
                            while (taken.includes(`Group ${n}`)) n += 1;
                            return `Group ${n}`;
                        },
                        groupPalettes: s.catalog
                            .palettes()
                            .filter((palette) => palette.kind === "categorical" && palette.colors.length > 2)
                            .map((palette) => palette.id),
                    },
                },
            );
            await s.time.setField({ edges: { start: "data.time" } }, { asDates: true });
            await s.time.window({ from: "2026-11-02T00:00", to: "2026-11-02T06:00" });
            await s.runs.start(
                "shortest-path",
                { source: "wks1", target: "dc1", direction: "out" },
                { style: { name: "Shortest path" } },
            );
        });
    },

    // every runnable step is a shared step: nothing is walked here
    async walk() {},

    checks: {
        "the shown logons are wks1->jump1, jump1->db1 and db1->dc1": async (g) =>
            assert.deepEqual(await shownEdges(g), ["db1->dc1", "jump1->db1", "wks1->jump1"]),
        "the shortest path wks1 to dc1 is wks1, jump1, db1, dc1": async (g) => {
            const path = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "shortest-path");
                const r = s.results.get(run.id);
                return s.data
                    .nodes()
                    .filter((n) => r.node(n.id)?.onPath)
                    .sort((a, b) => r.node(a.id).order - r.node(b.id).order)
                    .map((n) => String(n.id));
            });
            assert.deepEqual(path, ["wks1", "jump1", "db1", "dc1"]);
        },
        "RemoteInteractive and Network logons get different colors": async (g) => {
            const c = await ownColors(g, [
                { edge: ["db1", "dc1"], channel: "edge.color" },
                { edge: ["jump1", "db1"], channel: "edge.color" },
            ]);
            assert.notEqual(c[0], "null");
            assert.notEqual(c[0], c[1]);
        },
        "the tier0 dc1 is colored apart from the standard wks1": async (g) => {
            const c = await ownColors(g, [
                { node: "dc1", channel: "node.color" },
                { node: "wks1", channel: "node.color" },
            ]);
            assert.notEqual(c[0], "null");
            assert.notEqual(c[0], c[1]);
        },
        "the shown hops carry their times, in order": async (g) => {
            const times = await g.session((s) =>
                s.data
                    .edges({ scope: "visible" })
                    .map((e) => [`${e.source}->${e.target}`, new Date(e.time).getTime()])
                    .sort((a, b) => a[1] - b[1])
                    .map(([name]) => name),
            );
            assert.deepEqual(times, ["wks1->jump1", "jump1->db1", "db1->dc1"]);
        },
    },

    pending: [
        {
            step: 1,
            action: "Read EVTX natively",
            reason: "missing capability security-format-import: no app or package feature: EVTX reader",
        },
    ],
    knownBugs: [],
};
