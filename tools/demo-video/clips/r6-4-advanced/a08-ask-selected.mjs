// Chapter 11, Ask AI: a second, different ability: ask it to run an algorithm. College football with
// the schools' names on; "Color schools by community" makes the assistant run a community algorithm
// and color the groups. ("Show the path from Navy to Hawaii" answered correctly in words, Navy ->
// TexasChristian -> Hawaii, but drew nothing on the canvas: reported as an app defect.)
import { labelLayer } from "../r2-2-alzheimer/alz.js";
import { aiProvider, awaitAnswer, composer, REST } from "./adv.js";

export default {
    id: "advanced-ask-selected",
    chapter: 11,
    caption: "Ask it to run algorithms for you",
    dataset: "College football",
    async setup(h) {
        await h.app.ready2D();
        await labelLayer(h, "Everything", { column: "label", px: "13" });
        await h.app.settled();
        await aiProvider(h, "OpenAI", "OPENAI_API_KEY");
        await composer(h.page).waitFor();
        await h.app.settled();
        await h.park({ x: 900, y: 760 });
    },
    async run(h) {
        const { page } = h;
        await h.click(composer(page));
        // h.type takes at most 25 characters a call
        await h.type("Color schools ");
        await h.type("by community");
        await h.press("Enter");
        h.mark("sent");
        await awaitAnswer(h);
        h.mark("answered");
        await h.move(REST);
        await h.app.settled();
        h.mark("colored");
    },
    holdMs: 3500,
};
