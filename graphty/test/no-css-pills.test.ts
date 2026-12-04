/**
 * No pill drawn with CSS that adds no value (owner, 2026-11-17: "you are using pills too much in
 * ways that don't add any value"). The lint rule graphty/no-value-free-pills keeps Mantine's Badge
 * and Pill to controls and status dots; this keeps a class from drawing the same pill by hand: a
 * rule that rounds a small piece of text and gives it an edge or a fill. Each one the app keeps is
 * listed below with why it is not a pill around a name or a value.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { assert, describe, it } from "vitest";

const SRC = fileURLToPath(new URL("../src", import.meta.url));

/** The pill-shaped rules the app keeps, by selector, and why each is not a value-free pill. */
const KEPT: Readonly<Record<string, string>> = {
    ".sel-setting-chip": "a control: opens the setting, and its x resets it",
    ".ws-export-text": "a box of exported text, several lines",
    ".ws-land-said": "the start page graph's caption, a sentence",
    ".ws-land-foot code": "inline code",
    ".ws-land-net-badge": "a source's logo tile inside its button, hidden from screen readers",
    "body[data-picking-node] .ws-canvas[data-sel-preview] .ws-canvas-surface::after":
        "an outline over the canvas, no text",
};

/**
 * The selectors of the rules in a stylesheet that draw a pill: rounded corners (not a circle), an
 * edge or a fill, and small text.
 * @param css - the stylesheet.
 * @returns the selectors.
 */
function pillRules(css: string): string[] {
    const found: string[] = [];
    for (const [, selector, body] of css.replaceAll(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const radius = /border-radius:\s*([^;]+)/.exec(body)?.[1].trim();
        if (radius === undefined || /^0(px)?$/.test(radius) || radius.includes("50%")) {
            continue;
        }
        const edged =
            /border(-[a-z]+)?:\s*[^;]*\bsolid\b/.test(body) ||
            /box-shadow:\s*inset/.test(body) ||
            /background(-color)?:\s*(?!none|transparent)/.test(body);
        const size = /font(-size)?:\s*[^;]*?(\d+(\.\d+)?)px/.exec(body);
        const small =
            (size !== null && Number(size[2]) <= 12.5) ||
            /font-size:\s*var\(--mantine-font-size-xs\)/.test(body) ||
            /line-height:\s*1\dpx/.test(body);
        if (edged && small) {
            found.push(selector.trim().replaceAll(/\s+/g, " "));
        }
    }
    return found;
}

/**
 * Every pill-shaped rule in the app's stylesheets.
 * @returns "file: selector" for each.
 */
function appPills(): { file: string; selector: string }[] {
    return readdirSync(SRC, { recursive: true, encoding: "utf8" })
        .filter((file) => file.endsWith(".css"))
        .flatMap((file) =>
            pillRules(readFileSync(join(SRC, file), "utf8")).map((selector) => ({
                file: file.replaceAll("\\", "/"),
                selector,
            })),
        );
}

describe("no pill drawn with CSS that adds no value", () => {
    it("finds a hand-drawn pill around a word", () => {
        assert.deepEqual(
            pillRules(".tag { padding: 1px 8px; border: 1px solid red; border-radius: 999px; font-size: 11.5px; }"),
            [".tag"],
        );
        assert.deepEqual(pillRules(".c { border-radius: 4px; box-shadow: inset 0 0 0 1px red; line-height: 18px; }"), [
            ".c",
        ]);
        assert.deepEqual(pillRules(".dot { border-radius: 50%; background: red; font-size: 10px; }"), []);
        assert.deepEqual(pillRules(".word { color: gray; font-size: 11px; }"), []);
    });

    it("draws no pill in the app's stylesheets but the ones kept for a reason", () => {
        const pills = appPills().filter((pill) => !(pill.selector in KEPT));
        assert.deepEqual(
            pills,
            [],
            "write a name, a count or a label as text: a pill is only for a control (or list it in KEPT with why)",
        );
    });

    it("keeps no reason for a rule that is gone", () => {
        const seen = new Set(appPills().map((pill) => pill.selector));
        assert.deepEqual(
            Object.keys(KEPT).filter((selector) => !seen.has(selector)),
            [],
        );
    });
});
