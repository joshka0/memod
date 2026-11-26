import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { warmCarryContext } from "../src/carry.ts";
import { CARRY_MAX_BYTES } from "../src/carry.pure.ts";
import { git, makeRepo, memod, write } from "./support.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const MAIN = path.join(ROOT, "src/main.ts");
const ENCODER = new TextEncoder();
const byteLength = (text: string) => ENCODER.encode(text).length;

const repos: { dir: string; cleanup: () => void }[] = [];
function repoWith(files: Record<string, string>) {
  const repo = makeRepo(files);
  repos.push(repo);
  return repo;
}
after(() => repos.forEach((r) => r.cleanup()));

function runClaudeHook(
  dir: string,
  file: string,
  extra: { readonly session_id?: string; readonly symbol?: string; readonly start_line?: number; readonly end_line?: number } = {},
) {
  const tool_input: Record<string, unknown> = { file_path: path.join(dir, file) };
  if (extra.symbol !== undefined) tool_input.symbol = extra.symbol;
  if (extra.start_line !== undefined) tool_input.start_line = extra.start_line;
  if (extra.end_line !== undefined) tool_input.end_line = extra.end_line;
  const payload: Record<string, unknown> = { tool_input };
  if (extra.session_id !== undefined) payload.session_id = extra.session_id;
  const r = spawnSync("node", [MAIN, "hook", "claude"], {
    input: JSON.stringify(payload),
    encoding: "utf8",
    env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
    cwd: os.tmpdir(),
  });
  const parsed = r.stdout === "" ? undefined : (JSON.parse(r.stdout) as { hookSpecificOutput: { hookEventName: string; additionalContext: string } });
  return {
    status: r.status,
    stdout: r.stdout,
    stderr: r.stderr,
    eventName: parsed?.hookSpecificOutput.hookEventName,
    additionalContext: parsed?.hookSpecificOutput.additionalContext ?? "",
  };
}

function memodDir(dir: string): string {
  return path.join(git(dir, "rev-parse", "--absolute-git-dir").trim(), "memod");
}

describe("memod hook claude: first-edit carry context", () => {
  it("emits direct and 1-hop uses carry tags on first edit in a session, excludes 2-hop, and dedupes repeat edits", () => {
    const repo = repoWith({
      "src/caller.ts": [
        'import { middle } from "./middle.ts";',
        "/**",
        " * owns: [[x-carry-caller]]",
        " * decided: caller streams chunks because responses exceed 10MB",
        " */",
        "export function entry() { return middle(); }",
      ].join("\n"),
      "src/middle.ts": [
        'import { leaf } from "./leaf.ts";',
        "/**",
        " * owns: [[x-carry-middle]]",
        " * premise: 5501+2",
        " */",
        "export function middle() { return leaf(); }",
      ].join("\n"),
      "src/leaf.ts": [
        'import { twoHop } from "./twohop.ts";',
        "/**",
        " * owns: [[x-carry-leaf]]",
        " * verified: leaf-check",
        " * decided: leaf buffers 4KB because syscalls dominate small writes",
        " */",
        "export function leaf() { return twoHop(); }",
      ].join("\n"),
      "src/twohop.ts": [
        "/**",
        " * owns: [[x-carry-twohop]]",
        " * decided: two-hop detail must stay hidden because carry is 1-hop only",
        " */",
        "export function twoHop() { return 42; }",
      ].join("\n"),
      "memod.checks.json": JSON.stringify({ "leaf-check": { run: "true", covered: {} } }),
    });
    assert.equal(memod(repo.dir, "verify", "leaf-check").status, 0);
    git(repo.dir, "add", "-A");
    git(repo.dir, "commit", "-q", "-m", "verified");
    assert.equal(memod(repo.dir, "lint").status, 0);

    // Edit middle.ts without breaking any lint rule
    write(repo.dir, {
      "src/middle.ts": [
        'import { leaf } from "./leaf.ts";',
        "/**",
        " * owns: [[x-carry-middle]]",
        " * premise: 5501+2",
        " */",
        "export function middle() { return leaf() + 0; }",
      ].join("\n"),
    });

    // 1st edit to (sess-1, src/middle.ts): emits direct + 1-hop uses + 1-hop used-by
    const first = runClaudeHook(repo.dir, "src/middle.ts", { session_id: "sess-1" });
    assert.equal(first.status, 0, first.stderr);
    assert.equal(first.eventName, "PostToolUse");
    assert.match(first.additionalContext, /^memod carry \(src\/middle\.ts\):/);
    assert.match(first.additionalContext, /- premise \[middle\]: 5501\+2/);
    assert.match(first.additionalContext, /- verified \[uses src\/leaf\.ts#leaf\]: leaf-check/);
    assert.match(first.additionalContext, /- decided \[uses src\/leaf\.ts#leaf\]: leaf buffers 4KB/);
    assert.match(first.additionalContext, /- decided \[used-by src\/caller\.ts#entry\]: caller streams chunks/);
    assert.doesNotMatch(first.additionalContext, /two-hop detail/);
    assert.ok(byteLength(first.additionalContext) <= CARRY_MAX_BYTES);

    // Session state persisted under <git dir>/memod/carry-sessions.json
    const stateFile = path.join(memodDir(repo.dir), "carry-sessions.json");
    assert.ok(fs.existsSync(stateFile));

    // 2nd edit to same (sess-1, src/middle.ts): completely silent (no spam!)
    const repeat = runClaudeHook(repo.dir, "src/middle.ts", { session_id: "sess-1" });
    assert.equal(repeat.status, 0, repeat.stderr);
    assert.equal(repeat.stdout, "");

    // 1st edit to a DIFFERENT file in the same session (sess-1, src/caller.ts): emits carry
    const otherFile = runClaudeHook(repo.dir, "src/caller.ts", { session_id: "sess-1" });
    assert.equal(otherFile.status, 0, otherFile.stderr);
    assert.match(otherFile.additionalContext, /^memod carry \(src\/caller\.ts\):/);
    assert.match(otherFile.additionalContext, /- decided \[entry\]: caller streams chunks/);
    assert.match(otherFile.additionalContext, /- premise \[uses src\/middle\.ts#middle\]: 5501\+2/);

    // 1st edit to src/middle.ts in a NEW session (sess-2): emits carry again
    const newSession = runClaudeHook(repo.dir, "src/middle.ts", { session_id: "sess-2" });
    assert.equal(newSession.status, 0, newSession.stderr);
    assert.match(newSession.additionalContext, /^memod carry \(src\/middle\.ts\):/);
    assert.match(newSession.additionalContext, /- premise \[middle\]: 5501\+2/);
  });

  it("stays completely silent on clean untagged routine files even on first edit in a session", () => {
    const repo = repoWith({
      "src/routine.ts": 'import { helper } from "./helper.ts";\n/**\n * owns: [[x-plain-entry]]\n */\nexport function run() { return helper(); }\n',
      "src/helper.ts": "/**\n * owns: [[x-plain-step]]\n */\nexport function helper() { return 1; }\n",
    });
    assert.equal(memod(repo.dir, "lint").status, 0);

    const r = runClaudeHook(repo.dir, "src/routine.ts", { session_id: "sess-routine" });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "");
  });

  it("combines lint findings with carry context on first edit and keeps lint findings alone on repeat edit", () => {
    const repo = repoWith({
      "src/dep.ts": [
        "/**",
        " * owns: [[x-combo-dep]]",
        " * decided: keep sync because hook runs inline",
        " */",
        "export function dep() { return 1; }",
      ].join("\n"),
      "src/edit.ts": 'import { dep } from "./dep.ts";\nexport function broken() { return dep(); }\n',
    });
    assert.equal(memod(repo.dir, "lint").status, 0);

    // Edit src/edit.ts so untagged-export fires alongside 1-hop carry from src/dep.ts
    write(repo.dir, {
      "src/edit.ts": 'import { dep } from "./dep.ts";\nexport function broken() { return dep() + 1; }\n',
    });

    const first = runClaudeHook(repo.dir, "src/edit.ts", { session_id: "sess-combo" });
    assert.equal(first.status, 0, first.stderr);
    assert.equal(first.eventName, "PostToolUse");
    assert.match(first.additionalContext, /untagged-export/);
    assert.match(first.additionalContext, /memod carry \(src\/edit\.ts\):/);
    assert.match(first.additionalContext, /keep sync because hook runs inline/);

    // Repeat edit in same session: lint finding stays, carry block is NOT repeated
    const second = runClaudeHook(repo.dir, "src/edit.ts", { session_id: "sess-combo" });
    assert.equal(second.status, 0, second.stderr);
    assert.match(second.additionalContext, /untagged-export/);
    assert.doesNotMatch(second.additionalContext, /memod carry/);
  });

  it("handles missing session_id cleanly without crashing or polluting carry-sessions.json", () => {
    const repo = repoWith({
      "src/tagged.ts": [
        "/**",
        " * owns: [[x-nosess-tagged]]",
        " * decided: keep silent without session id because sessionless callers cannot dedupe",
        " */",
        "export function tagged() { return 1; }",
      ].join("\n"),
    });
    assert.equal(memod(repo.dir, "lint").status, 0);

    const r = runClaudeHook(repo.dir, "src/tagged.ts");
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "");
    assert.equal(fs.existsSync(path.join(memodDir(repo.dir), "carry-sessions.json")), false);
  });

  it("caps huge carry blocks under 500 bytes end-to-end with (+N more; run `memod history ...`) trailer", () => {
    const many = Array.from({ length: 12 }, (_, i) =>
      [
        "/**",
        ` * owns: [[x-huge-item-${i}]]`,
        ` * decided: invariant ${i} keeps strict bounds because downstream parser rejects overflow case ${i}`,
        " */",
        `export function fn${i}() { return ${i}; }`,
      ].join("\n"),
    ).join("\n");
    const repo = repoWith({ "src/huge.ts": many });
    assert.equal(memod(repo.dir, "lint").status, 0);

    const r = runClaudeHook(repo.dir, "src/huge.ts", { session_id: "sess-huge" });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(byteLength(r.additionalContext) <= CARRY_MAX_BYTES, `got ${byteLength(r.additionalContext)} bytes`);
    assert.match(r.additionalContext, /\(\+\d+ more; run `memod history src\/huge\.ts`\)$/);
  });
});

describe("warm-cache carry benchmark", () => {
  it("stays under 100 ms p95 latency and <= 500 bytes median on a 60-file warm cache", async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 60; i++) {
      const imp = i > 0 ? `import { fn${i - 1} } from "./m${i - 1}.ts";\n` : "";
      const body = i > 0 ? `return fn${i - 1}() + ${i};` : `return ${i};`;
      const decided = i % 3 === 0 ? ` * decided: module ${i} stays deterministic because replay checks compare hashes\n` : "";
      const premise = i % 5 === 0 ? ` * premise: ${1000 + i}+1\n` : "";
      files[`src/m${i}.ts`] = `${imp}/**\n * owns: [[x-bench-mod-${i}]]\n${decided}${premise} */\nexport function fn${i}(): number { ${body} }\n`;
    }
    const repo = repoWith(files);
    assert.equal(memod(repo.dir, "lint").status, 0);

    const dir = memodDir(repo.dir);
    const prevCwd = process.cwd();
    process.chdir(repo.dir);
    const durationsMs: number[] = [];
    const sizesBytes: number[] = [];
    try {
      // Prime parserId and JIT once before measuring warm-cache steady state
      await warmCarryContext(dir, { file: "src/m0.ts" }, "bench-warmup");
      for (let i = 0; i < 40; i++) {
        const file = `src/m${(i * 3) % 60}.ts`;
        const t0 = performance.now();
        const out = await warmCarryContext(dir, { file }, `bench-session-${i}`);
        durationsMs.push(performance.now() - t0);
        if (out !== "") sizesBytes.push(byteLength(out));
      }
    } finally {
      process.chdir(prevCwd);
    }

    durationsMs.sort((a, b) => a - b);
    sizesBytes.sort((a, b) => a - b);
    const p95 = durationsMs[Math.min(durationsMs.length - 1, Math.floor(durationsMs.length * 0.95))]!;
    const medianBytes = sizesBytes[Math.floor(sizesBytes.length / 2)]!;
    assert.ok(sizesBytes.length > 0, "benchmark must exercise non-empty carry blocks");
    assert.ok(medianBytes <= CARRY_MAX_BYTES, `median carry ${medianBytes} bytes > ${CARRY_MAX_BYTES}`);
    assert.ok(p95 < 100, `warm-cache carry p95 ${p95.toFixed(2)} ms >= 100 ms`);
  });
});
