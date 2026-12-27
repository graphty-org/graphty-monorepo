#!/usr/bin/env node
/**
 * Writes the data files of the workflow tests about note graphs, process maps, legal review and
 * psychological networks (flows W332 to W372) beside this file. Every file is made from a seeded
 * random generator, so a rerun writes the same bytes. Each section says what its file holds; the
 * tests check their counts against these files.
 *
 *   node graphty/acceptance/workflows/fixtures/make-notes-process-and-review-tables.mjs
 */
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

/**
 * A seeded generator of numbers in [0, 1) (mulberry32).
 * @param seed the seed
 * @returns the next number, each call
 */
function seeded(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

const pad = (n, w = 3) => String(n).padStart(w, "0");
const cell = (v) => {
    const s = String(v ?? "");
    return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
};
/**
 * Write a CSV file beside this script.
 * @param name the file
 * @param head the column names
 * @param rows the rows, as arrays in column order
 */
function csv(name, head, rows) {
    writeFileSync(join(here, name), [head, ...rows].map((r) => r.map((v) => cell(v)).join(",")).join("\n") + "\n");
}
const pick = (rand, list) => list[Math.floor(rand() * list.length)];
const round = (v, d = 2) => Number(v.toFixed(d));
/**
 * Unique unordered pairs: a key for a pair whatever its order.
 * @param a one end
 * @param b the other
 * @returns the key
 */
const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);

// ---------------------------------------------------------------- entity relations from notes (W332)
// 90 relations over 60 entities. "AI" has 4 edges and "artificial intelligence" 3, to 7 different
// entities and never to each other, so merging the two keeps 7 edges. 20 rows are manual (1.0).
{
    const rand = seeded(332);
    const topics = [
        "transformers",
        "attention",
        "embeddings",
        "tokenizers",
        "fine-tuning",
        "pretraining",
        "RLHF",
        "prompting",
        "retrieval",
        "vector search",
        "knowledge graphs",
        "ontologies",
        "reasoning",
        "planning",
        "agents",
        "tool use",
        "evaluation",
        "benchmarks",
        "hallucination",
        "alignment",
        "interpretability",
        "sparse autoencoders",
        "scaling laws",
        "compute",
        "GPUs",
        "datasets",
        "data cleaning",
        "deduplication",
        "summarization",
        "translation",
        "speech",
        "vision",
        "diffusion",
        "GANs",
        "reinforcement learning",
        "bandits",
        "optimization",
        "SGD",
        "Adam",
        "regularization",
        "dropout",
        "batch norm",
        "convolution",
        "recurrent nets",
        "LSTMs",
        "graph neural nets",
        "message passing",
        "node classification",
        "link prediction",
        "clustering",
        "PageRank",
        "community detection",
        "note taking",
        "zettelkasten",
        "spaced repetition",
        "citation managers",
        "literature review",
        "peer review",
    ];
    const relations = ["uses", "part_of", "cites", "contradicts"];
    const rows = [];
    const seen = new Set();
    const add = (a, b) => {
        seen.add(pairKey(a, b));
        rows.push([a, b]);
    };
    add("AI", topics[0]);
    add("AI", topics[1]);
    add(topics[2], "AI");
    add("AI", topics[3]);
    add("artificial intelligence", topics[4]);
    add(topics[5], "artificial intelligence");
    add("artificial intelligence", topics[6]);
    for (let i = 7; i < topics.length; i++) {
        let j;
        do j = Math.floor(rand() * topics.length);
        while (j === i || seen.has(pairKey(topics[i], topics[j])));
        add(topics[i], topics[j]);
    }
    while (rows.length < 90) {
        const a = pick(rand, topics);
        const b = pick(rand, topics);
        if (a !== b && !seen.has(pairKey(a, b))) add(a, b);
    }
    const manual = new Set();
    while (manual.size < 20) manual.add(Math.floor(rand() * 90));
    csv(
        "entities-relations.csv",
        ["subject", "object", "relation", "confidence", "source_note", "method"],
        rows.map(([a, b], i) => [
            a,
            b,
            relations[i % 4],
            manual.has(i) ? "1.0" : round(0.3 + rand() * 0.69).toFixed(2),
            `notes/${a.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-")}.md`,
            manual.has(i) ? "manual" : "llm",
        ]),
    );
    csv("synonyms.csv", ["variant", "canonical"], [["artificial intelligence", "AI"]]);
}

// ---------------------------------------------------------------- a note vault (W333, W334)
// 300 notes n001..n300; every 25th note (n025, n050, ..., n300) has no links. 900 directed links
// among the other 288, targets drawn with a preference for notes already linked to. The second
// links file adds n001 -> n301, a note the notes table does not hold.
{
    const rand = seeded(333);
    const ids = Array.from({ length: 300 }, (_, i) => `n${pad(i + 1)}`);
    const lonely = new Set(ids.filter((_, i) => (i + 1) % 25 === 0));
    const linked = ids.filter((id) => !lonely.has(id));
    const notes = ids.map((id, i) => {
        const month = Math.floor(rand() * 30); // 2024-01 .. 2026-06
        const day = 1 + Math.floor(rand() * 28);
        return [id, `Note ${i + 1}`, `${2024 + Math.floor(month / 12)}-${pad((month % 12) + 1, 2)}-${pad(day, 2)}`];
    });
    csv("vault-notes.csv", ["id", "title", "modified"], notes);
    const links = [];
    const seen = new Set();
    const inbound = new Map(linked.map((id) => [id, 1]));
    const weighted = () => {
        const total = [...inbound.values()].reduce((a, b) => a + b, 0);
        let r = rand() * total;
        for (const [id, w] of inbound) if ((r -= w) <= 0) return id;
        return linked.at(-1);
    };
    const link = (a, b) => {
        seen.add(`${a}>${b}`);
        links.push([a, b]);
        inbound.set(b, inbound.get(b) + 1);
    };
    for (let i = 0; i < linked.length; i++) link(linked[i], linked[(i + 1) % linked.length]);
    while (links.length < 900) {
        const a = pick(rand, linked);
        const b = weighted();
        if (a !== b && !seen.has(`${a}>${b}`)) link(a, b);
    }
    csv("vault-links.csv", ["from", "to"], links);
    csv("vault-links-v2.csv", ["from", "to"], [...links, ["n001", "n301"]]);
}

// ---------------------------------------------------------------- keywords of citing works (W335)
// 120 keywords kw001..kw120 in 5 fields, mean_year 2012..2024 (kw001 is 2012, kw120 is 2024),
// total 1..60 (kw001..kw030 have total under 5), x / y on a 12 x 10 grid. 400 co-occurrence rows:
// 394 between keywords, 6 naming kw900..kw905, which the keyword table does not hold.
{
    const rand = seeded(335);
    const fields = ["physics", "biology", "computing", "medicine", "economics"];
    const nodes = Array.from({ length: 120 }, (_, i) => {
        const total = i < 30 ? 1 + (i % 4) : 5 + Math.floor(rand() * 56);
        const c15 = Math.floor(total * rand() * 0.5);
        // kw001 is the earliest year and kw120 the latest; the others are drawn
        const ends = { 0: 2012, 119: 2024 };
        const year = ends[i] ?? 2012 + Math.floor(rand() * 13);
        return [
            `kw${pad(i + 1)}`,
            fields[i % 5],
            year,
            c15,
            total - c15,
            total,
            (i % 12) * 10,
            Math.floor(i / 12) * 10,
        ];
    });
    csv("citing-keyword-nodes.csv", ["id", "field", "mean_year", "count_2015", "count_2020", "total", "x", "y"], nodes);
    const rows = [];
    const seen = new Set();
    while (rows.length < 394) {
        const a = `kw${pad(1 + Math.floor(rand() * 120))}`;
        const b = `kw${pad(1 + Math.floor(rand() * 120))}`;
        if (a !== b && !seen.has(pairKey(a, b))) {
            seen.add(pairKey(a, b));
            rows.push([a, b, 1 + Math.floor(rand() * 80)]);
        }
    }
    for (let i = 0; i < 6; i++) rows.push([`kw${pad(1 + i * 17)}`, `kw${900 + i}`, 3 + i]);
    csv("citing-keywords.csv", ["keyword_a", "keyword_b", "count"], rows);
}

// ---------------------------------------------------------------- fraud entities (W336)
// 400 nodes: customers c001..c200, accounts a001..a120, devices d001..d050 and d-shared, phones
// ph001..ph029. d-shared is shared by the 120 customers c081..c200; no other node has more than 50
// edges. c001 shares 12 devices, phones and accounts, more than any other customer, and is not on
// d-shared. Six nodes are confirmed fraud. 900 edges: shares (customer to device, phone or account)
// and transfer (account to account).
{
    const rand = seeded(336);
    const customers = Array.from({ length: 200 }, (_, i) => `c${pad(i + 1)}`);
    const accounts = Array.from({ length: 120 }, (_, i) => `a${pad(i + 1)}`);
    const devices = Array.from({ length: 50 }, (_, i) => `d${pad(i + 1)}`);
    const phones = Array.from({ length: 29 }, (_, i) => `ph${pad(i + 1)}`);
    const confirmed = new Set(["c010", "c011", "c012", "a005", "d004", "ph003"]);
    const type = (id) => {
        if (id.startsWith("ph")) return "phone";
        if (id.startsWith("d")) return "device";
        return id.startsWith("a") ? "account" : "customer";
    };
    const nodes = [...customers, ...accounts, ...devices, "d-shared", ...phones].map((id) => [
        id,
        type(id),
        confirmed.has(id) ? "confirmed" : "unknown",
    ]);
    csv("fraud-entities-nodes.csv", ["id", "type", "label"], nodes);
    const edges = [];
    const seen = new Set();
    const add = (a, b, kind) => {
        if (a === b || seen.has(pairKey(a, b))) return false;
        seen.add(pairKey(a, b));
        edges.push([a, b, kind, kind === "transfer" ? 50 + Math.floor(rand() * 5000) : ""]);
        return true;
    };
    for (const c of customers.slice(80)) add(c, "d-shared", "shares");
    for (const t of ["d004", "a005", "ph003", "d001", "d002", "d003", "a001", "a002", "a003", "ph001", "ph002", "d005"])
        add("c001", t, "shares");
    add("c010", "d004", "shares");
    add("c011", "d004", "shares");
    add("c012", "a005", "shares");
    const things = [...devices, ...phones, ...accounts];
    for (const c of customers.slice(1)) {
        const n = 1 + Math.floor(rand() * 2);
        for (let k = 0; k < n; k++) add(c, pick(rand, things), "shares");
    }
    while (edges.length < 900) add(pick(rand, accounts), pick(rand, accounts), "transfer");
    csv("fraud-entities-edges.csv", ["from", "to", "kind", "amount"], edges);
}

// ---------------------------------------------------------------- microbial co-occurrence (W337)
// 150 taxa OTU001..OTU150 in 6 phyla (25 each, the planted modules). 1,200 associations: 1,197
// between taxa, mostly within a phylum, and 3 naming OTU151..OTU153, which taxa.csv does not hold.
// The first two rows are OTU001 -- OTU002 at 0.7 and OTU003 -- OTU004 at -0.7 (healthy, p_adj 0.001).
{
    const rand = seeded(337);
    const phyla = [
        "Firmicutes",
        "Bacteroidetes",
        "Proteobacteria",
        "Actinobacteria",
        "Verrucomicrobia",
        "Fusobacteria",
    ];
    const taxa = Array.from({ length: 150 }, (_, i) => [
        `OTU${pad(i + 1)}`,
        phyla[Math.floor(i / 25)],
        `${phyla[Math.floor(i / 25)].slice(0, 5)}_g${(i % 25) + 1}`,
        round(rand() * 2, 4),
    ]);
    csv("microbe-taxa.csv", ["id", "phylum", "genus", "mean_abundance"], taxa);
    const rows = [
        ["OTU001", "OTU002", 0.7, 0.7, 0.001, "healthy"],
        ["OTU003", "OTU004", -0.7, 0.7, 0.001, "healthy"],
    ];
    const seen = new Set([pairKey("OTU001", "OTU002"), pairKey("OTU003", "OTU004")]);
    while (rows.length < 1197) {
        const i = Math.floor(rand() * 150);
        const within = rand() < 0.7;
        const j = within ? Math.floor(i / 25) * 25 + Math.floor(rand() * 25) : Math.floor(rand() * 150);
        const a = `OTU${pad(i + 1)}`;
        const b = `OTU${pad(j + 1)}`;
        if (a === b || seen.has(pairKey(a, b))) continue;
        seen.add(pairKey(a, b));
        const strength = within ? 0.3 + rand() * 0.6 : 0.05 + rand() * 0.6;
        const sign = rand() < (within ? 0.8 : 0.4) ? 1 : -1;
        const coefficient = round(Math.min(sign > 0 ? 0.9 : 0.8, strength) * sign);
        const p = rand() < 0.75 ? round(rand() * 0.049, 4) : round(0.06 + rand() * 0.9, 4);
        rows.push([a, b, coefficient, Math.abs(coefficient), p, rand() < 0.6 ? "healthy" : "disease"]);
    }
    rows.push(
        ["OTU010", "OTU151", 0.65, 0.65, 0.01, "healthy"],
        ["OTU152", "OTU020", -0.62, 0.62, 0.02, "healthy"],
        ["OTU030", "OTU153", 0.5, 0.5, 0.03, "disease"],
    );
    csv("taxa-associations.csv", ["taxon_a", "taxon_b", "coefficient", "abs_coefficient", "p_adj", "condition"], rows);
}

// ---------------------------------------------------------------- cases and their events (W339)
// 40 cases C001..C040. 300 events: 295 on those cases (every case has at least one, most several)
// and 5 on cases C091..C095, which the case table does not hold.
{
    const rand = seeded(339);
    const cases = Array.from({ length: 40 }, (_, i) => [
        `C${pad(i + 1)}`,
        `customer-${pad(1 + Math.floor(rand() * 25), 2)}`,
        `2025-0${1 + (i % 6)}-${pad(1 + (i % 28), 2)}`,
    ]);
    csv("service-cases.csv", ["case_id", "customer", "opened"], cases);
    const activities = ["Open", "Assign", "Respond", "Escalate", "Resolve", "Close"];
    const events = [];
    for (let i = 0; i < 295; i++) {
        const c = i < 40 ? i : Math.floor(rand() * 40);
        events.push([`C${pad(c + 1)}`, pick(rand, activities)]);
    }
    for (let i = 0; i < 5; i++) events.push([`C${91 + i}`, "Open"]);
    csv(
        "case-events.csv",
        ["event_id", "case_id", "activity", "timestamp"],
        events.map(([c, a], i) => [
            `E${pad(i + 1)}`,
            c,
            a,
            `2025-07-${pad(1 + (i % 28), 2)}T${pad(8 + (i % 10), 2)}:00:00Z`,
        ]),
    );
}

// ---------------------------------------------------------------- a directly-follows graph (W340 to W360)
// 12 activities and 22 edges with no cycle. Check credit is linked to 9 of the other 11 activities;
// Pack -> Ship has the longest mean duration (48 h); count runs 3..600 (7 edges under 20); every
// activity lies on a Start-to-End path. Edges alternate web / mobile and order / item / delivery.
{
    const edges = [
        ["Start", "Register", 600, 0.5],
        ["Register", "Check credit", 590, 2],
        ["Check credit", "Approve", 420, 6],
        ["Check credit", "Reject", 90, 1],
        ["Approve", "Pick", 400, 4],
        ["Pick", "Pack", 380, 3],
        ["Pack", "Ship", 370, 48],
        ["Ship", "Invoice", 365, 5],
        ["Invoice", "Pay", 350, 30],
        ["Pay", "Close", 340, 2],
        ["Close", "End", 520, 0.2],
        ["Reject", "End", 95, 0.1],
        ["Check credit", "Pick", 12, 8],
        ["Check credit", "Pack", 7, 9],
        ["Check credit", "Ship", 5, 12],
        ["Check credit", "Invoice", 18, 10],
        ["Check credit", "Pay", 3, 20],
        ["Check credit", "Close", 9, 15],
        ["Register", "Approve", 25, 7],
        ["Approve", "Invoice", 15, 11],
        ["Invoice", "Close", 160, 26],
        ["Start", "Approve", 40, 3],
    ];
    const types = ["order", "item", "delivery"];
    csv(
        "process-dfg.csv",
        ["from", "to", "count", "mean_duration_h", "object_type", "segment"],
        edges.map(([a, b, count, h], i) => [a, b, count, h, types[i % 3], i % 2 === 0 ? "web" : "mobile"]),
    );
}

// ---------------------------------------------------------------- a reference process model (W345)
// A yEd BPMN diagram of the order process: 12 activities (n0..n11, each with its name as a label
// and as a "name" value) and 14 sequence flows, with yEd node geometry.
{
    const names = [
        "Start",
        "Register",
        "Check credit",
        "Approve",
        "Reject",
        "Pick",
        "Pack",
        "Ship",
        "Invoice",
        "Pay",
        "Close",
        "End",
    ];
    const at = (n) => names.indexOf(n);
    const flows = [
        ["Start", "Register"],
        ["Register", "Check credit"],
        ["Check credit", "Approve"],
        ["Approve", "Pick"],
        ["Pick", "Pack"],
        ["Pack", "Ship"],
        ["Ship", "Invoice"],
        ["Invoice", "Pay"],
        ["Pay", "Close"],
        ["Close", "End"],
        ["Check credit", "Reject"],
        ["Reject", "End"],
        ["Approve", "Invoice"],
        ["Invoice", "Close"],
    ];
    const node = (name, i) => `    <node id="n${i}">
      <data key="d0">${name}</data>
      <data key="d1"><y:ShapeNode><y:Geometry height="40.0" width="90.0" x="${(i % 4) * 140}.0" y="${Math.floor(i / 4) * 90}.0"/><y:Fill color="#FFFFCC" transparent="false"/><y:NodeLabel>${name}</y:NodeLabel><y:Shape type="roundrectangle"/></y:ShapeNode></data>
    </node>`;
    const edge = ([a, b], i) => `    <edge id="e${i}" source="n${at(a)}" target="n${at(b)}"/>`;
    writeFileSync(
        join(here, "reference-bpmn.graphml"),
        `<?xml version="1.0" encoding="UTF-8"?>
<graphml xmlns="http://graphml.graphdrawing.org/xmlns" xmlns:y="http://www.yworks.com/xml/graphml">
  <key id="d0" for="node" attr.name="name" attr.type="string"/>
  <key id="d1" for="node" yfiles.type="nodegraphics"/>
  <graph id="G" edgedefault="directed">
${names.map((name, i) => node(name, i)).join("\n")}
${flows.map((flow, i) => edge(flow, i)).join("\n")}
  </graph>
</graphml>
`,
    );
}

// ---------------------------------------------------------------- patients and admissions (W346, synthetic)
// 50 patients P001..P050; 120 admissions A001..A120, every patient with at least one; a code map.
{
    const rand = seeded(346);
    csv(
        "patients.csv",
        ["patient_id", "sex", "birth_year"],
        Array.from({ length: 50 }, (_, i) => [`P${pad(i + 1)}`, i % 2 ? "F" : "M", 1940 + Math.floor(rand() * 60)]),
    );
    const codes = ["I21", "J18", "E11", "N17", "K35"];
    csv(
        "admissions.csv",
        ["patient_id", "admission_id", "code", "admitted"],
        Array.from({ length: 120 }, (_, i) => [
            `P${pad(i < 50 ? i + 1 : 1 + Math.floor(rand() * 50))}`,
            `A${pad(i + 1)}`,
            pick(rand, codes),
            `2024-${pad(1 + (i % 12), 2)}-${pad(1 + (i % 28), 2)}`,
        ]),
    );
    csv(
        "code-map.csv",
        ["code", "activity"],
        [
            ["I21", "Cardiology"],
            ["J18", "Pulmonology"],
            ["E11", "Endocrinology"],
            ["N17", "Nephrology"],
            ["K35", "Surgery"],
        ],
    );
}

// ---------------------------------------------------------------- people in a mailbox (W361, W364, W365, W366)
{
    const people = [
        ["p01", "Alma Reyes", "Programs"],
        ["p02", "Ben Okafor", "Programs"],
        ["p03", "Carla Diaz", "Programs"],
        ["p04", "Dmitri Volkov", "Finance"],
        ["p05", "Esther Lin", "Finance"],
        ["p06", "Femi Adeyemi", "Outreach"],
        ["p07", "Gita Rao", "Outreach"],
        ["p08", "Hugo Martin", "Outreach"],
        ["p09", "Ines Castro", "Operations"],
        ["p10", "Jonah Weiss", "Operations"],
        ["p11", "Kemi Bello", "Operations"],
        ["p12", "Lars Nilsen", "Director"],
    ];
    // the studio's people.csv with p05 repeated (with a trailing space), a shared mailbox and two
    // alias rows aliases.csv folds into p01 and p02
    csv(
        "people-aliased-dup.csv",
        ["id", "name", "team"],
        [
            ...people,
            ["p05", "Esther Lin ", "Finance"],
            ["info@org", "info@org", "Shared mailbox"],
            ["A. Reyes", "A. Reyes", "Programs"],
            ["b.okafor@org", "b.okafor@org", "Finance"],
        ],
    );
    csv(
        "aliases.csv",
        ["alias", "entity"],
        [
            ["A. Reyes", "p01"],
            ["b.okafor@org", "p02"],
        ],
    );
    const custodians = new Set(["p01", "p04", "p09", "p12"]);
    csv(
        "people-custodians.csv",
        ["id", "name", "team", "custodian"],
        people.map((r) => [...r, custodians.has(r[0]) ? "yes" : "no"]),
    );
    csv(
        "people-domains.csv",
        ["id", "name", "team", "email"],
        people.map((r) => [
            ...r,
            r[0] === "p08" ? "hugo.martin@press.example" : `${r[1].toLowerCase().replace(" ", ".")}@org.example`,
        ]),
    );
    csv(
        "attorneys.csv",
        ["id", "role", "affiliation", "aliases"],
        [
            ["p05", "in-house counsel", "Finance Legal", "E. Lin; esther.lin@org.example"],
            ["p12", "outside counsel", "Nilsen LLP", "L. Nilsen"],
            ["p14", "outside counsel", "Harbor Law", "R. Quinn"],
        ],
    );
    // the studio's messages.csv with a sent date in March 2025, never on 2025-03-14
    const messages = [
        ["p01", "p02", 14],
        ["p01", "p03", 9],
        ["p02", "p03", 11],
        ["p03", "p12", 4],
        ["p01", "p12", 6],
        ["p04", "p05", 18],
        ["p04", "p12", 7],
        ["p05", "p10", 3],
        ["p06", "p07", 12],
        ["p06", "p08", 8],
        ["p07", "p08", 10],
        ["p06", "p12", 5],
        ["p08", "p01", 2],
        ["p09", "p10", 15],
        ["p09", "p11", 13],
        ["p10", "p11", 9],
        ["p11", "p12", 3],
        ["p09", "p04", 4],
        ["p02", "p07", 3],
        ["p05", "p09", 2],
        ["p03", "p06", 2],
        ["p10", "p12", 5],
        ["p11", "p13", 6],
    ];
    const days = Array.from({ length: 31 }, (_, i) => i + 1).filter((d) => d !== 14);
    csv(
        "messages-dated.csv",
        ["from", "to", "emails", "sent"],
        messages.map((m, i) => [...m, `2025-03-${pad(days[(i * 2) % days.length], 2)}`]),
    );
}

// ---------------------------------------------------------------- an email thread (W362)
// 30 messages m01..m30 as a reply tree; the branch from m01 to m30 is m01 m02 m04 m06 m09 m11 m14
// m17 m20 m22 m25 m27 m30. 9 messages are inclusive. m14 and m22 are the same message (sender and
// time) coded differently.
{
    const parent = {
        m02: "m01",
        m03: "m01",
        m04: "m02",
        m05: "m02",
        m06: "m04",
        m07: "m04",
        m08: "m03",
        m09: "m06",
        m10: "m06",
        m11: "m09",
        m12: "m09",
        m13: "m08",
        m14: "m11",
        m15: "m11",
        m16: "m12",
        m17: "m14",
        m18: "m14",
        m19: "m13",
        m20: "m17",
        m21: "m17",
        m22: "m20",
        m23: "m19",
        m24: "m20",
        m25: "m22",
        m26: "m24",
        m27: "m25",
        m28: "m25",
        m29: "m23",
        m30: "m27",
    };
    const inclusive = new Set(["m05", "m07", "m10", "m15", "m16", "m18", "m21", "m28", "m30"]);
    const senders = ["Ava Grant", "Ben Ito", "Cleo Park", "Dev Shah"];
    const actions = ["reply", "reply-all", "forward"];
    const ids = Array.from({ length: 30 }, (_, i) => `m${pad(i + 1, 2)}`);
    csv(
        "thread.csv",
        ["id", "reply_to", "sender", "sent", "action", "inclusive", "coding", "attachments"],
        ids.map((id, i) => {
            const twin = id === "m22" ? 13 : i; // m22 repeats m14's sender and time
            return [
                id,
                parent[id] ?? "",
                senders[twin % 4],
                `2025-02-${pad(1 + Math.floor(twin / 2), 2)}T${pad(9 + (twin % 8), 2)}:15:00Z`,
                actions[i % 3],
                inclusive.has(id) ? "yes" : "no",
                { m14: "privileged", m22: "responsive" }[id] ?? ["none", "responsive", "privileged"][i % 3],
                i % 4,
            ];
        }),
    );
    csv(
        "thread-replies.csv",
        ["parent", "child"],
        Object.entries(parent).map(([child, p]) => [p, child]),
    );
}

// ---------------------------------------------------------------- a production load file (W367)
// 200 documents. Rows 10, 50, 90 and 130 have an empty bates number; rows 20/21, 40/41, 60/61,
// 80/81, 100/101 and 120/121 share an md5; to and cc hold ';'-separated addresses; rows 30, 70 and
// 150 send to 'undisclosed-recipients:;'. Every 11th row also sends to a.smith@acme.example, which
// production-aliases.csv names as alice@acme.example.
{
    const rand = seeded(367);
    const people = ["alice", "bob", "carol", "dan", "erin", "frank", "gina", "hal", "ivy", "jack", "kim", "leo"].map(
        (n) => `${n}@acme.example`,
    );
    const hex = () => Array.from({ length: 32 }, () => "0123456789abcdef"[Math.floor(rand() * 16)]).join("");
    const md5s = [];
    const rows = [];
    for (let i = 1; i <= 200; i++) {
        const shared = [21, 41, 61, 81, 101, 121].includes(i);
        md5s.push(shared ? md5s.at(-1) : hex());
        const to = [30, 70, 150].includes(i)
            ? "undisclosed-recipients:;"
            : [
                  ...new Set([
                      ...(i % 11 === 0 ? ["a.smith@acme.example"] : []),
                      ...Array.from({ length: 1 + Math.floor(rand() * 3) }, () => pick(rand, people)),
                  ]),
              ].join(";");
        const cc = rand() < 0.4 ? pick(rand, people) : "";
        rows.push([
            [10, 50, 90, 130].includes(i) ? "" : `PRD${pad(i, 6)}`,
            i % 7 === 0 ? "a.smith@acme.example" : pick(rand, people),
            to,
            cc,
            `2023-${pad(1 + (i % 6), 2)}-${pad(1 + (i % 28), 2)}`,
            pick(rand, ["alice", "bob", "carol"]),
            md5s.at(-1),
        ]);
    }
    csv("production.csv", ["bates", "from", "to", "cc", "date_sent", "custodian", "md5"], rows);
    csv("production-aliases.csv", ["alias", "entity"], [["a.smith@acme.example", "alice@acme.example"]]);
}

// ---------------------------------------------------------------- facts for a chronology (W368)
// 120 facts f001..f120 across 2024, in 3 issues, each naming 1 to 3 of 15 people (';'-separated).
// Dana Holt is named on f001, f002 and f003 (Termination) and f004 (Wages).
{
    const rand = seeded(368);
    const people = [
        "Dana Holt",
        "Eli Moss",
        "Faye Kim",
        "Gus Pratt",
        "Hana Ruiz",
        "Ira Cole",
        "Jade Ford",
        "Kai Lund",
        "Lena Ortiz",
        "Milo Shaw",
        "Nora Vance",
        "Omar Diaz",
        "Pia Reed",
        "Quinn Bell",
        "Rosa Lake",
    ];
    const issues = ["Termination", "Retaliation", "Wages"];
    const types = ["meeting", "email", "memo", "call"];
    const rows = Array.from({ length: 120 }, (_, i) => {
        let named;
        if (i < 3) named = ["Dana Holt", people[1 + i]];
        else if (i === 3) named = ["Dana Holt"];
        else {
            const others = people.slice(1);
            named = [...new Set(Array.from({ length: 1 + Math.floor(rand() * 3) }, () => pick(rand, others)))];
        }
        return [
            `f${pad(i + 1)}`,
            `2024-${pad(1 + (i % 12), 2)}-${pad(1 + ((i * 7) % 28), 2)}`,
            types[i % 4],
            ["Termination", "Termination", "Termination", "Wages"][i] ?? issues[i % 3],
            named.join(";"),
            `Doc ${100 + i}, p. ${1 + (i % 9)}`,
            rand() < 0.5 ? "helpful" : "harmful",
            1 + (i % 4),
        ];
    });
    csv("facts.csv", ["id", "date", "type", "issue", "people", "citation", "effect", "score"], rows);
}

// ---------------------------------------------------------------- chat messages (W369)
// 30 participants u01..u30 in 5 channels of 6. 600 messages, one row per message and recipient,
// always within a channel; u01 sends the most. 40 channel posts with no recipient. u29 and u30
// share channel ch5 but only post to it and never message anyone.
{
    const rand = seeded(369);
    const ids = Array.from({ length: 30 }, (_, i) => `u${pad(i + 1, 2)}`);
    csv(
        "chat-participants.csv",
        ["id", "name"],
        ids.map((id, i) => [id, `Participant ${i + 1}`]),
    );
    const channel = (i) => `ch${1 + Math.floor(i / 6)}`;
    const rows = [];
    const time = (i) => `2025-05-${pad(1 + (i % 28), 2)}T${pad(8 + (i % 10), 2)}:${pad(i % 60, 2)}:00Z`;
    while (rows.length < 600) {
        const i = rows.length < 80 ? 0 : Math.floor(rand() * 28);
        const ch = Math.floor(i / 6);
        const j = ch * 6 + Math.floor(rand() * 6);
        if (j === i || j >= 28) continue;
        rows.push([channel(i), ids[i], ids[j], time(rows.length)]);
    }
    for (let k = 0; k < 40; k++) {
        const i = k < 4 ? 28 + (k % 2) : Math.floor(rand() * 28);
        rows.push([channel(i), ids[i], "", time(600 + k)]);
    }
    csv("chat-messages.csv", ["channel", "sender", "recipient", "time"], rows);
}

// ---------------------------------------------------------------- symptom networks (W370, W371, W372)
{
    const rand = seeded(370);
    const items = [
        ["sleep", "Trouble falling or staying asleep", "somatic"],
        ["fatigue", "Feeling tired or having little energy", "somatic"],
        ["appetite", "Poor appetite or overeating", "somatic"],
        ["aches", "Aches and pains with no clear cause", "somatic"],
        ["restless", "Being so restless it is hard to sit still", "somatic"],
        ["sad", "Feeling down, depressed or hopeless", "mood"],
        ["anhedonia", "Little interest or pleasure in doing things", "mood"],
        ["guilt", "Feeling bad about yourself", "mood"],
        ["focus", "Trouble concentrating", "mood"],
        ["suicidal", "Thoughts that you would be better off dead", "mood"],
        ["nervous", "Feeling nervous, anxious or on edge", "anxiety"],
        ["worry", "Not being able to stop worrying", "anxiety"],
        ["relax", "Trouble relaxing", "anxiety"],
        ["irritable", "Becoming easily annoyed or irritable", "anxiety"],
        ["afraid", "Feeling afraid something awful might happen", "anxiety"],
    ].map((r, i) => [`s${pad(i + 1, 2)}`, ...r]);
    csv("symptom-items.csv", ["id", "label", "item_text", "subscale"], items);
    const pairs = [];
    for (let i = 0; i < 15; i++) for (let j = i + 1; j < 15; j++) pairs.push([items[i][0], items[j][0]]);
    // 60 zero, 35 positive 0.05..0.42 (one each of 0.05 and 0.42), 10 negative -0.05..-0.21
    const kinds = [...new Array(60).fill(0), ...new Array(35).fill(1), ...new Array(10).fill(-1)];
    for (let i = kinds.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [kinds[i], kinds[j]] = [kinds[j], kinds[i]];
    }
    let pos = 0;
    let neg = 0;
    const weight = (k) => {
        if (k === 0) return 0;
        if (k > 0) {
            pos += 1;
            if (pos <= 2) return pos === 1 ? 0.05 : 0.42;
            return round(0.06 + rand() * 0.35);
        }
        neg += 1;
        if (neg <= 2) return neg === 1 ? -0.05 : -0.21;
        return round(-0.06 - rand() * 0.14);
    };
    const weights = kinds.map((k) => weight(k));
    csv(
        "symptom-weights.csv",
        ["item_a", "item_b", "weight", "abs_weight"],
        pairs.map(([a, b], i) => [a, b, weights[i], Math.abs(weights[i])]),
    );
    // two groups on the same 105 pairs; diff_p under 0.05 on 6 rows
    const group = (shift) =>
        pairs.map(([a, b], i) => {
            const w = weights[i] === 0 ? 0 : round(weights[i] + shift * (rand() - 0.5) * 0.1);
            return [a, b, w, i % 17 === 0 && i < 102 ? round(0.001 + rand() * 0.04, 3) : round(0.06 + rand() * 0.9, 3)];
        });
    csv("symptom-weights-a.csv", ["item_a", "item_b", "weight", "diff_p"], group(1));
    csv("symptom-weights-b.csv", ["item_a", "item_b", "weight", "diff_p"], group(-1));
    csv(
        "symptom-items-xy.csv",
        ["id", "label", "item_text", "subscale", "x", "y"],
        items.map((r, i) => [
            ...r,
            round(100 * Math.cos((2 * Math.PI * i) / 15), 1),
            round(100 * Math.sin((2 * Math.PI * i) / 15), 1),
        ]),
    );
    // 40 bootstrapped edges over s01..s17
    const ids = Array.from({ length: 17 }, (_, i) => `s${pad(i + 1, 2)}`);
    const seen = new Set();
    const rows = [];
    for (let i = 0; i < 17; i++) {
        const a = ids[i];
        const b = ids[(i + 1) % 17];
        seen.add(pairKey(a, b));
        rows.push([a, b]);
    }
    while (rows.length < 40) {
        const a = pick(rand, ids);
        const b = pick(rand, ids);
        if (a !== b && !seen.has(pairKey(a, b))) {
            seen.add(pairKey(a, b));
            rows.push([a, b]);
        }
    }
    csv(
        "edge-intervals.csv",
        ["item_a", "item_b", "estimate", "boot_mean", "q025", "q975", "prop_nonzero", "crosses_zero"],
        rows.map(([a, b]) => {
            const estimate = round(-0.2 + rand() * 0.6);
            const spread = round(0.03 + rand() * 0.2);
            const q025 = round(estimate - spread);
            const q975 = round(estimate + spread);
            return [
                a,
                b,
                estimate,
                round(estimate + (rand() - 0.5) * 0.02, 3),
                q025,
                q975,
                round(0.3 + rand() * 0.7),
                q025 < 0 && q975 > 0 ? "yes" : "no",
            ];
        }),
    );
}
