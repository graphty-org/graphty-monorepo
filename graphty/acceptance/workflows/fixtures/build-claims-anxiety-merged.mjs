#!/usr/bin/env node
/**
 * Builds claims-anxiety-merged.graphty.json: the eleven coded causal claims (claims.csv), directed,
 * the three repeated Rent -> Stress claims kept as three, a line pattern per sign, and the variable
 * Anxiety merged into Stress. graphty-element refuses that merge (session.data.mergeNodes) while the
 * source-steps experiment is on, so it is made here with the experiment off and the project is opened
 * with it on by the test that compares a second map against the merged one.
 *
 *   node graphty/acceptance/workflows/fixtures/build-claims-anxiety-merged.mjs [--dist <dir>]
 */
import { buildFixture } from "../run.mjs";

await buildFixture({
    output: "claims-anxiety-merged.graphty.json",
    async build(p) {
        await p.openFile("claims.csv");
        await p.session(async (s) => {
            await s.config.set({ data: { directed: true } });
            const repeated = s.data.issues().find((issue) => issue.code === "repeated-edge");
            if (!repeated) throw new Error(`no repeated-edge issue: ${JSON.stringify(s.data.issues())}`);
            await s.data.fix(repeated, "keep");
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "edge");
            const proposal = s.styles.proposeEncoding({
                column: { kind: "edge", name: "sign" },
                channel: "edge.style",
            });
            if (!proposal.ok) throw new Error(`no line pattern by sign: ${JSON.stringify(proposal)}`);
            const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "edge.style"));
            await s.styles.update(own.id, { set, encode: { ...own.encode, "edge.style": proposal.binding } });
            await s.data.mergeNodes(["Anxiety", "Stress"], { into: "Stress" });
        });
    },
});
