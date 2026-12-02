import { Badge } from "@mantine/core";
import React, { useSyncExternalStore } from "react";

import { onSiteConfig, siteConfig } from "../../siteConfig";

/**
 * The status bar's site chip, right of the WebGPU chip: names the site when it is canary or nightly, so a reader there knows the
 * build is not production's. Nothing on production, and nothing when the site served no usable
 * site.json.
 * @returns The chip, or nothing
 */
export function SiteChip(): React.JSX.Element | null {
    // on reload: fresh: read: the site, read from the page's config
    const site = useSyncExternalStore(onSiteConfig, () => siteConfig().site);
    if (site !== "canary" && site !== "nightly") {
        return null;
    }
    return (
        // eslint-disable-next-line no-restricted-syntax -- a status dot: which site this is
        <Badge variant="dot" color={site === "canary" ? "orange" : "grape"} aria-label={`Site: ${site}`}>
            {site}
        </Badge>
    );
}
