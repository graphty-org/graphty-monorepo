/**
 * Find every route between two nodes: with two nodes selected, Analyze's Every route lists every
 * simple route between them up to a longest route, stopping at a cap on how many it lists
 * (design/user-research/app-coverage/acceptance/common-functionality.md, "Find every route between two nodes").
 */
import assert from "node:assert/strict";

import { openSample } from "../steps.mjs";

const SAMPLE = "Les Miserables";
const [FROM, TO] = ["Valjean", "Javert"];

/**
 * A node found by name in the Graph place's Find box and picked from its list; Shift adds it to the
 * selection instead of replacing it.
 * @param u the user's hands
 * @param name the node's name
 * @param adding whether to add it to the selection
 */
async function findAndPick(u, name, adding) {
    const box = u.page.getByRole("combobox", { name: "Find", exact: true });
    await box.click();
    await u.key("Control+a");
    await u.type(name);
    await u.page
        .getByRole("listbox", { name: "Find results" })
        .getByRole("option", { name, exact: true })
        .click(adding ? { modifiers: ["Shift"] } : {});
}

/**
 * Analyze, Every route, its settings: Max length, and Max paths under More settings when a cap is
 * given, then Run Every route.
 * @param u the user's hands
 * @param maxLength the longest route
 * @param maxPaths the cap, or null to keep the default
 */
async function everyRoute(u, maxLength, maxPaths) {
    await u.click("Analyze");
    await u.type("every route");
    await u.key("Enter");
    await u.click("Settings for Every route");
    const settings = u.page.getByRole("dialog", { name: "Every route" });
    await settings.getByRole("textbox", { name: "Max length" }).click();
    await u.type(String(maxLength));
    if (maxPaths !== null) {
        await settings.getByRole("button", { name: "More settings" }).click();
        const cap = u.page.getByRole("spinbutton", { name: "Max paths" });
        await cap.click();
        await u.key("Control+a");
        await u.type(String(maxPaths));
    }
    await u.click("Run Every route");
}

/**
 * Every simple route between two nodes of at most `max` edges, edge direction ignored.
 * @param edges the edges ({ source, target })
 * @param from the start
 * @param to the end
 * @param max the longest route, in edges
 * @returns each route as its node ids joined by " > "
 */
function allRoutes(edges, from, to, max) {
    const next = new Map();
    for (const e of edges) {
        for (const [a, b] of [
            [e.source, e.target],
            [e.target, e.source],
        ]) {
            if (!next.has(a)) next.set(a, new Set());
            next.get(a).add(b);
        }
    }
    const out = [];
    const walk = (path) => {
        const at = path.at(-1);
        if (at === to) {
            out.push(path.join(" > "));
            return;
        }
        if (path.length > max) return;
        for (const b of next.get(at) ?? []) if (!path.includes(b)) walk([...path, b]);
    };
    walk([from]);
    return out.sort();
}

/**
 * In the page: the every-route run, the routes it found, and the graph's edges.
 * @param s the session
 * @returns the run's status, ends, routes and the edges
 */
function routeFacts(s) {
    const run = s.runs.list().find((r) => r.algorithm === "all-paths");
    const graph = run?.result ? structuredClone(run.result.graph) : null;
    return {
        status: run?.status,
        params: run ? { source: String(run.params.source), target: String(run.params.target) } : null,
        selected: s.selection.nodes.map(String),
        graph,
        routes: (graph?.paths ?? []).map((p) => p.nodes.map(String).join(" > ")).sort(),
        edges: s.data.edges().map((e) => ({ source: String(e.source), target: String(e.target) })),
    };
}

/**
 * One search: select the two ends, then Every route with its settings.
 * @param label the variant
 * @param maxLength the longest route
 * @param maxPaths the cap, or null
 * @param checks what must hold of the routes: (facts, all routes up to maxLength) => void
 * @returns the case
 */
const routeCase = (label, maxLength, maxPaths, checks) => ({
    name: label,
    async walk(u) {
        await u.step(`open the ${SAMPLE} sample`, () => openSample(u, SAMPLE));
        await u.step(`Find ${FROM}, then Shift-pick ${TO}`, async () => {
            await findAndPick(u, FROM, false);
            await findAndPick(u, TO, true);
        });
        await u.step(
            `Analyze, Every route, Max length ${maxLength}${maxPaths === null ? "" : ", Max paths " + maxPaths}, then Run`,
            () => everyRoute(u, maxLength, maxPaths),
        );
    },
    checks: {
        [`a finished Every route run between ${FROM} and ${TO}`]: async (g) => {
            const f = await g.session(routeFacts);
            assert.equal(f.status, "succeeded");
            assert.deepEqual(new Set(Object.values(f.params)), new Set([FROM, TO]));
        },
        [`the routes are the simple routes of at most ${maxLength} edges`]: async (g) => {
            const f = await g.session(routeFacts);
            checks(f, allRoutes(f.edges, f.params.source, f.params.target, maxLength));
        },
    },
});

export default {
    id: "find-every-route",
    name: "Find every route between two nodes",
    cases: [
        routeCase("max length 3", 3, null, (f, all) => {
            assert.deepEqual(f.routes, all);
            assert.equal(f.graph.found, all.length);
            assert.equal(f.graph.complete, true, "nothing was left out");
        }),
        {
            ...routeCase("with a cap that truncates", 3, 5, (f, all) => {
                assert.ok(all.length > 5, `more than 5 routes exist (${all.length})`);
                assert.equal(f.routes.length, 5, "the cap of 5 routes");
                for (const route of f.routes) assert.ok(all.includes(route), `${route} is a simple route`);
                assert.equal(f.graph.complete, false, "the result says it was cut short");
            }),
            // Max paths typed under More settings, then Run clicked at once, as a user does: the
            // run goes with the default cap instead (the field commits on Enter, Tab or blur, and
            // the More settings panel closes first)
            knownBugs: [
                {
                    check: "the routes are the simple routes of at most 3 edges",
                    bug: 11100,
                },
            ],
        },
    ],
};
