/**
 * W317 Narrated Systems Map and Bibliometric Map Links: a guided story over Les Miserables. Prepared:
 * Louvain, node color by its groups, a note on Valjean, two saved cameras ("Whole story", then
 * "Valjean" after framing Valjean's neighborhood) and a tour "Story" through them. The walk shows the
 * legend and plays the tour; the checks then watch the camera move between the two stops and stop on
 * the "Valjean" camera, waiting on those camera states frame by frame, never on a clock. The move to
 * "Valjean" is given three seconds in the tour itself, so the checks can see the camera on its way.
 * Publishing a link or embed is missing in the app.
 *
 * Data: the 'Les Miserables' sample (77 nodes, 254 edges).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-11.json, W317.
 */
import assert from "node:assert/strict";

import { legendNames, noteOn, runFor, showLegend } from "../prepare-analysis.mjs";
import { bindStyle } from "../prepare-data.mjs";

// the two stops' cameras, read at the end of the prepare
const stops = { whole: null, valjean: null };

/**
 * Every number in a camera state, by its path, so two cameras can be compared.
 * @param camera a camera state
 * @param [prefix] the path so far
 * @returns path to number
 */
function numbers(camera, prefix = "") {
    const out = {};
    for (const [key, value] of Object.entries(camera ?? {})) {
        if (typeof value === "number") out[prefix + key] = value;
        else if (value && typeof value === "object") Object.assign(out, numbers(value, `${prefix}${key}.`));
    }
    return out;
}

/**
 * Whether two cameras are the same, within a small tolerance on every number they share.
 * @param a a camera
 * @param b another
 * @returns true when they match
 */
function same(a, b) {
    const x = numbers(a);
    const y = numbers(b);
    const keys = Object.keys(x).filter((k) => k in y);
    return keys.length > 0 && keys.every((k) => Math.abs(x[k] - y[k]) <= 1e-3 * Math.max(1, Math.abs(y[k])));
}

const camera = (g) => g.element((e) => structuredClone(e.getCameraState()));

export default {
    id: "W317",
    name: "Narrated Systems Map and Bibliometric Map Links",
    data: "Sample 'Les Miserables' (77 nodes, 254 edges)",

    async prepare(p) {
        await p.openSample("Les Miserables");
        const louvain = await runFor(p, "louvain", "Louvain");
        await bindStyle(p, "node.color", { run: louvain });
        await noteOn(p, "Valjean ties the story's groups together", "Valjean");
        await p.session(async (s) => {
            await s.views.save([{ name: "Whole story" }]);
        });
        await p.element(async (e) => {
            const near = e.session.data
                .edges()
                .flatMap((edge) =>
                    [String(edge.source), String(edge.target)].includes("Valjean") ? [edge.source, edge.target] : [],
                );
            await e.zoomToNodes([...new Set(near)], { animate: false });
        });
        await p.session(async (s) => {
            await s.views.save([{ name: "Valjean" }]);
            await s.views.open("Whole story", { animate: false });
            await s.tours.save([
                { name: "Story", tour: { stops: [{ view: "Whole story" }, { view: "Valjean", duration: 3000 }] } },
            ]);
        });
        Object.assign(
            stops,
            await p.session((s) => ({
                whole: structuredClone(s.views.get("Whole story").camera),
                valjean: structuredClone(s.views.get("Valjean").camera),
            })),
        );
        assert.ok(!same(stops.whole, stops.valjean), "the two stops are different cameras");
    },

    async walk(u) {
        await u.step("4. Show the legend", () => showLegend(u));
        await u.step("8. Play the tour with animated camera moves", async () => {
            await u.click("Views");
            await u.click("Play Story");
        });
    },

    checks: {
        "while the tour plays, the camera is seen between the two stops": async (g) => {
            const now = await camera(g);
            assert.ok(!same(now, stops.whole) && !same(now, stops.valjean), "the camera is at neither stop");
        },
        "at the end the camera equals the 'Valjean' view": async (g) => assert.ok(same(await camera(g), stops.valjean)),
        "the tour 'Story' has the two camera stops": async (g) =>
            assert.deepEqual(await g.session((s) => s.tours.get("Story")?.stops.map((stop) => stop.view)), [
                "Whole story",
                "Valjean",
            ]),
        "both views exist": async (g) =>
            assert.deepEqual(await g.session((s) => [s.views.has("Whole story"), s.views.has("Valjean")]), [
                true,
                true,
            ]),
        "the note on Valjean is listed": async (g) =>
            assert.ok(
                await g.session((s) =>
                    s.notes.list().some((n) => n.text === "Valjean ties the story's groups together"),
                ),
            ),
        "the legend shows one entry per Louvain group, as graphty-element's legend lists them": async (g) => {
            const { names, groups } = await g.session((s) => {
                const block = s.styles.legend().find((b) => b.channel === "node.color");
                const run = s.runs.list().find((r) => r.algorithm === "louvain");
                const path = s.results.path(run.id);
                return {
                    names: (block?.swatches ?? []).map((w) => String(w.name ?? w.value)),
                    groups: new Set(s.data.nodes().map((n) => s.styles.valueAt({ node: n.id }, path))).size,
                };
            });
            assert.equal(names.length, groups);
            await legendNames(g, names);
        },
    },

    pending: [
        {
            step: 10,
            action: "Publish as a shareable interactive link or iframe embed",
            reason: "guided-presentation (partial): no publish or embed link from the app",
        },
    ],
    knownBugs: [],
};
