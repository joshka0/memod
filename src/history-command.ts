/**
 * module: [[memod-history]]
 * boundary: io
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tagTimeline, type Version } from "./history.pure.ts";
import { parser, parserId, readCache } from "./index-build.ts";
import { git, gitDirs, lines, repoPath } from "./repo.ts";

/** Reads `<rev>:<path>` objects with one `git cat-file --batch`; a missing object gives undefined. */
function readObjects(specs: readonly string[]): (string | undefined)[] {
  if (specs.length === 0) return [];
  const out = execFileSync("git", ["cat-file", "--batch"], { input: specs.join("\n") + "\n", maxBuffer: 1 << 30 });
  const texts: (string | undefined)[] = [];
  let at = 0;
  for (let i = 0; i < specs.length; i++) {
    const nl = out.indexOf(10, at);
    const header = out.subarray(at, nl).toString();
    if (header.endsWith(" missing")) {
      texts.push(undefined);
      at = nl + 1;
      continue;
    }
    const size = Number(header.split(" ")[2]);
    texts.push(out.subarray(nl + 1, nl + 1 + size).toString("utf8"));
    at = nl + 1 + size + 1;
  }
  return texts;
}

/** Commits as `git log` prints them with FORMAT (and `--name-only`), oldest first. Fields are split on NUL, which a commit message cannot hold. */
function commitList(out: string): { sha: string; date: string; subject: string; path: string | undefined }[] {
  return out
    .split("\0\0")
    .filter((b) => b.trim() !== "")
    .map((b) => {
      const [sha, date, rest] = b.split("\0");
      const [subject, ...paths] = rest!.split("\n");
      return { sha: sha!, date: date!, subject: subject!, path: paths.filter((p) => p !== "").at(-1) };
    })
    .reverse();
}

const FORMAT = "--format=%x00%x00%H%x00%ad%x00%s";

/** Fleet memos that name `query`, from `mem find`; one line when the fleet memory cannot answer. */
function memos(query: string, scope: string): { lines: string[]; error: string | undefined } {
  try {
    const out = execFileSync("mem", ["find", "--scope", scope, query], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 30_000 });
    return { lines: lines(out).filter((l) => /^\d+\+\d+\|/.test(l)), error: undefined };
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string; message: string };
    return { lines: [], error: (err.stderr || err.stdout || err.message).trim().split("\n")[0] };
  }
}

/**
 * owns: [[memod-history]]
 * `memod history`: how a file, or one symbol in it, got to its current shape: each commit that changed the symbol's code or its tags,
 * the tag changes and fleet memos citing that commit, the premises, and other owners of its topics.
 * decided: memos are found by commit id, because memos cite commits in their ids and seldom name a symbol
 */
export async function historyCommand(target: string): Promise<number> {
  const colon = target.lastIndexOf(":");
  const [file, symbol] = colon > 0 && !existsSync(target) ? [target.slice(0, colon), target.slice(colon + 1)] : [target, undefined];
  const commits = commitList(git("-c", "core.quotePath=false", "log", "--follow", "--date=short", FORMAT, "--name-only", "--", file));
  const texts = readObjects(commits.map((c) => `${c.sha}:${c.path}`));
  const parse = await parser();
  const versions: Version[] = [];
  commits.forEach((c, i) => {
    const text = texts[i];
    if (text !== undefined) versions.push({ sha: c.sha, date: c.date, subject: c.subject, records: parse(c.path!, text) });
  });
  if (existsSync(file)) {
    const text = readFileSync(file, "utf8");
    if (text !== texts.at(-1)) versions.push({ sha: "worktree", date: "now", subject: "uncommitted edits", records: parse(repoPath(file), text) });
  }
  const changes = tagTimeline(versions, symbol);
  let codeCommits = new Set(commits.map((c) => c.sha));
  if (symbol !== undefined) {
    try {
      codeCommits = new Set(commitList(git("-c", "core.quotePath=false", "log", `-L:${symbol}:${file}`, "-s", "--date=short", FORMAT)).map((c) => c.sha));
    } catch {
      codeCommits = new Set(); // git found no function by that name; the tag timeline still follows renames
    }
  }
  const shown = versions.filter((v) => codeCommits.has(v.sha) || changes.some((c) => c.version === v));
  const scope = git("rev-parse", "--show-toplevel").trim();
  let memoryError: string | undefined;
  console.log(`${target}: ${shown.length} commits changed it${symbol === undefined ? "" : " (code or tags)"}, ${new Set(changes.map((c) => c.version)).size} changed its tags`);
  for (const v of shown) {
    console.log(`\n${v.date} ${v.sha === "worktree" ? v.sha : v.sha.slice(0, 7)} ${v.subject}`);
    for (const c of changes.filter((c) => c.version === v)) {
      const name = c.renamedFrom === undefined ? c.symbol : `${c.symbol} (was ${c.renamedFrom})`;
      if (c.added.length === 0 && c.removed.length === 0) console.log(`  ${name}  renamed`);
      for (const t of c.removed) console.log(`  ${name}  - ${t}`);
      for (const t of c.added) console.log(`  ${name}  + ${t}`);
    }
    if (v.sha === "worktree" || memoryError !== undefined) continue;
    const found = memos(v.sha.slice(0, 7), scope);
    memoryError = found.error?.includes("nothing matches") ? undefined : found.error;
    for (const l of found.lines.slice(0, 3)) console.log(`  memo ${l.length > 150 ? `${l.slice(0, 147)}...` : l}`);
  }
  if (memoryError !== undefined) console.log(`\nmemos: stopped reading (${memoryError})`);
  const last = versions.at(-1)?.records;
  if (last === undefined) return 0;
  const now = symbol === undefined ? [...(last.file.header?.tags ?? []), ...last.symbols.flatMap((s) => s.tags)] : (last.symbols.find((s) => s.symbol === symbol)?.tags ?? []);
  const premises = [...new Set(now.flatMap((t) => (t.kind === "premise" ? [t.ref as string] : [])))];
  if (premises.length > 0) console.log(`\npremises: ${premises.map((r) => `mem zoom ${r}`).join("; ")}`);
  const topics = new Set(now.flatMap((t) => (t.kind === "owns" ? [t.topic as string] : [])));
  const others = Object.values(readCache(join(gitDirs().worktree, "memod", "index-cache.json"), parserId()))
    .flatMap((e) => e.symbols)
    .filter((s) => s.file !== repoPath(file) && s.tags.some((t) => t.kind === "owns" && topics.has(t.topic)));
  for (const s of others) console.log(`also owns its topic: ${s.file}:${s.symbol} (index from the last lint)`);
  return 0;
}

