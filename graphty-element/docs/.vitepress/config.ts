import { readFileSync } from "node:fs";
import { defineConfig } from "vitepress";
import { loadEnv } from "vite";
import typedocSidebar from "../api/generated/typedoc-sidebar.json";

// Load environment variables from .env (reuse existing config)
const env = loadEnv("development", process.cwd(), "");

export default defineConfig({
    vite: {
        server: {
            host: env.HOST || true,
            https:
                env.HTTPS_KEY_PATH && env.HTTPS_CERT_PATH
                    ? {
                          key: readFileSync(env.HTTPS_KEY_PATH),
                          cert: readFileSync(env.HTTPS_CERT_PATH),
                      }
                    : undefined,
        },
    },

    title: "Graphty",
    description: "3D/2D Graph Visualization Web Component",
    // Use /graphty-element/ for GitHub Pages project site deployment
    base: "/graphty-element/",

    // Gate records are repository history, not documentation: they name dev-box hardware, test
    // commands and open owner decisions, and every .md under docs/ would otherwise become a page
    // on graphty.app.
    srcExclude: ["decisions/**"],

    vue: {
        template: {
            compilerOptions: {
                // Treat tags that look like type parameters as custom elements
                // to avoid Vue parsing errors in generated API docs
                isCustomElement: (tag) => tag.includes(">"),
            },
        },
    },

    themeConfig: {
        nav: [
            { text: "Guide", link: "/guide/getting-started" },
            { text: "API", link: "/api/" },
            { text: "Examples", link: "https://graphty.app/storybook/graphty-element/" },
        ],

        sidebar: {
            "/guide/": [
                {
                    text: "Introduction",
                    items: [
                        { text: "Getting Started", link: "/guide/getting-started" },
                        { text: "Installation", link: "/guide/installation" },
                        { text: "Migrating to 3.0", link: "/guide/migrating-to-3" },
                    ],
                },
                {
                    text: "Usage",
                    items: [
                        { text: "Web Component API", link: "/guide/web-component" },
                        { text: "JavaScript API", link: "/guide/javascript-api" },
                        { text: "Styling", link: "/guide/styling" },
                        { text: "Coloring by a Column", link: "/guide/column-encoding" },
                        { text: "Styles from Files", link: "/guide/file-styles" },
                        { text: "Counting What a Layer Paints", link: "/guide/layer-counts" },
                        { text: "Listing Readable Values", link: "/guide/readable-values" },
                        { text: "Numbers as Groups & Edge Ends", link: "/guide/values-as-groups-and-colors" },
                        { text: "Folders, Pins & Locks", link: "/guide/style-tree" },
                        { text: "One Row for Nodes & Edges", link: "/guide/style-rows-both-kinds" },
                        { text: "Everything, Filtered Out, Selected & Hovered", link: "/guide/starting-rows" },
                        { text: "Rules & Text Matching", link: "/guide/style-rules" },
                        { text: "Previewing a Binding", link: "/guide/binding-preview" },
                        { text: "What Lies Beneath a Row", link: "/guide/beneath-a-row" },
                        { text: "One Color for One Value", link: "/guide/value-entries" },
                        { text: "Colors Across Rows", link: "/guide/colors-across-rows" },
                        { text: "Print Look", link: "/guide/print-look" },
                        { text: "Palettes & Scales", link: "/guide/style-helpers" },
                        { text: "Layouts", link: "/guide/layouts" },
                        { text: "Graphviz Layouts", link: "/guide/graphviz-layouts" },
                        { text: "Acceleration", link: "/guide/acceleration" },
                        { text: "Renderer", link: "/guide/renderer" },
                        { text: "Large Graphs", link: "/guide/large-graphs" },
                        { text: "Algorithms", link: "/guide/algorithms" },
                        { text: "Result Columns", link: "/guide/result-columns" },
                        { text: "Computed Columns", link: "/guide/computed-columns" },
                        { text: "What a Run Painted", link: "/guide/run-painting" },
                        { text: "Filter Conditions", link: "/guide/filter-conditions" },
                        { text: "Filter Steps", link: "/guide/filter-steps" },
                        { text: "Hidden Nodes", link: "/guide/hidden-nodes" },
                        { text: "Selections Built From Steps", link: "/guide/selection-steps" },
                        { text: "Rectangle and Lasso Selection", link: "/guide/region-select" },
                        { text: "Bringing Back a Cleared Selection", link: "/guide/restore-selection" },
                        { text: "Sets", link: "/guide/sets" },
                        { text: "Collapsing Groups", link: "/guide/collapse-groups" },
                        { text: "Notes", link: "/guide/notes" },
                        { text: "Finding", link: "/guide/find" },
                        { text: "Neighbors", link: "/guide/neighbors" },
                        { text: "Neighborhoods in Time and Selection Totals", link: "/guide/selection-statistics" },
                        { text: "What Is Under a Point", link: "/guide/element-at" },
                        { text: "Labels", link: "/guide/labels" },
                        { text: "Uploaded Fonts", link: "/guide/fonts" },
                        { text: "Screen Readers", link: "/guide/screen-readers" },
                        { text: "Drawing Nodes as Models", link: "/guide/node-models" },
                        { text: "Label Size & Number Format", link: "/guide/label-size-and-numbers" },
                        { text: "Pie, Stripes, Chart and Record from Data", link: "/guide/data-lists" },
                        { text: "Data Sources", link: "/guide/data-sources" },
                        { text: "Joining Data", link: "/guide/joins" },
                        { text: "Network Sources", link: "/guide/network-sources" },
                        { text: "Click to Expand", link: "/guide/click-to-expand" },
                        { text: "Previewing a Load", link: "/guide/load-preview" },
                        { text: "Events", link: "/guide/events" },
                        { text: "Columns, Runs & Progress", link: "/guide/vocabulary" },
                        { text: "Undo & History", link: "/guide/undo" },
                        { text: "Journal", link: "/guide/journal" },
                        { text: "Project Files", link: "/guide/project-file" },
                        { text: "Several Graphs", link: "/guide/graphs" },
                        { text: "Autosave", link: "/guide/autosave" },
                        { text: "Experiments", link: "/guide/experiments" },
                        { text: "Timeline", link: "/guide/timeline" },
                        { text: "Camera", link: "/guide/camera" },
                        { text: "Reduced Motion", link: "/guide/reduced-motion" },
                        { text: "Where a Node Is on Screen", link: "/guide/screen-position" },
                        { text: "Screenshots & Video", link: "/guide/screenshots" },
                        { text: "VR/AR", link: "/guide/vr-ar" },
                        { text: "AI Assistant", link: "/guide/ai-assistant" },
                        { text: "The Conversation Format", link: "/guide/ai-conversation-format" },
                        { text: "AI Provider Features", link: "/guide/ai-provider-features" },
                    ],
                },
                {
                    text: "Frameworks",
                    items: [{ text: "React", link: "/guide/frameworks/react" }],
                },
                {
                    text: "Extending",
                    items: [
                        { text: "Extension Points", link: "/guide/extending/" },
                        { text: "Custom Palettes", link: "/guide/extending/custom-palettes" },
                        { text: "Custom File Formats", link: "/guide/extending/custom-data-sources" },
                        { text: "Custom Camera Views", link: "/guide/extending/custom-cameras" },
                        { text: "Custom Layouts", link: "/guide/extending/custom-layouts" },
                        { text: "Custom Algorithms", link: "/guide/extending/custom-algorithms" },
                        { text: "Custom Log Destinations", link: "/guide/extending/custom-log-destinations" },
                        { text: "Writing Shaders", link: "/guide/shaders" },
                    ],
                },
            ],
            "/api/": [
                { text: "Overview", link: "/api/" },
                {
                    text: "API References",
                    items: [
                        { text: "Web Component API", link: "/api/web-component" },
                        { text: "JavaScript API", link: "/api/javascript" },
                    ],
                },
                {
                    text: "Generated TypeDoc",
                    collapsed: true,
                    items: typedocSidebar,
                },
            ],
        },

        socialLinks: [{ icon: "github", link: "https://github.com/graphty-org/graphty-monorepo" }],

        search: {
            provider: "local",
        },

        editLink: {
            pattern: "https://github.com/graphty-org/graphty-monorepo/edit/master/graphty-element/docs/:path",
        },
    },
});
