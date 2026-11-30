// Fastest Top-10 Word Counter — make.fun bounty entry (entrypoint: main.ts, node22).
//
// Spec (from the bounty brief):
//   - Read the whole text from stdin.
//   - A word is a maximal run of ASCII letters a-z / A-Z; every other byte is a separator.
//   - Words are compared case-insensitively and printed in lower case.
//   - Print up to 10 lines `word count`, sorted by count desc, ties by word asc (byte order).
//   - Fewer than 10 distinct words: print them all. No words: print nothing.
//
// How it is fast:
//   - One synchronous read of stdin into a single Buffer (no streaming, no per-chunk work).
//   - One pass over the bytes with a 256-entry class table (separator -> 0, letter -> its
//     lower-case byte). Letters are lower-cased in place, so stored word slices are already
//     the exact bytes to print and to compare.
//   - While scanning a word we fold its bytes into an FNV-1a hash, so counting never builds
//     a string per occurrence: an open-addressing table (hash, offset, length, count and
//     the word's first 8 bytes packed into two uint32 keys, all in parallel typed arrays)
//     is probed. For words of up to 8 bytes the packed keys are the whole word, so a key
//     match is exact and costs no byte loop; longer words verify only their tail bytes.
//     Strings are materialised only for the final <= 10 winners.
//   - The top 10 are kept by insertion into a tiny sorted array — no full sort of the
//     distinct-word set.
//   - CPU time is what is graded, so there are no dependencies, no async work and no
//     output until the single final write.

const { readFileSync, writeSync } = require("node:fs");

const buf: Buffer = readFileSync(0);
const n: number = buf.length;

if (n > 0) {
  // Class table: 0 = separator, otherwise the lower-case letter byte.
  const T = new Uint8Array(256);
  for (let c = 97; c <= 122; c++) T[c] = c; // a-z
  for (let c = 65; c <= 90; c++) T[c] = c + 32; // A-Z -> a-z

  // Open-addressing hash table, linear probing, parallel arrays.
  let cap = 1 << 15;
  // Heuristic: larger inputs get a larger starting table to avoid rehashing.
  while (cap < 1 << 21 && cap * 16 < n) cap <<= 1;
  let mask = cap - 1;
  let hashes = new Uint32Array(cap);
  let offs = new Int32Array(cap);
  let lens = new Int32Array(cap);
  let cnts = new Int32Array(cap);
  let pk1s = new Uint32Array(cap); // word bytes 0..3 packed
  let pk2s = new Uint32Array(cap); // word bytes 4..7 packed
  let used = 0;

  const grow = (): void => {
    const ncap = cap << 1;
    const nh = new Uint32Array(ncap);
    const no = new Int32Array(ncap);
    const nl = new Int32Array(ncap);
    const nc = new Int32Array(ncap);
    const np1 = new Uint32Array(ncap);
    const np2 = new Uint32Array(ncap);
    const nmask = ncap - 1;
    for (let s = 0; s < cap; s++) {
      const h = hashes[s];
      if (h !== 0) {
        let p = h & nmask;
        while (nh[p] !== 0) p = (p + 1) & nmask;
        nh[p] = h;
        no[p] = offs[s];
        nl[p] = lens[s];
        nc[p] = cnts[s];
        np1[p] = pk1s[s];
        np2[p] = pk2s[s];
      }
    }
    cap = ncap;
    mask = nmask;
    hashes = nh;
    offs = no;
    lens = nl;
    cnts = nc;
    pk1s = np1;
    pk2s = np2;
  };

  // Add one occurrence of the word at [start, start+len) with precomputed hash h.
  // h is normalised to unsigned (Math.imul returns signed; the table stores
  // unsigned, and the two must agree) and forced non-zero (0 marks empty slots).
  const add = (start: number, len: number, h0: number, pk1: number, pk2: number): void => {
    let h = h0 >>> 0;
    if (h === 0) h = 0x9e3779b9;
    let p = h & mask;
    for (;;) {
      const eh = hashes[p];
      if (eh === 0) {
        hashes[p] = h;
        offs[p] = start;
        lens[p] = len;
        cnts[p] = 1;
        pk1s[p] = pk1;
        pk2s[p] = pk2;
        if (++used * 4 > cap * 3) grow();
        return;
      }
      if (eh === h && lens[p] === len && pk1s[p] === pk1 && pk2s[p] === pk2) {
        // For words of <= 8 bytes the packed keys are the whole word: the match
        // is exact, no byte loop needed. Longer words share only their first
        // 8 bytes in the key, so verify the rest byte by byte.
        if (len <= 8) {
          cnts[p]++;
          return;
        }
        const o = offs[p];
        let k = 8;
        while (k < len && buf[o + k] === buf[start + k]) k++;
        if (k === len) {
          cnts[p]++;
          return;
        }
      }
      p = (p + 1) & mask;
    }
  };

  // Single scan: skip separators, then consume a word while hashing it.
  let i = 0;
  while (i < n) {
    while (i < n && T[buf[i]] === 0) i++;
    if (i >= n) break;
    const start = i;
    let h = 0x811c9dc5; // FNV offset basis
    let pk1 = 0;
    let pk2 = 0;
    let k = 0;
    while (i < n) {
      const v = T[buf[i]];
      if (v === 0) break;
      h = Math.imul(h ^ v, 0x01000193); // FNV-1a prime
      if (k < 4) pk1 = pk1 * 256 + v;
      else if (k < 8) pk2 = pk2 * 256 + v;
      k++;
      buf[i] = v; // lower-case in place
      i++;
    }
    add(start, i - start, h, pk1, pk2);
  }

  if (used > 0) {
    // Partial top-10 selection: `top` holds slot indices sorted by
    // (count desc, word asc). Byte-compare only happens on exact count ties.
    const top: number[] = [];
    const wordLess = (aOff: number, aLen: number, bOff: number, bLen: number): boolean => {
      const m = aLen < bLen ? aLen : bLen;
      for (let k = 0; k < m; k++) {
        const d = buf[aOff + k] - buf[bOff + k];
        if (d !== 0) return d < 0;
      }
      return aLen < bLen;
    };
    for (let s = 0; s < cap; s++) {
      if (hashes[s] === 0) continue;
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

    let out = "";
    for (let k = 0; k < top.length; k++) {
      const s = top[k];
      out += buf.toString("latin1", offs[s], offs[s] + lens[s]) + " " + cnts[s] + "\n";
    }
    writeSync(1, out);
  }
}
