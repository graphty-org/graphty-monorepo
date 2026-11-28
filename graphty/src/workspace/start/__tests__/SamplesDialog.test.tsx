/**
 * The Samples dialog, as a reader reaches it from the Sources "+" of a project, without the
 * element: its groups, its tiles with the start page's pictures and their sizes as chips, its
 * search and its group filter.
 */
import { assert, describe, it } from "vitest";
import { type Locator, page, userEvent } from "vitest/browser";

import { measureSurface } from "../../../test/input-rules";
import { render, screen, within } from "../../../test/test-utils";
import { createWorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";

/**
 * Opens an empty project on the Data place and the Samples dialog from its Sources "+".
 * @returns the dialog.
 */
async function openSamples(): Promise<HTMLElement> {
    render(<Workspace store={createWorkspaceStore({ project: { name: "Untitled", id: 1 }, place: "data" })} />);
    await userEvent.click(page.getByRole("button", { name: "Add source", exact: true }));
    await userEvent.click(page.getByRole("menuitem", { name: /Samples/ }));
    return screen.findByRole("dialog", { name: "Samples" });
}

/**
 * The card of a sample in the dialog.
 * @param dialog - the dialog.
 * @param name - the sample's name, as the card's accessible name starts.
 * @returns the tile's button.
 */
function tile(dialog: HTMLElement, name: string): HTMLElement {
    const found = within(dialog)
        .getAllByRole("button")
        .find((button) => (button.getAttribute("aria-label") ?? "").startsWith(name));
    if (found === undefined) {
        throw new Error(`Samples lists no ${name}`);
    }
    return found;
}

describe("the Samples dialog", () => {
    it("filters by group with grouped buttons on one line, words for each group", async () => {
        const dialog = await openSamples();
        const group = within(dialog).getByRole("radiogroup", { name: "Group" });
        assert.isTrue(group.classList.contains("mantine-SegmentedControl-root"), "grouped buttons, not chips");
        assert.deepEqual(
            within(group)
                .getAllByRole("radio", { hidden: true })
                .map((radio) => radio.parentElement?.textContent ?? ""),
            ["All", "Samples", "Other programs", "Network", "Generated"],
        );
        const tops = new Set(
            within(group)
                .getAllByRole("radio", { hidden: true })
                .map((radio) => Math.round(radio.parentElement?.getBoundingClientRect().top ?? -1)),
        );
        assert.strictEqual(tops.size, 1, "one line");
        assert.deepEqual(measureSurface(dialog).rawMantine, [], "no unthemed Mantine input");
    });

    it("lists the timed samples", async () => {
        assert.isDefined(tile(await openSamples(), "Paper citations"));
    });

    it("groups every sample once, as tiles with the start page's pictures and their sizes", async () => {
        const dialog = await openSamples();

        const headings = within(dialog)
            .getAllByRole("region")
            .map((section) => section.getAttribute("aria-label"));
        // The start page's library, in its order, and nothing else.
        assert.deepEqual(headings, ["Samples", "Other programs", "Network", "Generated"]);
        // One network sample of each kind of source, between the samples and the generators, as
        // the start page lists them.
        const network = within(dialog).getByRole("region", { name: "Network" });
        assert.deepEqual(
            within(network)
                .getAllByRole("button")
                .map((button) => button.getAttribute("aria-label")),
            [
                "WikiPathways WP5483: NDEx",
                "Neo4j demo: movies: Neo4j",
                "UniProt: TP53's protein interactions: SPARQL endpoint",
                "deps.dev: webpack 5.90.0: Web API",
            ],
        );
        // Gephi's and D3's files of the same novel are other programs' samples, in their own section.
        const names = within(within(dialog).getByRole("region", { name: "Samples" }))
            .getAllByRole("button")
            .map((button) => button.getAttribute("aria-label") ?? "");
        assert.lengthOf(
            names.filter((name) => name.startsWith("Les Miserables")),
            1,
            "the app's own copy, not graph-samples' as well",
        );
        // The same picture the start page's tile shows.
        const picture = tile(dialog, "Doubtful Sound dolphins").querySelector("img");
        assert.match(picture?.src ?? "", /\/data\/graph-samples\/v1\/[a-z0-9-]+\.webp$/);
        assert.include(tile(dialog, "Les Miserables").textContent, "77");
        assert.include(tile(dialog, "Gene Ontology (go-basic)").textContent, "1.4 MB");
    });

    it("shows a picture that loads for every graph, dataset and generator, as the start page does", async () => {
        const dialog = await openSamples();

        const tiles = [...dialog.querySelectorAll<HTMLElement>("button.ws-land-sample")];
        assert.isNotEmpty(tiles);
        const missing = tiles.filter((each) => each.querySelector("img") === null).map((each) => each.ariaLabel);
        assert.deepEqual(missing, [], "tiles with no picture");
        const broken: string[] = [];
        for (const each of tiles) {
            const src = each.querySelector("img")?.src ?? "";
            const response = await fetch(src);
            if (!response.ok || !(response.headers.get("content-type") ?? "").startsWith("image/")) {
                broken.push(`${each.textContent}: ${src}`);
            }
        }
        assert.deepEqual(broken, [], "pictures that do not load");
    });

    it("narrows to what the search box names, and to one group", async () => {
        const dialog = await openSamples();
        const search = (): Locator =>
            page.elementLocator(dialog).getByRole("searchbox", { name: "Search samples", exact: true });

        await userEvent.type(search(), "dolphin");
        const sections = within(dialog).getAllByRole("region");
        assert.deepEqual(
            sections.map((section) => section.getAttribute("aria-label")),
            ["Samples"],
        );
        await userEvent.clear(search());

        await userEvent.click(
            page
                .elementLocator(dialog)
                .getByRole("radiogroup", { name: "Group", exact: true })
                .getByText("Network", { exact: true }),
        );
        assert.deepEqual(
            within(dialog)
                .getAllByRole("region")
                .map((section) => section.getAttribute("aria-label")),
            ["Network"],
        );
        await userEvent.type(search(), "zzz");
        assert.isNotNull(within(dialog).getByText("No matches"));
    });
});
