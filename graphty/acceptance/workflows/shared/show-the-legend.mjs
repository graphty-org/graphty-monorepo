/**
 * Show the legend: the canvas toolbar's Legend (key L) shows a key card built from the live style
 * layers: after a color binding, one entry per value of the column; after a grouping run, one entry
 * per group (design/user-research/app-coverage/acceptance/common-functionality.md, "Show the legend").
 *
 * The card starts shown, so each case presses L to hide it and L again to show it, and the checks
 * read the card's entries against graphty-element's own legend (session.styles.legend()).
 */
import assert from "node:assert/strict";

import { analyze, byAttribute, canvasTool, everything, keyboardToDrawing, openFile, openSample } from "../steps.mjs";

/**
 * L twice on the drawing: the card hides, then shows. "/" then Escape on the empty Find box hands
 * the keyboard to the drawing, where L is a shortcut; keyboardToDrawing waits for the caret to reach
 * the box and to leave it, so neither key races the box's next-frame focus.
 * @param u the user's hands
 */
async function hideThenShow(u) {
    await keyboardToDrawing(u);
    await u.key("l");
    await u.page.getByRole("region", { name: "Legend" }).waitFor({ state: "hidden" });
    await u.key("l");
}

/** The check that the Legend button is pressed and the card is on the screen. */
const cardShown = {
    "the Legend button is pressed and the card is shown": async (g) => {
        assert.equal(await canvasTool(g, "Legend").getAttribute("aria-pressed"), "true");
        assert.ok(await g.page.getByRole("region", { name: "Legend" }).isVisible());
    },
};

/**
 * The card's sections as a reader meets them: each section's name (absent when its one row already
 * says it), its rows' names in order, and how many color chips it draws.
 * @param g the readers
 * @returns the sections, top first
 */
async function cardSections(g) {
    const groups = await g.page.getByRole("region", { name: "Legend" }).getByRole("group").all();
    return Promise.all(
        groups.map(async (section) => ({
            name: await section.getAttribute("aria-label"),
            rows: await section.getByTestId("data-row-name").allInnerTexts(),
            chips: await section.getByRole("img").count(),
        })),
    );
}

/**
 * The checks that the card is shown, and that one of its sections lists exactly these values, each
 * with a color chip, as graphty-element's legend block for the channel lists them.
 * @param what the block, in words
 * @param block which block: its channel and how to tell it (`kind` other than "literal")
 * @param [count] how many entries the block has, when the data says it
 * @returns the checks
 */
const legendShows = (what, block, count) => ({
    ...cardShown,
    [`the card lists ${what}, as the element's legend does`]: async (g) => {
        const labels = await g.session(
            (s, b) =>
                s.styles
                    .legend()
                    .find((each) => each.channel === b.channel && each.kind !== "literal")
                    ?.swatches.map((w) => String(w.value)) ?? null,
            block,
        );
        assert.ok(labels, `a ${block.channel} block in the element's legend`);
        if (count !== undefined) assert.equal(labels.length, count);
        const sections = await cardSections(g);
        const wanted = [...labels].sort();
        const matching = sections.filter((x) => JSON.stringify([...x.rows].sort()) === JSON.stringify(wanted));
        assert.equal(matching.length, 1, `one section lists exactly ${wanted.join(", ")}: ${JSON.stringify(sections)}`);
        assert.equal(matching[0].chips, labels.length, "a color chip per entry in that section");
    },
});

export default {
    id: "show-the-legend",
    name: "Show the legend",
    cases: [
        {
            name: "after a color binding",
            async walk(u) {
                await u.step("open volunteers.graphml", () => openFile(u, "volunteers.graphml"));
                await u.step("Everything, Node color by attribute, role", async () => {
                    await everything(u);
                    await byAttribute(u, "Node color by attribute", "role");
                    // The pick closes the list and, once the element has applied the binding, hands
                    // the caret to the line's new pill (useFocusLine.ts). A "/" pressed before that
                    // lands has its Find box robbed of the caret by the pill (#11519), so wait for the
                    // reader's cue that the binding is done: the caret on the pill.
                    await u.page
                        .getByRole("button", { name: /^Node color: role, / })
                        .and(u.page.locator(":focus"))
                        .waitFor();
                });
                await u.step("L, then L again", () => hideThenShow(u));
            },
            checks: legendShows("the three roles", { channel: "node.color" }, 3),
        },
        {
            name: "after a grouping run",
            async walk(u) {
                await u.step("open the Zachary's karate club sample", () => openSample(u, "Zachary's karate club"));
                await u.step("Analyze, Louvain, Run", () => analyze(u, "Louvain"));
                await u.page
                    .getByRole("treeitem", { name: /^Louvain/ })
                    .first()
                    .waitFor();
                await u.step("L, then L again", () => hideThenShow(u));
            },
            checks: {
                ...cardShown,
                "the card has one entry per community Louvain found, as the element's legend does": async (g) => {
                    const { groups, layers } = await g.session((s) => {
                        const run = s.runs.list().findLast((r) => r.algorithm === "louvain");
                        const field = run.fields.find((f) => f.kind === "node")?.name;
                        const values = new Set(s.data.nodes().map((n) => run.result.node(n.id)?.[field]));
                        const blocks = s.styles
                            .legend()
                            .filter((b) => b.runId === run.id && b.channel === "node.color");
                        return { groups: values.size, layers: blocks.map((b) => s.styles.get(b.layerId)?.name) };
                    });
                    assert.ok(groups > 1);
                    assert.equal(layers.length, groups, "one color block per community layer");
                    // The card lists one run's group layers as one section of groups, a row per
                    // layer named by the layer (legendWords.ts, runSections).
                    const sections = await cardSections(g);
                    const wanted = JSON.stringify([...layers].sort());
                    const own = sections.filter((x) => JSON.stringify([...x.rows].sort()) === wanted);
                    assert.equal(own.length, 1, `one section lists ${layers.join(", ")}: ${JSON.stringify(sections)}`);
                    assert.equal(own[0].chips, layers.length, "a color chip per community in that section");
                },
            },
        },
    ],
};
