/**
 * The icon-button-tooltip rule: an icon button sits in a tooltip or carries a native title, so a reader who rests
 * the pointer on it learns what it does (design/ui/input-rules.md).
 */

import { RuleTester } from "eslint";
import tseslint from "typescript-eslint";
import { describe, it } from "vitest";

import rule from "../icon-button-tooltip.js";

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({
    languageOptions: { parser: tseslint.parser, parserOptions: { ecmaFeatures: { jsx: true } } },
});

const MANTINE = 'import { ActionIcon, Menu, Tooltip } from "@mantine/core";\n';
const untipped = [{ messageId: "untipped" }];

describe("icon-button-tooltip", () => {
    tester.run("finds an icon button with no tooltip", rule, {
        valid: [
            `${MANTINE}<Tooltip label="Add"><ActionIcon aria-label="Add" /></Tooltip>;`,
            `${MANTINE}<Tooltip label="Add"><span><ActionIcon aria-label="Add" /></span></Tooltip>;`,
            `${MANTINE}import { TargetTooltip } from "@graphty/compact-mantine";\n<Menu><Menu.Target><TargetTooltip label="More"><ActionIcon aria-label="More" /></TargetTooltip></Menu.Target></Menu>;`,
            `${MANTINE}<ActionIcon title="Add" aria-label="Add" />;`,
            `${MANTINE}<ActionIcon aria-hidden tabIndex={-1} />;`,
            // Another library's ActionIcon is not this rule's.
            'import { ActionIcon } from "./mine";\n<ActionIcon />;',
        ],
        invalid: [
            { code: `${MANTINE}<ActionIcon aria-label="Add" />;`, errors: untipped },
            {
                code: `${MANTINE}<Menu><Menu.Target><ActionIcon aria-label="More" /></Menu.Target></Menu>;`,
                errors: untipped,
            },
            // In a tooltip's label, not under it: the tooltip tips something else.
            {
                code: `${MANTINE}<Tooltip label={<ActionIcon aria-label="Add" />}><span /></Tooltip>;`,
                errors: untipped,
            },
            {
                code: 'import { ActionIcon as Icon } from "@graphty/compact-mantine";\n<Icon aria-label="Add" />;',
                errors: untipped,
            },
        ],
    });
});
