/**
 * Move the timeline window: with a time field declared, the Timeline (T) dock's window is typed
 * (From / To), stepped, played and dragged, grows instead of sliding in Grow mode, draws what lies
 * outside as ghosts when the reader prefers it, and reruns a result as it moves
 * (design/user-research/app-coverage/acceptance/common-functionality.md, "Move the timeline window").
 *
 * The data is nine messages, one on the 15th of each month from January to September 2024
 * (fixtures/directed-messages-by-month.graphml); the walk declares their "sent" column as the
 * edges' time in Data, as a reader does, and sets the step to a month, since the default step is
 * picked from the data.
 */
import assert from "node:assert/strict";

import { analyze, keyboardToDrawing, openFile, place } from "../steps.mjs";

const MESSAGES = "directed-messages-by-month.graphml";

/**
 * Open the messages, declare "sent" as the edges' time, and open the Timeline dock.
 * @param u the user's hands
 */
async function openTimeline(u) {
    await u.step(`open ${MESSAGES}`, () => openFile(u, MESSAGES));
    await u.step("Data, edge attributes '+', Time, sent", async () => {
        await place(u, "Data");
        await u.click("Add to edge attributes");
        await u.page.getByRole("menuitem", { name: "Time", exact: true }).hover();
        await u.page.getByRole("menuitem", { name: /^sent/ }).click();
        await u.page.getByRole("combobox", { name: "Edge time", exact: true }).waitFor();
    });
    await u.step("Timeline (T)", async () => {
        // T (timeline.toggle) stays in a field it is pressed in: the keyboard goes to the drawing first
        // the dock may already be open: T toggles it
        const dock = u.page.getByRole("region", { name: "Timeline" });
        if (await dock.isVisible()) return;
        await place(u, "Graph");
        await keyboardToDrawing(u);
        await u.key("t");
        await dock.waitFor();
    });
}

/**
 * The dock's Timeline settings, then one choice: the Step menu's option, or a segmented choice.
 * @param u the user's hands
 * @param change what to change: { step: "Month" } or { choice: "Grow" }
 */
async function timelineSettings(u, change) {
    await u.click("Timeline settings");
    if (change.step) {
        await u.page.getByRole("combobox", { name: "Step" }).click();
        await u.page.getByRole("option", { name: change.step, exact: true }).click();
    } else {
        await u.page.getByText(change.choice, { exact: true }).click();
    }
    await u.key("Escape");
}

/**
 * The window's readout, then From and To typed, then Set.
 * @param u the user's hands
 * @param from the first day, as typed
 * @param to the last day, as typed
 */
async function typeWindow(u, from, to) {
    await u.page.getByRole("button", { name: /^Time window / }).click();
    for (const [label, text] of [
        ["From", from],
        ["To", to],
    ]) {
        await u.page.getByRole("textbox", { name: label, exact: true }).click();
        await u.key("ControlOrMeta+a");
        await u.type(text);
    }
    await u.click("Set");
}

/**
 * Timeline settings' Step set to a month, then the window typed to one month, and its readout read.
 * @param u the user's hands
 * @param month the month's name, as the readout abbreviates it ("February")
 * @param from its first day, as typed
 * @param to its last day, as typed
 */
async function monthWindow(u, month, from, to) {
    await u.step("Timeline settings, Step Month", () => timelineSettings(u, { step: "Month" }));
    await u.step(`the window: ${month}`, () => typeWindow(u, from, to));
    await u.page.getByRole("button", { name: new RegExp(`^Time window .*${month.slice(0, 3)}`) }).waitFor();
}

/**
 * The check that the window runs from the start of one day to the start of another, as the element
 * reads the typed days in its time zone.
 * @param from the first day in the window
 * @param end the first day after it
 * @returns the checks
 */
const windowIs = (from, end) => ({
    [`the window is ${from} up to ${end}`]: async (g) => {
        const { current, expected } = await g.session(
            (s, a) => ({
                current: s.time.current && [Number(s.time.current.from), Number(s.time.current.to)],
                expected: [s.time.parse(a.from), s.time.parse(a.end)],
            }),
            { from, end },
        );
        assert.deepEqual(current, expected);
    },
});

/**
 * The check that exactly this many messages are inside the window.
 * @param count how many
 * @returns the checks
 */
const messagesInside = (count) => ({
    [`${count} message(s) are inside the window`]: async (g) =>
        assert.equal(await g.session((s) => s.time.inside?.edges), count),
});

export default {
    id: "move-the-timeline-window",
    name: "Move the timeline window",
    cases: [
        {
            name: "type From / To",
            async walk(u) {
                await openTimeline(u);
                await u.step("the window's readout, From 2024-02-01, To 2024-04-30, Set", () =>
                    typeWindow(u, "2024-02-01", "2024-04-30"),
                );
            },
            checks: {
                "sent is the edges' time field": async (g) =>
                    assert.deepEqual(await g.session((s) => s.time.field), { edges: { start: "sent" } }),
                ...windowIs("2024-02-01", "2024-05-01"),
                ...messagesInside(3),
            },
        },
        {
            name: "step forward",
            async walk(u) {
                await openTimeline(u);
                await monthWindow(u, "February", "2024-02-01", "2024-02-29");
                await u.step("Step forward", () => u.click("Step forward"));
            },
            checks: { ...windowIs("2024-03-01", "2024-04-01"), ...messagesInside(1) },
        },
        {
            name: "play",
            async walk(u) {
                await openTimeline(u);
                await monthWindow(u, "January", "2024-01-01", "2024-01-31");
                await u.step("Play", () => u.click("Play"));
            },
            checks: {
                "the window has moved on from January": async (g) =>
                    assert.ok(await g.session((s) => Number(s.time.current?.from) >= s.time.parse("2024-02-01"))),
            },
        },
        {
            name: "Grow mode",
            async walk(u) {
                await openTimeline(u);
                await u.step("Timeline settings, Mode Grow", () => timelineSettings(u, { choice: "Grow" }));
                await monthWindow(u, "January", "2024-01-01", "2024-01-31");
                await u.step("Step forward", () => u.click("Step forward"));
            },
            checks: {
                "the play mode is Grow (cumulative)": async (g) =>
                    assert.equal(await g.session((s) => s.time.settings.mode), "cumulative"),
                // a Grow (cumulative) window runs from the start of the data, the first message on
                // January 15, whatever From was typed (graphty-element's TimePlayback.mode)
                ...windowIs("2024-01-15", "2024-03-01"),
                ...messagesInside(2),
            },
        },
        {
            name: "Ghost outside",
            async walk(u) {
                await u.step("Settings, Default timeline style Ghost", async () => {
                    // the start page has no Places rail: its header's Settings button is named for
                    // the command, "Settings..."; set before the project opens, as a default is
                    await u.click("Settings...");
                    await u.page.getByRole("dialog").getByText("Ghost", { exact: true }).click();
                    await u.key("Escape");
                });
                await openTimeline(u);
                await u.step("the window: February", () => typeWindow(u, "2024-02-01", "2024-02-29"));
            },
            checks: {
                "what lies outside the window is drawn as ghosts": async (g) =>
                    assert.equal(await g.session((s) => s.time.settings.outside), "ghost"),
                ...messagesInside(1),
                "the messages outside the window are still drawn": async (g) =>
                    assert.equal(await g.session((s) => s.visibility.edges.size), 9),
            },
        },
        {
            name: "rerun a result per window",
            async walk(u) {
                await openTimeline(u);
                await u.step("Timeline settings, When window moves: Rerun", () =>
                    timelineSettings(u, { choice: "Rerun" }),
                );
                await monthWindow(u, "February", "2024-02-01", "2024-02-29");
                await u.step("run Degree", () => analyze(u, "Degree"));
                await u.step("Step forward", () => u.click("Step forward"));
            },
            checks: {
                "the results policy is Rerun": async (g) =>
                    assert.equal(await g.session((s) => s.time.settings.results), "rerun"),
                ...windowIs("2024-03-01", "2024-04-01"),
                "Degree ran again on the new window, and is not stale": async (g) => {
                    const run = await g.session((s) => {
                        const r = s.runs.list().findLast((x) => x.algorithm === "degree");
                        return {
                            status: r?.status,
                            stale: r?.stale ?? null,
                            from: Number(r?.record.scope.live?.visible?.window?.from),
                            now: Number(s.time.current?.from),
                        };
                    });
                    assert.equal(run.status, "succeeded");
                    assert.equal(run.stale, null);
                    assert.equal(run.from, run.now);
                },
            },
        },
        {
            name: "drag the window",
            async walk(u) {
                await openTimeline(u);
                await monthWindow(u, "February", "2024-02-01", "2024-02-29");
                await u.step("drag the window a third of the chart to the right", async () => {
                    const body = await u.page.getByRole("slider", { name: "Window", exact: true }).boundingBox();
                    const chart = await u.page.getByTestId("histogram-brush").boundingBox();
                    const y = body.y + body.height / 2;
                    await u.page.mouse.move(body.x + body.width / 2, y);
                    await u.page.mouse.down();
                    for (let i = 1; i <= 10; i++)
                        await u.page.mouse.move(body.x + body.width / 2 + (chart.width / 30) * i, y);
                    await u.page.mouse.up();
                });
            },
            checks: {
                "the window moved later and kept its month-long width": async (g) => {
                    const w = await g.session((s) => ({
                        from: Number(s.time.current?.from),
                        to: Number(s.time.current?.to),
                        feb: s.time.parse("2024-02-01"),
                        mar: s.time.parse("2024-03-01"),
                    }));
                    assert.ok(w.from > w.feb, `the window starts after February 1: ${new Date(w.from).toISOString()}`);
                    const days = (w.to - w.from) / 86_400_000;
                    assert.ok(days >= 28 && days <= 31, `the window is about a month long: ${days} days`);
                },
            },
        },
    ],
};
