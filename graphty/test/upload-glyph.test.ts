/**
 * Every control that takes a file from this device draws a file with an arrow rising in it, never a
 * bare up arrow (owner, 2026-11-15: "the up-arrow doesn't really evoke 'upload file'"). Every
 * FileSource the app draws passes `chooseGlyph="fileUpload"`, and the workspace's `upload` glyph,
 * which the other file-taking buttons and drop cues draw, is Lucide's FileUp. A new FileSource that
 * leaves the tray-arrow default fails here. Tests and stories are fixtures and are not searched.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { FileUp } from "lucide-react";
import { assert, describe, it } from "vitest";

import { GLYPHS } from "../src/workspace/glyphs";

const SRC = fileURLToPath(new URL("../src", import.meta.url));

/**
 * The app's source files, tests and stories left out.
 * @returns the paths relative to src.
 */
function sources(): string[] {
    return readdirSync(SRC, { recursive: true, encoding: "utf8" })
        .map((file) => file.replaceAll("\\", "/"))
        .filter(
            (file) =>
                /\.tsx$/.test(file) &&
                !file.includes("__tests__/") &&
                !/\.(test|stories)\.tsx$/.test(file) &&
                !file.includes("stories/"),
        );
}

/**
 * Each `<FileSource ... />` element in the app's sources, as its file, line and props text. The
 * element ends at the first `/>` that closes a line at the opening tag's indent (or on its own line).
 * @returns one entry per element.
 */
function fileSources(): { at: string; props: string }[] {
    return sources().flatMap((file) => {
        const lines = readFileSync(join(SRC, file), "utf8").split("\n");
        return lines.flatMap((line, index) => {
            if (!/<FileSource\b/.test(line)) {
                return [];
            }
            const indent = /^\s*/.exec(line)?.[0] ?? "";
            const close = line.trimEnd().endsWith("/>")
                ? index
                : lines.findIndex((next, at) => at > index && next.trimEnd() === `${indent}/>`);
            assert.isAtLeast(close, index, `${file}:${String(index + 1)}: no end to the FileSource element`);
            return [{ at: `${file}:${String(index + 1)}`, props: lines.slice(index, close + 1).join("\n") }];
        });
    });
}

describe("upload glyph", () => {
    it("finds the app's FileSource elements", () => {
        const found = fileSources().map((each) => each.at.slice(0, each.at.indexOf(":")));
        assert.include(found, "workspace/data-page/DataPage.tsx");
        assert.include(found, "workspace/style/PicturePopover.tsx");
        assert.isAtLeast(found.length, 8);
    });

    it("draws the file-upload glyph on every FileSource in the app", () => {
        assert.deepEqual(
            fileSources()
                .filter((each) => !each.props.includes('chooseGlyph="fileUpload"'))
                .map((each) => each.at),
            [],
        );
    });

    it("draws a file with a rising arrow for the workspace's upload glyph", () => {
        assert.strictEqual(GLYPHS.upload, FileUp);
    });
});
