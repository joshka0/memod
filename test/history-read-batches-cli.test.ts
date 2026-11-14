import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import type { Graph } from "../src/graph.pure.ts";
import { change, changed, history, historyGraph, symbolChanges } from "./code-hash-history-support.ts";
import { inRepo } from "./graph-test-support.ts";
import { git } from "./support.ts";

// Expectations come from G239-G241, independently of readObjects' implementation.
// Scratch repositories and wrapper logs are retained for inspection.
const file = "src/a.ts";
const source = (body: number, version?: number) => `/**\n * owns: [[x-g]]\n${version === undefined ? "" : ` * decided: v${version} because x\n`} */\nexport function g() {\n  return ${body};\n}\n`;
const head = (dir: string) => git(dir, "rev-parse", "HEAD").trim();
const shorts = (shas: string[]) => shas.map((sha) => sha.slice(0, 7)).sort();
const listed = (stdout: string) => [...stdout.matchAll(/^\d{4}-\d\d-\d\d ([a-f0-9]{7}) /gm)].map((m) => m[1]!).sort();

/** Log the input verbatim as one JSON string per call; never deduplicate it. */
function loggingGit() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "memod-git-reads-"));
  const log = path.join(dir, "batch-inputs.jsonl");
  const real = (process.env.PATH ?? "").split(path.delimiter).map((entry) => path.resolve(entry, "git")).find((candidate) => {
    try { fs.accessSync(candidate, fs.constants.X_OK); return true; } catch { return false; }
  });
  assert.ok(real, "real git is on PATH before the wrapper is installed");
  const wrapper = path.join(dir, "git");
  fs.writeFileSync(wrapper, `#!${process.execPath}
const fs = require("node:fs");
const { spawnSync } = require("node:child_process");
const args = process.argv.slice(2);
let result;
if (args[0] === "cat-file" && args[1] === "--batch") {
  const input = fs.readFileSync(0);
  fs.appendFileSync(process.env.MEMOD_BATCH_LOG, JSON.stringify(input.toString("utf8")) + "\\n");
  result = spawnSync(process.env.MEMOD_REAL_GIT, args, { input, stdio: ["pipe", "inherit", "inherit"] });
} else {
  result = spawnSync(process.env.MEMOD_REAL_GIT, args, { stdio: "inherit" });
}
if (result.error) throw result.error;
process.exit(result.status ?? 1);
`, { mode: 0o755 });
  const env = { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH ?? ""}`, MEMOD_REAL_GIT: real, MEMOD_BATCH_LOG: log };
  const inputs = () => fs.readFileSync(log, "utf8").trimEnd().split("\n").map((line) => JSON.parse(line) as string);
  const calls = () => inputs().map((input) => input.trimEnd().split("\n"));
  return { wrapper, env, inputs, calls };
}

function loggedCLI(dir: string, logger: ReturnType<typeof loggingGit>, ...args: string[]) {
  const result = spawnSync(process.execPath, [path.resolve(import.meta.dirname, "../src/main.ts"), ...args], {
    cwd: dir, env: logger.env, encoding: "utf8", timeout: 15_000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.stderr, "");
  return result.stdout;
}

describe("reading distinct file versions in batches through the real CLI", () => {
  it("G239: six body changes read each blob exactly once; the logger preserves repeats", () => inRepo({ [file]: source(1) }, (dir) => {
    const commits = [head(dir)];
    for (let k = 2; k <= 6; k++) commits.push(change(dir, file, source(k), `body ${k}`));
    const blobs = commits.map((sha) => git(dir, "rev-parse", `${sha}:${file}`).trim());
    assert.equal(new Set(blobs).size, 6, "fixture has six distinct blobs");

    const probe = loggingGit();
    const input = `${blobs[0]}\n${blobs[0]}\n`;
    const repeated = spawnSync(probe.wrapper, ["cat-file", "--batch"], { cwd: dir, env: probe.env, input, encoding: "utf8" });
    const direct = spawnSync(probe.env.MEMOD_REAL_GIT, ["cat-file", "--batch"], { cwd: dir, input, encoding: "utf8" });
    assert.ifError(repeated.error);
    assert.ifError(direct.error);
    assert.equal(repeated.status, 0, repeated.stderr);
    assert.equal(direct.status, 0, direct.stderr);
    assert.equal(repeated.stdout, direct.stdout, "wrapper forwards the same input to real git");
    assert.deepEqual(probe.inputs(), [input], "two identical requests remain two log entries in the call");
    assert.deepEqual(probe.calls().flat(), [blobs[0], blobs[0]]);

    const logger = loggingGit();
    const graph = JSON.parse(loggedCLI(dir, logger, "graph", "--history")) as Graph;
    const requested = logger.calls().flat().filter((spec) => spec !== "0");
    assert.equal(requested.length, 6, "git receives exactly six blob requests, including repeats");
    assert.deepEqual(requested.slice().sort(), blobs.slice().sort());
    for (const sha of commits) assert.deepEqual(changed(graph, sha), symbolChanges(file, "g"));
  }));

  it("G240: all 70 versions keep their exact tag deltas across the 64-object boundary", () => inRepo({ [file]: source(1, 1) }, (dir) => {
    const commits = [head(dir)];
    for (let k = 2; k <= 70; k++) commits.push(change(dir, file, source(1, k), `version ${k}`));
    const blobs = commits.map((sha) => git(dir, "rev-parse", `${sha}:${file}`).trim());
    assert.equal(new Set(blobs).size, 70);
    const logger = loggingGit();
    const stdout = loggedCLI(dir, logger, "history", `${file}:g`);
    assert.deepEqual(listed(stdout), shorts(commits));
    assert.match(stdout, /^src\/a\.ts:g: 70 commits changed it \(code or tags\), 70 changed its tags\n/);
    assert.doesNotMatch(stdout, /worktree/);
    const versionCalls = logger.calls().filter((call) => call.some((spec) => blobs.includes(spec)));
    assert.equal(versionCalls.length, 2, "70 versions require two object calls");
    for (const call of versionCalls) assert.ok(call.length <= 64, `call has ${call.length} objects`);
    assert.deepEqual(versionCalls.flat().filter((spec) => spec !== "0").sort(), blobs.slice().sort());

    const graph = historyGraph(dir);
    for (const sha of commits) assert.deepEqual(changed(graph, sha), symbolChanges(file, "g"));
    const deltas = (sha: string) => {
      const block = stdout.split("\n\n").find((part) => part.includes(` ${sha.slice(0, 7)} `));
      assert.ok(block, `history block for ${sha}`);
      return block.split("\n").filter((line) => /^  g  [+-] /.test(line));
    };
    for (let k = 2; k <= 70; k++) assert.deepEqual(deltas(commits[k - 1]!), [
      `  g  - decided: v${k - 1} because x`,
      `  g  + decided: v${k} because x`,
    ], `commit ${k} has only its specified tag delta`);
    assert.deepEqual(deltas(commits[0]!), [
      "  g  + owns: [[x-g]]",
      "  g  + decided: v1 because x",
    ], "G240: commit 1 adds both tags and has no other tag line");
  }));

  it("G241: restoring the first blob still lists all three body changes", () => inRepo({ [file]: source(1) }, (dir) => {
    const commits = [head(dir), change(dir, file, source(2), "body 2"), change(dir, file, source(1), "body 1 returns")];
    const blobs = commits.map((sha) => git(dir, "rev-parse", `${sha}:${file}`).trim());
    assert.equal(blobs[0], blobs[2], "third commit reuses the first blob");
    assert.notEqual(blobs[0], blobs[1]);
    const stdout = history(dir, `${file}:g`);
    assert.deepEqual(listed(stdout), shorts(commits));
    assert.doesNotMatch(stdout, /worktree/);
    const graph = historyGraph(dir);
    for (const sha of commits) assert.deepEqual(changed(graph, sha), symbolChanges(file, "g"));
  }));
});
