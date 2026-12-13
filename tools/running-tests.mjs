// running-tests.mjs -- a Vitest reporter that keeps a running record of what has started and not ended, so that
// tools/test-quarantine.mjs can name the test that hung when it has to stop a run (its stillRunning()).
//
// It runs in vitest's own process, not the browser page or the worker a hung test blocks, and appends one line per
// event to the file GRAPHTY_RUNNING_TESTS names: `+ <id>` when a file or test starts, `- <id>` when it ends. An id
// is `<file>`, or `<file> > <test>`. Appending keeps every line that was written, whenever the run is killed.
//
// On when GRAPHTY_RUNNING_TESTS is set: test-quarantine.mjs sets it, for a run with a deadline. Every package's
// vitest config adds it through ciReporters() (vitest.ci-junit.mjs); a shard command that passes its own
// --reporter flags names it too (tools/ci-test-matrix.mjs).
//
// vitest reports a browser page's task updates from overlapping calls, so a test's end can reach this reporter
// before its start, and a test's end can be missing (#11218: browser-8's [HANG] named an XRUIManager test that had
// finished near the start of the run). So the reporter pairs them by id before it writes: an end with no open start
// writes nothing and swallows the start that follows, and a file's end first ends every test of it still open. The
// record then holds only starts with their ends, in order, and whatever is open in it is really running.
import { appendFileSync } from "node:fs";
import process from "node:process";

const moduleId = (testModule) => testModule.relativeModuleId;
const testId = (testCase) => `${moduleId(testCase.module)} > ${testCase.fullName}`;

/** The reporter: `reporters` in a vitest config, or `--reporter` on its command line. */
export default class RunningTests {
    /**
     * Takes the record's path from the environment.
     * @param [options] - what vitest gives a reporter
     * @param [options.file] - the record to append to
     */
    constructor({ file = process.env.GRAPHTY_RUNNING_TESTS } = {}) {
        this.file = file;
        /** Each file's tests started and not ended, by the file's id. */
        this.open = new Map();
        /** Tests whose end came before their start. */
        this.early = new Set();
        /** Files that ended: a test start arriving after its file's end is not a running test. */
        this.ended = new Set();
    }

    /**
     * Appends one line.
     * @param mark - "+" or "-"
     * @param id - the file or test
     */
    note(mark, id) {
        appendFileSync(this.file, `${mark} ${id}\t${Date.now()}\n`);
    }

    /**
     * A test file was handed to its worker or page: the first event of a file, ahead of its imports.
     * @param testModule - vitest's TestModule
     */
    onTestModuleQueued(testModule) {
        this.ended.delete(moduleId(testModule));
        this.note("+", moduleId(testModule));
    }

    /**
     * A test file ended.
     * @param testModule - vitest's TestModule
     */
    onTestModuleEnd(testModule) {
        const id = moduleId(testModule);
        for (const test of this.open.get(id) ?? []) this.note("-", test);
        this.open.delete(id);
        this.ended.add(id);
        this.note("-", id);
    }

    /**
     * A test started.
     * @param testCase - vitest's TestCase
     */
    onTestCaseReady(testCase) {
        const id = testId(testCase);
        const file = moduleId(testCase.module);
        if (this.early.delete(id) || this.ended.has(file)) return;
        if (!this.open.has(file)) this.open.set(file, new Set());
        this.open.get(file).add(id);
        this.note("+", id);
    }

    /**
     * A test ended.
     * @param testCase - vitest's TestCase
     */
    onTestCaseResult(testCase) {
        const id = testId(testCase);
        if (this.open.get(moduleId(testCase.module))?.delete(id)) this.note("-", id);
        else this.early.add(id);
    }
}
