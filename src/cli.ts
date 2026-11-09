/**
 * module: [[memod-cli]]
 * boundary: io
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { extractRecords } from "./extract.pure.ts";
import { extractZigRecords } from "./extract-zig.pure.ts";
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

Each lint run appends an event to <git common dir>/memod/events.jsonl.
Set MEMOD_OTLP_ENDPOINT (for example http://100.103.21.53:4318) to also send one span per run.`;

/** Every language oxc-parser reads, plus Zig. */
const SOURCE = ["*.ts", "*.tsx", "*.mts", "*.cts", "*.js", "*.jsx", "*.mjs", "*.cjs", "*.zig"];

function git(...args: string[]): string {
  return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function lines(text: string): string[] {
  return text.split("\n").filter((l) => l !== "");
}

function buildIndex(): Index {
  const files = lines(git("ls-files", "--cached", "--others", "--exclude-standard", "--", ...SOURCE));
  const extracted = files.map((f) => (f.endsWith(".zig") ? extractZigRecords : extractRecords)(f, readFileSync(f, "utf8")));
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

function eventLog(): string {
  return join(git("rev-parse", "--path-format=absolute", "--git-common-dir").trim(), "memod", "events.jsonl");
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

/**
 * owns: [[memod-cli]]
 * post: `memod lint` exits 1 when there is a finding, else 0.
 * post: every `memod lint` run appends one LintEvent to the event log, with the resolutions of findings that earlier runs raised in the same files; a failure to log or send never changes the exit code.
 * post: `memod stats` prints runs, findings raised per rule, resolutions per outcome, the reused share, median run time and coverage, and exits 0.
 * post: `memod lint --only <file>...` prints and counts only findings in those files; files may be absolute or relative to the working folder.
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
    // Stopgap: no fleet memory lookup for changed premises yet, so stale-premise never fires.
    // Remove when `mem` exposes superseded and stale memo refs in a parseable form.
    const changedPremises = new Set<MemoRef>();
    const started = performance.now();
    const index = buildIndex();
    const findings = lint({ index, changedPremises, changedFiles: changedFiles(base) }).filter(
      (f) => only === undefined || only.has(f.file),
    );
    for (const f of findings) console.log(format(f));
    const scope = only === undefined ? index.files.map((f) => f.file) : [...only];
    const inScope = new Set(scope);
    const exported = index.symbols.filter((s) => s.exported && inScope.has(s.file) && requiresTags(s.file));
    await record({
      at: new Date().toISOString(),
      memodVersion: memodVersion(),
      scope,
      wholeRepo: only === undefined,
      durationMs: Math.round(performance.now() - started),
      findings,
      resolved: resolveFindings(previousFindings(readEvents(), scope), findings, index),
      exports: exported.length,
      tagged: exported.filter((s) => s.tags.some((t) => t.kind === "owns")).length,
    });
    return findings.length > 0 ? 1 : 0;
  }
  if (command === "report") {
    const suggestions = suggestAbstractions(buildIndex(), history());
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
    console.log(JSON.stringify(toArchifyCandidate(buildIndex(), rest[0]!, rest[1]!), null, 2));
    return 0;
  }
  console.error(USAGE);
  return 2;
}
