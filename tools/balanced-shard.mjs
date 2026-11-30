// balanced-shard.mjs -- a --shard split by measured time, for the vitest sequencers that replace vitest's hash
// split (graphty/test/story-shards.ts, graphty-element/test/browser-shards.ts).

/**
 * The files of part `index` (1-based) of `count`, split so the parts' total times come out as even as they can:
 * the slowest file first, each to the part with the least time so far (ties to the lower part). The same files
 * always give the same split, so every leg of one run agrees on it and between them they run each file once.
 * @param files - the files (or any keys naming them).
 * @param index - the part, 1 to `count`.
 * @param count - how many parts.
 * @param seconds - what a file costs.
 * @returns the part's files.
 */
export function balancedPart(files, index, count, seconds) {
    const load = Array.from({ length: count }, () => 0);
    const part = new Map();
    // slowest first; equal times by path, so the order never depends on the order the files came in
    const order = [...files].sort((a, b) => seconds(b) - seconds(a) || a.localeCompare(b, "en"));
    for (const file of order) {
        const least = load.indexOf(Math.min(...load));
        load[least] += seconds(file);
        part.set(file, least + 1);
    }
    return files.filter((file) => part.get(file) === index);
}

/**
 * Each test file's times in some CI job logs of vitest's default reporter: one per log, from its
 * "<check> <project> (<browser>) <file> (<n> tests) <time>" line.
 * @param logs - the logs' text.
 * @returns "<project> (<browser>) <file>" to the seconds it took in each log that ran it.
 */
export function logFileSeconds(logs) {
    const runs = {};
    for (const log of logs) {
        // the logs color vitest's output: drop each escape sequence's "[<n>;<n>m" after the ESC character
        const text = log
            .split("\x1b")
            .map((piece) => piece.replace(/^\[[0-9;]*m/, ""))
            .join("");
        const seen = new Set();
        for (const m of text.matchAll(
            /[✓×❯]\s+(\S+ \(\w+\))\s+(\S+) \(\d+ tests?[^)]*\)\s+(\d+(?:\.\d+)?)(ms|s|m)\b/g,
        )) {
            const key = `${m[1]} ${m[2]}`;
            if (!seen.has(key)) {
                seen.add(key);
                runs[key] = [...(runs[key] ?? []), Number(m[3]) * { ms: 0.001, s: 1, m: 60 }[m[4]]];
            }
        }
    }
    return runs;
}

/**
 * The median of some numbers.
 * @param values - the numbers, at least one.
 * @returns their median.
 */
export function median(values) {
    const s = [...values].sort((x, y) => x - y);
    const mid = Math.floor(s.length / 2);
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}
