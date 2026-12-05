import { Box, Group, Text } from "@mantine/core";
import type React from "react";

/**
 * A status bar state as a colored dot followed by its word in plain text, never a pill (owner,
 * 2026-11-07: "text in pills ... is not minimalistic"). Other props (a test id, a title, an
 * accessible name) go on the whole mark.
 * @param props - Component props
 * @param props.color - the dot's Mantine color, such as "green.8"
 * @param props.children - the state's word
 * @returns the mark
 */
export function StatusDot({
    color,
    children,
    ...rest
}: Readonly<{ color: string; children: React.ReactNode } & React.HTMLAttributes<HTMLSpanElement>> &
    Readonly<{ "data-testid"?: string }>): React.JSX.Element {
    return (
        <Group component="span" gap={4} wrap="nowrap" {...rest}>
            <Box component="span" aria-hidden bg={color} w={6} h={6} style={{ borderRadius: "50%", flex: "none" }} />
            <Text component="span" size="xs">
                {children}
            </Text>
        </Group>
    );
}
