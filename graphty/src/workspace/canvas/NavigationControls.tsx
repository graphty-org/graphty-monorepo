import { TooltipShortcut } from "@graphty/compact-mantine";
import type { CanvasKeyAction } from "@graphty/graphty-element";
import { CANVAS_KEY_DESCRIPTORS, type CanvasKeyDescriptor } from "@graphty/graphty-element/catalog";
import { ActionIcon, Paper, Tooltip } from "@mantine/core";
import type React from "react";

import { GLYPHS } from "../glyphs";
import { canvasKeyCap } from "../keys/keys";
import { TOOLBAR_EVENTS, useSessionEvents } from "../sessionEvents";
import { useWorkspace } from "../state/WorkspaceContext";
import { immersiveMode } from "../toolbar/commands";

/** Each action's glyph and its cell in the pad (canvas.css, `.ws-nav-controls`). */
const PAD: Readonly<Record<CanvasKeyAction, { glyph: (typeof GLYPHS)[keyof typeof GLYPHS]; area: string }>> = {
    "roll-left": { glyph: GLYPHS.rollLeft, area: "rl" },
    "turn-up": { glyph: GLYPHS.navUp, area: "up" },
    "pan-up": { glyph: GLYPHS.navUp, area: "up" },
    "roll-right": { glyph: GLYPHS.rollRight, area: "rr" },
    "turn-left": { glyph: GLYPHS.navLeft, area: "lt" },
    "pan-left": { glyph: GLYPHS.navLeft, area: "lt" },
    "turn-right": { glyph: GLYPHS.navRight, area: "rt" },
    "pan-right": { glyph: GLYPHS.navRight, area: "rt" },
    "zoom-out": { glyph: GLYPHS.zoomOut, area: "zo" },
    "turn-down": { glyph: GLYPHS.navDown, area: "dn" },
    "pan-down": { glyph: GLYPHS.navDown, area: "dn" },
    "zoom-in": { glyph: GLYPHS.zoomIn, area: "zi" },
};

/**
 * The canvas's navigation buttons, at its top right: one for every key graphty-element's camera
 * answers in the drawing's view (`CANVAS_KEY_DESCRIPTORS`): in 3D zoom, turn and roll, in 2D zoom,
 * pan and roll. A press moves the camera one step, as a tap of the key does
 * (`element.cameraStep`), and the tooltip names the key. None in VR or AR, whose camera is the
 * headset's.
 * @returns The buttons, or null
 */
export function NavigationControls(): React.JSX.Element | null {
    const { session, element } = useWorkspace();
    useSessionEvents(session, TOOLBAR_EVENTS, true);
    if (session === null || element === null || immersiveMode(session) !== null) {
        return null;
    }
    const view = session.layout.dimension;
    const entries = CANVAS_KEY_DESCRIPTORS.filter((entry) => entry.view === view);
    return (
        <Paper component="fieldset" className="ws-nav-controls" aria-label="Navigation" withBorder shadow="xs" p={2}>
            {entries.map((entry: CanvasKeyDescriptor) => {
                const { glyph: Glyph, area } = PAD[entry.action];
                const caps = entry.keys.map((key) => canvasKeyCap(key));
                return (
                    <Tooltip
                        key={entry.action}
                        label={<TooltipShortcut label={entry.plainName} shortcut={caps[0]} />}
                        position="left"
                    >
                        <ActionIcon
                            variant="subtle"
                            style={{ gridArea: area }}
                            aria-label={entry.plainName}
                            aria-keyshortcuts={entry.keys.join(" ")}
                            data-ph-capture-attribute-control={`nav.${entry.action}`}
                            onClick={() => {
                                element.cameraStep(entry.action);
                            }}
                        >
                            <Glyph size={16} aria-hidden />
                        </ActionIcon>
                    </Tooltip>
                );
            })}
        </Paper>
    );
}
