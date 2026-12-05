/**
 * @file Every history step carries a fact: a code from the documented set (`HistoryCode`) and
 * the params that code documents, never words.
 *
 * Table-driven over the round-trip fixtures, which cover every undoable op and every value of its
 * discriminant: `CODES_BY_OP` is keyed by every undoable op in `COMMANDS`, so an op added without
 * an entry here is a compile error, and an op whose step carries a code it does not list fails.
 * `PARAMS` is keyed by every `HistoryCode`, so a code added to the type without its params named
 * here is a compile error too.
 */

import { assert, describe, it } from "vitest";

import { COMMANDS } from "../../../commands";
import type { CodedFact } from "../../../src/session/shared";
import type { HistoryCode, HistoryStep } from "../../../src/session/types";
import { fileStylesOn } from "../../helpers/file-styles-on";
import { fixtureSession } from "./fixture-session";
import { FIXTURES, withFixtureFeatures } from "./fixtures";

fileStylesOn();

/** The undoable ops of the vocabulary. */
type UndoableOp = {
    [Op in keyof typeof COMMANDS]: (typeof COMMANDS)[Op]["undo"] extends "undoable" ? Op : never;
}[keyof typeof COMMANDS];

/** The codes a step of each undoable op may carry. */
const CODES_BY_OP: Readonly<Record<UndoableOp, readonly HistoryCode[]>> = {
    "algo.run": ["algo.run"],
    "algo.legacy": ["algo.legacy"],
    "algo.remove": ["algo.remove"],
    "algo.move": ["algo.move"],
    "algo.rename": ["algo.rename"],
    batch: [
        "batch",
        "data.replace-nodes",
        "data.replace-edges",
        "data.merge-nodes",
        "data.set",
        "layout.behavior",
        "data.fix-issue",
        "data.ignore-issue",
        "data.ignore-issues",
        "data.remove-source",
        "data.replace-source",
        "data.join",
        "data.edit-join",
        "data.set-role",
        "data.set-type",
        "data.rename-column",
        "data.hide-columns",
        "data.show-columns",
    ],
    "data.apply": [
        "data.add-nodes",
        "data.add-edges",
        "data.remove-nodes",
        "data.remove-edges",
        "data.edit",
        "data.clear",
    ],
    "data.import": ["data.import"],
    "data.issues": ["data.issues"],
    "data.import-source": ["data.import-source"],
    "data.steps-set": ["data.steps-set"],
    "data.expand": ["data.expand"],
    "data.source-expand": ["data.source-expand"],
    "data.collapse": ["data.collapse"],
    "data.declare": ["data.declare"],
    "data.setSource": ["data.set-source"],
    "data.label": ["data.label"],
    "data.columns": ["data.columns"],
    "data.derive": ["data.derive"],
    "annotations.set": ["annotations.set"],
    "annotations.patch": ["annotations.patch"],
    "style.patch": [
        "style.add-layer",
        "style.update-layer",
        "style.remove-layer",
        "style.move-layer",
        "style.remove-layers",
        "style.highlight",
        "style.fix-channel",
        "style.add-folder",
        "style.rename-row",
        "style.move-row",
        "style.pin-row",
        "style.lock-row",
        "style.hide-row",
        "style.delete-row",
        "style.duplicate-row",
        "style.add-default-rows",
        "style.save-palette",
        "style.remove-palette",
    ],
    "style.encode": ["style.encode"],
    "style.template": ["style.template"],
    "shader.set": ["shader.add", "shader.replace", "shader.remove"],
    "asset.defaults": ["asset.defaults"],
    "font.set": ["font.add", "font.remove"],
    "visibility.set": ["visibility.filter", "visibility.clear-filter"],
    "visibility.window": ["visibility.window", "visibility.clear-window"],
    "visibility.context": ["visibility.show-context", "visibility.hide-context"],
    "visibility.playback": ["visibility.playback"],
    "visibility.hide": ["visibility.hide-nodes", "visibility.show-nodes"],
    "visibility.steps": [
        "visibility.step-add",
        "visibility.step-edit",
        "visibility.step-on",
        "visibility.step-off",
        "visibility.step-remove",
        "visibility.steps",
    ],
    "visibility.conditions": [
        "visibility.condition-add",
        "visibility.condition-edit",
        "visibility.condition-on",
        "visibility.condition-off",
        "visibility.condition-remove",
        "visibility.steps",
    ],
    "set.create": ["set.create"],
    "set.rename": ["set.rename"],
    "set.redefine": ["set.redefine"],
    "set.members": ["set.members"],
    "set.remove": ["set.remove"],
    "set.restore": ["set.restore"],
    "note.add": ["note.add"],
    "note.update": ["note.update"],
    "note.remove": ["note.remove"],
    "note.merge": ["note.merge"],
    "view.save": ["view.save"],
    "view.remove": ["view.remove"],
    "view.rename": ["view.rename"],
    "view.move": ["view.move"],
    "view.key": ["view.key"],
    "view.starting": ["view.starting"],
    "tour.save": ["tour.save"],
    "tour.remove": ["tour.remove"],
    "tour.rename": ["tour.rename"],
    "tour.move": ["tour.move"],
    "config.set": ["config.set"],
    "positions.set": ["positions.set"],
    "positions.pin": ["positions.pin", "positions.release"],
    "layout.set": ["layout.set"],
    "layout.rerun": ["layout.rerun"],
    "layout.scope": ["layout.scope", "layout.whole-graph"],
    "view.dimension": ["view.dimension"],
};

/** The params each code documents, by name. */
const PARAMS: Readonly<Record<HistoryCode, readonly string[]>> = {
    "algo.run": ["algorithm"],
    "algo.legacy": ["algorithm"],
    "algo.remove": ["algorithm", "run"],
    "algo.move": ["algorithm", "run"],
    "algo.rename": ["algorithm", "name", "run"],
    "algo.batch": ["count", "label"],
    "algo.template": [],
    batch: ["label", "steps"],
    "data.add-nodes": ["count"],
    "data.add-edges": ["count"],
    "data.remove-nodes": ["count"],
    "data.remove-edges": ["count"],
    "data.edit": ["count", "target"],
    "data.fix-issue": ["code", "count", "fix", "issue"],
    "data.ignore-issue": ["ignored", "issue"],
    "data.ignore-issues": ["ignored", "issues"],
    "data.issues": [],
    "data.clear": [],
    "data.set": [],
    "data.replace-nodes": [],
    "data.replace-edges": [],
    "data.merge-nodes": ["count"],
    "data.import": ["name", "type"],
    "data.import-source": ["name", "source"],
    "data.steps-set": ["joinsAdded", "joinsRemoved", "kind", "name", "source", "sourcesAdded", "sourcesRemoved"],
    "data.expand": ["node"],
    "data.source-expand": ["edges", "nodes", "seeds"],
    "data.collapse": ["node", "nodes"],
    "data.declare": ["column", "kind"],
    "data.set-source": ["name"],
    "data.remove-source": ["key", "name"],
    "data.replace-source": ["added", "changed", "key", "name", "removed"],
    "data.join": ["key", "matched", "name", "shape"],
    "data.edit-join": ["key", "matched", "name", "shape"],
    "data.label": ["label", "path", "value"],
    "data.set-role": ["column", "kind", "role"],
    "data.set-type": ["column", "fails", "kind", "type"],
    "data.rename-column": ["column", "kind", "name"],
    "data.hide-columns": ["count"],
    "data.show-columns": ["count"],
    "data.columns": [],
    "data.derive": ["column", "kind"],
    "annotations.set": ["count"],
    "annotations.patch": ["action", "id"],
    "style.add-layer": ["layer", "layerId"],
    "style.update-layer": ["channels", "layer", "layerId"],
    "style.remove-layer": ["layer", "layerId"],
    "style.move-layer": ["layer", "layerId"],
    "style.remove-layers": ["count"],
    "style.highlight": ["run"],
    "style.fix-channel": ["channel", "layer", "layerId"],
    "style.encode": ["channel", "run"],
    "style.template": [],
    "shader.add": ["id", "layer"],
    "asset.defaults": ["id"],
    "font.add": ["family"],
    "font.remove": ["family"],
    "shader.replace": ["id"],
    "shader.remove": ["id"],
    "style.suggested": ["algorithms"],
    "style.add-folder": ["name", "rowId"],
    "style.rename-row": ["name", "row", "rowId"],
    "style.move-row": ["row", "rowId"],
    "style.pin-row": ["pin", "row", "rowId"],
    "style.lock-row": ["locked", "row", "rowId"],
    "style.hide-row": ["hidden", "row", "rowId"],
    "style.delete-row": ["row", "rowId"],
    "style.duplicate-row": ["copyId", "row", "rowId"],
    "style.add-default-rows": [],
    "style.save-palette": ["palette"],
    "style.remove-palette": ["palette"],
    "visibility.filter": ["kind"],
    "visibility.clear-filter": [],
    "visibility.window": [],
    "visibility.clear-window": [],
    "visibility.show-context": [],
    "visibility.hide-context": [],
    "visibility.step-add": ["id"],
    "visibility.step-edit": ["id"],
    "visibility.step-on": ["id"],
    "visibility.step-off": ["id"],
    "visibility.step-remove": ["id"],
    "visibility.condition-add": ["effect", "id"],
    "visibility.condition-edit": ["effect", "id", "previousEffect"],
    "visibility.condition-on": ["effect", "id"],
    "visibility.condition-off": ["effect", "id"],
    "visibility.condition-remove": ["effect", "id"],
    "visibility.steps": [],
    "visibility.playback": [],
    "visibility.hide-nodes": ["count"],
    "visibility.show-nodes": ["count"],
    "time.field": ["column"],
    "time.clear-field": [],
    "set.create": ["name"],
    "set.rename": ["name", "set"],
    "set.redefine": ["set"],
    "set.members": ["set"],
    "set.remove": ["set"],
    "set.restore": ["set"],
    "note.add": [],
    "note.update": [],
    "note.remove": [],
    "note.merge": ["source"],
    "view.save": ["names"],
    "view.remove": ["names"],
    "view.rename": ["from", "to", "tours"],
    "view.open": ["name", "parts"],
    "view.move": ["name", "index"],
    "view.key": ["name", "key", "from"],
    "view.starting": ["names"],
    "tour.save": ["names"],
    "tour.remove": ["names"],
    "tour.rename": ["from", "to"],
    "tour.move": ["name", "index"],
    "view.dimension": ["dimension"],
    "view.immersive": ["mode"],
    "config.set": ["keys"],
    "positions.set": ["count"],
    "positions.pin": ["count"],
    "positions.release": ["count"],
    "node.drag": ["node"],
    "layout.set": ["layout"],
    "layout.rerun": ["layout"],
    "layout.behavior": ["layout"],
    "layout.scope": [],
    "layout.whole-graph": [],
    "project.open": ["name"],
    "groups.collapse": ["groupBy", "group", "size"],
    "groups.expand": ["groupBy", "group", "size"],
    "document.open": [],
    transaction: ["label"],
};

/**
 * The step a command just recorded.
 * @param steps - The history's steps.
 * @param position - How many are applied.
 * @returns The top applied step.
 */
function topOf(steps: readonly HistoryStep[], position: number): HistoryStep {
    const step = steps[position - 1];
    assert.isDefined(step, "a step was recorded");
    return step;
}

/**
 * Check a fact against the documented set: a known code, and exactly its params, each a plain value.
 * @param fact - The fact.
 * @param where - What it belongs to, for the message.
 */
function assertDocumented(fact: CodedFact<HistoryCode>, where: string): void {
    assert.property(PARAMS, fact.code, `${where}: ${fact.code} is not a documented code`);
    assert.deepEqual(
        Object.keys(fact.params).sort(),
        [...PARAMS[fact.code]].sort(),
        `${where}: params of ${fact.code}`,
    );
    assert.isTrue(Object.isFrozen(fact) && Object.isFrozen(fact.params), `${where}: frozen`);
    assert.deepEqual(JSON.parse(JSON.stringify(fact)), fact, `${where}: plain values`);
}

describe("history step facts", () => {
    it("lists every undoable op of COMMANDS, and no other", () => {
        const undoable = Object.entries(COMMANDS)
            .filter(([, meta]) => meta.undo === "undoable")
            .map(([op]) => op)
            .sort();
        assert.deepEqual(Object.keys(CODES_BY_OP).sort(), undoable);
    });

    for (const fixture of FIXTURES.filter((each) => each.tags.includes("session"))) {
        it(fixture.name, () =>
            withFixtureFeatures(fixture, async () => {
                const session = await fixtureSession();
                await fixture.before?.(session);
                const before = session.history.steps.at(session.history.position - 1);

                await session.execute(fixture.command);

                const step = topOf(session.history.steps, session.history.position);
                assert.notStrictEqual(step, before, "the command recorded a step of its own");
                assertDocumented(step.fact, fixture.name);
                assert.include(
                    CODES_BY_OP[fixture.command.op as UndoableOp],
                    step.fact.code,
                    `${fixture.command.op} carries a code listed for it`,
                );
                session.dispose();
            }),
        );
    }

    it("says what was done with its values, not words", async () => {
        const session = await fixtureSession();
        const facts: CodedFact<HistoryCode>[] = [];
        const record = (): void => {
            facts.push(topOf(session.history.steps, session.history.position).fact);
        };

        await session.data.addNodes([{ id: "a" }, { id: "b" }, { id: "c" }]);
        record();
        await session.data.removeEdges(["0"]);
        record();
        await session.transaction("Mine", async (tx) => {
            await tx.data.addNodes([{ id: "d" }]);
        });
        record();
        await session.execute({
            op: "batch",
            steps: [
                { op: "data.apply", mutation: { kind: "add-nodes", records: [{ id: "e" }] } },
                { op: "data.apply", mutation: { kind: "add-nodes", records: [{ id: "f" }] } },
            ],
        });
        record();
        await session.execute({ op: "positions.pin", ids: ["a", "b"], pinned: true });
        record();

        assert.deepEqual(facts, [
            { code: "data.add-nodes", params: { count: 3 } },
            { code: "data.remove-edges", params: { count: 1 } },
            { code: "transaction", params: { label: "Mine" } },
            { code: "batch", params: { label: null, steps: 2 } },
            { code: "positions.pin", params: { count: 2 } },
        ]);
        for (const fact of facts) {
            assertDocumented(fact, fact.code);
        }

        session.dispose();
    });

    it("names the channels a layer update changes", async () => {
        const session = await fixtureSession();
        const layer = await session.styles.add({
            name: "Mine",
            target: "node",
            selector: { match: "everything" },
            set: { "node.color": "#ff0000" },
        });
        await session.styles.update(layer.id, { set: { "node.color": "#ff0000", "node.size": 2 } });
        const sized = topOf(session.history.steps, session.history.position).fact;
        await session.styles.update(layer.id, { name: "Renamed" });
        const renamed = topOf(session.history.steps, session.history.position).fact;

        assert.deepEqual(sized, {
            code: "style.update-layer",
            params: { layer: "Mine", layerId: "mine_1", channels: ["node.size"] },
        });
        assert.deepEqual(renamed, {
            code: "style.update-layer",
            params: { layer: "Mine", layerId: "mine_1", channels: [] },
        });
        session.dispose();
    });

    it("names every channel of layer updates merged into one step, and keeps another channel's edit apart", async () => {
        const session = await fixtureSession({ now: () => 0 });
        const layer = await session.styles.add({
            name: "Mine",
            target: "node",
            selector: { match: "everything" },
            set: { "node.color": "#ff0000", "node.size": 1 },
        });
        const before = session.history.steps.length;
        await session.styles.update(layer.id, { set: { "node.color": "#00ff00", "node.size": 2 } });
        await session.styles.update(layer.id, { set: { "node.color": "#0000ff", "node.size": 2 } });

        assert.equal(session.history.steps.length, before + 1);
        assert.deepEqual(topOf(session.history.steps, session.history.position).fact, {
            code: "style.update-layer",
            params: { layer: "Mine", layerId: "mine_1", channels: ["node.color", "node.size"] },
        });

        // The whole set again, as a panel writes it, changing only the size: a channel the step
        // already changes, so it merges.
        await session.styles.update(layer.id, { set: { "node.color": "#0000ff", "node.size": 3 } });
        assert.equal(session.history.steps.length, before + 1);
        await session.styles.update(layer.id, {
            set: { "node.color": "#0000ff", "node.size": 3, "node.opacity": 0.5 },
        });
        assert.equal(session.history.steps.length, before + 2, "a new channel is a step of its own");
        session.dispose();
    });

    it("gives a pending step the fact it will have", async () => {
        const session = await fixtureSession();
        const seen: CodedFact<HistoryCode>[] = [];
        await session.transaction("Pending", async (tx) => {
            seen.push(...session.history.pending.map((item) => item.fact));
            await tx.data.addNodes([{ id: "p" }]);
        });

        assert.deepEqual(seen, [{ code: "transaction", params: { label: "Pending" } }]);
        assert.deepEqual(topOf(session.history.steps, session.history.position).fact, seen[0]);
        session.dispose();
    });
});
