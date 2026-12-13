/**
 * W415 Team Cyber Analysis on HoloLens 2 (Virtual Data Explorer): a small network session log laid
 * out by logical position. Prepared: edges as wide as their session count and as opaque as their
 * bytes, node shape by host type, the five hosts sending the most bytes selected (X2 then leaves the
 * selection, as the card hides it), a card keeping two hops around X1, the shortest route from X1
 * to the compromised S3 and a note on S3. Every runnable step is a shared step, so the walk is
 * empty. The immersive session is pending (no WebXR device in headless Chromium) and a shared
 * multi-user space is missing in the app.
 *
 * Data: fixtures/hosts.gexf (made by fixtures/make-research-network-files.mjs).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-14.json, W415.
 */
import assert from "node:assert/strict";

import { bindStyle, latestPath, look, rises } from "../prepare-data.mjs";

export default {
    id: "W415",
    name: "Team Cyber Analysis on HoloLens 2 (Virtual Data Explorer)",
    data: "fixtures/hosts.gexf (9 hosts at logical positions, 9 directed session edges)",

    async prepare(p) {
        await p.openFile("hosts.gexf");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [9, 9]);
        await bindStyle(p, "edge.width", "sessions");
        await bindStyle(p, "edge.opacity", "bytes");
        await bindStyle(p, "node.shape", "type");
        await p.session(async (s) => {
            // find-a-node: a top-5 cut on a data column is a threshold rule scope
            await s.selection.apply(
                {
                    scope: {
                        define: {
                            kind: "rule",
                            where: { kind: "threshold", path: "data.out_bytes", top: 5 },
                            reading: "induced",
                        },
                    },
                },
                "replace",
                { cause: "user" },
            );
        });
        // the top-5 cut finds the five hosts sending the most bytes, on the whole graph
        assert.deepEqual(await p.session((s) => [...s.selection.nodes].map(String).sort()), [
            "S2",
            "W1",
            "W2",
            "X1",
            "X2",
        ]);
        await p.session(async (s) => {
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "neighborhood", seeds: ["X1"], depth: 2 },
            });
            // A run reads the shown graph unless told otherwise, and the two-hop card above hides S3,
            // so the route is found on the whole graph (the plan's call, plus the scope)
            await s.runs.start(
                "shortest-path",
                { source: "X1", target: "S3" },
                { scope: "graph", style: { name: "Shortest path" } },
            );
            await s.notes.add({ text: "Lateral movement X1 to S3 through W2 and S2", targets: [{ node: "S3" }] });
        });
    },

    async walk() {
        // every runnable step of this workflow is a shared step, prepared above
    },

    checks: {
        // The prepare saw all five selected. With the app's working graph on, a filter drops what it
        // hides from the selection (graphty-element VisibilityApi dropHiddenSelection, owner decision
        // B), and the two-hop card hides X2, so four of the five stay selected.
        "the top senders the two-hop card keeps stay selected, X2 dropped with the card": async (g) =>
            assert.deepEqual(await g.session((s) => [...s.selection.nodes].map(String).sort()), [
                "S2",
                "W1",
                "W2",
                "X1",
            ]),
        "the route X1, W2, S2, S3 has its layer": async (g) => {
            // over every host: the two-hop card hides S3, the route's end, so the shown nodes alone miss it
            assert.deepEqual((await latestPath(g, "graph")).nodes, ["X1", "W2", "S2", "S3"]);
            assert.ok(await g.session((s) => s.styles.list().some((l) => l.name === "Shortest path")));
        },
        "the two-hop card from X1 keeps X1, W1, W2, S1 and S2": async (g) =>
            assert.deepEqual(await g.session((s) => [...s.visibility.nodes].map(String).sort()), [
                "S1",
                "S2",
                "W1",
                "W2",
                "X1",
            ]),
        // The Shortest path layer sits above the sessions binding and draws its route's edges (X1 -> W2,
        // W2 -> S2) wider, so the binding is read on the shown edges whose width it decides: the
        // other three, X1 -> W1, W1 -> W2 and W1 -> S1
        "edges are never thinner for more sessions": async (g) => {
            const edges = await g.session((s) => {
                const route = new Set(
                    s.styles
                        .list()
                        .filter((l) => l.source?.by === "run")
                        .map((l) => l.id),
                );
                return s.data.edges().filter((e) => {
                    const width = s.styles.explain({ edge: e.id }).channels.find((c) => c.channel === "edge.width");
                    return width && !route.has(width.layerId);
                });
            });
            assert.deepEqual(edges.map((e) => `${e.source}->${e.target}`).sort(), ["W1->S1", "W1->W2", "X1->W1"]);
            rises(edges, await look(g, "edge", "edge.width"), (e) => e.sessions, "edge width by sessions");
        },
        "node shape is one per host type, three in all": async (g) => {
            const nodes = await g.session((s) => s.data.nodes());
            const shapes = await look(g, "node", "node.shape");
            const by = {};
            for (const n of nodes) {
                by[n.type] ??= new Set();
                by[n.type].add(shapes[n.id]);
            }
            assert.deepEqual(Object.keys(by).sort(), ["external", "server", "workstation"]);
            for (const set of Object.values(by)) assert.equal(set.size, 1, JSON.stringify(shapes));
            assert.equal(new Set(Object.values(by).map((set) => [...set][0])).size, 3);
        },
        "the note on S3 is there": async (g) => {
            const notes = await g.session((s) =>
                s.notes.list().map((n) => ({ text: n.text, on: n.targets.some((t) => t.node === "S3") })),
            );
            assert.deepEqual(notes, [{ text: "Lateral movement X1 to S3 through W2 and S2", on: true }]);
        },
    },

    pending: [
        {
            step: 1,
            action: "Enter the immersive session",
            reason: "enter-vr-or-ar (pending: no WebXR in the test browser): WebXR has no device in headless Chromium; the command is disabled there ('Not available').",
        },
        {
            step: 2,
            action: "Share the space with a partner",
            reason: "missing (multi-user-session): No shared session",
        },
    ],
    knownBugs: [],
};
