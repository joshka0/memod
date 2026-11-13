/** Run explicitly with node test/symbol-lines-plants.ts. Copies are preserved. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const repo = path.resolve(import.meta.dirname, "..");
const scratch = path.join(repo, "test-results/scratch");
fs.mkdirSync(scratch, { recursive: true });
fs.writeFileSync(path.join(scratch, ".gitignore"), "*\n");
const workspace = fs.mkdtempSync(path.join(scratch, "symbol-line-plants-"));
const graphSource = "nodes.set(symbolId(s.id), { id: symbolId(s.id), kind: \"symbol\", name: s.id, line: s.line, endLine: s.endLine });";
const plants = [
  { name: "end-off-by-one", file: "src/graph.pure.ts", before: "endLine: s.endLine });", after: "endLine: s.endLine + 1 });", test: "G223 inclusive closing brace" },
  { name: "doc-comment-in-span", file: "src/extract.pure.ts", before: "line: lineAt(source, stmt.start), endLine", after: "line: lineAt(source, doc?.start ?? stmt.start), endLine", test: "G224 ts separate one-line docs" },
  { name: "container-range-for-method", file: "src/graph.pure.ts", before: graphSource,
    after: 'const range = s.member ? symbols.find(t => !t.member && t.file === s.file && t.line <= s.line && t.endLine >= s.endLine) ?? s : s;\n    nodes.set(symbolId(s.id), { id: symbolId(s.id), kind: "symbol", name: s.id, line: range.line, endLine: range.endLine });', test: "G227 G228 Swift member bodies" },
  { name: "next-symbol-range", file: "src/graph.pure.ts", before: graphSource,
    after: 'const range = symbols.find(t => t.file === s.file && t.line > s.line) ?? s;\n    nodes.set(symbolId(s.id), { id: symbolId(s.id), kind: "symbol", name: s.id, line: range.line, endLine: range.endLine });', test: "G224 ts separate one-line docs" },
];
const evidence: unknown[] = [];
for (const plant of plants) {
  const dir = path.join(workspace, plant.name);
  fs.mkdirSync(dir);
  for (const folder of ["src", "test"]) fs.cpSync(path.join(repo, folder), path.join(dir, folder), { recursive: true });
  fs.copyFileSync(path.join(repo, "package.json"), path.join(dir, "package.json"));
  fs.symlinkSync(path.join(repo, "node_modules"), path.join(dir, "node_modules"), "dir");
  const args = ["--test", "--test-reporter=tap", `--test-name-pattern=${plant.test}`, "test/symbol-lines.test.ts"];
  const run = () => {
    const r = spawnSync(process.execPath, args, { cwd: dir, encoding: "utf8", timeout: 60_000 });
    assert.ifError(r.error);
    return r;
  };
  const green = run();
  fs.writeFileSync(path.join(dir, "before.tap"), green.stdout + green.stderr);
  assert.equal(green.status, 0, green.stdout + green.stderr);
  const file = path.join(dir, plant.file);
  const original = fs.readFileSync(file, "utf8");
  assert.equal(original.split(plant.before).length, 2, `unique mutation site: ${plant.name}`);
  fs.writeFileSync(file, original.replace(plant.before, plant.after));
  const red = run();
  fs.writeFileSync(path.join(dir, "after.tap"), red.stdout + red.stderr);
  assert.equal(red.status, 1, `plant escaped: ${plant.name}\n${red.stdout}\n${red.stderr}`);
  assert.match(red.stdout, /ERR_ASSERTION/, `must fail an assertion: ${plant.name}`);
  assert.doesNotMatch(red.stderr, /SyntaxError|ERR_MODULE_NOT_FOUND/);
  evidence.push({ plant: plant.name, test: plant.test, before: green.status, after: red.status, directory: dir });
  console.log(`${plant.name}: before=${green.status}, after=${red.status}`);
}
fs.writeFileSync(path.join(workspace, "evidence.json"), JSON.stringify(evidence, null, 2) + "\n");
console.log(`All four plants caught; preserved ${workspace}`);
