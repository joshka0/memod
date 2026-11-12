import assert from "node:assert/strict";
import type { Extracted } from "../src/extract.pure.ts";
import { extractRecords } from "../src/extract.pure.ts";
import { extractElixirRecords } from "../src/extract-elixir.pure.ts";
import { extractKotlinRecords } from "../src/extract-kotlin.pure.ts";
import { extractRustRecords } from "../src/extract-rust.pure.ts";
import { extractSwiftRecords } from "../src/extract-swift.pure.ts";
import { extractZigRecords } from "../src/extract-zig.pure.ts";
import type { Graph } from "../src/graph.pure.ts";
import { command } from "./graph-test-support.ts";
import { commitAll, write } from "./support.ts";

export interface Language {
  name: string;
  file: string;
  read: (file: string, source: string) => Extracted;
  source: (prose?: string, value?: number) => string;
}
const ts = (prose = "Original prose.", value = 2) => `export function f() {\n  return 1;\n}\n/** ${prose} */\nexport function g() {\n  return ${value};\n}\n`;
export const LANGUAGES: Language[] = [
  ...["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs"].map((ext) => ({ name: ext, file: `src/a.${ext}`, read: extractRecords, source: ext === "cjs" ? (p?: string, n?: number) => ts(p, n).replaceAll("export ", "") : ts })),
  { name: "Rust", file: "src/a.rs", read: extractRustRecords, source: (p = "Original prose.", n = 2) => `pub fn f() -> i32 {\n  return 1;\n}\n/// ${p}\npub fn g() -> i32 {\n  return ${n};\n}\n` },
  { name: "Swift", file: "src/a.swift", read: extractSwiftRecords, source: (p = "Original prose.", n = 2) => `public func f() -> Int {\n  return 1;\n}\n/// ${p}\npublic func g() -> Int {\n  return ${n};\n}\n` },
  { name: "Kotlin", file: "src/a.kt", read: extractKotlinRecords, source: (p = "Original prose.", n = 2) => `fun f(): Int {\n  return 1;\n}\n/** ${p} */\nfun g(): Int {\n  return ${n};\n}\n` },
  { name: "Zig", file: "src/a.zig", read: extractZigRecords, source: (p = "Original prose.", n = 2) => `pub fn f() u8 {\n  return 1;\n}\n/// ${p}\npub fn g() u8 {\n  return ${n};\n}\n` },
  ...["@doc", "#"].map((form) => ({ name: `Elixir ${form}`, file: "lib/a.ex", read: extractElixirRecords, source: (p = "Original prose.", n = 2) => `defmodule Example do\n  def f() do\n    1\n  end\n  ${form === "@doc" ? `@doc "${p}"` : `# ${p}`}\n  def g() do\n    ${n}\n  end\nend\n` })),
];
export function historyGraph(dir: string): Graph {
  const r = command(dir, "graph", "--history");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, "");
  return JSON.parse(r.stdout);
}
export function changed(g: Graph, sha: string): string[] {
  return g.edges.filter((e) => e.kind === "changes" && e.from === `commit:${sha}`).map((e) => e.to).sort();
}
export function change(dir: string, file: string, source: string, message: string): string {
  write(dir, { [file]: source });
  return commitAll(dir, message);
}
export function history(dir: string, target: string): string {
  const r = command(dir, "history", target);
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}
export function selected(dir: string, target: string): string[] {
  return [...history(dir, target).matchAll(/^\d{4}-\d\d-\d\d ([a-f0-9]{7}) /gm)].map((m) => m[1]!).sort();
}
export function symbolChanges(file: string, ...names: string[]): string[] {
  return [`file:${file}`, ...names.map((n) => `symbol:${file}#${n}`)].sort();
}
