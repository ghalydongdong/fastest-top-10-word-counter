// Baseline (reference-speed) implementation: string keys in a Map, full sort.
// NOT the entry — kept only so the README benchmarks can show the gap.
const { readFileSync, writeSync } = require("node:fs");

const buf: Buffer = readFileSync(0);
const text = buf.toString("latin1").toLowerCase();
const counts = new Map<string, number>();
const re = /[a-z]+/g;
let m: RegExpExecArray | null;
while ((m = re.exec(text)) !== null) {
  counts.set(m[0], (counts.get(m[0]) ?? 0) + 1);
}
const top = [...counts.entries()]
  .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
  .slice(0, 10);
if (top.length > 0) {
  writeSync(1, top.map(([w, c]) => `${w} ${c}`).join("\n") + "\n");
}
