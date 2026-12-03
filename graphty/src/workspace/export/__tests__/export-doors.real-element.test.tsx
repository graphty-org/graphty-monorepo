/**
 * Tier 4's R14 on the REAL graphty-element: Export opens on Data wherever a table is showing
 * (Ctrl+E with the table dock open, a source row's Export...), says what a file loses in one
 * counted line with a Details disclosure, groups its Format list into Tables and Network files,
 * and offers "Include styles" only where a format can hold styles. Every change is made by real
 * input; every assertion reads what is drawn.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession } from "@graphty/graphty-element/session";
import { assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { withFeatures } from "../../../test/features";
import { render, screen, waitFor, within } from "../../../test/test-utils";
import { HOSTS_CSV } from "../../data-place/fixtures";
import { createWorkspaceStore, type WorkspaceState } from "../../state/store";
import { Workspace } from "../../Workspace";

const NODES = Array.from({ length: 4 }, (_, i) => ({ id: `n${String(i)}` }));
const EDGES = NODES.map((node, i) => ({ source: node.id, target: NODES[(i + 1) % NODES.length].id }));

/**
 * Mounts the workspace with a project open and waits for the element's session.
 * @param state - more of the store's first state.
 * @returns the session.
 */
async function open(state: Partial<WorkspaceState> = {}): Promise<GraphSession> {
    const store = createWorkspaceStore({ project: { name: "Untitled", id: 1 }, ...state });
    render(<Workspace store={store} />);
    let session: GraphSession | undefined;
    await waitFor(() => {
        session = document.querySelector("graphty-element")?.session;
        assert.isDefined(session);
    });
    if (session === undefined) {
        throw new Error("the element never came up");
    }
    return session;
}

/**
 * Waits until the Data output's preview is written.
 * @param dialog - the Export dialog.
 */
async function previewed(dialog: HTMLElement): Promise<void> {
    await waitFor(() => {
        assert.notInclude(within(dialog).getByLabelText("Preview of the exported data").textContent, "Writing");
    });
}

describe("Export opens on Data where a table is showing (R14)", () => {
    it("opens Ctrl+E on Data with the edges table while the table dock shows edges", async () => {
        const session = await open({ dockOpen: true, dockTab: "edges" });
        await session.data.addNodes(NODES);
        await session.data.addEdges(EDGES);

        await userEvent.keyboard("{Control>}e{/Control}");
        const dialog = await screen.findByRole("dialog", { name: "Export" });
        assert.isNotNull(within(dialog).getByRole("heading", { name: "Data" }));
        // Table's two choices are grouped buttons (design/ui/input-rules.md).
        const table = within(dialog).getByRole("radiogroup", { name: "Table" });
        assert.isTrue(within(table).getByRole<HTMLInputElement>("radio", { name: "Edges" }).checked);
    });

    it("opens a source row's Export... on Data, scoped to that source", async () => {
        const session = await open({ place: "data" });
        await session.data.import({ config: { file: new File(["id,os\nweb9,linux\n"], "more-hosts.csv") } });
        await session.data.import({ config: { file: new File([HOSTS_CSV], "hosts.csv") } }, { mode: "merge" });
        const placeRegion = within(screen.getByRole("region", { name: "Data place" }));
        const row = await placeRegion.findByRole("listitem", { name: "hosts.csv" });

        await userEvent.hover(
            page
                .getByRole("region", { name: "Data place", exact: true })
                .getByRole("listitem", { name: "hosts.csv", exact: true }),
        );
        await userEvent.click(page.elementLocator(row).getByRole("button", { name: "hosts.csv menu", exact: true }));
        await userEvent.click(page.getByRole("menuitem", { name: "Export...", exact: true }));
        const dialog = await screen.findByRole("dialog", { name: "Export" });
        assert.isNotNull(within(dialog).getByRole("heading", { name: "Data" }));
        await waitFor(() => {
            assert.match(
                within(dialog).getByRole<HTMLInputElement>("combobox", { name: "Scope" }).value,
                /^hosts\.csv /,
            );
        });
    });
});

describe("Export: a camera exports images and a tour videos", () => {
    it("opens Ctrl+E on the nodes' Data with neither Image nor Video listed, and neither the main menu nor Quick actions has Export image or video", async () => {
        await page.viewport(1440, 900);
        const session = await open();
        await session.data.addNodes(NODES);
        await session.data.addEdges(EDGES);

        await userEvent.keyboard("{Control>}e{/Control}");
        const dialog = await screen.findByRole("dialog", { name: "Export" });
        assert.isNotNull(within(dialog).getByRole("heading", { name: "Data" }));
        // Table's two choices are grouped buttons (design/ui/input-rules.md).
        const table = within(dialog).getByRole("radiogroup", { name: "Table" });
        assert.isTrue(within(table).getByRole<HTMLInputElement>("radio", { name: "Nodes" }).checked);
        const outputs = within(dialog).getByRole("grid", { name: "What to export" });
        assert.isNull(within(outputs).queryByText("Image"));
        assert.isNull(within(outputs).queryByText("Video"));
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.isNull(screen.queryByRole("dialog", { name: "Export" }));
        });

        await userEvent.click(page.getByRole("button", { name: "Main menu", exact: true }));
        const menu = await screen.findByRole("menu");
        assert.isNotNull(within(menu).getByRole("menuitem", { name: /^Export\.\.\./ }));
        assert.isNull(within(menu).queryByRole("menuitem", { name: /^Export (image|video)/i }));
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.isNull(screen.queryByRole("menu"));
        });

        await userEvent.keyboard("{Control>}k{/Control}");
        await userEvent.fill(page.getByPlaceholder("Search commands", { exact: true }), "Export");
        await screen.findByRole("option", { name: /^Export\.\.\./ });
        assert.isNull(screen.queryByRole("option", { name: /^(Export image|Export video|Record video)/i }));
    });
});

describe("Export's scope says what it writes and starts on the whole graph", () => {
    it("counts the edge table's edges in the Scope list and its chip", async () => {
        const session = await open({ dockOpen: true, dockTab: "edges" });
        await session.data.addNodes(NODES);
        await session.data.addEdges([...EDGES, { source: "n0", target: "n2" }]);

        await userEvent.keyboard("{Control>}e{/Control}");
        const dialog = await screen.findByRole("dialog", { name: "Export" });
        await waitFor(() => {
            assert.strictEqual(
                within(dialog).getByRole<HTMLInputElement>("combobox", { name: "Scope" }).value,
                "All 5",
            );
        });
    });

    it("opens a source row's Export... on that source for that opening only; Ctrl+E then writes the whole graph", async () => {
        const session = await open({ place: "data" });
        await session.data.import({ config: { file: new File(["id,os\nweb9,linux\n"], "more-hosts.csv") } });
        await session.data.import({ config: { file: new File([HOSTS_CSV], "hosts.csv") } }, { mode: "merge" });
        const placeRegion = within(screen.getByRole("region", { name: "Data place" }));
        const row = await placeRegion.findByRole("listitem", { name: "hosts.csv" });

        await userEvent.hover(
            page
                .getByRole("region", { name: "Data place", exact: true })
                .getByRole("listitem", { name: "hosts.csv", exact: true }),
        );
        await userEvent.click(page.elementLocator(row).getByRole("button", { name: "hosts.csv menu", exact: true }));
        await userEvent.click(page.getByRole("menuitem", { name: "Export...", exact: true }));
        let dialog = await screen.findByRole("dialog", { name: "Export" });
        await waitFor(() => {
            assert.match(
                within(dialog).getByRole<HTMLInputElement>("combobox", { name: "Scope" }).value,
                /^hosts\.csv /,
            );
        });
        await userEvent.click(page.elementLocator(dialog).getByRole("button", { name: "Cancel", exact: true }));
        await waitFor(() => {
            assert.isNull(screen.queryByRole("dialog", { name: "Export" }));
        });

        await userEvent.keyboard("{Control>}e{/Control}");
        dialog = await screen.findByRole("dialog", { name: "Export" });
        await userEvent.click(
            page
                .elementLocator(dialog)
                .getByRole("grid", { name: "What to export", exact: true })
                .getByText("Data", { exact: true }),
        );
        await waitFor(() => {
            assert.strictEqual(
                within(dialog).getByRole<HTMLInputElement>("combobox", { name: "Scope" }).value,
                "All 3",
            );
        });
    });
});

describe("the Data output's format list and losses (R14)", () => {
    // Styles from files are an experiment: these tests switch it on.
    withFeatures(["file-styles"]);

    it("groups formats into Tables and Network files, with no style suffix, and offers Include styles only where a format keeps styles", async () => {
        const session = await open({ dockOpen: true, dockTab: "nodes" });
        await session.data.addNodes(NODES);
        await session.data.addEdges(EDGES);

        await userEvent.keyboard("{Control>}e{/Control}");
        const dialog = await screen.findByRole("dialog", { name: "Export" });
        await previewed(dialog);
        // CSV holds no styles: no Include styles box, and a hint says so.
        assert.isNull(within(dialog).queryByRole("checkbox", { name: /^Include styles$/i }));
        assert.isNotNull(within(dialog).getByText("No styles"));

        await userEvent.click(page.elementLocator(dialog).getByRole("combobox", { name: "Format", exact: true }));
        const list = await screen.findByRole("listbox");
        assert.isNotNull(within(list).getByText("Tables"));
        assert.isNotNull(within(list).getByText("Network files"));
        for (const option of within(list).getAllByRole("option")) {
            assert.notInclude(option.textContent, "keeps style layers");
        }
        await userEvent.click(page.elementLocator(list).getByRole("option", { name: "GraphML", exact: true }));
        await previewed(dialog);
        assert.isNotNull(within(dialog).getByRole("checkbox", { name: "Include styles" }));
        assert.isNull(within(dialog).queryByText("No styles"));
    });

    it("says what a file loses in one counted line, the rows behind Details", async () => {
        const session = await open({ dockOpen: true, dockTab: "nodes" });
        await session.data.addNodes(NODES);
        await session.data.addEdges(EDGES);
        await session.styles.add({
            name: "green labels",
            target: "node",
            selector: { match: "everything" },
            set: { "node.labelColor": "#00ff00" },
        });

        await userEvent.keyboard("{Control>}e{/Control}");
        const dialog = await screen.findByRole("dialog", { name: "Export" });
        await userEvent.click(page.elementLocator(dialog).getByRole("combobox", { name: "Format", exact: true }));
        await userEvent.click(page.getByRole("option", { name: "GEXF", exact: true }));
        const note = await within(dialog).findByRole("status", {});
        const details = within(note).getByRole("button", { name: "Details" });
        assert.strictEqual(details.getAttribute("aria-expanded"), "false");
        assert.match(note.textContent, /^Not in GEXF: node label color not writtenDetails$/);
        assert.isNull(within(note).queryByRole("list"));

        await userEvent.click(page.elementLocator(note).getByRole("button", { name: "Details", exact: true }));
        assert.strictEqual(details.getAttribute("aria-expanded"), "true");
        assert.match(within(note).getByRole("list").textContent, /Node label color not written/);
    });
});
