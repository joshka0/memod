import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const MEMOD = path.resolve(import.meta.dirname, "../src/main.ts");

export interface Ran {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

export function git(dir: string, ...args: string[]): string {
  const r = spawnSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...args],
    { cwd: dir, encoding: "utf8" },
  );
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout;
}

export function write(dir: string, files: Record<string, string>): void {
  for (const [name, text] of Object.entries(files)) {
    const full = path.join(dir, name);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, text);
  }
}

export function commitAll(dir: string, message: string): string {
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--allow-empty", "-m", message);
  return git(dir, "rev-parse", "HEAD").trim();
}

/** Creates a throwaway git repo holding `files`, committed once. The caller must call `cleanup`. */
export function makeRepo(files: Record<string, string>): { dir: string; cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "memod-test-"));
  git(dir, "init", "-q");
  write(dir, files);
  commitAll(dir, "initial");
  return { dir, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

export function memod(dir: string, ...args: string[]): Ran {
  const r = spawnSync("node", [MEMOD, ...args], { cwd: dir, encoding: "utf8" });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

export interface ParsedFinding {
  readonly file: string;
  readonly line: number;
  readonly rule: string;
  readonly message: string;
}

/** Parses `file:line  rule  message` lines from `memod lint`. */
export function findings(stdout: string): ParsedFinding[] {
  return stdout
    .split("\n")
    .map((l) => /^(\S+):(\d+)\s+(\S+)\s+(.*)$/.exec(l))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => ({ file: m[1]!, line: Number(m[2]), rule: m[3]!, message: m[4]! }));
}

export interface Group {
  signals: string[];
  symbols: { file: string; name: string }[];
  evidence: string[];
}

/** Parses `memod report` output: `[signals]`, indented `file:line  name` rows, indented `evidence:` rows. */
export function parseReport(stdout: string): Group[] {
  const groups: Group[] = [];
  for (const line of stdout.split("\n")) {
    const head = /^\[(.*)\]$/.exec(line);
    if (head) {
      groups.push({ signals: head[1]!.split(",").map((s) => s.trim()), symbols: [], evidence: [] });
      continue;
    }
    const g = groups.at(-1);
    if (!g) continue;
    const ev = /^\s+evidence: (.*)$/.exec(line);
    const row = /^\s+(\S+):\d+\s+(\S+)$/.exec(line);
    if (ev) g.evidence.push(ev[1]!);
    else if (row) g.symbols.push({ file: row[1]!, name: row[2]! });
  }
  return groups;
}


/** Like `memod`, with extra environment variables. */
export function memodEnv(dir: string, env: Record<string, string>, ...args: string[]): Ran {
  const r = spawnSync("node", [MEMOD, ...args], { cwd: dir, encoding: "utf8", env: { ...process.env, ...env } });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

/** Async variant of `memodEnv`, for tests that serve HTTP from the test process. */
export function memodEnvAsync(dir: string, env: Record<string, string>, ...args: string[]): Promise<Ran> {
  return new Promise((resolve, reject) => {
    const child = spawn("node", [MEMOD, ...args], { cwd: dir, env: { ...process.env, ...env } });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

export interface LoggedEvent {
  at: string;
  scope: string[];
  wholeRepo: boolean;
  durationMs: number;
  findings: { rule: string; file: string; line: number; symbol?: string; topic?: string; message: string }[];
  resolved: { rule: string; file: string; symbol?: string; topic?: string; outcome: string }[];
  exports: number;
  tagged: number;
}

export function eventLogPath(dir: string): string {
  return path.join(dir, ".git", "memod", "events.jsonl");
}

export function readEvents(dir: string): LoggedEvent[] {
  if (!fs.existsSync(eventLogPath(dir))) return [];
  return fs
    .readFileSync(eventLogPath(dir), "utf8")
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l) as LoggedEvent);
}
