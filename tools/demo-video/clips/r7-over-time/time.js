// Chapter "Over time": what its clips share. A .js file, so record.mjs does not take it for a clip.
// Setup only, through the app's UI. The app's own timed samples: Marvel films (films and the actors
// cast in them, each edge dated by the film's release) and Graph researchers (co-authors, each edge
// dated by the paper). No bank data.

/** The chapter's number in the main cut. */
export const OVER_TIME = 11;

/**
 * The experiments these clips leave off. With source-steps on, the Graph overview's Set in Data (or
 * Data's Time menu) refuses every time column: "released cannot be the time field" (app defect,
 * reported with this chapter).
 */
export const TIME_OFF = ["source-steps"];

/** Where the hand rests: the canvas's empty lower right, above the Timeline dock. */
export const REST = { x: 1460, y: 760, width: 100, height: 60 };

/**
 * The Graph inspector on its Values tab, where the overview offers "Time: <column>, Set in Data".
 * @param h - the hand
 */
export async function graphValues(h) {
    const { page } = h;
    await page.getByRole("button", { name: "Graph settings" }).click();
    await page.getByRole("complementary", { name: "Inspector" }).getByRole("tab", { name: "Values" }).click();
    await page.getByRole("button", { name: "Set in Data" }).waitFor();
}

/**
 * The time field set from the overview and the Timeline dock opened (setup only).
 * @param h - the hand
 */
export async function timeline(h) {
    const { page } = h;
    await graphValues(h);
    await page.getByRole("button", { name: "Set in Data" }).click();
    await page.getByRole("button", { name: "Timeline", exact: true }).click();
    await page.getByRole("region", { name: "Timeline" }).getByRole("button", { name: "Play" }).waitFor();
    await page.getByRole("button", { name: "Graph", exact: true }).click();
}

/**
 * Timeline settings: Grow (each step adds to what came before) a year at a step, then the window
 * back to its first year (setup only).
 * @param h - the hand
 */
export async function growByYear(h) {
    const { page } = h;
    await page.getByRole("button", { name: "Timeline settings" }).click();
    const panel = page.getByRole("dialog", { name: "Timeline settings" });
    await panel.getByRole("combobox", { name: "Step" }).click();
    await page.getByRole("option", { name: "Year", exact: true }).click();
    await panel.getByText("Grow", { exact: true }).click();
    await panel.getByRole("button", { name: "Close Timeline settings" }).click();
    await panel.waitFor({ state: "hidden" });
    // "<" on the canvas sends the window to the start; a click on the empty top left gives it the keys
    await page.getByRole("region", { name: "Graph drawing" }).click({ position: { x: 30, y: 30 } });
    await page.keyboard.press("<");
    await page
        .getByRole("region", { name: "Timeline" })
        .getByRole("button", { name: "Step back" })
        .and(page.locator(":disabled"))
        .waitFor();
    // a click on the dock's counts takes the focus ring off the canvas
    await page.getByRole("region", { name: "Timeline" }).getByText(/\d+ nodes, \d+ edges/).first().click();
    await h.app.settled();
}
