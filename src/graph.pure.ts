/**
 * module: [[memod-dependency-graph]]
 * boundary: pure
 * imports: ./types.ts, ./imports.pure.ts
 */
import { resolvedImports } from "./imports.pure.ts";
import type { Index } from "./types.ts";

/** A node id names its kind: `file:<path>`, `topic:<slug>` or `package:<specifier>`. */
export interface GraphNode {
  readonly id: string;
  readonly kind: "file" | "topic" | "package";
  readonly name: string;
}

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

export interface Graph {
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly (ImportsEdge | OwnsEdge)[];
}

const fileId = (path: string) => `file:${path}`;
const topicId = (topic: string) => `topic:${topic}`;
const byString = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * owns: [[memod-dependency-graph]]
 * post: one file node per indexed file, one topic node per topic an `owns` tag names, one package node per import that names no file the resolver can place in the repo.
 * post: an `imports` edge from a file to each indexed file that `resolvedImports` lists for one of its imports, type-only imports and Kotlin same-package uses included; a file never gets an edge to itself.
 * post: a relative path, a Rust path or a Kotlin same-package use whose files are not indexed gives no edge and no node: it is in the repo, not a package.
 * post: an `owns` edge from each file to each topic its symbols own, with those symbols in line order.
 * post: nodes are sorted by id and edges by kind, from, to, line and specifier, so the same Index gives the same Graph.
 * decided: an edge follows the resolution `importLinked` reads because a link the graph shows must be one that lint also counts
 */
export function codeGraph(index: Index): Graph {
  const known = new Set(index.files.map((f) => f.file));
  const nodes = new Map<string, GraphNode>();
  for (const f of index.files) nodes.set(fileId(f.file), { id: fileId(f.file), kind: "file", name: f.file });
  const edges: (ImportsEdge | OwnsEdge)[] = [];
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
  const owned = new Map<string, { line: number; symbol: string }[]>();
  for (const s of index.symbols)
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
  const lineOf = (e: ImportsEdge | OwnsEdge) => (e.kind === "imports" && e.line !== undefined ? e.line : Number.MAX_SAFE_INTEGER);
  const specOf = (e: ImportsEdge | OwnsEdge) => (e.kind === "imports" ? e.specifier : "");
  edges.sort((a, b) => byString(a.kind, b.kind) || byString(a.from, b.from) || byString(a.to, b.to) || lineOf(a) - lineOf(b) || byString(specOf(a), specOf(b)));
  return { nodes: [...nodes.values()].sort((a, b) => byString(a.id, b.id)), edges };
}

/** The files each file imports (`forward`) or is imported by (`backward`), sorted, without itself. */
function neighbours(graph: Graph, direction: "forward" | "backward"): ReadonlyMap<string, readonly string[]> {
  const out = new Map<string, Set<string>>();
  for (const e of graph.edges) {
    if (e.kind !== "imports" || !e.to.startsWith("file:")) continue;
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
