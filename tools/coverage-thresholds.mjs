#!/usr/bin/env node
// Coverage thresholds of the packages whose CI tests run in several shards, judged on the union of every shard's
// report. One shard alone covers only part of its package, so vitest's own thresholds stay off in a shard run
// (graphty-element/vitest.config.ts) and coverage.yml runs this over the full run's downloaded artifacts instead.
//
//   node tools/coverage-thresholds.mjs <artifacts dir>
//
// The artifacts dir holds one coverage-<shard>/lcov.info per shard (coverage.yml, after it lifts the shard groups
// out). Lines and statements are both counted from DA records: v8 coverage writes one statement per line, and
// lcov has no statement records. Exits 1 when a package is under a threshold or has no shard report.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** Each sharded package's thresholds (percent), also its vitest config's thresholds for an unsharded run. */
export const SHARDED_THRESHOLDS = {
    "graphty-element": { lines: 90, functions: 90, branches: 90, statements: 90 },
};

/**
 * Records one lcov DA, FNDA or BRDA line into a source file's counts, keeping the highest hit count seen.
 * @param file - the source file's `{ da, fn, br }` maps
 * @param line - an lcov line
 */
function addRecord(file, line) {
    const keep = (map, key, hits) => map.set(key, Math.max(map.get(key) ?? 0, hits));
    if (line.startsWith("DA:")) {
        const [at, hits] = line.slice(3).split(",");
        keep(file.da, at, Number(hits));
    } else if (line.startsWith("FNDA:")) {
        const comma = line.indexOf(",");
        keep(file.fn, line.slice(comma + 1), Number(line.slice(5, comma)));
    } else if (line.startsWith("BRDA:")) {
        const [at, block, branch, taken] = line.slice(5).split(",");
        keep(file.br, `${at},${block},${branch}`, taken === "-" ? 0 : Number(taken));
    }
}

/**
 * Found and hit counts over the union of several lcov reports of one package: a line, function or branch counts
 * as hit when any report hit it.
 * @param reports - lcov texts
 * @returns `[hit, found]` for lines, functions, branches and statements
 */
export function unionTotals(reports) {
    const files = new Map();
    for (const text of reports) {
        let file;
        for (const line of text.split("\n")) {
            if (line.startsWith("SF:")) {
                const name = line.slice(3);
                if (!files.has(name)) files.set(name, { da: new Map(), fn: new Map(), br: new Map() });
                file = files.get(name);
            } else if (file) {
                addRecord(file, line);
            }
        }
    }
    const total = { lines: [0, 0], functions: [0, 0], branches: [0, 0] };
    for (const file of files.values()) {
        for (const [measure, counts] of [
            ["lines", file.da],
            ["functions", file.fn],
            ["branches", file.br],
        ]) {
            total[measure][0] += [...counts.values()].filter((hits) => hits > 0).length;
            total[measure][1] += counts.size;
        }
    }
    return { ...total, statements: total.lines };
}

/**
 * The measures of a package under its thresholds.
 * @param totals - the package's totals
 * @param thresholds - percent per measure
 * @returns one line per failing measure
 */
export function shortfalls(totals, thresholds) {
    return Object.entries(thresholds)
        .filter(([measure, min]) => {
            const [hit, found] = totals[measure];
            return found > 0 && (100 * hit) / found < min;
        })
        .map(([measure, min]) => {
            const [hit, found] = totals[measure];
            return `${measure} ${((100 * hit) / found).toFixed(2)}% (${hit}/${found}) is under ${min}%`;
        });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const dir = process.argv[2];
    if (!dir) {
        console.error("usage: node tools/coverage-thresholds.mjs <artifacts dir>");
        process.exit(2);
    }
    let failed = false;
    for (const [pkg, thresholds] of Object.entries(SHARDED_THRESHOLDS)) {
        const shards = readdirSync(dir).filter((name) => name.startsWith(`coverage-${pkg}-`));
        const reports = shards.flatMap((name) => {
            try {
                return [readFileSync(join(dir, name, "lcov.info"), "utf8")];
            } catch {
                return [];
            }
        });
        if (reports.length === 0) {
            console.error(`::error::${pkg}: no shard coverage report in ${dir}`);
            failed = true;
            continue;
        }
        const totals = unionTotals(reports);
        const pct = ([hit, found]) => `${((100 * hit) / found).toFixed(2)}%`;
        console.log(
            `${pkg} (${reports.length} shards): lines ${pct(totals.lines)}, functions ${pct(totals.functions)}, ` +
                `branches ${pct(totals.branches)}, statements ${pct(totals.statements)}`,
        );
        for (const line of shortfalls(totals, thresholds)) {
            console.error(`::error::${pkg}: ${line}`);
            failed = true;
        }
    }
    process.exit(failed ? 1 : 0);
}
