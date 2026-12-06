/**
 * compact-mantine's Storybook is one library with one page per component (owner, 2026-09-26: "do we
 * have duplicate stories or components between the old compact-mantine and the new figma?";
 * 2026-10-06: "delete all the mantine components that are duplicates of figma ones so that we
 * don't get confused about which one to use").
 *
 * Swept over every story file, so a new page that breaks a rule fails here:
 * - every page sits in one of the sidebar's sections; there is no separate set of themed Mantine
 *   pages (the old "Themed Mantine" and "Compact Theme" sections);
 * - no two files give the same title, so no component has two pages;
 * - no page imports a stock Mantine component this package replaces (eslint/mantine-replacements.js),
 *   so no page teaches the duplicate.
 */

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { assert, describe, it } from "vitest";

const packageDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const storiesDir = join(packageDir, "stories");

const SECTIONS = ["Introduction/", "Foundations/", "Components/", "Patterns/"];
/** Pages outside the reader's sections, named on purpose. */
const OTHER_TITLES = new Set(["Performance"]);

const files = readdirSync(storiesDir, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.stories\.(js|jsx|ts|tsx)$/.test(file))
    .map((file) => ({
        file: relative(packageDir, join(storiesDir, file)),
        text: readFileSync(join(storiesDir, file), "utf8"),
    }));

/** The meta's title: the first `title:` in the file that is a string literal. */
function titleOf(text: string): string | undefined {
    return /^\s*title:\s*"([^"]+)",?\s*$/m.exec(text)?.[1];
}

/** The names a file imports from @mantine/core. */
function mantineImports(text: string): string[] {
    return [...text.matchAll(/import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+"@mantine\/core"/g)].flatMap((match) =>
        match[1]
            .split(",")
            .map(
                (name) =>
                    name
                        .trim()
                        .replace(/^type\s+/, "")
                        .split(/\s+as\s+/)[0],
            )
            .filter(Boolean),
    );
}

/** The stock components eslint/mantine-replacements.js lists, read from its `importNames` arrays (it is plain JS). */
const REPLACED = new Set(
    [
        ...readFileSync(join(packageDir, "eslint/mantine-replacements.js"), "utf8").matchAll(
            /importNames:\s*\[([^\]]*)\]/g,
        ),
    ].flatMap((match) => [...match[1].matchAll(/"([^"]+)"/g)].map((name) => name[1])),
);

describe("compact-mantine's stories: one home per component", () => {
    it("finds the story files", () => {
        assert.isAbove(files.length, 50);
        assert.isTrue(files.some(({ file }) => file.endsWith("components/actions/Button.stories.tsx")));
    });

    it("puts every page in a sidebar section, with no separate themed Mantine set", () => {
        const outside = files
            .map(({ file, text }) => ({ file, title: titleOf(text) ?? "(no title)" }))
            .filter(({ title }) => !OTHER_TITLES.has(title) && !SECTIONS.some((section) => title.startsWith(section)));
        assert.deepEqual(outside, []);
    });

    it("gives each component one page", () => {
        const byTitle = new Map<string, string[]>();
        for (const { file, text } of files) {
            const title = titleOf(text);
            if (title) {
                byTitle.set(title, [...(byTitle.get(title) ?? []), file]);
            }
        }
        assert.deepEqual(
            [...byTitle].filter(([, paths]) => paths.length > 1),
            [],
        );
    });

    it("teaches no stock Mantine component this package replaces", () => {
        assert.include([...REPLACED], "FileInput");
        const taught = files.flatMap(({ file, text }) =>
            mantineImports(text)
                .filter((name) => REPLACED.has(name))
                .map((name) => `${file}: ${name}`),
        );
        assert.deepEqual(taught, []);
    });
});
