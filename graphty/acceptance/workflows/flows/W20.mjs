/**
 * W20 Gene List to Interaction Network with Expression Overlay: an interaction network's largest
 * component with an expression table joined on by gene name, colored by logFC on a scale centered
 * on 0, sized by gal4RGexp, labeled by name, and the legend. The test prepares the state and walks
 * the legend; mapping identifiers between namespaces is pending.
 *
 * Data: design/ui/studio/tool/files/yeast-galactose.graphml and fixtures/yeast-expression.csv
 * (name,logFC: one row per named gene of the largest component, logFC -3 to 3). Two nodes of the
 * largest component carry an empty name in the file, so they cannot be joined by name and carry no
 * logFC.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-01.json, W20.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { canvasTool } from "../steps.mjs";

const here = dirname(fileURLToPath(import.meta.url));

/**
 * A data file's text, found as u.file finds it: fixtures/ first, then the design studio's files.
 * (The test cannot import the runner's own fileOf: the runner imports this file.)
 * @param name the file's name
 * @returns its text
 */
const textOf = (name) => {
    const own = join(here, "../fixtures", name);
    return readFileSync(existsSync(own) ? own : join(here, "../../../../design/ui/studio/tool/files", name), "utf8");
};

export default {
    id: "W20",
    name: "Gene List to Interaction Network with Expression Overlay",
    data: "yeast-galactose.graphml; and fixtures/yeast-expression.csv (name,logFC; one row per named gene of the largest component)",

    async prepare(p) {
        await p.openFile("yeast-galactose.graphml");
        await p.session(async (s, text) => {
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "member", of: "largest-component" },
                name: "Largest component",
            });
            const file = new File([text], "yeast-expression.csv", { type: "text/csv" });
            // joined through a draft onto the graph: session.data.import drops a join choice
            // (issue #11096)
            const joined = await s.data.prepare({ config: { file }, name: file.name }, { onto: "graph" });
            await joined.load({ join: { keys: [{ file: "name", graph: "data.name" }], columns: ["logFC"] } });
            // bind-a-node-style-to-a-column, three times on the Everything node layer
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
            const propose = (name, channel) => {
                const proposal = s.styles.proposeEncoding({ column: { kind: "node", name }, channel });
                if (!proposal.ok) throw new Error(`no ${channel} binding: ${JSON.stringify(proposal)}`);
                return proposal.binding;
            };
            const channels = new Set(["node.color", "node.size", "node.label"]);
            const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => !channels.has(c)));
            await s.styles.update(own.id, {
                set,
                encode: {
                    ...own.encode,
                    // centered on 0: the proposal names the default sequential palette, so a diverging
                    // palette is named with the midpoint, as the Style panel's palette picker does
                    "node.color": {
                        ...propose("logFC", "node.color"),
                        palette: s.catalog.palettes().find((palette) => palette.kind === "diverging").id,
                        midpoint: 0,
                    },
                    "node.size": propose("gal4RGexp", "node.size"),
                    "node.label": propose("name", "node.label"),
                },
            });
            await s.layout.set("force", { engine: "forceatlas2", options: { seed: 1 } });
            await s.layout.settle();
        }, textOf("yeast-expression.csv"));
    },

    async walk(u) {
        await u.step("11. Show the legend", async () => {
            const legend = canvasTool(u, "Legend");
            if ((await legend.getAttribute("aria-pressed")) !== "true") await u.click(legend);
        });
    },

    checks: {
        "the Legend region shows the diverging logFC scale and the gal4RGexp size": async (g) => {
            // the region itself names what it keys, each section titled "<Property>: <name>"
            const legend = await g.page.getByRole("region", { name: "Legend" }).innerText();
            for (const name of ["logFC", "gal4RGexp"])
                assert.ok(legend.includes(`: ${name}`), `the Legend lists ${name}: ${legend}`);
            const blocks = await g.session((s) =>
                s.styles
                    .legend()
                    .map((b) => ({ channel: b.channel, kind: b.kind, field: JSON.stringify(b.field ?? null) })),
            );
            assert.ok(
                blocks.some((b) => b.channel === "node.color" && b.kind === "diverging" && b.field.includes("logFC")),
                JSON.stringify(blocks),
            );
            assert.ok(
                blocks.some((b) => b.channel === "node.size" && b.field.includes("gal4RGexp")),
                JSON.stringify(blocks),
            );
        },
        "the visible graph is the largest component, and every named gene in it carries logFC": async (g) => {
            const facts = await g.session((s) => {
                const shown = s.data.nodes({ scope: "visible" });
                return {
                    shown: shown.length,
                    largest: s.data.statistics({ scope: "all" }).components.largestSize,
                    // an empty name names no gene: two nodes carry one
                    missing: shown.filter(
                        (n) => typeof n.name === "string" && n.name !== "" && typeof n.logFC !== "number",
                    ).length,
                    joined: shown.filter((n) => typeof n.logFC === "number").length,
                };
            });
            assert.equal(facts.shown, facts.largest);
            assert.equal(facts.missing, 0);
            assert.equal(facts.joined, 247);
        },
        "a negative-logFC gene and a positive-logFC gene take colors from opposite ends": async (g) => {
            const colors = await g.session((s) => {
                const shown = s.data.nodes({ scope: "visible" }).filter((n) => typeof n.logFC === "number");
                shown.sort((a, b) => a.logFC - b.logFC);
                const color = (n) => s.styles.explain({ node: n.id }).merged["node.color"]?.hex;
                const zero = shown.find((n) => n.logFC === 0);
                return { low: color(shown[0]), high: color(shown.at(-1)), mid: zero ? color(zero) : null };
            });
            assert.notEqual(colors.low, colors.high);
            if (colors.mid) assert.ok(colors.mid !== colors.low && colors.mid !== colors.high, JSON.stringify(colors));
        },
        "node size follows gal4RGexp and labels read name": async (g) => {
            const facts = await g.session((s) => {
                const rows = s.data
                    .nodes({ scope: "visible" })
                    .filter((n) => typeof n.gal4RGexp === "number")
                    .map((n) => ({ v: n.gal4RGexp, look: s.styles.explain({ node: n.id }).merged, name: n.name }));
                rows.sort((a, b) => a.v - b.v);
                const named = rows.find((r) => typeof r.name === "string" && r.name !== "");
                return {
                    low: rows[0].look["node.size"],
                    high: rows.at(-1).look["node.size"],
                    label: JSON.stringify(named.look["node.label"]),
                    name: named.name,
                };
            });
            assert.ok(facts.high > facts.low, JSON.stringify(facts));
            assert.ok(facts.label.includes(facts.name), JSON.stringify(facts));
        },
    },

    pending: [
        {
            step: 4,
            action: "Map gene identifiers between namespaces",
            reason: "pending shared step map-identifiers: missing; no identifier mapping",
        },
    ],
    knownBugs: [],
};
