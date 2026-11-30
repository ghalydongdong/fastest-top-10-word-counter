// Correctness tests for main.ts.
// - Hand-written edge cases with expected outputs taken straight from the brief.
// - A slow, independent reference implementation (string-keyed Map + full sort),
//   compared against main.ts on the edge inputs and on seeded random fuzz inputs.
// Usage: node test/run-tests.mjs   (exit code 0 = all pass)
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const main = join(root, "main.ts");

function runMain(input) {
  const r = spawnSync(process.execPath, [main], { input, maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error("main.ts failed: " + r.stderr.toString());
  return r.stdout.toString("latin1");
}

// Independent reference: decode latin1, lower-case, regex-extract [a-z]+ runs,
// count in a Map, full sort by (count desc, word asc). Deliberately naive.
function reference(input) {
  const text = input.toString("latin1").toLowerCase();
  const counts = new Map();
  const re = /[a-z]+/g;
  let m;
  while ((m = re.exec(text)) !== null) counts.set(m[0], (counts.get(m[0]) ?? 0) + 1);
  const top = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .slice(0, 10);
  return top.map(([w, c]) => `${w} ${c}\n`).join("");
}

let pass = 0;
let fail = 0;
function check(name, input, expected) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input, "latin1");
  const got = runMain(buf);
  const ref = reference(buf);
  const okGot = got === expected;
  const okRef = ref === expected;
  if (okGot && okRef) {
    pass++;
    console.log(`ok   ${name}`);
  } else {
    fail++;
    console.log(`FAIL ${name}`);
    if (!okGot) console.log(`  main:     ${JSON.stringify(got)}\n  expected: ${JSON.stringify(expected)}`);
    if (!okRef) console.log(`  ref differs from expected (test bug): ${JSON.stringify(ref)}`);
  }
}

// --- Edge cases from the brief ---
check("empty input", "", "");
check("only separators", "123 !!! \r\n\t\x00\x80\xff", "");
check("fewer than 10 distinct", "b a b", "b 2\na 1\n");
check("tie broken by word asc", "dog cat dog cat bird", "cat 2\ndog 2\nbird 1\n");
check("case-insensitive, lower-case out", "Apple apple APPLE banana", "apple 3\nbanana 1\n");
check(
  "digits/punct/underscore separate",
  "abc123abc x-ray x_ray",
  "abc 2\nray 2\nx 2\n"
);
check("CRLF separators", "one\r\ntwo\r\none\r\n", "one 2\ntwo 1\n");
check(
  "non-ASCII bytes separate (utf-8 e-acute)",
  Buffer.from("café au lait", "utf8"),
  "au 1\ncaf 1\nlait 1\n"
);
check("word at start and end, no trailing sep", "zz top zz", "zz 2\ntop 1\n");
check(
  "exactly 11 distinct, tie at the cut",
  "a b c d e f g h i j k a",
  "a 2\nb 1\nc 1\nd 1\ne 1\nf 1\ng 1\nh 1\ni 1\nj 1\n"
);
{
  const big1 = "a".repeat(1_000_000);
  const big2 = "a".repeat(999_999);
  check(
    "huge single words, prefix tie",
    big1 + " " + big2 + " " + big1,
    `${big1} 2\n${big2} 1\n`
  );
}
check("single letter words", "I a I a b", "a 2\ni 2\nb 1\n");

// --- Fuzz vs reference ---
let state = 1234567;
const rnd = () => {
  state = (Math.imul(state, 1103515245) + 12345) | 0;
  return ((state >>> 0) / 4294967296);
};
const alphabet = "abcdeABCDE xyzXYZ019 .,!\r\n\t\x80\xc3\xa9_-'";
for (let trial = 0; trial < 30; trial++) {
  const size = Math.floor(rnd() * 200_000);
  const bytes = Buffer.alloc(size);
  for (let i = 0; i < size; i++) bytes[i] = alphabet.charCodeAt(Math.floor(rnd() * alphabet.length)) & 0xff;
  const got = runMain(bytes);
  const ref = reference(bytes);
  if (got === ref) {
    pass++;
    console.log(`ok   fuzz #${trial} (${size} bytes)`);
  } else {
    fail++;
    console.log(`FAIL fuzz #${trial} (${size} bytes)\n  main: ${JSON.stringify(got)}\n  ref:  ${JSON.stringify(ref)}`);
  }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
