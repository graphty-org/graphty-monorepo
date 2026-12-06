/**
 * W3096 Debug a Robot's Node-and-Topic Wiring on the Live ROS Graph: a ROS graph as rqt_graph
 * saves it (8 nodes, 10 topics, publisher -> topic -> subscriber), the logging and parameter
 * plumbing filtered out, drawn left to right (Layered, Graphviz), the topics with no publisher
 * painted red, then kept to /detector's neighborhood with /scan selected, all prepared through
 * graphty-element. The walk diagnoses /scan in the inspector: its Degree row, then its
 * neighborhood (G) followed In, which shows that nothing publishes to it, then followed All, which
 * names /detector as its one connection. Refreshing from the
 * running robot, QoS checks, collapsing a namespace and writing a fix back are pending.
 *
 * The node inspector's Degree row counts every connection (1 for /scan, its subscriber /detector);
 * the incoming count is read where the app shows it, in the neighborhood view with Follow In (the
 * walk waits for "/scan and 0 connections" there, since the checks read only the end state, which
 * is Follow All). That view selects the neighborhood, so the check reads /scan as one of the
 * selected nodes.
 *
 * Data: fixtures/rosgraph.dot (from fixtures/make-law-genealogy-evidence-files.mjs): /scan has
 * /detector as its only subscriber and no publisher; /cmd_vel_raw has a publisher and no subscriber.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-16.json, W3096.
 */
import assert from "node:assert/strict";

import { layerMembers } from "../prepare-analysis.mjs";
import { follow, neighborhood } from "../steps.mjs";

export default {
    id: "W3096",
    name: "Debug a Robot's Node-and-Topic Wiring on the Live ROS Graph",
    data: "fixtures/rosgraph.dot: 8 ROS nodes and 10 topics with type and namespace, 21 wires",

    async prepare(p) {
        await p.openFile("rosgraph.dot");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [18, 21]);
        await p.session(async (s) => {
            await s.visibility.addCondition({
                effect: "exclude",
                name: "Logging and parameters",
                rule: { kind: "text", reads: "id", mode: "regex", text: "rosout|param" },
            });
            await s.layout.set("graphviz-dot", { options: { rankdir: "LR" } });
            await s.layout.settle();
            // before the neighborhood card, so the layer's matches cover the whole graph
            await s.styles.add({
                name: "No publisher",
                target: "node",
                selector: {
                    match: "rule",
                    where: {
                        kind: "all",
                        of: [
                            { kind: "categories", attribute: "data.type", values: ["topic"] },
                            { kind: "degree", max: 0, direction: "in" },
                        ],
                    },
                },
                set: { "node.color": "#D62728" },
            });
            await s.visibility.addCondition({
                effect: "keep",
                name: "Around /detector",
                rule: { kind: "neighborhood", seeds: ["/detector"], depth: 1 },
            });
            await s.selection.apply({ nodes: ["/scan"] }, "replace", { cause: "user" });
        });
    },

    async walk(u) {
        await u.step("2. Diagnose the selected /scan topic", async () => {
            const inspector = u.page.getByRole("complementary", { name: "Inspector" });
            await inspector.getByRole("heading", { name: "/scan", level: 2 }).waitFor();
            await inspector.getByRole("tab", { name: "Values", exact: true }).click();
            await inspector.getByRole("group", { name: "Summary values" }).waitFor();
            await neighborhood(u, "/scan");
            await follow(u, "In");
            // the user reads the incoming side: /scan with no connection, nothing publishes to it
            await u.page.getByRole("group", { name: /^\/scan and 0 connections/ }).waitFor();
            await follow(u, "All");
        });
    },

    checks: {
        "the neighborhood followed All names /detector as /scan's only connection": async (g) => {
            const group = g.page.getByRole("group", { name: /^\/scan and 1 connection\b/ });
            assert.ok(await group.isVisible());
            assert.match(await group.innerText(), /\/detector/);
        },
        "/scan's one connection is /detector, and its in-degree is 0": async (g) => {
            const r = await g.session((s) => ({
                neighbors: s.data.neighbors("/scan", { limit: Infinity }).records.map((x) => String(x.node.id)),
                inDegree: s.styles.valueAt({ node: "/scan" }, "graphty.inDegree"),
            }));
            assert.deepEqual(r, { neighbors: ["/detector"], inDegree: 0 });
        },
        "/scan is shown and selected": async (g) => {
            const r = await g.session((s) => ({
                selected: s.selection.nodes.includes("/scan"),
                shown: s.data.nodes({ scope: "visible" }).some((n) => n.id === "/scan"),
            }));
            assert.deepEqual(r, { selected: true, shown: true });
        },
        "the shown nodes are /detector and its neighbors, without the logging and parameter plumbing": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s.data
                        .nodes({ scope: "visible" })
                        .map((n) => String(n.id))
                        .sort(),
                ),
                ["/detections", "/detector", "/image_raw", "/scan"],
            ),
        "every shown wire runs left to right, publisher to topic to subscriber": async (g) => {
            const wires = await g.session((s) =>
                s.data
                    .edges({ scope: "visible" })
                    .map((e) => [e.source, e.target, s.positions.get(e.source).x, s.positions.get(e.target).x]),
            );
            assert.ok(wires.length >= 3, JSON.stringify(wires));
            for (const [a, b, ax, bx] of wires) assert.ok(ax < bx, `${a} left of ${b}`);
        },
        "the No publisher layer paints exactly /scan": async (g) =>
            assert.deepEqual(await layerMembers(g, "No publisher"), ["/scan"]),
    },

    pending: [
        {
            step: 1,
            action: "Refresh from the running system",
            reason: "missing: no live ROS bridge (refresh-a-network-source is proven on a web-address source)",
        },
        {
            step: 3,
            action: "Check QoS and message type compatibility on each wire",
            reason: "missing: pubsub-connection-diagnostics covers only the degree test",
        },
        {
            step: 4,
            action: "Collapse a namespace into one node",
            reason: "pending shared step collapse-a-group (assistant only)",
        },
        {
            step: 5,
            action: "Change the setting that fixes the wire",
            reason: "missing: the app cannot write back to the robot",
        },
    ],
    knownBugs: [],
};
