import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { extractRecords } from "../src/extract.pure.ts";
import { extractElixirRecords } from "../src/extract-elixir.pure.ts";
import { extractKotlinRecords } from "../src/extract-kotlin.pure.ts";
import { extractRustRecords } from "../src/extract-rust.pure.ts";
import { extractSwiftRecords } from "../src/extract-swift.pure.ts";
import { extractZigRecords } from "../src/extract-zig.pure.ts";
import type { Graph, GraphEdge, GraphNode } from "../src/graph.pure.ts";
import type { Index } from "../src/types.ts";

// Expectations below come from G116-G125, never from codeGraph's output.
export const doc = (...lines: string[]) => `/**\n${lines.map((line) => ` * ${line}\n`).join("")} */\n`;
export const decision = (what: string, because: string): GraphNode => {
  const name = `${what} because ${because}`;
  return { id: `decision:${createHash("sha256").update(name, "utf8").digest("hex").slice(0, 16)}`, kind: "decision", name, what, because };
};
export const edge = (kind: "decided" | "verified" | "premise", from: string, to: string): GraphEdge => ({ kind, from, to });
export const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
export const intentNodes = (g: Graph) => g.nodes.filter((n) => ["decision", "check", "memo"].includes(n.kind));
export const intentEdges = (g: Graph) => g.edges.filter((e) => ["decided", "verified", "premise"].includes(e.kind));
export function sourceIndex(files: Record<string, string>): Index {
  const readers = { ex: extractElixirRecords, kt: extractKotlinRecords, rs: extractRustRecords, swift: extractSwiftRecords, zig: extractZigRecords };
  const records = Object.entries(files).map(([file, source]) => {
    const extension = file.split(".").at(-1)!;
    const reader = readers[extension as keyof typeof readers] ?? extractRecords;
    return reader(file, source);
  });
  return { files: records.map((r) => r.file), symbols: records.flatMap((r) => r.symbols.filter((s) => !s.member)), members: records.flatMap((r) => r.symbols.filter((s) => s.member)), problems: records.flatMap((r) => r.problems) };
}
export interface IntentCase {
  name: string;
  files: Record<string, string>;
  nodes: GraphNode[];
  edges: GraphEdge[];
}
export function assertIntent(g: Graph, c: IntentCase): void {
  assert.deepEqual(intentNodes(g), [...c.nodes].sort((a, b) => compare(a.id, b.id)));
  assert.deepEqual(intentEdges(g), [...c.edges].sort((a, b) => compare(a.kind, b.kind) || compare(a.from, b.from) || compare(a.to, b.to)));
  const ids = new Set(g.nodes.map((n) => n.id));
  for (const e of g.edges) assert.ok(ids.has(e.from) && ids.has(e.to), JSON.stringify(e));
}
const d = decision("one turn at a time", "the model bills per turn");
const pure = decision("pure", "tests need no fs");
const a = "symbol:src/a.ts#f";
const b = "symbol:src/b.ts#g";
export const INTENT_CASES: IntentCase[] = [
  { name: "G116: exact decision hash, fields and edge keys", files: { "src/a.ts": doc(`decided: ${d.name}`) + "export function f() {}\n" }, nodes: [d], edges: [edge("decided", a, d.id)] },
  { name: "G117: header decision belongs only to the file; a first non-module comment belongs to its symbol", files: { "src/a.ts": doc("module: [[x-header]]", `decided: ${pure.name}`) + "export function f() {}\nexport function spare() {}\n", "src/b.ts": doc(`decided: ${d.name}`) + "export function g() {}\n" }, nodes: [d, pure], edges: [edge("decided", "file:src/a.ts", pure.id), edge("decided", b, d.id)] },
  { name: "G118: two decisions on one symbol", files: { "src/a.ts": doc(`decided: ${d.name}`, `decided: ${pure.name}`) + "export function f() {}\n" }, nodes: [d, pure], edges: [edge("decided", a, d.id), edge("decided", a, pure.id)] },
  { name: "G119: exact text deduplicates nodes and repeated edges; case and internal spacing remain distinct", files: { "src/a.ts": doc(`decided: ${d.name}`, `decided: ${d.name}`, "decided: One turn at a time because the model bills per turn", "decided: one  turn at a time because the model bills per turn") + "export function f() {}\n", "src/b.ts": doc(`decided: ${d.name}`) + "export function g() {}\n" }, nodes: [d, decision("One turn at a time", "the model bills per turn"), decision("one  turn at a time", "the model bills per turn")], edges: [edge("decided", a, d.id), edge("decided", b, d.id), edge("decided", a, decision("One turn at a time", "the model bills per turn").id), edge("decided", a, decision("one  turn at a time", "the model bills per turn").id)] },
  { name: "G120: only the first because separator splits", files: { "src/a.ts": doc("decided: a because b because c") + "export function f() {}\n" }, nodes: [decision("a", "b because c")], edges: [edge("decided", a, decision("a", "b because c").id)] },
  { name: "G121: two symbols share one check node", files: { "src/a.ts": doc("verified: some-check") + "export function f() {}\n", "src/b.ts": doc("verified: some-check") + "export function g() {}\n" }, nodes: [{ id: "check:some-check", kind: "check", name: "some-check" }], edges: [edge("verified", a, "check:some-check"), edge("verified", b, "check:some-check")] },
  { name: "G122: a header and a symbol share one memo with the correct carriers", files: { "src/a.ts": doc("module: [[x-header]]", "premise: 1234+1") + doc("premise: 1234+1") + "export function f() {}\n" }, nodes: [{ id: "memo:1234+1", kind: "memo", name: "1234+1" }], edges: [edge("premise", "file:src/a.ts", "memo:1234+1"), edge("premise", a, "memo:1234+1")] },
  { name: "G123: contracts, module metadata, owns and prose add no intent", files: { "src/a.ts": doc("module: [[x-header]]", "boundary: pure", "imports: none") + doc("owns: [[x-owned]]", "pre: input exists", "post: output exists", "Note: prose") + "export function f() {}\n" }, nodes: [], edges: [] },
  ...["decided: no reason given", "premise: abc", "verified: Not_A_Name"].map((bad): IntentCase => ({ name: `G124: malformed ${bad} discards the whole comment including valid premise`, files: { "src/a.ts": doc(bad, "premise: 1234+1") + "export function f() {}\n" }, nodes: [], edges: [] })),
];

const text = "decided: pure because tests need no fs";
const languages: [string, string][] = [
  ["ts", doc("module: [[x-header]]", text) + doc(text) + "export function f() {}\n"],
  ["kt", doc("module: [[x-header]]", text) + doc(text) + "fun f() = 1\n"],
  ["rs", `//! module: [[x-header]]\n//! ${text}\n\n/// ${text}\npub fn f() {}\n`],
  ["zig", `//! module: [[x-header]]\n//! ${text}\n\n/// ${text}\npub fn f() void {}\n`],
  ["swift", `/// module: [[x-header]]\n/// ${text}\n\n/// ${text}\nfunc f() {}\n`],
  ["ex", `defmodule Example do\n  @moduledoc """\n  module: [[x-header]]\n  ${text}\n  """\n  @doc """\n  ${text}\n  """\n  def f(), do: :ok\nend\n`],
];
export const LANGUAGE_CASES: IntentCase[] = languages.map(([extension, source]) => {
  const file = `src/a.${extension}`;
  return { name: `G125: ${extension} symbol and header doc forms`, files: { [file]: source }, nodes: [pure], edges: [edge("decided", `file:${file}`, pure.id), edge("decided", `symbol:${file}#f`, pure.id)] };
});
LANGUAGE_CASES.push({ name: "G125: Elixir hash comments on def and defp", files: { "lib/a.ex": `defmodule Example do\n  # ${text}\n  def f(), do: :ok\n  # ${text}\n  defp hidden(), do: :ok\nend\n` }, nodes: [pure], edges: [edge("decided", "symbol:lib/a.ex#f", pure.id), edge("decided", "symbol:lib/a.ex#hidden", pure.id)] });

// ADR 0001 amendment and G172: valid Zig verified and premise tags both survive.
export const ZIG_VERIFIED: IntentCase = {
  name: "G172: Zig verified and premise tags both give intent nodes and edges",
  files: { "src/a.zig": "/// verified: some-check\n/// premise: 1234+1\npub fn f() void {}\n" },
  nodes: [{ id: "check:some-check", kind: "check", name: "some-check" }, { id: "memo:1234+1", kind: "memo", name: "1234+1" }],
  edges: [edge("verified", "symbol:src/a.zig#f", "check:some-check"), edge("premise", "symbol:src/a.zig#f", "memo:1234+1")],
};
