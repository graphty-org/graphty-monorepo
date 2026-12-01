/**
 * The no-value-free-pills rule: a Mantine Badge or Pill is allowed only as a control (removable, pressable) or a
 * status dot; a name, a count or a label wrapped in one is refused.
 */

import { RuleTester } from "eslint";
import tseslint from "typescript-eslint";
import { describe, it } from "vitest";

import rule from "../no-value-free-pills.js";

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({
    languageOptions: { parser: tseslint.parser, parserOptions: { ecmaFeatures: { jsx: true } } },
});

const MANTINE = 'import { Badge, Chip, Pill, Text } from "@mantine/core";\n';
const valueFree = [{ messageId: "valueFree" }];

tester.run("no-value-free-pills", rule, {
    valid: [
        // Text is how a name or a value is written.
        `${MANTINE}<Text size="xs">Recommended</Text>;`,
        // A pill that is a control.
        `${MANTINE}<Pill withRemoveButton onRemove={() => undefined}>file.csv</Pill>;`,
        `${MANTINE}<Badge onClick={() => undefined}>Undo</Badge>;`,
        `${MANTINE}<Badge component="button">Open</Badge>;`,
        // A status dot.
        `${MANTINE}<Badge variant="dot" color="green">WebGPU: enabled</Badge>;`,
        // Mantine's Chip is a toggle input.
        `${MANTINE}<Chip checked>Issues</Chip>;`,
        // Props the rule cannot see.
        `${MANTINE}const p = {};\n<Badge {...p}>x</Badge>;`,
        // Another library's Badge is not governed here.
        'import { Badge } from "./Badge";\n<Badge>x</Badge>;',
        // A type import is no component.
        'import type { BadgeProps } from "@mantine/core";\nconst p: BadgeProps = {};',
    ],
    invalid: [
        { code: `${MANTINE}<Badge size="xs" variant="light">Recommended</Badge>;`, errors: valueFree },
        { code: `${MANTINE}<Badge variant="outline">{"id"}</Badge>;`, errors: valueFree },
        { code: `${MANTINE}<Pill size="xs">tag</Pill>;`, errors: valueFree },
        { code: 'import { Badge as B } from "@mantine/core";\n<B>Held</B>;', errors: valueFree },
        { code: `${MANTINE}<Badge variant={"light"}>Animated</Badge>;`, errors: valueFree },
    ],
});
