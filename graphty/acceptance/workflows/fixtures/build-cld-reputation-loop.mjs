#!/usr/bin/env node
/**
 * Builds cld-reputation-loop.graphty.json: a hand-authored causal loop map saved as a project, for
 * W197 ("Hand-Authored Causal Loop Systems Map"), whose deliverable is the map after a save and a
 * reopen. It is cld-links.csv beside this file (7 factors, 9 signed links), directed, with line
 * pattern by sign, the four factors of the reputation loop pinned on a circle, every route from Staff
 * to Demand, a definition note on Funding, Degree, the grants of cld-grants.csv joined onto the
 * factors with node size by grant, and a saved camera "Reputation loop".
 *
 *   node graphty/acceptance/workflows/fixtures/build-cld-reputation-loop.mjs [--dist <dir>]
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { buildFixture, FIXTURES } from "../run.mjs";

await buildFixture({
    output: "cld-reputation-loop.graphty.json",
    async build(p) {
        await p.openFile("cld-links.csv");
        await p.session(
            async (s, grants) => {
                const palettes = s.catalog
                    .palettes()
                    .filter((palette) => palette.kind === "categorical" && palette.colors.length > 2)
                    .map((palette) => palette.id);
                const bind = async (target, channel, spec) => {
                    const own = s.styles.list().find((l) => l.name === "Everything" && l.target === target);
                    const proposal = s.styles.proposeEncoding({ ...spec, channel });
                    if (!proposal.ok) throw new Error(`no ${channel} binding: ${JSON.stringify(proposal)}`);
                    const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== channel));
                    await s.styles.update(own.id, { set, encode: { ...own.encode, [channel]: proposal.binding } });
                };
                // set-graph-direction and bind-an-edge-style-to-a-column (pattern by sign)
                await s.config.set({ data: { directed: true } });
                await bind("edge", "edge.style", { column: { kind: "edge", name: "sign" } });
                // pin-a-node: the reputation loop's four factors on a circle
                const loop = ["Funding", "Staff", "Service quality", "Reputation"];
                await s.positions.set(
                    loop.map((id, i) => ({
                        id,
                        x: 20 * Math.cos((i * Math.PI) / 2),
                        y: 20 * Math.sin((i * Math.PI) / 2),
                        z: 0,
                    })),
                );
                await s.positions.pin(loop);
                // find-every-route: Staff to Demand, following the arrows
                await s.selection.apply({ nodes: ["Staff", "Demand"] }, "replace");
                await s.runs.start(
                    "all-paths",
                    { source: "Staff", target: "Demand", direction: "out" },
                    { style: { name: "Every route" } },
                );
                // add-a-note
                s.notes.add({
                    text: "Money available to hire",
                    tags: ["definition", "leverage:resources"],
                    targets: [{ node: "Funding" }],
                });
                // run-an-algorithm: Degree, in the app's Run style
                await s.runs.start(
                    "degree",
                    {},
                    {
                        style: {
                            name: "Degree",
                            groups: "layers",
                            groupName: ({ rank, taken }) => {
                                let n = rank;
                                while (taken.includes(`Group ${n}`)) n += 1;
                                return `Group ${n}`;
                            },
                            groupPalettes: palettes,
                        },
                    },
                );
                // join-columns-onto-nodes: the grants, by factor; node size by grant
                const file = new File([grants], "cld-grants.csv", { type: "text/csv" });
                await (
                    await s.data.prepare({ config: { file }, name: file.name }, { onto: "graph" })
                ).load({ join: { keys: [{ file: "factor", graph: "id" }], columns: ["grant_amount"] } });
                await bind("node", "node.size", { column: { kind: "node", name: "grant_amount" } });
                // save-and-open-a-camera-view
                await s.views.save([{ name: "Reputation loop" }]);
            },
            readFileSync(join(FIXTURES, "cld-grants.csv"), "utf8"),
        );
    },
});
