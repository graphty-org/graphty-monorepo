/**
 * What the selection workspace draws around a slow repaint on a generated graph, on the REAL
 * graphty-element, driven by real clicks and keys: "Drawing" in the frame of the input, and a reader
 * who moves on while Done waits for the paint.
 */

import { assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { withFeatures } from "../../../test/features";
import { screen, waitFor, within } from "../../../test/test-utils";
import { firstFrameAfter, oneStep, openGenerated, openLayer, REPAINTED_NODES } from "./large-graph";

// Every experiment stays off here.
withFeatures([]);

describe("the selection editor on 50,000 nodes", () => {
    it("an edit says Drawing in the frame of its input, before the work starts (opening, a tick, Done)", async () => {
        const session = await openGenerated(REPAINTED_NODES);
        await openLayer(
            session,
            "Busy",
            oneStep("com", { kind: "categories", attribute: "data.community", values: [] }),
        );
        const row = document.querySelector<HTMLElement>(".sel-rest [data-edit]");
        if (row === null) {
            throw new Error("the Select nodes... line is drawn");
        }
        const opened = await firstFrameAfter(session, row);
        assert.isTrue(
            opened.drawing,
            `opening: Drawing in the first frame (${String(opened.after)} ms; at the click: ${String(opened.drawingAtClick)})`,
        );
        assert.isFalse(opened.showing, "opening: the preview is drawn after that frame");
        await waitFor(() => {
            assert.isTrue(session.styles.showingBranches);
        });
        const values = await screen.findByRole("group", { name: "community values" });
        await waitFor(() => {
            assert.isNull(document.querySelector(".sel-ws-head [data-drawing]"));
        });
        const before = document.querySelector(".sel-ws-head .sel-count")?.textContent ?? null;
        const box = within(values).getAllByRole("checkbox")[0];
        // The rule is handed to graphty-element (which reads it with `scope.watchSteps`, the work
        // that blocks the page on a large graph) only once the box has finished filling: a
        // transition still running then stays frozen at its start, an empty box, until the work ends.
        const filling: boolean[] = [];
        const watch = session.scope.watchSteps.bind(session.scope);
        session.scope.watchSteps = (...args) => {
            filling.push(box.parentElement?.getAnimations({ subtree: true }).length !== 0);
            return watch(...args);
        };
        const ticked = await firstFrameAfter(session, box);
        assert.isTrue(
            ticked.drawing,
            `a tick: Drawing in the first frame (${String(ticked.after)} ms; at the click: ${String(ticked.drawingAtClick)})`,
        );
        assert.strictEqual(ticked.count, before, "a tick: the count is read after that frame");
        await waitFor(() => {
            assert.notStrictEqual(document.querySelector(".sel-ws-head .sel-count")?.textContent ?? null, before);
            assert.isNull(document.querySelector(".sel-ws-head [data-drawing]"));
        });
        assert.isNotEmpty(filling, "a tick: the rule was handed on");
        assert.notInclude(filling, true, "a tick: the box had finished filling when the work started");
        const ws = document.querySelector<HTMLElement>(".sel-ws");
        if (ws === null) {
            throw new Error("the workspace is open");
        }
        const done = await firstFrameAfter(session, within(ws).getByRole("button", { name: "Done" }));
        assert.isTrue(
            done.drawing,
            `Done: Drawing in the first frame (${String(done.after)} ms; at the click: ${String(done.drawingAtClick)})`,
        );
        assert.isTrue(done.showing, "Done: the preview ends after that frame");
        await waitFor(() => {
            assert.isNull(document.querySelector(".sel-ws"));
            assert.isFalse(session.styles.showingBranches);
        });
    });

    it("opening Which nodes right after adding a layer walks no style agreement before its first frame", async () => {
        const session = await openGenerated();
        // Every answer graphty-element gives; one it has not given before is a walk over 50,000 nodes.
        const given = new Set<unknown>();
        let walks = 0;
        const read = session.styles.agreement.bind(session.styles);
        session.styles.agreement = (...args) => {
            const answer = read(...args);
            if (!given.has(answer)) {
                given.add(answer);
                walks++;
            }
            return answer;
        };
        await userEvent.click(page.getByRole("button", { name: "Add a layer or a folder", exact: true }));
        await userEvent.click(page.getByRole("menuitem", { name: "Layer", exact: true }));
        await screen.findByRole("textbox", { name: "Layer name" });
        const tab = await screen.findByTestId("style-tab");
        const edit = await within(tab).findByRole("button", { name: /^Select nodes\.\.\./ });
        await session.styles.settled();
        // The walks done from the press to the first frame drawn after it.
        let pressed = -1;
        let framed = -1;
        const press = (): void => {
            pressed = walks;
            requestAnimationFrame(() => {
                framed = walks;
            });
        };
        window.addEventListener("pointerdown", press, { capture: true, once: true });
        const opened = await firstFrameAfter(session, edit);
        assert.isTrue(
            opened.drawing,
            `Drawing in the first frame (${String(opened.after)} ms; at the click: ${String(opened.drawingAtClick)})`,
        );
        assert.isAtLeast(pressed, 0, "the press was seen");
        assert.strictEqual(framed - pressed, 0, "the press re-read the stack's agreement it already had");
    });
});
