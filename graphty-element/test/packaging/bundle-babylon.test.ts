/**
 * @file The script-tag bundle (`./bundle`, dist/graphty.bundle.js) carries its own copy of Babylon.js,
 * so it re-exports that copy as `BABYLON`: a page with no installer has no other address to import
 * Babylon.js from, and a second copy from a CDN would not be the one the element draws with.
 *
 * Loads the BUILT bundle (run `npm run build` first) where a page's globals exist, in a process of
 * its own, as consumer-bundlers.test.ts does.
 */

import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

import { assert, describe, it } from "vitest";

const BUNDLE = fileURLToPath(new URL("../../dist/graphty.bundle.js", import.meta.url));

/** Import the bundle in a page and print what its `BABYLON` export holds. */
const PROBE = `
import { Window } from "happy-dom";
const page = new Window();
for (const name of Object.getOwnPropertyNames(page)) {
    if (!(name in globalThis)) globalThis[name] = page[name];
}
globalThis.window = globalThis;
const bundle = await import(process.argv[1]);
const B = bundle.BABYLON;
const engine = B === undefined ? undefined : new B.NullEngine();
const scene = engine === undefined ? undefined : new B.Scene(engine);
const box = scene === undefined ? undefined : B.MeshBuilder.CreateBox("b", {}, scene);
console.log(JSON.stringify({
    exported: B !== undefined,
    version: B?.Engine?.Version ?? null,
    meshes: scene?.meshes.length ?? null,
    boxIsMesh: box instanceof (B?.Mesh ?? Object) && box !== undefined,
    elementDefined: customElements.get("graphty-element") !== undefined,
}));
process.exit(0);
`;

describe("./bundle re-exports the Babylon.js it carries", () => {
    it("as BABYLON, the version the package depends on, usable to build a scene", () => {
        const out = execFileSync(process.execPath, ["--input-type=module", "-e", PROBE, pathToFileURL(BUNDLE).href], {
            cwd: fileURLToPath(new URL("../..", import.meta.url)),
            encoding: "utf8",
            maxBuffer: 64 * 1024 * 1024,
        });
        const line = out.trim().split("\n").at(-1) ?? "{}";
        const seen = JSON.parse(line) as Record<string, unknown>;
        const installed = (createRequire(import.meta.url)("@babylonjs/core/package.json") as { version: string })
            .version;
        assert.deepEqual(seen, {
            exported: true,
            version: installed,
            meshes: 1,
            boxIsMesh: true,
            elementDefined: true,
        });
    });
});
