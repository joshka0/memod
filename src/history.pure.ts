/**
 * module: [[memod-history]]
 * boundary: pure
 * imports: ./types.ts, ./extract.pure.ts
 * decided: history reads past tags from git, not from a store of its own, because every past version of a comment is already in a commit
 */
import type { Extracted } from "./extract.pure.ts";
import type { Tag } from "./types.ts";

/** One version of a file: a commit, or `worktree` for uncommitted edits. */
export interface Version {
  readonly sha: string;
  readonly date: string;
  readonly subject: string;
  readonly records: Extracted;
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
  const changes: { change: TagChange; id: string }[] = [];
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
  }
  if (symbol === undefined) return changes.map((c) => c.change);
  const target = ids.get(symbol) ?? symbol;
  return changes.filter((c) => c.id === target).map((c) => c.change);
}

/**
 * owns: [[memod-history]]
 * pre: `codeShas` are the commits that changed the code of `symbol` (with no `symbol`, of the file).
 * post: the versions that shaped the file, or `symbol` in it: each version whose sha is in `codeShas` or whose tags of it changed by `tagTimeline`, oldest first; and those tag changes.
 * decided: `memod history` and `memod graph --history` both read this rule because a commit the graph links to a symbol must be one that `memod history` shows for it
 */
export function shapingVersions(versions: readonly Version[], codeShas: ReadonlySet<string>, symbol?: string): { readonly shown: readonly Version[]; readonly changes: readonly TagChange[] } {
  const changes = tagTimeline(versions, symbol);
  const changed = new Set(changes.map((c) => c.version));
  return { shown: versions.filter((v) => codeShas.has(v.sha) || changed.has(v)), changes };
}
