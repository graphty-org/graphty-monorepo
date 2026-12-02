// Chapter 11, Ask AI: ask for a change in plain words. College football with the schools' names on;
// the real assistant (OpenAI; the key entered in setup, off camera, into the masked field) is asked
// "Make east coast schools red" and colors those schools. The data has no locations, so the model
// picks the schools by name: check every red node in the take is an East Coast school.
import { labelLayer } from "../r2-2-alzheimer/alz.js";
import { aiProvider, awaitAnswer, composer, REST } from "./adv.js";

export default {
    id: "advanced-ask",
    chapter: 11,
    caption: "Ask for changes in plain words",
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
        await h.type("Make east coast ");
        await h.type("schools red");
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
