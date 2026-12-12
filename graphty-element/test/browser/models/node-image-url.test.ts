/**
 * @file `node.image` named by a web address: gated and fetched as `node.texture`'s is (a host the reader has not
 * allowed waits for the reader), and reported "drawn" once the node draws it.
 */

import { assert, describe, it } from "vitest";

import { PNG_1X1 } from "../../fixtures/models/fixtures";
import { mount, nextModelEvent, stubFetch } from "./helpers";

describe("node.image by URL", () => {
    it("fetches a picture code names and reports it drawn", async () => {
        const picture = "https://pictures.example.com/dot.png";
        const requested = stubFetch(new Map([[picture, PNG_1X1]]));
        const element = await mount();
        await element.graph.addNodes([{ id: "a" }]);
        const drawn = nextModelEvent(element, (change) => change.ref === picture && change.state === "drawn");
        const { id } = await element.session.styles.add({
            name: "pictured",
            target: "node",
            selector: { match: "everything" },
            set: { "node.image": picture },
        });
        const change = await drawn;
        assert.include(requested, picture);
        assert.deepEqual(change.layerIds, [id]);
    });

    it("asks before a picture a file's layer names, and draws it once allowed", async () => {
        const picture = "https://pictures.example.org/dot.png";
        const requested = stubFetch(new Map([[picture, PNG_1X1]]));
        const element = await mount();
        await element.graph.addNodes([{ id: "a" }]);
        const asked = new Promise<string>((resolve) => {
            element.session.on("network:pending", (request) => {
                resolve(request.params.id);
            });
        });
        const drawn = nextModelEvent(element, (change) => change.ref === picture && change.state === "drawn");
        await element.session.styles.applyTemplate({
            version: 1,
            layers: [
                {
                    name: "from a file",
                    target: "node",
                    selector: { match: "everything" },
                    set: { "node.image": picture },
                },
            ],
        });
        const id = await asked;
        const [request] = element.session.network.pending();
        assert.equal(request.params.by, "file");
        assert.notInclude(requested, picture, "nothing is fetched before the answer");
        await element.session.network.allow(id);
        await drawn;
        assert.include(requested, picture);
    });
});
