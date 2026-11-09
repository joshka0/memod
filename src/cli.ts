/**
 * module: [[memod-cli]]
 * boundary: io
 */
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import type { Extracted } from "./extract.pure.ts";
import { lint, requiresTags } from "./lint.pure.ts";
import { suggestAbstractions } from "./report.pure.ts";
import { type LintEvent, previousFindings, resolveFindings, summarize } from "./stats.pure.ts";
import { lintSpan } from "./telemetry.pure.ts";
import type { CommitTouch, Finding, Index, MemoRef } from "./types.ts";
import { toArchifyCandidate } from "./view.pure.ts";

const USAGE = `usage:
  memod lint [--base <ref>] [--only <file>...]
                                check owners, premises, boundaries; exit 1 on a finding
                                --only prints findings in those files; the whole repo is still indexed
  memod report                  suggest places to abstract; always exit 0
  memod view <title> <output>   print an Archify architecture candidate as JSON
  memod stats                   summarize this clone's lint event log
  memod hook claude             Claude Code PostToolUse hook: report findings in the edited file; always exit 0
  memod hook pre-commit         git pre-commit hook: exit 1 on a finding in a staged source file

Each lint run appends an event to <git common dir>/memod/events.jsonl.
Lint runs in one worktree wait for each other.
Set MEMOD_OTLP_ENDPOINT (for example http://100.103.21.53:4318) to also send one span per run.`;

/** Every language oxc-parser reads, plus Zig. */
const SOURCE = ["*.ts", "*.tsx", "*.mts", "*.cts", "*.js", "*.jsx", "*.mjs", "*.cjs", "*.zig"];

function git(...args: string[]): string {
  return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function lines(text: string): string[] {
  return text.split("\n").filter((l) => l !== "");
}

/** Splits `git -z` output. */
function zlines(text: string): string[] {
  return text.split("\0").filter((l) => l !== "");
}

/** The modules whose code decides the records of a file; the cache key holds their hash. */
const PARSER_MODULES = ["extract.pure", "extract-zig.pure", "tags.pure"];

/** Hash of the modules that make records and the oxc-parser version, so records made by another parser are never reused. */
function parserId(): string {
  const self = fileURLToPath(import.meta.url);
  const ext = self.slice(self.lastIndexOf(".")); // .ts from src, .js from dist
  const hash = createHash("sha256");
  for (const m of PARSER_MODULES) hash.update(m).update(readFileSync(join(dirname(self), m + ext)));
  hash.update(readFileSync(createRequire(import.meta.url).resolve("oxc-parser/package.json")));
  return hash.digest("hex").slice(0, 16);
}

interface IndexCache {
  readonly parser: string;
  /** `<path>\0<blob id>` -> the file's records. */
  readonly entries: Readonly<Record<string, Extracted>>;
}

function readCache(file: string, parser: string): IndexCache["entries"] {
  try {
    const cache = JSON.parse(readFileSync(file, "utf8")) as IndexCache;
    return cache.parser === parser ? cache.entries : {};
  } catch {
    return {}; // no cache yet, or a torn one
  }
}

/**
 * Indexes every source file in the worktree. With `cacheDir`, a tracked file that git reports unchanged against its index entry reuses the records cached for its path and blob id; every other file is read and parsed. A tracked file deleted from the worktree is left out.
 * decided: the cache is keyed by git blob id, not by size and mtime, because git's index detects same-size edits within one clock tick; a stale record would count a resolution with no fix (2026-11-09)
 * decided: the parser loads only when a file needs parsing, because loading oxc-parser costs up to a second on this fleet's busy Macs
 */
async function buildIndex(cacheDir?: string): Promise<Index> {
  const blobs = new Map<string, string>();
  for (const l of zlines(git("ls-files", "-z", "--stage", "--", ...SOURCE))) {
    const tab = l.indexOf("\t");
    blobs.set(l.slice(tab + 1), l.split(" ")[1]!); // `<mode> <blob> <stage>\t<path>`; a conflicted path is also in `modified`
  }
  const modified = new Set(zlines(git("diff", "-z", "--relative", "--name-only", "--", ...SOURCE)));
  const files = [...blobs.keys(), ...zlines(git("ls-files", "-z", "--others", "--exclude-standard", "--", ...SOURCE))];
  const cacheFile = cacheDir === undefined ? undefined : join(cacheDir, "index-cache.json");
  const parser = cacheFile === undefined ? "" : parserId();
  const cached = cacheFile === undefined ? {} : readCache(cacheFile, parser);
  const next: Record<string, Extracted> = {};
  let parse: ((file: string, text: string) => Extracted) | undefined;
  const extracted: Extracted[] = [];
  for (const file of files) {
    const blob = modified.has(file) ? undefined : blobs.get(file);
    const key = blob === undefined ? undefined : `${file}\0${blob}`;
    let records = key === undefined ? undefined : cached[key];
    if (records === undefined) {
      let text: string;
      try {
        text = readFileSync(file, "utf8");
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") continue; // deleted from the worktree
        throw e;
      }
      if (parse === undefined) {
        const [{ extractRecords }, { extractZigRecords }] = await Promise.all([import("./extract.pure.ts"), import("./extract-zig.pure.ts")]);
        parse = (f, t) => (f.endsWith(".zig") ? extractZigRecords : extractRecords)(f, t);
      }
      records = parse(file, text);
    }
    if (key !== undefined) next[key] = records;
    extracted.push(records);
  }
  if (cacheFile !== undefined) {
    try {
      writeFileSync(`${cacheFile}.${process.pid}`, JSON.stringify({ parser, entries: next } satisfies IndexCache));
      renameSync(`${cacheFile}.${process.pid}`, cacheFile); // atomic: a reader never sees half a cache
    } catch {
      // an unwritable cache only costs the next run a full parse
    }
  }
  return {
    files: extracted.map((e) => e.file),
    symbols: extracted.flatMap((e) => e.symbols),
    problems: extracted.flatMap((e) => e.problems),
  };
}

/** Files changed against `base`, plus untracked files. Every file counts as changed before the first commit. */
function changedFiles(base: string): ReadonlySet<string> {
  const untracked = lines(git("ls-files", "--others", "--exclude-standard"));
  try {
    git("rev-parse", "--verify", "--quiet", base);
  } catch {
    return new Set(lines(git("ls-files", "--cached", "--others", "--exclude-standard")));
  }
  return new Set([...lines(git("diff", "--name-only", base)), ...untracked]);
}

function history(): readonly CommitTouch[] {
  let log: string;
  try {
    log = git("log", "--format=@%H", "--name-only");
  } catch {
    return []; // no commits yet
  }
  return log
    .split("@")
    .filter((b) => b.trim() !== "")
    .map((b) => {
      const [sha, ...files] = lines(b);
      return { sha: sha!, files };
    });
}

/** A path as `git ls-files` prints it from the working folder, with symlinks such as macOS /var resolved. */
function repoPath(file: string): string {
  const real = (p: string): string => {
    try {
      return realpathSync(p);
    } catch {
      return resolve(p); // a deleted file has no real path; it has no findings either
    }
  };
  return relative(real(process.cwd()), real(file));
}

const gitDirsByCwd = new Map<string, { readonly worktree: string; readonly common: string }>();

/** This worktree's git dir and the clone's common git dir, from one `git rev-parse` per working folder. */
function gitDirs(): { readonly worktree: string; readonly common: string } {
  const cwd = process.cwd();
  let dirs = gitDirsByCwd.get(cwd);
  if (dirs === undefined) {
    const [worktree, common] = lines(git("rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"));
    dirs = { worktree: worktree!, common: common! };
    gitDirsByCwd.set(cwd, dirs);
  }
  return dirs;
}

function eventLog(): string {
  return join(gitDirs().common, "memod", "events.jsonl");
}

/** This worktree's memod folder (`<git dir>/memod`), apart from the clone's shared log. */
function worktreeDir(): string {
  return join(gitDirs().worktree, "memod");
}

/** This worktree's random id, made on its first lint run, so a worktree made again at the same path gets a new id. Call it under the lint lock. */
function worktreeId(dir: string): string {
  const file = join(dir, "worktree-id");
  try {
    const id = readFileSync(file, "utf8").trim();
    if (/^[0-9a-f]{16}$/.test(id)) return id;
  } catch {
    // first run
  }
  const id = randomBytes(8).toString("hex");
  writeFileSync(`${file}.${process.pid}`, id + "\n");
  renameSync(`${file}.${process.pid}`, file); // atomic: an interrupted run never leaves an empty id
  return id;
}

const LOCK_WAIT_MS = 60_000;

/** Hides Node's one ExperimentalWarning for node:sqlite, so hook output stays clean; other warnings still print. */
function hideSqliteWarning(): void {
  const printers = process.listeners("warning");
  process.removeAllListeners("warning");
  process.on("warning", (w) => {
    if (w.name === "ExperimentalWarning" && w.message.includes("SQLite")) return;
    for (const p of printers) p(w);
  });
}

/**
 * Runs `fn` while this worktree's lint lock is held, so two lint runs in one worktree never overlap.
 * `fn` gets false when the lock could not be taken: the folder cannot be written, or another run held it for 60 s.
 * decided: one lock per worktree around the whole run, because a run that reads code, then the log, then appends can count one fix twice when another run interleaves (Quint finding F1, 2026-11-09)
 * decided: the lock is an SQLite exclusive transaction, because the OS drops its file lock when the process dies; a pid lock file needs stale-lock removal, and two runs can remove one stale lock and both proceed (model review round 5)
 */
async function withLintLock<T>(dir: string, fn: (locked: boolean) => Promise<T>): Promise<T> {
  let db: { exec(sql: string): void; close(): void } | undefined;
  try {
    mkdirSync(dir, { recursive: true });
    hideSqliteWarning();
    const { DatabaseSync } = await import("node:sqlite");
    db = new DatabaseSync(join(dir, "lint-lock.db"), { timeout: LOCK_WAIT_MS });
    db.exec("BEGIN EXCLUSIVE"); // waits up to LOCK_WAIT_MS for another run
  } catch (e) {
    db?.close();
    db = undefined;
    console.error(`memod: this run is not logged: ${(e as Error).message}`);
  }
  try {
    return await fn(db !== undefined);
  } finally {
    db?.close(); // closing ends the transaction and drops the lock
  }
}

function readEvents(): LintEvent[] {
  let text: string;
  try {
    text = readFileSync(eventLog(), "utf8");
  } catch {
    return []; // no log yet
  }
  return lines(text).flatMap((l) => {
    try {
      return [JSON.parse(l) as LintEvent];
    } catch {
      return []; // a torn line from an interrupted write
    }
  });
}

function memodVersion(): string {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version?: string };
  return pkg.version ?? "unknown";
}

/** Records the run locally and, when configured, in Maple. Telemetry never changes the lint result. */
async function record(event: LintEvent): Promise<void> {
  try {
    mkdirSync(dirname(eventLog()), { recursive: true });
    appendFileSync(eventLog(), JSON.stringify(event) + "\n");
  } catch (e) {
    console.error(`memod: could not write the event log: ${(e as Error).message}`);
  }
  const endpoint = process.env.MEMOD_OTLP_ENDPOINT;
  if (endpoint === undefined || endpoint === "") return;
  const repo = basename(git("rev-parse", "--show-toplevel").trim());
  const body = lintSpan(event, repo, randomBytes(16).toString("hex"), randomBytes(8).toString("hex"));
  try {
    await fetch(`${endpoint.replace(/\/$/, "")}/v1/traces`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(2000),
    });
  } catch {
    // Unreachable telemetry endpoint: the local event log still holds the run.
  }
}

function percent(x: number | undefined): string {
  return x === undefined ? "n/a" : `${Math.round(x * 100)}%`;
}

function format(f: Finding): string {
  return `${f.file}:${f.line}  ${f.rule}  ${f.message}`;
}

/** One lint run under the worktree lock: index, lint, and append the run to the event log. */
async function runLint(base: string, only: ReadonlySet<string> | undefined): Promise<readonly Finding[]> {
  // Stopgap: no fleet memory lookup for changed premises yet, so stale-premise never fires.
  // Remove when `mem` exposes superseded and stale memo refs in a parseable form.
  const changedPremises = new Set<MemoRef>();
  const dir = worktreeDir();
  return withLintLock(dir, async (locked) => {
    const started = performance.now();
    const index = await buildIndex(locked ? dir : undefined);
    const findings = lint({ index, changedPremises, changedFiles: changedFiles(base) }).filter(
      (f) => only === undefined || only.has(f.file),
    );
    const scope = only === undefined ? index.files.map((f) => f.file) : [...only];
    const inScope = new Set(scope);
    const exported = index.symbols.filter((s) => s.exported && inScope.has(s.file) && requiresTags(s.file));
    if (!locked) return findings;
    const worktree = worktreeId(dir);
    await record({
      at: new Date().toISOString(),
      memodVersion: memodVersion(),
      worktree,
      scope,
      wholeRepo: only === undefined,
      durationMs: Math.round(performance.now() - started),
      findings,
      resolved: resolveFindings(previousFindings(readEvents(), scope, worktree), findings, index),
      exports: exported.length,
      tagged: exported.filter((s) => s.tags.some((t) => t.kind === "owns")).length,
    });
    return findings;
  });
}

const isSource = (file: string): boolean => SOURCE.some((glob) => file.endsWith(glob.slice(1)));

/**
 * Claude Code PostToolUse hook: lints the edited file and hands its findings to the agent as additional context.
 * decided: the edit hook only advises because code is often untagged in the middle of an edit, and a blocking hook teaches agents to write filler tags
 */
async function claudeHook(): Promise<number> {
  let file: string | undefined;
  try {
    file = (JSON.parse(readFileSync(0, "utf8")) as { tool_input?: { file_path?: string } }).tool_input?.file_path;
  } catch {
    return 0; // advisory hook: unreadable input means nothing to check
  }
  if (file === undefined || !isSource(file) || file.includes("/node_modules/")) return 0;
  try {
    process.chdir(process.env.CLAUDE_PROJECT_DIR ?? process.cwd());
    const findings = await runLint("HEAD", new Set([repoPath(file)]));
    if (findings.length > 0) {
      const context = `memod lint found problems in ${file}. Fix them before you finish:\n${findings.map(format).join("\n")}\n`;
      console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: context } }));
    }
  } catch (e) {
    console.error(`memod edit hook failed: ${(e as Error).message}`);
  }
  return 0;
}

/** git pre-commit hook: blocks the commit on a finding in a staged source file. Lint reads the working tree, not the staged copy. */
async function preCommitHook(): Promise<number> {
  process.chdir(git("rev-parse", "--show-toplevel").trim());
  const staged = lines(git("diff", "--cached", "--name-only", "--diff-filter=ACMR", "--", ...SOURCE));
  if (staged.length === 0) return 0;
  const findings = await runLint("HEAD", new Set(staged));
  for (const f of findings) console.log(format(f));
  if (findings.length === 0) return 0;
  console.error("memod: fix the findings above, then commit again.");
  return 1;
}

/**
 * owns: [[memod-cli]]
 * post: `memod lint` exits 1 when there is a finding, else 0.
 * post: every `memod lint` run appends one LintEvent to the event log, with the resolutions of findings that earlier runs raised in the same files; a failure to log or send never changes the exit code.
 * post: `memod stats` prints runs, findings raised per rule, resolutions per outcome, the reused share, median run time and coverage, and exits 0.
 * post: `memod lint --only <file>...` prints and counts only findings in those files; files may be absolute or relative to the working folder.
 * post: logged lint runs in one worktree never overlap; a run waits up to 60 s for another one, then lints without logging.
 * post: `memod hook claude` reads a PostToolUse event on stdin and, when the edited source file has findings, prints them as additionalContext; it always exits 0.
 * post: `memod hook pre-commit` exits 1 when a staged source file has a finding, else 0.
 * post: `memod report` prints suggestions and always exits 0.
 * post: `memod view` prints an Archify candidate and exits 0.
 * post: an unknown command prints usage and exits 2.
 */
export async function main(argv: readonly string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (command === "lint") {
    const at = rest.indexOf("--base");
    const base = at >= 0 ? rest[at + 1] ?? "HEAD" : "HEAD";
    const onlyAt = rest.indexOf("--only");
    const only = onlyAt >= 0 ? new Set(rest.slice(onlyAt + 1).map(repoPath)) : undefined;
    const findings = await runLint(base, only);
    for (const f of findings) console.log(format(f));
    return findings.length > 0 ? 1 : 0;
  }
  if (command === "hook" && rest.length === 1 && rest[0] === "claude") return claudeHook();
  if (command === "hook" && rest.length === 1 && rest[0] === "pre-commit") return preCommitHook();
  if (command === "report") {
    const suggestions = suggestAbstractions(await buildIndex(), history());
    for (const s of suggestions) {
      console.log(`[${s.signals.join(", ")}]`);
      for (const sym of s.symbols) console.log(`  ${sym.file}:${sym.line}  ${sym.symbol}`);
      for (const e of s.evidence) console.log(`  evidence: ${e}`);
    }
    if (suggestions.length === 0) console.log("no suggestions");
    return 0;
  }
  if (command === "stats") {
    const s = summarize(readEvents());
    console.log(`runs: ${s.runs}`);
    console.log(`median run: ${s.medianMs === undefined ? "n/a" : `${s.medianMs} ms`}`);
    console.log(`coverage (latest whole-repo run): ${percent(s.coverage)}`);
    console.log(`duplicate-owner reused share: ${percent(s.reusedShare)}`);
    for (const [rule, n] of Object.entries(s.raised).sort()) {
      const outcomes = Object.entries(s.resolved[rule] ?? {}).sort().map(([o, k]) => `${o} ${k}`);
      console.log(`${rule}: raised ${n}${outcomes.length > 0 ? `, resolved ${outcomes.join(", ")}` : ""}`);
    }
    return 0;
  }
  if (command === "view" && rest.length === 2) {
    console.log(JSON.stringify(toArchifyCandidate(await buildIndex(), rest[0]!, rest[1]!), null, 2));
    return 0;
  }
  console.error(USAGE);
  return 2;
}
