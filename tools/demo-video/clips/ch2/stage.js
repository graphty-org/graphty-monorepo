// Chapter 2's shared setup (a .js file, so record.mjs does not take it for a clip).
//
// The chapter is filmed with the cosmograph experiment off. With it on, Les Miserables in 2D draws no
// edges, and selecting a node then draws the edges but drops about half the nodes (issue #3247's
// experiment; reported with this chapter). Every clip here is about how characters link, so it needs
// the edges. The page is reopened through its public ?features= address with every other experiment
// still on; the autosaved project comes back as it was.

/**
 * Reopen the app without the cosmograph experiment, then Mode 2D, laid out and fitted.
 * @param h - the hand
 */
export async function stage(h) {
    const { page } = h;
    await page.getByText("Autosave: saved").waitFor();
    const u = new URL(page.url());
    const ids = (u.searchParams.get("features") ?? "").split(",").filter((id) => id && id !== "cosmograph");
    // the page's load event can wait on a request that never settles; the app is ready when its project is
    await page.goto(`${u.origin}${u.pathname}?features=${ids.join(",")}`, { waitUntil: "commit" });
    await page.getByRole("button", { name: "Project: Les Miserables" }).waitFor();
    await h.app.opened();
    await h.app.closeToast();
    await h.app.mode("2D");
    await h.app.settled(); // 2D lays the graph out again
    await h.app.camera("Fit");
    await h.app.settled();
    // one wheel notch out, so the lowest node clears the canvas toolbar
    await page.mouse.move(990, 520);
    await page.mouse.wheel(0, 100);
    await h.app.settled();
}

// nodeBox and analyze are round 2's (analyze here is runAnalysis: it does not wait for a settle)
export { nodeBox, runAnalysis as analyze } from "../r2-1-fraud-ring/bank.js";
