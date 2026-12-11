/**
 * Pictures on nodes (`node.texture`) (issue #3396), in the Style
 * tab and on the canvas, on the real graphty-element, by real input: Fill's "+" adds a Picture line
 * whose pop-over takes a picture chosen, dropped or typed as an address; a model chosen there is offered as the layer's model, and
 * let go when it is not taken; a picture a layer names as its model moves to node.texture in one
 * undo step; Escape takes back an empty new Picture line and Delete removes a set one. Every assertion reads what the element
 * reports: its layers and assets.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { afterEach, assert, describe, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { screen, waitFor, within } from "../../../test/test-utils";
import policeUrl from "../__fixtures__/car-kit/police.glb?url";
import colormapUrl from "../__fixtures__/car-kit/Textures/colormap.png?url";
import { choose, dropOn, openShapes, written } from "./modelHarness";
import { quadGlb } from "./quadGlb";

/**
 * A fixture as a file, from the test server.
 * @param url - its URL.
 * @param name - the file's name.
 * @returns the file.
 */
async function fixture(url: string, name: string): Promise<File> {
    return new File([await (await fetch(url)).arrayBuffer()], name);
}

/**
 * colormap.png, from the Kenney car kit.
 * @returns the file.
 */
function colormap(): Promise<File> {
    return fixture(colormapUrl, "colormap.png");
}

/**
 * Fill's "+" > Picture: the line is added and its pop-over opens at once.
 * @param tab - the Style tab.
 * @returns the Picture pop-over.
 */
async function addPicture(tab: HTMLElement): Promise<HTMLElement> {
    await userEvent.click(page.elementLocator(tab).getByRole("button", { name: "Add to node fill", exact: true }));
    await userEvent.click(page.getByRole("menuitem", { name: "Picture", exact: true }));
    return screen.findByRole("dialog", { name: "Picture" });
}

/**
 * Chooses colormap.png in the Picture pop-over and waits until the layer names it.
 * @param picture - the pop-over.
 * @param session - the element's session.
 * @returns what the layer names.
 */
async function chooseColormap(
    picture: HTMLElement,
    session: Awaited<ReturnType<typeof openShapes>>["session"],
): Promise<unknown> {
    await choose(picture, "Choose picture", [await colormap()]);
    await waitFor(() => {
        assert.match(String(written(session, "node.texture")), /^asset:/);
    });
    return written(session, "node.texture");
}

afterEach(() => {
    vi.restoreAllMocks();
});

describe("pictures on nodes, on the real element", () => {
    it("puts a chosen picture on a sphere layer from Fill's Picture line", async () => {
        const { session, tab } = await openShapes([], { "node.shape": "sphere" });
        const picture = await addPicture(tab);
        assert.isNotNull(within(picture).getByRole("button", { name: "Choose picture" }));
        await chooseColormap(picture, session);
        assert.equal(written(session, "node.shape"), "sphere");
        assert.isNotNull(await within(tab).findByLabelText("Node picture, colormap"));
        await waitFor(() => {
            assert.isNull(screen.queryByRole("dialog", { name: "Picture" }), "picking closes the pop-over");
        });
    });

    it("puts a picture dropped on the Picture pop-over on the layer", async () => {
        const { session, tab } = await openShapes([], { "node.shape": "sphere" });
        const picture = await addPicture(tab);
        dropOn(within(picture).getByRole("button", { name: "Choose picture" }), [await colormap()]);
        await waitFor(() => {
            assert.match(String(written(session, "node.texture")), /^asset:/);
        });
        assert.isNotNull(await within(tab).findByLabelText("Node picture, colormap"));
    });

    it("puts a picture typed as an address in the Picture pop-over on the layer", async () => {
        const url = "https://pictures.example.com/paint/colormap.png";
        const bytes = await (await colormap()).arrayBuffer();
        const original = globalThis.fetch.bind(globalThis);
        vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
            const to = input instanceof Request ? input.url : String(input);
            return to === url
                ? Promise.resolve(new Response(bytes, { status: 200, headers: { "content-type": "image/png" } }))
                : original(input, init);
        });
        const { session, tab } = await openShapes([], { "node.shape": "sphere" });
        const picture = await addPicture(tab);
        await userEvent.type(
            page.elementLocator(picture).getByRole("textbox", { name: "Picture address", exact: true }),
            `${url}{Enter}`,
        );
        // An address is written as the address, so the layer names where the picture lives.
        await waitFor(() => {
            assert.equal(written(session, "node.texture"), url);
        });
        assert.equal(session.assets.find(url)?.kind, "image", "the element holds the fetched picture");
    });

    it("offers a model chosen in the Picture pop-over as the layer's model", async () => {
        const { session, tab } = await openShapes([], { "node.model": "asset:sample/box" });
        const texture = await chooseColormap(await addPicture(tab), session);
        assert.equal(written(session, "node.model"), "asset:sample/box", "the model stays");

        // The line opens the pop-over again; the project's picture is there, and a .glb chosen there
        // is a model: Use as model writes node.model, never node.texture.
        await userEvent.click(page.elementLocator(tab).getByLabelText("Node picture, colormap", { exact: true }));
        const picture = await screen.findByRole("dialog", { name: "Picture" });
        assert.isNotNull(within(picture).getByRole("button", { name: "colormap" }));
        await choose(picture, "Choose picture", [new File([quadGlb()], "quad.glb")]);
        await within(picture).findByRole("button", { name: "Use quad as model" });
        // Said as the field's error, not a chip.
        assert.isNotNull(within(picture).getByText("Not a picture: this file is a 3D model"));
        assert.isNull(picture.querySelector(".mantine-Badge-root"), "no pill in the Picture pop-over");
        await userEvent.click(
            page.elementLocator(picture).getByRole("button", { name: "Use quad as model", exact: true }),
        );
        await waitFor(() => {
            assert.match(String(written(session, "node.model")), /^asset:/);
            assert.notEqual(written(session, "node.model"), "asset:sample/box");
        });
        assert.equal(written(session, "node.texture"), texture);
    });

    it("moves a picture a layer names as its model to node.texture, in one undo step", async () => {
        let id = "";
        const { session, tab } = await openShapes([], async (up) => {
            const record = await up.assets.add(await colormap());
            assert.equal(record.kind, "image");
            ({ id } = record);
            return { "node.model": id };
        });

        await within(tab).findByRole("button", { name: "Use colormap as picture" });
        // The Shape field offers the button only: the refusal is no chip in the Style panel.
        assert.isNull(tab.querySelector(".ws-model-actions .mantine-Badge-root"), "no chip under the Shape field");
        await userEvent.click(
            page.elementLocator(tab).getByRole("button", { name: "Use colormap as picture", exact: true }),
        );
        await waitFor(() => {
            assert.equal(written(session, "node.texture"), id);
            assert.isUndefined(written(session, "node.model"));
        });
        await session.undo();
        assert.equal(written(session, "node.model"), id);
        assert.isUndefined(written(session, "node.texture"));
    });

    it("takes back a Picture line just added and holding nothing on Escape, focus on the '+'", async () => {
        const { session, tab, store } = await openShapes([], { "node.shape": "sphere" });
        await addPicture(tab);
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.isNull(screen.queryByRole("dialog", { name: "Picture" }));
            assert.isNull(within(tab).queryByLabelText(/^Node picture/));
            assert.equal(document.activeElement?.getAttribute("aria-label"), "Add to node fill");
        });
        assert.equal(store.get().announcement, "Node picture not added");
        assert.isUndefined(written(session, "node.texture"));
    });

    it("removes the Picture line with Delete on its field", async () => {
        const { session, tab } = await openShapes([], { "node.shape": "sphere" });
        await chooseColormap(await addPicture(tab), session);
        const field = await within(tab).findByLabelText("Node picture, colormap");
        await waitFor(() => {
            assert.isNull(screen.queryByRole("dialog", { name: "Picture" }));
        });
        field.focus();
        await userEvent.keyboard("{Delete}");
        await waitFor(() => {
            assert.isUndefined(written(session, "node.texture"));
        });
        assert.equal(written(session, "node.shape"), "sphere");
    });

    it("lets go of a model chosen in the Picture pop-over and not taken as the model", async () => {
        const { session, tab } = await openShapes([], { "node.shape": "sphere" });
        const picture = await addPicture(tab);
        await choose(picture, "Choose picture", [await fixture(policeUrl, "police.glb")]);
        assert.isNotNull(await within(picture).findByRole("button", { name: "Use police as model" }));
        assert.lengthOf(session.assets.waiting(), 1);
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.lengthOf(session.assets.waiting(), 0, "nothing the reader did not choose waits");
        });
    });

    it("lets go of a model that finishes loading after the Picture pop-over closed", async () => {
        const url = "https://models.example.com/car/police.glb";
        const police = await (await fetch(policeUrl)).arrayBuffer();
        const asked: string[] = [];
        let answer: (response: Response) => void = () => undefined;
        const original = globalThis.fetch.bind(globalThis);
        vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
            const to = input instanceof Request ? input.url : String(input);
            if (to === url) {
                asked.push(to);
                return new Promise<Response>((resolve) => {
                    answer = resolve;
                });
            }
            // Its picture is not on the site: the model waits for it.
            return to.startsWith("https://models.example.com/")
                ? Promise.resolve(new Response(null, { status: 404 }))
                : original(input, init);
        });
        const { session, tab } = await openShapes([], { "node.shape": "sphere" });
        await chooseColormap(await addPicture(tab), session);
        await within(tab).findByLabelText("Node picture, colormap");
        await waitFor(() => {
            assert.isNull(screen.queryByRole("dialog", { name: "Picture" }));
        });

        await userEvent.click(page.elementLocator(tab).getByLabelText("Node picture, colormap", { exact: true }));
        let picture = await screen.findByRole("dialog", { name: "Picture" });
        await userEvent.type(
            page.elementLocator(picture).getByRole("textbox", { name: "Picture address", exact: true }),
            url,
        );
        await userEvent.click(page.elementLocator(picture).getByRole("button", { name: "Add", exact: true }));
        await waitFor(() => {
            assert.include(asked, url);
        });
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.isNull(screen.queryByRole("dialog", { name: "Picture" }));
        });

        answer(new Response(police, { status: 200 }));
        // Open again: once the add has finished, nothing is loading.
        await userEvent.click(page.elementLocator(tab).getByLabelText("Node picture, colormap", { exact: true }));
        picture = await screen.findByRole("dialog", { name: "Picture" });
        await waitFor(() => {
            assert.isNull(within(picture).queryByRole("progressbar"));
        });
        assert.lengthOf(session.assets.waiting(), 0, "nothing the reader closed on waits for parts");
        assert.isNull(within(picture).queryByRole("button", { name: "Use police as model" }));
    });

    it("closes a set picture's pop-over on Escape, keeping the picture", async () => {
        const { session, tab } = await openShapes([], { "node.shape": "sphere" });
        const ref = await chooseColormap(await addPicture(tab), session);
        await waitFor(() => {
            assert.isNull(screen.queryByRole("dialog", { name: "Picture" }));
        });

        await userEvent.click(page.elementLocator(tab).getByLabelText("Node picture, colormap"));
        await screen.findByRole("dialog", { name: "Picture" });
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.isNull(screen.queryByRole("dialog", { name: "Picture" }));
        });
        assert.equal(written(session, "node.texture"), ref, "the picture stays");
        assert.isNotNull(within(tab).queryByLabelText("Node picture, colormap"), "and its line");
    });
});
