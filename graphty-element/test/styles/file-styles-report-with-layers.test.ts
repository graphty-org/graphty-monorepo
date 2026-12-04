/**
 * @file A load's report names the file's style layers on every event that can show them (issue #11051). The
 * `style.template` inline that adds them writes the stack before it returns, but its promise settles only after the
 * pass that publishes them (`style:changed`, `style:batch-changed`, `project:derived`); a report written after the
 * await reached every listener of those events late, so a reader saw the file's layers in `legend()` while
 * `lastImport()` did not name them yet. The report is now written in the same turn as the stack write.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { assert, describe, it } from "vitest";

import { createGraphSession } from "../../session";
import { fileStylesOn } from "../helpers/file-styles-on";

fileStylesOn();

const CORPUS = join(__dirname, "..", "..", "..", "graph-io", "test", "corpus", "styles");

/** The events a reader of the key decides on. */
const EVENTS = ["style:changed", "style:batch-changed", "project:derived", "project:changed"] as const;

describe("a load's report and its style layers", () => {
    it("cys/BasicDataVizDemo.cys: on every event, every drawn layer the load added is named by lastImport()", async () => {
        const data = new Uint8Array(readFileSync(join(CORPUS, "cys/BasicDataVizDemo.cys")));
        const session = createGraphSession();
        try {
            const before = new Set(session.styles.list().map((layer) => layer.id));
            // What a reader sees on each event: the layers the load added that the legend draws, and which of
            // those the report names.
            const seen: { event: string; drawn: string[]; named: string[] }[] = [];
            const read = (event: string) => (): void => {
                const report = new Set(session.data.lastImport()?.styles?.layers ?? []);
                const drawn = [...new Set(session.styles.legend().map((block) => block.layerId))].filter(
                    (id) => !before.has(id),
                );
                seen.push({ event, drawn, named: drawn.filter((id) => report.has(id)) });
            };
            const offs = EVENTS.flatMap((event) => [
                session.on(event, read(event)),
                session.on(event, read(`${event} after a frame`), { afterFrame: true }),
            ]);
            await session.data.import(
                { type: "cys", config: { data } },
                { styles: "file", styleOptions: { lengths: "spacing", framing: "file" } },
            );
            read("end")();
            offs.forEach((off) => {
                off();
            });

            const shown = seen.filter((each) => each.drawn.length > 0);
            assert.isNotEmpty(shown, "the legend drew the file's layers");
            for (const each of shown) {
                assert.deepEqual(each.named, each.drawn, `on ${each.event}`);
            }
        } finally {
            session.dispose();
        }
    });
});
