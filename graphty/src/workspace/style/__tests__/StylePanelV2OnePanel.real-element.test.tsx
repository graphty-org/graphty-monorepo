/**
 * One setting, one panel ("make sure we aren't duplicating settings across multiple panels", owner, 2026-11-27,
 * #10950), on the REAL graphty-element driven by real clicks: every line Graph settings draws is read from the
 * page, then every row of a node layer and an edge layer is opened, with every group of its pop-over, and no line
 * there sets the per-layer twin of a graph setting. graphty-element names a graph-wide setting and its per-layer
 * twin alike: `labels.<x>` is a label style's `<x>`, and `node.<x>` or `<x>` is the channel `node.<x>` or `edge.<x>`.
 * v2-one-path.test.ts sweeps the same rule over every rubric line, rows not added here included.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { withFeatures } from "../../../test/features";
import { waitFor, within } from "../../../test/test-utils";
import { showKind } from "./kindTab";
import { groupNames, openGroup, openProject, openStyle } from "./v2Harness";

/**
 * The per-layer lines a graph setting would be duplicated by.
 * @param key - the graph setting's line.
 * @returns the Style lines' `data-line`s.
 */
function twins(key: string): readonly string[] {
    const [scope, ...rest] = key.split(".");
    const own = rest.join(".");
    if (scope === "labels") {
        return [`node.labelStyle.${own}`, `edge.labelStyle.${own}`];
    }
    const bare = scope === "node" || scope === "edge" ? own : key;
    return [`node.${bare}`, `edge.${bare}`];
}

/**
 * Every line's `data-line` under an element.
 * @param root - the element.
 * @returns the lines.
 */
function linesIn(root: Element): string[] {
    return [...root.querySelectorAll<HTMLElement>("[data-line]")].map((line) => line.dataset.line ?? "");
}

/**
 * Opens every row's settings pop-over in the open Style tab, and every group of each, as a reader does.
 * @param tab - the Style tab.
 * @returns every line drawn, with the row it is in.
 */
async function everyRowLine(tab: HTMLElement): Promise<Map<string, string>> {
    const found = new Map<string, string>();
    const rows = [...tab.querySelectorAll<HTMLElement>("[data-thing]")];
    for (const row of rows) {
        for (const line of linesIn(row)) {
            found.set(line, `${row.dataset.thing ?? ""} row`);
        }
        if (within(row).queryAllByRole("button", { name: / settings/i }).length === 0) {
            continue;
        }
        await userEvent.click(
            page
                .elementLocator(row)
                .getByRole("button", { name: / settings/i })
                .first(),
        );
        const pop = await waitFor(() => {
            const open = document.querySelector<HTMLElement>("[data-thing-popover]");
            assert.isNotNull(open, `${row.dataset.thing ?? ""} pop-over`);
            return open;
        });
        for (const line of linesIn(pop)) {
            found.set(line, `${row.dataset.thing ?? ""} pop-over`);
        }
        for (const name of await groupNames(pop)) {
            const group = await openGroup(pop, name);
            for (const line of linesIn(group)) {
                found.set(line, `${row.dataset.thing ?? ""} ${name}`);
            }
            await userEvent.keyboard("{Escape}");
            await waitFor(() => {
                assert.isNull(document.querySelector("[data-group-pop]"));
            });
        }
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.isNull(document.querySelector("[data-thing-popover]"));
        });
    }
    return found;
}

describe("Style panel v2: no setting in two panels", () => {
    withFeatures(["file-styles", "style-panel-v2"]);

    it("no line of a layer's Style sets what a Graph settings line sets", async () => {
        const { session, id } = await openProject({ inspected: { kind: "graph" } });
        await session.data.addEdges([{ source: "a", target: "b" }]);
        await session.styles.update(id, {
            set: { "node.color": "#E8590C", "node.size": 2, "node.label": "Hello" },
        });
        await session.styles.add({
            name: "Links",
            target: "edge",
            selector: { match: "everything" },
            set: { "edge.color": "#E8590C", "edge.width": 2, "edge.label": "Hi" },
        });
        await session.styles.settled();

        await userEvent.click(page.getByRole("tab", { name: "Style", exact: true }));
        const graphSettings = await waitFor(() => {
            const found = document.querySelector<HTMLElement>("[data-graph-settings-v2]");
            assert.isNotNull(found);
            return found;
        });
        const settings = linesIn(graphSettings);
        assert.includeMembers(settings, ["node.sizeSpace", "labels.declutter"], "the sweep reads Graph settings");

        const styleLines = new Map<string, string>();
        for (const [layer, kind] of [
            ["Key people", "node"],
            ["Links", "edge"],
        ] as const) {
            const tab = await openStyle(layer);
            await showKind(kind);
            for (const [line, where] of await everyRowLine(tab)) {
                styleLines.set(line, `${layer} ${where}`);
            }
        }
        assert.includeMembers(
            [...styleLines.keys()],
            ["node.size", "node.labelStyle.weight", "edge.width"],
            "the sweep opened the Size, Label and edge rows",
        );

        const found = settings.flatMap((key) =>
            twins(key)
                .filter((twin) => styleLines.has(twin))
                .map((twin) => `${key}: ${styleLines.get(twin) ?? twin}`),
        );
        assert.deepEqual(found, [], "a graph setting with a line in a layer's Style too");
    });
});
