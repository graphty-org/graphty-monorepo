/**
 * The Export dialog's Report as Markdown, laid out over the REAL graphty-element's session (its
 * session runs algorithms): the sections a
 * reader leaves out, a pinned result with and without values, a run's methods, the validation
 * report and the data changes, and the data tables cut short.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { createGraphSession, type GraphSession } from "@graphty/graphty-element/session";
import { afterEach, assert, describe, it } from "vitest";

import { waitFor } from "../../../test/test-utils";
import { DEFAULT_REPORT, type ReportChoices } from "../choices";
import { cleaningSteps, pinnedRuns, reportMarkdown, sectionCounts, validationIssues } from "../report";

const sessions: GraphSession[] = [];

afterEach(() => {
    for (const session of sessions.splice(0)) {
        session.dispose();
    }
    for (const element of document.querySelectorAll("graphty-element")) {
        element.remove();
    }
});

/**
 * The element's session over a small graph whose names carry padded spaces and odd values.
 * @returns the session.
 */
async function sessionWithGraph(): Promise<GraphSession> {
    const element = document.createElement("graphty-element");
    document.body.append(element);
    const session = await waitFor(() => {
        assert.isOk(element.session);
        return element.session;
    });
    await session.data.addNodes([
        { id: "a", name: " Ann ", score: 2, active: true, tags: ["x"] },
        { id: "b", name: "Bo|b", score: 3, active: false },
        { id: "c", name: "Cy", score: 5 },
    ]);
    await session.data.addEdges([
        { source: "a", target: "b" },
        { source: "b", target: "c" },
        { source: "a", target: "b" },
    ]);
    return session;
}

/**
 * The report with only some sections chosen.
 * @param session - the session.
 * @param sections - the sections chosen.
 * @param more - other choices.
 * @param pins - the pinned results.
 * @param image - the image's data URL.
 * @returns the Markdown.
 */
function report(
    session: GraphSession,
    sections: ReportChoices["sections"],
    more: Partial<ReportChoices> = {},
    pins: Parameters<typeof reportMarkdown>[3] = [],
    image?: string,
): string {
    return reportMarkdown(session, { ...DEFAULT_REPORT, ...more, sections }, "Project", pins, image);
}

describe("the report's Markdown", () => {
    it("leaves out every section the reader did not choose, and the image when none was drawn", async () => {
        const session = await sessionWithGraph();
        await session.runs.start("degree", {}, { style: false });
        session.notes.add({ text: "a note", targets: [{ graph: true }] });

        const bare = report(session, [], { title: "  " });
        assert.strictEqual(bare, "# Project\n\n3 nodes, 3 edges\n");
        assert.strictEqual(
            report(session, [], { title: "Study", summary: " Small. ", findings: "Two hubs." }),
            "# Study\n\n3 nodes, 3 edges\n\n## Summary\n\nSmall.\n\n## Findings\n\nTwo hubs.\n",
        );
        assert.notInclude(report(session, ["image"]), "## Image");
        assert.include(
            report(session, ["image"], { title: "My [study]" }, [], "data:image/png;base64,AA"),
            "![My study](data:image/png;base64,AA)",
        );
    });

    it("words a pinned result with its note and a cut-short table, and leaves out a pin whose run is gone", async () => {
        const session = await sessionWithGraph();
        const { runId } = await session.runs.start("degree", {}, { style: false });
        const pins = [
            { run: runId, note: " Hubs\nfirst " },
            { run: "no-such-run", note: "" },
        ];
        assert.lengthOf(pinnedRuns(session, pins), 1);
        assert.strictEqual(sectionCounts(session, pins).pinned, 1);

        const markdown = report(session, ["pinned"], { rowCap: 1 }, pins);
        assert.include(markdown, "## Pinned items");
        assert.match(markdown, /### .+ \(first 1 of 3\)/);
        assert.include(markdown, "Hubs first");

        const all = report(session, ["pinned"], { rowCap: 10 }, [{ run: runId, note: "" }]);
        assert.notInclude(all, "(first");

        // A run that failed has no values to table: its heading and the reader's note stand alone.
        const failed = session.runs.start("shortest-path", { source: "no-such-node" }, { style: false });
        await Promise.resolve(failed).catch(() => undefined);
        const alone = report(session, ["pinned"], {}, [{ run: failed.id, note: "Why it failed" }]);
        assert.match(alone, /### .+\n\nWhy it failed\n/);
        assert.notInclude(alone, "| --- |");
    });

    it("says a run's parameters, its seed, its time, and that the data changed since, in Methods", async () => {
        const session = await sessionWithGraph();
        await session.runs.start("louvain", {}, { style: false, seed: 7 });
        await session.runs.start("pagerank", { dampingFactor: 0.85 }, { style: false });
        const methods = report(session, ["methods"]);
        assert.include(methods, "## Methods");
        assert.include(methods, "- Seed: 7");
        assert.include(methods, "- Parameters: dampingFactor 0.85");
        assert.match(methods, /- Started: \d{4}-/);
        assert.match(methods, /- Took: \d+ ms/);
        assert.match(methods, /- Versions: .+/);

        await session.data.addNodes([{ id: "d" }]);
        assert.include(report(session, ["methods"]), "- The data has changed since");
    });

    it("tables the validation report and the data changes, by status and by the fix that settled each", async () => {
        const session = await sessionWithGraph();
        const before = validationIssues(session);
        assert.isAbove(before.length, 0);
        const validation = report(session, ["validation"]);
        assert.include(validation, "| Issue | Column | Status |");
        assert.include(validation, "| Open |");
        assert.notInclude(report(session, ["changes"]), "## Data changes");

        const padded = before.find((issue) => issue.code === "padded-space");
        assert.isDefined(padded);
        if (padded !== undefined) {
            await session.data.fix(padded, "trim");
        }
        const repeated = session.data.issues().find((issue) => issue.code === "repeated-edge");
        if (repeated !== undefined) {
            await session.data.ignoreIssue(repeated);
        }
        assert.isAbove(cleaningSteps(session).length, 0);
        const changes = report(session, ["changes", "validation"]);
        assert.include(changes, "## Data changes");
        assert.include(changes, "| Issue | Column | Change |");
        if (repeated !== undefined) {
            assert.include(changes, "| Ignored |");
        }
    });

    it("tables the nodes and edges, cut short at the row cap, and holds nothing for an empty graph", async () => {
        const session = await sessionWithGraph();
        const tables = report(session, ["tables"], { rowCap: 2 });
        assert.include(tables, "### Nodes (first 2 of 3)");
        assert.include(tables, "### Edges (first 2 of 3)");
        assert.include(tables, String.raw`Bo\|b`);
        assert.include(report(session, ["tables"], { rowCap: 5 }), "### Nodes\n");

        const empty = createGraphSession();
        sessions.push(empty);
        assert.notInclude(report(empty, ["tables", "notes", "validation", "methods", "pinned"]), "##");
        assert.deepEqual(sectionCounts(empty), {
            image: 0,
            notes: 0,
            pinned: 0,
            validation: 0,
            changes: 0,
            methods: 0,
            tables: 0,
        });
    });

    it("lists each note with what it is about and when", async () => {
        const session = await sessionWithGraph();
        session.notes.add({ text: "two\nlines", targets: [{ node: "a" }] });
        const notes = report(session, ["notes"]);
        assert.include(notes, "## Notes");
        assert.match(notes, /- two lines \(.+, .+\)/);
    });
});
