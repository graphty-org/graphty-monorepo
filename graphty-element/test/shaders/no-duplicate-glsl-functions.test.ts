/**
 * @file No GLSL function is written twice in the element's source. The owner (2026-09-20): "I'm
 * mostly concerned about the internal duplication -- duplicate shaders, re-implementing WebGPU
 * algorithms or helper functions". The duplicate-code check (jscpd) reads TypeScript tokens and
 * never sees GLSL inside a template string, so this test reads every source file for GLSL function
 * definitions and fails when one name and parameter list is defined in more than one file. A
 * shared helper goes in one string the other programs include (`GLSL_NOISE_3D`, `STUDIO`).
 *
 * `main` and `shade` are each program's and each preset's own entry point, so they repeat by design.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { assert, describe, it } from "vitest";

const SRC = fileURLToPath(new URL("../../src/", import.meta.url));

/** Entry points every program or preset defines for itself. */
const ENTRY_POINTS = new Set(["main", "shade"]);

/** Words in a GLSL parameter that are not its type. */
const QUALIFIERS = new Set(["in", "out", "inout", "const", "highp", "mediump", "lowp"]);

/** A GLSL function definition at the start of a line: return type, name, parameters, then `{`. */
const DEFINITION =
    /^[ \t]*(?:(?:highp|mediump|lowp)[ \t]+)?(?:float|int|uint|bool|void|[iu]?vec[234]|mat[234])[ \t]+([A-Za-z_]\w*)[ \t]*\(([^)]*)\)\s*\{/gm;

/**
 * Every TypeScript file under a directory.
 * @param dir - The directory.
 * @returns Their paths.
 */
function sources(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) {
            return sources(path);
        }
        return entry.name.endsWith(".ts") ? [path] : [];
    });
}

/**
 * A definition's parameter types, or undefined when the text is not a GLSL parameter list (a
 * TypeScript call such as `void body(IMMEDIATE)` has a bare word where GLSL has `type name`).
 * @param params - The text between the parentheses.
 * @returns The types, comma-separated.
 */
function parameterTypes(params: string): string | undefined {
    const trimmed = params.trim();
    if (trimmed === "" || trimmed === "void") {
        return "";
    }
    const types: string[] = [];
    for (const param of trimmed.split(",")) {
        const words = param
            .trim()
            .split(/\s+/)
            .filter((word) => !QUALIFIERS.has(word));
        if (words.length < 2) {
            return undefined;
        }
        types.push(words[0]);
    }
    return types.join(",");
}

/**
 * Where each GLSL function is defined.
 * @returns Files by `name(types)`.
 */
function definitions(): Map<string, Set<string>> {
    const found = new Map<string, Set<string>>();
    for (const file of sources(SRC)) {
        for (const match of readFileSync(file, "utf8").matchAll(DEFINITION)) {
            const types = parameterTypes(match[2]);
            if (types === undefined || ENTRY_POINTS.has(match[1])) {
                continue;
            }
            const key = `${match[1]}(${types})`;
            const files = found.get(key) ?? new Set<string>();
            files.add(relative(SRC, file));
            found.set(key, files);
        }
    }
    return found;
}

/** Bodies shorter than this (after whitespace is dropped) are too small to call a re-implementation. */
const MIN_BODY = 40;

/**
 * The text of a definition's body, from the `{` that ends the match to its matching `}`.
 * @param text - The file.
 * @param open - The index of the opening brace.
 * @returns The body with all whitespace removed.
 */
function bodyAt(text: string, open: number): string {
    let depth = 0;
    for (let i = open; i < text.length; i++) {
        if (text[i] === "{") {
            depth++;
        } else if (text[i] === "}") {
            depth--;
            if (depth === 0) {
                return text
                    .slice(open + 1, i)
                    .replace(/\/\/[^\n]*/g, "")
                    .replace(/\s+/g, "");
            }
        }
    }
    return "";
}

/**
 * Every GLSL body written under more than one name.
 * @returns One line per repeated body, naming each place.
 */
function repeatedBodies(): string[] {
    const byBody = new Map<string, { at: string; name: string }[]>();
    for (const file of sources(SRC)) {
        const text = readFileSync(file, "utf8");
        for (const match of text.matchAll(DEFINITION)) {
            if (parameterTypes(match[2]) === undefined || ENTRY_POINTS.has(match[1])) {
                continue;
            }
            const body = bodyAt(text, (match.index ?? 0) + match[0].length - 1);
            if (body.length < MIN_BODY) {
                continue;
            }
            const places = byBody.get(body) ?? [];
            places.push({ at: `${relative(SRC, file)} ${match[1]}`, name: match[1] });
            byBody.set(body, places);
        }
    }
    // one name with one body is an overload (GLSL has no generics: `fbm(vec2)`, `fbm(vec3)`), not a copy
    return [...byBody.values()]
        .filter((places) => new Set(places.map((place) => place.name)).size > 1)
        .map((places) =>
            places
                .map((place) => place.at)
                .sort()
                .join(" = "),
        );
}

describe("GLSL in the element's source", () => {
    it("finds the shared helpers, so the scan reads GLSL at all", () => {
        const found = definitions();
        assert.isTrue(found.has("hash13(vec3)"), "hash13 is defined somewhere");
        assert.isTrue(found.has("studioBox(vec3,vec3,vec2,float)"), "studioBox is defined somewhere");
    });

    it("defines each function in one file only", () => {
        const twice = [...definitions()]
            .filter(([, files]) => files.size > 1)
            .map(([key, files]) => `${key}: ${[...files].sort().join(", ")}`);
        assert.deepEqual(twice, [], "a GLSL function written in more than one file; include one shared string");
    });

    it("never writes the same function body twice under different names", () => {
        assert.deepEqual(repeatedBodies(), [], "a GLSL body written twice; share one helper");
    });
});
