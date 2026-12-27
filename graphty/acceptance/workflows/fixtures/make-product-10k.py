# Writes product-10k.graphml next to this script (git ignores it): 10,000 nodes, 20,000 edges and a
# node attribute "category" of 10 values, seeded so every run writes the same file. The workflow
# tests that open it run this script themselves when the file is missing: python3 make-product-10k.py
import os, random

HERE = os.path.dirname(os.path.abspath(__file__))
N, E = 10000, 20000
CATEGORIES = ["api", "web", "mobile", "data", "billing", "search", "auth", "ops", "ml", "support"]


def main():
    rnd = random.Random(10000)
    lines = ['<?xml version="1.0" encoding="UTF-8"?>',
             '<graphml xmlns="http://graphml.graphdrawing.org/xmlns">',
             '  <key id="category" for="node" attr.name="category" attr.type="string"/>',
             '  <graph id="product-10k" edgedefault="undirected">']
    for i in range(N):
        lines.append(f'    <node id="n{i}"><data key="category">{CATEGORIES[i % 10]}</data></node>')
    seen = set()
    # a ring first, so the graph is one component, then random distinct pairs
    pairs = [(i, (i + 1) % N) for i in range(N)]
    while len(pairs) < E:
        a, b = rnd.randrange(N), rnd.randrange(N)
        if a != b:
            pairs.append((a, b))
    for a, b in pairs:
        key = (min(a, b), max(a, b))
        if key in seen:
            continue
        seen.add(key)
    # top the set up to exactly E distinct pairs
    while len(seen) < E:
        a, b = rnd.randrange(N), rnd.randrange(N)
        if a != b:
            seen.add((min(a, b), max(a, b)))
    for k, (a, b) in enumerate(sorted(seen)):
        lines.append(f'    <edge id="e{k}" source="n{a}" target="n{b}"/>')
    lines += ["  </graph>", "</graphml>"]
    with open(os.path.join(HERE, "product-10k.graphml"), "w") as f:
        f.write("\n".join(lines) + "\n")


main()
