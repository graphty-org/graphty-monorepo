/**
 * W05 Path Investigation: the cheapest route between two stops of a bus network, every route up to
 * four hops, and the stops most routes pass through. Every walkable step is a shared step, so the
 * walk is empty and the checks read the combined state; k shortest paths and time-respecting paths
 * are pending.
 *
 * Correction to the plan, from the source: the weight meaning the plan calls "farther" is
 * graphty-element's "distance" (graphty-element/src/config/DataConfig.ts).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-01.json, W05.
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

/**
 * Every simple route from Depot to Harbor of at most 4 edges, counted from bus-stops.csv (the graph
 * is undirected), each as its stops joined by "-".
 */
const ROUTES = (() => {
    const near = new Map();
    for (const line of textOf("bus-stops.csv").trim().split("\n").slice(1)) {
        const [a, b] = line.split(",").map((cell) => cell.trim());
        near.set(a, new Set([...(near.get(a) ?? []), b]));
        near.set(b, new Set([...(near.get(b) ?? []), a]));
    }
    const out = [];
    const walk = (path) => {
        const at = path.at(-1);
        if (at === "Harbor") return void out.push(path.join("-"));
        if (path.length > 4) return;
        for (const next of near.get(at) ?? []) if (!path.includes(next)) walk([...path, next]);
    };
    walk(["Depot"]);
    return out.sort();
})();

export default {
    id: "W05",
    name: "Path Investigation",
    data: "bus-stops.csv (edge table from,to,minutes; 10 stops, 17 edges); minutes is the Weight and means Farther (travel cost)",

    async prepare(p) {
        await p.openFile("bus-stops.csv");
        // load-tables-with-column-roles: the roles stated, as the Data place's Load does
        await p.session(async (s, text) => {
            const file = new File([text], "bus-stops.csv", { type: "text/csv" });
            const draft = await s.data.prepare({ config: { file }, name: file.name }, { guess: "values" });
            await draft.load({ mapping: { source: "from", target: "to", weight: "minutes" }, mode: "replace" });
            await s.config.set({ data: { knownFields: { edgeWeightMeaning: "distance" } } });
        }, textOf("bus-stops.csv"));
        await p.session(async (s) => {
            // find-a-path: the Path form's weighted route
            await s.runs.start(
                "shortest-path",
                { source: "Depot", target: "Harbor" },
                { style: { name: "Shortest path" } },
            );
            // find-every-route: both ends selected, then every route of at most 4 edges
            await s.selection.apply({ nodes: ["Depot", "Harbor"] }, "replace", { cause: "user" });
            await s.runs.start(
                "all-paths",
                { source: "Depot", target: "Harbor", maxLength: 4 },
                { style: { name: "Every route" } },
            );
            await s.runs.start(
                "betweenness",
                {},
                {
                    style: {
                        name: "Betweenness",
                        groups: "layers",
                        groupPalettes: s.catalog
                            .palettes()
                            .filter((palette) => palette.kind === "categorical" && palette.colors.length > 2)
                            .map((palette) => palette.id),
                    },
                },
            );
        });
    },

    // every runnable step of this workflow is a shared step, proven in its own test
    async walk() {},

    checks: {
        "the network is 10 stops and 17 weighted edges, the weight meaning distance": async (g) => {
            const facts = await g.session((s) => {
                const st = s.data.statistics({ scope: "all" });
                return [st.nodeCount, st.edgeCount, st.weighted, s.config.data.knownFields.edgeWeightMeaning];
            });
            assert.deepEqual(facts, [10, 17, true, "distance"]);
        },
        "the shortest path runs Depot, Market, Park, Clinic, Harbor at 14 minutes": async (g) => {
            const path = await g.session((s) => {
                const result = s.results.get(s.runs.list().find((r) => r.algorithm === "shortest-path").id);
                const on = s.data
                    .nodes()
                    .filter((n) => result.node(n.id)?.onPath)
                    .sort((a, b) => result.node(a.id).order - result.node(b.id).order)
                    .map((n) => String(n.id));
                return { on, cost: result.graph.cost };
            });
            assert.deepEqual(path.on, ["Depot", "Market", "Park", "Clinic", "Harbor"]);
            assert.equal(path.cost, 14, "shorter than the 2-hop routes through School (21) or Station (29)");
        },
        "every route of at most 4 edges is listed, Depot-School-Harbor and Depot-Station-Harbor among them": async (
            g,
        ) => {
            const routes = await g.session((s) => {
                const result = s.results.get(s.runs.list().find((r) => r.algorithm === "all-paths").id);
                return { paths: result.graph.paths, complete: result.graph.complete };
            });
            const listed = routes.paths.map((row) => row.nodes.map(String).join("-")).sort();
            assert.ok(routes.complete, "the search found every route");
            assert.ok(listed.includes("Depot-School-Harbor"), listed.join("\n"));
            assert.ok(listed.includes("Depot-Station-Harbor"), listed.join("\n"));
            // exactly the routes the file holds, each once, in its own order of stops
            assert.deepEqual(listed, ROUTES);
        },
        "Betweenness gives Market a higher value than Museum": async (g) => {
            const [market, museum] = await g.session((s) => {
                const result = s.results.get(s.runs.list().find((r) => r.algorithm === "betweenness").id);
                return [result.node("Market").value, result.node("Museum").value];
            });
            assert.ok(market > museum, `Market ${market}, Museum ${museum}`);
        },
    },

    pending: [
        {
            step: 9,
            action: "Find the k shortest loopless paths with type, hop and direction limits",
            reason: "capability constrained-k-shortest-paths is partial in the app: the Path form returns one path; no k, edge-type restriction or hop cap",
        },
        {
            step: 10,
            action: "Find a time-respecting path",
            reason: "pending shared step find-a-time-respecting-path: assistant only; graphty-element supports timeOrder but PathForm.tsx lists it in NOT_YET_SHOWN; only the assistant reaches it",
        },
    ],
    knownBugs: [],
};
