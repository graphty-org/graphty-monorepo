/**
 * The app says "Graph", never "Scene", in what a reader sees (owner, 2026-11-18: "you mistakenly
 * renamed "graph" to "scene""). Every string literal, template piece and JSX text in the app's
 * source is searched, so a new control that says "Scene" fails here wherever it is. Comments,
 * identifiers, tests and stories are not reader text and are not searched; a lower-case "scene"
 * is graphty-element's own unit or option key, not a word shown to a reader.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";
import { assert, describe, it } from "vitest";

const SRC = fileURLToPath(new URL("../src", import.meta.url));
const SCENE = /\bScenes?\b/;

/**
 * The app's source files, tests and stories left out.
 * @returns the paths relative to src.
 */
function sources(): string[] {
    return readdirSync(SRC, { recursive: true, encoding: "utf8" })
        .map((file) => file.replaceAll("\\", "/"))
        .filter(
            (file) =>
                /\.tsx?$/.test(file) &&
                !file.endsWith(".d.ts") &&
                !file.includes("__tests__/") &&
                !/\.(test|stories)\.tsx?$/.test(file) &&
                !file.includes("/stories/"),
        );
}

/**
 * Every piece of text in a file that could reach a reader and says Scene.
 * @param file - the file, relative to src.
 * @returns "file:line: text" for each one.
 */
function sceneTexts(file: string): string[] {
    const text = readFileSync(join(SRC, file), "utf8");
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const found: string[] = [];
    const visit = (node: ts.Node): void => {
        const words =
            ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateLiteralToken(node)
                ? node.text
                : ts.isJsxText(node)
                  ? node.text
                  : undefined;
        if (words !== undefined && SCENE.test(words)) {
            const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
            found.push(`${file}:${line + 1}: ${words.trim()}`);
        }
        ts.forEachChild(node, visit);
    };
    visit(source);
    return found;
}

describe("the app says Graph, never Scene", () => {
    const files = sources();

    it("finds the Style panel's sources", () => {
        assert.include(files, "workspace/style/LabelSettings.tsx");
    });

    it("has no string or JSX text that says Scene", () => {
        assert.deepEqual(files.flatMap(sceneTexts), []);
    });
});
