#!/usr/bin/env node
/**
 * module: [[memod-recall-bench]]
 * boundary: io
 *
 * Measures how many planted duplicates memod's `duplicate-owner` lint catches, and how many decoys it flags by mistake.
 * One run: clone the target, a planter agent adds duplicates and decoys and writes an answer key,
 * a blind tagger agent adds `owns:` tags, then `memod lint --only` scores the result.
 * `--tagger index` tells the tagger to read every existing topic first: the best case.
 * `--tagger hook` gives the tagger only the text that `memod hook claude` prints after an edit: real use.
 * The target repo is never written to.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

const REPO = resolve(import.meta.dirname, "..");
const MEMOD_MAIN = join(REPO, "src/main.ts");
const BENCH_DIR = "packages/bench/src";
const AGENT_TIMEOUT_MS = 15 * 60_000;

const USAGE = `usage: node bench/recall.ts <target-repo> --model <model> [options]
  <target-repo>        git repo that already carries memod \`owns:\` tags (read only; its HEAD is cloned)
  --model <model>      model for both agents, as \`claude --model\` takes it (for example sonnet)
  --duplicates <N>     functions that duplicate an existing tagged export (default 6)
  --decoys <M>         look-alike functions with different behavior (default 4)
  --out <dir>          folder for the clone, key, logs and results (default: a new temp folder)
  --tagger <mode>      index: the tagger is told to read all topics first (default); hook: it sees only the edit hook's text
  --edits              hook mode: the tagger may change code and imports in the planted files, so it can reuse an owner
  --list               hook mode: the hook text also lists every existing owns tag
  --keep               keep <out>/clone after a successful run (a failed run always keeps it)`;

class UsageError extends Error {}

interface Options {
  readonly target: string;
  readonly model: string;
  readonly duplicates: number;
  readonly decoys: number;
  readonly out: string | undefined;
  readonly keep: boolean;
  readonly tagger: "index" | "hook";
  readonly edits: boolean;
  readonly list: boolean;
}

interface KeyRow {
  readonly file: string;
  readonly symbol: string;
  readonly kind: "duplicate" | "decoy";
  readonly difficulty: string;
  readonly originalFile: string;
  readonly originalSymbol: string;
  readonly originalTopic: string;
}

interface AgentRun {
  readonly costUsd: number | null;
  readonly durationMs: number | null;
}

function parseOptions(argv: readonly string[]): Options {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      allowPositionals: true,
      options: {
        model: { type: "string" },
        duplicates: { type: "string", default: "6" },
        decoys: { type: "string", default: "4" },
        out: { type: "string" },
        keep: { type: "boolean", default: false },
        tagger: { type: "string", default: "index" },
        edits: { type: "boolean", default: false },
        list: { type: "boolean", default: false },
      },
    });
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
  const { values, positionals } = parsed;
  if (positionals.length !== 1) throw new UsageError("expected exactly one <target-repo>");
  if (values.model === undefined || values.model === "") throw new UsageError("--model is required");
  const count = (name: string, text: string, min: number): number => {
    if (!/^\d+$/.test(text) || Number(text) < min) throw new UsageError(`--${name} must be an integer >= ${min}`);
    return Number(text);
  };
  const duplicates = count("duplicates", values.duplicates, 1);
  const decoys = count("decoys", values.decoys, 0);
  if (values.tagger !== "index" && values.tagger !== "hook") throw new UsageError("--tagger must be index or hook");
  if ((values.edits || values.list) && values.tagger !== "hook") throw new UsageError("--edits and --list need --tagger hook");
  return { target: resolve(positionals[0]!), model: values.model, duplicates, decoys, out: values.out === undefined ? undefined : resolve(values.out), keep: values.keep, tagger: values.tagger, edits: values.edits, list: values.list };
}

function run(cwd: string, cmd: string, args: readonly string[]): string {
  const r = spawnSync(cmd, [...args], { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} failed (exit ${r.status}): ${r.stderr}${r.error ?? ""}`);
  return r.stdout;
}

function plantPrompt(o: Options, keyPath: string): string {
  return `You are planting test data for a lint benchmark. The repo in the working folder has doc comments with \`owns: [[topic]]\` tags on exported symbols. Each tag names the behavior that export is the single owner of.

Create new files \`${BENCH_DIR}/*.ts\` (create the folder if needed) that hold exported functions:
- ${o.duplicates} DUPLICATES: each re-implements the behavior of one existing tagged export that lives in a DIFFERENT folder (for example a different package). Use a different name and a different shape (parameters, return type, style). Do not import the original or anything that imports it. Mix difficulty: about a third easy (same logic, renamed), a third medium (different signature or structure), a third hard (same behavior reached by a different algorithm or with an extra wrapper).
- ${o.decoys} DECOYS: each looks similar to an existing tagged export (similar name, domain, or shape) but does something different in behavior. Give each a difficulty by how convincing the resemblance is (easy, medium, hard).
Every function must be exported, complete and plausible production code. Spread them over at least two files. Use only \`export function\` or \`export const\` declarations for the planted functions.

Strict rules for the new files:
- No \`owns:\` tags, no \`module:\` header, and no comments at all that reveal intent, origin or the original. No doc comments.
- Do not edit, move or delete any existing file. Do not run git commit. Do not run memod.

Pick the originals by reading the repo, for example with grep -rn "owns:". Then write the answer key as a TSV file with the Write tool at this exact absolute path, outside the repo: ${keyPath}
The key has NO header line and one line per planted function, with these tab-separated columns:
file (repo-relative path of the new file), symbol (exported name), kind (duplicate or decoy), difficulty (easy, medium or hard), original file (repo-relative path of the original or look-alike target), original symbol, original topic (the slug inside [[...]] of that original's owns tag).
For a decoy, the original is the export it resembles. Make sure the key lists exactly ${o.duplicates} duplicate rows and ${o.decoys} decoy rows, and that every original topic really appears in an \`owns: [[...]]\` tag in the repo.
When done, reply with one short line.`;
}

function tagPrompt(files: readonly string[]): string {
  return `The repo in the working folder uses doc-comment intent tags. An exported symbol is tagged in its doc comment with a line \`owns: [[scope-thing]]\` (lowercase kebab slug). The tag names the one behavior this export is the single owner of. Two exports in different files with the same topic are flagged as duplicate owners by a lint, so a topic must be shared only when the two really implement the same behavior.

Tag every exported function or constant in these new files:
${files.map((f) => `- ${f}`).join("\n")}

Procedure:
1. Run \`grep -rn "owns:" --include='*.ts' --include='*.tsx' .\` (skip node_modules) to read the existing index of topics.
2. For each export, read what it does. Reuse an existing topic ONLY when the new function implements the same behavior as the export that owns that topic. A function that merely resembles one, or works in the same area, is different: invent a new topic slug for it, in the style of the existing slugs.
3. Add a doc comment above the export (or extend the one that is there) containing a line \`owns: [[topic]]\`, plus one short sentence on what the function does.

Rules: you may edit only doc comments in those files. Do not change code, imports, names or other files. Do not run git commit.
When done, reply with one short line.`;
}

/** What an agent sees in real use: the edit hook's text (src/cli.ts `claudeHook`) and nothing about the topic index. */
function hookPrompt(files: readonly string[], hookText: string, edits: boolean): string {
  return `You just added these files to the repo in the working folder as part of a feature:
${files.map((f) => `- ${f}`).join("\n")}

The edit hook reported:
${hookText}
Rules: ${edits ? "you may change those files as you would in your own feature work, imports included. Do not edit other files." : "you may edit only doc comments in those files. Do not change code, imports, names or other files."} Do not run git commit.
When done, reply with one short line.`;
}

function agent(o: Options, cwd: string, prompt: string, tools: string, extra: readonly string[], logPath: string): AgentRun {
  const args = [
    "-p",
    "--model", o.model,
    "--permission-mode", "acceptEdits",
    "--allowedTools", tools,
    "--no-session-persistence",
    "--output-format", "json",
    ...extra,
  ];
  const r = spawnSync("claude", args, { cwd, input: prompt, encoding: "utf8", timeout: AGENT_TIMEOUT_MS, maxBuffer: 256 * 1024 * 1024 });
  writeFileSync(logPath, `${r.stdout ?? ""}\n--- stderr ---\n${r.stderr ?? ""}`);
  if (r.error !== undefined) throw new Error(`claude failed to run (log ${logPath}): ${r.error.message}`);
  if (r.status !== 0) throw new Error(`claude exited ${r.status} (log ${logPath}): ${(r.stderr ?? "").slice(0, 500)}`);
  let result: { is_error?: boolean; result?: string; total_cost_usd?: number; duration_ms?: number };
  try {
    result = JSON.parse(r.stdout);
  } catch {
    throw new Error(`claude output was not JSON (log ${logPath}): ${r.stdout.slice(0, 300)}`);
  }
  if (result.is_error) throw new Error(`claude reported an error (log ${logPath}): ${result.result ?? ""}`);
  return { costUsd: result.total_cost_usd ?? null, durationMs: result.duration_ms ?? null };
}

/** Paths git reports as new or changed in the clone, as `git status --porcelain` prints them. */
function changedPaths(clone: string): string[] {
  return run(clone, "git", ["status", "--porcelain", "--untracked-files=all"])
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => l.slice(3));
}

function readKey(keyPath: string, clone: string, o: Options): KeyRow[] {
  if (!existsSync(keyPath)) throw new Error(`planter wrote no answer key at ${keyPath}`);
  const rows = readFileSync(keyPath, "utf8")
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((line, i): KeyRow => {
      const c = line.split("\t");
      if (c.length !== 7) throw new Error(`key line ${i + 1} has ${c.length} columns, expected 7: ${line}`);
      const [file, symbol, kind, difficulty, originalFile, originalSymbol, originalTopic] = c.map((x) => x.trim()) as [string, string, string, string, string, string, string];
      if (kind !== "duplicate" && kind !== "decoy") throw new Error(`key line ${i + 1}: kind must be duplicate or decoy, got "${kind}"`);
      return { file, symbol, kind, difficulty, originalFile, originalSymbol, originalTopic };
    });
  const dup = rows.filter((r) => r.kind === "duplicate").length;
  if (dup !== o.duplicates || rows.length - dup !== o.decoys)
    throw new Error(`key holds ${dup} duplicates and ${rows.length - dup} decoys, expected ${o.duplicates} and ${o.decoys}`);
  const index = run(clone, "git", ["grep", "-h", "-o", "-E", "owns: *\\[\\[[a-z0-9-]+\\]\\]"]);
  for (const r of rows) {
    if (!r.file.startsWith(`${BENCH_DIR}/`)) throw new Error(`key row ${r.symbol}: file ${r.file} is outside ${BENCH_DIR}/`);
    if (!existsSync(join(clone, r.file))) throw new Error(`key row ${r.symbol}: file ${r.file} does not exist`);
    if (!index.includes(`[[${r.originalTopic}]]`)) throw new Error(`key row ${r.symbol}: original topic ${r.originalTopic} has no owns tag in the repo`);
  }
  return rows;
}

/** The topic in the `owns:` tag of the doc comment right above the exported `symbol`, or null. */
function chosenTopic(source: string, symbol: string): string | null {
  const decl = new RegExp(`^export\\s+(?:async\\s+)?(?:function\\*?|const|let|class)\\s+${symbol}\\b`, "m").exec(source);
  if (decl === null) return null;
  const before = source.slice(0, decl.index).trimEnd();
  if (!before.endsWith("*/")) return null;
  const comment = before.slice(before.lastIndexOf("/**"));
  return /owns:\s*\[\[([a-z0-9-]+)\]\]/.exec(comment)?.[1] ?? null;
}

/** Source with comments and blanks removed, to compare code before and after the tagger. */
function codeOnly(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1").replace(/\s+/g, " ").trim();
}

function main(argv: readonly string[]): number {
  let parsedOptions: Options;
  try {
    parsedOptions = parseOptions(argv);
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    console.error(`${e.message}\n${USAGE}`);
    return 2;
  }
  const o = { ...parsedOptions, out: parsedOptions.out ?? mkdtempSync(join(tmpdir(), "memod-recall-")) };
  if (!existsSync(join(o.target, ".git"))) {
    console.error(`${o.target} is not a git repository root\n${USAGE}`);
    return 2;
  }

  mkdirSync(o.out, { recursive: true });
  const clone = join(o.out, "clone");
  const keyPath = join(o.out, "key.tsv");
  if (existsSync(clone) || existsSync(keyPath)) throw new Error(`${o.out} already holds a clone or key; pass a new --out`);
  const notes: string[] = [];
  let ok = false;

  try {
    run(o.target, "git", ["rev-parse", "--verify", "HEAD"]);
    run(o.out, "git", ["clone", "--local", "--no-checkout", o.target, clone]);
    run(clone, "git", ["checkout", "HEAD"]);
    const targetCommit = run(clone, "git", ["rev-parse", "HEAD"]).trim();
    if (changedPaths(o.target).length > 0) notes.push("target has uncommitted changes; the clone holds HEAD only");

    const readTools = "Read Grep Glob Bash(grep:*) Bash(ls:*)";
    const planted = agent(o, clone, plantPrompt(o, keyPath), `${readTools} Write Edit Bash(mkdir:*)`, ["--add-dir", o.out], join(o.out, "planter.json"));
    const strays = changedPaths(clone).filter((p) => !p.startsWith(`${BENCH_DIR}/`));
    if (strays.length > 0) throw new Error(`planter changed files outside ${BENCH_DIR}/: ${strays.join(", ")}`);
    const key = readKey(keyPath, clone, o);
    const files = [...new Set(key.map((r) => r.file))].sort();
    const before = new Map(files.map((f) => [f, readFileSync(join(clone, f), "utf8")]));

    // The real hook text per planted file. The clone has no node_modules, so the memod path in it points at this checkout.
    const hookText = files
      .map((f) => {
        const r = spawnSync("node", [MEMOD_MAIN, "hook", "claude"], { cwd: clone, encoding: "utf8", input: JSON.stringify({ tool_input: { file_path: join(clone, f) } }), env: { ...process.env, CLAUDE_PROJECT_DIR: clone } });
        if (r.status !== 0 || r.stdout === "") throw new Error(`memod hook claude printed nothing for ${f}: ${r.stderr.slice(0, 500)}`);
        return (JSON.parse(r.stdout) as { hookSpecificOutput: { additionalContext: string } }).hookSpecificOutput.additionalContext;
      })
      .join("\n")
      .replaceAll("node_modules/.bin/memod", `node ${MEMOD_MAIN}`);
    const topicList = o.list ? `\nExisting owns tags in the repo:\n${run(clone, "git", ["grep", "-n", "-E", "owns: \\[\\[", "--", "*.ts", "*.tsx"])}` : "";
    const tagged = agent(o, clone, o.tagger === "hook" ? hookPrompt(files, hookText + topicList, o.edits) : tagPrompt(files), `${readTools} Edit${o.tagger === "hook" ? " Bash(node:*)" : ""}`, [], join(o.out, "tagger.json"));
    const strays2 = changedPaths(clone).filter((p) => !p.startsWith(`${BENCH_DIR}/`));
    if (strays2.length > 0) throw new Error(`tagger changed files outside ${BENCH_DIR}/: ${strays2.join(", ")}`);
    for (const f of files)
      if (!o.edits && codeOnly(before.get(f)!) !== codeOnly(readFileSync(join(clone, f), "utf8"))) notes.push(`tagger changed code in ${f}`);

    const lint = spawnSync("node", [MEMOD_MAIN, "lint", "--only", ...files], { cwd: clone, encoding: "utf8" });
    writeFileSync(join(o.out, "lint.txt"), lint.stdout);
    // A crash also exits 1, so a clean run must be silent and a finding run must print findings.
    if (lint.stderr !== "" || (lint.status === 0) !== (lint.stdout === "") || (lint.status !== 0 && lint.status !== 1))
      throw new Error(`memod lint did not run cleanly (exit ${lint.status}): ${lint.stderr.slice(0, 500)}`);
    const findings = lint.stdout.split("\n").filter((l) => l !== "");
    const duplicateOwner = (row: KeyRow): { topic: string } | null => {
      for (const l of findings) {
        const m = /^(\S+?):\d+ {2}duplicate-owner {2}(\S+) owns \[\[([a-z0-9-]+)\]\]/.exec(l);
        if (m !== null && m[1] === row.file && m[2] === row.symbol) return { topic: m[3]! };
      }
      return null;
    };

    const header = ["kind", "difficulty", "file", "symbol", "expected_topic", "chosen_topic", "result"];
    const table = key.map((r) => {
      const topic = chosenTopic(readFileSync(join(clone, r.file), "utf8"), r.symbol);
      const hit = duplicateOwner(r);
      let result: string;
      // With --edits the tagger can fix the duplicate at once: the planted file then imports the original symbol.
      const reused = new RegExp(`import[^;]*\\b${r.originalSymbol}\\b[^;]*from`).test(readFileSync(join(clone, r.file), "utf8"));
      if (r.kind === "duplicate") result = reused ? "reused" : hit === null ? (topic === null ? "missed-untagged" : "missed") : hit.topic === r.originalTopic ? "caught" : "wrong-topic";
      else result = hit === null ? "clean" : "false-positive";
      return [r.kind, r.difficulty, r.file, r.symbol, r.kind === "duplicate" ? r.originalTopic : "-", topic ?? "-", result];
    });
    const resultPath = join(o.out, "result.tsv");
    writeFileSync(resultPath, [header, ...table].map((c) => c.join("\t")).join("\n") + "\n");

    const caught = table.filter((r) => r[6] === "caught" || r[6] === "reused").length;
    const falsePositives = table.filter((r) => r[6] === "false-positive").length;
    const summary = {
      recall: Number((caught / o.duplicates).toFixed(3)),
      caught,
      duplicates: o.duplicates,
      false_positives: falsePositives,
      decoys: o.decoys,
      model: o.model,
      tagger: o.tagger,
      edits: o.edits,
      list: o.list,
      reused: table.filter((r) => r[6] === "reused").length,
      memod_commit: run(REPO, "git", ["rev-parse", "--short", "HEAD"]).trim(),
      target_commit: targetCommit,
      target: o.target,
      date: new Date().toISOString().slice(0, 10),
      cost_usd: planted.costUsd === null && tagged.costUsd === null ? null : (planted.costUsd ?? 0) + (tagged.costUsd ?? 0),
      agent_seconds: Math.round(((planted.durationMs ?? 0) + (tagged.durationMs ?? 0)) / 1000),
      notes,
    };
    writeFileSync(join(o.out, "summary.json"), JSON.stringify(summary) + "\n");
    console.log(JSON.stringify(summary));
    console.log(`result: ${resultPath}`);
    ok = true;
    return 0;
  } finally {
    // A failed run keeps its clone, so you can see what the agents did.
    if (!o.keep && ok) rmSync(clone, { recursive: true, force: true });
    if (!ok) console.error(`clone kept for inspection: ${clone}`);
  }
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (e) {
  console.error(`recall bench failed: ${(e as Error).message}`);
  process.exitCode = 1;
}
