/**
 * @file The project file on a real `Graph`: a project saved from one renderer opens in another
 * with its layout, positions, runs and their layers; and the guide's canonical example, run in a
 * real `<graphty-element>`. The session half is `test/session/project-file.test.ts`.
 */

import "../../src/graphty-element";

import { afterEach, assert, describe, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import { Graph, operationQueueOf } from "../../src/Graph";
import { withoutKinds } from "../helpers/without-kinds";

const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

/**
 * A real, empty `Graph`.
 * @returns The graph.
 */
async function emptyGraph(): Promise<Graph> {
    const container = document.createElement("div");
    container.style.width = "400px";
    container.style.height = "300px";
    document.body.appendChild(container);
    const graph = new Graph(container);
    await graph.init();
    cleanups.push(() => {
        graph.dispose();
        container.remove();
    });
    return graph;
}

describe("the project file on a renderer", () => {
    it("opens a saved project with its layout, positions, runs and layers", async () => {
        const source = await emptyGraph();
        await source.setLayout("circular");
        await source.addNodes([{ id: "n1" }, { id: "n2" }, { id: "n3" }]);
        await source.addEdges([
            { src: "n1", dst: "n2" },
            { src: "n2", dst: "n3" },
        ]);
        const from = source.getSession();
        await from.run({ op: "algo.run", algorithm: "degree", as: "links", applySuggestedStyles: true });
        await operationQueueOf(source).waitForCompletion();
        await from.styles.settled();
        await from.project.rename("Three in a row");
        const { text } = await from.project.save();

        const target = await emptyGraph();
        const to = target.getSession();
        const report = await to.project.open(text);
        await operationQueueOf(target).waitForCompletion();
        await to.styles.settled();

        assert.deepStrictEqual(report.problems, []);
        assert.strictEqual(to.project.name, "Three in a row");
        assert.strictEqual(to.layout.id, "circular");
        assert.deepStrictEqual(
            to.runs.list().map((run) => run.id),
            ["links"],
        );
        assert.strictEqual(to.results.get("links")?.node("n2")?.value, 2);
        assert.deepStrictEqual(withoutKinds(to.styles.toDocument()), withoutKinds(from.styles.toDocument()));

        const before = { x: 0, y: 0, z: 0 };
        const after = { x: 0, y: 0, z: 0 };
        for (let index = 0; index < 3; index++) {
            from.positions.read(index, before);
            to.positions.read(index, after);
            assert.closeTo(after.x, before.x, 1e-3);
            assert.closeTo(after.y, before.y, 1e-3);
        }

        assert.strictEqual(target.getNodes().length, 3, "the renderer draws the opened nodes");
        assert.isFalse(to.project.dirty);
    });

    it("runs the guide's canonical example: save downloads a file, opening it restores the project", async () => {
        const element = document.createElement("graphty-element");
        document.body.append(element);
        const save = Object.assign(document.createElement("button"), { id: "save" });
        const open = Object.assign(document.createElement("input"), { id: "open", type: "file" });
        document.body.append(save, open);
        const confirmed: string[] = [];
        const realConfirm = window.confirm;
        window.confirm = (message?: string) => {
            confirmed.push(String(message));
            return true;
        };
        const downloads: HTMLAnchorElement[] = [];
        const realClick = HTMLAnchorElement.prototype.click;
        HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
            downloads.push(this);
        };
        cleanups.push(() => {
            window.confirm = realConfirm;
            HTMLAnchorElement.prototype.click = realClick;
            element.remove();
            save.remove();
            open.remove();
        });

        // --- the guide's example, as written there ---
        const { project } = element.session;
        const openInput = document.querySelector<HTMLInputElement>("#open")!;
        const showStatus = (): void => {
            document.title = `${project.dirty ? "* " : ""}${project.name ?? "Untitled"}`;
        };
        showStatus();
        element.session.on("project:status", showStatus);
        document.querySelector("#save")!.addEventListener("click", () => void element.downloadProject());
        openInput.addEventListener("change", () => {
            const file = openInput.files?.[0];
            if (file && (!project.dirty || confirm("Discard unsaved changes?"))) {
                void project.open(file, { discard: true }).then((report) => {
                    report.problems.forEach((problem) => console.warn(problem.code, problem.params));
                });
            }
        });
        // --- end of the example ---

        assert.strictEqual(document.title, "Untitled", "the page sets its title before any change");
        await element.session.data.addNodes([{ id: "ada" }, { id: "grace" }]);
        await element.session.project.rename("Pioneers");
        assert.strictEqual(document.title, "* Pioneers");

        await userEvent.click(save);
        await vi.waitFor(() => {
            assert.strictEqual(downloads.length, 1);
            assert.strictEqual(document.title, "Pioneers", "the save cleared the unsaved mark");
        });
        assert.strictEqual(downloads[0].download, "Pioneers.graphty.json");
        const { text } = await element.session.project.save();

        await element.session.data.addNodes([{ id: "linus" }]);
        assert.strictEqual(document.title, "* Pioneers");
        await userEvent.upload(open, new File([text], "Pioneers.graphty.json"));
        await vi.waitFor(() => {
            assert.deepStrictEqual(
                element.session.data.nodes().map((node) => node.id),
                ["ada", "grace"],
            );
            assert.strictEqual(document.title, "Pioneers");
        });

        assert.deepStrictEqual(confirmed, ["Discard unsaved changes?"]);
        assert.isFalse(element.session.project.dirty);
    });

    it("downloads a copy that leaves the project unsaved with markSaved: false", async () => {
        const element = document.createElement("graphty-element");
        document.body.append(element);
        const downloads: HTMLAnchorElement[] = [];
        const realClick = HTMLAnchorElement.prototype.click;
        HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
            downloads.push(this);
        };
        cleanups.push(() => {
            HTMLAnchorElement.prototype.click = realClick;
            element.remove();
        });

        await element.session.data.addNodes([{ id: "ada" }]);
        assert.isTrue(element.session.project.dirty);
        await element.downloadProject({ fileName: "copy.graphty.json", markSaved: false });
        assert.lengthOf(downloads, 1);
        assert.strictEqual(downloads[0].download, "copy.graphty.json");
        assert.isTrue(element.session.project.dirty, "a copy is not a save");

        await element.downloadProject();
        assert.isFalse(element.session.project.dirty, "the default download still saves");
    });
});
