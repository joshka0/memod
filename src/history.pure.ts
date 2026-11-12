/**
 * module: [[memod-history]]
 * boundary: pure
 * imports: ./types.ts, ./extract.pure.ts
 * decided: history reads past tags from git, not from a store of its own, because every past version of a comment is already in a commit
 * decided: a code change is a changed `codeHash`, not a `git log -L` range, because git finds a function by a regex on its name and a diff driver's function lines, which misses or misplaces symbols (adr-0004)
 */
import type { Extracted } from "./extract.pure.ts";
import type { Tag } from "./types.ts";

/** One version of a file: a commit, or `worktree` for uncommitted edits. */
export interface Version {
  readonly sha: string;
  readonly date: string;
  readonly subject: string;
  readonly records: Extracted;
  /**
   * The file in each parent commit (for `worktree`, in `HEAD`), at the path it had there; undefined where the parent lacks the file.
   * Empty for a root commit and for the oldest commit of a shallow clone.
   */
  readonly parents: readonly (Extracted | undefined)[];
}

export interface TagChange {
  readonly version: Version;
  /** The symbol's name in this version, or `(file)` for the file header. */
  readonly symbol: string;
  /** The symbol's earlier name when this version renamed it. */
  readonly renamedFrom: string | undefined;
  readonly added: readonly string[];
  readonly removed: readonly string[];
}

const FILE = "(file)";

/**
 * owns: [[memod-history]]
 * post: prints a tag as it is written in a comment, without the comment markers.
 */
export function formatTag(t: Tag): string {
  switch (t.kind) {
    case "owns":
    case "module":
      return `${t.kind}: [[${t.topic}]]`;
    case "boundary":
      return `boundary: ${t.pure ? "pure" : "io"}`;
    case "imports":
      return `imports: ${t.specifiers.length === 0 ? "(none)" : t.specifiers.join(", ")}`;
    case "decided":
      return `decided: ${t.what} because ${t.because}`;
    case "premise":
      return `premise: ${t.ref}`;
    case "pre":
    case "post":
      return `${t.kind}: ${t.text}`;
    case "verified":
      return `verified: ${t.check}`;
  }
}

function tagsByName(records: Extracted): Map<string, readonly string[]> {
  const out = new Map<string, readonly string[]>();
  out.set(FILE, records.file.header?.tags.map(formatTag) ?? []);
  for (const s of records.symbols) out.set(s.symbol, [...(out.get(s.symbol) ?? []), ...s.tags.map(formatTag)]);
  return out;
}

const ownsOf = (tags: readonly string[]) => tags.filter((t) => t.startsWith("owns: "));

/**
 * owns: [[memod-history]]
 * pre: `versions` are the versions of one file, oldest first, each listed after its parents, merges included; a parent whose text is an earlier version's text is that version's `records` object.
 * post: returns one TagChange per version and symbol whose tags differ from its tags in every parent of that commit; the change lists the difference from the first parent.
 * post: a symbol's tags in a parent that lacks the symbol or the file are none, so a version with no parents (a root commit, the oldest commit of a shallow clone) adds every tag it holds.
 * post: so a merge that takes one parent's tags unchanged changes no tag, and a merge whose tags match no parent lists the difference from its first parent.
 * post: the rename rule, which `shapingVersions` and so `memod history` and `memod graph --history` all read: a symbol `b` of this version is `a` renamed in a parent when the parent holds `a` and this version does not, the parent lacks `b`, `a` and `b` share an `owns` topic, and in that parent `a` is the only gone symbol that shares a topic with `b` and `b` the only new symbol that shares a topic with `a`. Then the change carries `renamedFrom`, only the tags that differ are listed, and `b` keeps `a`'s identity back to its first name.
 * post: the rule is applied per parent, the same on linear history and on a branch: a merge whose parents hold `a` on one side and `b` on the other follows `b` back through the side that renamed it, and needs the merge itself among `versions`, since a later version's parent is the merge's text.
 * post: when the pairing is not unique (two gone symbols share a topic with `b`, or two new symbols with `a`) no rename is followed in that parent: the gone symbols are deleted and the new ones added, because guessing a pair would give one symbol another's history.
 * post: a symbol renamed without a shared `owns` topic is not followed: one symbol is deleted and another added.
 * post: with `symbol`, returns only the changes of the symbol that has that name in the last version, followed back through its renames in each parent.
 * decided: compare with the parents, not the version listed before, by the rule `shapingVersions` uses for code, because on a branch the version listed before can be another branch's commit, whose tags this branch lacks
 */
export function tagTimeline(versions: readonly Version[], symbol?: string): readonly TagChange[] {
  const { changes, names } = timeline(versions);
  if (symbol === undefined) return changes.map((c) => c.change);
  const target = names.at(-1)?.get(symbol) ?? symbol;
  return changes.filter((c) => c.id === target).map((c) => c.change);
}

/** Names -> stable ids (the first name the symbol had). */
type Ids = ReadonlyMap<string, string>;

/** One parent's view of a version: the parent's tags and ids by name, and which of its names the version renamed. */
interface Side {
  readonly tags: ReadonlyMap<string, readonly string[]>;
  readonly ids: Ids;
  /** This version's name -> the parent's name it was renamed from. */
  readonly renamed: ReadonlyMap<string, string>;
}

function side(current: ReadonlyMap<string, readonly string[]>, parent: Extracted | undefined, known: ReadonlyMap<Extracted, Ids>): Side {
  const tags = parent === undefined ? new Map<string, readonly string[]>() : tagsByName(parent);
  const ids = (parent === undefined ? undefined : known.get(parent)) ?? new Map([...tags.keys()].map((n) => [n, n]));
  const gone = [...tags.keys()].filter((n) => !current.has(n));
  const added = [...current.keys()].filter((n) => !tags.has(n));
  const shares = (was: string, now: string) => ownsOf(tags.get(was)!).some((o) => ownsOf(current.get(now)!).includes(o));
  const renamed = new Map<string, string>();
  for (const name of added) {
    const from = gone.filter((g) => shares(g, name));
    if (from.length === 1 && added.filter((n) => shares(from[0]!, n)).length === 1) renamed.set(name, from[0]!);
  }
  return { tags, ids, renamed };
}

/** The symbol's tag change against one parent, or undefined when its tags there are the same and it was not renamed. */
function against(s: Side, name: string, tags: readonly string[] | undefined): { renamedFrom: string | undefined; added: string[]; removed: string[] } | undefined {
  const renamedFrom = tags === undefined ? undefined : s.renamed.get(name);
  // A name this version lacks is gone from the parent unless the parent's copy was renamed.
  const kept = tags !== undefined || ![...s.renamed.values()].includes(name);
  const before = renamedFrom ?? (s.tags.has(name) && kept ? name : undefined);
  const was = before === undefined ? [] : s.tags.get(before)!;
  const now = tags ?? [];
  const added = now.filter((t) => !was.includes(t));
  const removed = was.filter((t) => !now.includes(t));
  return added.length > 0 || removed.length > 0 || renamedFrom !== undefined ? { renamedFrom, added, removed } : undefined;
}

/** `tagTimeline` with each change's stable id, and for each version its ids and the ids of each of its parents (one empty parent for a version with none). */
function timeline(versions: readonly Version[]): { changes: readonly { change: TagChange; id: string }[]; names: readonly Ids[]; parentNames: readonly (readonly Ids[])[] } {
  const changes: { change: TagChange; id: string }[] = [];
  const names: Ids[] = [];
  const parentNames: Ids[][] = [];
  const known = new Map<Extracted, Ids>();
  for (const version of versions) {
    const current = tagsByName(version.records);
    const sides = (version.parents.length === 0 ? [undefined] : version.parents).map((p) => side(current, p, known));
    const ids = new Map<string, string>();
    const idOf = (name: string) => {
      for (const s of sides) {
        const before = s.renamed.get(name) ?? (s.tags.has(name) ? name : undefined);
        if (before !== undefined) return s.ids.get(before) ?? before;
      }
      return name;
    };
    for (const [name, tags] of current) {
      ids.set(name, idOf(name));
      const diffs = sides.map((s) => against(s, name, tags));
      const first = diffs[0];
      if (first !== undefined && diffs.every((d) => d !== undefined))
        changes.push({ change: { version, symbol: name, renamedFrom: first.renamedFrom, added: first.added, removed: first.removed }, id: ids.get(name)! });
    }
    const gone = [...new Set(sides.flatMap((s) => [...s.tags.keys()]))].filter((n) => !current.has(n));
    for (const name of gone) {
      const diffs = sides.map((s) => against(s, name, undefined));
      const first = diffs[0];
      if (first !== undefined && diffs.every((d) => d !== undefined))
        changes.push({ change: { version, symbol: name, renamedFrom: undefined, added: [], removed: first.removed }, id: sides[0]!.ids.get(name) ?? name });
    }
    names.push(ids);
    parentNames.push(sides.map((s) => s.ids));
    known.set(version.records, ids);
  }
  return { changes, names, parentNames };
}

/** Each name's code: the hashes of its records in file order, so several records of one name (Swift overloads) count together. */
function codeByName(records: Extracted | undefined): Map<string, string> {
  const out = new Map<string, string>();
  for (const s of records?.symbols ?? []) out.set(s.symbol, out.has(s.symbol) ? `${out.get(s.symbol)} ${s.codeHash}` : s.codeHash);
  return out;
}

/**
 * owns: [[memod-history]]
 * pre: `versions` are the versions of one file, oldest first, each with its parents.
 * post: with no `symbol`, every version shapes the file. With `symbol`, a version shapes it when `tagTimeline` lists a tag change of it there, or when it changed its code.
 * post: a version changed the code of `symbol` when the symbol's `codeHash` in it differs from its `codeHash` in every parent, a parent that lacks the symbol or the file counting as one without code; a version with no parents compares with an empty file.
 * post: so the version that adds the symbol and the one that deletes it change its code; a doc-comment edit and a change to another symbol do not; a merge that takes one parent's code unchanged does not.
 * post: the symbol is followed by name in each parent, also across a file rename, where the parent's copy is at the old path, and across a symbol rename by the rename rule of `tagTimeline`. A rename it follows shapes it as a tag change; a rename it does not follow deletes one symbol and adds another.
 * post: returns the shaping versions, oldest first, and the tag changes of `tagTimeline`.
 * decided: `memod history` and `memod graph --history` both read this rule because a commit the graph links to a symbol must be one that `memod history` shows for it
 * decided: compare with the parents, not the version listed before, because on a branch the version listed before can be another branch's commit that lacks this branch's code
 */
export function shapingVersions(versions: readonly Version[], symbol?: string): { readonly shown: readonly Version[]; readonly changes: readonly TagChange[] } {
  const { changes: all, names, parentNames } = timeline(versions);
  if (symbol === undefined) return { shown: versions, changes: all.map((c) => c.change) };
  const target = names.at(-1)?.get(symbol) ?? symbol;
  const changes = all.filter((c) => c.id === target).map((c) => c.change);
  const tagged = new Set(changes.map((c) => c.version));
  const nameIn = (ids: Ids) => [...ids].find(([, id]) => id === target)?.[0];
  const shown = versions.filter((v, i) => {
    if (tagged.has(v)) return true;
    const now = nameIn(names[i]!);
    const before = parentNames[i]!.map(nameIn);
    if (now === undefined && before.every((b) => b === undefined)) return false;
    const code = now === undefined ? undefined : codeByName(v.records).get(now);
    const parents = v.parents.length === 0 ? [undefined] : v.parents;
    return parents.every((p, k) => (before[k] === undefined ? undefined : codeByName(p).get(before[k]!)) !== code);
  });
  return { shown, changes };
}
