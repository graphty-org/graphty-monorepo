import type { BadgeType, RichTextLabelOptions } from "./meshes/RichTextLabel";

const BADGE_STYLES: Record<Exclude<BadgeType, undefined>, Partial<RichTextLabelOptions>> = {
    notification: {
        backgroundColor: "rgba(255, 59, 48, 1)",
        textColor: "white",
        fontWeight: "bold",
        fontSize: 24,
        cornerRadius: 999,
        textAlign: "center",
        smartOverflow: true,
        animation: "pulse",
        textOutline: true,
        textOutlineWidth: 1,
        textOutlineColor: "rgba(0, 0, 0, 0.3)",
        pointer: false,
        _badgeType: "notification",
        _smartSizing: true,
        _paddingRatio: 0.8,
    },
    label: {
        fontSize: 24,
        cornerRadius: 12,
        fontWeight: "600",
        backgroundColor: "rgba(0, 122, 255, 1)",
        textColor: "white",
        textShadow: true,
        textShadowColor: "rgba(0, 0, 0, 0.3)",
        textShadowBlur: 2,
        textShadowOffsetX: 1,
        textShadowOffsetY: 1,
        _badgeType: "label",
        _paddingRatio: 0.6,
    },
    "label-success": {
        fontSize: 24,
        cornerRadius: 12,
        fontWeight: "600",
        backgroundColor: "rgba(52, 199, 89, 1)",
        textColor: "white",
        textShadow: true,
        textShadowColor: "rgba(0, 0, 0, 0.3)",
        _badgeType: "label",
        _paddingRatio: 0.6,
    },
    "label-warning": {
        fontSize: 24,
        cornerRadius: 12,
        fontWeight: "600",
        backgroundColor: "rgba(255, 204, 0, 1)",
        textColor: "black",
        textOutline: true,
        textOutlineWidth: 1,
        textOutlineColor: "rgba(255, 255, 255, 0.5)",
        _badgeType: "label",
        _paddingRatio: 0.6,
    },
    "label-danger": {
        fontSize: 24,
        cornerRadius: 12,
        fontWeight: "600",
        backgroundColor: "rgba(255, 59, 48, 1)",
        textColor: "white",
        textShadow: true,
        textShadowColor: "rgba(0, 0, 0, 0.3)",
        _badgeType: "label",
        _paddingRatio: 0.6,
    },
    count: {
        backgroundColor: "rgba(0, 122, 255, 1)",
        textColor: "white",
        fontWeight: "bold",
        fontSize: 22,
        cornerRadius: 999,
        textAlign: "center",
        smartOverflow: true,
        textOutline: true,
        textOutlineWidth: 1,
        textOutlineColor: "rgba(0, 0, 0, 0.2)",
        _badgeType: "count",
        _smartSizing: true,
        _paddingRatio: 0.7,
    },
    icon: {
        fontSize: 28,
        cornerRadius: 999,
        textAlign: "center",
        backgroundColor: "rgba(100, 100, 100, 0.8)",
        textShadow: true,
        _badgeType: "icon",
        _paddingRatio: 0.5,
    },
    progress: {
        backgroundColor: "rgba(235, 235, 235, 1)",
        textColor: "black",
        fontSize: 24,
        cornerRadius: 12,
        fontWeight: "600",
        animation: "fill",
        textOutline: true,
        textOutlineWidth: 1,
        textOutlineColor: "white",
        _badgeType: "progress",
        _paddingRatio: 0.8,
        _progressBar: true,
    },
    dot: {
        backgroundColor: "rgba(255, 59, 48, 1)",
        cornerRadius: 999,
        animation: "pulse",
        pointer: false,
        _badgeType: "dot",
        _smartSizing: true,
        _paddingRatio: 1,
        _removeText: true,
    },
};

/** The units `overflowMode: "abbreviate"` writes a count in, largest first. */
const ABBREVIATIONS: readonly (readonly [number, string])[] = [
    [1e12, "T"],
    [1e9, "B"],
    [1e6, "M"],
    [1e3, "k"],
];

export const BadgeStyleManager = {
    getBadgeStyle(badgeType: BadgeType): Partial<RichTextLabelOptions> | undefined {
        if (!badgeType) {
            return undefined;
        }

        return BADGE_STYLES[badgeType];
    },

    applyBadgeBehaviors(options: RichTextLabelOptions, userOptions: RichTextLabelOptions): void {
        const badgeType = options._badgeType;

        if (options._paddingRatio) {
            // Each side the caller left unset takes the badge's padding; a side set to 0 stays 0.
            const padding = (options.fontSize ?? 48) * options._paddingRatio;
            options.marginTop = userOptions.marginTop ?? padding;
            options.marginBottom = userOptions.marginBottom ?? padding;
            options.marginLeft = userOptions.marginLeft ?? padding;
            options.marginRight = userOptions.marginRight ?? padding;
        }

        // Every label, not only a badge: `smartOverflow` is a published label field, so a plain
        // label that asks for it is shortened too. The count and notification badges switch it on
        // by default, so they are unchanged.
        BadgeStyleManager.applySmartOverflow(options, userOptions);
        // Every label too: `icon` and `iconPosition` are published label fields, and a plain label
        // that asked for an icon drew none until it was also an icon badge.
        BadgeStyleManager.applyIconBehavior(options, userOptions);

        if (badgeType === "dot" && options._removeText) {
            options.text = "";
        }
    },

    applySmartOverflow(options: RichTextLabelOptions, userOptions: RichTextLabelOptions): void {
        if (options.smartOverflow && userOptions.text !== undefined) {
            options.text = BadgeStyleManager.overflowText(
                userOptions.text,
                options.maxNumber,
                options.overflowSuffix,
                options.overflowMode,
            );
        }
    },

    /**
     * The text a smart-overflow label draws: a whole number above `maxNumber` is
     * written in thousands, millions, billions or trillions rounded down (`1k`, `2M`) when it is 1000 or
     * more and `overflowMode` is "abbreviate" (the default), otherwise `maxNumber` followed by
     * `overflowSuffix`; any other text is returned unchanged.
     * @param text - The label's text.
     * @param maxNumber - The largest number drawn in full.
     * @param overflowSuffix - What is drawn after a capped number.
     * @param overflowMode - "abbreviate" (the default) or "cap".
     * @returns The text to draw.
     */
    overflowText(text: string, maxNumber = 999, overflowSuffix = "+", overflowMode = "abbreviate"): string {
        const num = text.trim() === "" ? Number.NaN : Number(text);
        if (!Number.isInteger(num) || num <= maxNumber) {
            return text;
        }

        if (overflowMode === "abbreviate") {
            const unit = ABBREVIATIONS.find(([size]) => Math.abs(num) >= size);
            if (unit) {
                return `${Math.trunc(num / unit[0])}${unit[1]}`;
            }
        }

        return `${maxNumber}${overflowSuffix}`;
    },

    applyIconBehavior(options: RichTextLabelOptions, userOptions: RichTextLabelOptions): void {
        if (userOptions.icon && !userOptions.text) {
            options.text = userOptions.icon;
        } else if (userOptions.icon && userOptions.text) {
            // The words already shortened by smart overflow: "999+" stays "999+" beside its icon.
            const words = options.text ?? userOptions.text;
            const iconPos = userOptions.iconPosition ?? "left";
            if (iconPos === "left") {
                options.text = `${userOptions.icon} ${words}`;
            } else {
                options.text = `${words} ${userOptions.icon}`;
            }
        }
    },
};
