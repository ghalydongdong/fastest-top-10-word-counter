// Fastest Top-10 Word Counter — make.fun bounty entry (entrypoint: main.ts, node22).
//
// Spec (from the bounty brief + RULES.txt — the file interface OVERRIDES stdin/stdout):
//   - Read the case text from /input/<id>.in (the only file in /input) and write the
//     answer to /output/<id>.out. Standard input is closed and standard output is not
//     read on the grader, so stdin/stdout must NOT be used there. (Local stdin/stdout
//     mode is kept only as a fallback when /input holds no .in file, so local tests
//     keep working.)
//   - A word is a maximal run of ASCII letters a-z / A-Z; every other byte is a separator.
//   - Words are compared case-insensitively and printed in lower case.
//   - Print up to 10 lines `word count`, sorted by count desc, ties by word asc (byte order).
//   - Fewer than 10 distinct words: print them all. No words: print nothing.
//
// How it is fast:
//   - One synchronous read of stdin into a single Buffer (no streaming, no per-chunk work).
//   - One pass over the bytes with a 256-entry class table (separator -> 0, letter -> its
//     lower-case byte). The input buffer is never written: case folding happens in
//     registers while scanning, and on demand (folded compares) in the cold paths —
//     the tail check, the top-10 tie-breaks and printing the <= 10 winners.
//   - No per-byte hash: while scanning a word, its first 8 lower-cased bytes are packed
//     into two uint32 keys (shift-or per byte). For words of up to 8 bytes that pair plus
//     the length IS the word, so a key match is exact and costs no byte loop; longer words
//     share the same key shape (first 8 bytes) and verify only their tail bytes. A bucket
//     index is mixed from the key once per word, not once per byte.
//   - The counting table is open addressing with linear probing over parallel typed
//     arrays, probed inline in the scan loop (no per-word function call). It starts
//     small (2^15 slots) so hot entries stay in cache, and doubles when 70% full;
//     an occupied-slot list makes rehashing and the final selection scan only the
//     words that exist, never the empty slots.
//   - The top 10 are kept by insertion into a tiny sorted array — no full sort of the
//     distinct-word set. Strings are materialised only for the final <= 10 winners.
//   - CPU time is what is graded, so there are no dependencies, no async work and no
//     output until the single final write.

const { readFileSync, writeSync, readdirSync, mkdirSync, writeFileSync } = require("node:fs");

// Grader interface (RULES.txt): read /input/<id>.in, write /output/<id>.out.
// Fall back to stdin/stdout only when /input holds no .in file (local testing).
let buf: Buffer;
let outPath: string | null = null;
try {
  const files = readdirSync("/input").filter((f: string) => f.endsWith(".in"));
  if (files.length === 1) {
    const id = files[0].slice(0, -".in".length);
    buf = readFileSync(`/input/${files[0]}`);
    outPath = `/output/${id}.out`;
  } else {
    buf = readFileSync(0);
  }
} catch {
  buf = readFileSync(0);
}
const n: number = buf.length;
let out = "";

if (n > 0) {
  // Byte view of the input (Buffer element access goes through the subclass
  // prototype; a plain Uint8Array view on the same memory is the fast path).
  const u8 = new Uint8Array(buf.buffer, buf.byteOffset, n);

  // Class table: 0 = separator, otherwise the lower-case letter byte.
  const T = new Uint8Array(256);
  for (let c = 97; c <= 122; c++) T[c] = c; // a-z
  for (let c = 65; c <= 90; c++) T[c] = c + 32; // A-Z -> a-z

  // Open-addressing hash table, linear probing, parallel arrays.
  // key1 === 0 marks an empty slot (a real key's first byte is >= 0x61, so a
  // real key1 is never 0). The bucket index is the high bits of a Fibonacci
  // mix of the key, so it depends on every key byte.
  let cap = 1 << 15;
  let shift = 32 - 15; // bucket = mix >>> shift
  let key1 = new Uint32Array(cap); // word bytes 0..3 packed (folded)
  let key2 = new Uint32Array(cap); // word bytes 4..7 packed (folded)
  let lens = new Int32Array(cap);
  let cnts = new Int32Array(cap);
  let offs = new Int32Array(cap);
  let slots = new Int32Array(1 << 16); // indices of occupied slots, in insert order
  let used = 0;

  const mix = (a: number, b: number, L: number): number =>
    Math.imul(a ^ Math.imul(b, 0xc2b2ae3d) ^ L, 0x9e3779b1);

  const grow = (): void => {
    const ncap = cap << 1;
    const nk1 = new Uint32Array(ncap);
    const nk2 = new Uint32Array(ncap);
    const nl = new Int32Array(ncap);
    const nc = new Int32Array(ncap);
    const no = new Int32Array(ncap);
    const nshift = shift - 1;
    for (let idx = 0; idx < used; idx++) {
      const s = slots[idx];
      const a = key1[s];
      const b = key2[s];
      const L = lens[s];
      let p = mix(a, b, L) >>> nshift;
      while (nk1[p] !== 0) p = (p + 1) & (ncap - 1);
      nk1[p] = a;
      nk2[p] = b;
      nl[p] = L;
      nc[p] = cnts[s];
      no[p] = offs[s];
      slots[idx] = p;
    }
    cap = ncap;
    shift = nshift;
    key1 = nk1;
    key2 = nk2;
    lens = nl;
    cnts = nc;
    offs = no;
  };

  // Single scan: skip separators, then consume a word while packing its first
  // 8 folded bytes (three segment loops, so the hot loop carries no per-byte
  // length branch); the counting probe is inlined at the end of the word.
  let i = 0;
  while (i < n) {
    while (i < n && T[u8[i]] === 0) i++;
    if (i >= n) break;
    const start = i;
    let pk1 = 0;
    let pk2 = 0;
    let k = 0;
    let v = 0;
    while (k < 4 && i < n && (v = T[u8[i]]) !== 0) {
      pk1 = (pk1 << 8) | v;
      i++;
      k++;
    }
    if (k === 4) {
      while (k < 8 && i < n && (v = T[u8[i]]) !== 0) {
        pk2 = (pk2 << 8) | v;
        i++;
        k++;
      }
      if (k === 8) {
        while (i < n && T[u8[i]] !== 0) {
          i++;
          k++;
        }
      }
    }
    const len = k;
    // Probe the table for (pk1, pk2, len); insert if absent.
    let p = Math.imul(pk1 ^ Math.imul(pk2, 0xc2b2ae3d) ^ len, 0x9e3779b1) >>> shift;
    for (;;) {
      const e1 = key1[p];
      if (e1 === 0) {
        key1[p] = pk1;
        key2[p] = pk2;
        lens[p] = len;
        cnts[p] = 1;
        offs[p] = start;
        if (used === slots.length) {
          const ns = new Int32Array(slots.length << 1);
          ns.set(slots);
          slots = ns;
        }
        slots[used++] = p;
        if (used * 10 > cap * 7) grow();
        break;
      }
      if (e1 === pk1 && key2[p] === pk2 && lens[p] === len) {
        if (len <= 8) {
          cnts[p]++;
        } else {
          // Same first 8 bytes and length: verify the tail (folded compare;
          // the buffer itself is left untouched).
          const o = offs[p];
          let j = 8;
          while (j < len && T[u8[o + j]] === T[u8[start + j]]) j++;
          if (j !== len) {
            p = (p + 1) & (cap - 1);
            continue;
          }
          cnts[p]++;
        }
        break;
      }
      p = (p + 1) & (cap - 1);
    }
  }

  if (used > 0) {
    // Partial top-10 selection over the occupied slots: `top` holds slot
    // indices sorted by (count desc, word asc). Byte-compare only happens on
    // exact count ties.
    const top: number[] = [];
    const wordLess = (aOff: number, aLen: number, bOff: number, bLen: number): boolean => {
      const m = aLen < bLen ? aLen : bLen;
      for (let k = 0; k < m; k++) {
        const d = T[u8[aOff + k]] - T[u8[bOff + k]];
        if (d !== 0) return d < 0;
      }
      return aLen < bLen;
    };
    for (let idx = 0; idx < used; idx++) {
      const s = slots[idx];
      const c = cnts[s];
      if (top.length === 10) {
        const last = top[9];
        if (c < cnts[last]) continue;
        if (c === cnts[last] && !wordLess(offs[s], lens[s], offs[last], lens[last])) continue;
      }
      // Find the insertion point from the end of `top`.
      let pos = top.length;
      while (pos > 0) {
        const t = top[pos - 1];
        if (cnts[t] > c) break;
        if (cnts[t] === c && !wordLess(offs[s], lens[s], offs[t], lens[t])) break;
        pos--;
      }
      if (top.length < 10) {
        top.push(s);
        for (let j = top.length - 1; j > pos; j--) top[j] = top[j - 1];
        top[pos] = s;
      } else if (pos < 10) {
        for (let j = 9; j > pos; j--) top[j] = top[j - 1];
        top[pos] = s;
      }
    }

    out = "";
    for (let k = 0; k < top.length; k++) {
      const s = top[k];
      const o = offs[s];
      const L = lens[s];
      const scratch = Buffer.allocUnsafe(L);
      for (let j = 0; j < L; j++) scratch[j] = T[u8[o + j]];
      out += scratch.toString("latin1") + " " + cnts[s] + "\n";
    }
  }
}

// Single final write: to /output/<id>.out on the grader (even when empty —
// no words means an empty answer file), else to stdout.
if (outPath !== null) {
  mkdirSync("/output", { recursive: true });
  writeFileSync(outPath, out);
} else if (out !== "") {
  writeSync(1, out);
}
