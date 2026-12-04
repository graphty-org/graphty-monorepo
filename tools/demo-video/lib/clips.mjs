/** The clip modules under clips/: each default-exports a clip with an `id` (README.md, "Writing a clip"). */
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { TOOL } from "./env.mjs";

// every .mjs file under a folder, in name order
function walk(d) {
    return readdirSync(d)
        .sort()
        .flatMap((n) => {
            if (statSync(join(d, n)).isDirectory()) return walk(join(d, n));
            return n.endsWith(".mjs") ? [join(d, n)] : [];
        });
}

/**
 * Every clip module, in folder and file order.
 * @param [only] - the ids being recorded: a shared id elsewhere (another author mid-move) is then
 * no reason to refuse; only a picked id must be unique
 * @returns the clips' default exports, each with its `file`
 */
export async function allClips(only = null) {
    const out = [];
    for (const f of walk(join(TOOL, "clips"))) {
        let m;
        try {
            m = (await import(pathToFileURL(f).href)).default;
        } catch (err) {
            // another author's clip half-written is no reason to refuse to record the ones picked
            if (!only) throw err;
            console.warn(`skipped ${f}: ${err.message.split("\n")[0]}`);
            continue;
        }
        if (!m?.id) continue; // a chapter's shared helpers, not a clip
        out.push({ ...m, file: f });
    }
    const ids = out.map((c) => c.id);
    const dup = ids.find((id, i) => ids.indexOf(id) !== i && (!only || only.includes(id)));
    if (dup) throw new Error(`two clips share the id ${dup}`);
    return out;
}
