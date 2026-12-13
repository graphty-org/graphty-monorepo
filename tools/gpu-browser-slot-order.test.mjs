// Tests that the machine's GPU slot (tools/test-slots.mjs --gpu) and its browser slots (tools/with-browser.sh)
// cannot deadlock when two callers nest them in opposite orders (#11579): one holds the only browser slot and waits
// for the GPU slot inside it, while the GPU slot's holder asks for a browser slot.
//
//   node --test tools/gpu-browser-slot-order.test.mjs
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SLOTS = join(ROOT, "tools/test-slots.mjs");
const BROWSER = join(ROOT, "tools/with-browser.sh");
const TMP = mkdtempSync(join(tmpdir(), "gpu-browser-order-"));
after(() => rmSync(TMP, { recursive: true, force: true }));

const env = {
    ...process.env,
    GITHUB_ACTIONS: "",
    GRAPHTY_TEST_SLOTS: "2",
    GRAPHTY_TEST_SLOTS_DIR: join(TMP, "test"),
    GRAPHTY_GPU_SLOTS_DIR: join(TMP, "gpu"),
    BROWSER_SLOT_DIR: join(TMP, "browser"),
    BROWSER_SLOTS: "1",
    BROWSER_SLOT_POLL: "0.1",
    BROWSER_SLOT_PRIORITY: "",
    PIPELINE_WAIT_LOG: join(TMP, "waits.jsonl"),
};
for (const k of ["GRAPHTY_TEST_SLOT_HELD", "GRAPHTY_GPU_SLOT_HELD", "BROWSER_SLOT", "BROWSER_SLOT_FILE"]) delete env[k];

const exited = async (child) => (await once(child, "exit"))[0];

describe("GPU slot and browser slots", () => {
    it("do not deadlock when one caller nests GPU in browser and another browser in GPU", async () => {
        const gpuHeld = join(TMP, "gpu-held");
        const slotHeld = join(TMP, "slot-held");
        spawnSync("mkfifo", [gpuHeld, slotHeld]);
        // GPU first: holds the GPU slot, then (once the other caller holds the one browser slot) asks for a browser.
        const gpuFirst = spawn(
            process.execPath,
            [SLOTS, "--gpu", "bash", "-c", `echo > ${gpuHeld}; read < ${slotHeld}; exec ${BROWSER} true`],
            { env, stdio: "inherit" },
        );
        await readFile(gpuHeld);
        // Browser first: holds the browser slot, then waits for the GPU slot inside it, as the acceptance runner
        // does when it is itself started under tools/with-browser.sh.
        const browserFirst = spawn(
            BROWSER,
            ["bash", "-c", `echo > ${slotHeld}; exec ${process.execPath} ${SLOTS} --gpu true`],
            { env, stdio: "inherit" },
        );
        assert.deepEqual(await Promise.all([exited(gpuFirst), exited(browserFirst)]), [0, 0]);
    });
});
