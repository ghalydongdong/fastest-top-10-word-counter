// Generates realistic word text of a target size for benchmarks.
// Usage: node bench/gen.mjs <sizeMB> <outfile> [seed]
// Zipf-skewed vocabulary, mixed case, punctuation/digit/CRLF separators.
import { createWriteStream } from "node:fs";

const sizeMB = Number(process.argv[2]);
const out = process.argv[3];
const seed = Number(process.argv[4] ?? 42);
const target = Math.floor(sizeMB * 1_000_000);

let state = seed >>> 0;
const rnd = () => {
  state |= 0;
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const V = 8000;
const vocab = [];
for (let i = 0; i < V; i++) {
  const len = 2 + Math.floor(rnd() * 11);
  let w = "";
  for (let j = 0; j < len; j++) w += String.fromCharCode(97 + Math.floor(rnd() * 26));
  vocab.push(w);
}
const seps = [" ", " ", " ", " ", " ", " ", "\n", ", ", ". ", "  ", "\t", "123 ", "!\r\n", " - ", "'s ", " (", ") "];

const ws = createWriteStream(out);
let written = 0;
let chunk = "";
while (written < target) {
  // Skewed pick: cube of uniform favours low indices (frequent words).
  const idx = Math.floor(V * Math.pow(rnd(), 3));
  let w = vocab[idx];
  const r = rnd();
  if (r < 0.06) w = w.toUpperCase();
  else if (r < 0.16) w = w[0].toUpperCase() + w.slice(1);
  chunk += w + seps[Math.floor(rnd() * seps.length)];
  if (chunk.length >= 1 << 20) {
    ws.write(chunk);
    written += chunk.length;
    chunk = "";
  }
}
if (chunk) ws.write(chunk);
ws.end();
console.log(`wrote ~${sizeMB} MB to ${out}`);
