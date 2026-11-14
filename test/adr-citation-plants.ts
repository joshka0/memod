/** Run with node test/adr-citation-plants.ts after pnpm build. All copies and TAP logs are retained. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "memod-adr-plants-"));
// Mutation sites are in copies of the built command only. Expectations remain
// those independently written from docs/adr-citation-failures.md.
const plants = [
  { name: "near-match-is-citation", file: "adr-citations.pure.js", before: "(?<![A-Za-z0-9_-])(?:ADR|adr)", after: "(?:ADR|adr)", test: "N4 near match madr-0004" },
  { name: "space-citation-not-read", file: "adr-citations.pure.js", before: "(?:ADR|adr)[- ]", after: "(?:ADR|adr)-", test: "A3 citation variant 1" },
  { name: "present-adr-reported", file: "adr-citations.pure.js", before: "if (present.has(n))", after: "if (false && present.has(n))", test: "A8 existing ADR for A1 variant 1" },
  { name: "missing-adr-skipped", file: "adr-citations.pure.js", before: "if (present.has(n))", after: "if (!present.has(n))", test: "A1 citation variant 1" },
  { name: "wrong-line", file: "adr-citations.pure.js", before: "check(s.tags, s.file, s.line, s.symbol, s.symbol);", after: "check(s.tags, s.file, s.line + 1, s.symbol, s.symbol);", test: "A1 citation variant 1" },
  { name: "wrong-symbol", file: "adr-citations.pure.js", before: "...(symbol === undefined ? {} : { symbol }),", after: '...(symbol === undefined ? {} : { symbol: "wrong" }),', test: "S6 finding event preserves file line symbol rule and message" },
  { name: "finding-does-not-affect-exit", file: "cli.js", before: "return findings.length > 0 ? 1 : 0;", after: 'return findings.some(f => f.rule !== "missing-adr") ? 1 : 0;', test: "S4 only finding determines exit status; add fixes it" },
  { name: "stats-does-not-count", file: "stats.pure.js", before: "for (const f of e.findings)\n            (raised[f.rule]", after: 'for (const f of e.findings.filter(f => f.rule !== "missing-adr"))\n            (raised[f.rule]', test: "S7 stats counts one raised missing ADR" },
  { name: "plain-comment-is-tag", file: "extract.pure.js", before: 'return c.type === "Block" && c.value.startsWith("*");', after: 'return c.type === "Line" || c.type === "Block";', test: 'P1 plain comment "// decided: x because adr-0007"' },
];
const evidence: unknown[] = [];
console.log(`Preserved copies and TAP logs: ${workspace}`);
for (const plant of plants) {
  const dir = path.join(workspace, plant.name);
  fs.mkdirSync(path.join(dir, "test"), { recursive: true });
  fs.cpSync(path.join(root, "dist"), path.join(dir, "dist"), { recursive: true });
  for (const name of ["adr-citation-cli.test.ts", "adr-citation-support.ts", "support.ts"])
    fs.copyFileSync(path.join(root, "test", name), path.join(dir, "test", name));
  fs.copyFileSync(path.join(root, "package.json"), path.join(dir, "package.json"));
  fs.symlinkSync(path.join(root, "node_modules"), path.join(dir, "node_modules"), "dir");
  const escaped = plant.test.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const run = (phase: string) => {
    const r = spawnSync(process.execPath, ["--test", "--test-reporter=tap", `--test-name-pattern=^${escaped}$`, "test/adr-citation-cli.test.ts"], { cwd: dir, encoding: "utf8" });
    assert.ifError(r.error);
    fs.writeFileSync(path.join(dir, `${phase}.tap`), r.stdout + r.stderr);
    return r;
  };
  const baseline = run("baseline");
  assert.equal(baseline.status, 0, `${plant.name} baseline:\n${baseline.stdout}\n${baseline.stderr}`);
  assert.match(baseline.stdout, /# pass 1\n/, "the targeted contract test must actually run");
  const file = path.join(dir, "dist", plant.file);
  const original = fs.readFileSync(file, "utf8");
  assert.equal(original.split(plant.before).length, 2, `unique mutation site: ${plant.name}`);
  fs.writeFileSync(file, original.replace(plant.before, plant.after));
  const planted = run("planted");
  assert.equal(planted.status, 1, `escaped plant ${plant.name}:\n${planted.stdout}\n${planted.stderr}`);
  assert.match(planted.stdout, /ERR_ASSERTION/, "must fail a real assertion");
  assert.doesNotMatch(planted.stdout + planted.stderr, /SyntaxError|ERR_MODULE_NOT_FOUND/);
  const rawFailure = planted.stdout.match(/error: ([\s\S]*?)\n\s+code: 'ERR_ASSERTION'/)?.[1]?.trim();
  assert.ok(rawFailure, "record the first failing assertion");
  const failure = rawFailure.replace(/^\|-\s*\n\s*/, "").trim();
  fs.writeFileSync(file, original);
  const restored = run("restored");
  assert.equal(restored.status, 0, restored.stdout + restored.stderr);
  evidence.push({ plant: plant.name, test: plant.test, firstFailingAssertion: failure, baseline: baseline.status, planted: planted.status, restored: restored.status, directory: dir });
  fs.writeFileSync(path.join(workspace, "evidence.json"), JSON.stringify(evidence, null, 2) + "\n");
  console.log(`${plant.name}: ${plant.test}; baseline=0 planted=1 restored=0; assertion=${failure.split("\n")[0]}`);
}
console.log(`Caught ${plants.length}/${plants.length} planted faults.`);
