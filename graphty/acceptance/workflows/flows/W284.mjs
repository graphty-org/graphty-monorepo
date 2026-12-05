/**
 * W284 Keeping an Embedded Graph Fast: a 50,000-node graph kept usable by hiding overlapping labels,
 * running on the GPU where there is one, and keeping only its largest component; the reader checks
 * the status bar says whether GPU acceleration is on. Responsiveness is a measurement and belongs in
 * a bench project. The overview minimap is pending.
 *
 * Preparing: GPU acceleration "on" is the app's default policy, "auto", which runs on the GPU
 * whenever the browser offers one, so nothing is written for it. "Hide overlapping labels" is app
 * state the app pushes into the element on every render (common.json, set-graph-display-options), so
 * it is switched in the walk, as that step's caveat says.
 * The data is design/ui/studio/tool/files/staff-50k.graphml, written by big-50k.py beside it, which
 * this test runs when the file is missing (git ignores it).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-10.json, W284.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";

import { fileOf } from "../fixtures/prepared-state.mjs";

export default {
    id: "W284",
    name: "Keeping an Embedded Graph Fast",
    data: "design/ui/studio/tool/files/staff-50k.graphml (50,000 nodes, 100,000 edges), made by big-50k.py",

    async prepare(p) {
        if (!existsSync(fileOf("staff-50k.graphml")))
            execFileSync("/usr/bin/python3", [fileOf("big-50k.py")], { stdio: "inherit" });
        await p.openFile("staff-50k.graphml");
        // the open shows the Everything row once some nodes are in, while the file still streams (nodes
        // first, then edges); wait, as a reader does, for the status bar to count the whole file, so the
        // layout is set and settled over the whole graph rather than while the stream still adds to it
        await p.page
            .getByRole("contentinfo", { name: "Status" })
            .getByRole("status")
            .filter({ hasText: /^50,?000 nodes, 100,?000 edges$/ })
            .waitFor();
        await p.session(async (s) => {
            // apply-a-layout: force with the app's starting seed. Not awaited to rest here: on this graph
            // settle() did not resolve within the hang guard (known bug force-50k-never-settles), and a
            // hang in prepare cannot be marked; the check "the force layout settled" waits for rest instead
            await s.layout.set("force", { options: { seed: 1 } });
            // add-a-filter-card: keep the largest component (the card graphty/src/workspace/data-place/filterCards.ts draws as such)
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "member", of: "largest-component" },
                name: "Largest component",
            });
        });
    },

    async walk(u) {
        await u.step("set-graph-display-options: Hide overlapping labels", async () => {
            await u.click("Graph settings");
            const hide = u.page.getByRole("switch", { name: "Hide overlapping labels" });
            if (!(await hide.isChecked())) await hide.click();
        });
        await u.step("1. Read whether GPU acceleration is on", async () => {
            await u.page.getByText(/^WebGPU: (enabled|disabled)$/).waitFor();
        });
    },

    checks: {
        "the status chip says WebGPU is on exactly when the element runs on a GPU": async (g) => {
            const chip = (await g.page.getByText(/^WebGPU: (enabled|disabled)$/).innerText()).trim();
            const state = await g.session((s) => s.capabilities.acceleration.state);
            assert.equal(
                chip,
                ["active", "idle"].includes(state) ? "WebGPU: enabled" : "WebGPU: disabled",
                `state ${state}`,
            );
        },
        "the shown nodes are exactly the largest component": async (g) => {
            const { shown, largest, all } = await g.session((s) => ({
                shown: s.data.statistics({ scope: "visible" }).nodeCount,
                largest: s.data.statistics({ scope: "all" }).components.largestSize,
                all: s.data.nodes({ scope: "graph" }).length,
            }));
            assert.equal(all, 50000);
            assert.equal(shown, largest);
        },
        "the force layout settled with every node placed": async (g) => {
            const { id, motion, placed } = await g.session((s) => ({
                id: s.layout.id,
                motion: s.layout.motion,
                placed: s.data.nodes({ scope: "graph" }).filter((n) => Number.isFinite(s.positions.get(n.id)?.x))
                    .length,
            }));
            assert.equal(id, "force");
            assert.equal(motion, "settled");
            assert.equal(placed, 50000);
        },
        "label declutter is on in the element": async (g) =>
            assert.equal(await g.element((e) => e.layoutBehavior?.labels?.declutter), true),
    },

    pending: [
        {
            step: 2,
            action: "Show an overview minimap",
            reason: "element-only (overview-minimap): graphty-element has the property, no app control reaches it",
        },
    ],
    knownBugs: [{ check: "the force layout settled with every node placed", bug: 11552 }],
};
