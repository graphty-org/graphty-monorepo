/**
 * Three things the owner asked of the Style panel, on the REAL graphty-element with real clicks and
 * keys: the Style layers header saves and loads a style file; a property of several layers opens on
 * the field last picked for them; and a color binding saves a new palette in the project, which
 * every palette list then offers.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { channelsFor } from "@graphty/graphty-element/catalog";
import type { GraphSession } from "@graphty/graphty-element/session";
import { assert, describe, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import lesMiserables from "../../../../public/samples/les-miserables.gml?raw";
import { withoutFeatures } from "../../../test/features";
import { render, screen, waitFor, within } from "../../../test/test-utils";
import { createWorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";
import { choose } from "./modelHarness";

// The Style panel the app shows with file styles off, as VaryByLayer.real-element.test.tsx drives it.
withoutFeatures(["file-styles"]);

/**
 * Les Miserables in the workspace, laid out before its first frame; or ten nodes with a score.
 * @param scores - Ten nodes scored 1 to 10 in place of Les Miserables.
 * @returns The session.
 */
async function openSample(scores = false): Promise<GraphSession> {
    await page.viewport(1440, 900);
    render(<Workspace store={createWorkspaceStore({ project: { name: "Untitled", id: 1 } })} />);
    const session = await waitFor(() => {
        const found = document.querySelector("graphty-element")?.session;
        assert.isDefined(found);
        return found;
    });
    if (session === undefined) {
        throw new Error("the element never came up");
    }
    await session.config.set({ layoutBehavior: { preSteps: 1000 } });
    if (scores) {
        await session.data.addNodes(Array.from({ length: 10 }, (_, at) => ({ id: `n${String(at)}`, score: at + 1 })));
        return session;
    }
    await session.data.import({ type: "gml", name: "les-miserables.gml", config: { data: lesMiserables } });
    await session.config.set({ startingRows: true, editableBase: true, runPlacement: "top" });
    return session;
}

/**
 * A folder of three layers, each on two characters with a color and a shape of its own.
 * @param session - The session.
 * @returns The layers, top first.
 */
async function folderOfThree(session: GraphSession): Promise<string[]> {
    const folder = await session.styles.addFolder("Story");
    const ids = session.data.nodes().map((node) => String(node.id));
    const shapes = channelsFor("node").find((c) => c.channel === "node.shape")?.values ?? [];
    const colors = ["#d55e00", "#0072b2", "#009e73"];
    await session.transaction("add Story", async (tx) => {
        const layers = await Promise.all(
            colors.map((color, at) =>
                tx.styles.add({
                    name: `Story ${String(at + 1)}`,
                    target: "node",
                    selector: { match: "ids", nodes: ids.slice(at * 2, at * 2 + 2) },
                    set: { "node.color": color, "node.shape": shapes[at], "node.size": 2 },
                }),
            ),
        );
        await Promise.all(layers.map((layer) => tx.styles.moveRow(layer.id, { parent: folder.id })));
    });
    await session.styles.settled();
    return [...session.styles.layersUnder([folder.id])].reverse().map((reach) => reach.row);
}

/**
 * Select a row of the style tree by clicking it.
 * @param name - The row's name.
 */
async function clickRow(name: string): Promise<void> {
    const tree = await screen.findByRole("tree", { name: "Style layers" });
    await userEvent.click(page.elementLocator(tree).getByRole("treeitem", { name: new RegExp(`^${name}, `) }));
}

/**
 * A property row of the Style tab.
 * @param channel - The channel.
 * @returns The row.
 */
async function line(channel: string): Promise<HTMLElement> {
    const tab = await screen.findByTestId("style-tab");
    return waitFor(() => {
        const found = tab.querySelector<HTMLElement>(`.ws-row[data-line="${channel}"]`);
        assert.isNotNull(found);
        return found;
    });
}

/**
 * Open a property's "from each layer" pill.
 * @param channel - The property.
 * @returns The popover it opens.
 */
async function openPill(channel: string): Promise<HTMLElement> {
    const row = await line(channel);
    await userEvent.click(page.elementLocator(row).getByRole("button", { name: /: from each layer, / }));
    return screen.findByRole("dialog", { name: / (from each layer|by .+)$/ });
}

/**
 * Close a popover with its x.
 * @param popover - The popover.
 */
async function close(popover: HTMLElement): Promise<void> {
    await userEvent.click(page.elementLocator(popover).getByRole("button", { name: /^Close / }));
    await waitFor(() => {
        assert.isFalse(popover.isConnected);
    });
}

/**
 * Whether every layer reads a channel from the data.
 * @param session - The session.
 * @param layers - The layers.
 * @param channel - The channel.
 * @returns whether each holds a binding there.
 */
function allBound(
    session: GraphSession,
    layers: readonly string[],
    channel: "node.color" | "node.shape" | "node.size",
): boolean {
    return layers.every((id) => {
        const binding = session.styles.get(id)?.encode?.[channel];
        return binding !== undefined && "by" in binding;
    });
}

describe("the Style layers header", () => {
    it("saves the styles as a style file and loads one back", async () => {
        const session = await openSample();
        await session.styles.add({
            name: "Saved look",
            target: "node",
            selector: { match: "everything" },
            set: { "node.size": 3 },
        });
        const saved: Blob[] = [];
        const names: string[] = [];
        const create = URL.createObjectURL.bind(URL);
        const blobs = new Map<string, Blob>();
        vi.spyOn(URL, "createObjectURL").mockImplementation((object: Blob | MediaSource) => {
            const url = create(object);
            if (object instanceof Blob) {
                blobs.set(url, object);
            }
            return url;
        });
        vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
            const blob = blobs.get(this.href);
            if (blob !== undefined) {
                saved.push(blob);
                names.push(this.download);
            }
        });

        const head = (await screen.findByRole("tree", { name: "Style layers" })).parentElement ?? document.body;
        // Drawn with the tree's header, so asked for at once rather than waited for.
        assert.isNotNull(within(head).queryByRole("button", { name: "Save styles" }), "the header saves styles");
        await userEvent.click(page.elementLocator(head).getByRole("button", { name: "Save styles", exact: true }));
        await waitFor(() => {
            assert.lengthOf(saved, 1);
        });
        assert.match(names[0], /\.style\.json$/);
        const file = JSON.parse(await saved[0].text()) as {
            kind: string;
            version: number;
            layers: { name: string }[];
        };
        assert.equal(file.kind, "graphty-style");
        assert.include(
            file.layers.map((layer) => layer.name),
            "Saved look",
        );

        // The saved layer alone, renamed, so loading it adds a layer the graph did not have.
        const look = file.layers.find((layer) => layer.name === "Saved look");
        const loaded = { kind: file.kind, version: file.version, layers: [{ ...look, name: "Loaded look" }] };
        const upload = new File([JSON.stringify(loaded)], "look.style.json", { type: "application/json" });
        assert.isNotNull(within(head).queryByRole("button", { name: "Load styles..." }), "the header loads styles");
        await choose(head, "Load styles...", [upload]);
        await waitFor(() => {
            assert.include(
                session.styles.list().map((layer) => layer.name),
                "Loaded look",
            );
        });
    });
});

describe("several layers edited together", () => {
    it("binds another property to the field last picked for them with one click on its vary glyph", async () => {
        // Ten nodes with a score: a number both a color and a size can follow.
        const session = await openSample(true);
        const layers = await folderOfThree(session);
        await clickRow("Story");

        // Color: from each layer, then the reader picks score with Change source.
        const color = await openPill("node.color");
        await userEvent.click(page.elementLocator(color).getByRole("button", { name: "Change source", exact: true }));
        await userEvent.click(page.getByRole("option", { name: /^score\b/i }));
        await close(await screen.findByRole("dialog", { name: /by score$/i }));
        await waitFor(() => {
            assert.isTrue(allBound(session, layers, "node.color"), "each layer's color reads score");
        });

        // Size, the same on every layer: its vary glyph opens straight on score, no list to pick from.
        const size = await line("node.size");
        await userEvent.click(page.elementLocator(size).getByRole("button", { name: / by attribute$/ }));
        const bySize = await screen.findByRole("dialog", { name: /by score$/i });
        assert.isNull(screen.queryByRole("option", { name: /^score\b/i }), "no list of fields to pick from");
        await close(bySize);
        await waitFor(() => {
            assert.isTrue(allBound(session, layers, "node.size"), "each layer's size reads score");
        });
    });

    it("reads the field last picked with one click from another property's own values", async () => {
        const session = await openSample();
        const layers = await folderOfThree(session);
        await clickRow("Story");
        const color = await openPill("node.color");
        await userEvent.click(page.elementLocator(color).getByRole("button", { name: "Change source", exact: true }));
        await userEvent.click(page.getByRole("option", { name: /^Node id\b/ }));
        await close(await screen.findByRole("dialog", { name: /by Node id$/ }));

        // Shape differs on each layer: its pill offers Node id at once, with no list to pick from.
        const shape = await openPill("node.shape");
        // Drawn with Change source, in the same frame.
        await within(shape).findByRole("button", { name: "Change source" });
        assert.isNotNull(
            within(shape).queryByRole("button", { name: "By Node id" }),
            "the pill offers the field last picked",
        );
        await userEvent.click(page.elementLocator(shape).getByRole("button", { name: "By Node id", exact: true }));
        assert.isNull(screen.queryByRole("option", { name: /^Node id\b/ }), "no list of fields to pick from");
        await close(await screen.findByRole("dialog", { name: /by Node id$/ }));
        await waitFor(() => {
            assert.isTrue(allBound(session, layers, "node.shape"), "each layer's shape reads Node id");
        });
    });

    it("opens a property of different values on each layer's own, writing nothing until changed", async () => {
        const session = await openSample();
        const layers = await folderOfThree(session);
        await clickRow("Story");
        const color = await openPill("node.color");
        await userEvent.click(page.elementLocator(color).getByRole("button", { name: "Change source", exact: true }));
        await userEvent.click(page.getByRole("option", { name: /^Node id\b/ }));
        await close(await screen.findByRole("dialog", { name: /by Node id$/ }));
        const shapes = layers.map((id) => session.styles.get(id)?.set?.["node.shape"]);

        // Opening the shape pill to look changes nothing.
        await close(await openPill("node.shape"));
        assert.isFalse(allBound(session, layers, "node.shape"), "the shapes are each layer's own");
        assert.deepEqual(
            layers.map((id) => session.styles.get(id)?.set?.["node.shape"]),
            shapes,
        );

        // Picked from Change source, and back with "Each layer's own value".
        const shape = await openPill("node.shape");
        await userEvent.click(page.elementLocator(shape).getByRole("button", { name: "Change source", exact: true }));
        await userEvent.click(page.getByRole("option", { name: /^Node id\b/ }));
        const byId = await screen.findByRole("dialog", { name: /by Node id$/ });
        await waitFor(() => {
            assert.isTrue(allBound(session, layers, "node.shape"), "each layer's shape reads Node id");
        });
        await userEvent.click(page.elementLocator(byId).getByRole("button", { name: "Change source", exact: true }));
        await userEvent.click(page.getByRole("option", { name: /^Each layer's own value/ }));
        await close(await screen.findByRole("dialog", { name: / from each layer$/ }));
        await waitFor(() => {
            assert.deepEqual(
                layers.map((id) => session.styles.get(id)?.set?.["node.shape"]),
                shapes,
                "each layer's own shape again",
            );
        });
    });
});

describe("a palette of the reader's own", () => {
    it("is saved from a color binding, paints it, and is offered in the Palette list", async () => {
        const session = await openSample();
        const layers = await folderOfThree(session);
        await clickRow("Story");
        const color = await openPill("node.color");
        await userEvent.click(page.elementLocator(color).getByRole("button", { name: "Change source", exact: true }));
        await userEvent.click(page.getByRole("option", { name: /^Node id\b/ }));
        const byId = await screen.findByRole("dialog", { name: /by Node id$/ });

        await within(byId).findByRole("grid", { name: /groups$/ });
        // Drawn with the Palette select, so asked for at once rather than waited for.
        assert.isNotNull(within(byId).queryByRole("button", { name: "New palette" }), "the palette has a +");
        await userEvent.click(page.elementLocator(byId).getByRole("button", { name: "New palette", exact: true }));
        const maker = await screen.findByRole("dialog", { name: "New palette" });
        const name = page.elementLocator(maker).getByRole("textbox", { name: "Name", exact: true });
        await userEvent.clear(name);
        await userEvent.type(name, "Harbor");
        await userEvent.click(page.elementLocator(maker).getByRole("button", { name: "Save palette", exact: true }));

        await waitFor(() => {
            assert.deepEqual(
                session.styles.savedPalettes().map((palette) => palette.name),
                ["Harbor"],
            );
        });
        const [harbor] = session.styles.savedPalettes();
        assert.equal(harbor.kind, "categorical");
        assert.isAtLeast(harbor.colors.length, 2);
        assert.include(
            session.catalog.palettes().map((palette) => palette.id),
            harbor.id,
            "graphty-element lists it with its own palettes",
        );
        await waitFor(() => {
            assert.equal(within(byId).getByRole<HTMLInputElement>("combobox", { name: "Palette" }).value, "Harbor");
        });
        await close(byId);
        await waitFor(() => {
            for (const id of layers) {
                const binding = session.styles.get(id)?.encode?.["node.color"];
                assert.equal(binding !== undefined && "by" in binding ? binding.palette : undefined, harbor.id);
            }
        });

        // The Palette list offers it beside the element's own.
        const row = await line("node.color");
        await userEvent.click(page.elementLocator(row).getByRole("button", { name: /^Node color: / }));
        const again = await screen.findByRole("dialog", { name: /by Node id$/ });
        await userEvent.click(page.elementLocator(again).getByRole("combobox", { name: "Palette", exact: true }));
        await screen.findByRole("option", { name: "Harbor" });
    });

    it("keeps where the reader moved a gradient's stop", async () => {
        const session = await openSample(true);
        const ramp = await session.styles.add({
            name: "Ramp",
            target: "node",
            selector: { match: "everything" },
            encode: { "node.color": { by: "data.score" } },
        });
        await session.styles.settled();
        await clickRow("Ramp");
        const row = await line("node.color");
        await userEvent.click(page.elementLocator(row).getByRole("button", { name: /^Node color: / }));
        const popover = await screen.findByRole("group", { name: "Color binding" });
        await within(popover).findByRole("slider", { name: "Ramp start" });
        await userEvent.click(page.elementLocator(popover).getByRole("button", { name: "New palette", exact: true }));
        const maker = await screen.findByRole("dialog", { name: "New palette" });
        const typed = within(maker).getByRole<HTMLInputElement>("textbox", { name: "Stop 2 color" }).value;
        const moved = `#${typed.replace("#", "")}`.toLowerCase();
        await userEvent.tripleClick(page.elementLocator(maker).getByRole("textbox", { name: "Stop 2 position" }));
        await userEvent.keyboard("30{Enter}");
        await userEvent.click(page.elementLocator(maker).getByRole("button", { name: "Save palette", exact: true }));

        await waitFor(() => {
            assert.lengthOf(session.styles.savedPalettes(), 1);
        });
        const [saved] = session.styles.savedPalettes();
        assert.equal(saved.kind, "sequential");
        // The evenly spread colors land a sample on 30%, and it is the moved stop's color.
        const last = saved.colors.length - 1;
        const at = Math.round(0.3 * last);
        assert.closeTo(at / last, 0.3, 0.005);
        assert.equal(saved.colors[at], moved);
        await waitFor(() => {
            const binding = session.styles.get(ramp.id)?.encode?.["node.color"];
            assert.equal(binding !== undefined && "by" in binding ? binding.palette : undefined, saved.id);
        });
    });
});
