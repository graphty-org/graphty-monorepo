/**
 * Every Kind choice inside a style draws a different picture, on the REAL graphty-element and real clicks (owner,
 * 2026-11-19: "one style with a Kind choice inside -- they better appear differently visually if you are going to
 * keep them. so far, I can't tell the difference visually"). The sweep covers every kind group the panel has
 * (`KIND_GROUPS`), so a new group, or a new kind in one, is held to the same rule: the row starts as its first kind,
 * each other kind is picked from the row's own Kind (or End, or Preset) drop-down, and each picture is compared,
 * pixel by pixel, with the picture of every kind before it.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { channelDescriptor } from "@graphty/graphty-element/catalog";
import { assert, describe, it } from "vitest";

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
            // The 2D view draws every kind (a plate and an Over line are 2D only, and hidden in 3D).
            await switchView("2D");
            const [first, ...rest] = group.members;
            const start = first.start();
            // A text kind starts with no words, which draws nothing: give it words to draw.
            const words =
                start[first.head] === undefined && channelDescriptor(first.head)?.accepts === "text"
                    ? { [first.head]: "Hi" }
                    : {};
            await session.styles.update(layer, {
                set: { ...session.styles.get(layer)?.set, ...start, ...words, ...kindStarts(group, first) },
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
                for (const before of pictures) {
                    assert.isAbove(
                        pixelsApart(before.pixels, pixels),
                        0,
                        `${group.plainName}: ${member.plainName} draws apart from ${before.kind}`,
                    );
                }
                pictures.push({ kind: member.plainName, pixels });
            }
        });
    }
});
