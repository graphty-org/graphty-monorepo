/**
 * Settings' AI provider page on the REAL graphty-element, by real clicks and keys: Done keeps a
 * typed key as Save does, a bad key keeps the page open and takes focus, Esc cancels, Forget key
 * shows only with a key saved, and Tab reaches the field's eye.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { MockLlmProvider } from "@graphty/graphty-element/ai";
import { afterEach, assert, beforeEach, describe, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { measureSurface } from "../../../test/input-rules";
import { cleanup, render, screen, waitFor, within } from "../../../test/test-utils";
import { readAssistantChoice, writeAssistantChoice } from "../../assistant-door/provider";
import { createWorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";
import { scriptEnable } from "./script-enable";

const KEY = "AIza-a-key-of-the-right-shape";

/**
 * The workspace with Settings open on the AI provider page.
 * @returns the dialog.
 */
async function openKeyPage(): Promise<HTMLElement> {
    render(<Workspace store={createWorkspaceStore({ project: { name: "Keys", id: 1 } })} />);
    await userEvent.click(page.getByRole("button", { name: "Assistant", exact: true }));
    await userEvent.click(page.getByRole("button", { name: "AI provider...", exact: true }));
    const dialog = await screen.findByRole("dialog", { name: "Settings" });
    await within(dialog).findByLabelText("API key");
    return dialog;
}

describe("the AI provider page", () => {
    beforeEach(async () => {
        await page.viewport(1440, 900);
        localStorage.clear();
        sessionStorage.clear();
        scriptEnable((config) => ({ ...config, providerInstance: new MockLlmProvider() }));
    });

    afterEach(() => {
        cleanup();
        vi.restoreAllMocks();
        writeAssistantChoice(null);
    });

    it("starts OpenAI at GPT-5.4 mini, and still offers GPT-4o", async () => {
        const dialog = await openKeyPage();
        await userEvent.click(page.elementLocator(dialog).getByRole("tab", { name: "OpenAI", exact: true }));
        const model = within(dialog).getByRole("combobox", { name: "Model" });
        await waitFor(() => {
            assert.strictEqual((model as HTMLInputElement).value, "GPT-5.4 mini");
        });
        // Effort's one home is the composer's options.
        assert.isNull(within(dialog).queryByText("Effort"));
        await userEvent.click(page.elementLocator(dialog).getByRole("combobox", { name: "Model", exact: true }));
        await screen.findByRole("option", { name: "GPT-4o" });
    });

    it("starts Anthropic at Claude Haiku 5.5, and still offers Claude Haiku 4.5", async () => {
        const dialog = await openKeyPage();
        await userEvent.click(page.elementLocator(dialog).getByRole("tab", { name: "Anthropic", exact: true }));
        const model = within(dialog).getByRole("combobox", { name: "Model" });
        await waitFor(() => {
            assert.strictEqual((model as HTMLInputElement).value, "Claude Haiku 5.5");
        });
        await userEvent.click(page.elementLocator(dialog).getByRole("combobox", { name: "Model", exact: true }));
        await screen.findByRole("option", { name: "Claude Haiku 4.5" });
    });

    it("keeps a typed key on Done, and the panel is ready", async () => {
        const dialog = await openKeyPage();
        await userEvent.click(page.elementLocator(dialog).getByLabelText("API key", { exact: true }));
        await userEvent.keyboard(KEY);
        await userEvent.click(page.elementLocator(dialog).getByRole("button", { name: "Done", exact: true }));
        await screen.findByRole("textbox", { name: "Message the assistant" });
        // Done saves the effort the page showed: the model's lowest, with none picked.
        assert.deepEqual(readAssistantChoice(), {
            provider: "google",
            model: "gemini-3.8-flash",
            remember: false,
            effort: "low",
        });
    });

    it("saves a model that takes no effort with no effort level", async () => {
        const dialog = await openKeyPage();
        await userEvent.click(page.elementLocator(dialog).getByRole("tab", { name: "OpenAI", exact: true }));
        await userEvent.click(page.elementLocator(dialog).getByRole("combobox", { name: "Model", exact: true }));
        await userEvent.click(page.getByRole("option", { name: "GPT-4o", exact: true }));
        await userEvent.click(page.elementLocator(dialog).getByLabelText("API key", { exact: true }));
        await userEvent.keyboard("sk-proj-a-key-of-the-right-shape-for-openai");
        await userEvent.click(page.elementLocator(dialog).getByRole("button", { name: "Save", exact: true }));
        await screen.findByRole("textbox", { name: "Message the assistant" });
        assert.deepEqual(readAssistantChoice(), { provider: "openai", model: "gpt-4o", remember: false });
    });

    it("keeps the page open on a bad key at Done, with focus on the field", async () => {
        const dialog = await openKeyPage();
        const field = within(dialog).getByLabelText("API key");
        await userEvent.click(page.elementLocator(dialog).getByLabelText("API key", { exact: true }));
        await userEvent.keyboard("short");
        await userEvent.click(page.elementLocator(dialog).getByRole("button", { name: "Done", exact: true }));
        await within(dialog).findByText("This key is too short.");
        await waitFor(() => {
            assert.strictEqual(document.activeElement, field);
        });
        assert.isNull(readAssistantChoice());
        assert.isNotNull(screen.queryByRole("dialog", { name: "Settings" }));
    });

    it("moves focus to the field when Save meets a bad key", async () => {
        const dialog = await openKeyPage();
        const field = within(dialog).getByLabelText("API key");
        await userEvent.click(page.elementLocator(dialog).getByLabelText("API key", { exact: true }));
        await userEvent.keyboard("short");
        await userEvent.click(page.elementLocator(dialog).getByRole("button", { name: "Save", exact: true }));
        await within(dialog).findByText("This key is too short.");
        await waitFor(() => {
            assert.strictEqual(document.activeElement, field);
        });
    });

    it("cancels on Esc: a typed key is not kept", async () => {
        const dialog = await openKeyPage();
        await userEvent.click(page.elementLocator(dialog).getByLabelText("API key", { exact: true }));
        await userEvent.keyboard(KEY);
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.isNull(screen.queryByRole("dialog", { name: "Settings" }));
        });
        assert.isNull(readAssistantChoice());
    });

    it("offers Forget key under its '...' only with a key saved", async () => {
        const dialog = await openKeyPage();
        /**
         * Opens the page's "..." and reads its entries, closing it again.
         * @param on - the Settings dialog.
         * @returns the entries' words.
         */
        const entries = async (on: HTMLElement): Promise<(string | null)[]> => {
            await userEvent.click(page.elementLocator(on).getByRole("button", { name: "More for this provider" }));
            const menu = await screen.findByRole("menu");
            const words = within(menu)
                .getAllByRole("menuitem")
                .map((item) => item.textContent);
            await userEvent.keyboard("{Escape}");
            await waitFor(() => {
                assert.isNull(screen.queryByRole("menu"));
            });
            return words;
        };
        assert.deepEqual(await entries(dialog), ["Delete all chats..."]);
        await userEvent.click(page.elementLocator(dialog).getByLabelText("API key", { exact: true }));
        await userEvent.keyboard(KEY);
        await userEvent.click(page.elementLocator(dialog).getByRole("button", { name: "Save", exact: true }));
        await screen.findByRole("textbox", { name: "Message the assistant" });
        await userEvent.click(page.getByRole("button", { name: "Options", exact: true }));
        await userEvent.click(
            page.getByRole("dialog", { name: "Options" }).getByRole("button", { name: "Gemini 3.8 Flash..." }),
        );
        const again = await screen.findByRole("dialog", { name: "Settings" });
        await within(again).findByLabelText("API key");
        assert.deepEqual(await entries(again), ["Forget key", "Delete all chats..."]);
    });

    it("meets the input rules: six lines at most, a provider tab strip, labels above", async () => {
        const dialog = await openKeyPage();
        const pageBody = within(dialog).getByRole("region", { name: "AI provider" });
        const measured = measureSurface(pageBody);
        assert.isAtMost(measured.rows, 6);
        assert.lengthOf(measured.labelsLeftOfInput, 0);
        assert.lengthOf(measured.unnamedIconButtons, 0);
        assert.deepEqual(measured.rawMantine, []);
        const strip = within(pageBody).getByRole("tablist", { name: "Provider" });
        assert.isBelow(
            strip.getBoundingClientRect().top,
            within(pageBody).getByLabelText("API key").getBoundingClientRect().top,
        );
        // The key page is linked once, from the key help's pop-out.
        assert.lengthOf(within(pageBody).queryAllByRole("link"), 0);
    });

    it("reaches the field's eye by Tab", async () => {
        const dialog = await openKeyPage();
        await userEvent.click(page.elementLocator(dialog).getByLabelText("API key", { exact: true }));
        await userEvent.tab();
        assert.strictEqual(document.activeElement, within(dialog).getByRole("button", { name: "Show the password" }));
    });
});
