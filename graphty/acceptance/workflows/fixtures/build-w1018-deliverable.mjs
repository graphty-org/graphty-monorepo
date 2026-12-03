#!/usr/bin/env node
/**
 * Builds w1018-deliverable.graphty.json: a deliverable someone else made, for W1018 ("Reading a
 * Graph Deliverable Someone Else Made"). It is the Les Miserables poster project
 * (design/ui/studio/tool/files/lesmis-poster.graphty.json) with node color bound to the Degree
 * result (so the legend has an entry), two saved cameras ("Overview" and "Valjean's circle") and a
 * second source, w1018-letters.csv beside this file (4 edges between characters already in it).
 *
 *   node graphty/acceptance/workflows/fixtures/build-w1018-deliverable.mjs [--dist <dir>]
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { buildFixture, FIXTURES } from "../run.mjs";

await buildFixture({
    output: "w1018-deliverable.graphty.json",
    async build(p) {
        await p.openProject("lesmis-poster.graphty.json");
        // run-an-algorithm (Degree) and bind-a-node-style-to-a-column (node color on Everything by it)
        await p.session(async (s) => {
            await s.runs.start("degree", {}, { style: { name: "Degree" } });
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
            const proposal = s.styles.proposeEncoding({ run: "degree", field: "value", channel: "node.color" });
            if (!proposal.ok) throw new Error(`no color binding for the Degree result: ${JSON.stringify(proposal)}`);
            const set = Object.fromEntries(
                Object.entries(own.set ?? {}).filter(([channel]) => channel !== "node.color"),
            );
            await s.styles.update(own.id, { set, encode: { ...own.encode, "node.color": proposal.binding } });
        });
        // add-a-second-source: the file added as a separate source, as the join screen's choice does
        await p.session(
            async (s, text) => {
                const file = new File([text], "w1018-letters.csv", { type: "text/csv" });
                await s.data.import({ config: { file }, name: file.name }, { mode: "merge" });
            },
            readFileSync(join(FIXTURES, "w1018-letters.csv"), "utf8"),
        );
        // save-and-open-a-camera-view: the opening camera as "Overview", and one close on Valjean
        await p.element(async (element) => {
            const s = element.session;
            const camera = element.getCameraState();
            const v = s.positions.get("Valjean");
            const close = {
                ...camera,
                target: { x: v.x, y: v.y, z: v.z },
                position: { x: v.x, y: v.y, z: v.z - 40 },
                cameraDistance: 40,
            };
            await s.views.save([
                { name: "Overview", camera },
                { name: "Valjean's circle", camera: close },
            ]);
        });
    },
});
