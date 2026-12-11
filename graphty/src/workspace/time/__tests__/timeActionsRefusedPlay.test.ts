/**
 * The timeline's Play when the element refuses it: with no time field designated, each press says
 * so and leaves playback stopped, so the next press tries again instead of pausing. Over a real
 * headless session.
 */

import { createGraphSession, type GraphSession } from "@graphty/graphty-element/session";
import { afterEach, assert, describe, it } from "vitest";

import { createWorkspaceStore } from "../../state/store";
import { togglePlay } from "../timeActions";

const sessions: GraphSession[] = [];

afterEach(() => {
    for (const session of sessions.splice(0)) {
        session.dispose();
    }
});

describe("togglePlay refused by the element", () => {
    it("says why on every press and never reads as playing", async () => {
        const session = createGraphSession();
        sessions.push(session);
        await session.data.addNodes([{ id: "a" }]);
        const store = createWorkspaceStore();
        let pauses = 0;
        session.on("time:pause", () => pauses++);

        for (const press of [1, 2]) {
            store.set({ notice: null });
            togglePlay(session, store);
            assert.isFalse(session.time.playing, `press ${press}`);
            assert.deepEqual(store.get().notice, { message: "The timeline could not play", error: true });
        }
        assert.strictEqual(pauses, 0);
    });
});
