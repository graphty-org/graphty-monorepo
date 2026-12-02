/**
 * What every clip a cut plays must obey, read from the clips' own code (assemble.mjs refuses a cut that
 * breaks a rule; cut-rules.test.mjs sweeps every cut in cuts/):
 *
 * - A file never appears from nowhere: a clip's filmed part (`run`) opens files only through the
 *   hand's h.openFile (the app's Open a file and a drawn Open dialog), a helper built on it
 *   (openFromStart), h.dropFile (from a drawn folder window) or a sample card the hand clicks; never
 *   the setup shortcuts (h.app.openFile, h.app.openSample) or the browser's file chooser directly.
 * - The same data never goes through its force layout on camera twice: a clip that opens data on
 *   camera says what its viewer watches settle (`forceOnCamera: "<data>"`, or false when no force
 *   layout runs: a saved drawing, a model, a picture), and no two clips in a cut settle the same data.
 *   Every other clip starts on a drawing settled off camera (h.app.ready2D); record.mjs refuses a take
 *   whose drawing is still moving when filming starts. That is the early check, from the clips'
 *   source; the one that decides is measured: record.mjs logs graphty-element's layout motion through
 *   each take (watchLayout) and assemble.mjs refuses a part that shows a layout run on data the video
 *   already showed going through that layout (shownRuns), however the clip started it.
 */

const HIDDEN = [
    [/\bh\.app\.(openFile|openSample)\b/, "a setup shortcut"],
    [/\bsetFiles\b|\bsetInputFiles\b|filechooser/, "the browser's file chooser"],
];
const OPENS = /\bh\.openFile\b|\bopenFromStart\b|\bh\.dropFile\b|Open the .* sample/;

/**
 * The clip ids a cut plays as footage (a montage's result stills show no layout running).
 * @param node - the cut, or any part of it
 * @param out - where the ids go
 * @returns the ids, in cut order (a clip played twice is listed twice)
 */
export function playedClips(node, out = []) {
    if (Array.isArray(node)) for (const n of node) playedClips(n, out);
    else if (node && typeof node === "object")
        for (const [k, v] of Object.entries(node)) {
            if (k === "clip" && typeof v === "string") out.push(v);
            else if (k !== "montage") playedClips(v, out);
        }
    return out;
}

// how a clip's filmed part opens files, by the first rule
function openProblems(clip) {
    const run = clip.run.toString();
    const out = HIDDEN.filter(([re]) => re.test(run)).map(
        ([, what]) => `${clip.id} opens a file through ${what} on camera: use h.openFile`,
    );
    if (OPENS.test(run) && !("forceOnCamera" in clip))
        out.push(`${clip.id} opens data on camera: say what settles there (forceOnCamera: "<data>" or false)`);
    return out;
}

/**
 * What is wrong with a cut, by the rules above.
 * @param cut - the cut (cuts/<name>.json)
 * @param clips - every clip module (record.mjs allClips), each with its `id` and `run`
 * @returns the problems, in words (none for a good cut)
 */
export function cutProblems(cut, clips) {
    const byId = new Map(clips.map((c) => [c.id, c]));
    const out = [];
    const settles = new Map();
    for (const id of playedClips(cut)) {
        const clip = byId.get(id);
        if (!clip?.run) continue; // not recorded yet: assemble.mjs refuses a placeholder on its own
        out.push(...openProblems(clip));
        const data = clip.forceOnCamera;
        if (!data) continue;
        if (settles.has(data))
            out.push(`${id} settles ${data} on camera again (${settles.get(data)} already did): start it settled`);
        else settles.set(data, id);
    }
    return out;
}

/**
 * Runs in the page being filmed (record.mjs): from now on, every animation frame reads the graph's
 * layout through graphty-element's public API and hands each change of `session.layout.motion` to
 * `globalThis.__layoutLogged` (record.mjs exposes it, so the log outlives a page.goto in `run`), with
 * the data's topology fingerprint and the layout's id, so assemble.mjs knows which part of a take
 * shows a layout running and on what data -- measured, not declared.
 */
export function watchLayout() {
    let last;
    const step = () => {
        let now = { motion: "settled", data: null, layout: null };
        try {
            const s = globalThis.document.querySelector("graphty-element")?.session;
            if (s) now = { motion: s.layout.motion, data: s.fingerprint(), layout: s.layout.id };
        } catch {
            // no graph open yet: nothing is moving
        }
        const key = `${now.motion} ${now.data} ${now.layout}`;
        if (key !== last) globalThis.__layoutLogged({ t: Date.now(), ...now });
        last = key;
        globalThis.requestAnimationFrame(step);
    };
    step();
}

// a run on screen for less than this is not watched (the start page's empty graph "runs" for a frame
// or two as filming starts); a fixed cutoff, to lower if a real settle that short ever shows
const SEEN_MS = 250;

/**
 * The layout runs a part of a take shows on screen, each named by its data and layout.
 * @param events - the take's events (ms, after its drops, speed and ramp): its `layout` entries
 * @param start - where the part starts, s
 * @param seconds - how long it plays
 * @returns "<data fingerprint> <layout id>" for each run the part shows (a run that is still going at
 * the end of the take counts)
 */
export function shownRuns(events, start, seconds) {
    const a = start * 1000;
    const b = (start + seconds) * 1000;
    const log = events.filter((e) => e.type === "layout");
    const out = [];
    for (const [i, e] of log.entries()) {
        if (e.motion !== "running" || log[i - 1]?.motion === "running") continue; // a run, from its first entry
        // a run lasts until the motion next changes; data arriving over a few frames changes the
        // fingerprint mid-run, so a run is named by the data it settles
        let j = i + 1;
        while (log[j]?.motion === "running") j++;
        const end = log[j]?.t ?? Infinity;
        const named = log[j - 1];
        if (Math.min(end, b) - Math.max(e.t, a) >= SEEN_MS) out.push(`${named.data} ${named.layout}`);
    }
    return [...new Set(out)];
}
