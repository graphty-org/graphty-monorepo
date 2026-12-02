import { InfoCircle } from "@graphty/compact-mantine";
import { Group } from "@mantine/core";
import React from "react";

/**
 * A field with its explanation behind a circled "i" beside it, never as a sentence under it (owner, 2026-09-05:
 * "consider moving some of the newbie text to information circles ... where on-hover or on-click would display
 * it"). The circle opens on hover, focus or tap, and reads the explanation as its description; it sits beside the
 * field, not in its label, so the field's name stays its own.
 * @param props - Component props
 * @param props.name - what is explained: the field's name, which names the circle "About" it
 * @param props.help - the explanation
 * @param props.children - the field
 * @returns the field and its circle
 */
export function Explained({
    name,
    help,
    children,
}: Readonly<{ name: string; help: React.ReactNode; children: React.ReactNode }>): React.JSX.Element {
    return (
        <Group gap={4} wrap="nowrap" align="flex-start">
            <div style={{ flex: "1 1 auto", minWidth: 0 }}>{children}</div>
            <InfoCircle label={name}>{help}</InfoCircle>
        </Group>
    );
}
