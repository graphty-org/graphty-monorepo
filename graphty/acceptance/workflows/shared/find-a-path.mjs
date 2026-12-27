/**
 * Find a shortest path: the Path form (key P) finds a shortest path From one node To another, counting
 * hops, reading the edge weight by its meaning, or following edge direction; the route is painted as
 * a layer and the inspector lists its nodes in order
 * (design/user-research/app-coverage/acceptance/common-functionality.md, "Find a shortest path").
 */
import assert from "node:assert/strict";

import { openSample } from "../steps.mjs";

const SAMPLE = "Les Miserables";
const WEIGHT = "shared_chapters";

/**
 * A node typed into one end of the Path form and picked from its list with Enter.
 * @param u the user's hands
 * @param end "From" or "To"
 * @param name the node's name
 */
async function pickEnd(u, end, name) {
    const box = u.page.getByRole("combobox", { name: `${end} node`, exact: true });
    await box.click();
    await u.type(name);
    await u.page
        .getByRole("listbox", { name: `${end} nodes` })
        .getByRole("option", { name, exact: true })
        .waitFor();
    await u.key("Enter");
}

/**
 * Analyze, Shortest path (its Path form opens, as P opens it); From, To, then Find path. Analyze
 * rather than P: the key is not taken while focus is in a field of the Data place.
 * @param u the user's hands
 * @param from the start's name
 * @param to the end's name
 * @param more what to set between To and Find path, or nothing
 * @param byKey open the form with the P key instead
 */
async function pathForm(u, from, to, more, byKey = false) {
    if (byKey) {
        await u.key("p");
    } else {
        await u.click("Analyze");
        await u.type("shortest path");
        await u.key("Enter");
    }
    await pickEnd(u, "From", from);
    await pickEnd(u, "To", to);
    if (more) await more();
    await u.page.getByRole("form", { name: "Shortest path" }).getByRole("button", { name: "Find path" }).click();
}

/**
 * Data, then a radio of a segmented control, by its label (the radio input is drawn under it).
 * @param u the user's hands
 * @param group the radio group's name
 * @param choice the choice's label
 */
async function dataChoice(u, group, choice) {
    await u.page.getByRole("toolbar", { name: "Places" }).getByRole("button", { name: "Data", exact: true }).click();
    await u.page.getByRole("radiogroup", { name: group }).getByText(choice, { exact: true }).click();
}

/**
 * The shortest-path oracle: Dijkstra over the graph's edges, by hops or by a weight read as a distance.
 * @param edges the edges ({ source, target, weight })
 * @param from the start
 * @param to the end
 * @param directed whether an edge is followed only from its source
 * @returns the distance, or null when no path joins them
 */
function shortest(edges, from, to, directed) {
    const next = neighbors(edges, directed);
    const dist = new Map([[from, 0]]);
    const done = new Set();
    for (;;) {
        const open = [...dist].filter(([id]) => !done.has(id)).sort((a, b) => a[1] - b[1]);
        if (open.length === 0) return null;
        const [at, d] = open[0];
        if (at === to) return d;
        done.add(at);
        for (const [b, w] of next.get(at) ?? []) if (!dist.has(b) || d + w < dist.get(b)) dist.set(b, d + w);
    }
}

/**
 * Each node's neighbors and the weight of the edge to each.
 * @param edges the edges ({ source, target, weight })
 * @param directed whether an edge leads only from its source
 * @returns node to [[neighbor, weight]]
 */
function neighbors(edges, directed) {
    const next = new Map();
    const link = (a, b, w) => {
        if (!next.has(a)) next.set(a, []);
        next.get(a).push([b, w]);
    };
    for (const e of edges) {
        link(e.source, e.target, e.weight);
        if (!directed) link(e.target, e.source, e.weight);
    }
    return next;
}

/**
 * In the page: the path run, its route in order, and the graph's edges.
 * @param s the session
 * @param weight the weight column, or null to count hops
 * @returns the facts
 */
function pathFacts(s, weight) {
    const run = s.runs.list().find((r) => r.algorithm === "shortest-path");
    const result = run?.result;
    const route = s.data
        .nodes()
        .map((n) => ({ id: String(n.id), at: result?.node(n.id) }))
        .filter((n) => n.at?.onPath)
        .sort((a, b) => a.at.order - b.at.order)
        .map((n) => n.id);
    return {
        status: run?.status,
        params: run ? { source: String(run.params.source), target: String(run.params.target) } : null,
        weight: run?.record.caveats.weight ?? null,
        graph: result ? structuredClone(result.graph) : null,
        route,
        names: route.map((id) => s.data.nodeName(id).name),
        layers: s.styles.list().map((l) => l.name),
        edges: s.data.edges().map((e) => ({
            source: String(e.source),
            target: String(e.target),
            weight: weight === null ? 1 : Number(e[weight]),
        })),
    };
}

/**
 * The checks of one path search.
 * @param from the start
 * @param to the end
 * @param weight the weight column read as a distance, or null
 * @param directed whether the run follows edge direction
 * @returns the checks
 */
const pathChecks = (from, to, weight, directed) => ({
    [`a finished path run from ${from} to ${to}`]: async (g) => {
        const f = await g.session(pathFacts, weight);
        assert.equal(f.status, "succeeded");
        assert.deepEqual(f.params, { source: from, target: to });
    },
    "the route is a shortest one by graphty-element's own data": async (g) => {
        const f = await g.session(pathFacts, weight);
        const best = shortest(f.edges, from, to, directed);
        if (best === null) {
            assert.deepEqual(f.route, [], "no route where none exists");
            return;
        }
        assert.equal(f.route[0], from);
        assert.equal(f.route.at(-1), to);
        let cost = 0;
        for (let i = 1; i < f.route.length; i++) {
            const [a, b] = [f.route[i - 1], f.route[i]];
            const steps = f.edges.filter(
                (e) => (e.source === a && e.target === b) || (!directed && e.source === b && e.target === a),
            );
            assert.ok(steps.length > 0, `${a} leads to ${b}`);
            cost += Math.min(...steps.map((e) => e.weight));
        }
        assert.equal(cost, best, `the route costs the least: ${f.route.join(" > ")}`);
    },
    "a Shortest path layer paints the route": async (g) => {
        const f = await g.session(pathFacts, weight);
        assert.ok(f.layers.includes("Shortest path"), `in ${JSON.stringify(f.layers)}`);
    },
    "the inspector lists the route's nodes in order": async (g) => {
        const f = await g.session(pathFacts, weight);
        const shown = await g.page
            .getByRole("complementary", { name: "Inspector" })
            .getByRole("group", { name: "Nodes in order" })
            .getByRole("button")
            .allInnerTexts();
        assert.deepEqual(
            shown.map((t) => t.replaceAll(/\s+/g, " ").trim()),
            f.names.map((name, i) => `${name} ${i + 1}`),
        );
    },
});

export default {
    id: "find-a-path",
    name: "Find a shortest path",
    cases: [
        {
            name: "unweighted",
            async walk(u) {
                await u.step(`open the ${SAMPLE} sample`, () => openSample(u, SAMPLE));
                await u.step("P, From Napoleon, To Brujon, then Find path", () =>
                    pathForm(u, "Napoleon", "Brujon", null, true),
                );
            },
            checks: {
                ...pathChecks("Napoleon", "Brujon", null, false),
                "the run counted hops": async (g) =>
                    assert.equal((await g.session(pathFacts, null)).weight, null, "no weight read"),
            },
        },
        {
            name: "weighted (reads weight meaning)",
            async walk(u) {
                await u.step(`open the ${SAMPLE} sample`, () => openSample(u, SAMPLE));
                await u.step(`Data, edge Weight ${WEIGHT}, Higher means farther`, async () => {
                    await u.page
                        .getByRole("toolbar", { name: "Places" })
                        .getByRole("button", { name: "Data", exact: true })
                        .click();
                    await u.click("Add to edge attributes");
                    await u.page.getByRole("menuitem", { name: "Weight", exact: true }).click();
                    await dataChoice(u, "Higher means, edge weight", "farther");
                });
                await u.step(`Analyze, Shortest path, From Napoleon, To Brujon, Weight ${WEIGHT}, then Find path`, () =>
                    pathForm(u, "Napoleon", "Brujon", async () => {
                        const form = u.page.getByRole("form", { name: "Shortest path" });
                        await form.getByRole("combobox", { name: "Weight", exact: true }).click();
                        await u.page.getByRole("option", { name: new RegExp(`^${WEIGHT}`) }).click();
                    }),
                );
            },
            checks: {
                ...pathChecks("Napoleon", "Brujon", WEIGHT, false),
                [`the run read ${WEIGHT} as a distance`]: async (g) =>
                    assert.deepEqual((await g.session(pathFacts, WEIGHT)).weight, {
                        attribute: WEIGHT,
                        meaning: "distance",
                    }),
            },
        },
        {
            name: "directed (Follow)",
            async walk(u) {
                await u.step(`open the ${SAMPLE} sample`, () => openSample(u, SAMPLE));
                await u.step("Data, Direction, Directed", () => dataChoice(u, "Direction", "Directed"));
                await u.step(
                    "Analyze, Shortest path, From Valjean, To Javert, Follow along the arrows, then Find path",
                    () =>
                        pathForm(u, "Valjean", "Javert", async () => {
                            const form = u.page.getByRole("form", { name: "Shortest path" });
                            // Follow's first choice follows the arrows (graphty/src/workspace/analyze/PathForm.tsx)
                            await form.getByRole("radiogroup").locator("label").first().click();
                        }),
                );
            },
            checks: {
                ...pathChecks("Valjean", "Javert", null, true),
                "the run followed the arrows": async (g) =>
                    assert.equal(
                        await g.session(
                            (s) => s.runs.list().find((r) => r.algorithm === "shortest-path")?.params.direction,
                        ),
                        "out",
                    ),
            },
        },
    ],
};
