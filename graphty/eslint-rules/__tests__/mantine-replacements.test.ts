/**
 * The stock Mantine components compact-mantine replaces fail lint in the graphty app and in
 * compact-mantine, through the real configs (compact-mantine/eslint/mantine-replacements.js).
 *
 * Every story folder of compact-mantine fails the replaced components too: a story page teaches
 * what it imports, so a page that shows the stock Mantine one beside compact-mantine's own gives
 * a reader two homes for one component (owner, 2026-10-06: "delete all the mantine components that
 * are duplicates of figma ones so that we don't get confused about which one to use").
 *
 * Each probe is a story path that does not exist: stories are linted without type information,
 * so the configs lint the text without a TypeScript program.
 */

import { readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

import { MANTINE_REPLACEMENTS } from "../../../compact-mantine/eslint/mantine-replacements.js";

const graphtyDir = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const repoDir = resolve(graphtyDir, "..");

const MESSAGE = "Use CompactColorInput from @graphty/compact-mantine.";

/**
 * Lint one source text as a file of a package, with that package's own config.
 * @param cwd - The directory whose eslint.config.js applies.
 * @param file - The probe's path, relative to `cwd`.
 * @param code - The source text.
 * @returns The messages of the no-restricted-imports rule.
 */
async function restrictedImports(cwd: string, file: string, code: string): Promise<string[]> {
    const [result] = await new ESLint({ cwd }).lintText(code, { filePath: resolve(cwd, file) });
    return result.messages
        .filter((message) => message.ruleId === "@typescript-eslint/no-restricted-imports")
        .map((message) => message.message);
}

const PACKAGES = [
    ["the graphty app", graphtyDir, "src/stories/LintProbe.stories.tsx"],
    ["compact-mantine", repoDir, "compact-mantine/stories/LintProbe.stories.tsx"],
] as const;

describe.each(PACKAGES)("Mantine replacements in %s", (_name, cwd, file) => {
    it.each(["ColorInput", "ColorPicker"])("fails an import of %s from @mantine/core", async (component) => {
        const messages = await restrictedImports(cwd, file, `import { ${component} } from "@mantine/core";\n`);

        expect(messages).toHaveLength(1);
        expect(messages[0]).toContain(MESSAGE);
    });

    it("allows the rest of @mantine/core", async () => {
        const messages = await restrictedImports(cwd, file, 'import { TextInput } from "@mantine/core";\n');

        expect(messages).toEqual([]);
    });
});

/**
 * Every folder under compact-mantine/stories, the folder itself included.
 * @returns the folders, relative to the repository.
 */
function storyFolders(): string[] {
    const stories = "compact-mantine/stories";
    const nested = readdirSync(resolve(repoDir, stories), { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => join(entry.parentPath, entry.name).slice(repoDir.length + 1));
    return [stories, ...nested];
}

describe("compact-mantine's stories teach only its own components", () => {
    const folders = storyFolders();

    it("finds the story folders", () => {
        expect(folders).toContain("compact-mantine/stories/components/navigation");
        expect(folders).toContain("compact-mantine/stories/components/selection");
    });

    it.each(folders)("fails a stock replaced component in %s", async (folder) => {
        const imports = MANTINE_REPLACEMENTS.flatMap((entry) => entry.importNames);
        expect(imports).toContain("FileInput");
        const failed = await Promise.all(
            imports.map(async (component) => {
                const messages = await restrictedImports(
                    repoDir,
                    `${folder}/LintProbe.stories.tsx`,
                    `import { ${component} } from "@mantine/core";\n`,
                );
                return messages.length === 1 ? undefined : component;
            }),
        );

        expect(failed.filter(Boolean)).toEqual([]);
    });
});
