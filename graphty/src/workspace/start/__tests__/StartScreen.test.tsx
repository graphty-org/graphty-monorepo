/**
 * The start page, Settings and the usage data question, without the element (its tag stays an
 * empty box): what the page says, the card's answers and the chip that follows them, Settings
 * and its sections, and the ways in, for a first visit and a returning reader. `StartScreen.real-element.test.tsx` opens the samples.
 */
import { afterEach, assert, beforeEach, describe, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { PROGRAM_SAMPLES } from "../../../data/sampleManifest";
import { count, resetAnalyticsForTests, setPostHogClientForTests, SURVEYS_KEY } from "../../../lib/analytics";
import { withFeatures, withPostHogSite } from "../../../test/features";
import { sampleTile } from "../../../test/samples-dialog";
import { act, render, screen, waitFor, within } from "../../../test/test-utils";
import { USE_CASE_SURVEY } from "../../privacy/__tests__/surveyFixtures";
import { ANONYMOUS_COUNTS, forgetUsageAnswer, setUsageSenderForTests } from "../../privacy/usageData";
import { clearRecent, rememberRecent } from "../../project/recent";
import { SINGLE_KEY_SHORTCUTS } from "../../settings/preferences";
import { createWorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";

/** Where Sentry would start and stop: the usage data card's Share and No call these instead. */
const initSentry = vi.fn();
const stopSentry = vi.fn();
setUsageSenderForTests({ start: initSentry, stop: stopSentry });

const OWNER_WORDS =
    "We will never see the data you analyze, but we would like to collect information about how you use the app so that we can improve the user experience. This data will only ever be used by the author of the application and his Claude Code sessions.";

/**
 * Opens a project, hovers the privacy chip in its status bar and reads the chip's tooltip.
 * @returns the tooltip's words.
 */
async function chipTooltip(): Promise<string> {
    renderStart({ project: { name: "Les Miserables", id: 1 } });
    await userEvent.hover(page.getByRole("button", { name: "Local only", exact: true }));
    return (await screen.findByRole("tooltip", undefined)).textContent;
}

/**
 * Renders the workspace with no project open.
 * @returns the store.
 */
function renderStart(initial?: Parameters<typeof createWorkspaceStore>[0]) {
    const store = createWorkspaceStore(initial);
    render(<Workspace store={store} />);
    return store;
}

beforeEach(async () => {
    await clearRecent();
    forgetUsageAnswer();
    localStorage.removeItem(SINGLE_KEY_SHORTCUTS.key);
    localStorage.removeItem(SURVEYS_KEY);
    initSentry.mockClear();
    stopSentry.mockClear();
});
afterEach(() => {
    forgetUsageAnswer();
    localStorage.removeItem(SINGLE_KEY_SHORTCUTS.key);
    localStorage.removeItem(SURVEYS_KEY);
    vi.unstubAllGlobals();
});

describe("the start screen", () => {
    it("offers the first visit's ways in and the sample library, the four samples first", async () => {
        renderStart();

        assert.isNotNull(screen.getByRole("img", { name: "graphty" }));
        assert.equal(
            screen.getByRole("heading", { level: 1 }).textContent,
            "Analyze any network.Free and open source.",
        );
        assert.isNotNull(screen.getByRole("button", { name: /^Open a file/ }));
        assert.isNotNull(screen.getByRole("button", { name: "Samples" }));
        assert.isNotNull(screen.getByRole("button", { name: "New project" }));
        assert.isNotNull(screen.getByRole("link", { name: "MIT licensed on GitHub" }));
        assert.isNotNull(screen.getByRole("link", { name: "Put it on your own site" }));
        assert.isNotNull(screen.getByRole("toolbar", { name: "Analyze the graph" }));
        const samples = within(screen.getByRole("region", { name: "Sample library" })).getAllByRole("button", {
            name: /^Open the .+ sample: /,
        });
        const names = samples.map((button) => (button.getAttribute("aria-label") ?? "").split(": ")[0]);
        assert.deepEqual(names.slice(0, 4), [
            "Open the Les Miserables sample",
            "Open the Zachary's karate club sample",
            "Open the College football sample",
            "Open the Florentine families sample",
        ]);
        // Then the four timed samples, then graph-samples' other datasets, the large ones too, without a
        // second copy of the four, and without the three past graphty-element's ceilings (road-ny,
        // com-dblp, ogbn-arxiv).
        assert.deepEqual(names.slice(4, 8), [
            "Open the Campus contacts sample",
            "Open the Graph researchers sample",
            "Open the Marvel films sample",
            "Open the Paper citations sample",
        ]);
        // and last, one sample file from each other program, in its own section
        assert.lengthOf(names, 24 + PROGRAM_SAMPLES.length);
        assert.include(names, "Open the Venice public transport sample");
        assert.include(names, "Open the Doubtful Sound dolphins sample");
        assert.equal(new Set(names).size, names.length, "no sample twice");
        // Each shows the picture graph-samples publishes of its graph, the large ones and every
        // generator too, and the picture loads: no tile shows the plain stand-in.
        const pictures = samples.map((button) => button.querySelector<HTMLImageElement>("img.ws-land-sample-pic"));
        for (const [i, picture] of pictures.entries()) {
            assert.match(
                picture?.src ?? "",
                /\/(data\/graph-samples\/v1|samples|samples\/programs)\/[a-z0-9-]+\.webp$/,
                names[i] ?? "",
            );
        }
        const generators = within(screen.getByRole("region", { name: "Sample library" })).getAllByRole("button", {
            name: /^Generate a graph: /,
        });
        assert.isAbove(generators.length, 50);
        for (const button of generators) {
            const picture = button.querySelector<HTMLImageElement>("img.ws-land-sample-pic");
            assert.match(picture?.src ?? "", /\/data\/graph-samples\/v1\/generator-[a-z0-9-]+\.webp$/);
        }
        assert.isNull(document.querySelector(".ws-land-sample-none"), "no stand-in picture");
        // A small dataset's, a large dataset's and a generator's picture each load.
        const loaded = [
            pictures[0],
            pictures.at(-1),
            generators[0]?.querySelector<HTMLImageElement>("img.ws-land-sample-pic"),
        ];
        for (const picture of loaded) {
            assert.isNotNull(picture);
            assert.isDefined(picture);
            picture.loading = "eager";
            await picture.decode();
            assert.equal(picture.naturalWidth, 480, picture.src);
        }
    });

    it("narrows the sample library to what the search box names", async () => {
        renderStart();
        const library = screen.getByRole("region", { name: "Sample library" });

        await userEvent.type(
            page.elementLocator(library).getByRole("searchbox", { name: "Search samples", exact: true }),
            "dolphin",
        );

        const names = within(library)
            .getAllByRole("button", { name: /^Open the .+ sample: / })
            .map((button) => (button.getAttribute("aria-label") ?? "").split(": ")[0]);
        assert.deepEqual(names, ["Open the Doubtful Sound dolphins sample"]);
    });

    it("narrows the sample library to one field, and tags each tile with its field", async () => {
        renderStart();
        const library = screen.getByRole("region", { name: "Sample library" });

        await userEvent.click(page.elementLocator(library).getByRole("textbox", { name: "Field", exact: true }));
        await userEvent.click(page.getByRole("option", { name: "Sports", exact: true }));

        const tiles = within(library).getAllByRole("button", { name: /^Open the .+ sample: / });
        assert.deepEqual(
            tiles.map((button) => (button.getAttribute("aria-label") ?? "").split(": ")[0]),
            ["Open the College football sample"],
        );
        assert.isNotNull(within(tiles[0]).getByText("Sports"));
        assert.isNotNull(within(tiles[0]).getByText("Conferences fall out of who played whom"));
        await userEvent.click(page.elementLocator(library).getByRole("textbox", { name: "Field", exact: true }));
        await userEvent.click(page.getByRole("option", { name: "Any", exact: true }));
        assert.lengthOf(
            within(library).getAllByRole("button", { name: /^Open the .+ sample: / }),
            24 + PROGRAM_SAMPLES.length,
        );
    });

    it("asks about usage data in the owner's words, pinned over the page, with What is collected behind a disclosure", async () => {
        renderStart();

        const card = screen.getByRole("complementary", { name: "Usage data" });
        // Pinned to the window, not a card at the foot of the start page.
        assert.isNull(card.closest(".ws-land"));
        assert.equal(getComputedStyle(card).position, "fixed");
        assert.isTrue(card.checkVisibility());
        assert.isNotNull(within(card).getByText("Nothing is collected until you answer."));
        // The privacy page is linked only where the page sends PostHog: no PostHog ids here.
        assert.isNull(screen.queryByRole("link", { name: "Privacy" }));
        assert.isNotNull(within(card).getByText("Your data is yours, but please help us."));
        assert.isNotNull(within(card).getByText(OWNER_WORDS));
        const collected = within(card).getByText("No file contents ever leave your computer.");
        assert.isFalse(collected.checkVisibility());
        await userEvent.click(page.elementLocator(card).getByText("What is collected", { exact: true }));
        assert.isTrue(collected.checkVisibility());
        assert.isNotNull(within(card).getByText("A feedback widget."));
        assert.isNull(within(card).queryByText(/PostHog/));
        assert.equal(initSentry.mock.calls.length, 0);
    });

    it("says nothing is sent in the privacy chip's tooltip", async () => {
        assert.equal(await chipTooltip(), "Nothing is sent. Opens Settings > Privacy");
    });

    it("turns usage data on with Share usage data, and says so", async () => {
        renderStart();

        await userEvent.click(page.getByRole("button", { name: "Share usage data", exact: true }));

        assert.isNull(screen.queryByRole("complementary", { name: "Usage data" }));
        assert.isNotNull(
            screen.getByText(/Thank you\. Usage data is on, with content masked\./, { selector: ".ws-start-answer" }),
        );
        assert.equal(initSentry.mock.calls.length, 1);
    });

    it("keeps usage data off with No thanks, and the answer line opens Settings > Privacy", async () => {
        renderStart();

        await userEvent.click(page.getByRole("button", { name: "No thanks", exact: true }));
        assert.isNotNull(screen.getByText(/Usage data stays off\./, { selector: ".ws-start-answer" }));
        assert.equal(initSentry.mock.calls.length, 0);

        await userEvent.click(page.getByRole("button", { name: "Change this in Settings > Privacy", exact: true }));
        const dialog = await screen.findByRole("dialog", { name: "Settings" });
        assert.isFalse(within(dialog).getByRole<HTMLInputElement>("switch", { name: "Share usage data" }).checked);
        assert.isNotNull(within(dialog).getByText("Usage data: off. Nothing is sent."));
        assert.isNull(within(dialog).queryByRole("link", { name: "Privacy details" }));
    });

    it("asks a first visit that lands straight in a project, and the answer line closes", async () => {
        renderStart({ project: { name: "Les Miserables", id: 1 } });

        const card = screen.getByRole("complementary", { name: "Usage data" });
        await userEvent.click(page.elementLocator(card).getByRole("button", { name: "No thanks", exact: true }));
        assert.equal(initSentry.mock.calls.length, 0);
        assert.isNull(screen.queryByRole("complementary", { name: "Usage data" }));

        const line = screen.getByText(/Usage data stays off\./, { selector: ".ws-start-answer" });
        const notice = line.closest<HTMLElement>(".ws-usage-notice");
        assert.exists(notice);
        const close = within(notice).getByRole("button", { name: "Close" });
        // The pressed button went with the question; focus waits on the answer line's close.
        assert.equal(document.activeElement, close);
        await userEvent.click(page.elementLocator(notice).getByRole("button", { name: "Close", exact: true }));
        assert.isNull(screen.queryByText(/Usage data stays off/));
    });

    it("does not show the card again once it was answered", async () => {
        const first = render(<Workspace store={createWorkspaceStore()} />);
        await userEvent.click(page.getByRole("button", { name: "No thanks", exact: true }));
        first.unmount();

        renderStart();
        assert.isNull(screen.queryByRole("complementary", { name: "Usage data" }));
        assert.isNull(screen.queryByText(/Usage data stays off/));
    });

    it("opens a sample as a project named after it, before the card is answered", async () => {
        const store = renderStart();

        await userEvent.click(page.getByRole("button", { name: sampleTile("Florentine families"), exact: true }));

        assert.equal(store.get().project?.name, "Florentine families");
        assert.equal(store.get().opening?.name, "Florentine families");
        assert.isNotNull(screen.getByRole("button", { name: "Project: Florentine families" }));
        assert.isNotNull(screen.getByRole("button", { name: "Local only" }));
        // The question stays on the project's page until it is answered.
        assert.isNotNull(screen.getByRole("complementary", { name: "Usage data" }));
    });

    it("opens an empty project for New project", async () => {
        const store = renderStart();

        await userEvent.click(page.getByRole("button", { name: "New project", exact: true }));

        assert.equal(store.get().project?.name, "Untitled");
        assert.equal(store.get().page, "panels");
    });

    it("scrolls to the samples for Samples", async () => {
        renderStart();
        const samples = screen.getByRole("region", { name: "Sample library" });
        let scrolled = false;
        samples.scrollIntoView = () => {
            scrolled = true;
        };

        await userEvent.click(page.getByRole("button", { name: "Samples", exact: true }));

        assert.isTrue(scrolled);
    });

    it("pops up the kinds of network, opening no project", async () => {
        const store = renderStart();

        await userEvent.click(page.getByRole("button", { name: "Open network data", exact: true }));

        await screen.findByRole("button", { name: /^Neo4j/ });
        const chooser = screen.getByRole("dialog", { name: "Open network data" });
        assert.isNotNull(within(chooser).getByRole("button", { name: /^Load from URL/ }));
        assert.isNull(within(chooser).queryByRole("textbox", { name: /Web address/ }));
        assert.isNull(store.get().project);
    });

    it("draws Open network data beside Samples and New project", () => {
        renderStart();
        assert.isNotNull(screen.getByRole("button", { name: "Open network data" }));
        assert.isNotNull(screen.getByRole("button", { name: "Samples" }));
        assert.isNotNull(screen.getByRole("button", { name: "New project" }));
    });

    it("opens a dropped file as a project named after it", async () => {
        const store = renderStart();
        const transfer = new DataTransfer();
        transfer.items.add(new File(["graph [ ]"], "my network.gml"));

        const screenRoot = document.querySelector(".ws-land");
        assert.isNotNull(screenRoot);
        // A file dragged in from the desktop: userEvent drags only elements of the page, so the
        // browser's own drag events for an outside file are dispatched as the browser sends them
        screenRoot?.dispatchEvent(new DragEvent("dragenter", { bubbles: true, dataTransfer: transfer }));
        screenRoot?.dispatchEvent(new DragEvent("dragover", { bubbles: true, dataTransfer: transfer }));
        assert.isNotNull(await screen.findByText("Drop to open"));
        screenRoot?.dispatchEvent(new DragEvent("drop", { bubbles: true, dataTransfer: transfer }));

        // graphty-element is asked first whether it is a model, which reads the file's first bytes.
        await waitFor(() => {
            assert.equal(store.get().project?.name, "my network");
        });
    });

    it("welcomes a returning reader with Resume and the next three recent projects", async () => {
        await rememberRecent({ id: "a", name: "Trade routes", nodes: 40, at: 1 });
        await rememberRecent({ id: "b", name: "Karate split", nodes: 34, at: 2 });
        await rememberRecent({ id: "c", name: "Florentine marriages", nodes: 15, at: 3 });
        await rememberRecent({ id: "d", name: "Key players", nodes: 77, at: 4 });
        await rememberRecent({ id: "e", name: "Oldest", nodes: 5, at: 0 });
        renderStart();

        assert.equal(screen.getByRole("heading", { level: 1 }).textContent, "Welcome back.");
        assert.isNotNull(screen.getByRole("button", { name: /^Resume Key players/ }));
        assert.deepEqual(
            ["Florentine marriages", "Karate split", "Trade routes", "Oldest"].map(
                (name) => screen.queryByRole("button", { name: `Open ${name}` }) !== null,
            ),
            [true, true, true, false],
        );
        assert.isNotNull(screen.getByRole("button", { name: /^Open a file/ }));
        assert.isNotNull(screen.getByRole("button", { name: "New project" }));
        assert.isNotNull(screen.getByRole("button", { name: "Open network data" }));
    });
});

describe("the start screen on a site with no PostHog ids", () => {
    withFeatures([]);

    it("says nothing is sent, as it is, and links no privacy page", async () => {
        renderStart();

        const card = screen.getByRole("complementary", { name: "Usage data" });
        assert.isNotNull(within(card).getByText("Nothing is collected until you answer."));
        assert.isNull(screen.queryByRole("link", { name: "Privacy" }));
        await userEvent.click(page.elementLocator(card).getByText("What is collected", { exact: true }));
        assert.isNull(within(card).queryByText(/PostHog/));
    });

    it("says nothing is sent in the privacy chip's tooltip", async () => {
        assert.equal(await chipTooltip(), "Nothing is sent. Opens Settings > Privacy");
    });
});

describe("the start screen on a site that sends PostHog", () => {
    withFeatures([]);
    withPostHogSite();

    it("says anonymous counts are sent, links the privacy page, and stacks the card in its corner", async () => {
        renderStart();

        const card = screen.getByRole("complementary", { name: "Usage data" });
        const corner = card.parentElement;
        assert.exists(corner);
        assert.equal(getComputedStyle(corner).position, "fixed");
        assert.isNotNull(within(card).getByText(/^Until you share, anonymous counts are sent/));
        assert.equal(screen.getByRole("link", { name: "Privacy" }).getAttribute("href"), "/privacy.html");
        await userEvent.click(page.elementLocator(card).getByText("What is collected", { exact: true }));
        assert.isNotNull(within(card).getByText("PostHog keeps a random id in this browser while sharing is on."));
        assert.isNull(within(card).queryByText("A feedback widget."));

        await userEvent.click(page.elementLocator(card).getByRole("button", { name: "No thanks", exact: true }));
        assert.isNotNull(
            screen.getByText(/Usage data stays off\. Anonymous counts are still sent\./, {
                selector: ".ws-start-answer",
            }),
        );
        await userEvent.click(page.getByRole("button", { name: "Change this in Settings > Privacy", exact: true }));
        const dialog = await screen.findByRole("dialog", { name: "Settings" });
        assert.isNotNull(
            within(dialog).getByText(`Usage data: off. Anonymous counts are still sent: ${ANONYMOUS_COUNTS}.`),
        );
        assert.isNotNull(within(dialog).getByRole("link", { name: "Privacy details" }));
    });

    it("says anonymous counts are sent in the privacy chip's tooltip", async () => {
        assert.equal(
            await chipTooltip(),
            "Your files stay on this computer. Anonymous counts are sent. Opens Settings > Privacy",
        );
    });

    it("stacks a survey that comes up beside the answer line, hiding neither, and keeps focus", async () => {
        let undoPostHog: () => void = () => undefined;
        setUsageSenderForTests({
            start: () => {
                undoPostHog = setPostHogClientForTests({
                    getActiveMatchingSurveys: (callback) => {
                        callback([USE_CASE_SURVEY]);
                    },
                });
            },
            stop: () => {
                undoPostHog();
            },
        });
        try {
            renderStart({ project: { name: "Les Miserables", id: 1 } });
            const card = screen.getByRole("complementary", { name: "Usage data" });
            await userEvent.click(
                page.elementLocator(card).getByRole("button", { name: "Share usage data", exact: true }),
            );
            const close = screen.getByRole("button", { name: "Close" });
            assert.equal(document.activeElement, close);

            act(() => {
                count("algorithm_run", { algorithm: "degree", outcome: "succeeded" });
            });

            const survey = screen.getByRole("complementary", { name: "Survey" });
            const line = screen.getByText(/Usage data is on/, { selector: ".ws-start-answer" });
            assert.isTrue(line.checkVisibility(), "the answer line is still shown");
            assert.equal(document.activeElement, close, "focus stays on the answer line's close");
            // Stacked in one corner: the line sits above the survey, never under it.
            const lineBox = line.getBoundingClientRect();
            const surveyBox = survey.getBoundingClientRect();
            assert.isAtMost(lineBox.bottom, surveyBox.top);
        } finally {
            undoPostHog();
            resetAnalyticsForTests();
            setUsageSenderForTests({ start: initSentry, stop: stopSentry });
        }
    });
});

describe("Settings", () => {
    it("opens on General from the gear and from Mod+,", async () => {
        const store = renderStart();

        await userEvent.click(page.getByRole("button", { name: "Settings...", exact: true }));
        let dialog = await screen.findByRole("dialog", { name: "Settings" });
        assert.isNotNull(within(dialog).getByRole("radiogroup", { name: "Theme" }));
        assert.isNotNull(within(dialog).getByRole("radiogroup", { name: "Number format" }));
        await userEvent.click(page.elementLocator(dialog).getByRole("button", { name: "Done", exact: true }));
        assert.isNull(store.get().dialog);

        await userEvent.keyboard("{Control>},{/Control}");
        dialog = await screen.findByRole("dialog", { name: "Settings" });
        assert.isNotNull(within(dialog).getByRole("heading", { name: "General" }));
    });

    it("turns usage data on and off from Privacy", async () => {
        renderStart({ dialog: "settings:privacy" });

        const dialog = await screen.findByRole("dialog", { name: "Settings" });
        assert.isNotNull(within(dialog).getByText(new RegExp(OWNER_WORDS.slice(0, 40))));

        await userEvent.click(
            page.elementLocator(dialog).getByRole("switch", { name: "Share usage data", exact: true }),
        );
        assert.equal(initSentry.mock.calls.length, 1);
        assert.isNotNull(
            within(dialog).getByText("Usage data: sent with content masked, only while Share usage data is on."),
        );

        await userEvent.click(
            page.elementLocator(dialog).getByRole("switch", { name: "Share usage data", exact: true }),
        );
        assert.equal(stopSentry.mock.calls.length, 1);
    });

    it("switches single-key shortcuts off and keeps the choice for the next launch", async () => {
        const store = createWorkspaceStore({ dialog: "settings:accessibility" });
        const first = render(<Workspace store={store} />);
        const dialog = await screen.findByRole("dialog", { name: "Settings" });

        await userEvent.click(page.elementLocator(dialog).getByRole("switch", { name: /^Single-key shortcuts/ }));
        assert.isFalse(store.get().singleKeyShortcuts);
        first.unmount();

        const next = createWorkspaceStore();
        render(<Workspace store={next} />);
        assert.isFalse(next.get().singleKeyShortcuts);
    });

    it("moves between its sections from the section list", async () => {
        const store = createWorkspaceStore({ dialog: "settings" });
        render(<Workspace store={store} />);
        const dialog = await screen.findByRole("dialog", { name: "Settings" });

        await userEvent.click(page.elementLocator(dialog).getByText("Accessibility and input", { exact: true }));
        assert.equal(store.get().dialog, "settings:accessibility");
        assert.isNotNull(within(dialog).getByRole("switch", { name: /^Single-key shortcuts/ }));
    });
});
