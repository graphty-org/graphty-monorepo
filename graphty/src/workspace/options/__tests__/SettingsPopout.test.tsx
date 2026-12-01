import { PopoutManager } from "@graphty/compact-mantine";
import React from "react";
import { assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { render, screen, waitFor } from "../../../test/test-utils";
import { SettingsPopout } from "../SettingsPopout";

describe("a settings popout", () => {
    it("opens one panel from its button, which shows it is open", async () => {
        render(
            <PopoutManager>
                <SettingsPopout label="Line settings">
                    <p>Width</p>
                </SettingsPopout>
            </PopoutManager>,
        );
        const button = screen.getByRole("button", { name: "Line settings" });
        assert.strictEqual(button.getAttribute("aria-expanded"), "false");
        await userEvent.click(page.getByRole("button", { name: "Line settings", exact: true }));
        await screen.findByRole("dialog", { name: "Line settings" });
        assert.strictEqual(button.getAttribute("aria-expanded"), "true");
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.isNull(screen.queryByRole("dialog"));
        });
    });

    it("says on its button that a setting inside is changed", () => {
        render(
            <PopoutManager>
                <SettingsPopout label="Line settings" changed>
                    <p>Width</p>
                </SettingsPopout>
            </PopoutManager>,
        );
        assert.isNotNull(screen.getByRole("button", { name: "Line settings has configured values" }));
    });

    it("opens its more settings in a second pop-over beside it, and refuses a third level", async () => {
        render(
            <PopoutManager>
                <SettingsPopout label="Line settings" more={[{ name: "Advanced", content: <p>Dash</p> }]}>
                    <p>Width</p>
                </SettingsPopout>
            </PopoutManager>,
        );
        await userEvent.click(page.getByRole("button", { name: "Line settings", exact: true }));
        const first = await screen.findByRole("dialog", { name: "Line settings" });
        await userEvent.click(page.getByRole("button", { name: "More settings" }));
        const second = await screen.findByRole("dialog", { name: "Advanced" });
        assert.isTrue(first.isConnected, "the first pop-over stays open");
        assert.isAbove(
            second.getBoundingClientRect().left,
            first.getBoundingClientRect().left,
            "it opens beside the first, not in its place",
        );
        assert.isNotNull(screen.getByText("Dash"));
    });

    it("refuses to open a settings popover from a second-level pop-over", () => {
        assert.throws(() => {
            render(
                <PopoutManager>
                    <SettingsPopout label="Outer" opened>
                        <SettingsPopout label="Middle" opened>
                            <SettingsPopout label="Inner">
                                <p>Width</p>
                            </SettingsPopout>
                        </SettingsPopout>
                    </SettingsPopout>
                </PopoutManager>,
            );
        }, /third level/);
    });
});
