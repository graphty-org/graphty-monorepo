// Root ESLint configuration for the graphty-monorepo
// This config focuses on ERROR PREVENTION, not stylistic rules
// Formatting is handled by Prettier (.prettierrc)

import eslintComments from "@eslint-community/eslint-plugin-eslint-comments";
import eslint from "@eslint/js";
import jsdoc from "eslint-plugin-jsdoc";
import jsxA11y from "eslint-plugin-jsx-a11y";
import simpleImportSort from "eslint-plugin-simple-import-sort";
import globals from "globals";
import tseslint from "typescript-eslint";

import { MANTINE_REPLACEMENTS } from "./compact-mantine/eslint/mantine-replacements.js";
import noElementToUserEvent from "./tools/eslint-rules/no-element-to-user-event.mjs";
import noSourceProgram from "./tools/eslint-rules/no-source-program.mjs";
import noTestTiming from "./tools/eslint-rules/no-test-timing.mjs";
import sonarWay, { sonarWayTypedOff } from "./tools/eslint-rules/sonar-way.mjs";

export default tseslint.config(
    // ============================================
    // IGNORE PATTERNS
    // ============================================
    {
        ignores: [
            "**/dist/**",
            "**/node_modules/**",
            "**/coverage/**",
            // Coverage parts a whole-shard test run writes (tools/run-tests.sh), merged later; gitignored.
            "**/.coverage-parts/**",
            // `cdk synth` output, bundled Lambda code (tools/pipeline-health; gitignored).
            "**/cdk.out/**",
            "**/storybook-static/**",
            "**/gh-pages/**",
            "**/tmp/**",
            "**/.worktrees/**",
            // Built copies of each package that benchmarks/compare checks out and builds (gitignored).
            "benchmarks/compare/builds/**",
            // Storybook configuration directories, not yet linted. graphty and compact-mantine keep
            // .storybook out of every tsconfig, so a type-aware pass reports "not found by the
            // project service" on each file; the other packages have a handful of real findings
            // (import order, a missing JSDoc, an object stringified in vitest.setup.ts). Removing
            // this needs those two directories in a tsconfig and a pass over the findings.
            "**/.storybook/**",
            // Example files are for demonstration, not production. Anchored one level deep so
            // this means "the package's examples directory" -- algorithms/examples and
            // graphty-element/examples -- and not any directory named "examples" anywhere. The
            // unanchored glob also swallowed compact-mantine/src/components/popout/examples,
            // which is inside the compiled source tree and is imported by a story, so a file
            // that runs in Storybook and in the storybook test project was linted by nothing.
            "*/examples/**",
            // The webgpu-graph-algorithms browser demo belongs to no tsconfig on purpose --
            // webgpu-graph-algorithms/eslint.config.js has ignored it since it was written, with
            // the note that it is type-checked by hand with the DOM lib. A per-package run honors
            // that ignore; a run started from the repo root reads this file alone and does not, so
            // without this line `npx eslint .` reports three "not found by the project service"
            // parsing errors that the package's own lint gate has never reported.
            "webgpu-graph-algorithms/demo/**",
            // Third-party source vendored unchanged (pixelmatch); its own style is not ours to lint,
            // and editing it to pass would make the next upgrade a merge instead of a copy.
            "visual-review/trusted/vendor/**",
            // VitePress cache and generated files
            "**/.vitepress/cache/**",
            "**/.vitepress/dist/**",
            // VitePress content: Markdown and the site theme, which the docs build checks, not
            // code a package or CI runs
            "docs/**",
            "**/docs/**",
        ],
    },

    // ============================================
    // BASE JAVASCRIPT RULES
    // ============================================
    eslint.configs.recommended,

    // ============================================
    // DISABLE DIRECTIVES: NAMED, EXPLAINED, NEEDED
    // ============================================
    // A disable comment names the rules it turns off and says why after " -- ", and one that no
    // longer suppresses anything is an error, so a stale exception cannot outlive its reason.
    {
        linterOptions: { reportUnusedDisableDirectives: "error" },
    },
    {
        plugins: { "eslint-comments": eslintComments },
        rules: {
            "eslint-comments/require-description": "error",
            "eslint-comments/no-unlimited-disable": "error",
        },
    },

    // ============================================
    // JSDOC RULES FOR PUBLIC API DOCUMENTATION
    // ============================================
    jsdoc.configs["flat/recommended-typescript-error"],
    {
        plugins: {
            jsdoc,
        },
        rules: {
            // Enforce documentation quality for public APIs
            "jsdoc/require-description": "error",
            "jsdoc/require-param-description": "error",
            "jsdoc/require-returns-description": "error",
            "jsdoc/no-types": "error", // TypeScript handles types
            "jsdoc/check-tag-names": [
                "error",
                {
                    // category and defaultValue are TypeDoc tags: the API reference groups and fills in defaults from them;
                    // beta marks an API that may change or be removed in a minor release (api-extractor prints `// @beta`),
                    // as experimental does for an API behind an experiment's switch (@experimental <feature id>)
                    definedTags: ["since", "internal", "remarks", "category", "defaultValue", "beta", "experimental"],
                },
            ],
            "jsdoc/require-jsdoc": [
                "error",
                {
                    publicOnly: true,
                    require: {
                        FunctionDeclaration: true,
                        MethodDefinition: true,
                        ClassDeclaration: true,
                    },
                },
            ],
        },
    },

    // ============================================
    // TYPESCRIPT STRICT RULES (for .ts/.tsx files)
    // ============================================
    {
        files: ["**/*.ts", "**/*.tsx"],
        extends: [...tseslint.configs.strictTypeChecked],
        languageOptions: {
            parserOptions: {
                projectService: true,
                tsconfigRootDir: import.meta.dirname,
            },
            globals: {
                ...globals.browser,
                ...globals.es2022,
            },
        },
        plugins: {
            "simple-import-sort": simpleImportSort,
        },
        rules: {
            // ==========================================
            // ERROR PREVENTION - Type Safety
            // ==========================================
            "@typescript-eslint/no-explicit-any": "error",
            "@typescript-eslint/explicit-function-return-type": [
                "error",
                {
                    allowExpressions: true,
                    allowIIFEs: true,
                },
            ],
            "@typescript-eslint/no-floating-promises": "error",
            "@typescript-eslint/no-misused-promises": "error",
            "@typescript-eslint/await-thenable": "error",
            "@typescript-eslint/require-await": "error",
            "@typescript-eslint/no-unnecessary-type-assertion": "error",
            // Forwarding a caught `unknown` to reject() passes the original reason on unchanged. Since
            // typescript-eslint 8.71 reports `reject(err as Error)` as an unnecessary assertion, an
            // unknown reason has to be allowed rather than cast.
            "@typescript-eslint/prefer-promise-reject-errors": ["error", { allowThrowingUnknown: true }],
            "@typescript-eslint/no-unused-vars": [
                "error",
                {
                    argsIgnorePattern: "^_",
                    varsIgnorePattern: "^_",
                },
            ],
            // Keep non-null assertion as error (important for safety)
            "@typescript-eslint/no-non-null-assertion": "error",
            // TODO: Re-enable these rules and fix issues incrementally
            // These rules have many violations from strictTypeChecked. They are turned back on
            // package by package below ("STRICT TYPE RULES, PACKAGE BY PACKAGE", issue #2345).
            "@typescript-eslint/no-unnecessary-condition": "off",
            "@typescript-eslint/no-unsafe-argument": "off",
            "@typescript-eslint/no-unsafe-assignment": "off",
            "@typescript-eslint/no-unsafe-call": "off",
            "@typescript-eslint/no-unsafe-member-access": "off",
            "@typescript-eslint/no-unsafe-return": "off",
            // Allow numbers and booleans in template literals (common logging pattern)
            "@typescript-eslint/restrict-template-expressions": [
                "error",
                {
                    allowNumber: true,
                    allowBoolean: true,
                    allowAny: false,
                    allowNullish: false,
                },
            ],

            // ==========================================
            // ERROR PREVENTION - Logic Safety
            // ==========================================
            eqeqeq: ["error", "always"],
            curly: "error",
            "no-var": "error",
            "prefer-const": "error",
            "consistent-return": "error",
            "no-template-curly-in-string": "error",
            "no-else-return": "error",
            "no-nested-ternary": "error",
            "no-unneeded-ternary": "error",
            "prefer-template": "error",
            "dot-notation": "error",
            "default-case": "error",
            "default-param-last": "error",
            yoda: ["error", "never"],

            // ==========================================
            // CODE QUALITY
            // ==========================================
            "no-console": ["error", { allow: ["warn", "error"] }],
            "no-duplicate-imports": "error",
            "no-useless-constructor": "error",
            "no-useless-rename": "error",
            "no-useless-computed-key": "error",
            "prefer-destructuring": ["error", { object: true, array: false }],
            "prefer-rest-params": "error",
            "prefer-spread": "error",
            camelcase: ["error", { properties: "always" }],

            // ==========================================
            // IMPORT SORTING (the only "stylistic" rules we keep)
            // ==========================================
            "simple-import-sort/imports": "error",
            "simple-import-sort/exports": "error",
        },
    },

    // ============================================
    // STRICT TYPE RULES, PACKAGE BY PACKAGE (#2345)
    // ============================================
    // The six rules switched off above, back on for each package that has no violation of them,
    // so a new one cannot creep in. Add a rule to a package's list once its violations are fixed;
    // when every package lists a rule, delete it here and its "off" line above. A package with its
    // own eslint.config.js lists its rules there, because these globs are relative to the repo
    // root (webgpu-graph-algorithms/eslint.config.js). This block sits before the blocks that
    // switch type information off (stories, scripts, configs), so those files stay exempt.
    ...Object.entries({
        "graph-format": {
            "@typescript-eslint/no-unnecessary-condition": "error",
            "@typescript-eslint/no-unsafe-argument": "error",
            "@typescript-eslint/no-unsafe-assignment": "error",
            "@typescript-eslint/no-unsafe-call": "error",
            "@typescript-eslint/no-unsafe-member-access": "error",
            "@typescript-eslint/no-unsafe-return": "error",
        },
        "graph-io": {
            "@typescript-eslint/no-unnecessary-condition": "error",
            "@typescript-eslint/no-unsafe-argument": "error",
            "@typescript-eslint/no-unsafe-assignment": "error",
            "@typescript-eslint/no-unsafe-call": "error",
            "@typescript-eslint/no-unsafe-member-access": "error",
            "@typescript-eslint/no-unsafe-return": "error",
        },
        "graph-samples": {
            "@typescript-eslint/no-unnecessary-condition": "error",
            "@typescript-eslint/no-unsafe-argument": "error",
            "@typescript-eslint/no-unsafe-assignment": "error",
            "@typescript-eslint/no-unsafe-call": "error",
            "@typescript-eslint/no-unsafe-member-access": "error",
            "@typescript-eslint/no-unsafe-return": "error",
        },
        "babylonjs-map": {
            "@typescript-eslint/no-unnecessary-condition": "error",
            "@typescript-eslint/no-unsafe-argument": "error",
            "@typescript-eslint/no-unsafe-assignment": "error",
            "@typescript-eslint/no-unsafe-call": "error",
            "@typescript-eslint/no-unsafe-member-access": "error",
            "@typescript-eslint/no-unsafe-return": "error",
        },
        "cytoscape-extensions": {
            "@typescript-eslint/no-unnecessary-condition": "error",
            "@typescript-eslint/no-unsafe-argument": "error",
            "@typescript-eslint/no-unsafe-assignment": "error",
            "@typescript-eslint/no-unsafe-call": "error",
            "@typescript-eslint/no-unsafe-member-access": "error",
            "@typescript-eslint/no-unsafe-return": "error",
        },
        algorithms: {
            "@typescript-eslint/no-unnecessary-condition": "error",
            "@typescript-eslint/no-unsafe-argument": "error",
            "@typescript-eslint/no-unsafe-assignment": "error",
            "@typescript-eslint/no-unsafe-call": "error",
            "@typescript-eslint/no-unsafe-member-access": "error",
            "@typescript-eslint/no-unsafe-return": "error",
        },
        layout: {
            "@typescript-eslint/no-unnecessary-condition": "error",
            "@typescript-eslint/no-unsafe-argument": "error",
            "@typescript-eslint/no-unsafe-assignment": "error",
            "@typescript-eslint/no-unsafe-call": "error",
            "@typescript-eslint/no-unsafe-member-access": "error",
            "@typescript-eslint/no-unsafe-return": "error",
        },
        "remote-logger": {
            "@typescript-eslint/no-unnecessary-condition": "error",
            "@typescript-eslint/no-unsafe-argument": "error",
            "@typescript-eslint/no-unsafe-assignment": "error",
            "@typescript-eslint/no-unsafe-call": "error",
            "@typescript-eslint/no-unsafe-member-access": "error",
            "@typescript-eslint/no-unsafe-return": "error",
        },
        "compact-mantine": {
            "@typescript-eslint/no-unsafe-argument": "error",
            "@typescript-eslint/no-unsafe-assignment": "error",
            "@typescript-eslint/no-unsafe-call": "error",
            "@typescript-eslint/no-unsafe-member-access": "error",
            "@typescript-eslint/no-unsafe-return": "error",
        },
    }).map(([pkg, rules]) => ({ files: [`${pkg}/**/*.ts`, `${pkg}/**/*.tsx`], rules })),
    // graph-format's type tests are written for, and type-checked under, tsconfig.strict-consumer.json
    // (noUncheckedIndexedAccess), where their undefined checks are needed. ESLint reads them through
    // tsconfig.json, which lacks that flag, so it would call every such check unnecessary.
    {
        files: ["graph-format/test/types/**/*.test-d.ts"],
        rules: { "@typescript-eslint/no-unnecessary-condition": "off" },
    },

    // ============================================
    // SONARQUBE'S RULES (Sonar way, less the rules turned off here)
    // ============================================
    // The rules SonarQube applied, run by ESLint: the list, where each applies and what was left out
    // are in tools/eslint-rules/sonar-way.mjs. Placed before the blocks below, so the test, story and
    // script relaxations still win. Existing findings are held in eslint-suppressions.json files.
    ...sonarWay,
    // Files SonarQube skipped for one rule, carried over with the reason. The packages with their own
    // eslint.config.js list theirs there, as these globs are root-relative.
    {
        // Seeded random number generators and test-data generators: the randomness is the point and
        // nothing security-related depends on it.
        files: ["layout/src/simulation/seed.ts", "layout/src/utils/random.ts", "algorithms/benchmarks/**"],
        rules: { "sonarjs/pseudo-random": "off" },
    },
    {
        // Developer tooling that runs git, pnpm, node and the like from the developer's own PATH.
        files: ["tools/**", "**/scripts/**", "githerd/**"],
        rules: { "sonarjs/no-os-command-from-path": "off" },
    },
    {
        // Line-for-line ports of reference algorithms (the left-right planarity test and the
        // de Fraysseix-Pach-Pollack drawing from NetworkX's planar_layout), kept in the reference's
        // shape so they can be checked against it.
        files: ["layout/src/indexed/planar.ts"],
        rules: { "sonarjs/cognitive-complexity": "off" },
    },
    {
        // Threefry-2x32 is 32-bit integer arithmetic: `| 0` there is addition modulo 2^32, not
        // truncation, and Math.trunc would change every random draw.
        files: ["graph-samples/src/random/threefry.ts"],
        rules: { "unicorn/prefer-math-trunc": "off" },
    },
    {
        // Tables written by graph-samples/scripts/convert-datasets.mjs, which writes every string as
        // JSON.stringify does; a backslash in a source name is data, escaped.
        files: ["graph-samples/data/*.ts"],
        rules: { "unicorn/prefer-string-raw": "off" },
    },

    // ============================================
    // ACCESSIBILITY RULES FOR compact-mantine JSX
    // ============================================
    // Scoped to compact-mantine, which publishes React components that have to
    // meet WCAG 2.2 AA. The other packages are unaffected: graphty's JSX is an
    // application, and algorithms, layout and graphty-element ship no JSX.
    {
        files: ["compact-mantine/**/*.tsx"],
        plugins: {
            "jsx-a11y": jsxA11y,
        },
        rules: {
            ...jsxA11y.flatConfigs.recommended.rules,
        },
    },

    // ============================================
    // compact-mantine USES ITS OWN REPLACEMENTS FOR STOCK MANTINE COMPONENTS
    // ============================================
    // The list, and why, is compact-mantine/eslint/mantine-replacements.js.
    {
        files: ["compact-mantine/**/*.ts", "compact-mantine/**/*.tsx"],
        rules: { "@typescript-eslint/no-restricted-imports": ["error", { paths: MANTINE_REPLACEMENTS }] },
    },
    // The files that need Mantine's own SegmentedControl, Slider, RangeSlider, ScrollArea and
    // FileInput: the wrappers that replace them, the theme that styles them, and the tests of that theme. Stories
    // are not among them: a story page teaches what it imports, so each component has one page,
    // the one for this package's own export.
    {
        files: [
            "compact-mantine/src/components/SegmentedControl.tsx",
            "compact-mantine/src/components/Slider.tsx",
            "compact-mantine/src/components/ScrollArea.tsx",
            "compact-mantine/src/theme/**/*.ts",
            "compact-mantine/tests/**/*.{ts,tsx}",
        ],
        rules: {
            "@typescript-eslint/no-restricted-imports": [
                "error",
                {
                    paths: MANTINE_REPLACEMENTS.filter(
                        (entry) => !entry.importNames.some((name) => ["ScrollArea", "FileInput"].includes(name)),
                    ),
                },
            ],
        },
    },

    // ============================================
    // ONE ZOD: IMPORT IT AS "zod"
    // ============================================
    // Every package is on the zod 4 package. The versioned subpaths ("zod/v3", "zod/v4",
    // "zod/v4/core", "zod/v4-mini") are what let zod 3 and zod 4 types sit side by side in the
    // public API; core types are under `z.core`.
    {
        files: ["**/*.{ts,tsx,js,mjs,cjs}"],
        rules: {
            "no-restricted-imports": [
                "error",
                {
                    patterns: [
                        { regex: "^zod/v[34]", message: 'Import zod as "zod" (core types are z.core.*).' },
                        // Tests assert with vitest's own assert, never a separate chai import (issue #7003).
                        { regex: "^chai(/|$)", message: "import assert from vitest" },
                        // @babylonjs/* is "type": "module", so webpack 5 requires a fully specified
                        // deep import and refuses one without its extension (issue #3219).
                        {
                            regex: String.raw`^@babylonjs/[^/]+/.+(?<!\.js)$`,
                            message: "Name the file in a Babylon.js deep import, with its .js extension.",
                        },
                    ],
                },
            ],
        },
    },

    // ============================================
    // RELAXED RULES FOR TEST FILES
    // ============================================
    {
        files: [
            "**/*.test.ts",
            "**/*.test.tsx",
            "**/*.spec.ts",
            "**/*.spec.tsx",
            "**/test/**/*.ts",
            "**/test/**/*.tsx",
            // compact-mantine spells the directory "tests"; without this glob its setup and
            // helper files (tests/setup.ts, tests/setup.browser.ts) are the only test files in
            // the monorepo held to production rules.
            "**/tests/**/*.ts",
            "**/tests/**/*.tsx",
            "**/__tests__/**/*.ts",
            "**/__tests__/**/*.tsx",
        ],
        rules: {
            "@typescript-eslint/explicit-function-return-type": "off",
            "@typescript-eslint/no-non-null-assertion": "off",
            "@typescript-eslint/unbound-method": "off",
            // Disable template expression checks in tests - tests often log various types
            "@typescript-eslint/restrict-template-expressions": "off",
            // Tests often need to call deprecated functions to verify their behavior
            "@typescript-eslint/no-deprecated": "off",
            // Tests often have void expressions in arrow functions for assertions
            "@typescript-eslint/no-confusing-void-expression": "off",
            // Allow undefined in arithmetic in tests (often testing edge cases)
            "@typescript-eslint/restrict-plus-operands": "off",
            // Allow redundant type constituents in tests (often testing type edge cases)
            "@typescript-eslint/no-redundant-type-constituents": "off",
            "no-console": "off",
            // Disable JSDoc rules for test files
            "jsdoc/require-jsdoc": "off",
            "jsdoc/require-description": "off",
            "jsdoc/require-param": "off",
            "jsdoc/require-param-description": "off",
            "jsdoc/require-returns": "off",
            "jsdoc/require-returns-description": "off",
            "jsdoc/check-param-names": "off",
            "jsdoc/check-tag-names": "off",
            "jsdoc/tag-lines": "off",
        },
    },

    // ============================================
    // NOTHING AFTER A LOAD KNOWS WHICH PROGRAM WROTE THE FILE
    // ============================================
    // graph-io translates each program's look into generic style values and ordinary layers; graphty-element and
    // the graphty app never read the program graph-io reports, import its per-program names or keep a trace of a
    // layer's origin (owner, 2026-11-15; #8259). The rule and what it reports: tools/eslint-rules/no-source-program.mjs.
    // Test code and the fidelity harnesses may name programs, so only source is checked. "src/**" is how
    // graphty-element and graphty, linted with their own eslint.config.js, see their own files.
    {
        files: ["graphty-element/src/**/*.{ts,tsx}", "graphty/src/**/*.{ts,tsx}", "src/**/*.{ts,tsx}"],
        ignores: ["**/*.test.{ts,tsx}", "**/*.spec.{ts,tsx}", "**/__tests__/**", "**/*.stories.{ts,tsx}"],
        // Its own plugin name: graphty-element's config registers other rules as "local" on the same files.
        plugins: { "source-blind": { rules: { "no-source-program": noSourceProgram } } },
        rules: { "source-blind/no-source-program": "error" },
    },
    // Reading an older saved project rewrites the `file:` template earlier loads put on a layer into an
    // ordinary one; nothing else may name that prefix.
    {
        files: ["graphty-element/src/session/projectFile.ts", "src/session/projectFile.ts"],
        rules: { "source-blind/no-source-program": ["error", { filePrefix: false }] },
    },

    // ============================================
    // TESTS WAIT ON CONDITIONS, NOT ON THE CLOCK
    // ============================================
    // A wall-clock assertion, a fixed sleep, a hand-set timeout or any other local deadline passes on
    // an idle machine and fails when several test runs share it. There is one hang guard, set in
    // tools/test-wait-guard.mjs; nothing else may end a test on the clock. The rule and its reasons:
    // tools/eslint-rules/no-test-timing.mjs. Story play functions, their helpers, setup files and
    // the vitest configs (a per-project testTimeout) and the graphty app's acceptance harnesses are covered too.
    // Benchmarks are where a timing check that must exist belongs, so they are left out, and so are
    // the scripts that drive the source programs to draw the fidelity oracles and reference scenes: they
    // are no tests, and a desktop program that offers no event to wait on is polled.
    {
        files: [
            "**/*.test.{ts,tsx,js,mjs}",
            "**/*.spec.{ts,tsx,js,mjs}",
            "**/test/**/*.{ts,tsx,js,mjs}",
            "**/tests/**/*.{ts,tsx,js,mjs}",
            "**/*.stories.{ts,tsx}",
            "**/stories/**/*.{ts,tsx}",
            "**/.storybook/**/*.{ts,tsx}",
            "**/vitest*.config.{ts,mts,mjs,js}",
            "**/acceptance/**/*.mjs",
        ],
        ignores: [
            "**/*.bench.test.ts",
            "**/*.bench-browser.ts",
            "**/benchmarks/**",
            "**/bench/**",
            "graph-io/test/fidelity/oracles/tools/**",
            "graph-io/test/fidelity/generators/specimens/**",
            "graph-io/test/fidelity/references/*.mjs",
        ],
        plugins: {
            local: { rules: { "no-test-timing": noTestTiming, "no-element-to-user-event": noElementToUserEvent } },
        },
        rules: { "local/no-test-timing": "error", "local/no-element-to-user-event": "error" },
    },
    // vitest's userEvent gets a locator Playwright resolves when it acts, never an element it turns into a
    // selector at once (#10194). The rule: tools/eslint-rules/no-element-to-user-event.mjs. compact-mantine's
    // tests are left out: compact-mantine is locked to Figma and its tests change only with the owner's
    // Figma-Approved trailer (owner, 2026-10-23). The graphty app turns it off in graphty/eslint.config.js until
    // its call sites move (#10194).
    {
        files: ["compact-mantine/**"],
        rules: { "local/no-element-to-user-event": "off" },
    },
    // Tests that still wait a counted number of animation frames, exempt from that one check until
    // each is rewritten to wait on what it needs (#2535): compact-mantine's Figma tests, which need the owner's
    // Figma-Approved trailer to change (#2616).
    // Remove a file once it is fixed; never add one.
    {
        files: [
            "compact-mantine/tests/figma/inputs.browser.test.tsx",
            "compact-mantine/tests/figma/overlays.browser.test.tsx",
        ],
        rules: { "local/no-test-timing": ["error", { frameWaits: false }] },
    },
    // The global hang guard's own test hands withTestGuards configs that set local timeouts, to check it
    // overrides them: they are the data under test, not waits.
    {
        files: ["tools/test-wait-guard.test.mjs"],
        rules: { "local/no-test-timing": "off" },
    },

    // ============================================
    // RELAXED JSDOC FOR STORIES
    // ============================================
    // These rules were unreachable until 2026-09-21. The story glob sat in the global
    // `ignores` above, under a comment claiming stories were "linted separately with relaxed
    // rules" -- which is this block. A top-level `ignores` wins over any later `files` entry,
    // so stories were not linted at all and this block had no effect on anything.
    //
    // That matters now that stories are not decorative: a story's `play` function is a real
    // test that the storybook project executes, and tens of kilobytes of assertions were
    // being written into files no linter had ever read. Do not re-add the global ignore --
    // relax a rule here instead.
    // graph-io's object keys are often a file format's own vocabulary -- OBO tags (is_a,
    // holds_over_chain), CX properties (applies_to, properties_of), XGMML att names -- and Prettier
    // removes the quotes that used to keep them out of this rule. Names graph-io declares itself
    // are still checked.
    // tools/pipeline-health reads GitHub's REST and GraphQL payloads (created_at, head_sha, workflow_runs)
    // and stores metric ids that the page, ci-budgets.json and DynamoDB rows already use
    // (credential_error_ms, month_to_date), so its property names are those formats' vocabulary too.
    {
        files: ["graph-io/**/*.ts", "tools/pipeline-health/**/*.ts"],
        rules: {
            camelcase: ["error", { properties: "never" }],
        },
    },
    // graph-io's sources and tests are plain ASCII (graph-io/CLAUDE.md). A raw non-ASCII
    // character in a literal can be changed silently by an editor -- a stripped BOM turns the
    // BOM test into a no-BOM test with no visible diff -- so literals spell it as a \uXXXX escape.
    {
        files: ["graph-io/src/**/*.ts", "graph-io/test/**/*.ts"],
        rules: {
            "no-restricted-syntax": [
                "error",
                {
                    selector: String.raw`Literal[raw=/[^\x00-\x7F]/], TemplateElement[value.raw=/[^\x00-\x7F]/]`,
                    message: String.raw`Write non-ASCII characters as \uXXXX escapes (graph-io/CLAUDE.md: plain ASCII).`,
                },
            ],
        },
    },
    {
        files: ["**/*.stories.ts", "**/*.stories.tsx", "**/stories/**/*.ts"],
        rules: {
            // A story's exported const name is a USER-FACING IDENTIFIER, not an internal one:
            // Storybook derives both the displayed story name and the story id from it, so
            // `CsvAdjacencyList` becomes the id `data--csv-adjacency-list`. Renaming an export to
            // satisfy a naming rule renames the story and changes its id, which orphans its
            // visual-regression baseline. Story exports follow Storybook's convention instead.
            camelcase: "off",
            "jsdoc/require-jsdoc": "off",
            "jsdoc/require-description": "off",
            "jsdoc/require-param": "off",
            "jsdoc/require-param-description": "off",
            "jsdoc/require-returns": "off",
            "jsdoc/require-returns-description": "off",
            "jsdoc/check-param-names": "off",
            "jsdoc/check-tag-names": "off",
            "jsdoc/tag-lines": "off",
        },
    },

    // ============================================
    // STORIES WITH NO TSCONFIG: SYNTACTIC RULES ONLY
    // ============================================
    // The root TypeScript block turns on `projectService`, which needs every file it lints to
    // belong to a tsconfig. The stories of algorithms, layout, graphty and compact-mantine are
    // excluded from their package tsconfigs, so a type-aware pass reports "was not found by the
    // project service" on every one of them and nothing else. Turning the service off here keeps
    // the syntactic rules over those files, and nothing more: they are not type-checked at all.
    //
    // graphty-element's stories ARE in its tsconfig, so `tsc --noEmit` type-checks them and the
    // type-aware rules apply. graphty-element/eslint.config.js drops this block by its name.
    // A package that adds its stories to its tsconfig should drop it the same way.
    {
        name: "stories/no-type-information",
        // compact-mantine's stories/ also holds a worked example a story imports (LabelSettingsPopout.tsx).
        files: ["**/*.stories.ts", "**/*.stories.tsx", "**/stories/**/*.ts", "compact-mantine/stories/**/*.tsx"],
        languageOptions: {
            parserOptions: {
                projectService: false,
                project: false,
            },
        },
        rules: { ...tseslint.configs.disableTypeChecked.rules, ...sonarWayTypedOff },
    },

    // ============================================
    // compact-mantine/tests: SYNTACTIC RULES ONLY, AND WHY
    // ============================================
    // compact-mantine/tsconfig.json includes only src/, so none of the 96 files under
    // compact-mantine/tests/ belongs to a TypeScript project. A type-aware pass reports
    // "was not found by the project service" on every one of them and nothing else, which is
    // how the package ended up linting src/ alone. Turning the service off here buys the
    // syntactic rules -- unused variables, duplicate imports, import order, the a11y rules --
    // over files no linter had read.
    //
    // What this does NOT buy is a typecheck, and those files have never had one: a probe with
    // src/ and tests/ in one project on 2026-09-22 reported 22 errors, including a mock whose
    // handler signature no longer matches ActivationHandler and an "@ts-expect-error" that no
    // longer suppresses anything. Giving tests/ a tsconfig of its own and clearing those 22 is
    // the fix; this block is the interim, and it is not a license to write untyped tests.
    {
        files: ["compact-mantine/tests/**/*.ts", "compact-mantine/tests/**/*.tsx"],
        languageOptions: {
            parserOptions: {
                projectService: false,
                project: false,
            },
        },
        rules: {
            ...tseslint.configs.disableTypeChecked.rules,
            ...sonarWayTypedOff,
        },
    },

    // ============================================
    // CONFIGS, SCRIPTS AND BENCHMARKS: NODE, SYNTACTIC RULES ONLY
    // ============================================
    // These run in CI or decide what CI runs (a package's vitest.config.ts chooses which tests
    // exist at all), so they are linted. They run in Node, not a browser, and most belong to no
    // tsconfig -- a type-aware pass would report "was not found by the project service" on each
    // one and nothing else. They get eslint:recommended and the syntactic TypeScript rules
    // instead. The algorithms benchmarks are still type-checked, by tsc through
    // algorithms/tsconfig.typecheck.json, which the package's lint script runs.
    //
    // no-console is off because printing is what a script or a benchmark is for, and the JSDoc
    // rules are off because they exist for public API documentation and these files export
    // nothing a consumer imports.
    {
        files: [
            "**/*.config.{js,mjs,cjs,ts,mts}",
            "**/vite-plugin-*.js",
            "**/scripts/**/*.{js,mjs,cjs,ts}",
            "**/benchmarks/**/*.{js,mjs,cjs,ts}",
            // the programs' oracle drawings are made by these Node scripts (graph-io/test/fidelity/TOOLS.md)
            "graph-io/test/fidelity/oracles/tools/**/*.{js,mjs}",
            // and the specimen sheets are built inside those programs by these (generators/specimens/)
            "graph-io/test/fidelity/generators/specimens/**/*.{js,mjs}",
        ],
        languageOptions: {
            parserOptions: {
                projectService: false,
                project: false,
            },
            globals: {
                ...globals.node,
            },
        },
        // A .js script's JSDoc types are its type annotations (several are checked with checkJs),
        // so they are allowed here and parsed as TypeScript types, which is what tsc reads them as.
        settings: {
            jsdoc: {
                mode: "typescript",
            },
        },
        rules: {
            ...tseslint.configs.disableTypeChecked.rules,
            ...sonarWayTypedOff,
            "@typescript-eslint/explicit-function-return-type": "off",
            "jsdoc/no-types": "off",
            // The JSDoc type parser rejects `readonly T[]`, which tsc accepts and these scripts use.
            "jsdoc/valid-types": "off",
            // knip reads `@public <reason>` as "exported on purpose"; the reason is the point.
            "jsdoc/empty-tags": "off",
            "no-console": "off",
            "jsdoc/require-jsdoc": "off",
            "jsdoc/require-description": "off",
            "jsdoc/require-param": "off",
            "jsdoc/require-param-description": "off",
            "jsdoc/require-returns": "off",
            "jsdoc/require-returns-description": "off",
            "jsdoc/check-param-names": "off",
            "jsdoc/tag-lines": "off",
        },
    },

    // ============================================
    // TESTS OUTSIDE THE PACKAGE TSCONFIG
    // ============================================
    // algorithms, layout and remote-logger build with `tsc` over tsconfig.json, so their test/
    // directories cannot join that project without being emitted into dist/. Each package has a
    // tsconfig.eslint.json that adds test/ to src/, and these files are linted against it. The
    // project service only discovers files through a tsconfig.json, which is why the project is
    // named explicitly here.
    ...["algorithms", "layout", "remote-logger"].map((pkg) => ({
        files: [`${pkg}/test/**/*.ts`],
        languageOptions: {
            parserOptions: {
                projectService: false,
                project: `./${pkg}/tsconfig.eslint.json`,
                tsconfigRootDir: import.meta.dirname,
            },
        },
    })),
    // layout's tests use `assert`, never `expect` (CLAUDE.md, "Testing"). The typed rule is used so
    // this does not replace the plain no-restricted-imports patterns (zod, Babylon.js) set above.
    {
        files: ["layout/test/**/*.ts"],
        rules: {
            "@typescript-eslint/no-restricted-imports": [
                "error",
                {
                    paths: [
                        {
                            name: "vitest",
                            importNames: ["expect"],
                            message: "layout tests use assert from vitest, not expect.",
                        },
                    ],
                },
            ],
        },
    },
    // tools/pipeline-health's page tests are type-checked with the page (web/tsconfig.json, DOM lib),
    // not with the package's Node project, which excludes them.
    {
        files: ["tools/pipeline-health/test/web/**/*.ts"],
        languageOptions: {
            parserOptions: {
                projectService: false,
                project: "./tools/pipeline-health/web/tsconfig.json",
                tsconfigRootDir: import.meta.dirname,
            },
        },
    },

    // ============================================
    // RELAXED RULES FOR JAVASCRIPT FILES
    // ============================================
    {
        files: ["**/*.js", "**/*.mjs", "**/*.cjs"],
        rules: {
            "@typescript-eslint/explicit-function-return-type": "off",
        },
    },

    // ============================================
    // REPO TOOLING RUNS IN NODE, NOT IN A BROWSER
    // ============================================
    // tools/ holds scripts the package scripts invoke with `node` (docs:content, docs:api). They
    // are reached by a run started from the repo root and by no package lint gate, and the base
    // config declares browser globals only, so `console` and `process` read as undeclared and
    // `no-undef` fires on every line that uses them. Declaring the environment they actually run
    // in is the fix; switching `no-undef` off would stop it catching a real typo here.
    {
        files: ["tools/**/*.js", "tools/**/*.mjs", "tools/**/*.cjs"],
        languageOptions: {
            globals: {
                ...globals.node,
            },
        },
    },

    // ============================================
    // VISUAL-REVIEW: NODE TOOL, BROWSER PAGE
    // ============================================
    // visual-review is plain .mjs with no build. Its CLI, library, capture and tests run in Node;
    // only trusted/page/ runs in the owner's browser. The base config declares browser globals
    // alone, so the Node files need Node's declared. With no TypeScript source, a JSDoc type is
    // the only type annotation these files have, so it is allowed and read as a TypeScript type.
    {
        files: ["visual-review/**/*.{js,mjs}"],
        settings: {
            jsdoc: {
                mode: "typescript",
            },
        },
        rules: {
            "jsdoc/no-types": "off",
        },
    },
    {
        files: [
            "visual-review/trusted/lib/**/*.mjs",
            "visual-review/trusted/cli.mjs",
            "visual-review/trusted/gate.mjs",
            "visual-review/capture/**/*.mjs",
            "visual-review/test/**/*.mjs",
        ],
        languageOptions: {
            globals: {
                ...globals.node,
            },
        },
    },
    {
        files: ["visual-review/trusted/page/**/*.js"],
        languageOptions: {
            globals: {
                ...globals.browser,
            },
        },
    },

    // ============================================
    // GITHERD: NODE TOOL
    // ============================================
    // githerd is plain .mjs with no build, all of it run in Node. As in visual-review, a JSDoc
    // type is the only type annotation these files have, so it is allowed and read as TypeScript.
    {
        files: ["githerd/**/*.mjs"],
        settings: {
            jsdoc: {
                mode: "typescript",
            },
        },
        rules: {
            "jsdoc/no-types": "off",
        },
        languageOptions: {
            globals: {
                ...globals.node,
            },
        },
    },
);
