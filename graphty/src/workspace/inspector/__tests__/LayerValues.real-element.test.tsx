/**
 * A layer row's Values tab on the REAL graphty-element, on Les Miserables (77 characters), reached
 * by real clicks: Degree's histogram states the run's minimum, median and maximum; Louvain's
 * group sizes add up to every node and a click on one selects that many; the route lists its
 * steps in order; Selected lists the node a click on the canvas selected; the painted counts are
 * the element's.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession, Layer } from "@graphty/graphty-element/session";
import { assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import lesMiserables from "../../../../public/samples/les-miserables.gml?raw";
import { render, screen, waitFor, within } from "../../../test/test-utils";
import { createWorkspaceStore, type WorkspaceStore } from "../../state/store";
import { channelWord } from "../../style/words";
import { Workspace } from "../../Workspace";
import { formatNumber } from "../words";

/**
 * Renders the workspace and loads Les Miserables.
 * @returns the session, the element and the store.
 */
async function open(): Promise<{
    session: GraphSession;
    element: HTMLElementTagNameMap["graphty-element"];
    store: WorkspaceStore;
}> {
    await page.viewport(1440, 900);
    const store = createWorkspaceStore({ project: { name: "Les Miserables", id: 1 }, inspected: null });
    render(<Workspace store={store} />);
    const element = await waitFor(() => {
        const found = document.querySelector("graphty-element");
        assert.isDefined(found?.session);
        return found;
    });
    const session = element?.session;
    if (element === null || session === undefined) {
        throw new Error("the element never came up");
    }
    await session.data.import({ type: "gml", name: "les-miserables.gml", config: { data: lesMiserables } });
    await session.styles.settled();
    return { session, element, store };
}

/**
 * Runs an algorithm and returns the first layer it painted with.
 * @param session - the session.
 * @param algorithm - the algorithm.
 * @param params - its settings.
 * @returns the run's id and its layer.
 */
async function runLayer(
    session: GraphSession,
    algorithm: string,
    params: Record<string, unknown> = {},
): Promise<{ runId: string; layer: Layer }> {
    const { runId } = await session.runs.start(algorithm, params);
    await session.styles.settled();
    const layer = session.runs
        .bindings(runId)
        .map((id) => session.styles.get(id))
        .find((l) => l !== undefined);
    assert.isDefined(layer, `${algorithm} paints a layer`);
    if (layer === undefined) {
        throw new Error("no layer");
    }
    return { runId, layer };
}

/**
 * Opens a row in the inspector and clicks its Values tab.
 * @param store - the store.
 * @param rowId - the row.
 * @returns the inspector.
 */
async function openValues(store: WorkspaceStore, rowId: string): Promise<HTMLElement> {
    store.set({ inspected: { kind: "layer-row", id: rowId } });
    const inspector = await screen.findByRole("complementary", { name: "Inspector" });
    await userEvent.click(page.elementLocator(inspector).getByRole("tab", { name: "Values", exact: true }));
    return inspector;
}

/**
 * A stat row's value.
 * @param scope - where the row is.
 * @param name - the row's name.
 * @returns its value's text.
 */
function statValue(scope: HTMLElement, name: string): string {
    return within(scope).getByRole("group", { name }).querySelector("[data-testid=data-row-value]")?.textContent ?? "";
}

/**
 * Checks the Where its look shows section against `styles.counts`.
 * @param session - the session.
 * @param inspector - the inspector.
 * @param layer - the layer.
 */
function assertPainted(session: GraphSession, inspector: HTMLElement, layer: Layer): void {
    const counts = session.styles.counts(layer.id);
    const painted = within(inspector).getByRole("group", { name: "Where its look shows" });
    const entries = Object.entries(counts.painted);
    assert.isNotEmpty(entries);
    for (const [channel, n] of entries) {
        const name = `Node ${channelWord(channel as Parameters<typeof channelWord>[0]).toLowerCase()}`;
        assert.match(
            statValue(painted, name),
            new RegExp(`^on ${formatNumber(n ?? 0)} of ${formatNumber(counts.matched)} nodes?$`),
        );
    }
}

describe("a layer row's Values tab on the real element", () => {
    it("Degree: a histogram with the run's minimum, median and maximum, and the painted counts", async () => {
        const { session, store } = await open();
        const { runId, layer } = await runLayer(session, "degree");
        const inspector = await openValues(store, layer.row ?? layer.id);
        const summary = session.runs.get(runId)?.result?.summary();
        assert.isDefined(summary);
        const spread = await within(inspector).findByTestId("values-spread");
        assert.equal(statValue(spread, "Lowest"), formatNumber(summary?.min ?? 0));
        assert.equal(statValue(spread, "Median"), formatNumber(summary?.median ?? 0));
        assert.equal(statValue(spread, "Highest"), formatNumber(summary?.max ?? 0));
        assert.isNotEmpty(within(inspector).getAllByTestId("histogram-bar"));
        assert.equal(statValue(inspector, "Matched nodes"), formatNumber(session.styles.counts(layer.id).matched));
        assertPainted(session, inspector, layer);
    });

    it("Louvain: group sizes add up to every node, and a click on one selects that many", async () => {
        const { session, store } = await open();
        const { layer } = await runLayer(session, "louvain");
        const inspector = await openValues(store, layer.row ?? layer.id);
        const header = await within(inspector).findByText("Groups, largest first");
        const section = header.closest<HTMLElement>("[role=group]");
        assert.isNotNull(section);
        if (section === null) {
            return;
        }
        const more = within(section).queryByRole("button", { name: /^\d+ more$/ });
        if (more !== null) {
            await userEvent.click(page.elementLocator(section).getByRole("button", { name: /^\d+ more$/ }));
        }
        const rows = await waitFor(() => {
            const found = [...section.querySelectorAll<HTMLElement>("[data-testid=data-row-button]")];
            assert.lengthOf(found, session.styles.categories(layer.id, "node.color").length);
            return found;
        });
        const sizes = rows.map((row) => Number(row.querySelector("[data-testid=data-row-value]")?.textContent));
        assert.equal(
            sizes.reduce((sum, n) => sum + n, 0),
            77,
        );
        await userEvent.click(rows[0]);
        await waitFor(() => {
            assert.lengthOf(session.selection.nodes, sizes[0], "the group's nodes are selected");
        });
    });

    it("Louvain's folder of group layers, as Run makes it, lists the run's groups largest first", async () => {
        const { session, store } = await open();
        const { runId } = await session.runs.start("louvain", {}, { style: { name: "Louvain", groups: "layers" } });
        await session.styles.settled();
        const folder = session.styles.tree().find((row) => row.kind === "folder" && row.name === "Louvain");
        assert.isDefined(folder, "Run makes a Louvain folder");
        store.set({ inspected: { kind: "folder-row", id: folder?.id ?? "" } });
        const inspector = await screen.findByRole("complementary", { name: "Inspector" });
        await userEvent.click(page.elementLocator(inspector).getByRole("tab", { name: "Values", exact: true }));
        const header = await within(inspector).findByText("Groups, largest first");
        const section = header.closest<HTMLElement>("[role=group]");
        if (section === null) {
            throw new Error("the groups have no section");
        }
        const more = within(section).queryByRole("button", { name: /^\d+ more$/ });
        if (more !== null) {
            await userEvent.click(page.elementLocator(section).getByRole("button", { name: /^\d+ more$/ }));
        }
        const groups = session.runs.get(runId)?.result?.groups() ?? [];
        const rows = await waitFor(() => {
            const found = [...section.querySelectorAll<HTMLElement>("[data-testid=data-row-button]")];
            assert.lengthOf(found, groups.length);
            return found;
        });
        const sizes = rows.map((row) => Number(row.querySelector("[data-testid=data-row-value]")?.textContent));
        assert.deepEqual(
            sizes,
            groups.map((group) => group.size),
        );
        assert.equal(
            sizes.reduce((sum, n) => sum + n, 0),
            77,
        );
        await userEvent.click(rows[0]);
        await waitFor(() => {
            assert.lengthOf(session.selection.nodes, sizes[0], "the largest group's nodes are selected");
        });
    });

    it("Louvain: a category list with one Summary, no histogram of community numbers", async () => {
        const { session, store } = await open();
        const { layer } = await runLayer(session, "louvain");
        const inspector = await openValues(store, layer.row ?? layer.id);
        await within(inspector).findByText("Groups, largest first");
        assert.lengthOf(within(inspector).getAllByRole("group", { name: "Covers" }), 1);
        assert.isEmpty(within(inspector).queryAllByTestId("histogram-bar"));
        assert.isNull(within(inspector).queryByTestId("values-spread"));
        // The values read are a section of their own, not a header row whose next row reads as its value.
        assert.isNotNull(within(inspector).getByRole("group", { name: "Values read" }));
        await page.screenshot({
            path: "../../../../../design/ui/studio/tier3/build/key-values-settings/louvain-values.png",
        });
    });

    it("a route lists its steps in order", async () => {
        const { session, store } = await open();
        const ids = session.data.nodes().map((node) => node.id);
        const { runId, layer } = await runLayer(session, "shortest-path", {
            source: ids[0],
            target: ids[ids.length - 1],
        });
        const order = (session.runs.get(runId)?.result?.ranking("order") ?? [])
            .filter((entry) => Number.isFinite(entry.value))
            .sort((a, b) => a.value - b.value)
            .map((entry) => String(entry.id));
        assert.isAtLeast(order.length, 3);
        const inspector = await openValues(store, layer.row ?? layer.id);
        const steps = await within(inspector).findByRole("group", { name: "Nodes in order" });
        const names = [...steps.querySelectorAll("[data-testid=data-row-button] .cm-data-row-name")].map(
            (name) => name.textContent,
        );
        assert.deepEqual(names, order);
        assert.lengthOf(within(inspector).getAllByRole("group", { name: "Covers" }), 1);
    });

    it("Selected lists the node a real click on the canvas selected", async () => {
        const { session, element, store } = await open();
        await session.config.set({ startingRows: true, hideUnpainted: true });
        await session.styles.settled();
        await element.waitForStableFrame();
        const id = session.data.nodes()[11]?.id;
        assert.isDefined(id);
        // The force layout may still be moving, so the click is made where the element says the
        // node is now, and made again until the element selects it.
        await waitFor(async () => {
            const at = element.nodeScreenPosition(id ?? "");
            assert.isTrue(at?.visible);
            assert.equal(element.elementAt({ x: at?.x ?? 0, y: at?.y ?? 0 })?.id, id);
            await userEvent.click(element, { position: { x: at?.x ?? 0, y: at?.y ?? 0 } });
            assert.deepEqual(session.selection.nodes, [id]);
        });
        const selected = session.styles
            .list()
            .find((l) => l.selector.match === "state" && l.selector.state === "selected" && l.target === "node");
        assert.isDefined(selected, "the starting Selected layer");
        const inspector = await openValues(store, selected?.row ?? selected?.id ?? "");
        const now = await within(inspector).findByRole("group", { name: "Now" });
        assert.isNotNull(within(now).getByText(String(id)));
        assert.equal(statValue(inspector, "Is selected"), "This view only");
    });

    it("Where its look shows: a covered layer names who covers it, and that row selects what it paints", async () => {
        const { session, store } = await open();
        const base = await session.styles.add({
            name: "Base red",
            target: "node",
            selector: { match: "everything" },
            set: { "node.color": "#ff0000" },
        });
        await session.styles.add({
            name: "Top blue",
            target: "node",
            selector: { match: "everything" },
            set: { "node.color": "#0000ff" },
        });
        await session.styles.settled();
        const inspector = await openValues(store, base.row ?? base.id);
        const shows = await within(inspector).findByRole("group", { name: "Where its look shows" });
        const { matched } = session.styles.counts(base.id);
        assert.match(statValue(shows, "Node color"), new RegExp(`^on 0 of ${formatNumber(matched)} nodes?$`));
        await userEvent.click(page.elementLocator(shows).getByText("Covered by Top blue", { exact: true }));
        await waitFor(() => {
            assert.equal(session.selection.nodes.length, matched);
        });
    });

    it("Top N by Degree lists the ranked nodes, and a row selects its node", async () => {
        const { session, store } = await open();
        const { runId } = await runLayer(session, "degree");
        const run = session.runs.get(runId);
        const field = run?.fields.find((f) => f.type === "number" || f.type === "integer")?.name ?? "";
        const top = await session.styles.add({
            name: "Busiest",
            target: "node",
            selector: { match: "top", path: session.results.path(runId, field), n: 3 },
            set: { "node.color": "#ff0000" },
        });
        await session.styles.settled();
        const expected = run?.result?.top(field, 3).entries ?? [];
        assert.isNotEmpty(expected);
        const inspector = await openValues(store, top.row ?? top.id);
        const list = await within(inspector).findByRole("group", { name: /^Top 3 by / });
        const rows = [...list.querySelectorAll<HTMLElement>("[data-testid=data-row-button]")];
        assert.lengthOf(rows, expected.length);
        assert.deepEqual(
            rows.map((row) => row.querySelector("[data-testid=data-row-value]")?.textContent),
            expected.map((entry) => formatNumber(entry.value)),
        );
        await userEvent.click(rows[0]);
        await waitFor(() => {
            assert.deepEqual(session.selection.nodes, [expected[0]?.id]);
        });
    });

    it("a set of nodes lists its members, the first eight and the rest on request", async () => {
        const { session, store } = await open();
        const ids = session.data
            .nodes()
            .slice(0, 10)
            .map((node) => node.id);
        const listed = await session.styles.add({
            name: "Ten",
            target: "node",
            selector: { match: "ids", nodes: ids },
            set: { "node.color": "#00ff00" },
        });
        await session.styles.settled();
        const inspector = await openValues(store, listed.row ?? listed.id);
        const members = await within(inspector).findByRole("group", { name: "Members" });
        assert.lengthOf(members.querySelectorAll("[data-testid=data-row-button]"), 8);
        await userEvent.click(page.elementLocator(members).getByRole("button", { name: "2 more", exact: true }));
        await waitFor(() => {
            assert.lengthOf(members.querySelectorAll("[data-testid=data-row-button]"), 10);
        });
        const last = [...members.querySelectorAll<HTMLElement>("[data-testid=data-row-button]")].at(-1);
        assert.isDefined(last);
        await userEvent.click(last ?? members);
        await waitFor(() => {
            assert.deepEqual(session.selection.nodes, [ids[9]]);
        });
    });

    it("a rule layer lists the nodes its rule holds", async () => {
        const { session, store } = await open();
        const names = ["Myriel", "Napoleon", "Valjean"];
        const rule = await session.styles.add({
            name: "Three",
            target: "node",
            selector: { match: "rule", where: { kind: "categories", attribute: "data.name", values: names } },
            set: { "node.color": "#0000ff" },
        });
        await session.styles.settled();
        const resolved = await session.scope.resolve({
            define: {
                kind: "rule",
                where: { kind: "categories", attribute: "data.name", values: names },
                reading: "clipped",
            },
        });
        assert.lengthOf([...resolved.nodes], 3);
        const inspector = await openValues(store, rule.row ?? rule.id);
        const members = await within(inspector).findByRole("group", { name: "Members" });
        await waitFor(() => {
            assert.lengthOf(members.querySelectorAll("[data-testid=data-row-button]"), 3);
        });
        assert.equal(statValue(inspector, "Matched nodes"), "3");
    });

    it("a data column's numbers: Data under Values read, and the column's histogram", async () => {
        const { session, store } = await open();
        const width = await session.styles.add({
            name: "By value",
            target: "edge",
            selector: { match: "everything" },
            encode: { "edge.width": { by: "data.shared_chapters", scale: "linear", range: [0.1, 1] } },
        });
        await session.styles.settled();
        const inspector = await openValues(store, width.row ?? width.id);
        const reads = await within(inspector).findByRole("group", { name: "Values read" });
        const name = reads.querySelector(".cm-data-row-name")?.textContent ?? "";
        assert.equal(statValue(reads, name), "Data");
        const column = session.data.attributes().find((a) => a.path === "data.shared_chapters" && a.kind === "edge");
        if (column === undefined) {
            throw new Error("no shared_chapters column");
        }
        const histogram = session.data.histogram(column);
        assert.equal(histogram.kind, "numeric");
        const spread = await within(inspector).findByTestId("values-spread");
        if (histogram.kind === "numeric") {
            assert.equal(statValue(spread, "Lowest"), formatNumber(histogram.min ?? 0));
            assert.equal(statValue(spread, "Highest"), formatNumber(histogram.max ?? 0));
        }
        assert.isNotEmpty(within(inspector).getAllByTestId("histogram-bar"));
    });

    it("Selected and Hovered say when nothing is selected or hovered", async () => {
        const { session, store } = await open();
        await session.config.set({ startingRows: true, hideUnpainted: true });
        await session.styles.settled();
        const state = (which: "selected" | "hovered"): Layer | undefined =>
            session.styles
                .list()
                .find((l) => l.selector.match === "state" && l.selector.state === which && l.target === "node");
        const selected = state("selected");
        const hovered = state("hovered");
        assert.isDefined(selected, "the starting Selected layer");
        assert.isDefined(hovered, "the starting Hovered layer");
        let inspector = await openValues(store, selected?.row ?? selected?.id ?? "");
        await within(inspector).findByText("Nothing selected");
        inspector = await openValues(store, hovered?.row ?? hovered?.id ?? "");
        await within(inspector).findByText("Nothing hovered");
        assert.equal(statValue(inspector, "Is hovered"), "This view only");
    });

    it("a folder's Values tab names each value its layers read and the layers that read it", async () => {
        const { session, store } = await open();
        const { layer } = await runLayer(session, "degree");
        const folder = await session.styles.addFolder("Measures");
        await session.styles.moveRow(layer.row ?? layer.id, { parent: folder.id });
        const empty = await session.styles.addFolder("Nothing yet");
        await session.styles.settled();
        const rowName = findName(session, layer.row ?? layer.id);

        store.set({ inspected: { kind: "folder-row", id: folder.id } });
        let inspector = await screen.findByRole("complementary", { name: "Inspector" });
        await userEvent.click(page.elementLocator(inspector).getByRole("tab", { name: "Values", exact: true }));
        const reads = await within(inspector).findByRole("group", { name: "Values read" });
        const values = [...reads.querySelectorAll("[data-testid=data-row-value]")].map((v) => v.textContent);
        assert.isNotEmpty(values);
        assert.include(values, rowName);

        store.set({ inspected: { kind: "folder-row", id: empty.id } });
        inspector = await screen.findByRole("complementary", { name: "Inspector" });
        await userEvent.click(page.elementLocator(inspector).getByRole("tab", { name: "Values", exact: true }));
        await within(inspector).findByText("Its layers read no values");
    });
    it("a color drawn in steps lists each step's count, and a run changed since reads Out of date", async () => {
        const { session, store } = await open();
        const { runId } = await runLayer(session, "degree");
        const run = session.runs.get(runId);
        const field = run?.fields.find((f) => f.type === "number" || f.type === "integer")?.name ?? "";
        const binding = { by: session.results.path(runId, field), scale: "quantile", palette: "viridis" } as const;
        const stepped = await session.styles.add({
            name: "Degree steps",
            target: "node",
            selector: { match: "everything" },
            encode: { "node.color": binding },
        });
        await session.styles.settled();
        const { stepCounts } = session.styles.preview(binding, { channel: "node.color" });
        assert.isAbove(stepCounts.length, 1);
        const inspector = await openValues(store, stepped.row ?? stepped.id);
        const header = await within(inspector).findByText(`${channelWord("node.color")} steps`);
        const section = header.closest<HTMLElement>("[role=group]");
        if (section === null) {
            throw new Error("the steps have no section");
        }
        const counts = [...section.querySelectorAll("[data-testid=data-row-value]")]
            .slice(-stepCounts.length)
            .map((value) => Number(value.textContent));
        assert.deepEqual(counts, stepCounts);
        const reads = within(inspector).getByRole("group", { name: "Values read" });
        const name = reads.querySelector(".cm-data-row-name")?.textContent ?? "";
        assert.equal(statValue(reads, name), "Current");

        // A new edge changes every degree it touches: the run is out of date until it is rerun.
        const [a, b] = session.data.nodes().map((node) => node.id);
        await session.data.addEdges([{ source: a, target: b }]);
        await waitFor(() => {
            assert.isNotNull(session.runs.get(runId)?.stale ?? null);
        });
        await waitFor(() => {
            assert.match(statValue(reads, name), /^Out of date/);
        });
    });

    it("Selected's Now lists the selected nodes, and a row narrows the selection to its node", async () => {
        const { session, store } = await open();
        await session.config.set({ startingRows: true, hideUnpainted: true });
        await session.styles.settled();
        const [first, second] = session.data.nodes().map((node) => node.id);
        await session.selection.apply({ nodes: [first, second] });
        const selected = session.styles
            .list()
            .find((l) => l.selector.match === "state" && l.selector.state === "selected" && l.target === "node");
        assert.isDefined(selected, "the starting Selected layer");
        const inspector = await openValues(store, selected?.row ?? selected?.id ?? "");
        const now = await within(inspector).findByRole("group", { name: "Now" });
        await within(now).findByText("2 nodes");
        const rows = [...now.querySelectorAll<HTMLElement>("[data-testid=data-row-button]")];
        assert.lengthOf(rows, 2);
        await userEvent.click(rows[1]);
        await waitFor(() => {
            assert.deepEqual(session.selection.nodes, [second]);
        });
    });

    it("a layer of a set's members lists the nodes the set holds", async () => {
        const { session, store } = await open();
        const names = ["Myriel", "Napoleon"];
        const where = { kind: "categories", attribute: "data.name", values: names } as const;
        const members = await session.styles.add({
            name: "Two",
            target: "node",
            selector: { match: "member", of: { define: { kind: "rule", where, reading: "clipped" } } },
            set: { "node.color": "#0000ff" },
        });
        await session.styles.settled();
        const inspector = await openValues(store, members.row ?? members.id);
        const section = await within(inspector).findByRole("group", { name: "Members" });
        await waitFor(() => {
            assert.lengthOf(section.querySelectorAll("[data-testid=data-row-button]"), 2);
        });
        assert.equal(statValue(inspector, "Matched nodes"), "2");
    });

    it("a folder's Values tab reads the layers of the folders inside it", async () => {
        const { session, store } = await open();
        const { layer } = await runLayer(session, "degree");
        const outer = await session.styles.addFolder("Outer");
        const inner = await session.styles.addFolder("Inner");
        await session.styles.moveRow(inner.id, { parent: outer.id });
        await session.styles.moveRow(layer.row ?? layer.id, { parent: inner.id });
        await session.styles.settled();
        store.set({ inspected: { kind: "folder-row", id: outer.id } });
        const inspector = await screen.findByRole("complementary", { name: "Inspector" });
        await userEvent.click(page.elementLocator(inspector).getByRole("tab", { name: "Values", exact: true }));
        const reads = await within(inspector).findByRole("group", { name: "Values read" });
        const values = [...reads.querySelectorAll("[data-testid=data-row-value]")].map((v) => v.textContent);
        assert.deepEqual(values, [findName(session, layer.row ?? layer.id)]);
    });

    it("Everything's Values tab reads the default look, the tree's row that paints every node", async () => {
        const { session, store } = await open();
        const all = String(session.data.nodes().length);

        // A new project's default look is an ordinary row of the tree that paints every node: its
        // own counts, and where its look shows.
        const whole = session.styles
            .list()
            .find((layer) => layer.selector.match === "everything" && layer.target === "node");
        assert.isDefined(whole, "the default look paints every node");
        store.set({ inspected: { kind: "everything-row" } });
        const inspector = await screen.findByRole("complementary", { name: "Inspector" });
        await userEvent.click(page.elementLocator(inspector).getByRole("tab", { name: "Values", exact: true }));
        const covers = await within(inspector).findByRole("group", { name: "Covers" });
        assert.include(
            [...covers.querySelectorAll("[data-testid=data-row-value]")].map((v) => v.textContent),
            all,
            "the default look matches every node",
        );
        await waitFor(() => {
            assertPainted(session, inspector, whole);
        });
    });

    it("a rerun that finds a new group says so under the run's groups", async () => {
        const { session, store } = await open();
        const { runId, layer } = await runLayer(session, "louvain");
        // Two characters met only each other: a group the last run never saw.
        await session.data.addNodes([{ id: "x1" }, { id: "x2" }]);
        await session.data.addEdges([{ source: "x1", target: "x2" }]);
        await session.runs.start("louvain", {}, { as: runId });
        await session.styles.settled();
        const realigned = session.styles.get(layer.id);
        const fresh = (realigned?.unmatched ?? []).find((u) => u.code === "group.new");
        assert.isDefined(fresh, "the rerun noted a new group");
        const inspector = await openValues(store, layer.row ?? layer.id);
        await within(inspector).findByText(/ is new since the last run$/);
    });

    it("a rerun after a whole group's characters leave says the group is gone", async () => {
        const { session, store } = await open();
        const { runId, layer } = await runLayer(session, "louvain");
        const run = session.runs.get(runId);
        const field = run?.fields.find((f) => f.measurement === "categorical")?.name ?? "";
        const smallest = run?.result?.groups()?.at(-1)?.group;
        assert.isDefined(smallest, "louvain finds groups");
        const leaving = (run?.result?.ranking(field) ?? [])
            .filter((entry) => entry.value === smallest)
            .map((entry) => entry.id);
        assert.isNotEmpty(leaving);
        await session.data.removeNodes(leaving);
        await session.runs.start("louvain", {}, { as: runId });
        await session.styles.settled();
        const gone = (session.styles.get(layer.id)?.unmatched ?? []).find((u) => u.code === "group.gone");
        assert.isDefined(gone, "the rerun noted a gone group");
        const inspector = await openValues(store, layer.row ?? layer.id);
        await within(inspector).findByText(/ is gone since the last run/);
    });

    it("a row painting nodes and edges covers both, and says where each part's color shows", async () => {
        const { session, store } = await open();
        const row = await session.styles.addRow({
            name: "Both orange",
            target: "both",
            selector: { match: "everything" },
            set: { color: "#ff8800" },
        });
        await session.styles.settled();
        assert.isDefined(row.node);
        assert.isDefined(row.edge);
        const nodes = session.styles.counts(row.node ?? "");
        const edges = session.styles.counts(row.edge ?? "");
        const inspector = await openValues(store, row.id);
        const covers = await within(inspector).findByRole("group", { name: "Covers" });
        assert.equal(statValue(covers, "Matched nodes"), formatNumber(nodes.matched));
        assert.equal(statValue(covers, "Matched edges"), formatNumber(edges.matched));
        const shows = within(inspector).getByRole("group", { name: "Where its look shows" });
        assert.match(
            statValue(shows, "Edge color"),
            new RegExp(
                `^on ${formatNumber(edges.painted["edge.color"] ?? 0)} of ${formatNumber(edges.matched)} edges?$`,
            ),
        );
    });

    it("a look covered by four layers names the top three, then the one more", async () => {
        const { session, store } = await open();
        const base = await session.styles.add({
            name: "Base",
            target: "node",
            selector: { match: "everything" },
            set: { "node.color": "#ff0000" },
        });
        // Each cover wins on nodes of its own, so all four count as covering.
        const ids = session.data.nodes().map((node) => node.id);
        for (const [i, name] of ["One", "Two", "Three", "Four"].entries()) {
            await session.styles.add({
                name,
                target: "node",
                selector: { match: "ids", nodes: ids.slice(i * 2, i * 2 + 2) },
                set: { "node.color": "#0000ff" },
            });
        }
        await session.styles.settled();
        const covers = session.styles.counts(base.id).covers["node.color"];
        assert.equal(covers?.more, 1);
        const inspector = await openValues(store, base.row ?? base.id);
        const shows = await within(inspector).findByRole("group", { name: "Where its look shows" });
        assert.lengthOf(within(shows).getAllByText(/^Covered by /), covers?.layers.length ?? 0);
        assert.isNotNull(within(shows).getByText("1 more layer"));
    });

    it("an edge category column lists its groups, and a group's row selects its edges", async () => {
        const { session, store } = await open();
        const edges = session.data.edges();
        await session.data.updateEdges(
            edges.map((edge, i) => ({ id: edge.id, values: { kind: i < 10 ? "rare" : "common" } })),
        );
        const layer = await session.styles.add({
            name: "By kind",
            target: "edge",
            selector: { match: "everything" },
            encode: { "edge.color": { by: "data.kind", scale: "ordinal", palette: "okabe-ito" } },
        });
        await session.styles.settled();
        const inspector = await openValues(store, layer.row ?? layer.id);
        const header = await within(inspector).findByText("Groups, largest first");
        const section = header.closest<HTMLElement>("[role=group]");
        if (section === null) {
            throw new Error("the groups have no section");
        }
        const reads = within(inspector).getByRole("group", { name: "Values read" });
        const name = reads.querySelector(".cm-data-row-name")?.textContent ?? "";
        assert.equal(statValue(reads, name), "Data");
        const rows = new Map(
            [...section.querySelectorAll<HTMLElement>("[data-testid=data-row-button]")].map((row) => [
                row.querySelector(".cm-data-row-name")?.textContent,
                row,
            ]),
        );
        const value = (name: string): string | undefined =>
            rows.get(name)?.querySelector("[data-testid=data-row-value]")?.textContent ?? undefined;
        assert.equal(value("rare"), "10");
        assert.equal(value("common"), String(edges.length - 10));
        const rare = rows.get("rare");
        if (rare === undefined) {
            throw new Error("no rare row");
        }
        await userEvent.click(rare);
        await waitFor(() => {
            assert.lengthOf(session.selection.edges, 10, "the rare edges are selected");
        });
    });

    it("Selected's Now counts selected edges with no node list", async () => {
        const { session, store } = await open();
        await session.config.set({ startingRows: true, hideUnpainted: true });
        await session.styles.settled();
        const [a, b] = session.data.edges().map((edge) => edge.id);
        await session.selection.apply({ edges: [a, b] });
        const selected = session.styles
            .list()
            .find((l) => l.selector.match === "state" && l.selector.state === "selected" && l.target === "node");
        assert.isDefined(selected, "the starting Selected layer");
        const inspector = await openValues(store, selected?.row ?? selected?.id ?? "");
        const now = await within(inspector).findByRole("group", { name: "Now" });
        assert.equal(statValue(now, "Edges"), "2");
        assert.isNull(within(now).queryByText(/^\d+ nodes?$/));
    });

    it("Top N by a removed run's value lists no ranking, as no run answers it any more", async () => {
        const { session, store } = await open();
        const { runId } = await runLayer(session, "degree");
        const field = session.runs.get(runId)?.fields.find((f) => f.type === "number" || f.type === "integer")?.name;
        const top = await session.styles.add({
            name: "Busiest",
            target: "node",
            selector: { match: "top", path: session.results.path(runId, field ?? ""), n: 3 },
            set: { "node.color": "#ff0000" },
        });
        await session.styles.settled();
        const inspector = await openValues(store, top.row ?? top.id);
        await within(inspector).findByRole("group", { name: /^Top 3 by / });
        session.runs.remove(runId);
        await session.styles.settled();
        await waitFor(() => {
            assert.isNull(within(inspector).queryByRole("group", { name: /^Top 3 by / }));
        });
        assert.isNotNull(within(inspector).getByRole("group", { name: "Covers" }));
    });

    it("a switched-off layer's groups list without color chits, as it paints none", async () => {
        const { session, store } = await open();
        const edges = session.data.edges();
        await session.data.updateEdges(
            edges.map((edge, i) => ({ id: edge.id, values: { kind: i < 10 ? "rare" : "common" } })),
        );
        const layer = await session.styles.add({
            name: "By kind",
            target: "edge",
            selector: { match: "everything" },
            encode: { "edge.color": { by: "data.kind", scale: "ordinal", palette: "okabe-ito" } },
        });
        await session.styles.update(layer.id, { enabled: false });
        await session.styles.settled();
        const inspector = await openValues(store, layer.row ?? layer.id);
        const header = await within(inspector).findByText("Groups, largest first");
        const groups = header.closest<HTMLElement>("[role=group]");
        if (groups === null) {
            throw new Error("the groups have no section");
        }
        assert.lengthOf(groups.querySelectorAll("[data-testid=data-row-button]"), 2);
        assert.isNull(groups.querySelector(".mantine-ColorSwatch-root"));
    });

    it("a value from a run that failed reads Failed", async () => {
        const { session, store } = await open();
        // Katz with an attenuation too large for the graph never settles.
        const run = session.runs.start("katz", { alpha: 0.5 });
        await Promise.resolve(run).catch(() => undefined);
        assert.equal(session.runs.get(run.id)?.status, "failed");
        const field = run.fields.find((f) => f.type === "number" || f.type === "integer")?.name ?? "";
        const layer = await session.styles.add({
            name: "By Katz",
            target: "node",
            selector: { match: "everything" },
            encode: { "node.size": { by: session.results.path(run.id, field), scale: "linear", range: [0.5, 2] } },
        });
        await session.styles.settled();
        const inspector = await openValues(store, layer.row ?? layer.id);
        const reads = await within(inspector).findByRole("group", { name: "Values read" });
        const name = reads.querySelector(".cm-data-row-name")?.textContent ?? "";
        assert.equal(statValue(reads, name), "Failed");
    });

    it("a look covered by five layers names the top three, then the two more", async () => {
        const { session, store } = await open();
        const base = await session.styles.add({
            name: "Base",
            target: "node",
            selector: { match: "everything" },
            set: { "node.color": "#ff0000" },
        });
        const ids = session.data.nodes().map((node) => node.id);
        for (const [i, name] of ["One", "Two", "Three", "Four", "Five"].entries()) {
            await session.styles.add({
                name,
                target: "node",
                selector: { match: "ids", nodes: ids.slice(i * 2, i * 2 + 2) },
                set: { "node.color": "#0000ff" },
            });
        }
        await session.styles.settled();
        assert.equal(session.styles.counts(base.id).covers["node.color"]?.more, 2);
        const inspector = await openValues(store, base.row ?? base.id);
        const shows = await within(inspector).findByRole("group", { name: "Where its look shows" });
        assert.isNotNull(within(shows).getByText("2 more layers"));
    });

    it("a layer following the condition being edited reads its state for this view only, with no Now list", async () => {
        const { session, store } = await open();
        const ghosted = await session.styles.add({
            name: "Held out",
            target: "node",
            selector: { match: "state", state: "ghosted" },
            set: { "node.opacity": 0.2 },
        });
        await session.styles.settled();
        const inspector = await openValues(store, ghosted.row ?? ghosted.id);
        await within(inspector).findByRole("group", { name: "Values read" });
        assert.equal(statValue(inspector, "Is held out by the condition being edited"), "This view only");
        assert.isNull(within(inspector).queryByRole("group", { name: "Now" }));
    });

    it("a layer drawing color by one column and size by another shows each column's own section", async () => {
        const { session, store } = await open();
        const nodes = session.data.nodes();
        await session.data.updateNodes(
            nodes.map((node, i) => ({ id: node.id, values: { side: i % 2 === 0 ? "even" : "odd", weight: i } })),
        );
        const layer = await session.styles.add({
            name: "Two columns",
            target: "node",
            selector: { match: "everything" },
            encode: {
                "node.color": { by: "data.side", scale: "ordinal", palette: "okabe-ito" },
                "node.size": { by: "data.weight", scale: "linear", range: [0.5, 2] },
            },
        });
        await session.styles.settled();
        const inspector = await openValues(store, layer.row ?? layer.id);
        const header = await within(inspector).findByText("Groups, largest first");
        const groups = header.closest<HTMLElement>("[role=group]");
        if (groups === null) {
            throw new Error("the groups have no section");
        }
        const names = [...groups.querySelectorAll("[data-testid=data-row-button] .cm-data-row-name")].map(
            (name) => name.textContent,
        );
        assert.sameMembers(names, ["even", "odd"]);
        const spread = await within(inspector).findByTestId("values-spread");
        assert.equal(statValue(spread, "Lowest"), formatNumber(0));
        assert.equal(statValue(spread, "Highest"), formatNumber(nodes.length - 1));
    });

    it("groups drawn by shape list without a color chit", async () => {
        const { session, store } = await open();
        const nodes = session.data.nodes();
        await session.data.updateNodes(
            nodes.map((node, i) => ({ id: node.id, values: { side: i % 2 === 0 ? "even" : "odd" } })),
        );
        const layer = await session.styles.add({
            name: "By shape",
            target: "node",
            selector: { match: "everything" },
            encode: { "node.shape": { by: "data.side", scale: "ordinal" } },
        });
        await session.styles.settled();
        const inspector = await openValues(store, layer.row ?? layer.id);
        const header = await within(inspector).findByText("Groups, largest first");
        const groups = header.closest<HTMLElement>("[role=group]");
        if (groups === null) {
            throw new Error("the groups have no section");
        }
        assert.lengthOf(groups.querySelectorAll("[data-testid=data-row-button]"), 2);
        assert.isNull(groups.querySelector(".mantine-ColorSwatch-root"));
    });

    it("a rerun that loses a group this layer set a color for says that color was dropped", async () => {
        const { session, store } = await open();
        const { runId, layer } = await runLayer(session, "louvain");
        const run = session.runs.get(runId);
        const field = run?.fields.find((f) => f.measurement === "categorical")?.name ?? "";
        const smallest = run?.result?.groups()?.at(-1)?.group;
        assert.isDefined(smallest, "louvain finds groups");
        const binding = layer.encode?.["node.color"];
        if (binding === undefined || !("by" in binding)) {
            throw new Error("louvain's layer binds its color");
        }
        await session.styles.update(layer.id, {
            encode: { ...layer.encode, "node.color": { ...binding, map: { [String(smallest)]: "#000000" } } },
        });
        const leaving = (run?.result?.ranking(field) ?? [])
            .filter((entry) => entry.value === smallest)
            .map((entry) => entry.id);
        await session.data.removeNodes(leaving);
        await session.runs.start("louvain", {}, { as: runId });
        await session.styles.settled();
        const inspector = await openValues(store, layer.row ?? layer.id);
        await within(inspector).findByText(/ is gone since the last run: what this layer set for it was dropped$/);
    });

    it("a folder names a value once for two rows of the same name that read it", async () => {
        const { session, store } = await open();
        const { runId, layer } = await runLayer(session, "degree");
        const run = session.runs.get(runId);
        const field = run?.fields.find((f) => f.type === "number" || f.type === "integer")?.name ?? "";
        const rowName = findName(session, layer.row ?? layer.id);
        const twin = await session.styles.add({
            name: rowName,
            target: "node",
            selector: { match: "everything" },
            encode: { "node.size": { by: session.results.path(runId, field), scale: "linear", range: [0.5, 2] } },
        });
        const folder = await session.styles.addFolder("Twins");
        await session.styles.moveRow(layer.row ?? layer.id, { parent: folder.id });
        await session.styles.moveRow(twin.row ?? twin.id, { parent: folder.id });
        await session.styles.settled();
        store.set({ inspected: { kind: "folder-row", id: folder.id } });
        const inspector = await screen.findByRole("complementary", { name: "Inspector" });
        await userEvent.click(page.elementLocator(inspector).getByRole("tab", { name: "Values", exact: true }));
        const reads = await within(inspector).findByRole("group", { name: "Values read" });
        const values = [...reads.querySelectorAll("[data-testid=data-row-value]")].map((v) => v.textContent);
        assert.deepEqual(values, [rowName]);
    });

    it("Everything's Values tab says the row is gone once no layer paints every element", async () => {
        const { session, store } = await open();
        const ids = session.data.nodes().map((node) => node.id);
        for (const layer of session.styles.list().filter((l) => l.selector.match === "everything")) {
            await session.styles.update(layer.id, { selector: { match: "ids", nodes: ids } });
        }
        await session.styles.settled();
        store.set({ inspected: { kind: "everything-row" } });
        const inspector = await screen.findByRole("complementary", { name: "Inspector" });
        await userEvent.click(page.elementLocator(inspector).getByRole("tab", { name: "Values", exact: true }));
        await within(inspector).findByText("This row is gone");
    });
});

/**
 * A style tree row's name.
 * @param session - the session.
 * @param id - the row.
 * @returns its name.
 */
function findName(session: GraphSession, id: string): string {
    const walk = (rows: readonly { id: string; name: string; children: readonly unknown[] }[]): string | undefined => {
        for (const row of rows) {
            if (row.id === id) {
                return row.name;
            }
            const found = walk(row.children as typeof rows);
            if (found !== undefined) {
                return found;
            }
        }
        return undefined;
    };
    return walk(session.styles.tree()) ?? "";
}
