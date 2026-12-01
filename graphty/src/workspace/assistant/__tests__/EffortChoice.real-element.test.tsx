/**
 * The Assistant's effort control: it offers the levels the element's catalog lists for the chosen
 * model, starts at the lowest, and a level picked in the composer's options is saved and reaches
 * the element.
 */
import "@graphty/graphty-element";

import { type AiManagerConfig, MockLlmProvider } from "@graphty/graphty-element/ai";
import { afterEach, assert, beforeEach, describe, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { cleanup, render, screen, waitFor, within } from "../../../test/test-utils";
import { effortConfig, effortLevels, readAssistantChoice, writeAssistantChoice } from "../../assistant-door/provider";
import { createWorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";
import { scriptEnable } from "./script-enable";

/** Every configuration the app enabled the assistant with. */
let enabled: AiManagerConfig[] = [];

beforeEach(() => {
    enabled = [];
    scriptEnable((config) => {
        enabled.push(config);
        // The mock answers in the provider's place; a stand-in key makes the panel read as set up.
        return { ...config, apiKey: "stand-in-key", providerInstance: new MockLlmProvider() };
    });
});

afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    writeAssistantChoice(null);
});

/**
 * The effort buttons of the composer's options, opening them first.
 * @param open - whether to open the options; false reads the ones already open.
 * @returns the buttons' radios, lowest first.
 */
async function effortItems(open = true): Promise<HTMLInputElement[]> {
    if (open) {
        await userEvent.click(page.getByRole("button", { name: "Options", exact: true }));
    }
    const options = await screen.findByRole("dialog", { name: "Options" });
    const effort = within(options).queryByRole("radiogroup", { name: "Effort" });
    return effort === null ? [] : within(effort).getAllByRole<HTMLInputElement>("radio");
}

/**
 * The words on a grouped button.
 * @param radio - the button's radio.
 * @returns its label's words.
 */
function words(radio: HTMLInputElement): string | null {
    return radio.labels?.[0]?.textContent ?? null;
}

describe("the Assistant's effort", () => {
    it("starts Gemini Flash at Low, offers its three levels, and a pick in the options is saved and sent", async () => {
        writeAssistantChoice({ provider: "google", model: "gemini-3.8-flash", remember: false });
        render(<Workspace store={createWorkspaceStore({ project: { name: "Effort", id: 1 } })} />);
        await userEvent.click(page.getByRole("button", { name: "Assistant", exact: true }));
        await waitFor(() => {
            assert.strictEqual(enabled.at(-1)?.reasoningEffort, "low");
        });

        const levels = await effortItems();
        assert.deepEqual(levels.map(words), ["Low", "Medium", "High"]);
        assert.deepEqual(
            levels.map((item) => item.checked),
            [true, false, false],
        );
        await userEvent.click(page.getByRole("radiogroup", { name: "Effort" }).getByText("High", { exact: true }));

        await waitFor(() => {
            assert.strictEqual(enabled.at(-1)?.reasoningEffort, "high");
            // Kept once the assistant has taken it.
            assert.strictEqual(readAssistantChoice()?.effort, "high");
        });
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.isNull(screen.queryByRole("dialog", { name: "Options" }));
        });
        const again = await effortItems();
        assert.isTrue(again[2].checked);
    });

    it("offers no effort for a model the catalog lists no reasoning setting for", async () => {
        writeAssistantChoice({ provider: "openai", model: "gpt-4o", remember: false });
        render(<Workspace store={createWorkspaceStore({ project: { name: "Effort", id: 1 } })} />);
        await userEvent.click(page.getByRole("button", { name: "Assistant", exact: true }));
        await userEvent.click(page.getByRole("button", { name: "Options", exact: true }));
        await within(await screen.findByRole("dialog", { name: "Options" })).findByRole("button", {
            name: "GPT-4o...",
        });
        assert.lengthOf(await effortItems(false), 0);
    });

    it("turns Claude's levels into thinking budgets from the catalog's least, and Off into no thinking", () => {
        const claude = { provider: "anthropic", model: "claude-haiku-4-5-20251001", remember: false } as const;
        assert.deepEqual(effortLevels(claude), ["off", "low", "medium", "high"]);
        assert.deepEqual(effortConfig(claude), {});
        assert.deepEqual(effortConfig({ ...claude, effort: "low" }), { thinkingBudgetTokens: 1024 });
        assert.deepEqual(effortConfig({ ...claude, effort: "high" }), { thinkingBudgetTokens: 16384 });
        // A level the model does not take falls back to its lowest.
        assert.deepEqual(
            effortConfig({ provider: "google", model: "gemini-3.1-pro-preview", remember: false, effort: "medium" }),
            {
                reasoningEffort: "low",
            },
        );
    });
});
