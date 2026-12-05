/**
 * How many style fidelity known failures each open issue still has to fix: the acceptance test of every "imports
 * match their reference drawings" issue. It splits the known failures (`test/fidelity/oracle-known-failures.json`,
 * the sample keys, not their `@matched` twins) into disjoint slices by sample and property, one per tracking issue,
 * and leaves out each element a reason records as an accepted difference (the reference program's own quirk, kept on
 * purpose).
 *
 *     npx tsx scripts/fidelity-slices.ts              # every slice and its count
 *     npx tsx scripts/fidelity-slices.ts --issue 8193 # exits 1 while that issue's slice is not empty
 *
 * An issue is done when its slice is 0 and `npm run test:fidelity -- test/fidelity/oracle-report.test.ts` passes
 * (that test fails any element that fails a property its sample does not list).
 */
import { readFileSync } from "node:fs";

interface Slice {
    issue: number;
    what: string;
    sample: RegExp;
    property: RegExp;
}

/** Checked in order: an element belongs to the first slice that matches it. */
const SLICES: Slice[] = [
    { issue: 8188, what: "label font family, every sample", sample: /./, property: /^label\.family$/ },
    { issue: 8193, what: "Pajek samples", sample: /^pajek-/, property: /./ },
    { issue: 10932, what: "GML samples (yEd, Cytoscape and Dunnart GML)", sample: /^gml-/, property: /./ },
    { issue: 8190, what: "yEd and yEd Live GraphML samples", sample: /^(graphml|yed)-/, property: /./ },
    { issue: 8191, what: "Cytoscape desktop samples", sample: /^(cx|cx2|cys|xgmml)-/, property: /./ },
    {
        issue: 8198,
        what: "Gephi, sigma.js and OGDF samples",
        sample: /^(gexf|json-graphology|json-sigma|ogdf)-/,
        property: /./,
    },
    { issue: 8194, what: "Graphviz samples", sample: /^dot-/, property: /./ },
];

interface KnownFile {
    known: Record<string, Record<string, string[]>>;
    reasons: { reason: string; added: Record<string, Record<string, string[]>> }[];
}

const file = JSON.parse(
    readFileSync(new URL("../test/fidelity/oracle-known-failures.json", import.meta.url), "utf8"),
) as KnownFile;

const accepted = new Set<string>();
for (const r of file.reasons) {
    if (/accepted/i.test(r.reason)) {
        for (const [key, props] of Object.entries(r.added)) {
            for (const [property, ids] of Object.entries(props)) {
                ids.forEach((id) => accepted.add(`${key}\0${property}\0${id}`));
            }
        }
    }
}

const counts = new Map<number, number>(SLICES.map((s) => [s.issue, 0]));
const unsliced: string[] = [];
for (const [key, props] of Object.entries(file.known)) {
    if (key.includes("@")) {
        continue;
    }
    for (const [property, ids] of Object.entries(props)) {
        for (const id of ids) {
            if (accepted.has(`${key}\0${property}\0${id}`)) {
                continue;
            }
            const slice = SLICES.find((s) => s.sample.test(key) && s.property.test(property));
            if (slice) {
                counts.set(slice.issue, (counts.get(slice.issue) ?? 0) + 1);
            } else {
                unsliced.push(`${key} ${property} ${id}`);
            }
        }
    }
}

const only = process.argv.indexOf("--issue");
if (only >= 0) {
    const issue = Number(process.argv[only + 1]);
    if (!counts.has(issue)) {
        console.error(`#${String(issue)} has no slice`);
        process.exit(2);
    }
    const n = counts.get(issue) ?? 0;
    console.log(`#${String(issue)}: ${String(n)} known failures left`);
    process.exit(n === 0 ? 0 : 1);
}
for (const s of SLICES) {
    console.log(`#${String(s.issue)}\t${String(counts.get(s.issue))}\t${s.what}`);
}
if (unsliced.length > 0) {
    console.log(`no slice: ${String(unsliced.length)}\n  ${unsliced.join("\n  ")}`);
    process.exit(1);
}
