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
 * post: walks `versions` oldest first and returns one TagChange per version and symbol whose tags differ from the previous version; in the first version every tag counts as added.
 * post: a symbol that disappears while a new symbol in the same version owns one of its topics counts as renamed: the change carries `renamedFrom`, and only the tags that differ are listed.
 * post: with `symbol`, returns only the changes of the symbol that has that name in the last version, followed back through its renames.
 */
export function tagTimeline(versions: readonly Version[], symbol?: string): readonly TagChange[] {
  const { changes, names } = timeline(versions);
  if (symbol === undefined) return changes.map((c) => c.change);
  const target = names.at(-1)?.get(symbol) ?? symbol;
  return changes.filter((c) => c.id === target).map((c) => c.change);
}

/** `tagTimeline` with each change's stable id (the first name the symbol had), and for each version its names -> ids. */
function timeline(versions: readonly Version[]): { changes: readonly { change: TagChange; id: string }[]; names: readonly ReadonlyMap<string, string>[] } {
  const changes: { change: TagChange; id: string }[] = [];
  const names: ReadonlyMap<string, string>[] = [];
  let previous = new Map<string, readonly string[]>();
  /** Current name -> stable id (the first name the symbol had). */
  let ids = new Map<string, string>();
  for (const version of versions) {
    const current = tagsByName(version.records);
    const nextIds = new Map<string, string>();
    const gone = [...previous.keys()].filter((n) => !current.has(n));
    for (const [name, tags] of current) {
      let before = previous.get(name);
      let renamedFrom: string | undefined;
      if (before === undefined) {
        renamedFrom = gone.find((g) => ownsOf(previous.get(g)!).some((o) => ownsOf(tags).includes(o)));
        if (renamedFrom !== undefined) {
          before = previous.get(renamedFrom)!;
          gone.splice(gone.indexOf(renamedFrom), 1);
        }
      }
      const id = ids.get(renamedFrom ?? name) ?? name;
      nextIds.set(name, id);
      const added = tags.filter((t) => !(before ?? []).includes(t));
      const removed = (before ?? []).filter((t) => !tags.includes(t));
      if (added.length > 0 || removed.length > 0 || renamedFrom !== undefined)
        changes.push({ change: { version, symbol: name, renamedFrom, added, removed }, id });
    }
    for (const name of gone) {
      const removed = previous.get(name)!;
      if (removed.length > 0) changes.push({ change: { version, symbol: name, renamedFrom: undefined, added: [], removed }, id: ids.get(name) ?? name });
    }
    previous = current;
    ids = nextIds;
    names.push(ids);
  }
  return { changes, names };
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
 * post: the symbol is followed by name, also across a file rename, where the parent's copy is at the old path. A rename that `tagTimeline` follows shapes it as a tag change; a rename it does not follow deletes one symbol and adds another.
 * post: returns the shaping versions, oldest first, and the tag changes of `tagTimeline`.
 * decided: `memod history` and `memod graph --history` both read this rule because a commit the graph links to a symbol must be one that `memod history` shows for it
 * decided: compare with the parents, not the version listed before, because on a branch the version listed before can be another branch's commit that lacks this branch's code
 */
export function shapingVersions(versions: readonly Version[], symbol?: string): { readonly shown: readonly Version[]; readonly changes: readonly TagChange[] } {
  const { changes: all, names } = timeline(versions);
  if (symbol === undefined) return { shown: versions, changes: all.map((c) => c.change) };
  const target = names.at(-1)?.get(symbol) ?? symbol;
  const changes = all.filter((c) => c.id === target).map((c) => c.change);
  const tagged = new Set(changes.map((c) => c.version));
  const nameIn = (i: number) => [...(names[i] ?? [])].find(([, id]) => id === target)?.[0];
  const shown = versions.filter((v, i) => {
    if (tagged.has(v)) return true;
    const now = nameIn(i);
    const before = now ?? nameIn(i - 1);
    if (before === undefined) return false;
    const code = now === undefined ? undefined : codeByName(v.records).get(now);
    const parents = v.parents.length === 0 ? [undefined] : v.parents;
    return parents.every((p) => codeByName(p).get(before) !== code);
  });
  return { shown, changes };
}
