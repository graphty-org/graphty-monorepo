#!/usr/bin/env node
// Every actions/checkout step in every workflow is guarded against a stalled fetch (#8743, #12087). A checkout's git
// fetch sometimes stops receiving bytes and sits until the job's own timeout-minutes cancels the job (Story slices
// run 52349663006 sat 15 minutes; Test jobs sat 30). So each checkout has a step timeout of at most 10 minutes and
// continue-on-error, and the very next step checks out again, the same way, only when the first failed or timed out.
// The guard is written out in each workflow: a local composite action cannot wrap the checkout, since
// .github/actions/ is not on the runner until the repository is checked out. The retry's `with:` is a YAML alias of
// the first's (`with: &checkout-with` ... `with: *checkout-with`), so the two cannot drift.
// Run: node tools/checkout-guard.test.mjs (WORKFLOWS=<dir> checks another tree's workflows)
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { parse } from "yaml";

const isCheckout = (s) => String(s?.uses ?? "").startsWith("actions/checkout@");
// the second checkout runs only when the first failed, and only where the first's own condition holds
const retries = (s, id) =>
    new RegExp(`(^|^\\$\\{\\{ .* && |^.* && )steps\\.${id}\\.outcome == 'failure'( \\}\\})?$`).test(
        String(s?.if ?? ""),
    );
// The owner's visual gate steps are left exactly as they are (ci-workflows.test.mjs, "leaves the visual gate step
// exactly as master has them"); its checkout is a sparse, blob-less checkout of one directory.
const EXEMPT = new Set(["ci.yml/visual-report/Check out the gate"]);
const bounded = (s) => Number(s["timeout-minutes"]) > 0 && Number(s["timeout-minutes"]) <= 10;

/**
 * The unguarded checkouts in one workflow.
 * @param file the workflow's file name
 * @param text its YAML
 * @returns one line per problem
 */
export function problems(file, text) {
    const out = [];
    for (const [job, def] of Object.entries(parse(text)?.jobs ?? {})) {
        const steps = def?.steps ?? [];
        steps.forEach((s, i) => {
            if (!isCheckout(s) || EXEMPT.has(`${file}/${job}/${s.name}`)) return;
            const prev = steps[i - 1];
            const isRetry = isCheckout(prev) && prev.id && retries(s, prev.id);
            const where = `${file}/${job} step ${i + 1}`;
            if (isRetry) {
                if (!bounded(s)) out.push(`${where}: the second checkout needs timeout-minutes of 1-10`);
                if (JSON.stringify(s.with ?? {}) !== JSON.stringify(prev.with ?? {}))
                    out.push(`${where}: the second checkout's with: differs from the first's`);
                return;
            }
            const next = steps[i + 1];
            if (!s.id || !bounded(s) || s["continue-on-error"] !== true)
                out.push(`${where}: needs an id, timeout-minutes of 1-10 and continue-on-error: true`);
            if (!isCheckout(next) || !retries(next, s.id))
                out.push(`${where}: the next step must check out again with if: steps.${s.id}.outcome == 'failure'`);
        });
    }
    return out;
}

const DIR = process.env.WORKFLOWS ?? fileURLToPath(new URL("../.github/workflows/", import.meta.url));

describe("every actions/checkout is guarded against a stalled fetch (#12087)", () => {
    it("has a step timeout, continue-on-error and a second checkout in every workflow", () => {
        const found = [];
        let checkouts = 0;
        for (const f of readdirSync(DIR).filter((n) => /\.ya?ml$/.test(n))) {
            const text = readFileSync(join(DIR, f), "utf8");
            checkouts += (text.match(/uses: actions\/checkout@/g) ?? []).length;
            found.push(...problems(f, text));
        }
        assert.ok(checkouts >= 100, `found the workflows' checkouts (${checkouts})`);
        assert.deepEqual(found, []);
    });

    it("finds an unguarded checkout, a retry that is not bounded and a retry that checks out differently", () => {
        const yml = (steps) => `jobs:\n  j:\n    steps:\n${steps}`;
        const first =
            "      - uses: actions/checkout@v7\n        with: &w { ref: x }\n        id: c\n" +
            "        timeout-minutes: 5\n        continue-on-error: true\n";
        const retry = "      - uses: actions/checkout@v7\n        if: steps.c.outcome == 'failure'\n";
        assert.equal(problems("x.yml", yml("      - uses: actions/checkout@v7\n")).length, 2);
        assert.equal(problems("x.yml", yml(first)).length, 1);
        assert.deepEqual(problems("x.yml", yml(`${first}${retry}        with: *w\n        timeout-minutes: 5\n`)), []);
        assert.equal(problems("x.yml", yml(`${first}${retry}        with: *w\n`)).length, 1);
        assert.equal(problems("x.yml", yml(`${first}${retry}        timeout-minutes: 5\n`)).length, 1);
        const gated = retry.replace("if: ", "if: ${{ inputs.go && ").replace("'failure'", "'failure' }}");
        assert.deepEqual(problems("x.yml", yml(`${first}${gated}        with: *w\n        timeout-minutes: 5\n`)), []);
    });
});
