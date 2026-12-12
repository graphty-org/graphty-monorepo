/**
 * Export an SVG or PDF image: The drawing exports as SVG or PDF for figures.
 * The app cannot do this yet (element-only), so the one case is pending with the reason. When the
 * feature lands, replace the case with a walk through the UI from the start page and its checks.
 */
export default {
    id: "export-a-vector-image",
    name: "Export an SVG or PDF image",
    cases: [
        {
            name: "Export an SVG or PDF image",
            pending: [
                {
                    step: 1,
                    action: "The drawing exports as SVG or PDF for figures.",
                    reason: "graphty-element can write SVG and PDF; the app's Export offers PNG, JPEG and WebP only (graphty/src/workspace/export/choices.ts).",
                },
            ],
        },
    ],
};
