/**
 * The tier 1 tasks the inspector delivers, on the REAL graphty-element: T6 (read what loaded),
 * the inspector half of T12 (a picked node opens on Values; Degree lists its neighbors by name,
 * strongest first, by mouse and by keyboard) and of T7 and T8 (a measure row's top 10 and Rerun,
 * a grouping run's summary and groups, Why this look naming the run that won color). Every
 * assertion reads what the element reports, never pixels.
 *
 * Picking a find result and Analyze > Run are other packages' doors; until they land, the walk
 * calls the element verbs those doors call (`selection.apply`, `runs.start`).
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { type GraphSession, RESULT_SHAPE_CONTRACTS } from "@graphty/graphty-element/session";
import { assert, beforeAll, describe, it } from "vitest";
import { type Locator, page, userEvent } from "vitest/browser";

import { withoutFeatures } from "../../../test/features";
import { measureSurface } from "../../../test/input-rules";
import { act, render, screen, waitFor, type Within, within } from "../../../test/test-utils";
import { INSPECTOR_TITLE_ID } from "../../frame/focus";
import { createWorkspaceStore, type WorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";

/** Two rings of six joined by one bridge; each node labeled, each edge weighted. */
const NODES = Array.from({ length: 12 }, (_, i) => ({ id: `n${String(i)}`, label: `Node ${String(i)}` }));
const ring = (from: number): { source: string; target: string; weight: number }[] =>
    Array.from({ length: 6 }, (_, i) => ({
        source: `n${String(from + i)}`,
        target: `n${String(from + ((i + 1) % 6))}`,
        weight: i + 1,
    }));
const EDGES = [...ring(0), ...ring(6), { source: "n0", target: "n6", weight: 9 }];

/**
 * The workspace with a project open, once the element's session has come up.
 * @returns the session and the store.
 */
async function openWorkspace(): Promise<{ session: GraphSession; store: WorkspaceStore }> {
    const store = createWorkspaceStore({ project: { name: "Two rings", id: 1 } });
    render(<Workspace store={store} />);
    let session: GraphSession | undefined;
    await waitFor(() => {
        session = document.querySelector("graphty-element")?.session;
        assert.isDefined(session);
    });
    if (session === undefined) {
        throw new Error("the element never came up");
    }
    return { session, store };
}

/**
 * The workspace holding the two rings, named by their labels.
 * @returns the session and the store.
 */
async function openRings(): Promise<{ session: GraphSession; store: WorkspaceStore }> {
    const opened = await openWorkspace();
    await opened.session.config.set({ data: { knownFields: { nodeLabelPath: "label" } } });
    await opened.session.data.addNodes(NODES);
    await opened.session.data.addEdges(EDGES);
    return opened;
}

/**
 * Runs an algorithm to the end, as Analyze > Run does.
 * @param session - the session.
 * @param algorithm - its key.
 * @returns the run's id.
 */
async function runToEnd(session: GraphSession, algorithm: string): Promise<string> {
    const run = session.runs.start(algorithm);
    await act(async () => {
        await run;
        await session.styles.settled();
    });
    return run.id;
}

/**
 * Selects one node, as picking it on the canvas or in the find list does.
 * @param session - the session.
 * @param id - the node.
 */
async function pick(session: GraphSession, id: string): Promise<void> {
    await act(async () => {
        await session.selection.apply({ nodes: [id] });
    });
}

/**
 * The rows of a section that are links, leaving out the section's own open-and-close toggle.
 * @param section - the section.
 * @returns the rows.
 */
const rowButtons = (section: HTMLElement): HTMLElement[] =>
    within(section)
        .getAllByRole("button")
        .filter(
            (button) =>
                !button.hasAttribute("aria-expanded") &&
                button.textContent !== "Filter to neighbors" &&
                !(button.textContent ?? "").startsWith("Back to "),
        );

/**
 * The inspector region.
 * @returns queries scoped to it.
 */
const inspector = (): Within => within(screen.getByRole("complementary", { name: "Inspector" }));

/**
 * The run's status bar: the inspector's one status line drawn on screen. The others are spoken
 * only (a table's count, a discarded edit's note).
 * @returns the bar.
 */
function runBar(): HTMLElement {
    const bars = inspector()
        .getAllByRole("status")
        .filter((status: HTMLElement) => !status.classList.contains("mantine-VisuallyHidden-root"));
    assert.lengthOf(bars, 1, "one run status bar");
    return bars[0];
}

/**
 * Every reachable control's accessible name in the inspector, so a test can check that no two
 * share one.
 * @returns the names.
 */
const controlNames = (): string[] =>
    ["button", "tab", "checkbox"]
        .flatMap((role) => inspector().queryAllByRole(role))
        .map((control) => control.getAttribute("aria-label") ?? control.textContent);

describe("tier 1 tasks in the inspector, on the real element", () => {
    // Style panel v2 (the style-panel-v2 experiment) replaces the Graph settings and Style tab bodies these tests drive.
    withoutFeatures(["style-panel-v2"]);
    beforeAll(async () => {
        await page.viewport(1366, 768);
    });

    it("T6: the graph's Overview shows the element's counts for karate", async () => {
        const { session } = await openWorkspace();
        await session.data.import({ config: { url: "/samples/karate.gml" } });
        assert.equal(session.data.statistics().nodeCount, 34);
        const statistics = session.data.statistics();

        await waitFor(() => {
            assert.include(inspector().getByRole("group", { name: "Nodes" }).textContent, "34");
        });
        assert.include(inspector().getByRole("group", { name: "Edges" }).textContent, String(statistics.edgeCount));
        assert.include(inspector().getByRole("group", { name: "Direction" }).textContent, "Undirected");
        assert.include(
            inspector().getByRole("group", { name: "Components" }).textContent,
            String(statistics.components.count),
        );
        // The header names the source once.
        assert.isNotNull(await inspector().findByRole("button", { name: "From karate.gml" }));
    });

    it("T12: a picked node opens on Values, and Degree lists its neighbors in name order, each with its tie", async () => {
        const { session } = await openRings();
        await pick(session, "n0");

        const values = await inspector().findByRole("tab", { name: "Values" });
        assert.equal(values.getAttribute("aria-selected"), "true");
        await userEvent.click(inspector().getByRole("button", { name: /Degree/ }));

        const list = await inspector().findByRole("group", { name: "Node 0 and 3 connections" });
        const rows = rowButtons(list);
        // In name order, as two hops list them; each tie value beside its name.
        assert.deepEqual(
            rows.map((row) => row.textContent),
            ["Node 11", "Node 56", "Node 69"],
        );
        await userEvent.click(rows[1]);
        await waitFor(() => {
            assert.deepEqual([...session.selection.nodes], ["n5"]);
        });
    });

    it("T12 from the Neighborhood command: one node selected opens the same neighbor list by name", async () => {
        const { session } = await openRings();
        await pick(session, "n0");

        // The node's own menu in the inspector, where the Neighborhood command lives.
        await userEvent.click(await inspector().findByRole("button", { name: "Node actions" }));
        await userEvent.click(page.getByRole("menuitem", { name: /^Neighborhood/ }));
        const list = await inspector().findByRole("group", { name: "Node 0 and 3 connections" });
        assert.deepEqual(
            rowButtons(list).map((row) => row.textContent),
            ["Node 11", "Node 56", "Node 69"],
        );
    });

    it("T12 by keyboard only: Degree, the neighbor names, and Esc back to the node", async () => {
        const { session } = await openRings();
        await pick(session, "n0");

        inspector()
            .getByRole("button", { name: /Degree/ })
            .focus();
        await userEvent.keyboard("{Enter}");
        const list = await inspector().findByRole("group", { name: "Node 0 and 3 connections" });
        // Focus lands on the Hops field, not a neighbor row and not the whole list.
        assert.equal(document.activeElement, within(list).getByRole("spinbutton", { name: "Hops" }));

        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.deepEqual([...session.selection.nodes], ["n0"]);
        });
        // Focus is back on Degree, so Enter opens the list again with no mouse.
        await waitFor(() => {
            assert.equal(document.activeElement, inspector().getByRole("button", { name: /Degree/ }));
        });
        await userEvent.keyboard("{Enter}");
        const again = await inspector().findByRole("group", { name: "Node 0 and 3 connections" });
        const first = rowButtons(again)[0];
        await waitFor(() => {
            assert.equal(document.activeElement, within(again).getByRole("spinbutton", { name: "Hops" }));
        });
        // Enter on a name picks that node.
        first.focus();
        await userEvent.keyboard("{Enter}");
        await waitFor(() => {
            assert.deepEqual([...session.selection.nodes], ["n1"]);
        });
    });

    it("T12 on a directed graph: the arrow keys change Follow and focus stays on Follow, Hops unchanged", async () => {
        const { session } = await openRings();
        await session.config.set({ data: { directed: true } });
        await pick(session, "n0");

        inspector()
            .getByRole("button", { name: /Degree/ })
            .focus();
        await userEvent.keyboard("{Enter}");
        const follow = await inspector().findByRole("radiogroup", { name: "Follow" });
        within(follow).getByRole("radio", { checked: true }).focus();
        await userEvent.keyboard("{ArrowRight}");
        await waitFor(() => {
            assert.equal(within(follow).getByRole("radio", { checked: true }).getAttribute("value"), "out");
        });
        await userEvent.keyboard("{ArrowRight}");
        // Each change reselects and relists; focus must follow neither into Hops nor off the list.
        await waitFor(() => {
            const now = inspector().getByRole("radiogroup", { name: "Follow" });
            assert.equal(within(now).getByRole("radio", { checked: true }).getAttribute("value"), "in");
            assert.equal(document.activeElement, within(now).getByRole("radio", { checked: true }));
        });
        assert.equal(inspector().getByRole("spinbutton", { name: "Hops" }).getAttribute("aria-valuenow"), "1");
    });

    it("T12 meets the input rules: Hops and Follow each carry their name once, in the small label above", async () => {
        const { session } = await openRings();
        await session.config.set({ data: { directed: true } });
        await pick(session, "n0");
        await userEvent.click(inspector().getByRole("button", { name: /Degree/ }));
        const list = await inspector().findByRole("group", { name: "Node 0 and 3 connections" });
        const hops = within(list).getByRole("spinbutton", { name: "Hops" });
        const follow = within(list).getByRole("radiogroup", { name: "Follow" });

        const measured = measureSurface(list);
        assert.isEmpty(measured.labelsLeftOfInput);
        assert.isEmpty(measured.unnamedIconButtons);
        for (const [control, word] of [
            [hops, "Hops"],
            [follow, "Follow"],
        ] as const) {
            // The name is the row's one caption, and the caption ends at or above the control's top.
            const row = control.closest<HTMLElement>("[data-testid=field-row]");
            assert.isNotNull(row, `${word} sits in a field row`);
            const captions = [...(row?.querySelectorAll<HTMLElement>("[data-testid=field-row-caption]") ?? [])];
            assert.deepEqual(
                captions.map((caption) => caption.textContent),
                [word],
            );
            assert.isAtMost(
                captions[0].getBoundingClientRect().bottom,
                control.getBoundingClientRect().top + 1,
                `${word}'s label sits above its control`,
            );
        }

        // Follow still changes the walk.
        await userEvent.click(page.elementLocator(follow).getByText("Out", { exact: true }));
        await waitFor(() => {
            const now = inspector().getByRole("radiogroup", { name: "Follow" });
            assert.equal(within(now).getByRole("radio", { checked: true }).getAttribute("value"), "out");
        });
    });

    it("T12 on a directed graph: Filter to neighbors with Follow Out keeps the outgoing neighbors only", async () => {
        const { session } = await openRings();
        await session.config.set({ data: { directed: true } });
        await pick(session, "n0");
        await userEvent.click(inspector().getByRole("button", { name: /Degree/ }));
        const follow = await inspector().findByRole("radiogroup", { name: "Follow" });
        await userEvent.click(page.elementLocator(follow).getByText("Out", { exact: true }));
        await waitFor(() => {
            const now = inspector().getByRole("radiogroup", { name: "Follow" });
            assert.equal(within(now).getByRole("radio", { checked: true }).getAttribute("value"), "out");
        });

        await userEvent.click(inspector().getByRole("button", { name: "Filter to neighbors" }));
        // n0 points at n1 and n6; n5 points at n0, so it is left out.
        await waitFor(() => {
            const shown = session.data
                .nodes()
                .filter((node) => session.visibility.isVisible(node.id))
                .map((node) => String(node.id));
            assert.sameMembers(shown, ["n0", "n1", "n6"]);
        });
    });

    it("T12 from the find box: a pick moves focus to the inspector's title, not a value row", async () => {
        const { session } = await openRings();
        await userEvent.type(page.getByRole("combobox", { name: "Find", exact: true }), "Node 0");
        // The node first, then the edges named by it.
        await screen.findAllByRole("option", { name: /Node 0/ });
        await userEvent.keyboard("{Enter}");
        await waitFor(() => {
            assert.deepEqual([...session.selection.nodes], ["n0"]);
        });
        // The title that names the pick, not Degree: a ring on a value row reads as chosen, and
        // Enter there would open the neighbors.
        await waitFor(() => {
            assert.equal(document.activeElement, document.getElementById(INSPECTOR_TITLE_ID));
        });
        // A heading, not a link: no underline. It draws the shared focus ring, so a keyboard reader
        // sees where the next key goes (WCAG 2.4.7; FocusRings.real-element.test.tsx measures it).
        const title = inspector().getByRole("heading", { level: 2, name: "Node 0" });
        assert.equal(title, document.activeElement);
        assert.equal(getComputedStyle(title).textDecorationLine, "none");
        assert.equal(getComputedStyle(title).outlineStyle, "solid");
        await userEvent.keyboard("{Enter}");
        assert.isNull(inspector().queryByRole("group", { name: "Node 0 and 3 connections" }));
    });

    it("T12 from the find box: an edge picked with Down and Enter moves focus to the inspector's title", async () => {
        const { session } = await openRings();
        const box = screen.getByRole("combobox", { name: "Find" });
        await userEvent.type(page.getByRole("combobox", { name: "Find", exact: true }), "Node 0");
        // The node first, then the edges named by it: Down to the first edge.
        await screen.findByRole("option", { name: /Node 0 -> Node 1/ });
        const options = screen.getAllByRole("option");
        const at = options.findIndex((option) => / -> /.test(option.textContent));
        assert.isAbove(at, 0);
        await userEvent.keyboard("{ArrowDown}".repeat(at + 1));
        await userEvent.keyboard("{Enter}");
        await waitFor(() => {
            assert.equal(session.selection.edges.length, 1);
        });
        await waitFor(() => {
            assert.equal(document.activeElement, document.getElementById(INSPECTOR_TITLE_ID));
        });
        // A following "/" goes to the find box as the shortcut, not as a typed slash.
        await userEvent.keyboard("/");
        await waitFor(() => {
            assert.equal(document.activeElement, box);
        });
        assert.equal((box as HTMLInputElement).value, "");
    });

    it("T7: a measure row shows its top 10, a node its rank, and Rerun revises the same row", async () => {
        const { session, store } = await openRings();
        const id = await runToEnd(session, "pagerank");

        await pick(session, "n0");
        // A run is named by its method.
        const label = "PageRank";
        const rank = await inspector().findByRole("group", { name: label });
        assert.match(rank.textContent ?? "", /#\d+ of 12/);

        // Opened from Why this look, the Color line (named for the style tree row PageRank's
        // layer sits in) opens that row.
        await userEvent.click(inspector().getByRole("tab", { name: "Style" }));
        const lines: HTMLElement[] = await inspector().findAllByTestId("why-line");
        const line = lines.find((why) => why.textContent.includes("Color"));
        if (line === undefined) {
            throw new Error("no Why this look line for Color");
        }
        await userEvent.click(page.elementLocator(line).getByRole("button"));
        await waitFor(() => {
            assert.equal(store.get().inspected?.kind, "layer-row");
        });

        // PageRank's run row is a Measure, not Groups.
        act(() => {
            store.set({ inspected: { kind: "measure-row", id }, tabs: { "measure-row": "values" } });
        });
        assert.isNotNull(await inspector().findByText("Measure"));
        assert.isNull(inspector().queryByText("Groups"));
        const top = await inspector().findByRole("group", { name: "Top 10" });
        assert.isAtMost(rowButtons(top).length, 10);
        assert.isAbove(rowButtons(top).length, 0);

        const madeWith = inspector().getByRole("group", { name: "Made with" });
        const field = within(madeWith).getByRole("spinbutton", { name: /^Damping factor(,|$)/ });
        const before = field.getAttribute("value");
        await userEvent.clear(page.elementLocator(madeWith).getByRole("spinbutton", { name: /^Damping factor(,|$)/ }));
        await userEvent.type(
            page.elementLocator(madeWith).getByRole("spinbutton", { name: /^Damping factor(,|$)/ }),
            "0.5{Enter}",
        );
        // Revert drops the change: the bar goes and the field shows the run's value again.
        await userEvent.click(await inspector().findByRole("button", { name: "Revert" }));
        await waitFor(() => {
            assert.equal(runBar().textContent, "");
        });
        assert.equal(
            within(inspector().getByRole("group", { name: "Made with" }))
                .getByRole("spinbutton", { name: /^Damping factor(,|$)/ })
                .getAttribute("value"),
            before,
        );

        const again = page
            .elementLocator(inspector().getByRole("group", { name: "Made with" }))
            .getByRole("spinbutton", { name: /^Damping factor(,|$)/ });
        await userEvent.clear(again);
        await userEvent.type(again, "0.5{Enter}");
        await waitFor(() => {
            assert.include(runBar().textContent, "Settings changed since the run");
        });
        await userEvent.click(inspector().getByRole("button", { name: "Rerun" }));

        await waitFor(() => {
            const runs = session.runs.list().filter((run) => run.algorithm === "pagerank");
            assert.lengthOf(runs, 1);
            assert.equal(runs[0].status, "succeeded");
            assert.include(Object.values(runs[0].params), 0.5);
        });
        assert.equal(runBar().textContent, "");
        // The bar and its Rerun are gone; focus is on the inspector's title, not the page.
        assert.equal(document.activeElement, document.getElementById(INSPECTOR_TITLE_ID));
    });

    it("T8: Louvain's row shows its groups, a group its members, and Why this look names it for Color", async () => {
        const { session, store } = await openRings();
        await runToEnd(session, "betweenness");
        const id = await runToEnd(session, "louvain");

        await pick(session, "n3");
        await userEvent.click(await inspector().findByRole("tab", { name: "Style" }));
        // The Color line is named for the style tree row Louvain's layer sits in.
        const why: HTMLElement[] = await inspector().findAllByTestId("why-line");
        const louvain = why.find((line) => line.textContent.includes("Color"));
        if (louvain === undefined) {
            throw new Error("no Why this look line for Color");
        }
        // The line and the header each show the color Louvain painted.
        assert.isNotNull(louvain.querySelector(".mantine-ColorSwatch-root"));
        assert.isNotNull(
            screen
                .getByRole("complementary", { name: "Inspector" })
                .querySelector("[data-inspected] .mantine-ColorSwatch-root"),
        );
        // The line's name opens the layer that paints n3, then Louvain's row shows its groups.
        await userEvent.click(page.elementLocator(louvain).getByRole("button"));
        const painter = session.styles.explain({ node: "n3" }).channels.find((c) => c.channel === "node.color");
        // On its Style tab: the line is about the layer's look.
        assert.deepEqual(store.get().inspected, {
            kind: "layer-row",
            id: session.styles.get(painter?.layerId ?? "")?.row ?? painter?.layerId,
            tab: "style",
        });
        act(() => {
            store.set({ inspected: { kind: "run-row", id } });
        });
        await userEvent.click(await inspector().findByRole("tab", { name: "Values" }));
        const groups = Number(inspector().getByRole("group", { name: "Groups" }).textContent?.replace(/\D/g, ""));
        assert.equal(groups, session.runs.get(id)?.result?.summary().groups?.length);

        const sizes = inspector().getByRole("group", { name: "Sizes" });
        await userEvent.click(rowButtons(sizes)[0]);
        // A group row opens on Style; its size is on Values.
        await userEvent.click(await inspector().findByRole("tab", { name: "Values" }));
        const members = await inspector().findByRole("button", { name: /^Size/ });
        await userEvent.click(members);
        await waitFor(() => {
            assert.isAbove(session.selection.nodes.length, 1);
            // The selection change closed the row: the inspector shows the selection.
            assert.isNull(store.get().inspected);
        });
    });

    it("an edge, an attribute, the Everything row and a group's members each show the element's values", async () => {
        const { session, store } = await openRings();
        const id = await runToEnd(session, "louvain");

        // An edge: its two ends, each selecting its node, and the file's weight.
        const bridge = session.data.edges().find((edge) => edge.source === "n0" && edge.target === "n6");
        if (bridge === undefined) {
            throw new Error("the bridge edge is missing");
        }
        await act(async () => {
            await session.selection.apply({ edges: [bridge.id] });
        });
        assert.include((await inspector().findByRole("button", { name: /^From/ })).textContent, "n0");
        assert.include(inspector().getByRole("button", { name: /^To/ }).textContent, "n6");
        assert.include(inspector().getByRole("group", { name: "weight" }).textContent, "9");
        assert.deepEqual(controlNames(), [...new Set(controlNames())]);

        // An attribute: its table and completeness.
        act(() => {
            session.selection.clear();
        });
        act(() => {
            store.set({ inspected: { kind: "attribute", id: "data.label" } });
        });
        assert.include((await inspector().findByRole("group", { name: "Table" })).textContent, "Nodes");
        assert.include(inspector().getByRole("group", { name: "Has a value" }).textContent, "100%");

        // The Everything row: the same structure as every layer, its counts the element's.
        act(() => {
            store.set({ inspected: { kind: "everything-row" }, tabs: { "everything-row": "values" } });
        });
        const covers = await inspector().findByRole("group", { name: "Covers" });
        assert.include(within(covers).getByRole("group", { name: "Matched nodes" }).textContent, "12");

        // A group row: its members are the nodes Louvain put in that group, each called by its
        // label ("Node 0"), not its id ("n0").
        const group = session.runs.get(id)?.result?.summary().groups?.[0];
        if (group === undefined) {
            throw new Error("Louvain found no groups");
        }
        act(() => {
            store.set({
                inspected: { kind: "group-row", id: JSON.stringify([id, group.group]) },
                tabs: { "group-row": "values" },
            });
        });
        const members = await inspector().findByRole("group", { name: "Members" });
        const names = rowButtons(members).map((row) => row.textContent);
        assert.lengthOf(names, Math.min(10, group.size));
        const louvain = session.runs.get(id);
        const field = louvain === undefined ? null : RESULT_SHAPE_CONTRACTS[louvain.shape].primaryField;
        assert.isNotNull(field);
        const inGroup = new Set(
            session.data
                .nodes()
                .filter((node) => louvain?.result?.node(node.id)?.[field ?? ""] === group.group)
                .map((node) => session.data.name(node.id)),
        );
        for (const name of names) {
            assert.match(name ?? "", /^Node \d+$/);
            assert.isTrue(inGroup.has(name ?? ""), `${name ?? ""} is in the group`);
        }
        assert.deepEqual(controlNames(), [...new Set(controlNames())]);

        // The run row and a neighborhood: no two reachable controls share a name.
        act(() => {
            store.set({ inspected: { kind: "run-row", id }, tabs: { "run-row": "values" } });
        });
        await inspector().findByRole("group", { name: "Sizes" });
        assert.deepEqual(controlNames(), [...new Set(controlNames())]);
        await pick(session, "n0");
        await userEvent.click(await inspector().findByRole("button", { name: /Degree/ }));
        await inspector().findByRole("group", { name: "Node 0 and 3 connections" });
        assert.deepEqual(controlNames(), [...new Set(controlNames())]);
    });

    it("every fixed row has a Style: the Selection's highlight, a group's color, a run opening on Style", async () => {
        const { session, store } = await openRings();
        const id = await runToEnd(session, "louvain");

        // The Selection row: Highlight > Color writes the element's selectionStyle.
        act(() => {
            store.set({ inspected: { kind: "selection-row", id: "selection" } });
        });
        const highlight = await inspector().findByRole("group", { name: "Highlight" });
        const hex = page
            .elementLocator(highlight)
            .getByRole("group", { name: "Nodes", exact: true })
            .getByRole("textbox", { name: /Color/ });
        await userEvent.clear(hex);
        await userEvent.type(hex, "FF0000{Enter}");
        await waitFor(() => {
            assert.equal(session.config.selectionStyle.color.toUpperCase(), "#FF0000");
        });

        // A group row opens on Style; its Fill paints that group only.
        const groups = session.runs.get(id)?.result?.summary().groups ?? [];
        assert.isAtLeast(groups.length, 2, "Louvain split the two rings");
        const [first, second] = groups;
        const louvain = session.runs.get(id);
        const field = louvain === undefined ? "" : (RESULT_SHAPE_CONTRACTS[louvain.shape].primaryField ?? "");
        const memberOf = (group: string | number): string => {
            const node = session.data.nodes().find((n) => louvain?.result?.node(n.id)?.[field] === group);
            if (node === undefined) {
                throw new Error(`no node in group ${String(group)}`);
            }
            return String(node.id);
        };
        const inFirst = memberOf(first.group);
        const inSecond = memberOf(second.group);
        const colorOf = (node: string): string | undefined =>
            session.styles.explain({ node }).merged["node.color"]?.hex.slice(0, 7).toLowerCase();
        const citesRun = (node: string): boolean => {
            const painter = session.styles.explain({ node }).channels.find((c) => c.channel === "node.color");
            return painter !== undefined && session.runs.bindings(id).includes(painter.layerId);
        };
        assert.isTrue(citesRun(inFirst) && citesRun(inSecond), "the run paints both groups");
        const otherBefore = colorOf(inSecond);
        act(() => {
            store.set({ inspected: { kind: "group-row", id: JSON.stringify([id, first.group]) } });
        });
        // The group's Style: its own detail, every property its run varies by group (color here).
        const fill = await inspector().findByRole("group", { name: / properties$/ });
        const fillHex = (): Locator => page.elementLocator(fill).getByRole("textbox", { name: /color/i });
        await userEvent.clear(fillHex());
        await userEvent.type(fillHex(), "123456{Enter}");
        await act(async () => {
            await session.styles.settled();
        });
        await waitFor(() => {
            assert.equal(colorOf(inFirst), "#123456");
        });
        assert.equal(colorOf(inSecond), otherBefore, "another group keeps its color");

        // The run's row opens on Style the first time.
        act(() => {
            store.set({ inspected: { kind: "run-row", id } });
        });
        await waitFor(() => {
            assert.equal(inspector().getByRole("tab", { selected: true }).textContent, "Style");
        });
    });
});
