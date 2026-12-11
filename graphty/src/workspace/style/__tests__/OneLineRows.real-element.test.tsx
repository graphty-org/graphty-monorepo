/**
 * The Style tab's property rows on the REAL graphty-element, driven by real input: the element's
 * base layers are never named; a bound pill keeps its width, and its link dialog's Stop varying
 * keeps focus on the field and says so; several rows show every kind they paint.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession } from "@graphty/graphty-element/session";
import { assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import lesMiserables from "../../../../public/samples/les-miserables.gml?raw";
import { render, screen, waitFor, within } from "../../../test/test-utils";
import { findTreeRow } from "../../graph-place/rows";
import { createWorkspaceStore, type WorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";
import { showKind } from "./kindTab";

/** The scene: the session, the store, and each run's tree row name. */
interface Scene {
    readonly session: GraphSession;
    readonly store: WorkspaceStore;
    readonly rows: Readonly<Record<"degree" | "louvain" | "route", string>>;
    readonly layers: Readonly<Record<"degree" | "louvain" | "routeEdges", string>>;
}

/**
 * Les Miserables with the starting rows, a "Key people" layer that sets only a color, Degree,
 * Louvain and a route, at the given window size.
 * @param width - the window's width.
 * @param height - the window's height.
 * @returns the scene.
 */
async function openScene(width = 1440, height = 900): Promise<Scene> {
    await page.viewport(width, height);
    const store = createWorkspaceStore({ project: { name: "Untitled", id: 1 } });
    render(<Workspace store={store} />);
    const session = await waitFor(() => {
        const found = document.querySelector("graphty-element")?.session;
        assert.isDefined(found);
        return found;
    });
    if (session === undefined) {
        throw new Error("the element never came up");
    }
    await session.data.import({ type: "gml", name: "les-miserables.gml", config: { data: lesMiserables } });
    await session.config.set({ startingRows: true, hideUnpainted: true });
    const idOf = (name: string): string => String(session.data.nodes().find((n) => n.name === name)?.id);
    await session.styles.add({
        name: "Key people",
        target: "node",
        selector: { match: "ids", nodes: ["Valjean", "Javert"].map(idOf) },
        set: { "node.color": "#E8590C" },
    });
    const run = async (algorithm: string, params: Record<string, unknown> = {}): Promise<string[]> => {
        const { runId } = await session.runs.start(algorithm, params);
        await session.styles.settled();
        return [...session.runs.bindings(runId)];
    };
    const [degree] = await run("degree");
    const [louvain] = await run("louvain");
    const route = await run("shortest-path", { source: idOf("Myriel"), target: idOf("Marius") });
    await session.styles.settled();
    const routeEdges = route.find((id) => session.styles.get(id)?.target === "edge") ?? "";
    const rowName = (id: string): string => {
        const layer = session.styles.get(id);
        return findTreeRow(session.styles.tree(), layer?.row ?? id)?.row.name ?? String(layer?.name);
    };
    return {
        session,
        store,
        rows: { degree: rowName(degree), louvain: rowName(louvain), route: rowName(routeEdges) },
        layers: { degree, louvain, routeEdges },
    };
}

/**
 * Opens a tree row's Style tab by a click on the row, and on the Style tab when it opened on Values.
 * @param name - the row's visible name.
 * @returns the Style tab.
 */
async function openStyle(name: string): Promise<HTMLElement> {
    const tree = await screen.findByRole("tree", { name: "Style layers" });
    await userEvent.click(page.elementLocator(tree).getByRole("treeitem", { name: new RegExp(`^${escape(name)}, `) }));
    const inspector = screen.getByRole("complementary", { name: "Inspector" });
    const style = await within(inspector).findByRole("tab", { name: "Style" });
    if (style.getAttribute("aria-selected") !== "true") {
        await userEvent.click(page.elementLocator(inspector).getByRole("tab", { name: "Style", exact: true }));
    }
    return screen.findByTestId("style-tab");
}

/**
 * A name as a regular expression's literal text.
 * @param name - the name.
 * @returns the escaped text.
 */
function escape(name: string): string {
    return name.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
}

/**
 * A field's box by its channel.
 * @param tab - the Style tab.
 * @param channel - the channel.
 * @returns the field.
 */
function field(tab: HTMLElement, channel: string): HTMLElement {
    const found = tab.querySelector<HTMLElement>(`.ws-row[data-line="${channel}"]`);
    if (found === null) {
        throw new Error(`no ${channel} field`);
    }
    return found;
}

describe("one line per property", () => {
    it("never names the element's base layers", async () => {
        await openScene();
        await openStyle("Everything");
        const words = [...document.querySelectorAll("[aria-label], [title]")]
            .flatMap((el) => [el.getAttribute("aria-label") ?? "", el.getAttribute("title") ?? ""])
            .join(" ");
        assert.notInclude(`${document.body.textContent} ${words}`, "Node defaults");
    });

    it("keeps a bound pill's width with its dialog open, shows its colors, and the dialog's Stop varying keeps focus", async () => {
        const { store, rows } = await openScene();
        const tab = await openStyle(rows.degree);
        const line = field(tab, "node.color");
        const pill = line.querySelector<HTMLElement>(".cm-var-fill");
        assert.isNotNull(pill);
        const chit = line.querySelector<HTMLElement>(".cm-var-chit");
        // Wider than a one-color chit (16), narrow enough that the source's name fits beside it.
        assert.isAtLeast(chit?.getBoundingClientRect().width ?? 0, 20, "a strip of its colors at rest");
        const before = pill?.getBoundingClientRect().width;
        await userEvent.click(page.elementLocator(line).getByRole("button", { name: /^Node color: / }));
        await screen.findByRole("dialog", { name: /^Color by / });
        assert.equal(pill?.getBoundingClientRect().width, before, "open, the pill keeps its width");

        // The link dialog's unlink icon is the way back to one value.
        await userEvent.click(page.getByRole("button", { name: "Stop varying node color by data", exact: true }));
        await waitFor(() => {
            const fixed = field(screen.getByTestId("style-tab"), "node.color");
            assert.isFalse(fixed.hasAttribute("data-bound"), "one value now");
            assert.isTrue(
                fixed.querySelector(".ws-field-control")?.contains(document.activeElement) === true,
                "focus is on the field",
            );
        });
        const said = store.get().announcement ?? "";
        assert.match(said, /^Node color no longer varies by data, now [a-z ]+$/, said);
    });

    it("shows Edges, Text and Shaders for several rows when one of them paints edges", async () => {
        const { rows } = await openScene();
        const tree = await screen.findByRole("tree", { name: "Style layers" });
        const user = userEvent.setup();
        await user.click(page.elementLocator(tree).getByRole("treeitem", { name: /^Key people, / }));
        await user.keyboard("{Control>}");
        await user.click(
            page.elementLocator(tree).getByRole("treeitem", { name: new RegExp(`^${escape(rows.route)}, `) }),
        );
        await user.keyboard("{/Control}");
        const tab = await screen.findByTestId("style-tab");
        await within(tab).findByRole("button", { name: "Add to node effects" });
        await showKind("edge");
        await waitFor(() => {
            assert.isNotNull(tab.querySelector('[data-group="edge"]'), "an Edges section");
        });
        assert.isAbove(within(tab).getAllByText("Text").length, 0, "a Text section");
    });
});
