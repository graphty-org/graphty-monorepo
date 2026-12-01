/**
 * The composer's placeholder says what the next message is about, picked in the options cog,
 * on the REAL graphty-element with its mock provider, by real clicks and keys.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { MockLlmProvider } from "@graphty/graphty-element/ai";
import { afterEach, assert, beforeEach, describe, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { measureSurface } from "../../../test/input-rules";
import { cleanup, render, screen, waitFor, within } from "../../../test/test-utils";
import { writeAssistantChoice } from "../../assistant-door/provider";
import { createWorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";
import { scriptEnable } from "./script-enable";

const COMPOSER = { name: "Message the assistant" };

type Answer = Awaited<ReturnType<MockLlmProvider["generate"]>>;

/** A model that asks the reader a question, then answers. */
class AskingModel extends MockLlmProvider {
    private turn = 0;
    /**
     * One turn.
     * @param args - what the base provider takes.
     * @returns a question first, then a reply.
     */
    override async generate(...args: Parameters<MockLlmProvider["generate"]>): Promise<Answer> {
        await super.generate(...args);
        return this.turn++ === 0
            ? {
                  text: "",
                  toolCalls: [
                      { id: "ask-1", name: "ask_reader", arguments: { question: "Which?", choices: ["a", "b"] } },
                  ],
              }
            : { text: "Done.", toolCalls: [] };
    }
}

/**
 * Waits for the composer's placeholder to read `words`.
 * @param words - the expected placeholder.
 */
async function placeholder(words: string): Promise<void> {
    await waitFor(() => {
        const field = screen.getByRole<HTMLTextAreaElement>("textbox", COMPOSER);
        assert.strictEqual(field.placeholder, words);
        assert.strictEqual(field.getAttribute("aria-description"), words);
    });
}

describe("the composer's placeholder", () => {
    beforeEach(async () => {
        await page.viewport(1440, 900);
        localStorage.clear();
        const model = new AskingModel();
        scriptEnable((config) => ({ ...config, providerInstance: model }));
    });

    afterEach(() => {
        cleanup();
        vi.restoreAllMocks();
        writeAssistantChoice(null);
    });

    it("stays on the whole graph with nodes selected, follows the pick, and a waiting question wins", async () => {
        writeAssistantChoice({ provider: "mock", model: "mock", remember: false });
        render(<Workspace store={createWorkspaceStore({ project: { name: "Check", id: 1 } })} />);
        await userEvent.click(page.getByRole("button", { name: "Assistant", exact: true }));
        const session = await waitFor(() => {
            const found = document.querySelector("graphty-element")?.session;
            assert.isDefined(found);
            return found;
        });
        await session.data.addNodes([{ id: "a" }, { id: "b" }, { id: "c" }]);
        await placeholder("Ask about this graph");

        await session.selection.apply({ ids: ["a", "b"] });
        await placeholder("Ask about this graph");

        await userEvent.click(page.getByRole("button", { name: "Options", exact: true }));
        await userEvent.click(page.getByRole("radiogroup", { name: "Ask about" }).getByText("Selection"));
        await placeholder("Ask about this selection");
        await userEvent.keyboard("{Escape}");

        await userEvent.click(page.getByRole("button", { name: "Options, asking about the selection", exact: true }));
        await userEvent.click(page.getByRole("radiogroup", { name: "Ask about" }).getByText("Whole graph"));
        await placeholder("Ask about this graph");
        await userEvent.keyboard("{Escape}");

        await userEvent.click(page.getByRole("textbox", { ...COMPOSER, exact: true }));
        await userEvent.keyboard("Pick one{Enter}");
        await screen.findByRole("radio", { name: "a" });
        await placeholder("Or type an answer");
    });

    it("opens every chat asking about the whole graph, and groups each set of options under its label", async () => {
        writeAssistantChoice({ provider: "mock", model: "mock", remember: false });
        render(<Workspace store={createWorkspaceStore({ project: { name: "Check", id: 1 } })} />);
        await userEvent.click(page.getByRole("button", { name: "Assistant", exact: true }));
        const session = await waitFor(() => {
            const found = document.querySelector("graphty-element")?.session;
            assert.isDefined(found);
            return found;
        });
        await session.data.addNodes([{ id: "a" }, { id: "b" }]);
        await session.selection.apply({ ids: ["a", "b"] });
        await userEvent.click(page.getByRole("button", { name: "Options", exact: true }));
        const options = await screen.findByRole("dialog", { name: "Options" });
        const about = within(options).getByRole("radiogroup", { name: "Ask about" });
        assert.lengthOf(within(about).getAllByRole("radio"), 2);
        // The input rules: grouped buttons, labels above, at most six lines.
        const measured = measureSurface(options);
        assert.isAtMost(measured.rows, 6);
        assert.lengthOf(measured.labelsLeftOfInput, 0);
        assert.deepEqual(measured.rawMantine, []);
        await userEvent.click(page.elementLocator(about).getByText("Selection"));
        await placeholder("Ask about this selection");
        await userEvent.keyboard("{Escape}");

        await userEvent.click(page.getByRole("button", { name: "New chat", exact: true }));
        await placeholder("Ask about this graph");
        screen.getByRole("button", { name: "Options" });
    });
});
