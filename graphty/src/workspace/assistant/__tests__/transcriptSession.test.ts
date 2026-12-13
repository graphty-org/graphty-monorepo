/**
 * Copy chat over a real headless session: a result names the nodes and edges it found by their
 * names, cut short past twenty; a request that held calls says how the reader answered; a reader's
 * message says it was about the selection or undone; a reply says its agent and how it ended.
 */

import type { AiConversationMessage, AiConversationSnapshot } from "@graphty/graphty-element/ai";
import type { AiResultCode } from "@graphty/graphty-element/catalog";
import { createGraphSession, type GraphSession } from "@graphty/graphty-element/session";
import { afterEach, assert, describe, it } from "vitest";

import { chatText } from "../transcript";

const sessions: GraphSession[] = [];

afterEach(() => {
    for (const session of sessions.splice(0)) {
        session.dispose();
    }
});

const HEADING = {
    title: "Find hubs",
    graph: null,
    nodes: 25,
    edges: 2,
    provider: "Google",
    model: "Gemini",
    effort: null,
    scope: "Selection",
    at: new Date(2026, 0, 2, 3, 4),
};

/**
 * A headless session over 25 named nodes and two edges.
 * @returns the session.
 */
async function sessionWithGraph(): Promise<GraphSession> {
    const session = createGraphSession();
    sessions.push(session);
    await session.data.addNodes(Array.from({ length: 25 }, (_, index) => ({ id: `n${index}` })));
    await session.data.addEdges([
        { source: "n0", target: "n1" },
        { source: "n1", target: "n2" },
    ]);
    return session;
}

/**
 * A chat of the given messages.
 * @param messages - the messages.
 * @returns the chat.
 */
const chatOf = (messages: readonly AiConversationMessage[]): AiConversationSnapshot => ({
    id: "c1",
    key: "k",
    formatVersion: 1,
    name: null,
    firstWords: null,
    pending: [],
    messages,
});

/**
 * A reply that held its calls for approval, ending with the given outcome codes.
 * @param codes - its calls' outcome codes.
 * @returns the reply.
 */
const held = (codes: readonly AiResultCode[]): AiConversationMessage => ({
    id: `held-${codes.join()}`,
    role: "assistant",
    text: "",
    sources: [],
    saidWhileHeld: true,
    calls: codes.map((code) => ({ command: "style", arguments: {}, code, params: {}, durationMs: 1 })),
});

const NO_WAIT = { approvals: [], questions: [] };

describe("Copy chat over a session", () => {
    it("names the nodes and edges a result found, cut short past twenty", async () => {
        const session = await sessionWithGraph();
        const edgeIds = session.data.edges().map((edge) => edge.id);
        const nodeIds = session.data.nodes().map((node) => node.id);
        const text = await chatText(
            session,
            chatOf([
                {
                    id: "m1",
                    role: "assistant",
                    text: "Found them.",
                    sources: [],
                    agent: "Analyst",
                    calls: [],
                    effects: [
                        { code: "AI_EFFECT_FOUND", params: { nodes: 25 }, target: { ids: nodeIds } },
                        { code: "AI_EFFECT_FOUND", params: { edges: 2 }, target: { ids: edgeIds } },
                        { code: "AI_EFFECT_FOUND", params: { nodes: 25 }, target: { scope: "graph" } },
                        { code: "AI_EFFECT_EMPTY", params: { searched: "" } },
                        { code: "AI_EFFECT_FOUND", params: {}, target: { ids: ["no-such-id"] } },
                    ],
                    outcome: { code: "AI_NO_RESPONSE", params: {} },
                },
            ]),
            HEADING,
            NO_WAIT,
        );
        assert.include(text, "Graph: untitled -- 25 nodes, 2 edges");
        assert.include(text, "Assistant: Google, Gemini, asking about: Selection");
        assert.include(text, "## Assistant (Analyst)");
        assert.include(text, "Results:");
        assert.match(text, /-- nodes n0, n1, .+, n19 and 5 more\n/);
        assert.match(text, /-- edges .+ \S+.+\n/);
        assert.include(text, "- Read the whole graph: 25 nodes\n");
        assert.include(text, "- No matches\n");
        assert.include(text, "- Found nothing\n");
        assert.include(text, "Ended: No answer came back. (AI_NO_RESPONSE)");
    });

    it("says how the reader answered a request that held calls", async () => {
        const text = await chatText(
            null,
            chatOf([held(["AI_APPROVAL_DENIED"]), held(["AI_APPROVAL_STALE"]), held(["AI_COMPLETED"])]),
            HEADING,
            NO_WAIT,
        );
        assert.include(text, "Approval asked: you declined");
        assert.include(text, "Approval asked: it ended unanswered");
        assert.include(text, "Approval asked: you allowed it");
        // A step that ran and did nothing says no Result.
        assert.notInclude(await chatText(null, chatOf([held(["AI_COMPLETED"])]), HEADING, NO_WAIT), "- Result:");
    });

    it("says a reader's message was about the selection, or undone", async () => {
        const text = await chatText(
            null,
            chatOf([
                {
                    id: "r1",
                    role: "reader",
                    text: "Color these",
                    via: "text",
                    provenance: "r1",
                    undone: true,
                    scope: { kind: "selection", nodes: 4, edges: 0, hiddenNodes: 0, hiddenEdges: 0 },
                },
            ]),
            HEADING,
            NO_WAIT,
        );
        assert.include(text, "## You (about the selection, 4 nodes, undone)\nColor these");
    });
});
