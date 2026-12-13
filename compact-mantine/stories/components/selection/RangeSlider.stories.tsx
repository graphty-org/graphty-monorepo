import { Box } from "@mantine/core";
import type { Meta, StoryObj } from "@storybook/react";

import { RangeSlider } from "../../../src";
import { expectStatesApply } from "../../helpers/assert-states";
import { BOTH_SCHEMES } from "../../helpers/schemes";
import { focusMarked, StateGrid } from "../../helpers/selection-states";

/**
 * This package's `RangeSlider`, drawn with the same small plain slider look as `Slider`: an 8px track,
 * a brand bar between the thumbs, and two 12px white thumbs. Every prop is Mantine's: see
 * [RangeSlider on mantine.dev](https://mantine.dev/core/slider/) (Slider and RangeSlider share one
 * page).
 *
 * ## Usage
 *
 * ```tsx
 * import { RangeSlider } from "@graphty/compact-mantine";
 *
 * <RangeSlider value={range} onChange={setRange} minRange={10} thumbFromLabel="Minimum" thumbToLabel="Maximum" />
 * ```
 *
 * Each thumb is a `role="slider"` with its own name (`thumbFromLabel`, `thumbToLabel`). Arrow keys
 * step the focused thumb; keyboard focus draws a 1px ring on it.
 *
 * ## Measurements
 *
 * | Part | Value |
 * |---|---|
 * | Track | 8px, fully round |
 * | Thumbs | 12 x 12, 2px white border |
 * | Mark labels | 9/14 |
 */
const meta: Meta<typeof RangeSlider> = {
    title: "Components/Selection/RangeSlider",
    // The id from before the page joined Components, so its stories keep their ids and screenshots.
    id: "themed-mantine-selection-rangeslider",
    component: RangeSlider,
    tags: ["autodocs"],
    decorators: [
        (Story) => (
            <Box w={300} p="md">
                <Story />
            </Box>
        ),
    ],
};

export default meta;
type Story = StoryObj<typeof RangeSlider>;

/** Each thumb's name (a thumb is a `role="slider"`, and every slider needs one). */
const NAMES = { thumbFromLabel: "Minimum", thumbToLabel: "Maximum" };

/** A range from 20 to 80; drag either thumb. */
export const Default: Story = {
    args: {
        defaultValue: [20, 80],
        ...NAMES,
    },
};

/** Rest, keyboard focus and disabled, light and dark side by side. Keyboard focus is on the marked thumb. */
export const States: Story = {
    parameters: BOTH_SCHEMES,
    render: () => (
        <StateGrid
            columns={220}
            cells={[
                ["rest", <RangeSlider {...NAMES} defaultValue={[20, 70]} />],
                [
                    "focus",
                    <div data-story-focus>
                        <RangeSlider {...NAMES} defaultValue={[30, 80]} />
                    </div>,
                ],
                ["disabled", <RangeSlider {...NAMES} defaultValue={[20, 70]} disabled />],
            ]}
        />
    ),
    play: async (context) => {
        await focusMarked(context);
        await expectStatesApply(context.canvasElement);
    },
};

/** Labeled marks under the track. */
export const WithMarks: Story = {
    args: {
        ...NAMES,
        defaultValue: [25, 75],
        marks: [
            { value: 0, label: "Cold" },
            { value: 50, label: "Warm" },
            { value: 100, label: "Hot" },
        ],
    },
};

/** `minRange={10}` keeps the thumbs at least 10 apart. */
export const MinRange: Story = {
    args: {
        ...NAMES,
        defaultValue: [40, 60],
        minRange: 10,
    },
};

/** `step={10}` moves each thumb in steps of 10. */
export const CustomStep: Story = {
    args: {
        ...NAMES,
        defaultValue: [20, 80],
        step: 10,
        marks: [
            { value: 0, label: "0" },
            { value: 50, label: "50" },
            { value: 100, label: "100" },
        ],
    },
};
