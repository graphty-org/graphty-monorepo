/**
 * The names the app gives the models and pictures graphty-element holds, and how it reads why one
 * could not be drawn. A real headless session, so the records are the element's own.
 */
import { createGraphSession, type GraphSession, GraphtyError } from "@graphty/graphty-element/session";
import { afterEach, assert, describe, it } from "vitest";

import { failureOf, fileStem, modelName, pictureName } from "../models";

const sessions: GraphSession[] = [];

afterEach(() => {
    for (const session of sessions.splice(0)) {
        session.dispose();
    }
});

/**
 * A headless session.
 * @returns the session.
 */
function newSession(): GraphSession {
    const session = createGraphSession();
    sessions.push(session);
    return session;
}

/** One triangle, as an OBJ file. */
const TRIANGLE_OBJ = "v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n";

/**
 * A one-pixel PNG, drawn by the browser.
 * @returns its bytes.
 */
async function onePixelPng(): Promise<Blob> {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    return new Promise((resolve, reject) => {
        canvas.toBlob((blob) => {
            if (blob === null) {
                reject(new Error("no PNG"));
            } else {
                resolve(blob);
            }
        }, "image/png");
    });
}

describe("fileStem", () => {
    it("keeps the last part of a path or address, without its query, fragment or extension", () => {
        assert.strictEqual(fileStem("models/chair.glb"), "chair");
        assert.strictEqual(fileStem("https://example.com/a/b/lamp.v2.obj?x=1#top"), "lamp.v2");
        assert.strictEqual(fileStem("plain"), "plain");
        assert.strictEqual(fileStem("folder/"), "");
    });
});

describe("modelName", () => {
    it("names a sample by its catalog name", () => {
        const session = newSession();
        const [sample] = session.catalog.models();

        assert.strictEqual(modelName(session, sample.id), sample.plainName);
    });

    it("names an added model by its file, then by the name the reader gave it", async () => {
        const session = newSession();
        const record = await session.assets.add(new File([TRIANGLE_OBJ], "chair.obj"));

        assert.strictEqual(modelName(session, record.id), "chair");
        session.assets.rename(record.id, "Seat");
        assert.strictEqual(modelName(session, record.id), "Seat");
    });

    it("names a model the session does not hold by its address, and an unknown id as a model", () => {
        const session = newSession();

        assert.strictEqual(modelName(session, "https://example.com/files/robot.glb"), "robot");
        assert.strictEqual(modelName(session, "asset:0123456789abcdef"), "Model");
    });
});

describe("pictureName", () => {
    it("names an added picture by its file, and one the session does not hold by its address", async () => {
        const session = newSession();
        const record = await session.assets.add(new File([await onePixelPng()], "photo.png", { type: "image/png" }));

        assert.strictEqual(pictureName(session, record.id), "photo");
        assert.strictEqual(pictureName(session, "https://example.com/img/sky.jpg"), "sky");
        assert.strictEqual(pictureName(session, "asset:0123456789abcdef"), "Picture");
    });
});

describe("failureOf", () => {
    it("keeps a graphty-element error's code and facts, and reads anything else as a parse failure", () => {
        const coded = new GraphtyError({
            code: "E_MODEL_PARSE",
            message: "bad",
            source: "style",
            details: { format: "obj" },
        });

        assert.deepEqual(failureOf(coded), { code: "E_MODEL_PARSE", params: { format: "obj" } });
        assert.deepEqual(failureOf(new Error("boom")), { code: "E_MODEL_PARSE", params: {} });
    });
});
