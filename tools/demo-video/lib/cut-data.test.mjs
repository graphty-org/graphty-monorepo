// What data the main demo video shows: node --test tools/demo-video/lib/cut-data.test.mjs
// The owner asked (2026-11-20) for real use cases, from bioinformatics and fraud; later (2026-11-26) for the
// use cases to sit in the examples, not front and center. So the chapters stay about features, and these
// tests pin that the clips under them still open the use-case data, so a re-cut cannot quietly drop it.
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { pathToFileURL } from "node:url";

// a clip's setup may write what it keeps (ch9 saves its video) under OUT: keep that in this test's own
// folder, never the main checkout's shared tmp/demo-video (env.mjs reads DEMO_VIDEO_OUT when it loads)
const out = mkdtempSync(join(tmpdir(), "demo-cut-data-"));
process.env.DEMO_VIDEO_OUT = out;
after(() => rmSync(out, { recursive: true, force: true }));

const ROOT = join(import.meta.dirname, "..");
const main = JSON.parse(readFileSync(join(ROOT, "cuts/main-chapters.json"), "utf8"));
const named = [...new Set([...JSON.stringify(main).matchAll(/"clip":"([^"]+)"/g)].map((m) => m[1]))];

/** Every clip id defined under clips/, to its source file. */
const sources = new Map();
for (const d of readdirSync(join(ROOT, "clips"), { withFileTypes: true }).filter((e) => e.isDirectory()))
    for (const f of readdirSync(join(ROOT, "clips", d.name)).filter((n) => n.endsWith(".mjs"))) {
        const id = readFileSync(join(ROOT, "clips", d.name, f), "utf8").match(/\bid: "([^"]+)"/)?.[1];
        if (id) sources.set(id, join(ROOT, "clips", d.name, f));
    }

/**
 * A stand-in for the recorder's hand and page that answers every call and records it.
 * @param log - receives [path, ...string args] for every call
 * @returns the stand-in
 */
function recorder(log) {
    const text = (a) => (typeof a === "string" ? a : a instanceof RegExp ? String(a) : typeof a);
    // getByRole("button", { name }): keep the name, which is what says which sample a button opens
    const arg = (a) => (a && typeof a === "object" && !(a instanceof RegExp) && "name" in a ? text(a.name) : text(a));
    const make = (path) =>
        new Proxy(function stub() {}, {
            get(_, k) {
                if (k === Symbol.toPrimitive) return () => 0;
                if (k === Symbol.iterator) return function* none() {};
                if (k === "then" || typeof k === "symbol") return undefined;
                return make(`${path}.${k}`);
            },
            apply(_, __, args) {
                // a polling loop never sees its condition met here: stop it once the setup is long past
                if (log.length > 3000) throw new Error("stand-in: loop");
                log.push([path, ...args.map(arg)]);
                return make(`${path}()`);
            },
        });
    return make("h");
}

/**
 * Runs a clip's own setup and run against the stand-in and returns what it opened: the files it handed
 * the Open dialog and the names of the buttons it pressed.
 * @param id - the clip id
 * @returns the files it opened and the button names it pressed
 */
async function opened(id) {
    const clip = (await import(pathToFileURL(sources.get(id)).href)).default;
    const log = [];
    const h = recorder(log);
    try {
        await clip.setup?.(h);
        await clip.run?.(h);
    } catch {
        // the stand-in has no real page: a clip that reads one back stops here, after opening its data
    }
    return {
        files: log.filter((l) => l[0] === "h.file").map((l) => l[1]),
        buttons: log.filter((l) => /\.getByRole$/.test(l[0]) && l[1] === "button").map((l) => l[2]),
    };
}

test("every clip the main video names has a clip that records it", () => {
    assert.deepEqual(
        named.filter((id) => !sources.has(id)),
        [],
    );
});

test("the main video shows the bioinformatics and fraud use cases in its examples", async () => {
    const bio = [];
    const fraud = [];
    for (const id of named.filter((i) => sources.has(i))) {
        const { files, buttons } = await opened(id);
        // Open Targets' Alzheimer's targets with STRING links, or the BioPlex sample: real biology data
        if (files.some((f) => /alzheimer-network\./.test(f)) || buttons.some((b) => /BioPlex/.test(b))) bio.push(id);
        if (files.some((f) => /fraud-network\./.test(f))) fraud.push(id);
    }
    // the BioPlex clip opens its data through a sample button, not a file: it must count too
    if (named.includes("bioplex-open")) assert.ok(bio.includes("bioplex-open"), `BioPlex not seen: ${bio.join(", ")}`);
    assert.ok(bio.length >= 3, `bioinformatics clips in the main cut: ${bio.join(", ") || "none"}`);
    assert.ok(fraud.length >= 3, `fraud clips in the main cut: ${fraud.join(", ") || "none"}`);
});
