# Writes over-ceiling.graphml next to this script (git ignores it): 100,001 nodes and 100,000 edges, one
# node more than graphty-element draws by default, seeded so every run writes the same file. The
# workflow tests that open it run this script themselves when the file is missing:
# python3 make-over-ceiling.py
import os, random

HERE = os.path.dirname(os.path.abspath(__file__))
N, E = 100001, 100000


def main():
    rnd = random.Random(100001)
    lines = ['<?xml version="1.0" encoding="UTF-8"?>',
             '<graphml xmlns="http://graphml.graphdrawing.org/xmlns">',
             '  <graph id="over-ceiling" edgedefault="undirected">']
    lines += [f'    <node id="n{i}"/>' for i in range(N)]
    # a random tree over the first E + 1 nodes: E distinct edges
    for i in range(1, E + 1):
        lines.append(f'    <edge id="e{i}" source="n{rnd.randrange(i)}" target="n{i}"/>')
    lines += ["  </graph>", "</graphml>"]
    with open(os.path.join(HERE, "over-ceiling.graphml"), "w") as f:
        f.write("\n".join(lines) + "\n")


main()
