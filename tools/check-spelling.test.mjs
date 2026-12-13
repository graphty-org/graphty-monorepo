// node tools/check-spelling.test.mjs
import assert from "node:assert/strict";
import { addedLines, fixFile, problems, SKIP } from "./check-spelling.mjs";

assert.equal(
    fixFile("a.md", "The colour of the centred neighbours was normalised.\n"),
    "The color of the centered neighbors was normalized.\n",
);
assert.equal(
    fixFile("a.md", "Colour, Grey, Cancelled, labelled, catalogued, analysed, analyses.\n"),
    "Color, Gray, Canceled, labeled, cataloged, analyzed, analyses.\n",
);
// code, quotes, names, links and third-party names keep their spelling
assert.equal(
    fixFile(
        "a.md",
        'See `colour` and "colour" in honoursWeights, AI_CANCELLED, aria-labelledby, cancelled() and [x](a/colour.md).\n',
    ),
    'See `colour` and "colour" in honoursWeights, AI_CANCELLED, aria-labelledby, cancelled() and [x](a/colour.md).\n',
);
// a word in capitals is shouted prose, not a constant: only digits, a lower-case tail or "_" make it a name
assert.equal(
    fixFile("a.md", "Normative for BEHAVIOUR; the MOST COLOURFUL; GPUs, CSR2, MAX_COLOUR.\n"),
    "Normative for BEHAVIOR; the MOST COLORFUL; GPUs, CSR2, MAX_COLOUR.\n",
);
assert.equal(fixFile("a.ts", "// NEW BEHAVIOUR\n"), "// NEW BEHAVIOR\n");
// in code only the comments change
assert.equal(
    fixFile("a.ts", 'const colour = "grey"; // colour\n/** behaviour */\n'),
    'const colour = "grey"; // color\n/** behavior */\n',
);
assert.equal(fixFile("a.yml", "name: cancelled # cancelled run\n"), "name: cancelled # canceled run\n");
assert.equal(fixFile("a.json", '{"colour": 1}'), '{"colour": 1}');
assert.equal(fixFile("a.ts", "/** @param centre - the centre */\n"), "/** @param centre - the center */\n");
assert.equal(fixFile("a.md", "The Graph Modelling Language, modelled.\n"), "The Graph Modelling Language, modeled.\n");
assert.equal(
    fixFile("a.mjs", "/** @param {{a: string}[]} cancelled the cancelled jobs */\n"),
    "/** @param {{a: string}[]} cancelled the canceled jobs */\n",
);
assert.equal(
    fixFile("a.mjs", "/** @typedef {{cancelled: {a: string}[]}} R the cancelled ones */\n"),
    "/** @typedef {{cancelled: {a: string}[]}} R the canceled ones */\n",
);
assert.equal(fixFile("a.txt", "cancelled\n"), "cancelled\n");
// common words that only look British
const fine =
    "Promise otherwise exercise advertise surprise analysis cancellation controlled precise noise raise emphasis programmer\n";
assert.deepEqual(problems("a.md", fine), []);
assert.deepEqual(problems("a.md", "ok\nthe colour\n"), [{ line: 2, words: ["colour"] }]);
assert.ok(SKIP.test("pnpm-lock.yaml") && SKIP.test("graph-io/test/corpus/dot/root.gv") && !SKIP.test("design/x.md"));
// --diff: only the lines a branch adds count, so a British word already on an untouched line passes
const diff = [
    "diff --git a/a.md b/a.md",
    "--- a/a.md",
    "+++ b/a.md",
    "@@ -1,0 +2,2 @@",
    "+the color",
    "+the colour",
    "@@ -5 +7 @@",
    "-old",
    "+new",
    "diff --git a/gone.md b/gone.md",
    "--- a/gone.md",
    "+++ /dev/null",
    "@@ -1 +0,0 @@",
    "-x",
    "",
].join("\n");
assert.deepEqual(addedLines(diff), new Map([["a.md", new Set([2, 3, 7])]]));
assert.deepEqual(
    addedLines("+++ b/a b.md\t\n@@ -0,0 +1 @@\n+x\n"),
    new Map([["a b.md", new Set([1])]]),
    "a name with a space loses the tab git ends its line with",
);
const changed = "the colour\nthe color\nthe colour\n";
const onAdded = (file, text) => problems(file, text).filter((p) => addedLines(diff).get(file).has(p.line));
assert.deepEqual(onAdded("a.md", changed), [{ line: 3, words: ["colour"] }], "line 1 is untouched, line 3 is added");
assert.deepEqual(onAdded("a.md", "the colour\nthe color\nthe color\n"), [], "untouched British spelling passes");
// a sentence in a string (an error message, a label) and the text between JSX tags are prose a reader sees
assert.equal(
    fixFile("a.ts", 'throw new Error(`the palette "${id}" has no colours`);\nconst grey = "grey";\n'),
    'throw new Error(`the palette "${id}" has no colors`);\nconst grey = "grey";\n',
);
assert.equal(
    fixFile("a.tsx", "const x = <Text>Highlight colour</Text>;\n"),
    "const x = <Text>Highlight color</Text>;\n",
);
// a string holding code or a table keeps its spelling, and so do a test's own names and messages
assert.equal(fixFile("a.ts", "const s = `vec3 centre = tip;`;\n"), "const s = `vec3 centre = tip;`;\n");
assert.equal(fixFile("a.ts", 'const t = "grey=808080 silver=c0c0c0";\n'), 'const t = "grey=808080 silver=c0c0c0";\n');
assert.equal(fixFile("x/test/a.test.ts", 'it("honours a colour", f);\n'), 'it("honours a colour", f);\n');
// the comments in a guide's code blocks are read like its paragraphs; the code is not
assert.equal(
    fixFile("a.md", "```ts\nconst colour = 1; // the neighbours\n```\n"),
    "```ts\nconst colour = 1; // the neighbors\n```\n",
);
// a block with no language is our own words (a quoted comment, a sketch of a screen): read whole, in capitals too
assert.equal(
    fixFile("a.md", "```\n * samples the MOST COLOURFUL pixel; grey is the background\n[ Neighbours ]\n```\n"),
    "```\n * samples the MOST COLORFUL pixel; gray is the background\n[ Neighbors ]\n```\n",
);
// a markdown block, even one fenced with four backticks around a three-backtick example, is read as Markdown
assert.equal(
    fixFile(
        "a.md",
        "````markdown\nderived colour layer\n```ts\nconst colour = 1; // the neighbours\n```\nthe end colour\n````\nafter colour\n",
    ),
    "````markdown\nderived color layer\n```ts\nconst colour = 1; // the neighbors\n```\nthe end color\n````\nafter color\n",
);
// an html block: its comments and the text between tags are read; tag names, attributes and script code are not
assert.equal(
    fixFile(
        "a.md",
        '```html\n<!-- Centred on the centre, grey -->\n<div class="grey" style="color: grey">Colour by</div>\n<script>const grey = 1; // the neighbours</script>\n```\n',
    ),
    '```html\n<!-- Centered on the center, gray -->\n<div class="grey" style="color: grey">Color by</div>\n<script>const grey = 1; // the neighbors</script>\n```\n',
);
// a text block is a program's recorded output, and GitHub's status words are its own
assert.equal(fixFile("a.md", "```text\ncolor=lightgrey cancelled\n```\n"), "```text\ncolor=lightgrey cancelled\n```\n");
assert.equal(fixFile("a.md", "```\nstatus=completed/cancelled\n```\n"), "```\nstatus=completed/cancelled\n```\n");
// a name that only holds a British-looking piece keeps its spelling
assert.equal(fixFile("a.md", "C. Demetrescu, 5 kilometres\n"), "C. Demetrescu, 5 kilometers\n");
// every surface a reader sees: a JSON description (never its keys or a lower-case value), one capitalized word in a
// string (a label, a Storybook category), and a comment inside a string that holds CSS or a shader
assert.equal(
    fixFile(
        "a.json",
        '{"colour": "grey", "description": "The colouring of the catalogue", "title": "Colours", "name": "Favourite"}',
    ),
    '{"colour": "grey", "description": "The coloring of the catalog", "title": "Colors", "name": "Favourite"}',
);
assert.equal(fixFile("a.stories.ts", 'const c = { category: "Colours" };\n'), 'const c = { category: "Colors" };\n');
assert.equal(
    fixFile("a.css.ts", "const css = `a { color: red; /* its neighbours' */ }\n// the colour\n`;\n"),
    "const css = `a { color: red; /* its neighbors' */ }\n// the color\n`;\n",
);
assert.equal(
    fixFile("a.ts", 'const u = `a {}` + "https://x.org/colour";\n'),
    'const u = `a {}` + "https://x.org/colour";\n',
);
// a branch name keeps its spelling
assert.equal(
    fixFile("a.md", "From ii/colour-picker-solid, the colour.\n"),
    "From ii/colour-picker-solid, the color.\n",
);
// our own quoted words in Markdown are read (a UI label we designed); a source quote, a block quote, a name and a
// quote about British spelling keep theirs
assert.equal(fixFile("a.md", 'The button reads "Node Colour".\n'), 'The button reads "Node Color".\n');
assert.equal(
    fixFile("a.md", '"all grey dots" ([3](https://example.com))\n'),
    '"all grey dots" ([3](https://example.com))\n',
);
assert.equal(fixFile("a.md", "> It opened, but it is all grey.\n"), "> It opened, but it is all grey.\n");
assert.equal(
    fixFile("a.md", 'Healey, "Choosing effective colours" (1996); the British "Node Colour"; `"Colour by"`\n'),
    'Healey, "Choosing effective colours" (1996); the British "Node Colour"; `"Colour by"`\n',
);
assert.equal(fixFile("a.md", '"Colour by" [1] and "Size by"\n'), '"Colour by" [1] and "Size by"\n');
assert.equal(
    fixFile("design/user-research/a.md", 'She said "it is all grey".\n'),
    'She said "it is all grey".\n',
    "research notes quote other people",
);
// a code block in Markdown is read as a source file of its language is: strings a reader sees, JSON prose members
assert.equal(
    fixFile("a.md", '```ts\nthrow new Error("the palette has no colours");\nconst grey = "grey";\n```\n'),
    '```ts\nthrow new Error("the palette has no colors");\nconst grey = "grey";\n```\n',
);
assert.equal(
    fixFile("a.md", '```json\n{"colour": "grey", "description": "The colouring"}\n```\n'),
    '```json\n{"colour": "grey", "description": "The coloring"}\n```\n',
);
assert.equal(
    fixFile("a.md", '```ts\nit("honours a colour", () => { throw new Error("unrecognised backend"); });\n```\n'),
    '```ts\nit("honours a colour", () => { throw new Error("unrecognised backend"); });\n```\n',
    "test code is read as a test file",
);
assert.equal(
    fixFile("a.md", "```css\n#grey { color: grey } /* the centre */\n```\n"),
    "```css\n#grey { color: grey } /* the center */\n```\n",
);
// many kept pieces, some inside others, come back whole
const many = Array.from({ length: 30 }, (_, i) => `\`a"${i}"\` "x" colour\n`).join("");
assert.equal(fixFile("a.md", many), many.replaceAll("colour", "color"));
// an HTML file is read for what a reader sees: comments and text between tags, not attributes or script code
assert.equal(
    fixFile(
        "a.html",
        '<!-- the colour -->\n<button class="grey">Colour by</button>\n<script>const grey = 1; // neighbours</script>\n',
    ),
    '<!-- the color -->\n<button class="grey">Color by</button>\n<script>const grey = 1; // neighbors</script>\n',
);
assert.equal(
    fixFile("a.htm", '<style>.grey { color: grey } /* the centre */</style><label for="colour">Colour</label>\n'),
    '<style>.grey { color: grey } /* the center */</style><label for="colour">Color</label>\n',
);
console.log("check-spelling: ok");
