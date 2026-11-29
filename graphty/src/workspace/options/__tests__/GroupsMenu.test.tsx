import { PopoutManager } from "@graphty/compact-mantine";
import React from "react";
import { assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { openPopoverDepth } from "../../../test/input-rules";
import { render, screen, waitFor, within } from "../../../test/test-utils";
import { GroupsMenu } from "../GroupsMenu";

describe("a groups menu", () => {
    it("lists its groups, marks the one set, and opens each one's pop-over from the menu", async () => {
        render(
            <PopoutManager>
                <GroupsMenu
                    groups={[
                        { id: "file", title: "File settings", set: true, body: <p>Format</p> },
                        { id: "load", title: "Load options", body: <p>Direction</p> },
                    ]}
                />
            </PopoutManager>,
        );
        await userEvent.click(page.getByRole("button", { name: "More", exact: true }));
        const file = await screen.findByRole("menuitem", { name: "File settings" });
        assert.strictEqual(file.getAttribute("aria-description"), "Set");
        assert.isNull(screen.getByRole("menuitem", { name: "Load options" }).getAttribute("aria-description"));
        await userEvent.click(page.getByRole("menuitem", { name: "Load options", exact: true }));
        const load = await screen.findByRole("dialog", { name: "Load options" });
        within(load).getByText("Direction");
        assert.strictEqual(openPopoverDepth(), 1);

        // Esc closes the group; "..." then opens the other one.
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.isNull(screen.queryByRole("dialog", { name: "Load options" }));
        });
        await userEvent.click(page.getByRole("button", { name: "More", exact: true }));
        await userEvent.click(page.getByRole("menuitem", { name: "File settings", exact: true }));
        await screen.findByRole("dialog", { name: "File settings" });
        assert.strictEqual(openPopoverDepth(), 1);
    });

    it("opens a lone group at once from its button, with no menu", async () => {
        render(
            <PopoutManager>
                <GroupsMenu
                    label="Match options"
                    groups={[{ id: "match", title: "Match options", body: <p>Case</p> }]}
                />
            </PopoutManager>,
        );
        await userEvent.click(page.getByRole("button", { name: "Match options", exact: true }));
        const panel = await screen.findByRole("dialog", { name: "Match options" });
        within(panel).getByText("Case");
        assert.isNull(screen.queryByRole("menu"));
    });
});
