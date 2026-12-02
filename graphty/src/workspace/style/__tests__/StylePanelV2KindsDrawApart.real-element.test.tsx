/**
 * Every Kind choice inside a style draws a different picture, on the REAL graphty-element and real clicks (owner,
 * 2026-11-19: "one style with a Kind choice inside -- they better appear differently visually if you are going to
 * keep them. so far, I can't tell the difference visually"). The sweep covers every kind group the panel has
 * (`KIND_GROUPS`), so a new group, or a new kind in one, is held to the same rule: the row starts as its first kind,
 * each other kind is picked from the row's own Kind (or End, or Preset) drop-down, and each picture is compared,
 * pixel by pixel, with the graph drawn without the thing and with the picture of every kind before it. "Apart" means
 * apart enough to see: at least `VISIBLE` pixels, never one stray pixel of antialiasing.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { channelDescriptor } from "@graphty/graphty-element/catalog";
import { assert, describe, it } from "vitest";
import { userEvent } from "vitest/browser";

import { withFeatures } from "../../../test/features";
import { waitFor } from "../../../test/test-utils";
import { KIND_GROUPS, type KindMember, kindStarts, PLAIN_LOOK } from "../v2/kindGroups";
import { showKind } from "./kindTab";
import {
    closeSettings,
    layersNow,
    openGraph,
    openStyle,
    pickKind,
    picture,
    pixelsApart,
    switchView,
} from "./v2Harness";

/**
 * The fewest pixels two pictures differ by for a reader to see the difference: about a 5 by 6 pixel patch, the size of
 * the smallest mark (a word's letter, an arrowhead) a reader picks out in this test's graph.
 */
const VISIBLE = 30;

/**
 * Where a reader rests the pointer to see a node's or an edge's hover-only text: on node a, or mid-way along the line
 * from a to b.
 * @param element - the element.
 * @param side - nodes or edges.
 * @returns the point, in the element's CSS pixels.
 */
function pointOn(element: HTMLElementTagNameMap["graphty-element"], side: "node" | "edge"): { x: number; y: number } {
    const [a, b] = ["a", "b"].map((id) => element.nodeScreenPosition(id));
    assert.isDefined(a);
    assert.isDefined(b);
    return side === "node" ? a : { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

/**
 * The graph's picture with the pointer resting at a point, then the pointer moved off to a corner.
 * @param element - the element.
 * @param at - where the pointer rests.
 * @returns the picture.
 */
async function pictureHovered(
    element: HTMLElementTagNameMap["graphty-element"],
    at: { x: number; y: number },
): Promise<ImageData> {
    await userEvent.hover(element, { position: at });
    const pixels = await picture(element);
    await userEvent.hover(element, { position: { x: 4, y: 4 } });
    return pixels;
}

/** A row's one "..." settings button, whatever its kind. */
const ROW_SETTINGS = /^.+ settings( |$)/;

/**
 * The name a kind is listed by: a text's plain look is listed as "Default" on its Preset line.
 * @param member - the kind.
 * @returns its name.
 */
function listedName(member: KindMember): string {
    return member.look?.id === PLAIN_LOOK ? "Default" : member.plainName;
}

/**
 * Whether an open settings pop-over shows a kind as picked: its Kind, End or Preset drop-down, or its checked tab.
 * @param name - the kind's name.
 * @returns whether it does.
 */
function kindShown(name: string): boolean {
    return [...document.querySelectorAll<HTMLElement>("[data-thing-popover]")].some(
        (pop) =>
            [...pop.querySelectorAll<HTMLInputElement>('input[role="combobox"]')].some((box) => box.value === name) ||
            [...pop.querySelectorAll<HTMLInputElement>('.ws-member input[type="radio"]:checked')].some(
                (radio) => (pop.querySelector(`label[for="${radio.id}"]`)?.textContent ?? radio.value).trim() === name,
            ),
    );
}

describe("Style panel v2: every Kind choice draws apart from its siblings", () => {
    withFeatures(["file-styles", "style-panel-v2"]);

    for (const group of KIND_GROUPS) {
        it(`${group.side} ${group.plainName} (${group.id}): ${group.members.map((each) => each.plainName).join(", ")}`, async () => {
            const { session, element, nodes, edges } = await openGraph();
            const layer = group.side === "node" ? nodes : edges;
            // Nodes drawn at a size a reader looks at (the circle's default spans 160 world units, which frames a
            // one-unit node, and the arrowhead sized from it, at a few pixels).
            await session.layout.set("circular", { options: { scale: 0.2 } });
            if (group.id === "edge.arrow") {
                // A directed edge draws a target arrowhead when no style picks one: "nothing" is no arrow at all.
                await session.styles.update(layer, {
                    set: { ...session.styles.get(layer)?.set, "edge.arrowHead": "none" },
                });
            }
            await session.styles.settled();
            // The 2D view draws every kind (a plate and an Over line are 2D only, and hidden in 3D).
            await switchView("2D");
            const bare = await picture(element);
            // A kind drawn only on hover (a Tooltip) is told from nothing with the pointer resting on its node or edge.
            const hoverOnly = (member: KindMember): boolean => member.head === `${group.side}.tooltip`;
            const bareHovered = group.members.some(hoverOnly)
                ? await pictureHovered(element, pointOn(element, group.side))
                : undefined;
            const tooClose: string[] = [];
            const compare = (kind: string, pixels: ImageData, other: string, otherPixels: ImageData): void => {
                if (pixelsApart(otherPixels, pixels) < VISIBLE) {
                    tooClose.push(`${group.id}: ${kind} vs ${other}`);
                }
            };
            const [first, ...rest] = group.members;
            const start = first.start();
            // A text kind starts with no words, which draws nothing: give it words to draw.
            const words =
                start[first.head] === undefined && channelDescriptor(first.head)?.accepts === "text"
                    ? { [first.head]: "Hi" }
                    : {};
            // What "+" writes beside it: graphty-element's needs and starts, then the kind's own.
            const head = channelDescriptor(first.head);
            const added = Object.fromEntries(
                [...(head?.needs ?? []), ...(head?.startsWith ?? [])].map((each) => [each.channel, each.value]),
            );
            await session.styles.update(layer, {
                set: {
                    ...session.styles.get(layer)?.set,
                    ...start,
                    ...words,
                    ...added,
                    ...first.plusStarts?.(undefined),
                    ...kindStarts(group, first),
                },
            });
            await session.styles.settled();
            const tab = await openStyle(group.side === "node" ? "Key people" : "Links");
            await showKind(group.side);
            const rowNow = async (): Promise<HTMLElement> =>
                waitFor(() => {
                    const rows = tab.querySelectorAll<HTMLElement>(`[data-thing="${group.thing}"]`);
                    assert.lengthOf(rows, 1, `one ${group.plainName} row`);
                    return rows[0];
                });
            const pictures: { readonly kind: string; readonly pixels: ImageData }[] = [
                { kind: first.plainName, pixels: await picture(element) },
            ];
            compare(first.plainName, pictures[0].pixels, "nothing", bare);
            for (const member of rest) {
                const before = layersNow(session);
                await pickKind(await rowNow(), ROW_SETTINGS, listedName(member));
                // The row draws anew for its new kind (its pop-over opening again on it) once the switch is written.
                await waitFor(() => {
                    assert.notStrictEqual(layersNow(session), before, `${member.plainName} is written`);
                });
                await session.styles.settled();
                // A row drawn for the new kind opens its pop-over again on it: close it once it shows the pick.
                await waitFor(() => {
                    assert.isTrue(kindShown(listedName(member)), `the row's settings show ${listedName(member)}`);
                });
                await closeSettings();
                await session.styles.settled();
                const pixels = await picture(element);
                if (hoverOnly(member) && bareHovered !== undefined) {
                    const at = pointOn(element, group.side);
                    compare(member.plainName, await pictureHovered(element, at), "nothing", bareHovered);
                } else {
                    compare(member.plainName, pixels, "nothing", bare);
                }
                for (const before of pictures) {
                    compare(member.plainName, pixels, before.kind, before.pixels);
                }
                pictures.push({ kind: member.plainName, pixels });
            }
            assert.deepEqual(tooClose, [], "kinds that draw too little to see, or too little apart");
        });
    }
});
