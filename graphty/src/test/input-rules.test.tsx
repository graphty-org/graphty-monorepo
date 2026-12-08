import { Select, TextInput } from "@mantine/core";
import React from "react";
import { assert, describe, it } from "vitest";

import { measureSurface, openPopoverDepth, RAW_MANTINE_INPUTS } from "./input-rules";
import { render, screen } from "./test-utils";

describe("measureSurface", () => {
    it("counts two inputs on one line once and stacked inputs apart", () => {
        render(
            <div data-testid="surface" style={{ width: 240 }}>
                <div style={{ display: "flex", gap: 4 }}>
                    <input aria-label="X" defaultValue="1" style={{ width: 60, height: 20 }} />
                    <input aria-label="Y" defaultValue="2" style={{ width: 60, height: 24 }} />
                </div>
                <input aria-label="Z" defaultValue="3" style={{ display: "block", height: 20 }} />
                <button type="button">Apply</button>
            </div>,
        );
        assert.strictEqual(measureSurface(screen.getByTestId("surface")).rows, 3);
    });

    it("finds a label left of its input and accepts one above", () => {
        render(
            <div data-testid="surface">
                <div style={{ display: "flex" }}>
                    <label htmlFor="left">Left</label>
                    <input id="left" defaultValue="a" />
                </div>
                <label htmlFor="above" style={{ display: "block" }}>
                    Above
                </label>
                <input id="above" defaultValue="b" style={{ display: "block" }} />
            </div>,
        );
        const left = measureSurface(screen.getByTestId("surface")).labelsLeftOfInput;
        assert.deepStrictEqual(
            left.map((input) => input.id),
            ["left"],
        );
    });

    it("finds icon buttons with no name", () => {
        render(
            <div data-testid="surface">
                <button type="button" data-testid="bare" style={{ width: 24, height: 24 }}>
                    <svg width="12" height="12" aria-hidden="true" />
                </button>
                <button type="button" aria-label="Close" style={{ width: 24, height: 24 }}>
                    <svg width="12" height="12" aria-hidden="true" />
                </button>
                <button type="button">Open</button>
            </div>,
        );
        const unnamed = measureSurface(screen.getByTestId("surface")).unnamedIconButtons;
        assert.deepStrictEqual(unnamed, [screen.getByTestId("bare")]);
    });

    it("finds a field showing only a placeholder, but not a search box", () => {
        render(
            <div data-testid="surface">
                <input aria-label="Width" placeholder="10" />
                <input aria-label="Height" defaultValue="10" />
                <input aria-label="Find" type="search" placeholder="Find a setting" />
            </div>,
        );
        const empty = measureSurface(screen.getByTestId("surface")).emptyInputs;
        assert.deepStrictEqual(empty, [screen.getByRole("textbox", { name: "Width" })]);
    });

    it("finds a one-of group with nothing chosen", () => {
        render(
            <div data-testid="surface">
                <div role="radiogroup" aria-label="Unit">
                    <input type="radio" name="unit" aria-label="px" />
                    <input type="radio" name="unit" aria-label="%" />
                </div>
                <div role="radiogroup" aria-label="Side">
                    <input type="radio" name="side" aria-label="Left" defaultChecked />
                    <input type="radio" name="side" aria-label="Right" />
                </div>
            </div>,
        );
        const empty = measureSurface(screen.getByTestId("surface")).emptyInputs;
        assert.deepStrictEqual(empty, [screen.getByRole("radiogroup", { name: "Unit" })]);
    });

    it("names unthemed Mantine inputs and accepts themed ones", () => {
        assert.include(RAW_MANTINE_INPUTS, "ColorInput");
        assert.notInclude(RAW_MANTINE_INPUTS, "TextInput");
        render(
            <div data-testid="surface">
                {/* Raw Mantine ColorInput is lint-refused in app code, so its root class stands in for it. */}
                <div className="mantine-ColorInput-root" />
                <TextInput label="Name" defaultValue="a" />
                <Select label="Kind" data={["a", "b"]} defaultValue="a" />
            </div>,
        );
        assert.deepStrictEqual(measureSurface(screen.getByTestId("surface")).rawMantine, ["ColorInput"]);
    });
});

describe("openPopoverDepth", () => {
    it("counts open non-modal dialogs and leaves out modals and pickers", () => {
        render(
            <>
                <div role="dialog" aria-modal="true" style={{ width: 100, height: 100 }} />
                <div role="dialog" aria-modal="false" style={{ width: 100, height: 100 }} />
                <div role="dialog" aria-modal="false" style={{ width: 100, height: 100 }} />
                <div role="dialog" className="mantine-Popover-dropdown" style={{ width: 100, height: 100 }} />
                <div role="dialog" style={{ width: 100, height: 100, display: "none" }} />
            </>,
        );
        assert.strictEqual(openPopoverDepth(), 2);
    });
});
