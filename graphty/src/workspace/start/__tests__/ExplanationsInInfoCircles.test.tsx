/**
 * The owner (2026-09-05): "the UX is becoming intimidatingly text-heavy. consider moving some of the newbie text to
 * information circles". The start page's library sections and its two library dialogs show no explanatory sentence;
 * each explanation is behind a circled "i" that opens on hover.
 */
import { assert, beforeEach, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { sampleTile } from "../../../test/samples-dialog";
import { render, screen, waitFor } from "../../../test/test-utils";
import { clearRecent } from "../../project/recent";
import { createWorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";

/**
 * Every visible sentence of six words or more in `root` that is not inside an info circle's bubble: a run of an
 * element's own text that ends in a full stop. Sample cards are left out.
 * @param root - where to look.
 * @returns the sentences.
 */
function visibleSentences(root: Element): string[] {
    const found: string[] = [];
    for (const each of [root, ...root.querySelectorAll("*")]) {
        // A sample card's line says what that sample is: the library's content, not help about a control.
        if (each.closest(".cm-info-bubble, .ws-land-sample") !== null || !each.checkVisibility()) {
            continue;
        }
        const own = [...each.childNodes]
            .filter((node) => node.nodeType === Node.TEXT_NODE)
            .map((node) => node.textContent)
            .join("")
            .replaceAll(/\s+/g, " ")
            .trim();
        if (/(\S+\s+){5,}\S*[.!?]$/.test(own)) {
            found.push(own);
        }
    }
    return found;
}

/**
 * Hovers the info circle named `About <name>` and reads its bubble.
 * @param name - what the circle explains.
 * @returns the bubble's words.
 */
async function hoverInfo(name: string): Promise<string> {
    const button = screen.getByRole("button", { name: `About ${name}` });
    await userEvent.hover(page.getByRole("button", { name: `About ${name}`, exact: true }));
    const id = await waitFor(() => {
        const described = button.getAttribute("aria-describedby");
        assert.isNotNull(described, `the circle about ${name} opens on hover`);
        return described;
    });
    return document.getElementById(id)?.textContent ?? "";
}

beforeEach(async () => {
    await clearRecent();
});

describe("explanations live in info circles", () => {
    it("the library sections say what they hold only behind their circles", async () => {
        render(<Workspace store={createWorkspaceStore()} />);
        for (const name of ["Files from other programs", "Load network data", "Generate a graph"]) {
            const region = screen.getByRole("region", { name });
            assert.deepEqual(visibleSentences(region), [], name);
        }
        assert.include(await hoverInfo("Files from other programs"), "One file from each program graphty reads");
        assert.include(await hoverInfo("Load network data"), "Read a graph live from a server");
        assert.include(await hoverInfo("Generate a graph"), "The same settings always build the same graph.");
    });

    it("a generator's dialog shows its settings, and what it builds behind a circle", async () => {
        render(<Workspace store={createWorkspaceStore()} />);
        await userEvent.click(page.getByRole("button", { name: "Generate a graph: Petersen graph", exact: true }));
        const dialog = await screen.findByRole("dialog", { name: "Petersen graph" });
        assert.deepEqual(visibleSentences(dialog), []);
        const help = await hoverInfo("Petersen graph");
        assert.include(help, "The ten-node graph that is the counterexample to many conjectures.");
        assert.include(help, "always the same");
    });

    it("a large dataset's dialog says its size, and how long it takes behind a circle", async () => {
        render(<Workspace store={createWorkspaceStore()} />);
        await userEvent.click(page.getByRole("button", { name: sampleTile("Gene Ontology (go-basic)"), exact: true }));
        const dialog = await screen.findByRole("dialog", { name: "Gene Ontology (go-basic)" });
        // The size and where the data comes from are facts about the dataset, not explanations: they stay.
        assert.include(dialog.textContent, "48,340 nodes and 71,496 edges, a 1.4 MB download.");
        assert.deepEqual(
            visibleSentences(dialog).filter((each) => !each.endsWith("download.") && !each.startsWith("Data from")),
            [],
        );
        assert.include(await hoverInfo("Opening time"), "takes a while to open");
    });
});
