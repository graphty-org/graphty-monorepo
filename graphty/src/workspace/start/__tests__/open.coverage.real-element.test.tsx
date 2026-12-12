/**
 * How data opens, the cases no other test reaches, on the REAL graphty-element: a tab reloaded
 * before its project's first write opens one of the app's own samples again; a dataset the element
 * cannot download, added from Samples..., leaves the graph as it was with a notice; a file the
 * element refuses, opened into a project that holds data, says why and adds nothing; three files
 * chosen at once open the first two and name the third; the same data pasted again replaces itself;
 * and one of the app's own samples added to a project that holds a file opens the join screen.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { DATASET_DESCRIPTORS, type DatasetMeta, GENERATOR_DESCRIPTORS } from "@graphty/graphty-element/catalog";
import type { GraphSession } from "@graphty/graphty-element/session";
import { afterEach, assert, beforeEach, describe, it } from "vitest";
import { commands, page, userEvent } from "vitest/browser";

import { START_SAMPLES } from "../../../data/sampleManifest";
import { withoutFeatures } from "../../../test/features";
import { copyText } from "../../../test/hostile-input";
import { openBy } from "../../../test/open";
import { forgetAutosave } from "../../../test/reload";
import { render, screen, waitFor } from "../../../test/test-utils";
import { createWorkspaceStore, type WorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";
import { setSampleCatalogForTests } from "../sampleLibrary";

// A second source joins or is refused only with sources and steps off: on, it is staged.
withoutFeatures(["source-steps"]);

/** Where a tab keeps its place across a reload (store.ts). */
const PLACE_ITEM = "app.graphty.workspace.place";

/** A small edge list. */
const FRIENDS_CSV = "source,target,weight\nann,bob,1\nbob,cy,2\n";

/** A dataset in the catalog that no copy holds, so its download is refused. */
const MISSING_DATASET: DatasetMeta = {
    name: "open-coverage-missing",
    title: "Missing test network",
    description: "A dataset that exists only in this test.",
    citation: "Nobody 2026",
    source: "https://example.org/missing",
    license: "CC0",
    nodes: 4,
    edges: 3,
    directed: false,
    weighted: false,
    attributes: {},
    groundTruth: null,
    showcases: [],
    hosting: "remote",
    bytes: 100,
    sha256: "0".repeat(64),
};

/**
 * Renders the workspace and opens friends.csv with Control+O, as a reader does.
 * @returns the store and the project's session.
 */
async function projectWithFriends(): Promise<{ store: WorkspaceStore; session: GraphSession }> {
    const store = createWorkspaceStore();
    render(<Workspace store={store} />);
    await commands.chooseNextFile("friends.csv", "text/csv", FRIENDS_CSV);
    const session = await openBy(store, () => userEvent.keyboard("{Control>}o{/Control}"));
    return { store, session };
}

/**
 * Opens Samples... from the Sources "+" of the Data place.
 * @returns when the dialog shows.
 */
async function openSamples(): Promise<void> {
    // Exact, so "Data place" (the region) does not also match.
    await userEvent.click(page.getByRole("button", { name: "Data", exact: true }));
    await screen.findByRole("region", { name: "Data place" });
    await userEvent.click(page.getByRole("button", { name: "Add source", exact: true }));
    await userEvent.click(page.getByRole("menuitem", { name: "Samples...", exact: true }));
    await screen.findByRole("dialog", { name: "Samples" });
}

beforeEach(async () => {
    await forgetAutosave();
    sessionStorage.clear();
});

afterEach(async () => {
    setSampleCatalogForTests();
    sessionStorage.clear();
    await forgetAutosave();
});

describe("a tab reloaded before its project's first write", () => {
    it("opens one of the app's own samples again", async () => {
        const karate = START_SAMPLES.find((sample) => sample.id === "karate");
        assert.isDefined(karate);
        sessionStorage.setItem(PLACE_ITEM, JSON.stringify({ opened: { kind: "sample", sample: karate } }));
        const store = createWorkspaceStore({ autosave: true });
        render(<Workspace store={store} />);
        await waitFor(() => {
            assert.isNotNull(store.get().opened, "the reload started an open");
        });
        await store.get().opened;
        const session = document.querySelector<HTMLElementTagNameMap["graphty-element"]>(
            "graphty-element:not([data-start-page])",
        )?.session;
        assert.isDefined(session);
        assert.equal(store.get().project?.name, "Zachary's karate club");
        assert.equal(session.data.statistics().nodeCount, 34);
    });
});

describe("Samples... in a project that holds a file", () => {
    it("leaves the graph as it was, with a notice, when a dataset cannot be downloaded", async () => {
        setSampleCatalogForTests({
            datasets: [...DATASET_DESCRIPTORS, MISSING_DATASET],
            generators: GENERATOR_DESCRIPTORS,
        });
        const { session } = await projectWithFriends();
        await openSamples();
        await userEvent.click(
            page
                .getByRole("dialog", { name: "Samples" })
                .getByRole("button", { name: new RegExp(`^${MISSING_DATASET.title}`) }),
        );
        await screen.findByText(`${MISSING_DATASET.title} could not be fetched.`);
        assert.lengthOf(session.data.sources(), 1, "the refused dataset added no source");
        assert.equal(session.data.statistics().nodeCount, 3);
    });
});

describe("a file opened into a project that holds data", () => {
    it("says why the element refused it and adds nothing", async () => {
        const { store, session } = await projectWithFriends();
        // Cut off mid-way, so the element cannot parse it.
        await commands.chooseNextFile("broken.json", "application/json", '{"nodes": [{"id": "a"');
        await userEvent.keyboard("{Control>}o{/Control}");
        await screen.findByText(/^broken\.json could not be read as /);
        assert.equal(store.get().project?.name, "friends", "the project stays open");
        assert.lengthOf(session.data.sources(), 1);
    });
});

describe("three files chosen on the start screen", () => {
    it("opens the first two as a node file and an edge file, and names the one not added", async () => {
        const store = createWorkspaceStore();
        render(<Workspace store={store} />);
        const file = (name: string, text: string): { name: string; mimeType: string; base64: string } => ({
            name,
            mimeType: "text/csv",
            base64: btoa(text),
        });
        await commands.chooseNextFiles([
            file("people.csv", "id,name\nann,Ann\nbob,Bob\ncy,Cy\n"),
            file("ties.csv", "source,target\nann,bob\nbob,cy\n"),
            file("extra.csv", "id\nzed\n"),
        ]);
        const session = await openBy(store, () => userEvent.keyboard("{Control>}o{/Control}"));
        // Named after both, its last extension dropped as for any file.
        assert.equal(store.get().project?.name, "people.csv + ties");
        assert.equal(session.data.statistics().nodeCount, 3);
        await screen.findByText("Not added: extra.csv");
    });
});

describe("a file named only by its extension, chosen on the start screen", () => {
    it("opens as a project named after the whole file name", async () => {
        const store = createWorkspaceStore();
        render(<Workspace store={store} />);
        await commands.chooseNextFile(".csv", "text/csv", FRIENDS_CSV);
        const session = await openBy(store, () => userEvent.keyboard("{Control>}o{/Control}"));
        assert.equal(store.get().project?.name, ".csv");
        assert.equal(session.data.statistics().nodeCount, 3);
    });
});

describe("a web address pasted on the start screen", () => {
    it("is named after its host when it names no file", async () => {
        const store = createWorkspaceStore();
        render(<Workspace store={store} />);
        await copyText(`${location.origin}/open-coverage-no-file/`);
        await userEvent.keyboard("{Control>}v{/Control}");
        await waitFor(() => {
            assert.equal(store.get().project?.name, location.hostname);
        });
    });

    it("names a file named only by its extension after the whole file name", async () => {
        const store = createWorkspaceStore();
        render(<Workspace store={store} />);
        await copyText(`${location.origin}/open-coverage-no-file/.csv`);
        await userEvent.keyboard("{Control>}v{/Control}");
        await waitFor(() => {
            assert.equal(store.get().project?.name, ".csv");
        });
    });
});

describe("the same data pasted again", () => {
    it("replaces the pasted source in place, with no join screen", async () => {
        const store = createWorkspaceStore();
        render(<Workspace store={store} />);
        await copyText(FRIENDS_CSV);
        const session = await openBy(store, () => userEvent.keyboard("{Control>}v{/Control}"));
        assert.equal(session.data.sources().at(0)?.name, "Pasted data");
        const before = session.history.steps.length;

        await copyText(FRIENDS_CSV);
        await userEvent.keyboard("{Control>}v{/Control}");
        await waitFor(() => {
            assert.isAbove(session.history.steps.length, before, "the replace is a step of its own");
        });
        assert.isNull(store.get().joining, "the same data needs no join screen");
        assert.lengthOf(session.data.sources(), 1);
        assert.equal(session.data.statistics().nodeCount, 3);
    });
});

describe("one of the app's own samples added to a project that holds a file", () => {
    it("opens the join screen on the sample", async () => {
        const karate = START_SAMPLES.find((sample) => sample.id === "karate");
        assert.isDefined(karate);
        const { store, session } = await projectWithFriends();
        await openSamples();
        await userEvent.click(
            page.getByRole("dialog", { name: "Samples" }).getByRole("button", { name: new RegExp(`^${karate.name}`) }),
        );
        await screen.findByLabelText(`Join ${karate.name}`);
        assert.equal(store.get().joining?.name, karate.name);
        assert.lengthOf(session.data.sources(), 1, "nothing is added until the join");
    });
});
