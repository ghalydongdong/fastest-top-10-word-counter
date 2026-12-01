// Grader simulation for main.ts, exactly as RULES.txt describes:
// - one case file in /input/<id>.in, stdin closed, stdout ignored
// - answer must appear in /output/<id>.out, byte-identical to the reference
// - run twice: both runs must write the same bytes
// Usage: node test/grader-sim.mjs   (exit code 0 = all pass)
// Cleans up /input and /output afterwards.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const main = join(root, "main.ts");
const kit = "/home/hatch/workspace/makefun/kit-word/u-neon-autonomous-fastest-top-10-word-counter-59c7a1f4-kit";
const exIn = join(kit, "examples/input");
const exRef = join(kit, "examples/reference");

function clean() {
  rmSync("/input", { recursive: true, force: true });
  rmSync("/output", { recursive: true, force: true });
}

let pass = 0;
let fail = 0;
try {
  for (const f of readdirSync(exIn).sort()) {
    const id = f.replace(/\.in$/, "");
    const expected = readFileSync(join(exRef, `${id}.out`));
    const outs = [];
    for (let run = 0; run < 2; run++) {
      clean();
      mkdirSync("/input", { recursive: true });
      mkdirSync("/output", { recursive: true });
      copyFileSync(join(exIn, f), `/input/${f}`);
      const r = spawnSync(process.execPath, [main], { stdio: ["ignore", "ignore", "pipe"], timeout: 10000 });
      if (r.status !== 0) throw new Error(`${id} run ${run}: exit ${r.status}: ${r.stderr.toString()}`);
      const outFile = `/output/${id}.out`;
      if (!existsSync(outFile)) throw new Error(`${id} run ${run}: no ${outFile} written`);
      outs.push(readFileSync(outFile));
    }
    const same = outs[0].equals(outs[1]);
    const ok = same && outs[0].equals(expected);
    if (ok) { pass++; console.log(`ok   ${id}`); }
    else {
      fail++;
      console.log(`FAIL ${id} (deterministic: ${same}, matches reference: ${outs[0].equals(expected)})`);
      console.log(`  got:      ${JSON.stringify(outs[0].toString("latin1").slice(0, 200))}`);
      console.log(`  expected: ${JSON.stringify(expected.toString("latin1").slice(0, 200))}`);
    }
  }
} finally {
  clean();
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
