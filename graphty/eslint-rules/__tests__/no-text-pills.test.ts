/**
 * The graphty app's lint reports a text pill (owner, 2026-11-07: "text in pills ... is not minimalistic or
 * polished"): Mantine's Badge or Pill drawn anywhere in the app, and an element classed as a chip, badge, pill or
 * tag. A pill that stays says why in an eslint-disable comment where it is drawn. Read through the real config.
 */

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const graphtyDir = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/**
 * Lint one source text as a file of the app, with only the restricted-syntax rule and no type information.
 * @param code - the source text.
 * @returns the restricted-syntax messages that are about pills.
 */
async function pills(code: string): Promise<string[]> {
    const [result] = await new ESLint({
        cwd: graphtyDir,
        ruleFilter: ({ ruleId }) => ruleId === "no-restricted-syntax",
        overrideConfig: { languageOptions: { parserOptions: { project: false, projectService: false } } },
    }).lintText(code, { filePath: resolve(graphtyDir, "src/workspace/LintProbe.tsx") });
    return result.messages
        .filter((message) => message.ruleId === "no-restricted-syntax" && message.message.includes("No text pills"))
        .map((message) => message.message);
}

describe("the app's text pill ban", () => {
    it("reports a Badge, a Pill and a Pill.Group, each where it is drawn", async () => {
        const code = [
            'import { Badge, Pill } from "@mantine/core";',
            "export const a = <Badge>Assistant result</Badge>;",
            "export const b = <Pill>tag</Pill>;",
            "export const c = <Pill.Group />;",
        ].join("\n");
        expect(await pills(code)).toHaveLength(3);
    });

    it("reports an element classed as a pill, and leaves a button styled as a chip alone", async () => {
        const code = [
            'import { UnstyledButton } from "@mantine/core";',
            'export const a = <span className="ws-result-chip">Assistant result</span>;',
            'export const b = <span className="badge">New</span>;',
            'export const c = <span className="x ws-tag">New</span>;',
            'export const d = <UnstyledButton className="ws-land-chip">2D</UnstyledButton>;',
            'export const e = <span className="ws-chipset-row">fine</span>;',
        ].join("\n");
        expect(await pills(code)).toHaveLength(3);
    });

    it("passes a pill whose reason is written where it is drawn", async () => {
        const code = [
            'import { Pill } from "@mantine/core";',
            "// eslint-disable-next-line no-restricted-syntax -- a note's tag: the tag itself",
            "export const a = <Pill>tag</Pill>;",
        ].join("\n");
        expect(await pills(code)).toHaveLength(0);
    });
});
