/**
 * @file `data.import` with a join naming only its keys puts every column of the table onto the
 * graph's matching nodes and lists the table as a join, not as a second source of its own (issue
 * #11096: the join was dropped and the table loaded as a separate source).
 */

import { assert, describe, it } from "vitest";

import { createGraphSession } from "../../session";

/**
 * A file, as a dropped file arrives.
 * @param text - its text
 * @param name - its name
 * @returns the source
 */
const file = (text: string, name: string): { config: { file: File }; name: string } => ({
    config: { file: new File([text], name) },
    name,
});

const ties = ["source,target", "k01,k07", "k07,k12", "k12,k01"].join("\n");
const people = ["id,name,born,died", "k01,Ada,1850,1920", "k07,Ben,1880,1950", "k12,Cy,1910,1990"].join("\n");

describe("import with a join naming only its keys", () => {
    it("joins every column onto the matching nodes", async () => {
        const session = createGraphSession({ workingGraph: false });
        await session.data.import(file(ties, "kin-ties.csv"));
        await session.data.import(file(people, "kin-people.csv"), {
            mode: "merge",
            join: { keys: [{ file: "id", graph: "id" }] },
        });

        const k07 = session.data.node("k07");
        assert.strictEqual(k07?.name, "Ben");
        assert.strictEqual(String(k07?.born), "1880");
        assert.strictEqual(String(k07?.died), "1950");
        assert.lengthOf(session.data.nodes(), 3);
        assert.lengthOf(session.data.joins(), 1);
        session.dispose();
    });
});
