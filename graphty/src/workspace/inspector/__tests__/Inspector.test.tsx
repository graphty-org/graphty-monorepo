/**
 * The inspector against a real graphty-element session with no view (`createGraphSession`):
 * every number it shows is the session's own. A session with no view runs no algorithms, so the
 * run, measure and group views are tested on the real element (`tasks.real-element.test.tsx`).
 */
import {
    createGraphSession,
    type GraphSession,
    GraphtyError,
    type RunExecutionContext,
    type RunOutcome,
} from "@graphty/graphty-element/session";
import { afterEach, assert, describe, it } from "vitest";
import { type Locator, page, userEvent } from "vitest/browser";

import { act, render, screen, waitFor, within } from "../../../test/test-utils";
import { createRegistry } from "../../commands/registry";
import { REGISTRATIONS } from "../../registrations";
import { createWorkspaceStore, type WorkspaceStore } from "../../state/store";
import { makeWorkspaceValue, WorkspaceContext } from "../../state/WorkspaceContext";
import { Inspector } from "../Inspector";
import { formatNumber } from "../words";

/** Two rings of six joined by one bridge; each node labeled, each edge weighted by `shared`. */
const NODES = Array.from({ length: 12 }, (_, i) => ({ id: `n${String(i)}`, label: `Node ${String(i)}` }));
const ring = (from: number): { source: string; target: string; shared: number }[] =>
    Array.from({ length: 6 }, (_, i) => ({
        source: `n${String(from + i)}`,
        target: `n${String(from + ((i + 1) % 6))}`,
        shared: i + 1,
    }));
const EDGES = [...ring(0), ...ring(6), { source: "n0", target: "n6", shared: 9 }];

let session: GraphSession | null = null;

afterEach(() => {
    session?.dispose();
    session = null;
});

/**
 * A session holding the two rings, the inspector rendered on it.
 * @param execute - how the session runs an algorithm; absent, it runs none.
 * @returns the session and the store.
 */
async function renderInspector(
    execute?: (context: RunExecutionContext) => Promise<RunOutcome>,
    workingGraph = false,
): Promise<{ session: GraphSession; store: WorkspaceStore }> {
    const made = createGraphSession({ ...(execute === undefined ? {} : { runs: { execute } }), workingGraph });
    session = made;
    await made.data.addNodes(NODES);
    await made.data.addEdges(EDGES);
    const store = createWorkspaceStore({ project: { name: "Two rings", id: 1 } });
    const value = makeWorkspaceValue(store, createRegistry(REGISTRATIONS), made, null);
    render(
        <WorkspaceContext.Provider value={value}>
            <Inspector />
        </WorkspaceContext.Provider>,
    );
    return { session: made, store };
}

/**
 * Every reachable control's accessible name, so a test can check that no two share one.
 * @returns the names.
 */
function controlNames(): string[] {
    return [
        ...screen.queryAllByRole("button"),
        ...screen.queryAllByRole("tab"),
        ...screen.queryAllByRole("checkbox"),
    ].map((control) => control.getAttribute("aria-label") ?? control.textContent ?? "");
}

/**
 * Types a hop count into the neighbor list's Hops field and commits it with Enter, as a reader does.
 * @param hops - the hop count.
 */
async function typeHops(hops: number): Promise<void> {
    const field = page.getByRole("spinbutton", { name: "Hops", exact: true });
    await userEvent.clear(field);
    await userEvent.type(field, `${String(hops)}{Enter}`);
}

describe("the inspector", () => {
    it("shows the graph's Overview with the element's counts when nothing is selected", async () => {
        await renderInspector();

        assert.equal(screen.getByRole("tab", { name: "Values" }).getAttribute("aria-selected"), "true");
        const overview = screen.getByRole("group", { name: "Nodes" });
        assert.include(overview.textContent, "12");
        assert.include(screen.getByRole("group", { name: "Edges" }).textContent, "13");
        assert.include(screen.getByRole("group", { name: "Components" }).textContent, "1");
    });

    it("leads the Overview with the element's visible counts while a filter step is on", async () => {
        const { session: on } = await renderInspector();
        // No step: no showing rows, no whole-graph note.
        assert.isNull(screen.queryByRole("group", { name: "Nodes showing" }));
        assert.isNull(screen.queryByText("Full graph"));

        await act(async () => {
            await on.visibility.setSteps([
                { id: "s1", on: true, rule: { kind: "range", attribute: "data.shared", min: 5, nodes: "ends" } },
            ]);
            // The Inspector redraws after the frame that shows the change.
            await on.afterFrame();
        });
        const { visibleNodes, visibleEdges } = on.status.counts;
        assert.isBelow(visibleNodes, 12);
        const nodes = await screen.findByRole("group", { name: "Nodes showing" });
        assert.include(nodes.textContent, `${String(visibleNodes)} of 12`);
        assert.include(
            screen.getByRole("group", { name: "Edges showing" }).textContent,
            `${String(visibleEdges)} of 13`,
        );
        // The showing rows sit in the Overview; the whole graph's rows in a section of their own,
        // "Full graph", with its own heading -- not a row-shaped caption inside the Overview.
        const overviewSection = screen.getByRole("group", { name: "Overview" });
        assert.isNotNull(within(overviewSection).getByRole("group", { name: "Nodes showing" }));
        assert.isNull(within(overviewSection).queryByRole("group", { name: "Nodes" }));
        // The Overview measures what is showing (#11398): the element's visible density and components.
        const shown = on.data.statistics({ scope: "visible" });
        assert.include(
            within(overviewSection).getByRole("group", { name: "Density" }).textContent,
            formatNumber(shown.density),
        );
        assert.include(
            within(overviewSection).getByRole("group", { name: "Components" }).textContent,
            String(shown.components.count),
        );
        const fullGraph = screen.getByRole("group", { name: "Full graph" });
        assert.equal(fullGraph.getAttribute("data-testid"), "control-section");
        assert.isNotNull(within(fullGraph).getByRole("heading", { name: /Full graph/ }));
        assert.include(within(fullGraph).getByRole("group", { name: "Nodes" }).textContent, "12");

        // Off again: back to the plain Overview.
        await act(async () => {
            await on.visibility.setSteps([]);
            // The Inspector redraws after the frame that shows the change.
            await on.afterFrame();
        });
        await waitFor(() => {
            assert.isNull(screen.queryByRole("group", { name: "Nodes showing" }));
        });
        assert.isNull(screen.queryByRole("group", { name: "Edges showing" }));
        assert.isNull(screen.queryByText("Full graph"));
    });

    it("counts the whole graph under Full graph while the working graph is on, as the app has it", async () => {
        const { session: on } = await renderInspector(undefined, true);
        await act(async () => {
            await on.visibility.setSteps([
                { id: "s1", on: true, rule: { kind: "range", attribute: "data.shared", min: 5, nodes: "ends" } },
            ]);
            // The Inspector redraws after the frame that shows the change.
            await on.afterFrame();
        });
        const { visibleNodes } = on.status.counts;
        assert.isBelow(visibleNodes, 12);
        const fullGraph = await screen.findByRole("group", { name: "Full graph" });
        // The section is labeled the whole graph, so it reads the whole graph by name, never the view.
        assert.include(within(fullGraph).getByRole("group", { name: "Nodes" }).textContent, "12");
        assert.include(within(fullGraph).getByRole("group", { name: "Edges" }).textContent, "13");
    });

    it("names the degrees it reads among what is shown, outside the Full graph section", async () => {
        const { session: on } = await renderInspector(undefined, true);
        await act(async () => {
            await on.visibility.setSteps([
                { id: "s1", on: true, rule: { kind: "range", attribute: "data.shared", min: 5, nodes: "ends" } },
            ]);
            // The Inspector redraws after the frame that shows the change.
            await on.afterFrame();
        });
        const fullGraph = await screen.findByRole("group", { name: "Full graph" });
        // The degree section reads the working graph, so it says so, and is not under Full graph.
        assert.isNotNull(screen.getByRole("heading", { name: "Degree showing" }));
        assert.isNull(within(fullGraph).queryByRole("heading", { name: /^Degree/ }));
        assert.isNull(screen.queryByRole("heading", { name: "Degree" }));
    });

    it("keeps the graph's tab, and always opens a single node on Values", async () => {
        const { session: on } = await renderInspector();

        await userEvent.click(page.getByRole("tab", { name: "Style", exact: true }));
        assert.isNotNull(screen.getByRole("group", { name: "Canvas" }));

        await act(async () => {
            await on.selection.apply({ nodes: ["n1"] });
            // The Inspector redraws after the frame that shows the change.
            await on.afterFrame();
        });
        await waitFor(() => {
            assert.equal(screen.getByRole("tab", { name: "Values" }).getAttribute("aria-selected"), "true");
        });
        // Style picked on one node does not carry to the next.
        await userEvent.click(page.getByRole("tab", { name: "Style", exact: true }));
        await act(async () => {
            await on.selection.apply({ nodes: ["n2"] });
            // The Inspector redraws after the frame that shows the change.
            await on.afterFrame();
        });
        await waitFor(() => {
            assert.equal(screen.getByRole("tab", { name: "Values" }).getAttribute("aria-selected"), "true");
        });

        // Back on the graph, the Style tab the reader chose is still chosen.
        act(() => {
            on.selection.clear();
        });
        await waitFor(() => {
            assert.equal(screen.getByRole("tab", { name: "Style" }).getAttribute("aria-selected"), "true");
        });
    });

    it("lists a node's neighbors from the Degree link, by name with no weight; Esc returns", async () => {
        const { session: on } = await renderInspector();
        await act(async () => {
            await on.selection.apply({ nodes: ["n0"] });
            // The Inspector redraws after the frame that shows the change.
            await on.afterFrame();
        });

        const degree = await screen.findByRole("button", { name: /Degree/ });
        assert.include(degree.textContent, "3");
        await userEvent.click(page.getByRole("button", { name: /Degree/ }));

        const list = await screen.findByRole("group", { name: "n0 and 3 connections" });
        const names = within(list)
            .getAllByRole("button")
            .map((row) => row.textContent)
            .filter((name) => name !== "Filter to neighbors" && name !== "Back to n0");
        // A session with no view holds no records, so no labels and no edge weights: each
        // neighbor is named by its id, in name order, with no tie value.
        assert.deepEqual(names, ["n1", "n5", "n6"]);
        // Focus lands on the Hops field: a control, never a neighbor row (that would read as a pick
        // nobody made) and never the whole list.
        assert.equal(document.activeElement, within(list).getByRole("spinbutton", { name: "Hops" }));
        assert.equal(on.selection.nodes.length, 4);

        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.deepEqual([...on.selection.nodes], ["n0"]);
        });
        // Keyboard focus comes back to Degree, not to the page.
        await waitFor(() => {
            assert.equal(document.activeElement, screen.getByRole("button", { name: /Degree/ }));
        });
    });

    it("heads the neighborhood with the node's own header: the same glyph and swatch", async () => {
        const { session: on } = await renderInspector();
        await act(async () => {
            await on.selection.apply({ nodes: ["n0"] });
            // The Inspector redraws after the frame that shows the change.
            await on.afterFrame();
        });
        // The header line's marks: the glyph and the color swatch before the name.
        const marks = (): string => {
            const line = screen.getByRole("heading", { level: 2 }).parentElement;
            return [...(line?.children ?? [])]
                .filter((child) => child.getAttribute("role") !== "heading")
                .map((child) => child.outerHTML)
                .join("");
        };
        await screen.findByRole("button", { name: /Degree/ });
        // The header redraws after the frame that shows the selection: read it once it heads the node.
        await screen.findByRole("heading", { level: 2, name: "n0" });
        const node = marks();
        await userEvent.click(page.getByRole("button", { name: /Degree/ }));
        await screen.findByRole("group", { name: "n0 and 3 connections" });
        assert.equal(marks(), node);
    });

    it("heads the neighbor list as a section, one form at every reach, with a way back to the node", async () => {
        const { session: on } = await renderInspector();
        await act(async () => {
            await on.selection.apply({ nodes: ["n0"] });
            // The Inspector redraws after the frame that shows the change.
            await on.afterFrame();
        });
        await userEvent.click(page.getByRole("button", { name: /Degree/ }));
        await screen.findByRole("group", { name: "n0 and 3 connections" });
        // The heading is the section title, as the node's Summary is, and names the list once:
        // one group, no region around it under the same words.
        assert.lengthOf(screen.getAllByRole("group", { name: "n0 and 3 connections" }), 1);
        assert.isNull(screen.queryByRole("region"));

        await typeHops(2);
        // Past one hop the Hops field says how far; the heading stays the count alone.
        const wider = await screen.findByRole("group", { name: "n0 and 7 connections" });
        assert.equal(within(wider).getByRole<HTMLInputElement>("spinbutton", { name: "Hops" }).value, "2");
        // Two hops list the same way one hop does: by name.
        const names = within(wider)
            .getAllByRole("button")
            .map((row) => row.textContent ?? "")
            .filter((name) => name !== "Filter to neighbors" && name !== "Back to n0");
        assert.deepEqual(names, ["n1", "n2", "n4", "n5", "n6", "n7", "n11"]);

        await userEvent.click(page.getByRole("button", { name: "Back to n0", exact: true }));
        await waitFor(() => {
            assert.deepEqual([...on.selection.nodes], ["n0"]);
        });
        // Focus returns to the Degree row that opened the neighbors, as Esc's does.
        await waitFor(() => {
            assert.equal(document.activeElement, screen.getByRole("button", { name: /Degree/ }));
        });
    });

    it("reaches past three hops: typed 4 it selects the 4-hop neighborhood, and an arrow key steps it", async () => {
        const { session: on, store } = await renderInspector();
        await act(async () => {
            await on.selection.apply({ nodes: ["n0"] });
            // The Inspector redraws after the frame that shows the change.
            await on.afterFrame();
        });
        await userEvent.click(page.getByRole("button", { name: /Degree/ }));
        await screen.findByRole("group", { name: "n0 and 3 connections" });

        // Four hops from n0 reach every node of both rings but n0 itself: 11 around it.
        await typeHops(4);
        const four = await screen.findByRole("group", { name: "n0 and 11 connections" });
        assert.lengthOf(on.selection.nodes, 12);
        assert.equal(store.get().announcement, "n0 and 11 connections within 4 hops");
        const field = within(four).getByRole<HTMLInputElement>("spinbutton", { name: "Hops" });
        assert.equal(field.value, "4");
        // Focus stays on Hops after the change, so the reader can keep stepping.
        await waitFor(() => {
            assert.equal(document.activeElement, screen.getByRole("spinbutton", { name: "Hops" }));
        });

        // ArrowDown steps back to three hops: n9, the far side of the second ring, drops out.
        await userEvent.keyboard("{ArrowDown}");
        await screen.findByRole("group", { name: "n0 and 10 connections" });
        assert.notInclude([...on.selection.nodes], "n9");
    });

    it("draws Filter to neighbors as a command that says what it does and where it is turned off", async () => {
        const { session: on } = await renderInspector();
        await act(async () => {
            await on.selection.apply({ nodes: ["n0"] });
            // The Inspector redraws after the frame that shows the change.
            await on.afterFrame();
        });
        await userEvent.click(page.getByRole("button", { name: /Degree/ }));
        const command = await screen.findByRole("button", { name: "Filter to neighbors" });
        assert.equal(command.getAttribute("data-variant"), "default");
        assert.isNull(command.getAttribute("aria-pressed"));
        await userEvent.hover(page.getByRole("button", { name: "Filter to neighbors", exact: true }));
        // The tooltip mounts after the theme's 1000 ms open delay, so a deadline of its own would race
        // the delay on a busy machine: the wait has none, and the test's own timeout is the backstop.
        const tip = await screen.findByText(
            "Hide every node outside this neighborhood. Its card in Filters turns it off",
            {},
        );
        // Beside the button (right, or left where the window ends), never below it over the first
        // neighbor's name.
        await waitFor(() => {
            assert.isBelow(tip.getBoundingClientRect().top, command.getBoundingClientRect().bottom);
        });

        // Pressed, it adds the card and still reads as a command, not as pressed.
        await userEvent.click(page.getByRole("button", { name: "Filter to neighbors", exact: true }));
        await waitFor(() => {
            assert.lengthOf(on.visibility.conditions, 1);
        });
        assert.equal(command.getAttribute("data-variant"), "default");
        assert.isNull(command.getAttribute("aria-pressed"));
    });

    it("keeps one card per center: pressed at another reach it moves that card there and turns it on", async () => {
        const { session: on } = await renderInspector();
        const reaches = (): [boolean, number][] =>
            on.visibility.conditions.map((c) => [c.on, c.rule.kind === "neighborhood" ? c.rule.depth : 0]);
        await act(async () => {
            await on.selection.apply({ nodes: ["n0"] });
            // The Inspector redraws after the frame that shows the change.
            await on.afterFrame();
        });
        await userEvent.click(page.getByRole("button", { name: /Degree/ }));
        await typeHops(2);
        await screen.findByRole("group", { name: "n0 and 7 connections" });
        await userEvent.click(page.getByRole("button", { name: "Filter to neighbors", exact: true }));
        await waitFor(() => {
            assert.deepEqual(reaches(), [[true, 2]]);
        });

        // Turned off from its checkbox, then pressed at one hop: the same card, on, one hop out.
        await act(async () => {
            await on.visibility.updateCondition(on.visibility.conditions[0].id, { on: false });
            // The Inspector redraws after the frame that shows the change.
            await on.afterFrame();
        });
        await typeHops(1);
        await screen.findByRole("group", { name: "n0 and 3 connections" });
        await userEvent.click(page.getByRole("button", { name: "Filter to neighbors", exact: true }));
        await waitFor(() => {
            assert.deepEqual(reaches(), [[true, 1]]);
        });
    });

    it("draws an attribute's kind and origin as rows, the kind's meaning in a tooltip", async () => {
        const { store } = await renderInspector();
        act(() => {
            store.set({ inspected: { kind: "attribute", id: "data.shared" } });
        });
        const origin = await screen.findByRole("group", { name: "Origin" });
        assert.include(origin.textContent, "From the file");
        const kind = screen.getByRole("group", { name: "Value type" });
        const word = (): Locator => page.elementLocator(kind).getByText("Number", { exact: true });
        // A tooltip opens only when the pointer moves onto its trigger, and the pointer is where
        // an earlier test left it -- in a full run that can be this very spot, so a hover there
        // is no move. Move it off first, as a reader's pointer comes from elsewhere.
        await userEvent.unhover(word());
        await userEvent.hover(word());
        // By its text, then its tooltip: in a full run the role query alone missed a tooltip that
        // was already in the page with this text (testing-library judged it inaccessible). It mounts
        // after the theme's 1000 ms open delay, so the wait has no deadline of its own to race it.
        const tip = await screen.findByText(/quantity/, {});
        assert.isNotNull(tip.closest('[role="tooltip"]'));
    });

    it("closes the neighbor list when the selection changes again", async () => {
        const { session: on, store } = await renderInspector();
        await act(async () => {
            await on.selection.apply({ nodes: ["n0"] });
            // The Inspector redraws after the frame that shows the change.
            await on.afterFrame();
        });
        await userEvent.click(page.getByRole("button", { name: /Degree/ }));
        await screen.findByRole("group", { name: "n0 and 3 connections" });

        await act(async () => {
            await on.selection.apply({ nodes: [...on.selection.nodes, "n3"] });
            // The Inspector redraws after the frame that shows the change.
            await on.afterFrame();
        });
        await waitFor(() => {
            assert.isNull(store.get().inspected);
        });
        assert.isNull(screen.queryByRole("group", { name: "n0 and 3 connections" }));
    });

    it("leaves out a Summary row that says nothing: no selected edges, a value only one node holds", async () => {
        const { session: on } = await renderInspector();
        await act(async () => {
            await on.selection.apply({ nodes: ["n0", "n1", "n2"] });
            // The Inspector redraws after the frame that shows the change.
            await on.afterFrame();
        });

        const among = await screen.findByRole("group", { name: "Edges joining these nodes" });
        assert.include(among.textContent, "2");
        assert.isNull(screen.queryByRole("group", { name: "Edges" }));
        assert.isNull(screen.queryByText(/\(1\)/));
    });

    it("shows no joining-edges row for an edge-only selection, and says what is selected in the header", async () => {
        const { session: on } = await renderInspector();
        const edges = on.data
            .edges()
            .slice(0, 3)
            .map((edge) => edge.id);
        await act(async () => {
            await on.selection.apply({ edges });
            // The Inspector redraws after the frame that shows the change.
            await on.afterFrame();
        });

        assert.include((await screen.findByRole("group", { name: "Edges" })).textContent, "3");
        assert.isNotNull(screen.getByText("3 edges selected"));
        assert.isNull(screen.queryByRole("group", { name: /^Edges (among|joining)/ }));
        assert.isNull(screen.queryByRole("group", { name: "Nodes" }));
    });

    it("words two joined nodes' summary so it does not contradict the header's edge count", async () => {
        const { session: on } = await renderInspector();
        await act(async () => {
            await on.selection.apply({ nodes: ["n0", "n6"] });
            // The Inspector redraws after the frame that shows the change.
            await on.afterFrame();
        });

        const joining = await screen.findByRole("group", { name: "Edges joining these nodes" });
        assert.include(joining.textContent, "1");
        assert.isNotNull(screen.getByText("2 nodes selected"));
        assert.isNull(screen.queryByText(/0 edges/));
        assert.isNull(screen.queryByRole("group", { name: "Edges" }));
    });

    it("shows isolated nodes, self-loops and repeated edges from the element's statistics", async () => {
        const { session: on } = await renderInspector();
        await act(async () => {
            await on.data.addNodes([{ id: "alone" }, { id: "looped" }]);
            await on.data.addEdges([
                { source: "looped", target: "looped" },
                { source: "n1", target: "n2" },
            ]);
            // The Inspector redraws after the frame that shows the change.
            await on.afterFrame();
        });
        const statistics = on.data.statistics();

        await userEvent.click(page.getByRole("button", { name: "More statistics" }));
        await waitFor(() => {
            assert.isNotNull(
                screen.getByText(`${String(statistics.components.isolatedCount)} nodes joined to no other node`),
            );
        });
        assert.isNotNull(screen.getByText("1 edge from a node to itself"));
        assert.isNotNull(screen.getByText(`${String(statistics.repeatedEdgeCount)} repeated edge`));
    });

    it("shows a queued run's place, and a running run's Cancel stops it", async () => {
        const execute = (context: RunExecutionContext): Promise<RunOutcome> =>
            new Promise((_resolve, reject) => {
                context.signal.addEventListener("abort", () => {
                    reject(new Error("canceled"));
                });
            });
        const { session: on, store } = await renderInspector(execute);
        const first = on.runs.start("pagerank");
        const second = on.runs.start("degree");
        first.then(undefined, () => undefined);
        second.then(undefined, () => undefined);

        act(() => {
            store.set({ inspected: { kind: "measure-row", id: second.id } });
        });
        // The state bar's live region; the Values tab's table has a live region of its own.
        const queued = await screen.findByText(/^Queued, 1st/);
        assert.equal(queued.getAttribute("role"), "status");

        act(() => {
            store.set({ inspected: { kind: "measure-row", id: first.id } });
        });
        // The live region holds the words alone: "Running", not "RunningCancel".
        const running = await screen.findByText("Running");
        assert.equal(running.getAttribute("role"), "status");
        assert.equal(running.textContent, "Running");
        await userEvent.click(page.getByRole("button", { name: "Cancel", exact: true }));
        await waitFor(() => {
            assert.equal(on.runs.get(first.id)?.status, "canceled");
        });
        second.cancel();
    });

    it("shows a running run's progress beside Running, rising as the run reports it", async () => {
        const working: { context?: RunExecutionContext } = {};
        const execute = (context: RunExecutionContext): Promise<RunOutcome> =>
            new Promise((_resolve, reject) => {
                working.context = context;
                context.report({ phase: "iterating", completed: 1, total: 4 });
                context.signal.addEventListener("abort", () => {
                    reject(new Error("canceled"));
                });
            });
        const { session: on, store } = await renderInspector(execute);
        const run = on.runs.start("pagerank");
        run.then(undefined, () => undefined);

        act(() => {
            store.set({ inspected: { kind: "measure-row", id: run.id } });
        });
        await screen.findByText("Running");
        const bar = await screen.findByRole("progressbar", { name: "Progress" });
        await waitFor(() => {
            assert.equal(bar.getAttribute("aria-valuenow"), "25");
        });

        act(() => {
            working.context?.report({ completed: 3 });
        });
        await waitFor(() => {
            assert.equal(screen.getByRole("progressbar", { name: "Progress" }).getAttribute("aria-valuenow"), "75");
        });
        await userEvent.click(page.getByRole("button", { name: "Cancel", exact: true }));
        await waitFor(() => {
            assert.isNull(screen.queryByRole("progressbar", { name: "Progress" }));
        });
    });

    it("says why a run failed in the app's words, never the element's code", async () => {
        const execute = (): Promise<RunOutcome> =>
            Promise.reject(new GraphtyError({ code: "E_NOT_CONVERGED", message: "no", source: "run" }));
        const { session: on, store } = await renderInspector(execute);
        const run = on.runs.start("pagerank");
        await run.then(undefined, () => undefined);

        act(() => {
            store.set({ inspected: { kind: "measure-row", id: run.id } });
        });
        // A failed run has no layer, so it opens on Values, whose table has a live region of its own.
        const bar = await screen.findByText("The run failed: it did not settle on an answer");
        assert.equal(bar.getAttribute("role"), "status");
        assert.notInclude(bar.textContent, "E_");
        assert.isNull(screen.queryByRole("tab", { name: "Style" }), "nothing to style, so no Style tab");
        assert.strictEqual(screen.getByRole("tab", { name: "Values" }).getAttribute("aria-selected"), "true");
    });

    it("names the Everything row once in its header, not again as its kind", async () => {
        const { store } = await renderInspector();
        act(() => {
            store.set({ inspected: { kind: "everything-row" } });
        });
        await waitFor(() => {
            assert.lengthOf(screen.getAllByText("Everything"), 1);
        });
    });

    it("shows the selection's Summary on the Selection row's Values tab", async () => {
        const { session: on, store } = await renderInspector();
        await act(async () => {
            await on.selection.apply({ nodes: ["n0", "n1", "n2"] });
            // The Inspector redraws after the frame that shows the change.
            await on.afterFrame();
        });
        act(() => {
            store.set({ inspected: { kind: "selection-row" } });
        });

        // The row opens on Style (the highlight); Values holds the Summary.
        await userEvent.click(page.getByRole("tab", { name: "Values", exact: true }));
        const nodes = await screen.findByRole("group", { name: "Nodes" });
        assert.include(nodes.textContent, "3");
        assert.isNotNull(screen.getByRole("group", { name: "Edges joining these nodes" }));
    });

    it("lists the notes about an edge in a Notes tab, there only while the edge has notes", async () => {
        const { session: on, store } = await renderInspector();
        const [bridge, other] = ["n6", "n1"].map((target) =>
            on.data.edges().find((edge) => edge.source === "n0" && edge.target === target),
        );
        assert.isDefined(bridge);
        assert.isDefined(other);
        on.notes.add({ text: "The only way across", targets: [{ edge: bridge?.id ?? "" }] });
        on.notes.add({ text: "About the whole graph", targets: [{ graph: true }] });
        await act(async () => {
            await on.selection.apply({ edges: [bridge?.id ?? ""] });
            // The Inspector redraws after the frame that shows the change.
            await on.afterFrame();
        });

        // The edge has a note: a Notes tab beside Style and Values, listing that note alone.
        await userEvent.click(page.getByRole("tab", { name: "Notes", exact: true }));
        const list = await screen.findByRole("list", { name: "Notes" });
        assert.deepEqual(
            within(list)
                .getAllByRole("listitem")
                .map((note) => note.getAttribute("aria-label")),
            ["The only way across"],
        );
        assert.equal(store.get().tabs.edge, "notes");

        // Another edge with no notes: no Notes tab, so it opens on Values, not on the Notes it remembers.
        await act(async () => {
            await on.selection.apply({ edges: [other?.id ?? ""] });
            // The Inspector redraws after the frame that shows the change.
            await on.afterFrame();
        });
        await waitFor(() => {
            assert.equal(screen.getByRole("tab", { name: "Values" }).getAttribute("aria-selected"), "true");
        });
        assert.isNull(screen.queryByRole("tab", { name: "Notes" }));

        // Back on the bridge, it opens on Notes again; deleting its one note takes the tab away.
        await act(async () => {
            await on.selection.apply({ edges: [bridge?.id ?? ""] });
            // The Inspector redraws after the frame that shows the change.
            await on.afterFrame();
        });
        await waitFor(() => {
            assert.equal(screen.getByRole("tab", { name: "Notes" }).getAttribute("aria-selected"), "true");
        });
        await userEvent.click(page.getByRole("button", { name: "Delete note: The only way across", exact: true }));
        await waitFor(() => {
            assert.isNull(screen.queryByRole("tab", { name: "Notes" }));
        });
        assert.equal(screen.getByRole("tab", { name: "Values" }).getAttribute("aria-selected"), "true");
        assert.lengthOf(on.notes.list(), 1);
    });

    it("names a selected edge by its ends, and Select endpoints selects those two nodes", async () => {
        const { session: on } = await renderInspector();
        const bridge = on.data.edges().find((edge) => edge.source === "n0" && edge.target === "n6");
        assert.isDefined(bridge);
        await act(async () => {
            await on.config.set({ data: { directed: false } });
            await on.selection.apply({ edges: [bridge?.id ?? ""] });
            // The Inspector redraws after the frame that shows the change.
            await on.afterFrame();
        });
        assert.isNotNull(await screen.findByText("n0 -- n6"));

        // The three-dot button names itself on hover, as every icon button does.
        await userEvent.hover(page.getByRole("button", { name: "Edge actions", exact: true }));
        // The tooltip mounts after the theme's 1000 ms open delay, so the wait has no deadline of its
        // own to race it.
        const tip = await screen.findByText("Edge actions", {});
        assert.isNotNull(tip.closest('[role="tooltip"]'));
        await userEvent.click(page.getByRole("button", { name: "Edge actions", exact: true }));
        await userEvent.click(page.getByRole("menuitem", { name: /Select endpoints/ }));
        await waitFor(() => {
            assert.sameMembers([...on.selection.nodes], ["n0", "n6"]);
        });
        assert.lengthOf(on.selection.edges, 0);

        // On a directed graph the name points from source to target.
        await act(async () => {
            await on.config.set({ data: { directed: true } });
            await on.selection.apply({ edges: [bridge?.id ?? ""] });
            // The Inspector redraws after the frame that shows the change.
            await on.afterFrame();
        });
        assert.isNotNull(await screen.findByText("n0 -> n6"));
    });

    it("lists an edge's end columns once, as From and To, whatever the file named them", async () => {
        const made = createGraphSession();
        session = made;
        // As the app opens a file: prepared, then loaded as it reads.
        const file = new File(["from,to,minutes\nStation,Stadium,4\nDepot,Station,15\n"], "bus-stops.csv");
        const draft = await made.data.prepare({ config: { file } });
        await draft.load();
        const store = createWorkspaceStore({ project: { name: "Bus", id: 1 } });
        render(
            <WorkspaceContext.Provider value={makeWorkspaceValue(store, createRegistry(REGISTRATIONS), made, null)}>
                <Inspector />
            </WorkspaceContext.Provider>,
        );
        const edge = made.data.edges().find((each) => each.source === "Station");
        await act(async () => {
            await made.selection.apply({ edges: [edge?.id ?? ""] });
            // The Inspector redraws after the frame that shows the change.
            await made.afterFrame();
        });
        await screen.findByRole("group", { name: "minutes" });
        assert.include(screen.getByRole("button", { name: /^From/ }).textContent, "Station");
        assert.include(screen.getByRole("button", { name: /^To/ }).textContent, "Stadium");
        assert.isNull(screen.queryByRole("group", { name: "from" }));
        assert.isNull(screen.queryByRole("group", { name: "to" }));
    });

    it("gives no two reachable controls the same accessible name", async () => {
        const { session: on } = await renderInspector();
        for (const select of [
            () => on.selection.clear(),
            () => on.selection.apply({ nodes: ["n0"] }),
            () => on.selection.apply({ nodes: ["n1", "n4", "n9"] }),
        ]) {
            await act(async () => {
                await select();
                await on.afterFrame();
            });
            const names = controlNames();
            assert.deepEqual(names, [...new Set(names)]);
        }
    });

    it("gives way to the selection when an open row names a run, layer, folder or rows the session does not hold", async () => {
        const { session: on, store } = await renderInspector();
        await act(async () => {
            await on.selection.apply({ nodes: ["n2"] });
            // The Inspector redraws after the frame that shows the change.
            await on.afterFrame();
        });
        for (const gone of [
            { kind: "run-row", id: "no-such-run" },
            { kind: "measure-row", id: "no-such-run" },
            { kind: "group-row", id: JSON.stringify(["no-such-run", 1]) },
            { kind: "layer-row", id: "no-such-layer" },
            { kind: "folder-row", id: "no-such-folder" },
            { kind: "rows", id: JSON.stringify(["no-such-layer", "nor-this"]) },
        ] as const) {
            act(() => {
                store.set({ inspected: gone });
            });
            await waitFor(() => {
                assert.isNull(store.get().inspected, `${gone.kind} closes`);
                assert.equal(document.querySelector("[data-inspected]")?.getAttribute("data-inspected"), "node");
            });
            assert.isNull(screen.queryByText("This row is gone"), gone.kind);
        }
    });

    it("keeps a source row open while its load is unlisted, drawing the graph meanwhile", async () => {
        const { store } = await renderInspector();
        const source = { kind: "source", id: "source:no-such-load" } as const;
        act(() => {
            store.set({ inspected: source });
        });
        await waitFor(() => {
            assert.equal(document.querySelector("[data-inspected]")?.getAttribute("data-inspected"), "graph");
        });
        assert.equal(screen.getByRole("heading", { level: 2 }).textContent, "Graph");
        assert.deepEqual(store.get().inspected, source, "a Replace lists the load again under the same row");
    });

    it("speaks the graph's size in its heading, and its From link opens the Data place", async () => {
        const { session: on, store } = await renderInspector();
        const heading = screen.getByRole("heading", { level: 2 });
        assert.equal(heading.textContent, "Graph");
        assert.equal(heading.getAttribute("aria-label"), "Graph, Two rings: 12 nodes, 13 edges");
        // Written by hand, the graph has no source: no From line.
        assert.isNull(screen.queryByRole("button", { name: /^From / }));

        await act(async () => {
            await on.data.import({ config: { file: new File(["from,to\nx,y\n"], "extra.csv") } });
            // The Inspector redraws after the frame that shows the change.
            await on.afterFrame();
        });
        await userEvent.click(page.getByRole("button", { name: "From extra.csv", exact: true }));
        assert.deepInclude(store.get(), { page: "panels", place: "data" });
    });

    it("heads a Sources row with its file and its kind, and its Values with the load", async () => {
        const { session: on, store } = await renderInspector();
        await act(async () => {
            await on.data.import({ config: { file: new File(["from,to\nx,y\n"], "extra.csv") } });
            // The Inspector redraws after the frame that shows the change.
            await on.afterFrame();
        });
        const load = on.data.sources().find((each) => each.name === "extra.csv");
        assert.isDefined(load);
        act(() => {
            store.set({ inspected: { kind: "source", id: `source:${load?.key ?? ""}` } });
        });
        await waitFor(() => {
            assert.equal(document.querySelector("[data-inspected]")?.getAttribute("data-inspected"), "source");
        });
        assert.equal(screen.getByRole("heading", { level: 2 }).textContent, "extra.csv");
        assert.isNull(screen.queryByRole("tab", { name: "Values" }), "one body, no tabs");
        // Its verbs are its Sources row's.
        await userEvent.click(page.getByRole("button", { name: "Source actions", exact: true }));
        assert.isNotEmpty(await screen.findAllByRole("menuitem"));
    });

    it("counts a node's notes in its header, and the count opens the Notes place", async () => {
        const { session: on, store } = await renderInspector();
        on.notes.add({ text: "Where it starts", targets: [{ node: "n3" }] });
        on.notes.add({ text: "Still the start", targets: [{ node: "n3" }] });
        await act(async () => {
            await on.selection.apply({ nodes: ["n3"] });
            // The Inspector redraws after the frame that shows the change.
            await on.afterFrame();
        });
        await userEvent.click(page.getByRole("button", { name: "2 notes", exact: true }));
        assert.deepInclude(store.get(), { page: "panels", place: "notes" });
    });

    it("speaks the graph's size alone when no project is named", async () => {
        const { store } = await renderInspector();
        act(() => {
            store.set({ project: null });
        });
        await waitFor(() => {
            assert.equal(
                screen.getByRole("heading", { level: 2 }).getAttribute("aria-label"),
                "Graph, 12 nodes, 13 edges",
            );
        });
    });

    it("says in a node's header that a filter hides it", async () => {
        const { session: on } = await renderInspector();
        await act(async () => {
            await on.selection.apply({ nodes: ["n1"] });
            // The Inspector redraws after the frame that shows the change.
            await on.afterFrame();
        });
        await screen.findByRole("heading", { level: 2, name: "n1" });
        assert.isNull(screen.queryByText("Node, hidden by a filter"));
        await act(async () => {
            await on.visibility.setSteps([
                { id: "s1", on: true, rule: { kind: "range", attribute: "data.shared", min: 5, nodes: "ends" } },
            ]);
            // The Inspector redraws after the frame that shows the change.
            await on.afterFrame();
        });
        assert.isFalse(on.visibility.isVisible("n1"));
        assert.deepEqual([...on.selection.nodes], ["n1"]);
        await screen.findByText("Node, hidden by a filter");
    });

    it("moves a layer into a folder from its header's actions, and selects what it paints", async () => {
        const { session: on, store } = await renderInspector();
        const layer = await on.styles.add({
            name: "First node",
            target: "node",
            selector: { match: "expression", where: "data.label == 'Node 0'" },
            set: { "node.color": "#cc79a7" },
        });
        const folder = await on.styles.addFolder("Annotations");
        await on.styles.settled();
        const id = on.styles.get(layer.id)?.row ?? layer.id;
        act(() => {
            store.set({ inspected: { kind: "layer-row", id } });
        });
        // Spoken as its tree row says it: name, kind and how many it paints.
        await screen.findByRole("heading", { level: 2, name: "First node, node layer, 1 node" });

        await userEvent.click(page.getByRole("button", { name: "Layer actions", exact: true }));
        await userEvent.hover(page.getByRole("menuitem", { name: "Move to folder", exact: true }));
        await userEvent.click(page.getByRole("menuitem", { name: "Annotations", exact: true }));
        await waitFor(() => {
            const inFolder = on.styles.tree().find((row) => row.id === folder.id);
            assert.deepEqual(
                inFolder?.children.map((child) => child.id),
                [id],
            );
        });

        // Select what it paints is the row menu's, the one path to it in the header.
        await userEvent.click(page.getByRole("button", { name: "Layer actions", exact: true }));
        await userEvent.click(page.getByRole("menuitem", { name: "Select what it paints", exact: true }));
        await waitFor(() => {
            assert.deepEqual([...on.selection.nodes], ["n0"]);
        });
    });

    it("draws a filter step as a gone row: its card is edited in the Filters section", async () => {
        const { store } = await renderInspector();
        act(() => {
            store.set({ inspected: { kind: "filter-step", id: "step-1" } });
        });
        await screen.findByText("This row is gone");
        assert.equal(screen.getByRole("heading", { level: 2 }).textContent, "Filter");
        assert.isNull(screen.queryByRole("tab", { name: "Style" }), "one body, no tabs");
    });
});
