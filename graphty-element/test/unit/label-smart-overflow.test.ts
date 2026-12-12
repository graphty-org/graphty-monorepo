import { assert, describe, it } from "vitest";

import { BadgeStyleManager } from "../../src/BadgeStyleManager";
import type { RichTextLabelOptions } from "../../src/meshes/RichTextLabel";

/** Run a label's options through the behavior pass every label goes through. */
function shortened(userOptions: RichTextLabelOptions): string | undefined {
    const options = { ...userOptions };
    BadgeStyleManager.applyBadgeBehaviors(options, userOptions);
    return options.text;
}

describe("smartOverflow", () => {
    // `LabelStyle.smartOverflow` is a published label field, documented as drawing a number over
    // `maxNumber` as `99+`. It used to take effect only on a count or notification badge.
    it("shortens a plain label that asks for it", () => {
        assert.strictEqual(shortened({ text: "150", smartOverflow: true, maxNumber: 99 }), "99+");
        assert.strictEqual(shortened({ text: "1500", smartOverflow: true, maxNumber: 99 }), "1k");
        assert.strictEqual(shortened({ text: "1000000", smartOverflow: true, maxNumber: 99 }), "1M");
        assert.strictEqual(
            shortened({ text: "150", smartOverflow: true, maxNumber: 99, overflowSuffix: "++" }),
            "99++",
        );
    });

    it("leaves a plain label alone when it does not ask, or is under the cap", () => {
        assert.strictEqual(shortened({ text: "150", maxNumber: 99 }), "150");
        assert.strictEqual(shortened({ text: "42", smartOverflow: true, maxNumber: 99 }), "42");
    });

    it("still shortens a count badge", () => {
        assert.strictEqual(
            shortened({
                text: "150",
                badge: "count",
                _badgeType: "count",
                smartOverflow: true,
                maxNumber: 99,
            }),
            "99+",
        );
    });

    it("with overflowMode cap, caps every count above maxNumber with the suffix, however large", () => {
        const capped = (options: RichTextLabelOptions): string | undefined =>
            shortened({ smartOverflow: true, overflowMode: "cap", ...options });

        assert.strictEqual(capped({ text: "1500" }), "999+");
        assert.strictEqual(capped({ text: "1000000", maxNumber: 99 }), "99+");
        assert.strictEqual(capped({ text: "1500", maxNumber: 9999 }), "1500");
        assert.strictEqual(capped({ text: "25000", maxNumber: 9999, overflowSuffix: " more" }), "9999 more");
    });

    it("abbreviates a count of 1000 or more by default", () => {
        // The owner asked why 1500 did not turn into 1k in Styles/Label SmartOverflow; smart
        // overflow on its own must draw 1k, not 999+.
        assert.strictEqual(shortened({ text: "1500", smartOverflow: true }), "1k");

        const abbreviated = (text: string, maxNumber?: number): string | undefined =>
            shortened({ text, smartOverflow: true, overflowMode: "abbreviate", maxNumber });

        assert.strictEqual(abbreviated("1500"), "1k");
        assert.strictEqual(abbreviated("999"), "999");
        assert.strictEqual(abbreviated("25000"), "25k");
        assert.strictEqual(abbreviated("2500000"), "2M");
        assert.strictEqual(abbreviated("3000000000"), "3B");
        assert.strictEqual(abbreviated("4000000000000"), "4T");
        // Under 1000 there is nothing to abbreviate, so the count is capped as "cap" does.
        assert.strictEqual(abbreviated("150", 99), "99+");
        assert.strictEqual(abbreviated("1500", 9999), "1500");
        assert.strictEqual(abbreviated("12abc", 9), "12abc");
    });

    it("reads the text as one number and leaves anything but a whole number alone", () => {
        assert.strictEqual(shortened({ text: "1e5", smartOverflow: true, maxNumber: 99 }), "100k");
        assert.strictEqual(shortened({ text: "150.5", smartOverflow: true, maxNumber: 99 }), "150.5");
        assert.strictEqual(shortened({ text: "", smartOverflow: true, maxNumber: 99 }), "");
        assert.strictEqual(shortened({ text: "12abc", smartOverflow: true, maxNumber: 9 }), "12abc");
    });
});

describe("badge margins", () => {
    function margins(userOptions: RichTextLabelOptions): number[] {
        const options: RichTextLabelOptions = { fontSize: 10, _paddingRatio: 0.5, ...userOptions };
        BadgeStyleManager.applyBadgeBehaviors(options, userOptions);
        return [options.marginTop, options.marginRight, options.marginBottom, options.marginLeft].map(Number);
    }

    it("gives every unset side the badge padding", () => {
        assert.deepEqual(margins({}), [5, 5, 5, 5]);
    });

    it("keeps a side the caller set, including 0", () => {
        assert.deepEqual(margins({ marginTop: 0 }), [0, 5, 5, 5]);
        assert.deepEqual(margins({ marginLeft: 2, marginBottom: 0 }), [5, 5, 0, 2]);
    });

    it("keeps the shortened words beside an icon", () => {
        assert.strictEqual(shortened({ text: "1500", smartOverflow: true, overflowMode: "cap", icon: "*" }), "* 999+");
        assert.strictEqual(
            shortened({ text: "1500", smartOverflow: true, overflowMode: "cap", icon: "*", iconPosition: "right" }),
            "999+ *",
        );
    });
});
