/**
 * The site's site.json, on the REAL graphty-element: with a file, the element the workspace mounts
 * gets the site's experiments plus the address's ?features=, and the status bar names a nightly site
 * right of the WebGPU chip; with none, or an invalid one, every experiment is off and no site is named.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { afterEach, assert, beforeEach, describe, it, vi } from "vitest";

import { loadSiteConfig, resetSiteConfig } from "../siteConfig";
import { render, screen, waitFor, within } from "../test/test-utils";
import { createWorkspaceStore } from "../workspace/state/store";
import { Workspace } from "../workspace/Workspace";

/**
 * A site.json served as a data: address.
 * @param config - the file's contents.
 * @returns its address.
 */
function siteFile(config: unknown): string {
    return `data:application/json,${encodeURIComponent(JSON.stringify(config))}`;
}

/**
 * Mounts the workspace and waits for its element's session.
 * @returns the element.
 */
async function mountElement(): Promise<HTMLElementTagNameMap["graphty-element"]> {
    render(<Workspace store={createWorkspaceStore({ project: { name: "Site", id: 1 } })} />);
    return waitFor(() => {
        const element = document.querySelector("graphty-element");
        assert.isNotNull(element);
        assert.isDefined(element.session);
        return element;
    });
}

describe("site.json", () => {
    const address = globalThis.location.href;

    // Each test loads its own site.json, from a fresh page's state: the "On" test configuration
    // (src/test/setup-features-on.ts) has already loaded one before the first test.
    beforeEach(() => {
        resetSiteConfig();
    });

    afterEach(() => {
        resetSiteConfig();
        globalThis.history.replaceState(null, "", address);
    });

    it("hands the site's experiments and the address's to the element, and names the site", async () => {
        const url = new URL(address);
        url.searchParams.set("features", "Location-Map,cosmograph");
        globalThis.history.replaceState(null, "", url.href);
        const config = await loadSiteConfig(siteFile({ site: "nightly", features: ["cosmograph"] }));
        assert.deepEqual(config.features, ["cosmograph", "location-map"]);

        const element = await mountElement();
        assert.deepEqual(element.features, ["cosmograph", "location-map"]);
        // This build has cosmograph and not the map, so the element reports only the map as unknown.
        assert.deepEqual(element.enabledFeatures.enabled, ["cosmograph"]);
        assert.deepEqual(element.enabledFeatures.unknown, ["location-map"]);
        // The status bar names the site, directly right of the WebGPU chip; the header does not.
        const status = screen.getByRole("contentinfo", { name: "Status" });
        const chip = await within(status).findByLabelText("Site: nightly");
        const webGpu = await within(status).findByTestId("webgpu-chip");
        assert.strictEqual(webGpu.nextElementSibling, chip);
        // The status bar's states are a dot and plain words, never text pills (owner, 2026-11-07).
        assert.isNull(status.querySelector(".mantine-Badge-root"));
        assert.isNull(within(screen.getByRole("banner")).queryByLabelText(/^Site: /));
    });

    it("switches every experiment off when the site serves no site.json", async () => {
        // A real 404, never a request to the test server: its SPA fallback answers index.html, and
        // Vite then optimizes main.tsx's dependencies mid-run and reloads the next test file (#3762).
        const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 404 }));
        const config = await loadSiteConfig("/no-site-here/site.json");
        fetchSpy.mockRestore();
        assert.strictEqual(config.site, "unknown");

        const element = await mountElement();
        assert.deepEqual(element.features, []);
        assert.deepEqual({ ...element.enabledFeatures }, { enabled: [], unknown: [] });
        assert.isNull(screen.queryByLabelText(/^Site: /));
    });

    it("switches every experiment off when the site answers site.json with a page", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const config = await loadSiteConfig("data:text/html,<!doctype html><title>Graphty</title>");
        const lines = warn.mock.calls.map((call) => String(call[0]));
        warn.mockRestore();
        assert.deepEqual(config, { site: "unknown", features: [] });
        // Names the cause, never a JSON syntax error from parsing the page (#8224).
        assert.include(lines.join("\n"), "served an HTML page, not a site configuration");
    });

    it("switches every experiment off when site.json is invalid", async () => {
        const config = await loadSiteConfig(siteFile({ site: "staging", features: ["cosmograph"] }));
        assert.deepEqual(config, { site: "unknown", features: [] });

        const element = await mountElement();
        assert.deepEqual(element.features, []);
    });

    it("accepts the graduated timeline and assistant ids from a link, switching nothing on", async () => {
        const url = new URL(address);
        url.searchParams.set("features", "timeline,assistant");
        globalThis.history.replaceState(null, "", url.href);
        await loadSiteConfig(siteFile({ site: "nightly", features: [] }));

        const element = await mountElement();
        assert.deepEqual({ ...element.enabledFeatures }, { enabled: [], unknown: [] });
    });

    it("keeps the experiments of a site.json that names no site, and names no site", async () => {
        const config = await loadSiteConfig(siteFile({ features: ["cosmograph"] }));
        assert.deepEqual(config, { site: "unknown", features: ["cosmograph"] });

        const element = await mountElement();
        assert.deepEqual(element.features, ["cosmograph"]);
        assert.isNull(screen.queryByLabelText(/^Site: /));
    });
});
