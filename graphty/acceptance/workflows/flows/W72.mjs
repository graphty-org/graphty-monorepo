/**
 * W72 Chains of Transmission in an Emergency Response: cases, contacts and events with directed
 * exposure edges (event -> case -> contact). A responder reads event E2's chain, filters the
 * morning view by follow-up status, and notes an implausible link.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-03.json, W72.
 */
import assert from "node:assert/strict";

import { notesOn, timeField } from "../prepare.mjs";
import { bindStyle, loadTables } from "../prepare-data.mjs";
import {
    filterDone,
    filterStep,
    filterValues,
    find,
    newFilter,
    relativeStep,
    stepExcept,
    useFilter,
    noteOnNode,
} from "../steps.mjs";

const NOTE = "likely source onset after case";

export default {
    id: "W72",
    name: "Chains of Transmission in an Emergency Response",
    data: "fixtures/chains-nodes.csv (25 cases, 40 contacts, 4 events) and fixtures/chains-edges.csv",

    async prepare(p) {
        await loadTables(p, {
            nodes: "chains-nodes.csv",
            edges: "chains-edges.csv",
            // declare-a-field-role: kind is the nodes' Kind
            roles: {
                nodes: { key: "id", kind: "kind" },
                edges: { source: { column: "source" }, target: { column: "target" } },
            },
            directed: true,
        });
        await timeField(p, "onset_date");
        await bindStyle(p, "edge.color", "context");
        await bindStyle(p, "node.shape", "kind");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [69, 65]);
    },

    async walk(u) {
        await u.step("1. Read which setting drives spread: select event E2's chain", async () => {
            await find(u, "E2");
            await newFilter(u, "nodes");
            await relativeStep(u, "Downstream of", "Selected");
            await filterDone(u);
            // E2, its 9 cases and their 14 contacts; the card is switched off in step 2
            await u.page.getByRole("group", { name: "Downstream of E2, 24 of 69 nodes" }).waitFor();
        });
        await u.step("2. Filter the morning view by status", async () => {
            await useFilter(u, "Downstream of E2", false);
            await newFilter(u, "nodes");
            await filterStep(u, "status");
            await filterValues(u, "status", ["lost"]);
            await stepExcept(u, "nodes", "status");
            await filterDone(u);
        });
        await u.step("5. Note an implausible link for the morning meeting", async () => {
            await find(u, "c07");
            await noteOnNode(u, NOTE);
        });
    },

    checks: {
        "the status card hides the 8 lost contacts: 61 of 69 shown": async (g) =>
            assert.deepEqual(
                await g.session((s) => [
                    s.visibility.summary.visibleNodes,
                    s.data.nodes({ scope: "visible" }).some((n) => n.status === "lost"),
                ]),
                [61, false],
            ),
        "one note targets c07 with the text": async (g) => {
            assert.deepEqual(await notesOn(g, "c07"), [NOTE]);
        },
    },

    pending: [
        {
            step: 3,
            action: "Collapse and expand events",
            reason: "group-collapse: shared step collapse-a-group is assistant-only",
        },
        {
            step: 4,
            action: "Test each recorded likely source against an exposure window from an editable incubation period",
            reason: "computed-attributes (no formula over two nodes' dates) and time-respecting-paths",
        },
        {
            step: 6,
            action: "Overlay genetic distances on epidemiologic links",
            reason: "multiplex-relations (no combine rule); distance-threshold-network",
        },
    ],
    knownBugs: [],
};
