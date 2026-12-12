/**
 * The Parts pop-over on the real graphty-element, by real input: a set of more models than the
 * element lists (the rest counted as "+N more"), a part's address the server does not answer (said
 * under the row, with Retry handing the same address over again), and a part that names another
 * part once it is in (an .obj's .mtl naming its picture), which the pop-over announces as needed.
 * Every assertion reads what the element reports or what the reader sees and hears.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession } from "@graphty/graphty-element/session";
import { afterEach, assert, describe, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { screen, waitFor, within } from "../../../test/test-utils";
import type { WorkspaceStore } from "../../state/store";
import policeUrl from "../__fixtures__/car-kit/police.glb?url";
import colormapUrl from "../__fixtures__/car-kit/Textures/colormap.png?url";
import { drawn, dropOn, openShapes } from "./modelHarness";

afterEach(() => {
    vi.restoreAllMocks();
});

/**
 * A fixture's bytes, from the test server.
 * @param url - its URL.
 * @returns the bytes.
 */
async function bytesOf(url: string): Promise<Uint8Array<ArrayBuffer>> {
    return new Uint8Array(await (await fetch(url)).arrayBuffer());
}

/**
 * A project whose "Shapes" layer names a model added from a set of files by path.
 * @param files - path to bytes.
 * @returns the session, the Style tab and the store.
 */
function layerNamingSet(
    files: ReadonlyMap<string, Uint8Array>,
): Promise<{ session: GraphSession; tab: HTMLElement; store: WorkspaceStore }> {
    return openShapes(["node-models"], async (session) => ({
        "node.model": (await session.assets.add({ files })).id,
    }));
}

/**
 * Opens the Parts pop-over from the Shape field's Parts button.
 * @param tab - the Style tab.
 * @returns the pop-over's content.
 */
async function openParts(tab: HTMLElement): Promise<HTMLElement> {
    const parts = await within(tab).findByRole("button", { name: /: / });
    // Style panel v2: an icon button named by its tooltip, no words beside it (layout rule 10, owner 2026-12-03).
    assert.equal(parts.textContent.trim(), "");
    await userEvent.click(page.elementLocator(tab).getByRole("button", { name: /: / }));
    return screen.findByTestId("parts-popover");
}

describe("the Parts pop-over", () => {
    it("counts the models past the element's list as '+1 more', and asks next for the one picked's picture", async () => {
        const police = await bytesOf(policeUrl);
        // 65 models: graphty-element lists 64 of them and counts the rest.
        const names = Array.from({ length: 65 }, (_, i) => `m${String(i).padStart(2, "0")}.glb`);
        const { tab } = await layerNamingSet(new Map(names.map((name) => [name, police])));
        const popover = await openParts(tab);
        const row = within(popover).getByRole("group", { name: "Model" });
        assert.isNotNull(within(row).getByText("+1 more"));
        await userEvent.click(
            page.elementLocator(row).getByRole("combobox", { name: "Which file is the model", exact: true }),
        );
        await userEvent.click(page.getByRole("option", { name: "m00.glb", exact: true }));
        // m00.glb is police.glb, whose picture is not in the set: that is what it waits for now.
        await within(popover).findByRole("group", { name: "colormap.png" });
        assert.isNull(within(popover).queryByRole("group", { name: "Model" }));
    });

    it("says a part's address the server did not answer, and Retry hands it over again", async () => {
        // police.glb is answered on this site, so a part's address on the same site is fetched at
        // once, with no question; the picture's address answers 404 until the server is back.
        const main = `${location.origin}/parts-retry/kit/police.glb`;
        const address = `${location.origin}/parts-retry/elsewhere/colormap.png`;
        const police = await bytesOf(policeUrl);
        const picture = await bytesOf(colormapUrl);
        let answered = false;
        const original = globalThis.fetch.bind(globalThis);
        vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
            const url = input instanceof Request ? input.url : String(input);
            if (url === main) {
                return Promise.resolve(new Response(police, { status: 200 }));
            }
            if (url === address) {
                return Promise.resolve(
                    answered ? new Response(picture, { status: 200 }) : new Response(null, { status: 404 }),
                );
            }
            return original(input, init);
        });
        const { session, tab } = await openShapes([], { "node.model": main });
        const popover = await openParts(tab);
        await userEvent.type(
            page.elementLocator(popover).getByRole("textbox", { name: "colormap.png address", exact: true }),
            `${address}{Enter}`,
        );
        const row = within(popover).getByRole("group", { name: "colormap.png" });
        await within(row).findByRole("button", { name: "Retry" });

        // The server answers now: Retry hands the same address over, and the model draws.
        answered = true;
        await userEvent.click(page.elementLocator(row).getByRole("button", { name: "Retry", exact: true }));
        await drawn(session);
        await waitFor(() => {
            assert.isNull(screen.queryByTestId("parts-popover"));
        });
    });

    it("announces a part a supplied file names: an .obj's .mtl naming its picture", async () => {
        const obj = "mtllib box.mtl\nv 0 0 0\nv 1 0 0\nv 0 1 0\nusemtl skin\nf 1 2 3\n";
        const { tab, store } = await layerNamingSet(new Map([["box.obj", new TextEncoder().encode(obj)]]));
        const popover = await openParts(tab);
        assert.isNotNull(within(popover).getByRole("group", { name: "box.mtl" }));

        // The .mtl dropped anywhere in the pop-over: it names skin.png, a row the reader is told of.
        dropOn(within(popover).getByText("Drop files here"), [
            new File(["newmtl skin\nmap_Kd skin.png\n"], "box.mtl", { type: "text/plain" }),
        ]);
        await within(popover).findByRole("group", { name: "skin.png" });
        await waitFor(() => {
            assert.equal(store.get().announcement, "skin.png needed");
        });
    });
});
