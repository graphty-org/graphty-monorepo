/**
 * Server sources on the REAL graphty-element (spec section 3.9, acceptance flows 11 and 12): the
 * Sources "+" > Server... pop-over, Test showing preview rows, Load with a limit, the row's Load
 * more, the canvas node menu's Expand... and Collapse, Refresh, NDEx with no Load more, an API key
 * and a counted load's "10 of 171". The
 * server is a source registered in this test, read in memory, so nothing reaches the network.
 * Every step is real input; every assertion reads the element or what is drawn.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import {
    credentials,
    defineSource,
    type ExpandRequest,
    type GraphSession,
    registerSource,
} from "@graphty/graphty-element/session";
import { assert, beforeAll, describe, it, vi } from "vitest";
import { type Locator, page, userEvent } from "vitest/browser";

import { withoutFeatures } from "../../../test/features";
import { panelsCaughtUp, render, screen, waitFor, within } from "../../../test/test-utils";
import { PROTOTYPE_SAMPLES, sampleName, sampleUrl } from "../../start/samples";
import { createWorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";
import { openGroup } from "./openGroup";

// A second file by address opens the join screen only with sources and steps off: on, it is staged.
withoutFeatures(["source-steps"]);

/** The element, as the tag map names it. */
type ElementTag = HTMLElementTagNameMap["graphty-element"];

/** The test server: 50 people in pages of 10, each knowing the next; three more neighbors each. */
const SERVER = "test-people-server";
const PEOPLE = 50;
const PAGE = 10;

registerSource(
    defineSource({
        id: SERVER,
        descriptor: {
            plainName: "People server",
            defaultEndpoint: "https://people.example",
            auth: ["basic"],
            authRequired: "optional",
            features: ["expand", "page"],
            params: [
                { name: "query", plainName: "Query", type: "query", language: "cypher" },
                {
                    name: "mode",
                    plainName: "Mode",
                    type: "enum",
                    values: [
                        { value: "query", label: "Query" },
                        { value: "all", label: "Everything" },
                    ],
                },
            ],
        },
        async *records(_params, ctx) {
            for (let page = Number(ctx.cursor?.page ?? 0); page * PAGE < PEOPLE; page++) {
                const ids = Array.from({ length: PAGE }, (_, i) => page * PAGE + i);
                yield await Promise.resolve({
                    nodes: ids.map((i) => ({ id: `p${String(i)}`, name: `Person ${String(i)}`, age: 20 + i })),
                    edges: ids.slice(1).map((i) => ({ source: `p${String(i - 1)}`, target: `p${String(i)}` })),
                    next: (page + 1) * PAGE < PEOPLE ? { page: page + 1 } : null,
                });
            }
        },
        expand(request, sink, ctx) {
            for (const id of request.ids) {
                for (let k = 0; k < 3; k++) {
                    const friend = `${String(id)}-friend${String(k)}`;
                    sink.addNodeRecord(friend, { name: friend });
                    sink.addEdgeRecord(id, friend, {});
                }
            }
            return Promise.resolve(ctx.finish({ next: null }));
        },
    }),
);

/** What the settings server was last asked. */
const edited: { query?: string } = {};

/** A server with a query and a sign-in, which answers with one node per comma-separated name in the query. */
const EDITABLE = "test-editable-server";

registerSource(
    defineSource({
        id: EDITABLE,
        descriptor: {
            plainName: "Editable server",
            defaultEndpoint: "https://editable.example",
            auth: ["basic"],
            authRequired: "optional",
            params: [
                { name: "query", plainName: "Query", type: "query", language: "cypher" },
                {
                    name: "mode",
                    plainName: "Mode",
                    type: "enum",
                    values: [
                        { value: "query", label: "Query" },
                        { value: "all", label: "Everything" },
                    ],
                },
                { name: "database", plainName: "Database", type: "string" },
            ],
        },
        records: (params: Record<string, unknown>) => {
            edited.query = String(params.query);
            return Promise.resolve({
                nodes: String(params.query)
                    .split(",")
                    .map((id) => ({ id })),
                edges: [],
            });
        },
    }),
);

/** A server whose query lives in undeclared template values, as a Web API's does. */
const TEMPLATED = "test-templated-server";

registerSource(
    defineSource({
        id: TEMPLATED,
        descriptor: {
            plainName: "Templated server",
            defaultEndpoint: "https://templated.example",
            params: [{ name: "mapping", plainName: "Mapping", type: "text" }],
        },
        records: (params: Record<string, unknown>) =>
            Promise.resolve({ nodes: [{ id: String(params.package) }], edges: [] }),
    }),
);

/** A server that sends its graph whole, as NDEx and STRING do: it cannot page. */
const WHOLE = "test-whole-server";

registerSource(
    defineSource({
        id: WHOLE,
        descriptor: { plainName: "Whole server", params: [], features: ["expand"] },
        records: () =>
            Promise.resolve({ nodes: [{ id: "w0" }, { id: "w1" }], edges: [{ source: "w0", target: "w1" }] }),
        expand: (_request, _sink, ctx) => Promise.resolve(ctx.finish({ next: null })),
    }),
);

/** A server that answers only once the test releases it, so a test can look at a busy form. */
const SLOW = "test-slow-server";
let release: () => void = () => undefined;
const released = new Promise<void>((resolve) => {
    release = resolve;
});

registerSource(
    defineSource({
        id: SLOW,
        descriptor: { plainName: "Slow server", defaultEndpoint: "https://slow.example", params: [] },
        records: async () => {
            await released;
            return { nodes: [{ id: "s0" }], edges: [] };
        },
    }),
);

/** A server that takes an API key in its query, as OpenAlex does, and reads nothing from the network. */
const KEYED = "test-keyed-server";

registerSource(
    defineSource({
        id: KEYED,
        descriptor: {
            plainName: "Keyed server",
            defaultEndpoint: "https://keyed.example",
            auth: ["api-key"],
            authRequired: "optional",
            apiKey: { query: "key" },
            params: [],
        },
        records: () => Promise.resolve({ nodes: [{ id: "k0" }, { id: "k1" }], edges: [] }),
    }),
);

/** A server that counts what it holds, as Neo4j's count store does: 10 of its 171 nodes a page. */
const COUNTED = "test-counted-server";

registerSource(
    defineSource({
        id: COUNTED,
        descriptor: { plainName: "Counted server", params: [], features: ["page"] },
        import: (_params, sink, ctx) => {
            for (let i = 0; i < 10; i++) {
                sink.addNodeRecord(`c${String(i)}`, {});
            }
            return Promise.resolve(ctx.finish({ next: { page: 1 }, total: { nodes: 171 } }));
        },
    }),
);

/** A server that is out of quota: it answers 429 to every request it gets. */
const BUSY = "test-busy-server";
const BUSY_ENDPOINT = "https://busy.example";

registerSource(
    defineSource({
        id: BUSY,
        descriptor: { plainName: "Busy server", defaultEndpoint: BUSY_ENDPOINT, params: [] },
        records: async (_params, ctx) => {
            await ctx.fetchJson("/graph");
            return { nodes: [], edges: [] };
        },
    }),
);

/** What the tuned server was last asked: the params of its load and its last expansion. */
const tuned: { params?: Record<string, unknown>; request?: ExpandRequest<unknown> } = {};

/** A server with a param of every kind the form draws as a row, and an expansion that records what it was asked. */
const TUNED = "test-tuned-server";

registerSource(
    defineSource({
        id: TUNED,
        descriptor: {
            plainName: "Tuned server",
            defaultEndpoint: "https://tuned.example",
            features: ["expand"],
            params: [
                { name: "verbose", plainName: "Verbose", type: "boolean" },
                { name: "retries", plainName: "Retries", type: "integer", min: 0, max: 9 },
                {
                    name: "format",
                    plainName: "Format",
                    type: "enum",
                    values: [
                        { value: "json", label: "JSON" },
                        { value: "xml", label: "XML" },
                    ],
                },
                { name: "region", plainName: "Region", type: "string" },
            ],
        },
        records: (params: Record<string, unknown>) => {
            tuned.params = params;
            return Promise.resolve({ nodes: [{ id: "t0" }, { id: "t1" }], edges: [{ source: "t0", target: "t1" }] });
        },
        expand: (request, _sink, ctx) => {
            tuned.request = request;
            return Promise.resolve(ctx.finish({ next: null }));
        },
    }),
);

/**
 * Opens the server form from the Sources "+".
 * @returns the form.
 */
async function openForm(): Promise<HTMLElement> {
    await userEvent.click(page.getByRole("button", { name: "Add source", exact: true }));
    await userEvent.click(page.getByRole("menuitem", { name: "Network data...", exact: true }));
    return screen.findByRole("form", { name: "Network data" });
}

/**
 * Where the app serves a fixture, on this page's own origin.
 * @param name - its file name.
 * @returns the absolute address.
 */
function fixtureUrl(name: string): string {
    const sample = PROTOTYPE_SAMPLES.find((each) => sampleName(each) === name);
    if (sample === undefined) {
        throw new Error(`no fixture ${name}`);
    }
    return new URL(sampleUrl(sample), location.href).href;
}

/**
 * Loads a graph file by address through the form's Load from URL.
 * @param url - the address.
 */
async function loadFromUrl(url: string): Promise<void> {
    const form = await openForm();
    await pick(form, "Kind", "Load from URL");
    await userEvent.type(page.elementLocator(form).getByRole("textbox", { name: "URL", exact: true }), url);
    await userEvent.click(page.elementLocator(form).getByRole("button", { name: "Load", exact: true }));
    await waitFor(() => {
        assert.isNull(screen.queryByRole("form", { name: "Network data" }));
    });
}

/**
 * Renders the workspace on the Data place with a project open and waits for the element.
 * @returns the element and its session.
 */
async function openDataPlace(): Promise<{ element: ElementTag; session: GraphSession }> {
    const store = createWorkspaceStore({ project: { name: "Server", id: 1 }, place: "data" });
    render(<Workspace store={store} />);
    let element: ElementTag | null = null;
    await waitFor(() => {
        element = document.querySelector("graphty-element");
        assert.isDefined(element?.session);
    });
    if (element === null) {
        throw new Error("the element never came up");
    }
    const found: ElementTag = element;
    return { element: found, session: found.session };
}

/**
 * Picks an option of a dropdown in the form by clicking it open and clicking the option.
 * @param form - the form.
 * @param label - the dropdown's label.
 * @param option - the option's text.
 */
async function pick(form: HTMLElement, label: string, option: string): Promise<void> {
    await userEvent.click(page.elementLocator(form).getByRole("combobox", { name: label, exact: true }));
    // The list opens in a portal, outside the form.
    await userEvent.click(page.getByRole("option", { name: option, exact: true }));
}

/**
 * A point on a node the element says is that node, in CSS pixels from the element's corner.
 * @param element - the element.
 * @param node - the node.
 * @returns the point.
 */
async function pointOn(element: ElementTag, node: string): Promise<{ x: number; y: number }> {
    await element.waitForStableFrame();
    const at = element.nodeScreenPosition(node);
    assert.isTrue(at?.visible, `${node} is on screen`);
    const point = { x: at?.x ?? 0, y: at?.y ?? 0 };
    assert.deepEqual(element.elementAt(point), { kind: "node", id: node });
    return point;
}

/**
 * Opens a workspace with one network load, and shows that load in the right panel.
 * @param source - the load.
 * @returns the session, and the right panel.
 */
async function openLoaded(source: {
    source: string;
    config: Record<string, unknown>;
}): Promise<{ session: GraphSession; panel: HTMLElement }> {
    render(<Workspace store={createWorkspaceStore({ project: { name: "Edit", id: 1 }, place: "data" })} />);
    const session = await waitFor(() => {
        const found = document.querySelector<ElementTag>("graphty-element")?.session;
        assert.isDefined(found);
        return found;
    });
    await session.data.import(source);
    const row = await screen.findByRole("listitem", { name: /server/ });
    await userEvent.click(row.querySelector<HTMLElement>("[data-testid=control-section-toggle]") ?? row);
    const panel = await screen.findByRole("complementary", { name: "Inspector" });
    await within(panel).findByRole("button", { name: "Edit source" });
    return { session, panel };
}

describe("editing a network source", () => {
    it("shows what it fetches, opens the form filled in, and Load replaces it in place; Undo restores", async () => {
        const { session, panel } = await openLoaded({
            source: EDITABLE,
            config: { mode: "query", query: "a,b", database: "people" },
        });
        const [{ key }] = session.data.sources();
        await within(panel).findByText("Database");
        within(panel).getByText("people");
        within(panel).getByText("a,b");

        await userEvent.click(page.elementLocator(panel).getByRole("button", { name: "Edit source", exact: true }));
        const form = await screen.findByRole("form", { name: "Network data" });
        const query = within(form).getByRole<HTMLTextAreaElement>("textbox", { name: "Query" });
        assert.strictEqual(query.value, "a,b");
        // Database and the sign-in are in the Connection group, which the load marks as set.
        const connection = await openGroup(form, "Connection");
        assert.strictEqual(
            within(connection).getByRole<HTMLInputElement>("textbox", { name: "Database" }).value,
            "people",
        );
        assert.strictEqual(within(connection).getByLabelText<HTMLInputElement>("Password").value, "");
        assert.isTrue(within(form).getByRole<HTMLInputElement>("combobox", { name: "Kind" }).disabled);

        await userEvent.clear(page.elementLocator(form).getByRole("textbox", { name: "Query", exact: true }));
        await userEvent.type(page.elementLocator(form).getByRole("textbox", { name: "Query", exact: true }), "x,y,z");
        await userEvent.click(page.elementLocator(form).getByRole("button", { name: "Load", exact: true }));
        await waitFor(() => {
            assert.isNull(screen.queryByRole("form", { name: "Network data" }));
        });
        assert.strictEqual(edited.query, "x,y,z");
        assert.strictEqual(session.data.statistics().nodeCount, 3);
        assert.strictEqual(session.data.sources()[0].key, key);

        await userEvent.keyboard("{Control>}z{/Control}");
        await waitFor(() => {
            assert.strictEqual(session.data.sourceSettings(key)?.config.query, "a,b");
        });
        assert.strictEqual(session.data.statistics().nodeCount, 2);
    });

    it("keeps a Web API's template values, shown and sent back", async () => {
        const { session, panel } = await openLoaded({
            source: TEMPLATED,
            config: { mapping: { nodes: "$" }, package: "webpack", version: "5" },
        });
        within(panel).getByText("package");
        await userEvent.click(page.elementLocator(panel).getByRole("button", { name: "Edit source", exact: true }));
        const form = await screen.findByRole("form", { name: "Network data" });
        // The template values are the load's own reading settings, in the Reading group.
        const reading = await openGroup(form, "Reading");
        const field = within(reading).getByRole<HTMLInputElement>("textbox", { name: "package" });
        assert.strictEqual(field.value, "webpack");
        await userEvent.clear(page.elementLocator(reading).getByRole("textbox", { name: "package", exact: true }));
        await userEvent.type(
            page.elementLocator(reading).getByRole("textbox", { name: "package", exact: true }),
            "vite",
        );
        await userEvent.click(page.elementLocator(form).getByRole("button", { name: "Load", exact: true }));
        await waitFor(() => {
            assert.isDefined(session.data.node("vite"));
        });
        assert.strictEqual(session.data.sourceSettings(session.data.sources()[0].key)?.config.version, "5");
    });

    it("shows no secret from a mapping in the panel or the form", async () => {
        const { panel } = await openLoaded({
            source: TEMPLATED,
            config: { mapping: { requests: { nodes: { path: "/p?api_key=sekrit&page=1" } } } },
        });
        assert.notInclude(panel.textContent, "sekrit");
        await userEvent.click(page.elementLocator(panel).getByRole("button", { name: "Edit source", exact: true }));
        const form = await screen.findByRole("form", { name: "Network data" });
        assert.notInclude(within(form).getByRole<HTMLTextAreaElement>("textbox", { name: "Mapping" }).value, "sekrit");
    });

    it("reuses the remembered login when the password is left empty", async () => {
        const { panel, session } = await openLoaded({ source: EDITABLE, config: { query: "a,b" } });
        const element = document.querySelector<ElementTag>("graphty-element");
        await element?.credentials.remember(
            { source: EDITABLE, endpoint: "https://editable.example" },
            credentials.basic("reader", "hunter2"),
        );
        await userEvent.click(page.elementLocator(panel).getByRole("button", { name: "Edit source", exact: true }));
        const form = await screen.findByRole("form", { name: "Network data" });
        // A load saved with a query and no Start still shows its query.
        assert.strictEqual(within(form).getByRole<HTMLTextAreaElement>("textbox", { name: "Query" }).value, "a,b");
        await userEvent.click(page.elementLocator(form).getByRole("button", { name: "Load", exact: true }));
        await waitFor(() => {
            assert.isNull(screen.queryByRole("form", { name: "Network data" }));
        });
        assert.strictEqual(session.data.loads()[0]?.credential?.username, "reader");
        assert.notInclude(JSON.stringify(session.data.sourceSettings(session.data.sources()[0].key)), "hunter2");
    });

    it("offers no edit for a file", async () => {
        render(<Workspace store={createWorkspaceStore({ project: { name: "Edit", id: 1 }, place: "data" })} />);
        const session = await waitFor(() => {
            const found = document.querySelector<ElementTag>("graphty-element")?.session;
            assert.isDefined(found);
            return found;
        });
        await session.data.import({ type: "csv", config: { data: "source,target\na,b\n" }, name: "ships.csv" });
        const row = await screen.findByRole("listitem", { name: /ships/ });
        await userEvent.click(row.querySelector<HTMLElement>("[data-testid=control-section-toggle]") ?? row);
        const panel = await screen.findByRole("complementary", { name: "Inspector" });
        await within(panel).findByText("Type");
        assert.isNull(within(panel).queryByRole("button", { name: "Edit source" }));
    });
});

describe("server sources on the real element", () => {
    beforeAll(async () => {
        await page.viewport(1366, 900);
    });

    it("opens Network data... from an open project, on NDEx, the first listed", async () => {
        await openDataPlace();
        const form = await openForm();
        assert.isNull(screen.queryByRole("dialog", { name: "Open network data" }), "never the start page's chooser");
        await waitFor(() => {
            assert.equal(within(form).getByRole<HTMLInputElement>("combobox", { name: "Kind" }).value, "NDEx");
        });
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.isNull(screen.queryByRole("form", { name: "Network data" }));
        });
    });

    it("tests, loads with a limit, loads more, expands, collapses and refreshes", async () => {
        const { element, session } = await openDataPlace();

        const form = await openForm();
        await pick(form, "Kind", "People server");
        // A server with a Start shows it; Query is its first, with the query box.
        assert.isNotNull(within(form).getByRole("tab", { name: "Query" }));
        assert.isNotNull(within(form).getByRole("textbox", { name: "Query" }));
        const expandGroup = await openGroup(form, "Expand on double-click");
        assert.isNotNull(within(expandGroup).getByRole("checkbox", { name: "Expand on double-click" }));
        await userEvent.click(
            page.elementLocator(expandGroup).getByRole("button", { name: "Close Expand on double-click", exact: true }),
        );
        const limit = (): Locator => page.elementLocator(form).getByRole("spinbutton", { name: "Limit", exact: true });
        await userEvent.clear(limit());
        // A number field commits on Tab, Enter or blur.
        await userEvent.type(limit(), "10{Tab}");

        await userEvent.click(page.elementLocator(form).getByRole("button", { name: "Test", exact: true }));
        const preview = await within(form).findByRole("group", { name: "Preview" });
        assert.include(preview.textContent, "Person 0");
        assert.isNotNull(within(preview).getByRole("list", { name: "Columns" }));
        assert.lengthOf(session.data.sources(), 0, "Test loads nothing");
        // The preview wraps inside the pop-over; it never widens it past Load.
        const dialog = screen.getByRole("dialog", { name: "Network data" });
        assert.isAtMost(dialog.getBoundingClientRect().width, 360);
        const loadButton = within(form).getByRole("button", { name: "Load" });
        assert.isAtMost(loadButton.getBoundingClientRect().right, window.innerWidth);

        await userEvent.click(page.elementLocator(form).getByRole("button", { name: "Load", exact: true }));
        await waitFor(() => {
            assert.lengthOf(session.data.nodes(), PAGE);
        });
        await waitFor(() => {
            assert.isNull(screen.queryByRole("form", { name: "Network data" }), "the form closes once loaded");
        });

        const row = await screen.findByRole("listitem", { name: /^People server/ });
        // The load takes focus to its new row.
        await waitFor(() => {
            assert.strictEqual(document.activeElement, row.querySelector("[aria-expanded]"));
        });
        await userEvent.hover(page.getByRole("listitem", { name: /^People server/ }));
        await userEvent.click(page.elementLocator(row).getByRole("button", { name: "Load more", exact: true }));
        await waitFor(() => {
            assert.lengthOf(session.data.nodes(), 2 * PAGE);
        });
        // A receipt names what Load more brought.
        await screen.findByText(`+${String(PAGE)} nodes`, { selector: ".cm-toast-message" });

        // The node menu: Expand... with its rows, then Collapse.
        await userEvent.click(element, { button: "right", position: await pointOn(element, "p0") });
        await userEvent.click(page.getByRole("menuitem", { name: /Expand/ }));
        await userEvent.click(page.getByRole("button", { name: "Expand", exact: true }));
        await waitFor(() => {
            assert.isDefined(session.data.node("p0-friend0"));
        });
        await userEvent.click(element, { button: "right", position: await pointOn(element, "p0") });
        await screen.findByRole("menuitem", { name: "Collapse" });
        // The server sent every neighbor, so the node offers no second Expand... (#7057).
        assert.isNull(screen.queryByRole("menuitem", { name: /Expand/ }));
        await userEvent.click(page.getByRole("menuitem", { name: "Collapse", exact: true }));
        await waitFor(() => {
            assert.isUndefined(session.data.node("p0-friend0"));
        });

        // A double-click expands, as the form asked.
        await userEvent.dblClick(element, { position: await pointOn(element, "p1") });
        await waitFor(() => {
            assert.isDefined(session.data.node("p1-friend2"));
        });
        await panelsCaughtUp(session);

        await userEvent.hover(page.getByRole("listitem", { name: /^People server/ }));
        await userEvent.click(page.elementLocator(row).getByRole("button", { name: "Refresh", exact: true }));
        await waitFor(() => {
            assert.isNotNull(screen.queryByText(/changed/, { selector: ".cm-toast-message" }));
        });
    });

    it("expands a node with Layout on Keep and moves no node drawn before (#11499)", async () => {
        const { element, session } = await openDataPlace();
        const form = await openForm();
        await pick(form, "Kind", "People server");
        await userEvent.click(page.elementLocator(form).getByRole("button", { name: "Load", exact: true }));
        await waitFor(() => {
            assert.isAbove(session.data.nodes().length, 0);
        });
        // A layout that places every node again when it runs, as the radial layout does.
        await session.layout.set("circular");
        assert.isTrue(await session.layout.settle(), "the layout came to rest");
        await element.waitForStableFrame();
        const drawn = session.data.nodes().map((node) => node.id);
        const where = (): unknown[] => drawn.map((id) => session.positions.get(id));
        const before = where();

        await userEvent.click(element, { button: "right", position: await pointOn(element, "p0") });
        await userEvent.click(page.getByRole("menuitem", { name: /Expand/ }));
        const keep = screen.getByRole<HTMLInputElement>("radio", { name: "Keep" });
        await userEvent.click(keep.labels?.[0] ?? keep);
        await userEvent.click(page.getByRole("button", { name: "Expand", exact: true }));
        await waitFor(() => {
            assert.isDefined(session.data.node("p0-friend0"));
        });
        assert.isTrue(await session.layout.settle(), "the layout came to rest");
        await element.waitForStableFrame();
        assert.deepEqual(where(), before, "every node drawn before the expansion stays where it was");
    });

    it("offers no Load more for a server that sends its graph whole, as NDEx does", async () => {
        const { session } = await openDataPlace();
        await session.data.import(
            { source: WHOLE, config: {}, name: "Whole" },
            { limits: { maxNodes: 1, onLimit: "stop" } },
        );
        const row = await screen.findByRole("listitem", { name: "Whole" });
        await userEvent.hover(page.getByRole("listitem", { name: "Whole", exact: true }));
        assert.isNotNull(within(row).getByRole("button", { name: "Refresh" }));
        assert.isNull(within(row).queryByRole("button", { name: "Load more" }));
    });

    it("sends a typed API key, remembers it on this machine and saves only its slot", async () => {
        const { element, session } = await openDataPlace();
        const form = await openForm();
        await pick(form, "Kind", "Keyed server");
        const connection = await openGroup(form, "Connection");
        assert.isNull(within(connection).queryByLabelText("Password"), "a key, not a sign-in");
        await userEvent.type(page.elementLocator(connection).getByLabelText("API key", { exact: true }), "sekret-key");
        await userEvent.click(page.elementLocator(form).getByRole("button", { name: "Load", exact: true }));
        await waitFor(() => {
            assert.lengthOf(session.data.nodes(), 2);
        });

        assert.strictEqual(session.data.loads()[0]?.credential?.kind, "api-key");
        const remembered = await element.credentials.lookup(KEYED, "https://keyed.example");
        assert.strictEqual(remembered?.kind, "api-key");
        const { text } = await session.project.save();
        assert.match(text, /"credentialSlot":\s*"default"/);
        assert.notInclude(text, "sekret-key", "the key is never in the project");
    });

    it("shows a counted server load as 10 of 171 in its closed entry's summary", async () => {
        const { session } = await openDataPlace();
        await session.data.import({ source: COUNTED, config: {}, name: "Counted" });
        const row = await screen.findByRole("listitem", { name: "Counted" });
        const header = row.querySelector<HTMLElement>("[data-testid=control-section-toggle]");
        assert.isNotNull(header);
        if (header?.getAttribute("aria-expanded") === "true") {
            await userEvent.click(page.elementLocator(row).getByCss("[data-testid=control-section-toggle]").first());
        }
        await waitFor(() => {
            assert.match(
                row.querySelector("[data-testid=control-section-summary]")?.textContent ?? "",
                /^10 of 171 nodes, /,
            );
        });
    });

    it("offers no Sign in, Start or Expand rows a source cannot use", async () => {
        await openDataPlace();
        const form = await openForm();
        await pick(form, "Kind", "OpenAlex");
        assert.isNull(within(form).queryByRole("tab", { name: "Query" }), "OpenAlex has no Start");
        const keyed = await openGroup(form, "Connection");
        assert.isNull(within(keyed).queryByLabelText("Password"));
        assert.isNotNull(within(keyed).getByLabelText("API key"), "OpenAlex takes an optional API key");
        await userEvent.click(
            page.elementLocator(keyed).getByRole("button", { name: "Close Connection", exact: true }),
        );
        assert.isNotNull(within(form).getByRole("textbox", { name: "Work" }));

        await pick(form, "Kind", "Neo4j");
        assert.isNull(within(form).queryByRole("combobox", { name: "Example" }), "samples are never in the form");
        const signIn = await openGroup(form, "Connection");
        assert.isNotNull(within(signIn).getByRole("textbox", { name: "User" }));
        await userEvent.click(
            page.elementLocator(signIn).getByRole("button", { name: "Close Connection", exact: true }),
        );
        await userEvent.click(page.elementLocator(form).getByText("Seed nodes", { exact: true }));
        assert.isNotNull(within(form).getByRole("textbox", { name: "Seed ids" }));
        assert.isNull(within(form).queryByRole("textbox", { name: "Query" }));

        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.isNull(screen.queryByRole("form", { name: "Network data" }));
        });
    });

    it("enables Test and Load only once the endpoint is filled", async () => {
        await openDataPlace();
        const form = await openForm();
        await pick(form, "Kind", "Neo4j");
        const testButton = within(form).getByRole<HTMLButtonElement>("button", { name: "Test" });
        const loadButton = within(form).getByRole<HTMLButtonElement>("button", { name: "Load" });
        assert.isTrue(testButton.disabled, "no endpoint, no Test");
        assert.isTrue(loadButton.disabled, "no endpoint, no Load");
        await userEvent.type(
            page.elementLocator(form).getByRole("textbox", { name: "Endpoint", exact: true }),
            "https://neo4j.example",
        );
        assert.isFalse(testButton.disabled);
        assert.isFalse(loadButton.disabled);

        // Rarely used rows are in groups behind the form's "...", each beside the form.
        assert.isNull(within(form).queryByRole("textbox", { name: "Database" }));
        assert.isNotNull(within(await openGroup(form, "Connection")).getByRole("textbox", { name: "Database" }));
        assert.isNotNull(within(await openGroup(form, "Expand on double-click")).getByLabelText("Expand limit"));
        assert.isNull(screen.queryByRole("dialog", { name: "Connection" }), "one group open at a time");
    });

    it("names the server that answered on the failure chip", async () => {
        const realFetch = globalThis.fetch;
        // Only the busy server's requests are answered here; nothing reaches the network.
        const busy = vi
            .spyOn(globalThis, "fetch")
            .mockImplementation((input, init) =>
                new URL(input instanceof Request ? input.url : input, location.href).origin === BUSY_ENDPOINT
                    ? Promise.resolve(new Response("", { status: 429, headers: { "retry-after": "0" } }))
                    : realFetch(input, init),
            );
        try {
            await openDataPlace();
            const form = await openForm();
            await pick(form, "Kind", "Busy server");
            await userEvent.click(page.elementLocator(form).getByRole("button", { name: "Test", exact: true }));
            const chip = await waitFor(() => {
                const found = form.querySelector('[data-code="E_SOURCE_QUOTA"]');
                assert.isNotNull(found);
                return found;
            });
            assert.strictEqual(chip?.textContent, "too many requests: busy.example");
        } finally {
            busy.mockRestore();
        }
    });

    it("words a file at an address it could not read, naming the format and the line", async () => {
        const realFetch = globalThis.fetch;
        const address = "https://files.example/friends.csv";
        // An edge list headed by two id columns naming the same ids: not a table graph-io can read.
        const files = vi
            .spyOn(globalThis, "fetch")
            .mockImplementation((input, init) =>
                new URL(input instanceof Request ? input.url : input, location.href).href === address
                    ? Promise.resolve(new Response("user_id,friend_id\nu1,u2\nu2,u3\n", { status: 200 }))
                    : realFetch(input, init),
            );
        try {
            await openDataPlace();
            const form = await openForm();
            await pick(form, "Kind", "Load from URL");
            await userEvent.type(page.elementLocator(form).getByRole("textbox", { name: "URL", exact: true }), address);
            await userEvent.click(page.elementLocator(form).getByRole("button", { name: "Load", exact: true }));
            const chip = await waitFor(() => {
                const found = form.querySelector('[data-code="E_PARSE_FAILED"]');
                assert.isNotNull(found);
                return found;
            });
            assert.strictEqual(chip?.textContent, "unreadable file: CSV, line 1");
        } finally {
            files.mockRestore();
        }
    });

    it("lists every kind of network this browser can reach, and Load from URL", async () => {
        await openDataPlace();
        const form = await openForm();
        await userEvent.click(page.elementLocator(form).getByRole("combobox", { name: "Kind", exact: true }));
        await screen.findByRole("option", { name: "NDEx" });
        const options = screen.getAllByRole("option").map((option) => option.textContent);
        for (const kind of [
            "NDEx",
            "Cypher database",
            "Neo4j",
            "Web API",
            "OpenAlex",
            "SPARQL endpoint",
            "Load from URL",
        ]) {
            assert.include(options, kind);
        }
        assert.notInclude(options, "Amazon Neptune", "graph-io marks Neptune unsupported in a browser");
    });

    it("tests and loads a graph file by address, with no Endpoint row", async () => {
        const { session } = await openDataPlace();
        const form = await openForm();
        await pick(form, "Kind", "Load from URL");
        assert.isNull(within(form).queryByRole("textbox", { name: "Endpoint" }));
        const loadButton = within(form).getByRole<HTMLButtonElement>("button", { name: "Load" });
        assert.isTrue(loadButton.disabled, "no address, no Load");
        await userEvent.type(
            page.elementLocator(form).getByRole("textbox", { name: "URL", exact: true }),
            fixtureUrl("suppliers.csv"),
        );
        assert.isFalse(loadButton.disabled);
        await userEvent.click(page.elementLocator(form).getByRole("button", { name: "Test", exact: true }));
        await within(form).findByRole("group", { name: "Preview" });
        assert.isNull(form.querySelector("[data-error]"));

        await userEvent.click(page.elementLocator(form).getByRole("button", { name: "Load", exact: true }));
        await screen.findByRole("listitem", { name: /^suppliers\.csv/ });
        assert.isAbove(session.data.nodes().length, 0);
    });

    it("takes a second file by address into a graph that holds data to the join screen, as Paste does", async () => {
        const { session } = await openDataPlace();
        await loadFromUrl(fixtureUrl("suppliers.csv"));
        await waitFor(() => {
            assert.deepEqual(
                session.data.sources().map((source) => source.name),
                ["suppliers.csv"],
            );
        });
        const nodes = session.data.nodes().length;
        await loadFromUrl(fixtureUrl("ships-to-2024-09.csv"));
        await screen.findByRole("region", { name: /^Join / });
        assert.lengthOf(session.data.sources(), 1, "nothing added before the reader chooses");
        assert.strictEqual(session.data.nodes().length, nodes);
    });

    it("keeps focus on Test while it reads", async () => {
        await openDataPlace();
        const form = await openForm();
        await pick(form, "Kind", "Slow server");
        const testButton = within(form).getByRole("button", { name: "Test" });
        await userEvent.click(page.elementLocator(form).getByRole("button", { name: "Test", exact: true }));
        await waitFor(() => {
            assert.equal(testButton.getAttribute("aria-disabled"), "true");
        });
        assert.equal(document.activeElement, testButton);
        release();
        await within(form).findByRole("group", { name: "Preview" });
        await waitFor(() => {
            assert.equal(testButton.getAttribute("aria-disabled"), "false");
        });
    });

    it("sends each of a source's own rows and the expansion's depth, direction, edge types and limit", async () => {
        const { element, session } = await openDataPlace();
        const form = await openForm();
        await pick(form, "Kind", "Tuned server");
        await userEvent.click(page.elementLocator(form).getByRole("checkbox", { name: "Verbose", exact: true }));
        await userEvent.type(
            page.elementLocator(form).getByRole("textbox", { name: "Retries", exact: true }),
            "3{Tab}",
        );
        // A choice of fewer than six is grouped buttons; the reader clicks a button's label.
        await userEvent.click(page.elementLocator(form).getByText("XML", { exact: true }));
        await userEvent.type(page.elementLocator(form).getByRole("textbox", { name: "Region", exact: true }), "eu");
        const group = await openGroup(form, "Expand on double-click");
        // Depth is a slider: one step right of 1 by the keyboard.
        await userEvent.click(page.elementLocator(group).getByRole("slider", { name: "Depth" }));
        await userEvent.keyboard("{Home}{ArrowRight}");
        const direction = within(group).getByRole<HTMLInputElement>("radio", { name: "In" });
        await userEvent.click(direction.labels?.[0] ?? direction);
        await userEvent.type(
            page.elementLocator(group).getByRole("textbox", { name: "Edge types", exact: true }),
            "knows",
        );
        const expandLimit = (): Locator =>
            page.elementLocator(group).getByRole("spinbutton", { name: "Expand limit", exact: true });
        await userEvent.clear(expandLimit());
        await userEvent.type(expandLimit(), "4{Tab}");

        await userEvent.click(page.elementLocator(form).getByRole("button", { name: "Load", exact: true }));
        await waitFor(() => {
            assert.lengthOf(session.data.nodes(), 2);
        });
        assert.deepInclude(tuned.params, { verbose: true, retries: 3, format: "xml", region: "eu" });

        // A double-click expands with what the form's expansion rows say.
        await userEvent.dblClick(element, { position: await pointOn(element, "t0") });
        await waitFor(() => {
            assert.deepEqual(tuned.request?.ids, ["t0"]);
        });
        assert.include(tuned.request, { depth: 2, direction: "in", limit: 4 });
        assert.deepEqual(tuned.request?.relationshipTypes, ["knows"]);
    });
});
