import { SegmentedControl, type SegmentedControlItem } from "@graphty/compact-mantine";
import { Input } from "@mantine/core";
import React from "react";

/** One option of a {@link LabeledChoice}: its words, or a drawing with the words of its tooltip. */
export type ChoiceOption = SegmentedControlItem;

/**
 * A one-of choice under six options, as grouped buttons with its name the small label above
 * (design/ui/input-rules.md): the label names the radio group.
 * @param props - Component props
 * @param props.label - The name
 * @param props.value - The option chosen
 * @param props.data - The options
 * @param props.onChange - Takes another
 * @param props.size - The control's size
 * @param props.fullWidth - Whether the buttons fill the width
 * @returns The control
 */
export function LabeledChoice({
    label,
    value,
    data,
    onChange,
    size = "sm",
    fullWidth = false,
}: Readonly<{
    label: string;
    value: string;
    data: readonly ChoiceOption[];
    onChange: (value: string) => void;
    size?: "xs" | "sm";
    fullWidth?: boolean;
}>): React.JSX.Element {
    return (
        <Input.Wrapper label={label} size={size} labelElement="div">
            <SegmentedControl size={size} fullWidth={fullWidth} value={value} data={[...data]} onChange={onChange} />
        </Input.Wrapper>
    );
}
