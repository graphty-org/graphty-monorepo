# CLAUDE.md

This file provides guidance to Claude Code when working with the @graphty/graphty package.

## Project Overview

graphty is a React application that wraps `<graphty-element>` with a full-featured UI for graph visualization. It provides controls for styling, layout configuration, data viewing, and AI-powered graph manipulation.

**Key Technologies:**

- **React 19** with TypeScript
- **Mantine** UI framework
- **graphty-element** Web Component for graph rendering
- **Vite** build tool
- **Storybook** for component development

## Package Structure

```
graphty/
├── src/
│   ├── App.tsx               # Main application component (?demo gallery, else the workspace)
│   ├── main.tsx              # Entry point: loads graphty-element (loadGraphtyElement)
│   ├── elementLoader.ts      # Defines <graphty-element> and switches on its WebGPU peer
│   ├── theme.ts              # Mantine theme configuration
│   ├── workspace/            # The app: Workspace.tsx, frame/, state/, commands/, keys/, settings/, ...
│   ├── components/           # Error boundary, feedback modal, brand logo, demo/ (?demo gallery)
│   ├── lib/                  # Sentry and eruda integration
│   ├── types/                # TypeScript type definitions
│   ├── constants/            # Shared constants
│   ├── data/                 # Sample dataset manifest
│   └── stories/              # Storybook stories
└── index.html
```

`src/workspace/` is the app's default surface: `Workspace.tsx`, `frame/` (the frame around the
canvas and `ElementHost.tsx`, which holds `<graphty-element>`), `state/`, `commands/registry.ts`,
`keys/`, `settings/`, and one directory per feature. Each feature registers its commands in its own
`commands.ts`, which `registrations.ts` collects. `?next` also opens the workspace, for old links.

## Essential Commands

```bash
# Development
npm run dev              # Start Vite dev server (start it through servherd with PORT={{port}})
npm run review           # The app built and compressed, rebuilt on change (servherd); the page the owner opens
npm run storybook        # Start Storybook (servherd, https, PORT/HTTPS_CERT_PATH/HTTPS_KEY_PATH)

# Testing
npm test                 # Run tests in watch mode
npm run test:run         # Run tests once
npm run coverage         # Run with coverage
npm run coverage:preview # Serve coverage report (start it through servherd with PORT={{port}})

# Linting
npm run lint             # ESLint + TypeScript check
npm run lint:fix         # Auto-fix lint issues

# Building
npm run build            # TypeScript + Vite build
npm run build-storybook  # Build Storybook

# Pre-commit
npm run ready:commit     # Build, lint, and test
```

## UI Framework

This project uses **Mantine** for all UI components. When building new UI:

- Use Mantine components (Button, Modal, TextInput, etc.)
- Follow Mantine theming conventions in `src/theme.ts`
- Use Mantine hooks for common patterns

## Mobile Development

When testing from mobile devices:

- **Always include eruda** in the UI for console access
- eruda is already integrated - ensure it remains available

## Component Patterns

### Sidebar Controls

The panels build their controls from `@graphty/compact-mantine` (`CompactColorInput`,
`FieldRow`, `PanelField`, `ResetButton`, `ControlSection` and the rest). Do not copy
one into the app: a control the app needs that compact-mantine lacks, or gets wrong, is fixed there.

### graphty-element Integration

`workspace/frame/ElementHost.tsx` renders `<graphty-element>` and writes its attributes; the graph's
state lives in the element and its session, the workspace keeps only UI state.

Acceleration: the app lists `@graphty/webgpu-graph-algorithms` as a dependency and that is the whole
GPU integration -- graphty-element finds and loads the installed package itself. The element probes,
attaches and recovers; the app writes the reader's `acceleration` policy on the tag
(`ElementHost.tsx`), remembers it under `graphty.acceleration.v1` (`workspace/settings/preferences.ts`,
set in `SettingsDialog.tsx`), and shows `capabilities.acceleration` from the
`graphty-capabilities-change` event (`workspace/frame/useAccelerationStatus.ts`, drawn by
`WebGpuChip.tsx`). Nothing in this app may probe, construct or catch a GPU failure.

### Changing the graph, and undo

Every change to what a project file saves goes through the element's session: `session.*`
verbs, or `tx.*` inside `session.transaction(label, fn)` so that one gesture is one undo step.
The element records each change and owns the history; the app never keeps its own.

- Never change the graph through a renderer-side member of the element (`element.addNodes`,
  `element.layout = ...`, a manager, `element.graph`), even though those also record a step.
  The `graphty/no-element-mutation` lint rule (`eslint-rules/no-element-mutation.js`) reports
  them. It reads `graphty-element/build/doors.json`, which the element's build writes, so build
  graphty-element before linting the app.
- Undo and Redo read the element's history (`session.history`) and call `session.undo()` and
  `session.redo()`.

## Testing

- Tests use **Vitest** with **Playwright** for browser testing
- Component tests are co-located with components in `__tests__/` directories
- Use `assert` instead of `expect` for assertions
- Store temporary files in `./tmp`

### Test projects

- `browser` - Browser-based tests (Playwright)
- `real-element` - `*.real-element.test.tsx`: the app with the real graphty-element, unmocked
- `large-graph` - `LargeGraph.*.real-element.test.tsx` alone, as `real-element` runs the others: each file has its own CI shard, `graphty-large-graph-N`, because it takes up to half the per-file guard on CI; a new file adds a part (`LARGE_GRAPH_PARTS` in tools/ci-test-matrix.mjs)
- `storybook` - every story's play function as a test (its own CI shard, `graphty-storybook`); in CI each story's screenshot is also taken and compared with its baseline inside its test (`VISUAL_REVIEW_STORY_OUT`, `@graphty/visual-review/vitest`): that is the project's screenshot capture
- `eslint-rules` - Node tests of the app's own lint rules (`graphty/eslint-rules/`)

## Storybook

- Requires HTTPS: start it through servherd with protocol "https", env PORT={{port}} and
  HOST=0.0.0.0, and the command
  `env HTTPS_CERT_PATH={{httpsCert}} HTTPS_KEY_PATH={{httpsKey}} npm run storybook`
- Stories are in `src/stories/`
- Visual regression via visual-review (see "Visual review" in the root CLAUDE.md)
- The eruda debug console is off in Storybook; append `&eruda` to a story URL to switch it on
  (it never loads in a visual capture or an automated browser)

## graphty-element Feedback

If you encounter bugs or API difficulties with graphty-element while working on this app:

- Document the issue clearly
- Report it so the graphty-element package can be improved
- The graphty-element API should be intuitive and easy to use

Why the root CLAUDE.md forbids the app to work around graphty-element ("The app MUST NOT work around
graphty-element"): every comment found in the 2026-09-19 audit explaining why the element could not be used was
accurate, well reasoned, and pointed at a real element defect: suggested-style layers that overwrite the whole
graph, a calculated value that throws on an unmeasured node and aborts the repaint loop, `StyleManager.addLayer`
not repainting at all, and an entry point that drags in Babylon.js so a constants import is impossible. The app was
right every time, and every defect survived because being right in the app fixed nothing.

The failure mode this prevents is silent and expensive: a capability lands "in the product"
because the app wires it up, the element ships without it, and every third-party consumer either
reimplements the wiring or never discovers the feature exists. By the time that is noticed, the
wiring is public API in the wrong package and moving it is a breaking change.

The workaround rule closes the same trap from the other side. Without it, the element's defects
become invisible: the app absorbs each one, the element's API never improves because nothing
pushes back on it, and the first third-party consumer meets every unfixed problem at once with no
workarounds available to them and no way to know they are not alone.

## UI Components

- Every input surface follows the owner's input rules: `design/ui/input-rules.md`
- Use the default components. Never write a bespoke control to work around one
- Every Style panel input (panel, pop-overs, link-a-value dialog, Graph settings) follows
  `design/ui/style-panel-v2/design.md`, "Input rules (owner, 2026-11-23)"; the owner updates them over time
- If a shared component is wrong, fix the shared component, so every caller gets the fix
- Example (2026-09-13): the app shell's lock button grew a custom contrast ring because
  Mantine's `light` active state measured 1.21:1 against the panel header where WCAG 1.4.11
  asks 3:1. The ring left one control in the app behaving unlike every other toggle. The fix
  belonged in `compact-mantine`'s ActionIcon theme, and once it was there the local ring was
  deleted
- compact-mantine is locked to Figma (owner, 2026-10-23): never change its look or behavior away from
  Figma, a Figma test's expected value, its token values or `compact-mantine/design/figma-spec.md`
  section 14 without the owner's `Figma-Approved: <reason>` commit trailer. See `compact-mantine/CLAUDE.md`
