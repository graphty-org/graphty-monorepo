/**
 * Copies the decoders' WebAssembly and their loaders into dist/wasm/ after tsc: Google's glTF
 * build of the Draco decoder from three.js (a devDependency), the KTX2 transcoders from the
 * ktx2decoder package of Babylon.js, and the OpenUSD importer Babylon.js publishes for its USD
 * loader. src/decoders/ finds them there with `new URL("../wasm/<file>", import.meta.url)`.
 * licenses/ names where each comes from and carries its license.
 *
 * The OpenUSD importer is on no npm package, so its four files are kept in this repository, in
 * vendor/openusd-importer-5.zip, and checked against the SHA-256 Babylon.js records for each. The
 * build reads nothing from the network: it once downloaded them, and a failed download failed the
 * build (issue #12065).
 */

import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { unzipSync } from "fflate";

// The packages' own folders: neither exports the files below, so they are read from disk.
const modules = fileURLToPath(new URL("../node_modules/", import.meta.url));
const out = fileURLToPath(new URL("../dist/wasm/", import.meta.url));
const draco = join(modules, "three/examples/jsm/libs/draco/gltf");
const ktx2 = join(modules, "@babylonjs/ktx2decoder/wasm");
const usdZip = fileURLToPath(new URL("../vendor/openusd-importer-5.zip", import.meta.url));

/**
 * Each file of protocol 5 of the importer and its SHA-256, as Babylon.js's README lists them
 * (Babylon.js commit 5560048894661a00bdd43c63de278979c72a3ace,
 * packages/tools/babylonServer/public/babylonUsdImporter/5/).
 */
const USD_FILES = {
    "babylon-usd-importer.worker.js": "caaf962049c25a16ed15745508d1dd547580e36edf36f7a9ebc0f27759de2dc5",
    "babylon-usd-importer.js": "ccd71ba966d27b1b08aa540915cb983ece00262b440f519d94c2505e2b88c120",
    "babylon-usd-importer.wasm": "72f0d5a1ce2476566b9455dc16f19738d6b4c03776e2e103027e0c7a096d98d2",
    "babylon-usd-importer.data": "ededef6a1ecbc5aa112ffa0f4e2713a13bca316ae005b3d95b91fd8dad240225",
};

const FILES = [
    [draco, "draco_decoder.wasm"],
    [draco, "draco_wasm_wrapper.js"],
    [ktx2, "msc_basis_transcoder.js"],
    [ktx2, "msc_basis_transcoder.wasm"],
    [ktx2, "uastc_astc.wasm"],
    [ktx2, "uastc_bc7.wasm"],
    [ktx2, "uastc_r8_unorm.wasm"],
    [ktx2, "uastc_rg8_unorm.wasm"],
    [ktx2, "uastc_rgba8_srgb_v2.wasm"],
    [ktx2, "uastc_rgba8_unorm_v2.wasm"],
    [ktx2, "zstddec.wasm"],
];

mkdirSync(out, { recursive: true });
for (const [dir, name] of FILES) {
    copyFileSync(join(dir, name), join(out, name));
}

const usd = unzipSync(readFileSync(usdZip));
for (const [name, hash] of Object.entries(USD_FILES)) {
    const bytes = usd[name];
    if (!bytes || createHash("sha256").update(bytes).digest("hex") !== hash) {
        throw new Error(`copy-decoders: ${name} in ${usdZip} is missing or does not match its recorded SHA-256`);
    }
    writeFileSync(join(out, name), bytes);
}
