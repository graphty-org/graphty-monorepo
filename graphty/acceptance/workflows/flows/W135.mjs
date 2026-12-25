/**
 * W135 Review an Ontology Release with ODK and ROBOT: an ontology editor opens the last release,
 * draws it parents above children with a color per relation, selects a class to review and reads
 * the relation legend. The walk shows the legend.
 *
 * Comparing the new release in the join workspace (step 2) needs the source-steps experiment, which
 * a run turns on with `--features source-steps`: then the prepare stages the new release and drafts
 * its merge, and the walk opens the join workspace and flips it to Before; in a run without it that
 * step is reported pending.
 *
 * Differences from the plan, each because of the app as built:
 *  - the plan checks the walk's numbers against session.data.editJoinReport, which reads only a
 *    join already in the graph; a staged source's numbers are its draft's preview, which is what
 *    the join workspace draws, so the check reads that;
 *  - the SSSOM two-column view (steps 8 and 9) needs its own base open and is proven by the shared
 *    steps, as the plan says.
 * The data is fixtures/ontology-v1.obo, written by fixtures/generate-investigation-data.mjs.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-05.json, W135.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { canvasTool } from "../steps.mjs";
import { bind, fileOf, oneLookPerValue } from "../fixtures/prepared-state.mjs";

// The experiments this run opened the app with (run.mjs passes --features to every browser it starts).
const FEATURES = process.argv.includes("--features") ? process.argv[process.argv.indexOf("--features") + 1] : "";
const SOURCE_STEPS = FEATURES.split(",").includes("source-steps");

/**
 * The staged release's drafted merge, as the join workspace shows it: Shift+J opens the workspace on
 * the open draft, After first; B flips it to Before.
 * @param u the user's hands
 */
async function beforeAndAfter(u) {
    await u.key("Shift+J");
    const side = u.page.getByRole("radiogroup", { name: "Before / After" });
    await side.waitFor();
    await u.key("b");
    await side.getByRole("radio", { name: "Before", checked: true }).waitFor();
}

/**
 * Step 6: the legend of relations.
 * @param u the user's hands
 */
async function showLegend(u) {
    await u.step("6. Show the legend of relations", async () => {
        const legend = canvasTool(u, "Legend");
        if ((await legend.getAttribute("aria-pressed")) !== "true") await u.click(legend);
    });
}

/**
 * In a run with the source-steps experiment, the legend and then step 2: the join workspace is a
 * dialog over the canvas, so it comes last.
 * @param u the user's hands
 */
async function legendThenCompare(u) {
    await showLegend(u);
    await u.step("2. Compare the new release with the old one in the join workspace", () => beforeAndAfter(u));
}

const plain = {
    id: "W135",
    name: "Review an Ontology Release with ODK and ROBOT",
    data: "fixtures/ontology-v1.obo (60 terms, is_a and part_of)",

    async prepare(p) {
        await p.openFile("ontology-v1.obo");
        await p.session(async (s) => {
            await s.layout.set("graphviz-dot", { options: { rankdir: "BT" } });
            await s.layout.settle();
        });
        await bind(p, { channel: "edge.color", column: "relation" });
        await p.session((s) => s.selection.apply({ nodes: ["T:0030"] }, "replace", { cause: "user" }));
        if (SOURCE_STEPS)
            // add-a-second-source, staged (last: nothing above reads it): the new release, its merge drafted
            await p.session(
                async (s, a) => {
                    const file = new File([a.text], a.name, { type: "text/plain" });
                    const key = await s.data.stage({ config: { file }, name: file.name }, { guess: "values" });
                    s.data.draft().add(key, { overlap: "merge" });
                },
                { name: "ontology-v2.obo", text: readFileSync(fileOf("ontology-v2.obo"), "utf8") },
            );
    },

    async walk(u) {
        await showLegend(u);
    },

    checks: {
        "the legend lists is_a and part_of": async (g) => {
            const region = g.page.getByRole("region", { name: "Legend" });
            assert.ok(await region.isVisible(), "the Legend region is visible");
            const values = await g.session((s) =>
                s.styles
                    .legend()
                    .find((b) => b.channel === "edge.color" && b.kind === "categorical")
                    .swatches.map((w) => String(w.value))
                    .sort(),
            );
            assert.deepEqual(values, ["is_a", "part_of"]);
            const text = await region.innerText();
            assert.ok(text.includes("is_a") && text.includes("part_of"), text);
        },
        "the release holds 60 terms": async (g) => assert.equal(await g.session((s) => s.data.nodes().length), 60),
        "every parent is drawn above its child": async (g) => {
            const below = await g.session((s) =>
                s.data
                    .edges()
                    .filter((e) => s.positions.get(e.target).y <= s.positions.get(e.source).y)
                    .map((e) => `${e.source} ${e.relation} ${e.target}`),
            );
            assert.deepEqual(below, []);
        },
        "the two relations have different edge colors": (g) =>
            oneLookPerValue(g, { kind: "edge", column: "relation", channel: "edge.color" }, 2),
        "T:0030 is selected for review": async (g) =>
            assert.deepEqual(await g.session((s) => s.selection.nodes.map(String)), ["T:0030"]),
        ...(SOURCE_STEPS
            ? {
                  "Before / After shows the old release; the new one adds and removes no term and renames one": async (
                      g,
                  ) => {
                      const d = await g.session((s) => {
                          const draft = s.data.currentDraft();
                          const preview = draft?.preview();
                          return {
                              side: draft?.side,
                              before: preview?.before.nodes,
                              nodes: preview?.nodes,
                              graph: s.data.nodes().length,
                          };
                      });
                      assert.equal(d.side, "before", JSON.stringify(d));
                      assert.equal(d.before, d.graph, JSON.stringify(d));
                      assert.deepEqual(d.nodes, { added: 0, removed: 0, changed: 1 }, JSON.stringify(d));
                  },
              }
            : {}),
    },

    pending: [
        ...(SOURCE_STEPS
            ? []
            : [
                  {
                      step: 2,
                      action: "Compare the new release with the old one in the join workspace",
                      reason: "needs the source-steps experiment (the join workspace): run with --features source-steps",
                  },
              ]),
        {
            step: 3,
            action: "Mark moved subtrees and new second parents",
            reason: "shared step diff-two-graph-versions is pending (element only): graphty-element has a compare join the app never reaches",
        },
        {
            step: 4,
            action: "Read the ROBOT QC report and place each ERROR on its class",
            reason: "missing capability validation-report-overlay: no QC report reader",
        },
    ],
    knownBugs: [],
};

// With the source-steps experiment on, the walk also opens the join workspace.
export default SOURCE_STEPS ? { ...plain, walk: legendThenCompare } : plain;
