/**
 * W03 Iterative Analysis Cycle: a seeded Leiden partition of the karate club, recorded with its
 * parameters and seed, compared with a random graph of the same size. Every walkable step is a
 * shared step, so the walk is empty; the null-model ensemble and the robustness reruns, this
 * workflow's real deliverable, are pending.
 *
 * Two corrections to the plan, from the source: the weight meaning the plan calls "closer" is
 * graphty-element's "strength" (graphty-element/src/config/DataConfig.ts allows distance, strength
 * and capacity; the app's "Closer" choice writes strength). And the plan reads the karate facts
 * before the random graph replaces them: prepare reads them (kept in karate) just before it makes
 * the prepared generate (open-a-generated-graph), and the checks assert on that reading and on the
 * random graph.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-01.json, W03.
 */
import assert from "node:assert/strict";

/** The Leiden run's id, as session.runs names the first run of an algorithm. */
const LEIDEN = "leiden";

/** The karate club's facts as prepare read them, before the random graph replaced them. */
let karate;

/**
 * Every object in a parsed file whose "algorithm" is the one named.
 * @param value the parsed file, or a part of it
 * @param algorithm the algorithm's key
 * @returns the objects
 */
function runsOf(value, algorithm) {
    if (Array.isArray(value)) return value.flatMap((v) => runsOf(v, algorithm));
    if (value === null || typeof value !== "object") return [];
    const own = value.algorithm === algorithm ? [value] : [];
    return [...own, ...Object.values(value).flatMap((v) => runsOf(v, algorithm))];
}

/**
 * Whether an object holds "seed": wanted anywhere inside it.
 * @param value an object, or a part of it
 * @param wanted the seed
 * @returns true when it does
 */
function holdsSeed(value, wanted) {
    if (value === null || typeof value !== "object") return false;
    if (!Array.isArray(value) && value.seed === wanted) return true;
    return Object.values(value).some((v) => holdsSeed(v, wanted));
}

export default {
    id: "W03",
    name: "Iterative Analysis Cycle",
    data: 'Sample "Zachary\'s karate club" (34 nodes, 78 edges); then a generated Erdos-Renyi G(n, m) graph with n 34, m 78, seed 1',

    async prepare(p) {
        await p.openSample("Zachary's karate club");
        await p.session(async (s) => {
            // set-graph-direction and set-edge-weight-meaning (Fields.tsx makes these calls)
            await s.config.set({ data: { directed: false } });
            await s.config.set({ data: { knownFields: { edgeWeightMeaning: "strength" } } });
            await s.layout.set("force", { engine: "forceatlas2", options: { seed: 1 } });
            await s.layout.settle();
        });
        // run-an-algorithm: Leiden with seed 1 (the start option), as Analyze's Run styles it
        await p.session(async (s) => {
            await s.runs.start(
                "leiden",
                {},
                {
                    seed: 1,
                    style: {
                        name: "Leiden",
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
            // bind-a-node-style-to-a-column: node color on the Everything node layer by the Leiden group
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
            const proposal = s.styles.proposeEncoding({ run: "leiden", field: "group", channel: "node.color" });
            if (!proposal.ok) throw new Error(`no color binding: ${JSON.stringify(proposal)}`);
            const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "node.color"));
            await s.styles.update(own.id, { set, encode: { ...own.encode, "node.color": proposal.binding } });
        });
        // the plan's first read, before the generate replaces the karate club
        karate = await p.session(
            async (s, id) => ({
                directed: s.config.data.directed,
                meaning: s.config.data.knownFields.edgeWeightMeaning,
                status: s.runs.get(id)?.status,
                record: s.runs.get(id)?.record,
                modularity: s.results.get(id)?.graph.modularity,
                saved: (await s.project.save({ format: 1 })).text,
            }),
            LEIDEN,
        );
        // open-a-generated-graph (graphty/src/workspace/start/open.ts uses data.generate)
        await p.session((s) => s.data.generate("erdos-renyi-gnm", { n: 34, m: 78, seed: 1 }, { mode: "replace" }));
    },

    // every runnable step of this workflow is a shared step, proven in its own test
    async walk() {},

    checks: {
        "the graph is undirected and edge weight means strength (Closer)": () =>
            assert.deepEqual([karate.directed, karate.meaning], [false, "strength"]),
        "the Leiden run finished with seed 1 as its run seed and a modularity": () => {
            assert.equal(karate.status, "succeeded");
            assert.equal(karate.record.seed, 1);
            assert.equal(typeof karate.modularity, "number");
        },
        "the run record (what Copy methods writes) names Leiden, its resolution and seed 1": () => {
            assert.equal(karate.record.algorithm, "leiden");
            assert.equal(karate.record.seed, 1);
            assert.ok(
                "resolution" in karate.record.params,
                `the record's settings: ${JSON.stringify(karate.record.params)}`,
            );
        },
        "the saved project (what Save keeps) holds the Leiden run with seed 1": () => {
            const leiden = runsOf(JSON.parse(karate.saved), "leiden");
            assert.ok(leiden.length > 0, "the saved project holds a Leiden run");
            assert.ok(
                leiden.some((run) => holdsSeed(run, 1)),
                `the Leiden run keeps seed 1: ${JSON.stringify(leiden)}`,
            );
        },
        "after generating G(n 34, m 78, seed 1), the random graph has 34 nodes and 78 edges": async (g) => {
            const st = await g.session((s) => s.data.statistics({ scope: "all" }));
            assert.deepEqual([st.nodeCount, st.edgeCount], [34, 78]);
        },
    },

    pending: [
        {
            step: 10,
            action: "Run a degree-preserving rewiring ensemble and read observed value, null mean, sd and z",
            reason: "pending shared step generate-a-null-ensemble: missing; only a single Erdos-Renyi generator exists; no ensemble, rewiring or z-score",
        },
        {
            step: 11,
            action: "Rerun with several seeds and subsample to check robustness",
            reason: "pending shared step check-result-stability: element-only; no subsampling, rerun spread or sweep in any package's app surface",
        },
    ],
    knownBugs: [],
};
