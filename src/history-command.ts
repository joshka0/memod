/**
 * module: [[memod-history]]
 * boundary: io
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Extracted } from "./extract.pure.ts";
import { shapingVersions, type Version } from "./history.pure.ts";
import { parser, parserId, readCache } from "./index-build.ts";
import { fileAndSymbol, git, gitDirs, lines, repoPath } from "./repo.ts";
import type { CommitChanges, Index } from "./types.ts";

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

interface Commit {
  readonly sha: string;
  readonly parents: readonly string[];
  readonly date: string;
  readonly subject: string;
  /** With `--name-status`: the file's path in this commit, and its path in the parents when this commit renamed or copied it. */
  readonly path: string | undefined;
  readonly from: string | undefined;
}

/** Commits as `git log` prints them with FORMAT (and `--name-status`), oldest first. Fields are split on NUL, which a commit message cannot hold. */
function commitList(out: string): Commit[] {
  return out
    .split("\0\0")
    .filter((b) => b.trim() !== "")
    .map((b) => {
      const [ids, date, rest] = b.split("\0");
      const [sha, ...parents] = ids!.split(" ").filter((p) => p !== "");
      const [subject, ...status] = rest!.split("\n");
      const [kind, ...paths] = status.filter((l) => l !== "").at(-1)?.split("\t") ?? [];
      return { sha: sha!, parents, date: date!, subject: subject!, path: paths.at(-1), from: /^[RC]/.test(kind ?? "") ? paths[0] : undefined };
    })
    .reverse();
}

const FORMAT = "--format=%x00%x00%H %P%x00%ad%x00%s";
const DATE = "--date=iso-strict";

/**
 * The commits that touched `file`, following renames, oldest first, and the records of the file in each one that holds it, with the file in its parents.
 * decided: a parent's copy is read by blob and parsed once per distinct text, because it is nearly always the text of the version before
 * post: `records` parses a text of the file once: a parent whose text is a version's text gets that version's records object, as `tagTimeline` needs to follow renames per parent.
 * decided: `--date-order` because commits made in one second are otherwise listed in any order, and `tagTimeline` would read a child before its parent (G140)
 */
function fileVersions(file: string, parse: (file: string, text: string) => Extracted): { commits: Commit[]; versions: Version[]; records: (path: string, text: string | undefined) => Extracted | undefined } {
  const commits = commitList(git("-c", "core.quotePath=false", "log", "--follow", "--date-order", DATE, FORMAT, "--name-status", "--", file));
  const texts = readObjects(commits.map((c) => `${c.sha}:${c.path}`));
  const parentSpecs = commits.flatMap((c) => c.parents.map((p) => `${p}:${c.from ?? c.path}`));
  const parentTexts = readObjects(parentSpecs);
  const parsed = new Map<string, Extracted>();
  const records = (path: string, text: string | undefined) => {
    if (text === undefined) return undefined;
    const key = `${path}\0${text}`;
    if (!parsed.has(key)) parsed.set(key, parse(path, text));
    return parsed.get(key);
  };
  const versions: Version[] = [];
  let at = 0;
  commits.forEach((c, i) => {
    const parents = c.parents.map((_, k) => records(c.from ?? c.path!, parentTexts[at + k]));
    at += c.parents.length;
    const text = texts[i];
    if (text !== undefined) versions.push({ sha: c.sha, date: c.date, subject: c.subject, records: records(c.path!, text)!, parents });
  });
  return { commits, versions, records };
}

/**
 * owns: [[memod-history]]
 * post: one CommitChanges per commit reachable from HEAD: the indexed files `git log --follow` lists it for, and the indexed symbols it shaped by `shapingVersions`, the rule `memod history <file>:<symbol>` shows; both sorted.
 * post: no commits (an empty repo) gives none.
 * decided: the graph reads `shapingVersions` because that is the rule `memod history` reads, and a second rule would let the graph and `memod history` disagree
 */
export async function commitChanges(index: Index): Promise<readonly CommitChanges[]> {
  let all: ReturnType<typeof commitList>;
  try {
    all = commitList(git("-c", "core.quotePath=false", "log", DATE, FORMAT));
  } catch {
    return []; // no commits yet
  }
  const parse = await parser();
  const names = new Map<string, Set<string>>();
  for (const s of index.symbols) names.set(s.file, (names.get(s.file) ?? new Set()).add(s.symbol));
  const files = new Map<string, Set<string>>();
  const symbols = new Map<string, Set<string>>();
  const add = (to: Map<string, Set<string>>, sha: string, value: string) => to.set(sha, (to.get(sha) ?? new Set()).add(value));
  for (const f of index.files) {
    const { commits, versions } = fileVersions(f.file, parse);
    for (const c of commits) add(files, c.sha, f.file);
    if (versions.length === 0) continue;
    for (const symbol of names.get(f.file) ?? [])
      for (const v of shapingVersions(versions, symbol).shown) add(symbols, v.sha, `${f.file}#${symbol}`);
  }
  const sorted = (values: Set<string> | undefined) => [...(values ?? [])].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return all.map((c) => ({ sha: c.sha, date: c.date, subject: c.subject, files: sorted(files.get(c.sha)), symbols: sorted(symbols.get(c.sha)) }));
}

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
  const { file, symbol } = fileAndSymbol(target);
  const parse = await parser();
  const { versions, records } = fileVersions(file, parse);
  if (existsSync(file)) {
    const text = readFileSync(file, "utf8");
    const path = repoPath(file);
    const [head] = readObjects([`HEAD:${path}`]);
    if (text !== head) versions.push({ sha: "worktree", date: "now", subject: "uncommitted edits", records: records(path, text)!, parents: [records(path, head)] });
  }
  const { shown, changes } = shapingVersions(versions, symbol);
  const scope = git("rev-parse", "--show-toplevel").trim();
  let memoryError: string | undefined;
  console.log(`${target}: ${shown.length} commits changed it${symbol === undefined ? "" : " (code or tags)"}, ${new Set(changes.map((c) => c.version)).size} changed its tags`);
  for (const v of shown) {
    console.log(`\n${v.date.slice(0, 10)} ${v.sha === "worktree" ? v.sha : v.sha.slice(0, 7)} ${v.subject}`);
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

