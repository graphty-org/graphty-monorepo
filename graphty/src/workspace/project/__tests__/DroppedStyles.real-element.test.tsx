/**
 * A style file saved from one graph restyles another when dropped on it (#11011), on the REAL
 * graphty-element: Les Miserables colored by its Louvain communities is saved with Save as > Style
 * only > Section file, Florentine families is opened, the file is dropped on its canvas and added,
 * and the element says the layer is there and paints each node its community's color.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { browserProjects } from "@graphty/graphty-element/session";
import { afterEach, assert, beforeAll, beforeEach, describe, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { watchDownloads } from "../../../test/downloads";
import { openSampleFromStart } from "../../../test/open";
import { pickSection } from "../../../test/sections-field";
import { cleanup, screen, waitFor, within } from "../../../test/test-utils";
import { clearRecent } from "../recent";

/** Each community's color in the saved layer. */
const COLORS = ["#e41a1c", "#377eb8", "#4daf4a", "#984ea3", "#ff7f00", "#ffff33", "#a65628", "#f781bf"];

/**
 * Drops a file as the browser does, on a target. A synthetic DragEvent, the one exception to real
 * input here: a page cannot start a drag of a file from the operating system, and Playwright's
 * drag-and-drop moves page elements, never files.
 * @param target - where it is dropped.
 * @param file - the file.
 */
function dropOn(target: EventTarget, file: File): void {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(file);
    for (const type of ["dragenter", "dragover", "drop"]) {
        target.dispatchEvent(new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true }));
    }
}

beforeEach(async () => {
    await clearRecent();
    for (const stored of await browserProjects.list()) {
        await browserProjects.remove(stored.id);
    }
});

afterEach(() => {
    vi.restoreAllMocks();
});

beforeAll(async () => {
    // A desktop window: the dialogs' "..." pop-overs open beside them, which needs the room.
    await page.viewport(1440, 900);
});

describe("a dropped style file", () => {
    it("restyles another graph: the community colors of Les Miserables paint Florentine families", async () => {
        const downloads = watchDownloads();
        const les = await openSampleFromStart("Les Miserables");
        await les.session.runs.start("louvain", undefined, { style: false });
        const [run] = les.session.runs.list();
        await les.session.styles.add({
            name: "Communities",
            target: "node",
            selector: { match: "everything" },
            encode: {
                "node.color": {
                    by: `results.${run.id}.group`,
                    scale: "ordinal",
                    map: Object.fromEntries(COLORS.map((color, group) => [String(group), color])),
                },
            },
        });

        // Save as > Style only > Section file.
        await userEvent.keyboard("{Shift>}{Control>}s{/Control}{/Shift}");
        const dialog = await screen.findByRole("dialog", { name: "Save Les Miserables as" });
        await within(dialog).findByLabelText("Sections", { exact: true });
        await pickSection(dialog, "Style only");
        await userEvent.click(page.elementLocator(dialog).getByText("Section file", { exact: true }));
        await waitFor(() => {
            assert.isFalse(within(dialog).getByRole<HTMLButtonElement>("button", { name: "Save copy" }).disabled);
        });
        await userEvent.click(page.elementLocator(dialog).getByRole("button", { name: "Save copy", exact: true }));
        await waitFor(() => {
            assert.equal(downloads.at(-1)?.name, "Les Miserables.graphty-style.json");
        });
        const style = await downloads[0].blob.text();
        cleanup();

        // Florentine families, with its own communities.
        const flo = await openSampleFromStart("Florentine families");
        const { session } = flo;
        await session.runs.start("louvain", undefined, { style: false });

        dropOn(
            screen.getByRole("region", { name: "Graph drawing" }),
            new File([style], "Les Miserables.graphty-style.json", { type: "application/json" }),
        );
        const add = await screen.findByRole("dialog", { name: "Add Les Miserables.graphty-style.json" });
        await userEvent.click(page.elementLocator(add).getByRole("button", { name: "Add style", exact: true }));

        const layer = await waitFor(() => {
            const found = session.styles.list().find((each) => each.name === "Communities");
            assert.isDefined(found);
            assert.isTrue(found?.enabled);
            return found;
        });
        await session.styles.settled();
        assert.isDefined(layer);
        // The layer reads Florentine's own Louvain run, which a hand-started run names the same.
        const [node] = session.data.nodes();
        const group = session.styles.valueAt({ node: node.id }, `results.${run.id}.group`);
        assert.isNumber(group);
        const painted = (session.styles.explain({ node: node.id }).merged["node.color"] as { hex?: string } | undefined)
            ?.hex;
        assert.strictEqual(painted, COLORS[Number(group)]);
    });
});
