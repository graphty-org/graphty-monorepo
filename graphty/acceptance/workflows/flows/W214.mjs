/**
 * W214 Media Ecosystem Map of Outlets by Hyperlinks or Shared Audiences: a media researcher opens the
 * outlet hyperlink network (outlets joined, duplicate spellings merged), runs Degree and connected
 * components, keeps the giant component's top 30 outlets by inlinks, sizes outlets by inlinks,
 * colors them on a diverging partisanship scale and compares the 2024 links before and after.
 * Summing story links into outlet edges reaches only the AI Assistant, so it is pending.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-08.json, W214.
 * The Join workspace's Before / After switch exists only under the source-steps experiment, so the
 * prepare opens the app with it on (the app reads experiments from its address, ?features=).
 * The project fixtures/outlets.graphty.json is built by fixtures/build-outlets.mjs with the
 * experiment off (graphty-element refuses mergeNodes under it): outlet-links.csv (150 directed rows
 * between 40 outlets; nytimes.com and foxnews.com also written with www.), outlets.csv joined onto the
 * outlets, the www. spellings merged. outlet30.com has the most inlinks and outlet32.com the fewest;
 * nytimes.com leans -0.9 and outlet38.com 0.9. The 2024 file is staged and joined by
 * graphty-element's first suggested match, and the draft is left open for the walk.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { applyLayout, bindStyle, filterCard, fixturePath } from "../prepare-data.mjs";
import {
    flipBeforeAfter,
    hideRunLayers,
    openCompareDraft,
    resultValues,
    runFor,
    score,
    showLegend,
} from "../prepare-analysis.mjs";

/**
 * Open the app with the source-steps experiment on, beside any the run was given: the app reads its
 * experiments from the address once, as it loads, so this comes before the base open.
 * @param p the prepared state's helpers
 */
async function withSourceSteps(p) {
    const url = new URL(p.page.url());
    const on = new Set((url.searchParams.get("features") ?? "").split(",").filter(Boolean)).add("source-steps");
    url.searchParams.set("features", [...on].join(","));
    await p.page.goto(url.href);
}
/**
 * For checks: the side of the open draft drawn now, the edges the graph holds on that side, and the
 * draft's edge totals before and after the commit.
 * @param g the readers
 * @returns the side, the drawn edges, and the totals before and after
 */
const drawnSide = (g) =>
    g.session((s) => {
        const draft = s.data.currentDraft();
        const totals = draft?.preview();
        return {
            side: draft?.side,
            drawn: s.data.edges({ scope: "graph" }).map((e) => ({ ...e })),
            before: totals?.before.edges,
            after: totals?.after.edges,
        };
    });

// the reader's own look of four outlets, read at the end of the prepare: step 3 leaves the Join
// workspace open, and its draft view (styles.showDraft) suspends every layer of the stack and draws
// each node at the base look, so explain() read in a check sees that view, not the styling
let looks = null;

export default {
    id: "W214",
    name: "Media Ecosystem Map of Outlets by Hyperlinks or Shared Audiences",
    data: "fixtures/outlets.graphty.json (built by fixtures/build-outlets.mjs); fixtures/outlet-links-2024.csv as the second period",

    async prepare(p) {
        await withSourceSteps(p);
        await p.openProject("outlets.graphty.json");
        const facts = await p.session((s) => ({
            nodes: s.data.nodes().length,
            www: s.data.nodes().filter((n) => String(n.id).startsWith("www.")).length,
        }));
        assert.deepEqual(facts, { nodes: 40, www: 0 }, "the fixture is what its builder makes");
        const degree = await runFor(p, "degree", "Degree");
        const components = await runFor(p, "components", "Connected components");
        await filterCard(p, {
            name: "Giant top 30",
            side: "nodes",
            steps: [
                { op: "keep", rule: { kind: "member", of: "largest-component" } },
                { op: "keep", rule: { kind: "threshold", path: "data.inlinks", top: 30 } },
            ],
        });
        await applyLayout(p, "force", { engine: "forceatlas2", options: { seed: 1 } });
        await bindStyle(p, "node.size", "inlinks");
        await score(p, "Partisanship score", [degree, components]);
        // the runs' color layers sit above the Everything layer and paint over the partisanship
        // binding (the legend then keys Connected components instead), so the reader switches them off
        await hideRunLayers(p, [degree, components]);
        await bindStyle(p, "node.color", "partisanship", { midpoint: 0 });
        await p.session((s) => s.time.setField({ edges: { start: "data.period" } }, { asDates: false }));
        // Known defect (issue #11459): the fixture was saved with source-steps off, and
        // graphty-element opens such a graph with no sources in its steps, so a staged file has
        // nothing to be matched or joined onto. The draft is closed again, step 3 then opens the Join
        // workspace on an empty join (its switch still flips), and the check that needs the joined
        // period is marked below; once the element joins onto such a graph this goes through.
        await openCompareDraft(p, {
            file: "outlet-links-2024.csv",
            text: readFileSync(fixturePath("outlet-links-2024.csv"), "utf8"),
        }).catch(async (err) => {
            if (!/no suggested match for outlet-links-2024\.csv/.test(err.message)) throw err;
            await p.session((s) => s.data.currentDraft()?.dispose());
        });
        looks = await p.session((s) => {
            const merged = (id) => s.styles.explain({ node: id }).merged;
            return {
                size: ["outlet30.com", "outlet32.com"].map((id) => merged(id)["node.size"]),
                color: ["nytimes.com", "outlet38.com"].map((id) => JSON.stringify(merged(id)["node.color"])),
            };
        });
    },

    async walk(u) {
        // the card is read here: step 3 opens the Join workspace, and the app hides the canvas's
        // legend card while a workspace is open (graphty/src/workspace/canvas/CanvasOverlays.tsx)
        await u.step("2. Read the legend card the styling drew", () =>
            showLegend(u, ["Color: partisanship", "Size: inlinks"]),
        );
        await u.step("3. Compare the outlet graph for two periods (second period joined) before and after", () =>
            flipBeforeAfter(u),
        );
    },

    checks: {
        "the legend names the partisanship colors and the inlinks size": async (g) => {
            // the card listed both sections in step 2 (it is hidden under the Join workspace now);
            // graphty-element's legend holds both blocks, by these columns
            const blocks = await g.session((s) => s.styles.legend().map((b) => `${b.channel} ${JSON.stringify(b)}`));
            assert.ok(
                blocks.some((b) => b.startsWith("node.color") && b.includes("partisanship")),
                JSON.stringify(blocks),
            );
            assert.ok(
                blocks.some((b) => b.startsWith("node.size") && b.includes("inlinks")),
                JSON.stringify(blocks),
            );
        },
        "the After side draws the merged count of edges, not the first period's": async (g) => {
            const st = await drawnSide(g);
            assert.equal(st.side, "after");
            assert.equal(st.drawn.length, st.after, JSON.stringify({ drawn: st.drawn.length, after: st.after }));
            assert.notEqual(st.after, st.before, JSON.stringify({ before: st.before, after: st.after }));
        },
        "the outlet with the most inlinks is drawn larger than the one with the fewest": () =>
            assert.ok(looks.size[0] > looks.size[1], JSON.stringify(looks.size)),
        "outlets leaning -0.9 and 0.9 get different colors": () =>
            assert.notEqual(looks.color[0], looks.color[1], JSON.stringify(looks.color)),
        "every shown outlet carries inlinks, partisanship and Degree": async (g) => {
            const degree = await resultValues(g, "degree");
            const missing = await g.session(
                (s, d) =>
                    s.data
                        .nodes({ scope: "visible" })
                        .filter(
                            (n) =>
                                typeof n.inlinks !== "number" ||
                                typeof n.partisanship !== "number" ||
                                typeof d[n.id] !== "number",
                        )
                        .map((n) => n.id),
                degree,
            );
            assert.deepEqual(missing, []);
        },
    },

    pending: [
        {
            step: 1,
            action: "Sum story-to-story links into one weighted outlet-to-outlet edge",
            reason: "collapse-a-group reaches only the AI Assistant: no form or menu collapses a group",
        },
    ],
    knownBugs: [{ check: "the After side draws the merged count of edges, not the first period's", bug: 11459 }],
};
