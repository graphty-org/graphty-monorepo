import { MantineProvider } from "@mantine/core";
import { screen } from "@testing-library/react";
import { useRef } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";

import { Popout, PopoutManager } from "../../src/components/popout";
import { compactTheme } from "../../src/theme";

/**
 * A row 400 px down a sidebar, holding a pop-out that is open from its first render and lines up
 * with the row: the row's ref is attached only after the pop-out's own layout effect ran.
 * @returns the row
 */
function RowOpenOnMount(): React.JSX.Element {
    const row = useRef<HTMLDivElement>(null);
    return (
        <div ref={row} data-testid="row" style={{ marginTop: 400, height: 24 }}>
            <Popout opened onOpenChange={() => {}}>
                <Popout.Panel width={160} anchorY={row} header={{ variant: "title", title: "Beside the row" }}>
                    <Popout.Content>
                        <div style={{ height: 60 }} />
                    </Popout.Content>
                </Popout.Panel>
            </Popout>
        </div>
    );
}

describe("a pop-out lined up with a row it is drawn inside", () => {
    it("is never placed anywhere but beside the row, from the first time it is shown", async () => {
        // Every top the panel is given while it can be seen, from its first commit on (#11423: it
        // was placed against the sidebar's top first, 380 px above its row, for a frame).
        const tops: number[] = [];
        const seen = (): void => {
            const panel = document.querySelector<HTMLElement>("[data-popout-id]");
            if (panel !== null && getComputedStyle(panel).visibility !== "hidden") {
                tops.push(panel.getBoundingClientRect().top);
            }
        };
        const observer = new MutationObserver(seen);
        observer.observe(document.body, { subtree: true, childList: true, attributes: true });
        // Rendered as a page renders, not inside act(): act runs the passive effects in the same
        // task, so a wrong first place would be overwritten before anything could see it.
        const actFlag = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
        const wasAct = actFlag.IS_REACT_ACT_ENVIRONMENT;
        actFlag.IS_REACT_ACT_ENVIRONMENT = false;
        const host = document.body.appendChild(document.createElement("div"));
        const root = createRoot(host);
        const page = (row: boolean): React.JSX.Element => (
            <MantineProvider theme={compactTheme}>
                <PopoutManager>
                    <Popout.Anchor>
                        <div style={{ position: "fixed", left: 0, top: 0, width: 200, height: 800 }}>
                            <span data-testid="ready" />
                            {row ? <RowOpenOnMount /> : null}
                        </div>
                    </Popout.Anchor>
                </PopoutManager>
            </MantineProvider>
        );
        // The sidebar is up first, as in an app where a row is added later (a "+" adding a line).
        root.render(page(false));
        await screen.findByTestId("ready");
        root.render(page(true));
        seen();
        await screen.findByRole("dialog", { name: "Beside the row" });
        seen();
        observer.disconnect();
        const rowTop = screen.getByTestId("row").getBoundingClientRect().top;
        expect(tops.length).toBeGreaterThan(0);
        for (const top of tops) {
            expect(top).toBe(rowTop);
        }
        root.unmount();
        host.remove();
        actFlag.IS_REACT_ACT_ENVIRONMENT = wasAct;
    });
});
