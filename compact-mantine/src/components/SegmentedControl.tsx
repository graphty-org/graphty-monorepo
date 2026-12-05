import {
    SegmentedControl as MantineSegmentedControl,
    type SegmentedControlItem as MantineSegmentedControlItem,
    Tooltip,
    useInputWrapperContext,
} from "@mantine/core";
import React from "react";

/**
 * One option of a {@link SegmentedControl}: Mantine's option, with the words its hover tooltip shows
 * (figma-spec 5.2, "Tooltip per option"). A word option shows its word when `tooltip` is not given; an
 * option drawn as anything else (an icon, a styled span) must name itself in `tooltip`, so no option
 * goes without one.
 */
export type SegmentedControlItem = Omit<MantineSegmentedControlItem, "label"> &
    (
        | {
              /** The option's words. */
              label: string;
              /** Its hover tooltip, when its words are not enough. */
              tooltip?: React.ReactNode;
          }
        | {
              /** The option as drawn: an icon or other element. */
              label: React.ReactNode;
              /** Its hover tooltip, required for an option that is not plain words. */
              tooltip: React.ReactNode;
          }
    );

/**
 * Puts an option's label inside a hover tooltip.
 * @param item - an option, as a string or an object.
 * @returns the option for Mantine, its label inside a hover tooltip when it has words to show.
 */
function tipped(item: string | SegmentedControlItem): MantineSegmentedControlItem {
    const { tooltip, ...option } = typeof item === "string" ? { value: item, label: item } : item;
    const tip = tooltip ?? (typeof option.label === "string" ? option.label : undefined);
    if (tip === undefined) {
        return option;
    }
    return {
        ...option,
        label: (
            <Tooltip label={tip}>
                <span className="cm-sc-tip">{option.label}</span>
            </Tooltip>
        ),
    };
}

/**
 * Mantine's SegmentedControl, named by the `Input.Wrapper` around it, with a hover tooltip on every
 * option (figma-spec 5.2): a word option shows its word, and an option drawn as an icon shows its
 * `tooltip`.
 *
 * `Input.Wrapper` names its child with `<label for={id}>`, and only a control
 * that reads the wrapper's context takes that id. Mantine's SegmentedControl
 * does not, so inside a wrapper its radiogroup is announced with no name and
 * no description. This drop-in reads the wrapper's label and description ids
 * and puts them on the radiogroup as `aria-labelledby` and `aria-describedby`.
 * Either attribute passed by the caller wins. Outside a wrapper it is exactly
 * Mantine's control. A theme extension cannot do this, because a component's
 * theme defaults cannot read React context.
 *
 * Mantine's wrapper publishes a label id even when it renders no label, so a
 * wrapper with only a description or an error leaves `aria-labelledby`
 * pointing at no element. Browsers skip a missing id and fall back to any
 * `aria-label`, so give the control one in that case.
 * @param props - Mantine's SegmentedControl props, and its name
 * @param props.label - The control's name, for a `FieldRow` caption and its accessible name
 * @param props.data - The options, each with the words its hover tooltip shows
 * @returns The segmented control
 * @example
 * ```tsx
 * <Input.Wrapper label="Mode" description="How the graph is drawn">
 *     <SegmentedControl data={["2D", "3D"]} />
 * </Input.Wrapper>
 * ```
 */
export function SegmentedControl({
    label,
    data,
    ...props
}: Omit<React.ComponentProps<typeof MantineSegmentedControl>, "data"> & {
    /** The options: each a word, or an object whose `tooltip` names an option drawn as an icon. */
    data: readonly (string | SegmentedControlItem)[];
    /**
     * The control's name: its accessible name outside an `Input.Wrapper`, and the caption a
     * `FieldRow` draws for it while labels are shown, as it does for a `PanelField`.
     */
    label?: string;
}): React.JSX.Element {
    const wrapper = useInputWrapperContext();

    return (
        <MantineSegmentedControl
            aria-labelledby={wrapper?.labelId}
            aria-describedby={wrapper?.describedBy}
            {...(label === undefined || wrapper?.labelId !== undefined ? {} : { "aria-label": label })}
            {...props}
            data={data.map((item) => tipped(item))}
        />
    );
}
