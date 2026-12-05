/**
 * The Data place's left sidebar on the REAL graphty-element: Sources rows with node and edge
 * chips and their menu, the Fields dropdowns (each change one undo step the element records), the
 * kinds of an event table's two ends, and the Data source condition that appears with a second
 * source. Every change is made by real input; every assertion reads the element or what is drawn.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession } from "@graphty/graphty-element/session";
import { assert, beforeAll, describe, it } from "vitest";
import { type Locator, page, userEvent } from "vitest/browser";

import football from "../../../../public/samples/football.gml?raw";
import { openColumnMenu } from "../../../test/column-header";
import { withFeatures } from "../../../test/features";
import { render, screen, waitFor, type Within, within } from "../../../test/test-utils";
import { createWorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";
import { AUTH_LOG_CSV, HOSTS_CSV } from "../fixtures";

// Every experiment stays off here.
withFeatures([]);

/**
 * Renders the workspace on the Data place with a project open and waits for the session.
 * @returns the session.
 */
async function openDataPlace(): Promise<GraphSession> {
    const store = createWorkspaceStore({ project: { name: "Auth", id: 1 }, place: "data" });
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
 * Drops files as the browser does, on the window. A synthetic DragEvent, the one exception to
 * real input here: a page cannot start a drag of a file from the operating system.
 * @param files - the files.
 */
function drop(...files: File[]): void {
    const dataTransfer = new DataTransfer();
    for (const file of files) {
        dataTransfer.items.add(file);
    }
    for (const type of ["dragover", "drop"]) {
        globalThis.dispatchEvent(new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true }));
    }
}

/**
 * Queries inside the Data place: a maximized table dock shows another Sources list and Fields
 * section beside the table.
 * @returns the queries.
 */
const place = (): Within => within(screen.getByRole("region", { name: "Data place" }));

/**
 * The Data place's Fields: each load's section, on the Sources tab.
 * @returns the sections.
 */
const fieldsGroup = (): HTMLElement => {
    const sections = screen
        .getByRole("region", { name: "Data place" })
        .querySelector<HTMLElement>(".dp-source-sections");
    if (sections === null) {
        throw new Error("no load sections in the Data place");
    }
    return sections;
};

/**
 * Picks an option of a Fields dropdown by clicking it open and clicking the option.
 * @param label - the dropdown's label.
 * @param option - the option's text.
 */
async function pick(label: string, option: string): Promise<void> {
    await userEvent.click(page.elementLocator(fieldsGroup()).getByRole("combobox", { name: label, exact: true }));
    await userEvent.click(page.getByRole("option", { name: option, exact: true }));
}

/**
 * The value a Fields dropdown shows.
 * @param label - the dropdown's label.
 * @returns its text.
 */
const shown = (label: string): string =>
    within(fieldsGroup()).getByRole<HTMLInputElement>("combobox", { name: label }).value;

/**
 * The choice a Fields grouped-buttons row shows.
 * @param label - the group's name.
 * @returns the chosen value.
 */
const chosen = (label: string): string | undefined =>
    within(fieldsGroup()).getByRole("radiogroup", { name: label }).querySelector<HTMLInputElement>("input:checked")
        ?.value;

/**
 * Picks a choice of a grouped-buttons row by clicking its button.
 * @param label - the group's name.
 * @param option - the choice's words.
 * @param within - where the row is, Fields by default.
 */
async function choose(label: string, option: string, within: HTMLElement = fieldsGroup()): Promise<void> {
    await userEvent.click(
        page
            .elementLocator(within)
            .getByRole("radiogroup", { name: label, exact: true })
            .getByText(option, { exact: true }),
    );
}

/**
 * Opens a source's Read as pop-over from its entry's "...".
 * @param name - the source's name.
 * @returns the pop-over.
 */
async function openReadAs(name: string): Promise<HTMLElement> {
    const row = await place().findByRole("listitem", { name });
    await userEvent.hover(row);
    await userEvent.click(page.elementLocator(row).getByRole("button", { name: `${name} menu`, exact: true }));
    await userEvent.click(page.getByRole("menuitem", { name: "Read as...", exact: true }));
    return screen.findByRole("dialog", { name: `Read ${name} as` });
}

/**
 * The value a Read as drop-down shows.
 * @param panel - the Read as pop-over.
 * @param label - the drop-down's label.
 * @returns its text.
 */
const readAs = (panel: HTMLElement, label: string): string =>
    within(panel).getByRole<HTMLInputElement>("combobox", { name: label }).value;

/**
 * Adds a field from a side's "+" as a reader does: "+", the kind, then a column from the submenu that
 * opens.
 * @param side - node or edge.
 * @param kind - the kind of field, as "+" lists it.
 * @param column - the column.
 */
async function addField(side: "node" | "edge", kind: string, column: string): Promise<void> {
    await userEvent.click(
        page.elementLocator(fieldsGroup()).getByRole("button", { name: `Add to ${side} attributes`, exact: true }),
    );
    // No obvious column for these: the kind opens a submenu of its columns.
    await userEvent.hover(page.getByRole("menuitem", { name: kind, exact: true }));
    await userEvent.click(page.getByRole("menuitem", { name: column, exact: true }));
}

/**
 * Drops the auth log, whose ends the element cannot find from its values, and reads it as edges
 * from user to host in Fields, as a reader does.
 * @param session - the session.
 */
async function loadLog(session: GraphSession): Promise<void> {
    drop(new File([AUTH_LOG_CSV], "auth-log.csv"));
    await waitFor(() => {
        assert.equal(chosen("Rows are"), "edges");
    });
    await pick("Source", "user");
    await pick("Target", "host");
    await waitFor(() => {
        assert.lengthOf(session.data.edges(), 4);
        // Read, the ends leave the entry for its Read as pop-over.
        assert.isNull(within(fieldsGroup()).queryByRole("combobox", { name: "Source" }));
    });
}

describe("the Data place's sidebar on the real element", () => {
    beforeAll(async () => {
        await page.viewport(1366, 900);
    });

    it("lists a source with its counts, its special fields, and no list of other fields", async () => {
        const session = await openDataPlace();
        await loadLog(session);

        // The place hears the load after the frame that draws it (`afterFrame`): read the entry once
        // it is the loaded source's, not the staged one shown before.
        const row = await waitFor(() => {
            const item = place().getByRole("listitem", { name: "auth-log.csv" });
            assert.isNotNull(item.getAttribute("data-source"), "the entry is the loaded source's");
            return item;
        });
        const [source] = session.data.sources();
        const panel = await openReadAs("auth-log.csv");
        assert.equal(readAs(panel, "Source"), "user");
        assert.equal(readAs(panel, "Target"), "host");
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.isNull(screen.queryByRole("dialog", { name: "Read auth-log.csv as" }));
        });
        // The kinds of the ends are not set, so they are not listed: "+" offers them.
        assert.isNull(within(fieldsGroup()).queryByRole("combobox", { name: "Kind of source" }));
        assert.isNull(screen.queryByRole("tree", { name: "Attributes" }));
        // The section names the load it edits, and shows only that load's edge rows, under an edge chip.
        const fields = fieldsGroup();
        assert.include(fields.textContent, "auth-log.csv");
        assert.isNotNull(fields.querySelector('[data-kind="edge"]'));
        assert.isNull(fields.querySelector('[data-kind="node"]'));
        within(fields).getByRole("button", { name: "Add to edge attributes" });
        assert.isNull(within(fields).queryByRole("button", { name: "Add to node attributes" }));
        // Closed, the entry names its counts with their units.
        const header = row.querySelector<HTMLElement>("[aria-expanded=true]");
        assert.isNotNull(header, "the picked source's entry is open");
        if (header !== null) {
            await userEvent.click(page.elementLocator(row).getByCss("[aria-expanded=true]").first());
        }
        await waitFor(() => {
            assert.strictEqual(
                row.querySelector("[data-testid=control-section-summary]")?.textContent,
                `${String(source.counts.nodes)} nodes, ${String(source.counts.edges)} edges`,
            );
        });
    });

    it("labels a graph file's node and edge pills Nodes and Edges, with Edges there though its edges carry no columns", async () => {
        const session = await openDataPlace();
        await session.data.import({ type: "gml", name: "football.gml", config: { data: football } });
        const [source] = session.data.sources();
        assert.isAbove(source.counts.edges, 0);
        // College football's edges have no columns of their own.
        assert.isFalse(session.data.attributes().some((a) => a.kind === "edge"));
        await waitFor(() => {
            within(fieldsGroup()).getByText("Nodes", { exact: true });
            within(fieldsGroup()).getByText("Edges", { exact: true });
        });
        const nodes = within(fieldsGroup()).getByText("Nodes", { exact: true });
        const edges = within(fieldsGroup()).getByText("Edges", { exact: true });
        const nodeChip = fieldsGroup().querySelector<HTMLElement>('[data-kind="node"]');
        const edgeChip = fieldsGroup().querySelector<HTMLElement>('[data-kind="edge"]');
        assert.isNotNull(nodeChip);
        assert.isNotNull(edgeChip);
        assert.strictEqual(
            nodeChip?.querySelector(".cm-entity-text")?.textContent,
            String(source.counts.nodes),
            "the element's node count",
        );
        assert.strictEqual(
            edgeChip?.querySelector(".cm-entity-text")?.textContent,
            String(source.counts.edges),
            "the element's edge count",
        );
        // Each word sits before its pill, on its row.
        for (const [word, chip] of [
            [nodes, nodeChip],
            [edges, edgeChip],
        ] as const) {
            const w = word.getBoundingClientRect();
            const c = chip?.getBoundingClientRect() ?? w;
            assert.isAtMost(w.right, c.left, "the word before the pill");
            assert.isBelow(Math.abs(w.top + w.height / 2 - (c.top + c.height / 2)), 4, "on one row");
        }
        within(fieldsGroup()).getByRole("button", { name: "Add to node attributes" });
        within(fieldsGroup()).getByRole("button", { name: "Add to edge attributes" });
    });

    it("reads an event table as nodes until the reader says its rows are edges, one undo step", async () => {
        const session = await openDataPlace();
        drop(new File([AUTH_LOG_CSV], "auth-log.csv"));
        await waitFor(() => {
            assert.equal(chosen("Rows are"), "edges");
            assert.lengthOf(session.data.edges(), 0);
        });
        // Back to nodes: the node rows, with no ends to pick.
        await choose("Rows are", "Nodes");
        await waitFor(() => {
            within(fieldsGroup()).getByRole("button", { name: "Add to node attributes" });
        });
        assert.isNull(within(fieldsGroup()).queryByRole("combobox", { name: "Source" }));

        // Edges again, from the Read as pop-over: the ends are asked for in the entry.
        await choose("Rows are", "Edges", await openReadAs("auth-log.csv"));
        const before = session.history.steps.length;
        await pick("Source", "user");
        // One end is held; nothing is read again yet.
        assert.lengthOf(session.data.edges(), 0);
        await pick("Target", "host");
        await waitFor(() => {
            assert.lengthOf(session.data.edges(), 4);
            assert.equal(session.history.steps.length, before + 1);
        });
        const panel = await openReadAs("auth-log.csv");
        await waitFor(() => {
            assert.equal(
                within(panel)
                    .getByRole("radiogroup", { name: "Rows are" })
                    .querySelector<HTMLInputElement>("input:checked")?.value,
                "edges",
            );
        });

        await choose("Rows are", "Nodes", panel);
        await waitFor(() => {
            assert.lengthOf(session.data.edges(), 0);
        });
    });

    it("draws a node column's Role menu as Fields' one list, the current role checked, with no ends", async () => {
        await openDataPlace();
        // The auth log's ends are not found from its values, so it opens in the table as nodes.
        drop(new File([AUTH_LOG_CSV], "auth-log.csv"));
        const label = (await screen.findAllByTestId("data-table-header-label", {})).find(
            (each) => each.textContent === "user",
        );
        const cell = label?.closest<HTMLElement>('[data-testid="data-table-header"]');
        if (cell === null || cell === undefined) {
            throw new Error("no header user");
        }
        await userEvent.click(page.elementLocator(cell).getByRole("button", { name: "Options for user", exact: true }));
        await userEvent.hover(page.getByRole("menuitem", { name: "Role", exact: true }));
        await screen.findByRole("menuitemradio", { name: "None" });
        const radios = screen.getAllByRole("menuitemradio");
        const roles = radios.map((each) => each.textContent);
        assert.includeMembers(roles, ["None", "Id", "Label", "Kind", "Weight", "Time", "Latitude", "City"]);
        assert.notInclude(roles, "Source");
        assert.notInclude(roles, "Target");
        // Exactly one role is checked: the column's own.
        assert.lengthOf(
            radios.filter((each) => each.getAttribute("aria-checked") === "true"),
            1,
        );
        await userEvent.keyboard("{Escape}");
    });

    it("places the nodes from the columns given the X and Y roles in the header's Role menu", async () => {
        const session = await openDataPlace();
        drop(new File(["id,px,py\nalpha,1,2\nbeta,3,4\n"], "points.csv"));
        await waitFor(() => {
            assert.lengthOf(session.data.nodes(), 2);
        });
        for (const [column, role] of [
            ["px", "X"],
            ["py", "Y"],
        ] as const) {
            await openColumnMenu("node", column);
            await userEvent.hover(page.getByRole("menuitem", { name: "Role", exact: true }));
            await userEvent.click(page.getByRole("menuitemradio", { name: role, exact: true }));
        }
        await waitFor(() => {
            const known = session.config.data.knownFields as Record<string, unknown>;
            assert.strictEqual(known.nodeXPath, "px");
            assert.strictEqual(known.nodeYPath, "py");
            const out = { x: 0, y: 0, z: 0 };
            session.positions.read(session.snapshot().ids.indexOf("beta"), out);
            assert.deepEqual([out.x, out.y], [3, 4]);
        });
    });

    it("offers only number columns as the weight", async () => {
        const session = await openDataPlace();
        await loadLog(session);
        await userEvent.click(
            page.elementLocator(fieldsGroup()).getByRole("button", { name: "Add to edge attributes", exact: true }),
        );
        // Two number columns: neither is obvious, so Weight opens a submenu, those first.
        await userEvent.hover(page.getByRole("menuitem", { name: "Weight", exact: true }));
        await screen.findByRole("menuitem", { name: "bytes" });
        const options = screen.getAllByRole("menuitem").map((option) => option.textContent);
        assert.includeMembers(options, ["time", "bytes"]);
        assert.notInclude(options, "user");
        await userEvent.keyboard("{Escape}");
        await userEvent.keyboard("{Escape}");
    });

    it("names a two-file drop after both files", async () => {
        const session = await openDataPlace();
        drop(
            new File([HOSTS_CSV], "hosts.csv"),
            new File(["source,target\nweb1,db1\n"], "logins.csv"),
            new File(["x"], "extra.csv"),
        );
        await screen.findByText("Not added: extra.csv", {});
        await waitFor(() => {
            assert.equal(session.data.sources()[0]?.name, "hosts.csv + logins.csv");
        });
    });

    it('adds a column as the weight from "+" and says a higher weight means farther, each one undo step', async () => {
        const session = await openDataPlace();
        await loadLog(session);
        const steps = (): number => session.history.steps.length;
        const before = steps();

        await addField("edge", "Weight", "bytes");
        await waitFor(() => {
            assert.equal(steps(), before + 1);
            assert.include(
                session.data.attributes().find((a) => a.kind === "edge" && a.name === "bytes")?.roles ?? [],
                "weight",
            );
            assert.equal(shown("Edge weight"), "bytes");
        });

        // Unset, the element's default (not stated) shows as None; its name holds the words on screen.
        assert.equal(chosen("Higher means, edge weight"), "__none__");
        await choose("Higher means, edge weight", "farther");
        await waitFor(() => {
            assert.equal(steps(), before + 2);
            assert.equal(session.config.data.knownFields.edgeWeightMeaning, "distance");
        });

        await session.undo();
        await session.undo();
        await waitFor(() => {
            assert.isNull(within(fieldsGroup()).queryByRole("combobox", { name: "Edge weight" }));
        });
    });

    it("gives the ends kinds by reading the load again, and splits a shared id on request", async () => {
        const session = await openDataPlace();
        await loadLog(session);
        const before = session.history.steps.length;

        await addField("edge", "Kind of source", "user");
        await waitFor(() => {
            assert.equal(session.history.steps.length, before + 1);
            assert.equal(session.data.node("alice")?.kind, "user");
            assert.equal(shown("Kind of source"), "user");
        });
        await addField("edge", "Kind of target", "host");
        // The shared-ids row appears in Read as once the load is read again with both kinds.
        await waitFor(() => {
            assert.isAbove(session.data.lastImport()?.kinds?.sharedIds ?? 0, 0);
        });
        const panel = await openReadAs("auth-log.csv");
        await choose("Shared ids", "Different nodes", panel);
        await waitFor(() => {
            assert.isDefined(session.data.node("user:admin"));
            assert.isDefined(session.data.node("host:admin"));
        });

        await session.undo();
        await waitFor(() => {
            assert.isUndefined(session.data.node("user:admin"));
            assert.isDefined(session.data.node("admin"));
        });
    });

    it("offers the Data source condition only once two sources are loaded", async () => {
        const session = await openDataPlace();
        await loadLog(session);
        // The Filters section's "+" opens a card in the selection workspace; its Value field lists
        // the fields, and no Data source with one load.
        await userEvent.click(await place().findByRole("button", { name: "Add filter" }));
        await userEvent.click(page.getByRole("button", { name: "Value", exact: true }));
        await screen.findAllByRole("option");
        assert.isNull(screen.queryByRole("option", { name: "Data source" }));
        // Escape on a new card with no step leaves no card, and closes the workspace.
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.isNull(document.querySelector(".sel-ws"));
        });

        await session.data.import({ config: { file: new File([HOSTS_CSV], "hosts.csv") } }, { mode: "merge" });
        await place().findByRole("listitem", { name: "hosts.csv" });
        // With two loads, the first "+" is the one under Data sources, for the filters of every load.
        const [plus] = place().getAllByRole("button", { name: "Add filter" });
        await userEvent.click(plus);
        await userEvent.click(page.getByRole("button", { name: "Value", exact: true }));
        await userEvent.click(page.getByRole("option", { name: "Data source", exact: true }));
        const card = await screen.findByRole("group", { name: "Data source values" });
        const [first] = session.data.sources();
        await userEvent.click(
            page
                .elementLocator(card)
                .getByRole("checkbox", { name: new RegExp(`^auth-log\\.csv, ${String(first.counts.nodes)} nodes$`) }),
        );
        // A card is a selection (tier 5): All, then a Keep step on the source, written on Done.
        await userEvent.click(page.getByRole("button", { name: "Done", exact: true }));
        await waitFor(() => {
            const rule = session.visibility.conditions[0]?.rule;
            assert.strictEqual(rule?.kind, "union");
            const step = rule?.kind === "union" ? rule.branches[0]?.steps[0]?.rule : undefined;
            assert.deepInclude(step ?? {}, { kind: "source", sources: [first.key] });
        });
    });

    it("removes a source from its row menu, and renames one in place", async () => {
        const session = await openDataPlace();
        await loadLog(session);
        const row = await place().findByRole("listitem", { name: "auth-log.csv" });

        await userEvent.hover(row);
        await userEvent.click(page.elementLocator(row).getByRole("button", { name: "auth-log.csv menu", exact: true }));
        await userEvent.click(page.getByRole("menuitem", { name: "Rename", exact: true }));
        // The field opens focused on the name.
        const input = await screen.findByRole("textbox", { name: "Source name" });
        await waitFor(() => {
            assert.strictEqual(document.activeElement, input);
        });
        await userEvent.clear(page.getByRole("textbox", { name: "Source name", exact: true }));
        await userEvent.type(page.getByRole("textbox", { name: "Source name", exact: true }), "logins{Enter}");
        await waitFor(() => {
            assert.equal(session.data.sources()[0]?.name, "logins");
        });

        const renamed = await place().findByRole("listitem", { name: "logins" });
        renamed.querySelector("button")?.focus();
        await userEvent.keyboard("{Shift>}{F10}{/Shift}");
        await userEvent.click(page.getByRole("menuitem", { name: "Remove", exact: true }));
        await waitFor(() => {
            assert.lengthOf(session.data.sources(), 0);
        });
    });

    it("names a closed entry's counts in its summary, keeps the name readable, and shows the menu on hover", async () => {
        const session = await openDataPlace();
        const name = "a-node-table-with-a-rather-long-file-name-for-a-narrow-sidebar.csv";
        drop(new File([HOSTS_CSV], name));
        const row: HTMLElement = await place().findByRole("listitem", { name });
        const header = (): HTMLElement | null => row.querySelector<HTMLElement>("[aria-expanded]");
        // A drop takes focus to the new entry's header.
        await waitFor(() => {
            assert.strictEqual(document.activeElement, header());
        });
        const label = row.querySelector<HTMLElement>("[data-testid=control-section-name]");
        assert.isAtLeast(label?.getBoundingClientRect().width ?? 0, 40);
        const { nodes } = session.data.sources()[0].counts;
        // Closed, the entry names its counts, with their units, 0 edges among them.
        const toggle = header();
        assert.isNotNull(toggle);
        if (toggle !== null) {
            await userEvent.click(toggle);
        }
        await waitFor(() => {
            assert.strictEqual(header()?.getAttribute("aria-expanded"), "false");
        });
        const summary = row.querySelector<HTMLElement>("[data-testid=control-section-summary]");
        assert.strictEqual(summary?.textContent, `${String(nodes)} nodes, 0 edges`);

        await userEvent.hover(row);
        const menu = within(row).getByRole("button", { name: `${name} menu` });
        await waitFor(() => {
            assert.isAbove(menu.getBoundingClientRect().width, 0);
            assert.notEqual(getComputedStyle(menu).opacity, "0");
        });
        // The cut name is one hover away in full. The press above shut its tooltip until the pointer
        // comes back to the header, so the pointer leaves it first.
        assert.isAbove(label?.scrollWidth ?? 0, label?.clientWidth ?? Infinity, "the name is cut");
        await userEvent.hover(page.elementLocator(row).getByRole("button", { name: `${name} menu`, exact: true }));
        await userEvent.hover(label ?? row);
        await screen.findByRole("tooltip", { name });
    });

    it("draws a section in Fields for each source, the selected one open, kept across places", async () => {
        const session = await openDataPlace();
        await loadLog(session);
        await session.data.import({ config: { file: new File([HOSTS_CSV], "hosts.csv") } }, { mode: "merge" });
        await place().findByRole("listitem", { name: "hosts.csv" });
        const group = (name: string): HTMLElement => within(fieldsGroup()).getByRole("group", { name });
        await waitFor(() => {
            group("hosts.csv");
            group("auth-log.csv");
        });
        assert.isNotNull(within(group("hosts.csv")).queryByRole("button", { name: "Add to node attributes" }));
        assert.isNull(
            within(group("auth-log.csv")).queryByRole("button", { name: "Add to edge attributes" }),
            "closed",
        );

        const log: HTMLElement = place().getByRole("listitem", { name: "auth-log.csv" });
        const closed = log.querySelector<HTMLElement>("[aria-expanded=false]");
        assert.isNotNull(closed, "auth-log.csv's entry is closed");
        if (closed !== null) {
            await userEvent.click(page.elementLocator(log).getByCss("[aria-expanded=false]").first());
        }
        await waitFor(() => {
            within(group("auth-log.csv")).getByRole("button", { name: "Add to edge attributes" });
        });

        await userEvent.click(page.getByRole("button", { name: "Graph", exact: true }));
        await userEvent.click(page.getByRole("button", { name: "Data", exact: true }));
        const again: HTMLElement = await place().findByRole("listitem", { name: "auth-log.csv" });
        assert.isTrue(again.hasAttribute("data-selected"), "auth-log.csv is still the picked source");
        within(group("auth-log.csv")).getByRole("button", { name: "Add to edge attributes" });
    });

    it("selects a source's nodes from its row menu, and only picks the row on a press", async () => {
        const session = await openDataPlace();
        await loadLog(session);
        await session.data.import({ config: { file: new File([HOSTS_CSV], "hosts.csv") } }, { mode: "merge" });
        const row: HTMLElement = await place().findByRole("listitem", { name: "hosts.csv" });
        const [, hosts] = session.data.sources();

        const log: HTMLElement = place().getByRole("listitem", { name: "auth-log.csv" });
        const closed = log.querySelector<HTMLElement>("[aria-expanded=false]");
        assert.isNotNull(closed, "auth-log.csv's entry is closed");
        if (closed !== null) {
            await userEvent.click(page.elementLocator(log).getByCss("[aria-expanded=false]").first());
        }
        await waitFor(() => {
            assert.include(fieldsGroup().textContent, "auth-log.csv");
        });
        assert.lengthOf(session.selection.nodes, 0, "a press picks the row; it selects nothing");

        await userEvent.hover(row);
        await userEvent.click(page.elementLocator(row).getByRole("button", { name: "hosts.csv menu", exact: true }));
        await userEvent.click(page.getByRole("menuitem", { name: "Select nodes", exact: true }));
        await waitFor(() => {
            assert.sameMembers([...session.selection.nodes], ["web1", "db1"]);
            assert.lengthOf(session.selection.nodes, hosts.counts.nodes);
        });
    });

    it("draws the Sources + items with a glyph and their keys, and says it opens a menu", async () => {
        await openDataPlace();
        const add = await place().findByRole("button", { name: "Add source" });
        assert.equal(add.getAttribute("aria-haspopup"), "menu");
        assert.equal(add.getAttribute("aria-expanded"), "false");
        await userEvent.click(add);
        await waitFor(() => {
            assert.equal(add.getAttribute("aria-expanded"), "true");
        });
        const items = await screen.findAllByRole("menuitem");
        assert.deepEqual(
            items.map((item) => item.textContent),
            ["File...Ctrl+O", "Samples...", "Network data...", "Generator...", "PasteCtrl+V"],
        );
        for (const item of items) {
            assert.isNotNull(item.querySelector("svg"), `${item.textContent ?? ""} has a glyph`);
        }
        assert.equal(items[0]?.getAttribute("aria-keyshortcuts"), "Control+O");
        assert.equal(items[4]?.getAttribute("aria-keyshortcuts"), "Control+V");
        await userEvent.keyboard("{Escape}");
    });

    it("adds a generated graph as a source from Sources + > Generator..., with the parameters set", async () => {
        const session = await openDataPlace();
        await loadLog(session);
        assert.lengthOf(session.data.nodes(), 5);

        await userEvent.click(place().getByRole("button", { name: "Add source" }));
        await userEvent.click(page.getByRole("menuitem", { name: "Generator...", exact: true }));
        const samples = await screen.findByRole("dialog", { name: "Samples" });
        // It opens on graph-samples' generators, and only them.
        assert.deepEqual(
            within(samples)
                .getAllByRole("region")
                .map((section) => section.getAttribute("aria-label")),
            ["Generated"],
        );
        await userEvent.click(page.elementLocator(samples).getByRole("button", { name: "Path", exact: true }));

        const path = await screen.findByRole("dialog", { name: "Path" });
        const count = (): Locator => page.elementLocator(path).getByRole("textbox", { name: "Nodes", exact: true });
        await userEvent.clear(count());
        await userEvent.type(count(), "7");
        await userEvent.click(page.elementLocator(path).getByRole("button", { name: "Generate", exact: true }));

        // A second source beside the log, and its 7 nodes and 6 edges added to the log's 5 and 4.
        await waitFor(() => {
            assert.lengthOf(session.data.sources(), 2);
            assert.lengthOf(session.data.nodes(), 12);
            assert.lengthOf(session.data.edges(), 10);
        });
        const added = session.data.sources()[1]?.name ?? "";
        assert.isNotNull(await place().findByRole("listitem", { name: added }));
    });

    it("adds the graph file at a pasted web address as a source named after the file, from Sources + > Paste", async () => {
        const session = await openDataPlace();
        const address = new URL(`${import.meta.env.BASE_URL}samples/football.gml`, globalThis.location.href).href;
        // The clipboard takes text only while the page has focus: the click on "+" gives it.
        await userEvent.click(await place().findByRole("button", { name: "Add source" }));
        await navigator.clipboard.writeText(`  ${address}\n`);
        await userEvent.click(page.getByRole("menuitem", { name: "Paste", exact: true }));
        await waitFor(() => {
            assert.strictEqual(session.data.sources()[0]?.name, "football.gml");
            assert.lengthOf(session.data.nodes(), 115);
        });
        assert.isNotNull(await place().findByRole("listitem", { name: "football.gml" }));
    });

    it("renames a source on a double-click or F2, and its menu shows F2 by Rename", async () => {
        const session = await openDataPlace();
        await loadLog(session);
        const row = await place().findByRole("listitem", { name: "auth-log.csv" });
        const main = row.querySelector<HTMLElement>("[aria-expanded]");
        assert.isNotNull(main);
        await userEvent.dblClick(page.elementLocator(row).getByCss("[aria-expanded]").first());
        const input = await screen.findByRole("textbox", { name: "Source name" });
        await waitFor(() => {
            assert.strictEqual(document.activeElement, input);
        });
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.isNull(screen.queryByRole("textbox", { name: "Source name" }));
        });

        place().getByRole("listitem", { name: "auth-log.csv" }).querySelector<HTMLElement>("[aria-expanded]")?.focus();
        await userEvent.keyboard("{F2}");
        const again = page.getByRole("textbox", { name: "Source name", exact: true });
        await userEvent.clear(again);
        // Tab commits the name and moves on: the field is no keyboard trap.
        await userEvent.type(again, "logins{Tab}");
        await waitFor(() => {
            assert.equal(session.data.sources()[0]?.name, "logins");
            assert.isNull(screen.queryByRole("textbox", { name: "Source name" }));
        });

        // The place redraws after the frame that shows the new name (`afterFrame`).
        const renamed = await place().findByRole("listitem", { name: "logins" });
        await userEvent.hover(renamed);
        await userEvent.click(page.elementLocator(renamed).getByRole("button", { name: "logins menu", exact: true }));
        const rename = await screen.findByRole("menuitem", { name: "Rename" });
        assert.equal(rename.getAttribute("aria-keyshortcuts"), "F2");
        assert.isNotNull(rename.querySelector("svg"), "Rename has a glyph");
        await userEvent.keyboard("{Escape}");
    });

    it("hands focus to the dialog a + menu item opens, by keyboard", async () => {
        await openDataPlace();
        const add = await place().findByRole("button", { name: "Add source" });
        add.focus();
        await userEvent.keyboard("{Enter}");
        const item = await screen.findByRole("menuitem", { name: "Samples..." });
        for (let step = 0; step < 10 && document.activeElement !== item; step++) {
            await userEvent.keyboard("{ArrowDown}");
        }
        await userEvent.keyboard("{Enter}");
        const dialog = await screen.findByRole("dialog", { name: "Samples" });
        await waitFor(() => {
            assert.isTrue(dialog.contains(document.activeElement), "focus is in the dialog");
        });
        await userEvent.keyboard("{Escape}");
    });
});
