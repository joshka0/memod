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

/** The most objects that one `git cat-file --batch` call of `readObjects` reads. */
const READ_OBJECTS = 64;

/**
 * Reads objects named by id or as `<rev>:<path>`, in the order of `specs`; a missing object gives undefined.
 * post: each distinct spec is read once, however many times `specs` names it; a repeated spec gets the same text.
 * post: no total size stops the read: the specs go to `git cat-file --batch` in calls of at most READ_OBJECTS objects, and the output of a call has no size limit.
 * decided: calls of a bounded count with no output limit instead of one call with a 1 GiB output buffer, because a file whose named versions passed 1 GiB stopped the whole history read with ENOBUFS (G238); the count keeps the buffer of one call near the size of 64 versions of one file
 * decided: a spec is read once, because a version's file is also the parent file of the next version, so the read named almost every blob twice (G239)
 * decided: no size query before the read, because `git cat-file --batch-check` per file added one git call per file and made the history read of a 2,461-commit repo about a third slower in one paired run (35.5 s against 48.5 s)
 */
function readObjects(specs: readonly string[]): (string | undefined)[] {
  const distinct = [...new Set(specs)];
  const texts = new Map<string, string | undefined>();
  for (let from = 0; from < distinct.length; from += READ_OBJECTS) {
    const batch = distinct.slice(from, from + READ_OBJECTS);
    const out = execFileSync("git", ["cat-file", "--batch"], { input: batch.join("\n") + "\n", maxBuffer: Infinity });
    let at = 0;
    for (const spec of batch) {
      const nl = out.indexOf(10, at);
      const header = out.subarray(at, nl).toString();
      if (header.endsWith(" missing")) {
        texts.set(spec, undefined);
        at = nl + 1;
        continue;
      }
      const size = Number(header.split(" ")[2]);
      texts.set(spec, out.subarray(nl + 1, nl + 1 + size).toString("utf8"));
      at = nl + 1 + size + 1;
    }
  }
  return specs.map((spec) => texts.get(spec));
}

interface Commit {
  readonly sha: string;
  readonly parents: readonly string[];
  readonly date: string;
  readonly subject: string;
}

/** One file that differs between a commit and one parent: its path and blob in the parent and in the commit; a side that lacks the file has neither. */
interface FileDiff {
  readonly from: string | undefined;
  readonly fromBlob: string | undefined;
  readonly to: string | undefined;
  readonly toBlob: string | undefined;
}

/** The history of HEAD, read once for every file. */
interface Walk {
  /** Every commit reachable from HEAD, newest first, each before its parents (`--date-order`), so HEAD comes first. */
  readonly commits: readonly Commit[];
  /** Commit -> parent (`""` for a commit with none) -> the files that differ from that parent, renames detected. */
  readonly diffs: ReadonlyMap<string, ReadonlyMap<string, readonly FileDiff[]>>;
  /** Merge -> the paths its dense combined diff (`--cc`) shows a hunk for. */
  readonly dense: ReadonlyMap<string, ReadonlySet<string>>;
}

const FORMAT = "--format=%x00%x00%H %P%x00%ad%x00%s";
const DATE = "--date=iso-strict";
const blob = (id: string | undefined) => (id === undefined || /^0+$/.test(id) ? undefined : id);

/**
 * Reads the history of HEAD with three `git log` calls: the commits, each commit's diff against each parent, and each merge's dense combined diff.
 * post: undefined when HEAD has no commits.
 * post: a merge has a diff only against a parent it differs from. A merge whose tree is the tree of every parent has none: git prints its header once, with no parent (G237).
 * decided: one walk of the whole history instead of `git log --follow -- <file>`, because `--follow` follows one name through the whole walk and lists no merge, so a merge, and a side that sees the file under another name, were lost (G161, G170, adr-0004 amendment 2)
 * decided: each merge is diffed against each parent separately (`--diff-merges=separate`), because a combined diff detects no rename per parent and omits a merge that matches one parent
 */
function readWalk(): Walk | undefined {
  let meta: string;
  try {
    meta = git("log", "--date-order", DATE, FORMAT);
  } catch {
    return undefined; // no commits yet
  }
  const commits = meta
    .split("\0\0")
    .filter((b) => b.trim() !== "")
    .map((b) => {
      const [ids, date, subject] = b.split("\0");
      const [sha, ...parents] = ids!.split(" ").filter((p) => p !== "");
      return { sha: sha!, parents, date: date!, subject: subject!.replace(/\n$/, "") };
    });
  const byId = new Map(commits.map((c) => [c.sha, c]));
  const diffs = new Map<string, Map<string, FileDiff[]>>();
  let files: FileDiff[] = [];
  for (const line of git("-c", "core.quotePath=false", "log", "--date-order", "--no-abbrev", "--no-ext-diff", "-M", "--diff-merges=separate", "--raw", "--pretty=oneline").split("\n")) {
    if (line === "") continue;
    if (line.startsWith(":")) {
      const [head, ...paths] = line.split("\t");
      const [, , a, b, status] = head!.split(" ");
      files.push({ from: status!.startsWith("A") ? undefined : paths[0], fromBlob: blob(a), to: status!.startsWith("D") ? undefined : paths.at(-1), toBlob: blob(b) });
      continue;
    }
    // `<sha> (from <parent>) <subject>` for each parent that a merge differs from, `<sha> <subject>` otherwise:
    // for a commit with one parent or none, and for a merge whose tree is the tree of every parent (G237).
    const commit = byId.get(line.split(" ")[0]!)!;
    const parent = commit.parents.length > 1 ? /^\S+ \(from (\S+)\)/.exec(line)?.[1] : (commit.parents[0] ?? "");
    files = [];
    if (!diffs.has(commit.sha)) diffs.set(commit.sha, new Map());
    if (parent !== undefined) diffs.get(commit.sha)!.set(parent, files);
  }
  const dense = new Map<string, Set<string>>();
  let merge = "";
  for (const line of git("-c", "core.quotePath=false", "log", "--merges", "--no-ext-diff", "--cc", "-U0", "--format=%x00%H").split("\n")) {
    if (line.startsWith("\0")) dense.set((merge = line.slice(1)), new Set());
    else if (line.startsWith("diff --cc ")) dense.get(merge)!.add(line.slice("diff --cc ".length));
  }
  return { commits, diffs, dense };
}

/**
 * The versions of the file that is at `file` in HEAD, oldest first, each with the file in its parents, and the commits that changed the file.
 * post: the file is followed back from HEAD through every commit's parents; its path in a parent is the path that commit's diff against that parent gives, so a rename on one side of a merge is followed on that side only.
 * post: a commit is a version when the file differs from it in every parent (a root commit compares with an empty tree). A commit that takes the file unchanged from a parent is not a version, and only that parent is followed, as `git log -- <path>` follows a path.
 * post: a commit changed the file (the graph's file edge) when it is a version and git shows a patch for it: always for a commit with one parent or none, and for a merge when its dense combined diff has a hunk for the file, so a merge that only joins both sides' changes did not change it.
 * post: `records` parses a text of the file once: a parent whose text is a version's text gets that version's records object, as `tagTimeline` needs to follow renames per parent.
 * decided: texts are read by the blob ids of the diffs because a diff names the parent's copy at the path it has in that parent
 */
function fileVersions(walk: Walk | undefined, file: string, parse: (file: string, text: string) => Extracted): { changed: Commit[]; versions: Version[]; records: (path: string, text: string | undefined) => Extracted | undefined } {
  const parsed = new Map<string, Extracted>();
  const records = (path: string, text: string | undefined) => {
    if (text === undefined) return undefined;
    const key = `${path}\0${text}`;
    if (!parsed.has(key)) parsed.set(key, parse(path, text));
    return parsed.get(key);
  };
  if (walk === undefined || walk.commits.length === 0) return { changed: [], versions: [], records };
  const pathAt = new Map<string, string>([[walk.commits[0]!.sha, file]]);
  const found: { commit: Commit; path: string; diffs: FileDiff[] }[] = [];
  for (const commit of walk.commits) {
    const path = pathAt.get(commit.sha);
    if (path === undefined) continue;
    const sides = commit.parents.length === 0 ? [""] : commit.parents;
    const diffs = sides.map((p) => walk.diffs.get(commit.sha)?.get(p)?.find((d) => d.to === path));
    const same = diffs.findIndex((d) => d === undefined);
    if (same >= 0) {
      if (commit.parents[same] !== undefined && !pathAt.has(commit.parents[same]!)) pathAt.set(commit.parents[same]!, path);
      continue;
    }
    commit.parents.forEach((p, k) => {
      const from = diffs[k]!.from;
      if (from !== undefined && !pathAt.has(p)) pathAt.set(p, from);
    });
    found.push({ commit, path, diffs: diffs as FileDiff[] });
  }
  found.reverse();
  const texts = readObjects(found.flatMap((f) => [f.diffs[0]!.toBlob!, ...f.diffs.map((d) => d.fromBlob ?? "0")]));
  let at = 0;
  const versions: Version[] = found.map(({ commit, path, diffs }) => {
    const text = texts[at++];
    const parents = commit.parents.map((_, k) => (diffs[k]!.fromBlob === undefined ? undefined : records(diffs[k]!.from!, texts[at + k])));
    at += diffs.length;
    return { sha: commit.sha, date: commit.date, subject: commit.subject, records: records(path, text)!, parents };
  });
  const changed = found.filter(({ commit, path }) => commit.parents.length < 2 || (walk.dense.get(commit.sha)?.has(path) ?? false)).map((f) => f.commit);
  return { changed, versions, records };
}

/**
 * owns: [[memod-history]]
 * post: one CommitChanges per commit reachable from HEAD, oldest first: the indexed files it changed by `fileVersions`, and the indexed symbols it shaped by `shapingVersions`, the rule `memod history <file>:<symbol>` shows; both sorted.
 * post: no commits (an empty repo) gives none.
 * decided: the graph reads `shapingVersions` because that is the rule `memod history` reads, and a second rule would let the graph and `memod history` disagree
 */
export async function commitChanges(index: Index): Promise<readonly CommitChanges[]> {
  const walk = readWalk();
  if (walk === undefined) return [];
  const parse = await parser();
  const names = new Map<string, Set<string>>();
  for (const s of [...index.symbols, ...index.members]) names.set(s.file, (names.get(s.file) ?? new Set()).add(s.symbol));
  const files = new Map<string, Set<string>>();
  const symbols = new Map<string, Set<string>>();
  const add = (to: Map<string, Set<string>>, sha: string, value: string) => to.set(sha, (to.get(sha) ?? new Set()).add(value));
  for (const f of index.files) {
    const { changed, versions } = fileVersions(walk, f.file, parse);
    for (const c of changed) add(files, c.sha, f.file);
    if (versions.length === 0) continue;
    for (const symbol of names.get(f.file) ?? [])
      for (const v of shapingVersions(versions, symbol).shown) add(symbols, v.sha, `${f.file}#${symbol}`);
  }
  const sorted = (values: Set<string> | undefined) => [...(values ?? [])].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return [...walk.commits].reverse().map((c) => ({ sha: c.sha, date: c.date, subject: c.subject, files: sorted(files.get(c.sha)), symbols: sorted(symbols.get(c.sha)) }));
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
  const path = repoPath(file);
  const { versions, records } = fileVersions(readWalk(), path, parse);
  if (existsSync(file)) {
    const text = readFileSync(file, "utf8");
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

