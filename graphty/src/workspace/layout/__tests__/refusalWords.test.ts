/**
 * The app's words for a layout graphty-element refuses, for each refusal code, its location errors and
 * warnings, and a column that is not a location (issue #6673). A real headless session, so a grouping
 * is named by the element's own run.
 */
import { type CostEstimate, createGraphSession, type GraphSession } from "@graphty/graphty-element/session";
import { afterEach, assert, describe, it } from "vitest";

import { runName } from "../../runWords";
import {
    columnFitWords,
    layoutErrorWords,
    layoutRefusalWords,
    layoutWarningWords,
    locationFieldWords,
} from "../refusalWords";

const sessions: GraphSession[] = [];

afterEach(() => {
    for (const session of sessions.splice(0)) {
        session.dispose();
    }
});

/**
 * A headless session over a triangle.
 * @returns the session.
 */
async function triangle(): Promise<GraphSession> {
    const session = createGraphSession();
    sessions.push(session);
    await session.data.addNodes([{ id: "a" }, { id: "b" }, { id: "c" }]);
    await session.data.addEdges([
        { source: "a", target: "b" },
        { source: "b", target: "c" },
        { source: "c", target: "a" },
    ]);
    return session;
}

/**
 * An estimate the element refused, with its code and values.
 * @param code - the refusal's code, or undefined for none.
 * @param params - its values.
 * @returns the estimate.
 */
const refused = (code: string | undefined, params: Record<string, unknown> = {}): CostEstimate =>
    (code === undefined ? {} : { refusal: { code, params } }) as unknown as CostEstimate;

describe("layoutRefusalWords", () => {
    it("words each refusal code, and any other as one that cannot run", async () => {
        const session = await triangle();
        const said = (code: string | undefined, params?: Record<string, unknown>): string =>
            layoutRefusalWords(session, refused(code, params));
        assert.equal(said("layout.needs-node"), "Select a node first");
        assert.equal(said("layout.node-missing", { node: "z" }), "The node z is not in this graph");
        assert.equal(
            said("layout.needs-accelerator"),
            "Needs hardware acceleration, which this browser does not offer",
        );
        assert.match(said("layout.not-planar"), /must cross/);
        assert.match(said("layout.needs-grouping"), /^Needs groups: run .+ in Analyze first$/);
        assert.notInclude(said("layout.needs-grouping"), "a community algorithm");
        assert.equal(said("layout.needs-location", { missing: "latitude" }), "No latitude column");
        assert.equal(said("layout.needs-location", { missing: "longitude" }), "No longitude column");
        assert.equal(said("layout.needs-location", { missing: "elevation" }), "No location columns");
        assert.equal(said("layout.something-new"), "Cannot run on this graph");
        assert.equal(said(undefined), "Cannot run on this graph");
    });

    it("names a grouping by the run that made it, else by its column", async () => {
        const session = await triangle();
        const run = session.runs.start("louvain", {}, { style: false });
        const name = runName(session, run);
        assert.equal(
            layoutRefusalWords(session, refused("layout.grouping-absent", { run: run.id, attribute: "community" })),
            `No node has a value for ${name}`,
        );
        assert.equal(
            layoutRefusalWords(session, refused("layout.grouping-absent", { run: "gone", attribute: "team" })),
            "No node has a value for team",
        );
        assert.equal(
            layoutRefusalWords(session, refused("layout.needs-two-groups", { attribute: "team", groups: 3 })),
            "Needs exactly two groups; team has 3",
        );
    });
});

describe("layoutErrorWords", () => {
    it("words a layout whose code could not load and a missing location, and nothing else", () => {
        assert.match(layoutErrorWords({ code: "E_FETCH_FAILED" }) ?? "", /could not be loaded/);
        const location = (missing?: unknown): unknown => ({
            code: "E_LAYOUT_REFUSED",
            details: { refusal: { code: "layout.needs-location", params: { missing } } },
        });
        assert.equal(layoutErrorWords(location("longitude")), "No longitude column");
        assert.equal(layoutErrorWords(location()), "No location columns");
        assert.isNull(layoutErrorWords({ code: "E_OTHER", details: { refusal: { code: "layout.needs-node" } } }));
        assert.isNull(layoutErrorWords(null));
    });
});

describe("layoutWarningWords", () => {
    it("counts the nodes a location warning leaves off the map, from either way it counts them", () => {
        assert.equal(layoutWarningWords("W_LOCATION_UNPARSED", { unplaced: 4, total: 10 }), "4 of 10 nodes unplaced");
        assert.equal(
            layoutWarningWords("W_LOCATION_OUT_OF_RANGE", { missing: 1, unparsed: 2, count: 3, total: 9 }),
            "6 of 9 nodes unplaced",
        );
        assert.equal(layoutWarningWords("W_LOCATION_UNPARSED", {}), "0 of 0 nodes unplaced");
        assert.isNull(layoutWarningWords("W_LOCATION_SWAPPED", {}));
    });
});

describe("locationFieldWords", () => {
    it("words each location warning under the Latitude and Longitude fields, and no other", () => {
        assert.equal(locationFieldWords("W_LOCATION_OUT_OF_RANGE", { count: 2 }), "2 out of range");
        assert.equal(locationFieldWords("W_LOCATION_OUT_OF_RANGE", {}), "0 out of range");
        assert.equal(locationFieldWords("W_LOCATION_AMBIGUOUS", {}), "May be longitude first: check Format");
        assert.equal(locationFieldWords("W_LOCATION_SWAPPED", {}), "Read longitude first");
        assert.equal(locationFieldWords("W_LOCATION_UNPARSED", { missing: 1, unparsed: 2 }), "3 unreadable or empty");
        assert.equal(locationFieldWords("W_LOCATION_UNPARSED", {}), "0 unreadable or empty");
        assert.isNull(locationFieldWords("W_OTHER", {}));
    });
});

describe("columnFitWords", () => {
    it("notes a column the element refuses as a location", () => {
        assert.equal(columnFitWords({ code: "E_NOT_LOCATION" }), "Not a location");
        assert.isNull(columnFitWords(undefined));
    });
});
