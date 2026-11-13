/**
 * module: [[memod-dependency-graph]]
 * boundary: pure
 * imports: node:crypto, ./types.ts, ./imports.pure.ts, ./rust-uses.pure.ts, ./swift-uses.pure.ts
 */
import { createHash } from "node:crypto";
import { resolvedImports, resolveImport } from "./imports.pure.ts";
import { rustUses } from "./rust-uses.pure.ts";
import { swiftUses } from "./swift-uses.pure.ts";
import type { CommitChanges, FileRecord, Index, SymbolId, SymbolRef, Tag } from "./types.ts";

/**
 * A node id is `<kind>:<name>`: `file:<path>`, `topic:<slug>`, `package:<specifier>`, `symbol:<file>#<symbol>`, `memo:<ref>`,
 * `check:<name>`, `decision:<hash>` or `commit:<sha>`.
 */
export type GraphNode =
  | {
      readonly id: string;
      readonly kind: "file" | "topic" | "package" | "memo" | "check";
      /** The path, slug, specifier, memo ref or check name. */
      readonly name: string;
    }
  | {
      readonly id: string;
      readonly kind: "symbol";
      /** Its SymbolId `<file>#<symbol>`. */
      readonly name: string;
      /** The 1-based first line of the symbol's code. */
      readonly line: number;
      /** The 1-based, inclusive last line of the same span `line` starts; the symbol's code without its doc comment (for a line reader, also without its attribute lines) (adr-0003, amendment 2026-11-13). */
      readonly endLine: number;
    }
  | {
      readonly id: string;
      readonly kind: "decision";
      /** `<what> because <because>`, as the tag writes it; the id is `decision:` and the first 16 hex digits of its SHA-256. */
      readonly name: string;
      readonly what: string;
      readonly because: string;
    }
  | {
      readonly id: string;
      readonly kind: "commit";
      /** The full commit id. */
      readonly name: string;
      /** The author date in strict ISO 8601. */
      readonly date: string;
      readonly subject: string;
    };

/** `from` imports `to`. */
export interface ImportsEdge {
  readonly kind: "imports";
  readonly from: string;
  readonly to: string;
  readonly specifier: string;
  /** Absent for a Kotlin same-package use, which has no import line. */
  readonly line?: number;
  readonly typeOnly: boolean;
  /** Present for a Kotlin name used with no import because both files share a package. */
  readonly samePackageUse?: true;
}

/** File `from` holds the symbols that own topic `to`. */
export interface OwnsEdge {
  readonly kind: "owns";
  readonly from: string;
  readonly to: string;
  readonly symbols: readonly string[];
}

/** The code of symbol `from` names symbol `to`. */
export interface UsesEdge {
  readonly kind: "uses";
  readonly from: string;
  readonly to: string;
  /** True when every use is erased at run time: inside a type, or through `import type`; always false for Rust and Swift, whose scan does not tell a type position from a value. */
  readonly typeOnly: boolean;
}

/**
 * The doc comment of `from`, a symbol or a file header, holds a tag: `decided` points to a decision, `verified` to a check,
 * `premise` to a memo.
 */
export interface IntentEdge {
  readonly kind: "decided" | "verified" | "premise";
  readonly from: string;
  readonly to: string;
}

/** Commit `from` touched file `to`, or changed the code or tags of symbol `to`. Only with `--history`. */
export interface ChangesEdge {
  readonly kind: "changes";
  readonly from: string;
  readonly to: string;
}

export type GraphEdge = ImportsEdge | OwnsEdge | UsesEdge | IntentEdge | ChangesEdge;

export interface Graph {
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
}

const fileId = (path: string) => `file:${path}`;
const topicId = (topic: string) => `topic:${topic}`;
const symbolId = (id: SymbolId) => `symbol:${id}`;
const commitId = (sha: string) => `commit:${sha}`;

/** The node and edge kind a `decided`, `verified` or `premise` tag gives; undefined for every other tag. */
function intentNode(t: Tag): { readonly edge: IntentEdge["kind"]; readonly node: GraphNode } | undefined {
  switch (t.kind) {
    case "decided": {
      const name = `${t.what} because ${t.because}`;
      const id = `decision:${createHash("sha256").update(name).digest("hex").slice(0, 16)}`;
      return { edge: "decided", node: { id, kind: "decision", name, what: t.what, because: t.because } };
    }
    case "verified":
      return { edge: "verified", node: { id: `check:${t.check}`, kind: "check", name: t.check } };
    case "premise":
      return { edge: "premise", node: { id: `memo:${t.ref}`, kind: "memo", name: t.ref } };
    default:
      return undefined;
  }
}

/**
 * owns: [[memod-symbol-resolution]]
 * post: a function that gives the SymbolId of the top-level symbol that `ref`, used in `file`, names; undefined when no indexed symbol declares it.
 * post: a name with no specifier is a symbol of `file`; a name through an import is looked up in the exports of the file `resolvedImports` gives for that specifier.
 * post: an export of a local name gives that symbol; `export { x } from` and an exported import binding follow the chain; `export *` is read only when no named export matches, and gives a symbol only when every match leads to the same one, as ES modules read it; `default` never passes `export *`.
 * post: a chain that comes back to a file and name it already passed gives no symbol, so a re-export cycle ends.
 * post: a namespace (`export * as ns`, `import * as ns` re-exported), an unindexed or non-TypeScript file, a package and an `export default` of an expression give no symbol.
 * decided: re-export specifiers resolve with `resolveImport`, not `resolvedImports`, because `FileRecord.imports` holds import statements only, and adding re-exports to it changes lint findings (adr-0002)
 */
export function symbolResolver(index: Index): (file: string, ref: SymbolRef) => SymbolId | undefined {
  const symbols = new Set(index.symbols.map((s) => s.id));
  const files = new Map(index.files.map((f) => [f.file, f]));
  const imports = new Map<string, ReturnType<typeof resolvedImports>>();
  return (file, ref) => {
    if (ref.specifier === undefined) return symbols.has(`${file}#${ref.name}`) ? `${file}#${ref.name}` : undefined;
    const from = files.get(file);
    if (from === undefined) return undefined;
    if (!imports.has(file)) imports.set(file, resolvedImports(index, from));
    const r = imports.get(file)!.find((i) => i.specifier === ref.specifier && i.kind === "path");
    return r === undefined ? undefined : exported(symbols, files, r.files[0]!, ref.name, new Set());
  };
}

/** The symbol that `file` exports as `name`, following re-exports; `seen` holds the `<file>\0<name>` pairs of this chain. */
function exported(symbols: ReadonlySet<SymbolId>, files: ReadonlyMap<string, FileRecord>, file: string, name: string, seen: ReadonlySet<string>): SymbolId | undefined {
  const key = `${file}\0${name}`;
  const exports = files.get(file)?.exports;
  if (exports === undefined || seen.has(key)) return undefined;
  const chain = new Set([...seen, key]);
  const named = exports.find((e) => e.name === name);
  if (named !== undefined) {
    if ("local" in named) return symbols.has(`${file}#${named.local}`) ? `${file}#${named.local}` : undefined;
    const next = resolveImport(file, named.specifier);
    return named.imported === "*" || next === undefined ? undefined : exported(symbols, files, next, named.imported, chain);
  }
  if (name === "default") return undefined;
  const found = new Set<SymbolId | undefined>();
  for (const e of exports)
    if (e.name === "*" && "specifier" in e) {
      const next = resolveImport(file, e.specifier);
      if (next !== undefined) found.add(exported(symbols, files, next, name, chain));
    }
  found.delete(undefined);
  return found.size === 1 ? [...found][0] : undefined;
}
const byString = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * owns: [[memod-dependency-graph]]
 * post: one file node per indexed file, one topic node per topic an `owns` tag names, one package node per import that names no file the resolver can place in the repo.
 * post: an `imports` edge from a file to each indexed file that `resolvedImports` lists for one of its imports, type-only imports and Kotlin same-package uses included; a file never gets an edge to itself.
 * post: a relative path, a Rust path or a Kotlin same-package use whose files are not indexed gives no edge and no node: it is in the repo, not a package.
 * post: an `owns` edge from each file to each topic its symbols own, with those symbols in line order.
 * post: one symbol node per indexed symbol and member, in every language, carrying `line` and `endLine`: the 1-based, inclusive first and last lines of the span its reader hashes as the symbol's code, so `endLine - line + 1` lines hold the code; a `uses` edge from each symbol to each other symbol that `symbolResolver` gives for one of its `refs`, `typeOnly` when every such ref is, and one for each pair that `rustUses` and `swiftUses` give, not `typeOnly`; a symbol never gets an edge to itself.
 * decided: the node reads `line` and `endLine` from the symbol record, not from the file, because the record's reader computed both from the one span it hashed (adr-0004)
 * post: members are symbols like any other here: their tags give `owns`, `decided`, `verified` and `premise` edges.
 * post: each `decided`, `verified` and `premise` tag gives an edge of that kind from the symbol that carries it, or from the file for a header tag, to a `decision:`, `check:` or `memo:` node; equal tags give one node, and one carrier one edge per node; `pre`, `post` and the other tags give none.
 * post: with `commits`, one commit node per commit, and a `changes` edge from it to each file and symbol it lists that has a node.
 * post: nodes are sorted by id and edges by kind, from, to, line and specifier, so the same Index and commits give the same Graph.
 * decided: an edge follows the resolution `importLinked` reads because a link the graph shows must be one that lint also counts
 * decided: a decision's id hashes its text because equal text on two symbols is one decision, and a consumer joins on the id without reading the text
 */
export function codeGraph(index: Index, commits?: readonly CommitChanges[]): Graph {
  const known = new Set(index.files.map((f) => f.file));
  const nodes = new Map<string, GraphNode>();
  for (const f of index.files) nodes.set(fileId(f.file), { id: fileId(f.file), kind: "file", name: f.file });
  const edges: GraphEdge[] = [];
  for (const f of index.files)
    for (const r of resolvedImports(index, f)) {
      const base = { kind: "imports" as const, from: fileId(f.file), specifier: r.specifier, ...(r.line === undefined ? {} : { line: r.line }), typeOnly: r.typeOnly, ...(r.kind === "use" ? { samePackageUse: true as const } : {}) };
      if (r.files.length === 0 && r.kind === "name") {
        const id = `package:${r.specifier}`;
        nodes.set(id, { id, kind: "package", name: r.specifier });
        edges.push({ ...base, to: id });
        continue;
      }
      for (const to of new Set(r.files)) if (to !== f.file && known.has(to)) edges.push({ ...base, to: fileId(to) });
    }
  const symbols = [...index.symbols, ...index.members];
  const owned = new Map<string, { line: number; symbol: string }[]>();
  for (const s of symbols)
    for (const t of s.tags)
      if (t.kind === "owns") {
        const key = `${s.file}\0${t.topic}`;
        owned.set(key, [...(owned.get(key) ?? []), { line: s.line, symbol: s.symbol }]);
        nodes.set(topicId(t.topic), { id: topicId(t.topic), kind: "topic", name: t.topic });
      }
  for (const [key, symbols] of owned) {
    const [file, topic] = key.split("\0") as [string, string];
    symbols.sort((a, b) => a.line - b.line || byString(a.symbol, b.symbol));
    edges.push({ kind: "owns", from: fileId(file), to: topicId(topic), symbols: [...new Set(symbols.map((s) => s.symbol))] });
  }
  const uses = new Map<string, boolean>();
  const declaringSymbol = symbolResolver(index);
  for (const s of symbols) {
    nodes.set(symbolId(s.id), { id: symbolId(s.id), kind: "symbol", name: s.id, line: s.line, endLine: s.endLine });
    for (const ref of s.refs ?? []) {
      const to = declaringSymbol(s.file, ref);
      if (to === undefined || to === s.id) continue;
      const key = `${s.id}\0${to}`;
      uses.set(key, (uses.get(key) ?? true) && ref.typeOnly);
    }
  }
  for (const [from, to] of [...rustUses(index.files), ...swiftUses(index.files)]) uses.set(`${from}\0${to}`, false);
  for (const [key, typeOnly] of uses) {
    const [from, to] = key.split("\0") as [string, string];
    edges.push({ kind: "uses", from: symbolId(from), to: symbolId(to), typeOnly });
  }
  const intent = new Map<string, IntentEdge>();
  const carriers = [...index.files.map((f) => ({ id: fileId(f.file), tags: f.header?.tags ?? [] })), ...symbols.map((s) => ({ id: symbolId(s.id), tags: s.tags }))];
  for (const c of carriers)
    for (const t of c.tags) {
      const found = intentNode(t);
      if (found === undefined) continue;
      nodes.set(found.node.id, found.node);
      intent.set(`${found.edge}\0${c.id}\0${found.node.id}`, { kind: found.edge, from: c.id, to: found.node.id });
    }
  edges.push(...intent.values());
  for (const c of commits ?? []) {
    nodes.set(commitId(c.sha), { id: commitId(c.sha), kind: "commit", name: c.sha, date: c.date, subject: c.subject });
    for (const to of new Set([...c.files.map(fileId), ...c.symbols.map(symbolId)])) if (nodes.has(to)) edges.push({ kind: "changes", from: commitId(c.sha), to });
  }
  const lineOf = (e: GraphEdge) => (e.kind === "imports" && e.line !== undefined ? e.line : Number.MAX_SAFE_INTEGER);
  const specOf = (e: GraphEdge) => (e.kind === "imports" ? e.specifier : "");
  edges.sort((a, b) => byString(a.kind, b.kind) || byString(a.from, b.from) || byString(a.to, b.to) || lineOf(a) - lineOf(b) || byString(specOf(a), specOf(b)));
  return { nodes: [...nodes.values()].sort((a, b) => byString(a.id, b.id)), edges };
}

/** Along `imports` edges between files, or along `uses` edges: the nodes each node points to (`forward`) or is pointed to by (`backward`), sorted. */
function neighbours(graph: Graph, direction: "forward" | "backward", kind: "imports" | "uses" = "imports"): ReadonlyMap<string, readonly string[]> {
  const out = new Map<string, Set<string>>();
  for (const e of graph.edges) {
    if (e.kind !== kind || (kind === "imports" && !e.to.startsWith("file:"))) continue;
    const [a, b] = direction === "forward" ? [e.from, e.to] : [e.to, e.from];
    out.set(a, (out.get(a) ?? new Set()).add(b));
  }
  return new Map([...out].map(([k, v]) => [k, [...v].sort(byString)]));
}

/** Breadth-first distances from `starts`; `parent` holds the node each one was first reached from. */
function walk(next: ReadonlyMap<string, readonly string[]>, starts: readonly string[]): { distance: Map<string, number>; parent: Map<string, string> } {
  const distance = new Map(starts.map((s) => [s, 0]));
  const parent = new Map<string, string>();
  const queue = [...starts];
  for (let i = 0; i < queue.length; i++) {
    const at = queue[i]!;
    for (const n of next.get(at) ?? [])
      if (!distance.has(n)) {
        distance.set(n, distance.get(at)! + 1);
        parent.set(n, at);
        queue.push(n);
      }
  }
  return { distance, parent };
}

export type Target = { readonly kind: "file"; readonly file: string } | { readonly kind: "topic"; readonly topic: string; readonly owners: readonly string[] };

/**
 * owns: [[memod-dependency-graph]]
 * post: the indexed file named `path`; else the owned topic named `topic`, with or without `[[ ]]`, and its owner files sorted; else undefined.
 */
export function findTarget(graph: Graph, path: string, topic: string): Target | undefined {
  if (graph.nodes.some((n) => n.id === fileId(path))) return { kind: "file", file: path };
  const slug = topic.replace(/^\[\[(.*)\]\]$/, "$1");
  if (!graph.nodes.some((n) => n.id === topicId(slug))) return undefined;
  const owners = graph.edges.flatMap((e) => (e.kind === "owns" && e.to === topicId(slug) ? [e.from.slice("file:".length)] : []));
  return { kind: "topic", topic: slug, owners: [...new Set(owners)].sort(byString) };
}

/**
 * owns: [[memod-dependency-graph]]
 * post: every file that imports the target, directly or through other files, with its distance: the fewest import steps to the target.
 * post: for a topic, the walk starts at its owner files, which are listed at distance 0; for a file, the file itself is not listed.
 * post: sorted by distance, then path; each file once, also in an import cycle.
 */
export function dependents(graph: Graph, target: Target): readonly { readonly file: string; readonly distance: number }[] {
  const starts = (target.kind === "file" ? [target.file] : target.owners).map(fileId);
  const { distance } = walk(neighbours(graph, "backward"), starts);
  return [...distance]
    .filter(([id]) => target.kind === "topic" || id !== fileId(target.file))
    .map(([id, d]) => ({ file: id.slice("file:".length), distance: d }))
    .sort((a, b) => a.distance - b.distance || byString(a.file, b.file));
}

/**
 * owns: [[memod-dependency-graph]]
 * post: one shortest chain of indexed files from `from` to `to` in which each file imports the next, both ends included; `[from]` when the two are the same file.
 * post: undefined when `from` does not reach `to` through imports, or either is not an indexed file.
 * post: among chains of equal length, the one a breadth-first walk over sorted paths finds first, so the same Index gives the same chain.
 */
export function importPath(graph: Graph, from: string, to: string): readonly string[] | undefined {
  const ids = new Set(graph.nodes.map((n) => n.id));
  if (!ids.has(fileId(from)) || !ids.has(fileId(to))) return undefined;
  const { distance, parent } = walk(neighbours(graph, "forward"), [fileId(from)]);
  if (!distance.has(fileId(to))) return undefined;
  const chain = [fileId(to)];
  while (chain[0] !== fileId(from)) chain.unshift(parent.get(chain[0]!)!);
  return chain.map((id) => id.slice("file:".length));
}

/**
 * owns: [[memod-dependency-graph]]
 * post: the symbol or member `<file>#<symbol>` when the index holds it; `edges` is false when its reader finds no references, so it has no `uses` edges by design (Kotlin, Elixir and Zig).
 * post: undefined when no indexed symbol or member has that file and name.
 */
export function findSymbol(index: Index, file: string, symbol: string): { readonly id: SymbolId; readonly edges: boolean } | undefined {
  const found = [...index.symbols, ...index.members].filter((s) => s.file === file && s.symbol === symbol);
  if (found.length === 0) return undefined;
  const names = index.files.find((f) => f.file === file)?.names !== undefined;
  return { id: found[0]!.id, edges: names || found.some((s) => s.refs !== undefined) };
}

/**
 * owns: [[memod-dependency-graph]]
 * post: every symbol whose code uses symbol `id`, directly or through other symbols, with its distance: the fewest `uses` steps to `id`.
 * post: `id` itself is not listed; each symbol once, also in a cycle of uses; sorted by distance, then SymbolId.
 */
export function symbolUsers(graph: Graph, id: SymbolId): readonly { readonly symbol: SymbolId; readonly distance: number }[] {
  const { distance } = walk(neighbours(graph, "backward", "uses"), [symbolId(id)]);
  return [...distance]
    .filter(([n]) => n !== symbolId(id))
    .map(([n, d]) => ({ symbol: n.slice("symbol:".length), distance: d }))
    .sort((a, b) => a.distance - b.distance || byString(a.symbol, b.symbol));
}
