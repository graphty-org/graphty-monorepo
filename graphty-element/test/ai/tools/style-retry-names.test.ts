/**
 * @file Issue #10994: "make east coast schools red" on data with no region column. A text search for
 * a word the data does not hold tells the model which fields and values it has, each layer the
 * assistant adds gets a name that tells it apart, and the assistant's retries at one request change
 * its earlier layer instead of stacking look-alike ones.
 */

import { assert, describe, it } from "vitest";

import type { GraphSession } from "../../../src/session";
import { assistantSession, ScriptedAssistant } from "../../helpers/assistant";
import { withoutDefaultLook } from "../../helpers/withoutDefaultLook";

/**
 * The layers not written by the element, bottom first.
 * @param session - The session.
 * @returns Their names and selectors.
 */
function ownLayers(session: GraphSession): { name: string; selector: unknown }[] {
    return session.styles
        .list()
        .filter((layer) => layer.source.by !== "element")
        .map((layer) => ({ name: layer.name, selector: layer.selector }));
}

const RED = { "node.color": "#ff0000" };

describe("an empty text search", () => {
    it("answers with the fields and values the data has", async () => {
        const session = await withoutDefaultLook(await assistantSession());
        const assistant = new ScriptedAssistant(session);
        await assistant.say("make east coast schools red", [
            { tool: "query", args: { action: "find", text: "school" } },
        ]);

        const [read] = assistant.lastResults();
        assert.deepEqual(read.data, []);
        const fields = read.params.fields as { path: string; samples: unknown[] }[];
        assert.includeMembers(
            fields.map((field) => field.path),
            ["data.label", "data.type", "data.team"],
        );
        const type = fields.find((field) => field.path === "data.type")!;
        assert.isAbove(type.samples.length, 0);
    });

    it("answers a search that finds something without them", async () => {
        const session = await withoutDefaultLook(await assistantSession());
        const assistant = new ScriptedAssistant(session);
        await assistant.say("find alpha", [{ tool: "query", args: { action: "find", text: "Alpha" } }]);

        const [read] = assistant.lastResults();
        assert.isUndefined(read.params.fields);
    });
});

describe("the layers the assistant adds", () => {
    it("are named by what they match, so two in separate messages tell apart", async () => {
        const session = await withoutDefaultLook(await assistantSession());
        const assistant = new ScriptedAssistant(session);
        await assistant.say("color servers", [
            { tool: "style", args: { action: "add", where: "data.type == 'server'", values: RED } },
        ]);
        await assistant.say("color a and d blue", [
            { tool: "style", args: { action: "add", ids: ["a", "d"], values: { "node.color": "#0000ff" } } },
        ]);

        const names = ownLayers(session).map((layer) => layer.name);
        assert.lengthOf(names, 2);
        assert.notStrictEqual(names[0], names[1]);
        assert.include(names[0], "data.type == 'server'");
        assert.include(names[1], "a");
        assert.include(names[1], "d");
    });

    it("keeps a name the model gave", async () => {
        const session = await withoutDefaultLook(await assistantSession());
        const assistant = new ScriptedAssistant(session);
        await assistant.say("color servers", [
            { tool: "style", args: { action: "add", where: "all", values: RED, name: "Reds" } },
        ]);

        assert.deepEqual(
            ownLayers(session).map((layer) => layer.name),
            ["Reds"],
        );
    });

    it("a retry at one request with the same values changes the earlier layer", async () => {
        const session = await withoutDefaultLook(await assistantSession());
        const assistant = new ScriptedAssistant(session);
        await assistant.say(
            "make east coast schools red",
            [{ tool: "style", args: { action: "add", ids: ["a"], values: RED } }],
            [{ tool: "style", args: { action: "add", ids: ["a", "b"], values: RED } }],
            [{ tool: "style", args: { action: "add", where: "data.team == 'blue'", values: RED } }],
        );

        const layers = ownLayers(session);
        assert.lengthOf(layers, 1);
        assert.deepEqual(layers[0].selector, { match: "expression", where: "data.team == 'blue'" });
        assert.include(layers[0].name, "data.team == 'blue'");
        const last = assistant.lastResults().at(-1)!;
        assert.deepEqual(last.params.replaced, { match: "ids", nodes: ["a", "b"] });
    });

    it("a second request with the same values adds a layer of its own", async () => {
        const session = await withoutDefaultLook(await assistantSession());
        const assistant = new ScriptedAssistant(session);
        await assistant.say("color a red", [{ tool: "style", args: { action: "add", ids: ["a"], values: RED } }]);
        await assistant.say("color b red", [{ tool: "style", args: { action: "add", ids: ["b"], values: RED } }]);

        assert.lengthOf(ownLayers(session), 2);
    });

    it("one request with two values adds two layers", async () => {
        const session = await withoutDefaultLook(await assistantSession());
        const assistant = new ScriptedAssistant(session);
        await assistant.say("servers red, clients blue", [
            { tool: "style", args: { action: "add", where: "data.type == 'server'", values: RED } },
            {
                tool: "style",
                args: { action: "add", where: "data.type == 'client'", values: { "node.color": "#0000ff" } },
            },
        ]);

        assert.lengthOf(ownLayers(session), 2);
    });

    it("two adds with the same values in one turn are two targets, both kept", async () => {
        const session = await withoutDefaultLook(await assistantSession());
        const assistant = new ScriptedAssistant(session);
        await assistant.say("servers and clients red", [
            { tool: "style", args: { action: "add", where: "data.type == 'server'", values: RED } },
            { tool: "style", args: { action: "add", where: "data.type == 'client'", values: RED } },
        ]);

        assert.sameDeepMembers(
            ownLayers(session).map((layer) => layer.selector),
            [
                { match: "expression", where: "data.type == 'server'" },
                { match: "expression", where: "data.type == 'client'" },
            ],
        );
    });

    it("a retry and another add in one later turn keep both targets", async () => {
        const session = await withoutDefaultLook(await assistantSession());
        const assistant = new ScriptedAssistant(session);
        await assistant.say(
            "servers and clients red",
            [{ tool: "style", args: { action: "add", ids: ["a"], values: RED } }],
            [
                { tool: "style", args: { action: "add", where: "data.type == 'server'", values: RED } },
                { tool: "style", args: { action: "add", where: "data.type == 'client'", values: RED } },
            ],
        );

        assert.sameDeepMembers(
            ownLayers(session).map((layer) => layer.selector),
            [
                { match: "expression", where: "data.type == 'server'" },
                { match: "expression", where: "data.type == 'client'" },
            ],
        );
    });
});
