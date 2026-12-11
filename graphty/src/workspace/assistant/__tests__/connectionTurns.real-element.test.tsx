/**
 * The Assistant's connection to the REAL graphty-element, turn by turn, with a scripted model in
 * place of the network: a picture the assistant captures is saved, an approval answered twice
 * counts the stale second as a message, an answer outside the choices hands the question back,
 * and a message ended by the assistant going away or being set up anew under it.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { AiConfigError, MockLlmProvider } from "@graphty/graphty-element/ai";
import { afterEach, assert, beforeEach, describe, it, vi } from "vitest";

import { onUsageEvent } from "../../../lib/analytics";
import { waitFor } from "../../../test/test-utils";
import type { AssistantChoice } from "../../assistant-door/provider";
import { createWorkspaceStore, type WorkspaceStore } from "../../state/store";
import { answerQuestion, decide, link, linked, send, unlink } from "../connection";
import { scriptEnable } from "./script-enable";

type Generate = MockLlmProvider["generate"];
type Answer = Awaited<ReturnType<Generate>>;

/** A model that says what each test scripts, turn by turn, and can hold a turn until its message ends. */
class ScriptedModel extends MockLlmProvider {
    turns: Answer[] = [{ text: "The reply.", toolCalls: [] }];
    asked = 0;
    holdTurn: number | null = null;
    held = false;

    /**
     * One turn.
     * @param args - what the base provider takes.
     * @returns the scripted answer.
     */
    override async generate(...args: Parameters<Generate>): ReturnType<Generate> {
        const turn = this.asked++;
        const answer = this.turns[Math.min(turn, this.turns.length - 1)];
        if (turn === this.holdTurn) {
            this.held = true;
            await new Promise<void>((_resolve, reject) => {
                args[2]?.signal?.addEventListener("abort", () => {
                    reject(new Error("aborted"));
                });
            });
        }
        return super.generate(...args).then(() => answer);
    }
}

const CHOICE: AssistantChoice = { provider: "mock", model: "mock", remember: false };
let calls = 0;

/**
 * One tool call of a scripted turn.
 * @param name - the tool.
 * @param args - its arguments.
 * @returns the turn.
 */
const calling = (name: string, args: Record<string, unknown>): Answer => ({
    text: "",
    toolCalls: [{ id: `call-${String(++calls)}`, name, arguments: args }],
});

let model = new ScriptedModel();
let element: HTMLElementTagNameMap["graphty-element"];
let usage: Record<string, unknown>[] = [];
let offUsage: () => void = () => undefined;

/**
 * A store with the Assistant's panel open, so no turn ends as a notice.
 * @param project - the project, or none.
 * @returns the store.
 */
function panelStore(project: { name: string; id: number } | null = { name: "Turns", id: 1 }): WorkspaceStore {
    return createWorkspaceStore({ project, page: "panels", place: "assistant" });
}

/**
 * Adds `count` nodes to the element's graph.
 * @param count - how many.
 */
async function nodes(count: number): Promise<void> {
    await element.session.data.addNodes(
        Array.from({ length: count }, (_, index) => ({ id: `n${String(index)}`, group: index % 2 ? "odd" : "even" })),
    );
}

describe("the Assistant's turns on the real element", () => {
    beforeEach(async () => {
        localStorage.clear();
        sessionStorage.clear();
        await new Promise((resolve) => {
            indexedDB.deleteDatabase("graphty-ai").onsuccess = resolve;
        });
        model = new ScriptedModel();
        scriptEnable((config) => ({ ...config, providerInstance: model }));
        element = document.createElement("graphty-element");
        document.body.append(element);
        await waitFor(() => {
            assert.isOk(element.session);
        });
        usage = [];
        offUsage = onUsageEvent((name, props) => {
            if (name === "assistant_used") {
                usage.push({ ...props });
            }
        });
    });

    afterEach(() => {
        offUsage();
        vi.restoreAllMocks();
        element.remove();
    });

    it("saves a picture the assistant captured, named for an untitled project", async () => {
        const saved: { name: string; type: string }[] = [];
        const blobs = new Map<string, Blob>();
        const create = URL.createObjectURL.bind(URL);
        vi.spyOn(URL, "createObjectURL").mockImplementation((object: Blob | MediaSource) => {
            const url = create(object);
            if (object instanceof Blob) {
                blobs.set(url, object);
            }
            return url;
        });
        vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
            saved.push({ name: this.download, type: blobs.get(this.href)?.type ?? "" });
        });
        await nodes(3);
        model.turns = [
            calling("capture", { action: "screenshot", width: 320, height: 200 }),
            { text: "Captured.", toolCalls: [] },
        ];
        await send(element, panelStore(null), CHOICE, "Take a picture");
        assert.deepInclude(saved, { name: "untitled_png.png", type: "image/png" });
    });

    it("counts a second answer to an answered approval as a message that went stale", async () => {
        await nodes(12);
        const store = panelStore();
        model.turns = [
            calling("edit_data", {
                action: "remove_nodes",
                ids: Array.from({ length: 12 }, (_, i) => `n${String(i)}`),
            }),
            { text: "Gone.", toolCalls: [] },
        ];
        await send(element, store, CHOICE, "Remove them");
        const [approval] = element.getPendingAiApprovals();
        assert.isDefined(approval);
        await decide(element, store, CHOICE, approval.id, true);
        assert.lengthOf(element.session.data.nodes(), 0);
        await decide(element, store, CHOICE, approval.id, true);
        await waitFor(() => {
            assert.lengthOf(usage, 3);
        });
        assert.deepInclude(usage[1], { step: "approval", outcome: "AI_COMPLETED" });
        assert.deepInclude(usage[2], { step: "message", outcome: "AI_APPROVAL_STALE", changed: "none" });
        assert.strictEqual(store.get().assistantEnded?.code, "AI_APPROVAL_STALE");
    });

    it("hands the question back when an answer is not one of its choices", async () => {
        await nodes(3);
        const store = panelStore();
        model.turns = [
            calling("ask_reader", { question: "Which group?", choices: ["even", "odd"] }),
            { text: "Odd it is.", toolCalls: [] },
        ];
        await send(element, store, CHOICE, "Pick one");
        const [question] = element.getPendingAiQuestions();
        assert.isDefined(question);
        await answerQuestion(element, store, CHOICE, question.id, "purple");
        assert.isTrue(store.get().assistantRefused);
        assert.isNull(store.get().assistantEnded);
        assert.lengthOf(element.getPendingAiQuestions(), 1, "the question stays open");
    });

    it("ends a running message as failed when the assistant goes away, handing its words back", async () => {
        await nodes(3);
        const store = panelStore();
        model.holdTurn = 0;
        const sending = send(element, store, CHOICE, "Wait for me");
        await waitFor(() => {
            assert.isTrue(model.held);
        });
        unlink(element);
        await sending;
        assert.strictEqual(store.get().assistantEnded?.code, "AI_DISPOSED");
        assert.strictEqual(store.get().assistantDraft, "Wait for me");
    });

    it("says nothing failed when the assistant is set up anew under a running message, handing its words back", async () => {
        await nodes(3);
        const store = panelStore();
        model.holdTurn = 0;
        const sending = send(element, store, CHOICE, "Keep going");
        await waitFor(() => {
            assert.isTrue(model.held);
        });
        await link(element, store, CHOICE);
        await sending;
        assert.isTrue(element.isAiEnabled());
        assert.isNull(store.get().assistantEnded);
        assert.strictEqual(store.get().assistantDraft, "Keep going", "the words come back to send again");
    });

    it("tries a failed setup again, once the newest attempt has failed too", async () => {
        vi.restoreAllMocks();
        let tried = 0;
        scriptEnable(() => {
            tried++;
            throw new AiConfigError({ agent: "main", field: "provider", reason: "missing" });
        });
        const store = panelStore();
        const first = link(element, store, CHOICE);
        const second = link(element, store, CHOICE);
        const results = await Promise.allSettled([first, second]);
        assert.deepEqual(
            results.map((each) => each.status),
            ["rejected", "rejected"],
        );
        await linked(element, store, CHOICE).catch(() => undefined);
        assert.strictEqual(tried, 3, "the failed setup is not kept");
    });
});
