// graphty (React app) ESLint configuration
// Extends root config, adds React-specific rules

import { readdirSync, readFileSync } from "node:fs";

import rootConfig from "../eslint.config.js";
import reactPlugin from "eslint-plugin-react";
import reactHooksPlugin from "eslint-plugin-react-hooks";
import reactRefreshPlugin from "eslint-plugin-react-refresh";
import storybookPlugin from "eslint-plugin-storybook";
import globals from "globals";
import tseslint from "typescript-eslint";

import { MANTINE_REPLACEMENTS } from "../compact-mantine/eslint/mantine-replacements.js";
import noElementMutation from "./eslint-rules/no-element-mutation.js";
import noSpecialLayers from "./eslint-rules/no-special-layers.js";
import screenStateDeclared, { readBaselineFile, readKindsFile } from "./eslint-rules/screen-state-declared.js";
import noValueFreePills from "./eslint-rules/no-value-free-pills.js";
import styleSidebarControls from "./eslint-rules/style-sidebar-controls.js";
import stylePanelInputs from "./eslint-rules/style-panel-inputs.js";

// The graphty app is only HTML around graphty-element (CLAUDE.md, "Architectural Principles"):
// it reaches graph functionality through graphty-element's published entry points and nothing
// else. The allowed subpaths are read from graphty-element's exports map, so publishing a new
// entry point there allows it here without an edit.
const ELEMENT_EXPORTS = Object.keys(
    JSON.parse(readFileSync(new URL("../graphty-element/package.json", import.meta.url), "utf8")).exports,
)
    .filter((key) => key !== ".")
    .map((key) => key.slice(2).replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`));
// The Mantine components compact-mantine's theme styles: each key of its theme files' component extensions
// (`    Button: Button.extend({`). The Style panel counts these as compact-mantine's (owner, 2026-11-24), so a
// component the theme starts styling is allowed there without an edit.
const CM_THEME = new URL("../compact-mantine/src/theme/components/", import.meta.url);
const CM_THEMED = readdirSync(CM_THEME)
    .filter((file) => file.endsWith(".ts") && file !== "index.ts")
    .flatMap((file) => [...readFileSync(new URL(file, CM_THEME), "utf8").matchAll(/^ {4}([A-Z]\w*): /gm)])
    .map((match) => match[1]);
/** The app's own lint rules: one object, because ESLint refuses a plugin name defined twice. */
const graphtyPlugin = {
    rules: {
        "no-element-mutation": noElementMutation,
        "no-special-layers": noSpecialLayers,
        "no-value-free-pills": noValueFreePills,
        "screen-state-declared": screenStateDeclared,
        "style-sidebar-controls": styleSidebarControls,
        "style-panel-inputs": stylePanelInputs,
    },
};

const RULE = "The graphty app consumes graphty-element and nothing else (CLAUDE.md, Architectural Principles).";
const RESTRICTED_IMPORT_PATTERNS = [
    {
        regex: "^@graphty/(algorithms|layout|webgpu-graph-algorithms|graph-format|graph-io)(/|$)",
        message: `${RULE} Use the capability through graphty-element; if it is missing there, fix graphty-element.`,
    },
    {
        regex: "^@babylonjs/",
        message: `${RULE} Rendering belongs to graphty-element; @babylonjs/core is installed only as its peer.`,
    },
    {
        regex: `^@graphty/graphty-element/(?!(${ELEMENT_EXPORTS.join("|")})$)`,
        message: `${RULE} Import only the entry points in graphty-element's package.json exports.`,
    },
    {
        regex: "^@graphty/[^/]+/src(/|$)",
        message: `${RULE} Import a package's published entry points, never its source.`,
    },
    {
        regex: String.raw`^\.{1,2}/(.*/)?graphty-element(/|$)`,
        message: `${RULE} Import @graphty/graphty-element by package name, never by a relative path.`,
    },
    {
        regex: "^@testing-library/user-event$",
        message:
            "It builds its events in JavaScript. Use userEvent from vitest/browser, which drives the browser's real input (tools/README.md, Testing).",
    },
];

// The app's own bans, beside compact-mantine's list. Not in that shared list, because
// compact-mantine builds Popout on Mantine's Popover.
const APP_REPLACEMENTS = [
    ...MANTINE_REPLACEMENTS,
    {
        name: "@graphty/compact-mantine",
        importNames: ["ColorPickerPanel"],
        message: "Use CompactColorInput: it carries the paint field and opens the picker in a Popout.",
    },
    {
        name: "@mantine/core",
        importNames: ["Popover"],
        message: "Use Popout from @graphty/compact-mantine: a titled pop-out with a close button a finger can reach.",
    },
    {
        name: "react",
        importNames: ["act"],
        message:
            "Import act from src/test/test-utils (Testing Library's): src/test/setup.ts turns the act environment off, and React's own act then logs a warning for every update it holds (#11793).",
    },
];

// The files that may still use Mantine's Popover, each with its reason.
const POPOVER_EXCEPTIONS = [
    // A toolbar dropdown, toggled by its trigger and closed by an outside tap, as Figma's toolbar
    // menus are; the Layout and Analyze menus open in it.
    "src/workspace/toolbar/WorkspaceToolbar.tsx",
];
const WITHOUT_POPOVER_BAN = APP_REPLACEMENTS.filter((entry) => !entry.importNames.includes("Popover"));
// vi.mock and vi.doMock, banned in every browser-project file (the block that uses it says why).
const NO_MODULE_MOCK = {
    selector: "CallExpression[callee.object.name='vi'][callee.property.name=/^(mock|doMock)$/]",
    message:
        "No vi.mock in a browser test: it switches the page's HTTP cache off (#3416). Pass the test double in through a prop, an option or a test-only setter.",
};
// An error's `.message` read in the app's own code (#5574): a GraphtyError's message is English for
// people debugging, may change in any release and ignores the reader's Number format, so a reader
// sees the app's words from the error's code and details (errorWords in
// src/workspace/project/words.ts). Tests and stories may read it.
const NO_ERROR_MESSAGE = {
    selector: "MemberExpression[object.name=/^(e|err|error|reason|cause)$/][property.name='message']",
    message:
        "Never show an error's message to a reader: word it from its code and details with errorWords (src/workspace/project/words.ts).",
};
// The owner (2026-11-07): "text in pills like \"assistant result\" is not minimalistic or polished. it should
// also be included only if absolutely necessary." A fact gets a glyph with a tooltip (src/workspace/GlyphMark.tsx)
// or plain words; the few pills that are the thing itself (a note's tags, a status dot) are listed below.
const NO_TEXT_PILL = {
    selector: "ImportDeclaration[source.value='@mantine/core'] > ImportSpecifier[imported.name=/^(Badge|Pill)$/]",
    message:
        "No text pills (owner, 2026-11-07): show a fact as a glyph with a tooltip (GlyphMark) or as plain words. A pill that is the thing itself goes in eslint.config.js's list with its reason.",
};
const NO_LUCIDE = { name: "lucide-react", message: "Use GLYPHS from src/workspace/glyphs.ts: one icon per concept." };

export default tseslint.config(
    // Inherit all rules from root config
    ...rootConfig,

    // Storybook recommended rules
    ...storybookPlugin.configs["flat/recommended"],

    // The rule's test fixtures are code under test, parsed by the test itself.
    { ignores: ["eslint-rules/__tests__/fixtures/**"] },

    // Builds made into a named folder (dist-<name>/) for a preview server: output, not source.
    { ignores: ["dist-*/**"] },

    // Every type-aware file is linted against one program, tsconfig.eslint.json (its header says
    // why: one program per tsconfig ran lint out of heap, #10963). The stories and the Node configs
    // keep the root config's syntactic-only blocks, so they are left out here.
    {
        files: [
            "src/**/*.{ts,tsx}",
            ".storybook/**/*.{ts,tsx}",
            "test/**/*.ts",
            "bench/**/*.ts",
            "vite.*.ts",
            "eslint-rules/__tests__/*.ts",
        ],
        ignores: ["**/*.stories.ts", "**/*.stories.tsx", "**/stories/**/*.ts", "**/*.config.ts"],
        languageOptions: {
            parserOptions: {
                projectService: false,
                project: "./tsconfig.eslint.json",
                tsconfigRootDir: import.meta.dirname,
            },
        },
    },

    // The lint rules are Node modules in plain JavaScript, type-checked with checkJs
    // (`tsc -p eslint-rules`), so their JSDoc carries the types.
    {
        files: ["eslint-rules/**/*.js"],
        languageOptions: { globals: globals.node },
        rules: { "jsdoc/no-types": "off" },
    },

    // ============================================
    // THE APP CHANGES THE ELEMENT ONLY THROUGH SESSION COMMANDS
    // ============================================
    {
        files: ["src/**/*.ts", "src/**/*.tsx"],
        // Stories are linted without type information (root eslint.config.js), and the rule needs it.
        ignores: ["**/*.stories.ts", "**/*.stories.tsx", "**/stories/**/*.ts"],
        plugins: { graphty: graphtyPlugin },
        rules: { "graphty/no-element-mutation": "error" },
    },

    // ============================================
    // STRICT TYPE RULES (#7284)
    // ============================================
    // The root config switches the no-unsafe-* rules off and turns them back on package by package
    // ("STRICT TYPE RULES, PACKAGE BY PACKAGE"); its globs are root-relative, so this package lists
    // its rules here. Add the rest as their findings are fixed.
    {
        files: ["src/**/*.ts", "src/**/*.tsx"],
        // Stories are linted without type information (root eslint.config.js), and the rules need it.
        ignores: ["**/*.stories.ts", "**/*.stories.tsx", "**/stories/**/*.ts"],
        rules: {
            "@typescript-eslint/no-unsafe-assignment": "error",
            "@typescript-eslint/no-unsafe-argument": "error",
            "@typescript-eslint/no-unsafe-member-access": "error",
            "@typescript-eslint/no-unsafe-call": "error",
            "@typescript-eslint/no-unsafe-return": "error",
        },
    },
    // A condition that can never be false is a wrong type or dead code. Still off for the tests
    // (__tests__, *.test.*, src/test/), whose findings are not fixed yet, and for the assistant files
    // that read an AI result's params: graphty-element types AiResultParams as a Record whose every
    // key is present, so each check for a param a code leaves out reads as unnecessary.
    {
        files: ["src/**/*.ts", "src/**/*.tsx"],
        ignores: [
            "**/*.stories.ts",
            "**/*.stories.tsx",
            "**/stories/**/*.ts",
            "**/__tests__/**",
            "**/*.test.ts",
            "**/*.test.tsx",
            "src/test/**",
            "src/workspace/assistant/AiProviderSection.tsx",
            "src/workspace/assistant/Checks.tsx",
            "src/workspace/assistant/Conversation.tsx",
            "src/workspace/assistant/words.ts",
        ],
        rules: { "@typescript-eslint/no-unnecessary-condition": "error" },
    },

    // ============================================
    // NO STYLE LAYER IS SPECIAL (issue #5905)
    // ============================================
    {
        files: ["src/**/*.ts", "src/**/*.tsx"],
        // The same files tools/check-special-layers.mjs judges.
        ignores: ["**/__tests__/**", "**/__fixtures__/**", "**/*.test.*", "**/*.stories.*", "**/stories/**"],
        plugins: { graphty: graphtyPlugin },
        rules: { "graphty/no-special-layers": "error" },
    },

    // ============================================
    // EVERY PIECE OF COMPONENT STATE SAYS WHAT A RELOAD DOES TO IT (issue #9655)
    // ============================================
    // eslint-rules/screen-state-declared.js; existing state is excused by name in screen-state-baseline.json.
    // Both files it reads are passed as its option, so `eslint --cache` lints again when either changes.
    {
        files: ["src/**/*.ts", "src/**/*.tsx"],
        ignores: ["**/__tests__/**", "**/__fixtures__/**", "**/*.test.*", "**/*.stories.*", "**/stories/**"],
        plugins: { graphty: graphtyPlugin },
        rules: {
            "graphty/screen-state-declared": ["error", { baseline: readBaselineFile(), kinds: readKindsFile() }],
        },
    },

    // ============================================
    // NO PILL THAT ADDS NO VALUE (owner, 2026-11-17; issue #10857)
    // ============================================
    // eslint-rules/no-value-free-pills.js: a Badge or Pill is a control or a status dot, never decoration
    // around a name or a value. Every surface of the app; stories, demos and mocks are not the app.
    {
        files: ["src/**/*.tsx"],
        ignores: [
            "**/__tests__/**",
            "**/*.test.*",
            "**/*.stories.*",
            "**/stories/**",
            "src/components/demo/**",
            "src/workspace/project/save-v2-mock/**",
        ],
        plugins: { graphty: graphtyPlugin },
        rules: { "graphty/no-value-free-pills": "error" },
    },

    // ============================================
    // THE STYLE SIDEBAR DRAWS ONLY APPROVED CONTROLS (issue #8739)
    // ============================================
    // The rule and the list it reads: eslint-rules/style-sidebar-controls.js and
    // src/workspace/style/approved-controls.json. Inside the files it checks, what sits in a pop-over's
    // panel, a menu's list, a dialog or a tooltip's label is not in the sidebar and is left alone.
    {
        files: ["src/workspace/style/**/*.tsx", "src/workspace/inspector/GraphSettingsV2*.tsx"],
        ignores: [
            "**/__tests__/**",
            "**/*.stories.tsx",
            // The approved label itself, built on Mantine's Text.
            "src/workspace/style/ControlLabel.tsx",
            // Drawn only inside a pop-over or a dialog.
            "src/workspace/style/BindingPopover.tsx",
            "src/workspace/style/CustomModelDialog.tsx",
            "src/workspace/style/ModelChip.tsx",
            "src/workspace/style/ModelSettings.tsx",
            "src/workspace/style/ModelsPopover.tsx",
            "src/workspace/style/PartsPopover.tsx",
            "src/workspace/style/ShaderEditorDialog.tsx",
            "src/workspace/style/ShaderGallery.tsx",
            "src/workspace/style/ShaderParamRows.tsx",
            "src/workspace/style/ShaderParams.tsx",
            "src/workspace/style/v2/ThingPopover.tsx",
        ],
        plugins: { graphty: graphtyPlugin },
        rules: { "graphty/style-sidebar-controls": "error" },
    },

    // ============================================
    // THE STYLE PANEL'S INPUTS ARE COMPACT-MANTINE'S (owner, 2026-11-24)
    // ============================================
    // eslint-rules/style-panel-inputs.js. The files: Style panel v2, its Graph settings, and every shared app file
    // they draw an input from. No file is exempt. A Mantine component compact-mantine's theme styles counts as
    // compact-mantine's (`themed`, read from the theme; owner, 2026-11-24); `gaps` names the unthemed Mantine inputs
    // compact-mantine has no component for yet, each waiting on the owner (design/ui/style-panel-v2/design.md,
    // "Only compact-mantine components").
    {
        files: [
            "src/workspace/style/v2/**/*.tsx",
            "src/workspace/inspector/GraphSettingsV2.tsx",
            "src/workspace/style/BindingPopover.tsx",
            "src/workspace/style/ImageField.tsx",
            "src/workspace/style/ModelsPopover.tsx",
            "src/workspace/style/PropertyRow.tsx",
            "src/workspace/style/ShaderGallery.tsx",
            "src/workspace/style/ShaderParams.tsx",
            "src/workspace/style/ValueField.tsx",
            "src/workspace/style/parts/GradientRow.tsx",
            "src/workspace/style/parts/ValueListbox.tsx",
            "src/workspace/style/parts/FindSetting.tsx",
            "src/workspace/style/parts/PartPage.tsx",
            "src/workspace/style/Section.tsx",
            "src/workspace/style/ShaderRow.tsx",
            "src/workspace/style/ShaderEditorDialog.tsx",
            "src/workspace/style/ModelSettings.tsx",
            "src/workspace/style/CustomModelDialog.tsx",
            "src/workspace/settings/ShaderSettings.tsx",
            "src/workspace/inspector/BackgroundImage.tsx",
        ],
        ignores: ["**/__tests__/**", "**/*.stories.tsx"],
        plugins: { graphty: graphtyPlugin },
        rules: {
            "graphty/style-panel-inputs": [
                "error",
                {
                    themed: CM_THEMED,
                    gaps: {
                        UnstyledButton: "a picture tile (models, shaders); compact-mantine has no tile button",
                    },
                },
            ],
        },
    },

    // ============================================
    // REACT-SPECIFIC RULES
    // ============================================
    {
        files: ["**/*.ts", "**/*.tsx"],
        plugins: {
            react: reactPlugin,
            "react-hooks": reactHooksPlugin,
            "react-refresh": reactRefreshPlugin,
        },
        settings: {
            react: { version: "detect" },
        },
        rules: {
            // React 17+ doesn't need React in scope
            "react/jsx-uses-react": "off",
            "react/react-in-jsx-scope": "off",
            // TypeScript handles prop types
            "react/prop-types": "off",
            // Hooks rules
            "react-hooks/rules-of-hooks": "error",
            "react-hooks/exhaustive-deps": "warn",
            // Fast refresh support
            "react-refresh/only-export-components": [
                "warn",
                {
                    allowConstantExport: true,
                },
            ],
            // compact-mantine's replacements for stock Mantine components: see the list's own file.
            "@typescript-eslint/no-restricted-imports": [
                "error",
                { patterns: RESTRICTED_IMPORT_PATTERNS, paths: APP_REPLACEMENTS },
            ],
        },
    },

    // The workspace draws every icon from one map, src/workspace/glyphs.ts, so each concept keeps
    // one icon everywhere it appears. The block repeats the rule's options because a later block
    // replaces a rule's options rather than adding to them.
    {
        files: ["src/workspace/**/*.{ts,tsx}"],
        ignores: ["src/workspace/glyphs.ts"],
        rules: {
            "@typescript-eslint/no-restricted-imports": [
                "error",
                {
                    patterns: RESTRICTED_IMPORT_PATTERNS,
                    paths: [...APP_REPLACEMENTS, NO_LUCIDE],
                },
            ],
        },
    },

    // The Popover exceptions above: the same bans without Popover's.
    {
        files: POPOVER_EXCEPTIONS,
        rules: {
            "@typescript-eslint/no-restricted-imports": [
                "error",
                { patterns: RESTRICTED_IMPORT_PATTERNS, paths: [...WITHOUT_POPOVER_BAN, NO_LUCIDE] },
            ],
        },
    },

    // The app's own lint rules are tooling, not app code: their tests read graphty-element's door
    // list at its source, which is the list the rule enforces against. The build scripts are
    // tooling too: scripts/write-sample-gml.ts writes the sample files with graph-io at build time,
    // and nothing it imports reaches the app. test/safari-tab-return.ts drives real Safari with
    // graphty-element's own safaridriver harness (its test/lifecycle/), which is no part of the app.
    {
        files: ["eslint-rules/**/*.ts", "scripts/**/*.ts", "test/safari-tab-return.ts"],
        rules: { "@typescript-eslint/no-restricted-imports": "off" },
    },

    // The same check keeps a second tab in front of the app for 60 s (#11177): that background time is the
    // condition it measures, not a wait for something to settle. Everything else in it waits on events.
    {
        files: ["test/safari-tab-return.ts"],
        rules: { "local/no-test-timing": "off" },
    },

    // The dry run (acceptance/) is a Node script that drives the built app in Playwright: its own code
    // runs in Node, and the functions it hands to page.evaluate run in the page, so it declares both.
    // As in visual-review, a JSDoc type is the only type annotation a plain .mjs file has.
    {
        files: ["acceptance/**/*.mjs"],
        languageOptions: { globals: { ...globals.node, ...globals.browser } },
        settings: { jsdoc: { mode: "typescript" } },
        rules: { "jsdoc/no-types": "off" },
    },

    // No module mocks in the app's own code: every test file and story under src/ runs in a browser
    // project, and there every vi.mock makes Vitest add a Playwright route to the page's context.
    // While a context has a route, Playwright switches the browser's HTTP cache off and holds every
    // request until the one Vitest process answers it, so the file fetches its whole module graph
    // again and slows every page beside it (issues #3350 and #3416). Pass a test double in instead:
    // a prop, an option, or a test-only setter on the module.
    {
        files: ["src/**/*.{ts,tsx}"],
        rules: { "no-restricted-syntax": ["error", NO_MODULE_MOCK] },
    },
    {
        files: ["src/**/*.{ts,tsx}"],
        ignores: ["src/**/*.test.{ts,tsx}", "src/**/*.stories.{ts,tsx}", "src/**/__tests__/**", "src/test/**"],
        rules: { "no-restricted-syntax": ["error", NO_MODULE_MOCK, NO_ERROR_MESSAGE, NO_TEXT_PILL] },
    },
    // The pills that stay, each the thing itself rather than words about it (owner, 2026-11-07: "only if
    // absolutely necessary"). A new pill is a glyph or plain words instead.
    {
        files: [
            // Status dots: the save state, the site and WebGPU, each a colored dot with its word.
            "src/workspace/autosave/AutosaveChip.tsx",
            "src/workspace/frame/SiteChip.tsx",
            "src/workspace/frame/WebGpuChip.tsx",
            // Removable values: an attachment, a note's tags, a table filter, each with its own remove button.
            "src/components/FeedbackModal.tsx",
            "src/workspace/notes/NotesPlace.tsx",
            "src/workspace/table/TableDock.tsx",
            // Data the reader is reading: a run's scope, a join's files and key matches, a server's sample values.
            "src/workspace/data-place/Runs.tsx",
            "src/workspace/join/JoinScreen.tsx",
            "src/workspace/join/MatchChips.tsx",
            "src/workspace/server/PreviewRows.tsx",
            // A held section's mark inside a drop-down's option, where a glyph's tooltip cannot open.
            "src/workspace/project/SaveFilesV2Dialogs.tsx",
            // The component gallery (?demo) and a design mock show the components themselves.
            "src/components/demo/**",
            "src/workspace/project/save-v2-mock/**",
        ],
        rules: { "no-restricted-syntax": ["error", NO_MODULE_MOCK, NO_ERROR_MESSAGE] },
    },

    // A real-element test waits for an open on the workspace's `opened` (openBy in
    // src/test/open.tsx), never by polling the node count, which arrives before the rest of an
    // open (styles, history, focus), so a test that waits on it acts on a half-opened workspace (#3544).
    // The start page's own graph (`graphty-element[data-start-page]`) is not an open, so a wait
    // that names it is left alone.
    {
        files: ["src/**/*.real-element.test.tsx"],
        rules: {
            "no-restricted-syntax": [
                "error",
                NO_MODULE_MOCK,
                {
                    // waitFor, vi.waitFor and expect.poll; statistics().nodeCount read or destructured inside
                    // one. A helper that reads it outside the call is not seen.
                    selector:
                        ":matches(CallExpression[callee.name='waitFor'], CallExpression[callee.property.name=/^(waitFor|poll)$/]):not(:has(Literal[value='graphty-element[data-start-page]'])) :matches(MemberExpression[property.name='nodeCount'][object.callee.property.name='statistics'], VariableDeclarator[init.callee.property.name='statistics'] > ObjectPattern > Property[key.name='nodeCount'])",
                    message:
                        "Do not wait on the node count: await the open (openBy in src/test/open.tsx) or the load's own promise.",
                },
            ],
        },
    },
    // Files SonarQube skipped for one rule, carried over with the reason.
    {
        // These pass render functions (a table cell's renderer, a tree row's menu) that the table or
        // tree calls with a row. They are not components, so moving them out of the parent would only
        // thread its state through props.
        files: [
            "src/workspace/data-page/DataPage.tsx",
            "src/workspace/data-place/Filters.tsx",
            "src/workspace/join/JoinScreen.tsx",
        ],
        rules: { "react/no-unstable-nested-components": "off" },
    },
    {
        // The workspace draws its icons as <GLYPHS.name />, members of one constant map of icon
        // components (src/workspace/glyphs.ts), which the rule reads as a component named GLYPHS.
        files: ["src/workspace/**"],
        rules: { "react/jsx-pascal-case": "off" },
    },
    {
        // PostHog's vocabulary: its init options (opt_out_capturing_by_default), client methods
        // (opt_in_capturing) and the event names and properties it reads (use_case, $geoip_disable)
        // are snake_case. Names the app declares itself are still checked.
        files: ["src/lib/analytics.ts", "src/lib/analytics*.test.ts", "src/workspace/privacy/**"],
        rules: { camelcase: ["error", { properties: "never" }] },
    },
);
