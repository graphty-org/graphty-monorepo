/**
 * Style panel v2's one row shape (design/ui/style-panel-v2/design.md, section 2.4): `[<> name] [main] [...]
 * [-]`. A family thing's row starts with its Switch to glyph (`MemberMenu`); "..." opens the row's own
 * settings; the minus takes the whole thing off. Every thing row is drawn through these; label and shader
 * rows share only `RowSettings`, the one "..." of a row.
 */

import React, { useContext } from "react";

import { GLYPHS } from "../../glyphs";
import { SettingsPopout } from "../../options/SettingsPopout";
import { DraftScope, RowScope } from "../draftScope";

/**
 * A row's "..." opening its own settings beside the panel: the only settings button a v2 row has.
 * @param props - Component props
 * @param props.label - its accessible name and tooltip ("Node fill settings")
 * @param props.title - the panel's heading
 * @param props.tip - its tooltip, when it says more than its name
 * @param props.changed - whether a setting inside is set
 * @param props.opened - whether the panel is open, when the row drives it
 * @param props.onOpenChange - told when it opens or closes
 * @param props.children - the settings
 * @returns The button and its panel
 */
export function RowSettings({
    label,
    title,
    tip,
    changed,
    opened,
    onOpenChange,
    children,
}: Readonly<{
    label: string;
    title: string;
    tip?: string;
    changed?: boolean;
    opened?: boolean;
    onOpenChange?: (open: boolean) => void;
    children: React.ReactNode;
}>): React.JSX.Element {
    // The panel's lines repeat the row's own (its main value's line), so what they keep in the workspace store is
    // kept apart from the row's.
    const row = useContext(DraftScope);
    const scope = `${row}>${title}`;
    return (
        <SettingsPopout
            label={label}
            title={title}
            tip={tip}
            changed={changed}
            opened={opened}
            onOpenChange={onOpenChange}
            icon={<GLYPHS.more size={14} aria-hidden />}
        >
            <RowScope.Provider value={row}>
                <DraftScope.Provider value={scope}>{children}</DraftScope.Provider>
            </RowScope.Provider>
        </SettingsPopout>
    );
}
