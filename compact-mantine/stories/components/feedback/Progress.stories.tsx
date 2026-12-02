import { Box, Progress, Stack, Text } from "@mantine/core";
import type { Meta, StoryObj } from "@storybook/react";

import { BOTH_SCHEMES } from "../../helpers/schemes";

/**
 * Mantine's `Progress`, themed as Figma's progress bar: a 4px round track with a brand fill.
 * Every prop is Mantine's: see [Progress on mantine.dev](https://mantine.dev/core/progress/).
 *
 * ## Usage
 *
 * ```tsx
 * import { Progress } from "@mantine/core";
 *
 * <Progress value={percent} aria-label="Layout progress" />
 * ```
 *
 * A `role="progressbar"` with `aria-valuenow`; name it with `aria-label`.
 *
 * ## Measurements
 *
 * | Part | Value |
 * |---|---|
 * | Track | 4px, fully round, `--cm-bg-secondary` |
 * | Fill | `--cm-bg-brand` |
 */
const meta: Meta<typeof Progress> = {
    title: "Components/Feedback/Progress",
    // The id from before the page joined Components, so its stories keep their ids and screenshots.
    id: "themed-mantine-feedback-progress",
    component: Progress,
    tags: ["autodocs"],
    args: {
        value: 65,
    },
};

export default meta;
type Story = StoryObj<typeof Progress>;

/** A bar at 65%; change `value` in Controls. */
export const Default: Story = {
    args: { "aria-label": "Progress", w: 240 },
};

/** Empty, part and full, then a caller color, light and dark side by side. */
export const States: Story = {
    parameters: BOTH_SCHEMES,
    render: () => (
        <Stack gap={12} w={240}>
            {[0, 40, 100].map((value) => (
                <Box key={value}>
                    <Text size="xs" c="dimmed">
                        {value}%
                    </Text>
                    <Progress value={value} aria-label={`${value} percent`} />
                </Box>
            ))}
            <Box>
                <Text size="xs" c="dimmed">
                    color="red"
                </Text>
                <Progress value={60} color="red" aria-label="60 percent, red" />
            </Box>
        </Stack>
    ),
};

/** Mantine's colors, `striped` and `animated`. */
export const Variants: Story = {
    render: () => (
        <Stack gap="sm">
            <Progress value={75} color="blue" aria-label="Blue" />
            <Progress value={50} color="green" aria-label="Green" />
            <Progress value={25} color="red" aria-label="Red" />
            <Progress value={100} color="teal" striped aria-label="Striped" />
            <Progress value={60} color="orange" animated aria-label="Animated" />
        </Stack>
    ),
};

/** `Progress.Root` with several `Progress.Section`s, at the default and `sm` sizes. */
export const Sections: Story = {
    render: () => (
        <Stack gap="md">
            <Box>
                <Text size="sm" mb={4}>
                    Default multi-section:
                </Text>
                <Progress.Root>
                    <Progress.Section value={35} color="blue" aria-label="Documents" />
                    <Progress.Section value={25} color="green" aria-label="Images" />
                    <Progress.Section value={15} color="orange" aria-label="Other" />
                </Progress.Root>
            </Box>
            <Box>
                <Text size="sm" mb={4}>
                    Small multi-section:
                </Text>
                <Progress.Root size="sm">
                    <Progress.Section value={35} color="blue" aria-label="Documents" />
                    <Progress.Section value={25} color="green" aria-label="Images" />
                    <Progress.Section value={15} color="orange" aria-label="Other" />
                </Progress.Root>
            </Box>
        </Stack>
    ),
};
