/**
 * W161 EEG/MEG Band-Specific and Spectral Connectivity Networks: one band's directed connectivity
 * between six scalp sensors, thresholded to its strongest quarter, on a circle, edges colored by
 * value with arrowheads, and Cz's neighborhood selected. Computing connectivity from epochs and
 * stepping through bands are outside the app or missing, so the test walks nothing and checks the
 * prepared figure.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-06.json, W161.
 * Corrections to the plan, from the source:
 * - eeg-sensors.csv added as a separate source (mode "merge" alone) keeps its rows apart from the
 *   sensors the edge list made; the app's join screen joins it onto the nodes by id (a draft
 *   prepared onto the graph, loaded with a join), which is the prepared step here. data.import
 *   ignores a join choice (issue #11096), so the join goes through the draft.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

/**
 * A data file's text, found as u.file finds it: fixtures/ first, then the design studio's files.
 * @param name the file's name
 * @returns its text
 */
const textOf = (name) => {
    const own = join(here, "../fixtures", name);
    return readFileSync(existsSync(own) ? own : join(here, "../../../../design/ui/studio/tool/files", name), "utf8");
};

export default {
    id: "W161",
    name: "EEG/MEG Band-Specific and Spectral Connectivity Networks",
    data: "fixtures/eeg-band.csv (12 directed sensor pairs with value) and fixtures/eeg-sensors.csv (6 sensors: hemisphere, lobe, order, x, y)",

    async prepare(p) {
        await p.openFile("eeg-band.csv");
        await p.session(async (s, sensors) => {
            // load-tables-with-column-roles: From, To and Weight guessed; directed
            await s.config.set({ data: { directed: true } });
            // the sensor table joined onto the nodes by id, as the app's join screen does
            const file = new File([sensors], "eeg-sensors.csv", { type: "text/csv" });
            const joined = await s.data.prepare({ config: { file }, name: file.name }, { onto: "graph" });
            await joined.load({ join: { keys: [{ file: "id", graph: "id" }] } });
            // add-a-filter-card: the strongest quarter
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "threshold", path: "data.value", percentile: 25 },
                name: "Strongest",
            });
            // apply-a-layout
            await s.layout.set("circular");
            await s.layout.settle();
            // bind-an-edge-style-to-a-column: color by value, with target-end arrowheads
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "edge");
            const proposal = s.styles.proposeEncoding({
                column: { kind: "edge", name: "value" },
                channel: "edge.color",
            });
            if (!proposal.ok) throw new Error(`no edge color by value: ${JSON.stringify(proposal)}`);
            const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "edge.color"));
            await s.styles.update(own.id, {
                set: { ...set, "edge.arrowHead": "normal" },
                encode: { ...own.encode, "edge.color": proposal.binding },
            });
            // select-a-neighborhood
            await s.selection.apply({ neighborsOf: ["Cz"], depth: 1 }, "replace", { cause: "user" });
        }, textOf("eeg-sensors.csv"));
    },

    // Every runnable step of this workflow is a shared step, proven in its own test.
    async walk() {},

    checks: {
        "the shown edges are the 3 strongest: Fz->Cz, Cz->Pz and Pz->Oz": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s.data
                        .edges({ scope: "visible" })
                        .map((e) => `${e.source}->${e.target}`)
                        .sort(),
                ),
                ["Cz->Pz", "Fz->Cz", "Pz->Oz"],
            ),
        "the layout is the circle, and the sensors carry their lobe from eeg-sensors.csv": async (g) => {
            const facts = await g.session((s) => ({
                layout: s.layout.id,
                lobe: s.data.node("Oz")?.lobe,
            }));
            assert.deepEqual(facts, { layout: "circular", lobe: "occipital" });
        },
        "edges of value 0.9 and 0.7 are drawn in different colors, with arrowheads": async (g) => {
            const look = await g.session((s) => {
                const of = (a, b) => {
                    const e = s.data.edges().find((x) => String(x.source) === a && String(x.target) === b);
                    return s.styles.explain({ edge: e.id }).merged;
                };
                return {
                    strong: JSON.stringify(of("Fz", "Cz")["edge.color"]),
                    weaker: JSON.stringify(of("Pz", "Oz")["edge.color"]),
                    arrow: of("Fz", "Cz")["edge.arrowHead"],
                };
            });
            assert.notEqual(look.strong, look.weaker);
            assert.equal(look.arrow, "normal");
        },
        "the selection is Cz and every sensor it shares an edge with, both directions": async (g) =>
            assert.deepEqual(await g.session((s) => s.selection.nodes.map(String).sort()), [
                "Cz",
                "F3",
                "F4",
                "Fz",
                "Oz",
                "Pz",
            ]),
        "the legend shows edge color by value": async (g) => {
            assert.ok(await g.page.getByRole("region", { name: "Legend" }).isVisible(), "the Legend region is visible");
            const blocks = await g.session((s) =>
                s.styles.legend().map((b) => `${b.channel} ${JSON.stringify(b.field?.path ?? null)}`),
            );
            assert.ok(
                blocks.some((b) => b.startsWith("edge.color") && b.includes("value")),
                blocks.join("; "),
            );
        },
    },

    pending: [
        {
            step: 1,
            action: "Compute connectivity per band from epochs (PLI, wPLI, Granger)",
            reason: "pending: missing (shared step import-an-adjacency-matrix): out of the app: done in MNE; the app starts from the edge lists",
        },
        {
            step: 2,
            action: "Step through frequency bins or bands as a stack of networks",
            reason: "missing: capability matrix-stack-navigation; one graph at a time; Timeline only steps timestamped edges",
        },
    ],
    knownBugs: [],
};
