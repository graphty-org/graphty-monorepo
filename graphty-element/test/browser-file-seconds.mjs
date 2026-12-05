// browser-file-seconds.mjs -- rewrites browser-file-seconds.json, the measured time of each file of the
// graphty-element-browser-N and graphty-element-forced-batched-N shards on a CI runner, which
// test/browser-shards.ts splits those shards by.
//
// Give it the logs of both families' jobs (CI / Test (graphty-element-browser-1),
// CI / Test (graphty-element-forced-batched-1) and so on) of a few full runs, fetched with
// `gh api repos/graphty-org/graphty-monorepo/actions/jobs/<job id>/logs > <file>`; a project left out loses its rows.
// A file's time, per project, is the median of its runs, so one slow run does not move it (in full run 46775042987
// one forced-batched runner ran every file about four times slower than the others, #10976).
//
//   node graphty-element/test/browser-file-seconds.mjs <log>...
import console from "node:console";
import { readFileSync, writeFileSync } from "node:fs";
import process from "node:process";
import { URL } from "node:url";

import { logFileSeconds, median } from "../../tools/balanced-shard.mjs";

/**
 * Each file's time in some job logs, by project: the median of its runs.
 * @param logs - the logs' text.
 * @returns "<project> (<browser>) <file>" to whole seconds.
 */
export function measure(logs) {
    const runs = logFileSeconds(logs);
    return Object.fromEntries(
        Object.keys(runs)
            .sort()
            .map((key) => [key, Math.max(1, Math.round(median(runs[key])))]),
    );
}

if (import.meta.url === `file://${process.argv[1]}`) {
    const table = measure(process.argv.slice(2).map((f) => readFileSync(f, "utf8")));
    writeFileSync(new URL("browser-file-seconds.json", import.meta.url), `${JSON.stringify(table, null, 4)}\n`);
    console.log(`${Object.keys(table).length} files`);
}
