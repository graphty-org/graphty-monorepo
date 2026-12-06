/**
 * Every file row says it takes a drop (owner, 2026-11-15: "our upload component doesn't make it
 * clear that it could be a drop target too"). A `FileSource` drawn as a row (`variant="row"` or
 * `"auto"`, which is a row when narrow) is an address field with an upload button; at rest only its
 * placeholder can say a file may be dropped on it, and while a file is dragged over it only its
 * `dropLabel` says what the drop does. So each one names a drop in its placeholder and gives a
 * `dropLabel`. The drop variant draws a dashed target and the button variant takes no drop, so they
 * are left out. Tests and stories are fixtures and are not searched.
 *
 * This is the sweep that catches a new row; what a reader sees is measured by real drags in
 * `src/test/file-row.ts` (`dropOnFileRow`), used by the Data page, Graph settings and location map
 * tests, which drag a file from the desktop over each row and drop it there.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { assert, describe, it } from "vitest";

const SRC = fileURLToPath(new URL("../src", import.meta.url));

/**
 * Every `<FileSource ... />` in the app's source, with the file it is in.
 * @returns "file: props" for each one.
 */
function fileSources(): { file: string; props: string }[] {
    return readdirSync(SRC, { recursive: true, encoding: "utf8" })
        .map((file) => file.replaceAll("\\", "/"))
        .filter((file) => /\.tsx$/.test(file) && !file.includes("__tests__/") && !/\.stories\.tsx$/.test(file))
        .flatMap((file) =>
            [...readFileSync(join(SRC, file), "utf8").matchAll(/<FileSource\b([\s\S]*?)\/>/g)].map((match) => ({
                file,
                props: match[1],
            })),
        );
}

describe("file rows say they take a drop", () => {
    const all = fileSources();
    // No variant is "auto", which is a row when narrow.
    const rows = all.filter(({ props }) => !/variant="(drop|button)"/.test(props));

    it("finds the app's file rows", () => {
        // Four rows: the background image and the node picture moved to compact-mantine's ImagePicker,
        // whose own drop target says "Or drop a picture here".
        assert.isAtLeast(rows.length, 4);
    });

    it("names a drop in each row's placeholder, and says what a drop does while one is dragged over it", () => {
        const silent = rows
            .filter(({ props }) => {
                const placeholder = /placeholder=(\{[^\n]*\}|"[^"]*")/.exec(props)?.[1] ?? "";
                return !/drop/i.test(placeholder) || !/\b(dropLabel|dropping)=/.test(props);
            })
            .map(({ file, props }) => `${file}: ${props.replaceAll(/\s+/g, " ").slice(0, 120)}`);
        assert.deepEqual(silent, []);
    });
});
