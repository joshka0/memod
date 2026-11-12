/** Run: node spike-score/score.ts [scratch-root]. Frozen scorer files are
 * materialized byte-for-byte from the named Git ref into a retained /tmp tree.
 * No scorer logic, truth locations or expected edges are changed. */
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { extractRustRecords } from "../src/extract-rust.pure.ts";
import { extractSwiftRecords } from "../src/extract-swift.pure.ts";
import { rustUses } from "../src/rust-uses.pure.ts";

const sourceRepo = "/home/dev/repos/personal/memod";
const ref = "spike-holdout";
const scratch = path.resolve(process.argv[2] ?? "/home/dev/scratch/memod-code-graph");
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "memod-frozen-score-"));
const gitShow = (file: string) => execFileSync("git", ["-C", sourceRepo, "show", `${ref}:${file}`], { maxBuffer: 32 * 1024 * 1024 });
const needed = ["score.ts", "baseline.ts", "contract.ts", "common.ts", "gate.ts"];
const baselineFiles = execFileSync("git", ["-C", sourceRepo, "ls-tree", "-r", "--name-only", ref, "spike/harness/baseline-src"], { encoding: "utf8" }).trim().split("\n");
const frozenFiles = [...needed.map(n => `spike/harness/${n}`), ...baselineFiles];
const hashes: Record<string, string> = {};
for (const file of frozenFiles) {
  const bytes = gitShow(file), target = path.join(temporary, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, bytes);
  hashes[file] = createHash("sha256").update(bytes).digest("hex");
}
fs.symlinkSync(path.resolve(import.meta.dirname, "../node_modules"), path.join(temporary, "node_modules"));
const { gain } = await import(pathToFileURL(path.join(temporary, "spike/harness/score.ts")).href);
const { corpusInputs, inputDigest, key, edgeKey } = await import(pathToFileURL(path.join(temporary, "spike/harness/common.ts")).href);
// corpusInputs uses SCRATCH from the environment. Require its selected directory
// to agree with the requested root, so a different corpus cannot score silently.
assert.equal(path.resolve(process.env.MEMOD_SPIKE_SCRATCH ?? "/home/dev/scratch/memod-code-graph"), scratch);
const inputs = corpusInputs("rust");
const readings = new Map(inputs.map((f: any) => [f.file, extractRustRecords(f.file, f.text)]));
const locations = new Map<string, { file: string; position: { line: number; character: number } }>();
const unmapped: string[] = [];
// Production records expose a declaration's 1-based line. Find its name token
// on that source line; graph owners are records, never raw call-site locations.
// This translation uses no oracle declaration, range or edge.
for (const input of inputs) {
  const lines = input.text.split("\n");
  for (const s of (readings.get(input.file) as ReturnType<typeof extractRustRecords>).symbols) {
    const leaf = s.symbol.split("::").at(-1)!;
    const escaped = leaf.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = new RegExp(`\\b(?:fn|const|static|struct|enum|union|trait|type|macro_rules!)\\s+(?:mut\\s+)?(?:r#)?(${escaped})\\b`).exec(lines[s.line - 1] ?? "");
    if (!match) { unmapped.push(s.id); continue; }
    locations.set(s.id, { file: input.file, position: { line: s.line - 1, character: match.index + match[0].lastIndexOf(match[1]) } });
  }
}
const pairs = rustUses([...readings.values()].map((r: any) => r.file));
const dropped: unknown[] = [];
const edges = pairs.flatMap(([from, to]: readonly [string, string]) => {
  const a = locations.get(from), b = locations.get(to);
  if (!a || !b) { dropped.push({ from, to }); return []; }
  return [{ from: a, to: b }];
});
const candidate = {
  read(file: string, text: string, context: { language: string }) {
    const r = context.language === "rust" ? extractRustRecords(file, text) : extractSwiftRecords(file, text);
    const { names, ...oldFile } = r.file;
    return { file: oldFile, symbols: r.symbols.filter(s => !s.member), problems: r.problems, methods: r.symbols.filter(s => s.member) };
  },
  references: () => edges,
};
const out = path.join(import.meta.dirname, "results");
fs.mkdirSync(out, { recursive: true });
const table: unknown[] = [];
const regressions: unknown[] = [];
for (const [name, lockFile] of [["first", "spike/harness/oracle-lock.json"], ["holdout", "spike/holdout/oracle-lock.json"]]) {
  const lock = JSON.parse(gitShow(lockFile).toString()).rust;
  const bytes = fs.readFileSync(lock.path);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), lock.sha256, `${name} checksum`);
  const oracle = JSON.parse(bytes.toString());
  assert.equal(oracle.sample.length, lock.sample);
  assert.equal(inputDigest(inputs), oracle.inputDigest);
  const score = await gain(candidate, inputs, { language: "rust" }, oracle);
  const previous = JSON.parse(fs.readFileSync(path.join(scratch, "holdout", `score-b-${name === "first" ? "inSample" : "holdout"}.json`), "utf8"));
  // Recreate the frozen candidate's proposed edges, retaining a complete edge
  // delta in addition to the published aggregate table.
  const spike = await import(pathToFileURL(path.join(scratch, "holdout/b/dist/spike/candidates/b/adapter.js")).href);
  const sampled = new Set(oracle.sample.map(key));
  const before = new Set((await spike.references(inputs, { language: "rust" })).filter((e: any) => sampled.has(key(e.to))).map(edgeKey));
  const after = new Set(edges.filter((e: any) => sampled.has(key(e.to))).map(edgeKey));
  const delta = { added: [...after].filter(e => !before.has(e)), removed: [...before].filter(e => !after.has(e)) };
  const { outsideSample, newMethods, falseMethods, ...boundedScore } = score;
  if (score.recall < previous.recall || score.precision < previous.precision) regressions.push({ sample: name, delta });
  const result = { oracleSha256: lock.sha256, ...boundedScore, outsideSampleCount: outsideSample.length, methodsReported: { new: newMethods.length, false: falseMethods.length }, baseline: { tp: previous.tp, fp: previous.fp, fn: previous.fn, recall: previous.recall, precision: previous.precision }, delta };
  fs.writeFileSync(path.join(out, `${name}.json`), JSON.stringify(result, null, 2) + "\n");
  for (const stratum of [{ kind: "overall", ...score }, ...score.strata]) table.push({ sample: name, stratum: stratum.kind, tp: stratum.tp, fp: stratum.fp, fn: stratum.fn, recall: stratum.recall, precision: stratum.precision });
}
// The spike harness predates code hashes. For step-4 top-level parity use
// the production parent be6b126, retaining those code hashes and all fields.
const beforeDir = path.join(temporary, "production-before");
for (const file of ["extract-rust.pure.ts", "extract-swift.pure.ts", "line-reader.pure.ts", "tags.pure.ts"]) {
  fs.mkdirSync(beforeDir, { recursive: true });
  fs.writeFileSync(path.join(beforeDir, file), execFileSync("git", ["show", `be6b126:src/${file}`]));
}
const oldRust = (await import(pathToFileURL(path.join(beforeDir, "extract-rust.pure.ts")).href)).extractRustRecords;
const oldSwift = (await import(pathToFileURL(path.join(beforeDir, "extract-swift.pure.ts")).href)).extractSwiftRecords;
const parityResults = [];
for (const language of ["rust", "swift"]) {
  const files = language === "rust" ? inputs : corpusInputs("swift");
  const changes = [];
  for (const input of files) {
    const { methods, ...actual } = candidate.read(input.file, input.text, { language });
    const expected = (language === "rust" ? oldRust : oldSwift)(input.file, input.text);
    if (!isDeepStrictEqual(actual, expected)) changes.push({ file: input.file, before: expected, after: actual });
  }
  parityResults.push({ language, files: files.length, verdict: changes.length ? "FAIL" : "PASS", changes });
}
const metadata = { frozenRef: execFileSync("git", ["-C", sourceRepo, "rev-parse", ref], { encoding: "utf8" }).trim(), hashes, unmapped, dropped, regressions, parity: parityResults, table };
fs.writeFileSync(path.join(out, "summary.json"), JSON.stringify(metadata, null, 2) + "\n");
console.log(JSON.stringify(metadata, null, 2));
if (dropped.length || parityResults.some(r => r.verdict !== "PASS") || regressions.length) process.exitCode = 1;
