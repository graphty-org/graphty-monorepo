/**
 * W114 Cloud and Kubernetes Attack Path Investigation: a cloud security engineer marks the entry
 * points, traces the path from the public load balancer to the production database, asks what
 * removing the choke point would cut off and fades what is off the path. The cloud inventory is a
 * project fixture (fixtures/build-table-projects.mjs); every runnable step is a shared step,
 * prepared through graphty-element. Set-to-set paths and grouping duplicate paths are pending.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-04.json, W114.
 * The Tree's align names how its layers stand (layout/src/indexed/multipartite.ts): "vertical" layers
 * are columns, laid left to right from the start node, so the plan's left-to-right Tree is
 * align "vertical" (its "horizontal" stacks the layers as rows).
 * The Tree is set before the write-edge filter, which then lays the shown graph out again: the
 * hidden CanWrite relation is s3-backups' only one, and graphty-element's Tree refuses a graph with
 * a node its start does not reach (E_NOT_CONNECTED), so the plan's order (filter, then layout)
 * threw in the prepare. The relayout's refusal reaches the element's "error" event instead; a
 * check asks for none, marked with the known bug.
 */
import assert from "node:assert/strict";

/**
 * The nodes a style layer paints, by its name.
 * @param g the readers
 * @param name the layer's name
 * @returns the node ids, sorted
 */
const painted = (g, name) =>
    g.session(async (s, name) => {
        const layer = s.styles.list().find((l) => l.name === name);
        const r = await s.scope.resolve(
            layer.selector.match === "rule"
                ? { define: { kind: "rule", where: layer.selector.where, reading: "clipped" } }
                : { where: layer.selector.where },
        );
        return [...r.nodes].map(String).sort();
    }, name);

export default {
    id: "W114",
    name: "Cloud and Kubernetes Attack Path Investigation",
    data: "fixtures/w114-cloud.graphty.json (w114-edges.csv and w114-nodes.csv, built by fixtures/build-table-projects.mjs)",

    async prepare(p) {
        await p.openProject("w114-cloud.graphty.json");
        assert.deepEqual(
            await p.session((s) => [s.data.nodes().length, s.data.edges().length]),
            [8, 7],
            "the fixture is 8 cloud resources and 7 relations",
        );
        await p.session(async (s) => {
            await s.styles.add({
                name: "Entry points",
                target: "node",
                selector: { match: "expression", where: "data.role == 'entry'" },
                set: { "node.color": "#D62728" },
            });
            await s.runs.start(
                "shortest-path",
                { source: "lb-public", target: "rds-prod", direction: "out" },
                { style: { name: "Shortest path" } },
            );
            await s.selection.apply({ nodes: ["lb-public", "rds-prod"] }, "replace");
            await s.runs.start(
                "all-paths",
                { source: "lb-public", target: "rds-prod", direction: "out", maxLength: 6 },
                { style: { name: "Every route" } },
            );
            await s.selection.apply({ nodes: ["role-reader"] }, "replace", { cause: "user" });
            await s.runs.start("removal-impact", { nodes: ["role-reader"] });
            await s.layout.set("hierarchical", { options: { start: "lb-public", align: "vertical" } });
            await s.layout.settle();
        });
        await p.element((element) => {
            globalThis.layoutErrors = [];
            element.addEventListener("error", (e) => {
                if (e.detail?.context === "layout") globalThis.layoutErrors.push(String(e.detail.error?.message));
            });
        });
        await p.session(async (s) => {
            await s.visibility.addCondition({
                effect: "exclude",
                rule: { kind: "categories", attribute: "data.kind", values: ["CanWrite"] },
                name: "No write edges",
            });
            await s.layout.settle();
            const path = s.runs.list().find((r) => r.algorithm === "shortest-path");
            await s.styles.add({
                name: "Off the path",
                target: "node",
                selector: { match: "expression", where: `!(${s.results.path(path.id, "onPath")} == \`true\`)` },
                set: { "node.opacity": 0.2 },
            });
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
            const proposal = s.styles.proposeEncoding({
                column: { kind: "node", name: "role" },
                channel: "node.color",
            });
            if (!proposal.ok) throw new Error(`no node.color binding: ${JSON.stringify(proposal)}`);
            const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "node.color"));
            await s.styles.update(own.id, { set, encode: { ...own.encode, "node.color": proposal.binding } });
            await s.time.setField({ edges: { start: "data.time" } }, { asDates: true });
        });
    },

    // every runnable step is a shared step: nothing is walked here
    async walk() {},

    checks: {
        "the shortest path runs lb-public, pod-web, sa-web, role-reader, secret-db, rds-prod": async (g) => {
            const path = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "shortest-path");
                const r = s.results.get(run.id);
                return s.data
                    .nodes()
                    .filter((n) => r.node(n.id)?.onPath)
                    .sort((a, b) => r.node(a.id).order - r.node(b.id).order)
                    .map((n) => String(n.id));
            });
            assert.deepEqual(path, ["lb-public", "pod-web", "sa-web", "role-reader", "secret-db", "rds-prod"]);
        },
        "removing role-reader would cut rds-prod off": async (g) => {
            const cut = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "removal-impact");
                const r = s.results.get(run.id);
                return s.data
                    .nodes()
                    .filter((n) => r.node(n.id)?.in === true)
                    .map((n) => String(n.id));
            });
            assert.ok(cut.includes("rds-prod"), JSON.stringify(cut));
        },
        "'Entry points' paints lb-public and iam-ci": async (g) =>
            assert.deepEqual(await painted(g, "Entry points"), ["iam-ci", "lb-public"]),
        "'Off the path' paints the two nodes not on it, iam-ci and s3-backups": async (g) =>
            assert.deepEqual(await painted(g, "Off the path"), ["iam-ci", "s3-backups"]),
        "the Tree lays out the shown graph with no layout error (s3-backups is left with no relation)": async (g) =>
            assert.deepEqual(await g.session(() => globalThis.layoutErrors), []),
        "the CanAssume relation is the only one from 2026-11-15": async (g) => {
            const facts = await g.session((s) => ({
                field: s.time.field?.edges?.start,
                late: s.data
                    .edges()
                    .filter((e) => s.time.parse(String(e.time)) >= s.time.parse("2026-11-15"))
                    .map((e) => e.kind),
            }));
            assert.match(facts.field, /time/);
            assert.deepEqual(facts.late, ["CanAssume"]);
        },
    },

    pending: [
        {
            step: 9,
            action: "Find paths from all entry points to all targets",
            reason: "missing capability set-to-set-paths: no app or package feature: set-to-set path query",
        },
        {
            step: 11,
            action: "Group duplicate paths",
            reason: "missing capability path-grouping: no app or package feature: path grouping",
        },
    ],
    knownBugs: [
        {
            check: "the Tree lays out the shown graph with no layout error (s3-backups is left with no relation)",
            bug: 11482,
        },
    ],
};
