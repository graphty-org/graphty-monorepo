/**
 * A higher layer overrides one parameter of a shader the layers beneath draw (owner's defect list, 2026-11-18,
 * item 5), on the REAL graphty-element and real input: picking that shader from the higher layer's Shader list
 * does not draw it a second time; its row there writes the parameter typed alone, which changes what the
 * element draws while the beneath layer's other parameters stay; and the row's "-" takes the override off.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { ShaderUse } from "@graphty/graphty-element/catalog";
import { assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { withFeatures } from "../../../test/features";
import { waitFor } from "../../../test/test-utils";
import { openGraph, openShaderList, openStyle, sectionOf } from "./v2Harness";

/** A built-in shader with a ranged number parameter (Ribbon width, 0.02 to 0.4). */
const SHADER = "glass-marble";

describe("Style panel v2 overrides one shader parameter in a higher layer", () => {
    withFeatures(["file-styles", "style-panel-v2"]);

    it("picking a shader drawn beneath adjusts it: one parameter written alone, and '-' takes it off", async () => {
        const { session, nodes } = await openGraph();
        await session.styles.update(nodes, {
            set: { "node.color": "#E8590C", "node.shaders": [{ shader: SHADER, params: { twist: 5 } }] },
        });
        const { id: top } = await session.styles.add({
            name: "Hubs",
            target: "node",
            selector: { match: "everything" },
            set: { "node.size": 1 },
        });
        await session.styles.settled();
        const drawn = (): readonly ShaderUse[] =>
            ((session.styles.explain({ node: "a" }).merged as Record<string, unknown>)["node.shaders"] ??
                []) as readonly ShaderUse[];
        const beneath = drawn().find((use) => use.shader.endsWith(SHADER));
        assert.isDefined(beneath, "the layer beneath draws the shader");
        const thicknessBefore = beneath?.params?.thickness;

        const tab = await openStyle("Hubs");
        const effects = await openShaderList(tab, "node");
        const tile = await waitFor(() => {
            const found = document.querySelector<HTMLElement>(`.ws-gallery-tile[data-shader="${SHADER}"]`);
            assert.isNotNull(found, "the shader's tile");
            return found;
        });
        await userEvent.click(tile);
        const row = await waitFor(() => {
            const found = sectionOf(tab, "node-effects").querySelector<HTMLElement>(
                '[data-thing="shader"][data-beneath]',
            );
            assert.isNotNull(found, "a row adjusting the shader beneath");
            return found;
        });
        assert.isUndefined(session.styles.get(top)?.set?.["node.shaders"], "the shader is not drawn a second time");
        assert.lengthOf(
            drawn().filter((use) => use.shader.endsWith(SHADER)),
            1,
            "the element still draws it once",
        );

        await userEvent.click(page.elementLocator(row).getByRole("button", { name: / settings/ }));
        const pop = await waitFor(() => {
            const found = document.querySelector<HTMLElement>("[data-thing-popover]");
            assert.isNotNull(found);
            return found;
        });
        const input = await waitFor(() => {
            const found = pop.querySelector<HTMLInputElement>('.ws-field input[aria-valuemin="0.02"]');
            assert.isNotNull(found, "Thickness has a field");
            return found;
        });
        await userEvent.click(input);
        await userEvent.keyboard("{Control>}a{/Control}0.3{Enter}");
        await waitFor(() => {
            const encode = session.styles.get(top)?.encode ?? {};
            const keys = Object.keys(encode).filter((key) => key.startsWith("node.shaders."));
            assert.lengthOf(keys, 1, "one parameter written");
            assert.match(keys[0] ?? "", /\.thickness$/, "Thickness alone");
        });
        assert.isUndefined(session.styles.get(top)?.set?.["node.shaders"], "the use is still not copied");
        await session.styles.settled();
        await waitFor(() => {
            const uses = drawn().filter((use) => use.shader.endsWith(SHADER));
            assert.lengthOf(uses, 1, "drawn once");
            assert.strictEqual(uses[0]?.params?.thickness, 0.3, "the override draws");
            assert.strictEqual(uses[0]?.params?.twist, 5, "the beneath layer's twist stays");
        });
        assert.notStrictEqual(thicknessBefore, 0.3);

        await userEvent.keyboard("{Escape}");
        await userEvent.click(page.elementLocator(row).getByRole("button", { name: /^Remove / }));
        await waitFor(() => {
            const encode = session.styles.get(top)?.encode ?? {};
            assert.deepEqual(
                Object.keys(encode).filter((key) => key.startsWith("node.shaders.")),
                [],
                "the override is off",
            );
            assert.isNull(effects.querySelector('[data-thing="shader"][data-beneath]'), "its row is gone");
        });
        await session.styles.settled();
        const after = drawn().filter((use) => use.shader.endsWith(SHADER));
        assert.lengthOf(after, 1, "the shader beneath still draws");
        assert.strictEqual(after[0]?.params?.thickness, thicknessBefore, "with its own thickness again");
    });
});
