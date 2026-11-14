/** Run explicitly with node test/history-read-batches-plants.ts. All scratch copies are retained. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const repo = path.resolve(import.meta.dirname, "..");
const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "memod-read-plants-"));
const plants = [
  { name: "repeat-reads", item: "G239", before: "const distinct = [...new Set(specs)];", after: "const distinct = specs;" },
  { name: "drop-last-of-full-call", item: "G240", before: "for (const spec of batch) {", after: "for (const spec of batch.slice(0, batch.length === READ_OBJECTS ? -1 : undefined)) {" },
  { name: "wrong-order-in-first-call", item: "G240", before: "for (const spec of batch) {", after: "const assigned = batch.slice();\n    if (from === 0 && assigned.length > 3) [assigned[2], assigned[3]] = [assigned[3]!, assigned[2]!];\n    for (const spec of assigned) {" },
  { name: "undefined-on-repeat", item: "G241", before: "return specs.map((spec) => texts.get(spec));", after: "const seen = new Set<string>();\n  return specs.map((spec) => {\n    if (seen.has(spec)) return undefined;\n    seen.add(spec);\n    return texts.get(spec);\n  });" },
];
const evidence: unknown[] = [];
console.log(`Scratch copies and TAP logs: ${workspace}`);
for (const plant of plants) {
  const dir = path.join(workspace, plant.name);
  fs.mkdirSync(dir);
  fs.cpSync(path.join(repo, "src"), path.join(dir, "src"), { recursive: true });
  fs.mkdirSync(path.join(dir, "test"));
  for (const name of ["history-read-batches-cli.test.ts", "support.ts", "graph-test-support.ts", "code-hash-history-support.ts"])
    fs.copyFileSync(path.join(repo, "test", name), path.join(dir, "test", name));
  fs.copyFileSync(path.join(repo, "package.json"), path.join(dir, "package.json"));
  fs.symlinkSync(path.join(repo, "node_modules"), path.join(dir, "node_modules"), "dir");
  const run = (phase: string) => {
    const r = spawnSync(process.execPath, ["--test", "--test-reporter=tap", `--test-name-pattern=${plant.item}`, "test/history-read-batches-cli.test.ts"], {
      cwd: dir, encoding: "utf8", timeout: 120_000,
    });
    assert.ifError(r.error);
    fs.writeFileSync(path.join(dir, `${phase}.tap`), r.stdout + r.stderr);
    return r;
  };
  // G240's baseline is deliberately red: its "no other tag line" contradicts
  // the initial owns tag. Never count that existing failure as a caught plant.
  const baseline = run("baseline");
  const expectedBaseline = plant.item === "G240" ? 1 : 0;
  assert.equal(baseline.status, expectedBaseline, baseline.stdout + baseline.stderr);
  if (plant.item === "G240") assert.match(baseline.stdout, /error: \|-\n\s+G240: commit 1 has no other tag line/);
  const file = path.join(dir, "src/history-command.ts");
  const original = fs.readFileSync(file, "utf8");
  assert.equal(original.split(plant.before).length, 2, `unique mutation site: ${plant.name}`);
  fs.writeFileSync(file, original.replace(plant.before, plant.after));
  const planted = run("planted");
  assert.equal(planted.status, 1, `plant escaped: ${plant.name}\n${planted.stdout}\n${planted.stderr}`);
  assert.match(planted.stdout, /ERR_ASSERTION/, `plant must fail an assertion: ${plant.name}`);
  assert.doesNotMatch(planted.stdout + planted.stderr, /SyntaxError|ERR_MODULE_NOT_FOUND/);
  if (plant.item === "G240") assert.doesNotMatch(planted.stdout, /error: \|-\n\s+G240: commit 1 has no other tag line/, "plant must fail before the known baseline conflict");
  fs.writeFileSync(file, original);
  const restored = run("restored");
  assert.equal(restored.status, expectedBaseline, restored.stdout + restored.stderr);
  if (plant.item === "G240") assert.match(restored.stdout, /error: \|-\n\s+G240: commit 1 has no other tag line/);
  evidence.push({ plant: plant.name, item: plant.item, baseline: baseline.status, planted: planted.status, restored: restored.status, directory: dir });
  fs.writeFileSync(path.join(workspace, "evidence.json"), JSON.stringify(evidence, null, 2) + "\n");
  console.log(`${plant.item} ${plant.name}: baseline=${baseline.status}, planted=${planted.status}, restored=${restored.status}${plant.item === "G240" ? " (baseline/restored fail only the reported root-tag conflict)" : ""}`);
}
console.log("All four planted faults caught; G240 remains blocked by its code-versus-item conflict.");
