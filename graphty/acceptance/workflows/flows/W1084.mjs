/**
 * W1084 Open a FollowTheMoney Stream or Maltego Graph With Its Sources Intact: a Maltego export as
 * GraphML (15 entities, 18 links, 2 links naming an entity missing from the file) opens with its
 * types, source URLs and shares; the walk reads the import report, reviews the missing-entity
 * references on the issues chip, and checks the privacy chip says nothing leaves the machine.
 * FollowTheMoney and .mtgx readers, mapping interstitial entities to edges and per-element proof
 * documents are pending.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-15.json, W1084.
 */
import assert from "node:assert/strict";

import { bindStyle, filterCard } from "../prepare-data.mjs";
import { place } from "../steps.mjs";

/** Every request the page made after the prepare, and the app's own origin. */
const seen = { requests: [], origin: "" };

export default {
    id: "W1084",
    name: "Open a FollowTheMoney Stream or Maltego Graph With Its Sources Intact",
    data: "fixtures/w1084-maltego.graphml (15 entities, 18 links, 2 dangling)",

    async prepare(p) {
        await p.openFile("w1084-maltego.graphml");
        await bindStyle(p, "node.color", "type");
        // nodes carry a type too (Person, Company, Address), so the card names its side
        await filterCard(p, {
            name: "Ownership",
            side: "edges",
            steps: [{ op: "keep", rule: { kind: "categories", attribute: "data.type", values: ["Ownership"] } }],
        });
        await p.session(async (s) => {
            const hit = s.find("Ana Lima").records.find((r) => r.kind === "node");
            await s.selection.apply({ nodes: [hit.id] }, "replace", { cause: "user" });
        });
        seen.origin = new URL(p.page.url()).origin;
        p.page.on("request", (request) => seen.requests.push(request.url()));
    },

    async walk(u) {
        await u.step("3. Read the import counts and unmatched references", async () => {
            await place(u, "Data");
            await u.page.getByRole("tab", { name: "Sources", exact: true }).click();
            await u.page.getByRole("listitem", { name: "w1084-maltego.graphml", exact: true }).waitFor();
        });
        await u.step("4. Review the missing-entity references after load", async () => {
            await u.click(u.page.getByRole("button", { name: /^\d+ issues? in / }));
            // the list names the 2 edges whose end is not in the file, and offers their fixes
            await u.page
                .getByRole("radiogroup", { name: /^Fix: 2 edges with an unknown (end|source|target)$/ })
                .waitFor();
        });
        await u.step("6. Check that nothing leaves the machine", async () => {
            await u.key("Escape");
            const chip = u.page.getByRole("button", { name: "Local only", exact: true });
            await chip.hover();
            // the tooltip saying nothing is sent must show, or the step fails
            await u.page
                .getByRole("tooltip")
                .filter({ hasText: /Nothing is sent/ })
                .waitFor();
            await u.click(chip);
        });
    },

    checks: {
        "the source's line states the nodes and edges the load made": async (g) => {
            const report = await g.session((s) => s.data.lastImport()?.counts);
            const text = await g.page.getByRole("listitem", { name: "w1084-maltego.graphml", exact: true }).innerText();
            assert.match(text, new RegExp(String.raw`\b${report.nodes}\b`), text);
            assert.match(text, new RegExp(String.raw`\b${report.edges}\b`), text);
        },
        "the issues name the 2 unknown edge ends, with the fixes offered": async (g) => {
            const issue = await g.session((s) => {
                const i = s.data.issues().find((x) => x.code === "unknown-end");
                return i && { count: i.count, fixes: [...i.fixes], examples: JSON.stringify(i.params) };
            });
            assert.equal(issue?.count, 2, JSON.stringify(issue));
            assert.ok(issue.examples.includes("e99") && issue.examples.includes("e98"), issue.examples);
            assert.ok(issue.fixes.length > 0);
        },
        "the privacy chip read Local only, its tooltip says nothing is sent, and it opened Settings > Privacy": async (
            g,
        ) => {
            const settings = g.page.getByRole("dialog", { name: "Settings" });
            assert.ok(await settings.getByRole("switch", { name: "Share usage data" }).isVisible());
        },
        "no request during the walk left the app's own origin": async () => {
            const away = seen.requests.filter(
                (url) => !url.startsWith(seen.origin) && !url.startsWith("data:") && !url.startsWith("blob:"),
            );
            assert.deepEqual(away, []);
        },
        "every entity keeps its type, 10 their source URL, and every link its type, Ownership ones their share": async (
            g,
        ) => {
            const { nodes, edges } = await g.session((s) => ({
                nodes: s.data
                    .nodes({ scope: "graph" })
                    .filter((n) => /^e\d+$/.test(String(n.id)) && Number(String(n.id).slice(1)) <= 15)
                    .map((n) => ({ type: n.type, url: n.sourceUrl })),
                edges: s.data.edges({ scope: "graph" }).map((e) => ({ type: e.type, share: e.share })),
            }));
            assert.equal(nodes.length, 15);
            assert.ok(nodes.every((n) => ["Person", "Company", "Address"].includes(n.type)));
            assert.equal(nodes.filter((n) => typeof n.url === "string" && n.url.startsWith("https://")).length, 10);
            assert.ok(
                edges.every((e) => ["Ownership", "Directorship"].includes(e.type)),
                JSON.stringify(edges),
            );
            assert.ok(edges.filter((e) => e.type === "Ownership").every((e) => typeof e.share === "number"));
        },
    },

    pending: [
        {
            step: 1,
            action: "Drop a FollowTheMoney .ftm / .ijson stream or a .mtgx archive",
            reason: "investigation-format-import (pending: missing; shared step open-an-unsupported-format): no FollowTheMoney or .mtgx reader",
        },
        {
            step: 2,
            action: "Choose which interstitial entities (Ownership, Membership, Payment) become edges keeping their dates and shares",
            reason: "typed-heterogeneous-graphs (missing): no interstitial-to-edge mapping",
        },
        {
            step: 5,
            action: "Open the proof document of any node or edge and count those without one",
            reason: "provenance-tracking (missing): no per-element source document link",
        },
    ],
    knownBugs: [],
};
